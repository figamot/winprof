/**
 * Нулевая ширина профиля — «этого элемента нет».
 *
 * В конструктиве ширины профилей рамы, створки, импоста и штапика можно
 * задать нулём. Ноль означает отсутствие детали: её полосы не рисуются, она
 * не находится хит-тестом, а её материал (и сопутствующие материалы из
 * спецификации элемента) не попадают в спецификацию изделия.
 *
 * Полости при этом не перестраиваются: у импоста нулевой ширины остаётся
 * деление ряда — так устроено «Безрамное остекление», — а у рамы проём
 * становится равным габариту изделия.
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  createSchema, splitContour, toggleSash, buildGeometry,
  setConstructive, resetConstructive, CONSTRUCTIVE_DEFAULTS, PROFILE_WIDTHS, sideWidths,
} from '../src/core/schemaBuilder.js';
import { adaptGeometry } from '../src/app/server.js';
import { buildSpecification } from '../src/core/specification.js';
import { planDimensions } from '../public/schemaRender.js';
import { attachmentsBounds } from '../src/core/schemaBuilder.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP = readFileSync(join(__dirname, '..', 'public', 'app.js'), 'utf8');

const BASE = { frame: 66, sash: 81, impost: 80, shtapik: 40 };

const catalog = {
  profiles: {
    frame: { id: 'frame', name: 'Профиль рамы', article: 'F', pricePerMeter: 1000 },
    sash: { id: 'sash', name: 'Профиль створки', article: 'S', pricePerMeter: 1200 },
    mullion: { id: 'mullion', name: 'Импост', article: 'M', pricePerMeter: 1100 },
    bead: { id: 'bead', name: 'Штапик', article: 'B', pricePerMeter: 500 },
  },
  hardware: {},
  glazing: { 'std-2': { id: 'std-2', name: 'СПД 2', article: 'SPD2', pricePerM2: 100000, weightPerM2: 30 } },
};

beforeEach(() => {
  resetConstructive();
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS, ...BASE });
});
afterEach(() => {
  resetConstructive();
});

/** Окно с вертикальным импостом: слева створка, справа глухая полость. */
function windowSchema() {
  const s = createSchema(1400, 1400);
  splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
  toggleSash(s, 2);
  s.defaultMaterials = {
    frame: 'frame', sash: 'sash', mullion: 'mullion', shtapik: 'bead', glazing: 'std-2',
  };
  return s;
}

function specOf(schema, widths = null) {
  resetConstructive();
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS, ...BASE, ...(widths || {}) });
  const geo = buildGeometry(schema);
  const a = adaptGeometry(geo, schema);
  const spec = buildSpecification(a, catalog, {});
  return { geo, a, spec, names: spec.lines.map((l) => l.name) };
}

// ─── Рама ────────────────────────────────────────────────────────────

test('рама: ширина 0 убирает полосы рамы и её материал', () => {
  const base = specOf(windowSchema());
  assert.ok(base.names.includes('Профиль рамы'), 'в базе рама посчитана');
  assert.equal(base.a.frame.perimeter, 5600, 'периметр 4×1400');

  const { geo, a, names } = specOf(windowSchema(), { frame: 0 });
  const frame = geo.profiles.filter((p) => p.elm_type === 'Рама');
  assert.equal(frame.length, 4, 'профили рамы в геометрии есть');
  assert.ok(frame.every((p) => p._removed), 'все полосы рамы отсутствуют');
  assert.equal(a.frame.perimeter, 0, 'периметр рамы нулевой');
  assert.ok(!names.includes('Профиль рамы'), 'строки материала рамы нет');
  // Остальные детали не тронуты.
  assert.ok(names.includes('Импост'), 'импост остался');
  assert.ok(names.includes('Штапик'), 'штапик остался');
  assert.ok(names.includes('СПД 2'), 'заполнение осталось');
});

