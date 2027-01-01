/**
 * Отчёт «Чертежи рамы и створок».
 *
 * Для каждой позиции заказа, где есть сохранённая схема изделия, печатается:
 *   • в одном ряду — контурные чертежи рамы и всех створок: габариты,
 *     проём, импосты, контур стекла и видимые стыки деталей в углах
 *     (по правилу соединения углов системы);
 *   • под ними — одна общая спецификация изделия: элементы рамы и каждой
 *     створки (название из базы, количество, длина) и материалы из
 *     спецификаций этих элементов, разделённые заголовками «Рама · …»,
 *     «Створка · …».
 *   Алюминиевые накладки в эти таблицы не входят — у них свой вариант
 *   отчёта («Чертежи накладок»), где накладки и их материалы идут
 *   отдельными разделами.
 *
 * Геометрия считается тем же движком, что и в конструкторе: сначала
 * применяются настройки конструктива системы позиции, затем buildGeometry.
 * Длины элементов берутся из фактической геометрии (с учётом угловых
 * соединений), а не пересчитываются «на глаз» по габариту.
 *
 * Материалы из спецификаций элементов считаются тем же buildElementSpecLines,
 * что и в заказе, но по отдельной группе деталей: рама, конкретная створка.
 * Поэтому в отчёт попадают именно те материалы, которые относятся к этой
 * детали, а не общий агрегат по изделию.
 *
 * Варианты того же отчёта: «в цвете» (colored) — профили залиты цветом
 * «изнутри», и «Чертежи накладок» (onlays) — на листе остаются только
 * алюминиевые накладки рамы, створок и импостов (деревянные профили,
 * импосты и стекло скрыты): они заливаются цветом «снаружи» (RAL),
 * размеры — габариты и цепочки — считаются по длинам накладок и совпадают
 * с их длинами в таблице, а таблица содержит только накладки и материалы.
 */

import {
  buildGeometry, cornerOptions, CORNER_JOINTS, ringPolysForJoint,
  resolvePalette,
  PROFILE_WIDTHS,
} from '../core/schemaBuilder.js';
import { buildElementSpecLines } from '../core/elementSpec.js';
import { applyConstructiveFromDb } from '../store/constructive.js';
import { getConstructive, resolveSystemId, getSystem } from '../store/systems.js';
import { listSpecRulesForOrder } from '../store/db.js';
import { listUnits } from '../store/materials.js';
import { PdfDocument, INK, MARGIN, PAGE_W, PAGE_H, fitText } from './pdfCore.js';

// ─── Константы страницы ────────────────────────────────────────────────

// Толщина контуров элементов (кольца профилей, импосты, стекло, накладки):
// 0.2 пт — тонкая волосяная линия; единая во всех вариантах отчёта: ч/б,
// цветном и накладках; заливки цвета и размерные линии не трогаем.
const CONTOUR_PT = 0.2;

const LEFT = MARGIN;
const WIDTH = PAGE_W - 2 * MARGIN;
const PAD = 12;
const INNER_X = LEFT + PAD;
const INNER_W = WIDTH - 2 * PAD;
const ROW_H = 13;
/** Верх страницы, начало колонтитула и нижняя граница контента. */
const PAGE_TOP = PAGE_H - 28;
const FOOTER_Y = 22;
/** Ниже этой линии контент не рисуем: там колонтитул. */
const BOTTOM = 34;
/** Максимальная высота чертежа при данном числе колонок в ряду. */
const DRAW_CAPS = { 1: 220, 2: 190, 3: 175, 4: 150, 5: 130, 6: 115, 7: 105 };
/**
 * Минимальная высота самого маленького чертежа (в pt) при общем масштабе.
 * Если в один ряд при общем масштабе чертежи получаются мельче, они
 * переносятся друг под друга (рама отдельным рядом, створки ниже).
 */
const MIN_SHARED_DRAW = 70;
/**
 * Сколько занимает заголовок позиции вместе с зазором под разделительной
 * линией. Зазор нужен, чтобы заголовки чертежей «Рама» / «Створка» не
 * налезали на линию: их верхняя часть поднимается над базовой линией на
 * ~7 pt.
 */
const ITEM_HEAD_H = 20;

const PROFILE_GROUP_LABEL = { 'Рама': 'Профиль рамы', 'Створка': 'Профиль створки', 'Импост': 'Импост' };
const ONLAY_GROUP_LABEL = {
  frame: 'Накладка рамы', sash: 'Накладка створки', impost: 'Накладка импоста', 'erker-onlay': 'Накладка эркера',
};

/**
 * Колонки общей спецификации. Сумма ширин = INNER_W.
 * «Деталь» — рама или створка (у нескольких створок — с номером по порядку).
 */
const COLS = [
  { key: 'detail', label: 'Деталь', w: 44, align: 'left', kind: 'detail' },
  { key: 'name', label: 'Наименование', w: 166, align: 'left', kind: 'name' },
  { key: 'qty', label: 'Кол-во', w: 32, align: 'right', kind: 'main' },
  { key: 'unit', label: 'Ед.', w: 24, align: 'center', kind: 'unit' },
  { key: 'lengthMm', label: 'Длина, мм', w: 44, align: 'right', kind: 'main' },
  { key: 'totalM', label: 'Всего, м', w: 42, align: 'right', kind: 'main' },
  { key: 'note', label: 'Примечание', w: 139, align: 'left', kind: 'note' },
];

/**
 * Текущие размеры таблицы для изделия. Подбираются под число строк, чтобы
 * изделие целиком помещалось на одной странице: от обычных 13 pt до
 * плотных ~9 pt для длинных спецификаций.
 */
let tableStyle = {
  rowH: ROW_H, sectionH: 15, headH: 14, headSize: 6.8,
  nameSize: 8, noteSize: 7, unitSize: 7.5, detailSize: 7.2,
};

// ─── Мелкие помощники данных ───────────────────────────────────────────

const alive = (x) => x && !x._removed;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const roundMm = (lenM) => Math.round((Number(lenM) || 0) * 1000);
const fmtQty = (n) => {
  const v = Number(n) || 0;
  return Math.abs(v - Math.round(v)) < 1e-9 ? String(Math.round(v)) : String(Number(v.toFixed(3)));
};
const fmtM = (n) => (Number(n) || 0).toFixed(3);
const isLengthUnit = (unit) => /^м(\.?п\.?)?$/i.test(String(unit ?? '').trim())
  || /^m(p)?$/i.test(String(unit ?? '').trim());

