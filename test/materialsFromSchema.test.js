/**
 * Регрессия: изделие, собранное в конструкторе, должно сохраняться в заказ.
 *
 * Окно БЕЗ импостов — самый обычный случай, и именно он ломался: элементы
 * чертежа (рама, стекло) не попадали в coordinates/allElements, поэтому
 * материалы не находились и спецификация выходила пустой. Сервер отвечал
 * 422 «Изделие не собрано», хотя изделие на экране было.
 *
 * Тест проверяет оба источника материалов: schema.defaultMaterials и
 * constructions[].insert, а также что заполнение и штапик попадают в строки.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { materialsFromSchema } from '../src/app/server.js';

// Те же UUID, что отдаёт /api/builder/defaults
const DM = {
  frame: '0762aa77-3fc8-4e94-bbcc-e86896245434',
  sash: 'd64f6ec2-07e6-11e6-8303-e67fda7f6b46',
  mullion: '6ec27444-0c52-11ed-9611-84f1e8809c54',
  shtapik: '53e5f69c-0c51-11ed-9611-84f1e8809c54',
  glazing: '8e401fec-bad7-11f0-a958-d15317ee7346',
};

/** Окно без импостов: один контур-рама, coordinates пуст. */
const noImpostSchema = () => ({
  width: 1400, height: 1400,
  constructions: [{ cnstr: 1, parent: 0, kind: 0, x: 1400, y: 1400 }],
  coordinates: [],
  allElements: [],
  defaultMaterials: DM,
});

test('materialsFromSchema: окно без импостов находит материалы', () => {
  const m = materialsFromSchema(noImpostSchema());
  assert.equal(m.frame, DM.frame, 'профиль рамы из defaultMaterials');
  assert.equal(m.glazing, DM.glazing, 'заполнение из defaultMaterials');
  assert.equal(m.bead, DM.shtapik, 'штапик из defaultMaterials');
});

test('materialsFromSchema: пустые coordinates не мешают', () => {
  const s = noImpostSchema();
  s.coordinates = [];
  s.allElements = [];
  const m = materialsFromSchema(s);
  assert.ok(m.frame, 'рама должна найтись и без элементов чертежа');
});

test('materialsFromSchema: заполнение из полости имеет приоритет над дефолтом', () => {
  const s = noImpostSchema();
  const own = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  s.constructions[0].insert = own;
  // Убираем дефолтное заполнение — проверяем именно источник из полости
  s.defaultMaterials = { ...DM, glazing: null };
  const m = materialsFromSchema(s);
  assert.equal(m.glazing, own, 'взято заполнение, выбранное в полости');
});

test('materialsFromSchema: элементы чертежа приоритетнее дефолтов', () => {
  const s = noImpostSchema();
  const fromTemplate = '11111111-2222-3333-4444-555555555555';
  s.allElements = [{ elm_type: 'Рама', nom: fromTemplate }];
  const m = materialsFromSchema(s);
  assert.equal(m.frame, fromTemplate, 'nom элемента важнее defaultMaterials');
});

test('materialsFromSchema: окно с импостом и створкой', () => {
  const s = {
    width: 1400, height: 1400,
    constructions: [
      { cnstr: 1, parent: 0, kind: 0, x: 1400, y: 1400 },
      { cnstr: 2, parent: 1, kind: 0, x: 700, y: 1400 },
      { cnstr: 3, parent: 1, kind: 5, x: 700, y: 1400, furn: 'furn-ref' },
    ],
    coordinates: [{ elm_type: 'Импост', nom: DM.mullion }],
    defaultMaterials: DM,
  };
  const m = materialsFromSchema(s);
  assert.equal(m.mullion, DM.mullion);
  assert.equal(m.hardware, 'furn-ref', 'фурнитура створки');
});

test('materialsFromSchema: пустая схема не падает', () => {
  for (const s of [null, undefined, {}, { constructions: [] }]) {
    const m = materialsFromSchema(s);
    assert.equal(typeof m, 'object');
    assert.ok(m);
  }
});

test('materialsFromSchema: заполнение в constructions[].insert без дефолтов', () => {
  const own = 'ffffffff-0000-1111-2222-333333333333';
  const s = {
    constructions: [
      { cnstr: 1, parent: 0, kind: 0, x: 1400, y: 1400 },
      { cnstr: 2, parent: 1, kind: 0, x: 1400, y: 1400, insert: own },
    ],
    coordinates: [],
  };
  const m = materialsFromSchema(s);
  assert.equal(m.glazing, own);
});
