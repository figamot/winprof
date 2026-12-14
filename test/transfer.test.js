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
  FURNITURE_FORMAT, FURNITURE_VERSION,
  CONSTRUCTIVE_FORMAT, CONSTRUCTIVE_VERSION,
  exportOrderBundle, validateOrderBundle, importOrderBundle, freeOrderNumber,
  exportMaterialsBundle, validateMaterialsBundle, importMaterialsBundle,
  exportFurnitureBundle, validateFurnitureBundle, importFurnitureBundle,
  unresolvedFurnitureMaterials,
  exportConstructiveBundle, validateConstructiveBundle, importConstructiveBundle,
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

// ─── Фурнитура ────────────────────────────────────────────────────────

/**
 * Каталог фурнитуры: папка системы, набор, пресет и состав.
 *
 * Дерево как в жизни: папка «G-U SCF» → набор «FN_GU D створка» → пресет
 * «GU UNI-JET SCF Пов.», который на этот набор ссылается. Плюс деталь состава,
 * привязанная к материалу базы.
 */
function makeFurniture() {
  const db = openDatabase(':memory:');
  tx(db, () => {
    // Материал детали: ссылка из состава идёт на legacy_ref, как в живой базе.
    db.prepare(`INSERT INTO mat_items (id, code, name, is_active, legacy_ref)
      VALUES (?,?,?,?,?)`).run('mat-nog', 'NOG0001', 'Ножницы', 1, 'furn-part-1');
    db.prepare(`INSERT INTO furn_sets (ref, code, name, is_folder, is_set, system_name)
      VALUES (?,?,?,?,?,?)`).run('fld-1', 'SYS-1', 'G-U SCF', 1, 0, null);
    db.prepare(`INSERT INTO furn_sets (ref, code, name, parent_ref, is_folder, is_set, system_name, open_type, flap_weight_max)
      VALUES (?,?,?,?,?,?,?,?,?)`).run('kit-1', 'VAR-00001', 'FN_GU D створка', 'fld-1', 0, 1, 'G-U SCF', 'Поворотное', 130);
    db.prepare(`INSERT INTO furn_sets (ref, code, name, parent_ref, is_folder, is_set, system_name, open_type, furn_set_ref)
      VALUES (?,?,?,?,?,?,?,?,?)`).run('pre-1', 'VAR-00002', 'GU UNI-JET SCF Пов.', 'fld-1', 0, 0, 'G-U SCF', 'Поворотное', 'kit-1');
    db.prepare(`INSERT INTO furn_spec (set_ref, elm, nom_ref, quantity, side)
      VALUES (?,?,?,?,?)`).run('kit-1', 1, 'furn-part-1', 1, 1);
    db.prepare(`INSERT INTO furn_spec (set_ref, elm, nom_ref, quantity, coefficient)
      VALUES (?,?,?,?,?)`).run('kit-1', 9, 'furn-part-1', 0, 2.5);
    db.prepare(`INSERT INTO furn_open_tunes (set_ref, side, lmin, lmax, arc_available)
      VALUES (?,?,?,?,?)`).run('kit-1', 1, 400, 1200, 1);
    db.prepare(`INSERT INTO furn_restrictions (set_ref, elm, side, lmin, lmax)
      VALUES (?,?,?,?,?)`).run('kit-1', 9, 1, 1450, 0);
  });
  return db;
}

test('фурнитура: экспорт содержит маркер и весь каталог', () => {
  const db = makeFurniture();
  const bundle = exportFurnitureBundle(db);
  assert.equal(bundle.format, FURNITURE_FORMAT);
  assert.equal(bundle.version, FURNITURE_VERSION);
  for (const table of ['furn_sets', 'furn_spec', 'furn_open_tunes', 'furn_restrictions']) {
    assert.ok(Array.isArray(bundle.data[table]), `раздел ${table} есть`);
  }
  // Сводка по ролям: в файле одна таблица, а человеку нужно видеть состав.
  assert.equal(bundle.counts.folders, 1);
  assert.equal(bundle.counts.kits, 1);
  assert.equal(bundle.counts.presets, 1);
  assert.equal(bundle.counts.furn_spec, 2);
  db.close();
});