/** «Лев» → «лев», «ИмпостПрав» → «импост прав». */
function sideLabel(pos) {
  return String(pos ?? '').trim()
    .replace(/Импост/g, 'импост ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Название материала по ссылке элемента (legacy_ref или id) из базы. */
function makeNomName(db) {
  const byLegacy = new Map();
  const byId = new Map();
  const byCatalog = new Map();
  try {
    for (const r of db.prepare('SELECT id, legacy_ref, name FROM mat_items WHERE name IS NOT NULL').all()) {
      if (r.legacy_ref) byLegacy.set(String(r.legacy_ref), r.name);
      if (r.id) byId.set(String(r.id), r.name);
    }
  } catch { /* таблицы материалов может не быть в минимальной базе */ }
  try {
    for (const r of db.prepare('SELECT id, name FROM catalog_item WHERE name IS NOT NULL').all()) {
      if (r.id) byCatalog.set(String(r.id), r.name);
    }
  } catch { /* демо-каталог не обязателен */ }
  return (nom) => {
    if (!nom) return null;
    const key = String(nom);
    return byLegacy.get(key) || byId.get(key) || byCatalog.get(key) || null;
  };
}

/** Поиск материала для строк спецификации элементов (по mat_items.id). */
function makeMaterialLookup(db) {
  return (id) => {
    if (!id) return null;
    try {
      const r = db.prepare('SELECT id, code, name, unit, price_cents FROM mat_items WHERE id = ?').get(id);
      if (!r) return null;
      let articleSupplier = '';
      try {
        const v = db.prepare(`
          SELECT v.value_text FROM mat_values v
            JOIN mat_attrs a ON a.id = v.attr_id
           WHERE v.item_id = ? AND a.code = 'artikul_postavshchika' LIMIT 1
        `).get(id);
        articleSupplier = String(v?.value_text ?? '').trim();
      } catch { /* характеристики необязательны */ }
      return {
        name: r.name, article: r.code || '', articleSupplier,
        unit: r.unit || 'pcs', priceCents: r.price_cents ?? 0,
      };
    } catch {
      return null;
    }
  };
}

/**
 * Разобрать геометрию на элементы, из которых складываются рама и створки.
 *
 * Возвращает плоские списки с ссылкой на исходный элемент геометрии (`raw`) —
 * по ней строятся bbox контуров и координаты импостов.
 */
function collectRecords(geo) {
  const profiles = [];
  const imposts = [];
  const shtapik = [];
  const onlays = [];

  for (const p of (geo.profiles ?? []).filter(alive)) {
    const lenMm = roundMm(p.len || Math.hypot((p.x2 ?? 0) - (p.x1 ?? 0), (p.y2 ?? 0) - (p.y1 ?? 0)) / 1000);
    profiles.push({
      kind: 'profile', elm: p.elm, elm_type: p.elm_type, nom: p.nom ?? null, pos: p.pos ?? null,
      cnstr: p.cnstr ?? null, lengthMm: lenMm,
      groupLabel: PROFILE_GROUP_LABEL[p.elm_type] ?? p.elm_type,
      label: `${p.elm_type}${p.pos ? ' ' + String(p.pos).toLowerCase() : ''}`,
      measure: { lenMm },
      sideText: sideLabel(p.pos),
      fallbackName: PROFILE_GROUP_LABEL[p.elm_type] ?? p.elm_type,
      raw: p,
    });
  }

  for (const im of (geo.imposts ?? []).filter(alive)) {
    const along = im.dir === 'v'
      ? Math.abs((im.y2 ?? 0) - (im.y1 ?? 0))
      : Math.abs((im.x2 ?? 0) - (im.x1 ?? 0));
    const lenMm = roundMm(im.len || along / 1000);
    const dirText = im.dir === 'v' ? 'вертикальный' : 'горизонтальный';
    const posText = im.dir === 'v'
      ? `${Math.round(Number(im.pos) || 0)} мм от левого края`
      : `${Math.round(Number(im.pos) || 0)} мм от низа`;
    imposts.push({
      kind: 'impost', elm: im.elm, elm_type: 'Импост', nom: im.nom ?? null, pos: null,
      cnstr: im.cnstr ?? null, lengthMm: lenMm, groupLabel: 'Импост',
      label: `Импост ${dirText}`, measure: { lenMm },
      sideText: `${dirText}, ${posText}`, fallbackName: 'Импост', raw: im,
      impostDir: dirText, impostPos: Math.round(Number(im.pos) || 0),
    });
  }

  for (const s of (geo.shtapik ?? []).filter(alive)) {
    const lenMm = roundMm(Number(s.len)
      || Math.hypot((s.x2 ?? 0) - (s.x1 ?? 0), (s.y2 ?? 0) - (s.y1 ?? 0)) / 1000);
    shtapik.push({
      kind: 'shtapik', elm: s.elm, elm_type: 'Штапик', nom: s.nom ?? null, pos: s.pos ?? null,
      cnstr: s.cnstr ?? null, lengthMm: lenMm, groupLabel: 'Штапик', label: 'Штапик',
      measure: { lenMm }, sideText: sideLabel(s.pos), fallbackName: 'Штапик', raw: s,
    });
  }

  for (const o of (geo.onlays ?? []).filter(alive)) {
    const lenMm = roundMm(o.len);
    const gl = ONLAY_GROUP_LABEL[o.kind] ?? 'Накладка';
    onlays.push({
      kind: 'onlay', elm: o.elm, elm_type: 'Накладка', nom: o.nom ?? null, pos: o.pos ?? null,
      cnstr: o.sourceCnstr ?? o.cnstr ?? null, onlayKind: o.kind, lengthMm: lenMm,
      groupLabel: gl,
      label: `${gl}${o.pos ? ' ' + sideLabel(o.pos) : ''}`,
      measure: { lenMm },
      sideText: sideLabel(o.pos),
      notePrefix: `${gl.toLowerCase()}: `,
      fallbackName: gl, raw: o,
    });
  }

  return { profiles, imposts, shtapik, onlays };
}

/**
 * Разложить элементы по группам: рама и отдельно каждая створка.
 *
 * Створка определяется по её профилям: контуры с профилями «Створка» — это
 * створки, всё остальное (рама, импосты, штапик неподвижных полостей,
 * накладки рамы и импоста) — рама.
 */
function groupByContour(records) {
  const { profiles, imposts, shtapik, onlays } = records;
  const sashIds = [];
  for (const p of profiles) {
    if (p.elm_type === 'Створка' && p.cnstr != null && !sashIds.includes(p.cnstr)) sashIds.push(p.cnstr);
  }
  const sashSet = new Set(sashIds);
  const frame = [
    // Профили рамы определяются типом элемента, а не номером контура.
    // В схеме одиночной створки без отдельного контура рамы (root kind 5)
    // движок строит профили рамы в том же контуре `cnstr`, что и створку.
    // Раньше такие профили отбрасывались как «створчатые», и у рамы
    // оставался только чертёж-заглушка «Чертёж недоступен».
    ...profiles.filter((p) => p.elm_type !== 'Створка'),
    ...imposts.filter((r) => !sashSet.has(r.cnstr)),
    ...shtapik.filter((r) => !sashSet.has(r.cnstr)),
    ...onlays.filter((r) => r.onlayKind === 'frame' || r.onlayKind === 'impost'),
  ];
  const sashes = sashIds.map((id) => ({
    cnstr: id,
    records: [
      ...profiles.filter((p) => p.elm_type === 'Створка' && p.cnstr === id),
      ...imposts.filter((r) => r.cnstr === id),
      ...shtapik.filter((r) => r.cnstr === id),
      ...onlays.filter((r) => r.onlayKind === 'sash' && r.cnstr === id),
    ],
  }));
  return { frame, sashes };
}

/** Строки «Элементы»: одинаковые название+длина складываются в одну строку. */
function buildElementRows(db, records, nomName) {
  const map = new Map();
  for (const r of records) {
    const name = nomName(r.nom) || r.fallbackName || r.groupLabel || r.elm_type;
    // Импосты одной длины, но в разных местах не сливаем: иначе в примечании
    // к строке «2 шт» остаётся только одна позиция. Одинаковые по длине и
    // месту отрезки (например, части импоста, разрезанные встречным) — сливаем.
    const key = `${r.groupLabel}|${name}|${r.lengthMm}${r.impostDir ? `|${r.impostDir}:${r.impostPos}` : ''}`;
    let row = map.get(key);
    if (!row) {
      row = {
        name, qty: 0, unit: 'шт', lengthMm: r.lengthMm, totalM: 0,
        sides: [], prefix: r.notePrefix ?? '', imps: [],
      };
      map.set(key, row);
    }
    row.qty += 1;
    if (r.sideText) row.sides.push(r.sideText);
    if (r.impostDir) row.imps.push({ dir: r.impostDir, pos: r.impostPos });
  }
  return [...map.values()].map((row) => {
    // У импостов примечание собираем из позиций: два одинаковых по длине
    // вертикальных импоста стоят в разных местах, и повторять «вертикальный»
    // для каждого не нужно — «вертикальный: 674, 1574 мм от левого края».
    let note = `${row.prefix}${[...new Set(row.sides)].join(', ')}`;
    if (row.imps.length) {
      const dirs = [...new Set(row.imps.map((x) => x.dir))];
      note = dirs.map((dir) => {
        const positions = [...new Set(row.imps.filter((x) => x.dir === dir).map((x) => x.pos))];
        const where = dir === 'вертикальный' ? 'мм от левого края' : 'мм от низа';
        return `${dir}: ${positions.join(', ')} ${where}`;
      }).join('; ');
    }
    return {
      name: row.name,
      qty: String(row.qty),
      unit: 'шт',
      lengthMm: String(row.lengthMm),
      totalM: fmtM((row.qty * row.lengthMm) / 1000),
      note,
    };
  });
}

/**
 * Строки «Материалы из спецификации элементов» для группы деталей.
 *
 * Считаются тем же движком, что и спецификация заказа, но только по
 * элементам этой группы: уплотнитель рамы не попадёт под чертёж створки.
 */
function buildMaterialRows(db, schema, records, order, systemId, rules, lookup, units) {
  const elements = records.map((r) => ({
    elm: r.elm,
    elm_type: r.elm_type,
    nom: r.nom,
    pos: r.pos ?? null,
    label: r.label,
    groupLabel: r.groupLabel,
    measure: r.measure,
  }));
  if (!elements.length) return [];
  let lines = [];
  try {
    lines = buildElementSpecLines(schema, elements, rules, lookup, units);
  } catch {
    lines = [];
  }
  // Одинаковые материал и единица складываются: движок разделяет строки по
  // правилу расчёта, а в отчёте нужна одна строка «клипса — 29 шт», как в
  // сводной спецификации заказа.
  const merged = new Map();
  for (const l of lines) {
    const unit = String(l.unit ?? '');
    const key = `${l.name}|${unit}`;
    const prev = merged.get(key);
    if (prev) prev.qty += Number(l.qty) || 0;
    else merged.set(key, { name: l.name, unit, qty: Number(l.qty) || 0 });
  }
  return [...merged.values()].map((m) => {
    const len = isLengthUnit(m.unit);
    const qty = Math.round(m.qty * 1000) / 1000;
    return {
      name: m.name,
      qty: fmtQty(qty),
      unit: m.unit,
      lengthMm: '',
      totalM: len ? fmtM(qty) : '',
      note: '',
    };
  });
}

/** Габарит по координатам элементов группы. */
function bboxOfProfiles(records) {
  let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
  for (const r of records) {
    const o = r.raw ?? {};
    for (const x of [o.x1, o.x2]) if (Number.isFinite(x)) { x1 = Math.min(x1, x); x2 = Math.max(x2, x); }
    for (const y of [o.y1, o.y2]) if (Number.isFinite(y)) { y1 = Math.min(y1, y); y2 = Math.max(y2, y); }
  }
  return Number.isFinite(x1) && Number.isFinite(y1) && x2 > x1 && y2 > y1 ? { x1, y1, x2, y2 } : null;
}

/** Ширина профиля на стороне контура (по профилю этой стороны). */
function profileWidth(records, pos, fallback) {
  const p = records.find((r) => r.kind === 'profile' && r.pos === pos && Number(r.raw?.width) > 0);
  return p ? Number(p.raw.width) : fallback;
}

/**
 * Стороны кольца, для которых в геометрии нет детали. Конструктор их не
 * рисует: visProf в schemaRender.js пропускает сторону, когда запись
 * профиля для неё существует и помечена _removed (нулевая ширина в
 * конструктиве или команда «Удалить …»). В отчёте то же правило: запись
 * профиля этого типа/стороны есть и она удалена — сторона отсутствует.
 * Если записи о стороне нет вообще, сторона рисуется как обычно (ширина
 * движка) — так же, как в конструкторе (`!p || vis(p)`).
 */
function removedSides(geo, type, cnstr) {
  const gone = new Set();
  for (const p of (geo?.profiles ?? [])) {
    if (p.elm_type !== type) continue;
    if (cnstr != null && p.cnstr !== cnstr) continue;
    if (p._removed && p.pos) gone.add(p.pos);
  }
  return gone;
}

/**
 * Ширины профилей каждой стороны кольца (для внутреннего контура и стыков).
 * Сторона без профиля (gone) даёт ширину 0: детали там нет, и внутренний
 * контур доходит до наружного — как в конструкторе. Без gone недостающая
 * сторона получает ширину первой известной (прежний подбор).
 */
function ringWidths(records, fallbackWidth, gone = null) {
  const known = records.filter((r) => r.kind === 'profile' && Number(r.raw?.width) > 0)
    .map((r) => Number(r.raw.width));
  const base = known.length ? known[0] : fallbackWidth;
  const side = (pos) => (gone?.has(pos) ? 0 : profileWidth(records, pos, base));
  return {
    left: side('Лев'),
    top: side('Верх'),
    right: side('Прав'),
    bottom: side('Низ'),
  };
}

/** Внутренний контур: отступ от наружного по ширине профилей сторон. */
function innerRect(outer, widths) {
  const inner = {
    x1: outer.x1 + widths.left, y1: outer.y1 + widths.bottom,
    x2: outer.x2 - widths.right, y2: outer.y2 - widths.top,
  };
  return inner.x2 > inner.x1 && inner.y2 > inner.y1 ? inner : null;
}

/**
 * Габарит рисунка чертежа: наружный контур и всё, что выходит за него.
 * У безрамной створки стекло шире контура (отрицательные отступы
 * sashGlassInsetLeft/Right), и размерная линия теперь идёт по стеклу —
 * поэтому вписывать в ячейку и центрировать чертёж надо по общему
 * контуру. Для рамы и обычных створок он совпадает с outer.
 */
function drawingExtent(d) {
  const o = d.outer;
  let x1 = o.x1; let y1 = o.y1; let x2 = o.x2; let y2 = o.y2;
  for (const g of d.glasses ?? []) {
    if (![g.x1, g.y1, g.x2, g.y2].every(Number.isFinite)) continue;
    x1 = Math.min(x1, g.x1); y1 = Math.min(y1, g.y1);
    x2 = Math.max(x2, g.x2); y2 = Math.max(y2, g.y2);
  }
  return { x1, y1, x2, y2, w: x2 - x1, h: y2 - y1 };
}

/**
 * Размеры створки для чертежа и подписи — по тому же правилу, что и в
 * конструкторе (planDimensions в schemaRender.js). Если у створки нет
 * профиля по вертикальной стороне (Лев/Прав помечены _removed — нулевая
 * ширина в конструктиве, как у «Безрамного остекления»), ширина меряется
 * по заполнению (стеклу), а не по наружному контуру; если нет профиля по
 * горизонтальной стороне (Верх/Низ) — по заполнению меряется высота.
 * Иначе размер берётся по наружному контуру. Несколько стёкол (переплёт)
 * дают общий контур заполнения.
 */
function sashMeasure(d) {
  const o = d.outer;
  const gone = new Set(d.goneSides ?? []);
  const fillWidth = gone.has('Лев') || gone.has('Прав');
  const fillHeight = gone.has('Верх') || gone.has('Низ');
  let gx1 = Infinity; let gy1 = Infinity; let gx2 = -Infinity; let gy2 = -Infinity;
  for (const g of d.glasses ?? []) {
    if (!(g.x2 > g.x1) || !(g.y2 > g.y1)) continue;
    gx1 = Math.min(gx1, g.x1); gy1 = Math.min(gy1, g.y1);
    gx2 = Math.max(gx2, g.x2); gy2 = Math.max(gy2, g.y2);
  }
  const hasGlass = Number.isFinite(gx1) && Number.isFinite(gy1) && gx2 > gx1 && gy2 > gy1;
  const useFillW = fillWidth && hasGlass;
  const useFillH = fillHeight && hasGlass;
  return {
    fillWidth: useFillW,
    fillHeight: useFillH,
    x1: useFillW ? gx1 : o.x1,
    x2: useFillW ? gx2 : o.x2,
    y1: useFillH ? gy1 : o.y1,
    y2: useFillH ? gy2 : o.y2,
    width: (useFillW ? gx2 : o.x2) - (useFillW ? gx1 : o.x1),
    height: (useFillH ? gy2 : o.y2) - (useFillH ? gy1 : o.y1),
    glass: hasGlass ? { x1: gx1, y1: gy1, x2: gx2, y2: gy2 } : null,
  };
}

/** Код и подпись соединения углов для чертежа. */
function jointInfo(value) {
  const code = Number.isInteger(Number(value)) && Number(value) in CORNER_JOINTS
    ? Number(value) : 0;
  return { joint: code, jointLabel: CORNER_JOINTS[code]?.label ?? '' };
}

/** Дерево чертежа рамы. gone — стороны без профиля (не рисуются). */
function makeFrameUpdate(frameRecords, constructive, jointValue, gone = null) {
  const profs = frameRecords.filter((r) => r.kind === 'profile');
  const outer = bboxOfProfiles(profs);
  if (!outer) return null;
  const widths = ringWidths(frameRecords, Number(constructive.frame) || 66, gone);
  const inner = innerRect(outer, widths);
  const impWidth = Number(constructive.impost) > 0 ? Number(constructive.impost) : 80;
  const imps = [];
  for (const r of frameRecords.filter((x) => x.kind === 'impost')) {
    const o = r.raw ?? {};
    const dir = o.dir === 'v' ? 'v' : 'h';
    const pos = Number(o.pos) || 0;
    const a = dir === 'v' ? Math.min(o.y1 ?? 0, o.y2 ?? 0) : Math.min(o.x1 ?? 0, o.x2 ?? 0);
    const b = dir === 'v' ? Math.max(o.y1 ?? 0, o.y2 ?? 0) : Math.max(o.x1 ?? 0, o.x2 ?? 0);
    if (b > a) imps.push({ dir, pos, width: impWidth, a, b });
  }
  return { kind: 'frame', outer, inner, widths, goneSides: [...(gone ?? [])], ...jointInfo(jointValue), imposts: imps };
}

/** Дерево чертежа створки. gone — стороны без профиля (не рисуются). */
function makeSashDrawing(sashRecords, glasses, constructive, jointValue, gone = null) {
  const profs = sashRecords.filter((r) => r.kind === 'profile');
  const outer = bboxOfProfiles(profs);
  if (!outer) return null;
  const widths = ringWidths(sashRecords, Number(constructive.sash) || 81, gone);
  const glassRects = glasses.map((g) => ({
    x1: Math.min(g.x1 ?? 0, g.x2 ?? 0), y1: Math.min(g.y1 ?? 0, g.y2 ?? 0),
    x2: Math.max(g.x1 ?? 0, g.x2 ?? 0), y2: Math.max(g.y1 ?? 0, g.y2 ?? 0),
  })).filter((g) => g.x2 > g.x1 && g.y2 > g.y1);
  const inner = glassRects.length ? null : innerRect(outer, widths);
  return {
    kind: 'sash', outer, inner, widths, goneSides: [...(gone ?? [])], ...jointInfo(jointValue), glasses: glassRects,
  };
}

/** Миллиметры с точностью 0.01 — для сравнения геометрии одинаковых створок. */
const roundMmValue = (v) => Math.round((Number(v) || 0) * 100) / 100;

/**
 * Отпечаток створки для объединения одинаковых: габарит, контур, стыки,
 * стекло и строки спецификации. Координаты чертежа нормализуем относительно
 * его наружного контура — у одинаковых створок они стоят в разных местах
 * изделия и в абсолютных координатах различались бы.
 */
function sashSignature(block) {
  const d = block.drawing;
  let geom = null;
  if (d?.outer) {
    const ox = d.outer.x1;
    const oy = d.outer.y1;
    const rel = (x, y) => [roundMmValue(x - ox), roundMmValue(y - oy)];
    geom = {
      w: roundMmValue(d.outer.x2 - ox),
      h: roundMmValue(d.outer.y2 - oy),
      inner: d.inner
        ? [...rel(d.inner.x1, d.inner.y1), ...rel(d.inner.x2, d.inner.y2)]
        : null,
      widths: d.widths ?? null,
      goneSides: d.goneSides ?? null,
      joint: d.joint ?? null,
      glasses: (d.glasses ?? [])
        .map((g) => [...rel(g.x1, g.y1), ...rel(g.x2, g.y2)])
        .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]),
    };
  }
  return JSON.stringify({
    geom, elements: block.elementRows, materials: block.materialRows,
  });
}

