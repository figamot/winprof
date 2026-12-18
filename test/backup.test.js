/**
 * Единый импорт/экспорт: один файл, разделы галочками.
 *
 * Проверяем то, ради чего он делается — перенос производства на новый
 * сервер одной операцией, — и то, что легко сломать:
 *   1. В файл едут только отмеченные разделы; «Всё» — все.
 *   2. Фото материалов переносятся вместе с материалами (base64 → байты).
 *   3. Материалы и цвета не стирают друг друга: это одна таблица mat_items,
 *      разделённая по группе mg-colors.
 *   4. Раздел проверяется ДО записи: ошибка в последнем не оставляет базу
 *      наполовину залитой.
 *   5. Порядок импорта — по зависимостям: характеристики, материалы, цвета,
 *      системы, конструктив, фурнитура, заказы.
 *   6. Заказы переносятся ВСЕ, включая архивные; при «дополнить» занятый
 *      номер пропускается, при «заменить» — заказ заменяется целиком.
 *   7. Сводка для меню считает то же, что уедет в файл.
 *   8. Единый файл защищён ролью администратора; картинки в нём есть.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

import { createServer } from '../src/app/server.js';
import { createUser } from '../src/auth/auth.js';
import {
  openDatabase, tx, getOrder, createOrder, addOrderItem, recalcOrderTotal, createSpecRule,
} from '../src/store/db.js';
import * as store from '../src/store/db.js';
import {
  BACKUP_FORMAT, BACKUP_VERSION, BACKUP_SECTIONS, BACKUP_SECTION_IDS, BACKUP_IMPORT_ORDER,
  exportBackupBundle, validateBackupBundle, importBackupBundle, backupSummary,
  normalizeBackupSections, exportMaterialsBundle, importMaterialsBundle,
  exportOrdersBundle, validateOrdersBundle, importOrdersBundle,
  exportCharacteristicsBundle, validateCharacteristicsBundle, importCharacteristicsBundle,
  exportSystemsBundle, importSystemsBundle,
  exportTemplatesBundle, validateTemplatesBundle, importTemplatesBundle,
  MATERIALS_FORMAT, MATERIALS_VERSION, ORDERS_FORMAT, CHARACTERISTICS_FORMAT, SYSTEMS_FORMAT,
  TEMPLATES_FORMAT,
} from '../src/store/transfer.js';
import { createTemplate, listTemplates } from '../src/store/templates.js';
import { addPhoto } from '../src/store/photos.js';
import { createSystem, saveConstructive, getConstructive } from '../src/store/systems.js';
import { createItem } from '../src/store/materials.js';

/** PNG 1×1 — настоящий файл, чтобы проверка сигнатуры его приняла. */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** База без засеянной системы: она мешает считать созданные. */
function blankDb() {
  const db = openDatabase(':memory:');
  db.exec('DELETE FROM system_items');
  db.exec('DELETE FROM system_furniture');
  db.exec('DELETE FROM constructive_settings');
  db.exec('DELETE FROM constructive_colors');
  db.exec('DELETE FROM systems');
  return db;
}

/**
 * База со всем понемногу: материалы (с фото), цвета, характеристика,
 * система с настройками, фурнитура, заказ.
 */
function seedFull() {
  const db = blankDb();
  const now = new Date().toISOString();
  tx(db, () => {
    db.prepare('INSERT INTO mat_groups (id, code, name, sorting) VALUES (?,?,?,?)')
      .run('mg-test', 'test', 'Тестовая группа', 10);
    db.prepare('INSERT INTO mat_attr_groups (id, name, name_norm, sorting) VALUES (?,?,?,?)')
      .run('grp-test', 'Тест', 'тест', 10);
    db.prepare(`INSERT INTO mat_attrs (id, code, name, name_norm, group_id, value_type, unit)
      VALUES (?,?,?,?,?,?,?)`).run('attr-1', 'shirina', 'Ширина', 'ширина', 'grp-test', 'number', 'mm');

    // Материал
    db.prepare(`INSERT INTO mat_items (id, code, name, group_id, unit, price_cents, price_unit, is_active)
      VALUES (?,?,?,?,?,?,?,?)`).run('item-1', 'TEST0001', 'Профиль тестовый', 'mg-test', 'mp', 45000, 'mp', 1);
    db.prepare('INSERT INTO mat_values (item_id, attr_id, value_num) VALUES (?,?,?)')
      .run('item-1', 'attr-1', 86);
    // Цвет: та же таблица mat_items, но группа mg-colors.
    db.prepare(`INSERT INTO mat_items (id, code, name, group_id, unit, price_cents, price_unit, is_active)
      VALUES (?,?,?,?,?,?,?,?)`).run('color-1', 'RAL1001', 'RAL 1001 бежевый', 'mg-colors', 'pcs', 1000, 'pcs', 1);
  });

  // Фото материала — через хранилище, чтобы проверить настоящий путь.
  const photo = addPhoto(db, 'item-1', {
    data: PNG_1X1.toString('base64'), name: 'profile.png', width: 1, height: 1,
  }, { createdBy: 'admin' });
  assert.equal(photo.ok, true, photo.error);

  // Система с настройками
  createSystem(db, { id: 'sys-a', name: 'Система А', sorting: 10 });
  saveConstructive(db, 'sys-a', {
    values: { frame: 66 },
    colors: { frame: '#ffffff' },
    labels: { frame: 'Ширина рамы', group_frameSash: 'Рама и створка' },
  });
  // Материал привязан к системе (после её создания: внешний ключ).
  db.prepare('INSERT OR IGNORE INTO system_items (system_id, item_id) VALUES (?,?)').run('sys-a', 'item-1');

  // Спецификация элемента — часть системы: правило привязано к её материалу.
  createSpecRule(db, {
    elmType: 'Рама', nom: 'item-1', materialId: 'item-1', name: 'Уплотнитель',
    unit: 'mp', priceCents: 1700, rule: 'length', factor: 1.05,
    scope: 'all', systemId: 'sys-a',
  });

  // Фурнитура
  db.prepare(`INSERT INTO furn_sets (ref, name, is_folder, updated_at) VALUES (?,?,?,?)`)
    .run('furn-set-1', 'Набор', 0, now);
  db.prepare('INSERT INTO system_furniture (system_id, set_ref) VALUES (?,?)').run('sys-a', 'furn-set-1');

  // Заказ с одной позицией
  const oid = createOrder(db, { number: 'OP-000100', customer: 'ООО «Тест»', note: 'обмен', total: 0 });
  addOrderItem(db, oid, {
    productId: null, name: 'Окно', width: 1200, height: 1400, quantity: 1,
    unitPrice: 100000, total: 100000, spec: { lines: [], totals: [] },
  });
  recalcOrderTotal(db, oid);

  // Шаблон изделия: схема минимальная, но настоящая — экспорт и импорт
  // должны переносить её целиком.
  const tpl = createTemplate(db, {
    name: 'Шаблон окна',
    system: 'sys-a',
    payload: {
      system: 'sys-a', width: 1200, height: 1400,
      schema: { width: 1200, height: 1400, constructions: [{ cnstr: 1, parent: 0, kind: 0, x: 1200, y: 1400 }], coordinates: [] },
      colors: { inside: { ref: 'color-1' }, outside: { ref: 'color-1' } },
      constructive: { frame: 66 },
    },
    actor: 'admin',
  });
  assert.equal(tpl.ok, true, tpl.error);
  return db;
}