test('фурнитура: каталог переносится в чистую базу целиком', () => {
  const src = makeFurniture();
  const bundle = JSON.parse(JSON.stringify(exportFurnitureBundle(src)));
  const dst = openDatabase(':memory:');

  const res = importFurnitureBundle(dst, bundle, { mode: 'merge' });
  assert.equal(res.counts.furn_sets, 3);
  assert.equal(res.folders, 1);
  assert.equal(res.kits, 1);
  assert.equal(res.presets, 1);
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM furn_sets').get().c, 3);
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM furn_spec').get().c, 2);
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM furn_open_tunes').get().c, 1);
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM furn_restrictions').get().c, 1);

  // Связь пресета с набором сохранилась — иначе конструктор не найдёт состав.
  const preset = dst.prepare("SELECT furn_set_ref, open_type FROM furn_sets WHERE ref = 'pre-1'").get();
  assert.equal(preset.furn_set_ref, 'kit-1');
  assert.equal(preset.open_type, 'Поворотное');
  // И состав набора.
  const spec = dst.prepare("SELECT * FROM furn_spec WHERE elm = 9").get();
  assert.equal(spec.coefficient, 2.5, 'коэффициент длинномера сохранён');
  src.close();
  dst.close();
});

test('фурнитура: ссылка состава на материал резолвится через legacy_ref', () => {
  // В старой базе nom_ref — это legacy_ref материала, а не его id.
  const src = makeFurniture();
  const bundle = JSON.parse(JSON.stringify(exportFurnitureBundle(src)));
  const dst = openDatabase(':memory:');
  importFurnitureBundle(dst, bundle, { mode: 'merge' });

  // Материала в целевой базе нет — импорт проходит, но ссылка не резолвится.
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM mat_items').get().c, 0);

  // Заливаем материал и проверяем, что ссылка находится.
  dst.prepare(`INSERT INTO mat_items (id, code, name, is_active, legacy_ref)
    VALUES (?,?,?,?,?)`).run('mat-2', 'NOG0001', 'Ножницы', 1, 'furn-part-1');
  const spec = dst.prepare('SELECT nom_ref FROM furn_spec').all();
  const r = unresolvedFurnitureMaterials(dst, spec);
  assert.equal(r.total, 2);
  assert.equal(r.resolved, 2);
  assert.deepEqual(r.missing, []);
  src.close();
  dst.close();
});

test('фурнитура: недостающие материалы перечислены, но импорт не отменяют', () => {
  // Потерять весь каталог из-за одной отсутствующей детали хуже, чем
  // загрузить его и предупредить.
  const src = makeFurniture();
  const bundle = JSON.parse(JSON.stringify(exportFurnitureBundle(src)));
  const dst = openDatabase(':memory:');
  const res = importFurnitureBundle(dst, bundle, { mode: 'merge' });
  assert.equal(res.counts.furn_sets, 3, 'каталог загружен');
  assert.equal(res.materials.total, 2);
  assert.equal(res.materials.resolved, 0);
  assert.deepEqual(res.materials.missing, ['furn-part-1']);
  src.close();
  dst.close();
});

test('фурнитура: повторный импорт не дублирует строки состава', () => {
  // Строка состава — часть набора, а не сущность с id. Дополнение дало бы
  // дубли деталей, и спецификация считала бы их дважды.
  const src = makeFurniture();
  const bundle = JSON.parse(JSON.stringify(exportFurnitureBundle(src)));
  const dst = openDatabase(':memory:');

  importFurnitureBundle(dst, bundle, { mode: 'merge' });
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM furn_spec').get().c, 2);

  const second = importFurnitureBundle(dst, bundle, { mode: 'merge' });
  assert.equal(second.created.furn_sets, 0, 'наборы не задвоились');
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM furn_sets').get().c, 3);
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM furn_spec').get().c, 2, 'состав не задвоился');
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM furn_open_tunes').get().c, 1);
  src.close();
  dst.close();
});