test('рама: своя ширина стороны важнее нулевой общей', () => {
  const { geo, a, names } = specOf(windowSchema(), { frame: 0, frameLeft: 20 });
  const alive = geo.profiles.filter((p) => p.elm_type === 'Рама' && !p._removed);
  assert.equal(alive.length, 1, 'жива только сторона со своей шириной');
  assert.equal(alive[0].pos, 'Лев', 'это левая сторона');
  assert.equal(a.frame.perimeter, 1400, 'в периметре только она');
  assert.ok(names.includes('Профиль рамы'), 'материал рамы остался для живой стороны');
});

// ─── Свои ширины сторон ──────────────────────────────────────────────

test('сторона: пусто — как общая, ноль — стороны нет', () => {
  // По умолчанию сторона не задана — берёт общую ширину.
  assert.deepEqual(sideWidths('frame'), { left: 66, top: 66, right: 66, bottom: 66 });
  assert.deepEqual(sideWidths('sash'), { left: 81, top: 81, right: 81, bottom: 81 });
  assert.equal(CONSTRUCTIVE_DEFAULTS.frameLeft, null, 'по умолчанию — «как общая»');
  assert.equal(CONSTRUCTIVE_DEFAULTS.sashLeft, null);

  // Явный ноль — этой стороны нет, остальные остаются общими.
  setConstructive({ frameLeft: 0, sashTop: 0 });
  assert.deepEqual(sideWidths('frame'), { left: 0, top: 66, right: 66, bottom: 66 });
  assert.deepEqual(sideWidths('sash'), { left: 81, top: 0, right: 81, bottom: 81 });

  // Пустое значение (null) возвращает «как общая» — это не ноль.
  setConstructive({ frameLeft: null, sashTop: '' });
  assert.deepEqual(sideWidths('frame'), { left: 66, top: 66, right: 66, bottom: 66 });
  assert.deepEqual(sideWidths('sash'), { left: 81, top: 81, right: 81, bottom: 81 });
});

test('сторона: ноль убирает её полосу и её долю материалов', () => {
  const s = windowSchema();
  resetConstructive();
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS, ...BASE, frameLeft: 0, sashBottom: 0 });
  const geo = buildGeometry(s);
  const frame = geo.profiles.filter((p) => p.elm_type === 'Рама');
  const sash = geo.profiles.filter((p) => p.elm_type === 'Створка');
  assert.ok(frame.find((p) => p.pos === 'Лев')._removed, 'левая сторона рамы отсутствует');
  assert.ok(frame.filter((p) => p.pos !== 'Лев').every((p) => !p._removed), 'остальные стороны рамы целы');
  assert.ok(sash.find((p) => p.pos === 'Низ')._removed, 'нижняя сторона створки отсутствует');
  assert.ok(sash.filter((p) => p.pos !== 'Низ').every((p) => !p._removed), 'остальные стороны створки целы');
  // Материалы считаются по живым сторонам: периметр рамы меньше полного.
  const a = adaptGeometry(geo, s);
  assert.ok(a.frame.perimeter > 0 && a.frame.perimeter < 5600, 'периметр рамы меньше полного');
  // Накладка отсутствующей стороны рамы тоже скрыта.
  const frameOnlayLeft = geo.onlays.find((o) => o.kind === 'frame' && o.pos === 'Лев');
  assert.ok(frameOnlayLeft && frameOnlayLeft._removed, 'накладка левой стороны скрыта');
});

// ─── Створка ─────────────────────────────────────────────────────────

test('створка: ширина 0 убирает профиль створки и его материал', () => {
  const base = specOf(windowSchema());
  assert.ok(base.names.includes('Профиль створки'), 'в базе профиль створки есть');

  const { geo, a, names } = specOf(windowSchema(), { sash: 0 });
  const sash = geo.profiles.filter((p) => p.elm_type === 'Створка');
  assert.equal(sash.length, 4, 'профили створки в геометрии есть');
  assert.ok(sash.every((p) => p._removed), 'все полосы створки отсутствуют');
  assert.ok(a.panels.filter((p) => p.isSash).every((p) => p.sashProfileMm === 0),
    'расход профиля створки нулевой');
  assert.ok(!names.includes('Профиль створки'), 'строки материала створки нет');
  assert.ok(names.includes('Профиль рамы'), 'рама осталась');
});

