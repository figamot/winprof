/**
 * Тесты нормализации названий характеристик и защиты от дублей.
 *
 * Главное требование: одна величина не должна заводиться дважды под
 * разными названиями. «Ширина», «ширина, мм», «ШИРИНА» — это одно и то же.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAttrName, attrCodeFromName, nameSimilarity } from '../src/store/attrNames.js';

test('нормализация: регистр не важен', () => {
  assert.equal(normalizeAttrName('Ширина'), 'ширина');
  assert.equal(normalizeAttrName('ширина'), 'ширина');
  assert.equal(normalizeAttrName('ШИРИНА'), 'ширина');
  assert.equal(normalizeAttrName('ШиРиНа'), 'ширина');
});

test('нормализация: ё и е — одна буква', () => {
  assert.equal(normalizeAttrName('Ёмкость'), normalizeAttrName('Емкость'));
  assert.equal(normalizeAttrName('Толщина'), normalizeAttrName('Толщина'));
});

test('нормализация: единица измерения в названии не создаёт новую характеристику', () => {
  const base = normalizeAttrName('Ширина');
  for (const v of ['Ширина, мм', 'Ширина (мм)', 'Ширина, мм.', 'Ширина мм', 'Ширина  мм']) {
    assert.equal(normalizeAttrName(v), base, `«${v}» должно свестись к «Ширина»`);
  }
});

test('нормализация: составные единицы срезаются целиком', () => {
  assert.equal(normalizeAttrName('Плотность, кг/м³'), 'плотность');
  assert.equal(normalizeAttrName('Плотность (кг/м3)'), 'плотность');
  assert.equal(normalizeAttrName('Площадь, м²'), 'площадь');
  assert.equal(normalizeAttrName('Длина, м.п.'), 'длина');
  assert.equal(normalizeAttrName('Цена, руб.'), 'цена');
});

test('нормализация: пробелы, дефисы и запятые не влияют', () => {
  assert.equal(normalizeAttrName('Толщина профиля'), 'толщинапрофиля');
  assert.equal(normalizeAttrName('Толщина  профиля'), 'толщинапрофиля');
  assert.equal(normalizeAttrName('Толщина-профиля'), 'толщинапрофиля');
  assert.equal(normalizeAttrName('  Толщина профиля  '), 'толщинапрофиля');
});

test('нормализация: разные величины остаются разными', () => {
  assert.notEqual(normalizeAttrName('Ширина'), normalizeAttrName('Высота'));
  assert.notEqual(normalizeAttrName('Ширина'), normalizeAttrName('Толщина'));
  assert.notEqual(normalizeAttrName('Плотность'), normalizeAttrName('Светопропускание'));
});

test('нормализация: пустое и мусорное название', () => {
  assert.equal(normalizeAttrName(''), '');
  assert.equal(normalizeAttrName('   '), '');
  assert.equal(normalizeAttrName(null), '');
  assert.equal(normalizeAttrName(undefined), '');
  // Только знаки — нормализованная форма пустая, такую характеристику не создать
  assert.equal(normalizeAttrName('---'), '');
});

test('код характеристики: латиница, стабилен и читаем', () => {
  assert.equal(attrCodeFromName('Ширина'), 'shirina');
  assert.equal(attrCodeFromName('Толщина профиля'), 'tolschina_profilya');
  assert.equal(attrCodeFromName('RAL'), 'ral');
  // Код не должен начинаться с цифры
  assert.match(attrCodeFromName('4-й размер'), /^[a-z]/);
  // Непустой даже для мусора
  assert.ok(attrCodeFromName('---').length > 0);
});

test('похожесть: точное совпадение даёт 1', () => {
  assert.equal(nameSimilarity('Ширина', 'ширина'), 1);
  assert.equal(nameSimilarity('Толщина профиля', 'Толщина профиля, мм'), 1);
});

test('похожесть: близкие названия попадают в порог подсказки', () => {
  // Порог, при котором форма предлагает существующую характеристику
  const THRESHOLD = 0.72;
  assert.ok(nameSimilarity('Ширина', 'Ширина профиля') >= THRESHOLD,
    '«Ширина» и «Ширина профиля» — повод предложить существующую');
  assert.ok(nameSimilarity('Плотность', 'Плотность материала') >= THRESHOLD);
  assert.ok(nameSimilarity('Толщина', 'Толщина профиля') >= THRESHOLD);
});

test('похожесть: разные величины не считаются дублями', () => {
  const THRESHOLD = 0.72;
  assert.ok(nameSimilarity('Ширина', 'Высота') < THRESHOLD);
  assert.ok(nameSimilarity('Ширина', 'Толщина') < THRESHOLD);
  assert.ok(nameSimilarity('Плотность', 'Светопропускание') < THRESHOLD);
});
