/**
 * Исправление двойной кодировки в названиях элементов визуализации.
 *
 * Часть строк viz_elements была записана как UTF-8, прочитанный как cp1251:
 * «Ручка оконная» превратилась в «Р СѓС‡РєР° РѕРєРѕРЅРЅР°СЏ». В меню выбора
 * ручки такие имена показывать нельзя.
 *
 * Обратное преобразование: каждый символ → его байт в cp1251, затем эти байты
 * читаем как UTF-8.
 */

import { DatabaseSync } from 'node:sqlite';

const dec = new TextDecoder('windows-1251');
const toByte = new Map();
for (let b = 0; b < 256; b += 1) {
  const ch = dec.decode(new Uint8Array([b]));
  if (ch && !toByte.has(ch)) toByte.set(ch, b);
}

/** Похоже ли на двойную кодировку: много «Р» и «С» — признак русского cp1251-мусора. */
function looksBroken(s) {
  if (!s || typeof s !== 'string') return false;
  const ru = (s.match(/[РС]/g) || []).length;
  return ru >= 2 && ru / s.length > 0.2;
}

/** Восстановить строку. */
function repair(s) {
  const bytes = [];
  for (const ch of s) {
    const b = toByte.get(ch);
    if (b === undefined) return null; // символ вне cp1251 — не наш случай
    bytes.push(b);
  }
  try {
    const out = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
    return out;
  } catch {
    return null;
  }
}

const db = new DatabaseSync('data/oknaprofi.db');
const rows = db.prepare('SELECT ref, name, predefined_name FROM viz_elements').all();
const upd = db.prepare('UPDATE viz_elements SET name = ?, predefined_name = ? WHERE ref = ?');

let fixed = 0;
for (const r of rows) {
  const nameBad = looksBroken(r.name);
  const preBad = looksBroken(r.predefined_name);
  if (!nameBad && !preBad) continue;
  const newName = nameBad ? (repair(r.name) ?? r.name) : r.name;
  const newPre = preBad ? (repair(r.predefined_name) ?? r.predefined_name) : r.predefined_name;
  if (newName === r.name && newPre === r.predefined_name) continue;
  upd.run(newName, newPre, r.ref);
  console.log('  ' + String(r.name).slice(0, 34) + ' → ' + newName);
  fixed += 1;
}
console.log(`\nисправлено: ${fixed} из ${rows.length}`);

console.log('\n=== после правки: ручки ===');
for (const r of db.prepare("SELECT name, code FROM viz_elements ORDER BY name").all()) {
  console.log('  ' + String(r.name).padEnd(34) + ' | ' + (r.code || '—'));
}
db.close();
