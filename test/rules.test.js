import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, evaluateAll, RuleError } from '../src/core/rules.js';

test('арифметика и пути к данным', () => {
  const data = { w: 1000, h: 1500 };
  assert.equal(evaluate(['mul', 2, ['add', '$.w', '$.h']], data), 5000);
  assert.equal(evaluate(['sub', '$.h', '$.w'], data), 500);
  assert.equal(evaluate('$.w', data), 1000);
  assert.equal(evaluate(42, data), 42);
});

test('деление на ноль — явная ошибка', () => {
  assert.throws(() => evaluate(['div', 1, 0], {}), RuleError);
  assert.throws(() => evaluate(['mod', 1, 0], {}), RuleError);
});

test('условия и сравнения', () => {
  const data = { weight: 60 };
  assert.equal(evaluate(['if', ['cmp', 'gt', '$.weight', 50], 'heavy', 'light'], data), 'heavy');
  assert.equal(evaluate(['if', ['cmp', 'le', '$.weight', 50], 'light', 'heavy'], data), 'heavy');
  assert.equal(evaluate(['and', true, false], data), false);
  assert.equal(evaluate(['or', false, true], data), true);
  assert.equal(evaluate(['not', false], data), true);
});

test('let: локальные переменные', () => {
  const expr = ['let', { a: ['mul', 2, 3], b: ['add', 'a', 4] }, ['mul', 'a', 'b']];
  assert.equal(evaluate(expr, {}), 60);
});

test('ceilTo и округления', () => {
  assert.equal(evaluate(['ceilTo', 1001, 100], {}), 1100);
  assert.equal(evaluate(['ceilTo', 1000, 100], {}), 1000);
  assert.equal(evaluate(['round', 2.5], {}), 3);
  assert.equal(evaluate(['floor', 2.9], {}), 2);
});

test('N-арные операции', () => {
  assert.equal(evaluate(['sum', 1, 2, 3, 4], {}), 10);
  assert.equal(evaluate(['avg', 2, 4, 6], {}), 4);
  assert.equal(evaluate(['product', 2, 3, 4], {}), 24);
});

test('неизвестная операция запрещена (нет eval)', () => {
  assert.throws(() => evaluate(['eval', '1+1'], {}), RuleError);
  assert.throws(() => evaluate(['constructor', 'x'], {}), RuleError);
});

test('ограничение вложенности', () => {
  let expr = 1;
  for (let i = 0; i < 200; i += 1) expr = ['add', expr, 1];
  assert.throws(() => evaluate(expr, {}), RuleError);
});

test('отсутствующий операнд — ошибка, а не ноль', () => {
  assert.throws(() => evaluate(['add', '$.missing', 1], {}), RuleError);
});

test('evaluateAll: набор правил', () => {
  const rules = [
    { id: 'perimeter', expr: ['mul', 2, ['add', '$.w', '$.h']] },
    { id: 'area', expr: ['mul', '$.w', '$.h'] },
  ];
  assert.deepEqual(evaluateAll(rules, { w: 2, h: 3 }), { perimeter: 10, area: 6 });
});
