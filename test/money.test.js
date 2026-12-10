import test from 'node:test';
import assert from 'node:assert/strict';
import { toCents, fromCents, multiply, applyPercent, roundToStep, sumCents, vatFromGross, vatFromNet } from '../src/core/money.js';

test('toCents: разбор рублей в копейки', () => {
  assert.equal(toCents('1234.56'), 123456);
  assert.equal(toCents('1234,56'), 123456);
  assert.equal(toCents(1234.56), 123456);
  assert.equal(toCents('0.1'), 10);
  assert.equal(toCents(''), 0);
  assert.equal(toCents(null), 0);
  assert.equal(toCents('1 234.5'), 123450);
  assert.equal(toCents('-99.99'), -9999);
  assert.equal(toCents('10.005'), 1001); // half-up до копейки
});

test('toCents: отклоняет мусор', () => {
  assert.throws(() => toCents('abc'), RangeError);
  assert.throws(() => toCents(Number.POSITIVE_INFINITY), RangeError);
});

test('fromCents: обратно в строку', () => {
  assert.equal(fromCents(123456), '1234.56');
  assert.equal(fromCents(5), '0.05');
  assert.equal(fromCents(0), '0.00');
  assert.equal(fromCents(-9999), '-99.99');
});

test('нет плавающей точки: 0.1 + 0.2', () => {
  const a = toCents('0.1');
  const b = toCents('0.2');
  assert.equal(fromCents(a + b), '0.30');
});

test('multiply: цена × количество', () => {
  assert.equal(multiply(10000, 1.5), 15000);
  assert.equal(multiply(333, 3), 999);
  assert.equal(multiply(1, 0.5), 1); // half-up
});

test('applyPercent: скидка и наценка', () => {
  assert.equal(applyPercent(100000, 10), 110000);
  assert.equal(applyPercent(100000, -10), 90000);
  assert.equal(applyPercent(100000, 0), 100000);
});

test('roundToStep: округление до шага', () => {
  assert.equal(roundToStep(123456, 100), 123500);
  assert.equal(roundToStep(123456, 1000), 123000);
  assert.equal(roundToStep(123456, 0), 123456);
});

test('sumCents: сумма без потерь', () => {
  assert.equal(sumCents([1, 2, 3]), 6);
  assert.equal(sumCents([]), 0);
  assert.equal(sumCents([2100000000, 2100000000]), 4200000000);
});

test('НДС: из суммы и сверху', () => {
  assert.deepEqual(vatFromGross(120000, 20), { net: 100000, vat: 20000, gross: 120000 });
  assert.deepEqual(vatFromNet(100000, 20), { net: 100000, vat: 20000, gross: 120000 });
});
