/**
 * Экспорт и импорт систем.
 *
 * Проверяем то, ради чего файл существует (перенос производства на новый
 * сервер), и то, что легко сломать:
 *   1. В файл едет система целиком: поля, настройки, цвета, связи.
 *   2. Маркер и версия проверяются: чужой файл не разбирается.
 *   3. Импорт в чистую базу создаёт системы со всеми настройками.
 *   4. Режим «дополнить» не стирает лишнее, «заменить» — стирает.
 *   5. Связи с материалами и фурнитурой, которых нет в базе, не теряются
 *      молча — попадают в отчёт.
 *   6. Системы, которых нет в файле, не удаляются.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { openDatabase, createSpecRule, listSpecRules, createOrder } from '../src/store/db.js';
import {
  exportSystemsBundle, importSystemsBundle, validateSystemsBundle,
  SYSTEMS_FORMAT, SYSTEMS_VERSION,
} from '../src/store/transfer.js';
import { createSystem, getConstructive, saveConstructive } from '../src/store/systems.js';
import { createItem } from '../src/store/materials.js';

/**
 * База без систем.
 *
 * `openDatabase(':memory:')` засеивает систему по умолчанию («ОДА 13/30») с
 * настройками и цветами — в тестах переноса она мешает считать созданные и
 * обновлённые. Убираем её прямым SQL: через `deleteSystem` нельзя, он
 * отказывается удалять последнюю систему.
 */
function blankDb() {
  const db = openDatabase(':memory:');
  db.exec('DELETE FROM system_items');
  db.exec('DELETE FROM system_furniture');
  db.exec('DELETE FROM constructive_settings');
  db.exec('DELETE FROM constructive_colors');
  db.exec('DELETE FROM systems');
  return db;
}

/** Система с настройками, цветом и привязкой материала. */
function seedSystem(db, id, name) {
  const r = createSystem(db, { id, name, sorting: 10 });
  assert.equal(r.ok, true, r.error);
  saveConstructive(db, id, {
    values: { frame: 66, impost: 60, sash: 55 },
    colors: { frame: '#ffffff' },
  });
  const item = createItem(db, { name: `Профиль ${id}`, code: `CODE-${id}` });
  db.prepare('INSERT OR IGNORE INTO system_items (system_id, item_id) VALUES (?,?)').run(id, item.item.id);
  return item.item.id;
}

// ─── Экспорт ───────────────────────────────────────────────────────────

test('системы: выгружаются с настройками, цветами и связями', () => {
  const db = blankDb();
  const itemId = seedSystem(db, 'sys-a', 'Система А');

  const bundle = exportSystemsBundle(db);
  assert.equal(bundle.format, SYSTEMS_FORMAT);
  assert.equal(bundle.version, SYSTEMS_VERSION);

  assert.equal(bundle.data.systems.length, 1);
  assert.equal(bundle.data.systems[0].id, 'sys-a');
  // В файле есть все поля системы, а не только id и название: иначе перенос
  // потерял бы минимальные размеры и максимальный вес створки.
  for (const f of ['code', 'name', 'note', 'is_active', 'sorting', 'min_width', 'min_height', 'max_sash_weight']) {
    assert.ok(f in bundle.data.systems[0], `поле ${f} есть в файле`);
  }

  const settings = bundle.data.constructive_settings;
  assert.ok(settings.length >= 3, 'настройки выгружены');
  assert.ok(settings.every((s) => s.system_id === 'sys-a'));

  assert.equal(bundle.data.constructive_colors.length, 1);
  assert.equal(bundle.data.system_items.length, 1);
  assert.equal(bundle.data.system_items[0].item_id, itemId);

  // Даты не выгружаются: они локальные для базы.
  assert.ok(!('created_at' in bundle.data.systems[0]), 'дата создания не выгружается');
  db.close();
});

test('системы: счётчики в конверте совпадают с содержимым', () => {
  const db = blankDb();
  seedSystem(db, 'sys-a', 'Система А');
  const b = exportSystemsBundle(db);
  assert.equal(b.counts.systems, b.data.systems.length);
  assert.equal(b.counts.constructive_settings, b.data.constructive_settings.length);
  assert.equal(b.counts.constructive_colors, b.data.constructive_colors.length);
  assert.equal(b.counts.system_items, b.data.system_items.length);
  db.close();
});

