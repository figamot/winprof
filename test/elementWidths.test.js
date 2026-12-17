/**
 * Свои ширины сторон рамы и створки.
 *
 * В «Конструктиве» у каждой стороны рамы и створки может быть своя ширина
 * профиля (мм): Рама Лев/Верх/Прав/Низ, Створка Лев/Верх/Прав/Низ. Пустое
 * поле («как общая», null в настройках) — сторона берёт ширину общего профиля
 * рамы или створки; явный 0 — этой стороны нет (полоса не рисуется, материал
 * не входит в спецификацию).
 *
 * Своя ширина меняет полосу кольца на эскизе и в хотзонах, отступ полости с
 * этой стороны и — при обрезке по углу — длину встречных деталей.
 */

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  createSchema, toggleSash, buildGeometry, setConstructive, resetConstructive,
  CONSTRUCTIVE_DEFAULTS, PROFILE_WIDTHS,
  sideWidths, sideCutLengths, ringPolysForJoint, openingOf, handleSpot,
  setCornerOptions, resetCornerOptions, CORNER_DEFAULTS,
  setSizeOptions, resetSizeOptions,
} from '../src/core/schemaBuilder.js';
import { adaptGeometry } from '../src/app/server.js';
import { buildSpecification } from '../src/core/specification.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const APP = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
const CORE = readFileSync(join(ROOT, 'src', 'core', 'schemaBuilder.js'), 'utf8');
const PUBLIC_CORE = readFileSync(join(ROOT, 'public', 'schemaBuilder.js'), 'utf8');
const RENDER = readFileSync(join(ROOT, 'public', 'schemaRender.js'), 'utf8');

beforeEach(() => {
  resetConstructive();
  resetCornerOptions();
  resetSizeOptions();
});

/** Каталог-минимум: цена за метр одинаковая, количество читается из qty. */
function catalog() {
  return {
    profiles: {
      frame: { id: 'frame', name: 'Рама', article: 'FR', pricePerMeter: 100000 },
      sash: { id: 'sash', name: 'Створка', article: 'SA', pricePerMeter: 100000 },
      mullion: { id: 'mullion', name: 'Импост', article: 'MU', pricePerMeter: 100000 },
      bead: { id: 'bead', name: 'Штапик', article: 'BE', pricePerMeter: 100000 },
    },
    hardware: {},
    glazing: {},
  };
}

function line(spec, article) {
  return spec.lines.find((l) => l.article === article);
}

const CUSTOM = {
  frameLeft: 90, frameRight: 100, frameTop: 80, frameBottom: 70,
  sashLeft: 95, sashRight: 105, sashTop: 85, sashBottom: 75,
};

function withCustom(extra = {}) {
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS, ...CUSTOM, ...extra });
}

// ─── Настройки ───────────────────────────────────────────────────────

test('настройки: своя ширина стороны объявлена и по умолчанию «как общая»', () => {
  for (const key of ['frameLeft', 'frameTop', 'frameRight', 'frameBottom',
    'sashLeft', 'sashTop', 'sashRight', 'sashBottom']) {
    assert.ok(key in CONSTRUCTIVE_DEFAULTS, `${key} объявлен`);
    // Пусто (null) — «как общая». Явный 0 — «стороны нет», поэтому значением
    // по умолчанию он быть не может.
    assert.equal(CONSTRUCTIVE_DEFAULTS[key], null, `${key}: null — как общая`);
  }
  assert.deepEqual(sideWidths('frame'), { left: 78, top: 78, right: 78, bottom: 78 });
  assert.deepEqual(sideWidths('sash'), { left: 81, top: 81, right: 81, bottom: 81 });
});

test('настройки: своя ширина стороны подменяет только эту сторону', () => {
  setConstructive({ frameRight: 100, sashTop: 90 });
  assert.deepEqual(sideWidths('frame'), { left: 78, top: 78, right: 100, bottom: 78 });
  assert.deepEqual(sideWidths('sash'), { left: 81, top: 90, right: 81, bottom: 81 });
  // Своя ширина не меняет общую: другие стороны и другие окна остаются прежними.
  assert.equal(PROFILE_WIDTHS.frame, 78);
  assert.equal(PROFILE_WIDTHS.sash, 81);
  // Пусто (null) — «как общая»; ноль — стороны нет; отрицательная ширина
  // не имеет смысла и не превращает сторону в «общую».
  setConstructive({ frameRight: null, sashTop: null });
  assert.deepEqual(sideWidths('frame'), { left: 78, top: 78, right: 78, bottom: 78 });
  assert.deepEqual(sideWidths('sash'), { left: 81, top: 81, right: 81, bottom: 81 });
  setConstructive({ frameRight: 0, sashTop: 90 });
  assert.deepEqual(sideWidths('frame'), { left: 78, top: 78, right: 0, bottom: 78 });
  assert.deepEqual(sideWidths('sash'), { left: 81, top: 90, right: 81, bottom: 81 });
  setConstructive({ frameRight: 100, sashTop: null });
});

