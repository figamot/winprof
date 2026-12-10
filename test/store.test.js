import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDatabase, tx, upsertProfileSystem, upsertCatalogItem, listCatalog, getCatalogMap,
  getProfileSystem, createOrder, addOrderItem, getOrder, listOrders, nextOrderNumber } from '../src/store/db.js';
import { computeGeometry } from '../src/core/geometry.js';
import { buildSpecification } from '../src/core/specification.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEMO = JSON.parse(readFileSync(join(__dirname, '..', 'seed', 'demo-catalog.json'), 'utf8'));

function freshDb() {
  const db = openDatabase(':memory:');
  tx(db, () => {
    for (const ps of Object.values(DEMO.profileSystems)) upsertProfileSystem(db, ps);
    for (const p of Object.values(DEMO.profiles)) upsertCatalogItem(db, 'profile', p);
    for (const h of Object.values(DEMO.hardware)) upsertCatalogItem(db, 'hardware', h);
    for (const g of Object.values(DEMO.glazing)) upsertCatalogItem(db, 'glazing', g);
  });
  return db;
}

import { readdirSync } from 'node:fs';

const MIGRATION_COUNT = readdirSync(join(__dirname, '..', 'src', 'store', 'migrations'))
  .filter((f) => f.endsWith('.sql')).length;

test('миграции применяются и версия фиксируется', () => {
  const db = openDatabase(':memory:');
  const v = db.prepare('SELECT MAX(version) AS v FROM schema_version').get();
  assert.equal(v.v, MIGRATION_COUNT);
  db.close();
});

test('миграции идемпотентны при повторном открытии', () => {
  const db = openDatabase(':memory:');
  db.close();
  const db2 = openDatabase(':memory:');
  assert.equal(db2.prepare('SELECT COUNT(*) AS n FROM schema_version').get().n, MIGRATION_COUNT);
  db2.close();
});

test('справочники: сохранение и чтение', () => {
  const db = freshDb();
  assert.equal(listCatalog(db, 'profile').length, 4);
  assert.equal(listCatalog(db, 'hardware').length, 3);
  assert.equal(listCatalog(db, 'glazing').length, 4);
  const ps = getProfileSystem(db, 'pvx-70');
  assert.equal(ps.frameWidth, 70);
  assert.equal(ps.gap, 2);
  db.close();
});

test('catalog map пригоден для расчёта', () => {
  const db = freshDb();
  const map = getCatalogMap(db);
  const geom = computeGeometry({
    width: 1400, height: 1400, system: getProfileSystem(db, 'pvx-70'),
    panels: [{ id: 'p1', row: 1, col: 1, kind: 'sash' }],
  });
  const spec = buildSpecification(geom, map, { glazingByPanel: { p1: 'energy' } });
  assert.ok(spec.total > 0);
  assert.equal(spec.lines.reduce((s, l) => s + l.sum, 0), spec.subtotal);
  db.close();
});

test('upsert не дублирует записи', () => {
  const db = freshDb();
  const before = listCatalog(db, 'profile').length;
  upsertCatalogItem(db, 'profile', DEMO.profiles.frame);
  assert.equal(listCatalog(db, 'profile').length, before);
  db.close();
});

test('нумерация заказов возрастает', () => {
  const db = freshDb();
  assert.equal(nextOrderNumber(db), 'OP-000001');
  const id = createOrder(db, { number: 'OP-000001', total: 100 });
  assert.ok(id > 0);
  assert.equal(nextOrderNumber(db), 'OP-000002');
  db.close();
});

test('заказ создаётся с позициями и читается обратно', () => {
  const db = freshDb();
  const id = tx(db, () => {
    const oid = createOrder(db, { number: 'OP-000001', customer: 'ООО Тест', total: 50000 });
    addOrderItem(db, oid, { productId: 'win-1', name: 'Окно', width: 1400, height: 1400, quantity: 2, unitPrice: 25000, total: 50000, spec: { lines: [] } });
    return oid;
  });
  const order = getOrder(db, 'OP-000001');
  assert.equal(order.customer, 'ООО Тест');
  assert.equal(order.items.length, 1);
  assert.equal(order.items[0].total, 50000);
  assert.equal(order.total, 50000);
  assert.equal(getOrder(db, id).number, 'OP-000001');
  assert.equal(listOrders(db).length, 1);
  db.close();
});

test('заказ не найден — null, а не исключение', () => {
  const db = freshDb();
  assert.equal(getOrder(db, 'OP-999999'), null);
  assert.equal(getOrder(db, 999999), null);
  db.close();
});

test('транзакция откатывается при ошибке', () => {
  const db = freshDb();
  assert.throws(() => tx(db, () => {
    createOrder(db, { number: 'OP-000001', total: 1 });
    throw new Error('boom');
  }), /boom/);
  assert.equal(listOrders(db).length, 0);
  db.close();
});

test('внешний ключ удаляет позиции вместе с заказом', () => {
  const db = freshDb();
  const oid = createOrder(db, { number: 'OP-000001', total: 100 });
  addOrderItem(db, oid, { productId: 'x', name: 'Поз', width: 1, height: 1, quantity: 1, unitPrice: 100, total: 100 });
  db.prepare('DELETE FROM orders WHERE id = ?').run(oid);
  const left = db.prepare('SELECT COUNT(*) AS n FROM order_item').get();
  assert.equal(left.n, 0);
  db.close();
});
