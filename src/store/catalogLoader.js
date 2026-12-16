/**
 * Загрузка данных построителя из базы номенклатуры материалов.
 *
 * Прежде модуль читал справочники MDM (cat_nom, cat_furns, cat_inserts,
 * cat_production_params). Эти таблицы удалены, всё нужное перенесено в
 * mat_items / mat_values, поэтому здесь остались только функции,
 * работающие с новой базой.
 */

import * as mat from './materials.js';
import { getSystem } from './systems.js';

/** Профильная система по умолчанию: параметры деревянной системы ОДА. */
export const DEFAULT_PROFILE_SYSTEM = {
  id: 'oda-13-30',
  name: 'ОДА 13/30',
  frameWidth: 66,
  sashWidth: 81,
  mullionWidth: 80,
  beadWidth: 40,
  frameRebate: 68,
  sashRebate: 68,
  gap: 3,
  mullionGap: 3,
  minWidth: 300,
  minHeight: 300,
  maxSashWeight: 120,
};

/**
 * Профильная система из справочника конструктора (systems + constructive_settings).
 *
 * ProfileSystem для geometry.js хранит ширины профилей отдельными полями, а в
 * новой модели они лежат ключами конструктива (`frame`, `sash`, `impost`,
 * `shtapik`, `frameInner`, `sashGlassInset`). Собираем объект из них, чтобы
 * расчёт в системе из нового справочника шёл по её настройкам, а не по
 * встроенным дефолтам. Чего в настройках нет — берём из DEFAULT_PROFILE_SYSTEM.
 *
 * @param {object} db
 * @param {string} key — id, code или название системы
 * @returns {Object|null}
 */
function loadSystemFromSettings(db, key) {
  if (!key) return null;
  let sys;
  try { sys = getSystem(db, key); } catch { sys = null; }
  if (!sys) return null;

  const c = {};
  try {
    // Таблица могла быть создана до появления систем (без system_id) — тогда
    // настройки одни на всех, это и есть система по умолчанию.
    const cols = db.prepare('PRAGMA table_info(constructive_settings)').all().map((r) => r.name);
    const rows = cols.includes('system_id')
      ? db.prepare('SELECT key, value FROM constructive_settings WHERE system_id = ?').all(sys.id)
      : db.prepare('SELECT key, value FROM constructive_settings').all();
    for (const r of rows) {
      const n = Number(r.value);
      if (Number.isFinite(n)) c[r.key] = n;
    }
  } catch { /* настроек нет — остаются дефолты движка */ }

  const base = DEFAULT_PROFILE_SYSTEM;
  const num = (k, def) => (Number.isFinite(c[k]) ? c[k] : def);
  return {
    ...base,
    id: sys.id,
    name: sys.name ?? base.name,
    frameWidth: num('frame', base.frameWidth),
    sashWidth: num('sash', base.sashWidth),
    mullionWidth: num('impost', base.mullionWidth),
    beadWidth: num('shtapik', base.beadWidth),
    frameRebate: num('frameInner', base.frameRebate),
    sashRebate: num('sashGlassInset', base.sashRebate),
    // glazingGap в конструктиве — нахлёст створки (бывает отрицательным),
    // а в старой геометрии gap — зазор; отрицательный туда не переносим.
    gap: c.glazingGap > 0 ? c.glazingGap : base.gap,
    minWidth: sys.minWidth > 0 ? sys.minWidth : base.minWidth,
    minHeight: sys.minHeight > 0 ? sys.minHeight : base.minHeight,
    maxSashWeight: sys.maxSashWeight > 0 ? sys.maxSashWeight : base.maxSashWeight,
  };
}

/**
 * Загрузить профильную систему.
 *
 * Справочник cat.production_params удалён: отдельного каталога профильных
 * систем больше нет. Геометрия изделия задаётся конструктивом
 * (constructive_settings), а не справочником.
 *
 * Но идентификатор системы всё ещё приходит от клиента, и неизвестный
 * идентификатор должен давать понятную ошибку, а не тихо считаться по
 * умолчанию. Поэтому система по умолчанию отдаётся только для известных
 * идентификаторов (или пустого), иначе — null.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} [systemId]
 * @returns {Object|null} ProfileSystem для geometry.js
 */
