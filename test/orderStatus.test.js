import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  openDatabase, createOrder, addOrderItem, recalcOrderTotal, getOrder, listOrders,
  setOrderStatus, statusInfo, statusLabel, isOrderReadonly,
  ORDER_STATUSES, ORDER_STATUS_CODES,
} from '../src/store/db.js';

function withDb(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'okna-status-'));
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

function makeOrder(db, customer = 'Тест') {
  const number = 'OP-' + String(Math.floor(Math.random() * 900000) + 100000);
  const id = createOrder(db, { number, customer, status: 'draft' });
  addOrderItem(db, id, {
    productId: null, name: 'Окно', width: 1400, height: 1400,
    quantity: 1, unitPrice: 1000000, total: 1000000, spec: { schema },
  });
  // Итог заказа считается отдельно — как в серверном маршруте
  recalcOrderTotal(db, id);
  return { id, number };
}

// ─── Справочник статусов ───

test('статусы: ровно три кода', () => {
  assert.deepEqual(ORDER_STATUS_CODES, ['draft', 'approved', 'production']);
});

test('статусы: русские подписи', () => {
  assert.equal(statusLabel('draft'), 'Черновик');
  assert.equal(statusLabel('approved'), 'Согласовано');
  assert.equal(statusLabel('production'), 'В производство');
});

test('статусы: только черновик доступен для записи', () => {
  assert.equal(statusInfo('draft').readonly, false);
  assert.equal(statusInfo('approved').readonly, true);
  assert.equal(statusInfo('production').readonly, true);
});

test('статусы: неизвестный код считается черновиком', () => {
  assert.equal(statusInfo('nonsense').code, 'draft');
  assert.equal(statusLabel('nonsense'), 'Черновик');
  assert.equal(isOrderReadonly({ status: 'nonsense' }), false);
});

test('статусы: isOrderReadonly переживает пустой заказ', () => {
  assert.equal(isOrderReadonly(null), false);
  assert.equal(isOrderReadonly(undefined), false);
  assert.equal(isOrderReadonly({}), false);
});

// ─── Смена статуса ───

test('статусы: новый заказ — черновик и доступен для записи', () => withDb((db) => {
  const o = makeOrder(db);
  const got = getOrder(db, o.id);
  assert.equal(got.status, 'draft');
  assert.equal(got.statusLabel, 'Черновик');
  assert.equal(got.readonly, false);
}));

test('статусы: согласование включает режим только чтения', () => withDb((db) => {
  const o = makeOrder(db);
  assert.equal(setOrderStatus(db, o.id, 'approved'), true);
  const got = getOrder(db, o.id);
  assert.equal(got.status, 'approved');
  assert.equal(got.statusLabel, 'Согласовано');
  assert.equal(got.readonly, true);
}));

test('статусы: производство включает режим только чтения', () => withDb((db) => {
  const o = makeOrder(db);
  setOrderStatus(db, o.id, 'production');
  const got = getOrder(db, o.id);
  assert.equal(got.statusLabel, 'В производство');
  assert.equal(got.readonly, true);
}));

test('статусы: возврат в черновик снимает запрет записи', () => withDb((db) => {
  const o = makeOrder(db);
  setOrderStatus(db, o.id, 'approved');
  assert.equal(getOrder(db, o.id).readonly, true);

  assert.equal(setOrderStatus(db, o.id, 'draft'), true);
  const got = getOrder(db, o.id);
  assert.equal(got.status, 'draft');
  assert.equal(got.readonly, false);
}));

test('статусы: повторная установка того же статуса возвращает false', () => withDb((db) => {
  const o = makeOrder(db);
  assert.equal(setOrderStatus(db, o.id, 'draft'), false, 'уже черновик');
  setOrderStatus(db, o.id, 'approved');
  assert.equal(setOrderStatus(db, o.id, 'approved'), false, 'уже согласован');
}));

test('статусы: неизвестный статус отвергается с 400', () => withDb((db) => {
  const o = makeOrder(db);
  assert.throws(() => setOrderStatus(db, o.id, 'shipped'), (e) => e.status === 400 && e.code === 'bad_status');
}));