// ─── Геометрия ───────────────────────────────────────────────────────

test('геометрия: своя ширина рамы сдвигает внутреннюю кромку и стекло', () => {
  const s = createSchema(1400, 1400);
  const base = buildGeometry(s);
  const baseGlass = base.glasses[0];
  assert.deepEqual(openingOf(s), { x1: 78, y1: 78, x2: 1322, y2: 1322 });

  withCustom();
  const g = buildGeometry(s);
  assert.deepEqual(openingOf(s), { x1: 90, y1: 70, x2: 1300, y2: 1320 },
    'полость рамы сдвинута на свои ширины сторон');
  const frame = Object.fromEntries(g.profiles
    .filter((p) => p.elm_type === 'Рама')
    .map((p) => [p.pos, p.width]));
  assert.deepEqual(frame, { Лев: 90, Верх: 80, Прав: 100, Низ: 70 });

  const glass = g.glasses[0];
  assert.equal(glass.x1, 130, 'стекло отступило от левой рамы на 90 + 40');
  assert.equal(glass.y1, 110, 'снизу 70 + 40');
  assert.equal(glass.x2, 1260, 'справа 1300 − 40');
  assert.equal(glass.y2, 1280, 'сверху 1320 − 40');
  assert.ok(glass.w < baseGlass.w, 'полость стала уже');
});

test('геометрия: своя ширина створки видна на её профилях и стекле', () => {
  const s = createSchema(1400, 1400);
  toggleSash(s, 1);
  withCustom();
  const g = buildGeometry(s);

  const sash = Object.fromEntries(g.profiles
    .filter((p) => p.elm_type === 'Створка')
    .map((p) => [p.pos, p.width]));
  assert.deepEqual(sash, { Лев: 95, Верх: 85, Прав: 105, Низ: 75 });

  const leaf = g.contours.find((c) => c.kind === 5);
  assert.equal(leaf.x1, 90 + 28, 'створка отступает от левой кромки проёма на зазор');
  assert.equal(leaf.x2, 1300 - 28, 'и от правой');
  const glass = g.glasses.find((x) => x.kind === 5);
  assert.equal(glass.x1, leaf.x1 + 109, 'стекло створки — от её листа');
  assert.equal(glass.x2, leaf.x2 - 109);
});

test('геометрия: кольцо рисуется с шириной каждой стороны', () => {
  // Прямой угол: горизонтальные длинные, вертикальные упираются в верх и низ.
  const h = ringPolysForJoint(0, 0, 1000, 1000, { left: 60, right: 80, top: 90, bottom: 70 }, 0);
  assert.deepEqual(h.Низ, [[0, 0], [1000, 0], [1000, 70], [0, 70]], 'низ — полная полоса');
  assert.deepEqual(h.Верх, [[0, 1000], [1000, 1000], [1000, 910], [0, 910]], 'верх — 90 мм');
  assert.deepEqual(h.Лев, [[0, 70], [0, 910], [60, 910], [60, 70]], 'левая — 60, между 70 и 910');
  assert.deepEqual(h.Прав, [[1000, 70], [1000, 910], [920, 910], [920, 70]], 'правая — 80');
  // Вертикальные длинные: горизонтальные упираются в левую и правую.
  const v = ringPolysForJoint(0, 0, 1000, 1000, { left: 60, right: 80, top: 90, bottom: 70 }, 1);
  assert.deepEqual(v.Низ, [[60, 0], [920, 0], [920, 70], [60, 70]]);
  assert.deepEqual(v.Лев, [[0, 0], [0, 1000], [60, 1000], [60, 0]], 'левая — во всю высоту');
  // На ус: трапеции между внешним и внутренним прямоугольником.
  const m = ringPolysForJoint(0, 0, 1000, 1000, { left: 60, right: 80, top: 90, bottom: 70 }, 2);
  assert.deepEqual(m.Низ, [[0, 0], [1000, 0], [920, 70], [60, 70]]);
  assert.deepEqual(m.Верх, [[1000, 1000], [0, 1000], [60, 910], [920, 910]]);
  assert.deepEqual(m.Лев, [[0, 1000], [0, 0], [60, 70], [60, 910]]);
});

