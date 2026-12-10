/**
 * Импорт каталога фурнитуры из выгрузки в базу.
 *
 * Вход — data/cat-furns.json (см. scripts/dump-cat-furns.mjs).
 * Выход — таблицы furn_sets, furn_spec, furn_restrictions, furn_open_tunes.
 *
 * Каталог пересоздаётся целиком: он приходит из эталонной системы, и
 * локальных правок в нём быть не должно. Поэтому DELETE + INSERT в одной
 * транзакции, а не построчный upsert.
 *
 * Скрипт отчитывается о покрытии: сколько ссылок состава ведут на детали из
 * нашей номенклатуры (mat_items), сколько на вложенные наборы, а сколько не
 * нашлись. Ненайденные — не ошибка импорта: каталог эталона шире нашей базы,
 * но их число надо видеть, иначе в спецификации окажутся пустые строки.
 *
 * Запуск:
 *   node scripts/import-furniture.mjs                 # применить
 *   node scripts/import-furniture.mjs --dry           # только отчёт
 */

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../src/store/db.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const SRC = join(ROOT, 'data', 'cat-furns.json');
const DRY = process.argv.includes('--dry');

if (!existsSync(SRC)) {
  console.error(`нет файла выгрузки: ${SRC}`);
  console.error('сначала выполните: node scripts/dump-cat-furns.mjs');
  process.exit(1);
}

const dump = JSON.parse(readFileSync(SRC, 'utf8'));
const rows = dump.rows ?? [];
if (!rows.length) {
  console.error('выгрузка пуста');
  process.exit(1);
}

// ─── Подготовка записей ───

// Названия систем: папка каталога — это фурнитурная система. Дублируем имя в
// каждый набор, чтобы список наборов не приходилось склеивать с деревом.
const folderName = new Map(
  rows.filter((r) => r.is_folder === true).map((r) => [r.ref, r.name]),
);

const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const bit = (v) => (v === true || v === 1 || v === 'true' ? 1 : 0);
const text = (v) => (v == null ? null : String(v));

const sets = [];
const spec = [];
const restrictions = [];
const tunes = [];

for (const r of rows) {
  if (!r.ref) continue;
  const isFolder = bit(r.is_folder);
  const isSet = bit(r.is_set);
  const parent = text(r.parent_ref ?? r.parent);
  sets.push({
    ref: r.ref,
    code: text(r.id),
    name: String(r.name ?? r.id ?? r.ref),
    parent_ref: parent,
    system_name: parent ? (folderName.get(parent) ?? null) : null,
    is_folder: isFolder,
    is_set: isSet,
    open_type: text(r.open_type),
    flap_weight_max: r.flap_weight_max === '' || r.flap_weight_max == null
      ? null : num(r.flap_weight_max),
    side_count: r.side_count === '' || r.side_count == null ? null : num(r.side_count),
    handle_side: r.handle_side === '' || r.handle_side == null ? null : num(r.handle_side),
    left_right: bit(r.left_right),
    is_sliding: bit(r.is_sliding),
    applying: num(r.applying),
    direction: bit(r.direction),
    note: text(r.note),
    // Ссылка пресета на конкретный набор — без неё нечего разворачивать
    furn_set_ref: text(r.furn_set),
    captured: bit(r.captured),
  });

  for (const s of r.specification ?? []) {
    if (!s) continue;
    spec.push({
      set_ref: r.ref,
      elm: num(s.elm),
      dop: num(s.dop),
      nom_ref: text(s.nom),
      quantity: num(s.quantity),
      coefficient: num(s.coefficient),
      flap_weight_min: num(s.flap_weight_min),
      flap_weight_max: num(s.flap_weight_max),
      side: num(s.side),
      overmeasure: bit(s.overmeasure),
      handle_height_base: num(s.handle_height_base),
      handle_height_min: num(s.handle_height_min),
      handle_height_max: num(s.handle_height_max),
      fix_ruch: bit(s.fix_ruch),
      handle_base_filter: num(s.handle_base_filter),
      is_set_row: bit(s.is_set_row),
    });
  }

  for (const s of r.specification_restrictions ?? []) {
    if (!s) continue;
    restrictions.push({
      set_ref: r.ref,
      elm: num(s.elm),
      dop: num(s.dop),
      side: num(s.side),
      lmin: num(s.lmin),
      lmax: num(s.lmax),
      amin: num(s.amin),
      amax: num(s.amax),
      for_direct_profile_only: num(s.for_direct_profile_only),
    });
  }

  for (const s of r.open_tunes ?? []) {
    if (!s) continue;
    tunes.push({
      set_ref: r.ref,
      side: num(s.side),
      lmin: num(s.lmin),
      lmax: num(s.lmax),
      amin: num(s.amin),
      amax: num(s.amax),
      arc_available: bit(s.arc_available),
      shtulp_available: bit(s.shtulp_available),
      shtulp_fix_here: bit(s.shtulp_fix_here),
      rotation_axis: bit(s.rotation_axis),
      partial_opening: bit(s.partial_opening),
      outline: s.outline == null ? null : num(s.outline),
    });
  }
}

// ─── Отчёт о покрытии ссылок ───
//
// Ссылка состава может вести на три вида целей, и путать их нельзя:
//   1) другой набор cat.furns — разворачивается рекурсивно;
//   2) деталь cat.nom — берётся из mat_items по legacy_ref;
//   3) ничего из перечисленного — в спецификации будет пустая строка.
//
// Сначала проверяем наборы: каталог фурнитуры импортирован в mat_items
// плоским списком, поэтому запись-набор есть и там тоже. Если посчитать её
// «деталью», вложенность потеряется и разворот состава остановится на
// половине.

