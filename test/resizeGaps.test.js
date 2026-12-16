import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createSchema, splitContour, splitCrossedLeaves, applyCrossings, toggleSash,
  layoutContours, buildGeometry, resizeSchema, setConstructive,
  CONSTRUCTIVE_DEFAULTS, rebuildContourSizes, removeImpostFromSchema,
} from '../src/core/schemaBuilder.js';

/**
 * Разрывы при изменении габарита.
 *
 * Полость створки и импост отсчитываются от одних и тех же осей, но зазор
 * между ними задан конструктивом (половина ширины импоста), а не пропорцией
 * габарита. Если при смене ширины масштабировать и полость, и импост, зазор
 * растёт вместе с окном — на чертеже появляется белая полоса между створкой
 * и импостом.
 */

const R = (v) => Math.round(v * 10) / 10;

function fresh() {
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS });
}

/** Добавить вертикальный импост в позицию x (мм от левого края). */
function addImpostV(s, x) {
  const host = layoutContours(s)
    .filter((l) => x > l.x1 + 2 && x < l.x2 - 2)
    .sort((a, b) => (a.x2 - a.x1) - (b.x2 - b.x1))[0];
  if (!host) return false;
  const c = s.constructions.find((v) => v.cnstr === host.cnstr);
  splitContour(s, host.cnstr, 'v', Math.round(x - host.x1), {
    offset: host.x1, from: 0, to: Math.round(c?.y ?? s.height),
  });
  splitCrossedLeaves(s);
  applyCrossings(s);
  return true;
}

/** Добавить горизонтальный импост в позицию y. */
function addImpostH(s, y) {
  const host = layoutContours(s)
    .filter((l) => y > l.y1 + 2 && y < l.y2 - 2)
    .sort((a, b) => (a.y2 - a.y1) - (b.y2 - b.y1))[0];
  if (!host) return false;
  splitContour(s, host.cnstr, 'h', Math.round(y - host.y1), {
    offset: host.y1, from: 0, to: Math.round(host.x2 - host.x1),
  });
  splitCrossedLeaves(s);
  applyCrossings(s);
  return true;
}

/**
 * Зазоры от каждой полости до ближайшего импоста справа и сверху.
 * Именно они видны на чертеже как разрыв.
 */
function gaps(s) {
  const geo = buildGeometry(s);
  const iv = geo.imposts.filter((i) => i.dir === 'v').map((i) => i.pos).sort((a, b) => a - b);
  const ih = geo.imposts.filter((i) => i.dir === 'h').map((i) => i.pos).sort((a, b) => a - b);
  return layoutContours(s).sort((a, b) => a.x1 - b.x1).map((l) => {
    const right = iv.find((p) => p > l.x2 - 0.5);
    const up = ih.find((p) => p > l.y2 - 0.5);
    return {
      kind: l.kind,
      gapR: right === undefined ? null : R(right - l.x2),
      gapU: up === undefined ? null : R(up - l.y2),
    };
  });
}

function assertGapsKept(label, build, newW, newH) {
  const before = gaps(build());
  const s = build();
  resizeSchema(s, newW ?? s.width, newH ?? s.height);
  applyCrossings(s);
  const after = gaps(s);
  assert.equal(after.length, before.length, `${label}: число полостей изменилось`);
  for (const [i, a] of after.entries()) {
    assert.equal(a.gapR, before[i].gapR, `${label}: зазор справа у полости ${i}`);
    assert.equal(a.gapU, before[i].gapU, `${label}: зазор сверху у полости ${i}`);
  }
}

// ─── Один импост ───

test('разрыв: зазор до импоста не меняется при увеличении ширины', () => {
  fresh();
  const build = () => {
    const s = createSchema(1640, 2655);
    addImpostV(s, 1105);
    const leaf = layoutContours(s).filter((l) => l.kind === 0).sort((a, b) => a.x1 - b.x1)[0];
    if (leaf) toggleSash(s, leaf.cnstr);
    return s;
  };
  // Зазор задан конструктивом (половина ширины импоста), поэтому конкретное
  // число зависит от настроек — проверяем постоянство, а не значение.
  const s0 = build();
  const g0 = gaps(s0);
  const baseGap = g0[0].gapR;
  assert.ok(baseGap > 0, 'между створкой и импостом есть зазор');

  assertGapsKept('1640→2000', build, 2000, 2655);

  const s1 = build();
  resizeSchema(s1, 2000, 2655);
  assert.equal(gaps(s1)[0].gapR, baseGap, 'зазор не изменился');
});

test('разрыв: зазор не меняется при уменьшении ширины', () => {
  fresh();
  const build = () => {
    const s = createSchema(2000, 2655);
    addImpostV(s, 1100);
    return s;
  };
  assertGapsKept('2000→1400', build, 1400, 2655);
});

test('разрыв: зазор не меняется при изменении высоты', () => {
  fresh();
  const build = () => {
    const s = createSchema(2000, 2655);
    addImpostH(s, 1400);
    return s;
  };
  assertGapsKept('2655→3400', build, 2000, 3400);
});

