/**
 * Минимальная реализация Path2D для серверной отрисовки.
 *
 * Зачем. Движок конструктора рисует ручку из базы визуализации так:
 *
 *     const path = new Path2D(svgPathData);
 *     ctx.fill(path);
 *     ctx.stroke(path);
 *
 * В браузере Path2D есть изначально, в Node — нет. Без него эскиз в PDF
 * оставался без ручки: движок просто не мог построить путь.
 *
 * Здесь разбирается подмножество SVG-путей, которое реально встречается
 * в `viz_elements.svg_path`: M/m, L/l, H/h, V/v, C/c, S/s, Q/q, T/t, A/a, Z/z.
 * Кривые и дуги раскладываются в ломаные с шагом, незаметным на печати
 * (эскиз ~240 pt, деталь ручки ~100 мм — погрешность меньше 0.3 pt).
 *
 * Класс не претендует на полное соответствие спецификации SVG: это
 * транспорт для геометрии, а не движок рендеринга.
 */

/** Сколько отрезков даёт одна кривая или дуга. */
const CURVE_STEPS = 24;

/** Разбить дугу эллипса в ломаную (как в SVG, с учётом флагов). */
function arcPoints(x0, y0, rx, ry, xAxisRotation, largeArc, sweep, x, y) {
  // Вырожденные радиусы: SVG предписывает провести прямую.
  if (!rx || !ry) return [[x, y]];
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  const phi = (xAxisRotation * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  const dx2 = (x0 - x) / 2;
  const dy2 = (y0 - y) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  // Радиусы слишком малы — увеличиваем до минимально возможных.
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }

  const sign = largeArc === sweep ? -1 : 1;
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const co = sign * Math.sqrt(Math.max(0, num / (den || 1)));
  const cxp = (co * rx * y1p) / ry;
  const cyp = (-co * ry * x1p) / rx;
  const cx = cosPhi * cxp - sinPhi * cyp + (x0 + x) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y0 + y) / 2;

  const angle = (ux, uy, vx, vy) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1;
    let a = Math.acos(Math.max(-1, Math.min(1, dot / len)));
    if (ux * vy - uy * vx < 0) a = -a;
    return a;
  };
  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;
  const startAngle = angle(1, 0, ux, uy);
  let sweepAngle = angle(ux, uy, vx, vy);
  if (!sweep && sweepAngle > 0) sweepAngle -= 2 * Math.PI;
  else if (sweep && sweepAngle < 0) sweepAngle += 2 * Math.PI;

  const out = [];
  const steps = Math.max(4, Math.ceil((Math.abs(sweepAngle) / (Math.PI / 2)) * 8));
  for (let i = 1; i <= steps; i += 1) {
    const t = startAngle + (sweepAngle * i) / steps;
    const px = cosPhi * rx * Math.cos(t) - sinPhi * ry * Math.sin(t) + cx;
    const py = sinPhi * rx * Math.cos(t) + cosPhi * ry * Math.sin(t) + cy;
    out.push([px, py]);
  }
  return out;
}

