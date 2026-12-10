/**
 * Пустой шаблон: кнопка удаляет текущее окно и ставит дефолтное.
 *
 * Проверяем движковую часть — что createSchema даёт именно «голую» раму и что
 * после стирания окна в схеме не остаётся следов прежнего изделия.
 * Пустое окно определяется по контурам, приставным профилям и элементам.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSchema, splitContour, toggleSash, addAttachment,
  buildGeometry, layoutContours, KIND_FRAME, KIND_SASH,
  CONSTRUCTIVE_DEFAULTS, setConstructive,
} from '../src/core/schemaBuilder.js';

const W = 1400;
const H = 1400;

function withConstructive(fn) {
  const prev = { ...CONSTRUCTIVE_DEFAULTS };
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS });
  try { return fn(); } finally { setConstructive(prev); }
}

/**
 * Пустое ли окно — та же проверка, что в интерфейсе (isEmptyWindow).
 * Здесь повторена, потому что app.js — браузерный модуль и в тестах не грузится.
 */
function isEmptyWindow(schema) {
  if (!schema) return true;
  if ((schema.constructions || []).length > 1) return false;
  if ((schema.attachments || []).length) return false;
  for (const c of schema.coordinates || []) {
    if (c.elm_type === 'Импост' || c.elm_type === 'Створка') return false;
  }
  return true;
}

test('пустой шаблон: дефолтная схема — только рама', () => {
  const s = createSchema(W, H);
  assert.equal(s.width, W);
  assert.equal(s.height, H);
  assert.equal(s.constructions.length, 1, 'один контур — рама');
  assert.equal(s.constructions[0].kind, KIND_FRAME, 'это рама');
  assert.equal(s.constructions[0].parent, 0, 'корневой');
  assert.deepEqual(s.coordinates, [], 'нет ни одного элемента');
  assert.deepEqual(s.attachments, [], 'нет приставных профилей');
  assert.deepEqual(s.hidden, [], 'нет скрытых элементов');
});

test('пустой шаблон: дефолтная схема считается пустой', () => {
  const s = createSchema(W, H);
  assert.equal(isEmptyWindow(s), true, 'терять нечего — подтверждение не нужно');
});

test('пустой шаблон: после створки окно уже не пустое', () => {
  const s = createSchema(W, H);
  splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: H });
  toggleSash(s, 2);
  assert.equal(isEmptyWindow(s), false, 'есть створка — спросим подтверждение');
});

test('пустой шаблон: после импоста окно не пустое', () => {
  const s = createSchema(W, H);
  splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: H });
  assert.equal(isEmptyWindow(s), false, 'импост тоже терять жалко');
});

test('пустой шаблон: добор делает окно непустым', () => {
  const s = createSchema(W, H);
  addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 150 });
  assert.equal(isEmptyWindow(s), false, 'приставной профиль — тоже содержимое');
});

test('пустой шаблон: замена стирает всё содержимое', () => {
  const s = createSchema(W, H);
  splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: H });
  toggleSash(s, 2);
  addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 150 });
  assert.equal(isEmptyWindow(s), false, 'до замены окно заполнено');

  // Ровно то, что делает кнопка: новая схема вместо старой
  const blank = createSchema(W, H);
  assert.equal(isEmptyWindow(blank), true, 'после замены пусто');
  assert.equal(blank.constructions.length, 1, 'осталась одна рама');
  assert.equal(blank.attachments.length, 0, 'доборы ушли');
});

test('пустой шаблон: новая схема не делит состояние со старой', () => {
  const s = createSchema(W, H);
  splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: H });
  toggleSash(s, 2);

  const blank = createSchema(W, H);
  // Правка старой схемы не должна задевать новую: это разные объекты
  s.constructions.push({ cnstr: 99, parent: 1, kind: KIND_SASH, x: 100, y: 100 });
  assert.equal(blank.constructions.length, 1, 'новая схема не изменилась');
  assert.notEqual(blank.constructions, s.constructions, 'массивы разные');
});

test('пустой шаблон: счётчики начинаются заново', () => {
  const s = createSchema(W, H);
  splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: H });
  toggleSash(s, 2);
  assert.ok(s.nextCnstr > 2, 'в рабочей схеме счётчик сдвинут');

  const blank = createSchema(W, H);
  assert.equal(blank.nextCnstr, 2, 'новый контур получит номер 2');
  assert.equal(blank.nextAttach, 1, 'новый добор получит номер 1');
  assert.equal(blank.nextElm, 1, 'новый элемент получит номер 1');
});

test('пустой шаблон: дефолтная схема даёт корректную геометрию', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    const geo = buildGeometry(s);
    assert.equal(geo.contours.length, 1, 'один контур в геометрии');
    assert.equal(geo.contours[0].kind, KIND_FRAME);
    // Рама по периметру: четыре профиля
    const frames = geo.profiles.filter((p) => p.elm_type === 'Рама');
    assert.equal(frames.length, 4, 'четыре профиля рамы');
    // Полость одна — рама целиком
    assert.equal(geo.glasses.length, 1, 'одно заполнение');
    assert.ok(geo.glasses[0].w > 0 && geo.glasses[0].h > 0, 'заполнение не вырождено');
  });
});

test('пустой шаблон: другой габарит тоже работает', () => {
  const s = createSchema(2000, 1200);
  assert.equal(s.width, 2000);
  assert.equal(s.height, 1200);
  assert.equal(isEmptyWindow(s), true);
  assert.equal(s.constructions[0].x, 2000, 'рама по новой ширине');
  assert.equal(s.constructions[0].y, 1200, 'рама по новой высоте');
});

test('пустой шаблон: layoutContours раскладывает единственную раму', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    const geo = buildGeometry(s);
    const laid = layoutContours(s, geo);
    assert.ok(laid, 'раскладка построилась');
    const leaves = (laid.contours || laid).filter
      ? (laid.contours || laid)
      : [];
    assert.ok(leaves.length >= 1, 'есть хотя бы один контур');
  });
});