test('разрыв: два импоста — оба зазора сохраняются', () => {
  fresh();
  const build = () => {
    const s = createSchema(2000, 2655);
    addImpostV(s, 700);
    addImpostV(s, 1300);
    return s;
  };
  assertGapsKept('2 импоста', build, 2600, 2655);
});

test('разрыв: три импоста и горизонтальный — зазоры сохраняются', () => {
  fresh();
  const build = () => {
    const s = createSchema(2400, 2655);
    addImpostV(s, 600);
    addImpostV(s, 1200);
    addImpostV(s, 1800);
    addImpostH(s, 1300);
    return s;
  };
  assertGapsKept('3 верт + 1 гориз', build, 3000, 2655);
});

test('разрыв: возврат к исходной ширине даёт исходную геометрию', () => {
  fresh();
  const s = createSchema(1640, 2655);
  addImpostV(s, 1105);
  const before = gaps(s);
  resizeSchema(s, 2000, 2655);
  resizeSchema(s, 1640, 2655);
  assert.deepEqual(gaps(s), before);
});

// ─── Удаление импоста и изменение размера ───
//
// Половина разрезанного импоста хранит собственные торцы. После увеличения
// ширины они остаются от прежнего габарита, и половина «заезжает» на соседнюю
// полость: та ошибочно делится, хотя импоста в ней нет. На чертеже — разрыв
// заполнения на месте удалённого импоста.

/** Крест 1400×1400: вертикаль 615, горизонталь 700 (разрезана на две части). */
function cross1400() {
  const s = createSchema(1400, 1400);
  addImpostV(s, 615);
  addImpostH(s, 700);
  return s;
}

/** Левая половина горизонтали (та, что в левой полости). */
function leftHorizHalf(s) {
  return s.coordinates.find((c) => c.elm_type === 'Импост' && c.dir === 'h' && c.x1 < 600);
}

/** Полости одной колонки не должны иметь разрыва без импоста на границе. */
function columnGaps(s) {
  const leaves = layoutContours(s);
  const geo = buildGeometry(s);
  const out = [];
  for (let i = 0; i < leaves.length; i += 1) {
    for (let j = i + 1; j < leaves.length; j += 1) {
      const a = leaves[i]; const b = leaves[j];
      if (Math.abs(a.x1 - b.x1) > 2 || Math.abs(a.x2 - b.x2) > 2) continue;
      const top = a.y2 < b.y1 ? a : b;
      const bot = top === a ? b : a;
      if (bot.y1 - top.y2 <= 1) continue;
      const covered = geo.imposts.some((im) => im.dir === 'h'
        && im.pos > top.y2 - 1 && im.pos < bot.y1 + 1
        && Math.min(im.x2, top.x2) - Math.max(im.x1, top.x1) > 1);
      if (!covered) out.push(top.cnstr + '↔' + bot.cnstr);
    }
  }
  return out;
}

test('разрыв: удалили половину горизонтали и увеличили ширину 1400→2000', () => {
  fresh();
  const s = cross1400();
  const left = leftHorizHalf(s);
  assert.ok(left, 'левая половина горизонтали найдена');
  removeImpostFromSchema(s, left);
  resizeSchema(s, 2000, 1400);

  const leaves = layoutContours(s);
  assert.equal(leaves.length, 3, 'слева одна полость на всю высоту, справа две');
  // Левая полость — на всю высоту: именно её разрывало на две части.
  const leftLeaf = leaves.find((l) => l.x2 < 900);
  assert.ok(leftLeaf, 'левая полость есть');
  assert.ok(Math.abs((leftLeaf.y2 - leftLeaf.y1) - 1400) < 2,
    `левая полость на всю высоту: ${leftLeaf.y2 - leftLeaf.y1}`);

  const gl = buildGeometry(s).glasses;
  assert.equal(gl.length, 3, 'три стекла: одно слева, два справа');
  const leftGlass = gl.find((g) => g.cnstr === leftLeaf.cnstr);
  assert.ok(leftGlass && leftGlass.h > 1100, 'слева одно высокое стекло: ' + (leftGlass && leftGlass.h));
  assert.ok(!gl.some((g) => g.w < 1 || g.h < 1), 'нет вырожденных стёкол');
  assert.deepEqual(columnGaps(s), [], 'в колонках нет разрывов без импоста');
});

test('разрыв: после роста ширины удалили половину горизонтали и изменили ширину ещё раз', () => {
  fresh();
  const s = cross1400();
  resizeSchema(s, 2000, 1400);
  const left = leftHorizHalf(s);
  assert.ok(left, 'левая половина горизонтали найдена');
  removeImpostFromSchema(s, left);
  resizeSchema(s, 1600, 1400);

  const leaves = layoutContours(s);
  assert.equal(leaves.length, 3, 'три полости');
  const leftLeaf = leaves.find((l) => l.x2 < 900);
  assert.ok(leftLeaf && Math.abs((leftLeaf.y2 - leftLeaf.y1) - 1400) < 2,
    'левая полость на всю высоту');
  const gl = buildGeometry(s).glasses;
  assert.equal(gl.length, 3, 'три стекла без лишнего деления');
  assert.deepEqual(columnGaps(s), [], 'в колонках нет разрывов без импоста');
});

