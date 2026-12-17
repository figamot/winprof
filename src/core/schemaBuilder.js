import { pickRuleDetailed } from './cnnRules.js';

/**
 * Ядро построителя ОкнаПрофи — модель «дерево контуров + профили».
 *
 * Воспроизводит модель данных референса (см. docs/builder-deep-analysis.md):
 *   constructions: [{cnstr, parent, kind, x, y}]  — дерево контуров
 *   coordinates:   [{cnstr, elm, elm_type, x1,y1,x2,y2, inset, nom, len}]
 *
 * kind: 0 = глухой контур (рама/импост), 5 = створка
 *
 * В отличие от сетки панелей, здесь каждый профиль — отдельный элемент
 * с абсолютными координатами, как в референсе.
 */

// ─── Ширины профилей (мм) ────────────────────────────────────────────

export const CONSTRUCTIVE_DEFAULTS = {
  frame: 78,        // профиль рамы (дерево-алюминий)
  frameInner: 68,   // внутренняя часть
  // Свои ширины сторон рамы и створки (мм). `null` — «как общая» (frame /
  // sash): сторона берёт ширину общего профиля. Нужны, когда верх, низ или
  // боковины пилятся из профиля другой ширины (например, нижняя рама шире).
  // Своя ширина стороны меняет полосу кольца на эскизе, отступ полости с этой
  // стороны и длину встречных деталей при обрезке по углу.
  //
  // Ноль — это не «как общая», а «этой стороны нет»: полоса не рисуется, а
  // материал не входит в спецификацию. Поэтому «пусто» и «0» различаются:
  // пустое поле хранится как null, явный ноль — как 0.
  frameLeft: null, frameTop: null, frameRight: null, frameBottom: null,
  sash: 81,         // профиль створки
  sashLeft: null, sashTop: null, sashRight: null, sashBottom: null,
  impost: 118,      // импост дерево-алюминий
  shtapik: 45,      // штапик: ширина профиля (мм)
  shtapikInset: 0,  // штапик: отступ от внутреннего края рамы до внешнего края штапика (мм, может быть <0)
  // Зазор между штапиком и импостом (мм, может быть <0). Штапик отодвигается
  // от кромки импоста на эту величину: и кольцо в полости, и полоса на самом
  // импосте. По умолчанию 0 — штапик вплотную к кромке, как раньше.
  shtapikImpostInset: 0,
  glazingGap: 28,   // зазор между рамой и створкой
  // Отступ стекла от края контура створки, мм (может быть <0 — стекло заходит
  // под профиль). Один и тот же для всех сторон — прежнее поведение и общее
  // значение для старых систем, у которых стороны ещё не заданы.
  sashGlassInset: 109,
  // Отступ стекла в створке по сторонам, мм (может быть <0). Верх, низ, право
  // и лево настраиваются отдельно: стеклопакет можно сместить в полости, а не
  // только уменьшить со всех сторон одинаково. Если стороны не заданы, они
  // берут значение sashGlassInset (см. setConstructive).
  sashGlassInsetTop: 109,
  sashGlassInsetBottom: 109,
  sashGlassInsetRight: 109,
  sashGlassInsetLeft: 109,
  fixedGlassInset: 40, // отступ стекла от края глухого контура
  // Дополнительный отступ стеклопакета от импоста (мм, может быть <0).
  // Складывается с базовым отступом (sashGlassInset / fixedGlassInset) только
  // на тех сторонах полости, которые примыкают к импосту. По умолчанию 0 —
  // поведение не меняется, размеры из справочника остаются как есть.
  impostGlassInset: 0,
  onlayOffset: 20,  // смещение слоя накладки наружу
  impostEdgeInset: 0, // отступ импоста от края проёма рамы (мм, может быть отрицательным)
  // Зазор импост–импост на пересечении (мм, может быть <0).
  // Встречный импост упирается торцом в кромку сквозного и обрезается по его
  // ширине. Этот зазор отодвигает торец ещё дальше: между деревянными
  // деталями остаётся шов, как у накладок (onlayMullionGap). Ноль — торец
  // вплотную к кромке, поведение по умолчанию.
  impostMullionGap: 0,
  onlayMullionEdge: 20, // торец накладки импоста: отступ от торца импоста (мм, может быть <0)
  // Зазор между накладками двух импостов на их пересечении (мм).
  // Накладки импостов шире самих импостов (118 против 80), поэтому на стыке
  // они налезали друг на друга. Каждая укорачивается на этот зазор со стороны
  // пересечения, между ними остаётся видимый шов.
  onlayMullionGap: 0,
  onlayMullionWidth: 118, // ширина накладки импоста (мм), независима от ширины импоста
  onlayFrame: 68,   // профиль накладки рамы
  onlaySash: 39,    // профиль накладки створки
  sashOnlayInset: 0, // отступ накладки створки от контура створки (мм)
};

/**
 * Ключи отступа стекла в створке по сторонам.
 *
 * `left` — левая сторона створки, `top` — верх, `right` — правая, `bottom` —
 * низ. Общий `sashGlassInset` остаётся значением для старых систем и для тех
 * сторон, у которых своя величина не задана.
 */
export const SASH_GLASS_INSET_KEYS = {
  top: 'sashGlassInsetTop',
  bottom: 'sashGlassInsetBottom',
  right: 'sashGlassInsetRight',
  left: 'sashGlassInsetLeft',
};

/** Активные размеры конструктива (мм). Меняются с холста, см. setConstructive. */
export const PROFILE_WIDTHS = { ...CONSTRUCTIVE_DEFAULTS };

/**
 * Переопределить размеры конструктива (мм). Нечисловые значения игнорируются.
 * Возвращает итоговый набор.
 */
export function setConstructive(values = {}) {
  const v = values || {};
  for (const [k, value] of Object.entries(v)) {
    if (!(k in CONSTRUCTIVE_DEFAULTS)) continue;
    // Пустое значение — «как общая ширина»: возвращаем значение по умолчанию
    // (у своих ширин сторон это null). Явный 0 остаётся нулём и означает,
    // что элемента нет.
    if (value === null || value === undefined || value === '') {
      PROFILE_WIDTHS[k] = CONSTRUCTIVE_DEFAULTS[k];
      continue;
    }
    const n = Number(value);
    if (Number.isFinite(n)) PROFILE_WIDTHS[k] = n;
  }
  // Старые системы хранят один общий отступ стекла в створке — стороны у них
  // ещё не заданы. Если пришёл только `sashGlassInset`, подставляем его во все
  // стороны: иначе они остались бы с дефолтными 109 и стеклопакет изменил бы
  // размер после обновления. Заданные стороны не трогаем.
  if (Object.prototype.hasOwnProperty.call(v, 'sashGlassInset')) {
    for (const key of Object.values(SASH_GLASS_INSET_KEYS)) {
      if (!Object.prototype.hasOwnProperty.call(v, key)) {
        PROFILE_WIDTHS[key] = PROFILE_WIDTHS.sashGlassInset;
      }
    }
  }
  return { ...PROFILE_WIDTHS };
}

/** Ключи своих ширин сторон рамы и створки. `null` — общая ширина (frame/sash). */
export const SIDE_WIDTH_KEYS = {
  frame: { left: 'frameLeft', top: 'frameTop', right: 'frameRight', bottom: 'frameBottom' },
  sash: { left: 'sashLeft', top: 'sashTop', right: 'sashRight', bottom: 'sashBottom' },
};

/**
 * Ширины сторон кольца рамы или створки, мм.
 *
 * У стороны может быть своя ширина: `null` — «как общая», 0 — стороны нет.
 * Углы: `left` — Рама/Створка Лев, `top` — Верх, `right` — Прав, `bottom` — Низ.
 *
 * @param {'frame'|'sash'} kind
 * @returns {{left:number, top:number, right:number, bottom:number}}
 */
export function sideWidths(kind) {
  const isSash = kind === 'sash';
  const base = Math.max(0, Number(isSash ? PROFILE_WIDTHS.sash : PROFILE_WIDTHS.frame) || 0);
  const keys = SIDE_WIDTH_KEYS[isSash ? 'sash' : 'frame'];
  const pick = (key) => {
    const v = PROFILE_WIDTHS[key];
    // Пусто — «как общая». Явный 0 — стороны нет: полоса шириной 0 не
    // рисуется, а её материал не считается.
    if (v === null || v === undefined) return base;
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, n) : base;
  };
  return {
    left: pick(keys.left),
    top: pick(keys.top),
    right: pick(keys.right),
    bottom: pick(keys.bottom),
  };
}

// ─── Визуализация объёма накладок ────────────────────────────────────

/**
 * Настройки объёма слоёв. Все — множители: 1 — базовый вид, 0 — плоская
 * заливка, 2 — подчёркнутый рельеф. Позволяют подобрать выразительность под
 * вкус, не меняя геометрию и цвет.
 *
 * onlay* — алюминиевые накладки, wood* — дерево (рама, импост, створка, штапик).
 */
export const VISUAL_DEFAULTS = {
  onlayVolume: 0.55,    // глубина градиента поперёк полосы
  onlayShadow: 0.55,    // мягкая тень под деталью
  onlayEdge: 1,         // контур (тёмная кромка)
  woodVolume: 0.5,      // глубина светотени на профиле дерева
  woodShadow: 0.4,      // тень под профилем дерева
  woodEdge: 1,          // контур дерева и штапика
};

/** Активные настройки визуализации. */
export const VISUAL_STATE = { ...VISUAL_DEFAULTS };

/** Границы ползунков: [мин, макс, шаг]. */
export const VISUAL_RANGE = {
  onlayVolume: [0, 2, 0.05],
  onlayShadow: [0, 2, 0.05],
  onlayEdge: [0, 2, 0.05],
  woodVolume: [0, 2, 0.05],
  woodShadow: [0, 2, 0.05],
  woodEdge: [0, 2, 0.05],
};

/**
 * Переопределить настройки визуализации. Значения вне диапазона
 * зажимаются, нечисловые игнорируются.
 * @returns {Object} итоговый набор
 */
export function setVisual(values = {}) {
  for (const [k, v] of Object.entries(values)) {
    if (!(k in VISUAL_DEFAULTS)) continue;
    const n = Number(v);
    if (!Number.isFinite(n)) continue;
    const [lo, hi] = VISUAL_RANGE[k];
    VISUAL_STATE[k] = Math.max(lo, Math.min(hi, n));
  }
  return { ...VISUAL_STATE };
}

/** Сбросить настройки визуализации к значениям по умолчанию. */
export function resetVisual() {
  Object.assign(VISUAL_STATE, VISUAL_DEFAULTS);
  return { ...VISUAL_STATE };
}

/** Значения для сохранения в конструктив (числа). */
export function visualValues() {
  return { ...VISUAL_STATE };
}

/**
 * Параметры отрисовки накладки: отклонения тона, тень, контур.
 * Считаются от VISUAL_STATE, чтобы рендерер не дублировал арифметику.
 */
export function onlayLook() {
  const v = VISUAL_STATE;
  return {
    // отклонения тона по градиенту (доли)
    grad: [-0.30, -0.10, 0.16, 0, -0.14, -0.32].map((d) => d * v.onlayVolume),
    shadow: { blur: 3 * v.onlayShadow, offsetY: 1.5 * v.onlayShadow, alpha: 0.30 * v.onlayShadow },
    edge: { width: 0.8 * v.onlayEdge, tone: -0.38 * Math.min(1, v.onlayEdge), on: v.onlayEdge > 0.01 },
  };
}

/**
 * Параметры отрисовки дерева. Светотень мягче, чем у алюминия: дерево —
 * матовый материал, глубоких бликов на нём не бывает.
 */
export function woodLook() {
  const v = VISUAL_STATE;
  return {
    // отклонения тона поперёк профиля (доли)
    grad: [-0.14, -0.04, 0.06, 0, -0.10].map((d) => d * v.woodVolume),
    shadow: { blur: 2 * v.woodShadow, offsetY: 1 * v.woodShadow, alpha: 0.22 * v.woodShadow },
    edge: { width: 0.8 * v.woodEdge, tone: -0.22 * Math.min(1, v.woodEdge), on: v.woodEdge > 0.01 },
  };
}

/** Сбросить размеры к значениям по умолчанию. */
export function resetConstructive() {
  Object.assign(PROFILE_WIDTHS, CONSTRUCTIVE_DEFAULTS);
  return { ...PROFILE_WIDTHS };
}

// ─── Цвета и текстуры слоёв ──────────────────────────────────────────

/**
 * Настройки цвета по слоям. Значения — ссылки и hex из справочника cat.clrs:
 *   woodColor  — цвет дерева (палитра Sikkens), один на раму, импост, створку и штапик;
 *   onlayColor — цвет алюминиевых накладок (палитра RAL);
 *   woodTexture — порода дерева: задаёт рисунок волокон, а не тон.
 *
 * Hex хранится рядом со ссылкой, чтобы движок не зависел от справочника.
 */
export const COLOR_DEFAULTS = {
  woodColor: '',       // ref cat.clrs
  woodHex: '',         // #rrggbb
  onlayColor: '',      // ref cat.clrs
  onlayHex: '',
  woodTexture: '',     // порода дерева
};

/** Активные цвета слоёв. */
export const COLOR_STATE = { ...COLOR_DEFAULTS };

/** Значения по умолчанию, если цвет не выбран (совпадают с прежней отрисовкой). */
export const FALLBACK_PALETTE = {
  wood: '#8B6B47',
  onlay: '#9AA5B1',
};

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

/** Проверить и нормализовать hex-цвет. Возвращает '' для невалидного. */
export function normalizeHex(v) {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  if (!HEX_RE.test(s)) return '';
  return s.toUpperCase();
}

/**
 * Переопределить цвета слоёв. Невалидные hex игнорируются (остаётся прежний).
 * @returns {Object} итоговый набор
 */
export function setColors(values = {}) {
  for (const [k, v] of Object.entries(values)) {
    if (!(k in COLOR_DEFAULTS)) continue;
    if (k.endsWith('Hex')) {
      const hex = normalizeHex(v);
      if (hex) COLOR_STATE[k] = hex;
      else if (v === '') COLOR_STATE[k] = '';
      continue;
    }
    COLOR_STATE[k] = v == null ? '' : String(v);
  }
  return { ...COLOR_STATE };
}

/** Сбросить цвета к значениям по умолчанию. */
export function resetColors() {
  Object.assign(COLOR_STATE, COLOR_DEFAULTS);
  return { ...COLOR_STATE };
}

