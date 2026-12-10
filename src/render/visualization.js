/**
 * Визуализация элементов конструкции на SVG-чертеже.
 * 
 * Использует SVG-пути из cat.elm_visualization для отрисовки:
 * - Ручек (оконная, скоба, банан, комби, треугольная)
 * - Петель (дверные, оконные)
 * - Маркеров заполнений (стеклопакет, жалюзи, рольставни, москитка)
 * - Геометрических фигур (круг, квадрат, ромб, прямоугольник)
 * - Ошибок и предупреждений
 * 
 * Функциональный двойник cat.elm_visualization референса.
 */

/**
 * @typedef {Object} VisualizationElement
 * @property {string} ref
 * @property {string} name
 * @property {string} [predefined_name]
 * @property {string} [svg_path] — SVG path data или JSON-описание линии
 * @property {number} rotate — поворот (-1 = авто, 0 = нет, иначе градусы)
 * @property {number} offset — смещение
 * @property {string} [side] — "Изнутри" | "Снаружи"
 * @property {number} elm_side — 0=изнутри, 1=снаружи, -1=обе стороны
 * @property {number} cx — центр X (относительный)
 * @property {number} cy — центр Y (относительный)
 * @property {number} angle_hor — горизонтальный угол поворота
 * @property {number} priority — приоритет отрисовки
 * @property {number} mode — режим
 */

/**
 * Предопределённые элементы визуализации (загружаются из БД).
 * Ключ — predefined_name или name.
 */
let _elementsCache = null;

/**
 * Загрузить элементы визуализации из БД.
 *
 * Источник — собственная таблица viz_elements (прежде справочник MDM
 * cat.elm_visualization, удалённый вместе с остальными).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function loadVisualizationElements(db) {
  if (_elementsCache) return _elementsCache;

  _elementsCache = new Map();
  try {
    const rows = db.prepare(
      `SELECT ref, code AS id, name, predefined_name, svg_path, rotate, offset, side,
              elm_side, cx, cy, angle_hor, priority, mode
         FROM viz_elements
        ORDER BY priority DESC`
    ).all();

    for (const row of rows) {
      // Индекс по predefined_name
      if (row.predefined_name) {
        _elementsCache.set(row.predefined_name, row);
      }
      // Индекс по name
      _elementsCache.set(row.name, row);
      // Индекс по ref
      _elementsCache.set(row.ref, row);
      // Индекс по id
      if (row.id) _elementsCache.set(row.id, row);
    }
  } catch {
    // Таблицы нет — работаем без элементов визуализации.
    // Это не ошибка: справочники MDM заменены базой материалов.
  }
  return _elementsCache;
}

/** Сбросить кэш (для тестов). */
export function resetVisualizationCache() {
  _elementsCache = null;
}

/**
 * Получить элемент визуализации по имени или predefined_name.
 * @param {Map} elements — кэш из loadVisualizationElements
 * @param {string} key — имя, predefined_name, ref или id
 * @returns {VisualizationElement|null}
 */
export function getVisualizationElement(elements, key) {
  return elements.get(key) || null;
}

/**
 * Отрендерить элемент визуализации как SVG <g> с трансформацией.
 * @param {VisualizationElement} elem
 * @param {Object} opts
 * @param {number} opts.x — позиция X на чертеже
 * @param {number} opts.y — позиция Y на чертеже
 * @param {number} [opts.scale=1] — масштаб
 * @param {number} [opts.rotation=0] — дополнительный поворот (градусы)
 * @param {boolean} [opts.mirrorX=false] — зеркальное отражение по X
 * @returns {string} SVG-фрагмент (<g>...</g>) или пустая строка
 */