// ─── Разделы и выбор ───────────────────────────────────────────────────

test('обмен: разделы меню — восемь, и все известны импорту', () => {
  assert.deepEqual(
    BACKUP_SECTION_IDS,
    ['materials', 'furniture', 'colors', 'characteristics', 'systems', 'orders', 'templates', 'constructive'],
  );
  // Каждый раздел меню должен быть в порядке импорта: иначе галочка есть, а
  // импорт её молча пропустит.
  for (const id of BACKUP_SECTION_IDS) {
    assert.ok(BACKUP_IMPORT_ORDER.includes(id), `раздел ${id} есть в порядке импорта`);
  }
  assert.equal(BACKUP_IMPORT_ORDER.length, BACKUP_SECTION_IDS.length, 'лишних разделов в порядке нет');
});

test('обмен: выбор разделов понимает список, строку и «всё»', () => {
  assert.equal(normalizeBackupSections(undefined), null, 'без параметра — всё');
  assert.equal(normalizeBackupSections(null), null);
  assert.equal(normalizeBackupSections([]), null);
  assert.equal(normalizeBackupSections('all'), null);

  const s1 = normalizeBackupSections(['materials', 'orders']);
  assert.equal(s1.size, 2);
  assert.ok(s1.has('materials') && s1.has('orders'));

  const s2 = normalizeBackupSections('materials,colors');
  assert.equal(s2.size, 2);

  // Неизвестные идентификаторы отбрасываются, а не ломают разбор.
  const s3 = normalizeBackupSections(['materials', 'нет-такого']);
  assert.equal(s3.size, 1);
  assert.ok(s3.has('materials'));

  // Только неизвестные — как «всё»: иначе экспорт молча стал бы пустым.
  assert.equal(normalizeBackupSections(['нет-такого']), null);
});

// ─── Экспорт ───────────────────────────────────────────────────────────

test('обмен: экспорт всех разделов содержит маркер и восемь разделов', () => {
  const db = seedFull();
  const b = exportBackupBundle(db);
  assert.equal(b.format, BACKUP_FORMAT);
  assert.equal(b.version, BACKUP_VERSION);
  assert.deepEqual(b.sections, BACKUP_SECTION_IDS);
  for (const id of BACKUP_SECTION_IDS) {
    assert.ok(b.data[id], `раздел ${id} в файле`);
    assert.ok(b.counts[id], `счётчик ${id} в файле`);
  }
  db.close();
});

test('обмен: в файл едут только отмеченные разделы', () => {
  const db = seedFull();
  const b = exportBackupBundle(db, { sections: ['materials', 'orders'] });
  assert.deepEqual(b.sections, ['materials', 'orders']);
  assert.ok(b.data.materials, 'материалы есть');
  assert.ok(b.data.orders, 'заказы есть');
  assert.equal(b.data.furniture, undefined, 'фурнитуры нет');
  assert.equal(b.data.colors, undefined, 'цветов нет');
  assert.equal(b.data.systems, undefined, 'систем нет');
  db.close();
});

test('обмен: цвета не попадают в раздел «Материалы» и наоборот', () => {
  // Материалы и цвета — одна таблица mat_items, разделённая по группе.
  // Без фильтра «Материалы» утащили бы цвета, и галочка «Цвета» ничего бы
  // не решала, а при импорте материалы затирали бы цвета.
  const db = seedFull();
  const b = exportBackupBundle(db);
  const matIds = b.data.materials.data.mat_items.map((r) => r.id);
  const colorIds = b.data.colors.data.mat_items.map((r) => r.id);
  assert.ok(matIds.includes('item-1'), 'материал в своём разделе');
  assert.ok(!matIds.includes('color-1'), 'цвета в материалах нет');
  assert.ok(colorIds.includes('color-1'), 'цвет в своём разделе');
  assert.ok(!colorIds.includes('item-1'), 'материала в цветах нет');
  db.close();
});

test('обмен: в файл едут фотографии материалов', () => {
  // Без фото материал переносится, а картинка — нет, и заметить это можно
  // только открыв карточку.
  const db = seedFull();
  const b = exportBackupBundle(db, { sections: ['materials'] });
  const photos = b.data.materials.data.mat_item_photos;
  assert.equal(photos.length, 1, 'фото в файле');
  assert.equal(photos[0].encoding, 'base64', 'байты закодированы в base64');
  assert.equal(photos[0].item_id, 'item-1');
  assert.ok(typeof photos[0].data === 'string' && photos[0].data.length > 10);
  // Декодируется обратно в тот же PNG.
  assert.deepEqual(Buffer.from(photos[0].data, 'base64'), PNG_1X1);
  db.close();
});

test('обмен: шаблоны едут в файл и возвращаются', () => {
  const db = seedFull();
  const b = exportBackupBundle(db);
  assert.ok(b.data.templates, 'раздел шаблонов в файле');
  assert.equal(b.counts.templates.templates, 1, 'один шаблон');
  const one = b.data.templates.data.templates[0];
  assert.equal(one.name, 'Шаблон окна');
  assert.equal(one.system, 'sys-a');
  assert.ok(Array.isArray(one.payload.schema.constructions), 'схема шаблона в файле');
  assert.ok(one.uid, 'uid шаблона сохраняется');

  // Импорт в чистую базу: шаблон появляется со схемой и настройками.
  const target = blankDb();
  const r = importTemplatesBundle(target, b.data.templates);
  assert.equal(r.created, 1);
  assert.equal(r.updated, 0);
  const list = listTemplates(target);
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'Шаблон окна');
  const full = target.prepare('SELECT payload_json FROM templates').get();
  const payload = JSON.parse(full.payload_json);
  assert.equal(payload.constructive.frame, 66, 'настройки конструктива перенеслись');
  assert.equal(payload.colors.inside.ref, 'color-1', 'цвета перенеслись');

  // Повторный импорт — обновление по uid, а не копия.
  const again = importTemplatesBundle(target, b.data.templates);
  assert.equal(again.created, 0);
  assert.equal(again.updated, 1);
  assert.equal(listTemplates(target).length, 1, 'копия не появилась');

  // Режим replace удаляет шаблоны, которых нет в файле.
  createTemplate(target, {
    name: 'Лишний',
    payload: { schema: { constructions: [{ cnstr: 1, parent: 0, kind: 0, x: 100, y: 100 }], width: 100, height: 100 } },
  });
  assert.equal(listTemplates(target).length, 2);
  const replaced = importTemplatesBundle(target, b.data.templates, { mode: 'replace' });
  assert.equal(replaced.removed, 1, 'лишний шаблон убран');
  assert.equal(listTemplates(target).length, 1);

  const summary = backupSummary(db);
  assert.equal(summary.templates.templates, 1, 'сводка считает шаблоны');
  target.close();
  db.close();
});

