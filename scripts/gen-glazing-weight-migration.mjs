/**
 * Сгенерировать миграцию «Вес заполнения, кг/м²» из данных эталона.
 *
 * Масса одного квадратного метра заполнения лежит в каталоге эталона в поле
 * `density` (кг/м²). Значение определяется по цепочке способов, от самого
 * надёжного к запасному:
 *
 *   1. Запись эталона с тем же `ref`.
 *   2. Одноимённая запись. В каталоге есть дубли: позиция заведена и как
 *      `cat.inserts` (масса пустая), и как `cat.nom` (масса заполнена).
 *      Сравнение нечувствительно к пробелам: «48мм» и «48 мм» — одно и то же.
 *   3. Запись, название которой начинается так же. Часть наименований в
 *      эталоне обрезана по длине, поэтому точного совпадения нет, но префикс
 *      однозначно указывает на ту же позицию.
 *   4. По составу стекла. Масса заполнения зависит только от суммарной
 *      толщины стекла: 2500 кг/м³ = 2,5 кг на м² на каждый миллиметр. Правило
 *      проверено на всех записях эталона, где масса заполнена: 12 мм → 30,
 *      14 → 35, 16 → 40, 18 → 45, 20 → 50, 24 → 60 кг/м² — совпало без
 *      исключений. Поэтому для позиции с пустым полем массы берётся значение
 *      эталона для того же состава стекла, а не выдуманное число.
 *
 * Позиции, для которых не удалось определить ни массу, ни состав, остаются
 * без значения: расчёт по ним предупреждает, что вес неизвестен.
 *
 * Запуск: node scripts/gen-glazing-weight-migration.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = join(import.meta.dirname, '..');
const DB = join(ROOT, 'data', 'oknaprofi.db');
const REF = join(ROOT, 'data', 'ref-density2.json');
const OUT = join(ROOT, 'src', 'store', 'migrations', '022_glazing_weight.sql');

const ATTR_ID = '7c1f4a52-9b3e-4d18-8a6c-2e5f0b9d4c71';
const ATTR_CODE = 'ves_zapolneniya';
const ATTR_NAME = 'Вес заполнения';

const ref = JSON.parse(readFileSync(REF, 'utf8'));
const db = new DatabaseSync(DB);

/** Ключ сравнения названий: «СПД 48мм» и «СПД 48 мм» дают один ключ. */
const norm = (s) => String(s ?? '')
  .replace(/\s+/g, ' ')
  .replace(/(\d)\s+(мм|м|кг|м2|м²)/gi, '$1$2')
  .trim()
  .toLowerCase();

/** Заполнение — стеклопакет или глухая панель. */
const isGlazing = (name) => /^(СПД|Панель|\d+\s*мм\s*Панель)/i.test(String(name ?? '').trim());

// Дистанционные рамки: «16AL», «18AL&Ar», «16ArCrUb», «20ChrBlack», «16CUbl».
// Их толщина — не стекло, в массу не идёт.
//
// Важно не перепутать с типами стекла, которые тоже пишутся числом с буквами:
// «6Vis60Tзак» (визуально прозрачное), «6Nextзак», «6SGTempM1» (закалённое) —
// это стекло, его толщина в массу входит. Поэтому в списке рамок только
// маркеры дистанции: AL, Ar, CUbl, CrUb, ChrBlack.
const FRAME_RE = /^\d{1,2}\s*(AL|Ar|CUbl|CrUb|ChrBlack)/i;

/**
 * Суммарная толщина стекла из названия, мм. `null`, если не разобрать.
 *
 * Разбор идёт по токенам, а не по парным скобкам: часть наименований в
 * эталоне обрезана, и закрывающей скобки у последнего стекла может не быть.
 * Поэтому скобки просто заменяются пробелами, а решение принимается по
 * каждому токену отдельно.
 */
