/**
 * Фотографии материалов.
 *
 * Проверяем то, ради чего фото заводились, и то, что легко сломать:
 *   1. Фото хранится в базе, отдаётся отдельным адресом и не раздувает
 *      список материалов.
 *   2. Тип определяется по сигнатуре файла, а не по присланному mime:
 *      иначе под видом картинки в базу попадёт HTML.
 *   3. Размер ограничен, лишнее отклоняется с понятным сообщением.
 *   4. Первое фото — главное; «сделать главным» переносит в начало.
 *   5. Удаление фото не трогает материал, удаление материала уносит фото.
 *   6. Фото переносятся вместе с базой материалов (экспорт/импорт).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { openDatabase } from '../src/store/db.js';
import {
  addPhoto, deletePhoto, getPhoto, listPhotos, makePhotoPrimary,
  photosForItems, countPhotos, countAllPhotos, detectPhotoType,
  PHOTO_MAX_BYTES, PHOTO_MAX_PER_ITEM,
} from '../src/store/photos.js';
import { createItem } from '../src/store/materials.js';
import {
  exportMaterialsBundle, importMaterialsBundle, validateMaterialsBundle,
} from '../src/store/transfer.js';

// ─── Фикстуры: настоящие файлы, а не «похожие на них» строки ──────────
//
// Тип определяется по сигнатуре, поэтому фикстура обязана быть настоящей
// картинкой: подделка не пройдёт проверку, и тест проверял бы не то.

/** Минимальный корректный JPEG (сигнатура FF D8 FF + хвост). */
function jpegBytes(size = 512) {
  const buf = Buffer.alloc(size, 0x20);
  buf[0] = 0xff; buf[1] = 0xd8; buf[2] = 0xff; buf[3] = 0xe0;
  // Маркер конца изображения — чтобы файл был похож на настоящий.
  buf[size - 2] = 0xff; buf[size - 1] = 0xd9;
  return buf;
}

/** Минимальный корректный PNG: 8-байтовая сигнатура + данные. */
function pngBytes(size = 512) {
  const buf = Buffer.alloc(size, 0x00);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  return buf;
}

/** WebP: RIFF....WEBP */
function webpBytes(size = 512) {
  const buf = Buffer.alloc(size, 0x00);
  Buffer.from('RIFF', 'ascii').copy(buf, 0);
  Buffer.from('WEBP', 'ascii').copy(buf, 8);
  return buf;
}

const b64 = (buf) => buf.toString('base64');

/** Материал в базе. */
function makeItem(db, id = 'item-1', name = 'Профиль рамы') {
  const r = createItem(db, { name });
  return r.item.id;
}

// ─── Тип файла ─────────────────────────────────────────────────────────

test('фото: тип определяется по сигнатуре', () => {
  // Клиент присылает mime, но верить ему нельзя: под image/jpeg может прийти
  // что угодно. Сигнатура — первые байты, её подделать можно только настоящим
  // файлом.
  assert.equal(detectPhotoType(jpegBytes())?.mime, 'image/jpeg');
  assert.equal(detectPhotoType(pngBytes())?.mime, 'image/png');
  assert.equal(detectPhotoType(webpBytes())?.mime, 'image/webp');
  assert.equal(detectPhotoType(Buffer.from('<html>не картинка</html>')), null);
  assert.equal(detectPhotoType(Buffer.alloc(0)), null);
  // GIF и SVG намеренно не поддерживаются: GIF не сжать без потери
  // анимации, а SVG — документ со скриптами внутри.
  assert.equal(detectPhotoType(Buffer.from('GIF89a....')), null);
  assert.equal(detectPhotoType(Buffer.from('<svg xmlns="..."></svg>')), null);
});

// ─── Загрузка ──────────────────────────────────────────────────────────

test('фото: добавляется и читается обратно теми же байтами', () => {
  const db = openDatabase(':memory:');
  const itemId = makeItem(db);
  const bytes = jpegBytes(1024);

  const r = addPhoto(db, itemId, { data: b64(bytes), name: 'профиль.jpg', width: 600, height: 400 });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.photo.mime, 'image/jpeg');
  assert.equal(r.photo.sizeBytes, 1024);
  assert.equal(r.photo.width, 600);
  assert.equal(r.photo.height, 400);
  // Адрес картинки отдаётся сразу: клиенту не нужно собирать его самому.
  assert.equal(r.photo.url, `/api/materials/photos/${r.photo.id}`);

  const found = getPhoto(db, r.photo.id);
  assert.ok(found);
  assert.deepEqual(found.data, bytes, 'байты не изменились');
  db.close();
});