/** Пересчитать количества и метраж строк на число одинаковых створок. */
function multiplyRows(rows, count) {
  if (!(count > 1)) return rows;
  return rows.map((r) => ({
    ...r,
    qty: fmtQty((Number(r.qty) || 0) * count),
    totalM: r.totalM === '' || r.totalM == null
      ? r.totalM
      : fmtM((Number(r.totalM) || 0) * count),
  }));
}

/**
 * Собрать данные отчёта: по каждой позиции — рама, створки, строки таблиц.
 *
 * @param {object} order — заказ из store.getOrder (с items[].spec.schema)
 * @param {{db: object}} opts
 * @returns {{order:{number:string, customer:string}, items:object[]}}
 */
export function frameReportData(order, opts = {}) {
  const db = opts.db;
  if (!db) throw new Error('frameReportData: нужна база (opts.db)');
  const nomName = makeNomName(db);
  const lookup = makeMaterialLookup(db);
  let units = [];
  try { units = listUnits(db); } catch { units = []; }

  const items = [];
  const rawItems = order?.items ?? [];
  rawItems.forEach((item, idx) => {
    const schema = item?.spec?.schema;
    if (!schema || !Array.isArray(schema.constructions) || !schema.constructions.length) return;

    const systemId = resolveSystemId(db, item?.spec?.system ?? null);
    try { applyConstructiveFromDb(db, undefined, systemId); } catch { /* без настроек — дефолты движка */ }
    let constructive = {};
    try { constructive = getConstructive(db, systemId)?.values ?? {}; } catch { constructive = {}; }
    // Правило соединения углов движок уже применил из настроек системы —
    // читаем его, чтобы начертить стыки деталей в углах рамы и створки.
    let corners = {};
    try { corners = cornerOptions(); } catch { corners = {}; }

    let geo;
    try { geo = buildGeometry(schema); } catch { return; }
    const records = collectRecords(geo);
    if (!records.profiles.length) return;
    const { frame, sashes } = groupByContour(records);
    if (!frame.length && !sashes.length) return;

    const orderCtx = { id: order.id ?? null, createdAt: order.createdAt ?? order.created_at ?? null };
    let rules = [];
    try { rules = listSpecRulesForOrder(db, orderCtx, systemId); } catch { rules = []; }
    let systemName = item.systemName ?? null;
    if (!systemName) {
      try { systemName = getSystem(db, systemId)?.name ?? null; } catch { systemName = null; }
    }

    const meta = {
      index: idx + 1,
      name: item.name || 'Изделие',
      width: Number(item.width ?? schema.width) || 0,
      height: Number(item.height ?? schema.height) || 0,
      quantity: Math.max(1, Number(item.quantity) || 1),
      systemName,
    };

    // Палитра изделия для цветного варианта отчёта. Профили (рама, створки,
    // импосты) — дерево, цвет «изнутри» (Sikkens); алюминиевые накладки —
    // цвет «снаружи» (RAL). Цвета берём из позиции; если не заданы — те же
    // значения по умолчанию, что и в конструкторе (resolvePalette).
    const itemColors = item?.spec?.colors ?? {};
    const palette = resolvePalette({
      woodHex: itemColors?.inside?.hex || '',
      onlayHex: itemColors?.outside?.hex || '',
      woodTexture: itemColors?.inside?.texture || '',
      woodColor: itemColors?.inside?.ref || '',
    });
    const profileName = String(itemColors?.inside?.name || '').trim();
    const profileColor = {
      hex: palette.wood,
      name: profileName && profileName.toUpperCase() !== palette.wood.toUpperCase()
        ? profileName
        : '',
      specified: /^#[0-9a-fA-F]{6}$/.test(String(itemColors?.inside?.hex ?? '')),
    };
    // Цвет алюминиевых накладок — «снаружи» (RAL). В варианте отчёта
    // «Чертежи накладок» образец в шапке позиции — этот цвет.
    const onlayName = String(itemColors?.outside?.name || '').trim();
    const onlayColor = {
      hex: palette.alu,
      name: onlayName && onlayName.toUpperCase() !== String(palette.alu).toUpperCase()
        ? onlayName
        : '',
      specified: /^#[0-9a-fA-F]{6}$/.test(String(itemColors?.outside?.hex ?? '')),
    };

    // ─── Рама ───
    let frameBlock = null;
    {
      const drawing = makeFrameUpdate(frame, constructive, corners.cornerJointFrame,
        removedSides(geo, 'Рама', null));
      // В основные таблицы накладок не включаем — у них свой отчёт
      // «Чертежи накладок»: элементы и материалы считаются только по
      // деревянным деталям рамы и импостов.
      const frameWood = frame.filter((r) => r.kind !== 'onlay');
      const elementRows = buildElementRows(db, frameWood, nomName);
      const materialRows = buildMaterialRows(db, schema, frameWood, order, systemId, rules, lookup, units);
      // Строки и полигоны накладок для варианта «Чертежи накладок»: накладки
      // рамы и импоста изделия плюс накладки эркера (снаружи контура — в
      // чертёж не рисуем, но в таблице они есть).
      const onlayRecords = [
        ...frame.filter((r) => r.kind === 'onlay'),
        ...records.onlays.filter((r) => r.onlayKind === 'erker-onlay'),
      ];
      const onlayElementRows = buildElementRows(db, onlayRecords, nomName);
      const onlayMaterialRows = onlayRecords.length
        ? buildMaterialRows(db, schema, onlayRecords, order, systemId, rules, lookup, units)
        : [];
      if (drawing) {
        // Чертёж «только накладки»: полигоны накладок и размеры по ним.
        drawing.onlayShapes = onlayShapesFor(frame.filter((r) => r.kind === 'onlay'));
        drawing.onlayDims = onlayDimsFor('frame', drawing.onlayShapes);
      }
      if (drawing || elementRows.length) {
        const fw = drawing ? Math.round(drawing.outer.x2 - drawing.outer.x1) : meta.width;
        const fh = drawing ? Math.round(drawing.outer.y2 - drawing.outer.y1) : meta.height;
        const parts = [`габарит ${fw} × ${fh} мм`];
        if (drawing?.inner) {
          parts.push(`проём ${Math.round(drawing.inner.x2 - drawing.inner.x1)} × ${Math.round(drawing.inner.y2 - drawing.inner.y1)} мм`);
        }
        if (drawing?.imposts?.length) parts.push(`импостов: ${drawing.imposts.length}`);
        // В варианте накладок подпись под чертежом — тоже по накладкам, а не
        // по деревянному габариту изделия: «накладки 2460 × 2260 мм».
        const od = drawing?.onlayDims;
        const onlaySub = od ? `накладки ${od.ringW} × ${od.ringH} мм` : '';
        frameBlock = {
          title: 'Рама',
          subtitle: parts.join(' · '),
          shortSubtitle: `габарит ${fw} × ${fh} мм`,
          onlaySubtitle: onlaySub,
          onlayShortSubtitle: onlaySub,
          drawing,
          rows: tableRows(elementRows, materialRows),
          elementRows,
          materialRows,
          onlayElementRows,
          onlayMaterialRows,
        };
      }
    }

    // ─── Створки ───
    // Одинаковые створки показываем одной позицией: в заголовке пишем их
    // общее количество, а количества и метраж в таблице пересчитываем на всё
    // количество. Номера типов — по порядку от 1, если створок больше одной.
    const rawSashBlocks = sashes.map((sash) => {
      const glasses = (geo.glasses ?? []).filter(alive).filter((g) => g.cnstr === sash.cnstr);
      const drawing = makeSashDrawing(sash.records, glasses, constructive, corners.cornerJointSash,
        removedSides(geo, 'Створка', sash.cnstr));
      // Накладки створки — только в варианте «Чертежи накладок».
      const sashWood = sash.records.filter((r) => r.kind !== 'onlay');
      const elementRows = buildElementRows(db, sashWood, nomName);
      const materialRows = buildMaterialRows(db, schema, sashWood, order, systemId, rules, lookup, units);
      const onlayElementRows = buildElementRows(db, sash.records.filter((r) => r.kind === 'onlay'), nomName);
      const onlayMaterialRows = buildMaterialRows(db, schema, sash.records.filter((r) => r.kind === 'onlay'), order, systemId, rules, lookup, units);
      if (drawing) {
        drawing.onlayShapes = onlayShapesFor(sash.records.filter((r) => r.kind === 'onlay'));
        drawing.onlayDims = onlayDimsFor('sash', drawing.onlayShapes);
      }
      return { drawing, elementRows, materialRows, onlayElementRows, onlayMaterialRows };
    }).filter((b) => b.drawing || b.elementRows.length);
    const totalSashes = rawSashBlocks.length;
    const sashGroups = [];
    const groupByKey = new Map();
    for (const raw of rawSashBlocks) {
      const key = sashSignature(raw);
      const existing = groupByKey.get(key);
      if (existing) { existing.count += 1; continue; }
      const group = { ...raw, count: 1 };
      groupByKey.set(key, group);
      sashGroups.push(group);
    }
    const sashBlocks = sashGroups.map((g, si) => {
      const count = g.count;
      const drawing = g.drawing;
      // Размеры заполнения (стекла) у створки не печатаем: в заголовке
      // только габарит и количество створок (всегда, даже если она одна).
      const suffix = ` · ${count} шт`;
      // Размер створки — по правилу конструктора: у створки без профиля по
      // стороне он меряется по заполнению (см. sashMeasure).
      const sm = drawing ? sashMeasure(drawing) : null;
      const sw = sm ? Math.round(sm.width) : 0;
      const sh = sm ? Math.round(sm.height) : 0;
      const elementRows = multiplyRows(g.elementRows, count);
      const materialRows = multiplyRows(g.materialRows, count);
      const onlayElementRows = multiplyRows(g.onlayElementRows, count);
      const onlayMaterialRows = multiplyRows(g.onlayMaterialRows, count);
      const od = drawing?.onlayDims;
      const onlaySub = od ? `накладки ${od.ringW} × ${od.ringH} мм${suffix}` : '';
      return {
        title: totalSashes > 1 ? `Створка ${si + 1}` : 'Створка',
        subtitle: drawing ? `габарит ${sw} × ${sh} мм${suffix}` : '',
        shortSubtitle: drawing ? `${sw} × ${sh} мм${suffix}` : '',
        onlaySubtitle: onlaySub,
        onlayShortSubtitle: onlaySub,
        drawing,
        count,
        rows: tableRows(elementRows, materialRows),
        elementRows,
        materialRows,
        onlayElementRows,
        onlayMaterialRows,
      };
    });

    if (!frameBlock && !sashBlocks.length) return;
    // Чертежи в отчёте стоят рядом, а спецификация — одна на изделие.
    const blocks = [frameBlock, ...sashBlocks].filter(Boolean);
    items.push({
      ...meta,
      palette,
      profileColor,
      onlayColor,
      frame: frameBlock,
      sashes: sashBlocks,
      blocks,
      specRows: combinedSpecRows(blocks),
      onlaySpecRows: combinedOnlayRows(blocks),
    });
  });

  return {
    order: { number: order?.number ?? '', customer: order?.customer ?? '' },
    items,
  };
}