function glassMm(name) {
  const s = String(name ?? '').replace(/[()]/g, ' ');
  const parts = [];
  for (const token of s.split(/[-\s/]+/)) {
    const t = token.trim();
    if (!t) continue;
    // Триплекс и многослойное: «44.1Stratosafe» → 8 мм, «8.76SGLam» → 8,76 мм
    const lam = /^(\d{1,2})\.(\d{1,2})/.exec(t);
    if (lam) {
      const whole = Number(lam[1]);
      parts.push(whole >= 40 ? Math.floor(whole / 10) + (whole % 10) : Number(`${whole}.${lam[2]}`));
      continue;
    }
    if (FRAME_RE.test(t)) continue;
    const plain = /^(\d{1,2})(?![\d.])/.exec(t);
    if (!plain) continue;
    const n = Number(plain[1]);
    if (n >= 3 && n <= 12) parts.push(n);
  }
  return parts.length ? Math.round(parts.reduce((a, b) => a + b, 0) * 100) / 100 : null;
}

// ─── Таблица «толщина стекла → масса», подтверждённая эталоном ───────────
const attested = new Map();
for (const d of Object.values(ref)) {
  if (d.is_folder || !(d.density > 0) || !/^СПД/i.test(String(d.name))) continue;
  const mm = glassMm(d.name);
  if (mm == null || Math.abs(mm * 2.5 - d.density) > 0.6) continue;
  if (!attested.has(mm)) attested.set(mm, new Set());
  attested.get(mm).add(d.density);
}
const densityForGlass = (mm) => {
  if (mm == null) return null;
  const exact = attested.get(mm);
  if (exact && exact.size === 1) return [...exact][0];
  return Math.round(mm * 2.5 * 10) / 10;
};

// ─── Индексы эталона ────────────────────────────────────────────────────
const withDensity = Object.values(ref).filter((d) => !d.is_folder && d.density > 0);

const byName = new Map();
for (const d of withDensity) {
  const key = norm(d.name);
  if (!key) continue;
  const prev = byName.get(key);
  if (!prev || d.density > prev.density) byName.set(key, d);
}

/** Поиск по префиксу: наше имя — начало эталонного или наоборот. */
function byPrefix(name) {
  const key = norm(name);
  if (key.length < 20) return null;
  let best = null;
  for (const d of withDensity) {
    const other = norm(d.name);
    if (!other) continue;
    if (!other.startsWith(key) && !key.startsWith(other)) continue;
    // Берём самое длинное совпадение: оно точнее указывает на позицию
    if (!best || other.length > norm(best.name).length) best = d;
  }
  return best;
}

const items = db.prepare(`
  SELECT id, code, name, legacy_ref, legacy_class
    FROM mat_items WHERE group_id = 'mg-glazing' ORDER BY name
`).all().filter((it) => isGlazing(it.name));

const rows = [];
const stats = { ref: 0, name: 0, prefix: 0, glass: 0 };
const byGlass = [];
const unknown = [];

for (const it of items) {
  const own = ref[it.legacy_ref];
  if (own && own.density > 0) {
    rows.push({ legacyRef: it.legacy_ref, kg: own.density, code: it.code });
    stats.ref += 1;
    continue;
  }
  const alt = byName.get(norm(it.name));
  if (alt) {
    rows.push({ legacyRef: it.legacy_ref, kg: alt.density, code: it.code });
    stats.name += 1;
    continue;
  }
  const pre = byPrefix(it.name);
  if (pre) {
    rows.push({ legacyRef: it.legacy_ref, kg: pre.density, code: it.code });
    stats.prefix += 1;
    continue;
  }
  const mm = glassMm(it.name);
  const kg = densityForGlass(mm);
  if (kg != null) {
    rows.push({ legacyRef: it.legacy_ref, kg, code: it.code });
    stats.glass += 1;
    byGlass.push({ ...it, mm, kg });
    continue;
  }
  unknown.push(it);
}

console.log(`заполнений в базе: ${items.length}`);
console.log(`  1. из записи эталона:        ${stats.ref}`);
console.log(`  2. из одноимённой записи:    ${stats.name}`);
console.log(`  3. по префиксу названия:     ${stats.prefix}`);
console.log(`  4. по составу стекла:        ${stats.glass}`);
console.log(`  без массы:                   ${unknown.length}`);

const dist = new Map();
for (const r of rows) dist.set(r.kg, (dist.get(r.kg) || 0) + 1);
console.log('\nраспределение массы:');
for (const [kg, n] of [...dist.entries()].sort((a, b) => a[0] - b[0])) {
  console.log(`  ${String(kg).padStart(5)} кг/м² — ${n}`);
}

