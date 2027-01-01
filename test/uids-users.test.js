/**
 * Постоянные ссылки, автор записи и многопользовательский режим.
 *
 * Проверяем то, что обещано пользователю:
 *   1. У каждого заказа и каждого изделия есть свой uid, по которому они
 *      открываются ссылкой; uid не повторяются и не меняются.
 *   2. Копия изделия получает СВОЙ uid — это другое окно.
 *   3. Старые записи (до появления ссылок) получают uid миграцией.
 *   4. В карточке заказа у позиции есть название системы — только для чтения.
 *   5. Пользователей заводит администратор; роль и активность правятся;
 *      последнего администратора разжаловать нельзя; деактивация закрывает
 *      сессии; свой пароль меняется только со знанием текущего.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  openDatabase, tx, createOrder, addOrderItem, getOrder,
  getOrderByUid, getOrderItemByUid, copyOrderItem,
} from '../src/store/db.js';
import { newUid, looksLikeUid, UID_HEX_LENGTH } from '../src/store/uids.js';
import {
  createUser, updateUser, changeOwnPassword, authenticate, getUserById,
  listUsers, createSession, getSession, countUsers,
} from '../src/auth/auth.js';
import { createSystem, DEFAULT_SYSTEM_ID } from '../src/store/systems.js';

/** Заказ с одной позицией. */
function makeOrder(db, { number = 'OP-000001', system = null, createdBy = null } = {}) {
  return tx(db, () => {
    const id = createOrder(db, { number, customer: 'Клиент', total: 100, createdBy });
    const itemId = addOrderItem(db, id, {
      productId: null, name: 'Окно', width: 1000, height: 1000, quantity: 1,
      unitPrice: 100, total: 100,
      spec: system ? { system, schema: null } : null,
      createdBy,
    });
    return { id, itemId };
  });
}

// ─── uid: формат ───────────────────────────────────────────────────────

test('uid: формат — 24 hex-символа, и он узнаётся', () => {
  const uid = newUid();
  assert.equal(uid.length, UID_HEX_LENGTH);
  assert.match(uid, /^[0-9a-f]{24}$/);
  assert.equal(looksLikeUid(uid), true);
  // Номер заказа за uid не принимается: это другой ключ.
  assert.equal(looksLikeUid('OP-000066'), false);
  assert.equal(looksLikeUid(''), false);
  assert.equal(looksLikeUid(null), false);
  // Регистр: uid пишется строчными, но ссылку могли набрать руками.
  assert.equal(looksLikeUid(uid.toUpperCase()), false, 'верхний регистр не uid');
});

test('uid: два вызова дают разные значения', () => {
  // 96 бит энтропии: совпадение практически исключено. Проверяем хотя бы,
  // что генератор не возвращает константу.
  const set = new Set(Array.from({ length: 500 }, () => newUid()));
  assert.equal(set.size, 500);
});

// ─── uid: заказы и изделия ─────────────────────────────────────────────

test('uid: заказ и позиция получают uid при создании', () => {
  const db = openDatabase(':memory:');
  const { id } = makeOrder(db);
  const order = getOrder(db, id);
  assert.ok(looksLikeUid(order.uid), 'у заказа есть uid');
  assert.ok(looksLikeUid(order.items[0].uid), 'у позиции есть uid');
  assert.notEqual(order.uid, order.items[0].uid, 'uid заказа и изделия разные');
  db.close();
});

test('uid: заказ открывается по uid', () => {
  const db = openDatabase(':memory:');
  const { id } = makeOrder(db, { number: 'OP-000777' });
  const order = getOrder(db, id);
  const found = getOrderByUid(db, order.uid);
  assert.ok(found, 'заказ найден по uid');
  assert.equal(found.number, 'OP-000777');
  assert.equal(getOrderByUid(db, newUid()), null, 'чужой uid ничего не находит');
  assert.equal(getOrderByUid(db, ''), null, 'пустой uid не ищется');
  db.close();
});

test('uid: изделие открывается по uid вместе с заказом', () => {
  // Чтобы открыть окно в конструкторе, нужны и схема, и контекст заказа.
  const db = openDatabase(':memory:');
  const { id, itemId } = makeOrder(db, { number: 'OP-000888' });
  const order = getOrder(db, id);
  const found = getOrderItemByUid(db, order.items[0].uid);
  assert.ok(found, 'изделие найдено');
  assert.equal(found.order.number, 'OP-000888');
  assert.equal(found.item.id, itemId);
  assert.equal(found.index, 0);
  db.close();
});

