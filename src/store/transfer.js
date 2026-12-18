/**
 * Обмен данными: заказы, база материалов, фурнитура и настройки конструктора
 * в JSON.
 *
 * Зачем JSON, а не CSV. Заказ — это не плоская таблица: у каждой позиции своя
 * схема изделия (дерево контуров, материалы, цвета, заполнения), а у заказа —
 * табличные части (план, контакты, связи, состав). CSV для Excel уже есть
 * (`print/csv.js`), но он односторонний и теряет схему: из него нельзя
 * восстановить изделие. JSON переносит заказ целиком — с сохранёнными схемами,
 * поэтому импортированный заказ открывается в конструкторе и печатается так же,
 * как исходный.
 *
 * Формат — версионированный конверт с маркером:
 *
 *   { format: 'oknaprofi-order',        version: 1, exportedAt, order: {...} }
 *   { format: 'oknaprofi-materials',    version: 1, exportedAt, data: {...} }
 *   { format: 'oknaprofi-furniture',    version: 1, exportedAt, data: {...} }
 *   { format: 'oknaprofi-constructive', version: 1, exportedAt, data: {...} }
 *   { format: 'oknaprofi-systems',      version: 1, exportedAt, data: {...} }
 *
 * Маркер нужен, чтобы отличить свой файл от чужого и не пытаться разобрать
 * случайный JSON: при импорте проверяются и маркер, и версия. Четыре разных
 * маркера ещё и не дают скормить файл одного вида импорту другого.
 *
 * Деньги внутри — целые копейки, как во всей системе. Никаких float.
 */

import { randomUUID } from 'node:crypto';
import { sumCents } from '../core/money.js';
import { defaultSystemId, resolveSystemId } from './systems.js';
import { getOrder, tx, beginWork } from './db.js';

/** Маркер и версия формата заказа. */
export const ORDER_FORMAT = 'oknaprofi-order';
export const ORDER_VERSION = 1;

/** Маркер и версия формата базы материалов. */
export const MATERIALS_FORMAT = 'oknaprofi-materials';
export const MATERIALS_VERSION = 1;

/** Маркер и версия формата фурнитуры. */
export const FURNITURE_FORMAT = 'oknaprofi-furniture';
export const FURNITURE_VERSION = 1;

/** Маркер и версия формата настроек конструктора. */
export const CONSTRUCTIVE_FORMAT = 'oknaprofi-constructive';
export const CONSTRUCTIVE_VERSION = 1;

/** Маркер и версия формата систем. */
export const SYSTEMS_FORMAT = 'oknaprofi-systems';
export const SYSTEMS_VERSION = 1;

/** Маркер и версия формата справочника характеристик. */
export const CHARACTERISTICS_FORMAT = 'oknaprofi-characteristics';
export const CHARACTERISTICS_VERSION = 1;

/** Маркер и версия формата всех заказов. */
export const ORDERS_FORMAT = 'oknaprofi-orders';
export const ORDERS_VERSION = 1;

/** Маркер и версия единого файла обмена (несколько разделов в одном файле). */
export const BACKUP_FORMAT = 'oknaprofi-backup';
export const BACKUP_VERSION = 1;

/** Ошибка импорта с HTTP-статусом: клиент показывает текст как есть. */
function badRequest(message, code = 'bad_import') {
  return Object.assign(new Error(message), { status: 400, code });
}

// ─── Заказ ────────────────────────────────────────────────────────────

/**
 * Собрать переносимый образ заказа.
 *
 * Внутренние id (`orders.id`, `order_item.id`) в файл не попадают: они
 * локальные для этой базы, и при импорте в другую базу смысла не имеют.
 * Ссылки между позициями и заказом при импорте восстанавливаются заново.
 *
 * @param {object} order — результат store.getOrder
 * @returns {object} конверт с заказом
 */
export function exportOrderBundle(order) {
  if (!order) throw badRequest('заказ не найден', 'not_found');
  return {
    format: ORDER_FORMAT,
    version: ORDER_VERSION,
    exportedAt: new Date().toISOString(),
    app: 'ОкнаПрофи',
    order: {
      number: order.number,
      customer: order.customer ?? null,
      status: order.status ?? 'draft',
      note: order.note ?? null,
      // Сумму пишем для справки: при импорте она пересчитывается по позициям,
      // чтобы не приехать с чужой базой и не разойтись с содержимым.
      total: order.total ?? 0,
      createdAt: order.createdAt ?? null,
      deliveryState: order.deliveryState ?? null,
      approval: Boolean(order.approval),
      difficult: Boolean(order.difficult),
      // Архив — это состояние заказа, а не удаление: при переносе на другой
      // сервер он должен остаться в архиве, иначе всплывёт в рабочем списке.
      archivedAt: order.archivedAt ?? null,
      archivedBy: order.archivedBy ?? null,
      archiveReason: order.archiveReason ?? null,
      planning: order.planning ?? [],
      contacts: order.contacts ?? [],
      extraFields: order.extraFields ?? [],
      links: order.links ?? [],
      related: order.related ?? [],
      composition: order.composition ?? [],
      items: (order.items ?? []).map((it) => ({
        productId: it.productId ?? null,
        name: it.name ?? 'Изделие',
        width: it.width ?? null,
        height: it.height ?? null,
        quantity: it.quantity ?? 1,
        unitPrice: it.unitPrice ?? 0,
        total: it.total ?? 0,
        // Схема, строки спецификации, цвета — всё, что нужно конструктору и
        // печати. Без этого импортированный заказ открывался бы пустым.
        spec: it.spec ?? null,
      })),
    },
  };
}

/**
 * Проверить и нормализовать конверт заказа.
 *
 * Проверяем до записи в базу: частично импортированный заказ хуже, чем
 * понятная ошибка. Всё, что можно восстановить (суммы, количества), считаем
 * сами, а не берём на веру из файла.
 *
 * @param {object} raw
 * @returns {object} нормализованный заказ
 */
export function validateOrderBundle(raw) {
  if (!raw || typeof raw !== 'object') throw badRequest('файл пуст или не является JSON-объектом');
  if (raw.format !== ORDER_FORMAT) {
    throw badRequest(
      `это не файл заказа «ОкнаПрофи»: ожидался формат "${ORDER_FORMAT}", `
      + `получено "${raw.format ?? 'без маркера'}"`,
    );
  }
  if (Number(raw.version) > ORDER_VERSION) {
    throw badRequest(
      `файл создан более новой версией программы (версия формата ${raw.version}, `
      + `поддерживается до ${ORDER_VERSION})`,
    );
  }
  const src = raw.order;
  if (!src || typeof src !== 'object') throw badRequest('в файле нет раздела order');

  const items = Array.isArray(src.items) ? src.items : [];
  if (!items.length) throw badRequest('в заказе нет ни одной позиции');

  const normalized = items.map((it, i) => {
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const quantity = Math.max(0, num(it?.quantity ?? 1));
    const unitPrice = Math.trunc(num(it?.unitPrice));
    // Сумма позиции — цена × количество. Если в файле сумма есть и совпадает
    // с расчётом, берём её; иначе считаем сами (округление half-up).
    const computed = Math.round(unitPrice * quantity + Number.EPSILON);
    const total = Number.isFinite(Number(it?.total)) && Math.abs(num(it.total) - computed) <= 1
      ? Math.trunc(num(it.total))
      : computed;
    const spec = it?.spec && typeof it.spec === 'object' ? it.spec : null;
    return {
      productId: it?.productId ?? null,
      name: String(it?.name ?? '').trim() || `Позиция ${i + 1}`,
      width: Number.isFinite(Number(it?.width)) ? Number(it.width) : null,
      height: Number.isFinite(Number(it?.height)) ? Number(it.height) : null,
      quantity,
      unitPrice,
      total,
      spec,
    };
  });

  return {
    number: src.number ? String(src.number) : null,
    customer: src.customer ? String(src.customer) : null,
    status: src.status ? String(src.status) : 'draft',
    note: src.note ? String(src.note) : null,
    createdAt: src.createdAt ? String(src.createdAt) : null,
    deliveryState: src.deliveryState ? String(src.deliveryState) : null,
    approval: Boolean(src.approval),
    difficult: Boolean(src.difficult),
    archivedAt: src.archivedAt ? String(src.archivedAt) : null,
    archivedBy: src.archivedBy ? String(src.archivedBy) : null,
    archiveReason: src.archiveReason ? String(src.archiveReason) : null,
    planning: Array.isArray(src.planning) ? src.planning : [],
    contacts: Array.isArray(src.contacts) ? src.contacts : [],
    extraFields: Array.isArray(src.extraFields) ? src.extraFields : [],
    links: Array.isArray(src.links) ? src.links : [],
    related: Array.isArray(src.related) ? src.related : [],
    composition: Array.isArray(src.composition) ? src.composition : [],
    items,
    total: sumCents(normalized.map((it) => it.total)),
    _normalizedItems: normalized,
  };
}

/**
 * Свободный номер заказа на основе желаемого.
 *
 * Если номер из файла занят, добавляем суффикс «-2», «-3»… Номер заказа —
 * уникальный ключ, и молча перезаписать чужой заказ нельзя.
 *
 * @param {object} db
 * @param {string|null} wanted
 * @returns {string}
 */
export function freeOrderNumber(db, wanted) {
  const base = wanted && String(wanted).trim() ? String(wanted).trim() : null;
  if (!base) return null;
  const taken = (n) => Boolean(db.prepare('SELECT 1 AS x FROM orders WHERE number = ?').get(n));
  if (!taken(base)) return base;
  for (let i = 2; i < 1000; i += 1) {
    const next = `${base}-${i}`;
    if (!taken(next)) return next;
  }
  return `${base}-${randomUUID().slice(0, 8)}`;
}

// ─── База материалов ──────────────────────────────────────────────────

/** Таблицы базы материалов в порядке вставки (сначала справочники). */
const MATERIAL_TABLES = [
  'mat_groups',
  'mat_units',
  'mat_attr_groups',
  'mat_attrs',
  'mat_attr_aliases',
  'mat_items',
  'mat_values',
  // Принадлежность материалов системам: без неё импортированный справочник
  // не попал бы ни в один каталог, и в конструкторе было бы пусто.
  'system_items',
];

/**
 * Собрать переносимый образ базы материалов.
 *
 * Экспортируются все справочники целиком, а не только материалы: без
 * характеристик, групп и единиц материал некуда положить — значения
 * ссылаются на `mat_attrs`, а те на группы.
 *
 * @param {object} db
 * @returns {object} конверт с базой
 */