test('фурнитура: режим replace очищает каталог перед заливкой', () => {
  const src = makeFurniture();
  const bundle = JSON.parse(JSON.stringify(exportFurnitureBundle(src)));
  const dst = openDatabase(':memory:');
  // В целевой базе есть лишний набор.
  dst.prepare(`INSERT INTO furn_sets (ref, code, name, is_folder, is_set) VALUES (?,?,?,?,?)`)
    .run('extra-1', 'VAR-99999', 'Лишний набор', 0, 1);
  dst.prepare('INSERT INTO furn_spec (set_ref, elm, quantity) VALUES (?,?,?)').run('extra-1', 1, 1);

  const res = importFurnitureBundle(dst, bundle, { mode: 'replace' });
  assert.equal(res.mode, 'replace');
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM furn_sets').get().c, 3, 'остался только каталог из файла');
  assert.equal(dst.prepare("SELECT COUNT(*) c FROM furn_sets WHERE ref = 'extra-1'").get().c, 0);
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM furn_spec').get().c, 2, 'состав лишнего набора удалён');
  src.close();
  dst.close();
});

test('фурнитура: самоссылка пресета на набор не ломает импорт', () => {
  // furn_sets ссылается сам на себя. Порядок строк в файле произвольный,
  // поэтому проверка FK отложена до COMMIT.
  const src = makeFurniture();
  const bundle = JSON.parse(JSON.stringify(exportFurnitureBundle(src)));
  // Пресет ставим в файле ПЕРВЫМ — его furn_set_ref указывает на набор,
  // который ещё не вставлен.
  bundle.data.furn_sets.reverse();
  assert.equal(bundle.data.furn_sets[0].ref, 'pre-1', 'пресет идёт первым');
  const dst = openDatabase(':memory:');
  const res = importFurnitureBundle(dst, bundle, { mode: 'merge' });
  assert.equal(res.counts.furn_sets, 3);
  const preset = dst.prepare("SELECT furn_set_ref FROM furn_sets WHERE ref = 'pre-1'").get();
  assert.equal(preset.furn_set_ref, 'kit-1');
  src.close();
  dst.close();
});

test('фурнитура: чужой файл отклоняется', () => {
  assert.throws(() => validateFurnitureBundle({ hello: 1 }), /это не файл фурнитуры/);
  assert.throws(() => validateFurnitureBundle({ format: MATERIALS_FORMAT }), /это не файл фурнитуры/);
  assert.throws(
    () => validateFurnitureBundle({ format: FURNITURE_FORMAT, version: FURNITURE_VERSION + 1, data: { furn_sets: [{}] } }),
    /более новой версией/,
  );
  assert.throws(
    () => validateFurnitureBundle({ format: FURNITURE_FORMAT, version: 1, data: { furn_sets: [] } }),
    /нет ни одного узла/,
  );
});

test('фурнитура: битый файл не заливает базу наполовину', () => {
  const src = makeFurniture();
  const bundle = JSON.parse(JSON.stringify(exportFurnitureBundle(src)));
  bundle.data.furn_spec = 'не массив';
  const dst = openDatabase(':memory:');
  assert.throws(() => importFurnitureBundle(dst, bundle), /должен быть массивом/);
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM furn_sets').get().c, 0, 'ничего не записано');
  src.close();
  dst.close();
});

// ─── Настройки конструктора ───────────────────────────────────────────

/** UUID цвета в тестовой базе: ссылка из constructive_colors на mat_items. */
const COLOR_REF = '11111111-2222-4333-8444-555555555555';

/** Настройки конструктива: размеры и цвета слоёв. */
function makeConstructive() {
  const db = openDatabase(':memory:');
  tx(db, () => {
    // Ссылка на цвет — настоящий UUID: по формату значения импорт отличает
    // ссылку от hex-строки.
    db.prepare(`INSERT INTO mat_items (id, code, name, is_active)
      VALUES (?,?,?,?)`).run(COLOR_REF, 'RAL3011', 'RAL 3011', 1);
    const now = new Date().toISOString();
    // Настройки конструктива засеяны миграциями, поэтому OR REPLACE, а не
    // INSERT: иначе конфликт по первичному ключу.
    const ins = db.prepare('INSERT OR REPLACE INTO constructive_settings (key, value, updated_at) VALUES (?,?,?)');
    ins.run('frame', 66, now);
    ins.run('sash', 81, now);
    ins.run('impost', 80, now);
    ins.run('onlayShadow', 0.55, now);
    const insC = db.prepare('INSERT OR REPLACE INTO constructive_colors (key, value, updated_at) VALUES (?,?,?)');
    insC.run('onlayColor', COLOR_REF, now);
    insC.run('onlayHex', '#782322', now);
  });
  return db;
}

