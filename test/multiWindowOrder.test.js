/**
 * Заказ на несколько разных окон и переоткрытие окна в конструкторе.
 *
 * Заказ — это контейнер: одно изделие = одна позиция order_item. Позиций
 * может быть сколько угодно, и каждая хранит свою схему в payload, иначе
 * сохранённое окно нельзя было бы открыть в конструкторе для правки.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  openDatabase, tx, upsertProfileSystem, upsertCatalogItem,
  getOrderItem, updateOrderItem, deleteOrderItem, recalcOrderTotal, getOrder,
} from '../src/store/db.js';
import { createServer } from '../src/app/server.js';
import { createUser } from '../src/auth/auth.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEMO = JSON.parse(readFileSync(join(__dirname, '..', 'data', 'demo-catalog.json'), 'utf8'));

const ADMIN = { login: 'admin', password: 'secret123' };

function seed(db) {
  tx(db, () => {
    for (const ps of Object.values(DEMO.profileSystems)) upsertProfileSystem(db, ps);
    for (const p of Object.values(DEMO.profiles)) upsertCatalogItem(db, 'profile', p);
    for (const h of Object.values(DEMO.hardware)) upsertCatalogItem(db, 'hardware', h);
    for (const g of Object.values(DEMO.glazing)) upsertCatalogItem(db, 'glazing', g);
  });
  createUser(db, { login: ADMIN.login, name: 'Администратор', role: 'admin', password: ADMIN.password });
}

async function withServer(fn) {
  const db = openDatabase(':memory:');
  seed(db);
  const server = createServer(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = null;
  const res0 = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(ADMIN),
  });
  cookie = (res0.headers.get('set-cookie') ?? '').split(';')[0];

  const call = async (method, path, body) => {
    const headers = {};
    if (body) headers['content-type'] = 'application/json';
    if (cookie) headers.cookie = cookie;
    const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json };
  };
  call.db = db;
  try { await fn(call); } finally { server.close(); db.close(); }
}

/** Изделие со схемой — как их присылает конструктор. */
function makeProduct({ id = 'win-1', name = 'Окно', width = 1400, height = 1400, imposts = 0, sash = false } = {}) {
  const constructions = [{ cnstr: 1, parent: 0, kind: 0, x: 0, y: 0, w: width, h: height, furn: 0, direction: '', is_rectangular: true }];
  const coordinates = [];
  // Рама: четыре профиля по периметру
  const f = (x1, y1, x2, y2) => ({ cnstr: 1, elm_type: 'Рама', x1, y1, x2, y2 });
  coordinates.push(f(0, 0, width, 0), f(width, 0, width, height), f(width, height, 0, height), f(0, height, 0, 0));
  if (imposts > 0) {
    for (let i = 1; i <= imposts; i += 1) {
      const x = Math.round((width * i) / (imposts + 1));
      coordinates.push({ cnstr: 1, elm_type: 'Импост', dir: 'v', x1: x, y1: 0, x2: x, y2: height });
    }
  }
  if (sash) {
    coordinates.push({ cnstr: 1, elm_type: 'Створка', x1: 66, y1: 66, x2: Math.round(width / 2), y2: height - 66 });
  }
  return {
    id, name, system: 'pvx-70', width, height,
    schema: {
      width, height,
      constructions,
      coordinates,
      allElements: [],
      defaultMaterials: {},
    },
  };
}

// ─── Многооконный заказ через API ───

test('заказ: несколько разных окон в одном заказе', async () => {
  await withServer(async (call) => {
    const small = makeProduct({ id: 'w-small', name: 'Малое', width: 800, height: 1000 });
    const large = makeProduct({ id: 'w-large', name: 'Большое', width: 1600, height: 1800, imposts: 1 });
    const balcony = makeProduct({ id: 'w-balcony', name: 'Балконное', width: 2000, height: 1500, sash: true });

    const r = await call('POST', '/api/orders', {
      customer: 'ООО Ромашка',
      items: [
        { product: small, quantity: 1 },
        { product: large, quantity: 1 },
        { product: balcony, quantity: 1 },
      ],
    });
    assert.equal(r.status, 201);
    const o = r.json.order;
    assert.equal(o.items.length, 3, 'три окна в одном заказе');
    assert.deepEqual(o.items.map((i) => i.width), [800, 1600, 2000], 'у каждого свой габарит');
    assert.deepEqual(o.items.map((i) => i.height), [1000, 1800, 1500]);
    // Сумма заказа — сумма позиций, а не цена одного окна
    const sum = o.items.reduce((s, i) => s + i.total, 0);
    assert.equal(o.total, sum, 'итог = сумма всех окон');
  });
});

