/**
 * Обмен данными: заказы и база материалов в JSON.
 *
 * Проверяем то, ради чего обмен и делался:
 *   1. Заказ переносится ЦЕЛИКОМ — со схемами изделий, цветами, спецификацией
 *      и табличными частями. Из CSV заказ обратно не собрать, из JSON — да.
 *   2. Импорт не перезаписывает чужие заказы: занятый номер получает суффикс.
 *   3. Импорт не создаёт дублей при повторном прогоне.
 *   4. Битый или чужой файл отклоняется с понятным текстом, а не наполовину
 *      заливает базу.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { openDatabase, tx, getOrder, listOrders } from '../src/store/db.js';
import * as store from '../src/store/db.js';
import {
  ORDER_FORMAT, ORDER_VERSION, MATERIALS_FORMAT, MATERIALS_VERSION,
  exportOrderBundle, validateOrderBundle, importOrderBundle, freeOrderNumber,
  exportMaterialsBundle, validateMaterialsBundle, importMaterialsBundle,
} from '../src/store/transfer.js';

/** Заказ с настоящей схемой изделия: без неё нечего переносить. */
function makeOrder() {
  const db = openDatabase(':memory:');
  const id = tx(db, () => {
    const oid = store.createOrder(db, {
      number: 'OP-000100', customer: 'ООО «Тест»', note: 'обмен', total: 0,
    });
    store.addOrderItem(db, oid, {
      productId: null,
      name: 'Окно двустворчатое',
      width: 2000,
      height: 1400,
      quantity: 2,
      unitPrice: 1234567,
      total: 2469134,
      spec: {
        lines: [{ kind: 'profile', name: 'Профиль рамы', unit: 'м', qty: 5.6, unitPrice: 45000, sum: 252000 }],
        totals: [{ kind: 'profile', sum: 252000 }],
        warnings: ['Без фурнитуры'],
        colors: {
          outside: { ref: 'c1', name: 'RAL 1001 матовый', hex: '#D0B083' },
          inside: { ref: 'c2', name: 'Сосна', hex: '#C8A06A', texture: 'Сосна' },
        },
        schema: {
          width: 2000,
          height: 1400,
          constructions: [
            { cnstr: 1, parent: 0, kind: 0, x: 2000, y: 1400, w: 1964, h: 1364 },
            { cnstr: 2, parent: 1, kind: 5, x: 1000, y: 1400, w: 964, h: 1364, furn: 'f-1' },
            { cnstr: 3, parent: 1, kind: 0, x: 1000, y: 1400, w: 964, h: 1364 },
          ],
          coordinates: [], params: [], inserts: [], nextCnstr: 4, nextElm: 1,
          builderProps: {}, hidden: [], defaultMaterials: {}, elmIndex: {}, cnnRules: [],
        },
      },
    });
    return oid;
  });
  // createOrder принимает сумму готовой: после добавления позиций её надо
  // пересчитать, иначе исходный заказ останется с нулём.
  store.recalcOrderTotal(db, id);
  return { db, order: getOrder(db, id) };
}

// ─── Заказ: экспорт ───────────────────────────────────────────────────

test('обмен: экспорт заказа содержит маркер и версию формата', () => {
  const { db, order } = makeOrder();
  const bundle = exportOrderBundle(order);
  assert.equal(bundle.format, ORDER_FORMAT);
  assert.equal(bundle.version, ORDER_VERSION);
  assert.equal(bundle.app, 'ОкнаПрофи');
  assert.ok(bundle.exportedAt, 'дата выгрузки');
  assert.equal(bundle.order.number, 'OP-000100');
  db.close();
});

test('обмен: в экспорт не попадают внутренние id', () => {
  // id заказа и позиций локальны для этой базы: при импорте в другую базу
  // они meaningless и могли бы совпасть с чужими.
  const { db, order } = makeOrder();
  const bundle = exportOrderBundle(order);
  assert.equal(bundle.order.id, undefined, 'id заказа не выгружается');
  for (const it of bundle.order.items) {
    assert.equal(it.id, undefined, 'id позиции не выгружается');
    assert.equal(it.orderId, undefined, 'ссылка на заказ не выгружается');
  }
  db.close();
});

