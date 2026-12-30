/**
 * Отчёт «Чертежи рамы и створок».
 *
 * Для каждой позиции заказа, где есть сохранённая схема изделия, печатается:
 *   • контурный чертёж рамы с габаритами, проёмом и импостами;
 *   • под ним — спецификация элементов рамы (название из базы, количество,
 *     длина) и материалы из спецификаций этих элементов, если они заданы;
 *   • то же для каждой створки: контурный чертёж с габаритом (и размером
 *     стекла), спецификация элементов створки и её материалы.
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
 */

import { buildGeometry } from '../core/schemaBuilder.js';
import { buildElementSpecLines } from '../core/elementSpec.js';
import { applyConstructiveFromDb } from '../store/constructive.js';
import { getConstructive, resolveSystemId, getSystem } from '../store/systems.js';
import { listSpecRulesForOrder } from '../store/db.js';
import { listUnits } from '../store/materials.js';
import { PdfDocument, INK, MARGIN, PAGE_W, PAGE_H, fitText } from './pdfCore.js';

// ─── Константы страницы ────────────────────────────────────────────────

const LEFT = MARGIN;
const WIDTH = PAGE_W - 2 * MARGIN;
const PAD = 12;
const INNER_X = LEFT + PAD;
const INNER_W = WIDTH - 2 * PAD;
const ROW_H = 14;
const DRAW_H = 205;
/** Ниже этой линии контент не рисуем: там колонтитул. */
const BOTTOM = MARGIN + 28;
const FOOTER_Y = MARGIN - 6;
/** Минимальная высота блока «заголовок + чертёж + шапка таблицы + 3 строки». */
const MIN_BLOCK_H = 24 + DRAW_H + 17 + 3 * ROW_H + 8;

const PROFILE_GROUP_LABEL = { 'Рама': 'Профиль рамы', 'Створка': 'Профиль створки', 'Импост': 'Импост' };
const ONLAY_GROUP_LABEL = {
  frame: 'Накладка рамы', sash: 'Накладка створки', impost: 'Накладка импоста', 'erker-onlay': 'Накладка эркера',
};

/** Колонки таблицы под чертежом. Сумма ширин = INNER_W. */
const COLS = [
  { key: 'name', label: 'Наименование', w: 196, align: 'left', size: 8 },
  { key: 'qty', label: 'Кол-во', w: 36, align: 'right', size: 8 },
  { key: 'unit', label: 'Ед.', w: 28, align: 'center', size: 7.5 },
  { key: 'lengthMm', label: 'Длина, мм', w: 48, align: 'right', size: 8 },
  { key: 'totalM', label: 'Всего, м', w: 46, align: 'right', size: 8 },
  { key: 'note', label: 'Примечание', w: 137, align: 'left', size: 7 },
];

// ─── Мелкие помощники данных ───────────────────────────────────────────

const alive = (x) => x && !x._removed;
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
    ...profiles.filter((p) => !sashSet.has(p.cnstr) && p.elm_type !== 'Створка'),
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

/** Внутренний контур: отступ от наружного по ширине профилей сторон. */
function innerRect(outer, records, fallbackWidth) {
  const widths = records.filter((r) => r.kind === 'profile' && Number(r.raw?.width) > 0).map((r) => Number(r.raw.width));
  const base = widths.length ? widths[0] : fallbackWidth;
  const wLeft = profileWidth(records, 'Лев', base);
  const wTop = profileWidth(records, 'Верх', base);
  const wRight = profileWidth(records, 'Прав', base);
  const wBottom = profileWidth(records, 'Низ', base);
  const inner = {
    x1: outer.x1 + wLeft, y1: outer.y1 + wBottom,
    x2: outer.x2 - wRight, y2: outer.y2 - wTop,
  };
  return inner.x2 > inner.x1 && inner.y2 > inner.y1 ? inner : null;
}

