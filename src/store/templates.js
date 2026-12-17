/**
 * База шаблонов изделий.
 *
 * Шаблон — сохранённое в конструкторе готовое окно: схема, система, цвета и
 * настройки конструктива в одной полезной нагрузке (`payload_json`). Из
 * конструктора шаблон можно сохранить кнопкой «Сохранить как шаблон», а потом
 * открыть базу шаблонов и вставить сохранённое изделие в новое окно.
 *
 * В отдельных колонках — только то, по чему шаблоны показываются в списке:
 * название, система и габарит. Всё остальное живёт в JSON: набор полей
 * изделия меняется вместе с конструктором, и колонки пришлось бы мигрировать
 * на каждое новое поле.
 */

import { newUid } from './uids.js';

/** Максимальный размер полезной нагрузки: схема изделия — это десятки КБ. */
const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;

/** Обрезать название шаблона до разумной длины. */
function cleanName(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

/**
 * Проверить и нормализовать полезную нагрузку шаблона.
 *
 * Требуем схему конструктора: шаблон без схемы нечего вставлять в изделие.
 * Служебные поля изделия (название позиции, скидка, наценка) не сохраняем —
 * это свойства заказа, а не шаблона.
 *
 * @returns {{ok: true, payload: object} | {ok: false, error: string}}
 */
export function normalizeTemplatePayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'в шаблоне нет данных изделия' };
  }
  const schema = raw.schema;
  if (!schema || typeof schema !== 'object' || !Array.isArray(schema.constructions) || !schema.constructions.length) {
    return { ok: false, error: 'в шаблоне нет схемы изделия — соберите окно и повторите' };
  }
  let text;
  try {
    text = JSON.stringify(raw);
  } catch {
    return { ok: false, error: 'данные изделия не удалось сохранить — схема содержит недопустимые значения' };
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_PAYLOAD_BYTES) {
    return { ok: false, error: 'изделие слишком сложное для шаблона (свыше 4 МБ)' };
  }
  // Копия без свойств заказа: шаблон переиспользуют в других заказах.
  const payload = JSON.parse(text);
  delete payload.name;
  delete payload.discount;
  delete payload.markup;
  return { ok: true, payload };
}

/** Строка таблицы → объект шаблона для списка. */
function rowToTemplate(row) {
  return {
    id: row.id,
    uid: row.uid,
    name: row.name,
    system: row.system_id ?? null,
    width: row.width ? Math.round(row.width) : 0,
    height: row.height ? Math.round(row.height) : 0,
    createdBy: row.created_by ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Миниатюра для списка: только то, что нужно нарисовать эскиз.
 *
 * Полную полезную нагрузку в список не отдаём — она нужна при вставке. Но
 * без схемы эскиз не построить, поэтому в списке едет компактный набор:
 * схема, ширины профилей и цвета. Панели/сетка/заполнения — расчётные поля,
 * для рисунка они не нужны.
 */
function previewOf(payload) {
  const p = payload || {};
  if (!p.schema || typeof p.schema !== 'object') return null;
  return {
    schema: p.schema,
    constructive: p.constructive ?? null,
    colors: p.colors ?? null,
  };
}

/**
 * Список шаблонов: свежие сверху.
 *
 * С полезной нагрузкой не отдаём — только миниатюру (`preview`) и данные для
 * подписи. Полный шаблон читается отдельным запросом при вставке.
 */
export function listTemplates(db) {
  let rows;
  try {
    rows = db.prepare('SELECT * FROM templates ORDER BY updated_at DESC, id DESC').all();
  } catch {
    // Таблицы ещё нет (старая база без миграции) — пустая база шаблонов.
    return [];
  }
  return rows.map((row) => {
    let payload = null;
    try { payload = JSON.parse(row.payload_json || '{}'); } catch { payload = null; }
    return { ...rowToTemplate(row), preview: previewOf(payload) };
  });
}

/** Один шаблон целиком, вместе с полезной нагрузкой. */
export function getTemplate(db, idOrUid) {
  const key = String(idOrUid ?? '').trim();
  if (!key) return null;
  let row = null;
  try {
    row = /^\d+$/.test(key)
      ? db.prepare('SELECT * FROM templates WHERE id = ?').get(Number(key))
      : db.prepare('SELECT * FROM templates WHERE uid = ?').get(key);
  } catch {
    return null;
  }
  if (!row) return null;
  let payload = {};
  try { payload = JSON.parse(row.payload_json || '{}'); } catch { payload = {}; }
  return { ...rowToTemplate(row), payload };
}

/**
 * Сохранить новое изделие как шаблон.
 *
 * @returns {{ok:true, template:object} | {ok:false, error:string}}
 */
export function createTemplate(db, data = {}) {
  const name = cleanName(data.name);
  if (!name) return { ok: false, error: 'укажите название шаблона' };
  const norm = normalizeTemplatePayload(data.payload);
  if (!norm.ok) return { ok: false, error: norm.error };
  const payload = norm.payload;
  const now = new Date().toISOString();
  const systemId = typeof payload.system === 'string' && payload.system.trim()
    ? payload.system.trim()
    : (typeof data.system === 'string' && data.system.trim() ? data.system.trim() : null);
  const width = Number(payload.width ?? data.width) || 0;
  const height = Number(payload.height ?? data.height) || 0;
  const uid = newUid();
  const info = db.prepare(`INSERT INTO templates
      (uid, name, system_id, width, height, payload_json, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(uid, name, systemId, width, height, JSON.stringify(payload),
      data.actor ? String(data.actor).slice(0, 64) : null, now, now);
  return { ok: true, template: getTemplate(db, Number(info.lastInsertRowid)) };
}

/**
 * Переименовать шаблон и/или заменить его содержимое текущим изделием.
 *
 * @returns {{ok:true, template:object} | {ok:false, error:string}}
 */
export function updateTemplate(db, idOrUid, data = {}) {
  const current = getTemplate(db, idOrUid);
  if (!current) return { ok: false, error: 'шаблон не найден' };
  const patch = {};
  if (data.name !== undefined) {
    const name = cleanName(data.name);
    if (!name) return { ok: false, error: 'укажите название шаблона' };
    patch.name = name;
  }
  let payload = current.payload;
  if (data.payload !== undefined) {
    const norm = normalizeTemplatePayload(data.payload);
    if (!norm.ok) return { ok: false, error: norm.error };
    payload = norm.payload;
    patch.payload_json = JSON.stringify(payload);
    patch.system_id = typeof payload.system === 'string' && payload.system.trim()
      ? payload.system.trim()
      : null;
    patch.width = Number(payload.width) || 0;
    patch.height = Number(payload.height) || 0;
  }
  const fields = Object.keys(patch);
  if (!fields.length) return { ok: true, template: current };
  fields.push('updated_at');
  patch.updated_at = new Date().toISOString();
  db.prepare(`UPDATE templates SET ${fields.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`)
    .run(...fields.map((f) => patch[f]), current.id);
  return { ok: true, template: getTemplate(db, current.id) };
}

/** Удалить шаблон. */
export function deleteTemplate(db, idOrUid) {
  const current = getTemplate(db, idOrUid);
  if (!current) return { ok: false, error: 'шаблон не найден' };
  db.prepare('DELETE FROM templates WHERE id = ?').run(current.id);
  return { ok: true, id: current.id, name: current.name };
}