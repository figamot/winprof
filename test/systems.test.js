/**
 * Системы: профильная система как единица производства.
 *
 * Проверяем то, ради чего системы и заводились:
 *   1. У каждой системы свои настройки конструктива, материалы, цвета и
 *      фурнитура — правка в одной не меняет другую.
 *   2. Связи «многие ко многим»: один материал может работать в нескольких
 *      системах, и это одна запись, а не две копии.
 *   3. Миграция переносит прежние общие данные во все системы, ничего не
 *      теряя: до систем всё было одно на всех.
 *   4. Удаление системы не уносит справочники и запрещено, если по системе
 *      посчитаны изделия.
 *   5. Группы материалов создаются и удаляются, материалы при удалении группы
 *      остаются в базе.
 */

import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

import * as coreEngine from '../src/core/schemaBuilder.js';
import { applyConstructiveFromDb } from '../src/store/constructive.js';
import { openDatabase, tx, getOrder } from '../src/store/db.js';
import { loadProfileSystemFromDb } from '../src/store/catalogLoader.js';
import * as store from '../src/store/db.js';
import * as mat from '../src/store/materials.js';
import {
  listSystems, getSystem, createSystem, updateSystem, deleteSystem,
  defaultSystemId, resolveSystemId, DEFAULT_SYSTEM_ID,
  getConstructive, saveConstructive, copyConstructive,
  setSystemItems, setSystemFurniture, setItemSystems, setFurnitureSystems,
  itemSystems, itemSystemIds, systemItemIds, furnitureSystemIds,
} from '../src/store/systems.js';

/** Материал в базе. */
function addItem(db, id, name, group = 'mg-profiles') {
  db.prepare(`INSERT INTO mat_items (id, code, name, group_id, unit, price_cents, is_active)
    VALUES (?,?,?,?,?,?,?)`).run(id, id.toUpperCase(), name, group, 'mp', 10000, 1);
}

/**
 * Настройки конструктива «как в рабочей базе».
 *
 * Миграции заводят только часть ключей (правила углов, показ контура).
 * Ширины профилей (frame, sash, impost…) появляются, когда пользователь
 * сохраняет панель конструктива, поэтому в чистой базе их нет. Тестам нужен
 * полный набор — иначе проверять «у системы своя рама» не на чем.
 */
function seedConstructive(db, systemId = DEFAULT_SYSTEM_ID) {
  saveConstructive(db, systemId, {
    values: { frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, glazingGap: -25 },
  });
}

/** Узел каталога фурнитуры. */
function addFurnSet(db, ref, name, { isFolder = 0, isSet = 1 } = {}) {
  db.prepare(`INSERT INTO furn_sets (ref, code, name, is_folder, is_set)
    VALUES (?,?,?,?,?)`).run(ref, ref.toUpperCase(), name, isFolder, isSet);
}

// ─── Системы: чтение и создание ───────────────────────────────────────

test('системы: миграция заводит ОДА 13/30 системой по умолчанию', () => {
  // До систем всё производство было «одно на всех», и умолчанием движка была
  // именно ОДА 13/30. После миграции она должна остаться системой по умолчанию,
  // иначе старые заказы и запросы без выбора поехали бы по другой.
  const db = openDatabase(':memory:');
  assert.equal(defaultSystemId(db), DEFAULT_SYSTEM_ID);
  const sys = getSystem(db, DEFAULT_SYSTEM_ID);
  assert.ok(sys, 'система существует');
  assert.equal(sys.name, 'ОДА 13/30');
  db.close();
});

test('системы: миграция переносит прежние настройки во все системы', () => {
  // Настройки были общие. Если бы у новой системы их не оказалось, конструктор
  // считал бы её по дефолтам движка (рама 78 вместо 66) — миграция изменила бы
  // результат расчёта. Проверяем на двух системах: настройки, сохранённые до
  // появления систем, должны оказаться у каждой.
  const db = openDatabase(':memory:');
  seedConstructive(db, DEFAULT_SYSTEM_ID);
  createSystem(db, { name: 'ПВХ 70', copyFrom: DEFAULT_SYSTEM_ID });
  // Миграция уже разложила существующие ключи по системам; новые ключи из
  // seedConstructive дописываем явно — в реальной базе они были до систем.
  copyConstructive(db, DEFAULT_SYSTEM_ID, 'pvh-70');

  const systems = listSystems(db);
  assert.ok(systems.length >= 2);
  for (const s of systems) {
    const { values } = getConstructive(db, s.id);
    assert.ok(Object.keys(values).length > 0, `у системы ${s.id} есть настройки`);
    assert.equal(values.frame, 66, `у системы ${s.id} рама 66`);
  }
  db.close();
});

