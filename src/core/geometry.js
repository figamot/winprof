/**
 * Геометрия изделия.
 *
 * Собственная модель: изделие задаётся габаритами, профильной системой
 * (ширины профилей и фальцев) и сеткой створок (строки × колонки).
 * Поддерживается дерево импостов для сложной раскладки.
 * Расчёт возвращает размеры фальцев каждой створки и длины профилей.
 *
 * Все размеры — миллиметры, целые числа (полумиллиметры округляются вверх
 * на границе элемента, чтобы не терять материал).
 */

import { layImpostsRecursive } from './imposts.js';

const mm = (v) => Math.round(Number(v));
const ceilMm = (v) => Math.ceil(Number(v) - 1e-9);

/**
 * @typedef {object} ProfileSystem
 * @property {string} id
 * @property {number} frameWidth      ширина профиля рамы, мм
 * @property {number} sashWidth       ширина профиля створки, мм
 * @property {number} mullionWidth    ширина импоста, мм
 * @property {number} beadWidth       ширина штапика, мм
 * @property {number} frameRebate     фальц рамы (глубина), мм
 * @property {number} sashRebate      фальц створки, мм
 * @property {number} gap             зазор между створкой и рамой, мм
 * @property {number} mullionGap      зазор импоста, мм
 * @property {number} minWidth        минимальная ширина створки, мм
 * @property {number} minHeight       минимальная высота створки, мм
 * @property {number} maxSashWeight   максимальный вес створки, кг
 */

/**
 * Проверить корректность описания профильной системы.
 * @param {ProfileSystem} ps
 */
export function validateProfileSystem(ps) {
  const required = ['id', 'frameWidth', 'sashWidth', 'mullionWidth', 'beadWidth', 'frameRebate', 'sashRebate', 'gap'];
  const errors = [];
  for (const key of required) {
    if (ps[key] === undefined || ps[key] === null) errors.push(`missing ${key}`);
    else if (typeof ps[key] === 'number' && !Number.isFinite(ps[key])) errors.push(`${key} not finite`);
  }
  for (const key of ['frameWidth', 'sashWidth', 'mullionWidth', 'beadWidth']) {
    if (typeof ps[key] === 'number' && ps[key] <= 0) errors.push(`${key} must be > 0`);
  }
  return errors;
}

/**
 * Вычислить геометрию изделия.
 *
 * @param {object} p
 * @param {number} p.width         ширина изделия, мм
 * @param {number} p.height        высота изделия, мм
 * @param {ProfileSystem} p.system
 * @param {Array<{id: string, row: number, col: number, rowSpan?: number, colSpan?: number, kind: 'sash'|'fixed', hinge?: 'left'|'right'|'top'|'bottom', opening?: 'casement'|'tilt'|'tilt-turn'|'none'}>} p.panels
 * @param {object} [p.layout]      { rows, cols } — если не задано, выводится из panels
 * @param {object} [p.impostTree]  дерево импостов для layImpostsRecursive (опционально)
 * @returns {{frame: object, panels: Array<object>, mullions: Array<object>, outer: object}}
 */
