/**
 * Цвета и покрытия — записи базы номенклатуры (группа mg-colors).
 *
 * Цвет — это материал, но с особым набором характеристик: наименование, код
 * цвета (hex) и, для алюминия, номер RAL. Конструктор раскладывает их по трём
 * спискам палитры — тона дерева, Sikkens и алюминиевые накладки — и отдельно
 * по списку пород для текстуры.
 *
 * Раньше вид определялся только по названию («RAL …» — алюминий, «… Sikkens» —
 * Sikkens, остальное — дерево). Для справочника эталона это работало, но
 * пользовательский цвет «Алюминий графит» попал бы в тона дерева. Поэтому
 * появилась характеристика «Вид цвета»: если она заполнена, она главнее
 * названия. Пустая — разбор по названию, как раньше, чтобы старые записи не
 * поменяли группу.
 *
 * @module store/colors
 */

import { createItem, updateItem, getItem } from './materials.js';
import { listSystems, setItemSystems } from './systems.js';

/** Группа номенклатуры, в которой живут цвета. */
export const COLOR_GROUP_ID = 'mg-colors';

/** Вид цвета: код → подпись. Подпись хранится в характеристике «Вид цвета». */
export const COLOR_KINDS = {
  wood: 'Дерево',
  ral: 'Алюминий (RAL)',
  sikkens: 'Sikkens',
};

/** Подпись → код. Нужна, чтобы разобрать значение характеристики. */
const KIND_BY_LABEL = new Map(
  Object.entries(COLOR_KINDS).map(([code, label]) => [label.toLowerCase(), code]),
);

/** Коды характеристик, с которыми работает палитра. */
export const COLOR_ATTR = {
  name: 'cvet',         // Цвет — дублирует наименование, по нему ищет справочник
  hex: 'kod_cveta',     // Код цвета — hex без решётки
  ral: 'ral',           // RAL
  kind: 'vid_cveta',    // Вид цвета
  texture: 'tekstura',  // Доступен как текстура
};

// ─── Разбор значений ─────────────────────────────────────────────────

/**
 * Нормализовать hex: `#7b5b45`, `7B5B45` → `#7B5B45`.
 *
 * Принимает трёхзначную запись (`#abc`) и разворачивает её в шестизначную:
 * иначе палитра не сможет показать образец.
 *
 * @param {string} raw
 * @returns {string} hex с решёткой в верхнем регистре либо пустая строка
 */