test('системы: создание с копированием настроек из образца', () => {
  const db = openDatabase(':memory:');
  const r = createSystem(db, { name: 'ПВХ 70', copyFrom: DEFAULT_SYSTEM_ID, sorting: 20 });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.system.id, 'pvh-70', 'идентификатор из названия');
  const src = getConstructive(db, DEFAULT_SYSTEM_ID).values;
  const dst = getConstructive(db, r.system.id).values;
  assert.deepEqual(dst, src, 'настройки скопированы один в один');
  db.close();
});

test('системы: создание без образца даёт пустые настройки', () => {
  // Явно попросили не копировать — значит дефолты движка, а не чужие размеры.
  const db = openDatabase(':memory:');
  const r = createSystem(db, { name: 'Алюминий', sorting: 30 });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(getConstructive(db, r.system.id).values, {});
  db.close();
});

test('системы: дубль названия и занятый артикул отклоняются', () => {
  const db = openDatabase(':memory:');
  assert.equal(createSystem(db, { name: 'ОДА 13/30' }).ok, false, 'название занято');
  assert.equal(createSystem(db, { name: '' }).ok, false, 'пустое название');
  assert.equal(createSystem(db, { name: 'Тест', id: 'плохой id' }).ok, false, 'кривой идентификатор');

  // Артикул: задаём одной системе и пробуем занять другой.
  assert.equal(createSystem(db, { name: 'ПВХ 70', code: 'PVX70' }).ok, true);
  const taken = createSystem(db, { name: 'Алюминий', code: 'PVX70' });
  assert.equal(taken.ok, false);
  assert.match(taken.error, /уже занят/);
  db.close();
});

test('системы: getSystem находит по id, артикулу и названию', () => {
  const db = openDatabase(':memory:');
  createSystem(db, { name: 'ПВХ 70', code: 'PVX70' });
  assert.equal(getSystem(db, 'pvh-70')?.name, 'ПВХ 70');
  assert.equal(getSystem(db, 'PVX70')?.id, 'pvh-70');
  assert.equal(getSystem(db, 'ПВХ 70')?.id, 'pvh-70');
  assert.equal(getSystem(db, 'нет-такой'), null);
  db.close();
});

test('системы: resolveSystemId без параметра даёт систему по умолчанию', () => {
  // Так вёл себя прежний код, когда система была одна: запрос без выбора
  // должен работать, а не падать.
  const db = openDatabase(':memory:');
  assert.equal(resolveSystemId(db, null), DEFAULT_SYSTEM_ID);
  assert.equal(resolveSystemId(db, ''), DEFAULT_SYSTEM_ID);
  assert.equal(resolveSystemId(db, 'нет-такой'), DEFAULT_SYSTEM_ID);
  db.close();
});

// ─── Системы: настройки конструктива ───────────────────────────────────

test('настройки: правка в одной системе не меняет другую', () => {
  // Главное требование: ПВХ и дерево считаются по своим размерам.
  const db = openDatabase(':memory:');
  seedConstructive(db, DEFAULT_SYSTEM_ID);
  const pvh = createSystem(db, { name: 'ПВХ 70', copyFrom: DEFAULT_SYSTEM_ID }).system;
  copyConstructive(db, DEFAULT_SYSTEM_ID, pvh.id);

  saveConstructive(db, pvh.id, { values: { frame: 70, sash: 60, impost: 82 } });

  assert.equal(getConstructive(db, pvh.id).values.frame, 70);
  assert.equal(getConstructive(db, DEFAULT_SYSTEM_ID).values.frame, 66, 'у ОДА рама не изменилась');
  assert.equal(getConstructive(db, DEFAULT_SYSTEM_ID).values.sash, 81, 'и створка тоже');
  db.close();
});

test('настройки: цвета слоёв тоже у каждой системы свои', () => {
  const db = openDatabase(':memory:');
  const pvh = createSystem(db, { name: 'ПВХ 70', copyFrom: DEFAULT_SYSTEM_ID }).system;
  saveConstructive(db, pvh.id, { colors: { onlayHex: '#FFFFFF' } });
  assert.equal(getConstructive(db, pvh.id).colors.onlayHex, '#FFFFFF');
  assert.notEqual(getConstructive(db, DEFAULT_SYSTEM_ID).colors.onlayHex, '#FFFFFF');
  db.close();
});