const db = openDatabase(join(ROOT, 'data', 'oknaprofi.db'));

const knownItems = new Set(
  db.prepare('SELECT legacy_ref FROM mat_items WHERE legacy_ref IS NOT NULL').all()
    .map((r) => r.legacy_ref),
);
// Только наборы с составом: у папок и пресетов разворачивать нечего
const setRefs = new Set(sets.filter((s) => s.is_set).map((s) => s.ref));

const stats = { item: 0, set: 0, unknown: 0 };
const unknownRefs = new Map();
for (const s of spec) {
  if (!s.nom_ref) { stats.unknown++; continue; }
  if (setRefs.has(s.nom_ref)) stats.set++;
  else if (knownItems.has(s.nom_ref)) stats.item++;
  else {
    stats.unknown++;
    unknownRefs.set(s.nom_ref, (unknownRefs.get(s.nom_ref) ?? 0) + 1);
  }
}

console.log(`выгрузка: ${rows.length} записей`);
console.log(`  наборов (is_set): ${sets.filter((s) => s.is_set).length}`);
console.log(`  папок (is_folder): ${sets.filter((s) => s.is_folder).length}`);
console.log(`  строк состава: ${spec.length}`);
console.log(`  ограничений по размерам: ${restrictions.length}`);
console.log(`  ограничений открывания: ${tunes.length}`);
console.log('  ссылки состава:');
console.log(`    на вложенные наборы:  ${stats.set}`);
console.log(`    на детали нашей базы: ${stats.item}`);
console.log(`    не найдены:           ${stats.unknown}`);
if (unknownRefs.size) {
  console.log(`    уникальных ненайденных ссылок: ${unknownRefs.size}`);
  const top = [...unknownRefs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  for (const [ref, n] of top) console.log(`      ${ref} — ${n} строк`);
}

if (DRY) {
  console.log('\n--dry: база не изменена');
  db.close();
  process.exit(0);
}

// ─── Запись ───

db.exec('BEGIN');
try {
  // Каскад удалит состав и ограничения
  db.exec('DELETE FROM furn_sets');

  const insSet = db.prepare(`
    INSERT INTO furn_sets (ref, code, name, parent_ref, system_name, is_folder, is_set,
      open_type, flap_weight_max, side_count, handle_side, left_right, is_sliding,
      applying, direction, note, furn_set_ref, captured, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, datetime('now'))
  `);
  for (const s of sets) {
    // furn_set_ref пишем вторым проходом: ссылка может вести на набор,
    // который вставляется позже, и внешний ключ не даст вставить сразу.
    insSet.run(s.ref, s.code, s.name, s.parent_ref, s.system_name, s.is_folder, s.is_set,
      s.open_type, s.flap_weight_max, s.side_count, s.handle_side, s.left_right,
      s.is_sliding, s.applying, s.direction, s.note, null, s.captured);
  }

  // Второй проход: проставляем связи пресет → набор
  const updLink = db.prepare('UPDATE furn_sets SET furn_set_ref = ? WHERE ref = ?');
  let linked = 0;
  for (const s of sets) {
    if (!s.furn_set_ref) continue;
    updLink.run(s.furn_set_ref, s.ref);
    linked++;
  }

  const insSpec = db.prepare(`
    INSERT INTO furn_spec (set_ref, elm, dop, nom_ref, quantity, coefficient,
      flap_weight_min, flap_weight_max, side, overmeasure, handle_height_base,
      handle_height_min, handle_height_max, fix_ruch, handle_base_filter, is_set_row)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  for (const s of spec) {
    insSpec.run(s.set_ref, s.elm, s.dop, s.nom_ref, s.quantity, s.coefficient,
      s.flap_weight_min, s.flap_weight_max, s.side, s.overmeasure, s.handle_height_base,
      s.handle_height_min, s.handle_height_max, s.fix_ruch, s.handle_base_filter, s.is_set_row);
  }

  const insRestr = db.prepare(`
    INSERT INTO furn_restrictions (set_ref, elm, dop, side, lmin, lmax, amin, amax,
      for_direct_profile_only)
    VALUES (?,?,?,?,?,?,?,?,?)
  `);
  for (const s of restrictions) {
    insRestr.run(s.set_ref, s.elm, s.dop, s.side, s.lmin, s.lmax, s.amin, s.amax,
      s.for_direct_profile_only);
  }

  const insTune = db.prepare(`
    INSERT INTO furn_open_tunes (set_ref, side, lmin, lmax, amin, amax, arc_available,
      shtulp_available, shtulp_fix_here, rotation_axis, partial_opening, outline)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  for (const s of tunes) {
    insTune.run(s.set_ref, s.side, s.lmin, s.lmax, s.amin, s.amax, s.arc_available,
      s.shtulp_available, s.shtulp_fix_here, s.rotation_axis, s.partial_opening, s.outline);
  }

  db.exec('COMMIT');
} catch (e) {
  db.exec('ROLLBACK');
  console.error('импорт отменён:', e.message);
  db.close();
  process.exit(1);
}

const count = (t) => db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c;
console.log('\nзаписано в базу:');
console.log(`  furn_sets:         ${count('furn_sets')}`);
console.log(`  furn_spec:         ${count('furn_spec')}`);
console.log(`  furn_restrictions: ${count('furn_restrictions')}`);
console.log(`  furn_open_tunes:   ${count('furn_open_tunes')}`);

db.close();
