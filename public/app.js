import { api, money, el } from './lib.js?v=399';
import { normalizeRule } from './cnnRules.js?v=399';
import {
  createSchema, splitContour, toggleSash, layoutContours, buildGeometry,
  contourOpenings,
  resizeSchema, rebuildContourSizes, childrenOf, rootContour, isOnlayOnlyContour, isSashContour,
  effectiveFurn, effectiveDirection, effectiveRuch, KIND_SASH, KIND_FRAME,
  CONSTRUCTIVE_DEFAULTS, setConstructive, resetConstructive, PROFILE_WIDTHS, sideWidths, mirrorGeo, applyCrossings,
  splitCrossedLeaves, removeImpostFromSchema, moveImpostInSchema, equalizeFillings,
  moveImpostAxisInSchema,
  hideElement, showAllElements, hiddenSet, isElementHidden,
  removeElements, restoreRemovedElements, removedSet,
  setColors, resetColors, COLOR_STATE, resolvePalette,
  addAttachment, removeAttachment, ATTACH_KINDS, ATTACH_SIDES, attachmentsBounds,
  SIZE_DEFAULTS, SIZE_STATE, setSizeOptions, sizeOptions, resetSizeOptions,
  CORNER_DEFAULTS, CORNER_STATE, CORNER_JOINTS, CORNER_CODES, cornerJointCode,
  CORNER_H_LONG, CORNER_V_LONG, CORNER_MITER,
  setCornerOptions, cornerOptions, resetCornerOptions,
  ONLAY_OUTLINE_DEFAULTS, setOnlayOutlineOptions, onlayOutlineOptions, resetOnlayOutlineOptions,
  VISUAL_DEFAULTS, VISUAL_RANGE, VISUAL_STATE, setVisual, resetVisual, visualValues
} from './schemaBuilder.js?v=399';
import { drawSchema, hitContour, ringRects } from './schemaRender.js?v=399';
import {
  elementSpecRows, addElementSpecRow, updateElementSpecRow, removeElementSpecRow,
  specQty, evalFormula, SPEC_RULES, specRuleOptions, unitLabel,
  measureOf, rulesForElement, SPEC_TARGETS, ruleForUnit, migrateElementSpecs,
  SPEC_SCOPES, specScopeInfo, specScopeLabel, specScopeShort,
  SPEC_SIDES, specSideOf, ruleAppliesToSide,
  productSpecRows, addProductSpecRow, updateProductSpecRow, removeProductSpecRow,
} from './elementSpec.js?v=399';

const state = {
  catalog: null,
  cells: [],          // [{id, row, col, kind:'sash'|'fixed', hinge, opening, furnRef, glazingRef, x, y, w, h, selected}]
  tab: 'builder',
  user: null,
  // Раздел заказов: 'active' — рабочие, 'archive' — архив удалённых
  ordersView: 'active',
  // Номер заказа, открытого в карточке (null — карточка закрыта)
  orderDetailNumber: null,
  // Открытый заказ целиком: нужен кнопке «Новое изделие» для проверки статуса
  orderDetail: null,
  impostTree: null,   // дерево импостов для layImpostsRecursive
  hSizes: [],         // явные ширины колонок (мм от края)
  vSizes: [],         // явные высоты строк (мм от края)
  hardwareList: [],   // cat.furns из БД
  furnPresets: [],    // пресеты каталога фурнитуры — их ставим на створку
  // Открытая панель «Спецификация фурнитуры»: { cnstr, lastKey, rendered }.
  // Пока она открыта, изменение размеров створки пересчитывает состав.
  furnSpecPanel: null,
  matItems: [],       // все материалы базы — для спецификации элемента
  specRules: [],      // правила спецификаций уровня типа (действуют на все заказы)
  handlesList: [],    // ручки из базы визуализации (viz_elements)
  handleSvg: null,    // Map ref → SVG-путь ручки (для рисования на холсте)
  insertsList: [],    // cat.inserts из БД
  colorsList: [],     // cat.clrs из БД
  palettes: { ral: [], sikkens: [], wood: [], textures: [] }, // палитры по слоям
  // Переименованные настройки конструктива текущей системы: ключ настройки →
  // название. Пусто — берутся подписи по умолчанию из CONSTRUCTIVE_LABELS.
  constructiveLabels: {},
  systemsList: [],    // cat.production_params из БД
  // Canvas builder state
  builder: {
    width: 1400,
    height: 1400,
    systemRef: '',
    systemApplied: null, // чьи настройки конструктива применены к движку
    colorRef: '',
    schema: null,     // дерево контуров + профили
    selectedCnstr: null, // выбранный контур
    selectedFillings: [], // несколько заполнений (Ctrl+ЛКМ) — для выравнивания
    hoverCnstr: null,    // контур под курсором
    transform: null,     // трансформация canvas для hit test
    zoom: 1,             // масштаб эскиза (колесо мыши)
    zoomAnchor: null,    // точка, остающаяся под курсором при зуме
    zoomBusyUntil: 0,    // до этого времени выбор элементов отключён (идёт зум)
    // Контекст сохранения: к какому заказу и позиции относится текущее окно.
    // Пусто — значит изделие новое, и сохранение создаст заказ.
    orderNumber: null,   // номер заказа, в котором правим окно
    itemId: null,        // id позиции этого окна в заказе
    itemName: null,      // название позиции: сохраняется при пересохранении
    // Заказ открыт только для чтения: окно можно смотреть и даже править,
    // но сохранить правку нельзя. Копирование в другой заказ разрешено.
    readonly: false,
    // Галочка «для всех элементов этого типа» в окне спецификации: держим
    // между открытиями окна, иначе её приходится ставить перед каждым
    // материалом заново.
    specApplyToAll: false,
    // Последний расчёт: строки, итог и предупреждения. Предупреждения нужны
    // индикатору ошибок и свойствам створки — по ним видно, что фурнитура не
    // подходит по размеру или весу.
    lastSpecLines: [],
    lastSpecTotal: 0,
    lastSpecWarnings: [],
    // Отпечаток ошибок фурнитуры: по нему видно, нужно ли перерисовывать
    // свойства створки после пересчёта.
    furnErrSig: '',
  },
};

const $ = (sel) => document.querySelector(sel);

function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (isError ? ' error' : '');
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, 3500);
}

function setStatus(text) { $('#status').textContent = text; }

// ─── Пиктограммы действий ───────────────────────────────────────────
//
// Действия в списках («в конструктор», «копировать», «удалить», «открыть»,
// «PDF») подписаны текстом и занимали много места: строка заказа с шестью
// ссылками расползалась на пол-экрана. Заменяем на компактные кнопки с
// иконками. Иконки — инлайновый SVG на currentColor: масштабируются вместе с
// шрифтом и перекрашиваются в цвет кнопки, в отличие от эмодзи.
//
// Подпись не теряется: она уходит в title и aria-label, поэтому и наведение
// мышью, и скринридер объясняют, что делает кнопка.
/**
 * Пиктограммы контекстного меню холста.
 *
 * Рисунок — предметный, как на чертеже: створка, стеклопакет, добор, эркер,
 * соединитель, фурнитура, ручка, направление открывания, спецификация. Так
 * пункт узнают по картинке, не читая подпись.
 *
 * Сетка 32×32, контур без заливки. Основной контур красится цветом кнопки
 * (серый → акцент при наведении), а смысловые слои имеют свой постоянный
 * цвет, как в исходном наборе пиктограмм:
 *   .mk-dim          — внутренние линии детали;
 *   .mk-green        — стрелки выравнивания;
 *   .mk-yellow       — механизм фурнитуры;
 *   .mk-red          — направление открывания;
 *   .mk-orange       — приставные профили;
 *   .mk-dash         — пунктир;
 *   .mk-remove-mode  — бледно-красный контур: деталь убирают.
 *
 * Удаление рисуется тем же рисунком, что и добавление: цвет отличает
 * действие, а не отдельный знак «−».
 */
const MENU_ICON_PATHS = {
  // ─── Набор пиктограмм контекстного меню ────────────────────────────
  //
  // Сетка 32×32, на экране 30 px. Рисунки взяты из готового набора иконок
  // CAD: контур без заливок, поэтому иконка красится цветом кнопки.
  //
  // Слои окрашены по смыслу, а не все одним цветом: серый контур детали,
  // тёмно-серые внутренние линии, зелёные стрелки выравнивания, жёлтый
  // механизм фурнитуры, красное направление открывания, оранжевые
  // приставные профили. Классы mk-* задают цвет (см. style.css).
  //
  // Удаление рисуется ТЕМ ЖЕ рисунком, что и добавление, но бледно-красным
  // контуром (флаг remove). Отдельных «минусов» и корзин для приставных
  // профилей больше нет: цвет сразу говорит, что деталь убирают.

  // ─── Створка: наружная рама и полотно ──────────────────────────────
  'sash-add': { g: '<rect x="3" y="3" width="26" height="26" rx="1.5"/>'
    + '<rect x="7" y="7" width="18" height="18" class="mk-dim"/>' },
  'sash-remove': { remove: true,
    g: '<rect x="3" y="3" width="26" height="26" rx="1.5"/>'
    + '<rect x="7" y="7" width="18" height="18" class="mk-dim"/>' },

  // ─── Стеклопакет: двойной контур, пунктир слоя и блики ─────────────
  'glazing': { g: '<rect x="4" y="4" width="24" height="24" rx="1"/>'
    + '<rect x="8" y="8" width="16" height="16" rx="0.5" class="mk-dash"/>'
    + '<line x1="12" y1="20" x2="20" y2="12" class="mk-dim"/>'
    + '<line x1="15" y1="17" x2="17" y2="15" class="mk-dim"/>' },

  // ─── Уравнять по высоте: два полотна столбиком и вертикальная стрелка
  'align-v': { g: '<rect x="5" y="4" width="22" height="9"/>'
    + '<rect x="5" y="19" width="22" height="9"/>'
    + '<line x1="16" y1="13" x2="16" y2="19" class="mk-green"/>'
    + '<polyline points="13,15 16,13 19,15" class="mk-green"/>'
    + '<polyline points="13,17 16,19 19,17" class="mk-green"/>' },

  // ─── Уравнять по ширине: два полотна в ряд и горизонтальная стрелка ─
  'align-h': { g: '<rect x="4" y="5" width="9" height="22"/>'
    + '<rect x="19" y="5" width="9" height="22"/>'
    + '<line x1="13" y1="16" x2="19" y2="16" class="mk-green"/>'
    + '<polyline points="15,13 13,16 15,19" class="mk-green"/>'
    + '<polyline points="17,13 19,16 17,19" class="mk-green"/>' },

  // ─── Добор к раме: рама и приставная полоса пунктиром ──────────────
  'dobor-add': { g: '<rect x="4" y="4" width="16" height="24" rx="1"/>'
    + '<line x1="8" y1="4" x2="8" y2="28" class="mk-faint" stroke-width="1"/>'
    + '<rect x="22" y="4" width="6" height="24" rx="0.5" class="mk-orange mk-dash-long"/>'
    + '<line x1="20.5" y1="6" x2="21.5" y2="6" class="mk-orange"/>'
    + '<line x1="20.5" y1="26" x2="21.5" y2="26" class="mk-orange"/>' },
  'dobor-remove': { remove: true,
    g: '<rect x="4" y="4" width="16" height="24" rx="1"/>'
    + '<line x1="8" y1="4" x2="8" y2="28" class="mk-faint" stroke-width="1"/>'
    + '<rect x="22" y="4" width="6" height="24" rx="0.5" class="mk-orange mk-dash-long"/>'
    + '<line x1="20.5" y1="6" x2="21.5" y2="6" class="mk-orange"/>'
    + '<line x1="20.5" y1="26" x2="21.5" y2="26" class="mk-orange"/>' },

  // ─── Эркер: две створки под углом, стойка и линии глубины ──────────
  'erker-add': { g: '<polygon points="4,12 15,6 15,22 4,26"/>'
    + '<polygon points="15,6 27,11 27,27 15,22"/>'
    + '<line x1="15" y1="6" x2="15" y2="22" stroke-width="2"/>'
    + '<line x1="8.5" y1="9" x2="8.5" y2="24" class="mk-dim-faint" stroke-width="1"/>'
    + '<line x1="21.5" y1="8.5" x2="21.5" y2="24.5" class="mk-dim-faint" stroke-width="1"/>' },
  'erker-remove': { remove: true,
    g: '<polygon points="4,12 15,6 15,22 4,26"/>'
    + '<polygon points="15,6 27,11 27,27 15,22"/>'
    + '<line x1="15" y1="6" x2="15" y2="22" stroke-width="2"/>'
    + '<line x1="8.5" y1="9" x2="8.5" y2="24" class="mk-dim-faint" stroke-width="1"/>'
    + '<line x1="21.5" y1="8.5" x2="21.5" y2="24.5" class="mk-dim-faint" stroke-width="1"/>' },

  // ─── Соединитель двух рам: две рамы и сплошная вставка между ними ───
  'connector-add': { g: '<rect x="4" y="4" width="10" height="24" rx="1"/>'
    + '<line x1="9" y1="4" x2="9" y2="28" class="mk-faint" stroke-width="1"/>'
    + '<rect x="18" y="4" width="10" height="24" rx="1"/>'
    + '<line x1="23" y1="4" x2="23" y2="28" class="mk-faint" stroke-width="1"/>'
    + '<rect x="14" y="4" width="4" height="24" rx="0.5" class="mk-orange-fill"/>' },
  'connector-remove': { remove: true,
    g: '<rect x="4" y="4" width="10" height="24" rx="1"/>'
    + '<line x1="9" y1="4" x2="9" y2="28" class="mk-faint" stroke-width="1"/>'
    + '<rect x="18" y="4" width="10" height="24" rx="1"/>'
    + '<line x1="23" y1="4" x2="23" y2="28" class="mk-faint" stroke-width="1"/>'
    + '<rect x="14" y="4" width="4" height="24" rx="0.5" class="mk-orange-fill"/>' },

  // ─── Фурнитура: профиль створки, прижимной контур и два треугольника
  // поворотно-откидного механизма, пересекающихся под прямым углом ─────
  'furniture': { g: '<rect x="5" y="4" width="22" height="24" rx="1"/>'
    + '<rect x="8" y="7" width="16" height="18" class="mk-faint"/>'
    + '<polyline points="8,7 24,16 8,25" class="mk-yellow"/>'
    + '<polyline points="8,25 16,7 24,25" class="mk-yellow"/>'
    + '<circle cx="8" cy="16" r="1" class="mk-dim-fill"/>'
    + '<circle cx="24" cy="16" r="1" class="mk-dim-fill"/>' },

  // ─── Направление открывания: створка и треугольник поворота ────────
  'direction': { g: '<rect x="5" y="4" width="22" height="24" rx="1"/>'
    + '<path d="M24,7 L8,16 L24,25" class="mk-red mk-dash"/>'
    + '<polygon points="12,13 8,16 12,19" class="mk-red-fill"/>' },

  // ─── Ручка: розетка на створке, ось и Г-образный рычаг ──────────────
  'handle': { g: '<polygon points="8,15 15,11 15,21 8,25"/>'
    + '<line x1="11.5" y1="18" x2="19.5" y2="13.5" class="mk-dim" stroke-width="2"/>'
    + '<path d="M19.5,13.5 L25,10 L25,20 L23.5,21" class="mk-dim" stroke-width="2"/>' },

  // ─── Спецификация элемента: лист с отрезанным углом и строками ─────
  'spec': { g: '<polygon points="5,3 21,3 27,9 27,29 5,29"/>'
    + '<polyline points="21,3 21,9 27,9"/>'
    + '<line x1="9" y1="13" x2="23" y2="13" class="mk-dim" stroke-width="2"/>'
    + '<line x1="9" y1="18" x2="21" y2="18" class="mk-dim"/>'
    + '<line x1="9" y1="23" x2="17" y2="23" class="mk-dim"/>' },

  // ─── Скрыть элемент: глаз, перечёркнутый красной линией ────────────
  'hide': { g: '<path d="M4,16 C8,8 24,8 28,16 C24,24 8,24 4,16 Z"/>'
    + '<circle cx="16" cy="16" r="3.5" class="mk-dim-fill"/>'
    + '<line x1="5" y1="26" x2="27" y2="6" class="mk-red" stroke-width="2"/>' },

  // ─── Показать скрытые: тот же глаз без перечёркивания ──────────────
  'show': { g: '<path d="M4,16 C8,8 24,8 28,16 C24,24 8,24 4,16 Z"/>'
    + '<circle cx="16" cy="16" r="3.5" class="mk-dim-fill"/>' },

  // ─── Удалить: корзина. Действие убирает деталь, поэтому контур
  // бледно-красный — как у остальных иконок удаления ──────────────────
  'trash': { remove: true,
    g: '<path d="M6 8h20"/>'
    + '<path d="M12 8V5h8v3"/>'
    + '<path d="M9 8l1.4 19h11.2L23 8"/>'
    + '<path d="M13.5 13v9M18.5 13v9"/>' },

  // ─── Удалить элемент с эскиза: контур детали и красный крест ────────
  // Отдельная пиктограмма, а не корзина: корзина в меню уже занята
  // удалением импоста и приставных профилей (у них свои рисунки), а здесь
  // убирается любая деталь чертежа — стекло, профиль, штапик, накладка,
  // раскладка или ручка. Крест на детали читается однозначно.
  'element-remove': { remove: true,
    g: '<rect x="3" y="4" width="19" height="24" rx="1"/>'
    + '<line x1="7" y1="11" x2="18" y2="11" class="mk-dim"/>'
    + '<line x1="7" y1="16" x2="18" y2="16" class="mk-dim"/>'
    + '<line x1="7" y1="21" x2="14" y2="21" class="mk-dim"/>'
    + '<line x1="20" y1="17" x2="29" y2="26" class="mk-red" stroke-width="2"/>'
    + '<line x1="29" y1="17" x2="20" y2="26" class="mk-red" stroke-width="2"/>' },

  // ─── Вернуть удалённые: тот же контур детали и стрелка возврата ─────
  'element-restore': { g: '<rect x="3" y="4" width="19" height="24" rx="1"/>'
    + '<line x1="7" y1="11" x2="18" y2="11" class="mk-dim"/>'
    + '<line x1="7" y1="16" x2="18" y2="16" class="mk-dim"/>'
    + '<path d="M28 21a6.5 6.5 0 1 1-2-4.7" class="mk-green"/>'
    + '<polyline points="27,13 28,17.5 23.5,18" class="mk-green"/>' },

  // ─── Удалить импост с разрывом: две полости, стойка пунктиром и крест ─
  // Показывает суть команды: импост убирается, а полости не смыкаются —
  // между стёклами остаётся разрыв. Поэтому две рамки по краям, а стойка
  // между ними — пунктиром и перечёркнута.
  'impost-gap-remove': { remove: true,
    g: '<rect x="3" y="6" width="9" height="20" rx="1"/>'
    + '<rect x="20" y="6" width="9" height="20" rx="1"/>'
    + '<rect x="13.5" y="4" width="5" height="24" class="mk-dash"/>'
    + '<line x1="12" y1="11" x2="20" y2="21" class="mk-red" stroke-width="1.8"/>'
    + '<line x1="20" y1="11" x2="12" y2="21" class="mk-red" stroke-width="1.8"/>' },

  // ─── Пункт без действия: перечёркнутый круг ────────────────────────
  'none': { g: '<circle cx="16" cy="16" r="11"/>'
    + '<path d="M8.5 23.5L23.5 8.5"/>' },
};

const ICON_PATHS = {
  // Карандаш — «открыть в конструкторе для правки»
  edit: '<path d="M12.1 1.6a1.5 1.5 0 0 1 2.1 2.1l-8.5 8.5-2.8.7.7-2.8 8.5-8.5z"/>',
  // Два листа — «копировать»
  copy: '<rect x="5.5" y="5.5" width="9" height="9" rx="1.5"/>'
    + '<path d="M10.5 5.5V3.5A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h2"/>',
  // Корзина — «удалить» (на деле переносит в архив)
  trash: '<path d="M2.5 4.5h11M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5"/>'
    + '<path d="M4 4.5l.7 8.6a1.5 1.5 0 0 0 1.5 1.4h3.6a1.5 1.5 0 0 0 1.5-1.4l.7-8.6"/>',
  // Глаз — «открыть заказ»
  open: '<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/>'
    + '<circle cx="8" cy="8" r="2"/>',
  // Лист с загнутым углом — «PDF»
  pdf: '<path d="M4 1.5h5l3 3v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-12a1 1 0 0 1 1-1z"/>'
    + '<path d="M9 1.5v3h3"/>',
  // Стрелка назад — «восстановить из архива» / «вернуть в черновик»
  restore: '<path d="M2.5 6.5h7a3.5 3.5 0 0 1 0 7H6"/>'
    + '<path d="M5.5 3L2.5 6.5 5.5 10"/>',
  // Звенья цепи — «скопировать постоянную ссылку» на заказ или окно
  link: '<path d="M6.4 9.6a2.4 2.4 0 0 1 0-3.4l1.8-1.8a2.4 2.4 0 0 1 3.4 3.4l-.8.8"/>'
    + '<path d="M9.6 6.4a2.4 2.4 0 0 1 0 3.4l-1.8 1.8a2.4 2.4 0 0 1-3.4-3.4l.8-.8"/>',
  // Черновик — лист с карандашом (заказ ещё правится)
  draft: '<path d="M9 1.5H3.5A1.5 1.5 0 0 0 2 3v10a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 14 13V6.5"/>'
    + '<path d="M12 1.5l2.5 2.5-6 6-3 .5.5-3 6-6z"/>',
  // Согласовано — галочка
  approved: '<path d="M2.5 8.5l4 4 7-9"/>',
  // В производство — шестерня
  production: '<circle cx="8" cy="8" r="2.5"/>'
    + '<path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4"/>',
};

/**
 * Пиктограммы соединения углов.
 *
 * Рисунок — тот же, что на чертеже: показан левый нижний угол кольца, две
 * детали профиля и шов между ними. Контурные, без заливки: так они читаются
 * как остальные иконки интерфейса и красятся цветом кнопки.
 *
 * Профиль — 4 единицы из 16, как и на чертеже это заметная доля стороны.
 * У прямого угла одна деталь идёт насквозь, вторая упирается в неё: их общая
 * кромка и есть шов. У стыка на ус обе детали полной длины, шов — диагональ
 * от внутреннего угла к наружному.
 */
const CORNER_ICON_PATHS = {
  // Прямой угол, горизонтальные длинные: нижняя деталь насквозь,
  // левая упирается в неё торцом
  'h-long': '<rect x="1" y="11" width="14" height="4"/>'
    + '<rect x="1" y="1" width="4" height="10"/>',
  // Прямой угол, вертикальные длинные: левая насквозь, нижняя упирается
  'v-long': '<rect x="1" y="1" width="4" height="14"/>'
    + '<rect x="5" y="11" width="10" height="4"/>',
  // 45°: две трапеции, общий срез от внутреннего угла к наружному
  miter: '<path d="M1 1v14l4-4V1z"/>'
    + '<path d="M1 15h14v-4H5z"/>',
};

/**
 * Статусы заказа: код → подпись, иконка и признак «только чтение».
 *
 * Дублирует серверный справочник намеренно: интерфейс должен показывать
 * статус, даже если запрос за списком заказов ещё не вернулся. Значения
 * подписей совпадают с ORDER_STATUSES в src/store/db.js.
 */
const ORDER_STATUS = {
  draft: { label: 'Черновик', icon: 'draft', readonly: false },
  approved: { label: 'Согласовано', icon: 'approved', readonly: true },
  production: { label: 'В производство', icon: 'production', readonly: true },
};

/** Описание статуса по коду; неизвестный код показываем как черновик. */
function statusOf(code) {
  return ORDER_STATUS[code] ?? ORDER_STATUS.draft;
}

/** Иконка статуса с подписью — для колонки «Статус». */
function statusBadge(code) {
  const s = statusOf(code);
  const wrap = el('span', { class: 'status-badge status-' + (ORDER_STATUS[code] ? code : 'draft'), title: s.label });
  wrap.innerHTML = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none"
    stroke="currentColor" stroke-width="1.5" stroke-linecap="round"
    stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[s.icon] ?? ''}</svg>`;
  wrap.append(el('span', { class: 'status-text' }, s.label));
  return wrap;
}

/**
 * Кнопка-пиктограмма.
 *
 * @param {string} name ключ из ICON_PATHS
 * @param {string} label подпись для title и aria-label
 * @param {Function} onclick обработчик
 * @param {{danger?:boolean, disabled?:boolean, href?:string}} opts
 * @returns {HTMLElement}
 */
function iconButton(name, label, onclick, opts = {}) {
  const svg = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none"
    stroke="currentColor" stroke-width="1.4" stroke-linecap="round"
    stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] ?? ''}</svg>`;
  const cls = 'icon-btn' + (opts.danger ? ' danger' : '');
  const attrs = { class: cls, title: label, 'aria-label': label };
  // Ссылку (PDF) делаем <a>, чтобы работал Ctrl+клик и «открыть в новой вкладке»
  if (opts.href) {
    const a = el('a', { ...attrs, href: opts.href, target: '_blank', rel: 'noopener' });
    a.innerHTML = svg;
    return a;
  }
  const btn = el('button', { ...attrs, type: 'button', onclick });
  btn.innerHTML = svg;
  if (opts.disabled) btn.disabled = true;
  return btn;
}

// ─── Каталог ────────────────────────────────────────────────────────

async function loadCatalog() {
  await loadCatalogForSystem(state.builder.systemRef || null);
}

/**
 * Загрузить каталог одной системы: профили, фурнитуру, заполнения, цвета.
 *
 * Каталог конструктора строится по системе — у ПВХ свои профили и заполнения.
 * Цвета и палитры грузятся отдельно (loadConstructive), потому что палитра
 * зависит ещё и от настроек отображения.
 *
 * @param {string|null} systemId — система; null — система по умолчанию
 */
async function loadCatalogForSystem(systemId = null) {
  // Данные из базы номенклатуры материалов (прежние справочники MDM)
  let data;
  try {
    const qs = systemId ? `?system=${encodeURIComponent(systemId)}` : '';
    const mdm = await api('/api/catalog/db' + qs);
    // source = 'materials' — новая база материалов; 'mdm' — прежний источник
    if (mdm && (mdm.source === 'materials' || mdm.source === 'mdm')) {
      data = {
        source: mdm.source,
        profileSystems: (mdm.productionParams?.rows ?? []).map(p => ({
          id: p.ref,
          name: p.name,
          ref: p.ref,
          frameWidth: 60, sashWidth: 40, mullionWidth: 40, beadWidth: 15,
          frameRebate: 18, sashRebate: 18, gap: 3,
        })),
        profiles: mdm.profiles?.rows ?? [],
        hardware: mdm.hardware?.rows ?? [],
        glazing: mdm.inserts?.rows ?? [],
        colors: mdm.colors?.rows ?? [],
      };
    }
  } catch {}

  // Профильная система — одна, она в базе конструктивных настроек, а не в
  // справочнике. Без неё каталог не должен считаться «пустым» и уходить
  // на демо-данные: материалы-то загрузились.
  if (data && !data.profileSystems.length) {
    data.profileSystems = [{ id: 'oda-13-30', ref: 'oda-13-30', name: 'ОДА 13/30' }];
  }

  if (!data) {
    data = await api('/api/catalog');
    data.source = 'demo';
  }
  
  state.catalog = data;
  state.systemsList = data.profileSystems || [];
  state.colorsList = data.colors || [];
  
  // Система: если она уже выбрана — не перетираем её первой из списка.
  // Раньше значение бралось из profileSystems[0], и после переключения
  // системы каталог «возвращал» прежнюю.
  const systems = data.profileSystems || [];
  if (!state.builder.systemRef && systems.length > 0) {
    const first = systems[0];
    state.builder.systemRef = first.id || first.ref || '';
    state.builder.systemName = first.name || '';
  } else if (systemId) {
    const known = systemCache.find((s) => s.id === systemId);
    state.builder.systemRef = systemId;
    state.builder.systemName = known?.name ?? state.builder.systemName ?? '';
  }

  // Заполняем select цветов
  const colorSel = $('#color-select');
  if (colorSel) {
    colorSel.innerHTML = '';
    for (const c of (data.colors ?? [])) {
      colorSel.append(el('option', { value: c.ref || c.id }, c.name));
    }
  }
  if (data.colors?.length > 0) {
    state.builder.colorRef = data.colors[0].ref || data.colors[0].id || '';
  }

  // Загружаем полные списки фурнитуры и заполнений из API — своей системы
  await loadBuilderData(systemId);
}

/** Загрузить данные конструктора (фурнитура, заполнения, ручки) из базы материалов */
/**
 * Загрузить справочник материалов для окна спецификации элемента.
 *
 * Список живёт в памяти, чтобы окно спецификации открывалось мгновенно.
 * После правки материала в разделе «Материалы» его надо перечитать: иначе
 * окно спецификации показывало бы прежние единицу измерения, цену и
 * название — справочник-то в памяти остался старый.
 */
async function loadSpecMaterials() {
  try {
    const data = await api('/api/materials/items?limit=5000');
    state.matItems = data.items ?? [];
  } catch (e) {
    console.warn('Не удалось загрузить материалы для спецификации элемента:', e.message);
    state.matItems = [];
  }
}

/**
 * Обновить в памяти записи о конкретных материалах.
 *
 * Полный справочник весит больше мегабайта, поэтому за свежими единицей,
 * ценой и названием ходим только за теми материалами, которые сейчас видны
 * в окне. Заодно правим копию в state.matItems: её читает список выбора.
 *
 * @param {string[]} ids
 * @returns {Promise<Map<string, object>>} id → материал в том же виде, что и
 *   записи списка (name, article, unit, priceCents, group)
 */
async function refreshMaterialsByIds(ids) {
  const unique = [...new Set((ids ?? []).filter(Boolean))];
  if (!unique.length) return new Map();
  const data = await api('/api/materials/lookup?ids='
    + unique.map((id) => encodeURIComponent(id)).join(','));
  const groupName = new Map((matMeta.matGroups || []).map((g) => [g.id, g.name]));
  const map = new Map();
  for (const it of data.items ?? []) {
    map.set(it.id, {
      id: it.id,
      name: it.name,
      article: it.code || '',
      unit: it.unit || 'pcs',
      priceCents: it.price_cents ?? 0,
      group: groupName.get(it.group_id) || 'Прочее',
    });
    const idx = (state.matItems || []).findIndex((m) => m.id === it.id);
    if (idx >= 0) state.matItems[idx] = { ...state.matItems[idx], ...it };
  }
  return map;
}

/**
 * Список пресетов фурнитуры для выбора в свойствах створки.
 *
 * В `constructions[].furn` кладётся ПРЕСЕТ каталога фурнитуры, а не материал
 * из группы «Фурнитура». Разница принципиальная: материал — это одна деталь
 * («0_FR_П/О», «Петля верхняя»), а пресет — это тип открывания, который
 * разворачивается в целый комплект деталей. Раньше список строился из
 * материалов, и выбор в нём ничего не давал: расчёт не находил по такой
 * ссылке ни пресета, ни набора, и состав комплекта оставался пустым.
 *
 * Подпись показывает, во что пресет развернётся, иначе «G-U SCF» и
 * «Без фурнитуры» ни о чём не говорят.
 */
function furnPresetOptions() {
  const presets = state.furnPresets || [];
  return presets.map((p) => {
    // Подпись держим короткой: выпадающий список в панели свойств узкий и
    // длинный текст обрезается. Название пресета уже говорит о типе
    // открывания, поэтому дублировать его не нужно — важно показать, во что
    // пресет развернётся и сколько деталей даст.
    const label = p.set_name
      ? `${p.name} → ${p.rows_count} дет.`
      : `${p.name} → состав не задан`;
    return { ref: p.ref, name: label };
  });
}

/**
 * Карта «пресет фурнитуры → тип открывания» для отрисовки направления.
 *
 * Схема хранит только ссылку на пресет, а тип открывания — свойство пресета.
 * От него зависит число треугольников на створке: у поворотно-откидной их
 * два (поворот и откидывание), у поворотной один.
 */
function furnOpenTypeMap() {
  const map = new Map();
  for (const p of state.furnPresets || []) {
    if (p.ref && p.open_type) map.set(p.ref, p.open_type);
  }
  return map;
}

/**
 * Ссылки пресетов, которые есть в каталоге.
 *
 * Схема хранит ссылку на пресет, но пресет могли удалить из каталога (или
 * схему принесли из другой базы). Для панели свойств такая ссылка — «не
 * задана», потому что варианта в списке нет. Чертёж должен считать так же:
 * иначе у створки с устаревшей ссылкой остаются треугольники открывания, а
 * надпись «Без фурнитуры» не появляется — створка выглядит открывающейся,
 * хотя открывать её нечем.
 *
 * Пустой набор означает «каталог ещё не загружен»: тогда проверять нечем, и
 * чертёж работает по одному факту непустой ссылки.
 *
 * @returns {Set<string>}
 */
function furnPresetRefs() {
  const set = new Set();
  for (const p of state.furnPresets || []) if (p.ref) set.add(p.ref);
  return set;
}

async function loadBuilderData(systemId = null) {
  // Фурнитура и заполнения — своей системы: у ПВХ своя фурнитура, у дерева своя.
  const sysQ = systemId ? `&system=${encodeURIComponent(systemId)}` : '';
  const sysQonly = systemId ? `?system=${encodeURIComponent(systemId)}` : '';
  try {
    const [furnData, insertData, presetData] = await Promise.all([
      api('/api/materials/items?group=mg-hardware&limit=2000' + sysQ),
      api('/api/materials/items?group=mg-glazing&limit=2000' + sysQ),
      // Пресеты фурнитуры — то, что конструктор ставит на створку. Это не
      // материалы, а узлы каталога фурнитуры: у пресета есть тип открывания
      // и ссылка на набор, состав которого разворачивается в спецификацию.
      api('/api/furniture/presets' + sysQonly),
    ]);
    // Поля приводим к тому виду, который ждёт панель: ref, id, name
    const toRow = (it) => {
      const out = { ref: it.legacy_ref || it.id, id: it.code || it.id, name: it.name };
      for (const v of it.values ?? []) out[v.attr_code] = v.value_num ?? v.value_text ?? v.value_bool;
      return out;
    };
    state.hardwareList = (furnData.items ?? []).map(toRow);
    state.insertsList = (insertData.items ?? []).map(toRow);
    state.furnPresets = presetData.presets ?? [];
  } catch (e) {
    console.warn('Не удалось загрузить фурнитуру/заполнения:', e.message);
    state.hardwareList = state.catalog?.hardware ?? [];
    state.insertsList = state.catalog?.glazing ?? [];
    state.furnPresets = [];
  }

  // Все материалы базы — для спецификации элемента: там можно добавить любую
  // позицию (уплотнитель, крепёж, расходники), а не только фурнитуру или
  // заполнение. Список небольшой, держим его в памяти.
  await loadSpecMaterials();

  // Правила спецификаций уровня типа: действуют на все окна и заказы,
  // поэтому грузим один раз вместе с остальными справочниками.
  await loadSpecRules();

  // Справочник единиц измерения: без него в спецификации элемента вместо
  // «шт» и «м.п.» показывались бы коды из базы («pcs», «mp»).
  try { await loadMatMeta(); } catch { /* раздел «Материалы» догрузит позже */ }

  // Ручки — из базы визуализации: там лежит контур каждой ручки.
  try {
    const data = await api('/api/handles');
    state.handlesList = (data.items ?? []).map((it) => ({
      ref: it.ref, id: it.id, name: it.name, svg: it.svg || '',
    }));
  } catch (e) {
    console.warn('Не удалось загрузить ручки:', e.message);
    state.handlesList = [];
  }
  state.handleSvg = new Map(state.handlesList.filter((h) => h.svg).map((h) => [h.ref, h.svg]));

  // Приставные профили (добор, эркер, соединитель рам) — грузим заранее,
  // чтобы контекстное меню открывалось без задержки на запрос.
  try {
    state.attachmentsBase = await api('/api/attachments');
  } catch (e) {
    console.warn('Не удалось загрузить профили для меню:', e.message);
    state.attachmentsBase = null;
  }
}

// ─── Построитель: модель «дерево контуров + профили» ────────────────

/** Пересчитать всё и перерисовать */
/** Подписи полей конструктива (мм). */
const CONSTRUCTIVE_LABELS = {
  frame: 'Профиль рамы, ширина',
  frameInner: 'Рама, внутренняя часть',
  frameLeft: 'Рама Лев, ширина',
  frameTop: 'Рама Верх, ширина',
  frameRight: 'Рама Прав, ширина',
  frameBottom: 'Рама Низ, ширина',
  sash: 'Профиль створки, ширина',
  sashLeft: 'Створка Лев, ширина',
  sashTop: 'Створка Верх, ширина',
  sashRight: 'Створка Прав, ширина',
  sashBottom: 'Створка Низ, ширина',
  impost: 'Импост, ширина',
  shtapik: 'Штапик: ширина, мм',
  shtapikInset: 'Штапик: отступ от внутреннего края рамы, мм (можно <0)',
  shtapikImpostInset: 'Штапик: отступ от импоста, мм (можно <0)',
  glazingGap: 'Зазор рама–створка',
  sashGlassInset: 'Отступ стекла в створке, мм (можно <0)',
  sashGlassInsetTop: 'Отступ стекла в створке: Верх, мм (можно <0)',
  sashGlassInsetBottom: 'Отступ стекла в створке: Низ, мм (можно <0)',
  sashGlassInsetRight: 'Отступ стекла в створке: Справа, мм (можно <0)',
  sashGlassInsetLeft: 'Отступ стекла в створке: Лево, мм (можно <0)',
  fixedGlassInset: 'Отступ стекла в глухом контуре, мм',
  impostGlassInset: 'Стеклопакет: доп. отступ от импоста, мм (можно <0)',
  onlayOffset: 'Накладка: отступ от габарита рамы',
  onlayInset: 'Накладка: укорочение',
  onlayFrame: 'Накладка рамы, ширина',
  onlaySash: 'Накладка створки, ширина',
  impostEdgeInset: 'Отступ торца импоста от края рамы, мм (можно <0)',
  impostMullionGap: 'Зазор импост–импост на пересечении, мм (можно <0)',
  onlayMullionEdge: 'Накладка импоста: торец от торца импоста, мм (можно <0)',
  onlayMullionGap: 'Накладки импост-импост: зазор на пересечении, мм',
  onlayMullionWidth: 'Накладка импоста, ширина',
  sashOnlayInset: 'Накладка створки: отступ от контура створки, мм',
};

/**
 * Разделы конструктива: связанные размеры стоят рядом.
 *
 * Раньше поля шли в порядке объявления, и «Отступ торца импоста от края
 * рамы» оказывалось в середине списка накладок — найти его рядом с шириной
 * импоста было нельзя. Теперь настройки одной детали идут подряд.
 */
const CONSTRUCTIVE_GROUPS = [
  { key: 'frameSash', title: 'Рама и створка', keys: [
    'frame', 'frameLeft', 'frameTop', 'frameRight', 'frameBottom', 'frameInner',
    'sash', 'sashLeft', 'sashTop', 'sashRight', 'sashBottom', 'glazingGap',
  ] },
  { key: 'impost', title: 'Импост', keys: ['impost', 'impostEdgeInset', 'impostMullionGap'] },
  { key: 'shtapik', title: 'Штапик', keys: ['shtapik', 'shtapikInset', 'shtapikImpostInset'] },
  { key: 'glazing', title: 'Заполнение (стеклопакет)', keys: [
    'sashGlassInsetTop', 'sashGlassInsetBottom', 'sashGlassInsetRight', 'sashGlassInsetLeft',
    'fixedGlassInset', 'impostGlassInset',
  ] },
  { key: 'onlay', title: 'Накладки', keys: ['onlayFrame', 'onlaySash', 'onlayOffset', 'sashOnlayInset',
    'onlayMullionWidth', 'onlayMullionEdge', 'onlayMullionGap'] },
];

/**
 * Ключи, которые больше не показываются в панели, но остаются в движке.
 *
 * `sashGlassInset` — прежний общий отступ стекла в створке. Теперь верх,
 * низ, право и лево настраиваются отдельно, а общее значение осталось для
 * старых систем и для сторон без своей величины. В панель его не выводим,
 * чтобы не было двух способов задать одно и то же.
 */
const HIDDEN_CONSTRUCTIVE_KEYS = new Set(['sashGlassInset']);

/**
 * Поля своих ширин сторон: сторона → общая ширина, которая подставляется,
 * пока поле пустое (0 — «как общая»). Нужно и для подсказки в поле ввода,
 * и для валидации.
 */
const SIDE_WIDTH_FIELDS = {
  frameLeft: 'frame', frameTop: 'frame', frameRight: 'frame', frameBottom: 'frame',
  sashLeft: 'sash', sashTop: 'sash', sashRight: 'sash', sashBottom: 'sash',
};

/**
 * Название настройки конструктива: переопределённое в текущей системе или
 * подпись по умолчанию. Названия хранятся у каждой системы свои, поэтому при
 * переключении системы подписи меняются вместе с размерами.
 *
 * @param {string} key — ключ настройки (frame, group_impost, check_..., corner_...)
 * @param {string} fallback — название по умолчанию
 * @returns {string}
 */
function constructiveLabel(key, fallback) {
  const custom = state.constructiveLabels?.[key];
  return (typeof custom === 'string' && custom.trim()) ? custom : fallback;
}

/** Короткие пояснения к полям — во всплывающей подсказке на наведении. */
const CONSTRUCTIVE_HINTS = {
  frame: 'Ширина профиля рамы по периметру изделия. Ноль — рамы нет: её полосы не рисуются, '
    + 'а материал не входит в спецификацию. Своя ширина стороны (Рама Лев/Верх/Прав/Низ) важнее: '
    + 'если она задана, эта сторона остаётся на эскизе и в расчёте.',
  sash: 'Ширина профиля створки. Ноль — профиля створки нет: её полосы не рисуются, '
    + 'а материал не входит в спецификацию. Своя ширина стороны створки важнее: '
    + 'если она задана, эта сторона остаётся.',
  shtapik: 'Ширина профиля штапика. Ноль — штапика нет: он не рисуется, '
    + 'а его материал не входит в спецификацию.',
  frameLeft: 'Своя ширина профиля рамы на стороне «Лев». Пусто — общая ширина «Профиль рамы, ширина»; 0 — этой стороны нет: полоса не рисуется, а материал не входит в спецификацию.',
  frameTop: 'Своя ширина профиля рамы на стороне «Верх». Пусто — общая ширина «Профиль рамы, ширина»; 0 — этой стороны нет: полоса не рисуется, а материал не входит в спецификацию.',
  frameRight: 'Своя ширина профиля рамы на стороне «Прав». Пусто — общая ширина «Профиль рамы, ширина»; 0 — этой стороны нет: полоса не рисуется, а материал не входит в спецификацию.',
  frameBottom: 'Своя ширина профиля рамы на стороне «Низ». Пусто — общая ширина «Профиль рамы, ширина»; 0 — этой стороны нет: полоса не рисуется, а материал не входит в спецификацию.',
  sashLeft: 'Своя ширина профиля створки на стороне «Лев». Пусто — общая ширина «Профиль створки, ширина»; 0 — этой стороны нет: полоса не рисуется, а материал не входит в спецификацию.',
  sashTop: 'Своя ширина профиля створки на стороне «Верх». Пусто — общая ширина «Профиль створки, ширина»; 0 — этой стороны нет: полоса не рисуется, а материал не входит в спецификацию.',
  sashRight: 'Своя ширина профиля створки на стороне «Прав». Пусто — общая ширина «Профиль створки, ширина»; 0 — этой стороны нет: полоса не рисуется, а материал не входит в спецификацию.',
  sashBottom: 'Своя ширина профиля створки на стороне «Низ». Пусто — общая ширина «Профиль створки, ширина»; 0 — этой стороны нет: полоса не рисуется, а материал не входит в спецификацию.',
  addOnlaysOutside: 'Добавлять алюминиевые накладки снаружи. Включено — накладки рисуются, '
    + 'их настройки раскрыты, а материалы (профиль накладки, клипсы, уголки, уплотнители) '
    + 'входят в спецификацию. Выключено — слоя накладок нет ни на эскизе, ни в расчёте.',
  impostEdgeInset: 'Торец импоста отступает от края проёма рамы. '
    + 'Положительное значение укорачивает импост, отрицательное удлиняет (импост заходит в паз рамы). '
    + 'Длина импоста в спецификации считается с учётом этого отступа.',
  impost: 'Ширина профиля импоста. По ней импост делит полость и на неё расходятся заполнения. '
    + 'Ноль — импоста нет: его полоса не рисуется, а материал и накладка не входят в спецификацию; '
    + 'деление ряда при этом остаётся (так устроено «Безрамное остекление»).',
  impostMullionGap: 'Зазор между деревянными импостами на пересечении. '
    + 'Встречный импост упирается торцом в кромку сквозного и обрезается по его ширине; '
    + 'этот зазор отодвигает торец ещё дальше, оставляя видимый шов. '
    + 'Ноль — торец вплотную к кромке.',
  shtapikImpostInset: 'Насколько штапик отодвинут от кромки импоста. Отрицательное значение — штапик заходит на импост.',
  sashGlassInset: 'Отступ стекла от края контура створки. Отрицательное значение — стекло заходит под профиль створки: '
    + 'стеклопакет получается больше полости, его размер и площадь в спецификации считаются по фактическому стеклу. '
    + 'Ноль — стекло вровень с контуром створки.',
  sashGlassInsetTop: 'Отступ стекла от верхней кромки контура створки, мм. Отрицательное значение — стекло заходит '
    + 'под профиль створки (стеклопакет больше полости); ноль — стекло вровень с контуром. Сторона задаётся отдельно от остальных.',
  sashGlassInsetBottom: 'Отступ стекла от нижней кромки контура створки, мм. Отрицательное значение — стекло заходит '
    + 'под профиль створки; ноль — вровень с контуром. Сторона задаётся отдельно от остальных.',
  sashGlassInsetRight: 'Отступ стекла от правой кромки контура створки, мм. Отрицательное значение — стекло заходит '
    + 'под профиль створки; ноль — вровень с контуром. Сторона задаётся отдельно от остальных.',
  sashGlassInsetLeft: 'Отступ стекла от левой кромки контура створки, мм. Отрицательное значение — стекло заходит '
    + 'под профиль створки; ноль — вровень с контуром. Сторона задаётся отдельно от остальных.',
  fixedGlassInset: 'Отступ стекла от края глухого контура. Отрицательное значение — стекло заходит под профиль рамы '
    + '(стеклопакет больше полости). Ноль — стекло вровень с контуром.',
  impostGlassInset: 'Добавка к отступу стекла только на тех сторонах полости, которые примыкают к импосту. '
    + 'Может быть отрицательной: стекло заходит на импост (под профиль) на эту величину.',
  onlayMullionWidth: 'Ширина алюминиевой накладки на импост. Может отличаться от ширины самого импоста.',
  onlayMullionEdge: 'Насколько торец накладки импоста отступает от торца самого импоста.',
  onlayMullionGap: 'Зазор между накладками двух импостов на их пересечении — чтобы не налезали друг на друга.',
};

/** Отрисовать поля конструива: разделы, внутри — поля по порядку. */
function renderConstructiveGrid() {
  const grid = $('#constructive-grid');
  if (!grid) return;
  grid.innerHTML = '';

  // Ключи, попавшие в разделы. Остальные (если появятся) покажем в конце,
  // чтобы новое поле в CONSTRUCTIVE_DEFAULTS не потерялось.
  const shown = new Set(CONSTRUCTIVE_GROUPS.flatMap((g) => g.keys));
  const groups = [...CONSTRUCTIVE_GROUPS];
  const rest = Object.keys(CONSTRUCTIVE_DEFAULTS).filter((k) => !shown.has(k) && !HIDDEN_CONSTRUCTIVE_KEYS.has(k));
  if (rest.length) groups.push({ key: 'other', title: 'Прочее', keys: rest });

  const addField = (key) => {
    // Своя ширина стороны: пустое поле (null в настройках) — «как общая»,
    // явный ноль — этой стороны нет. Показываем пустым только «как общую»,
    // а в placeholder — общую ширину рамы/створки, чтобы не путать её с
    // отсутствующей стороной.
    const sideBase = SIDE_WIDTH_FIELDS[key];
    const raw = PROFILE_WIDTHS[key];
    const shown = sideBase ? (raw == null ? '' : String(raw)) : String(raw);
    const inp = el('input', {
      type: 'number', step: '1', value: shown,
      ...(sideBase ? { min: '0', placeholder: String(Math.round(Number(PROFILE_WIDTHS[sideBase]) || 0)) } : {}),
      'data-key': key, class: 'prop-num' + (sideBase ? ' prop-side-width' : ''),
    });
    if (CONSTRUCTIVE_HINTS[key]) inp.title = CONSTRUCTIVE_HINTS[key];
    // Перестроение сразу при каждом изменении, без кнопок подтверждения
    inp.addEventListener('input', () => {
      const prev = PROFILE_WIDTHS[key];
      // Пустое поле — «значение по умолчанию»: у своих ширин сторон это
      // «как общая ширина», у остальных — встроенное значение.
      const empty = inp.value.trim() === '';
      const v = empty ? null : Number(inp.value);
      if (v !== null && !Number.isFinite(v)) return;
      // Отрицательные значения — обычное дело для отступов и зазоров: стекло
      // может заходить под профиль створки, штапик — на импост, торец импоста —
      // в паз рамы. Запрещены только отрицательные СВОИ ширины сторон: там
      // минус не имеет смысла, сторона не может быть «шире в минус».
      if (sideBase && v !== null && v < 0) {
        // Возвращаем прежнее значение в поле, чтобы оно не показывало минус,
        // который на самом деле не применился.
        inp.value = prev == null ? '' : String(prev);
        return;
      }
      setConstructive({ [key]: v });
      // Общая ширина изменилась — в пустых полях сторон обновляем подсказку:
      // сторона без своего значения берёт новую общую ширину.
      if (key === 'frame' || key === 'sash') {
        const base = Math.round(Number(PROFILE_WIDTHS[key]) || 0);
        for (const k of Object.keys(SIDE_WIDTH_FIELDS)) {
          if (SIDE_WIDTH_FIELDS[k] !== key) continue;
          const other = grid.querySelector(`input[data-key="${k}"]`);
          if (other && other.value.trim() === '') other.placeholder = String(base);
        }
      }
      // Ширина импоста — размер, по которому импост делит полость: полости
      // нарезаны на половину этой ширины с каждой стороны. Без пересборки
      // чертёж оставался прежним, и настройка была видна только в цифре
      // поля: полости сохраняли старый зазор. От этого же расходились
      // проверки, которые сравнивают зазор с шириной профиля, — например
      // «уровнять заполнения» отказывала с «полости ряда разделены не одним
      // импостом». Пересборка идемпотентна и на верной схеме ничего не
      // меняет, поэтому её можно звать на каждый ввод.
      if (state.builder.schema) rebuildContourSizes(state.builder.schema);
      recalcCells();
      markConstructiveDirty();
    });
    const label = el('label', { class: 'constructive-row' },
      el('span', {}, constructiveLabel(key, CONSTRUCTIVE_LABELS[key] || key)), inp);
    if (CONSTRUCTIVE_HINTS[key]) label.title = CONSTRUCTIVE_HINTS[key];
    return label;
  };

  /**
   * Галка «Добавить накладки снаружи» в разделе «Накладки».
   *
   * Включена — накладки строятся, их настройки (ширины, отступы, углы,
   * объём, цвет) раскрыты, а материалы накладок входят в спецификацию.
   * Выключена — слоя накладок нет совсем: ни на эскизе, ни в подсказках,
   * ни в расчёте. Настройка общая для системы, как и остальные размеры
   * конструктива, и сохраняется кнопкой «Сохранить изменения конструктива».
   */
  const addOnlaysCheck = () => {
    const chk = el('input', { type: 'checkbox', id: 'chk-add-onlays' });
    chk.checked = sizeOptions().addOnlaysOutside !== false;
    const row = el('label', {
      class: 'constructive-check onlay-enable-check',
      for: 'chk-add-onlays',
      title: CONSTRUCTIVE_HINTS.addOnlaysOutside,
    }, chk, el('span', {}, constructiveLabel('check_addOnlaysOutside', 'Добавить накладки снаружи')));
    chk.addEventListener('change', () => {
      setSizeOptions({ addOnlaysOutside: chk.checked });
      // Перестраиваем панель: раздел «Накладки» раскрывается/сворачивается,
      // пропадают/появляются углы накладок, объём и цвет.
      renderConstructiveGrid();
      renderVisualSettings();
      renderColorSettings();
      renderCanvas();
      recalcCells();
      markConstructiveDirty();
      toast(chk.checked
        ? 'Накладки снаружи включены: настройки раскрыты, материалы войдут в спецификацию — не забудьте сохранить конструктив'
        : 'Накладки снаружи выключены: слой накладок и его материалы убраны из расчёта — не забудьте сохранить конструктив');
    });
    return row;
  };

  for (const g of groups) {
    // Пустой раздел не рисуем
    const keys = g.keys.filter((k) => k in CONSTRUCTIVE_DEFAULTS);
    if (!keys.length) continue;
    const group = el('div', { class: 'constructive-group' });
    group.append(el('div', { class: 'constructive-group-title' },
      constructiveLabel('group_' + g.key, g.title)));
    const onlaysOn = sizeOptions().addOnlaysOutside !== false;
    if (g.key === 'onlay') {
      group.append(addOnlaysCheck());
      // Выключено — настройки накладок свёрнуты: остаётся только галка.
      if (!onlaysOn) { grid.append(group); continue; }
    }
    for (const key of keys) group.append(addField(key));
    grid.append(group);
  }

  // ─── Габарит и площадь ───
  // Не размер профиля, а правило расчёта, поэтому отдельным блоком в конце:
  // среди числовых полей флажок читался бы как ещё один размер.
  //
  // Настройка глобальная: действует на все изделия и на весь заказ, а не на
  // открытое окно. Хранится в constructive_settings рядом с ширинами профилей
  // и сохраняется кнопкой «Сохранить изменения конструктива».
  const sizeGroup = el('div', { class: 'constructive-group' });
  sizeGroup.append(el('div', { class: 'constructive-group-title' },
    constructiveLabel('group_size', 'Габарит и площадь')));

  const check = el('input', { type: 'checkbox', id: 'chk-attach-in-size' });
  check.checked = sizeOptions().attachInSize === true;
  const checkRow = el('label', {
    class: 'constructive-check',
    for: 'chk-attach-in-size',
    title: 'Добор, эркер и соединитель рам выходят за раму. '
      + 'Включите, чтобы габарит и площадь считались по полному выносу — '
      + 'вместе с приставными профилями. Выключено — только по раме. '
      + 'Настройка общая для всех изделий.',
  }, check, el('span', {}, constructiveLabel('check_attachInSize',
    'Учитывать доборы в габарите и площади')));

  check.addEventListener('change', () => {
    // Правило общее, поэтому в схему изделия не пишем: оно живёт в настройках
    // конструктива. Пересчитываем, чтобы чертёж и спецификация сразу
    // показали результат, и помечаем настройки несохранёнными.
    setSizeOptions({ attachInSize: check.checked });
    renderCanvas();
    // Пересчёт, а не renderSpecTable(): тот рисует таблицу контуров и
    // затирает ею спецификацию с ценами. Габарит влияет на стоимость, значит
    // нужен полный пересчёт.
    recalcCells();
    // Габарит в подписи над холстом тоже меняется: с доборами он больше
    updateCanvasCaption();
    markConstructiveDirty();
    toast(check.checked
      ? 'Габарит и площадь считаются с доборами — не забудьте сохранить конструктив'
      : 'Габарит и площадь считаются только по раме — не забудьте сохранить конструктив');
  });
  sizeGroup.append(checkRow);

  grid.append(sizeGroup);

  // ─── Соединение углов ───
  // Как стыкуются детали рамы, створки и их алюминиевых накладок. От этого
  // зависит расход: при прямом угле короткая сторона кольца короче на две
  // ширины встречной детали, при 45° все детали идут на полный размер.
  //
  // Накладки настраиваются отдельно от дерева: это другая деталь и другой
  // материал, её пилят независимо. По умолчанию правила совпадают с деревом,
  // поэтому уже сохранённый конструктив не меняется.
  //
  // Выбор с пиктограммой: по подписи «прямой угол правый» трудно понять, что
  // имеется в виду, а по картинке угла — сразу видно, какая деталь длинная.
  // Настройка общая для всех изделий, как и габарит с площадью.
  const cornerGroup = el('div', { class: 'constructive-group corner-group' });
  cornerGroup.append(el('div', { class: 'constructive-group-title' },
    constructiveLabel('group_corner', 'Соединение углов')));

  /**
   * Пиктограмма угла — контурная, как иконки в заказе.
   *
   * Цвет берётся из кнопки (`currentColor`), поэтому подсветка при наведении
   * и постоянная подсветка выбранного варианта работают одной строкой CSS —
   * как у `.icon-btn`.
   *
   * @param {number} code — код соединения
   * @returns {SVGElement}
   */
  const cornerIcon = (code) => {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.4');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('class', 'corner-icon');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = CORNER_ICON_PATHS[CORNER_JOINTS[code].code] ?? '';
    return svg;
  };

  /**
   * Строка выбора соединения для рамы, створки или их накладок.
   *
   * Кнопки только с пиктограммой: подпись ушла в подсказку при наведении, как
   * у кнопок в списке заказов. Название правила и так повторялось под каждой
   * иконкой и растягивало панель на три строки.
   *
   * Под кнопками — галка «Обрезать по углу» (`cutKey`). Вид угла говорит,
   * КАКАЯ сторона укорачивается, а галка — укорачивать ли вообще. Выключена —
   * все детали идут на полный габарит стороны.
   *
   * Разметка — сетка «подпись | кнопки и галка»: подписи разной длины
   * («Рама», «Накладка створки») выравниваются по правому краю колонки, а
   * галка всегда стоит под кнопками, а не отсчитывается от левого края.
   */
  const cornerRow = (key, cutKey, title, hint) => {
    // Ключ названия строки — по галочке обрезки: она у каждой строки своя и
    // однозначно задаёт деталь. Сигнатуру не расширяем: подпись «Рама» или
    // «Накладка створки» и так уже передаётся параметром.
    const titleKey = {
      cornerCutFrame: 'corner_frame',
      cornerCutSash: 'corner_sash',
      cornerCutFrameOnlay: 'corner_frameOnlay',
      cornerCutSashOnlay: 'corner_sashOnlay',
    }[cutKey] || 'corner_frame';
    const titleText = constructiveLabel(titleKey, title);
    const box = el('div', { class: 'corner-block' });
    box.append(el('div', { class: 'corner-row-title', title: hint }, titleText));
    const body = el('div', { class: 'corner-body' });
    const opts = el('div', { class: 'corner-options', role: 'radiogroup', 'aria-label': titleText });
    for (const code of CORNER_CODES) {
      const info = CORNER_JOINTS[code];
      const selected = cornerOptions()[key] === code;
      const label = info.label + ' — ' + info.hint;
      const btn = el('button', {
        type: 'button',
        class: 'corner-opt' + (selected ? ' active' : ''),
        title: label,
        'aria-label': label,
        'aria-pressed': selected ? 'true' : 'false',
      }, cornerIcon(code));
      btn.addEventListener('click', () => {
        // Правило общее, в схему изделия не пишем — как и габарит с площадью
        setCornerOptions({ [key]: code });
        for (const b of opts.children) {
          const on = b === btn;
          b.classList.toggle('active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
        renderCanvas();
        // Длина деталей меняется — значит меняется и цена. Пересчитываем
        // полностью: renderSpecTable() показал бы таблицу контуров вместо
        // спецификации с материалами.
        recalcCells();
        markConstructiveDirty();
        toast(`Соединение углов (${titleText.toLowerCase()}): ${info.label.toLowerCase()} — не забудьте сохранить конструктив`);
      });
      opts.append(btn);
    }
    body.append(opts);

    // ─── Галка «Обрезать по углу» ───
    const chk = el('input', { type: 'checkbox', id: 'chk-' + cutKey });
    chk.checked = cornerOptions()[cutKey] === true;
    const chkRow = el('label', {
      class: 'constructive-check corner-check',
      for: 'chk-' + cutKey,
      title: 'Деталь укорачивается по длине с двух сторон на ширину встречной — '
        + 'так получается классический прямой угол. Выключено — длина детали '
        + 'равна габариту стороны, без среза.',
    }, chk, el('span', {}, constructiveLabel('check_cornerCut', 'Обрезать по углу')));
    chk.addEventListener('change', () => {
      // Правило общее, поэтому в схему изделия не пишем: оно живёт в
      // настройках конструктива и сохраняется кнопкой «Сохранить».
      setCornerOptions({ [cutKey]: chk.checked });
      renderCanvas();
      // Длина деталей входит в стоимость — нужен полный пересчёт, а не
      // таблица контуров.
      recalcCells();
      markConstructiveDirty();
      toast(chk.checked
        ? `Обрезка по углу (${titleText.toLowerCase()}): включена — не забудьте сохранить конструктив`
        : `Обрезка по углу (${titleText.toLowerCase()}): выключена, длина равна габариту — не забудьте сохранить конструктив`);
    });
    body.append(chkRow);
    box.append(body);
    return box;
  };

  cornerGroup.append(cornerRow('cornerJointFrame', 'cornerCutFrame', 'Рама',
    'Как соединяются углы деревянных профилей рамы. Длинная деталь идёт на полный размер стороны, короткая укорачивается на две ширины встречного профиля.'));
  cornerGroup.append(cornerRow('cornerJointSash', 'cornerCutSash', 'Створка',
    'Как соединяются углы деревянных профилей створки. Правило своё: профиль створки отличается от профиля рамы.'));
  // Накладки — отдельные детали из алюминия, и пилят их независимо от дерева:
  // раму могут запиливать в прямой угол, а накладку — на ус. Поэтому своя пара
  // настроек на каждую. По умолчанию повторяют дерево, чтобы готовая настройка
  // ничего не меняла. При выключенных накладках снаружи их углы не нужны.
  const onlaysShown = sizeOptions().addOnlaysOutside !== false;
  if (onlaysShown) {
    cornerGroup.append(cornerRow('cornerJointFrameOnlay', 'cornerCutFrameOnlay', 'Накладка рамы',
      'Как соединяются углы алюминиевых накладок рамы. Правило своё, не от дерева: накладку пилят отдельно, ширина её 68 мм.'));
    cornerGroup.append(cornerRow('cornerJointSashOnlay', 'cornerCutSashOnlay', 'Накладка створки',
      'Как соединяются углы алюминиевых накладок створки. Правило своё: накладка створки уже рамы, 39 мм.'));
  }

  // ─── Показ контура накладок ───
  // Накладка лежит снаружи, поэтому на виде изнутри её закрывает дерево, и
  // переключение вида угла накладки на эскизе не видно. Галка показывает её
  // штриховым контуром поверх дерева — чертёжной «невидимой линией».
  // По умолчанию выключено: на эскизе видны только видимые детали.
  const outlineChk = el('input', { type: 'checkbox', id: 'chk-onlay-outline' });
  outlineChk.checked = onlayOutlineOptions().showOnlayOutline === true;
  const outlineRow = el('label', {
    class: 'constructive-check corner-outline-check',
    for: 'chk-onlay-outline',
    title: 'Накладка лежит снаружи, поэтому изнутри её закрывает дерево. '
      + 'Включите, чтобы её форма показывалась штриховым контуром поверх дерева — '
      + 'так видно, как сойдутся углы накладок. На расчёт и суммы не влияет.',
  }, outlineChk, el('span', {}, constructiveLabel('check_onlayOutline', 'Показывать контур накладок')));
  outlineChk.addEventListener('change', () => {
    // Настройка отображения: пересчёт изделия не нужен, только перерисовка.
    setOnlayOutlineOptions({ showOnlayOutline: outlineChk.checked });
    renderCanvas();
    markConstructiveDirty();
    toast(outlineChk.checked
      ? 'Контур накладок показан штриховой линией — не забудьте сохранить конструктив'
      : 'Контур накладок скрыт — не забудьте сохранить конструктив');
  });
  // Контур накладок показывать нечего, если самих накладок нет.
  if (onlaysShown) cornerGroup.append(outlineRow);

  grid.append(cornerGroup);
}

let constructiveDirty = false;

/**
 * Палитра слоя: выпадающий список цветов из справочника с образцом.
 * @param {string} title — подпись поля
 * @param {Array} items — [{ref,name,hex}]
 * @param {string} current — выбранное значение
 * @param {Function} onPick — (item) => void
 * @param {Function} [valueOf] — что считать значением пункта (по умолчанию ref)
 */
function colorRow(title, items, current, onPick, valueOf) {
  const val = valueOf || ((it) => it.ref);
  const row = el('label', { class: 'constructive-row' }, el('span', {}, title));
  const wrap = el('span', { class: 'color-pick' });
  const sw = el('span', { class: 'color-swatch' });
  const sel = el('select', { class: 'prop-num' });
  sel.append(el('option', { value: '' }, '— по умолчанию —'));
  for (const it of items) {
    const o = el('option', { value: val(it) }, it.name);
    sel.append(o);
  }
  sel.value = current || '';
  const paint = () => {
    const it = items.find((x) => val(x) === sel.value);
    sw.style.background = it && it.hex ? it.hex : 'transparent';
    sw.classList.toggle('empty', !(it && it.hex));
  };
  paint();
  sel.addEventListener('change', () => {
    paint();
    onPick(items.find((x) => val(x) === sel.value) || null);
  });
  wrap.append(sw, sel);
  row.append(wrap);
  return row;
}

/** Отрисовать блок цветов и текстур слоёв. */
function renderColorSettings() {
  const box = $('#color-settings');
  if (!box) return;
  box.innerHTML = '';
  const pal = state.palettes || { ral: [], sikkens: [], wood: [], textures: [] };
  const apply = () => {
    renderCanvas();
    renderSpecTable();
    markConstructiveDirty();
  };

  // Если сохранённое значение отсутствует в списке (порода переименована,
  // справочник обновлён), добавляем его как отдельный пункт — иначе выбор
  // молча теряется и поле выглядит пустым.
  const withSaved = (items, saved, label) => {
    const list = [...(items || [])];
    if (saved && !list.some((x) => x.ref === saved || x.name === saved)) {
      list.unshift({ ref: saved, name: label + ' (сохранено)', hex: '' });
    }
    return list;
  };

  // Дерево: цвет один на раму, импост, створку и штапик
  box.append(el('div', { class: 'color-group-title' },
    constructiveLabel('group_colorWood', 'Дерево (Sikkens)')));
  // Тона дерева: сначала палитра Sikkens, затем прочие тона из справочника
  const woodItems = withSaved([
    ...(pal.sikkens || []).map((x) => ({ ...x, group: 'Sikkens' })),
    ...(pal.wood || []).map((x) => ({ ...x, group: 'Тона дерева' })),
  ], COLOR_STATE.woodColor, 'Цвет');
  box.append(colorRow(constructiveLabel('color_woodColor', 'Цвет дерева'), woodItems, COLOR_STATE.woodColor, (it) => {
    setColors({ woodColor: it ? it.ref : '', woodHex: it ? it.hex : '' });
    apply();
  }));
  // Текстура хранится названием породы, а не ссылкой: рисунок зависит от породы
  const texItems = withSaved(pal.textures || [], COLOR_STATE.woodTexture, 'Порода');
  box.append(colorRow(constructiveLabel('color_woodTexture', 'Текстура (порода)'), texItems, COLOR_STATE.woodTexture, (it) => {
    setColors({ woodTexture: it ? it.name : '' });
    apply();
  }, (it) => it.name));

  // Накладки: алюминий, палитра RAL. Накладок снаружи нет — цвет не нужен.
  const onlaysShown = sizeOptions().addOnlaysOutside !== false;
  if (onlaysShown) {
    box.append(el('div', { class: 'color-group-title' },
      constructiveLabel('group_colorRal', 'Алюминиевые накладки (RAL)')));
    const ralItems = withSaved(pal.ral || [], COLOR_STATE.onlayColor, 'Цвет');
    box.append(colorRow(constructiveLabel('color_onlayColor', 'Цвет накладок'), ralItems, COLOR_STATE.onlayColor, (it) => {
      setColors({ onlayColor: it ? it.ref : '', onlayHex: it ? it.hex : '' });
      apply();
    }));
  }

  // Превью текущей палитры
  const p = resolvePalette();
  const prev = el('div', { class: 'color-preview' });
  const chips = [['дерево', p.wood], ['штапик', p.woodLight]];
  if (onlaysShown) chips.push(['накладка', p.alu]);
  for (const [label, hex] of chips) {
    const chip = el('span', { class: 'color-chip', title: label + ' ' + hex });
    chip.style.background = hex;
    chip.append(el('em', {}, label));
    prev.append(chip);
  }
  box.append(prev);
}

function markConstructiveDirty() {
  constructiveDirty = true;
  const st = $('#constructive-status');
  if (st) st.textContent = 'Есть несохранённые изменения';
}

/** Подписи ползунков объёма слоёв. */
const VISUAL_LABELS = {
  onlayVolume: 'Глубина градиента',
  onlayShadow: 'Тень под деталью',
  onlayEdge: 'Контур кромки',
  woodVolume: 'Глубина градиента',
  woodShadow: 'Тень под деталью',
  woodEdge: 'Контур кромки',
};

/** Группы ползунков: слой → ключи. */
const VISUAL_GROUPS = [
  { key: 'visualOnlay', title: 'Объём накладок', keys: ['onlayVolume', 'onlayShadow', 'onlayEdge'] },
  { key: 'visualWood', title: 'Объём дерева', keys: ['woodVolume', 'woodShadow', 'woodEdge'] },
];

/** Отрисовать ползунки объёма слоёв. */
function renderVisualSettings() {
  const box = $('#visual-settings');
  if (!box) return;
  box.innerHTML = '';
  const onlaysShown = sizeOptions().addOnlaysOutside !== false;
  for (const group of VISUAL_GROUPS) {
    // Накладок снаружи нет — их объём настраивать нечему.
    if (group.key === 'visualOnlay' && !onlaysShown) continue;
    box.append(el('div', { class: 'color-group-title' },
      constructiveLabel('group_' + group.key, group.title)));
    for (const key of group.keys) {
      if (!(key in VISUAL_DEFAULTS)) continue;
      const [lo, hi, step] = VISUAL_RANGE[key];
      const row = el('label', { class: 'constructive-row visual-row' });
      const name = el('span', {}, constructiveLabel('visual_' + key, VISUAL_LABELS[key] || key));
      const val = el('span', { class: 'visual-value' }, Number(VISUAL_STATE[key]).toFixed(2));
      const inp = el('input', {
        type: 'range', min: String(lo), max: String(hi), step: String(step),
        value: String(VISUAL_STATE[key]), 'data-visual': key, class: 'visual-range',
      });
      // Перестроение сразу при движении ползунка, без кнопок подтверждения
      inp.addEventListener('input', () => {
        setVisual({ [key]: inp.value });
        val.textContent = Number(VISUAL_STATE[key]).toFixed(2);
        renderCanvas();
        markConstructiveDirty();
      });
      // Двойной клик по названию — вернуть этот параметр к значению по умолчанию
      name.addEventListener('dblclick', (e) => {
        e.preventDefault();
        setVisual({ [key]: VISUAL_DEFAULTS[key] });
        inp.value = String(VISUAL_STATE[key]);
        val.textContent = Number(VISUAL_STATE[key]).toFixed(2);
        renderCanvas();
        markConstructiveDirty();
      });
      name.title = 'Двойной клик — значение по умолчанию';
      row.append(name, inp, val);
      box.append(row);
    }
  }
  // Кнопка сброса всех ползунков
  const reset = el('button', { class: 'ghost visual-reset' }, 'Объём по умолчанию');
  reset.addEventListener('click', () => {
    resetVisual();
    renderVisualSettings();
    renderCanvas();
    markConstructiveDirty();
  });
  box.append(reset);
}

/**
 * Группы названий для окна «Названия настроек»: раздел → его поля.
 * Собирается по тем же константам, что и панель конструктива, чтобы новое
 * поле не пришлось добавлять в окно отдельно.
 *
 * @returns {{key:string, title:string, items:[string,string][]}[]}
 */
function constructiveLabelGroups() {
  const groups = CONSTRUCTIVE_GROUPS.map((g) => ({
    key: g.key,
    title: g.title,
    items: [
      ...g.keys.map((k) => [k, CONSTRUCTIVE_LABELS[k] ?? k]),
      // Галка «Добавить накладки снаружи» живёт в разделе «Накладки»,
      // поэтому её название тоже можно переименовать.
      ...(g.key === 'onlay' ? [['check_addOnlaysOutside', 'Добавить накладки снаружи']] : []),
    ],
  }));
  const shown = new Set(CONSTRUCTIVE_GROUPS.flatMap((g) => g.keys));
  const rest = Object.keys(CONSTRUCTIVE_DEFAULTS).filter((k) => !shown.has(k) && !HIDDEN_CONSTRUCTIVE_KEYS.has(k));
  if (rest.length) {
    groups.push({ key: 'other', title: 'Прочее', items: rest.map((k) => [k, CONSTRUCTIVE_LABELS[k] ?? k]) });
  }
  groups.push({
    key: 'size',
    title: 'Габарит и площадь',
    items: [['check_attachInSize', 'Учитывать доборы в габарите и площади']],
  });
  groups.push({
    key: 'corner',
    title: 'Соединение углов',
    items: [
      ['corner_frame', 'Рама'],
      ['corner_sash', 'Створка'],
      ['corner_frameOnlay', 'Накладка рамы'],
      ['corner_sashOnlay', 'Накладка створки'],
      ['check_cornerCut', 'Обрезать по углу'],
      ['check_onlayOutline', 'Показывать контур накладок'],
    ],
  });
  for (const g of VISUAL_GROUPS) {
    groups.push({
      key: g.key,
      title: g.title,
      items: g.keys.map((k) => ['visual_' + k, VISUAL_LABELS[k] ?? k]),
    });
  }
  groups.push({
    key: 'colorWood',
    title: 'Дерево (Sikkens)',
    items: [
      ['color_woodColor', 'Цвет дерева'],
      ['color_woodTexture', 'Текстура (порода)'],
    ],
  });
  groups.push({
    key: 'colorRal',
    title: 'Алюминиевые накладки (RAL)',
    items: [['color_onlayColor', 'Цвет накладок']],
  });
  return groups;
}

/**
 * Окно «Названия настроек конструктива».
 *
 * Названия — часть настроек системы: у ПВХ и дерева одни и те же поля могут
 * называться по-разному. Правим здесь, а не в панели: в узкой колонке
 * конструктива четыре десятка текстовых полей не помещаются. Пустое поле —
 * подпись по умолчанию; «Сбросить названия» очищает все поля. «Сохранить»
 * сразу записывает конструктив целиком (размеры, цвета, названия), поэтому
 * нести изменения в основную кнопку не нужно.
 */
function openConstructiveLabels() {
  if (!state.builder.systemRef) {
    toast('Сначала выберите систему', true);
    return;
  }
  const prev = document.getElementById('constructive-labels-modal');
  if (prev) prev.remove();

  const systemName = state.builder.systemName || state.builder.systemRef;
  const overlay = el('div', { id: 'constructive-labels-modal', class: 'pick-overlay' });
  const box = el('div', { class: 'pick-box labels-box' });
  const head = el('div', { class: 'pick-head' },
    el('span', { class: 'pick-title' }, 'Названия настроек конструктива'),
    el('button', { type: 'button', class: 'pick-close', title: 'Закрыть' }, '×'));
  box.append(head);
  box.append(el('div', { class: 'pick-sub' },
    `Система «${systemName}». Пустое поле — название по умолчанию; `
    + 'названия хранятся у каждой системы свои.'));

  const body = el('div', { class: 'labels-body' });
  const inputs = [];
  for (const group of constructiveLabelGroups()) {
    const sec = el('div', { class: 'labels-section' });
    const groupKey = 'group_' + group.key;
    const groupInput = el('input', {
      type: 'text', class: 'labels-input labels-group-input', maxlength: '120',
      value: state.constructiveLabels?.[groupKey] || '',
      placeholder: group.title,
      'aria-label': 'Название раздела: ' + group.title,
    });
    inputs.push({ key: groupKey, input: groupInput, def: group.title });
    sec.append(el('label', { class: 'labels-row labels-group-row' },
      el('span', { class: 'labels-default' }, 'Название раздела'), groupInput));
    for (const [key, def] of group.items) {
      const inp = el('input', {
        type: 'text', class: 'labels-input', maxlength: '120',
        value: state.constructiveLabels?.[key] || '',
        placeholder: 'по умолчанию',
        'aria-label': def,
      });
      inp.title = 'По умолчанию: ' + def;
      inputs.push({ key, input: inp, def });
      sec.append(el('label', { class: 'labels-row' },
        el('span', { class: 'labels-default' }, def), inp));
    }
    body.append(sec);
  }
  box.append(body);

  const resetBtn = el('button', { type: 'button', class: 'ghost' }, 'Сбросить названия');
  const cancelBtn = el('button', { type: 'button', class: 'ghost' }, 'Отмена');
  const saveBtn = el('button', { type: 'button', class: 'primary' }, 'Сохранить');
  resetBtn.addEventListener('click', () => {
    for (const { input } of inputs) input.value = '';
  });
  box.append(el('div', { class: 'labels-actions' },
    resetBtn, el('span', { class: 'labels-spacer' }), cancelBtn, saveBtn));

  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onEsc);
  };
  const onEsc = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onEsc);
  head.querySelector('.pick-close').addEventListener('click', close);
  cancelBtn.addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  saveBtn.addEventListener('click', async () => {
    const labels = {};
    for (const { key, input, def } of inputs) {
      const text = input.value.replace(/\s+/g, ' ').trim();
      // Совпадает с исходным — не храним: тогда будущая правка подписи по
      // умолчанию подхватится сама.
      if (text && text !== def) labels[key] = text.slice(0, 120);
    }
    state.constructiveLabels = labels;
    close();
    renderConstructiveGrid();
    renderVisualSettings();
    renderColorSettings();
    markConstructiveDirty();
    // Сохраняем сразу: окно — самостоятельная правка названий, и возвращаться
    // к основной кнопке «Сохранить изменения конструктива» не нужно.
    await saveConstructive();
  });

  overlay.append(box);
  document.body.append(overlay);
  setTimeout(() => inputs[0]?.input.focus(), 30);
}

/** Загрузить размеры конструктива и цвета слоёв с сервера (если сохранены). */
/**
 * Вернуть настройки конструктива к дефолтам движка.
 *
 * Нужен перед загрузкой настроек системы: `setConstructive` и родственные
 * функции обновляют только пришедшие ключи, поэтому без сброса значения
 * одной системы доставались бы следующей.
 */
function resetConstructiveState() {
  resetConstructive();
  resetVisual();
  resetSizeOptions();
  resetCornerOptions();
  resetOnlayOutlineOptions();
  resetColors();
  state.constructiveLabels = {};
}

/**
 * Применить набор настроек конструктива «ключ → число» к движку.
 *
 * Настройки одной системы лежат в одной таблице, но движок держит их в
 * нескольких независимых состояниях: размеры профилей, множители объёма,
 * правила габарита, соединение углов и показ контура накладок. Разбирать
 * набор по состояниям приходится в двух местах — при загрузке системы и при
 * отрисовке эскиза позиции заказа, у которой своя система. Поэтому разбор
 * вынесен сюда, чтобы оба пути применяли настройки одинаково.
 *
 * @param {object} values — значения из constructive_settings, ключ → число
 */
function applyConstructiveValues(values) {
  // Множители объёма — числа в той же таблице, но отдельное состояние.
  const visual = {};
  const dims = {};
  const size = {};
  const corners = {};
  const outline = {};
  for (const [k, v] of Object.entries(values || {})) {
    if (k in VISUAL_DEFAULTS) visual[k] = v;
    else if (k in SIZE_DEFAULTS) size[k] = v;
    else if (k in CORNER_DEFAULTS) corners[k] = v;
    else if (k in ONLAY_OUTLINE_DEFAULTS) outline[k] = v;
    else dims[k] = v;
  }
  if (Object.keys(dims).length) setConstructive(dims);
  if (Object.keys(visual).length) setVisual(visual);
  if (Object.keys(size).length) setSizeOptions(size);
  if (Object.keys(corners).length) setCornerOptions(corners);
  if (Object.keys(outline).length) setOnlayOutlineOptions(outline);
}

async function loadConstructive(systemId = null) {
  // Сброс до запроса: иначе значения протекают между системами (set… обновляет
  // только пришедшие ключи), а при ошибке движок остался бы на чужой системе.
  resetConstructiveState();
  try {
    // Без параметра сервер отдаёт систему по умолчанию.
    const qs = systemId ? `?system=${encodeURIComponent(systemId)}` : '';
    const data = await api('/api/constructive' + qs);
    applyConstructiveValues(data.values || {});
    if (data.colors && Object.keys(data.colors).length) setColors(data.colors);
    state.constructiveLabels = (data.labels && typeof data.labels === 'object') ? data.labels : {};
  } catch {
    // нет сохранённых значений — остаются значения по умолчанию
  }
  // Палитры цветов: у каждой системы свой набор (в ПВХ породы дерева не нужны)
  try {
    const pq = systemId ? `?system=${encodeURIComponent(systemId)}` : '';
    state.palettes = await api('/api/palettes' + pq);
  } catch {
    state.palettes = { ral: [], sikkens: [], wood: [], textures: [] };
  }
  renderConstructiveGrid();
  renderVisualSettings();
  renderColorSettings();
}

async function saveConstructive() {
  const st = $('#constructive-status');
  try {
    // Система обязательна: без неё сервер записал бы правку в систему по
    // умолчанию, и правка ПВХ незаметно меняла бы дерево.
    const systemId = state.builder.systemRef;
    if (!systemId) throw new Error('система не выбрана');
    const res = await api('/api/constructive', {
      method: 'PUT',
      body: {
        system: systemId,
        // Размеры и множители объёма — числа в одной таблице;
        // цвета и текстура — текст, отдельным блоком.
        values: {
          ...PROFILE_WIDTHS, ...visualValues(), ...sizeOptions(), ...cornerOptions(),
          ...onlayOutlineOptions(),
        },
        colors: { ...COLOR_STATE },
        // Названия настроек уходят вместе с размерами и цветами.
        labels: { ...state.constructiveLabels },
      },
    });
    constructiveDirty = false;
    if (st) st.textContent = 'Сохранено';
    // Сервер пересчитывает черновики только этой системы: размеры входят в
    // расчёт, суммы в открытых заказах меняются сами.
    const n = res?.recalc?.updated;
    const sysName = state.builder.systemName || systemId;
    toast(n
      ? `Конструктив «${sysName}» сохранён, пересчитано заказов: ${n}`
      : `Конструктив «${sysName}» сохранён`);
    if (n) {
      loadOrders().catch(() => {});
      const open = state.orderDetail;
      if (open) {
        api(`/api/orders/${encodeURIComponent(open.number)}`)
          .then((data) => { if (data?.order) renderOrderDetail(data.order); })
          .catch(() => {});
      }
    }
    // Текущее изделие считалось по прежним настройкам конструктива: сервер
    // применяет их из базы, а не из полей панели. После сохранения пересчёт
    // подтягивает новые размеры (стекло, профили, итог) без перезагрузки.
    recalcCells();
  } catch (e) {
    if (st) st.textContent = 'Не сохранено: ' + e.message;
    toast('Не удалось сохранить: ' + e.message, true);
  }
}

/** Подставить правила соединений и материалы по умолчанию в только что созданную схему. */
function attachSchemaDefaults(sch) {
  window.__builder = state.builder;
  if (!sch) return sch;
  // Старые схемы могли сохраниться с растянутыми полостями: прежний
  // resizeSchema масштабировал и полость, и импост, из-за чего зазор между
  // ними рос вместе с габаритом. Пересобираем размеры полостей от осей
  // импостов — операция идемпотентна и не трогает схему, которая уже верна.
  rebuildContourSizes(sch);
  // Спецификации элементов в старых схемах лежат под числовыми номерами.
  // Номер выдаётся при сборке геометрии и может смениться после правки окна —
  // переносим их на устойчивый смысловой ключ, пока номера актуальны.
  migrateElementSpecs(sch);
  if (state.cnnRules) sch.cnnRules = state.cnnRules;
  if (state.defaultMaterials) {
    sch.defaultMaterials = state.defaultMaterials;
    const dm = state.defaultMaterials;
    for (const c of sch.coordinates || []) {
      if (c.elm_type === 'Импост' && !c.nom) c.nom = dm.mullion ?? null;
    }
    for (const e of sch.allElements || []) {
      if (e.nom) continue;
      if (e.elm_type === 'Рама') e.nom = dm.frame ?? null;
      else if (e.elm_type === 'Створка') e.nom = dm.sash ?? null;
    }
  }
  return sch;
}

function recalcCells() {
  if (state.builder.schema && state.cnnRules) state.builder.schema.cnnRules = state.cnnRules;
  if (state.builder.schema && state.defaultMaterials) {
    const sch = state.builder.schema;
    sch.defaultMaterials = state.defaultMaterials;
    // Существующие импосты и элементы получают номенклатуру по умолчанию
    const dm = state.defaultMaterials;
    for (const c of sch.coordinates || []) {
      if (c.elm_type === 'Импост' && !c.nom) c.nom = dm.mullion ?? null;
    }
    for (const e of sch.allElements || []) {
      if (e.nom) continue;
      if (e.elm_type === 'Рама') e.nom = dm.frame ?? null;
      else if (e.elm_type === 'Створка') e.nom = dm.sash ?? null;
    }
  }
  window.__builder = state.builder;
  // Габарит берём из схемы: в правом меню размеры только показываются,
  // правятся они на эскизе двойным щелчком по размерной надписи.
  const W = Math.round(state.builder.schema ? state.builder.schema.width : 1400);
  const H = Math.round(state.builder.schema ? state.builder.schema.height : 1400);

  if (!state.builder.schema) {
    state.builder.schema = attachSchemaDefaults(createSchema(W, H));
  } else if (state.builder.schema.width !== W || state.builder.schema.height !== H) {
    resizeSchema(state.builder.schema, W, H);
  }

  state.builder.width = W;
  state.builder.height = H;

  renderContourTree();
  renderSpecTable();
  renderCanvas();
  renderElementProps();
  updateCanvasCaption();
  updateIndicators();
  updateUndoButtons();
  scheduleCalc();
}

/**
 * Габарит изделия в сборе — с приставными профилями или без.
 *
 * Правило общее для всей программы: если в конструктиве включена галочка
 * «Учитывать доборы в габарите и площади», приставные профили входят в
 * габарит. Считается той же функцией, что и на сервере (attachmentsBounds),
 * поэтому подпись над холстом и размер позиции в заказе не расходятся.
 *
 * @param {Object} schema
 * @returns {{width:number, height:number}}
 */
function productOuter(schema) {
  if (!schema) return { width: 0, height: 0 };
  if (sizeOptions().attachInSize !== true) {
    return { width: Math.round(schema.width), height: Math.round(schema.height) };
  }
  const box = attachmentsBounds(schema);
  return {
    width: Math.round(box.x2 - box.x1),
    height: Math.round(box.y2 - box.y1),
  };
}

/** Подпись над холстом: название системы и габарит. */
function updateCanvasCaption() {
  const box = $('#canvas-caption');
  if (!box) return;
  const schema = state.builder.schema;
  const sysName = state.builder.systemName || '';
  const nameEl = $('#tb-system-name');
  if (schema) {
    const outer = productOuter(schema);
    const dim = outer.width + ' × ' + outer.height;
    box.textContent = (sysName && sysName !== '—' ? sysName + ' · ' : '') + dim;
    if (nameEl) nameEl.textContent = sysName || 'Система не выбрана';
  }
}

/**
 * Ошибки фурнитуры: размер или вес створки вне пределов текущей фурнитуры.
 *
 * Считает их сервер при развороте состава: у пресета хранятся допустимые
 * длины сторон (`open_tunes`) и предел веса (`flap_weight_max`). Клиент только
 * показывает готовые сообщения — иначе проверка разошлась бы с расчётом.
 *
 * @param {number|null} [cnstr] — номер контура; null — все створки изделия
 * @returns {object[]}
 */
function furnProblemsOf(cnstr = null) {
  const list = state.builder.lastSpecWarnings || [];
  return list.filter((p) => {
    if (!p || !FURN_ERROR_CODES.has(String(p.code ?? ''))) return false;
    if (cnstr == null) return true;
    return Number(p.cnstr) === Number(cnstr);
  });
}

/** Коды предупреждений расчёта, которые считаем ошибкой подбора фурнитуры. */
const FURN_ERROR_CODES = new Set([
  'furn_width_exceeded',
  'furn_height_exceeded',
  'furn_width_too_small',
  'furn_height_too_small',
  'furn_weight_exceeded',
  'furn_open_tune',
  'furn_preset_missing',
  'furn_set_missing',
  'furn_contour_empty',
]);

/**
 * Отпечаток текущего набора ошибок фурнитуры.
 *
 * Нужен, чтобы не перерисовывать свойства створки на каждый пересчёт: расчёт
 * идёт после любого изменения размера, и перерисовка сбрасывала бы фокус в
 * полях. Перерисовываем только когда набор ошибок реально изменился.
 *
 * @returns {string}
 */
function furnErrorSignature() {
  return furnProblemsOf().map((p) => `${p.code}:${p.cnstr ?? ''}:${p.message}`).join('|');
}

/**
 * Тексты ошибок изделия.
 *
 * Раньше здесь был только счётчик для подсказки, а в панели висела плашка
 * «Есть ошибки». По ней нельзя было понять, что именно сломано: приходилось
 * лезть в спецификацию и догадываться. Теперь собираем готовые фразы —
 * у серверных предупреждений они уже человеческие, локальные проверки
 * формулируем сами.
 *
 * @returns {string[]} по одной фразе на ошибку, без повторов
 */
function errorMessagesOf() {
  const schema = state.builder.schema;
  if (!schema) return [];
  const geo = buildGeometry(schema);
  const out = [];

  // Полость схлопнулась — окно уже собственных профилей
  for (const l of geo.contours) {
    const w = Math.round(l.x2 - l.x1);
    const h = Math.round(l.y2 - l.y1);
    if (w < 10 || h < 10) out.push(`Полость контура ${l.cnstr} схлопнулась: ${w}×${h} мм`);
  }

  // Полость без заполнения: стекло не поставится, считать нечего
  for (const l of geo.contours) {
    if (!geo.glasses.some((g) => g.cnstr === l.cnstr)) {
      out.push(`В полости контура ${l.cnstr} не выбрано заполнение`);
    }
  }

  // Листы, которые не поместились в полость
  const dropped = geo.dropped || [];
  if (dropped.length) {
    const list = dropped.map((l) => l.cnstr).filter((v) => v != null);
    out.push(list.length
      ? `Не поместились листы контуров ${[...new Set(list)].join(', ')}`
      : `Не поместилось листов: ${dropped.length}`);
  }

  // Штапик не влезает в узкую полость — это ошибка конструктива, а не мелочь
  for (const w of (geo.warnings || [])) {
    if (w.code === 'shtapik-no-fit') out.push(`Штапик не помещается: ${w.message}`);
  }

  // Фурнитура не подходит створке: размер, вес, направление открывания
  for (const p of furnProblemsOf()) out.push(p.message);

  return [...new Set(out)];
}

/** Индикаторы «Есть наклонные элементы» и список ошибок изделия. */
function updateIndicators() {
  const schema = state.builder.schema;
  const sloped = $('#ind-sloped');
  const errors = $('#ind-errors');
  if (!schema) return;

  const elms = schema.allElements || schema.coordinates || [];
  const hasSloped = elms.some((e) => {
    const a1 = Number(e.alp1 ?? e.angle ?? 90);
    const a2 = Number(e.alp2 ?? e.angle ?? 90);
    return (a1 && a1 !== 90) || (a2 && a2 !== 90);
  });
  if (sloped) sloped.hidden = !hasSloped;

  if (!errors) return;
  const messages = errorMessagesOf();
  errors.hidden = messages.length === 0;
  errors.replaceChildren();
  if (!messages.length) return;

  // Заголовок отличает ошибки от подсказки «наклонные элементы» рядом
  errors.append(el('div', { class: 'ind-errors-head' },
    messages.length === 1 ? 'Ошибка' : `Ошибки (${messages.length})`));

  // Показываем все фразы: их обычно одна-две, а скрытая ошибка хуже длинной
  // панели. Ограничение по высоте со своей прокруткой — на случай десятка.
  const list = el('ul', { class: 'ind-errors-list' });
  for (const m of messages) list.append(el('li', {}, m));
  errors.append(list);
  // Полный текст в подсказке — если список всё же обрезан по высоте
  errors.title = messages.join('\n');
}

/** Совместимость со старым именем */
function rebuildCells() { recalcCells(); }

/** Добавить импост в выбранный контур (или в корень) */
/**
 * Добавить импост — ввод позиции без модальных диалогов.
 *
 * prompt() блокирует поток и в headless-браузере вешает страницу,
 * поэтому позиция вводится прямо в панели «Конструкции».
 */
function addImpost(dir) {
  const schema = state.builder.schema;
  if (!schema) return;

  // Целевой контур: выбранный, иначе корень
  const targetCnstr = state.builder.selectedCnstr || rootContour(schema).cnstr;
  const target = schema.constructions.find((c) => c.cnstr === targetCnstr);
  if (!target) return;

  showImpostInput(targetCnstr, dir);
}

/** Показать инлайн-ввод позиции импоста */
function showImpostInput(cnstr, dir) {
  const schema = state.builder.schema;
  const target = schema.constructions.find((c) => c.cnstr === cnstr);
  if (!target) return;

  const size = dir === 'v' ? target.x : target.y;
  const box = $('#constructions-tree');
  const host = $('#impost-input-host');
  if (!box || !host) return;

  host.replaceChildren();

  const wrap = el('div', { class: 'impost-form' });
  wrap.append(el('div', { class: 'impost-form-title' },
    `Импост ${dir === 'v' ? 'вертикальный' : 'горизонтальный'}`,
    el('span', { class: 'prop-hint' }, ` контур ${Math.round(size)} мм`)));
  const inp = el('input', {
    type: 'number',
    class: 'prop-num',
    value: String(Math.round(size / 2)),
    min: '1',
    max: String(Math.round(size) - 1),
    step: '10',
  });
  const err = el('div', { class: 'prop-hint danger' }, '');

  const apply = () => {
    const pos = Number(inp.value);
    if (!Number.isFinite(pos) || pos <= 0 || pos >= size) {
      err.textContent = `Введите от 1 до ${Math.round(size) - 1} мм`;
      return;
    }
    // Минимальный размер полости: 300 мм (как в серверной валидации).
    // Учитываем толщину импоста, чтобы половинки не оказались слишком узкими.
    const MIN = 300;
    const impW = 118;
    if (pos < MIN || size - pos - impW < MIN) {
      err.textContent = `Слишком узко: каждая часть должна быть ≥ ${MIN} мм `
        + `(доступно ${Math.round(size - impW)} мм)`;
      return;
    }
    try {
      splitContour(schema, cnstr, dir, pos);
      state.builder.selectedCnstr = null;
      host.replaceChildren();
      recalcCells();
    } catch (e) {
      err.textContent = e.message;
    }
  };

  const row = el('div', { class: 'impost-form-row' });
  row.append(el('span', { class: 'prop-hint' }, dir === 'v' ? 'от левого края' : 'от нижнего края'));
  row.append(inp);
  row.append(el('span', { class: 'prop-hint' }, 'мм'));
  wrap.append(row);

  const btns = el('div', { class: 'actions' });
  btns.append(el('button', { class: 'primary', onclick: apply }, 'Добавить'));
  btns.append(el('button', { class: 'ghost', onclick: () => host.replaceChildren() }, 'Отмена'));
  wrap.append(btns);
  wrap.append(err);

  host.replaceChildren(wrap);
  inp.focus();
  inp.select();
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); apply(); }
    if (e.key === 'Escape') { e.preventDefault(); host.replaceChildren(); }
  });
}

/** Удалить контур (и его потомков) */
function removeContour(cnstr) {
  const schema = state.builder.schema;
  if (!schema) return;
  if (cnstr === rootContour(schema).cnstr) {
    toast('Нельзя удалить раму изделия', true);
    return;
  }
  // Собираем всё поддерево
  const doomed = new Set([cnstr]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const c of schema.constructions) {
      if (doomed.has(c.parent) && !doomed.has(c.cnstr)) {
        doomed.add(c.cnstr);
        changed = true;
      }
    }
  }
  schema.constructions = schema.constructions.filter((c) => !doomed.has(c.cnstr));
  schema.coordinates = schema.coordinates.filter((c) => !doomed.has(c.cnstr));
  if (doomed.has(state.builder.selectedCnstr)) state.builder.selectedCnstr = null;
  recalcCells();
}

/** Переключить створку у контура */
function toggleContourSash(cnstr) {
  const schema = state.builder.schema;
  if (!schema) return;
  try {
    toggleSash(schema, cnstr);
    recalcCells();
  } catch (e) {
    toast(e.message, true);
  }
}

/** Выбрать контур */
function selectCell(cnstr) {
  state.builder.selectedCnstr = cnstr;
  renderContourTree();
  renderElementProps();
  renderSashProps();
  renderCanvas();

  // Как в гайде: клик по створке открывает «Свойства створки»,
  // по остальному — «Свойства элемента».
  const schema = state.builder.schema;
  if (schema && cnstr) {
    const isSash = isSashContour(schema, cnstr);
    const onOnlay = isOnlayOnlyContour(schema, cnstr);
    if (isSash && !onOnlay) switchPropsTab('sash');
    else if (!onOnlay) switchPropsTab('element');
  }
}

/** Рендер Canvas — через движок схемы */
/** Хотзоны соединений и накладок в пикселях холста. */
function buildHitItems(t, sch) {
  const out = [];
  if (!t || !sch) return out;
  const geo = t.view === 'outside' ? mirrorGeo(buildGeometry(sch), sch.width) : buildGeometry(sch);
  const hidden = hiddenSet(sch);
  const X = (x) => t.ox + x * t.scale;
  const Y = (y) => t.oy - y * t.scale;
  // Скрытые элементы не выбираются: их нет на чертеже.
  // Удалённые элементы не выбираются: их нет на чертеже.
  const shown = (item) => !item || !item._key
    || (!hidden.has(item._key) && !item._removed);
  // Полигон в координатах холста — для точного попадания по фигуре
  const polyOf = (item) => {
    if (item.poly) return item.poly.map(([px, py]) => [X(px), Y(py)]);
    const xs = [X(Math.min(item.x1, item.x2)), X(Math.max(item.x1, item.x2))];
    const ys = [Y(Math.min(item.y1, item.y2)), Y(Math.max(item.y1, item.y2))];
    return [[xs[0], ys[0]], [xs[1], ys[0]], [xs[1], ys[1]], [xs[0], ys[1]]];
  };
  // Прямоугольник хотзоны из полигона
  const boxOf = (poly) => {
    const xs = poly.map((p) => p[0]);
    const ys = poly.map((p) => p[1]);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  };

  for (const c of geo.connections || []) {
    if (c.x == null || !shown(c)) continue;
    out.push({ kind: 'connection', x: X(c.x), y: Y(c.y), w: 0, h: 0, key: c._key, data: c });
  }

  // ─── Заполнения (стёкла) — выбираются как полигон
  for (const g of geo.glasses || []) {
    if (!shown(g)) continue;
    const poly = polyOf(g);
    out.push({ kind: 'glass', ...boxOf(poly), poly, key: g._key, data: g });
  }

  // ─── Штапик — отдельная деталь, полигон
  for (const sh of geo.shtapik || []) {
    if (sh.view && sh.view !== 'inside') continue;
    if (!shown(sh)) continue;
    const poly = polyOf(sh);
    out.push({ kind: 'shtapik', ...boxOf(poly), poly, key: sh._key, data: sh });
  }

  // ─── Раскладка внутри стеклопакета
  for (const g of geo.glasses || []) {
    if (!shown(g)) continue;
    (g.muntins || []).forEach((m, mi) => {
      const key = `muntin:${g.cnstr}:${mi}`;
      if (hidden.has(key) || m._removed) return;
      const x1 = X(Math.min(m.x1, m.x2)), x2 = X(Math.max(m.x1, m.x2));
      const y1 = Y(Math.min(m.y1, m.y2)), y2 = Y(Math.max(m.y1, m.y2));
      // Линия тонкая: даём допуск 4 px, иначе в неё не попасть
      const pad = 4;
      out.push({ kind: 'muntin', x: Math.min(x1, x2) - pad, y: Math.min(y1, y2) - pad,
        w: Math.abs(x2 - x1) + pad * 2, h: Math.abs(y2 - y1) + pad * 2, key, data: { ...m, cnstr: g.cnstr, index: mi } });
    });
  }

  // ─── Профили рамы: 4 детали кольца по правилу соединения углов.
  //
  // Раньше здесь стояли жёсткие полосы по периметру шириной профиля: хотзона
  // всегда занимала полную сторону, как бы ни был запилен угол. Из-за этого
  // при смене соединения (прямой правый / левый / 45°) и при включённой
  // обрезке картинка менялась, а зона наведения оставалась прежней.
  // Теперь прямоугольники берём из ringRects — та же функция, что рисует
  // кольцо, поэтому хотзона совпадает с деталью на эскизе.
  const W = sch.width, H = sch.height;
  const co = cornerOptions();
  // На виде снаружи геометрия уже отражена по X, поэтому своя ширина правой
  // стороны встаёт слева, а левой — справа. Иначе хотзона разошлась бы с
  // нарисованной деталью.
  const hitSideW = (kind) => {
    const w = sideWidths(kind);
    return t.view === 'outside' ? { ...w, left: w.right, right: w.left } : w;
  };
  // На виде снаружи сторона экрана зеркальна физической: «Лев» на экране —
  // это физическая «Прав». Ширины уже зеркалированы hitSideW, поэтому профиль
  // ищем по физической стороне.
  const viewPos = (pos) => (t.view === 'outside'
    ? (pos === 'Лев' ? 'Прав' : pos === 'Прав' ? 'Лев' : pos)
    : pos);
  const frameRects = ringRects({ x1: 0, y1: 0, x2: W, y2: H },
    hitSideW('frame'), co.cornerJointFrame, co.cornerCutFrame);
  for (const pos of ['Лев', 'Прав', 'Верх', 'Низ']) {
    const q = frameRects[pos];
    const physPos = viewPos(pos);
    const prof = (geo.profiles || []).find((p) => p.elm_type === 'Рама' && p.pos === physPos);
    if (prof && !shown(prof)) continue;
    out.push({ kind: 'profile', x: Math.min(X(q.x), X(q.x + q.w)), y: Math.min(Y(q.y), Y(q.y + q.h)),
      w: Math.abs(q.w * t.scale), h: Math.abs(q.h * t.scale),
      key: prof ? prof._key : `profile:Рама:${pos}`,
      // Сам элемент геометрии — из него подсказка берёт номер, материал и длину
      data: prof || { elm_type: 'Рама', pos: physPos } });
  }

  // ─── Профили створок: по 4 детали кольца на створку, по её правилу углов
  for (const leaf of geo.contours || []) {
    if (leaf.kind !== KIND_SASH) continue;
    const sashRects = ringRects({ x1: leaf.x1, y1: leaf.y1, x2: leaf.x2, y2: leaf.y2 },
      hitSideW('sash'), co.cornerJointSash, co.cornerCutSash);
    for (const pos of ['Лев', 'Прав', 'Верх', 'Низ']) {
      const q = sashRects[pos];
      const physPos = viewPos(pos);
      const prof = (geo.profiles || []).find((p) => p.elm_type === 'Створка'
        && p.pos === physPos && p.cnstr === leaf.cnstr);
      if (prof && !shown(prof)) continue;
      out.push({ kind: 'profile', x: Math.min(X(q.x), X(q.x + q.w)), y: Math.min(Y(q.y), Y(q.y + q.h)),
        w: Math.abs(q.w * t.scale), h: Math.abs(q.h * t.scale),
        key: prof ? prof._key : `profile:Створка:${leaf.cnstr}:${pos}`,
        data: prof || { elm_type: 'Створка', pos: physPos, cnstr: leaf.cnstr } });
    }
  }

  // ─── Импосты: кликабельная полоса по оси, шириной профиля импоста.
  // Без этого клик по импосту не даёт hit и пункт «Удалить импост» не появляется.
  const impW = (geo.imposts && geo.imposts.length && PROFILE_WIDTHS.impost) || 80;
  for (const imp of geo.imposts || []) {
    if (!shown(imp)) continue;
    const vert = Math.abs(imp.x1 - imp.x2) < 2;
    // Данные элемента целиком: подсказке нужны номер, материал и длина.
    // pos/splitOf оставлены для меню и удаления импоста.
    const impData = {
      ...imp,
      dir: vert ? 'v' : 'h',
      pos: vert ? imp.x1 : imp.y1,
      splitOf: imp.splitOf ?? null,
    };
    if (vert) {
      const a1 = Math.min(imp.y1, imp.y2), a2 = Math.max(imp.y1, imp.y2);
      out.push({
        kind: 'impost',
        x: X(imp.x1 - impW / 2), y: Y(a2),
        w: impW * t.scale, h: (a2 - a1) * t.scale,
        key: imp._key,
        data: impData,
      });
    } else {
      const a1 = Math.min(imp.x1, imp.x2), a2 = Math.max(imp.x1, imp.x2);
      out.push({
        kind: 'impost',
        x: X(a1), y: Y(imp.y1 + impW / 2),
        w: (a2 - a1) * t.scale, h: impW * t.scale,
        key: imp._key,
        data: impData,
      });
    }
  }
  // ─── Накладки: хотзоны берём из отрисовки (drawSchema), потому что полоса
  // смещена от оси элемента и имеет свою ширину профиля. Здесь только
  // отбрасываем скрытые.
  //
  // Порядок обратный отрисовке: сверху лежит нарисованная последней, она и
  // должна выбираться первой. Иначе клик по стыку рамы и створки давал бы
  // створку, которая визуально уходит под раму.
  const onlayHits = [];
  for (const h of t.hits || []) {
    if (h.kind !== 'onlay' || !h.data) continue;
    if (!shown(h.data)) continue;
    onlayHits.push({ kind: 'onlay', x: h.x, y: h.y, w: h.w, h: h.h, poly: h.poly,
      key: h.data._key, data: h.data });
  }
  for (let i = onlayHits.length - 1; i >= 0; i -= 1) out.push(onlayHits[i]);

  // ─── Приставные профили: хотзона по прямоугольнику полосы.
  // Рисуются поверх рамы, поэтому и выбираются раньше неё.
  for (const a of geo.attachments || []) {
    if (!shown(a)) continue;
    out.push({
      kind: 'attach',
      x: X(a.x1), y: Y(a.y2),
      w: (a.x2 - a.x1) * t.scale, h: (a.y2 - a.y1) * t.scale,
      key: a._key,
      data: a,
    });
  }

  // ─── Ручки: хотзона приходит из отрисовки — там известен фактический
  // габарит контура ручки и её Path2D. Ручка рисуется поверх всего, поэтому
  // в списке она последняя: при равном приоритете побеждает она.
  for (const h of t.hits || []) {
    if (h.kind !== 'handle' || !h.data) continue;
    out.push({ kind: 'handle', x: h.x, y: h.y, w: h.w, h: h.h, poly: h.poly, data: h.data });
  }
  return out;
}


/** Загрузить спецификации соединений и вставок (один раз). */
async function loadSpecifications() {
  if (state.specs) return state.specs;
  try {
    const data = await api('/api/specifications');
    state.specs = data;
  } catch {
    state.specs = { cnns: [], inserts: [] };
  }
  return state.specs;
}

/** Поля строки спецификации, которые пользователь правит в конструкторе. */
const SPEC_FIELDS = [
  ['elm', 'Элемент №'], ['coefficient', 'Коэфф.'], ['quantity', 'Кол-во'],
  ['sz', 'Размер, мм'], ['count_calc_method', 'Расчёт кол-ва'],
  ['angle_calc_method', 'Угол'], ['formula', 'Формула'],
  ['lmin', 'L от'], ['lmax', 'L до'], ['ahmin', 'Угол от'], ['ahmax', 'Угол до'],
];

/** Таблица спецификации: поля редактируются на месте; «Сохранить» пишет в базу. */
function renderSpecEditor(box, kind, ref, title) {
  const specs = state.specs || { cnns: [], inserts: [] };
  const list = kind === 'cnn' ? specs.cnns : specs.inserts;
  const obj = list.find((x) => x.ref === ref);
  box.append(el('h3', { class: 'prop-sub' }, title));
  if (!obj) { box.append(el('div', { class: 'muted' }, 'Спецификация не загружена')); return; }

  const rows = obj.rows.map((r) => ({ ...r }));
  const table = el('table', { class: 'data spec-edit' });
  table.append(el('tr', {}, el('th', {}, 'Номенклатура'), ...SPEC_FIELDS.map(([, h]) => el('th', {}, h))));

  rows.forEach((r) => {
    const tr = el('tr', {});
    tr.append(el('td', { class: 'mono' }, r.nom ? String(r.nom).slice(0, 8) : '—'));
    for (const [key] of SPEC_FIELDS) {
      const inp = el('input', { class: 'prop-num', value: r[key] == null ? '' : String(r[key]) });
      inp.addEventListener('input', () => {
        const v = inp.value;
        const n = Number(v);
        r[key] = v === '' ? null : (Number.isFinite(n) && v.trim() !== '' && !/[A-Za-zА-Яа-я]/.test(v) ? n : v);
        markSpecDirty();
      });
      tr.append(el('td', {}, inp));
    }
    table.append(tr);
  });
  box.append(table);

  const status = el('div', { class: 'constructive-status' });
  const save = el('button', { class: 'primary' }, 'Сохранить спецификацию');
  save.addEventListener('click', async () => {
    try {
      await api('/api/specifications/' + kind + '/' + ref, { method: 'PUT', body: { rows } });
      obj.rows = rows.map((r) => ({ ...r }));
      status.textContent = 'Сохранено: ' + rows.length + ' строк';
      toast('Спецификация сохранена');
    } catch (e) {
      status.textContent = 'Не сохранено: ' + e.message;
      toast('Не удалось сохранить: ' + e.message, true);
    }
  });
  box.append(el('div', { class: 'constructive-actions' }, save));
  box.append(status);
  state.specDirty = false;
}

function markSpecDirty() { state.specDirty = true; }

/** Скрыть элемент чертежа по хотзоне. */
function hideHit(hit) {
  const schema = state.builder.schema;
  if (!schema || !hit || !hit.key) return;
  pushHistory();
  if (hideElement(schema, hit.key)) {
    // Скрытый элемент не должен остаться выбранным
    if (state.builder.selectedItem && state.builder.selectedItem.key === hit.key) {
      state.builder.selectedItem = null;
      renderItemProps(null);
    }
    recalcCells();
    toast('Элемент скрыт');
  }
}

/** Подпись удаляемой детали по хиту контекстного меню. */
function elementNameOfHit(hit) {
  if (!hit) return 'элемент';
  const d = hit.data || {};
  switch (hit.kind) {
    case 'glass': return 'стекло';
    case 'profile':
      if (d.elm_type === 'Рама') return 'профиль рамы';
      if (d.elm_type === 'Створка') return 'профиль створки';
      return 'профиль';
    case 'shtapik': return 'штапик';
    case 'onlay': return 'накладку';
    case 'muntin': return 'линию раскладки';
    case 'handle': return 'ручку';
    default: return 'элемент';
  }
}

/**
 * Удалить элемент с эскиза.
 *
 * Удаление — не скрытие: деталь убирается из чертежа и из расчёта, поэтому
 * материалы её спецификации (и строки, добавленные к ней в окне «Спецификация
 * элемента») пропадают из спецификации изделия. Ключ элемента хранится в
 * `schema.removed`, так что удаление переживает сохранение и перезагрузку окна,
 * а вернуть деталь можно пунктом «Вернуть удалённые элементы».
 *
 * Сама запись спецификации элемента в схеме не стирается: если деталь
 * вернуть, её материалы вернутся вместе с ней.
 */
function deleteHit(hit) {
  const schema = state.builder.schema;
  if (!schema || !hit || !hit.key) return;
  pushHistory();
  const added = removeElements(schema, hit.key);
  if (!added.length) {
    toast('Элемент уже удалён', true);
    return;
  }
  if (state.builder.selectedItem && state.builder.selectedItem.key === hit.key) {
    state.builder.selectedItem = null;
    renderItemProps(null);
  }
  recalcCells();
  toast('Элемент удалён с эскиза. Материалы детали убраны из спецификации');
}

/** Вернуть удалённые элементы на чертёж. */
function restoreRemoved() {
  const schema = state.builder.schema;
  if (!schema || !Array.isArray(schema.removed) || !schema.removed.length) return;
  pushHistory();
  const n = restoreRemovedElements(schema);
  if (n > 0) {
    recalcCells();
    toast(`Возвращено элементов: ${n}`);
  }
}

/** Показать все скрытые элементы чертежа. */
function showHidden() {
  const schema = state.builder.schema;
  if (!schema) return;
  const n = showAllElements(schema);
  if (n > 0) {
    pushHistory();
    recalcCells();
    toast(`Показано элементов: ${n}`);
  }
}

/**
 * Диалог выбора из списка базы: фурнитура, заполнение, ручка.
 *
 * Списки приходят из базы (фурнитура и заполнения — из базы материалов,
 * ручки — из базы визуализации), поэтому выбор всегда ссылается на реальную
 * позицию номенклатуры, а не на выдуманное значение.
 *
 * @param {{title:string, subtitle?:string, items:Array<{ref:string,name:string,note?:string}>,
 *          current?:string|null, empty?:string, onPick:(ref:string|null)=>void}} opts
 */
function pickFromBase(opts) {
  const { title, subtitle, items, current, empty = '— не задано —', onPick } = opts;
  const prev = document.getElementById('pick-modal');
  if (prev) prev.remove();

  const overlay = el('div', { id: 'pick-modal', class: 'pick-overlay' });
  const box = el('div', { class: 'pick-box' });
  box.append(el('div', { class: 'pick-head' },
    el('span', { class: 'pick-title' }, title),
    el('button', { class: 'pick-close', title: 'Закрыть' }, '×')));
  if (subtitle) box.append(el('div', { class: 'pick-sub' }, subtitle));

  const search = el('input', {
    class: 'pick-search', type: 'search', placeholder: 'Поиск по названию, артикулу или группе…', autocomplete: 'off',
  });
  box.append(search);

  const list = el('div', { class: 'pick-list' });
  box.append(list);

  const close = () => overlay.remove();

  const render = () => {
    list.innerHTML = '';
    const q = normalizeQuery(search.value);
    // Ищем не только по названию, но и по артикулу, единице и группе: в
    // подписи строки эти поля видны, и пользователь вправе искать по ним.
    // Регистр сворачиваем сами — toLowerCase знает кириллицу, в отличие от
    // SQL LIKE, и «клипса» находит «Клипсу».
    const shown = q
      ? items.filter((it) => {
        const hay = normalizeQuery([it.name, it.note, it.group].filter(Boolean).join(' '));
        return q.split(/\s+/).every((word) => hay.includes(word));
      })
      : items;

    const addRow = (label, value, note, hex) => {
      const row = el('button', { class: 'pick-row' + (value === (current ?? null) ? ' is-current' : '') },
        // Образец цвета: в палитре из сотни оттенков название «RAL 7016»
        // помогает мало, а плашка показывает цвет сразу.
        hex ? el('span', { class: 'pick-swatch' }) : null,
        el('span', { class: 'pick-name' }, label),
        note ? el('span', { class: 'pick-note' }, note) : null);
      if (hex) row.querySelector('.pick-swatch').style.background = hex;
      row.addEventListener('click', () => { close(); onPick(value); });
      list.append(row);
    };
    // Пустая строка — это «снять выбор». Она нужна не везде: при добавлении
    // приставного профиля снимать нечего, поэтому empty: null её отключает.
    // Раньше строка рисовалась всегда, и первой в списке оказывалась пустая
    // кнопка — по ней легко промахнуться вместо реальной позиции.
    if (empty !== null) addRow(empty, null, '');

    // Если у позиций есть группа — рисуем заголовки. В базе больше шестисот
    // материалов, и без разделителей профили терялись среди фурнитуры.
    let lastGroup = null;
    for (const it of shown) {
      if (it.group && it.group !== lastGroup) {
        lastGroup = it.group;
        list.append(el('div', { class: 'pick-group' }, it.group));
      }
      addRow(it.name || it.ref, it.ref, it.note || '', it.hex || '');
    }
    if (!shown.length) list.append(el('div', { class: 'pick-empty' }, 'Ничего не найдено в базе'));
  };

  search.addEventListener('input', render);
  box.querySelector('.pick-close').addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', function onEsc(e) {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onEsc); }
  });

  render();
  overlay.append(box);
  document.body.append(overlay);
  setTimeout(() => search.focus(), 30);
}

// ─── Спецификация элемента ──────────────────────────────────────────

/**
 * Подпись единицы измерения из справочника базы материалов.
 *
 * Справочник `mat_units` уже загружен для раздела «Материалы»; здесь он же
 * используется, чтобы «pcs» в спецификации не отличалось от «шт» в карточке
 * материала. Если справочник ещё не пришёл — работает встроенная таблица.
 */
function unitName(code, fallback = 'шт') {
  return unitLabel(code, fallback, matMeta.units);
}

/**
 * Вид единицы измерения: длина, площадь, штуки, масса…
 *
 * Нужен, чтобы заметить расхождение между единицей материала и способом
 * расчёта: если материал стал штучным, а считается по длине, количество
 * выйдет дробным — «2,65 шт». Такое лучше показать, чем оставить молча.
 *
 * @param {string} code — код единицы из базы (mp, m2, pcs…)
 * @returns {'length'|'area'|'count'|'mass'|'money'|'other'|null}
 */
function unitKindOf(code) {
  const key = String(code ?? '').trim();
  if (!key) return null;
  return (matMeta.units || []).find((u) => u.code === key)?.kind ?? null;
}

/** Вид величины, которую даёт способ расчёта. */
const RULE_KINDS = {
  length: 'length',
  area: 'area',
  count: 'count',
  step: 'count', // шаг даёт штуки: количество крепежа вдоль элемента
};

/**
 * Способ расчёта количества по умолчанию — по единице измерения материала.
 * Реализация живёт в движке спецификаций (ruleForUnit), здесь только обёртка,
 * чтобы вызывать её без префикса модуля.
 *
 * @param {string} unit — код единицы из справочника базы (mp, m2, pcs…)
 * @returns {'length'|'area'|'count'}
 */
function specRuleForUnit(unit) {
  return ruleForUnit(unit);
}

/**
 * Найти элемент чертежа по попаданию курсора.
 *
 * Спецификацию можно открыть у профиля, штапика, накладки и заполнения.
 * Хиты приходят в разном виде, поэтому приводим их к одному:
 * { elm, elm_type, nom, measure, label, groupLabel }.
 *
 * `groupLabel` — название группы, к которой относится деталь: «Накладка
 * рамы», «Профиль створки». Одна спецификация действует на всю группу,
 * то есть на все стороны одной детали, но не на детали другого вида.
 *
 * @returns {{elm:number, elm_type:string, nom:string|null, measure:Object,
 *            label:string, groupLabel:string}|null}
 */
function specElementOfHit(hit, schema) {
  if (!hit || !schema) return null;
  const d = hit.data || {};
  const geo = buildGeometry(schema);

  // Название марки по id — для подписи группы заполнений
  const markName = (id) => {
    if (!id) return null;
    const m = (state.matItems || []).find((x) => x.id === id || x.legacy_ref === id);
    return m?.name ?? null;
  };

  // Профили рамы и створок, штапик — data уже содержит элемент геометрии
  if ((hit.kind === 'profile' || hit.kind === 'shtapik') && d.elm != null) {
    const len = Number(d.len) || 0;
    const PROFILE_LABEL = { 'Рама': 'Профиль рамы', 'Створка': 'Профиль створки', 'Импост': 'Импост' };
    const groupLabel = d.elm_type === 'Штапик'
      ? 'Штапик'
      : (PROFILE_LABEL[d.elm_type] ?? d.elm_type);
    return {
      elm: d.elm,
      elm_type: d.elm_type,
      nom: d.nom ?? null,
      // Сторона детали: по ней спецификацию можно привязать к «Рама Лев»,
      // «Створка Низ» и т.д., а не только ко всем сторонам марки.
      pos: d.pos ?? null,
      measure: { lenMm: Math.round(len * 1000) },
      label: `${d.elm_type}${d.pos ? ' ' + String(d.pos).toLowerCase() : ''}`,
      groupLabel,
    };
  }

  // Импост: в data номера элемента нет — ищем по координате
  if (hit.kind === 'impost' || hit.kind === 'impost-dist') {
    const vert = Math.abs(d.x1 - d.x2) < 2;
    const imp = (geo.imposts || []).find((i) => (vert
      ? Math.abs(i.x1 - d.x1) < 2 && Math.abs(i.y1 - d.y1) < 2
      : Math.abs(i.y1 - d.y1) < 2 && Math.abs(i.x1 - d.x1) < 2));
    if (!imp) return null;
    const len = vert ? Math.abs(imp.y2 - imp.y1) : Math.abs(imp.x2 - imp.x1);
    return {
      elm: imp.elm,
      elm_type: 'Импост',
      nom: imp.nom ?? null,
      measure: { lenMm: Math.round(len) },
      label: 'Импост ' + (vert ? 'вертикальный' : 'горизонтальный'),
      groupLabel: 'Импост',
    };
  }

  // Накладка (алюминиевая): в геометрии это «Ряд» — полоса накладок вдоль
  // стороны рамы, створки или импоста. Вид накладки задаёт группу: у рамы,
  // створки и импоста свои марки, поэтому и спецификации разные. Стороны
  // одной детали — одна группа. Длину берём из len — она в метрах и
  // совпадает с серверным расчётом.
  if (hit.kind === 'onlay' && d.elm != null) {
    const ONLAY_LABEL = {
      frame: 'Накладка рамы',
      sash: 'Накладка створки',
      impost: 'Накладка импоста',
      'erker-onlay': 'Накладка эркера',
    };
    const groupLabel = ONLAY_LABEL[d.kind] ?? 'Накладка';
    return {
      elm: d.elm,
      elm_type: 'Накладка',
      nom: d.nom ?? null,
      pos: d.pos ?? null,
      measure: { lenMm: Math.round((Number(d.len) || 0) * 1000) },
      label: groupLabel + (d.pos ? ' ' + String(d.pos).toLowerCase() : ''),
      groupLabel,
    };
  }

  // Заполнение: мера — площадь. Марка берётся из выбора для этой полости:
  // разные стеклопакеты — разные группы, поэтому в подписи показываем марку.
  // Длину тоже отдаём — это периметр полости: к заполнению можно добавить
  // профиль или штапик, и его количество считается по погонным метрам.
  if (hit.kind === 'glass' && d.elm != null) {
    const w = Math.abs((d.x2 ?? 0) - (d.x1 ?? 0));
    const h = Math.abs((d.y2 ?? 0) - (d.y1 ?? 0));
    const contour = (schema.constructions || []).find((c) => c.cnstr === d.cnstr);
    const nom = d.nom ?? contour?.insert ?? null;
    const mark = markName(nom);
    const groupLabel = mark ? `Заполнение «${mark}»` : 'Заполнение';
    return {
      elm: d.elm,
      elm_type: 'Заполнение',
      nom,
      measure: { areaM2: (w * h) / 1e6, lenMm: Math.round(2 * (w + h)) },
      label: groupLabel,
      groupLabel,
    };
  }

  // Приставной профиль: добор, эркер или соединитель рам. Крепится снаружи к
  // стороне рамы, длина равна длине этой стороны. Группа — вид профиля вместе
  // с материалом: доборы одного материала на разных сторонах считаются одной
  // группой, а добор и эркер — разными.
  if (hit.kind === 'attach' && d.elm != null) {
    const ATTACH_LABEL = {
      dobor: 'Добор',
      erker: 'Эркер',
      connector: 'Соединитель рам',
    };
    const groupLabel = ATTACH_LABEL[d.kind] ?? d.elm_type ?? 'Приставной профиль';
    const side = d.side ? String(d.side).toLowerCase() : '';
    return {
      elm: d.elm,
      elm_type: d.elm_type,
      nom: d.nom ?? null,
      measure: { lenMm: Math.round((Number(d.len) || 0) * 1000) },
      label: side ? `${groupLabel} ${side}` : groupLabel,
      groupLabel,
    };
  }

  return null;
}

/**
 * Накладки, относящиеся к данному профилю.
 *
 * Накладка — это «Ряд» вдоль стороны рамы, створки или импоста. Связываем их
 * с профилем по типу элемента и стороне: у рамы Лев — накладка ряда «Лев»,
 * у створки — её собственный ряд.
 *
 * @returns {Array} накладки геометрии
 */
function onlaysOfProfile(prof) {
  const schema = state.builder.schema;
  if (!schema || !prof) return [];
  const geo = buildGeometry(schema);
  const onlays = geo.onlays || [];
  if (!onlays.length) return [];

  const wantKind = prof.elm_type === 'Створка' ? 'sash'
    : prof.elm_type === 'Импост' ? 'impost'
      : 'frame';

  return onlays.filter((o) => {
    if (o.kind !== wantKind) return false;
    // У импоста сторона в pos — «Импост», у остальных совпадает с pos профиля
    if (wantKind === 'impost') return true;
    return !prof.pos || !o.pos || String(o.pos) === String(prof.pos);
  });
}

/** Привести накладку геометрии к виду, который ждёт окно спецификации. */
function specTargetOfOnlay(o) {
  // Вид накладки задаёт группу: у рамы, створки и импоста свои марки и свои
  // спецификации. Стороны одной детали — одна группа.
  const ONLAY_LABEL = {
    frame: 'Накладка рамы',
    sash: 'Накладка створки',
    impost: 'Накладка импоста',
    'erker-onlay': 'Накладка эркера',
  };
  const groupLabel = ONLAY_LABEL[o.kind] ?? 'Накладка';
  // Длина из len — в метрах, как и в серверном расчёте
  return {
    elm: o.elm,
    elm_type: 'Накладка',
    nom: o.nom ?? null,
    measure: { lenMm: Math.round((Number(o.len) || 0) * 1000) },
    label: groupLabel + (o.pos ? ' ' + String(o.pos).toLowerCase() : ''),
    groupLabel,
  };
}

/**
 * Открыть окно «Спецификация элемента».
 *
 * Показывает материалы, которые добавляются к выбранной детали сверх её
 * собственного: уплотнитель по длине, крепёж с шагом, заглушки. Материал
 * берётся из базы, количество считается от меры ИМЕННО ЭТОГО элемента.
 *
 * Правила уровня заказа и выше сохраняются в базу. Они принадлежат системе,
 * в которой открыто окно: у разных систем свои спецификации элементов, и
 * правило одной системы не должно менять расчёт другой.
 *
 * @param {{elm:number, elm_type:string, nom:string|null, measure:Object, label:string}} el
 */
function openElementSpec(target) {
  const schema = state.builder.schema;
  if (!schema || !target) return;
  const measure = measureOf(target.elm_type);
  const typeRules = state.specRules || [];

  const prev = document.getElementById('element-spec-modal');
  if (prev) prev.remove();

  const overlay = el('div', { id: 'element-spec-modal', class: 'pick-overlay' });
  const box = el('div', { class: 'spec-box' });

  const close = () => overlay.remove();

  const head = el('div', { class: 'pick-head' },
    el('span', { class: 'pick-title' }, 'Спецификация элемента'),
    el('button', { class: 'pick-close', title: 'Закрыть' }, '×'));
  head.querySelector('.pick-close').addEventListener('click', close);

  const measureText = measure === 'area'
    ? `${formatQty(target.measure.areaM2 || 0)} м²`
    : measure === 'count'
      ? `${target.measure.count || 1} шт`
      : `${Math.round(target.measure.lenMm || 0)} мм`;
  const sysName = state.builder.systemName || state.builder.systemRef || '';
  const sub = el('div', { class: 'pick-sub' },
    `${target.label} · элемент #${target.elm ?? '—'} · ${measureText}`
    + (sysName ? ` · система «${sysName}»` : ''));

  // Материалы базы: всё, что может понадобиться элементу.
  //
  // Профили включены: к детали часто добавляется ещё один профиль сверх её
  // собственного — армирование, соединительный или приставной профиль. Раньше
  // группа «Профили» отсекалась целиком, и добавить такой материал было нельзя.
  //
  // Заполнения включены: в конструкторе заполнение не получает материал само по
  // себе — стеклопакет, стекло или панель назначаются именно через спецификацию
  // элемента, поэтому группа «Заполнения» должна быть доступна в этом списке
  // наравне с профилями.
  //
  // Единицу берём из справочника базы материалов (mat_units), чтобы подпись
  // совпадала с карточкой материала, а не с догадкой о коде. Группа нужна,
  // чтобы в списке материалов были заголовки и профили не терялись среди
  // шести сотен позиций.
  const groupName = new Map((matMeta.matGroups || []).map((g) => [g.id, g.name]));
  // Список пересобираем после обновления материалов: он замыкает state.matItems,
  // и правка единицы измерения должна быть видна сразу, без перезагрузки.
  let materials = [];
  const buildMaterials = () => (state.matItems || [])
    .map((m) => ({
      id: m.id, name: m.name, article: m.code || '',
      unit: m.unit || 'pcs', priceCents: m.price_cents ?? 0,
      group: groupName.get(m.group_id) || 'Прочее',
    }));
  materials = buildMaterials();

  // Свежие данные о материалах, которые сейчас видны в окне. Ключ — id
  // материала. Пока ответ не пришёл, показываем копию из памяти: окно не
  // должно ждать сети, но и старая единица измерения не должна залипнуть.
  const freshMaterials = new Map();
  // Материалы, которые сейчас в списке, и те, за которыми уже идёт запрос.
  let shownMaterialIds = [];
  const pendingMaterialIds = new Set();

  /**
   * Догрузить свежие данные о показанных материалах.
   *
   * Единицу измерения, цену и название правят в разделе «Материалы». Если
   * страница была открыта до правки, в памяти лежат старые значения, и окно
   * спецификации показывало прежнюю единицу. Справочник целиком тянуть
   * незачем — он больше мегабайта, — берём только показанные позиции.
   */
  const refreshShownMaterials = () => {
    const ids = shownMaterialIds.filter((id) => !freshMaterials.has(id) && !pendingMaterialIds.has(id));
    if (!ids.length) return;
    for (const id of ids) pendingMaterialIds.add(id);
    refreshMaterialsByIds(ids).then((map) => {
      for (const id of ids) pendingMaterialIds.delete(id);
      if (!overlay.isConnected) return;
      for (const [id, m] of map) freshMaterials.set(id, m);
      // Список выбора пересобираем: в нём видны единица и цена материала
      materials = buildMaterials();
      render();
    }).catch(() => {
      for (const id of ids) pendingMaterialIds.delete(id);
    });
  };

  const list = el('div', { class: 'spec-rows' });
  const footer = el('div', { class: 'spec-foot' });

  // Область действия: куда пробросить состав материалов. Пять уровней — от
  // одной детали до всех заказов сразу. Выбор запоминаем в state: после
  // добавления окно перерисовывается, и сброшенный выбор заставлял бы
  // выбирать заново перед каждым материалом.
  // Детали, к которым применяется спецификация: сторона детали или все
  // стороны марки. По умолчанию — сторона кликнутого элемента: щёлкнули
  // «Рама Лев» и хотим правило для неё. «Все стороны» — прежнее поведение,
  // оно осталось и работает на всю марку сразу.
  const baseGroupLabel = target.groupLabel || target.elm_type;
  const ownSide = specSideOf(target.pos);
  if (!state.builder.specSides) state.builder.specSides = {};
  let specSide = ownSide ? (state.builder.specSides[target.elm_type] ?? ownSide) : '';
  if (specSide && !SPEC_SIDES.includes(specSide)) specSide = '';
  const groupLabel = specSide ? `${target.elm_type} ${specSide}` : baseGroupLabel;
  // Селектор «к каким деталям»: показываем только у элементов со стороной —
  // у заполнения, импоста, фурнитуры и доборов стороны нет.
  const sideBox = el('label', { class: 'spec-scope-check' });
  if (ownSide) {
    sideBox.append(el('span', { class: 'spec-scope-caption' }, 'К деталям:'));
    const sideSel = el('select', { class: 'spec-scope-select' });
    const optAll = el('option', { value: '' }, `Все «${baseGroupLabel}» — все стороны`);
    sideSel.append(optAll);
    for (const side of SPEC_SIDES) {
      sideSel.append(el('option', { value: side }, `${target.elm_type} ${side}`));
    }
    sideSel.value = specSide;
    sideSel.addEventListener('change', () => {
      state.builder.specSides[target.elm_type] = sideSel.value;
      // Перерисовываем окно: меняются подписи областей действия, размер
      // выборки и бейджи строк.
      openElementSpec(target);
    });
    sideBox.append(sideSel);
  }
  const orderNumber = state.builder.orderNumber || null;
  let scope = state.builder.specScope || 'element';
  // Уровень заказа без заказа бессмыслен: окно ещё не сохранено ни в один
  // заказ, и правило некуда привязать. Молча прячем такой вариант.
  if (scope === 'order' && !orderNumber) scope = 'element';

  const scopeBox = el('label', { class: 'spec-scope-check' });
  scopeBox.append(el('span', { class: 'spec-scope-caption' }, 'Куда применить:'));
  const scopeSel = el('select', { class: 'spec-scope-select' });
  for (const s of SPEC_SCOPES) {
    if (s.code === 'order' && !orderNumber) continue;
    const o = el('option', { value: s.code }, specScopeLabel(s.code, groupLabel));
    if (s.code === scope) o.selected = true;
    scopeSel.append(o);
  }
  scopeSel.addEventListener('change', () => {
    scope = scopeSel.value;
    state.builder.specScope = scope;
    updateScopeHint();
  });
  scopeBox.append(scopeSel);

  // Сколько таких же элементов есть в этом окне: иначе непонятно, что выбор
  // даёт эффект прямо сейчас, а не только в будущих окнах. Считаем по группе
  // «тип + марка»: у накладки рамы лев и накладки рамы верх марка одна,
  // поэтому они в одной группе, а накладка створки — уже другая.
  const sameTypeCount = (() => {
    try {
      const geo = buildGeometry(schema);
      const all = [
        ...(geo.profiles || []),
        ...(geo.shtapik || []).map((x) => ({ ...x, elm_type: 'Штапик' })),
        ...(geo.onlays || []).map((x) => ({ ...x, elm_type: 'Накладка' })),
        ...(geo.glasses || []).map((x) => ({ ...x, elm_type: 'Заполнение' })),
        ...(geo.attachments || []),
      ];
      return all.filter((e) => e.elm_type === target.elm_type
        && (e.nom ?? null) === (target.nom ?? null)
        && (!specSide || specSideOf(e.pos) === specSide)).length;
    } catch { return 1; }
  })();

  const scopeHint = el('div', { class: 'spec-scope-hint' });
  function updateScopeHint() {
    const info = specScopeInfo(scope);
    let text = String(info.hint).replace('{group}', groupLabel);
    if ((scope === 'product' || scope === 'order') && sameTypeCount > 1) {
      text += ` В этом окне таких элементов: ${sameTypeCount}.`;
    }
    if (scope === 'order' && orderNumber) text += ` Заказ ${orderNumber}.`;
    // Уровни базы (заказ, новые, все) действуют только в своей системе:
    // говорим об этом прямо, иначе «во всех заказах» читается как «во всех
    // системах».
    if (scope === 'order' || scope === 'new' || scope === 'all') {
      if (sysName) text += ` Система: «${sysName}».`;
    }
    if (specSide) {
      text += ` Сторона: «${specSide}» — материал получат только детали этой стороны.`;
    }
    scopeHint.textContent = text;
  }

  if (ownSide) footer.append(sideBox);
  footer.append(scopeBox);

  /**
   * Материал строки: свежие данные из базы, если уже подтянулись, иначе
   * копия из памяти. Единица измерения и цена правятся в разделе
   * «Материалы», и окно обязано показывать текущие значения, а не те, что
   * были на момент открытия страницы.
   */
  const materialOf = (id) => (id ? freshMaterials.get(id) : null)
    || materials.find((m) => m.id === id);

  const render = () => {
    list.innerHTML = '';
    const own = elementSpecRows(schema, target.elm);
    // Строки всех уровней: элемент → изделие → заказ → новые заказы → все
    // заказы. Показываем всё, что реально попадает в расчёт этой детали,
    // иначе пользователь не понимает, откуда взялся материал. У каждой
    // строки бейдж с охватом, чтобы было видно, где её править.
    //
    // Правила базы фильтруем по признаку active: сервер помечает, действует
    // ли правило на этот заказ. Правило «новые заказы», созданное позже
    // заказа, в нём не действует — показывать его здесь нельзя, иначе
    // пользователь решит, что материал учтён.
    const shared = rulesForElement(state.specRules || [], target.elm_type, target.nom, specSide)
      .filter((r) => r.active !== false);
    // Строки уровня изделия: общие для марки и отдельно для выбранной
    // стороны. Показываем обе группы, чтобы было видно, откуда взялся
    // материал; правим каждую под её ключом.
    const productRows = [
      ...productSpecRows(schema, target.elm_type, target.nom, '')
        .map((row) => ({ row, pos: '' })),
      ...(specSide
        ? productSpecRows(schema, target.elm_type, target.nom, specSide)
          .map((row) => ({ row, pos: specSide }))
        : []),
    ];

    if (!own.length && !shared.length && !productRows.length) {
      list.append(el('div', { class: 'spec-empty' },
        'К этому элементу пока ничего не добавлено. Нажмите «Добавить материал».'));
    }

    // Уровень элемента — самый узкий
    for (const row of own) {
      list.append(specRowCard({
        source: 'own',
        scopeCode: 'element',
        rule: row,
        material: materialOf(row.materialId),
        onPatch: (patch) => {
          pushHistory();
          updateElementSpecRow(schema, target.elm, row.id, patch);
          render();
          recalcCells();
        },
        onRemove: () => {
          pushHistory();
          removeElementSpecRow(schema, target.elm, row.id);
          render();
          recalcCells();
        },
      }));
    }

    // Уровень изделия — живёт в схеме этого окна
    for (const { row, pos } of productRows) {
      list.append(specRowCard({
        source: 'product',
        scopeCode: 'product',
        rule: row,
        material: materialOf(row.materialId),
        noteText: pos
          ? `Действует на «${target.elm_type} ${pos}» в этом изделии`
          : `Действует на все «${baseGroupLabel}» в этом изделии — все стороны`,
        onPatch: (patch) => {
          pushHistory();
          updateProductSpecRow(schema, target.elm_type, target.nom, row.id, patch, pos);
          render();
          recalcCells();
        },
        onRemove: () => {
          pushHistory();
          removeProductSpecRow(schema, target.elm_type, target.nom, row.id, pos);
          render();
          recalcCells();
        },
      }));
    }

    // Уровни базы: заказ, новые заказы, все заказы. Правятся через API.
    for (const rule of shared) {
      list.append(specRowCard({
        source: 'shared',
        scopeCode: rule.scope || 'all',
        rule,
        material: materialOf(rule.materialId),
        onPatch: async (patch) => {
          try {
            await api('/api/spec-rules/' + encodeURIComponent(rule.id), { method: 'PATCH', body: patch });
            await loadSpecRules();
            render();
            recalcCells();
          } catch (e) { toast(e.message, true); }
        },
        onRemove: async () => {
          const name = rule.name || 'Материал';
          if (!window.confirm(`Убрать «${name}» из спецификации: ${scopeWhereText(rule)}?`)) return;
          try {
            await api('/api/spec-rules/' + encodeURIComponent(rule.id), { method: 'DELETE' });
            await loadSpecRules();
            render();
            toast('Материал убран');
            loadOrders().catch(() => {});
          } catch (e) { toast(e.message, true); }
        },
      }));
    }

    // Запоминаем показанные материалы и догружаем их свежие данные: единицу,
    // цену и название могли изменить в разделе «Материалы» уже после того,
    // как страница загрузила справочник.
    shownMaterialIds = [...new Set([...own, ...productRows.map((p) => p.row), ...shared]
      .map((r) => r.materialId).filter(Boolean))];
    refreshShownMaterials();
  };

  /** Человеческая подпись охвата правила — для подтверждения удаления. */
  function scopeWhereText(rule) {
    const sys = sysName ? ` системы «${sysName}»` : '';
    // Подпись берём по стороне самого правила: правило «на все стороны» и
    // правило конкретной стороны могут быть видны в одном окне.
    const rulePos = specSideOf(rule?.pos);
    const label = rulePos ? `${target.elm_type} ${rulePos}` : baseGroupLabel;
    switch (rule.scope) {
      case 'order': return `«${label}» в заказе ${orderNumber || ''}`.trim();
      case 'new': return `«${label}» в новых заказах${sys}`;
      default: return `«${label}» во всех заказах${sys}`;
    }
  }


  /**
   * Карточка одной строки спецификации.
   *
   * Состав полей одинаков для строки «только это окно» и «для всех»: название,
   * посчитанное количество, выбор способа расчёта, его параметр и сумма.
   * Различаются только источник данных и подпись — общая строка правится
   * через API и помечена бейджем.
   */
  function specRowCard({ source, scopeCode = 'element', rule, material, noteText = null, onPatch, onRemove }) {
    const name = material?.name || rule.name || 'Материал не выбран';
    const qty = specQty(rule, target.measure);
    const price = material ? material.priceCents : rule.priceCents;
    const isShared = source === 'shared';
    const isProduct = source === 'product';

    const card = el('div', { class: 'spec-row' + (isShared ? ' is-shared' : isProduct ? ' is-product' : '') });

    // Бейдж охвата: у каждой строки видно, докуда она дотягивается.
    const rulePos = specSideOf(rule?.pos);
    const badgeText = isShared
      ? specScopeShort(scopeCode) + (rulePos ? ` · ${rulePos}` : '')
      : isProduct ? (noteText ? 'это изделие' : 'это изделие') : null;
    card.append(el('div', { class: 'spec-row-head' },
      el('span', { class: 'spec-row-name' }, name),
      badgeText ? el('span', { class: 'spec-badge' }, badgeText) : null,
      el('span', { class: 'spec-row-qty' },
        `${formatQty(qty)} ${unitName(material?.unit || rule.unit, rule.unit)}`)));

    if (isShared) {
      card.append(el('div', { class: 'spec-shared-note' }, scopeWhereText(rule)));
    } else if (isProduct) {
      card.append(el('div', { class: 'spec-shared-note' },
        noteText || `Действует на все «${baseGroupLabel}» в этом изделии`));
    }

    // Единицу измерения материала могли поменять уже после того, как строку
    // завели: в базе он теперь штучный, а способ расчёта остался «по длине».
    // Количество тогда выходит дробным — «2,65 шт», и это выглядит ошибкой.
    // Молчать нельзя: подсказываем, что именно проверить.
    const matUnit = material?.unit || rule.unit;
    const matKind = unitKindOf(matUnit);
    const ruleKind = RULE_KINDS[rule.rule] ?? null;
    if (matKind && ruleKind && matKind !== ruleKind) {
      card.append(el('div', { class: 'spec-unit-warn' },
        `Единица материала — ${unitName(matUnit)}, а расчёт идёт `
        + `${ruleKind === 'length' ? 'по длине' : ruleKind === 'area' ? 'по площади' : 'по количеству'}. `
        + 'Проверьте способ расчёта.'));
    }

    // Способ расчёта — у любой строки, включая общую. Текущий код передаём
    // явно: если он не входит в набор для меры элемента (профиль добавили к
    // заполнению), список всё равно покажет его выбранным, а не первый чужой.
    const ruleSel = el('select', { class: 'spec-rule' });
    for (const opt of specRuleOptions(measure, rule.rule)) {
      const o = el('option', { value: opt.code }, opt.label);
      if (opt.code === rule.rule) o.selected = true;
      ruleSel.append(o);
    }
    ruleSel.addEventListener('change', () => onPatch({ rule: ruleSel.value }));
    card.append(el('label', { class: 'spec-field' },
      el('span', {}, 'Способ расчёта'), ruleSel));

    // Параметр выбранного способа
    if (rule.rule === 'length' || rule.rule === 'area' || rule.rule === 'count') {
      const inp = el('input', {
        class: 'spec-input', type: 'number', step: '0.01', min: '0',
        value: String(rule.factor ?? 1),
      });
      inp.addEventListener('change', () => onPatch({ factor: Number(inp.value) || 0 }));
      const caption = rule.rule === 'length' ? 'Коэффициент, × длина (м)'
        : rule.rule === 'area' ? 'Коэффициент, × площадь (м²)'
          : 'Количество на элемент';
      card.append(el('label', { class: 'spec-field' }, el('span', {}, caption), inp));
    } else if (rule.rule === 'step') {
      const inp = el('input', {
        class: 'spec-input', type: 'number', step: '1', min: '1',
        value: String(rule.stepMm ?? 300),
      });
      inp.addEventListener('change', () => onPatch({ stepMm: Number(inp.value) || 300 }));
      card.append(el('label', { class: 'spec-field' },
        el('span', {}, 'Шаг вдоль элемента, мм'), inp));
    } else {
      const inp = el('input', {
        class: 'spec-input', type: 'text',
        value: rule.formula || '', placeholder: 'например ceil(Lmm / 300) + 2',
      });
      // Проверяем формулу до сохранения: иначе ошибка всплывёт только
      // в расчёте заказа, далеко от места, где её допустили.
      const err = el('div', { class: 'spec-error' });
      inp.addEventListener('change', () => {
        try {
          evalFormula(inp.value, {
            L: (target.measure.lenMm || 0) / 1000,
            Lmm: target.measure.lenMm || 0,
            A: target.measure.areaM2 || 0,
            N: Math.max(1, target.measure.count || 1),
          });
          err.textContent = '';
          onPatch({ formula: inp.value });
        } catch (e) {
          err.textContent = e.message;
        }
      });
      card.append(el('label', { class: 'spec-field' }, el('span', {}, 'Формула'), inp), err);
    }

    card.append(el('div', { class: 'spec-row-foot' },
      el('span', { class: 'spec-hint' }, SPEC_RULES[rule.rule]?.hint ?? ''),
      el('span', { class: 'spec-sum' }, price ? money(qty * price) : '—'),
      iconButton('trash', isShared
        ? 'Убрать из спецификации выше уровня элемента'
        : 'Убрать материал из спецификации', onRemove, { danger: true })));

    return card;
  }

  const addBtn = el('button', { class: 'primary', type: 'button' }, 'Добавить материал');
  addBtn.addEventListener('click', () => {
    pickFromBase({
      title: 'Материал для спецификации',
      subtitle: `${target.label} · элемент #${target.elm ?? '—'} — из базы материалов (${materials.length} позиций)`,
      items: materials.map((m) => ({
        ref: m.id,
        name: m.name,
        group: m.group,
        note: [m.article, unitName(m.unit),
          m.priceCents ? money(m.priceCents) + '/' + unitName(m.unit) : 'цена не задана']
          .filter(Boolean).join(' · '),
      })),
      current: null,
      empty: null,
      onPick: (id) => {
        // Материал берём через materialOf: там сначала свежие данные из базы.
        // Иначе единица измерения в новой строке записалась бы старой.
        const m = materialOf(id);
        if (!m) return;
        // Способ расчёта по умолчанию — от единицы измерения материала, а не
        // от меры элемента. Профиль меряется погонными метрами и на
        // заполнении: если взять правило от меры элемента, профиль получил бы
        // «по площади» и посчитался бы нулём.
        const rule = specRuleForUnit(m.unit);
        const rowData = {
          materialId: m.id, name: m.name, article: m.article,
          unit: m.unit, priceCents: m.priceCents, rule, factor: 1,
        };

        // Тот же материал уже есть на выбранном уровне — второй раз не
        // добавляем, иначе он посчитается дважды. Проверяем в пределах
        // группы «тип + марка»: у накладки рамы и накладки створки марки
        // разные, это разные группы.
        const sharedRule = (state.specRules || []).find((r) => r.elmType === target.elm_type
          && r.materialId === m.id && (r.nom ?? null) === (target.nom ?? null)
          && (r.scope || 'all') === scope
          && specSideOf(r.pos) === specSide);
        const ownRow = elementSpecRows(schema, target.elm).find((r) => r.materialId === m.id);
        const productRow = [
          ...productSpecRows(schema, target.elm_type, target.nom, ''),
          ...(specSide ? productSpecRows(schema, target.elm_type, target.nom, specSide) : []),
        ].find((r) => r.materialId === m.id);

        if (scope === 'element' && ownRow) {
          toast(`«${m.name}» уже есть в спецификации этого элемента`);
          return;
        }
        if (scope === 'product' && productRow) {
          toast(`«${m.name}» уже добавлен для «${groupLabel}» в этом изделии`);
          return;
        }
        if (sharedRule && (scope === 'order' || scope === 'new' || scope === 'all')) {
          toast(`«${m.name}» уже добавлен: ${scopeWhereText({ scope })}`);
          return;
        }

        // Уровни элемента и изделия живут в схеме — сохранять заказ не нужно.
        if (scope === 'element' || scope === 'product') {
          pushHistory();
          if (scope === 'element') {
            addElementSpecRow(schema, target.elm, rowData);
          } else {
            addProductSpecRow(schema, target.elm_type, target.nom, rowData, specSide);
          }
          openElementSpec(target);
          recalcCells();
          toast(scope === 'element'
            ? 'Материал добавлен к этому элементу'
            : `Материал добавлен для всех «${groupLabel}» в этом изделии`);
          return;
        }

        // Уровни базы: заказ, новые заказы, все заказы.
        api('/api/spec-rules', {
          method: 'POST',
          body: {
            elmType: target.elm_type,
            nom: target.nom ?? null,
            materialId: m.id,
            name: m.name,
            article: m.article,
            unit: m.unit,
            priceCents: m.priceCents,
            rule,
            factor: 1,
            scope,
            orderNumber,
            // Сторона: правило «на все стороны» уходит без неё, правило
            // конкретной стороны — с «Лев»/«Верх»/«Прав»/«Низ».
            pos: specSide || null,
            // Правило принадлежит системе, в которой открыт конструктор.
            system: state.builder.systemRef || state.defaultSystemId || '',
          },
        }).then(async (res) => {
          // Перечитываем правила с контекстом заказа: у новых правил должен
          // сразу появиться правильный признак действия.
          await loadSpecRules();
          openElementSpec(target);
          recalcCells();
          const r = res?.recalc;
          // Молчаливый успех тут вреден: если материал без цены, суммы
          // заказов не изменятся, и это выглядит как «ничего не произошло».
          const noPrice = !m.priceCents;
          const where = scope === 'order'
            ? `«${groupLabel}» в заказе ${orderNumber}`
            : scope === 'new'
              ? `«${groupLabel}» в новых заказах${sysName ? ` системы «${sysName}»` : ''}`
              : `«${groupLabel}» во всех заказах${sysName ? ` системы «${sysName}»` : ''}`;
          toast(noPrice
            ? `«${m.name}» добавлен для ${where}, но у материала не задана цена — `
              + 'в суммы заказов он не войдёт'
            : r && r.updated
              ? `Материал добавлен для ${where}, пересчитано заказов: ${r.updated}`
              : `Материал добавлен для ${where}`, noPrice);
          // Заказы пересчитаны на сервере — обновляем список, чтобы суммы
          // в таблице заказов совпали с базой
          if (r && r.updated) loadOrders().catch(() => {});
        }).catch((e) => toast(e.message, true));
      },
    });
  });

  footer.append(addBtn, el('button', { class: 'ghost', type: 'button', onclick: close }, 'Закрыть'));
  box.append(head, sub, list, scopeHint, footer);
  updateScopeHint();

  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', function onEsc(e) {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onEsc); }
  });

  render();
  overlay.append(box);
  document.body.append(overlay);
}

/**
 * Загрузить правила спецификаций из базы.
 *
 * Если окно открыто из заказа, передаём его номер: сервер пометит каждое
 * правило признаком active — действует ли оно на этот заказ. Без этого
 * правило «новые заказы» показывалось бы и в старом заказе, хотя в расчёт
 * оно там не попадает.
 */
async function loadSpecRules() {
  try {
    // Система обязательна: спецификации элементов у систем разные. Без неё
    // сервер вернул бы правила всех систем, и в окне одной системы
    // показывались бы чужие материалы.
    const qs = new URLSearchParams();
    const num = state.builder?.orderNumber;
    if (num) qs.set('orderNumber', num);
    const sys = state.builder?.systemRef;
    if (sys) qs.set('system', sys);
    const q = qs.toString();
    const url = '/api/spec-rules' + (q ? '?' + q : '');
    const data = await api(url);
    state.specRules = data.rules ?? [];
  } catch (e) {
    console.warn('Не удалось загрузить спецификации элементов:', e.message);
    state.specRules = [];
  }
}


function formatQty(v) {
  const n = Number(v) || 0;
  const s = Math.abs(n - Math.round(n)) < 1e-9
    ? String(Math.round(n))
    : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return s.replace('.', ',');
}

/**
 * Привести строку к виду для поиска без учёта регистра.
 *
 * SQL LIKE в SQLite сворачивает регистр только у латиницы, поэтому поиск по
 * кириллице приходилось делать в JS. Здесь тот же подход для списков на
 * клиенте: toLowerCase знает кириллицу, а «ё» и «е» считаем одной буквой —
 * «фёст» и «фест» должны находить одно и то же.
 */
function normalizeQuery(value) {
  return String(value ?? '').toLowerCase().replace(/ё/g, 'е').trim();
}

/** Применить изменение контура из контекстного меню: с историей и пересчётом. */
function editContour(cnstr, patch, message) {
  const schema = state.builder.schema;
  if (!schema || !cnstr) return;
  const c = schema.constructions.find((x) => x.cnstr === cnstr);
  if (!c) return;
  pushHistory();
  Object.assign(c, patch);
  recalcCells();
  if (message) toast(message);
}

/**
 * Сторона рамы, у которой щёлкнули мышью.
 *
 * Приставной профиль крепится к стороне рамы, поэтому сторону берём из
 * положения клика: что ближе — то и сторона. Работает и по профилю рамы
 * (у него есть pos), и по любому другому элементу у края изделия.
 *
 * @param {Object} hit — хотзона под курсором
 * @param {Object} schema
 * @returns {'Низ'|'Верх'|'Лев'|'Прав'|null}
 */
function frameSideOfHit(hit, schema) {
  if (!hit || !schema) return null;
  // Профиль рамы знает свою сторону точно
  if (hit.kind === 'profile' && hit.data && hit.data.elm_type === 'Рама') {
    const pos = hit.data.pos;
    if (pos === 'Низ' || pos === 'Верх' || pos === 'Лев' || pos === 'Прав') return pos;
  }
  // Иначе — по геометрии хотзоны: какой край изделия ближе
  const t = state.builder.transform;
  if (!t) return null;
  const cx = hit.x + (hit.w || 0) / 2;
  const cy = hit.y + (hit.h || 0) / 2;
  // Координаты холста → модель (мм)
  const mx = (cx - t.ox) / t.scale;
  const my = (t.oy - cy) / t.scale;
  const d = {
    Низ: my,
    Верх: schema.height - my,
    Лев: mx,
    Прав: schema.width - mx,
  };
  let best = null;
  let bestD = Infinity;
  for (const [side, dist] of Object.entries(d)) {
    if (dist < bestD) { bestD = dist; best = side; }
  }
  return best;
}

/**
 * Приставить профиль к стороне рамы: выбор материала из базы, затем добавление.
 *
 * Высота профиля — его характеристика «Высота» (у доборов она заложена в
 * наименование). Именно она становится шириной полосы в эскизе, поэтому
 * профиль без высоты не предлагаем: нарисовать его нечем.
 *
 * @param {'dobor'|'erker'|'connector'} kind
 * @param {'Низ'|'Верх'|'Лев'|'Прав'} side
 */
async function pickAttachment(kind, side) {
  const schema = state.builder.schema;
  if (!schema) return;
  let data = state.attachmentsBase;
  if (!data) {
    try {
      data = await api('/api/attachments');
      state.attachmentsBase = data;
    } catch (e) {
      toast('Не удалось загрузить профили: ' + e.message, true);
      return;
    }
  }
  const listKey = kind === 'dobor' ? 'dobory' : kind;
  const raw = data[listKey] || [];
  const items = raw.map((r) => ({
    ref: r.id,
    name: r.name,
    note: r.height ? r.height + ' мм' : '',
    // Данные профиля тащим вместе с позицией: высота нужна при добавлении
    height: r.height,
  }));
  if (!items.length) { toast('В базе нет подходящих профилей', true); return; }

  const kindLabel = (data.kinds && data.kinds[kind] && data.kinds[kind].label) || ATTACH_KINDS[kind].label;
  pickFromBase({
    title: kindLabel,
    subtitle: `Сторона «${side}» — из базы профилей (${items.length} позиций)`,
    items,
    current: null,
    empty: null,
    onPick: (ref) => {
      const chosen = items.find((x) => x.ref === ref);
      if (!chosen) return;
      addAttachmentToSchema({
        kind,
        side,
        nom: chosen.ref,
        name: chosen.name,
        height: chosen.height,
      });
    },
  });
}

/** Добавить приставной профиль в схему: с историей, пересчётом и сообщением. */
function addAttachmentToSchema(opts) {
  const schema = state.builder.schema;
  if (!schema) return;
  pushHistory();
  try {
    const rec = addAttachment(schema, opts);
    recalcCells();
    const lenMm = opts.side === 'Лев' || opts.side === 'Прав' ? schema.height : schema.width;
    toast(`${ATTACH_KINDS[opts.kind].label}: ${opts.name} — сторона «${opts.side}», длина ${Math.round(lenMm)} мм`);
  } catch (e) {
    toast(e.message, true);
  }
}

/** Удалить приставной профиль из схемы. */
function removeAttachmentFromSchema(id) {
  const schema = state.builder.schema;
  if (!schema) return;
  pushHistory();
  if (removeAttachment(schema, id)) {
    recalcCells();
    toast('Профиль убран');
  }
}

/**
 * Контекстное меню холста (ПКМ по элементу).
 *
 * Каждый пункт — пиктограмма и подпись рядом. Иконки берутся из
 * MENU_ICON_PATHS и рисуются тем же контуром, что и кнопки панели заказа:
 * по умолчанию серые, при наведении становятся акцентными, а подпись
 * выделяется жирным на подсвеченном фоне. Так пункт находят по рисунку,
 * не вычитывая список.
 *
 * Пункты собираются списком [подпись, действие, имя иконки]. Иконка
 * необязательна: если её нет, пункт рисуется без неё — но у всех текущих
 * действий она есть.
 */
function showContextMenu(px, py, hit) {
  let menu = document.getElementById('canvas-menu');
  if (!menu) {
    menu = document.createElement('div');
    menu.id = 'canvas-menu';
    menu.className = 'canvas-menu';
    document.body.append(menu);
    document.addEventListener('click', () => { menu.hidden = true; });
  }
  menu.innerHTML = '';
  const items = [];
  const schema = state.builder.schema;

  // ─── Работа со створкой и заполнением прямо из меню ───
  // Контекст — полость, по которой щёлкнули: стекло, профиль створки или
  // сама створка. Импост и накладка своей полости не задают — для них этих
  // пунктов нет, иначе створка ставилась бы «в стену».
  const CONTOUR_HITS = new Set(['glass', 'profile', 'shtapik', 'onlay', 'muntin']);
  const cnstr = (hit && CONTOUR_HITS.has(hit.kind) && hit.data && Number.isFinite(hit.data.cnstr))
    ? hit.data.cnstr
    : null;
  const contour = (cnstr && schema) ? schema.constructions.find((c) => c.cnstr === cnstr) : null;
  if (contour) {
    const isSash = isSashContour(schema, cnstr);

    // Створка: сделать из глухой полости створку и наоборот
    items.push([isSash ? 'Убрать створку' : 'Добавить створку', () => {
      toggleContourSash(cnstr);
      toast(isSash ? `Створка убрана: контур ${cnstr}` : `Створка добавлена: контур ${cnstr}`);
    }, isSash ? 'sash-remove' : 'sash-add']);

    if (isSash) {
      // Фурнитура — пресеты каталога фурнитуры, а не материалы: только
      // пресет разворачивается в состав комплекта
      const furnList = furnPresetOptions();
      const curFurn = effectiveFurn(schema, cnstr);
      items.push(['Установить фурнитуру', () => pickFromBase({
        title: 'Фурнитура',
        subtitle: `Створка №${cnstr} — пресеты каталога фурнитуры (${furnList.length} позиций)`,
        items: furnList,
        current: curFurn,
        onPick: (ref) => {
          editContour(cnstr, { furn: ref }, ref ? 'Фурнитура установлена' : 'Фурнитура снята');
        },
      }), 'furniture']);

      // Направление открывания — переключаем по кругу
      const curDir = effectiveDirection(schema, cnstr) || '';
      const nextDir = curDir === 'Левое' ? 'Правое' : 'Левое';
      items.push([`Поменять направление открывания (${curDir || 'не задано'} → ${nextDir})`, () => {
        editContour(cnstr, { direction: nextDir }, `Направление: ${nextDir}`);
      }, 'direction']);

      // Пункта «Спецификация фурнитуры» здесь больше нет: состав комплекта
      // виден в общей спецификации изделия, а отдельная панель только
      // загромождала меню. Код панели (openFurnSpecPanel) оставлен — он
      // показывает ссылки на наборы в каталоге, и его проверяют тесты.

      // Ручка — из базы визуализации. Пункт называется «Установить ручку»,
      // как соседний «Установить фурнитуру»: действие ставит деталь, а не
      // выбирает её из списка ради выбора.
      const handleList = (state.handlesList || []).map((h) => ({ ref: h.ref, name: h.name }));
      const curHandle = (contour.handle) || null;
      items.push(['Установить ручку', () => pickFromBase({
        title: 'Ручка',
        subtitle: `Створка №${cnstr} — из базы ручек (${handleList.length} моделей)`,
        items: handleList,
        current: curHandle,
        empty: '— без ручки —',
        onPick: (ref) => {
          editContour(cnstr, { handle: ref, fix_ruch: ref ? 0 : -1 },
            ref ? 'Ручка выбрана' : 'Ручка убрана');
        },
      }), 'handle']);
    }

    // Заполнение — из базы материалов (группа «Заполнения»)
    const glazList = (state.insertsList || state.catalog?.glazing || [])
      .map((g) => ({ ref: g.ref, name: g.name || g.ref.slice(0, 8) }));
    items.push(['Поменять заполнение', () => pickFromBase({
      title: 'Заполнение',
      subtitle: `Контур №${cnstr} — из базы заполнений (${glazList.length} позиций)`,
      items: glazList,
      current: contour.insert || null,
      empty: '— по умолчанию системы —',
      onPick: (ref) => {
        editContour(cnstr, { insert: ref }, ref ? 'Заполнение выбрано' : 'Заполнение по умолчанию');
      },
    }), 'glazing']);
    // Дальше идут пункты про конкретный элемент чертежа — отделяем их чертой
    items.push(['---', null]);
  }

  if (hit && hit.kind === 'connection') {
    items.push(['Спецификация соединения', () => openSpecPanel('cnn', hit.data.cnn, 'Соединение c' + hit.data.elm1 + '-' + hit.data.elm2), 'connector-add']);
  }
  if (hit && hit.kind === 'onlay' && hit.data.nom) {
    items.push(['Спецификация вставки', () => openSpecPanel('insert', hit.data.nom, 'Вставка #' + hit.data.elm), 'spec']);
  }

  // ─── Спецификация элемента ───
  // Пункт есть у профиля, штапика, накладки и заполнения: у каждого есть
  // номер элемента, по которому и находится его спецификация.
  const specEl = specElementOfHit(hit, schema);
  if (specEl) {
    const own = elementSpecRows(schema, specEl.elm).length;
    const shared = rulesForElement(state.specRules || [], specEl.elm_type, specEl.nom, specEl.pos).length;
    const total = own + shared;
    items.push([total
      ? `Спецификация элемента (${total})`
      : 'Спецификация элемента', () => openElementSpec(specEl), 'spec']);
  }

  // ─── Приставные профили к стороне рамы ───
  // Добор, эркер и соединитель рам крепятся к раме по периметру изделия.
  // Сторону берём из положения курсора: у какого края щёлкнули — к тому и
  // приставляем. Высота профиля задаёт его ширину в эскизе, длина всегда
  // равна длине стороны рамы.
  const frameSide = frameSideOfHit(hit, schema);
  if (frameSide) {
    const addAttach = (kind) => () => pickAttachment(kind, frameSide);
    items.push(['---', null]);
    items.push([`Добавить добор (${frameSide.toLowerCase()})`, addAttach('dobor'), 'dobor-add']);
    items.push([`Добавить эркер (${frameSide.toLowerCase()})`, addAttach('erker'), 'erker-add']);
    items.push([`Добавить соединитель рам (${frameSide.toLowerCase()})`, addAttach('connector'), 'connector-add']);
  }
  // У приставного профиля — только удаление. Иконка та же, что у добавления,
  // но со знаком «−» и красной чертой: видно, что убираем именно эту деталь.
  if (hit && hit.kind === 'attach' && hit.data) {
    const at = hit.data;
    const removeIcon = { dobor: 'dobor-remove', erker: 'erker-remove', connector: 'connector-remove' }[at.kind]
      ?? 'trash';
    items.push(['Удалить ' + (at.elm_type || 'профиль').toLowerCase(), () => {
      removeAttachmentFromSchema(at.attachId);
    }, removeIcon]);
  }
  // Удаление импоста: так из X-пересечения получается T (убираем короткую часть)
  if (hit && (hit.kind === 'impost' || hit.kind === 'impost-dist')) {
    const imp = findImpostByHit(hit);
    if (imp) {
      items.push(['Удалить импост', () => removeImpost(imp), 'trash']);
      // То же удаление, но полости не сливаются: импост снят, а разрыв в
      // заполнении (два стекла по краям его полосы) остаётся как есть.
      items.push(['Удалить импост (разрыв)', () => removeImpostWithGap(imp), 'impost-gap-remove']);
    }
  }
  // ─── Удаление элемента с эскиза ───
  // Удалить можно любую деталь чертежа: стекло, профиль рамы или створки,
  // штапик, накладку, линию раскладки, ручку. Импост и приставные профили
  // удаляются своими пунктами (у них структурная логика — полости сливаются),
  // поэтому общим пунктом их не дублируем.
  const DELETABLE = new Set(['glass', 'profile', 'shtapik', 'onlay', 'muntin', 'handle']);
  if (hit && hit.key && DELETABLE.has(hit.kind)) {
    items.push([`Удалить ${elementNameOfHit(hit)}`, () => deleteHit(hit), 'element-remove']);
  }
  // Скрытие любого элемента чертежа и возврат всех скрытых
  if (hit && hit.key) {
    items.push(['Скрыть элемент', () => hideHit(hit), 'hide']);
  }
  // Спецификация накладок. На виде «изнутри» алюминиевые накладки лежат под
  // профилем рамы и не выбираются — их полоса совпадает с профилем. Поэтому
  // пункт добавляем и к профилю: он открывает спецификацию накладок этого
  // профиля, а не самого профиля.
  if (hit && hit.kind === 'profile' && hit.data) {
    const onlays = onlaysOfProfile(hit.data);
    if (onlays.length) {
      const count = onlays.reduce((a, o) => a + elementSpecRows(schema, o.elm).length
        + rulesForElement(state.specRules || [], 'Накладка', onlays[0].nom ?? null, onlays[0].pos).length, 0);
      items.push([count ? `Спецификация накладок (${count})` : 'Спецификация накладок',
        () => openElementSpec(specTargetOfOnlay(onlays[0])), 'spec']);
    }
  }
  // Выравнивание нескольких заполнений (набраны Ctrl+ЛКМ).
  // Клик по створке (по её профилю) тоже считается выбором заполнения.
  const fills = state.builder.selectedFillings || [];
  if (fills.length >= 2) {
    items.push([`Уровнять заполнение по горизонтали (${fills.length})`, () => equalizeSelectedFillings('h'), 'align-h']);
    items.push([`Уровнять заполнение по вертикали (${fills.length})`, () => equalizeSelectedFillings('v'), 'align-v']);
  } else if (fillingCnstrOf(hit)) {
    items.push(['Уровнять заполнение по горизонтали', () => equalizeSelectedFillings('h'), 'align-h']);
    items.push(['Уровнять заполнение по вертикали', () => equalizeSelectedFillings('v'), 'align-v']);
  }
  const hiddenCount = (state.builder.schema && Array.isArray(state.builder.schema.hidden))
    ? state.builder.schema.hidden.length : 0;
  if (hiddenCount > 0) {
    items.push([`Показать скрытые элементы (${hiddenCount})`, () => showHidden(), 'show']);
  }
  const removedCount = (state.builder.schema && Array.isArray(state.builder.schema.removed))
    ? state.builder.schema.removed.length : 0;
  if (removedCount > 0) {
    items.push([`Вернуть удалённые элементы (${removedCount})`, () => restoreRemoved(), 'element-restore']);
  }
  if (!items.length) items.push(['Нет спецификаций для этого элемента', null, 'none']);

  for (const [label, fn, icon] of items) {
    // '---' — разделитель между группами пунктов
    if (label === '---') {
      menu.append(el('div', { class: 'menu-sep' }));
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    // Подпись и иконка — соседние узлы: при наведении иконка красится в
    // акцент, подпись тоже (см. .canvas-menu button:hover).
    //
    // Сетка 32×32, на экране 30 px. Основной контур наследует цвет кнопки,
    // а смысловые слои (детали, стрелки выравнивания, механизм фурнитуры,
    // направление открывания, приставные профили) красятся своими классами
    // mk-* — так же, как в исходном наборе пиктограмм.
    if (icon) {
      const ico = document.createElement('span');
      ico.className = 'menu-ico';
      ico.setAttribute('aria-hidden', 'true');
      const shape = MENU_ICON_PATHS[icon];
      // Иконка описана одной геометрией; часть записей помечена как
      // «удаление» — они рисуются тем же рисунком, но бледно-красным
      // контуром (см. .mk-remove-mode в style.css).
      const geometry = typeof shape === 'string' ? shape : (shape?.g ?? '');
      const removeMode = typeof shape === 'object' && shape?.remove === true;
      ico.innerHTML = `<svg viewBox="0 0 32 32" width="30" height="30" fill="none"
        stroke="currentColor" stroke-width="1.5" stroke-linecap="round"
        stroke-linejoin="round"${removeMode ? ' class="mk-remove-mode"' : ''}>${geometry}</svg>`;
      b.append(ico);
    } else {
      // Пункт без иконки — выравниваем подпись по остальным
      b.append(el('span', { class: 'menu-ico menu-ico-empty' }));
    }
    b.append(el('span', { class: 'menu-label' }, label));
    b.disabled = !fn;
    b.addEventListener('click', (e) => { e.stopPropagation(); menu.hidden = true; if (fn) fn(); });
    menu.append(b);
  }
  const canvas = $('#builder-canvas');
  const r = canvas.getBoundingClientRect();
  // Меню с пиктограммами стало шире, поэтому у правого и нижнего края оно
  // уезжало за окно. Показываем его, замеряем и прижимаем к краю — сдвиг
  // только если выходит.
  //
  // Границы берём у documentElement, а не у window.innerWidth/Height:
  // innerHeight включает полосы прокрутки, и меню у нижнего края заезжало
  // под горизонтальный скроллбар.
  const MARGIN = 8;
  const viewW = document.documentElement.clientWidth;
  const viewH = document.documentElement.clientHeight;
  const wantLeft = r.left + px;
  const wantTop = r.top + py;
  menu.style.left = wantLeft + 'px';
  menu.style.top = wantTop + 'px';
  menu.hidden = false;
  const box = menu.getBoundingClientRect();
  // Совсем низкое окно: меню выше экрана — тогда прокрутка внутри меню,
  // иначе нижние пункты недоступны.
  if (box.height > viewH - 2 * MARGIN) {
    menu.style.maxHeight = (viewH - 2 * MARGIN) + 'px';
    menu.style.overflowY = 'auto';
  } else {
    menu.style.maxHeight = '';
    menu.style.overflowY = '';
  }
  const maxLeft = viewW - box.width - MARGIN;
  const maxTop = viewH - Math.min(box.height, viewH - 2 * MARGIN) - MARGIN;
  menu.style.left = Math.max(MARGIN, Math.min(wantLeft, maxLeft)) + 'px';
  menu.style.top = Math.max(MARGIN, Math.min(wantTop, maxTop)) + 'px';
}

/** Открыть справа панель спецификации выбранного соединения или вставки. */
async function openSpecPanel(kind, ref, title) {
  await loadSpecifications();
  switchPropsTab('element');
  const box = $('#element-props');
  if (!box) return;
  box.innerHTML = '';
  box.append(el('h3', { class: 'prop-sub' }, title));
  renderSpecEditor(box, kind, ref, kind === 'cnn' ? 'Спецификация соединения' : 'Спецификация вставки');
}

/** Свойства выбранного элемента: параметры, соединения, вставка, спецификация. */
function renderItemProps(h) {
  const box = $('#element-props');
  if (!box || !h) return;
  box.innerHTML = '';
  const sch = state.builder.schema;
  const geo = sch ? buildGeometry(sch) : null;
  if (!geo) return;

  const row = (k, v) => box.append(el('div', { class: 'prop-row' },
    el('span', { class: 'prop-key' }, k), el('span', {}, v == null || v === '' ? '—' : String(v))));

  if (h.kind === 'connection') {
    const c = h.data;
    box.append(el('h3', { class: 'prop-sub' }, 'Соединение c' + c.elm1 + '-' + c.elm2));
    row('Правило', c.name);
    row('Вид', c.type);
    row('Вырез, мм', c.aperture_len);
    row('Угол', (c.angle1 ?? '—') + '°');
    row('Элемент 1', c.elm_type1 + ' #' + c.elm1);
    row('Элемент 2', c.elm_type2 + ' #' + c.elm2);
    row('Материал правила', c.cnn);
    renderSpecEditor(box, 'cnn', c.cnn, 'Спецификация соединения');
    return;
  }

  if (h.kind === 'onlay') {
    const o = h.data;
    box.append(el('h3', { class: 'prop-sub' }, 'Накладка #' + o.elm));
    row('Вид', o.kind === 'frame' ? 'Накладка рамы' : o.kind === 'sash' ? 'Накладка створки' : 'Накладка импоста');
    row('Длина, мм', Math.round((o.len || 0) * 1000));
    row('Угол реза', (o.alp1 ?? 45) + '°');
    row('Материал (вставка)', o.nom);
    if (o.nom) renderSpecEditor(box, 'insert', o.nom, 'Спецификация вставки');
    // соединения, в которых участвует накладка
    const links = (geo.connections || []).filter((c) => c.elm1 === o.elm || c.elm2 === o.elm);
    box.append(el('h3', { class: 'prop-sub' }, 'Соединения: ' + links.length));
    for (const c of links) row('c' + c.elm1 + '-' + c.elm2, c.name + ' (вырез ' + c.aperture_len + ')');
    return;
  }

  if (h.kind === 'profile') {
    const p = h.data;
    box.append(el('h3', { class: 'prop-sub' }, 'Профиль: ' + p.elm_type + ' ' + p.pos));
    row('Материал', (geo.profiles.find((x) => x.pos === p.pos && x.elm_type === p.elm_type) || {}).nom);
    return;
  }

  if (h.kind === 'glass') {
    const g = h.data;
    box.append(el('h3', { class: 'prop-sub' }, 'Заполнение полости c' + g.cnstr));
    row('Размер, мм', Math.round(g.w) + ' × ' + Math.round(g.h));
    row('Площадь, м²', ((g.w * g.h) / 1e6).toFixed(3));
    row('Вид', g.kind === KIND_SASH ? 'в створке' : 'глухое');
    const cnt = (g.muntins || []).length;
    row('Раскладка', cnt ? cnt + ' линий' : 'нет');
    // Набор для выравнивания: Ctrl+ЛКМ добавляет заполнения
    const fills = state.builder.selectedFillings || [];
    if (fills.length >= 2) {
      box.append(el('h3', { class: 'prop-sub' }, 'Выравнивание: выбрано ' + fills.length));
      const mkBtn = (label, axis) => el('button', {
        onclick: () => equalizeSelectedFillings(axis),
      }, label);
      box.append(el('div', { class: 'constructive-actions' },
        mkBtn('Уровнять по горизонтали', 'h'),
        mkBtn('Уровнять по вертикали', 'v')));
    } else {
      box.append(el('div', { class: 'prop-hint' },
        'Ctrl+ЛКМ — выбрать несколько заполнений, затем ПКМ для выравнивания'));
    }
    return;
  }

  if (h.kind === 'shtapik') {
    const sh = h.data;
    box.append(el('h3', { class: 'prop-sub' }, 'Штапик: ' + sh.pos));
    row('Полость', 'c' + sh.cnstr);
    row('Длина, мм', Math.round((sh.len || 0) * 1000));
    row('Ширина, мм', PROFILE_WIDTHS.shtapik);
    row('Ориентация', sh.orientation);
    row('Угол реза', (sh.alp1 ?? 45) + '° / ' + (sh.alp2 ?? 45) + '°');
    row('Материал', sh.nom);
    return;
  }

  if (h.kind === 'muntin') {
    const m = h.data;
    box.append(el('h3', { class: 'prop-sub' }, 'Раскладка (горбылёк)'));
    row('Полость', 'c' + m.cnstr);
    row('Номер', (m.index ?? 0) + 1);
    row('Ориентация', Math.abs(m.x2 - m.x1) < 1 ? 'вертикальная' : 'горизонтальная');
    return;
  }
}

/**
 * Индекс материалов изделия по ref — для подсказки на холсте.
 *
 * Каталог уже загружен для панелей (профили, фурнитура, заполнения),
 * поэтому отдельный запрос не нужен. Ключ — ref материала, то же значение,
 * что лежит в поле nom элементов схемы.
 */
let _matIndex = null;
let _matIndexSource = null;
let _matIndexAttach = null;

function materialIndex() {
  const cat = state.catalog;
  if (!cat) return null;
  // Пересобираем, только если сменился сам каталог или база приставных
  // профилей (она грузится отдельно и позже каталога).
  const attach = state.attachmentsBase || null;
  if (_matIndex && _matIndexSource === cat && _matIndexAttach === attach) return _matIndex;
  const map = new Map();
  for (const list of [cat.profiles, cat.hardware, cat.glazing, cat.colors]) {
    for (const it of list || []) {
      if (it && it.ref && !map.has(it.ref)) map.set(it.ref, it);
    }
  }
  // Приставные профили: в схеме их nom — это mat_items.id, а не legacy_ref,
  // поэтому кладём их в индекс по id. Иначе подсказка писала «не найден в базе».
  if (attach) {
    for (const key of ['dobory', 'erker', 'connector']) {
      for (const it of attach[key] || []) {
        if (!it || !it.id) continue;
        if (map.has(it.id)) continue;
        map.set(it.id, {
          ref: it.id,
          id: it.code || it.id,
          name: it.name,
          group: 'Профили',
          priceCents: it.price_cents ?? 0,
          unit: 'м.п.',
        });
      }
    }
  }
  _matIndex = map;
  _matIndexSource = cat;
  _matIndexAttach = attach;
  return map;
}

/** Материал по ref (UUID из поля nom). */
function materialByRef(ref) {
  if (!ref) return null;
  const idx = materialIndex();
  return idx ? idx.get(ref) || null : null;
}

/**
 * Удельная масса заполнения, кг/м², из карточки материала.
 *
 * В карточке это характеристика «Вес заполнения» (`ves_zapolneniya`). Если она
 * не заполнена — null, и подсказка честно пишет «не задана», а не подставляет
 * догадку: по этой массе считается вес створки, а по нему подбирается
 * фурнитура с порогом.
 */
function glazingUnitWeight(mat) {
  const n = Number(mat?.ves_zapolneniya);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Число с запятой и без хвостовых нулей: 49,67 / 24 / 3,5. */
function numText(v, digits = 2) {
  if (!Number.isFinite(v)) return '—';
  return String(Number(v.toFixed(digits))).replace('.', ',');
}

/**
 * Вес створки, кг — из последнего расчёта.
 *
 * Сервер уже посчитал его для подбора фурнитуры и положил в строку
 * `hardware`: у неё в meta есть panelId («c8-2») и weight. Считать вес
 * заново на клиенте нельзя — получилось бы два разных числа для одного
 * и того же изделия.
 *
 * Форма meta зависит от числа створок: у одиночной это объект
 * {panelId, weight}, у слитой строки — {panels: [...]}. Читаем оба вида,
 * иначе у окна с одной створкой масса не находилась бы.
 *
 * @param {number} cnstr — номер контура створки
 * @returns {number|null}
 */
function sashWeightOf(cnstr) {
  if (cnstr == null) return null;
  const prefix = 'c' + cnstr + '-';
  for (const line of state.builder.lastSpecLines || []) {
    if (line.kind !== 'hardware' || !line.meta) continue;
    const panels = Array.isArray(line.meta.panels) ? line.meta.panels : [line.meta];
    for (const p of panels) {
      if (!String(p?.panelId || '').startsWith(prefix)) continue;
      const w = Number(p.weight);
      if (Number.isFinite(w) && w > 0) return w;
    }
  }
  return null;
}

/** Фурнитура, назначенная на контур створки: {ref, name} или null. */
function sashFurnitureOf(sch, cnstr) {
  const ref = effectiveFurn(sch, cnstr);
  if (!ref) return null;
  return { ref, name: furnPresetName(ref) };
}

/**
 * Строки подсказки про створку: её масса и установленная фурнитура.
 *
 * Масса нужна не сама по себе: по ней подбирается фурнитура, и если створка
 * тяжелее предела комплекта, расчёт выдаст ошибку. Фурнитура — чтобы сразу
 * видеть, чем створка открывается, не открывая панель свойств.
 */
function sashInfoRows(sch, cnstr) {
  const weight = sashWeightOf(cnstr);
  const furn = sashFurnitureOf(sch, cnstr);
  // Вес считает сервер — и только когда есть что подбирать: он нужен, чтобы
  // отобрать детали комплекта по порогу. Без фурнитуры строки расчёта нет,
  // поэтому честно пишем, почему массы нет, а не «—».
  const weightText = weight != null
    ? numText(weight) + ' кг'
    : (furn ? 'нет расчёта' : 'не считается без фурнитуры');
  return [
    ['Масса створки', weightText],
    ['Фурнитура', furn ? furn.name : 'Без фурнитуры'],
  ];
}

/** Цена материала строкой: «175,00 ₽/м.п.» */
function materialPriceText(mat) {
  if (!mat || mat.priceCents == null) return '—';
  const rub = (mat.priceCents / 100).toFixed(2).replace('.', ',');
  const per = mat.unit ? ' / ' + mat.unit : '';
  return rub + ' ₽' + per;
}

/**
 * Описание элемента по хотзоне (наведение).
 *
 * Возвращает { title, rows } — заголовок и пары «поле: значение».
 * Состав полей: номер элемента, материал, артикул, группа, цена,
 * и размер — длина у профилей, габариты у заполнения.
 */
function describeHit(h) {
  const sch = state.builder.schema;
  const geo = sch ? buildGeometry(sch) : null;
  if (!h || !geo) return null;

  // ─── Соединение: у него нет материала, показываем правило врезки ───
  if (h.kind === 'connection') {
    const c = h.data;
    return {
      title: 'Соединение c' + c.elm1 + '–' + c.elm2,
      rows: [
        ['Правило', c.name],
        ['Вид', c.type],
        ['Вырез', c.elm1 != null ? (c.aperture_len ?? 0) + ' мм' : '—'],
        ['Элементы', (c.elm_type1 ?? '—') + ' ↔ ' + (c.elm_type2 ?? '—')],
      ],
    };
  }

  // ─── Номер элемента ───
  const elmOf = (d) => (d?.elm != null ? String(d.elm) : null);

  // ─── Ручка: деталь из базы визуализации, а не материал номенклатуры.
  // У неё нет цены за метр, зато важны модель, артикул, сторона установки
  // и высота от низа — по ним её и подбирают.
  if (h.kind === 'handle') {
    const hd = h.data;
    const model = (state.handlesList || []).find((x) => x.ref === hd.ref) || null;
    const num = elmOf(hd);
    const leaf = (geo.contours || []).find((c) => c.cnstr === hd.cnstr);
    const sideText = hd.side === 'left' ? 'слева' : 'справа';
    const height = leaf ? Math.round(hd.y - leaf.y1) : null;
    return {
      title: 'Ручка' + (model?.name ? ' «' + model.name + '»' : '') + (num ? ' №' + num : ''),
      rows: [
        ['Номер элемента', num ?? '—'],
        ['Модель', model?.name || 'не найдена в базе'],
        ['Код', model?.id || '—'],
        ['Группа', 'Ручки'],
        ['Створка', 'c' + hd.cnstr],
        ['Сторона установки', sideText],
        ['Высота от низа', height == null ? '—' : height + ' мм'],
        ['Направление откр.', hd.direction || 'не задано'],
      ],
    };
  }

  // ─── Общий набор строк по материалу ───
  // nom есть у профилей, штапика, накладок; у заполнения материал лежит
  // в поле insert контура полости.
  const matRef = h.kind === 'glass'
    ? glassMaterialRef(sch, h.data)
    : (h.data?.nom ?? null);
  const mat = materialByRef(matRef);
  // Код и артикул поставщика — разные вещи. Код (mat.id) — идентификатор
  // номенклатуры, артикул поставщика — то, по чему позицию закупают. Второй
  // есть не у всех: у цветов, служебных позиций и части заполнений его нет,
  // и тогда строки просто не показываем, а не пишем прочерк.
  const matArtSupplier = String(mat?.artikul_postavshchika ?? '').trim();
  const matRows = mat
    ? [
        ['Материал', mat.name],
        ['Код', mat.id || '—'],
        ...(matArtSupplier ? [['Артикул поставщика', matArtSupplier]] : []),
        ['Группа', mat.group || '—'],
        ['Цена за ед.', materialPriceText(mat)],
      ]
    : [['Материал', matRef ? 'не найден в базе' : 'не задан']];

  // ─── Приставной профиль: добор, эркер, соединитель рам.
  // У него важны высота профиля (она же ширина полосы в эскизе) и сторона.
  if (h.kind === 'attach') {
    const a = h.data;
    const num = elmOf(a);
    const sideText = { 'Низ': 'низ', 'Верх': 'верх', 'Лев': 'лево', 'Прав': 'право' }[a.side] || a.side;
    return {
      title: (a.elm_type || 'Профиль') + (num ? ' №' + num : ''),
      rows: [
        ['Номер элемента', num ?? '—'],
        ...matRows,
        ['Сторона', sideText],
        ['Высота профиля', Math.round(a.height) + ' мм'],
        ['Длина', Math.round((a.len || 0) * 1000) + ' мм'],
      ],
    };
  }

  if (h.kind === 'profile') {
    const p = h.data;
    const num = elmOf(p);
    // У профиля створки показываем ещё её массу и фурнитуру: это то, что
    // определяет, каким комплектом створка открывается.
    const extra = p.elm_type === 'Створка' ? sashInfoRows(sch, p.cnstr) : [];
    return {
      title: (p.elm_type || 'Профиль') + (p.pos ? ' ' + p.pos : '') + (num ? ' №' + num : ''),
      rows: [
        ['Номер элемента', num ?? '—'],
        ...matRows,
        ['Длина', Math.round((p.len || 0) * 1000) + ' мм'],
        ...extra,
      ],
    };
  }

  if (h.kind === 'impost') {
    const p = h.data;
    const num = elmOf(p);
    const len = p.len ?? (Math.abs(p.y2 - p.y1) || Math.abs(p.x2 - p.x1)) / 1000;
    return {
      title: 'Импост ' + (p.dir === 'v' ? 'вертикальный' : 'горизонтальный') + (num ? ' №' + num : ''),
      rows: [
        ['Номер элемента', num ?? '—'],
        ...matRows,
        ['Длина', Math.round((len || 0) * 1000) + ' мм'],
      ],
    };
  }

  if (h.kind === 'glass') {
    const g = h.data;
    const num = elmOf(g);
    const areaM2 = (g.w * g.h) / 1e6;
    const area = areaM2.toFixed(3).replace('.', ',');
    // Удельная масса — характеристика материала заполнения из его карточки.
    // Массу самого заполнения считаем по площади: это первое слагаемое веса
    // створки, и по нему видно, почему комплект фурнитуры упирается в предел.
    const unit = glazingUnitWeight(mat);
    const massRows = [
      ['Удельная масса', unit == null ? 'не задана в карточке' : numText(unit) + ' кг/м²'],
      ['Масса заполнения', unit == null ? '—' : numText(areaM2 * unit) + ' кг'],
    ];
    // Заполнение стоит в створке — показываем и вес створки целиком, и её
    // фурнитуру: по ним видно, влезает ли стеклопакет в предел комплекта.
    const owner = (sch.constructions || []).find((c) => c.cnstr === g.cnstr);
    const extra = owner && owner.kind === KIND_SASH ? sashInfoRows(sch, g.cnstr) : [];
    return {
      title: 'Заполнение полости c' + g.cnstr + (num ? ' №' + num : ''),
      rows: [
        ['Номер элемента', num ?? '—'],
        ...matRows,
        ...massRows,
        ['Размер', Math.round(g.w) + ' × ' + Math.round(g.h) + ' мм'],
        ['Площадь', area + ' м²'],
        ...extra,
      ],
    };
  }

  if (h.kind === 'shtapik') {
    const sh = h.data;
    const num = elmOf(sh);
    return {
      title: 'Штапик ' + (sh.pos || '') + (num ? ' №' + num : ''),
      rows: [
        ['Номер элемента', num ?? '—'],
        ...matRows,
        ['Длина', Math.round((sh.len || 0) * 1000) + ' мм'],
      ],
    };
  }

  if (h.kind === 'onlay') {
    const o = h.data;
    const num = elmOf(o);
    return {
      title: 'Накладка' + (num ? ' №' + num : ''),
      rows: [
        ['Номер элемента', num ?? '—'],
        ...matRows,
        ['Длина', Math.round((o.len || 0) * 1000) + ' мм'],
      ],
    };
  }

  if (h.kind === 'muntin') {
    const m = h.data;
    return {
      title: 'Раскладка, полость c' + m.cnstr,
      rows: [
        ['Номер элемента', String((m.index ?? 0) + 1)],
        ['Ориентация', Math.abs((m.x2 ?? 0) - (m.x1 ?? 0)) < 1 ? 'вертикальная' : 'горизонтальная'],
      ],
    };
  }

  return null;
}

/**
 * Материал заполнения для полости.
 *
 * У стекла нет своего nom: заполнение выбирается на контуре полости
 * (поле insert), а если не выбрано — берётся материал по умолчанию.
 */
function glassMaterialRef(sch, glass) {
  if (!sch) return null;
  const c = (sch.constructions || []).find((x) => x.cnstr === glass?.cnstr);
  if (c?.insert) return c.insert;
  return sch.defaultMaterials?.glazing ?? null;
}

/**
 * Показать подсказку у курсора.
 *
 * Принимает либо {title, rows} из describeHit, либо строку (тогда строки
 * разделяются переводом строки). Пустое описание скрывает подсказку.
 */
function showTip(info, px, py) {
  const canvas = $('#builder-canvas');
  if (!canvas) return;
  let tip = document.getElementById('canvas-tip');
  const empty = !info || (typeof info === 'object' && !(info.rows || []).length && !info.title);
  if (empty) { if (tip) tip.hidden = true; return; }

  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'canvas-tip';
    tip.className = 'canvas-tip';
    canvas.parentElement.append(tip);
  }

  tip.innerHTML = '';
  const obj = typeof info === 'object' ? info : { title: '', rows: String(info).split('\n').map((l) => [l, '']) };
  if (obj.title) tip.append(el('div', { class: 'tip-title' }, obj.title));
  const table = el('div', { class: 'tip-rows' });
  for (const [key, val] of obj.rows || []) {
    if (key === '' && val === '') continue;
    table.append(el('div', { class: 'tip-row' },
      el('span', { class: 'tip-key' }, key),
      el('span', { class: 'tip-val' }, val == null || val === '' ? '—' : String(val))));
  }
  tip.append(table);

  tip.hidden = false;
  // Держим подсказку внутри холста: у правого и нижнего края разворачиваем
  const w = tip.offsetWidth || 280;
  const h = tip.offsetHeight || 120;
  let left = px + 16;
  let top = py + 16;
  if (left + w > canvas.clientWidth - 8) left = Math.max(8, px - w - 16);
  if (top + h > canvas.clientHeight - 8) top = Math.max(8, py - h - 16);
  tip.style.left = left + 'px';
  tip.style.top = top + 'px';
}

/** Точка внутри полигона (алгоритм трассировки луча). */
function pointInPoly(px, py, poly) {
  if (!poly || poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Порядок выбора: сверху вниз по слоям отрисовки (вид «изнутри»).
// Первый подходящий побеждает, иначе клик по мелкой детали (раскладка, штапик)
// доставался бы стеклу или раме под ней.
const HIT_PRIORITY = {
  connection: 0, handle: 0.5, 'attach-onlay': 0.7, attach: 0.8, muntin: 1, 'profile-sash': 2, shtapik: 3,
  impost: 4, 'profile-frame': 5, onlay: 6, glass: 7,
};

/**
 * Приоритет хотзоны. Слой накладок рисуется последним на виде «снаружи»
 * (накладка ближе к наблюдателю) и до дерева на виде «изнутри» — порядок
 * выбора обязан это повторять, иначе клик по накладке достаётся импосту.
 */
function hitRank(h) {
  if (h.kind === 'profile') {
    return h.data && h.data.elm_type === 'Створка'
      ? HIT_PRIORITY['profile-sash'] : HIT_PRIORITY['profile-frame'];
  }
  if (h.kind === 'onlay') {
    return (state.builder.view || 'inside') === 'outside' ? 0.5 : HIT_PRIORITY.onlay;
  }
  return HIT_PRIORITY[h.kind] ?? 99;
}

/** Найти хотзону элемента/соединения под точкой холста. */
function hitItemAt(px, py) {
  const t = state.builder.transform;
  if (!t) return null;
  let best = null;
  let bestRank = Infinity;
  for (const h of state.builder.hitItems || []) {
    const rank = hitRank(h);
    if (rank > bestRank) continue;
    let inside;
    if (h.kind === 'connection') {
      // соединения — точка, с допуском 8 px
      inside = Math.hypot(px - h.x, py - h.y) < 8;
    } else if (h.kind === 'handle') {
      // Ручка: попадание по габариту её контура с небольшим запасом.
      // Точная проверка по фигуре здесь вредна — у ручки-скобы середина
      // пустая, и наведение в неё не показывало ничего, хотя курсор стоит
      // на ручке. Ручка нарисована поверх всего, поэтому габарита достаточно.
      const pad = 2;
      inside = px >= h.x - pad && px <= h.x + h.w + pad
        && py >= h.y - pad && py <= h.y + h.h + pad;
    } else if (h.poly) {
      // полигональные детали (стекло, штапик, накладка) — точное попадание
      inside = pointInPoly(px, py, h.poly);
    } else {
      inside = px >= h.x && px <= h.x + h.w && py >= h.y && py <= h.y + h.h;
    }
    if (inside && rank < bestRank) { best = h; bestRank = rank; }
  }
  return best;
}

function renderCanvas() {
  const canvas = $('#builder-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');

  const rect = canvas.parentElement.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.max(rect.width, 100);
  const cssH = Math.max(rect.height, 100);
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  canvas.style.width = cssW + 'px';
  canvas.style.height = cssH + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (!state.builder.schema) return;

  // Якорь масштабирования — это ЧАСТЬ ВИДА, а не разовое значение на кадр.
  // Раньше он сбрасывался после первой же перерисовки, и любое движение мыши
  // (подсветка контура под курсором) возвращало изделие в центр: пока крутишь
  // колесо, область зума «уезжала». Теперь якорь живёт до явного сброса
  // («вписать в экран») или изменения размера окна.
  const zoomAnchor = state.builder.zoomAnchor || null;

  state.builder.transform = drawSchema(ctx, cssW, cssH, state.builder.schema, {
    selectedCnstr: state.builder.selectedCnstr,
    selectedFillings: state.builder.selectedFillings || [],
    hoverCnstr: state.builder.hoverCnstr,
    hoverItem: state.builder.hoverItem || null,
    showDims: true,
    zoom: state.builder.zoom || 1,
    zoomAnchor,
    view: state.builder.view || 'inside',
    penPreview: state.builder.penPreview || null,
    snapPoint: state.builder.snapPoint || null,
    hidden: hiddenSet(state.builder.schema),
    handleSvg: state.handleSvg || null,
    furnOpenTypes: furnOpenTypeMap(),
    // Набор известных каталогу пресетов: по нему чертёж отличает «фурнитура
    // задана» от «ссылка устарела». Без него на створке с удалённым из
    // каталога пресетом оставались треугольники при пустом поле в панели.
    knownFurn: furnPresetRefs(),
  });

  // Хотзоны размерных надписей — для клика и ввода значения
  state.builder.dimHits = state.builder.transform.dimHits || [];
  state.builder.hitItems = buildHitItems(state.builder.transform, state.builder.schema);
}

/**
 * Идёт ли сейчас масштабирование колесом.
 *
 * Пока пользователь крутит колесо, элементы не выбираются и не подсвечиваются:
 * иначе подсветка «прыгает» под курсором, а случайный клик в конце зума
 * выбирает не тот элемент. Окно — 350 мс после последнего события колеса:
 * этого хватает, чтобы инерционный доворот тачпада не сработал как выбор.
 */
function zoomBusy() {
  return Date.now() < (state.builder.zoomBusyUntil || 0);
}

/** Клик по Canvas — выбор контура */
function handleCanvasClick(e) {
  const canvas = $('#builder-canvas');
  if (!canvas) return;
  // Во время зума выбор отключён
  if (zoomBusy()) return;
  const rect = canvas.getBoundingClientRect();
  const px = e.clientX - rect.left;
  const py = e.clientY - rect.top;
  const t = state.builder.transform;
  if (!t) return;

  // ─── Инструмент «перо»: рисование импоста ───
  if (state.builder.tool === 'pen') {
    handlePenClick(px, py, t);
    return;
  }

  // ─── Клик по размеру больше ничего не правит: правка — двойным щелчком ───
  const item = hitItemAt(px, py);
  if (item) {
    // Ctrl+ЛКМ по заполнению набирает несколько заполнений: их можно
    // выровнять по горизонтали или вертикали через контекстное меню.
    // Заполнением считается и стекло, и сама створка (клик по её профилю):
    // для створки равняем именно её, а не маленькое стекло внутри.
    const fillCn = fillingCnstrOf(item);
    if ((e.ctrlKey || e.metaKey) && fillCn) {
      toggleFillingSelection(fillCn);
      return;
    }
    state.builder.selectedItem = item;
    // Обычный клик по заполнению сбрасывает набор, но само заполнение
    // остаётся единственным выбранным — так видно, что именно равняем.
    state.builder.selectedFillings = fillCn ? [fillCn] : [];
    // Стекло принадлежит полости: подсвечиваем и контур, чтобы работали
    // «Свойства створки» и дерево контуров, но панель показывает сам элемент.
    const cn = item.data && item.data.cnstr;
    if (cn && (item.kind === 'glass' || item.kind === 'shtapik' || item.kind === 'muntin')) {
      state.builder.selectedCnstr = cn;
      renderContourTree();
      renderCanvas();
    }
    renderItemProps(item);
    switchPropsTab('element');
    return;
  }

  const cnstr = hitContour(px, py, t, state.builder.schema);
  if (cnstr > 0) {
    state.builder.selectedItem = null;
    state.builder.selectedFillings = [];
    selectCell(cnstr);
    return;
  }
  state.builder.selectedCnstr = null;
  state.builder.selectedFillings = [];
  renderContourTree();
  renderElementProps();
  renderCanvas();
}

/**
 * Полость, заполнением которой является кликнутый элемент.
 *
 * Заполнение — это стеклопакет, но для створки им считается и сама створка:
 * у створки стекло маленькое и тонкое, попасть в него сложно, а равнять
 * пользователь хочет створки. Поэтому клик по профилю створки тоже даёт
 * её полость — и для набора Ctrl+ЛКМ, и для пунктов «Уровнять».
 *
 * @returns {number|null} номер полости или null
 */
function fillingCnstrOf(item) {
  if (!item || !item.data) return null;
  if (item.kind === 'glass') return item.data.cnstr ?? null;
  if (item.kind === 'profile' && item.data.elm_type === 'Створка') return item.data.cnstr ?? null;
  return null;
}

/**
 * Добавить/убрать заполнение в наборе для выравнивания (Ctrl+ЛКМ).
 * Набор — это номера полостей, в которых лежат выбранные заполнения.
 */
function toggleFillingSelection(cnstr) {
  const cur = state.builder.selectedFillings || [];
  const i = cur.indexOf(cnstr);
  if (i >= 0) cur.splice(i, 1);
  else cur.push(cnstr);
  state.builder.selectedFillings = cur;
  state.builder.selectedCnstr = cur.length ? cur[cur.length - 1] : null;
  state.builder.selectedItem = null;
  renderContourTree();
  renderCanvas();
  renderElementProps();
  if (cur.length) {
    const names = cur.map((c) => '#' + c).join(', ');
    toast(cur.length > 1
      ? `Выбрано заполнений: ${cur.length} (${names}) — ПКМ для выравнивания`
      : `Выбрано заполнение #${cur[0]}`);
  } else {
    toast('Выбор заполнений снят');
  }
}

/** Выровнять выбранные заполнения по оси. */
function equalizeSelectedFillings(axis) {
  const schema = state.builder.schema;
  const list = state.builder.selectedFillings || [];
  if (!schema || list.length < 2) {
    toast('Выберите два и более заполнения: Ctrl+ЛКМ', true);
    return;
  }
  pushHistory();
  const res = equalizeFillings(schema, list, axis);
  if (!res.ok) {
    toast(res.reason || 'Не удалось выровнять', true);
    return;
  }
  recalcCells();
  const what = axis === 'h' ? 'по горизонтали' : 'по вертикали';
  toast(`Заполнения выровнены ${what}: ${res.count}`);
}

/** Найти размерную надпись под курсором. */
function hitDimension(px, py) {
  const hits = state.builder.dimHits || [];
  for (const h of hits) {
    if (px >= h.x && px <= h.x + h.w && py >= h.y && py <= h.y + h.h) return h;
  }
  return null;
}

/**
 * Инлайн-редактор размера прямо на эскизе: поле ввода, зелёная галочка для
 * утверждения и красный крестик для отмены. Позиционируется над размерной
 * надписью, по которой щёлкнули двойным щелчком.
 */
function editDimension(hit) {
  const box = $('#dim-editor');
  const inp = $('#dim-editor-input');
  const canvas = $('#builder-canvas');
  if (!box || !inp || !canvas || !hit) return;

  // Справочные размеры не правим: общий габарит складывается из рамы и высоты
  // доборов, а высота добора задана материалом. Подсказываем, что менять.
  if (hit.readOnly) {
    if (hit.kind === 'fill-width' || hit.kind === 'fill-height') {
      toast('Размер задаётся заполнением: его определяют отступ стекла и ширины сторон створки');
    } else if (hit.kind === 'attach-size') {
      toast(`Высота добора ${hit.label} мм задана материалом — выберите другой профиль`);
    } else {
      toast('Общий габарит = рама + высота доборов. Меняйте габарит изделия');
    }
    return;
  }

  const isWidth = hit.kind === 'width';
  const isHeight = hit.kind === 'height';
  const isImpost = hit.kind === 'impost-dist' || hit.kind === 'impost';
  // Внутренний размер между двумя соседними импостами
  const isSpan = hit.kind === 'impost-span';
  const schema = state.builder.schema;
  if (!schema) return;

  const startVal = isWidth ? Math.round(schema.width)
    : isHeight ? Math.round(schema.height)
      : isSpan ? Math.round(hit.to - hit.from)
        : Math.round(hit.pos);

  // Старое значение нужно, чтобы понять направление правки
  state.builder.dimEdit = { hit, from: startVal, isWidth, isHeight, isImpost, isSpan };
  inp.value = String(startVal);
  inp.step = isImpost || isSpan ? '1' : '10';
  box.hidden = false;

  // Ставим редактор рядом с подписью так, чтобы само число оставалось
  // видимым, и не выходим за пределы холста.
  // Горизонтальный размер — над подписью; вертикальный — слева от неё.
  // Размеры блока берём после показа: они зависят от шрифта и padding.
  const cw = canvas.clientWidth;
  const ch = canvas.clientHeight;
  const bw = box.offsetWidth || 172;
  const bh = box.offsetHeight || 34;
  const isVertDim = hit.kind === 'height'
    || ((hit.kind === 'impost-dist' || hit.kind === 'impost-span') && hit.dir === 'h');
  let left;
  let top;
  if (isVertDim) {
    left = hit.x - bw - 8;
    if (left < 2) left = Math.min(cw - bw - 2, hit.x + hit.w + 8);
    top = Math.max(2, Math.min(ch - bh - 2, hit.y + hit.h / 2 - bh / 2));
  } else {
    left = Math.max(2, Math.min(cw - bw - 2, hit.x + hit.w / 2 - bw / 2));
    top = hit.y - bh - 8;
    if (top < 2) top = Math.min(ch - bh - 2, hit.y + hit.h + 8);
  }
  box.style.left = left + 'px';
  box.style.top = top + 'px';

  inp.focus();
  inp.select();
}

/** Скрыть инлайн-редактор размера. */
function closeDimEditor() {
  const box = $('#dim-editor');
  if (box) box.hidden = true;
  state.builder.dimEdit = null;
}

/**
 * Утвердить введённый размер.
 *
 * Направление правки: при увеличении размера элемент смещается вправо
 * (ширина, позиция вертикального импоста) или вверх (высота, позиция
 * горизонтального импоста). При уменьшении — влево или вниз. Начало
 * координат схемы закреплено в левом нижнем углу, поэтому увеличение
 * габарита растит изделие вправо и вверх, а уменьшение подтягивает к
 * началу координат.
 */
function applyDimEdit() {
  const st = state.builder.dimEdit;
  const inp = $('#dim-editor-input');
  const schema = state.builder.schema;
  if (!st || !inp || !schema) { closeDimEditor(); return; }

  const v = Math.round(Number(inp.value));
  if (!Number.isFinite(v) || v <= 0) {
    toast('Введите положительное число', true);
    return;
  }
  const { hit, isWidth, isHeight, isImpost, isSpan, from } = st;
  if (v === from) { closeDimEditor(); return; }

  // Минимальный габарит изделия и минимальная полость — как в серверной валидации
  const MIN_ITEM = 300;
  if ((isWidth || isHeight) && v < MIN_ITEM) {
    toast(`Габарит не может быть меньше ${MIN_ITEM} мм`, true);
    return;
  }

  pushHistory();
  closeDimEditor();

  if (isWidth || isHeight) {
    // Ось, вдоль которой растёт изделие: ширина — вправо, высота — вверх
    const growsRight = isWidth && v > from;
    const growsUp = isHeight && v > from;
    const shrinksLeft = isWidth && v < from;
    const shrinksDown = isHeight && v < from;
    if (isWidth) resizeSchema(schema, v, schema.height);
    else resizeSchema(schema, schema.width, v);
    recalcCells();
    const dir = growsRight || growsUp ? 'увеличено' : (shrinksLeft || shrinksDown ? 'уменьшено' : 'изменено');
    toast(`${isWidth ? 'Ширина' : 'Высота'} ${dir}: ${from} → ${v} мм`);
    return;
  }

  if (isSpan) {
    // Звено последовательной цепочки размеров. Двигается та ось, что стоит на
    // дальнем конце звена; начало отсчёта (левый/нижний край звена) остаётся.
    // У последнего звена дальний конец — неподвижный край изделия, поэтому
    // импост отъезжает от края: при увеличении размера — влево или вниз.
    const extent = hit.extent ?? (hit.dir === 'v' ? schema.width : schema.height);
    const movePos = hit.movePos ?? hit.to;
    const newPos = hit.last ? extent - v : (hit.anchor ?? hit.from) + v;
    const MIN = 50;
    if (!(newPos > MIN && newPos < extent - MIN)) {
      toast(`Размер не помещается: элемент вышел бы за габарит (${Math.round(extent)} мм)`, true);
      return;
    }
    // Размер — это расстояние между осями, поэтому переезжает вся ось целиком,
    // включая половины разрезанного импоста.
    if (!moveImpostAxisInSchema(schema, hit.dir, movePos, newPos)) {
      toast('Импост не помещается: полость получится слишком узкой', true);
      return;
    }
    recalcCells();
    const dirName = hit.dir === 'v'
      ? (newPos > movePos ? 'вправо' : 'влево')
      : (newPos > movePos ? 'вверх' : 'вниз');
    toast(`Размер: ${from} → ${v} мм, импост смещён ${dirName}`);
    return;
  }

  if (isImpost) {
    // Позиция импоста: больше — правее (вертикальный) или выше (горизонтальный)
    const extent = hit.dir === 'v' ? schema.width : schema.height;
    if (v >= extent - 1) {
      toast(`Позиция должна быть меньше габарита (${Math.round(extent)} мм)`, true);
      return;
    }
    // На одной оси может стоять несколько частей (половины разрезанного
    // импоста). Если размер один на всю ось — двигаем ось целиком, иначе
    // части разъедутся и чертёж рассыплется.
    const elms = Array.isArray(hit.elms) ? hit.elms : null;
    if (elms && elms.length > 1) {
      const moved = moveImpostAxisInSchema(schema, hit.dir, hit.pos, v);
      if (!moved) {
        toast('Импост не помещается: полость получится слишком узкой', true);
        return;
      }
      recalcCells();
    } else {
      moveImpost(hit, v);
    }
    const dirName = hit.dir === 'v'
      ? (v > from ? 'вправо' : 'влево')
      : (v > from ? 'вверх' : 'вниз');
    toast(`Импост смещён ${dirName}: ${from} → ${v} мм`);
  }
}

/** Найти импост по попавшему элементу чертежа. */
function findImpostByHit(hit) {
  const schema = state.builder.schema;
  if (!schema) return null;
  const dir = hit.dir || (hit.data && hit.data.dir) || 'v';
  const pos = hit.pos ?? (hit.data && hit.data.pos);
  const elm = hit.elm ?? (hit.data && hit.data.elm);
  const cands = schema.coordinates.filter((c) => c.elm_type === 'Импост');
  // Сначала по номеру элемента: у частей разрезанного импоста dir и pos
  // СОВПАДАЮТ (обе части на одной оси), различаются только elm и диапазон
  // вдоль оси. Поиск по dir+pos возвращал первую часть — удалялся не тот
  // импост, по которому кликнули, а противоположный.
  if (elm !== undefined && elm !== null) {
    const byElm = cands.find((c) => c.elm === elm);
    if (byElm) return byElm;
  }
  if (pos !== undefined && pos !== null) {
    const exact = cands.find((c) => c.dir === dir && Math.abs((dir === 'v' ? c.x1 : c.y1) - pos) < 1);
    if (exact) return exact;
  }
  return cands[0] || null;
}

/**
 * Удалить импост. Полости по обе стороны сливаются обратно в родителя,
 * чтобы не оставалось «висящих» частей без импоста.
 */
function removeImpost(imp) {
  const schema = state.builder.schema;
  if (!schema || !imp) return;
  pushHistory();
  // Логика в движке: родитель снова становится одной полостью, проёмы сливаются.
  removeImpostFromSchema(schema, imp);
  recalcCells();
  toast('Импост удалён');
}

/** Ключи элементов всего импоста: части разрезанного импоста — одна деталь. */
function impostRemovalKeys(imp) {
  const schema = state.builder.schema;
  if (!schema || !imp) return [];
  // У разрезанного импоста части хранят splitOf — номер исходной детали.
  const root = imp.splitOf ?? imp.elm;
  const keys = [];
  for (const c of schema.coordinates || []) {
    if (c.elm_type !== 'Импост') continue;
    if (c.elm === root || c.splitOf === root) keys.push(`impost:${c.elm}`);
  }
  return keys.length ? keys : [`impost:${imp.elm}`];
}

/**
 * Удалить импост, не сливая полости: разрыв в заполнении остаётся как есть.
 *
 * В отличие от «Удалить импост», который убирает деталь структурно и
 * возвращает родителю одну полость, здесь импост помечается удалённым:
 * его полоса не рисуется, его материал и накладка уходят из спецификации,
 * а контуры и стёкла остаются разделёнными — между ними остаётся та же
 * пустая полоса, что занимал импост. Вернуть деталь можно пунктом «Вернуть
 * удалённые элементы».
 */
function removeImpostWithGap(imp) {
  const schema = state.builder.schema;
  if (!schema || !imp) return;
  pushHistory();
  const keys = impostRemovalKeys(imp);
  const added = removeElements(schema, keys);
  if (!added.length) {
    toast('Импост уже удалён', true);
    return;
  }
  if (state.builder.selectedItem
    && keys.includes(state.builder.selectedItem.key)) {
    state.builder.selectedItem = null;
    renderItemProps(null);
  }
  recalcCells();
  toast('Импост удалён, разрыв в заполнении остался');
}

/** Переместить импост в новую позицию (абсолютные координаты схемы). */
function moveImpost(hit, newPos) {
  const schema = state.builder.schema;
  if (!schema) return;
  // Сквозной импост состоит из частей: на пересечении с другим импостом он
  // распадается на половины. Двигать их порознь нельзя — на эскизе получались
  // две полосы на разной высоте. Логика в движке: он двигает весь импост целиком.
  const imp = findImpostByHit(hit);
  if (!imp) return;
  const moved = moveImpostInSchema(schema, imp.elm ?? imp, newPos);
  if (!moved) {
    toast('Импост не помещается: полость получится слишком узкой', true);
    return;
  }
  recalcCells();
  toast('Импост перемещён на ' + Math.round(newPos) + ' мм');
}

// ─── Рисование импоста пером ─────────────────────────────────────────

/** Найти ближайший профиль рамы для привязки. */
function snapToProfile(mx, my, schema, vertical) {
  const geo = buildGeometry(schema);
  const tol = 60; // мм

  // Границы изделия
  const xs = [0, schema.width];
  const ys = [0, schema.height];
  // Границы полостей
  for (const l of geo.contours) { xs.push(l.x1, l.x2); ys.push(l.y1, l.y2); }

  const snapX = xs.reduce((best, x) => Math.abs(x - mx) < Math.abs(best - mx) ? x : best, xs[0]);
  const snapY = ys.reduce((best, y) => Math.abs(y - my) < Math.abs(best - my) ? y : best, ys[0]);

  return {
    x: Math.abs(snapX - mx) < tol ? snapX : mx,
    y: Math.abs(snapY - my) < tol ? snapY : my,
    snappedX: Math.abs(snapX - mx) < tol,
    snappedY: Math.abs(snapY - my) < tol,
  };
}

function handlePenClick(px, py, t) {
  const { mx, my } = t.toModel(px, py);
  const schema = state.builder.schema;
  if (!schema) return;

  const start = state.builder.penStart;
  if (!start) {
    // Первый клик — начало линии. Привязываем к ближайшему профилю.
    const snapped = snapToProfile(mx, my, schema, true);
    state.builder.penStart = { x: snapped.x, y: snapped.y };
    renderCanvas();
    return;
  }

  // Второй клик — определяем направление и ставим импост
  const dx = Math.abs(mx - start.x);
  const dy = Math.abs(my - start.y);
  const vertical = dy > dx;

  state.builder.penStart = null;
  state.builder.penPreview = null;
  state.builder.snapPoint = null;

  // Позиция импоста — координата по оси деления, с привязкой к профилям
  const snapped = snapToProfile(vertical ? start.x : mx, vertical ? my : start.y, schema, vertical);
  const pos = Math.round(vertical ? snapped.x : snapped.y);

  const lo = 100;
  const hi = vertical ? schema.width - 100 : schema.height - 100;
  if (pos < lo || pos > hi) {
    toast('Импост слишком близко к краю', true);
    renderCanvas();
    return;
  }

  pushHistory();
  try {
    // Режем полость, в которую попал импост, а не корень: иначе при втором импосте
    // полости не совпадают с импостами и слои (створка, штапик) дублируются.
    // splitContour принимает локальную позицию; offset переводит её в абсолютную для элемента.
    const host = layoutContours(schema)
      .filter((l) => (vertical ? (pos > l.x1 + 2 && pos < l.x2 - 2) : (pos > l.y1 + 2 && pos < l.y2 - 2)))
      .sort((a, b) => (vertical ? (a.x2 - a.x1) - (b.x2 - b.x1) : (a.y2 - a.y1) - (b.y2 - b.y1)))[0];
    if (host) {
      const localPos = Math.round(vertical ? pos - host.x1 : pos - host.y1);
      const offset = vertical ? host.x1 : host.y1;
      const contour = schema.constructions.find((c) => c.cnstr === host.cnstr);
      const opts = { offset };
      // Границы торцов импоста — внутри полости (в её координатах)
      opts.from = 0;
      opts.to = vertical
        ? Math.round(contour?.y || (host.y2 - host.y1))
        : Math.round(contour?.x || (host.x2 - host.x1));
      splitContour(schema, host.cnstr, vertical ? 'v' : 'h', localPos, opts);
    } else {
      const root = rootContour(schema);
      splitContour(schema, root.cnstr, vertical ? 'v' : 'h', pos);
    }
    // Импост сквозной: делим ВСЕ полости по его оси, а не только ту, где кликнули.
    // Иначе в соседней полости импост нарисован, а заполнение остаётся целым.
    splitCrossedLeaves(schema);
    // Пересечения делим сразу: более поздний импост режется на части у встречного
    applyCrossings(schema);
    recalcCells();
    toast('Импост ' + (vertical ? 'вертикальный' : 'горизонтальный') + ' на ' + pos + ' мм');
  } catch (e) {
    toast(e.message, true);
  }
}

/** Дерево контуров в левой панели */
function renderContourTree() {
  const box = $('#constructions-tree');
  if (!box) return;
  box.innerHTML = '';

  const schema = state.builder.schema;
  if (!schema) return;

  const children = new Map();
  for (const c of schema.constructions) {
    if (c.parent === 0) continue;
    if (!children.has(c.parent)) children.set(c.parent, []);
    children.get(c.parent).push(c);
  }

  // Контуры, реально видимые на чертеже (листья раскладки), и слои накладок
  const geo = buildGeometry(schema);
  const leafSet = new Set(geo.contours.map((l) => l.cnstr));
  const onlaySet = new Set();
  for (const c of schema.constructions) {
    const elms = (schema.allElements || schema.coordinates || []).filter((e) => e.cnstr === c.cnstr);
    if (elms.length && elms.every((e) => e.elm_type === 'Ряд' || e.elm_type === 'Раскладка')) {
      onlaySet.add(c.cnstr);
    }
  }

  const root = rootContour(schema);
  const renderNode = (c, level) => {
    const isSel = c.cnstr === state.builder.selectedCnstr;
    const isSash = isSashContour(schema, c.cnstr);
    const isRoot = c.parent === 0;
    const isOnlay = onlaySet.has(c.cnstr);
    const isPanel = leafSet.has(c.cnstr);
    const dim = Math.round(c.x) + '×' + Math.round(c.y);

    const row = el('div', {
      class: 'contour-row' + (isSel ? ' selected' : '') + (isOnlay ? ' contour-onlay' : ''),
      style: 'paddingLeft:' + (level * 12 + 4) + 'px',
    },
    // чекбокс видимости слоя (как в гайде)
    el('span', {
      class: 'contour-vis' + (state.builder.hiddenCnstr?.has(c.cnstr) ? '' : ' on'),
      title: 'Видимость слоя',
      onclick: (ev) => {
        ev.stopPropagation();
        state.builder.hiddenCnstr = state.builder.hiddenCnstr || new Set();
        if (state.builder.hiddenCnstr.has(c.cnstr)) state.builder.hiddenCnstr.delete(c.cnstr);
        else state.builder.hiddenCnstr.add(c.cnstr);
        renderContourTree();
        renderCanvas();
      },
    }, state.builder.hiddenCnstr?.has(c.cnstr) ? '' : '✓'),
    el('span', { class: 'contour-name' },
      isRoot ? 'Рама' : (isOnlay ? 'Накладка' : (isSash ? 'Створка' : 'Глухая')),
      ' ', el('span', { class: 'contour-dim' }, dim),
    ),
    el('span', { class: 'contour-actions' },
      !isRoot && !isOnlay ? el('button', {
        class: 'mini' + (isSash ? ' on' : ''),
        title: isSash ? 'Сделать глухой' : 'Сделать створкой',
        onclick: (ev) => { ev.stopPropagation(); toggleContourSash(c.cnstr); },
      }, isSash ? '🪟' : '▢') : null,
      !isRoot ? el('button', {
        class: 'mini danger',
        title: 'Удалить контур',
        onclick: (ev) => { ev.stopPropagation(); removeContour(c.cnstr); },
      }, '✕') : null,
    ));

    row.addEventListener('click', () => selectCell(c.cnstr));
    box.append(row);

    const kids = children.get(c.cnstr) || [];
    for (const k of kids) renderNode(k, level + 1);
  };

  renderNode(root, 0);

  // Список импостов
  const imposts = schema.coordinates.filter((c) => c.elm_type === 'Импост');
  if (imposts.length) {
    box.append(el('div', { class: 'impost-list' },
      ...imposts.map((imp) => {
        const coord = imp.dir === 'v' ? imp.x1 : imp.y1;
        return el('div', { class: 'impost-item' },
          el('span', {}, (imp.dir === 'v' ? 'Верт. ' : 'Гор. ') + Math.round(coord) + ' мм'),
        );
      }),
    ));
  }
}

/** Вкладка «Свойства створки» — направление открывания, фурнитура, ручка. */
function renderSashProps() {
  const box = $('#sash-props');
  if (!box) return;
  box.innerHTML = '';

  const schema = state.builder.schema;
  const cnstr = state.builder.selectedCnstr;
  if (!schema || !cnstr) {
    box.append(el('p', { class: 'muted' }, 'Выделите створку на чертеже'));
    return;
  }

  const c = schema.constructions.find((x) => x.cnstr === cnstr);
  if (!c || !isSashContour(schema, cnstr)) {
    box.append(el('p', { class: 'muted' }, 'Выделенный контур — не створка'));
    return;
  }

  const title = 'Створка №' + cnstr + ' ' + Math.round(c.x) + '×' + Math.round(c.y);
  box.append(el('div', { class: 'psub', style: 'margin-top:0;padding-top:0;border:0' }, title));

  // ─── Ошибки подбора фурнитуры ───
  // Размер и вес створки сверяет сервер при развороте состава: у пресета
  // хранятся допустимые длины сторон и предел веса. Показываем здесь же, где
  // выбирается фурнитура: иначе ошибка всплывала бы только при сохранении.
  const furnErrors = furnProblemsOf(cnstr);
  if (furnErrors.length) {
    const block = el('div', { class: 'sash-errors', role: 'alert' });
    for (const p of furnErrors) {
      block.append(el('p', { class: 'prop-hint danger' }, '⚠ ' + p.message));
    }
    box.append(block);
  }

  // Фурнитура
  const effFurn = effectiveFurn(schema, cnstr);
  const furnSel = el('select', {});
  furnSel.append(el('option', { value: '' }, '— не задана —'));
  for (const f of furnPresetOptions()) {
    const opt = el('option', { value: f.ref }, f.name || f.ref.slice(0, 8));
    if (effFurn === f.ref) opt.selected = true;
    furnSel.append(opt);
  }
  furnSel.addEventListener('change', () => {
    pushHistory();
    const cc = state.builder.schema.constructions.find((x) => x.cnstr === cnstr);
    if (cc) { cc.furn = furnSel.value || null; recalcCells(); }
  });
  box.append(el('label', { class: 'pf' }, 'Фурнитура', furnSel));

  // Направление открывания — ключевое поле из гайда
  const effDir = effectiveDirection(schema, cnstr);
  const dirSel = el('select', {});
  for (const [v, t] of [['', '— не задано —'], ['Левое', 'Левое'], ['Правое', 'Правое']]) {
    const opt = el('option', { value: v }, t);
    if (effDir === v) opt.selected = true;
    dirSel.append(opt);
  }
  dirSel.addEventListener('change', () => {
    pushHistory();
    const cc = state.builder.schema.constructions.find((x) => x.cnstr === cnstr);
    if (cc) { cc.direction = dirSel.value; recalcCells(); }
  });
  box.append(el('label', { class: 'pf' }, 'Направление откр.', dirSel));

  // Ручка — из базы ручек (элементы визуализации). Хранится отдельно от
  // фурнитуры: фурнитура задаёт механизм, ручка — то, что видно на эскизе.
  const curHandle = c.handle || null;
  const handleSel = el('select', {});
  handleSel.append(el('option', { value: '' }, '— без ручки —'));
  for (const hd of (state.handlesList || [])) {
    const opt = el('option', { value: hd.ref }, hd.name || hd.ref.slice(0, 8));
    if (curHandle === hd.ref) opt.selected = true;
    handleSel.append(opt);
  }
  handleSel.addEventListener('change', () => {
    pushHistory();
    const cc = state.builder.schema.constructions.find((x) => x.cnstr === cnstr);
    if (cc) {
      cc.handle = handleSel.value || null;
      // Снятая ручка не должна возвращаться по наследству от родителя
      if (!cc.handle) cc.fix_ruch = -1;
      else if (cc.fix_ruch === -1) cc.fix_ruch = 0;
      recalcCells();
    }
  });
  box.append(el('label', { class: 'pf' }, 'Ручка', handleSel));

  // Высота ручки
  const effRuch = effectiveRuch(schema, cnstr);
  const hrInp = el('input', { type: 'number', value: String(effRuch || 0), min: '0', max: '1500', step: '10' });
  hrInp.addEventListener('change', () => {
    pushHistory();
    const cc = state.builder.schema.constructions.find((x) => x.cnstr === cnstr);
    if (cc) { cc.h_ruch = Number(hrInp.value) || 0; recalcCells(); }
  });
  box.append(el('label', { class: 'pf' }, 'Ручка, мм', hrInp));

  // Порядок важен — напоминание из гайда
  box.append(el('div', { class: 'callout note', style: 'font-size:11.5px' },
    'Сначала задайте фурнитуру, затем направление открывания — иначе соединения створки могут не создаться.'));
}

function renderCellCards() { renderContourTree(); }

/** Переключить вкладку правой панели по имени. */
function switchPropsTab(name) {
  const btn = document.querySelector(`.ptab[data-ptab="${name}"]`);
  if (btn) btn.click();
}

// ─── Оформление изделия: цвет снаружи и изнутри ───────────────────────
//
// Дерево-алюминиевое окно красится по-разному с двух сторон: снаружи это
// алюминиевые накладки (палитра RAL), изнутри — дерево (Sikkens). В движке
// это `onlayColor` и `woodColor`, а в заказе они лежат рядом со схемой в
// `spec.colors`, потому что сам движок цвета не сохраняет.

/** Палитра для стороны: снаружи RAL, изнутри — тона дерева. */
function paletteFor(side) {
  const pal = state.palettes || {};
  if (side === 'outside') return pal.ral || [];
  return [...(pal.sikkens || []), ...(pal.wood || [])];
}

/** Цвет из палитры по ссылке (для подписи и образца). */
function paletteColor(side, ref) {
  if (!ref) return null;
  return paletteFor(side).find((c) => c.ref === ref || c.id === ref) || null;
}

/** Текущее оформление конструктора в виде, который хранит заказ. */
function itemColorsOfState() {
  const wood = paletteColor('inside', COLOR_STATE.woodColor);
  const alu = paletteColor('outside', COLOR_STATE.onlayColor);
  return {
    inside: {
      ref: COLOR_STATE.woodColor || '',
      hex: COLOR_STATE.woodHex || wood?.hex || '',
      name: wood?.name || '',
      // Порода задаёт рисунок волокон, а не тон. Без неё эскиз в заказе
      // потерял бы текстуру: движок рисует её по этому названию.
      texture: COLOR_STATE.woodTexture || '',
    },
    outside: {
      ref: COLOR_STATE.onlayColor || '',
      hex: COLOR_STATE.onlayHex || alu?.hex || '',
      name: alu?.name || '',
    },
  };
}

/** Применить оформление позиции к конструктору. */
function applyItemColors(colors) {
  if (!colors) return;
  const pick = (side, c) => {
    if (!c) return;
    const found = paletteColor(side, c.ref);
    const hex = c.hex || found?.hex || '';
    if (side === 'outside') setColors({ onlayColor: c.ref || '', onlayHex: hex });
    else {
      setColors({
        woodColor: c.ref || '',
        woodHex: hex,
        woodTexture: c.texture || '',
      });
    }
  };
  pick('outside', colors.outside);
  pick('inside', colors.inside);
}

/** Оформление сохранённой позиции заказа. */
function itemColorsOf(it) {
  const c = it?.spec?.colors;
  return {
    outside: c?.outside ?? { ref: '', hex: '', name: '' },
    inside: c?.inside ?? { ref: '', hex: '', name: '', texture: '' },
  };
}

/**
 * Палитра отрисовки для позиции заказа.
 *
 * Движок берёт цвета из общего состояния конструктора, а в заказе у каждого
 * изделия свои. Рисовать эскиз по общему состоянию нельзя: тогда все эскизы
 * красились бы под последнее сохранённое окно. Поэтому палитру собираем из
 * оформления самой позиции и передаём в drawSchema.
 *
 * Позиции без сохранённого оформления получают цвета по умолчанию — те же,
 * что были до появления выбора цвета.
 *
 * @param {object} it — позиция заказа
 * @returns {object} палитра для drawSchema
 */
function itemPalette(it) {
  const c = itemColorsOf(it);
  return resolvePalette({
    woodHex: c.inside.hex || '',
    onlayHex: c.outside.hex || '',
    woodTexture: c.inside.texture || '',
    woodColor: c.inside.ref || '',
  });
}

/**
 * Типы фурнитуры изделия: какие пресеты стоят на его створках.
 *
 * В карточке заказа одна колонка «Тип фурнитуры», а створок в окне может быть
 * несколько. Возвращаем уникальные ссылки в порядке появления, чтобы было
 * видно и «один комплект», и «разные».
 *
 * @returns {string[]} ссылки на пресеты
 */
function itemFurnRefs(it) {
  const schema = it?.spec?.schema;
  if (!schema || !Array.isArray(schema.constructions)) return [];
  const refs = [];
  for (const c of schema.constructions) {
    // Створки и контуры, на которых фурнитура уже стоит
    if (Number(c.kind) !== 5 && !c.furn) continue;
    if (c.furn && !refs.includes(c.furn)) refs.push(c.furn);
  }
  return refs;
}

/**
 * Есть ли в изделии створки.
 *
 * Фурнитуру ставить не на что, если окно глухое: механизм крепится к створке,
 * а не к раме. Признак створки тот же, что у движка (`isSashContour`):
 * контур с `kind = KIND_SASH` или элемент «Створка» в координатах. Одного
 * `kind` мало — у схем, собранных из шаблона, вид контура может быть задан
 * только элементом.
 *
 * @param {object} it — позиция заказа
 * @returns {boolean}
 */
function itemHasSashes(it) {
  const schema = it?.spec?.schema;
  if (!schema || !Array.isArray(schema.constructions) || !schema.constructions.length) return false;
  if (schema.constructions.some((c) => Number(c.kind) === KIND_SASH)) return true;
  // Вид контура может быть задан только элементом «Створка»
  const elms = schema.allElements || schema.coordinates || [];
  return elms.some((e) => e.elm_type === 'Створка');
}

/**
 * Название пресета фурнитуры по ссылке. */
function furnPresetName(ref) {
  if (!ref) return '— не задана —';
  const p = (state.furnPresets || []).find((x) => x.ref === ref);
  return p?.name || ref.slice(0, 8);
}

/**
 * Подпись колонки «Тип фурнитуры» для позиции заказа.
 * @returns {{text:string, mixed:boolean}}
 */
function itemFurnLabel(it) {
  const refs = itemFurnRefs(it);
  if (!refs.length) return { text: '— не задана —', mixed: false };
  if (refs.length === 1) return { text: furnPresetName(refs[0]), mixed: false };
  return { text: `разные (${refs.length})`, mixed: true };
}

/**
 * Ошибки сохранённой позиции заказа — для плашки «Есть ошибки».
 *
 * Сводку считает сервер в момент сохранения изделия и кладёт в payload
 * позиции (`spec.errors`). Поэтому плашка не зависит от текущего каталога и
 * цен: если окно сохранили с ошибкой, заказ помнит об этом.
 *
 * Позиции, сохранённые до появления сводки, плашки не получают: в них лежат
 * только старые предупреждения расчёта, а в них могли попасть числа по чужой
 * шкале (лист геометрии вместо проёма каталога) — такие предупреждения врут.
 * Показать ложную ошибку хуже, чем не показать никакой: пользователь пойдёт
 * править исправное окно. Такие позиции получат плашку после пересохранения —
 * при следующем сохранении изделия сводка пересчитывается и записывается заново.
 *
 * @param {object} it — позиция заказа
 * @returns {{count:number, items:object[]}}
 */
function itemErrorsOf(it) {
  const saved = it?.spec?.errors;
  if (!saved || typeof saved.count !== 'number') return { count: 0, items: [] };
  return { count: saved.count, items: Array.isArray(saved.items) ? saved.items : [] };
}

/**
 * Плашка «Есть ошибки» для строки заказа.
 *
 * Подсказка перечисляет причины: по ней видно, что именно править, не
 * открывая окно в конструкторе.
 *
 * @param {{count:number, items:object[]}} errors
 * @returns {HTMLElement}
 */
function itemErrorsBadge(errors) {
  const list = (errors.items || []).map((e) => '• ' + e.message).join('\n');
  return el('span', {
    class: 'ind danger item-errors',
    title: list || 'В изделии есть ошибки',
    role: 'status',
  }, 'Есть ошибки');
}

/**
 * Размер проёма створки — в тех же единицах, что пределы каталога фурнитуры.
 *
 * Пределы фурнитуры заданы в терминах проёма эталонной модели: габарит
 * контура минус 36 мм. Этот размер движок держит в `w`/`h` контура и
 * синхронизирует с `x`/`y` при любой правке геометрии.
 *
 * Раньше здесь брался лист геометрии. Он считает физический размер створки
 * по профилям нашей системы — другая шкала, и смешение давало неверные
 * размеры в сообщении об ошибке: створка 500 мм проверялась как 418 мм и не
 * проходила по минимуму 420 мм, хотя в единицах каталога она 464 мм. Лист
 * к тому же может выйти шире своего контура (864 при контуре 814), то есть
 * «проём» больше габарита — чего не бывает.
 *
 * Тот же порядок источников, что на сервере, — панель и расчёт не расходятся.
 *
 * @param {number} cnstr
 * @returns {{width:number, height:number}}
 */
function furnOpeningOf(cnstr) {
  const schema = state.builder.schema;
  const contour = (schema?.constructions || []).find((c) => c.cnstr === cnstr);
  const INSET = 18;
  const x = Number(contour?.x) || 0;
  const y = Number(contour?.y) || 0;
  const w = Number(contour?.w) || 0;
  const h = Number(contour?.h) || 0;

  // Ограничиваем габаритом: проём не может быть больше контура
  const fit = (value, outer) => {
    const n = Number(value) || 0;
    if (!(n > 0)) return 0;
    return outer > 0 ? Math.min(n, outer) : n;
  };

  let width = w > 0 ? w : (x > 2 * INSET ? x - 2 * INSET : 0);
  let height = h > 0 ? h : (y > 2 * INSET ? y - 2 * INSET : 0);

  // Габарита нет вовсе — берём лист геометрии
  if (!(width > 0) || !(height > 0)) {
    const opening = schema ? contourOpenings(schema).get(cnstr) : null;
    if (!(width > 0) && opening?.w > 0) width = opening.w;
    if (!(height > 0) && opening?.h > 0) height = opening.h;
  }

  return { width: Math.round(fit(width, x)), height: Math.round(fit(height, y)) };
}

/**
 * Вес створки в килограммах — из последней посчитанной спецификации.
 *
 * Вес нужен, чтобы отобрать детали с порогом (`flap_weight_min`): разгружатель
 * и усиление ставятся только на тяжёлые створки. Считает его сервер как
 * «заполнение по площади + профиль по периметру», поэтому берём готовое
 * значение из строки фурнитуры: там оно лежит в `meta.weight`, а номер контура
 * — в `meta.panelId` (формат «c<контур>-<индекс полости>»).
 *
 * У слитой строки (несколько створок с одинаковой фурнитурой) меты лежат
 * списком в `meta.panels` — перебираем все.
 *
 * @param {number} cnstr
 * @returns {number|null}
 */
function furnWeightOf(cnstr) {
  for (const line of state.builder.lastSpecLines || []) {
    if (line.kind !== 'hardware' || !line.meta) continue;
    const metas = Array.isArray(line.meta.panels) ? line.meta.panels : [line.meta];
    for (const m of metas) {
      const c = Number(String(m?.panelId ?? '').match(/^c(\d+)/)?.[1]);
      const w = Number(m?.weight);
      if (c === cnstr && Number.isFinite(w) && w > 0) return w;
    }
  }
  return null;
}

// Отложенный пересчёт панели: размеры меняются перетаскиванием, и запрос на
// каждое движение мыши не нужен. 220 мс — пауза, после которой движение
// считается законченным.
let furnSpecTimer = null;
// Номер последнего запроса: ответы могут прийти не по порядку, и старый
// ответ не должен затереть новый состав.
let furnSpecSeq = 0;

/** Закрыть панель спецификации фурнитуры. */
function closeFurnSpecPanel() {
  state.furnSpecPanel = null;
  if (furnSpecTimer) { clearTimeout(furnSpecTimer); furnSpecTimer = null; }
  furnSpecSeq += 1;
}

/**
 * Попросить панель пересчитаться — с задержкой, чтобы не дёргать сервер на
 * каждое движение мыши при изменении размера.
 */
function scheduleFurnSpecRefresh() {
  if (!state.furnSpecPanel) return;
  if (furnSpecTimer) clearTimeout(furnSpecTimer);
  furnSpecTimer = setTimeout(() => {
    furnSpecTimer = null;
    renderFurnSpecPanel().catch(() => {});
  }, 220);
}

/**
 * Показать спецификацию фурнитуры створки — только для просмотра.
 *
 * Состав считает сервер тем же движком, что и спецификацию изделия, поэтому
 * здесь видно ровно то, что попадёт в заказ: варианты деталей уже выбраны по
 * длине сторон створки, детали с порогом по весу — по её массе.
 *
 * Панель живая: при изменении размеров створки, направления открывания или
 * самой фурнитуры состав пересчитывается сам (см. renderElementProps).
 *
 * Ничего не сохраняем и не меняем: панель рисует таблицу и список
 * предупреждений. Кнопок правки нет намеренно.
 *
 * @param {number} cnstr — номер контура-створки
 */
async function openFurnSpecPanel(cnstr) {
  const schema = state.builder.schema;
  if (!schema) return;
  const contour = (schema.constructions || []).find((c) => c.cnstr === cnstr);
  if (!contour) return;

  // Панель привязана к контуру: держим его выделенным, иначе следующий же
  // пересчёт схемы закроет панель как «относящуюся к другому элементу».
  state.builder.selectedCnstr = cnstr;
  state.builder.selectedItem = null;
  state.furnSpecPanel = { cnstr, lastKey: null, rendered: false };

  switchPropsTab('element');
  await renderFurnSpecPanel();
}

/**
 * Нарисовать (или обновить) панель спецификации фурнитуры.
 *
 * Панель строится один раз, дальше меняется только её тело: иначе при каждом
 * изменении размера она перерисовывалась бы целиком и теряла прокрутку.
 */
async function renderFurnSpecPanel() {
  const panel = state.furnSpecPanel;
  if (!panel) return;

  const schema = state.builder.schema;
  if (!schema) return;
  const cnstr = panel.cnstr;
  const contour = (schema.constructions || []).find((c) => c.cnstr === cnstr);
  if (!contour) { closeFurnSpecPanel(); return; }

  const box = $('#element-props');
  if (!box) return;

  const presetRef = effectiveFurn(schema, cnstr);
  const { width, height } = furnOpeningOf(cnstr);
  const direction = effectiveDirection(schema, cnstr) || '';
  const weight = furnWeightOf(cnstr);

  // Каркас панели: заголовок и контейнер тела. Если панель уже нарисована и
  // её не стёр другой обработчик — переиспользуем, чтобы не терять прокрутку.
  let body = box.querySelector('#furn-spec-body');
  if (!body || !panel.rendered) {
    box.innerHTML = '';
    box.append(el('h3', { class: 'prop-sub' }, `Спецификация фурнитуры — створка №${cnstr}`));
    body = el('div', { id: 'furn-spec-body' });
    box.append(body);
    panel.rendered = true;
    panel.lastKey = null;
  }

  // Если ни размер, ни вес, ни фурнитура, ни сторона петель не изменились —
  // пересчитывать нечего.
  const key = `${presetRef}|${width}|${height}|${direction}|${weight ?? ''}`;
  if (panel.lastKey === key && body.childElementCount) return;
  panel.lastKey = key;

  body.innerHTML = '';

  if (!presetRef) {
    body.append(el('p', { class: 'muted' },
      'Фурнитура не задана. Выберите её в свойствах створки или через контекстное меню.'));
    return;
  }

  body.append(el('p', { class: 'muted' },
    `Проём ${width}×${height} мм · петельная сторона: ${direction === 'Левое' ? 'левая' : 'правая'}`
    + (weight ? ` · вес ≈ ${weight.toFixed(1)} кг` : '')));

  const seq = ++furnSpecSeq;
  const q = new URLSearchParams({
    preset: presetRef, width: String(width), height: String(height), direction,
  });
  if (weight) q.set('weight', String(Math.round(weight * 10) / 10));

  let data;
  try {
    data = await api('/api/furniture/preview?' + q.toString());
  } catch (e) {
    if (seq === furnSpecSeq) {
      body.append(el('p', { class: 'prop-hint warn' }, `Не удалось пересчитать: ${e.message}`));
    }
    return;
  }
  // Пока шёл запрос, размер мог измениться — тогда ответ устарел.
  if (seq !== furnSpecSeq || !state.furnSpecPanel) return;

  if (!data.lines.length) {
    body.append(el('p', { class: 'muted' }, 'Состав пуст.'));
    for (const p of data.problems || []) {
      body.append(el('p', { class: 'prop-hint warn' }, p.message));
    }
    return;
  }

  // Набор — ссылка: из спецификации створки можно провалиться в сам набор и
  // посмотреть, из каких деталей он состоит. Без этого связь «створка →
  // набор» видна, а перейти по ней было некуда.
  if (data.setName) {
    body.append(el('div', { class: 'prop-row' },
      el('span', { class: 'prop-key' }, 'Набор'),
      data.setRef
        ? el('a', {
          class: 'furn-link',
          href: '#',
          title: 'Открыть набор в «Материалах»',
          onclick: (e) => { e.preventDefault(); openFurnSetInCatalog(data.setRef); },
        }, data.setName)
        : el('span', {}, data.setName)));
  }
  body.append(el('div', { class: 'prop-row' },
    el('span', { class: 'prop-key' }, 'Деталей'), el('span', {}, String(data.lines.length))));

  // Таблица только на чтение: наименование и количество. Номер места (elm)
  // не показываем — он нужен только при правке состава.
  //
  // Каждая деталь — ссылка на свою карточку в базе материалов: из
  // спецификации створки видно, из чего собран комплект, и по клику можно
  // посмотреть цену, единицу и характеристики конкретной детали.
  const table = el('table', { class: 'data spec furn-preview' });
  table.append(el('tr', {},
    el('th', {}, 'Деталь'),
    el('th', { class: 'num' }, 'Кол-во'),
  ));
  for (const l of data.lines) {
    const name = String(l.name || l.ref || '');
    table.append(el('tr', {},
      el('td', { title: name },
        l.itemId ? materialLink(name, l.itemId, { title: 'Открыть карточку материала' }) : name),
      el('td', { class: 'num' }, (Math.round(Number(l.qty) * 1000) / 1000) + ' ' + (l.unit || '')),
    ));
  }
  body.append(table);

  for (const p of data.problems || []) {
    body.append(el('p', { class: 'prop-hint warn' }, p.message));
  }
  body.append(el('p', { class: 'prop-hint' },
    'Только просмотр. Пересчитывается сам при изменении размеров створки. '
    + 'Состав правится в «Материалах» → «Фурнитура».'));

  // Прокручиваем панель к таблице: над ней идут шапка и блок «Конструктив»,
  // из-за которых при открытии видна была одна строка состава.
  if (!panel.scrolled) {
    panel.scrolled = true;
    requestAnimationFrame(() => {
      table.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  }
}

/**
 * Вписать изделие в окно холста.
 *
 * Кнопки с этой иконкой в интерфейсе нет, но действие нужно: после загрузки
 * заказа, пустого шаблона и смены размера эскиз должен встать целиком, а не
 * остаться в масштабе предыдущего изделия.
 */
function zoomFit() {
  state.builder.zoom = 1;
  state.builder.zoomAnchor = null;
  renderCanvas();
}

/** Подсказка под курсором в зависимости от активного инструмента. */
function applyToolCursor(tool) {
  const canvas = $('#builder-canvas');
  if (!canvas) return;
  const cursors = {
    select: 'default', pan: 'grab', zoomfit: 'zoom-in', pen: 'crosshair',
    grid: 'crosshair', arc: 'crosshair', dim: 'crosshair', angle: 'crosshair',
    cnn: 'pointer', actions: 'pointer', shtulp: 'pointer', vitrage: 'pointer',
    text: 'text', mirror: 'pointer', coords: 'pointer',
  };
  canvas.style.cursor = cursors[tool] || 'default';
}

/** Откат на шаг назад (упрощённо: снимок схемы). */
function undoStep() {
  const hist = state.builder.history || [];
  if (!hist.length) { toast('Откатывать нечего'); return; }
  state.builder.redoStack = state.builder.redoStack || [];
  state.builder.redoStack.push(JSON.stringify(state.builder.schema));
  const prev = hist.pop();
  state.builder.schema = JSON.parse(prev);
  recalcCells();
  updateUndoButtons();
}

function redoStep() {
  const redo = state.builder.redoStack || [];
  if (!redo.length) { toast('Повторять нечего'); return; }
  state.builder.history = state.builder.history || [];
  state.builder.history.push(JSON.stringify(state.builder.schema));
  state.builder.schema = JSON.parse(redo.pop());
  recalcCells();
  updateUndoButtons();
}

function updateUndoButtons() {
  const u = $('#tb-undo');
  const r = $('#tb-redo');
  if (u) u.disabled = !(state.builder.history || []).length;
  if (r) r.disabled = !(state.builder.redoStack || []).length;
}

/** Запомнить состояние перед изменением (для отката). */
function pushHistory() {
  state.builder.history = state.builder.history || [];
  if (state.builder.schema) {
    state.builder.history.push(JSON.stringify(state.builder.schema));
    if (state.builder.history.length > 50) state.builder.history.shift();
  }
  updateUndoButtons();
}

/** Отразить изделие по горизонтали. */
/** Кнопка «Отразить»: переключает вид окна — изнутри (дерево) / снаружи (алюминий). */
function mirrorSchema() {
  state.builder.view = state.builder.view === 'outside' ? 'inside' : 'outside';
  renderCanvas();
  toast(state.builder.view === 'outside'
    ? 'Вид снаружи: видны алюминиевые накладки'
    : 'Вид изнутри: деревянный профиль');
}

function renderSpecTable() {
  const box = $('#spec-table');
  if (!box) return;
  box.innerHTML = '';

  const schema = state.builder.schema;
  if (!schema) { box.append(el('p', { class: 'muted' }, 'Нет данных')); return; }

  const geo = buildGeometry(schema);
  const table = el('table', { class: 'data spec' });
  table.append(el('tr', {},
    el('th', {}, 'Контур'),
    el('th', {}, 'Тип'),
    el('th', { class: 'num' }, 'Размер, мм'),
    el('th', { class: 'num' }, 'Площадь, м²'),
  ));

  let totalArea = 0;
  for (const leaf of geo.contours) {
    const w = Math.round(leaf.x2 - leaf.x1);
    const h = Math.round(leaf.y2 - leaf.y1);
    const area = (w * h) / 1e6;
    totalArea += area;
    table.append(el('tr', {},
      el('td', {}, String(leaf.cnstr)),
      el('td', {}, leaf.kind === KIND_SASH ? '🪟 Створка' : '▢ Глухая'),
      el('td', { class: 'num' }, w + '×' + h),
      el('td', { class: 'num' }, area.toFixed(3)),
    ));
  }

  if (geo.imposts.length) {
    table.append(el('tr', {}, el('td', { colspan: 4, class: 'muted' }, 'Импосты')));
    for (const imp of geo.imposts) {
      const coord = imp.dir === 'v' ? imp.x1 : imp.y1;
      table.append(el('tr', {},
        el('td', {}, String(imp.cnstr)),
        el('td', {}, imp.dir === 'v' ? 'Вертикальный' : 'Горизонтальный'),
        el('td', { class: 'num' }, 'поз. ' + Math.round(coord) + ' мм, дл. ' + Math.round(Math.hypot(imp.x2 - imp.x1, imp.y2 - imp.y1)) + ' мм'),
        el('td', {}, ''),
      ));
    }
  }

  box.append(table);
  box.append(el('div', { class: 'spec-summary muted' },
    'Контуров: ' + geo.contours.length
    + ' · Профилей: ' + geo.profiles.length
    + ' · Стёкол: ' + geo.glasses.length
    + ' · ' + Math.round(schema.width) + '×' + Math.round(schema.height)
    + ' = ' + totalArea.toFixed(3) + ' м²',
  ));

  // Итоговая сумма в шапке блока спецификации
  const totalBox = $('#spec-total');
  if (totalBox) {
    const t = state.builder.lastSpecTotal;
    totalBox.textContent = Number.isFinite(t) && t > 0
      ? (t / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₽'
      : '—';
  }
}

/** Свойства выбранного контура */
function renderElementProps() {
  const box = $('#element-props');
  if (!box) return;

  // Открыта спецификация фурнитуры. Она живёт отдельно от обычных свойств и
  // пересчитывается сама при каждом изменении схемы — поэтому здесь её не
  // перерисовываем заглушкой, а только просим обновить состав.
  if (state.furnSpecPanel) {
    const stillSame = !state.builder.selectedItem
      && (state.builder.selectedCnstr == null
        || state.builder.selectedCnstr === state.furnSpecPanel.cnstr);
    if (stillSame) {
      scheduleFurnSpecRefresh();
      return;
    }
    // Выбрали другой элемент — панель больше не актуальна
    closeFurnSpecPanel();
  }

  // Выбран соединение/накладка/профиль — показываем его, а не заглушку
  if (state.builder.selectedItem) {
    renderItemProps(state.builder.selectedItem);
    return;
  }
  box.innerHTML = '';

  const schema = state.builder.schema;
  const cnstr = state.builder.selectedCnstr;
  if (!schema || !cnstr) {
    box.append(el('p', { class: 'muted' }, 'Кликните по элементу на чертеже'));
    return;
  }

  const c = schema.constructions.find((x) => x.cnstr === cnstr);
  if (!c) { box.append(el('p', { class: 'muted' }, 'Контур не найден')); return; }

  const isRoot = c.parent === 0;
  const isSash = isSashContour(schema, cnstr);
  const isOnlayContour = isOnlayOnlyContour(schema, cnstr);
  const geo = buildGeometry(schema);
  const leaf = geo.contours.find((l) => l.cnstr === cnstr);
  const glass = geo.glasses.find((g) => g.cnstr === cnstr)
    || geo.glasses.find((g) => {
      // Стекло могло быть сгенерировано для листа, полученного делением
      // этого контура импостами — берём первое внутри его прямоугольника
      const lf = geo.contours.find((l) => l.cnstr === cnstr);
      if (!lf) return false;
      const cx = (g.x1 + g.x2) / 2;
      const cy = (g.y1 + g.y2) / 2;
      return cx >= lf.x1 - 1 && cx <= lf.x2 + 1 && cy >= lf.y1 - 1 && cy <= lf.y2 + 1;
    });

  // Для родителя-полости: ищем стекло в любой из его дочерних полостей
  const glassAny = glass || geo.glasses.find((g) => {
    const owner = schema.constructions.find((x) => x.cnstr === g.cnstr);
    return owner && owner.parent === cnstr;
  }) || null;

  const row = (k, v) => box.append(el('div', { class: 'prop-row' },
    el('span', { class: 'prop-key' }, k), el('span', {}, v)));

  row('Контур', String(cnstr));
  row('Тип', isRoot ? 'Рама изделия' : (isSash ? 'Створка' : 'Глухая часть'));
  if (!isRoot) row('Родитель', String(c.parent));
  row('Размер', Math.round(c.x) + ' × ' + Math.round(c.y) + ' мм');
  if (leaf) row('Положение', 'x ' + Math.round(leaf.x1) + '…' + Math.round(leaf.x2)
    + ', y ' + Math.round(leaf.y1) + '…' + Math.round(leaf.y2));
  if (glass) row('Заполнение', Math.round(glass.w) + '×' + Math.round(glass.h)
    + ' мм (' + ((glass.w * glass.h) / 1e6).toFixed(3) + ' м²)');

  if (!isRoot && !isOnlayContour) {
    box.append(el('div', { class: 'actions' },
      el('button', { class: 'ghost', onclick: () => toggleContourSash(cnstr) },
        isSash ? 'Сделать глухой' : 'Сделать створкой'),
      el('button', { class: 'ghost danger', onclick: () => removeContour(cnstr) }, 'Удалить'),
    ));
  }

  // ─── Фурнитура (только для створок)
  if (isSash && !isOnlayContour) {
    box.append(el('h3', { class: 'prop-sub' }, 'Фурнитура'));

    // Фурнитура может наследоваться от родительского контура
    const ownFurn = c.furn || null;
    const effFurn = effectiveFurn(schema, cnstr);

    const furnSel = el('select', { class: 'prop-select' });
    furnSel.append(el('option', { value: '' }, '— не задана —'));
    // Пресеты каталога фурнитуры, а не материалы группы «Фурнитура»: только
    // пресет несёт ссылку на набор, состав которого разворачивается в
    // спецификацию. Список материалов здесь давал пустой комплект.
    for (const f of furnPresetOptions()) {
      const opt = el('option', { value: f.ref }, f.name || f.ref.slice(0, 8));
      if (effFurn === f.ref) opt.selected = true;
      furnSel.append(opt);
    }
    furnSel.addEventListener('change', () => {
      const cc = state.builder.schema.constructions.find((x) => x.cnstr === cnstr);
      if (cc) { cc.furn = furnSel.value || null; recalcCells(); }
    });
    box.append(furnSel);
    if (!ownFurn && effFurn) {
      box.append(el('div', { class: 'prop-hint' }, 'унаследована от родительского контура'));
    }

    // Направление открывания (значения как в референсе)
    const dirSel = el('select', { class: 'prop-select' });
    const effDir = effectiveDirection(schema, cnstr);
    for (const [v, t] of [['', '— не задано —'], ['Левое', 'Левое'], ['Правое', 'Правое']]) {
      const opt = el('option', { value: v }, t);
      if (effDir === v) opt.selected = true;
      dirSel.append(opt);
    }
    dirSel.addEventListener('change', () => {
      const cc = state.builder.schema.constructions.find((x) => x.cnstr === cnstr);
      if (cc) { cc.direction = dirSel.value; recalcCells(); }
    });
    box.append(el('div', { class: 'prop-row' },
      el('span', { class: 'prop-key' }, 'Открывание'), dirSel));

    // Высота ручки
    const effRuch = effectiveRuch(schema, cnstr);
    const hrInp = el('input', {
      type: 'number', class: 'prop-num',
      value: String(effRuch || 0), min: '0', max: '1500', step: '10',
    });
    hrInp.addEventListener('change', () => {
      const cc = state.builder.schema.constructions.find((x) => x.cnstr === cnstr);
      if (cc) { cc.h_ruch = Number(hrInp.value) || 0; recalcCells(); }
    });
    box.append(el('div', { class: 'prop-row' },
      el('span', { class: 'prop-key' }, 'Ручка, мм'), hrInp));
  }

  // ─── Заполнение (для любого контура со стеклом)
  if (glassAny) {
    const glass = glassAny;
    box.append(el('h3', { class: 'prop-sub' }, 'Заполнение'));
    const insSel = el('select', { class: 'prop-select' });
    insSel.append(el('option', { value: '' }, '— по умолчанию системы —'));
    for (const ins of (state.catalog?.glazing || [])) {
      const opt = el('option', { value: ins.ref }, ins.name || ins.ref.slice(0, 8));
      if (c.insert === ins.ref) opt.selected = true;
      insSel.append(opt);
    }
    insSel.addEventListener('change', () => {
      const cc = state.builder.schema.constructions.find((x) => x.cnstr === cnstr);
      if (cc) { cc.insert = insSel.value || null; recalcCells(); }
    });
    box.append(insSel);

    // Раскладка (шпрос)
    const munWrap = el('div', { class: 'prop-row' });
    munWrap.append(el('span', { class: 'prop-key' }, 'Раскладка'));
    const colsInp = el('input', { type: 'number', class: 'prop-num', value: String(c.muntins?.cols || 0), min: '0', max: '6' });
    const rowsInp = el('input', { type: 'number', class: 'prop-num', value: String(c.muntins?.rows || 0), min: '0', max: '6' });
    const applyMun = () => {
      const cc = state.builder.schema.constructions.find((x) => x.cnstr === cnstr);
      if (!cc) return;
      const cols = Number(colsInp.value) || 0;
      const rows = Number(rowsInp.value) || 0;
      cc.muntins = (cols > 0 || rows > 0) ? { cols, rows } : null;
      recalcCells();
    };
    colsInp.addEventListener('change', applyMun);
    rowsInp.addEventListener('change', applyMun);
    munWrap.append(el('span', { class: 'prop-hint' }, 'шпрос:'));
    munWrap.append(colsInp);
    munWrap.append(el('span', { class: 'prop-hint' }, '×'));
    munWrap.append(rowsInp);
    box.append(munWrap);
  }

  // Обновляем вкладку «Свойства створки»
  renderSashProps();
}

/** Собрать данные изделия для серверного расчёта */
function buildProduct() {
  const schema = state.builder.schema;
  const geo = schema ? buildGeometry(schema) : { contours: [], glasses: [] };
  const leaves = geo.contours || [];

  // Из листьев строим сетку: уникальные X-границы → колонки, Y-границы → строки.
  // Панели адресуются 1-based, как ожидает computeGeometry.
  const xs = [...new Set(leaves.flatMap((l) => [Math.round(l.x1), Math.round(l.x2)]))].sort((a, b) => a - b);
  const ys = [...new Set(leaves.flatMap((l) => [Math.round(l.y1), Math.round(l.y2)]))].sort((a, b) => a - b);

  // Панели, у которых границы не совпадают с сеткой, ломают проверку spans.
  // Поэтому строим сетку только по «полным» линиям: X-граница попадает в сетку,
  // если она есть у всех листьев, которые её пересекают по Y.
  const gridCols = Math.max(xs.length - 1, 1);
  const gridRows = Math.max(ys.length - 1, 1);

  const colOf = (x) => Math.min(Math.max(xs.indexOf(Math.round(x)), 0), gridCols - 1) + 1;
  const rowOf = (y) => Math.min(Math.max(ys.indexOf(Math.round(y)), 0), gridRows - 1) + 1;

  const panels = leaves.map((l, i) => {
    const c1 = xs.indexOf(Math.round(l.x1));
    const c2 = xs.indexOf(Math.round(l.x2));
    const r1 = ys.indexOf(Math.round(l.y1));
    const r2 = ys.indexOf(Math.round(l.y2));
    return {
      id: String(l.cnstr) + '-' + i,
      row: rowOf(l.y1),
      col: colOf(l.x1),
      rowSpan: Math.max(1, Math.min(r2 - r1, gridRows - rowOf(l.y1) + 1)),
      colSpan: Math.max(1, Math.min(c2 - c1, gridCols - colOf(l.x1) + 1)),
      kind: l.kind === KIND_SASH ? 'sash' : 'fixed',
      width: Math.round(l.x2 - l.x1),
      height: Math.round(l.y2 - l.y1),
    };
  });

  return {
    // Имя позиции: при правке уже сохранённого окна берём прежнее название,
    // иначе сервер подставит «Изделие» и название потеряется
    name: state.builder.itemName || undefined,
    system: state.builder.systemRef || '',
    width: Math.round(schema ? schema.width : 1400),
    height: Math.round(schema ? schema.height : 1400),
    color: state.builder.colorRef || '',
    // Оформление: цвет снаружи (алюминиевые накладки, RAL) и изнутри (дерево,
    // Sikkens). Хранится в заказе рядом со схемой: сам движок цвета не
    // сохраняет, они живут в общем состоянии конструктора.
    colors: itemColorsOfState(),
    // Глобальное правило габарита и площади: сервер применит его при расчёте.
    // Нужно, чтобы предпросмотр учитывал галочку сразу, ещё до сохранения
    // настроек конструктива.
    sizeOptions: sizeOptions(),
    // Текущие ширины профилей: ноль означает «детали нет» — её материал не
    // должен появляться в предпросмотре спецификации до сохранения настроек.
    // Как и sizeOptions/cornerOptions, это значение важнее базы, пока его не
    // сохранили кнопкой «Сохранить изменения конструктива».
    constructive: { ...PROFILE_WIDTHS },
    // Соединение углов — тоже правило конструктива: предпросмотр спецификации
    // должен учитывать переключение сразу, до сохранения настроек.
    cornerOptions: cornerOptions(),
    discount: Number(state.builder.discount) || 0,
    markup: Number(state.builder.markup) || 0,
    // Сетка: строки/колонки покрывают все листья
    layout: { rows: gridRows, cols: gridCols },
    panels,
    // Схема построителя: сервер берёт из её координат настоящие материалы (nom → cat_nom)
    schema: schema ?? null,
    // Заполнения по контурам
    glazing: geo.glasses.map((g) => ({
      panel: g.cnstr,
      width: Math.round(g.w),
      height: Math.round(g.h),
    })),
  };
}

// ─── База шаблонов ──────────────────────────────────────────────────
//
// Шаблон — сохранённое изделие целиком: схема, система, цвета и настройки
// конструктива. Из конструктора его можно сохранить и потом вставить в новое
// окно, не собирая заново. Полезная нагрузка — тот же объект изделия, что
// уходит в заказ (`buildProduct`), поэтому шаблон и позиция заказа не
// расходятся по составу полей.

/** Название системы по id — для подписи шаблона в списке. */
function templateSystemName(id) {
  if (!id) return '';
  const sys = (systemCache || []).find((s) => (s.id || s.ref) === id);
  return sys?.name || id;
}

/** Короткая дата шаблона: 17.12.2026, 14:05. */
function templateStamp(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const date = d.toLocaleDateString('ru-RU');
  const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  return `${date}, ${time}`;
}

/** Палитра эскиза шаблона: цвета самого изделия, а не текущего конструктора. */
function templatePalette(preview) {
  const c = preview?.colors;
  if (!c) return null;
  const inside = c.inside || {};
  const outside = c.outside || {};
  return resolvePalette({
    woodHex: inside.hex || '',
    onlayHex: outside.hex || '',
    woodTexture: inside.texture || '',
    woodColor: inside.ref || '',
  });
}

/**
 * Мини-эскиз шаблона для списка базы.
 *
 * Рисуем тем же `makeThumb`, что и позиции заказа: эскиз шаблона и эскиз
 * сохранённого окна в заказе должны выглядеть одинаково. Схема — из миниатюры
 * списка (`preview`), ширины профилей — из сохранённого конструктива: иначе
 * эскиз рисовался бы по настройкам последнего открытого окна.
 */
function templateThumb(tpl) {
  const preview = tpl?.preview;
  if (!preview?.schema) {
    return el('div', { class: 'tpl-thumb is-empty', title: 'В шаблоне нет схемы изделия' }, '—');
  }
  const box = el('div', { class: 'tpl-thumb' });
  try {
    box.append(makeThumb(preview.schema, 84, 64, templatePalette(preview), preview.constructive));
  } catch {
    // Битая схема не должна ронять список шаблонов.
    box.append(el('span', { class: 'tpl-thumb-error', title: 'Не удалось нарисовать эскиз' }, '—'));
  }
  return box;
}

/** Сохранить текущее изделие как шаблон. */
async function saveCurrentAsTemplate(name) {
  const product = buildProduct();
  const data = await api('/api/templates', {
    method: 'POST',
    body: { name, system: product.system, payload: product },
  });
  return data.template;
}

/**
 * Вставить шаблон в текущее изделие.
 *
 * Заменяем схему целиком и возвращаем настройки, с которыми шаблон сохранили:
 * систему, цвета, габарит/площадь, соединения углов и ширины профилей. Контекст
 * заказа сохраняем: шаблон вставляют в то окно, которое сейчас собирают.
 */
async function applyTemplateToBuilder(tpl) {
  const payload = tpl?.payload || {};
  const schema = payload.schema;
  if (!schema || !Array.isArray(schema.constructions) || !schema.constructions.length) {
    toast('В шаблоне нет схемы изделия — вставить нечего', true);
    return;
  }
  const sysId = payload.system || tpl.system || null;
  if (sysId && sysId !== state.builder.systemApplied) {
    try {
      await applyBuilderSystem(sysId, { force: true });
    } catch (e) {
      toast(`Не удалось применить систему шаблона «${templateSystemName(sysId)}»: ${e.message}`, true);
      return;
    }
  } else if (sysId) {
    state.builder.systemRef = sysId;
  }

  // Схему клонируем: правка шаблона в конструкторе не должна менять шаблон.
  const clone = JSON.parse(JSON.stringify(schema));
  state.builder.schema = attachSchemaDefaults(clone);
  state.builder.width = Math.round(clone.width ?? payload.width ?? tpl.width ?? 1400);
  state.builder.height = Math.round(clone.height ?? payload.height ?? tpl.height ?? 1400);
  state.builder.history = [];
  state.builder.redoStack = [];
  state.builder.selectedCnstr = null;
  state.builder.selectedFillings = [];
  state.builder.selectedItem = null;
  if (payload.color) state.builder.colorRef = payload.color;

  // Оформление изделия: шаблон хранит цвета снаружи и изнутри.
  resetColors();
  applyItemColors(payload.colors);
  // Настройки, которые живут не в схеме, а в конструктиве системы. Их
  // возвращаем из шаблона: иначе вставленное окно выглядело бы иначе, чем
  // сохранённое.
  if (payload.sizeOptions) setSizeOptions(payload.sizeOptions);
  if (payload.cornerOptions) setCornerOptions(payload.cornerOptions);
  if (payload.constructive) setConstructive(payload.constructive);

  updateOrderBadge();
  updateReadonlyUi();
  switchTab('builder');
  recalcCells();
  renderConstructiveGrid();
  renderVisualSettings();
  renderColorSettings();
  zoomFit();
  toast(`Шаблон «${tpl.name}» вставлен — изделие можно сохранить в заказ`);
}

/** База шаблонов: список сохранённых изделий и сохранение текущего. */
async function openTemplatesBase() {
  const prev = document.getElementById('templates-modal');
  if (prev) prev.remove();

  const overlay = el('div', { id: 'templates-modal', class: 'pick-overlay' });
  const box = el('div', { class: 'pick-box tpl-box' });
  const head = el('div', { class: 'pick-head' },
    el('span', { class: 'pick-title' }, 'База шаблонов'),
    el('button', { class: 'pick-close', type: 'button', title: 'Закрыть' }, '×'));
  const sub = el('div', { class: 'pick-sub' },
    'Сохранённые изделия. Вставьте готовое окно в текущее или сохраните собранное как шаблон: '
    + 'схема, система, цвета и настройки конструктива перейдут в него.');
  const form = el('div', { class: 'tpl-form' });
  const nameInp = el('input', {
    class: 'pick-search tpl-name', type: 'text', placeholder: 'Название шаблона', autocomplete: 'off',
  });
  nameInp.value = state.builder.itemName
    || `Окно ${Math.round(state.builder.width || 1400)}×${Math.round(state.builder.height || 1400)}`;
  const saveBtn = el('button', { class: 'tpl-save', type: 'button' }, 'Сохранить как шаблон');
  form.append(nameInp, saveBtn);
  const list = el('div', { class: 'pick-list' });
  box.append(head, sub, form, list);

  const close = () => overlay.remove();
  head.querySelector('.pick-close').addEventListener('click', close);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', function onEsc(e) {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onEsc); }
  });

  const renderList = async () => {
    list.innerHTML = '';
    list.append(el('div', { class: 'pick-empty' }, 'Загружаем шаблоны…'));
    let templates;
    try {
      templates = (await api('/api/templates')).templates || [];
    } catch (e) {
      list.innerHTML = '';
      list.append(el('div', { class: 'pick-empty' }, `Не удалось загрузить шаблоны: ${e.message}`));
      return;
    }
    list.innerHTML = '';
    if (!templates.length) {
      list.append(el('div', { class: 'pick-empty' },
        'Пока нет сохранённых шаблонов. Соберите окно и нажмите «Сохранить как шаблон».'));
      return;
    }
    for (const t of templates) {
      const meta = [
        templateSystemName(t.system),
        t.width && t.height ? `${t.width}×${t.height} мм` : '',
        templateStamp(t.updatedAt),
        t.createdBy ? `сохранил ${t.createdBy}` : '',
      ].filter(Boolean).join(' · ');
      const row = el('div', { class: 'tpl-row' },
        templateThumb(t),
        el('div', { class: 'tpl-info' },
          el('div', { class: 'pick-name' }, t.name),
          el('div', { class: 'tpl-meta' }, meta)),
        el('button', { class: 'tpl-insert', type: 'button', title: 'Вставить в текущее изделие' }, 'Вставить'),
        el('button', { class: 'tpl-del', type: 'button', title: 'Удалить шаблон' }, '×'));
      row.querySelector('.tpl-insert').addEventListener('click', async () => {
        try {
          const data = await api(`/api/templates/${encodeURIComponent(t.id)}`);
          close();
          await applyTemplateToBuilder(data.template);
        } catch (e) {
          toast(e.message, true);
        }
      });
      row.querySelector('.tpl-del').addEventListener('click', async () => {
        if (!confirm(`Удалить шаблон «${t.name}»?`)) return;
        try {
          await api(`/api/templates/${encodeURIComponent(t.id)}`, { method: 'DELETE' });
          toast('Шаблон удалён');
          await renderList();
        } catch (e) {
          toast(e.message, true);
        }
      });
      list.append(row);
    }
  };

  saveBtn.addEventListener('click', async () => {
    const name = nameInp.value.trim();
    if (!name) {
      toast('Укажите название шаблона', true);
      nameInp.focus();
      return;
    }
    saveBtn.disabled = true;
    try {
      const t = await saveCurrentAsTemplate(name);
      toast(`Изделие сохранено как шаблон «${t.name}»`);
      await renderList();
    } catch (e) {
      toast(e.message, true);
    } finally {
      saveBtn.disabled = false;
    }
  });

  overlay.append(box);
  document.body.append(overlay);
  await renderList();
}

// ─── Заказы ─────────────────────────────────────────────────────────

/** Подпись текущего контекста в тулбаре: что именно правим. */
function updateOrderBadge() {
  const box = $('#tb-order-name');
  if (!box) return;
  const num = state.builder.orderNumber;
  const itemId = state.builder.itemId;
  if (!num) {
    box.textContent = 'Новое изделие';
    box.classList.remove('is-editing', 'is-clickable');
    box.title = 'Изделие ещё не сохранено — «Сохранить» создаст заказ';
    return;
  }
  if (itemId) {
    const idx = (state.builder.orderItemIndex ?? '?');
    if (state.builder.readonly) {
      // Заказ закрыт: подпись прямо говорит, что правка не сохранится
      box.textContent = `Заказ ${num} · окно ${idx} · просмотр`;
      box.title = `Заказ ${num} в статусе только для чтения. Окно можно рассмотреть и `
        + 'скопировать в новый заказ, но сохранить правку нельзя';
    } else {
      box.textContent = `Заказ ${num} · окно ${idx}`;
      box.title = `Правим окно ${idx} в заказе ${num}. «Сохранить» обновит эту позицию`;
    }
  } else {
    box.textContent = `Заказ ${num} · новое окно`;
    box.title = `Заказ ${num}. «Сохранить» добавит окно в этот заказ`;
  }
  box.classList.add('is-editing', 'is-clickable');
  box.classList.toggle('is-readonly', Boolean(state.builder.readonly));
}

/**
 * Показать в конструкторе, что заказ открыт только для чтения.
 *
 * Кнопки «Сохранить» и «Добавить окно» не отключаем через disabled, а гасим
 * классом: на disabled-кнопке браузер не показывает title, и пользователь
 * остался бы без объяснения. Клик по такой кнопке перехватывает saveOrder и
 * выдаёт тост с причиной — это понятнее, чем молча неработающая кнопка.
 *
 * Всё остальное — импосты, створки, размеры, копирование — работает: изделие
 * надо уметь рассмотреть и разобрать, не разблокируя заказ.
 */
function updateReadonlyUi() {
  const ro = Boolean(state.builder.readonly);
  // Кнопки «Рассчитать и записать» в тулбаре больше нет: сохранение живёт в
  // правой панели. Здесь осталась только «Добавить окно в заказ».
  for (const id of ['#tb-add-item']) {
    const btn = $(id);
    if (!btn) continue;
    btn.classList.toggle('is-locked', ro);
    btn.setAttribute('aria-disabled', ro ? 'true' : 'false');
    btn.title = ro
      ? 'Заказ только для чтения — сохранение запрещено'
      : 'Добавить окно в заказ';
  }
  const box = $('#tb-order-name');
  if (box) box.classList.toggle('is-readonly', ro);
}

/** Сохранить текущее окно.
 *
 * Три режима — по контексту:
 *   — правим сохранённое окно (есть заказ и позиция) → PUT, позиция заменяется;
 *   — заказ уже открыт, но окно новое → POST, в заказ добавляется позиция;
 *   — контекста нет → POST /api/orders, создаётся новый заказ.
 * Так один заказ может содержать сколько угодно разных окон.
 */
/**
 * Предупреждение в тосте, если сохранённое изделие получилось с ошибками.
 *
 * Плашка в заказе остаётся навсегда, а тост нужен, чтобы о ней узнали сразу
 * в момент сохранения: иначе ошибку заметят только при возврате в список.
 *
 * @param {object} order — ответ сервера после сохранения
 * @param {number|null} itemId — позиция, которую сохраняли
 * @returns {string} продолжение сообщения или пустая строка
 */
function savedItemErrorsNote(order, itemId) {
  const it = (order?.items ?? []).find((x) => x.id === itemId)
    ?? (order?.items ?? [])[(order?.items ?? []).length - 1];
  if (!it) return '';
  const errors = itemErrorsOf(it);
  if (!errors.count) return '';
  return ` · изделие с ошибками (${errors.count}) — отмечено в заказе`;
}

async function saveOrder() {
  // Заказ в статусе «только чтение»: окно открыто для просмотра, но запись
  // запрещена. Сервер всё равно ответит 409 — предупреждаем до запроса,
  // чтобы пользователь понимал, почему кнопка не сработала.
  if (state.builder.readonly) {
    toast('Заказ только для чтения — сохранение запрещено. Верните его в черновик', true);
    return;
  }
  const product = buildProduct();
  const num = state.builder.orderNumber;
  const itemId = state.builder.itemId;
  try {
    if (num && itemId) {
      // Количество не отправляем: оно принадлежит заказу, а конструктор правит
      // одно изделие. Раньше здесь стояло quantity: 1, и правка эскиза
      // сбрасывала количество позиции — в заказе было «×7», становилось «×1».
      const data = await api(`/api/orders/${encodeURIComponent(num)}/items/${itemId}`, {
        method: 'PUT', body: { product },
      });
      state.builder.orderItemIndex = indexOfItem(data.order, itemId);
      updateOrderBadge();
      toast(`Окно обновлено в заказе ${data.order.number} · ${money(data.order.total)} ₽`
        + savedItemErrorsNote(data.order, itemId));
      await loadOrders();
      renderOrderDetail(data.order);
      return;
    }
    if (num) {
      const data = await api(`/api/orders/${encodeURIComponent(num)}/items`, {
        method: 'POST', body: { product, quantity: 1 },
      });
      const last = data.order.items[data.order.items.length - 1];
      state.builder.itemId = last?.id ?? null;
      state.builder.orderItemIndex = data.order.items.length;
      updateOrderBadge();
      toast(`Окно добавлено в заказ ${data.order.number} · ${money(data.order.total)} ₽`
        + savedItemErrorsNote(data.order, state.builder.itemId));
      await loadOrders();
      renderOrderDetail(data.order);
      return;
    }
    const data = await api('/api/orders', {
      method: 'POST',
      body: { customer: 'Клиент', note: 'из конструктора', items: [{ product, quantity: 1 }] },
    });
    state.builder.orderNumber = data.order.number;
    state.builder.itemId = data.order.items?.[0]?.id ?? null;
    state.builder.orderItemIndex = 1;
    updateOrderBadge();
    toast(`Заказ ${data.order.number} создан на ${money(data.order.total)} ₽`
      + savedItemErrorsNote(data.order, state.builder.itemId));
    await loadOrders();
    renderOrderDetail(data.order);
  } catch (e) {
    toast(e.message, true);
  }
}

/** Добавить текущее окно ещё одной позицией в текущий заказ. */
async function addItemToOrder() {
  if (state.builder.readonly) {
    toast('Заказ только для чтения — добавить окно нельзя. Верните его в черновик', true);
    return;
  }
  const num = state.builder.orderNumber;
  if (!num) {
    // Заказа ещё нет — обычное сохранение создаст его с этим окном
    await saveOrder();
    return;
  }
  const product = buildProduct();
  try {
    const data = await api(`/api/orders/${encodeURIComponent(num)}/items`, {
      method: 'POST', body: { product, quantity: 1 },
    });
    const last = data.order.items[data.order.items.length - 1];
    state.builder.itemId = last?.id ?? null;
    state.builder.orderItemIndex = data.order.items.length;
    updateOrderBadge();
    toast(`Окно добавлено в заказ ${data.order.number} (всего ${data.order.items.length})`
      + savedItemErrorsNote(data.order, state.builder.itemId));
    await loadOrders();
    renderOrderDetail(data.order);
  } catch (e) {
    toast(e.message, true);
  }
}

/** Порядковый номер позиции в заказе — для подписи «окно N». */
function indexOfItem(order, itemId) {
  const i = (order?.items ?? []).findIndex((x) => x.id === itemId);
  return i >= 0 ? i + 1 : null;
}

/**
 * Открыть сохранённое окно в конструкторе для правки.
 *
 * Схема лежит в payload позиции (spec.schema) — из неё восстанавливается
 * эскиз целиком: контуры, импосты, створки, доборы. После загрузки
 * запоминаем заказ и позицию, чтобы «Сохранить» обновил именно это окно,
 * а не создал новый заказ.
 */
async function openItemInBuilder(order, item) {
  const schema = item?.spec?.schema;
  if (!schema || !Array.isArray(schema.constructions) || !schema.constructions.length) {
    toast('У этой позиции нет сохранённой схемы — открыть в конструкторе нельзя', true);
    return;
  }
  // Схему клонируем: правка не должна менять данные заказа до сохранения
  const clone = JSON.parse(JSON.stringify(schema));
  state.builder.schema = attachSchemaDefaults(clone);
  state.builder.width = Math.round(clone.width ?? item.width ?? 1400);
  state.builder.height = Math.round(clone.height ?? item.height ?? 1400);
  state.builder.history = [];
  state.builder.redoStack = [];
  state.builder.selectedCnstr = null;
  state.builder.selectedFillings = [];
  state.builder.selectedItem = null;
  state.builder.orderNumber = order.number;
  state.builder.itemId = item.id;
  state.builder.orderItemIndex = indexOfItem(order, item.id);
  // Имя позиции запоминаем: buildProduct() собирает изделие из схемы, а имя
  // живёт в заказе. Без этого пересохранение окна затирало название.
  state.builder.itemName = item.name ?? null;
  // Статус заказа «только чтение»: окно открывается для просмотра и правки,
  // но сохранить результат нельзя. Запрет держим и в интерфейсе, и на
  // сервере — здесь он нужен, чтобы не довести пользователя до 409.
  state.builder.readonly = Boolean(order.readonly);
  // Система позиции: у неё свои настройки конструктива и свой каталог. Если
  // она отличается от той, что сейчас в панели, перезагружаем — иначе поля
  // показывали бы размеры чужой системы, а «Сохранить» записал бы их в неё.
  const itemSystem = item.spec?.system || state.defaultSystemId || state.builder.systemRef;
  if (itemSystem && itemSystem !== state.builder.systemApplied) {
    try {
      await applyBuilderSystem(itemSystem, { force: true });
    } catch (e) {
      toast(`Не удалось применить систему «${itemSystem}»: ${e.message}`, true);
    }
  } else if (item.spec?.system) {
    state.builder.systemRef = item.spec.system;
  }
  if (item.spec?.color) state.builder.colorRef = item.spec.color;
  // Оформление изделия: цвет снаружи (накладки) и изнутри (дерево). В движке
  // цвета общие на всё окно, поэтому при открытии позиции их надо выставить —
  // иначе окно показывалось бы в цветах предыдущего изделия.
  resetColors();
  applyItemColors(item.spec?.colors);
  updateOrderBadge();
  updateReadonlyUi();
  // Правила спецификаций перечитываем с контекстом этого заказа: от него
  // зависит, какие из них действуют. Загруженные при старте правила были
  // получены без заказа и не знали, показывать ли уровень «новые заказы».
  loadSpecRules().catch(() => {});
  switchTab('builder');
  recalcCells();
  // Панель конструктива перерисовываем: у каждого изделия свои доборы и своя
  // опция «учитывать их в габарите». Без этого в полях остались бы размеры и
  // флажки предыдущего окна.
  renderConstructiveGrid();
  renderVisualSettings();
  renderColorSettings();
  zoomFit();
  toast(state.builder.readonly
    ? `Окно ${state.builder.orderItemIndex ?? ''} заказа ${order.number} открыто для просмотра — сохранение запрещено`
    : `Открыто окно ${state.builder.orderItemIndex ?? ''} заказа ${order.number}`);
}

/** Сбросить контекст заказа: следующее сохранение создаст новый заказ. */
function detachOrderContext() {
  state.builder.orderNumber = null;
  state.builder.itemId = null;
  state.builder.orderItemIndex = null;
  state.builder.itemName = null;
  state.builder.readonly = false;
  updateOrderBadge();
}

/**
 * Новое изделие в открытом заказе.
 *
 * Открывает конструктор с пустым шаблоном, но оставляет контекст заказа:
 * следующее «Сохранить» добавит окно в ЭТОТ заказ, а не создаст новый.
 * Позиции ещё нет (`itemId = null`) — значит сохранение пойдёт по ветке
 * «добавить окно в существующий заказ».
 *
 * @param {object} order — открытый заказ
 */
function newItemInOrder(order) {
  if (!order || order.readonly) {
    toast('Заказ только для чтения — добавить изделие нельзя. Верните его в черновик', true);
    return;
  }
  // Контекст сбрасываем целиком: предыдущее окно не должно «протечь» в новое.
  detachOrderContext();
  state.builder.orderNumber = order.number;
  state.builder.itemId = null;
  state.builder.orderItemIndex = null;
  state.builder.itemName = null;
  state.builder.readonly = false;
  state.builder.schema = attachSchemaDefaults(createSchema(1400, 1400));
  state.builder.history = [];
  state.builder.redoStack = [];
  state.builder.selectedCnstr = null;
  state.builder.selectedFillings = [];
  state.builder.selectedItem = null;
  state.builder.zoom = 1;
  // Оформление — по умолчанию: новое изделие не наследует цвета прошлого.
  resetColors();
  updateOrderBadge();
  updateReadonlyUi();
  loadSpecRules().catch(() => {});
  switchTab('builder');
  recalcCells();
  // Новое изделие — своя панель конструктива: флажки и размеры прошлого окна
  // не должны на нём остаться.
  renderConstructiveGrid();
  renderVisualSettings();
  renderColorSettings();
  zoomFit();
  toast(`Новое изделие для заказа ${order.number} — соберите окно и нажмите «Сохранить»`);
}

/**
 * Есть ли в окне что-то кроме голой рамы.
 *
 * Нужно, чтобы «Пустой шаблон» не спрашивал подтверждения на уже пустом окне:
 * там терять нечего, и лишний диалог только мешает.
 */
function isEmptyWindow(schema) {
  if (!schema) return true;
  // Контуров больше одного — уже есть створка или импост
  if ((schema.constructions || []).length > 1) return false;
  // Приставные профили
  if ((schema.attachments || []).length) return false;
  // Импосты и створки живут в coordinates
  for (const c of schema.coordinates || []) {
    if (c.elm_type === 'Импост' || c.elm_type === 'Створка') return false;
  }
  return true;
}

/**
 * Пустой шаблон: удалить текущее окно и загрузить дефолтное.
 *
 * Это не «закрыть» и не «сброс параметров» — окно стирается целиком: контуры,
 * импосты, створки, доборы, раскладка, скрытые элементы. Взамен встаёт
 * дефолтная рама 1400×1400, как при первом запуске конструктора.
 *
 * Контекст заказа: позицию отпускаем (править больше нечего — то окно стёрто),
 * а номер заказа оставляем. Так следующее «Сохранить» добавит новое окно в
 * тот же заказ, а не создаст ещё один — это ожидаемо, когда конструктор
 * открыт из заказа.
 */
function newBlankTemplate() {
  // Нечего терять — перезагружаем молча
  if (!isEmptyWindow(state.builder.schema)) {
    const ok = window.confirm(
      'Удалить текущее окно и загрузить пустой шаблон?\n\n'
      + 'Все створки, импосты и доборы будут удалены. Несохранённые изменения пропадут.',
    );
    if (!ok) return;
  }

  const W = 1400;
  const H = 1400;
  state.builder.schema = attachSchemaDefaults(createSchema(W, H));
  state.builder.width = W;
  state.builder.height = H;

  // Откат назад через пустой шаблон бессмысленен: история относится к стёртому
  // окну, и «шаг назад» вернул бы удалённые элементы.
  state.builder.history = [];
  state.builder.redoStack = [];

  // Выделение ссылалось на контуры стёртого окна
  state.builder.selectedCnstr = null;
  state.builder.hoverCnstr = null;
  state.builder.selectedFillings = [];
  state.builder.selectedItem = null;

  // Оформление — глобальное состояние, а не часть схемы: сбрасываем отдельно,
  // иначе новое окно унаследовало бы цвета и объём накладок прошлого
  resetVisual();
  resetColors();

  // Скидка и наценка относятся к изделию, а не к заказу
  state.builder.discount = 0;
  state.builder.markup = 0;

  // Позицию отпускаем, заказ сохраняем: следующее сохранение добавит окно туда
  state.builder.itemId = null;
  state.builder.orderItemIndex = null;
  state.builder.itemName = null;
  state.builder.readonly = false;
  updateOrderBadge();

  recalcCells();
  renderConstructiveGrid();
  renderVisualSettings();
  renderColorSettings();
  zoomFit();
  toast('Загружен пустой шаблон 1400×1400');
}

/** Пересчитать цену через сервер и показать итог в блоке спецификации. */
let calcTimer = null;
function scheduleCalc() {
  clearTimeout(calcTimer);
  calcTimer = setTimeout(runCalc, 350);
}

async function runCalc() {
  const schema = state.builder.schema;
  if (!schema) return;
  // Считать или нет — решаем по КОНСТРУКЦИЯМ, а не по таблице элементов.
  //
  // Раньше здесь стояла проверка на schema.allElements / schema.coordinates.
  // Но эти списки заполняются только при загрузке готового блока или заказа:
  // окно, собранное с нуля (пустой шаблон → створка → фурнитура), их не
  // имеет вовсе. Расчёт молча не запускался, и в конструкторе не появлялось
  // ни спецификации, ни ошибок подбора фурнитуры — хотя окно уже было.
  //
  // Конструкции есть всегда: даже пустой шаблон — это рама. По ним и решаем.
  const hasContours = (schema.constructions || []).length > 0;
  if (!hasContours) {
    state.builder.lastSpecTotal = 0;
    state.builder.lastSpecLines = [];
    state.builder.lastSpecWarnings = [];
    renderSpecTable();
    updateIndicators();
    return;
  }
  try {
    const product = buildProduct();
    // Номер заказа нужен серверу: от него зависят правила спецификации
    // уровня «этот заказ» и «новые заказы».
    const res = await api('/api/calc', {
      method: 'POST',
      body: { product, orderNumber: state.builder.orderNumber || null },
    });
    state.builder.lastSpecTotal = res.total ?? 0;
    state.builder.lastSpecLines = res.lines || [];
    // Предупреждения расчёта: среди них ошибки подбора фурнитуры — размер или
    // вес створки вне пределов текущей фурнитуры. Показываем их в свойствах
    // створки и в индикаторе ошибок.
    state.builder.lastSpecWarnings = res.warnings || [];
    renderSpecTable();
    renderSpecLines(res.lines || []);
    updateIndicators();
    // Свойства створки перерисовываем только когда набор ошибок изменился:
    // иначе пересчёт на каждое движение сбрасывал бы фокус в полях панели.
    const errSig = furnErrorSignature();
    if (errSig !== state.builder.furnErrSig) {
      state.builder.furnErrSig = errSig;
      renderSashProps();
    }
    // Вес створки стал известен — если открыта спецификация фурнитуры,
    // пересчитываем её: от веса зависит, попадут ли детали с порогом.
    if (state.furnSpecPanel) scheduleFurnSpecRefresh();
  } catch {
    state.builder.lastSpecTotal = 0;
    state.builder.lastSpecWarnings = [];
    renderSpecTable();
    updateIndicators();
  }
}

/** Показать строки серверной спецификации (материалы с ценами). */
function renderSpecLines(lines) {
  const box = $('#spec-table');
  if (!box) return;
  box.innerHTML = '';
  if (!lines.length) {
    box.append(el('p', { class: 'muted' }, 'Спецификация пуста — нажмите пересчёт.'));
    return;
  }

  const table = el('table', { class: 'data spec' });
  table.append(el('tr', {},
    el('th', {}, 'Наименование'),
    el('th', { class: 'art' }, 'Артикул поставщика'),
    el('th', { class: 'num' }, 'Кол-во'),
    el('th', { class: 'num' }, 'Сумма'),
  ));
  for (const l of lines) {
    // Наименование не обрезаем: раньше стоял slice(0, 40), и длинные названия
    // деталей («Планка стопорная для дерева UNI-JET Eurofalz 20х8») теряли
    // хвост, по которому как раз и различаются варианты. Перенос строки в
    // ячейке дешевле, чем потерянный смысл.
    //
    // Колонку «Цена» убрал: в узкой панели она отнимала ширину у названия,
    // из-за чего строки вырастали вдвое. Сумма важнее — она есть и в итоге.
    //
    // В панели конструктора оставлен только артикул поставщика. Код здесь не
    // нужен: панель узкая, а код и без того виден в карточке материала и в
    // базе материалов. Артикул же нужен при заказе детали у поставщика —
    // ровно в тот момент, когда спецификация и открыта.
    const name = String(l.name || '');
    const td = el('td', { title: name }, name);
    // Строки фурнитуры помечаем, чтобы их было видно в общем списке
    if (l.kind === 'furniture') td.classList.add('spec-furn');
    table.append(el('tr', {},
      td,
      el('td', { class: 'art', title: String(l.articleSupplier || '') },
        String(l.articleSupplier || '—')),
      el('td', { class: 'num' }, (Math.round(Number(l.qty) * 1000) / 1000) + ' ' + (l.unit || '')),
      el('td', { class: 'num' }, (Number(l.sumRub) || 0).toFixed(2)),
    ));
  }
  box.append(table);
}

/**
 * Список заказов. Рабочие и архивные — разные вкладки: «удалённый» заказ не
 * пропадает, а уезжает в архив со всеми позициями и схемами окон.
 */
async function loadOrders() {
  const archived = state.ordersView === 'archive';
  const data = await api('/api/orders' + (archived ? '?archived=1' : ''));
  const box = $('#orders-list');
  renderOrdersTabs();

  if (!data.orders.length) {
    box.replaceChildren(el('p', { class: 'muted' }, archived
      ? 'Архив пуст.'
      : 'Заказов пока нет. Соберите изделие в конструкторе и сохраните.'));
    return;
  }
  const canEdit = ['admin', 'manager'].includes(state.user?.role);
  const table = el('table', { class: 'data' });
  table.append(el('tr', {},
    el('th', {}, 'Номер'), el('th', {}, 'Клиент'), el('th', {}, 'Статус'),
    el('th', { class: 'num' }, 'Окон'), el('th', { class: 'num' }, 'Сумма'),
    el('th', {}, archived ? 'В архиве' : 'Создан'), el('th', { class: 'actions-th' }, '')));
  for (const o of data.orders) {
    const actions = el('td', { class: 'row-actions' });
    actions.append(iconButton('open', 'Открыть заказ', () => showOrder(o.number)));
    actions.append(iconButton('pdf', 'Скачать PDF', null, { href: `/api/orders/${o.number}/pdf` }));
    if (canEdit) {
      if (archived) {
        actions.append(iconButton('restore', 'Вернуть заказ из архива', () => restoreOrder(o)));
      } else {
        // Переходы статуса — рядом с колонкой «Статус»: черновик можно
        // согласовать или отправить в производство, из «только чтение» —
        // только вернуть в черновик.
        for (const btn of statusButtons(o)) actions.append(btn);
        actions.append(iconButton('trash', 'Перенести заказ в архив', () => archiveOrder(o), { danger: true }));
      }
    }
    table.append(el('tr', { class: (archived ? 'row-archived ' : '') + (statusOf(o.status).readonly ? 'row-locked' : '') },
      el('td', {}, o.number),
      el('td', {}, o.customer ?? '—'),
      el('td', {}, statusBadge(o.status)),
      el('td', { class: 'num' }, String(o.itemCount ?? 0)),
      el('td', { class: 'num' }, money(o.total ?? 0)),
      el('td', {}, new Date(archived ? (o.archivedAt || o.createdAt) : o.createdAt).toLocaleString('ru-RU')),
      actions));
  }
  box.replaceChildren(table);
}

/**
 * Кнопки перехода в другой статус.
 *
 * Текущий статус кнопкой не показываем — он уже стоит в колонке «Статус».
 * Из «только чтение» единственный переход — назад в черновик: иначе заказ
 * нельзя было бы исправить.
 */
function statusButtons(order) {
  const current = ORDER_STATUS[order.status] ? order.status : 'draft';
  if (current === 'draft') {
    return [
      iconButton('approved', 'Согласовать заказ — запись будет запрещена',
        () => changeOrderStatus(order, 'approved')),
      iconButton('production', 'Отправить в производство — запись будет запрещена',
        () => changeOrderStatus(order, 'production')),
    ];
  }
  return [
    iconButton('restore', 'Вернуть в черновик — снова можно править',
      () => changeOrderStatus(order, 'draft')),
  ];
}

/** Сменить статус заказа и перерисовать список. */
async function changeOrderStatus(order, status) {
  const next = statusOf(status).label;
  const isLocking = statusOf(status).readonly;
  const text = isLocking
    ? `Перевести заказ ${order.number} в статус «${next}»?\n\n`
      + 'После этого заказ станет доступен только для чтения: окна, количества '
      + 'и разделы изменить будет нельзя. Вернуть в черновик можно в любой момент.'
    : `Вернуть заказ ${order.number} в черновик?\n\nЗаказ снова станет доступен для правки.`;
  if (!window.confirm(text)) return;

  try {
    await api(`/api/orders/${encodeURIComponent(order.number)}/status`, {
      method: 'POST', body: { status },
    });
    // Открытая карточка показывает устаревший статус — перерисовываем её
    if (state.orderDetailNumber === order.number) await showOrder(order.number, { scroll: false });
    await loadOrders();
    toast(`Заказ ${order.number}: ${next}`);
  } catch (e) {
    toast(e.message, true);
  }
}

/** Переключатель «Заказы / Архив». */
/**
 * Дать пользователю выбрать JSON-файл и прочитать его.
 *
 * Разбор multipart на сервере ради одного поля не нужен: браузер читает файл
 * сам и отправляет содержимое обычным JSON-запросом. Так импорт работает и для
 * маленького заказа, и для базы материалов в несколько мегабайт.
 *
 * @returns {Promise<{name:string, data:any}|null>} null — выбор отменён
 */
function pickJsonFile() {
  return new Promise((resolve, reject) => {
    const input = el('input', { type: 'file', accept: '.json,application/json', hidden: '' });
    document.body.append(input);
    const done = (fn, value) => { input.remove(); fn(value); };
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      if (!file) return done(resolve, null);
      try {
        const text = await file.text();
        done(resolve, { name: file.name, data: JSON.parse(text) });
      } catch (e) {
        done(reject, new Error(`Не удалось прочитать «${file.name}»: ${e.message}`));
      }
    });
    // Отмена выбора: в новых браузерах приходит событие cancel, в старых его
    // нет — тогда промис просто останется неразрешённым, и это безвредно.
    input.addEventListener('cancel', () => done(resolve, null));
    input.click();
  });
}

/** Скачать файл по ссылке, не уводя страницу с текущего экрана. */
function downloadByLink(href) {
  const a = el('a', { href, download: '' });
  document.body.append(a);
  a.click();
  a.remove();
}

// ─── Единый обмен данными ─────────────────────────────────────────────

/**
 * Разделы обмена. Совпадают с BACKUP_SECTIONS на сервере; порядок — порядок
 * галочек в меню.
 */
const BACKUP_SECTIONS = [
  { id: 'materials', label: 'Материалы', hint: 'материалы, группы, единицы, фото' },
  { id: 'furniture', label: 'Фурнитура', hint: 'наборы, пресеты и состав' },
  { id: 'colors', label: 'Цвета', hint: 'цвета и покрытия' },
  { id: 'characteristics', label: 'Характеристики', hint: 'справочник характеристик' },
  { id: 'systems', label: 'Системы', hint: 'системы, настройки, цвета и привязки' },
  { id: 'orders', label: 'Заказы', hint: 'все заказы с позициями и схемами' },
  { id: 'templates', label: 'Шаблоны', hint: 'сохранённые изделия для вставки' },
  { id: 'constructive', label: 'Конструктив', hint: 'размеры конструктива и цвета слоёв' },
];

const BACKUP_LABELS = Object.fromEntries(BACKUP_SECTIONS.map((s) => [s.id, s.label]));

/** Подпись со счётчиками раздела — одна и та же для базы и для файла. */
function backupCountText(id, c) {
  if (!c) return '';
  const n = (v) => Number(v ?? 0);
  if (id === 'materials') return `материалов ${n(c.items)}, фото ${n(c.photos)}`;
  if (id === 'furniture') return `наборов ${n(c.sets)}`;
  if (id === 'colors') return `цветов ${n(c.items)}`;
  if (id === 'characteristics') return `характеристик ${n(c.attrs)}`;
  if (id === 'systems') return `систем ${n(c.systems)}` + (c.rules ? `, правил ${n(c.rules)}` : '');
  if (id === 'orders') return `заказов ${n(c.orders)}, позиций ${n(c.items)}`;
  if (id === 'templates') return `шаблонов ${n(c.templates)}`;
  if (id === 'constructive') return `настроек ${n(c.settings)}, цветов слоёв ${n(c.colors)}`;
  return '';
}

/** Отмеченные разделы в меню. */
function selectedBackupSections(box) {
  return [...box.querySelectorAll('.backup-section')]
    .filter((c) => c.checked)
    .map((c) => c.value);
}

/**
 * Открыть меню импорта/экспорта.
 *
 * Одно меню на все данные: галочками отмечается, что сохранить или загрузить.
 * Раньше у материалов, фурнитуры, систем и конструктива были отдельные
 * кнопки, и перенос на новый сервер приходилось делать в несколько заходов,
 * помня порядок зависимостей. Теперь это один файл и один порядок.
 */
async function openBackupDialog() {
  const existing = document.getElementById('backup-modal');
  if (existing) existing.remove();

  // Счётчики базы — чтобы перед выгрузкой видеть, сколько чего уйдёт.
  let summary = null;
  try {
    summary = await api('/api/backup/summary');
  } catch { /* меню работает и без счётчиков */ }

  const overlay = el('div', { id: 'backup-modal', class: 'pick-overlay' });
  const box = el('div', { class: 'pick-box backup-box' });
  const close = () => overlay.remove();

  box.append(el('div', { class: 'pick-head' },
    el('span', { class: 'pick-title' }, 'Импорт и экспорт данных'),
    el('button', { class: 'pick-close', title: 'Закрыть', onclick: close }, '×')));
  box.append(el('div', { class: 'pick-sub' },
    'Отметьте разделы. «Сохранить в файл» выгрузит отмеченное в один JSON, '
    + '«Загрузить из файла» возьмёт из файла отмеченное. Картинки материалов '
    + 'переносятся вместе с материалами.'));

  const allRow = el('label', { class: 'backup-row backup-row-all' },
    el('input', { type: 'checkbox', id: 'backup-all', checked: '' }),
    el('span', { class: 'backup-name' }, el('b', {}, 'Всё')),
    el('span', { class: 'backup-note' }, 'все разделы'));
  box.append(allRow);

  const list = el('div', { class: 'backup-list' });
  for (const sec of BACKUP_SECTIONS) {
    const counts = summary?.counts?.[sec.id];
    list.append(el('label', { class: 'backup-row' },
      el('input', { type: 'checkbox', class: 'backup-section', value: sec.id, checked: '' }),
      el('span', { class: 'backup-name' }, sec.label),
      el('span', { class: 'backup-note' },
        sec.hint + (counts ? ` · ${backupCountText(sec.id, counts)}` : ''))));
  }
  box.append(list);

  // Режим нужен только импорту; при экспорте он не влияет ни на что.
  const modeSel = el('select', { id: 'backup-mode', class: 'backup-mode-select' },
    el('option', { value: 'merge' }, 'дополнить — существующее не стирать'),
    el('option', { value: 'replace' }, 'заменить — выбранные разделы заменить данными из файла'));
  box.append(el('label', { class: 'backup-mode' },
    el('span', {}, 'При импорте:'), modeSel));

  const status = el('div', { class: 'backup-status muted', id: 'backup-status' });
  const exportBtn = el('button', { class: 'ghost', id: 'backup-export' }, 'Сохранить в файл');
  const importBtn = el('button', { class: 'primary', id: 'backup-import' }, 'Загрузить из файла');
  box.append(el('div', { class: 'backup-actions' }, exportBtn, importBtn, status));

  const all = allRow.querySelector('input');
  const boxes = [...list.querySelectorAll('.backup-section')];
  const syncAll = () => {
    all.checked = boxes.every((b) => b.checked);
    all.indeterminate = !all.checked && boxes.some((b) => b.checked);
  };
  all.addEventListener('change', () => { for (const b of boxes) b.checked = all.checked; syncAll(); });
  for (const b of boxes) b.addEventListener('change', syncAll);

  exportBtn.addEventListener('click', () => exportBackupSelection(box, status));
  importBtn.addEventListener('click', () => importBackupSelection(box, status));

  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', function onEsc(e) {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onEsc); }
  });

  overlay.append(box);
  document.body.append(overlay);
}

/** Сохранить отмеченные разделы в один файл. */
async function exportBackupSelection(box, status) {
  const ids = selectedBackupSections(box);
  if (!ids.length) { toast('Отметьте хотя бы один раздел', true); return; }
  status.textContent = 'Формирую файл…';
  try {
    // Через fetch, а не ссылкой: если сервер откажет, это увидят текстом, а
    // не пустой вкладкой. Имя файла приходит из Content-Disposition.
    const res = await fetch('/api/backup/export.json?sections=' + encodeURIComponent(ids.join(',')), {
      credentials: 'same-origin',
    });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const j = await res.json();
        msg = j?.error?.message ?? msg;
      } catch { /* не JSON — оставляем HTTP-код */ }
      throw new Error(msg);
    }
    // Читаем байты и оборачиваем в Blob сами. `res.blob()` в Chromium может
    // отвалиться «Failed to fetch» на большом ответе, который сервер отдаёт
    // сжатым (gzip): файл экспорта с фотографиями — 20–25 МБ, и выгрузка
    // падала именно на этом шаге. arrayBuffer() тот же ответ читает штатно.
    const buf = await res.arrayBuffer();
    const blob = new Blob([buf], {
      type: res.headers.get('content-type') || 'application/json; charset=utf-8',
    });
    const cd = res.headers.get('content-disposition') ?? '';
    const m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
    const name = m ? decodeURIComponent(m[1]) : 'oknaprofi-backup.json';
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    const size = blob.size >= 1024 * 1024
      ? `${(blob.size / 1024 / 1024).toFixed(1)} МБ`
      : `${Math.max(1, Math.round(blob.size / 1024))} КБ`;
    status.textContent = `Файл «${name}» сохранён (${size})`;
    toast('Файл экспорта сохранён');
  } catch (e) {
    status.textContent = e.message;
    toast(e.message, true);
  }
}

/**
 * Загрузить отмеченные разделы из файла.
 *
 * Старые файлы одного раздела (материалы, фурнитура, конструктив, заказ)
 * продолжают открываться: у них свой маркер и свой маршрут.
 */
async function importBackupSelection(box, status) {
  const ids = selectedBackupSections(box);
  if (!ids.length) { toast('Отметьте хотя бы один раздел', true); return; }
  let picked;
  try {
    picked = await pickJsonFile();
  } catch (e) {
    toast(e.message, true);
    return;
  }
  if (!picked) return;

  const bundle = picked.data;
  const mode = box.querySelector('#backup-mode')?.value === 'replace' ? 'replace' : 'merge';
  if (!bundle || typeof bundle !== 'object') {
    toast('Файл пуст или не является JSON-объектом', true);
    return;
  }

  if (bundle.format !== 'oknaprofi-backup') {
    await importLegacyBundle(bundle, picked.name, mode, status);
    return;
  }

  const available = Array.isArray(bundle.sections) && bundle.sections.length
    ? bundle.sections
    : Object.keys(bundle.data ?? {});
  const chosen = ids.filter((id) => available.includes(id));
  if (!chosen.length) {
    toast('В файле нет отмеченных разделов. Отметьте те, что есть в файле.', true);
    return;
  }
  const lines = chosen.map((id) => {
    const c = bundle.counts?.[id] ?? bundle.data?.[id]?.counts ?? null;
    return `  • ${BACKUP_LABELS[id] ?? id}${c ? ' — ' + backupCountText(id, c) : ''}`;
  });
  const skipped = available.filter((id) => !chosen.includes(id)).map((id) => BACKUP_LABELS[id] ?? id);
  const ok = window.confirm(
    `Импортировать из файла «${picked.name}»?\n\n`
    + `Будут импортированы:\n${lines.join('\n')}\n`
    + (skipped.length ? `\nНе отмечены и останутся как есть: ${skipped.join(', ')}.\n` : '')
    + `\nРежим: ${mode === 'replace'
      ? 'ЗАМЕНИТЬ — выбранные разделы будут заменены данными из файла.'
      : 'дополнить — данные из файла добавятся и обновятся, остальное останется.'}`,
  );
  if (!ok) return;

  status.textContent = 'Импортирую…';
  try {
    const res = await api('/api/backup/import', {
      method: 'POST',
      body: { ...bundle, sections: chosen, mode },
    });
    const msg = describeBackupImport(res);
    status.textContent = msg;
    toast(msg);
    await reloadAfterBackupImport();
  } catch (e) {
    status.textContent = e.message;
    toast(e.message, true);
  }
}

/** Импорт файла старого формата (один раздел) — целиком. */
async function importLegacyBundle(bundle, name, mode, status) {
  const legacy = {
    'oknaprofi-materials': { url: '/api/materials/import', label: 'база материалов' },
    'oknaprofi-furniture': { url: '/api/furniture/import', label: 'каталог фурнитуры' },
    'oknaprofi-constructive': { url: '/api/constructive/import', label: 'настройки конструктора' },
    'oknaprofi-order': { url: '/api/orders/import', label: 'заказ' },
  }[bundle.format];
  if (!legacy) {
    toast(`Это не файл обмена «ОкнаПрофи»: формат «${bundle.format ?? 'без маркера'}» не поддерживается`, true);
    return;
  }
  const ok = window.confirm(
    `Файл «${name}» — старая выгрузка: ${legacy.label}.\n\n`
    + 'Он импортируется целиком, без выбора разделов (галочки относятся к новому '
    + 'единому файлу обмена). Продолжить?',
  );
  if (!ok) return;
  status.textContent = 'Импортирую…';
  try {
    const body = bundle.format === 'oknaprofi-order' ? bundle : { ...bundle, mode };
    await api(legacy.url, { method: 'POST', body });
    const msg = `Импортировано: ${legacy.label}`;
    status.textContent = msg;
    toast(msg);
    await reloadAfterBackupImport();
  } catch (e) {
    status.textContent = e.message;
    toast(e.message, true);
  }
}

/** Что именно импортировалось — в одну строку для тоста и меню. */
function describeBackupImport(res) {
  const imp = res.imported ?? {};
  const n = (v) => Number(v ?? 0);
  const parts = [];
  if (imp.materials) {
    const c = imp.materials.created ?? {};
    const u = imp.materials.updated ?? {};
    parts.push(`материалов ${n(c.mat_items) + n(u.mat_items)}`
      + ` (новых ${n(c.mat_items)}, обновлено ${n(u.mat_items)})`
      + (n(c.mat_item_photos) ? `, фото ${n(c.mat_item_photos)}` : ''));
  }
  if (imp.colors) {
    const c = imp.colors.created ?? {};
    const u = imp.colors.updated ?? {};
    parts.push(`цветов ${n(c.mat_items) + n(u.mat_items)}`);
  }
  if (imp.characteristics) {
    const c = imp.characteristics.created ?? {};
    const u = imp.characteristics.updated ?? {};
    parts.push(`характеристик ${n(c.mat_attrs) + n(u.mat_attrs)}`);
  }
  if (imp.systems) {
    const s = imp.systems.systems ?? {};
    parts.push(`систем ${n(s.created)} новых, ${n(s.updated)} обновлено`);
    const rulesN = n(imp.systems.created?.spec_rules) + n(imp.systems.updated?.spec_rules);
    if (rulesN) parts.push(`правил спецификаций ${rulesN}`);
    const missI = imp.systems.missing?.items?.length ?? 0;
    const missF = imp.systems.missing?.furniture?.length ?? 0;
    if (missI || missF) parts.push(`не найдено в базе: материалов ${missI}, фурнитуры ${missF}`);
  }
  if (imp.constructive) {
    const c = imp.constructive.created ?? {};
    const u = imp.constructive.updated ?? {};
    parts.push(`настроек конструктива ${n(c.constructive_settings) + n(u.constructive_settings)}`);
  }
  if (imp.furniture) {
    const c = imp.furniture.created ?? {};
    const u = imp.furniture.updated ?? {};
    parts.push(`фурнитуры ${n(c.furn_sets) + n(u.furn_sets)} наборов`);
  }
  if (imp.orders) {
    const o = imp.orders;
    parts.push(`заказов ${n(o.created)}`
      + (n(o.skipped) ? `, пропущено ${n(o.skipped)} (номер уже занят)` : '')
      + (n(o.replaced) ? `, заменено ${n(o.replaced)}` : ''));
  }
  return 'Импорт завершён: ' + (parts.length
    ? parts.join('; ')
    : (res.sections ?? []).map((id) => BACKUP_LABELS[id] ?? id).join(', '));
}

/** Перечитать всё, что зависит от импортированных данных. */
async function reloadAfterBackupImport() {
  try { await loadBuilderData(); } catch { /* ниже попробует ещё раз */ }
  try { await loadSystemList(); } catch { /* работаем на системе по умолчанию */ }
  try { await loadConstructive(state.builder.systemRef || null); } catch { /* ... */ }
  try { await loadOrders(); } catch { /* ... */ }
  if (state.tab === 'catalog') {
    try { await initMaterialsTab(); } catch { /* ... */ }
  } else if (state.tab === 'builder') {
    try { recalcCells(); renderCanvas(); renderSpecTable(); } catch { /* ... */ }
  }
}

function renderOrdersTabs() {
  const box = $('#orders-tabs');
  if (!box) return;
  const mk = (view, label) => el('button', {
    class: 'seg' + (state.ordersView === view ? ' active' : ''),
    onclick: () => { state.ordersView = view; loadOrders().catch((e) => toast(e.message, true)); },
  }, label);
  box.replaceChildren(mk('active', 'Заказы'), mk('archive', 'Архив'));
}

/** Перенести заказ в архив (не удаляет: схемы окон нужны для истории). */
async function archiveOrder(order) {
  const ok = window.confirm(
    `Перенести заказ ${order.number} в архив?\n\n`
    + `Заказ не удаляется: он уйдёт из рабочего списка в «Архив» `
    + `вместе со всеми окнами и схемами. Оттуда его можно вернуть.`,
  );
  if (!ok) return;
  try {
    await api(`/api/orders/${encodeURIComponent(order.number)}/archive`, {
      method: 'POST', body: { reason: 'удалён пользователем' },
    });
    // Если этот заказ открыт в конструкторе — контекст больше не действителен
    if (state.builder.orderNumber === order.number) {
      state.builder.orderNumber = null;
      state.builder.itemId = null;
      state.builder.orderItemIndex = null;
      state.builder.itemName = null;
      state.builder.readonly = false;
      updateOrderBadge();
    }
    $('#order-detail-card').hidden = true;
    await loadOrders();
    toast(`Заказ ${order.number} перенесён в архив`);
  } catch (e) {
    toast(e.message, true);
  }
}

/** Вернуть заказ из архива в рабочий список. */
async function restoreOrder(order) {
  try {
    await api(`/api/orders/${encodeURIComponent(order.number)}/restore`, { method: 'POST' });
    await loadOrders();
    toast(`Заказ ${order.number} возвращён из архива`);
  } catch (e) {
    toast(e.message, true);
  }
}

/**
 * Открыть карточку заказа.
 *
 * @param {string} number номер заказа
 * @param {{scroll?: boolean}} opts scroll:false — перерисовать без прыжка
 *   к началу карточки (нужно после смены статуса: пользователь уже смотрит
 *   на заказ и не должен терять место)
 */
async function showOrder(number, opts = {}) {
  const data = await api(`/api/orders/${number}`);
  if (!state.user) {
    try { state.user = (await api('/api/auth/me')).user; } catch { /* уже на экране входа */ }
  }
  // Запоминаем, какой заказ открыт: после смены статуса карточку надо
  // перерисовать, а список об этом ничего не знает
  state.orderDetailNumber = data.order.number;
  renderOrderDetail(data.order);
  if (opts.scroll !== false) scrollToOrderDetail();
}

/**
 * Прокрутить экран к открытому заказу.
 *
 * Список заказов длинный, а карточка открывается ниже него — без прокрутки
 * кажется, что нажатие на «открыть» ничего не сделало. Прокручиваем после
 * отрисовки, когда у карточки уже есть настоящая высота.
 */
function scrollToOrderDetail() {
  const card = $('#order-detail-card');
  if (!card || card.hidden) return;
  // requestAnimationFrame — чтобы дождаться раскладки после replaceChildren
  requestAnimationFrame(() => {
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

/**
 * Отрисовать карточку заказа. Вынесено из showOrder, потому что карточку
 * приходится перерисовывать после каждого сохранения окна — иначе в ней
 * оставались бы старые суммы и старый состав позиций.
 */
/**
 * Нарисовать уменьшенный эскиз окна в canvas.
 *
 * Без размерных линий и подписей стёкол (showDims: false) — в списке нужен
 * силуэт изделия, а не чертёж. Поле вокруг тоже маленькое: при 56 px на
 * холсте 120×96 от изделия ничего не осталось бы.
 *
 * @param {Object} schema схема изделия из payload позиции
 * @param {number} w ширина холста, css-px
 * @param {number} h высота холста, css-px
 * @returns {HTMLCanvasElement}
 */
/**
 * Эскиз окна для строки заказа.
 *
 * @param {object} schema — схема изделия
 * @param {number} [w] — ширина холста, CSS-px
 * @param {number} [h] — высота холста, CSS-px
 * @param {object} [palette] — палитра изделия (см. itemPalette). Без неё
 *   эскиз нарисуется в цветах, которые сейчас стоят в конструкторе.
 */
/**
 * Снимок настроек движка, от которых зависит чертёж.
 *
 * Эскизы позиций заказа рисуются тем же движком, что и холст конструктора, а
 * движок хранит настройки производства в модульном состоянии. Чтобы на время
 * эскиза подставить настройки его системы и не испортить открытое окно,
 * запоминаем состояние целиком и возвращаем его после отрисовки.
 */
function constructiveSnapshot() {
  return {
    values: {
      ...PROFILE_WIDTHS,
      ...visualValues(),
      ...sizeOptions(),
      ...cornerOptions(),
      ...onlayOutlineOptions(),
    },
    colors: { ...COLOR_STATE },
  };
}

/**
 * Выполнить отрисовку с настройками конструктива конкретной системы.
 *
 * Без этого все эскизы в заказе рисуются по настройкам системы, последней
 * открытой в конструкторе: в заказе из окон ОДА и «Безрамного остекления»
 * оба эскиза получали, например, ширины ОДА. Настройки каждой позиции
 * приходят с сервера вместе с заказом (`constr`), здесь они применяются на
 * время одного эскиза, после чего движок возвращается к прежнему состоянию.
 *
 * @param {object|null} values — настройки системы, ключ → число
 * @param {() => void} draw — отрисовка
 */
function withConstructive(values, draw) {
  if (!values || typeof values !== 'object') return draw();
  const saved = constructiveSnapshot();
  try {
    resetConstructive();
    resetVisual();
    resetSizeOptions();
    resetCornerOptions();
    resetOnlayOutlineOptions();
    applyConstructiveValues(values);
    return draw();
  } finally {
    resetConstructive();
    resetVisual();
    resetSizeOptions();
    resetCornerOptions();
    resetOnlayOutlineOptions();
    resetColors();
    applyConstructiveValues(saved.values);
    setColors(saved.colors);
  }
}

function makeThumb(schema, w = 120, h = 96, palette = null, constr = null) {
  const canvas = document.createElement('canvas');
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  canvas.className = 'order-thumb';
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  if (schema && Array.isArray(schema.constructions) && schema.constructions.length) {
    try {
      // Настройки конструктива — своей системы: иначе эскиз рисовался бы по
      // размерам последнего открытого окна (см. withConstructive).
      withConstructive(constr, () => {
        drawSchema(ctx, w, h, attachSchemaDefaults(schema), {
          showDims: false, margin: 4, view: 'inside',
          furnOpenTypes: furnOpenTypeMap(),
          // Цвета — самого изделия, а не текущего состояния конструктора
          ...(palette ? { palette } : {}),
        });
      });
    } catch {
      // Битая схема не должна ронять всю карточку заказа — останется пустой эскиз
      ctx.clearRect(0, 0, w, h);
    }
  }
  return canvas;
}

/**
 * Площадь позиции в мм² — точное целое.
 *
 * Габарит позиции хранится в целых миллиметрах, поэтому площадь в мм² тоже
 * целая. Считать сразу в м² нельзя: сумма площадей накапливает ошибку
 * плавающей точки, и «Общая площадь» перестаёт сходиться со столбцом.
 */
function itemAreaMm2(item) {
  return (Number(item.width) || 0) * (Number(item.height) || 0);
}

/** Округлить площадь до трёх знаков после запятой — как в спецификации. */
function roundAreaM2(v) {
  return Math.round((Number(v) || 0) * 1000) / 1000;
}

/**
 * Площадь позиции в м², округлённая до трёх знаков.
 *
 * Именно это число видит пользователь в столбце «Площадь». Общая площадь
 * заказа складывается из таких же округлённых значений — иначе итог не
 * сходился бы с суммой столбца.
 *
 * @param {Object} item — позиция заказа (width, height в мм)
 * @returns {number}
 */
function itemAreaM2(item) {
  return roundAreaM2(itemAreaMm2(item) / 1e6);
}

/**
 * Площадь в м² строкой: три знака после запятой, хвостовые нули убраны.
 *
 * «1.960» → «1.96», «2.250» → «2.25», «1.777» → «1.777».
 *
 * @param {number} v — площадь в м²
 * @returns {string}
 */
function areaText(v) {
  const s = roundAreaM2(v).toFixed(3).replace(/\.?0+$/, '');
  return s === '' || s === '-' ? '0' : s;
}

/**
 * Изменить позицию заказа и перерисовать карточку.
 *
 * Один путь для всех правок из таблицы: название, цвет, тип фурнитуры.
 * Ответ сервера содержит заказ целиком, поэтому перерисовываем по нему —
 * суммы и сводка ошибок приходят уже пересчитанными.
 *
 * @param {object} order — заказ, в котором правим
 * @param {object} item — позиция
 * @param {object} body — { name?, colors?, furn? }
 * @param {string} [okText] — сообщение при успехе
 */
async function patchOrderItem(order, item, body, okText) {
  try {
    const data = await api(`/api/orders/${encodeURIComponent(order.number)}/items/${item.id}`, {
      method: 'PATCH', body,
    });
    // Если это окно открыто в конструкторе — обновим подпись в тулбаре
    if (state.builder.itemId === item.id) {
      state.builder.orderItemIndex = indexOfItem(data.order, item.id);
      updateOrderBadge();
    }
    renderOrderDetail(data.order);
    await loadOrders();
    if (okText) toast(okText);
  } catch (e) {
    toast(e.message, true);
    renderOrderDetail(order); // вернуть прежнее состояние
  }
}

/**
 * Ячейка названия позиции: текст, по клику — поле ввода.
 *
 * Имя позиции живёт в заказе, а не в схеме изделия, поэтому правится без
 * пересчёта. Enter и уход из поля сохраняют, Esc отменяет.
 */
function itemNameCell(order, item, canEdit) {
  const text = el('span', { class: 'item-name-text' }, item.name || 'Изделие');
  if (!canEdit) return text;

  text.classList.add('is-editable');
  text.title = 'Нажмите, чтобы изменить название позиции';
  text.addEventListener('click', () => {
    const input = el('input', {
      class: 'item-name-input', type: 'text', value: item.name || '',
      maxlength: '120', title: 'Enter — сохранить, Esc — отменить',
    });
    const finish = (save) => {
      const v = input.value.trim();
      if (save && v && v !== item.name) {
        patchOrderItem(order, item, { name: v }, `Позиция переименована: ${v}`);
      } else {
        renderOrderDetail(order);
      }
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    text.replaceWith(input);
    input.focus();
    input.select();
  });
  return text;
}

/**
 * Ячейка «Цвет снаружи / изнутри».
 *
 * Две плашки: снаружи — алюминиевые накладки (RAL), изнутри — дерево
 * (Sikkens). Клик открывает палитру; выбор сохраняется в заказе сразу.
 */
function itemColorsCell(order, item, canEdit) {
  const colors = itemColorsOf(item);
  const cell = el('td', { class: 'col-colors' });

  const chip = (side, label) => {
    const c = colors[side] || {};
    const sw = el('span', { class: 'color-chip-mini' });
    if (c.hex) sw.style.background = c.hex;
    else sw.classList.add('is-empty');
    const name = c.name || (c.ref ? 'выбран' : 'не задан');
    const btn = el('button', {
      class: 'color-btn' + (canEdit ? ' is-editable' : ''),
      title: canEdit
        ? `${label}: ${name}. Нажмите, чтобы выбрать цвет`
        : `${label}: ${name}`,
      type: 'button',
    }, sw, el('span', { class: 'color-btn-name' }, name));

    if (canEdit) {
      btn.addEventListener('click', () => {
        const items = paletteFor(side).map((x) => ({ ...x, group: x.group || '' }));
        pickFromBase({
          title: label,
          subtitle: `Изделие «${item.name}». Палитра: ${side === 'outside' ? 'RAL (накладки)' : 'Sikkens (дерево)'}`,
          items,
          current: c.ref || null,
          empty: '— не задан —',
          onPick: (ref) => {
            const found = items.find((x) => x.ref === ref);
            const next = {
              ...colors,
              [side]: {
                ref: ref || '',
                hex: found?.hex || '',
                name: found?.name || '',
              },
            };
            patchOrderItem(order, item, { colors: next },
              ref ? `${label}: ${found?.name || 'выбран'}` : `${label}: снят`);
          },
        });
      });
    }
    return btn;
  };

  cell.append(el('div', { class: 'color-pair' },
    chip('outside', 'Снаружи'),
    chip('inside', 'Изнутри')));
  return cell;
}

/**
 * Ячейка «Тип фурнитуры»: текущий пресет, по клику — выбор из каталога.
 *
 * Смена фурнитуры меняет состав комплекта и цену, поэтому сервер
 * пересчитывает изделие целиком. В окне может быть несколько створок —
 * пресет ставится на все сразу, иначе в одной колонке не уместить разные.
 */
function itemFurnCell(order, item, canEdit) {
  const label = itemFurnLabel(item);
  const cell = el('td', { class: 'col-furn' });
  // Схема нужна, чтобы менять фурнитуру: сервер пересчитывает изделие по ней.
  // Без схемы менять нечего, поэтому кнопка остаётся подписью.
  const hasSchema = Boolean(item.spec?.schema?.constructions?.length);
  // Фурнитура крепится к створке. В глухом окне ставить её не на что:
  // выбор заблокирован, иначе пользователь выбрал бы комплект, который
  // никуда не попал бы, — а цена при этом пересчиталась бы.
  const hasSashes = itemHasSashes(item);
  const editable = canEdit && hasSchema && hasSashes;
  const btn = el('button', {
    class: 'furn-btn' + (editable ? ' is-editable' : ''),
    type: 'button',
    title: !hasSchema ? 'Схема не сохранилась — менять фурнитуру нечем'
      : (!hasSashes ? 'В изделии нет створок — фурнитуру ставить не на что'
        : (canEdit
          ? `${label.text}. Нажмите, чтобы выбрать тип фурнитуры для всех створок изделия`
          : label.text)),
  }, label.text);

  if (editable) {
    btn.addEventListener('click', () => {
      const refs = itemFurnRefs(item);
      const items = (state.furnPresets || []).map((p) => ({
        ref: p.ref,
        name: p.name,
        group: p.open_type || '',
        note: p.set_name ? `${p.rows_count} дет.` : 'состав не задан',
      }));
      pickFromBase({
        title: 'Тип фурнитуры',
        subtitle: `Изделие «${item.name}». Пресет ставится на все створки окна, `
          + 'состав и цена пересчитываются.',
        items,
        current: refs.length === 1 ? refs[0] : null,
        empty: '— снять фурнитуру —',
        onPick: (ref) => {
          patchOrderItem(order, item, { furn: ref ?? '' },
            ref ? `Фурнитура: ${furnPresetName(ref)}` : 'Фурнитура снята');
        },
      });
    });
  }
  cell.append(btn);
  return cell;
}

/**
 * Скопировать ссылку в буфер обмена.
 *
 * navigator.clipboard работает только в защищённом контексте (https или
 * localhost). Программа ставится и на обычный http в локальной сети, поэтому
 * нужен запасной путь через скрытое поле и execCommand — иначе кнопка молча
 * не работала бы там, где она нужнее всего.
 *
 * @param {string} url — полный адрес
 * @param {string} what — что копируем, для сообщения («заказ», «окно»)
 */
async function copyLink(url, what = 'ссылка') {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(url);
    } else {
      const ta = el('textarea', { style: 'position:fixed;left:-9999px;top:0' });
      ta.value = url;
      document.body.append(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast(`Ссылка на ${what} скопирована: ${url}`);
  } catch (e) {
    // Не смогли скопировать — показываем адрес, чтобы его можно было
    // выделить руками. Молчать нельзя: пользователь решит, что скопировалось.
    window.prompt(`Ссылка на ${what} — скопируйте вручную:`, url);
  }
}

/**
 * Постоянная ссылка на заказ или на окно.
 *
 * Адрес строится от текущего origin: программа живёт и на localhost, и на
 * сервере в сети, а ссылка должна открываться у того, кому её передали.
 */
function orderLink(uid) {
  return `${location.origin}${location.pathname}?order=${encodeURIComponent(uid)}`;
}

function itemLink(uid) {
  return `${location.origin}${location.pathname}?item=${encodeURIComponent(uid)}`;
}

function renderOrderDetail(o) {
  $('#order-title').textContent = `Заказ ${o.number}`;
  // Запоминаем открытый заказ целиком: кнопке «Новое изделие» нужен его
  // статус, чтобы не пустить в закрытый заказ.
  state.orderDetail = o;
  const box = $('#order-detail');
  box.replaceChildren();

  // Статус «Согласовано»/«В производство» запрещает запись: заказ остаётся
  // видимым и печатается, но править окна, количества и разделы нельзя.
  const locked = Boolean(o.readonly);
  const st = statusOf(o.status);

  box.append(el('p', { class: 'muted' },
    `Клиент: ${o.customer ?? '—'} · Статус: `, statusBadge(o.status),
    ` · Создан: ${new Date(o.createdAt).toLocaleString('ru-RU')}`,
    o.createdBy ? ` · Завёл: ${o.createdBy}` : ''));

  if (locked) {
    box.append(el('p', { class: 'locked-note' },
      `Заказ в статусе «${st.label}» — изменение запрещено. `
      + 'Верните его в черновик, чтобы отредактировать окна или разделы.'));
  }

  // isManager — есть ли право на действия с заказом вообще;
  // canEdit — разрешена ли запись с учётом статуса (в закрытом статусе нет)
  const isManager = ['admin', 'manager'].includes(state.user?.role);
  const canEdit = isManager && !locked;

  const table = el('table', { class: 'data order-items' });
  table.append(el('tr', {},
    el('th', {}, '№'), el('th', {}, 'Эскиз'), el('th', {}, 'Позиция'),
    // Система — только для чтения. Менять её из карточки нельзя: от неё
    // зависят размеры профилей и состав спецификации, то есть изделие
    // пришлось бы пересчитывать. Система выбирается в конструкторе.
    el('th', { class: 'col-system' }, 'Система'),
    el('th', { class: 'col-colors' }, 'Цвет снаружи / изнутри'),
    el('th', { class: 'col-furn' }, 'Тип фурнитуры'),
    el('th', { class: 'num' }, 'Габарит, мм'), el('th', { class: 'num' }, 'Площадь, м²'),
    // Класс на заголовке тоже нужен: ширина колонки задаётся в th, а не в td
    el('th', { class: 'num qty-cell' }, 'Кол-во'), el('th', { class: 'num' }, 'Цена'),
    el('th', { class: 'num' }, 'Сумма'), el('th', { class: 'actions-th' }, '')));
  o.items.forEach((it, i) => {
    const hasSchema = Boolean(it.spec?.schema?.constructions?.length);
    const itemErrors = itemErrorsOf(it);
    const actions = el('td', { class: 'row-actions' });

    // Открыть окно в конструкторе. Доступно и в закрытом заказе: изделие
    // можно рассмотреть и даже построить заново, сохранить правку нельзя —
    // об этом скажут кнопка и подпись в тулбаре.
    actions.append(iconButton(
      'edit',
      !hasSchema ? 'Схема не сохранилась'
        : (locked ? 'Открыть окно в конструкторе для просмотра — сохранение запрещено'
          : 'Открыть это окно в конструкторе для правки'),
      () => openItemInBuilder(o, it),
      { disabled: !hasSchema },
    ));

    // Постоянная ссылка на это окно: /?item=<uid> открывает его в
    // конструкторе. Доступна всем, у кого есть доступ к заказу, — это
    // способ передать конкретное окно коллеге, не описывая его словами.
    if (it.uid) {
      actions.append(iconButton('link', 'Скопировать ссылку на это окно',
        () => copyLink(itemLink(it.uid), 'окно')));
    }

    if (isManager) {
      // Копирование разрешено и в закрытом заказе: копия уходит в новый
      // заказ, поэтому запрет на запись исходного не мешает взять изделие
      // в работу. Удаление — изменение самого заказа, оно закрыто.
      actions.append(iconButton('copy', locked
        ? 'Скопировать окно в новый заказ'
        : 'Скопировать окно — в этот заказ или в другой', () => copyOrderItem(o, it)));
      if (canEdit) {
        actions.append(iconButton('trash', 'Убрать окно из заказа', () => removeOrderItem(o, it), { danger: true }));
      }
    }

    // Количество правится на месте: стрелки «−/+» и поле ввода.
    // Отдельная панель справа была бы лишним кликом ради «+1 шт».
    const qtyCell = el('td', { class: 'num qty-cell' });
    const qtyBox = el('span', { class: 'qty-box' });
    if (canEdit) {
      qtyBox.append(el('button', {
        class: 'qty-btn',
        title: 'На одну меньше',
        onclick: () => changeItemQuantity(o, it, it.quantity - 1),
      }, '−'));
    }
    const qtyInput = el('input', {
      class: 'qty-input', type: 'number', min: '1', step: '1', value: String(it.quantity),
      title: canEdit ? 'Количество изделий' : 'Количество',
    });
    if (!canEdit) qtyInput.disabled = true;
    qtyInput.addEventListener('change', () => {
      const v = Math.max(1, Math.round(Number(qtyInput.value) || 1));
      if (v === it.quantity) { qtyInput.value = String(it.quantity); return; }
      changeItemQuantity(o, it, v);
    });
    qtyBox.append(qtyInput);
    if (canEdit) {
      qtyBox.append(el('button', {
        class: 'qty-btn',
        title: 'На одну больше',
        onclick: () => changeItemQuantity(o, it, it.quantity + 1),
      }, '+'));
    }
    qtyCell.append(qtyBox);

    // Эскиз — кнопка: клик открывает это изделие в конструкторе. Так же, как
    // иконка «карандаш», только очевиднее: эскиз и есть изделие.
    //
    // Цвета берём из оформления самой позиции: в заказе у каждого изделия
    // свои, и общее состояние конструктора тут не годится — иначе все эскизы
    // перекрашивались бы под последнее сохранённое окно.
    const thumbPalette = itemPalette(it);
    const thumbCell = el('td', { class: 'thumb-cell' });
    if (hasSchema) {
      const thumbBtn = el('button', {
        class: 'thumb-btn',
        title: locked
          ? 'Открыть окно в конструкторе для просмотра — сохранение запрещено'
          : 'Открыть это окно в конструкторе',
      }, makeThumb(it.spec?.schema, 120, 96, thumbPalette, it.constr));
      thumbBtn.addEventListener('click', () => openItemInBuilder(o, it));
      thumbCell.append(thumbBtn);
    } else {
      thumbCell.append(makeThumb(it.spec?.schema, 120, 96, thumbPalette, it.constr));
    }

    table.append(el('tr', {},
      el('td', { class: 'num' }, String(i + 1)),
      thumbCell,
      el('td', { class: 'item-name' },
        // Название правится на месте: клик по тексту превращает его в поле.
        // Имя позиции живёт в заказе, а не в схеме, поэтому его можно менять
        // без пересчёта изделия.
        itemNameCell(o, it, canEdit),
        // Плашка «Есть ошибки» рядом: проблемное окно видно в списке сразу,
        // без открытия конструктора.
        itemErrors.count ? itemErrorsBadge(itemErrors) : null),
      el('td', { class: 'item-system', title: 'Система производства — меняется только в конструкторе' },
        it.systemName || el('span', { class: 'muted' }, '—')),
      itemColorsCell(o, it, canEdit),
      itemFurnCell(o, it, canEdit),
      el('td', { class: 'num' }, `${it.width}×${it.height}`),
      el('td', { class: 'num' }, areaText(itemAreaM2(it))),
      qtyCell,
      el('td', { class: 'num' }, money(it.unitPrice)),
      el('td', { class: 'num' }, money(it.total)),
      actions));
  });
  box.append(table);

  // ─── Сводка ───
  // Общая площадь — по количеству: заказ на 3 одинаковых окна площадью 2 м²
  // занимает 6 м², а не 2. Складываем уже округлённые площади позиций: так
  // итог в точности равен сумме того, что видно в столбце.
  const totalArea = roundAreaM2(o.items.reduce(
    (s, it) => s + itemAreaM2(it) * (Number(it.quantity) || 0), 0));
  const totalPieces = o.items.reduce((s, it) => s + (Number(it.quantity) || 0), 0);
  // Средняя стоимость квадратного метра — по всему заказу. Считаем от итога
  // заказа, а не от суммы цен позиций: в итоге уже учтены скидка и наценка.
  const avgPerM2 = totalArea > 0 ? (Number(o.total) || 0) / totalArea : 0;
  box.append(el('div', { class: 'order-summary' },
    el('div', { class: 'summary-item' },
      el('span', { class: 'summary-label' }, 'Позиций'), el('span', { class: 'summary-value' }, String(o.items.length))),
    el('div', { class: 'summary-item' },
      el('span', { class: 'summary-label' }, 'Изделий'), el('span', { class: 'summary-value' }, String(totalPieces))),
    el('div', { class: 'summary-item' },
      el('span', { class: 'summary-label' }, 'Общая площадь'),
      el('span', { class: 'summary-value' }, `${areaText(totalArea)} м²`)),
    el('div', { class: 'summary-item' },
      el('span', { class: 'summary-label' }, 'Средняя цена м²'),
      el('span', { class: 'summary-value' }, avgPerM2 > 0 ? `${money(avgPerM2)} ₽` : '—')),
    el('div', { class: 'summary-item summary-total' },
      el('span', { class: 'summary-label' }, 'Итого'), el('span', { class: 'summary-value' }, `${money(o.total)} ₽`))));

  // Табличные части заказа (блок 6)
  const section = (title, rows) => {
    const wrap = el('div', { class: 'section' }, el('h3', {}, title));
    if (!rows.length) wrap.append(el('p', { class: 'muted' }, 'пусто'));
    else wrap.append(el('ul', {}, rows.map((r) => el('li', {}, r))));
    return wrap;
  };
  box.append(el('div', { class: 'sections' },
    section('Состояние доставки', [o.deliveryState]),
    section('План', o.planning.map((p) => `${p.date} · мощность ${p.power}`)),
    section('Контакты', o.contacts.map((c) => `${c.kind}: ${c.value}`)),
    section('Доп. свойства', o.extraFields.map((e) => `${e.property}: ${e.value ?? '—'}`)),
    section('Связанные заказы', [
      ...o.links,
      ...o.related.map((r) => r.note ? `${r.number} (${r.note})` : r.number),
    ]),
    section('Состав', o.composition.map((c) => `${c.item} × ${c.quantity}${c.note ? ' — ' + c.note : ''}`)),
  ));

  // Редактор разделов (manager+). Для viewer его нет вовсе; в статусе
  // «только чтение» показываем неактивную версию — менеджер должен видеть,
  // что разделы существуют, но закрыты, а не гадать, куда они делись.
  if (isManager) {
    box.append(sectionsEditor(o));
  }

  // Сводная спецификация заказа: одинаковый материал из всех позиций одной
  // строкой. В заказе на тринадцать окон один и тот же саморез встречается
  // в каждой позиции — без свода приходится складывать вручную, а закупщику
  // нужно готовое «сколько всего».
  const summary = o.specSummary ?? [];
  if (summary.length) {
    const fold = el('details', { class: 'order-spec-fold' });
    fold.append(el('summary', {}, `Сводная спецификация заказа (${summary.length} поз.)`));
    const t = el('table', { class: 'data spec spec-summary' });
    t.append(el('tr', {},
      el('th', {}, 'Наименование'), el('th', {}, 'Код'), el('th', {}, 'Артикул поставщика'),
      el('th', { class: 'num' }, 'Кол-во'), el('th', { class: 'num' }, 'Цена'),
      el('th', { class: 'num' }, 'Сумма'), el('th', {}, 'Позиции')));
    for (const l of summary) {
      t.append(el('tr', { class: l.merged ? 'row-merged' : '' },
        el('td', { title: l.name }, String(l.name || '')),
        el('td', { class: 'muted' }, String(l.article || '')),
        el('td', { class: 'muted', title: String(l.articleSupplier || '') },
          String(l.articleSupplier || '—')),
        el('td', { class: 'num' }, `${formatQty(l.qty)} ${l.unit || ''}`),
        el('td', { class: 'num' }, money(l.unitPrice ?? 0)),
        el('td', { class: 'num' }, money(l.sum ?? 0)),
        // Из каких позиций заказа сложился материал: видно, что строка
        // не «потерялась», а собрана из нескольких изделий. Подряд идущие
        // номера свёрнуты в диапазон — иначе список занимает всю колонку.
        el('td', { class: 'muted', title: (l.positions || []).join(', ') },
          l.positionsText || (l.positions || []).join(', '))));
    }
    const totalSum = summary.reduce((a, l) => a + (Number(l.sum) || 0), 0);
    t.append(el('tr', { class: 'row-total' },
      el('td', { colspan: '5' }, 'Итого материалов'),
      el('td', { class: 'num' }, money(totalSum)),
      el('td', {}, '')));
    fold.append(t);
    box.append(fold);
  }

  // Состав спецификации позиций. Без него пересчёт выглядит как «сумма
  // изменилась или нет»: добавили материал в спецификацию элемента, а
  // проверить, что он попал в изделие, негде.
  const withSpec = o.items.filter((it) => (it.spec?.lines ?? []).length);
  if (withSpec.length) {
    const details = el('details', { class: 'order-spec-fold' });
    details.append(el('summary', {}, `Состав спецификации (${withSpec.length} поз.)`));
    for (const it of withSpec) {
      const block = el('div', { class: 'order-spec-item' });
      block.append(el('div', { class: 'order-spec-title' }, it.name));
      const t = el('table', { class: 'data spec' });
      t.append(el('tr', {},
        el('th', {}, 'Наименование'), el('th', {}, 'Артикул поставщика'),
        el('th', { class: 'num' }, 'Кол-во'),
        el('th', { class: 'num' }, 'Цена'), el('th', { class: 'num' }, 'Сумма')));
      // Строки спецификации посчитаны на одно изделие, а в позиции их может
      // быть несколько — показываем количество с учётом штук в позиции.
      const times = Math.max(1, Number(it.quantity) || 1);
      for (const l of it.spec.lines) {
        const isExtra = l.kind === 'element-extra';
        const qty = (Number(l.qty) || 0) * times;
        t.append(el('tr', { class: isExtra ? 'row-extra' : '' },
          el('td', { title: l.name }, String(l.name || '')),
          el('td', { class: 'muted', title: String(l.articleSupplier || '') },
            String(l.articleSupplier || '—')),
          el('td', { class: 'num' }, `${formatQty(qty)} ${l.unit || ''}`),
          el('td', { class: 'num' }, (Number(l.unitPriceRub) || (l.unitPrice ?? 0) / 100 || 0).toFixed(2)),
          el('td', { class: 'num' }, ((Number(l.unitPriceRub) || (l.unitPrice ?? 0) / 100 || 0) * qty).toFixed(2))));
      }
      block.append(t);
      details.append(block);
    }
    box.append(details);
  }
  // Печатные формы и выгрузка (блок 12)
  // КП по умолчанию идёт с эскизами изделий: по ним заказчик видит, что
  // именно заказывает. Компактный вариант без эскизов — отдельной ссылкой,
  // он нужен, когда важна длина документа (например, письмо на 40 позиций).
  box.append(el('div', { class: 'actions print-actions' },
    el('a', { class: 'primary', href: `/api/orders/${o.number}/pdf`, target: '_blank' }, 'КП с эскизами'),
    el('a', { class: 'ghost', href: `/api/orders/${o.number}/pdf?sketches=0`, target: '_blank' }, 'КП без эскизов'),
    el('a', { class: 'ghost', href: `/api/orders/${o.number}/spec.pdf`, target: '_blank' }, 'Спецификация'),
    el('a', { class: 'ghost', href: `/api/orders/${o.number}/glass.pdf`, target: '_blank' }, 'Стеклопакеты'),
    // Контурные чертежи рамы и створок с деталировкой элементов и материалов.
    el('a', { class: 'ghost', href: `/api/orders/${o.number}/frames.pdf`, target: '_blank' }, 'Чертежи рамы и створок'),
    // Тот же отчёт, но профили залиты цветом изделия (цвет «изнутри»).
    el('a', { class: 'ghost', href: `/api/orders/${o.number}/frames-color.pdf`, target: '_blank' }, 'Чертежи в цвете'),
    // Алюминиевые накладки: дерево — контуром, накладки — цветом «снаружи».
    el('a', { class: 'ghost', href: `/api/orders/${o.number}/onlays.pdf`, target: '_blank' }, 'Чертежи накладок'),
    el('a', { class: 'ghost', href: `/api/orders/${o.number}/export.csv` }, 'CSV для Excel'),
    // Заказ целиком в JSON: со схемами изделий, цветами и табличными частями.
    // CSV — плоская таблица для Excel, из неё заказ обратно не собрать; JSON
    // переносится в другую базу и открывается в конструкторе.
    el('a', { class: 'ghost', href: `/api/orders/${o.number}/export.json` }, 'Заказ в JSON')));
  $('#order-detail-card').hidden = false;
}

/**
 * Изменить количество изделия в позиции.
 *
 * Отдельный PATCH, а не PUT: количество не влияет на геометрию и цену за штуку,
 * поэтому пересчитывать изделие незачем — на «+1 шт» это стоило бы секунды.
 */
async function changeItemQuantity(order, item, quantity) {
  const q = Math.max(1, Math.round(Number(quantity) || 1));
  if (q === item.quantity) return;
  try {
    const data = await api(`/api/orders/${encodeURIComponent(order.number)}/items/${item.id}`, {
      method: 'PATCH', body: { quantity: q },
    });
    // Если это окно открыто в конструкторе — обновим и подпись в тулбаре
    if (state.builder.itemId === item.id) {
      state.builder.orderItemIndex = indexOfItem(data.order, item.id);
      updateOrderBadge();
    }
    renderOrderDetail(data.order);
    await loadOrders();
  } catch (e) {
    toast(e.message, true);
    renderOrderDetail(order); // вернуть прежнее значение в поле
  }
}

/**
 * Скопировать изделие: в этот же заказ или в другой.
 *
 * Спрашиваем заказ-получатель. Пустой ответ — копия остаётся в текущем заказе,
 * это самый частый случай («ещё одно такое же окно»).
 */
async function copyOrderItem(order, item) {
  const n = indexOfItem(order, item.id);
  // В закрытом заказе писать нельзя, поэтому копия по умолчанию уходит в
  // новый заказ: взять изделие в работу надо уметь, не разблокируя прежний.
  const locked = Boolean(order.readonly);
  const answer = window.prompt(
    `Куда скопировать окно ${n} (${item.width}×${item.height})?\n\n`
    + `Номер заказа-получателя, например OP-000002.\n`
    + (locked
      ? 'Оставьте пустым — будет создан новый заказ с этой копией.'
      : `Оставьте пустым — копия останется в заказе ${order.number}.`),
    '',
  );
  if (answer === null) return; // отмена
  const target = answer.trim();
  try {
    const data = await api(
      `/api/orders/${encodeURIComponent(order.number)}/items/${item.id}/copy`,
      { method: 'POST', body: target ? { targetOrder: target } : (locked ? { newOrder: true } : {}) },
    );
    await loadOrders();
    if (data.created) {
      renderOrderDetail(data.order);
      toast(`Создан заказ ${data.order.number} с копией окна ${n}`);
    } else if (data.order.number === order.number) {
      renderOrderDetail(data.order);
      toast(`Окно скопировано внутри заказа ${order.number} (позиций: ${data.order.items.length})`);
    } else {
      renderOrderDetail(data.order);
      toast(`Окно скопировано в заказ ${data.order.number} (позиций: ${data.order.items.length})`);
    }
  } catch (e) {
    toast(e.message, true);
  }
}

/** Убрать окно из заказа (с подтверждением: действие необратимо). */
async function removeOrderItem(order, item) {
  const n = indexOfItem(order, item.id);
  if (!window.confirm(`Убрать окно ${n} (${item.width}×${item.height}) из заказа ${order.number}?`)) return;
  try {
    const data = await api(`/api/orders/${encodeURIComponent(order.number)}/items/${item.id}`, { method: 'DELETE' });
    // Если правили именно это окно — контекст больше не действителен
    if (state.builder.itemId === item.id && state.builder.orderNumber === order.number) {
      state.builder.itemId = null;
      state.builder.orderItemIndex = null;
      state.builder.itemName = null;
      state.builder.readonly = false;
      updateOrderBadge();
    }
    renderOrderDetail(data.order);
    await loadOrders();
    toast(`Окно убрано. В заказе ${data.order.number}: ${data.order.items.length} поз.`);
  } catch (e) {
    toast(e.message, true);
  }
}

// ─── Навигация ──────────────────────────────────────────────────────

/** Редактор разделов заказа. Каждый раздел — отдельный список строк. */
function sectionsEditor(o) {
  // В статусе «только чтение» разделы не редактируются: форма заменяется
  // пояснением, иначе кнопка сохранения всё равно вернула бы 409 с сервера.
  if (o.readonly) {
    return el('details', { class: 'sections-editor' },
      el('summary', {}, 'Разделы заказа'),
      el('p', { class: 'muted' },
        `Заказ в статусе «${statusOf(o.status).label}» — редактирование разделов недоступно. `
        + 'Верните заказ в черновик.'));
  }

  const wrap = el('details', { class: 'sections-editor' }, el('summary', {}, 'Редактировать разделы'));
  const form = el('form', { class: 'sections-form' });

  const rowsEditor = (name, rows, fields) => {
    const holder = el('div', { class: 'rows', 'data-section': name });
    const addRow = (values = {}) => {
      const row = el('div', { class: 'row-edit' });
      for (const f of fields) {
        const inp = el('input', { type: f.type ?? 'text', placeholder: f.label, 'data-key': f.key, value: values[f.key] ?? '' });
        if (f.step) inp.setAttribute('step', f.step);
        row.append(inp);
      }
      row.append(el('button', { type: 'button', class: 'link', onclick: () => row.remove() }, 'удалить'));
      holder.append(row);
    };
    for (const r of rows) addRow(r);
    const add = el('button', { type: 'button', class: 'ghost', onclick: () => addRow() }, '+ строка');
    return el('div', { class: 'section-edit' }, el('h4', {}, name), holder, add);
  };

  const collect = (name, keys) => [...form.querySelectorAll(`[data-section="${name}"] .row-edit`)].map((r) => {
    const obj = {};
    for (const k of keys) {
      const v = r.querySelector(`[data-key="${k}"]`)?.value ?? '';
      if (v !== '') obj[k] = k === 'quantity' || k === 'power' ? Number(v) : v;
    }
    return obj;
  }).filter((x) => Object.keys(x).length);

  form.append(
    el('label', {}, 'Состояние доставки ',
      el('select', { name: 'deliveryState' },
        ...['Шаблон', 'Черновик', 'Согласован', 'В производстве', 'Готов', 'Отгружен']
          .map((s) => el('option', { value: s, ...(s === o.deliveryState ? { selected: '' } : {}) }, s)))),
    rowsEditor('planning', o.planning.map((p) => ({ date: p.date, power: p.power, itemRef: p.itemRef })),
      [{ key: 'date', label: 'YYYY-MM-DD', type: 'date' }, { key: 'power', label: 'мощность', type: 'number', step: '1' }, { key: 'itemRef', label: 'позиция' }]),
    rowsEditor('contacts', o.contacts, [{ key: 'kind', label: 'вид' }, { key: 'value', label: 'значение' }]),
    rowsEditor('extraFields', o.extraFields, [{ key: 'property', label: 'свойство' }, { key: 'value', label: 'значение' }]),
    rowsEditor('related', o.related, [{ key: 'number', label: 'номер заказа' }, { key: 'note', label: 'примечание' }]),
    rowsEditor('composition', o.composition, [{ key: 'item', label: 'позиция' }, { key: 'quantity', label: 'кол-во', type: 'number', step: 'any' }, { key: 'note', label: 'примечание' }]),
    el('div', { class: 'actions' }, el('button', { type: 'submit', class: 'primary' }, 'Сохранить разделы')),
  );

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const body = {
      deliveryState: form.querySelector('select[name="deliveryState"]').value,
      planning: collect('planning', ['date', 'power', 'itemRef']).map((p) => ({ ...p, power: p.power ?? 1 })),
      contacts: collect('contacts', ['kind', 'value']),
      extraFields: collect('extraFields', ['property', 'value']),
      related: collect('related', ['number', 'note']),
      composition: collect('composition', ['item', 'quantity', 'note']).map((c) => ({ ...c, quantity: c.quantity ?? 1 })),
    };
    try {
      await api(`/api/orders/${o.number}/sections`, { method: 'PUT', body });
      toast('Разделы сохранены');
      await showOrder(o.number);
    } catch (e) {
      toast(e.message, true);
    }
  });

  wrap.append(form);
  return wrap;
}

function switchTab(name) {
  state.tab = name;
  for (const t of document.querySelectorAll('.tab')) t.classList.toggle('active', t.dataset.tab === name);
  for (const p of document.querySelectorAll('.panel')) p.classList.toggle('active', p.id === `tab-${name}`);
  // Конструктор разворачиваем на всё окно: остальным вкладкам нужны поля и
  // ограничение ширины (таблицы заказов и материалов), эскизу — нет.
  document.querySelector('main')?.classList.toggle('builder-full', name === 'builder');
  if (name === 'orders') loadOrders().catch((e) => toast(e.message, true));
  if (name === 'audit') loadAudit().catch((e) => toast(e.message, true));
  if (name === 'users') loadUserList().catch((e) => toast(e.message, true));
  if (name === 'catalog') initMaterialsTab().catch((e) => toast(e.message, true));
}

const ACTION_LABELS = {
  'order.create': 'создан заказ',
  'order.sections': 'изменены разделы заказа',
  'catalog.import': 'импорт прайса',
  'user.create': 'создан пользователь',
  'auth.login': 'вход в систему',
  'auth.failed': 'неудачная попытка входа',
};

/** Журнал изменений (администратор). */
async function loadAudit() {
  const data = await api('/api/audit?limit=200');
  const box = $('#audit-list');
  if (!data.events.length) {
    box.replaceChildren(el('p', { class: 'muted' }, 'Событий пока нет.'));
    return;
  }
  const table = el('table', { class: 'data' });
  table.append(el('tr', {},
    el('th', {}, 'Время'), el('th', {}, 'Кто'), el('th', {}, 'Действие'),
    el('th', {}, 'Объект'), el('th', {}, 'Детали')));
  for (const e of data.events) {
    const details = e.details ? Object.entries(e.details)
      .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join('; ') : '';
    table.append(el('tr', {},
      el('td', {}, new Date(e.at).toLocaleString('ru-RU')),
      el('td', {}, e.actor),
      el('td', {}, ACTION_LABELS[e.action] ?? e.action),
      el('td', {}, e.entityId ? `${e.entity ?? ''} ${e.entityId}`.trim() : (e.entity ?? '—')),
      el('td', { class: 'note' }, details || '—'),
    ));
  }
  box.replaceChildren(table);
}

// ─── База номенклатуры материалов ────────────────────────────────────

/** Справочная обвязка: группы характеристик, группы материалов, единицы. */
const matMeta = {
  attrGroups: [],
  matGroups: [],
  units: [],
  loaded: false,
};

/** Загрузить группы и единицы (один раз). */
async function loadMatMeta() {
  if (matMeta.loaded) return;
  const data = await api('/api/materials/meta');
  matMeta.attrGroups = data.attrGroups ?? [];
  matMeta.matGroups = data.matGroups ?? [];
  matMeta.units = data.units ?? [];
  matMeta.loaded = true;
}

/** Подписи типов значения характеристики. */
const VALUE_TYPES = [
  ['number', 'Число'],
  ['text', 'Текст'],
  ['bool', 'Да / нет'],
  ['enum', 'Выбор из списка'],
];

/** Показать/скрыть панели вкладки «Материалы». */
function switchMatTab(name) {
  for (const b of document.querySelectorAll('.mat-tab')) {
    b.classList.toggle('active', b.dataset.matTab === name);
  }
  for (const p of document.querySelectorAll('.mat-pane')) {
    p.classList.toggle('active', p.dataset.matPane === name);
  }
  if (name === 'systems') loadSystemList().catch((e) => toast(e.message, true));
  else if (name === 'attrs') loadAttrList().catch((e) => toast(e.message, true));
  else if (name === 'furn') loadFurnNodes().catch((e) => toast(e.message, true));
  else if (name === 'colors') loadColorList().catch((e) => toast(e.message, true));
  else loadItemList().catch((e) => toast(e.message, true));
}

// ══════════════════════════════════════════════════════════════════════
//  ХАРАКТЕРИСТИКИ
// ══════════════════════════════════════════════════════════════════════

let attrCache = [];
let attrEditingId = null;

/** Загрузить и отрисовать список характеристик. */
async function loadAttrList() {
  await loadMatMeta();
  const query = ($('#attr-search')?.value ?? '').trim();
  const data = await api('/api/materials/attrs' + (query ? '?query=' + encodeURIComponent(query) : ''));
  attrCache = data.attrs ?? [];
  renderAttrList();
}

/** Отрисовать таблицу характеристик. */
function renderAttrList() {
  const box = $('#attr-list');
  if (!box) return;
  if (!attrCache.length) {
    box.replaceChildren(el('p', { class: 'muted' },
      'Характеристик пока нет. Нажмите «+ Новая характеристика» — например «Ширина», «Плотность», «Цена».'));
    return;
  }

  const table = el('table', { class: 'data mat-table' });
  table.append(el('tr', {},
    el('th', {}, 'Название'),
    el('th', {}, 'Код'),
    el('th', {}, 'Тип'),
    el('th', {}, 'Единица'),
    el('th', {}, 'Группа'),
    el('th', {}, 'Исп.'),
    el('th', {}, ''),
  ));

  for (const a of attrCache) {
    const actions = el('td', { class: 'mat-actions' });
    actions.append(
      el('button', { class: 'ghost', title: 'Изменить', onclick: () => openAttrForm(a) }, '✎'),
      el('button', { class: 'ghost danger', title: 'Удалить', onclick: () => removeAttr(a) }, '✕'),
    );
    const aliases = a.aliases?.length
      ? el('div', { class: 'mat-aliases muted' }, 'синонимы: ' + a.aliases.join(', '))
      : null;
    const nameCell = el('td', {}, el('strong', {}, a.name));
    if (aliases) nameCell.append(aliases);

    table.append(el('tr', {},
      nameCell,
      el('td', { class: 'muted' }, a.code),
      el('td', {}, (VALUE_TYPES.find(([v]) => v === a.value_type) ?? [, a.value_type])[1]),
      el('td', {}, a.unit_name || '—'),
      el('td', {}, a.group_name || '—'),
      el('td', { class: 'num' }, String(a.used_count ?? 0)),
      actions,
    ));
  }
  box.replaceChildren(table);
}

/**
 * Форма характеристики.
 *
 * Главное в ней — проверка на дубль ДО сохранения: как только пользователь
 * ввёл название, форма спрашивает сервер, нет ли такой характеристики или
 * похожей. Если есть — предлагает взять существующую вместо создания новой.
 *
 * @param {object|null} attr — существующая характеристика или null (новая)
 */
async function openAttrForm(attr = null) {
  await loadMatMeta();
  const wrap = $('#attr-form-wrap');
  if (!wrap) return;
  attrEditingId = attr?.id ?? null;

  const nameInput = el('input', {
    type: 'text', name: 'name', value: attr?.name ?? '', required: 'required',
    placeholder: 'Например: Ширина, Плотность, Цена',
    autocomplete: 'off',
  });
  const groupSel = el('select', { name: 'group_id' },
    el('option', { value: '' }, '— без группы —'),
    ...matMeta.attrGroups.map((g) => el('option', { value: g.id, ...(attr?.group_id === g.id ? { selected: 'selected' } : {}) }, g.name)),
  );
  const typeSel = el('select', { name: 'value_type' },
    ...VALUE_TYPES.map(([v, label]) => el('option', { value: v, ...((attr?.value_type ?? 'number') === v ? { selected: 'selected' } : {}) }, label)),
  );
  const unitSel = el('select', { name: 'unit' },
    el('option', { value: '' }, '— без единицы —'),
    ...matMeta.units.map((u) => el('option', { value: u.code, ...(attr?.unit === u.code ? { selected: 'selected' } : {}) }, u.name + ' — ' + (u.name_full ?? ''))),
  );
  const precisionInput = el('input', { type: 'number', name: 'precision', min: '0', max: '6', step: '1', value: String(attr?.precision ?? 1) });
  const minInput = el('input', { type: 'number', name: 'min_value', step: 'any', value: attr?.min_value ?? '' });
  const maxInput = el('input', { type: 'number', name: 'max_value', step: 'any', value: attr?.max_value ?? '' });
  const optionsInput = el('textarea', { name: 'options', rows: '3', placeholder: 'Каждый вариант с новой строки' }, attr?.options ?? '');
  const noteInput = el('input', { type: 'text', name: 'note', value: attr?.note ?? '' });
  const requiredChk = el('input', { type: 'checkbox', name: 'is_required', ...(attr?.is_required ? { checked: 'checked' } : {}) });
  const keyChk = el('input', { type: 'checkbox', name: 'is_key', ...(attr?.is_key ? { checked: 'checked' } : {}) });

  // Поля, зависящие от типа значения
  const numBox = el('div', { class: 'mat-row' },
    el('label', {}, 'Мин. значение', minInput),
    el('label', {}, 'Макс. значение', maxInput),
    el('label', {}, 'Знаков после запятой', precisionInput),
  );
  const enumBox = el('label', {}, 'Варианты выбора', optionsInput);
  enumBox.hidden = true;
  const syncType = () => {
    const t = typeSel.value;
    numBox.hidden = t !== 'number';
    enumBox.hidden = t !== 'enum';
    unitSel.disabled = t === 'bool';
  };
  typeSel.addEventListener('change', syncType);

  // ─── Подсказка о дубле ───
  const hint = el('div', { class: 'mat-dup-hint' });
  hint.hidden = true;
  let checkTimer = null;

  const showDup = (data) => {
    if (data.exact) {
      hint.hidden = false;
      hint.className = 'mat-dup-hint exact';
      hint.replaceChildren(
        el('div', {}, 'Такая характеристика уже есть: ',
          el('strong', {}, data.exact.name),
          data.exact.unit_name ? ' (' + data.exact.unit_name + ')' : ''),
        el('div', { class: 'muted' }, 'Возможно, дубль не нужен — используйте существующую.'),
        el('button', {
          class: 'ghost', type: 'button',
          onclick: () => { openAttrForm(data.exact); toast('Открыта существующая характеристика «' + data.exact.name + '»'); },
        }, 'Использовать «' + data.exact.name + '»'),
      );
      return;
    }
    if (data.similar?.length) {
      hint.hidden = false;
      hint.className = 'mat-dup-hint similar';
      const list = el('div', { class: 'mat-similar-list' });
      for (const s of data.similar) {
        list.append(el('button', {
          class: 'ghost', type: 'button', title: 'Похоже на ' + Math.round(s.similarity * 100) + '%',
          onclick: () => { openAttrForm(s); toast('Открыта характеристика «' + s.name + '»'); },
        }, s.name));
      }
      hint.replaceChildren(
        el('div', {}, 'Похожие характеристики уже есть — возможно, это одно и то же:'),
        list,
      );
      return;
    }
    hint.hidden = true;
  };

  const checkName = async () => {
    const v = nameInput.value.trim();
    if (!v) { hint.hidden = true; return; }
    try {
      const data = await api('/api/materials/attrs/check?name=' + encodeURIComponent(v));
      // Название могло измениться, пока ждали ответ
      if (nameInput.value.trim() !== v) return;
      // При редактировании сама запись не считается дублем
      if (data.exact && data.exact.id === attrEditingId) { hint.hidden = true; return; }
      showDup(data);
    } catch { hint.hidden = true; }
  };
  nameInput.addEventListener('input', () => {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(checkName, 300);
  });

  const form = el('form', { class: 'mat-form' },
    el('h3', {}, attr ? 'Характеристика «' + attr.name + '»' : 'Новая характеристика'),
    el('label', {}, 'Название', nameInput),
    hint,
    el('div', { class: 'mat-row' },
      el('label', {}, 'Группа', groupSel),
      el('label', {}, 'Тип значения', typeSel),
    ),
    el('div', { class: 'mat-row' },
      el('label', {}, 'Единица измерения', unitSel),
      el('label', {}, 'Примечание', noteInput),
    ),
    numBox,
    enumBox,
    el('div', { class: 'mat-checks' },
      el('label', { class: 'mat-check' }, requiredChk, 'Обязательная для материала'),
      el('label', { class: 'mat-check' }, keyChk, 'Показывать в карточке первой'),
    ),
    el('div', { class: 'mat-form-actions' },
      el('button', { class: 'primary', type: 'submit' }, attr ? 'Сохранить' : 'Создать'),
      el('button', { class: 'ghost', type: 'button', onclick: closeAttrForm }, 'Отмена'),
    ),
  );

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const body = {
      name: nameInput.value.trim(),
      group_id: groupSel.value || null,
      value_type: typeSel.value,
      unit: unitSel.value || null,
      precision: Number(precisionInput.value),
      min_value: minInput.value === '' ? null : Number(minInput.value),
      max_value: maxInput.value === '' ? null : Number(maxInput.value),
      options: optionsInput.value.trim() || null,
      note: noteInput.value.trim() || null,
      is_required: requiredChk.checked ? 1 : 0,
      is_key: keyChk.checked ? 1 : 0,
    };
    try {
      if (attrEditingId) {
        await api('/api/materials/attrs/' + attrEditingId, { method: 'PUT', body });
        toast('Характеристика сохранена');
      } else {
        const r = await api('/api/materials/attrs', { method: 'POST', body });
        toast(r.existed
          ? 'Такая характеристика уже есть — открыта существующая «' + r.attr.name + '»'
          : 'Характеристика «' + r.attr.name + '» создана');
      }
      closeAttrForm();
      await loadAttrList();
    } catch (e) {
      toast(e.message, true);
    }
  });

  syncType();
  wrap.hidden = false;
  wrap.replaceChildren(form);
  nameInput.focus();
  if (attr) checkName();
}

function closeAttrForm() {
  const wrap = $('#attr-form-wrap');
  if (wrap) { wrap.hidden = true; wrap.replaceChildren(); }
  attrEditingId = null;
}

async function removeAttr(a) {
  if (!confirm('Удалить характеристику «' + a.name + '»?')) return;
  try {
    await api('/api/materials/attrs/' + a.id, { method: 'DELETE' });
    toast('Характеристика удалена');
    await loadAttrList();
  } catch (e) {
    toast(e.message, true);
  }
}

// ══════════════════════════════════════════════════════════════════════
//  СИСТЕМЫ
// ══════════════════════════════════════════════════════════════════════

/**
 * Список систем для вкладки и переключателя в конструкторе.
 *
 * Система — единица производства: ОДА 13/30, ПВХ 70 мм. Она объединяет
 * настройки конструктива, материалы, цвета и фурнитуру, поэтому её список
 * нужен сразу в двух местах: на вкладке «Системы» и в панели конструктора.
 */
let systemCache = [];

async function loadSystemList() {
  const data = await api('/api/systems');
  systemCache = data.systems ?? [];
  state.systemsList = systemCache;
  state.defaultSystemId = data.defaultId ?? systemCache[0]?.id ?? null;
  // Система ещё не выбрана — берём систему по умолчанию, иначе переключатель
  // показывал бы первое значение списка, а расчёт шёл бы по другому.
  if (!state.builder.systemRef) {
    const def = systemCache.find((s) => s.id === state.defaultSystemId) ?? systemCache[0];
    if (def) {
      state.builder.systemRef = def.id;
      state.builder.systemName = def.name;
    }
  }
  renderSystemList();
  fillSystemSelects();
}

/** Заполнить все выпадающие списки систем (конструктор и фильтр материалов). */
function fillSystemSelects() {
  const builderSel = $('#tb-system-select');
  if (builderSel) {
    const current = state.builder.systemRef || state.defaultSystemId || '';
    builderSel.replaceChildren(...systemCache.map((s) => el('option', { value: s.id }, s.name)));
    if (current) builderSel.value = current;
    // Если сохранённой системы в списке нет (удалили), падаем на первую —
    // иначе выбор выглядит пустым, а расчёт идёт по умолчанию.
    if (!builderSel.value && systemCache.length) builderSel.value = systemCache[0].id;
  }
  const matSel = $('#item-system-filter');
  if (matSel && matSel.options.length <= 1) {
    for (const s of systemCache) matSel.append(el('option', { value: s.id }, s.name));
  }
}

/** Отрисовать таблицу систем. */
function renderSystemList() {
  const box = $('#system-list');
  if (!box) return;
  if (!systemCache.length) {
    box.replaceChildren(el('p', { class: 'muted' }, 'Систем пока нет.'));
    return;
  }
  const table = el('table', { class: 'data mat-table' });
  table.append(el('tr', {},
    el('th', {}, 'Название'),
    el('th', {}, 'Артикул'),
    el('th', {}, 'Материалов'),
    el('th', {}, 'Фурнитуры'),
    el('th', {}, 'Настроек'),
    el('th', {}, 'Примечание'),
    el('th', {}, ''),
  ));
  for (const s of systemCache) {
    const isDefault = s.id === state.defaultSystemId;
    const actions = el('td', { class: 'mat-actions' },
      el('button', { class: 'ghost', title: 'Изменить систему', onclick: () => openSystemForm(s) }, '✎'),
      el('button', {
        class: 'ghost danger',
        title: 'Удалить систему',
        onclick: () => removeSystem(s),
      }, '✕'),
    );
    table.append(el('tr', {},
      el('td', {},
        el('strong', {}, s.name),
        isDefault ? el('span', { class: 'system-badge', title: 'Система по умолчанию: по ней считаются запросы без явного выбора' }, ' по умолчанию') : null),
      el('td', { class: 'muted' }, s.code || '—'),
      el('td', { class: 'num' }, String(s.itemsCount ?? 0)),
      el('td', { class: 'num' }, String(s.furnitureCount ?? 0)),
      el('td', { class: 'num' }, String(s.settingsCount ?? 0)),
      el('td', { class: 'muted' }, s.note || '—'),
      actions,
    ));
  }
  box.replaceChildren(table);
}

/**
 * Форма создания и правки системы.
 *
 * При создании предлагается скопировать настройки конструктива из
 * существующей системы: новая система обычно начинается с той же технологии,
 * и заводить 37 размеров вручную с нуля незачем. Материалы и фурнитуру не
 * копируем — у новой системы они свои.
 */
function openSystemForm(system = null) {
  const wrap = $('#system-form-wrap');
  if (!wrap) return;
  const isNew = !system;

  const nameInput = el('input', { type: 'text', name: 'name', value: system?.name ?? '', required: 'required' });
  const sysCodeInput = el('input', { type: 'text', name: 'code', value: system?.code ?? '', placeholder: 'необязательно' });
  const noteInput = el('input', { type: 'text', name: 'note', value: system?.note ?? '' });
  const sortingInput = el('input', { type: 'number', name: 'sorting', value: String(system?.sorting ?? 100), step: '10' });
  const minW = el('input', { type: 'number', name: 'minWidth', value: String(system?.minWidth ?? 0), step: '10' });
  const minH = el('input', { type: 'number', name: 'minHeight', value: String(system?.minHeight ?? 0), step: '10' });
  const maxW = el('input', { type: 'number', name: 'maxSashWeight', value: String(system?.maxSashWeight ?? 0), step: '5' });

  // Образец для копирования настроек — только при создании.
  let copySel = null;
  let copyCatalogInput = null;
  if (isNew && systemCache.length) {
    copySel = el('select', { name: 'copyFrom' },
      el('option', { value: '' }, '— не копировать (дефолты движка) —'),
      ...systemCache.map((s) => el('option', { value: s.id, ...(s.id === state.defaultSystemId ? { selected: 'selected' } : {}) }, s.name)),
    );
    // Материалы и фурнитуру тоже копируем по умолчанию: новая система обычно
    // начинается с той же технологии, и привязывать 800 материалов вручную
    // незачем. Связи идут на те же записи — справочник не дублируется.
    copyCatalogInput = el('input', { type: 'checkbox', checked: 'checked' });
  }

  const form = el('form', { class: 'mat-form' },
    el('h3', {}, isNew ? 'Новая система' : `Система «${system.name}»`),
    el('div', { class: 'mat-form-grid' },
      el('label', {}, 'Название *', nameInput),
      el('label', {}, 'Артикул', sysCodeInput),
      el('label', {}, 'Порядок в списке', sortingInput),
      el('label', {}, 'Мин. ширина, мм', minW),
      el('label', {}, 'Мин. высота, мм', minH),
      el('label', {}, 'Макс. вес створки, кг', maxW),
      el('label', { class: 'mat-form-wide' }, 'Примечание', noteInput),
      copySel ? el('label', { class: 'mat-form-wide' }, 'Скопировать настройки конструктива из', copySel) : null,
      copyCatalogInput ? el('label', { class: 'mat-check mat-form-wide' }, copyCatalogInput,
        ' Скопировать материалы и фурнитуру образца') : null,
    ),
    isNew ? el('p', { class: 'muted' },
      'Без образца система начнётся с пустого каталога и дефолтных размеров движка. '
      + 'Материалы и фурнитура копируются связями: сами записи остаются одни на базу, '
      + 'поэтому правка цены видна во всех системах, где материал применяется.') : null,
    el('div', { class: 'actions' },
      el('button', { class: 'primary', type: 'submit' }, isNew ? 'Создать' : 'Сохранить'),
      el('button', { class: 'ghost', type: 'button', onclick: () => { wrap.hidden = true; wrap.replaceChildren(); } }, 'Отмена'),
    ),
  );

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const body = {
      name: nameInput.value.trim(),
      code: sysCodeInput.value.trim(),
      note: noteInput.value.trim(),
      sorting: Number(sortingInput.value) || 100,
      minWidth: Number(minW.value) || 0,
      minHeight: Number(minH.value) || 0,
      maxSashWeight: Number(maxW.value) || 0,
    };
    try {
      if (isNew) {
        if (copySel && copySel.value) {
          body.copyFrom = copySel.value;
          body.copyCatalog = Boolean(copyCatalogInput?.checked);
        }
        const res = await api('/api/systems', { method: 'POST', body });
        toast(`Система «${res.system.name}» создана`);
      } else {
        await api(`/api/systems/${encodeURIComponent(system.id)}`, { method: 'PUT', body });
        toast(`Система «${body.name}» сохранена`);
      }
      wrap.hidden = true;
      wrap.replaceChildren();
      await loadSystemList();
    } catch (e) {
      toast(e.message, true);
    }
  });

  wrap.replaceChildren(form);
  wrap.hidden = false;
  nameInput.focus();
}

/**
 * Удалить систему.
 *
 * Справочники (материалы, фурнитура, цвета) остаются в базе — удаляется только
 * принадлежность им системы. Систему, по которой посчитаны изделия, удалить
 * нельзя: заказы перестали бы открываться.
 */
async function removeSystem(system) {
  const ok = window.confirm(
    `Удалить систему «${system.name}»?\n\n`
    + 'Материалы, фурнитура и цвета останутся в базе — удалится только '
    + 'принадлежность им этой системы. Настройки конструктива системы будут удалены.\n\n'
    + 'Если по системе уже посчитаны изделия, удалить её нельзя.',
  );
  if (!ok) return;
  try {
    await api(`/api/systems/${encodeURIComponent(system.id)}`, { method: 'DELETE' });
    toast(`Система «${system.name}» удалена`);
    await loadSystemList();
  } catch (e) {
    toast(e.message, true);
  }
}

/**
 * Применить систему к конструктору: настройки, каталог, палитра, фурнитура.
 *
 * Отдельно от переключателя, потому что нужно ещё при открытии позиции
 * заказа: у неё может быть другая система, чем та, что сейчас в панели.
 * Без этого конструктив в панели оставался бы от прежней системы, и
 * «Сохранить» записал бы его размеры в чужую систему.
 *
 * @param {string} systemId
 * @param {{force?: boolean}} [opts] force — применить, даже если система та же
 */
async function applyBuilderSystem(systemId, opts = {}) {
  if (!systemId) return;
  if (!opts.force && state.builder.systemRef === systemId && state.builder.systemApplied === systemId) return;
  const sys = systemCache.find((s) => s.id === systemId);
  state.builder.systemRef = systemId;
  state.builder.systemName = sys?.name ?? '';
  // Селектор в панели — на выбранную систему: он и есть индикатор того,
  // в какой системе сейчас считаем.
  const sel = $('#tb-system-select');
  if (sel && sel.value !== systemId) {
    // Опции могли не содержать систему (список ещё не загружен) — добавим.
    if (![...sel.options].some((o) => o.value === systemId)) {
      sel.append(el('option', { value: systemId }, sys?.name ?? systemId));
    }
    sel.value = systemId;
  }
  await loadConstructive(systemId);
  await loadBuilderData(systemId);
  // Цвета и палитры — свои у каждой системы.
  await loadCatalogForSystem(systemId);
  state.builder.systemApplied = systemId;
  updateCanvasCaption();
}

/**
 * Переключить систему в конструкторе.
 *
 * Вместе с системой меняется всё: настройки конструктива (ширины профилей,
 * зазоры, правила углов), каталог материалов, палитра цветов и пресеты
 * фурнитуры. Окно после переключения пересчитывается — иначе спецификация
 * осталась бы от прежней системы.
 */
async function switchBuilderSystem(systemId) {
  if (!systemId) return;
  const sys = systemCache.find((s) => s.id === systemId);
  // Несохранённые правки конструктива относились к прежней системе. Молча
  // потерять их нельзя: пользователь мог настроить размеры и забыть нажать
  // «Сохранить».
  if (constructiveDirty && state.builder.systemApplied
      && state.builder.systemApplied !== systemId) {
    const ok = window.confirm(
      `В конструктиве есть несохранённые изменения (система «${state.builder.systemName || '—'}»).\n\n`
      + `Переключиться на «${sys?.name ?? systemId}» и потерять их?`,
    );
    if (!ok) {
      // Возвращаем селектор на прежнюю систему, иначе он показывал бы новую,
      // а расчёт шёл бы по старой.
      const sel = $('#tb-system-select');
      if (sel && state.builder.systemApplied) sel.value = state.builder.systemApplied;
      return;
    }
    constructiveDirty = false;
  }
  try {
    await applyBuilderSystem(systemId, { force: true });
    recalcCells();
    renderCanvas();
    renderSpecTable();
    updateCanvasCaption();
    // Система без материалов посчитается в ноль строк: это не ошибка расчёта,
    // а незаполненный каталог. Говорим об этом прямо, иначе пользователь
    // решит, что сломался конструктор.
    const empty = [];
    if (!sys?.itemsCount) empty.push('материалы');
    if (!sys?.furnitureCount) empty.push('фурнитуру');
    if (empty.length) {
      toast(`Система «${sys?.name ?? systemId}»: не привязаны ${empty.join(' и ')} — `
        + 'спецификация будет пустой. Привяжите их в карточках материалов и в разделе «Фурнитура».', true);
    } else {
      toast(`Система: ${sys?.name ?? systemId}`);
    }
  } catch (e) {
    toast(e.message, true);
  }
}

// ══════════════════════════════════════════════════════════════════════
//  ПОЛЬЗОВАТЕЛИ
// ══════════════════════════════════════════════════════════════════════

/**
 * Названия ролей для интерфейса.
 *
 * Роли в базе — латиницей (admin/manager/viewer), это машинные значения.
 * Человеку показываем русские слова: «администратор», а не «admin».
 */
const ROLE_LABELS = {
  admin: 'администратор',
  manager: 'менеджер',
  viewer: 'наблюдатель',
};

let userCache = [];

async function loadUserList() {
  const data = await api('/api/users');
  userCache = data.users ?? [];
  renderUserList();
}

function renderUserList() {
  const box = $('#user-list');
  if (!box) return;
  if (!userCache.length) {
    box.replaceChildren(el('p', { class: 'muted' }, 'Пользователей нет.'));
    return;
  }
  const table = el('table', { class: 'data mat-table' });
  table.append(el('tr', {},
    el('th', {}, 'Логин'),
    el('th', {}, 'Имя'),
    el('th', {}, 'Роль'),
    el('th', {}, 'Состояние'),
    el('th', {}, 'Создан'),
    el('th', {}, ''),
  ));
  for (const u of userCache) {
    // Свою учётную запись не даём деактивировать или разжаловать кнопкой:
    // администратор иначе закрыл бы себе доступ в этот же раздел. Сервер
    // тоже это запрещает, но кнопку лучше не показывать вовсе.
    const self = u.id === state.user?.id;
    const actions = el('td', { class: 'mat-actions' },
      el('button', { class: 'ghost', title: 'Изменить пользователя', onclick: () => openUserForm(u) }, '✎'),
      el('button', {
        class: 'ghost' + (u.active ? ' danger' : ''),
        title: u.active ? 'Запретить вход' : 'Разрешить вход',
        disabled: self ? 'disabled' : null,
        onclick: () => toggleUserActive(u),
      }, u.active ? '⊘' : '✓'),
    );
    table.append(el('tr', {},
      el('td', {}, el('strong', {}, u.login), self ? el('span', { class: 'system-badge' }, ' это вы') : null),
      el('td', {}, u.name || '—'),
      el('td', {}, ROLE_LABELS[u.role] ?? u.role),
      el('td', {}, u.active
        ? el('span', { class: 'user-state-ok' }, 'вход разрешён')
        : el('span', { class: 'user-state-off' }, 'вход запрещён')),
      el('td', { class: 'muted' }, u.createdAt ? new Date(u.createdAt).toLocaleDateString('ru-RU') : '—'),
      actions,
    ));
  }
  box.replaceChildren(table);
}

/**
 * Форма создания и правки пользователя.
 *
 * Пароль при создании обязателен, при правке — нет: смена роли не должна
 * требовать придумывать новый пароль. Пустое поле при правке означает
 * «оставить прежний».
 */
function openUserForm(user = null) {
  const wrap = $('#user-form-wrap');
  if (!wrap) return;
  const isNew = !user;

  const loginInput = el('input', {
    type: 'text', name: 'login', value: user?.login ?? '',
    required: 'required', autocomplete: 'off',
    ...(isNew ? {} : { disabled: 'disabled' }),
  });
  const nameInput = el('input', { type: 'text', name: 'name', value: user?.name ?? '' });
  const roleSel = el('select', { name: 'role' },
    ...Object.entries(ROLE_LABELS).map(([code, label]) =>
      el('option', { value: code, ...((user?.role ?? 'manager') === code ? { selected: 'selected' } : {}) }, label)),
  );
  const pwdInput = el('input', {
    type: 'password', name: 'password', autocomplete: 'new-password',
    minlength: '8', ...(isNew ? { required: 'required' } : {}),
    placeholder: isNew ? 'не короче 8 символов' : 'оставьте пустым, чтобы не менять',
  });
  const activeInput = el('input', { type: 'checkbox', ...((user?.active ?? true) ? { checked: 'checked' } : {}) });

  const form = el('form', { class: 'mat-form' },
    el('h3', {}, isNew ? 'Новый пользователь' : `Пользователь «${user.login}»`),
    el('div', { class: 'mat-form-grid' },
      el('label', {}, 'Логин *', loginInput),
      el('label', {}, 'Имя', nameInput),
      el('label', {}, 'Роль', roleSel),
      el('label', {}, isNew ? 'Пароль *' : 'Новый пароль', pwdInput),
      el('label', { class: 'mat-check mat-form-wide' }, activeInput, ' Вход разрешён'),
    ),
    !isNew ? el('p', { class: 'muted' },
      'Логин менять нельзя: по нему пользователь входит, и он записан автором '
      + 'в уже созданных заказах.') : null,
    el('div', { class: 'actions' },
      el('button', { class: 'primary', type: 'submit' }, isNew ? 'Создать' : 'Сохранить'),
      el('button', { class: 'ghost', type: 'button', onclick: () => { wrap.hidden = true; wrap.replaceChildren(); } }, 'Отмена'),
    ),
  );

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const body = {
      name: nameInput.value.trim(),
      role: roleSel.value,
      active: activeInput.checked,
    };
    if (pwdInput.value) body.password = pwdInput.value;
    try {
      if (isNew) {
        await api('/api/users', {
          method: 'POST',
          body: { ...body, login: loginInput.value.trim() },
        });
        toast(`Пользователь «${loginInput.value.trim()}» создан`);
      } else {
        await api(`/api/users/${user.id}`, { method: 'PUT', body });
        toast(`Пользователь «${user.login}» сохранён`);
      }
      wrap.hidden = true;
      wrap.replaceChildren();
      await loadUserList();
    } catch (e) {
      toast(e.message, true);
    }
  });

  wrap.replaceChildren(form);
  wrap.hidden = false;
  (isNew ? loginInput : nameInput).focus();
}

/** Запретить или разрешить вход пользователю. */
async function toggleUserActive(user) {
  const next = !user.active;
  if (!next && !window.confirm(`Запретить вход пользователю «${user.login}»?\n\n`
    + 'Его открытые сессии закроются, заказы останутся.')) return;
  try {
    await api(`/api/users/${user.id}`, { method: 'PUT', body: { active: next } });
    toast(next ? `Вход для «${user.login}» разрешён` : `Вход для «${user.login}» запрещён`);
    await loadUserList();
  } catch (e) {
    toast(e.message, true);
  }
}

// ══════════════════════════════════════════════════════════════════════
//  МАТЕРИАЛЫ
// ══════════════════════════════════════════════════════════════════════

let itemCache = [];
let itemEditingId = null;

/** Загрузить и отрисовать материалы. */
async function loadItemList() {
  await loadMatMeta();
  const q = ($('#item-search')?.value ?? '').trim();
  const g = $('#item-group-filter')?.value ?? '';
  const sys = $('#item-system-filter')?.value ?? '';
  const qs = new URLSearchParams();
  if (q) qs.set('query', q);
  if (g) qs.set('group', g);
  if (sys) qs.set('system', sys);
  const data = await api('/api/materials/items' + (qs.toString() ? '?' + qs : ''));
  itemCache = data.items ?? [];
  renderItemList();
}

/**
 * Артикул поставщика из значений характеристик материала.
 *
 * Это отдельная величина от кода: код — идентификатор номенклатуры, артикул —
 * то, по чему позицию закупают у поставщика. Хранится характеристикой
 * `artikul_postavshchika`. Список материалов отдаёт её и отдельным полем, и в
 * значениях — берём то, что есть, чтобы функция годилась для любой карточки.
 * У цветов, служебных позиций и части заполнений артикула нет: тогда пустая
 * строка, а прочерк в таблице ставит вызывающий.
 */
function supplierArticleOf(item) {
  const flat = String(item?.artikul_postavshchika ?? '').trim();
  if (flat) return flat;
  const v = (item?.values ?? []).find((x) => x.attr_code === 'artikul_postavshchika');
  return String(v?.value_text ?? '').trim();
}

/**
 * Ячейка «Системы» в списке материалов.
 *
 * Универсальный материал (армировка, подкладки, крепёж) привязан ко всем
 * системам сразу — их 26, и полный перечень занимал пол-экрана, растягивая
 * строку на сотни пикселей. Показываем первые три и счётчик остальных;
 * полный список виден в карточке галочками.
 */
function systemsCell(systems) {
  if (!systems.length) return el('span', { class: 'muted' }, 'общий');
  const shown = systems.slice(0, 3).map((x) => x.name);
  const rest = systems.length - shown.length;
  const title = systems.map((x) => x.name).join(', ');
  return el('span', { class: 'mat-systems-list', title },
    shown.join(', '),
    rest > 0 ? el('span', { class: 'mat-systems-more' }, ` ещё ${rest}`) : null,
  );
}

function renderItemList() {
  const box = $('#item-list');
  if (!box) return;
  if (!itemCache.length) {
    box.replaceChildren(el('p', { class: 'muted' },
      'Материалов пока нет. Сначала заведите характеристики, затем нажмите «+ Новый материал».'));
    return;
  }
  const table = el('table', { class: 'data mat-table' });
  table.append(el('tr', {},
    // Фото — первой колонкой: по нему материал и находят. Названия профилей
    // отличаются парой цифр, а деталь узнают глазами.
    el('th', { class: 'col-photo' }, 'Фото'),
    el('th', {}, 'Наименование'),
    el('th', {}, 'Код'),
    el('th', {}, 'Артикул поставщика'),
    el('th', {}, 'Группа'),
    el('th', {}, 'Системы'),
    el('th', {}, 'Ед.'),
    el('th', {}, 'Цена'),
    el('th', {}, 'Характеристики'),
    el('th', {}, ''),
  ));
  for (const it of itemCache) {
    // Артикул поставщика вынесен в свою колонку — второй раз в общем списке
    // характеристик он не нужен, иначе значение повторяется в двух столбцах.
    //
    // Длинные значения обрезаем. В прайсе поставщика «Описание» — это абзац
    // на 500 знаков; показанный целиком, он растягивал строку на 150 px, и в
    // списке помещалось шесть материалов вместо двадцати. Полный текст
    // виден в подсказке и в карточке.
    const SHORT = 60;
    const vals = (it.values ?? [])
      .filter((v) => v.attr_code !== 'artikul_postavshchika')
      .map((v) => {
        const raw = String(v.value_num ?? v.value_text ?? (v.value_bool ? 'да' : 'нет'));
        const short = raw.length > SHORT ? raw.slice(0, SHORT).trimEnd() + '…' : raw;
        return {
          text: v.attr_name + ': ' + short + (v.unit_name ? ' ' + v.unit_name : ''),
          full: v.attr_name + ': ' + raw + (v.unit_name ? ' ' + v.unit_name : ''),
        };
      });
    const valsCell = vals.length
      ? el('td', { class: 'mat-vals', title: vals.map((x) => x.full).join('; ') },
        vals.map((x) => x.text).join('; '))
      : el('td', { class: 'mat-vals' }, el('span', { class: 'muted' }, 'не заполнены'));
    const supplierArticle = supplierArticleOf(it);
    const actions = el('td', { class: 'mat-actions' },
      el('button', { class: 'ghost', title: 'Изменить', onclick: () => openItemForm(it) }, '✎'),
      el('button', { class: 'ghost danger', title: 'Удалить', onclick: () => removeItem(it) }, '✕'),
    );
    const photo = it.primaryPhoto;
    const photoCell = el('td', { class: 'col-photo' },
      photo
        ? el('img', {
          class: 'mat-thumb', src: photo.url, alt: it.name, loading: 'lazy',
          // Размеры нужны окну увеличения: по ним считаются пропорции, и
          // увеличенное фото не растягивается. Заодно браузер резервирует
          // место под картинку и список не прыгает при подгрузке.
          ...(photo.width && photo.height
            ? { width: String(photo.width), height: String(photo.height) } : {}),
          title: it.photos?.length > 1 ? `Фото: ${it.photos.length} — наведите, чтобы увеличить` : 'Наведите, чтобы увеличить',
          onclick: () => openItemForm(it),
        })
        : el('span', { class: 'mat-thumb-empty', title: 'Нет фото' }, '—'),
    );

    table.append(el('tr', {},
      photoCell,
      el('td', {}, el('strong', {}, it.name)),
      el('td', { class: 'muted' }, it.code || '—'),
      el('td', { class: 'mat-art', title: supplierArticle }, supplierArticle || '—'),
      el('td', {}, it.group_name || '—'),
      el('td', { class: 'mat-systems' }, systemsCell(it.systems ?? [])),
      el('td', {}, it.unit_name || '—'),
      el('td', { class: 'num' }, it.price_cents != null ? money(it.price_cents) : '—'),
      valsCell,
      actions,
    ));
  }
  box.replaceChildren(table);
}

/**
 * Форма материала: поля строятся из справочника характеристик.
 *
 * Пользователь не придумывает поля заново — он видит те характеристики,
 * что уже заведены, и вписывает значения. Обязательные помечены.
 */
// ─── Фотографии материала ────────────────────────────────────────────

/**
 * Увеличенное фото при наведении.
 *
 * В списке материалов миниатюра 44 px — по ней деталь не разглядеть, а
 * открывать карточку ради «посмотреть поближе» слишком долго. Поэтому при
 * наведении рядом с курсором всплывает увеличенное фото.
 *
 * Почему всплывающее окно, а не CSS-увеличение на месте:
 *   • в таблице увеличенная картинка обрезалась бы соседними ячейками —
 *     overflow у строки таблицы не работает так, как ждёшь;
 *   • сдвиг строки при наведении раздражает: список «прыгает» под курсором.
 * Всплывающее окно ничего не сдвигает и всегда влезает в экран.
 *
 * Обработчики вешаются на document, а не на каждую картинку: список
 * перерисовывается целиком после каждой правки, и вешать заново на 800 строк
 * было бы и медленно, и легко забыть.
 */
const PHOTO_ZOOM_MAX = 360;   // предел стороны увеличенного фото, px
const PHOTO_ZOOM_DELAY = 160; // задержка появления, мс

let photoZoomBox = null;
let photoZoomTimer = null;

/** Есть ли у устройства настоящий курсор: на тач-экране наведения нет. */
function hasHoverPointer() {
  return typeof matchMedia === 'function' ? matchMedia('(hover: hover)').matches : true;
}

/** Создать (один раз) всплывающее окно и положить его в body. */
function ensurePhotoZoom() {
  if (photoZoomBox) return photoZoomBox;
  photoZoomBox = el('div', { class: 'photo-zoom', hidden: 'hidden' },
    el('img', { alt: '' }),
  );
  document.body.append(photoZoomBox);
  return photoZoomBox;
}

/** Спрятать увеличенное фото. */
function hidePhotoZoom() {
  clearTimeout(photoZoomTimer);
  photoZoomTimer = null;
  if (photoZoomBox) photoZoomBox.hidden = true;
}

/**
 * Поставить окно рядом с курсором так, чтобы оно целиком влезло в экран.
 *
 * Смещение 18 px — чтобы курсор не оказался на самом фото: иначе при
 * движении мыши окно «убегало» бы из-под курсора рывками.
 */
function placePhotoZoom(x, y) {
  const box = photoZoomBox;
  if (!box) return;
  const pad = 18;
  const rect = box.getBoundingClientRect();
  let left = x + pad;
  let top = y + pad;
  // Не влезло справа — показываем слева от курсора.
  if (left + rect.width > window.innerWidth - 8) left = x - pad - rect.width;
  // Не влезло снизу — показываем выше курсора.
  if (top + rect.height > window.innerHeight - 8) top = y - pad - rect.height;
  // И не вылезаем за верхний/левый край.
  left = Math.max(8, left);
  top = Math.max(8, top);
  box.style.left = `${Math.round(left)}px`;
  box.style.top = `${Math.round(top)}px`;
}

/**
 * Показать увеличенное фото для картинки под курсором.
 *
 * Размер считаем по пропорциям, которые пришли с сервера (width/height
 * атрибуты). Если их нет — окно останется в пределах, заданных CSS.
 */
function showPhotoZoom(img, x, y) {
  const src = img.getAttribute('src');
  if (!src) return;
  const box = ensurePhotoZoom();
  const big = box.querySelector('img');
  big.src = src;
  big.alt = img.getAttribute('alt') ?? '';

  const w = Number(img.getAttribute('width')) || 0;
  const h = Number(img.getAttribute('height')) || 0;
  if (w > 0 && h > 0) {
    // Вписываем в квадрат PHOTO_ZOOM_MAX с сохранением пропорций: у
    // вертикального снимка ширина будет меньше, и окно не станет пустым.
    const k = Math.min(PHOTO_ZOOM_MAX / w, PHOTO_ZOOM_MAX / h);
    big.style.width = `${Math.round(w * k)}px`;
    big.style.height = `${Math.round(h * k)}px`;
  } else {
    big.style.width = '';
    big.style.height = '';
  }

  box.hidden = false;
  placePhotoZoom(x, y);
}

/**
 * Включить увеличение фото при наведении. Вызывается один раз при входе.
 */
function installPhotoZoom() {
  if (installPhotoZoom.done) return;
  installPhotoZoom.done = true;
  if (!hasHoverPointer()) return;

  // Картинки, которые увеличиваем: миниатюры в списке и плитки галереи.
  const selector = 'img.mat-thumb, .photo-tile img';

  document.addEventListener('mouseover', (ev) => {
    const img = ev.target instanceof Element ? ev.target.closest(selector) : null;
    if (!img) return;
    // Уже показано для этой же картинки — только двигаем.
    clearTimeout(photoZoomTimer);
    const x = ev.clientX;
    const y = ev.clientY;
    photoZoomTimer = setTimeout(() => showPhotoZoom(img, x, y), PHOTO_ZOOM_DELAY);
  });

  document.addEventListener('mousemove', (ev) => {
    if (!photoZoomBox || photoZoomBox.hidden) return;
    placePhotoZoom(ev.clientX, ev.clientY);
  });

  document.addEventListener('mouseout', (ev) => {
    const img = ev.target instanceof Element ? ev.target.closest(selector) : null;
    if (!img) return;
    // Перешли на дочерний элемент той же картинки — не прячем.
    if (ev.relatedTarget instanceof Node && img.contains(ev.relatedTarget)) return;
    hidePhotoZoom();
  });

  // Ушли со страницы или переключили вкладку — окно не должно висеть.
  window.addEventListener('blur', hidePhotoZoom);
  document.addEventListener('scroll', hidePhotoZoom, true);
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') hidePhotoZoom(); });
}


/**
 * Уменьшить снимок перед отправкой на сервер.
 *
 * Фото с телефона — это 4–8 МБ и 4000 px. В базе такое хранить нельзя: она
 * копируется целиком, и десяток фото раздул бы её до сотен мегабайт. Для
 * карточки и списка хватает 1200 px по большей стороне — это ~200 КБ.
 *
 * Пережимаем в JPEG, кроме PNG с прозрачностью: у PNG-вырезанной детали
 * прозрачный фон нужен, а JPEG его закрасит чёрным.
 *
 * @param {File} file
 * @param {number} [maxSide]
 * @returns {Promise<{dataUrl:string, width:number, height:number}>}
 */
async function downscaleImage(file, maxSide = 1200) {
  // createImageBitmap читает файл без похода в DOM и учитывает EXIF-поворот
  // там, где браузер это умеет: иначе фото с телефона легло бы набок.
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    bitmap = await createImageBitmap(file);
  }
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();

  // PNG оставляем PNG: прозрачность нужна вырезанным деталям.
  const isPng = /^image\/png$/i.test(file.type);
  const dataUrl = isPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.85);
  return { dataUrl, width: w, height: h };
}

/**
 * Галерея фото материала с загрузкой, удалением и выбором главного.
 *
 * @param {string|null} itemId — null у нового материала: фото ещё некуда
 *   привязать, пока он не сохранён
 * @returns {{node: HTMLElement, reload: Function}}
 */
function photoGallery(itemId) {
  const box = el('div', { class: 'photo-gallery' });

  const render = async () => {
    box.replaceChildren();
    if (!itemId) {
      box.append(el('p', { class: 'muted' },
        'Сохраните материал — после этого можно будет добавить фото.'));
      return;
    }
    let photos = [];
    let limits = { maxBytes: 4 * 1024 * 1024, maxCount: 12 };
    try {
      const data = await api(`/api/materials/items/${encodeURIComponent(itemId)}/photos`);
      photos = data.photos ?? [];
      limits = { maxBytes: data.maxBytes ?? limits.maxBytes, maxCount: data.maxCount ?? limits.maxCount };
    } catch (e) {
      box.append(el('p', { class: 'muted' }, 'Не удалось загрузить фото: ' + e.message));
      return;
    }

    const tiles = photos.map((p, idx) => el('figure', { class: 'photo-tile' },
      el('img', {
        src: p.url, alt: p.name ?? 'фото материала', loading: 'lazy',
        width: String(p.width ?? ''), height: String(p.height ?? ''),
        title: 'Наведите, чтобы увеличить; клик — открыть целиком',
        onclick: () => window.open(p.url, '_blank', 'noopener'),
      }),
      el('figcaption', {},
        idx === 0 ? el('span', { class: 'photo-primary' }, 'главное') : null,
        el('button', {
          class: 'ghost mini', type: 'button', title: 'Сделать главным',
          disabled: idx === 0 ? 'disabled' : null,
          onclick: async () => {
            try {
              await api(`/api/materials/photos/${encodeURIComponent(p.id)}/primary`, { method: 'POST' });
              await render();
              // В списке материалов главное фото тоже меняется.
              loadItemList().catch(() => {});
            } catch (e) { toast(e.message, true); }
          },
        }, '★'),
        el('button', {
          class: 'ghost mini danger', type: 'button', title: 'Удалить фото',
          onclick: async () => {
            if (!window.confirm('Удалить это фото?')) return;
            try {
              await api(`/api/materials/photos/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
              await render();
              loadItemList().catch(() => {});
            } catch (e) { toast(e.message, true); }
          },
        }, '✕'),
      ),
    ));

    // Плитка добавления: тот же размер, что у фото, иначе сетка прыгает.
    const fileInput = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', multiple: 'multiple', hidden: 'hidden' });
    const addTile = el('label', {
      class: 'photo-add' + (photos.length >= limits.maxCount ? ' disabled' : ''),
      title: photos.length >= limits.maxCount
        ? `Больше ${limits.maxCount} фото нельзя`
        : 'Добавить фото (можно выбрать несколько)',
    },
      el('span', { class: 'photo-add-plus' }, '+'),
      el('span', { class: 'photo-add-text' }, 'Добавить фото'),
      fileInput,
    );

    const upload = async (files) => {
      const list = [...files].filter((f) => /^image\//.test(f.type));
      if (!list.length) return;
      let ok = 0;
      for (const file of list) {
        if (photos.length + ok >= limits.maxCount) {
          toast(`Больше ${limits.maxCount} фото на материал нельзя`, true);
          break;
        }
        try {
          const img = await downscaleImage(file);
          // Грубая проверка до отправки: сервер всё равно проверит, но
          // незачем гонять по сети заведомо лишнее.
          const approxBytes = Math.round(img.dataUrl.length * 0.75);
          if (approxBytes > limits.maxBytes) {
            toast(`«${file.name}»: файл больше ${Math.round(limits.maxBytes / 1024 / 1024)} МБ даже после сжатия`, true);
            continue;
          }
          await api(`/api/materials/items/${encodeURIComponent(itemId)}/photos`, {
            method: 'POST',
            body: { data: img.dataUrl, name: file.name, width: img.width, height: img.height },
          });
          ok += 1;
        } catch (e) {
          toast(`«${file.name}»: ${e.message}`, true);
        }
      }
      if (ok) {
        toast(ok === 1 ? 'Фото добавлено' : `Добавлено фото: ${ok}`);
        await render();
        loadItemList().catch(() => {});
      }
    };

    fileInput.addEventListener('change', () => {
      upload(fileInput.files).catch((e) => toast(e.message, true));
      fileInput.value = '';
    });
    // Перетаскивание файлов на плитку: так быстрее, чем искать файл в диалоге.
    addTile.addEventListener('dragover', (ev) => { ev.preventDefault(); addTile.classList.add('drag'); });
    addTile.addEventListener('dragleave', () => addTile.classList.remove('drag'));
    addTile.addEventListener('drop', (ev) => {
      ev.preventDefault();
      addTile.classList.remove('drag');
      upload(ev.dataTransfer?.files ?? []).catch((e) => toast(e.message, true));
    });

    box.append(el('div', { class: 'photo-grid' }, ...tiles, addTile));
    box.append(el('p', { class: 'muted mat-hint' },
      'Фото уменьшается до 1200 px по большей стороне. Первое фото считается '
      + 'главным и показывается в списке материалов.'));
  };

  render().catch(() => {});
  return { node: box, reload: render };
}

/**
 * Форма создания и правки группы материалов.
 *
 * Группа — раздел справочника: профили, фурнитура, заполнения, цвета.
 * Код группы неизменяем: по нему конструктор ищет материалы (`mg-profiles`,
 * `mg-glazing`), и переименование кода сломало бы этот поиск.
 */
function openGroupForm(group = null) {
  const wrap = $('#group-form-wrap');
  if (!wrap) return;
  const isNew = !group;

  const nameInput = el('input', { type: 'text', name: 'name', value: group?.name ?? '', required: 'required' });
  const codeInput = el('input', {
    type: 'text', name: 'code', value: group?.code ?? '',
    placeholder: isNew ? 'из названия' : '',
    ...(isNew ? {} : { disabled: 'disabled' }),
  });
  const sortingInput = el('input', { type: 'number', name: 'sorting', value: String(group?.sorting ?? 100), step: '10' });
  const noteInput = el('input', { type: 'text', name: 'note', value: group?.note ?? '' });

  const form = el('form', { class: 'mat-form' },
    el('h3', {}, isNew ? 'Новая группа' : `Группа «${group.name}»`),
    el('div', { class: 'mat-form-grid' },
      el('label', {}, 'Название *', nameInput),
      el('label', {}, 'Код (латиницей)', codeInput),
      el('label', {}, 'Порядок в списке', sortingInput),
      el('label', { class: 'mat-form-wide' }, 'Примечание', noteInput),
    ),
    !isNew ? el('p', { class: 'muted' },
      'Код группы менять нельзя: по нему конструктор находит профили, фурнитуру '
      + 'и заполнения.') : null,
    el('div', { class: 'actions' },
      el('button', { class: 'primary', type: 'submit' }, isNew ? 'Создать' : 'Сохранить'),
      el('button', { class: 'ghost', type: 'button', onclick: () => { wrap.hidden = true; wrap.replaceChildren(); } }, 'Отмена'),
    ),
  );

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const body = {
      name: nameInput.value.trim(),
      code: codeInput.value.trim(),
      sorting: Number(sortingInput.value) || 100,
      note: noteInput.value.trim(),
    };
    try {
      if (isNew) {
        await api('/api/materials/groups', { method: 'POST', body });
        toast(`Группа «${body.name}» создана`);
      } else {
        delete body.code;
        await api(`/api/materials/groups/${encodeURIComponent(group.id)}`, { method: 'PUT', body });
        toast(`Группа «${body.name}» сохранена`);
      }
      wrap.hidden = true;
      wrap.replaceChildren();
      matMeta.loaded = false;
      await loadMatMeta();
      fillGroupSelect();
      await loadItemList();
    } catch (e) {
      toast(e.message, true);
    }
  });

  wrap.replaceChildren(form);
  wrap.hidden = false;
  nameInput.focus();
}

/**
 * Удалить группу материалов.
 *
 * Материалы не удаляются: они остаются в базе без группы. Иначе удаление
 * группы уносило бы с собой позиции, которые уже посчитаны в заказах.
 */
async function removeGroup(group) {
  const n = Number(group.items_count ?? 0);
  const ok = window.confirm(
    `Удалить группу «${group.name}»?\n\n`
    + (n
      ? `В группе материалов: ${n}. Они НЕ удалятся — останутся в базе без группы, `
        + 'и их можно будет перенести в другую группу.'
      : 'Группа пустая.'),
  );
  if (!ok) return;
  try {
    const res = await api(`/api/materials/groups/${encodeURIComponent(group.id)}`, { method: 'DELETE' });
    toast(`Группа «${group.name}» удалена`
      + (res.detached ? `, материалы без группы: ${res.detached}` : ''));
    matMeta.loaded = false;
    await loadMatMeta();
    fillGroupSelect();
    await loadItemList();
  } catch (e) {
    toast(e.message, true);
  }
}

/** Заполнить выпадающий список групп (с кнопками правки в подсказке). */
function fillGroupSelect() {
  const sel = $('#item-group-filter');
  if (!sel) return;
  const current = sel.value;
  sel.replaceChildren(el('option', { value: '' }, 'Все группы'));
  for (const g of matMeta.matGroups ?? []) {
    sel.append(el('option', { value: g.id }, g.name + (g.items_count != null ? ` (${g.items_count})` : '')));
  }
  sel.value = current;
}

async function openItemForm(item = null) {
  await loadMatMeta();
  const wrap = $('#item-form-wrap');
  if (!wrap) return;
  itemEditingId = item?.id ?? null;

  const attrsData = await api('/api/materials/attrs');
  const attrs = attrsData.attrs ?? [];

  const nameInput = el('input', { type: 'text', name: 'name', value: item?.name ?? '', required: 'required' });
  const codeInput = el('input', { type: 'text', name: 'code', value: item?.code ?? '' });
  const groupSel = el('select', { name: 'group_id' },
    el('option', { value: '' }, '— без группы —'),
    ...matMeta.matGroups.map((g) => el('option', { value: g.id, ...(item?.group_id === g.id ? { selected: 'selected' } : {}) }, g.name)),
  );
  const unitSel = el('select', { name: 'unit' },
    el('option', { value: '' }, '— без единицы —'),
    ...matMeta.units.map((u) => el('option', { value: u.code, ...(item?.unit === u.code ? { selected: 'selected' } : {}) }, u.name)),
  );
  const priceInput = el('input', { type: 'number', name: 'price_cents', step: '0.01',
    value: item?.price_cents != null ? (item.price_cents / 100).toFixed(2) : '' });
  const noteInput = el('input', { type: 'text', name: 'note', value: item?.note ?? '' });

  // Значения характеристик: по одному полю на характеристику
  const byAttr = new Map((item?.values ?? []).map((v) => [v.attr_id, v]));
  const valueInputs = [];
  const valuesBox = el('div', { class: 'mat-values-grid' });

  if (!attrs.length) {
    valuesBox.append(el('p', { class: 'muted' },
      'Характеристик ещё нет — заведите их на вкладке «Характеристики», и поля появятся здесь.'));
  }

  for (const a of attrs) {
    const cur = byAttr.get(a.id);
    const curVal = cur ? (cur.value_num ?? cur.value_text ?? (cur.value_bool ? '1' : '0')) : '';
    let input;
    if (a.value_type === 'bool') {
      input = el('input', { type: 'checkbox', ...(curVal === '1' || curVal === 1 ? { checked: 'checked' } : {}) });
    } else if (a.value_type === 'enum') {
      const opts = String(a.options ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
      input = el('select', {},
        el('option', { value: '' }, '— не задано —'),
        ...opts.map((o) => el('option', { value: o, ...(String(curVal) === o ? { selected: 'selected' } : {}) }, o)),
      );
    } else if (a.value_type === 'number') {
      input = el('input', { type: 'number', step: 'any', value: curVal === '' ? '' : String(curVal),
        ...(a.min_value != null ? { min: String(a.min_value) } : {}),
        ...(a.max_value != null ? { max: String(a.max_value) } : {}) });
    } else {
      input = el('input', { type: 'text', value: curVal === '' ? '' : String(curVal) });
    }
    valueInputs.push({ attr: a, input });
    const label = el('label', { class: a.is_key ? 'mat-key-attr' : '' },
      a.name + (a.unit_name ? ', ' + a.unit_name : '') + (a.is_required ? ' *' : ''),
      input,
    );
    valuesBox.append(label);
  }

  // Системы, в которых применяется материал. Один и тот же уплотнитель или
  // ручка может работать и в дереве, и в ПВХ — поэтому это галочки, а не
  // один выбранный пункт.
  // systems приходят объектами {id, name} — берём из них id. Раньше здесь
  // сравнивались id с объектами, и галочки не отмечались.
  const itemSystemIds = new Set((item?.systems ?? []).map((x) => (typeof x === 'string' ? x : x.id)));
  const systemChecks = systemCache.map((sys) => ({
    id: sys.id,
    input: el('input', { type: 'checkbox', ...(itemSystemIds.has(sys.id) ? { checked: 'checked' } : {}) }),
    name: sys.name,
  }));
  const systemsBox = el('div', { class: 'mat-systems-pick' },
    systemChecks.length
      ? systemChecks.map(({ input, name }) => el('label', { class: 'mat-check' }, input, ' ' + name))
      : el('p', { class: 'muted' }, 'Систем пока нет — заведите их на вкладке «Системы».'),
  );

  const form = el('form', { class: 'mat-form' },
    el('h3', {}, item ? 'Материал «' + item.name + '»' : 'Новый материал'),
    el('label', {}, 'Наименование', nameInput),
    el('div', { class: 'mat-row' },
      el('label', {}, 'Код', codeInput),
      el('label', {}, 'Группа', groupSel),
    ),
    el('div', { class: 'mat-row' },
      el('label', {}, 'Единица', unitSel),
      el('label', {}, 'Цена, руб', priceInput),
    ),
    el('label', {}, 'Примечание', noteInput),
    el('h4', {}, 'Системы'),
    el('p', { class: 'muted mat-hint' },
      'Отметьте системы, в которых применяется материал. Материал без систем '
      + 'не попадёт в каталог конструктора.'),
    systemsBox,
    el('h4', {}, 'Фотографии'),
    photoGallery(item?.id ?? null).node,
    el('h4', {}, 'Характеристики'),
    valuesBox,
    el('div', { class: 'mat-form-actions' },
      el('button', { class: 'primary', type: 'submit' }, item ? 'Сохранить' : 'Создать'),
      el('button', { class: 'ghost', type: 'button', onclick: closeItemForm }, 'Отмена'),
    ),
  );

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const values = valueInputs.map(({ attr, input }) => ({
      attr_id: attr.id,
      value: attr.value_type === 'bool' ? (input.checked ? 1 : 0) : input.value,
    }));
    const body = {
      name: nameInput.value.trim(),
      code: codeInput.value.trim() || null,
      group_id: groupSel.value || null,
      unit: unitSel.value || null,
      price_cents: priceInput.value === '' ? null : Math.round(Number(priceInput.value) * 100),
      note: noteInput.value.trim() || null,
      values,
      systems: systemChecks.filter((c) => c.input.checked).map((c) => c.id),
    };
    try {
      let res = null;
      if (itemEditingId) {
        res = await api('/api/materials/items/' + itemEditingId, { method: 'PUT', body });
        // Сервер пересчитывает черновики: единица и цена материала попадают
        // в строки спецификаций, и без пересчёта в заказе осталась бы старая.
        const n = res?.recalc?.updated;
        toast(n ? `Материал сохранён, пересчитано заказов: ${n}` : 'Материал сохранён');
      } else {
        const created = await api('/api/materials/items', { method: 'POST', body });
        toast('Материал «' + body.name + '» создан');
        // Сразу открываем карточку созданного материала: фото можно добавить
        // только к сохранённому, и без этого пришлось бы закрывать форму,
        // искать материал в списке и открывать заново.
        closeItemForm();
        await loadItemList();
        await loadSpecMaterials();
        openItemForm(created.item).catch((e) => toast(e.message, true));
        return;
      }
      closeItemForm();
      await loadItemList();
      // Справочник для окна спецификации элемента держится в памяти отдельно
      // от списка этой вкладки. Без перечитывания там осталась бы прежняя
      // единица измерения — и окно спецификации показывало бы её.
      await loadSpecMaterials();
      // Суммы заказов после пересчёта изменились — обновляем список
      if (res?.recalc?.updated) loadOrders().catch(() => {});
    } catch (e) {
      toast(e.message, true);
    }
  });

  wrap.hidden = false;
  wrap.replaceChildren(form);
  nameInput.focus();
}

function closeItemForm() {
  const wrap = $('#item-form-wrap');
  if (wrap) { wrap.hidden = true; wrap.replaceChildren(); }
  itemEditingId = null;
}

async function removeItem(it) {
  if (!confirm('Удалить материал «' + it.name + '»?')) return;
  try {
    await api('/api/materials/items/' + it.id, { method: 'DELETE' });
    toast('Материал удалён');
    await loadItemList();
    await loadSpecMaterials();
  } catch (e) {
    toast(e.message, true);
  }
}

// ══════════════════════════════════════════════════════════════════════
//  ЦВЕТА И ПОКРЫТИЯ
//
//  Цвета дерева и алюминиевых накладок. Конструктор берёт палитру отсюда:
//  тона дерева, Sikkens и алюминий (RAL) идут в разные списки, а породы —
//  ещё и в список текстур. Инструмент заводит новые цвета и правит старые.
// ══════════════════════════════════════════════════════════════════════

let colorCache = [];
let colorEditingId = null;
let colorKinds = { wood: 'Дерево', ral: 'Алюминий (RAL)', sikkens: 'Sikkens' };

/** Загрузить список цветов (включая скрытые — их надо уметь вернуть). */
async function loadColorList() {
  const data = await api('/api/colors?hidden=1');
  colorCache = data.colors ?? [];
  if (data.kinds) colorKinds = data.kinds;
  renderColorList();
}

/** Цвета, прошедшие поиск и фильтр вида. */
function visibleColors() {
  const q = ($('#color-search')?.value ?? '').trim().toLowerCase();
  const kind = $('#color-kind-filter')?.value ?? '';
  return colorCache.filter((c) => {
    if (kind && c.kind !== kind) return false;
    if (!q) return true;
    return [c.name, c.code, c.ral, c.hex].some((v) => String(v ?? '').toLowerCase().includes(q));
  });
}

/** Образец цвета: квадрат с заливкой. Пустой hex — «нет кода». */
function colorChip(color) {
  const chip = el('span', {
    class: 'color-chip-swatch',
    title: color.hex || 'код цвета не задан',
  });
  if (color.hex) chip.style.background = color.hex;
  else chip.classList.add('is-empty');
  return chip;
}

/** Отрисовать таблицу цветов. */
function renderColorList() {
  const box = $('#color-list');
  if (!box) return;
  const list = visibleColors();
  if (!colorCache.length) {
    box.replaceChildren(el('p', { class: 'muted' },
      'Цветов пока нет. Нажмите «+ Новый цвет», чтобы завести первый.'));
    return;
  }
  if (!list.length) {
    box.replaceChildren(el('p', { class: 'muted' }, 'Ничего не найдено.'));
    return;
  }

  const table = el('table', { class: 'data mat-table color-table' });
  table.append(el('tr', {},
    el('th', {}, ''),
    el('th', {}, 'Наименование'),
    el('th', {}, 'Вид'),
    el('th', {}, 'Код цвета'),
    el('th', {}, 'RAL'),
    el('th', {}, 'Текстура'),
    el('th', {}, 'Код'),
    el('th', {}, ''),
  ));
  for (const c of list) {
    const actions = el('td', { class: 'mat-actions' },
      el('button', { class: 'ghost', title: 'Изменить', onclick: () => openColorForm(c) }, '✎'),
      c.isActive
        ? el('button', {
          class: 'ghost', title: 'Скрыть из палитры конструктора',
          onclick: () => setColorActive(c, false),
        }, '⌀')
        : el('button', {
          class: 'ghost', title: 'Вернуть в палитру',
          onclick: () => setColorActive(c, true),
        }, '↺'),
    );
    const row = el('tr', { class: c.isActive ? '' : 'is-hidden-color' },
      el('td', {}, colorChip(c)),
      el('td', {}, el('strong', {}, c.name)),
      el('td', {}, el('span', { class: 'color-kind' }, c.kindLabel)),
      el('td', { class: 'muted' }, c.hex || '—'),
      el('td', { class: 'muted' }, c.ral || '—'),
      // Признак не задан — порода определяется по названию; так жили старые
      // записи, и в таблице это честно показано прочерком.
      el('td', {}, c.texture === null
        ? el('span', { class: 'muted', title: 'Не задано — порода определяется по названию' }, '—')
        : c.texture ? 'да' : 'нет'),
      el('td', { class: 'muted' }, c.code || '—'),
      actions,
    );
    table.append(row);
  }
  box.replaceChildren(table);
}

/** Скрыть цвет из палитры или вернуть обратно. */
async function setColorActive(color, active) {
  try {
    await api('/api/colors/' + encodeURIComponent(color.id), {
      method: 'PUT', body: { isActive: active },
    });
    await loadColorList();
    // Палитра конструктора могла измениться — перечитываем её
    await refreshPalettes();
    toast(active ? `Цвет «${color.name}» возвращён в палитру` : `Цвет «${color.name}» скрыт из палитры`);
  } catch (e) {
    toast(e.message, true);
  }
}

/**
 * Форма цвета.
 *
 * Полей немного: наименование, вид (от него зависит, в какой список палитры
 * попадёт цвет), код цвета и RAL для алюминия. Признак текстуры есть только
 * у дерева: у алюминиевой накладки рисунка волокон нет.
 */
function openColorForm(color = null) {
  const wrap = $('#color-form-wrap');
  if (!wrap) return;
  colorEditingId = color?.id ?? null;

  const nameInput = el('input', { type: 'text', name: 'name', value: color?.name ?? '',
    placeholder: 'Например: Дуб морёный', maxlength: '120' });

  const kindSel = el('select', { name: 'kind' },
    ...Object.entries(colorKinds).map(([code, label]) =>
      el('option', { value: code, ...((color?.kind ?? 'wood') === code ? { selected: 'selected' } : {}) }, label)));

  // Код цвета: текстовое поле и образец рядом. Цветовой пикер дублирует поле,
  // чтобы можно было выбрать цвет мышью и тут же увидеть hex.
  const hexInput = el('input', { type: 'text', name: 'hex', value: color?.hex ?? '',
    placeholder: '7B5B45', maxlength: '7', class: 'color-hex-input' });
  const hexPicker = el('input', { type: 'color', class: 'color-hex-picker',
    value: color?.hex || '#000000' });
  const hexPreview = colorChip({ hex: color?.hex ?? '' });

  const syncHex = (value) => {
    hexInput.value = value;
    const norm = /^#?[0-9a-fA-F]{6}$/.test(value.trim())
      ? '#' + value.trim().replace(/^#/, '').toUpperCase() : '';
    hexPreview.style.background = norm || 'transparent';
    hexPreview.classList.toggle('is-empty', !norm);
    if (norm) hexPicker.value = norm;
  };
  hexInput.addEventListener('input', () => syncHex(hexInput.value));
  hexPicker.addEventListener('input', () => syncHex(hexPicker.value));

  const ralInput = el('input', { type: 'text', name: 'ral', value: color?.ral ?? '',
    placeholder: 'RAL 8017', maxlength: '40' });

  const textureCheck = el('input', { type: 'checkbox' });
  textureCheck.checked = color?.texture === true;
  const textureRow = el('label', { class: 'mat-check' }, textureCheck,
    el('span', {}, 'Доступен как текстура (порода)'));

  const noteInput = el('input', { type: 'text', name: 'note', value: color?.note ?? '',
    placeholder: 'необязательно', maxlength: '200' });

  // Подсказка зависит от вида: RAL нужен алюминию, текстура — дереву.
  const hint = el('p', { class: 'muted mat-hint color-form-hint' });
  const syncKind = () => {
    const k = kindSel.value;
    ralInput.closest('label').hidden = k === 'wood';
    textureRow.hidden = k !== 'wood';
    hint.textContent = k === 'ral'
      ? 'Алюминиевая накладка: цвет попадёт в список «Алюминиевые накладки (RAL)».'
      : k === 'sikkens'
        ? 'Дерево Sikkens: цвет попадёт в список тонов дерева, первым — в группу Sikkens.'
        : 'Тон дерева: цвет попадёт в список «Цвет дерева». Порода нужна, если по этому цвету должен рисоваться рисунок волокон.';
  };
  kindSel.addEventListener('change', syncKind);

  // Системы, в которых доступен цвет. Цвета — общая палитра: новый цвет по
  // умолчанию отмечается во всех системах, иначе он снова пропал бы в
  // остальных. Галочки позволяют оставить цвет только нужным системам
  // (например, породы дерева — только деревянным).
  const colorSystemIds = new Set(
    (color ? (color.systems ?? []) : systemCache.map((sys) => sys.id))
      .map((x) => (typeof x === 'string' ? x : x.id)),
  );
  const colorSystemChecks = systemCache.map((sys) => ({
    id: sys.id,
    name: sys.name,
    input: el('input', { type: 'checkbox', ...(colorSystemIds.has(sys.id) ? { checked: 'checked' } : {}) }),
  }));
  const colorSystemsBox = el('div', { class: 'mat-systems-pick' },
    colorSystemChecks.length
      ? colorSystemChecks.map(({ input, name }) => el('label', { class: 'mat-check' }, input, ' ' + name))
      : el('p', { class: 'muted' }, 'Систем пока нет — заведите их на вкладке «Системы».'),
  );

  const form = el('form', { class: 'mat-form color-form' },
    el('h3', {}, color ? `Цвет «${color.name}»` : 'Новый цвет'),
    hint,
    el('div', { class: 'mat-values-grid' },
      el('label', {}, 'Наименование', nameInput),
      el('label', {}, 'Вид цвета', kindSel),
      el('label', {}, 'Код цвета (hex)',
        el('span', { class: 'color-hex-row' }, hexPreview, hexInput, hexPicker)),
      el('label', {}, 'RAL', ralInput),
      el('label', {}, 'Примечание', noteInput),
      textureRow,
    ),
    el('h4', {}, 'Системы'),
    el('p', { class: 'muted mat-hint' },
      'Цвет доступен в отмеченных системах. Снимите галочку, чтобы цвет '
      + 'не показывался в палитре этой системы.'),
    colorSystemsBox,
    el('div', { class: 'mat-form-actions' },
      el('button', { class: 'primary', type: 'submit' }, color ? 'Сохранить' : 'Добавить цвет'),
      el('button', { class: 'ghost', type: 'button', onclick: () => closeColorForm() }, 'Отмена'),
    ),
  );

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {
      name: nameInput.value.trim(),
      kind: kindSel.value,
      hex: hexInput.value.trim(),
      ral: kindSel.value === 'wood' ? '' : ralInput.value.trim(),
      texture: kindSel.value === 'wood' ? textureCheck.checked : false,
      note: noteInput.value.trim(),
      // Полный список галочек: сервер заменяет принадлежность цвету систем
      // целиком, как в карточке материала.
      systems: colorSystemChecks.filter((c) => c.input.checked).map((c) => c.id),
    };
    try {
      if (colorEditingId) {
        await api('/api/colors/' + encodeURIComponent(colorEditingId), { method: 'PUT', body });
        toast(`Цвет «${body.name}» сохранён`);
      } else {
        await api('/api/colors', { method: 'POST', body });
        toast(`Цвет «${body.name}» добавлен`);
      }
      closeColorForm();
      await loadColorList();
      // Палитра конструктора изменилась — перечитываем, чтобы новый цвет
      // сразу появился в списке цветов изделия.
      await refreshPalettes();
    } catch (err) {
      toast(err.message, true);
    }
  });

  wrap.hidden = false;
  wrap.replaceChildren(form);
  syncKind();
  syncHex(hexInput.value);
  nameInput.focus();
}

function closeColorForm() {
  const wrap = $('#color-form-wrap');
  if (wrap) { wrap.hidden = true; wrap.replaceChildren(); }
  colorEditingId = null;
}

/** Перечитать палитры: после правки цветов они устарели. */
async function refreshPalettes(systemId = state.builder.systemRef || null) {
  try {
    // Палитра — своя у каждой системы. Без параметра сервер отдал бы палитру
    // системы по умолчанию, и в конструкторе чужой системы цвета разошлись бы
    // с тем, что реально доступно.
    const qs = systemId ? `?system=${encodeURIComponent(systemId)}` : '';
    state.palettes = await api('/api/palettes' + qs);
  } catch {
    state.palettes = { ral: [], sikkens: [], wood: [], textures: [] };
  }
  // Блок цветов в конструкторе перерисовываем, если он на экране
  if ($('#color-settings')) renderColorSettings();
}


/** Первичная отрисовка вкладки «Материалы». */
async function initMaterialsTab() {
  await loadMatMeta();
  // Системы нужны и фильтру материалов, и карточкам (галочки принадлежности).
  try { await loadSystemList(); } catch { /* вкладка работает и без них */ }
  fillGroupSelect();
  // Вкладка называется «Материалы», поэтому и открываем список материалов,
  // а не справочник характеристик: раньше при переходе показывались
  // характеристики, и казалось, что материалов в базе нет.
  switchMatTab('items');
}

function bind() {
  for (const t of document.querySelectorAll('.tab')) {
    t.addEventListener('click', () => switchTab(t.dataset.tab));
  }
  
  // ─── Вкладка «Материалы» ───
  for (const b of document.querySelectorAll('.mat-tab')) {
    b.addEventListener('click', () => switchMatTab(b.dataset.matTab));
  }
  $('#btn-attr-new')?.addEventListener('click', () => openAttrForm(null));
  $('#attr-search')?.addEventListener('input', () => {
    clearTimeout(bind._attrTimer);
    bind._attrTimer = setTimeout(() => loadAttrList().catch((e) => toast(e.message, true)), 250);
  });
  $('#btn-item-new')?.addEventListener('click', () => openItemForm(null));
  $('#furn-search')?.addEventListener('input', () => renderFurnList());
  // Своя фурнитура: папки, наборы и пресеты заводятся здесь же.
  $('#furn-add-folder')?.addEventListener('click', () => openFurnNodeForm('folder'));
  $('#furn-add-set')?.addEventListener('click', () => openFurnNodeForm('set'));
  $('#furn-add-preset')?.addEventListener('click', () => openFurnNodeForm('preset'));
  $('#item-search')?.addEventListener('input', () => {
    clearTimeout(bind._itemTimer);
    bind._itemTimer = setTimeout(() => loadItemList().catch((e) => toast(e.message, true)), 250);
  });
  $('#item-group-filter')?.addEventListener('change', () => loadItemList().catch((e) => toast(e.message, true)));
  $('#item-system-filter')?.addEventListener('change', () => loadItemList().catch((e) => toast(e.message, true)));
  // Группы материалов: создать и удалить. Удаление группы не удаляет
  // материалы — они остаются в базе без группы.
  $('#btn-group-new')?.addEventListener('click', () => openGroupForm(null));
  // Системы: вкладка «Системы».
  $('#btn-system-new')?.addEventListener('click', () => openSystemForm(null));
  // Переключатель системы в конструкторе: меняет настройки, материалы,
  // цвета и фурнитуру разом.
  $('#tb-system-select')?.addEventListener('change', (ev) => {
    switchBuilderSystem(ev.target.value).catch((e) => toast(e.message, true));
  });

  // ─── Вкладка «Цвета» ───
  $('#btn-color-new')?.addEventListener('click', () => openColorForm(null));
  $('#color-search')?.addEventListener('input', () => renderColorList());
  $('#color-kind-filter')?.addEventListener('change', () => renderColorList());

  // Инлайн-правка размера на эскизе: галочка утверждает, крестик отменяет
  $('#dim-editor-ok')?.addEventListener('click', (e) => { e.preventDefault(); applyDimEdit(); });
  $('#dim-editor-cancel')?.addEventListener('click', (e) => { e.preventDefault(); closeDimEditor(); });
  $('#dim-editor-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); applyDimEdit(); }
    if (e.key === 'Escape') { e.preventDefault(); closeDimEditor(); }
  });
  // Клик мимо редактора закрывает его без изменений
  document.addEventListener('mousedown', (e) => {
    const box = $('#dim-editor');
    if (!box || box.hidden) return;
    if (!box.contains(e.target)) closeDimEditor();
  });


  // Масштаб: плавно колесом мыши (приближение к курсору).
  // Кнопки «вписать в окно» в интерфейсе больше нет — функция осталась:
  // её зовут после загрузки изделия и после смены размера.

  // Canvas: клик по контуру + подсветка под курсором
  const canvas = $('#builder-canvas');
  if (canvas) {
    canvas.addEventListener('click', handleCanvasClick);

    // ─── Масштаб колесом мыши ───
    // Плавно: колесо даёт много мелких событий, каждое меняет масштаб на
    // небольшую долю (мультипликативно), поэтому приближение выглядит
    // непрерывным. Точка под курсором остаётся на месте — эскиз «растёт»
    // из-под мыши, а не из центра холста.
    canvas.addEventListener('wheel', (e) => {
      if (!state.builder.schema) return;
      const t = state.builder.transform;
      if (!t) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;

      // Шаг зума: нормируем deltaY (у разных мышей/тачпадов он разный),
      // ограничиваем одним событием, чтобы резкий толчок не «прыгал».
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16;        // строки → пиксели
      else if (e.deltaMode === 2) dy *= 100;  // страницы → пиксели
      dy = Math.max(-120, Math.min(120, dy));

      const ZOOM_MIN = 0.3;
      const ZOOM_MAX = 8;
      const cur = state.builder.zoom || 1;
      const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, cur * Math.exp(-dy * 0.0022)));
      if (Math.abs(next - cur) < 1e-6) return;

      // Точка модели под курсором при ТЕКУЩЕМ масштабе
      const mx = (px - t.ox) / t.scale;
      const my = (t.oy - py) / t.scale;

      state.builder.zoom = next;
      state.builder.zoomAnchor = { x: px, y: py, mx, my };
      // Пока идёт зум, выбор и подсветка отключены — см. zoomBusy()
      state.builder.zoomBusyUntil = Date.now() + 350;
      // Подсветку снимаем сразу: иначе она останется висеть на элементе,
      // который уже уехал из-под курсора
      state.builder.hoverCnstr = null;
      state.builder.hoverItem = null;
      renderCanvas();
    }, { passive: false });

    // Двойной щелчок по размерной надписи — правка размера на эскизе
    canvas.addEventListener('dblclick', (e) => {
      e.preventDefault();
      if (zoomBusy()) return;
      const r = canvas.getBoundingClientRect();
      const px = e.clientX - r.left, py = e.clientY - r.top;
      const hit = hitDimension(px, py);
      if (hit) editDimension(hit);
    });
    canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (zoomBusy()) return;
      const r = canvas.getBoundingClientRect();
      const px = e.clientX - r.left, py = e.clientY - r.top;
      showContextMenu(px, py, hitItemAt(px, py));
    });

    canvas.addEventListener('mousemove', (e) => {
      const t = state.builder.transform;
      if (!t || !state.builder.schema) return;
      // Во время зума подсветку и подсказки не обновляем: элементы уезжают
      // из-под курсора, и подсветка «мигала» бы по всей сетке.
      if (zoomBusy()) { showTip('', 0, 0); return; }
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;

      // ─── Режим пера: превью линии и магнит к профилю ───
      if (state.builder.tool === 'pen') {
        const { mx, my } = t.toModel(px, py);
        const start = state.builder.penStart;
        if (start) {
          const vertical = Math.abs(my - start.y) > Math.abs(mx - start.x);
          const snap = snapToProfile(mx, my, state.builder.schema, vertical);
          state.builder.snapPoint = (snap.snappedX || snap.snappedY) ? { x: snap.x, y: snap.y } : null;
          // Линия от старта до текущей точки, выровненная по оси
          state.builder.penPreview = vertical
            ? { x1: start.x, y1: 0, x2: start.x, y2: state.builder.schema.height, vertical: true }
            : { x1: 0, y1: start.y, x2: state.builder.schema.width, y2: start.y, vertical: false };
        } else {
          const snap = snapToProfile(mx, my, state.builder.schema, true);
          state.builder.snapPoint = (snap.snappedX || snap.snappedY) ? { x: snap.x, y: snap.y } : null;
          state.builder.penPreview = null;
        }
        canvas.style.cursor = 'crosshair';
        renderCanvas();
        // Подсказка по элементу показывается и при рисовании пером
        const hitPen = hitItemAt(px, py);
        if (hitPen) showTip(describeHit(hitPen), px, py); else showTip('', px, py);
        return;
      }

      // ─── Обычный режим: подсветка контура под курсором ───
      const cn = hitContour(px, py, t, state.builder.schema);
      const next = cn > 0 ? cn : null;
      if (next !== state.builder.hoverCnstr) {
        state.builder.hoverCnstr = next;
        renderCanvas();
      }
      const hit = hitItemAt(px, py);
      if (hit) showTip(describeHit(hit), px, py); else showTip('', px, py);
      if (state.builder.hoverItem !== hit) {
        state.builder.hoverItem = hit || null;
        renderCanvas();
      }
      // Курсор над размерной надписью — «текст». Справочные размеры не правим,
      // поэтому над ними оставляем обычный курсор.
      const overDim = hitDimension(px, py);
      if (overDim && !overDim.readOnly) canvas.style.cursor = 'text';
      else canvas.style.cursor = next ? 'pointer' : 'default';
    });

    canvas.addEventListener('mouseleave', () => {
      state.builder.hoverCnstr = null;
      state.builder.penPreview = null;
      state.builder.snapPoint = null;
      renderCanvas();
    });
  }
  
  // ── Инструменты в верхней панели: выделение и перо ──
  document.querySelectorAll('.tool-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tool-btn').forEach((b) => b.classList.toggle('active', b === btn));
      const tool = btn.dataset.tool;
      state.builder.tool = tool;
      applyToolCursor(tool);
    });
  });

  // ── Верхний тулбар ──
  // Кнопки «Рассчитать и записать», «Рассчитать, записать и закрыть», «Пустой
  // шаблон» и «Открыть спецификацию» убраны: пересчёт идёт сам при каждом
  // изменении, сохранение — кнопкой в правой панели, спецификация видна там же
  // и прокручивается к ней из её же заголовка. Дублировать это в тулбаре
  // незачем, а место нужно инструментам.
  $('#tb-add-item')?.addEventListener('click', () => { addItemToOrder(); });
  // База шаблонов: сохранённые изделия и сохранение текущего. Переход — из
  // конструктора: шаблон вставляют в то окно, которое сейчас собирают.
  $('#tb-templates')?.addEventListener('click', () => { openTemplatesBase(); });
  $('#tb-order-name')?.addEventListener('click', () => {
    // Клик по подписи открывает заказ, чтобы переключиться на другое окно
    const num = state.builder.orderNumber;
    if (num) showOrder(num).catch((e) => toast(e.message, true));
    switchTab('orders');
  });
  $('#tb-undo')?.addEventListener('click', () => undoStep());
  $('#tb-redo')?.addEventListener('click', () => redoStep());
  $('#tb-mirror')?.addEventListener('click', () => mirrorSchema());
  $('#tb-close')?.addEventListener('click', () => {
    if (confirm('Закрыть без сохранения? Несохранённое изделие будет потеряно.')) {
      state.builder.schema = attachSchemaDefaults(createSchema(1400, 1400));
      // Контекст заказа сбрасываем: дальше собираем новое изделие
      detachOrderContext();
      recalcCells();
    }
  });
  $('#tb-history')?.addEventListener('click', () => toast('История изменений: в разработке'));

  $('#btn-save-order').addEventListener('click', saveOrder);

  // Развернуть спецификацию на всю панель: при 40 строках в узкой колонке
  // видно 4-5 строк, и кажется, что список обрезан. Кнопка убирает настройки
  // и отдаёт спецификации всю высоту; повторное нажатие возвращает.
  $('#btn-spec-expand')?.addEventListener('click', () => {
    const props = document.querySelector('.builder-props');
    if (!props) return;
    const expanded = props.classList.toggle('spec-expanded');
    const btn = $('#btn-spec-expand');
    if (btn) {
      btn.textContent = expanded ? '⤡' : '⤢';
      btn.title = expanded ? 'Свернуть спецификацию' : 'Развернуть спецификацию на всю панель';
    }
  });
  $('#btn-constructive-save')?.addEventListener('click', () => saveConstructive());
  // Кнопка «Названия» стоит внутри <summary>: не даём клику свернуть панель.
  $('#btn-constructive-labels')?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openConstructiveLabels();
  });
  $('#btn-constructive-reset')?.addEventListener('click', () => {
    resetConstructive();
    resetVisual();
    resetColors();
    resetSizeOptions();
    resetCornerOptions();
    resetOnlayOutlineOptions();
    state.constructiveLabels = {};
    renderConstructiveGrid();
    renderVisualSettings();
    renderColorSettings();
    renderCanvas();
    renderSpecTable();
    markConstructiveDirty();
    toast('Настройки конструктива сброшены к значениям по умолчанию (не сохранены)');
  });
  $('#btn-reset').addEventListener('click', () => {
    state.builder.discount = 0;
    state.builder.markup = 0;
    state.builder.schema = attachSchemaDefaults(createSchema(1400, 1400));
    state.builder.width = 1400;
    state.builder.height = 1400;
    state.builder.selectedCnstr = null;
    state.builder.hoverCnstr = null;
    recalcCells();
  });
  $('#btn-refresh-orders').addEventListener('click', () => loadOrders().catch((e) => toast(e.message, true)));
  $('#btn-refresh-audit').addEventListener('click', () => loadAudit().catch((e) => toast(e.message, true)));
  // Пользователи: завести нового и обновить список.
  $('#btn-user-new')?.addEventListener('click', () => openUserForm(null));
  $('#btn-refresh-users')?.addEventListener('click', () => loadUserList().catch((e) => toast(e.message, true)));
  // Свой пароль. Отдельная форма, а не карточка пользователя: свой пароль
  // меняет любой, чужой — только администратор.
  $('#own-password-form')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await api('/api/auth/password', {
        method: 'POST',
        body: {
          currentPassword: $('#own-pwd-current').value,
          newPassword: $('#own-pwd-new').value,
        },
      });
      $('#own-pwd-current').value = '';
      $('#own-pwd-new').value = '';
      toast('Пароль изменён. Вход на других устройствах закрыт.');
    } catch (e) {
      toast(e.message, true);
    }
  });
  // Обмен данными: одно меню с галочками разделов (материалы, фурнитура,
  // цвета, характеристики, системы, заказы, конструктив).
  $('#btn-backup')?.addEventListener('click', openBackupDialog);

  $('#btn-close-order').addEventListener('click', () => { $('#order-detail-card').hidden = true; });
  // Ссылка на открытый заказ. uid берём из state.orderDetail: он приходит с
  // сервера вместе с заказом, отдельный запрос не нужен.
  $('#btn-order-link')?.addEventListener('click', () => {
    const uid = state.orderDetail?.uid;
    if (!uid) {
      toast('У этого заказа нет постоянной ссылки: он сохранён до появления ссылок', true);
      return;
    }
    copyLink(orderLink(uid), 'заказ');
  });
  // Новое изделие в открытом заказе: конструктор с пустым шаблоном, но
  // контекст заказа сохраняется — «Сохранить» добавит окно именно в него.
  $('#btn-new-item').addEventListener('click', () => {
    const order = state.orderDetail;
    if (!order) { toast('Сначала откройте заказ', true); return; }
    newItemInOrder(order);
  });

  $('#login-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const errBox = $('#login-error');
    errBox.hidden = true;
    try {
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: { login: fd.get('login'), password: fd.get('password') },
      });
      await enterApp(res.user);
    } catch (e) {
      errBox.textContent = e.message;
      errBox.hidden = false;
    }
  });

  $('#btn-logout').addEventListener('click', async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* уже вышли */ }
    location.reload();
  });
  
  // Window resize → re-render canvas
  window.addEventListener('resize', () => {
    // Холст изменил размер — якорь зума к старым координатам больше не годится,
    // возвращаем изделие в центр
    state.builder.zoomAnchor = null;
    if (state.tab === 'builder') renderCanvas();
  });
}

(async function main() {
  document.documentElement.dataset.appBoot = 'start';
  try {
    bind();
    document.documentElement.dataset.appBoot = 'bound';
  } catch (e) {
    document.documentElement.dataset.appBoot = 'bind-error: ' + e.message;
    throw e;
  }
  try {
    const me = await api('/api/auth/me');
    showVersion(me.version);
    await enterApp(me.user);
  } catch {
    showLogin();
  }
})();

/**
 * Показать версию программы в верхнем баре.
 *
 * Версию присылает сервер вместе с профилем: она берётся из package.json, а не
 * из константы в интерфейсе, иначе номер на экране разошёлся бы с тем, что
 * реально запущено. Если сервер версию не прислал (старая сборка), плашка
 * просто не показывается — пустой бейдж хуже отсутствующего.
 */
function showVersion(version) {
  const box = $('#app-version');
  if (!box) return;
  box.textContent = version ? `v${version}` : '';
}

function showLogin() {
  $('#login-screen').hidden = false;
  $('#app-main').hidden = true;
  $('#user-box').hidden = true;
}

/** Правила соединений (cat.cnns) — загружаются один раз и используются движком. */
/** Материалы по умолчанию для изделия с нуля (с сервера, из cat_nom). */
async function loadDefaultMaterials() {
  if (state.defaultMaterials) return state.defaultMaterials;
  try {
    const data = await api('/api/builder/defaults');
    state.defaultMaterials = data.materials || {};
  } catch {
    state.defaultMaterials = {};
  }
  return state.defaultMaterials;
}

async function loadCnnRules() {
  if (state.cnnRules) return state.cnnRules;
  try {
    const data = await api('/api/cnns');
    state.cnnRules = (data.rules || []).map(normalizeRule);
  } catch {
    state.cnnRules = [];
  }
  return state.cnnRules;
}

/**
 * Открыть то, на что указывает ссылка в адресной строке.
 *
 * Два вида постоянных адресов:
 *   ?order=<uid> — заказ: открываем вкладку «Заказы» и карточку заказа;
 *   ?item=<uid>  — окно: сразу открываем его в конструкторе, ведь ссылку
 *                  дают именно чтобы посмотреть или поправить это изделие.
 *
 * Адрес после открытия не чистим: если страницу перезагрузят, ссылка должна
 * сработать снова. Пользователь уходит из ссылки обычной навигацией.
 */
async function handleDeepLink() {
  const params = new URLSearchParams(location.search);
  const orderUid = params.get('order');
  const itemUid = params.get('item');
  if (!orderUid && !itemUid) return;
  try {
    if (itemUid) {
      const data = await api(`/api/items/by-uid/${encodeURIComponent(itemUid)}`);
      // Карточку заказа тоже показываем: из неё видно, в каком заказе окно,
      // и кнопка «Сохранить» в конструкторе обновит именно эту позицию.
      renderOrderDetail(data.order);
      state.orderDetailNumber = data.order.number;
      const it = data.order.items.find((x) => x.id === data.itemId);
      if (!it) {
        toast('Ссылка устарела: это окно больше не входит в заказ', true);
        return;
      }
      await openItemInBuilder(data.order, it);
      toast(`Открыто окно «${it.name}» из заказа ${data.order.number}`);
      return;
    }
    const data = await api(`/api/orders/by-uid/${encodeURIComponent(orderUid)}`);
    switchTab('orders');
    await showOrder(data.order.number);
  } catch (e) {
    toast(`Ссылка не открылась: ${e.message}`, true);
  }
}

async function enterApp(user) {
  await loadCnnRules();
  await loadDefaultMaterials();
  // Системы — раньше настроек конструктива: система определяет, чьи настройки
  // грузить. Без списка переключатель в панели был бы пустым, а расчёт пошёл
  // бы по системе по умолчанию молча.
  try {
    await loadSystemList();
  } catch { /* работаем с системой по умолчанию */ }
  await loadConstructive(state.builder.systemRef || null);
  // Какие настройки сейчас в движке. По этому признаку видно, надо ли
  // перезагружать конструктив при смене системы (и при открытии позиции
  // заказа другой системы).
  state.builder.systemApplied = state.builder.systemRef || null;
  await loadSpecifications();
  if (state.builder.selectedItem) renderItemProps(state.builder.selectedItem);
  state.user = user;
  $('#login-screen').hidden = true;
  $('#app-main').hidden = false;
  $('#user-box').hidden = false;
  $('#user-name').textContent = user.name;
  $('#user-role').textContent = user.role;
  for (const t of document.querySelectorAll('.admin-only')) t.hidden = user.role !== 'admin';
  try {
    await loadCatalog();
    recalcCells();
    renderSpecTable();
        // Первичная отрисовка: ждём, пока контейнер получит реальные размеры
    const drawWhenReady = () => {
      const wrap = $('#builder-canvas')?.parentElement;
      if (wrap && wrap.getBoundingClientRect().width > 10) {
        renderCanvas();
      } else {
        requestAnimationFrame(drawWhenReady);
      }
    };
    requestAnimationFrame(drawWhenReady);
    // Перерисовка при изменении размеров окна
    const wrap = $('#builder-canvas')?.parentElement;
    if (wrap && typeof ResizeObserver !== 'undefined' && !state.builder.resizeObs) {
      state.builder.resizeObs = new ResizeObserver(() => {
        if (state.tab === 'builder') renderCanvas();
      });
      state.builder.resizeObs.observe(wrap);
    }
    // Увеличение фото при наведении: один обработчик на всю страницу.
    installPhotoZoom();
    // Ссылка ?order=/?item= открывается последней: к этому моменту загружены
    // каталог, системы и настройки конструктива — без них окно не построить.
    await handleDeepLink();
  } catch (e) {
    setStatus('ошибка');
    toast(`Не удалось загрузить справочники: ${e.message}`, true);
  }
}

// ─── Фурнитура: состав комплектов ────────────────────────────────────────
//
// Конструктор ставит на створку пресет (тип открывания), а состав берётся из
// набора, на который пресет ссылается через `furn_set_ref`. Поэтому править
// состав нужно у НАБОРА, а пресету — только указать, на какой набор смотреть.
//
// Экран устроен как две колонки: слева узлы каталога (наборы и пресеты),
// справа состав выбранного набора с возможностью править строки.

// Типы открывания для формы пресета. Те же, что в расчёте
// (FURN_OPEN_TYPES в src/core/furniture.js): список нужен только как
// подсказка, проверку каталог не делает — в нём могут появиться новые
// значения. Совпадение списков проверяет тест.
const FURN_OPEN_TYPE_OPTIONS = [
  'Глухое', 'Поворотное', 'Поворотно-откидное', 'Откидное',
  'Фрамуга', 'Штульп', 'Раздвижное',
];

const furnState = {
  nodes: [],
  stats: null,
  currentRef: null,
  detail: null,
  parts: [],
  partsLoaded: false,
  editingRowId: null,
  // Место, в которое сейчас добавляем деталь: под его заголовком показывается
  // форма. null — форма скрыта.
  addIntoElm: null,
};


// ─── Создание, перенос и удаление узлов каталога фурнитуры ──────────────
//
// Каталог приходит из эталона, но свою фурнитуру заводят и здесь: папку —
// чтобы разложить наборы и пресеты по разделам, набор — чтобы описать состав,
// пресет — чтобы поставить его на створку в конструкторе. Правка
// администраторская: каталогом пользуются все системы.

/** Папки каталога для выпадающего списка «куда положить/перенести». */
function furnFolderChoices() {
  return (furnState.nodes || []).filter((n) => n.is_folder);
}

/**
 * Выпадающий список папок. `— без папки —` означает корень каталога.
 *
 * @param {string|null} selected — ref выбранной папки
 * @param {string} [excludeRef] — папку, которую нельзя выбрать (она сама)
 */
function furnFolderSelect(selected = null, excludeRef = null) {
  const sel = el('select', { class: 'furn-inp' });
  sel.append(el('option', { value: '' }, '— без папки —'));
  for (const f of furnFolderChoices()) {
    if (excludeRef && f.ref === excludeRef) continue;
    const o = el('option', { value: f.ref }, f.name);
    if (f.ref === selected) o.selected = true;
    sel.append(o);
  }
  return sel;
}

/**
 * Иконка каталога фурнитуры: SVG 24×24, цвет и толщина — из CSS.
 *
 * @param {string[]} paths — контуры в системе координат 24×24
 * @returns {SVGElement}
 */
function furnSvgIcon(paths) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/** Корзина: удаление узла каталога. */
function furnTrashIcon() {
  return furnSvgIcon([
    'M4 7h16',
    'M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2',
    'M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12',
    'M10 11v5M14 11v5',
  ]);
}

/** Строка формы в окне создания узла. */
function furnFormRow(label, input) {
  return el('div', { class: 'prop-row' }, el('span', { class: 'prop-key' }, label), input);
}

/**
 * Окно создания узла каталога: папки, набора или пресета.
 *
 * Папке хватает названия. Набору — название и папка: состав добавляется уже
 * в его карточке. Пресету ещё нужны тип открывания, предел веса и набор, на
 * который он ссылается, — без набора пресет в расчёте даст предупреждение.
 *
 * @param {'folder'|'set'|'preset'} kind
 */
function openFurnNodeForm(kind = 'folder') {
  const titles = { folder: 'Новая папка фурнитуры', set: 'Новый набор фурнитуры', preset: 'Новый пресет фурнитуры' };
  const prev = document.getElementById('furn-node-form');
  if (prev) prev.remove();
  const overlay = el('div', { id: 'furn-node-form', class: 'pick-overlay' });
  const box = el('div', { class: 'pick-box furn-form-box' });
  const close = () => overlay.remove();
  box.append(el('div', { class: 'pick-head' },
    el('span', { class: 'pick-title' }, titles[kind] ?? 'Новый узел'),
    el('button', { class: 'pick-close', title: 'Закрыть', onclick: close }, '×')));

  const nameInp = el('input', { class: 'pick-search', type: 'text', placeholder: 'Название', autocomplete: 'off' });
  box.append(furnFormRow('Название', nameInp));

  // Папка: по умолчанию — та, что выбрана слева (если это папка).
  const current = furnState.nodes.find((n) => n.ref === furnState.currentRef) ?? null;
  const defaultFolder = current?.is_folder ? current.ref : (current?.parent_ref ?? null);
  const folderSel = furnFolderSelect(defaultFolder);
  box.append(furnFormRow('Папка', folderSel));

  let openSel = null;
  let weightInp = null;
  let setSel = null;
  if (kind === 'preset') {
    openSel = el('select', { class: 'furn-inp' });
    for (const t of FURN_OPEN_TYPE_OPTIONS) openSel.append(el('option', { value: t }, t));
    box.append(furnFormRow('Открывание', openSel));
    weightInp = el('input', { class: 'prop-num', type: 'number', min: '0', step: '5', placeholder: 'без предела' });
    box.append(furnFormRow('Вес створки до, кг', weightInp));
    setSel = el('select', { class: 'furn-inp' });
    setSel.append(el('option', { value: '' }, '— не задан —'));
    for (const n of furnState.nodes.filter((x) => x.is_set)) {
      setSel.append(el('option', { value: n.ref }, `${n.name} (${n.rows_count} дет.)`));
    }
    box.append(furnFormRow('Набор', setSel));
  }

  const err = el('p', { class: 'prop-hint danger', hidden: '' });
  const save = el('button', { class: 'primary', type: 'button' }, 'Создать');
  const foot = el('div', { class: 'actions' }, save,
    el('button', { class: 'ghost', type: 'button', onclick: close }, 'Отмена'), err);
  box.append(foot);

  save.addEventListener('click', async () => {
    const name = nameInp.value.trim();
    if (!name) {
      err.hidden = false;
      err.textContent = 'Укажите название';
      nameInp.focus();
      return;
    }
    const body = { kind, name, folder: folderSel.value || null };
    if (kind === 'preset') {
      body.openType = openSel.value || null;
      body.flapWeightMax = Number(weightInp.value) || 0;
      body.furnSetRef = setSel.value || null;
    }
    save.disabled = true;
    try {
      const data = await api('/api/furniture/nodes', { method: 'POST', body });
      close();
      toast(`Создано: «${data.node.name}»`);
      await loadFurnNodes();
      if (data.node?.ref) await loadFurnDetail(data.node.ref);
    } catch (e) {
      err.hidden = false;
      err.textContent = e.message;
    } finally {
      save.disabled = false;
    }
  });

  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', function onEsc(e) {
    if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onEsc); }
  });
  overlay.append(box);
  document.body.append(overlay);
  setTimeout(() => nameInp.focus(), 30);
}

/** Удалить узел каталога с подтверждением. */
async function deleteFurnNodeFromBase(node) {
  if (!node) return;
  const kindText = node.is_folder ? 'папку' : node.is_set ? 'набор' : 'пресет';
  const extra = node.is_folder
    ? '\n\nСодержимое папки переедет на уровень выше — наборы и пресеты не пропадут.'
    : node.is_set
      ? '\n\nУдалить набор можно, только если на него не ссылается ни один пресет.'
      : '\n\nУдалить пресет можно, только если он не используется в сохранённых заказах.';
  if (!window.confirm(`Удалить ${kindText} «${node.name}»?${extra}`)) return;
  try {
    const r = await api('/api/furniture/nodes/' + encodeURIComponent(node.ref), { method: 'DELETE' });
    toast(r.moved ? `Удалено, элементов перенесено: ${r.moved}` : 'Удалено');
    if (furnState.currentRef === node.ref) furnState.currentRef = null;
    await loadFurnNodes();
    renderFurnDetail();
  } catch (e) {
    toast(e.message, true);
  }
}

/** Перенести узел каталога в другую папку. */
async function moveFurnNodeTo(node, folderRef) {
  if (!node) return;
  if ((node.parent_ref ?? null) === (folderRef || null)) return;
  try {
    await api('/api/furniture/nodes/' + encodeURIComponent(node.ref), {
      method: 'PATCH', body: { folder: folderRef || null },
    });
    const folder = folderRef ? furnState.nodes.find((n) => n.ref === folderRef) : null;
    toast(folder ? `Перенесено в «${folder.name}»` : 'Убрано из папки');
    await loadFurnNodes();
  } catch (e) {
    toast(e.message, true);
  }
}

/** Загрузить дерево каталога фурнитуры. */
// Загрузка каталога уже идёт. Переход по ссылке вызывает loadFurnNodes, а
// вкладка «Фурнитура» — тоже его; без этого флага два параллельных запроса
// гоняли бы друг друга и список мигал.
let furnNodesInFlight = null;

async function loadFurnNodes(systemId = null) {
  if (furnNodesInFlight) return furnNodesInFlight;
  furnNodesInFlight = (async () => {
    // Без systemId отдаём весь каталог: на вкладке «Фурнитура» видно всё,
    // что есть в базе. Конструктор запрашивает узлы своей системы.
    const qs = systemId ? `?system=${encodeURIComponent(systemId)}` : '';
    const [data, parts] = await Promise.all([
      api('/api/furniture/nodes' + qs),
      api('/api/furniture/parts'),
    ]);
    furnState.nodes = data.nodes ?? [];
    furnState.stats = data.stats ?? null;
    furnState.parts = parts.parts ?? [];
    furnState.partsLoaded = true;
    renderFurnList();
    if (furnState.currentRef) {
      await loadFurnDetail(furnState.currentRef);
    } else {
      const firstSet = furnState.nodes.find((n) => n.is_set && n.rows_count > 0);
      if (firstSet) await loadFurnDetail(firstSet.ref);
    }
  })();
  try {
    return await furnNodesInFlight;
  } finally {
    furnNodesInFlight = null;
  }
}

/** Пустая ссылка на родителя: каталог эталона пишет её нулями. */
const FURN_ZERO_REF = /^0{8}-0{4}-0{4}-0{4}-0{12}$/;

/** Узел лежит в корне каталога, а не внутри папки. */
function isFurnTopLevel(node) {
  return !node.parent_ref || FURN_ZERO_REF.test(String(node.parent_ref));
}

/**
 * Список узлов каталога слева.
 *
 * Показываем только верхний уровень: папки и узлы, не добавленные ни в одну
 * папку. Содержимое папки видно в её карточке — иначе список дублировал бы
 * дерево и разрастался до сотни строк. Поиск при этом ищет по всему
 * каталогу, включая узлы внутри папок: найти набор по названию должно быть
 * можно, не открывая папки вручную.
 */
function renderFurnList() {
  const box = $('#furn-list');
  if (!box) return;
  const query = ($('#furn-search')?.value ?? '').trim().toLowerCase();
  const rows = query
    ? furnState.nodes.filter((n) => String(n.name).toLowerCase().includes(query)
      || String(n.code ?? '').toLowerCase().includes(query))
    : furnState.nodes.filter(isFurnTopLevel);

  if (!rows.length) {
    box.replaceChildren(el('p', { class: 'muted' },
      query ? 'Ничего не найдено.' : 'Каталог пуст.'));
    return;
  }

  // Группируем по системе: у фурнитуры две системы, и без группировки
  // список из 97 позиций читается плохо.
  const bySystem = new Map();
  for (const n of rows) {
    const key = n.system_name || 'Без системы';
    if (!bySystem.has(key)) bySystem.set(key, []);
    bySystem.get(key).push(n);
  }

  const frag = document.createDocumentFragment();
  if (furnState.stats) {
    const s = furnState.stats;
    frag.append(el('p', { class: 'muted furn-stats' },
      `Наборов: ${s.sets} · пресетов: ${s.presets} · строк состава: ${s.specRows}`));
    if (!query) {
      frag.append(el('p', { class: 'muted furn-stats' },
        'В списке — папки и узлы вне папок; содержимое папки открывается кликом.'));
    }
  }
  for (const [system, list] of bySystem) {
    // Группировка по системе нужна результатам поиска: в них видны узлы из
    // разных папок. В обычном списке показаны только папки и корневые узлы —
    // заголовок «Без системы» над ними ничего не добавляет.
    if (query) frag.append(el('div', { class: 'furn-system' }, system));
    for (const n of list) {
      const isCurrent = furnState.currentRef === n.ref;
      // У папки в списке видно, сколько в ней узлов: иначе свёрнутый
      // раздел выглядит пустым.
      const kidsCount = n.is_folder
        ? furnState.nodes.filter((x) => x.parent_ref === n.ref).length
        : 0;
      const label = n.is_folder
        ? `📁 ${n.name}${kidsCount ? ` — ${kidsCount}` : ''}`
        : n.is_set
          ? `${n.name} — ${n.rows_count} дет.`
          : `${n.name}${n.furn_set_ref ? '' : ' ⚠ без набора'}`;
      // Папки — это не пресеты: класс `preset` только у узлов, которые
      // ставятся на створку. Иначе папка выглядит как пресет и её можно
      // спутать с реальным выбором фурнитуры.
      const cls = 'furn-node'
        + (isCurrent ? ' active' : '')
        + (!n.is_set && !n.is_folder ? ' preset' : '');
      const btn = el('button', {
        class: cls,
        onclick: () => loadFurnDetail(n.ref).catch((e) => toast(e.message, true)),
      }, label);
      if (n.is_set && n.used_by_presets) {
        btn.append(el('span', { class: 'furn-badge' }, `пресетов: ${n.used_by_presets}`));
      }
      frag.append(btn);
    }
  }
  box.replaceChildren(frag);
}

/** Загрузить и показать состав набора. */
async function loadFurnDetail(ref) {
  furnState.currentRef = ref;
  furnState.editingRowId = null;
  furnState.addIntoElm = null;
  const data = await api('/api/furniture/sets/' + encodeURIComponent(ref));
  furnState.detail = data;
  renderFurnList();
  renderFurnDetail();
  // Список слева прокручиваем к выбранному узлу: при переходе по ссылке из
  // другого раздела он иначе оставался бы за пределами видимой части.
  const active = document.querySelector('#furn-list .furn-node.active');
  if (active) active.scrollIntoView({ block: 'nearest' });
}

/**
 * Ссылка на узел каталога фурнитуры: клик открывает его состав.
 *
 * Пресет и набор — разные узлы одного каталога, и в спецификации одного видно
 * ссылку на другой. Раньше это был просто текст: чтобы посмотреть состав
 * набора, приходилось искать его в списке слева вручную.
 *
 * @param {string} name — что показать
 * @param {string} ref — ref узла каталога (набора или пресета)
 * @param {Object} [opts] { cls, title }
 * @returns {HTMLElement}
 */
function furnLink(name, ref, opts = {}) {
  const a = el('a', {
    class: 'furn-link' + (opts.cls ? ' ' + opts.cls : ''),
    href: '#',
    title: opts.title || 'Открыть состав',
    onclick: (e) => {
      e.preventDefault();
      loadFurnDetail(ref).catch((err) => toast(err.message, true));
    },
  }, name);
  return a;
}

/**
 * Ссылка на карточку материала: клик открывает его в базе материалов.
 *
 * @param {string} name — что показать
 * @param {string} itemId — id материала (mat_items.id)
 * @param {Object} [opts] { cls, title }
 * @returns {HTMLElement}
 */
function materialLink(name, itemId, opts = {}) {
  return el('a', {
    class: 'furn-link' + (opts.cls ? ' ' + opts.cls : ''),
    href: '#',
    title: opts.title || 'Открыть карточку материала',
    onclick: (e) => {
      e.preventDefault();
      openItemCard(itemId);
    },
  }, name);
}

/**
 * Содержимое ячейки «Деталь» в составе набора.
 *
 * Строка состава ссылается либо на вложенный НАБОР, либо на одиночный
 * МАТЕРИАЛ — и то и другое должно быть ссылкой, но вести в разные места:
 * набор открывается в этом же редакторе, материал — своей карточкой в базе.
 *
 * Вложенность бывает многоуровневой: набор ссылается на набор, тот — ещё на
 * один. Переход рекурсивный, поэтому глубина не ограничена.
 *
 * @param {Object} r — строка состава из getFurnSetDetail
 * @returns {Array<Node|string>} узлы для ячейки
 */
function furnRowName(r) {
  const nested = r.nested ?? null;
  const item = r.item ?? null;

  // Вложенный набор: имя — ссылка на его состав, под ним артикул и размер.
  if (nested) {
    const sub = [`${nested.rowsCount} дет.`];
    if (nested.code) sub.unshift(nested.code);
    return [
      furnLink(nested.name, nested.ref ?? r.nom_ref, { title: 'Открыть вложенный набор' }),
      el('div', { class: 'muted small' }, sub.join(' · ')),
    ];
  }

  // Одиночный материал: имя — ссылка на карточку в базе материалов.
  if (item) {
    const name = item.name;
    const code = item.code ? el('div', { class: 'muted small' }, item.code) : null;
    return [
      item.id
        ? materialLink(name, item.id)
        : name,
      code,
    ];
  }

  // Ссылка не расшифровалась: показываем как есть, чтобы строка не пропала.
  const raw = r.nom_ref ? `⚠ ${String(r.nom_ref).slice(0, 8)}` : '—';
  return [raw];
}

/**
 * Открыть набор фурнитуры из другого раздела приложения.
 *
 * Нужно спецификации фурнитуры в конструкторе: там видно, из какого набора
 * взяты детали, и по клику должно открываться его содержимое — то есть
 * переход в «Материалы → Фурнитура» на нужном наборе.
 *
 * @param {string} ref — ref набора
 */
async function openFurnSetInCatalog(ref) {
  if (!ref) return;
  switchTab('catalog');
  // initMaterialsTab() переключает вкладку на «Материалы» асинхронно, после
  // загрузки метаданных. Дожидаемся её, иначе она перебьёт наш переход на
  // «Фурнитуру» — и пользователь увидит список материалов вместо набора.
  await loadMatMeta();
  switchMatTab('furn');
  try {
    await loadFurnNodes();
    await loadFurnDetail(ref);
  } catch (e) {
    toast(e.message, true);
  }
}

/**
 * Открыть карточку материала в базе материалов.
 *
 * В составе фурнитуры строки двух видов: вложенный набор (ссылка ведёт в
 * набор) и одиночная деталь (ссылка ведёт в её карточку). Карточка — это
 * форма материала на вкладке «Материалы», где видны цена, единица и
 * характеристики.
 *
 * Материал запрашиваем по id точечно: полный список весит больше мегабайта,
 * и выгружать его ради одной позиции незачем.
 *
 * @param {string} itemId — id материала (mat_items.id)
 */
async function openItemCard(itemId) {
  if (!itemId) return;
  try {
    const data = await api('/api/materials/items/' + encodeURIComponent(itemId));
    switchTab('catalog');
    await loadMatMeta();
    switchMatTab('items');
    // Список нужен, чтобы форма открылась на фоне привычного экрана, а не
    // на пустом месте. Ошибку списка не считаем фатальной: карточка важнее.
    await loadItemList().catch(() => {});
    await openItemForm(data.item);
    $('#item-form-wrap')?.scrollIntoView({ block: 'start' });
  } catch (e) {
    toast(e.message, true);
  }
}

/** Правая колонка: заголовок, пресеты, состав. */
function renderFurnDetail() {
  const box = $('#furn-detail');
  if (!box) return;
  const d = furnState.detail;
  if (!d) {
    box.replaceChildren(el('p', { class: 'muted' }, 'Выберите набор слева.'));
    return;
  }
  const set = d.set;
  const frag = document.createDocumentFragment();

  // Путь до узла: в списке слева видны только папки и корневые узлы, поэтому
  // из карточки набора нужно уметь вернуться в его папку, не разыскивая её.
  const byRef = new Map(furnState.nodes.map((n) => [n.ref, n]));
  const trail = [];
  let parent = set.parent_ref ? byRef.get(set.parent_ref) : null;
  while (parent && trail.length < 8) {
    trail.unshift(parent);
    parent = parent.parent_ref ? byRef.get(parent.parent_ref) : null;
  }
  if (trail.length) {
    const crumbs = [];
    for (const p of trail) {
      crumbs.push(furnLink(p.name, p.ref, { cls: 'furn-trail-link', title: 'Открыть папку' }));
      crumbs.push(el('span', { class: 'furn-trail-sep' }, '/'));
    }
    frag.append(el('div', { class: 'furn-trail' }, ...crumbs, el('span', {}, set.name)));
  }

  frag.append(el('h3', { class: 'furn-title' }, set.name));
  const meta = [];
  if (set.code) meta.push(`артикул ${set.code}`);
  if (set.system_name) meta.push(set.system_name);
  if (set.open_type) meta.push(set.open_type);
  if (set.flap_weight_max) meta.push(`до ${set.flap_weight_max} кг`);
  if (meta.length) frag.append(el('p', { class: 'muted' }, meta.join(' · ')));

  // Действия с узлом: перенос в другую папку и удаление. Каталог правится
  // целиком, поэтому у любого узла (папки, набора, пресета) есть удаление;
  // переносить можно наборы и пресеты — папки задаются при создании.
  const actions = el('div', { class: 'furn-node-actions' });
  if (!set.is_folder) {
    const folderSel = furnFolderSelect(set.parent_ref ?? null);
    folderSel.title = 'Перенести в папку';
    folderSel.addEventListener('change', () => moveFurnNodeTo(set, folderSel.value));
    actions.append(el('label', { class: 'furn-move' },
      el('span', { class: 'muted small' }, 'Папка:'), folderSel));
  }
  actions.append(el('button', {
    class: 'ghost mini danger',
    type: 'button',
    title: set.is_folder ? 'Удалить папку' : set.is_set ? 'Удалить набор' : 'Удалить пресет',
    onclick: () => deleteFurnNodeFromBase(set),
  },
  furnTrashIcon(),
  el('span', {}, set.is_folder ? 'Удалить папку' : set.is_set ? 'Удалить набор' : 'Удалить пресет')));
  frag.append(actions);

  // Системы, в которых применяется узел. Один и тот же комплект может
  // работать в нескольких системах, поэтому это галочки. Сохраняются сразу:
  // отдельной кнопки «сохранить системы» тут не нужно — их немного.
  if (systemCache.length) {
    const own = new Set((set.systems ?? []).map((x) => x.id));
    const checks = systemCache.map((sys) => ({
      id: sys.id,
      input: el('input', { type: 'checkbox', ...(own.has(sys.id) ? { checked: 'checked' } : {}) }),
      name: sys.name,
    }));
    const save = el('button', {
      class: 'ghost mini',
      type: 'button',
      onclick: async () => {
        try {
          const ids = checks.filter((c) => c.input.checked).map((c) => c.id);
          await api(`/api/furniture/nodes/${encodeURIComponent(set.ref)}/systems`, {
            method: 'PUT', body: { systems: ids },
          });
          toast(`Системы фурнитуры «${set.name}» сохранены`);
          await loadFurnNodes();
        } catch (e) {
          toast(e.message, true);
        }
      },
    }, 'Сохранить системы');
    frag.append(el('div', { class: 'furn-systems' },
      el('span', { class: 'furn-systems-title' }, 'Системы:'),
      ...checks.map(({ input, name }) => el('label', { class: 'mat-check' }, input, ' ' + name)),
      save,
    ));
  }

  // Папка — это раздел каталога, а не набор: у неё нет состава и ссылаться
  // на неё из пресета нельзя. Показываем её содержимое, чтобы было понятно,
  // что внутри.
  if (set.is_folder) {
    const kids = furnState.nodes.filter((n) => n.parent_ref === set.ref);
    const childFolders = kids.filter((n) => n.is_folder);
    const childNodes = kids.filter((n) => !n.is_folder);
    frag.append(el('p', { class: 'muted' },
      `Раздел каталога. Внутри: папок ${childFolders.length}, наборов и пресетов ${childNodes.length}.`));
    if (childFolders.length) {
      frag.append(el('div', { class: 'furn-kids' },
        ...childFolders.map((n) => furnLink(`📁 ${n.name}`, n.ref, { title: 'Открыть папку' }))));
    }
    if (childNodes.length) {
      frag.append(el('div', { class: 'furn-kids' },
        ...childNodes.map((n) => furnLink(
          n.is_set ? `${n.name} — ${n.rows_count} дет.` : n.name, n.ref,
          { title: n.is_set ? 'Открыть состав набора' : 'Открыть пресет' },
        ))));
    }
    if (!kids.length) {
      frag.append(el('p', { class: 'muted' }, 'Папка пуста: наборы и пресеты можно перенести сюда из их карточек.'));
    }
    box.replaceChildren(frag);
    return;
  }

  // Пресет: своего состава не имеет, только ссылку на набор
  if (!set.is_set) {
    frag.append(el('h4', { class: 'furn-sub' }, 'Набор для этого пресета'));
    frag.append(el('p', { class: 'muted' },
      'Пресет ставится на створку в конструкторе и задаёт тип открывания. '
      + 'Состав берётся из набора, выбранного ниже.'));

    // Набор, на который ссылается пресет, — ссылка: по клику открывается его
    // состав. Без неё приходилось искать набор в списке слева вручную, хотя
    // именно его состав и определяет, что попадёт в заказ.
    const linked = set.furn_set_ref
      ? furnState.nodes.find((n) => n.ref === set.furn_set_ref) ?? null
      : null;
    if (set.furn_set_ref) {
      const label = linked
        ? `${linked.name} — ${linked.rows_count} дет.`
        : set.furn_set_ref;
      frag.append(el('div', { class: 'prop-row' },
        el('span', { class: 'prop-key' }, 'Текущий набор'),
        furnLink(label, set.furn_set_ref, { title: 'Открыть состав набора' })));
    }

    const setSel = el('select', { class: 'furn-inp', id: 'furn-preset-set' });
    setSel.append(el('option', { value: '' }, '— не задан —'));
    for (const n of furnState.nodes.filter((x) => x.is_set)) {
      const o = el('option', { value: n.ref }, `${n.name} (${n.rows_count} дет.)`);
      if (set.furn_set_ref === n.ref) o.selected = true;
      setSel.append(o);
    }
    frag.append(setSel);
    frag.append(el('div', { class: 'actions' },
      el('button', { class: 'primary', onclick: () => linkPreset(set.ref, setSel.value) }, 'Сохранить связь'),
    ));
    if (!set.furn_set_ref) {
      frag.append(el('p', { class: 'furn-usage warn' },
        'Набор не задан — при расчёте этот пресет даст предупреждение furn_set_missing.'));
    }

    // ─── Допуски створки ───
    //
    // Здесь же, где задаётся максимальный вес: и то и другое — ограничение
    // пресета, и в расчёте они проверяются вместе. Размеры задаются по осям
    // (ширина и высота), а не по четырём сторонам: нижняя и верхняя меряются
    // шириной, правая и левая — высотой, и пользователю важны именно две
    // величины.
    frag.append(el('h4', { class: 'furn-sub' }, 'Допуски створки'));
    frag.append(el('p', { class: 'muted small' },
      'Створка больше этих размеров или тяжелее предела — конструктор покажет '
      + 'ошибку. Пустое поле — без ограничения. Ширина и высота меряются по '
      + 'проёму створки, вес — по расчётной массе.'));

    const lim = d.limits || { width: { min: 0, max: Infinity }, height: { min: 0, max: Infinity } };
    const numOrEmpty = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? String(v) : '');
    const limitInput = (id, value, placeholder) => el('input', {
      type: 'number', id, class: 'furn-inp', min: '0', step: '1',
      value: numOrEmpty(value), placeholder,
    });

    const weightInp = el('input', {
      type: 'number', id: 'furn-limit-weight', class: 'furn-inp', min: '0', step: '1',
      value: numOrEmpty(set.flap_weight_max), placeholder: 'без ограничения',
    });

    frag.append(el('div', { class: 'furn-add' },
      el('label', {}, 'Максимальный вес, кг', weightInp),
      el('label', {}, 'Ширина от, мм', limitInput('furn-limit-w-min', lim.width?.min, '0')),
      el('label', {}, 'Ширина до, мм', limitInput('furn-limit-w-max', lim.width?.max, '∞')),
      el('label', {}, 'Высота от, мм', limitInput('furn-limit-h-min', lim.height?.min, '0')),
      el('label', {}, 'Высота до, мм', limitInput('furn-limit-h-max', lim.height?.max, '∞')),
    ));
    frag.append(el('div', { class: 'actions' },
      el('button', { class: 'primary', onclick: () => saveFurnPresetLimits() }, 'Сохранить допуски'),
    ));

    box.replaceChildren(frag);
    return;
  }

  // Пресеты, которые ссылаются на этот набор: видно, где правка отзовётся.
  // Имена — ссылки: по клику открывается пресет, из которого можно перейти
  // к его набору. Так связь «пресет ↔ набор» просматривается в обе стороны.
  if (d.presets.length) {
    const usage = el('p', { class: 'furn-usage' }, 'Используется в пресетах: ');
    d.presets.forEach((p, i) => {
      if (i > 0) usage.append(', ');
      usage.append(furnLink(p.name, p.ref, { title: 'Открыть пресет' }));
    });
    frag.append(usage);
  }

  // Наборы, в СОСТАВ которых входит этот набор.
  //
  // Набор попадает в расчёт не только через пресет: он бывает вложенным, и
  // тогда его разворачивает родительский набор, на который ссылается пресет.
  // Такой набор тоже используется — предупреждать о нём нельзя.
  const usedInSets = d.usedInSets ?? [];
  if (usedInSets.length) {
    const usage = el('p', { class: 'furn-usage' }, 'Входит в наборы: ');
    usedInSets.forEach((s, i) => {
      if (i > 0) usage.append(', ');
      usage.append(furnLink(s.name, s.ref, { title: 'Открыть набор' }));
    });
    frag.append(usage);
  }

  // Ни пресета, ни родительского набора — набор действительно нигде не
  // участвует, и правка его состава ни на что не повлияет.
  if (!d.presets.length && !usedInSets.length) {
    frag.append(el('p', { class: 'furn-usage warn' },
      'На этот набор не ссылается ни один пресет и он не входит ни в один '
      + 'другой набор — в расчёт он не попадёт.'));
  }

  // ─── Состав ───
  frag.append(el('h4', { class: 'furn-sub' }, `Состав: ${d.rows.length} строк`));

  // Что такое «Место» — главное, что здесь непонятно без объяснения.
  frag.append(el('p', { class: 'muted small' },
    'Место — это узел установки в комплекте: одна основная деталь и её спутники '
    + '(шурупы, ответные планки, соединители). В одном месте лежит одна основная '
    + 'деталь и сколько угодно спутников. Условие по размеру — при какой длине '
    + 'стороны ставится деталь: сторона 1 и 3 меряются шириной, 2 и 4 — высотой. '
    + 'Пустое условие — деталь ставится всегда.'));

  // Названия сторон для условия: меряется длина стороны, поэтому подписано,
  // чем именно — шириной или высотой.
  const SIDE_MEASURE = { 1: 'низ · ширина', 2: 'право · высота', 3: 'верх · ширина', 4: 'лево · высота' };
  const rangeText = (r) => {
    const lo = Number(r.lmin) || 0;
    const hi = Number(r.lmax) || 0;
    const span = hi > 0 ? `${lo}…${hi}` : lo > 0 ? `от ${lo}` : 'без ограничения';
    return `${SIDE_MEASURE[r.side] ?? 'сторона ' + r.side}: ${span} мм`;
  };

  // ─── Группировка по местам ───
  //
  // Место (elm) — узел установки: основная деталь (dop = 0) и спутники
  // (dop > 0). Без группировки таблица читается плоским списком, и
  // непонятно, почему у деталей одинаковый номер места.
  const byElm = new Map();
  for (const r of d.rows) {
    if (!byElm.has(r.elm)) byElm.set(r.elm, []);
    byElm.get(r.elm).push(r);
  }
  const elms = [...byElm.keys()].sort((a, b) => a - b);

  /** Селектор материала детали — общий для формы нового места и формы в место. */
  const partSelect = (id) => {
    const sel = el('select', { class: 'furn-inp', id });
    sel.append(el('option', { value: '' }, '— выберите материал —'));
    for (const p of furnState.parts) {
      sel.append(el('option', { value: p.ref }, `${p.name} (${p.code || '—'})`));
    }
    return sel;
  };

  /** Поля условия по размеру — общие для обеих форм добавления. */
  const conditionFields = (suffix) => [
    el('label', {}, 'Условие: сторона', (() => {
      const s = el('select', { id: `furn-add-side-${suffix}`, class: 'furn-inp' });
      s.append(el('option', { value: '0' }, '— без условия —'));
      for (const [v, t] of Object.entries(SIDE_MEASURE)) s.append(el('option', { value: v }, t));
      return s;
    })()),
    el('label', {}, 'от, мм', el('input', { type: 'number', id: `furn-add-lmin-${suffix}`, value: 0, step: '1', class: 'furn-inp' })),
    el('label', {}, 'до, мм', el('input', { type: 'number', id: `furn-add-lmax-${suffix}`, value: 0, step: '1', class: 'furn-inp' })),
  ];

  const table = el('table', { class: 'data furn-table furn-places' });
  table.append(el('tr', {},
    el('th', {}, 'В месте'),
    el('th', {}, 'Деталь'),
    el('th', { class: 'num' }, 'Кол-во'),
    el('th', {}, 'Условие по размеру'),
    el('th', { class: 'num' }, 'Вес от'),
    el('th', { class: 'num' }, 'Вес до'),
    el('th', {}, '')));

  for (const elm of elms) {
    const list = byElm.get(elm).slice().sort((a, b) => Number(a.dop) - Number(b.dop));
    const base = list.find((r) => Number(r.dop) === 0) ?? list[0];
    const baseName = base?.item?.name ?? base?.nested?.name ?? '';
    const isAdding = furnState.addIntoElm === elm;

    // ─── Заголовок места ───
    table.append(el('tr', { class: 'furn-place-row' },
      el('td', { colspan: 7 },
        el('div', { class: 'furn-place-head' },
          el('span', { class: 'furn-place-title' }, `Место ${elm}`),
          baseName ? el('span', { class: 'furn-place-base', title: baseName }, baseName) : null,
          el('span', { class: 'furn-place-count' }, `${list.length} дет.`),
          el('button', {
            class: 'ghost small',
            title: `Добавить деталь в место ${elm}`,
            onclick: () => {
              furnState.addIntoElm = isAdding ? null : elm;
              furnState.editingRowId = null;
              renderFurnDetail();
            },
          }, isAdding ? 'Отмена' : '+ деталь'),
          el('button', {
            class: 'ghost small danger',
            title: `Удалить все детали места ${elm}`,
            onclick: () => removeFurnPlace(elm),
          }, 'Удалить место'),
        ))));

    // ─── Форма «добавить деталь в это место» ───
    if (isAdding) {
      table.append(el('tr', { class: 'furn-place-add' },
        el('td', { colspan: 7 },
          el('div', { class: 'furn-add' },
            el('label', {}, 'Деталь', partSelect(`furn-add-part-${elm}`)),
            el('label', {}, 'Кол-во', el('input', { type: 'number', id: `furn-add-qty-${elm}`, value: 1, step: '0.01', class: 'furn-inp' })),
            ...conditionFields(elm),
            el('label', {}, 'Вес от', el('input', { type: 'number', id: `furn-add-wmin-${elm}`, value: 0, class: 'furn-inp' })),
            el('label', {}, 'Вес до', el('input', { type: 'number', id: `furn-add-wmax-${elm}`, value: 0, class: 'furn-inp' })),
            el('button', { class: 'primary small', onclick: () => addFurnRowIntoPlace(elm) }, 'Добавить'),
          ))));
    }

    // ─── Детали места ───
    for (const r of list) {
      const name = r.item?.name ?? r.nested?.name ?? (r.nom_ref ? `⚠ ${r.nom_ref.slice(0, 8)}` : '—');
      const restr = Array.isArray(r.restrictions) ? r.restrictions : [];
      // Роль в месте: основная деталь или спутник с номером добавки.
      const role = Number(r.dop) === 0
        ? 'основная'
        : `+${r.dop}`;
      const tr = el('tr', { class: Number(r.dop) === 0 ? 'furn-base-row' : 'furn-dop-row' });
      if (furnState.editingRowId === r.id) {
        // Место и добавку можно менять — так деталь переносится в другое место.
        tr.append(el('td', { class: 'furn-role-edit' },
          el('input', { type: 'number', value: r.elm, min: 1, class: 'furn-inp', 'data-f': 'elm', title: 'Место' }),
          el('input', { type: 'number', value: r.dop, min: 0, class: 'furn-inp', 'data-f': 'dop', title: 'Добавка' }),
        ));
        tr.append(el('td', {}, name));
        tr.append(el('td', {}, el('input', { type: 'number', value: r.quantity, class: 'furn-inp', 'data-f': 'quantity', step: '0.01' })));
        // Условие правится тут же: сторона и границы длины
        const cond = el('td', { class: 'furn-cond' });
        if (!restr.length) {
          cond.append(el('span', { class: 'muted small' }, 'без ограничения'));
        }
        for (const x of restr) {
          const sideSel = el('select', { class: 'furn-inp', 'data-restr-side': String(x.id) });
          for (const [v, t] of Object.entries(SIDE_MEASURE)) {
            const o = el('option', { value: v }, t);
            if (String(x.side) === v) o.selected = true;
            sideSel.append(o);
          }
          cond.append(el('div', { class: 'furn-cond-row' },
            sideSel,
            el('input', { type: 'number', value: x.lmin, class: 'furn-inp', 'data-restr-min': String(x.id), placeholder: 'от', step: '1' }),
            el('span', { class: 'muted' }, '…'),
            el('input', { type: 'number', value: x.lmax, class: 'furn-inp', 'data-restr-max': String(x.id), placeholder: 'до', step: '1' }),
            el('button', { class: 'icon-btn danger', title: 'Убрать условие', onclick: () => removeFurnRestriction(x.id) }, '✕'),
          ));
        }
        // Добавить условие на ещё одну сторону
        cond.append(el('div', { class: 'furn-cond-row' },
          (() => {
            const s = el('select', { id: `furn-new-restr-side-${r.id}`, class: 'furn-inp' });
            for (const [v, t] of Object.entries(SIDE_MEASURE)) s.append(el('option', { value: v }, t));
            return s;
          })(),
          el('input', { type: 'number', id: `furn-new-restr-min-${r.id}`, class: 'furn-inp', placeholder: 'от', step: '1' }),
          el('span', { class: 'muted' }, '…'),
          el('input', { type: 'number', id: `furn-new-restr-max-${r.id}`, class: 'furn-inp', placeholder: 'до', step: '1' }),
          el('button', { class: 'icon-btn', title: 'Добавить условие', onclick: () => addFurnRestriction(r.id) }, '+'),
        ));
        tr.append(cond);
        tr.append(el('td', {}, el('input', { type: 'number', value: r.flap_weight_min, class: 'furn-inp', 'data-f': 'flap_weight_min', step: '1' })));
        tr.append(el('td', {}, el('input', { type: 'number', value: r.flap_weight_max, class: 'furn-inp', 'data-f': 'flap_weight_max', step: '1' })));
        tr.append(el('td', { class: 'row-actions' },
          el('button', { class: 'primary small', onclick: () => saveFurnRow(r.id) }, 'Сохранить'),
          el('button', { class: 'ghost small', onclick: () => { furnState.editingRowId = null; renderFurnDetail(); } }, 'Отмена'),
        ));
      } else {
        tr.append(el('td', { class: 'furn-role' }, role));
        // Деталь — ссылка: вложенный набор открывается своим составом,
        // одиночный материал — карточкой в базе материалов.
        tr.append(el('td', {}, ...furnRowName(r)));
        tr.append(el('td', { class: 'num' }, String(r.quantity)));
        tr.append(el('td', { class: 'furn-cond' },
          restr.length
            ? restr.map((x) => el('div', { class: 'furn-cond-text' }, rangeText(x)))
            : el('span', { class: 'muted small' }, 'всегда')));
        tr.append(el('td', { class: 'num' }, r.flap_weight_min ? String(r.flap_weight_min) : '—'));
        tr.append(el('td', { class: 'num' }, r.flap_weight_max ? String(r.flap_weight_max) : '—'));
        tr.append(el('td', { class: 'row-actions' },
          el('button', { class: 'icon-btn', title: 'Изменить деталь', onclick: () => { furnState.editingRowId = r.id; furnState.addIntoElm = null; renderFurnDetail(); } }, '✎'),
          el('button', { class: 'icon-btn danger', title: 'Удалить деталь из места', onclick: () => removeFurnRow(r.id) }, '✕'),
        ));
      }
      table.append(tr);
    }
  }
  frag.append(table);

  // ─── Новое место ───
  //
  // Номер места не спрашиваем: он назначается сам (следующий свободный).
  // Спрашивать число имело смысл, только когда местом называли строку, — а
  // это узел, и его номер пользователю ничего не даёт.
  frag.append(el('h4', { class: 'furn-sub' }, 'Новое место'));
  frag.append(el('p', { class: 'muted small' },
    'Создаёт новое место: основную деталь и, если нужно, условие по размеру. '
    + 'Номер места назначится сам — следующий свободный.'));
  frag.append(el('div', { class: 'furn-add' },
    el('label', {}, 'Деталь', partSelect('furn-new-part')),
    el('label', {}, 'Кол-во', el('input', { type: 'number', id: 'furn-new-qty', value: 1, step: '0.01', class: 'furn-inp' })),
    ...conditionFields('new'),
    el('label', {}, 'Вес от', el('input', { type: 'number', id: 'furn-new-wmin', value: 0, class: 'furn-inp' })),
    el('label', {}, 'Вес до', el('input', { type: 'number', id: 'furn-new-wmax', value: 0, class: 'furn-inp' })),
  ));
  frag.append(el('div', { class: 'actions' },
    el('button', { class: 'primary', onclick: () => addFurnRow() }, '+ Создать место'),
  ));

  box.replaceChildren(frag);
}

/** Собрать значения из полей редактируемой строки. */
function readRowInputs() {
  const out = {};
  for (const inp of document.querySelectorAll('#furn-detail .furn-inp[data-f]')) {
    out[inp.dataset.f] = inp.value;
  }
  return out;
}

async function saveFurnRow(id) {
  try {
    // Количество и пороги веса — поля строки
    await api('/api/furniture/rows/' + id, { method: 'PATCH', body: readRowInputs() });

    // Условия по размеру правятся отдельными запросами: у строки их может
    // быть несколько (по одному на сторону), и каждое — своя запись.
    for (const inp of document.querySelectorAll('#furn-detail [data-restr-side]')) {
      const restrId = inp.dataset.restrSide;
      const min = document.querySelector(`#furn-detail [data-restr-min="${restrId}"]`)?.value;
      const max = document.querySelector(`#furn-detail [data-restr-max="${restrId}"]`)?.value;
      await api('/api/furniture/restrictions/' + restrId, {
        method: 'PATCH',
        body: { side: Number(inp.value), lmin: Number(min) || 0, lmax: Number(max) || 0 },
      });
    }

    furnState.editingRowId = null;
    await loadFurnDetail(furnState.currentRef);
    toast('Строка состава сохранена');
  } catch (e) { toast(e.message, true); }
}

/** Добавить условие по размеру к строке состава. */
async function addFurnRestriction(rowId) {
  const side = Number(document.querySelector(`#furn-new-restr-side-${rowId}`)?.value) || 1;
  const lmin = Number(document.querySelector(`#furn-new-restr-min-${rowId}`)?.value) || 0;
  const lmax = Number(document.querySelector(`#furn-new-restr-max-${rowId}`)?.value) || 0;
  try {
    await api(`/api/furniture/rows/${rowId}/restrictions`, {
      method: 'POST', body: { side, lmin, lmax },
    });
    await loadFurnDetail(furnState.currentRef);
    toast('Условие по размеру добавлено');
  } catch (e) { toast(e.message, true); }
}

/** Убрать условие: деталь станет ставиться всегда. */
async function removeFurnRestriction(id) {
  if (!confirm('Убрать условие по размеру? Деталь будет ставиться при любой длине стороны.')) return;
  try {
    await api('/api/furniture/restrictions/' + id, { method: 'DELETE' });
    await loadFurnDetail(furnState.currentRef);
    toast('Условие убрано');
  } catch (e) { toast(e.message, true); }
}

async function removeFurnRow(id) {
  if (!confirm('Удалить эту деталь из состава?')) return;
  try {
    await api('/api/furniture/rows/' + id, { method: 'DELETE' });
    await loadFurnDetail(furnState.currentRef);
    toast('Деталь убрана из состава');
  } catch (e) { toast(e.message, true); }
}

/**
 * Создать НОВОЕ место: основную деталь с необязательным условием по размеру.
 *
 * Номер места не передаём — сервер назначает следующий свободный. Так
 * «создать место» не требует от пользователя знать внутреннюю нумерацию.
 */
async function addFurnRow() {
  const nom = $('#furn-new-part')?.value;
  if (!nom) { toast('Выберите материал детали', true); return; }
  try {
    const created = await api(`/api/furniture/sets/${encodeURIComponent(furnState.currentRef)}/rows`, {
      method: 'POST',
      body: {
        // elm не передаём: это новое место, номер назначит сервер
        nom_ref: nom,
        quantity: Number($('#furn-new-qty')?.value) || 1,
        flap_weight_min: Number($('#furn-new-wmin')?.value) || 0,
        flap_weight_max: Number($('#furn-new-wmax')?.value) || 0,
      },
    });

    // Условие по размеру — отдельной записью, уже после появления строки
    const side = Number($('#furn-add-side-new')?.value) || 0;
    if (side > 0 && created?.id) {
      await api(`/api/furniture/rows/${created.id}/restrictions`, {
        method: 'POST',
        body: {
          side,
          lmin: Number($('#furn-add-lmin-new')?.value) || 0,
          lmax: Number($('#furn-add-lmax-new')?.value) || 0,
        },
      });
    }

    await loadFurnDetail(furnState.currentRef);
    toast(`Создано место ${created?.elm ?? ''}`.trim());
  } catch (e) { toast(e.message, true); }
}

/**
 * Добавить деталь в СУЩЕСТВУЮЩЕЕ место — спутник к основной детали.
 *
 * Добавку (dop) не передаём: сервер берёт следующий свободный номер в этом
 * месте. Иначе «добавить деталь в место» создавало бы дубль (место, добавка),
 * и расчёт задваивал бы деталь.
 *
 * @param {number} elm — номер места
 */
async function addFurnRowIntoPlace(elm) {
  const nom = document.querySelector(`#furn-add-part-${elm}`)?.value;
  if (!nom) { toast('Выберите материал детали', true); return; }
  try {
    const created = await api(`/api/furniture/sets/${encodeURIComponent(furnState.currentRef)}/rows`, {
      method: 'POST',
      body: {
        elm: Number(elm),
        // dop не передаём: сервер возьмёт следующий свободный
        nom_ref: nom,
        quantity: Number(document.querySelector(`#furn-add-qty-${elm}`)?.value) || 1,
        flap_weight_min: Number(document.querySelector(`#furn-add-wmin-${elm}`)?.value) || 0,
        flap_weight_max: Number(document.querySelector(`#furn-add-wmax-${elm}`)?.value) || 0,
      },
    });

    const side = Number(document.querySelector(`#furn-add-side-${elm}`)?.value) || 0;
    if (side > 0 && created?.id) {
      await api(`/api/furniture/rows/${created.id}/restrictions`, {
        method: 'POST',
        body: {
          side,
          lmin: Number(document.querySelector(`#furn-add-lmin-${elm}`)?.value) || 0,
          lmax: Number(document.querySelector(`#furn-add-lmax-${elm}`)?.value) || 0,
        },
      });
    }

    furnState.addIntoElm = null;
    await loadFurnDetail(furnState.currentRef);
    toast(`Деталь добавлена в место ${elm}`);
  } catch (e) { toast(e.message, true); }
}

/**
 * Удалить место целиком: основную деталь и все спутники.
 *
 * Построчное удаление спутников неудобно: их бывает до четырёх, и легко
 * забыть один. Сервер удаляет и условия по размеру — иначе они остались бы
 * записями без строк.
 *
 * @param {number} elm
 */
async function removeFurnPlace(elm) {
  const rows = (furnState.detail?.rows ?? []).filter((r) => Number(r.elm) === Number(elm));
  const base = rows.find((r) => Number(r.dop) === 0) ?? rows[0];
  const baseName = base?.item?.name ?? base?.nested?.name ?? '';
  const what = baseName ? `«${baseName}» и спутники` : 'все детали';
  if (!confirm(`Удалить место ${elm} целиком?\n\nБудут удалены ${what} — всего ${rows.length} строк.`)) return;
  try {
    await api(`/api/furniture/sets/${encodeURIComponent(furnState.currentRef)}/places/${elm}`, { method: 'DELETE' });
    await loadFurnDetail(furnState.currentRef);
    toast(`Место ${elm} удалено`);
  } catch (e) { toast(e.message, true); }
}

/**
 * Сохранить допуски створки у пресета: максимальный вес и диапазоны ширины
 * и высоты.
 *
 * Пустое поле означает «без ограничения»: для веса это null, для размеров —
 * 0 в соответствующей границе. Так в базе не появляется выдуманных чисел,
 * и расчёт понимает, что предел не задан.
 */
async function saveFurnPresetLimits() {
  const ref = furnState.currentRef;
  if (!ref) return;
  const val = (id) => {
    const raw = document.querySelector(id)?.value;
    return raw === '' || raw == null ? 0 : Number(raw) || 0;
  };
  const body = {
    flap_weight_max: val('#furn-limit-weight') || null,
    width: { min: val('#furn-limit-w-min'), max: val('#furn-limit-w-max') },
    height: { min: val('#furn-limit-h-min'), max: val('#furn-limit-h-max') },
  };
  // Минимум больше максимума — сервер отклонит, но понятнее сказать сразу.
  for (const [axis, label] of [['width', 'ширина'], ['height', 'высота']]) {
    const a = body[axis];
    if (a.min > 0 && a.max > 0 && a.min > a.max) {
      toast(`${label}: минимум ${a.min} больше максимума ${a.max}`, true);
      return;
    }
  }
  try {
    await api(`/api/furniture/presets/${encodeURIComponent(ref)}`, { method: 'PATCH', body });
    await loadFurnDetail(ref);
    toast('Допуски сохранены');
  } catch (e) { toast(e.message, true); }
}

async function linkPreset(presetRef, setRef) {
  try {
    await api('/api/furniture/presets/' + encodeURIComponent(presetRef), {
      method: 'PATCH', body: { furn_set_ref: setRef || null },
    });
    // Пресеты могли измениться — перечитываем список для конструктора
    const presets = await api('/api/furniture/presets');
    state.furnPresets = presets.presets ?? [];
    await loadFurnNodes();
    toast('Связь пресета с набором сохранена');
  } catch (e) { toast(e.message, true); }
}