test('настройки: копирование из системы в систему поверх своих', () => {
  const db = openDatabase(':memory:');
  seedConstructive(db, DEFAULT_SYSTEM_ID);
  const pvh = createSystem(db, { name: 'ПВХ 70' }).system;
  copyConstructive(db, DEFAULT_SYSTEM_ID, pvh.id);
  assert.equal(getConstructive(db, pvh.id).values.frame, 66);
  db.close();
});

test('настройки: мусор в значениях не сохраняется', () => {
  const db = openDatabase(':memory:');
  const saved = saveConstructive(db, DEFAULT_SYSTEM_ID, {
    values: { frame: 'не число', 'плохой ключ': 5, sash: 81 },
    colors: { onlayHex: '#000000', '1плохо': 'x' },
  });
  // Сохранились только годные: sash и onlayHex.
  assert.equal(saved, 2);
  db.close();
});

// ─── Названия настроек конструктива ──────────────────────────────────

test('названия: переименование хранится у системы, а не у всех сразу', () => {
  const db = openDatabase(':memory:');
  const pvh = createSystem(db, { name: 'ПВХ 70', copyFrom: DEFAULT_SYSTEM_ID }).system;
  const saved = saveConstructive(db, pvh.id, {
    labels: {
      frame: '  Ширина рамы  ',
      group_frameSash: 'Рама и створка ПВХ',
      check_onlayOutline: 'Показывать контур накладок',
    },
  });
  assert.equal(saved, 3);
  const own = getConstructive(db, pvh.id);
  assert.equal(own.labels.frame, 'Ширина рамы', 'пробелы по краям убраны');
  assert.equal(own.labels.group_frameSash, 'Рама и створка ПВХ');
  assert.equal(own.labels.check_onlayOutline, 'Показывать контур накладок');
  // У соседней системы названия остались по умолчанию.
  assert.deepEqual(getConstructive(db, DEFAULT_SYSTEM_ID).labels, {}, 'у ОДА названия не изменились');
  db.close();
});

test('названия: пустой набор возвращает подписи по умолчанию', () => {
  const db = openDatabase(':memory:');
  saveConstructive(db, DEFAULT_SYSTEM_ID, { labels: { frame: 'Своё название' } });
  assert.equal(getConstructive(db, DEFAULT_SYSTEM_ID).labels.frame, 'Своё название');
  // «Сбросить названия» в окне присылает пустой объект: переопределения
  // стираются, подписи снова берутся из CONSTRUCTIVE_LABELS.
  saveConstructive(db, DEFAULT_SYSTEM_ID, { labels: {} });
  assert.deepEqual(getConstructive(db, DEFAULT_SYSTEM_ID).labels, {});
  db.close();
});

test('названия: цвета и названия не путаются в одной таблице', () => {
  const db = openDatabase(':memory:');
  saveConstructive(db, DEFAULT_SYSTEM_ID, {
    colors: { onlayHex: '#FFFFFF' },
    labels: { frame: 'Ширина рамы' },
  });
  const c = getConstructive(db, DEFAULT_SYSTEM_ID);
  assert.equal(c.colors.onlayHex, '#FFFFFF', 'цвет на месте');
  assert.ok(!('frame' in c.colors), 'название не попало в цвета слоёв');
  assert.equal(c.labels.frame, 'Ширина рамы', 'название на месте');
  assert.ok(!('label_frame' in c.labels), 'префикс хранения наружу не торчит');
  // В таблице лежит с префиксом label_ — так его переносят копия и обмен.
  assert.equal(db.prepare(
    "SELECT value FROM constructive_colors WHERE system_id = ? AND key = 'label_frame'",
  ).get(DEFAULT_SYSTEM_ID).value, 'Ширина рамы');
  db.close();
});

test('названия: копируются вместе с конструктивом системы', () => {
  const db = openDatabase(':memory:');
  saveConstructive(db, DEFAULT_SYSTEM_ID, { labels: { frame: 'Ширина рамы', group_impost: 'Импост' } });
  const pvh = createSystem(db, { name: 'ПВХ 70', copyFrom: DEFAULT_SYSTEM_ID }).system;
  assert.equal(getConstructive(db, pvh.id).labels.frame, 'Ширина рамы', 'новая система получила названия образца');
  assert.equal(getConstructive(db, pvh.id).labels.group_impost, 'Импост');
  // Дальше названия правятся независимо.
  saveConstructive(db, pvh.id, { labels: { frame: 'Ширина рамы ПВХ' } });
  assert.equal(getConstructive(db, DEFAULT_SYSTEM_ID).labels.frame, 'Ширина рамы', 'у ОДА не изменилось');
  db.close();
});

