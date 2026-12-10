/**
 * Конвейер пересчёта геометрии эскиза окна.
 * 
 * Основано на документе "Архитектура-эскиза.md" — точное воспроизведение
 * алгоритма из похожего приложения.
 * 
 * Два пространства координат:
 *   Модель: миллиметры, начало в левом НИЖНЕМ углу, Y вверх
 *   Холст:  пиксели, начало в левом ВЕРХНЕМ углу, Y вниз
 */

// ─── Толщины профилей (из БД или дефолтные) ─────────────────────────

export const DEFAULT_WIDTHS = {
  bottom: 39,    // нижний профиль рамы
  top: 110,      // верхний профиль рамы  
  side: 40,      // боковые стойки рамы
  sash: 38,      // горизонтальный профиль створки
  sash_v: 10,    // вертикальный профиль створки
  gap: 1,        // зазор между элементами
  bottom_h: 39,  // высота нижнего профиля
  gap_sash: 4,   // зазор между створками
  edge: 10,      // отступ створки от кромки просвета
  gap_top: 3,    // зазор сверху створки
  gap_bottom: 6, // зазор снизу створки
  trim: 9,       // подрезка профиля
};

/**
 * Загрузить ширины профилей из БД.
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {Object} W_
 */
export function loadWidths(db) {
  // TODO: читать из cat.production_params или cat.nom
  // Пока используем дефолтные значения
  return { ...DEFAULT_WIDTHS };
}

// ─── Модель ──────────────────────────────────────────────────────────

/**
 * @typedef {Object} SketchModel
 * @property {number} width — ширина изделия, мм
 * @property {number} height — высота изделия, мм
 * @property {number[]} vlines — X вертикальных импостов, мм (абсолютные координаты)
 * @property {number[]} hlines — Y горизонтальных импостов, мм (абсолютные координаты)
 * @property {number[]} sashes — индексы панелей, которые являются створками
 * @property {string} glass — артикул заполнения
 */

/**
 * Создать пустую модель.
 */
export function createModel(width = 1400, height = 1400) {
  return {
    width,
    height,
    vlines: [],
    hlines: [],
    sashes: [],
    glass: '',
  };
}

// ─── Шаг 2: Панели ───────────────────────────────────────────────────

/**
 * @typedef {Object} Panel
 * @property {number} i — сквозной индекс
 * @property {number} col — колонка
 * @property {number} row — строка
 * @property {number} x1,y1,x2,y2 — габарит панели, мм
 */

/**
 * Разбить модель на панели (декартово произведение импостов).
 * @param {SketchModel} model
 * @returns {Panel[]}
 */
export function panels(model) {
  const xs = [0, ...model.vlines.slice().sort((a, b) => a - b), model.width];
  const ys = [0, ...model.hlines.slice().sort((a, b) => a - b), model.height];
  
  const result = [];
  let idx = 0;
  for (let j = 0; j < ys.length - 1; j++) {
    for (let i = 0; i < xs.length - 1; i++) {
      result.push({
        i: idx++,
        col: i,
        row: j,
        x1: xs[i],
        y1: ys[j],
        x2: xs[i + 1],
        y2: ys[j + 1],
      });
    }
  }
  return result;
}

// ─── Шаг 3: Просвет панели ───────────────────────────────────────────

/**
 * Вычислить просвет панели (вычесть толщину профилей коробки).
 * Только внешние кромки изделия сужают просвет.
 * @param {Panel} p
 * @param {SketchModel} model
 * @param {Object} W — ширины профилей
 * @returns {{x1,y1,x2,y2}}
 */
export function clearanceOf(p, model, W) {
  const eps = 0.5;
  const atLeft   = Math.abs(p.x1) < eps;
  const atRight  = Math.abs(p.x2 - model.width) < eps;
  const atBottom = Math.abs(p.y1) < eps;
  const atTop    = Math.abs(p.y2 - model.height) < eps;
  
  const sW = W.side;
  const bH = W.bottom_h;
  const tH = W.top;
  
  return {
    x1: p.x1 + (atLeft ? sW : 0),
    x2: p.x2 - (atRight ? sW : 0),
    y1: p.y1 + (atBottom ? bH : 0),
    y2: p.y2 - (atTop ? tH : 0),
  };
}

// ─── Шаг 4: Отступы створки ──────────────────────────────────────────

/**
 * Вычислить отступы створки от кромки просвета.
 * У края рамы: edge (10мм). Между двумя створками: gap_sash/2 (2мм).
 */
