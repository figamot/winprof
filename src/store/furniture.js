/**
 * Чтение каталога фурнитуры из базы.
 *
 * Движок (`src/core/furniture.js`) работает с данными в памяти и ничего не
 * знает про SQL. Здесь каталог превращается в ту форму, которую он ждёт:
 * список наборов, карта вложенных наборов и функция поиска детали.
 *
 * Разделение то же, что у elementSpec.js: логика расчёта отдельно, доступ к
 * базе отдельно. Так движок проверяется тестами без базы, а запросы можно
 * менять, не трогая расчёт.
 */

import { randomUUID } from 'node:crypto';
import { expandFurnSpec, furnLimitRanges, checkSashLimits } from '../core/furniture.js';
import { unitLabel } from '../core/elementSpec.js';
import { listUnits } from './materials.js';
import { furnitureSystemIds } from './systems.js';

/**
 * Есть ли в базе таблица принадлежности фурнитуры системам.
 *
 * Минимальные схемы в тестах собираются без миграций: там этих таблиц нет.
 * Принадлежность системам — надстройка, и её отсутствие не должно ломать
 * чтение каталога.
 */
function hasSystemFurniture(db) {
  try {
    return Boolean(db.prepare(
      "SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name='system_furniture'",
    ).get());
  } catch {
    return false;
  }
}

/**
 * Загрузить каталог фурнитуры для расчёта.
 *
 * Состав и ограничения раскладываются по наборам заранее, чтобы движок не
 * ходил в базу на каждую строку: у 78 наборов 776 строк состава, и построчные
 * запросы дали бы сотни обращений.
 *
 * @param {object} db
 * @param {{systemName?:string, onlySets?:boolean}} [opts]
 * @returns {{sets:object[], nested:Map<string,object>, lookup:(ref:string)=>object|null}}
 */
export function loadFurnCatalog(db, opts = {}) {
  const where = [];
  const params = [];
  if (opts.systemName) { where.push('system_name = ?'); params.push(opts.systemName); }
  if (opts.onlySets) where.push('is_set = 1');
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const setRows = db.prepare(`
    SELECT * FROM furn_sets ${whereSql} ORDER BY system_name, name
  `).all(...params);

  if (!setRows.length) return { sets: [], nested: new Map(), lookup: () => null };

  // Состав и ограничения — двумя запросами на весь каталог, а не по набору
  const specRows = db.prepare('SELECT * FROM furn_spec ORDER BY set_ref, elm, dop').all();
  const restrRows = db.prepare('SELECT * FROM furn_restrictions ORDER BY set_ref, elm, dop').all();
  const tuneRows = db.prepare('SELECT * FROM furn_open_tunes ORDER BY set_ref, side').all();

  const specBySet = new Map();
  for (const r of specRows) {
    if (!specBySet.has(r.set_ref)) specBySet.set(r.set_ref, []);
    specBySet.get(r.set_ref).push(specRowToEngine(r));
  }
  const restrBySet = new Map();
  for (const r of restrRows) {
    if (!restrBySet.has(r.set_ref)) restrBySet.set(r.set_ref, []);
    restrBySet.get(r.set_ref).push(restrRowToEngine(r));
  }
  const tuneBySet = new Map();
  for (const r of tuneRows) {
    if (!tuneBySet.has(r.set_ref)) tuneBySet.set(r.set_ref, []);
    tuneBySet.get(r.set_ref).push(tuneRowToEngine(r));
  }

  const sets = [];
  const nested = new Map();
  for (const row of setRows) {
    const set = setRowToEngine(row);
    set.specification = specBySet.get(row.ref) ?? [];
    set.specificationRestrictions = restrBySet.get(row.ref) ?? [];
    set.openTunes = tuneBySet.get(row.ref) ?? [];
    sets.push(set);
    // Вложенным может быть только набор с составом
    if (row.is_set && set.specification.length) {
      nested.set(row.ref, {
        set,
        spec: set.specification,
        restrictions: set.specificationRestrictions,
      });
    }
  }

  return { sets, nested, lookup: makeItemLookup(db) };
}

/** Строка furn_sets → объект движка. */
function setRowToEngine(row) {
  return {
    ref: row.ref,
    id: row.code,
    name: row.name,
    parentRef: row.parent_ref,
    systemRef: row.parent_ref,
    systemName: row.system_name,
    isFolder: Boolean(row.is_folder),
    isSet: Boolean(row.is_set),
    openType: row.open_type,
    flapWeightMax: row.flap_weight_max,
    sideCount: row.side_count,
    handleSide: row.handle_side,
    leftRight: Boolean(row.left_right),
    isSliding: Boolean(row.is_sliding),
    applying: row.applying,
    direction: Boolean(row.direction),
    note: row.note,
    // Пресет ссылается на конкретный набор: у пресета своего состава нет
    furnSetRef: row.furn_set_ref,
    captured: Boolean(row.captured),
    // Заполняются ниже
    specification: [],
    specificationRestrictions: [],
    openTunes: [],
  };
}

/** Строка furn_spec → строка состава в терминах движка. */
function specRowToEngine(row) {
  return {
    elm: row.elm,
    dop: row.dop,
    nom: row.nom_ref,
    quantity: row.quantity,
    coefficient: row.coefficient,
    flapWeightMin: row.flap_weight_min,
    flapWeightMax: row.flap_weight_max,
    side: row.side,
    overmeasure: Boolean(row.overmeasure),
    handleHeightBase: row.handle_height_base,
    handleHeightMin: row.handle_height_min,
    handleHeightMax: row.handle_height_max,
    fixRuch: Boolean(row.fix_ruch),
    handleBaseFilter: row.handle_base_filter,
    isSetRow: Boolean(row.is_set_row),
  };
}

/** Строка furn_restrictions → ограничение в терминах движка. */
function restrRowToEngine(row) {
  return {
    elm: row.elm,
    dop: row.dop,
    side: row.side,
    lmin: row.lmin,
    lmax: row.lmax,
    amin: row.amin,
    amax: row.amax,
    forDirectProfileOnly: row.for_direct_profile_only,
  };
}

/** Строка furn_open_tunes → ограничение открывания в терминах движка. */
function tuneRowToEngine(row) {
  return {
    side: row.side,
    lmin: row.lmin,
    lmax: row.lmax,
    amin: row.amin,
    amax: row.amax,
    arcAvailable: Boolean(row.arc_available),
    shtulpAvailable: Boolean(row.shtulp_available),
    shtulpFixHere: Boolean(row.shtulp_fix_here),
    rotationAxis: Boolean(row.rotation_axis),
    partialOpening: Boolean(row.partial_opening),
    outline: row.outline,
  };
}

/**
 * Функция поиска детали по ссылке.
 *
 * Ссылки в составе ведут на `legacy_ref` из mat_items: каталог фурнитуры
 * импортирован туда из эталона, и артикул с ценой живут в номенклатуре.
 * Если детали нет — вернём null, движок тогда оставит строку с одной ссылкой,
 * и это будет видно в отчёте о покрытии.
 *
 * @param {object} db
 * @returns {(ref:string)=>({name:string, article:string, unit:string, priceCents:number}|null)}
 */