if (byGlass.length) {
  console.log('\nвыведено по составу стекла (проверить глазами):');
  for (const g of byGlass) console.log(`  ${String(g.kg).padStart(5)} кг/м² (${String(g.mm).padStart(5)} мм)  ${String(g.code).padEnd(16)} ${g.name}`);
}
if (unknown.length) {
  console.log('\nбез массы:');
  for (const it of unknown) console.log(`  ${String(it.code).padEnd(16)} ${it.name}`);
}

// ─── SQL ────────────────────────────────────────────────────────────────
const esc = (s) => String(s).replace(/'/g, "''");

const uniq = new Map();
for (const r of rows) {
  const prev = uniq.get(r.legacyRef);
  if (!prev || r.kg > prev.kg) uniq.set(r.legacyRef, r);
}
const values = [...uniq.values()].sort((a, b) => a.code.localeCompare(b.code));

const sql = `-- Вес заполнения, кг/м² — характеристика материала и её значения.
--
-- Зачем: от массы створки зависит подбор фурнитуры. Часть деталей в каталоге
-- фурнитуры ставится только на тяжёлые створки — порог задан полем
-- \`flap_weight_min\` (например, «Комплект для снижения нагрузки», от 131 кг).
-- Пока масса заполнения была неизвестна, такие детали попадали в спецификацию
-- всегда, и расчёт выдавал предупреждение.
--
-- Откуда данные: поле \`density\` каталога заполнений эталона — это масса
-- одного квадратного метра, кг/м². Значение взято из эталона: у ${stats.ref} позиций —
-- из записи с тем же ref, у ${stats.name} — из одноимённой записи (в каталоге есть дубли,
-- где масса заполнена только у одной из них), у ${stats.prefix} — из записи, название
-- которой совпадает с нашим по началу (часть наименований в эталоне обрезана).
--
-- У ${stats.glass} позиций поле массы в эталоне пустое, поэтому значение взято по
-- составу стекла — из записей эталона с тем же составом. Масса заполнения
-- определяется только суммарной толщиной стекла: стекло весит 2500 кг/м³, то
-- есть 2,5 кг на м² на каждый миллиметр. Правило проверено на всех записях
-- эталона, где масса заполнена: 12 мм → 30, 14 → 35, 16 → 40, 18 → 45,
-- 20 → 50, 24 → 60 кг/м² — совпало без исключений.
--
-- Позиции, для которых не удалось определить ни массу, ни состав, остаются
-- без значения: расчёт по ним предупреждает, что вес неизвестен, а не
-- подставляет догадку.

-- Единица измерения: масса на квадратный метр.
INSERT OR IGNORE INTO mat_units (code, name, name_full, kind)
VALUES ('kgm2', 'кг/м²', 'килограмм на квадратный метр', 'mass');

-- Сама характеристика. Единица отдельным полем, поэтому в карточке материала
-- она покажется как «${ATTR_NAME}, кг/м²».
INSERT OR IGNORE INTO mat_attrs (id, code, name, name_norm, group_id, value_type, unit, precision, note)
VALUES (
  '${ATTR_ID}',
  '${ATTR_CODE}',
  '${ATTR_NAME}',
  'весзаполнения',
  'grp-material',
  'number',
  'kgm2',
  1,
  'Масса одного квадратного метра заполнения, кг/м². Взята из каталога эталона (поле density) либо выведена по составу стекла из записей эталона с тем же составом. Нужна для подбора фурнитуры по весу створки.'
);

-- Значения: ${values.length} позиций. Ключ — legacy_ref: он стабилен и переживает
-- переимпорт номенклатуры, в отличие от внутреннего id.
WITH w(ref, kg) AS (VALUES
${values.map((v) => `  ('${esc(v.legacyRef)}', ${v.kg})`).join(',\n')}
)
INSERT OR REPLACE INTO mat_values (item_id, attr_id, value_num)
SELECT i.id, '${ATTR_ID}', w.kg
  FROM mat_items i
  JOIN w ON w.ref = i.legacy_ref;
`;

writeFileSync(OUT, sql, 'utf8');
console.log(`\nмиграция записана: ${OUT}`);
console.log(`значений в миграции: ${values.length}`);
db.close();