/** Разобрать SVG-путь в массив подпутей (массивов точек). */
export function parseSvgPath(d) {
  const src = String(d ?? '');
  const subpaths = [];
  let cur = null;
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  // Последняя контрольная точка для S/T (сглаженные кривые).
  let lastCtrlX = null;
  let lastCtrlY = null;
  let lastCmd = '';

  const push = (px, py) => {
    if (!cur) { cur = []; subpaths.push(cur); }
    cur.push([px, py]);
  };

  // Токенизация: команды — буквы, числа — с учётом экспоненты и минусов.
  const tokens = src.match(/[a-zA-Z]|-?\d*\.?\d+(?:[eE][-+]?\d+)?/g) ?? [];
  let i = 0;
  const num = () => Number(tokens[i++]);
  const isNum = () => i < tokens.length && !/^[a-zA-Z]$/.test(tokens[i]);

  while (i < tokens.length) {
    let cmd = tokens[i];
    if (/^[a-zA-Z]$/.test(cmd)) i += 1;
    else cmd = lastCmd; // повтор последней команды (implicit repeat)
    if (!cmd) break;

    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();

    if (C === 'M') {
      const px = num(); const py = num();
      x = rel ? x + px : px;
      y = rel ? y + py : py;
      startX = x; startY = y;
      cur = [[x, y]];
      subpaths.push(cur);
      lastCtrlX = lastCtrlY = null;
    } else if (C === 'L') {
      const px = num(); const py = num();
      x = rel ? x + px : px;
      y = rel ? y + py : py;
      push(x, y);
      lastCtrlX = lastCtrlY = null;
    } else if (C === 'H') {
      const px = num();
      x = rel ? x + px : px;
      push(x, y);
      lastCtrlX = lastCtrlY = null;
    } else if (C === 'V') {
      const py = num();
      y = rel ? y + py : py;
      push(x, y);
      lastCtrlX = lastCtrlY = null;
    } else if (C === 'C') {
      const c1x = num(); const c1y = num(); const c2x = num(); const c2y = num();
      const px = num(); const py = num();
      const a1x = rel ? x + c1x : c1x; const a1y = rel ? y + c1y : c1y;
      const a2x = rel ? x + c2x : c2x; const a2y = rel ? y + c2y : c2y;
      const ex = rel ? x + px : px; const ey = rel ? y + py : py;
      for (let s = 1; s <= CURVE_STEPS; s += 1) {
        const t = s / CURVE_STEPS; const mt = 1 - t;
        push(
          mt * mt * mt * x + 3 * mt * mt * t * a1x + 3 * mt * t * t * a2x + t * t * t * ex,
          mt * mt * mt * y + 3 * mt * mt * t * a1y + 3 * mt * t * t * a2y + t * t * t * ey,
        );
      }
      lastCtrlX = a2x; lastCtrlY = a2y;
      x = ex; y = ey;
    } else if (C === 'S') {
      const c2x = num(); const c2y = num(); const px = num(); const py = num();
      const a1x = lastCtrlX == null ? x : 2 * x - lastCtrlX;
      const a1y = lastCtrlY == null ? y : 2 * y - lastCtrlY;
      const a2x = rel ? x + c2x : c2x; const a2y = rel ? y + c2y : c2y;
      const ex = rel ? x + px : px; const ey = rel ? y + py : py;
      for (let s = 1; s <= CURVE_STEPS; s += 1) {
        const t = s / CURVE_STEPS; const mt = 1 - t;
        push(
          mt * mt * mt * x + 3 * mt * mt * t * a1x + 3 * mt * t * t * a2x + t * t * t * ex,
          mt * mt * mt * y + 3 * mt * mt * t * a1y + 3 * mt * t * t * a2y + t * t * t * ey,
        );
      }
      lastCtrlX = a2x; lastCtrlY = a2y;
      x = ex; y = ey;
    } else if (C === 'Q') {
      const c1x = num(); const c1y = num(); const px = num(); const py = num();
      const a1x = rel ? x + c1x : c1x; const a1y = rel ? y + c1y : c1y;
      const ex = rel ? x + px : px; const ey = rel ? y + py : py;
      for (let s = 1; s <= CURVE_STEPS; s += 1) {
        const t = s / CURVE_STEPS; const mt = 1 - t;
        push(mt * mt * x + 2 * mt * t * a1x + t * t * ex,
          mt * mt * y + 2 * mt * t * a1y + t * t * ey);
      }
      lastCtrlX = a1x; lastCtrlY = a1y;
      x = ex; y = ey;
    } else if (C === 'T') {
      const px = num(); const py = num();
      const a1x = lastCtrlX == null ? x : 2 * x - lastCtrlX;
      const a1y = lastCtrlY == null ? y : 2 * y - lastCtrlY;
      const ex = rel ? x + px : px; const ey = rel ? y + py : py;
      for (let s = 1; s <= CURVE_STEPS; s += 1) {
        const t = s / CURVE_STEPS; const mt = 1 - t;
        push(mt * mt * x + 2 * mt * t * a1x + t * t * ex,
          mt * mt * y + 2 * mt * t * a1y + t * t * ey);
      }
      lastCtrlX = a1x; lastCtrlY = a1y;
      x = ex; y = ey;
    } else if (C === 'A') {
      const rx = num(); const ry = num(); const rot = num();
      const large = num() ? 1 : 0; const sweep = num() ? 1 : 0;
      const px = num(); const py = num();
      const ex = rel ? x + px : px; const ey = rel ? y + py : py;
      const pts = arcPoints(x, y, rx, ry, rot, large, sweep, ex, ey);
      for (const [ax, ay] of pts) push(ax, ay);
      lastCtrlX = lastCtrlY = null;
      x = ex; y = ey;
    } else if (C === 'Z') {
      if (cur) cur.closed = true;
      x = startX; y = startY;
      cur = null;
      lastCtrlX = lastCtrlY = null;
    } else {
      // Неизвестная команда — дальше не разбираем: лучше меньше деталей,
      // чем «съехавший» путь.
      break;
    }
    lastCmd = cmd;
    // Защита от пустого токена команды без аргументов.
    if (!isNum() && /^[a-zA-Z]$/.test(tokens[i] ?? '')) continue;
  }
  return subpaths;
}

/**
 * Замена Path2D для Node.
 *
 * Хранит подпути в виде ломаных в «пользовательских» единицах пути
 * (для ручек это миллиметры от точки установки).
 */
export class Path2DShim {
  constructor(d) {
    /** @type {Array<Array<[number,number]>>} */
    this.subpaths = d ? parseSvgPath(d) : [];
  }

  /** Габарит пути в его собственных единицах. */
  bbox() {
    let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
    for (const sp of this.subpaths) {
      for (const [x, y] of sp) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
    if (!Number.isFinite(minX)) return null;
    return { x1: minX, y1: minY, x2: maxX, y2: maxY };
  }
}

/** Установить Path2DShim глобально, если Path2D ещё нет (вызов идемпотентен). */
export function installPath2D() {
  if (typeof globalThis.Path2D === 'undefined') globalThis.Path2D = Path2DShim;
  return globalThis.Path2D;
}