/** Строки таблицы: раздел «Элементы», затем (если есть) материалы. */
function tableRows(elementRows, materialRows) {
  const rows = [{ type: 'section', title: 'Элементы' }];
  for (const r of elementRows) rows.push({ type: 'row', ...r });
  if (materialRows.length) {
    rows.push({ type: 'section', title: 'Материалы из спецификации элементов' });
    for (const r of materialRows) rows.push({ type: 'row', ...r });
  }
  return rows;
}

/**
 * Общая спецификация изделия: два раздела («Элементы» и «Материалы из
 * спецификации элементов»), а принадлежность строки к раме или створке
 * указана в колонке «Деталь». У нескольких створок в колонке стоят их
 * номера по порядку: «Створка 1», «Створка 2», …
 *
 * Так таблица занимает минимум строк: не нужно по паре служебных строк-
 * разделов на каждую створку, и изделие помещается на одну страницу.
 */
function combinedSpecRows(blocks) {
  const rows = [{ type: 'section', title: 'Элементы' }];
  for (const b of blocks) {
    for (const r of b.elementRows) rows.push({ type: 'row', detail: b.title, ...r });
  }
  let hasMaterials = false;
  for (const b of blocks) {
    if (!b.materialRows.length) continue;
    if (!hasMaterials) {
      rows.push({ type: 'section', title: 'Материалы из спецификации элементов' });
      hasMaterials = true;
    }
    for (const r of b.materialRows) rows.push({ type: 'row', detail: b.title, ...r });
  }
  return rows;
}

/**
 * Геометрия алюминиевых накладок в координатах чертежа (мм): для накладок
 * рамы и створки — кольца их стыков из геометрии, для накладки импоста —
 * полоса шириной onlayMullionWidth по оси импоста. Эскизы накладки
 * эркера лежат снаружи контура изделия и в чертёж не попадают — они есть
 * только в таблице накладок.
 *
 * Возвращает список накладок с полигоном, ориентацией и длиной: по нему
 * строится чертёж «только накладки» и размеры по накладкам.
 */
function onlayShapesFor(records) {
  const hw = (Number(PROFILE_WIDTHS.onlayMullionWidth) || 118) / 2;
  const out = [];
  for (const r of records) {
    const o = r.raw ?? {};
    let poly = null;
    let vertical = false;
    if (Array.isArray(o.poly) && o.poly.length >= 3) {
      // Кольцо рамы/створки: ориентация стороны задана в геометрии.
      poly = o.poly.map(([x, y]) => [Number(x) || 0, Number(y) || 0]);
      vertical = o.orientation === 'Вертикальная';
    } else if (o.kind === 'impost') {
      // Накладка импоста задана отрезком по оси: полоса симметрична оси.
      vertical = Math.abs((o.x1 ?? 0) - (o.x2 ?? 0)) < 1;
      const axis = Number(vertical ? (o.x1 ?? 0) : (o.y1 ?? 0));
      const lo = vertical
        ? Math.min(Number(o.y1 ?? 0), Number(o.y2 ?? 0))
        : Math.min(Number(o.x1 ?? 0), Number(o.x2 ?? 0));
      const hi = vertical
        ? Math.max(Number(o.y1 ?? 0), Number(o.y2 ?? 0))
        : Math.max(Number(o.x1 ?? 0), Number(o.x2 ?? 0));
      if (hi - lo < 1) continue;
      poly = vertical
        ? [[axis - hw, lo], [axis + hw, lo], [axis + hw, hi], [axis - hw, hi]]
        : [[lo, axis - hw], [hi, axis - hw], [hi, axis + hw], [lo, axis + hw]];
    }
    if (!poly) continue;
    out.push({
      poly,
      kind: o.kind === 'impost' ? 'impost' : (o.kind === 'sash' ? 'sash' : 'frame'),
      pos: o.pos ?? null,
      vertical,
      lenMm: r.lengthMm,
    });
  }
  return out;
}

/** Прямоугольник вокруг полигона (мм). */
function polyBox(poly) {
  let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
  for (const [x, y] of poly) {
    if (x < x1) x1 = x;
    if (x > x2) x2 = x;
    if (y < y1) y1 = y;
    if (y > y2) y2 = y;
  }
  return { x1, y1, x2, y2 };
}

/**
 * Размеры «по накладкам» для одного чертежа (рамы или створки).
 *
 * Габариты берутся по самим деталям кольца накладок: ширина — протяжённость
 * горизонтальных деталей («Низ»/«Верх»), высота — вертикальных
 * («Лев»/«Прав»). Поэтому подпись совпадает с длиной детали в таблице при
 * любом правиле угла: на ус длина равна габариту стороны, при прямом угле
 * короткая сторона короче на две ширины накладки.
 *
 * Цепочки импостов — расстояния от краёв кольца до накладок импостов (как
 * в чертежах рамы и створки): цепочка сверху идёт по вертикальным накладкам
 * импостов, цепочка слева — по горизонтальным; границы — края кольца и оси
 * полос.
 */
function onlayDimsFor(kind, shapes) {
  const ring = shapes.filter((s) => s.kind === kind);
  if (!ring.length) return null;
  const imposts = shapes.filter((s) => s.kind === 'impost');
  const impH = imposts.filter((s) => !s.vertical);
  const impV = imposts.filter((s) => s.vertical);
  const union = (list) => list.reduce((a, b) => ({
    x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1),
    x2: Math.max(a.x2, b.x2), y2: Math.max(a.y2, b.y2),
  }));
  const boxes = (list) => list.map((s) => polyBox(s.poly));
  const ringBoxes = boxes(ring);
  const ringBox = union(ringBoxes);
  const hBoxes = boxes(ring.filter((s) => !s.vertical));
  const vBoxes = boxes(ring.filter((s) => s.vertical));
  const hBox = hBoxes.length ? union(hBoxes) : ringBox;
  const vBox = vBoxes.length ? union(vBoxes) : ringBox;
  const bounds = (vals) => {
    const b = [...new Set(vals.map((v) => Math.round(v * 100) / 100))].sort((a, c) => a - c);
    return b.length > 1 ? b : null;
  };
  // Оси полос накладок: у вертикальной полосы ось по X, у горизонтальной — по Y.
  const axisOf = (s) => {
    const b = polyBox(s.poly);
    return s.vertical ? (b.x1 + b.x2) / 2 : (b.y1 + b.y2) / 2;
  };
  // Цепочка сверху — расстояния до вертикальных накладок импостов, цепочка
  // слева — до горизонтальных; границы цепочки включают края кольца.
  const xBounds = impV.length ? bounds([hBox.x1, ...impV.map(axisOf), hBox.x2]) : null;
  const yBounds = impH.length ? bounds([vBox.y1, ...impH.map(axisOf), vBox.y2]) : null;
  return {
    ringBox, hBox, vBox,
    ringW: Math.round(hBox.x2 - hBox.x1),
    ringH: Math.round(vBox.y2 - vBox.y1),
    xBounds, yBounds,
  };
}

