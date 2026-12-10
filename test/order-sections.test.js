import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, tx, createOrder, addOrderItem, getOrder, setOrderSections, validateOrderSections } from '../src/store/db.js';
import { createUser } from '../src/auth/auth.js';
import { createServer } from '../src/app/server.js';

function freshDb() {
  return openDatabase(':memory:');
}

function makeOrder(db, number = 'OP-000001') {
  return tx(db, () => {
    const id = createOrder(db, { number, customer: 'ООО Тест', total: 1000 });
    addOrderItem(db, id, { productId: 'win-1', name: 'Окно', width: 1400, height: 1400, quantity: 1, unitPrice: 1000, total: 1000 });
    return id;
  });
}

test('миграция 003 добавляет состояние доставки по умолчанию', () => {
  const db = freshDb();
  const id = makeOrder(db);
  const o = getOrder(db, id);
  assert.equal(o.deliveryState, 'Шаблон');
  assert.equal(o.approval, false);
  assert.equal(o.difficult, false);
  assert.deepEqual(o.planning, []);
  assert.deepEqual(o.contacts, []);
  assert.deepEqual(o.extraFields, []);
  assert.deepEqual(o.links, []);
  db.close();
});

test('разделы записываются и читаются обратно', () => {
  const db = freshDb();
  const id = makeOrder(db);
  setOrderSections(db, id, {
    deliveryState: 'Согласован',
    approval: true,
    planning: [{ date: '2026-12-01', itemRef: '1', power: 2 }, { date: '2026-12-05', power: 1 }],
    contacts: [{ kind: 'телефон', value: '+7 900 000-00-00' }, { kind: 'адрес', value: 'Екатеринбург' }],
    extraFields: [{ property: 'Канал', value: 'сайт' }],
    links: ['OP-000000'],
  });
  const o = getOrder(db, id);
  assert.equal(o.deliveryState, 'Согласован');
  assert.equal(o.approval, true);
  assert.equal(o.planning.length, 2);
  assert.equal(o.planning[0].date, '2026-12-01');
  assert.equal(o.planning[0].power, 2);
  assert.equal(o.contacts[0].kind, 'телефон');
  assert.equal(o.extraFields[0].property, 'Канал');
  assert.deepEqual(o.links, ['OP-000000']);
  db.close();
});

test('повторная запись раздела заменяет прежний, не дублирует', () => {
  const db = freshDb();
  const id = makeOrder(db);
  setOrderSections(db, id, { contacts: [{ kind: 'телефон', value: '1' }, { kind: 'email', value: 'a@b.c' }] });
  setOrderSections(db, id, { contacts: [{ kind: 'телефон', value: '2' }] });
  const o = getOrder(db, id);
  assert.equal(o.contacts.length, 1);
  assert.equal(o.contacts[0].value, '2');
  db.close();
});

test('раздел, не переданный в запросе, не трогается', () => {
  const db = freshDb();
  const id = makeOrder(db);
  setOrderSections(db, id, { links: ['OP-1'] });
  setOrderSections(db, id, { deliveryState: 'Готов' });
  const o = getOrder(db, id);
  assert.deepEqual(o.links, ['OP-1'], 'связи сохранились при смене состояния');
  assert.equal(o.deliveryState, 'Готов');
  db.close();
});

test('неизвестное состояние доставки отклоняется (400)', () => {
  assert.throws(() => validateOrderSections({ deliveryState: 'Потеряно' }), (e) => e.status === 400 && /состояние/.test(e.message));
});

test('плохая дата в плане отклоняется, ничего не пишется', () => {
  const db = freshDb();
  const id = makeOrder(db);
  setOrderSections(db, id, { links: ['keep'] });
  assert.throws(() => setOrderSections(db, id, {
    links: ['new'],
    planning: [{ date: '01.12.2026', power: 1 }],
  }), (e) => e.status === 400);
  const o = getOrder(db, id);
  assert.deepEqual(o.links, ['keep'], 'атомарность: связи не должны измениться');
  db.close();
});