export function exportMaterialsBundle(db, opts = {}) {
  // Фильтр по материалам нужен единому файлу обмена: «Материалы» и «Цвета» —
  // это одна таблица mat_items, разделённая по группе mg-colors. Без фильтра
  // выгрузка материалов утащила бы цвета, даже если галочка «Цвета» снята.
  const itemFilter = typeof opts.itemFilter === 'function' ? opts.itemFilter : null;
  const data = {};
  const counts = {};

  // Справочник систем: связи system_items ссылаются на них, и без него
  // импорт не смог бы создать связи в базе, где этих систем ещё нет.
  data.systems = db.prepare('SELECT id, code, name, note, sorting FROM systems ORDER BY sorting, name').all();
  counts.systems = data.systems.length;

  const allItems = db.prepare('SELECT * FROM mat_items').all();
  const items = itemFilter ? allItems.filter(itemFilter) : allItems;
  const itemIds = new Set(items.map((r) => r.id));

  for (const table of MATERIAL_TABLES) {
    if (table === 'mat_items') {
      data[table] = items;
      counts[table] = items.length;
      continue;
    }
    if (table === 'mat_values') {
      const rows = db.prepare('SELECT * FROM mat_values').all()
        .filter((r) => !itemFilter || itemIds.has(r.item_id));
      data[table] = rows;
      counts[table] = rows.length;
      continue;
    }
    if (table === 'system_items') {
      const rows = db.prepare('SELECT * FROM system_items').all()
        .filter((r) => !itemFilter || itemIds.has(r.item_id));
      data[table] = rows;
      counts[table] = rows.length;
      continue;
    }
    if (table === 'mat_groups') {
      // Группы — только те, на которые ссылаются выгружаемые материалы:
      // цвета и материалы делят справочник групп, и лишняя группа в разделе
      // «Цвета» выглядела бы как данные, которых в разделе нет.
      const rows = db.prepare('SELECT * FROM mat_groups').all()
        .filter((g) => !itemFilter || items.some((it) => it.group_id === g.id));
      data[table] = rows;
      counts[table] = rows.length;
      continue;
    }
    // Единицы, характеристики и их группы — маленькие справочники, без
    // которых материалы не описать. Берём целиком.
    const rows = db.prepare(`SELECT * FROM ${table}`).all();
    data[table] = rows;
    counts[table] = rows.length;
  }

  // Фотографии — отдельной секцией и в base64.
  //
  // В JSON байтов нет, поэтому BLOB кодируется в base64 (+33% объёма). Без
  // этой секции выгрузка базы теряла бы фото молча: материал переносится, а
  // картинка к нему — нет, и заметить это можно только открыв карточку.
  //
  // Секция необязательная: файл без неё читается как раньше, поэтому старые
  // выгрузки и выгрузки без фото остаются совместимыми.
  try {
    const photos = db.prepare('SELECT * FROM mat_item_photos ORDER BY item_id, sorting, id').all()
      .filter((r) => !itemFilter || itemIds.has(r.item_id));
    data.mat_item_photos = photos.map((r) => ({
      ...r,
      // Buffer → base64. node:sqlite отдаёт Uint8Array, приводим явно.
      data: Buffer.from(r.data).toString('base64'),
      encoding: 'base64',
    }));
    counts.mat_item_photos = data.mat_item_photos.length;
  } catch {
    // Таблицы фото может не быть (база до миграции 033) — выгружаем без них.
    data.mat_item_photos = [];
    counts.mat_item_photos = 0;
  }
  return {
    format: MATERIALS_FORMAT,
    version: MATERIALS_VERSION,
    exportedAt: new Date().toISOString(),
    app: 'ОкнаПрофи',
    counts,
    data,
  };
}

/**
 * Проверить конверт базы материалов.
 *
 * @param {object} raw
 * @returns {{data: object, counts: object}}
 */
export function validateMaterialsBundle(raw) {
  if (!raw || typeof raw !== 'object') throw badRequest('файл пуст или не является JSON-объектом');
  if (raw.format !== MATERIALS_FORMAT) {
    throw badRequest(
      `это не файл базы материалов «ОкнаПрофи»: ожидался формат "${MATERIALS_FORMAT}", `
      + `получено "${raw.format ?? 'без маркера'}"`,
    );
  }
  if (Number(raw.version) > MATERIALS_VERSION) {
    throw badRequest(
      `файл создан более новой версией программы (версия формата ${raw.version}, `
      + `поддерживается до ${MATERIALS_VERSION})`,
    );
  }
  const data = raw.data;
  if (!data || typeof data !== 'object') throw badRequest('в файле нет раздела data');

  const items = Array.isArray(data.mat_items) ? data.mat_items : [];
  if (!items.length) throw badRequest('в файле нет ни одного материала');
  // Характеристики обязательны: значения ссылаются на них, без них импорт
  // создал бы материалы без свойств — их нечем описать.
  if (!Array.isArray(data.mat_attrs)) throw badRequest('в файле нет раздела характеристик (mat_attrs)');

  const counts = {};
  counts.systems = Array.isArray(data.systems) ? data.systems.length : 0;
  for (const table of MATERIAL_TABLES) {
    const rows = data[table];
    counts[table] = Array.isArray(rows) ? rows.length : 0;
    if (rows !== undefined && !Array.isArray(rows)) {
      throw badRequest(`раздел ${table} должен быть массивом`);
    }
  }
  if (data.systems !== undefined && !Array.isArray(data.systems)) {
    throw badRequest('раздел systems должен быть массивом');
  }
  // Фото — необязательный раздел: старые выгрузки его не содержат.
  if (data.mat_item_photos !== undefined && !Array.isArray(data.mat_item_photos)) {
    throw badRequest('раздел mat_item_photos должен быть массивом');
  }
  counts.mat_item_photos = Array.isArray(data.mat_item_photos) ? data.mat_item_photos.length : 0;
  return { data, counts };
}

/** Колонки таблицы — по фактической схеме базы, а не по списку в коде. */
function columnsOf(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name);
}

/**
 * Вставить или обновить строки таблицы по первичному ключу.
 *
 * Колонки берём из схемы базы: файл мог быть сделан другой версией, и лишние
 * поля из него нужно отбросить, а недостающие — заполнить значениями по
 * умолчанию. Так импорт не падает на несовпадении наборов полей.
 *
 * @param {object} db
 * @param {string} table
 * @param {object[]} rows
 * @param {string[]} key — колонки первичного ключа
 * @param {string[]} [skip] — колонки, которые не перезаписываем при обновлении
 * @returns {{created:number, updated:number, skipped:number}}
 */
function upsertRows(db, table, rows, key, skip = []) {
  const cols = columnsOf(db, table);
  const usable = cols.filter((c) => c !== undefined);
  const keyCols = key.filter((k) => usable.includes(k));
  if (!keyCols.length) throw badRequest(`таблица ${table}: не найдены ключевые колонки`);

  const insertCols = usable;
  const insertSql = `INSERT INTO ${table} (${insertCols.join(', ')}) `
    + `VALUES (${insertCols.map(() => '?').join(', ')})`;
  const updateCols = usable.filter((c) => !keyCols.includes(c) && !skip.includes(c));
  const updateSql = updateCols.length
    ? `UPDATE ${table} SET ${updateCols.map((c) => `${c} = ?`).join(', ')} WHERE ${keyCols.map((c) => `${c} = ?`).join(' AND ')}`
    : null;
  const existsSql = `SELECT 1 AS x FROM ${table} WHERE ${keyCols.map((c) => `${c} = ?`).join(' AND ')}`;

  const insertStmt = db.prepare(insertSql);
  const updateStmt = updateSql ? db.prepare(updateSql) : null;
  const existsStmt = db.prepare(existsSql);

  let created = 0;
  let updated = 0;
  let skipped = 0;

  for (const row of rows) {
    if (!row || typeof row !== 'object') { skipped += 1; continue; }
    // Значения приводим к тому, что понимает SQLite: объекты и массивы в
    // колонках не хранятся, поэтому сериализуем в JSON-строку.
    const vals = insertCols.map((c) => {
      const v = row[c];
      if (v === undefined) return null;
      if (v && typeof v === 'object') return JSON.stringify(v);
      return v;
    });
    const keyVals = keyCols.map((k) => row[k]);
    if (keyVals.some((v) => v === undefined || v === null)) { skipped += 1; continue; }

    if (existsStmt.get(...keyVals)) {
      if (updateStmt) updateStmt.run(...updateCols.map((c) => {
        const v = row[c];
        if (v === undefined) return null;
        if (v && typeof v === 'object') return JSON.stringify(v);
        return v;
      }), ...keyVals);
      updated += 1;
    } else {
      insertStmt.run(...vals);
      created += 1;
    }
  }
  return { created, updated, skipped };
}

/** Первичные ключи таблиц базы материалов. */
const MATERIAL_KEYS = {
  mat_groups: ['id'],
  mat_units: ['code'],
  mat_attr_groups: ['id'],
  mat_attrs: ['id'],
  mat_attr_aliases: ['id'],
  mat_items: ['id'],
  // Значение характеристики — это пара «материал + характеристика».
  mat_values: ['item_id', 'attr_id'],
  // Принадлежность материала системе — пара «система + материал».
  system_items: ['system_id', 'item_id'],
};

/**
 * Импортировать базу материалов.
 *
 * Режимы:
 *   merge   — добавить и обновить (по умолчанию). Существующие материалы,
 *             которых нет в файле, остаются на месте.
 *   replace — сначала очистить справочники, затем залить из файла. Нужен,
 *             чтобы получить ровно ту базу, что в файле.
 *
 * `mat_values` при обновлении не трогаем через upsert: пары «материал +
 * характеристика» проще удалить и вставить заново, иначе у материала
 * остались бы значения от прежней версии файла.
 *
 * @param {object} db
 * @param {object} raw — конверт
 * @param {{mode?: 'merge'|'replace'}} [opts]
 * @returns {{mode:string, counts:object, created:object, updated:object, skipped:object, items:number}}
 */
