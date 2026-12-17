/**
 * Системы: профильная система как единица производства.
 *
 * Окно одной конструкции не бывает: дерево-алюминиевое (ОДА 13/30) и ПВХ
 * (ПВХ 70 мм) — это разные производства. У них разные ширины профилей, разные
 * материалы, разная фурнитура и разные цвета. Считать ПВХ по настройкам
 * дерева нельзя: получится и спецификация не та, и цена.
 *
 * Система объединяет три вещи:
 *   • настройки конструктора — `constructive_settings` / `constructive_colors`
 *     (ключ таблицы — пара «система + ключ»);
 *   • материалы и цвета — связь `system_items` на `mat_items`;
 *   • фурнитуру — связь `system_furniture` на `furn_sets`.
 *
 * Связи «многие ко многим» намеренно: уплотнитель, крепёж, ручка, белый RAL
 * встречаются и в дереве, и в ПВХ. Заводить их дважды — значит держать две
 * цены на один артикул и разойтись в них через месяц.
 *
 * Цвета — это тоже материалы (группа «Цвета и покрытия»), поэтому отдельной
 * связи для них нет.
 */

import { randomUUID } from 'node:crypto';

/** Идентификатор системы по умолчанию: он же был умолчанием движка. */
export const DEFAULT_SYSTEM_ID = 'oda-13-30';

/** Ключ системы: латиница, цифры, дефис и подчёркивание. */
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

function badRequest(message, code = 'bad_request') {
  return Object.assign(new Error(message), { status: 400, code });
}

/**
 * Есть ли в базе таблица систем.
 *
 * Проверка нужна, потому что часть тестов собирает минимальную схему вручную,
 * без миграций: там таблицы `systems` нет, и любая запись в неё падала бы с
 * «no such table». Модуль материалов обязан работать и на такой базе —
 * принадлежность системам это надстройка, а не основа учёта.
 *
 * @param {object} db
 * @returns {boolean}
 */