export function makeItemLookup(db) {
  // Кэш на время жизни функции: один расчёт обращается к одной и той же
  // детали несколько раз (шурупы приходят из нескольких мест набора).
  const cache = new Map();
  const stmt = db.prepare(
    'SELECT code, name, unit, price_cents FROM mat_items WHERE legacy_ref = ? LIMIT 1',
  );
  return (ref) => {
    if (!ref) return null;
    if (cache.has(ref)) return cache.get(ref);
    const row = stmt.get(String(ref));
    const value = row
      ? {
        name: row.name,
        article: row.code || '',
        unit: row.unit || 'pcs',
        priceCents: row.price_cents ?? 0,
      }
      : null;
    cache.set(ref, value);
    return value;
  };
}

/**
 * Список наборов для выбора в интерфейсе: только корневые комплекты.
 *
 * Корневой — тот, на который не ссылается состав других наборов. Детали
 * (`N_GU Ножницы`, `1_FR_угловая передача`) в списке выбора не нужны: их
 * место определяется набором, а не пользователем.
 *
 * @param {object} db
 * @returns {object[]}
 */
export function listFurnRoots(db) {
  return db.prepare(`
    SELECT s.ref, s.code, s.name, s.system_name, s.open_type,
           s.flap_weight_max, s.side_count,
           (SELECT COUNT(*) FROM furn_spec f WHERE f.set_ref = s.ref) AS rows_count
      FROM furn_sets s
     WHERE s.is_set = 1
       AND s.ref NOT IN (
         SELECT DISTINCT nom_ref FROM furn_spec WHERE nom_ref IS NOT NULL
       )
     ORDER BY s.system_name, s.name
  `).all();
}

/** Сводка каталога: сколько чего загружено. */
export function furnStats(db) {
  const one = (sql) => db.prepare(sql).get().c;
  return {
    sets: one('SELECT COUNT(*) c FROM furn_sets WHERE is_set = 1'),
    folders: one('SELECT COUNT(*) c FROM furn_sets WHERE is_folder = 1'),
    presets: one('SELECT COUNT(*) c FROM furn_sets WHERE is_set = 0 AND is_folder = 0'),
    linkedPresets: one('SELECT COUNT(*) c FROM furn_sets WHERE is_set = 0 AND is_folder = 0 AND furn_set_ref IS NOT NULL'),
    specRows: one('SELECT COUNT(*) c FROM furn_spec'),
    restrictions: one('SELECT COUNT(*) c FROM furn_restrictions'),
    openTunes: one('SELECT COUNT(*) c FROM furn_open_tunes'),
    roots: listFurnRoots(db).length,
  };
}


// ─── Правка каталога: создание, перенос, удаление ─────────────────────
//
// Каталог приходит из эталона, но локальные фурнитурные системы и наборы
// заводят и здесь: у производства бывает своя фурнитура. Поэтому недостающие
// узлы создаются, переносятся между папками и удаляются. Пресеты — единственное,
// на что ссылается конструктор (`constructions[].furn`), поэтому их удаление
// проверяется по сохранённым заказам: удалить используемый пресет значило бы
// сломать расчёт уже посчитанных изделий.

/** Новый ref узла каталога: UUID, как у записей эталона. */
function newFurnRef() {
  return randomUUID();
}

/** Папка каталога по ref или null. */
function furnFolderOf(db, ref) {
  if (!ref) return null;
  return db.prepare('SELECT ref, name, parent_ref, system_name, is_folder FROM furn_sets WHERE ref = ?').get(String(ref)) ?? null;
}

/**
 * Создать папку фурнитуры.
 *
 * Папка — раздел каталога (фурнитурная система или группа): состава у неё нет,
 * конструктор её не выбирает, она нужна для порядка в списке. Название
 * обязательно: по нему в списке строится заголовок группы.
 *
 * @returns {{ok:true, node:object} | {ok:false, error:string}}
 */
export function createFurnFolder(db, data = {}) {
  const name = String(data.name ?? '').replace(/\s+/g, ' ').trim();
  if (!name) return { ok: false, error: 'укажите название папки' };
  const parent = furnFolderOf(db, data.parent ?? null);
  if (data.parent && !parent) return { ok: false, error: 'папка-родитель не найдена' };
  const now = new Date().toISOString();
  const ref = data.ref ? String(data.ref) : newFurnRef();
  db.prepare(`INSERT INTO furn_sets
      (ref, code, name, parent_ref, system_name, is_folder, is_set, note, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?)`)
    .run(ref, data.code ? String(data.code).slice(0, 60) : null, name.slice(0, 200),
      parent?.ref ?? null, parent?.name ?? null,
      data.note ? String(data.note).slice(0, 500) : null, now);
  return { ok: true, node: furnFolderOf(db, ref) };
}

/**
 * Создать набор фурнитуры.
 *
 * Набор — то, из чего разворачивается состав. Пресет ссылается на набор, а
 * строки состава добавляются уже в карточке набора.
 *
 * @returns {{ok:true, node:object} | {ok:false, error:string}}
 */
export function createFurnSet(db, data = {}) {
  const name = String(data.name ?? '').replace(/\s+/g, ' ').trim();
  if (!name) return { ok: false, error: 'укажите название набора' };
  const folder = furnFolderOf(db, data.folder ?? null);
  if (data.folder && !folder) return { ok: false, error: 'папка не найдена' };
  const now = new Date().toISOString();
  const ref = data.ref ? String(data.ref) : newFurnRef();
  db.prepare(`INSERT INTO furn_sets
      (ref, code, name, parent_ref, system_name, is_folder, is_set,
       open_type, flap_weight_max, note, updated_at)
      VALUES (?, ?, ?, ?, ?, 0, 1, ?, ?, ?, ?)`)
    .run(ref,
      data.code ? String(data.code).slice(0, 60) : null,
      name.slice(0, 200),
      folder?.ref ?? null,
      folder?.name ?? null,
      data.openType ? String(data.openType).slice(0, 60) : null,
      Number(data.flapWeightMax) || 0,
      data.note ? String(data.note).slice(0, 500) : null,
      now);
  return { ok: true, node: db.prepare('SELECT * FROM furn_sets WHERE ref = ?').get(ref) };
}

/**
 * Создать пресет фурнитуры.
 *
 * Пресет — то, что конструктор ставит на створку: тип открывания, предел веса
 * и ссылка на набор. Своего состава не имеет.
 *
 * @returns {{ok:true, node:object} | {ok:false, error:string}}
 */
