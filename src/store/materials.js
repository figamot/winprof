/**
 * База номенклатуры материалов.
 *
 * Заменяет справочники MDM. Характеристики описываются один раз: при
 * создании название нормализуется, и если такая величина уже есть —
 * возвращается существующая запись, а не создаётся дубль.
 */

import { randomUUID } from 'node:crypto';
import { itemSystems, setItemSystems, defaultSystemId } from './systems.js';
import { listPhotos, photosForItems } from './photos.js';
import { normalizeAttrName, attrCodeFromName, nameSimilarity } from './attrNames.js';

/** Поля характеристики, которые можно записывать */
const ATTR_WRITABLE = [
  'code', 'name', 'group_id', 'value_type', 'unit',
  'min_value', 'max_value', 'precision', 'options', 'is_required', 'is_key', 'note',
];

/** Поля материала, которые можно записывать */
const ITEM_WRITABLE = [
  'code', 'name', 'group_id', 'unit', 'price_cents', 'price_unit', 'note', 'is_active',
];

const now = () => new Date().toISOString();

// ─── Характеристики ──────────────────────────────────────────────────

/**
 * Список характеристик с группой и единицей.
 * @param {object} db
 * @param {{group?: string, query?: string}} [opts]
 */
export function listAttrs(db, opts = {}) {
  const cond = [];
  const params = [];
  if (opts.group) { cond.push('a.group_id = ?'); params.push(opts.group); }
  const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
  const rows = db.prepare(`
    SELECT a.*, g.name AS group_name, u.name AS unit_name, u.kind AS unit_kind,
           (SELECT COUNT(*) FROM mat_values v WHERE v.attr_id = a.id) AS used_count
      FROM mat_attrs a
      LEFT JOIN mat_attr_groups g ON g.id = a.group_id
      LEFT JOIN mat_units u ON u.code = a.unit
      ${where}
     ORDER BY COALESCE(g.sorting, 999), a.name
  `).all(...params);
  // Поиск — в JS по той же причине, что и у материалов: SQLite не сворачивает
  // регистр кириллицы, и «ширина» находилась только при совпадении регистра.
  if (!opts.query) return rows;
  const q = normalizeSearch(opts.query);
  return rows.filter((r) => {
    const haystack = normalizeSearch([r.name, r.code, r.name_norm, r.group_name].filter(Boolean).join(' '));
    return q.split(/\s+/).every((word) => haystack.includes(word));
  });
}

/** Одна характеристика со списком синонимов */
export function getAttr(db, id) {
  const row = db.prepare(`
    SELECT a.*, g.name AS group_name, u.name AS unit_name
      FROM mat_attrs a
      LEFT JOIN mat_attr_groups g ON g.id = a.group_id
      LEFT JOIN mat_units u ON u.code = a.unit
     WHERE a.id = ?
  `).get(id);
  if (!row) return null;
  row.aliases = db.prepare('SELECT alias FROM mat_attr_aliases WHERE attr_id = ? ORDER BY alias')
    .all(id).map((r) => r.alias);
  return row;
}

/**
 * Найти характеристики, похожие на введённое название.
 *
 * Возвращает не только точное совпадение по нормализованной форме, но и
 * близкие по написанию — чтобы пользователь увидел «возможно, это уже есть»
 * ДО того, как создаст дубль.
 *
 * @param {object} db
 * @param {string} name — введённое название
 * @returns {{exact: object|null, similar: object[]}}
 */
export function findSimilarAttrs(db, name) {
  const norm = normalizeAttrName(name);
  if (!norm) return { exact: null, similar: [] };

  // Точное совпадение по нормализованному названию
  const exact = db.prepare('SELECT * FROM mat_attrs WHERE name_norm = ?').get(norm) ?? null;
  // ...или по синониму: пользователь мог раньше завести «толщина» синонимом
  const byAlias = db.prepare(`
    SELECT a.* FROM mat_attr_aliases al JOIN mat_attrs a ON a.id = al.attr_id
     WHERE al.alias_norm = ?
  `).get(norm) ?? null;

  const all = listAttrs(db);
  const similar = [];
  for (const a of all) {
    if (exact && a.id === exact.id) continue;
    if (byAlias && a.id === byAlias.id) continue;
    // Сравниваем и с названием, и с синонимами
    let best = nameSimilarity(name, a.name);
    const aliases = db.prepare('SELECT alias FROM mat_attr_aliases WHERE attr_id = ?').all(a.id);
    for (const al of aliases) {
      best = Math.max(best, nameSimilarity(name, al.alias));
    }
    if (best >= 0.72) similar.push({ ...a, similarity: Number(best.toFixed(2)) });
  }
  similar.sort((x, y) => y.similarity - x.similarity);
  return { exact: exact ?? byAlias, similar: similar.slice(0, 8) };
}

