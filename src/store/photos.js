/**
 * Фотографии материалов.
 *
 * Байты хранятся в базе (таблица `mat_item_photos`), а не файлами на диске:
 * база — единственный источник правды в проекте, её копируют и переносят
 * целиком. Подробнее — в миграции 033.
 *
 * Что здесь важно и почему:
 *
 * 1. Тип файла определяется ПО СИГНАТУРЕ, а не по `mime` из запроса. Клиент
 *    может прислать что угодно с `image/jpeg`, и если поверить на слово, в
 *    базе окажется HTML или скрипт под видом картинки. Сигнатура — это
 *    первые байты файла, подделать их можно только настоящим файлом.
 *
 * 2. Размер ограничен. Клиент уменьшает снимок до 1200 px, поэтому обычное
 *    фото — 100–300 КБ. Предел в 4 МБ оставляет запас на несжатую PNG-карту
 *    цвета, но не даёт залить в базу фото прямо с телефона.
 *
 * 3. Ширина и высота не доверяются клиенту как «истина»: они нужны только
 *    для раскладки в интерфейсе, чтобы не дёргать картинку ради пропорций.
 *    Поэтому они проверяются на разумность и не участвуют в расчётах.
 */

import { randomUUID } from 'node:crypto';

/** Предел размера одного фото после клиентского сжатия. */
export const PHOTO_MAX_BYTES = 4 * 1024 * 1024;

/** Сколько фото может быть у одного материала: галерея, а не фотоальбом. */
export const PHOTO_MAX_PER_ITEM = 12;

/** Предел стороны в пикселях — только для проверки присланных чисел. */
const PHOTO_MAX_SIDE = 8000;

/**
 * Разрешённые типы: сигнатура и расширение для имени файла.
 *
 * GIF и SVG намеренно не принимаем: GIF браузер не сожмёт без потери
 * анимации, а SVG — это документ со скриптами внутри, и отдавать его как
 * картинку из базы небезопасно.
 */
