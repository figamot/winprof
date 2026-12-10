/**
 * Длина штапика: кольцо полости и полоса на импосте должны быть равны.
 *
 * Штапик полости строится кольцом из четырёх полос по её периметру, а на
 * импосте — отдельными полосами по каждой стороне и каждому листу. Там, где
 * кольцо и полоса импоста стыкуются, их длина обязана совпадать: это одна и
 * та же деталь по одной и той же кромке.
 *
 * Раньше длина кольца считалась как гипотенуза габарита полосы
 * (Math.hypot(длина, толщина)): для полосы 594×40 это 595 мм вместо 594,
 * и кольцо расходилось с полосой на импосте на 1 мм.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSchema, splitContour, buildGeometry, applyCrossings,
  PROFILE_WIDTHS, CONSTRUCTIVE_DEFAULTS, setConstructive,
} from '../src/core/schemaBuilder.js';

const SHTAPIK = 40;

function setup(fn) {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({
    ...CONSTRUCTIVE_DEFAULTS,
    frame: 66, impost: 80, impostEdgeInset: -20,
    impostMullionGap: 0, shtapik: SHTAPIK, shtapikImpostInset: -20,
  });
  try {
    const s = createSchema(1400, 1400);
    fn(s);
    return buildGeometry(s);
  } finally {
    setConstructive(saved);
  }
}

const bbox = (sh) => {
  const xs = sh.poly.map((p) => p[0]);
  const ys = sh.poly.map((p) => p[1]);
  return { x1: Math.min(...xs), x2: Math.max(...xs), y1: Math.min(...ys), y2: Math.max(...ys) };
};

/** Крест: вертикальный импост на 700 и горизонтальный в левой полости. */
function crossGeometry() {
  return setup((s) => {
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    const left = s.constructions.find((c) => c.parent === 1 && c.x < 700);
    splitContour(s, left.cnstr, 'h', 700);
    applyCrossings(s);
  });
}

test('штапик: длина кольца — протяжённость вдоль детали, а не диагональ', () => {
  const g = crossGeometry();
  const ring = g.shtapik.filter((x) => !x.onImpost);
  assert.ok(ring.length > 0, 'кольцо построено');
  for (const sh of ring) {
    const b = bbox(sh);
    const along = sh.orientation === 'Горизонтальная' ? b.x2 - b.x1 : b.y2 - b.y1;
    const across = sh.orientation === 'Горизонтальная' ? b.y2 - b.y1 : b.x2 - b.x1;
    assert.equal(Math.round(sh.len * 1000), Math.round(along),
      `${sh.pos}: длина равна протяжённости вдоль детали`);
    // Именно диагональ давала прежнюю ошибку — проверяем, что её нет
    const diag = Math.hypot(along, across);
    if (Math.abs(diag - along) >= 1) {
      assert.notEqual(Math.round(sh.len * 1000), Math.round(diag),
        `${sh.pos}: длина не должна быть диагональю габарита`);
    }
  }
});

test('штапик: длина кольца совпадает с размером полости', () => {
  const g = crossGeometry();
  for (const c of g.contours) {
    const w = Math.round(c.x2 - c.x1);
    const h = Math.round(c.y2 - c.y1);
    for (const sh of g.shtapik.filter((x) => x.cnstr === c.cnstr && !x.onImpost)) {
      const expected = sh.orientation === 'Горизонтальная' ? w : h;
      assert.equal(Math.round(sh.len * 1000), expected,
        `c${c.cnstr} ${sh.pos}: ${expected} мм по полости`);
    }
  }
});

test('штапик: кольцо и полоса на импосте равны там, где стыкуются', () => {
  const g = crossGeometry();
  const ring = g.shtapik.filter((x) => !x.onImpost);
  const onImp = g.shtapik.filter((x) => x.onImpost);
  let pairs = 0;
  for (const r of ring) {
    const rb = bbox(r);
    for (const p of onImp.filter((q) => q.cnstr === r.cnstr && q.orientation !== r.orientation)) {
      const pb = bbox(p);
      const ovX = Math.min(rb.x2, pb.x2) - Math.max(rb.x1, pb.x1);
      const ovY = Math.min(rb.y2, pb.y2) - Math.max(rb.y1, pb.y1);
      if (!(ovX > -60 && ovY > -60)) continue; // детали не стыкуются
      pairs += 1;
      assert.equal(Math.round(r.len * 1000), Math.round(p.len * 1000),
        `c${r.cnstr} ${r.pos} (${Math.round(r.len * 1000)}) и ${p.pos} (${Math.round(p.len * 1000)})`);
    }
  }
  assert.ok(pairs > 0, 'стыкующиеся пары найдены');
});

test('штапик: полоса на импосте равна длине сегмента листа', () => {
  const g = crossGeometry();
  const leafById = new Map(g.contours.map((c) => [c.cnstr, c]));
  for (const p of g.shtapik.filter((x) => x.onImpost)) {
    const leaf = leafById.get(p.cnstr);
    assert.ok(leaf, `c${p.cnstr}: полость полосы найдена`);
    const expected = p.orientation === 'Горизонтальная'
      ? Math.round(leaf.x2 - leaf.x1)
      : Math.round(leaf.y2 - leaf.y1);
    assert.equal(Math.round(p.len * 1000), expected,
      `${p.pos} в c${p.cnstr}: ${expected} мм по полости`);
  }
});

test('штапик: прямоугольная полость — длины по ширине и высоте разные', () => {
  // Проверка, что длина не «схлопывается» в одно число: у полости 1268×594
  // горизонтальный штапик 1268 мм, вертикальный 594 мм.
  const g = setup((s) => {
    splitContour(s, 1, 'h', 700);
  });
  const c = g.contours.find((x) => Math.round(x.x2 - x.x1) > 1000);
  assert.ok(c, 'широкая полость есть');
  const w = Math.round(c.x2 - c.x1);
  const h = Math.round(c.y2 - c.y1);
  assert.ok(w > h, 'полость шире, чем выше');

  const mine = g.shtapik.filter((x) => x.cnstr === c.cnstr);
  const horiz = mine.filter((x) => x.orientation === 'Горизонтальная');
  const vert = mine.filter((x) => x.orientation === 'Вертикальная');
  assert.ok(horiz.length > 0 && vert.length > 0, 'есть и горизонтальные, и вертикальные полосы');
  for (const sh of horiz) assert.equal(Math.round(sh.len * 1000), w, 'горизонтальный = ширина');
  for (const sh of vert) assert.equal(Math.round(sh.len * 1000), h, 'вертикальный = высота');
});