test('обмен: битый файл шаблонов отвергается до записи', () => {
  const db = blankDb();
  assert.throws(() => validateTemplatesBundle({ format: 'чужой', version: 1, data: { templates: [] } }),
    /не файл шаблонов/);
  assert.throws(() => validateTemplatesBundle({
    format: TEMPLATES_FORMAT, version: 1, data: { templates: [{ name: 'Без схемы', payload: {} }] },
  }), /нет схемы изделия/);
  assert.throws(() => importTemplatesBundle(db, {
    format: TEMPLATES_FORMAT, version: 1, data: { templates: [{ name: 'Пусто', payload: {} }] },
  }), /нет схемы изделия/);
  assert.equal(listTemplates(db).length, 0, 'в базу ничего не попало');
  db.close();
});

test('обмен: сводка для меню считает то же, что уедет в файл', () => {
  const db = seedFull();
  const s = backupSummary(db);
  const b = exportBackupBundle(db);

  assert.equal(s.materials.items, b.data.materials.data.mat_items.length);
  assert.equal(s.materials.photos, b.data.materials.data.mat_item_photos.length);
  assert.equal(s.colors.items, b.data.colors.data.mat_items.length);
  assert.equal(s.characteristics.attrs, b.data.characteristics.data.mat_attrs.length);
  assert.equal(s.systems.systems, b.data.systems.data.systems.length);
  assert.equal(s.systems.rules, b.data.systems.data.spec_rules.length, 'правила спецификаций считаются');
  assert.equal(s.furniture.sets, b.data.furniture.data.furn_sets.length);
  assert.equal(s.orders.orders, b.data.orders.data.orders.length);
  assert.equal(s.orders.items, b.data.orders.counts.items);
  assert.equal(s.constructive.settings, b.data.constructive.data.constructive_settings.length);
  db.close();
});

// ─── Импорт ────────────────────────────────────────────────────────────

test('обмен: полный файл переносится в чистую базу целиком', () => {
  const src = seedFull();
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src)));
  const dst = openDatabase(':memory:');
  const res = importBackupBundle(dst, bundle, store, { mode: 'replace' });

  assert.deepEqual(res.sections.slice().sort(), BACKUP_SECTION_IDS.slice().sort());
  for (const id of BACKUP_SECTION_IDS) assert.ok(res.imported[id], `раздел ${id} импортирован`);

  assert.equal(dst.prepare('SELECT COUNT(*) AS n FROM mat_items').get().n, 2, 'материал и цвет');
  assert.equal(dst.prepare('SELECT COUNT(*) AS n FROM mat_item_photos').get().n, 1, 'фото');
  assert.deepEqual(
    Buffer.from(dst.prepare('SELECT data FROM mat_item_photos').get().data),
    PNG_1X1,
    'байты фото совпали',
  );
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM mat_attrs WHERE id = 'attr-1'").get().n, 1);
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM mat_values WHERE item_id = 'item-1'").get().n, 1);
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM systems WHERE id = 'sys-a'").get().n, 1);
  assert.equal(getConstructive(dst, 'sys-a').values.frame, 66, 'настройка системы');
  assert.equal(getConstructive(dst, 'sys-a').labels.frame, 'Ширина рамы', 'название настройки перенеслось');
  assert.equal(getConstructive(dst, 'sys-a').labels.group_frameSash, 'Рама и створка', 'название раздела перенеслось');
  // Спецификация элемента приехала вместе с системой и осталась за ней.
  const rules = dst.prepare("SELECT * FROM spec_rules WHERE system_id = 'sys-a'").all();
  assert.equal(rules.length, 1, 'правило спецификации в системе');
  assert.equal(rules[0].name, 'Уплотнитель');
  assert.equal(rules[0].factor, 1.05);
  assert.equal(rules[0].elm_type, 'Рама');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM furn_sets WHERE ref = 'furn-set-1'").get().n, 1);
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM system_furniture WHERE set_ref = 'furn-set-1'").get().n, 1);
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM orders WHERE number = 'OP-000100'").get().n, 1);
  assert.equal(dst.prepare('SELECT COUNT(*) AS n FROM order_item').get().n, 1);
  src.close();
  dst.close();
});

test('обмен: порядок импорта — по зависимостям', () => {
  // Связи систем с материалами и фурнитурой разрешаются, только если
  // справочники уже в базе. Нарушь порядок — связи пропадут.
  const idx = (id) => BACKUP_IMPORT_ORDER.indexOf(id);
  assert.ok(idx('characteristics') < idx('materials'), 'характеристики раньше материалов');
  assert.ok(idx('materials') < idx('systems'), 'материалы раньше систем');
  assert.ok(idx('colors') < idx('systems'), 'цвета раньше систем');
  assert.ok(idx('furniture') < idx('orders'), 'фурнитура раньше заказов');
  assert.ok(idx('systems') < idx('constructive'), 'системы раньше конструктива');
});

test('обмен: в чистую базу приходят все связи, а не половина', () => {
  // Главная проверка переноса: если порядок разделов неверен, системы
  // приедут с пустым каталогом, и это заметят только в конструкторе.
  const src = seedFull();
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src)));
  const dst = openDatabase(':memory:');
  importBackupBundle(dst, bundle, store, { mode: 'replace' });

  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM system_items WHERE item_id = 'item-1'").get().n, 1,
    'связь материала с системой');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM system_furniture WHERE set_ref = 'furn-set-1'").get().n, 1,
    'связь фурнитуры с системой');
  // У системы её материал (item-1) и общий цвет (color-1): цвета — общая
  // палитра производства, новая система получает их сразу. Чужих связей нет.
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM system_items WHERE system_id = 'sys-a'").get().n, 2,
    'у системы её материал и цвет');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM system_items WHERE system_id = 'sys-a' AND item_id = 'color-1'").get().n, 1,
    'цвет приходит к системе');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM system_items WHERE system_id = 'sys-a' AND item_id = 'item-1'").get().n, 1,
    'материал приходит к системе');
  src.close();
  dst.close();
});

test('обмен: «дополнить» не стирает разделы, которых нет в файле', () => {
  const src = seedFull();
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src, { sections: ['materials'] })));
  src.close();

  const dst = openDatabase(':memory:');
  // В целевой базе есть свой материал и свой цвет.
  tx(dst, () => {
    dst.prepare('INSERT INTO mat_groups (id, code, name) VALUES (?,?,?)').run('mg-other', 'other', 'Другая');
    dst.prepare(`INSERT INTO mat_items (id, code, name, group_id, is_active) VALUES (?,?,?,?,?)`)
      .run('item-other', 'OTHER0001', 'Свой материал', 'mg-other', 1);
    dst.prepare(`INSERT INTO mat_items (id, code, name, group_id, is_active) VALUES (?,?,?,?,?)`)
      .run('color-own', 'RAL9999', 'Свой цвет', 'mg-colors', 1);
  });

  importBackupBundle(dst, bundle, store, { mode: 'merge' });
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM mat_items WHERE id = 'item-other'").get().n, 1,
    'свой материал остался');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM mat_items WHERE id = 'color-own'").get().n, 1,
    'свой цвет остался');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM mat_items WHERE id = 'item-1'").get().n, 1,
    'материал из файла добавился');
  dst.close();
});