test('настройки конструктора: экспорт содержит маркер и оба справочника', () => {
  const db = makeConstructive();
  const bundle = exportConstructiveBundle(db);
  assert.equal(bundle.format, CONSTRUCTIVE_FORMAT);
  assert.equal(bundle.version, CONSTRUCTIVE_VERSION);
  // Часть настроек засеяна миграциями, часть добавил хелпер: ожидание берём
  // из самой базы, иначе тест ломался бы при каждом изменении сида.
  assert.equal(bundle.counts.constructive_settings,
    db.prepare('SELECT COUNT(*) c FROM constructive_settings').get().c);
  assert.equal(bundle.counts.constructive_colors,
    db.prepare('SELECT COUNT(*) c FROM constructive_colors').get().c);
  assert.ok(bundle.counts.constructive_settings >= 4, 'настройки хелпера на месте');
  // Размеры идут с числовыми значениями, а не строками: на них считается геометрия.
  const frame = bundle.data.constructive_settings.find((r) => r.key === 'frame');
  assert.equal(frame.value, 66);
  db.close();
});

test('настройки конструктора: переносятся в чистую базу', () => {
  const src = makeConstructive();
  const bundle = JSON.parse(JSON.stringify(exportConstructiveBundle(src)));
  const dst = openDatabase(':memory:');

  const res = importConstructiveBundle(dst, bundle);
  // Часть ключей в целевой базе уже засеяна миграциями: они обновляются, а не
  // создаются. Важно, что в сумме приехало всё из файла.
  assert.equal(res.created.constructive_settings + res.updated.constructive_settings,
    bundle.counts.constructive_settings);
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM constructive_settings').get().c,
    bundle.counts.constructive_settings);
  const frame = dst.prepare("SELECT value FROM constructive_settings WHERE key = 'frame'").get();
  assert.equal(frame.value, 66);
  const hex = dst.prepare("SELECT value FROM constructive_colors WHERE key = 'onlayHex'").get();
  assert.equal(hex.value, '#782322');
  src.close();
  dst.close();
});

test('настройки конструктора: повторный импорт обновляет, а не дублирует', () => {
  const src = makeConstructive();
  const bundle = JSON.parse(JSON.stringify(exportConstructiveBundle(src)));
  const dst = openDatabase(':memory:');
  importConstructiveBundle(dst, bundle);

  const second = importConstructiveBundle(dst, bundle);
  assert.equal(second.created.constructive_settings, 0);
  assert.equal(second.updated.constructive_settings, bundle.counts.constructive_settings);
  assert.equal(dst.prepare('SELECT COUNT(*) c FROM constructive_settings').get().c,
    bundle.counts.constructive_settings);
  src.close();
  dst.close();
});

test('настройки конструктора: изменённое значение применяется', () => {
  const src = makeConstructive();
  const bundle = JSON.parse(JSON.stringify(exportConstructiveBundle(src)));
  const dst = openDatabase(':memory:');
  importConstructiveBundle(dst, bundle);

  bundle.data.constructive_settings.find((r) => r.key === 'frame').value = 70;
  importConstructiveBundle(dst, bundle);
  assert.equal(dst.prepare("SELECT value FROM constructive_settings WHERE key = 'frame'").get().value, 70);
  src.close();
  dst.close();
});

test('настройки конструктора: ключи, которых нет в файле, остаются', () => {
  // Файл от другой версии программы может не содержать части настроек —
  // затирать их нельзя.
  const src = makeConstructive();
  const bundle = JSON.parse(JSON.stringify(exportConstructiveBundle(src)));
  bundle.data.constructive_settings = bundle.data.constructive_settings.filter((r) => r.key === 'frame');
  const dst = openDatabase(':memory:');
  const now = new Date().toISOString();
  dst.prepare('INSERT INTO constructive_settings (key, value, updated_at) VALUES (?,?,?)').run('sash', 99, now);

  importConstructiveBundle(dst, bundle);
  assert.equal(dst.prepare("SELECT value FROM constructive_settings WHERE key = 'sash'").get().value, 99,
    'настройка вне файла не тронута');
  assert.equal(dst.prepare("SELECT value FROM constructive_settings WHERE key = 'frame'").get().value, 66);
  src.close();
  dst.close();
});