export function sashOffsets(panelIdx, ps, sashSet, W) {
  const p = ps[panelIdx];
  const left = W.edge;
  const right = W.edge;
  
  // Проверяем соседей по горизонтали
  const leftNeighbor = ps.find(q => q.i !== panelIdx && 
    Math.abs(q.x2 - p.x1) < 0.5 && 
    Math.abs(q.y1 - p.y1) < 0.5 && 
    Math.abs(q.y2 - p.y2) < 0.5);
  const rightNeighbor = ps.find(q => q.i !== panelIdx && 
    Math.abs(q.x1 - p.x2) < 0.5 && 
    Math.abs(q.y1 - p.y1) < 0.5 && 
    Math.abs(q.y2 - p.y2) < 0.5);
  
  return {
    left: (leftNeighbor && sashSet.has(leftNeighbor.i)) ? W.gap_sash / 2 : left,
    right: (rightNeighbor && sashSet.has(rightNeighbor.i)) ? W.gap_sash / 2 : right,
  };
}

// ─── Шаг 5: Габарит створки ──────────────────────────────────────────

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * Вычислить габарит створки внутри просвета панели.
 */
export function sashRect(p, z, off, W) {
  const zw = z.x2 - z.x1;
  const zh = z.y2 - z.y1;
  
  const w = clamp(zw - off.left - off.right, 0, zw);
  const h = clamp(zh - W.gap_top - W.gap_bottom, 0, zh);
  
  const x1 = Math.min(Math.max(z.x1, z.x1 + off.left), Math.max(z.x1, z.x2 - w));
  const y1 = Math.min(Math.max(z.y1, z.y1 + W.gap_bottom), Math.max(z.y1, z.y2 - h));
  const x2 = Math.min(z.x2, x1 + w);
  const y2 = Math.min(z.y2, y1 + h);
  
  return { x1, y1, x2, y2, w: x2 - x1, h: y2 - y1 };
}

// ─── Полный расчёт геометрии ─────────────────────────────────────────

/**
 * @typedef {Object} ComputedElement
 * @property {string} type — 'frame'|'impost'|'sash'|'glass'|'sash_profile_h'|'sash_profile_v'
 * @property {number} x1,y1,x2,y2 — координаты в мм
 * @property {number} [panelIdx] — индекс панели
 */

/**
 * Полный расчёт всех элементов эскиза.
 * @param {SketchModel} model
 * @param {Object} [W] — ширины профилей
 * @returns {{panels: Panel[], elements: ComputedElement[], sashRects: Object[]}}
 */
export function computeSketch(model, W = DEFAULT_WIDTHS) {
  const ps = panels(model);
  const sashSet = new Set(model.sashes);
  const elements = [];
  const sashRects = [];
  
  // Профили коробки (рама)
  elements.push({ type: 'frame', x1: 0, y1: 0, x2: model.width, y2: W.bottom_h, label: 'bottom' });
  elements.push({ type: 'frame', x1: 0, y1: model.height - W.top, x2: model.width, y2: model.height, label: 'top' });
  elements.push({ type: 'frame', x1: 0, y1: 0, x2: W.side, y2: model.height, label: 'left' });
  elements.push({ type: 'frame', x1: model.width - W.side, y1: 0, x2: model.width, y2: model.height, label: 'right' });
  
  // Импосты
  for (const x of model.vlines) {
    elements.push({ type: 'impost', x1: x, y1: 0, x2: x, y2: model.height, dir: 'v' });
  }
  for (const y of model.hlines) {
    elements.push({ type: 'impost', x1: 0, y1: y, x2: model.width, y2: y, dir: 'h' });
  }
  
  // Панели
  for (const p of ps) {
    const z = clearanceOf(p, model, W);
    
    if (sashSet.has(p.i)) {
      // Створка
      const off = sashOffsets(p.i, ps, sashSet, W);
      const sr = sashRect(p, z, off, W);
      sashRects[p.i] = sr;
      
      elements.push({ type: 'sash', ...sr, panelIdx: p.i });
      
      // Заполнение створки
      elements.push({
        type: 'glass',
        x1: sr.x1 + W.sash_v, y1: sr.y1 + W.sash,
        x2: sr.x2 - W.sash_v, y2: sr.y2 - W.sash,
        panelIdx: p.i,
      });
      
      // Профили створки (горизонтальные)
      elements.push({ type: 'sash_profile_h', x1: sr.x1 + W.trim, y1: sr.y1, x2: sr.x2 - W.trim, y2: sr.y1 + W.sash, panelIdx: p.i });
      elements.push({ type: 'sash_profile_h', x1: sr.x1 + W.trim, y1: sr.y2 - W.sash, x2: sr.x2 - W.trim, y2: sr.y2, panelIdx: p.i });
      
      // Профили створки (вертикальные)
      elements.push({ type: 'sash_profile_v', x1: sr.x1, y1: sr.y1, x2: sr.x1 + W.sash_v, y2: sr.y2, panelIdx: p.i });
      elements.push({ type: 'sash_profile_v', x1: sr.x2 - W.sash_v, y1: sr.y1, x2: sr.x2, y2: sr.y2, panelIdx: p.i });
    } else {
      // Глухая панель — заполнение прямо в просвете
      elements.push({
        type: 'glass',
        x1: z.x1, y1: z.y1,
        x2: z.x2, y2: z.y2,
        panelIdx: p.i,
      });
    }
  }
  
  return { panels: ps, elements, sashRects };
}

