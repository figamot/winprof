/**
 * Фурнитура: своя фурнитура в базе — папки, наборы и пресеты.
 *
 * Каталог в основном приходит из эталона, но свои папки и комплекты заводят
 * здесь же. Проверяем то, что легко сломать:
 *   1. Создание папки, набора и пресета; набор и пресет помнят папку и в
 *      списке узлов отдают parent_ref — по нему строится содержимое папки.
 *   2. Перенос набора и пресета в папку и обратно.
 *   3. Удаление папки не уносит содержимое: дети переезжают на уровень выше.
 *   4. Набор, на который ссылается пресет, удалить нельзя; пресет, который
 *      используется в сохранённом заказе, — тоже.
 *   5. API: создание/перенос/удаление только администратору, ошибки понятные.
 *   6. Интерфейс: кнопки создания, форма и действия в карточке узла на месте.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { openDatabase } from '../src/store/db.js';
import { createServer } from '../src/app/server.js';
import { createUser } from '../src/auth/auth.js';
import {
  listFurnNodes, createFurnFolder, createFurnSet, createFurnPreset,
  moveFurnNode, deleteFurnNode,
} from '../src/store/furniture.js';
import { FURN_OPEN_TYPES } from '../src/core/furniture.js';

const ADMIN = { login: 'admin', password: 'secret123' };
const VIEWER = { login: 'viewer1', password: 'secret123' };

function blankDb() {
  const db = openDatabase(':memory:');
  db.exec('DELETE FROM furn_spec');
  db.exec('DELETE FROM furn_sets');
  createUser(db, { login: ADMIN.login, name: 'Администратор', role: 'admin', password: ADMIN.password });
  createUser(db, { login: VIEWER.login, name: 'Наблюдатель', role: 'viewer', password: VIEWER.password });
  return db;
}

async function withServer(fn) {
  const db = blankDb();
  const server = createServer(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  let cookie = null;
  const loginAs = async (login, password) => {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ login, password }),
    });
    if (res.ok) cookie = (res.headers.get('set-cookie') ?? '').split(';')[0];
    return res;
  };
  const call = async (method, path, body) => {
    const headers = {};
    if (body) headers['content-type'] = 'application/json';
    if (cookie) headers.cookie = cookie;
    const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json };
  };
  try {
    await loginAs(ADMIN.login, ADMIN.password);
    return await fn({ call, loginAs, db });
  } finally {
    await new Promise((r) => server.close(r));
    db.close();
  }
}

// ─── Создание ──────────────────────────────────────────────────────────

test('фурнитура: папка, набор и пресет создаются и видны в списке узлов', () => {
  const db = blankDb();
  const folder = createFurnFolder(db, { name: 'Своя фурнитура' });
  assert.equal(folder.ok, true, folder.error);
  assert.equal(folder.node.is_folder, 1);
  assert.equal(folder.node.parent_ref, null);

  const set = createFurnSet(db, { name: 'Набор поворотного окна', folder: folder.node.ref, openType: 'Поворотное' });
  assert.equal(set.ok, true, set.error);
  assert.equal(set.node.is_set, 1);
  assert.equal(set.node.parent_ref, folder.node.ref, 'набор знает папку');
  assert.equal(set.node.system_name, 'Своя фурнитура', 'имя папки продублировано для списка');

  const preset = createFurnPreset(db, {
    name: 'Пресет ПВ', folder: folder.node.ref, openType: 'Поворотное',
    flapWeightMax: 80, furnSetRef: set.node.ref,
  });
  assert.equal(preset.ok, true, preset.error);
  assert.equal(preset.node.is_set, 0);
  assert.equal(preset.node.is_folder, 0);
  assert.equal(preset.node.furn_set_ref, set.node.ref);
  assert.equal(preset.node.flap_weight_max, 80);

  const nodes = listFurnNodes(db);
  assert.equal(nodes.length, 3);
  const listSet = nodes.find((n) => n.ref === set.node.ref);
  assert.equal(listSet.parent_ref, folder.node.ref, 'список отдаёт parent_ref');

  // Без названия — понятная ошибка, а не пустая запись.
  assert.equal(createFurnFolder(db, { name: '   ' }).ok, false);
  assert.equal(createFurnSet(db, { name: '' }).ok, false);
  assert.equal(createFurnPreset(db, { name: '' }).ok, false);
  // Пресет на несуществующий набор не создаётся.
  assert.equal(createFurnPreset(db, { name: 'X', furnSetRef: 'нет-такого' }).ok, false);
  db.close();
});

// ─── Перенос ───────────────────────────────────────────────────────────

test('фурнитура: набор и пресет переносятся в папку и обратно', () => {
  const db = blankDb();
  const a = createFurnFolder(db, { name: 'A' }).node;
  const b = createFurnFolder(db, { name: 'B' }).node;
  const set = createFurnSet(db, { name: 'Набор', folder: a.ref }).node;

  assert.equal(moveFurnNode(db, set.ref, b.ref).ok, true);
  let row = db.prepare('SELECT parent_ref, system_name FROM furn_sets WHERE ref = ?').get(set.ref);
  assert.equal(row.parent_ref, b.ref);
  assert.equal(row.system_name, 'B', 'группа в списке обновилась');

  assert.equal(moveFurnNode(db, set.ref, null).ok, true);
  row = db.prepare('SELECT parent_ref, system_name FROM furn_sets WHERE ref = ?').get(set.ref);
  assert.equal(row.parent_ref, null);
  assert.equal(row.system_name, null);

  // Папку переносить нельзя: вложенность задаётся при создании.
  const r = moveFurnNode(db, a.ref, b.ref);
  assert.equal(r.ok, false);
  assert.match(r.error, /папку/);
  db.close();
});

// ─── Удаление ──────────────────────────────────────────────────────────

test('фурнитура: удаление папки не уносит содержимое', () => {
  const db = blankDb();
  const root = createFurnFolder(db, { name: 'Корень' }).node;
  const sub = createFurnFolder(db, { name: 'Раздел', parent: root.ref }).node;
  const set = createFurnSet(db, { name: 'Набор', folder: sub.ref }).node;
  const preset = createFurnPreset(db, { name: 'Пресет', folder: sub.ref }).node;

  const r = deleteFurnNode(db, sub.ref);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.moved, 2, 'набор и пресет переехали');
  const rows = db.prepare('SELECT ref, parent_ref FROM furn_sets ORDER BY name').all();
  assert.equal(rows.length, 3, 'папка удалена, остальные на месте');
  for (const row of rows) {
    if (row.ref === root.ref) continue;
    assert.equal(row.parent_ref, root.ref, 'дети поднялись к родителю папки');
  }
  assert.ok(rows.some((x) => x.ref === set.ref));
  assert.ok(rows.some((x) => x.ref === preset.ref));
  db.close();
});

test('фурнитура: набор, на который ссылается пресет, удалить нельзя', () => {
  const db = blankDb();
  const set = createFurnSet(db, { name: 'Набор' }).node;
  const preset = createFurnPreset(db, { name: 'Пресет', furnSetRef: set.ref }).node;

  const refused = deleteFurnNode(db, set.ref);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'set_in_use');
  assert.match(refused.error, /пресетами/);

  // Пресет удаляется, и тогда набор уже никому не мешает.
  assert.equal(deleteFurnNode(db, preset.ref).ok, true);
  assert.equal(deleteFurnNode(db, set.ref).ok, true);
  db.close();
});

test('фурнитура: пресет из сохранённого заказа удалить нельзя', () => {
  const db = blankDb();
  const preset = createFurnPreset(db, { name: 'Используемый' }).node;
  const now = new Date().toISOString();
  const orderId = db.prepare(`INSERT INTO orders (number, customer, note, total, created_at, updated_at)
    VALUES (?,?,?,?,?,?)`).run('OP-000001', 'Тест', '', 0, now, now).lastInsertRowid;
  db.prepare(`INSERT INTO order_item
      (order_id, name, width, height, quantity, unit_price, total, payload)
      VALUES (?,?,?,?,?,?,?,?)`)
    .run(orderId, 'Окно', 1000, 1000, 1, 0, 0,
      JSON.stringify({ schema: { constructions: [{ furn: preset.ref }] } }));

  const refused = deleteFurnNode(db, preset.ref);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'preset_in_use');
  assert.match(refused.error, /заказа/);

  // Неиспользуемый пресет удаляется.
  const free = createFurnPreset(db, { name: 'Свободный' }).node;
  assert.equal(deleteFurnNode(db, free.ref).ok, true);
  db.close();
});

// ─── API ───────────────────────────────────────────────────────────────

test('API фурнитуры: создание, перенос и удаление — только администратору', async () => {
  await withServer(async ({ call, loginAs, db }) => {
    const folder = await call('POST', '/api/furniture/nodes', { kind: 'folder', name: 'Новая папка' });
    assert.equal(folder.status, 201, JSON.stringify(folder.json));
    assert.equal(folder.json.node.is_folder, 1);

    const set = await call('POST', '/api/furniture/nodes', {
      kind: 'set', name: 'Новый набор', folder: folder.json.node.ref,
    });
    assert.equal(set.status, 201);
    assert.equal(set.json.node.parent_ref, folder.json.node.ref);

    const moved = await call('PATCH', '/api/furniture/nodes/' + set.json.node.ref, { folder: null });
    assert.equal(moved.status, 200);
    assert.equal(moved.json.node.parent_ref, null);

    // Пресет без набора и с набором.
    const preset = await call('POST', '/api/furniture/nodes', {
      kind: 'preset', name: 'Новый пресет', furnSetRef: set.json.node.ref,
    });
    assert.equal(preset.status, 201);
    assert.equal(preset.json.node.furn_set_ref, set.json.node.ref);

    // Неизвестный вид узла и пустое название — 400.
    assert.equal((await call('POST', '/api/furniture/nodes', { kind: 'нет', name: 'x' })).status, 400);
    assert.equal((await call('POST', '/api/furniture/nodes', { kind: 'folder', name: ' ' })).status, 400);

    // Набор используется пресетом — 409 с понятным текстом.
    const busy = await call('DELETE', '/api/furniture/nodes/' + set.json.node.ref);
    assert.equal(busy.status, 409);
    assert.match(busy.json.error.message, /пресетами/);

    // Удаляем по порядку: пресет, набор, папка.
    assert.equal((await call('DELETE', '/api/furniture/nodes/' + preset.json.node.ref)).status, 200);
    assert.equal((await call('DELETE', '/api/furniture/nodes/' + set.json.node.ref)).status, 200);
    assert.equal((await call('DELETE', '/api/furniture/nodes/' + folder.json.node.ref)).status, 200);

    // Наблюдателю запись запрещена.
    await loginAs(VIEWER.login, VIEWER.password);
    const denied = await call('POST', '/api/furniture/nodes', { kind: 'folder', name: 'Нельзя' });
    assert.equal(denied.status, 403);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM furn_sets').get().c, 0);
  });
});

// ─── Интерфейс ─────────────────────────────────────────────────────────

test('интерфейс фурнитуры: кнопки создания, форма и действия в карточке', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="furn-add-folder"/, 'кнопка создания папки');
  assert.match(html, /id="furn-add-set"/, 'кнопка создания набора');
  assert.match(html, /id="furn-add-preset"/, 'кнопка создания пресета');
  // Колонка слева узкая, поэтому кнопки — иконки: у каждой SVG и подпись
  // для подсказки и скринридера.
  for (const id of ['furn-add-folder', 'furn-add-set', 'furn-add-preset']) {
    const at = html.indexOf(`id="${id}"`);
    const block = html.slice(at, at + 400);
    assert.match(block, /<svg viewBox="0 0 24 24"/, `у кнопки ${id} есть иконка`);
    assert.match(block, /aria-label="[^"]+"/, `у кнопки ${id} есть подпись`);
  }

  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /function openFurnNodeForm\(kind = 'folder'\)/, 'форма создания');
  assert.match(app, /'\/api\/furniture\/nodes', \{ method: 'POST', body \}\)/, 'создание через API');
  assert.match(app, /function deleteFurnNodeFromBase\(node\)/, 'удаление узла');
  // Кнопка удаления — с корзиной: в шапке карточки это единственное действие
  // с иконкой, так его видно среди чекбоксов систем.
  assert.match(app, /function furnTrashIcon\(\)/, 'иконка корзины');
  assert.match(app, /furnTrashIcon\(\),/, 'кнопка удаления с иконкой');
  assert.match(app, /api\('\/api\/furniture\/nodes\/' \+ encodeURIComponent\(node\.ref\), \{ method: 'DELETE' \}\)/,
    'удаление через API');
  assert.match(app, /function moveFurnNodeTo\(node, folderRef\)/, 'перенос узла');
  assert.match(app, /method: 'PATCH', body: \{ folder: folderRef \|\| null \}/, 'перенос через API');
  // Содержимое папки строится по parent_ref, а не по совпадению названий.
  assert.match(app, /furnState\.nodes\.filter\(\(n\) => n\.parent_ref === set\.ref\)/, 'дети папки по parent_ref');
  // В списке слева — только верхний уровень: папки и узлы вне папок.
  // Иначе содержимое папок дублировалось бы в общем списке.
  assert.match(app, /function isFurnTopLevel\(node\)/, 'признак верхнего уровня');
  assert.match(app, /furnState\.nodes\.filter\(isFurnTopLevel\)/, 'в списке только верхний уровень');
  // Поиск ищет по всему каталогу, включая узлы внутри папок.
  assert.match(app, /const rows = query[\s\S]{0,200}furnState\.nodes\.filter/, 'поиск по всем узлам');
  // Из карточки узла видно путь до папки: список показывает только папки.
  assert.match(app, /furn-trail/, 'путь до узла в карточке');

  // Типы открывания в форме совпадают с движком расчёта.
  const optionsLine = app.slice(app.indexOf('const FURN_OPEN_TYPE_OPTIONS'), app.indexOf('const furnState = {'));
  for (const t of FURN_OPEN_TYPES) {
    assert.ok(optionsLine.includes(`'${t}'`), `тип открывания «${t}» есть в форме`);
  }
});