test('заказ: каждое окно хранит свою схему', async () => {
  await withServer(async (call) => {
    const a = makeProduct({ id: 'a', width: 900, height: 1200 });
    const b = makeProduct({ id: 'b', width: 1500, height: 1400, imposts: 2 });
    const r = await call('POST', '/api/orders', { items: [{ product: a }, { product: b }] });
    const items = r.json.order.items;

    for (const it of items) {
      assert.ok(it.spec?.schema, 'схема сохранена в позиции');
      assert.ok(Array.isArray(it.spec.schema.constructions), 'в схеме есть контуры');
      assert.ok(it.spec.schema.constructions.length > 0);
      assert.equal(typeof it.spec.schema.width, 'number');
      assert.equal(typeof it.spec.schema.height, 'number');
    }
    // Схемы разные: это разные окна, а не копия одного
    assert.equal(items[0].spec.schema.width, 900);
    assert.equal(items[1].spec.schema.width, 1500);
    assert.notDeepEqual(items[0].spec.schema.coordinates, items[1].spec.schema.coordinates);
  });
});

test('заказ: схема переживает сохранение и чтение', async () => {
  await withServer(async (call) => {
    const p = makeProduct({ id: 'x', width: 1234, height: 1567, imposts: 1 });
    const created = await call('POST', '/api/orders', { items: [{ product: p }] });
    const num = created.json.order.number;

    const got = await call('GET', `/api/orders/${num}`);
    const it = got.json.order.items[0];
    assert.equal(it.spec.schema.width, 1234, 'ширина схемы на месте');
    assert.equal(it.spec.schema.height, 1567, 'высота схемы на месте');
    assert.equal(it.spec.schema.coordinates.length, p.schema.coordinates.length,
      'все элементы схемы на месте');
  });
});

test('заказ: список показывает число окон', async () => {
  await withServer(async (call) => {
    await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'a' }) }, { product: makeProduct({ id: 'b' }) }],
    });
    await call('POST', '/api/orders', { items: [{ product: makeProduct({ id: 'c' }) }] });

    const list = await call('GET', '/api/orders');
    const byNumber = Object.fromEntries(list.json.orders.map((o) => [o.number, o.itemCount]));
    assert.equal(byNumber['OP-000001'], 2, 'в первом заказе два окна');
    assert.equal(byNumber['OP-000002'], 1, 'во втором одно');
  });
});

// ─── Добавление окна в существующий заказ ───

test('заказ: окно добавляется в существующий заказ', async () => {
  await withServer(async (call) => {
    const first = makeProduct({ id: 'a', width: 900, height: 1000 });
    const created = await call('POST', '/api/orders', { items: [{ product: first }] });
    const num = created.json.order.number;

    const second = makeProduct({ id: 'b', width: 1700, height: 1300 });
    const added = await call('POST', `/api/orders/${num}/items`, { product: second });
    assert.equal(added.status, 201);
    assert.equal(added.json.order.items.length, 2, 'стало два окна');
    assert.equal(added.json.order.items[1].width, 1700, 'второе окно со своим габаритом');
    // Сумма пересчиталась
    const sum = added.json.order.items.reduce((s, i) => s + i.total, 0);
    assert.equal(added.json.order.total, sum, 'итог пересчитан');
  });
});

test('заказ: добавление окна не создаёт новый заказ', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', { items: [{ product: makeProduct({ id: 'a' }) }] });
    const num = created.json.order.number;
    await call('POST', `/api/orders/${num}/items`, { product: makeProduct({ id: 'b' }) });

    const list = await call('GET', '/api/orders');
    assert.equal(list.json.orders.length, 1, 'заказ по-прежнему один');
    assert.equal(list.json.orders[0].number, num);
  });
});

test('заказ: добавление в несуществующий заказ — 404', async () => {
  await withServer(async (call) => {
    const r = await call('POST', '/api/orders/OP-999999/items', { product: makeProduct({ id: 'a' }) });
    assert.equal(r.status, 404);
  });
});

// ─── Правка сохранённого окна ───

test('окно: правка заменяет позицию, а не плодит новые', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'a', width: 900, height: 1000 }) }],
    });
    const num = created.json.order.number;
    const itemId = created.json.order.items[0].id;

    // Открыли в конструкторе, поменяли габарит, сохранили
    const edited = makeProduct({ id: 'a', width: 1100, height: 1200 });
    const put = await call('PUT', `/api/orders/${num}/items/${itemId}`, { product: edited });
    assert.equal(put.status, 200);
    assert.equal(put.json.order.items.length, 1, 'позиция не размножилась');
    assert.equal(put.json.order.items[0].id, itemId, 'та же позиция');
    assert.equal(put.json.order.items[0].width, 1100, 'габарит обновился');
    assert.equal(put.json.order.items[0].height, 1200);
  });
});