export function createFurnPreset(db, data = {}) {
  const name = String(data.name ?? '').replace(/\s+/g, ' ').trim();
  if (!name) return { ok: false, error: 'укажите название пресета' };
  const folder = furnFolderOf(db, data.folder ?? null);
  if (data.folder && !folder) return { ok: false, error: 'папка не найдена' };
  let setRef = null;
  if (data.furnSetRef) {
    const set = db.prepare('SELECT ref, is_set, is_folder FROM furn_sets WHERE ref = ?').get(String(data.furnSetRef));
    if (!set || !set.is_set || set.is_folder) return { ok: false, error: 'набор для пресета не найден' };
    setRef = set.ref;
  }
  const now = new Date().toISOString();
  const ref = data.ref ? String(data.ref) : newFurnRef();
  db.prepare(`INSERT INTO furn_sets
      (ref, code, name, parent_ref, system_name, is_folder, is_set,
       open_type, flap_weight_max, furn_set_ref, note, updated_at)
      VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)`)
    .run(ref,
      data.code ? String(data.code).slice(0, 60) : null,
      name.slice(0, 200),
      folder?.ref ?? null,
      folder?.name ?? null,
      data.openType ? String(data.openType).slice(0, 60) : null,
      Number(data.flapWeightMax) || 0,
      setRef,
      data.note ? String(data.note).slice(0, 500) : null,
      now);
  return { ok: true, node: db.prepare('SELECT * FROM furn_sets WHERE ref = ?').get(ref) };
}

/**
 * Перенести узел каталога в папку (или вынуть из папки).
 *
 * Переносить можно наборы и пресеты. Папки не переносим: вложенность папок
 * задаётся при создании, а перенос папки внутрь её же потомка сломал бы дерево.
 * Узел запоминает и `parent_ref`, и имя папки: список строится по
 * `system_name`, и без обновления он остался бы в прежней группе.
 *
 * @returns {{ok:true, node:object} | {ok:false, error:string}}
 */
export function moveFurnNode(db, ref, folderRef = null) {
  const node = db.prepare('SELECT ref, name, is_folder FROM furn_sets WHERE ref = ?').get(String(ref));
  if (!node) return { ok: false, error: 'узел каталога не найден' };
  if (node.is_folder) return { ok: false, error: 'папку переносить нельзя — задайте вложенность при создании' };
  const folder = folderRef ? furnFolderOf(db, folderRef) : null;
  if (folderRef && (!folder || !folder.is_folder)) return { ok: false, error: 'папка не найдена' };
  db.prepare('UPDATE furn_sets SET parent_ref = ?, system_name = ?, updated_at = ? WHERE ref = ?')
    .run(folder?.ref ?? null, folder?.name ?? null, new Date().toISOString(), node.ref);
  return { ok: true, node: db.prepare('SELECT * FROM furn_sets WHERE ref = ?').get(node.ref) };
}

/** Сколько сохранённых изделий ссылаются на пресет. */
function furnPresetUsage(db, ref) {
  try {
    return db.prepare(
      "SELECT COUNT(*) AS n FROM order_item WHERE payload LIKE ?",
    ).get(`%"furn":"${ref}"%`).n;
  } catch {
    return 0;
  }
}

/**
 * Удалить узел каталога.
 *
 * Папка: её содержимое не пропадает — дети переезжают на место папки (к её
 * родителю), затем папка удаляется.
 *
 * Набор: удалять можно, только если на него не ссылается ни один пресет —
 * иначе пресеты остались бы без состава и расчёт дал бы предупреждения.
 *
 * Пресет: удалять можно, только если он не используется в сохранённых
 * заказах. Состав набора при этом не трогаем — удаляется только точка выбора.
 *
 * @returns {{ok:true, removed:object, moved?:number} | {ok:false, error:string, code?:string}}
 */
export function deleteFurnNode(db, ref) {
  const node = db.prepare('SELECT * FROM furn_sets WHERE ref = ?').get(String(ref));
  if (!node) return { ok: false, error: 'узел каталога не найден' };

  if (node.is_folder) {
    // Дети переезжают к родителю папки: удаление раздела не должно уносить
    // наборы и пресеты, которые в нём лежали.
    const kids = db.prepare('SELECT ref FROM furn_sets WHERE parent_ref = ?').all(node.ref);
    const upd = db.prepare('UPDATE furn_sets SET parent_ref = ?, system_name = ?, updated_at = ? WHERE ref = ?');
    const now = new Date().toISOString();
    for (const kid of kids) upd.run(node.parent_ref ?? null, node.system_name ?? null, now, kid.ref);
    db.prepare('DELETE FROM furn_sets WHERE ref = ?').run(node.ref);
    return { ok: true, removed: { ref: node.ref, name: node.name, kind: 'folder' }, moved: kids.length };
  }

  if (node.is_set) {
    const used = db.prepare('SELECT COUNT(*) AS n FROM furn_sets WHERE furn_set_ref = ?').get(node.ref).n;
    if (used > 0) {
      return {
        ok: false, code: 'set_in_use',
        error: `набор используется пресетами (${used}) — сначала перепривяжите их на другой набор`,
      };
    }
    db.prepare('DELETE FROM furn_sets WHERE ref = ?').run(node.ref);
    return { ok: true, removed: { ref: node.ref, name: node.name, kind: 'set' } };
  }

  // Пресет
  const used = furnPresetUsage(db, node.ref);
  if (used > 0) {
    return {
      ok: false, code: 'preset_in_use',
      error: `пресет используется в сохранённых заказах (${used}) — удалить нельзя, иначе изделия перестанут считаться`,
    };
  }
  db.prepare('DELETE FROM furn_sets WHERE ref = ?').run(node.ref);
  return { ok: true, removed: { ref: node.ref, name: node.name, kind: 'preset' } };
}

/**
 * Развернуть ссылку контура в набор фурнитуры.
 *
 * Контур изделия ссылается не на набор, а на пресет — узел каталога с типом
 * открывания, пределом веса и ссылкой `furn_set`. Пресет своего состава не
 * имеет, поэтому цепочка такая:
 *
 *     constructions[].furn  →  пресет  →  furn_set  →  набор  →  состав
 *
 * Проверено на эталоне: контур «Ш1/05» ссылается на `VAR000003`
 * «GU UNI-JET SCF Пов/откдное», у него `furn_set` → `VAR-00021` «FN_GU DK»,
 * и в спецификацию изделия попадают детали именно FN_GU DK.
 *
 * @param {object} db
 * @param {string} presetRef — ref из constructions[].furn
 * @returns {{preset:object|null, set:object|null, openTunes:object[]}}
 */
export function resolveFurnPreset(db, presetRef) {
  if (!presetRef) return { preset: null, set: null, openTunes: [] };

  const cat = loadFurnCatalog(db);
  const preset = cat.sets.find((s) => s.ref === presetRef) ?? null;
  if (!preset) return { preset: null, set: null, openTunes: [] };

  // Пресет без ссылки на набор: состав брать негде
  const set = preset.furnSetRef
    ? (cat.sets.find((s) => s.ref === preset.furnSetRef) ?? null)
    : null;

  return {
    preset,
    set,
    // Ограничения открывания заданы у пресета, а не у набора
    openTunes: preset.openTunes ?? [],
    nested: cat.nested,
    lookup: cat.lookup,
  };
}

// ─── Выбор фурнитуры в конструкторе ────────────────────────────────────

