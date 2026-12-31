/**
 * HTTP API «ОкнаПрофи» на встроенном node:http. Без внешних зависимостей.
 *
 *   GET  /api/health
 *   GET  /api/catalog                      -> { profileSystems, profiles, hardware, glazing }
 *   POST /api/catalog/import               <- демо-каталог (тело как seed/demo-catalog.json)
 *   GET  /api/orders
 *   POST /api/orders                       <- { customer, note, items: [{ productId|def, quantity }] }
 *   GET  /api/orders/:number
 *   POST /api/calc                         <- { product: {...} } -> спецификация без сохранения
 */

import http from 'node:http';
import { gzipSync, gunzipSync } from 'node:zlib';
import { URL } from 'node:url';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize } from 'node:path';
import { computeGeometry } from '../core/geometry.js';
import { buildSpecification } from '../core/specification.js';
import { buildElementSpecLines, unitLabel } from '../core/elementSpec.js';
import {
  expandFurnSpec, checkOpenTunes, checkSashLimits, isFurnError,
} from '../core/furniture.js';
import {
  resolveFurnPreset, listFurnPresets, listFurnNodes, getFurnSetDetail,
  createFurnRow, updateFurnRow, deleteFurnRow, deleteFurnPlace, setPresetSet, setPresetLimits,
  listFurnParts, furnStats,
  createFurnRestriction, updateFurnRestriction, deleteFurnRestriction,
  previewFurnSpec, FURN_SIDE_LABELS,
  createFurnFolder, createFurnSet, createFurnPreset, moveFurnNode, deleteFurnNode,
} from '../store/furniture.js';
import { aggregateSpecLines, aggregateOrderSpec } from '../core/specAggregate.js';
import { fromCents, sumCents, applyPercent, roundToStep } from '../core/money.js';
import { renderElevationSvg } from '../render/svg.js';
import { renderProposalPdf, renderSpecificationPdf, renderGlassSpecificationPdf } from '../print/documents.js';
import { renderFrameReportPdf } from '../print/frameReport.js';
import { renderOrderCsv } from '../print/csv.js';
import { parsePriceList } from '../import/priceList.js';
import * as store from '../store/db.js';
import { looksLikeUid } from '../store/uids.js';
import { writeAudit } from '../store/db.js';
import * as mat from '../store/materials.js';
import {
  addPhoto, deletePhoto, getPhoto, listPhotos, makePhotoPrimary,
  PHOTO_MAX_BYTES, PHOTO_MAX_PER_ITEM, countAllPhotos,
} from '../store/photos.js';
import * as colors from '../store/colors.js';
import { loadVisualizationElements, listVisualizationElements, resetVisualizationCache } from '../render/visualization.js';
import { loadProfileSystemFromDb } from '../store/catalogLoader.js';
import {
  buildGeometry, contourOpenings, effectiveFurn, effectiveHandle, effectiveFixRuch, setConstructive,
  removedSet,
  KIND_SASH,
  attachmentsBounds, sizeOptions, setSizeOptions,
  setCornerOptions, cornerOptions,
  setOnlayOutlineOptions,
} from '../core/schemaBuilder.js';
import { applyConstructiveFromDb } from '../store/constructive.js';
import {
  listSystems, getSystem, createSystem, updateSystem, deleteSystem,
  defaultSystemId, resolveSystemId, getConstructive, saveConstructive,
  copyConstructive, setSystemItems, setSystemFurniture,
  setFurnitureSystems, furnitureSystemIds,
} from '../store/systems.js';
import {
  listTemplates, getTemplate, createTemplate, updateTemplate, deleteTemplate,
} from '../store/templates.js';
import { appVersion } from './version.js';
import {
  exportOrderBundle, importOrderBundle,
  exportMaterialsBundle, importMaterialsBundle,
  exportSystemsBundle, importSystemsBundle,
  exportFurnitureBundle, importFurnitureBundle,
  exportConstructiveBundle, importConstructiveBundle,
  exportBackupBundle, importBackupBundle, backupSummary, BACKUP_SECTIONS,
} from '../store/transfer.js';
import {
  authenticate, createSession, getSession, destroySession, parseCookies,
  sessionCookie, clearCookie, roleAtLeast, SESSION_TTL_MS,
  createUser, listUsers, updateUser, changeOwnPassword, getUserById, COOKIE_NAME,
} from '../auth/auth.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, '..', '..', 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

const MAX_BODY = 5 * 1024 * 1024;
/**
 * Предел тела для импорта.
 *
 * База материалов целиком (материалы, характеристики, значения) в JSON — это
 * единицы мегабайт, а не килобайты: 5 МБ общего предела не хватало. Заказ с
 * эскизами тоже крупнее обычного запроса. Отдельный предел держим явным, чтобы
 * импорт не упирался в 413 на большой, но нормальной базе.
 */
const MAX_IMPORT_BODY = 128 * 1024 * 1024;

/**
 * Content-Disposition по RFC 6266: ASCII-запасной вариант и filename* в UTF-8.
 * Без этого имя файла с кириллицей даёт невалидный заголовок (HTTP — только latin1).
 */
