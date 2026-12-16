/**
 * Инструмент «Цвета»: заводятся новые цвета дерева и алюминиевых накладок.
 *
 * Цвет — запись базы номенклатуры (группа mg-colors). Конструктор раскладывает
 * их по трём спискам палитры: тона дерева, Sikkens, алюминий (RAL), — и
 * отдельно по списку пород для текстуры.
 *
 * Раньше вид определялся только по названию. Пользовательский «Алюминий
 * графит» попал бы в тона дерева, а новая порода — не попала бы в текстуры.
 * Теперь есть характеристика «Вид цвета» и признак «Доступен как текстура»;
 * они главнее названия. Не заданы — работает прежний разбор по названию,
 * поэтому палитра существующего справочника не меняется.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  COLOR_KINDS, COLOR_GROUP_ID, normalizeHex, kindFromName, resolveKind,
  toColor, listColors, getColor, createColor, updateColor, nextColorCode,
} from '../src/store/colors.js';
import { openDatabase } from '../src/store/db.js';
import { createSystem } from '../src/store/systems.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP = readFileSync(join(__dirname, '..', 'public', 'app.js'), 'utf8');
const HTML = readFileSync(join(__dirname, '..', 'public', 'index.html'), 'utf8');
const CSS = readFileSync(join(__dirname, '..', 'public', 'style.css'), 'utf8');
const SERVER = readFileSync(join(__dirname, '..', 'src', 'app', 'server.js'), 'utf8');
const MIGRATION = readFileSync(
  join(__dirname, '..', 'src', 'store', 'migrations', '026_color_kind.sql'), 'utf8');

// ─── База для тестов ─────────────────────────────────────────────────

/** Минимальная база номенклатуры с характеристиками цвета. */
function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE mat_units (code TEXT PRIMARY KEY, name TEXT, name_full TEXT, kind TEXT);
    CREATE TABLE mat_attr_groups (id TEXT PRIMARY KEY, name TEXT, name_norm TEXT, sorting INTEGER, note TEXT);
    CREATE TABLE mat_groups (id TEXT PRIMARY KEY, code TEXT, name TEXT);
    CREATE TABLE mat_attrs (
      id TEXT PRIMARY KEY, code TEXT, name TEXT, name_norm TEXT, group_id TEXT,
      value_type TEXT, unit TEXT, min_value REAL, max_value REAL, precision INTEGER,
      options TEXT, is_required INTEGER, is_key INTEGER, note TEXT,
      created_at TEXT, updated_at TEXT
    );
    CREATE TABLE mat_items (
      id TEXT PRIMARY KEY, code TEXT, name TEXT, group_id TEXT, unit TEXT,
      price_cents INTEGER, price_unit TEXT, note TEXT, is_active INTEGER,
      legacy_ref TEXT, legacy_class TEXT, created_at TEXT, updated_at TEXT
    );
    CREATE TABLE mat_values (
      item_id TEXT, attr_id TEXT, value_num REAL, value_text TEXT, value_bool INTEGER,
      PRIMARY KEY (item_id, attr_id)
    );
    INSERT INTO mat_units VALUES ('pcs', 'шт', 'штука', 'count');
    INSERT INTO mat_groups VALUES ('mg-colors', 'colors', 'Цвета и покрытия');
    INSERT INTO mat_attrs VALUES ('a-cvet', 'cvet', 'Цвет', 'цвет', 'grp-color', 'text', NULL, NULL, NULL, 0, NULL, 0, 0, NULL, '2026-01-01', '2026-01-01');
    INSERT INTO mat_attrs VALUES ('a-hex', 'kod_cveta', 'Код цвета', 'кодцвета', 'grp-color', 'text', NULL, NULL, NULL, 0, NULL, 0, 0, NULL, '2026-01-01', '2026-01-01');
    INSERT INTO mat_attrs VALUES ('a-ral', 'ral', 'RAL', 'ral', 'grp-color', 'text', NULL, NULL, NULL, 0, NULL, 0, 0, NULL, '2026-01-01', '2026-01-01');
    INSERT INTO mat_attrs VALUES ('a-art', 'artikul', 'Артикул', 'артикул', 'grp-color', 'text', NULL, NULL, NULL, 0, NULL, 0, 0, NULL, '2026-01-01', '2026-01-01');
    INSERT INTO mat_attrs VALUES ('a-kind', 'vid_cveta', 'Вид цвета', 'видцвета', 'grp-color', 'enum', NULL, NULL, NULL, 0, 'Дерево
Алюминий (RAL)
Sikkens', 0, 0, NULL, '2026-01-01', '2026-01-01');
    INSERT INTO mat_attrs VALUES ('a-tex', 'tekstura', 'Доступен как текстура', 'текстура', 'grp-color', 'bool', NULL, NULL, NULL, 0, NULL, 0, 0, NULL, '2026-01-01', '2026-01-01');
  `);
  return db;
}

/** Старая запись без новых характеристик — как в справочнике эталона. */
function insertLegacyColor(db, { name, hex = '', ral = '' }) {
  const id = 'legacy-' + Math.random().toString(36).slice(2);
  db.prepare(`INSERT INTO mat_items (id, code, name, group_id, unit, is_active, created_at, updated_at)
              VALUES (?, ?, ?, 'mg-colors', 'pcs', 1, '2026-01-01', '2026-01-01')`)
    .run(id, '000000001', name);
  const set = (attrId, text) => db.prepare(
    'INSERT INTO mat_values (item_id, attr_id, value_text) VALUES (?, ?, ?)').run(id, attrId, text);
  set('a-cvet', name);
  if (hex) set('a-hex', hex);
  if (ral) set('a-ral', ral);
  return id;
}

// ─── Hex ───

test('hex: приводится к #RRGGBB', () => {
  assert.equal(normalizeHex('7b5b45'), '#7B5B45');
  assert.equal(normalizeHex('#7B5B45'), '#7B5B45');
  assert.equal(normalizeHex('  #abc '), '#AABBCC', 'трёхзначная запись разворачивается');
  assert.equal(normalizeHex(''), '');
  assert.equal(normalizeHex('не-hex'), '');
  assert.equal(normalizeHex('#12345'), '', 'пять знаков — не hex');
});

// ─── Вид цвета ───

test('вид: по названию — как было в палитре', () => {
  assert.equal(kindFromName('RAL 7024 матовый'), 'ral');
  assert.equal(kindFromName('Sikkens A0.10.20'), 'sikkens');
  assert.equal(kindFromName('Античный дуб'), 'wood');
  assert.equal(kindFromName('Белый'), 'wood');
  // RAL в поле RAL, а не в названии
  assert.equal(kindFromName('Белый', 'RAL 9016'), 'ral');
});

test('вид: характеристика главнее названия', () => {
  // Пользовательский цвет: в названии «алюминий», но вид задан явно
  assert.equal(resolveKind({ name: 'Алюминий графит', kind: 'ral' }), 'ral');
  // И наоборот: «дуб» в названии, но это алюминиевая накладка
  assert.equal(resolveKind({ name: 'Дуб под алюминий', kind: 'ral' }), 'ral');
});

test('вид: принимает и код, и подпись', () => {
  assert.equal(resolveKind({ name: 'x', kind: 'ral' }), 'ral', 'код из формы');
  assert.equal(resolveKind({ name: 'x', kind: 'Алюминий (RAL)' }), 'ral', 'подпись из базы');
  assert.equal(resolveKind({ name: 'x', kind: 'Sikkens' }), 'sikkens');
  assert.equal(resolveKind({ name: 'x', kind: 'Дерево' }), 'wood');
});

test('вид: пустая характеристика — разбор по названию', () => {
  assert.equal(resolveKind({ name: 'RAL 9005', kind: '' }), 'ral');
  assert.equal(resolveKind({ name: 'Сосна', kind: null }), 'wood');
  assert.equal(resolveKind({ name: 'Сосна', kind: undefined }), 'wood');
});

// ─── Создание ───

test('создание: тон дерева с породой', () => {
  const db = makeDb();
  const r = createColor(db, {
    name: 'Дуб морёный', kind: 'wood', hex: '#5B4636', texture: true, note: 'тест',
  });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.color.name, 'Дуб морёный');
  assert.equal(r.color.kind, 'wood');
  assert.equal(r.color.hex, '#5B4636');
  assert.equal(r.color.texture, true, 'признак текстуры записан');
  assert.match(r.color.code, /^\d{9}$/, 'артикул из девяти цифр');
  db.close();
});

test('создание: алюминиевая накладка', () => {
  const db = makeDb();
  const r = createColor(db, {
    name: 'Алюминий графит', kind: 'ral', hex: '3A3F44', ral: 'RAL 7024',
  });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.color.kind, 'ral');
  assert.equal(r.color.hex, '#3A3F44', 'решётка добавляется');
  assert.equal(r.color.ral, 'RAL 7024');
  db.close();
});

test('создание: Sikkens', () => {
  const db = makeDb();
  const r = createColor(db, { name: 'Sikkens X1', kind: 'sikkens', hex: '#8B6F47' });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.color.kind, 'sikkens');
  db.close();
});

test('создание: дубль наименования отклоняется', () => {
  const db = makeDb();
  assert.equal(createColor(db, { name: 'Дуб', kind: 'wood', hex: '#111111' }).ok, true);
  const dup = createColor(db, { name: 'дуб', kind: 'wood', hex: '#222222' });
  assert.equal(dup.ok, false);
  assert.match(dup.error, /уже есть в справочнике/);
  db.close();
});

test('создание: плохой hex отклоняется', () => {
  const db = makeDb();
  const r = createColor(db, { name: 'Цвет', kind: 'wood', hex: 'не-hex' });
  assert.equal(r.ok, false);
  assert.match(r.error, /hex из шести знаков/);
  db.close();
});

test('создание: без наименования отклоняется', () => {
  const db = makeDb();
  const r = createColor(db, { name: '  ', kind: 'wood', hex: '#111111' });
  assert.equal(r.ok, false);
  assert.match(r.error, /наименование/i);
  db.close();
});

test('создание: неверный вид отклоняется', () => {
  const db = makeDb();
  const r = createColor(db, { name: 'Цвет', kind: 'металл', hex: '#111111' });
  assert.equal(r.ok, false);
  assert.match(r.error, /Вид цвета/);
  db.close();
});

test('создание: артикул продолжает нумерацию справочника', () => {
  const db = makeDb();
  // Запись с эталонным номером
  db.prepare(`INSERT INTO mat_items (id, code, name, group_id, unit, is_active, created_at, updated_at)
              VALUES ('x1', '000010260', 'Старый', 'mg-colors', 'pcs', 1, '2026-01-01', '2026-01-01')`).run();
  assert.equal(nextColorCode(db), '000010261');
  const r = createColor(db, { name: 'Новый', kind: 'wood', hex: '#111111' });
  assert.equal(r.color.code, '000010261');
  db.close();
});

test('создание: без номеров эталона нумерация начинается с 000020000', () => {
  const db = makeDb();
  assert.equal(nextColorCode(db), '000020000');
  db.close();
});

// ─── Признак текстуры ───

test('текстура: явная галочка главнее названия', () => {
  const db = makeDb();
  // «Дуб» в названии, но галочка снята — в текстуры не попадает
  const no = createColor(db, { name: 'Дуб без породы', kind: 'wood', hex: '#111111', texture: false });
  assert.equal(no.color.texture, false);
  // Название без породы, но галочка стоит — попадает
  const yes = createColor(db, { name: 'Краска под орех', kind: 'wood', hex: '#222222', texture: true });
  assert.equal(yes.color.texture, true);
  db.close();
});

test('текстура: у старой записи признак не задан', () => {
  const db = makeDb();
  insertLegacyColor(db, { name: 'Сосна', hex: 'E8D5A9' });
  const c = listColors(db)[0];
  assert.equal(c.texture, null, 'не задан — породу решает название');
  db.close();
});

// ─── Правка ───

test('правка: смена вида переносит цвет в другой список', () => {
  const db = makeDb();
  const r = createColor(db, { name: 'Цвет', kind: 'wood', hex: '#111111' });
  const up = updateColor(db, r.color.id, { kind: 'ral', ral: 'RAL 9005', hex: '#0A0A0A' });
  assert.equal(up.ok, true, up.error);
  assert.equal(up.color.kind, 'ral');
  assert.equal(up.color.hex, '#0A0A0A');
  assert.equal(up.color.ral, 'RAL 9005');
  db.close();
});

test('правка: переименование проверяет дубль', () => {
  const db = makeDb();
  const a = createColor(db, { name: 'Первый', kind: 'wood', hex: '#111111' });
  createColor(db, { name: 'Второй', kind: 'wood', hex: '#222222' });
  const up = updateColor(db, a.color.id, { name: 'Второй' });
  assert.equal(up.ok, false);
  assert.match(up.error, /уже есть в справочнике/);
  db.close();
});

test('правка: своё же имя не считается дублем', () => {
  const db = makeDb();
  const a = createColor(db, { name: 'Цвет', kind: 'wood', hex: '#111111' });
  const up = updateColor(db, a.color.id, { name: 'Цвет' });
  assert.equal(up.ok, true, up.error);
  db.close();
});

test('правка: скрытие убирает из палитры, но оставляет в базе', () => {
  const db = makeDb();
  const r = createColor(db, { name: 'Скрываемый', kind: 'wood', hex: '#111111' });
  updateColor(db, r.color.id, { isActive: false });
  assert.equal(listColors(db).length, 0, 'в палитре нет');
  assert.equal(listColors(db, { includeHidden: true }).length, 1, 'в инструменте есть');
  assert.equal(getColor(db, r.color.id).isActive, false);
  db.close();
});

test('правка: возврат из скрытых', () => {
  const db = makeDb();
  const r = createColor(db, { name: 'Цвет', kind: 'wood', hex: '#111111' });
  updateColor(db, r.color.id, { isActive: false });
  updateColor(db, r.color.id, { isActive: true });
  assert.equal(listColors(db).length, 1);
  db.close();
});

test('правка: неизвестный id отклоняется', () => {
  const db = makeDb();
  const r = updateColor(db, 'нет-такого', { name: 'x' });
  assert.equal(r.ok, false);
  assert.match(r.error, /не найден/);
  db.close();
});

// ─── Миграция ───

test('миграция: характеристики объявлены', () => {
  assert.match(MIGRATION, /'vid_cveta'/, 'Вид цвета');
  assert.match(MIGRATION, /'tekstura'/, 'Доступен как текстура');
  assert.match(MIGRATION, /'grp-color'/, 'группа «Цвет»');
  assert.match(MIGRATION, /'enum'/, 'вид — выбор из списка');
  assert.match(MIGRATION, /'bool'/, 'текстура — да/нет');
});

test('миграция: старые записи не трогаются', () => {
  // Заполнять признаки задним числом нельзя: палитра изменилась бы у всех
  // существующих цветов. Разбор по названию остаётся для них рабочим.
  assert.doesNotMatch(MIGRATION, /INSERT OR REPLACE INTO mat_values/,
    'значения существующих цветов миграция не пишет');
});

// ─── Цвета в системах ───
//
// Цвета — общая палитра производства, но хранятся как материалы: связь
// system_items. Раньше палитра была только у ОДА 13/30, а системы из прайса
// ПВХ и новые системы оставались без цветов.

test('цвета: новый цвет доступен во всех системах', () => {
  const db = openDatabase(':memory:');
  createSystem(db, { id: 'red-max-58-seriya', name: 'RED MAX 58 серия' });
  const r = createColor(db, { name: 'RAL 9005 тест', kind: 'ral', hex: '#0A0A0A' });
  assert.equal(r.ok, true, r.error);
  const sysIds = r.color.systems.map((s) => s.id);
  assert.ok(sysIds.includes('red-max-58-seriya'), 'цвет привязан к новой системе');
  assert.ok(sysIds.includes('oda-13-30'), 'и к системе по умолчанию');
  const inNew = listColors(db, { system: 'red-max-58-seriya' }).map((c) => c.id);
  assert.ok(inNew.includes(r.color.id), 'виден в палитре новой системы');
  db.close();
});

test('цвета: карточка может оставить цвет только выбранным системам', () => {
  const db = openDatabase(':memory:');
  createSystem(db, { id: 'wood-only', name: 'Только дерево' });
  const r = createColor(db, { name: 'Дуб тест', kind: 'wood' });
  const upd = updateColor(db, r.color.id, { systems: ['wood-only'] });
  assert.equal(upd.ok, true, upd.error);
  assert.deepEqual(upd.color.systems.map((s) => s.id), ['wood-only'], 'вернулся новый состав систем');
  assert.ok(listColors(db, { system: 'wood-only' }).some((c) => c.id === r.color.id));
  assert.ok(!listColors(db, { system: 'oda-13-30' }).some((c) => c.id === r.color.id),
    'в снятой системе цвета нет');
  db.close();
});

test('цвета: миграция 035 раздаёт существующие цвета всем системам', () => {
  const db = openDatabase(':memory:');
  createSystem(db, { id: 'novaya-sistema', name: 'Новая система' });
  const r = createColor(db, { name: 'RAL 7000 тест', kind: 'ral' });
  // Имитируем базу до миграции: цвет привязан только к системе по умолчанию.
  db.prepare("DELETE FROM system_items WHERE item_id = ? AND system_id <> 'oda-13-30'").run(r.color.id);
  assert.ok(!listColors(db, { system: 'novaya-sistema' }).some((c) => c.id === r.color.id),
    'до миграции в новой системе цвета нет');

  const sql = readFileSync(
    join(__dirname, '..', 'src', 'store', 'migrations', '035_colors_to_systems.sql'), 'utf8');
  assert.match(sql, /INSERT OR IGNORE INTO system_items/, 'не перезаписывает существующие связи');
  assert.match(sql, /m\.group_id = 'mg-colors'/, 'только цвета');
  assert.match(sql, /CROSS JOIN mat_items/, 'каждому цвету — каждая система');
  db.exec(sql);
  assert.ok(listColors(db, { system: 'novaya-sistema' }).some((c) => c.id === r.color.id),
    'после миграции цвет виден в новой системе');
  const count = db.prepare('SELECT COUNT(*) c FROM system_items WHERE item_id = ?').get(r.color.id).c;
  db.exec(sql);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM system_items WHERE item_id = ?').get(r.color.id).c, count,
    'повторный запуск безопасен');
  db.close();
});

test('цвета: новая система сразу получает цвета', () => {
  const db = openDatabase(':memory:');
  const c = createColor(db, { name: 'Белый тест', kind: 'ral', hex: '#FFFFFF' });
  const sys = createSystem(db, { id: 'blank-system', name: 'Пустая система' });
  assert.equal(sys.ok, true, sys.error);
  assert.ok(listColors(db, { system: 'blank-system' }).some((x) => x.id === c.color.id),
    'цвет доступен в новой системе без образца');
  db.close();
});

// ─── Сервер ───

test('сервер: маршруты инструмента', () => {
  assert.ok(SERVER.includes("path === '/api/colors'"), 'список и создание');
  assert.ok(SERVER.includes('colorMatch'), 'маршрут правки по id');
  assert.match(SERVER, /colors\.listColors/, 'чтение через модуль');
  assert.match(SERVER, /colors\.createColor/, 'создание');
  assert.match(SERVER, /colors\.updateColor/, 'правка');
});

test('сервер: запись только менеджеру', () => {
  const post = SERVER.slice(SERVER.indexOf("path === '/api/colors'"));
  assert.match(post.slice(0, 400), /requireRole\('manager'\)/, 'создание требует роль');
  const put = SERVER.slice(SERVER.indexOf('colorMatch'));
  assert.match(put.slice(0, 500), /requireRole\('manager'\)/, 'правка требует роль');
});

test('сервер: палитра берёт вид из модуля', () => {
  // Палитра строится по системе: ?system=<id> отбирает цвета этой системы,
  // без параметра — система по умолчанию. Цвета всё равно читаются модулем,
  // а не запросом в обход него.
  assert.match(SERVER, /colors\.listColors\(db, \{ system:/, 'палитра читает цвета через модуль');
  assert.match(SERVER, /c\.kind === 'ral'/, 'алюминий по виду');
  assert.match(SERVER, /c\.kind === 'sikkens'/, 'Sikkens по виду');
  assert.match(SERVER, /c\.texture === null/, 'признак текстуры главнее названия');
});

// ─── Интерфейс ───

test('интерфейс: вкладка «Цвета» рядом с характеристиками', () => {
  assert.match(HTML, /data-mat-tab="colors"[^>]*>Цвета</, 'вкладка есть');
  // Стоит в одном ряду с остальными вкладками базы
  const tabs = HTML.slice(HTML.indexOf('mat-tabs'), HTML.indexOf('mat-tabs') + 700);
  for (const label of ['Характеристики', 'Материалы', 'Фурнитура', 'Цвета']) {
    assert.ok(tabs.includes(label), `вкладка «${label}» в том же ряду`);
  }
});

test('интерфейс: панель цветов с поиском, фильтром и кнопкой', () => {
  assert.match(HTML, /data-mat-pane="colors"/, 'панель');
  assert.match(HTML, /id="color-search"/, 'поиск');
  assert.match(HTML, /id="color-kind-filter"/, 'фильтр по виду');
  assert.match(HTML, /id="btn-color-new"[^>]*>\+ Новый цвет</, 'кнопка создания');
  assert.match(HTML, /id="color-list"/, 'список');
  assert.match(HTML, /id="color-form-wrap"/, 'форма');
});

test('интерфейс: переключение вкладки загружает цвета', () => {
  const fn = APP.slice(APP.indexOf('function switchMatTab'));
  assert.match(fn.slice(0, 600), /name === 'colors'/, 'ветка цветов');
  assert.match(fn.slice(0, 600), /loadColorList\(\)/, 'загрузка списка');
});

test('интерфейс: форма цвета', () => {
  const fn = APP.slice(APP.indexOf('function openColorForm'));
  const body = fn.slice(0, 9000);
  assert.match(body, /name: 'name'/, 'наименование');
  assert.match(body, /name: 'kind'/, 'вид цвета');
  assert.match(body, /name: 'hex'/, 'код цвета');
  assert.match(body, /color-hex-picker/, 'цветовой пикер');
  assert.match(body, /name: 'ral'/, 'RAL');
  assert.match(body, /Доступен как текстура/, 'признак породы');
  assert.match(body, /\/api\/colors/, 'сохранение через API');
});

test('интерфейс: подсказка зависит от вида', () => {
  const fn = APP.slice(APP.indexOf('function openColorForm'));
  const body = fn.slice(0, 4000);
  assert.match(body, /Алюминиевая накладка/, 'подсказка для алюминия');
  assert.match(body, /Тон дерева/, 'подсказка для дерева');
  assert.match(body, /ralInput\.closest\('label'\)\.hidden/, 'RAL скрывается у дерева');
  assert.match(body, /textureRow\.hidden/, 'текстура скрывается у алюминия');
});

test('интерфейс: после правки цветов палитра перечитывается для текущей системы', () => {
  const fn = APP.slice(APP.indexOf('async function refreshPalettes'));
  const body = fn.slice(0, 900);
  assert.match(body, /api\('\/api\/palettes' \+ qs\)/, 'перечитывает палитру');
  assert.match(body, /system=\$\{encodeURIComponent\(systemId\)\}/, 'с системой конструктора');
  assert.match(body, /renderColorSettings/, 'перерисовывает блок цветов конструктора');
});

test('интерфейс: форма цвета показывает системы и шлёт их', () => {
  const fn = APP.slice(APP.indexOf('function openColorForm'));
  const body = fn.slice(0, 9000);
  assert.match(body, /colorSystemChecks/, 'галочки систем');
  assert.match(body, /systems: colorSystemChecks\.filter/, 'состав систем уходит на сервер');
  assert.match(body, /'Системы'/, 'раздел «Системы» в форме');
  assert.match(body, /Новый цвет.*отмечается во всех системах|во всех системах/, 'новый цвет — во всех системах');
});

test('интерфейс: стили инструмента', () => {
  assert.match(CSS, /\.color-chip-swatch/, 'образец цвета');
  assert.match(CSS, /\.color-hex-row/, 'строка поля hex');
  assert.match(CSS, /\.color-table tr\.is-hidden-color/, 'скрытая запись');
  assert.match(CSS, /\.color-kind/, 'метка вида');
});