/**
 * Список фурнитуры для выпадающего списка в свойствах створки.
 *
 * В список идут ПРЕСЕТЫ, а не наборы: именно пресет кладётся в
 * `constructions[].furn`, потому что он несёт тип открывания и ограничения.
 * Набор — это состав, его пользователь не выбирает.
 *
 * У пресета показываем, во что он развернётся: название набора и число
 * деталей. Без этого список из «G-U SCF» и «Без фурнитуры» ничего не говорит
 * о том, что попадёт в спецификацию.
 *
 * @param {object} db
 * @returns {object[]}
 */
export function listFurnPresets(db, systemId = null) {
  // Система не задана — отдаём весь каталог: так вёл себя прежний код, и на
  // этом держатся вызовы без контекста (печать, отчёты).
  if (!systemId || !hasSystemFurniture(db)) {
    return db.prepare(`
      SELECT p.ref, p.code, p.name, p.system_name, p.open_type,
             p.flap_weight_max, p.furn_set_ref,
             s.name  AS set_name,
             s.code  AS set_code,
             (SELECT COUNT(*) FROM furn_spec f WHERE f.set_ref = s.ref) AS rows_count
        FROM furn_sets p
        LEFT JOIN furn_sets s ON s.ref = p.furn_set_ref
       WHERE p.is_set = 0 AND p.is_folder = 0
       ORDER BY p.system_name, p.name
    `).all();
  }
  return db.prepare(`
    SELECT p.ref, p.code, p.name, p.system_name, p.open_type,
           p.flap_weight_max, p.furn_set_ref,
           s.name  AS set_name,
           s.code  AS set_code,
           (SELECT COUNT(*) FROM furn_spec f WHERE f.set_ref = s.ref) AS rows_count
      FROM furn_sets p
      LEFT JOIN furn_sets s ON s.ref = p.furn_set_ref
     WHERE p.is_set = 0 AND p.is_folder = 0
       AND EXISTS (SELECT 1 FROM system_furniture sf WHERE sf.set_ref = p.ref AND sf.system_id = ?)
     ORDER BY p.system_name, p.name
  `).all(systemId);
}

/**
 * Все наборы и пресеты для редактора состава.
 *
 * Отдаём и наборы, и пресеты: состав правится у набора, а пресет лишь
 * ссылается на него. В дереве редактора удобно видеть обе сущности, иначе
 * непонятно, какой из 97 узлов каталога вообще используется.
 *
 * @param {object} db
 * @returns {object[]}
 */
export function listFurnNodes(db, systemId = null) {
  if (systemId && !hasSystemFurniture(db)) systemId = null;
  const rows = systemId
    ? db.prepare(`
        SELECT s.ref, s.code, s.name, s.system_name, s.parent_ref, s.note,
               s.is_folder, s.is_set,
               s.open_type, s.flap_weight_max, s.furn_set_ref,
               (SELECT COUNT(*) FROM furn_spec f WHERE f.set_ref = s.ref) AS rows_count,
               (SELECT COUNT(*) FROM furn_sets p WHERE p.furn_set_ref = s.ref) AS used_by_presets
          FROM furn_sets s
         WHERE EXISTS (SELECT 1 FROM system_furniture sf WHERE sf.set_ref = s.ref AND sf.system_id = ?)
         ORDER BY s.is_folder DESC, s.is_set ASC, s.system_name, s.name
      `).all(systemId)
    : db.prepare(`
        SELECT s.ref, s.code, s.name, s.system_name, s.parent_ref, s.note,
               s.is_folder, s.is_set,
               s.open_type, s.flap_weight_max, s.furn_set_ref,
               (SELECT COUNT(*) FROM furn_spec f WHERE f.set_ref = s.ref) AS rows_count,
               (SELECT COUNT(*) FROM furn_sets p WHERE p.furn_set_ref = s.ref) AS used_by_presets
          FROM furn_sets s
         ORDER BY s.is_folder DESC, s.is_set ASC, s.system_name, s.name
      `).all();

  // Системы каждого узла: в карточке это список галочек. Одним запросом на
  // весь каталог, иначе на 97 узлов ушло бы 97 запросов.
  if (rows.length) {
    const refs = rows.map((r) => r.ref);
    const placeholders = refs.map(() => '?').join(',');
    try {
      const sysRows = db.prepare(`
        SELECT sf.set_ref, s.id AS system_id, s.name AS system_name
          FROM system_furniture sf
          JOIN systems s ON s.id = sf.system_id
         WHERE sf.set_ref IN (${placeholders})
         ORDER BY s.sorting, s.name
      `).all(...refs);
      const byRef = new Map();
      for (const r of sysRows) {
        if (!byRef.has(r.set_ref)) byRef.set(r.set_ref, []);
        byRef.get(r.set_ref).push({ id: r.system_id, name: r.system_name });
      }
      for (const r of rows) r.systems = byRef.get(r.ref) || [];
    } catch {
      for (const r of rows) r.systems = [];
    }
  }
  return rows;
}

/**
 * Деталь состава с расшифровкой: что это за материал.
 *
 * В составе лежит `nom_ref` — ссылка на `legacy_ref` номенклатуры. Показывать
 * пользователю UUID бессмысленно, поэтому подтягиваем артикул, название,
 * единицу и цену.
 *
 * @param {object} db
 * @param {string} ref
 * @returns {{code:string, name:string, unit:string, priceCents:number}|null}
 */
export function furnItemInfo(db, ref) {
  if (!ref) return null;
  const row = db.prepare(`
    SELECT code, name, unit, price_cents FROM mat_items WHERE legacy_ref = ? LIMIT 1
  `).get(String(ref));
  return row
    ? { code: row.code || '', name: row.name, unit: row.unit || 'pcs', priceCents: row.price_cents ?? 0 }
    : null;
}

/**
 * Набор с составом для редактора.
 *
 * @param {object} db
 * @param {string} setRef
 * @returns {object|null}
 */