// ─── Рендеринг на Canvas ─────────────────────────────────────────────

/**
 * Нарисовать эскиз на Canvas.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} cssWidth — ширина canvas в CSS px
 * @param {number} cssHeight — высота canvas в CSS px
 * @param {SketchModel} model
 * @param {Object} [opts]
 */
export function drawSketch(ctx, cssWidth, cssHeight, model, opts = {}) {
  const W = opts.widths || DEFAULT_WIDTHS;
  const hoverPanel = opts.hoverPanel ?? -1;
  const selectedPanel = opts.selectedPanel ?? -1;
  
  // Шаг 1: fit()
  const MARGIN = 40;
  const scale = Math.min(
    (cssWidth - 2 * MARGIN) / model.width,
    (cssHeight - 2 * MARGIN) / model.height,
  );
  const ox = (cssWidth - model.width * scale) / 2;
  const oy = (cssHeight + model.height * scale) / 2;
  
  const X = (x) => ox + x * scale;
  const Y = (y) => oy - y * scale;
  const PX = (mm) => mm * scale;
  
  // Расчёт геометрии
  const { panels: ps, elements } = computeSketch(model, W);
  
  // Очистка
  ctx.clearRect(0, 0, cssWidth, cssHeight);
  
  // Z-order отрисовки
  
  // 1. Фон изделия
  ctx.fillStyle = '#f8f8f8';
  ctx.fillRect(X(0), Y(model.height), PX(model.width), PX(model.height));
  
  // 2. Профили коробки
  ctx.fillStyle = '#8B7355';
  for (const e of elements) {
    if (e.type === 'frame') {
      ctx.fillRect(X(e.x1), Y(e.y2), PX(e.x2 - e.x1), PX(e.y2 - e.y1));
    }
  }
  
  // 3. Импосты
  ctx.strokeStyle = '#6B5B45';
  ctx.lineWidth = 2;
  for (const e of elements) {
    if (e.type === 'impost') {
      ctx.beginPath();
      if (e.dir === 'v') {
        ctx.moveTo(X(e.x1), Y(e.y1));
        ctx.lineTo(X(e.x2), Y(e.y2));
      } else {
        ctx.moveTo(X(e.x1), Y(e.y1));
        ctx.lineTo(X(e.x2), Y(e.y2));
      }
      ctx.stroke();
    }
  }
  
  // 4. Панели: заполнение → профили створки → контур
  for (const e of elements) {
    if (e.type === 'glass') {
      // Градиент стекла
      const grd = ctx.createLinearGradient(X(e.x1), Y(e.y2), X(e.x2), Y(e.y1));
      grd.addColorStop(0, '#ddeeff');
      grd.addColorStop(0.5, '#d0ddff');
      grd.addColorStop(1, '#eeffff');
      ctx.fillStyle = grd;
      ctx.fillRect(X(e.x1), Y(e.y2), PX(e.x2 - e.x1), PX(e.y2 - e.y1));
    }
    if (e.type === 'sash_profile_h' || e.type === 'sash_profile_v') {
      ctx.fillStyle = '#A0896C';
      ctx.fillRect(X(e.x1), Y(e.y2), PX(e.x2 - e.x1), PX(e.y2 - e.y1));
    }
    if (e.type === 'sash') {
      ctx.strokeStyle = '#5a4a3a';
      ctx.lineWidth = 1;
      ctx.strokeRect(X(e.x1), Y(e.y2), PX(e.x2 - e.x1), PX(e.y2 - e.y1));
    }
  }
  
  // 5. Подсветка элемента под курсором / выделение
  for (const p of ps) {
    if (p.i === hoverPanel || p.i === selectedPanel) {
      const z = clearanceOf(p, model, W);
      ctx.fillStyle = p.i === selectedPanel ? 'rgba(31,111,235,0.15)' : 'rgba(255,255,0,0.1)';
      ctx.fillRect(X(z.x1), Y(z.y2), PX(z.x2 - z.x1), PX(z.y2 - z.y1));
      if (p.i === selectedPanel) {
        ctx.strokeStyle = '#1f6feb';
        ctx.lineWidth = 2;
        ctx.strokeRect(X(z.x1), Y(z.y2), PX(z.x2 - z.x1), PX(z.y2 - z.y1));
      }
    }
  }
  
  // 6. Контур изделия
  ctx.strokeStyle = '#233348';
  ctx.lineWidth = 2;
  ctx.strokeRect(X(0), Y(model.height), PX(model.width), PX(model.height));
  
  // 7. Размерные линии
  drawDimensionH(ctx, X, Y, PX, 0, model.width, -20, `${model.width}`);
  drawDimensionV(ctx, X, Y, PX, 0, model.height, -20, `${model.height}`);
  
  // Размеры ячеек
  ctx.font = '11px Arial';
  ctx.fillStyle = '#555';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const p of ps) {
    const pw = Math.round(p.x2 - p.x1);
    const ph = Math.round(p.y2 - p.y1);
    ctx.fillText(`${pw}×${ph}`, X((p.x1 + p.x2) / 2), Y((p.y1 + p.y2) / 2));
  }
  
  // Маркеры створок
  const sashSet = new Set(model.sashes);
  for (const p of ps) {
    if (!sashSet.has(p.i)) continue;
    const z = clearanceOf(p, model, W);
    const cx = X((z.x1 + z.x2) / 2);
    const cy = Y((z.y1 + z.y2) / 2);
    const hw = PX(z.x2 - z.x1) * 0.35;
    const hh = PX(z.y2 - z.y1) * 0.45;
    
    ctx.beginPath();
    ctx.strokeStyle = '#1f6feb';
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1;
    // Треугольник (петля слева по умолчанию)
    ctx.moveTo(cx - hw, cy - hh);
    ctx.lineTo(cx + hw * 0.3, cy);
    ctx.lineTo(cx - hw, cy + hh);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  
  return { scale, ox, oy, panels: ps };
}