/** Осветлить (k > 0) или затемнить (k < 0) hex-цвет. k в диапазоне −1..1. */
export function shadeHex(hex, k) {
  const src = normalizeHex(hex) || '#000000';
  const n = parseInt(src.slice(1), 16);
  let r = (n >> 16) & 255;
  let g = (n >> 8) & 255;
  let b = n & 255;
  if (k >= 0) {
    r = Math.round(r + (255 - r) * k);
    g = Math.round(g + (255 - g) * k);
    b = Math.round(b + (255 - b) * k);
  } else {
    const m = 1 + k;
    r = Math.round(r * m);
    g = Math.round(g * m);
    b = Math.round(b * m);
  }
  const h = (v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`.toUpperCase();
}

/** Относительная светлота hex-цвета (0 — чёрный, 1 — белый). */
export function lightnessOf(hex) {
  const src = normalizeHex(hex);
  if (!src) return 0.5;
  const n = parseInt(src.slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Рисунок волокон для породы дерева.
 *
 * Параметры выводятся детерминированно из названия породы: одинаковое имя
 * всегда даёт одинаковый рисунок, разные породы — заметно разные. Плотность
 * волокон зависит от темноты породы (тёмные породы — плотнее слой).
 *
 * @param {string} name — название породы
 * @param {string} [hex] — тон породы
 * @returns {{density:number, amp:number, seed:number, strength:number, wavy:boolean, pores:boolean}}
 */
export function grainOf(name, hex) {
  const text = String(name || '');
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const u = (h >>> 0) / 4294967295;
  const dark = 1 - lightnessOf(hex || FALLBACK_PALETTE.wood);
  return {
    density: 3 + Math.round(u * 5),          // линий на 100 мм
    amp: 0.4 + u * 2.2,                      // амплитуда волны, мм
    seed: (h >>> 0) % 9973,
    strength: 0.10 + dark * 0.16,            // контраст волокон
    wavy: u > 0.45,                          // свилеватая порода
    pores: u > 0.72,                         // крупные поры (дуб, ясень)
  };
}

/**
 * Итоговая палитра для отрисовки: производные тона из выбранных цветов.
 *
 * По умолчанию берёт цвета из общего состояния конструктора. Но у каждого
 * изделия свои цвета, и рисовать чужой эскиз по общему состоянию нельзя:
 * в заказе все эскизы перекрашивались бы под последнее сохранённое окно.
 * Поэтому можно передать свои значения — тогда общее состояние не читается.
 *
 * @param {{woodHex?:string, onlayHex?:string, woodTexture?:string, woodColor?:string}} [over]
 * @returns {Object} {wood, woodDark, woodLight, woodEdge, alu, aluLight, aluDark, texture}
 */
export function resolvePalette(over = null) {
  const woodHex = over?.woodHex !== undefined ? over.woodHex : COLOR_STATE.woodHex;
  const onlayHex = over?.onlayHex !== undefined ? over.onlayHex : COLOR_STATE.onlayHex;
  const woodTexture = over?.woodTexture !== undefined ? over.woodTexture : COLOR_STATE.woodTexture;
  const woodColor = over?.woodColor !== undefined ? over.woodColor : COLOR_STATE.woodColor;

  const wood = normalizeHex(woodHex) || FALLBACK_PALETTE.wood;
  const onlay = normalizeHex(onlayHex) || FALLBACK_PALETTE.onlay;
  return {
    wood,
    woodDark: shadeHex(wood, -0.25),
    // Штапик того же цвета, что и дерево: это та же порода и тот же лак.
    // Отличается он не тоном, а светотенью профиля и контуром (woodLook).
    woodLight: wood,
    woodEdge: shadeHex(wood, -0.18),
    alu: onlay,
    aluLight: shadeHex(onlay, 0.12),
    aluDark: shadeHex(onlay, -0.15),
    texture: woodTexture
      ? grainOf(woodTexture, woodTexture === woodColor ? wood : undefined)
      : null,
  };
}

/**
 * Флаги построителя (builder_props в референсе).
 */
export const DEFAULT_BUILDER_PROPS = {
  auto_lines: true,      // автоматические размерные линии
  custom_lines: true,    // пользовательские линии
  cnns: true,            // соединения
  visualization: true,   // ручки/петли
  txts: true,            // подписи
  glass_regions: true,   // области стекла
  profile_regions: true, // области профилей
  rounding: 0,           // округление размеров
  mosquito: false,       // москитная сетка
  jalousie: false,       // жалюзи
  grid: 50,              // шаг сетки, мм
  mirror: false,         // зеркально
  articles: 0,           // артикулы на чертеже
  glass_numbers: false,  // нумерация стёкол
  bw: false,             // чёрно-белый
  mode: 0,
  onlay_regions: '',
};

/**
 * Глобальные правила габарита и площади.
 *
 * Это НЕ свойство отдельного изделия, а настройка конструктива на всю
 * программу: как считать размер и площадь окна. Живёт в constructive_settings
 * рядом с ширинами профилей и меняется в панели «Конструктив».
 *
 * attachInSize — считать габарит и площадь вместе с приставными профилями
 * (добор, эркер, соединитель рам). По умолчанию выключено: раньше в заказ шёл
 * габарит только по раме, и включать это молча нельзя — площади и суммы в уже
 * сохранённых заказах разъехались бы. См. adaptGeometry.
 *
 * addOnlaysOutside — добавлять ли алюминиевые накладки снаружи. По умолчанию
 * включено: раньше накладки строились всегда, и их материалы (профиль
 * накладки, клипсы, уголки, уплотнители) уже входили в спецификацию. Снятая
 * галка убирает слой накладок целиком — с эскиза, из подсказок и из расчёта.
 */
export const SIZE_DEFAULTS = { attachInSize: false, addOnlaysOutside: true };

/** Активные правила габарита и площади. */
export const SIZE_STATE = { ...SIZE_DEFAULTS };

/**
 * Переопределить правила габарита. Булевы значения принимаются как есть,
 * числа и строки приводятся: из базы приходит 1/0.
 * @returns {Object} итоговый набор
 */
export function setSizeOptions(values = {}) {
  for (const [k, v] of Object.entries(values)) {
    if (!(k in SIZE_DEFAULTS)) continue;
    SIZE_STATE[k] = v === true || v === 1 || v === '1' || v === 'true';
  }
  return { ...SIZE_STATE };
}

/** Текущие правила габарита и площади. */
export function sizeOptions() {
  return { ...SIZE_STATE };
}

/** Сбросить правила габарита к значениям по умолчанию. */
export function resetSizeOptions() {
  Object.assign(SIZE_STATE, SIZE_DEFAULTS);
  return { ...SIZE_STATE };
}

// ─── Показ контура накладок на эскизе ────────────────────────────────

/**
 * Накладка лежит СНАРУЖИ, поэтому на виде изнутри её закрывает дерево.
 * Чтобы её форма всё-таки читалась, её можно показать штриховым контуром —
 * обычной чертёжной «невидимой линией».
 *
 * По умолчанию выключено: на эскизе показывают только видимые детали, а
 * штрих поверх дерева читался как лишняя деталь. Включают, когда нужно
 * посмотреть, как сойдутся углы накладок.
 *
 * Это настройка отображения, а не расчёт: на спецификацию и суммы не влияет.
 */
export const ONLAY_OUTLINE_DEFAULTS = { showOnlayOutline: false };

/** Активное состояние показа контура накладок. */
export const ONLAY_OUTLINE_STATE = { ...ONLAY_OUTLINE_DEFAULTS };

/**
 * Переопределить показ контура накладок. Нераспознанные значения игнорируются:
 * настройка не должна сбрасываться из-за опечатки в базе.
 * @returns {Object} итоговый набор
 */
export function setOnlayOutlineOptions(values = {}) {
  for (const [k, v] of Object.entries(values)) {
    if (!(k in ONLAY_OUTLINE_DEFAULTS)) continue;
    const flag = cornerCutFlag(v);
    if (flag !== null) ONLAY_OUTLINE_STATE[k] = flag;
  }
  return { ...ONLAY_OUTLINE_STATE };
}

/** Текущее состояние показа контура накладок. */
export function onlayOutlineOptions() {
  return { ...ONLAY_OUTLINE_STATE };
}

/** Сбросить показ контура накладок к значению по умолчанию. */
export function resetOnlayOutlineOptions() {
  Object.assign(ONLAY_OUTLINE_STATE, ONLAY_OUTLINE_DEFAULTS);
  return { ...ONLAY_OUTLINE_STATE };
}

// ─── Соединение углов деревянных профилей ────────────────────────────

/**
 * Как соединяются углы деревянных профилей рамы и створки.
 *
 * Прямой угол — одна деталь кольца проходит насквозь, вторая упирается в неё
 * торцом. Значит длинная деталь идёт на полный размер стороны, а короткая
 * укорачивается на две ширины встречного профиля (по одной с каждого конца).
 *
 * 45° — обе детали срезаны на ус, каждая идёт на полный размер стороны.
 *
 * Отсюда разница в расходе профиля: прямой угол экономит четыре ширины
 * профиля на кольцо (по две на короткую сторону), 45° не экономит ничего.
 * У очень маленького окна короткая деталь упирается в ноль, а не уходит
 * в минус.
 *
 * Это НЕ свойство отдельного изделия, а настройка конструктива: живёт в
 * constructive_settings рядом с ширинами профилей и меняется в панели
 * «Конструктив». Рама и створка настраиваются отдельно — у них разные
 * профили и разные технологические требования.
 */
export const CORNER_H_LONG = 0;   // прямой угол: горизонтальные длинные
export const CORNER_V_LONG = 1;   // прямой угол: вертикальные длинные
export const CORNER_MITER = 2;    // 45°

/** Виды соединения: код → подпись и пояснение для панели конструктива. */
export const CORNER_JOINTS = {
  [CORNER_H_LONG]: {
    code: 'h-long',
    label: 'Прямой угол правый',
    hint: 'Горизонтальные детали длинные, вертикальные короткие',
  },
  [CORNER_V_LONG]: {
    code: 'v-long',
    label: 'Прямой угол левый',
    hint: 'Вертикальные детали длинные, горизонтальные короткие',
  },
  [CORNER_MITER]: {
    code: 'miter',
    label: '45°',
    hint: 'Стык на ус: все детали полной длины',
  },
};

/** Допустимые коды соединения по возрастанию. */
export const CORNER_CODES = [CORNER_H_LONG, CORNER_V_LONG, CORNER_MITER];

/**
 * Привести значение к коду соединения.
 *
 * Принимает код (0/1/2), код строкой, короткое имя (`h-long`) и подпись
 * («Прямой угол правый»): из формы приходит код, из базы — число, из старых
 * схем могла прийти подпись.
 *
 * @param {*} value
 * @returns {number|null} код либо null, если значение не распознано
 */
export function cornerJointCode(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (Number.isInteger(n) && n in CORNER_JOINTS) return n;
  const s = String(value).trim().toLowerCase();
  for (const [code, info] of Object.entries(CORNER_JOINTS)) {
    if (info.code === s || info.label.toLowerCase() === s) return Number(code);
  }
  return null;
}

/**
 * Правила соединения углов. По умолчанию — прямой угол с длинными
 * горизонтальными деталями: так пилят дерево-алюминиевые рамы и створки.
 *
 * `cornerCutFrame` / `cornerCutSash` — обрезать ли профиль по углу. Это
 * отдельная галка, а не четвёртый вид угла: она отвечает только за длину
 * детали, а вид угла — за то, какая из двух сторон укорачивается.
 *
 *   включена  — короткая деталь укорачивается с двух сторон на ширину
 *               встречного профиля (классический прямой угол);
 *   выключена — все детали идут на полный габарит стороны, среза нет.
 *
 * По умолчанию выключена: длина вертикальных деталей рамы и створки должна
 * равняться габаритной высоте. Раньше обрезка была встроена в вид угла и
 * действовала всегда, из-за чего «Рама Лев» и «Рама Прав» выходили короче
 * габарита без всякой на то настройки.
 *
 * ─── Накладки: своя пара настроек ──────────────────────────────────────
 * `cornerJointFrameOnlay` / `cornerCutFrameOnlay` — накладка рамы,
 * `cornerJointSashOnlay` / `cornerCutSashOnlay` — накладка створки.
 *
 * Раньше накладка повторяла правило дерева: её полигон считался по
 * `cornerJointFrame` / `cornerJointSash`. Но накладка — отдельная деталь из
 * другого материала (алюминий, 68 и 39 мм), и пилят её независимо от дерева:
 * раму могут запиливать в прямой угол, а накладку — на ус. Поэтому правило
 * своё, а по умолчанию оно повторяет дерево, чтобы готовая настройка ничего
 * не меняла.
 */
export const CORNER_DEFAULTS = {
  cornerJointFrame: CORNER_H_LONG,
  cornerJointSash: CORNER_H_LONG,
  cornerCutFrame: false,
  cornerCutSash: false,
  cornerJointFrameOnlay: CORNER_H_LONG,
  cornerJointSashOnlay: CORNER_H_LONG,
  cornerCutFrameOnlay: false,
  cornerCutSashOnlay: false,
};

/**
 * Ключи настроек накладок. Держим списком, чтобы интерфейс и сервер не
 * расходились: новая пара добавляется здесь и подхватывается везде.
 */
export const CORNER_ONLAY_KEYS = {
  frame: { joint: 'cornerJointFrameOnlay', cut: 'cornerCutFrameOnlay' },
  sash: { joint: 'cornerJointSashOnlay', cut: 'cornerCutSashOnlay' },
};

/** Активные правила соединения углов. */
export const CORNER_STATE = { ...CORNER_DEFAULTS };

/** Привести значение галки к boolean: из базы приходит 0/1, из формы — true/false. */
function cornerCutFlag(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const s = String(value ?? '').trim().toLowerCase();
  if (!s) return false;
  if (['1', 'true', 'on', 'yes', 'да'].includes(s)) return true;
  if (['0', 'false', 'off', 'no', 'нет'].includes(s)) return false;
  return null;
}

/**
 * Переопределить правила соединения углов. Нераспознанные значения
 * игнорируются: настройка не должна ломаться из-за опечатки в базе.
 *
 * Ключи видов угла принимают код, строку и подпись; ключи галок — boolean
 * либо 0/1 (в базе настройки хранятся числами).
 *
 * @returns {Object} итоговый набор
 */
export function setCornerOptions(values = {}) {
  for (const [k, v] of Object.entries(values)) {
    if (!(k in CORNER_DEFAULTS)) continue;
    if (typeof CORNER_DEFAULTS[k] === 'boolean') {
      const flag = cornerCutFlag(v);
      if (flag !== null) CORNER_STATE[k] = flag;
      continue;
    }
    const code = cornerJointCode(v);
    if (code !== null) CORNER_STATE[k] = code;
  }
  return { ...CORNER_STATE };
}

/** Текущие правила соединения углов. */
export function cornerOptions() {
  return { ...CORNER_STATE };
}

/** Сбросить правила соединения углов к значениям по умолчанию. */
export function resetCornerOptions() {
  Object.assign(CORNER_STATE, CORNER_DEFAULTS);
  return { ...CORNER_STATE };
}

/**
 * Длина одной детали кольца с учётом соединения углов.
 *
 * `cutByCorner` — галка «Обрезать по углу». Выключена — деталь идёт на полный
 * габарит стороны, какой бы вид угла ни был выбран: вид угла говорит лишь о
 * том, КАКАЯ сторона укорачивается, а галка — укорачивать ли вообще.
 *
 * @param {number} span — полная длина стороны, мм
 * @param {boolean} isVertical — деталь вертикальная
 * @param {number} profileWidth — ширина встречного профиля, мм
 * @param {number} joint — код соединения
 * @param {boolean} [cutByCorner=true] — обрезать ли по углу
 * @returns {number} длина детали по срезу, мм
 */
export function cornerPieceLength(span, isVertical, profileWidth, joint, cutByCorner = true) {
  const s = Math.max(0, Number(span) || 0);
  // Обрезка выключена — длина равна габариту стороны. Это и есть поведение
  // по умолчанию: «Рама Лев» и «Рама Прав» должны быть в габаритную высоту.
  if (cutByCorner === false) return s;
  const fw = Math.max(0, Number(profileWidth) || 0);
  const code = cornerJointCode(joint) ?? CORNER_H_LONG;
  // На ус обе детали идут на полный размер: срез делит угол пополам.
  if (code === CORNER_MITER) return s;
  const isLong = isVertical ? code === CORNER_V_LONG : code === CORNER_H_LONG;
  return isLong ? s : Math.max(0, s - 2 * fw);
}

/**
 * Длины деталей кольца по срезу.
 *
 * @param {number} width — ширина кольца по габариту, мм
 * @param {number} height — высота кольца по габариту, мм
 * @param {number} profileWidth — ширина профиля кольца, мм
 * @param {number} joint — код соединения
 * @param {boolean} [cutByCorner=true] — обрезать ли по углу
 * @returns {{horizontal: number, vertical: number}} длины горизонтальных
 *   и вертикальных деталей, мм
 */
export function cornerCutLengths(width, height, profileWidth, joint, cutByCorner = true) {
  return {
    horizontal: cornerPieceLength(width, false, profileWidth, joint, cutByCorner),
    vertical: cornerPieceLength(height, true, profileWidth, joint, cutByCorner),
  };
}

/**
 * Длины деталей кольца, когда ширина сторон разная.
 *
 * При обрезке по углу короткая сторона упирается в две встречные и короче на
 * их ширины. Свои ширины сторон учитываются именно здесь: вертикальная деталь
 * короче на ширину верха и низа, горизонтальная — на ширину левой и правой.
 * Если ширина общая, формула совпадает с cornerCutLengths.
 *
 * @param {number} width — ширина кольца по габариту, мм
 * @param {number} height — высота кольца по габариту, мм
 * @param {{left:number, top:number, right:number, bottom:number}} widths
 * @param {number} joint — код соединения
 * @param {boolean} [cutByCorner=true] — обрезать ли по углу
 * @returns {{horizontal:number, vertical:number}}
 */
export function sideCutLengths(width, height, widths, joint, cutByCorner = true) {
  const w = Math.max(0, Number(width) || 0);
  const h = Math.max(0, Number(height) || 0);
  const wl = Math.max(0, Number(widths?.left) || 0);
  const wr = Math.max(0, Number(widths?.right) || 0);
  const wt = Math.max(0, Number(widths?.top) || 0);
  const wb = Math.max(0, Number(widths?.bottom) || 0);
  if (cutByCorner === false) return { horizontal: w, vertical: h };
  const code = cornerJointCode(joint) ?? CORNER_H_LONG;
  if (code === CORNER_MITER) return { horizontal: w, vertical: h };
  if (code === CORNER_H_LONG) {
    // Горизонтальные длинные, вертикальные короткие — упираются в верх и низ.
    return { horizontal: w, vertical: Math.max(0, h - wt - wb) };
  }
  // Вертикальные длинные, горизонтальные короткие — упираются в левую и правую.
  return { horizontal: Math.max(0, w - wl - wr), vertical: h };
}

// ─── Модель ──────────────────────────────────────────────────────────

export const KIND_FRAME = 0;
export const KIND_SASH = 5;

/**
 * Создать пустую модель схемы.
 */
/**
 * Значения по умолчанию для полей контура, которые есть в референсе.
 * Имена и смысл повторяют cat.characteristics.constructions.
 */
export const DEFAULT_CONTOUR_FIELDS = {
  z: 0,                 // смещение по глубине, мм
  w: 0,                 // ширина проёма (без профилей), 0 = вычислить
  h: 0,                 // высота проёма, 0 = вычислить
  furn: null,           // UUID фурнитуры (cat.furns)
  direction: '',        // "Левое" | "Правое" | ""
  h_ruch: 0,            // высота ручки от низа, мм
  fix_ruch: 0,          // 0 = авто, -1 = ручки нет
  handle: null,         // ref элемента визуализации ручки (viz_elements)
  is_rectangular: true, // контур прямоугольный
  flipped: 0,           // 0 | 1 — зеркальное открывание
  kind: KIND_FRAME,
  dop: null,            // {grp, region}
};

/**
 * Привести контур к полному набору полей референса.
 * Отсутствующие поля заполняются значениями по умолчанию.
 *
 * @param {object} c
 * @returns {object}
 */
export function normalizeContour(c) {
  const out = {
    ...DEFAULT_CONTOUR_FIELDS,
    ...c,
    kind: Number(c.kind) === KIND_SASH ? KIND_SASH : KIND_FRAME,
    cnstr: Number(c.cnstr),
    parent: Number(c.parent) || 0,
    x: Number(c.x) || 0,
    y: Number(c.y) || 0,
  };

  // `w`/`h` — это проём контура, то есть габарит без профилей: `x − 36` и
  // `y − 36` (проверено на 580 контурах эталона). Держим их в согласии с
  // габаритом: импортированные схемы приносят сюда значения из эталона, а
  // после правки размера в конструкторе габарит меняется и они устаревают.
  // Устаревшие `w`/`h` ломали расчёт фурнитуры — створка 1069×2619 считалась
  // по старым 882×1133, и состав комплекта не менялся при изменении размера.
  const INSET = 18;
  if (out.x > 2 * INSET) out.w = out.x - 2 * INSET;
  if (out.y > 2 * INSET) out.h = out.y - 2 * INSET;

  return out;
}

export function createSchema(width = 1400, height = 1400) {
  return {
    width,
    height,
    constructions: [
      normalizeContour({ cnstr: 1, parent: 0, kind: KIND_FRAME, x: width, y: height }),
    ],
    coordinates: [],
    params: [],
    inserts: [],
    // Приставные профили: доборы, эркеры, соединители рам. Это не контуры
    // и не полости — они крепятся к стороне рамы, поэтому живут отдельным
    // списком (см. addAttachment / buildAttachments).
    attachments: [],
    nextAttach: 1,
    nextCnstr: 2,
    nextElm: 1,
    builderProps: { ...DEFAULT_BUILDER_PROPS },
    // Скрытые элементы чертежа (ключи вида «glass:4», «impost:200»)
    hidden: [],
    // Удалённые элементы чертежа — те же ключи, но удаление сильнее скрытия:
    // элемент не рисуется, не попадает в хит-тесты и не даёт строк
    // спецификации. Скрытие же только визуальное и расчёт не меняет.
    removed: [],
  };
}

// ─── Поиск контуров ──────────────────────────────────────────────────

/** Прямые потомки контура. */
export function childrenOf(schema, cnstr) {
  return schema.constructions.filter((c) => c.parent === cnstr);
}

/** Корневой контур (рама). */
export function rootContour(schema) {
  return schema.constructions.find((c) => c.parent === 0) || schema.constructions[0];
}

/** Глубина контура в дереве. */
export function depthOf(schema, cnstr) {
  let d = 0;
  let cur = schema.constructions.find((c) => c.cnstr === cnstr);
  while (cur && cur.parent !== 0) {
    cur = schema.constructions.find((x) => x.cnstr === cur.parent);
    d++;
    if (d > 100) break; // защита от цикла
  }
  return d;
}

/**
 * Найти значение поля с наследованием вверх по дереву.
 *
 * В референсе фурнитура и направление открывания задаются на промежуточном
 * контуре (cnstr 2), а створка — его потомок (cnstr 3). Поэтому створке нужно
 * унаследовать `furn`, `direction`, `h_ruch`.
 *
 * `opts.skipRoot` исключает КОРНЕВОЙ контур из поиска (сам запрошенный контур
 * при этом учитывается всегда). Это нужно фурнитуре: корень — всё изделие, а
 * не проём. Если ссылка на пресет оказалась на раме, все створки «наследовали»
 * её и выглядели оснащёнными: снять фурнитуру со створки было невозможно —
 * наследование сразу подставляло её обратно, на чертеже оставались
 * треугольники открывания, а надпись «Без фурнитуры» не появлялась.
 *
 * @param {Object} schema
 * @param {number} cnstr
 * @param {string} field
 * @param {{skipRoot?: boolean}} [opts]
 * @returns {*} значение или null
 */
export function inheritedField(schema, cnstr, field, opts = {}) {
  let cur = schema.constructions.find((c) => c.cnstr === cnstr);
  let guard = 0;
  while (cur && guard++ < 100) {
    const isRoot = cur.parent === 0;
    // Корень не задаёт фурнитуру потомкам: он описывает изделие целиком
    if (!(opts.skipRoot && isRoot && cur.cnstr !== cnstr)) {
      const v = cur[field];
      if (v !== undefined && v !== null && v !== '' && v !== 0) return v;
    }
    if (isRoot) break;
    cur = schema.constructions.find((c) => c.cnstr === cur.parent);
  }
  return null;
}

/**
 * Действующая фурнитура створки (с наследованием).
 *
 * Корневой контур источником не считается: см. `inheritedField`.
 *
 * @returns {?string} UUID фурнитуры
 */
export function effectiveFurn(schema, cnstr) {
  return inheritedField(schema, cnstr, 'furn', { skipRoot: true });
}

/**
 * Действующее направление открывания: "Левое" | "Правое" | "".
 */
export function effectiveDirection(schema, cnstr) {
  const v = inheritedField(schema, cnstr, 'direction');
  return typeof v === 'string' ? v : '';
}

/**
 * Действующая высота ручки, мм.
 */
export function effectiveRuch(schema, cnstr) {
  const v = inheritedField(schema, cnstr, 'h_ruch');
  return typeof v === 'number' ? v : 0;
}

/**
 * Признак «ручки нет»: fix_ruch = -1. Ноль означает «авто».
 */
export function effectiveFixRuch(schema, cnstr) {
  const v = inheritedField(schema, cnstr, 'fix_ruch');
  return typeof v === 'number' ? v : 0;
}

/**
 * Действующая ручка створки (ref элемента визуализации).
 *
 * Ручка — отдельная деталь от фурнитуры: фурнитура задаёт механизм (петли,
 * запоры, приводы), а ручка — то, что видно на эскизе. В базе она лежит
 * элементами визуализации («Ручка оконная», «Ручка скоба», «Ручка банан»…),
 * поэтому и хранится ссылкой на viz_elements, а не на профиль.
 *
 * @returns {?string} ref ручки или null
 */
export function effectiveHandle(schema, cnstr) {
  const v = inheritedField(schema, cnstr, 'handle');
  return typeof v === 'string' ? v : null;
}

/**
 * Сторона, на которой стоит ручка створки: 'left' | 'right'.
 *
 * Единственный источник истины для ручки И для треугольника направления
 * открывания: угол треугольника всегда там, где ручка, иначе эскиз
 * противоречит сам себе. В референсе изделие с direction «Левое» имеет петли
 * слева, а ручку и вершину треугольника — справа.
 *
 * @param {string} direction "Левое" | "Правое" | ""
 * @returns {'left'|'right'}
 */
export function handleSideOf(direction) {
  return String(direction ?? '').trim() === 'Правое' ? 'left' : 'right';
}

/**
 * Противоположное направление открывания: «Левое» ↔ «Правое».
 *
 * Нужно на виде «снаружи». Геометрия там зеркалится относительно W/2, а строка
 * направления остаётся исходной — это свойство изделия, а не слоя. Но
 * handleSpot выводит сторону из строки, поэтому на зеркальной створке она
 * вернула бы НЕзеркальную вершину: треугольник открывания остался бы на той
 * стороне, где был изнутри. Чтобы вершина уехала вместе со створкой,
 * направление переворачиваем.
 *
 * Пустое направление остаётся пустым: у створки без направления нет и стороны.
 *
 * @param {string} direction "Левое" | "Правое" | ""
 * @returns {string}
 */
export function oppositeDirection(direction) {
  const d = String(direction ?? '').trim();
  if (d === 'Левое') return 'Правое';
  if (d === 'Правое') return 'Левое';
  return d;
}

/**
 * Где стоит ручка на створке: сторона и высота от низа, мм.
 *
 * Петли и ручка всегда на противоположных сторонах. В референсе изделие с
 * direction «Левое» имеет ручку у ПРАВОЙ кромки створки (петли слева), поэтому
 * «Правое» зеркально: ручка у левой кромки.
 *
 * Высота: h_ruch, если задана; иначе середина створки — так ручка стоит по
 * умолчанию, пока пользователь не задал размер.
 *
 * Две разные точки на одной стороне:
 *   x      — центр профиля створки, там крепится ручка;
 *   apexX  — ВНУТРЕННЯЯ кромка профиля (со стороны стекла), туда приходит
 *            вершина треугольника открывания.
 * В референсе именно так: у створки 41…685 мм с профилем 81 мм ручка стоит
 * на 644 мм (685 − 81/2), а вершина треугольника — на 604 мм (685 − 81).
 * Раньше вершина стояла в центре профиля и не доходила до его внутренней
 * части, из-за чего линии открывания обрывались на середине профиля.
 *
 * Пути ручек в базе визуализации нарисованы растущими вправо от точки
 * установки, поэтому у ПРАВОЙ кромки ручку отражаем — иначе она торчала бы
 * наружу за габарит створки.
 *
 * @param {{x1:number,y1:number,x2:number,y2:number}} leaf
 * @param {string} direction "Левое" | "Правое" | ""
 * @param {number} hRuch высота ручки от низа, мм (0 = авто)
 * @returns {{x:number,y:number,apexX:number,side:'left'|'right',mirror:boolean}}
 */
export function handleSpot(leaf, direction, hRuch) {
  // Ручка крепится по центру профиля створки, вершина треугольника — на его
  // внутренней кромке. Своя ширина стороны створки сдвигает и то и другое.
  const sw = sideWidths('sash');
  const right = handleSideOf(direction) === 'right';
  const W = right ? sw.right : sw.left;
  const HALF = W / 2;
  const x = right ? leaf.x2 - HALF : leaf.x1 + HALF;
  const apexX = right ? leaf.x2 - W : leaf.x1 + W;
  const height = Number(hRuch) > 0 ? Number(hRuch) : (leaf.y2 - leaf.y1) / 2;
  const y = Math.min(Math.max(leaf.y1 + height, leaf.y1 + 40), leaf.y2 - 40);
  return { x, y, apexX, side: right ? 'right' : 'left', mirror: right };
}

// ─── Разделение контура импостом ─────────────────────────────────────

/** Следующий свободный номер контура. */
/**
 * Стабильный номер элемента: один и тот же элемент (тип, контур, позиция/сторона)
 * получает один номер, сохранённый в схеме. Так номера c145-146 и #4987 на холсте
 * не меняются при перерисовке.
 */
function stableElm(schema, key) {
  schema.elmIndex = schema.elmIndex || {};
  if (schema.elmIndex[key] == null) {
    // nextElm мог не сохраниться (старая схема, импорт из characteristics):
    // тогда `undefined++` даёт NaN, все новые элементы получают elm=NaN и
    // спецификации элемента схлопываются в одну. Восстанавливаем счётчик по
    // уже выданным номерам.
    let next = Number(schema.nextElm);
    if (!Number.isFinite(next) || next < 1) {
      next = 1;
      for (const v of Object.values(schema.elmIndex)) {
        const n = Number(v);
        if (Number.isFinite(n) && n >= next) next = Math.floor(n) + 1;
      }
      schema.nextElm = next;
    }
    schema.elmIndex[key] = next;
    schema.nextElm = next + 1;
  }
  return schema.elmIndex[key];
}

function allocCnstr(schema) {
  while (schema.constructions.some((c) => c.cnstr === schema.nextCnstr)) schema.nextCnstr++;
  return schema.nextCnstr++;
}

/**
 * Разделить контур импостом.
 *
 * @param {Object} schema
 * @param {number} cnstr — контур, который делим
 * @param {'h'|'v'} dir — горизонтальный или вертикальный импост
 * @param {number} pos — позиция в мм от левого/нижнего края контура
 * @param {Object} [opts]
 * @param {number} [opts.impostWidth]
 * @returns {{impost:Object, parts:Object[]}}
 */
/**
 * Полость (лист раскладки), в которую попадает позиция импоста.
 * Ищем среди листьев, принадлежащих контуру cnstr или его потомкам.
 */
function findLeafAt(schema, cnstr, dir, pos) {
  const leaves = layoutContours(schema);
  const eps = 1;
  for (const l of leaves) {
    if (dir === 'v') {
      if (pos > l.x1 + eps && pos < l.x2 - eps) return l;
    } else if (pos > l.y1 + eps && pos < l.y2 - eps) return l;
  }
  return null;
}

export function splitContour(schema, cnstr, dir, pos, opts = {}) {
  const parent = schema.constructions.find((c) => c.cnstr === cnstr);
  if (!parent) throw new Error(`контур ${cnstr} не найден`);

  const iw = opts.impostWidth ?? PROFILE_WIDTHS.impost;
  const total = dir === 'v' ? parent.x : parent.y;
  if (!(pos > 0 && pos < total)) {
    throw new Error(`позиция импоста ${pos} вне контура (0…${total})`);
  }

  // Границы импоста вдоль его оси. В референсе импост идёт от профиля
  // до профиля (внутри полости), а не на всю высоту изделия — иначе он
  // вылезает за габарит рамы. Если границы не переданы, берём полость
  // под курсором или внутреннюю область контура.
  let from = opts.from;
  let to = opts.to;
  if (from === undefined || to === undefined) {
    const leaf = findLeafAt(schema, cnstr, dir, pos);
    if (leaf) {
      if (dir === 'v') { from = leaf.y1; to = leaf.y2; }
      else { from = leaf.x1; to = leaf.x2; }
    }
  }
  // Отступ торца импоста от края полости: положительный укорачивает, отрицательный удлиняет
  if (from !== undefined && to !== undefined && opts.from === undefined) {
    const e = PROFILE_WIDTHS.impostEdgeInset ?? 0;
    from += e;
    to -= e;
  }
  if (from === undefined || to === undefined) {
    // Запасной вариант — внутренние границы контура (без профиля рамы)
    const inset = PROFILE_WIDTHS.frame / 2;
    if (dir === 'v') { from = inset; to = parent.y - inset; }
    else { from = inset; to = parent.x - inset; }
  }

  // Половина импоста с каждой стороны делит контур на две части
  const leftSize = dir === 'v' ? pos - iw / 2 : pos - iw / 2;
  const rightSize = dir === 'v' ? parent.x - pos - iw / 2 : parent.y - pos - iw / 2;

  const a = allocCnstr(schema);
  const b = allocCnstr(schema);

  // Части наследуют родителя и его kind
  const partA = {
    cnstr: a, parent: cnstr, kind: parent.kind,
    x: dir === 'v' ? leftSize : parent.x,
    y: dir === 'v' ? parent.y : leftSize,
  };
  const partB = {
    cnstr: b, parent: cnstr, kind: parent.kind,
    x: dir === 'v' ? rightSize : parent.x,
    y: dir === 'v' ? parent.y : rightSize,
  };
  schema.constructions.push(partA, partB);

  // Импост — элемент в родительском контуре
  const elm = schema.nextElm++;
  // Материал импоста: берём у существующего импоста схемы (как в референсе,
  // где профиль импоста всегда ссылается на cat_nom через nom). Если импостов
  // ещё нет — используем материал рамы: он есть в любой схеме.
  let impNom = schema.defaultMaterials?.mullion ?? null;
  if (!impNom) for (const x of schema.coordinates) {
    if (x.elm_type === 'Импост' && x.nom) { impNom = x.nom; break; }
  }
  if (!impNom && Array.isArray(schema.allElements)) {
    for (const x of schema.allElements) {
      if (x.elm_type === 'Импост' && x.nom) { impNom = x.nom; break; }
    }
  }
  if (!impNom) {
    // Нет импостов — берём материал рамы или створки как основу профиля
    const pool = Array.isArray(schema.allElements) && schema.allElements.length
      ? schema.allElements : schema.coordinates;
    for (const x of pool) {
      if ((x.elm_type === 'Рама' || x.elm_type === 'Створка') && x.nom) { impNom = x.nom; break; }
    }
  }

  // opts.offset — абсолютная координата левого/нижнего края родительской полости.
  // Позиция внутри полости остаётся локальной (в ней заданы части и from/to),
  // а элемент импоста пишется в абсолютных координатах схемы.
  const off = opts.offset ?? 0;
  const absPos = pos + off;
  const absFrom = from + off;
  const absTo = to + off;
  const impostElm = {
    cnstr, elm, elm_type: 'Импост', dir, pos: absPos, localPos: pos,
    x1: dir === 'v' ? absPos : absFrom,
    y1: dir === 'v' ? absFrom : absPos,
    x2: dir === 'v' ? absPos : absTo,
    y2: dir === 'v' ? absTo : absPos,
    len: (to - from) / 1000,

    nom: impNom,
    inset: impNom,
    orientation: dir === 'v' ? 'Вертикальная' : 'Горизонтальная',
    angle_hor: dir === 'v' ? 270 : 0,
    alp1: 90,
    alp2: 90,
  };
  // opts.noImpost — только разделить контур, не создавая новую деталь импоста.
  // Нужно, когда сквозной импост делит соседние полости: деталь уже есть.
  if (!opts.noImpost) schema.coordinates.push(impostElm);

  // Проём новых полостей — из их габарита: расчёт фурнитуры берёт проём,
  // а не габарит, и без этого дети оставались бы без размера.
  syncContourOpenings(schema);

  return { impost: opts.noImpost ? null : impostElm, parts: [partA, partB] };
}

/**
 * Переключить тип контура: глухой ↔ створка.
 *
 * Раму створкой делать нельзя — она держит изделие. Но окно без импостов
 * состоит из одной рамы, и створка в нём должна ставиться: это обычное
 * одностворчатое окно. Поэтому корневой контур можно переключить, пока у
 * него нет дочерних — тогда створка занимает весь проём. Как только
 * появились импосты, корень снова только рама.
 */
export function toggleSash(schema, cnstr) {
  const c = schema.constructions.find((x) => x.cnstr === cnstr);
  if (!c) throw new Error(`контур ${cnstr} не найден`);
  if (c.parent === 0) {
    const hasChildren = schema.constructions.some((x) => x.parent === cnstr);
    if (hasChildren) throw new Error('раму с импостами нельзя сделать створкой');
  }
  c.kind = c.kind === KIND_SASH ? KIND_FRAME : KIND_SASH;
  return c;
}

// ─── Раскладка контуров в дерево панелей ─────────────────────────────

/**
 * Разложить контуры в плоские прямоугольники (для отрисовки).
 *
 * Обходит дерево от корня, накапливая абсолютные координаты.
 * Контур-родитель, у которого есть дети, сам не рисуется как панель —
 * вместо него рисуются его части.
 *
 * Распределение: дети делят пространство родителя в порядке добавления
 * пропорционально их размерам по оси деления. Ось определяется по тому,
 * какую размерность дети сохранили от родителя.
 *
 * @returns {Array<{cnstr, kind, x1,y1,x2,y2, level}>}
 */
export function layoutContours(schema) {
  const out = [];
  const root = rootContour(schema);
  if (!root) return out;

  // ─── Режим 1: по реальным координатам из MDM ───────────────────────
  // Они абсолютные и точные, поэтому раскладку берём прямо оттуда.
  // Но если пользователь добавил импост, которого не было в шаблоне,
  // его надо применить как разрез поверх готовых полостей.
  const real = leavesFromElements(schema);
  if (real.length) {
    const templateImposts = new Set(
      (schema.allElements || [])
        .filter((e) => e.elm_type === 'Импост')
        .map((e) => `${e.dir || 'v'}:${Math.round(e.dir === 'h' ? e.y1 : e.x1)}`),
    );
    const userImposts = (schema.coordinates || []).filter((e) => {
      if (e.elm_type !== 'Импост') return false;
      const isV = Math.abs(e.x1 - e.x2) < 2;
      const key = `${isV ? 'v' : 'h'}:${Math.round(isV ? e.x1 : e.y1)}`;
      return !templateImposts.has(key);
    });

    if (!userImposts.length) return real;

    // Режем полости добавленными импостами
    let pieces = real;
    for (const imp of userImposts) {
      const isV = Math.abs(imp.x1 - imp.x2) < 2;
      const pos = isV ? imp.x1 : imp.y1;
      const next = [];
      for (const leaf of pieces) {
        const crosses = isV
          ? pos > leaf.x1 + 2 && pos < leaf.x2 - 2
          : pos > leaf.y1 + 2 && pos < leaf.y2 - 2;
        if (!crosses) { next.push(leaf); continue; }
        const half = PROFILE_WIDTHS.impost / 2;
        if (isV) {
          next.push({ ...leaf, x2: pos - half });
          next.push({ ...leaf, x1: pos + half });
        } else {
          next.push({ ...leaf, y2: pos - half });
          next.push({ ...leaf, y1: pos + half });
        }
      }
      pieces = next;
    }
    return pieces;
  }

  // ─── Режим 2: построение по дереву контуров (схема с нуля) ─────────
  const exists = new Set(schema.constructions.map((c) => c.cnstr));
  const norm = new Map();
  for (const c of schema.constructions) {
    let p = c.parent;
    let guard = 0;
    while (p !== 0 && !exists.has(p) && guard++ < 100) {
      const pp = schema.constructions.find((x) => x.cnstr === p);
      p = pp ? pp.parent : 0;
    }
    norm.set(c.cnstr, p);
  }

  const kids = new Map();
  for (const c of schema.constructions) {
    const p = norm.get(c.cnstr);
    if (p === 0) continue;
    if (isOnlayOnlyContour(schema, c.cnstr)) continue;
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(c);
  }

  const walk = (cnstr, x1, y1, x2, y2, level) => {
    const ch = kids.get(cnstr) || [];
    const isSash = isSashContour(schema, cnstr) ? KIND_SASH : KIND_FRAME;

    if (ch.length === 0) {
      const cuts = cutsFor(schema, cnstr, x1, y1, x2, y2);
      if (cuts.length) {
        for (const r of splitByCuts(x1, y1, x2, y2, cuts)) {
          out.push({ cnstr, kind: isSash, ...r, level });
        }
        return;
      }
      out.push({ cnstr, kind: isSash, x1, y1, x2, y2, level });
      return;
    }

    const parentC = schema.constructions.find((c) => c.cnstr === cnstr);
    const parentW = parentC ? parentC.x : (x2 - x1);
    const parentH = parentC ? parentC.y : (y2 - y1);
    const W = x2 - x1;
    const H = y2 - y1;

    const shareX = ch.every((c) => Math.abs(c.x - parentW) < 1.5);
    const shareY = ch.every((c) => Math.abs(c.y - parentH) < 1.5);

    // Раскладка по осям: размеры детей заданы в мм контура, а ширина импоста
    // между ними в сумму детей НЕ входит. Раньше деление было пропорционально
    // сумме детей, из-за чего импост «съедался» и полости съезжали относительно
    // реальных импостов (появлялись фантомные полосы штапика).
    if (shareX && !shareY) {
      const scaleY = parentH > 0 ? H / parentH : 1;
      const sumChild = ch.reduce((a, c) => a + c.y, 0);
      const gapTotal = Math.max(0, parentH - sumChild) * scaleY;
      const gapEach = ch.length > 1 ? gapTotal / (ch.length - 1) : 0;
      let cur = y1;
      ch.forEach((c, i) => {
        const partH = c.y * scaleY;
        walk(c.cnstr, x1, cur, x2, cur + partH, level + 1);
        cur += partH + (i < ch.length - 1 ? gapEach : 0);
      });
      return;
    }

    if (shareY && !shareX) {
      const scaleX = parentW > 0 ? W / parentW : 1;
      const sumChild = ch.reduce((a, c) => a + c.x, 0);
      const gapTotal = Math.max(0, parentW - sumChild) * scaleX;
      const gapEach = ch.length > 1 ? gapTotal / (ch.length - 1) : 0;
      let cur = x1;
      ch.forEach((c, i) => {
        const partW = c.x * scaleX;
        walk(c.cnstr, cur, y1, cur + partW, y2, level + 1);
        cur += partW + (i < ch.length - 1 ? gapEach : 0);
      });
      return;
    }

    const scaleX2 = parentW > 0 ? W / parentW : 1;
    const sumX = ch.reduce((a, c) => a + c.x, 0);
    const gapTotal2 = Math.max(0, parentW - sumX) * scaleX2;
    const gapEach2 = ch.length > 1 ? gapTotal2 / (ch.length - 1) : 0;
    let cur = x1;
    ch.forEach((c, i) => {
      const partW = c.x * scaleX2;
      walk(c.cnstr, cur, y1, cur + partW, y2, level + 1);
      cur += partW + (i < ch.length - 1 ? gapEach2 : 0);
    });
  };

  walk(root.cnstr, 0, 0, schema.width, schema.height, 0);
  return out;
}

/**
 * Построить листья по реальным координатам элементов из MDM.
 *
 * В референсе каждая полость — отдельный контур со своим стеклом, причём
 * координаты абсолютные. Если они есть, это самый точный источник раскладки:
 * не нужно угадывать доли по размерам контуров.
 *
 * @param {Object} schema
 * @returns {Array}
 */
/**
 * Габарит контура по его элементам (накладкам/профилям) — прямоугольник,
 * который задают координаты элементов контура.
 */
function contourBoxFromElements(schema, cnstr) {
  const elms = (schema.allElements || []).filter((e) => e.cnstr === cnstr);
  if (!elms.length) return null;
  const xs = elms.flatMap((e) => [e.x1, e.x2]).filter(Number.isFinite);
  const ys = elms.flatMap((e) => [e.y1, e.y2]).filter(Number.isFinite);
  if (!xs.length || !ys.length) return null;
  return {
    x1: Math.min(...xs), y1: Math.min(...ys),
    x2: Math.max(...xs), y2: Math.max(...ys),
  };
}

function leavesFromElements(schema) {
  const elms = schema.allElements || [];
  if (!elms.length) return [];

  const out = [];
  const used = new Set();

  // Стекло = полость. Один контур может иметь несколько стёкол (деление импостами).
  const glasses = elms.filter((e) => e.elm_type === 'Стекло');
  for (const g of glasses) {
    const x1 = Math.min(g.x1, g.x2);
    const y1 = Math.min(g.y1, g.y2);
    const x2 = Math.max(g.x1, g.x2);
    const y2 = Math.max(g.y1, g.y2);
    if (x2 - x1 < 5 || y2 - y1 < 5) continue;
    const key = `${Math.round(x1)},${Math.round(y1)},${Math.round(x2)},${Math.round(y2)}`;
    if (used.has(key)) continue;
    used.add(key);
    out.push({
      cnstr: g.cnstr,
      kind: isSashContour(schema, g.cnstr) ? KIND_SASH : KIND_FRAME,
      x1, y1, x2, y2,
      level: 0,
    });
  }

  // Створка без своего стекла (в шаблоне только накладки «Ряд») — её полость
  // это внутренность контура створки: отступ на ширину профиля створки.
  // Так створка остаётся видимой, как в референсе, а не теряется.
  for (const c of schema.constructions || []) {
    if (!isSashContour(schema, c.cnstr)) continue;
    if (out.some((l) => l.cnstr === c.cnstr)) continue;
    const box = contourBoxFromElements(schema, c.cnstr);
    if (!box) continue;
    const sw = sideWidths('sash');
    out.push({
      cnstr: c.cnstr,
      kind: KIND_SASH,
      x1: box.x1 + sw.left, y1: box.y1 + sw.bottom,
      x2: box.x2 - sw.right, y2: box.y2 - sw.top,
      level: 0,
    });
  }


  // Если стёкол нет — берём контуры створок по их профилям «Створка»
  if (!out.length) {
    const byCnstr = new Map();
    for (const e of elms) {
      if (e.elm_type !== 'Створка') continue;
      if (!byCnstr.has(e.cnstr)) byCnstr.set(e.cnstr, []);
      byCnstr.get(e.cnstr).push(e);
    }
    for (const [cnstr, profs] of byCnstr) {
      const xs = profs.flatMap((p) => [p.x1, p.x2]);
      const ys = profs.flatMap((p) => [p.y1, p.y2]);
      const x1 = Math.min(...xs);
      const x2 = Math.max(...xs);
      const y1 = Math.min(...ys);
      const y2 = Math.max(...ys);
      if (x2 - x1 < 5 || y2 - y1 < 5) continue;
      out.push({ cnstr, kind: KIND_SASH, x1, y1, x2, y2, level: 0 });
    }
  }

  return out;
}

function findKind(schema, cnstr) {
  const c = schema.constructions.find((x) => x.cnstr === cnstr);
  return c ? c.kind : KIND_FRAME;
}

/**
 * Контур состоит только из накладок («Ряд») — это слой алюминия, не панель.
 * @param {Object} schema
 * @param {number} cnstr
 * @returns {boolean}
 */
export function isOnlayOnlyContour(schema, cnstr) {
  // Сначала смотрим полный список элементов из импорта, затем собственные
  const elms = (schema.allElements && schema.allElements.length
    ? schema.allElements
    : schema.coordinates).filter((c) => c.cnstr === cnstr);
  if (elms.length === 0) return false;
  return elms.every((e) => e.elm_type === 'Ряд' || e.elm_type === 'Раскладка');
}

/**
 * Является ли контур створкой.
 *
 * Флаг kind в MDM не всегда достоверен (у створок встречается kind=0),
 * поэтому дополнительно смотрим наличие профилей «Створка».
 *
 * @param {Object} schema
 * @param {number} cnstr
 * @returns {boolean}
 */
export function isSashContour(schema, cnstr) {
  const c = schema.constructions.find((x) => x.cnstr === cnstr);
  if (!c) return false;
  if (c.kind === KIND_SASH) return true;
  const elms = (schema.allElements || schema.coordinates || []).filter((e) => e.cnstr === cnstr);
  return elms.some((e) => e.elm_type === 'Створка');
}

/**
 * Импосты, лежащие внутри прямоугольника контура.
 * @returns {Array<{dir:'v'|'h', pos:number}>}
 */
function cutsFor(schema, cnstr, x1, y1, x2, y2) {
  const out = [];
  const eps = 2;
  for (const elm of schema.coordinates) {
    if (elm.elm_type !== 'Импост') continue;
    if (elm.cnstr !== cnstr) continue;
    const isV = Math.abs(elm.x1 - elm.x2) < eps;
    // Импост должен РЕАЛЬНО пересекать этот прямоугольник. Без проверки по
    // второй оси часть разрезанного импоста режет чужую полость: после
    // удаления одной части вторая остаётся с cnstr родителя и продолжает
    // делить полость, в которой её уже нет (белая полоса на чертеже).
    if (isV) {
      const px = elm.x1;
      if (!(px > x1 + eps && px < x2 - eps)) continue;
      const aLo = Math.min(elm.y1, elm.y2), aHi = Math.max(elm.y1, elm.y2);
      if (Math.min(aHi, y2) - Math.max(aLo, y1) <= eps) continue;
      out.push({ dir: 'v', pos: px });
    } else {
      const py = elm.y1;
      if (!(py > y1 + eps && py < y2 - eps)) continue;
      const aLo = Math.min(elm.x1, elm.x2), aHi = Math.max(elm.x1, elm.x2);
      if (Math.min(aHi, x2) - Math.max(aLo, x1) <= eps) continue;
      out.push({ dir: 'h', pos: py });
    }
  }
  return out;
}

/**
 * Разбить прямоугольник импостами на полости.
 */
function splitByCuts(x1, y1, x2, y2, cuts) {
  const vs = cuts.filter((c) => c.dir === 'v').map((c) => c.pos).sort((a, b) => a - b);
  const hs = cuts.filter((c) => c.dir === 'h').map((c) => c.pos).sort((a, b) => a - b);

  const xs = [x1, ...vs, x2];
  const ys = [y1, ...hs, y2];
  const out = [];
  for (let j = 0; j < ys.length - 1; j++) {
    for (let i = 0; i < xs.length - 1; i++) {
      const w = xs[i + 1] - xs[i];
      const h = ys[j + 1] - ys[j];
      if (w > 5 && h > 5) out.push({ x1: xs[i], y1: ys[j], x2: xs[i + 1], y2: ys[j + 1] });
    }
  }
  return out;
}

function totalOf(schema, cnstr, axis) {
  const ch = childrenOf(schema, cnstr);
  const s = ch.reduce((acc, c) => acc + (c[axis] || 0), 0);
  return s || 1;
}

// ─── Генерация профилей контура ──────────────────────────────────────

/**
 * Построить 4 профиля по периметру контура.
 * @param {Object} schema
 * @param {Object} contour — {cnstr, kind, x, y}
 * @param {{x1,y1,x2,y2}} rect — абсолютные координаты контура
 * @returns {Array<Object>} элементы coordinates
 */
export function profileRing(schema, contour, rect, opts = {}) {
  const W = PROFILE_WIDTHS;
  const isSash = contour.kind === KIND_SASH;
  // Тип кольца можно задать явно. Нужно для наружного кольца, когда корневой
  // контур помечен как створка (окно целиком из одной створки): это кольцо —
  // рама изделия, а не створка. Раньше тип брался только из contour.kind,
  // и такое кольцо уходило в модель как «Створка»: элемента «Рама» не было
  // вовсе (подсказка показывала длину 0), а номер элемента совпадал с номером
  // самой створки — две разные детали с одним номером.
  const type = opts.type ?? (isSash ? 'Створка' : 'Рама');

  const { x1, y1, x2, y2 } = rect;
  const w = x2 - x1;
  const h = y2 - y1;

  const defMat = schema.defaultMaterials || {};
  // Материал — по типу кольца, а не по виду контура: у рамы профиль рамы,
  // у створки — профиль створки.
  const matNom = type === 'Створка' ? defMat.sash : defMat.frame;

  // Длина детали по срезу. Обрезка по углу — отдельная галка для рамы и для
  // створки: выключена — все детали идут на полный габарит стороны; включена —
  // короткая сторона укорачивается на две ширины встречного профиля, а при 45°
  // срез делит угол пополам и обе детали полные. Координаты при этом остаются
  // полными — иначе на чертеже появились бы щели в углах, а профиль рамы
  // перестал бы быть замкнутым.
  const isSashRing = type === 'Створка';
  // Свои ширины сторон кольца (0 — общая ширина рамы/створки): у стороны
  // может быть свой профиль, поэтому и полоса, и длина встречных деталей
  // считаются по фактическим ширинам сторон.
  const widths = sideWidths(isSashRing ? 'sash' : 'frame');
  const joint = isSashRing ? CORNER_STATE.cornerJointSash : CORNER_STATE.cornerJointFrame;
  const cutByCorner = isSashRing ? CORNER_STATE.cornerCutSash : CORNER_STATE.cornerCutFrame;
  const cut = sideCutLengths(w, h, widths, joint, cutByCorner);
  const sideOf = { Лев: 'left', Верх: 'top', Прав: 'right', Низ: 'bottom' };

  const mk = (x1_, y1_, x2_, y2_, pos, orientation) => ({
    cnstr: contour.cnstr,
    elm: stableElm(schema, `${type}|${contour.cnstr}|${pos}`),
    elm_type: type,
    nom: matNom ?? null,
    pos,
    orientation,
    x1: x1_, y1: y1_, x2: x2_, y2: y2_,
    len: (orientation === 'Вертикальная' ? cut.vertical : cut.horizontal) / 1000,
    width: widths[sideOf[pos]],
  });

  return [
    mk(x1, y1, x1, y2, 'Лев', 'Вертикальная'),
    mk(x1, y2, x2, y2, 'Верх', 'Горизонтальная'),
    mk(x2, y2, x2, y1, 'Прав', 'Вертикальная'),
    mk(x2, y1, x1, y1, 'Низ', 'Горизонтальная'),
  ];
}

/**
 * Построить заполнение внутри контура.
 *
 * @param {Object} contour — контур полости
 * @param {Object} rect — прямоугольник полости {x1,y1,x2,y2}
 * @param {Object} [sides] — какие стороны примыкают к импосту: {left,right,bottom,top}.
 *   На этих сторонах к базовому отступу добавляется impostGlassInset.
 */
export function glazingRect(contour, rect, sides) {
  const isSash = contour.kind === KIND_SASH;
  // Отступ стекла в створке задаётся по сторонам отдельно. Общий
  // `sashGlassInset` — значение для сторон, у которых своя величина не задана
  // (и для старых систем, где сторон ещё не было).
  const sashBase = Number(PROFILE_WIDTHS.sashGlassInset);
  const sashInset = (sideKey) => {
    const own = Number(PROFILE_WIDTHS[sideKey]);
    return Number.isFinite(own) ? own : (Number.isFinite(sashBase) ? sashBase : 0);
  };
  const insetOf = (side) => (isSash
    ? sashInset(SASH_GLASS_INSET_KEYS[side])
    : PROFILE_WIDTHS.fixedGlassInset);
  // Отступ стеклопакета от импоста: настраивается отдельно от отступа от рамы.
  // Применяется только к сторонам, которые реально примыкают к импосту.
  const extra = PROFILE_WIDTHS.impostGlassInset ?? 0;
  const sd = sides || {};
  const { x1, y1, x2, y2 } = rect;
  // Узкая полость: при большом отступе стекло вырождается и полость остаётся
  // пустой (белое поле на эскизе). Ограничиваем отступ так, чтобы на стекло
  // всегда оставалось место. Для нормальных полостей ограничение не срабатывает.
  const MIN_GLASS = 20;
  const fit = (inset, size) => {
    const max = (size - MIN_GLASS) / 2;
    return max > 0 ? Math.min(inset, max) : Math.max(0, size / 2 - MIN_GLASS / 2);
  };
  const insetLeft = fit(insetOf('left') + (sd.left ? extra : 0), x2 - x1);
  const insetRight = fit(insetOf('right') + (sd.right ? extra : 0), x2 - x1);
  const insetBottom = fit(insetOf('bottom') + (sd.bottom ? extra : 0), y2 - y1);
  const insetTop = fit(insetOf('top') + (sd.top ? extra : 0), y2 - y1);
  return {
    cnstr: contour.cnstr,
    elm_type: 'Стекло',
    x1: x1 + insetLeft, y1: y1 + insetBottom,
    x2: x2 - insetRight, y2: y2 - insetTop,
    w: Math.max(x2 - x1 - insetLeft - insetRight, 0),
    h: Math.max(y2 - y1 - insetBottom - insetTop, 0),
  };
}

/**
 * Какие стороны полости примыкают к импосту.
 *
 * Полость обрезана по кромкам импоста (pos ± ширина/2), поэтому сторона
 * считается примыкающей, если её координата совпадает с этой кромкой.
 *
 * @returns {{left:boolean,right:boolean,bottom:boolean,top:boolean}}
 */
export function impostSidesOf(schema, leaf) {
  const half = PROFILE_WIDTHS.impost / 2;
  const tol = half + Math.max(0, PROFILE_WIDTHS.glazingGap) + 1;
  const out = { left: false, right: false, bottom: false, top: false };
  for (const im of schema.coordinates || []) {
    if (im.elm_type !== 'Импост') continue;
    const vert = Math.abs(im.x1 - im.x2) < 2;
    const pos = vert ? im.x1 : im.y1;
    if (vert) {
      // вертикальный импост: ось X = pos, кромки pos ± half
      if (Math.abs(leaf.x1 - (pos + half)) <= tol) out.left = true;
      if (Math.abs(leaf.x2 - (pos - half)) <= tol) out.right = true;
    } else {
      if (Math.abs(leaf.y1 - (pos + half)) <= tol) out.bottom = true;
      if (Math.abs(leaf.y2 - (pos - half)) <= tol) out.top = true;
    }
  }
  return out;
}

/**
 * Размер заполнения для подписи на эскизе.
 *
 * Подпись в центре полости лежит НА СТЕКЛЕ, поэтому показывать там размер
 * полости нельзя: полость шире стеклопакета на отступы фальца (для полости
 * 594×594 стеклопакет 580×580), и подпись расходилась с подсказкой при
 * наведении и со спецификацией. Берём размер самого заполнения.
 *
 * Если заполнения нет (полость слишком узкая, чтобы в неё встал стеклопакет),
 * возвращаем размер полости с hasGlass=false — пустая подпись хуже.
 *
 * Центр тоже берём по стеклу: отступы бывают несимметричными
 * (impostGlassInset действует только со стороны импоста), и по центру полости
 * текст мог съехать с заполнения.
 *
 * @param {{cnstr:number,x1:number,y1:number,x2:number,y2:number}} leaf
 * @param {Array<{cnstr:number,w:number,h:number,x1:number,y1:number,x2:number,y2:number}>} glasses
 * @returns {{w:number,h:number,cx:number,cy:number,hasGlass:boolean,label:string}}
 */
export function fillSizeOf(leaf, glasses) {
  const glass = (glasses || []).find((g) => g && g.cnstr === leaf.cnstr);
  const hasGlass = !!glass && Number.isFinite(glass.w) && Number.isFinite(glass.h);
  const w = hasGlass ? glass.w : leaf.x2 - leaf.x1;
  const h = hasGlass ? glass.h : leaf.y2 - leaf.y1;
  const cx = hasGlass ? (glass.x1 + glass.x2) / 2 : (leaf.x1 + leaf.x2) / 2;
  const cy = hasGlass ? (glass.y1 + glass.y2) / 2 : (leaf.y1 + leaf.y2) / 2;
  return {
    w, h, cx, cy, hasGlass,
    label: `${Math.round(w)}×${Math.round(h)}`,
  };
}

// ─── Слой накладок (алюминий) ────────────────────────────────────────

/**
 * Построить слой алюминиевых накладок.
 *
 * В референсе это отдельные контуры (cnstr=8,9,10) с профилями «Ряд»:
 *   - накладка рамы: inset = Накладка рамы 68, размер короче на onlayInset
 *   - накладка створки: inset = Накладка створки 39
 *
 * @param {Object} schema
 * @param {Object} [opts] {enabled, includeSash}
 * @returns {Array<{elm_type, x1,y1,x2,y2, len, kind, sourceCnstr}>}
 */
/**
 * Кольцо накладки с углами под 45°: четыре трапеции между внешним прямоугольником
 * (X1..X2, Y1..Y2) и внутренним, сжатым на t с каждой стороны. Смежные трапеции
 * стыкуются по диагонали угла, кольцо покрывается без перекрытий.
 */
export function ringPolys(X1, Y1, X2, Y2, t) {
  // t — общая ширина числом или своя ширина каждой стороны.
  const w = (t && typeof t === 'object')
    ? { left: Number(t.left) || 0, top: Number(t.top) || 0, right: Number(t.right) || 0, bottom: Number(t.bottom) || 0 }
    : { left: Number(t) || 0, top: Number(t) || 0, right: Number(t) || 0, bottom: Number(t) || 0 };
  const a = X1 + w.left, bx = X2 - w.right, c = Y1 + w.bottom, d = Y2 - w.top;
  return {
    Низ: [[X1, Y1], [X2, Y1], [bx, c], [a, c]],
    Прав: [[X2, Y1], [X2, Y2], [bx, d], [bx, c]],
    Верх: [[X2, Y2], [X1, Y2], [a, d], [bx, d]],
    Лев: [[X1, Y2], [X1, Y1], [a, c], [a, d]],
  };
}

/**
 * Кольцо детали по правилу соединения углов.
 *
 * Рисунок стыка определяется ТОЛЬКО видом угла. Галка «Обрезать по углу» на
 * форму не влияет: она отвечает за длину заготовки в спецификации, а не за то,
 * как детали стыкуются. Иначе при выключенной галке все три вида угла давали
 * одинаковую картинку, и переключение выглядело сломанным.
 *
 *   прямой угол правый — горизонтальные детали проходят насквозь,
 *                       вертикальные упираются в них торцом;
 *   прямой угол левый  — наоборот;
 *   45°                — трапеции на ус.
 *
 * @param {number} X1 @param {number} Y1 @param {number} X2 @param {number} Y2
 * @param {number|{left:number,top:number,right:number,bottom:number}} t — общая
 *   ширина детали или своя ширина каждой стороны, мм
 * @param {number} joint — код соединения
 * @param {boolean} [_cutByCorner] — не используется: форма стыка от галки не
 *   зависит. Параметр оставлен, чтобы не менять сигнатуру у вызовов и в копии
 *   модуля для браузера.
 * @returns {{Лев:number[][], Прав:number[][], Верх:number[][], Низ:number[][]}}
 */
export function ringPolysForJoint(X1, Y1, X2, Y2, t, joint, _cutByCorner) {
  const w = (t && typeof t === 'object')
    ? { left: Number(t.left) || 0, top: Number(t.top) || 0, right: Number(t.right) || 0, bottom: Number(t.bottom) || 0 }
    : { left: Number(t) || 0, top: Number(t) || 0, right: Number(t) || 0, bottom: Number(t) || 0 };
  const wL = w.left, wR = w.right, wT = w.top, wB = w.bottom;
  const code = cornerJointCode(joint) ?? CORNER_H_LONG;
  // Крошечное кольцо: срез делать некуда, детали схлопнулись бы в ноль.
  // Отдаём полные прямоугольники — они перекрываются, но кольцо остаётся
  // замкнутым и не превращается в кашу.
  if (X2 - X1 <= wL + wR || Y2 - Y1 <= wT + wB) {
    return {
      Низ: [[X1, Y1], [X2, Y1], [X2, Y1 + wB], [X1, Y1 + wB]],
      Верх: [[X1, Y2], [X2, Y2], [X2, Y2 - wT], [X1, Y2 - wT]],
      Лев: [[X1, Y1], [X1, Y2], [X1 + wL, Y2], [X1 + wL, Y1]],
      Прав: [[X2, Y1], [X2, Y2], [X2 - wR, Y2], [X2 - wR, Y1]],
    };
  }
  if (code === CORNER_MITER) return ringPolys(X1, Y1, X2, Y2, w);
  const vFull = code === CORNER_V_LONG;
  const hFull = code === CORNER_H_LONG;
  // Длинная сторона полная, короткая упирается в неё торцом. Торец короткой
  // детали отступает на ширину встречной: у вертикальной — на верх и низ,
  // у горизонтальной — на левую и правую.
  const vTop = vFull ? Y2 : Y2 - wT;
  const vBot = vFull ? Y1 : Y1 + wB;
  const hLeft = hFull ? X1 : X1 + wL;
  const hRight = hFull ? X2 : X2 - wR;
  return {
    Низ: [[hLeft, Y1], [hRight, Y1], [hRight, Y1 + wB], [hLeft, Y1 + wB]],
    Верх: [[hLeft, Y2], [hRight, Y2], [hRight, Y2 - wT], [hLeft, Y2 - wT]],
    Лев: [[X1, vBot], [X1, vTop], [X1 + wL, vTop], [X1 + wL, vBot]],
    Прав: [[X2, vBot], [X2, vTop], [X2 - wR, vTop], [X2 - wR, vBot]],
  };
}

export function buildOnlays(schema, opts = {}) {
  if (opts.enabled === false) return [];
  const W = PROFILE_WIDTHS;
  const out = [];
  // Створка: накладка по её листу (с учётом импостов и зазора), иначе — по полости
  const sashByCnstr = new Map((opts.sashBoxes || []).map((s) => [s.cnstr, s]));
  const leaves = layoutContours(schema).map((l) => {
    if (l.kind === KIND_SASH && sashByCnstr.has(l.cnstr)) {
      const sb = sashByCnstr.get(l.cnstr);
      return { ...l, x1: sb.x1, y1: sb.y1, x2: sb.x2, y2: sb.y2 };
    }
    return l;
  });
  const includeSash = opts.includeSash !== false;

  // ─── Накладки рамы: по внешнему периметру изделия (kind 'frame') ───
  if (opts.includeFrame !== false) {
    const fmat = schema.defaultMaterials || {};
    const ox = W.onlayOffset, oy = W.onlayOffset;
    const X1 = ox, X2 = schema.width - ox, Y1 = oy, Y2 = schema.height - oy;
    const tF = W.onlayFrame;
    // Накладка повторяет форму своего стыка: иначе её диагональ на ус
    // перекрывала шов, и переключение вида угла было не видно на эскизе.
    //
    // Правило у накладки своё (`cornerJointFrameOnlay` / `cornerCutFrameOnlay`),
    // а не от дерева: накладку пилят отдельно от профиля рамы. По умолчанию
    // значения совпадают с деревом, поэтому готовая настройка не меняется.
    const jointFO = CORNER_STATE.cornerJointFrameOnlay;
    const cutFO = CORNER_STATE.cornerCutFrameOnlay;
    const ringFrame = ringPolysForJoint(X1, Y1, X2, Y2, tF, jointFO, cutFO);
    // Длина детали по срезу: вид угла говорит, КАКАЯ сторона укорачивается,
    // галка — укорачивать ли вообще. Ширина встречной детали здесь — ширина
    // самой накладки, поэтому короткая сторона короче на две её ширины.
    const cutF = cornerCutLengths(X2 - X1, Y2 - Y1, tF, jointFO, cutFO);
    const sides = [
      { pos: 'Низ', ax1: X1, ay1: Y1, ax2: X2, ay2: Y1, band: [Y1, Y1 + tF], len: cutF.horizontal },
      { pos: 'Верх', ax1: X1, ay1: Y2, ax2: X2, ay2: Y2, band: [Y2 - tF, Y2], len: cutF.horizontal },
      { pos: 'Лев', ax1: X1, ay1: Y1, ax2: X1, ay2: Y2, band: [X1, X1 + tF], len: cutF.vertical },
      { pos: 'Прав', ax1: X2, ay1: Y1, ax2: X2, ay2: Y2, band: [X2 - tF, X2], len: cutF.vertical },
    ];
    for (const sd of sides) {
      out.push({
        elm_type: 'Ряд', kind: 'frame', cnstr: 0, sourceCnstr: 0,
        elm: stableElm(schema, `Ряд|рама|${sd.pos}`),
        nom: fmat.onlayFrame ?? null, region: 2,
        orientation: Math.abs(sd.ay2 - sd.ay1) < 1 ? 'Горизонтальная' : 'Вертикальная',
        pos: sd.pos,
        x1: sd.ax1, y1: sd.ay1, x2: sd.ax2, y2: sd.ay2,
        len: sd.len / 1000,
        alp1: 45, alp2: 45,
        band: sd.band,
        poly: ringFrame[sd.pos],
      });
    }
  }

  for (const leaf of leaves) {
    if (leaf.kind !== KIND_SASH) continue; // рама — по периметру, не по листам
    if (leaf.kind === KIND_SASH && !includeSash) continue;

    const isSash = leaf.kind === KIND_SASH;
    // Накладка рамы идёт по внешнему периметру, короче контура
    const inset = isSash ? (W.sashOnlayInset ?? 0) : W.onlayOffset;
    const shrink = 0;

    const x1 = leaf.x1 + inset;
    const y1 = leaf.y1 + inset;
    const x2 = leaf.x2 - inset;
    const y2 = leaf.y2 - inset;

    const w = x2 - x1;
    const h = y2 - y1;
    if (w < shrink + 10 || h < shrink + 10) continue;

    const half = shrink / 2;
    const defMat = schema.defaultMaterials || {};
    const onlayNom = isSash ? defMat.onlaySash : defMat.onlayFrame;
    const push = (ax1, ay1, ax2, ay2, angle = 45, pos) => {
      out.push({
        elm_type: 'Ряд',
        kind: isSash ? 'sash' : 'frame',
        sourceCnstr: leaf.cnstr,
        elm: stableElm(schema, `Ряд|${leaf.cnstr}|${pos}`),
        nom: onlayNom ?? null,
        region: 2,
        orientation: Math.abs(ay2 - ay1) < 1 ? 'Горизонтальная' : 'Вертикальная',
        pos,
        x1: ax1, y1: ay1, x2: ax2, y2: ay2,
        len: Math.hypot(ax2 - ax1, ay2 - ay1) / 1000,
        alp1: angle,
        alp2: angle,
      });
    };

    // Четыре стороны. Горизонтальные короче на shrink по X, вертикальные —
    // на shrink по Y (это даёт «рамку» накладок вокруг рамы).
    // Углы реза: накладки режутся под 45° (подтверждено в MDM: alp1=45, alp2=45),
    // кроме накладки рамы, где часть элементов идёт 90°.
    // Углы накладок рамы стыкуются в точке пересечения линий: горизонтальные
    // проходят до внешних вертикальных линий (без укорачивания по X), вертикальные —
    // до горизонтальных. Так смежные накладки делят угловую точку и режутся под 45°
    // (правило «Ал накл 68 рамы ряд 45°»).
    // Горизонтальные идут от левой до правой внешней линии накладки, вертикальные —
    // от нижней до верхней. Общая угловая точка (x1,y1) и т.д. совпадает у обеих накладок.
    push(x1, y1, x2, y1, 45, 'Низ');      // низ
    push(x1, y2, x2, y2, 45, 'Верх');     // верх
    push(x1, y1, x1, y2, 45, 'Лев');      // лево
    push(x2, y1, x2, y2, 45, 'Прав');     // право
    if (isSash) {
      const ts = W.onlaySash;
      for (const o of out.slice(-4)) {
        if (o.pos === 'Лев') o.band = [o.x1, o.x1 + ts];
        else if (o.pos === 'Прав') o.band = [o.x1 - ts, o.x1];
        else if (o.pos === 'Низ') o.band = [o.y1, o.y1 + ts];
        else if (o.pos === 'Верх') o.band = [o.y1 - ts, o.y1];
      }
      // Накладка створки — по своему правилу соединения углов: у неё своя
      // галка обрезки и свой вид угла, независимые от дерева створки.
      const jointSO = CORNER_STATE.cornerJointSashOnlay;
      const cutSO = CORNER_STATE.cornerCutSashOnlay;
      const ringS = ringPolysForJoint(x1, y1, x2, y2, ts, jointSO, cutSO);
      // Длина по срезу: ширина встречной детали — ширина накладки створки.
      const cutS = cornerCutLengths(w, h, ts, jointSO, cutSO);
      for (const o of out.slice(-4)) {
        o.poly = ringS[o.pos];
        const horizontal = o.orientation === 'Горизонтальная';
        o.len = (horizontal ? cutS.horizontal : cutS.vertical) / 1000;
      }
    }
  }

  // Накладки импостов: алюминиевая полоса по оси импоста, короче импоста на onlayOffset
  // с каждого конца. Материал — defaultMaterials.onlayMullion (профиль 118 мм).
  const mullionNom = schema.defaultMaterials?.onlayMullion ?? null;
  // Зазор импост-импост. Накладка импоста шире самого импоста (118 против 80),
  // поэтому на пересечении двух импостов полосы почти смыкаются. Параметр
  // раздвигает их: накладка, упирающаяся торцом в накладку перпендикулярного
  // импоста, укорачивается ещё на этот зазор. Импост, проходящий сквозь
  // пересечение, остаётся непрерывным — он лежит поверх.
  const imposts = (schema.coordinates || []).filter((c) => c.elm_type === 'Импост');
  const gap = Number(W.onlayMullionGap) || 0;
  const halfWidth = (W.onlayMullionWidth ?? 118) / 2;
  const edge = W.onlayMullionEdge ?? 20;
  const isVert = (c) => Math.abs(c.x1 - c.x2) < 1;
  // Положение торцов накладки перпендикулярного импоста вдоль нашей полосы:
  // полоса чужой накладки шириной onlayMullionWidth лежит по её оси.
  const perpEdges = (imp, vert) => {
    const res = [];
    for (const other of imposts) {
      if (other === imp || other.elm === imp.elm) continue;
      const otherVert = isVert(other);
      if (otherVert === vert) continue; // параллельные не пересекаются
      // Ось перпендикулярного импоста: у вертикального это x, у горизонтального y
      const oAxis = otherVert ? other.x1 : other.y1;
      res.push({ edgeLo: oAxis - halfWidth, edgeHi: oAxis + halfWidth });
    }
    return res;
  };
  for (const imp of imposts) {
    const vert = isVert(imp);
    let lo = (vert ? Math.min(imp.y1, imp.y2) : Math.min(imp.x1, imp.x2)) + edge;
    let hi = (vert ? Math.max(imp.y1, imp.y2) : Math.max(imp.x1, imp.x2)) - edge;
    if (gap !== 0) {
      // Допуск: торец считается примыкающим, если он стоит не дальше
      // собственного отступа (onlayMullionEdge) от кромки чужой накладки.
      const tol = Math.abs(edge) + 2;
      for (const pe of perpEdges(imp, vert)) {
        // Начало полосы упирается в дальнюю кромку чужой накладки.
        // Зазор добавляется к уже имеющемуся отступу, а не заменяет его:
        // при gap = 0 геометрия остаётся прежней.
        if (Math.abs(lo - pe.edgeHi) <= tol) lo = pe.edgeHi + edge + gap;
        // Конец полосы упирается в ближнюю кромку чужой накладки
        if (Math.abs(hi - pe.edgeLo) <= tol) hi = pe.edgeLo - edge - gap;
      }
    }
    // ось накладки = ось импоста: центр импоста по ширине профиля
    const axis = vert ? imp.x1 : imp.y1;
    if (hi - lo < 10) continue;
    const pos = axis;
    out.push({
      elm_type: 'Ряд',
      kind: 'impost',
      sourceCnstr: imp.cnstr,
      elm: stableElm(schema, `Ряд|импост|${imp.cnstr}|${imp.elm}`),
      nom: mullionNom,
      region: 2,
      orientation: vert ? 'Вертикальная' : 'Горизонтальная',
      pos: 'Импост',
      x1: vert ? pos : lo, y1: vert ? lo : pos,
      x2: vert ? pos : hi, y2: vert ? hi : pos,
      len: (hi - lo) / 1000,
      alp1: 45,
      alp2: 45,
    });
  }

  return out;
}

// ─── Раскладка в стеклопакете ────────────────────────────────────────

/**
 * Построить декоративную раскладку внутри заполнения.
 *
 * Из cx-anatomy (стеклопакет 800×1300): 8 элементов «Раскладка»,
 * образующих решётку внутри стекла. Раскладка идёт с отступом
 * от края стекла и делит его на ячейки.
 *
 * @param {Object} glass — {x1,y1,x2,y2,w,h,cnstr}
 * @param {Object} [opts] {cols, rows, inset, muntinWidth}
 * @returns {Array<{x1,y1,x2,y2,len}>}
 */
export function buildMuntins(glass, opts = {}) {
  const cols = opts.cols ?? 2;
  const rows = opts.rows ?? 2;
  if (cols < 1 && rows < 1) return [];

  const inset = opts.inset ?? 25;
  const out = [];

  const x1 = glass.x1 + inset;
  const y1 = glass.y1 + inset;
  const x2 = glass.x2 - inset;
  const y2 = glass.y2 - inset;
  const w = x2 - x1;
  const h = y2 - y1;
  if (w < 40 || h < 40) return [];

  // Вертикальные раскладки
  for (let i = 1; i < cols; i++) {
    const x = x1 + (w * i) / cols;
    out.push({ x1: x, y1, x2: x, y2, len: h / 1000, dir: 'v' });
  }
  // Горизонтальные раскладки
  for (let j = 1; j < rows; j++) {
    const y = y1 + (h * j) / rows;
    out.push({ x1, y1: y, x2, y2: y, len: w / 1000, dir: 'h' });
  }

  return out;
}

// ─── Соединения (cnn_elmnts) ─────────────────────────────────────────

/**
 * Рассчитать соединения между профилями соседних сторон контура.
 *
 * В референсе cnn_elmnts хранит пары {elm1, node1, elm2, node2, cnn,
 * aperture_len}. Углы реза (alp1/alp2) зависят от типа примыкания:
 *   - прямой угол рамы: 90°/90°
 *   - примыкание к импосту: 45°/90° или 90°/45°
 *
 * @param {Object} schema
 * @returns {Array<{elm1,node1,elm2,node2,aperture_len,type}>}
 */
/**
 * Соединения элементов по правилам cat.cnns (см. cnnRules.js).
 *
 * Правила передаются через opts.rules (нормализованные normalizeRule из базы).
 * Без правил соединения не строятся — выбор не угадывается по геометрии.
 *
 * Пары: каждый профиль с каждым смежным по углу или по импосту/створке.
 * Для каждой пары выбирается правило pickRule, вырез берётся из правила (sz).
 */
export function buildConnections(schema, geo = null, opts = {}) {
  const rules = opts.rules || [];
  if (!rules.length) return [];
  const profiles = geo ? geo.profiles : buildProfilesOnly(schema);
  const out = [];

  // Все элементы конструкции: профили рамы и створок, импосты, створки.
  // Номенклатура (nom) берётся из назначенных материалов; порог — у импостов,
  // которые опираются на пол/порог (y = 0 у нижней рамы).
  const H = schema.height;
  const elms = [];
  for (const p of profiles) {
    elms.push({
      elm: p.elm, num: p.elm, nom: p.nom ?? null, region: p.region ?? 0,
      elm_type: p.elm_type, orientation: p.orientation, pos: p.pos,
      x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2,
      length: Math.hypot(p.x2 - p.x1, p.y2 - p.y1),
      threshold: p.pos === 'Низ' && Math.abs(p.y1) < 2,
      outside: p.pos === 'Низ' || p.pos === 'Верх' || p.pos === 'Лев' || p.pos === 'Прав',
      params: p.params || {},
    });
  }
  for (const c of schema.coordinates || []) {
    if (c.elm_type !== 'Импост') continue;
    elms.push({
      elm: c.elm, num: c.elm, nom: c.nom ?? null, region: 0,
      elm_type: 'Импост', orientation: c.orientation,
      x1: c.x1, y1: c.y1, x2: c.x2, y2: c.y2,
      length: Math.hypot(c.x2 - c.x1, c.y2 - c.y1),
      threshold: false,
      outside: false,
      params: c.params || {},
    });
  }
  void H;

  // Смежность: либо общая вершина, либо конец одного лежит НА отрезке другого.
  // Второй случай нужен для накладок: накладка короче профиля на onlayOffset,
  // поэтому её концы не совпадают с вершинами рамы/импоста, а лежат на них.
  const TOL = 3;
  const onSegment = (px, py, e) => {
    const dx = e.x2 - e.x1;
    const dy = e.y2 - e.y1;
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-6) return Math.hypot(px - e.x1, py - e.y1) < TOL;
    let t = ((px - e.x1) * dx + (py - e.y1) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const cx = e.x1 + t * dx;
    const cy = e.y1 + t * dy;
    return Math.hypot(px - cx, py - cy) < TOL;
  };

  const touch = (a, b) => {
    const pa = [[a.x1, a.y1], [a.x2, a.y2]];
    const pb = [[b.x1, b.y1], [b.x2, b.y2]];
    for (const [ax, ay] of pa) for (const [bx, by] of pb) {
      if (Math.hypot(ax - bx, ay - by) < TOL) return { x: ax, y: ay };
    }
    // конец a лежит на b
    for (const [ax, ay] of pa) if (onSegment(ax, ay, b)) return { x: ax, y: ay };
    // конец b лежит на a
    for (const [bx, by] of pb) if (onSegment(bx, by, a)) return { x: bx, y: by };
    return null;
  };

  const seen = new Set();
  for (let i = 0; i < elms.length; i++) {
    for (let j = i + 1; j < elms.length; j++) {
      const a = elms[i];
      const b = elms[j];
      if (a.elm === b.elm) continue;
      const v = touch(a, b);
      if (!v) continue;

      const angle = Math.round(Math.abs(
        Math.atan2(a.y2 - a.y1, a.x2 - a.x1) - Math.atan2(b.y2 - b.y1, b.x2 - b.x1)
      ) * 180 / Math.PI);
      const key = a.elm < b.elm ? a.elm + ':' + b.elm : b.elm + ':' + a.elm;
      if (seen.has(key)) continue;
      seen.add(key);

      // Правило смотрит на первый элемент пары как «элемент 1», поэтому
      // проверяем оба порядка и берём вариант с лучшим счётом.
      const ctx = { angle, glassThickness: opts.glassThickness };
      const dAB = pickRuleDetailed(rules, a, b, ctx);
      const dBA = pickRuleDetailed(rules, b, a, ctx);
      const pick = !dAB ? dBA : !dBA ? dAB : (dBA.score > dAB.score ? dBA : dAB);
      if (!pick) continue;
      const rule = pick.rule;
      const reversed = pick === dBA && pick !== dAB;

      out.push({
        elm1: a.elm, elm2: b.elm,
        type: rule.type, cnn: rule.ref, name: rule.name,
        aperture_len: rule.sz,
        angle1: angle, angle2: angle,
        x: v.x, y: v.y,
        elm_type1: a.elm_type, elm_type2: b.elm_type,
      });
    }
  }
  return out;
}

function buildProfilesOnly(schema) {
  const leaves = layoutContours(schema);
  const profiles = [];
  for (const leaf of leaves) {
    const contour = schema.constructions.find((c) => c.cnstr === leaf.cnstr);
    if (!contour) continue;
    profiles.push(...profileRing(schema, contour, {
      x1: leaf.x1, y1: leaf.y1, x2: leaf.x2, y2: leaf.y2,
    }));
  }
  return profiles;
}

/**
 * Проём рамы: внутренняя кромка профиля рамы. Створки и полости лежат внутри него,
 * а не поверх рамы (задача: створка не перекрывает раму).
 */
export function openingOf(schema) {
  // Своя ширина стороны рамы сдвигает внутреннюю кромку только с этой
  // стороны: левая/правая — по X, нижняя/верхняя — по Y.
  const w = sideWidths('frame');
  return {
    x1: w.left, y1: w.bottom,
    x2: Math.max(w.left, schema.width - w.right),
    y2: Math.max(w.bottom, schema.height - w.top),
  };
}

/**
 * Пересчёт торцов импостов от impostEdgeInset: торец отступает от края полости
 * (положительный укорачивает импост, отрицательный удлиняет). Исходные торцы
 * запоминаются в imp.base1/base2, чтобы отступ не накапливался между пересчётами.
 */
export function applyImpostEdge(schema) {
  const e = PROFILE_WIDTHS.impostEdgeInset ?? 0;
  const op = openingOf(schema);
  for (const imp of schema.coordinates || []) {
    if (imp.elm_type !== 'Импост') continue;
    // Части, полученные разбиением на пересечении, имеют собственные торцы:
    // их нельзя растягивать до проёма, иначе часть снова станет цельной.
    if (imp.splitOf) continue;
    // Импост — сквозная деталь: он идёт от профиля до профиля через все полости,
    // которые пересекает (как в референсе). Полости при этом делятся все —
    // см. splitCrossedLeaves().
    const base = imp.dir === 'v' ? { a: op.y1, b: op.y2 } : { a: op.x1, b: op.x2 };
    imp.base = base;
    const a = base.a + e;
    const bb = base.b - e;
    if (imp.dir === 'v') { imp.y1 = Math.min(a, bb); imp.y2 = Math.max(a, bb); }
    else { imp.x1 = Math.min(a, bb); imp.x2 = Math.max(a, bb); }
    // Длина — по фактическим торцам. Без этого она оставалась от момента
    // создания импоста (на всю высоту изделия) и не учитывала отступ от края
    // рамы: на эскизе импост 1268 мм, а в спецификации 1400 мм.
    imp.len = Math.abs(bb - a) / 1000;
  }
}

/**
 * Разбить все полости, которые пересекает импост.
 *
 * Перо режет только ту полость, в которой кликнули, — но импост сквозной и
 * виден во всех полостях по своей оси. Без этого в соседней полости импост
 * нарисован, а заполнение остаётся целым («импост есть, а стекло не делится»).
 * Новый элемент импоста не создаётся: деталь уже есть, здесь только контуры.
 */
export function splitCrossedLeaves(schema) {
  const iw = PROFILE_WIDTHS.impost;
  // Торцы импостов нормализуем, чтобы проверка пересечения работала по факту,
  // а не по локальным координатам полости, в которой импост только что создан.
  applyImpostEdge(schema);
  // Части разрезанного импоста (splitOf) тоже делят полости: они занимают свою
  // часть оси и обязаны разделить всё, что пересекают. Иначе справа от
  // вертикали полость остаётся целой, хотя импост нарисован.
  const imposts = (schema.coordinates || []).filter((c) => c.elm_type === 'Импост');
  if (!imposts.length) return schema;
  for (const imp of imposts) {
    const vert = imp.dir === 'v';
    const pos = vert ? imp.x1 : imp.y1;
    for (let guard = 0; guard < 32; guard++) {
      let leaves;
      try { leaves = layoutContours(schema); } catch { return schema; }
      // Полость, которую импост пересекает, но ещё не разделил.
      // Импост должен пересекать полость ПО ОБЕИМ осям: часть разрезанного
      // импоста не доходит до соседней полости и не должна её делить.
      const alongLo = vert ? Math.min(imp.y1, imp.y2) : Math.min(imp.x1, imp.x2);
      const alongHi = vert ? Math.max(imp.y1, imp.y2) : Math.max(imp.x1, imp.x2);
      const target = leaves.find((l) => {
        const across = vert
          ? pos > l.x1 + iw / 2 && pos < l.x2 - iw / 2
          : pos > l.y1 + iw / 2 && pos < l.y2 - iw / 2;
        if (!across) return false;
        const lLo = vert ? l.y1 : l.x1;
        const lHi = vert ? l.y2 : l.x2;
        return Math.min(alongHi, lHi) - Math.max(alongLo, lLo) > iw;
      });
      if (!target) break;
      const localPos = Math.round(vert ? pos - target.x1 : pos - target.y1);
      const offset = vert ? target.x1 : target.y1;
      const contour = schema.constructions.find((c) => c.cnstr === target.cnstr);
      // extent — размер контура ВДОЛЬ оси деления (в ней задан localPos):
      // для вертикали это ширина, для горизонтали — высота.
      // to — длина самого импоста (вдоль его оси): для вертикали высота, для горизонтали ширина.
      const extent = vert ? Math.round(contour?.x ?? 0) : Math.round(contour?.y ?? 0);
      const to = vert ? Math.round(contour?.y ?? 0) : Math.round(contour?.x ?? 0);
      if (!(localPos > 0 && localPos < extent)) break;
      splitContour(schema, target.cnstr, vert ? 'v' : 'h', localPos, {
        offset, from: 0, to, noImpost: true,
      });
    }
  }
  return schema;
}

/**
 * Материализовать пересечения импостов в coordinates.
 *
 * Правило X: более ранний импост (по elm) остаётся цельным, более поздний
 * пересекающийся делится на части с разрывом по ширине встречного.
 * Так части можно выбрать и удалить — тогда пересечение становится T-образным.
 *
 * Ключевая деталь — режутся и УЖЕ разрезанные части (splitOf). Раньше они
 * исключались из проверки пересечений, и импост, добавленный третьим, не резал
 * ранее разрезанный ригель: у ригеля оставалось 3 части, а сегментов оси
 * становилось 4. recomputeSplitImpostSpans раскладывает части по сегментам
 * подряд, поэтому при расхождении количеств он схлопывал ригель в один
 * сегмент — и справа от нового импоста оставалась дыра: ни ригеля, ни стекла.
 * Именно это ломалось на последовательности «верт + верт + гориз + верт».
 *
 * Повторный вызов безопасен: у разрезанной части в её отрезке пересечений уже
 * нет, поэтому второй раз она не режется.
 */
export function applyCrossings(schema) {
  // Торцы импостов нормализуем от проёма: свежесозданный импост имеет локальные
  // координаты полости, и без этого пересечение с ним не определяется.
  applyImpostEdge(schema);
  const iw = PROFILE_WIDTHS.impost;
  // ВСЕ импосты, включая уже разрезанные части: иначе новый импост не увидит
  // те, что появились в результате прошлых пересечений.
  const all = (schema.coordinates || []).filter((e) => e.elm_type === 'Импост');
  if (all.length < 2) return schema;
  const sorted = [...all].sort((a, c) => (a.elm ?? 0) - (c.elm ?? 0));
  const kept = [];
  const extra = [];
  for (const im of sorted) {
    const vert = Math.abs(im.x1 - im.x2) < 2;
    const a1 = vert ? Math.min(im.y1, im.y2) : Math.min(im.x1, im.x2);
    const a2 = vert ? Math.max(im.y1, im.y2) : Math.max(im.x1, im.x2);
    const pos = vert ? im.x1 : im.y1;
    // ВСЕ перпендикулярные импосты, которые эта деталь пересекает.
    const crosses = [];
    for (const prev of kept) {
      const prevVert = Math.abs(prev.x1 - prev.x2) < 2;
      if (prevVert === vert) continue;
      const prevPos = prevVert ? prev.x1 : prev.y1;
      const prevA1 = prevVert ? Math.min(prev.y1, prev.y2) : Math.min(prev.x1, prev.x2);
      const prevA2 = prevVert ? Math.max(prev.y1, prev.y2) : Math.max(prev.x1, prev.x2);
      if (prevPos > a1 + 1 && prevPos < a2 - 1 && pos > prevA1 + 1 && pos < prevA2 - 1) {
        crosses.push(prevPos);
      }
    }
    if (!crosses.length) { kept.push(im); continue; }
    crosses.sort((x, y) => x - y);
    // Торец части отстоит от оси встречного импоста на половину его ширины,
    // плюс зазор импост–импост: между деревянными деталями остаётся шов.
    const cut = iw / 2 + (Number(PROFILE_WIDTHS.impostMullionGap) || 0);
    // Отрезки между пересечениями: от начала до первого импоста, между
    // импостами и от последнего до конца.
    const gaps = [];
    let cur = a1;
    for (const c of crosses) {
      const hi = Math.min(a2, c - cut);
      if (hi - cur > 10) gaps.push([cur, hi]);
      cur = Math.max(cur, c + cut);
    }
    if (a2 - cur > 10) gaps.push([cur, a2]);
    // splitOf — КОРЕНЬ цепочки, а не elm разрезаемой детали: когда режется уже
    // разрезанная часть, все части одного исходного импоста должны остаться в
    // одной группе, иначе пересчёт торцов разложит их не по своим сегментам.
    const root = im.splitOf ?? im.elm ?? 0;
    gaps.forEach(([p, q], idx) => {
      const part = { ...im, splitOf: root, splitIndex: idx, elm: (im.elm ?? 0) * 100 + idx };
      if (vert) { part.y1 = p; part.y2 = q; part.len = (q - p) / 1000; }
      else { part.x1 = p; part.x2 = q; part.len = (q - p) / 1000; }
      // Часть принадлежит той полости, в которой она реально лежит, а не той,
      // где был создан исходный импост. Иначе удаление правой части сливает
      // проёмы левой полости: cnstr остаётся от исходного импоста.
      part.cnstr = leafCnstrAt(schema, part) ?? im.cnstr;
      kept.push(part);
      extra.push(part);
    });
    // исходный импост убираем из coordinates
    extra.push({ __remove: im.elm });
  }
  if (!extra.length) return schema;
  const removeElms = new Set(extra.filter((e) => e.__remove !== undefined).map((e) => e.__remove));
  const added = extra.filter((e) => e.__remove === undefined);
  schema.coordinates = schema.coordinates.filter((c) => !(c.elm_type === 'Импост' && removeElms.has(c.elm)));
  schema.coordinates.push(...added);
  return schema;
}
/**
 * Контур, которому принадлежит часть разрезанного импоста.
 *
 * Часть лежит НА оси импоста, то есть на границе двух полостей, поэтому точку
 * берём чуть в стороне от оси — внутри нижней/левой полости. Возвращаем её
 * родителя: именно его дети и должны слиться при удалении этой части.
 */
function leafCnstrAt(schema, part) {
  const iw = PROFILE_WIDTHS.impost;
  const vert = Math.abs(part.x1 - part.x2) < 2;
  let leaves;
  try { leaves = layoutContours(schema); } catch { return null; }
  if (!leaves.length) return null;
  const mid = vert
    ? (Math.min(part.y1, part.y2) + Math.max(part.y1, part.y2)) / 2
    : (Math.min(part.x1, part.x2) + Math.max(part.x1, part.x2)) / 2;
  const pos = vert ? part.x1 : part.y1;
  const probe = vert ? [pos - iw * 0.75, mid] : [mid, pos - iw * 0.75];
  const inside = leaves.find((l) => probe[0] >= l.x1 && probe[0] <= l.x2
    && probe[1] >= l.y1 && probe[1] <= l.y2);
  if (!inside) return null;
  const parent = schema.constructions.find((c) => c.cnstr === inside.cnstr);
  if (!parent || !parent.parent) return null;
  // Если у найденной полости есть свои дети, значит она уже родитель —
  // тогда сливать надо на уровень выше.
  const hasKids = schema.constructions.some((c) => c.parent === inside.cnstr);
  if (hasKids) return inside.cnstr;
  return parent.parent;
}

/**
 * Удалить импост из схемы и СЛИТЬ проёмы по его сторонам.
 *
 * Родитель снова становится одной полостью: детей удаляем, внуков поднимаем
 * на родителя. Нельзя оставлять ребёнка с суммой размеров — тогда родитель
 * (например 1400) и ребёнок (1320) расходятся на ширину импоста и на чертеже
 * остаётся белая полоса.
 *
 * @returns {boolean} удалось ли удалить
 */
export function removeImpostFromSchema(schema, imp) {
  if (!schema || !imp) return false;
  // Сначала актуализируем торцы половин импостов от текущей геометрии:
  // после изменения габарита они могут быть от прежнего размера, а по ним
  // ищется полость для перестройки дерева (иначе остаток импоста получает
  // не тот контур и после следующего изменения размера режет чужую полость).
  try { recomputeSplitImpostSpans(schema); } catch { /* не критично */ }
  const target = (schema.coordinates || []).find((c) => c.elm_type === 'Импост'
    && (c === imp || (imp.elm !== undefined && c.elm === imp.elm)));
  if (!target) return false;
  schema.coordinates = (schema.coordinates || []).filter((c) => c !== target
    && !(c.elm_type === 'Импост' && imp.elm !== undefined && c.elm === imp.elm));
  // Дерево контуров перестраиваем целиком по оставшимся импостам. Локальное
  // слияние двух полостей не справляется, когда рядом есть другие импосты:
  // после удаления одной части разрезанного импоста у родителя оказывалось
  // четыре ребёнка, раскладка путала оси и одна полость пропадала — на эскизе
  // получался белый разрыв. Перестройка всегда даёт согласованное дерево.
  return rebuildTreeFromImposts(schema);
}

/**
 * Перестроить дерево контуров по фактическому набору импостов.
 *
 * Импосты сквозные, поэтому полости — это ячейки сетки, образованной их осями.
 * Строим двоичное дерево гильотинных разрезов: каждый узел делится одним
 * импостом на две части, листья — полости. Свойства листьев (створка,
 * фурнитура, направление открывания, раскладка) переносим со старых полостей
 * по максимальному перекрытию площадей, чтобы удаление импоста не сбрасывало
 * настройки соседних.
 *
 * @returns {boolean} удалось ли построить дерево
 */
export function rebuildTreeFromImposts(schema) {
  if (!schema) return false;
  const W = schema.width;
  const H = schema.height;
  const half = (PROFILE_WIDTHS.impost ?? 118) / 2;
  const root = rootContour(schema);
  if (!root) return false;

  // Торцы половин импостов — по текущей геометрии: по ним проверяется,
  // покрывает ли импост полость, и ищется полость-хозяин для остатка.
  try { recomputeSplitImpostSpans(schema); } catch { /* не критично */ }

  // Старые полости — источник свойств
  const oldLeaves = [];
  try {
    for (const l of layoutContours(schema)) {
      const c = schema.constructions.find((x) => x.cnstr === l.cnstr);
      if (c) oldLeaves.push({ rect: l, c });
    }
  } catch { /* раскладки нет — свойств не перенести */ }

  // Импосты по осям
  const imposts = (schema.coordinates || []).filter((c) => c.elm_type === 'Импост');
  const axisOf = (im) => (im.dir === 'v' || Math.abs(im.x1 - im.x2) < 1 ? 'v' : 'h');
  const posOf = (im) => (axisOf(im) === 'v' ? im.x1 : im.y1);

  // Пересекает ли ось `pos` прямоугольник по другой оси: части одного импоста
  // могут быть разорваны встречными импостами, важна их общая зона покрытия.
  // Импост идёт от проёма до проёма, а не от края изделия, поэтому сверяем с
  // проёмом рамы: иначе разрез «не достаёт» до края полости и не применяется.
  const op = openingOf(schema);
  const coversAt = (axis, pos, lo, hi) => {
    const oLo = axis === 'v' ? op.y1 : op.x1;
    const oHi = axis === 'v' ? op.y2 : op.x2;
    const from = Math.max(lo, oLo);
    const to = Math.min(hi, oHi);
    if (!(to - from > 1)) return false;
    const spans = imposts
      .filter((im) => axisOf(im) === axis && Math.abs(posOf(im) - pos) < 1)
      .map((im) => (axis === 'v'
        ? [Math.min(im.y1, im.y2), Math.max(im.y1, im.y2)]
        : [Math.min(im.x1, im.x2), Math.max(im.x1, im.x2)]))
      .sort((a, b) => a[0] - b[0]);
    if (!spans.length) return false;
    let cur = from;
    for (const [a, b] of spans) {
      if (a - half > cur + 1) return false; // разрыв больше толщины импоста
      cur = Math.max(cur, b + half);
      if (cur >= to - 1) return true;
    }
    return cur >= to - 1;
  };

  const usedCnstr = new Set([root.cnstr]);
  const freshCnstr = () => {
    while (usedCnstr.has(schema.nextCnstr)) schema.nextCnstr += 1;
    const n = schema.nextCnstr;
    schema.nextCnstr += 1;
    usedCnstr.add(n);
    return n;
  };
  const claimed = new Set();
  // Импосты, уже привязанные к делящему узлу
  const attached = new Set();
  const bestMatch = (rect) => {
    let best = null;
    let bestArea = 0;
    for (const ol of oldLeaves) {
      if (claimed.has(ol.c.cnstr)) continue;
      const w = Math.min(rect.x2, ol.rect.x2) - Math.max(rect.x1, ol.rect.x1);
      const h = Math.min(rect.y2, ol.rect.y2) - Math.max(rect.y1, ol.rect.y1);
      if (w <= 0 || h <= 0) continue;
      const a = w * h;
      if (a > bestArea) { bestArea = a; best = ol; }
    }
    return best;
  };

  const nodes = [];
  const leafRects = [];
  // Импост, которым поделили узел, — ему и принадлежит (нужно cutsFor)
  const nodeImposts = new Map();

  const build = (rect, parentCnstr, inheritedKind) => {
    const w = rect.x2 - rect.x1;
    const h = rect.y2 - rect.y1;
    if (!(w > 1 && h > 1)) return null;

    // Кандидаты на разрез: ось внутри прямоугольника и покрывает его целиком
    const vCuts = [];
    const hCuts = [];
    for (const im of imposts) {
      const axis = axisOf(im);
      const p = posOf(im);
      if (axis === 'v') {
        if (!(p > rect.x1 + 2 && p < rect.x2 - 2)) continue;
        if (!coversAt('v', p, rect.y1, rect.y2)) continue;
        if (!vCuts.some((q) => Math.abs(q - p) < 1)) vCuts.push(p);
      } else {
        if (!(p > rect.y1 + 2 && p < rect.y2 - 2)) continue;
        if (!coversAt('h', p, rect.x1, rect.x2)) continue;
        if (!hCuts.some((q) => Math.abs(q - p) < 1)) hCuts.push(p);
      }
    }
    vCuts.sort((a, b) => a - b);
    hCuts.sort((a, b) => a - b);

    const cut = vCuts.length ? { axis: 'v', pos: vCuts[0] }
      : (hCuts.length ? { axis: 'h', pos: hCuts[0] } : null);

    // Контур: лист наследует свойства старой полости, узел — новый номер
    let cnstr;
    let props = null;
    if (cut) {
      cnstr = (parentCnstr === null) ? root.cnstr : freshCnstr();
      usedCnstr.add(cnstr);
    } else {
      const m = bestMatch(rect);
      if (m) {
        claimed.add(m.c.cnstr);
        cnstr = m.c.cnstr;
        usedCnstr.add(cnstr);
        props = m.c;
      } else {
        cnstr = freshCnstr();
      }
    }

    const node = normalizeContour({
      cnstr,
      parent: parentCnstr === null ? 0 : parentCnstr,
      kind: props ? props.kind : inheritedKind,
      x: w,
      y: h,
    });
    if (props) {
      // Переносим настройки старой полости
      for (const k of ['furn', 'direction', 'h_ruch', 'fix_ruch', 'is_rectangular', 'dop', 'muntins']) {
        if (props[k] !== undefined) node[k] = props[k];
      }
    }
    nodes.push(node);

    if (!cut) {
      leafRects.push({ cnstr, rect });
      return cnstr;
    }

    const { axis, pos } = cut;
    const a = {
      x1: rect.x1, y1: rect.y1,
      x2: axis === 'v' ? pos - half : rect.x2,
      y2: axis === 'h' ? pos - half : rect.y2,
    };
    const b = {
      x1: axis === 'v' ? pos + half : rect.x1,
      y1: axis === 'h' ? pos + half : rect.y1,
      x2: rect.x2, y2: rect.y2,
    };
    // Запоминаем, какие части импоста делят ИМЕННО этот узел. Части одного
    // импоста лежат в разных полостях по перпендикулярной оси, поэтому брать
    // все части на оси нельзя: центральная и правая части попадали в один
    // узел, и правка размера считала их локальные координаты от чужой полости
    // — любое перемещение отклонялось как «полость слишком узкая».
    const rectOf = rect;
    const dividing = imposts.filter((im) => {
      if (axisOf(im) !== axis || Math.abs(posOf(im) - pos) > 1) return false;
      return axis === 'v'
        ? Math.min(Math.max(im.y1, im.y2), rectOf.y2) - Math.max(Math.min(im.y1, im.y2), rectOf.y1) > 1
        : Math.min(Math.max(im.x1, im.x2), rectOf.x2) - Math.max(Math.min(im.x1, im.x2), rectOf.x1) > 1;
    });
    nodeImposts.set(cnstr, dividing);
    for (const im of dividing) attached.add(im);
    build(a, cnstr, node.kind);
    build(b, cnstr, node.kind);
    return cnstr;
  };

  const rootRect = { x1: 0, y1: 0, x2: W, y2: H };
  build(rootRect, null, root.kind);

  if (!nodes.length) return false;

  // Родители должны идти раньше детей — порядок не важен для раскладки,
  // но так проще читать дерево
  schema.constructions = nodes;
  // Корень всегда равен габариту изделия
  const newRoot = schema.constructions.find((c) => c.parent === 0);
  if (!newRoot) return false;
  newRoot.x = W;
  newRoot.y = H;

  // Импосты привязываем к узлам, которые они делят
  for (const [cnstr, list] of nodeImposts) {
    for (const im of list) im.cnstr = cnstr;
  }
  // Остальные импосты (не попавшие в разрезы) относим к листу, который они
  // пересекают: иначе правка размера считает координаты от чужой полости.
  for (const im of imposts) {
    if (attached.has(im)) continue;
    const axis = axisOf(im);
    const p = posOf(im);
    const a1 = axis === 'v' ? Math.min(im.y1, im.y2) : Math.min(im.x1, im.x2);
    const a2 = axis === 'v' ? Math.max(im.y1, im.y2) : Math.max(im.x1, im.x2);
    const host = leafRects.find((l) => {
      const inside = axis === 'v' ? (l.rect.x1 <= p && p <= l.rect.x2) : (l.rect.y1 <= p && p <= l.rect.y2);
      if (!inside) return false;
      const lLo = axis === 'v' ? l.rect.y1 : l.rect.x1;
      const lHi = axis === 'v' ? l.rect.y2 : l.rect.x2;
      return Math.min(a2, lHi) - Math.max(a1, lLo) > 1;
    }) || leafRects.find((l) => (axis === 'v' ? (l.rect.x1 <= p && p <= l.rect.x2) : (l.rect.y1 <= p && p <= l.rect.y2)));
    if (host) im.cnstr = host.cnstr;
  }

  // Локальные позиции импостов — от новых полостей
  try { rebuildContourSizes(schema); } catch { /* не критично */ }
  // Торцы половин — уже по новой раскладке (часть могла сменить полость)
  try { recomputeSplitImpostSpans(schema); } catch { /* не критично */ }
  return true;
}

/**
 * Переместить импост на новую позицию (абсолютные координаты схемы).
 *
 * На X-пересечении импостов одна деталь разрезается на половины (`splitOf`):
 * вертикальный импост остаётся цельным, а горизонтальный распадается на две
 * части — слева и справа от вертикали. Это ДВЕ РАЗНЫЕ детали: у каждой своя
 * полость, свой размер и своя позиция. Поэтому двигается только та часть, по
 * которой щёлкнули, — вторая остаётся на месте. Правка размера в левой полости
 * не должна тянуть за собой правую.
 *
 * Позиция приходит абсолютной, а размеры частей заданы в локальных
 * координатах родительской полости, поэтому переводим через смещение
 * `pos - localPos`.
 *
 * @param {Object} schema
 * @param {number|Object} elmOrImpost — номер элемента или сам элемент
 * @param {number} newPos — новая позиция в мм (абсолютная)
 * @returns {boolean} удалось ли переместить
 */
export function moveImpostInSchema(schema, elmOrImpost, newPos) {
  if (!schema || elmOrImpost == null) return false;
  const target = typeof elmOrImpost === 'object'
    ? elmOrImpost
    : (schema.coordinates || []).find((c) => c.elm_type === 'Импост' && c.elm === elmOrImpost);
  if (!target || target.elm_type !== 'Импост') return false;
  const pos = Number(newPos);
  if (!Number.isFinite(pos)) return false;

  const dir = target.dir || (Math.abs(target.x1 - target.x2) < 1 ? 'v' : 'h');
  // Минимальная полость по каждую сторону от импоста
  const MIN = 50;

  // Двигаем ровно одну деталь. Половины разрезанного импоста независимы,
  // поэтому соседняя половина остаётся на своей высоте.
  const parent = schema.constructions.find((c) => c.cnstr === target.cnstr);
  if (!parent) return false;
  // Смещение локальной системы координат полости вдоль оси импоста.
  // Считаем от СТАРОЙ абсолютной позиции: pos — уже новая, из неё смещение
  // не вывести.
  const oldAbs = Number.isFinite(target.pos) ? target.pos : pos;
  const oldLocal = Number.isFinite(target.localPos) ? target.localPos : oldAbs;
  const offset = oldAbs - oldLocal;
  const newLocal = pos - offset;
  const parentSize = dir === 'v' ? parent.x : parent.y;
  if (!(newLocal > MIN && newLocal < parentSize - MIN)) return false;

  // Снимок состояния: если после перемещения чертёж развалится, вернём как было.
  // Дешевле откатить целиком, чем городить проверки на каждый вырожденный случай
  // (например, импост уехал туда, где перпендикулярный уже не помещается).
  const snapshot = {
    constructions: schema.constructions.map((c) => ({ ...c })),
    coordinates: (schema.coordinates || []).map((c) => ({ ...c })),
  };
  const restore = () => {
    schema.constructions = snapshot.constructions.map((c) => ({ ...c }));
    schema.coordinates = snapshot.coordinates.map((c) => ({ ...c }));
  };

  target.pos = pos;
  target.localPos = newLocal;
  if (dir === 'v') { target.x1 = pos; target.x2 = pos; } else { target.y1 = pos; target.y2 = pos; }

  // Размеры всех полостей пересчитываем обходом дерева от корня по фактическим
  // позициям импостов. Наследовать размеры от родителя недостаточно: когда
  // сдвигается внешний импост, вложенная полость меняет размер, но её
  // собственный импост остаётся на прежнем локальном месте — сумма детей
  // перестаёт сходиться с родителем, и на эскизе появляются белые разрывы.
  if (!rebuildContourSizes(schema)) { restore(); return false; }
  recomputeSplitImpostSpans(schema);

  // Проверка результата: полости не должны налезать, половины импостов — не
  // совпадать. Вырожденный случай откатываем целиком.
  if (!geometrySane(schema)) { restore(); return false; }
  return true;
}

/**
 * Переместить ВСЮ ось импоста на новую позицию.
 *
 * В отличие от moveImpostInSchema, который двигает одну деталь, здесь
 * переезжают все части, стоящие на этой оси. Это нужно для внутреннего
 * размера между двумя импостами: размер — это расстояние между осями, одно
 * число на всю ось. Если импост разрезан на половины и они стоят на одной
 * позиции, сдвиг только одной половины развалил бы чертёж.
 *
 * @param {Object} schema
 * @param {'v'|'h'} dir — направление импостов
 * @param {number} oldPos — текущая позиция оси
 * @param {number} newPos — новая позиция оси
 * @returns {boolean} удалось ли переместить все части
 */
export function moveImpostAxisInSchema(schema, dir, oldPos, newPos) {
  if (!schema) return false;
  const pos = Number(newPos);
  if (!Number.isFinite(pos)) return false;
  const parts = (schema.coordinates || []).filter((c) => c.elm_type === 'Импост'
    && c.dir === dir && Math.abs((dir === 'v' ? c.x1 : c.y1) - oldPos) < 1);
  if (!parts.length) return false;

  const snapshot = {
    constructions: schema.constructions.map((c) => ({ ...c })),
    coordinates: (schema.coordinates || []).map((c) => ({ ...c })),
  };
  const restore = () => {
    schema.constructions = snapshot.constructions.map((c) => ({ ...c }));
    schema.coordinates = snapshot.coordinates.map((c) => ({ ...c }));
  };

  // Двигаем все части АТОМАРНО: сначала переносим координаты у всех, и только
  // потом пересчитываем раскладку и проверяем её. Если двигать по одной с
  // проверкой после каждого шага, промежуточное состояние невалидно (одна
  // половина уже сдвинута, вторая ещё нет — полости налезают), и перемещение
  // отклонялось целиком. Именно из-за этого «любой импост не помещается» на
  // схеме, где части импостов стоят на разной высоте.
  const MIN = 50;
  for (const part of parts) {
    const parent = schema.constructions.find((c) => c.cnstr === part.cnstr);
    if (!parent) { restore(); return false; }
    const oldAbs = Number.isFinite(part.pos) ? part.pos : pos;
    const oldLocal = Number.isFinite(part.localPos) ? part.localPos : oldAbs;
    const newLocal = pos - (oldAbs - oldLocal);
    const parentSize = dir === 'v' ? parent.x : parent.y;
    if (!(newLocal > MIN && newLocal < parentSize - MIN)) { restore(); return false; }
    part.pos = pos;
    part.localPos = newLocal;
    if (dir === 'v') { part.x1 = pos; part.x2 = pos; } else { part.y1 = pos; part.y2 = pos; }
  }

  if (!rebuildContourSizes(schema)) { restore(); return false; }
  recomputeSplitImpostSpans(schema);
  if (!geometrySane(schema)) { restore(); return false; }
  return true;
}

/**
 * Пересчитать размеры всех контуров по фактическим позициям импостов.
 *
 * Обход идёт от корня: полость знает свой абсолютный прямоугольник, а импост
 * на её оси делит этот прямоугольник на две дочерние полости. Так размеры
 * сходятся на любом уровне вложенности — и для внешнего импоста, и для
 * вложенного, и для нескольких импостов на одной оси.
 *
 * @returns {boolean} удалось ли разложить дерево без вырожденных полостей
 */
/**
 * Синхронизировать проём контура (`w`/`h`) с его габаритом (`x`/`y`).
 *
 * В эталоне у контура две пары размеров: `x`/`y` — габарит, `w`/`h` — проём,
 * то есть габарит без профилей рамки: 18 мм с каждой стороны. Проверено на
 * 580 контурах эталона, несущих фурнитуру: `w = x − 36`, `h = y − 36`.
 *
 * Габарит меняется при любой правке геометрии (перетаскивание импоста,
 * изменение размера изделия), а `w`/`h` сами не обновляются. Из-за этого
 * расчёт фурнитуры брал устаревший размер проёма, и состав комплекта не
 * менялся при изменении размера створки.
 *
 * @param {object} schema
 */
export function syncContourOpenings(schema) {
  const INSET = 18;
  for (const c of schema?.constructions ?? []) {
    const x = Number(c.x) || 0;
    const y = Number(c.y) || 0;
    // Для вырожденных контуров (x = 0) проём не считаем: пусть остаётся 0,
    // это признак «размер неизвестен».
    if (x > 2 * INSET) c.w = x - 2 * INSET;
    if (y > 2 * INSET) c.h = y - 2 * INSET;
  }
}

export function rebuildContourSizes(schema) {
  const root = rootContour(schema);
  if (!root) return false;
  const half = (PROFILE_WIDTHS.impost ?? 118) / 2;
  const rects = new Map();
  let broken = false;

  const walk = (cnstr, x1, y1, x2, y2) => {
    if (broken) return;
    if (!(x2 - x1 > 1 && y2 - y1 > 1)) { broken = true; return; }
    rects.set(cnstr, { x1, y1, x2, y2 });
    const kids = schema.constructions.filter((c) => c.parent === cnstr);
    if (!kids.length) return;
    if (kids.length !== 2) return; // нестандартное деление не трогаем
    // Импост, который делит эту полость
    const imp = (schema.coordinates || []).find((c) => c.elm_type === 'Импост'
      && c.cnstr === cnstr && !c.splitOf);
    const impPart = imp || (schema.coordinates || []).find((c) => c.elm_type === 'Импост' && c.cnstr === cnstr);
    if (!impPart) {
      // Импоста нет — делим пропорционально прежним размерам
      const vert = Math.abs(kids[0].x - kids[1].x) > 1e-9;
      const total = kids.reduce((a, k) => a + (vert ? k.x : k.y), 0);
      const span = vert ? x2 - x1 : y2 - y1;
      if (!(total > 0)) return;
      let cur = vert ? x1 : y1;
      for (const k of kids) {
        const part = ((vert ? k.x : k.y) / total) * span;
        if (vert) walk(k.cnstr, cur, y1, cur + part, y2);
        else walk(k.cnstr, x1, cur, x2, cur + part);
        cur += part;
      }
      return;
    }
    const vert = impPart.dir === 'v';
    const pos = vert ? impPart.x1 : impPart.y1;
    const [a, b] = kids;
    if (vert) {
      if (!(pos - half - x1 > 1 && x2 - (pos + half) > 1)) { broken = true; return; }
      walk(a.cnstr, x1, y1, pos - half, y2);
      walk(b.cnstr, pos + half, y1, x2, y2);
    } else {
      if (!(pos - half - y1 > 1 && y2 - (pos + half) > 1)) { broken = true; return; }
      walk(a.cnstr, x1, y1, x2, pos - half);
      walk(b.cnstr, x1, pos + half, x2, y2);
    }
  };

  walk(root.cnstr, 0, 0, schema.width, schema.height);
  if (broken) return false;

  // Размеры контуров — из абсолютных прямоугольников
  for (const c of schema.constructions) {
    const r = rects.get(c.cnstr);
    if (!r) continue;
    c.x = r.x2 - r.x1;
    c.y = r.y2 - r.y1;
  }
  // Корень всегда равен габариту изделия
  root.x = schema.width;
  root.y = schema.height;

  // Проём (`w`/`h`) держим в согласии с габаритом: это габарит без профилей,
  // то есть `x − 36` и `y − 36`. Без этой синхронизации после перетаскивания
  // импоста `x` менялся, а `w` оставался прежним — и расчёт фурнитуры брал
  // устаревший размер, поэтому состав комплекта не менялся при изменении
  // размера створки.
  syncContourOpenings(schema);

  // Локальные позиции импостов пересчитываем от новых прямоугольников полостей
  for (const imp of schema.coordinates || []) {
    if (imp.elm_type !== 'Импост') continue;
    const r = rects.get(imp.cnstr);
    if (!r) continue;
    const vert = imp.dir === 'v';
    imp.localPos = (vert ? imp.x1 : imp.y1) - (vert ? r.x1 : r.y1);
  }
  return true;
}

/**
 * Проверить, что раскладка не развалилась: полости конечны, не вырождены,
 * не налезают друг на друга, а части импостов имеют положительную длину и
 * половины одного импоста не схлопнулись в одну полосу.
 */
function geometrySane(schema) {
  let leaves;
  try { leaves = layoutContours(schema); } catch { return false; }
  if (!leaves.length) return false;
  for (const l of leaves) {
    if (![l.x1, l.x2, l.y1, l.y2].every(Number.isFinite)) return false;
    if (l.x2 - l.x1 < 1 || l.y2 - l.y1 < 1) return false;
    if (l.x1 < -1 || l.y1 < -1 || l.x2 > schema.width + 1 || l.y2 > schema.height + 1) return false;
  }
  for (let i = 0; i < leaves.length; i += 1) {
    for (let j = i + 1; j < leaves.length; j += 1) {
      const a = leaves[i], b = leaves[j];
      if (Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1) > 1
        && Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1) > 1) return false;
    }
  }
  const byBase = new Map();
  for (const im of schema.coordinates || []) {
    if (im.elm_type !== 'Импост') continue;
    const len = Math.abs(im.dir === 'v' ? im.y2 - im.y1 : im.x2 - im.x1);
    if (!(len > 1)) return false;
    if (!im.splitOf) continue;
    if (!byBase.has(im.splitOf)) byBase.set(im.splitOf, []);
    byBase.get(im.splitOf).push(im);
  }
  for (const [, arr] of byBase) {
    if (arr.length !== 2) continue;
    const [a, b] = arr;
    if (Math.abs(a.x1 - b.x1) < 2 && Math.abs(a.x2 - b.x2) < 2
      && Math.abs(a.y1 - b.y1) < 2 && Math.abs(a.y2 - b.y2) < 2) return false;
  }
  return true;
}

/**
 * Пересчитать торцы половин импостов (splitOf).
 *
 * Половины образуются там, где импост упирается в перпендикулярный импост.
 * Поэтому границы половин задаются не полостями (полость-родитель к этому
 * моменту уже разрезана и в раскладке её нет), а позициями перпендикулярных
 * импостов: полоса идёт от кромки проёма до кромки встречного импоста,
 * затем от его второй кромки — до следующего и так далее.
 *
 * Целые импосты выставляет applyImpostEdge — они идут через весь проём.
 */
function recomputeSplitImpostSpans(schema) {
  const parts = (schema.coordinates || []).filter((c) => c.elm_type === 'Импост' && c.splitOf);
  if (!parts.length) return;
  const op = openingOf(schema);
  const e = PROFILE_WIDTHS.impostEdgeInset ?? 0;
  // Половина ширины встречного импоста плюс зазор импост–импост:
  // торец части отстоит от его оси на эту величину.
  const half = (PROFILE_WIDTHS.impost ?? 118) / 2 + (Number(PROFILE_WIDTHS.impostMullionGap) || 0);
  const allImposts = (schema.coordinates || []).filter((c) => c.elm_type === 'Импост');

  // Сегменты оси между перпендикулярными импостами
  const segmentsFor = (vert) => {
    const lo0 = (vert ? op.y1 : op.x1) + e;
    const hi0 = (vert ? op.y2 : op.x2) - e;
    const cuts = allImposts
      .filter((c) => c.dir !== (vert ? 'v' : 'h'))
      .map((c) => (c.dir === 'v' ? c.x1 : c.y1))
      .filter((p) => p > lo0 && p < hi0)
      .sort((a, b) => a - b);
    const segs = [];
    let cur = lo0;
    for (const p of cuts) {
      const end = p - half;
      if (end - cur > 10) segs.push([cur, end]);
      cur = p + half;
    }
    if (hi0 - cur > 10) segs.push([cur, hi0]);
    return segs;
  };
  const segCache = { v: null, h: null };
  const segsOf = (vert) => {
    const k = vert ? 'v' : 'h';
    if (!segCache[k]) segCache[k] = segmentsFor(vert);
    return segCache[k];
  };

  /** Поставить части торцы по сегменту. */
  const applySeg = (part, vert, seg) => {
    const [lo, hi] = seg;
    if (vert) { part.y1 = lo; part.y2 = hi; } else { part.x1 = lo; part.x2 = hi; }
    part.len = (hi - lo) / 1000;
  };
  const loOf = (p, vert) => (vert ? Math.min(p.y1, p.y2) : Math.min(p.x1, p.x2));
  const hiOf = (p, vert) => (vert ? Math.max(p.y1, p.y2) : Math.max(p.x1, p.x2));

  // Части одного исходного импоста лежат ПОДРЯД вдоль оси: первая — в первом
  // сегменте, вторая — во втором и так далее. Поэтому раскладываем их по
  // порядку. Раньше каждая часть искала сегмент по своей полости, но у частей
  // может остаться общий предок (cnstr корня) — тогда обе находили один и тот
  // же сегмент и схлопывались в одну полосу.
  const groups = new Map();
  for (const part of parts) {
    const key = `${part.splitOf}|${part.dir}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(part);
  }

  for (const list of groups.values()) {
    const vert = list[0].dir === 'v';
    const segs = segsOf(vert);
    if (!segs.length) continue;
    list.sort((a, b) => loOf(a, vert) - loOf(b, vert));

    // Обычный случай: частей столько же, сколько сегментов оси
    if (list.length === segs.length) {
      list.forEach((part, i) => applySeg(part, vert, segs[i]));
      continue;
    }

    // Частей и сегментов не поровну (сегмент выродился или часть осиротела) —
    // ищем сегмент по полости части, как раньше.
    for (const part of list) {
      const cav = contourRect(schema, part.cnstr);
      let best = null;
      if (cav) {
        const cLo = vert ? cav.y1 : cav.x1;
        const cHi = vert ? cav.y2 : cav.x2;
        let bestOv = -1;
        for (const seg of segs) {
          const ov = Math.min(cHi, seg[1]) - Math.max(cLo, seg[0]);
          if (ov > bestOv) { bestOv = ov; best = seg; }
        }
        if (!(bestOv > 1)) best = null;
      }
      if (!best) {
        const mid = (loOf(part, vert) + hiOf(part, vert)) / 2;
        let bestDist = Infinity;
        for (const seg of segs) {
          const d = mid < seg[0] ? seg[0] - mid : (mid > seg[1] ? mid - seg[1] : 0);
          if (d < bestDist) { bestDist = d; best = seg; }
        }
      }
      if (best) applySeg(part, vert, best);
    }
  }
}

