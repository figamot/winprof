/**
 * Хранилище «ОкнаПрофи» на встроенном node:sqlite (без внешних зависимостей).
 *
 * Схема — собственная. Деньги — целые копейки (INTEGER). Справочники
 * хранятся строками, чтобы фильтровать и агрегировать по любому полю.
 */

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { newUid, looksLikeUid } from './uids.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, 'migrations');

const MIGRATIONS = [
  '001_init.sql',
  '002_auth.sql',
  '003_order_sections.sql',
  '004_order_related.sql',
  '005_audit.sql',
  '006_full_schema.sql',
  '007_order_extend.sql',
  '008_colors.sql',
  '009_materials.sql',
  '010_drop_mdm.sql',
  '011_viz_elements.sql',
  '012_dobor_height.sql',
  '013_order_archive.sql',
  '014_order_status.sql',
  '015_spec_rules.sql',
  '016_spec_rules_unique.sql',
  '017_spec_rules_group.sql',
  '018_seals_unit_group.sql',
  '019_spec_rule_scope.sql',
  '020_furniture.sql',
  '021_furn_preset_link.sql',
  '022_glazing_weight.sql',
  '023_furn_no_handles.sql',
  '024_gu_price_x100.sql',
  '025_gu_cena_x100.sql',
  '026_color_kind.sql',
  '027_corner_joint.sql',
  '028_code_and_supplier_article.sql',
  '029_onlay_corner_joint.sql',
  '030_onlay_outline.sql',
  '031_systems.sql',
  '032_uid_and_authors.sql',
  '033_material_photos.sql',
  '034_spec_rules_system.sql',
  '035_colors_to_systems.sql',
  '036_templates.sql',
  '037_spec_rules_pos.sql',
];

export const DELIVERY_STATES = ['Шаблон', 'Черновик', 'Согласован', 'В производстве', 'Готов', 'Отгружен'];

/**
 * Статусы заказа.
 *
 * Статус не скрывает заказ из списка — он запрещает запись. Согласованный
 * заказ и заказ в производстве остаются на виду (их надо уметь находить и
 * печатать), но менять в них окна, количества и разделы больше нельзя.
 * Вернуть в «Черновик» можно всегда: иначе заказ нельзя было бы исправить.
 *
 * Коды латиницей — это значения в базе; подписи русские и живут только в UI.
 */
export const ORDER_STATUSES = {
  draft: { code: 'draft', label: 'Черновик', readonly: false },
  approved: { code: 'approved', label: 'Согласовано', readonly: true },
  production: { code: 'production', label: 'В производство', readonly: true },
};

export const ORDER_STATUS_CODES = Object.keys(ORDER_STATUSES);

/** Описание статуса по коду; неизвестный код считается черновиком. */
export function statusInfo(code) {
  return ORDER_STATUSES[code] ?? ORDER_STATUSES.draft;
}

/** Русская подпись статуса для интерфейса и выгрузок. */
export function statusLabel(code) {
  return statusInfo(code).label;
}

/** Запрещена ли запись в заказ при его статусе. */
export function isOrderReadonly(order) {
  return statusInfo(order?.status).readonly;
}

/**
 * Сменить статус заказа.
 *
 * @returns {boolean} true, если статус действительно изменился
 */
export function setOrderStatus(db, orderId, status) {
  if (!ORDER_STATUS_CODES.includes(status)) {
    throw Object.assign(new Error(`неизвестный статус "${status}"`), { status: 400, code: 'bad_status' });
  }
  const res = db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ? AND status IS NOT ?')
    .run(status, new Date().toISOString(), orderId, status);
  return res.changes > 0;
}

/**
 * Открыть базу и применить миграции.
 *
 * Каталог для файла создаётся сам: в репозитории его нет (база и кэш не
 * хранятся в git), поэтому после `git clone` папки `data/` не существует.
 * Без этого SQLite падал с «unable to open database file», и приложение
 * не запускалось у нового пользователя.
 *
 * @param {string} path — путь к файлу или ":memory:"
 */
export function openDatabase(path) {
  // ":memory:" и file:-URI каталога не требуют; для обычного пути создаём.
  if (path !== ':memory:' && !path.startsWith('file:')) {
    try {
      mkdirSync(dirname(path), { recursive: true });
    } catch { /* каталог уже есть или создать нельзя — пусть скажет SQLite */ }
  }
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`CREATE TABLE IF NOT EXISTS constructive_settings (
    key TEXT PRIMARY KEY,
    value REAL NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS schema_version (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL
  )`);
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get();
  const current = row?.v ?? 0;
  for (let i = 0; i < MIGRATIONS.length; i += 1) {
    const version = i + 1;
    if (version <= current) continue;
    const sql = readFileSync(join(MIGRATIONS_DIR, MIGRATIONS[i]), 'utf8');
    db.exec('BEGIN');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)').run(version, new Date().toISOString());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw new Error(`migration ${MIGRATIONS[i]} failed: ${e.message}`);
    }
  }
  return db;
}

// Счётчик точек сохранения: имя должно быть уникальным в пределах соединения.
let savepointSeq = 0;
// Запас на случай Node без db.isTransaction (свойство появилось в Node 24):
// тогда вложенность считаем сами. Ручные BEGIN в других модулях сюда не
// попадают, но и не вкладываются в tx.
const txDepth = new WeakMap();