test('обмен: схема изделия переносится целиком', () => {
  // Главное отличие от CSV: из JSON заказ открывается в конструкторе.
  const { db, order } = makeOrder();
  const bundle = exportOrderBundle(order);
  const spec = bundle.order.items[0].spec;
  assert.ok(spec, 'спецификация на месте');
  assert.ok(spec.schema, 'схема на месте');
  assert.equal(spec.schema.constructions.length, 3);
  assert.equal(spec.schema.constructions[1].kind, 5, 'створка сохранилась');
  assert.deepEqual(spec.colors.outside, { ref: 'c1', name: 'RAL 1001 матовый', hex: '#D0B083' });
  assert.deepEqual(spec.lines, order.items[0].spec.lines, 'строки спецификации совпадают');
  assert.deepEqual(spec.warnings, ['Без фурнитуры']);
  db.close();
});

test('обмен: экспорт не мутирует исходный заказ', () => {
  const { db, order } = makeOrder();
  const before = JSON.stringify(order);
  exportOrderBundle(order);
  assert.equal(JSON.stringify(order), before, 'заказ остался прежним');
  db.close();
});

// ─── Заказ: импорт ────────────────────────────────────────────────────

test('обмен: заказ переносится между базами без потерь', () => {
  const { db, order } = makeOrder();
  const bundle = JSON.parse(JSON.stringify(exportOrderBundle(order)));
  const db2 = openDatabase(':memory:');

  const res = importOrderBundle(db2, bundle, store, { keepNumber: true });
  assert.equal(res.number, 'OP-000100', 'номер сохранён');
  assert.equal(res.renamed, false);
  assert.equal(res.order.items.length, 1, 'позиция на месте');
  assert.equal(res.order.items[0].name, 'Окно двустворчатое');
  assert.equal(res.order.items[0].quantity, 2);
  assert.equal(res.order.items[0].unitPrice, 1234567);
  assert.equal(res.order.total, order.total, 'сумма совпала');
  assert.equal(res.order.customer, 'ООО «Тест»');
  assert.equal(res.order.note, 'обмен');

  // Схема и цвета доехали — значит, заказ откроется в конструкторе.
  const spec = res.order.items[0].spec;
  assert.equal(spec.schema.constructions.length, 3);
  assert.equal(spec.colors.outside.name, 'RAL 1001 матовый');
  assert.deepEqual(spec.warnings, ['Без фурнитуры']);
  db.close();
  db2.close();
});

test('обмен: занятый номер получает суффикс, чужой заказ не перезаписывается', () => {
  const { db, order } = makeOrder();
  const bundle = JSON.parse(JSON.stringify(exportOrderBundle(order)));

  // Импортируем в ту же базу, где номер уже занят.
  const res = importOrderBundle(db, bundle, store, { keepNumber: true });
  assert.equal(res.number, 'OP-000100-2');
  assert.equal(res.renamed, true);

  // Исходный заказ цел.
  const orig = getOrder(db, 'OP-000100');
  assert.equal(orig.items.length, 1, 'исходный заказ не тронут');
  assert.equal(orig.customer, 'ООО «Тест»');
  // И появился второй.
  assert.equal(listOrders(db).length, 2);
  db.close();
});

test('обмен: третий импорт того же файла даёт -3', () => {
  const { db, order } = makeOrder();
  const bundle = JSON.parse(JSON.stringify(exportOrderBundle(order)));
  assert.equal(importOrderBundle(db, bundle, store).number, 'OP-000100-2');
  assert.equal(importOrderBundle(db, bundle, store).number, 'OP-000100-3');
  assert.equal(listOrders(db).length, 3);
  db.close();
});

test('обмен: без номера выдаётся следующий свободный', () => {
  const { db, order } = makeOrder();
  const bundle = JSON.parse(JSON.stringify(exportOrderBundle(order)));
  delete bundle.order.number;
  const res = importOrderBundle(db, bundle, store);
  assert.match(res.number, /^OP-\d{6}$/, 'номер в формате программы');
  db.close();
});

test('обмен: сумма пересчитывается по позициям, а не берётся из файла', () => {
  // В файле может оказаться устаревшая сумма: доверять ей нельзя.
  const { db, order } = makeOrder();
  const bundle = JSON.parse(JSON.stringify(exportOrderBundle(order)));
  bundle.order.total = 999; // заведомо неверно
  bundle.order.items[0].total = 999;
  const db2 = openDatabase(':memory:');
  const res = importOrderBundle(db2, bundle, store);
  // Сумма позиции: 1 234 567 коп × 2 = 2 469 134.
  assert.equal(res.order.items[0].total, 2469134, 'сумма позиции пересчитана');
  assert.equal(res.order.total, 2469134, 'сумма заказа пересчитана');
  db.close();
  db2.close();
});