/**
 * Прямоугольник, который занимает контур в раскладке.
 *
 * Контур-родитель сам в раскладке не появляется (вместо него идут листья),
 * поэтому его границы собираем как объединение всех его потомков-листьев.
 * Без этого часть импоста не могла определить, к какому сегменту оси она
 * относится, и после сдвига соседнего импоста половины схлопывались в одну.
 */
function contourRect(schema, cnstr) {
  let leaves;
  try { leaves = layoutContours(schema); } catch { return null; }
  if (!leaves.length) return null;
  // Цепочка предков для каждого контура
  const parentOf = new Map(schema.constructions.map((c) => [c.cnstr, c.parent]));
  const belongs = (leafCnstr, target) => {
    let cur = leafCnstr;
    let guard = 0;
    while (cur !== undefined && cur !== null && guard++ < 200) {
      if (cur === target) return true;
      cur = parentOf.get(cur);
    }
    return false;
  };
  let rect = null;
  for (const l of leaves) {
    if (!belongs(l.cnstr, cnstr)) continue;
    if (!rect) rect = { x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2 };
    else {
      rect.x1 = Math.min(rect.x1, l.x1);
      rect.y1 = Math.min(rect.y1, l.y1);
      rect.x2 = Math.max(rect.x2, l.x2);
      rect.y2 = Math.max(rect.y2, l.y2);
    }
  }
  return rect;
}

