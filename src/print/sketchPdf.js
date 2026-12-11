/**
 * Отрисовка эскиза в PDF по командам CanvasRecorder.
 *
 * Команды приходят уже в координатах холста (ось Y вниз, начало в левом
 * верхнем углу эскиза). Здесь они переносятся в координаты страницы PDF
 * (ось Y вверх) и превращаются в операторы: пути, заливки, обводки, текст.
 *
 * Прозрачности в PDF без ExtGState нет, поэтому полупрозрачные цвета
 * смешиваются с белым — эскиз всё равно печатается на белой бумаге.
 *
 * Градиенты (имитация текстуры дерева) приближаются полосами: путь
 * обрезается, затем заливается N прямоугольников с цветом на соответствующей
 * остановке. На печатном размере эскиза разница незаметна.
 */

import { flattenOnWhite } from '../render/canvasRecorder.js';

const GRADIENT_BANDS = 24;

const round2 = (v) => (Math.round(v * 100) / 100).toFixed(2);

/** Цвет в операторы PDF: `r g b rg` (заливка) или `r g b RG` (обводка). */
function colorOp(color, stroke = false) {
  const c = flattenOnWhite(color);
  const f = (v) => (v / 255).toFixed(4);
  return `${f(c.r)} ${f(c.g)} ${f(c.b)} ${stroke ? 'RG' : 'rg'}`;
}

/** Путь в операторы PDF. Возвращает массив строк без завершающего оператора. */
function pathOps(subpaths, map) {
  const out = [];
  for (const sp of subpaths) {
    const pts = sp.pts;
    if (!pts.length) continue;
    const [x0, y0] = map(pts[0][0], pts[0][1]);
    out.push(`${round2(x0)} ${round2(y0)} m`);
    for (let i = 1; i < pts.length; i += 1) {
      const [x, y] = map(pts[i][0], pts[i][1]);
      out.push(`${round2(x)} ${round2(y)} l`);
    }
    if (sp.closed) out.push('h');
  }
  return out;
}

const CAP = { butt: 0, round: 1, square: 2 };
const JOIN = { miter: 0, round: 1, bevel: 2 };

/**
 * Нарисовать эскиз в странице PDF.
 *
 * @param {import('./pdfCore.js').PageCanvas} page
 * @param {Array<object>} commands — результат CanvasRecorder.commands
 * @param {object} box
 * @param {number} box.x — левый край блока на странице, pt
 * @param {number} box.yTop — верхний край блока на странице, pt
 * @param {number} box.scale — во сколько pt превращается один px эскиза
 * @param {number} box.widthPx — ширина холста эскиза, px
 * @param {number} box.heightPx — высота холста эскиза, px
 * @param {{minX:number,minY:number,maxX:number,maxY:number}} [box.bounds]
 *   фактические границы нарисованного. Нужны потому, что размерные линии
 *   иногда выходят за холст: drawSchema резервирует место под них по числу
 *   уровней, и на некоторых пропорциях изделия последняя линия оказывается
 *   ниже края. Если границы переданы, эскиз сдвигается на minX/minY, чтобы
 *   в область попал весь чертёж вместе с размерами.
 */