test('створка: своя ширина стороны остаётся, если общая нулевая', () => {
  const { geo, names } = specOf(windowSchema(), { sash: 0, sashTop: 81 });
  const alive = geo.profiles.filter((p) => p.elm_type === 'Створка' && !p._removed);
  assert.equal(alive.length, 1, 'жива одна сторона');
  assert.equal(alive[0].pos, 'Верх');
  assert.ok(names.includes('Профиль створки'), 'материал профиля створки остался');
});

test('сторона створки 0: размер створки по этой стороне — по заполнению', () => {
  // Профиля на стороне нет, поэтому габарит створки там задаёт стекло:
  // край створки подтягивается к краю заполнения, пустой полосы не остаётся.
  const at = (widths) => {
    const s = windowSchema();
    resetConstructive();
    setConstructive({ ...CONSTRUCTIVE_DEFAULTS, ...BASE, ...widths });
    const geo = buildGeometry(s);
    const leaf = geo.contours.find((c) => c.kind === 5);
    const glass = geo.glasses.find((g) => g.kind === 5);
    return { leaf, glass, s };
  };

  const base = at({});
  const trim = (r) => [Math.round(r.x1), Math.round(r.y1), Math.round(r.x2), Math.round(r.y2)];
  // База: створка шире стекла на отступы стекла с обеих сторон.
  assert.ok(base.leaf.x2 - base.leaf.x1 > base.glass.w, 'в базе створка шире стекла');

  // Левая сторона без профиля: левый край створки — по краю стекла.
  const left = at({ sashLeft: 0 });
  assert.equal(Math.round(left.leaf.x1), Math.round(left.glass.x1), 'левый край створки — по стеклу');
  assert.equal(Math.round(left.leaf.x2), Math.round(base.leaf.x2), 'правый край не изменился');
  assert.equal(Math.round(left.glass.w), Math.round(base.glass.w), 'стекло не изменилось');

  // Обе боковые стороны без профиля: ширина створки равна ширине заполнения.
  const both = at({ sashLeft: 0, sashRight: 0 });
  assert.equal(Math.round(both.leaf.x2 - both.leaf.x1), Math.round(both.glass.w),
    'ширина створки — по ширине заполнения');
  // Верх и низ без профиля: высота створки равна высоте заполнения.
  const tb = at({ sashTop: 0, sashBottom: 0 });
  assert.equal(Math.round(tb.leaf.y2 - tb.leaf.y1), Math.round(tb.glass.h),
    'высота створки — по высоте заполнения');
  // Все стороны без профиля: створка совпадает с заполнением.
  const all = at({ sashLeft: 0, sashRight: 0, sashTop: 0, sashBottom: 0 });
  assert.deepEqual(trim(all.leaf), trim(all.glass), 'створка совпадает со стеклом');

  // Размер створки в расчёте берётся из того же листа.
  const a = adaptGeometry(buildGeometry(all.s), all.s);
  const panel = a.panels.find((p) => p.isSash);
  assert.equal(Math.round(panel.sashWidth), Math.round(panel.glazingWidth), 'sashWidth — по стеклу');
  assert.equal(Math.round(panel.sashHeight), Math.round(panel.glazingHeight), 'sashHeight — по стеклу');
  assert.equal(Math.round(panel.sashProfileMm), 0, 'профиля створки нет');
});