/**
 * Уравнять размеры нескольких заполнений по оси.
 *
 * Уравниваются именно ЗАПОЛНЕНИЯ (стёкла), а не полости: у полости с импостом
 * по бокам отступ меньше, чем у полости с рамой, поэтому равные полости дают
 * разные стёкла. У каждой полости замеряем сумму отступов (размер полости минус
 * размер стекла), а затем ставим импосты на нужные абсолютные позиции.
 *
 * Работаем не с одними выбранными, а со всей их цепочкой — всеми полостями
 * ряда (столбца). Между выбранными могут стоять чужие полости, и тогда
 * «уравнять» значит подогнать выбранные под САМОЕ ЛЕВОЕ (верхнее) выбранное,
 * а промежуточные примут остаток. Если же выбраны все полости цепочки, делим
 * длину поровну — иначе заполнения просто нечем заполнить ряд.
 *
 * @param {Object} schema
 * @param {Array<number>} cnstrs — номера полостей выбранных заполнений
 * @param {'h'|'v'} axis — 'h' равняет ширины, 'v' — высоты
 * @returns {{ok: boolean, count?: number, reason?: string}}
 */
export function equalizeFillings(schema, cnstrs, axis) {
  if (!schema) return { ok: false, reason: 'нет схемы' };
  const list = [...new Set((cnstrs || []).map(Number).filter(Number.isFinite))];
  if (list.length < 2) return { ok: false, reason: 'нужно минимум два заполнения' };
  const byX = axis === 'h';

  const snapshot = {
    constructions: schema.constructions.map((c) => ({ ...c })),
    coordinates: (schema.coordinates || []).map((c) => ({ ...c })),
  };
  const restore = () => {
    schema.constructions = snapshot.constructions.map((c) => ({ ...c }));
    schema.coordinates = snapshot.coordinates.map((c) => ({ ...c }));
  };

  // Раскладка могла быть построена при других размерах конструктива: тогда
  // зазор между полостями не равен текущей ширине импоста, и проверка ниже
  // отказывала на ровном месте («полости ряда разделены не одним импостом»).
  // Так бывает после правки «Импост, ширина» в панели конструктива: размер
  // профиля уже новый, а полости ещё нарезаны по старому. Пересобираем
  // размеры полостей от осей импостов — операция идемпотентна и на верной
  // схеме ничего не меняет. Если дерево нестандартное и пересборка не
  // удалась, работаем с тем, что есть: ниже размеры берутся из геометрии,
  // а не из глобальной настройки, поэтому и такой случай не откажет.
  rebuildContourSizes(schema);

  const leaves = layoutContours(schema);
  const selected = list.map((cnstr) => leaves.find((l) => l.cnstr === cnstr)).filter(Boolean);
  if (selected.length !== list.length) return { ok: false, reason: 'заполнение не найдено в раскладке' };

  // Выбранные должны лежать в одном ряду (столбце) — иначе их размеры
  // несравнимы: у полостей разных рядов разная длина по другой оси.
  const crossLo = Math.max(...selected.map((r) => (byX ? r.y1 : r.x1)));
  const crossHi = Math.min(...selected.map((r) => (byX ? r.y2 : r.x2)));
  if (!(crossHi - crossLo > 1)) {
    return { ok: false, reason: 'выбранные заполнения в разных рядах — равнять по этой оси нельзя' };
  }

  // Цепочка — все полости ряда, включая промежуточные невыбранные
  const chain = leaves
    .filter((l) => {
      const lo = byX ? l.y1 : l.x1;
      const hi = byX ? l.y2 : l.x2;
      return Math.min(hi, crossHi) - Math.max(lo, crossLo) > 1;
    })
    .sort((a, b) => (byX ? a.x1 - b.x1 : a.y1 - b.y1));
  if (chain.length < 2) return { ok: false, reason: 'ряд состоит из одной полости' };

  // Между соседями цепочки обязан быть ровно один импост. Ширину разделителя
  // берём из самой геометрии — это фактический зазор между полостями, — а не
  // из глобальной настройки конструива: схема могла быть построена при другой
  // ширине профиля, и тогда сравнение с настройкой отказывало без причины.
  //
  // Разделитель может быть НУЛЕВОЙ ширины: в «Безрамном остеклении» импост
  // (стойка) настраивается 0 мм, и полости смыкаются вплотную. Тогда ось
  // импоста лежит на границе полостей, а не в середине зазора; это не повод
  // отказывать — импост есть, просто его ширина 0.
  const dividers = [];
  for (let i = 0; i + 1 < chain.length; i += 1) {
    const a = chain[i];
    const b = chain[i + 1];
    const gapLo = byX ? a.x2 : a.y2;
    const gapHi = byX ? b.x1 : b.y1;
    const gap = gapHi - gapLo;
    // Полости налезают друг на друга — разделителя нет
    if (gap < -1) {
      return { ok: false, reason: 'полости ряда разделены не одним импостом' };
    }
    const zeroGap = !(gap > 1);
    const mid = zeroGap ? gapLo : (gapLo + gapHi) / 2;
    const im = (schema.coordinates || []).find((c) => {
      if (c.elm_type !== 'Импост') return false;
      const vert = c.dir === 'v';
      if (byX !== vert) return false;
      if (Math.abs((vert ? c.x1 : c.y1) - mid) > 2) return false;
      const a1 = vert ? Math.min(c.y1, c.y2) : Math.min(c.x1, c.x2);
      const a2 = vert ? Math.max(c.y1, c.y2) : Math.max(c.x1, c.x2);
      const cLo = byX ? Math.max(a.y1, b.y1) : Math.max(a.x1, b.x1);
      const cHi = byX ? Math.min(a.y2, b.y2) : Math.min(a.x2, b.x2);
      return Math.min(a2, cHi) - Math.max(a1, cLo) > 1;
    });
    if (!im) return { ok: false, reason: 'между полостями ряда нет импоста' };
    const width = Math.max(0, gap);
    dividers.push({ elm: im, width, half: width / 2 });
  }

  const chainCnstrs = chain.map((l) => l.cnstr);
  const selSet = new Set(list);
  const allSelected = chain.every((l) => selSet.has(l.cnstr));
  // Суммарная толщина разделителей — по факту, а не по числу импостов
  const totalImposts = dividers.reduce((sum, d) => sum + d.width, 0);

  // Опорное заполнение для режима «равняем по левому выбранному».
  // Размер берём из исходной раскладки: после сдвигов он изменится.
  // Меряем стекло. У створки стекла может не быть — узкая полость, слишком
  // большой sashGlassInset. Тогда меряем саму створку (её кольцо профилей):
  // для створки это и есть её видимый размер, и равнять по нему правильнее,
  // чем отказывать с «нет стекла».
  const geo0 = buildGeometry(schema);
  const glass0 = new Map();
  for (const g of geo0.glasses || []) glass0.set(g.cnstr, g);
  const sashRing0 = new Map();
  {
    const acc = new Map();
    for (const p of geo0.profiles || []) {
      if (!p || p.cnstr == null) continue;
      const cur = acc.get(p.cnstr) || { x1: Infinity, x2: -Infinity, y1: Infinity, y2: -Infinity };
      cur.x1 = Math.min(cur.x1, p.x1, p.x2);
      cur.x2 = Math.max(cur.x2, p.x1, p.x2);
      cur.y1 = Math.min(cur.y1, p.y1, p.y2);
      cur.y2 = Math.max(cur.y2, p.y1, p.y2);
      acc.set(p.cnstr, cur);
    }
    for (const [cnstr, r] of acc) {
      sashRing0.set(cnstr, { w: r.x2 - r.x1, h: r.y2 - r.y1 });
    }
  }
  const refIdx = chain.findIndex((l) => selSet.has(l.cnstr));
  const refGlass0 = glass0.get(chainCnstrs[refIdx]);
  let refGlass = refGlass0 ? (byX ? refGlass0.w : refGlass0.h) : 0;
  if (!(refGlass > 20)) {
    // Стекла нет — берём створку. Её отступ от полости учтётся через insets.
    const ring = sashRing0.get(chainCnstrs[refIdx]);
    const refLeaf = chain[refIdx];
    const ringSize = ring ? (byX ? ring.w : ring.h) : 0;
    const leafSize = byX ? (refLeaf.x2 - refLeaf.x1) : (refLeaf.y2 - refLeaf.y1);
    if (ringSize > 20) refGlass = ringSize;
    else if (leafSize > 20) refGlass = leafSize;
  }
  if (!allSelected && !(refGlass > 20)) {
    return { ok: false, reason: 'у выбранного заполнения нет ни стекла, ни створки' };
  }

  // Отступы полости (размер полости минус размер стекла) — величина постоянная
  // для полости, но у слишком узкой полости стекла может не быть вовсе, и
  // измерить отступ нечем. Поэтому делаем несколько проходов: на первом
  // неизвестные отступы считаем нулевыми, после сдвига полость становится
  // шире, стекло появляется — и следующий проход уточняет размеры.
  let insets = null;
  let prevPositions = null;
  for (let pass = 0; pass < 4; pass += 1) {
    const freshLeaves = layoutContours(schema);
    const measured = [];
    for (const cnstr of chainCnstrs) {
      const r = freshLeaves.find((l) => l.cnstr === cnstr);
      if (!r) { restore(); return { ok: false, reason: 'раскладка изменилась' }; }
      measured.push(r);
    }

    const geo = buildGeometry(schema);
    const glassNow = new Map();
    for (const g of geo.glasses || []) glassNow.set(g.cnstr, g);
    // Кольцо створки на этот проход — запасной размер, когда стекла нет
    const ringNow = new Map();
    {
      const acc = new Map();
      for (const p of geo.profiles || []) {
        if (!p || p.cnstr == null) continue;
        const cur = acc.get(p.cnstr) || { x1: Infinity, x2: -Infinity, y1: Infinity, y2: -Infinity };
        cur.x1 = Math.min(cur.x1, p.x1, p.x2);
        cur.x2 = Math.max(cur.x2, p.x1, p.x2);
        cur.y1 = Math.min(cur.y1, p.y1, p.y2);
        cur.y2 = Math.max(cur.y2, p.y1, p.y2);
        acc.set(p.cnstr, cur);
      }
      for (const [cnstr, r] of acc) ringNow.set(cnstr, { w: r.x2 - r.x1, h: r.y2 - r.y1 });
    }

    const curSpans = [];
    const nextInsets = [];
    for (let i = 0; i < chainCnstrs.length; i += 1) {
      const r = measured[i];
      const span = byX ? r.x2 - r.x1 : r.y2 - r.y1;
      curSpans.push(span);
      const g = glassNow.get(chainCnstrs[i]);
      const ring = ringNow.get(chainCnstrs[i]);
      if (g) nextInsets.push(span - (byX ? g.w : g.h));
      else if (ring && (byX ? ring.w : ring.h) > 20) nextInsets.push(span - (byX ? ring.w : ring.h));
      else nextInsets.push(insets ? insets[i] : 0);
    }
    insets = nextInsets;

    const spanLo = byX ? measured[0].x1 : measured[0].y1;
    const spanHi = byX ? measured[measured.length - 1].x2 : measured[measured.length - 1].y2;

    // Желаемые размеры полостей
    let desired;
    if (allSelected) {
      // Выбран весь ряд: делим длину поровну, иначе останется пустое место
      const totalInsets = insets.reduce((a, b) => a + b, 0);
      const targetGlass = (spanHi - spanLo - totalImposts - totalInsets) / chainCnstrs.length;
      if (!(targetGlass > 20)) { restore(); return { ok: false, reason: 'полости получатся слишком узкими' }; }
      desired = insets.map((ins) => targetGlass + ins);
    } else {
      // Есть промежуточные полости: равняем по самому левому (верхнему)
      // выбранному заполнению, остальные делят остаток пропорционально.
      //
      // Опорный размер может не поместиться в ряд — например две створки в
      // колонке, где верхняя уже большая: подгонять под неё нижнюю некуда.
      // Тогда вместо отказа подбираем НАИБОЛЬШИЙ общий размер, который ещё
      // влезает, и равняем на него. Пользователь просит «уравнять» — отказ
      // здесь бесполезен, размер всё равно должен стать одинаковым.
      const restIdx = [];
      let sumInsetsSel = 0;
      for (let i = 0; i < chainCnstrs.length; i += 1) {
        if (selSet.has(chainCnstrs[i])) sumInsetsSel += insets[i];
        else restIdx.push(i);
      }
      const k = chainCnstrs.length - restIdx.length;
      const available = spanHi - spanLo - totalImposts;
      // Промежуточным полостям оставляем не меньше MIN_REST, иначе они выродятся
      const MIN_REST = 60;
      const maxGlass = (available - sumInsetsSel - MIN_REST * restIdx.length) / k;
      const targetGlass = Math.min(refGlass, maxGlass);
      if (!(targetGlass > 20)) {
        restore();
        return { ok: false, reason: 'полости получатся слишком узкими' };
      }
      desired = new Array(chainCnstrs.length).fill(null);
      let usedBySelected = 0;
      for (let i = 0; i < chainCnstrs.length; i += 1) {
        if (selSet.has(chainCnstrs[i])) {
          desired[i] = targetGlass + insets[i];
          usedBySelected += desired[i];
        }
      }
      const remaining = available - usedBySelected;
      if (!(remaining > 0)) {
        restore();
        return { ok: false, reason: 'выбранный размер не помещается в ряд' };
      }
      const curRest = restIdx.reduce((a, i) => a + curSpans[i], 0);
      for (const i of restIdx) {
        const w = curRest > 0 ? (remaining * curSpans[i]) / curRest : remaining / restIdx.length;
        if (!(w > 20)) { restore(); return { ok: false, reason: 'промежуточные полости получатся слишком узкими' }; }
        desired[i] = w;
      }
    }

    // Ставим импосты от начала цепочки: после каждого сдвига размеры полостей
    // пересчитываются, поэтому следующую позицию берём от накопленной суммы.
    let cur = spanLo;
    const placed = [];
    for (let i = 0; i + 1 < chainCnstrs.length; i += 1) {
      const div = dividers[i];
      const newPos = cur + desired[i] + div.half;
      // Номер элемента устойчивее ссылки: при откате внутри перемещения
      // массив координат заменяется копиями, и старый объект стал бы чужим.
      const target = Number.isFinite(div.elm.elm) ? div.elm.elm : div.elm;
      if (!moveImpostInSchema(schema, target, newPos)) {
        restore();
        return { ok: false, reason: 'импост не удалось переместить' };
      }
      placed.push(newPos);
      cur = cur + desired[i] + div.width;
    }
    // Сошлось — размеры полостей больше не меняются
    if (prevPositions && placed.every((p, i) => Math.abs(p - prevPositions[i]) < 0.5)) break;
    prevPositions = placed;
  }
  return { ok: true, count: list.length };
}