/** Дерево чертежа рамы. */
function makeFrameUpdate(frameRecords, constructive) {
  const profs = frameRecords.filter((r) => r.kind === 'profile');
  const outer = bboxOfProfiles(profs);
  if (!outer) return null;
  const inner = innerRect(outer, profs, Number(constructive.frame) || 66);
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
  return { kind: 'frame', outer, inner, imposts: imps };
}

/** Дерево чертежа створки. */
function makeSashDrawing(sashRecords, glasses, constructive) {
  const profs = sashRecords.filter((r) => r.kind === 'profile');
  const outer = bboxOfProfiles(profs);
  if (!outer) return null;
  const glassRects = glasses.map((g) => ({
    x1: Math.min(g.x1 ?? 0, g.x2 ?? 0), y1: Math.min(g.y1 ?? 0, g.y2 ?? 0),
    x2: Math.max(g.x1 ?? 0, g.x2 ?? 0), y2: Math.max(g.y1 ?? 0, g.y2 ?? 0),
  })).filter((g) => g.x2 > g.x1 && g.y2 > g.y1);
  const inner = glassRects.length ? null : innerRect(outer, profs, Number(constructive.sash) || 81);
  return { kind: 'sash', outer, inner, glasses: glassRects };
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

    // ─── Рама ───
    let frameBlock = null;
    {
      const drawing = makeFrameUpdate(frame, constructive);
      const elementRows = buildElementRows(db, frame, nomName);
      const materialRows = buildMaterialRows(db, schema, frame, order, systemId, rules, lookup, units);
      if (drawing || elementRows.length) {
        const fw = drawing ? Math.round(drawing.outer.x2 - drawing.outer.x1) : meta.width;
        const fh = drawing ? Math.round(drawing.outer.y2 - drawing.outer.y1) : meta.height;
        const parts = [`габарит ${fw} × ${fh} мм`];
        if (drawing?.inner) {
          parts.push(`проём ${Math.round(drawing.inner.x2 - drawing.inner.x1)} × ${Math.round(drawing.inner.y2 - drawing.inner.y1)} мм`);
        }
        if (drawing?.imposts?.length) parts.push(`импостов: ${drawing.imposts.length}`);
        frameBlock = {
          title: 'Рама',
          subtitle: parts.join(' · '),
          drawing,
          rows: tableRows(elementRows, materialRows),
          elementRows,
          materialRows,
        };
      }
    }

    // ─── Створки ───
    const sashBlocks = sashes.map((sash, si) => {
      const glasses = (geo.glasses ?? []).filter(alive).filter((g) => g.cnstr === sash.cnstr);
      const drawing = makeSashDrawing(sash.records, glasses, constructive);
      const elementRows = buildElementRows(db, sash.records, nomName);
      const materialRows = buildMaterialRows(db, schema, sash.records, order, systemId, rules, lookup, units);
      const parts = [];
      if (drawing) {
        const sw = Math.round(drawing.outer.x2 - drawing.outer.x1);
        const sh = Math.round(drawing.outer.y2 - drawing.outer.y1);
        parts.push(`габарит ${sw} × ${sh} мм`);
        if (drawing.glasses.length) {
          const gx1 = Math.min(...drawing.glasses.map((g) => g.x1));
          const gy1 = Math.min(...drawing.glasses.map((g) => g.y1));
          const gx2 = Math.max(...drawing.glasses.map((g) => g.x2));
          const gy2 = Math.max(...drawing.glasses.map((g) => g.y2));
          parts.push(`стекло ${Math.round(gx2 - gx1)} × ${Math.round(gy2 - gy1)} мм`);
        } else if (drawing.inner) {
          parts.push(`проём ${Math.round(drawing.inner.x2 - drawing.inner.x1)} × ${Math.round(drawing.inner.y2 - drawing.inner.y1)} мм`);
        }
      }
      return {
        title: sashes.length > 1 ? `Створка ${si + 1}` : 'Створка',
        subtitle: parts.join(' · '),
        drawing,
        rows: tableRows(elementRows, materialRows),
        elementRows,
        materialRows,
      };
    }).filter((b) => b.drawing || b.elementRows.length);

    if (!frameBlock && !sashBlocks.length) return;
    items.push({ ...meta, frame: frameBlock, sashes: sashBlocks });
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

// ─── Отрисовка PDF ─────────────────────────────────────────────────────

/** Заголовок страницы; возвращает y начала контента. */
function drawPageHeader(page, order, cont) {
  let y = PAGE_H - MARGIN;
  page.text(LEFT, y, cont ? 11 : 17,
    cont ? 'Чертежи рамы и створок (продолжение)' : 'Чертежи рамы и створок', 'left', INK.ink);
  y -= 8;
  page.line(LEFT, y, LEFT + WIDTH, y, cont ? 0.8 : 1.4, 0, cont ? INK.accentLine : INK.accent);
  y -= 14;
  if (!cont) {
    const meta = [
      ['Заказ', order?.number ?? '—'],
      ['Покупатель', order?.customer || '—'],
      ['Позиций в заказе', String((order?.items ?? []).length)],
    ];
    const half = Math.ceil(meta.length / 2);
    const colX = [LEFT, LEFT + WIDTH / 2];
    meta.forEach(([k, v], i) => {
      const cx = colX[i < half ? 0 : 1];
      const cy = y - (i % half) * 12;
      page.text(cx, cy, 8, `${k}:`, 'left', INK.muted);
      page.text(cx + page.width(`${k}: `, 8), cy, 9, String(v), 'left', INK.ink);
    });
    y -= half * 12;
  } else {
    page.text(LEFT, y, 8.5,
      `Заказ ${order?.number ?? ''}${order?.customer ? ` · ${order.customer}` : ''}`, 'left', INK.muted);
    y -= 10;
  }
  return y - 6;
}

/** Заголовок позиции заказа. */
function drawItemHeader(page, y, item) {
  page.fillRect(LEFT, y - 2, 2.5, 13, 0, INK.accent);
  page.text(LEFT + 8, y, 12, `Позиция № ${item.index} · ${item.name}`, 'left', INK.ink);
  const right = `${item.systemName ? `${item.systemName} · ` : ''}${item.width} × ${item.height} мм · ${item.quantity} шт`;
  page.text(LEFT + WIDTH, y, 8, fitText(page, right, 8, WIDTH * 0.48), 'right', INK.muted);
  y -= 9;
  page.line(LEFT, y, LEFT + WIDTH, y, 0.7, 0, INK.accentLine);
  return y - 10;
}

/** Заголовок блока «Рама» / «Створка» с габаритами. */
function drawBlockTitle(page, y, block) {
  page.text(INNER_X, y, 11, block.title, 'left', INK.accent);
  const tw = page.width(block.title, 11);
  if (block.subtitle) page.text(INNER_X + tw + 8, y, 8, block.subtitle, 'left', INK.muted);
  y -= 7;
  page.line(INNER_X, y, INNER_X + INNER_W, y, 0.6, 0, INK.accentLine);
  return y - 5;
}

/** Горизонтальная размерная линия с засечками и подписью над линией. */
function dimH(page, x1, x2, y, label, size = 8) {
  page.line(x1, y, x2, y, 0.5, 0, INK.ink);
  page.line(x1, y - 2.5, x1, y + 2.5, 0.5, 0, INK.ink);
  page.line(x2, y - 2.5, x2, y + 2.5, 0.5, 0, INK.ink);
  const text = String(label);
  let sz = size;
  if (page.width(text, sz) > (x2 - x1) - 3) sz = Math.max(5.5, Math.min(size, ((x2 - x1) - 3) / Math.max(1, text.length) * 1.8));
  page.text((x1 + x2) / 2, y + 2.5, sz, text, 'center', INK.ink);
}

/** Вертикальная размерная линия: подпись слева от линии. */
function dimV(page, y1, y2, x, label, size = 8) {
  page.line(x, y1, x, y2, 0.5, 0, INK.ink);
  page.line(x - 2.5, y1, x + 2.5, y1, 0.5, 0, INK.ink);
  page.line(x - 2.5, y2, x + 2.5, y2, 0.5, 0, INK.ink);
  page.text(x - 4, (y1 + y2) / 2 - 2.8, size, String(label), 'right', INK.ink);
}

/**
 * Нарисовать контурный чертёж в прямоугольнике (x, yTop, w, h).
 *
 * Контур без заливки: наружная рамка, внутренний контур, импосты (для рамы)
 * и контур стекла (для створки). Габариты вынесены размерными линиями;
 * для импостов — цепочка расстояний от края.
 */
function drawContour(page, d, x, yTop, w, h) {
  if (!d?.outer) return;
  const outer = d.outer;
  const wMm = outer.x2 - outer.x1;
  const hMm = outer.y2 - outer.y1;
  if (!(wMm > 0) || !(hMm > 0)) return;

  const vertImps = d.kind === 'frame' ? (d.imposts ?? []).filter((i) => i.dir === 'v') : [];
  const horzImps = d.kind === 'frame' ? (d.imposts ?? []).filter((i) => i.dir === 'h') : [];
  const padL = horzImps.length ? 50 : 34;
  const padR = 10;
  const padT = vertImps.length ? 30 : 10;
  const padB = 24;
  const availW = w - padL - padR;
  const availH = h - padT - padB;
  const scale = Math.min(availW / wMm, availH / hMm);
  const drawW = wMm * scale;
  const drawH = hMm * scale;
  const ox = x + padL + (availW - drawW) / 2;
  const oy = yTop - padT - (availH - drawH) / 2 - drawH;
  const X = (mm) => ox + (mm - outer.x1) * scale;
  const Y = (mm) => oy + (mm - outer.y1) * scale;

  // Наружный контур.
  page.strokeRect(ox, oy, drawW, drawH, 1.2, INK.ink);

  // Внутренний контур рамы / створки.
  if (d.inner) {
    page.strokeRect(X(d.inner.x1), Y(d.inner.y1),
      (d.inner.x2 - d.inner.x1) * scale, (d.inner.y2 - d.inner.y1) * scale, 0.9, INK.ink);
  }

  // Импосты — двойными линиями по ширине импоста.
  for (const imp of d.imposts ?? []) {
    const half = (Number(imp.width) || 0) / 2;
    if (imp.dir === 'v') {
      const x1 = imp.pos - half;
      const x2 = imp.pos + half;
      if (x2 > x1) page.strokeRect(X(x1), Y(imp.a), (x2 - x1) * scale, (imp.b - imp.a) * scale, 0.8, INK.ink);
    } else {
      const y1 = imp.pos - half;
      const y2 = imp.pos + half;
      if (y2 > y1) page.strokeRect(X(imp.a), Y(y1), (imp.b - imp.a) * scale, (y2 - y1) * scale, 0.8, INK.ink);
    }
  }

  // Стекло створки — внутренний контур.
  for (const g of d.glasses ?? []) {
    page.strokeRect(X(g.x1), Y(g.y1), (g.x2 - g.x1) * scale, (g.y2 - g.y1) * scale, 0.9, INK.ink);
    const gw = Math.round(g.x2 - g.x1);
    const gh = Math.round(g.y2 - g.y1);
    const pxW = (g.x2 - g.x1) * scale;
    const pxH = (g.y2 - g.y1) * scale;
    if (pxW > 34 && pxH > 18) {
      page.text(X((g.x1 + g.x2) / 2), Y((g.y1 + g.y2) / 2) - 2.8, 7, `${gw} × ${gh}`, 'center', INK.muted);
    }
  }

  // Габаритная ширина (снизу).
  const dimY = oy - 13;
  page.line(ox, oy - 1, ox, dimY - 3, 0.35, 0, INK.muted);
  page.line(ox + drawW, oy - 1, ox + drawW, dimY - 3, 0.35, 0, INK.muted);
  dimH(page, ox, ox + drawW, dimY, Math.round(wMm), 8);

  // Габаритная высота (слева).
  const dimX = ox - 13;
  page.line(ox - 1, oy, dimX - 3, oy, 0.35, 0, INK.muted);
  page.line(ox - 1, oy + drawH, dimX - 3, oy + drawH, 0.35, 0, INK.muted);
  dimV(page, oy, oy + drawH, dimX, Math.round(hMm), 8);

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
      dimH(page, a, b, cy, Math.round(bounds[i + 1] - bounds[i]), 6.5);
    }
  }

  // Цепочка расстояний для горизонтальных импостов (слева).
  if (horzImps.length) {
    const positions = [...new Set(horzImps.map((i) => Number(i.pos)).filter((v) => v > outer.y1 && v < outer.y2))]
      .sort((a, b) => a - b);
    const bounds = [outer.y1, ...positions, outer.y2];
    const cx = ox - 27;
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
      page.text(cx - 4, (a + b) / 2 - 2.5, 6.5, text, 'right', INK.ink);
    }
  }
}

