/**
 * Сгенерировать миграцию 028: «Код» и «Артикул поставщика».
 *
 * Что делает миграция:
 *
 *   1. Удаляет характеристику «Артикул» (`artikul`). Все её 341 значение были
 *      точной копией поля `mat_items.code` — то есть не несли информации, а
 *      подпись «Артикул» стояла и у поля кода, и у характеристики. Две разные
 *      вещи под одним словом.
 *   2. Создаёт характеристику «Артикул поставщика» (`artikul_postavshchika`).
 *   3. Исправляет коды у материалов, где в поле кода лежал артикул поставщика
 *      («U22», «ДА7834 (АВД4440)»). Код берётся из поля `id` номенклатуры
 *      эталона. Заодно чинятся три записи с битой кодировкой
 *      («РЈРњ000000036» → «УМ000000036»).
 *   4. Заполняет «Артикул поставщика» из поля `article` номенклатуры эталона.
 *      Сопоставление строго по `legacy_ref` — без догадок по имени.
 *
 * Материалы без ссылки на номенклатуру эталона остаются без артикула: у
 * служебных позиций (`OPR*`, `VAR*`), доборов и части заполнений артикула в
 * эталоне нет вовсе, а у цветов есть только числовой код.
 *
 * Запуск: node scripts/gen-article-migration.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const REF_FILE = 'data/ref-nom.json';
const OUT = 'src/store/migrations/028_code_and_supplier_article.sql';

// Идентификаторы фиксированы: миграция должна быть воспроизводимой, а не
// менять UUID при каждом запуске генератора.
const ATTR_ID = 'c7f1a4e2-9b3d-4f58-8a21-6d0e5c4b7f93';
const ATTR_CODE = 'artikul_postavshchika';
const ATTR_NAME = 'Артикул поставщика';

const ref = JSON.parse(readFileSync(REF_FILE, 'utf8'));
const byRef = new Map(ref.map((r) => [r.ref, r]));

const db = new DatabaseSync('data/oknaprofi.db');

// Группа характеристик «Прочее» — артикул поставщика относится к учёту, а не
// к геометрии, теплотехнике или цвету.
const group = db.prepare("SELECT id FROM mat_attr_groups WHERE name_norm = 'прочее'").get();
if (!group) throw new Error('нет группы характеристик «Прочее»');

const items = db.prepare(`SELECT id, code, name, legacy_ref FROM mat_items`).all();

const codeFixes = [];
const values = [];
const skipped = { noRef: 0, noArticle: 0, sameCode: 0 };

for (const it of items) {
  const r = it.legacy_ref ? byRef.get(it.legacy_ref) : null;
  if (!r) { skipped.noRef += 1; continue; }

  // Код: у 20 записей в поле кода лежит артикул поставщика
  if (r.id && String(r.id) !== String(it.code)) {
    codeFixes.push({ ref: it.legacy_ref, was: it.code, now: String(r.id), name: it.name });
  } else {
    skipped.sameCode += 1;
  }

  // Артикул поставщика: только там, где он есть в номенклатуре
  const article = r.article == null ? '' : String(r.article).trim();
  if (!article) { skipped.noArticle += 1; continue; }
  values.push({ ref: it.legacy_ref, article, name: it.name });
}

// ─── Проверки перед записью ──────────────────────────────────────────
// Код должен остаться уникальным: на нём держится поиск материала и сверка
// спецификации. В базе уже есть пара дублей (два «Профиль рамы 66/78»
// заведены вручную, без ссылки на эталон) — их не трогаем, но следим, чтобы
// правка не создала НОВЫХ дублей.
const countBefore = new Map();
for (const it of items) countBefore.set(it.code, (countBefore.get(it.code) ?? 0) + 1);

const fixByRef = new Map(codeFixes.map((f) => [f.ref, f]));
const countAfter = new Map();
for (const it of items) {
  const f = fixByRef.get(it.legacy_ref);
  const finalCode = f ? f.now : it.code;
  countAfter.set(finalCode, (countAfter.get(finalCode) ?? 0) + 1);
}
for (const [code, after] of countAfter) {
  const before = countBefore.get(code) ?? 0;
  // Дубль — это когда кодом владеют двое и больше. Появление нового
  // уникального кода дублем не является.
  if (after >= 2 && after > before) {
    const who = items.filter((it) => (fixByRef.get(it.legacy_ref)?.now ?? it.code) === code)
      .map((it) => it.name);
    throw new Error(`правка создаёт новый дубль кода «${code}»: ${who.join(' / ')}`);
  }
}

const esc = (s) => String(s).replace(/'/g, "''");
const now = new Date().toISOString();

const lines = [];
lines.push('-- Код и артикул поставщика: две разные вещи под одним словом.');
lines.push('--');
lines.push('-- До этой миграции подпись «Артикул» стояла дважды: у поля mat_items.code');
lines.push('-- и у характеристики artikul. При этом в 20 записях поле code хранило');
lines.push('-- артикул поставщика («U22», «ДА7834 (АВД4440)»), а все 341 значение');
lines.push('-- характеристики artikul были точной копией code — то есть бесполезны.');
lines.push('--');
lines.push('-- Теперь:');
lines.push('--   code                          → «Код» (идентификатор номенклатуры)');
lines.push('--   artikul_postavshchika         → «Артикул поставщика»');
lines.push('--');
lines.push('-- Артикул берётся из поля article номенклатуры эталона строго по legacy_ref:');
lines.push('-- у служебных позиций, доборов и цветов артикула в эталоне нет, и выдумывать');
lines.push('-- его нельзя — по артикулу закупают у поставщика.');
lines.push('--');
lines.push('-- Все правки адресуются через legacy_ref, а не через id: миграция должна');
lines.push('-- одинаково проходить и на рабочей базе, и на пустой тестовой, где строк');
lines.push('-- ещё нет. На пустой базе запросы просто не находят целей.');
lines.push('');
lines.push('-- 1. Старая характеристика «Артикул» дублировала код — удаляем вместе со значениями');
lines.push("DELETE FROM mat_values WHERE attr_id IN (SELECT id FROM mat_attrs WHERE code = 'artikul');");
lines.push("DELETE FROM mat_attrs WHERE code = 'artikul';");
lines.push('');
lines.push('-- 2. Новая характеристика «Артикул поставщика»');
lines.push('INSERT INTO mat_attrs (id, code, name, name_norm, group_id, value_type, unit, is_key, is_required, created_at, updated_at)');
lines.push(`VALUES ('${ATTR_ID}', '${ATTR_CODE}', '${ATTR_NAME}', 'артикул поставщика', '${group.id}', 'text', NULL, 0, 0, '${now}', '${now}');`);
lines.push('');
lines.push(`-- 3. Коды, в которых лежал артикул поставщика (${codeFixes.length} шт.)`);
for (const f of codeFixes) {
  lines.push(`-- «${f.was}» → «${f.now}»: ${f.name}`);
  lines.push(`UPDATE mat_items SET code = '${esc(f.now)}', updated_at = '${now}' WHERE legacy_ref = '${f.ref}';`);
}
lines.push('');
lines.push(`-- 4. Артикул поставщика из номенклатуры эталона (${values.length} шт.)`);
for (const v of values) {
  lines.push(`INSERT INTO mat_values (item_id, attr_id, value_text) SELECT id, '${ATTR_ID}', '${esc(v.article)}' FROM mat_items WHERE legacy_ref = '${v.ref}';`);
}
lines.push('');

writeFileSync(OUT, lines.join('\n'), 'utf8');

console.log(`миграция: ${OUT}`);
console.log(`  правок кода:            ${codeFixes.length}`);
console.log(`  артикулов поставщика:   ${values.length}`);
console.log(`  без ссылки на эталон:   ${skipped.noRef}`);
console.log(`  без артикула в эталоне: ${skipped.noArticle}`);
console.log(`  код уже верный:         ${skipped.sameCode}`);
console.log(`  всего материалов:       ${items.length}`);
db.close();