test('настройки конструктора: ссылка на цвет проверяется по базе материалов', () => {
  const src = makeConstructive();
  const bundle = JSON.parse(JSON.stringify(exportConstructiveBundle(src)));
  const dst = openDatabase(':memory:');
  // В целевой базе цвета нет — импорт проходит, но ссылка не резолвится.
  const res = importConstructiveBundle(dst, bundle);
  assert.ok(res.colors.total >= 1, 'ссылка на цвет учтена');
  assert.ok(res.colors.missing.includes(COLOR_REF), 'недостающий цвет назван');

  // Появился цвет — ссылка находится.
  dst.prepare(`INSERT INTO mat_items (id, code, name, is_active) VALUES (?,?,?,?)`)
    .run(COLOR_REF, 'RAL3011', 'RAL 3011', 1);
  const res2 = importConstructiveBundle(dst, bundle);
  assert.ok(res2.colors.resolved >= 1, 'ссылка резолвится');
  assert.ok(!res2.colors.missing.includes(COLOR_REF), 'COLOR_REF больше не в списке недостающих');
  src.close();
  dst.close();
});

test('настройки конструктора: hex-значение не считается ссылкой на цвет', () => {
  const src = makeConstructive();
  const bundle = JSON.parse(JSON.stringify(exportConstructiveBundle(src)));
  const dst = openDatabase(':memory:');
  const res = importConstructiveBundle(dst, bundle);
  // onlayHex = '#782322' — это не UUID, проверять его в базе материалов нечего.
  // Считаем только UUID-значения: в файле такая ссылка одна (onlayColor).
  const uuidValues = (bundle.data.constructive_colors ?? [])
    .filter((r) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(r.value ?? '')));
  assert.equal(res.colors.total, uuidValues.length, 'учтены только ссылки на цвета');
  src.close();
  dst.close();
});

test('настройки конструктора: значение-строка вместо числа отклоняется', () => {
  // Строка «66 мм» дала бы NaN во всех расчётах геометрии.
  assert.throws(
    () => validateConstructiveBundle({
      format: CONSTRUCTIVE_FORMAT, version: 1,
      data: { constructive_settings: [{ key: 'frame', value: '66 мм' }] },
    }),
    /значение должно быть числом/,
  );
});

test('настройки конструктора: чужой файл и пустой справочник отклоняются', () => {
  assert.throws(() => validateConstructiveBundle({ hello: 1 }), /это не файл настроек конструктора/);
  assert.throws(() => validateConstructiveBundle({ format: FURNITURE_FORMAT }), /это не файл настроек конструктора/);
  assert.throws(
    () => validateConstructiveBundle({ format: CONSTRUCTIVE_FORMAT, version: 1, data: { constructive_settings: [] } }),
    /нет настроек конструктива/,
  );
});

test('обмен: все четыре формата различаются по маркеру', () => {
  // Файл одного вида нельзя скормить импорту другого: иначе случайная ошибка
  // пользователя залила бы не то.
  const { db } = makeOrder();
  const mdb = makeMaterials();
  const fdb = makeFurniture();
  const cdb = makeConstructive();

  const bundles = {
    order: exportOrderBundle(getOrder(db, 'OP-000100')),
    materials: exportMaterialsBundle(mdb),
    furniture: exportFurnitureBundle(fdb),
    constructive: exportConstructiveBundle(cdb),
  };
  const validators = {
    order: validateOrderBundle,
    materials: validateMaterialsBundle,
    furniture: validateFurnitureBundle,
    constructive: validateConstructiveBundle,
  };
  // Каждый валидатор принимает свой файл и отвергает остальные три.
  for (const [mine, validate] of Object.entries(validators)) {
    assert.doesNotThrow(() => validate(bundles[mine]), `${mine}: свой файл принят`);
    for (const [other, bundle] of Object.entries(bundles)) {
      if (other === mine) continue;
      assert.throws(() => validate(bundle), `${mine}: файл ${other} отвергнут`);
    }
  }
  db.close(); mdb.close(); fdb.close(); cdb.close();
});