test('системы: названия настроек конструктива едут вместе с системой', () => {
  const src = blankDb();
  seedSystem(src, 'sys-a', 'Система А');
  saveConstructive(src, 'sys-a', {
    labels: { frame: 'Ширина рамы', group_impost: 'Импост ПВХ' },
  });
  const bundle = JSON.parse(JSON.stringify(exportSystemsBundle(src)));
  const dst = blankDb();
  importSystemsBundle(dst, bundle);
  const c = getConstructive(dst, 'sys-a');
  assert.equal(c.labels.frame, 'Ширина рамы', 'название поля перенеслось');
  assert.equal(c.labels.group_impost, 'Импост ПВХ', 'название раздела перенеслось');
  assert.equal(c.colors.frame, '#ffffff', 'цвета слоёв не смешались с названиями');
  assert.equal(c.values.frame, 66, 'размеры на месте');
  src.close();
  dst.close();
});

// ─── Проверка файла ────────────────────────────────────────────────────

test('системы: чужой файл не принимается', () => {
  const db = blankDb();
  seedSystem(db, 'sys-a', 'Система А');
  const bundle = exportSystemsBundle(db);

  // Файл материалов с тем же содержимым не должен пройти как файл систем.
  const wrong = { ...bundle, format: 'oknaprofi-materials' };
  assert.throws(() => validateSystemsBundle(wrong), /не файл систем/);

  // Более новая версия формата — отказ: старый код не знает новых полей.
  const future = { ...bundle, version: SYSTEMS_VERSION + 1 };
  assert.throws(() => validateSystemsBundle(future), /более новой версией/);

  assert.throws(() => validateSystemsBundle(null), /пуст/);
  assert.throws(() => validateSystemsBundle({ format: SYSTEMS_FORMAT, version: 1 }), /нет раздела data/);
  db.close();
});

test('системы: файл без систем и с дублями отклоняется', () => {
  const db = blankDb();
  seedSystem(db, 'sys-a', 'Система А');
  const bundle = exportSystemsBundle(db);

  const empty = JSON.parse(JSON.stringify(bundle));
  empty.data.systems = [];
  assert.throws(() => validateSystemsBundle(empty), /ни одной системы/);

  const dup = JSON.parse(JSON.stringify(bundle));
  dup.data.systems.push({ ...dup.data.systems[0] });
  assert.throws(() => validateSystemsBundle(dup), /дважды/);

  const noName = JSON.parse(JSON.stringify(bundle));
  noName.data.systems[0].name = '';
  assert.throws(() => validateSystemsBundle(noName), /не указано название/);
  db.close();
});

test('системы: настройка с нечисловым значением отклоняется', () => {
  // «66 мм» вместо 66 дало бы NaN во всей геометрии.
  const db = blankDb();
  seedSystem(db, 'sys-a', 'Система А');
  const bundle = exportSystemsBundle(db);
  bundle.data.constructive_settings[0].value = '66 мм';
  assert.throws(() => validateSystemsBundle(bundle), /должно быть числом/);
  db.close();
});

// ─── Импорт ────────────────────────────────────────────────────────────

test('системы: импорт в чистую базу восстанавливает всё', () => {
  const src = blankDb();
  seedSystem(src, 'sys-a', 'Система А');
  saveConstructive(src, 'sys-a', { values: { frame: 70 }, colors: { sash: '#000000' } });
  const bundle = exportSystemsBundle(src);
  src.close();

  // Чистая база: импортируем систему и материал (связь ссылается на него).
  const dst = blankDb();
  const dstItem = createItem(dst, { name: 'Профиль sys-a', code: 'CODE-sys-a' });
  // В файле item_id от исходной базы — подменим на локальный, как это было
  // бы после импорта базы материалов (материалы получают свои id).
  for (const row of bundle.data.system_items) row.item_id = dstItem.item.id;

  const r = importSystemsBundle(dst, bundle);
  assert.equal(r.systems.created, 1);
  assert.equal(r.systems.updated, 0);

  const sys = dst.prepare('SELECT * FROM systems WHERE id = ?').get('sys-a');
  assert.ok(sys, 'система создана');
  assert.equal(sys.name, 'Система А');

  const after = getConstructive(dst, 'sys-a');
  assert.equal(after.values.frame, 70, 'настройка frame восстановлена');
  assert.equal(after.colors.sash, '#000000', 'цвет слоя восстановлен');

  const link = dst.prepare('SELECT 1 AS x FROM system_items WHERE system_id = ? AND item_id = ?')
    .get('sys-a', dstItem.item.id);
  assert.ok(link, 'связь с материалом восстановлена');
  dst.close();
});


