/**
 * Подпись размера на заполнении в эскизе.
 *
 * Подпись лежит НА СТЕКЛЕ, поэтому она обязана показывать размер
 * стеклопакета, а не полости: полость шире заполнения на отступы фальца
 * (для полости 594×594 стеклопакет 580×580). Раньше на эскизе печатался
 * размер полости, и он расходился с подсказкой при наведении и со
 * спецификацией, где стоит размер заполнения.
 *
 * fillSizeOf — единственный источник подписи: его же читает рендерер.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSchema, splitContour, buildGeometry, applyCrossings, toggleSash,
  fillSizeOf, PROFILE_WIDTHS, CONSTRUCTIVE_DEFAULTS, setConstructive,
} from '../src/core/schemaBuilder.js';

function withConstructive(fn) {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({
    ...CONSTRUCTIVE_DEFAULTS,
    frame: 66, impost: 80, impostEdgeInset: -20, impostMullionGap: 0,
    shtapik: 40, shtapikInset: -20, shtapikImpostInset: -20,
    fixedGlassInset: 7, sashGlassInset: 68,
  });
  try { return fn(); } finally { setConstructive(saved); }
}

/** Крест: вертикальный импост 700 + горизонтальный в левой полости. */
function crossGeo() {
  return withConstructive(() => {
    const s = createSchema(1400, 1400);
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    const left = s.constructions.find((c) => c.parent === 1 && c.x < 700);
    splitContour(s, left.cnstr, 'h', 700);
    applyCrossings(s);
    return { s, g: buildGeometry(s) };
  });
}

test('подпись заполнения: показывает размер стеклопакета, а не полости', () => {
  const { g } = crossGeo();
  assert.ok(g.glasses.length > 0, 'заполнения построены');
  for (const leaf of g.contours) {
    const sz = fillSizeOf(leaf, g.glasses);
    const glass = g.glasses.find((x) => x.cnstr === leaf.cnstr);
    assert.ok(glass, `c${leaf.cnstr}: заполнение найдено`);
    assert.equal(sz.hasGlass, true);
    assert.equal(sz.label, `${Math.round(glass.w)}×${Math.round(glass.h)}`,
      `c${leaf.cnstr}: подпись равна размеру стеклопакета`);
  }
});

test('подпись заполнения: размер полости и заполнения действительно разные', () => {
  // Если бы они совпадали, тест выше ничего бы не проверял.
  const { g } = crossGeo();
  const leaf = g.contours[0];
  const glass = g.glasses.find((x) => x.cnstr === leaf.cnstr);
  const cw = Math.round(leaf.x2 - leaf.x1);
  const ch = Math.round(leaf.y2 - leaf.y1);
  const gw = Math.round(glass.w);
  const gh = Math.round(glass.h);
  assert.notEqual(gw, cw, 'ширина заполнения отличается от ширины полости');
  assert.notEqual(gh, ch, 'высота заполнения отличается от высоты полости');
  assert.ok(gw < cw && gh < ch, 'заполнение меньше полости на отступы фальца');

  const sz = fillSizeOf(leaf, g.glasses);
  assert.equal(sz.label, `${gw}×${gh}`);
  assert.notEqual(sz.label, `${cw}×${ch}`, 'подпись не должна быть размером полости');
});

test('подпись заполнения: совпадает с подсказкой при наведении', () => {
  // Подсказка берёт g.w и g.h напрямую — сверяем с тем же источником.
  const { g } = crossGeo();
  for (const leaf of g.contours) {
    const glass = g.glasses.find((x) => x.cnstr === leaf.cnstr);
    const tipText = Math.round(glass.w) + ' × ' + Math.round(glass.h) + ' мм';
    const sz = fillSizeOf(leaf, g.glasses);
    assert.equal(sz.label, tipText.replace(' × ', '×').replace(' мм', ''),
      `c${leaf.cnstr}: подпись и подсказка совпадают`);
  }
});

test('подпись заполнения: стоит по центру стекла, а не полости', () => {
  const { g } = crossGeo();
  for (const leaf of g.contours) {
    const glass = g.glasses.find((x) => x.cnstr === leaf.cnstr);
    const sz = fillSizeOf(leaf, g.glasses);
    assert.equal(sz.cx, (glass.x1 + glass.x2) / 2, `c${leaf.cnstr}: центр X по стеклу`);
    assert.equal(sz.cy, (glass.y1 + glass.y2) / 2, `c${leaf.cnstr}: центр Y по стеклу`);
  }
});

test('подпись заполнения: створка и глухая дают разные размеры', () => {
  const g = withConstructive(() => {
    const s = createSchema(1400, 1400);
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(s, 2);
    return buildGeometry(s);
  });
  const sashLeaf = g.contours.find((c) => c.kind === 5);
  const fixedLeaf = g.contours.find((c) => c.kind === 0);
  assert.ok(sashLeaf && fixedLeaf, 'есть и створка, и глухая');

  const sashSz = fillSizeOf(sashLeaf, g.glasses);
  const fixedSz = fillSizeOf(fixedLeaf, g.glasses);
  assert.equal(sashSz.hasGlass, true);
  assert.equal(fixedSz.hasGlass, true);

  // У створки отступ стекла больше (sashGlassInset 68 против fixedGlassInset 7),
  // поэтому её заполнение заметно меньше полости.
  const sashGlass = g.glasses.find((x) => x.cnstr === sashLeaf.cnstr);
  assert.equal(sashSz.label, `${Math.round(sashGlass.w)}×${Math.round(sashGlass.h)}`);
  assert.ok(sashSz.w < sashLeaf.x2 - sashLeaf.x1 - 100,
    'в створке заполнение заметно меньше полости');
});

test('подпись заполнения: без заполнения показывается полость', () => {
  // Узкая полость: стеклопакет не встаёт, подпись не должна быть пустой.
  const leaf = { cnstr: 9, x1: 100, y1: 100, x2: 160, y2: 400 };
  const sz = fillSizeOf(leaf, []);
  assert.equal(sz.hasGlass, false);
  assert.equal(sz.label, '60×300', 'размер полости, а не пустая строка');
  assert.equal(sz.cx, 130);
  assert.equal(sz.cy, 250);
});

test('подпись заполнения: несимметричные отступы — центр по стеклу', () => {
  // impostGlassInset действует только со стороны импоста, поэтому стекло
  // смещено относительно полости. Подпись должна ехать вместе со стеклом.
  const leaf = { cnstr: 3, x1: 0, y1: 0, x2: 600, y2: 600 };
  const glass = { cnstr: 3, x1: 60, y1: 20, x2: 540, y2: 580, w: 480, h: 560 };
  const sz = fillSizeOf(leaf, [glass]);
  assert.equal(sz.label, '480×560');
  assert.equal(sz.cx, 300, 'центр по стеклу (60+540)/2');
  assert.equal(sz.cy, 300, 'центр по стеклу (20+580)/2');

  const offLeaf = { cnstr: 3, x1: 0, y1: 0, x2: 600, y2: 600 };
  const offGlass = { cnstr: 3, x1: 100, y1: 20, x2: 540, y2: 580, w: 440, h: 560 };
  const sz2 = fillSizeOf(offLeaf, [offGlass]);
  assert.equal(sz2.cx, 320, 'смещённое стекло — смещённая подпись');
  assert.notEqual(sz2.cx, 300, 'подпись не стоит по центру полости');
});
