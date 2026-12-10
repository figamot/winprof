/**
 * Треугольник направления открывания на виде «снаружи».
 *
 * Направление открывания — свойство изделия, а не слоя: снаружи треугольник
 * виден так же, как изнутри. Ручки снаружи скрыты (они с внутренней стороны
 * створки), но треугольник остаётся.
 *
 * Вершина треугольника привязана к внутренней кромке профиля, поэтому на виде
 * снаружи она обязана проехать вместе со створкой — то есть зеркалиться.
 * Повторный расчёт от строки «Левое» дал бы неверную сторону: геометрия уже
 * зеркалирована, а строка направления — нет.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSchema, splitContour, buildGeometry, toggleSash, mirrorGeo, handleSpot,
  oppositeDirection,
  PROFILE_WIDTHS, CONSTRUCTIVE_DEFAULTS, setConstructive,
} from '../src/core/schemaBuilder.js';

const W = 1400;

function withConstructive(fn) {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS, frame: 66, impost: 80, sash: 81 });
  try { return fn(); } finally { setConstructive(saved); }
}

/** Окно 1400×1400 с вертикальным импостом: две створки, разные направления. */
function twoSashes() {
  return withConstructive(() => {
    const s = createSchema(W, W);
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: W });
    toggleSash(s, 2);
    toggleSash(s, 3);
    const c2 = s.constructions.find((c) => c.cnstr === 2);
    const c3 = s.constructions.find((c) => c.cnstr === 3);
    c2.handle = 'h-skoba'; c2.direction = 'Левое';
    c3.handle = 'h-okno'; c3.direction = 'Правое';
    return s;
  });
}

test('треугольник: ручка отдаёт точку вершины (apexX) в геометрии', () => {
  const g = buildGeometry(twoSashes());
  assert.equal(g.handles.length, 2, 'обе створки с ручками');
  for (const h of g.handles) {
    assert.ok(Number.isFinite(h.apexX), `c${h.cnstr}: apexX посчитан`);
    assert.ok(Number.isFinite(h.y), `c${h.cnstr}: высота вершины есть`);
  }
});

test('треугольник: вершина есть у обеих створок на виде изнутри', () => {
  const g = buildGeometry(twoSashes());
  const leafC2 = g.contours.find((c) => c.cnstr === 2);
  const leafC3 = g.contours.find((c) => c.cnstr === 3);
  const hC2 = g.handles.find((h) => h.cnstr === 2);
  const hC3 = g.handles.find((h) => h.cnstr === 3);
  // «Левое» — вершина у правой кромки, «Правое» — у левой
  assert.ok(hC2.apexX > (leafC2.x1 + leafC2.x2) / 2, 'c2 «Левое»: вершина справа');
  assert.ok(hC3.apexX < (leafC3.x1 + leafC3.x2) / 2, 'c3 «Правое»: вершина слева');
});

test('треугольник: снаружи вершина зеркалится вместе со створкой', () => {
  const s = twoSashes();
  const gIn = buildGeometry(s);
  const gOut = mirrorGeo(gIn, W);
  assert.equal(gOut.handles.length, 2, 'обе ручки есть в зеркальной геометрии');
  for (const hIn of gIn.handles) {
    const hOut = gOut.handles.find((h) => h.cnstr === hIn.cnstr);
    assert.ok(hOut, `c${hIn.cnstr}: ручка не потерялась`);
    assert.ok(Math.abs(hOut.apexX - (W - hIn.apexX)) < 0.01,
      `c${hIn.cnstr}: вершина ${hIn.apexX} → ${hOut.apexX} (ожидали ${W - hIn.apexX})`);
  }
});

test('треугольник: снаружи сторона вершины переворачивается', () => {
  const gIn = buildGeometry(twoSashes());
  const gOut = mirrorGeo(gIn, W);
  for (const hIn of gIn.handles) {
    const hOut = gOut.handles.find((h) => h.cnstr === hIn.cnstr);
    assert.notEqual(hOut.side, hIn.side, `c${hIn.cnstr}: сторона перевернулась`);
  }
});