test('названия: мусор и длинные строки не ломают сохранение', () => {
  const db = openDatabase(':memory:');
  const saved = saveConstructive(db, DEFAULT_SYSTEM_ID, {
    labels: {
      frame: 'Д'.repeat(200),
      'плохой ключ': 'не сохранится',
      '1плохо': 'тоже нет',
      sash: '   ',
    },
  });
  assert.equal(saved, 1, 'сохранилось только годное название');
  const labels = getConstructive(db, DEFAULT_SYSTEM_ID).labels;
  assert.equal(labels.frame.length, 120, 'длинное название обрезано до 120 символов');
  assert.ok(!('плохой ключ' in labels) && !('1плохо' in labels), 'кривые ключи отброшены');
  assert.ok(!('sash' in labels), 'пустое название не хранится');
  db.close();
});

// ─── Связи: материалы и фурнитура ─────────────────────────────────────

test('связи: материал может работать в нескольких системах', () => {
  // Уплотнитель, крепёж, белый RAL встречаются и в дереве, и в ПВХ. Заводить
  // их дважды — значит держать две цены на один артикул.
  const db = openDatabase(':memory:');
  const pvh = createSystem(db, { name: 'ПВХ 70' }).system;
  addItem(db, 'item-1', 'Уплотнитель');

  setItemSystems(db, 'item-1', [DEFAULT_SYSTEM_ID, pvh.id]);
  assert.deepEqual(itemSystemIds(db, 'item-1').sort(), [DEFAULT_SYSTEM_ID, pvh.id].sort());

  // И это одна запись материала, а не две копии.
  assert.equal(db.prepare("SELECT COUNT(*) c FROM mat_items WHERE id = 'item-1'").get().c, 1);
  db.close();
});

test('связи: itemSystems отдаёт id и название', () => {
  // Формат должен совпадать со списком материалов, иначе галочки в карточке
  // не отмечались бы: клиент сравнивал бы id с объектом.
  const db = openDatabase(':memory:');
  addItem(db, 'item-1', 'Уплотнитель');
  setItemSystems(db, 'item-1', [DEFAULT_SYSTEM_ID]);
  const list = itemSystems(db, 'item-1');
  assert.equal(list.length, 1);
  assert.equal(list[0].id, DEFAULT_SYSTEM_ID);
  assert.equal(list[0].name, 'ОДА 13/30');
  db.close();
});

test('связи: материал без систем не попадает в каталог системы', () => {
  const db = openDatabase(':memory:');
  addItem(db, 'item-1', 'Профиль рамы');
  addItem(db, 'item-2', 'Чужой профиль');
  setItemSystems(db, 'item-1', [DEFAULT_SYSTEM_ID]);
  setItemSystems(db, 'item-2', []);

  const inSystem = mat.listItems(db, { group: 'mg-profiles', system: DEFAULT_SYSTEM_ID });
  assert.deepEqual(inSystem.map((i) => i.id), ['item-1']);
  // Без фильтра видно всё: инструмент «Материалы» показывает базу целиком.
  const all = mat.listItems(db, { group: 'mg-profiles' });
  assert.equal(all.length, 2);
  db.close();
});

test('связи: набор материалов системы заменяется списком', () => {
  const db = openDatabase(':memory:');
  addItem(db, 'a', 'A');
  addItem(db, 'b', 'B');
  setSystemItems(db, DEFAULT_SYSTEM_ID, ['a', 'b']);
  assert.deepEqual(systemItemIds(db, DEFAULT_SYSTEM_ID).sort(), ['a', 'b']);
  setSystemItems(db, DEFAULT_SYSTEM_ID, ['b']);
  assert.deepEqual(systemItemIds(db, DEFAULT_SYSTEM_ID), ['b']);
  db.close();
});

