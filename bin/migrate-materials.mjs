/**
 * Перенос данных из справочников MDM в новую базу номенклатуры материалов.
 *
 * Что переносим:
 *   cat_nom      → mat_items (группа по виду номенклатуры), значения характеристик
 *   cat_furns    → mat_items (Фурнитура)
 *   cat_inserts  → mat_items (Заполнения)
 *   cat_clrs     → mat_items (Цвета и покрытия)
 *
 * Ключевой момент — legacy_ref/legacy_class: конструктор ссылается на
 * профили по ref из cat_nom, поэтому после переноса он должен находить
 * свои материалы по прежнему идентификатору.
 *
 * Запуск: node bin/migrate-materials.mjs [--dry]
 */

import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { normalizeAttrName, attrCodeFromName } from '../src/store/attrNames.js';

const DRY = process.argv.includes('--dry');
const DB_PATH = process.env.DB || 'data/oknaprofi.db';
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON');

const now = () => new Date().toISOString();
const log = (...a) => console.log(...a);

// ─── Счётчики ────────────────────────────────────────────────────────
const stat = { attrs: 0, attrsExisted: 0, items: 0, itemsSkipped: 0, values: 0 };

// ─── Характеристики ──────────────────────────────────────────────────

/**
 * Создать характеристику или вернуть существующую по нормализованному имени.
 * @returns {string} id характеристики
 */