test('окно: правка пересчитывает сумму заказа', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'a', width: 800, height: 800 }) }],
    });
    const num = created.json.order.number;
    const itemId = created.json.order.items[0].id;
    const before = created.json.order.total;

    const bigger = makeProduct({ id: 'a', width: 1600, height: 1600 });
    const put = await call('PUT', `/api/orders/${num}/items/${itemId}`, { product: bigger });
    assert.notEqual(put.json.order.total, before, 'сумма изменилась вместе с изделием');
    const sum = put.json.order.items.reduce((s, i) => s + i.total, 0);
    assert.equal(put.json.order.total, sum, 'и равна сумме позиций');
  });
});

test('окно: правка обновляет схему позиции', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'a', width: 900, height: 1000 }) }],
    });
    const num = created.json.order.number;
    const itemId = created.json.order.items[0].id;

    const edited = makeProduct({ id: 'a', width: 1300, height: 1100, imposts: 2 });
    await call('PUT', `/api/orders/${num}/items/${itemId}`, { product: edited });

    const got = await call('GET', `/api/orders/${num}`);
    const schema = got.json.order.items[0].spec.schema;
    assert.equal(schema.width, 1300, 'схема обновилась');
    assert.equal(schema.coordinates.length, edited.schema.coordinates.length,
      'элементы схемы обновились');
  });
});

test('окно: правка не трогает соседние окна заказа', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [
        { product: makeProduct({ id: 'a', width: 900, height: 1000 }) },
        { product: makeProduct({ id: 'b', width: 1500, height: 1400 }) },
      ],
    });
    const num = created.json.order.number;
    const [first, second] = created.json.order.items;

    await call('PUT', `/api/orders/${num}/items/${first.id}`, {
      product: makeProduct({ id: 'a', width: 1000, height: 1100 }),
    });

    const got = await call('GET', `/api/orders/${num}`);
    assert.equal(got.json.order.items[0].width, 1000, 'первое окно изменилось');
    assert.equal(got.json.order.items[1].width, 1500, 'второе окно не тронуто');
    assert.equal(got.json.order.items[1].id, second.id);
  });
});

test('окно: правка чужой позиции — 404', async () => {
  await withServer(async (call) => {
    const a = await call('POST', '/api/orders', { items: [{ product: makeProduct({ id: 'a' }) }] });
    const b = await call('POST', '/api/orders', { items: [{ product: makeProduct({ id: 'b' }) }] });
    const foreignId = b.json.order.items[0].id;

    // Позиция из другого заказа не должна правиться по этому номеру
    const r = await call('PUT', `/api/orders/${a.json.order.number}/items/${foreignId}`, {
      product: makeProduct({ id: 'c' }),
    });
    assert.equal(r.status, 404, 'чужая позиция не найдена');
  });
});

test('окно: правка несуществующей позиции — 404', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', { items: [{ product: makeProduct({ id: 'a' }) }] });
    const r = await call('PUT', `/api/orders/${created.json.order.number}/items/99999`, {
      product: makeProduct({ id: 'b' }),
    });
    assert.equal(r.status, 404);
  });
});

// ─── Удаление окна ───

test('окно: удаление убирает позицию и пересчитывает заказ', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'a' }) }, { product: makeProduct({ id: 'b' }) }],
    });
    const num = created.json.order.number;
    const firstId = created.json.order.items[0].id;
    const beforeTotal = created.json.order.total;

    const r = await call('DELETE', `/api/orders/${num}/items/${firstId}`);
    assert.equal(r.status, 200);
    assert.equal(r.json.order.items.length, 1, 'осталось одно окно');
    assert.ok(r.json.order.total < beforeTotal, 'сумма уменьшилась');
    const sum = r.json.order.items.reduce((s, i) => s + i.total, 0);
    assert.equal(r.json.order.total, sum, 'сумма пересчитана');
  });
});

test('окно: удаление последнего оставляет пустой заказ', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', { items: [{ product: makeProduct({ id: 'a' }) }] });
    const num = created.json.order.number;
    const id = created.json.order.items[0].id;
    const r = await call('DELETE', `/api/orders/${num}/items/${id}`);
    assert.equal(r.json.order.items.length, 0);
    assert.equal(r.json.order.total, 0, 'пустой заказ стоит ноль');
  });
});

test('окно: удаление несуществующей позиции — 404', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', { items: [{ product: makeProduct({ id: 'a' }) }] });
    const r = await call('DELETE', `/api/orders/${created.json.order.number}/items/99999`);
    assert.equal(r.status, 404);
  });
});

// ─── Хранилище: прямые операции ───

