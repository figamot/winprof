/**
 * Свои размеры элементов: длина заготовки на каждый элемент.
 *
 * В «Конструктиве» можно назначить свою длину каждому элементу изделия —
 * «Рама Прав», «Рама Верх», створке, импосту, штапику, накладке, добору.
 * Своя длина хранится в схеме изделия (`schema.elementSizes`, мм) по
 * устойчивому ключу элемента и подменяет `len` перед расчётом спецификации.
 * Геометрия и эскиз не меняются: это размер заготовки, как и обрезка по углу.
 */

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  createSchema, toggleSash, splitContour, buildGeometry, addAttachment,
  setConstructive, CONSTRUCTIVE_DEFAULTS,
} from '../src/core/schemaBuilder.js';
import { adaptGeometry } from '../src/app/server.js';
import { buildSpecification } from '../src/core/specification.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const APP = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
const HTML = readFileSync(join(ROOT, 'public', 'index.html'), 'utf8');
const CSS = readFileSync(join(ROOT, 'public', 'style.css'), 'utf8');
const CORE = readFileSync(join(ROOT, 'src', 'core', 'schemaBuilder.js'), 'utf8');
const PUBLIC_CORE = readFileSync(join(ROOT, 'public', 'schemaBuilder.js'), 'utf8');
const SERVER = readFileSync(join(ROOT, 'src', 'app', 'server.js'), 'utf8');
const SPEC = readFileSync(join(ROOT, 'src', 'core', 'specification.js'), 'utf8');

beforeEach(() => {
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS });
});

/** Каталог-минимум: цены одинаковые, чтобы количество читалось прямо из qty. */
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

function profile(geo, type, pos) {
  return geo.profiles.find((p) => p.elm_type === type && p.pos === pos);
}

function line(spec, article) {
  return spec.lines.find((l) => l.article === article);
}

// ─── Геометрия ────────────────────────────────────────────────────────

test('геометрия: своя длина рамы и створки', () => {
  const s = createSchema(1400, 1400);
  toggleSash(s, 1);
  splitContour(s, 1, 'v', 700);
  const base = buildGeometry(s);
  const frameRight = profile(base, 'Рама', 'Прав');
  const sashTop = profile(base, 'Створка', 'Верх');
  assert.ok(frameRight && sashTop, 'есть Рама Прав и Створка Верх');

  s.elementSizes = { [frameRight._key]: 1500, [sashTop._key]: 500 };
  const g = buildGeometry(s);
  const fr = g.profiles.find((p) => p._key === frameRight._key);
  const st = g.profiles.find((p) => p._key === sashTop._key);

  assert.equal(fr.len, 1.5, 'Рама Прав — 1500 мм');
  assert.equal(fr.lenDefault, frameRight.len, 'помнит расчётную длину');
  assert.equal(fr.customLen, true, 'помечена как своя');
  assert.equal(st.len, 0.5, 'Створка Верх — 500 мм');
  // Размер заготовки, а не форма: координаты и число контуров прежние.
  assert.equal(fr.x1, frameRight.x1);
  assert.equal(fr.y1, frameRight.y1);
  assert.equal(st.x1, sashTop.x1);
  assert.equal(g.contours.length, base.contours.length);
});

test('геометрия: своя длина импоста не меняет его торцы и координаты схемы', () => {
  const s = createSchema(1400, 1400);
  splitContour(s, 1, 'v', 700);
  const base = buildGeometry(s);
  const imp = base.imposts[0];
  const span = Math.abs(imp.y2 - imp.y1);

  s.elementSizes = { [imp._key]: 900 };
  const g = buildGeometry(s);
  const custom = g.imposts[0];

  assert.equal(custom.len, 0.9, 'импост 900 мм');
  assert.equal(custom.customLen, true);
  assert.equal(Math.round(custom.lenDefault * 1000), Math.round(imp.len * 1000),
    'расчётная длина сохранена');
  assert.equal(Math.abs(custom.y2 - custom.y1), span, 'торцы остались на месте');

  const coord = s.coordinates.find((c) => c.elm_type === 'Импост');
  assert.equal(coord.customLen, undefined, 'сохранённые координаты не помечены своей длиной');
  assert.equal(Math.round(coord.len * 1000), Math.round(imp.len * 1000),
    'в координатах схемы осталась расчётная длина');
});