test('фото: принимается data URL из буфера обмена', () => {
  // При вставке картинки из буфера браузер отдаёт data URL, а не чистый
  // base64. Отклонять его значило бы требовать от пользователя лишних
  // действий.
  const db = openDatabase(':memory:');
  const itemId = makeItem(db);
  const r = addPhoto(db, itemId, {
    data: `data:image/png;base64,${b64(pngBytes())}`, name: 'paste.png',
  });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.photo.mime, 'image/png');
  db.close();
});

test('фото: подделка под картинку отклоняется', () => {
  const db = openDatabase(':memory:');
  const itemId = makeItem(db);
  const r = addPhoto(db, itemId, {
    data: b64(Buffer.from('<html><script>alert(1)</script></html>')),
    mime: 'image/jpeg', // клиент врёт про тип
    name: 'hack.jpg',
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /JPEG, PNG/);
  assert.equal(countPhotos(db, itemId), 0, 'ничего не записалось');
  db.close();
});

test('фото: пустой файл и слишком большой отклоняются', () => {
  const db = openDatabase(':memory:');
  const itemId = makeItem(db);
  assert.equal(addPhoto(db, itemId, { data: '' }).ok, false);
  assert.equal(addPhoto(db, itemId, {}).ok, false);

  // Файл больше предела: сервер обязан отказать ДО записи в базу.
  const big = Buffer.alloc(PHOTO_MAX_BYTES + 1024);
  big[0] = 0xff; big[1] = 0xd8; big[2] = 0xff;
  const r = addPhoto(db, itemId, { data: big.toString('base64') });
  assert.equal(r.ok, false);
  assert.match(r.error, /МБ/);
  assert.equal(countPhotos(db, itemId), 0);
  db.close();
});

test('фото: чужой материал — отказ', () => {
  const db = openDatabase(':memory:');
  const r = addPhoto(db, 'нет-такого', { data: b64(jpegBytes()) });
  assert.equal(r.ok, false);
  assert.equal(r.status, 404);
  db.close();
});

test('фото: предел количества на материал', () => {
  const db = openDatabase(':memory:');
  const itemId = makeItem(db);
  for (let i = 0; i < PHOTO_MAX_PER_ITEM; i += 1) {
    assert.equal(addPhoto(db, itemId, { data: b64(jpegBytes()), name: `f${i}.jpg` }).ok, true);
  }
  const over = addPhoto(db, itemId, { data: b64(jpegBytes()), name: 'лишнее.jpg' });
  assert.equal(over.ok, false);
  assert.match(over.error, /больше нельзя/);
  assert.equal(countPhotos(db, itemId), PHOTO_MAX_PER_ITEM);
  db.close();
});

// ─── Порядок и главное фото ────────────────────────────────────────────

test('фото: первое фото — главное, следующее идёт за ним', () => {
  const db = openDatabase(':memory:');
  const itemId = makeItem(db);
  const a = addPhoto(db, itemId, { data: b64(jpegBytes()), name: 'первое.jpg' });
  const b = addPhoto(db, itemId, { data: b64(jpegBytes()), name: 'второе.jpg' });

  const list = listPhotos(db, itemId);
  assert.deepEqual(list.map((p) => p.name), ['первое.jpg', 'второе.jpg']);
  assert.equal(list[0].id, a.photo.id, 'главное — первое');
  db.close();
});

test('фото: «сделать главным» переносит в начало', () => {
  // Отдельного флага «главное» нет: два источника правды (флаг и порядок)
  // разошлись бы, и главным считалось бы одно, а показано другое.
  const db = openDatabase(':memory:');
  const itemId = makeItem(db);
  addPhoto(db, itemId, { data: b64(jpegBytes()), name: 'первое.jpg' });
  const b = addPhoto(db, itemId, { data: b64(jpegBytes()), name: 'второе.jpg' });

  assert.equal(makePhotoPrimary(db, b.photo.id).ok, true);
  const list = listPhotos(db, itemId);
  assert.equal(list[0].id, b.photo.id, 'второе стало главным');
  assert.equal(list[0].name, 'второе.jpg');
  db.close();
});

test('фото: «главным» для уже главного ничего не меняет', () => {
  const db = openDatabase(':memory:');
  const itemId = makeItem(db);
  const a = addPhoto(db, itemId, { data: b64(jpegBytes()), name: 'одно.jpg' });
  makePhotoPrimary(db, a.photo.id);
  const list = listPhotos(db, itemId);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, a.photo.id);
  db.close();
});