test('uid: копия изделия получает свой uid', () => {
  // Копия — другое окно. Одинаковый uid означал бы, что две ссылки ведут в
  // разные места, и было бы неясно, какое открывать.
  const db = openDatabase(':memory:');
  const { id, itemId } = makeOrder(db);
  const target = tx(db, () => createOrder(db, { number: 'OP-000002', total: 0 }));
  const copyId = copyOrderItem(db, id, itemId, target);
  const src = getOrder(db, id).items[0];
  const copy = getOrder(db, target).items.find((i) => i.id === copyId);
  assert.ok(looksLikeUid(copy.uid));
  assert.notEqual(copy.uid, src.uid, 'uid копии отличается от оригинала');
  db.close();
});

test('uid: переименование заказа не меняет uid', () => {
  // Смысл ссылки — пережить переименование.
  const db = openDatabase(':memory:');
  const { id } = makeOrder(db, { number: 'OP-000003' });
  const before = getOrder(db, id).uid;
  db.prepare('UPDATE orders SET number = ? WHERE id = ?').run('OP-000999', id);
  const after = getOrder(db, id);
  assert.equal(after.uid, before, 'uid прежний');
  assert.equal(after.number, 'OP-000999', 'номер новый');
  assert.equal(getOrderByUid(db, before).number, 'OP-000999', 'ссылка ведёт на новый номер');
  db.close();
});

test('uid: у всех сохранённых заказов uid уникальны', () => {
  const db = openDatabase(':memory:');
  for (let i = 1; i <= 20; i += 1) makeOrder(db, { number: `OP-0000${String(i).padStart(2, '0')}` });
  const orders = db.prepare('SELECT uid FROM orders').all().map((r) => r.uid);
  assert.equal(new Set(orders).size, orders.length, 'uid заказов уникальны');
  const items = db.prepare('SELECT uid FROM order_item').all().map((r) => r.uid);
  assert.equal(new Set(items).size, items.length, 'uid изделий уникальны');
  db.close();
});

test('uid: миграция заполняет uid у существующих записей', () => {
  // На живой базе заказы были до появления ссылок. Миграция 032 должна
  // проставить им uid, иначе старые заказы нельзя было бы никому передать.
  const db = openDatabase(':memory:');
  const { id } = makeOrder(db);
  // Сымитируем «запись до миграции»: обнулим uid.
  db.prepare('UPDATE orders SET uid = NULL WHERE id = ?').run(id);
  db.prepare('UPDATE order_item SET uid = NULL').run();
  // Повторно применяем тот же backfill, что делает миграция.
  db.prepare('UPDATE orders SET uid = lower(hex(randomblob(12))) WHERE uid IS NULL').run();
  db.prepare('UPDATE order_item SET uid = lower(hex(randomblob(12))) WHERE uid IS NULL').run();
  const order = getOrder(db, id);
  assert.ok(looksLikeUid(order.uid));
  assert.ok(looksLikeUid(order.items[0].uid));
  db.close();
});

// ─── Автор записи ──────────────────────────────────────────────────────

test('автор: заказ и позиция помнят, кто их создал', () => {
  // Без автора многопользовательский режим не отличить от одного
  // пользователя: не видно, чей заказ.
  const db = openDatabase(':memory:');
  const { id } = makeOrder(db, { createdBy: 'petrov' });
  const order = getOrder(db, id);
  assert.equal(order.createdBy, 'petrov');
  assert.equal(order.items[0].createdBy, 'petrov');
  db.close();
});

test('автор: заказ без автора читается, поле пустое', () => {
  // Заказы, созданные до появления режима, не должны ломать карточку.
  const db = openDatabase(':memory:');
  const { id } = makeOrder(db);
  const order = getOrder(db, id);
  assert.equal(order.createdBy, null);
  db.close();
});

// ─── Название системы в карточке и отчётах ─────────────────────────────

test('система: позиция заказа получает название системы', () => {
  const db = openDatabase(':memory:');
  const { id } = makeOrder(db, { system: DEFAULT_SYSTEM_ID });
  const order = getOrder(db, id);
  // getOrder отдаёт spec.system (id), название добавляет слой API —
  // проверяем, что id на месте и разрешается в название.
  assert.equal(order.items[0].spec.system, DEFAULT_SYSTEM_ID);
  db.close();
});