test('системы: импорт обновляет существующую систему по полям', () => {
  const src = blankDb();
  seedSystem(src, 'sys-a', 'Система А');
  const bundle = exportSystemsBundle(src);
  src.close();

  const dst = blankDb();
  createSystem(dst, { id: 'sys-a', name: 'Старое название', sorting: 1 });

  const r = importSystemsBundle(dst, bundle);
  assert.equal(r.systems.updated, 1);
  assert.equal(r.systems.created, 0);

  const sys = dst.prepare('SELECT name, sorting FROM systems WHERE id = ?').get('sys-a');
  assert.equal(sys.name, 'Система А', 'название обновлено из файла');
  dst.close();
});

test('системы: режим «дополнить» не стирает настройки, которых нет в файле', () => {
  const src = blankDb();
  seedSystem(src, 'sys-a', 'Система А');
  const bundle = exportSystemsBundle(src);
  // Убираем одну настройку из файла — в приёмнике она должна остаться.
  const removed = bundle.data.constructive_settings.pop();
  src.close();

  const dst = blankDb();
  createSystem(dst, { id: 'sys-a', name: 'Система А' });
  saveConstructive(dst, 'sys-a', { values: { [removed.key]: 999 } });

  importSystemsBundle(dst, bundle, { mode: 'merge' });
  const after = getConstructive(dst, 'sys-a');
  assert.equal(after.values[removed.key], 999, 'настройка вне файла сохранилась');
  dst.close();
});

test('системы: режим «заменить» стирает настройки систем из файла', () => {
  // Смысл replace: то, что убрали в источнике, исчезнет и здесь. Иначе
  // перенос «как было» невозможен — лишние настройки остались бы висеть.
  const src = blankDb();
  seedSystem(src, 'sys-a', 'Система А');
  const bundle = exportSystemsBundle(src);
  const removed = bundle.data.constructive_settings.pop();
  src.close();

  const dst = blankDb();
  createSystem(dst, { id: 'sys-a', name: 'Система А' });
  saveConstructive(dst, 'sys-a', { values: { [removed.key]: 999 } });

  importSystemsBundle(dst, bundle, { mode: 'replace' });
  const after = getConstructive(dst, 'sys-a');
  assert.equal(after.values[removed.key], undefined, 'настройка вне файла удалена');
  dst.close();
});

test('системы: системы, которых нет в файле, не удаляются', () => {
  // Удаление системы — отдельное действие с проверкой, что она не в заказах.
  // Побочным эффектом импорта этого быть не должно.
  const src = blankDb();
  seedSystem(src, 'sys-a', 'Система А');
  const bundle = exportSystemsBundle(src);
  src.close();

  const dst = blankDb();
  createSystem(dst, { id: 'sys-other', name: 'Другая система' });

  importSystemsBundle(dst, bundle, { mode: 'replace' });
  const other = dst.prepare('SELECT 1 AS x FROM systems WHERE id = ?').get('sys-other');
  assert.ok(other, 'посторонняя система осталась');
  dst.close();
});

test('системы: связи без материалов и фурнитуры попадают в отчёт', () => {
  // На новом сервере справочники импортируют ПЕРВЫМИ. Если этого не сделали,
  // связи не создадутся — и об этом надо сказать, иначе каталог системы
  // окажется пустым, и причину будут искать глазами.
  const src = blankDb();
  seedSystem(src, 'sys-a', 'Система А');
  db_furniture(src);
  const bundle = exportSystemsBundle(src);
  src.close();

  const dst = blankDb();
  const r = importSystemsBundle(dst, bundle);

  assert.equal(r.created.system_items, 0, 'связи не созданы');
  assert.equal(r.missing.items.length, 1, 'материал в отчёте');
  assert.equal(r.missing.furniture.length, 1, 'фурнитура в отчёте');
  dst.close();
});

/** Добавить в базу набор фурнитуры и связь с ним. */
function db_furniture(db) {
  const ref = 'furn-set-1';
  db.prepare(`INSERT INTO furn_sets (ref, name, is_folder, updated_at)
    VALUES (?,?,?,?)`).run(ref, 'Набор', 0, new Date().toISOString());
  db.prepare('INSERT OR IGNORE INTO system_furniture (system_id, set_ref) VALUES (?,?)')
    .run('sys-a', ref);
  return ref;
}

