/**
 * Характеристики материала не теряются при правке через API.
 *
 * `PUT /api/materials/items/:id` принимает значения массивом
 * `{attr_id, value}`. Но `GET /api/materials/items` отдаёт их в форме базы:
 * `{item_id, attr_id, value_num, value_text, value_bool}`. Если взять ответ
 * GET, поправить цену и вернуть туда же — `value` окажется пустым, и
 * `setItemValues` молча удалит характеристику.
 *
 * Так и случилось: правка цены добора через API стёрла «Высоту», и добор
 * перестал рисоваться. Теперь `setItemValues` принимает обе формы.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { setItemValues, updateItem, getItem } from '../src/store/materials.js';
import { openDatabase, tx } from '../src/store/db.js';

/** База с одним материалом и тремя характеристиками. */
function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE mat_units (code TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE mat_groups (id TEXT PRIMARY KEY, code TEXT, name TEXT);
    CREATE TABLE mat_attrs (id TEXT PRIMARY KEY, code TEXT, name TEXT, value_type TEXT, unit TEXT);
    CREATE TABLE mat_items (
      id TEXT PRIMARY KEY, code TEXT, name TEXT, group_id TEXT, unit TEXT,
      price_cents INTEGER, price_unit TEXT, note TEXT, is_active INTEGER,
      legacy_ref TEXT, legacy_class TEXT, created_at TEXT, updated_at TEXT
    );
    CREATE TABLE mat_values (
      item_id TEXT, attr_id TEXT, value_num REAL, value_text TEXT, value_bool INTEGER,
      PRIMARY KEY (item_id, attr_id)
    );
    INSERT INTO mat_units VALUES ('mp', 'м.п.');
    INSERT INTO mat_groups VALUES ('g1', 'profiles', 'Профили');
    INSERT INTO mat_attrs VALUES ('a-price', 'cena', 'Цена', 'number', 'руб');
    INSERT INTO mat_attrs VALUES ('a-height', 'vysota', 'Высота', 'number', 'мм');
    INSERT INTO mat_attrs VALUES ('a-material', 'material', 'Материал', 'text', NULL);
    INSERT INTO mat_items VALUES ('i1', 'PRDR1', 'Доборный профиль 100мм', 'g1', 'mp',
      73300, 'mp', NULL, 1, NULL, NULL, '2026-01-01', '2026-01-01');
  `);
  setItemValues(db, 'i1', [
    { attr_id: 'a-price', value: 733 },
    { attr_id: 'a-height', value: 100 },
    { attr_id: 'a-material', value: 'Профиль' },
  ]);
  return db;
}

const valueOf = (db, attrId) => db.prepare(
  'SELECT value_num, value_text FROM mat_values WHERE item_id = ? AND attr_id = ?').get('i1', attrId);

// ─── Форма из GET ───

test('характеристики: форма из GET не стирает значения', () => {
  const db = makeDb();
  const before = valueOf(db, 'a-height');
  assert.equal(before.value_num, 100, 'высота записана');

  // Ровно то, что вернул GET /api/materials/items
  const fromGet = db.prepare('SELECT * FROM mat_values WHERE item_id = ?').all('i1');
  setItemValues(db, 'i1', fromGet);

  assert.equal(valueOf(db, 'a-height').value_num, 100, 'высота сохранилась');
  assert.equal(valueOf(db, 'a-price').value_num, 733, 'цена сохранилась');
  assert.equal(valueOf(db, 'a-material').value_text, 'Профиль', 'материал сохранился');
  db.close();
});

test('характеристики: форма {attr_id, value} работает как раньше', () => {
  const db = makeDb();
  setItemValues(db, 'i1', [
    { attr_id: 'a-price', value: 800 },
    { attr_id: 'a-height', value: 120 },
  ]);
  assert.equal(valueOf(db, 'a-price').value_num, 800);
  assert.equal(valueOf(db, 'a-height').value_num, 120);
  db.close();
});

test('характеристики: пустое значение удаляет характеристику', () => {
  const db = makeDb();
  setItemValues(db, 'i1', [{ attr_id: 'a-height', value: '' }]);
  assert.equal(valueOf(db, 'a-height'), undefined, 'высота удалена');
  db.close();
});

test('характеристики: null в форме из GET тоже удаляет', () => {
  const db = makeDb();
  // value_num = null, value_text = null, value_bool = null — пустая строка
  setItemValues(db, 'i1', [
    { attr_id: 'a-height', value_num: null, value_text: null, value_bool: null },
  ]);
  assert.equal(valueOf(db, 'a-height'), undefined);
  db.close();
});

test('характеристики: текстовое значение из формы GET сохраняется', () => {
  const db = makeDb();
  const fromGet = db.prepare('SELECT * FROM mat_values WHERE item_id = ?').all('i1');
  setItemValues(db, 'i1', fromGet);
  assert.equal(valueOf(db, 'a-material').value_text, 'Профиль', 'текст не потерян');
  db.close();
});

// ─── Сквозной сценарий ───

test('характеристики: правка цены не стирает высоту', () => {
  const db = makeDb();
  // Как в интерфейсе: читаем материал, меняем цену, сохраняем
  const item = getItem(db, 'i1');
  assert.equal(item.values.find((v) => v.attr_id === 'a-height').value_num, 100);

  const values = item.values.map((v) => ({ attr_id: v.attr_id, value: v.value_num ?? v.value_text }));
  const updated = values.map((v) => (v.attr_id === 'a-price' ? { ...v, value: 900 } : v));
  updateItem(db, 'i1', { price_cents: 90000, values: updated });

  const after = getItem(db, 'i1');
  assert.equal(after.price_cents, 90000, 'цена обновилась');
  assert.equal(after.values.find((v) => v.attr_id === 'a-height').value_num, 100,
    'высота не потерялась');
  db.close();
});