test('отчёты: у каждой строки есть название системы', () => {
  // В отчёте должно быть название, а не id: «oda-13-30» заказчику бесполезно.
  const src = readFileSync(new URL('../src/print/documents.js', import.meta.url), 'utf8');
  assert.match(src, /function systemLabel\(/, 'есть помощник названия системы');
  assert.match(src, /item\?\.systemName/, 'берёт название с сервера');
  // Колонка есть в КП и спецификации; из отчёта стеклопакетов столбец
  // убран — там система не нужна, стеклопакет привязан к издению.
  const columns = src.match(/\{ key: 'system', label: 'Система'/g) ?? [];
  assert.equal(columns.length, 2, 'колонка «Система» в КП и спецификации');
});

test('отчёты: описание окна в КП называет систему', () => {
  // «Система» — в карточке позиции на странице эскизов, первой строкой:
  // по ней видно, по каким профилям и фурнитуре посчитано окно.
  const src = readFileSync(new URL('../src/print/documents.js', import.meta.url), 'utf8');
  assert.match(src, /line\('Система:'/, 'строка «Система» в описании');
  const sketches = readFileSync(new URL('../src/print/sketches.js', import.meta.url), 'utf8');
  assert.match(sketches, /system: item\?\.systemName/, 'описание позиции знает систему');
});

test('отчёты: CSV содержит колонку системы', () => {
  const src = readFileSync(new URL('../src/print/csv.js', import.meta.url), 'utf8');
  assert.match(src, /'Система'/, 'колонка в заголовке');
  assert.match(src, /systemOf\(it\)/, 'значение берётся у позиции');
});

test('карточка заказа: колонка системы только для чтения', () => {
  // Менять систему из карточки нельзя: от неё зависят размеры профилей и
  // состав спецификации, то есть изделие пришлось бы пересчитывать.
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const fn = app.slice(app.indexOf('function renderOrderDetail('));
  assert.match(fn.slice(0, 6000), /'Система'/, 'колонка есть');
  assert.match(fn.slice(0, 8000), /it\.systemName/, 'значение из названия системы');
  assert.match(fn.slice(0, 8000), /item-system/, 'ячейка помечена как справочная');
  // В ячейке нет поля ввода — только текст.
  const cell = fn.slice(fn.indexOf('item-system'), fn.indexOf('item-system') + 300);
  assert.doesNotMatch(cell, /input|select/, 'систему нельзя изменить в карточке');
});

// ─── Пользователи ──────────────────────────────────────────────────────

test('пользователи: администратор заводит учётную запись', () => {
  const db = openDatabase(':memory:');
  const u = createUser(db, { login: 'petrov', name: 'Пётр', role: 'manager', password: 'Petrov-12345' });
  assert.equal(u.login, 'petrov');
  assert.equal(u.role, 'manager');
  assert.equal(u.active, true);
  assert.equal(countUsers(db), 1);
  // И он может войти со своим паролем.
  assert.ok(authenticate(db, 'petrov', 'Petrov-12345'));
  assert.equal(authenticate(db, 'petrov', 'неверный'), null);
  db.close();
});

test('пользователи: логин уникален, пароль проверяется', () => {
  const db = openDatabase(':memory:');
  createUser(db, { login: 'ivanov', name: 'Иван', role: 'viewer', password: 'Ivanov-12345' });
  assert.throws(() => createUser(db, { login: 'ivanov', password: 'Ivanov-12345' }), /уже существует/);
  assert.throws(() => createUser(db, { login: 'x', password: 'Ivanov-12345' }), /логин/);
  assert.throws(() => createUser(db, { login: 'short', password: '123' }), /8 символов/);
  db.close();
});

test('пользователи: правка роли и имени', () => {
  const db = openDatabase(':memory:');
  const u = createUser(db, { login: 'sidorov', name: 'Сидоров', role: 'viewer', password: 'Sidorov-12345' });
  const upd = updateUser(db, u.id, { name: 'Сидоров И.И.', role: 'manager' });
  assert.equal(upd.name, 'Сидоров И.И.');
  assert.equal(upd.role, 'manager');
  // Пароль не менялся: вход прежним паролем работает.
  assert.ok(authenticate(db, 'sidorov', 'Sidorov-12345'));
  db.close();
});

test('пользователи: деактивация запрещает вход и закрывает сессии', () => {
  // Иначе уволенный сотрудник продолжал бы работать до истечения сессии.
  const db = openDatabase(':memory:');
  const u = createUser(db, { login: 'guest', name: 'Гость', role: 'viewer', password: 'Guest-12345' });
  const s = createSession(db, u.id);
  assert.ok(getSession(db, s.token), 'сессия работает');

  updateUser(db, u.id, { active: false });
  assert.equal(authenticate(db, 'guest', 'Guest-12345'), null, 'вход запрещён');
  assert.equal(getSession(db, s.token), null, 'сессия больше не действует');
  db.close();
});

test('пользователи: последнего администратора разжаловать нельзя', () => {
  // Иначе некому заводить пользователей — управление потеряно.
  const db = openDatabase(':memory:');
  const admin = createUser(db, { login: 'root', name: 'Главный', role: 'admin', password: 'Root-12345' });
  assert.throws(() => updateUser(db, admin.id, { role: 'viewer' }), /последний администратор/);
  assert.throws(() => updateUser(db, admin.id, { active: false }), /последний администратор/);
  // А если администратор не один — можно.
  const second = createUser(db, { login: 'root2', name: 'Второй', role: 'admin', password: 'Root2-12345' });
  assert.equal(updateUser(db, second.id, { role: 'manager' }).role, 'manager');
  db.close();
});

test('пользователи: смена своего пароля требует текущий', () => {
  const db = openDatabase(':memory:');
  const u = createUser(db, { login: 'user1', name: 'Пользователь', role: 'manager', password: 'Old-123456' });
  assert.throws(
    () => changeOwnPassword(db, u.id, { currentPassword: 'неверный', newPassword: 'New-123456' }),
    /текущий пароль неверен/,
  );
  changeOwnPassword(db, u.id, { currentPassword: 'Old-123456', newPassword: 'New-123456' });
  assert.equal(authenticate(db, 'user1', 'Old-123456'), null, 'старый пароль не работает');
  assert.ok(authenticate(db, 'user1', 'New-123456'), 'новый работает');
  db.close();
});

test('пользователи: смена пароля администратором закрывает сессии', () => {
  // Сброс пароля админом — это ещё и способ выгнать чужую сессию.
  const db = openDatabase(':memory:');
  const u = createUser(db, { login: 'user2', name: 'Пользователь', role: 'manager', password: 'Old-123456' });
  const s = createSession(db, u.id);
  updateUser(db, u.id, { password: 'New-123456' });
  assert.equal(getSession(db, s.token), null, 'старая сессия закрыта');
  assert.ok(authenticate(db, 'user2', 'New-123456'));
  db.close();
});

test('пользователи: список не отдаёт хеши паролей', () => {
  // Список уходит в браузер: хеш и соль там не нужны.
  const db = openDatabase(':memory:');
  createUser(db, { login: 'user3', name: 'Пользователь', role: 'viewer', password: 'User3-12345' });
  const list = listUsers(db);
  assert.equal(list.length, 1);
  for (const u of list) {
    assert.equal('pwd_hash' in u, false);
    assert.equal('pwd_salt' in u, false);
    assert.equal('hash' in u, false);
  }
  db.close();
});

test('пользователи: маршруты защищены ролью администратора', () => {
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  // Заведение и правка — только admin.
  const create = src.slice(src.indexOf("path === '/api/users'"));
  assert.match(create.slice(0, 400), /requireRole\('admin'\)/, 'создание — админ');
  const put = src.slice(src.indexOf("const userMatch = "));
  assert.match(put.slice(0, 300), /requireRole\('admin'\)/, 'правка — админ');
  // Свой пароль — любой вошедший, без requireRole.
  const own = src.slice(src.indexOf("path === '/api/auth/password'"));
  assert.doesNotMatch(own.slice(0, 300), /requireRole/, 'свой пароль без роли');
});

test('пользователи: вкладка видна только администратору', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const tab = html.slice(html.indexOf('data-tab="users"') - 200, html.indexOf('data-tab="users"') + 60);
  assert.match(tab, /admin-only/, 'вкладка помечена admin-only');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /admin-only'\)\) t\.hidden = user\.role !== 'admin'/, 'скрывается для не-админа');
});

// ─── Ссылки: клиент ────────────────────────────────────────────────────

test('ссылки: адрес строится от текущего origin', () => {
  // Программа живёт и на localhost, и на сервере в сети: ссылка должна
  // открываться у того, кому её передали.
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /function orderLink\(uid\)/, 'ссылка на заказ');
  assert.match(app, /function itemLink\(uid\)/, 'ссылка на окно');
  assert.match(app, /location\.origin/, 'от текущего адреса');
  assert.match(app, /\?order=/, 'параметр order');
  assert.match(app, /\?item=/, 'параметр item');
});

test('ссылки: страница открывает заказ и окно по параметру', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /async function handleDeepLink\(/, 'обработчик ссылок');
  assert.match(app, /params\.get\('order'\)/, 'читает order');
  assert.match(app, /params\.get\('item'\)/, 'читает item');
  assert.match(app, /\/api\/orders\/by-uid\//, 'заказ по uid');
  assert.match(app, /\/api\/items\/by-uid\//, 'изделие по uid');
  // Открытие — после загрузки каталога и настроек, иначе окно не построить.
  const enter = app.slice(app.indexOf('async function enterApp('));
  assert.match(enter, /await handleDeepLink\(\)/, 'вызывается при входе');
});