export function getFurnSetDetail(db, setRef) {
  const set = db.prepare('SELECT * FROM furn_sets WHERE ref = ?').get(setRef);
  if (!set) return null;

  const rows = db.prepare(`
    SELECT * FROM furn_spec WHERE set_ref = ? ORDER BY elm, dop, id
  `).all(setRef);
  const restrictions = db.prepare(`
    SELECT * FROM furn_restrictions WHERE set_ref = ? ORDER BY elm, dop, side
  `).all(setRef);
  const tunes = db.prepare(`
    SELECT * FROM furn_open_tunes WHERE set_ref = ? ORDER BY side
  `).all(setRef);

  // Расшифровка деталей: один запрос на весь состав.
  // Кроме названия и артикула отдаём id материала: по нему интерфейс
  // открывает карточку материала в базе — так же, как по ref набора
  // открывается вложенный набор.
  const refs = [...new Set(rows.map((r) => r.nom_ref).filter(Boolean))];
  const byRef = new Map();
  if (refs.length) {
    const ph = refs.map(() => '?').join(',');
    for (const it of db.prepare(`
      SELECT id, legacy_ref, code, name, unit, price_cents
        FROM mat_items WHERE legacy_ref IN (${ph})
    `).all(...refs)) {
      byRef.set(it.legacy_ref, {
        id: it.id,
        legacyRef: it.legacy_ref,
        code: it.code || '', name: it.name, unit: it.unit || 'pcs', priceCents: it.price_cents ?? 0,
      });
    }
  }

  // Вложенные наборы: строка состава может ссылаться не на деталь, а на
  // целый комплект. Признак — флаг is_set_row из каталога, а НЕ «не нашлось
  // среди материалов»: комплект заведён и как материал тоже (он продаётся
  // отдельной позицией), поэтому такой ref есть в обеих таблицах и по
  // отсутствию в mat_items вложенность не определить.
  //
  // Число строк отдаём для подписи: по нему видно, насколько вложенный набор
  // объёмный, и ссылка на него выглядит информативно.
  const nestedRefs = [...new Set(
    rows.filter((r) => r.is_set_row).map((r) => r.nom_ref).filter(Boolean),
  )];
  const nestedNames = new Map();
  if (nestedRefs.length) {
    const ph = nestedRefs.map(() => '?').join(',');
    for (const s of db.prepare(`
      SELECT s.ref, s.code, s.name, s.is_set,
             (SELECT COUNT(*) FROM furn_spec f WHERE f.set_ref = s.ref) AS rows_count
        FROM furn_sets s WHERE s.ref IN (${ph})
    `).all(...nestedRefs)) {
      nestedNames.set(s.ref, {
        ref: s.ref, code: s.code || '', name: s.name,
        isSet: Boolean(s.is_set), rowsCount: s.rows_count ?? 0,
      });
    }
  }

  // Ограничения раскладываем по строкам: в редакторе рядом с деталью видно,
  // при какой длине стороны она ставится. Ключ — место (elm) плюс добавка
  // (dop): именно этой парой строка связана со своим ограничением.
  const restrBySlot = new Map();
  for (const r of restrictions) {
    const key = `${r.elm}:${r.dop}`;
    if (!restrBySlot.has(key)) restrBySlot.set(key, []);
    restrBySlot.get(key).push({
      id: r.id,
      side: r.side,
      lmin: r.lmin,
      lmax: r.lmax,
      amin: r.amin,
      amax: r.amax,
      for_direct_profile_only: Boolean(r.for_direct_profile_only),
    });
  }

  const detailRows = rows.map((r) => {
    // Вложенный набор важнее материала: если строка помечена как комплект и
    // такой набор есть в каталоге, показываем его, а не позицию-материал.
    const isNested = Boolean(r.is_set_row) && nestedNames.has(r.nom_ref);
    const nested = isNested ? nestedNames.get(r.nom_ref) : null;
    const item = isNested ? null : (byRef.get(r.nom_ref) ?? null);
    return {
      ...r,
      overmeasure: Boolean(r.overmeasure),
      fix_ruch: Boolean(r.fix_ruch),
      is_set_row: Boolean(r.is_set_row),
      item,
      nested,
      restrictions: restrBySlot.get(`${r.elm}:${r.dop}`) ?? [],
    };
  });

  // Пресеты, которые ссылаются на этот набор: по ним видно, где набор
  // применяется. Без этого правка состава выглядит как правка «в никуда».
  const presets = db.prepare(`
    SELECT ref, code, name, open_type FROM furn_sets
     WHERE is_set = 0 AND is_folder = 0 AND furn_set_ref = ?
     ORDER BY name
  `).all(setRef);

  // Наборы, В СОСТАВ которых входит этот набор.
  //
  // Набор может попасть в расчёт не только через пресет: он бывает
  // вложенным — тогда его разворачивает родительский набор, на который
  // ссылается пресет. Без этого списка вложенный набор выглядел бы
  // «ничейным»: предупреждение «на этот набор не ссылается ни один пресет»
  // показывалось бы на наборе, который на самом деле используется.
  const usedInSets = db.prepare(`
    SELECT DISTINCT s.ref, s.code, s.name,
           (SELECT COUNT(*) FROM furn_spec f2 WHERE f2.set_ref = s.ref) AS rows_count
      FROM furn_spec f
      JOIN furn_sets s ON s.ref = f.set_ref
     WHERE f.nom_ref = ? AND f.is_set_row = 1
     ORDER BY s.name
  `).all(setRef);

  return {
    set: {
      ...set,
      is_folder: Boolean(set.is_folder),
      is_set: Boolean(set.is_set),
      is_sliding: Boolean(set.is_sliding),
      left_right: Boolean(set.left_right),
      direction: Boolean(set.direction),
      captured: Boolean(set.captured),
    },
    rows: detailRows,
    restrictions,
    tunes,
    // Допуски по осям: интерфейсу нужны «ширина» и «высота», а в базе они
    // разложены по четырём сторонам. Считаем здесь, чтобы клиент не повторял
    // ту же арифметику.
    limits: furnLimitRanges(tunes),
    presets,
    usedInSets,
  };
}

/** Создать строку состава. */
export function createFurnRow(db, setRef, data = {}) {
  const set = db.prepare('SELECT ref FROM furn_sets WHERE ref = ?').get(setRef);
  if (!set) return { ok: false, error: 'набор не найден' };

  const nomRef = String(data.nom_ref ?? '').trim();
  if (!nomRef) return { ok: false, error: 'Выберите материал детали' };

  // ─── Место (elm) ───
  // Не задано — создаём НОВОЕ место: следующий свободный номер. Задано —
  // добавляем деталь в это место (существующее или новое с таким номером).
  let elm;
  if (data.elm === undefined || data.elm === null || data.elm === '') {
    const max = db.prepare(
      'SELECT COALESCE(MAX(elm), 0) AS m FROM furn_spec WHERE set_ref = ?',
    ).get(setRef).m;
    elm = Number(max) + 1;
  } else {
    elm = Number(data.elm);
    if (!Number.isInteger(elm) || elm <= 0) {
      return { ok: false, error: 'Номер места — целое больше нуля', code: 'bad_request' };
    }
  }

  // ─── Добавка (dop) ───
  // Место — это узел установки: основная деталь (dop = 0) и её спутники
  // (dop > 0): шурупы, ответные планки, соединители. Если добавка не задана,
  // берём следующий свободный номер в месте — иначе «добавить деталь в место»
  // создавало бы дубль (set_ref, elm, dop) и расчёт задваивал бы деталь.
  let dop;
  if (data.dop === undefined || data.dop === null || data.dop === '') {
    const used = new Set(
      db.prepare('SELECT dop FROM furn_spec WHERE set_ref = ? AND elm = ?')
        .all(setRef, elm).map((r) => Number(r.dop)),
    );
    dop = 0;
    while (used.has(dop)) dop++;
  } else {
    dop = Number(data.dop) || 0;
    const clash = db.prepare(
      'SELECT id FROM furn_spec WHERE set_ref = ? AND elm = ? AND dop = ?',
    ).get(setRef, elm, dop);
    if (clash) return { ok: false, error: `в месте ${elm} уже есть деталь с добавкой ${dop}` };
  }

  const info = db.prepare('INSERT INTO furn_spec (set_ref, elm, dop, nom_ref, quantity, coefficient, flap_weight_min, flap_weight_max, side, overmeasure, handle_height_base, handle_height_min, handle_height_max, fix_ruch, handle_base_filter, is_set_row) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(
      setRef,
      elm,
      dop,
      nomRef,
      Number(data.quantity) || 0,
      Number(data.coefficient) || 0,
      Number(data.flap_weight_min) || 0,
      Number(data.flap_weight_max) || 0,
      Number(data.side) || 0,
      data.overmeasure ? 1 : 0,
      Number(data.handle_height_base) || 0,
      Number(data.handle_height_min) || 0,
      Number(data.handle_height_max) || 0,
      data.fix_ruch ? 1 : 0,
      Number(data.handle_base_filter) || 0,
      data.is_set_row ? 1 : 0,
    );
  db.prepare("UPDATE furn_sets SET updated_at = datetime('now') WHERE ref = ?").run(setRef);
  return { ok: true, id: Number(info.lastInsertRowid), elm, dop };
}