function hasSystems(db) {
  try {
    return Boolean(db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name='systems'").get());
  } catch {
    return false;
  }
}

/** Строка `systems` в вид, удобный клиенту. */
function toSystem(row, extra = {}) {
  return {
    id: row.id,
    code: row.code ?? '',
    name: row.name,
    note: row.note ?? '',
    isActive: Boolean(row.is_active),
    sorting: row.sorting,
    minWidth: row.min_width,
    minHeight: row.min_height,
    maxSashWeight: row.max_sash_weight,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...extra,
  };
}

/**
 * Список систем со счётчиками.
 *
 * Счётчики нужны в интерфейсе: по ним видно, что система настроена, а не
 * заведена пустой. Считаем подзапросами, а не отдельными запросами на каждую
 * систему: систем единицы, но лишние round-trip'ы ни к чему.
 *
 * @param {object} db
 * @param {{withCounts?: boolean}} [opts]
 * @returns {object[]}
 */
export function listSystems(db, opts = {}) {
  if (!hasSystems(db)) return [];
  const withCounts = opts.withCounts !== false;
  const sql = withCounts
    ? `SELECT s.*,
         (SELECT COUNT(*) FROM system_items i WHERE i.system_id = s.id) AS items_count,
         (SELECT COUNT(*) FROM system_furniture f WHERE f.system_id = s.id) AS furniture_count,
         (SELECT COUNT(*) FROM constructive_settings c WHERE c.system_id = s.id) AS settings_count
       FROM systems s ORDER BY s.sorting, s.name`
    : 'SELECT s.* FROM systems s ORDER BY s.sorting, s.name';
  return db.prepare(sql).all().map((r) => toSystem(r, withCounts ? {
    itemsCount: r.items_count,
    furnitureCount: r.furniture_count,
    settingsCount: r.settings_count,
  } : {}));
}

/**
 * Найти систему по идентификатору, артикулу или названию.
 *
 * Три способа нужны, потому что система приходит из разных мест: из
 * интерфейса — идентификатором, из сохранённого заказа — идентификатором,
 * а из файла обмена или от человека — артикулом либо названием.
 *
 * @param {object} db
 * @param {string} key
 * @returns {object|null}
 */
export function getSystem(db, key) {
  const k = String(key ?? '').trim();
  if (!k || !hasSystems(db)) return null;
  // Счётчики в ответе: после создания системы интерфейс сразу показывает,
  // что в неё попало, не делая второй запрос за списком.
  const row = db.prepare(`
    SELECT s.*,
           (SELECT COUNT(*) FROM system_items i WHERE i.system_id = s.id) AS items_count,
           (SELECT COUNT(*) FROM system_furniture f WHERE f.system_id = s.id) AS furniture_count,
           (SELECT COUNT(*) FROM constructive_settings c WHERE c.system_id = s.id) AS settings_count
      FROM systems s
     WHERE s.id = ? OR s.code = ? OR s.name = ?
     LIMIT 1
  `).get(k, k, k);
  return row ? toSystem(row, {
    itemsCount: row.items_count,
    furnitureCount: row.furniture_count,
    settingsCount: row.settings_count,
  }) : null;
}

/**
 * Идентификатор системы по умолчанию.
 *
 * Это система `oda-13-30`, если она есть (историческое умолчание движка),
 * иначе первая по порядку. Нужен везде, где система не задана: старые заказы,
 * запросы без параметра, старый код, вставляющий настройки без системы.
 *
 * @param {object} db
 * @returns {string|null}
 */
export function defaultSystemId(db) {
  if (!hasSystems(db)) return null;
  const preferred = db.prepare('SELECT id FROM systems WHERE id = ?').get(DEFAULT_SYSTEM_ID);
  if (preferred) return preferred.id;
  const first = db.prepare('SELECT id FROM systems ORDER BY sorting, name LIMIT 1').get();
  return first?.id ?? null;
}

/**
 * Привести систему к существующей: вернуть её id либо систему по умолчанию.
 *
 * @param {object} db
 * @param {string} [key]
 * @returns {string|null}
 */
export function resolveSystemId(db, key) {
  const found = key ? getSystem(db, key) : null;
  return found ? found.id : defaultSystemId(db);
}

/**
 * Создать систему.
 *
 * `copyFrom` — система-образец, из которой копируются настройки конструктива
 * и (по умолчанию) привязка материалов и фурнитуры. Без этого новая система
 * начиналась бы с пустых настроек, и конструктор считал бы её по встроенным
 * дефолтам движка (рама 78 вместо 66) — то есть первое же окно в новой
 * системе вышло бы непохожим на все остальные.
 *
 * Копирование привязок включается флагом `copyCatalog` (по умолчанию да).
 * Так практичнее: ПВХ-система начинается как копия деревянной, и дальше
 * пользователь убирает лишнее, а не привязывает 800 материалов вручную.
 * При этом справочники не дублируются — связи идут на те же материалы, и
 * правка цены материала сразу видна во всех системах, где он применяется.
 * Кому нужен пустой каталог — передаёт `copyCatalog: false`.
 *
 * @param {object} db
 * @param {{id?:string, code?:string, name:string, note?:string, sorting?:number,
 *          minWidth?:number, minHeight?:number, maxSashWeight?:number,
 *          copyFrom?:string}} data
 * @returns {{ok:boolean, system?:object, error?:string}}
 */
export function createSystem(db, data) {
  const name = String(data?.name ?? '').trim();
  if (!name) return { ok: false, error: 'Укажите название системы' };

  let id = String(data?.id ?? '').trim();
  if (id && !KEY_RE.test(id)) {
    return { ok: false, error: 'Идентификатор системы: латиница, цифры, точка, дефис или подчёркивание' };
  }
  if (!id) {
    // Идентификатор из названия: «ОДА 13/30» → «oda-13-30». Так ссылки в
    // сохранённых заказах остаются читаемыми, а не UUID.
    id = slugify(name);
  }
  // Совпадение по id — занято; по названию — почти наверняка дубль.
  if (db.prepare('SELECT 1 AS x FROM systems WHERE id = ?').get(id)) {
    return { ok: false, error: `Система с идентификатором «${id}» уже есть` };
  }
  const sameName = db.prepare('SELECT id FROM systems WHERE name = ? COLLATE NOCASE').get(name);
  if (sameName) return { ok: false, error: `Система «${name}» уже есть` };

  const code = data?.code ? String(data.code).trim() : null;
  if (code && db.prepare('SELECT 1 AS x FROM systems WHERE code = ?').get(code)) {
    return { ok: false, error: `Артикул «${code}» уже занят другой системой` };
  }

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare(`INSERT INTO systems
      (id, code, name, note, is_active, sorting, min_width, min_height, max_sash_weight, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      id,
      code,
      name,
      data?.note ? String(data.note) : null,
      data?.isActive === false ? 0 : 1,
      Number.isFinite(Number(data?.sorting)) ? Number(data.sorting) : 100,
      Math.trunc(Number(data?.minWidth) || 0),
      Math.trunc(Number(data?.minHeight) || 0),
      Math.trunc(Number(data?.maxSashWeight) || 0),
      now, now,
    );

    // Настройки конструктива копируем из образца — иначе система стартует
    // с дефолтов движка, а не с настроек производства.
    const src = data?.copyFrom ? resolveSystemId(db, data.copyFrom) : null;
    if (src && src !== id) {
      db.prepare(`INSERT INTO constructive_settings (system_id, key, value, updated_at)
        SELECT ?, key, value, ? FROM constructive_settings WHERE system_id = ?`).run(id, now, src);
      db.prepare(`INSERT INTO constructive_colors (system_id, key, value, updated_at)
        SELECT ?, key, value, ? FROM constructive_colors WHERE system_id = ?`).run(id, now, src);

      // Привязка материалов, цветов и фурнитуры. Связи, а не копии: материал
      // остаётся один на всю базу, и его цена правится в одном месте.
      if (data?.copyCatalog !== false) {
        db.prepare(`INSERT OR IGNORE INTO system_items (system_id, item_id)
          SELECT ?, item_id FROM system_items WHERE system_id = ?`).run(id, src);
        db.prepare(`INSERT OR IGNORE INTO system_furniture (system_id, set_ref)
          SELECT ?, set_ref FROM system_furniture WHERE system_id = ?`).run(id, src);

        // Спецификации элементов тоже часть системы: у копии сразу тот же
        // набор уплотнителей и крепежа, что у образца, а дальше её можно
        // менять независимо — уникальность правила теперь в пределах
        // системы. Правила уровня заказа не копируем: они принадлежат
        // конкретному заказу, а не технологии.
        const srcRules = db.prepare(
          "SELECT * FROM spec_rules WHERE system_id = ? AND scope <> 'order'",
        ).all(src);
        const insRule = db.prepare(`INSERT INTO spec_rules
          (id, elm_type, nom, material_id, name, article, unit, price_cents,
           rule, factor, step_mm, formula, note, scope, order_id, system_id,
           created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
        for (const r of srcRules) {
          insRule.run(`sr-cp-${randomUUID()}`, r.elm_type, r.nom, r.material_id,
            r.name, r.article, r.unit, r.price_cents, r.rule, r.factor, r.step_mm,
            r.formula, r.note, r.scope, null, id, now, now);
        }
      }
    }

    // Цвета — общая палитра производства: новой системе они доступны сразу,
    // даже если каталог не копировали. Иначе в конструкторе новой системы
    // выбор цвета пуст. Ненужные цвета снимаются галочками в карточке цвета.
    db.prepare(`INSERT OR IGNORE INTO system_items (system_id, item_id)
      SELECT ?, m.id FROM mat_items m WHERE m.group_id = 'mg-colors'`).run(id);

    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    return { ok: false, error: e.message };
  }
  return { ok: true, system: getSystem(db, id) };
}

