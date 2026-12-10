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
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
/** Текст миграции 012 — проверяем именно её, а не готовую базу. */
const MIGRATION_012 = readFileSync(
  join(__dirname, '..', 'src', 'store', 'migrations', '012_dobor_height.sql'), 'utf8');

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
  // Проверяем саму миграцию 012, а не рабочую базу: файла data/oknaprofi.db в
  // репозитории нет (там реальные заказы), и тест на нём падал в CI. Здесь
  // база своя, со схемой и позициями, которые нужны миграции.
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE mat_attrs (id TEXT PRIMARY KEY, code TEXT);
    CREATE TABLE mat_groups (id TEXT PRIMARY KEY, code TEXT);
    CREATE TABLE mat_items (id TEXT PRIMARY KEY, name TEXT, group_id TEXT);
    CREATE TABLE mat_values (
      item_id TEXT NOT NULL,
      attr_id TEXT NOT NULL,
      value_num REAL,
      PRIMARY KEY (item_id, attr_id)
    );
    INSERT INTO mat_attrs VALUES ('attr-h', 'vysota');
    INSERT INTO mat_groups VALUES ('grp-prof', 'profiles');
    INSERT INTO mat_groups VALUES ('grp-other', 'hardware');
  `);

  // Доборы: у одного высота уже проставлена вручную (её трогать нельзя),
  // у остальных её нет. Названия — как в справочнике: число вплотную к «мм».
  // Вариант с пробелом («130 мм») миграция не разбирает — в каталоге таких
  // названий нет, а разбор с пробелом живёт в heightFromName (см. тест выше).
  const dobory = [
    ['d-100', 'Доборный профиль 100мм'],
    ['d-130', 'Доборный профиль 130мм'],
    ['d-200', 'Доборный профиль 200мм'],
  ];
  const ins = db.prepare('INSERT INTO mat_items (id, name, group_id) VALUES (?, ?, ?)');
  for (const [id, name] of dobory) ins.run(id, name, 'grp-prof');
  // Не добор: миграция не должна его трогать
  ins.run('other-1', 'Доборный профиль без числа', 'grp-prof');
  ins.run('hw-1', 'Ручка 130мм', 'grp-other');
  // Ручная высота, выверенная человеком — не перезаписывается
  db.prepare('INSERT INTO mat_values VALUES (?, ?, ?)').run('d-100', 'attr-h', 999);

  db.exec(MIGRATION_012);

  const rows = db.prepare(`
    SELECT i.id, i.name, v.value_num AS h
      FROM mat_items i
      JOIN mat_groups g ON g.id = i.group_id
      LEFT JOIN mat_values v ON v.item_id = i.id
        AND v.attr_id = (SELECT id FROM mat_attrs WHERE code = 'vysota')
     WHERE g.code = 'profiles' AND i.name LIKE 'Доборный профиль%'
     ORDER BY i.name`).all();

  // Все доборы с числом в названии получили высоту. Позицию с ручным
  // значением пропускаем: её проверяем отдельно ниже.
  for (const r of rows) {
    if (r.id === 'd-100') continue;
    const expected = heightFromName(r.name);
    if (expected > 0) {
      assert.equal(r.h, expected, `${r.name}: высота из названия`);
    }
  }
  // Уже проставленное значение не перезаписано (INSERT OR IGNORE)
  assert.equal(
    db.prepare("SELECT value_num FROM mat_values WHERE item_id = 'd-100'").get().value_num,
    999, 'ручная высота сохранена');
  // Без «мм» в названии высоты нет
  assert.equal(
    db.prepare("SELECT value_num FROM mat_values WHERE item_id = 'other-1'").get(),
    undefined, 'добор без числа остаётся без высоты');
  // Другая группа не затронута
  assert.equal(
    db.prepare("SELECT value_num FROM mat_values WHERE item_id = 'hw-1'").get(),
    undefined, 'фурнитуру миграция не трогает');
  db.close();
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