/**
 * Спецификация накладок изделия для варианта «Чертежи накладок»: раздел
 * «Накладки» (элементы рамы и створок) и «Материалы накладок». Принадлежность
 * строки — в колонке «Деталь», как в общей спецификации.
 */
function combinedOnlayRows(blocks) {
  const rows = [{ type: 'section', title: 'Накладки' }];
  let hasElements = false;
  for (const b of blocks) {
    if (!b.onlayElementRows.length) continue;
    hasElements = true;
    for (const r of b.onlayElementRows) rows.push({ type: 'row', detail: b.title, ...r });
  }
  if (!hasElements) return [];
  let hasMaterials = false;
  for (const b of blocks) {
    if (!b.onlayMaterialRows.length) continue;
    if (!hasMaterials) {
      rows.push({ type: 'section', title: 'Материалы накладок' });
      hasMaterials = true;
    }
    for (const r of b.onlayMaterialRows) rows.push({ type: 'row', detail: b.title, ...r });
  }
  return rows;
}

// ─── Отрисовка PDF ─────────────────────────────────────────────────────

/**
 * Компактный колонтитул страницы изделия: слева — название изделия
 * (каждое изделие печатается на своей странице, отдельного названия отчёта
 * нет), справа — заказ и номер позиции. Заголовков «(продолжение)» и
 * повторов шапки таблицы нет.
 */
function drawPageHeader(page, order, item, totalItems) {
  let y = PAGE_TOP;
  const pos = item ? ` · Позиция ${item.index} из ${totalItems}` : '';
  const meta = `Заказ ${order?.number ?? '—'}${order?.customer ? ` · ${order.customer}` : ''}${pos}`;
  const metaTxt = fitText(page, meta, 8, WIDTH * 0.5);
  const metaW = page.width(metaTxt, 8);
  page.text(LEFT + WIDTH, y, 8, metaTxt, 'right', INK.muted);
  // Название изделия вместо названия отчёта: место слева свободно,
  // длинное имя не режется названиями цвета — они в строке позиции ниже.
  const title = item ? String(item.name || 'Изделие') : '';
  if (title) page.text(LEFT, y, 13, fitText(page, title, 13, WIDTH - metaW - 24), 'left', INK.ink);
  y -= 7.5;
  page.line(LEFT, y, LEFT + WIDTH, y, 1.1, 0, INK.accent);
  return y - 10;
}

/**
 * Строка позиции под шапкой страницы: номер позиции, образец цвета и
 * системная строка. Название изделия — в шапке страницы, здесь оно не
 * повторяется, поэтому длинное название цвета больше не теснит его.
 *
 * В цветном варианте образец — цвет профилей «изнутри», в варианте
 * «Чертежи накладок» — цвет накладок «снаружи» (RAL). Если цвет не задан,
 * пишем честно, что заливка по умолчанию (hex здесь печатается).
 */
function drawItemHeader(page, y, item, colored = false, onlays = false) {
  page.fillRect(LEFT, y - 2, 2.5, 12, 0, INK.accent);
  const right = `${item.systemName ? `${item.systemName} · ` : ''}${item.width} × ${item.height} мм · ${item.quantity} шт`;
  const rightTxt = fitText(page, right, 8, WIDTH * 0.44);
  const rightW = page.width(rightTxt, 8);
  // Образец цвета и название — слева от системной строки, группой.
  // Печатаем название без hex: сам цвет виден в образце, а длинная пара
  // «название · hex» мешала строке; hex остаётся только если цвета нет.
  const color = onlays ? item?.onlayColor : item?.profileColor;
  if ((colored || onlays) && color?.hex) {
    const p = color;
    const label = p.name ? String(p.name) : `${p.hex} (не задан — заливка по умолчанию)`;
    const colorTxt = fitText(page, label, 7.5, WIDTH * 0.45);
    const labelW = page.width(colorTxt, 7.5);
    const sw = 12;
    const sx = LEFT + WIDTH - rightW - labelW - sw - 10;
    page.fillRect(sx, y - 1, sw, 8, 0, p.hex);
    page.strokeRect(sx, y - 1, sw, 8, 0.5, INK.ink);
    page.text(sx + sw + 4, y, 7.5, colorTxt, 'left', INK.muted);
  }
  page.text(LEFT + WIDTH, y, 8, rightTxt, 'right', INK.muted);
  page.text(LEFT + 8, y, 11,
    `Позиция № ${item.index}`,
    'left', INK.ink);
  y -= 8;
  page.line(LEFT, y, LEFT + WIDTH, y, 0.7, 0, INK.accentLine);
  // 12 pt до заголовков чертежей: 10-пт заголовок «Рама» / «Створка»
  // поднимается над базовой линией примерно на 7 pt, поэтому при старом
  // зазоре 6 pt он пересекал разделительную линию.
  return y - 12;
}

/**
 * Единый кегль всех размерных подписей — габаритов и цепочек импостов,
 * горизонтальных и повёрнутых вертикальных. Высота цифр на чертеже не
 * должна «прыгать» от размера отрезка.
 */
const DIM_TEXT_SIZE = 8;

/** Горизонтальная размерная линия с засечками и подписью над линией. */
function dimH(page, x1, x2, y, label) {
  page.line(x1, y, x2, y, 0.5, 0, INK.ink);
  page.line(x1, y - 2.5, x1, y + 2.5, 0.5, 0, INK.ink);
  page.line(x2, y - 2.5, x2, y + 2.5, 0.5, 0, INK.ink);
  page.text((x1 + x2) / 2, y + 2.5, DIM_TEXT_SIZE, String(label), 'center', INK.ink);
}

/**
 * Вертикальная размерная линия: подпись слева от линии, повёрнута на 90°
 * против часовой стрелки (читается снизу вверх, как принято на чертежах).
 */
function dimV(page, y1, y2, x, label) {
  page.line(x, y1, x, y2, 0.5, 0, INK.ink);
  page.line(x - 2.5, y1, x + 2.5, y1, 0.5, 0, INK.ink);
  page.line(x - 2.5, y2, x + 2.5, y2, 0.5, 0, INK.ink);
  page.textRotated(x - 4, (y1 + y2) / 2, DIM_TEXT_SIZE, String(label), 90, 'center', INK.ink);
}

/**
 * Поля чертежа в pt: слева и сверху — под размерные цепочки, снизу — под
 * габарит. В режиме «только накладки» цепочки строятся по накладкам
 * импостов, поэтому поля считаются по ним (d.onlayDims), а не по дереву.
 */
function contourPads(d, onlays = false) {
  if (onlays && d?.onlayDims) {
    return {
      vertImps: [], horzImps: [],
      padL: d.onlayDims.yBounds ? 54 : 28,
      padR: 6,
      padT: d.onlayDims.xBounds ? 24 : 6,
      padB: 16,
    };
  }
  const vertImps = d.kind === 'frame' ? (d.imposts ?? []).filter((i) => i.dir === 'v') : [];
  const horzImps = d.kind === 'frame' ? (d.imposts ?? []).filter((i) => i.dir === 'h') : [];
  return {
    vertImps, horzImps,
    // Слева: при цепочке горизонтальных импостов нужны две размерные линии —
    // наружная габаритная и внутренняя цепочка, каждая со своей повёрнутой
    // подписью слева от линии. Под это резервируем 54 pt, иначе подписи
    // «2500» (габарит) и «848/1652» (цепочка) налезают друг на друга.
    padL: horzImps.length ? 54 : 28,
    padR: 6,
    padT: vertImps.length ? 24 : 6,
    padB: 16,
  };
}

/**
 * Чертёж «только накладки»: деревянные профили рамы и створок, деревянные
 * импосты и контур стекла не рисуются — на листе остаются только контуры
 * алюминиевых накладок, залитые цветом «снаружи» (RAL).
 *
 * Размеры — по накладкам, совпадают с длинами в таблице:
 *   • габарит по горизонтали — длина деталей «Низ»/«Верх» кольца накладок;
 *   • габарит по вертикали — длина деталей «Лев»/«Прав» кольца накладок;
 *   • цепочка сверху — расстояния до вертикальных накладок импостов (как в
 *     чертеже рамы);
 *   • цепочка слева — расстояния до горизонтальных накладок импостов.
 */
function drawOnlayContour(page, d, x, yTop, w, h, fixedScale = null, palette = null) {
  const dims = d?.onlayDims;
  const shapes = d?.onlayShapes ?? [];
  if (!dims || !shapes.length) return;
  const outer = d.outer;
  const wMm = outer.x2 - outer.x1;
  const hMm = outer.y2 - outer.y1;
  if (!(wMm > 0) || !(hMm > 0)) return;
  const { padL, padR, padT, padB } = contourPads(d, true);
  const availW = w - padL - padR;
  const availH = h - padT - padB;
  const fitScale = Math.min(availW / wMm, availH / hMm);
  const scale = fixedScale != null ? Math.min(fixedScale, fitScale) : fitScale;
  const drawW = wMm * scale;
  const drawH = hMm * scale;
  const ox = x + padL + (availW - drawW) / 2;
  // Низ чертежа выровнен по низу рамы, как и в обычном отчёте.
  const oy = yTop - h + padB;
  const X = (mm) => ox + (mm - outer.x1) * scale;
  const Y = (mm) => oy + (mm - outer.y1) * scale;

  // Заливка накладок цветом «снаружи»; обводка контура при любом цвете
  // заливки чёрная (INK.ink), чтобы кромки и стыки читались на любой
  // заливке.
  const fill = palette?.alu || null;
  const stroke = INK.ink;
  for (const s of shapes) {
    const pts = s.poly.map(([mx, my]) => [X(mx), Y(my)]);
    if (fill) page.fillPoly(pts, fill);
    page.strokePoly(pts, CONTOUR_PT, stroke);
  }

  const { hBox, vBox, xBounds, yBounds, ringW, ringH } = dims;

  // Габарит по горизонтали — протяжённость деталей «Низ»/«Верх» кольца.
  const dimY = oy - 13;
  page.line(X(hBox.x1), Y(hBox.y1) - 1, X(hBox.x1), dimY - 3, 0.35, 0, INK.muted);
  page.line(X(hBox.x2), Y(hBox.y1) - 1, X(hBox.x2), dimY - 3, 0.35, 0, INK.muted);
  dimH(page, X(hBox.x1), X(hBox.x2), dimY, ringW);

  // Габарит по вертикали — протяжённость деталей «Лев»/«Прав» кольца.
  // При цепочке импостов габарит идёт снаружи, цепочка — ближе к накладкам.
  const dimX = ox - (yBounds ? 40 : 13);
  page.line(X(vBox.x1) - 1, Y(vBox.y1), dimX - 3, Y(vBox.y1), 0.35, 0, INK.muted);
  page.line(X(vBox.x1) - 1, Y(vBox.y2), dimX - 3, Y(vBox.y2), 0.35, 0, INK.muted);
  dimV(page, Y(vBox.y1), Y(vBox.y2), dimX, ringH);

  // Цепочка расстояний до вертикальных накладок импостов (сверху): границы —
  // края кольца и оси полос накладок.
  if (xBounds) {
    const cy = Y(hBox.y2) + 13;
    page.line(X(xBounds[0]), cy, X(xBounds[xBounds.length - 1]), cy, 0.5, 0, INK.ink);
    for (const b of xBounds) {
      const px = X(b);
      page.line(px, cy - 2.5, px, cy + 2.5, 0.5, 0, INK.ink);
      page.line(px, Y(hBox.y2) + 1, px, cy + 2, 0.35, 0, INK.muted);
    }
    for (let i = 0; i < xBounds.length - 1; i += 1) {
      const a = X(xBounds[i]);
      const b = X(xBounds[i + 1]);
      if (b - a < 8) continue;
      dimH(page, a, b, cy, Math.round(xBounds[i + 1] - xBounds[i]));
    }
  }

  // Цепочка расстояний до горизонтальных накладок импостов (слева).
  if (yBounds) {
    const cx = ox - 25;
    page.line(cx, Y(yBounds[0]), cx, Y(yBounds[yBounds.length - 1]), 0.5, 0, INK.ink);
    for (const b of yBounds) {
      const py = Y(b);
      page.line(cx - 2.5, py, cx + 2.5, py, 0.5, 0, INK.ink);
      page.line(X(vBox.x1) - 1, py, cx + 2, py, 0.35, 0, INK.muted);
    }
    for (let i = 0; i < yBounds.length - 1; i += 1) {
      const a = Y(yBounds[i]);
      const b = Y(yBounds[i + 1]);
      if (b - a < 8) continue;
      page.textRotated(cx - 4, (a + b) / 2, DIM_TEXT_SIZE,
        String(Math.round(yBounds[i + 1] - yBounds[i])), 90, 'center', INK.ink);
    }
  }
}

