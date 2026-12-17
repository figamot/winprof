/**
 * Отрицательный отступ стекла в створке.
 *
 * «Отступ стекла в створке, мм» — расстояние от контура створки до края
 * стеклопакета. Отрицательное значение означает, что стекло заходит под
 * профиль створки: стеклопакет получается больше полости, его размер и
 * площадь считаются по фактическому стеклу. Ноль — стекло вровень с
 * контуром створки.
 *
 * Раньше поле отвергало минус на уровне ввода (проверка стояла для всех
 * настроек конструктива, хотя отступы и зазоры издавна могут быть < 0).
 * Теперь минус запрещён только своим ширинам сторон: у них пустое поле значит
 * «как общая», а ноль — «стороны нет», и минус не имеет смысла.
 *
 * Отступ задаётся по сторонам: «Верх», «Низ», «Справа», «Лево». Общий ключ
 * sashGlassInset остался значением для старых систем — он подставляется в
 * стороны, у которых своей величины нет.
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  createSchema, toggleSash, buildGeometry, setConstructive, resetConstructive,
  PROFILE_WIDTHS,
} from '../src/core/schemaBuilder.js';
import { adaptGeometry } from '../src/app/server.js';
import { buildSpecification } from '../src/core/specification.js';
import { collectSpecElements } from '../src/app/server.js';
import { openDatabase } from '../src/store/db.js';
import { defaultSystemId, saveConstructive } from '../src/store/systems.js';
import { applyConstructiveFromDb } from '../src/store/constructive.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP = readFileSync(join(__dirname, '..', 'public', 'app.js'), 'utf8');
const CORE = readFileSync(join(__dirname, '..', 'src', 'core', 'schemaBuilder.js'), 'utf8');

beforeEach(() => {
  resetConstructive();
});

afterEach(() => {
  resetConstructive();
});

function schemaWithSash() {
  const s = createSchema(1400, 1400);
  toggleSash(s, 1);
  return s;
}

const catalog = {
  profiles: {},
  hardware: {},
  glazing: { 'std-2': { id: 'std-2', name: 'СПД 2', article: 'SPD2', pricePerM2: 100000, weightPerM2: 30 } },
};

function glazingLine(s) {
  const a = adaptGeometry(buildGeometry(s), s);
  return { a, line: buildSpecification(a, catalog, {}).lines.find((l) => l.kind === 'glazing') };
}

// ─── Настройка ───────────────────────────────────────────────────────

test('настройка: отрицательное значение принимается и возвращается сбросом', () => {
  assert.equal(PROFILE_WIDTHS.sashGlassInset, 109, 'по умолчанию 109');
  assert.equal(setConstructive({ sashGlassInset: -10 }).sashGlassInset, -10);
  resetConstructive();
  assert.equal(PROFILE_WIDTHS.sashGlassInset, 109, 'сброс — снова 109');
});

// ─── Геометрия ───────────────────────────────────────────────────────

test('геометрия: минус увеличивает стекло за контур створки на |отступ|', () => {
  const s = schemaWithSash();
  const leaf = buildGeometry(s).contours.find((c) => c.kind === 5);
  const base = buildGeometry(s).glasses.find((g) => g.kind === 5);
  assert.deepEqual([base.x1, base.x2], [leaf.x1 + 109, leaf.x2 - 109], 'обычный отступ 109');
  assert.ok(base.w < leaf.x2 - leaf.x1, 'стекло меньше полости');

  setConstructive({ sashGlassInset: 0 });
  const zero = buildGeometry(s).glasses.find((g) => g.kind === 5);
  assert.deepEqual([zero.x1, zero.x2], [leaf.x1, leaf.x2], 'ноль — стекло вровень с контуром створки');

  setConstructive({ sashGlassInset: -10 });
  const neg = buildGeometry(s).glasses.find((g) => g.kind === 5);
  assert.equal(neg.x1, leaf.x1 - 10, 'слева стекло вышло за контур на 10 мм');
  assert.equal(neg.x2, leaf.x2 + 10, 'справа — тоже на 10');
  assert.equal(neg.y1, leaf.y1 - 10, 'снизу — на 10');
  assert.equal(neg.y2, leaf.y2 + 10, 'сверху — на 10');
  assert.equal(neg.w, leaf.x2 - leaf.x1 + 20, 'ширина стекла больше полости на 20 мм');
  assert.ok(neg.w > zero.w, 'минус больше нуля');
});

test('геометрия: стекло створки остаётся в габарите изделия при разумном минусе', () => {
  setConstructive({ sashGlassInset: -20 });
  const s = schemaWithSash();
  const g = buildGeometry(s).glasses.find((x) => x.kind === 5);
  assert.ok(g.x1 >= 0 && g.y1 >= 0, 'не выходит влево/вниз за изделие');
  assert.ok(g.x2 <= 1400 && g.y2 <= 1400, 'не выходит вправо/вверх');
  // Профили створки от минуса не меняются — он только про стекло.
  const leaf = buildGeometry(s).contours.find((c) => c.kind === 5);
  assert.equal(leaf.x1, 106);
  assert.equal(leaf.x2, 1294);
});

// ─── Спецификация ────────────────────────────────────────────────────

test('спецификация: площадь и сумма заполнения считаются по увеличенному стеклу', () => {
  const s = schemaWithSash();
  const base = glazingLine(s);
  assert.equal(base.line.qty, 0.941, '109 мм: 970×970 = 0,941 м²');

  setConstructive({ sashGlassInset: 0 });
  const zero = glazingLine(s);
  assert.equal(zero.line.qty, 1.411, '0 мм: 1188×1188 = 1,411 м²');

  setConstructive({ sashGlassInset: -10 });
  const neg = glazingLine(s);
  assert.equal(neg.line.qty, 1.459, '−10 мм: 1208×1208 = 1,459 м²');
  assert.ok(neg.line.sum > zero.line.sum, 'сумма выросла вместе с площадью');
  assert.ok(neg.line.sum > base.line.sum);
  // Элемент спецификации (правила материалов) меряет ту же площадь.
  const els = collectSpecElements(buildGeometry(s), { hardware: [] }, s)
    .filter((e) => e.elm_type === 'Заполнение');
  const el = els.find((e) => e.measure && e.measure.areaM2);
  assert.ok(Math.abs(el.measure.areaM2 - 1.459264) < 1e-6, 'площадь элемента — по стеклу 1208×1208');
});

// ─── Сохранение ──────────────────────────────────────────────────────

test('база: отрицательный отступ сохраняется и читается обратно', () => {
  const db = openDatabase(':memory:');
  try {
    const sid = defaultSystemId(db);
    saveConstructive(db, sid, { values: { sashGlassInset: -12 } });
    resetConstructive();
    applyConstructiveFromDb(db, undefined, sid);
    assert.equal(PROFILE_WIDTHS.sashGlassInset, -12, 'минус пережит сохранение');
    const s = schemaWithSash();
    const leaf = buildGeometry(s).contours.find((c) => c.kind === 5);
    const glass = buildGeometry(s).glasses.find((g) => g.kind === 5);
    assert.equal(glass.x1, leaf.x1 - 12, 'и расчёт идёт с минусом');
  } finally {
    db.close();
    resetConstructive();
  }
});

// ─── Интерфейс ───────────────────────────────────────────────────────

test('интерфейс: поле «Отступ стекла в створке» принимает минус', () => {
  assert.ok(APP.includes("sashGlassInset: 'Отступ стекла в створке, мм (можно <0)'"),
    'подпись прямо говорит, что минус можно');
  assert.match(APP, /sashGlassInset: 'Отступ стекла от края контура створки\. Отрицательное значение — стекло заходит под профиль створки/,
    'подсказка объясняет смысл минуса');
  assert.match(CORE, /const fit = \(inset, size\) => \{[\s\S]{0,120}Math\.min\(inset, max\)/,
    'движок не отсекает отрицательный отступ снизу');
  // В обработчике ввода минус режется ТОЛЬКО у своих ширин сторон.
  const at = APP.indexOf('const addField = (key) => {');
  const handler = APP.slice(at, APP.indexOf('const addOnlaysCheck', at));
  assert.match(handler, /if \(sideBase && v !== null && v < 0\) \{/, 'минус запрещён только своим ширинам сторон');
  assert.doesNotMatch(handler, /if \(!Number\.isFinite\(v\) \|\| v < 0\)/,
    'общей проверки «минус нельзя» больше нет');
  assert.match(handler, /setConstructive\(\{ \[key\]: v \}\)/, 'отрицательное значение уходит в настройки');
});

test('интерфейс: после сохранения конструктива изделие пересчитывается сразу', () => {
  // Сервер считает изделие по настройкам из базы: без пересчёта после
  // сохранения отрицательный отступ (как и любая правка конструктива) был бы
  // виден в эскизе, но не в спецификации до перезагрузки страницы.
  const start = APP.indexOf('async function saveConstructive');
  const save = APP.slice(start, APP.indexOf('function attachSchemaDefaults', start));
  assert.match(save, /recalcCells\(\)/, 'пересчёт текущего изделия после сохранения');
  assert.ok(save.indexOf('recalcCells()') > save.indexOf('toast('), 'после успешного сохранения');
});

test('интерфейс: свои ширины сторон по-прежнему без минуса', () => {
  // Минус у стороны не имеет смысла: сторона не бывает «шире в минус».
  // Для остальных полей минус разрешён.
  const at = APP.indexOf('const addField = (key) => {');
  const handler = APP.slice(at, APP.indexOf('const addOnlaysCheck', at));
  assert.match(handler, /const sideBase = SIDE_WIDTH_FIELDS\[key\];/, 'сторона определяется по карте');
  assert.match(handler, /if \(sideBase && v !== null && v < 0\) \{/, 'проверка привязана к стороне');
  assert.match(handler, /inp\.value = prev == null \? '' : String\(prev\);/, 'минус возвращает прежнее значение в поле');
  assert.match(handler, /min: '0'/, 'у своих ширин есть min=0');
  // Документированные раньше «можно <0» поля остались доступными.
  for (const key of ['shtapikInset', 'shtapikImpostInset', 'impostEdgeInset', 'impostMullionGap', 'onlayMullionEdge', 'impostGlassInset']) {
    assert.ok(APP.includes(`${key}: '`) && /можно <0|Отрицательное|отрицательн/i.test(
      APP.slice(APP.indexOf(`${key}: '`), APP.indexOf(`${key}: '`) + 260)), `поле ${key} по-прежнему допускает минус`);
  }
});

// ─── Стороны створки отдельно ────────────────────────────────────────

test('настройка: отступ стекла в створке задаётся по сторонам', () => {
  // По умолчанию все стороны одинаковы — прежнее поведение.
  for (const key of ['sashGlassInsetTop', 'sashGlassInsetBottom', 'sashGlassInsetRight', 'sashGlassInsetLeft']) {
    assert.equal(PROFILE_WIDTHS[key], 109, `${key} по умолчанию 109`);
  }
  // Общий отступ — значение для старых систем: он подставляется во все стороны.
  setConstructive({ sashGlassInset: -10 });
  for (const key of ['sashGlassInsetTop', 'sashGlassInsetBottom', 'sashGlassInsetRight', 'sashGlassInsetLeft']) {
    assert.equal(PROFILE_WIDTHS[key], -10, `${key} унаследовал общий отступ`);
  }
});

test('геометрия: у каждой стороны створки свой отступ стекла', () => {
  setConstructive({
    sashGlassInsetTop: 20, sashGlassInsetBottom: 30,
    sashGlassInsetRight: 40, sashGlassInsetLeft: 50,
  });
  const s = schemaWithSash();
  const leaf = buildGeometry(s).contours.find((c) => c.kind === 5);
  const g = buildGeometry(s).glasses.find((x) => x.kind === 5);
  assert.equal(g.x1, leaf.x1 + 50, 'слева 50 мм');
  assert.equal(g.x2, leaf.x2 - 40, 'справа 40 мм');
  assert.equal(g.y1, leaf.y1 + 30, 'снизу 30 мм');
  assert.equal(g.y2, leaf.y2 - 20, 'сверху 20 мм');
});

test('геометрия: сторона створки принимает минус независимо от остальных', () => {
  setConstructive({
    sashGlassInsetTop: 109, sashGlassInsetBottom: 109,
    sashGlassInsetRight: 109, sashGlassInsetLeft: -15,
  });
  const s = schemaWithSash();
  const leaf = buildGeometry(s).contours.find((c) => c.kind === 5);
  const g = buildGeometry(s).glasses.find((x) => x.kind === 5);
  assert.equal(g.x1, leaf.x1 - 15, 'левое стекло вышло за контур на 15 мм');
  assert.equal(g.x2, leaf.x2 - 109, 'правая сторона осталась прежней');
  assert.equal(g.y1, leaf.y1 + 109, 'низ остался прежним');
  assert.equal(g.y2, leaf.y2 - 109, 'верх остался прежним');
});

test('геометрия: общий отступ не перебивает свою сторону', () => {
  setConstructive({ sashGlassInset: 30, sashGlassInsetTop: -5 });
  assert.equal(PROFILE_WIDTHS.sashGlassInsetTop, -5, 'своя сторона осталась');
  assert.equal(PROFILE_WIDTHS.sashGlassInsetBottom, 30, 'остальные взяли общий');
  const s = schemaWithSash();
  const leaf = buildGeometry(s).contours.find((c) => c.kind === 5);
  const g = buildGeometry(s).glasses.find((x) => x.kind === 5);
  assert.equal(g.y2, leaf.y2 + 5, 'верх с минусом');
  assert.equal(g.x1, leaf.x1 + 30, 'лево по общему');
});

test('спецификация: площадь стекла считается по сторонам отдельно', () => {
  const s = schemaWithSash();
  const base = glazingLine(s);
  assert.equal(base.line.qty, 0.941, 'по умолчанию все стороны 109: 970×970');

  setConstructive({
    sashGlassInsetTop: 20, sashGlassInsetBottom: 30,
    sashGlassInsetRight: 40, sashGlassInsetLeft: -10,
  });
  const own = glazingLine(s);
  // Створка 1188×1188: ширина 1188 +10 −40 = 1158, высота 1188 −30 −20 = 1138.
  assert.equal(own.line.qty, 1.318, '1158×1138 = 1,318 м²');
  assert.ok(own.line.sum > base.line.sum, 'сумма выросла вместе с площадью');
  // Элемент спецификации (правила материалов) меряет ту же площадь.
  const els = collectSpecElements(buildGeometry(s), { hardware: [] }, s)
    .filter((e) => e.elm_type === 'Заполнение');
  const el = els.find((e) => e.measure && e.measure.areaM2);
  assert.ok(Math.abs(el.measure.areaM2 - 1.317804) < 1e-6, 'площадь элемента — 1158×1138');
});

test('база: отступы сторон сохраняются и читаются обратно по отдельности', () => {
  const db = openDatabase(':memory:');
  try {
    const sid = defaultSystemId(db);
    saveConstructive(db, sid, {
      values: {
        sashGlassInset: 68,
        sashGlassInsetTop: -12, sashGlassInsetBottom: 20,
        sashGlassInsetRight: 0, sashGlassInsetLeft: 45,
      },
    });
    resetConstructive();
    applyConstructiveFromDb(db, undefined, sid);
    assert.equal(PROFILE_WIDTHS.sashGlassInsetTop, -12);
    assert.equal(PROFILE_WIDTHS.sashGlassInsetBottom, 20);
    assert.equal(PROFILE_WIDTHS.sashGlassInsetRight, 0);
    assert.equal(PROFILE_WIDTHS.sashGlassInsetLeft, 45);
    const s = schemaWithSash();
    const leaf = buildGeometry(s).contours.find((c) => c.kind === 5);
    const g = buildGeometry(s).glasses.find((x) => x.kind === 5);
    assert.equal(g.x1, leaf.x1 + 45, 'лево 45');
    assert.equal(g.x2, leaf.x2, 'право 0 — стекло вровень');
    assert.equal(g.y1, leaf.y1 + 20, 'низ 20');
    assert.equal(g.y2, leaf.y2 + 12, 'верх −12');
  } finally {
    db.close();
    resetConstructive();
  }
});

test('интерфейс: четыре поля отступа стекла в створке — Верх, Низ, Справа, Лево', () => {
  assert.ok(APP.includes("sashGlassInsetTop: 'Отступ стекла в створке: Верх, мм (можно <0)'"), 'поле «Верх»');
  assert.ok(APP.includes("sashGlassInsetBottom: 'Отступ стекла в створке: Низ, мм (можно <0)'"), 'поле «Низ»');
  assert.ok(APP.includes("sashGlassInsetRight: 'Отступ стекла в створке: Справа, мм (можно <0)'"), 'поле «Справа»');
  assert.ok(APP.includes("sashGlassInsetLeft: 'Отступ стекла в створке: Лево, мм (можно <0)'"), 'поле «Лево»');
  const group = APP.slice(APP.indexOf("{ key: 'glazing'"), APP.indexOf("},", APP.indexOf("{ key: 'glazing'")));
  for (const key of ['sashGlassInsetTop', 'sashGlassInsetBottom', 'sashGlassInsetRight', 'sashGlassInsetLeft']) {
    assert.ok(group.includes(`'${key}'`), `поле ${key} в разделе «Заполнение»`);
  }
  // Старый общий ключ в панель не выводится: иначе было бы два способа
  // задать один и тот же размер.
  assert.match(APP, /HIDDEN_CONSTRUCTIVE_KEYS = new Set\(\['sashGlassInset'\]\)/);
  assert.doesNotMatch(group, /'sashGlassInset'/, 'общий ключ не попал в раздел');
});

test('интерфейс: подсказки объясняют стороны и минус', () => {
  for (const key of ['sashGlassInsetTop', 'sashGlassInsetBottom', 'sashGlassInsetRight', 'sashGlassInsetLeft']) {
    const at = APP.indexOf(`${key}: 'Отступ стекла от `);
    assert.ok(at > 0, `подсказка ${key}`);
    const hint = APP.slice(at, at + 260);
    assert.match(hint, /Отрицательное значение/, `подсказка ${key} про минус`);
    assert.match(hint, /отдельно от остальных/, `подсказка ${key} про отдельную сторону`);
  }
});
