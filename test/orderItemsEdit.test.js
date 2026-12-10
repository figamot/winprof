/**
 * Правка количества, копирование изделий и площадь заказа.
 *
 * Количество меняется отдельным PATCH: геометрия и цена за штуку от него не
 * зависят, поэтому полный пересчёт изделия на «+1 шт» был бы лишней работой.
 * Копирование сохраняет схему — копия должна открываться в конструкторе сама
 * по себе, а не показывать исходное окно.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  openDatabase, tx, upsertProfileSystem, upsertCatalogItem,
  updateOrderItemMeta, copyOrderItem, getOrderItem, getOrder, recalcOrderTotal,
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
  call.db = db;
  try { await fn(call); } finally { server.close(); db.close(); }
}

function makeProduct({ id = 'win-1', name = 'Окно', width = 1400, height = 1400 } = {}) {
  const f = (x1, y1, x2, y2) => ({ cnstr: 1, elm_type: 'Рама', x1, y1, x2, y2 });
  return {
    id, name, system: 'pvx-70', width, height,
    schema: {
      width, height,
      constructions: [{ cnstr: 1, parent: 0, kind: 0, x: 0, y: 0, w: width, h: height, furn: 0, direction: '', is_rectangular: true }],
      coordinates: [f(0, 0, width, 0), f(width, 0, width, height), f(width, height, 0, height), f(0, height, 0, 0)],
      allElements: [], defaultMaterials: {},
    },
  };
}

// ─── Количество ───

test('количество: увеличение пересчитывает сумму позиции', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ width: 1200, height: 1300 }), quantity: 1 }],
    });
    const num = created.json.order.number;
    const it = created.json.order.items[0];
    const unit = it.unitPrice;

    const r = await call('PATCH', `/api/orders/${num}/items/${it.id}`, { quantity: 3 });
    assert.equal(r.status, 200);
    assert.equal(r.json.order.items[0].quantity, 3);
    assert.equal(r.json.order.items[0].unitPrice, unit, 'цена за штуку не изменилась');
    assert.equal(r.json.order.items[0].total, unit * 3, 'сумма = цена × количество');
  });
});

test('количество: сумма заказа следует за позицией', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'a' }), quantity: 1 }],
    });
    const num = created.json.order.number;
    const it = created.json.order.items[0];

    const r = await call('PATCH', `/api/orders/${num}/items/${it.id}`, { quantity: 5 });
    assert.equal(r.json.order.total, it.unitPrice * 5, 'итог заказа = сумма позиций');
  });
});

test('количество: уменьшение работает и не уходит ниже единицы', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'a' }), quantity: 4 }],
    });
    const num = created.json.order.number;
    const it = created.json.order.items[0];

    const r2 = await call('PATCH', `/api/orders/${num}/items/${it.id}`, { quantity: 2 });
    assert.equal(r2.json.order.items[0].quantity, 2);

    // 0 и отрицательные — это не количество, для «убрать» есть удаление
    const r0 = await call('PATCH', `/api/orders/${num}/items/${it.id}`, { quantity: 0 });
    assert.equal(r0.status, 400, 'ноль отклонён');
    const rNeg = await call('PATCH', `/api/orders/${num}/items/${it.id}`, { quantity: -3 });
    assert.equal(rNeg.status, 400, 'отрицательное отклонено');
  });
});

test('количество: нецелое округляется до целого', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'a' }) }],
    });
    const num = created.json.order.number;
    const it = created.json.order.items[0];
    const r = await call('PATCH', `/api/orders/${num}/items/${it.id}`, { quantity: 2.6 });
    assert.equal(r.json.order.items[0].quantity, 3, '2.6 → 3');
  });
});

test('количество: название позиции правится', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'a', name: 'Изделие' }) }],
    });
    const num = created.json.order.number;
    const it = created.json.order.items[0];
    const r = await call('PATCH', `/api/orders/${num}/items/${it.id}`, { name: 'Окно в спальню' });
    assert.equal(r.status, 200);
    assert.equal(r.json.order.items[0].name, 'Окно в спальню');
  });
});

test('количество: пустое название отклоняется', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', { items: [{ product: makeProduct({ id: 'a' }) }] });
    const num = created.json.order.number;
    const it = created.json.order.items[0];
    const r = await call('PATCH', `/api/orders/${num}/items/${it.id}`, { name: '   ' });
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'bad_request');
  });
});

test('количество: пустое тело — 400', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', { items: [{ product: makeProduct({ id: 'a' }) }] });
    const num = created.json.order.number;
    const it = created.json.order.items[0];
    const r = await call('PATCH', `/api/orders/${num}/items/${it.id}`, {});
    assert.equal(r.status, 400);
  });
});

test('количество: чужая позиция — 404', async () => {
  await withServer(async (call) => {
    const a = await call('POST', '/api/orders', { items: [{ product: makeProduct({ id: 'a' }) }] });
    const b = await call('POST', '/api/orders', { items: [{ product: makeProduct({ id: 'b' }) }] });
    const r = await call('PATCH', `/api/orders/${a.json.order.number}/items/${b.json.order.items[0].id}`, { quantity: 9 });
    assert.equal(r.status, 404);
  });
});

test('количество: схема и габарит не пересчитываются', async () => {
  await withServer(async (call) => {
    const p = makeProduct({ id: 'a', width: 1111, height: 1222 });
    const created = await call('POST', '/api/orders', { items: [{ product: p }] });
    const num = created.json.order.number;
    const it = created.json.order.items[0];
    const before = it.spec.schema;

    await call('PATCH', `/api/orders/${num}/items/${it.id}`, { quantity: 7 });
    const got = await call('GET', `/api/orders/${num}`);
    const after = got.json.order.items[0];
    assert.equal(after.width, 1111, 'габарит тот же');
    assert.equal(after.height, 1222);
    assert.deepEqual(after.spec.schema, before, 'схема не тронута');
  });
});

// ─── Копирование внутри заказа ───

test('копия: внутри заказа появляется новая позиция', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'a', width: 1000, height: 1200 }) }],
    });
    const num = created.json.order.number;
    const it = created.json.order.items[0];

    const r = await call('POST', `/api/orders/${num}/items/${it.id}/copy`, {});
    assert.equal(r.status, 201);
    assert.equal(r.json.order.items.length, 2, 'стало две позиции');
    assert.equal(r.json.order.items[1].width, 1000, 'габарит скопирован');
    assert.equal(r.json.order.items[1].height, 1200);
    assert.notEqual(r.json.order.items[1].id, it.id, 'это другая строка');
  });
});

test('копия: сумма заказа удваивается', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'a' }), quantity: 1 }],
    });
    const num = created.json.order.number;
    const it = created.json.order.items[0];
    const r = await call('POST', `/api/orders/${num}/items/${it.id}/copy`, {});
    assert.equal(r.json.order.total, created.json.order.total * 2);
  });
});

test('копия: у копии своя схема, а не ссылка на исходную', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'a', width: 1000, height: 1200 }) }],
    });
    const num = created.json.order.number;
    const it = created.json.order.items[0];
    await call('POST', `/api/orders/${num}/items/${it.id}/copy`, {});

    const got = await call('GET', `/api/orders/${num}`);
    const [src, copy] = got.json.order.items;
    assert.ok(copy.spec.schema, 'у копии есть схема');
    assert.equal(copy.spec.schema.width, src.spec.schema.width, 'содержимое то же');
    assert.notEqual(copy.spec.schema, src.spec.schema, 'это разные объекты');
    // Правка копии не должна менять исходник
    assert.notEqual(copy.id, src.id);
  });
});

test('копия: количество копируется вместе с позицией', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'a' }), quantity: 3 }],
    });
    const num = created.json.order.number;
    const it = created.json.order.items[0];
    const r = await call('POST', `/api/orders/${num}/items/${it.id}/copy`, {});
    assert.equal(r.json.order.items[1].quantity, 3, 'количество тоже скопировано');
    assert.equal(r.json.order.items[1].total, it.total, 'сумма позиции та же');
  });
});

// ─── Копирование в другой заказ ───

test('копия: в другой заказ', async () => {
  await withServer(async (call) => {
    const a = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'a', width: 900, height: 1100 }) }],
    });
    const b = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'b', width: 1500, height: 1400 }) }],
    });
    const srcOrder = a.json.order.number;
    const dstOrder = b.json.order.number;
    const it = a.json.order.items[0];

    const r = await call('POST', `/api/orders/${srcOrder}/items/${it.id}/copy`, { targetOrder: dstOrder });
    assert.equal(r.status, 201);
    assert.equal(r.json.order.number, dstOrder, 'вернулся заказ-получатель');
    assert.equal(r.json.order.items.length, 2, 'в получателе стало две позиции');
    assert.equal(r.json.order.items[1].width, 900, 'скопировался габарит источника');
  });
});

test('копия: в другой заказ не меняет источник', async () => {
  await withServer(async (call) => {
    const a = await call('POST', '/api/orders', { items: [{ product: makeProduct({ id: 'a' }) }] });
    const b = await call('POST', '/api/orders', { items: [{ product: makeProduct({ id: 'b' }) }] });
    const srcTotal = a.json.order.total;
    await call('POST', `/api/orders/${a.json.order.number}/items/${a.json.order.items[0].id}/copy`, {
      targetOrder: b.json.order.number,
    });
    const src = await call('GET', `/api/orders/${a.json.order.number}`);
    assert.equal(src.json.order.items.length, 1, 'в источнике по-прежнему одна позиция');
    assert.equal(src.json.order.total, srcTotal, 'сумма источника не изменилась');
  });
});

test('копия: в несуществующий заказ — 404', async () => {
  await withServer(async (call) => {
    const a = await call('POST', '/api/orders', { items: [{ product: makeProduct({ id: 'a' }) }] });
    const r = await call('POST', `/api/orders/${a.json.order.number}/items/${a.json.order.items[0].id}/copy`, {
      targetOrder: 'OP-999999',
    });
    assert.equal(r.status, 404);
  });
});

test('копия: несуществующей позиции — 404', async () => {
  await withServer(async (call) => {
    const a = await call('POST', '/api/orders', { items: [{ product: makeProduct({ id: 'a' }) }] });
    const r = await call('POST', `/api/orders/${a.json.order.number}/items/99999/copy`, {});
    assert.equal(r.status, 404);
  });
});

test('копия: чужой позиции через свой заказ — 404', async () => {
  await withServer(async (call) => {
    const a = await call('POST', '/api/orders', { items: [{ product: makeProduct({ id: 'a' }) }] });
    const b = await call('POST', '/api/orders', { items: [{ product: makeProduct({ id: 'b' }) }] });
    const r = await call('POST', `/api/orders/${a.json.order.number}/items/${b.json.order.items[0].id}/copy`, {});
    assert.equal(r.status, 404);
  });
});

// ─── Площадь ───

test('площадь: считается по габариту позиции', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [
        { product: makeProduct({ id: 'a', width: 1000, height: 1000 }) },
        { product: makeProduct({ id: 'b', width: 2000, height: 1500 }) },
      ],
    });
    const items = created.json.order.items;
    // 1.0 м² и 3.0 м²
    const areas = items.map((it) => (it.width * it.height) / 1e6);
    assert.deepEqual(areas, [1, 3]);
    assert.equal(areas.reduce((s, a) => s + a, 0), 4, 'общая площадь 4 м²');
  });
});

test('площадь: количество умножает площадь', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'a', width: 1000, height: 1000 }), quantity: 3 }],
    });
    const num = created.json.order.number;
    const it = created.json.order.items[0];
    // Три окна по 1 м² занимают 3 м², а не 1
    assert.equal((it.width * it.height) / 1e6 * it.quantity, 3);
    // После правки количества площадь следует за ним
    const r = await call('PATCH', `/api/orders/${num}/items/${it.id}`, { quantity: 5 });
    const after = r.json.order.items[0];
    assert.equal((after.width * after.height) / 1e6 * after.quantity, 5);
  });
});

// ─── Хранилище ───

test('хранилище: updateOrderItemMeta меняет количество и сумму', () => {
  const db = openDatabase(':memory:');
  seed(db);
  try {
    tx(db, () => {
      db.prepare(`INSERT INTO orders (number, status, total, created_at, updated_at)
        VALUES ('OP-1','draft',0,'2026-01-01','2026-01-01')`).run();
    });
    const oid = getOrder(db, 'OP-1').id;
    let iid;
    tx(db, () => {
      db.prepare(`INSERT INTO order_item (order_id, name, width, height, quantity, unit_price, total, payload)
        VALUES (?,'Окно',900,1000,1,500,500,'{}')`).run(oid);
      iid = db.prepare('SELECT last_insert_rowid() AS id').get().id;
    });
    assert.equal(updateOrderItemMeta(db, oid, iid, { quantity: 4 }), true);
    const it = getOrderItem(db, oid, iid);
    assert.equal(it.quantity, 4);
    assert.equal(it.total, 2000, '500 × 4');
    assert.equal(updateOrderItemMeta(db, oid, 99999, { quantity: 2 }), false, 'чужой id — false');
    db.close();
  } catch (e) { db.close(); throw e; }
});

test('хранилище: copyOrderItem копирует payload целиком', () => {
  const db = openDatabase(':memory:');
  seed(db);
  try {
    tx(db, () => {
      db.prepare(`INSERT INTO orders (number, status, total, created_at, updated_at)
        VALUES ('OP-1','draft',0,'2026-01-01','2026-01-01')`).run();
    });
    const oid = getOrder(db, 'OP-1').id;
    let iid;
    tx(db, () => {
      db.prepare(`INSERT INTO order_item (order_id, name, width, height, quantity, unit_price, total, payload)
        VALUES (?,'Окно',900,1000,2,500,1000,'{"schema":{"width":900}}')`).run(oid);
      iid = db.prepare('SELECT last_insert_rowid() AS id').get().id;
    });
    const newId = copyOrderItem(db, oid, iid, oid);
    assert.ok(newId && newId !== iid, 'создана новая строка');
    const copy = getOrderItem(db, oid, newId);
    assert.equal(copy.width, 900);
    assert.equal(copy.quantity, 2);
    assert.equal(copy.unitPrice, 500);
    assert.deepEqual(copy.spec, { schema: { width: 900 } }, 'payload скопирован');
    db.close();
  } catch (e) { db.close(); throw e; }
});

test('хранилище: copyOrderItem в чужой заказ кладёт туда', () => {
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
    let iid;
    tx(db, () => {
      db.prepare(`INSERT INTO order_item (order_id, name, width, height, quantity, unit_price, total, payload)
        VALUES (?,'Окно',900,1000,1,500,500,'{}')`).run(o1);
      iid = db.prepare('SELECT last_insert_rowid() AS id').get().id;
    });
    const newId = copyOrderItem(db, o1, iid, o2);
    assert.ok(getOrderItem(db, o2, newId), 'копия в целевом заказе');
    assert.equal(getOrder(db, 'OP-1').items.length, 1, 'источник не вырос');
    assert.equal(getOrder(db, 'OP-2').items.length, 1, 'получатель вырос');
    db.close();
  } catch (e) { db.close(); throw e; }
});

test('хранилище: copyOrderItem чужой позиции — null', () => {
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
    let iid;
    tx(db, () => {
      db.prepare(`INSERT INTO order_item (order_id, name, width, height, quantity, unit_price, total, payload)
        VALUES (?,'Окно',900,1000,1,500,500,'{}')`).run(o1);
      iid = db.prepare('SELECT last_insert_rowid() AS id').get().id;
    });
    assert.equal(copyOrderItem(db, o2, iid, o2), null, 'через чужой заказ не копируется');
    db.close();
  } catch (e) { db.close(); throw e; }
});

test('количество: правка окна не сбрасывает количество позиции', async () => {
  // Симптом: в заказе позиция «×7», открыли окно в конструкторе, сохранили —
  // стало «×1». Конструктор присылает quantity=1 (он правит одно изделие),
  // а количество принадлежит заказу.
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'q' }), quantity: 1 }],
    });
    const num = created.json.order.number;
    const it = created.json.order.items[0];
    const unit = it.unitPrice;

    await call('PATCH', `/api/orders/${num}/items/${it.id}`, { quantity: 7 });

    // Пересохранение окна: тело без quantity — как теперь присылает конструктор
    const r = await call('PUT', `/api/orders/${num}/items/${it.id}`, {
      product: makeProduct({ id: 'q' }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.order.items[0].quantity, 7, 'количество сохранено');
    assert.equal(r.json.order.items[0].total, unit * 7, 'сумма пересчитана от количества');
  });
});

test('количество: явно переданное в PUT применяется', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ id: 'q2' }), quantity: 1 }],
    });
    const num = created.json.order.number;
    const it = created.json.order.items[0];
    await call('PATCH', `/api/orders/${num}/items/${it.id}`, { quantity: 7 });

    // Если количество передали осознанно — оно меняется
    const r = await call('PUT', `/api/orders/${num}/items/${it.id}`, {
      product: makeProduct({ id: 'q2' }), quantity: 2,
    });
    assert.equal(r.json.order.items[0].quantity, 2);
  });
});