test('сторона створки 0: отступы стекла по сторонам продолжают работать', () => {
  // Отступ задаёт, где проходит край стекла; край створки без профиля встаёт
  // по нему. Поэтому и при нулевой стороне отступ стекла должен менять
  // картинку, а не игнорироваться.
  const at = (widths) => {
    const s = windowSchema();
    resetConstructive();
    setConstructive({ ...CONSTRUCTIVE_DEFAULTS, ...BASE, ...widths });
    const geo = buildGeometry(s);
    const leaf = geo.contours.find((c) => c.kind === 5);
    const glass = geo.glasses.find((g) => g.kind === 5);
    return { leaf, glass };
  };

  // Обычная ширина стороны: отступ двигает только стекло.
  const normal1 = at({ sashGlassInsetLeft: 10 });
  const normal2 = at({ sashGlassInsetLeft: 120 });
  assert.equal(Math.round(normal1.glass.x1), Math.round(normal1.leaf.x1 + 10), 'отступ 10 — стекло у края');
  assert.equal(Math.round(normal2.glass.x1), Math.round(normal2.leaf.x1 + 120), 'отступ 120 — стекло глубже');
  assert.equal(Math.round(normal1.leaf.x1), Math.round(normal2.leaf.x1), 'створка с профилем не двигается');

  // Сторона без профиля: отступ двигает край стекла, а за ним — край створки.
  const zero10 = at({ sashLeft: 0, sashGlassInsetLeft: 10 });
  const zero120 = at({ sashLeft: 0, sashGlassInsetLeft: 120 });
  assert.equal(Math.round(zero10.glass.x1), Math.round(zero10.leaf.x1), 'стекло и створка по отступу 10');
  assert.equal(Math.round(zero120.glass.x1), Math.round(zero120.leaf.x1), 'стекло и створка по отступу 120');
  assert.ok(Math.abs(zero120.glass.x1 - zero10.glass.x1) > 100, 'разные отступы дают разные края');
  // Когда без профиля обе боковые стороны — ширина створки равна ширине стекла.
  const both10 = at({ sashLeft: 0, sashRight: 0, sashGlassInsetLeft: 10 });
  assert.equal(Math.round(both10.glass.w), Math.round(both10.leaf.x2 - both10.leaf.x1),
    'ширина створки равна ширине стекла при нулевых боковых сторонах');

  // То же для верхней стороны.
  const top10 = at({ sashTop: 0, sashGlassInsetTop: 10 });
  const top40 = at({ sashTop: 0, sashGlassInsetTop: 40 });
  assert.equal(Math.round(top10.glass.y2), Math.round(top10.leaf.y2), 'верх: стекло по краю створки');
  assert.ok(Math.abs(top40.glass.y2 - top10.glass.y2) > 20, 'верх: отступ меняет край');
});

test('размерные линии: размер по заполнению не вытесняет габарит', () => {
  // Габаритная линия всегда остаётся последней (внешней), а размер
  // заполнения встаёт между ней и эскизом.
  const s = windowSchema();
  resetConstructive();
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS, ...BASE, sashLeft: 0, sashRight: 0, sashTop: 0, sashBottom: 0 });
  const geo = buildGeometry(s);
  const p = planDimensions({ W: 1400, H: 1400, geo, bnd: attachmentsBounds(s) });
  const width = p.hDims.find((d) => d.kind === 'width');
  const fillW = p.hDims.find((d) => d.kind === 'fill-width');
  const height = p.vDims.find((d) => d.kind === 'height');
  const fillH = p.vDims.find((d) => d.kind === 'fill-height');
  assert.ok(fillW && fillH, 'размеры заполнения есть');
  assert.ok(width.level > fillW.level, 'габарит по ширине дальше размера заполнения');
  assert.ok(height.level > fillH.level, 'габарит по высоте дальше размера заполнения');
  assert.equal(width.level, Math.max(...p.hDims.map((d) => d.level)), 'габарит по ширине — последний');
  assert.equal(height.level, Math.max(...p.vDims.map((d) => d.level)), 'габарит по высоте — последний');
});

