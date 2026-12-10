/**
 * Дыра при последовательности импостов «верт + верт + гориз + верт».
 *
 * Была ошибка: applyCrossings исключал из проверки пересечений уже разрезанные
 * части (splitOf). Третий вертикальный импост не резал ранее разрезанный
 * горизонтальный: у ригеля оставалось 3 части, а сегментов оси становилось 4.
 * recomputeSplitImpostSpans раскладывает части по сегментам подряд, поэтому
 * при расхождении количеств он схлопывал ригель в один сегмент — справа от
 * нового импоста оставалась дыра: ни ригеля, ни стекла.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSchema, splitContour, layoutContours, buildGeometry,
  splitCrossedLeaves, applyCrossings, openingOf,
  CONSTRUCTIVE_DEFAULTS, setConstructive, PROFILE_WIDTHS,
} from '../src/core/schemaBuilder.js';

/** То же, что делает перо в интерфейсе. */
function penIn(s, dir, pos) {
  const host = layoutContours(s)
    .filter((l) => (dir === 'v' ? pos > l.x1 + 2 && pos < l.x2 - 2 : pos > l.y1 + 2 && pos < l.y2 - 2))
    .sort((a, b) => (dir === 'v' ? (a.x2 - a.x1) - (b.x2 - b.x1) : (a.y2 - a.y1) - (b.y2 - b.y1)))[0];
  if (!host) return false;
  const local = Math.round(dir === 'v' ? pos - host.x1 : pos - host.y1);
  const offset = dir === 'v' ? host.x1 : host.y1;
  const c = s.constructions.find((x) => x.cnstr === host.cnstr);
  splitContour(s, host.cnstr, dir, local, {
    offset, from: 0, to: dir === 'v' ? Math.round(c?.y ?? 0) : Math.round(c?.x ?? 0),
  });
  splitCrossedLeaves(s);
  applyCrossings(s);
  return true;
}

/**
 * Незакрытые точки проёма: не полость и не импост.
 * Сканируем сеткой 5 мм — этого хватает, чтобы поймать дыру любого размера.
 */
function uncovered(schema) {
  const geo = buildGeometry(schema);
  const leaves = layoutContours(schema);
  const iw = PROFILE_WIDTHS.impost;
  const fr = PROFILE_WIDTHS.frame;
  const W = schema.width;
  const H = schema.height;
  const covered = (x, y) => {
    for (const i of geo.imposts) {
      const v = Math.abs(i.x1 - i.x2) < 2;
      const lo = v ? Math.min(i.y1, i.y2) : Math.min(i.x1, i.x2);
      const hi = v ? Math.max(i.y1, i.y2) : Math.max(i.x1, i.x2);
      const axis = v ? i.x1 : i.y1;
      const along = v ? y : x;
      const across = v ? x : y;
      if (Math.abs(across - axis) <= iw / 2 && along >= lo - 1 && along <= hi + 1) return true;
    }
    for (const l of leaves) {
      if (x >= l.x1 && x <= l.x2 && y >= l.y1 && y <= l.y2) return true;
    }
    return false;
  };
  const bad = [];
  for (let y = fr; y <= H - fr; y += 5) {
    for (let x = fr; x <= W - fr; x += 5) {
      if (!covered(x, y)) bad.push({ x, y });
    }
  }
  return bad;
}

function withConstructive(fn) {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS });
  try { return fn(); } finally { setConstructive(saved); }
}

/** Схема из бага: верт + верт + гориз + верт. */
function buildBugSequence(W = 1400, H = 1400) {
  const s = createSchema(W, H);
  penIn(s, 'v', 328);
  penIn(s, 'v', 576);
  penIn(s, 'h', 434);
  penIn(s, 'v', 997);
  return s;
}

test('импосты: верт+верт+гориз+верт не оставляет дыр', () => {
  withConstructive(() => {
    const s = buildBugSequence();
    const bad = uncovered(s);
    assert.equal(bad.length, 0,
      'незакрытых точек ' + bad.length + (bad.length ? ', первая ' + bad[0].x + ',' + bad[0].y : ''));
  });
});

