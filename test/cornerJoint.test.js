/**
 * Соединение углов деревянных профилей рамы и створки.
 *
 * Прямой угол: одна деталь кольца проходит насквозь, вторая упирается в неё
 * торцом. Длинная идёт на полный размер стороны, короткая укорачивается на
 * две ширины встречного профиля. 45°: обе детали на полный размер.
 *
 * Отсюда разница в расходе профиля: кольцо 1400×1400 требует 5288 мм при
 * прямом угле и 5600 мм при 45°. Поэтому это настройка конструктива, а не
 * константа: разные производства пилят по-разному.
 *
 * Рама и створка настраиваются отдельно — у них разные профили (66 и 81 мм).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  buildGeometry, createSchema, buildOnlays, splitContour, toggleSash,
  cornerOptions, setCornerOptions, resetCornerOptions,
  cornerJointCode, cornerPieceLength, cornerCutLengths,
  CORNER_DEFAULTS, CORNER_STATE, CORNER_JOINTS, CORNER_CODES, CORNER_ONLAY_KEYS,
  ringPolysForJoint,
  ONLAY_OUTLINE_DEFAULTS, setOnlayOutlineOptions, onlayOutlineOptions, resetOnlayOutlineOptions,
  CORNER_H_LONG, CORNER_V_LONG, CORNER_MITER,
  PROFILE_WIDTHS, KIND_SASH,
} from '../src/core/schemaBuilder.js';
import { adaptGeometry } from '../src/app/server.js';
import { buildSpecification } from '../src/core/specification.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP = readFileSync(join(__dirname, '..', 'public', 'app.js'), 'utf8');
const CSS = readFileSync(join(__dirname, '..', 'public', 'style.css'), 'utf8');
// applyConstructiveFromDb вынесена в src/store/constructive.js (её же
// использует печать КП). Читаем оба файла: проверки исходника не должны
// зависеть от того, в каком модуле лежит функция.
const SERVER = readFileSync(join(__dirname, '..', 'src', 'app', 'server.js'), 'utf8')
  + readFileSync(join(__dirname, '..', 'src', 'store', 'constructive.js'), 'utf8');
const RENDER = readFileSync(join(__dirname, '..', 'public', 'schemaRender.js'), 'utf8');
const MIGRATION = readFileSync(
  join(__dirname, '..', 'src', 'store', 'migrations', '027_corner_joint.sql'), 'utf8');
const MIGRATION_ONLAY = readFileSync(
  join(__dirname, '..', 'src', 'store', 'migrations', '029_onlay_corner_joint.sql'), 'utf8');

// ─── Помощники ───────────────────────────────────────────────────────

/** Схема с рамой и одной створкой на всю полость. */
function makeSchema(w = 1400, h = 1400) {
  const s = createSchema(w, h);
  const root = s.constructions.find((c) => c.parent === 0);
  s.constructions.push({
    cnstr: 5, parent: root.cnstr, kind: KIND_SASH, x: 0, y: 0, w, h,
  });
  return s;
}

/**
 * Выполнить с заданным соединением и вернуть результат.
 *
 * По умолчанию включает обрезку по углу для рамы и створки: тесты ниже
 * проверяют именно геометрию среза. Режим «без обрезки» — отдельные тесты.
 */
function withJoint(frame, sash, fn) {
  const prev = cornerOptions();
  setCornerOptions({
    cornerJointFrame: frame, cornerJointSash: sash,
    cornerCutFrame: true, cornerCutSash: true,
  });
  try { return fn(); } finally { setCornerOptions(prev); }
}

/** Выполнить с выключенной обрезкой по углу. */
function withoutCut(frame, sash, fn) {
  const prev = cornerOptions();
  setCornerOptions({
    cornerJointFrame: frame, cornerJointSash: sash,
    cornerCutFrame: false, cornerCutSash: false,
  });
  try { return fn(); } finally { setCornerOptions(prev); }
}

const mm = (p) => Math.round(p.len * 1000);
const byType = (geo, type) => geo.profiles.filter((p) => p.elm_type === type);
const totalMm = (list) => list.reduce((s, p) => s + mm(p), 0);
const ofOrient = (list, o) => list.filter((p) => p.orientation === o).map(mm);

// ─── Опция ───

test('опция: это глобальное состояние, а не поле схемы', () => {
  const s = createSchema(1400, 1400);
  assert.ok(!('cornerJointFrame' in s), 'в схеме изделия настройки нет');
  assert.ok('cornerJointFrame' in CORNER_DEFAULTS, 'объявлена в CORNER_DEFAULTS');
});

test('опция: по умолчанию прямой угол с длинными горизонтальными', () => {
  resetCornerOptions();
  assert.equal(CORNER_DEFAULTS.cornerJointFrame, CORNER_H_LONG);
  assert.equal(CORNER_DEFAULTS.cornerJointSash, CORNER_H_LONG);
  assert.equal(cornerOptions().cornerJointFrame, CORNER_H_LONG);
});

test('опция: setCornerOptions принимает коды, строки и подписи', () => {
  const prev = cornerOptions();
  try {
    assert.equal(setCornerOptions({ cornerJointFrame: 1 }).cornerJointFrame, 1);
    assert.equal(setCornerOptions({ cornerJointFrame: '2' }).cornerJointFrame, 2);
    assert.equal(setCornerOptions({ cornerJointFrame: 'v-long' }).cornerJointFrame, 1);
    assert.equal(setCornerOptions({ cornerJointFrame: 'miter' }).cornerJointFrame, 2);
    assert.equal(setCornerOptions({ cornerJointFrame: 'Прямой угол левый' }).cornerJointFrame, 1);
  } finally { setCornerOptions(prev); }
});

test('опция: нераспознанное значение не ломает настройку', () => {
  const prev = cornerOptions();
  try {
    setCornerOptions({ cornerJointFrame: 1 });
    setCornerOptions({ cornerJointFrame: 'мусор' });
    assert.equal(cornerOptions().cornerJointFrame, 1, 'прежнее значение сохранено');
    setCornerOptions({ cornerJointFrame: 7 });
    assert.equal(cornerOptions().cornerJointFrame, 1);
    setCornerOptions({ нетТакого: 2 });
    assert.equal(cornerOptions().cornerJointFrame, 1);
  } finally { setCornerOptions(prev); }
});

test('опция: рама и створка независимы', () => {
  const prev = cornerOptions();
  try {
    setCornerOptions({ cornerJointFrame: CORNER_MITER, cornerJointSash: CORNER_H_LONG });
    assert.equal(cornerOptions().cornerJointFrame, CORNER_MITER);
    assert.equal(cornerOptions().cornerJointSash, CORNER_H_LONG);
  } finally { setCornerOptions(prev); }
});