test('треугольник: снаружи вершина остаётся на внутренней кромке профиля', () => {
  const s = twoSashes();
  const gOut = mirrorGeo(buildGeometry(s), W);
  for (const h of gOut.handles) {
    const leaf = gOut.contours.find((c) => c.cnstr === h.cnstr);
    const edge = h.side === 'right' ? leaf.x2 - PROFILE_WIDTHS.sash : leaf.x1 + PROFILE_WIDTHS.sash;
    assert.ok(Math.abs(h.apexX - edge) < 0.01,
      `c${h.cnstr}: вершина ${h.apexX} на кромке ${edge}`);
  }
});

test('треугольник: снаружи он по-прежнему у ручки, а не с другой стороны', () => {
  const s = twoSashes();
  const gOut = mirrorGeo(buildGeometry(s), W);
  for (const h of gOut.handles) {
    const leaf = gOut.contours.find((c) => c.cnstr === h.cnstr);
    const mid = (leaf.x1 + leaf.x2) / 2;
    const apexRight = h.apexX > mid;
    assert.equal(apexRight, h.side === 'right',
      `c${h.cnstr}: вершина и ручка с одной стороны`);
  }
});

test('треугольник: высота вершины при зеркалировании не меняется', () => {
  const gIn = buildGeometry(twoSashes());
  const gOut = mirrorGeo(gIn, W);
  for (const hIn of gIn.handles) {
    const hOut = gOut.handles.find((x) => x.cnstr === hIn.cnstr);
    assert.equal(hOut.y, hIn.y, `c${hIn.cnstr}: высота та же — зеркало по X`);
  }
});

test('треугольник: у створки без ручки он всё равно считается', () => {
  // fix_ruch = -1 убирает ручку, но направление открывания остаётся — и
  // треугольник должен быть на месте (его рисует рендерер через handleSpot).
  const s = withConstructive(() => {
    const x = createSchema(W, W);
    splitContour(x, 1, 'v', 700, { offset: 0, from: 0, to: W });
    toggleSash(x, 2);
    const c = x.constructions.find((y) => y.cnstr === 2);
    c.direction = 'Левое';
    c.fix_ruch = -1;
    return x;
  });
  const g = buildGeometry(s);
  assert.equal((g.handles || []).length, 0, 'ручки в геометрии нет');
  const leaf = g.contours.find((c) => c.cnstr === 2);
  const spot = handleSpot(leaf, 'Левое', 0);
  assert.ok(Number.isFinite(spot.apexX), 'точка вершины всё равно посчитана');
  assert.equal(spot.apexX, leaf.x2 - PROFILE_WIDTHS.sash, 'и на внутренней кромке');
});

test('треугольник: зеркало дважды возвращает исходное', () => {
  const gIn = buildGeometry(twoSashes());
  const twice = mirrorGeo(mirrorGeo(gIn, W), W);
  for (const hIn of gIn.handles) {
    const h2 = twice.handles.find((h) => h.cnstr === hIn.cnstr);
    assert.ok(Math.abs(h2.apexX - hIn.apexX) < 0.01, `c${hIn.cnstr}: вершина вернулась`);
    assert.equal(h2.side, hIn.side, `c${hIn.cnstr}: сторона вернулась`);
  }
});

// ─── Створка БЕЗ ручки ───
// geo.handles снаружи зеркалируются mirrorGeo, а строка направления читается
// из исходной схемы и остаётся прежней. Если ручки нет, рендерер считает
// вершину через handleSpot по строке — и на зеркальной створке получал
// незеркальную вершину: треугольник оставался на стороне, где был изнутри.
// Лечится переворачиванием направления: oppositeDirection.

/** Окно со створкой без ручки, направление задано. */
function sashWithoutHandle(direction = 'Левое') {
  return withConstructive(() => {
    const s = createSchema(W, W);
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: W });
    toggleSash(s, 2);
    const c = s.constructions.find((x) => x.cnstr === 2);
    c.direction = direction;
    c.fix_ruch = -1; // ручки нет
    return s;
  });
}

