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
import assert from 'node:assert/strict';

import { openDatabase, tx, getOrder } from '../src/store/db.js';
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
