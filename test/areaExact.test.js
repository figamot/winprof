/**
 * Площадь окна и общая площадь заказа — округление до трёх знаков.
 *
 * Раньше площадь печаталась с двумя знаками (`toFixed(2)`), и окно
 * 1520×1480 показывало 2.25 вместо 2.2496. Совсем без округления тоже плохо:
 * в заказе появлялись длинные дроби вроде 1.776889.
 *
 * Теперь площадь позиции округляется до трёх знаков, а общая площадь заказа
 * складывается из этих же округлённых значений — чтобы итог в точности
 * совпадал с суммой столбца.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  openDatabase, tx, upsertProfileSystem, upsertCatalogItem,
} from '../src/store/db.js';
import { createServer } from '../src/app/server.js';
import { createUser } from '../src/auth/auth.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP = readFileSync(join(__dirname, '..', 'public', 'app.js'), 'utf8');
const SPEC = readFileSync(join(__dirname, '..', 'src', 'core', 'specification.js'), 'utf8');
const DEMO = JSON.parse(readFileSync(join(__dirname, '..', 'data', 'demo-catalog.json'), 'utf8'));
const ADMIN = { login: 'admin', password: 'secret123' };

// ─── Копии функций из app.js (нужен DOM, поэтому проверяем арифметику) ───

/** Площадь позиции в мм² — точное целое. */
function itemAreaMm2(item) {
  return (Number(item.width) || 0) * (Number(item.height) || 0);
}

/** Округление площади до трёх знаков. */
function roundAreaM2(v) {
  return Math.round((Number(v) || 0) * 1000) / 1000;
}

/** Площадь позиции в м², округлённая до трёх знаков. */
function itemAreaM2(item) {
  return roundAreaM2(itemAreaMm2(item) / 1e6);
}

/** Площадь в м² строкой: три знака, хвостовые нули убраны. */
function areaText(v) {
  const s = roundAreaM2(v).toFixed(3).replace(/\.?0+$/, '');
  return s === '' || s === '-' ? '0' : s;
}

// ─── Округление ───

test('площадь: три знака после запятой', () => {
  assert.equal(areaText(itemAreaM2({ width: 1520, height: 1480 })), '2.25', '2.2496 → 2.25');
  assert.equal(areaText(itemAreaM2({ width: 1400, height: 1400 })), '1.96', 'точное значение');
  assert.equal(areaText(itemAreaM2({ width: 1333, height: 1333 })), '1.777', '1.776889 → 1.777');
  assert.equal(areaText(itemAreaM2({ width: 1001, height: 1001 })), '1.002', '1.002001 → 1.002');
  assert.equal(areaText(itemAreaM2({ width: 2210, height: 2170 })), '4.796', '4.7957 → 4.796');
});

test('площадь: больше трёх знаков не печатается', () => {
  // Длинные дроби вроде 1.776889 в заказе не нужны
  assert.notEqual(areaText(itemAreaM2({ width: 1333, height: 1333 })), '1.776889');
  assert.notEqual(areaText(itemAreaM2({ width: 1001, height: 1001 })), '1.002001');
});

test('площадь: хвостовые нули убираются', () => {
  assert.equal(areaText(1.5), '1.5');
  assert.equal(areaText(2), '2');
  assert.equal(areaText(1.96), '1.96');
});

test('площадь: ноль и пустое значение', () => {
  assert.equal(areaText(0), '0');
  assert.equal(areaText(null), '0');
  assert.equal(areaText(undefined), '0');
});

test('округление: половина округляется вверх', () => {
  assert.equal(roundAreaM2(1.0005), 1.001);
  assert.equal(roundAreaM2(1.0004), 1);
  assert.equal(roundAreaM2(2.2496), 2.25);
});

// ─── Общая площадь заказа ───

test('общая площадь: складывается из округлённых площадей позиций', () => {
  const items = [
    { width: 1520, height: 1480, quantity: 3 },
    { width: 1400, height: 1400, quantity: 1 },
  ];
  const total = roundAreaM2(items.reduce((s, it) => s + itemAreaM2(it) * it.quantity, 0));
  // 2.25 × 3 + 1.96 = 8.71
  assert.equal(areaText(total), '8.71');
});

test('общая площадь: итог равен сумме того, что видно в столбце', () => {
  const items = [
    { width: 2210, height: 2170, quantity: 5 },
    { width: 1830, height: 2170, quantity: 1 },
    { width: 1333, height: 1333, quantity: 7 },
  ];
  const total = roundAreaM2(items.reduce((s, it) => s + itemAreaM2(it) * it.quantity, 0));
  // Складываем ровно те значения, которые показывает столбец
  const sumOfShown = items.reduce(
    (s, it) => s + Number(areaText(itemAreaM2(it))) * it.quantity, 0);
  assert.equal(Number(areaText(total)), Number(sumOfShown.toFixed(3)));
});