test('опция: resetCornerOptions возвращает значения по умолчанию', () => {
  setCornerOptions({ cornerJointFrame: 2, cornerJointSash: 1 });
  resetCornerOptions();
  assert.equal(cornerOptions().cornerJointFrame, CORNER_H_LONG);
  assert.equal(cornerOptions().cornerJointSash, CORNER_H_LONG);
});

test('опция: три варианта, коды по порядку', () => {
  assert.deepEqual(CORNER_CODES, [0, 1, 2]);
  assert.equal(Object.keys(CORNER_JOINTS).length, 3);
  assert.equal(CORNER_JOINTS[0].label, 'Прямой угол правый');
  assert.equal(CORNER_JOINTS[1].label, 'Прямой угол левый');
  assert.equal(CORNER_JOINTS[2].label, '45°');
});

// ─── Разбор значения ───

test('cornerJointCode: коды и строки', () => {
  assert.equal(cornerJointCode(0), 0);
  assert.equal(cornerJointCode(1), 1);
  assert.equal(cornerJointCode(2), 2);
  assert.equal(cornerJointCode('0'), 0);
  assert.equal(cornerJointCode('h-long'), 0);
  assert.equal(cornerJointCode('v-long'), 1);
  assert.equal(cornerJointCode('miter'), 2);
  assert.equal(cornerJointCode('45°'), 2);
});

test('cornerJointCode: пустое и мусор дают null', () => {
  assert.equal(cornerJointCode(''), null);
  assert.equal(cornerJointCode(null), null);
  assert.equal(cornerJointCode(undefined), null);
  assert.equal(cornerJointCode('мусор'), null);
  assert.equal(cornerJointCode(7), null);
});

// ─── Длины деталей ───

test('длина: прямой угол — короткая деталь короче на две ширины профиля', () => {
  // 1400 - 2*66 = 1268
  assert.equal(cornerPieceLength(1400, false, 66, CORNER_H_LONG), 1400, 'горизонтальная полная');
  assert.equal(cornerPieceLength(1400, true, 66, CORNER_H_LONG), 1268, 'вертикальная короче');
});

test('длина: прямой левый — наоборот', () => {
  assert.equal(cornerPieceLength(1400, false, 66, CORNER_V_LONG), 1268);
  assert.equal(cornerPieceLength(1400, true, 66, CORNER_V_LONG), 1400);
});

test('длина: 45° — обе детали полные', () => {
  assert.equal(cornerPieceLength(1400, false, 66, CORNER_MITER), 1400);
  assert.equal(cornerPieceLength(1400, true, 66, CORNER_MITER), 1400);
});

test('длина: короткая деталь не уходит в минус', () => {
  // Окно 100 мм при профиле 66: 100 - 132 < 0
  assert.equal(cornerPieceLength(100, true, 66, CORNER_H_LONG), 0);
  assert.equal(cornerPieceLength(0, true, 66, CORNER_H_LONG), 0);
});

test('cornerCutLengths: обе ориентации сразу', () => {
  assert.deepEqual(cornerCutLengths(1400, 1400, 66, CORNER_H_LONG),
    { horizontal: 1400, vertical: 1268 });
  assert.deepEqual(cornerCutLengths(1400, 1400, 66, CORNER_MITER),
    { horizontal: 1400, vertical: 1400 });
  assert.deepEqual(cornerCutLengths(1400, 1400, 66, CORNER_V_LONG),
    { horizontal: 1268, vertical: 1400 });
});

// ─── Длины в геометрии ───

test('геометрия: рама при прямом угле', () => {
  withJoint(CORNER_H_LONG, CORNER_H_LONG, () => {
    const frame = byType(buildGeometry(makeSchema()), 'Рама');
    assert.deepEqual(ofOrient(frame, 'Горизонтальная'), [1400, 1400]);
    assert.deepEqual(ofOrient(frame, 'Вертикальная'), [1244, 1244],
      '1400 − 2×78 профиля рамы');
    assert.equal(totalMm(frame), 5288);
  });
});

test('геометрия: рама при 45° — прежние длины', () => {
  withJoint(CORNER_MITER, CORNER_MITER, () => {
    const frame = byType(buildGeometry(makeSchema()), 'Рама');
    assert.deepEqual(ofOrient(frame, 'Вертикальная'), [1400, 1400]);
    assert.equal(totalMm(frame), 5600, '2×(1400+1400) — как считалось раньше');
  });
});

test('геометрия: прямой левый меняет ориентации местами', () => {
  withJoint(CORNER_V_LONG, CORNER_V_LONG, () => {
    const frame = byType(buildGeometry(makeSchema()), 'Рама');
    assert.deepEqual(ofOrient(frame, 'Вертикальная'), [1400, 1400]);
    assert.deepEqual(ofOrient(frame, 'Горизонтальная'), [1244, 1244]);
  });
});

test('геометрия: створка по своему правилу, не по правилу рамы', () => {
  withJoint(CORNER_MITER, CORNER_H_LONG, () => {
    const geo = buildGeometry(makeSchema());
    assert.equal(totalMm(byType(geo, 'Рама')), 5600, 'рама на ус');
    const sash = byType(geo, 'Створка');
    // Полость створки меньше габарита на две ширины профиля рамы:
    // 1400 − 2×106 = 1188. При прямом угле горизонтальные детали полные,
    // вертикальные короче на две ширины профиля створки (2×81 = 162).
    const side = mm(sash[0]) === 0 ? 0 : Math.max(
      ...ofOrient(sash, 'Горизонтальная'));
    assert.deepEqual(ofOrient(sash, 'Горизонтальная'), [side, side]);
    assert.deepEqual(ofOrient(sash, 'Вертикальная'), [side - 162, side - 162],
      'вертикальные короче на 2×81');
    assert.ok(side < 1400, 'полость створки меньше габарита изделия');
  });
});

test('геометрия: координаты кольца не меняются — окно остаётся замкнутым', () => {
  const ring = (joint) => withJoint(joint, joint, () => byType(buildGeometry(makeSchema()), 'Рама')
    .map((p) => `${p.pos}:${p.x1},${p.y1}-${p.x2},${p.y2}`).join(' '));
  const a = ring(CORNER_H_LONG);
  const b = ring(CORNER_V_LONG);
  const c = ring(CORNER_MITER);
  assert.equal(a, b, 'прямой правый и левый рисуются по одним координатам');
  assert.equal(a, c, '45° тоже');
  assert.match(a, /Лев:0,0-0,1400/, 'левая стойка от угла до угла');
});

test('геометрия: крошечное окно не ломается', () => {
  withJoint(CORNER_H_LONG, CORNER_H_LONG, () => {
    const frame = byType(buildGeometry(makeSchema(200, 200)), 'Рама');
    assert.ok(frame.every((p) => p.len >= 0), 'длины не отрицательные');
    assert.equal(totalMm(frame), 200 + 200 + 44 + 44, '200 − 2×78 = 44');
  });
});