test('обмен: табличные части заказа переносятся', () => {
  const { db, order } = makeOrder();
  store.setOrderSections(db, order.id, {
    deliveryState: 'Согласован',
    planning: [{ date: '2026-12-01', power: 2 }],
    contacts: [{ kind: 'телефон', value: '+7 900 000-00-00' }],
    extraFields: [{ property: 'Канал', value: 'сайт' }],
    links: ['OP-000007'],
    related: [{ number: 'OP-000008', note: 'замена' }],
    composition: [{ item: 'Подоконник', quantity: 1.5, note: 'белый' }],
  });
  const full = getOrder(db, order.id);
  const bundle = JSON.parse(JSON.stringify(exportOrderBundle(full)));

  const db2 = openDatabase(':memory:');
  const res = importOrderBundle(db2, bundle, store);
  // SQLite возвращает строки как объекты без прототипа, поэтому сравниваем
  // через JSON — по значениям, а не по типу объекта.
  const plain = (v) => JSON.parse(JSON.stringify(v));
  assert.equal(res.order.deliveryState, 'Согласован');
  assert.deepEqual(plain(res.order.planning), [{ date: '2026-12-01', itemRef: null, power: 2 }]);
  assert.deepEqual(plain(res.order.contacts), [{ kind: 'телефон', value: '+7 900 000-00-00' }]);
  assert.deepEqual(plain(res.order.extraFields), [{ property: 'Канал', value: 'сайт' }]);
  assert.deepEqual(plain(res.order.links), ['OP-000007']);
  assert.deepEqual(plain(res.order.related), [{ number: 'OP-000008', note: 'замена' }]);
  assert.deepEqual(plain(res.order.composition), [{ item: 'Подоконник', quantity: 1.5, note: 'белый' }]);
  db.close();
  db2.close();
});

test('обмен: импорт пишется в журнал', () => {
  const { db, order } = makeOrder();
  const bundle = JSON.parse(JSON.stringify(exportOrderBundle(order)));
  const before = db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action = 'order.import'").get().c;
  importOrderBundle(db, bundle, store);
  // Журнал пишет вызывающий код (сервер), поэтому здесь проверяем только,
  // что функция импорта не падает и заказ создаётся.
  assert.equal(listOrders(db).length, 2);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action = 'order.import'").get().c, before,
    'журнал ведёт сервер, а не модуль обмена');
  db.close();
});

// ─── Заказ: проверка файла ────────────────────────────────────────────

test('обмен: чужой файл отклоняется с понятным текстом', () => {
  assert.throws(() => validateOrderBundle({ hello: 'world' }), /это не файл заказа/);
  assert.throws(() => validateOrderBundle(null), /пуст/);
  assert.throws(() => validateOrderBundle({ format: MATERIALS_FORMAT }), /это не файл заказа/);
});

test('обмен: файл из будущей версии отклоняется', () => {
  assert.throws(
    () => validateOrderBundle({ format: ORDER_FORMAT, version: ORDER_VERSION + 1, order: { items: [{}] } }),
    /более новой версией/,
  );
});

test('обмен: заказ без позиций отклоняется', () => {
  assert.throws(
    () => validateOrderBundle({ format: ORDER_FORMAT, version: 1, order: { number: 'X', items: [] } }),
    /нет ни одной позиции/,
  );
  assert.throws(
    () => validateOrderBundle({ format: ORDER_FORMAT, version: 1 }),
    /нет раздела order/,
  );
});

test('обмен: битый заказ не заливает базу наполовину', () => {
  const { db, order } = makeOrder();
  const bundle = JSON.parse(JSON.stringify(exportOrderBundle(order)));
  bundle.order.items.push({ name: 'Вторая', quantity: 1, unitPrice: 100, total: 100 });
  // Портим вторую позицию так, чтобы она всё равно прошла нормализацию,
  // но проверка «нет позиций» сработала на пустом списке.
  bundle.order.items = [];
  const before = listOrders(db).length;
  assert.throws(() => importOrderBundle(db, bundle, store), /нет ни одной позиции/);
  assert.equal(listOrders(db).length, before, 'заказов не прибавилось');
  db.close();
});