export function computeGeometry({ width, height, system, panels, layout, impostTree }) {
  const errs = validateProfileSystem(system);
  if (errs.length) throw new Error(`profile system invalid: ${errs.join('; ')}`);

  const W = mm(width);
  const H = mm(height);
  if (!(W > 0) || !(H > 0)) throw new Error('width and height must be positive');

  const { frameWidth: fw, sashWidth: sw, mullionWidth: mw, gap } = system;

  // Внутренний проём рамы
  const innerW = W - 2 * fw;
  const innerH = H - 2 * fw;
  if (innerW <= 0 || innerH <= 0) throw new Error('frame does not fit: inner opening is not positive');

  // === Режим дерева импостов (новая раскладка) ===
  if (impostTree) {
    const impLayout = layImpostsRecursive(
      { width: innerW, height: innerH },
      { ...impostTree, impostWidth: impostTree.impostWidth ?? mw },
    );

    const mullions = impLayout.impostProfiles.map((imp, i) => ({
      id: `imp-${i}`,
      orientation: imp.dir === 'v' ? 'vertical' : 'horizontal',
      length: imp.dir === 'v' ? mm(imp.h) : mm(imp.w),
      x: mm(imp.x), y: mm(imp.y),
      width: mm(imp.w), height: mm(imp.h),
    }));

    const outPanels = [];
    for (let i = 0; i < panels.length && i < impLayout.cells.length; i++) {
      const panel = panels[i];
      const cell = impLayout.cells[i];
      const isSash = panel.kind === 'sash';
      const profileW = isSash ? sw : fw;
      const glazWidth = mm(cell.w) - 2 * profileW - 2 * gap;
      const glazHeight = mm(cell.h) - 2 * profileW - 2 * gap;
      if (glazWidth <= 0 || glazHeight <= 0) {
        throw new Error(`panel ${panel.id}: glazing area is not positive`);
      }
      outPanels.push({
        id: panel.id, kind: panel.kind,
        row: panel.row ?? i + 1, col: panel.col ?? 1,
        rowSpan: 1, colSpan: 1,
        hinge: panel.hinge ?? null, opening: panel.opening ?? 'none',
        sashWidth: mm(cell.w), sashHeight: mm(cell.h),
        glazingWidth: ceilMm(glazWidth), glazingHeight: ceilMm(glazHeight),
        glazingAreaM2: ceilMm(glazWidth) * ceilMm(glazHeight) / 1e6,
        isSash,
      });
    }

    const frame = {
      width: W, height: H, perimeter: 2 * (W + H),
      horizontalLength: W, verticalLength: H,
      pieces: [
        { type: 'horizontal', count: 2, length: W },
        { type: 'vertical', count: 2, length: H },
      ],
      innerWidth: innerW, innerHeight: innerH,
    };
    return { outer: { width: W, height: H }, frame, panels: outPanels, mullions };
  }

  // === Старая сеточная раскладка (обратная совместимость) ===
  // Сетка: берём из layout, иначе выводим из панелей.
  // Индексы нормализуем к 1-based: клиент может прислать 0-based (или 0),
  // из-за чего Math.max(...) давал 0 и валидация падала.
  if (!Array.isArray(panels) || panels.length === 0) {
    throw new Error('layout must have positive rows and cols: нет ни одной панели');
  }
  const idx = (v, fallback) => (Number.isFinite(Number(v)) ? Math.max(1, Math.floor(Number(v)) || 1) : fallback);
  const normRows = panels.map((p) => idx(p.row, 1));
  const normCols = panels.map((p) => idx(p.col, 1));
  const rows = layout?.rows > 0 ? Math.floor(layout.rows) : Math.max(...normRows);
  const cols = layout?.cols > 0 ? Math.floor(layout.cols) : Math.max(...normCols);
  if (!(rows > 0) || !(cols > 0)) throw new Error('layout must have positive rows and cols');

  // Ширины колонок: делим поровну с учётом импостов
  const colWidths = splitEvenly(innerW - mw * (cols - 1), cols);
  const rowHeights = splitEvenly(innerH - mw * (rows - 1), rows);

  // Профили импостов
  const mullions = [];
  for (let c = 1; c < cols; c += 1) {
    const x = sum(colWidths.slice(0, c)) + mw * (c - 1);
    mullions.push({ id: `vm-${c}`, orientation: 'vertical', length: innerH, x, y: 0 });
  }
  for (let r = 1; r < rows; r += 1) {
    const y = sum(rowHeights.slice(0, r)) + mw * (r - 1);
    mullions.push({ id: `hm-${r}`, orientation: 'horizontal', length: innerW, x: 0, y });
  }

  const outPanels = [];
  for (let pi = 0; pi < panels.length; pi += 1) {
    const panel = panels[pi];
    // Нормализованные индексы: 0 в данных означает «первая полоса»
    const r = normRows[pi] - 1;
    const c = normCols[pi] - 1;
    const rSpan = Math.max(1, Math.floor(Number(panel.rowSpan)) || 1);
    const cSpan = Math.max(1, Math.floor(Number(panel.colSpan)) || 1);
    if (r < 0 || c < 0 || r + rSpan > rows || c + cSpan > cols) {      throw new Error(`panel ${panel.id}: spans outside layout`);
    }
    const cellW = sum(colWidths.slice(c, c + cSpan)) + mw * (cSpan - 1);
    const cellH = sum(rowHeights.slice(r, r + rSpan)) + mw * (rSpan - 1);

    const isSash = panel.kind === 'sash';
    // Габарит створки — вся ячейка; фальц (видимая часть заполнения) минус профиль
    const sashW = cellW;
    const sashH = cellH;
    const profileW = isSash ? sw : fw;
    const glazWidth = sashW - 2 * profileW - 2 * gap;
    const glazHeight = sashH - 2 * profileW - 2 * gap;
    if (glazWidth <= 0 || glazHeight <= 0) {
      throw new Error(`panel ${panel.id}: glazing area is not positive`);
    }

    const minW = isSash ? (system.minWidth ?? 0) : 0;
    const minH = isSash ? (system.minHeight ?? 0) : 0;
    if (sashW < minW || sashH < minH) {
      throw new Error(`panel ${panel.id}: size ${sashW}x${sashH} below minimum ${minW}x${minH}`);
    }

    outPanels.push({
      id: panel.id,
      kind: panel.kind,
      row: panel.row,
      col: panel.col,
      rowSpan: rSpan,
      colSpan: cSpan,
      hinge: panel.hinge ?? null,
      opening: panel.opening ?? 'none',
      sashWidth: sashW,
      sashHeight: sashH,
      glazingWidth: ceilMm(glazWidth),
      glazingHeight: ceilMm(glazHeight),
      glazingAreaM2: ceilMm(glazWidth) * ceilMm(glazHeight) / 1e6,
      isSash,
    });
  }

  // Длины профилей рамы (по внешнему габариту, стык 45°)
  const frame = {
    width: W,
    height: H,
    perimeter: 2 * (W + H),
    horizontalLength: W,
    verticalLength: H,
    pieces: [
      { type: 'horizontal', count: 2, length: W },
      { type: 'vertical', count: 2, length: H },
    ],
    innerWidth: innerW,
    innerHeight: innerH,
  };

  return { outer: { width: W, height: H }, frame, panels: outPanels, mullions };
}

/** Разделить длину на n частей как можно поровне, остаток — первым частям */
export function splitEvenly(total, n) {
  if (n <= 0) throw new Error('splitEvenly: n must be > 0');
  const base = Math.floor(total / n);
  const rem = total - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rem ? 1 : 0));
}

const sum = (arr) => arr.reduce((s, v) => s + v, 0);