test('геометрия: накладка и добор тоже получают свою длину', () => {
  const s = createSchema(1400, 1400);
  addAttachment(s, { kind: 'dobor', side: 'Прав', nom: 'x', height: 100 });
  const base = buildGeometry(s);
  const onlay = base.onlays.find((o) => o.kind === 'frame' && o.pos === 'Верх');
  const at = base.attachments[0];
  assert.ok(onlay && at, 'есть накладка рамы и добор');

  s.elementSizes = { [onlay._key]: 1200, [at._key]: 1500 };
  const g = buildGeometry(s);
  const o2 = g.onlays.find((o) => o._key === onlay._key);
  const a2 = g.attachments[0];

  assert.equal(o2.len, 1.2, 'накладка 1200 мм');
  assert.equal(o2.customLen, true);
  assert.equal(o2.lenDefault, onlay.len);
  assert.equal(a2.len, 1.5, 'добор 1500 мм');
  assert.equal(a2.customLen, true);
  assert.equal(a2.lenDefault, at.len);
});

test('геометрия: нулевые, отрицательные, нечисловые и чужие ключи не действуют', () => {
  const s = createSchema(1400, 1400);
  const base = buildGeometry(s);
  const left = profile(base, 'Рама', 'Лев');
  const top = profile(base, 'Рама', 'Верх');
  const right = profile(base, 'Рама', 'Прав');
  const bottom = profile(base, 'Рама', 'Низ');

  s.elementSizes = {
    [left._key]: 0,
    [top._key]: -5,
    [right._key]: 'abc',
    'profile:99999': 5000,
  };
  const g = buildGeometry(s);
  for (const pos of ['Лев', 'Верх', 'Прав', 'Низ']) {
    const p = profile(g, 'Рама', pos);
    assert.equal(p.customLen, undefined, `${pos}: подмена не применилась`);
    assert.equal(p.len, profile(base, 'Рама', pos).len, `${pos}: длина по расчёту`);
  }

  // Сброс: убрали свои размеры — длины снова расчётные.
  s.elementSizes = { [bottom._key]: 1600 };
  assert.equal(profile(buildGeometry(s), 'Рама', 'Низ').len, 1.6);
  delete s.elementSizes;
  const reset = buildGeometry(s);
  assert.equal(profile(reset, 'Рама', 'Низ').len, bottom.len, 'после сброса — по расчёту');
  assert.equal(profile(reset, 'Рама', 'Низ').customLen, undefined);
});

// ─── Спецификация ─────────────────────────────────────────────────────

test('спецификация: своя длина меняет расход рамы, импоста и штапика', () => {
  const s = createSchema(1400, 1400);
  splitContour(s, 1, 'v', 700);
  const base = buildGeometry(s);
  const baseGeom = adaptGeometry(base, s);
  const baseSpec = buildSpecification(baseGeom, catalog(), { materialByPart: {} });

  const frameRight = profile(base, 'Рама', 'Прав');
  const imp = base.imposts[0];
  const sh = base.shtapik[0];
  assert.ok(frameRight && imp && sh, 'есть рама, импост и штапик');

  // Рама Прав: 1400 → 1500 (+100 мм); импост: 900 мм; штапик: +100 мм.
  s.elementSizes = {
    [frameRight._key]: 1500,
    [imp._key]: 900,
    [sh._key]: Math.round((sh.len + 0.1) * 1000),
  };
  const g = buildGeometry(s);
  const geom = adaptGeometry(g, s);
  const spec = buildSpecification(geom, catalog(), { materialByPart: {} });

  // Рама: четыре стороны по 1400 = 5.6 м; одна сторона стала 1500 → 5.7 м.
  assert.ok(Math.abs(line(spec, 'FR').qty - (line(baseSpec, 'FR').qty + 0.1)) < 1e-9,
    'расход профиля рамы вырос на 0,1 м');
  // Импост: в спецификацию идёт своя длина 900 мм, а не расстояние между торцами.
  assert.equal(geom.mullions[0].length, 900, 'длина импоста в геометрии для сметы');
  assert.ok(Math.abs(line(spec, 'MU').qty - 0.9) < 1e-9, 'импост — 0,9 м');
  // Штапик: строка считается по периметру заполнений, своя длина — поправкой.
  assert.ok(Math.abs(geom.beadExtraMm - 100) < 1e-6, 'поправка штапика +100 мм');
  assert.ok(Math.abs(line(spec, 'BE').qty - (line(baseSpec, 'BE').qty + 0.1)) < 1e-9,
    'расход штапика вырос на 0,1 м');

  // Без своих размеров поправки нет — прежнее поведение не изменилось.
  assert.equal(baseGeom.beadExtraMm, 0);
  delete s.elementSizes;
  const plain = adaptGeometry(buildGeometry(s), s);
  assert.equal(plain.beadExtraMm, 0);
});

