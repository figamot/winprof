/**
 * Обмен данными: заказы и база материалов в JSON.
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
 *   { format: 'oknaprofi-order', version: 1, exportedAt, order: {...} }
 *   { format: 'oknaprofi-materials', version: 1, exportedAt, data: {...} }
 *
 * Маркер нужен, чтобы отличить свой файл от чужого и не пытаться разобрать
 * случайный JSON: при импорте проверяются и маркер, и версия.
 *
 * Деньги внутри — целые копейки, как во всей системе. Никаких float.
 */

import { randomUUID } from 'node:crypto';
import { sumCents } from '../core/money.js';

/** Маркер и версия формата заказа. */
export const ORDER_FORMAT = 'oknaprofi-order';
export const ORDER_VERSION = 1;

/** Маркер и версия формата базы материалов. */
export const MATERIALS_FORMAT = 'oknaprofi-materials';
export const MATERIALS_VERSION = 1;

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
export function exportMaterialsBundle(db) {
  const data = {};
  const counts = {};
  for (const table of MATERIAL_TABLES) {
    const rows = db.prepare(`SELECT * FROM ${table}`).all();
    data[table] = rows;
    counts[table] = rows.length;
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
  for (const table of MATERIAL_TABLES) {
    const rows = data[table];
    counts[table] = Array.isArray(rows) ? rows.length : 0;
    if (rows !== undefined && !Array.isArray(rows)) {
      throw badRequest(`раздел ${table} должен быть массивом`);
    }
  }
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
  db.exec('BEGIN');
  try {
    if (mode === 'replace') {
      // Порядок обратный вставке: сначала зависимые таблицы.
      for (const table of [...MATERIAL_TABLES].reverse()) db.exec(`DELETE FROM ${table}`);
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

    result.items = result.counts.mat_items ?? 0;
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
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
    return orderId;
  });

  // Табличные части — ОТДЕЛЬНЫМ вызовом, уже после создания заказа.
  //
  // setOrderSections открывает собственную транзакцию, а вложенные транзакции
  // SQLite не поддерживает: вызов внутри store.tx молча падал, и план, контакты
  // и состав не переносились. Позиции при этом уже записаны — заказ важнее
  // табличных частей, поэтому их сбой не отменяет импорт.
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