/**
 * Виды приставных профилей.
 *
 * Все три крепятся к стороне рамы и идут вдоль неё. Отличаются материалом,
 * высотой и наличием алюминиевой накладки:
 *   добор       — «Доборный профиль NNNмм», высота из наименования;
 *   эркер       — «Эркерный профиль 140 град.» (PRDR0000028), высота 40 мм;
 *   соединитель — «Нащельник "грибок"» (PRDR0000026), высота 10 мм.
 * Накладка есть только у эркера — «Накладка импоста 124», длиной в эркер.
 *
 * elm_type повторяет тип элемента референса: в cat.nom у всех трёх стоит
 * «Соединитель», но в конструкторе их различают по названию, поэтому
 * собственный elm_type нужен для меню, подсказки и спецификации.
 */
export const ATTACH_KINDS = {
  dobor: { elm_type: 'Добор', label: 'Добор', hasOnlay: false },
  erker: { elm_type: 'Эркер', label: 'Эркер', hasOnlay: true },
  connector: { elm_type: 'Соединитель', label: 'Соединитель рам', hasOnlay: false },
};

/** Стороны рамы, к которым можно приставить профиль. */
export const ATTACH_SIDES = ['Низ', 'Верх', 'Лев', 'Прав'];

/**
 * Добавить приставной профиль к стороне рамы.
 *
 * Длина не задаётся: она всегда равна длине элемента, с которым профиль
 * сопрягается, — то есть длине стороны рамы. Поэтому длина не хранится, а
 * считается при построении геометрии от текущих размеров изделия. Так профиль
 * не «отстаёт» от рамы, если изделие потом растянули.
 *
 * @param {Object} schema
 * @param {Object} opts
 * @param {'dobor'|'erker'|'connector'} opts.kind
 * @param {'Низ'|'Верх'|'Лев'|'Прав'} opts.side
 * @param {string} opts.nom — UUID материала (mat_items.id)
 * @param {string} [opts.name] — наименование материала
 * @param {number} opts.height — высота профиля, мм
 * @returns {Object} добавленная запись
 */