/** Изменить строку состава. */
export function updateFurnRow(db, id, data = {}) {
  const row = db.prepare('SELECT * FROM furn_spec WHERE id = ?').get(id);
  if (!row) return { ok: false, error: 'строка состава не найдена', code: 'not_found' };

  const num = (key, fallback) => (data[key] === undefined ? fallback : Number(data[key]) || 0);
  const flag = (key, fallback) => (data[key] === undefined ? fallback : (data[key] ? 1 : 0));

  // Перенос строки в другое место или под другой добавкой: пара
  // (set_ref, elm, dop) должна остаться уникальной, иначе расчёт увидит две
  // строки на одном слоте и задвоит деталь.
  const nextElm = data.elm === undefined ? row.elm : (Number(data.elm) || row.elm);
  const nextDop = num('dop', row.dop);
  if (nextElm !== row.elm || nextDop !== row.dop) {
    if (!Number.isInteger(nextElm) || nextElm <= 0) {
      return { ok: false, error: 'Номер места — целое больше нуля', code: 'bad_request' };
    }
    const clash = db.prepare(`
      SELECT id FROM furn_spec
       WHERE set_ref = ? AND elm = ? AND dop = ? AND id <> ?
    `).get(row.set_ref, nextElm, nextDop, id);
    if (clash) {
      return { ok: false, error: `в месте ${nextElm} уже есть деталь с добавкой ${nextDop}`, code: 'bad_request' };
    }
  }

  db.prepare(`UPDATE furn_spec SET
      elm = ?, dop = ?, nom_ref = ?, quantity = ?, coefficient = ?,
      flap_weight_min = ?, flap_weight_max = ?, side = ?, overmeasure = ?,
      handle_height_base = ?, handle_height_min = ?, handle_height_max = ?,
      fix_ruch = ?, handle_base_filter = ?, is_set_row = ?
    WHERE id = ?`).run(
    nextElm,
    nextDop,
    data.nom_ref === undefined ? row.nom_ref : String(data.nom_ref).trim(),
    num('quantity', row.quantity),
    num('coefficient', row.coefficient),
    num('flap_weight_min', row.flap_weight_min),
    num('flap_weight_max', row.flap_weight_max),
    num('side', row.side),
    flag('overmeasure', row.overmeasure),
    num('handle_height_base', row.handle_height_base),
    num('handle_height_min', row.handle_height_min),
    num('handle_height_max', row.handle_height_max),
    flag('fix_ruch', row.fix_ruch),
    num('handle_base_filter', row.handle_base_filter),
    flag('is_set_row', row.is_set_row),
    id,
  );
  db.prepare("UPDATE furn_sets SET updated_at = datetime('now') WHERE ref = ?").run(row.set_ref);
  return { ok: true };
}

/** Удалить строку состава. */
export function deleteFurnRow(db, id) {
  const row = db.prepare('SELECT set_ref FROM furn_spec WHERE id = ?').get(id);
  if (!row) return { ok: false, error: 'строка состава не найдена' };
  db.prepare('DELETE FROM furn_spec WHERE id = ?').run(id);
  db.prepare("UPDATE furn_sets SET updated_at = datetime('now') WHERE ref = ?").run(row.set_ref);
  return { ok: true };
}

/**
 * Удалить ЦЕЛОЕ место из состава: основную деталь и все её спутники.
 *
 * Место — это узел установки (основная деталь + шурупы, ответные планки,
 * соединители). Убирать его построчно неудобно: спутников бывает до четырёх,
 * и легко забыть один. Условия по размеру удаляются вместе со строками —
 * иначе в furn_restrictions остались бы записи без строк.
 *
 * @param {object} db
 * @param {string} setRef
 * @param {number} elm
 */
export function deleteFurnPlace(db, setRef, elm) {
  const place = Number(elm);
  if (!Number.isInteger(place) || place <= 0) {
    return { ok: false, error: 'Номер места — целое больше нуля' };
  }
  const rows = db.prepare(
    'SELECT COUNT(*) AS c FROM furn_spec WHERE set_ref = ? AND elm = ?',
  ).get(setRef, place);
  if (!rows.c) return { ok: false, error: `в месте ${place} нет деталей` };

  db.prepare('DELETE FROM furn_restrictions WHERE set_ref = ? AND elm = ?').run(setRef, place);
  db.prepare('DELETE FROM furn_spec WHERE set_ref = ? AND elm = ?').run(setRef, place);
  db.prepare("UPDATE furn_sets SET updated_at = datetime('now') WHERE ref = ?").run(setRef);
  return { ok: true, deleted: rows.c };
}

/**
 * Привязать пресет к набору.
 *
 * Это единственная правка, которая нужна в каталоге, кроме состава: если у
 * пресета не указан `furn_set`, расчёт не знает, какой состав брать, и
 * сообщает `furn_set_missing`.
 */
export function setPresetSet(db, presetRef, setRef) {
  const preset = db.prepare('SELECT ref, is_set, is_folder FROM furn_sets WHERE ref = ?').get(presetRef);
  if (!preset) return { ok: false, error: 'пресет не найден' };
  if (preset.is_set) return { ok: false, error: 'это набор, а не пресет: состав правится у набора' };

  const next = setRef ? String(setRef) : null;
  if (next) {
    const target = db.prepare('SELECT ref, is_set FROM furn_sets WHERE ref = ?').get(next);
    if (!target) return { ok: false, error: 'набор не найден' };
    if (!target.is_set) return { ok: false, error: 'пресет может ссылаться только на набор' };
  }
  db.prepare("UPDATE furn_sets SET furn_set_ref = ?, updated_at = datetime('now') WHERE ref = ?")
    .run(next, presetRef);
  return { ok: true };
}