test('обмен: «заменить» снимает только отмеченные разделы', () => {
  // Ключевое свойство: замена одного раздела не должна сносить соседние —
  // иначе «заменить материалы» уничтожило бы цвета и системы.
  const src = seedFull();
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src, { sections: ['materials'] })));
  src.close();

  const dst = openDatabase(':memory:');
  tx(dst, () => {
    dst.prepare('INSERT INTO mat_groups (id, code, name) VALUES (?,?,?)').run('mg-other', 'other', 'Другая');
    dst.prepare(`INSERT INTO mat_items (id, code, name, group_id, is_active) VALUES (?,?,?,?,?)`)
      .run('item-other', 'OTHER0001', 'Лишний материал', 'mg-other', 1);
    // Цвет — тоже mat_items, но другая группа: он не должен пострадать.
    dst.prepare(`INSERT INTO mat_items (id, code, name, group_id, is_active) VALUES (?,?,?,?,?)`)
      .run('color-own', 'RAL9999', 'Свой цвет', 'mg-colors', 1);
    // Система с настройками — тоже не должна пострадать.
    dst.prepare(`INSERT INTO systems (id, name, sorting, created_at, updated_at)
      VALUES (?,?,?,?,?)`).run('sys-own', 'Своя система', 1, new Date().toISOString(), new Date().toISOString());
    dst.prepare(`INSERT INTO constructive_settings (system_id, key, value, updated_at)
      VALUES (?,?,?,?)`).run('sys-own', 'frame', 55, new Date().toISOString());
  });

  const res = importBackupBundle(dst, bundle, store, { mode: 'replace' });
  assert.deepEqual(res.sections, ['materials']);
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM mat_items WHERE id = 'item-other'").get().n, 0,
    'лишний материал удалён');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM mat_items WHERE id = 'color-own'").get().n, 1,
    'цвет не тронут — он в другом разделе');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM systems WHERE id = 'sys-own'").get().n, 1,
    'система не тронута');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM constructive_settings WHERE system_id = 'sys-own'").get().n, 1,
    'настройки системы не тронуты');
  dst.close();
});

test('обмен: «заменить цвета» не сносит материалы', () => {
  const src = seedFull();
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src, { sections: ['colors'] })));
  src.close();

  const dst = openDatabase(':memory:');
  tx(dst, () => {
    dst.prepare('INSERT INTO mat_groups (id, code, name) VALUES (?,?,?)').run('mg-other', 'other', 'Другая');
    dst.prepare(`INSERT INTO mat_items (id, code, name, group_id, is_active) VALUES (?,?,?,?,?)`)
      .run('item-other', 'OTHER0001', 'Свой материал', 'mg-other', 1);
    dst.prepare(`INSERT INTO mat_items (id, code, name, group_id, is_active) VALUES (?,?,?,?,?)`)
      .run('color-own', 'RAL9999', 'Лишний цвет', 'mg-colors', 1);
  });

  importBackupBundle(dst, bundle, store, { mode: 'replace' });
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM mat_items WHERE id = 'item-other'").get().n, 1,
    'материал остался');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM mat_items WHERE id = 'color-own'").get().n, 0,
    'лишний цвет удалён');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM mat_items WHERE id = 'color-1'").get().n, 1,
    'цвет из файла пришёл');
  dst.close();
});

test('обмен: битый раздел в середине файла не заливает базу наполовину', () => {
  // Проверяем ВСЕ выбранные разделы до первой записи.
  const src = seedFull();
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src)));
  src.close();

  // Материалы в порядке, а вот фурнитура испорчена: убираем furn_sets.
  const bad = JSON.parse(JSON.stringify(bundle));
  bad.data.furniture.data.furn_sets = [];

  const dst = openDatabase(':memory:');
  const before = dst.prepare('SELECT COUNT(*) AS n FROM mat_items').get().n;
  assert.throws(() => importBackupBundle(dst, bad, store, { mode: 'merge' }), /нет ни одного узла каталога фурнитуры/);
  assert.equal(dst.prepare('SELECT COUNT(*) AS n FROM mat_items').get().n, before,
    'материалы не записались — проверка прошла до записи');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM systems WHERE id = 'sys-a'").get().n, 0,
    'системы не записались');
  dst.close();
});

test('обмен: отметка «заказы» не импортирует материалы', () => {
  const src = seedFull();
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src)));
  src.close();

  const dst = openDatabase(':memory:');
  const res = importBackupBundle(dst, bundle, store, { sections: ['orders'], mode: 'merge' });
  assert.deepEqual(res.sections, ['orders']);
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM orders WHERE number = 'OP-000100'").get().n, 1, 'заказ пришёл');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM mat_items WHERE id = 'item-1'").get().n, 0,
    'материал не пришёл');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM systems WHERE id = 'sys-a'").get().n, 0, 'система не пришла');
  dst.close();
});

test('обмен: в файле нет отмеченных разделов — понятная ошибка', () => {
  const src = seedFull();
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src, { sections: ['materials'] })));
  src.close();

  const dst = openDatabase(':memory:');
  assert.throws(
    () => importBackupBundle(dst, bundle, store, { sections: ['orders'] }),
    /нет выбранных разделов/,
  );
  dst.close();
});

test('обмен: чужой файл отклоняется', () => {
  const db = openDatabase(':memory:');
  assert.throws(() => validateBackupBundle(null), /пуст/);
  assert.throws(
    () => validateBackupBundle({ format: MATERIALS_FORMAT, version: 1, data: {} }),
    /не файл обмена/,
  );
  assert.throws(() => validateBackupBundle({ format: BACKUP_FORMAT, version: BACKUP_VERSION + 1, data: {} }),
    /более новой версией/);
  assert.throws(() => validateBackupBundle({ format: BACKUP_FORMAT, version: 1, data: {} }),
    /нет ни одного раздела/);
  db.close();
});