export function contentDisposition(filename) {
  const ascii = filename.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '');
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function json(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function fail(res, status, code, message, details) {
  json(res, status, { ok: false, error: { code, message, details } });
}

async function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    // Клиент может сжать тело (Content-Encoding: gzip): выгрузка базы с фото
    // весит 20 МБ, а в gzip — 10 МБ. Это вдвое меньше грузить по сети, и
    // прокси на медленном канале не успевает оборвать запрос по таймауту.
    const gz = String(req.headers['content-encoding'] ?? '').toLowerCase().split(',').includes('gzip');
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('body too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const buf = Buffer.concat(chunks);
      let raw;
      if (gz) {
        try {
          // maxOutputLength не даёт распаковать «бомбу» больше предела.
          raw = gunzipSync(buf, { maxOutputLength: limit }).toString('utf8');
        } catch (e) {
          if (e?.code === 'ERR_BUFFER_TOO_LARGE') {
            return reject(Object.assign(new Error('body too large'), { status: 413 }));
          }
          return reject(Object.assign(new Error(`invalid gzip: ${e.message}`), { status: 400 }));
        }
      } else {
        raw = buf.toString('utf8');
      }
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(Object.assign(new Error(`invalid JSON: ${e.message}`), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

/**
 * Собрать UUID материалов изделия из схемы построителя.
 *
 * Источников три, в порядке приоритета:
 *   1. coordinates / allElements — элементы шаблона, у каждого свой nom;
 *   2. schema.defaultMaterials — материалы по умолчанию, которые конструктор
 *      подставляет в только что созданную схему;
 *   3. constructions[].insert — выбранное пользователем заполнение полости.
 *
 * Третий и второй источники обязательны: у окна БЕЗ импостов coordinates
 * пуст (импосты — единственное, что туда пишется), и без них изделие
 * выглядело «не собранным», хотя рама и стекло на месте.
 *
 * @param {Object} schema — схема построителя
 * @returns {{frame?: string, sash?: string, mullion?: string, bead?: string, glazing?: string, hardware?: string}}
 */
export function materialsFromSchema(schema) {
  const out = {};
  // Импосты, добавленные пользователем, попадают только в coordinates,
  // а материалы шаблона — в allElements. Смотрим оба списка.
  const elms = schema?.allElements || [];
  const all = elms.length ? [...elms, ...(schema?.coordinates || [])] : (schema?.coordinates || []);
  for (const e of all) {
    if (!e.nom) continue;
    const t = e.elm_type;
    if (t === 'Рама' && !out.frame) out.frame = e.nom;
    else if (t === 'Створка' && !out.sash) out.sash = e.nom;
    else if (t === 'Импост' && !out.mullion) out.mullion = e.nom;
    else if (t === 'Стекло' && !out.glazing) out.glazing = e.nom;
    else if (t === 'Ряд' && !out.bead) out.bead = e.nom;
  }

  // Заполнение (стеклопакет) хранится в поле inset элемента «Стекло»
  if (!out.glazing) {
    for (const e of all) {
      if (e.elm_type === 'Стекло' && e.inset) { out.glazing = e.inset; break; }
    }
  }

  // Штапик
  if (!out.bead) {
    for (const e of all) {
      if (e.elm_type === 'Штапик' && e.nom) { out.bead = e.nom; break; }
    }
  }

  // ─── Материалы по умолчанию ───
  // Конструктор кладёт их в схему при создании, и именно из них строится
  // геометрия (profileRing берёт schema.defaultMaterials.frame/sash).
  const dm = schema?.defaultMaterials || {};
  if (!out.frame && dm.frame) out.frame = dm.frame;
  if (!out.sash && dm.sash) out.sash = dm.sash;
  if (!out.mullion && dm.mullion) out.mullion = dm.mullion;
  if (!out.bead && dm.shtapik) out.bead = dm.shtapik;

  // ─── Заполнение, выбранное в полости ───
  // Хранится в constructions[].insert. ВАЖНО: выбор пользователя главнее
  // значения по умолчанию — иначе смена заполнения в меню не доходила до
  // спецификации: dm.glazing подставлялся первым и перекрывал insert.
  // Берём первое заданное: в спецификации заполнение идёт построчно по
  // полостям (glazingByPanel), а это значение — общий запасной вариант.
  for (const c of schema?.constructions || []) {
    if (c.insert) { out.glazing = c.insert; break; }
  }
  if (!out.glazing && dm.glazing) out.glazing = dm.glazing;

  // Фурнитура задана в контурах (constructions[].furn) с наследованием вверх
  // по дереву: у створки она может быть указана на промежуточном контуре.
  //
  // Ищем ТОЛЬКО по створкам. Раньше здесь был запасной проход «взять любой
  // контур с furn», и он подхватывал раму: если ссылка на пресет оказывалась
  // на корневом контуре, фурнитура попадала в спецификацию даже когда ни одна
  // створка ею не оснащена. На чертеже такая створка писалась «Без фурнитуры»,
  // а в спецификации висела строка комплекта — расхождение чертежа и состава.
  for (const c of schema?.constructions || []) {
    if (Number(c.kind) !== 5) continue;
    const f = effectiveFurn(schema, c.cnstr);
    if (f) { out.hardware = f; break; }
  }
  return out;
}

/**
 * Собрать приставные профили изделия для спецификации.
 *
 * Добор, эркер и соединитель рам крепятся к стороне рамы и идут вдоль неё,
 * поэтому их длина равна длине стороны (ширине или высоте изделия). Считаем
 * по материалам: одна строка на материал, количество — суммарная длина в
 * погонных метрах (как у прочих профилей).
 *
 * У эркера есть алюминиевая накладка «Накладка импоста» той же длины —
 * отдельной строкой, потому что это другой материал.
 *
 * @param {Object} geo — результат buildGeometry (или зеркальный)
 * @returns {Array<{nom:string,name:string,article:string,lenMm:number,elmType:string}>}
 */
export function attachmentsFromGeometry(geo, db) {
  const bands = geo?.attachments || [];
  if (!bands.length) return [];
  const rows = [];
  for (const a of bands) {
    rows.push({
      nom: a.nom,
      elmType: a.elm_type,
      lenMm: Number(a.len) * 1000,
      height: a.height,
      side: a.side,
      elm: a.elm,
    });
  }
  // Накладка эркера лежит в общем списке накладок с пометкой kind
  for (const o of geo?.onlays || []) {
    if (o.kind !== 'erker-onlay') continue;
    rows.push({
      nom: o.nom,
      elmType: 'Накладка',
      lenMm: Number(o.len) * 1000,
      height: null,
      side: o.side,
      elm: o.elm,
    });
  }
  // Имена и артикулы — из базы материалов
  try {
    const stmt = db.prepare('SELECT id, code, name, price_cents, unit FROM mat_items WHERE id = ?');
    for (const r of rows) {
      const m = r.nom ? stmt.get(r.nom) : null;
      r.name = m ? m.name : (r.nom ? 'не найден в базе' : 'не задан');
      r.article = m ? (m.code || '') : '';
      r.priceCents = m ? (m.price_cents || 0) : 0;
      r.unit = m ? (m.unit || 'mp') : 'mp';
    }
  } catch {
    for (const r of rows) { r.name = r.name || 'профиль'; r.article = ''; r.priceCents = 0; r.unit = 'mp'; }
  }
  return rows;
}

/**
 * Собрать ручки изделия для спецификации.
 *
 * Ручка хранится в контуре створки полем handle — это ref элемента
 * визуализации (таблица viz_elements), а не номенклатуры. Поэтому имя и
 * артикул берём оттуда, а количество считаем по створкам: одна строка на
 * модель, qty — сколько створок этой моделью оснащено.
 *
 * fix_ruch = -1 означает «ручки нет» — такая створка не считается, даже если
 * модель унаследована от родительского контура.
 *
 * @param {Object} schema — схема построителя
 * @param {Object} db — база (для имён ручек)
 * @returns {Array<{ref:string,name:string,article:string,priceCents:number,qty:number,sashes:number[]}>}
 */
export function handlesFromSchema(schema, db) {
  const list = [];
  for (const c of schema?.constructions || []) {
    if (Number(c.kind) !== 5) continue; // только створки
    // Ручка и признак «без ручки» наследуются вверх по дереву, как фурнитура
    const ref = effectiveHandle(schema, c.cnstr);
    if (!ref) continue;
    if (effectiveFixRuch(schema, c.cnstr) === -1) continue;
    const found = list.find((x) => x.ref === ref);
    if (found) { found.qty += 1; found.sashes.push(c.cnstr); continue; }
    list.push({ ref, name: '', article: '', priceCents: 0, qty: 1, sashes: [c.cnstr] });
  }
  if (!list.length) return list;

  // Имя и артикул — из базы визуализации
  try {
    const rows = db.prepare('SELECT ref, code, name FROM viz_elements').all();
    const byRef = new Map(rows.map((r) => [r.ref, r]));
    for (const h of list) {
      const row = byRef.get(h.ref);
      if (!row) { h.name = 'Ручка (не найдена в базе)'; continue; }
      h.name = row.name;
      h.article = row.code || '';
    }
  } catch {
    for (const h of list) if (!h.name) h.name = 'Ручка';
  }
  return list;
}

/**
 * Привести геометрию схемы построителя к формату buildSpecification.
 *
 * buildGeometry(schema) даёт contours/profiles/glasses/imposts,
 * а buildSpecification ждёт frame.perimeter, mullions и panels с размерами створок.
 *
 * Габарит изделия — по раме. Приставные профили (добор, эркер, соединитель
 * рам) выходят за неё, и по умолчанию в габарит не входят: так исторически
 * считались площади и суммы. Если в конструктиве включена опция
 * `builderProps.attachInSize`, габарит и площадь считаются по полному
 * выносу — вместе с приставными профилями. Флаг живёт в схеме изделия,
 * поэтому каждое окно помнит свой выбор.
 *
 * @param {Object} geo — результат buildGeometry
 * @param {Object} schema — схема построителя
 * @returns {Object}
 */
export function adaptGeometry(geo, schema) {
  const W = schema.width;
  const H = schema.height;

  // Габарит: по раме или с приставными профилями. Правило глобальное —
  // настройка конструктива, а не свойство конкретного окна.
  const withAttach = sizeOptions().attachInSize === true;
  const box = withAttach ? attachmentsBounds(schema) : { x1: 0, y1: 0, x2: W, y2: H };
  const outerW = Math.round(box.x2 - box.x1);
  const outerH = Math.round(box.y2 - box.y1);

  const contours = geo.contours || [];
  // Отсутствующие элементы (удалённые командой или нулевой ширины профиля)
  // не участвуют в расчёте: их материалы не должны попасть в спецификацию.
  const alive = (el) => !(el && el._removed);
  const allProfiles = geo.profiles || [];
  const profiles = allProfiles.filter(alive);
  const glasses = (geo.glasses || []).filter(alive);
  const shtapik = (geo.shtapik || []).filter(alive);
  const removed = removedSet(schema);

  // Периметр рамы: суммарная длина живых элементов типа «Рама» (len в метрах).
  //
  // Если рама в схеме есть, но все её стороны отсутствуют (удалены или их
  // ширина в конструктиве нулевая), периметр — ноль: материала рамы в
  // спецификации быть не должно. Совсем без элементов рамы (старая схема без
  // профилей) периметр, как и раньше, считается по габариту.
  const frameElms = profiles.filter((p) => p.elm_type === 'Рама');
  const frameDeclared = allProfiles.some((p) => p.elm_type === 'Рама');
  const framePerimeter = frameElms.length
    ? frameElms.reduce((a, p) => a + (Number(p.len) || 0) * 1000, 0)
    : (frameDeclared ? 0 : 2 * (W + H));

  const mullions = (geo.imposts || []).filter(alive).map((m, i) => ({
    id: 'm' + i,
    orientation: m.dir === 'v' ? 'vertical' : 'horizontal',
    length: m.dir === 'v' ? (m.y2 - m.y1) : (m.x2 - m.x1),
    x: m.x1,
    y: m.y1,
  }));

  // Фактические размеры стеклопакетов: их считает движок по конструктиву
  // (отступы фальца, доп. отступ от импоста). Раньше здесь стояли вписанные
  // 109/40 мм — спецификация расходилась с эскизом и подсказкой на холсте.
  const glassByCnstr = new Map();
  for (const g of glasses) {
    if (!glassByCnstr.has(g.cnstr)) glassByCnstr.set(g.cnstr, g);
  }
  // Суммарная длина штапика — по фактическим полосам, чтобы удаление
  // отдельного штапика убирало и его материал из спецификации.
  const beadLenMm = shtapik.reduce((a, sh) => a + (Number(sh.len) || 0) * 1000, 0);

  // Периметр створки — сумма длин её четырёх профилей. Считаем по геометрии,
  // а не как 2×(w+h): при прямом угле короткие детали кольца короче на две
  // ширины профиля, и формула периметра давала бы завышенный расход.
  const sashProfileMm = new Map();
  for (const p of profiles) {
    if (p.elm_type !== 'Створка') continue;
    sashProfileMm.set(p.cnstr, (sashProfileMm.get(p.cnstr) || 0) + (Number(p.len) || 0) * 1000);
  }
  // Профиль створки нулевой ширины (или удалённый) не должен посчитаться по
  // запасной формуле 2×(w+h): иначе его материал остался бы в спецификации.
  const sashDeclared = allProfiles.some((p) => p.elm_type === 'Створка');

  const panels = contours.map((c, i) => {
    const isSash = c.kind === 5;
    const w = c.x2 - c.x1;
    const h = c.y2 - c.y1;
    const glass = glassByCnstr.get(c.cnstr);
    // Удалённое стекло не даёт площади заполнения — иначе его материал
    // остался бы в спецификации.
    const glassRemoved = removed.has(`glass:${c.cnstr}`);
    const gw = glassRemoved ? 0 : (glass ? glass.w : Math.max(0, w - 2 * (isSash ? 109 : 40)));
    const gh = glassRemoved ? 0 : (glass ? glass.h : Math.max(0, h - 2 * (isSash ? 109 : 40)));
    return {
      // cnstr нужен, чтобы взять заполнение именно этой полости
      cnstr: c.cnstr,
      id: 'c' + c.cnstr + '-' + i,
      isSash,
      width: w,
      height: h,
      sashWidth: isSash ? w : 0,
      sashHeight: isSash ? h : 0,
      // Расход профиля створки по срезу, мм. null — геометрии нет, и
      // спецификация посчитает по габариту, как раньше.
      // null — профилей створки в схеме нет вовсе: считаем по габариту,
      // 0 — профиль есть, но отсутствует (нулевая ширина или удалён).
      sashProfileMm: isSash
        ? (sashProfileMm.get(c.cnstr) ?? (sashDeclared ? 0 : null))
        : 0,
      glazingWidth: gw,
      glazingHeight: gh,
      glazingAreaM2: (gw * gh) / 1e6,
      areaM2: (w * h) / 1e6,
    };
  });

  return {
    outer: { width: outerW, height: outerH },
    frame: { perimeter: framePerimeter },
    mullions,
    panels,
    // Штапик считаем по геометрии, а не по формуле от заполнений: у
    // снятого штапика материала быть не должно.
    bead: { lenMm: beadLenMm },
  };
}

/**
 * Каталог для расчёта спецификации из базы номенклатуры материалов.
 *
 * Повторяет форму прежнего buildCatalogFromDb: профили, фурнитура и
 * заполнения как словари «ref → карточка с ценой». Источник — mat_items
 * по группам, цены уже в копейках.
 */
function buildCatalogFromMaterials(db, systemId = null) {
  const profiles = {};
  const hardware = {};
  const glazing = {};

  // Каталог системы: у ПВХ свои профили и заполнения. Без systemId — весь
  // справочник, как было до появления систем.
  const load = (groupId) => mat.listItems(db, { group: groupId, limit: 10000, system: systemId });

  // Артикул поставщика — характеристика «Артикул поставщика». Это отдельная
  // величина от кода: код (`code`) — идентификатор номенклатуры, артикул —
  // то, по чему позицию закупают у поставщика. В спецификации нужны оба.
  const articleOf = (item) => {
    const v = (item.values ?? []).find((x) => x.attr_code === 'artikul_postavshchika');
    return String(v?.value_text ?? '').trim();
  };

  for (const it of load('mg-profiles')) {
    const ref = it.legacy_ref || it.id;
    profiles[ref] = {
      id: ref,
      name: it.name,
      article: it.code || '',
      articleSupplier: articleOf(it),
      priceCents: it.price_cents,
      pricePerMeter: it.price_cents ?? 0,
      weightPerMeter: 0,
      elmType: '',
    };
  }
  for (const it of load('mg-hardware')) {
    const ref = it.legacy_ref || it.id;
    hardware[ref] = {
      id: ref,
      name: it.name,
      article: it.code || '',
      articleSupplier: articleOf(it),
      priceCents: it.price_cents,
      pricePerItem: it.price_cents ?? 0,
    };
  }
  // Масса квадратного метра заполнения — характеристика материала
  // «Вес заполнения». От неё зависит вес створки, а по нему фурнитура
  // отбирает детали с порогом `flap_weight_min` (разгружатель, усиление).
  // Если характеристика не заполнена — 0, и расчёт честно предупредит, что
  // вес неизвестен, вместо того чтобы подставить догадку.
  const weightOf = (item) => {
    const v = (item.values ?? []).find((x) => x.attr_code === 'ves_zapolneniya');
    const n = Number(v?.value_num);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };

  for (const it of load('mg-glazing')) {
    const ref = it.legacy_ref || it.id;
    glazing[ref] = {
      id: ref,
      name: it.name,
      article: it.code || '',
      articleSupplier: articleOf(it),
      priceCents: it.price_cents,
      pricePerM2: it.price_cents ?? 0,
      weightPerM2: weightOf(it),
    };
  }

  // Остальные группы — тоже в каталог, по единице измерения.
  //
  // Три группы выше (Профили, Фурнитура, Заполнения) — те, что завёл
  // конструктор изначально. Но справочник материалов шире: армировка,
  // створки, импосты, штапики, подкладки, соединители, пороги. В прайсе
  // поставщика это отдельные группы, и без этого шага 233 материала лежали
  // бы в базе, но в конструкторе их не было видно вообще.
  //
  // Роль определяется единицей измерения, а не названием группы: профиль
  // продаётся метрами, фурнитура — штуками, заполнение — квадратными
  // метрами. Так новая группа попадает в нужный словарь без правки кода.
  const seen = new Set([
    ...Object.keys(profiles), ...Object.keys(hardware), ...Object.keys(glazing),
  ]);
  const others = mat.listItems(db, { limit: 10000, system: systemId });
  for (const it of others) {
    const ref = it.legacy_ref || it.id;
    if (seen.has(ref)) continue;
    seen.add(ref);
    const base = {
      id: ref,
      name: it.name,
      article: it.code || '',
      articleSupplier: articleOf(it),
      priceCents: it.price_cents,
    };
    if (it.unit === 'm2') {
      glazing[ref] = { ...base, pricePerM2: it.price_cents ?? 0, weightPerM2: weightOf(it) };
    } else if (it.unit === 'mp' || it.unit === 'm') {
      profiles[ref] = { ...base, pricePerMeter: it.price_cents ?? 0, weightPerMeter: 0, elmType: '' };
    } else {
      hardware[ref] = { ...base, pricePerItem: it.price_cents ?? 0 };
    }
  }
  return { profiles, hardware, glazing };
}

/**
 * Применить размеры конструктива из базы.
 *
 * Холст рисует изделие по сохранённым размерам (профиль рамы, импоста,
 * отступ импоста от края рамы и т.д.), а сервер считал по встроенным
 * значениям. Из-за этого на эскизе импост был 1284 мм, а в спецификации
 * 1244 мм. Перед каждым расчётом синхронизируем размеры с базой, чтобы
 * эскиз и спецификация считались по одному конструктиву.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
// applyConstructiveFromDb вынесена в src/store/constructive.js: её же
// использует печать КП, а импорт из server.js дал бы цикл.

/** Расчёт одного изделия по каталогу из БД. */
/**
 * Размер проёма контура для подбора фурнитуры.
 *
 * Пределы фурнитуры в справочнике (`furn_open_tunes`) заданы в терминах
 * проёма эталонной модели: проём = габарит контура − 36 мм (по 18 мм на
 * сторону). Это проверено на 580 контурах эталона и закреплено в
 * `syncContourOpenings`, которая держит `w`/`h` в согласии с `x`/`y` при
 * любой правке геометрии. Тот же размер заложен в тесты состава: створка
 * «Ш1/05» — это 882×1133 при габарите 918×1169.
 *
 * Поэтому для подбора деталей берём `w`/`h`, а не лист геометрии: лист
 * считает физический размер створки по профилям нашей системы, а пределы
 * каталога откалиброваны в других единицах. Смешение двух шкал давало
 * неверные размеры в сообщении об ошибке: створка 500 мм проверялась как
 * 418 мм и не проходила по минимуму 420 мм, хотя в единицах каталога она
 * 464 мм. Хуже того, лист может оказаться ШИРЕ своего контура (864 при
 * контуре 814) — «проём» больше габарита, чего не бывает.
 *
 * Порядок источников:
 *   1. `w`/`h` контура — проём, который движок держит синхронным с габаритом;
 *   2. `x − 36`, `y − 36` — если `w`/`h` не заполнены (старая схема);
 *   3. лист геометрии — только когда габарита нет вовсе.
 * Результат всегда ограничен габаритом: проём не может быть больше контура.
 *
 * @param {object} contour
 * @param {{w:number, h:number}} [geoRect] — лист геометрии, запасной вариант
 * @returns {{width: number, height: number}}
 */
export function furnOpening(contour, geoRect) {
  // Эталонная модель: проём = габарит − 2×18 мм
  const INSET = 18;
  const x = Number(contour?.x) || 0;
  const y = Number(contour?.y) || 0;
  const w = Number(contour?.w) || 0;
  const h = Number(contour?.h) || 0;

  // Ограничиваем габаритом: проём не может быть больше контура
  const fit = (value, outer) => {
    const n = Number(value) || 0;
    if (!(n > 0)) return 0;
    return outer > 0 ? Math.min(n, outer) : n;
  };

  let width = w > 0 ? w : (x > 2 * INSET ? x - 2 * INSET : 0);
  let height = h > 0 ? h : (y > 2 * INSET ? y - 2 * INSET : 0);

  // Габарита нет вовсе — берём лист геометрии
  if (!(width > 0) && geoRect && geoRect.w > 0) width = geoRect.w;
  if (!(height > 0) && geoRect && geoRect.h > 0) height = geoRect.h;

  return { width: Math.round(fit(width, x)), height: Math.round(fit(height, y)) };
}


/**
 * Проёмы всех контуров схемы по реальной геометрии.
 *
 * Обёртка над общим движком: если схема неполная и геометрия не строится,
 * возвращаем пустую карту — тогда сработает запасная формула в furnOpening.
 *
 * @param {object} schema
 * @returns {Map<number, {w:number, h:number}>}
 */
export function furnOpeningsFromGeometry(schema) {
  try {
    return contourOpenings(schema);
  } catch {
    return new Map();
  }
}

/**
 * Развернуть фурнитуру изделия в состав деталей.
 *
 * Контур изделия ссылается на пресет каталога (`constructions[].furn`).
 * Пресет хранит тип открывания и ограничения открывания, но своего состава
 * не имеет — состав лежит в наборе, на который он ссылается через `furn_set`.
 *
 * Размеры берём у того контура, который несёт `furn`: в эталоне фурнитура
 * ставится на контур-контейнер створки, и именно его проём определяет выбор
 * вариантов деталей. Проверено на изделии «Ш1/05»: проём 882×1133, и эталон
 * выбрал планку ножниц 751-1000 и запор 530/2.
 *
 * @param {object} schema — схема построителя
 * @param {object} db
 * @param {{weightByCnstr?: Map<number, number>}} [opts] — вес створки по номеру
 *   контура, кг. Приходит из базовой спецификации: там он уже посчитан как
 *   «заполнение по площади + профиль по периметру». Нужен, чтобы отобрать
 *   детали с порогом по весу. Если веса нет — детали с порогом включаются,
 *   а расчёт предупреждает об этом.
 * @returns {{lines: object[], problems: object[]}}
 */
export function expandFurnitureLines(schema, db, opts = {}) {
  const lines = [];
  const problems = [];
  // Фурнитура — принадлежность СТВОРКИ, а не любого контура. Раньше здесь
  // стоял фильтр «у контура есть furn», и в проверку попадала рама, если
  // ссылка на пресет оказывалась на корневом контуре. Отсюда две беды:
  // ошибка считалась по габариту всего изделия (рама 2000 мм против предела
  // 1400 мм) и не исчезала, когда правили размер створки — правили-то не тот
  // контур. Теперь берём створки, а ссылку на пресет — с наследованием:
  // в эталонных схемах пресет стоит на контуре-контейнере, а створка — его
  // потомок, и наследование обязательно.
  const sashes = (schema?.constructions ?? []).filter((c) => c.kind === KIND_SASH);
  const contours = sashes
    .map((c) => ({ ...c, furn: effectiveFurn(schema, c.cnstr) }))
    .filter((c) => c.furn);
  if (!contours.length) return { lines, problems };

  // Подписи единиц берём из справочника базы: в номенклатуре хранится код
  // (`pcs`), а в спецификации нужна подпись, как у остальных строк («шт»).
  const units = mat.listUnits(db);
  const weightByCnstr = opts.weightByCnstr ?? null;
  let weightUnknown = false;

  // Проёмы по реальной геометрии: отступ конструктива учтён с обеих сторон.
  // Считаем один раз на всё изделие — геометрия строится целиком.
  const openings = furnOpeningsFromGeometry(schema);

  for (const contour of contours) {
    const { width, height } = furnOpening(contour, openings.get(contour.cnstr));
    if (!(width > 0) || !(height > 0)) {
      problems.push({
        code: 'furn_contour_empty',
        part: 'hardware',
        cnstr: contour.cnstr,
        message: `У контура ${contour.cnstr} не удалось определить размер проёма — `
          + 'фурнитура не развёрнута в состав',
      });
      continue;
    }

    const resolved = resolveFurnPreset(db, contour.furn);
    if (!resolved.preset) {
      problems.push({
        code: 'furn_preset_missing',
        part: 'hardware',
        cnstr: contour.cnstr,
        message: `Фурнитура контура ${contour.cnstr} не найдена в каталоге`,
      });
      continue;
    }
    if (!resolved.set) {
      problems.push({
        code: 'furn_set_missing',
        part: 'hardware',
        cnstr: contour.cnstr,
        message: `У фурнитуры «${resolved.preset.name}» не задан набор`,
      });
      continue;
    }

    // Сторона петель: пустое направление означает правую — так в эталоне
    const hingeSide = String(contour.direction ?? '') === 'Левое' ? 'left' : 'right';

    // Вес створки этого контура. Может быть неизвестен — тогда детали с
    // порогом по весу не отсекаются.
    const weight = weightByCnstr?.get(contour.cnstr) ?? null;

    // Предел веса у текущей фурнитуры. Берём у пресета: именно он стоит на
    // створке и именно он нормирует нагрузку. У набора значение может быть
    // больше (набор общий для нескольких пресетов), поэтому оно — запасной
    // вариант, а не основной.
    const maxWeight = Number(resolved.preset.flapWeightMax) > 0
      ? Number(resolved.preset.flapWeightMax)
      : Number(resolved.set.flapWeightMax) || 0;

    // Размер и вес створки против допусков фурнитуры. Проверяем по ОСЯМ, а не
    // по сторонам: пользователю важны ширина и высота, и одна ошибка на ось
    // понятнее двух одинаковых сообщений про нижнюю и верхнюю стороны.
    const limits = checkSashLimits({
      width,
      height,
      weight,
      tunes: resolved.openTunes,
      maxWeight,
      presetName: resolved.preset.name,
    });
    for (const p of limits.problems) {
      problems.push({
        code: p.code,
        part: 'hardware',
        cnstr: contour.cnstr,
        dimension: p.dimension,
        message: p.message,
      });
    }

    // Арочный профиль: открывание на такой стороне не предусмотрено. Это не
    // про размер, поэтому отдельная проверка.
    const tune = checkOpenTunes(resolved.openTunes, { width, height });
    for (const p of tune.problems) {
      if (p.kind !== 'arched') continue;
      problems.push({
        code: 'furn_open_tune',
        part: 'hardware',
        cnstr: contour.cnstr,
        side: p.side,
        message: `${p.reason} — фурнитура «${resolved.preset.name}» `
          + 'на такой профиль не ставится',
      });
    }

    const expanded = expandFurnSpec({
      set: resolved.set,
      spec: resolved.set.specification,
      restrictions: resolved.set.specificationRestrictions,
      nested: resolved.nested,
      lookup: resolved.lookup,
      dims: { width, height },
      weight,
      opts: { multiSide: 'once', hingeSide },
    });

    // Предупреждаем только если в составе есть детали с порогом по весу и
    // вес при этом неизвестен: иначе отсечь их нечем.
    const hasWeightThresholds = resolved.set.specification.some(
      (r) => Number(r.flapWeightMin) > 0 || Number(r.flapWeightMax) > 0,
    );
    if (!weightUnknown && hasWeightThresholds && !(Number(weight) > 0)) weightUnknown = true;

    for (const line of expanded.lines) {
      lines.push({
        ...line,
        unit: unitLabel(line.unit, 'шт', units),
        note: `${line.note} (контур ${contour.cnstr})`,
      });
    }
    for (const p of expanded.problems) {
      problems.push({
        code: p.code ?? 'furn',
        part: 'hardware',
        cnstr: contour.cnstr,
        message: p.reason ?? String(p.code),
      });
    }
  }

  if (weightUnknown) {
    problems.push({
      code: 'furn_weight_unknown',
      part: 'hardware',
      message: 'Вес створки неизвестен (не удалось посчитать или у заполнения '
        + 'не задан вес на м²), поэтому детали с порогом по весу включены '
        + 'без отсечения',
    });
  }

  return { lines, problems };
}

function calcProduct(db, product, orderCtx = null) {
  // Система изделия: по ней выбираются настройки конструктива, материалы и
  // фурнитура. Пришла из конструктора в product.system; если её нет — работаем
  // с системой по умолчанию, как до появления систем.
  const productSystemId = resolveSystemId(db, product?.system);
  // Размеры конструктива — из базы, а не встроенные: иначе спецификация
  // расходится с эскизом (импост, штапик, отступы). Для своей системы — её
  // настройки: у ПВХ и дерева разные ширины профилей.
  applyConstructiveFromDb(db, undefined, productSystemId);
  // Правило «считать габарит с доборами» — глобальная настройка конструктива.
  // Из базы она уже применена выше; но если конструктор прислал своё значение
  // (галочку только что переключили и ещё не сохранили), оно важнее — иначе
  // предпросмотр спецификации отставал бы от чертежа до сохранения.
  if (product?.sizeOptions && typeof product.sizeOptions === 'object') {
    setSizeOptions(product.sizeOptions);
  }
  // Соединение углов — тоже правило конструктива. Конструктор присылает своё
  // значение, если его только что переключили и ещё не сохранили.
  if (product?.cornerOptions && typeof product.cornerOptions === 'object') {
    setCornerOptions(product.cornerOptions);
  }
  // Ширины профилей из конструктора: ноль означает «этого профиля нет» —
  // деталь не рисуется и её материал не входит в спецификацию. Предпросмотр
  // должен видеть текущие значения, даже если их ещё не сохранили в систему.
  if (product?.constructive && typeof product.constructive === 'object') {
    setConstructive(product.constructive);
  }

  // Сначала пробуем старый демо-каталог, потом базу материалов
  let system = store.getProfileSystem(db, product.system);
  if (!system) system = loadProfileSystemFromDb(db, product.system);
  if (!system) throw Object.assign(new Error(`профильная система "${product.system}" не найдена`), { status: 400 });

  // Каталог: база номенклатуры материалов (профили, фурнитура, заполнения).
  // Демо-каталог catalog_item — только как запасной вариант, если база пуста.
  let catalog = buildCatalogFromMaterials(db, productSystemId);
  const countProfiles = Object.keys(catalog.profiles || {}).length;
  if (countProfiles === 0) {
    catalog = store.getCatalogMap(db);
  }
  
  // Если пришла схема построителя — считаем по её контурам.
  // Это точнее сетки: в референсе каждый элемент (рама, створка, импост, стекло)
  // имеет собственные координаты и материал nom.
  if (product.schema && Array.isArray(product.schema.constructions) && product.schema.constructions.length) {
    const schema = product.schema;
    if (!system) {
      system = loadProfileSystemFromDb(db, product.system) || { id: 'mdm', name: 'MDM' };
    }
    const rawGeo = buildGeometry(schema);
    const geo = adaptGeometry(rawGeo, schema);
    const materialByPart = materialsFromSchema(schema);

    // Заполнение — ПО КАЖДОЙ ПОЛОСТИ: в constructions[].insert лежит выбор
    // пользователя для конкретной полости (меню «Поменять заполнение»).
    // Общий materialByPart.glazing — только запасной вариант, если в полости
    // ничего не выбрано.
    const glazingByPanel = {};
    const contourByCnstr = new Map((schema.constructions || []).map((c) => [c.cnstr, c]));
    for (const p of geo.panels) {
      const contour = contourByCnstr.get(p.cnstr);
      const ref = contour?.insert || materialByPart.glazing || null;
      if (ref) glazingByPanel[p.id] = ref;
    }

    // Спецификации элементов зависят от готовой спецификации: фурнитура
    // известна только после подбора комплектов. Поэтому считаем в два шага —
    // сначала базовая спецификация, затем строки сопутствующих материалов,
    // и дописываем их в тот же результат.
    const baseOpts = {
      glazingByPanel,
      pricing: product.pricing ?? {},
      materialByPart,
      hardwareId: materialByPart.hardware ?? null,
      // Схема конструктора известна — фурнитура задана в ней явно. Автоподбор
      // комплекта здесь не нужен: если ни одна створка не оснащена, чертёж
      // пишет «Без фурнитуры», и спецификация должна говорить то же самое.
      hardwareFromSchema: true,
      handles: handlesFromSchema(schema, db),
      // Приставные профили считаем по РЕАЛЬНОЙ геометрии (rawGeo), а не по
      // адаптированной: адаптация нужна для сеточной спецификации, а полосы
      // доборов/эркеров в ней не участвуют.
      attachments: attachmentsFromGeometry(rawGeo, db),
    };
    const spec = buildSpecification(geo, catalog, baseOpts);

    // Сопутствующие материалы элементов: уплотнитель по длине, крепёж по
    // шагу, заглушки. Длины берём из настоящей геометрии — они зависят от
    // габарита изделия, поэтому считаются здесь, а не хранятся в заказе.
    // Правила приходят из двух источников: база (действует на все окна) и
    // сама схема (только это окно).
    // Справочник единиц берём из базы материалов: подпись в спецификации
    // должна совпадать с той, что видна в карточке материала.
    const elementLines = buildElementSpecLines(
      schema,
      collectSpecElements(rawGeo, spec, schema, (id) => {
        const item = mat.getItem(db, id);
        return item?.name ?? null;
      }),
      // Правила своей системы и уровня заказа. listSpecRulesForOrder
      // раскладывает их от широкого к узкому, отсекает уровень 'new' для
      // заказов, созданных до правила, и не берёт правила других систем:
      // спецификации элементов у систем разные.
      store.listSpecRulesForOrder(db, orderCtx, productSystemId),
      (id) => {
        const item = mat.getItem(db, id);
        if (!item) return null;
        // Артикул поставщика — отдельная характеристика, не код. Он нужен
        // и в строках сопутствующих материалов: уплотнитель и крепёж
        // закупают по артикулу так же, как профили.
        const art = (item.values ?? []).find((x) => x.attr_code === 'artikul_postavshchika');
        return {
          name: item.name,
          article: item.code || '',
          articleSupplier: String(art?.value_text ?? '').trim(),
          unit: item.unit || 'pcs',
          priceCents: item.price_cents ?? 0,
        };
      },
      mat.listUnits(db),
    );
    if (elementLines.length) {
      // Дописываем строки и пересчитываем итог той же формулой, что и внутри
      // buildSpecification: иначе сумма разойдётся со строками.
      for (const line of elementLines) {
        spec.lines.push({ ...line, sum: Math.round(line.qty * line.unitPrice) });
      }
    }

    // Фурнитура: комплект разворачивается в состав деталей.
    //
    // До этого фурнитура была одной строкой «0_FR_П/О, 1 компл» — по ней
    // нельзя ни закупиться, ни проверить, что в комплект входит. Состав
    // приходит из каталога: контур изделия ссылается на пресет, у пресета
    // есть ссылка на набор, у набора — состав и правила применимости.
    //
    // Вес створки берём из уже посчитанной базовой спецификации: строка
    // фурнитуры хранит его в `meta.weight`, а номер контура — в `meta.panelId`
    // (формат «c<контур>-<индекс полости>»). Он нужен, чтобы отобрать детали
    // с порогом по весу: разгружатель и усиление ставятся только на тяжёлые
    // створки.
    const weightByCnstr = new Map();
    for (const line of spec.lines) {
      if (line.kind !== 'hardware' || !line.meta) continue;
      const cnstr = Number(String(line.meta.panelId ?? '').match(/^c(\d+)/)?.[1]);
      const w = Number(line.meta.weight);
      if (Number.isFinite(cnstr) && Number.isFinite(w) && w > 0) weightByCnstr.set(cnstr, w);
    }
    const furnLines = expandFurnitureLines(schema, db, { weightByCnstr });
    if (furnLines.lines.length) {
      for (const line of furnLines.lines) {
        spec.lines.push({ ...line, sum: Math.round(line.qty * line.unitPrice) });
      }
      // Комплект остаётся строкой-итогом, но с нулевой ценой: его стоимость
      // теперь разложена по деталям. Иначе одна и та же фурнитура попала бы
      // в сумму дважды.
      for (const line of spec.lines) {
        if (line.kind === 'hardware') {
          line.unitPrice = 0;
          line.sum = 0;
          line.note = `${line.note}; состав раскрыт`;
        }
      }
    }
    if (furnLines.problems.length) spec.warnings.push(...furnLines.problems);

    // Одинаковый материал — одна строка. Стеклопакет приходит по строке на
    // каждую полость, фурнитура — на каждую створку, материалы спецификации
    // элемента — на каждую деталь. Для закупки нужен итог, а не двадцать
    // строк одного самореза. Раскрой стеклопакетов не теряется: размеры
    // полостей остаются в `meta.panels`.
    spec.lines = aggregateSpecLines(spec.lines);

    // Итог считаем после агрегации: сумма слитой строки округляется от
    // общего количества, и она должна сходиться с итогом.
    spec.subtotal = sumCents(spec.lines.map((l) => l.sum));
    let total = Math.round(spec.subtotal * (spec.pricing?.priceGroupMultiplier ?? 1));
    total = applyPercent(total, spec.pricing?.markupPercent ?? 0);
    total = applyPercent(total, -(spec.pricing?.discountPercent ?? 0));
    if ((spec.pricing?.roundingStepCents ?? 0) > 0) total = roundToStep(total, spec.pricing.roundingStepCents);
    spec.total = total;

    // Отдаём геометрию в формате, который ждёт апи (outer/pahnels/mullions)
    return { geom: geo, spec, rawGeo };
  }

  const geom = computeGeometry({ 
    width: product.width, height: product.height, system, 
    panels: product.panels ?? [],
    impostTree: product.impostTree,
  });
  // Настоящие материалы изделия из координат шаблона
  const materialByPart = product.schema ? materialsFromSchema(product.schema) : {};
  const spec = buildSpecification(geom, catalog, {
    glazingByPanel: product.glazing ?? {},
    pricing: product.pricing ?? {},
    materialByPart,
  });
  return { geom, spec };
}

/**
 * Нормализовать цвета изделия: снаружи и изнутри.
 *
 * Снаружи — алюминиевые накладки (палитра RAL), изнутри — дерево (Sikkens).
 * Храним не только ссылку, но и hex с названием: заказ должен показывать цвет
 * плашкой и рисовать эскиз в цветах изделия, даже если справочник потом
 * поменяется или станет недоступен.
 *
 * `texture` — порода дерева: она задаёт рисунок волокон на эскизе, а не тон,
 * поэтому хранится отдельно от цвета.
 *
 * @param {object} raw — { outside?: {ref,hex,name}, inside?: {ref,hex,name,texture} }
 * @returns {{outside:object, inside:object}}
 */
export function normalizeItemColors(raw) {
  const one = (c) => ({
    ref: c?.ref ? String(c.ref) : '',
    hex: /^#[0-9a-fA-F]{6}$/.test(String(c?.hex ?? '')) ? String(c.hex).toUpperCase() : '',
    name: c?.name ? String(c.name) : '',
  });
  return {
    outside: one(raw?.outside),
    inside: {
      ...one(raw?.inside),
      // Порода — название, а не ссылка: рисунок волокон считается по нему
      texture: raw?.inside?.texture ? String(raw.inside.texture) : '',
    },
  };
}

/**
 * Есть ли в схеме изделия створки.
 *
 * Фурнитура крепится к створке, а не к раме: в глухом окне ставить её не на
 * что. Проверка нужна и на сервере, а не только в интерфейсе — иначе запрос
 * из консоли пересчитал бы изделие и записал комплект, которого в нём нет.
 *
 * Признак тот же, что у движка (`isSashContour`): контур с `kind = 5` или
 * элемент «Створка» в координатах. Одного `kind` мало — у схем из шаблона вид
 * контура может быть задан только элементом.
 *
 * @param {object} schema
 * @returns {boolean}
 */
export function schemaHasSashes(schema) {
  const cnstr = schema?.constructions;
  if (!Array.isArray(cnstr) || !cnstr.length) return false;
  if (cnstr.some((c) => Number(c.kind) === 5)) return true;
  const elms = schema.allElements || schema.coordinates || [];
  return elms.some((e) => e.elm_type === 'Створка');
}

/**
 * Сводка ошибок изделия — для плашки «Есть ошибки» в заказе.
 *
 * Считается в момент сохранения и кладётся в payload позиции. Так заказ
 * помнит, что окно проблемное, даже если потом поменяется каталог или цены:
 * плашка не должна исчезать сама по себе.
 *
 * Набор ошибок тот же, что показывает конструктор в индикаторе «Есть ошибки»:
 * пустые полости, полости без заполнения, непоместившиеся листы, полость уже
 * штапика и подбор фурнитуры по размеру или весу.
 *
 * @param {object} schema — схема изделия
 * @param {object[]} warnings — предупреждения расчёта (spec.warnings)
 * @returns {{count:number, items:object[]}}
 */
export function collectItemErrors(schema, warnings = []) {
  const items = [];

  // Предупреждения расчёта: из них берём только ошибки подбора фурнитуры.
  // Остальное (нет цены, нет материала) — замечание, а не ошибка: изделие
  // собирается и продаётся, просто сумма может быть неполной.
  for (const w of warnings || []) {
    if (!isFurnError(w?.code)) continue;
    items.push({ code: w.code, cnstr: w.cnstr ?? null, message: String(w.message ?? w.code) });
  }

  if (schema && Array.isArray(schema.constructions) && schema.constructions.length) {
    try {
      const geo = buildGeometry(schema);
      // Пустые полости: контур схлопнулся и окна в нём нет
      for (const l of geo.contours || []) {
        if ((l.x2 - l.x1) < 10 || (l.y2 - l.y1) < 10) {
          items.push({
            code: 'contour_empty',
            cnstr: l.cnstr,
            message: `Полость контура ${l.cnstr} схлопнулась: ${Math.round(l.x2 - l.x1)}×`
              + `${Math.round(l.y2 - l.y1)} мм`,
          });
        }
      }
      // Полость без заполнения: окно без стекла. Геометрия стекло рисует
      // всегда, даже без материала, поэтому смотрим на выбор пользователя:
      // заполнение полости (`constructions[].insert`) или общее по изделию.
      const defaultGlazing = schema.defaultMaterials?.glazing ?? null;
      const contourByCnstr = new Map((schema.constructions || []).map((c) => [c.cnstr, c]));
      for (const l of geo.contours || []) {
        if ((l.x2 - l.x1) < 10 || (l.y2 - l.y1) < 10) continue;
        const contour = contourByCnstr.get(l.cnstr);
        if (!contour) continue;
        if (contour.insert || defaultGlazing) continue;
        items.push({
          code: 'glass_missing',
          cnstr: l.cnstr,
          message: `В полости контура ${l.cnstr} не выбрано заполнение`,
        });
      }
      // Листы, которые не поместились
      for (const l of geo.dropped || []) {
        items.push({
          code: 'contour_dropped',
          cnstr: l.cnstr,
          message: `Полость контура ${l.cnstr} слишком узкая и не нарисована`,
        });
      }
      // Полость уже штапика
      for (const w of geo.warnings || []) {
        if (w.code !== 'shtapik-no-fit') continue;
        items.push({
          code: 'shtapik_no_fit',
          cnstr: w.cnstr ?? null,
          message: `Штапик не помещается: ${w.message}`,
        });
      }
    } catch {
      // Схема неполная — геометрию не проверить. Фурнитурные ошибки выше
      // уже собраны, их достаточно.
    }
  }

  return { count: items.length, items };
}

/**
 * Посчитать изделие и превратить его в строку order_item.
 *
 * Один и тот же путь для создания заказа, добавления окна в существующий заказ
 * и правки уже сохранённого окна: иначе правила (пустая спецификация, ошибки
 * расчёта) разъезжались бы между маршрутами.
 *
 * В payload кладём не только строки спецификации, но и СХЕМУ изделия: без неё
 * сохранённое окно нельзя открыть в конструкторе — останется только сумма.
 * Схема небольшая (десятки килобайт JSON), поэтому лежит прямо в позиции.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{product:Object, quantity?:number}} input
 * @returns {{product:Object, geom:Object, spec:Object, qty:number, total:number, item:Object}}
 */
function prepareOrderItem(db, input, orderCtx = null) {
  const product = input?.product ?? input?.def;
  if (!product) throw Object.assign(new Error('в позиции нет product'), { status: 400 });

  let geom, spec;
  try {
    ({ geom, spec } = calcProduct(db, product, orderCtx));
  } catch (e) {
    // Ошибки расчёта (пустая схема, некорректная сетка) — это ошибка клиента,
    // а не сервера. Возвращаем 422 вместо 500.
    throw Object.assign(new Error(e.message), { status: e.status || 422, code: 'calc_error' });
  }

  // Изделие без единой строки спецификации означает, что конструктор
  // пуст: шаблон не загружен или в нём нет материалов. Молча сохранять
  // такой заказ на 0 ₽ нельзя — это выглядит как сломанный расчёт.
  if (!Array.isArray(spec.lines) || spec.lines.length === 0) {
    throw Object.assign(
      new Error('Изделие не собрано: загрузите шаблон или добавьте материалы'),
      { status: 422, code: 'empty_specification' },
    );
  }

  const qty = input.quantity ?? 1;
  const total = spec.total * qty;
  // Ошибки считаем здесь же: сохранение — единственный момент, когда известны
  // и схема, и её расчёт. В заказе плашка «Есть ошибки» читается из этой
  // сводки, поэтому конструктору не нужно пересчитывать чужое изделие.
  const errors = collectItemErrors(product.schema ?? null, spec.warnings);
  const payload = {
    lines: spec.lines,
    totals: spec.totals,
    warnings: spec.warnings,
    // Сводка ошибок для плашки в заказе: count и список причин
    errors,
    schema: product.schema ?? null,
    system: product.system ?? null,
    color: product.color ?? null,
    discount: product.discount ?? 0,
    markup: product.markup ?? 0,
  };
  // Оформление (цвет снаружи/изнутри). Пишем только если оно пришло: иначе
  // пересчёт затёр бы цвета, выбранные в карточке заказа, — они живут в
  // payload, а не в схеме, и расчёт про них не знает.
  if (product.colors !== undefined) payload.colors = normalizeItemColors(product.colors);
  return {
    product,
    geom,
    spec,
    qty,
    total,
    errors,
    // Позиция заказа: габарит из геометрии, сумма — за штуку
    item: {
      productId: product.id ?? null,
      name: product.name ?? 'Изделие',
      width: geom.outer.width,
      height: geom.outer.height,
      quantity: qty,
      unitPrice: spec.total,
      total,
      // Схема — то, что нужно конструктору для повторного открытия окна
      spec: payload,
    },
  };
}

/**
 * Пересчитать набор заказов по текущим ценам и спецификациям.
 *
 * Считаем всё в памяти, и только если ВСЕ позиции всех заказов посчитались —
 * пишем в базу. Иначе один сломанный заказ оставил бы остальные
 * полупересчитанными, а это хуже, чем не пересчитывать вовсе.
 *
 * @param {Object} db
 * @param {Array} orders — заказы из store.getOrder
 * @returns {{updated:number, failed:Array, before:number, after:number}}
 */
function recalcOrders(db, orders) {
  const prepared = [];
  const failed = [];
  const skipped = [];

  for (const order of orders) {
    for (const it of order.items ?? []) {
      const schema = it.spec?.schema;
      if (!schema) {
        // Позиции, сохранённые до появления схемы, пересчитать нечем: в них
        // есть только строки старой спецификации. Это не ошибка — просто
        // такие позиции не трогаем, иначе один старый заказ заблокировал бы
        // пересчёт всех остальных.
        skipped.push({ order: order.number, name: it.name, reason: 'нет сохранённой схемы' });
        continue;
      }
      try {
        const p = prepareOrderItem(db, {
          product: {
            id: it.productId,
            name: it.name,
            system: it.spec?.system,
            color: it.spec?.color,
            discount: it.spec?.discount ?? 0,
            markup: it.spec?.markup ?? 0,
            schema,
          },
          quantity: it.quantity,
        // Контекст заказа нужен спецификациям: правила уровня «этот заказ»
        // и «новые заказы» отбираются по номеру и дате создания заказа.
        }, { id: order.id, createdAt: order.createdAt ?? order.created_at });
        // Имя позиции сохраняем: пересчёт не должен его переименовывать
        p.item.name = it.name;
        // Цвета принадлежат позиции, а не расчёту. `prepareOrderItem` собирает
        // спецификацию заново из схемы и системного цвета, а двухцветная
        // раскраска (снаружи RAL, изнутри дерево) живёт только в payload.
        // Без этой подстановки «Обновить расчёт» стирал выбранные цвета:
        // чертёж терял оформление, и его приходилось задавать заново.
        if (it.spec?.colors) p.item.spec.colors = it.spec.colors;
        prepared.push({ orderId: order.id, itemId: it.id, item: p.item });
      } catch (e) {
        failed.push({ order: order.number, name: it.name, reason: e.message });
      }
    }
  }

  // Хоть одна позиция не посчиталась — не пишем ничего: полупересчитанный
  // заказ хуже, чем непересчитанный.
  if (failed.length) return { updated: 0, failed, skipped, before: 0, after: 0, prepared: 0 };

  // Пересчитывать нечего — не открываем транзакцию зря
  if (!prepared.length) return { updated: 0, failed, skipped, before: 0, after: 0, prepared: 0 };

  const touched = new Set();
  db.exec('BEGIN');
  try {
    for (const p of prepared) {
      store.updateOrderItem(db, p.orderId, p.itemId, p.item);
      touched.add(p.orderId);
    }
    for (const orderId of touched) store.recalcOrderTotal(db, orderId);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    return { updated: 0, failed: [{ order: '-', name: '-', reason: e.message }], skipped, before: 0, after: 0, prepared: 0 };
  }

  let before = 0;
  let after = 0;
  for (const order of orders) {
    if (!touched.has(order.id)) continue;
    before += order.total ?? 0;
    after += store.getOrder(db, order.id)?.total ?? 0;
  }
  return { updated: touched.size, failed, skipped, before, after, prepared: prepared.length };
}

/** Пересчитать все заказы в стадии «Черновик». */
function recalcDrafts(db, systemId = null) {
  // listOrders не умеет фильтр по статусу — берём рабочий список и отбираем
  // черновики сами. Архивные уже исключены внутри listOrders.
  let drafts = store.listOrders(db)
    .filter((o) => o.status === 'draft' && !o.readonly)
    .map((o) => store.getOrder(db, o.id))
    .filter(Boolean);

  // Только заказы этой системы.
  //
  // Настройки конструктива принадлежат системе, и правка ПВХ не должна
  // трогать деревянные заказы — ни суммы, ни дату изменения. Пересчёт чужого
  // заказа не только лишняя работа: он меняет updated_at и может подставить
  // позиции другие размеры, если в позиции система не записана.
  //
  // Позиция без системы (старые заказы) считается по системе по умолчанию:
  // до появления систем все настройки были её.
  if (systemId) {
    const defId = defaultSystemId(db);
    const systemOf = (item) => resolveSystemId(db, item.spec?.system) ?? defId;
    drafts = drafts.filter((o) => (o.items ?? []).some((it) => systemOf(it) === systemId));
  }
  return { ...recalcOrders(db, drafts), orders: drafts.length };
}

/**
 * Собрать элементы изделия, к которым можно привязать спецификацию.
 *
 * Разные типы лежат в разных массивах геометрии и меряются по-разному:
 * профили, штапик и накладки — длиной, заполнения — площадью, фурнитура —
 * штуками. Приводим их к одному виду, чтобы правила считались одинаково.
 *
 * `groupLabel` — человекочитаемое название группы («Накладка рамы»,
 * «Профиль створки»). По нему интерфейс объясняет, на что подействует
 * правило: одна спецификация на все стороны одной детали, но не на детали
 * другого вида.
 *
 * @param {Object} geo — результат buildGeometry
 * @param {Object} spec — готовая спецификация (из неё берём фурнитуру)
 * @param {Object} schema — схема изделия (из неё берём выбор заполнений)
 * @param {(materialId:string)=>string|null} [nameOf] — название материала по id
 * @returns {Array<{elm, elm_type, nom, label, groupLabel, measure}>}
 */
export function collectSpecElements(geo, spec, schema, nameOf = null) {
  const out = [];
  // Удалённые с чертежа элементы не попадают ни в строки спецификации,
  // ни в сопутствующие материалы: иначе материал удалённой детали остался
  // бы в спецификации изделия.
  const alive = (el) => !(el && el._removed);
  const lenMeasure = (len) => ({ lenMm: Math.round((Number(len) || 0) * 1000) });
  const nameById = (id) => {
    if (!id || !nameOf) return null;
    try { return nameOf(id); } catch { return null; }
  };

  // Профили рамы, створок и импостов. Марка (nom) у каждого вида своя, поэтому
  // спецификация рамы не попадёт на створку. Стороны в группу не входят.
  const PROFILE_LABEL = { 'Рама': 'Профиль рамы', 'Створка': 'Профиль створки', 'Импост': 'Импост' };
  for (const p of (geo.profiles || []).filter(alive)) {
    out.push({
      elm: p.elm,
      specKey: p.specKey ?? null,
      pos: p.pos ?? null,
      elm_type: p.elm_type,
      nom: p.nom ?? null,
      label: `${p.elm_type}${p.pos ? ' ' + String(p.pos).toLowerCase() : ''}`,
      groupLabel: PROFILE_LABEL[p.elm_type] ?? p.elm_type,
      measure: lenMeasure(p.len),
    });
  }
  // Штапик. Длину берём из поля len — там она уже с учётом торцов; гипотенуза
  // по координатам короче на толщину штапика и давала расхождение с тем, что
  // показывает окно спецификации.
  for (const s of (geo.shtapik || []).filter(alive)) {
    const fromLen = Number(s.len) || 0;
    const fromBox = Math.hypot((s.x2 ?? 0) - (s.x1 ?? 0), (s.y2 ?? 0) - (s.y1 ?? 0)) / 1000;
    out.push({
      elm: s.elm,
      specKey: s.specKey ?? null,
      pos: s.pos ?? null,
      elm_type: 'Штапик',
      nom: s.nom ?? null,
      label: 'Штапик',
      groupLabel: 'Штапик',
      measure: lenMeasure(fromLen || fromBox),
    });
  }
  // Алюминиевые накладки. В геометрии они помечены как «Ряд» (полоса
  // накладок вдоль стороны), но для спецификации это тип «Накладка».
  // Вид накладки (kind) задаёт группу: у рамы, створки и импоста свои марки,
  // поэтому и спецификации у них разные. Стороны одной детали — одна группа.
  // Длину берём из len: она уже в метрах и учитывает реальную протяжённость
  // полосы. Координаты дают габарит по осям и для косых полос короче.
  const ONLAY_LABEL = {
    frame: 'Накладка рамы',
    sash: 'Накладка створки',
    impost: 'Накладка импоста',
    'erker-onlay': 'Накладка эркера',
  };
  for (const o of (geo.onlays || []).filter(alive)) {
    out.push({
      elm: o.elm,
      specKey: o.specKey ?? null,
      pos: o.pos ?? null,
      elm_type: 'Накладка',
      nom: o.nom ?? null,
      label: ONLAY_LABEL[o.kind] ?? 'Накладка',
      groupLabel: ONLAY_LABEL[o.kind] ?? 'Накладка',
      measure: lenMeasure(o.len),
    });
  }
  // Заполнения: мера — площадь. Наименование берём из выбора пользователя
  // для этой полости: в самой геометрии nom у стекла не проставляется, а
  // правило спецификации привязано к марке заполнения. Разные стеклопакеты —
  // разные группы, поэтому в подписи показываем марку.
  // Длину тоже отдаём — это периметр полости: к заполнению можно добавить
  // профиль или штапик, и его количество считается по погонным метрам.
  const contourByCnstr = new Map((schema?.constructions || []).map((c) => [c.cnstr, c]));
  for (const g of (geo.glasses || []).filter(alive)) {
    const w = Math.abs((g.x2 ?? 0) - (g.x1 ?? 0));
    const h = Math.abs((g.y2 ?? 0) - (g.y1 ?? 0));
    const insert = g.nom ?? contourByCnstr.get(g.cnstr)?.insert ?? null;
    const mark = nameById(insert);
    out.push({
      elm: g.elm,
      specKey: g.specKey ?? null,
      pos: g.pos ?? null,
      elm_type: 'Заполнение',
      nom: insert,
      label: mark ? `Заполнение «${mark}»` : 'Заполнение',
      groupLabel: mark ? `Заполнение «${mark}»` : 'Заполнение',
      measure: { areaM2: (w * h) / 1e6, lenMm: Math.round(2 * (w + h)) },
    });
  }
  // Приставные профили: добор, эркер, соединитель рам. Крепятся снаружи к
  // стороне рамы, длина полосы равна длине стороны изделия. Группа — вид
  // профиля вместе с его материалом: добор 100 мм и добор 150 мм — разные
  // марки, а доборы лев и прав одного материала — одна группа.
  const ATTACH_LABEL = {
    dobor: 'Добор',
    erker: 'Эркер',
    connector: 'Соединитель рам',
  };
  for (const at of (geo.attachments || []).filter(alive)) {
    const groupLabel = ATTACH_LABEL[at.kind] ?? at.elm_type ?? 'Приставной профиль';
    const side = at.side ? String(at.side).toLowerCase() : '';
    out.push({
      elm: at.elm,
      specKey: at.specKey ?? null,
      pos: at.side ?? null,
      elm_type: at.elm_type,
      nom: at.nom ?? null,
      label: side ? `${groupLabel} ${side}` : groupLabel,
      groupLabel,
      measure: lenMeasure(at.len),
    });
  }
  // Фурнитура: мера — количество комплектов. Номера элемента у неё нет, зато
  // есть артикул комплекта — он и служит маркой группы: разные комплекты
  // считаются разными группами.
  const hwSeen = new Map();
  for (const line of spec?.lines ?? []) {
    if (line.kind !== 'hardware') continue;
    const key = line.article || line.name;
    const prev = hwSeen.get(key);
    if (prev) { prev.measure.count += 1; continue; }
    const row = {
      elm: null,
      elm_type: 'Фурнитура',
      nom: line.article || null,
      label: `Фурнитура «${line.name}»`,
      groupLabel: `Фурнитура «${line.name}»`,
      measure: { count: 1 },
    };
    hwSeen.set(key, row);
    out.push(row);
  }
  return out;
}

/**
 * Заказ в том виде, в каком его отдаёт API.
 *
 * Кроме суммы в рублях добавляет сводную спецификацию: одинаковый материал из
 * всех позиций одной строкой. Без неё в карточке заказа видно только состав
 * каждой позиции отдельно, и «сколько всего саморезов» приходится складывать
 * вручную.
 */
function orderWithSummary(order, db = null) {
  // Название системы у каждой позиции.
  //
  // В заказе хранится только id системы (spec.system): название может
  // измениться, и дублировать его в payload значит однажды показать старое.
  // Но карточке заказа и отчётам нужно именно название — и запрещено
  // менять систему из карточки, поэтому оно приходит готовым и только на
  // чтение.
  const withSystem = db ? attachSystemNames(db, order) : order;
  return {
    ...withSystem,
    totalRub: fromCents(withSystem.total),
    specSummary: aggregateOrderSpec(withSystem),
  };
}

/**
 * Проставить позициям заказа id и название системы.
 *
 * Одна выборка систем на весь заказ: у заказа из 20 окон не должно уходить
 * 20 запросов в базу. Позиция без системы (старый заказ) получает систему по
 * умолчанию — до появления систем все настройки были её, и карточка должна
 * показывать то же, по чему изделие считалось.
 */
function attachSystemNames(db, order) {
  let byId = new Map();
  let defId = null;
  try {
    byId = new Map(listSystems(db).map((s) => [s.id, s.name]));
    defId = defaultSystemId(db);
  } catch {
    // База без таблицы систем — карточка работает без колонки системы.
    return order;
  }
  const nameOf = (sid) => byId.get(sid) ?? null;
  // Настройки конструктива — по одной выборке на систему. Эскизы в карточке
  // заказа рисуются движком, который читает размеры профилей из общего
  // состояния. В заказе бывают окна разных систем, поэтому клиенту нужны
  // настройки КАЖДОЙ позиции, а не те, что последними открыты в конструкторе.
  // Иначе эскиз «Безрамного остекления» рисовался бы по размерам ОДА (или
  // наоборот) — так и было, пока настройки не передавались вместе с заказом.
  const constrCache = new Map();
  const constrOf = (sid) => {
    if (!sid) return null;
    if (!constrCache.has(sid)) {
      let values = {};
      try { values = getConstructive(db, sid)?.values ?? {}; } catch { values = {}; }
      constrCache.set(sid, values);
    }
    return constrCache.get(sid);
  };
  return {
    ...order,
    items: (order.items ?? []).map((it) => {
      // spec.system может быть id, артикулом или названием — resolveSystemId
      // разбирает все три, поэтому сначала пробуем прямое совпадение (это
      // обычный случай), и только потом разрешаем.
      const raw = it.spec?.system ?? null;
      const sid = (raw && byId.has(raw)) ? raw : (resolveSystemId(db, raw) ?? defId);
      return { ...it, systemId: sid, systemName: nameOf(sid), constr: constrOf(sid) };
    }),
  };
}

/**
 * Данные для КП с эскизами: названия фурнитуры и типы открывания.
 *
 * Позиция заказа хранит только ссылки на пресеты фурнитуры (UUID). В печатной
 * форме нужны человеческие названия, поэтому собираем два словаря:
 *   furnNames — ссылка → «система · название» для строки «Тип фурнитуры»;
 *   furnTypes — ссылка → тип открывания, чтобы движок нарисовал правильные
 *               треугольники (поворот / откидывание / поворотно-откидное).
 *
 * @param {object} db
 * @returns {{furnNames: Map<string,string>, furnTypes: Map<string,string>}}
 */
export function proposalOptions(db) {
  const furnNames = new Map();
  const furnTypes = new Map();
  const handleSvg = new Map();
  // Ссылки ПРЕСЕТОВ (is_set = 0) — ровно то, что конструктор считает
  // известной фурнитурой. Чертёж по этому набору отличает «фурнитура задана»
  // от «ссылка устарела»: у створки с удалённым пресетом не должно быть
  // треугольников открывания. Наборы (is_set = 1) в этот набор не входят —
  // их в конструкторе выбрать нельзя, поэтому и ссылка на них невалидна.
  const furnPresets = new Set();
  try {
    // Берём все непустые узлы каталога, а не только пресеты: в схеме может
    // оказаться ссылка и на пресет (is_set = 0), и на сам набор (is_set = 1).
    // Папки пропускаем — у них нет ни состава, ни типа открывания.
    const rows = db.prepare(`
      SELECT ref, code, name, system_name, open_type, is_set
        FROM furn_sets
       WHERE is_folder = 0
    `).all();
    for (const p of rows) {
      if (!p?.ref) continue;
      // system_name — семейство фурнитуры («G-U SCF»), name — конкретный
      // комплект. Печатаем оба: по одному названию непонятно, чей это пресет.
      const label = p.system_name ? `${p.system_name} · ${p.name}` : p.name;
      furnNames.set(p.ref, label);
      if (p.open_type) furnTypes.set(p.ref, p.open_type);
      if (!p.is_set) furnPresets.add(p.ref);
    }
  } catch {
    // Каталог фурнитуры может быть не импортирован — печатаем без названий.
  }
  try {
    // Контуры ручек для эскиза. Движок рисует ручку настоящим SVG-путём из
    // базы визуализации (viz_elements.svg_path), а не условным значком —
    // иначе на печати была бы не та ручка, что выбрана в изделии.
    const rows = db.prepare(`
      SELECT ref, svg_path FROM viz_elements
       WHERE svg_path IS NOT NULL AND TRIM(svg_path) <> ''
    `).all();
    for (const r of rows) if (r?.ref && r.svg_path) handleSvg.set(r.ref, r.svg_path);
  } catch {
    // Таблицы визуализации может не быть — эскиз напечатается без ручки.
  }
  return { furnNames, furnTypes, furnPresets, handleSvg };
}

export function createServer(db) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method ?? 'GET';

    const cookies = parseCookies(req.headers.cookie);
    const session = getSession(db, cookies.okna_sid ?? null);
    const user = session?.user ?? null;

    try {
      if (method === 'GET' && path === '/api/health') {
        return json(res, 200, { ok: true, service: 'oknaprofi', version: appVersion(), time: new Date().toISOString() });
      }

      // ─── Аутентификация ───
      if (method === 'POST' && path === '/api/auth/login') {
        const body = await readBody(req);
        const found = authenticate(db, body.login, body.password);
        if (!found) {
          writeAudit(db, { actor: String(body.login ?? '').slice(0, 64) || 'anonymous', action: 'auth.failed', entity: 'auth' });
          return fail(res, 401, 'bad_credentials', 'неверный логин или пароль');
        }
        writeAudit(db, { actor: found.login, action: 'auth.login', entity: 'auth', entityId: found.id });
        const created = createSession(db, found.id);
        res.setHeader('Set-Cookie', sessionCookie(created.token, Math.floor(SESSION_TTL_MS / 1000)));
        return json(res, 200, { ok: true, user: found });
      }

      if (method === 'POST' && path === '/api/auth/logout') {
        destroySession(db, cookies.okna_sid ?? null);
        res.setHeader('Set-Cookie', clearCookie());
        return json(res, 200, { ok: true });
      }

      if (method === 'GET' && path === '/api/auth/me') {
        if (!user) return fail(res, 401, 'unauthenticated', 'требуется вход');
        // Версия вместе с профилем: интерфейс показывает её в верхнем баре
        // и не делает ради этого отдельный запрос.
        return json(res, 200, { ok: true, user, version: appVersion() });
      }

      // ─── Защита API ───
      if (path.startsWith('/api') && !user) {
        return fail(res, 401, 'unauthenticated', 'требуется вход');
      }
      const requireRole = (role) => {
        if (!user) throw Object.assign(new Error('требуется вход'), { status: 401, code: 'unauthenticated' });
        if (!roleAtLeast(user.role, role)) {
          throw Object.assign(new Error(`недостаточно прав: нужна роль ${role} или выше`), { status: 403, code: 'forbidden' });
        }
      };

      /**
       * Запрет записи в заказ по его статусу.
       *
       * «Согласовано» и «В производство» — статусы только на чтение: заказ
       * остаётся в списке и открывается, но менять окна, количества и разделы
       * нельзя. Проверка стоит на сервере, а не только в интерфейсе: иначе
       * запрет обходился бы прямым запросом к API.
       *
       * 409 Conflict, а не 403: прав у пользователя достаточно, мешает
       * состояние документа. Клиент по коду понимает, что надо показать
       * подсказку «верните в черновик», а не «нет доступа».
       */
      const requireWritable = (order) => {
        if (!store.isOrderReadonly(order)) return;
        throw Object.assign(
          new Error(`заказ ${order.number} в статусе «${store.statusLabel(order.status)}» — запись запрещена. Верните заказ в черновик`),
          { status: 409, code: 'order_readonly', details: { status: order.status } },
        );
      };

      if (method === 'GET' && path === '/api/catalog') {
        return json(res, 200, {
          ok: true,
          profileSystems: store.listProfileSystems(db),
          profiles: store.listCatalog(db, 'profile'),
          hardware: store.listCatalog(db, 'hardware'),
          glazing: store.listCatalog(db, 'glazing'),
        });
      }

      // Каталог для конструктора — из новой базы номенклатуры материалов.
      // Профили, фурнитура, заполнения и цвета берутся из mat_items по группам,
      // значения характеристик расшифровываются в плоские поля — клиенту
      // удобнее, и он не зависит от устройства справочника характеристик.
      if (method === 'GET' && path === '/api/catalog/db') {
        // Каталог строится по системе: у ПВХ свои профили, заполнения и цвета.
        // Без ?system берём систему по умолчанию — прежнее поведение.
        const catalogSystemId = resolveSystemId(db, url.searchParams.get('system'));
        const loadGroup = (groupId) => mat.listItems(db, { group: groupId, limit: 5000, system: catalogSystemId });

        const flatten = (it) => {
          const out = {
            ref: it.legacy_ref || it.id,
            id: it.code || it.id,
            name: it.name,
            priceCents: it.price_cents,
            // Группа и единица — готовыми названиями: клиент показывает их
            // в подсказке на холсте и в карточке материала как есть.
            group: it.group_name || '',
            unit: it.unit_name || '',
            legacyClass: it.legacy_class || '',
          };
          for (const v of it.values ?? []) {
            const val = v.value_num ?? v.value_text ?? (v.value_bool ? 1 : 0);
            // Код характеристики в нижнем регистре — так проще обращаться
            out[v.attr_code] = val;
          }
          return out;
        };

        const profiles = loadGroup('mg-profiles').map(flatten);
        const hardware = loadGroup('mg-hardware').map(flatten);
        const inserts = loadGroup('mg-glazing').map(flatten);
        const colors = loadGroup('mg-colors').map(flatten);

        // Прочие группы — по единице измерения.
        //
        // Справочник материалов шире трёх групп, которые конструктор знал
        // изначально: армировка, створки, импосты, штапики, подкладки,
        // соединители, пороги. В прайсе поставщика это отдельные группы, и
        // без этого шага такие материалы лежали бы в базе, но в панели
        // каталога и в расчёте их не было бы видно.
        //
        // Роль — по единице, а не по названию группы: профиль продаётся
        // метрами, фурнитура — штуками, заполнение — квадратными метрами.
        // Так новая группа попадает в нужный раздел без правки кода.
        const knownRefs = new Set(
          [...profiles, ...hardware, ...inserts, ...colors].map((r) => r.ref),
        );
        for (const it of mat.listItems(db, { limit: 10000, system: catalogSystemId })) {
          const row = flatten(it);
          if (knownRefs.has(row.ref)) continue;
          knownRefs.add(row.ref);
          if (it.unit === 'm2') inserts.push(row);
          else if (it.unit === 'mp' || it.unit === 'm') profiles.push(row);
          else hardware.push(row);
        }

        return json(res, 200, {
          ok: true,
          source: 'materials',
          profiles: { total: profiles.length, rows: profiles },
          hardware: { total: hardware.length, rows: hardware },
          inserts: { total: inserts.length, rows: inserts },
          colors: { total: colors.length, rows: colors },
          productionParams: { total: 0, rows: [] },
        });
      }

      if (method === 'POST' && path === '/api/catalog/import') {
        requireRole('admin');
        const body = await readBody(req);
        let systems = 0, items = 0;
        store.tx(db, () => {
          for (const ps of Object.values(body.profileSystems ?? {})) { store.upsertProfileSystem(db, ps); systems += 1; }
          for (const kind of ['profiles', 'hardware', 'glazing']) {
            const k = kind === 'profiles' ? 'profile' : kind === 'hardware' ? 'hardware' : 'glazing';
            for (const item of Object.values(body[kind] ?? {})) { store.upsertCatalogItem(db, k, item); items += 1; }
          }
        });
        return json(res, 200, { ok: true, profileSystems: systems, catalogItems: items });
      }

      if (method === 'POST' && path === '/api/calc') {
        const body = await readBody(req);
        if (!body.product) return fail(res, 400, 'bad_request', 'нужно поле product');
        // Конструктор присылает номер заказа, если окно открыто из заказа:
        // от него зависят правила уровня «этот заказ» и «новые заказы».
        const ctxOrder = body.orderNumber
          ? store.getOrder(db, /^\d+$/.test(String(body.orderNumber)) ? Number(body.orderNumber) : String(body.orderNumber))
          : null;
        const { geom, spec } = calcProduct(db, body.product, ctxOrder
          ? { id: ctxOrder.id, createdAt: ctxOrder.createdAt }
          : null);
        return json(res, 200, {
          ok: true,
          outer: geom.outer,
          panels: geom.panels,
          mullions: geom.mullions.length,
          lines: spec.lines.map((l) => ({ ...l, sumRub: fromCents(l.sum), unitPriceRub: fromCents(l.unitPrice) })),
          subtotalRub: fromCents(spec.subtotal),
          total: spec.total,
          totalRub: fromCents(spec.total),
          totals: spec.totals,
          warnings: spec.warnings,
        });
      }

      if (method === 'GET' && path === '/api/orders') {
        // ?archived=1 — архивные заказы. По умолчанию только рабочие:
        // «удалённый» заказ пропадает из списка, но остаётся в базе.
        const archived = url.searchParams.get('archived') === '1';
        return json(res, 200, {
          ok: true,
          orders: store.listOrders(db, { archived }).map((o) => ({ ...o, totalRub: fromCents(o.total) })),
        });
      }

      // Перенести заказ в архив («удалить» без потери данных)
      const archiveMatch = /^\/api\/orders\/([^/]+)\/archive$/.exec(path);
      if (method === 'POST' && archiveMatch) {
        requireRole('manager');
        const key = decodeURIComponent(archiveMatch[1]);
        const order = store.getOrder(db, /^\d+$/.test(key) ? Number(key) : key);
        if (!order) return fail(res, 404, 'not_found', `заказ "${key}" не найден`);
        if (order.archivedAt) return fail(res, 400, 'already_archived', 'заказ уже в архиве');

        const body = await readBody(req);
        store.archiveOrder(db, order.id, { actor: user.login, reason: body.reason ?? null });
        writeAudit(db, {
          actor: user.login, action: 'order.archive', entity: 'order', entityId: order.number,
          details: { reason: body.reason ?? null, items: order.items.length },
        });
        const updated = store.getOrder(db, order.id);
        return json(res, 200, { ok: true, order: orderWithSummary(updated, db) });
      }

      // Вернуть заказ из архива
      const restoreMatch = /^\/api\/orders\/([^/]+)\/restore$/.exec(path);
      if (method === 'POST' && restoreMatch) {
        requireRole('manager');
        const key = decodeURIComponent(restoreMatch[1]);
        const order = store.getOrder(db, /^\d+$/.test(key) ? Number(key) : key);
        if (!order) return fail(res, 404, 'not_found', `заказ "${key}" не найден`);
        if (!order.archivedAt) return fail(res, 400, 'not_archived', 'заказ не в архиве');

        store.restoreOrder(db, order.id);
        writeAudit(db, {
          actor: user.login, action: 'order.restore', entity: 'order', entityId: order.number,
        });
        const updated = store.getOrder(db, order.id);
        return json(res, 200, { ok: true, order: orderWithSummary(updated, db) });
      }

      // Смена статуса заказа: черновик ↔ согласовано ↔ в производство.
      // Разрешена всегда (в том числе из «только чтение»), иначе заказ нельзя
      // было бы вернуть в черновик и исправить.
      const statusMatch = /^\/api\/orders\/([^/]+)\/status$/.exec(path);
      if (method === 'POST' && statusMatch) {
        requireRole('manager');
        const key = decodeURIComponent(statusMatch[1]);
        const order = store.getOrder(db, /^\d+$/.test(key) ? Number(key) : key);
        if (!order) return fail(res, 404, 'not_found', `заказ "${key}" не найден`);

        const body = await readBody(req);
        const next = body.status;
        if (!store.ORDER_STATUS_CODES.includes(next)) {
          return fail(res, 400, 'bad_status', `неизвестный статус "${next}"; допустимы: ${store.ORDER_STATUS_CODES.join(', ')}`);
        }

        const changed = store.setOrderStatus(db, order.id, next);
        if (changed) {
          writeAudit(db, {
            actor: user.login, action: 'order.status', entity: 'order', entityId: order.number,
            details: { from: order.status, to: next },
          });
        }
        const updated = store.getOrder(db, order.id);
        return json(res, 200, {
          ok: true,
          changed,
          order: orderWithSummary(updated, db),
        });
      }

      if (method === 'POST' && path === '/api/orders') {
        requireRole('manager');
        const body = await readBody(req);
        const items = body.items ?? [];
        if (!Array.isArray(items) || items.length === 0) return fail(res, 400, 'bad_request', 'нужен непустой items');

        // Сначала считаем всё — заказ создаётся только если расчёт удался целиком.
        const prepared = items.map((it) => prepareOrderItem(db, it));
        const total = sumCents(prepared.map((p) => p.total));

        const id = store.tx(db, () => {
          const number = store.createOrder(db, {
            number: store.nextOrderNumber(db), customer: body.customer ?? null, note: body.note ?? null, total,
            // Автор записи: без него многопользовательский режим не отличить
            // от однопользовательского — не видно, кто завёл заказ.
            createdBy: user.login,
          });
          for (const p of prepared) store.addOrderItem(db, number, { ...p.item, createdBy: user.login });
          return number;
        });

        const order = store.getOrder(db, id);
        writeAudit(db, { actor: user.login, action: 'order.create', entity: 'order', entityId: order.number, details: { total: order.total, items: order.items.length } });
        return json(res, 201, { ok: true, order: orderWithSummary(order, db) });
      }

      // Добавить ещё одно окно в существующий заказ.
      // Заказ на несколько разных изделий собирается здесь: конструктор
      // сохраняет текущее окно как новую позицию, не создавая новый заказ.
      const addItemMatch = /^\/api\/orders\/([^/]+)\/items$/.exec(path);
      if (method === 'POST' && addItemMatch) {
        requireRole('manager');
        const key = decodeURIComponent(addItemMatch[1]);
        const order = store.getOrder(db, /^\d+$/.test(key) ? Number(key) : key);
        if (!order) return fail(res, 404, 'not_found', `заказ "${key}" не найден`);
        requireWritable(order);

        const body = await readBody(req);
        const p = prepareOrderItem(db, body);

        store.tx(db, () => {
          store.addOrderItem(db, order.id, { ...p.item, createdBy: user.login });
          store.recalcOrderTotal(db, order.id);
        });

        const updated = store.getOrder(db, order.id);
        writeAudit(db, {
          actor: user.login, action: 'order.item.add', entity: 'order', entityId: order.number,
          details: { name: p.item.name, width: p.item.width, height: p.item.height },
        });
        return json(res, 201, { ok: true, order: orderWithSummary(updated, db) });
      }

      // Заменить сохранённое окно результатом правки в конструкторе.
      const itemMatch = /^\/api\/orders\/([^/]+)\/items\/(\d+)$/.exec(path);
      if (method === 'PUT' && itemMatch) {
        requireRole('manager');
        const key = decodeURIComponent(itemMatch[1]);
        const itemId = Number(itemMatch[2]);
        const order = store.getOrder(db, /^\d+$/.test(key) ? Number(key) : key);
        if (!order) return fail(res, 404, 'not_found', `заказ "${key}" не найден`);
        requireWritable(order);

        const existing = store.getOrderItem(db, order.id, itemId);
        if (!existing) return fail(res, 404, 'not_found', `позиция ${itemId} в заказе "${key}" не найдена`);

        const body = await readBody(req);
        const p = prepareOrderItem(db, body);
        // Имя позиции не должно «портиться» при пересохранении: конструктор
        // присылает product без name (имя живёт в заказе, а не в схеме), и без
        // этой подстановки позиция превращалась в безликое «Изделие».
        if (!body?.product?.name && existing.name) p.item.name = existing.name;
        // Количество тоже принадлежит заказу, а не окну. Конструктор всегда
        // присылает quantity=1 (он правит одно изделие), и без этой подстановки
        // правка эскиза обнуляла количество: в заказе было «×7», после
        // пересохранения окна становилось «×1». Менять количество — отдельный
        // PATCH, здесь его не трогаем.
        if (body?.quantity === undefined && existing.quantity) {
          p.item.quantity = existing.quantity;
          p.item.total = p.item.unitPrice * existing.quantity;
        }

        store.tx(db, () => {
          store.updateOrderItem(db, order.id, itemId, p.item);
          store.recalcOrderTotal(db, order.id);
        });

        const updated = store.getOrder(db, order.id);
        writeAudit(db, {
          actor: user.login, action: 'order.item.update', entity: 'order', entityId: order.number,
          details: { itemId, name: p.item.name, width: p.item.width, height: p.item.height },
        });
        return json(res, 200, { ok: true, order: orderWithSummary(updated, db) });
      }

      // Убрать окно из заказа
      if (method === 'DELETE' && itemMatch) {
        requireRole('manager');
        const key = decodeURIComponent(itemMatch[1]);
        const itemId = Number(itemMatch[2]);
        const order = store.getOrder(db, /^\d+$/.test(key) ? Number(key) : key);
        if (!order) return fail(res, 404, 'not_found', `заказ "${key}" не найден`);
        requireWritable(order);

        const removed = store.tx(db, () => {
          const ok = store.deleteOrderItem(db, order.id, itemId);
          if (ok) store.recalcOrderTotal(db, order.id);
          return ok;
        });
        if (!removed) return fail(res, 404, 'not_found', `позиция ${itemId} не найдена`);

        const updated = store.getOrder(db, order.id);
        writeAudit(db, {
          actor: user.login, action: 'order.item.delete', entity: 'order', entityId: order.number,
          details: { itemId },
        });
        return json(res, 200, { ok: true, order: orderWithSummary(updated, db) });
      }

      // Правка позиции без замены окна целиком.
      //
      // Три вида правок, и они намеренно разные по цене:
      //   name, quantity — только строка заказа, пересчёт не нужен;
      //   colors         — оформление, на состав и цену не влияет;
      //   furn           — тип фурнитуры: меняет состав комплекта и цену,
      //                    поэтому окно пересчитывается целиком.
      //
      // Отдельный метод, потому что PUT заменяет окно целиком и требует
      // product: для «+1 шт» гонять геометрию и спецификацию незачем.
      if (method === 'PATCH' && itemMatch) {
        requireRole('manager');
        const key = decodeURIComponent(itemMatch[1]);
        const itemId = Number(itemMatch[2]);
        const order = store.getOrder(db, /^\d+$/.test(key) ? Number(key) : key);
        if (!order) return fail(res, 404, 'not_found', `заказ "${key}" не найден`);
        requireWritable(order);

        const body = await readBody(req);
        const hasMeta = body.name !== undefined || body.quantity !== undefined;
        const hasColors = body.colors !== undefined;
        const hasFurn = body.furn !== undefined;
        if (!hasMeta && !hasColors && !hasFurn) {
          return fail(res, 400, 'bad_request',
            'нужно поле name, quantity, colors или furn');
        }
        if (body.name !== undefined && !String(body.name).trim()) {
          return fail(res, 400, 'bad_request', 'название позиции не может быть пустым');
        }
        const qty = body.quantity === undefined ? undefined : Number(body.quantity);
        if (qty !== undefined && (!Number.isFinite(qty) || qty < 1)) {
          return fail(res, 400, 'bad_request', 'количество должно быть целым числом ≥ 1');
        }

        const existing = store.getOrderItem(db, order.id, itemId);
        if (!existing) return fail(res, 404, 'not_found', `позиция ${itemId} не найдена`);
        // Payload читаем прямо из базы, а не из разобранного объекта: правка
        // цвета переписывает payload целиком, и потерять там схему изделия
        // означало бы потерять само окно. Сырые байты — единственный
        // источник, который точно содержит всё, что было сохранено.
        const rawRow = db.prepare('SELECT payload FROM order_item WHERE id = ? AND order_id = ?')
          .get(itemId, order.id);
        let existingSpec = null;
        try {
          existingSpec = rawRow?.payload ? JSON.parse(rawRow.payload) : null;
        } catch {
          return fail(res, 409, 'bad_payload',
            'сохранённые данные позиции повреждены — пересохраните окно из конструктора');
        }
        // Цвета живут в payload рядом со схемой и спецификацией. Если их там
        // нет — записывать некуда: позиция повреждена, и молча превратить её
        // в одну палитру значило бы потерять само окно.
        if (hasColors && !(existingSpec?.schema || existingSpec?.lines)) {
          return fail(res, 409, 'no_payload',
            'у позиции нет сохранённой схемы изделия — пересохраните окно из конструктора');
        }

        // ─── Тип фурнитуры ───
        // Меняем пресет у ВСЕХ створок изделия: в карточке заказа одна
        // колонка «Тип фурнитуры», и держать в одном окне разные комплекты
        // пользователь не просил. Состав и цена пересчитываются целиком —
        // от пресета зависит и набор деталей, и допуски по размеру и весу.
        let recalculated = null;
        if (hasFurn) {
          const schema = existingSpec?.schema;
          if (!schema || !Array.isArray(schema.constructions) || !schema.constructions.length) {
            return fail(res, 409, 'no_schema',
              'у позиции нет сохранённой схемы — тип фурнитуры менять нечем');
          }
          // Глухое окно: створок нет, фурнитуру ставить не на что. Иначе
          // пересчёт прошёл бы впустую, а пользователь решил бы, что комплект
          // применён.
          if (!schemaHasSashes(schema)) {
            return fail(res, 409, 'no_sashes',
              'в изделии нет створок — фурнитуру ставить не на что');
          }
          const furnRef = body.furn ? String(body.furn) : null;
          // Проверяем ссылку: неизвестный пресет дал бы пустой состав.
          if (furnRef) {
            const known = db.prepare('SELECT ref FROM furn_sets WHERE ref = ? AND is_set = 0')
              .get(furnRef);
            if (!known) return fail(res, 400, 'bad_request', 'такой фурнитуры нет в каталоге');
          }
          const nextSchema = JSON.parse(JSON.stringify(schema));
          for (const c of nextSchema.constructions) {
            // Створки и контуры, на которых уже стоит фурнитура
            if (Number(c.kind) === 5 || c.furn) c.furn = furnRef;
          }
          recalculated = prepareOrderItem(db, {
            product: {
              id: existing.productId,
              name: existingSpec?.name ?? existing.name,
              system: existingSpec?.system,
              color: existingSpec?.color,
              discount: existingSpec?.discount ?? 0,
              markup: existingSpec?.markup ?? 0,
              schema: nextSchema,
            },
            quantity: existing.quantity,
          }, { id: order.id, createdAt: order.created_at });
          recalculated.item.name = existing.name;
          // Оформление, выбранное в карточке, пересчёт не должен терять
          if (existingSpec?.colors) recalculated.item.spec.colors = existingSpec.colors;
        }

        const ok = store.tx(db, () => {
          if (recalculated) {
            store.updateOrderItem(db, order.id, itemId, recalculated.item);
            store.recalcOrderTotal(db, order.id);
            return true;
          }
          // Оформление: правим только payload, состав и цену не трогаем.
          if (hasColors) {
            const spec = { ...(existingSpec ?? {}) };
            spec.colors = normalizeItemColors(body.colors);
            store.updateOrderItemColors(db, order.id, itemId, spec);
          }
          if (hasMeta) {
            const changed = store.updateOrderItemMeta(db, order.id, itemId, {
              name: body.name === undefined ? undefined : String(body.name).trim(),
              quantity: qty,
            });
            // Количество меняет сумму позиции — итог заказа пересобираем.
            if (changed) store.recalcOrderTotal(db, order.id);
            return changed;
          }
          return true;
        });
        if (!ok) return fail(res, 404, 'not_found', `позиция ${itemId} не найдена`);

        const updated = store.getOrder(db, order.id);
        writeAudit(db, {
          actor: user.login, action: 'order.item.edit', entity: 'order', entityId: order.number,
          details: {
            itemId,
            name: body.name ?? null,
            quantity: qty ?? null,
            colors: hasColors ? body.colors : null,
            furn: hasFurn ? (body.furn ?? null) : null,
          },
        });
        return json(res, 200, { ok: true, order: orderWithSummary(updated, db) });
      }

      // Копировать окно: в этот же заказ или в другой.
      // Скопировать окно: в тот же заказ, в указанный или в новый.
      // Тело: { targetOrder?: 'OP-000002' } — копия уходит в этот заказ;
      //       { newOrder: true } — создаётся новый заказ с этой копией;
      //       пусто — копия остаётся в исходном заказе.
      const copyMatch = /^\/api\/orders\/([^/]+)\/items\/(\d+)\/copy$/.exec(path);
      if (method === 'POST' && copyMatch) {
        requireRole('manager');
        const key = decodeURIComponent(copyMatch[1]);
        const itemId = Number(copyMatch[2]);
        const order = store.getOrder(db, /^\d+$/.test(key) ? Number(key) : key);
        if (!order) return fail(res, 404, 'not_found', `заказ "${key}" не найден`);

        const body = await readBody(req);

        // ─── Копия в новый заказ ───
        // Нужна, когда исходный заказ закрыт на запись: править его нельзя, а
        // взять изделие в работу — можно. Новый заказ создаётся сразу с копией,
        // поэтому проверка «запись запрещена» на него не распространяется.
        if (body.newOrder) {
          if (!store.getOrderItem(db, order.id, itemId)) {
            return fail(res, 404, 'not_found', `позиция ${itemId} не найдена`);
          }
          const created = store.tx(db, () => {
            const number = store.nextOrderNumber(db);
            const id = store.createOrder(db, {
              number,
              customer: order.customer ?? null,
              note: `Копия окна из заказа ${order.number}`,
              status: 'draft',
              createdBy: user.login,
            });
            const newId = store.copyOrderItem(db, order.id, itemId, id);
            store.recalcOrderTotal(db, id);
            return { id, number, itemId: newId };
          });

          const fresh = store.getOrder(db, created.id);
          writeAudit(db, {
            actor: user.login, action: 'order.item.copy', entity: 'order', entityId: created.number,
            details: { itemId, newId: created.itemId, from: order.number, to: created.number, newOrder: true },
          });
          return json(res, 201, {
            ok: true,
            created: true,
            itemId: created.itemId,
            order: orderWithSummary(fresh, db),
            sourceOrder: orderWithSummary(order, db),
          });
        }

        const targetKey = body.targetOrder ? String(body.targetOrder).trim() : key;
        const target = targetKey === key
          ? order
          : store.getOrder(db, /^\d+$/.test(targetKey) ? Number(targetKey) : targetKey);
        if (!target) return fail(res, 404, 'not_found', `заказ-получатель "${targetKey}" не найден`);
        // Копирование пишет в заказ-получатель; источник может быть только
        // на чтение — из согласованного заказа копировать никто не запрещает.
        requireWritable(target);

        const newId = store.tx(db, () => {
          const id = store.copyOrderItem(db, order.id, itemId, target.id);
          if (id) store.recalcOrderTotal(db, target.id);
          return id;
        });
        if (!newId) return fail(res, 404, 'not_found', `позиция ${itemId} не найдена`);

        const updatedTarget = store.getOrder(db, target.id);
        const updatedSource = target.id === order.id ? updatedTarget : store.getOrder(db, order.id);
        writeAudit(db, {
          actor: user.login, action: 'order.item.copy', entity: 'order', entityId: target.number,
          details: { itemId, newId, from: order.number, to: target.number },
        });
        return json(res, 201, {
          ok: true,
          itemId: newId,
          order: orderWithSummary(updatedTarget, db),
          sourceOrder: orderWithSummary(updatedSource, db),
        });
      }

      // Журнал изменений (только администратор, блок 12.4)
      if (method === 'GET' && path === '/api/audit') {
        requireRole('admin');
        const entity = url.searchParams.get('entity') || null;
        const entityId = url.searchParams.get('entityId') || null;
        const limit = url.searchParams.get('limit') ?? 100;
        return json(res, 200, { ok: true, events: store.listAudit(db, { limit, entity, entityId }) });
      }

      // Пользователи (только администратор)
      if (method === 'GET' && path === '/api/users') {
        requireRole('admin');
        return json(res, 200, { ok: true, users: listUsers(db) });
      }

      if (method === 'POST' && path === '/api/users') {
        requireRole('admin');
        const body = await readBody(req);
        const created = createUser(db, {
          login: body.login, name: body.name, role: body.role ?? 'viewer', password: body.password,
        });
        writeAudit(db, { actor: user.login, action: 'user.create', entity: 'user', entityId: created.login, details: { role: created.role } });
        return json(res, 201, { ok: true, user: created });
      }

      // Правка пользователя: имя, роль, активность, сброс пароля.
      // Только администратор: иначе любой мог бы выдать себе роль.
      const userMatch = /^\/api\/users\/(\d+)$/.exec(path);
      if (method === 'PUT' && userMatch) {
        requireRole('admin');
        const id = Number(userMatch[1]);
        const body = await readBody(req);
        const updated = updateUser(db, id, {
          name: body.name,
          role: body.role,
          active: body.active,
          password: body.password || undefined,
        });
        writeAudit(db, {
          actor: user.login, action: 'user.update', entity: 'user', entityId: updated.login,
          details: {
            role: updated.role,
            active: updated.active,
            passwordChanged: Boolean(body.password),
          },
        });
        return json(res, 200, { ok: true, user: updated });
      }

      // Свой пароль: доступен любому вошедшему, старый пароль обязателен.
      if (method === 'POST' && path === '/api/auth/password') {
        const body = await readBody(req);
        changeOwnPassword(db, user.id, {
          currentPassword: body.currentPassword,
          newPassword: body.newPassword,
        });
        writeAudit(db, { actor: user.login, action: 'user.password', entity: 'user', entityId: user.login });
        // Сессии закрыты сменой пароля — выдаём новую текущему браузеру,
        // иначе пользователь выкинул бы сам себя на экран входа.
        destroySession(db, parseCookies(req.headers.cookie)[COOKIE_NAME]);
        const fresh = createSession(db, user.id);
        res.setHeader('Set-Cookie', sessionCookie(fresh.token, Math.floor(SESSION_TTL_MS / 1000)));
        return json(res, 200, { ok: true });
      }

      // Импорт прайса из CSV (только администратор)
      if (method === 'POST' && path === '/api/catalog/import-csv') {
        requireRole('admin');
        const body = await readBody(req);
        const kind = body.kind;
        if (!['profile', 'hardware', 'glazing'].includes(kind)) {
          return fail(res, 400, 'bad_request', 'kind должен быть profile | hardware | glazing');
        }
        if (!body.csv || typeof body.csv !== 'string') {
          return fail(res, 400, 'bad_request', 'нужно поле csv (текст файла)');
        }
        let parsed;
        try {
          parsed = parsePriceList(body.csv, kind);
        } catch (e) {
          return fail(res, 400, 'bad_csv', e.message);
        }
        const apply = body.dryRun !== true;
        if (apply && body.strict !== false && parsed.errors.length) {
          return json(res, 422, {
            ok: false, applied: false, delimiter: parsed.delimiter,
            items: parsed.items.length, errors: parsed.errors,
            error: { code: 'validation_failed', message: 'в прайсе есть ошибки; импорт отменён' },
          });
        }
        if (apply) {
          store.tx(db, () => {
            for (const it of parsed.items) store.upsertCatalogItem(db, kind, it);
            writeAudit(db, { actor: user.login, action: 'catalog.import', entity: 'catalog', entityId: kind, details: { items: parsed.items.length, delimiter: parsed.delimiter } });
          });
        }
        return json(res, 200, {
          ok: true, applied: apply, kind, delimiter: parsed.delimiter,
          items: parsed.items.length, errors: parsed.errors,
          headerMap: parsed.headerMap,
        });
      }

      // Список элементов визуализации (для UI)
      if (method === 'GET' && path === '/api/visualization') {
        const visElements = loadVisualizationElements(db);
        const list = listVisualizationElements(visElements);
        return json(res, 200, { ok: true, total: list.length, elements: list });
      }

      // Правила соединений (cat.cnns) — для движка соединений конструктора.
      // Шаблоны конструктора убраны: схема строится с нуля, соединения по правилам.
      // Размеры конструктива (мм): чтение — любому вошедшему, запись — администратору.
      //
      // Настройки принадлежат системе: ?system=<id> выбирает её. Без параметра
      // отдаём систему по умолчанию — так вёл себя прежний код, когда настройки
      // были одни на всех.
      if (method === 'GET' && path === '/api/constructive') {
        const systemId = resolveSystemId(db, url.searchParams.get('system'));
        const { values, colors, labels } = getConstructive(db, systemId);
        const system = systemId ? getSystem(db, systemId) : null;
        return json(res, 200, { ok: true, system, systemId, values, colors, labels });
      }
      if (method === 'PUT' && path === '/api/constructive') {
        requireRole('admin');
        const body = await readBody(req);
        const systemId = resolveSystemId(db, body.system ?? url.searchParams.get('system'));
        if (!systemId) return fail(res, 400, 'bad_request', 'в базе нет ни одной системы');
        const saved = saveConstructive(db, systemId, body);
        writeAudit(db, {
          actor: user.login, action: 'constructive.save', entity: 'constructive',
          entityId: systemId, details: { saved, system: systemId },
        });
        // Размеры конструктива входят в расчёт: ширина профиля меняет размеры
        // стекла и штапика, а значит и цену. После сохранения пересчитываем
        // черновики, иначе в заказах остались бы суммы по прежним размерам —
        // и пользователю пришлось бы жать «Обновить расчёт» в каждом заказе.
        let recalc = { updated: 0, orders: 0 };
        try {
          // Пересчитываем только заказы этой системы: у других систем свои
          // размеры профилей, и их изделия от правки не меняются.
          recalc = recalcDrafts(db, systemId);
        } catch (e) {
          console.warn('Не удалось пересчитать заказы после правки конструктива:', e.message);
        }
        return json(res, 200, { ok: true, saved, recalc });
      }

      // Палитры цветов из базы материалов (группа «Цвета и покрытия»),
      // разложенные по назначению слоя:
      //   ral     — алюминиевые накладки (RAL);
      //   sikkens — дерево (Sikkens);
      //   wood    — прочие тона дерева;
      //   textures — породы дерева для выбора текстуры.
      if (method === 'GET' && path === '/api/palettes') {
        // Палитра конструктора: цвета из группы mg-colors, разложенные по
        // назначению слоя. Вид цвета берём из характеристики «Вид цвета»
        // (её ставит инструмент «Цвета»), а если она пуста — по названию,
        // как было раньше: старые записи не должны поменять группу.
        const SERVICE = /^(как |любой$|без характеристики|по образцу|не включать|прозрачный$|бесцветный лак)/i;
        // Породы дерева: только они годятся как текстура (рисунок волокон).
        // Общие названия цветов («Белый», «Зеленый») породой не являются.
        const WOOD_SPECIES = /дуб|бук|сосн|орех|венге|ясен|кедр|лиственниц|пихт|клен|вишн|каштан|ироко|мербау|палисандр|^тик\b|ятоба|рябин|туя|кипарис|берез|кемпас|макоре|орегон|дуглас|махагон|бальза|гевея|зебрано|эбен|сандал|падук|анегри|сипо/i;
        const ral = [];
        const sikkens = [];
        const wood = [];
        const textures = [];
        const seenTexture = new Set();
        // Палитра — цвета текущей системы: в ПВХ породы дерева не нужны.
        const paletteSystemId = resolveSystemId(db, url.searchParams.get('system'));
        for (const c of colors.listColors(db, { system: paletteSystemId })) {
          const name = String(c.name || '').trim();
          if (!name || SERVICE.test(name)) continue;
          const item = { ref: c.id, id: c.code, name, hex: c.hex, ral: c.ral };
          if (c.kind === 'ral') { ral.push(item); continue; }
          if (c.kind === 'sikkens') { sikkens.push(item); continue; }
          // Остальное — тона дерева из справочника
          wood.push(item);
          // Признак «Доступен как текстура» задан явно — он главнее названия.
          // Не задан (старые записи) — решает название породы.
          const isTexture = c.texture === null ? WOOD_SPECIES.test(name) : c.texture;
          if (isTexture) {
            const key = name.toLowerCase();
            if (!seenTexture.has(key)) {
              seenTexture.add(key);
              textures.push({ ref: c.id, id: c.code, name, hex: c.hex });
            }
          }
        }
        return json(res, 200, { ok: true, ral, sikkens, wood, textures });
      }

      // ─── Цвета и покрытия: инструмент справочника ───
      // Чтение — любому вошедшему, запись — менеджеру: цвет попадает в палитру
      // конструктора, то есть влияет на изделия.
      if (method === 'GET' && path === '/api/colors') {
        const includeHidden = url.searchParams.get('hidden') === '1';
        return json(res, 200, {
          ok: true,
          colors: colors.listColors(db, { includeHidden }),
          kinds: colors.COLOR_KINDS,
        });
      }
      if (method === 'POST' && path === '/api/colors') {
        requireRole('manager');
        const body = await readBody(req);
        const r = colors.createColor(db, body);
        if (!r.ok) return fail(res, 400, 'bad_request', r.error);
        writeAudit(db, {
          actor: user.login, action: 'color.create', entity: 'mat_items', entityId: r.color.id,
          details: { name: r.color.name, kind: r.color.kind, hex: r.color.hex },
        });
        return json(res, 201, { ok: true, color: r.color });
      }
      const colorMatch = /^\/api\/colors\/([^/]+)$/.exec(path);
      if (colorMatch) {
        const id = decodeURIComponent(colorMatch[1]);
        if (method === 'PUT') {
          requireRole('manager');
          const body = await readBody(req);
          const r = colors.updateColor(db, id, body);
          if (!r.ok) return fail(res, 400, 'bad_request', r.error);
          writeAudit(db, {
            actor: user.login, action: 'color.update', entity: 'mat_items', entityId: id,
            details: { name: r.color.name, kind: r.color.kind, hex: r.color.hex, active: r.color.isActive },
          });
          return json(res, 200, { ok: true, color: r.color });
        }
      }

      // Материалы по умолчанию для изделия с нуля.
      // Ссылки — legacy_ref записей базы номенклатуры материалов (те же UUID,
      // что были в справочнике cat.nom), поэтому каталог находит их напрямую.
      if (method === 'GET' && path === '/api/builder/defaults') {
        return json(res, 200, {
          ok: true,
          materials: {
            frame: '0762aa77-3fc8-4e94-bbcc-e86896245434',   // Профиль рамы 66/78
            sash: 'd64f6ec2-07e6-11e6-8303-e67fda7f6b46',    // Профиль створки 81/78
            mullion: '6ec27444-0c52-11ed-9611-84f1e8809c54', // Профиль импоста 80/78 (правила врезки Т)
            sashLoad: 'e239a586-0d16-11ed-9611-84f1e8809c54', // Профиль штульпа 81/78
            shtapik: '53e5f69c-0c51-11ed-9611-84f1e8809c54',  // Штапик 40 мм
            onlayFrame: 'ed43acda-0931-11ed-9611-84f1e8809c54',  // Профиль алюминиевый рамы 66 мм (накладка рамы)
            onlaySash: '31fa32ae-0932-11ed-9611-84f1e8809c54',   // Профиль алюминиевый створки 39 мм (накладка створки)
            onlayMullion: '21c571fc-0d18-11ed-9611-84f1e8809c54', // Профиль алюминиевый импоста 118 мм (накладка импоста)
            // Накладка эркера: «Накладка импоста 124». У добора и соединителя
            // накладок нет — только у эркера, и длина накладки равна длине эркера.
            onlayErker: 'ded73d43-c51f-4a17-ab27-d7359abb9214',
            // Стандартный двухкамерный стеклопакет 48 мм. Без него спецификация
            // оставалась без заполнения: в полости пользователь его не выбирал.
            glazing: '8e401fec-bad7-11f0-a958-d15317ee7346',
          },
        });
      }

      // База ручек: элементы визуализации, изображающие ручку.
      // Ручка — отдельная деталь от фурнитуры: фурнитура задаёт механизм,
      // ручка — то, что видно на эскизе. В референсе это cat.elm_visualization,
      // у нас — таблица viz_elements. Отдаём вместе с SVG-путём: по нему
      // холст рисует настоящий контур ручки, а не схематичную засечку.
      if (method === 'GET' && path === '/api/handles') {
        const rows = db.prepare(
          `SELECT ref, code AS id, name, predefined_name, svg_path, elm_side, priority
             FROM viz_elements ORDER BY priority DESC, name`
        ).all();
        // Кириллицу в SQL LIKE искать нельзя (SQLite lower() её не знает),
        // поэтому фильтруем в JS.
        const items = rows
          .filter((r) => /ручк/i.test(r.name || '') && !/отверсти/i.test(r.name || ''))
          .map((r) => ({
            ref: r.ref,
            id: r.id || '',
            name: r.name,
            predefinedName: r.predefined_name || '',
            svg: r.svg_path || '',
            side: r.elm_side,
          }));
        return json(res, 200, { ok: true, items });
      }

      // Черновик фасада в SVG (для редактора)
      if (method === 'POST' && path === '/api/preview.svg') {
        const body = await readBody(req);
        if (!body.product) return fail(res, 400, 'bad_request', 'нужно поле product');
        // Чертёж — по тем же размерам конструктива, что и расчёт: для системы
        // изделия, а не для системы по умолчанию.
        applyConstructiveFromDb(db, undefined, body.product.system);
        // Сначала пробуем старый демо-каталог, потом системы/настройки
        let system = store.getProfileSystem(db, body.product.system);
        if (!system) system = loadProfileSystemFromDb(db, body.product.system);
        if (!system) return fail(res, 400, 'bad_request', `профильная система "${body.product.system}" не найдена`);
        const geom = computeGeometry({
          width: body.product.width, height: body.product.height, system,
          panels: body.product.panels ?? [],
          impostTree: body.product.impostTree,
        });
        const visElements = loadVisualizationElements(db);
        const svg = renderElevationSvg(geom, { visElements });
        res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' });
        return res.end(svg);
      }

      // ─── Спецификации элементов уровня типа ───
      // Правило привязано к системе, типу элемента и его наименованию, а не к
      // конкретному изделию. Система приходит параметром `system`: без неё
      // вернулись бы правила всех систем сразу, и в окне одной системы
      // показывались бы чужие материалы.
      if (method === 'GET' && path === '/api/spec-rules') {
        const orderNumber = url.searchParams.get('orderNumber');
        // Если передан заказ — помечаем каждое правило, действует ли оно на
        // него. Без этого интерфейс показывал бы правило «новые заказы» и в
        // старом заказе, хотя в расчёт оно там не попадает.
        const ctxOrder = orderNumber
          ? store.getOrder(db, /^\d+$/.test(orderNumber) ? Number(orderNumber) : orderNumber)
          : null;
        const ctx = orderNumber
          ? (ctxOrder ? { id: ctxOrder.id, createdAt: ctxOrder.createdAt } : { id: null, createdAt: null })
          : null;
        // Система не передана (старый клиент) — не сужаем список: без
        // фильтра вернутся правила всех систем, как было до появления
        // систем. resolveSystemId сам по себе подставил бы систему по
        // умолчанию, и правила остальных систем пропали бы из ответа.
        const systemParam = url.searchParams.get('system');
        const systemId = systemParam ? resolveSystemId(db, systemParam) : null;
        const rules = store.listSpecRules(db, {
          elmType: url.searchParams.get('elmType') || null,
          scope: url.searchParams.get('scope') || null,
          orderId: url.searchParams.get('orderId') ? Number(url.searchParams.get('orderId')) : null,
          systemId,
        }).map((r) => ({
          ...r,
          // active: null — контекст не запрошен, правило показываем как есть
          active: ctx === null ? null : store.specRuleAppliesToOrder(r, ctx),
        }));
        return json(res, 200, { ok: true, total: rules.length, rules });
      }

      if (method === 'POST' && path === '/api/spec-rules') {
        requireRole('manager');
        const body = await readBody(req);
        if (!body?.elmType || !body?.materialId) {
          return fail(res, 400, 'bad_request', 'нужны elmType и materialId');
        }
        // Система: правило принадлежит системе, в которой его завели. Без
        // явной системы берём систему элемента/материала или систему по
        // умолчанию — см. createSpecRule. Так правило не станет «общим» для
        // всех систем и перенесётся вместе с системой.
        const systemId = resolveSystemId(db, body.system) ?? defaultSystemId(db);
        // Область действия: по умолчанию «все заказы» — так работали правила
        // до появления выбора, и старый клиент не должен сломаться.
        const scope = store.SPEC_DB_SCOPES.includes(body.scope) ? body.scope : 'all';
        // Уровню «этот заказ» нужен конкретный заказ: без него правило
        // повисло бы и не попало никуда.
        let orderId = null;
        if (scope === 'order') {
          const order = body.orderNumber
            ? store.getOrder(db, /^\d+$/.test(String(body.orderNumber)) ? Number(body.orderNumber) : String(body.orderNumber))
            : null;
          if (!order) return fail(res, 400, 'bad_request', 'для области «этот заказ» нужен orderNumber');
          orderId = order.id;
        }
        // Один материал в одной системе, области и стороне — одна строка.
        // Повторное добавление того же материала туда же не должно удваивать
        // количество: обновляем существующее правило вместо второго. В
        // другой системе или на другой стороне — отдельное правило.
        const wantNom = body.nom ?? null;
        const wantPos = store.normalizeSpecRulePos(body.pos);
        const existing = store.listSpecRules(db, { elmType: body.elmType, scope, orderId, systemId })
          .find((r) => r.materialId === body.materialId
            && (r.nom ?? null) === wantNom
            && store.normalizeSpecRulePos(r.pos) === wantPos);
        const rule = existing
          ? store.updateSpecRule(db, existing.id, {
            name: body.name, article: body.article, unit: body.unit,
            priceCents: body.priceCents, rule: body.rule,
            factor: body.factor, stepMm: body.stepMm, formula: body.formula,
          })
          : store.createSpecRule(db, { ...body, scope, orderId, systemId, pos: wantPos });

        // Пересчёт зависит от охвата:
        //   all   — правило видят все заказы, пересчитываем все черновики;
        //   order — только этот заказ;
        //   new   — существующие заказы правило не видят, пересчитывать
        //           их бессмысленно и вредно: суммы бы не изменились, зато
        //           заказ помечался бы изменённым.
        let recalc;
        if (scope === 'order') {
          const order = store.getOrder(db, orderId);
          recalc = order ? recalcOrders(db, [order]) : { updated: 0, orders: 0 };
        } else if (scope === 'all') {
          // Правило действует в своей системе — чужие заказы не трогаем.
          recalc = recalcDrafts(db, systemId);
        } else if (scope === 'new') {
          recalc = { updated: 0, orders: 0, skipped: 'new-only' };
        } else {
          recalc = { updated: 0, orders: 0 };
        }

        writeAudit(db, {
          actor: user.login,
          action: existing ? 'spec.rule.update' : 'spec.rule.create',
          entity: 'spec_rule', entityId: rule.id,
          details: { elmType: rule.elmType, nom: rule.nom, pos: rule.pos, name: rule.name, rule: rule.rule, scope, orderId, systemId, replaced: Boolean(existing), recalc },
        });
        return json(res, existing ? 200 : 201, { ok: true, rule, scope, replaced: Boolean(existing), recalc });
      }

      const specRuleMatch = /^\/api\/spec-rules\/([^/]+)$/.exec(path);
      if (specRuleMatch) {
        const id = decodeURIComponent(specRuleMatch[1]);
        if (method === 'PATCH') {
          requireRole('manager');
          const body = await readBody(req);
          let rule;
          try {
            rule = store.updateSpecRule(db, id, body);
          } catch (e) {
            // Правило с такой же маркой, материалом и стороной уже есть:
            // уникальный индекс не даст завести дубль. Отвечаем понятно,
            // а не общим 500.
            if (/UNIQUE/i.test(String(e?.message))) {
              return fail(res, 409, 'spec_rule_exists', 'такое правило для этой стороны уже есть');
            }
            throw e;
          }
          if (!rule) return fail(res, 404, 'not_found', `правило "${id}" не найдено`);
          writeAudit(db, {
            actor: user.login, action: 'spec.rule.update', entity: 'spec_rule', entityId: id,
            details: { rule: rule.rule, factor: rule.factor, stepMm: rule.stepMm, pos: rule.pos },
          });
          return json(res, 200, { ok: true, rule });
        }
        if (method === 'DELETE') {
          requireRole('manager');
          const before = store.getSpecRule(db, id);
          const removed = store.deleteSpecRule(db, id);
          if (!removed) return fail(res, 404, 'not_found', `правило "${id}" не найдено`);
          // Убрали материал — заказы, которые его видели, должны вернуться
          // к сумме без него. Охват берём у самого правила: уровень «этот
          // заказ» трогает только свой заказ, «новые» — никого.
          let recalc = { updated: 0, orders: 0 };
          if (before?.scope === 'order' && before.orderId != null) {
            const order = store.getOrder(db, before.orderId);
            if (order) recalc = recalcOrders(db, [order]);
          } else if (before?.scope !== 'new') {
            // Правило принадлежит своей системе — пересчитываем только её
            // черновики (без системы — все, как было).
            recalc = recalcDrafts(db, before?.systemId ?? null);
          }
          writeAudit(db, { actor: user.login, action: 'spec.rule.delete', entity: 'spec_rule', entityId: id, details: { scope: before?.scope, recalc } });
          return json(res, 200, { ok: true, recalc });
        }
      }

      // ─── Обновить расчёт заказа ───
      // Пересчитывает позиции черновика по текущим ценам базы материалов и
      // текущим правилам спецификаций. Нужно после изменения цен или
      // спецификации: иначе в заказе остаются старые суммы.
      const recalcMatch = /^\/api\/orders\/([^/]+)\/recalc$/.exec(path);
      if (method === 'POST' && recalcMatch) {
        requireRole('manager');
        const key = decodeURIComponent(recalcMatch[1]);
        const order = store.getOrder(db, /^\d+$/.test(key) ? Number(key) : key);
        if (!order) return fail(res, 404, 'not_found', `заказ "${key}" не найден`);
        // Пересчитывать имеет смысл только черновик: в согласованном заказе
        // суммы зафиксированы, и молча их менять нельзя.
        requireWritable(order);

        const items = order.items ?? [];
        if (!items.length) return fail(res, 400, 'empty_order', 'в заказе нет позиций');

        const result = recalcOrders(db, [order]);
        if (result.failed.length) {
          return fail(res, 422, 'recalc_failed',
            `не удалось пересчитать позиций: ${result.failed.length}. Заказ не изменён`,
            { problems: result.failed });
        }
        if (!result.prepared) {
          return fail(res, 422, 'nothing_to_recalc',
            'в позициях заказа нет сохранённой схемы изделия — пересчитывать нечего',
            { problems: result.skipped });
        }

        const updated = store.getOrder(db, order.id);
        const before = order.total;
        writeAudit(db, {
          actor: user.login, action: 'order.recalc', entity: 'order', entityId: order.number,
          details: { items: result.prepared, before, after: updated.total, skipped: result.skipped.length },
        });

        return json(res, 200, {
          ok: true,
          items: result.prepared,
          skipped: result.skipped.length,
          before,
          after: updated.total,
          order: orderWithSummary(updated, db),
        });
      }

      // Табличные части заказа: план, контакты, доп. свойства, связи, состояние (manager+)
      const sectionsMatch = /^\/api\/orders\/([^/]+)\/sections$/.exec(path);
      if (method === 'PUT' && sectionsMatch) {
        requireRole('manager');
        const key = decodeURIComponent(sectionsMatch[1]);
        const found = store.getOrder(db, /^\d+$/.test(key) ? Number(key) : key);
        if (!found) return fail(res, 404, 'not_found', `заказ "${key}" не найден`);
        requireWritable(found);
        const body = await readBody(req);
        store.setOrderSections(db, found.id, body);
        writeAudit(db, { actor: user.login, action: 'order.sections', entity: 'order', entityId: found.number, details: { sections: Object.keys(body) } });
        const order = store.getOrder(db, found.id);
        return json(res, 200, { ok: true, order: orderWithSummary(order, db) });
      }

      // Печатные формы и выгрузка заказа (блок 12)
      const docMatch = /^\/api\/orders\/([^/]+)\/(pdf|spec\.pdf|glass\.pdf|frames\.pdf|frames-color\.pdf|onlays\.pdf|export\.csv)$/.exec(path);
      if (method === 'GET' && docMatch) {
        const key = decodeURIComponent(docMatch[1]);
        const kind = docMatch[2];
        const raw = store.getOrder(db, /^\d+$/.test(key) ? Number(key) : key);
        if (!raw) return fail(res, 404, 'not_found', `заказ "${key}" не найден`);
        // Названия систем нужны всем печатным формам: в отчёте видно, по
        // какой системе посчитано каждое окно. В заказе хранится только id.
        const order = attachSystemNames(db, raw);
        if (kind === 'export.csv') {
          const csv = Buffer.from(renderOrderCsv(order), 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': contentDisposition(`${order.number}.csv`),
            'Content-Length': csv.length,
          });
          return res.end(csv);
        }
        const builders = {
          'pdf': renderProposalPdf,
          'spec.pdf': renderSpecificationPdf,
          'glass.pdf': renderGlassSpecificationPdf,
          'frames.pdf': renderFrameReportPdf,
          'frames-color.pdf': renderFrameReportPdf,
          'onlays.pdf': renderFrameReportPdf,
        };
        const suffix = {
          'pdf': 'КП', 'spec.pdf': 'спецификация', 'glass.pdf': 'стеклопакеты',
          'frames.pdf': 'рама-и-створки',
          'frames-color.pdf': 'рама-и-створки-в-цвете',
          'onlays.pdf': 'чертежи-накладок',
        }[kind];
        // КП печатает эскизы и описание позиций, поэтому ему нужны названия
        // фурнитуры и типы открывания: в позиции хранятся только ссылки на
        // пресеты, а печатать «44624c42-0c4d-11ed-…» бессмысленно.
        //
        // ?sketches=0 — компактное КП без эскизов: на заказе в 40 позиций
        // документ с чертежами выходит длинным, а иногда нужна только таблица.
        // Отчёт «Чертежи рамы и створок» считается по сохранённым схемам
        // позиций: ему нужна база — настройки конструктива системы, названия
        // материалов и правила спецификаций элементов.
        const opts = kind === 'pdf'
          ? {
            ...proposalOptions(db),
            db,
            sketches: url.searchParams.get('sketches') !== '0',
          }
          : kind === 'frames.pdf' ? { db }
            : kind === 'frames-color.pdf' ? { db, colored: true }
              : kind === 'onlays.pdf' ? { db, onlays: true } : {};
        const { buffer } = builders[kind](order, opts);
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': contentDisposition(`${order.number}-${suffix}.pdf`),
          'Content-Length': buffer.length,
        });
        return res.end(buffer);
      }

      // ─── Обмен данными: заказы и база материалов ───
      //
      // Экспорт отдаётся файлом (Content-Disposition), импорт принимает JSON
      // телом запроса. Файл читает браузер и отправляет как JSON: разбор
      // multipart ради одного поля не нужен.
      const orderExportMatch = /^\/api\/orders\/([^/]+)\/export\.json$/.exec(path);
      if (method === 'GET' && orderExportMatch) {
        const key = decodeURIComponent(orderExportMatch[1]);
        const order = store.getOrder(db, /^\d+$/.test(key) ? Number(key) : key);
        if (!order) return fail(res, 404, 'not_found', `заказ "${key}" не найден`);
        const bundle = exportOrderBundle(order);
        const body = Buffer.from(JSON.stringify(bundle, null, 2), 'utf8');
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': contentDisposition(`${order.number}.oknaprofi.json`),
          'Content-Length': body.length,
        });
        return res.end(body);
      }

      if (method === 'POST' && path === '/api/orders/import') {
        requireRole('manager');
        const body = await readBody(req, MAX_IMPORT_BODY);
        const result = importOrderBundle(db, body, store, {
          keepNumber: body?.keepNumber !== false,
        });
        writeAudit(db, {
          actor: user.login,
          action: 'order.import',
          entity: 'order',
          entityId: result.order.number,
          details: {
            items: result.order.items.length,
            total: result.order.total,
            renamed: result.renamed,
            sourceNumber: body?.order?.number ?? null,
          },
        });
        return json(res, 201, {
          ok: true,
          order: orderWithSummary(result.order, db),
          number: result.number,
          renamed: result.renamed,
        });
      }

      // ─── База шаблонов изделий ───
      //
      // Шаблон — сохранённое в конструкторе изделие: схема, система, цвета и
      // настройки конструктива. Чтение — любому вошедшему (конструктор
      // показывает список), сохранение и удаление — как и правка заказов,
      // менеджеру: шаблон переиспользуют в работе.
      if (method === 'GET' && path === '/api/templates') {
        return json(res, 200, { ok: true, templates: listTemplates(db) });
      }

      if (method === 'POST' && path === '/api/templates') {
        requireRole('manager');
        const body = await readBody(req);
        const r = createTemplate(db, {
          name: body?.name,
          system: body?.system,
          payload: body?.payload,
          actor: user.login,
        });
        if (!r.ok) return fail(res, 400, 'bad_request', r.error);
        writeAudit(db, {
          actor: user.login, action: 'template.create', entity: 'templates', entityId: r.template.id,
          details: { name: r.template.name, system: r.template.system, width: r.template.width, height: r.template.height },
        });
        return json(res, 201, { ok: true, template: r.template });
      }

      const tplMatch = /^\/api\/templates\/([^/]+)$/.exec(path);
      if (tplMatch) {
        const key = decodeURIComponent(tplMatch[1]);
        const found = getTemplate(db, key);
        if (!found) return fail(res, 404, 'not_found', 'шаблон не найден');

        if (method === 'GET') {
          return json(res, 200, { ok: true, template: found });
        }
        if (method === 'PUT') {
          requireRole('manager');
          const body = await readBody(req);
          const r = updateTemplate(db, key, {
            name: body?.name,
            payload: body?.payload,
          });
          if (!r.ok) return fail(res, 400, 'bad_request', r.error);
          writeAudit(db, {
            actor: user.login, action: 'template.update', entity: 'templates', entityId: found.id,
            details: { name: r.template.name },
          });
          return json(res, 200, { ok: true, template: r.template });
        }
        if (method === 'DELETE') {
          requireRole('manager');
          const r = deleteTemplate(db, key);
          if (!r.ok) return fail(res, 400, 'bad_request', r.error);
          writeAudit(db, {
            actor: user.login, action: 'template.delete', entity: 'templates', entityId: found.id,
            details: { name: found.name },
          });
          return json(res, 200, { ok: true, id: r.id });
        }
      }

      // ─── Системы ───
      //
      // Система — единица производства: ОДА 13/30, ПВХ 70 мм и т.д. Она
      // объединяет настройки конструктива, материалы, цвета и фурнитуру.
      // Чтение — любому вошедшему (конструктору нужен список для переключателя),
      // запись — администратору: система переписывает справочники, по которым
      // считаются все изделия.
      if (method === 'GET' && path === '/api/systems') {
        return json(res, 200, {
          ok: true,
          systems: listSystems(db),
          defaultId: defaultSystemId(db),
        });
      }

      if (method === 'POST' && path === '/api/systems') {
        requireRole('admin');
        const body = await readBody(req);
        const r = createSystem(db, body);
        if (!r.ok) return fail(res, 400, 'bad_request', r.error);
        writeAudit(db, {
          actor: user.login, action: 'system.create', entity: 'systems', entityId: r.system.id,
          details: { name: r.system.name, copyFrom: body.copyFrom ?? null },
        });
        return json(res, 201, { ok: true, system: r.system });
      }

      const sysMatch = /^\/api\/systems\/([^/]+)$/.exec(path);
      if (sysMatch) {
        const key = decodeURIComponent(sysMatch[1]);
        const found = getSystem(db, key);
        if (!found) return fail(res, 404, 'not_found', `система "${key}" не найдена`);

        if (method === 'GET') {
          return json(res, 200, {
            ok: true,
            system: found,
            constructive: getConstructive(db, found.id),
          });
        }
        if (method === 'PUT') {
          requireRole('admin');
          const body = await readBody(req);
          const r = updateSystem(db, found.id, body);
          if (!r.ok) return fail(res, 400, 'bad_request', r.error);
          writeAudit(db, {
            actor: user.login, action: 'system.update', entity: 'systems', entityId: found.id,
            details: { name: r.system.name },
          });
          return json(res, 200, { ok: true, system: r.system });
        }
        if (method === 'DELETE') {
          requireRole('admin');
          const r = deleteSystem(db, found.id);
          if (!r.ok) {
            return fail(res, r.usedByOrders ? 409 : 400, r.usedByOrders ? 'system_in_use' : 'bad_request',
              r.error, r.usedByOrders ? { usedByOrders: r.usedByOrders } : undefined);
          }
          writeAudit(db, {
            actor: user.login, action: 'system.delete', entity: 'systems', entityId: found.id,
            details: { name: found.name },
          });
          return json(res, 200, { ok: true });
        }
      }

      // Состав системы: какие материалы, цвета и фурнитура к ней привязаны.
      const sysComposeMatch = /^\/api\/systems\/([^/]+)\/(items|furniture|constructive)$/.exec(path);
      if (sysComposeMatch && method === 'PUT') {
        requireRole('admin');
        const key = decodeURIComponent(sysComposeMatch[1]);
        const what = sysComposeMatch[2];
        const found = getSystem(db, key);
        if (!found) return fail(res, 404, 'not_found', `система "${key}" не найдена`);
        const body = await readBody(req);

        if (what === 'constructive') {
          // Скопировать настройки из другой системы: новая система обычно
          // начинается с той же технологии.
          if (body.copyFrom) {
            const from = resolveSystemId(db, body.copyFrom);
            if (!from) return fail(res, 400, 'bad_request', 'система-образец не найдена');
            copyConstructive(db, from, found.id);
            return json(res, 200, { ok: true, copiedFrom: from });
          }
          return fail(res, 400, 'bad_request', 'укажите copyFrom или используйте PUT /api/constructive');
        }
        if (what === 'items') {
          const n = setSystemItems(db, found.id, Array.isArray(body.ids) ? body.ids : []);
          writeAudit(db, {
            actor: user.login, action: 'system.items', entity: 'systems', entityId: found.id,
            details: { items: n },
          });
          return json(res, 200, { ok: true, items: n });
        }
        const n = setSystemFurniture(db, found.id, Array.isArray(body.refs) ? body.refs : []);
        writeAudit(db, {
          actor: user.login, action: 'system.furniture', entity: 'systems', entityId: found.id,
          details: { furniture: n },
        });
        return json(res, 200, { ok: true, furniture: n });
      }

      // ─── Группы материалов ───
      //
      // Группа — раздел справочника: профили, фурнитура, заполнения, цвета.
      // Конструктор ищет материалы по коду группы, поэтому код неизменяем.
      if (method === 'POST' && path === '/api/materials/groups') {
        requireRole('manager');
        const body = await readBody(req);
        const r = mat.createMatGroup(db, body);
        if (!r.ok) return fail(res, 400, 'bad_request', r.error);
        writeAudit(db, {
          actor: user.login, action: 'mat.group.create', entity: 'mat_groups', entityId: r.group.id,
          details: { name: r.group.name, code: r.group.code },
        });
        return json(res, 201, { ok: true, group: r.group });
      }

      const matGroupMatch = /^\/api\/materials\/groups\/([^/]+)$/.exec(path);
      if (matGroupMatch) {
        const gid = decodeURIComponent(matGroupMatch[1]);
        if (method === 'PUT') {
          requireRole('manager');
          const body = await readBody(req);
          const r = mat.updateMatGroup(db, gid, body);
          if (!r.ok) return fail(res, 400, 'bad_request', r.error);
          writeAudit(db, { actor: user.login, action: 'mat.group.update', entity: 'mat_groups', entityId: gid });
          return json(res, 200, { ok: true, group: r.group });
        }
        if (method === 'DELETE') {
          requireRole('admin');
          const r = mat.deleteMatGroup(db, gid);
          if (!r.ok) return fail(res, 400, 'bad_request', r.error);
          writeAudit(db, {
            actor: user.login, action: 'mat.group.delete', entity: 'mat_groups', entityId: gid,
            details: { detachedItems: r.detached },
          });
          // Материалы не удалены — они остались без группы.
          return json(res, 200, { ok: true, detached: r.detached });
        }
      }

      if (method === 'GET' && path === '/api/materials/export.json') {
        const bundle = exportMaterialsBundle(db);
        const body = Buffer.from(JSON.stringify(bundle, null, 2), 'utf8');
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': contentDisposition('oknaprofi-materials.json'),
          'Content-Length': body.length,
        });
        return res.end(body);
      }

      if (method === 'POST' && path === '/api/materials/import') {
        requireRole('admin');
        const body = await readBody(req, MAX_IMPORT_BODY);
        const result = importMaterialsBundle(db, body, {
          mode: body?.mode === 'replace' ? 'replace' : 'merge',
        });
        writeAudit(db, {
          actor: user.login,
          action: 'materials.import',
          entity: 'materials',
          entityId: null,
          details: {
            mode: result.mode,
            items: result.items,
            created: result.created,
            updated: result.updated,
          },
        });
        // Кэш визуализации и каталога мог устареть: в базу приехали новые
        // материалы, и конструктор должен их увидеть без перезапуска.
        try { resetVisualizationCache(); } catch { /* кэша может не быть */ }
        return json(res, 200, { ok: true, ...result });
      }

      // Фурнитура: каталог систем, наборов и пресетов вместе с составом.
      if (method === 'GET' && path === '/api/furniture/export.json') {
        const bundle = exportFurnitureBundle(db);
        const body = Buffer.from(JSON.stringify(bundle, null, 2), 'utf8');
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': contentDisposition('oknaprofi-furniture.json'),
          'Content-Length': body.length,
        });
        return res.end(body);
      }

      if (method === 'POST' && path === '/api/furniture/import') {
        requireRole('admin');
        const body = await readBody(req, MAX_IMPORT_BODY);
        const result = importFurnitureBundle(db, body, {
          mode: body?.mode === 'replace' ? 'replace' : 'merge',
        });
        writeAudit(db, {
          actor: user.login,
          action: 'furniture.import',
          entity: 'furniture',
          entityId: null,
          details: {
            mode: result.mode,
            sets: result.counts.furn_sets,
            spec: result.counts.furn_spec,
            created: result.created,
            updated: result.updated,
            missingMaterials: result.materials.missing.length,
          },
        });
        return json(res, 200, { ok: true, ...result });
      }

      // Настройки конструктора: размеры конструктива, правила углов, цвета слоёв.
      if (method === 'GET' && path === '/api/constructive/export.json') {
        const bundle = exportConstructiveBundle(db);
        const body = Buffer.from(JSON.stringify(bundle, null, 2), 'utf8');
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': contentDisposition('oknaprofi-constructive.json'),
          'Content-Length': body.length,
        });
        return res.end(body);
      }

      if (method === 'POST' && path === '/api/constructive/import') {
        requireRole('admin');
        const body = await readBody(req, MAX_IMPORT_BODY);
        const result = importConstructiveBundle(db, body);
        writeAudit(db, {
          actor: user.login,
          action: 'constructive.import',
          entity: 'constructive',
          entityId: null,
          details: {
            settings: result.counts.constructive_settings,
            created: result.created,
            updated: result.updated,
            missingColors: result.colors.missing.length,
          },
        });
        // Размеры конструктива применяются к движку при каждом рендере, но
        // заказ мог быть уже открыт — пусть клиент перерисует холст сам.
        return json(res, 200, { ok: true, ...result });
      }

      // ─── Единый обмен данными ───────────────────────────────────────
      //
      // Один файл на все разделы: материалы (с фотографиями), фурнитура,
      // цвета, характеристики, системы, заказы, конструктив. Клиент отмечает
      // галочками, что сохранить или загрузить; сюда приходит список
      // разделов. Формат — конверт oknaprofi-backup, внутри которого лежат
      // те же конверты, что у отдельных экспортов: проверка и импорт каждого
      // раздела остаются прежними.
      //
      // Почему один маршрут, а не семь: при переносе на новый сервер нужно
      // загрузить всё сразу и в правильном порядке (характеристики →
      // материалы → системы → фурнитура → заказы). По отдельным кнопкам
      // порядок приходилось держать в голове, и легко было получить каталог
      // без характеристик или системы без материалов.
      if (method === 'GET' && path === '/api/backup/summary') {
        return json(res, 200, {
          ok: true,
          sections: BACKUP_SECTIONS,
          counts: backupSummary(db),
        });
      }

      if (method === 'GET' && path === '/api/backup/export.json') {
        const sections = url.searchParams.get('sections') ?? undefined;
        const bundle = exportBackupBundle(db, { sections });
        const raw = Buffer.from(JSON.stringify(bundle, null, 2), 'utf8');
        // Файл с фото весит ~20 МБ, в gzip — ~10 МБ. Отдаём сжатым, если
        // клиент умеет: браузер распакует сам, а по сети уйдёт вдвое меньше.
        const wantGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] ?? ''));
        const body = wantGzip ? gzipSync(raw, { level: 6 }) : raw;
        const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
        const headers = {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': contentDisposition(`oknaprofi-backup-${stamp}.json`),
          'Content-Length': body.length,
        };
        if (wantGzip) headers['Content-Encoding'] = 'gzip';
        res.writeHead(200, headers);
        return res.end(body);
      }

      if (method === 'POST' && path === '/api/backup/import') {
        requireRole('admin');
        const body = await readBody(req, MAX_IMPORT_BODY);
        const result = importBackupBundle(db, body, store, {
          mode: body?.mode === 'replace' ? 'replace' : 'merge',
          sections: body?.sections,
        });
        writeAudit(db, {
          actor: user.login,
          action: 'backup.import',
          entity: 'backup',
          entityId: null,
          details: {
            mode: result.mode,
            sections: result.sections,
            skippedSections: result.skippedSections,
          },
        });
        return json(res, 200, { ok: true, ...result });
      }

      // Открытие по постоянной ссылке: /?order=<uid> и /?item=<uid>.
      //
      // Отдельные маршруты, а не «попробуем все ключи подряд»: uid — это
      // 24 hex-символа, и он не должен случайно совпасть с номером заказа
      // (номера вида OP-000066 под этот шаблон не подходят, но проверка
      // формата всё равно нужна — иначе поиск по uid шёл бы по любому ключу).
      const byUidMatch = /^\/api\/orders\/by-uid\/([^/]+)$/.exec(path);
      if (method === 'GET' && byUidMatch) {
        const uid = decodeURIComponent(byUidMatch[1]);
        if (!looksLikeUid(uid)) return fail(res, 400, 'bad_request', 'uid должен быть 24 hex-символа');
        const order = store.getOrderByUid(db, uid);
        if (!order) return fail(res, 404, 'not_found', 'заказ по ссылке не найден');
        return json(res, 200, { ok: true, order: orderWithSummary(order, db) });
      }

      const itemByUidMatch = /^\/api\/items\/by-uid\/([^/]+)$/.exec(path);
      if (method === 'GET' && itemByUidMatch) {
        const uid = decodeURIComponent(itemByUidMatch[1]);
        if (!looksLikeUid(uid)) return fail(res, 400, 'bad_request', 'uid должен быть 24 hex-символа');
        const found = store.getOrderItemByUid(db, uid);
        if (!found) return fail(res, 404, 'not_found', 'изделие по ссылке не найдено');
        return json(res, 200, {
          ok: true,
          order: orderWithSummary(found.order, db),
          itemId: found.item.id,
          index: found.index,
        });
      }

      const orderMatch = /^\/api\/orders\/([^/]+)$/.exec(path);
      if (method === 'GET' && orderMatch) {
        const key = decodeURIComponent(orderMatch[1]);
        const order = store.getOrder(db, /^\d+$/.test(key) ? Number(key) : key);
        if (!order) return fail(res, 404, 'not_found', `заказ "${key}" не найден`);
        return json(res, 200, { ok: true, order: orderWithSummary(order, db) });
      }

      // === БАЗА НОМЕНКЛАТУРЫ МАТЕРИАЛОВ (заменяет справочники MDM) ===

      // Справочная обвязка: группы характеристик, группы материалов, единицы
      if (method === 'GET' && path === '/api/materials/meta') {
        return json(res, 200, {
          ok: true,
          attrGroups: mat.listAttrGroups(db),
          matGroups: mat.listMatGroups(db),
          units: mat.listUnits(db),
        });
      }

      // Характеристики: список
      if (method === 'GET' && path === '/api/materials/attrs') {
        const rows = mat.listAttrs(db, {
          group: url.searchParams.get('group') || undefined,
          query: url.searchParams.get('query') || undefined,
        });
        return json(res, 200, { ok: true, total: rows.length, attrs: rows });
      }

      // Проверка на дубль перед созданием: «возможно, это уже есть»
      if (method === 'GET' && path === '/api/materials/attrs/check') {
        const name = url.searchParams.get('name') || '';
        return json(res, 200, { ok: true, ...mat.findSimilarAttrs(db, name) });
      }

      // Создать характеристику (дубль по названию не создаётся)
      if (method === 'POST' && path === '/api/materials/attrs') {
        requireRole('manager');
        const body = await readBody(req);
        const r = mat.createAttr(db, body);
        if (!r.ok) return fail(res, 400, 'bad_request', r.error);
        writeAudit(db, {
          actor: user.login,
          action: r.existed ? 'mat.attr.existed' : 'mat.attr.create',
          entity: 'mat_attrs', entityId: r.attr.id,
        });
        return json(res, r.existed ? 200 : 201, { ok: true, existed: r.existed, attr: r.attr });
      }

      const matAttrMatch = /^\/api\/materials\/attrs\/([^/]+)$/.exec(path);
      if (matAttrMatch) {
        const id = decodeURIComponent(matAttrMatch[1]);
        if (method === 'GET') {
          const row = mat.getAttr(db, id);
          if (!row) return fail(res, 404, 'not_found', 'характеристика не найдена');
          return json(res, 200, { ok: true, attr: row });
        }
        if (method === 'PUT') {
          requireRole('manager');
          const body = await readBody(req);
          const r = mat.updateAttr(db, id, body);
          if (!r.ok) return fail(res, 400, 'bad_request', r.error);
          writeAudit(db, { actor: user.login, action: 'mat.attr.update', entity: 'mat_attrs', entityId: id });
          return json(res, 200, { ok: true, attr: r.attr });
        }
        if (method === 'DELETE') {
          requireRole('admin');
          const r = mat.deleteAttr(db, id);
          if (!r.ok) return fail(res, 400, 'bad_request', r.error);
          writeAudit(db, { actor: user.login, action: 'mat.attr.delete', entity: 'mat_attrs', entityId: id });
          return json(res, 200, { ok: true });
        }
      }

      // Синонимы названия характеристики
      const matAliasMatch = /^\/api\/materials\/attrs\/([^/]+)\/aliases$/.exec(path);
      if (matAliasMatch) {
        const id = decodeURIComponent(matAliasMatch[1]);
        if (method === 'POST') {
          requireRole('manager');
          const body = await readBody(req);
          const r = mat.addAttrAlias(db, id, body?.alias);
          if (!r.ok) return fail(res, 400, 'bad_request', r.error);
          return json(res, 200, { ok: true, attr: r.attr });
        }
        if (method === 'DELETE') {
          requireRole('manager');
          const alias = url.searchParams.get('alias') || '';
          const r = mat.removeAttrAlias(db, id, alias);
          return json(res, 200, { ok: true, attr: r.attr });
        }
      }

      // ─── Приставные профили для контекстного меню ───
      // Три вида: доборы (группа «Профили», высота из наименования), эркер
      // (PRDR0000028) и соединитель рам (PRDR0000026). Высота — из
      // характеристики «Высота» (mat_attrs.code = 'vysota'): именно она задаёт
      // высоту элемента в эскизе, поэтому без неё профиль не нарисовать.
      if (method === 'GET' && path === '/api/attachments') {
        const pick = (where, params) => db.prepare(`
          SELECT i.id, i.code, i.name, i.price_cents, i.unit,
                 (SELECT v.value_num FROM mat_values v
                    JOIN mat_attrs a ON a.id = v.attr_id
                   WHERE v.item_id = i.id AND a.code = 'vysota') AS height
            FROM mat_items i
            LEFT JOIN mat_groups g ON g.id = i.group_id
           WHERE ${where}
           ORDER BY i.name
        `).all(...params);

        // Доборы: высота заложена в наименование, поэтому если характеристики
        // нет — разбираем число из названия. В базе она проставлена миграцией
        // 012, но подстраховка нужна: пользователь может завести новый добор.
        const dobory = pick("g.code = 'profiles' AND i.name LIKE 'Доборный профиль%'", [])
          .map((r) => {
            let h = Number(r.height);
            if (!(h > 0)) {
              const m = String(r.name).match(/(\d+)\s*мм/i);
              h = m ? Number(m[1]) : 0;
            }
            return { ...r, height: h, kind: 'dobor' };
          })
          .filter((r) => r.height > 0);

        const erker = pick('i.code = ?', ['PRDR0000028']).map((r) => ({ ...r, kind: 'erker' }));
        const connector = pick('i.code = ?', ['PRDR0000026']).map((r) => ({ ...r, kind: 'connector' }));

        return json(res, 200, {
          ok: true,
          dobory,
          erker,
          connector,
          // Общая форма для диалога выбора: вид → позиции
          kinds: {
            dobor: { label: 'Добор', hasOnlay: false },
            erker: { label: 'Эркер', hasOnlay: true },
            connector: { label: 'Соединитель рам', hasOnlay: false },
          },
        });
      }

      // Материалы: список
      // ─── Фурнитура: выбор в конструкторе и правка состава ───────────
      //
      // Конструктор кладёт в `constructions[].furn` ПРЕСЕТ каталога, а не
      // набор: пресет несёт тип открывания и ограничения. Состав лежит в
      // наборе, на который пресет ссылается. Поэтому списков два: пресеты
      // для выбора в свойствах створки и узлы каталога для редактора.

      // Фурнитура системы: ?system=<id> отбирает узлы каталога этой системы.
      // Без параметра — весь каталог (инструмент «Фурнитура»).
      if (method === 'GET' && path === '/api/furniture/presets') {
        const furnSystemId = url.searchParams.get('system')
          ? resolveSystemId(db, url.searchParams.get('system')) : null;
        return json(res, 200, { ok: true, presets: listFurnPresets(db, furnSystemId) });
      }

      if (method === 'GET' && path === '/api/furniture/nodes') {
        const furnSystemId = url.searchParams.get('system')
          ? resolveSystemId(db, url.searchParams.get('system')) : null;
        return json(res, 200, { ok: true, nodes: listFurnNodes(db, furnSystemId), stats: furnStats(db) });
      }

      // Системы узла фурнитуры: набор галочек в карточке. Один и тот же
      // комплект может применяться в нескольких системах.
      const furnSystemsMatch = /^\/api\/furniture\/nodes\/([^/]+)\/systems$/.exec(path);
      if (furnSystemsMatch && method === 'PUT') {
        requireRole('admin');
        const ref = decodeURIComponent(furnSystemsMatch[1]);
        const node = db.prepare('SELECT ref, name FROM furn_sets WHERE ref = ?').get(ref);
        if (!node) return fail(res, 404, 'not_found', 'узел каталога не найден');
        const body = await readBody(req);
        setFurnitureSystems(db, ref, Array.isArray(body.systems) ? body.systems : []);
        writeAudit(db, {
          actor: user.login, action: 'furniture.systems', entity: 'furn_sets', entityId: ref,
          details: { systems: body.systems ?? [] },
        });
        return json(res, 200, {
          ok: true,
          systems: furnitureSystemIds(db, ref),
        });
      }

      // Создание узла каталога: папка, набор или пресет. Каталог в основном
      // приходит из эталона, но свою фурнитуру заводят и здесь — запись
      // администраторская, как и правка систем.
      if (method === 'POST' && path === '/api/furniture/nodes') {
        requireRole('admin');
        const body = await readBody(req);
        const kind = String(body?.kind ?? '').trim();
        let r;
        if (kind === 'folder') r = createFurnFolder(db, body);
        else if (kind === 'set') r = createFurnSet(db, body);
        else if (kind === 'preset') r = createFurnPreset(db, body);
        else return fail(res, 400, 'bad_request', 'kind: folder, set или preset');
        if (!r.ok) return fail(res, 400, 'bad_request', r.error);
        writeAudit(db, {
          actor: user.login, action: 'furniture.node.create', entity: 'furn_sets', entityId: r.node.ref,
          details: { kind, name: r.node.name, parent: r.node.parent_ref ?? null },
        });
        return json(res, 201, { ok: true, node: r.node });
      }

      // Перенос узла в папку (или из папки — folder: null).
      const furnNodeMatch = /^\/api\/furniture\/nodes\/([^/]+)$/.exec(path);
      if (furnNodeMatch) {
        const ref = decodeURIComponent(furnNodeMatch[1]);
        const node = db.prepare('SELECT * FROM furn_sets WHERE ref = ?').get(ref);
        if (!node) return fail(res, 404, 'not_found', 'узел каталога не найден');

        if (method === 'PATCH') {
          requireRole('admin');
          const body = await readBody(req);
          if (Object.prototype.hasOwnProperty.call(body ?? {}, 'folder')) {
            const r = moveFurnNode(db, ref, body.folder ?? null);
            if (!r.ok) return fail(res, 400, 'bad_request', r.error);
            writeAudit(db, {
              actor: user.login, action: 'furniture.node.move', entity: 'furn_sets', entityId: ref,
              details: { from: node.parent_ref ?? null, to: r.node.parent_ref ?? null },
            });
            return json(res, 200, { ok: true, node: r.node });
          }
          // Переименование: у узла каталога это единственное текстовое поле,
          // которое правят вручную.
          const name = String(body?.name ?? '').replace(/\s+/g, ' ').trim();
          if (!name) return fail(res, 400, 'bad_request', 'укажите название');
          db.prepare('UPDATE furn_sets SET name = ?, updated_at = ? WHERE ref = ?')
            .run(name.slice(0, 200), new Date().toISOString(), ref);
          writeAudit(db, {
            actor: user.login, action: 'furniture.node.rename', entity: 'furn_sets', entityId: ref,
            details: { from: node.name, to: name },
          });
          return json(res, 200, { ok: true, node: db.prepare('SELECT * FROM furn_sets WHERE ref = ?').get(ref) });
        }

        if (method === 'DELETE') {
          requireRole('admin');
          const r = deleteFurnNode(db, ref);
          if (!r.ok) {
            return fail(res, r.code === 'preset_in_use' || r.code === 'set_in_use' ? 409 : 400,
              r.code ?? 'bad_request', r.error);
          }
          writeAudit(db, {
            actor: user.login, action: 'furniture.node.delete', entity: 'furn_sets', entityId: ref,
            details: { kind: r.removed.kind, name: r.removed.name, moved: r.moved ?? 0 },
          });
          return json(res, 200, { ok: true, removed: r.removed, moved: r.moved ?? 0 });
        }
      }

      if (method === 'GET' && path === '/api/furniture/parts') {
        const query = url.searchParams.get('query') || '';
        const parts = listFurnParts(db, query);
        return json(res, 200, { ok: true, total: parts.length, parts: parts.slice(0, 400) });
      }

      // Предпросмотр состава: что попадёт в спецификацию при таком проёме.
      // Только чтение — ничего не пишет. Нужен контекстному меню конструктора
      // («Спецификация фурнитуры») и проверке правок ограничений.
      if (method === 'GET' && path === '/api/furniture/preview') {
        const preview = previewFurnSpec(db, {
          presetRef: url.searchParams.get('preset') || null,
          width: Number(url.searchParams.get('width')) || 0,
          height: Number(url.searchParams.get('height')) || 0,
          direction: url.searchParams.get('direction') || '',
          weight: Number(url.searchParams.get('weight')) || 0,
        });
        return json(res, 200, { ok: true, ...preview, sides: FURN_SIDE_LABELS });
      }

      // Ограничение по размеру у строки состава: добавить
      const furnRestrMatch = /^\/api\/furniture\/rows\/(\d+)\/restrictions$/.exec(path);
      if (furnRestrMatch && method === 'POST') {
        requireRole('manager');
        const rowId = Number(furnRestrMatch[1]);
        const body = await readBody(req);
        const r = createFurnRestriction(db, rowId, body);
        if (!r.ok) return fail(res, 400, 'bad_request', r.error);
        writeAudit(db, {
          actor: user.login, action: 'furn.restriction.create',
          entity: 'furn_restrictions', entityId: String(r.id), details: body,
        });
        return json(res, 201, { ok: true, id: r.id });
      }

      const furnRestrIdMatch = /^\/api\/furniture\/restrictions\/(\d+)$/.exec(path);
      if (furnRestrIdMatch) {
        const id = Number(furnRestrIdMatch[1]);
        if (method === 'PATCH') {
          requireRole('manager');
          const body = await readBody(req);
          const r = updateFurnRestriction(db, id, body);
          if (!r.ok) return fail(res, 400, 'bad_request', r.error);
          writeAudit(db, {
            actor: user.login, action: 'furn.restriction.update',
            entity: 'furn_restrictions', entityId: String(id), details: body,
          });
          return json(res, 200, { ok: true });
        }
        if (method === 'DELETE') {
          requireRole('manager');
          const r = deleteFurnRestriction(db, id);
          if (!r.ok) return fail(res, 404, 'not_found', r.error);
          writeAudit(db, {
            actor: user.login, action: 'furn.restriction.delete',
            entity: 'furn_restrictions', entityId: String(id),
          });
          return json(res, 200, { ok: true });
        }
      }

      // Пресет: привязка к набору и допуски (размер створки + предел веса).
      // Оба поля живут у пресета, поэтому и маршрут один — что пришло, то и
      // правим. Так интерфейсу не нужно знать два разных адреса.
      const furnPresetMatch = /^\/api\/furniture\/presets\/([^/]+)$/.exec(path);
      if (furnPresetMatch && method === 'PATCH') {
        requireRole('manager');
        const presetRef = decodeURIComponent(furnPresetMatch[1]);
        const body = await readBody(req);

        const touched = [];
        if (body.furn_set_ref !== undefined) {
          const r = setPresetSet(db, presetRef, body.furn_set_ref ?? null);
          if (!r.ok) return fail(res, 400, 'bad_request', r.error);
          touched.push('link');
        }
        const hasLimits = body.flap_weight_max !== undefined
          || body.width !== undefined || body.height !== undefined;
        if (hasLimits) {
          const r = setPresetLimits(db, presetRef, {
            flap_weight_max: body.flap_weight_max,
            width: body.width,
            height: body.height,
          });
          if (!r.ok) return fail(res, 400, 'bad_request', r.error);
          touched.push('limits');
        }
        if (!touched.length) {
          return fail(res, 400, 'bad_request',
            'нужно поле furn_set_ref, flap_weight_max, width или height');
        }

        writeAudit(db, {
          actor: user.login, action: touched.includes('limits') ? 'furn.preset.limits' : 'furn.preset.link',
          entity: 'furn_sets', entityId: presetRef,
          details: body,
        });
        // Допуски фурнитуры входят в предупреждения позиции: по ним считается
        // плашка «Есть ошибки». Пересчитываем черновики, чтобы плашка не
        // осталась от прежних пределов.
        let recalc = { updated: 0, orders: 0 };
        try {
          recalc = recalcDrafts(db);
        } catch (e) {
          console.warn('Не удалось пересчитать заказы после правки допусков фурнитуры:', e.message);
        }
        // Отдаём актуальные допуски: интерфейс сразу показывает сохранённое.
        const detail = getFurnSetDetail(db, presetRef);
        return json(res, 200, {
          ok: true,
          flap_weight_max: detail?.set?.flap_weight_max ?? null,
          tunes: detail?.tunes ?? [],
          recalc,
        });
      }

      const furnSetMatch = /^\/api\/furniture\/sets\/([^/]+)$/.exec(path);
      if (furnSetMatch && method === 'GET') {
        const setRef = decodeURIComponent(furnSetMatch[1]);
        const detail = getFurnSetDetail(db, setRef);
        if (!detail) return fail(res, 404, 'not_found', 'набор не найден');
        return json(res, 200, { ok: true, ...detail });
      }

      // Место состава целиком: удалить основную деталь вместе со спутниками
      const furnPlaceMatch = /^\/api\/furniture\/sets\/([^/]+)\/places\/(\d+)$/.exec(path);
      if (furnPlaceMatch && method === 'DELETE') {
        requireRole('manager');
        const setRef = decodeURIComponent(furnPlaceMatch[1]);
        const elm = Number(furnPlaceMatch[2]);
        const r = deleteFurnPlace(db, setRef, elm);
        if (!r.ok) return fail(res, 404, 'not_found', r.error);
        writeAudit(db, {
          actor: user.login, action: 'furn.place.delete',
          entity: 'furn_spec', entityId: `${setRef}:${elm}`, details: { deleted: r.deleted },
        });
        return json(res, 200, { ok: true, deleted: r.deleted });
      }

      // Строка состава: добавить
      const furnRowsMatch = /^\/api\/furniture\/sets\/([^/]+)\/rows$/.exec(path);
      if (furnRowsMatch && method === 'POST') {
        requireRole('manager');
        const setRef = decodeURIComponent(furnRowsMatch[1]);
        const body = await readBody(req);
        const r = createFurnRow(db, setRef, body);
        if (!r.ok) return fail(res, 400, 'bad_request', r.error);
        writeAudit(db, {
          actor: user.login, action: 'furn.row.create',
          entity: 'furn_spec', entityId: String(r.id), details: body,
        });
        // Возвращаем место и добавку: сервер назначает их сам, когда клиент
        // их не передал (новое место / спутник в существующее место), и
        // интерфейсу нужно знать, куда деталь встала.
        return json(res, 201, { ok: true, id: r.id, elm: r.elm, dop: r.dop });
      }

      // Строка состава: изменить или удалить
      const furnRowMatch = /^\/api\/furniture\/rows\/(\d+)$/.exec(path);
      if (furnRowMatch) {
        const id = Number(furnRowMatch[1]);
        if (method === 'PATCH') {
          requireRole('manager');
          const body = await readBody(req);
          const r = updateFurnRow(db, id, body);
          // Конфликт с существующей строкой — ошибка запроса (400), а не
          // «не найдено»: строка есть, просто такую пару (место, добавка)
          // уже занимает другая деталь.
          if (!r.ok) {
            return fail(res, r.code === 'bad_request' ? 400 : 404, r.code ?? 'not_found', r.error);
          }
          writeAudit(db, {
            actor: user.login, action: 'furn.row.update',
            entity: 'furn_spec', entityId: String(id), details: body,
          });
          return json(res, 200, { ok: true });
        }
        if (method === 'DELETE') {
          requireRole('manager');
          const r = deleteFurnRow(db, id);
          if (!r.ok) return fail(res, 404, 'not_found', r.error);
          writeAudit(db, {
            actor: user.login, action: 'furn.row.delete',
            entity: 'furn_spec', entityId: String(id),
          });
          return json(res, 200, { ok: true });
        }
      }

      if (method === 'GET' && path === '/api/materials/items') {
        // ?system — материалы системы. Без параметра отдаём весь справочник:
        // инструмент «Материалы» показывает базу целиком, а конструктор
        // запрашивает по своей системе.
        const rows = mat.listItems(db, {
          group: url.searchParams.get('group') || undefined,
          query: url.searchParams.get('query') || undefined,
          limit: Number(url.searchParams.get('limit')) || undefined,
          system: url.searchParams.get('system') || undefined,
        });
        return json(res, 200, { ok: true, total: rows.length, items: rows });
      }

      // Материал по id: нужен для перехода из состава фурнитуры в карточку
      // детали. Список материалов весит больше мегабайта, и искать в нём
      // одну позицию ради открытия карточки незачем.
      const matItemIdMatch = /^\/api\/materials\/items\/([^/]+)$/.exec(path);
      if (matItemIdMatch && method === 'GET') {
        const itemId = decodeURIComponent(matItemIdMatch[1]);
        const item = mat.getItem(db, itemId);
        if (!item) return fail(res, 404, 'not_found', 'материал не найден');
        return json(res, 200, { ok: true, item });
      }

      // Материалы: свежие данные по списку id.
      //
      // Окно спецификации элемента держит справочник материалов в памяти, и
      // после правки единицы измерения или цены там оставались старые
      // значения. Полный список весит больше мегабайта — ради двух-трёх
      // строк его перезагружать незачем, поэтому отдаём только нужные
      // позиции.
      if (method === 'GET' && path === '/api/materials/lookup') {
        const ids = (url.searchParams.get('ids') || '')
          .split(',').map((s) => s.trim()).filter(Boolean).slice(0, 200);
        const items = mat.listItemsByIds(db, ids);
        return json(res, 200, { ok: true, total: items.length, items });
      }

      // ─── Фотографии материалов ───
      //
      // Отдача байтов отдельным маршрутом, а не полем в карточке: карточка
      // со всеми фото весила бы мегабайты, и список материалов стал бы
      // нерабочим. Браузер сам подгружает картинки по адресу из метаданных.

      // Фото материала (список без байтов).
      const photosMatch = /^\/api\/materials\/items\/([^/]+)\/photos$/.exec(path);
      if (photosMatch) {
        const itemId = decodeURIComponent(photosMatch[1]);
        if (method === 'GET') {
          const item = mat.getItem(db, itemId);
          if (!item) return fail(res, 404, 'not_found', 'материал не найден');
          return json(res, 200, {
            ok: true, photos: listPhotos(db, itemId),
            maxBytes: PHOTO_MAX_BYTES, maxCount: PHOTO_MAX_PER_ITEM,
          });
        }
        if (method === 'POST') {
          requireRole('manager');
          const body = await readBody(req, PHOTO_MAX_BYTES + 64 * 1024);
          const r = addPhoto(db, itemId, body, { createdBy: user.login });
          if (!r.ok) return fail(res, r.status ?? 400, 'bad_photo', r.error);
          writeAudit(db, {
            actor: user.login, action: 'mat.item.photo.add', entity: 'mat_items', entityId: itemId,
            details: { photoId: r.photo.id, sizeBytes: r.photo.sizeBytes, mime: r.photo.mime },
          });
          return json(res, 201, { ok: true, photo: r.photo });
        }
      }

      // Байты фото: отдаём как картинку. Маршрут открытый для вошедших —
      // картинки подгружает браузер, и ему не нужно передавать cookie
      // отдельно (он передаёт её сам).
      const photoDataMatch = /^\/api\/materials\/photos\/([^/]+)$/.exec(path);
      if (photoDataMatch) {
        const photoId = decodeURIComponent(photoDataMatch[1]);
        const found = getPhoto(db, photoId);
        if (!found) return fail(res, 404, 'not_found', 'фото не найдено');
        if (method === 'GET') {
          // Кэш надолго: содержимое фото по id не меняется — новое фото
          // получает новый id. Без этого галерея перезапрашивала бы байты
          // при каждом открытии карточки.
          res.writeHead(200, {
            'Content-Type': found.photo.mime,
            'Content-Length': found.data.length,
            'Cache-Control': 'private, max-age=31536000, immutable',
            // Фото пришло от пользователя: запрещаем браузеру угадывать тип
            // и исполнять что-либо, если содержимое окажется не тем.
            'X-Content-Type-Options': 'nosniff',
          });
          return res.end(found.data);
        }
        if (method === 'DELETE') {
          requireRole('manager');
          const r = deletePhoto(db, photoId);
          if (!r.ok) return fail(res, r.status ?? 400, 'bad_photo', r.error);
          writeAudit(db, {
            actor: user.login, action: 'mat.item.photo.delete', entity: 'mat_items', entityId: r.itemId,
            details: { photoId },
          });
          return json(res, 200, { ok: true });
        }
      }

      // Сделать фото главным: оно показывается в списке и в карточке.
      const photoPrimaryMatch = /^\/api\/materials\/photos\/([^/]+)\/primary$/.exec(path);
      if (method === 'POST' && photoPrimaryMatch) {
        requireRole('manager');
        const r = makePhotoPrimary(db, decodeURIComponent(photoPrimaryMatch[1]));
        if (!r.ok) return fail(res, r.status ?? 400, 'bad_photo', r.error);
        return json(res, 200, { ok: true });
      }

      // Создать материал
      if (method === 'POST' && path === '/api/materials/items') {
        requireRole('manager');
        const body = await readBody(req);
        const r = mat.createItem(db, body);
        if (!r.ok) return fail(res, 400, 'bad_request', r.error);
        writeAudit(db, { actor: user.login, action: 'mat.item.create', entity: 'mat_items', entityId: r.item.id });
        return json(res, 201, { ok: true, item: r.item });
      }

      const matItemMatch = /^\/api\/materials\/items\/([^/]+)$/.exec(path);
      if (matItemMatch) {
        const id = decodeURIComponent(matItemMatch[1]);
        if (method === 'GET') {
          const row = mat.getItem(db, id);
          if (!row) return fail(res, 404, 'not_found', 'материал не найден');
          return json(res, 200, { ok: true, item: row });
        }
        if (method === 'PUT') {
          requireRole('manager');
          const body = await readBody(req);
          const r = mat.updateItem(db, id, body);
          if (!r.ok) return fail(res, 400, 'bad_request', r.error);
          writeAudit(db, { actor: user.login, action: 'mat.item.update', entity: 'mat_items', entityId: id });
          // Название, единица измерения и цена материала попадают в строки
          // спецификаций заказов. После правки черновики надо пересчитать,
          // иначе в заказе и в печатных документах останется прежняя единица —
          // ровно то, на что жаловались: поменяли «м.п.» на «шт», а в
          // спецификации по-прежнему «м.п.». recalcDrafts заодно перезаписывает
          // строки позиций, поэтому печать берёт уже новые значения.
          let recalc = { updated: 0, orders: 0 };
          try {
            recalc = recalcDrafts(db);
          } catch (e) {
            console.warn('Не удалось пересчитать заказы после правки материала:', e.message);
          }
          return json(res, 200, { ok: true, item: r.item, recalc });
        }
        if (method === 'DELETE') {
          requireRole('admin');
          const r = mat.deleteItem(db, id);
          if (!r.ok) return fail(res, 400, 'bad_request', r.error);
          writeAudit(db, { actor: user.login, action: 'mat.item.delete', entity: 'mat_items', entityId: id });
          return json(res, 200, { ok: true });
        }
      }

      // Статика UI
      if (method === 'GET' && !path.startsWith('/api')) {
        const rel = path === '/' ? 'index.html' : path.replace(/^\/+/, '');
        const abs = normalize(join(PUBLIC_DIR, rel));
        if (!abs.startsWith(PUBLIC_DIR)) return fail(res, 403, 'forbidden', 'path outside public dir');
        if (existsSync(abs)) {
          const ext = abs.slice(abs.lastIndexOf('.'));
          const data = readFileSync(abs);
          res.writeHead(200, {
            'Content-Type': MIME[ext] ?? 'application/octet-stream',
            'Content-Length': data.length,
            // Статика без версии в имени кэшируется браузером, и после
            // обновления сервера пользователь продолжает исполнять старый
            // app.js/lib.js. no-cache заставляет перепроверять файл при
            // каждом открытии: для небольшого фронтенда это дешевле, чем
            // «застрявшая» старая версия с уже исправленной ошибкой.
            'Cache-Control': 'no-cache',
          });
          return res.end(data);
        }
      }

      return fail(res, 404, 'not_found', `нет маршрута ${method} ${path}`);
    } catch (e) {
      const status = e.status ?? 500;
      if (status >= 500) console.error(e);
      return fail(res, status, e.code ?? 'internal_error', e.message);
    }
  });
}