/**
 * Открыта ли транзакция на соединении.
 *
 * В node:sqlite есть db.isTransaction; им и пользуемся. Свой счётчик нужен
 * только на старых сборках Node, где этого свойства ещё нет.
 */
export function inTransaction(db) {
  if (typeof db.isTransaction === 'boolean') return db.isTransaction;
  return (txDepth.get(db) ?? 0) > 0;
}

/**
 * Начать работу в транзакции вручную: для длинных импортов, где тело удобнее
 * держать в одном try/catch и звать commit()/rollback() явно.
 *
 * Если транзакция уже открыта, вместо BEGIN создаётся SAVEPOINT: SQLite не
 * поддерживает вложенные BEGIN. Это нужно единому импорту: он идёт одной
 * транзакцией (один fsync на весь файл), а разделы и заказы внутри неё
 * открывают свои — через точки сохранения.
 */
export function beginWork(db) {
  if (inTransaction(db)) {
    const name = `sp_${++savepointSeq}`;
    db.exec(`SAVEPOINT ${name}`);
    return {
      nested: true,
      commit() { db.exec(`RELEASE ${name}`); },
      rollback() {
        db.exec(`ROLLBACK TO ${name}`);
        db.exec(`RELEASE ${name}`);
      },
    };
  }
  db.exec('BEGIN');
  txDepth.set(db, 1);
  return {
    nested: false,
    commit() { db.exec('COMMIT'); txDepth.set(db, 0); },
    rollback() { db.exec('ROLLBACK'); txDepth.set(db, 0); },
  };
}

/**
 * Утилита: транзакция.
 *
 * Вложенный вызов не ошибка: он открывает точку сохранения. Раньше на
 * вложенном tx падало «cannot start a transaction within a transaction» —
 * из-за этого, например, табличные части заказа не переносились внутрь
 * общей транзакции импорта.
 */
export function tx(db, fn) {
  const work = beginWork(db);
  try {
    const result = fn();
    work.commit();
    return result;
  } catch (e) {
    try {
      work.rollback();
    } catch {
      // Соединение уже могло закрыться или откатиться — исходная ошибка важнее.
    }
    throw e;
  }
}

// ─── Профильные системы ──────────────────────────────────────────────

export function upsertProfileSystem(db, ps) {
  db.prepare(`INSERT INTO profile_system
    (id, name, frame_width, sash_width, mullion_width, bead_width, frame_rebate, sash_rebate, gap, min_width, min_height, max_sash_weight)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      name=excluded.name, frame_width=excluded.frame_width, sash_width=excluded.sash_width,
      mullion_width=excluded.mullion_width, bead_width=excluded.bead_width,
      frame_rebate=excluded.frame_rebate, sash_rebate=excluded.sash_rebate, gap=excluded.gap,
      min_width=excluded.min_width, min_height=excluded.min_height, max_sash_weight=excluded.max_sash_weight`)
    .run(ps.id, ps.name ?? ps.id, ps.frameWidth, ps.sashWidth, ps.mullionWidth, ps.beadWidth,
      ps.frameRebate, ps.sashRebate, ps.gap, ps.minWidth ?? 0, ps.minHeight ?? 0, ps.maxSashWeight ?? 0);
}

export function listProfileSystems(db) {
  return db.prepare('SELECT * FROM profile_system ORDER BY id').all().map(mapProfileSystem);
}

export function getProfileSystem(db, id) {
  const row = db.prepare('SELECT * FROM profile_system WHERE id = ?').get(id);
  return row ? mapProfileSystem(row) : null;
}

const mapProfileSystem = (r) => ({
  id: r.id, name: r.name, frameWidth: r.frame_width, sashWidth: r.sash_width,
  mullionWidth: r.mullion_width, beadWidth: r.bead_width, frameRebate: r.frame_rebate,
  sashRebate: r.sash_rebate, gap: r.gap, minWidth: r.min_width, minHeight: r.min_height,
  maxSashWeight: r.max_sash_weight,
});

// ─── Справочники ─────────────────────────────────────────────────────

export function upsertCatalogItem(db, kind, item) {
  db.prepare(`INSERT INTO catalog_item (kind, id, name, article, price, meta)
    VALUES (?,?,?,?,?,?)
    ON CONFLICT(kind, id) DO UPDATE SET
      name=excluded.name, article=excluded.article, price=excluded.price, meta=excluded.meta`)
    .run(kind, item.id, item.name, item.article ?? null, item.price ?? 0, JSON.stringify(item));
}

export function listCatalog(db, kind) {
  return db.prepare('SELECT meta FROM catalog_item WHERE kind = ? ORDER BY id').all(kind)
    .map((r) => JSON.parse(r.meta));
}

export function getCatalogMap(db) {
  const profiles = {};
  const hardware = {};
  const glazing = {};
  for (const p of listCatalog(db, 'profile')) profiles[p.id] = p;
  for (const h of listCatalog(db, 'hardware')) hardware[h.id] = h;
  for (const g of listCatalog(db, 'glazing')) glazing[g.id] = g;
  return { profiles, hardware, glazing };
}