/**
 * Создать характеристику. Дубль по названию не создаётся: если такая
 * величина уже есть, возвращается существующая запись с флагом existed.
 *
 * @param {object} db
 * @param {object} data
 * @returns {{ok: boolean, attr?: object, existed?: boolean, error?: string}}
 */
export function createAttr(db, data) {
  const name = String(data?.name ?? '').trim();
  if (!name) return { ok: false, error: 'Укажите название характеристики' };
  if (name.length > 120) return { ok: false, error: 'Название длиннее 120 символов' };

  const norm = normalizeAttrName(name);
  if (!norm) return { ok: false, error: 'Название состоит только из знаков — добавьте буквы' };

  // Защита от дубля: та же нормализованная форма уже есть
  const dup = db.prepare('SELECT * FROM mat_attrs WHERE name_norm = ?').get(norm);
  if (dup) return { ok: true, attr: getAttr(db, dup.id), existed: true };

  const dupAlias = db.prepare(`
    SELECT a.id FROM mat_attr_aliases al JOIN mat_attrs a ON a.id = al.attr_id WHERE al.alias_norm = ?
  `).get(norm);
  if (dupAlias) return { ok: true, attr: getAttr(db, dupAlias.id), existed: true };

  const valueType = ['number', 'text', 'bool', 'enum'].includes(data?.value_type)
    ? data.value_type : 'number';

  // Код: из названия, при совпадении добавляем суффикс
  let code = String(data?.code ?? '').trim() || attrCodeFromName(name);
  let base = code;
  let n = 2;
  while (db.prepare('SELECT 1 FROM mat_attrs WHERE code = ?').get(code)) {
    code = `${base}_${n}`;
    n += 1;
  }

  const id = randomUUID();
  db.prepare(`
    INSERT INTO mat_attrs (id, code, name, name_norm, group_id, value_type, unit,
      min_value, max_value, precision, options, is_required, is_key, note, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, code, name, norm,
    data?.group_id || null,
    valueType,
    data?.unit || null,
    numOrNull(data?.min_value), numOrNull(data?.max_value),
    Number.isFinite(Number(data?.precision)) ? Math.max(0, Math.min(6, Number(data.precision))) : 1,
    data?.options ? String(data.options) : null,
    data?.is_required ? 1 : 0,
    data?.is_key ? 1 : 0,
    data?.note ? String(data.note) : null,
    now(), now(),
  );
  return { ok: true, attr: getAttr(db, id), existed: false };
}

/** Изменить характеристику */
export function updateAttr(db, id, data) {
  const cur = db.prepare('SELECT * FROM mat_attrs WHERE id = ?').get(id);
  if (!cur) return { ok: false, error: 'Характеристика не найдена' };

  const sets = [];
  const params = [];

  if (data.name !== undefined) {
    const name = String(data.name).trim();
    if (!name) return { ok: false, error: 'Название не может быть пустым' };
    const norm = normalizeAttrName(name);
    if (!norm) return { ok: false, error: 'Название состоит только из знаков' };
    const dup = db.prepare('SELECT id FROM mat_attrs WHERE name_norm = ? AND id != ?').get(norm, id);
    if (dup) return { ok: false, error: 'Характеристика с таким названием уже есть' };
    sets.push('name = ?', 'name_norm = ?');
    params.push(name, norm);
  }

  for (const f of ATTR_WRITABLE) {
    if (f === 'name' || f === 'code') continue;
    if (data[f] === undefined) continue;
    sets.push(`${f} = ?`);
    if (f === 'min_value' || f === 'max_value') params.push(numOrNull(data[f]));
    else if (f === 'precision') params.push(Math.max(0, Math.min(6, Number(data[f]) || 0)));
    else if (f === 'is_required' || f === 'is_key') params.push(data[f] ? 1 : 0);
    else if (f === 'value_type') params.push(['number', 'text', 'bool', 'enum'].includes(data[f]) ? data[f] : 'number');
    else params.push(data[f] === '' ? null : data[f]);
  }

  if (!sets.length) return { ok: true, attr: getAttr(db, id) };
  sets.push('updated_at = ?');
  params.push(now(), id);
  db.prepare(`UPDATE mat_attrs SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return { ok: true, attr: getAttr(db, id) };
}

/**
 * Удалить характеристику. Если она уже используется в материалах —
 * удаление запрещено, чтобы не потерять значения.
 */
export function deleteAttr(db, id) {
  const used = db.prepare('SELECT COUNT(*) AS c FROM mat_values WHERE attr_id = ?').get(id).c;
  if (used > 0) {
    return { ok: false, error: `Характеристика используется в ${used} материалах — сначала уберите значения` };
  }
  const r = db.prepare('DELETE FROM mat_attrs WHERE id = ?').run(id);
  return r.changes > 0 ? { ok: true } : { ok: false, error: 'Характеристика не найдена' };
}

/** Добавить синоним названия — чтобы будущие варианты сводились к этой записи */
export function addAttrAlias(db, id, alias) {
  const text = String(alias ?? '').trim();
  if (!text) return { ok: false, error: 'Пустой синоним' };
  const norm = normalizeAttrName(text);
  if (!norm) return { ok: false, error: 'Синоним состоит только из знаков' };
  const dup = db.prepare('SELECT attr_id FROM mat_attr_aliases WHERE alias_norm = ?').get(norm);
  if (dup) {
    return dup.attr_id === id
      ? { ok: true, existed: true }
      : { ok: false, error: 'Такой синоним уже привязан к другой характеристике' };
  }
  // Синоним не должен совпадать с названием другой характеристики
  const clash = db.prepare('SELECT id FROM mat_attrs WHERE name_norm = ? AND id != ?').get(norm, id);
  if (clash) return { ok: false, error: 'Такое название уже есть у другой характеристики' };

  db.prepare('INSERT INTO mat_attr_aliases (id, attr_id, alias, alias_norm) VALUES (?, ?, ?, ?)')
    .run(randomUUID(), id, text, norm);
  return { ok: true, attr: getAttr(db, id) };
}

export function removeAttrAlias(db, id, alias) {
  const norm = normalizeAttrName(alias);
  db.prepare('DELETE FROM mat_attr_aliases WHERE attr_id = ? AND alias_norm = ?').run(id, norm);
  return { ok: true, attr: getAttr(db, id) };
}

// ─── Материалы ───────────────────────────────────────────────────────

/**
 * Привести строку к виду, пригодному для поиска без учёта регистра.
 *
 * SQLite умеет регистронезависимый LIKE только для латиницы: `LIKE '%клипса%'`
 * не находит «Клипса», и поиск по наименованию работал только при точном
 * совпадении регистра. Поэтому сравниваем в JS через toLowerCase — он
 * сворачивает и кириллицу.
 */
export function normalizeSearch(value) {
  return String(value ?? '').toLowerCase().replace(/ё/g, 'е').trim();
}

/**
 * Совпадает ли материал с поисковым запросом.
 *
 * Ищем по наименованию, коду, артикулу поставщика и группе: пользователь часто
 * помнит не точное название, а «уплотнитель» или «фурнитура», а закупщик ищет
 * по артикулу из прайса поставщика. Пробелы в запросе игнорируются по краям,
 * а несколько слов должны встретиться все — так «клипса створки» находит
 * «Клипса створки DH-4-8».
 */
export function itemMatchesQuery(item, query) {
  const q = normalizeSearch(query);
  if (!q) return true;
  const haystack = normalizeSearch(
    [item.name, item.code, item.artikul_postavshchika, item.group_name].filter(Boolean).join(' '),
  );
  return q.split(/\s+/).every((word) => haystack.includes(word));
}

/**
 * Список материалов с группой и значениями характеристик.
 * @param {object} db
 * @param {{group?: string, query?: string, limit?: number}} [opts]
 */
export function listItems(db, opts = {}) {
  const cond = [];
  const params = [];
  if (opts.group) { cond.push('i.group_id = ?'); params.push(opts.group); }
  // Фильтр по системе: материал попадает в каталог, только если он привязан
  // к этой системе. Связь многие-ко-многим, поэтому EXISTS, а не JOIN:
  // JOIN размножил бы строки по числу систем.
  if (opts.system) {
    cond.push('EXISTS (SELECT 1 FROM system_items si WHERE si.item_id = i.id AND si.system_id = ?)');
    params.push(opts.system);
  }
  const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
  const limit = Number.isFinite(opts.limit) ? Math.max(1, opts.limit) : 2000;
  // Поиск по наименованию — в JS, а не в SQL: SQLite не сворачивает регистр
  // кириллицы, и «клипса» не находила «Клипсу». Материалов около тысячи,
  // поэтому фильтрация в памяти дешевле, чем поддержка ICU в SQLite.
  //
  // Артикул поставщика лежит в характеристике, а не в колонке таблицы, поэтому
  // достаём его подзапросом: иначе поиск по артикулу из прайса поставщика
  // ничего не находил бы, хотя колонка в таблице есть.
  const all = db.prepare(`
    SELECT i.*, g.name AS group_name, u.name AS unit_name,
           (SELECT v.value_text
              FROM mat_values v
              JOIN mat_attrs a ON a.id = v.attr_id
             WHERE v.item_id = i.id AND a.code = 'artikul_postavshchika'
             LIMIT 1) AS artikul_postavshchika
      FROM mat_items i
      LEFT JOIN mat_groups g ON g.id = i.group_id
      LEFT JOIN mat_units u ON u.code = i.unit
      ${where}
     ORDER BY COALESCE(g.sorting, 999), i.name
  `).all(...params);
  const rows = (opts.query ? all.filter((r) => itemMatchesQuery(r, opts.query)) : all)
    .slice(0, limit);

  // Значения одним запросом, чтобы не делать N+1
  if (rows.length) {
    const ids = rows.map((r) => r.id);
    const placeholders = ids.map(() => '?').join(',');
    const vals = db.prepare(`
      SELECT v.item_id, v.attr_id, v.value_num, v.value_text, v.value_bool,
             a.name AS attr_name, a.code AS attr_code, a.value_type, u.name AS unit_name
        FROM mat_values v
        JOIN mat_attrs a ON a.id = v.attr_id
        LEFT JOIN mat_units u ON u.code = a.unit
       WHERE v.item_id IN (${placeholders})
    `).all(...ids);
    const byItem = new Map();
    for (const v of vals) {
      if (!byItem.has(v.item_id)) byItem.set(v.item_id, []);
      byItem.get(v.item_id).push(v);
    }
    for (const r of rows) r.values = byItem.get(r.id) || [];

    // Системы материала: в карточке видно, где он применяется. Одним
    // запросом на весь список — иначе на 800 материалов ушло бы 800 запросов.
    // В базе без таблицы систем (минимальная схема в тестах) просто нет
    // принадлежности — материал считается общим.
    try {
      const sysRows = db.prepare(`
        SELECT si.item_id, s.id AS system_id, s.name AS system_name
          FROM system_items si
          JOIN systems s ON s.id = si.system_id
         WHERE si.item_id IN (${placeholders})
         ORDER BY s.sorting, s.name
      `).all(...ids);
      const byItemSystems = new Map();
      for (const r of sysRows) {
        if (!byItemSystems.has(r.item_id)) byItemSystems.set(r.item_id, []);
        byItemSystems.get(r.item_id).push({ id: r.system_id, name: r.system_name });
      }
      for (const r of rows) r.systems = byItemSystems.get(r.id) || [];
    } catch {
      for (const r of rows) r.systems = [];
    }

    // Фотографии: в списке у каждой строки видно главное фото. Одним
    // запросом на весь список, а не по запросу на материал.
    const byPhotos = photosForItems(db, ids);
    for (const r of rows) {
      const photos = byPhotos.get(r.id) ?? [];
      r.photos = photos;
      // Главное фото — первое. Отдаём отдельным полем, чтобы списку не
      // приходилось каждый раз брать photos[0] и проверять пустоту.
      r.primaryPhoto = photos[0] ?? null;
    }
  }
  return rows;
}

/**
 * Несколько материалов по списку id — только поля, нужные для подписи.
 *
 * Нужно окну спецификации элемента: там показываются название, артикул,
 * единица и цена материала, и они должны быть свежими. Полный список из
 * восьмисот материалов весит больше мегабайта, поэтому за точечным
 * обновлением ходим отдельно и только за нужными позициями.
 *
 * @param {object} db
 * @param {string[]} ids
 */
export function listItemsByIds(db, ids) {
  const unique = [...new Set((ids ?? []).map((id) => String(id ?? '').trim()).filter(Boolean))];
  if (!unique.length) return [];
  const placeholders = unique.map(() => '?').join(',');
  return db.prepare(`
    SELECT i.id, i.code, i.name, i.group_id, i.unit, i.price_cents, i.is_active,
           g.name AS group_name, u.name AS unit_name
      FROM mat_items i
      LEFT JOIN mat_groups g ON g.id = i.group_id
      LEFT JOIN mat_units u ON u.code = i.unit
     WHERE i.id IN (${placeholders})
  `).all(...unique);
}

export function getItem(db, id) {
  const row = db.prepare(`
    SELECT i.*, g.name AS group_name, u.name AS unit_name
      FROM mat_items i
      LEFT JOIN mat_groups g ON g.id = i.group_id
      LEFT JOIN mat_units u ON u.code = i.unit
     WHERE i.id = ?
  `).get(id);
  if (!row) return null;
  row.values = db.prepare(`
    SELECT v.*, a.name AS attr_name, a.code AS attr_code, a.value_type, u.name AS unit_name
      FROM mat_values v
      JOIN mat_attrs a ON a.id = v.attr_id
      LEFT JOIN mat_units u ON u.code = a.unit
     WHERE v.item_id = ?
     ORDER BY a.name
  `).all(id);
  // Системы материала: в карточке это список галочек, в котором видно, где
  // материал применяется. Формат тот же, что в списке материалов, — иначе
  // клиенту пришлось бы помнить, где id, а где объект.
  row.systems = itemSystems(db, id);
  // Фото в карточке: их список нужен, чтобы показать галерею и кнопки.
  row.photos = listPhotos(db, id);
  return row;
}

export function createItem(db, data) {
  const name = String(data?.name ?? '').trim();
  if (!name) return { ok: false, error: 'Укажите наименование материала' };
  const id = randomUUID();
  db.prepare(`
    INSERT INTO mat_items (id, code, name, group_id, unit, price_cents, price_unit, note,
      is_active, legacy_ref, legacy_class, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    data?.code ? String(data.code).trim() : null,
    name,
    data?.group_id || null,
    data?.unit || null,
    numOrNull(data?.price_cents),
    data?.price_unit || null,
    data?.note ? String(data.note) : null,
    data?.is_active === 0 ? 0 : 1,
    data?.legacy_ref ?? null,
    data?.legacy_class ?? null,
    now(), now(),
  );
  if (Array.isArray(data?.values)) setItemValues(db, id, data.values);
  // Системы, в которых состоит материал. Не заданы — материал общий: в этом
  // случае привязываем к системе по умолчанию, иначе он не попадёт ни в один
  // каталог и его нельзя будет выбрать в конструкторе.
  if (Array.isArray(data?.systems)) setItemSystems(db, id, data.systems);
  else if (data?.systems === undefined) setItemSystems(db, id, [defaultSystemId(db)].filter(Boolean));
  return { ok: true, item: getItem(db, id) };
}

export function updateItem(db, id, data) {
  const cur = db.prepare('SELECT id FROM mat_items WHERE id = ?').get(id);
  if (!cur) return { ok: false, error: 'Материал не найден' };
  const sets = [];
  const params = [];
  for (const f of ITEM_WRITABLE) {
    if (data[f] === undefined) continue;
    sets.push(`${f} = ?`);
    if (f === 'price_cents') params.push(numOrNull(data[f]));
    else if (f === 'is_active') params.push(data[f] ? 1 : 0);
    else params.push(data[f] === '' ? null : data[f]);
  }
  if (sets.length) {
    sets.push('updated_at = ?');
    params.push(now(), id);
    db.prepare(`UPDATE mat_items SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }
  if (Array.isArray(data?.values)) setItemValues(db, id, data.values);
  if (Array.isArray(data?.systems)) setItemSystems(db, id, data.systems);
  return { ok: true, item: getItem(db, id) };
}

export function deleteItem(db, id) {
  const r = db.prepare('DELETE FROM mat_items WHERE id = ?').run(id);
  return r.changes > 0 ? { ok: true } : { ok: false, error: 'Материал не найден' };
}

/**
 * Записать значения характеристик материала.
 *
 * Значения приходят массивом `{attr_id, value}`. Пустое значение удаляет
 * пару. Тип колонки выбирается по типу характеристики, чтобы числа
 * оставались числами и по ним работали фильтры.
 */
export function setItemValues(db, itemId, values) {
  const upsert = db.prepare(`
    INSERT INTO mat_values (item_id, attr_id, value_num, value_text, value_bool)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(item_id, attr_id) DO UPDATE SET
      value_num = excluded.value_num,
      value_text = excluded.value_text,
      value_bool = excluded.value_bool
  `);
  const del = db.prepare('DELETE FROM mat_values WHERE item_id = ? AND attr_id = ?');
  for (const v of values) {
    const attrId = v?.attr_id;
    if (!attrId) continue;
    const attr = db.prepare('SELECT value_type FROM mat_attrs WHERE id = ?').get(attrId);
    if (!attr) continue;
    // Значение приходит полем `value`. Но GET /api/materials/items отдаёт
    // записи в форме базы (`value_num` / `value_text` / `value_bool`), и если
    // такую запись вернуть в PUT без переупаковки, `value` окажется пустым —
    // характеристика молча удалится. Поэтому принимаем обе формы: сначала
    // `value`, затем сырые колонки. Иначе правка цены через API стирает
    // «Высоту» у добора, и он перестаёт рисоваться.
    const raw = v.value !== undefined
      ? v.value
      : (v.value_num ?? v.value_text ?? v.value_bool);
    const empty = raw === null || raw === undefined || raw === '';
    if (empty) { del.run(itemId, attrId); continue; }
    if (attr.value_type === 'number') {
      const n = Number(String(raw).replace(',', '.'));
      if (!Number.isFinite(n)) { del.run(itemId, attrId); continue; }
      upsert.run(itemId, attrId, n, null, null);
    } else if (attr.value_type === 'bool') {
      upsert.run(itemId, attrId, null, null, (raw === true || raw === '1' || raw === 'true') ? 1 : 0);
    } else {
      upsert.run(itemId, attrId, null, String(raw), null);
    }
  }
  db.prepare('UPDATE mat_items SET updated_at = ? WHERE id = ?').run(now(), itemId);
  return { ok: true };
}

// ─── Вспомогательное ─────────────────────────────────────────────────

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

/** Группы характеристик */
export function listAttrGroups(db) {
  return db.prepare('SELECT * FROM mat_attr_groups ORDER BY sorting, name').all();
}

/** Группы материалов */
export function listMatGroups(db) {
  // С числом материалов: по нему видно, пустая группа или нет, и понятно,
  // что произойдёт при удалении.
  return db.prepare(`
    SELECT g.*, (SELECT COUNT(*) FROM mat_items i WHERE i.group_id = g.id) AS items_count
      FROM mat_groups g
     ORDER BY g.sorting, g.name
  `).all();
}

/**
 * Создать группу материалов.
 *
 * Код группы — машинный идентификатор, по нему конструктор ищет «профили»,
 * «фурнитуру», «заполнения», «цвета». Поэтому у новой группы код
 * латиницей: кириллический код сломал бы поиск по группе.
 *
 * @param {object} db
 * @param {{code?:string, name:string, sorting?:number, note?:string}} data
 * @returns {{ok:boolean, group?:object, error?:string}}
 */
export function createMatGroup(db, data) {
  const name = String(data?.name ?? '').trim();
  if (!name) return { ok: false, error: 'Укажите название группы' };

  let code = String(data?.code ?? '').trim().toLowerCase();
  if (!code) {
    // Код из названия: «Доборные профили» → «dobornye-profili».
    code = translitCode(name);
  }
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(code)) {
    return { ok: false, error: 'Код группы: латиница, цифры и дефис, начинается с буквы' };
  }
  if (db.prepare('SELECT 1 AS x FROM mat_groups WHERE code = ?').get(code)) {
    return { ok: false, error: `Группа с кодом «${code}» уже есть` };
  }
  const sameName = db.prepare('SELECT code FROM mat_groups WHERE name = ? COLLATE NOCASE').get(name);
  if (sameName) return { ok: false, error: `Группа «${name}» уже есть` };

  const id = `mg-${code}`;
  if (db.prepare('SELECT 1 AS x FROM mat_groups WHERE id = ?').get(id)) {
    return { ok: false, error: `Группа «${name}» уже есть` };
  }
  db.prepare('INSERT INTO mat_groups (id, code, name, sorting, note) VALUES (?,?,?,?,?)').run(
    id,
    code,
    name,
    Number.isFinite(Number(data?.sorting)) ? Math.trunc(Number(data.sorting)) : 100,
    data?.note ? String(data.note) : null,
  );
  return { ok: true, group: db.prepare('SELECT * FROM mat_groups WHERE id = ?').get(id) };
}

