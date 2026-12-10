/**
 * Отрисовка фасада изделия в SVG.
 *
 * Собственный рендерер: строит чертёж по геометрии (computeGeometry).
 * Показывает раму, импосты, створки, направление открывания, размеры
 * и элементы визуализации (ручки, петли, маркеры заполнений).
 */

import { renderVisualizationElement, getVisualizationElement } from './visualization.js';

const SCALE = 0.35; // px на мм
const PAD = 40;

/**
 * @param {object} geom — результат computeGeometry
 * @param {object} [opts]
 * @param {Record<string,string>} [opts.openings] — panelId → тип открывания для подписи
 * @param {boolean} [opts.showDimensions]
 * @param {Map} [opts.visElements] — кэш элементов визуализации из loadVisualizationElements
 * @returns {string} SVG-разметка
 */
export function renderElevationSvg(geom, opts = {}) {
  const showDimensions = opts.showDimensions !== false;
  const visElements = opts.visElements || null;
  const w = geom.outer.width;
  const h = geom.outer.height;
  const width = w * SCALE + PAD * 2;
  const height = h * SCALE + PAD * 2;
  const ox = PAD;
  const oy = PAD;

  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width.toFixed(0)} ${height.toFixed(0)}" width="${width.toFixed(0)}" height="${height.toFixed(0)}" role="img" aria-label="Фасад изделия ${w}×${h} мм">`);
  parts.push(`<rect x="0" y="0" width="${width.toFixed(0)}" height="${height.toFixed(0)}" fill="#ffffff"/>`);

  // Внешний контур рамы
  parts.push(`<rect x="${ox}" y="${oy}" width="${(w * SCALE).toFixed(2)}" height="${(h * SCALE).toFixed(2)}" fill="#f4f7fb" stroke="#233348" stroke-width="2"/>`);

  // Внутреннее поле
  const iw = geom.frame.innerWidth * SCALE;
  const ih = geom.frame.innerHeight * SCALE;
  const ix = ox + (w - geom.frame.innerWidth) / 2 * SCALE;
  const iy = oy + (h - geom.frame.innerHeight) / 2 * SCALE;
  parts.push(`<rect x="${ix.toFixed(2)}" y="${iy.toFixed(2)}" width="${iw.toFixed(2)}" height="${ih.toFixed(2)}" fill="#e8f0f9"/>`);

  // Панели
  for (const p of geom.panels) {
    const x = ix + sumBefore(geom, p.col, 'col') * SCALE;
    const y = iy + sumBefore(geom, p.row, 'row') * SCALE;
    const pw = p.sashWidth * SCALE;
    const ph = p.sashHeight * SCALE;
    const fill = p.isSash ? '#d6e6f7' : '#eef4fb';
    parts.push(`<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${pw.toFixed(2)}" height="${ph.toFixed(2)}" fill="${fill}" stroke="#3d5871" stroke-width="1.2"/>`);

    // Стекло
    const gx = x + (p.sashWidth - p.glazingWidth) / 2 * SCALE;
    const gy = y + (p.sashHeight - p.glazingHeight) / 2 * SCALE;
    parts.push(`<rect x="${gx.toFixed(2)}" y="${gy.toFixed(2)}" width="${(p.glazingWidth * SCALE).toFixed(2)}" height="${(p.glazingHeight * SCALE).toFixed(2)}" fill="#cfe3f7" stroke="#7fa3c4" stroke-width="0.8"/>`);

    if (p.isSash) {
      const hint = openingGlyph(p, x, y, pw, ph);
      if (hint) parts.push(hint);
      
      // Элементы визуализации (ручки, петли)
      if (visElements) {
        const handleElem = getVisualizationElement(visElements, 'Ручка_нажимная');
        if (handleElem && p.opening !== 'none') {
          const hinge = p.hinge ?? 'left';
          const hx = hinge === 'left' ? x + pw - 8 * SCALE : x + 8 * SCALE;
          const hy = y + ph * 0.45;
          const svgPart = renderVisualizationElement(handleElem, {
            x: hx, y: hy, scale: SCALE * 0.6, mirrorX: hinge === 'right',
          });
          if (svgPart) parts.push(svgPart);
        }
      }
    }
  }

  // Размерные линии
  if (showDimensions) {
    parts.push(dimensionHorizontal(ox, oy + h * SCALE + 18, w * SCALE, w));
    parts.push(dimensionVertical(ox - 18, oy, h * SCALE, h));
  }

  // Подпись
  parts.push(`<text x="${ox}" y="${oy + h * SCALE + 38}" font-family="Arial, sans-serif" font-size="11" fill="#5a6b7d">${w} × ${h} мм · створок: ${geom.panels.filter((p) => p.isSash).length} из ${geom.panels.length}</text>`);

  parts.push('</svg>');
  return parts.join('\n');
}