// ─── Размерные линии ─────────────────────────────────────────────────

function drawDimensionH(ctx, X, Y, PX, x1, x2, yOffset, label) {
  const y = Y(0) - yOffset;
  ctx.strokeStyle = '#8899aa';
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.moveTo(X(x1), y); ctx.lineTo(X(x2), y);
  ctx.moveTo(X(x1), y - 4); ctx.lineTo(X(x1), y + 4);
  ctx.moveTo(X(x2), y - 4); ctx.lineTo(X(x2), y + 4);
  ctx.stroke();
  ctx.fillStyle = '#5a6b7d';
  ctx.font = '10px Arial';
  ctx.textAlign = 'center';
  ctx.fillText(label, X((x1 + x2) / 2), y + 14);
}

function drawDimensionV(ctx, X, Y, PX, y1, y2, xOffset, label) {
  const x = X(0) + xOffset;
  ctx.strokeStyle = '#8899aa';
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.moveTo(x, Y(y1)); ctx.lineTo(x, Y(y2));
  ctx.moveTo(x - 4, Y(y1)); ctx.lineTo(x + 4, Y(y1));
  ctx.moveTo(x - 4, Y(y2)); ctx.lineTo(x + 4, Y(y2));
  ctx.stroke();
  ctx.save();
  ctx.translate(x - 8, Y((y1 + y2) / 2));
  ctx.rotate(-Math.PI / 2);
  ctx.fillStyle = '#5a6b7d';
  ctx.font = '10px Arial';
  ctx.textAlign = 'center';
  ctx.fillText(label, 0, 0);
  ctx.restore();
}

// ─── Обратная задача: hit test ───────────────────────────────────────

/**
 * Определить панель по координатам мыши (в px).
 * @returns {number} индекс панели или -1
 */
export function hitTest(px, py, cssWidth, cssHeight, model, W = DEFAULT_WIDTHS) {
  const MARGIN = 40;
  const scale = Math.min(
    (cssWidth - 2 * MARGIN) / model.width,
    (cssHeight - 2 * MARGIN) / model.height,
  );
  const ox = (cssWidth - model.width * scale) / 2;
  const oy = (cssHeight + model.height * scale) / 2;
  
  // px → мм
  const mx = (px - ox) / scale;
  const my = (oy - py) / scale; // Y перевёрнут
  
  const ps = panels(model);
  for (const p of ps) {
    if (mx >= p.x1 && mx <= p.x2 && my >= p.y1 && my <= p.y2) {
      return p.i;
    }
  }
  return -1;
}
