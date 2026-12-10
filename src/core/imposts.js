/**
 * Раскладка импостов (dp.builder_lay_impost) — функциональный двойник референса.
 * 
 * Импост — горизонтальный или вертикальный делитель рамы/створки.
 * Алгоритм:
 *   1. Разбить прямоугольник на N частей по горизонтали или вертикали
 *   2. Учесть ширину импоста (профиль делителя)
 *   3. Вернуть координаты каждой ячейки и импостов
 * 
 * Поддерживает:
 *   - Равномерное деление (splitEvenly)
 *   - Деление по заданным размерам (splitBySizes)
 *   - Вложенные импосты (рекурсивное деление ячеек)
 */

/**
 * @typedef {Object} ImpostLayout
 * @property {Array<{x:number,y:number,w:number,h:number}>} cells — ячейки (световые проёмы)
 * @property {Array<{x:number,y:number,w:number,h:number,dir:'h'|'v'}>} impostProfiles — профили импостов
 */

/**
 * Равномерное деление прямоугольника на N частей.
 * @param {number} totalSize — общий размер (ширина или высота)
 * @param {number} count — количество частей
 * @param {number} impostWidth — ширина профиля импоста
 * @returns {number[]} размеры каждой части
 */
export function splitEvenly(totalSize, count, impostWidth = 0) {
  if (count <= 0) return [];
  if (count === 1) return [totalSize];
  const available = totalSize - impostWidth * (count - 1);
  const partSize = available / count;
  return Array.from({ length: count }, () => partSize);
}

/**
 * Деление по заданным размерам. Последний элемент подстраивается.
 * @param {number} totalSize — общий размер
 * @param {number[]} sizes — желаемые размеры (последний может быть скорректирован)
 * @param {number} impostWidth — ширина профиля импоста
 * @returns {number[]} фактические размеры
 */
export function splitBySizes(totalSize, sizes, impostWidth = 0) {
  if (!sizes.length) return [];
  if (sizes.length === 1) return [totalSize];
  
  const totalImposts = impostWidth * (sizes.length - 1);
  const specifiedSum = sizes.slice(0, -1).reduce((s, v) => s + v, 0);
  const lastSize = totalSize - totalImposts - specifiedSum;
  
  return [...sizes.slice(0, -1), Math.max(0, lastSize)];
}

/**
 * Создать раскладку импостов для прямоугольной области.
 * @param {Object} opts
 * @param {number} opts.width — ширина области
 * @param {number} opts.height — высота области
 * @param {number} [opts.hCount=1] — количество частей по горизонтали
 * @param {number} [opts.vCount=1] — количество частей по вертикали
 * @param {number} [opts.impostWidth=0] — ширина профиля импоста
 * @param {number[]} [opts.hSizes] — явные ширины колонок (вместо hCount)
 * @param {number[]} [opts.vSizes] — явные высоты строк (вместо vCount)
 * @returns {ImpostLayout}
 */
export function layImposts(opts) {
  const {
    width, height,
    hCount = 1, vCount = 1,
    impostWidth = 0,
    hSizes, vSizes,
  } = opts;

  // Определяем размеры колонок и строк
  const colWidths = hSizes 
    ? splitBySizes(width, hSizes, impostWidth)
    : splitEvenly(width, hCount, impostWidth);
  const rowHeights = vSizes
    ? splitBySizes(height, vSizes, impostWidth)
    : splitEvenly(height, vCount, impostWidth);

  const cells = [];
  const impostProfiles = [];

  let y = 0;
  for (let r = 0; r < rowHeights.length; r++) {
    let x = 0;
    for (let c = 0; c < colWidths.length; c++) {
      // Ячейка
      cells.push({ x, y, w: colWidths[c], h: rowHeights[r] });
      
      // Вертикальный импост после ячейки (кроме последней колонки)
      if (c < colWidths.length - 1) {
        impostProfiles.push({
          x: x + colWidths[c],
          y,
          w: impostWidth,
          h: rowHeights[r],
          dir: 'v',
        });
      }
      x += colWidths[c] + (c < colWidths.length - 1 ? impostWidth : 0);
    }
    
    // Горизонтальный импост после строки (кроме последней строки)
    if (r < rowHeights.length - 1) {
      impostProfiles.push({
        x: 0,
        y: y + rowHeights[r],
        w: width,
        h: impostWidth,
        dir: 'h',
      });
    }
    y += rowHeights[r] + (r < rowHeights.length - 1 ? impostWidth : 0);
  }

  return { cells, impostProfiles };
}

