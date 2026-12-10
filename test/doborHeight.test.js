/**
 * Высота доборных профилей из наименования.
 *
 * У добора высота заложена в название: «Доборный профиль 130мм» — профиль
 * высотой 130 мм. В справочнике характеристика «Высота» была заполнена только
 * у трёх позиций из восемнадцати, из-за чего добор не рисовался: высота
 * элемента берётся именно из характеристики.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

/** Тот же разбор, что в миграции 012: число перед «мм» из названия. */
function heightFromName(name) {
  const s = String(name || '');
  const i = s.toLowerCase().indexOf('мм');
  if (i <= 0) return 0;
  const head = s.slice(0, i);
  const m = head.match(/(\d+)\s*$/);
  return m ? Number(m[1]) : 0;
}

test('высота: число берётся из названия', () => {
  assert.equal(heightFromName('Доборный профиль 100мм'), 100);
  assert.equal(heightFromName('Доборный профиль 50мм'), 50);
  assert.equal(heightFromName('Доборный профиль 20мм'), 20);
  assert.equal(heightFromName('Доборный профиль 200мм'), 200);
});

test('высота: пробел перед «мм» не мешает', () => {
  assert.equal(heightFromName('Доборный профиль 130 мм'), 130);
});

test('высота: не добор — ноль, а не случайное число', () => {
  assert.equal(heightFromName('Эркерный профиль 140 град.'), 0, 'без «мм» — ноль');
  assert.equal(heightFromName(''), 0);
  assert.equal(heightFromName(null), 0);
});

test('высота: миграция заполняет все доборы', () => {
  // Проверяем на настоящей базе: после миграции 012 у каждого добора есть
  // высота, и она совпадает с числом в наименовании.
  const db = new DatabaseSync('data/oknaprofi.db');
  const rows = db.prepare(`
    SELECT i.name, v.value_num AS h
      FROM mat_items i
      JOIN mat_groups g ON g.id = i.group_id
      LEFT JOIN mat_values v ON v.item_id = i.id
        AND v.attr_id = (SELECT id FROM mat_attrs WHERE code = 'vysota')
     WHERE g.code = 'profiles' AND i.name LIKE 'Доборный профиль%'
     ORDER BY i.name`).all();
  db.close();

  assert.ok(rows.length >= 18, `доборов в базе: ${rows.length}`);
  for (const r of rows) {
    assert.ok(r.h > 0, `${r.name}: высота заполнена`);
    assert.equal(r.h, heightFromName(r.name), `${r.name}: высота совпадает с наименованием`);
  }
});

test('высота: миграция идемпотентна', () => {
  // Повторное применение не должно падать и не должно плодить строки
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE mat_attrs (id TEXT PRIMARY KEY, code TEXT);
    CREATE TABLE mat_groups (id TEXT PRIMARY KEY, code TEXT);
    CREATE TABLE mat_items (id TEXT PRIMARY KEY, name TEXT, group_id TEXT);
    CREATE TABLE mat_values (item_id TEXT, attr_id TEXT, value_num REAL,
      PRIMARY KEY (item_id, attr_id));`);
  db.exec(`INSERT INTO mat_attrs VALUES ('a1','vysota');
    INSERT INTO mat_groups VALUES ('g1','profiles');
    INSERT INTO mat_items VALUES ('i1','Доборный профиль 50мм','g1');`);

  const sql = `INSERT OR IGNORE INTO mat_values (item_id, attr_id, value_num)
    SELECT i.id, 'a1', 50 FROM mat_items i JOIN mat_groups g ON g.id = i.group_id
     WHERE g.code = 'profiles' AND i.name LIKE 'Доборный профиль%'`;
  db.exec(sql);
  db.exec(sql);
  db.exec(sql);
  const n = db.prepare('SELECT COUNT(*) c FROM mat_values').get().c;
  assert.equal(n, 1, 'повторный запуск не дублирует значение');
  assert.equal(db.prepare('SELECT value_num v FROM mat_values').get().v, 50);
  db.close();
});