/** Идентификатор из названия: латиница в нижнем регистре, цифры, дефисы. */
function slugify(name) {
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
    .slice(0, 48);
  return base || `sys-${randomUUID().slice(0, 8)}`;
}

/**
 * Изменить систему.
 *
 * Идентификатор не меняется: на него ссылаются сохранённые заказы
 * (`spec.system`) и строки настроек. Переименование меняет только подпись.
 *
 * @param {object} db
 * @param {string} id
 * @param {object} data
 * @returns {{ok:boolean, system?:object, error?:string}}
 */
export function updateSystem(db, id, data) {
  const cur = db.prepare('SELECT * FROM systems WHERE id = ?').get(id);
  if (!cur) return { ok: false, error: 'Система не найдена' };

  const name = data?.name === undefined ? cur.name : String(data.name).trim();
  if (!name) return { ok: false, error: 'Название системы не может быть пустым' };
  if (name !== cur.name) {
    const same = db.prepare('SELECT id FROM systems WHERE name = ? COLLATE NOCASE AND id <> ?').get(name, id);
    if (same) return { ok: false, error: `Система «${name}» уже есть` };
  }

  let code = cur.code;
  if (data?.code !== undefined) {
    code = data.code ? String(data.code).trim() : null;
    if (code) {
      const taken = db.prepare('SELECT id FROM systems WHERE code = ? AND id <> ?').get(code, id);
      if (taken) return { ok: false, error: `Артикул «${code}» уже занят другой системой` };
    }
  }

  db.prepare(`UPDATE systems SET
      code = ?, name = ?, note = ?, is_active = ?, sorting = ?,
      min_width = ?, min_height = ?, max_sash_weight = ?, updated_at = ?
    WHERE id = ?`).run(
    code,
    name,
    data?.note === undefined ? cur.note : (data.note ? String(data.note) : null),
    data?.isActive === undefined ? cur.is_active : (data.isActive ? 1 : 0),
    data?.sorting === undefined ? cur.sorting : Math.trunc(Number(data.sorting) || 0),
    data?.minWidth === undefined ? cur.min_width : Math.trunc(Number(data.minWidth) || 0),
    data?.minHeight === undefined ? cur.min_height : Math.trunc(Number(data.minHeight) || 0),
    data?.maxSashWeight === undefined ? cur.max_sash_weight : Math.trunc(Number(data.maxSashWeight) || 0),
    new Date().toISOString(),
    id,
  );
  return { ok: true, system: getSystem(db, id) };
}