export function loadProfileSystemFromDb(db, systemId) {
  const key = String(systemId ?? '').trim();

  // Своя таблица profile_system остаётся — если там есть запись, берём её
  try {
    const row = db.prepare('SELECT * FROM profile_system WHERE id = ? OR name = ? LIMIT 1')
      .get(key, key);
    if (row) {
      return {
        ...DEFAULT_PROFILE_SYSTEM,
        id: row.id ?? DEFAULT_PROFILE_SYSTEM.id,
        name: row.name ?? DEFAULT_PROFILE_SYSTEM.name,
        frameWidth: row.frame_width ?? DEFAULT_PROFILE_SYSTEM.frameWidth,
        sashWidth: row.sash_width ?? DEFAULT_PROFILE_SYSTEM.sashWidth,
        mullionWidth: row.mullion_width ?? DEFAULT_PROFILE_SYSTEM.mullionWidth,
        beadWidth: row.bead_width ?? DEFAULT_PROFILE_SYSTEM.beadWidth,
        frameRebate: row.frame_rebate ?? DEFAULT_PROFILE_SYSTEM.frameRebate,
        sashRebate: row.sash_rebate ?? DEFAULT_PROFILE_SYSTEM.sashRebate,
        gap: row.gap ?? DEFAULT_PROFILE_SYSTEM.gap,
        minWidth: row.min_width ?? DEFAULT_PROFILE_SYSTEM.minWidth,
        minHeight: row.min_height ?? DEFAULT_PROFILE_SYSTEM.minHeight,
        maxSashWeight: row.max_sash_weight ?? DEFAULT_PROFILE_SYSTEM.maxSashWeight,
        _raw: row,
      };
    }
  } catch { /* таблицы может не быть — идём дальше */ }

  // Системы из справочника конструктора. Для них нет записи в profile_system:
  // ширины профилей и фальцы лежат в constructive_settings, а сама система —
  // в systems. Без этой ветки любое изделие в системе, заведённой в новом
  // справочнике (копия ОДА, ПВХ, RED MAX…), не сохранялось: расчёт отвечал
  // «профильная система ... не найдена», хотя конструктор с ней работал.
  const fromSystems = loadSystemFromSettings(db, key);
  if (fromSystems) return fromSystems;

  // Система по умолчанию — для пустого идентификатора и для известных
  // обозначений деревянной системы ОДА, с которой работает конструктор.
  const known = new Set([
    '', DEFAULT_PROFILE_SYSTEM.id, DEFAULT_PROFILE_SYSTEM.name,
    'oda-13-30', 'ОДА 13/30', 'ОДА 13-30', 'oda',
  ]);
  if (known.has(key) || known.has(key.toLowerCase())) {
    return { ...DEFAULT_PROFILE_SYSTEM, id: key || DEFAULT_PROFILE_SYSTEM.id };
  }

  // Неизвестная система — пусть вызывающий вернёт понятную ошибку
  return null;
}

/**
 * Загрузить материалы группы как карточки для спецификации.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} groupId — mg-profiles | mg-hardware | mg-glazing | mg-colors
 * @param {number} [limit]
 * @returns {Array<Object>} карточки с расшифрованными значениями характеристик
 */
export function loadMaterialsByGroup(db, groupId, limit = 500) {
  const items = mat.listItems(db, { group: groupId, limit });
  return items.map((it) => {
    const out = {
      ref: it.legacy_ref || it.id,
      id: it.code || it.id,
      name: it.name,
      priceCents: it.price_cents,
      unit: it.unit_name || '',
      legacyClass: it.legacy_class || '',
    };
    for (const v of it.values ?? []) {
      out[v.attr_code] = v.value_num ?? v.value_text ?? (v.value_bool ? 1 : 0);
    }
    return out;
  });
}

/** Каталог профилей для спецификации: ref → карточка. */
export function buildProfileCatalog(db) {
  const out = {};
  for (const it of loadMaterialsByGroup(db, 'mg-profiles', 10000)) {
    out[it.ref] = {
      id: it.ref,
      name: it.name,
      article: it.id || '',
      priceCents: it.priceCents,
      pricePerMeter: it.priceCents ?? 0,
      weightPerMeter: Number(it.plotnost) || 0,
      elmType: it.vid_profilya || '',
    };
  }
  return out;
}

/** Каталог фурнитуры для спецификации: ref → карточка. */
export function buildHardwareCatalog(db) {
  const out = {};
  for (const it of loadMaterialsByGroup(db, 'mg-hardware', 10000)) {
    out[it.ref] = {
      id: it.ref,
      name: it.name,
      article: it.id || '',
      priceCents: it.priceCents,
      pricePerItem: it.priceCents ?? 0,
    };
  }
  return out;
}

/** Каталог заполнений для спецификации: ref → карточка. */
export function buildGlazingCatalog(db) {
  const out = {};
  for (const it of loadMaterialsByGroup(db, 'mg-glazing', 10000)) {
    out[it.ref] = {
      id: it.ref,
      name: it.name,
      article: it.id || '',
      priceCents: it.priceCents,
      pricePerM2: it.priceCents ?? 0,
      weightPerM2: 0,
    };
  }
  return out;
}

/** Каталог цветов. */
export function loadColors(db) {
  return loadMaterialsByGroup(db, 'mg-colors', 500);
}

/**
 * Построить полный каталог для спецификации из базы материалов.
 * @returns {{profiles: Object, hardware: Object, glazing: Object}}
 */
export function buildCatalogFromDb(db) {
  return {
    profiles: buildProfileCatalog(db),
    hardware: buildHardwareCatalog(db),
    glazing: buildGlazingCatalog(db),
  };
}

/**
 * Разобрать цену из формата референса (оставлено для совместимости:
 * на него могут ссылаться импортёры прайсов).
 */
export function parsePrice(raw) {
  if (!raw) return null;
  let obj = raw;
  if (typeof raw === 'string') { try { obj = JSON.parse(raw); } catch { return null; } }
  if (!obj || typeof obj !== 'object') return null;
  let best = null;
  for (const byKey of Object.values(obj)) {
    if (!byKey || typeof byKey !== 'object') continue;
    for (const list of Object.values(byKey)) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const p = Number(item?.price);
        if (!Number.isFinite(p) || p <= 0) continue;
        const d = Date.parse(item?.date || 0) || 0;
        if (!best || d > best.date) best = { price: p, date: d };
      }
    }
  }
  if (!best) return null;
  return Math.round(best.price * 100);
}