test('обмен: повторный импорт не плодит дублей', () => {
  const src = seedFull();
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src)));
  src.close();

  const dst = openDatabase(':memory:');
  importBackupBundle(dst, bundle, store, { mode: 'replace' });
  const first = {
    items: dst.prepare('SELECT COUNT(*) AS n FROM mat_items').get().n,
    photos: dst.prepare('SELECT COUNT(*) AS n FROM mat_item_photos').get().n,
    orders: dst.prepare('SELECT COUNT(*) AS n FROM orders').get().n,
    systemItems: dst.prepare('SELECT COUNT(*) AS n FROM system_items').get().n,
    specRules: dst.prepare('SELECT COUNT(*) AS n FROM spec_rules').get().n,
  };
  importBackupBundle(dst, bundle, store, { mode: 'replace' });
  const second = {
    items: dst.prepare('SELECT COUNT(*) AS n FROM mat_items').get().n,
    photos: dst.prepare('SELECT COUNT(*) AS n FROM mat_item_photos').get().n,
    orders: dst.prepare('SELECT COUNT(*) AS n FROM orders').get().n,
    systemItems: dst.prepare('SELECT COUNT(*) AS n FROM system_items').get().n,
    specRules: dst.prepare('SELECT COUNT(*) AS n FROM spec_rules').get().n,
  };
  assert.deepEqual(second, first, 'повторный импорт ничего не размножил');
  dst.close();
});

// ─── Скорость и атомарность импорта ────────────────────────────────────

test('обмен: весь импорт — одна транзакция, вложенные — точки сохранения', () => {
  // На медленном диске каждый COMMIT — это fsync. Когда разделы и заказы
  // коммитились отдельно, импорт 79 заказов давал ~160 fsync и занимал
  // 134 секунды: прокси рвал запрос по таймауту (503/504), хотя данные
  // уже записались. Поэтому весь импорт должен идти одной транзакцией,
  // а вложенные — точками сохранения (SAVEPOINT), без fsync.
  const src = seedFull();
  for (let i = 0; i < 4; i += 1) {
    const oid = createOrder(src, { number: `OP-00020${i}`, customer: `Заказ ${i}`, total: 0 });
    addOrderItem(src, oid, { productId: null, name: 'Окно', width: 1000, height: 1000, quantity: 1, unitPrice: 100, total: 100 });
    recalcOrderTotal(src, oid);
  }
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src)));
  src.close();

  const dst = openDatabase(':memory:');
  const calls = { begin: 0, commit: 0, rollback: 0, savepoint: 0, release: 0 };
  const origExec = dst.exec.bind(dst);
  dst.exec = (sql) => {
    const q = String(sql).trim().toUpperCase();
    if (q === 'BEGIN') calls.begin += 1;
    else if (q === 'COMMIT') calls.commit += 1;
    else if (q === 'ROLLBACK') calls.rollback += 1;
    else if (q.startsWith('SAVEPOINT')) calls.savepoint += 1;
    else if (q.startsWith('RELEASE')) calls.release += 1;
    return origExec(sql);
  };

  importBackupBundle(dst, bundle, store, { mode: 'replace' });
  assert.equal(calls.begin, 1, 'BEGIN ровно один на весь файл');
  assert.equal(calls.commit, 1, 'COMMIT ровно один на весь файл');
  assert.equal(calls.rollback, 0, 'откатов нет');
  assert.ok(calls.savepoint >= 6, 'разделы импортируются через точки сохранения');
  assert.equal(calls.savepoint, calls.release, 'каждая точка сохранения закрыта');
  // В базе пять заказов файла (один из seedFull + четыре добавленных) —
  // проверяем, что заказы вообще приехали.
  assert.equal(bundle.data.orders.data.orders.length, 5);
  assert.equal(dst.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 5);
  dst.close();
});

test('обмен: сбой в последнем разделе откатывает весь импорт', () => {
  // Ошибка в заказах (последний раздел) не должна оставлять в базе
  // материалы, системы и фурнитуру: иначе после сбоя база наполовину
  // залита, и непонятно, что повторять.
  const src = seedFull();
  const oid2 = createOrder(src, { number: 'OP-000101', customer: 'Второй', total: 0 });
  addOrderItem(src, oid2, { productId: null, name: 'Дверь', width: 900, height: 2000, quantity: 1, unitPrice: 50000, total: 50000 });
  recalcOrderTotal(src, oid2);
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src)));
  src.close();

  const dst = openDatabase(':memory:');
  let calls = 0;
  // Второй заказ падает при создании — как будто диск отвалился на середине.
  const failingStore = {
    ...store,
    createOrder: (...args) => {
      calls += 1;
      if (calls === 2) throw new Error('сбой записи заказа');
      return store.createOrder(...args);
    },
  };
  assert.throws(
    () => importBackupBundle(dst, bundle, failingStore, { mode: 'replace' }),
    /сбой записи заказа/,
  );
  assert.equal(dst.prepare('SELECT COUNT(*) AS n FROM mat_items').get().n, 0, 'материалы откатились');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM systems WHERE id = 'sys-a'").get().n, 0, 'системы откатились');
  assert.equal(dst.prepare('SELECT COUNT(*) AS n FROM furn_sets').get().n, 0, 'фурнитура откатилась');
  assert.equal(dst.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0, 'заказы откатились');
  assert.equal(dst.prepare('SELECT COUNT(*) AS n FROM mat_item_photos').get().n, 0, 'фото откатились');
  dst.close();
});

test('транзакции: вложенный tx — точка сохранения, внешний откат отменяет всё', () => {
  // Базовая гарантия, на которой держится единый импорт.
  const db = openDatabase(':memory:');
  const insGroup = (id) => db.prepare('INSERT INTO mat_groups (id, code, name) VALUES (?,?,?)').run(id, id, id);

  tx(db, () => {
    insGroup('g1');
    try {
      tx(db, () => {
        insGroup('g2');
        throw new Error('вложенный сбой');
      });
    } catch { /* ожидаемо: откатилась только вложенная точка */ }
    insGroup('g3');
  });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mat_groups WHERE id IN ('g1','g3')").get().n, 2,
    'внешняя транзакция закоммичена');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mat_groups WHERE id = 'g2'").get().n, 0,
    'вложенная точка откатилась');

  // Ошибка во внешней транзакции отменяет и внешние, и вложенные записи.
  assert.throws(() => tx(db, () => {
    insGroup('g4');
    tx(db, () => insGroup('g5'));
    throw new Error('внешний сбой');
  }), /внешний сбой/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mat_groups WHERE id IN ('g4','g5')").get().n, 0,
    'внешний откат отменил всё');
  db.close();
});

// ─── Фото ──────────────────────────────────────────────────────────────

test('фото: переносятся вместе с материалами и остаются главными', () => {
  const src = seedFull();
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src, { sections: ['materials'] })));
  src.close();

  const dst = openDatabase(':memory:');
  importBackupBundle(dst, bundle, store, { mode: 'replace' });
  const row = dst.prepare('SELECT * FROM mat_item_photos WHERE item_id = ?').get('item-1');
  assert.ok(row, 'фото у материала');
  assert.equal(row.mime, 'image/png');
  assert.equal(row.size_bytes, PNG_1X1.length, 'размер посчитан по байтам, а не взят из файла');
  assert.equal(row.width, 1);
  assert.equal(row.height, 1);
  // Первое фото (sorting меньше) — главное; в галерее оно же и показывается.
  assert.ok(row.sorting <= 100);
  dst.close();
});