// ─── Спецификация ───

test('спецификация: рама и створка считаются по срезу', () => {
  const catalog = {
    profiles: {
      frame: { id: 'frame', name: 'Профиль рамы', article: 'FR', pricePerMeter: 100000 },
      sash: { id: 'sash', name: 'Профиль створки', article: 'SA', pricePerMeter: 100000 },
      mullion: { id: 'mullion', name: 'Импост', article: 'MU', pricePerMeter: 100000 },
      bead: { id: 'bead', name: 'Штапик', article: 'BE', pricePerMeter: 100000 },
    },
    hardware: {}, glazing: {},
  };
  const spec = (joint) => withJoint(joint, joint, () => {
    const schema = makeSchema();
    const geo = adaptGeometry(buildGeometry(schema), schema);
    const s = buildSpecification(geo, catalog, { materialByPart: {} });
    return {
      frame: s.lines.find((l) => l.article === 'FR')?.qty,
      sash: s.lines.find((l) => l.article === 'SA')?.qty,
    };
  });

  const hLong = spec(CORNER_H_LONG);
  const miter = spec(CORNER_MITER);
  assert.equal(hLong.frame.toFixed(3), '5.288', 'прямой угол экономит профиль');
  assert.equal(miter.frame.toFixed(3), '5.600', '45° — полный периметр');
  assert.equal(hLong.sash.toFixed(3), '4.428');
  assert.equal(miter.sash.toFixed(3), '4.752');
  assert.ok(hLong.frame < miter.frame, 'прямой угол дешевле');
});

test('спецификация: adaptGeometry отдаёт расход профиля створки', () => {
  withJoint(CORNER_H_LONG, CORNER_H_LONG, () => {
    const schema = makeSchema();
    const geo = adaptGeometry(buildGeometry(schema), schema);
    const sash = geo.panels.find((p) => p.isSash);
    assert.equal(sash.sashProfileMm, 4428, '4 детали створки по срезу');
  });
});

test('спецификация: без геометрии остаётся прежняя формула', () => {
  // Полость без профилей створки — sashProfileMm null, считается 2×(w+h)
  const geo = {
    outer: { width: 1400, height: 1400 },
    frame: { perimeter: 5600 },
    mullions: [],
    panels: [{
      cnstr: 5, id: 'c5-0', isSash: true, width: 1400, height: 1400,
      sashWidth: 1400, sashHeight: 1400, sashProfileMm: null,
      glazingWidth: 1200, glazingHeight: 1200, glazingAreaM2: 1.44, areaM2: 1.96,
    }],
  };
  const catalog = {
    profiles: {
      sash: { id: 'sash', name: 'Профиль створки', article: 'SA', pricePerMeter: 100000 },
      bead: { id: 'bead', name: 'Штапик', article: 'BE', pricePerMeter: 100000 },
    },
    hardware: {}, glazing: {},
  };
  const s = buildSpecification(geo, catalog, { materialByPart: {} });
  assert.equal(s.lines.find((l) => l.article === 'SA').qty.toFixed(3), '5.600',
    '2×(1400+1400) = 5600 — как раньше');
});

// ─── Сервер ───

test('сервер: настройка применяется из базы', () => {
  // Ключи углов вынесены в CORNER_KEYS выше функции, поэтому проверяем не
  // «1800 символов после сигнатуры», а весь модуль настроек.
  const fn = SERVER.slice(SERVER.indexOf('applyConstructiveFromDb'));
  assert.match(fn, /cornerJointFrame/, 'читает настройку рамы');
  assert.match(fn, /cornerJointSash/, 'читает настройку створки');
  assert.match(fn, /setCornerOptions\(corners\)/, 'применяет');
});

test('сервер: предпросмотр учитывает несохранённое переключение', () => {
  const block = SERVER.slice(SERVER.indexOf('product?.cornerOptions'));
  assert.match(block.slice(0, 300), /setCornerOptions\(product\.cornerOptions\)/,
    'значение из запроса важнее базы');
});

test('сервер: периметр створки считается по геометрии', () => {
  const fn = SERVER.slice(SERVER.indexOf('sashProfileMm'));
  assert.match(fn.slice(0, 900), /elm_type !== 'Створка'/, 'берёт профили створок');
  assert.match(fn.slice(0, 900), /sashProfileMm/, 'отдаёт расход полости');
});

// ─── Миграция ───