export function normalizeHex(raw) {
  let s = String(raw ?? '').trim().replace(/^#/, '');
  if (!s) return '';
  if (/^[0-9a-fA-F]{3}$/.test(s)) s = s.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return '';
  return '#' + s.toUpperCase();
}

/**
 * Вид цвета по названию — то же правило, что было в палитре.
 *
 * Остаётся запасным вариантом для записей без характеристики «Вид цвета».
 *
 * @param {string} name
 * @param {string} [ral]
 * @returns {'wood'|'ral'|'sikkens'}
 */
export function kindFromName(name, ral = '') {
  const n = String(name ?? '');
  const r = String(ral ?? '');
  if (/^RAL\b/i.test(n) || /^RAL\s*\d/i.test(r)) return 'ral';
  if (/sikkens/i.test(n) || /sikkens/i.test(r)) return 'sikkens';
  return 'wood';
}

/**
 * Вид цвета записи: характеристика главнее названия.
 *
 * Принимает и подпись («Алюминий (RAL)»), и код (`ral`) — из формы приходит
 * код, из базы подпись.
 *
 * @param {{name?:string, ral?:string, kind?:string}} color
 * @returns {'wood'|'ral'|'sikkens'}
 */
export function resolveKind(color) {
  const explicit = String(color?.kind ?? '').trim();
  const lower = explicit.toLowerCase();
  if (lower && lower in COLOR_KINDS) return lower;
  if (explicit && KIND_BY_LABEL.has(lower)) return KIND_BY_LABEL.get(lower);
  return kindFromName(color?.name, color?.ral);
}

// ─── Чтение ──────────────────────────────────────────────────────────

/** Характеристики материала одной картой: код характеристики → значение. */
function attrsOf(item) {
  const map = new Map();
  for (const v of item?.values ?? []) {
    const code = v.attr_code;
    if (!code) continue;
    map.set(code, v.value_text ?? v.value_num ?? v.value_bool ?? null);
  }
  return map;
}

/**
 * Привести запись материала к виду цвета.
 *
 * @param {Object} item — результат getItem (материал со значениями)
 * @returns {Object}
 */
export function toColor(item) {
  const a = attrsOf(item);
  const name = String(item?.name ?? '');
  const rawHex = String(a.get(COLOR_ATTR.hex) ?? '').trim();
  const ral = String(a.get(COLOR_ATTR.ral) ?? '');
  const kind = resolveKind({ name, ral, kind: a.get(COLOR_ATTR.kind) });
  return {
    id: item.id,
    code: item.code ?? '',
    name,
    hex: normalizeHex(rawHex),
    // Как записано в базе (без решётки) — в этом виде значение уходит обратно
    hexRaw: rawHex.replace(/^#/, '').toUpperCase(),
    ral,
    kind,
    kindLabel: COLOR_KINDS[kind],
    // 1 / 0 — характеристика заполнена; null — не заполнена, породу определяем
    // по названию (так жили записи до появления признака).
    texture: a.has(COLOR_ATTR.texture) ? Boolean(Number(a.get(COLOR_ATTR.texture))) : null,
    isActive: Number(item.is_active) !== 0,
    note: item.note ?? '',
    // Системы, в которых применяется цвет: в карточке это список галочек.
    systems: item.systems ?? [],
  };
}

/**
 * Список цветов.
 *
 * По умолчанию только активные: скрытый цвет не должен попадать в палитру
 * конструктора. Инструмент показывает и скрытые — иначе скрытый цвет нельзя
 * было бы вернуть.
 *
 * @param {Object} db
 * @param {{includeHidden?:boolean}} [opts]
 * @returns {Object[]}
 */
/**
 * Есть ли в базе таблицы систем.
 *
 * Часть тестов собирает минимальную схему вручную, без миграций: таблиц
 * `systems` и `system_items` там нет. Принадлежность системам — надстройка,
 * и её отсутствие не должно ломать чтение справочника.
 */
function hasSystemTables(db) {
  try {
    return Boolean(db.prepare(
      "SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name='system_items'",
    ).get());
  } catch {
    return false;
  }
}

export function listColors(db, opts = {}) {
  // Фильтр по системе: палитра конструктора — это цвета текущей системы.
  // Без фильтра в списке ПВХ висели бы породы дерева. В базе без таблицы
  // систем (минимальная схема в тестах) фильтровать нечем — отдаём всё.
  const canFilter = Boolean(opts.system) && hasSystemTables(db);
  const sysCond = canFilter
    ? 'AND EXISTS (SELECT 1 FROM system_items si WHERE si.item_id = mat_items.id AND si.system_id = ?)'
    : '';
  const params = [COLOR_GROUP_ID];
  if (canFilter) params.push(opts.system);
  const rows = db.prepare(`
    SELECT id FROM mat_items
     WHERE group_id = ?
       ${opts.includeHidden ? '' : 'AND is_active = 1'}
       ${sysCond}
     ORDER BY name
  `).all(...params);
  const out = [];
  for (const r of rows) {
    const item = getItem(db, r.id);
    if (item) out.push(toColor(item));
  }
  return out;
}

/** Один цвет по id. */
export function getColor(db, id) {
  const item = getItem(db, id);
  if (!item || item.group_id !== COLOR_GROUP_ID) return null;
  return toColor(item);
}

// ─── Запись ──────────────────────────────────────────────────────────

/**
 * Следующий свободный артикул цвета.
 *
 * В справочнике эталона цвета пронумерованы как `000010260`. Продолжаем эту
 * нумерацию, чтобы новые записи не выбивались из ряда. Если номеров такого
 * вида нет — начинаем с 000020000: он выше эталонных и пересечься не может.
 *
 * @param {Object} db
 * @returns {string}
 */
export function nextColorCode(db) {
  const rows = db.prepare(`
    SELECT code FROM mat_items
     WHERE group_id = ?
       AND code GLOB '[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
  `).all(COLOR_GROUP_ID);
  let max = 0;
  for (const r of rows) {
    const n = Number(r.code);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return String(max ? max + 1 : 20000).padStart(9, '0');
}

/** id характеристики по коду; null, если такой характеристики в базе нет. */
function attrId(db, code) {
  return db.prepare('SELECT id FROM mat_attrs WHERE code = ?').get(code)?.id ?? null;
}

/** Проверить входные данные цвета. Возвращает текст ошибки или пустую строку. */
function validate(data, { partial = false } = {}) {
  if (!partial || data?.name !== undefined) {
    const name = String(data?.name ?? '').trim();
    if (!name) return 'Укажите наименование цвета';
    if (name.length > 120) return 'Наименование длиннее 120 символов';
  }
  if (data?.hex !== undefined && String(data.hex).trim() !== '' && !normalizeHex(data.hex)) {
    return 'Код цвета — hex из шести знаков, например 7B5B45';
  }
  if (data?.kind !== undefined && String(data.kind).trim() !== '') {
    const k = String(data.kind).trim().toLowerCase();
    if (!(k in COLOR_KINDS) && !KIND_BY_LABEL.has(k)) {
      return 'Вид цвета: дерево, алюминий (RAL) или Sikkens';
    }
  }
  return '';
}

/**
 * Значения характеристик для записи.
 *
 * Берутся только те поля, которые пришли в `data`: при правке это не даёт
 * затереть характеристики, которых форма не касалась.
 *
 * `cvet` дублирует наименование — по нему цвет находит справочник, и без него
 * запись выглядит пустой в карточке материала.
 */
function valuesOf(db, data) {
  const values = [];
  const add = (attrCode, value) => {
    const id = attrId(db, attrCode);
    if (id) values.push({ attr_id: id, value });
  };
  if (data.name !== undefined) add(COLOR_ATTR.name, String(data.name).trim());
  // Артикул поставщика у цвета не пишем: в номенклатуре эталона у цветов его
  // нет, есть только числовой код. Раньше сюда попадал код цвета — и
  // характеристика «Артикул» хранила копию кода.
  if (data.hex !== undefined) {
    add(COLOR_ATTR.hex, String(data.hex).trim().replace(/^#/, '').toUpperCase());
  }
  if (data.ral !== undefined) add(COLOR_ATTR.ral, String(data.ral).trim());
  if (data.kind !== undefined) {
    add(COLOR_ATTR.kind, COLOR_KINDS[resolveKind({ kind: data.kind, name: data.name })]);
  }
  if (data.texture !== undefined) {
    // Булева характеристика: setItemValues распознаёт только true / '1' /
    // 'true', а число 1 считает ложью. Пишем явный false вместо пустой
    // строки: пустая строка удаляет значение, и признак снова начинает
    // определяться по названию — а пользователь как раз снял галочку.
    add(COLOR_ATTR.texture, data.texture ? true : false);
  }
  return values;
}

/**
 * Цвет с таким наименованием уже есть? Возвращает id дубля или null.
 *
 * Сравнение делаем в JS, а не через SQL `lower()`: в SQLite эта функция
 * понижает регистр только у латиницы, и «Дуб» с «дуб» прошли бы как разные
 * названия.
 */
function findDuplicate(db, name, exceptId = null) {
  const target = String(name ?? '').trim().toLowerCase();
  if (!target) return null;
  const rows = db.prepare('SELECT id, name FROM mat_items WHERE group_id = ?').all(COLOR_GROUP_ID);
  for (const r of rows) {
    if (exceptId && r.id === exceptId) continue;
    if (String(r.name ?? '').trim().toLowerCase() === target) return r.id;
  }
  return null;
}

/** Все системы справочника: цвет по умолчанию доступен в каждой. */
function allSystemIds(db) {
  return listSystems(db, { withCounts: false }).map((s) => s.id);
}

/**
 * Создать цвет.
 *
 * @param {Object} db
 * @param {{name:string, hex?:string, kind?:string, ral?:string, texture?:boolean, note?:string, code?:string}} data
 * @returns {{ok:boolean, color?:Object, error?:string}}
 */
export function createColor(db, data = {}) {
  const err = validate(data);
  if (err) return { ok: false, error: err };

  const name = String(data.name).trim();
  if (findDuplicate(db, name)) return { ok: false, error: `Цвет «${name}» уже есть в справочнике` };

  const code = String(data.code ?? '').trim() || nextColorCode(db);
  const r = createItem(db, {
    code,
    name,
    group_id: COLOR_GROUP_ID,
    unit: 'pcs',
    is_active: 1,
    note: data.note ? String(data.note) : null,
    // Цвет — общая палитра производства: новый цвет сразу доступен во всех
    // системах. Раньше он привязывался только к системе по умолчанию, и в
    // новых системах выбора цвета не было. Нужные системы пользователь
    // оставляет галочками в карточке цвета.
    systems: Array.isArray(data.systems) ? data.systems : allSystemIds(db),
    // Признак текстуры пишем всегда: у новой записи он задан явно — галочкой
    // в форме. Иначе цвет с «дубом» в названии попал бы в список пород против
    // воли пользователя, который галочку не ставил.
    values: valuesOf(db, { ...data, name, texture: data.texture === true }),
  });
  if (!r.ok) return r;
  return { ok: true, color: toColor(r.item) };
}

/**
 * Изменить цвет.
 *
 * @param {Object} db
 * @param {string} id
 * @param {Object} data — любые из {name, hex, kind, ral, texture, isActive, note}
 * @returns {{ok:boolean, color?:Object, error?:string}}
 */
export function updateColor(db, id, data = {}) {
  const item = getItem(db, id);
  if (!item || item.group_id !== COLOR_GROUP_ID) return { ok: false, error: 'Цвет не найден' };

  const err = validate(data, { partial: true });
  if (err) return { ok: false, error: err };

  const patch = {};
  if (data.name !== undefined) {
    const name = String(data.name).trim();
    if (findDuplicate(db, name, id)) return { ok: false, error: `Цвет «${name}» уже есть в справочнике` };
    patch.name = name;
  }
  if (data.isActive !== undefined) patch.is_active = data.isActive ? 1 : 0;
  if (data.note !== undefined) patch.note = data.note ? String(data.note) : null;

  const values = valuesOf(db, data);
  if (values.length) patch.values = values;

  const r = updateItem(db, id, patch);
  if (!r.ok) return r;
  // Системы цвета — полный список галочек из карточки, как у материалов:
  // замена набора целиком. После записи перечитываем цвет, чтобы вернуть
  // актуальный состав систем.
  if (Array.isArray(data?.systems)) setItemSystems(db, id, data.systems);
  return { ok: true, color: toColor(getItem(db, id)) };
}

/**
 * Скрыть или вернуть цвет.
 *
 * Скрытие вместо удаления: цвет может стоять в сохранённых заказах, и удаление
 * сделало бы их незагружаемыми. Скрытый цвет пропадает из палитры, но остаётся
 * в базе и в старых заказах.
 *
 * @param {Object} db
 * @param {string} id
 * @param {boolean} active
 * @returns {{ok:boolean, color?:Object, error?:string}}
 */
export function setColorActive(db, id, active) {
  return updateColor(db, id, { isActive: active });
}