/**
 * Удалить систему вместе со связями и настройками.
 *
 * Каскад настроен в схеме (ON DELETE CASCADE), поэтому материалы, фурнитура и
 * цвета остаются в базе — удаляется только принадлежность им системы. Сами
 * справочники общие, и удалять их вместе с системой было бы потерей данных.
 *
 * Последнюю систему удалить нельзя: без системы конструктор не знает, по
 * каким настройкам считать, и работать было бы нечем.
 *
 * @param {object} db
 * @param {string} id
 * @returns {{ok:boolean, error?:string, usedByOrders?:number}}
 */
export function deleteSystem(db, id) {
  const cur = db.prepare('SELECT id FROM systems WHERE id = ?').get(id);
  if (!cur) return { ok: false, error: 'Система не найдена' };

  const total = db.prepare('SELECT COUNT(*) AS c FROM systems').get().c;
  if (total <= 1) return { ok: false, error: 'Нельзя удалить единственную систему' };

  // Заказы хранят ссылку на систему в позициях: удалять систему, по которой
  // уже посчитаны и напечатаны изделия, нельзя — заказ перестал бы открываться.
  const used = db.prepare(
    "SELECT COUNT(*) AS c FROM order_item WHERE payload LIKE ?",
  ).get(`%"system":"${id}"%`).c;
  if (used > 0) {
    return {
      ok: false,
      usedByOrders: used,
      error: `По системе «${getSystem(db, id)?.name ?? id}» посчитано изделий: ${used}. `
        + 'Удалить её нельзя — заказы перестанут открываться. Переименуйте систему или перенесите изделия.',
    };
  }

  db.prepare('DELETE FROM systems WHERE id = ?').run(id);
  return { ok: true };
}

// ─── Связи: материалы и фурнитура ─────────────────────────────────────

/** Id материалов системы. */
export function systemItemIds(db, systemId) {
  if (!hasSystems(db)) return [];
  return db.prepare('SELECT item_id FROM system_items WHERE system_id = ?')
    .all(systemId).map((r) => r.item_id);
}

/** Id систем, в которых используется материал (или цвет). */
export function itemSystemIds(db, itemId) {
  if (!hasSystems(db)) return [];
  return db.prepare('SELECT system_id FROM system_items WHERE item_id = ?')
    .all(itemId).map((r) => r.system_id);
}

/**
 * Системы материала с названиями: для карточки и списка.
 *
 * Формат тот же, что у списка материалов (`[{id, name}]`), а не голые id:
 * клиент не должен помнить, в каком месте API что лежит. Иначе галочки в
 * карточке не отмечались бы — сравнивали бы id с объектом.
 *
 * @param {object} db
 * @param {string} itemId
 * @returns {{id:string, name:string}[]}
 */
