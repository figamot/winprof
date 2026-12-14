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
export function exportMaterialsBundle(db) {
  const data = {};
  const counts = {};
  // Справочник систем: связи system_items ссылаются на них, и без него
  // импорт не смог бы создать связи в базе, где этих систем ещё нет.
  data.systems = db.prepare('SELECT id, code, name, note, sorting FROM systems ORDER BY sorting, name').all();
  counts.systems = data.systems.length;
  for (const table of MATERIAL_TABLES) {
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
    const photos = db.prepare('SELECT * FROM mat_item_photos ORDER BY item_id, sorting, id').all();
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
        if (mode === 'replace') db.exec('DELETE FROM mat_item_photos');
        const touched = new Set(photoRows.map((r) => r?.item_id).filter(Boolean));
        if (mode !== 'replace') {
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

  db.exec('BEGIN');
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

    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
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

  db.exec('BEGIN');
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

    // 2. Цвета слоёв: строки (ссылка на цвет и hex), тоже по системам.
    const colors = data.constructive_colors ?? [];
    const updStr = db.prepare(`INSERT INTO constructive_colors (system_id, key, value, updated_at)
      VALUES (?, ?, ?, ?) ON CONFLICT(system_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
    const existsStr = db.prepare('SELECT 1 AS x FROM constructive_colors WHERE system_id = ? AND key = ?');
    let cStr = 0;
    let uStr = 0;
    for (const row of colors) {
      const key = String(row.key ?? '').trim();
      if (!key || !/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(key)) continue;
      const value = row.value == null ? '' : String(row.value).slice(0, 64);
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

    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return result;
}