/**
 * Нарисовать контурный чертёж в прямоугольнике (x, yTop, w, h).
 *
 * Контур без заливки: наружная рамка, внутренний контур, импосты (для рамы)
 * и контур стекла (для створки). Габариты вынесены размерными линиями;
 * для импостов — цепочка расстояний от края.
 *
 * @param {number|null} [fixedScale] — общий для всех чертежей изделия
 *   масштаб, pt на мм. Если не задан, чертёж вписывается в свою ячейку
 *   самостоятельно (используется только для одиночных вызовов).
 */
function drawContour(page, d, x, yTop, w, h, fixedScale = null, palette = null, onlays = false) {
  if (!d?.outer) return;
  // Режим «только накладки»: деревянные профили, импосты и стекло не
  // рисуются, остаются только контуры накладок и размеры по ним.
  if (onlays) {
    drawOnlayContour(page, d, x, yTop, w, h, fixedScale, palette);
    return;
  }
  const outer = d.outer;
  // Вписываем и центрируем по габариту рисунка: у безрамной створки стекло
  // выступает за контур, и размерная линия идёт по стеклу (см. drawingExtent).
  const ext = drawingExtent(d);
  const wMm = ext.w;
  const hMm = ext.h;
  if (!(wMm > 0) || !(hMm > 0)) return;

  const { vertImps, horzImps, padL, padR, padT, padB } = contourPads(d, false);
  // Цветной вариант: профили заливаются цветом «изнутри» (дерево/профиль).
  // Обводка контура при любом цвете заливки чёрная (INK.ink): стыки и
  // кромки читаются на любой заливке.
  const profileFill = palette?.wood || null;
  const profileStroke = INK.ink;
  const availW = w - padL - padR;
  const availH = h - padT - padB;
  const fitScale = Math.min(availW / wMm, availH / hMm);
  // Общий масштаб ряда/изделия важнее заполнения ячейки: при fixedScale
  // чертёж меньше ячейки и центрируется в ней, но остается в том же
  // масштабе, что и рама/другие створки.
  const scale = fixedScale != null ? Math.min(fixedScale, fitScale) : fitScale;
  const drawW = wMm * scale;
  const drawH = hMm * scale;
  const ox = x + padL + (availW - drawW) / 2;
  // Все чертежи ряда выравниваются по нижней кромке: рама и створки стоят
  // на одной линии «по низу рамы». Свободное место остаётся сверху, поэтому
  // более низкая створка прижата вниз, а не висит по центру ячейки.
  // padB у всех чертежей одинаковый (16 pt), так что низ наружного контура
  // совпадает с низом ячейки плюс место под габаритную размерную линию.
  const oy = yTop - h + padB;
  const X = (mm) => ox + (mm - ext.x1) * scale;
  const Y = (mm) => oy + (mm - ext.y1) * scale;

  // Кольцо профилей по правилу соединения углов: контуры каждой стороны
  // (наружная и внутренняя границы) и видимые линии стыка в углах —
  // 45° на ус или торец короткой детали в длинную.
  const widths = d.widths ?? (d.inner ? {
    left: d.inner.x1 - outer.x1, bottom: d.inner.y1 - outer.y1,
    right: outer.x2 - d.inner.x2, top: outer.y2 - d.inner.y2,
  } : { left: 0, top: 0, right: 0, bottom: 0 });
  const ring = ringPolysForJoint(outer.x1, outer.y1, outer.x2, outer.y2, widths, d.joint ?? 0);
  // Сторона без профиля не рисуется — как в конструкторе (visProf): у
  // безрамного остекления у створок нет вертикальных профилей, и в чертеже
  // их быть не должно. Остальные стороны — по правилу соединения углов.
  const gone = new Set(d.goneSides ?? []);
  for (const pos of ['Лев', 'Прав', 'Верх', 'Низ']) {
    if (gone.has(pos)) continue;
    const poly = ring[pos];
    if (!Array.isArray(poly)) continue;
    const pts = poly.map(([mx, my]) => [X(mx), Y(my)]);
    if (profileFill) page.fillPoly(pts, profileFill);
    page.strokePoly(pts, CONTOUR_PT, profileStroke);
  }

  // Импосты — двойными линиями по ширине импоста.
  for (const imp of d.imposts ?? []) {
    const half = (Number(imp.width) || 0) / 2;
    if (imp.dir === 'v') {
      const x1 = imp.pos - half;
      const x2 = imp.pos + half;
      if (x2 > x1) {
        const rx = X(x1);
        const ry = Y(imp.a);
        const rw = (x2 - x1) * scale;
        const rh = (imp.b - imp.a) * scale;
        if (profileFill) page.fillRect(rx, ry, rw, rh, 0, profileFill);
        page.strokeRect(rx, ry, rw, rh, CONTOUR_PT, profileStroke);
      }
    } else {
      const y1 = imp.pos - half;
      const y2 = imp.pos + half;
      if (y2 > y1) {
        const rx = X(imp.a);
        const ry = Y(y1);
        const rw = (imp.b - imp.a) * scale;
        const rh = (y2 - y1) * scale;
        if (profileFill) page.fillRect(rx, ry, rw, rh, 0, profileFill);
        page.strokeRect(rx, ry, rw, rh, CONTOUR_PT, profileStroke);
      }
    }
  }

  // Стекло створки — внутренний контур без размеров заполнения: у створки
  // показываем только габарит и стыки профилей.
  for (const g of d.glasses ?? []) {
    page.strokeRect(X(g.x1), Y(g.y1), (g.x2 - g.x1) * scale, (g.y2 - g.y1) * scale, CONTOUR_PT, INK.ink);
  }

  // Размеры створки — по тому же правилу, что и в конструкторе
  // (planDimensions): у створки без профиля по вертикальной стороне
  // (безрамное остекление) ширина меряется по заполнению, по горизонтальной
  // — высота по заполнению. Иначе размер идёт по наружному контуру.
  const sm = d.kind === 'sash' ? sashMeasure(d) : null;
  const wSpan = sm?.fillWidth ? sm : { x1: outer.x1, x2: outer.x2, width: outer.x2 - outer.x1 };
  const hSpan = sm?.fillHeight ? sm : { y1: outer.y1, y2: outer.y2, height: outer.y2 - outer.y1 };

  // Габаритная ширина (снизу). У створки по заполнению выносные линии
  // идут от углов стекла, у остальных — от углов контура.
  const dimY = oy - 13;
  const wExtY = sm?.fillWidth && sm.glass ? Y(sm.glass.y1) : oy - 1;
  page.line(X(wSpan.x1), wExtY, X(wSpan.x1), dimY - 3, 0.35, 0, INK.muted);
  page.line(X(wSpan.x2), wExtY, X(wSpan.x2), dimY - 3, 0.35, 0, INK.muted);
  dimH(page, X(wSpan.x1), X(wSpan.x2), dimY, Math.round(wSpan.width));

  // Габаритная высота (слева). Если есть цепочка горизонтальных импостов,
  // габаритная линия идёт снаружи (левее), цепочка — ближе к раме:
  // [подпись габарита] | [подпись цепочки] | рама. Так подписи не
  // оказываются в узком коридоре между двумя линиями и не налезают.
  const dimX = ox - (horzImps.length ? 40 : 13);
  const hExtX = sm?.fillHeight && sm.glass ? X(sm.glass.x1) : ox - 1;
  page.line(hExtX, Y(hSpan.y1), dimX - 3, Y(hSpan.y1), 0.35, 0, INK.muted);
  page.line(hExtX, Y(hSpan.y2), dimX - 3, Y(hSpan.y2), 0.35, 0, INK.muted);
  dimV(page, Y(hSpan.y1), Y(hSpan.y2), dimX, Math.round(hSpan.height));

  // Цепочка расстояний для вертикальных импостов (сверху).
  if (vertImps.length) {
    const positions = [...new Set(vertImps.map((i) => Number(i.pos)).filter((v) => v > outer.x1 && v < outer.x2))]
      .sort((a, b) => a - b);
    const bounds = [outer.x1, ...positions, outer.x2];
    const cy = oy + drawH + 13;
    page.line(X(bounds[0]), cy, X(bounds[bounds.length - 1]), cy, 0.5, 0, INK.ink);
    for (const b of bounds) {
      const px = X(b);
      page.line(px, cy - 2.5, px, cy + 2.5, 0.5, 0, INK.ink);
      page.line(px, oy + drawH + 1, px, cy + 2, 0.35, 0, INK.muted);
    }
    for (let i = 0; i < bounds.length - 1; i += 1) {
      const a = X(bounds[i]);
      const b = X(bounds[i + 1]);
      if (b - a < 8) continue;
      dimH(page, a, b, cy, Math.round(bounds[i + 1] - bounds[i]));
    }
  }

  // Цепочка расстояний для горизонтальных импостов (слева).
  if (horzImps.length) {
    const positions = [...new Set(horzImps.map((i) => Number(i.pos)).filter((v) => v > outer.y1 && v < outer.y2))]
      .sort((a, b) => a - b);
    const bounds = [outer.y1, ...positions, outer.y2];
    const cx = ox - 25;
    page.line(cx, Y(bounds[0]), cx, Y(bounds[bounds.length - 1]), 0.5, 0, INK.ink);
    for (const b of bounds) {
      const py = Y(b);
      page.line(cx - 2.5, py, cx + 2.5, py, 0.5, 0, INK.ink);
      page.line(ox - 1, py, cx + 2, py, 0.35, 0, INK.muted);
    }
    for (let i = 0; i < bounds.length - 1; i += 1) {
      const a = Y(bounds[i]);
      const b = Y(bounds[i + 1]);
      if (b - a < 8) continue;
      const text = String(Math.round(bounds[i + 1] - bounds[i]));
      // Подписи вдоль вертикальной цепочки — тоже повёрнуты на 90°.
      page.textRotated(cx - 4, (a + b) / 2, DIM_TEXT_SIZE, text, 90, 'center', INK.ink);
    }
  }
}

