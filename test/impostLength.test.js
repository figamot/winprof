/**
 * Длина импоста с учётом отступа от края рамы.
 *
 * Импост — сквозная деталь: он идёт от профиля рамы до профиля рамы.
 * Отступ торца (impostEdgeInset) укорачивает его при положительном значении
 * и удлиняет при отрицательном (деревянный импост заходит в паз рамы).
 *
 * Раньше поле len оставалось от момента создания импоста — на всю высоту
 * изделия. Из-за этого на эскизе импост был 1284 мм, а в спецификации
 * 1400 мм: длина считалась без учёта отступа.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSchema, splitContour, buildGeometry,
  PROFILE_WIDTHS, CONSTRUCTIVE_DEFAULTS, setConstructive,
} from '../src/core/schemaBuilder.js';

/** Выполнить с заданным отступом и вернуть длину импоста в мм. */
function impostLengthMm(edgeInset, { horizontal = false, size = 1400 } = {}) {
  const saved = { ...PROFILE_WIDTHS };
  try {
    setConstructive({ ...CONSTRUCTIVE_DEFAULTS, frame: 66, impost: 80, impostEdgeInset: edgeInset });
    const s = createSchema(size, size);
    splitContour(s, 1, horizontal ? 'h' : 'v', size / 2);
    const g = buildGeometry(s);
    const imp = g.imposts[0];
    assert.ok(imp, 'импост построен');
    return Math.round((imp.len || 0) * 1000);
  } finally {
    setConstructive(saved);
  }
}

test('импост: длина = проём минус два отступа', () => {
  const frame = 66;
  const size = 1400;
  const opening = size - 2 * frame; // 1268
  for (const e of [-20, -8, 0, 10, 30]) {
    assert.equal(impostLengthMm(e, { size }), opening - 2 * e,
      `при отступе ${e} мм длина должна быть ${opening - 2 * e} мм`);
  }
});

test('импост: отрицательный отступ удлиняет деталь', () => {
  const opening = 1400 - 2 * 66;
  const withInset = impostLengthMm(-8);
  const without = impostLengthMm(0);
  assert.equal(withInset, opening + 16, 'заходит в раму на 8 мм с каждой стороны');
  assert.equal(without, opening);
  assert.ok(withInset > without, 'отрицательный отступ удлиняет импост');
});

test('импост: положительный отступ укорачивает деталь', () => {
  const opening = 1400 - 2 * 66;
  assert.equal(impostLengthMm(20), opening - 40);
});

test('импост: горизонтальный считается так же', () => {
  assert.equal(impostLengthMm(-8, { horizontal: true }), 1284);
  assert.equal(impostLengthMm(0, { horizontal: true }), 1268);
});

test('импост: длина не равна высоте изделия', () => {
  // Главная регрессия: раньше len оставался 1400 мм при любом отступе
  const len = impostLengthMm(-8);
  assert.notEqual(len, 1400, 'длина не должна быть равна габариту изделия');
  assert.equal(len, 1284);
});

test('импост: длина пересчитывается при смене отступа на ходу', () => {
  const saved = { ...PROFILE_WIDTHS };
  try {
    setConstructive({ ...CONSTRUCTIVE_DEFAULTS, frame: 66, impost: 80, impostEdgeInset: -8 });
    const s = createSchema(1400, 1400);
    splitContour(s, 1, 'v', 700);

    assert.equal(Math.round(buildGeometry(s).imposts[0].len * 1000), 1284);
    setConstructive({ impostEdgeInset: 0 });
    assert.equal(Math.round(buildGeometry(s).imposts[0].len * 1000), 1268);
    setConstructive({ impostEdgeInset: 20 });
    assert.equal(Math.round(buildGeometry(s).imposts[0].len * 1000), 1228);
  } finally {
    setConstructive(saved);
  }
});

test('импост: торцы детали и её длина согласованы', () => {
  const saved = { ...PROFILE_WIDTHS };
  try {
    setConstructive({ ...CONSTRUCTIVE_DEFAULTS, frame: 66, impost: 80, impostEdgeInset: -8 });
    const s = createSchema(1400, 1400);
    splitContour(s, 1, 'v', 700);
    const imp = buildGeometry(s).imposts[0];
    const span = Math.abs(imp.y2 - imp.y1);
    assert.equal(Math.round(imp.len * 1000), Math.round(span),
      'длина должна совпадать с расстоянием между торцами');
    // Торцы выходят за проём на 8 мм с каждой стороны
    assert.equal(Math.round(Math.min(imp.y1, imp.y2)), 66 - 8);
    assert.equal(Math.round(Math.max(imp.y1, imp.y2)), 1400 - 66 + 8);
  } finally {
    setConstructive(saved);
  }
});

test('импост: у половин на пересечении длина тоже равна расстоянию между торцами', () => {
  const saved = { ...PROFILE_WIDTHS };
  try {
    setConstructive({ ...CONSTRUCTIVE_DEFAULTS, frame: 66, impost: 80, impostEdgeInset: -8 });
    const s = createSchema(1400, 1400);
    // Оба импоста режут корень — на пересечении горизонтальный делится на половины
    splitContour(s, 1, 'v', 700);
    splitContour(s, 1, 'h', 700);
    const g = buildGeometry(s);

    assert.ok(g.imposts.length >= 2, 'импосты построены');
    for (const imp of g.imposts) {
      const span = Math.abs(imp.dir === 'v' ? imp.y2 - imp.y1 : imp.x2 - imp.x1);
      assert.equal(Math.round(imp.len * 1000), Math.round(span),
        `импост dir=${imp.dir} splitOf=${imp.splitOf ?? '—'}: len должен совпадать с торцами`);
      assert.ok(Math.round(imp.len * 1000) > 0, 'длина положительная');
    }
  } finally {
    setConstructive(saved);
  }
});
