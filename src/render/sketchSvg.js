/**
 * Отрисовка эскиза в SVG по командам CanvasRecorder.
 *
 * Нужен для проверки: команды у PDF и SVG одни и те же, поэтому если SVG
 * выглядит как эскиз в конструкторе, то и PDF нарисован правильно. Chrome
 * показывает SVG, а PDF-просмотрщика в тестовом окружении нет.
 *
 * Это не «второй рисователь»: геометрию, цвета и текст считает drawSchema,
 * здесь только сериализация уже готовых команд.
 */

import { flattenOnWhite } from './canvasRecorder.js';

const r2 = (v) => Math.round(v * 100) / 100;

function css(color) {
  const c = flattenOnWhite(color);
  return `rgb(${c.r},${c.g},${c.b})`;
}

function pathData(subpaths) {
  const out = [];
  for (const sp of subpaths) {
    if (!sp.pts.length) continue;
    out.push(`M ${r2(sp.pts[0][0])} ${r2(sp.pts[0][1])}`);
    for (let i = 1; i < sp.pts.length; i += 1) out.push(`L ${r2(sp.pts[i][0])} ${r2(sp.pts[i][1])}`);
    if (sp.closed) out.push('Z');
  }
  return out.join(' ');
}

/**
 * @param {Array<object>} commands — CanvasRecorder.commands
 * @param {object} [opts]
 * @param {number} [opts.width] — ширина холста, px
 * @param {number} [opts.height] — высота холста, px
 * @returns {string} SVG-разметка
 */
export function sketchToSvg(commands, opts = {}) {
  const w = opts.width ?? 200;
  const h = opts.height ?? 200;
  const defs = [];
  const body = [];
  let clipId = 0;
  let gradId = 0;
  // Стек активных обрезок: в SVG они задаются атрибутом на элементе, поэтому
  // для каждой новой обрезки заводим отдельный clipPath и применяем к группе.
  const clipStack = [];

  const clipAttr = () => (clipStack.length ? ` clip-path="url(#${clipStack[clipStack.length - 1]})"` : '');

  for (const cmd of commands) {
    if (cmd.t === 'clip') {
      clipId += 1;
      const id = `c${clipId}`;
      defs.push(`<clipPath id="${id}"><path d="${pathData(cmd.path)}"/></clipPath>`);
      clipStack.push(id);
      continue;
    }

    if (cmd.t === 'fill') {
      if (cmd.style.kind === 'linear-gradient') {
        gradId += 1;
        const id = `g${gradId}`;
        const st = cmd.style;
        const stops = st.stops.slice().sort((a, b) => a.offset - b.offset)
          .map((s) => `<stop offset="${r2(s.offset * 100)}%" stop-color="${css(s.color)}"/>`)
          .join('');
        defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" `
          + `x1="${r2(st.x0)}" y1="${r2(st.y0)}" x2="${r2(st.x1)}" y2="${r2(st.y1)}">${stops}</linearGradient>`);
        body.push(`<path d="${pathData(cmd.path)}" fill="url(#${id})"${clipAttr()}/>`);
      } else {
        body.push(`<path d="${pathData(cmd.path)}" fill="${css(cmd.style.color)}"${clipAttr()}/>`);
      }
      continue;
    }

    if (cmd.t === 'stroke') {
      const dash = cmd.dash && cmd.dash.length ? ` stroke-dasharray="${cmd.dash.map(r2).join(' ')}"` : '';
      body.push(`<path d="${pathData(cmd.path)}" fill="none" stroke="${css(cmd.style.color)}" `
        + `stroke-width="${r2(cmd.width)}" stroke-linecap="${cmd.cap}" stroke-linejoin="${cmd.join}"${dash}${clipAttr()}/>`);
      continue;
    }

    if (cmd.t === 'text') {
      const deg = (cmd.angle * 180) / Math.PI;
      const tr = deg ? ` transform="rotate(${r2(deg)} ${r2(cmd.x)} ${r2(cmd.y)})"` : '';
      const weight = cmd.weight === 'bold' ? ' font-weight="bold"' : '';
      body.push(`<text x="${r2(cmd.x)}" y="${r2(cmd.y)}" font-family="Arial, Helvetica, sans-serif" `
        + `font-size="${r2(cmd.size)}" fill="${css(cmd.color)}"${weight}${tr}${clipAttr()}>${escapeXml(cmd.text)}</text>`);
    }
  }

  // Обрезки закрываются по выходу из области: drawSchema всегда парный
  // save/restore вокруг клипа, поэтому стек просто сбрасываем в конце.
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${r2(w)}" height="${r2(h)}" viewBox="0 0 ${r2(w)} ${r2(h)}">`,
    defs.length ? `<defs>${defs.join('')}</defs>` : '',
    ...body,
    '</svg>',
  ].filter(Boolean).join('\n');
}

function escapeXml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