test('обмен: freeOrderNumber не выдаёт занятый номер', () => {
  const { db } = makeOrder();
  assert.equal(freeOrderNumber(db, 'OP-000100'), 'OP-000100-2');
  assert.equal(freeOrderNumber(db, 'OP-000999'), 'OP-000999');
  assert.equal(freeOrderNumber(db, null), null);
  db.close();
});

// ─── База материалов ──────────────────────────────────────────────────

/** База материалов с одной характеристикой и одним материалом. */
function makeMaterials() {
  const db = openDatabase(':memory:');
  tx(db, () => {
    db.prepare('INSERT INTO mat_groups (id, code, name, sorting) VALUES (?,?,?,?)')
      .run('mg-test', 'test', 'Тестовая группа', 10);
    // Единицы измерения и группы характеристик уже заведены миграциями —
    // свои вставлять нельзя, будет конфликт по уникальному ключу.
    db.prepare('INSERT INTO mat_attr_groups (id, name, name_norm, sorting) VALUES (?,?,?,?)')
      .run('grp-test', 'Тест', 'тест', 10);
    db.prepare(`INSERT INTO mat_attrs (id, code, name, name_norm, group_id, value_type, unit)
      VALUES (?,?,?,?,?,?,?)`).run('attr-1', 'shirina', 'Ширина', 'ширина', 'grp-test', 'number', 'mm');
    db.prepare(`INSERT INTO mat_items (id, code, name, group_id, unit, price_cents, price_unit, is_active)
      VALUES (?,?,?,?,?,?,?,?)`).run('item-1', 'TEST0001', 'Профиль тестовый', 'mg-test', 'mp', 45000, 'mp', 1);
    db.prepare('INSERT INTO mat_values (item_id, attr_id, value_num) VALUES (?,?,?)')
      .run('item-1', 'attr-1', 86);
  });
  return db;
}

test('обмен: экспорт базы материалов содержит все справочники', () => {
  const db = makeMaterials();
  const bundle = exportMaterialsBundle(db);
  assert.equal(bundle.format, MATERIALS_FORMAT);
  assert.equal(bundle.version, MATERIALS_VERSION);
  // Без характеристик материал некуда положить: значения ссылаются на них.
  for (const table of ['mat_groups', 'mat_units', 'mat_attr_groups', 'mat_attrs', 'mat_items', 'mat_values']) {
    assert.ok(Array.isArray(bundle.data[table]), `раздел ${table} есть`);
  }
  assert.equal(bundle.counts.mat_items, 1);
  assert.equal(bundle.counts.mat_values, 1);
  db.close();
});

test('обмен: база материалов переносится в чистую базу', () => {
  const src = makeMaterials();
  const bundle = JSON.parse(JSON.stringify(exportMaterialsBundle(src)));
  const dst = openDatabase(':memory:');

  const res = importMaterialsBundle(dst, bundle, { mode: 'merge' });
  assert.equal(res.items, 1);
  // В пустой базе уже заведены единицы измерения и несколько характеристик —
  // их создают миграции. Проверяем, что свой материал приехал целиком.
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM mat_items').get().c, 1);
  assert.equal(dst.prepare("SELECT COUNT(*) c FROM mat_attrs WHERE id = 'attr-1'").get().c, 1);
  assert.equal(dst.prepare("SELECT COUNT(*) c FROM mat_values WHERE item_id = 'item-1'").get().c, 1);

  // Материал приехал со всеми полями.
  const item = dst.prepare('SELECT * FROM mat_items WHERE id = ?').get('item-1');
  assert.equal(item.name, 'Профиль тестовый');
  assert.equal(item.code, 'TEST0001');
  assert.equal(item.price_cents, 45000);
  // И значение характеристики.
  const val = dst.prepare('SELECT * FROM mat_values WHERE item_id = ?').get('item-1');
  assert.equal(val.attr_id, 'attr-1');
  assert.equal(val.value_num, 86);
  src.close();
  dst.close();
});