/** Шапка таблицы спецификации под чертежом. */
function drawTableHeader(page, y) {
  // Высота полосы 15 pt: текст сидит по центру, а строка-раздел ниже
  // начинается ровно под полосой и не перекрывает нижнюю часть букв.
  page.fillRect(INNER_X, y - 15, INNER_W, 15, 0, INK.surface);
  let cx = INNER_X;
  for (const c of COLS) {
    const label = c.label.toUpperCase();
    let size = 6.8;
    while (size > 5.4 && page.width(label, size) > c.w - 8) size -= 0.3;
    const tx = c.align === 'right' ? cx + c.w - 4 : c.align === 'center' ? cx + c.w / 2 : cx + 2;
    page.text(tx, y - 11.5, size, label, c.align, INK.muted);
    cx += c.w;
  }
  page.line(INNER_X, y - 15, INNER_X + INNER_W, y - 15, 0.7, 0, INK.accentLine);
  return y - 15;
}

/** Строка данных таблицы. */
function drawDataRow(page, y, row, zebra) {
  if (zebra) page.fillRect(INNER_X, y - ROW_H, INNER_W, ROW_H, 0, INK.surface);
  let cx = INNER_X;
  for (const c of COLS) {
    const raw = String(row[c.key] ?? '');
    // Длинное название материала лучше напечатать чуть мельче, чем
    // обрезать: в спецификации важно видеть наименование целиком.
    // Многоточие остаётся только для совсем длинных строк.
    let size = c.size;
    const maxW = c.w - 6;
    while (size > 6.2 && page.width(raw, size) > maxW) size -= 0.2;
    const txt = page.width(raw, size) <= maxW ? raw : fitText(page, raw, size, maxW);
    const tx = c.align === 'right' ? cx + c.w - 4 : c.align === 'center' ? cx + c.w / 2 : cx + 2;
    page.text(tx, y - 10.3, size, txt, c.align, c.key === 'note' ? INK.muted : INK.ink);
    cx += c.w;
  }
  return y - ROW_H;
}