test('размерные линии: при нулевой стороне размер идёт по заполнению', () => {
  // Створка без профиля по стороне меряется заполнением: снизу — ширина
  // стекла, сбоку — его высота. При обычных ширинах таких размеров нет.
  const at = (widths) => {
    const s = windowSchema();
    resetConstructive();
    setConstructive({ ...CONSTRUCTIVE_DEFAULTS, ...BASE, ...widths });
    const geo = buildGeometry(s);
    const p = planDimensions({ W: 1400, H: 1400, geo, bnd: attachmentsBounds(s) });
    const glass = geo.glasses.find((g) => g.kind === 5);
    return { p, glass, geo };
  };

  const both = at({ sashLeft: 0, sashRight: 0, sashTop: 0, sashBottom: 0 });
  const fw = both.p.hDims.filter((d) => d.kind === 'fill-width');
  const fh = both.p.vDims.filter((d) => d.kind === 'fill-height');
  assert.equal(fw.length, 1, 'снизу один размер по ширине заполнения');
  assert.equal(fh.length, 1, 'сбоку один размер по высоте заполнения');
  assert.equal(fw[0].label, String(Math.round(both.glass.w)), 'ширина — по стеклу');
  assert.equal(fh[0].label, String(Math.round(both.glass.h)), 'высота — по стеклу');
  assert.equal(fw[0].readOnly, true, 'размер справочный — правится настройками');
  assert.equal(fh[0].readOnly, true);

  const base = at({});
  assert.equal(base.p.hDims.filter((d) => d.kind === 'fill-width').length, 0, 'без нулевых сторон размера нет');
  assert.equal(base.p.vDims.filter((d) => d.kind === 'fill-height').length, 0);

  // Только боковые стороны нулевые — снизу появляется ширина заполнения.
  const leftOnly = at({ sashLeft: 0 });
  assert.equal(leftOnly.p.hDims.filter((d) => d.kind === 'fill-width').length, 1);
  assert.equal(leftOnly.p.vDims.filter((d) => d.kind === 'fill-height').length, 0);
});

// ─── Импост ──────────────────────────────────────────────────────────

test('импост: ширина 0 убирает импост из спецификации, но деление остаётся', () => {
  const base = specOf(windowSchema());
  assert.ok(base.names.includes('Импост'), 'в базе импост есть');
  assert.equal(base.a.mullions.length, 1);

  const { geo, a, names } = specOf(windowSchema(), { impost: 0 });
  assert.ok(geo.imposts.every((im) => im._removed), 'импост отсутствует');
  assert.equal(a.mullions.length, 0, 'в расчёте импоста нет');
  assert.ok(!names.includes('Импост'), 'строки материала импоста нет');
  // Деление ряда сохраняется: две полости — два заполнения.
  assert.equal(a.panels.length, 2, 'полостей по-прежнему две');
  assert.equal(names.filter((n) => n === 'СПД 2').length, 2, 'заполнения обеих полостей');
});

test('импост: накладка импоста уходит вместе с ним', () => {
  const { geo } = specOf(windowSchema(), { impost: 0 });
  const impostOnlays = geo.onlays.filter((o) => o.kind === 'impost');
  assert.ok(impostOnlays.length > 0, 'накладки импоста строятся');
  assert.ok(impostOnlays.every((o) => o._removed), 'они тоже отсутствуют');
});

// ─── Штапик ──────────────────────────────────────────────────────────

test('штапик: ширина 0 убирает штапик и его материал', () => {
  const base = specOf(windowSchema());
  assert.ok(base.names.includes('Штапик'), 'в базе штапик есть');
  assert.ok(base.a.bead.lenMm > 0);

  const { geo, a, names } = specOf(windowSchema(), { shtapik: 0 });
  assert.ok(geo.shtapik.every((x) => x._removed), 'полосы штапика отсутствуют');
  assert.equal(a.bead.lenMm, 0, 'длина штапика нулевая');
  assert.ok(!names.includes('Штапик'), 'строки материала штапика нет');
  assert.ok(names.includes('Профиль рамы'), 'остальные детали на месте');
});