test('мощность плана — целое ≥ 1', () => {
  assert.throws(() => validateOrderSections({ planning: [{ date: '2026-01-01', power: 0 }] }), /мощность/);
  assert.throws(() => validateOrderSections({ planning: [{ date: '2026-01-01', power: 1.5 }] }), /мощность/);
});

test('контакт без вида или значения отклоняется', () => {
  assert.throws(() => validateOrderSections({ contacts: [{ kind: '', value: 'x' }] }), /вид/);
  assert.throws(() => validateOrderSections({ contacts: [{ kind: 'телефон', value: '   ' }] }), /пустое значение/);
});

test('доп. свойство без имени отклоняется', () => {
  assert.throws(() => validateOrderSections({ extraFields: [{ property: ' ', value: 'x' }] }), /имя/);
});

test('каскадное удаление заказа очищает все табличные части', () => {
  const db = freshDb();
  const id = makeOrder(db);
  setOrderSections(db, id, {
    planning: [{ date: '2026-12-01', power: 1 }],
    contacts: [{ kind: 'телефон', value: '1' }],
    extraFields: [{ property: 'a', value: 'b' }],
    links: ['x'],
  });
  db.prepare('DELETE FROM orders WHERE id = ?').run(id);
  for (const table of ['order_planning', 'order_contact', 'order_extra_field', 'order_link']) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, `${table} должна очиститься`);
  }
  db.close();
});

// ─── API ──────────────────────────────────────────────────────────────

async function apiHarness(fn) {
  const db = freshDb();
  createUser(db, { login: 'admin', name: 'Админ', role: 'admin', password: 'secret123' });
  createUser(db, { login: 'viewer1', name: 'Наблюдатель', role: 'viewer', password: 'secret123' });
  const id = makeOrder(db, 'OP-000001');
  const server = createServer(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async (who) => {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ login: who, password: 'secret123' }),
    });
    return (res.headers.get('set-cookie') ?? '').split(';')[0];
  };
  const put = async (cookie, body, number = 'OP-000001') => {
    const res = await fetch(`${base}/api/orders/${number}/sections`, {
      method: 'PUT', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };
  try {
    await fn({ base, login, put, id, db });
  } finally {
    await new Promise((r) => server.close(r));
    db.close();
  }
}

test('API: менеджер пишет разделы и получает заказ обратно', async () => {
  await apiHarness(async ({ login, put }) => {
    const cookie = await login('admin');
    const r = await put(cookie, { deliveryState: 'В производстве', contacts: [{ kind: 'телефон', value: '+7 999' }] });
    assert.equal(r.status, 200);
    assert.equal(r.json.order.deliveryState, 'В производстве');
    assert.equal(r.json.order.contacts[0].value, '+7 999');
  });
});

test('API: наблюдатель не может писать разделы → 403', async () => {
  await apiHarness(async ({ login, put }) => {
    const cookie = await login('viewer1');
    const r = await put(cookie, { links: ['X'] });
    assert.equal(r.status, 403);
  });
});

test('API: без входа → 401', async () => {
  await apiHarness(async ({ put }) => {
    const r = await put('', { links: ['X'] });
    assert.equal(r.status, 401);
  });
});

test('API: неизвестный заказ → 404', async () => {
  await apiHarness(async ({ login, put }) => {
    const cookie = await login('admin');
    const r = await put(cookie, { links: ['X'] }, 'OP-999999');
    assert.equal(r.status, 404);
  });
});

test('API: ошибка валидации → 400 и заказ не меняется', async () => {
  await apiHarness(async ({ login, put, db, id }) => {
    const cookie = await login('admin');
    const r = await put(cookie, { deliveryState: 'Нет такого' });
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'bad_section');
    assert.equal(getOrder(db, id).deliveryState, 'Шаблон');
  });
});
