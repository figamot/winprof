/**
 * Оформление позиции заказа: цвет снаружи и изнутри.
 *
 * Цвет — оформление, а не расчёт: он не меняет ни геометрию, ни состав, ни
 * цену. Поэтому живёт в payload рядом со схемой и правится без пересчёта.
 * Главное требование — не затереть схему изделия: без неё окно не открыть
 * в конструкторе, и это была бы потеря данных, а не косметика.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  openDatabase, tx, upsertProfileSystem, upsertCatalogItem,
  updateOrderItemColors, getOrderItem, getOrder,
} from '../src/store/db.js';
import { createServer, normalizeItemColors, schemaHasSashes } from '../src/app/server.js';
import { resolvePalette, setColors, resetColors } from '../src/core/schemaBuilder.js';
import { createUser } from '../src/auth/auth.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEMO = JSON.parse(readFileSync(join(__dirname, '..', 'seed', 'demo-catalog.json'), 'utf8'));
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

const RAL = { ref: 'ral-7016', hex: '#383E42', name: 'RAL 7016' };
const WOOD = { ref: 'dub-nat', hex: '#C89B6A', name: 'Дуб натуральный' };

// ─── Сохранение цвета ───

test('цвета: сохраняются в позиции и не меняют цену', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ width: 1200, height: 1300 }), quantity: 1 }],
    });
    const num = created.json.order.number;
    const it = created.json.order.items[0];
    const priceBefore = it.unitPrice;

    const r = await call('PATCH', `/api/orders/${num}/items/${it.id}`, {
      colors: { outside: RAL, inside: WOOD },
    });
    assert.equal(r.status, 200);
    const after = r.json.order.items[0];

    assert.equal(after.spec.colors.outside.name, 'RAL 7016');
    assert.equal(after.spec.colors.outside.hex, '#383E42');
    assert.equal(after.spec.colors.inside.name, 'Дуб натуральный');
    assert.equal(after.unitPrice, priceBefore, 'цена не изменилась');
  });
});

test('цвета: схема изделия остаётся целой', async () => {
  // Правка цвета переписывает payload целиком. Если при этом потерять схему,
  // окно перестанет открываться в конструкторе.
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct({ width: 1200, height: 1300 }), quantity: 1 }],
    });
    const num = created.json.order.number;
    const it = created.json.order.items[0];
    const linesBefore = it.spec.lines.length;
    const cnstrBefore = it.spec.schema.constructions.length;

    const r = await call('PATCH', `/api/orders/${num}/items/${it.id}`, {
      colors: { outside: RAL, inside: {} },
    });
    const after = r.json.order.items[0];
    assert.equal(after.spec.schema.constructions.length, cnstrBefore, 'схема на месте');
    assert.equal(after.spec.lines.length, linesBefore, 'спецификация на месте');
    assert.ok(after.spec.totals, 'итоги на месте');
  });
});

test('цвета: пустое оформление снимает выбор', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct(), quantity: 1 }],
    });
    const num = created.json.order.number;
    const it = created.json.order.items[0];
    await call('PATCH', `/api/orders/${num}/items/${it.id}`, {
      colors: { outside: RAL, inside: {} },
    });
    const r = await call('PATCH', `/api/orders/${num}/items/${it.id}`, {
      colors: { outside: {}, inside: {} },
    });
    const after = r.json.order.items[0];
    assert.equal(after.spec.colors.outside.ref, '');
    assert.equal(after.spec.colors.outside.name, '');
    assert.equal(after.spec.schema.constructions.length, 1, 'схема цела');
  });
});

test('цвета: без схемы писать некуда — 409', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', {
      items: [{ product: makeProduct(), quantity: 1 }],
    });
    const num = created.json.order.number;
    const it = created.json.order.items[0];
    // Имитируем повреждённую позицию: payload без схемы и спецификации
    call.db.prepare('UPDATE order_item SET payload = ? WHERE id = ?').run('{}', it.id);
    const r = await call('PATCH', `/api/orders/${num}/items/${it.id}`, {
      colors: { outside: RAL, inside: {} },
    });
    assert.equal(r.status, 409, 'отказ вместо потери схемы');
    assert.match(r.json.error.message, /пересохраните/i);
  });
});

test('цвета: normalizeItemColors отбрасывает мусор', () => {
  const c = normalizeItemColors({
    outside: { ref: 'r1', hex: 'не цвет', name: 'RAL' },
    inside: { ref: null, hex: '#aabbcc', name: 42 },
  });
  assert.equal(c.outside.hex, '', 'невалидный hex отброшен');
  assert.equal(c.outside.ref, 'r1');
  assert.equal(c.inside.hex, '#AABBCC', 'hex приведён к верхнему регистру');
  assert.equal(c.inside.ref, '');
  assert.equal(c.inside.name, '42', 'имя приведено к строке');
});

test('цвета: пустой вход даёт пустое оформление', () => {
  const empty = normalizeItemColors(undefined);
  assert.deepEqual(empty, {
    outside: { ref: '', hex: '', name: '' },
    // texture — порода дерева: она задаёт рисунок волокон на эскизе
    inside: { ref: '', hex: '', name: '', texture: '' },
  });
});

// ─── Хранилище ───

test('хранилище: updateOrderItemColors меняет только payload', () => {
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
        VALUES (?,'Окно',900,1000,1,500,500,'{"schema":{"constructions":[{"cnstr":1}]}}')`).run(oid);
      iid = db.prepare('SELECT last_insert_rowid() AS id').get().id;
    });
    const spec = { schema: { constructions: [{ cnstr: 1 }] }, colors: { outside: { ref: 'x' } } };
    assert.equal(updateOrderItemColors(db, oid, iid, spec), true);
    const it = getOrderItem(db, oid, iid);
    assert.equal(it.spec.colors.outside.ref, 'x');
    assert.equal(it.spec.schema.constructions.length, 1, 'схема сохранена');
    assert.equal(it.unitPrice, 500, 'цена не тронута');
    assert.equal(updateOrderItemColors(db, oid, 99999, spec), false, 'чужой id — false');
    db.close();
  } catch (e) { db.close(); throw e; }
});

// ─── Палитра эскиза: у каждого изделия своя ────────────────────────────
//
// Эскиз в заказе рисуется по палитре своего изделия. Раньше он брал цвета из
// общего состояния конструктора, и все эскизы в заказе перекрашивались под
// последнее сохранённое окно.

test('палитра: resolvePalette принимает свои цвета вместо общих', () => {
  resetColors();
  setColors({ woodHex: '#111111', onlayHex: '#222222' });
  try {
    // Без аргумента — общее состояние конструктора
    const shared = resolvePalette();
    assert.equal(shared.wood, '#111111');
    assert.equal(shared.alu, '#222222');

    // Со своими значениями общее состояние не читается
    const own = resolvePalette({ woodHex: '#AABBCC', onlayHex: '#DDEEFF' });
    assert.equal(own.wood, '#AABBCC', 'свой цвет дерева');
    assert.equal(own.alu, '#DDEEFF', 'свой цвет накладок');
    assert.equal(shared.wood, '#111111', 'общее состояние не изменилось');
  } finally { resetColors(); }
});

test('палитра: производные тона считаются от своего цвета', () => {
  const own = resolvePalette({ woodHex: '#808080' });
  // Кромка и тень — от базового тона, а не от чужого
  assert.notEqual(own.woodDark, resolvePalette({ woodHex: '#202020' }).woodDark);
  assert.equal(own.woodLight, own.wood, 'штапик того же тона');
});

test('палитра: пустой цвет даёт значение по умолчанию', () => {
  const pal = resolvePalette({ woodHex: '', onlayHex: '' });
  assert.equal(pal.wood, '#8B6B47', 'дерево по умолчанию');
  assert.equal(pal.alu, '#9AA5B1', 'накладки по умолчанию');
});

test('палитра: порода задаёт текстуру', () => {
  const withTexture = resolvePalette({ woodHex: '#7B5B45', woodTexture: 'Дуб', woodColor: 'dub' });
  const without = resolvePalette({ woodHex: '#7B5B45' });
  assert.ok(withTexture.texture, 'текстура есть');
  assert.equal(without.texture, null, 'без породы текстуры нет');
});

test('палитра: drawSchema рисует по переданной палитре', () => {
  // Рендерер должен брать opts.palette, а не общее состояние
  const RENDER = readFileSync(join(__dirname, '..', 'public', 'schemaRender.js'), 'utf8');
  assert.match(RENDER, /opts\.palette \|\| resolvePalette\(\)/, 'палитра из opts');
});

test('палитра: клиент передаёт цвета позиции в эскиз', () => {
  const APP = readFileSync(join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const palette = APP.slice(APP.indexOf('function itemPalette('));
  assert.match(palette, /resolvePalette\(\{/, 'палитра из цветов позиции');
  assert.match(palette, /c\.inside\.hex/, 'цвет дерева из позиции');
  assert.match(palette, /c\.outside\.hex/, 'цвет накладок из позиции');

  // makeThumb принимает палитру и передаёт её в drawSchema
  const thumb = APP.slice(APP.indexOf('function makeThumb('), APP.indexOf('function makeThumb(') + 1600);
  assert.match(thumb, /palette = null/, 'параметр палитры');
  assert.match(thumb, /palette \}/, 'передаётся в drawSchema');

  // В карточке заказа палитра строится по позиции, а не по общему состоянию
  const detail = APP.slice(APP.indexOf('function renderOrderDetail('));
  assert.match(detail, /itemPalette\(it\)/, 'палитра по позиции');
  assert.match(detail, /makeThumb\(it\.spec\?\.schema, 120, 96, thumbPalette, it\.constr\)/,
    'эскиз с палитрой и настройками конструктива позиции');
});

// ─── Створки: куда ставить фурнитуру ───────────────────────────────────

test('створки: контур kind=5 — створка есть', () => {
  const schema = {
    constructions: [
      { cnstr: 1, parent: 0, kind: 0 },
      { cnstr: 2, parent: 1, kind: 5 },
    ],
    coordinates: [],
  };
  assert.equal(schemaHasSashes(schema), true);
});

test('створки: глухое окно — створок нет', () => {
  const schema = {
    constructions: [{ cnstr: 1, parent: 0, kind: 0 }],
    coordinates: [],
  };
  assert.equal(schemaHasSashes(schema), false);
});

test('створки: вид контура может быть задан только элементом', () => {
  // У схем, собранных из шаблона, kind у контура бывает 0, а створка
  // задана элементом в координатах.
  const schema = {
    constructions: [{ cnstr: 1, parent: 0, kind: 0 }],
    coordinates: [{ cnstr: 1, elm_type: 'Створка' }],
  };
  assert.equal(schemaHasSashes(schema), true);
});

test('створки: пустая схема — створок нет', () => {
  assert.equal(schemaHasSashes(null), false);
  assert.equal(schemaHasSashes({}), false);
  assert.equal(schemaHasSashes({ constructions: [] }), false);
});

test('створки: allElements тоже считается', () => {
  const schema = {
    constructions: [{ cnstr: 1, parent: 0, kind: 0 }],
    allElements: [{ cnstr: 1, elm_type: 'Створка' }],
  };
  assert.equal(schemaHasSashes(schema), true);
});

test('фурнитура: глухому окну сервер отказывает', async () => {
  await withServer(async (call) => {
    // Схема без створок: одна рама
    const product = makeProduct();
    const created = await call('POST', '/api/orders', { items: [{ product, quantity: 1 }] });
    const num = created.json.order.number;
    const it = created.json.order.items[0];
    const priceBefore = it.unitPrice;

    const r = await call('PATCH', `/api/orders/${num}/items/${it.id}`, { furn: 'любой' });
    assert.equal(r.status, 409, 'отказ');
    assert.equal(r.json.error.code, 'no_sashes');
    assert.match(r.json.error.message, /нет створок/i);

    // Цена не изменилась: пересчёт не запускался
    const after = (await call('GET', `/api/orders/${num}`)).json.order.items[0];
    assert.equal(after.unitPrice, priceBefore, 'цена не тронута');
  });
});