test('фото: файл без секции фото читается (старые выгрузки)', () => {
  const src = seedFull();
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src, { sections: ['materials'] })));
  src.close();
  delete bundle.data.materials.data.mat_item_photos;
  delete bundle.data.materials.counts.mat_item_photos;

  const dst = openDatabase(':memory:');
  const res = importBackupBundle(dst, bundle, store, { mode: 'replace' });
  assert.equal(res.imported.materials.items, 1, 'материал импортирован');
  assert.equal(dst.prepare('SELECT COUNT(*) AS n FROM mat_item_photos').get().n, 0, 'фото нет — не ошибка');
  dst.close();
});

test('фото: при «заменить» фото удалённых материалов не висят сиротами', () => {
  const src = seedFull();
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src, { sections: ['materials'] })));
  src.close();

  const dst = openDatabase(':memory:');
  tx(dst, () => {
    dst.prepare('INSERT INTO mat_groups (id, code, name) VALUES (?,?,?)').run('mg-other', 'other', 'Другая');
    dst.prepare(`INSERT INTO mat_items (id, code, name, group_id, is_active) VALUES (?,?,?,?,?)`)
      .run('item-other', 'OTHER0001', 'Лишний', 'mg-other', 1);
  });
  addPhoto(dst, 'item-other', { data: PNG_1X1.toString('base64'), name: 'x.png' }, { createdBy: 'admin' });
  assert.equal(dst.prepare('SELECT COUNT(*) AS n FROM mat_item_photos').get().n, 1);

  importBackupBundle(dst, bundle, store, { mode: 'replace' });
  const orphan = dst.prepare(`SELECT COUNT(*) AS n FROM mat_item_photos p
    WHERE NOT EXISTS (SELECT 1 FROM mat_items i WHERE i.id = p.item_id)`).get().n;
  assert.equal(orphan, 0, 'фото без материала не осталось');
  assert.equal(dst.prepare('SELECT COUNT(*) AS n FROM mat_item_photos').get().n, 1, 'осталось только фото из файла');
  dst.close();
});

// ─── Заказы ────────────────────────────────────────────────────────────

test('заказы: выгружаются все, включая архивные', () => {
  const db = seedFull();
  // Второй заказ — в архиве: это состояние, а не удаление, и при переносе
  // он должен остаться в архиве.
  const oid2 = createOrder(db, { number: 'OP-000101', customer: 'Архивный', total: 0 });
  addOrderItem(db, oid2, { productId: null, name: 'Дверь', width: 900, height: 2000, quantity: 1, unitPrice: 50000, total: 50000 });
  recalcOrderTotal(db, oid2);
  db.prepare('UPDATE orders SET archived_at = ?, archived_by = ?, archive_reason = ? WHERE id = ?')
    .run('2026-12-01T10:00:00.000Z', 'admin', 'старый', oid2);

  const bundle = exportOrdersBundle(db);
  assert.equal(bundle.format, ORDERS_FORMAT);
  assert.equal(bundle.counts.orders, 2);
  const archived = bundle.data.orders.find((o) => o.number === 'OP-000101');
  assert.equal(archived.archivedAt, '2026-12-01T10:00:00.000Z', 'дата архива в файле');
  assert.equal(archived.archiveReason, 'старый');
  db.close();
});

test('заказы: архивное состояние восстанавливается при импорте', () => {
  const src = seedFull();
  const oid2 = createOrder(src, { number: 'OP-000101', customer: 'Архивный', total: 0 });
  addOrderItem(src, oid2, { productId: null, name: 'Дверь', width: 900, height: 2000, quantity: 1, unitPrice: 50000, total: 50000 });
  recalcOrderTotal(src, oid2);
  src.prepare('UPDATE orders SET archived_at = ?, archive_reason = ? WHERE id = ?')
    .run('2026-12-01T10:00:00.000Z', 'старый', oid2);
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src, { sections: ['orders'] })));
  src.close();

  const dst = openDatabase(':memory:');
  importBackupBundle(dst, bundle, store, { mode: 'replace' });
  const row = dst.prepare("SELECT archived_at, archive_reason FROM orders WHERE number = 'OP-000101'").get();
  assert.equal(row.archived_at, '2026-12-01T10:00:00.000Z');
  assert.equal(row.archive_reason, 'старый');
  // В рабочем списке его нет, в архивном — есть.
  assert.ok(!store.listOrders(dst).some((o) => o.number === 'OP-000101'), 'не в рабочем списке');
  assert.ok(store.listOrders(dst, { archived: true }).some((o) => o.number === 'OP-000101'), 'в архиве');
  dst.close();
});

test('заказы: «дополнить» пропускает занятый номер, «заменить» — заменяет', () => {
  const src = seedFull();
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src, { sections: ['orders'] })));
  src.close();

  const dst = openDatabase(':memory:');
  // Свой заказ с тем же номером.
  const own = createOrder(dst, { number: 'OP-000100', customer: 'Свой', total: 0 });
  addOrderItem(dst, own, { productId: null, name: 'Своё', width: 1000, height: 1000, quantity: 1, unitPrice: 100, total: 100 });
  recalcOrderTotal(dst, own);

  const merge = importOrdersBundle(dst, bundle.data.orders, store, { mode: 'merge' });
  assert.equal(merge.skipped, 1, 'занятый номер пропущен');
  assert.equal(merge.created, 0);
  assert.equal(dst.prepare("SELECT customer FROM orders WHERE number = 'OP-000100'").get().customer, 'Свой',
    'чужой заказ не перезаписан');

  const replace = importOrdersBundle(dst, bundle.data.orders, store, { mode: 'replace' });
  assert.equal(replace.replaced, 1, 'заказ заменён');
  assert.equal(replace.created, 1);
  assert.equal(dst.prepare("SELECT customer FROM orders WHERE number = 'OP-000100'").get().customer, 'ООО «Тест»',
    'заказ из файла заменил прежний');
  dst.close();
});

test('заказы: заказы вне файла не удаляются', () => {
  const src = seedFull();
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src, { sections: ['orders'] })));
  src.close();

  const dst = openDatabase(':memory:');
  const own = createOrder(dst, { number: 'OP-000777', customer: 'Чужой', total: 0 });
  addOrderItem(dst, own, { productId: null, name: 'Своё', width: 1000, height: 1000, quantity: 1, unitPrice: 100, total: 100 });

  importOrdersBundle(dst, bundle.data.orders, store, { mode: 'replace' });
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM orders WHERE number = 'OP-000777'").get().n, 1,
    'заказ вне файла остался');
  dst.close();
});

test('заказы: битый заказ в списке отклоняется до записи', () => {
  const db = openDatabase(':memory:');
  const bad = {
    format: ORDERS_FORMAT, version: 1,
    data: { orders: [{ number: 'OP-1', items: [] }] },
  };
  assert.throws(() => validateOrdersBundle(bad), /нет ни одной позиции/);
  assert.throws(() => validateOrdersBundle({ format: ORDERS_FORMAT, version: 1, data: {} }), /нет списка заказов/);
  assert.throws(() => validateOrdersBundle({ format: ORDERS_FORMAT, version: 1, data: { orders: [] } }),
    /нет ни одного заказа/);
  db.close();
});