/** Строка-раздел таблицы («Элементы», «Материалы…»). */
function drawSectionRow(page, y, title) {
  page.fillRect(INNER_X, y - 16, INNER_W, 16, 0, INK.surface);
  page.fillRect(INNER_X, y - 16, 2, 16, 0, INK.accent);
  page.text(INNER_X + 6, y - 11.5, 7.5, title, 'left', INK.ink);
  return y - 16;
}

/**
 * Нарисовать блок «чертёж + спецификация» с переносом таблицы на страницы.
 */
function drawBlock(ctx, block) {
  if (ctx.y - MIN_BLOCK_H < BOTTOM) {
    ctx.page = ctx.doc.page();
    ctx.y = drawPageHeader(ctx.page, ctx.order, true);
  }
  ctx.y = drawBlockTitle(ctx.page, ctx.y, block);
  if (block.drawing) {
    drawContour(ctx.page, block.drawing, INNER_X, ctx.y, INNER_W, DRAW_H);
  } else {
    ctx.page.text(INNER_X, ctx.y - 16, 8.5, 'Чертёж недоступен: в схеме нет контура для этой группы.',
      'left', INK.muted);
  }
  ctx.y -= DRAW_H + 4;

  const rows = block.rows ?? [];
  ctx.y = drawTableHeader(ctx.page, ctx.y);
  let rowIdx = 0;
  let firstOnPage = true;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const h = row.type === 'section' ? 16 + 2 * ROW_H : ROW_H;
    if (ctx.y - h < BOTTOM) {
      // Продолжение таблицы на новой странице: повторяем название блока и
      // шапку колонок, чтобы строки не шли «голыми».
      ctx.page = ctx.doc.page();
      ctx.y = drawPageHeader(ctx.page, ctx.order, true);
      ctx.page.text(INNER_X, ctx.y, 9.5, `${block.title} (продолжение)`, 'left', INK.muted);
      ctx.y -= 6;
      ctx.page.line(INNER_X, ctx.y, INNER_X + INNER_W, ctx.y, 0.5, 0, INK.accentLine);
      ctx.y -= 8;
      ctx.y = drawTableHeader(ctx.page, ctx.y);
      firstOnPage = true;
    }
    if (row.type === 'section') {
      ctx.y = drawSectionRow(ctx.page, ctx.y, row.title);
      rowIdx = 0;
      firstOnPage = true;
    } else {
      ctx.y = drawDataRow(ctx.page, ctx.y, row, !firstOnPage && rowIdx % 2 === 1);
      rowIdx += 1;
      firstOnPage = false;
    }
  }
  ctx.y -= 12;
}