// ─── Список материалов ─────────────────────────────────────────────────

test('фото: у материала в списке есть главное фото', () => {
  // Список показывает миниатюру у каждой строки. Клиенту нужно готовое поле,
  // а не «возьми photos[0], если он есть».
  const db = openDatabase(':memory:');
  const itemId = makeItem(db);
  addPhoto(db, itemId, { data: b64(jpegBytes()), name: 'a.jpg' });

  const byItem = photosForItems(db, [itemId]);
  const list = byItem.get(itemId) ?? [];
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'a.jpg');
  db.close();
});

test('фото: photosForItems не делает запрос на каждый материал', () => {
  // Проверяем смысл: один вызов отдаёт фото для всех переданных материалов.
  const db = openDatabase(':memory:');
  const ids = [];
  for (let i = 0; i < 5; i += 1) {
    const id = makeItem(db, `item-${i}`, `Материал ${i}`);
    addPhoto(db, id, { data: b64(jpegBytes()), name: `фото-${i}.jpg` });
    ids.push(id);
  }
  const map = photosForItems(db, ids);
  assert.equal(map.size, 5);
  for (const id of ids) assert.equal(map.get(id).length, 1);
  db.close();
});

test('фото: материал без фото не попадает в карту', () => {
  const db = openDatabase(':memory:');
  const itemId = makeItem(db);
  const map = photosForItems(db, [itemId]);
  assert.equal(map.size, 0);
  db.close();
});

// ─── Удаление ──────────────────────────────────────────────────────────

test('фото: удаление не трогает материал', () => {
  const db = openDatabase(':memory:');
  const itemId = makeItem(db);
  const r = addPhoto(db, itemId, { data: b64(jpegBytes()) });

  const del = deletePhoto(db, r.photo.id);
  assert.equal(del.ok, true);
  assert.equal(del.itemId, itemId, 'известно, у какого материала убрали');
  assert.equal(getPhoto(db, r.photo.id), null);
  assert.ok(db.prepare('SELECT 1 AS x FROM mat_items WHERE id = ?').get(itemId), 'материал на месте');
  db.close();
});

test('фото: удаление материала уносит его фото', () => {
  // Иначе в базе остались бы сироты: они занимают место и не видны никому.
  const db = openDatabase(':memory:');
  const itemId = makeItem(db);
  addPhoto(db, itemId, { data: b64(jpegBytes()) });
  assert.equal(countAllPhotos(db), 1);

  db.prepare('DELETE FROM mat_items WHERE id = ?').run(itemId);
  assert.equal(countAllPhotos(db), 0, 'фото удалены каскадом');
  db.close();
});

test('фото: удаление несуществующего — отказ', () => {
  const db = openDatabase(':memory:');
  const r = deletePhoto(db, 'нет-такого');
  assert.equal(r.ok, false);
  assert.equal(r.status, 404);
  db.close();
});

// ─── Перенос вместе с базой ────────────────────────────────────────────

test('фото: выгружаются вместе с базой материалов', () => {
  // Без этого перенос базы терял бы фото молча: материалы есть, картинок нет.
  const db = openDatabase(':memory:');
  const itemId = makeItem(db);
  addPhoto(db, itemId, { data: b64(jpegBytes(700)), name: 'профиль.jpg' });

  const bundle = exportMaterialsBundle(db);
  assert.ok(Array.isArray(bundle.data.mat_item_photos));
  assert.equal(bundle.data.mat_item_photos.length, 1);
  assert.equal(bundle.counts.mat_item_photos, 1);
  // В JSON байтов нет — только base64.
  const row = bundle.data.mat_item_photos[0];
  assert.equal(typeof row.data, 'string');
  assert.equal(row.encoding, 'base64');
  assert.equal(Buffer.from(row.data, 'base64').length, 700);
  db.close();
});

