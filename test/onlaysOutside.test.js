/**
 * Галка «Добавить накладки снаружи» в разделе «Накладки» конструктива.
 *
 * Включена (по умолчанию — чтобы уже сохранённые изделия не менялись):
 * накладки строятся, их настройки раскрыты, а материалы накладок (профиль
 * накладки, клипсы, уголки, уплотнители) входят в спецификацию.
 *
 * Выключена: слоя накладок нет ни на эскизе, ни в подсказках, ни в расчёте —
 * элементы «Накладка» не попадают в спецификацию, пропадает и накладка эркера.
 */

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  createSchema, toggleSash, buildGeometry, SIZE_DEFAULTS, setSizeOptions, sizeOptions,
  resetSizeOptions, SIDE_WIDTH_KEYS,
} from '../src/core/schemaBuilder.js';
import { collectSpecElements } from '../src/app/server.js';
import { buildElementSpecLines } from '../src/core/elementSpec.js';
import { openDatabase } from '../src/store/db.js';
import { defaultSystemId, saveConstructive } from '../src/store/systems.js';
import { applyConstructiveFromDb } from '../src/store/constructive.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const APP = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
const CORE = readFileSync(join(ROOT, 'src', 'core', 'schemaBuilder.js'), 'utf8');
const PUBLIC_CORE = readFileSync(join(ROOT, 'public', 'schemaBuilder.js'), 'utf8');
const SERVER = readFileSync(join(ROOT, 'src', 'app', 'server.js'), 'utf8')
  + readFileSync(join(ROOT, 'src', 'store', 'constructive.js'), 'utf8');

beforeEach(() => {
  resetSizeOptions();
});

function setOnlays(on) {
  setSizeOptions({ addOnlaysOutside: on });
}

/** Правила накладок: алюминиевый профиль рамы и створки, длина в метрах. */
function onlayRules() {
  return [
    { elmType: 'Накладка', nom: 'onlay-frame', materialId: 'alu-frame', name: 'Профиль алюминиевый рамы', unit: 'mp', rule: 'length', factor: 1 },
    { elmType: 'Накладка', nom: 'onlay-sash', materialId: 'alu-sash', name: 'Профиль алюминиевый створки', unit: 'mp', rule: 'length', factor: 1 },
  ];
}

function lookup(id) {
  if (id === 'alu-frame') return { name: 'Профиль алюминиевый рамы', article: 'AR-68', unit: 'mp', priceCents: 100000 };
  if (id === 'alu-sash') return { name: 'Профиль алюминиевый створки', article: 'AS-39', unit: 'mp', priceCents: 100000 };
  return null;
}

/** Строки спецификации накладок как их считает сервер (через спецификацию элемента). */
function onlaySpecLines(schema) {
  const geo = buildGeometry(schema);
  const elements = collectSpecElements(geo, { hardware: [] }, schema);
  return buildElementSpecLines(schema, elements, onlayRules(), lookup, null, []);
}

// ─── Опция ───────────────────────────────────────────────────────────

test('опция: объявлена, по умолчанию включена — старые изделия не меняются', () => {
  assert.equal(SIZE_DEFAULTS.addOnlaysOutside, true);
  assert.equal(sizeOptions().addOnlaysOutside, true);
  assert.equal(setSizeOptions({ addOnlaysOutside: false }).addOnlaysOutside, false);
  assert.equal(setSizeOptions({ addOnlaysOutside: 0 }).addOnlaysOutside, false, 'из базы 0');
  assert.equal(setSizeOptions({ addOnlaysOutside: 1 }).addOnlaysOutside, true, 'из базы 1');
  setSizeOptions({ addOnlaysOutside: false });
  resetSizeOptions();
  assert.equal(sizeOptions().addOnlaysOutside, true, 'сброс возвращает включённые накладки');
});

