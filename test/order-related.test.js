import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, tx, createOrder, addOrderItem, getOrder, setOrderSections, validateOrderSections } from '../src/store/db.js';

function makeDb() {
  const db = openDatabase(':memory:');
  tx(db, () => {
    const id = createOrder(db, { number: 'OP-000001', total: 100 });
    addOrderItem(db, id, { productId: 'p', name: 'Окно', width: 1, height: 1, quantity: 1, unitPrice: 100, total: 100 });
  });
  return { db, id: getOrder(db, 'OP-000001').id };
}

test('миграция 004: связанные заказы и состав пусты по умолчанию', () => {
  const { db, id } = makeDb();
  const o = getOrder(db, id);
  assert.deepEqual(o.related, []);
  assert.deepEqual(o.composition, []);
  db.close();
});

test('связанные заказы записываются и читаются', () => {
  const { db, id } = makeDb();
  setOrderSections(db, id, { related: [{ number: 'OP-000007', note: 'замена' }, { number: 'OP-000009' }] });
  const o = getOrder(db, id);
  assert.equal(o.related.length, 2);
  assert.equal(o.related[0].number, 'OP-000007');
  assert.equal(o.related[0].note, 'замена');
  assert.equal(o.related[1].note, null);
  db.close();
});

test('состав: позиции с количеством и заметкой', () => {
  const { db, id } = makeDb();
  setOrderSections(db, id, { composition: [{ item: 'Ручка', quantity: 2, note: 'белая' }, { item: 'Подоконник', quantity: 1.5 }] });
  const o = getOrder(db, id);
  assert.equal(o.composition.length, 2);
  assert.equal(o.composition[0].item, 'Ручка');
  assert.equal(o.composition[0].quantity, 2);
  assert.equal(o.composition[1].quantity, 1.5);
  db.close();
});

test('состав: количество должно быть > 0', () => {
  assert.throws(() => validateOrderSections({ composition: [{ item: 'X', quantity: 0 }] }), /количество/);
  assert.throws(() => validateOrderSections({ composition: [{ item: 'X', quantity: -1 }] }), /количество/);
  assert.throws(() => validateOrderSections({ composition: [{ item: 'X', quantity: NaN }] }), /количество/);
});

test('состав: без позиции отклоняется', () => {
  assert.throws(() => validateOrderSections({ composition: [{ item: '  ' }] }), /позиция/);
});

test('связанный заказ без номера отклоняется', () => {
  assert.throws(() => validateOrderSections({ related: [{ number: '' }] }), /номер/);
});

test('атомарность: ошибка в составе не меняет связанные заказы', () => {
  const { db, id } = makeDb();
  setOrderSections(db, id, { related: [{ number: 'keep' }] });
  assert.throws(() => setOrderSections(db, id, {
    related: [{ number: 'new' }],
    composition: [{ item: 'X', quantity: 0 }],
  }), (e) => e.status === 400);
  assert.equal(getOrder(db, id).related[0].number, 'keep');
  db.close();
});

test('каскад: удаление заказа очищает связанные и состав', () => {
  const { db, id } = makeDb();
  setOrderSections(db, id, { related: [{ number: 'a' }], composition: [{ item: 'b' }] });
  db.prepare('DELETE FROM orders WHERE id = ?').run(id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM order_related').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM order_composition').get().n, 0);
  db.close();
});