test('спецификация: своя длина створки меняет расход профиля створок', () => {
  const s = createSchema(1400, 1400);
  toggleSash(s, 1);
  const base = buildGeometry(s);
  const baseSpec = buildSpecification(adaptGeometry(base, s), catalog(), { materialByPart: {} });
  const sashTop = profile(base, 'Створка', 'Верх');
  assert.ok(sashTop, 'есть Створка Верх');

  s.elementSizes = { [sashTop._key]: 800 };
  const geom = adaptGeometry(buildGeometry(s), s);
  const spec = buildSpecification(geom, catalog(), { materialByPart: {} });
  const deltaMm = 800 - Math.round(sashTop.len * 1000);
  const expected = line(baseSpec, 'SA').qty + deltaMm / 1000;
  assert.ok(Math.abs(line(spec, 'SA').qty - expected) < 1e-9,
    'расход створки изменился ровно на разницу своей и расчётной длины');
  const sashPanel = geom.panels.find((p) => p.isSash);
  assert.equal(sashPanel.sashProfileMm, Math.round(baseSpec.lines.find((l) => l.article === 'SA').qty * 1000) + deltaMm,
    'в панели створки — своя сумма длин её профилей');
});

// ─── Интерфейс ────────────────────────────────────────────────────────

test('интерфейс: кнопка «Размеры» в заголовке конструктива', () => {
  const panel = HTML.slice(HTML.indexOf('id="constructive-panel"'), HTML.indexOf('id="visual-settings"'));
  assert.match(panel, /id="btn-element-sizes"/, 'кнопка есть в панели');
  assert.match(panel, /✎ Размеры/, 'подпись кнопки');
  const handler = APP.slice(APP.indexOf("'#btn-element-sizes'"));
  assert.match(handler.slice(0, 400), /e\.preventDefault\(\)/, 'не сворачивает панель');
  assert.match(handler.slice(0, 400), /e\.stopPropagation\(\)/, 'клик не доходит до summary');
  assert.match(handler.slice(0, 400), /openElementSizes\(\)/, 'открывает окно');
});