test('системы: артикул, занятый другой системой, не роняет импорт', () => {
  // code уникален. Если в приёмнике он занят, импорт должен освободить поле,
  // а не упасть на индексе и потерять все остальные системы файла.
  const src = blankDb();
  createSystem(src, { id: 'sys-a', name: 'Система А', code: 'DUP-CODE' });
  const bundle = exportSystemsBundle(src);
  src.close();

  const dst = blankDb();
  createSystem(dst, { id: 'sys-other', name: 'Другая', code: 'DUP-CODE' });

  const r = importSystemsBundle(dst, bundle);
  assert.equal(r.systems.created, 1, 'система создана несмотря на конфликт артикула');
  const sys = dst.prepare('SELECT code FROM systems WHERE id = ?').get('sys-a');
  assert.equal(sys.code, null, 'артикул освобождён');
  const other = dst.prepare('SELECT code FROM systems WHERE id = ?').get('sys-other');
  assert.equal(other.code, 'DUP-CODE', 'артикул прежней системы не тронут');
  dst.close();
});

test('системы: импорт идемпотентен', () => {
  // Повторный импорт того же файла не должен размножать настройки.
  const src = blankDb();
  seedSystem(src, 'sys-a', 'Система А');
  const bundle = exportSystemsBundle(src);
  const srcCount = getConstructive(src, 'sys-a').values.frame;
  src.close();

  const dst = blankDb();
  importSystemsBundle(dst, bundle);
  const first = dst.prepare('SELECT COUNT(*) AS n FROM constructive_settings').get().n;
  importSystemsBundle(dst, bundle);
  const second = dst.prepare('SELECT COUNT(*) AS n FROM constructive_settings').get().n;

  assert.equal(second, first, 'настройки не размножились');
  assert.equal(getConstructive(dst, 'sys-a').values.frame, srcCount);
  dst.close();
});

// ─── Маршруты и интерфейс ──────────────────────────────────────────────

test('системы: единый файл обмена защищён ролью администратора', () => {
  // Системы переехали в общее меню импорта/экспорта: отдельного маршрута
  // /api/systems/import больше нет. Проверяем общий маршрут.
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  const route = src.slice(src.indexOf("path === '/api/backup/import'"));
  assert.match(route.slice(0, 600), /requireRole\('admin'\)/, 'импорт только администратору');
  assert.match(src, /'\/api\/backup\/export\.json'/, 'маршрут выгрузки есть');
  assert.match(src, /oknaprofi-backup-/, 'файл называется понятно');
});

test('системы: в интерфейсе есть единое меню импорта и экспорта', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="btn-backup"/, 'кнопка меню');
  assert.match(html, /Импорт \/ Экспорт/, 'подпись кнопки');

  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /async function openBackupDialog\(/, 'обработчик меню');
  assert.match(app, /\/api\/backup\/export\.json/, 'вызов выгрузки');
  assert.match(app, /\/api\/backup\/import/, 'вызов импорта');
});

// ─── 413 при импорте ───────────────────────────────────────────────────

test('импорт: предел тела больше выгрузки с фото', () => {
  // Выгрузка базы материалов с фото весит десятки мегабайт: фото лежат в
  // базе и кодируются в base64 (+33%). Предел сервера должен быть выше.
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  const m = /const MAX_IMPORT_BODY = (\d+) \* 1024 \* 1024;/.exec(src);
  assert.ok(m, 'предел импорта задан числом мегабайт');
  assert.ok(Number(m[1]) >= 128, `предел ${m[1]} МБ — не меньше 128`);
});

test('импорт: nginx не режет выгрузку раньше приложения', () => {
  // Классическая причина 413 при переносе на новый сервер: nginx по
  // умолчанию не принимает тело больше 1 МБ, и выгрузка упирается в него
  // раньше, чем в приложение.
  const conf = readFileSync(new URL('../deploy/nginx-oknaprofi.conf', import.meta.url), 'utf8');
  const m = /client_max_body_size\s+(\d+)m;/.exec(conf);
  assert.ok(m, 'предел nginx задан');
  assert.ok(Number(m[1]) >= 128, `nginx пропускает ${m[1]} МБ — не меньше серверного предела`);
});

test('импорт: 413 объясняется пользователю', () => {
  // От nginx приходит HTML, JSON не разбирается — без подсказки пользователь
  // видел голое «HTTP 413» и не знал, что править.
  const lib = readFileSync(new URL('../public/lib.js', import.meta.url), 'utf8');
  assert.match(lib, /res\.status === 413/, 'случай 413 обработан');
  assert.match(lib, /client_max_body_size/, 'подсказка называет настройку');
});

