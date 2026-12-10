/**
 * Пунктир треугольника открывания на виде «снаружи».
 *
 * Направление открывания — свойство изделия, поэтому треугольник виден на
 * обоих видах. Но снаружи ручки нет (она с внутренней стороны створки), и
 * линия открывания там условная — рисуется пунктиром. Изнутри остаётся
 * сплошной, как в референсе.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dashForOutside } from '../public/schemaRender.js';

test('пунктир: снаружи линия пунктирная', () => {
  assert.equal(dashForOutside(true), true);
});

test('пунктир: изнутри линия сплошная', () => {
  assert.equal(dashForOutside(false), false);
});

test('пунктир: значение приводится к boolean', () => {
  // В drawSchema приходит результат сравнения, но функция не должна
  // зависеть от того, что именно ей передали
  assert.equal(dashForOutside(undefined), false);
  assert.equal(dashForOutside(null), false);
  assert.equal(dashForOutside(0), false);
  assert.equal(dashForOutside('outside'), true, 'непустая строка — истина');
});

test('пунктир: переключение вида переключает и линию', () => {
  // Тот же путь, что делает кнопка «Отразить»
  let view = 'inside';
  const toggle = () => { view = view === 'outside' ? 'inside' : 'outside'; };
  assert.equal(dashForOutside(view === 'outside'), false, 'изнутри — сплошная');
  toggle();
  assert.equal(dashForOutside(view === 'outside'), true, 'снаружи — пунктир');
  toggle();
  assert.equal(dashForOutside(view === 'outside'), false, 'обратно изнутри — сплошная');
});
