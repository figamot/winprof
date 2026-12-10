/**
 * Агрегация спецификаций: одинаковый материал — одна строка.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  specLineKey, aggregateSpecLines, aggregateOrderSpec, formatPositions,
} from '../src/core/specAggregate.js';

const line = (o) => ({ kind: 'element-extra', unit: 'шт', unitPrice: 1000, ...o });

// ─── Ключ ───

test('ключ: артикул важнее наименования', () => {
  const a = specLineKey({ article: 'A1', name: 'Профиль', unit: 'м', unitPrice: 100 });
  const b = specLineKey({ article: 'A1', name: 'Другое имя', unit: 'м', unitPrice: 100 });
  assert.equal(a, b, 'одно и то же — один ключ');
});

test('ключ: без артикула сравниваем по наименованию', () => {
  const a = specLineKey({ name: 'Услуга', unit: 'шт', unitPrice: 100 });
  const b = specLineKey({ name: 'Услуга', unit: 'шт', unitPrice: 100 });
  assert.equal(a, b);
});

test('ключ: разная единица — разные позиции', () => {
  const m = specLineKey({ article: 'A1', unit: 'м', unitPrice: 100 });
  const pc = specLineKey({ article: 'A1', unit: 'шт', unitPrice: 100 });
  assert.notEqual(m, pc, 'метр и штука не складываются');
});

test('ключ: разная цена — разные позиции', () => {
  const a = specLineKey({ article: 'A1', unit: 'шт', unitPrice: 100 });
  const b = specLineKey({ article: 'A1', unit: 'шт', unitPrice: 200 });
  assert.notEqual(a, b, 'у одного артикула бывает несколько цен');
});

// ─── Слияние ───

test('слияние: количество складывается, сумма пересчитывается', () => {
  const lines = [
    line({ article: 'UM39', name: 'Саморез', qty: 12, unitPrice: 500 }),
    line({ article: 'UM39', name: 'Саморез', qty: 30, unitPrice: 500 }),
    line({ article: 'UM39', name: 'Саморез', qty: 17, unitPrice: 500 }),
  ];
  const agg = aggregateSpecLines(lines);
  assert.equal(agg.length, 1, 'одна строка');
  assert.equal(agg[0].qty, 59);
  assert.equal(agg[0].sum, Math.round(59 * 500), 'сумма от общего количества');
  assert.equal(agg[0].merged, 3);
});

test('слияние: разные материалы не смешиваются', () => {
  const agg = aggregateSpecLines([
    line({ article: 'A', name: 'Первый', qty: 1 }),
    line({ article: 'B', name: 'Второй', qty: 1 }),
  ]);
  assert.equal(agg.length, 2);
});

test('слияние: порядок — по первому появлению', () => {
  const agg = aggregateSpecLines([
    line({ article: 'B', name: 'Второй', qty: 1 }),
    line({ article: 'A', name: 'Первый', qty: 1 }),
    line({ article: 'B', name: 'Второй', qty: 1 }),
  ]);
  assert.deepEqual(agg.map((l) => l.article), ['B', 'A']);
});

test('слияние: одиночная строка не помечается как слитая', () => {
  const agg = aggregateSpecLines([line({ article: 'A', name: 'Один', qty: 3 })]);
  assert.equal(agg.length, 1);
  assert.equal(agg[0].merged, undefined, 'нет пометки');
  assert.equal(agg[0].qty, 3);
});

test('слияние: сумма накапливается из строк, а не от общего количества', () => {
  // Округление до копейки на каждой строке: если считать от общего
  // количества, итог разойдётся с суммой по позициям на копейки.
  const lines = [
    line({ article: 'A', name: 'X', unit: 'м', qty: 0.333, unitPrice: 1000, sum: 333 }),
    line({ article: 'A', name: 'X', unit: 'м', qty: 0.333, unitPrice: 1000, sum: 333 }),
    line({ article: 'A', name: 'X', unit: 'м', qty: 0.334, unitPrice: 1000, sum: 334 }),
  ];
  const agg = aggregateSpecLines(lines);
  assert.equal(agg[0].qty, 1, 'количество сложилось');
  assert.equal(agg[0].sum, 1000, 'сумма строк, а не 1 × 1000 от округления');
});

test('слияние: без готовой суммы считается количество × цена', () => {
  const agg = aggregateSpecLines([
    line({ article: 'A', name: 'X', qty: 3, unitPrice: 700 }),
    line({ article: 'A', name: 'X', qty: 2, unitPrice: 700 }),
  ]);
  assert.equal(agg[0].sum, 3500, '5 × 700');
});

test('слияние: пустой список безопасен', () => {
  assert.deepEqual(aggregateSpecLines([]), []);
  assert.deepEqual(aggregateSpecLines(null), []);
  assert.deepEqual(aggregateSpecLines([null, undefined]), []);
});

test('слияние: дробное количество округляется до тысячных', () => {
  const agg = aggregateSpecLines([
    line({ article: 'P', name: 'Профиль', unit: 'м', qty: 2.272, unitPrice: 450000 }),
    line({ article: 'P', name: 'Профиль', unit: 'м', qty: 1.037, unitPrice: 450000 }),
  ]);
  assert.equal(agg[0].qty, 3.309);
});

test('слияние: примечания объединяются без повторов', () => {
  const agg = aggregateSpecLines([
    line({ article: 'A', name: 'X', qty: 1, note: 'Рама' }),
    line({ article: 'A', name: 'X', qty: 1, note: 'Створка' }),
    line({ article: 'A', name: 'X', qty: 1, note: 'Рама' }),
  ]);
  assert.equal(agg[0].note, 'Рама; Створка', 'без дублей');
});

test('слияние: длинный список примечаний обрезается', () => {
  const notes = ['a', 'b', 'c', 'd', 'e', 'f'];
  const agg = aggregateSpecLines(notes.map((n) => line({ article: 'A', name: 'X', qty: 1, note: n })));
  assert.match(agg[0].note, /ещё 2$/, 'остаток обозначен');
});

test('слияние: мета полостей сохраняется списком', () => {
  const agg = aggregateSpecLines([
    line({ kind: 'glazing', article: 'STP', name: 'СПД', unit: 'м²', qty: 2.272, unitPrice: 450000, meta: { panel: 'p1', width: 953, height: 2437 } }),
    line({ kind: 'glazing', article: 'STP', name: 'СПД', unit: 'м²', qty: 1.037, unitPrice: 450000, meta: { panel: 'p2', width: 435, height: 2509 } }),
  ]);
  assert.equal(agg.length, 1);
  assert.equal(agg[0].meta.panels.length, 2, 'раскрой не потерян');
  assert.equal(agg[0].meta.panels[0].width, 953);
});

test('слияние: мета одиночной строки остаётся объектом', () => {
  const agg = aggregateSpecLines([
    line({ kind: 'glazing', article: 'STP', name: 'СПД', unit: 'м²', qty: 2, unitPrice: 100, meta: { panel: 'p1' } }),
  ]);
  assert.equal(agg[0].meta.panel, 'p1');
});

// ─── Сводка по заказу ───

test('заказ: количество умножается на число изделий в позиции', () => {
  const order = {
    items: [
      { quantity: 5, spec: { lines: [line({ article: 'UM39', name: 'Саморез', qty: 12 })] } },
    ],
  };
  const agg = aggregateOrderSpec(order);
  assert.equal(agg.length, 1);
  assert.equal(agg[0].qty, 60, '12 × 5 изделий');
  assert.deepEqual(agg[0].positions, [1]);
});

test('заказ: одинаковый материал из разных позиций складывается', () => {
  const order = {
    items: [
      { quantity: 1, spec: { lines: [line({ article: 'UM39', name: 'Саморез', qty: 12 })] } },
      { quantity: 2, spec: { lines: [line({ article: 'UM39', name: 'Саморез', qty: 10 })] } },
      { quantity: 1, spec: { lines: [line({ article: 'OTHER', name: 'Клипса', qty: 4 })] } },
    ],
  };
  const agg = aggregateOrderSpec(order);
  assert.equal(agg.length, 2);
  const screw = agg.find((l) => l.article === 'UM39');
  assert.equal(screw.qty, 32, '12×1 + 10×2');
  assert.deepEqual(screw.positions, [1, 2], 'из каких позиций');
});

test('заказ: позиции в сводке отсортированы', () => {
  const order = {
    items: [
      { quantity: 1, spec: { lines: [line({ article: 'A', name: 'X', qty: 1 })] } },
      { quantity: 1, spec: { lines: [line({ article: 'B', name: 'Y', qty: 1 })] } },
      { quantity: 1, spec: { lines: [line({ article: 'A', name: 'X', qty: 1 })] } },
    ],
  };
  const agg = aggregateOrderSpec(order);
  assert.deepEqual(agg.find((l) => l.article === 'A').positions, [1, 3]);
});

test('заказ: позиции без спецификации пропускаются', () => {
  const order = {
    items: [
      { quantity: 1, spec: null },
      { quantity: 1, spec: { lines: [line({ article: 'A', name: 'X', qty: 2 })] } },
      { quantity: 1 },
    ],
  };
  const agg = aggregateOrderSpec(order);
  assert.equal(agg.length, 1);
  assert.equal(agg[0].qty, 2);
});

test('заказ: пустой заказ безопасен', () => {
  assert.deepEqual(aggregateOrderSpec({ items: [] }), []);
  assert.deepEqual(aggregateOrderSpec({}), []);
  assert.deepEqual(aggregateOrderSpec(null), []);
});

// ─── Компактные номера позиций ───

test('позиции: подряд идущие свёрнуты в диапазон', () => {
  assert.equal(formatPositions([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]), '1–13');
});

test('позиции: пропуски видны', () => {
  assert.equal(formatPositions([1, 2, 3, 4, 7, 8, 9]), '1–4, 7–9');
});

test('позиции: одиночные номера без диапазона', () => {
  assert.equal(formatPositions([1, 3, 5]), '1, 3, 5');
  assert.equal(formatPositions([13]), '13');
});

test('позиции: пустой список и мусор', () => {
  assert.equal(formatPositions([]), '');
  assert.equal(formatPositions(null), '');
  assert.equal(formatPositions([undefined, NaN]), '');
});

test('позиции: дубли не ломают диапазон', () => {
  assert.equal(formatPositions([1, 2, 2, 3]), '1–3');
});

test('заказ: сводка отдаёт компактную подпись позиций', () => {
  const order = {
    items: [
      { quantity: 1, spec: { lines: [line({ article: 'A', name: 'X', qty: 1 })] } },
      { quantity: 1, spec: { lines: [line({ article: 'A', name: 'X', qty: 1 })] } },
      { quantity: 1, spec: { lines: [line({ article: 'B', name: 'Y', qty: 1 })] } },
      { quantity: 1, spec: { lines: [line({ article: 'A', name: 'X', qty: 1 })] } },
    ],
  };
  const agg = aggregateOrderSpec(order);
  const a = agg.find((l) => l.article === 'A');
  assert.deepEqual(a.positions, [1, 2, 4], 'полный список для отладки');
  assert.equal(a.positionsText, '1–2, 4', 'компактно для таблицы');
});

test('заказ: сводка сходится с итогом при округлении цены изделия', () => {
  // Симптом: сводка материалов отличалась от итога заказа на 15 копеек.
  // Цена изделия округляется один раз на позицию, а строки спецификации —
  // каждая отдельно. Сводка не должна пересчитывать сумму из «количество ×
  // цена»: она обязана складывать уже округлённые суммы строк.
  const line = { kind: 'profile', article: 'A', name: 'Профиль', unit: 'м', unitPrice: 333 };
  // 1.5 × 333 = 499.5 → 500 (округление строки). × 3 изделия = 1500.
  // Наивный пересчёт 1.5×3×333 = 1498.5 → 1499: расходится на копейку.
  const items = [{ quantity: 3, spec: { lines: [{ ...line, qty: 1.5, sum: 500 }] } }];
  const summary = aggregateOrderSpec({ items });
  const total = summary.reduce((a, l) => a + l.sum, 0);
  const naive = Math.round((1.5 * 3) * 333);

  assert.equal(total, 1500, 'сумма сводки из округлённых строк');
  assert.equal(naive, 1499, 'наивный пересчёт даёт другое число');
  assert.notEqual(naive, total, 'расхождение действительно возможно');
});

test('заказ: количество в сводке всё ещё умножается на изделия', () => {
  const line = { kind: 'profile', article: 'A', name: 'Профиль', unit: 'м', unitPrice: 100000 };
  const summary = aggregateOrderSpec({
    items: [{ quantity: 4, spec: { lines: [{ ...line, qty: 2, sum: 200000 }] } }],
  });
  assert.equal(summary[0].qty, 8, 'количество 2 × 4 изделия');
  assert.equal(summary[0].sum, 800000, 'сумма 200000 × 4');
});