/**
 * Задать допустимые размеры и вес створки для ПРЕСЕТА.
 *
 * Пресет — единственное место, где эти допуски имеют смысл: конструктор
 * ставит на створку именно пресет, и он же нормирует нагрузку. Раньше
 * значения можно было только читать из каталога, а править — лишь в базе.
 *
 * Размеры задаются по осям, а не по четырём сторонам: пользователю понятны
 * «ширина» и «высота». Ширину пишем в стороны 1 и 3 (нижняя и верхняя),
 * высоту — в 2 и 4 (правая и левая), потому что именно так эти стороны
 * меряются при расчёте.
 *
 * @param {object} db
 * @param {string} presetRef
 * @param {object} data
 * @param {number} [data.flap_weight_max] — предел веса, кг (0 — не задан)
 * @param {{min?:number, max?:number}} [data.width] — допуск по ширине, мм
 * @param {{min?:number, max?:number}} [data.height] — допуск по высоте, мм
 * @returns {{ok:boolean, error?:string}}
 */
export function setPresetLimits(db, presetRef, data = {}) {
  const preset = db.prepare('SELECT ref, is_set, is_folder FROM furn_sets WHERE ref = ?').get(presetRef);
  if (!preset) return { ok: false, error: 'пресет не найден' };
  if (preset.is_set) return { ok: false, error: 'это набор, а не пресет: допуски задаются у пресета' };

  // ─── Вес ───
  // undefined — не трогаем; 0 или пусто — снимаем предел (NULL).
  const weightRaw = data.flap_weight_max;
  const weightGiven = weightRaw !== undefined;
  let weight = null;
  if (weightGiven && weightRaw !== null && weightRaw !== '') {
    weight = Number(weightRaw);
    if (!Number.isFinite(weight) || weight < 0) {
      return { ok: false, error: 'предел веса — неотрицательное число' };
    }
    if (weight === 0) weight = null;
  }

  // ─── Размеры ───
  // Каждая ось: { min, max }. Проверяем, что min ≤ max и значения не
  // отрицательные, иначе в каталог уйдёт заведомо противоречивый допуск.
  const normAxis = (axis, label) => {
    if (axis === undefined) return null;
    const min = Math.max(0, Number(axis?.min) || 0);
    const maxRaw = axis?.max;
    const max = maxRaw === null || maxRaw === '' || maxRaw === undefined
      ? 0 : Math.max(0, Number(maxRaw) || 0);
    if (min > 0 && max > 0 && min > max) {
      return { error: `${label}: минимум ${min} больше максимума ${max}` };
    }
    return { min, max };
  };
  const widthAxis = normAxis(data.width, 'ширина');
  if (widthAxis?.error) return { ok: false, error: widthAxis.error };
  const heightAxis = normAxis(data.height, 'высота');
  if (heightAxis?.error) return { ok: false, error: heightAxis.error };

  // Транзакцию открываем только если её ещё нет: функцию зовут и из тестов,
  // где withDb уже держит транзакцию для отката, и из HTTP-обработчика.
  // Вложенный BEGIN в SQLite — ошибка, поэтому проверяем попыткой.
  let ownTx = false;
  try {
    db.exec('BEGIN');
    ownTx = true;
  } catch {
    ownTx = false;
  }

  try {
    if (weightGiven) {
      db.prepare("UPDATE furn_sets SET flap_weight_max = ?, updated_at = datetime('now') WHERE ref = ?")
        .run(weight, presetRef);
    }

    // Ось → стороны, которые ею меряются
    const axisSides = { width: [1, 3], height: [2, 4] };
    for (const [axis, sides] of Object.entries(axisSides)) {
      const range = axis === 'width' ? widthAxis : heightAxis;
      if (!range) continue;
      for (const side of sides) {
        const existing = db.prepare(
          'SELECT id FROM furn_open_tunes WHERE set_ref = ? AND side = ?',
        ).get(presetRef, side);
        if (existing) {
          db.prepare('UPDATE furn_open_tunes SET lmin = ?, lmax = ? WHERE id = ?')
            .run(range.min, range.max, existing.id);
        } else {
          // Строки не было — создаём. Остальные поля (углы, доступность
          // открывания) остаются по умолчанию: их правят в каталоге.
          db.prepare(`INSERT INTO furn_open_tunes
              (set_ref, side, lmin, lmax, amin, amax, arc_available,
               shtulp_available, shtulp_fix_here, rotation_axis, partial_opening)
            VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0)`)
            .run(presetRef, side, range.min, range.max);
        }
      }
    }
    // Фиксируем только свою транзакцию: чужую (из теста или обработчика)
    // закрывать нельзя — иначе вызывающий код потеряет свой откат.
    if (ownTx) db.exec('COMMIT');
  } catch (e) {
    if (ownTx) db.exec('ROLLBACK');
    return { ok: false, error: e.message };
  }
  return { ok: true };
}

/**
 * Материалы, из которых можно собрать фурнитуру.
 *
 * Строка состава ссылается на `legacy_ref` номенклатуры. Предлагаем детали из
 * группы «Фурнитура» плюс крепёж: шурупы и подкладки тоже входят в состав, но
 * лежат в другой группе.
 *
 * @param {object} db
 * @param {string} [query]
 * @returns {object[]}
 */
export function listFurnParts(db, query = '') {
  const rows = db.prepare(`
    SELECT i.legacy_ref AS ref, i.code, i.name, i.unit, i.price_cents, g.name AS group_name
      FROM mat_items i
      LEFT JOIN mat_groups g ON g.id = i.group_id
     WHERE i.legacy_ref IS NOT NULL
       AND i.group_id IN ('mg-hardware', 'mg-fasteners')
     ORDER BY i.name
  `).all();
  const q = String(query ?? '').trim().toLowerCase();
  const filtered = q
    ? rows.filter((r) => String(r.name).toLowerCase().includes(q)
      || String(r.code ?? '').toLowerCase().includes(q))
    : rows;
  return filtered;
}

// ─── Ограничения по размеру ────────────────────────────────────────────
//
// Это и есть механизм «деталь ставится при такой-то длине стороны».
// У строки состава может быть несколько ограничений: по одному на сторону.
// Из вариантов одного слота (`elm`) применяется тот, чей диапазон накрывает
// длину стороны створки. Без ограничения строка ставится всегда.

/** Стороны, по которым меряется длина. */
export const FURN_SIDE_LABELS = {
  1: 'нижняя (ширина)',
  2: 'правая (высота)',
  3: 'верхняя (ширина)',
  4: 'левая (высота)',
};

/**
 * Добавить ограничение по размеру к строке состава.
 *
 * @param {object} db
 * @param {number} rowId — id строки furn_spec
 * @param {{side:number, lmin?:number, lmax?:number, amin?:number, amax?:number, for_direct_profile_only?:boolean}} data
 * @returns {{ok:boolean, id?:number, error?:string}}
 */