test('фото: импорт в чистую базу восстанавливает фото и байты', () => {
  const src = openDatabase(':memory:');
  const itemId = makeItem(src);
  const bytes = jpegBytes(900);
  addPhoto(src, itemId, { data: b64(bytes), name: 'деталь.jpg', width: 800, height: 600 });
  const bundle = exportMaterialsBundle(src);
  src.close();

  const dst = openDatabase(':memory:');
  const r = importMaterialsBundle(dst, bundle);
  assert.equal(r.created.mat_item_photos, 1);

  const photos = listPhotos(dst, itemId);
  assert.equal(photos.length, 1);
  assert.equal(photos[0].name, 'деталь.jpg');
  assert.equal(photos[0].width, 800);
  const found = getPhoto(dst, photos[0].id);
  assert.deepEqual(found.data, bytes, 'байты восстановлены точно');
  dst.close();
});

test('фото: импорт файла без фото работает как раньше', () => {
  // Старые выгрузки не содержат раздела фото — они должны читаться.
  const src = openDatabase(':memory:');
  makeItem(src);
  const bundle = exportMaterialsBundle(src);
  delete bundle.data.mat_item_photos;
  src.close();

  // Валидация не должна требовать необязательный раздел.
  const { counts } = validateMaterialsBundle(bundle);
  assert.equal(counts.mat_item_photos, 0);

  const dst = openDatabase(':memory:');
  const r = importMaterialsBundle(dst, bundle);
  assert.equal(r.items, 1);
  dst.close();
});

test('фото: импорт отбрасывает фото без материала', () => {
  // Файл мог быть сделан на другой базе, где материал потом удалили.
  const src = openDatabase(':memory:');
  makeItem(src);
  const bundle = exportMaterialsBundle(src);
  bundle.data.mat_item_photos = [{
    id: 'photo-x', item_id: 'нет-такого-материала', mime: 'image/jpeg',
    data: b64(jpegBytes()), encoding: 'base64', sorting: 10,
  }];
  src.close();

  const dst = openDatabase(':memory:');
  const r = importMaterialsBundle(dst, bundle);
  assert.equal(r.created.mat_item_photos, 0);
  assert.equal(r.skipped.mat_item_photos, 1);
  assert.equal(countAllPhotos(dst), 0);
  dst.close();
});

// ─── Сервер и интерфейс ────────────────────────────────────────────────

test('фото: маршруты защищены и отдают картинку с nosniff', () => {
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  // Загрузка и удаление — только менеджер и выше.
  const upload = src.slice(src.indexOf("photosMatch"));
  assert.match(upload.slice(0, 900), /requireRole\('manager'\)/, 'загрузка требует роль');
  const del = src.slice(src.indexOf('photoDataMatch'));
  assert.match(del.slice(0, 1200), /requireRole\('manager'\)/, 'удаление требует роль');
  // Отдача байтов: тип из базы, запрет угадывать тип браузером.
  assert.match(src, /'X-Content-Type-Options': 'nosniff'/, 'nosniff на картинке');
  assert.match(src, /'Content-Type': found\.photo\.mime/, 'тип из базы');
});

test('фото: интерфейс сжимает снимок перед отправкой', () => {
  // Фото с телефона — 4–8 МБ и 4000 px. В базу такое класть нельзя.
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /async function downscaleImage\(/, 'есть сжатие');
  assert.match(app, /maxSide = 1200/, 'предел 1200 px');
  assert.match(app, /toDataURL\('image\/jpeg', 0\.85\)/, 'пережимает в JPEG');
  // PNG сохраняет прозрачность — вырезанной детали она нужна.
  assert.match(app, /isPng \? canvas\.toDataURL\('image\/png'\)/, 'PNG остаётся PNG');
});

test('фото: в списке материалов есть колонка фото', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const fn = app.slice(app.indexOf('function renderItemList('));
  assert.match(fn.slice(0, 1200), /'Фото'/, 'колонка есть');
  assert.match(fn.slice(0, 3000), /mat-thumb/, 'миниатюра');
  assert.match(fn.slice(0, 3000), /primaryPhoto/, 'берётся главное фото');
});