test('связи: фурнитура привязывается к системам', () => {
  const db = openDatabase(':memory:');
  const pvh = createSystem(db, { name: 'ПВХ 70' }).system;
  addFurnSet(db, 'kit-1', 'Набор G-U');
  addFurnSet(db, 'kit-2', 'Набор ПВХ');

  setFurnitureSystems(db, 'kit-1', [DEFAULT_SYSTEM_ID]);
  setFurnitureSystems(db, 'kit-2', [pvh.id]);
  assert.deepEqual(furnitureSystemIds(db, 'kit-1'), [DEFAULT_SYSTEM_ID]);
  assert.deepEqual(furnitureSystemIds(db, 'kit-2'), [pvh.id]);
  db.close();
});

test('связи: создание системы копирует материалы и фурнитуру образца', () => {
  // Новая система обычно начинается с той же технологии: привязывать
  // 800 материалов вручную незачем.
  const db = openDatabase(':memory:');
  addItem(db, 'item-1', 'Профиль');
  addFurnSet(db, 'kit-1', 'Набор');
  setSystemItems(db, DEFAULT_SYSTEM_ID, ['item-1']);
  setSystemFurniture(db, DEFAULT_SYSTEM_ID, ['kit-1']);

  const pvh = createSystem(db, { name: 'ПВХ 70', copyFrom: DEFAULT_SYSTEM_ID, copyCatalog: true }).system;
  assert.deepEqual(systemItemIds(db, pvh.id), ['item-1']);
  assert.deepEqual(db.prepare('SELECT set_ref FROM system_furniture WHERE system_id = ?')
    .all(pvh.id).map((r) => r.set_ref), ['kit-1']);

  // Связи, а не копии: материал остался один.
  assert.equal(db.prepare('SELECT COUNT(*) c FROM mat_items').get().c, 1);
  db.close();
});

test('связи: спецификации элементов копируются и дальше независимы', () => {
  const db = openDatabase(':memory:');
  addItem(db, 'item-1', 'Профиль');
  setSystemItems(db, DEFAULT_SYSTEM_ID, ['item-1']);
  const src = store.createSpecRule(db, {
    elmType: 'Рама', nom: 'item-1', materialId: 'item-1', name: 'Уплотнитель',
    rule: 'length', factor: 1.05, systemId: DEFAULT_SYSTEM_ID,
  });

  const pvh = createSystem(db, { name: 'ПВХ 70', copyFrom: DEFAULT_SYSTEM_ID }).system;
  const copied = store.listSpecRules(db, { systemId: pvh.id, includeGlobal: false });
  assert.equal(copied.length, 1, 'правило образца попало в новую систему');
  assert.notEqual(copied[0].id, src.id, 'это копия, а не та же запись');
  assert.equal(copied[0].name, 'Уплотнитель');
  assert.equal(copied[0].factor, 1.05);

  // Правка в новой системе не меняет образец.
  store.updateSpecRule(db, copied[0].id, { factor: 2 });
  assert.equal(store.getSpecRule(db, src.id).factor, 1.05, 'у образца прежний коэффициент');
  assert.equal(store.listSpecRules(db, { systemId: DEFAULT_SYSTEM_ID, includeGlobal: false }).length, 1);

  // Пустой каталог — пустые и спецификации: правила без материалов не нужны.
  const empty = createSystem(db, {
    name: 'Пустая', copyFrom: DEFAULT_SYSTEM_ID, copyCatalog: false,
  }).system;
  assert.equal(store.listSpecRules(db, { systemId: empty.id, includeGlobal: false }).length, 0);
  db.close();
});

test('связи: copyCatalog:false оставляет каталог пустым', () => {
  const db = openDatabase(':memory:');
  addItem(db, 'item-1', 'Профиль');
  setSystemItems(db, DEFAULT_SYSTEM_ID, ['item-1']);
  const pvh = createSystem(db, {
    name: 'ПВХ 70', copyFrom: DEFAULT_SYSTEM_ID, copyCatalog: false,
  }).system;
  assert.deepEqual(systemItemIds(db, pvh.id), []);
  db.close();
});

// ─── Удаление системы ─────────────────────────────────────────────────

test('удаление: справочники остаются, удаляется только принадлежность', () => {
  const db = openDatabase(':memory:');
  const pvh = createSystem(db, { name: 'ПВХ 70' }).system;
  addItem(db, 'item-1', 'Профиль');
  setSystemItems(db, pvh.id, ['item-1']);

  assert.equal(deleteSystem(db, pvh.id).ok, true);
  assert.equal(getSystem(db, pvh.id), null, 'системы нет');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM mat_items WHERE id = 'item-1'").get().c, 1,
    'материал остался в базе');
  assert.deepEqual(systemItemIds(db, pvh.id), [], 'связи удалены каскадом');
  db.close();
});