/**
 * Изменить группу: название, порядок, примечание. Код не меняется — на него
 * завязаны запросы каталога и поиск в конструкторе.
 *
 * @param {object} db
 * @param {string} id
 * @param {object} data
 * @returns {{ok:boolean, group?:object, error?:string}}
 */
export function updateMatGroup(db, id, data) {
  const cur = db.prepare('SELECT * FROM mat_groups WHERE id = ?').get(id);
  if (!cur) return { ok: false, error: 'Группа не найдена' };
  const name = data?.name === undefined ? cur.name : String(data.name).trim();
  if (!name) return { ok: false, error: 'Название группы не может быть пустым' };
  if (name !== cur.name) {
    const same = db.prepare('SELECT id FROM mat_groups WHERE name = ? COLLATE NOCASE AND id <> ?').get(name, id);
    if (same) return { ok: false, error: `Группа «${name}» уже есть` };
  }
  db.prepare('UPDATE mat_groups SET name = ?, sorting = ?, note = ? WHERE id = ?').run(
    name,
    data?.sorting === undefined ? cur.sorting : Math.trunc(Number(data.sorting) || 0),
    data?.note === undefined ? cur.note : (data.note ? String(data.note) : null),
    id,
  );
  return { ok: true, group: db.prepare('SELECT * FROM mat_groups WHERE id = ?').get(id) };
}