/**
 * Собрать PDF отчёта «Чертежи рамы и створок».
 *
 * @param {object} order
 * @param {{db?: object, fontPath?: string, data?: object}} [opts]
 * @returns {{buffer: Buffer, pages: number, ops: string[][], blocks: object}}
 */
export function renderFrameReportPdf(order, opts = {}) {
  const data = opts.data ?? frameReportData(order, opts);
  const doc = new PdfDocument(opts.fontPath);
  const ctx = { doc, page: doc.page(), y: 0, order };
  ctx.y = drawPageHeader(ctx.page, order, false);

  if (!data.items.length) {
    ctx.page.text(LEFT, ctx.y - 8, 9,
      'В заказе нет изделий с сохранённой схемой, в которой есть рама или створки.', 'left', INK.muted);
  }

  for (const item of data.items) {
    if (ctx.y - 30 - MIN_BLOCK_H < BOTTOM) {
      ctx.page = doc.page();
      ctx.y = drawPageHeader(ctx.page, order, true);
    }
    ctx.y = drawItemHeader(ctx.page, ctx.y, item);
    if (item.frame) drawBlock(ctx, item.frame);
    for (const sash of item.sashes) drawBlock(ctx, sash);
  }

  // Колонтитулы с номерами страниц.
  const total = doc.pages.length;
  doc.pages.forEach((p, i) => {
    p.line(LEFT, FOOTER_Y + 9, LEFT + WIDTH, FOOTER_Y + 9, 0.5, 0, INK.line);
    p.text(LEFT, FOOTER_Y, 7.5, 'Контурные чертежи рамы и створок · деталировка элементов и материалов.', 'left', INK.muted);
    p.text(PAGE_W - MARGIN, FOOTER_Y, 7.5, `Стр. ${i + 1} из ${total}`, 'right', INK.muted);
  });

  return {
    buffer: doc.toBuffer(),
    pages: total,
    ops: doc.pages.map((p) => p.ops),
    blocks: data,
  };
}
