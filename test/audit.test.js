import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDatabase, tx, upsertProfileSystem, upsertCatalogItem, writeAudit, listAudit } from '../src/store/db.js';
import { createUser } from '../src/auth/auth.js';
import { createServer } from '../src/app/server.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEMO = JSON.parse(readFileSync(join(__dirname, '..', 'data', 'demo-catalog.json'), 'utf8'));

const PRODUCT = {
  id: 'win-1', name: 'Одностворчатое', system: 'pvx-70', width: 1400, height: 1400,
  panels: [{ id: 'p1', row: 1, col: 1, kind: 'sash', hinge: 'left', opening: 'casement' }],
  glazing: { p1: 'energy' },
};

async function harness(fn) {
  const db = openDatabase(':memory:');
  tx(db, () => {
    for (const ps of Object.values(DEMO.profileSystems)) upsertProfileSystem(db, ps);
    for (const p of Object.values(DEMO.profiles)) upsertCatalogItem(db, 'profile', p);
    for (const h of Object.values(DEMO.hardware)) upsertCatalogItem(db, 'hardware', h);
    for (const g of Object.values(DEMO.glazing)) upsertCatalogItem(db, 'glazing', g);
  });
  createUser(db, { login: 'admin', name: 'Админ', role: 'admin', password: 'secret123' });
  createUser(db, { login: 'manager1', name: 'Менеджер', role: 'manager', password: 'secret123' });
  createUser(db, { login: 'viewer1', name: 'Наблюдатель', role: 'viewer', password: 'secret123' });
  const server = createServer(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const session = async (login, password = 'secret123') => {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ login, password }),
    });
    return { status: res.status, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] };
  };
  const call = async (cookie, method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json };
  };
  try {
    await fn({ db, base, session, call });
  } finally {
    await new Promise((r) => server.close(r));
    db.close();
  }
}

test('журнал: запись и чтение, новые сверху', () => {
  const db = openDatabase(':memory:');
  writeAudit(db, { actor: 'a', action: 'x.first', entity: 'order', entityId: 'OP-1' });
  writeAudit(db, { actor: 'b', action: 'x.second', entity: 'order', entityId: 'OP-2', details: { total: 100 } });
  const events = listAudit(db);
  assert.equal(events.length, 2);
  assert.equal(events[0].action, 'x.second');
  assert.deepEqual(events[0].details, { total: 100 });
  assert.equal(events[1].details, null);
  db.close();
});

test('журнал: фильтр по сущности и идентификатору, предел строк', () => {
  const db = openDatabase(':memory:');
  for (let i = 0; i < 5; i += 1) writeAudit(db, { actor: 'a', action: 'x', entity: 'order', entityId: `OP-${i % 2}` });
  writeAudit(db, { actor: 'a', action: 'y', entity: 'user', entityId: 'u' });
  assert.equal(listAudit(db, { entity: 'order' }).length, 5);
  assert.equal(listAudit(db, { entity: 'order', entityId: 'OP-0' }).length, 3);
  assert.equal(listAudit(db, { limit: 2 }).length, 2);
  assert.equal(listAudit(db, { limit: 9999 }).length, 6, 'предел 500 не мешает меньшему объёму');
  db.close();
});

test('журнал: сбой записи не ломает операцию', () => {
  const db = openDatabase(':memory:');
  db.exec('DROP TABLE audit_log');
  assert.doesNotThrow(() => writeAudit(db, { actor: 'a', action: 'x' }));
  db.close();
});

test('API: вход успешный и неудачный попадают в журнал', async () => {
  await harness(async ({ db, session }) => {
    await session('admin', 'wrong-pass');
    await session('admin');
    const events = listAudit(db, { entity: 'auth' });
    assert.ok(events.some((e) => e.action === 'auth.failed' && e.actor === 'admin'));
    assert.ok(events.some((e) => e.action === 'auth.login' && e.actor === 'admin'));
  });
});

test('API: создание заказа, изменение разделов и создание пользователя — в журнале', async () => {
  await harness(async ({ db, session, call }) => {
    const admin = (await session('admin')).cookie;
    const created = await call(admin, 'POST', '/api/orders', { items: [{ product: PRODUCT, quantity: 1 }] });
    assert.equal(created.status, 201);
    await call(admin, 'PUT', '/api/orders/OP-000001/sections', { deliveryState: 'Согласован', links: ['OP-000000'] });
    await call(admin, 'POST', '/api/users', { login: 'newbie', name: 'Новичок', role: 'viewer', password: 'secret123' });

    const order = listAudit(db, { entity: 'order', entityId: 'OP-000001' });
    const actions = order.map((e) => e.action);
    assert.ok(actions.includes('order.create'));
    assert.ok(actions.includes('order.sections'));
    const sections = order.find((e) => e.action === 'order.sections');
    assert.deepEqual(sections.details.sections.sort(), ['deliveryState', 'links']);
    assert.equal(sections.actor, 'admin', 'автор указан');

    const users = listAudit(db, { entity: 'user' });
    assert.equal(users[0].action, 'user.create');
    assert.equal(users[0].entityId, 'newbie');
    assert.deepEqual(users[0].details, { role: 'viewer' });
  });
});

test('API: импорт каталога попадает в журнал', async () => {
  await harness(async ({ db, session, call }) => {
    const admin = (await session('admin')).cookie;
    const csv = 'Код;Наименование;Цена за м\nnew1;Новый профиль;100';
    const r = await call(admin, 'POST', '/api/catalog/import-csv', { kind: 'profile', csv });
    assert.equal(r.status, 200);
    const ev = listAudit(db, { entity: 'catalog' });
    assert.equal(ev[0].action, 'catalog.import');
    assert.equal(ev[0].entityId, 'profile');
    assert.equal(ev[0].details.items, 1);
  });
});

test('API: журнал доступен только администратору', async () => {
  await harness(async ({ session, call }) => {
    const admin = (await session('admin')).cookie;
    const viewer = (await session('viewer1')).cookie;
    const ok = await call(admin, 'GET', '/api/audit');
    assert.equal(ok.status, 200);
    assert.ok(Array.isArray(ok.json.events));
    assert.equal((await call(viewer, 'GET', '/api/audit')).status, 403);
    assert.equal((await call(null, 'GET', '/api/audit')).status, 401);
  });
});

test('API: фильтр журнала по заказу через query-параметры', async () => {
  await harness(async ({ session, call }) => {
    const admin = (await session('admin')).cookie;
    await call(admin, 'POST', '/api/orders', { items: [{ product: PRODUCT, quantity: 1 }] });
    const r = await call(admin, 'GET', '/api/audit?entity=order&entityId=OP-000001');
    assert.equal(r.status, 200);
    assert.ok(r.json.events.length >= 1);
    assert.ok(r.json.events.every((e) => e.entity === 'order' && e.entityId === 'OP-000001'));
  });
});