test('опция: в builderProps схемы флага нет — это правило конструктива', () => {
  const s = createSchema(1400, 1400);
  assert.ok(!('addOnlaysOutside' in (s.builderProps || {})), 'в схеме изделия не хранится');
});

// ─── Геометрия ───────────────────────────────────────────────────────

test('геометрия: выключено — накладок нет; включено — есть', () => {
  const s = createSchema(1400, 1400);
  toggleSash(s, 1);
  s.defaultMaterials = { onlayFrame: 'onlay-frame', onlaySash: 'onlay-sash' };
  setOnlays(true);
  let g = buildGeometry(s);
  assert.ok(g.onlays.length > 0, 'по умолчанию накладки строятся');
  assert.ok(g.onlays.some((o) => o.kind === 'frame'), 'накладки рамы');
  assert.ok(g.onlays.some((o) => o.kind === 'sash'), 'накладки створки');

  setOnlays(false);
  g = buildGeometry(s);
  assert.equal(g.onlays.length, 0, 'слой накладок убран целиком');
  // Остальные слои на месте: дерево и стёкла от галки не зависят.
  assert.ok(g.profiles.length >= 4);
  assert.ok(g.profiles.some((p) => p.elm_type === 'Створка'), 'профили створки остаются');
  assert.ok(g.glasses.length > 0, 'стёкла остаются');
  // Своя ширина стороны рамы и створки продолжает работать без накладок.
  setOnlays(true);
  g = buildGeometry(s);
  assert.ok(g.onlays.some((o) => o.kind === 'sash'), 'накладки створки вернулись');
});

test('геометрия: накладка эркера тоже пропадает вместе с накладками', () => {
  const s = createSchema(1400, 1400);
  s.defaultMaterials = { onlayFrame: 'onlay-frame', onlayErker: 'onlay-frame' };
  s.attachments = [{ id: 1, kind: 'erker', side: 'Прав', nom: null, height: 100 }];
  setOnlays(true);
  let g = buildGeometry(s);
  assert.ok(g.onlays.some((o) => o.kind === 'erker-onlay'), 'накладка эркера есть');
  setOnlays(false);
  g = buildGeometry(s);
  assert.equal(g.onlays.length, 0, 'накладки эркера тоже нет');
  assert.ok(g.attachments.length > 0, 'сам эркер остаётся');
});

test('спецификация: при включённых накладках их материалы считаются', () => {
  const s = createSchema(1400, 1400);
  toggleSash(s, 1);
  s.defaultMaterials = { onlayFrame: 'onlay-frame', onlaySash: 'onlay-sash' };
  setOnlays(true);
  const lines = onlaySpecLines(s);
  const frame = lines.find((l) => l.article === 'AR-68');
  const sash = lines.find((l) => l.article === 'AS-39');
  assert.ok(frame, 'профиль алюминиевый рамы в спецификации');
  assert.ok(sash, 'профиль алюминиевый створки в спецификации');
  // Четыре стороны накладки рамы по 1360 мм (отступ 20 с каждой стороны).
  assert.ok(Math.abs(frame.qty - 5.44) < 1e-9, `расход накладки рамы 5,44 м, а не ${frame.qty}`);
  assert.ok(frame.qty > 0 && Number.isFinite(frame.sum ?? frame.qty));
});

test('спецификация: при выключенных накладках их материалов нет', () => {
  const s = createSchema(1400, 1400);
  s.defaultMaterials = { onlayFrame: 'onlay-frame', onlaySash: 'onlay-sash' };
  setOnlays(false);
  const geo = buildGeometry(s);
  const elements = collectSpecElements(geo, { hardware: [] }, s);
  assert.equal(elements.filter((e) => e.elm_type === 'Накладка').length, 0,
    'элементов «Накладка» в спецификации нет');
  const lines = onlaySpecLines(s);
  assert.equal(lines.filter((l) => ['AR-68', 'AS-39'].includes(l.article)).length, 0,
    'строк профиля накладок нет');
  // Строки дерева при этом на месте.
  assert.ok(elements.some((e) => e.elm_type === 'Рама'), 'профили рамы остаются');
});