export function importMaterialsBundle(db, raw, opts = {}) {
  const mode = opts.mode === 'replace' ? 'replace' : 'merge';
  // Область замены. Материалы и цвета живут в одной таблице mat_items и
  // делят справочники групп, характеристик и единиц. В едином файле обмена
  // это два разных раздела: «заменить материалы» не должно сносить цвета (и
  // наоборот). По умолчанию — весь каталог, как было в отдельном файле.
  const scope = opts.scope === 'colors' || opts.scope === 'non-colors' ? opts.scope : 'all';
  const { data } = validateMaterialsBundle(raw);

  // Проверяем ссылочную целостность до записи: значения обязаны ссылаться на
  // материалы и характеристики из того же файла (или уже существующие).
  const itemIds = new Set((data.mat_items ?? []).map((r) => r?.id).filter(Boolean));
  const attrIds = new Set((data.mat_attrs ?? []).map((r) => r?.id).filter(Boolean));
  const orphanValues = (data.mat_values ?? []).filter((v) => {
    if (!v?.item_id || !v?.attr_id) return true;
    const itemOk = itemIds.has(v.item_id)
      || Boolean(db.prepare('SELECT 1 AS x FROM mat_items WHERE id = ?').get(v.item_id));
    const attrOk = attrIds.has(v.attr_id)
      || Boolean(db.prepare('SELECT 1 AS x FROM mat_attrs WHERE id = ?').get(v.attr_id));
    return !itemOk || !attrOk;
  });
  if (orphanValues.length) {
    throw badRequest(
      `в файле ${orphanValues.length} значений характеристик ссылаются на материалы `
      + 'или характеристики, которых нет ни в файле, ни в базе',
      'broken_reference',
    );
  }

  const result = {
    mode,
    counts: {},
    created: {},
    updated: {},
    skipped: {},
    items: 0,
  };

  // Всё в одной транзакции: при ошибке база остаётся прежней, а не наполовину
  // залитой.
  const work = beginWork(db);
  try {
    if (mode === 'replace') {
      if (scope === 'all') {
        // Порядок обратный вставке: сначала зависимые таблицы.
        for (const table of [...MATERIAL_TABLES].reverse()) db.exec(`DELETE FROM ${table}`);
      } else {
        // Заменяем только свою часть каталога. Удаляем материалы области и
        // всё, что на них ссылается; справочники (группы, единицы,
        // характеристики) остаются — их делят оба раздела, и их значения
        // обновятся ниже обычным upsert.
        const victims = db.prepare('SELECT id, group_id FROM mat_items').all()
          .filter((it) => (scope === 'colors'
            ? it.group_id === 'mg-colors'
            : it.group_id !== 'mg-colors'));
        const delItem = db.prepare('DELETE FROM mat_items WHERE id = ?');
        const delVal = db.prepare('DELETE FROM mat_values WHERE item_id = ?');
        const delLink = db.prepare('DELETE FROM system_items WHERE item_id = ?');
        let delPhoto = null;
        try { delPhoto = db.prepare('DELETE FROM mat_item_photos WHERE item_id = ?'); } catch { delPhoto = null; }
        for (const it of victims) {
          delVal.run(it.id);
          if (delPhoto) delPhoto.run(it.id);
          delLink.run(it.id);
          delItem.run(it.id);
        }
      }
    }

    // Системы из файла: создаём недостающие, существующие не трогаем. Связи
    // system_items ссылаются на них, и без этого шага импорт в чистую базу
    // потерял бы принадлежность материалов системам.
    const nowSys = new Date().toISOString();
    for (const sys of data.systems ?? []) {
      const id = String(sys?.id ?? '').trim();
      const name = String(sys?.name ?? '').trim();
      if (!id || !name) continue;
      if (db.prepare('SELECT 1 AS x FROM systems WHERE id = ?').get(id)) continue;
      db.prepare(`INSERT INTO systems (id, code, name, note, sorting, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?)`).run(
        id, sys.code ?? null, name, sys.note ?? null,
        Number.isFinite(Number(sys.sorting)) ? Number(sys.sorting) : 100, nowSys, nowSys,
      );
    }

    for (const table of MATERIAL_TABLES) {
      const rows = data[table] ?? [];
      result.counts[table] = rows.length;
      if (table === 'mat_values') {
        // Значения перезаписываем целиком по материалу: удаляем старые пары
        // для тех материалов, что есть в файле, и вставляем новые.
        const byItem = new Map();
        for (const v of rows) {
          if (!v?.item_id || !v?.attr_id) continue;
          if (!byItem.has(v.item_id)) byItem.set(v.item_id, []);
          byItem.get(v.item_id).push(v);
        }
        const del = db.prepare('DELETE FROM mat_values WHERE item_id = ?');
        const ins = db.prepare(
          'INSERT INTO mat_values (item_id, attr_id, value_num, value_text, value_bool) VALUES (?,?,?,?,?)',
        );
        let written = 0;
        for (const [itemId, list] of byItem) {
          del.run(itemId);
          for (const v of list) {
            ins.run(v.item_id, v.attr_id,
              v.value_num ?? null, v.value_text ?? null, v.value_bool ?? null);
            written += 1;
          }
        }
        result.created[table] = written;
        result.updated[table] = 0;
        result.skipped[table] = rows.length - written;
        continue;
      }
      const r = upsertRows(db, table, rows, MATERIAL_KEYS[table] ?? ['id']);
      result.created[table] = r.created;
      result.updated[table] = r.updated;
      result.skipped[table] = r.skipped;
    }

    // Фотографии: после материалов, потому что ссылаются на них. Пишем
    // напрямую, а не через upsertRows: там значения приводятся к строкам, а
    // BLOB нужно декодировать из base64.
    //
    // При replace фото из файла заменяют все прежние; при merge — только
    // фото тех материалов, что есть в файле (у остальных сохраняются).
    const photoRows = Array.isArray(data.mat_item_photos) ? data.mat_item_photos : [];
    if (photoRows.length) {
      try {
        // При замене всего каталога чистим все фото; при замене области
        // фото удалённых материалов уже удалены выше, а фото материалов из
        // файла перезапишутся ниже (DELETE по item_id в ветке merge).
        if (mode === 'replace' && scope === 'all') db.exec('DELETE FROM mat_item_photos');
        const touched = new Set(photoRows.map((r) => r?.item_id).filter(Boolean));
        if (mode !== 'replace' || scope !== 'all') {
          const del = db.prepare('DELETE FROM mat_item_photos WHERE item_id = ?');
          for (const itemId of touched) del.run(itemId);
        }
        const ins = db.prepare(`INSERT OR REPLACE INTO mat_item_photos
          (id, item_id, mime, name, width, height, size_bytes, data, sorting, created_at, created_by)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
        let written = 0;
        for (const r of photoRows) {
          if (!r?.id || !r?.item_id) continue;
          // Материала может не быть в базе — фото пропускаем, импорт не падает.
          if (!db.prepare('SELECT 1 AS x FROM mat_items WHERE id = ?').get(r.item_id)) continue;
          const buf = Buffer.from(String(r.data ?? ''), 'base64');
          if (!buf.length) continue;
          ins.run(
            r.id, r.item_id, r.mime ?? 'image/jpeg', r.name ?? null,
            r.width ?? null, r.height ?? null, buf.length, buf,
            Number.isFinite(Number(r.sorting)) ? Number(r.sorting) : 100,
            r.created_at ?? new Date().toISOString(), r.created_by ?? null,
          );
          written += 1;
        }
        result.created.mat_item_photos = written;
        result.updated.mat_item_photos = 0;
        result.skipped.mat_item_photos = photoRows.length - written;
      } catch (e) {
        // Таблицы фото нет (старая схема) — материалы импортированы, фото нет.
        result.created.mat_item_photos = 0;
        result.skipped.mat_item_photos = photoRows.length;
        console.warn('Фото не импортированы:', e.message);
      }
    }

    result.items = result.counts.mat_items ?? 0;
    work.commit();
  } catch (e) {
    work.rollback();
    throw e;
  }
  return result;
}

/**
 * Импортировать заказ.
 *
 * @param {object} db
 * @param {object} raw — конверт
 * @param {object} store — модуль store/db.js (чтобы не дублировать SQL)
 * @param {{keepNumber?: boolean}} [opts]
 * @returns {{order: object, number: string, renamed: boolean}}
 */
export function importOrderBundle(db, raw, store, opts = {}) {
  const order = validateOrderBundle(raw);
  const items = order._normalizedItems;
  const keepNumber = opts.keepNumber !== false;

  // Номер: если из файла и он свободен — берём его; если занят или его нет —
  // выдаём следующий свободный. Молча перезаписать чужой заказ нельзя.
  let number;
  let renamed = false;
  if (keepNumber && order.number) {
    number = freeOrderNumber(db, order.number);
    renamed = number !== order.number;
  } else {
    number = store.nextOrderNumber(db);
    renamed = Boolean(order.number) && number !== order.number;
  }

  const id = store.tx(db, () => {
    const orderId = store.createOrder(db, {
      number,
      customer: order.customer,
      status: order.status,
      note: order.note,
      total: order.total,
    });
    for (const it of items) store.addOrderItem(db, orderId, it);
    if (order.approval || order.difficult) {
      db.prepare('UPDATE orders SET approval = ?, difficult = ? WHERE id = ?')
        .run(order.approval ? 1 : 0, order.difficult ? 1 : 0, orderId);
    }
    if (order.archivedAt) {
      db.prepare('UPDATE orders SET archived_at = ?, archived_by = ?, archive_reason = ? WHERE id = ?')
        .run(order.archivedAt, order.archivedBy ?? null, order.archiveReason ?? null, orderId);
    }
    return orderId;
  });

  // Табличные части — ОТДЕЛЬНЫМ вызовом, уже после создания заказа.
  //
  // setOrderSections открывает собственную транзакцию. Теперь вложенный tx —
  // это SAVEPOINT, поэтому вызов безопасен и внутри общей транзакции
  // импорта. Сбой табличных частей по-прежнему не отменяет заказ: позиции
  // уже записаны, заказ важнее.
  const sections = {};
  if (order.deliveryState) sections.deliveryState = order.deliveryState;
  if (order.planning.length) sections.planning = order.planning;
  if (order.contacts.length) sections.contacts = order.contacts;
  if (order.extraFields.length) sections.extraFields = order.extraFields;
  if (order.links.length) sections.links = order.links;
  if (order.related.length) sections.related = order.related;
  if (order.composition.length) sections.composition = order.composition;
  if (Object.keys(sections).length) {
    try {
      store.setOrderSections(db, id, sections);
    } catch {
      // Раздел мог не пройти проверку (например, дата плана в старом
      // формате). Заказ с позициями уже создан — это главное.
    }
  }

  return { order: store.getOrder(db, id), number, renamed };
}

// ─── Фурнитура ────────────────────────────────────────────────────────

/**
 * Таблицы фурнитуры в порядке вставки.
 *
 * furn_sets — это и папки систем, и наборы, и пресеты: одна таблица на все
 * три роли, различаются флагами is_folder / is_set. Состав набора и правила
 * открывания лежат в отдельных таблицах и ссылаются на набор по ref.
 */
const FURNITURE_TABLES = [
  'furn_sets', 'furn_spec', 'furn_open_tunes', 'furn_restrictions',
  // Принадлежность узлов каталога системам: без неё импортированная
  // фурнитура не попала бы в конструктор ни одной системы.
  'system_furniture',
];

/** Таблицы состава: их содержимое принадлежит набору целиком. */
const FURNITURE_CHILD_TABLES = ['furn_spec', 'furn_open_tunes', 'furn_restrictions'];

/** Ключ таблицы фурнитуры. */
const FURNITURE_KEYS = {
  furn_sets: ['ref'],
};

/**
 * Собрать переносимый образ фурнитуры.
 *
 * Экспортируется весь каталог: папки систем, наборы, пресеты, состав наборов,
 * правила открывания и ограничения. Пресет без набора бесполезен, а набор без
 * состава — пустышка, поэтому берём всё сразу.
 *
 * @param {object} db
 * @returns {object} конверт с фурнитурой
 */
export function exportFurnitureBundle(db) {
  const data = {};
  const counts = {};
  // Системы: связи system_furniture ссылаются на них.
  data.systems = db.prepare('SELECT id, code, name, note, sorting FROM systems ORDER BY sorting, name').all();
  counts.systems = data.systems.length;
  for (const table of FURNITURE_TABLES) {
    const rows = db.prepare(`SELECT * FROM ${table}`).all();
    data[table] = rows;
    counts[table] = rows.length;
  }
  // Сводка по ролям: в файле это одна таблица, а человеку нужно видеть,
  // сколько там папок, наборов и пресетов.
  const sets = data.furn_sets ?? [];
  counts.folders = sets.filter((s) => s.is_folder).length;
  counts.presets = sets.filter((s) => !s.is_folder && !s.is_set).length;
  counts.kits = sets.filter((s) => !s.is_folder && s.is_set).length;
  return {
    format: FURNITURE_FORMAT,
    version: FURNITURE_VERSION,
    exportedAt: new Date().toISOString(),
    app: 'ОкнаПрофи',
    counts,
    data,
  };
}

/**
 * Проверить конверт фурнитуры.
 *
 * @param {object} raw
 * @returns {{data: object, counts: object}}
 */
export function validateFurnitureBundle(raw) {
  if (!raw || typeof raw !== 'object') throw badRequest('файл пуст или не является JSON-объектом');
  if (raw.format !== FURNITURE_FORMAT) {
    throw badRequest(
      `это не файл фурнитуры «ОкнаПрофи»: ожидался формат "${FURNITURE_FORMAT}", `
      + `получено "${raw.format ?? 'без маркера'}"`,
    );
  }
  if (Number(raw.version) > FURNITURE_VERSION) {
    throw badRequest(
      `файл создан более новой версией программы (версия формата ${raw.version}, `
      + `поддерживается до ${FURNITURE_VERSION})`,
    );
  }
  const data = raw.data;
  if (!data || typeof data !== 'object') throw badRequest('в файле нет раздела data');

  const sets = Array.isArray(data.furn_sets) ? data.furn_sets : [];
  if (!sets.length) throw badRequest('в файле нет ни одного узла каталога фурнитуры');

  const counts = {};
  counts.systems = Array.isArray(data.systems) ? data.systems.length : 0;
  for (const table of FURNITURE_TABLES) {
    const rows = data[table];
    counts[table] = Array.isArray(rows) ? rows.length : 0;
    if (rows !== undefined && !Array.isArray(rows)) {
      throw badRequest(`раздел ${table} должен быть массивом`);
    }
  }
  if (data.systems !== undefined && !Array.isArray(data.systems)) {
    throw badRequest('раздел systems должен быть массивом');
  }
  return { data, counts };
}

/**
 * Ссылки состава на материалы, которых нет в базе.
 *
 * `furn_spec.nom_ref` — это ссылка на материал детали (ножницы, петли,
 * накладка). В старой базе она хранится в `mat_items.legacy_ref`, в новой —
 * может быть и прямым `id`. Если материала нет, строка состава останется, но
 * деталь не попадёт в спецификацию: считаем такие ссылки и сообщаем.
 *
 * Импорт из-за них не отменяем: материалы можно залить и после фурнитуры, а
 * потерять весь каталог из-за одной отсутствующей детали хуже.
 *
 * @param {object} db
 * @param {object[]} rows — строки furn_spec
 * @returns {{total:number, resolved:number, missing:string[]}}
 */
export function unresolvedFurnitureMaterials(db, rows) {
  const missing = new Set();
  let resolved = 0;
  for (const r of rows) {
    const ref = r?.nom_ref;
    if (!ref) continue;
    const hit = db.prepare('SELECT 1 AS x FROM mat_items WHERE id = ? OR legacy_ref = ?').get(ref, ref);
    if (hit) resolved += 1;
    else missing.add(String(ref));
  }
  return {
    total: rows.length,
    resolved,
    missing: [...missing],
  };
}

/**
 * Импортировать фурнитуру.
 *
 * Режимы:
 *   merge   — добавить и обновить наборы по ref (по умолчанию). Наборы, которых
 *             нет в файле, остаются; у наборов из файла состав заменяется
 *             целиком — иначе старые строки смешались бы с новыми.
 *   replace — сначала очистить каталог фурнитуры, затем залить из файла.
 *
 * Состав и правила заменяются, а не дополняются: строка состава — это не
 * сущность с идентификатором, а часть набора. Дополнение дало бы дубли
 * деталей, и спецификация считала бы их дважды.
 *
 * @param {object} db
 * @param {object} raw — конверт
 * @param {{mode?: 'merge'|'replace'}} [opts]
 * @returns {object}
 */
export function importFurnitureBundle(db, raw, opts = {}) {
  const mode = opts.mode === 'replace' ? 'replace' : 'merge';
  const { data } = validateFurnitureBundle(raw);

  const result = {
    mode,
    counts: {},
    created: {},
    updated: {},
    skipped: {},
    folders: 0,
    presets: 0,
    kits: 0,
    // Ссылки состава на материалы: сколько нашли и чего не хватает.
    materials: { total: 0, resolved: 0, missing: [] },
  };

  const work = beginWork(db);
  try {
    // furn_sets ссылается сам на себя (furn_set_ref → furn_sets.ref): пресет
    // указывает на набор, а набор — на папку системы. В файле порядок строк
    // произвольный, поэтому при вставке ссылка может опережать цель и FK
    // падал бы. defer_foreign_keys откладывает проверку до COMMIT — к этому
    // моменту все узлы уже на месте.
    db.exec('PRAGMA defer_foreign_keys = ON');

    if (mode === 'replace') {
      // Обратный порядок: сначала зависимые таблицы, потом сами наборы.
      for (const table of [...FURNITURE_TABLES].reverse()) db.exec(`DELETE FROM ${table}`);
    }

    // Системы из файла: создаём недостающие. Связи system_furniture ссылаются
    // на них, и без этого шага фурнитура не попала бы ни в одну систему.
    const nowSys = new Date().toISOString();
    for (const sys of data.systems ?? []) {
      const id = String(sys?.id ?? '').trim();
      const name = String(sys?.name ?? '').trim();
      if (!id || !name) continue;
      if (db.prepare('SELECT 1 AS x FROM systems WHERE id = ?').get(id)) continue;
      db.prepare(`INSERT INTO systems (id, code, name, note, sorting, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?)`).run(
        id, sys.code ?? null, name, sys.note ?? null,
        Number.isFinite(Number(sys.sorting)) ? Number(sys.sorting) : 100, nowSys, nowSys,
      );
    }

    // 1. Узлы каталога: папки, наборы, пресеты.
    const setRows = data.furn_sets ?? [];
    result.counts.furn_sets = setRows.length;
    const setsRes = upsertRows(db, 'furn_sets', setRows, FURNITURE_KEYS.furn_sets);
    result.created.furn_sets = setsRes.created;
    result.updated.furn_sets = setsRes.updated;
    result.skipped.furn_sets = setsRes.skipped;
    result.folders = setRows.filter((s) => s.is_folder).length;
    result.presets = setRows.filter((s) => !s.is_folder && !s.is_set).length;
    result.kits = setRows.filter((s) => !s.is_folder && s.is_set).length;

    // 2. Состав наборов и правила: заменяем целиком по каждому набору из файла.
    const touchedSets = new Set(setRows.map((s) => s?.ref).filter(Boolean));
    for (const table of FURNITURE_CHILD_TABLES) {
      const rows = data[table] ?? [];
      result.counts[table] = rows.length;

      const bySet = new Map();
      for (const r of rows) {
        if (!r?.set_ref) { result.skipped[table] = (result.skipped[table] ?? 0) + 1; continue; }
        if (!bySet.has(r.set_ref)) bySet.set(r.set_ref, []);
        bySet.get(r.set_ref).push(r);
      }

      const cols = columnsOf(db, table).filter((c) => c !== 'id');
      const del = db.prepare(`DELETE FROM ${table} WHERE set_ref = ?`);
      const ins = db.prepare(
        `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      );

      let written = 0;
      for (const [setRef, list] of bySet) {
        // Чистим только наборы, которые есть в файле: в режиме merge состав
        // остальных наборов должен остаться нетронутым.
        if (!touchedSets.has(setRef)) continue;
        del.run(setRef);
        for (const r of list) {
          ins.run(...cols.map((c) => {
            const v = r[c];
            if (v === undefined) return null;
            if (v && typeof v === 'object') return JSON.stringify(v);
            return v;
          }));
          written += 1;
        }
      }
      result.created[table] = written;
      result.updated[table] = 0;
      result.skipped[table] = (result.skipped[table] ?? 0) + (rows.length - written);
    }

    // 3. Принадлежность узлов каталога системам. Заменяем по каждому узлу из
    //    файла: как и состав, это часть узла, а не отдельная сущность.
    const linkRows = data.system_furniture ?? [];
    result.counts.system_furniture = linkRows.length;
    if (linkRows.length) {
      const touched = new Set(linkRows.map((r) => r?.set_ref).filter(Boolean));
      const del = db.prepare('DELETE FROM system_furniture WHERE set_ref = ?');
      const ins = db.prepare('INSERT OR IGNORE INTO system_furniture (system_id, set_ref) VALUES (?, ?)');
      let linked = 0;
      for (const ref of touched) del.run(ref);
      for (const r of linkRows) {
        if (!r?.set_ref || !r?.system_id) continue;
        // Узел и система могли не приехать (или уже быть) — связь создастся
        // только если обе записи существуют.
        const setOk = db.prepare('SELECT 1 AS x FROM furn_sets WHERE ref = ?').get(r.set_ref);
        const sysOk = db.prepare('SELECT 1 AS x FROM systems WHERE id = ?').get(r.system_id);
        if (!setOk || !sysOk) continue;
        ins.run(r.system_id, r.set_ref);
        linked += 1;
      }
      result.created.system_furniture = linked;
      result.updated.system_furniture = 0;
      result.skipped.system_furniture = linkRows.length - linked;
    }

    // 4. Сверка состава с базой материалов — после вставки, по фактическим
    //    строкам: так видно и то, что приехало, и то, чего не хватает.
    const specRows = db.prepare('SELECT nom_ref FROM furn_spec').all();
    result.materials = unresolvedFurnitureMaterials(db, specRows);

    work.commit();
  } catch (e) {
    work.rollback();
    throw e;
  }
  return result;
}

// ─── Настройки конструктора ───────────────────────────────────────────

/** Таблицы настроек конструктора: обе — «ключ → значение». */
const CONSTRUCTIVE_TABLES = ['constructive_settings', 'constructive_colors'];

/**
 * Собрать переносимый образ настроек конструктора.
 *
 * Это размеры конструктива (ширины профилей, отступы, зазоры), правила обрезки
 * углов, параметры визуализации и цвета слоёв. По ним конструктор строит
 * геометрию и считает спецификацию — с другими настройками то же изделие
 * выйдет другим.
 *
 * @param {object} db
 * @returns {object} конверт с настройками
 */
export function exportConstructiveBundle(db) {
  const data = {};
  const counts = {};
  // Настройки принадлежат системе, поэтому выгружаем их вместе с системами:
  // без списка систем импорт не знал бы, куда класть настройки чужой системы.
  data.systems = db.prepare('SELECT id, code, name, note, sorting FROM systems ORDER BY sorting, name').all();
  counts.systems = data.systems.length;
  for (const table of CONSTRUCTIVE_TABLES) {
    const rows = db.prepare(`SELECT system_id, key, value FROM ${table} ORDER BY system_id, key`).all();
    data[table] = rows;
    counts[table] = rows.length;
  }
  return {
    format: CONSTRUCTIVE_FORMAT,
    version: CONSTRUCTIVE_VERSION,
    exportedAt: new Date().toISOString(),
    app: 'ОкнаПрофи',
    counts,
    data,
  };
}

/**
 * Проверить конверт настроек конструктора.
 *
 * @param {object} raw
 * @returns {{data: object, counts: object}}
 */
export function validateConstructiveBundle(raw) {
  if (!raw || typeof raw !== 'object') throw badRequest('файл пуст или не является JSON-объектом');
  if (raw.format !== CONSTRUCTIVE_FORMAT) {
    throw badRequest(
      `это не файл настроек конструктора «ОкнаПрофи»: ожидался формат `
      + `"${CONSTRUCTIVE_FORMAT}", получено "${raw.format ?? 'без маркера'}"`,
    );
  }
  if (Number(raw.version) > CONSTRUCTIVE_VERSION) {
    throw badRequest(
      `файл создан более новой версией программы (версия формата ${raw.version}, `
      + `поддерживается до ${CONSTRUCTIVE_VERSION})`,
    );
  }
  const data = raw.data;
  if (!data || typeof data !== 'object') throw badRequest('в файле нет раздела data');

  const settings = data.constructive_settings;
  if (!Array.isArray(settings) || !settings.length) {
    throw badRequest('в файле нет настроек конструктива (constructive_settings)');
  }
  if (data.systems !== undefined && !Array.isArray(data.systems)) {
    throw badRequest('раздел systems должен быть массивом');
  }
  for (const table of CONSTRUCTIVE_TABLES) {
    const rows = data[table];
    if (rows !== undefined && !Array.isArray(rows)) {
      throw badRequest(`раздел ${table} должен быть массивом`);
    }
  }
  // Значение размера должно быть числом: на нём строится геометрия, и строка
  // «66 мм» вместо 66 дала бы NaN во всех расчётах.
  for (const row of settings) {
    if (!row || typeof row !== 'object' || !row.key) {
      throw badRequest('в настройках конструктива есть строка без ключа');
    }
    if (!Number.isFinite(Number(row.value))) {
      throw badRequest(`настройка «${row.key}»: значение должно быть числом`);
    }
  }
  const counts = {};
  counts.systems = Array.isArray(data.systems) ? data.systems.length : 0;
  for (const table of CONSTRUCTIVE_TABLES) {
    counts[table] = Array.isArray(data[table]) ? data[table].length : 0;
  }
  return { data, counts };
}

/**
 * Импортировать настройки конструктора.
 *
 * Настройки — это «ключ → значение», поэтому режим один: upsert. Ключи, которых
 * нет в файле, остаются как были: файл может быть от другой версии программы,
 * где части настроек ещё не было, и затирать их нулями нельзя.
 *
 * @param {object} db
 * @param {object} raw — конверт
 * @returns {object}
 */
export function importConstructiveBundle(db, raw) {
  const { data } = validateConstructiveBundle(raw);
  const result = {
    counts: {},
    created: {},
    updated: {},
    // Цвета слоёв ссылаются на цвета базы материалов: если такого цвета нет,
    // конструктор нарисует профиль без окраски.
    colors: { total: 0, resolved: 0, missing: [] },
    systems: { created: 0, existing: 0 },
  };

  const now = new Date().toISOString();
  const missingColors = new Set();
  const fallback = defaultSystemId(db);

  const work = beginWork(db);
  try {
    // 0. Системы из файла: создаём недостающие, чтобы настройки было куда
    //    положить. Существующие не трогаем — их правит пользователь.
    for (const sys of data.systems ?? []) {
      const id = String(sys?.id ?? '').trim();
      const name = String(sys?.name ?? '').trim();
      if (!id || !name) continue;
      if (db.prepare('SELECT 1 AS x FROM systems WHERE id = ?').get(id)) {
        result.systems.existing += 1;
        continue;
      }
      db.prepare(`INSERT INTO systems (id, code, name, note, sorting, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?)`).run(
        id, sys.code ?? null, name, sys.note ?? null,
        Number.isFinite(Number(sys.sorting)) ? Number(sys.sorting) : 100, now, now,
      );
      result.systems.created += 1;
    }

    // 1. Размеры и параметры: числа, по системам.
    //
    // Старые файлы (без system_id) писались, когда настройки были одни на
    // всех: такие строки кладём в систему по умолчанию — ровно туда, где они
    // и были до появления систем.
    const settings = data.constructive_settings ?? [];
    const updNum = db.prepare(`INSERT INTO constructive_settings (system_id, key, value, updated_at)
      VALUES (?, ?, ?, ?) ON CONFLICT(system_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
    const existsNum = db.prepare('SELECT 1 AS x FROM constructive_settings WHERE system_id = ? AND key = ?');
    let cNum = 0;
    let uNum = 0;
    for (const row of settings) {
      const key = String(row.key).trim();
      if (!key) continue;
      // Ключи-идентификаторы: тот же формат, что принимает PUT /api/constructive.
      if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(key)) continue;
      const value = Number(row.value);
      if (!Number.isFinite(value)) continue;
      const sid = resolveSystemId(db, row.system_id) ?? fallback;
      if (!sid) continue;
      if (existsNum.get(sid, key)) uNum += 1; else cNum += 1;
      updNum.run(sid, key, value, now);
    }
    result.counts.constructive_settings = settings.length;
    result.created.constructive_settings = cNum;
    result.updated.constructive_settings = uNum;

    // 2. Цвета слоёв и названия настроек (ключи label_*): строки, тоже по
    // системам. Название длиннее 64 символов не должно обрезаться при
    // восстановлении копии — держим тот же предел 120, что и при сохранении.
    const colors = data.constructive_colors ?? [];
    const updStr = db.prepare(`INSERT INTO constructive_colors (system_id, key, value, updated_at)
      VALUES (?, ?, ?, ?) ON CONFLICT(system_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
    const existsStr = db.prepare('SELECT 1 AS x FROM constructive_colors WHERE system_id = ? AND key = ?');
    let cStr = 0;
    let uStr = 0;
    for (const row of colors) {
      const key = String(row.key ?? '').trim();
      if (!key || !/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(key)) continue;
      const value = row.value == null ? '' : String(row.value).slice(0, 120);
      const sid = resolveSystemId(db, row.system_id) ?? fallback;
      if (!sid) continue;
      if (existsStr.get(sid, key)) uStr += 1; else cStr += 1;
      updStr.run(sid, key, value, now);
      // Ссылка на цвет — это UUID из mat_items. Hex-значения (#RRGGBB) и
      // пустые строки проверять не нужно.
      if (/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(value)) {
        result.colors.total += 1;
        const hit = db.prepare('SELECT 1 AS x FROM mat_items WHERE id = ? OR legacy_ref = ?').get(value, value);
        if (hit) result.colors.resolved += 1;
        else missingColors.add(value);
      }
    }
    result.counts.constructive_colors = colors.length;
    result.created.constructive_colors = cStr;
    result.updated.constructive_colors = uStr;
    result.colors.missing = [...missingColors];

    work.commit();
  } catch (e) {
    work.rollback();
    throw e;
  }
  return result;
}

// ─── Системы ──────────────────────────────────────────────────────────

/**
 * Таблицы, которые целиком принадлежат системам.
 *
 * Настройки конструктива, цвета слоёв и связи с материалами/фурнитурой не
 * имеют смысла без системы: их ключ — `system_id`. Поэтому они едут вместе
 * с системами, а не отдельными файлами.
 */
const SYSTEMS_TABLES = [
  'constructive_settings',
  'constructive_colors',
  'system_items',
  'system_furniture',
  'spec_rules',
];

/**
 * Собрать переносимый образ систем.
 *
 * Зачем отдельный файл, если есть экспорт конструктива: там системы едут
 * попутно, чтобы настройкам было куда лечь, и только с четырьмя полями
 * (id, code, name, sorting). Здесь — система целиком: активность, порядок,
 * минимальные размеры, максимальный вес створки, настройки, цвета и привязка
 * материалов с фурнитурой. Это и есть «перенести производство на новый
 * сервер».
 *
 * Даты создания и изменения не выгружаются: они локальные для базы, и на
 * новом сервере честнее поставить текущую, чем унаследовать чужую.
 *
 * @param {object} db
 * @returns {object} конверт с системами
 */
export function exportSystemsBundle(db) {
  const data = {};
  const counts = {};

  data.systems = db.prepare(`
    SELECT id, code, name, note, is_active, sorting,
           min_width, min_height, max_sash_weight
      FROM systems ORDER BY sorting, name
  `).all();
  counts.systems = data.systems.length;

  data.constructive_settings = db.prepare(
    'SELECT system_id, key, value FROM constructive_settings ORDER BY system_id, key',
  ).all();
  counts.constructive_settings = data.constructive_settings.length;

  data.constructive_colors = db.prepare(
    'SELECT system_id, key, value FROM constructive_colors ORDER BY system_id, key',
  ).all();
  counts.constructive_colors = data.constructive_colors.length;

  // Связи с материалами и фурнитурой. В файле — только id: сами материалы
  // едут своим файлом (база материалов), фурнитура — своим.
  data.system_items = db.prepare(
    'SELECT system_id, item_id FROM system_items ORDER BY system_id, item_id',
  ).all();
  counts.system_items = data.system_items.length;

  data.system_furniture = db.prepare(
    'SELECT system_id, set_ref FROM system_furniture ORDER BY system_id, set_ref',
  ).all();
  counts.system_furniture = data.system_furniture.length;

  // Спецификации элементов — часть системы: правило привязано к материалу
  // элемента, а у систем свои материалы. Без них на новом сервере
  // конструктор потеряет дополнительные материалы (уплотнители, крепёж), и
  // спецификация станет короче.
  //
  // Уровень заказа не выгружаем: он принадлежит конкретному заказу (у него
  // order_id), а не системе.
  data.spec_rules = db.prepare(`
    SELECT id, system_id, elm_type, nom, material_id, name, article, unit,
           price_cents, rule, factor, step_mm, formula, note, scope,
           created_at, updated_at
      FROM spec_rules
     WHERE scope <> 'order'
     ORDER BY system_id, elm_type, nom, material_id
  `).all();
  counts.spec_rules = data.spec_rules.length;

  return {
    format: SYSTEMS_FORMAT,
    version: SYSTEMS_VERSION,
    exportedAt: new Date().toISOString(),
    app: 'ОкнаПрофи',
    counts,
    data,
  };
}

/**
 * Проверить конверт систем.
 *
 * @param {object} raw
 * @returns {{data: object, counts: object}}
 */
export function validateSystemsBundle(raw) {
  if (!raw || typeof raw !== 'object') throw badRequest('файл пуст или не является JSON-объектом');
  if (raw.format !== SYSTEMS_FORMAT) {
    throw badRequest(
      `это не файл систем «ОкнаПрофи»: ожидался формат "${SYSTEMS_FORMAT}", `
      + `получено "${raw.format ?? 'без маркера'}"`,
    );
  }
  if (Number(raw.version) > SYSTEMS_VERSION) {
    throw badRequest(
      `файл создан более новой версией программы (версия формата ${raw.version}, `
      + `поддерживается до ${SYSTEMS_VERSION})`,
    );
  }
  const data = raw.data;
  if (!data || typeof data !== 'object') throw badRequest('в файле нет раздела data');

  if (!Array.isArray(data.systems) || !data.systems.length) {
    throw badRequest('в файле нет ни одной системы');
  }
  for (const table of SYSTEMS_TABLES) {
    const rows = data[table];
    if (rows !== undefined && !Array.isArray(rows)) {
      throw badRequest(`раздел ${table} должен быть массивом`);
    }
  }

  // У системы обязан быть идентификатор и название: по идентификатору на неё
  // ссылаются сохранённые заказы (`spec.system`), по названию её выбирают.
  const seen = new Set();
  for (const sys of data.systems) {
    const id = String(sys?.id ?? '').trim();
    const name = String(sys?.name ?? '').trim();
    if (!id) throw badRequest('в файле есть система без идентификатора');
    if (!name) throw badRequest(`у системы «${id}» не указано название`);
    if (seen.has(id)) throw badRequest(`система «${id}» встречается в файле дважды`);
    seen.add(id);
  }

  // Размеры конструктива — числа: на них строится геометрия, и строка
  // «66 мм» вместо 66 дала бы NaN во всех расчётах.
  for (const row of data.constructive_settings ?? []) {
    if (!row || typeof row !== 'object' || !row.key) {
      throw badRequest('в настройках конструиктива есть строка без ключа');
    }
    if (!Number.isFinite(Number(row.value))) {
      throw badRequest(`настройка «${row.key}»: значение должно быть числом`);
    }
  }

  // Спецификации элементов: раздел необязательный (старые файлы систем его
  // не содержат). Но если он есть, правило обязано ссылаться на систему из
  // файла, а уровень заказа сюда попадать не должен — он переносится с
  // заказом, а не с системой.
  if (data.spec_rules !== undefined && !Array.isArray(data.spec_rules)) {
    throw badRequest('раздел spec_rules должен быть массивом');
  }
  for (const rule of data.spec_rules ?? []) {
    if (!rule || typeof rule !== 'object') {
      throw badRequest('в спецификациях элементов есть пустая строка');
    }
    const sid = rule.system_id == null ? null : String(rule.system_id).trim();
    if (sid && !seen.has(sid)) {
      throw badRequest(`правило спецификации ссылается на систему «${sid}», которой нет в файле`);
    }
    if (!rule.elm_type) throw badRequest('в правиле спецификации не указан тип элемента');
    if (!rule.material_id) throw badRequest('в правиле спецификации не указан материал');
    if (rule.scope === 'order') {
      throw badRequest('правило уровня заказа привязано к конкретному заказу и с системой не переносится');
    }
  }

  const counts = { systems: data.systems.length };
  for (const table of SYSTEMS_TABLES) {
    counts[table] = Array.isArray(data[table]) ? data[table].length : 0;
  }
  return { data, counts };
}

/**
 * Импортировать системы.
 *
 * Режимы:
 *   merge   — недостающие системы создаются, существующие обновляются по
 *             полям; настройки, цвета и связи добавляются к имеющимся;
 *   replace — то же, но настройки, цвета и связи систем из файла сначала
 *             удаляются: то, что убрали в источнике, исчезнет и здесь.
 *
 * Системы, которых нет в файле, не удаляются никогда. Удаление системы —
 * отдельное действие с проверкой, что она не используется в заказах; делать
 * его побочным эффектом импорта нельзя.
 *
 * @param {object} db
 * @param {object} raw — конверт
 * @param {{mode?: 'merge'|'replace'}} [opts]
 * @returns {object} отчёт
 */
export function importSystemsBundle(db, raw, opts = {}) {
  const { data } = validateSystemsBundle(raw);
  const mode = opts.mode === 'replace' ? 'replace' : 'merge';
  const now = new Date().toISOString();

  const result = {
    mode,
    counts: {},
    created: {},
    updated: {},
    systems: { created: 0, updated: 0, skipped: 0 },
    // Связи могут ссылаться на материалы и фурнитуру, которых в этой базе
    // нет: на новом сервере сначала импортируют справочники, потом системы.
    // Молча потерять связь нельзя — её потом ищут глазами в каталоге.
    missing: { items: [], furniture: [] },
  };

  const hasTable = (t) => {
    try {
      return Boolean(db.prepare(
        "SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name=?",
      ).get(t));
    } catch { return false; }
  };

  const work = beginWork(db);
  try {
    // 1. Системы: создать недостающие, обновить существующие.
    for (const sys of data.systems) {
      const id = String(sys.id).trim();
      const name = String(sys.name).trim();
      const code = sys.code ? String(sys.code).trim() : null;
      const note = sys.note ? String(sys.note) : null;
      const isActive = sys.is_active === 0 ? 0 : 1;
      const sorting = Number.isFinite(Number(sys.sorting)) ? Math.trunc(Number(sys.sorting)) : 100;
      const minW = Math.trunc(Number(sys.min_width) || 0);
      const minH = Math.trunc(Number(sys.min_height) || 0);
      const maxW = Math.trunc(Number(sys.max_sash_weight) || 0);

      const exists = db.prepare('SELECT 1 AS x FROM systems WHERE id = ?').get(id);
      if (exists) {
        // Идентификатор не меняем: на него ссылаются заказы. Остальное —
        // из файла: перенос производства означает «как в источнике».
        db.prepare(`UPDATE systems SET code=?, name=?, note=?, is_active=?,
          sorting=?, min_width=?, min_height=?, max_sash_weight=?, updated_at=?
          WHERE id=?`).run(code, name, note, isActive, sorting, minW, minH, maxW, now, id);
        result.systems.updated += 1;
        result.updated.systems = (result.updated.systems ?? 0) + 1;
      } else {
        // Артикул системы уникален: если он занят другой системой, импорт
        // упал бы на индексе. Освобождаем поле, а не роняем весь импорт.
        let useCode = code;
        if (useCode && db.prepare('SELECT 1 AS x FROM systems WHERE code = ?').get(useCode)) {
          useCode = null;
        }
        db.prepare(`INSERT INTO systems
          (id, code, name, note, is_active, sorting, min_width, min_height,
           max_sash_weight, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
          id, useCode, name, note, isActive, sorting, minW, minH, maxW, now, now,
        );
        result.systems.created += 1;
        result.created.systems = (result.created.systems ?? 0) + 1;
      }
    }

    // 2. Настройки, цвета и связи систем из файла.
    const fileSystemIds = data.systems.map((s) => String(s.id).trim());

    if (mode === 'replace' && fileSystemIds.length) {
      const ph = fileSystemIds.map(() => '?').join(',');
      for (const table of SYSTEMS_TABLES) {
        if (!hasTable(table)) continue;
        db.prepare(`DELETE FROM ${table} WHERE system_id IN (${ph})`).run(...fileSystemIds);
      }
    }

    // 2а. Настройки конструктива: ключ — (system_id, key), поэтому REPLACE.
    if (hasTable('constructive_settings')) {
      const upsert = db.prepare(`INSERT INTO constructive_settings
        (system_id, key, value, updated_at) VALUES (?,?,?,?)
        ON CONFLICT(system_id, key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`);
      let written = 0;
      for (const row of data.constructive_settings ?? []) {
        const sid = String(row?.system_id ?? '').trim();
        if (!sid || !row?.key) continue;
        const value = Number(row.value);
        if (!Number.isFinite(value)) continue;
        upsert.run(sid, String(row.key), value, now);
        written += 1;
      }
      result.counts.constructive_settings = (data.constructive_settings ?? []).length;
      result.created.constructive_settings = written;
      result.updated.constructive_settings = 0;
    }

    // 2б. Цвета слоёв.
    if (hasTable('constructive_colors')) {
      const upsert = db.prepare(`INSERT INTO constructive_colors
        (system_id, key, value, updated_at) VALUES (?,?,?,?)
        ON CONFLICT(system_id, key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`);
      let written = 0;
      for (const row of data.constructive_colors ?? []) {
        const sid = String(row?.system_id ?? '').trim();
        if (!sid || !row?.key) continue;
        upsert.run(sid, String(row.key), row.value == null ? null : String(row.value), now);
        written += 1;
      }
      result.counts.constructive_colors = (data.constructive_colors ?? []).length;
      result.created.constructive_colors = written;
      result.updated.constructive_colors = 0;
    }

    // 2в. Связи с материалами. Материала может не быть в этой базе — тогда
    // связь не создаётся, а материал попадает в отчёт.
    if (hasTable('system_items')) {
      const ins = db.prepare('INSERT OR IGNORE INTO system_items (system_id, item_id) VALUES (?,?)');
      const hasItem = db.prepare('SELECT 1 AS x FROM mat_items WHERE id = ?');
      const missing = new Set();
      let written = 0;
      for (const row of data.system_items ?? []) {
        const sid = String(row?.system_id ?? '').trim();
        const itemId = String(row?.item_id ?? '').trim();
        if (!sid || !itemId) continue;
        if (!hasItem.get(itemId)) { missing.add(itemId); continue; }
        ins.run(sid, itemId);
        written += 1;
      }
      result.counts.system_items = (data.system_items ?? []).length;
      result.created.system_items = written;
      result.updated.system_items = 0;
      result.missing.items = [...missing];
    }

    // 2г. Связи с фурнитурой.
    if (hasTable('system_furniture')) {
      const ins = db.prepare('INSERT OR IGNORE INTO system_furniture (system_id, set_ref) VALUES (?,?)');
      const hasSet = db.prepare('SELECT 1 AS x FROM furn_sets WHERE ref = ?');
      const missing = new Set();
      let written = 0;
      for (const row of data.system_furniture ?? []) {
        const sid = String(row?.system_id ?? '').trim();
        const setRef = String(row?.set_ref ?? '').trim();
        if (!sid || !setRef) continue;
        if (!hasSet.get(setRef)) { missing.add(setRef); continue; }
        ins.run(sid, setRef);
        written += 1;
      }
      result.counts.system_furniture = (data.system_furniture ?? []).length;
      result.created.system_furniture = written;
      result.updated.system_furniture = 0;
      result.missing.furniture = [...missing];
    }

    // 2д. Спецификации элементов: принадлежат системе.
    //
    // В режиме replace правила систем из файла заменяются целиком (кроме
    // уровня заказа — он живёт с заказом). В merge — добавляются и
    // обновляются по ключу «система + область + тип + марка + материал»:
    // повторный импорт не плодит дубли, даже если в базе правило уже
    // заведено с другим id.
    result.counts.spec_rules = Array.isArray(data.spec_rules) ? data.spec_rules.length : 0;
    result.created.spec_rules = 0;
    result.updated.spec_rules = 0;
    if (Array.isArray(data.spec_rules) && hasTable('spec_rules')) {
      const fileSystemIds = data.systems.map((x) => String(x.id).trim());
      if (mode === 'replace') {
        // Удаляем только правила систем из файла и только глобальные
        // (order/new/all): правила уровня заказа не наши.
        const del = db.prepare("DELETE FROM spec_rules WHERE system_id = ? AND scope <> 'order'");
        for (const sid of fileSystemIds) del.run(sid);
      }
      const byId = db.prepare('SELECT id FROM spec_rules WHERE id = ?');
      const byKey = db.prepare(`SELECT id FROM spec_rules
        WHERE COALESCE(system_id, '') = COALESCE(?, '')
          AND scope = ?
          AND COALESCE(order_id, -1) = -1
          AND elm_type = ?
          AND COALESCE(nom, '') = COALESCE(?, '')
          AND material_id = ?`);
      const upd = db.prepare(`UPDATE spec_rules SET
          system_id = ?, elm_type = ?, nom = ?, material_id = ?, name = ?, article = ?,
          unit = ?, price_cents = ?, rule = ?, factor = ?, step_mm = ?, formula = ?,
          note = ?, scope = ?, order_id = NULL, updated_at = ?
        WHERE id = ?`);
      const ins = db.prepare(`INSERT INTO spec_rules
        (id, elm_type, nom, material_id, name, article, unit, price_cents,
         rule, factor, step_mm, formula, note, scope, order_id, system_id,
         created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      const nowRule = new Date().toISOString();
      for (const r of data.spec_rules) {
        const systemId = r.system_id != null ? String(r.system_id).trim() : null;
        const scope = r.scope === 'new' ? 'new' : 'all';
        // Сначала ищем то же правило по смыслу: так merge не упадёт на
        // уникальном индексе, если id в базах разные.
        const target = byKey.get(systemId, scope, r.elm_type, r.nom ?? null, r.material_id)
          ?? (r.id ? byId.get(String(r.id)) : null);
        if (target) {
          upd.run(systemId, r.elm_type, r.nom ?? null, r.material_id,
            r.name ?? '', r.article ?? '', r.unit ?? 'pcs', Math.round(Number(r.price_cents) || 0),
            r.rule ?? 'length', Number(r.factor) || 1, Number(r.step_mm) || 300,
            r.formula ?? '', r.note ?? '', scope, nowRule, target.id);
          result.updated.spec_rules += 1;
        } else {
          const id = r.id && !byId.get(String(r.id)) ? String(r.id) : `sr-${randomUUID()}`;
          ins.run(id, r.elm_type, r.nom ?? null, r.material_id,
            r.name ?? '', r.article ?? '', r.unit ?? 'pcs', Math.round(Number(r.price_cents) || 0),
            r.rule ?? 'length', Number(r.factor) || 1, Number(r.step_mm) || 300,
            r.formula ?? '', r.note ?? '', scope, null, systemId,
            r.created_at ?? nowRule, r.updated_at ?? nowRule);
          result.created.spec_rules += 1;
        }
      }
    }

    work.commit();
  } catch (e) {
    work.rollback();
    throw e;
  }
  return result;
}

// ─── Характеристики ───────────────────────────────────────────────────

/** Таблицы справочника характеристик. */
const CHARACTERISTIC_TABLES = ['mat_attr_groups', 'mat_attrs', 'mat_attr_aliases'];

/** Первичные ключи таблиц характеристик. */
const CHARACTERISTIC_KEYS = {
  mat_attr_groups: ['id'],
  mat_attrs: ['id'],
  mat_attr_aliases: ['id'],
};

/**
 * Собрать переносимый образ справочника характеристик.
 *
 * Только описания характеристик (код, название, тип, единица, варианты) —
 * без значений у материалов: значения принадлежат материалам и едут в
 * разделе «Материалы». Отдельный раздел нужен, чтобы завести справочник на
 * чистом сервере до загрузки номенклатуры.
 *
 * @param {object} db
 * @returns {object} конверт
 */
export function exportCharacteristicsBundle(db) {
  const data = {};
  const counts = {};
  for (const table of CHARACTERISTIC_TABLES) {
    const rows = db.prepare(`SELECT * FROM ${table}`).all();
    data[table] = rows;
    counts[table] = rows.length;
  }
  return {
    format: CHARACTERISTICS_FORMAT,
    version: CHARACTERISTICS_VERSION,
    exportedAt: new Date().toISOString(),
    app: 'ОкнаПрофи',
    counts,
    data,
  };
}

/**
 * Проверить конверт характеристик.
 *
 * @param {object} raw
 * @returns {{data: object, counts: object}}
 */
export function validateCharacteristicsBundle(raw) {
  if (!raw || typeof raw !== 'object') throw badRequest('файл пуст или не является JSON-объектом');
  if (raw.format !== CHARACTERISTICS_FORMAT) {
    throw badRequest(
      `это не файл характеристик «ОкнаПрофи»: ожидался формат "${CHARACTERISTICS_FORMAT}", `
      + `получено "${raw.format ?? 'без маркера'}"`,
    );
  }
  if (Number(raw.version) > CHARACTERISTICS_VERSION) {
    throw badRequest(
      `файл создан более новой версией программы (версия формата ${raw.version}, `
      + `поддерживается до ${CHARACTERISTICS_VERSION})`,
    );
  }
  const data = raw.data;
  if (!data || typeof data !== 'object') throw badRequest('в файле нет раздела data');
  if (!Array.isArray(data.mat_attrs)) throw badRequest('в файле нет раздела характеристик (mat_attrs)');
  for (const table of CHARACTERISTIC_TABLES) {
    const rows = data[table];
    if (rows !== undefined && !Array.isArray(rows)) {
      throw badRequest(`раздел ${table} должен быть массивом`);
    }
  }
  const counts = {};
  for (const table of CHARACTERISTIC_TABLES) counts[table] = Array.isArray(data[table]) ? data[table].length : 0;
  return { data, counts };
}

/**
 * Импортировать справочник характеристик.
 *
 * Режимы:
 *   merge   — добавить и обновить по id;
 *   replace — то же, но убрать характеристики и группы, которых нет в файле
 *             и на которые никто не ссылается.
 *
 * Характеристику, на которую ссылаются значения материалов, удалить нельзя:
 * в схеме стоит ON DELETE CASCADE, и вместе с ней пропали бы значения у
 * всех материалов. Поэтому replace чистит только неиспользуемые записи —
 * ради безопасности данных. Полное удаление справочника — отдельное действие.
 *
 * @param {object} db
 * @param {object} raw
 * @param {{mode?: 'merge'|'replace'}} [opts]
 * @returns {object} отчёт
 */
export function importCharacteristicsBundle(db, raw, opts = {}) {
  const mode = opts.mode === 'replace' ? 'replace' : 'merge';
  const { data } = validateCharacteristicsBundle(raw);
  const result = { mode, counts: {}, created: {}, updated: {}, skipped: {} };

  const work = beginWork(db);
  try {
    if (mode === 'replace') {
      const fileAttrs = new Set((data.mat_attrs ?? []).map((a) => a?.id).filter(Boolean));
      const fileGroups = new Set((data.mat_attr_groups ?? []).map((g) => g?.id).filter(Boolean));
      const usedAttrs = new Set(db.prepare('SELECT DISTINCT attr_id FROM mat_values').all().map((r) => r.attr_id));
      for (const row of db.prepare('SELECT id FROM mat_attrs').all()) {
        if (!fileAttrs.has(row.id) && !usedAttrs.has(row.id)) {
          db.prepare('DELETE FROM mat_attrs WHERE id = ?').run(row.id);
        }
      }
      for (const row of db.prepare('SELECT id FROM mat_attr_groups').all()) {
        if (fileGroups.has(row.id)) continue;
        const used = db.prepare('SELECT 1 AS x FROM mat_attrs WHERE group_id = ?').get(row.id);
        if (!used) db.prepare('DELETE FROM mat_attr_groups WHERE id = ?').run(row.id);
      }
    }

    // Порядок важен: группы → характеристики → синонимы (ссылаются на
    // характеристику).
    for (const table of CHARACTERISTIC_TABLES) {
      const rows = data[table] ?? [];
      result.counts[table] = rows.length;
      const r = upsertRows(db, table, rows, CHARACTERISTIC_KEYS[table]);
      result.created[table] = r.created;
      result.updated[table] = r.updated;
      result.skipped[table] = r.skipped;
    }
    work.commit();
  } catch (e) {
    work.rollback();
    throw e;
  }
  return result;
}

// ─── Заказы (все) ─────────────────────────────────────────────────────

/**
 * Собрать образ всех заказов.
 *
 * В отличие от одного заказа (exportOrderBundle), здесь весь список: и
 * рабочие, и архивные. Архив — это состояние, а не удаление; при переносе на
 * другой сервер заказ должен остаться в архиве.
 *
 * Внутренние id не выгружаются — как и в одиночном заказе.
 *
 * @param {object} db
 * @returns {object} конверт
 */
export function exportOrdersBundle(db) {
  const rows = db.prepare('SELECT id FROM orders ORDER BY id').all();
  const orders = [];
  for (const row of rows) {
    const order = getOrder(db, row.id);
    if (order) orders.push(exportOrderBundle(order).order);
  }
  const items = orders.reduce((n, o) => n + (Array.isArray(o.items) ? o.items.length : 0), 0);
  return {
    format: ORDERS_FORMAT,
    version: ORDERS_VERSION,
    exportedAt: new Date().toISOString(),
    app: 'ОкнаПрофи',
    counts: { orders: orders.length, items },
    data: { orders },
  };
}

/**
 * Проверить конверт со списком заказов.
 *
 * Каждый заказ проверяется той же проверкой, что и одиночный: иначе битый
 * заказ в середине списка обнаружился бы уже после записи первых.
 *
 * @param {object} raw
 * @returns {{data: object, counts: object}}
 */
export function validateOrdersBundle(raw) {
  if (!raw || typeof raw !== 'object') throw badRequest('файл пуст или не является JSON-объектом');
  if (raw.format !== ORDERS_FORMAT) {
    throw badRequest(
      `это не файл заказов «ОкнаПрофи»: ожидался формат "${ORDERS_FORMAT}", `
      + `получено "${raw.format ?? 'без маркера'}"`,
    );
  }
  if (Number(raw.version) > ORDERS_VERSION) {
    throw badRequest(
      `файл создан более новой версией программы (версия формата ${raw.version}, `
      + `поддерживается до ${ORDERS_VERSION})`,
    );
  }
  const data = raw.data;
  if (!data || typeof data !== 'object') throw badRequest('в файле нет раздела data');
  if (!Array.isArray(data.orders)) throw badRequest('в файле нет списка заказов (orders)');
  if (!data.orders.length) throw badRequest('в файле нет ни одного заказа');
  for (const o of data.orders) {
    validateOrderBundle({ format: ORDER_FORMAT, version: ORDER_VERSION, order: o });
  }
  const items = data.orders.reduce((n, o) => n + (Array.isArray(o?.items) ? o.items.length : 0), 0);
  return { data, counts: { orders: data.orders.length, items } };
}

/**
 * Импортировать список заказов.
 *
 * Режимы:
 *   merge   — добавить заказы из файла; заказы с уже занятым номером
 *             пропускаются (повторный импорт не плодит копии);
 *   replace — заказы из файла заменяются целиком: старый заказ с тем же
 *             номером удаляется и создаётся заново из файла.
 *
 * Заказы, которых нет в файле, не удаляются никогда: это чужие данные,
 * которых импорт не касается. Полная очистка — отдельное действие.
 *
 * @param {object} db
 * @param {object} raw
 * @param {object} store
 * @param {{mode?: 'merge'|'replace'}} [opts]
 * @returns {object} отчёт
 */
export function importOrdersBundle(db, raw, store, opts = {}) {
  const mode = opts.mode === 'replace' ? 'replace' : 'merge';
  const { data } = validateOrdersBundle(raw);
  const result = {
    mode,
    counts: { orders: data.orders.length },
    created: 0,
    skipped: 0,
    replaced: 0,
    numbers: [],
  };

  for (const rawOrder of data.orders) {
    const label = rawOrder?.number ? String(rawOrder.number).trim() : null;
    const existing = label
      ? db.prepare('SELECT id FROM orders WHERE number = ?').get(label)
      : null;
    if (existing) {
      if (mode === 'merge') {
        result.skipped += 1;
        result.numbers.push({ number: label, status: 'skipped' });
        continue;
      }
      // replace: удаляем только заказ с тем же номером; его позиции и
      // табличные части уходят каскадом. Заказы вне файла не трогаем.
      db.prepare('DELETE FROM orders WHERE id = ?').run(existing.id);
      result.replaced += 1;
    }
    const res = importOrderBundle(
      db,
      { format: ORDER_FORMAT, version: ORDER_VERSION, order: rawOrder },
      store,
      { keepNumber: true },
    );
    result.created += 1;
    result.numbers.push({ number: res.number, status: 'created' });
  }
  return result;
}


// ─── Шаблоны изделий ──────────────────────────────────────────────────

/** Маркер и версия файла шаблонов (и раздела в едином файле обмена). */
export const TEMPLATES_FORMAT = 'oknaprofi/templates';
export const TEMPLATES_VERSION = 1;

/**
 * Собрать образ всех шаблонов изделий.
 *
 * Шаблон — сохранённое в конструкторе изделие: схема, система, цвета и
 * настройки конструктива. uid сохраняем: по нему импорт узнаёт тот же шаблон
 * и обновляет его, а не плодит копии. Внутренний id не выгружаем.
 *
 * @param {object} db
 * @returns {object} конверт
 */
export function exportTemplatesBundle(db) {
  const rows = db.prepare('SELECT * FROM templates ORDER BY updated_at DESC, id').all();
  const templates = rows.map((r) => {
    let payload = {};
    try { payload = JSON.parse(r.payload_json || '{}'); } catch { payload = {}; }
    return {
      uid: r.uid ?? null,
      name: r.name,
      system: r.system_id ?? null,
      width: r.width ? Math.round(r.width) : 0,
      height: r.height ? Math.round(r.height) : 0,
      payload,
      createdBy: r.created_by ?? null,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  });
  return {
    format: TEMPLATES_FORMAT,
    version: TEMPLATES_VERSION,
    exportedAt: new Date().toISOString(),
    app: 'ОкнаПрофи',
    counts: { templates: templates.length },
    data: { templates },
  };
}

/**
 * Проверить конверт с шаблонами.
 *
 * Шаблон без названия или без схемы бесполезен: вставить в изделие нечего.
 * Проверка общая для всех и до первой записи в базу.
 *
 * @param {object} raw
 * @returns {{data: object, counts: object}}
 */
export function validateTemplatesBundle(raw) {
  if (!raw || typeof raw !== 'object') throw badRequest('файл пуст или не является JSON-объектом');
  if (raw.format !== TEMPLATES_FORMAT) {
    throw badRequest(
      `это не файл шаблонов «ОкнаПрофи»: ожидался формат "${TEMPLATES_FORMAT}", `
      + `получено "${raw.format ?? 'без маркера'}"`,
    );
  }
  if (Number(raw.version) > TEMPLATES_VERSION) {
    throw badRequest(
      `файл создан более новой версией программы (версия формата ${raw.version}, `
      + `поддерживается до ${TEMPLATES_VERSION})`,
    );
  }
  const data = raw.data;
  if (!data || typeof data !== 'object') throw badRequest('в файле нет раздела data');
  if (!Array.isArray(data.templates)) throw badRequest('в файле нет списка шаблонов (templates)');
  data.templates.forEach((t, i) => {
    if (!t || typeof t !== 'object') throw badRequest(`шаблон №${i + 1}: ожидался объект`);
    if (!String(t.name ?? '').trim()) throw badRequest(`шаблон №${i + 1}: не указано название`);
    if (!t.payload || typeof t.payload !== 'object' || Array.isArray(t.payload)) {
      throw badRequest(`шаблон №${i + 1}: нет полезной нагрузки изделия`);
    }
    const schema = t.payload.schema;
    if (!schema || !Array.isArray(schema.constructions) || !schema.constructions.length) {
      throw badRequest(`шаблон №${i + 1}: в нём нет схемы изделия`);
    }
  });
  return { data, counts: { templates: data.templates.length } };
}

/**
 * Импортировать шаблоны.
 *
 * Режимы:
 *   merge   — добавить новые и обновить те, у которых совпал uid: повторный
 *             импорт не плодит копии;
 *   replace — то же плюс удалить шаблоны, которых нет в файле (раздел
 *             заменяется данными из файла).
 *
 * uid у старой записи может быть пустым (таблица позволяла NULL): такой
 * шаблон импортируется как новый, с новым uid.
 *
 * @param {object} db
 * @param {object} raw
 * @param {{mode?: 'merge'|'replace'}} [opts]
 * @returns {object} отчёт
 */
export function importTemplatesBundle(db, raw, opts = {}) {
  const mode = opts.mode === 'replace' ? 'replace' : 'merge';
  const { data } = validateTemplatesBundle(raw);
  const now = new Date().toISOString();
  const result = {
    mode,
    counts: { templates: data.templates.length },
    created: 0,
    updated: 0,
    removed: 0,
  };

  if (mode === 'replace') {
    const keep = new Set(data.templates.map((t) => (t.uid ? String(t.uid) : null)).filter(Boolean));
    for (const row of db.prepare('SELECT id, uid FROM templates').all()) {
      if (row.uid && keep.has(String(row.uid))) continue;
      db.prepare('DELETE FROM templates WHERE id = ?').run(row.id);
      result.removed += 1;
    }
  }

  const findUid = db.prepare('SELECT id FROM templates WHERE uid = ?');
  const insert = db.prepare(`INSERT INTO templates
      (uid, name, system_id, width, height, payload_json, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const update = db.prepare(`UPDATE templates SET
      name = ?, system_id = ?, width = ?, height = ?, payload_json = ?, updated_at = ?
    WHERE id = ?`);

  for (const t of data.templates) {
    const name = String(t.name).trim().slice(0, 120);
    const payload = t.payload;
    const system = t.system ?? payload.system ?? null;
    const width = Number(t.width ?? payload.width) || 0;
    const height = Number(t.height ?? payload.height) || 0;
    const json = JSON.stringify(payload);
    const uid = t.uid ? String(t.uid) : randomUUID().replace(/-/g, '').slice(0, 24);
    const existing = t.uid ? findUid.get(String(t.uid)) : null;
    if (existing) {
      update.run(name, system, width, height, json, t.updatedAt ?? now, existing.id);
      result.updated += 1;
    } else {
      insert.run(uid, name, system, width, height, json,
        t.createdBy ? String(t.createdBy).slice(0, 64) : null,
        t.createdAt ?? now, t.updatedAt ?? now);
      result.created += 1;
    }
  }
  return result;
}

// ─── Единый файл обмена ───────────────────────────────────────────────

/** Группа, в которой живут цвета: см. COLOR_GROUP_ID в store/colors.js. */
const BACKUP_COLOR_GROUP = 'mg-colors';

/** Разделы обмена в порядке показа в меню. */
export const BACKUP_SECTIONS = [
  { id: 'materials', label: 'Материалы', hint: 'материалы, группы, единицы, фото' },
  { id: 'furniture', label: 'Фурнитура', hint: 'наборы, пресеты и состав' },
  { id: 'colors', label: 'Цвета', hint: 'цвета и покрытия' },
  { id: 'characteristics', label: 'Характеристики', hint: 'справочник характеристик' },
  { id: 'systems', label: 'Системы', hint: 'системы, настройки, цвета и привязки' },
  { id: 'orders', label: 'Заказы', hint: 'все заказы с позициями и схемами' },
  { id: 'templates', label: 'Шаблоны', hint: 'сохранённые изделия для вставки' },
  { id: 'constructive', label: 'Конструктив', hint: 'размеры конструктива и цвета слоёв' },
];

/** Идентификаторы разделов. */
export const BACKUP_SECTION_IDS = BACKUP_SECTIONS.map((s) => s.id);

/**
 * Порядок импорта: зависимости раньше зависимых.
 *
 * Характеристики → материалы → цвета → системы → конструктив → фурнитура →
 * заказы → шаблоны. Связи систем с материалами и фурнитурой разрешаются,
 * только если справочники уже в базе, поэтому они идут после них. Шаблоны
 * ссылаются на системы и материалы, поэтому идут последними.
 */
export const BACKUP_IMPORT_ORDER = [
  'characteristics', 'materials', 'colors', 'systems', 'constructive', 'furniture', 'orders',
  'templates',
];

/**
 * Разобрать выбор разделов: массив, строка через запятую, undefined/null.
 *
 * `null` означает «все разделы»: так удобно и для экспорта без параметра, и
 * для импорта старого файла без выбора.
 *
 * @param {string[]|string|null|undefined} input
 * @returns {Set<string>|null}
 */
export function normalizeBackupSections(input) {
  if (input === undefined || input === null) return null;
  const raw = Array.isArray(input) ? input : String(input).split(',');
  const ids = raw.map((s) => String(s).trim()).filter(Boolean);
  if (!ids.length || ids.includes('all')) return null;
  const known = new Set(ids.filter((id) => BACKUP_SECTION_IDS.includes(id)));
  return known.size ? known : null;
}

/**
 * Сводка по разделам для меню обмена: сколько чего лежит в базе.
 *
 * Отдельный запрос, а не разбор готового файла: собирать 20 МБ с фото в
 * base64 только ради галочек в меню незачем.
 *
 * @param {object} db
 * @returns {object}
 */
export function backupSummary(db) {
  const num = (sql) => Number(db.prepare(sql).get()?.n ?? 0);
  return {
    materials: {
      items: num("SELECT COUNT(*) AS n FROM mat_items WHERE group_id IS NULL OR group_id != 'mg-colors'"),
      photos: num(`SELECT COUNT(*) AS n FROM mat_item_photos p
        JOIN mat_items i ON i.id = p.item_id
        WHERE i.group_id IS NULL OR i.group_id != 'mg-colors'`),
    },
    furniture: {
      sets: num('SELECT COUNT(*) AS n FROM furn_sets'),
    },
    colors: {
      items: num("SELECT COUNT(*) AS n FROM mat_items WHERE group_id = 'mg-colors'"),
    },
    characteristics: {
      attrs: num('SELECT COUNT(*) AS n FROM mat_attrs'),
    },
    systems: {
      systems: num('SELECT COUNT(*) AS n FROM systems'),
      rules: num("SELECT COUNT(*) AS n FROM spec_rules WHERE scope <> 'order'"),
    },
    orders: {
      orders: num('SELECT COUNT(*) AS n FROM orders'),
      items: num('SELECT COUNT(*) AS n FROM order_item'),
    },
    constructive: {
      settings: num('SELECT COUNT(*) AS n FROM constructive_settings'),
      colors: num('SELECT COUNT(*) AS n FROM constructive_colors'),
    },
    templates: {
      templates: num('SELECT COUNT(*) AS n FROM templates'),
    },
  };
}

/**
 * Собрать единый файл обмена.
 *
 * Внутри — те же конверты, что у отдельных экспортов, разложенные по
 * разделам: так каждый раздел остаётся проверяемым тем же кодом, что и
 * раньше, а выгрузка/загрузка становится одной операцией.
 *
 * @param {object} db
 * @param {{sections?: string[]|string}} [opts]
 * @returns {object} конверт
 */
export function exportBackupBundle(db, opts = {}) {
  const wanted = normalizeBackupSections(opts.sections);
  const data = {};
  const counts = {};
  const sections = [];

  const put = (id, bundle, count) => {
    data[id] = bundle;
    counts[id] = count;
    sections.push(id);
  };

  for (const { id } of BACKUP_SECTIONS) {
    if (wanted && !wanted.has(id)) continue;

    if (id === 'materials') {
      const b = exportMaterialsBundle(db, {
        itemFilter: (it) => it.group_id !== BACKUP_COLOR_GROUP,
      });
      if (b.data.mat_items.length) {
        put(id, b, {
          items: b.counts.mat_items,
          photos: b.counts.mat_item_photos ?? 0,
          groups: b.counts.mat_groups ?? 0,
        });
      }
      continue;
    }
    if (id === 'colors') {
      const b = exportMaterialsBundle(db, {
        itemFilter: (it) => it.group_id === BACKUP_COLOR_GROUP,
      });
      if (b.data.mat_items.length) {
        put(id, b, { items: b.counts.mat_items });
      }
      continue;
    }
    if (id === 'characteristics') {
      const b = exportCharacteristicsBundle(db);
      if (b.data.mat_attrs.length) {
        put(id, b, { attrs: b.counts.mat_attrs });
      }
      continue;
    }
    if (id === 'systems') {
      const b = exportSystemsBundle(db);
      if (b.data.systems.length) {
        put(id, b, {
          systems: b.counts.systems,
          rules: b.counts.spec_rules ?? 0,
          settings: b.counts.constructive_settings,
        });
      }
      continue;
    }
    if (id === 'furniture') {
      const b = exportFurnitureBundle(db);
      if (b.data.furn_sets.length) {
        put(id, b, { sets: b.counts.furn_sets });
      }
      continue;
    }
    if (id === 'orders') {
      const b = exportOrdersBundle(db);
      if (b.data.orders.length) {
        put(id, b, { orders: b.counts.orders, items: b.counts.items });
      }
      continue;
    }
    if (id === 'templates') {
      const b = exportTemplatesBundle(db);
      if (b.data.templates.length) {
        put(id, b, { templates: b.counts.templates });
      }
      continue;
    }
    if (id === 'constructive') {
      const b = exportConstructiveBundle(db);
      if (b.data.constructive_settings.length) {
        put(id, b, {
          settings: b.counts.constructive_settings,
          colors: b.counts.constructive_colors,
        });
      }
      continue;
    }
  }

  if (!sections.length) {
    throw badRequest('нечего выгружать: в выбранных разделах нет данных', 'empty_export');
  }

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    app: 'ОкнаПрофи',
    sections,
    counts,
    data,
  };
}

/**
 * Проверить единый файл обмена.
 *
 * Содержимое разделов проверяется уже при импорте — там же, где решается,
 * какие разделы берём: файл может быть частичным, и требовать все разделы
 * сразу нельзя.
 *
 * @param {object} raw
 * @returns {{data: object, present: string[]}}
 */
export function validateBackupBundle(raw) {
  if (!raw || typeof raw !== 'object') throw badRequest('файл пуст или не является JSON-объектом');
  if (raw.format !== BACKUP_FORMAT) {
    throw badRequest(
      `это не файл обмена «ОкнаПрофи»: ожидался формат "${BACKUP_FORMAT}", `
      + `получено "${raw.format ?? 'без маркера'}"`,
    );
  }
  if (Number(raw.version) > BACKUP_VERSION) {
    throw badRequest(
      `файл создан более новой версией программы (версия формата ${raw.version}, `
      + `поддерживается до ${BACKUP_VERSION})`,
    );
  }
  const data = raw.data;
  if (!data || typeof data !== 'object') throw badRequest('в файле нет раздела data');

  const present = BACKUP_SECTION_IDS.filter((id) => data[id] !== undefined && data[id] !== null);
  if (!present.length) throw badRequest('в файле нет ни одного раздела данных');
  for (const id of present) {
    const sub = data[id];
    if (!sub || typeof sub !== 'object' || Array.isArray(sub)) {
      throw badRequest(`раздел «${id}» должен быть объектом`);
    }
  }
  return { data, present };
}

/**
 * Импортировать единый файл обмена.
 *
 * Выбранные разделы сначала проверяются ВСЕ, и только потом пишутся:
 * иначе ошибка в последнем разделе оставила бы базу наполовину залитой.
 * Внутри разделы идут в порядке зависимостей (см. BACKUP_IMPORT_ORDER).
 *
 * @param {object} db
 * @param {object} raw
 * @param {object} store
 * @param {{mode?: 'merge'|'replace', sections?: string[]|string}} [opts]
 * @returns {object} отчёт по разделам
 */
export function importBackupBundle(db, raw, store, opts = {}) {
  const { data, present } = validateBackupBundle(raw);
  const mode = opts.mode === 'replace' ? 'replace' : 'merge';
  const requested = normalizeBackupSections(opts.sections);
  const selected = BACKUP_SECTION_IDS.filter((id) => present.includes(id)
    && (!requested || requested.has(id)));
  if (!selected.length) {
    throw badRequest('в файле нет выбранных разделов: отметьте те, что есть в файле');
  }

  const validators = {
    materials: (sub) => validateMaterialsBundle(sub),
    colors: (sub) => validateMaterialsBundle(sub),
    characteristics: (sub) => validateCharacteristicsBundle(sub),
    systems: (sub) => validateSystemsBundle(sub),
    constructive: (sub) => validateConstructiveBundle(sub),
    furniture: (sub) => validateFurnitureBundle(sub),
    orders: (sub) => validateOrdersBundle(sub),
    templates: (sub) => validateTemplatesBundle(sub),
  };
  // Проверка всех выбранных разделов до первой записи в базу.
  for (const id of selected) validators[id](data[id]);

  const result = {
    mode,
    sections: selected,
    skippedSections: present.filter((id) => !selected.includes(id)),
    imported: {},
  };

  // ВАЖНО: весь импорт — одна транзакция.
  //
  // Почему: на медленном диске (домашний сервер, сетевой том, HDD) каждый
  // COMMIT — это fsync, и он может занимать сотни миллисекунд. Разделы и
  // заказы открывают собственные транзакции, и при раздельном коммите
  // импорт 79 заказов превращался в ~160 fsync: на одном сервере это заняло
  // 134 секунды, прокси оборвал запрос по таймауту, а пользователь увидел
  // 503/504 — хотя данные на сервере уже записались.
  //
  // Теперь внешняя транзакция одна, а вложенные становятся SAVEPOINT: точек
  // сохранения можно сделать сколько угодно, fsync один на весь файл.
  // Заодно импорт становится атомарным: ошибка в любом разделе откатывает
  // весь файл, а не оставляет базу наполовину залитой.
  return tx(db, () => {
    for (const id of BACKUP_IMPORT_ORDER) {
      if (!selected.includes(id)) continue;
      const sub = data[id];
      let r;
      if (id === 'characteristics') r = importCharacteristicsBundle(db, sub, { mode });
      else if (id === 'materials') r = importMaterialsBundle(db, sub, { mode, scope: 'non-colors' });
      else if (id === 'colors') r = importMaterialsBundle(db, sub, { mode, scope: 'colors' });
      else if (id === 'systems') r = importSystemsBundle(db, sub, { mode });
      else if (id === 'constructive') r = importConstructiveBundle(db, sub);
      else if (id === 'furniture') r = importFurnitureBundle(db, sub, { mode });
      else if (id === 'orders') r = importOrdersBundle(db, sub, store, { mode });
      else if (id === 'templates') r = importTemplatesBundle(db, sub, { mode });
      if (r) result.imported[id] = r;
    }
    return result;
  });
}