test('общая площадь: количество умножает площадь', () => {
  const one = roundAreaM2(itemAreaM2({ width: 1400, height: 1400 }));
  assert.equal(one, 1.96);
  assert.equal(roundAreaM2(one * 3), 5.88, 'три окна по 1.96 м²');
});

// ─── Сервер ───

test('сервер: productAreaM2 округляется до трёх знаков', () => {
  assert.match(SPEC, /productAreaM2:\s*round3\(/, 'round3 применён');
  assert.doesNotMatch(SPEC, /productAreaM2:\s*round2\(/, 'round2 (сотые) убран');
});

// ─── Интерфейс ───

test('интерфейс: площадь позиции округляется до трёх знаков', () => {
  const body = APP.slice(APP.indexOf('function renderOrderDetail('));
  assert.match(body, /areaText\(itemAreaM2\(it\)\)/, 'столбец «Площадь»');
  assert.doesNotMatch(body, /itemArea\(it\)\.toFixed\(2\)/, 'toFixed(2) убран');
});

test('интерфейс: общая площадь округляется до трёх знаков', () => {
  const body = APP.slice(APP.indexOf('function renderOrderDetail('));
  assert.match(body, /areaText\(totalArea\)/, 'сводка «Общая площадь»');
  assert.doesNotMatch(body, /totalArea\.toFixed\(2\)/, 'toFixed(2) убран');
});

test('интерфейс: общая площадь складывается из округлённых позиций', () => {
  const body = APP.slice(APP.indexOf('function renderOrderDetail('));
  const decl = body.slice(body.indexOf('const totalArea'), body.indexOf('const totalPieces'));
  assert.match(decl, /itemAreaM2\(it\) \* \(Number\(it\.quantity\) \|\| 0\)/, 'площадь × количество');
  assert.match(decl, /roundAreaM2/, 'итог округлён');
});

// ─── Сквозная проверка через сервер ───

function seed(db) {
  tx(db, () => {
    for (const ps of Object.values(DEMO.profileSystems)) upsertProfileSystem(db, ps);
    for (const p of Object.values(DEMO.profiles)) upsertCatalogItem(db, 'profile', p);
    for (const h of Object.values(DEMO.hardware)) upsertCatalogItem(db, 'hardware', h);
    for (const g of Object.values(DEMO.glazing)) upsertCatalogItem(db, 'glazing', g);
  });
  createUser(db, { login: ADMIN.login, name: 'Администратор', role: 'admin', password: ADMIN.password });
}

function makeProduct({ width = 1520, height = 1480 } = {}) {
  const f = (x1, y1, x2, y2) => ({ cnstr: 1, elm_type: 'Рама', x1, y1, x2, y2 });
  return {
    id: 'win-1', name: 'Окно', system: 'pvx-70', width, height,
    schema: {
      width, height,
      constructions: [{ cnstr: 1, parent: 0, kind: 0, x: 0, y: 0, w: width, h: height, furn: 0, direction: '', is_rectangular: true }],
      coordinates: [f(0, 0, width, 0), f(width, 0, width, height), f(width, height, 0, height), f(0, height, 0, 0)],
      allElements: [], defaultMaterials: {},
    },
  };
}

async function withServer(fn) {
  const db = openDatabase(':memory:');
  seed(db);
  const server = createServer(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const res0 = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ADMIN),
  });
  const cookie = (res0.headers.get('set-cookie') ?? '').split(';')[0];
  const call = async (method, path, body) => {
    const headers = {};
    if (body) headers['content-type'] = 'application/json';
    if (cookie) headers.cookie = cookie;
    const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json };
  };
  try { await fn(call); } finally { server.close(); db.close(); }
}

test('сервер: площадь позиции 1520×1480 приходит как 2.25', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ width: 1520, height: 1480 }), quantity: 1 }],
    });
    assert.ok(created.status === 200 || created.status === 201, 'заказ создан');
    const it = created.json.order.items[0];
    assert.equal(it.spec.totals.productAreaM2, 2.25, '2.2496 округлено до 2.25');
  });
});

test('сервер: площадь сходится с габаритом позиции', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [
        { product: makeProduct({ width: 1333, height: 1333 }), quantity: 1 },
        { product: makeProduct({ width: 1400, height: 1400 }), quantity: 1 },
      ],
    });
    for (const it of created.json.order.items) {
      const expected = Math.round((it.width * it.height) / 1e6 * 1000) / 1000;
      assert.equal(it.spec.totals.productAreaM2, expected,
        `${it.width}×${it.height}: площадь = габарит, округлённый до трёх знаков`);
    }
  });
});