export function paintSketch(page, commands, box) {
  const { x, yTop, scale, heightPx } = box;
  const b = box.bounds;
  const offX = b ? b.minX : 0;
  const offY = b ? b.minY : 0;
  // Начало координат эскиза — левый ВЕРХНИЙ угол. В PDF ось Y направлена
  // вверх, поэтому экранный y вычитается: dy=offY даёт верхнюю кромку (yTop),
  // dy=offY+heightPx — нижнюю.
  const map = (dx, dy) => [x + (dx - offX) * scale, yTop - (dy - offY) * scale];
  const out = page.ops;

  for (const cmd of commands) {
    if (cmd.t === 'clip') {
      out.push('q');
      out.push(...pathOps(cmd.path, map));
      out.push('W n');
      continue;
    }

    if (cmd.t === 'fill') {
      const isGradient = cmd.style.kind === 'linear-gradient';
      if (!isGradient) {
        out.push('q');
        out.push(colorOp(cmd.style.color));
        out.push(...pathOps(cmd.path, map));
        out.push(cmd.rule === 'evenodd' ? 'f*' : 'f');
        out.push('Q');
        continue;
      }
      // Градиент: обрезаем путь и заливаем полосами поперёк оси.
      const [gx0, gy0] = map(cmd.style.x0, cmd.style.y0);
      const [gx1, gy1] = map(cmd.style.x1, cmd.style.y1);
      out.push('q');
      out.push(...pathOps(cmd.path, map));
      out.push('W n');
      const stops = cmd.style.stops.slice().sort((a, b) => a.offset - b.offset);
      const colorAt = (t) => {
        if (!stops.length) return { r: 255, g: 255, b: 255, a: 1 };
        if (t <= stops[0].offset) return stops[0].color;
        if (t >= stops[stops.length - 1].offset) return stops[stops.length - 1].color;
        for (let i = 1; i < stops.length; i += 1) {
          if (t <= stops[i].offset) {
            const a = stops[i - 1];
            const b = stops[i];
            const span = b.offset - a.offset || 1;
            const k = (t - a.offset) / span;
            return {
              r: a.color.r + (b.color.r - a.color.r) * k,
              g: a.color.g + (b.color.g - a.color.g) * k,
              b: a.color.b + (b.color.b - a.color.b) * k,
              a: 1,
            };
          }
        }
        return stops[stops.length - 1].color;
      };
      // Полосы строим вдоль оси градиента; для простоты — по обеим осям
      // покрываем весь блок, а лишнее отсечёт clip.
      const bx1 = Math.min(gx0, gx1);
      const bx2 = Math.max(gx0, gx1);
      const by1 = Math.min(gy0, gy1);
      const by2 = Math.max(gy0, gy1);
      const dx = gx1 - gx0;
      const dy = gy1 - gy0;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      // Расширяем полосы за пределы блока, чтобы покрыть всю фигуру.
      const grow = Math.max(bx2 - bx1, by2 - by1, 40) * 2;
      for (let i = 0; i < GRADIENT_BANDS; i += 1) {
        const t0 = i / GRADIENT_BANDS;
        const t1 = (i + 1) / GRADIENT_BANDS;
        const p0 = [gx0 + dx * t0, gy0 + dy * t0];
        const p1 = [gx0 + dx * t1, gy0 + dy * t1];
        const q = [
          [p0[0] - nx * grow, p0[1] - ny * grow],
          [p1[0] - nx * grow, p1[1] - ny * grow],
          [p1[0] + nx * grow, p1[1] + ny * grow],
          [p0[0] + nx * grow, p0[1] + ny * grow],
        ];
        out.push(colorOp(colorAt((t0 + t1) / 2)));
        out.push(`${round2(q[0][0])} ${round2(q[0][1])} m `
          + q.slice(1).map(([px, py]) => `${round2(px)} ${round2(py)} l`).join(' ')
          + ' h f');
      }
      out.push('Q');
      continue;
    }

    if (cmd.t === 'stroke') {
      out.push('q');
      out.push(colorOp(cmd.style.color, true));
      out.push(`${round2(cmd.width)} w`);
      out.push(`${CAP[cmd.cap] ?? 0} J ${JOIN[cmd.join] ?? 0} j`);
      if (cmd.dash && cmd.dash.length) {
        out.push(`[${cmd.dash.map((d) => round2(d)).join(' ')}] 0 d`);
      }
      out.push(...pathOps(cmd.path, map));
      out.push('S');
      out.push('Q');
      continue;
    }

    if (cmd.t === 'text') {
      const [px, py] = map(cmd.x, cmd.y);
      // Угол: в canvas положительный угол — по часовой (ось Y вниз), в PDF
      // ось Y вверх, поэтому знак меняется.
      const ang = -cmd.angle;
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      out.push('q');
      out.push(colorOp(cmd.color));
      out.push('BT');
      out.push(`/F1 ${round2(cmd.size)} Tf`);
      out.push(`${cos.toFixed(5)} ${sin.toFixed(5)} ${(-sin).toFixed(5)} ${cos.toFixed(5)} ${round2(px)} ${round2(py)} Tm`);
      out.push(`${page.hex(cmd.text)} Tj`);
      out.push('ET');
      out.push('Q');
    }
  }
}