/**
 * Удалить группу.
 *
 * Материалы не удаляются: у них `ON DELETE SET NULL`, они остаются в базе
 * «без группы». Иначе удаление группы уносило бы с собой материалы, которые
 * уже посчитаны в заказах и напечатаны в спецификациях.
 *
 * @param {object} db
 * @param {string} id
 * @returns {{ok:boolean, error?:string, detached?:number}}
 */
export function deleteMatGroup(db, id) {
  const cur = db.prepare('SELECT * FROM mat_groups WHERE id = ?').get(id);
  if (!cur) return { ok: false, error: 'Группа не найдена' };
  const count = db.prepare('SELECT COUNT(*) AS c FROM mat_items WHERE group_id = ?').get(id).c;
  db.prepare('DELETE FROM mat_groups WHERE id = ?').run(id);
  return { ok: true, detached: count };
}

/** Код из русского названия: «Доборные профили» → «dobornye-profili». */
function translitCode(name) {
  const map = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i',
    й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
    у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '',
    э: 'e', ю: 'yu', я: 'ya',
  };
  const base = String(name).toLowerCase()
    .split('').map((ch) => (ch in map ? map[ch] : ch)).join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  return base || 'group';
}

/** Единицы измерения */
export function listUnits(db) {
  return db.prepare('SELECT * FROM mat_units ORDER BY kind, name').all();
}