const PHOTO_TYPES = [
  {
    mime: 'image/jpeg',
    ext: 'jpg',
    // FF D8 FF — начало любого JPEG
    match: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  {
    mime: 'image/png',
    ext: 'png',
    // 89 50 4E 47 0D 0A 1A 0A — сигнатура PNG
    match: (b) => b.length > 8
      && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
      && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a,
  },
  {
    mime: 'image/webp',
    ext: 'webp',
    // RIFF....WEBP
    match: (b) => b.length > 12
      && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
      && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50,
  },
];

const now = () => new Date().toISOString();

/** Есть ли в базе таблица фото (минимальная схема в тестах собирается вручную). */
function hasPhotos(db) {
  try {
    return Boolean(db.prepare(
      "SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name='mat_item_photos'",
    ).get());
  } catch {
    return false;
  }
}

/** Ошибка с HTTP-статусом: сервер отдаёт её клиенту как есть. */
function photoError(message, status = 400, code = 'bad_photo') {
  return Object.assign(new Error(message), { status, code });
}

/**
 * Определить настоящий тип файла по сигнатуре.
 *
 * @param {Buffer} buf
 * @returns {{mime:string, ext:string}|null}
 */
export function detectPhotoType(buf) {
  for (const t of PHOTO_TYPES) if (t.match(buf)) return { mime: t.mime, ext: t.ext };
  return null;
}

/**
 * Метаданные фото — без байтов.
 *
 * В списках и карточках нужны только размеры и адрес, а не содержимое:
 * отдавать по 300 КБ на каждую строку списка материалов нельзя.
 */
function toPhoto(row) {
  return {
    id: row.id,
    itemId: row.item_id,
    mime: row.mime,
    name: row.name ?? null,
    width: row.width ?? null,
    height: row.height ?? null,
    sizeBytes: row.size_bytes,
    sorting: row.sorting,
    createdAt: row.created_at,
    createdBy: row.created_by ?? null,
    // Готовый адрес картинки: клиенту не нужно собирать его самому и помнить,
    // что фото отдаётся маршрутом, а не из папки public.
    url: `/api/materials/photos/${row.id}`,
  };
}

/**
 * Фото одного материала, в порядке показа.
 *
 * @param {object} db
 * @param {string} itemId
 * @returns {object[]} метаданные без байтов
 */
export function listPhotos(db, itemId) {
  if (!itemId || !hasPhotos(db)) return [];
  return db.prepare(
    'SELECT * FROM mat_item_photos WHERE item_id = ? ORDER BY sorting, id',
  ).all(itemId).map(toPhoto);
}

/**
 * Фото сразу для многих материалов — одним запросом.
 *
 * Список материалов показывает главное фото у каждой строки. Запрашивать
 * фото по одному на строку — это N+1 запрос на 800 материалов.
 *
 * @param {object} db
 * @param {string[]} itemIds
 * @returns {Map<string, object[]>} материал → его фото в порядке показа
 */
export function photosForItems(db, itemIds) {
  const out = new Map();
  const ids = [...new Set((itemIds ?? []).filter(Boolean))];
  if (!ids.length || !hasPhotos(db)) return out;
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT * FROM mat_item_photos WHERE item_id IN (${placeholders}) ORDER BY item_id, sorting, id`,
  ).all(...ids);
  for (const r of rows) {
    if (!out.has(r.item_id)) out.set(r.item_id, []);
    out.get(r.item_id).push(toPhoto(r));
  }
  return out;
}

/**
 * Фото целиком, с байтами — для отдачи клиенту.
 *
 * @param {object} db
 * @param {string} id
 * @returns {{photo: object, data: Buffer}|null}
 */
export function getPhoto(db, id) {
  if (!id || !hasPhotos(db)) return null;
  const row = db.prepare('SELECT * FROM mat_item_photos WHERE id = ?').get(id);
  if (!row) return null;
  return {
    photo: toPhoto(row),
    // node:sqlite отдаёт BLOB как Uint8Array — приводим к Buffer, чтобы
    // сервер мог отдать его в res.end без преобразований.
    data: Buffer.from(row.data),
  };
}

/**
 * Добавить фото к материалу.
 *
 * @param {object} db
 * @param {string} itemId
 * @param {{data?:string, mime?:string, name?:string, width?:number, height?:number}} input
 *        `data` — содержимое файла в base64 (data URL или чистый base64)
 * @param {{createdBy?:string}} [opts]
 * @returns {{ok:boolean, photo?:object, error?:string}}
 */
export function addPhoto(db, itemId, input = {}, opts = {}) {
  if (!hasPhotos(db)) return { ok: false, error: 'фотографии не поддерживаются этой базой' };
  const item = db.prepare('SELECT id FROM mat_items WHERE id = ?').get(itemId);
  if (!item) return { ok: false, error: 'материал не найден', status: 404 };

  const count = db.prepare('SELECT COUNT(*) AS n FROM mat_item_photos WHERE item_id = ?').get(itemId).n;
  if (count >= PHOTO_MAX_PER_ITEM) {
    return { ok: false, error: `у материала уже ${PHOTO_MAX_PER_ITEM} фото — больше нельзя` };
  }

  // Содержимое: принимаем и «чистый» base64, и data URL — браузер шлёт второе,
  // если картинку вставили из буфера обмена.
  const raw = String(input?.data ?? '');
  const comma = raw.indexOf(',');
  const base64 = raw.startsWith('data:') && comma >= 0 ? raw.slice(comma + 1) : raw;
  if (!base64) return { ok: false, error: 'файл пуст' };
  // Приблизительная оценка до декодирования: не тратим память на заведомо
  // большое тело.
  if (base64.length > Math.ceil(PHOTO_MAX_BYTES / 3) * 4 + 8) {
    return { ok: false, error: `файл больше ${Math.round(PHOTO_MAX_BYTES / 1024 / 1024)} МБ` };
  }

  let buf;
  try {
    buf = Buffer.from(base64, 'base64');
  } catch {
    return { ok: false, error: 'не удалось прочитать файл' };
  }
  if (!buf.length) return { ok: false, error: 'файл пуст' };
  if (buf.length > PHOTO_MAX_BYTES) {
    return { ok: false, error: `файл больше ${Math.round(PHOTO_MAX_BYTES / 1024 / 1024)} МБ` };
  }

  // Тип — по сигнатуре. Присланный mime игнорируем: он не доказательство.
  const type = detectPhotoType(buf);
  if (!type) {
    return { ok: false, error: 'поддерживаются только JPEG, PNG и WebP' };
  }

  const side = (v) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n > 0 && n <= PHOTO_MAX_SIDE ? n : null;
  };

  // Порядок: новое фото встаёт в конец, но остаётся главным, если оно первое.
  const maxSort = db.prepare(
    'SELECT COALESCE(MAX(sorting), 0) AS s FROM mat_item_photos WHERE item_id = ?',
  ).get(itemId).s;

  const id = randomUUID();
  db.prepare(`INSERT INTO mat_item_photos
    (id, item_id, mime, name, width, height, size_bytes, data, sorting, created_at, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, itemId, type.mime, input?.name ? String(input.name).slice(0, 200) : null,
    side(input?.width), side(input?.height), buf.length, buf,
    count === 0 ? 10 : maxSort + 10, now(), opts.createdBy ?? null,
  );

  const row = db.prepare('SELECT * FROM mat_item_photos WHERE id = ?').get(id);
  return { ok: true, photo: toPhoto(row) };
}

/**
 * Удалить фото.
 *
 * Материал не трогаем: фото — не данные учёта, и его удаление не должно
 * менять ни цену, ни спецификацию.
 *
 * @returns {{ok:boolean, itemId?:string, error?:string}}
 */
export function deletePhoto(db, id) {
  if (!hasPhotos(db)) return { ok: false, error: 'фотографии не поддерживаются этой базой' };
  const row = db.prepare('SELECT item_id FROM mat_item_photos WHERE id = ?').get(id);
  if (!row) return { ok: false, error: 'фото не найдено', status: 404 };
  db.prepare('DELETE FROM mat_item_photos WHERE id = ?').run(id);
  return { ok: true, itemId: row.item_id };
}

/**
 * Сделать фото главным.
 *
 * Главное — первое в порядке показа: оно видно в списке материалов и в
 * карточке. Отдельного признака «главное» нет намеренно: два источника
 * правды (порядок и флаг) рано или поздно разойдутся, и главным окажется
 * одно, а показано будет другое. Переносим в начало — sorting меньше
 * минимального.
 *
 * @returns {{ok:boolean, error?:string}}
 */
export function makePhotoPrimary(db, id) {
  if (!hasPhotos(db)) return { ok: false, error: 'фотографии не поддерживаются этой базой' };
  const row = db.prepare('SELECT id, item_id, sorting FROM mat_item_photos WHERE id = ?').get(id);
  if (!row) return { ok: false, error: 'фото не найдено', status: 404 };
  const min = db.prepare(
    'SELECT MIN(sorting) AS s FROM mat_item_photos WHERE item_id = ?',
  ).get(row.item_id).s;
  if (row.sorting > min) {
    db.prepare('UPDATE mat_item_photos SET sorting = ? WHERE id = ?').run(min - 10, id);
  }
  return { ok: true };
}

/** Сколько фото у материала. */
export function countPhotos(db, itemId) {
  if (!hasPhotos(db)) return 0;
  return db.prepare('SELECT COUNT(*) AS n FROM mat_item_photos WHERE item_id = ?').get(itemId).n;
}

/** Сколько всего фото в базе — для сводки на вкладке материалов. */
export function countAllPhotos(db) {
  if (!hasPhotos(db)) return 0;
  return db.prepare('SELECT COUNT(*) AS n FROM mat_item_photos').get().n;
}