test('миграция: обе настройки объявлены со значением по умолчанию', () => {
  assert.match(MIGRATION, /cornerJointFrame/, 'рама');
  assert.match(MIGRATION, /cornerJointSash/, 'створка');
  assert.match(MIGRATION, /INSERT OR IGNORE/, 'не перезаписывает существующее');
  assert.match(MIGRATION, /VALUES \('cornerJointFrame', 0/, 'прямой угол по умолчанию');
});

// ─── Интерфейс ───

test('интерфейс: блок «Соединение углов» в панели конструктива', () => {
  const fn = APP.slice(APP.indexOf('function renderConstructiveGrid'));
  const body = fn.slice(0, 14000);
  assert.match(body, /Соединение углов/, 'заголовок блока');
  assert.match(body, /cornerGroup/, 'группа');
  assert.match(body, /cornerRow\('cornerJointFrame'/, 'строка рамы');
  assert.match(body, /cornerRow\('cornerJointSash'/, 'строка створки');
});

test('интерфейс: выбор с пиктограммой, а не выпадающий список', () => {
  const fn = APP.slice(APP.indexOf('function renderConstructiveGrid'));
  const body = fn.slice(0, 14000);
  assert.match(body, /cornerIcon/, 'пиктограмма');
  assert.match(body, /createElementNS/, 'рисуется как SVG');
  assert.match(body, /radiogroup/, 'группа переключателей');
  assert.match(body, /aria-pressed/, 'состояние доступно скринридеру');
  assert.match(body, /for \(const code of CORNER_CODES\)/, 'все три варианта');
});

test('интерфейс: пиктограммы различаются швом', () => {
  // Пиктограммы — контурные SVG рядом с остальными иконками интерфейса.
  // Рисунок показывает левый нижний угол кольца: две детали и шов.
  const paths = APP.slice(APP.indexOf('const CORNER_ICON_PATHS'));
  const body = paths.slice(0, 1200);
  assert.match(body, /'h-long':/, 'прямой правый');
  assert.match(body, /'v-long':/, 'прямой левый');
  assert.match(body, /miter:/, '45°');
  // 45° — две трапеции с общим срезом от внутреннего угла к наружному
  assert.match(body, /M1 1v14l4-4V1z/, 'левая деталь со срезом');
  assert.match(body, /M1 15h14v-4H5z/, 'нижняя деталь с тем же срезом');
});

test('интерфейс: переключение перерисовывает чертёж и спецификацию', () => {
  const fn = APP.slice(APP.indexOf("const cornerRow = (key, cutKey, title, hint)"));
  const body = fn.slice(0, 3000);
  assert.match(body, /setCornerOptions\(\{ \[key\]: code \}\)/, 'сохраняет выбор');
  assert.match(body, /renderCanvas\(\)/, 'перерисовывает чертёж');
  assert.match(body, /renderSpecTable\(\)/, 'пересчитывает спецификацию');
  assert.match(body, /markConstructiveDirty\(\)/, 'помечает несохранённым');
});

test('интерфейс: настройка сохраняется и загружается', () => {
  assert.match(APP, /\.\.\.cornerOptions\(\)/, 'уходит в сохранение');
  assert.match(APP, /if \(Object\.keys\(corners\)\.length\) setCornerOptions\(corners\)/,
    'загружается при старте');
  assert.match(APP, /cornerOptions: cornerOptions\(\)/, 'уходит в предпросмотр');
});

test('интерфейс: стили как у иконок в заказе', () => {
  assert.match(CSS, /\.corner-options/, 'ряд кнопок');
  assert.match(CSS, /\.corner-opt\.active/, 'выбранный вариант');
  // Контур: прозрачный фон и рамка в покое, подсветка при наведении
  assert.match(CSS, /\.corner-opt:hover/, 'подсветка при наведении');
  assert.match(CSS, /\.corner-opt:focus-visible/, 'видимый фокус с клавиатуры');
  const block = CSS.slice(CSS.indexOf('.corner-opt {'), CSS.indexOf('.corner-opt.active'));
  assert.match(block, /border: 1px solid transparent/, 'рамка появляется только при подсветке');
  assert.match(block, /background: none/, 'фон прозрачный в покое');
  // Выбранный подсвечен постоянно — теми же цветами, что и наведение
  const active = CSS.slice(CSS.indexOf('.corner-opt.active'), CSS.indexOf('.corner-opt.active') + 300);
  assert.match(active, /background: #eef3f9/, 'фон выбранного');
  assert.match(active, /color: var\(--accent\)/, 'цвет выбранного');
});

// ─── Чертёж ───

test('чертёж: кольцо рисуется по правилу соединения', () => {
  // ringRects экспортирована: те же прямоугольники считает app.js для хотзон,
  // иначе зона наведения расходится с нарисованной деталью.
  assert.match(RENDER, /export function ringRects/, 'прямоугольники деталей по правилу');
  assert.match(RENDER, /const drawRing/, 'общая отрисовка кольца');
  // Правило берётся из состояния конструктива — отдельно для рамы и створки
  assert.match(RENDER, /cornerOptions\(\)\.cornerJointFrame/, 'правило рамы');
  assert.match(RENDER, /cornerOptions\(\)\.cornerJointSash/, 'правило створки');
  assert.match(RENDER, /drawRing\(\{ x1: 0, y1: 0, x2: W, y2: H \}, FR/, 'рама рисуется через drawRing');
  assert.match(RENDER, /drawRing\(\{ x1: sx1, y1: sy1/, 'створка тоже');
});

test('чертёж: детали кольца рисуются полигонами по правилу угла', () => {
  // Деталь кольца — не всегда прямоугольник: при 45° это трапеция, при прямом
  // угле короткая деталь упирается торцом. Поэтому вершины берутся из общей
  // функции правила (её же зовёт модель), а не считаются на месте отрисовки.
  assert.match(RENDER, /const ringPolys = \(r, pw, joint\) => ringPolysForJoint\(/,
    'вершины деталей — из общего правила');
  assert.match(RENDER, /const woodFillPoly/, 'заливка полигона');
  assert.match(RENDER, /const drawRing/, 'общая отрисовка кольца');
  assert.match(RENDER, /woodFillPoly\(polys\[pos\]\)/, 'деталь всегда рисуется полигоном');
  // Форма стыка не зависит от галки: иначе при выключенной галке все три
  // вида угла давали одинаковую картинку.
  assert.doesNotMatch(RENDER, /const canMiter = joint === CORNER_MITER/,
    'ус больше не отдельный случай отрисовки');
});

test('чертёж: прямого реза при 45° не остаётся', () => {
  // Прежняя реализация рисовала прямоугольники на полную сторону и поверх
  // ставила диагональную риску — у торца оставалась прямая кромка.
  assert.doesNotMatch(RENDER, /drawMiterSeams/, 'отдельной риски больше нет');
});

// ─── Галка «Обрезать по углу» ─────────────────────────────────────────
//
// Отдельная опция для рамы и для створки. Вид угла говорит, КАКАЯ сторона
// укорачивается; галка — укорачивать ли вообще. Выключена — все детали идут
// на полный габарит стороны. Именно так должно быть по умолчанию: длина
// «Рама Лев» и «Рама Прав» равна габаритной высоте.

test('обрезка: по умолчанию выключена для рамы и створки', () => {
  assert.equal(CORNER_DEFAULTS.cornerCutFrame, false);
  assert.equal(CORNER_DEFAULTS.cornerCutSash, false);
  resetCornerOptions();
  assert.equal(cornerOptions().cornerCutFrame, false);
  assert.equal(cornerOptions().cornerCutSash, false);
});

test('обрезка: выключена — длина детали равна габариту стороны', () => {
  // Никакого среза: и вертикаль, и горизонталь на полный размер
  assert.equal(cornerPieceLength(1400, true, 66, CORNER_H_LONG, false), 1400);
  assert.equal(cornerPieceLength(1400, false, 66, CORNER_H_LONG, false), 1400);
  assert.deepEqual(cornerCutLengths(1400, 1400, 66, CORNER_H_LONG, false),
    { horizontal: 1400, vertical: 1400 });
});

test('обрезка: выключена — вид угла на длину не влияет', () => {
  const lens = CORNER_CODES.map((code) => cornerCutLengths(1400, 1400, 66, code, false));
  for (const l of lens) assert.deepEqual(l, { horizontal: 1400, vertical: 1400 });
});

test('обрезка: включена — работает прежнее правило угла', () => {
  assert.deepEqual(cornerCutLengths(1400, 1400, 66, CORNER_H_LONG, true),
    { horizontal: 1400, vertical: 1268 });
  assert.deepEqual(cornerCutLengths(1400, 1400, 66, CORNER_V_LONG, true),
    { horizontal: 1268, vertical: 1400 });
  assert.deepEqual(cornerCutLengths(1400, 1400, 66, CORNER_MITER, true),
    { horizontal: 1400, vertical: 1400 });
});

test('обрезка: галка принимает boolean и 0/1 из базы', () => {
  resetCornerOptions();
  setCornerOptions({ cornerCutFrame: 1, cornerCutSash: 0 });
  assert.equal(cornerOptions().cornerCutFrame, true, 'единица из базы — включено');
  assert.equal(cornerOptions().cornerCutSash, false, 'ноль из базы — выключено');
  setCornerOptions({ cornerCutFrame: 'true', cornerCutSash: 'off' });
  assert.equal(cornerOptions().cornerCutFrame, true, 'строка «true»');
  assert.equal(cornerOptions().cornerCutSash, false, 'строка «off»');
  resetCornerOptions();
});

test('обрезка: мусор не сбрасывает галку', () => {
  resetCornerOptions();
  setCornerOptions({ cornerCutFrame: true });
  setCornerOptions({ cornerCutFrame: 'может быть' });
  assert.equal(cornerOptions().cornerCutFrame, true, 'нераспознанное значение проигнорировано');
  resetCornerOptions();
});

test('обрезка: рама и створка независимы', () => {
  resetCornerOptions();
  setCornerOptions({ cornerCutFrame: true, cornerCutSash: false });
  assert.equal(cornerOptions().cornerCutFrame, true);
  assert.equal(cornerOptions().cornerCutSash, false);
  resetCornerOptions();
});

test('геометрия: без обрезки «Рама Лев» и «Рама Прав» в габаритную высоту', () => {
  withoutCut(CORNER_H_LONG, CORNER_H_LONG, () => {
    const frame = byType(buildGeometry(makeSchema()), 'Рама');
    const vertical = frame.filter((p) => p.orientation === 'Вертикальная');
    assert.deepEqual(vertical.map((p) => p.pos).sort(), ['Лев', 'Прав']);
    for (const p of vertical) {
      assert.equal(mm(p), 1400, `${p.pos}: длина равна габаритной высоте`);
    }
    // Горизонтальные тоже полные — среза нет ни с одной стороны
    assert.deepEqual(ofOrient(frame, 'Горизонтальная'), [1400, 1400]);
    assert.equal(totalMm(frame), 5600);
  });
});

test('геометрия: без обрезки длина не зависит от вида угла', () => {
  const totals = CORNER_CODES.map((code) => withoutCut(code, code,
    () => totalMm(byType(buildGeometry(makeSchema()), 'Рама'))));
  for (const t of totals) assert.equal(t, 5600, 'габарит 1400×1400');
});

test('геометрия: обрезка рамы не трогает створку', () => {
  // Рама обрезается, створка — нет: галки независимы
  const prev = cornerOptions();
  setCornerOptions({
    cornerJointFrame: CORNER_H_LONG, cornerJointSash: CORNER_H_LONG,
    cornerCutFrame: true, cornerCutSash: false,
  });
  try {
    const geo = buildGeometry(makeSchema());
    const frameV = ofOrient(byType(geo, 'Рама'), 'Вертикальная');
    assert.deepEqual(frameV, [1244, 1244], 'рама обрезана на 2×78');
    const sash = byType(geo, 'Створка');
    const sashSide = Math.max(...ofOrient(sash, 'Горизонтальная'));
    assert.deepEqual(ofOrient(sash, 'Вертикальная'), [sashSide, sashSide],
      'створка не обрезана: вертикаль равна горизонтали');
  } finally { setCornerOptions(prev); }
});

test('геометрия: без обрезки координаты кольца не меняются', () => {
  const ring = (cut) => {
    const prev = cornerOptions();
    setCornerOptions({ cornerJointFrame: CORNER_H_LONG, cornerCutFrame: cut });
    try {
      return byType(buildGeometry(makeSchema()), 'Рама')
        .map((p) => `${p.pos}:${p.x1},${p.y1}-${p.x2},${p.y2}`).join(' ');
    } finally { setCornerOptions(prev); }
  };
  assert.equal(ring(true), ring(false), 'срез меняет только длину, не геометрию');
});

test('спецификация: без обрезки расход профиля равен габариту', () => {
  const catalog = {
    profiles: {
      frame: { id: 'frame', name: 'Профиль рамы', article: 'FR', pricePerMeter: 100000 },
      sash: { id: 'sash', name: 'Профиль створки', article: 'SA', pricePerMeter: 100000 },
      mullion: { id: 'mullion', name: 'Импост', article: 'MU', pricePerMeter: 100000 },
      bead: { id: 'bead', name: 'Штапик', article: 'BE', pricePerMeter: 100000 },
    },
    hardware: {}, glazing: {},
  };
  const qty = withoutCut(CORNER_H_LONG, CORNER_H_LONG, () => {
    const schema = makeSchema();
    const geo = adaptGeometry(buildGeometry(schema), schema);
    return buildSpecification(geo, catalog, { materialByPart: {} })
      .lines.find((l) => l.article === 'FR')?.qty;
  });
  // 4 детали по 1,4 м — ровно периметр габарита
  assert.equal(Math.round(qty * 1000), 5600, 'периметр 1400×1400');
});

test('сервер: галки обрезки читаются из базы', () => {
  assert.match(SERVER, /cornerCutFrame.*cornerCutSash|'cornerCutFrame', 'cornerCutSash'/,
    'ключи в списке применения');
});

test('интерфейс: галка «Обрезать по углу» для рамы и створки', () => {
  assert.match(APP, /cornerCutFrame/, 'галка рамы');
  assert.match(APP, /cornerCutSash/, 'галка створки');
  assert.match(APP, /Обрезать по углу/, 'подпись видна пользователю');
  assert.match(APP, /corner-check/, 'стиль строки с галкой');
});

test('интерфейс: переключение галки пересчитывает изделие', () => {
  const at = APP.indexOf('setCornerOptions({ [cutKey]: chk.checked })');
  assert.ok(at > 0, 'обработчик галки есть');
  const body = APP.slice(at - 900, at + 700);
  assert.match(body, /setCornerOptions\(\{ \[cutKey\]: chk\.checked \}\)/, 'сохраняет флаг');
  assert.match(body, /renderCanvas\(\)/, 'перерисовывает чертёж');
  assert.match(body, /recalcCells\(\)/, 'пересчитывает стоимость');
  assert.match(body, /markConstructiveDirty\(\)/, 'помечает несохранённым');
});

test('интерфейс: галка сохраняется и загружается вместе с видом угла', () => {
  assert.match(APP, /\.\.\.cornerOptions\(\)/, 'уходит в сохранение');
  assert.match(APP, /k in CORNER_DEFAULTS/, 'загружается при старте');
});


// ─── Накладка повторяет форму стыка дерева ────────────────────────────
//
// Раньше накладка всегда рисовалась на ус. Её диагональ в углу перекрывала
// шов дерева, поэтому переключение вида угла на эскизе было не видно: рама
// выглядела одинаково при всех трёх вариантах.

test('накладки: без обрезки — полные прямоугольники, стык виден по кромке', () => {
  const prev = cornerOptions();
  setCornerOptions({ cornerJointFrameOnlay: CORNER_H_LONG, cornerCutFrameOnlay: false });
  try {
    const s = createSchema(1300, 1400);
    const frame = buildOnlays(s).filter((o) => o.kind === 'frame');
    assert.equal(frame.length, 4);
    for (const o of frame) {
      const poly = o.poly;
      assert.equal(poly.length, 4, `${o.pos}: четыре вершины`);
      // Прямоугольник, а не трапеция: противоположные стороны параллельны осям
      const xs = new Set(poly.map((q) => q[0]));
      const ys = new Set(poly.map((q) => q[1]));
      assert.equal(xs.size, 2, `${o.pos}: ровно две координаты X — прямоугольник`);
      assert.equal(ys.size, 2, `${o.pos}: ровно две координаты Y — прямоугольник`);
    }
  } finally { setCornerOptions(prev); }
});

test('накладки: прямой правый и прямой левый дают разные полигоны', () => {
  const prev = cornerOptions();
  // Правило накладки своё (`cornerJointFrameOnlay`): накладку пилят независимо
  // от дерева рамы, поэтому и вид угла задаём ей, а не дереву.
  const shape = (code) => {
    setCornerOptions({ cornerJointFrameOnlay: code, cornerCutFrameOnlay: true });
    const s = createSchema(1300, 1400);
    return buildOnlays(s).filter((o) => o.kind === 'frame')
      .map((o) => o.pos + ':' + JSON.stringify(o.poly)).join('|');
  };
  try {
    const right = shape(CORNER_H_LONG);
    const left = shape(CORNER_V_LONG);
    const miter = shape(CORNER_MITER);
    assert.notEqual(right, left, 'правый и левый различаются');
    assert.notEqual(right, miter, 'правый и 45° различаются');
    assert.notEqual(left, miter, 'левый и 45° различаются');
  } finally { setCornerOptions(prev); }
});

test('накладки: при 45° полигон — трапеция со срезом', () => {
  const prev = cornerOptions();
  setCornerOptions({ cornerJointFrameOnlay: CORNER_MITER, cornerCutFrameOnlay: true });
  try {
    const s = createSchema(1300, 1400);
    const frame = buildOnlays(s).filter((o) => o.kind === 'frame');
    // У трапеции в углу по четыре разные координаты X или Y, а не две
    const lev = frame.find((o) => o.pos === 'Лев');
    const xs = new Set(lev.poly.map((q) => q[0]));
    assert.equal(xs.size, 2, 'по X трапеция тоже в двух координатах');
    const ys = new Set(lev.poly.map((q) => q[1]));
    assert.equal(ys.size, 4, 'по Y четыре разные координаты — срез на ус');
  } finally { setCornerOptions(prev); }
});

test('накладки: галка створки не влияет на накладку рамы', () => {
  const prev = cornerOptions();
  try {
    setCornerOptions({ cornerJointFrameOnlay: CORNER_H_LONG, cornerCutFrameOnlay: false,
      cornerJointSashOnlay: CORNER_H_LONG, cornerCutSashOnlay: true });
    const s = createSchema(1400, 1400);
    splitContour(s, 1, 'v', 692);
    for (const l of s.constructions.filter((c) => c.parent === 1)) toggleSash(s, l.cnstr);
    const frame = buildOnlays(s).filter((o) => o.kind === 'frame');
    // Рама без обрезки — прямоугольники
    for (const o of frame) {
      assert.equal(new Set(o.poly.map((q) => q[1])).size, 2, `рама ${o.pos}: прямоугольник`);
    }
  } finally { setCornerOptions(prev); }
});


// ─── Соединение углов накладок ────────────────────────────────────────
//
// Накладка — отдельная деталь из алюминия (68 мм у рамы, 39 мм у створки), и
// пилят её независимо от дерева: раму могут запиливать в прямой угол, а
// накладку — на ус. Поэтому у накладок своя пара настроек, а по умолчанию она
// повторяет дерево, чтобы сохранённый конструктив не менялся.

/** Схема с двумя створками — накладки створок появляются только на них. */
function withSashes(w = 1400, h = 1400) {
  const s = createSchema(w, h);
  splitContour(s, 1, 'v', 692);
  for (const l of s.constructions.filter((c) => c.parent === 1)) toggleSash(s, l.cnstr);
  return s;
}
const onlaysOf = (s, kind) => buildOnlays(s).filter((o) => o.kind === kind);
const onlayLen = (s, kind) => onlaysOf(s, kind).map((o) => o.pos + ':' + mm(o)).join('|');
const onlayPolys = (s, kind) => onlaysOf(s, kind).map((o) => o.pos + ':' + JSON.stringify(o.poly)).join('|');
const woodLen = (s, type) => buildGeometry(s).profiles
  .filter((p) => p.elm_type === type).map((p) => p.pos + ':' + mm(p)).join('|');

test('накладки: своя пара настроек, дерево их не трогает', () => {
  resetCornerOptions();
  for (const k of ['cornerJointFrameOnlay', 'cornerJointSashOnlay',
    'cornerCutFrameOnlay', 'cornerCutSashOnlay']) {
    assert.ok(k in CORNER_DEFAULTS, k + ' объявлена в CORNER_DEFAULTS');
  }
  assert.ok('frame' in CORNER_ONLAY_KEYS && 'sash' in CORNER_ONLAY_KEYS, 'ключи накладок');
});

test('накладки: по умолчанию повторяют дерево — конструктив не меняется', () => {
  resetCornerOptions();
  const s = withSashes();
  // Дерево по умолчанию без обрезки — значит и накладка полным прямоугольником
  const frame = onlaysOf(s, 'frame');
  for (const o of frame) {
    assert.equal(new Set(o.poly.map((q) => q[1])).size <= 2, true, `рама ${o.pos}: без среза`);
  }
  // Длина накладки рамы — габарит минус два отступа слоя, без укорачивания
  assert.equal(mm(frame.find((o) => o.pos === 'Низ')), 1360, 'низ накладки рамы');
});

test('накладки: 45° на накладке рамы не меняет дерево', () => {
  resetCornerOptions();
  const before = woodLen(withSashes(), 'Рама');
  try {
    setCornerOptions({ cornerJointFrameOnlay: CORNER_MITER, cornerCutFrameOnlay: true });
    const s = withSashes();
    // Дерево рамы осталось прежним
    assert.equal(woodLen(s, 'Рама'), before, 'дерево рамы не изменилось');
    // А накладка стала трапецией со срезом
    const lev = onlaysOf(s, 'frame').find((o) => o.pos === 'Лев');
    assert.equal(new Set(lev.poly.map((q) => q[1])).size, 4, 'накладка рамы: срез на ус');
  } finally { resetCornerOptions(); }
});

test('накладки: прямой угол на накладке рамы укорачивает короткую сторону', () => {
  resetCornerOptions();
  try {
    setCornerOptions({ cornerJointFrameOnlay: CORNER_H_LONG, cornerCutFrameOnlay: true });
    const s = withSashes();
    const len = onlaysOf(s, 'frame');
    const byPos = (pos) => mm(len.find((o) => o.pos === pos));
    // Горизонтальные длинные — полный размер, вертикальные короче на две
    // ширины накладки (68 · 2 = 136)
    assert.equal(byPos('Низ'), 1360, 'низ полный');
    assert.equal(byPos('Лев'), 1360 - 136, 'левая короче на две ширины накладки');
    // Дерево рамы при этом не тронуто
    assert.equal(woodLen(s, 'Рама'), 'Лев:1400|Верх:1400|Прав:1400|Низ:1400', 'дерево без обрезки');
  } finally { resetCornerOptions(); }
});

test('накладки: створка настраивается отдельно от рамы', () => {
  resetCornerOptions();
  try {
    setCornerOptions({ cornerJointSashOnlay: CORNER_MITER, cornerCutSashOnlay: true });
    const s = withSashes();
    // Накладки створок со срезом, накладки рамы — нет. У трапеции на ус
    // четыре координаты по поперечной оси: у горизонтальной детали по X,
    // у вертикальной по Y.
    for (const o of onlaysOf(s, 'sash')) {
      const idx = o.orientation === 'Горизонтальная' ? 0 : 1;
      assert.equal(new Set(o.poly.map((q) => q[idx])).size, 4, `створка ${o.pos}: срез`);
    }
    for (const o of onlaysOf(s, 'frame')) {
      assert.ok(new Set(o.poly.map((q) => q[1])).size <= 2, `рама ${o.pos}: без среза`);
    }
  } finally { resetCornerOptions(); }
});

test('накладки: дерево створки на накладку не влияет', () => {
  resetCornerOptions();
  try {
    setCornerOptions({ cornerJointSash: CORNER_MITER, cornerCutSash: true });
    const withMiterWood = onlayPolys(withSashes(), 'sash');
    resetCornerOptions();
    const withStraightWood = onlayPolys(withSashes(), 'sash');
    assert.equal(withMiterWood, withStraightWood, 'полигоны накладок совпадают');
  } finally { resetCornerOptions(); }
});

test('накладки: галка обрезки не влияет на вид угла', () => {
  resetCornerOptions();
  try {
    // Без обрезки длина равна габариту при любом виде угла
    const lenFor = (code) => {
      setCornerOptions({ cornerJointFrameOnlay: code, cornerCutFrameOnlay: false });
      return onlayLen(withSashes(), 'frame');
    };
    assert.equal(lenFor(CORNER_H_LONG), lenFor(CORNER_V_LONG), 'вид угла не важен без обрезки');
    assert.equal(lenFor(CORNER_H_LONG), lenFor(CORNER_MITER), 'и на ус тоже');
  } finally { resetCornerOptions(); }
});

test('накладки: миграция объявляет все четыре ключа', () => {
  for (const k of ['cornerJointFrameOnlay', 'cornerJointSashOnlay',
    'cornerCutFrameOnlay', 'cornerCutSashOnlay']) {
    assert.match(MIGRATION_ONLAY, new RegExp("'" + k + "'"), k + ' в миграции');
  }
  assert.match(MIGRATION_ONLAY, /INSERT OR IGNORE/, 'не перезаписывает существующее');
});

test('накладки: сервер читает их из базы', () => {
  assert.match(SERVER, /cornerJointFrameOnlay/, 'вид угла накладки рамы');
  assert.match(SERVER, /cornerCutSashOnlay/, 'галка накладки створки');
});

test('накладки: в интерфейсе своя строка для каждой', () => {
  const fn = APP.slice(APP.indexOf('function renderConstructiveGrid'));
  const body = fn.slice(0, 16000);
  assert.match(body, /cornerRow\('cornerJointFrameOnlay', 'cornerCutFrameOnlay', 'Накладка рамы'/,
    'строка накладки рамы');
  assert.match(body, /cornerRow\('cornerJointSashOnlay', 'cornerCutSashOnlay', 'Накладка створки'/,
    'строка накладки створки');
});


// ─── Накладки видны на эскизе в обоих видах ───────────────────────────
//
// Накладка лежит СНАРУЖИ, поэтому на виде изнутри её закрывает дерево. Раньше
// слой накладок изнутри рисовался ДО дерева и полностью им перекрывался:
// переключение вида угла накладки не давало на эскизе никакого результата —
// пользователь видел одинаковую картинку при всех трёх вариантах.
//
// Теперь слой накладок рисуется поверх дерева в обоих видах: снаружи —
// заливкой, изнутри — штриховым контуром («невидимая линия» на чертеже).

test('эскиз: слой накладок рисуется поверх дерева в обоих видах', () => {
  // Раньше вызов стоял ДО отрисовки рамы и створки — изнутри накладку
  // перекрывало дерево. Теперь оба вызова идут после дерева.
  const frameIdx = RENDER.indexOf("// ─── 4. Рама: 4 профиля по внешнему периметру");
  assert.ok(frameIdx > 0, 'секция рамы на месте');
  const before = RENDER.slice(0, frameIdx);
  assert.ok(!/if \(!flipX\) drawOnlays\(\)/.test(before),
    'до дерева накладки больше не рисуются');

  const after = RENDER.slice(frameIdx);
  assert.match(after, /if \(flipX\) drawOnlays\(\)/, 'снаружи — заливкой поверх дерева');
  assert.match(after, /onlayOutlineOptions\(\)\.showOnlayOutline === true/,
    'изнутри — только по галке');
  assert.match(after, /drawOnlays\(\{ outlineOnly: true \}\)/, 'изнутри — контуром');
});

test('эскиз: изнутри накладка рисуется штриховым контуром, а не заливкой', () => {
  const fn = RENDER.slice(RENDER.indexOf('const drawOnlays = (opts2 = {})'));
  const body = fn.slice(0, 9000);
  assert.match(body, /const outlineOnly = opts2\.outlineOnly === true/, 'режим контура');
  assert.match(body, /if \(outlineOnly\)/, 'отдельная ветка отрисовки');
  // В режиме контура — штриховая линия и никакой заливки.
  // `} else {` ищем ПОСЛЕ ветки: до неё в функции таких блоков много.
  const start = body.indexOf('if (outlineOnly)');
  const branch = body.slice(start, body.indexOf('} else {', start));
  assert.match(branch, /setLineDash/, 'штриховая линия');
  assert.match(branch, /stroke\(\)/, 'контур обводится');
  assert.ok(!/ctx\.fill\(\)/.test(branch), 'заливки нет — накладка за деревом');
});

test('эскиз: вид изнутри по умолчанию — накладки видны контуром', () => {
  // По умолчанию state.builder.view = 'inside', значит именно эта ветка и
  // работает у пользователя без переключения вида.
  assert.match(APP, /view: state\.builder\.view \|\| 'inside'/,
    'по умолчанию вид изнутри');
});


// ─── Стык виден при любой галке ───────────────────────────────────────
//
// Галка «Обрезать по углу» отвечает за ДЛИНУ заготовки в спецификации, а не за
// форму стыка. Раньше при выключенной галке все детали рисовались полными
// прямоугольниками, и все три вида угла давали одинаковую картинку —
// переключение выглядело сломанным.

test('стык: при выключенной галке виды угла всё равно различаются', () => {
  resetCornerOptions();
  try {
    // Галка выключена — прежнее «сломанное» состояние
    setCornerOptions({ cornerCutFrame: false, cornerCutFrameOnlay: false });
    const shape = (code) => {
      setCornerOptions({ cornerJointFrame: code, cornerJointFrameOnlay: code });
      const s = withSashes();
      return onlayPolys(s, 'frame') + '#' + onlayPolys(s, 'sash');
    };
    const right = shape(CORNER_H_LONG);
    const left = shape(CORNER_V_LONG);
    const miter = shape(CORNER_MITER);
    assert.notEqual(right, left, 'прямой правый ≠ прямой левый');
    assert.notEqual(right, miter, 'прямой правый ≠ 45°');
    assert.notEqual(left, miter, 'прямой левый ≠ 45°');
  } finally { resetCornerOptions(); }
});

test('стык: рисунок не зависит от галки, а длина — зависит', () => {
  // Накладка живёт по своим ключам (`...Onlay`), поэтому галку задаём ей.
  const shapeWith = (cut) => {
    setCornerOptions({ cornerJointFrameOnlay: CORNER_H_LONG, cornerCutFrameOnlay: cut });
    return onlayPolys(withSashes(), 'frame');
  };
  const lenWith = (cut) => {
    setCornerOptions({ cornerJointFrameOnlay: CORNER_H_LONG, cornerCutFrameOnlay: cut });
    return onlayLen(withSashes(), 'frame');
  };
  resetCornerOptions();
  try {
    assert.equal(shapeWith(false), shapeWith(true), 'форма стыка от галки не зависит');
    assert.notEqual(lenWith(false), lenWith(true), 'длина заготовки — зависит');
  } finally { resetCornerOptions(); }
});

test('стык: ringPolysForJoint не смотрит на галку', () => {
  const a = ringPolysForJoint(20, 20, 1380, 1380, 68, CORNER_H_LONG, false);
  const b = ringPolysForJoint(20, 20, 1380, 1380, 68, CORNER_H_LONG, true);
  assert.deepEqual(a, b, 'галка на форму не влияет');
  const m = ringPolysForJoint(20, 20, 1380, 1380, 68, CORNER_MITER, false);
  assert.notDeepEqual(a, m, 'а вид угла — влияет');
});


// ─── Галка «Показывать контур накладок» ───────────────────────────────
//
// Накладка лежит снаружи, поэтому изнутри её закрывает дерево. Показывать её
// штриховым контуром или нет — настройка отображения, а не расчёт: по
// умолчанию выключена, чтобы на эскизе были только видимые детали.

test('контур накладок: по умолчанию выключен', () => {
  resetOnlayOutlineOptions();
  assert.equal(ONLAY_OUTLINE_DEFAULTS.showOnlayOutline, false, 'по умолчанию выключено');
  assert.equal(onlayOutlineOptions().showOnlayOutline, false);
});

test('контур накладок: принимает boolean, 0/1 и строки из базы', () => {
  try {
    assert.equal(setOnlayOutlineOptions({ showOnlayOutline: true }).showOnlayOutline, true);
    assert.equal(setOnlayOutlineOptions({ showOnlayOutline: 1 }).showOnlayOutline, true);
    assert.equal(setOnlayOutlineOptions({ showOnlayOutline: '1' }).showOnlayOutline, true);
    assert.equal(setOnlayOutlineOptions({ showOnlayOutline: 'true' }).showOnlayOutline, true);
    assert.equal(setOnlayOutlineOptions({ showOnlayOutline: 0 }).showOnlayOutline, false);
    assert.equal(setOnlayOutlineOptions({ showOnlayOutline: false }).showOnlayOutline, false);
  } finally { resetOnlayOutlineOptions(); }
});

test('контур накладок: мусор не сбрасывает настройку', () => {
  try {
    setOnlayOutlineOptions({ showOnlayOutline: true });
    setOnlayOutlineOptions({ showOnlayOutline: 'мусор' });
    assert.equal(onlayOutlineOptions().showOnlayOutline, true, 'прежнее значение сохранено');
    setOnlayOutlineOptions({ нетТакого: 1 });
    assert.equal(onlayOutlineOptions().showOnlayOutline, true);
  } finally { resetOnlayOutlineOptions(); }
});

test('контур накладок: на расчёт и спецификацию не влияет', () => {
  const geoWith = (on) => {
    setOnlayOutlineOptions({ showOnlayOutline: on });
    const s = withSashes();
    return JSON.stringify(buildOnlays(s).map((o) => [o.kind, o.pos, o.len]));
  };
  resetOnlayOutlineOptions();
  try {
    assert.equal(geoWith(true), geoWith(false), 'геометрия накладок та же');
  } finally { resetOnlayOutlineOptions(); }
});

test('контур накладок: миграция объявляет ключ', () => {
  const mig = readFileSync(join(__dirname, '..', 'src', 'store', 'migrations',
    '030_onlay_outline.sql'), 'utf8');
  assert.match(mig, /'showOnlayOutline'/, 'ключ в миграции');
  assert.match(mig, /INSERT OR IGNORE/, 'не перезаписывает существующее');
});

test('контур накладок: сервер читает ключ из базы', () => {
  assert.match(SERVER, /setOnlayOutlineOptions\(\{ showOnlayOutline/,
    'применяет настройку из базы');
});

test('контур накладок: галка есть в панели конструктива', () => {
  const fn = APP.slice(APP.indexOf('function renderConstructiveGrid'));
  const body = fn.slice(0, 18000);
  assert.match(body, /chk-onlay-outline/, 'свой id у галки');
  assert.match(body, /Показывать контур накладок/, 'подпись');
  assert.match(body, /setOnlayOutlineOptions\(\{ showOnlayOutline: outlineChk\.checked \}\)/,
    'переключает настройку');
  assert.match(body, /renderCanvas\(\)/, 'перерисовывает эскиз');
});

test('контур накладок: настройка сохраняется и загружается', () => {
  assert.match(APP, /\.\.\.onlayOutlineOptions\(\)/, 'уходит в сохранение');
  assert.match(APP, /if \(Object\.keys\(outline\)\.length\) setOnlayOutlineOptions\(outline\)/,
    'загружается при старте');
});