// ─── Характеристики ────────────────────────────────────────────────────

test('характеристики: выгружаются и переносятся отдельным разделом', () => {
  const src = seedFull();
  const b = exportCharacteristicsBundle(src);
  assert.equal(b.format, CHARACTERISTICS_FORMAT);
  assert.ok(b.data.mat_attrs.some((a) => a.id === 'attr-1'));
  src.close();

  const dst = openDatabase(':memory:');
  const res = importCharacteristicsBundle(dst, JSON.parse(JSON.stringify(b)), { mode: 'merge' });
  assert.equal(res.created.mat_attrs + res.updated.mat_attrs, b.data.mat_attrs.length);
  assert.equal(dst.prepare("SELECT name FROM mat_attrs WHERE id = 'attr-1'").get().name, 'Ширина');
  dst.close();
});

test('характеристики: «заменить» не удаляет используемую характеристику', () => {
  // У mat_values стоит ON DELETE CASCADE: удали характеристику — пропадут
  // значения у всех материалов. Поэтому replace чистит только неиспользуемые.
  const src = seedFull();
  const b = JSON.parse(JSON.stringify(exportCharacteristicsBundle(src)));
  src.close();

  const dst = openDatabase(':memory:');
  tx(dst, () => {
    dst.prepare('INSERT INTO mat_attrs (id, code, name, name_norm, value_type) VALUES (?,?,?,?,?)')
      .run('attr-used', 'ispolzuemaya', 'Используемая', 'используемая', 'text');
    dst.prepare('INSERT INTO mat_attrs (id, code, name, name_norm, value_type) VALUES (?,?,?,?,?)')
      .run('attr-free', 'svobodnaya', 'Свободная', 'свободная', 'text');
    dst.prepare('INSERT INTO mat_groups (id, code, name) VALUES (?,?,?)').run('mg-other', 'other', 'Другая');
    dst.prepare('INSERT INTO mat_items (id, code, name, group_id, is_active) VALUES (?,?,?,?,?)')
      .run('item-x', 'X1', 'Материал', 'mg-other', 1);
    dst.prepare('INSERT INTO mat_values (item_id, attr_id, value_text) VALUES (?,?,?)')
      .run('item-x', 'attr-used', 'значение');
  });

  importCharacteristicsBundle(dst, b, { mode: 'replace' });
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM mat_attrs WHERE id = 'attr-used'").get().n, 1,
    'используемая характеристика уцелела');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM mat_values WHERE attr_id = 'attr-used'").get().n, 1,
    'значение не пропало');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM mat_attrs WHERE id = 'attr-free'").get().n, 0,
    'неиспользуемая удалена');
  dst.close();
});

test('характеристики: в файле единого обмена только описания, без значений', () => {
  // Значения принадлежат материалам: если бы они ехали ещё и с
  // характеристиками, при импорте одного раздела значения бы задублировались.
  const db = seedFull();
  const b = exportBackupBundle(db, { sections: ['characteristics'] });
  assert.ok(!('mat_values' in b.data.characteristics.data), 'значений в разделе характеристик нет');
  assert.ok(b.data.characteristics.data.mat_attrs.length >= 1);
  db.close();
});

// ─── Сжатие при передаче и таймауты прокси ─────────────────────────────

test('обмен: импорт принимает gzip-тело, выгрузка отдаётся сжатой', async () => {
  // 20 МБ импорта по медленному каналу — это долго; в gzip 10 МБ. Клиент
  // (api() в public/lib.js) сжимает большие тела, сервер обязан принять.
  // Выгрузка тоже сжимается, если клиент просит gzip.
  const src = seedFull();
  const bundle = JSON.parse(JSON.stringify(exportBackupBundle(src)));
  src.close();

  const db = blankDb();
  createUser(db, { login: 'admin', name: 'Администратор', role: 'admin', password: 'secret123' });
  const server = createServer(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ login: 'admin', password: 'secret123' }),
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];

    const gz = gzipSync(Buffer.from(JSON.stringify({ ...bundle, mode: 'replace' }), 'utf8'));
    const imp = await fetch(base + '/api/backup/import', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'content-encoding': 'gzip' },
      body: gz,
    });
    assert.equal(imp.status, 200, 'сжатый импорт принят');
    const result = await imp.json();
    assert.equal(result.ok, true);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mat_items').get().n, 2, 'материалы и цвет');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mat_item_photos').get().n, 1, 'фото доехало');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1, 'заказ доехал');

    const exp = await fetch(base + '/api/backup/export.json?sections=materials', {
      headers: { cookie, 'accept-encoding': 'gzip' },
    });
    assert.equal(exp.status, 200);
    assert.equal(exp.headers.get('content-encoding'), 'gzip', 'выгрузка сжата');
    const got = await exp.json();
    assert.equal(got.data.materials.data.mat_item_photos.length, 1, 'после распаковки фото на месте');

    const plain = await fetch(base + '/api/backup/export.json?sections=materials', {
      headers: { cookie, 'accept-encoding': 'identity' },
    });
    assert.equal(plain.status, 200);
    assert.equal(plain.headers.get('content-encoding'), null, 'без сжатия, если клиент не просит');
  } finally {
    await new Promise((r) => server.close(r));
    db.close();
  }
});

test('обмен: битый gzip отклоняется понятной ошибкой, а не 500', async () => {
  const db = blankDb();
  createUser(db, { login: 'admin', name: 'Администратор', role: 'admin', password: 'secret123' });
  const server = createServer(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ login: 'admin', password: 'secret123' }),
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    const res = await fetch(base + '/api/backup/import', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'content-encoding': 'gzip' },
      body: Buffer.from('это не gzip'),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error.message, /gzip/i);
  } finally {
    await new Promise((r) => server.close(r));
    db.close();
  }
});

test('обмен: клиент сжимает большие тела и объясняет 502/503/504', () => {
  // Прокси (Caddy/nginx) может оборвать долгий запрос: браузер увидит
  // 502/503/504 без JSON. Пользователю нужно сказать, что импорт мог
  // завершиться на сервере, и попросить проверить данные — иначе он
  // повторяет импорт вслепую.
  const lib = readFileSync(new URL('../public/lib.js', import.meta.url), 'utf8');
  assert.match(lib, /CompressionStream\('gzip'\)/, 'клиент сжимает большое тело');
  assert.match(lib, /headers\['content-encoding'\] = 'gzip'/, 'заголовок сжатия');
  assert.match(lib, /\[502, 503, 504\]/, 'прокси-ошибки разобраны');
  assert.match(lib, /Проверьте, появились ли данные/i, 'подсказка проверить данные');
});