// ─── Заказы ──────────────────────────────────────────────────────────

export function createOrder(db, order) {
  const now = new Date().toISOString();
  // uid — постоянная ссылка на заказ. Генерируется при создании и больше не
  // меняется: /?order=<uid> должен открывать этот заказ и после
  // переименования.
  const uid = order.uid ?? newUid();
  db.prepare(`INSERT INTO orders (number, customer, status, note, total, created_at, updated_at, uid, created_by)
    VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(order.number, order.customer ?? null, order.status ?? 'draft', order.note ?? null,
      order.total ?? 0, now, now, uid, order.createdBy ?? null);
  const row = db.prepare('SELECT id FROM orders WHERE number = ?').get(order.number);
  return row.id;
}

export function addOrderItem(db, orderId, item) {
  // uid изделия — постоянная ссылка /?item=<uid> на это окно в конструкторе.
  const uid = item.uid ?? newUid();
  db.prepare(`INSERT INTO order_item
    (order_id, product_id, name, width, height, quantity, unit_price, total, payload, uid, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(orderId, item.productId, item.name, item.width, item.height,
      item.quantity, item.unitPrice, item.total, JSON.stringify(item.spec ?? null),
      uid, item.createdBy ?? null);
  return db.prepare('SELECT last_insert_rowid() AS id').get().id;
}

/**
 * Позиция заказа по её id — с проверкой, что она принадлежит этому заказу.
 *
 * Проверка обязательна: id позиции приходит с клиента, и без неё правка одного
 * заказа могла бы переписать позицию другого.
 */
export function getOrderItem(db, orderId, itemId) {
  const row = db.prepare('SELECT * FROM order_item WHERE id = ? AND order_id = ?')
    .get(itemId, orderId);
  if (!row) return null;
  return {
    id: row.id,
    orderId: row.order_id,
    productId: row.product_id,
    name: row.name,
    width: row.width,
    height: row.height,
    quantity: row.quantity,
    unitPrice: row.unit_price,
    total: row.total,
    spec: row.payload ? JSON.parse(row.payload) : null,
  };
}

/**
 * Записать оформление позиции (цвета) в payload, не трогая состав и цену.
 *
 * Цвет — свойство оформления, а не расчёта: он не меняет ни геометрию, ни
 * спецификацию, ни сумму. Поэтому пересчитывать изделие незачем — правим
 * только payload.
 *
 * @returns {boolean} true, если позиция была и обновилась
 */
export function updateOrderItemColors(db, orderId, itemId, spec) {
  const res = db.prepare('UPDATE order_item SET payload = ? WHERE id = ? AND order_id = ?')
    .run(JSON.stringify(spec ?? null), itemId, orderId);
  return res.changes > 0;
}

/** Заменить позицию заказа целиком (после пересчёта изделия). */
export function updateOrderItem(db, orderId, itemId, item) {
  const res = db.prepare(`UPDATE order_item
       SET product_id = ?, name = ?, width = ?, height = ?, quantity = ?,
           unit_price = ?, total = ?, payload = ?
     WHERE id = ? AND order_id = ?`)
    .run(item.productId ?? null, item.name, item.width, item.height, item.quantity,
      item.unitPrice, item.total, JSON.stringify(item.spec ?? null), itemId, orderId);
  return res.changes > 0;
}

/**
 * Изменить только название позиции и количество — без пересчёта изделия.
 *
 * Пересчёт здесь не нужен и вреден: геометрия и цена за штуку от количества не
 * зависят, а полный пересчёт стоил бы секунды на каждое нажатие «+1».
 * Сумма позиции = цена за штуку × количество, её и пересчитываем.
 *
 * @returns {boolean} true, если позиция была и обновилась
 */
export function updateOrderItemMeta(db, orderId, itemId, { name, quantity }) {
  const row = db.prepare('SELECT unit_price FROM order_item WHERE id = ? AND order_id = ?')
    .get(itemId, orderId);
  if (!row) return false;

  const sets = [];
  const args = [];
  if (name !== undefined) { sets.push('name = ?'); args.push(String(name)); }
  if (quantity !== undefined) {
    // Количество — целое ≥ 1: половинок окна не бывает, а 0 сделал бы
    // позицию бессмысленной (для этого есть удаление).
    const q = Math.max(1, Math.round(Number(quantity)));
    if (!Number.isFinite(q)) return false;
    sets.push('quantity = ?', 'total = ?');
    args.push(q, row.unit_price * q);
  }
  if (!sets.length) return false;

  args.push(itemId, orderId);
  const res = db.prepare(`UPDATE order_item SET ${sets.join(', ')} WHERE id = ? AND order_id = ?`)
    .run(...args);
  return res.changes > 0;
}

/**
 * Скопировать позицию — в тот же заказ или в другой.
 *
 * Копируется вся строка вместе с payload: у копии должна быть своя схема,
 * иначе открытие копии в конструкторе показывало бы чужое окно. Позиция
 * встаёт в конец целевого заказа, как новое изделие.
 *
 * @param {number} orderId заказ-источник (для проверки принадлежности)
 * @param {number} itemId копируемая позиция
 * @param {number} targetOrderId заказ-получатель
 * @returns {number|null} id новой позиции
 */
export function copyOrderItem(db, orderId, itemId, targetOrderId, opts = {}) {
  const src = db.prepare('SELECT * FROM order_item WHERE id = ? AND order_id = ?')
    .get(itemId, orderId);
  if (!src) return null;

  // Копия — это ДРУГОЕ изделие, поэтому свой uid: иначе две ссылки /?item=<uid>
  // вели бы в разные окна, и было бы неясно, какое открывать.
  db.prepare(`INSERT INTO order_item
    (order_id, product_id, name, width, height, quantity, unit_price, total, payload, uid, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(targetOrderId, src.product_id, src.name, src.width, src.height,
      src.quantity, src.unit_price, src.total, src.payload, newUid(),
      opts.createdBy ?? null);
  return db.prepare('SELECT last_insert_rowid() AS id').get().id;
}

/** Удалить позицию заказа. Возвращает true, если строка была. */
export function deleteOrderItem(db, orderId, itemId) {
  const res = db.prepare('DELETE FROM order_item WHERE id = ? AND order_id = ?').run(itemId, orderId);
  return res.changes > 0;
}

/**
 * Пересчитать сумму заказа по его позициям.
 *
 * Сумма заказа — производная от позиций, а не самостоятельное поле: после
 * правки или удаления окна её надо пересобрать, иначе в списке заказов
 * останется старое число.
 */
export function recalcOrderTotal(db, orderId) {
  const row = db.prepare('SELECT COALESCE(SUM(total), 0) AS sum FROM order_item WHERE order_id = ?')
    .get(orderId);
  const total = Number(row.sum) || 0;
  db.prepare('UPDATE orders SET total = ?, updated_at = ? WHERE id = ?')
    .run(total, new Date().toISOString(), orderId);
  return total;
}

/**
 * Заказ по постоянной ссылке (uid).
 *
 * Отдельно от getOrder: uid — не номер и не id, и разбирать его «на глаз»
 * внутри getOrder значило бы смешать три разных ключа в одном месте.
 *
 * @param {object} db
 * @param {string} uid
 * @returns {object|null}
 */
export function getOrderByUid(db, uid) {
  const key = String(uid ?? '').trim();
  if (!key) return null;
  const row = db.prepare('SELECT id FROM orders WHERE uid = ?').get(key);
  return row ? getOrder(db, row.id) : null;
}

/**
 * Изделие (позиция заказа) по постоянной ссылке (uid).
 *
 * Возвращает позицию вместе с заказом: чтобы открыть окно в конструкторе,
 * клиенту нужны и схема изделия, и контекст заказа (номер, статус).
 *
 * @param {object} db
 * @param {string} uid
 * @returns {{order: object, item: object, index: number}|null}
 */
export function getOrderItemByUid(db, uid) {
  const key = String(uid ?? '').trim();
  if (!key) return null;
  const row = db.prepare('SELECT order_id, id FROM order_item WHERE uid = ?').get(key);
  if (!row) return null;
  const order = getOrder(db, row.order_id);
  if (!order) return null;
  const index = order.items.findIndex((it) => it.id === row.id);
  if (index < 0) return null;
  return { order, item: order.items[index], index };
}

export function getOrder(db, idOrNumber) {
  const order = typeof idOrNumber === 'number'
    ? db.prepare('SELECT * FROM orders WHERE id = ?').get(idOrNumber)
    : db.prepare('SELECT * FROM orders WHERE number = ?').get(idOrNumber);
  if (!order) return null;
  const items = db.prepare('SELECT * FROM order_item WHERE order_id = ? ORDER BY id').all(order.id);
  return {
    id: order.id,
    number: order.number,
    // Постоянные ссылки: /?order=<uid> открывает заказ, /?item=<uid> — окно.
    uid: order.uid ?? null,
    createdBy: order.created_by ?? null,
    customer: order.customer,
    status: order.status,
    statusLabel: statusLabel(order.status),
    // Только чтение: статус «Согласовано»/«В производство» запрещает запись
    readonly: isOrderReadonly(order),
    note: order.note,
    total: order.total,
    createdAt: order.created_at,
    updatedAt: order.updated_at,
    deliveryState: order.delivery_state,
    approval: Boolean(order.approval),
    difficult: Boolean(order.difficult),
    planning: db.prepare('SELECT plan_date, item_ref, power FROM order_planning WHERE order_id = ? ORDER BY id')
      .all(order.id).map((r) => ({ date: r.plan_date, itemRef: r.item_ref, power: r.power })),
    contacts: db.prepare('SELECT kind, value FROM order_contact WHERE order_id = ? ORDER BY id').all(order.id),
    extraFields: db.prepare('SELECT property, value FROM order_extra_field WHERE order_id = ? ORDER BY id').all(order.id),
    links: db.prepare('SELECT linked_number FROM order_link WHERE order_id = ? ORDER BY id').all(order.id).map((r) => r.linked_number),
    related: db.prepare('SELECT number, note FROM order_related WHERE order_id = ? ORDER BY id').all(order.id),
    composition: db.prepare('SELECT item, quantity, note FROM order_composition WHERE order_id = ? ORDER BY id').all(order.id),
    // Архив: NULL — заказ рабочий, дата — заказ в архиве
    archivedAt: order.archived_at ?? null,
    archivedBy: order.archived_by ?? null,
    archiveReason: order.archive_reason ?? null,
    items: items.map((i) => {
      const spec = i.payload ? JSON.parse(i.payload) : null;
      return {
        id: i.id, uid: i.uid ?? null, productId: i.product_id, name: i.name,
        width: i.width, height: i.height, quantity: i.quantity,
        unitPrice: i.unit_price, total: i.total, spec,
        createdBy: i.created_by ?? null,
      };
    }),
  };
}

export function listOrders(db, { archived = false } = {}) {
  // Число позиций нужно в списке: заказ на несколько разных окон иначе
  // не отличить от заказа с одним изделием — суммы ничего не говорят.
  // Архивные заказы в рабочий список не попадают — это и есть «удаление».
  const where = archived ? 'o.archived_at IS NOT NULL' : 'o.archived_at IS NULL';
  return db.prepare(`SELECT o.id, o.number, o.customer, o.status, o.total, o.created_at,
      o.archived_at, o.archived_by, o.archive_reason,
      (SELECT COUNT(*) FROM order_item i WHERE i.order_id = o.id) AS item_count
    FROM orders o WHERE ${where} ORDER BY o.id DESC`).all()
    .map((r) => ({
      id: r.id, number: r.number, customer: r.customer, status: r.status,
      statusLabel: statusLabel(r.status),
      readonly: statusInfo(r.status).readonly,
      total: r.total, createdAt: r.created_at, itemCount: r.item_count,
      archivedAt: r.archived_at, archivedBy: r.archived_by, archiveReason: r.archive_reason,
    }));
}

/**
 * Перенести заказ в архив.
 *
 * Заказ НЕ удаляется: в позициях лежат схемы окон, и восстановить их будет
 * неоткуда. Он просто пропадает из рабочего списка и появляется в архиве.
 *
 * @returns {boolean} true, если заказ был и его перенесли
 */
export function archiveOrder(db, orderId, { actor = null, reason = null } = {}) {
  const res = db.prepare(`UPDATE orders
       SET archived_at = ?, archived_by = ?, archive_reason = ?, updated_at = ?
     WHERE id = ? AND archived_at IS NULL`)
    .run(new Date().toISOString(), actor, reason, new Date().toISOString(), orderId);
  return res.changes > 0;
}

/** Вернуть заказ из архива в работу. */
export function restoreOrder(db, orderId) {
  const res = db.prepare(`UPDATE orders
       SET archived_at = NULL, archived_by = NULL, archive_reason = NULL, updated_at = ?
     WHERE id = ? AND archived_at IS NOT NULL`)
    .run(new Date().toISOString(), orderId);
  return res.changes > 0;
}

export function nextOrderNumber(db) {
  const row = db.prepare("SELECT number FROM orders WHERE number LIKE 'OP-%' ORDER BY number DESC LIMIT 1").get();
  const last = row ? Number(row.number.slice(3)) : 0;
  return `OP-${String(last + 1).padStart(6, '0')}`;
}

// ─── Табличные части заказа (блок 6) ─────────────────────────────────

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Проверить разделы; при ошибке бросает 400 с понятным текстом. */
export function validateOrderSections(s) {
  const bad = (msg) => { throw Object.assign(new Error(msg), { status: 400, code: 'bad_section' }); };
  if (s.deliveryState !== undefined && !DELIVERY_STATES.includes(s.deliveryState)) {
    bad(`неизвестное состояние доставки "${s.deliveryState}"`);
  }
  for (const [i, p] of (s.planning ?? []).entries()) {
    if (!ISO_DATE.test(p.date ?? '') || Number.isNaN(Date.parse(p.date))) bad(`план, строка ${i + 1}: дата должна быть YYYY-MM-DD`);
    if (!Number.isInteger(p.power ?? 1) || (p.power ?? 1) < 1) bad(`план, строка ${i + 1}: мощность — целое ≥ 1`);
  }
  for (const [i, c] of (s.contacts ?? []).entries()) {
    if (!c.kind || !String(c.kind).trim()) bad(`контакт, строка ${i + 1}: не указан вид`);
    if (!c.value || !String(c.value).trim()) bad(`контакт, строка ${i + 1}: пустое значение`);
  }
  for (const [i, e] of (s.extraFields ?? []).entries()) {
    if (!e.property || !String(e.property).trim()) bad(`доп. свойство, строка ${i + 1}: не указано имя`);
  }
  for (const [i, l] of (s.links ?? []).entries()) {
    if (!l || !String(l).trim()) bad(`связь, строка ${i + 1}: пустой номер`);
  }
  for (const [i, r] of (s.related ?? []).entries()) {
    if (!r || !String(r.number ?? '').trim()) bad(`связанный заказ, строка ${i + 1}: пустой номер`);
  }
  for (const [i, c] of (s.composition ?? []).entries()) {
    if (!c || !String(c.item ?? '').trim()) bad(`состав, строка ${i + 1}: не указана позиция`);
    const q = c.quantity ?? 1;
    if (typeof q !== 'number' || !Number.isFinite(q) || q <= 0) bad(`состав, строка ${i + 1}: количество должно быть > 0`);
  }
}

/**
 * Записать табличные части заказа. Каждый раздел, переданный в `s`, полностью
 * заменяет прежний; не переданные разделы не трогаются. Атомарно.
 */
export function setOrderSections(db, orderId, s) {
  validateOrderSections(s);
  return tx(db, () => {
    if (s.deliveryState !== undefined) {
      db.prepare('UPDATE orders SET delivery_state = ?, updated_at = ? WHERE id = ?')
        .run(s.deliveryState, new Date().toISOString(), orderId);
    }
    if (s.approval !== undefined) db.prepare('UPDATE orders SET approval = ? WHERE id = ?').run(s.approval ? 1 : 0, orderId);
    if (s.difficult !== undefined) db.prepare('UPDATE orders SET difficult = ? WHERE id = ?').run(s.difficult ? 1 : 0, orderId);
    if (s.planning !== undefined) {
      db.prepare('DELETE FROM order_planning WHERE order_id = ?').run(orderId);
      for (const p of s.planning) {
        db.prepare('INSERT INTO order_planning (order_id, plan_date, item_ref, power) VALUES (?,?,?,?)')
          .run(orderId, p.date, p.itemRef ?? null, p.power ?? 1);
      }
    }
    if (s.contacts !== undefined) {
      db.prepare('DELETE FROM order_contact WHERE order_id = ?').run(orderId);
      for (const c of s.contacts) {
        db.prepare('INSERT INTO order_contact (order_id, kind, value) VALUES (?,?,?)').run(orderId, c.kind.trim(), c.value.trim());
      }
    }
    if (s.extraFields !== undefined) {
      db.prepare('DELETE FROM order_extra_field WHERE order_id = ?').run(orderId);
      for (const e of s.extraFields) {
        db.prepare('INSERT INTO order_extra_field (order_id, property, value) VALUES (?,?,?)')
          .run(orderId, e.property.trim(), e.value ?? null);
      }
    }
    if (s.links !== undefined) {
      db.prepare('DELETE FROM order_link WHERE order_id = ?').run(orderId);
      for (const l of s.links) db.prepare('INSERT INTO order_link (order_id, linked_number) VALUES (?,?)').run(orderId, String(l).trim());
    }
    if (s.related !== undefined) {
      db.prepare('DELETE FROM order_related WHERE order_id = ?').run(orderId);
      for (const r of s.related) {
        db.prepare('INSERT INTO order_related (order_id, number, note) VALUES (?,?,?)')
          .run(orderId, String(r.number).trim(), r.note ?? null);
      }
    }
    if (s.composition !== undefined) {
      db.prepare('DELETE FROM order_composition WHERE order_id = ?').run(orderId);
      for (const c of s.composition) {
        db.prepare('INSERT INTO order_composition (order_id, item, quantity, note) VALUES (?,?,?,?)')
          .run(orderId, String(c.item).trim(), c.quantity ?? 1, c.note ?? null);
      }
    }
    return orderId;
  });
}

// ─── Журнал изменений (блок 12.4) ────────────────────────────────────

/** Записать событие. Ошибки журнала не должны ломать основную операцию. */
export function writeAudit(db, { actor = 'anonymous', action, entity = null, entityId = null, details = null }) {
  try {
    db.prepare('INSERT INTO audit_log (at, actor, action, entity, entity_id, details) VALUES (?,?,?,?,?,?)')
      .run(new Date().toISOString(), String(actor), action, entity, entityId == null ? null : String(entityId),
        details === null ? null : JSON.stringify(details));
  } catch (e) {
    console.error('[audit] не записано:', e.message);
  }
}

/** Последние события, новые сверху. */
export function listAudit(db, { limit = 100, entity = null, entityId = null } = {}) {
  const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const where = [];
  const args = [];
  if (entity) { where.push('entity = ?'); args.push(entity); }
  if (entityId != null) { where.push('entity_id = ?'); args.push(String(entityId)); }
  const sql = `SELECT id, at, actor, action, entity, entity_id, details FROM audit_log
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`;
  return db.prepare(sql).all(...args, n).map((r) => ({
    id: r.id, at: r.at, actor: r.actor, action: r.action, entity: r.entity,
    entityId: r.entity_id, details: r.details ? JSON.parse(r.details) : null,
  }));
}

// ─── Спецификации элементов уровня типа (spec_rules) ──────────────────

/**
 * Области действия правила спецификации.
 *
 * Порядок в списке — от узкой к широкой: интерфейс показывает его как есть,
 * а расчёт применяет слои в обратном порядке, чтобы широкое правило было
 * главнее узкого. Уровни 'element' и 'product' живут в схеме изделия и в
 * этой таблице не хранятся — они перечислены для полноты и для интерфейса.
 */
export const SPEC_SCOPES = ['element', 'product', 'order', 'new', 'all'];

/** Области, которые хранятся в базе. */
export const SPEC_DB_SCOPES = ['order', 'new', 'all'];

/** Привести строку БД к виду, с которым работает движок и интерфейс. */
function specRuleFromRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    elmType: r.elm_type,
    nom: r.nom ?? null,
    materialId: r.material_id,
    name: r.name,
    article: r.article,
    unit: r.unit,
    priceCents: r.price_cents,
    rule: r.rule,
    factor: r.factor,
    stepMm: r.step_mm,
    formula: r.formula,
    note: r.note,
    scope: r.scope ?? 'all',
    orderId: r.order_id ?? null,
    // Сторона детали: 'Лев', 'Верх', 'Прав', 'Низ'. NULL — правило действует
    // на все стороны этой марки (так работали правила до появления сторон).
    pos: r.pos ?? null,
    // Система, к которой относится правило. NULL — старое глобальное правило
    // (действует во всех системах); после миграции 034 таких не остаётся.
    systemId: r.system_id ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/**
 * Все правила спецификаций; можно сузить до типа элемента, области, заказа
 * и системы.
 *
 * Если задана система, возвращаются правила этой системы и старые глобальные
 * (system_id IS NULL) — они действуют во всех системах. Для переноса системы
 * нужны только её собственные правила: includeGlobal: false.
 */
export function listSpecRules(db, {
  elmType = null, nom = null, scope = null, orderId = null,
  systemId = null, includeGlobal = true,
} = {}) {
  const where = [];
  const args = [];
  if (elmType) { where.push('elm_type = ?'); args.push(elmType); }
  if (nom !== null && nom !== undefined) { where.push('nom IS ?'); args.push(nom); }
  if (scope) { where.push('scope = ?'); args.push(scope); }
  if (orderId !== null && orderId !== undefined) { where.push('order_id = ?'); args.push(orderId); }
  if (systemId !== null && systemId !== undefined && systemId !== '') {
    where.push(includeGlobal ? '(system_id = ? OR system_id IS NULL)' : 'system_id = ?');
    args.push(systemId);
  }
  const sql = `SELECT * FROM spec_rules
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY system_id, elm_type, nom, id`;
  return db.prepare(sql).all(...args).map(specRuleFromRow);
}

/**
 * Действует ли правило на изделие этой системы.
 *
 * Старое правило без системы (system_id IS NULL) действует везде — так оно
 * работало до появления систем. Правило с системой — только в своей системе:
 * спецификации элементов у систем разные, даже если материал общий.
 */
export function specRuleAppliesToSystem(rule, systemId) {
  if (!rule) return false;
  if (!systemId) return true; // контекст системы не задан — не сужаем
  return (rule.systemId ?? null) === null || rule.systemId === systemId;
}

/**
 * Правила, действующие на изделие конкретного заказа.
 *
 * Собирает два глобальных уровня и уровень заказа, раскладывая их от самого
 * широкого к самому узкому: так расчёт берёт первое совпадение по материалу
 * и широкое правило оказывается главнее.
 *
 * Уровень 'new' действует только на заказы, созданные после самого правила:
 * «пробрасывается в новые заказы, старые не трогает». Если заказ неизвестен
 * (изделие только собирается), считаем его новым.
 *
 * @param {Object} db
 * @param {{id?:number, createdAt?:string}|null} orderCtx
 * @param {string|null} [systemId] — система изделия: правила других систем
 *   в расчёт не попадают
 * @returns {Array} правила в порядке от широкого к узкому
 */
export function listSpecRulesForOrder(db, orderCtx = null, systemId = null) {
  // Берём правила базы и отбираем те, что действуют на этот заказ и систему.
  // Отбор — в specRuleAppliesToOrder и specRuleAppliesToSystem: там же ими
  // пользуется интерфейс, и расчёт с показом не могут разойтись.
  const all = listSpecRules(db, systemId ? { systemId } : {})
    .filter((r) => specRuleAppliesToOrder(r, orderCtx) && specRuleAppliesToSystem(r, systemId));
  // Порядок от широкого к узкому: 'all' → 'new' → 'order'. Расчёт берёт
  // первое совпадение по материалу, поэтому широкое правило главнее.
  const rank = { all: 0, new: 1, order: 2 };
  return all.sort((a, b) => (rank[a.scope] ?? 0) - (rank[b.scope] ?? 0));
}

/**
 * Действует ли правило на изделие конкретного заказа.
 *
 * Нужно интерфейсу: без этой проверки правило «новые заказы» показывалось бы
 * и в старом заказе, где в расчёт оно не попадает, — пользователь думал бы,
 * что материал действует.
 *
 * @param {Object} rule
 * @param {{id?:number|null, createdAt?:string|null}|null} orderCtx
 */
export function specRuleAppliesToOrder(rule, orderCtx) {
  if (!rule) return false;
  switch (rule.scope ?? 'all') {
    case 'all':
      return true;
    case 'order':
      // Заказ ещё не сохранён — привязать правило не к чему
      return orderCtx?.id != null && rule.orderId === orderCtx.id;
    case 'new':
      // Изделие только собирается — оно и есть новый заказ
      if (!orderCtx?.createdAt) return true;
      return String(orderCtx.createdAt) >= String(rule.createdAt);
    default:
      // element и product живут в схеме, в базе их быть не должно
      return false;
  }
}

/** Одно правило по id. */
export function getSpecRule(db, id) {
  return specRuleFromRow(db.prepare('SELECT * FROM spec_rules WHERE id = ?').get(id));
}

let specRuleSeq = 0;
/** Стороны детали, к которым можно привязать спецификацию. */
export const SPEC_RULE_SIDES = ['Лев', 'Верх', 'Прав', 'Низ'];

/**
 * Сторона правила: только известные стороны, всё остальное — «все стороны».
 *
 * Пустое значение храним как NULL: так старые правила и правила «на все
 * стороны» выглядят одинаково, и уникальный индекс не плодит дубли.
 */
export function normalizeSpecRulePos(pos) {
  const raw = String(pos ?? '').trim();
  if (!raw) return null;
  const exact = SPEC_RULE_SIDES.find((s) => s === raw);
  if (exact) return exact;
  // Штапик на стороне импоста приходит как «ИмпостПрав»: сторона — «Прав».
  const m = /^Импост(.+)$/.exec(raw);
  return m && SPEC_RULE_SIDES.includes(m[1]) ? m[1] : null;
}

function nextSpecRuleId() {
  specRuleSeq += 1;
  return 'sr-' + Date.now().toString(36) + '-' + specRuleSeq.toString(36);
}

/**
 * Добавить правило. Цена и название копируются из базы материалов на момент
 * создания: если материал потом уберут или переименуют, спецификация в уже
 * сохранённых заказах не должна рассыпаться.
 */
export function createSpecRule(db, rule) {
  const now = new Date().toISOString();
  const id = rule.id || nextSpecRuleId();
  const scope = SPEC_DB_SCOPES.includes(rule.scope) ? rule.scope : 'all';
  const orderId = scope === 'order' ? (rule.orderId ?? null) : null;
  // Система: явно переданная, иначе — система элемента (nom), иначе система
  // добавляемого материала, иначе система по умолчанию. Правило без системы
  // не переносилось бы вместе с системой и действовало бы во всех сразу.
  const systemId = rule.systemId != null && rule.systemId !== ''
    ? String(rule.systemId)
    : inferSpecRuleSystem(db, rule.nom ?? null, rule.materialId ?? null);
  // Сторона: пусто — правило на все стороны марки, как раньше.
  const pos = normalizeSpecRulePos(rule.pos);
  db.prepare(`INSERT INTO spec_rules
    (id, elm_type, nom, material_id, name, article, unit, price_cents,
     rule, factor, step_mm, formula, note, scope, order_id, system_id, pos,
     created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, rule.elmType, rule.nom ?? null, rule.materialId,
      rule.name ?? '', rule.article ?? '', rule.unit ?? 'pcs',
      Math.round(Number(rule.priceCents) || 0),
      rule.rule ?? 'length', Number(rule.factor) || 1, Number(rule.stepMm) || 300,
      rule.formula ?? '', rule.note ?? '', scope, orderId, systemId, pos, now, now);
  return getSpecRule(db, id);
}

/**
 * Система правила по элементу или материалу.
 *
 * Система элемента (`nom`) точнее: у разных систем свои профили, а один
 * уплотнитель или крепёж может стоять в нескольких. Поэтому сначала ищем
 * систему марки, потом — материала, и только потом берём систему по
 * умолчанию (порядок как у систем в базе).
 */
function inferSpecRuleSystem(db, nom, materialId) {
  const pick = (itemId) => (itemId
    ? db.prepare('SELECT system_id FROM system_items WHERE item_id = ? ORDER BY system_id LIMIT 1').get(itemId)?.system_id
    : null);
  return pick(nom) ?? pick(materialId)
    ?? db.prepare('SELECT id FROM systems ORDER BY sorting, id LIMIT 1').get()?.id
    ?? null;
}

/** Изменить правило. */
export function updateSpecRule(db, id, patch) {
  const cur = getSpecRule(db, id);
  if (!cur) return null;
  const next = { ...cur, ...patch };
  const scope = SPEC_DB_SCOPES.includes(next.scope) ? next.scope : 'all';
  const orderId = scope === 'order' ? (next.orderId ?? null) : null;
  const systemId = next.systemId != null && next.systemId !== '' ? String(next.systemId) : null;
  const pos = normalizeSpecRulePos(next.pos);
  db.prepare(`UPDATE spec_rules SET
      elm_type = ?, nom = ?, material_id = ?, name = ?, article = ?, unit = ?,
      price_cents = ?, rule = ?, factor = ?, step_mm = ?, formula = ?, note = ?,
      scope = ?, order_id = ?, system_id = ?, pos = ?, updated_at = ?
    WHERE id = ?`)
    .run(next.elmType, next.nom ?? null, next.materialId, next.name ?? '', next.article ?? '',
      next.unit ?? 'pcs', Math.round(Number(next.priceCents) || 0),
      next.rule ?? 'length', Number(next.factor) || 1, Number(next.stepMm) || 300,
      next.formula ?? '', next.note ?? '', scope, orderId, systemId, pos, new Date().toISOString(), id);
  return getSpecRule(db, id);
}

/** Удалить правило. Возвращает true, если строка была. */
export function deleteSpecRule(db, id) {
  return db.prepare('DELETE FROM spec_rules WHERE id = ?').run(id).changes > 0;
}
