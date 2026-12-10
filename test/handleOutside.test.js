/**
 * Ручки на виде «снаружи».
 *
 * Ручка стоит с внутренней стороны створки — на фасаде её не видно. Поэтому
 * на виде «снаружи» ручки не рисуются, и хотзон у них тоже нет: иначе
 * подсказка всплывала бы над пустым местом эскиза.
 *
 * Так же уже сделано для накладок и штапика — они принадлежат внутреннему слою.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handlesVisibleOnView, shouldHighlightHover } from '../public/schemaRender.js';

test('ручки: на виде изнутри видны', () => {
  assert.equal(handlesVisibleOnView('inside'), true);
  assert.equal(handlesVisibleOnView(undefined), true, 'по умолчанию — изнутри');
  assert.equal(handlesVisibleOnView(''), true);
  assert.equal(handlesVisibleOnView(null), true);
});

test('ручки: на виде снаружи скрыты', () => {
  assert.equal(handlesVisibleOnView('outside'), false,
    'снаружи ручки не видно — их не рисуем');
});

test('ручки: переключение вида возвращает их обратно', () => {
  // Тот же путь, что делает кнопка «Отразить»
  let view = 'inside';
  const toggle = () => { view = view === 'outside' ? 'inside' : 'outside'; };
  assert.equal(handlesVisibleOnView(view), true);
  toggle();
  assert.equal(view, 'outside');
  assert.equal(handlesVisibleOnView(view), false, 'снаружи — нет');
  toggle();
  assert.equal(view, 'inside');
  assert.equal(handlesVisibleOnView(view), true, 'изнутри — снова есть');
});

test('ручки: неизвестный вид не прячет их молча', () => {
  assert.equal(handlesVisibleOnView('какой-то'), true,
    'прячем только явно «снаружи»');
});

test('ручки: скрытая ручка не подсвечивается и рамкой', () => {
  // Даже если хотзона почему-то осталась, рамку вокруг ручки не рисуем
  assert.equal(shouldHighlightHover({ kind: 'handle' }), false);
});