test('настройки: своя ширина стороны не зависит от накладок', () => {
  assert.equal(SIDE_WIDTH_KEYS.frame.left, 'frameLeft', 'ширины сторон — отдельная настройка');
  assert.equal(SIDE_WIDTH_KEYS.sash.bottom, 'sashBottom');
  setOnlays(false);
  assert.equal(sizeOptions().addOnlaysOutside, false);
  assert.equal(sizeOptions().onlaysOutside, undefined, 'лишнего ключа нет');
});

// ─── Сохранение и сервер ─────────────────────────────────────────────

test('база: галка сохраняется в настройках конструктива и читается обратно', () => {
  const db = openDatabase(':memory:');
  try {
    const sid = defaultSystemId(db);
    // По умолчанию накладки включены: строки нет — движок берёт дефолт.
    resetSizeOptions();
    applyConstructiveFromDb(db, undefined, sid);
    assert.equal(sizeOptions().addOnlaysOutside, true, 'без строки — включено');
    saveConstructive(db, sid, { values: { addOnlaysOutside: 0 } });
    applyConstructiveFromDb(db, undefined, sid);
    assert.equal(sizeOptions().addOnlaysOutside, false, 'сохранённый 0 читается');
    saveConstructive(db, sid, { values: { addOnlaysOutside: 1 } });
    applyConstructiveFromDb(db, undefined, sid);
    assert.equal(sizeOptions().addOnlaysOutside, true, 'сохранённая 1 читается');
  } finally {
    db.close();
    resetSizeOptions();
  }
});

test('сервер: правило из базы и из запроса конструктора доходит до расчёта', () => {
  assert.match(SERVER, /for \(const k of Object\.keys\(engine\.SIZE_DEFAULTS \|\| \{\}\)\)[\s\S]{0,200}engine\.setSizeOptions\(size\)/,
    'applyConstructiveFromDb передаёт все правила расчёта');
  assert.match(SERVER, /product\?\.sizeOptions[\s\S]{0,120}setSizeOptions\(product\.sizeOptions\)/,
    'предпросмотр учитывает переключение до сохранения');
  assert.match(CORE, /sizeOptions\(\)\.addOnlaysOutside !== false/, 'buildGeometry читает флаг');
  assert.match(CORE, /buildOnlays\(schema, \{ enabled: onlaysOutside, sashBoxes \}\)/, 'выключает накладки');
  assert.match(CORE, /if \(onlaysOutside\) for \(const o of attach\.onlays\)/, 'и накладки эркера');
  assert.equal(PUBLIC_CORE, CORE, 'клиентская копия движка совпадает с серверной');
});

// ─── Интерфейс ───────────────────────────────────────────────────────

test('интерфейс: галка «Добавить накладки снаружи» в разделе «Накладки»', () => {
  const body = APP.slice(APP.indexOf('function renderConstructiveGrid('), APP.indexOf('function markConstructiveDirty'));
  assert.match(body, /id: 'chk-add-onlays'/, 'свой id');
  assert.match(body, /const addOnlaysCheck = \(\) =>/, 'строка галки');
  assert.match(body, /'Добавить накладки снаружи'/, 'подпись');
  assert.match(body, /if \(g\.key === 'onlay'\)/, 'стоит в разделе накладок');
  assert.match(body, /sizeOptions\(\)\.addOnlaysOutside !== false/, 'читает состояние');
  assert.match(body, /setSizeOptions\(\{ addOnlaysOutside: chk\.checked \}\)/, 'пишет состояние');
});

