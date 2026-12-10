// Тесты: характеристика «Вес заполнения» и её влияние на подбор фурнитуры.
// Требуют базы данных, поэтому пропускаются, если файла базы нет.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { expandFurnitureLines } from '../src/app/server.js';

const DB_PATH = join(import.meta.dirname, '..', 'data', 'oknaprofi.db');
const HAS_DB = existsSync(DB_PATH);

function withDb(fn) {
  if (!HAS_DB) { test.skip('нет базы данных'); return; }
  const db = new DatabaseSync(DB_PATH);
  try { fn(db); } finally { db.close(); }
}

const PRESET_GU = '44624c42-0c4d-11ed-9611-84f1e8809c54'; // GU UNI-JET SCF Пов/откдное

test('вес заполнения: характеристика заведена и привязана к единице кг/м²', () => {
  withDb((db) => {
    const unit = db.prepare("SELECT * FROM mat_units WHERE code = 'kgm2'").get();
    assert.ok(unit, 'единица «кг/м²» есть в справочнике');
    assert.equal(unit.name, 'кг/м²');
    assert.equal(unit.kind, 'mass');

    const attr = db.prepare("SELECT * FROM mat_attrs WHERE code = 'ves_zapolneniya'").get();
    assert.ok(attr, 'характеристика «Вес заполнения» есть');
    assert.equal(attr.name, 'Вес заполнения');
    assert.equal(attr.unit, 'kgm2');
    assert.equal(attr.value_type, 'number');
    // Характеристика материала, а не геометрии: масса — свойство заполнения
    assert.equal(attr.group_id, 'grp-material');
  });
});

test('вес заполнения: значения осмысленны — кг/м² по толщине стекла', () => {
  withDb((db) => {
    const attr = db.prepare("SELECT id FROM mat_attrs WHERE code = 'ves_zapolneniya'").get();
    const rows = db.prepare(`
      SELECT i.code, i.name, v.value_num AS kg
        FROM mat_values v JOIN mat_items i ON i.id = v.item_id
       WHERE v.attr_id = ?`).all(attr.id);
    assert.ok(rows.length > 90, `значений должно быть много, а их ${rows.length}`);

    // Стекло весит 2500 кг/м³, то есть 2,5 кг/м² на каждый миллиметр.
    // Пакет из 14 мм стекла — это 35 кг/м². Проверяем границы разумного:
    // пустая панель легче, многокамерный пакет тяжелее, но не абсурдно.
    for (const r of rows) {
      assert.ok(r.kg >= 5 && r.kg <= 80,
        `масса «${r.name}» = ${r.kg} кг/м² вне разумного диапазона`);
    }

    // Конкретный контроль: 50-мм пакет (6VLt)-18Al-(4M1)-18AL-(4M1)
    // содержит 6 + 4 + 4 = 14 мм стекла → 35 кг/м².
    const sample = db.prepare(`
      SELECT v.value_num AS kg FROM mat_values v
        JOIN mat_items i ON i.id = v.item_id
       WHERE v.attr_id = ? AND i.code = 'STP00000163'`).get(attr.id);
    assert.equal(sample?.kg, 35, 'стеклопакет 14 мм стекла весит 35 кг/м²');
  });
});

test('вес заполнения: заполнение по умолчанию имеет массу', () => {
  withDb((db) => {
    // Все изделия создаются с этим заполнением, поэтому без его массы вес
    // створки посчитать нельзя и подбор фурнитуры по весу не работает.
    const def = db.prepare("SELECT id FROM mat_items WHERE code = 'STP00000184'").get();
    assert.ok(def, 'заполнение по умолчанию есть в базе');
    const attr = db.prepare("SELECT id FROM mat_attrs WHERE code = 'ves_zapolneniya'").get();
    const v = db.prepare('SELECT value_num FROM mat_values WHERE item_id = ? AND attr_id = ?')
      .get(def.id, attr.id);
    assert.ok(v?.value_num > 0, 'масса заполнения по умолчанию заполнена');
    assert.equal(v.value_num, 35);
  });
});

test('фурнитура: известный вес отсекает деталь с высоким порогом', () => {
  withDb((db) => {
    // В наборе FN_GU DK есть деталь с порогом 131…1000 кг («Комплект для
    // снижения нагрузки»). Створка 882×1133 весит около 40 кг, значит деталь
    // в состав попасть не должна.
    const light = expandFurnitureLines({
      constructions: [{
        cnstr: 2, parent: 1, kind: 5, w: 882, h: 1133, furn: PRESET_GU,
      }],
    }, db, { weightByCnstr: new Map([[2, 40.1]]) });

    const heavyPart = light.lines.filter((l) => /снижения нагрузки/i.test(l.name));
    assert.equal(heavyPart.length, 0, 'деталь с порогом 131 кг не попала в лёгкую створку');
    assert.equal(light.problems.filter((p) => p.code === 'furn_weight_unknown').length, 0,
      'вес известен — предупреждения нет');
  });
});

test('фурнитура: известный вес оставляет деталь с высоким порогом на тяжёлой створке', () => {
  withDb((db) => {
    const heavy = expandFurnitureLines({
      constructions: [{
        cnstr: 2, parent: 1, kind: 5, w: 882, h: 1133, furn: PRESET_GU,
      }],
    }, db, { weightByCnstr: new Map([[2, 200]]) });

    assert.ok(heavy.lines.some((l) => /снижения нагрузки/i.test(l.name)),
      'на створке 200 кг разгружатель нужен');
    assert.equal(heavy.problems.filter((p) => p.code === 'furn_weight_unknown').length, 0);
  });
});

test('фурнитура: без веса деталь с порогом включается и выдаётся предупреждение', () => {
  withDb((db) => {
    const unknown = expandFurnitureLines({
      constructions: [{
        cnstr: 2, parent: 1, kind: 5, w: 882, h: 1133, furn: PRESET_GU,
      }],
    }, db);

    assert.ok(unknown.lines.some((l) => /снижения нагрузки/i.test(l.name)),
      'вес неизвестен — деталь не отсекается');
    assert.equal(unknown.problems.filter((p) => p.code === 'furn_weight_unknown').length, 1,
      'и об этом честно предупреждаем');
  });
});
