import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  openDatabase, createOrder, addOrderItem, getOrder, listOrders,
  archiveOrder, restoreOrder, nextOrderNumber,
} from '../src/store/db.js';

function withDb(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'okna-arch-'));
  const db = openDatabase(join(dir, 'test.db'));
  try {
    return fn(db);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const schema = {
  width: 1400, height: 1400,
  constructions: [{ cnstr: 1, parent: 0, kind: 0, x: 0, y: 1400, w: 1400, h: 1400 }],
  coordinates: [], attachments: [], hidden: [],
};

/** Создать заказ с одной позицией; вернуть {id, number}. */
function makeOrder(db, customer = 'Тест') {
  const number = nextOrderNumber(db);
  const id = createOrder(db, { number, customer, status: 'draft' });
  addOrderItem(db, id, {
    productId: null,
    name: 'Окно',
    width: 1400,
    height: 1400,
    quantity: 1,
    unitPrice: 1000000,
    total: 1000000,
    spec: { schema },
  });
  return { id, number };
}

test('архив: новый заказ не архивный', () => withDb((db) => {
  const o = makeOrder(db);
  const got = getOrder(db, o.id);
  assert.equal(got.archivedAt, null);
  assert.equal(got.archivedBy, null);
  assert.equal(got.archiveReason, null);
}));

test('архив: listOrders по умолчанию не показывает архивные', () => withDb((db) => {
  const o = makeOrder(db, 'Первый');
  makeOrder(db, 'Второй');
  assert.equal(listOrders(db).length, 2);

  archiveOrder(db, o.id, { actor: 'admin', reason: 'тест' });
  const active = listOrders(db);
  assert.equal(active.length, 1);
  assert.equal(active[0].customer, 'Второй');
}));

test('архив: listOrders({archived:true}) отдаёт только архивные', () => withDb((db) => {
  const o = makeOrder(db, 'Архивный');
  makeOrder(db, 'Рабочий');
  archiveOrder(db, o.id, { actor: 'admin' });

  const arch = listOrders(db, { archived: true });
  assert.equal(arch.length, 1);
  assert.equal(arch[0].customer, 'Архивный');
  assert.ok(arch[0].archivedAt, 'дата архивации заполнена');
  assert.equal(arch[0].archivedBy, 'admin');
}));

test('архив: заказ и его позиции не удаляются', () => withDb((db) => {
  const o = makeOrder(db);
  archiveOrder(db, o.id, { actor: 'admin' });

  const got = getOrder(db, o.number);
  assert.ok(got, 'заказ остался в базе');
  assert.equal(got.items.length, 1, 'позиции сохранились');
  assert.equal(got.items[0].spec.schema.width, 1400, 'схема окна сохранилась');
  assert.ok(got.archivedAt);
}));

test('архив: повторная архивация возвращает false', () => withDb((db) => {
  const o = makeOrder(db);
  assert.equal(archiveOrder(db, o.id, { actor: 'admin' }), true);
  assert.equal(archiveOrder(db, o.id, { actor: 'admin' }), false);
}));

test('архив: восстановление возвращает заказ в рабочий список', () => withDb((db) => {
  const o = makeOrder(db, 'Вернуть');
  archiveOrder(db, o.id, { actor: 'admin', reason: 'случайно' });
  assert.equal(listOrders(db).length, 0);

  assert.equal(restoreOrder(db, o.id), true);
  const active = listOrders(db);
  assert.equal(active.length, 1);
  assert.equal(active[0].customer, 'Вернуть');

  const got = getOrder(db, o.id);
  assert.equal(got.archivedAt, null, 'метка архива снята');
  assert.equal(got.archiveReason, null, 'причина очищена');
}));

test('архив: восстановление неархивного заказа возвращает false', () => withDb((db) => {
  const o = makeOrder(db);
  assert.equal(restoreOrder(db, o.id), false);
}));

test('архив: архивация несуществующего заказа возвращает false', () => withDb((db) => {
  assert.equal(archiveOrder(db, 99999, { actor: 'admin' }), false);
}));

test('архив: getOrder отдаёт поля архива', () => withDb((db) => {
  const o = makeOrder(db);
  archiveOrder(db, o.id, { actor: 'manager', reason: 'клиент отказался' });
  const got = getOrder(db, o.number);
  assert.ok(got.archivedAt);
  assert.equal(got.archivedBy, 'manager');
  assert.equal(got.archiveReason, 'клиент отказался');
}));

test('архив: архив не влияет на нумерацию новых заказов', () => withDb((db) => {
  const first = makeOrder(db);
  archiveOrder(db, first.id, { actor: 'admin' });
  const second = makeOrder(db);
  assert.notEqual(second.number, first.number);
  assert.ok(second.number > first.number, 'номер продолжает расти');
}));