export function addAttachment(schema, opts = {}) {
  const kind = opts.kind;
  if (!ATTACH_KINDS[kind]) throw new Error(`неизвестный вид профиля: ${kind}`);
  const side = opts.side;
  if (!ATTACH_SIDES.includes(side)) throw new Error(`неизвестная сторона рамы: ${side}`);
  const height = Number(opts.height);
  if (!(height > 0)) throw new Error('высота профиля должна быть больше нуля');

  schema.attachments = schema.attachments || [];
  schema.nextAttach = schema.nextAttach || 1;
  const id = schema.nextAttach++;
  const rec = {
    id,
    kind,
    side,
    nom: opts.nom || null,
    name: opts.name || ATTACH_KINDS[kind].label,
    height,
  };
  schema.attachments.push(rec);
  return rec;
}

/** Убрать приставной профиль по id. */
export function removeAttachment(schema, id) {
  const arr = schema.attachments || [];
  const i = arr.findIndex((a) => a.id === id);
  if (i < 0) return false;
  arr.splice(i, 1);
  return true;
}

/**
 * Геометрия приставных профилей.
 *
 * Профиль приставляется СНАРУЖИ к стороне рамы: полоса начинается на габарите
 * изделия и уходит наружу на высоту профиля. Внутрь окна она не заходит —
 * добор, эркер и соединитель рам наращивают изделие снаружи, а не занимают
 * место полости. Поэтому координаты полосы выходят за 0…W / 0…H.
 *
 * Углы. Если на смежных сторонах стоят два профиля, они встречаются в углу, и
 * между ними остался бы незакрытый квадрат. Поэтому торцы ГОРИЗОНТАЛЬНОГО
 * профиля дотягиваются до внешней грани вертикального: горизонтальная полоса
 * перекрывает угол, вертикальная остаётся целой. Так же собирают и в
 * производстве — одна деталь ложится поверх другой, а не встык.
 *
 * Длина полосы равна длине стороны рамы (полная ширина или высота изделия),
 * ширина полосы — высоте профиля. Дотяжка торца — это перекрытие стыка, а не
 * дополнительный материал, поэтому в спецификацию идёт длина стороны рамы.
 *
 * Эркер дополнительно получает алюминиевую накладку «Накладка импоста» той же
 * длины — она закрывает его сверху, поэтому прямоугольник накладки совпадает
 * с прямоугольником эркера.
 *
 * @param {Object} schema
 * @returns {{bands:Object[], onlays:Object[]}}
 */
export function buildAttachments(schema) {
  const bands = [];
  const onlays = [];
  const list = Array.isArray(schema.attachments) ? schema.attachments : [];
  if (!list.length) return { bands, onlays };

  const W = schema.width;
  const H = schema.height;
  // Материал накладки для эркера: «Накладка импоста 124». Как и у прочих
  // накладок, UUID не хардкодим — берём из материалов схемы.
  const erkerOnlayNom = schema.defaultMaterials?.onlayErker
    ?? schema.defaultMaterials?.onlayMullion
    ?? null;

  // Высота вертикальных профилей по сторонам — на неё дотягиваются торцы
  // горизонтальных. Берём максимум: если на стороне несколько профилей, торец
  // должен дойти до внешнего из них.
  const vertDepth = { 'Лев': 0, 'Прав': 0 };
  for (const a of list) {
    if (!ATTACH_KINDS[a.kind]) continue;
    const h = Number(a.height);
    if (!(h > 0)) continue;
    if (a.side === 'Лев' || a.side === 'Прав') {
      vertDepth[a.side] = Math.max(vertDepth[a.side], h);
    }
  }
  // Границы горизонтальной полосы: без вертикального профиля — ровно габарит.
  const dL = vertDepth['Лев'];
  const dR = vertDepth['Прав'];
  const bandX1 = dL > 0 ? -dL : 0;
  const bandX2 = dR > 0 ? W + dR : W;

  for (const a of list) {
    const kindInfo = ATTACH_KINDS[a.kind];
    if (!kindInfo) continue;
    const h = Number(a.height);
    if (!(h > 0)) continue;
    const vertical = a.side === 'Лев' || a.side === 'Прав';
    // Полоса снаружи габарита: от кромки изделия наружу на высоту профиля
    let x1, y1, x2, y2;
    if (a.side === 'Низ') {
      // Торцы горизонтального профиля доходят до внешней грани вертикальных
      x1 = bandX1; x2 = bandX2;
      y1 = -h; y2 = 0;
    } else if (a.side === 'Верх') {
      x1 = bandX1; x2 = bandX2;
      y1 = H; y2 = H + h;
    } else if (a.side === 'Лев') {
      x1 = -h; x2 = 0; y1 = 0; y2 = H;
    } else {
      x1 = W; x2 = W + h; y1 = 0; y2 = H;
    }

    const lenMm = vertical ? H : W;
    const band = {
      attachId: a.id,
      kind: a.kind,
      elm_type: kindInfo.elm_type,
      side: a.side,
      orientation: vertical ? 'Вертикальная' : 'Горизонтальная',
      nom: a.nom,
      height: h,
      len: lenMm / 1000,      // метры — как у остальных профилей геометрии
      x1, y1, x2, y2,
      poly: [[x1, y1], [x2, y1], [x2, y2], [x1, y2]],
      elm: stableElm(schema, `Приставной|${a.id}`),
      _key: `attach:${a.id}`,
    };
    bands.push(band);

    if (kindInfo.hasOnlay && erkerOnlayNom) {
      onlays.push({
        attachId: a.id,
        kind: 'erker-onlay',
        elm_type: 'Накладка',
        side: a.side,
        orientation: band.orientation,
        nom: erkerOnlayNom,
        len: lenMm / 1000,
        x1, y1, x2, y2,
        poly: [[x1, y1], [x2, y1], [x2, y2], [x1, y2]],
        elm: stableElm(schema, `Накладка|эркер|${a.id}`),
        _key: `attach-onlay:${a.id}`,
      });
    }
  }
  return { bands, onlays };
}

/**
 * Габарит изделия ВМЕСТЕ с приставными профилями.
 *
 * Приставные профили выходят за габарит рамы наружу, поэтому холсту нужно
 * знать про них заранее: иначе добор уезжал бы за край холста, а масштаб
 * считался бы только по раме. Возвращает прямоугольник в координатах модели;
 * без приставных профилей он совпадает с габаритом изделия.
 *
 * @param {Object} schema
 * @returns {{x1:number,y1:number,x2:number,y2:number}}
 */
export function attachmentsBounds(schema) {
  const W = schema?.width ?? 0;
  const H = schema?.height ?? 0;
  const box = { x1: 0, y1: 0, x2: W, y2: H };
  const list = Array.isArray(schema?.attachments) ? schema.attachments : [];
  for (const a of list) {
    if (!ATTACH_KINDS[a.kind]) continue;
    const h = Number(a.height);
    if (!(h > 0)) continue;
    if (a.side === 'Низ') box.y1 = Math.min(box.y1, -h);
    else if (a.side === 'Верх') box.y2 = Math.max(box.y2, H + h);
    else if (a.side === 'Лев') box.x1 = Math.min(box.x1, -h);
    else if (a.side === 'Прав') box.x2 = Math.max(box.x2, W + h);
  }
  return box;
}

