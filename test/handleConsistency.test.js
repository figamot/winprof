/**
 * Согласованность ручки, треугольника открывания и подсказки.
 *
 * 1. Вершина треугольника открывания обязана быть там же, где ручка, — иначе
 *    эскиз противоречит сам себе.
 * 2. Габарит SVG-пути нужен для хотзоны ручки: ручка тонкая и лежит поверх
 *    профиля, а у ручки-скобы середина пустая.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSchema, splitContour, buildGeometry, toggleSash, mirrorGeo,
  handleSpot, handleSideOf, PROFILE_WIDTHS, CONSTRUCTIVE_DEFAULTS, setConstructive,
} from '../src/core/schemaBuilder.js';
import { svgPathBBox } from '../public/schemaRender.js';

function withConstructive(fn) {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS, frame: 66, impost: 80, sash: 81 });
  try { return fn(); } finally { setConstructive(saved); }
}

// ─── 1. Сторона ручки и вершина треугольника ───

test('handleSideOf: «Правое» — слева, всё остальное — справа', () => {
  assert.equal(handleSideOf('Правое'), 'left');
  assert.equal(handleSideOf('Левое'), 'right');
  assert.equal(handleSideOf(''), 'right', 'не задано — как «Левое»');
  assert.equal(handleSideOf(null), 'right');
  assert.equal(handleSideOf('  Правое  '), 'left', 'пробелы не мешают');
});

test('треугольник: вершина там же, где ручка, при любом направлении', () => {
  for (const dir of ['Левое', 'Правое', '']) {
    const spot = withConstructive(() => {
      const s = createSchema(1400, 1400);
      splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
      toggleSash(s, 2);
      const leaf = buildGeometry(s).contours.find((c) => c.cnstr === 2);
      return handleSpot(leaf, dir, 0);
    });
    const apexOnRight = spot.side === 'right';
    assert.equal(spot.mirror, apexOnRight, `${dir}: отражение совпадает со стороной`);
    // Ручка у правой кромки — значит вершина справа, и наоборот
    assert.ok(Number.isFinite(spot.x), `${dir}: координата вершины задана`);
  }
});

test('треугольник: при «Левое» вершина справа, при «Правое» слева', () => {
  const res = withConstructive(() => {
    const s = createSchema(1400, 1400);
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(s, 2);
    const leaf = buildGeometry(s).contours.find((c) => c.cnstr === 2);
    const mid = (leaf.x1 + leaf.x2) / 2;
    return {
      mid,
      left: handleSpot(leaf, 'Левое', 0),
      right: handleSpot(leaf, 'Правое', 0),
      leaf,
    };
  });
  assert.ok(res.left.x > res.mid, '«Левое»: вершина справа от середины створки');
  assert.ok(res.right.x < res.mid, '«Правое»: вершина слева от середины створки');
});

test('треугольник: ручка на профиле створки, а не на стекле', () => {
  withConstructive(() => {
    const s = createSchema(1400, 1400);
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(s, 2);
    const leaf = buildGeometry(s).contours.find((c) => c.cnstr === 2);
    for (const dir of ['Левое', 'Правое']) {
      const spot = handleSpot(leaf, dir, 0);
      const fromEdge = Math.min(spot.x - leaf.x1, leaf.x2 - spot.x);
      assert.ok(fromEdge > 0, `${dir}: вершина внутри створки`);
      assert.ok(fromEdge <= PROFILE_WIDTHS.sash,
        `${dir}: вершина на профиле (${fromEdge} ≤ ${PROFILE_WIDTHS.sash})`);
    }
  });
});

test('треугольник: высота вершины совпадает с высотой ручки', () => {
  withConstructive(() => {
    const s = createSchema(1400, 1400);
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(s, 2);
    const leaf = buildGeometry(s).contours.find((c) => c.cnstr === 2);
    for (const hRuch of [0, 700, 1000]) {
      const spot = handleSpot(leaf, 'Левое', hRuch);
      const expect = hRuch > 0 ? leaf.y1 + hRuch : (leaf.y1 + leaf.y2) / 2;
      assert.ok(Math.abs(spot.y - expect) < 1, `h_ruch=${hRuch}: высота совпадает`);
    }
  });
});

test('треугольник: снаружи вершина зеркалится вместе со створкой', () => {
  const { g } = withConstructive(() => {
    const s = createSchema(1400, 1400);
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(s, 2);
    s.constructions.find((c) => c.cnstr === 2).handle = 'h1';
    s.constructions.find((c) => c.cnstr === 2).direction = 'Левое';
    return { g: buildGeometry(s) };
  });
  const inside = g.handles[0];
  const outside = mirrorGeo(g, 1400).handles[0];
  assert.equal(inside.side, 'right');
  assert.equal(outside.side, 'left', 'снаружи ручка зеркальна');
  assert.equal(inside.mirror, true);
  assert.equal(outside.mirror, false, 'и отражение переключается');
});

// ─── 2. Габарит SVG-пути для хотзоны ручки ───

test('svgPathBBox: габарит простого прямоугольника', () => {
  const bb = svgPathBBox('M -20 -20 l 40 0 0 60 -40 0 z');
  assert.equal(bb.x1, -20);
  assert.equal(bb.y1, -20);
  assert.equal(bb.x2, 20);
  assert.equal(bb.y2, 40);
});

test('svgPathBBox: габарит ручки-скобы покрывает всю фигуру', () => {
  // Реальный путь из базы визуализации: скоба растёт вправо и вниз
  const d = 'M 0 -90 a 15 15 0 0 1 0 -30 l 70 0 a 20 20 0 0 1 20 20 l 0 220 '
    + 'a 20 20 0 0 1 -20 20 l -70 0 a 15 15 0 0 1 0 -30 l 50 0 a 10 10 0 0 0 10 -10 l 0 -180';
  const bb = svgPathBBox(d);
  assert.ok(bb, 'габарит посчитан');
  assert.ok(bb.x2 > 60, 'правая кромка скобы учтена');
  assert.ok(bb.y2 > 100, 'нижняя кромка скобы учтена');
  assert.ok(bb.y1 <= -100, 'верхняя кромка скобы учтена');
});

test('svgPathBBox: абсолютные и относительные команды дают один габарит', () => {
  const rel = svgPathBBox('M 10 10 l 30 0 0 20 -30 0 z');
  const abs = svgPathBBox('M 10 10 L 40 10 L 40 30 L 10 30 Z');
  assert.deepEqual(rel, abs);
});

test('svgPathBBox: не путь — null, а не мусорный габарит', () => {
  assert.equal(svgPathBBox(''), null);
  assert.equal(svgPathBBox(null), null);
  assert.equal(svgPathBBox('{"method":"subpath_outer"}'), null, 'JSON-описание линии — не путь');
});

test('svgPathBBox: габарит не меньше настоящего (кривые по контрольным точкам)', () => {
  // Кривая Безье лежит внутри выпуклой оболочки контрольных точек, поэтому
  // габарит по ним гарантированно покрывает фигуру — хотзона не «мимо».
  const bb = svgPathBBox('M 0 0 C 0 100 100 100 100 0');
  assert.ok(bb.x1 <= 0 && bb.x2 >= 100, 'по X оболочка покрывает кривую');
  assert.ok(bb.y1 <= 0 && bb.y2 >= 100, 'по Y тоже');
});
