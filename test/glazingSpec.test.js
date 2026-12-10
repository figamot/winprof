/**
 * Заполнение полости доходит до спецификации.
 *
 * Пользователь меняет заполнение в контекстном меню («Поменять заполнение»),
 * выбор ложится в constructions[].insert. Спецификация обязана показать новое
 * заполнение — раньше этого не происходило: materialsFromSchema подставлял
 * значение по умолчанию (defaultMaterials.glazing) раньше, чем смотрел на
 * выбор пользователя, и insert перекрывался.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSchema, splitContour, buildGeometry, toggleSash,
  PROFILE_WIDTHS, CONSTRUCTIVE_DEFAULTS, setConstructive,
} from '../src/core/schemaBuilder.js';
import { materialsFromSchema, adaptGeometry } from '../src/app/server.js';

const DEFAULT_GLAZING = 'default-glazing-ref';
const PICKED_GLAZING = 'picked-panel-50mm';

function withConstructive(fn) {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS, frame: 66, impost: 80 });
  try { return fn(); } finally { setConstructive(saved); }
}

/** Окно 1400×1400 с вертикальным импостом: две полости. */
function twoPane() {
  return withConstructive(() => {
    const s = createSchema(1400, 1400);
    s.defaultMaterials = { glazing: DEFAULT_GLAZING, frame: 'f', sash: 's', shtapik: 'b' };
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    return s;
  });
}

test('заполнение: выбор пользователя главнее значения по умолчанию', () => {
  const s = twoPane();
  const left = s.constructions.find((c) => c.parent === 1 && c.x < 700);
  left.insert = PICKED_GLAZING;

  const m = materialsFromSchema(s);
  assert.equal(m.glazing, PICKED_GLAZING,
    'insert полости перекрывает defaultMaterials.glazing');
});

test('заполнение: без выбора берётся значение по умолчанию', () => {
  const s = twoPane();
  const m = materialsFromSchema(s);
  assert.equal(m.glazing, DEFAULT_GLAZING, 'выбора нет — работает умолчание');
});

test('заполнение: смена выбора меняет материал', () => {
  const s = twoPane();
  const left = s.constructions.find((c) => c.parent === 1 && c.x < 700);

  left.insert = PICKED_GLAZING;
  assert.equal(materialsFromSchema(s).glazing, PICKED_GLAZING);

  left.insert = 'another-glazing';
  assert.equal(materialsFromSchema(s).glazing, 'another-glazing',
    'повторная смена тоже доходит до материала');
});

test('заполнение: панель несёт свой cnstr — по нему берётся insert полости', () => {
  const s = twoPane();
  const geo = adaptGeometry(buildGeometry(s), s);
  assert.ok(geo.panels.length >= 2, 'две полости');
  for (const p of geo.panels) {
    assert.ok(Number.isFinite(p.cnstr), `панель ${p.id} знает свой контур`);
  }
  const cnstrs = geo.panels.map((p) => p.cnstr);
  assert.equal(new Set(cnstrs).size, cnstrs.length, 'номера контуров не повторяются');
});

test('заполнение: размер стеклопакета в панели — из геометрии, а не вписанный', () => {
  const s = twoPane();
  const g = buildGeometry(s);
  const geo = adaptGeometry(g, s);
  const glassByCnstr = new Map(g.glasses.map((x) => [x.cnstr, x]));
  for (const p of geo.panels) {
    const glass = glassByCnstr.get(p.cnstr);
    assert.ok(glass, `у панели ${p.id} есть стеклопакет`);
    assert.equal(p.glazingWidth, glass.w, 'ширина совпадает с геометрией');
    assert.equal(p.glazingHeight, glass.h, 'высота совпадает с геометрией');
    assert.ok(p.glazingWidth < p.width, 'заполнение меньше полости на отступы фальца');
  }
});

test('заполнение: у створки и глухой размеры заполнения разные', () => {
  const s = withConstructive(() => {
    const x = createSchema(1400, 1400);
    x.defaultMaterials = { glazing: DEFAULT_GLAZING };
    splitContour(x, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(x, 2);
    return x;
  });
  const geo = adaptGeometry(buildGeometry(s), s);
  const sash = geo.panels.find((p) => p.isSash);
  const fixed = geo.panels.find((p) => !p.isSash);
  assert.ok(sash && fixed, 'есть и створка, и глухая');
  // У створки отступ стекла больше, поэтому заполнение заметно меньше полости
  const sashInset = (sash.width - sash.glazingWidth) / 2;
  const fixedInset = (fixed.width - fixed.glazingWidth) / 2;
  assert.ok(sashInset > fixedInset,
    `створка ${sashInset} мм против глухой ${fixedInset} мм`);
});

test('заполнение: разные полости могут иметь разное заполнение', () => {
  const s = twoPane();
  // Две дочерние полости корня: левая и правая. Различаем их по геометрии,
  // а не по c.x — у обеих ширина 660 (размер полости, не координата).
  const leaves = buildGeometry(s).contours.slice().sort((a, b) => a.x1 - b.x1);
  assert.equal(leaves.length, 2, 'две полости');
  const leftC = s.constructions.find((c) => c.cnstr === leaves[0].cnstr);
  const rightC = s.constructions.find((c) => c.cnstr === leaves[1].cnstr);
  leftC.insert = 'glazing-A';
  rightC.insert = 'glazing-B';

  // Понаблюдное сопоставление панель → заполнение, как это делает сервер
  const geo = adaptGeometry(buildGeometry(s), s);
  const byCnstr = new Map(s.constructions.map((c) => [c.cnstr, c]));
  const perPanel = {};
  for (const p of geo.panels) {
    const ref = byCnstr.get(p.cnstr)?.insert;
    if (ref) perPanel[p.id] = ref;
  }
  const values = Object.values(perPanel);
  assert.ok(values.includes('glazing-A'), 'левая полость со своим заполнением');
  assert.ok(values.includes('glazing-B'), 'правая со своим');
});