export function buildGeometry(schema) {
  applyImpostEdge(schema);
  // Импост сквозной: он делит все полости по своей оси. Делаем это здесь, а не
  // только в пере, чтобы геометрия была согласованной при любом способе сборки
  // схемы (иначе штапик идёт сквозь импост, а заполнение остаётся целым).
  splitCrossedLeaves(schema);
  // Торцы половин импостов (splitOf) пересчитываем от текущих размеров
  // конструктива: ширины импоста, отступа от края рамы и зазора импост–импост.
  // Без этого части сохраняли торцы от момента создания, и смена любого из
  // этих размеров не отражалась на чертеже до следующего сдвига импоста.
  // Порядок важен: полости уже разрезаны, поэтому часть находит свой сегмент
  // оси по собственной полости.
  recomputeSplitImpostSpans(schema);
  const leaves0 = layoutContours(schema);
  // Полости обрезаются проёмом рамы: ничего не заходит на профиль рамы
  const op = openingOf(schema);
  // Створка лежит в своей полости и отступает от её кромок на ОДИН И ТОТ ЖЕ
  // зазор рама–створка со всех четырёх сторон. Сторона, выходящая к краю
  // изделия, отсчитывается от проёма рамы, а не от 0 — иначе створка уезжала
  // на профиль рамы и её кольцо получалось несимметричным.
  // При отрицательном glazingGap створка находит на раму и импост на |gap|.
  const gapSash = PROFILE_WIDTHS.glazingGap;
  const EPS_EDGE = 1.5;
  const atItemEdge = (side, size) => side <= EPS_EDGE || side >= size - EPS_EDGE;
  let leaves = leaves0.map((l) => {
    if (l.kind === KIND_SASH) {
      const bx1 = atItemEdge(l.x1, schema.width) ? op.x1 : l.x1;
      const by1 = atItemEdge(l.y1, schema.height) ? op.y1 : l.y1;
      const bx2 = atItemEdge(l.x2, schema.width) ? op.x2 : l.x2;
      const by2 = atItemEdge(l.y2, schema.height) ? op.y2 : l.y2;
      return {
        ...l,
        x1: bx1 + gapSash,
        y1: by1 + gapSash,
        x2: bx2 - gapSash,
        y2: by2 - gapSash,
      };
    }
    return {
      ...l,
      x1: Math.max(l.x1, op.x1), y1: Math.max(l.y1, op.y1),
      x2: Math.min(l.x2, op.x2), y2: Math.min(l.y2, op.y2),
    };
  });
  // Листы, которые не поместились (слишком узкие), не рисуем, но отдаём в dropped —
  // чтобы индикатор ошибок показывал, что створка потеряна, а не молча пропадала.
  // ─── Штапик: кольцо по внутреннему периметру ГЛУХОЙ части (углы 45°) ───
  // Только глухие листы (kind 0). На створках штапика нет. Внешний край штапика = внутренний
  // край глухого листа + shtapikInset; ширина = shtapik.
  const shtapik = [];
  // Материал штапика — тот же паттерн, что у накладки импоста (см. buildOnlays:
  // schema.defaultMaterials?.onlayMullion). UUID не хардкодим: если в схеме
  // материала нет, nom остаётся null. Размеров штапика справочник не содержит,
  // поэтому ширина по-прежнему берётся из PROFILE_WIDTHS.shtapik.
  let shtapikNom = schema.defaultMaterials?.shtapik ?? null;
  if (!shtapikNom) {
    const poolNom = Array.isArray(schema.allElements) && schema.allElements.length
      ? schema.allElements : (schema.coordinates || []);
    for (const x of poolNom) {
      if (x.elm_type === 'Штапик' && x.nom) { shtapikNom = x.nom; break; }
    }
  }
  // Ошибки конструктива: сюда попадают полости, где штапик физически не встаёт.
  const warnings = [];
  const t = PROFILE_WIDTHS.shtapik;
  const e = PROFILE_WIDTHS.shtapikInset ?? 0;
  const impHalfW = PROFILE_WIDTHS.impost / 2;
  // Отступ штапика от кромки импоста: сдвигает и кольцо, и полосу на импосте.
  const shImp = PROFILE_WIDTHS.shtapikImpostInset ?? 0;
  // Расстояние от оси импоста до ближней кромки штапика
  const impEdge = impHalfW + shImp;
  // Допуск примыкания к импосту: половина импоста + зазор, но не меньше половины
  // импоста — отрицательный зазор не должен «отрывать» лист от импоста.
  const impTol = impHalfW + Math.max(0, PROFILE_WIDTHS.glazingGap) + 1;

  /**
   * Внешние кромки штапика для листа — то, по чему строится кольцо.
   *
   * На стороне, примыкающей к импосту, кольцо подрезается по его кромке
   * (и эта сторона не выводится — её заменяет полоса на импосте). На
   * остальных сторонах кольцо отступает от края листа на shtapikInset:
   * отрицательное значение заводит штапик в фальц рамы.
   *
   * Общий расчёт нужен и кольцу, и полосам на импосте: полоса идёт по той же
   * кромке, что и сторона кольца, поэтому длины обязаны совпадать. Раньше
   * полоса на импосте брала границы листа без поправки на shtapikInset и
   * выходила короче кольца ровно на два отступа.
   */
  const ringBoundsFor = (leaf) => {
    let X1 = leaf.x1 + e, X2 = leaf.x2 - e, Y1 = leaf.y1 + e, Y2 = leaf.y2 - e;
    let skipLeft = false, skipRight = false, skipBottom = false, skipTop = false;
    for (const im of (schema.coordinates || []).filter((c) => c.elm_type === 'Импост')) {
      const pos = im.dir === 'v' ? im.x1 : im.y1;
      const lo = im.dir === 'v' ? leaf.x1 : leaf.y1;
      const hi = im.dir === 'v' ? leaf.x2 : leaf.y2;
      const centre = (lo + hi) / 2;
      if (!(Math.abs(hi - pos) <= impTol || Math.abs(lo - pos) <= impTol)) continue;
      const leafRight = centre > pos;
      if (im.dir === 'v') {
        if (leafRight) { X1 = Math.max(X1, pos + impEdge); skipLeft = true; }
        else { X2 = Math.min(X2, pos - impEdge); skipRight = true; }
      } else if (leafRight) { Y1 = Math.max(Y1, pos + impEdge); skipBottom = true; }
      else { Y2 = Math.min(Y2, pos - impEdge); skipTop = true; }
    }
    return { X1, X2, Y1, Y2, skipLeft, skipRight, skipBottom, skipTop };
  };

  for (const leaf of leaves) {
    if (leaf.kind === KIND_SASH) continue; // створка — без штапика
    // Импост главный: кольцо подрезается по кромке примыкающего импоста,
    // а сторона к импосту не выводится (её заменяет полоса на импосте).
    const rb = ringBoundsFor(leaf);
    let X1 = rb.X1, X2 = rb.X2, Y1 = rb.Y1, Y2 = rb.Y2;
    const { skipLeft, skipRight, skipBottom, skipTop } = rb;
    const ringOk = X2 - X1 > 2 * t + 10 && Y2 - Y1 > 2 * t + 10;
    if (!ringOk) {
      // Полость сама ещё есть, но штапик в неё не встаёт: внутренний габарит
      // меньше двух ширин профиля плюс технологический зазор. Молча пропускать
      // нельзя — пользователь должен видеть дефект конструктива.
      const leafAlive = (leaf.x2 - leaf.x1) > 5 && (leaf.y2 - leaf.y1) > 5;
      if (leafAlive) {
        const wIn = Math.round(X2 - X1), hIn = Math.round(Y2 - Y1);
        warnings.push({
          code: 'shtapik-no-fit',
          cnstr: leaf.cnstr,
          kind: leaf.kind,
          width: wIn,
          height: hIn,
          shtapik: t,
          need: 2 * t + 10,
          message: `полость ${wIn}×${hIn} мм уже штапика ${t} мм (нужно > ${2 * t + 10} по каждой стороне)`,
        });
      }
    }
    if (ringOk) {
      // Кромки кольца
      // Внутренние кромки кольца
      const innerL0 = X1 + t, innerR0 = X2 - t, innerB0 = Y1 + t, innerT0 = Y2 - t;
      // Горизонтальные полосы не должны заходить на полосы импоста в углу:
      // если сбоку импост, режем горизонталь по его кромке (на половину импоста внутрь).
      // Внешние кромки кольца (по ним идёт стык с полосой импоста) и внутренние.
      // Полоса импоста срезана под 45°: у торца она на кромке импоста, на расстоянии t — уже.
      // Поэтому внешняя кромка кольца доходит ДО кромки импоста, а внутренняя отступает на t —
      // тогда треугольник угла закрывается и шва не остаётся.
      // Внешние кромки кольца (по ним стык с полосой импоста) и внутренние.
      // Внешняя доходит до кромки импоста, внутренняя отступает на ширину штапика —
      // так срез 45° полосы и кромка кольца сходятся, а угол закрывается.
      let hLO = X1, hRO = X2;
      let hLI = innerL0, hRI = innerR0;
      let vBO = Y1, vTO = Y2;
      let vBI = innerB0, vTI = innerT0;

      for (const im of (schema.coordinates || []).filter((c) => c.elm_type === 'Импост')) {
        const isV = Math.abs(im.x1 - im.x2) < 2;
        const pos = isV ? im.x1 : im.y1;
        if (isV) {
          if (Math.abs(pos - leaf.x1) <= impTol) {
            hLO = Math.max(hLO, pos + impEdge);
            hLI = Math.max(hLI, pos + impEdge + t);
          }
          if (Math.abs(pos - leaf.x2) <= impTol) {
            hRO = Math.min(hRO, pos - impEdge);
            hRI = Math.min(hRI, pos - impEdge - t);
          }
        } else {
          if (Math.abs(pos - leaf.y1) <= impTol) {
            vBO = Math.max(vBO, pos + impEdge);
            vBI = Math.max(vBI, pos + impEdge + t);
          }
          if (Math.abs(pos - leaf.y2) <= impTol) {
            vTO = Math.min(vTO, pos - impEdge);
            vTI = Math.min(vTI, pos - impEdge - t);
          }
        }
      }
      hLO = Math.max(hLO, X1); hRO = Math.min(hRO, X2);
      vBO = Math.max(vBO, Y1); vTO = Math.min(vTO, Y2);
      hLI = Math.max(hLI, hLO + 1); hRI = Math.min(hRI, hRO - 1);
      vBI = Math.max(vBI, vBO + 1); vTI = Math.min(vTI, vTO - 1);

      const innerB = Y1 + t, innerT = Y2 - t, innerLx = X1 + t, innerRx = X2 - t;
      const pieces = [
        { pos: 'Низ', poly: [[hLO, Y1], [hRO, Y1], [hRI, innerB], [hLI, innerB]] },
        { pos: 'Верх', poly: [[hRO, Y2], [hLO, Y2], [hLI, innerT], [hRI, innerT]] },
        { pos: 'Лев', poly: [[X1, vTO], [X1, vBO], [innerLx, vBI], [innerLx, vTI]] },
        { pos: 'Прав', poly: [[X2, vBO], [X2, vTO], [innerRx, vTI], [innerRx, vBI]] },
      ];
      for (const pc of pieces) {
        if ((pc.pos === 'Лев' && skipLeft) || (pc.pos === 'Прав' && skipRight)
          || (pc.pos === 'Низ' && skipBottom) || (pc.pos === 'Верх' && skipTop)) continue;
        const xs = pc.poly.map((v) => v[0]), ys = pc.poly.map((v) => v[1]);
        const bx1 = Math.min(...xs), bx2 = Math.max(...xs), by1 = Math.min(...ys), by2 = Math.max(...ys);
        const isHoriz = pc.pos === 'Низ' || pc.pos === 'Верх';
        const band = isHoriz ? [by1, by2] : [bx1, bx2];
        // Длина — протяжённость ВДОЛЬ детали, а не диагональ габарита.
        // Раньше здесь стоял Math.hypot(bx2-bx1, by2-by1): для полосы 594×40
        // это 595 мм вместо 594, и кольцо расходилось с полосой на импосте
        // ровно на эту разницу — при одинаковой фактической длине.
        const lenAlong = isHoriz ? (bx2 - bx1) : (by2 - by1);
        shtapik.push({
          elm_type: 'Штапик', kind: 'shtapik', cnstr: leaf.cnstr, sourceCnstr: leaf.cnstr,
          elm: stableElm(schema, `Штапик|${leaf.cnstr}|${pc.pos}`),
          nom: shtapikNom,
          pos: pc.pos,
          orientation: isHoriz ? 'Горизонтальная' : 'Вертикальная',
          x1: pc.poly[0][0], y1: pc.poly[0][1], x2: pc.poly[2][0], y2: pc.poly[2][1],
          len: lenAlong / 1000,
          alp1: 45, alp2: 45,
          band, poly: pc.poly, view: 'inside',
        });
      }
    }
  }

  // ─── Штапик на импостах: полоса на каждую сторону и КАЖДЫЙ лист ───
  // Полоса строится по листу, а не по всему импосту: на импосте с обеих сторон
  // разные стёкла, и штапик у каждого свой. Длина полосы — от кромки до кромки
  // листа. Торцы подрезаются под 45° на стыках (см. блок ниже).
  {
    const tS = PROFILE_WIDTHS.shtapik;
    const impHalfS = PROFILE_WIDTHS.impost / 2;
    // Полоса на импосте отодвигается от его кромки на тот же зазор, что и кольцо
    const edgeOff = impHalfS + (PROFILE_WIDTHS.shtapikImpostInset ?? 0);
    const tolS = impHalfS + Math.max(0, PROFILE_WIDTHS.glazingGap) + 1;
    for (const im of (schema.coordinates || []).filter((c) => c.elm_type === 'Импост')) {
      const vert = im.dir === 'v';
      const pos = vert ? im.x1 : im.y1;
      // Идентификатор импоста: у координаты он постоянный, а вот позиция и
      // отрезок полосы зависят от габарита. Ключ элемента не должен от них
      // зависеть, иначе после изменения размера полоса получает новый elm и
      // спецификация элемента «обнуляется».
      const imId = im.elm != null ? im.elm : `c${(schema.coordinates || []).indexOf(im)}`;
      const aLo = vert ? Math.min(im.y1, im.y2) : Math.min(im.x1, im.x2);
      const aHi = vert ? Math.max(im.y1, im.y2) : Math.max(im.x1, im.x2);
      if (!(aHi - aLo > tS + 10)) continue;
      for (const side of ['lo', 'hi']) {
        const edge = side === 'lo' ? pos - edgeOff : pos + edgeOff;
        const far = side === 'lo' ? edge - tS : edge + tS;
        for (const leaf of leaves) {
          if (leaf.kind === KIND_SASH) continue;
          const lo = vert ? leaf.x1 : leaf.y1;
          const hi = vert ? leaf.x2 : leaf.y2;
          if (!(pos >= lo - tolS && pos <= hi + tolS)) continue;
          if (side === 'lo' ? lo >= pos : hi <= pos) continue;
          // Границы полосы берём те же, что у кольца этого листа: полоса
          // продолжает сторону кольца по той же кромке, поэтому учитывает и
          // shtapikInset (заход в фальц рамы), и подрезку по встречному импосту.
          // Иначе полоса выходила короче кольца ровно на два отступа.
          const rb = ringBoundsFor(leaf);
          const segLo = Math.max(vert ? rb.Y1 : rb.X1, aLo);
          const segHi = Math.min(vert ? rb.Y2 : rb.X2, aHi);
          if (!(segHi - segLo > tS + 10)) continue;
          const poly = vert
            ? [[edge, segLo], [far, segLo], [far, segHi], [edge, segHi]]
            : [[segLo, edge], [segLo, far], [segHi, far], [segHi, edge]];
          shtapik.push({
            elm_type: 'Штапик', kind: 'shtapik-impost', cnstr: leaf.cnstr, sourceCnstr: leaf.cnstr,
            elm: stableElm(schema, `Штапик|импост|${im.dir}|${imId}|${side}|${leaf.cnstr}`),
            nom: shtapikNom,
            pos: side === 'lo' ? 'ИмпостЛев' : 'ИмпостПрав',
            orientation: vert ? 'Вертикальная' : 'Горизонтальная',
            x1: poly[0][0], y1: poly[0][1], x2: poly[2][0], y2: poly[2][1],
            len: (segHi - segLo) / 1000,
            alp1: 45, alp2: 45,
            band: [Math.min(edge, far), Math.max(edge, far)],
            poly, view: 'inside', onImpost: true, splitOf: im.splitOf ?? null,
          });
        }
      }
    }
  }

  // ─── Стыки штапика: подрезка под 45° по периметру прямоугольника пересечения ───
  // Две перпендикулярные детали одного листа (полоса импоста и кольцо или другая
  // полоса) встречаются в углу. Режем по диагонали прямоугольника, который они
  // образуют: от угла, ближнего к центру стекла, до противоположного. Так на
  // пересечении импостов сходится ровный прямоугольник, а не «лесенка».
  {
    const rectOf = (poly) => {
      const xs = poly.map((p) => p[0]);
      const ys = poly.map((p) => p[1]);
      return { x1: Math.min(...xs), x2: Math.max(...xs), y1: Math.min(...ys), y2: Math.max(...ys) };
    };
    const leafById = new Map(leaves.map((l) => [l.cnstr, l]));
    const strips = shtapik.filter((sh) => sh.onImpost && sh.poly && sh.poly.length === 4);
    for (const sh of strips) {
      const isH = sh.orientation === 'Горизонтальная';
      const longKey = isH ? 0 : 1;
      const crossKey = isH ? 1 : 0;
      const b = rectOf(sh.poly);
      const sLo = longKey === 0 ? b.x1 : b.y1;
      const sHi = longKey === 0 ? b.x2 : b.y2;
      const cLo = crossKey === 0 ? b.x1 : b.y1;
      const cHi = crossKey === 0 ? b.x2 : b.y2;
      const leaf = leafById.get(sh.cnstr);
      const cx = leaf ? (leaf.x1 + leaf.x2) / 2 : (b.x1 + b.x2) / 2;
      const cy = leaf ? (leaf.y1 + leaf.y2) / 2 : (b.y1 + b.y2) / 2;
      const perp = shtapik.filter((p) => p !== sh && p.cnstr === sh.cnstr && p.poly
        && p.poly.length === 4 && p.orientation !== sh.orientation);
      const ends = {};
      for (const end of ['lo', 'hi']) {
        const endL = end === 'lo' ? sLo : sHi;
        let best = null;
        for (const p of perp) {
          const pb = rectOf(p.poly);
          const pLongLo = longKey === 0 ? pb.x1 : pb.y1;   // диапазон P вдоль нашей длинной оси
          const pLongHi = longKey === 0 ? pb.x2 : pb.y2;
          // наш торец лежит в полосе P (или на её кромке) — значит детали стыкуются
          if (!(endL >= pLongLo - 1.5 && endL <= pLongHi + 1.5)) continue;
          const dist = Math.min(Math.abs(pLongLo - endL), Math.abs(pLongHi - endL));
          if (!best || dist < best.dist) best = { dist, pLongLo, pLongHi };
        }
        if (!best) { ends[end] = { flat: true, long: endL }; continue; }
        // Прямоугольник стыка: наша поперечная полоса × полоса встречной детали
        const rLo = best.pLongLo, rHi = best.pLongHi;
        if (rHi - rLo < 1 || cHi - cLo < 1) { ends[end] = { flat: true, long: endL }; continue; }
        const corners = [[cLo, rLo], [cLo, rHi], [cHi, rLo], [cHi, rHi]].map(([c, l]) => {
          const x = crossKey === 0 ? c : l;
          const y = crossKey === 0 ? l : c;
          return { c, l, d: (x - cx) ** 2 + (y - cy) ** 2 };
        }).sort((a1, a2) => a1.d - a2.d);
        const inner = corners[0];
        const outer = corners[3];
        const innerAtLo = Math.abs(inner.c - cLo) < 1e-6;
        ends[end] = {
          flat: false,
          longAtCLo: innerAtLo ? inner.l : outer.l,
          longAtCHi: innerAtLo ? outer.l : inner.l,
        };
      }
      const at = (c, which) => {
        const e = which === 'lo' ? ends.lo : ends.hi;
        if (e.flat) return e.long;
        return Math.abs(c - cLo) < 1e-6 ? e.longAtCLo : e.longAtCHi;
      };
      const mk = (c, l) => { const pt = [0, 0]; pt[crossKey] = c; pt[longKey] = l; return pt; };
      const poly = [
        mk(cLo, at(cLo, 'lo')),
        mk(cHi, at(cHi, 'lo')),
        mk(cHi, at(cHi, 'hi')),
        mk(cLo, at(cLo, 'hi')),
      ];
      sh.poly = poly;
      sh.x1 = poly[0][0]; sh.y1 = poly[0][1];
      sh.x2 = poly[2][0]; sh.y2 = poly[2][1];
      sh.band = [Math.min(cLo, cHi), Math.max(cLo, cHi)];
    }
  }

  const dropped = leaves.filter((l) => l.x2 - l.x1 <= 5 || l.y2 - l.y1 <= 5)
    .map((l) => ({ cnstr: l.cnstr, kind: l.kind, reason: 'слишком узкий лист' }));
  leaves = leaves.filter((l) => l.x2 - l.x1 > 5 && l.y2 - l.y1 > 5);
  const profiles = [];
  const glasses = [];
  const imposts = [];
  // Ручки створок. Позиция и сторона считаются здесь, а сам рисунок ручки
  // (SVG-путь из базы визуализации) подставляет рендерер: движок не знает
  // про справочники оформления.
  const handles = [];

  // ─── Рама: как в референсе — 4 профиля по внешнему периметру изделия ───
  // Рама одна на всё изделие, а не вокруг каждой полости. Если в шаблоне
  // уже есть координаты рамы (элементы «Рама»), берём их как есть.
  const W = schema.width;
  const H = schema.height;
  const frameFromTemplate = (schema.allElements || []).filter((e) => e.elm_type === 'Рама');
  if (frameFromTemplate.length) {
    const frameWidths = sideWidths('frame');
    const frameCut = sideCutLengths(W, H, frameWidths,
      CORNER_STATE.cornerJointFrame, CORNER_STATE.cornerCutFrame);
    const sideOf = { Лев: 'left', Верх: 'top', Прав: 'right', Низ: 'bottom' };
    for (const e of frameFromTemplate) {
      // Соединение углов — правило конструктива, а не свойство схемы, поэтому
      // длину пересчитываем и для готовых элементов рамы: иначе настройка
      // действовала бы только на кольца, собранные заново. Своя ширина стороны
      // меняет длину коротких встречных деталей — считаем по ней же.
      const vertical = String(e.orientation ?? '') === 'Вертикальная'
        || Math.abs((e.y2 ?? 0) - (e.y1 ?? 0)) > Math.abs((e.x2 ?? 0) - (e.x1 ?? 0));
      const len = (vertical ? frameCut.vertical : frameCut.horizontal) / 1000;
      profiles.push({
        ...e, elm_type: 'Рама', len,
        width: frameWidths[sideOf[e.pos]] ?? frameWidths.left,
      });
    }
  } else {
    const root = rootContour(schema);
    // Наружное кольцо — это всегда рама изделия, даже если корневой контур
    // помечен как створка. Тип задаём явно: иначе кольцо получало тип
    // «Створка», элемента «Рама» в модели не оставалось, и подсказка на
    // раме показывала длину 0. Заодно расходились номера элементов: рама и
    // створка переставали быть одной и той же деталью.
    profiles.push(...profileRing(schema, root, { x1: 0, y1: 0, x2: W, y2: H }, { type: 'Рама' }));
  }

  // ─── Полости: импосты делят изделие, стекло — внутри каждой полости ───
  for (const leaf of leaves) {
    const contour = schema.constructions.find((c) => c.cnstr === leaf.cnstr);
    if (!contour) continue;
    const rect = { x1: leaf.x1, y1: leaf.y1, x2: leaf.x2, y2: leaf.y2 };

    // Сторона створки без профиля (ширина 0). Профиля там нет, поэтому
    // габарит створки по этой стороне задаёт заполнение: край створки
    // подтягивается к краю стекла. Иначе на месте снятого профиля оставалась
    // бы пустая полоса, а размер створки — прежним. Лист обновляем: по нему
    // считаются размеры створки в спецификации и подбор фурнитуры.
    let sashRect = rect;
    if (contour.kind === KIND_SASH) {
      const sw = sideWidths('sash');
      const probe = glazingRect(contour, rect, impostSidesOf(schema, leaf));
      if (probe.w > 10 && probe.h > 10) {
        sashRect = { ...rect };
        if (!(Number(sw.left) > 0)) sashRect.x1 = Math.max(sashRect.x1, probe.x1);
        if (!(Number(sw.right) > 0)) sashRect.x2 = Math.min(sashRect.x2, probe.x2);
        if (!(Number(sw.bottom) > 0)) sashRect.y1 = Math.max(sashRect.y1, probe.y1);
        if (!(Number(sw.top) > 0)) sashRect.y2 = Math.min(sashRect.y2, probe.y2);
        Object.assign(leaf, sashRect);
      }
    }

    // Створка рисует свой периметр (профили створки), глухая — стекло
    if (contour.kind === KIND_SASH) {
      profiles.push(...profileRing(schema, contour, sashRect));

      // Ручка створки: выбирается из базы визуализации, рисуется по месту.
      // fix_ruch = -1 означает «ручки нет» — уважаем это, иначе ручка
      // появилась бы там, где её сознательно убрали.
      const handleRef = effectiveHandle(schema, contour.cnstr);
      if (handleRef && effectiveFixRuch(schema, contour.cnstr) !== -1) {
        const spot = handleSpot(leaf, effectiveDirection(schema, contour.cnstr),
          effectiveRuch(schema, contour.cnstr));
        handles.push({
          cnstr: leaf.cnstr,
          ref: handleRef,
          elm: stableElm(schema, `Ручка|${leaf.cnstr}`),
          direction: effectiveDirection(schema, contour.cnstr) || '',
          side: spot.side,
          mirror: spot.mirror,
          x: spot.x,
          y: spot.y,
          // Внутренняя кромка профиля — туда приходит вершина треугольника
          // открывания. Храним здесь, чтобы треугольник на виде снаружи
          // зеркалился вместе с ручкой, а не считался заново от направления.
          apexX: spot.apexX,
        });
      }
    }

    // Заполнение: отступ от профиля рамы или створки. На сторонах, примыкающих
    // к импосту, добавляется настраиваемый impostGlassInset.
    const g = glazingRect(contour, sashRect, impostSidesOf(schema, leaf));
    if (contour.kind === KIND_SASH) {
      // На сторонах без профиля стекло доходит до края створки: отступать
      // не от чего, а размер створки по этой стороне равен размеру стекла.
      const sw = sideWidths('sash');
      if (!(Number(sw.left) > 0)) g.x1 = sashRect.x1;
      if (!(Number(sw.right) > 0)) g.x2 = sashRect.x2;
      if (!(Number(sw.bottom) > 0)) g.y1 = sashRect.y1;
      if (!(Number(sw.top) > 0)) g.y2 = sashRect.y2;
      g.w = Math.max(0, g.x2 - g.x1);
      g.h = Math.max(0, g.y2 - g.y1);
    }
    if (g.w > 10 && g.h > 10) {
      const munCfg = contour.muntins;
      glasses.push({
        ...g,
        // Номер элемента в эскизе — тот же, что у профилей: по нему
        // подсказка на холсте и спецификация называют деталь.
        elm: stableElm(schema, `Стекло|${contour.cnstr}`),
        kind: contour.kind,
        // Ключ раскладки — по полости и номеру линии: по нему прячут и
        // удаляют отдельную линию, не трогая остальные.
        muntins: (munCfg ? buildMuntins(g, munCfg) : [])
          .map((m, mi) => ({ ...m, _key: `muntin:${contour.cnstr}:${mi}` })),
      });
    }
  }

  // Импосты — из coordinates. Разбиение на пересечениях делается заранее
  // (applyCrossings), при построении геометрии повторно не режем.
  for (const elm of schema.coordinates) {
    if (elm.elm_type !== 'Импост') continue;
    // Копия, а не сама координата схемы: геометрия помечает удалённые
    // элементы флагом `_removed`, и на общем объекте этот флаг записался бы
    // в схему — деталь осталась бы «удалённой» даже после возврата.
    const imp = { ...elm };
    // Длина всегда по фактическим торцам детали. Торцы выставляют
    // applyImpostEdge (целые импосты) и recomputeSplitImpostSpans (половины),
    // но поле len могло остаться от прежнего состояния схемы — например,
    // когда пользователь поменял отступ импоста от края рамы.
    const span = imp.dir === 'v' ? Math.abs(imp.y2 - imp.y1) : Math.abs(imp.x2 - imp.x1);
    if (Number.isFinite(span) && span > 0) imp.len = span / 1000;
    imposts.push(imp);
  }

  const props = schema.builderProps || DEFAULT_BUILDER_PROPS;
  const sashBoxes = leaves.filter((l) => l.kind === KIND_SASH).map((l) => ({ cnstr: l.cnstr, x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2 }));
  // Накладки снаружи — отдельная галка конструктива. Выключена: слоя накладок
  // нет ни на эскизе, ни в подсказках, ни в спецификации (их материалы —
  // профиль накладки, клипсы, уголки, уплотнители — не считаются).
  const onlaysOutside = sizeOptions().addOnlaysOutside !== false;
  const onlays = buildOnlays(schema, { enabled: onlaysOutside, sashBoxes });

  // Приставные профили (добор, эркер, соединитель рам) — отдельный слой.
  // Живут не в контурах: они крепятся к стороне рамы и не делят полости.
  // Накладка эркера идёт в общий список накладок, чтобы рисоваться и
  // подсказываться как обычная накладка. При выключенных накладках снаружи
  // её тоже нет — иначе накладка эркера осталась бы в спецификации одна.
  const attach = buildAttachments(schema);
  const attachments = attach.bands;
  if (onlaysOutside) for (const o of attach.onlays) onlays.push(o);

  const connections = props.cnns
    ? buildConnections(schema, { profiles: [...profiles, ...onlays.map((o) => ({ ...o, region: 2 }))] }, { rules: schema.cnnRules || [] })
    : [];

  // ─── Стабильные ключи элементов ───
  // Нужны, чтобы прятать элементы чертежа: ключ переживает перерисовку,
  // смену вида и повторный buildGeometry. Префикс задаёт вид элемента.
  for (const g of glasses) g._key = `glass:${g.cnstr}`;
  for (const sh of shtapik) {
    sh._key = sh.elm != null
      ? `shtapik:${sh.elm}`
      : `shtapik:${sh.cnstr}:${sh.pos}:${Math.round(sh.x1)}:${Math.round(sh.y1)}`;
  }
  for (const im of imposts) im._key = `impost:${im.elm}`;
  for (const o of onlays) o._key = o._key || `onlay:${o.elm}`;
  for (const at of attachments) at._key = at._key || `attach:${at.attachId}`;
  for (const h of handles) h._key = `handle:${h.cnstr}`;
  for (const p of profiles) {
    p._key = p.elm != null ? `profile:${p.elm}` : `profile:${p.elm_type}:${p.pos}`;
  }
  for (const c of connections) {
    c._key = c.elm1 != null && c.elm2 != null
      ? `cnn:${c.elm1}-${c.elm2}`
      : `cnn:${Math.round(c.x ?? 0)}:${Math.round(c.y ?? 0)}`;
  }

  // ─── Отсутствующие элементы: удалённые и нулевой ширины ───
  // Детали нет, если её убрали командой «Удалить …» (ключ в `schema.removed`)
  // или если её ширина в конструктиве равна нулю: ноль означает «этого
  // профиля нет». Отсутствующая деталь не рисуется, не находится хит-тестом
  // и не попадает в спецификацию вместе со своими материалами. Полости при
  // этом не перестраиваются: у импоста нулевой ширины остаётся деление ряда
  // (так устроено «Безрамное остекление»), у рамы — проём по габариту.
  const removed = removedSet(schema);
  const SIDE_OF_POS = { Лев: 'left', Верх: 'top', Прав: 'right', Низ: 'bottom' };
  const frameWidths = sideWidths('frame');
  const sashWidths = sideWidths('sash');
  for (const p of profiles) {
    if (p.elm_type === 'Рама') {
      if (!(Number(frameWidths[SIDE_OF_POS[p.pos]]) > 0)) p._removed = true;
    } else if (p.elm_type === 'Створка') {
      if (!(Number(sashWidths[SIDE_OF_POS[p.pos]]) > 0)) p._removed = true;
    }
  }
  if (!(Number(PROFILE_WIDTHS.impost) > 0)) {
    for (const im of imposts) im._removed = true;
  }
  if (!(Number(PROFILE_WIDTHS.shtapik) > 0)) {
    for (const sh of shtapik) sh._removed = true;
  }

  if (removed.size) {
    for (const g of glasses) {
      for (const m of g.muntins || []) {
        if (m._key && removed.has(m._key)) m._removed = true;
      }
    }
    const allMarked = [...profiles, ...glasses, ...imposts, ...onlays,
      ...attachments, ...shtapik, ...handles, ...connections];
    for (const e of allMarked) {
      if (e && e._key && removed.has(e._key)) e._removed = true;
    }
  }

  // Сопутствующие элементы отсутствующих деталей: накладка снятого импоста и
  // соединения с отсутствующими профилями. Иначе в разрыве осталась бы полоса
  // накладки (а в спецификации — её материал), и на чертеже висели бы метки
  // стыков у деталей, которых нет.
  const removedImposts = imposts.filter((im) => im._removed);
  const removedElms = new Set();
  for (const key of removed) {
    const m = /^(?:impost|profile):(\d+)$/.exec(key);
    if (m) removedElms.add(Number(m[1]));
  }
  for (const p of profiles) if (p._removed && p.elm != null) removedElms.add(p.elm);
  for (const im of imposts) if (im._removed && im.elm != null) removedElms.add(im.elm);
  // Накладки отсутствующих профилей: полоса алюминия принадлежит своему
  // профилю, поэтому рама без рамного профиля или створка без профиля створки
  // не оставляют висеть накладку и её материал в спецификации.
  const hiddenOnlaySides = (type) => {
    const sides = new Set();
    for (const p of profiles) {
      if (p._removed && p.elm_type === type && p.pos) sides.add(p.pos);
    }
    return sides;
  };
  const frameOnlayGone = hiddenOnlaySides('Рама');
  const sashOnlayGone = hiddenOnlaySides('Створка');
  for (const o of onlays) {
    if (o._removed) continue;
    if (o.kind === 'frame' && frameOnlayGone.has(o.pos)) o._removed = true;
    else if (o.kind === 'sash' && sashOnlayGone.has(o.pos)) o._removed = true;
  }
  if (removedImposts.length) {
    for (const o of onlays) {
      if (o._removed || o.kind !== 'impost') continue;
      const vert = Math.abs(o.x1 - o.x2) < 1;
      const oLo = vert ? Math.min(o.y1, o.y2) : Math.min(o.x1, o.x2);
      const oHi = vert ? Math.max(o.y1, o.y2) : Math.max(o.x1, o.x2);
      for (const im of removedImposts) {
        const imVert = Math.abs(im.x1 - im.x2) < 1;
        if (imVert !== vert) continue;
        const oAxis = vert ? o.x1 : o.y1;
        const imAxis = imVert ? im.x1 : im.y1;
        if (Math.abs(oAxis - imAxis) > 2) continue;
        const iLo = vert ? Math.min(im.y1, im.y2) : Math.min(im.x1, im.x2);
        const iHi = vert ? Math.max(im.y1, im.y2) : Math.max(im.x1, im.x2);
        if (Math.min(oHi, iHi) - Math.max(oLo, iLo) > 5) { o._removed = true; break; }
      }
    }
  }
  if (removedElms.size) {
    for (const c of connections) {
      if (c._removed) continue;
      if ((c.elm1 != null && removedElms.has(c.elm1))
        || (c.elm2 != null && removedElms.has(c.elm2))) {
        c._removed = true;
      }
    }
  }

  // Каждому элементу — устойчивый смысловой ключ, по которому он записан в
  // elmIndex. Числовой elm — временный: при правке геометрии он может
  // смениться, и спецификация элемента, привязанная к номеру, теряется или
  // достаётся другому элементу. Ключ вида «Рама|1|Лев» переживает изменение
  // размера, а ключ на спецификацию — нет.
  const keyById = new Map();
  for (const [k, v] of Object.entries(schema.elmIndex || {})) keyById.set(String(v), k);
  const all = [...profiles, ...glasses, ...imposts, ...onlays, ...attachments, ...shtapik, ...handles];
  for (const e of all) {
    if (e && e.elm != null) e.specKey = keyById.get(String(e.elm)) ?? null;
  }

  return { contours: leaves, profiles, glasses, imposts, onlays, attachments, connections, dropped, shtapik, handles, warnings };
}

