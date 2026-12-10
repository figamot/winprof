import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCharacteristic, characteristicSummary } from '../src/core/characteristicParser.js';

// Тестовая характеристика (упрощённая версия из MDM)
const TEST_CHAR = {
  ref: 'test-char-1',
  name: 'Окно 1000x1400',
  x: 1000, y: 1400, s: 1.4, weight: 37.5,
  sys: 'sys-ref',
  owner: 'owner-ref',
  constructions: [
    { cnstr: 1, parent: 0, x: 1000, y: 1400, kind: 0 },
    { cnstr: 2, parent: 1, x: 960, y: 1360, kind: 5, furn: 'furn-ref-1' },
  ],
  coordinates: [
    { cnstr: 1, elm: 1, elm_type: 'Рама', clr: 'clr-1', inset: 'ins-1', x1: 0, y1: 0, x2: 0, y2: 1400, len: 1.4, pos: 'Лев', orientation: 'Вертикальная' },
    { cnstr: 1, elm: 2, elm_type: 'Рама', clr: 'clr-1', inset: 'ins-1', x1: 0, y1: 1400, x2: 1000, y2: 1400, len: 1.0, pos: 'Верх', orientation: 'Горизонтальная' },
    { cnstr: 1, elm: 5, elm_type: 'Стекло', clr: 'clr-glass', inset: 'ins-glass', x1: 73, y1: 73, x2: 927, y2: 1327, s: 0.729 },
  ],
  specification: [
    { elm: 1, nom: 'nom-frame', clr: 'clr-1', len: 1.4, qty: 1, alp1: 90, alp2: 90 },
    { elm: 2, nom: 'nom-frame', clr: 'clr-1', len: 1.0, qty: 1, alp1: 90, alp2: 90 },
  ],
  glasses: [
    { elm: 5, formula: 'СПД 44мм', width: 854, height: 1254, s: 1.071, thickness: 44, is_sandwich: false },
  ],
  svg: '<svg>test</svg>',
};

const NOM_MAP = new Map([
  ['nom-frame', { name: 'Профиль рамы', article: 'PR-001', elm_type: 'Рама', grouping: 'Профиль' }],
]);

test('parseCharacteristic: базовый разбор', () => {
  const result = parseCharacteristic(TEST_CHAR, NOM_MAP);
  
  assert.equal(result.ref, 'test-char-1');
  assert.equal(result.width, 1000);
  assert.equal(result.height, 1400);
  assert.ok(result.area > 0);
  assert.equal(result.weight, 37.5);
});

test('parseCharacteristic: профили извлечены', () => {
  const result = parseCharacteristic(TEST_CHAR, NOM_MAP);
  
  assert.ok(result.profiles.length >= 2, `ожидалось >=2 профилей, получено ${result.profiles.length}`);
  assert.equal(result.profiles[0].elmType, 'Рама');
  assert.equal(result.profiles[0].nomRef, 'nom-frame');
  assert.equal(result.profiles[0].len, 1400); // 1.4м → 1400мм
});

test('parseCharacteristic: стеклопакеты извлечены', () => {
  const result = parseCharacteristic(TEST_CHAR, NOM_MAP);
  
  assert.equal(result.glasses.length, 1);
  assert.equal(result.glasses[0].formula, 'СПД 44мм');
  assert.equal(result.glasses[0].thickness, 44);
  assert.ok(result.glasses[0].area > 0);
});

test('parseCharacteristic: фурнитура из конструкций', () => {
  const result = parseCharacteristic(TEST_CHAR, NOM_MAP);
  
  assert.equal(result.hardware.length, 1);
  assert.equal(result.hardware[0].furnRef, 'furn-ref-1');
  assert.equal(result.hardware[0].cnstr, 2);
});

test('parseCharacteristic: SVG сохранён', () => {
  const result = parseCharacteristic(TEST_CHAR, NOM_MAP);
  assert.equal(result.svg, '<svg>test</svg>');
});

test('parseCharacteristic: пустая характеристика', () => {
  const empty = { ref: 'empty', name: 'Пустая' };
  const result = parseCharacteristic(empty);
  
  assert.equal(result.ref, 'empty');
  assert.equal(result.profiles.length, 0);
  assert.equal(result.glasses.length, 0);
  assert.equal(result.hardware.length, 0);
  assert.equal(result.svg, null);
});

test('characteristicSummary: сводка', () => {
  const parsed = parseCharacteristic(TEST_CHAR, NOM_MAP);
  const summary = characteristicSummary(parsed);
  
  assert.equal(summary.ref, 'test-char-1');
  assert.match(summary.dimensions, /1000×1400/);
  assert.ok(summary.hasSvg);
  assert.ok(summary.profilesCount >= 2);
  assert.equal(summary.glassesCount, 1);
});