export function renderVisualizationElement(elem, opts = {}) {
  if (!elem || !elem.svg_path) return '';
  
  const { x = 0, y = 0, scale = 1, rotation = 0, mirrorX = false } = opts;
  
  // Проверяем, не JSON ли это (линейные элементы)
  if (elem.svg_path.startsWith('{')) {
    return renderLineElement(elem, opts);
  }
  
  // Вычисляем трансформацию
  const transforms = [];
  transforms.push(`translate(${x},${y})`);
  if (scale !== 1) transforms.push(`scale(${scale})`);
  
  // Поворот элемента
  const totalRotation = rotation + (elem.angle_hor || 0);
  if (totalRotation !== 0) {
    transforms.push(`rotate(${totalRotation})`);
  }
  if (mirrorX) transforms.push('scale(-1,1)');
  
  const transformAttr = transforms.length ? ` transform="${transforms.join(' ')}"` : '';
  
  return `<g${transformAttr}><path d="${escapeXml(elem.svg_path.trim())}" fill="currentColor" stroke="none"/></g>`;
}

/**
 * Отрендерить линейный элемент (JSON-описание).
 * Формат: {"method":"subpath_outer", "strokeWidth":N, "strokeColor":"color", ...}
 */
function renderLineElement(elem, opts) {
  try {
    const config = JSON.parse(elem.svg_path);
    const { x = 0, y = 0 } = opts;
    const strokeWidth = config.strokeWidth || 1;
    const strokeColor = config.strokeColor || 'black';
    const dashArray = config.dashArray ? config.dashArray.join(',') : null;
    
    // Для линейных элементов нужен контекст (координаты контура),
    // поэтому возвращаем описание вместо прямого рендера
    return `<!-- line-element: ${config.method} stroke=${strokeWidth} color=${strokeColor}${dashArray ? ` dash=${dashArray}` : ''} -->`;
  } catch {
    return '';
  }
}

/**
 * Отрендерить все элементы для створки/ячейки.
 * @param {Map} elements — кэш
 * @param {Object} panelOpts
 * @param {number} panelOpts.x — X ячейки
 * @param {number} panelOpts.y — Y ячейки
 * @param {number} panelOpts.width — ширина ячейки
 * @param {number} panelOpts.height — высота ячейки
 * @param {string} panelOpts.kind — 'sash' | 'fixed'
 * @param {string} [panelOpts.glazingType] — тип заполнения
 * @param {string} [panelOpts.hinge] — 'left' | 'right'
 * @param {string} [panelOpts.opening] — 'casement' | 'tilt' | 'tilt-turn'
 * @param {boolean} [panelOpts.insideView=true] — вид изнутри
 * @returns {string[]} массив SVG-фрагментов
 */
export function renderPanelElements(elements, panelOpts) {
  const parts = [];
  const { x, y, width, height, kind, glazingType, hinge, opening, insideView = true } = panelOpts;
  
  // Маркер заполнения (центр ячейки)
  const centerX = x + width / 2;
  const centerY = y + height / 2;
  
  if (glazingType) {
    const glassKey = insideView ? 'Стеклопакет' : 'Стеклопакет';
    const glassElem = getVisualizationElement(elements, glassKey);
    if (glassElem) {
      parts.push(renderVisualizationElement(glassElem, { x: centerX, y: centerY }));
    }
  }
  
  // Ручка (для створок)
  if (kind === 'sash' && opening && opening !== 'none') {
    const handleKey = hinge === 'right' ? 'Ручка_нажимная' : 'Ручка_нажимная';
    const handleElem = getVisualizationElement(elements, handleKey);
    if (handleElem) {
      // Позиция ручки: на стороне, противоположной петле, на высоте ~1м от низа
      const handleX = hinge === 'left' ? x + width - 30 : x + 30;
      const handleY = y + height * 0.45;
      const mirror = hinge === 'right';
      parts.push(renderVisualizationElement(handleElem, {
        x: handleX, y: handleY, mirrorX: mirror,
      }));
    }
  }
  
  return parts;
}

/** Экранирование XML-спецсимволов в SVG path. */
function escapeXml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Список всех доступных элементов визуализации (для UI).
 * @param {Map} elements
 * @returns {Array<{name:string, predefined_name:string, hasSvg:boolean}>}
 */
export function listVisualizationElements(elements) {
  const seen = new Set();
  const result = [];
  for (const [key, elem] of elements) {
    if (seen.has(elem.ref)) continue;
    seen.add(elem.ref);
    result.push({
      name: elem.name,
      predefined_name: elem.predefined_name || '',
      hasSvg: !!elem.svg_path,
      side: elem.side || '',
      elm_side: elem.elm_side,
    });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}
