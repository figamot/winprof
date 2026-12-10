/**
 * Зазор импост–импост для деревянных профилей.
 *
 * Импост сквозной: встречный упирается торцом в его кромку и обрезается по
 * ширине. Параметр impostMullionGap отодвигает торец ещё дальше — между
 * деревянными деталями остаётся видимый шов, как у алюминиевых накладок
 * (onlayMullionGap). Ноль — торец вплотную к кромке, прежнее поведение.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSchema, splitContour, buildGeometry, applyCrossings,
  PROFILE_WIDTHS, CONSTRUCTIVE_DEFAULTS, setConstructive,
} from '../src/core/schemaBuilder.js';

const FRAME = 66;
const IMPOST = 80;
const EDGE = -10;
const SIZE = 1400;

/** Крест из двух импостов с заданным зазором. */
function crossWith(gap) {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({
    ...CONSTRUCTIVE_DEFAULTS, frame: FRAME, impost: IMPOST,
    impostEdgeInset: EDGE, impostMullionGap: gap,
  });
  const s = createSchema(SIZE, SIZE);
  splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: SIZE });
  splitContour(s, 1, 'h', 700, { offset: 0, from: 0, to: SIZE });
  applyCrossings(s);
  const g = buildGeometry(s);
  return { s, g, restore: () => setConstructive(saved) };
}

/** Торцы горизонтальных частей у вертикального импоста. */
function horizEnds(g) {
  const parts = g.imposts.filter((i) => i.dir === 'h');
  const left = parts.filter((i) => Math.max(i.x1, i.x2) < 700);
  const right = parts.filter((i) => Math.min(i.x1, i.x2) > 700);
  return {
    leftEnd: left.length ? Math.round(Math.max(...left.map((i) => Math.max(i.x1, i.x2)))) : null,
    rightStart: right.length ? Math.round(Math.min(...right.map((i) => Math.min(i.x1, i.x2)))) : null,
  };
}

test('зазор импост–импост: ноль оставляет торец вплотную к кромке', () => {
  const { g, restore } = crossWith(0);
  try {
    const { leftEnd, rightStart } = horizEnds(g);
    assert.equal(leftEnd, 700 - IMPOST / 2, 'торец на кромке сквозного импоста');
    assert.equal(rightStart, 700 + IMPOST / 2);
  } finally { restore(); }
});

test('зазор импост–импост: положительный отодвигает торец', () => {
  for (const gap of [5, 15, 25, 40]) {
    const { g, restore } = crossWith(gap);
    try {
      const { leftEnd, rightStart } = horizEnds(g);
      assert.equal(leftEnd, 700 - IMPOST / 2 - gap, `зазор ${gap}: левый торец`);
      assert.equal(rightStart, 700 + IMPOST / 2 + gap, `зазор ${gap}: правый торец`);
    } finally { restore(); }
  }
});

test('зазор импост–импост: отрицательный наезжает на сквозной', () => {
  const { g, restore } = crossWith(-15);
  try {
    const { leftEnd, rightStart } = horizEnds(g);
    assert.equal(leftEnd, 700 - IMPOST / 2 + 15);
    assert.equal(rightStart, 700 + IMPOST / 2 - 15);
  } finally { restore(); }
});

test('зазор импост–импост: длина части уменьшается на зазор', () => {
  const base = crossWith(0);
  let len0;
  try { len0 = Math.round(base.g.imposts.find((i) => i.dir === 'h').len * 1000); } finally { base.restore(); }

  const gapped = crossWith(20);
  try {
    const len20 = Math.round(gapped.g.imposts.find((i) => i.dir === 'h').len * 1000);
    assert.equal(len20, len0 - 20, 'часть короче ровно на зазор');
  } finally { gapped.restore(); }
});

test('зазор импост–импост: сквозной импост не укорачивается', () => {
  const { g, restore } = crossWith(25);
  try {
    const vert = g.imposts.find((i) => i.dir === 'v' && !i.splitOf);
    assert.ok(vert, 'сквозной вертикальный импост есть');
    const opening = SIZE - 2 * FRAME;
    assert.equal(Math.round(vert.len * 1000), opening - 2 * EDGE,
      'длина сквозного зависит только от отступа от края рамы');
  } finally { restore(); }
});

test('зазор импост–импост: длина совпадает с расстоянием между торцами', () => {
  const { g, restore } = crossWith(30);
  try {
    for (const imp of g.imposts) {
      const span = Math.abs(imp.dir === 'v' ? imp.y2 - imp.y1 : imp.x2 - imp.x1);
      assert.equal(Math.round(imp.len * 1000), Math.round(span),
        `импост dir=${imp.dir}: длина равна расстоянию между торцами`);
    }
  } finally { restore(); }
});

test('зазор импост–импост: полости не меняются', () => {
  // Зазор — только про торцы деталей. Ячейки сетки остаются прежними:
  // иначе стеклопакеты и штапик поехали бы вслед за швом.
  const base = crossWith(0);
  let cells0;
  try {
    cells0 = base.g.contours.map((c) => [Math.round(c.x2 - c.x1), Math.round(c.y2 - c.y1)].join('×')).sort();
  } finally { base.restore(); }

  const gapped = crossWith(30);
  try {
    const cells = gapped.g.contours.map((c) => [Math.round(c.x2 - c.x1), Math.round(c.y2 - c.y1)].join('×')).sort();
    assert.deepEqual(cells, cells0, 'размеры полостей не изменились');
  } finally { gapped.restore(); }
});

test('зазор импост–импост: меняется на готовой схеме без пересборки', () => {
  const saved = { ...PROFILE_WIDTHS };
  try {
    setConstructive({
      ...CONSTRUCTIVE_DEFAULTS, frame: FRAME, impost: IMPOST,
      impostEdgeInset: EDGE, impostMullionGap: 0,
    });
    const s = createSchema(SIZE, SIZE);
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: SIZE });
    splitContour(s, 1, 'h', 700, { offset: 0, from: 0, to: SIZE });
    applyCrossings(s);

    // Две части должны получить РАЗНЫЕ сегменты оси, а не схлопнуться в одну
    let g = buildGeometry(s);
    const ends0 = horizEnds(g);
    assert.equal(ends0.leftEnd, 660);
    assert.equal(ends0.rightStart, 740);

    setConstructive({ impostMullionGap: 25 });
    g = buildGeometry(s);
    const ends25 = horizEnds(g);
    assert.equal(ends25.leftEnd, 635, 'левый торец сдвинулся на зазор');
    assert.equal(ends25.rightStart, 765, 'правый торец сдвинулся на зазор');
  } finally {
    setConstructive(saved);
  }
});