test('импосты: после этой последовательности полости покрывают проём', () => {
  withConstructive(() => {
    const s = buildBugSequence();
    const leaves = layoutContours(s);
    assert.equal(leaves.length, 8, 'четыре колонки × два ряда');
    // Сумма площадей полостей + импостов должна покрыть проём без пропусков
    const geo = buildGeometry(s);
    assert.equal(geo.glasses.length, 8, 'по стеклу в каждой полости');
    for (const g of geo.glasses) {
      assert.ok(g.w > 10 && g.h > 10, `стекло не вырождено: ${Math.round(g.w)}×${Math.round(g.h)}`);
    }
  });
});

test('импосты: горизонтальный режется по КАЖДОЙ вертикали', () => {
  withConstructive(() => {
    const s = buildBugSequence();
    const horiz = buildGeometry(s).imposts.filter((i) => Math.abs(i.y1 - i.y2) < 2);
    // Три вертикали делят ригель на четыре части
    assert.equal(horiz.length, 4,
      'частей ригеля: ' + horiz.length + ' (' + horiz.map((h) => Math.round(h.x1) + '..' + Math.round(h.x2)).join(', ') + ')');
    // Части идут подряд, без разрыва по всей ширине проёма
    const sorted = horiz.map((h) => [Math.min(h.x1, h.x2), Math.max(h.x1, h.x2)]).sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < sorted.length; i += 1) {
      const gap = sorted[i][0] - sorted[i - 1][1];
      assert.ok(gap >= 0 && gap < 130, `между частями ${i - 1} и ${i} разрыв ${Math.round(gap)} мм`);
    }
  });
});

test('импосты: ригель доходит до правого края проёма', () => {
  withConstructive(() => {
    const s = buildBugSequence();
    const horiz = buildGeometry(s).imposts.filter((i) => Math.abs(i.y1 - i.y2) < 2);
    const right = Math.max(...horiz.map((h) => Math.max(h.x1, h.x2)));
    // Ригель идёт от кромки проёма до кромки, с отступом impostEdgeInset
    const op = openingOf(s);
    const edge = op.x2 + (PROFILE_WIDTHS.impostEdgeInset ?? 0);
    assert.ok(Math.abs(right - edge) < 2,
      'правый конец ригеля ' + Math.round(right) + ', ожидали ' + Math.round(edge));
  });
});

test('импосты: обратный порядок тоже без дыр', () => {
  withConstructive(() => {
    const s = createSchema(1400, 1400);
    penIn(s, 'v', 997);
    penIn(s, 'h', 434);
    penIn(s, 'v', 576);
    penIn(s, 'v', 328);
    assert.equal(uncovered(s).length, 0, 'дыр нет');
  });
});

test('импосты: чередование гориз/верт без дыр', () => {
  withConstructive(() => {
    const s = createSchema(1600, 1400);
    penIn(s, 'v', 400);
    penIn(s, 'h', 500);
    penIn(s, 'v', 800);
    penIn(s, 'h', 900);
    penIn(s, 'v', 1200);
    assert.equal(uncovered(s).length, 0, 'дыр нет');
  });
});

test('импосты: части одного ригеля в одной группе splitOf', () => {
  withConstructive(() => {
    const s = buildBugSequence();
    const horiz = s.coordinates.filter((c) => c.elm_type === 'Импост'
      && Math.abs(c.y1 - c.y2) < 2);
    assert.equal(horiz.length, 4, 'четыре части');
    const roots = new Set(horiz.map((h) => h.splitOf));
    assert.equal(roots.size, 1,
      'все части должны ссылаться на один корень, а не на разные: ' + [...roots].join(', '));
  });
});

test('импосты: повторный applyCrossings ничего не ломает', () => {
  withConstructive(() => {
    const s = buildBugSequence();
    const before = buildGeometry(s).imposts.length;
    applyCrossings(s);
    applyCrossings(s);
    assert.equal(buildGeometry(s).imposts.length, before, 'число импостов стабильно');
    assert.equal(uncovered(s).length, 0, 'дыр нет после повторных вызовов');
  });
});