function ensureAttr({ name, group, unit, valueType = 'number', precision = 1, options = null, isKey = 0, note = null }) {
  const norm = normalizeAttrName(name);
  if (!norm) throw new Error('пустое имя характеристики: ' + name);

  const existing = db.prepare('SELECT id FROM mat_attrs WHERE name_norm = ?').get(norm);
  if (existing) { stat.attrsExisted += 1; return existing.id; }

  // Могли завести синонимом
  const byAlias = db.prepare('SELECT attr_id FROM mat_attr_aliases WHERE alias_norm = ?').get(norm);
  if (byAlias) { stat.attrsExisted += 1; return byAlias.attr_id; }

  let code = attrCodeFromName(name);
  const base = code;
  let n = 2;
  while (db.prepare('SELECT 1 FROM mat_attrs WHERE code = ?').get(code)) { code = `${base}_${n}`; n += 1; }

  const id = randomUUID();
  if (!DRY) {
    db.prepare(`INSERT INTO mat_attrs
      (id, code, name, name_norm, group_id, value_type, unit, precision, options, is_key, note, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, code, name, norm, group, valueType, unit, precision, options, isKey, note, now(), now(),
    );
  }
  stat.attrs += 1;
  return id;
}

// ─── Материалы ───────────────────────────────────────────────────────

/** Есть ли уже материал с таким legacy-ключом */
function findByLegacy(cls, ref) {
  return db.prepare('SELECT id FROM mat_items WHERE legacy_class = ? AND legacy_ref = ?').get(cls, ref);
}

/**
 * Создать материал.
 * @returns {string|null} id или null, если уже перенесён
 */
function ensureItem({ legacyClass, legacyRef, name, code = null, group, unit = null,
  priceCents = null, priceUnit = null, note = null }) {
  if (!legacyRef) { stat.itemsSkipped += 1; return null; }
  const dup = findByLegacy(legacyClass, legacyRef);
  if (dup) { stat.itemsSkipped += 1; return dup.id; }

  const id = randomUUID();
  if (!DRY) {
    db.prepare(`INSERT INTO mat_items
      (id, code, name, group_id, unit, price_cents, price_unit, note, is_active,
       legacy_ref, legacy_class, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, code, String(name ?? '').trim() || '(без названия)', group, unit,
      priceCents, priceUnit, note, 1, legacyRef, legacyClass, now(), now(),
    );
  }
  stat.items += 1;
  return id;
}

/** Записать значение характеристики */
function setValue(itemId, attrId, value) {
  if (itemId == null || attrId == null) return;
  if (value === null || value === undefined || value === '') return;
  const attr = db.prepare('SELECT value_type FROM mat_attrs WHERE id = ?').get(attrId);
  if (!attr) return;
  let num = null, text = null, bool = null;
  if (attr.value_type === 'number') {
    const n = Number(String(value).replace(',', '.'));
    if (!Number.isFinite(n)) return;
    num = n;
  } else if (attr.value_type === 'bool') {
    bool = (value === 1 || value === true || value === '1' || value === 'true') ? 1 : 0;
  } else {
    text = String(value);
  }
  if (!DRY) {
    db.prepare(`INSERT INTO mat_values (item_id, attr_id, value_num, value_text, value_bool)
      VALUES (?,?,?,?,?)
      ON CONFLICT(item_id, attr_id) DO UPDATE SET
        value_num = excluded.value_num, value_text = excluded.value_text, value_bool = excluded.value_bool`)
      .run(itemId, attrId, num, text, bool);
  }
  stat.values += 1;
}

/** Разобрать цену из формата референса: {"<тип>":{"<ключ>":[{date,currency,price}]}} */
function parsePrice(raw) {
  if (!raw) return null;
  let obj = raw;
  if (typeof raw === 'string') { try { obj = JSON.parse(raw); } catch { return null; } }
  if (!obj || typeof obj !== 'object') return null;
  let best = null;
  for (const byKey of Object.values(obj)) {
    if (!byKey || typeof byKey !== 'object') continue;
    for (const list of Object.values(byKey)) {
      if (!Array.isArray(list)) continue;
      for (const it of list) {
        const p = Number(it?.price);
        if (!Number.isFinite(p) || p <= 0) continue;
        const d = Date.parse(it?.date || 0) || 0;
        if (!best || d > best.date) best = { price: p, date: d };
      }
    }
  }
  return best ? Math.round(best.price * 100) : null;
}

/**
 * Исправить испорченную кодировку: в cat_furns значения вроде
 * «Р“Р»СѓС…РѕРµ» — это UTF-8, прочитанный как cp1251.
 */
function fixMojibake(s) {
  if (typeof s !== 'string') return s;
  if (!/[РС][Ѓ‚ѓ„…†‡€‰Љ‹ЊЌЋЏђ‘’“”•–—™љ›њќћџ]/.test(s)) return s;
  try {
    const bytes = Buffer.from(s, 'latin1');
    const fixed = bytes.toString('utf8');
    // Если после перекодировки нет символов замены — значит получилось
    if (!fixed.includes('\uFFFD') && /[а-яА-ЯёЁ]/.test(fixed)) return fixed;
  } catch { /* оставляем как есть */ }
  return s;
}

// ══════════════════════════════════════════════════════════════════════
//  1. ХАРАКТЕРИСТИКИ
// ══════════════════════════════════════════════════════════════════════

log('=== Характеристики ===');

const A = {};
const attrDefs = [
  // Геометрия
  ['Ширина', 'grp-geometry', 'mm', 'number', 1, 1],
  ['Высота', 'grp-geometry', 'mm', 'number', 1, 0],
  ['Толщина', 'grp-geometry', 'mm', 'number', 1, 0],
  ['Длина', 'grp-geometry', 'mm', 'number', 0, 0],
  ['Толщина профиля', 'grp-geometry', 'mm', 'number', 1, 0],
  // Материал
  ['Плотность', 'grp-material', 'kg', 'number', 3, 0],
  ['Объём', 'grp-material', 'm3', 'number', 3, 0],
  ['Материал', 'grp-material', null, 'text', 0, 1],
  ['Порода дерева', 'grp-material', null, 'text', 0, 0],
  ['Вид профиля', 'grp-material', null, 'text', 0, 1],
  // Цвет
  ['Цвет', 'grp-color', null, 'text', 0, 1],
  ['Код цвета', 'grp-color', null, 'text', 0, 0],
  ['RAL', 'grp-color', null, 'text', 0, 0],
  ['Покрытие', 'grp-color', null, 'text', 0, 0],
  // Цена
  ['Цена', 'grp-price', 'rub', 'number', 2, 1],
  ['Ставка цены', 'grp-price', null, 'text', 0, 0],
  // Прочее
  ['Артикул', 'grp-other', null, 'text', 0, 1],
  ['Тип заполнения', 'grp-other', null, 'text', 0, 1],
  ['Тип открывания', 'grp-other', null, 'text', 0, 1],
  ['Сторона открывания', 'grp-other', null, 'text', 0, 0],
  ['Макс. вес створки', 'grp-other', 'kg', 'number', 1, 0],
  // Склад
  ['Кратность', 'grp-stock', null, 'number', 0, 0],
];

for (const [name, group, unit, type, precision, isKey] of attrDefs) {
  A[name] = ensureAttr({ name, group, unit, valueType: type, precision, isKey });
}
log(`  создано новых: ${stat.attrs}, уже было: ${stat.attrsExisted}`);

// ══════════════════════════════════════════════════════════════════════
//  2. НОМЕНКЛАТУРА (cat_nom → mat_items)
// ══════════════════════════════════════════════════════════════════════

log('\n=== Номенклатура (cat_nom) ===');

// Вид номенклатуры → группа материалов
const kindToGroup = {
  'Профиль': 'mg-profiles',
  'Заполнение': 'mg-glazing',
  'Материал': 'mg-hardware',
  'Работа': null,
  'Услуга': null,
  'Товар': null,
  'Продукция': null,
  'Примыкание': null,
};
const kindUnit = {
  'Профиль': 'mp',
  'Заполнение': 'm2',
  'Материал': 'pcs',
};

const kinds = new Map();
try {
  for (const k of db.prepare('SELECT ref, name FROM cat_nom_kinds').all()) kinds.set(k.ref, k.name);
} catch { /* нет таблицы */ }

const nomRows = db.prepare(`SELECT ref, id, name, name_full, article, nom_kind, elm_type,
  density, volume, len, width, thickness, _price, clr, base_unit FROM cat_nom`).all();

for (const r of nomRows) {
  const kindName = kinds.get(r.nom_kind) ?? '';
  const group = kindToGroup[kindName] ?? null;
  const price = parsePrice(r._price);

  const itemId = ensureItem({
    legacyClass: 'cat.nom',
    legacyRef: r.ref,
    name: r.name || r.id || r.ref,
    code: r.article || r.id || null,
    group,
    unit: kindUnit[kindName] ?? null,
    priceCents: price,
    priceUnit: kindName === 'Профиль' ? 'mp' : kindName === 'Заполнение' ? 'm2' : 'pcs',
    note: r.name_full || null,
  });

  if (itemId == null) continue;
  if (r.article) setValue(itemId, A['Артикул'], r.article);
  if (r.elm_type) setValue(itemId, A['Вид профиля'], r.elm_type);
  if (r.width) setValue(itemId, A['Ширина'], r.width);
  if (r.thickness) setValue(itemId, A['Толщина'], r.thickness);
  if (r.len) setValue(itemId, A['Длина'], r.len);
  if (r.density) setValue(itemId, A['Плотность'], r.density);
  if (r.volume) setValue(itemId, A['Объём'], r.volume);
  if (price != null) setValue(itemId, A['Цена'], price / 100);
  if (kindName === 'Заполнение') setValue(itemId, A['Тип заполнения'], 'Заполнение');
  if (kindName) setValue(itemId, A['Материал'], kindName);
}
log(`  материалов: ${stat.items}, пропущено (уже есть): ${stat.itemsSkipped}`);

// ══════════════════════════════════════════════════════════════════════
//  3. ФУРНИТУРА (cat_furns → mat_items)
// ══════════════════════════════════════════════════════════════════════

log('\n=== Фурнитура (cat_furns) ===');
const beforeFurns = stat.items;
const furnRows = db.prepare(`SELECT ref, id, name, open_type, direction, left_right,
  flap_weight_max, is_set, is_sliding, note FROM cat_furns`).all();

for (const r of furnRows) {
  const itemId = ensureItem({
    legacyClass: 'cat.furns',
    legacyRef: r.ref,
    name: fixMojibake(r.name) || r.id || r.ref,
    code: r.id || null,
    group: 'mg-hardware',
    unit: 'pcs',
    priceUnit: 'pcs',
    note: fixMojibake(r.note) || null,
  });
  if (itemId == null) continue;
  if (r.id) setValue(itemId, A['Артикул'], r.id);
  if (r.open_type) setValue(itemId, A['Тип открывания'], fixMojibake(r.open_type));
  if (r.left_right) setValue(itemId, A['Сторона открывания'], fixMojibake(r.left_right));
  if (r.flap_weight_max) setValue(itemId, A['Макс. вес створки'], r.flap_weight_max);
}
log(`  добавлено: ${stat.items - beforeFurns}`);

// ══════════════════════════════════════════════════════════════════════
//  4. ЗАПОЛНЕНИЯ (cat_inserts → mat_items)
// ══════════════════════════════════════════════════════════════════════

log('\n=== Заполнения (cat_inserts) ===');
const beforeIns = stat.items;
const insRows = db.prepare(`SELECT ref, id, name, insert_type, lmin, lmax, hmin, hmax, smin, smax FROM cat_inserts`).all();

for (const r of insRows) {
  const itemId = ensureItem({
    legacyClass: 'cat.inserts',
    legacyRef: r.ref,
    name: r.name || r.id || r.ref,
    code: r.id || null,
    group: 'mg-glazing',
    unit: r.insert_type === 'Заполнение' ? 'm2' : 'pcs',
    priceUnit: r.insert_type === 'Заполнение' ? 'm2' : 'pcs',
  });
  if (itemId == null) continue;
  if (r.id) setValue(itemId, A['Артикул'], r.id);
  if (r.insert_type) setValue(itemId, A['Тип заполнения'], r.insert_type);
  // Габариты заполнения: разумная ширина — это lmin..lmax, кладём в примечание через Ширину
  if (r.lmax && r.lmax < 100000) setValue(itemId, A['Длина'], r.lmax);
}
log(`  добавлено: ${stat.items - beforeIns}`);

// ══════════════════════════════════════════════════════════════════════
//  5. ЦВЕТА (cat_clrs → mat_items)
// ══════════════════════════════════════════════════════════════════════

log('\n=== Цвета (cat_clrs) ===');
const beforeClr = stat.items;
const clrRows = db.prepare('SELECT ref, id, name, ral, clr_str FROM cat_clrs').all();

for (const r of clrRows) {
  const itemId = ensureItem({
    legacyClass: 'cat.clrs',
    legacyRef: r.ref,
    name: r.name || r.id || r.ref,
    code: r.id || null,
    group: 'mg-colors',
    unit: 'pcs',
  });
  if (itemId == null) continue;
  if (r.id) setValue(itemId, A['Артикул'], r.id);
  if (r.name) setValue(itemId, A['Цвет'], r.name);
  if (r.ral) setValue(itemId, A['RAL'], String(r.ral).trim());
  if (r.clr_str) setValue(itemId, A['Код цвета'], r.clr_str);
}
log(`  добавлено: ${stat.items - beforeClr}`);

// ══════════════════════════════════════════════════════════════════════
//  ИТОГ
// ══════════════════════════════════════════════════════════════════════

log('\n=== Итог ===');
log(`  характеристик создано: ${stat.attrs}`);
log(`  материалов создано:    ${stat.items}`);
log(`  значений записано:     ${stat.values}`);
log(`  пропущено дублей:      ${stat.itemsSkipped}`);
log('\n  В базе:');
log(`    характеристик: ${db.prepare('SELECT COUNT(*) c FROM mat_attrs').get().c}`);
log(`    материалов:    ${db.prepare('SELECT COUNT(*) c FROM mat_items').get().c}`);
log(`    значений:      ${db.prepare('SELECT COUNT(*) c FROM mat_values').get().c}`);
log('  По группам:');
for (const g of db.prepare(`SELECT g.name, COUNT(i.id) c FROM mat_groups g
  LEFT JOIN mat_items i ON i.group_id = g.id GROUP BY g.id ORDER BY g.sorting`).all()) {
  log(`    ${g.name}: ${g.c}`);
}

if (DRY) log('\n  (пробный прогон — ничего не записано)');
db.close();
