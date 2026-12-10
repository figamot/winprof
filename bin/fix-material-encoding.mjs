/**
 * Исправление испорченной кодировки в значениях материалов.
 *
 * В cat_furns значения вроде «Р“Р»СѓС…РѕРµ» — это UTF-8, прочитанный как
 * cp1251 при импорте. Перенос в новую базу сохранил их как есть; скрипт
 * кодирует каждый символ обратно в байт по таблице cp1251 и читает как UTF-8.
 *
 * Запуск: node bin/fix-material-encoding.mjs [--dry]
 */

import { DatabaseSync } from 'node:sqlite';

const DRY = process.argv.includes('--dry');
const DB_PATH = process.env.DB || 'data/oknaprofi.db';
const db = new DatabaseSync(DB_PATH);

// ─── Таблица cp1251: Unicode-символ → байт ───────────────────────────
// Верхняя половина (0x80–0xBF) — позиции, где cp1251 расходится с latin1.
// Значения выписаны по официальной таблице кодировки: каждая строка —
// «Unicode-символ: байт cp1251».
const CP1251_HIGH = {
  0x0402: 0x80, // Ђ
  0x0403: 0x81, // Ѓ
  0x201A: 0x82, // ‚
  0x0453: 0x83, // ѓ
  0x201E: 0x84, // „
  0x2026: 0x85, // …
  0x2020: 0x86, // †
  0x2021: 0x87, // ‡
  0x20AC: 0x88, // €
  0x2030: 0x89, // ‰
  0x0409: 0x8A, // Љ
  0x2039: 0x8B, // ‹
  0x040A: 0x8C, // Њ
  0x040C: 0x8D, // Ќ
  0x040B: 0x8E, // Ћ
  0x040F: 0x8F, // Џ
  0x0452: 0x90, // ђ
  0x2018: 0x91, // ‘
  0x2019: 0x92, // ’
  0x201C: 0x93, // “
  0x201D: 0x94, // ”
  0x2022: 0x95, // •
  0x2013: 0x96, // –
  0x2014: 0x97, // —
  0x2122: 0x99, // ™
  0x0459: 0x9A, // љ
  0x203A: 0x9B, // ›
  0x045A: 0x9C, // њ
  0x045C: 0x9D, // ќ
  0x045B: 0x9E, // ћ
  0x045F: 0x9F, // џ
  0x00A0: 0xA0, // неразрывный пробел
  0x040E: 0xA1, // Ў
  0x045E: 0xA2, // ў
  0x0408: 0xA3, // Ј
  0x00A4: 0xA4, // ¤
  0x0490: 0xA5, // Ґ
  0x00A6: 0xA6, // ¦
  0x00A7: 0xA7, // §
  0x0401: 0xA8, // Ё
  0x00A9: 0xA9, // ©
  0x0404: 0xAA, // Є
  0x00AB: 0xAB, // «
  0x00AC: 0xAC, // ¬
  0x00AD: 0xAD, // мягкий перенос
  0x00AE: 0xAE, // ®
  0x0407: 0xAF, // Ї
  0x00B0: 0xB0, // °
  0x00B1: 0xB1, // ±
  0x0406: 0xB2, // І
  0x0456: 0xB3, // і
  0x0491: 0xB4, // ґ
  0x00B5: 0xB5, // µ
  0x00B6: 0xB6, // ¶
  0x00B7: 0xB7, // ·
  0x0451: 0xB8, // ё
  0x2116: 0xB9, // №
  0x0454: 0xBA, // є
  0x00BB: 0xBB, // »
  0x0458: 0xBC, // ј
  0x0405: 0xBD, // Ѕ
  0x0455: 0xBE, // ѕ
  0x0457: 0xBF, // ї
};

/** Символ → байт cp1251, или -1 если символ вне таблицы */
function toCp1251Byte(ch) {
  const code = ch.codePointAt(0);
  if (code < 0x80) return code;                 // ASCII совпадает
  if (code >= 0x0410 && code <= 0x044F) return code - 0x0410 + 0xC0; // А-я
  if (CP1251_HIGH[code] !== undefined) return CP1251_HIGH[code];
  return -1;
}

/**
 * Похоже ли на UTF-8, прочитанный как cp1251.
 * Признак — символы из верхней половины cp1251, которых не бывает
 * в обычном русском тексте (например “ ” ѓ … ѕ).
 */
function looksBroken(s) {
  if (typeof s !== 'string') return false;
  return /[\u0402\u0403\u0453\u201A\u201E\u2026\u2020\u2021\u20AC\u2030\u0409\u2039\u040A\u040C\u040B\u040F\u0452\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u2122\u0459\u203A\u045A\u045C\u045B\u045F\u040E\u045E\u0408\u0490\u0401\u0404\u0407\u0406\u0456\u0491\u0451\u2116\u0454\u0458\u0405\u0455\u0457]/.test(s);
}

function tryFix(s) {
  if (!looksBroken(s)) return null;
  const bytes = [];
  for (const ch of s) {
    const b = toCp1251Byte(ch);
    if (b < 0) return null;   // символ не из cp1251 — это не наш случай
    bytes.push(b);
  }
  try {
    const fixed = Buffer.from(bytes).toString('utf8');
    if (fixed.includes('\uFFFD')) return null;
    if (!/[\u0400-\u04FF]/.test(fixed)) return null;
    if (looksBroken(fixed)) return null;
    if (fixed === s) return null;
    return fixed;
  } catch {
    return null;
  }
}

let fixedItems = 0;
let fixedValues = 0;
const samples = [];

// ─── Названия материалов ───
for (const row of db.prepare('SELECT id, name FROM mat_items').all()) {
  const fixed = tryFix(row.name);
  if (!fixed) continue;
  if (samples.length < 8) samples.push(`  «${row.name}» → «${fixed}»`);
  if (!DRY) db.prepare('UPDATE mat_items SET name = ?, updated_at = ? WHERE id = ?')
    .run(fixed, new Date().toISOString(), row.id);
  fixedItems += 1;
}

// ─── Текстовые значения характеристик ───
for (const row of db.prepare('SELECT item_id, attr_id, value_text FROM mat_values WHERE value_text IS NOT NULL').all()) {
  const fixed = tryFix(row.value_text);
  if (!fixed) continue;
  if (samples.length < 16) samples.push(`  значение: «${row.value_text}» → «${fixed}»`);
  if (!DRY) db.prepare('UPDATE mat_values SET value_text = ? WHERE item_id = ? AND attr_id = ?')
    .run(fixed, row.item_id, row.attr_id);
  fixedValues += 1;
}

console.log('=== Исправление кодировки ===');
console.log(`  названий материалов исправлено: ${fixedItems}`);
console.log(`  текстовых значений исправлено:  ${fixedValues}`);
if (samples.length) {
  console.log('\n  примеры:');
  for (const s of samples) console.log(s);
}

// Проверка: остались ли битые
let leftItems = 0, leftVals = 0;
for (const row of db.prepare('SELECT name FROM mat_items').all()) if (looksBroken(row.name)) leftItems += 1;
for (const row of db.prepare('SELECT value_text FROM mat_values WHERE value_text IS NOT NULL').all()) if (looksBroken(row.value_text)) leftVals += 1;
console.log(`\n  осталось битых: названий ${leftItems}, значений ${leftVals}`);

if (DRY) console.log('\n  (пробный прогон — ничего не записано)');
db.close();