function sumBefore(geom, index, axis) {
  // Смещение до панели: сумма предыдущих размеров + импосты между ними
  const mull = axis === 'col' ? geom.mullions.filter((m) => m.orientation === 'vertical').length : 0;
  let acc = 0;
  let count = 0;
  for (const p of geom.panels) {
    const i = axis === 'col' ? p.col : p.row;
    if (i < index) { acc += axis === 'col' ? p.sashWidth : p.sashHeight; count += 1; }
  }
  // Более надёжно: пересчитываем по сетке
  const dims = axis === 'col'
    ? [...new Set(geom.panels.map((p) => p.col))].sort((a, b) => a - b)
    : [...new Set(geom.panels.map((p) => p.row))].sort((a, b) => a - b);
  let off = 0;
  for (const d of dims) {
    if (d >= index) break;
    const p = geom.panels.find((q) => (axis === 'col' ? q.col : q.row) === d);
    off += (axis === 'col' ? p.sashWidth : p.sashHeight);
    off += axis === 'col' ? 82 : 82; // ширина импоста — упрощение для отрисовки
  }
  return off;
}

function openingGlyph(p, x, y, pw, ph) {
  const cx = x + pw / 2;
  const cy = y + ph / 2;
  const r = Math.min(pw, ph) * 0.42;
  // Треугольник, показывающий сторону открывания
  if (p.opening === 'none') return null;
  const hinge = p.hinge ?? 'left';
  let d;
  if (hinge === 'left') d = `M ${x + 4} ${y + 4} L ${x + r} ${cy} L ${x + 4} ${y + ph - 4}`;
  else if (hinge === 'right') d = `M ${x + pw - 4} ${y + 4} L ${x + pw - r} ${cy} L ${x + pw - 4} ${y + ph - 4}`;
  else if (hinge === 'top') d = `M ${x + 4} ${y + 4} L ${cx} ${y + r} L ${x + pw - 4} ${y + 4}`;
  else d = `M ${x + 4} ${y + ph - 4} L ${cx} ${y + ph - r} L ${x + pw - 4} ${y + ph - 4}`;
  return `<path d="${d}" fill="none" stroke="#1f6feb" stroke-width="1" stroke-dasharray="3 2"/>`;
}

function dimensionHorizontal(x, y, widthPx, mm) {
  return [
    `<line x1="${x}" y1="${y}" x2="${(x + widthPx).toFixed(2)}" y2="${y}" stroke="#8899aa" stroke-width="0.8"/>`,
    `<line x1="${x}" y1="${y - 4}" x2="${x}" y2="${y + 4}" stroke="#8899aa" stroke-width="0.8"/>`,
    `<line x1="${(x + widthPx).toFixed(2)}" y1="${y - 4}" x2="${(x + widthPx).toFixed(2)}" y2="${y + 4}" stroke="#8899aa" stroke-width="0.8"/>`,
    `<text x="${(x + widthPx / 2).toFixed(2)}" y="${(y + 14)}" font-family="Arial, sans-serif" font-size="10" fill="#5a6b7d" text-anchor="middle">${mm}</text>`,
  ].join('\n');
}

function dimensionVertical(x, y, heightPx, mm) {
  return [
    `<line x1="${x}" y1="${y}" x2="${x}" y2="${(y + heightPx).toFixed(2)}" stroke="#8899aa" stroke-width="0.8"/>`,
    `<line x1="${x - 4}" y1="${y}" x2="${x + 4}" y2="${y}" stroke="#8899aa" stroke-width="0.8"/>`,
    `<line x1="${x - 4}" y1="${(y + heightPx).toFixed(2)}" x2="${x + 4}" y2="${(y + heightPx).toFixed(2)}" stroke="#8899aa" stroke-width="0.8"/>`,
    `<text x="${x - 6}" y="${(y + heightPx / 2).toFixed(2)}" font-family="Arial, sans-serif" font-size="10" fill="#5a6b7d" text-anchor="middle" transform="rotate(-90 ${x - 6} ${(y + heightPx / 2).toFixed(2)})">${mm}</text>`,
  ].join('\n');
}