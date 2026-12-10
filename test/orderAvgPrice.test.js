import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Средняя стоимость квадратного метра в сводке заказа.
 *
 * Функция живёт внутри renderOrderDetail (нужен DOM), поэтому проверяем её
 * арифметику отдельно — тем же выражением, что и в app.js. Тест ловит
 * случайную замену формулы: считаем от ИТОГА заказа (в нём уже скидка и
 * наценка), а не от суммы цен позиций.
 */

/** Площадь одной позиции по габариту, м². */
function itemArea(item) {
  return (Number(item.width) || 0) * (Number(item.height) || 0) / 1e6;
}

/** Средняя цена м²: итог заказа / суммарная площадь всех изделий. */
function avgPerM2(items, total) {
  const area = items.reduce((s, it) => s + itemArea(it) * (Number(it.quantity) || 0), 0);
  return area > 0 ? (Number(total) || 0) / area : 0;
}

test('средняя цена м²: одно изделие 1000×1000 за 5000 ₽ = 5000 ₽/м²', () => {
  const items = [{ width: 1000, height: 1000, quantity: 1 }];
  assert.equal(avgPerM2(items, 5000), 5000);
});

test('средняя цена м²: площадь считается по количеству', () => {
  // Одно окно 1000×1000 за 5000 ₽, но их три → площадь 3 м²
  const items = [{ width: 1000, height: 1000, quantity: 3 }];
  assert.equal(avgPerM2(items, 15000), 5000);
});

test('средняя цена м²: разные изделия усредняются по площади', () => {
  // 2 м² за 10000 и 1 м² за 10000 → всего 3 м² за 20000 → 6666.67 ₽/м²
  const items = [
    { width: 1000, height: 2000, quantity: 1 },
    { width: 1000, height: 1000, quantity: 1 },
  ];
  assert.ok(Math.abs(avgPerM2(items, 20000) - 20000 / 3) < 1e-9);
});

test('средняя цена м²: заказ из PDF (57 изделий) даёт разумную величину', () => {
  // Реальные габариты из заказа OP-000066
  const items = [
    { width: 1640, height: 2655, quantity: 11 },
    { width: 1830, height: 2170, quantity: 1 },
    { width: 1640, height: 2170, quantity: 1 },
    { width: 1640, height: 2655, quantity: 7 },
    { width: 1260, height: 2655, quantity: 2 },
    { width: 1260, height: 2655, quantity: 1 },
    { width: 2210, height: 2170, quantity: 5 },
    { width: 2210, height: 2170, quantity: 2 },
    { width: 2210, height: 2170, quantity: 2 },
    { width: 2210, height: 2170, quantity: 2 },
    { width: 2210, height: 2655, quantity: 6 },
    { width: 2210, height: 2655, quantity: 16 },
    { width: 1830, height: 2170, quantity: 1 },
  ];
  // o.total хранится в копейках — money() переводит в рубли при выводе
  const totalCents = 168639116;
  const v = avgPerM2(items, totalCents);

  const area = items.reduce((s, it) => s + it.width * it.height * it.quantity / 1e6, 0);
  assert.ok(Math.abs(area - 281.751) < 0.01, `площадь 281.751, получили ${area}`);

  // 1 686 391,16 ₽ на 281.75 м² ≈ 5985 ₽/м² → 598 538 копеек/м²
  assert.ok(v > 550000 && v < 650000, `ожидали ~598 500 копеек/м², получили ${v}`);
  assert.ok(Math.abs(v - totalCents / area) < 1, 'совпадает с ручным расчётом');

  // В рублях это те самые ~5985 ₽/м²
  assert.ok(v / 100 > 5500 && v / 100 < 6500, 'в рублях ~5985 ₽/м²');
});

test('средняя цена м²: пустой заказ не делит на ноль', () => {
  assert.equal(avgPerM2([], 0), 0);
  assert.equal(avgPerM2([{ width: 0, height: 0, quantity: 1 }], 1000), 0);
});

test('средняя цена м²: нулевой итог даёт ноль, а не NaN', () => {
  const items = [{ width: 1000, height: 1000, quantity: 1 }];
  assert.equal(avgPerM2(items, 0), 0);
});

test('средняя цена м²: в app.js сводка содержит этот показатель', () => {
  const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(src, /Средняя цена м²/, 'подпись есть в сводке');
  assert.match(src, /avgPerM2/, 'величина вычисляется');
  // Считаем от итога заказа, а не от суммы позиций: в итоге уже скидка и наценка
  assert.match(src, /const avgPerM2 = totalArea > 0 \? \(Number\(o\.total\) \|\| 0\) \/ totalArea : 0;/);
});