export function createFurnRestriction(db, rowId, data = {}) {
  const row = db.prepare('SELECT set_ref, elm, dop FROM furn_spec WHERE id = ?').get(rowId);
  if (!row) return { ok: false, error: 'строка состава не найдена' };

  const side = Number(data.side);
  if (!Number.isInteger(side) || side < 1 || side > 4) {
    return { ok: false, error: 'Сторона должна быть от 1 до 4 (1 низ, 2 право, 3 верх, 4 лево)' };
  }
  const lmin = Number(data.lmin) || 0;
  const lmax = Number(data.lmax) || 0;
  if (lmin < 0 || lmax < 0) return { ok: false, error: 'Длины не могут быть отрицательными' };
  if (lmax > 0 && lmin > lmax) {
    return { ok: false, error: `Нижняя граница ${lmin} больше верхней ${lmax}` };
  }

  // Одно ограничение на сторону: повторное добавление заменяет прежнее,
  // иначе строка применится дважды.
  db.prepare('DELETE FROM furn_restrictions WHERE set_ref = ? AND elm = ? AND dop = ? AND side = ?')
    .run(row.set_ref, row.elm, row.dop, side);

  const info = db.prepare(`
    INSERT INTO furn_restrictions (set_ref, elm, dop, side, lmin, lmax, amin, amax, for_direct_profile_only)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    row.set_ref, row.elm, row.dop, side,
    lmin, lmax,
    Number(data.amin) || 0, Number(data.amax) || 0,
    data.for_direct_profile_only ? 1 : 0,
  );
  db.prepare("UPDATE furn_sets SET updated_at = datetime('now') WHERE ref = ?").run(row.set_ref);
  return { ok: true, id: Number(info.lastInsertRowid) };
}

/** Изменить ограничение по размеру. */
export function updateFurnRestriction(db, id, data = {}) {
  const cur = db.prepare('SELECT * FROM furn_restrictions WHERE id = ?').get(id);
  if (!cur) return { ok: false, error: 'ограничение не найдено' };

  const num = (key, fallback) => (data[key] === undefined ? fallback : Number(data[key]) || 0);
  const lmin = num('lmin', cur.lmin);
  const lmax = num('lmax', cur.lmax);
  if (lmin < 0 || lmax < 0) return { ok: false, error: 'Длины не могут быть отрицательными' };
  if (lmax > 0 && lmin > lmax) {
    return { ok: false, error: `Нижняя граница ${lmin} больше верхней ${lmax}` };
  }

  const side = data.side === undefined ? cur.side : Number(data.side);
  if (!Number.isInteger(side) || side < 1 || side > 4) {
    return { ok: false, error: 'Сторона должна быть от 1 до 4' };
  }

  db.prepare(`
    UPDATE furn_restrictions
       SET side = ?, lmin = ?, lmax = ?, amin = ?, amax = ?, for_direct_profile_only = ?
     WHERE id = ?
  `).run(
    side, lmin, lmax,
    num('amin', cur.amin), num('amax', cur.amax),
    data.for_direct_profile_only === undefined
      ? cur.for_direct_profile_only
      : (data.for_direct_profile_only ? 1 : 0),
    id,
  );
  db.prepare("UPDATE furn_sets SET updated_at = datetime('now') WHERE ref = ?").run(cur.set_ref);
  return { ok: true };
}

/** Удалить ограничение: строка станет безусловной. */
export function deleteFurnRestriction(db, id) {
  const cur = db.prepare('SELECT set_ref FROM furn_restrictions WHERE id = ?').get(id);
  if (!cur) return { ok: false, error: 'ограничение не найдено' };
  db.prepare('DELETE FROM furn_restrictions WHERE id = ?').run(id);
  db.prepare("UPDATE furn_sets SET updated_at = datetime('now') WHERE ref = ?").run(cur.set_ref);
  return { ok: true };
}

/**
 * Предпросмотр состава: что попадёт в спецификацию при заданном проёме.
 *
 * Нужен для двух вещей: проверить правку ограничений не открывая заказ, и
 * показать состав из контекстного меню конструктора. Расчёт тот же, что в
 * спецификации изделия — движок общий, поэтому предпросмотр не расходится
 * с итогом.
 *
 * @param {object} db
 * @param {{presetRef:string, width:number, height:number, direction?:string, weight?:number}} params
 * @returns {{lines:object[], problems:object[], setName:string|null}}
 */
export function previewFurnSpec(db, params = {}) {
  const width = Math.round(Number(params.width) || 0);
  const height = Math.round(Number(params.height) || 0);
  if (!(width > 0) || !(height > 0)) {
    return {
      lines: [],
      problems: [{ code: 'bad_dims', message: 'Не заданы размеры проёма створки' }],
      setName: null,
      setRef: null,
    };
  }

  const resolved = resolveFurnPreset(db, params.presetRef);
  if (!resolved.preset) {
    return {
      lines: [],
      problems: [{ code: 'furn_preset_missing', message: 'Фурнитура не найдена в каталоге' }],
      setName: null,
      setRef: null,
    };
  }
  if (!resolved.set) {
    return {
      lines: [],
      problems: [{
        code: 'furn_set_missing',
        message: `У фурнитуры «${resolved.preset.name}» не задан набор`,
      }],
      setName: null,
      setRef: null,
    };
  }

  const units = listUnits(db);
  const weight = Number(params.weight) > 0 ? Number(params.weight) : null;
  const expanded = expandFurnSpec({
    set: resolved.set,
    spec: resolved.set.specification,
    restrictions: resolved.set.specificationRestrictions,
    nested: resolved.nested,
    lookup: resolved.lookup,
    dims: { width, height },
    weight,
    opts: {
      multiSide: 'once',
      hingeSide: String(params.direction ?? '') === 'Левое' ? 'left' : 'right',
    },
  });

  // id материалов для строк спецификации: по ним интерфейс открывает
  // карточку детали. Один запрос на весь состав — строк немного, а
  // поштучные запросы дали бы N+1.
  const lineRefs = [...new Set(expanded.lines.map((l) => l.ref).filter(Boolean))];
  const idByRef = new Map();
  if (lineRefs.length) {
    const ph = lineRefs.map(() => '?').join(',');
    for (const it of db.prepare(`
      SELECT id, legacy_ref FROM mat_items WHERE legacy_ref IN (${ph})
    `).all(...lineRefs)) {
      idByRef.set(it.legacy_ref, it.id);
    }
  }

  return {
    setName: resolved.set.name,
    // Ссылка на набор: по ней интерфейс делает кликабельный переход
    // из спецификации фурнитуры в сам набор.
    setRef: resolved.set.ref,
    lines: expanded.lines.map((l) => ({
      ...l,
      unit: unitLabel(l.unit, 'шт', units),
      // id материала: по нему интерфейс открывает карточку детали в базе.
      // Строки спецификации — это уже развёрнутые материалы, поэтому
      // ссылка ведёт именно в карточку, а не в набор.
      itemId: idByRef.get(l.ref) ?? null,
    })),
    problems: [
      // Размер и вес против допусков пресета — те же сообщения, что в
      // конструкторе: панель «Спецификация фурнитуры» должна говорить то же
      // самое, иначе ошибку видно только после сохранения.
      ...checkSashLimits({
        width,
        height,
        weight,
        tunes: resolved.openTunes,
        maxWeight: Number(resolved.preset.flapWeightMax) > 0
          ? Number(resolved.preset.flapWeightMax)
          : Number(resolved.set.flapWeightMax) || 0,
        presetName: resolved.preset.name,
      }).problems.map((p) => ({ code: p.code, message: p.message })),
      ...expanded.problems.map((p) => ({
        code: p.code ?? 'furn',
        message: p.reason ?? String(p.code),
      })),
    ],
  };
}