export function itemSystems(db, itemId) {
  if (!hasSystems(db)) return [];
  return db.prepare(`
    SELECT s.id, s.name
      FROM system_items si
      JOIN systems s ON s.id = si.system_id
     WHERE si.item_id = ?
     ORDER BY s.sorting, s.name
  `).all(itemId);
}

/** Id систем, в которых используется узел каталога фурнитуры. */
export function furnitureSystemIds(db, setRef) {
  if (!hasSystems(db)) return [];
  return db.prepare('SELECT system_id FROM system_furniture WHERE set_ref = ?')
    .all(setRef).map((r) => r.system_id);
}

/**
 * Задать материалы системы списком.
 *
 * Заменяет набор целиком: карточка материала присылает полный список систем,
 * в которых он состоит, и частичное добавление тут только запутало бы.
 *
 * @param {object} db
 * @param {string} systemId
 * @param {string[]} itemIds
 * @returns {number} сколько связей стало
 */
export function setSystemItems(db, systemId, itemIds) {
  if (!hasSystems(db)) return 0;
  const ids = [...new Set((itemIds ?? []).map(String).filter(Boolean))];
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM system_items WHERE system_id = ?').run(systemId);
    const ins = db.prepare('INSERT OR IGNORE INTO system_items (system_id, item_id) VALUES (?, ?)');
    for (const itemId of ids) {
      // Материала может не быть — связь просто не создастся, импорт не падает.
      if (db.prepare('SELECT 1 AS x FROM mat_items WHERE id = ?').get(itemId)) ins.run(systemId, itemId);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return ids.length;
}

/**
 * Задать фурнитуру системы списком.
 *
 * @param {object} db
 * @param {string} systemId
 * @param {string[]} refs — ссылки на furn_sets
 * @returns {number}
 */
export function setSystemFurniture(db, systemId, refs) {
  if (!hasSystems(db)) return 0;
  const list = [...new Set((refs ?? []).map(String).filter(Boolean))];
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM system_furniture WHERE system_id = ?').run(systemId);
    const ins = db.prepare('INSERT OR IGNORE INTO system_furniture (system_id, set_ref) VALUES (?, ?)');
    for (const ref of list) {
      if (db.prepare('SELECT 1 AS x FROM furn_sets WHERE ref = ?').get(ref)) ins.run(systemId, ref);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return list.length;
}

/**
 * Задать системы материала по списку систем.
 *
 * Обратная сторона той же связи: карточка материала присылает, в каких
 * системах он состоит. Старые связи материала с системами, которых нет в
 * списке, снимаются — иначе снять галочку было бы невозможно.
 *
 * @param {object} db
 * @param {string} itemId
 * @param {string[]} systemIds
 */
export function setItemSystems(db, itemId, systemIds) {
  if (!hasSystems(db)) return;
  const ids = [...new Set((systemIds ?? []).map(String).filter(Boolean))];
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM system_items WHERE item_id = ?').run(itemId);
    const ins = db.prepare('INSERT OR IGNORE INTO system_items (system_id, item_id) VALUES (?, ?)');
    for (const sid of ids) {
      if (db.prepare('SELECT 1 AS x FROM systems WHERE id = ?').get(sid)) ins.run(sid, itemId);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/**
 * Задать системы узла фурнитуры по списку систем.
 *
 * @param {object} db
 * @param {string} setRef
 * @param {string[]} systemIds
 */
export function setFurnitureSystems(db, setRef, systemIds) {
  if (!hasSystems(db)) return;
  const ids = [...new Set((systemIds ?? []).map(String).filter(Boolean))];
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM system_furniture WHERE set_ref = ?').run(setRef);
    const ins = db.prepare('INSERT OR IGNORE INTO system_furniture (system_id, set_ref) VALUES (?, ?)');
    for (const sid of ids) {
      if (db.prepare('SELECT 1 AS x FROM systems WHERE id = ?').get(sid)) ins.run(sid, setRef);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// ─── Настройки конструктива системы ───────────────────────────────────

/**
 * Настройки конструктива одной системы.
 *
 * Кроме чисел (`values`) и цветов слоёв (`colors`) возвращает переопределённые
 * названия настроек (`labels`). Названия лежат в той же текстовой таблице
 * `constructive_colors` с префиксом `label_`: так они переезжают вместе с
 * системой при копировании, обмене и резервной копии.
 *
 * @param {object} db
 * @param {string} systemId
 * @returns {{values: object, colors: object, labels: object}}
 */
export function getConstructive(db, systemId) {
  const values = {};
  const colors = {};
  const labels = {};
  if (!hasSystems(db)) return { values, colors, labels };
  try {
    for (const r of db.prepare('SELECT key, value FROM constructive_settings WHERE system_id = ?').all(systemId)) {
      values[r.key] = r.value;
    }
  } catch { /* таблицы ещё нет — отдаём пустые значения */ }
  try {
    for (const r of db.prepare('SELECT key, value FROM constructive_colors WHERE system_id = ?').all(systemId)) {
      const text = r.value ?? '';
      // Пустое название — «как по умолчанию»; хранить его отдельно незачем.
      if (r.key.startsWith('label_')) {
        if (text.trim()) labels[r.key.slice(6)] = text;
      } else colors[r.key] = text;
    }
  } catch { /* таблицы ещё нет */ }
  return { values, colors, labels };
}

/**
 * Сохранить настройки конструктива системы.
 *
 * Числа и текстовые цвета проверяются по тем же правилам, что и раньше:
 * ключ — идентификатор, значение размера — конечное число.
 *
 * @param {object} db
 * @param {string} systemId
 * @param {{values?: object, colors?: object}} data
 * @returns {number} сколько записей сохранено
 */
export function saveConstructive(db, systemId, data) {
  if (!hasSystems(db)) return 0;
  const now = new Date().toISOString();
  let saved = 0;
  const upd = db.prepare(`INSERT INTO constructive_settings (system_id, key, value, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(system_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  // Пустое значение («как общая ширина») убирает переопределение: у своих
  // ширин сторон пусто и 0 — разные вещи, и ноль должен сохраниться как 0.
  const delVal = db.prepare('DELETE FROM constructive_settings WHERE system_id = ? AND key = ?');
  for (const [k, v] of Object.entries(data?.values || {})) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(k)) continue;
    if (v === null || v === undefined || v === '') {
      delVal.run(systemId, k);
      saved += 1;
      continue;
    }
    const n = Number(v);
    if (!Number.isFinite(n)) continue;
    upd.run(systemId, k, n, now);
    saved += 1;
  }
  if (data?.colors && typeof data.colors === 'object') {
    const updClr = db.prepare(`INSERT INTO constructive_colors (system_id, key, value, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(system_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
    for (const [k, v] of Object.entries(data.colors)) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(k)) continue;
      updClr.run(systemId, k, v == null ? '' : String(v).slice(0, 64), now);
      saved += 1;
    }
  }
  // Названия настроек конструктива: присланный набор заменяет прежние
  // переопределения целиком — пустое или отсутствующее название возвращает
  // подпись по умолчанию. Ключ хранится с префиксом label_ в той же таблице,
  // что и цвета слоёв.
  if (data?.labels && typeof data.labels === 'object') {
    db.prepare("DELETE FROM constructive_colors WHERE system_id = ? AND substr(key, 1, 6) = 'label_'")
      .run(systemId);
    const updLabel = db.prepare(`INSERT INTO constructive_colors (system_id, key, value, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(system_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
    for (const [k, v] of Object.entries(data.labels)) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(k)) continue;
      const text = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
      if (!text) continue;
      updLabel.run(systemId, `label_${k}`, text, now);
      saved += 1;
    }
  }
  return saved;
}

/**
 * Скопировать настройки конструктива из одной системы в другую.
 *
 * Нужно, когда новая система начинается с той же технологии: ПВХ 70 и ПВХ 60
 * отличаются шириной профиля, но правила обрезки углов у них общие.
 *
 * @param {object} db
 * @param {string} fromId
 * @param {string} toId
 * @returns {number}
 */
export function copyConstructive(db, fromId, toId) {
  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare(`INSERT INTO constructive_settings (system_id, key, value, updated_at)
      SELECT ?, key, value, ? FROM constructive_settings WHERE system_id = ?
      ON CONFLICT(system_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .run(toId, now, fromId);
    db.prepare(`INSERT INTO constructive_colors (system_id, key, value, updated_at)
      SELECT ?, key, value, ? FROM constructive_colors WHERE system_id = ?
      ON CONFLICT(system_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .run(toId, now, fromId);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return getConstructive(db, toId).values ? Object.keys(getConstructive(db, toId).values).length : 0;
}