test('обмен: у Caddy и compose хватает таймаутов на медленный импорт', () => {
  // Импорт 79 заказов на медленном диске занимал 134 с; Caddy с таймаутом
  // 120 с рвал запрос, и пользователь видел 503/504. Теперь импорт идёт
  // одной транзакцией, но запас по времени в конфиге всё равно нужен.
  const caddy = readFileSync(new URL('../deploy/Caddyfile', import.meta.url), 'utf8');
  assert.match(caddy, /reverse_proxy app:3000/, 'проксирует на контейнер приложения');
  assert.match(caddy, /write 600s/, 'таймаут записи не 120 с');
  assert.match(caddy, /read_timeout 600s/, 'таймаут чтения ответа с запасом');
  assert.match(caddy, /response_header_timeout 600s/, 'ожидание заголовков с запасом');

  const compose = readFileSync(new URL('../deploy/docker-compose.yml', import.meta.url), 'utf8');
  assert.match(compose, /^  app:/m, 'сервис приложения');
  assert.match(compose, /^  caddy:/m, 'сервис Caddy');
  assert.match(compose, /\/app\/data/, 'том для базы');
  assert.match(compose, /Caddyfile/, 'конфиг Caddy подключён');
});

// ─── Маршруты и интерфейс ──────────────────────────────────────────────

test('обмен: маршруты единого файла защищены', () => {
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  assert.match(src, /path === '\/api\/backup\/summary'/, 'сводка для меню');
  assert.match(src, /path === '\/api\/backup\/export\.json'/, 'выгрузка');
  assert.match(src, /path === '\/api\/backup\/import'/, 'загрузка');

  // Импорт — только администратору: он меняет всю базу.
  const imp = src.slice(src.indexOf("path === '/api/backup/import'"));
  assert.match(imp.slice(0, 500), /requireRole\('admin'\)/, 'импорт только администратору');

  // Выгрузка отдаёт файл с понятным именем и датой.
  assert.match(src, /oknaprofi-backup-\$\{stamp\}\.json/, 'имя файла с датой');
});

test('обмен: тело импорта вмещает файл с фотографиями', () => {
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  const m = /const MAX_IMPORT_BODY = (\d+) \* 1024 \* 1024;/.exec(src);
  assert.ok(m && Number(m[1]) >= 128, 'предел не меньше 128 МБ');
  // И маршрут единого импорта читает тело с этим пределом, а не с обычным.
  const imp = src.slice(src.indexOf("path === '/api/backup/import'"));
  assert.match(imp.slice(0, 500), /readBody\(req, MAX_IMPORT_BODY\)/, 'читает с пределом импорта');
});

test('обмен: в интерфейсе одно меню с галочками всех разделов', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="btn-backup"/, 'кнопка меню');
  // Отдельные кнопки обмена убраны: они дублировали бы меню.
  for (const old of ['btn-mat-export', 'btn-mat-import', 'btn-furn-export', 'btn-sys-export',
    'btn-constructive-export', 'btn-import-order']) {
    assert.ok(!html.includes(`id="${old}"`), `старая кнопка ${old} убрана`);
  }

  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /async function openBackupDialog\(/, 'меню открывается');
  // Все восемь разделов есть в меню, с галочками.
  for (const id of BACKUP_SECTION_IDS) {
    assert.match(app, new RegExp(`id: '${id}'`), `раздел ${id} есть в меню`);
  }
  // Шаблоны — отдельная галочка со своим счётчиком: их переносят вместе с
  // остальными данными, а не собирают заново.
  assert.match(app, /id: 'templates', label: 'Шаблоны'/, 'раздел шаблонов в меню');
  assert.match(app, /if \(id === 'templates'\) return `шаблонов \$\{n\(c\.templates\)\}`/,
    'счётчик шаблонов в меню');
  assert.match(app, /type: 'checkbox', class: 'backup-section'/, 'галочки разделов');
  assert.match(app, /id: 'backup-all'/, 'галочка «Всё»');
  assert.match(app, /Сохраню|Сохранить в файл|backup-export/, 'кнопка выгрузки');
});


test('обмен: большой файл экспорта читается через arrayBuffer, а не res.blob()', () => {
  // Файл со всеми разделами — 20–25 МБ, сервер отдаёт его сжатым. В Chromium
  // `Response.blob()` на таком ответе отваливается «Failed to fetch», хотя
  // arrayBuffer() и text() читают его штатно. Поэтому байты читаем сами, а
  // Blob собираем вручную — иначе кнопка «Сохранить в файл» падала.
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const at = app.indexOf('async function exportBackupSelection');
  assert.ok(at > 0, 'функция экспорта найдена');
  const fn = app.slice(at, at + 4000);
  assert.match(fn, /const buf = await res\.arrayBuffer\(\)/, 'байты читаются arrayBuffer');
  assert.match(fn, /new Blob\(\[buf\]/, 'Blob собирается вручную');
  assert.doesNotMatch(fn, /await res\.blob\(\)/, 'res.blob() не используется');
  assert.match(fn, /URL\.createObjectURL\(blob\)/, 'ссылка на скачивание из Blob');
});

test('обмен: в меню сказано про картинки материалов', () => {
  // Пользователь должен знать, что фото едут вместе с материалами, а не
  // искать потом, почему карточки пустые.
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /Картинки материалов\s*\n?\s*\+?\s*'переносятся вместе с материалами|Картинки материалов/, 'упомянуты картинки');
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="btn-backup"[^>]*title="[^"]*материалы/, 'подсказка перечисляет разделы');
});

test('обмен: правила спецификаций едут в разделе «Системы»', () => {
  const src = seedFull();
  const only = JSON.parse(JSON.stringify(exportBackupBundle(src, { sections: ['systems'] })));
  assert.equal(only.data.systems.data.spec_rules.length, 1, 'правило в разделе систем');
  assert.equal(only.data.systems.data.spec_rules[0].system_id, 'sys-a');
  src.close();

  const dst = openDatabase(':memory:');
  importBackupBundle(dst, only, store, { mode: 'replace' });
  const rules = dst.prepare('SELECT * FROM spec_rules').all();
  assert.equal(rules.length, 1, 'правило приехало без остальных разделов');
  assert.equal(rules[0].system_id, 'sys-a');
  assert.equal(rules[0].material_id, 'item-1');
  dst.close();
});

test('обмен: «Системы» без галочки правил не трогают', () => {
  const src = seedFull();
  const only = JSON.parse(JSON.stringify(exportBackupBundle(src, { sections: ['systems'] })));
  src.close();
  const dst = openDatabase(':memory:');
  // В базе уже есть своё правило в другой системе.
  dst.prepare("INSERT INTO systems (id, name, sorting, created_at, updated_at) VALUES ('sys-own','Своя',5,?,?)")
    .run(new Date().toISOString(), new Date().toISOString());
  createSpecRule(dst, {
    elmType: 'Рама', nom: 'n-own', materialId: 'm-own', name: 'Своё правило', systemId: 'sys-own',
  });
  importBackupBundle(dst, only, store, { mode: 'replace' });
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM spec_rules WHERE system_id = 'sys-own'").get().n, 1,
    'правило другой системы не тронуто');
  assert.equal(dst.prepare("SELECT COUNT(*) AS n FROM spec_rules WHERE system_id = 'sys-a'").get().n, 1,
    'правило из файла добавлено');
  dst.close();
});