test('длина: при обрезке по углу короткая деталь короче на ширины встречных', () => {
  withCustom();
  // Горизонтальные длинные: вертикальные короче на верх + низ (80 + 70).
  const h = sideCutLengths(1400, 1400, sideWidths('frame'), 0, true);
  assert.deepEqual(h, { horizontal: 1400, vertical: 1250 });
  // Вертикальные длинные: горизонтальные короче на левую + правую (90 + 100).
  const v = sideCutLengths(1400, 1400, sideWidths('frame'), 1, true);
  assert.deepEqual(v, { horizontal: 1210, vertical: 1400 });
  // 45° и выключенная галка — полный габарит стороны.
  assert.deepEqual(sideCutLengths(1400, 1400, sideWidths('frame'), 2, true),
    { horizontal: 1400, vertical: 1400 });
  assert.deepEqual(sideCutLengths(1400, 1400, sideWidths('frame'), 0, false),
    { horizontal: 1400, vertical: 1400 });
  // Общая ширина: формулы совпадают с прежними «две ширины профиля».
  const u = { left: 78, top: 78, right: 78, bottom: 78 };
  assert.equal(sideCutLengths(1400, 1400, u, 0, true).vertical, 1400 - 2 * 78);
  assert.equal(sideCutLengths(1400, 1400, u, 1, true).horizontal, 1400 - 2 * 78);
});

test('длина: своя ширина стороны меняет длину деталей рамы в геометрии', () => {
  const s = createSchema(1400, 1400);
  withCustom();
  setCornerOptions({ cornerJointFrame: 0, cornerCutFrame: true });
  let g = buildGeometry(s);
  const frame = () => Object.fromEntries(g.profiles.filter((p) => p.elm_type === 'Рама')
    .map((p) => [p.pos, Math.round(p.len * 1000)]));
  assert.deepEqual(frame(), { Лев: 1250, Верх: 1400, Прав: 1250, Низ: 1400 },
    'вертикальные короче на верх 80 + низ 70');

  setCornerOptions({ cornerJointFrame: 1 });
  g = buildGeometry(s);
  assert.deepEqual(frame(), { Лев: 1400, Верх: 1210, Прав: 1400, Низ: 1210 },
    'горизонтальные короче на левую 90 + правую 100');
});

test('длина: свой размер створки меняет расход её профиля', () => {
  const s = createSchema(1400, 1400);
  toggleSash(s, 1);
  withCustom();
  setCornerOptions({ cornerJointSash: 0, cornerCutSash: true });
  const g = buildGeometry(s);
  const a = adaptGeometry(g, s);
  const panel = a.panels.find((p) => p.isSash);
  // Створка: лист 118…1272 × 98…1292; верх 85, низ 75.
  assert.equal(panel.sashProfileMm, (1154 * 2) + (1034 * 2), 'две длинные и две короткие');
  const spec = buildSpecification(a, catalog(), { materialByPart: {} });
  assert.ok(Math.abs(line(spec, 'SA').qty - 4.376) < 1e-9, 'расход профиля створки — 4,376 м');
});

test('спецификация: своя ширина рамы доходит до расхода профиля', () => {
  const s = createSchema(1400, 1400);
  withCustom();
  setCornerOptions({ cornerJointFrame: 0, cornerCutFrame: true });
  const a = adaptGeometry(buildGeometry(s), s);
  assert.equal(a.frame.perimeter, 5300, '1400×2 + 1250×2');
  const spec = buildSpecification(a, catalog(), { materialByPart: {} });
  assert.ok(Math.abs(line(spec, 'FR').qty - 5.3) < 1e-9, 'расход рамы — 5,3 м');

  // Без обрезки по углу длины полные — своя ширина на расход не влияет.
  setCornerOptions({ cornerCutFrame: false });
  const plain = adaptGeometry(buildGeometry(s), s);
  assert.equal(plain.frame.perimeter, 5600);
});

test('ручка: своя ширина стороны створки сдвигает точку установки и вершину', () => {
  withCustom();
  const leaf = { x1: 0, y1: 0, x2: 600, y2: 1200 };
  // «Правое» открывание — ручка слева: своя ширина левой стороны 95.
  const left = handleSpot(leaf, 'Правое', 0);
  assert.equal(left.side, 'left');
  assert.equal(left.x, 95 / 2, 'центр левой полосы');
  assert.equal(left.apexX, 95, 'внутренняя кромка левой полосы');
  // «Левое» — ручка справа: своя ширина правой стороны 105.
  const right = handleSpot(leaf, 'Левое', 0);
  assert.equal(right.side, 'right');
  assert.equal(right.x, 600 - 105 / 2);
  assert.equal(right.apexX, 600 - 105);
});

// ─── Интерфейс и движок ──────────────────────────────────────────────