/**
 * Рекурсивная раскладка: каждая ячейка может быть разделена дальше.
 * @param {Object} root — корневая область {width, height}
 * @param {Object} tree — дерево деления: {hCount, vCount, impostWidth, children?: [{...}]}
 *   children[i] соответствует i-й ячейке; если отсутствует — ячейка не делится
 * @returns {{cells: Array, impostProfiles: Array}}
 */
export function layImpostsRecursive(root, tree) {
  const layout = layImposts({
    width: root.width,
    height: root.height,
    hCount: tree.hCount ?? 1,
    vCount: tree.vCount ?? 1,
    impostWidth: tree.impostWidth ?? 0,
    hSizes: tree.hSizes,
    vSizes: tree.vSizes,
  });

  const allCells = [];
  const allImposts = [...layout.impostProfiles];

  for (let i = 0; i < layout.cells.length; i++) {
    const cell = layout.cells[i];
    const childTree = tree.children?.[i];
    
    if (childTree) {
      // Рекурсивно делим ячейку
      const sub = layImpostsRecursive(
        { width: cell.w, height: cell.h },
        childTree,
      );
      // Смещаем координаты подъячеек и импостов
      for (const sc of sub.cells) {
        allCells.push({ x: cell.x + sc.x, y: cell.y + sc.y, w: sc.w, h: sc.h });
      }
      for (const si of sub.impostProfiles) {
        allImposts.push({ x: cell.x + si.x, y: cell.y + si.y, w: si.w, h: si.h, dir: si.dir });
      }
    } else {
      allCells.push(cell);
    }
  }

  return { cells: allCells, impostProfiles: allImposts };
}

/**
 * Построить структуру конструкции из дерева импостов.
 * Возвращает элементы: рама, створки, импосты, заполнения.
 * @param {Object} opts
 * @param {number} opts.width — наружная ширина
 * @param {number} opts.height — наружная высота
 * @param {number} opts.frameWidth — ширина профиля рамы
 * @param {Object} opts.tree — дерево импостов
 * @param {Object} [opts.panelConfig] — конфигурация ячеек: {index: {kind:'sash'|'fixed', glazingType, ...}}
 * @returns {{frame, panels, mullions, glasses}}
 */
export function buildConstruction(opts) {
  const { width, height, frameWidth, tree, panelConfig = {} } = opts;

  // Внутренняя область (без рамы)
  const innerW = width - 2 * frameWidth;
  const innerH = height - 2 * frameWidth;

  const layout = layImpostsRecursive(
    { width: innerW, height: innerH },
    tree,
  );

  // Смещаем всё внутрь рамы
  const panels = layout.cells.map((cell, i) => {
    const cfg = panelConfig[i] || {};
    return {
      index: i,
      x: frameWidth + cell.x,
      y: frameWidth + cell.y,
      width: cell.w,
      height: cell.h,
      kind: cfg.kind || 'fixed',
      glazingType: cfg.glazingType || null,
      hinge: cfg.hinge || null,
      opening: cfg.opening || null,
    };
  });

  const mullions = layout.impostProfiles.map((imp, i) => ({
    index: i,
    x: frameWidth + imp.x,
    y: frameWidth + imp.y,
    width: imp.w,
    height: imp.h,
    direction: imp.dir,
  }));

  return {
    frame: { x: 0, y: 0, width, height, profileWidth: frameWidth },
    panels,
    mullions,
  };
}