// ─── Спецификации элементов в системах ────────────────────────────────
//
// Правило спецификации принадлежит системе: у систем свои материалы, и один
// и тот же набор (уплотнитель по длине, крепёж по шагу) можно задать
// по-разному. Поэтому правила едут вместе с системой, а не отдельным файлом.

test('системы: выгружаются спецификации элементов, но не правила заказа', () => {
  const db = blankDb();
  seedSystem(db, 'sys-a', 'Система А');
  seedSystem(db, 'sys-b', 'Система Б');
  const orderId = createOrder(db, { number: 'OP-000001', total: 0 });
  const a = createSpecRule(db, {
    elmType: 'Рама', nom: 'n-a', materialId: 'm-a', name: 'Уплотнитель',
    rule: 'length', factor: 1.1, systemId: 'sys-a',
  });
  const b = createSpecRule(db, {
    elmType: 'Штапик', nom: 'n-b', materialId: 'm-b', name: 'Штапик увеличенный',
    rule: 'count', factor: 2, systemId: 'sys-b',
  });
  const orderRule = createSpecRule(db, {
    elmType: 'Рама', nom: 'n-a', materialId: 'm-c', name: 'Только этот заказ',
    scope: 'order', orderId, systemId: 'sys-a',
  });

  const bundle = exportSystemsBundle(db);
  assert.equal(bundle.counts.spec_rules, 2);
  const ids = bundle.data.spec_rules.map((r) => r.id);
  assert.ok(ids.includes(a.id), 'правило системы А в файле');
  assert.ok(ids.includes(b.id), 'правило системы Б в файле');
  assert.ok(!ids.includes(orderRule.id), 'правило уровня заказа с системой не едет');
  assert.equal(bundle.data.spec_rules.find((r) => r.id === a.id).system_id, 'sys-a');
  assert.equal(bundle.data.spec_rules.find((r) => r.id === b.id).system_id, 'sys-b');
  db.close();
});

test('системы: спецификации элементов переносятся в чистую базу', () => {
  const src = blankDb();
  seedSystem(src, 'sys-a', 'Система А');
  const rule = createSpecRule(src, {
    elmType: 'Рама', nom: 'n-a', materialId: 'm-a', name: 'Уплотнитель СП',
    article: 'UP-1', unit: 'mp', priceCents: 1700,
    rule: 'length', factor: 1.05, stepMm: 300, scope: 'new', systemId: 'sys-a',
  });
  const bundle = JSON.parse(JSON.stringify(exportSystemsBundle(src)));
  src.close();

  const dst = blankDb();
  const res = importSystemsBundle(dst, bundle);
  assert.equal(res.created.spec_rules, 1);
  const got = listSpecRules(dst, { systemId: 'sys-a', includeGlobal: false });
  assert.equal(got.length, 1, 'правило приехало в свою систему');
  assert.equal(got[0].id, rule.id);
  assert.equal(got[0].name, 'Уплотнитель СП');
  assert.equal(got[0].priceCents, 1700);
  assert.equal(got[0].factor, 1.05);
  assert.equal(got[0].scope, 'new');
  assert.equal(got[0].systemId, 'sys-a');
  dst.close();
});

test('системы: повторный импорт правил не плодит дубли и обновляет изменения', () => {
  const src = blankDb();
  seedSystem(src, 'sys-a', 'Система А');
  createSpecRule(src, {
    elmType: 'Рама', nom: 'n-a', materialId: 'm-a', name: 'Уплотнитель',
    rule: 'length', factor: 1, systemId: 'sys-a',
  });
  const bundle = JSON.parse(JSON.stringify(exportSystemsBundle(src)));
  src.close();

  const dst = blankDb();
  importSystemsBundle(dst, bundle);
  // В источнике правило поправили: имя и коэффициент.
  bundle.data.spec_rules[0].factor = 2.5;
  bundle.data.spec_rules[0].name = 'Уплотнитель новый';
  const res = importSystemsBundle(dst, bundle, { mode: 'merge' });
  assert.equal(res.created.spec_rules, 0, 'новых нет');
  assert.equal(res.updated.spec_rules, 1, 'существующее обновлено');
  const rules = listSpecRules(dst, { systemId: 'sys-a', includeGlobal: false });
  assert.equal(rules.length, 1, 'дубля нет');
  assert.equal(rules[0].factor, 2.5);
  assert.equal(rules[0].name, 'Уплотнитель новый');
  dst.close();
});

