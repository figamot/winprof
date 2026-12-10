/**
 * Загрузка данных построителя из базы номенклатуры материалов.
 *
 * Прежде модуль читал справочники MDM (cat_nom, cat_furns, cat_inserts,
 * cat_production_params). Эти таблицы удалены, всё нужное перенесено в
 * mat_items / mat_values, поэтому здесь остались только функции,
 * работающие с новой базой.
 */

import * as mat from './materials.js';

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