/**
 * Реальный проём каждого контура: внутренний прямоугольник створки.
 *
 * Проём — это габарит контура минус профиль с КАЖДОЙ стороны. Отступ с одной
 * стороны складывается из профиля рамы и зазора (`frame + glazingGap`), и
 * вычитать его нужно дважды: слева и справа, снизу и сверху.
 *
 * Раньше размер створки считали формулой `x − 36` (по 18 мм на сторону) — она
 * верна для эталонной системы профилей, но не для нашей: при профиле рамы
 * 66 мм и зазоре −25 мм отступ выходит 41 мм на сторону. Створка 1400 мм
 * считалась как 1364 вместо 1318, то есть ошибка ровно на один отступ.
 *
 * Геометрия знает все настройки конструктива, поэтому берём размер оттуда.
 * Контур может быть разрезан импостами на несколько полостей — тогда
 * возвращаем их общий габарит: фурнитура ставится на створку целиком.
 *
 * @param {Object} schema
 * @param {Object} [geo] — готовый результат buildGeometry (чтобы не строить дважды)
 * @returns {Map<number, {w:number, h:number}>} проём по номеру контура
 */
export function contourOpenings(schema, geo = null) {
  const out = new Map();
  if (!schema || !Array.isArray(schema.constructions) || !schema.constructions.length) return out;
  // Геометрия неполной схемы может не построиться (нет корневого контура).
  // Тогда проёмов нет, и вызывающий код возьмёт запасную формулу.
  let g = geo;
  if (!g) {
    try { g = buildGeometry(schema); } catch { return out; }
  }
  for (const leaf of g.contours || []) {
    if (!(leaf.x2 > leaf.x1) || !(leaf.y2 > leaf.y1)) continue;
    const w = leaf.x2 - leaf.x1;
    const h = leaf.y2 - leaf.y1;
    const prev = out.get(leaf.cnstr);
    if (!prev) out.set(leaf.cnstr, { w, h });
    else { prev.w = Math.max(prev.w, w); prev.h = Math.max(prev.h, h); }
  }
  return out;
}

// ─── Видимость элементов чертежа ─────────────────────────────────────

/**
 * Скрыть элемент чертежа по его ключу.
 * Список хранится в схеме, поэтому переживает перерисовку и сохранение.
 *
 * @returns {boolean} true, если элемент скрыт
 */
export function hideElement(schema, key) {
  if (!schema || !key) return false;
  if (!Array.isArray(schema.hidden)) schema.hidden = [];
  if (schema.hidden.includes(key)) return false;
  schema.hidden.push(key);
  return true;
}

/** Показать все скрытые элементы. @returns {number} сколько было скрыто */
export function showAllElements(schema) {
  if (!schema || !Array.isArray(schema.hidden)) return 0;
  const n = schema.hidden.length;
  schema.hidden = [];
  return n;
}

/** Скрыт ли элемент. */
export function isElementHidden(schema, key) {
  return !!(schema && Array.isArray(schema.hidden) && schema.hidden.includes(key));
}

/**
 * Множество удалённых элементов — для быстрой проверки при сборке геометрии.
 *
 * Ключи те же, что у скрытых: «profile:12», «glass:4», «shtapik:7»,
 * «onlay:15», «muntin:4:0», «attach:2», «handle:4». Хранятся в схеме, поэтому
 * удаление переживает сохранение и перезагрузку окна.
 *
 * @param {Object} schema
 * @returns {Set<string>}
 */
export function removedSet(schema) {
  return new Set((schema && Array.isArray(schema.removed)) ? schema.removed : []);
}

/**
 * Удалить элементы с чертежа.
 *
 * Удаление — не скрытие: buildGeometry помечает такие элементы `_removed`,
 * рендерер их не рисует, а серверный расчёт пропускает их при сборке
 * спецификации. Поэтому материалы удалённой детали пропадают и из
 * спецификации изделия.
 *
 * @param {Object} schema
 * @param {string|string[]} keys
 * @returns {string[]} какие ключи добавлены
 */
export function removeElements(schema, keys) {
  if (!schema) return [];
  if (!Array.isArray(schema.removed)) schema.removed = [];
  const list = (Array.isArray(keys) ? keys : [keys])
    .map((k) => (k == null ? '' : String(k)))
    .filter(Boolean);
  const added = [];
  for (const key of list) {
    if (!schema.removed.includes(key)) {
      schema.removed.push(key);
      added.push(key);
    }
    // Удалённый элемент не должен остаться в списке скрытых: иначе при
    // восстановлении он бы вернулся невидимым.
    if (Array.isArray(schema.hidden)) {
      schema.hidden = schema.hidden.filter((h) => h !== key);
    }
  }
  // Пустой массив скрытых не храним — как и раньше.
  if (Array.isArray(schema.hidden) && !schema.hidden.length) delete schema.hidden;
  return added;
}

/**
 * Вернуть удалённые элементы на чертёж.
 *
 * @param {Object} schema
 * @param {string[]|null} [keys] — какие вернуть; без списка — все
 * @returns {number} сколько восстановлено
 */
export function restoreRemovedElements(schema, keys = null) {
  if (!schema || !Array.isArray(schema.removed)) return 0;
  const before = schema.removed.length;
  if (keys == null) {
    schema.removed = [];
  } else {
    const back = new Set((Array.isArray(keys) ? keys : [keys]).map((k) => String(k)));
    schema.removed = schema.removed.filter((k) => !back.has(k));
  }
  const restored = before - schema.removed.length;
  if (!schema.removed.length) delete schema.removed;
  return restored;
}

/** Множество скрытых ключей — для быстрой проверки при отрисовке. */
export function hiddenSet(schema) {
  return new Set((schema && Array.isArray(schema.hidden)) ? schema.hidden : []);
}

// ─── Пересчёт при изменении габарита ─────────────────────────────────

/**
 * Изменить габарит изделия с пропорциональным пересчётом контуров.
 *
 * Референс делает это итеративно через DimensionLine/redraw.
 * Здесь — прямая пропорциональная коррекция: все контуры, кроме корневого,
 * масштабируются по осям, позиции импостов — пропорционально.
 *
 * @param {Object} schema
 * @param {number} width — новый габарит, мм
 * @param {number} height
 */
export function resizeSchema(schema, width, height) {
  const root = rootContour(schema);
  if (!root) return schema;

  const kx = width / (root.x || width);
  const ky = height / (root.y || height);

  for (const c of schema.constructions) {
    if (c.parent === 0) {
      c.x = width;
      c.y = height;
      continue;
    }
    // Части контура масштабируются по своей оси
    if (Math.abs(kx - 1) > 1e-9) c.x = c.x * kx;
    if (Math.abs(ky - 1) > 1e-9) c.y = c.y * ky;
  }

  // Позиции импостов — пропорционально оси
  for (const elm of schema.coordinates) {
    if (elm.elm_type !== 'Импост') continue;
    elm.pos = elm.pos * (elm.dir === 'v' ? kx : ky);
    // Торцы не задаём здесь: они пересчитываются от полостей в buildGeometry
    // (applyImpostEdge), иначе импост отрывается от рамы при изменении размера.
    delete elm.base;
    if (elm.dir === 'v') {
      elm.x1 = elm.x2 = elm.pos;
      elm.len = height / 1000;
    } else {
      elm.y1 = elm.y2 = elm.pos;
      elm.len = width / 1000;
    }
  }

  schema.width = width;
  schema.height = height;

  // Размеры полостей пересчитываем от позиций импостов, а не оставляем
  // масштабированными.
  //
  // Масштабирование выше растягивает и полость, и импост в одну и ту же
  // пропорцию, поэтому расстояние между ними тоже растёт: у окна 1640 мм
  // зазор полость→импост 59 мм, а после растяжки до 2000 мм он становился
  // 77 мм — на чертеже появлялся белый разрыв между створкой и импостом.
  // Зазор задан конструктивом (половина ширины импоста) и меняться от
  // габарита не должен, поэтому полости берём из абсолютных координат осей.
  rebuildContourSizes(schema);
  // Торцы половин разрезанных импостов — от новой геометрии. Иначе они
  // остаются от прежней ширины/высоты, и следующее разбиение полостей
  // (buildGeometry) или удаление импоста считает их по старым координатам:
  // половина «заезжает» на соседнюю полость, та ошибочно делится, и на
  // чертеже остаётся разрыв заполнения. Новые торцы нужны и удалению: оно
  // ищет полость по фактическому отрезку части импоста.
  recomputeSplitImpostSpans(schema);
  return schema;
}

// ─── Импорт характеристики как схемы ─────────────────────────────────

/**
 * Восстановить схему построителя из объекта cat.characteristics.
 *
 * Использует готовое дерево constructions (cnstr/parent/kind), а позиции
 * импостов восстанавливает из coordinates (elm_type === 'Импост').
 *
 * @param {Object} char — характеристика с constructions и coordinates
 * @returns {Object} schema
 */
export function characteristicToSchema(char) {
  const width = Number(char.x) || 0;
  const height = Number(char.y) || 0;
  if (!(width > 0 && height > 0)) {
    throw new Error('у характеристики нет габаритов x/y');
  }

  // constructions/coordinates могут прийти строкой JSON
  const parseJson = (v) => {
    if (!v) return null;
    if (typeof v === 'string') {
      try { return JSON.parse(v); } catch { return null; }
    }
    return v;
  };

  const srcConstructions = parseJson(char.constructions);
  const srcCoordinates = parseJson(char.coordinates);

  const src = Array.isArray(srcConstructions) ? srcConstructions : [];
  if (!src.length) {
    throw new Error('у характеристики нет constructions');
  }

  // Нормализуем контуры (поля референса: furn, direction, h_ruch, dop…)
  const constructions = src.map((c) => normalizeContour({
    cnstr: Number(c.cnstr),
    parent: Number(c.parent) || 0,
    kind: Number(c.kind) === KIND_SASH ? KIND_SASH : KIND_FRAME,
    x: Number(c.x) || 0,
    y: Number(c.y) || 0,
    z: Number(c.z) || 0,
    w: Number(c.w) || 0,
    h: Number(c.h) || 0,
    furn: c.furn || null,
    direction: c.direction || '',
    h_ruch: Number(c.h_ruch) || 0,
    fix_ruch: c.fix_ruch !== undefined ? Number(c.fix_ruch) : 0,
    is_rectangular: c.is_rectangular !== false,
    flipped: Number(c.flipped) || 0,
    dop: c.dop || null,
    muntins: c.muntins || null,
  }));

  // Импосты и прочие элементы из coordinates
  const coordinates = [];
  const allElements = [];
  let maxElm = 0;
  const coords = Array.isArray(srcCoordinates) ? srcCoordinates : [];
  for (const elm of coords) {
    const e = Number(elm.elm) || 0;
    if (e > maxElm) maxElm = e;
    const isV = Math.abs((elm.x2 ?? 0) - (elm.x1 ?? 0)) < 1;
    const norm = {
      cnstr: Number(elm.cnstr),
      elm: e,
      elm_type: elm.elm_type || '',
      dir: isV ? 'v' : 'h',
      pos: elm.pos ?? '',
      x1: Number(elm.x1) || 0,
      y1: Number(elm.y1) || 0,
      x2: Number(elm.x2) || 0,
      y2: Number(elm.y2) || 0,
      len: Number(elm.len) || 0,
      inset: elm.inset || null,
      nom: elm.nom || null,
      clr: elm.clr || null,
      alp1: Number(elm.alp1) || 0,
      alp2: Number(elm.alp2) || 0,
      orientation: elm.orientation || '',
      path_data: elm.path_data || '',
    };
    allElements.push(norm);
    if (elm.elm_type === 'Импост') {
      coordinates.push(norm);
    }
  }

  // Согласование размеров детей с осями импостов.
  // В характеристике размеры полостей могут быть округлены и не совпадать с осью
  // импоста (например 621.5 при оси 650). Ось импоста — источник истины: правим
  // размеры соседних полостей так, чтобы полости + полосы импостов дали габарит.
  {
    const iw = PROFILE_WIDTHS.impost;
    const byParent = new Map();
    for (const c of constructions) {
      if (c.parent === 0) continue;
      if (!byParent.has(c.parent)) byParent.set(c.parent, []);
      byParent.get(c.parent).push(c);
    }
    for (const [parentCnstr, kids0] of byParent) {
      const parent = constructions.find((c) => c.cnstr === parentCnstr);
      if (!parent) continue;
      const kids = [...kids0].sort((a, c) => a.cnstr - c.cnstr);
      const vImps = coordinates.filter((e) => e.elm_type === 'Импост' && e.cnstr === parentCnstr && e.dir === 'v')
        .map((e) => e.x1).sort((a, c) => a - c);
      const hImps = coordinates.filter((e) => e.elm_type === 'Импост' && e.cnstr === parentCnstr && e.dir === 'h')
        .map((e) => e.y1).sort((a, c) => a - c);
      if (vImps.length === kids.length - 1 && vImps.length) {
        let cur = 0;
        kids.forEach((k, i) => {
          const next = i < vImps.length ? vImps[i] - iw / 2 : parent.x;
          const start = i === 0 ? 0 : vImps[i - 1] + iw / 2;
          k.x = Math.max(1, next - start);
        });
      } else if (hImps.length === kids.length - 1 && hImps.length) {
        kids.forEach((k, i) => {
          const next = i < hImps.length ? hImps[i] - iw / 2 : parent.y;
          const start = i === 0 ? 0 : hImps[i - 1] + iw / 2;
          k.y = Math.max(1, next - start);
        });
      }
    }
  }

  const maxCnstr = constructions.reduce((m, c) => Math.max(m, c.cnstr), 0);

  // builder_props
  let props = { ...DEFAULT_BUILDER_PROPS };
  if (char.builder_props) {
    try {
      const p = typeof char.builder_props === 'string'
        ? JSON.parse(char.builder_props)
        : char.builder_props;
      props = { ...props, ...p };
    } catch { /* оставляем дефолты */ }
  }

  // Параметры контуров (фурнитура, направление открывания и пр.)
  const params = Array.isArray(parseJson(char.params)) ? parseJson(char.params) : [];

  return {
    width,
    height,
    constructions,
    coordinates,
    allElements,
    params,
    inserts: parseJson(char.inserts) || [],
    nextCnstr: maxCnstr + 1,
    nextElm: maxElm + 1,
    builderProps: props,
  };
}

// ─── Сериализация в формат characteristics ───────────────────────────

/**
 * Экспортировать схему в объект, совместимый с cat.characteristics.
 */
export function schemaToCharacteristic(schema, meta = {}) {
  const geo = buildGeometry(schema);
  return {
    name: meta.name || `${schema.width}×${schema.height}`,
    x: schema.width,
    y: schema.height,
    s: Number(((schema.width * schema.height) / 1e6).toFixed(3)),
    sys: meta.sys || null,
    clr: meta.clr || null,
    constructions: schema.constructions.map((c) => ({
      cnstr: c.cnstr, parent: c.parent, kind: c.kind, x: c.x, y: c.y,
    })),
    coordinates: geo.profiles.map((p) => ({
      cnstr: p.cnstr, elm: p.elm, elm_type: p.elm_type,
      x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2,
      len: p.len, pos: p.pos, orientation: p.orientation,
    })),
    glasses: geo.glasses.map((g, i) => ({
      elm: i + 1, width: Math.round(g.w), height: Math.round(g.h),
      s: Number(((g.w * g.h) / 1e6).toFixed(5)),
    })),
  };
}


/**
 * Геометрия изделия, повёрнутая на 180° вокруг вертикальной оси (вид «снаружи»).
 * Отражает X всех элементов относительно центра W/2 и нормализует x1 ≤ x2,
 * чтобы прямоугольники рисовались корректно. Исходная схема не меняется.
 */
export function mirrorGeo(geo, W) {
  const mx = (x) => W - x;
  // Нормализация: x1 ≤ x2 и y1 ≤ y2 независимо от направления обхода контура.
  const mr = (o) => {
    if (!('x1' in o && 'x2' in o)) return o;
    const a = mx(o.x1), c = mx(o.x2);
    const out = { ...o, x1: Math.min(a, c), x2: Math.max(a, c) };
    if (o.band && Math.abs(o.x2 - o.x1) < 1) out.band = [mx(o.band[1]), mx(o.band[0])];
    if (o.poly) out.poly = o.poly.map(([px, py]) => [mx(px), py]);
    if ('y1' in o && 'y2' in o) {
      out.y1 = Math.min(o.y1, o.y2);
      out.y2 = Math.max(o.y1, o.y2);
    }
    return out;
  };
  return {
    ...geo,
    contours: geo.contours.map(mr),
    profiles: geo.profiles.map(mr),
    glasses: geo.glasses.map((g) => ({ ...mr(g), muntins: (g.muntins || []).map(mr) })),
    imposts: geo.imposts.map(mr),
    onlays: geo.onlays.map((o) => {
      const out = mr(o);
      // Накладка эркера привязана к стороне своего эркера: после зеркала
      // сторона переворачивается так же, как у самого эркера.
      if (o.kind === 'erker-onlay') {
        if (out.side === 'Лев') out.side = 'Прав';
        else if (out.side === 'Прав') out.side = 'Лев';
      }
      return out;
    }),
    // Приставные профили зеркалятся вместе с изделием, как и всё остальное:
    // иначе на виде снаружи добор у левой рамы оказался бы справа.
    // Накладка эркера едет вместе со своим эркером — и сторона у неё та же,
    // что у эркера после зеркала.
    attachments: (geo.attachments || []).map((a) => {
      const out = mr(a);
      if (out.side === 'Лев') out.side = 'Прав';
      else if (out.side === 'Прав') out.side = 'Лев';
      return out;
    }),
    // Ручку зеркалим вместе со створкой: иначе при виде снаружи она окажется
    // не на той стороне, где её ждёт пользователь. Вершина треугольника
    // открывания (apexX) едет вместе с ней — она привязана к внутренней кромке
    // профиля, а не к направлению открывания.
    handles: (geo.handles || []).map((h) => {
      const out = { ...mr(h), mirror: !h.mirror, side: h.side === 'left' ? 'right' : 'left' };
      if (Number.isFinite(h.apexX)) out.apexX = mx(h.apexX);
      return out;
    }),    connections: geo.connections.map((c) => (c.x == null ? c : { ...c, x: mx(c.x) })),
  };
}