test('интерфейс: поля своих ширин есть в разделе «Рама и створка»', () => {
  for (const label of ['Рама Лев, ширина', 'Рама Верх, ширина', 'Рама Прав, ширина', 'Рама Низ, ширина',
    'Створка Лев, ширина', 'Створка Верх, ширина', 'Створка Прав, ширина', 'Створка Низ, ширина']) {
    assert.ok(APP.includes(label), `подпись «${label}»`);
  }
  const group = APP.slice(APP.indexOf("{ key: 'frameSash'"), APP.indexOf("{ key: 'impost'"));
  for (const key of ['frameLeft', 'frameTop', 'frameRight', 'frameBottom',
    'sashLeft', 'sashTop', 'sashRight', 'sashBottom']) {
    assert.ok(group.includes(`'${key}'`), `поле ${key} в группе «Рама и створка»`);
  }
  // Подписи переименовываются вместе с остальными настройками конструктива.
  assert.match(APP, /frameRight: 'Рама Прав, ширина'/);
});

test('интерфейс: пустое поле — «как общая», в placeholder видна общая ширина', () => {
  const body = APP.slice(APP.indexOf('const addField = (key) => {'), APP.indexOf('const addOnlaysCheck'));
  assert.match(body, /SIDE_WIDTH_FIELDS\[key\]/, 'своя сторона определяется по карте');
  assert.match(body, /const shown = sideBase \? \(raw == null \? '' : String\(raw\)\)/, 'пусто показывается пустым');
  assert.match(body, /placeholder: String\(Math\.round\(Number\(PROFILE_WIDTHS\[sideBase\]\) \|\| 0\)\)/,
    'в подсказке — общая ширина стороны');
  assert.match(body, /const empty = inp\.value\.trim\(\) === '';/, 'пустое поле распознаётся');
  assert.match(body, /const v = empty \? null : Number\(inp\.value\);/, 'пустое значение — «как общая»');
  assert.match(body, /setConstructive\(\{ \[key\]: v \}\)/, 'пишется в настройки конструктива');
  assert.match(body, /other\.placeholder = String\(base\)/, 'общая ширина обновляет подсказки сторон');
  assert.ok(APP.includes('frameLeft: \'frame\''), 'стороны рамы наследуют frame');
  assert.ok(APP.includes('sashBottom: \'sash\''), 'стороны створки наследуют sash');
});

test('интерфейс: хотзоны и отрисовка берут ширины сторон', () => {
  const appFn = APP.slice(APP.indexOf('const hitSideW = (kind) =>'), APP.indexOf('const sashRects = ringRects(') + 400);
  assert.match(appFn, /hitSideW\('frame'\)/, 'хотзоны рамы — по своим ширинам');
  assert.match(appFn, /hitSideW\('sash'\)/, 'хотзоны створок — по своим ширинам');
  assert.match(appFn, /t\.view === 'outside' \? \{ \.\.\.w, left: w\.right, right: w\.left \}/,
    'на виде снаружи стороны зеркалятся');
  assert.match(RENDER, /const FR = sideW\('frame'\)/, 'рисунок рамы');
  assert.match(RENDER, /const SW = sideW\('sash'\)/, 'рисунок створки');
  assert.match(RENDER, /const swH = sideW\('sash'\)/, 'треугольник открывания');
  assert.match(RENDER, /const swT = sideW\('sash'\)/, 'откидывание');
  assert.match(RENDER, /flipX \? \{ left: w\.right, right: w\.left, top: w\.top, bottom: w\.bottom \} : w/,
    'вид снаружи зеркалит ширины сторон');
  // На виде снаружи сторона экрана — зеркало физической: профиль ищем по ней.
  assert.match(APP, /const viewPos = \(pos\) => \(t\.view === 'outside'/, 'хотзоны: сторона вида → физическая');
  assert.match(RENDER, /const profPos = \(pos\) => \(flipX/, 'рисунок: сторона вида → физическая');
});

test('движок: sideWidths и sideCutLengths экспортированы, копии совпадают', () => {
  assert.match(CORE, /export function sideWidths\(kind\)/);
  assert.match(CORE, /export function sideCutLengths\(/);
  assert.match(CORE, /const widths = sideWidths\(isSashRing \? 'sash' : 'frame'\);/,
    'profileRing считает по своим ширинам');
  assert.match(CORE, /const cut = sideCutLengths\(w, h, widths, joint, cutByCorner\);/);
  assert.match(CORE, /export function openingOf\(schema\)[\s\S]{0,400}sideWidths\('frame'\)/,
    'проём рамы — по своим ширинам сторон');
  assert.equal(PUBLIC_CORE, CORE, 'клиентская копия движка совпадает с серверной');
});