/** Шапка таблицы спецификации под чертежом. */
function drawTableHeader(page, y) {
  const { headH, headSize } = tableStyle;
  page.fillRect(INNER_X, y - headH, INNER_W, headH, 0, INK.surface);
  let cx = INNER_X;
  for (const c of COLS) {
    const label = c.label.toUpperCase();
    let size = headSize;
    while (size > 5.0 && page.width(label, size) > c.w - 8) size -= 0.2;
    const tx = c.align === 'right' ? cx + c.w - 3 : c.align === 'center' ? cx + c.w / 2 : cx + 2;
    page.text(tx, y - (headH + size * 0.72) / 2, size, label, c.align, INK.muted);
    cx += c.w;
  }
  page.line(INNER_X, y - headH, INNER_X + INNER_W, y - headH, 0.7, 0, INK.accentLine);
  return y - headH;
}

/** Строка данных таблицы. Размер шрифта подбирается под высоту строки. */
function drawDataRow(page, y, row, zebra) {
  const { rowH, nameSize, noteSize, unitSize, detailSize } = tableStyle;
  if (zebra) page.fillRect(INNER_X, y - rowH, INNER_W, rowH, 0, INK.surface);
  let cx = INNER_X;
  for (const c of COLS) {
    const raw = String(row[c.key] ?? '');
    let size = c.kind === 'note' ? noteSize
      : c.kind === 'unit' ? unitSize
        : c.kind === 'detail' ? detailSize : nameSize;
    const maxW = c.w - (c.kind === 'detail' ? 4 : 6);
    while (size > 5.2 && page.width(raw, size) > maxW) size -= 0.2;
    const txt = page.width(raw, size) <= maxW ? raw : fitText(page, raw, size, maxW);
    const tx = c.align === 'right' ? cx + c.w - 3 : c.align === 'center' ? cx + c.w / 2 : cx + 2;
    const baseline = y - rowH / 2 - size * 0.36;
    const color = c.kind === 'note' ? INK.muted : c.kind === 'detail' ? INK.accent : INK.ink;
    page.text(tx, baseline, size, txt, c.align, color);
    cx += c.w;
  }
  return y - rowH;
}

/** Строка-раздел таблицы («Элементы», «Материалы из спецификации элементов»). */
function drawSectionRow(page, y, title) {
  const { sectionH, nameSize } = tableStyle;
  page.fillRect(INNER_X, y - sectionH, INNER_W, sectionH, 0, INK.surface);
  page.fillRect(INNER_X, y - sectionH, 2, sectionH, 0, INK.accent);
  const size = clamp(nameSize - 0.3, 6.2, 7.5);
  page.text(INNER_X + 6, y - (sectionH + size * 0.72) / 2, size, title, 'left', INK.ink);
  return y - sectionH;
}

// ─── Чертежи и адаптивная вёрстка изделия ──────────────────────────────

const DRAW_TITLE_SIZE = 10;
const DRAW_SUB_SIZE = 6.5;
const DRAW_SUB_LINE = 7.5;
const DRAW_HEAD_PAD = 2.5;
// Вертикальный зазор после ряда чертежей. Внизу ячейки уже нарисована
// размерная линия с подписью (она входит в padB), поэтому 6 pt не хватало:
// заголовок следующего ряда створок наезжал на цифры габарита.
const DRAW_GAP = 10;
/** Горизонтальные зазоры между чертежами: после рамы — просторнее. */
// Зазор после рамы: 24 pt + ещё 20% по просьбе заказчика (28.8 pt).
const DRAW_FRAME_GAP = 24 * 1.2;
const DRAW_SASH_GAP = 8;

/** Зазор перед чертежом в ряду: между рамой и створками больше свободного места. */
function drawingGap(prevBlock, block) {
  return prevBlock?.drawing?.kind === 'frame' || block?.drawing?.kind === 'frame'
    ? DRAW_FRAME_GAP
    : DRAW_SASH_GAP;
}

/**
 * Разбить подпись на строки по разделителям « · » и словам, чтобы она
 * влезла в колонку рядом со своим чертежом. В узких колонках (много створок)
 * габарит переносится на две строки, а не обрезается многоточием.
 */