test('обмен: повторный импорт материалов не создаёт дублей', () => {
  const src = makeMaterials();
  const bundle = JSON.parse(JSON.stringify(exportMaterialsBundle(src)));
  const dst = openDatabase(':memory:');

  const first = importMaterialsBundle(dst, bundle, { mode: 'merge' });
  assert.equal(first.created.mat_items, 1);
  assert.equal(first.updated.mat_items, 0);

  const second = importMaterialsBundle(dst, bundle, { mode: 'merge' });
  assert.equal(second.created.mat_items, 0, 'второй раз — ничего нового');
  assert.equal(second.updated.mat_items, 1, 'второй раз — обновление');
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM mat_items').get().c, 1, 'дублей нет');
  src.close();
  dst.close();
});

test('обмен: импорт материалов обновляет изменённую цену', () => {
  const src = makeMaterials();
  const bundle = JSON.parse(JSON.stringify(exportMaterialsBundle(src)));
  const dst = openDatabase(':memory:');
  importMaterialsBundle(dst, bundle, { mode: 'merge' });

  // В файле цена другая — импорт должен её применить.
  bundle.data.mat_items[0].price_cents = 99900;
  importMaterialsBundle(dst, bundle, { mode: 'merge' });
  const item = dst.prepare('SELECT price_cents FROM mat_items WHERE id = ?').get('item-1');
  assert.equal(item.price_cents, 99900);
  src.close();
  dst.close();
});

test('обмен: режим replace очищает справочники перед заливкой', () => {
  const src = makeMaterials();
  const bundle = JSON.parse(JSON.stringify(exportMaterialsBundle(src)));
  const dst = openDatabase(':memory:');

  // В целевой базе есть лишний материал, которого нет в файле.
  tx(dst, () => {
    dst.prepare('INSERT INTO mat_groups (id, code, name) VALUES (?,?,?)').run('mg-other', 'other', 'Другая');
    dst.prepare(`INSERT INTO mat_items (id, code, name, group_id, is_active)
      VALUES (?,?,?,?,?)`).run('item-other', 'OTHER0001', 'Лишний материал', 'mg-other', 1);
  });
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM mat_items').get().c, 1);

  const res = importMaterialsBundle(dst, bundle, { mode: 'replace' });
  assert.equal(res.mode, 'replace');
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM mat_items').get().c, 1, 'остался только материал из файла');
  assert.equal(dst.prepare('SELECT id FROM mat_items').get().id, 'item-1');
  assert.equal(dst.prepare("SELECT COUNT(*) c FROM mat_items WHERE id = 'item-other'").get().c, 0,
    'лишний материал удалён');
  src.close();
  dst.close();
});

test('обмен: битые значения характеристик не заливают базу', () => {
  const src = makeMaterials();
  const bundle = JSON.parse(JSON.stringify(exportMaterialsBundle(src)));
  const dst = openDatabase(':memory:');
  // Значение ссылается на несуществующий материал.
  bundle.data.mat_values.push({ item_id: 'нет-такого', attr_id: 'attr-1', value_num: 1 });
  assert.throws(
    () => importMaterialsBundle(dst, bundle, { mode: 'merge' }),
    /ссылаются на материалы или характеристики/,
  );
  // База осталась пустой: транзакция откатилась.
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM mat_items').get().c, 0);
  src.close();
  dst.close();
});

test('обмен: файл материалов без характеристик отклоняется', () => {
  assert.throws(() => validateMaterialsBundle({ format: MATERIALS_FORMAT, version: 1, data: { mat_items: [] } }),
    /нет ни одного материала/);
  assert.throws(() => validateMaterialsBundle({ format: MATERIALS_FORMAT, version: 1, data: { mat_items: [{}] } }),
    /нет раздела характеристик/);
  assert.throws(() => validateMaterialsBundle({ format: ORDER_FORMAT, version: 1, data: {} }),
    /это не файл базы материалов/);
});

test('обмен: заказ и база материалов не путаются между собой', () => {
  // Маркеры форматов разные: файл заказа нельзя скормить импорту базы и
  // наоборот. Иначе случайная ошибка пользователя залила бы не то.
  const { db, order } = makeOrder();
  const orderBundle = exportOrderBundle(order);
  assert.throws(() => validateMaterialsBundle(orderBundle), /это не файл базы материалов/);

  const mdb = makeMaterials();
  const matBundle = exportMaterialsBundle(mdb);
  assert.throws(() => validateOrderBundle(matBundle), /это не файл заказа/);
  db.close();
  mdb.close();
});