/** Точка вершины так, как её считает рендерер: с учётом вида. */
function triangleSpot(schema, flipX) {
  const geo = flipX ? mirrorGeo(buildGeometry(schema), W) : buildGeometry(schema);
  const leaf = geo.contours.find((c) => c.cnstr === 2);
  const dir = (schema.constructions.find((c) => c.cnstr === 2) || {}).direction || '';
  const effDir = flipX ? oppositeDirection(dir) : dir;
  return { spot: handleSpot(leaf, effDir, 0), leaf };
}

test('без ручки: направление переворачивается', () => {
  assert.equal(oppositeDirection('Левое'), 'Правое');
  assert.equal(oppositeDirection('Правое'), 'Левое');
  assert.equal(oppositeDirection(''), '', 'пустое остаётся пустым');
  assert.equal(oppositeDirection(undefined), '');
  assert.equal(oppositeDirection(' Левое '), 'Правое', 'пробелы не мешают');
});

test('без ручки: снаружи вершина зеркалится вместе со створкой', () => {
  const s = sashWithoutHandle('Левое');
  const inside = triangleSpot(s, false);
  const outside = triangleSpot(s, true);
  const want = W - inside.spot.apexX;
  assert.ok(Math.abs(outside.spot.apexX - want) < 0.01,
    `вершина ${inside.spot.apexX} → ${outside.spot.apexX}, ожидали ${want}`);
});

test('без ручки: снаружи сторона вершины переворачивается', () => {
  const s = sashWithoutHandle('Левое');
  const inside = triangleSpot(s, false);
  const outside = triangleSpot(s, true);
  assert.notEqual(outside.spot.side, inside.spot.side, 'сторона перевернулась');
});

test('без ручки: снаружи вершина остаётся на внутренней кромке профиля', () => {
  const s = sashWithoutHandle('Левое');
  const { spot, leaf } = triangleSpot(s, true);
  const edge = spot.side === 'right'
    ? leaf.x2 - PROFILE_WIDTHS.sash
    : leaf.x1 + PROFILE_WIDTHS.sash;
  assert.ok(Math.abs(spot.apexX - edge) < 0.01,
    `вершина ${spot.apexX} на кромке ${edge}`);
});

test('без ручки: снаружи он на другой стороне створки, чем изнутри', () => {
  const s = sashWithoutHandle('Левое');
  const inside = triangleSpot(s, false);
  const outside = triangleSpot(s, true);
  const midIn = (inside.leaf.x1 + inside.leaf.x2) / 2;
  const midOut = (outside.leaf.x1 + outside.leaf.x2) / 2;
  assert.equal(inside.spot.apexX > midIn, true, 'изнутри вершина справа');
  assert.equal(outside.spot.apexX > midOut, false, 'снаружи — слева');
});

test('без ручки: «Правое» зеркалится так же', () => {
  const s = sashWithoutHandle('Правое');
  const inside = triangleSpot(s, false);
  const outside = triangleSpot(s, true);
  assert.ok(Math.abs(outside.spot.apexX - (W - inside.spot.apexX)) < 0.01,
    'вершина зеркалится');
  assert.notEqual(outside.spot.side, inside.spot.side, 'сторона перевернулась');
});

test('без ручки: высота вершины при зеркалировании не меняется', () => {
  const s = sashWithoutHandle('Левое');
  const inside = triangleSpot(s, false);
  const outside = triangleSpot(s, true);
  assert.equal(outside.spot.y, inside.spot.y, 'зеркало только по X');
});

test('без ручки: вершина та же, что была бы у створки с ручкой', () => {
  // Треугольник не должен зависеть от того, выбрана ли модель ручки:
  // он показывает направление открывания, а не наличие фурнитуры.
  const withH = withConstructive(() => {
    const x = createSchema(W, W);
    splitContour(x, 1, 'v', 700, { offset: 0, from: 0, to: W });
    toggleSash(x, 2);
    const c = x.constructions.find((y) => y.cnstr === 2);
    c.direction = 'Левое';
    c.handle = 'h-skoba';
    return x;
  });
  const withoutH = sashWithoutHandle('Левое');
  const a = triangleSpot(withH, true).spot;
  const b = triangleSpot(withoutH, true).spot;
  assert.ok(Math.abs(a.apexX - b.apexX) < 0.01,
    `с ручкой ${a.apexX}, без ручки ${b.apexX} — должны совпадать`);
});
