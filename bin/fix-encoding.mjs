/**
 * Исправление двойной UTF-8 кодировки (mojibake) в БД.
 * 
 * Проблема: PowerShell при записи JSON перекодировал UTF-8 → cp1251 → UTF-8,
 * resulting in double-encoded strings.
 * 
 * Решение: декодировать строку как latin1, затем интерпретировать как UTF-8.
 */

import { openDatabase } from '../src/store/db.js';

const db = openDatabase('data/oknaprofi.db');

/**
 * Проверить, является ли строка двойно закодированной UTF-8.
 */
function isDoubleEncoded(str) {
  if (!str || typeof str !== 'string') return false;
  // Двойно закодированный UTF-8 содержит байты > 0x7F которые выглядят как latin1
  try {
    const buf = Buffer.from(str, 'utf8');
    // Пробуем декодировать как latin1 → utf8
    const decoded = Buffer.from(buf.toString('latin1'), 'utf8').toString('utf8');
    // Если результат отличается — это потенциально mojibake
    if (decoded === str) return false;
    // Проверяем что результат выглядит как нормальный текст (кириллица + ASCII)
    return /[\u0400-\u04FF]/.test(decoded);
  } catch {
    return false;
  }
}

/**
 * Исправить двойную кодировку строки.
 */
function fixEncoding(str) {
  if (!str || typeof str !== 'string') return str;
  try {
    const buf = Buffer.from(str, 'utf8');
    return Buffer.from(buf.toString('latin1'), 'utf8').toString('utf8');
  } catch {
    return str;
  }
}

// Таблицы для проверки
const tables = [
  { name: 'cat_nom', pk: 'ref', fields: ['name', 'name_full', 'article'] },
  { name: 'cat_production_params', pk: 'ref', fields: ['name', 'note'] },
  { name: 'cch_properties', pk: 'ref', fields: ['name', 'caption', 'predefined_name', 'tooltip', 'note'] },
  { name: 'cat_characteristics', pk: 'ref', fields: ['name'] },
  { name: 'cat_formulas', pk: 'ref', fields: ['name', 'predefined_name'] },
  { name: 'cat_scheme_settings', pk: 'ref', fields: ['name'] },
];

let totalFixed = 0;

for (const table of tables) {
  let fixed = 0;
  
  // Получаем все записи
  const rows = db.prepare(`SELECT ${table.pk}, ${table.fields.join(', ')} FROM ${table.name}`).all();
  
  for (const row of rows) {
    let needsUpdate = false;
    const updates = {};
    
    for (const field of table.fields) {
      if (row[field] && isDoubleEncoded(row[field])) {
        updates[field] = fixEncoding(row[field]);
        needsUpdate = true;
      }
    }
    
    if (needsUpdate) {
      const setClauses = Object.keys(updates).map(f => `${f} = ?`).join(', ');
      const values = [...Object.values(updates), row[table.pk]];
      db.prepare(`UPDATE ${table.name} SET ${setClauses} WHERE ${table.pk} = ?`).run(...values);
      fixed++;
    }
  }
  
  if (fixed > 0) {
    console.log(`${table.name}: исправлено ${fixed} записей`);
    totalFixed += fixed;
  } else {
    console.log(`${table.name}: OK`);
  }
}

console.log(`\nВсего исправлено: ${totalFixed} записей`);
db.close();