test('хранилище: getOrderItem проверяет принадлежность заказу', () => {
  const db = openDatabase(':memory:');
  seed(db);
  try {
    tx(db, () => {
      db.prepare(`INSERT INTO orders (number, status, total, created_at, updated_at)
        VALUES ('OP-1','draft',0,'2026-01-01','2026-01-01')`).run();
      db.prepare(`INSERT INTO orders (number, status, total, created_at, updated_at)
        VALUES ('OP-2','draft',0,'2026-01-01','2026-01-01')`).run();
    });
    const o1 = getOrder(db, 'OP-1').id;
    const o2 = getOrder(db, 'OP-2').id;
    let itemId;
    tx(db, () => {
      db.prepare(`INSERT INTO order_item (order_id, name, width, height, quantity, unit_price, total, payload)
        VALUES (?,'Окно',900,1000,1,100,100,'{}')`).run(o1);
      itemId = db.prepare('SELECT last_insert_rowid() AS id').get().id;
    });
    assert.ok(getOrderItem(db, o1, itemId), 'своя позиция находится');
    assert.equal(getOrderItem(db, o2, itemId), null, 'чужая — нет');
    db.close();
  } catch (e) { db.close(); throw e; }
});

test('хранилище: updateOrderItem не меняет чужой заказ', () => {
  const db = openDatabase(':memory:');
  seed(db);
  try {
    tx(db, () => {
      db.prepare(`INSERT INTO orders (number, status, total, created_at, updated_at)
        VALUES ('OP-1','draft',0,'2026-01-01','2026-01-01')`).run();
      db.prepare(`INSERT INTO orders (number, status, total, created_at, updated_at)
        VALUES ('OP-2','draft',0,'2026-01-01','2026-01-01')`).run();
    });
    const o1 = getOrder(db, 'OP-1').id;
    const o2 = getOrder(db, 'OP-2').id;
    let itemId;
    tx(db, () => {
      db.prepare(`INSERT INTO order_item (order_id, name, width, height, quantity, unit_price, total, payload)
        VALUES (?,'Окно',900,1000,1,100,100,'{}')`).run(o1);
      itemId = db.prepare('SELECT last_insert_rowid() AS id').get().id;
    });
    const ok = updateOrderItem(db, o2, itemId, {
      productId: 'x', name: 'Подмена', width: 1, height: 1, quantity: 1, unitPrice: 1, total: 1, spec: {},
    });
    assert.equal(ok, false, 'правка через чужой заказ отклонена');
    assert.equal(getOrderItem(db, o1, itemId).width, 900, 'позиция не изменилась');
    db.close();
  } catch (e) { db.close(); throw e; }
});

test('хранилище: recalcOrderTotal считает по позициям', () => {
  const db = openDatabase(':memory:');
  seed(db);
  try {
    tx(db, () => {
      db.prepare(`INSERT INTO orders (number, status, total, created_at, updated_at)
        VALUES ('OP-1','draft',999999,'2026-01-01','2026-01-01')`).run();
    });
    const id = getOrder(db, 'OP-1').id;
    assert.equal(recalcOrderTotal(db, id), 0, 'без позиций — ноль');
    tx(db, () => {
      db.prepare(`INSERT INTO order_item (order_id, name, width, height, quantity, unit_price, total, payload)
        VALUES (?,'A',900,1000,1,100,100,'{}')`).run(id);
      db.prepare(`INSERT INTO order_item (order_id, name, width, height, quantity, unit_price, total, payload)
        VALUES (?,'B',900,1000,2,200,400,'{}')`).run(id);
    });
    assert.equal(recalcOrderTotal(db, id), 500, 'сумма позиций');
    assert.equal(getOrder(db, 'OP-1').total, 500, 'и записана в заказ');
    db.close();
  } catch (e) { db.close(); throw e; }
});

test('хранилище: deleteOrderItem возвращает false для чужой позиции', () => {
  const db = openDatabase(':memory:');
  seed(db);
  try {
    tx(db, () => {
      db.prepare(`INSERT INTO orders (number, status, total, created_at, updated_at)
        VALUES ('OP-1','draft',0,'2026-01-01','2026-01-01')`).run();
      db.prepare(`INSERT INTO orders (number, status, total, created_at, updated_at)
        VALUES ('OP-2','draft',0,'2026-01-01','2026-01-01')`).run();
    });
    const o1 = getOrder(db, 'OP-1').id;
    const o2 = getOrder(db, 'OP-2').id;
    let itemId;
    tx(db, () => {
      db.prepare(`INSERT INTO order_item (order_id, name, width, height, quantity, unit_price, total, payload)
        VALUES (?,'Окно',900,1000,1,100,100,'{}')`).run(o1);
      itemId = db.prepare('SELECT last_insert_rowid() AS id').get().id;
    });
    assert.equal(deleteOrderItem(db, o2, itemId), false, 'через чужой заказ не удаляется');
    assert.ok(getOrderItem(db, o1, itemId), 'позиция на месте');
    assert.equal(deleteOrderItem(db, o1, itemId), true, 'через свой — удаляется');
    db.close();
  } catch (e) { db.close(); throw e; }
});