test('статусы: все три перехода доступны из любого состояния', () => withDb((db) => {
  const o = makeOrder(db);
  for (const from of ORDER_STATUS_CODES) {
    setOrderStatus(db, o.id, from);
    for (const to of ORDER_STATUS_CODES) {
      setOrderStatus(db, o.id, to);
      assert.equal(getOrder(db, o.id).status, to, `${from} → ${to}`);
    }
  }
}));

// ─── Заказы не скрываются ───

test('статусы: заказ в статусе «только чтение» остаётся в списке', () => withDb((db) => {
  const o = makeOrder(db, 'Согласованный');
  setOrderStatus(db, o.id, 'approved');

  const list = listOrders(db);
  assert.equal(list.length, 1, 'заказ не исчез из списка');
  assert.equal(list[0].customer, 'Согласованный');
  assert.equal(list[0].status, 'approved');
  assert.equal(list[0].readonly, true);
  assert.equal(list[0].statusLabel, 'Согласовано');
}));

test('статусы: список отдаёт подпись и признак записи для каждого', () => withDb((db) => {
  const a = makeOrder(db, 'А');
  const b = makeOrder(db, 'Б');
  const c = makeOrder(db, 'В');
  setOrderStatus(db, a.id, 'approved');
  setOrderStatus(db, b.id, 'production');

  const byCustomer = Object.fromEntries(listOrders(db).map((o) => [o.customer, o]));
  assert.equal(byCustomer['А'].readonly, true);
  assert.equal(byCustomer['А'].statusLabel, 'Согласовано');
  assert.equal(byCustomer['Б'].readonly, true);
  assert.equal(byCustomer['Б'].statusLabel, 'В производство');
  assert.equal(byCustomer['В'].readonly, false);
  assert.equal(byCustomer['В'].statusLabel, 'Черновик');
  assert.equal(c.id > 0, true);
}));

test('статусы: позиции и схемы сохраняются при смене статуса', () => withDb((db) => {
  const o = makeOrder(db);
  setOrderStatus(db, o.id, 'approved');
  const got = getOrder(db, o.id);
  assert.equal(got.items.length, 1, 'позиции на месте');
  assert.equal(got.items[0].spec.schema.width, 1400, 'схема на месте');
  assert.equal(got.total, 1000000, 'сумма не изменилась');
}));

test('статусы: смена статуса не трогает архив', () => withDb((db) => {
  const o = makeOrder(db);
  setOrderStatus(db, o.id, 'approved');
  const got = getOrder(db, o.id);
  assert.equal(got.archivedAt, null, 'заказ не попал в архив');
}));

// ─── Интерфейс ───

test('статусы: в app.js есть значок статуса и кнопки переходов', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

  assert.match(src, /const ORDER_STATUS = \{/, 'справочник статусов в UI');
  assert.match(src, /function statusBadge/, 'значок статуса');
  assert.match(src, /function statusButtons/, 'кнопки переходов');
  assert.match(src, /'Согласовать заказ/, 'кнопка согласования');
  assert.match(src, /'Отправить в производство/, 'кнопка производства');
  assert.match(src, /'Вернуть в черновик/, 'кнопка возврата');
  // Коды в UI совпадают с серверными
  for (const code of ORDER_STATUS_CODES) {
    assert.match(src, new RegExp(`${code}: \\{ label:`), `код ${code} в UI`);
  }
});

test('статусы: карточка заказа блокирует правки в режиме только чтения', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

  assert.match(src, /const locked = Boolean\(o\.readonly\)/);
  // canEdit учитывает статус: isManager — право роли, locked — запрет записи
  assert.match(src, /const isManager = \['admin', 'manager'\]\.includes\(state\.user\?\.role\);/);
  assert.match(src, /const canEdit = isManager && !locked;/, 'canEdit учитывает статус');
  assert.match(src, /Заказ в статусе «\$\{st\.label\}» — изменение запрещено/);
});

test('статусы: редактор разделов не показывается в режиме только чтения', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(src, /if \(o\.readonly\) \{/, 'есть ветка только чтения');
  assert.match(src, /редактирование разделов недоступно/);
});

test('статусы: стили значков заданы для всех трёх статусов', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  for (const cls of ['status-draft', 'status-approved', 'status-production']) {
    assert.match(css, new RegExp(`\\.${cls} \\{`), `стиль ${cls}`);
  }
  assert.match(css, /\.status-badge \{/, 'базовый стиль значка');
  assert.match(css, /\.locked-note \{/, 'плашка «изменение запрещено»');
});