test('удаление: последнюю систему удалить нельзя', () => {
  // Без системы конструктор не знает, по каким настройкам считать.
  const db = openDatabase(':memory:');
  const r = deleteSystem(db, DEFAULT_SYSTEM_ID);
  assert.equal(r.ok, false);
  assert.match(r.error, /единственную/);
  db.close();
});

test('удаление: систему с посчитанными изделиями удалить нельзя', () => {
  // Иначе сохранённый заказ перестал бы открываться: в позиции лежит ссылка
  // на систему.
  const db = openDatabase(':memory:');
  const pvh = createSystem(db, { name: 'ПВХ 70' }).system;
  const id = tx(db, () => {
    const oid = store.createOrder(db, { number: 'OP-000900', total: 0 });
    store.addOrderItem(db, oid, {
      productId: null,
      name: 'Окно ПВХ', width: 1000, height: 1000, quantity: 1, unitPrice: 100, total: 100,
      spec: { system: pvh.id, schema: null },
    });
    return oid;
  });
  assert.ok(getOrder(db, id), 'заказ создан');

  const r = deleteSystem(db, pvh.id);
  assert.equal(r.ok, false);
  assert.equal(r.usedByOrders, 1);
  assert.match(r.error, /посчитано изделий/);
  assert.ok(getSystem(db, pvh.id), 'система осталась');
  db.close();
});

test('удаление: настройки и цвета системы удаляются каскадом', () => {
  const db = openDatabase(':memory:');
  const pvh = createSystem(db, { name: 'ПВХ 70', copyFrom: DEFAULT_SYSTEM_ID }).system;
  assert.ok(Object.keys(getConstructive(db, pvh.id).values).length > 0);
  deleteSystem(db, pvh.id);
  assert.equal(
    db.prepare('SELECT COUNT(*) c FROM constructive_settings WHERE system_id = ?').get(pvh.id).c, 0,
    'настройки удалены',
  );
  assert.equal(
    db.prepare('SELECT COUNT(*) c FROM constructive_colors WHERE system_id = ?').get(pvh.id).c, 0,
    'цвета слоёв удалены',
  );
  db.close();
});

// ─── Группы материалов ────────────────────────────────────────────────

test('группы: создание с кодом из названия', () => {
  const db = openDatabase(':memory:');
  const r = mat.createMatGroup(db, { name: 'Доборные профили', sorting: 15 });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.group.id, 'mg-dobornye-profili');
  assert.equal(r.group.code, 'dobornye-profili');
  db.close();
});