test('разрыв: удалили половину вертикали и увеличили высоту 1400→2000', () => {
  fresh();
  // Горизонталь ставим первой — вертикаль разрезается на две части.
  const s = createSchema(1400, 1400);
  addImpostH(s, 700);
  addImpostV(s, 615);
  const top = s.coordinates
    .filter((c) => c.elm_type === 'Импост' && c.dir === 'v')
    .sort((a, b) => a.y1 - b.y1)[0];
  assert.ok(top, 'верхняя половина вертикали найдена');
  removeImpostFromSchema(s, top);
  resizeSchema(s, 1400, 2000);

  const leaves = layoutContours(s);
  assert.equal(leaves.length, 3, 'сверху одна полость во всю ширину, снизу две');
  // Верхняя полость начинается от верха изделия (y1 = 0) и занимает всю ширину.
  const topLeaf = leaves.find((l) => l.y1 < 1);
  assert.ok(topLeaf && Math.abs((topLeaf.x2 - topLeaf.x1) - 1400) < 2,
    'верхняя полость на всю ширину');
  assert.equal(buildGeometry(s).glasses.length, 3, 'три стекла');
});

// ─── Корректность самой пересборки ───

test('разрыв: resizeSchema возвращает схему и обновляет габарит', () => {
  fresh();
  const s = createSchema(1640, 2655);
  const out = resizeSchema(s, 2000, 3000);
  assert.equal(out, s, 'возвращается та же схема');
  assert.equal(s.width, 2000);
  assert.equal(s.height, 3000);
});

test('разрыв: без импостов изменение ширины просто тянет полость', () => {
  fresh();
  const s = createSchema(1400, 1400);
  resizeSchema(s, 2000, 1400);
  const leaves = layoutContours(s).filter((l) => l.kind === 0);
  assert.equal(leaves.length, 1);
  assert.equal(R(leaves[0].x2 - leaves[0].x1), 2000);
});

test('разрыв: полости не перекрываются и не вырождаются после resize', () => {
  fresh();
  const s = createSchema(2000, 2655);
  addImpostV(s, 700);
  addImpostV(s, 1300);
  addImpostH(s, 1400);
  resizeSchema(s, 2600, 3200);
  const leaves = layoutContours(s).filter((l) => l.kind === 0);
  for (const l of leaves) {
    assert.ok(l.x2 - l.x1 > 1, `полость ${l.cnstr} не выродилась по ширине`);
    assert.ok(l.y2 - l.y1 > 1, `полость ${l.cnstr} не выродилась по высоте`);
  }
  // Никакие две полости не накладываются
  for (let i = 0; i < leaves.length; i++) {
    for (let j = i + 1; j < leaves.length; j++) {
      const a = leaves[i]; const b = leaves[j];
      const overlapX = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
      const overlapY = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
      assert.ok(!(overlapX > 1 && overlapY > 1), `полости ${a.cnstr} и ${b.cnstr} перекрываются`);
    }
  }
});

test('разрыв: rebuildContourSizes вызывается из resizeSchema', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/core/schemaBuilder.js', import.meta.url), 'utf8');
  const at = src.indexOf('export function resizeSchema');
  const body = src.slice(at, src.indexOf('export function', at + 10));
  assert.match(body, /rebuildContourSizes\(schema\)/, 'пересборка полостей от осей импостов');
});

test('разрыв: копия движка в public совпадает с src', async () => {
  const { readFileSync } = await import('node:fs');
  const a = readFileSync(new URL('../src/core/schemaBuilder.js', import.meta.url), 'utf8');
  const b = readFileSync(new URL('../public/schemaBuilder.js', import.meta.url), 'utf8');
  assert.equal(a, b, 'public/schemaBuilder.js должен быть точной копией');
});

test('разрыв: сохранённая испорченная схема чинится при загрузке', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  // Старые заказы уже лежат в базе с растянутыми полостями. При открытии
  // схема проходит через attachSchemaDefaults — там и пересобираем полости.
  const at = app.indexOf('function attachSchemaDefaults');
  const body = app.slice(at, app.indexOf('function recalcCells'));
  assert.match(body, /rebuildContourSizes\(sch\)/, 'полости пересобираются при загрузке');
  assert.match(app, /resizeSchema, rebuildContourSizes/, 'функция импортирована');
});

test('разрыв: пересборка идемпотентна', () => {
  fresh();
  const s = createSchema(2000, 2655);
  addImpostV(s, 1100);
  addImpostH(s, 1400);
  const once = gaps(s);
  rebuildContourSizes(s);
  const twice = gaps(s);
  rebuildContourSizes(s);
  const thrice = gaps(s);
  assert.deepEqual(twice, once, 'второй вызов не меняет геометрию');
  assert.deepEqual(thrice, once, 'третий вызов не меняет геометрию');
});