test('интерфейс: выключенная галка сворачивает настройки накладок', () => {
  const body = APP.slice(APP.indexOf('function renderConstructiveGrid('), APP.indexOf('function markConstructiveDirty'));
  assert.match(body, /if \(!onlaysOn\) \{ grid\.append\(group\); continue; \}/,
    'числовые поля накладок не рисуются');
  // Наклонки углов и контур накладок — только при включённых накладках.
  assert.match(body, /if \(onlaysShown\) \{[\s\S]{0,700}cornerJointFrameOnlay/, 'углы накладок скрываются');
  assert.match(body, /if \(onlaysShown\) cornerGroup\.append\(outlineRow\)/, 'контур накладок скрывается');
  // Объём и цвет накладок.
  const visual = APP.slice(APP.indexOf('function renderVisualSettings('), APP.indexOf('function constructiveLabelGroups'));
  assert.match(visual, /if \(group\.key === 'visualOnlay' && !onlaysShown\) continue;/, 'объём накладок скрыт');
  const color = APP.slice(APP.indexOf('function renderColorSettings('), APP.indexOf('function markConstructiveDirty'));
  assert.match(color, /if \(onlaysShown\) \{[\s\S]{0,500}group_colorRal/, 'цвет накладок скрыт');
});

test('интерфейс: переключение галки пересчитывает изделие и напоминает сохранить', () => {
  const body = APP.slice(APP.indexOf('function renderConstructiveGrid('), APP.indexOf('function markConstructiveDirty'));
  const handler = body.slice(body.indexOf('const addOnlaysCheck = () =>'));
  assert.match(handler.slice(0, 1800), /renderConstructiveGrid\(\)/, 'перестраивает панель');
  assert.match(handler.slice(0, 1800), /renderVisualSettings\(\)/, 'объём накладок');
  assert.match(handler.slice(0, 1800), /renderColorSettings\(\)/, 'цвет накладок');
  assert.match(handler.slice(0, 1800), /recalcCells\(\)/, 'пересчитывает спецификацию');
  assert.match(handler.slice(0, 1800), /markConstructiveDirty\(\)/, 'помечает несохранённым');
  assert.match(handler.slice(0, 1800), /сохранить конструктив/, 'напоминание о сохранении');
});

test('интерфейс: сброс конструктива возвращает галку, ширины сторон и углы', () => {
  const handler = APP.slice(APP.indexOf("'#btn-constructive-reset'"));
  assert.match(handler.slice(0, 500), /resetConstructive\(\)/, 'ширины профилей и сторон');
  assert.match(handler.slice(0, 500), /resetSizeOptions\(\)/, 'накладки снаружи');
  assert.match(handler.slice(0, 500), /resetCornerOptions\(\)/, 'соединение углов');
  assert.match(handler.slice(0, 1400), /renderConstructiveGrid\(\)/, 'панель перестроена');
  assert.match(handler.slice(0, 1400), /renderVisualSettings\(\)/, 'объём слоёв');
  assert.match(handler.slice(0, 1400), /renderColorSettings\(\)/, 'цвета');
});

test('интерфейс: галка сохраняется и загружается вместе с конструктивом', () => {
  assert.match(APP, /\.\.\.sizeOptions\(\)/, 'уходит в values при сохранении');
  // Разбор набора по состояниям движка — общий для загрузки системы и
  // эскизов позиций заказа; проверяем сам разбор и вызов из загрузки.
  const apply = APP.slice(APP.indexOf('function applyConstructiveValues('));
  assert.match(apply.slice(0, 1200), /k in SIZE_DEFAULTS/, 'читается из набора');
  assert.match(apply.slice(0, 1200), /setSizeOptions\(size\)/, 'применяется');
  const load = APP.slice(APP.indexOf('async function loadConstructive('));
  assert.match(load.slice(0, 900), /applyConstructiveValues\(data\.values/, 'вызывается при загрузке');
  // Название галки можно переименовать вместе с остальными настройками.
  assert.match(APP, /check_addOnlaysOutside/, 'подпись в окне названий');
  // Предпросмотр: продукт уносит правило на сервер.
  assert.match(APP, /sizeOptions: sizeOptions\(\)/, 'product.sizeOptions');
});