test('группы: явный код и отказ на кириллицу', () => {
  const db = openDatabase(':memory:');
  const r = mat.createMatGroup(db, { name: 'Мои профили', code: 'my-profiles' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.group.code, 'my-profiles');
  // Код машинный: по нему конструктор ищет группу, кириллица его сломает.
  assert.equal(mat.createMatGroup(db, { name: 'Другое', code: 'профили' }).ok, false);
  db.close();
});

test('группы: дубль по коду и по названию отклоняется', () => {
  const db = openDatabase(':memory:');
  assert.equal(mat.createMatGroup(db, { name: 'Профили' }).ok, false, 'название занято');
  assert.equal(mat.createMatGroup(db, { name: 'Другое', code: 'profiles' }).ok, false, 'код занят');
  db.close();
});

test('группы: список показывает число материалов', () => {
  const db = openDatabase(':memory:');
  const before = mat.listMatGroups(db).find((g) => g.id === 'mg-profiles').items_count;
  addItem(db, 'item-1', 'Профиль');
  const after = mat.listMatGroups(db).find((g) => g.id === 'mg-profiles').items_count;
  assert.equal(after, before + 1);
  db.close();
});

test('группы: правка названия, код не меняется', () => {
  const db = openDatabase(':memory:');
  const r = mat.updateMatGroup(db, 'mg-seals', { name: 'Уплотнители и ленты' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.group.name, 'Уплотнители и ленты');
  assert.equal(r.group.code, 'seals', 'код остался прежним');
  db.close();
});

test('группы: удаление оставляет материалы без группы', () => {
  // Иначе удаление группы уносило бы позиции, которые уже посчитаны в заказах.
  const db = openDatabase(':memory:');
  const g = mat.createMatGroup(db, { name: 'Временная группа' }).group;
  addItem(db, 'item-1', 'Материал', g.id);

  const r = mat.deleteMatGroup(db, g.id);
  assert.equal(r.ok, true);
  assert.equal(r.detached, 1, 'материал отвязан, а не удалён');

  const item = db.prepare("SELECT group_id FROM mat_items WHERE id = 'item-1'").get();
  assert.ok(item, 'материал остался');
  assert.equal(item.group_id, null, 'группа снята');
  db.close();
});

test('группы: удаление пустой группы', () => {
  const db = openDatabase(':memory:');
  const g = mat.createMatGroup(db, { name: 'Пустая' }).group;
  const r = mat.deleteMatGroup(db, g.id);
  assert.equal(r.ok, true);
  assert.equal(r.detached, 0);
  assert.equal(mat.listMatGroups(db).some((x) => x.id === g.id), false);
  db.close();
});

// ─── Изоляция: движок один на процесс ──────────────────────────────────
//
// Это главная проверка требования «конструктив каждой системы свой».
// Движок хранит настройки в модульном состоянии и переиспользуется всеми
// расчётами: эскизы КП, предпросмотр, пересчёт заказов. Если перед
// применением настроек системы не сбрасывать состояние, значения одной
// системы достанутся следующей — и «конструктив общий» вернётся.

test('изоляция: настройки одной системы не остаются в движке для другой', () => {
  const db = openDatabase(':memory:');
  seedConstructive(db, DEFAULT_SYSTEM_ID);
  const pvh = createSystem(db, { name: 'ПВХ 70', copyFrom: DEFAULT_SYSTEM_ID }).system;
  saveConstructive(db, pvh.id, { values: { frame: 70, sash: 60 } });

  // Считаем дерево — движок получает 66/81
  applyConstructiveFromDb(db, coreEngine, DEFAULT_SYSTEM_ID);
  assert.equal(coreEngine.PROFILE_WIDTHS.frame, 66);

  // Считаем ПВХ — движок должен получить 70/60, а не остаться на дереве
  applyConstructiveFromDb(db, coreEngine, pvh.id);
  assert.equal(coreEngine.PROFILE_WIDTHS.frame, 70, 'рама ПВХ');
  assert.equal(coreEngine.PROFILE_WIDTHS.sash, 60, 'створка ПВХ');

  // И обратно: дерево не должно унаследовать размеры ПВХ
  applyConstructiveFromDb(db, coreEngine, DEFAULT_SYSTEM_ID);
  assert.equal(coreEngine.PROFILE_WIDTHS.frame, 66, 'рама дерева вернулась');
  assert.equal(coreEngine.PROFILE_WIDTHS.sash, 81, 'створка дерева вернулась');
  db.close();
});

test('изоляция: ключ, которого у системы нет, берётся из дефолтов движка', () => {
  // Система может не переопределять все ключи. Недостающие должны считаться
  // по встроенному значению, а не по значению предыдущей системы — иначе
  // «у ПВХ импост 118, потому что до него считали дерево».
  const db = openDatabase(':memory:');
  seedConstructive(db, DEFAULT_SYSTEM_ID);
  // ПВХ без образца: своих настроек нет вообще
  const pvh = createSystem(db, { name: 'ПВХ 70' }).system;

  applyConstructiveFromDb(db, coreEngine, DEFAULT_SYSTEM_ID);
  assert.equal(coreEngine.PROFILE_WIDTHS.impost, 80, 'импост дерева из базы');

  applyConstructiveFromDb(db, coreEngine, pvh.id);
  assert.equal(coreEngine.PROFILE_WIDTHS.impost, coreEngine.CONSTRUCTIVE_DEFAULTS.impost,
    'у ПВХ импост дефолтный, а не унаследованный');
  db.close();
});

test('изоляция: правка ПВХ не меняет расчёт дерева', () => {
  // Сквозная проверка через расчёт геометрии: одно и то же окно в двух
  // системах должно получать разные размеры профилей.
  const db = openDatabase(':memory:');
  seedConstructive(db, DEFAULT_SYSTEM_ID);
  const pvh = createSystem(db, { name: 'ПВХ 70', copyFrom: DEFAULT_SYSTEM_ID }).system;
  saveConstructive(db, pvh.id, { values: { frame: 70 } });

  // Схема нужна полная: движок читает coordinates (элементы контура) и
  // allElements. Пустая схема падает на cutsFor.
  const schema = {
    width: 1400, height: 1400,
    constructions: [{ cnstr: 1, parent: 0, kind: 0, x: 0, y: 0, w: 1364, h: 1364 }],
    coordinates: [
      { cnstr: 1, elm: 1, elm_type: 'Рама', x1: 0, y1: 0, x2: 1364, y2: 1364 },
    ],
    allElements: [
      { cnstr: 1, elm: 1, elm_type: 'Рама', x1: 0, y1: 0, x2: 1364, y2: 1364 },
    ],
  };

  applyConstructiveFromDb(db, coreEngine, DEFAULT_SYSTEM_ID);
  const woodGeo = coreEngine.buildGeometry(schema);
  applyConstructiveFromDb(db, coreEngine, pvh.id);
  const pvhGeo = coreEngine.buildGeometry(schema);

  // Ширина профиля рамы входит в геометрию: у ПВХ рама шире — полость уже.
  assert.notDeepEqual(woodGeo, pvhGeo, 'геометрия разных систем различается');

  // А после возврата к дереву геометрия снова прежняя — движок не «запомнил»
  // настройки ПВХ.
  applyConstructiveFromDb(db, coreEngine, DEFAULT_SYSTEM_ID);
  assert.deepEqual(coreEngine.buildGeometry(schema), woodGeo, 'дерево считается как раньше');
  db.close();
});

test('расчёт: профильная система из справочника систем находится', () => {
  // RED MAX и другие системы из прайса заведены в systems, а не в старом
  // profile_system. Расчёт и сохранение изделия в такой системе падали с
  // «профильная система ... не найдена».
  const db = openDatabase(':memory:');
  const r = createSystem(db, { id: 'red-max-58-seriya', name: 'RED MAX 58 серия' });
  assert.equal(r.ok, true, r.error);
  saveConstructive(db, 'red-max-58-seriya', {
    values: { frame: 70, frameInner: 68, sash: 81, impost: 82, shtapik: 40, glazingGap: -25, sashGlassInset: 68 },
  });

  const ps = loadProfileSystemFromDb(db, 'red-max-58-seriya');
  assert.ok(ps, 'система найдена, а не null');
  assert.equal(ps.id, 'red-max-58-seriya');
  assert.equal(ps.name, 'RED MAX 58 серия');
  assert.equal(ps.frameWidth, 70, 'ширина рамы — из конструктива системы');
  assert.equal(ps.sashWidth, 81, 'ширина створки — из конструктива');
  assert.equal(ps.mullionWidth, 82, 'ширина импоста — из конструктива');
  assert.equal(ps.beadWidth, 40, 'ширина штапика — из конструктива');
  assert.equal(ps.gap, 3, 'отрицательный glazingGap не переносится в зазор геометрии');

  // Неизвестная система по-прежнему не находится: ошибка, а не тихий дефолт.
  assert.equal(loadProfileSystemFromDb(db, 'nope'), null);
  // Знакомая ОДА находится и без записи в systems (старые базы/тесты).
  assert.equal(loadProfileSystemFromDb(db, 'oda-13-30').id, 'oda-13-30');
  db.close();
});

test('изоляция: печать применяет систему каждой позиции', () => {
  // В одном заказе могут быть изделия разных систем. Если применить настройки
  // один раз на документ, эскиз ПВХ-окна напечатается по настройкам дерева.
  const src = readFileSync(new URL('../src/print/documents.js', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('function sketchPages('));
  // Применение внутри цикла по позициям, а не до него.
  const loop = fn.indexOf('for (let i = 0; i < chunk.length');
  const apply = fn.indexOf('applyConstructiveFromDb');
  assert.ok(apply > 0, 'печать применяет настройки конструктива');
  assert.ok(loop > 0, 'цикл по позициям найден');
  assert.ok(apply > loop, 'применяет перед каждым эскизом, а не один раз');
  assert.match(fn, /item\?\.spec\?\.system/, 'по системе позиции');
});

test('изоляция: пересчёт черновиков ограничен системой', () => {
  // Правка конструктива ПВХ не должна трогать деревянные заказы: у них свои
  // размеры, и пересчёт менял бы суммы и дату изменения без причины.
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('function recalcDrafts'));
  const body = fn.slice(0, 1600);
  assert.match(body, /systemId/, 'принимает систему');
  assert.match(body, /resolveSystemId\(db, item\.spec\?\.system\)/, 'определяет систему позиции');
  assert.match(body, /some\(/, 'отбирает заказы с позициями этой системы');
});