test('фото: галерея в карточке позволяет добавить, удалить и выбрать главное', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /function photoGallery\(/, 'есть галерея');
  const gallery = app.slice(app.indexOf('function photoGallery('));
  assert.match(gallery.slice(0, 6000), /\/photos`/, 'загрузка фото');
  assert.match(gallery.slice(0, 6000), /method: 'DELETE'/, 'удаление');
  assert.match(gallery.slice(0, 6000), /\/primary`/, 'выбор главного');
  // Фото показывается целиком, а не обрезается по центру: у детали важно
  // видеть всю деталь.
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.photo-tile img \{[^}]*object-fit: contain/, 'фото целиком');
  assert.match(css, /\.mat-thumb \{[^}]*object-fit: contain/, 'миниатюра целиком');
});

// ─── Увеличение при наведении ──────────────────────────────────────────

test('наведение: увеличение включается один раз и не дублирует обработчики', () => {
  // Обработчики вешаются на document, а не на каждую картинку: список
  // перерисовывается целиком после каждой правки, и вешать заново на 800
  // строк было бы и медленно, и легко забыть.
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /function installPhotoZoom\(/, 'есть установка обработчиков');
  assert.match(app, /installPhotoZoom\.done/, 'повторный вызов ничего не делает');
  assert.match(app, /installPhotoZoom\(\)/, 'вызывается при входе');
  // Селектор покрывает и миниатюры списка, и плитки галереи.
  const fn = app.slice(app.indexOf('function installPhotoZoom('));
  assert.match(fn.slice(0, 1200), /img\.mat-thumb, \.photo-tile img/, 'обе разновидности фото');
});

test('наведение: на тач-экране увеличение не включается', () => {
  // На тач-экране наведения нет, и всплывающее окно только мешало бы.
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /matchMedia\('\(hover: hover\)'\)/, 'проверка устройства с курсором');
});

test('наведение: окно влезает в экран при любом положении курсора', () => {
  // У края экрана увеличение не должно уезжать за границу: иначе видна
  // только часть фото, а именно у края списка оно и нужно чаще всего.
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const fn = app.slice(app.indexOf('function placePhotoZoom('));
  assert.match(fn.slice(0, 1200), /window\.innerWidth/, 'учитывает ширину окна');
  assert.match(fn.slice(0, 1200), /window\.innerHeight/, 'учитывает высоту окна');
  // Не влезло справа — показываем слева; не влезло снизу — выше курсора.
  assert.match(fn.slice(0, 1200), /left = x - pad - rect\.width/, 'перенос влево');
  assert.match(fn.slice(0, 1200), /top = y - pad - rect\.height/, 'перенос вверх');
});

test('наведение: пропорции фото сохраняются', () => {
  // Растянутое фото искажает деталь: широкий профиль выглядел бы как
  // квадрат. Размер считается по width/height, которые пришли с сервера.
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const fn = app.slice(app.indexOf('function showPhotoZoom('));
  assert.match(fn.slice(0, 1600), /Math\.min\(PHOTO_ZOOM_MAX \/ w/, 'вписывание с сохранением пропорций');
  assert.match(fn.slice(0, 1600), /getAttribute\('width'\)/, 'ширина из атрибута');
});

test('наведение: окно не перехватывает мышь и не мигает', () => {
  // pointer-events: none обязателен: иначе окно само оказывается под
  // курсором, вызывает mouseout у картинки, и оно начинает мигать.
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const block = css.slice(css.indexOf('.photo-zoom {'), css.indexOf('.photo-zoom {') + 600);
  assert.match(block, /pointer-events: none/, 'окно прозрачно для мыши');
  assert.match(block, /position: fixed/, 'позиция от окна, а не от страницы');
  // Скрывается при прокрутке, потере фокуса и Escape — иначе висело бы
  // поверх страницы после ухода курсора.
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /addEventListener\('scroll', hidePhotoZoom, true\)/, 'прячется при прокрутке');
  assert.match(app, /addEventListener\('blur', hidePhotoZoom\)/, 'прячется при потере фокуса');
  assert.match(app, /'Escape'/, 'прячется по Escape');
});

test('наведение: миниатюра подсказывает, что увеличится', () => {
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.mat-thumb \{[^}]*cursor: zoom-in/, 'курсор zoom-in');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /Наведите, чтобы увеличить/, 'подсказка в title');
});