function wrapTokens(page, text, size, maxW) {
  const tokens = String(text ?? '').split(' · ').map((t) => t.trim()).filter(Boolean);
  if (!tokens.length) return [];
  const lines = [];
  let cur = '';
  const append = (piece, sep) => {
    const next = cur ? `${cur}${sep}${piece}` : piece;
    if (!cur || page.width(next, size) <= maxW) { cur = next; return; }
    lines.push(cur);
    cur = piece;
  };
  for (const tok of tokens) {
    if (page.width(tok, size) <= maxW) {
      append(tok, ' · ');
      continue;
    }
    if (cur) { lines.push(cur); cur = ''; }
    for (const word of tok.split(/\s+/).filter(Boolean)) {
      append(page.width(word, size) <= maxW ? word : fitText(page, word, size, maxW), ' ');
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/**
 * Метрики чертежа блока: габарит в мм, поля и минимальная ширина колонки,
 * при которой заголовок и подпись читаются целиком.
 */
function blockMetrics(page, block, onlays = false) {
  const d = block.drawing;
  if (!d?.outer) return null;
  const ext = drawingExtent(d);
  const wMm = ext.w;
  const hMm = ext.h;
  if (!(wMm > 0) || !(hMm > 0)) return null;
  const pads = contourPads(d, onlays);
  const titleW = page.width(block.title, DRAW_TITLE_SIZE) + 8;
  // У створки подпись короткая по смыслу («габарит 500 × 800 мм · 5 шт»),
  // поэтому колонку сразу проектируем под неё целиком. У рамы полная
  // подпись содержит проём и импосты — для минимальной ширины используем
  // компактный габарит, а полная строка печатается, если помещается.
  const subText = d.kind === 'sash'
    ? (block.subtitle || block.shortSubtitle || '')
    : (block.shortSubtitle || block.subtitle || '');
  const subW = subText ? page.width(subText, DRAW_SUB_SIZE) + 8 : 0;
  return {
    wMm, hMm, ...pads,
    minCellW: Math.max(titleW, subW, 36),
  };
}

/** Подписи и высоты одного ряда ячеек при общем масштабе. */
function prepareRow(page, cells, scale) {
  let headerH = 0;
  let contentH = 0;
  for (const cell of cells) {
    const b = cell.block;
    const maxTextW = Math.max(24, cell.cellW - 6);
    const lines = [];
    if (b.subtitle) {
      let text = b.subtitle;
      // В узкой колонке длинная подпись заменяется короткой
      // («360 × 1439 мм · 12 шт» вместо «габарит 360 × 1439 мм · 12 шт»).
      if (page.width(text, DRAW_SUB_SIZE) > maxTextW && b.shortSubtitle
        && page.width(b.shortSubtitle, DRAW_SUB_SIZE) <= maxTextW) {
        text = b.shortSubtitle;
      }
      lines.push(...wrapTokens(page, text, DRAW_SUB_SIZE, maxTextW));
    }
    cell.subs = lines;
    headerH = Math.max(headerH,
      DRAW_TITLE_SIZE + Math.max(1, lines.length) * DRAW_SUB_LINE + DRAW_HEAD_PAD);
    const m = cell.metrics;
    contentH = Math.max(contentH, m ? m.hMm * scale + m.padT + m.padB : 24);
  }
  const width = cells.reduce((s, c, i) => s + c.cellW + (i > 0 ? c.gapBefore : 0), 0);
  const cap = DRAW_CAPS[Math.min(Math.max(cells.length, 1), 7)] ?? DRAW_CAPS[7];
  return {
    cells, width, headerH, contentH, cap,
    height: headerH + contentH + DRAW_GAP,
  };
}

/**
 * Разложить чертежи при общем масштабе scale.
 *
 * mode = 'single' — все в один ряд (предпочтительно);
 * mode = 'wrap'   — по ширине страницы, лишние переносятся на следующие
 *                   ряды (рама сверху, створки под ней).
 */
function layoutAtScale(page, blocks, metrics, scale, mode) {
  const cellOf = (block, i) => {
    const m = metrics[i];
    return {
      block,
      metrics: m,
      cellW: m ? Math.max(m.minCellW, m.wMm * scale + m.padL + m.padR) : 120,
      gapBefore: 0,
    };
  };
  const rowsCells = [];
  if (mode === 'single') {
    if (blocks.length) {
      const cells = blocks.map(cellOf);
      for (let i = 1; i < cells.length; i += 1) {
        cells[i].gapBefore = drawingGap(cells[i - 1].block, cells[i].block);
      }
      rowsCells.push(cells);
    }
  } else {
    // При переносе рама идёт отдельным верхним рядом на всю ширину, а
    // створки — рядами под ней: так и рама, и створки получают наибольший
    // общий масштаб, а не «прилипают» к раме по одной.
    const pack = (cells) => {
      let cur = [];
      let curW = 0;
      for (const cell of cells) {
        const gap = cur.length ? drawingGap(cur[cur.length - 1].block, cell.block) : 0;
        const need = curW + gap + cell.cellW;
        if (cur.length && need > INNER_W + 1e-6) {
          rowsCells.push(cur);
          cur = [];
          curW = 0;
        }
        if (cur.length) {
          cell.gapBefore = gap;
          curW = need;
        } else {
          cell.gapBefore = 0;
          curW = cell.cellW;
        }
        cur.push(cell);
      }
      if (cur.length) rowsCells.push(cur);
    };
    const frameIdx = blocks.findIndex((b) => b.drawing?.kind === 'frame');
    if (frameIdx >= 0) {
      pack([cellOf(blocks[frameIdx], frameIdx)]);
      pack(blocks.map((b, i) => ({ b, i }))
        .filter(({ i }) => i !== frameIdx)
        .map(({ b, i }) => cellOf(b, i)));
    } else {
      pack(blocks.map(cellOf));
    }
  }
  const rows = rowsCells.map((cells) => prepareRow(page, cells, scale));
  const totalH = rows.reduce((s, r) => s + r.height, 0);
  const widthOk = rows.every((r) => r.width <= INNER_W + 0.05);
  const capsOk = rows.every((r) => r.contentH <= r.cap + 0.01);
  const minActual = Math.min(...blocks.map((b, i) => (metrics[i] ? metrics[i].hMm * scale : Infinity)));
  return { rows, totalH, widthOk, capsOk, minActual, scale, mode };
}

/** Наибольший общий масштаб для заданного способа раскладки. */
function maxLayoutFor(page, blocks, metrics, mode, drawArea) {
  const fits = (s) => {
    const layout = layoutAtScale(page, blocks, metrics, s, mode);
    return layout.widthOk && layout.capsOk && layout.totalH <= drawArea + 0.05
      ? layout : null;
  };
  if (!fits(0.0001)) return null;
  let lo = 0.0001;
  let hi = 1; // 1 pt на мм — заведомо больше любого разумного масштаба
  const top = fits(hi);
  if (top) return top;
  for (let i = 0; i < 24; i += 1) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid; else hi = mid;
  }
  return fits(lo);
}

/**
 * Выбрать раскладку чертежей при общем масштабе.
 *
 * Сначала пробуем поставить все чертежи в один ряд. Если при общем
 * масштабе они получаются слишком мелкими (или не помещаются по ширине),
 * переносим друг под друга и ищем наибольший масштаб для такой раскладки.
 */
function chooseLayout(page, blocks, metrics, drawArea) {
  const single = maxLayoutFor(page, blocks, metrics, 'single', drawArea);
  if (single && single.minActual >= MIN_SHARED_DRAW) return single;
  const wrapped = maxLayoutFor(page, blocks, metrics, 'wrap', drawArea);
  if (wrapped && (!single || wrapped.scale >= single.scale)) return wrapped;
  return single ?? null;
}

/** Параметры таблицы под выбранную высоту строки. */
function styleForRowHeight(rowH) {
  const nameSize = clamp(rowH - 3.0, 5.8, 8.0);
  return {
    rowH,
    sectionH: clamp(rowH + 1.5, 10.5, 15),
    headH: clamp(rowH + 0.5, 10.5, 14),
    headSize: clamp(rowH - 3.4, 5.6, 6.8),
    nameSize,
    noteSize: Math.max(5.8, nameSize - 0.7),
    unitSize: Math.max(5.6, nameSize - 0.4),
    detailSize: Math.max(5.8, nameSize - 0.6),
  };
}

/**
 * Подобрать вёрстку изделия так, чтобы оно целиком поместилось на одной
 * странице: от обычных строк 13 pt до плотных ~9 pt. Все чертежи изделия
 * печатаются в одном масштабе; если в один ряд при этом масштабе они не
 * помещаются или выходят слишком мелкими — раскладываются по рядам.
 */
function planItem(ctx, item, blocks, rows = item.specRows ?? [], reserveH = 0, onlays = false) {
  const page = ctx.page;
  const metrics = blocks.map((b) => blockMetrics(page, b, onlays));
  const avail = ctx.y - BOTTOM - reserveH;
  const dataCount = rows.filter((r) => r.type !== 'section').length;
  const secCount = rows.length - dataCount;
  const tableH = (style) => (rows.length
    ? style.headH + secCount * style.sectionH + dataCount * style.rowH
    : 0);
  let chosen = null;
  let fallback = null;
  for (let i = 0; i <= 25; i += 1) {
    const rh = Math.round((13 - i * 0.2) * 10) / 10;
    if (rh < 8.0) break;
    const style = styleForRowHeight(rh);
    const tH = tableH(style);
    if (!blocks.length) {
      if (ITEM_HEAD_H + tH <= avail) { chosen = { style, tH, layout: null }; break; }
      continue;
    }
    const drawArea = avail - ITEM_HEAD_H - tH;
    if (drawArea <= 0) continue;
    const layout = chooseLayout(page, blocks, metrics, drawArea);
    if (!layout) continue;
    const candidate = { style, tH, layout };
    if (layout.minActual >= MIN_SHARED_DRAW) { chosen = candidate; break; }
    // Если порог читаемости не достигается (например, масштаб ограничен
    // шириной страницы и от высоты строки уже не зависит), оставляем вариант
    // с самым крупным чертежом; при равенстве — более крупную таблицу.
    if (!fallback || layout.minActual > fallback.layout.minActual + 1e-6) {
      fallback = candidate;
    }
  }
  if (!chosen) chosen = fallback;
  if (!chosen) {
    // Совсем не хватает места: минимальные строки и минимально возможный
    // масштаб, но изделие всё равно остаётся на одной странице.
    const style = styleForRowHeight(8.0);
    const tH = tableH(style);
    const drawArea = Math.max(40, avail - ITEM_HEAD_H - tH);
    const layout = blocks.length
      ? (maxLayoutFor(page, blocks, metrics, 'wrap', drawArea)
        ?? layoutAtScale(page, blocks, metrics, 0.001, 'wrap'))
      : null;
    chosen = { style, tH, layout };
  }
  return chosen;
}

/**
 * Нарисовать ряды чертежей позиции в общем масштабе. Соединение углов
 * видно на самих чертежах (линия стыка в углах); отдельная подпись под
 * чертежами больше не печатается.
 */
function drawItemDrawings(ctx, plan, palette = null, onlays = false) {
  const layout = plan.layout;
  if (!layout) return;
  for (const row of layout.rows) {
    const x0 = INNER_X + (INNER_W - row.width) / 2;
    let cx = x0;
    for (let ci = 0; ci < row.cells.length; ci += 1) {
      const cell = row.cells[ci];
      if (ci > 0) cx += cell.gapBefore;
      const b = cell.block;
      ctx.page.text(cx + 1, ctx.y, DRAW_TITLE_SIZE,
        fitText(ctx.page, b.title, DRAW_TITLE_SIZE, cell.cellW - 4), 'left', INK.accent);
      let sy = ctx.y - 10;
      for (const line of cell.subs) {
        ctx.page.text(cx + 1, sy, DRAW_SUB_SIZE, line, 'left', INK.muted);
        sy -= DRAW_SUB_LINE;
      }
      const dTop = ctx.y - row.headerH;
      if (b.drawing) {
        drawContour(ctx.page, b.drawing, cx, dTop, cell.cellW, row.contentH, layout.scale, palette, onlays);
      } else {
        ctx.page.text(cx + 2, dTop - 10, 7, 'Чертёж недоступен', 'left', INK.muted);
      }
      cx += cell.cellW;
    }
    ctx.y -= row.height;
  }
}

/** Общая спецификация изделия: шапка, два раздела и все строки подряд. */
function drawCombinedSpec(ctx, rows) {
  if (!rows?.length) return;
  ctx.y = drawTableHeader(ctx.page, ctx.y);
  let rowIdx = 0;
  let firstInSection = true;
  for (const row of rows) {
    if (row.type === 'section') {
      ctx.y = drawSectionRow(ctx.page, ctx.y, row.title);
      rowIdx = 0;
      firstInSection = true;
    } else {
      ctx.y = drawDataRow(ctx.page, ctx.y, row, !firstInSection && rowIdx % 2 === 1);
      rowIdx += 1;
      firstInSection = false;
    }
  }
}

/**
 * Собрать PDF отчёта «Чертежи рамы и створок».
 *
 * Каждое изделие занимает ровно одну страницу: начинается с заголовка
 * позиции и заканчивается своей спецификацией. Вёрстка подбирается под
 * объём изделия (см. planItem).
 *
 * @param {object} order
 * @param {{db?: object, fontPath?: string, data?: object, colored?: boolean, onlays?: boolean}} [opts]
 *   colored — цветной вариант: профили заливаются цветом изделия «изнутри»
 *   (дерево/профиль), образец цвета с названием печатается в шапке позиции.
 *   onlays — вариант «Чертежи накладок»: рисуются только алюминиевые накладки
 *   (деревянные профили, импосты и стекло скрыты) и размеры по накладкам —
 *   габариты и цепочки равны длинам накладок; накладки заливаются цветом
 *   «снаружи» (RAL), таблица — только накладки и их материалы; образец цвета
 *   в строке позиции — цвет накладок.
 * @returns {{buffer: Buffer, pages: number, ops: string[][], blocks: object}}
 */
export function renderFrameReportPdf(order, opts = {}) {
  const data = opts.data ?? frameReportData(order, opts);
  const doc = new PdfDocument(opts.fontPath);
  const totalItems = data.items.length;
  const colored = !!opts.colored;
  const onlays = !!opts.onlays;

  if (!totalItems) {
    const page = doc.page();
    const ctx = { doc, page, y: 0, order };
    ctx.y = drawPageHeader(page, order, null, 0);
    page.text(LEFT, ctx.y - 6, 9,
      'В заказе нет изделий с сохранённой схемой, в которой есть рама или створки.', 'left', INK.muted);
  }

  for (const item of data.items) {
    const page = doc.page();
    const ctx = { doc, page, y: 0, order };
    ctx.y = drawPageHeader(page, order, item, totalItems);
    // В варианте накладок таблица — только накладки и их материалы, а у
    // изделия без накладок (например, безрамное остекление) вместо таблицы
    // печатается пояснение; место под него резервируем при планировке.
    const onlayRows = onlays ? (item.onlaySpecRows ?? []) : [];
    const hasOnlays = onlayRows.length > 0;
    const drawOnlayMode = onlays && hasOnlays;
    const baseBlocks = item.blocks ?? [item.frame, ...(item.sashes ?? [])].filter(Boolean);
    // В режиме «только накладки» подписи под чертежами — тоже по накладкам
    // («накладки 2460 × 2260 мм»), а не по деревянному габариту изделия.
    // У изделий без накладок остаётся обычный чертёж с габаритом изделия.
    const blocks = drawOnlayMode
      ? baseBlocks.map((b) => ({
        ...b,
        subtitle: b.onlaySubtitle || b.subtitle,
        shortSubtitle: b.onlayShortSubtitle || b.shortSubtitle,
      }))
      : baseBlocks;
    const rows = onlays ? onlayRows : (item.specRows ?? []);
    const noteH = onlays && !hasOnlays ? 14 : 0;
    const plan = planItem(ctx, item, blocks, rows, noteH, drawOnlayMode);
    tableStyle = plan.style;
    // Параметры раскладки сохраняем в данных: по ним видно, что все чертежи
    // изделия напечатаны в одном масштабе и какие из них попали в один ряд.
    item.layout = plan.layout ? {
      scale: plan.layout.scale,
      mode: plan.layout.mode,
      minActual: plan.layout.minActual,
      rowH: plan.style.rowH,
      rows: plan.layout.rows.map((r) => r.cells.map((c) => c.block.title)),
    } : null;
    ctx.y = drawItemHeader(page, ctx.y, item, colored, drawOnlayMode);
    if (plan.layout) {
      drawItemDrawings(ctx, plan, colored || drawOnlayMode ? item.palette : null, drawOnlayMode);
    }
    if (noteH) {
      page.text(INNER_X, ctx.y - 10, 9,
        'В этом изделии алюминиевые накладки не предусмотрены: система без наружных накладок.',
        'left', INK.muted);
      ctx.y -= noteH;
    }
    drawCombinedSpec(ctx, rows);
  }

  // Колонтитулы с номерами страниц.
  const total = doc.pages.length;
  doc.pages.forEach((p, i) => {
    p.line(LEFT, FOOTER_Y + 8, LEFT + WIDTH, FOOTER_Y + 8, 0.5, 0, INK.line);
    p.text(PAGE_W - MARGIN, FOOTER_Y, 7, `Стр. ${i + 1} из ${total}`, 'right', INK.muted);
  });

  return {
    buffer: doc.toBuffer(),
    pages: total,
    ops: doc.pages.map((p) => p.ops),
    blocks: data,
  };
}
