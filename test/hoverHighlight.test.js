/**
 * Подсветка элемента под курсором.
 *
 * Оранжевая рамка нужна для зон чертежа (профиль, стекло, штапик, накладка,
 * импост) — она показывает, что именно попадёт под клик. Ручке она не нужна:
 * это готовая деталь из базы, у неё есть свой контур, и рамка вокруг него
 * только мешала читать эскиз. Соединения тоже рисуются отдельной круглой
 * меткой, а не рамкой.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldHighlightHover } from '../public/schemaRender.js';

test('подсветка: зоны чертежа подсвечиваются', () => {
  for (const kind of ['profile', 'glass', 'shtapik', 'onlay', 'muntin', 'impost']) {
    assert.equal(shouldHighlightHover({ kind }), true, `${kind} — рамка нужна`);
  }
});

test('подсветка: ручка не подсвечивается', () => {
  assert.equal(shouldHighlightHover({ kind: 'handle' }), false,
    'рамка вокруг ручки мешает читать эскиз');
});

test('подсветка: соединение не подсвечивается рамкой', () => {
  assert.equal(shouldHighlightHover({ kind: 'connection' }), false,
    'у соединения своя круглая метка');
});

test('подсветка: без хотзоны рисовать нечего', () => {
  assert.equal(shouldHighlightHover(null), false);
  assert.equal(shouldHighlightHover(undefined), false);
});

test('подсветка: неизвестный вид — подсвечиваем по общему правилу', () => {
  assert.equal(shouldHighlightHover({ kind: 'какой-то-новый' }), true,
    'новые виды зон не должны молча терять подсветку');
});