test('интерфейс: список элементов строится по геометрии изделия', () => {
  const fn = APP.slice(APP.indexOf('function elementSizeGroups('), APP.indexOf('function openElementSizes('));
  assert.match(fn, /buildGeometry\(schema\)/, 'берёт элементы из геометрии, а не из списка констант');
  assert.match(fn, /schema\.elementSizes/, 'читает назначенные размеры');
  assert.match(fn, /Рама \$\{p\.pos/, 'строки «Рама Прав», «Рама Верх» и т. д.');
  assert.match(fn, /Створка \$\{p\.pos/, 'строки створок');
  assert.match(fn, /'Импост'/, 'импосты');
  assert.match(fn, /'Штапик'/, 'штапик');
  assert.match(fn, /'Накладки'/, 'накладки');
  assert.match(fn, /'Приставные профили'/, 'приставные профили');
  assert.match(fn, /e\.customLen \? e\.lenDefault : e\.len/, 'по умолчанию — расчётная длина');
  assert.match(fn, /defMm: Math\.round/, 'длина по расчёту в мм');
  assert.match(fn, /customMm:/, 'своя длина в мм');
});

test('интерфейс: окно сохраняет свои размеры в схему изделия', () => {
  const fn = APP.slice(APP.indexOf('function openElementSizes('), APP.indexOf('function resetConstructiveState('));
  assert.match(fn, /'element-sizes-modal'/, 'окно есть');
  assert.match(fn, /'Размеры элементов'/, 'заголовок');
  assert.match(fn, /по расчёту/, 'подсказка про расчётную длину');
  assert.match(fn, /Сбросить размеры/, 'кнопка сброса');
  assert.match(fn, /Number\.isFinite\(mm\) \|\| mm <= 0/, 'проверка положительного размера');
  assert.match(fn, /Math\.round\(mm\)/, 'размер в целых мм');
  assert.match(fn, /pushHistory\(\)/, 'правку можно откатить');
  assert.match(fn, /schema\.elementSizes = next/, 'свои размеры пишутся в схему');
  assert.match(fn, /delete schema\.elementSizes/, 'пустой набор удаляется');
  assert.match(fn, /recalcCells\(\)/, 'пересчёт и перерисовка');
  assert.match(fn, /Размеры элементов применены/, 'сообщение пользователю');
  assert.match(fn, /по расчёту \$\{row\.defMm\} мм/, 'в строке видно расчётную длину');
});

test('интерфейс: подсказка на холсте отмечает свою длину', () => {
  const suffix = "customLen ? ' (своя)' : ''";
  assert.ok(APP.split(`p.${suffix}`).length - 1 >= 2, 'у профиля и импоста');
  assert.ok(APP.includes(`sh.${suffix}`), 'у штапика');
  assert.ok(APP.includes(`o.${suffix}`), 'у накладки');
  assert.ok(APP.includes(`a.${suffix}`), 'у приставного профиля');
});

test('интерфейс: стили окна и кнопок в заголовке', () => {
  assert.match(CSS, /\.constructive-summary \.summary-actions/, 'кнопки рядом справа');
  assert.match(CSS, /\.labels-box\.sizes-box/, 'ширина окна размеров');
  assert.match(CSS, /\.sizes-title/, 'заголовок раздела');
  assert.match(CSS, /\.sizes-row/, 'строка элемента');
  assert.match(CSS, /\.sizes-default/, 'расчётная длина');
  assert.match(CSS, /\.sizes-input/, 'поле размера');
});

// ─── Движок и сервер ──────────────────────────────────────────────────

test('движок: подмена длины идёт в buildGeometry по устойчивому ключу', () => {
  assert.match(CORE, /export function applyElementSizes\(schema, geo\)/, 'функция есть');
  assert.match(CORE, /const sizes = schema\?\.elementSizes;/, 'читает свои размеры');
  assert.match(CORE, /e\.lenDefault = e\.len;/, 'запоминает расчётную длину');
  assert.match(CORE, /e\.len = mm \/ 1000;/, 'переводит мм в метры');
  assert.match(CORE, /e\.customLen = true/, 'помечает свою длину');
  assert.match(CORE, /geo\.imposts = \(geo\.imposts \|\| \[\]\)\.map/, 'импосты подменяются копией');
  assert.match(CORE, /applyElementSizes\(schema, geo\);/, 'вызывается из buildGeometry');
  assert.equal(PUBLIC_CORE, CORE, 'клиентская копия движка совпадает с серверной');
});

test('сервер: своя длина доходит до сметы', () => {
  const fn = SERVER.slice(SERVER.indexOf('export function adaptGeometry'));
  assert.match(fn.slice(0, 3500), /m\.len/, 'длина импоста — из элемента');
  assert.match(fn.slice(0, 4500), /beadExtraMm/, 'поправка штапика считается в адаптере');
  assert.match(fn.slice(0, 4500), /s\.customLen/, 'только для элементов со своей длиной');
  assert.match(SPEC, /geom\.beadExtraMm/, 'строка штапика учитывает поправку');
  assert.match(SPEC, /Math\.max\(0,/, 'количество штапика не уходит в минус');
});