test('системы: «дополнить» обновляет правило с другим id, а не падает на индексе', () => {
  // В базе то же правило уже заведено локально — с другим id. Уникальный
  // индекс не даст вставить второй, поэтому импорт обязан найти его по
  // ключу «система + область + тип + марка + материал» и обновить.
  const src = blankDb();
  seedSystem(src, 'sys-a', 'Система А');
  createSpecRule(src, {
    elmType: 'Рама', nom: 'n-a', materialId: 'm-a', name: 'Из файла',
    rule: 'length', factor: 1, systemId: 'sys-a',
  });
  const bundle = JSON.parse(JSON.stringify(exportSystemsBundle(src)));
  src.close();

  const dst = blankDb();
  seedSystem(dst, 'sys-a', 'Система А');
  const local = createSpecRule(dst, {
    elmType: 'Рама', nom: 'n-a', materialId: 'm-a', name: 'Местное',
    rule: 'length', factor: 3, systemId: 'sys-a',
  });

  const res = importSystemsBundle(dst, bundle, { mode: 'merge' });
  assert.equal(res.created.spec_rules, 0);
  assert.equal(res.updated.spec_rules, 1);
  const rules = listSpecRules(dst, { systemId: 'sys-a', includeGlobal: false });
  assert.equal(rules.length, 1, 'дубль не создан');
  assert.equal(rules[0].id, local.id, 'обновлено местное правило');
  assert.equal(rules[0].name, 'Из файла');
  assert.equal(rules[0].factor, 1);
  dst.close();
});

test('системы: «заменить» убирает правила системы из файла и не трогает чужие', () => {
  const src = blankDb();
  seedSystem(src, 'sys-a', 'Система А');
  createSpecRule(src, {
    elmType: 'Рама', nom: 'n-a', materialId: 'm-a', name: 'Из файла', systemId: 'sys-a',
  });
  const bundle = JSON.parse(JSON.stringify(exportSystemsBundle(src)));
  src.close();

  const dst = blankDb();
  seedSystem(dst, 'sys-a', 'Система А');
  seedSystem(dst, 'sys-b', 'Система Б');
  createSpecRule(dst, {
    elmType: 'Рама', nom: 'n-x', materialId: 'm-x', name: 'Лишнее в А', systemId: 'sys-a',
  });
  createSpecRule(dst, {
    elmType: 'Рама', nom: 'n-y', materialId: 'm-y', name: 'Чужое в Б', systemId: 'sys-b',
  });

  const res = importSystemsBundle(dst, bundle, { mode: 'replace' });
  assert.equal(res.created.spec_rules, 1);
  const a = listSpecRules(dst, { systemId: 'sys-a', includeGlobal: false }).map((r) => r.name);
  assert.deepEqual(a, ['Из файла'], 'лишнее правило системы из файла удалено');
  assert.equal(listSpecRules(dst, { systemId: 'sys-b', includeGlobal: false }).length, 1,
    'правила другой системы не тронуты');
  dst.close();
});

test('системы: битые правила отклоняются до записи, старый файл без них читается', () => {
  const src = blankDb();
  seedSystem(src, 'sys-a', 'Система А');
  createSpecRule(src, {
    elmType: 'Рама', nom: 'n-a', materialId: 'm-a', name: 'X', systemId: 'sys-a',
  });
  const good = JSON.parse(JSON.stringify(exportSystemsBundle(src)));
  src.close();

  // Ссылка на систему, которой нет в файле.
  const badSys = JSON.parse(JSON.stringify(good));
  badSys.data.spec_rules[0].system_id = 'нет-такой';
  assert.throws(() => validateSystemsBundle(badSys), /которой нет в файле/);

  // Уровень заказа с системой не переносится.
  const badOrder = JSON.parse(JSON.stringify(good));
  badOrder.data.spec_rules[0].scope = 'order';
  assert.throws(() => validateSystemsBundle(badOrder), /с системой не переносится/);

  // Раздел должен быть массивом.
  const badType = JSON.parse(JSON.stringify(good));
  badType.data.spec_rules = {};
  assert.throws(() => validateSystemsBundle(badType), /должен быть массивом/);

  // Старый файл (без spec_rules) читается как раньше.
  const old = JSON.parse(JSON.stringify(good));
  delete old.data.spec_rules;
  delete old.counts.spec_rules;
  const parsed = validateSystemsBundle(old);
  assert.equal(parsed.counts.spec_rules, 0);
});