test('рама и створка: накладки отсутствующего профиля тоже скрываются', () => {
  // Полоса алюминия принадлежит своему профилю: рама нулевой ширины не
  // должна оставлять накладку (и её материал) висеть на эскизе.
  const frame0 = specOf(windowSchema(), { frame: 0 }).geo;
  const frameOnlays = frame0.onlays.filter((o) => o.kind === 'frame');
  assert.ok(frameOnlays.length > 0, 'накладки рамы строятся');
  assert.ok(frameOnlays.every((o) => o._removed), 'все накладки рамы отсутствуют');
  assert.ok(frame0.onlays.filter((o) => o.kind === 'sash').every((o) => !o._removed),
    'накладки створки не тронуты');

  const sash0 = specOf(windowSchema(), { sash: 0 }).geo;
  const sashOnlays = sash0.onlays.filter((o) => o.kind === 'sash');
  assert.ok(sashOnlays.length > 0, 'накладки створки строятся');
  assert.ok(sashOnlays.every((o) => o._removed), 'все накладки створки отсутствуют');
  assert.ok(sash0.onlays.filter((o) => o.kind === 'frame').every((o) => !o._removed),
    'накладки рамы не тронуты');
});

// ─── Совместно и хит-тесты ───────────────────────────────────────────

test('нулевые ширины: геометрия остаётся согласованной', () => {
  const s = windowSchema();
  resetConstructive();
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS, frame: 0, sash: 0, impost: 0, shtapik: 0 });
  const geo = buildGeometry(s);
  assert.ok(geo.contours.length >= 2, 'полости на месте');
  assert.ok(geo.glasses.length >= 2, 'стёкла на месте');
  assert.ok(geo.profiles.every((p) => p._removed), 'профилей нет');
  assert.ok(geo.imposts.every((im) => im._removed), 'импостов нет');
  assert.ok(geo.shtapik.every((sh) => sh._removed), 'штапика нет');
});

test('интерфейс: подсказки объясняют, что 0 убирает элемент и материал', () => {
  for (const key of ['frame', 'sash', 'shtapik']) {
    const at = APP.indexOf(`${key}: 'Ширина`);
    assert.ok(at > 0, `подсказка для ${key}`);
    const hint = APP.slice(at, at + 400);
    assert.match(hint, /Ноль —/, `${key}: сказано про ноль`);
    assert.match(hint, /не входит в спецификацию/, `${key}: сказано про спецификацию`);
  }
  const side = APP.indexOf("frameLeft: 'Своя ширина профиля рамы");
  assert.ok(side > 0, 'подсказка стороны');
  const sideHint = APP.slice(side, side + 400);
  assert.match(sideHint, /Пусто — общая ширина/, 'сторона: пусто — общая');
  assert.match(sideHint, /0 — этой стороны нет/, 'сторона: ноль убирает сторону');
  const imp = APP.indexOf("impost: 'Ширина профиля импоста");
  assert.ok(imp > 0);
  const hint = APP.slice(imp, imp + 500);
  assert.match(hint, /Ноль — импоста нет/, 'импост: сказано про ноль');
  assert.match(hint, /деление ряда при этом остаётся/, 'импост: деление остаётся');
});

test('движок: признак отсутствия — тот же, что у удаления', () => {
  // Рендерер и хит-тесты уже пропускают `_removed`, поэтому нулевая ширина
  // не требует отдельной ветки отрисовки.
  const s = windowSchema();
  resetConstructive();
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS, ...BASE, frame: 0 });
  const geo = buildGeometry(s);
  assert.ok(geo.profiles.filter((p) => p.elm_type === 'Рама').every((p) => p._removed === true));
  assert.equal(PROFILE_WIDTHS.frame, 0, 'ширина нулевая');
  resetConstructive();
  assert.equal(PROFILE_WIDTHS.frame, CONSTRUCTIVE_DEFAULTS.frame, 'сброс возвращает ширину');
});