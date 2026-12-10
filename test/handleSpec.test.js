/**
 * Ручки в спецификации и вершина треугольника открывания.
 *
 * 1. Ручка — отдельная позиция спецификации, а не часть фурнитуры.
 * 2. Вершина треугольника приходит на ВНУТРЕННЮЮ кромку профиля створки
 *    (со стороны стекла), а не в его середину и не на стекло.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  createSchema, splitContour, buildGeometry, toggleSash, handleSpot, handleSideOf,
  PROFILE_WIDTHS, CONSTRUCTIVE_DEFAULTS, setConstructive,
} from '../src/core/schemaBuilder.js';
import { buildSpecification } from '../src/core/specification.js';
import { handlesFromSchema, adaptGeometry } from '../src/app/server.js';

const SASH = 81;

function withConstructive(fn) {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS, frame: 66, impost: 80, sash: SASH });
  try { return fn(); } finally { setConstructive(saved); }
}

// ─── 1. Вершина треугольника ───

test('вершина: приходит на внутреннюю кромку профиля створки', () => {
  withConstructive(() => {
    const s = createSchema(1400, 1400);
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(s, 2);
    const leaf = buildGeometry(s).contours.find((c) => c.cnstr === 2);

    const right = handleSpot(leaf, 'Левое', 0);
    assert.equal(right.side, 'right');
    assert.equal(right.apexX, leaf.x2 - SASH,
      '«Левое»: вершина на внутренней кромке правого профиля');

    const left = handleSpot(leaf, 'Правое', 0);
    assert.equal(left.side, 'left');
    assert.equal(left.apexX, leaf.x1 + SASH,
      '«Правое»: вершина на внутренней кромке левого профиля');
  });
});

test('вершина: глубже ручки, то есть внутрь профиля', () => {
  withConstructive(() => {
    const s = createSchema(1400, 1400);
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(s, 2);
    const leaf = buildGeometry(s).contours.find((c) => c.cnstr === 2);
    const spot = handleSpot(leaf, 'Левое', 0);
    // Ручка на середине профиля, вершина — на его внутренней кромке:
    // вершина ближе к центру створки.
    assert.ok(spot.apexX < spot.x, 'вершина левее ручки (внутрь)');
    assert.ok(Math.abs(spot.x - spot.apexX - SASH / 2) < 0.01,
      'расстояние ручка→вершина равно половине профиля');
  });
});

test('вершина: не выходит на стекло и не заходит в середину профиля', () => {
  withConstructive(() => {
    const s = createSchema(1400, 1400);
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(s, 2);
    const leaf = buildGeometry(s).contours.find((c) => c.cnstr === 2);
    const spot = handleSpot(leaf, 'Левое', 0);
    // Внутренняя кромка профиля — это граница стекла и дерева
    assert.ok(spot.apexX > leaf.x1 && spot.apexX < leaf.x2, 'вершина внутри створки');
    assert.ok(spot.apexX >= leaf.x2 - SASH, 'не заходит за профиль на стекло');
    assert.ok(spot.apexX < leaf.x2 - SASH / 2, 'и не остаётся в середине профиля');
  });
});

test('вершина: высота та же, что у ручки', () => {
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

test('вершина: сторона совпадает со стороной ручки', () => {
  for (const dir of ['Левое', 'Правое', '']) {
    withConstructive(() => {
      const s = createSchema(1400, 1400);
      splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
      toggleSash(s, 2);
      const leaf = buildGeometry(s).contours.find((c) => c.cnstr === 2);
      const spot = handleSpot(leaf, dir, 0);
      const mid = (leaf.x1 + leaf.x2) / 2;
      const apexRight = spot.apexX > mid;
      assert.equal(apexRight, spot.side === 'right',
        `${dir}: вершина и ручка на одной стороне`);
    });
  }
});

// ─── 2. Ручки в спецификации ───

function memDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE viz_elements (
    ref TEXT PRIMARY KEY, code TEXT, name TEXT, predefined_name TEXT,
    svg_path TEXT, rotate REAL, offset REAL, side TEXT, elm_side INTEGER,
    cx REAL, cy REAL, angle_hor REAL, priority INTEGER, mode INTEGER, created_at TEXT
  )`);
  db.prepare('INSERT INTO viz_elements (ref, code, name) VALUES (?,?,?)')
    .run('h-skoba', '000000006', 'Ручка скоба');
  db.prepare('INSERT INTO viz_elements (ref, code, name) VALUES (?,?,?)')
    .run('h-okno', '000000005', 'Ручка оконная');
  return db;
}

test('ручки: одна створка — одна позиция', () => {
  const db = memDb();
  const s = withConstructive(() => {
    const x = createSchema(1400, 1400);
    splitContour(x, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(x, 2);
    x.constructions.find((c) => c.cnstr === 2).handle = 'h-skoba';
    return x;
  });
  const list = handlesFromSchema(s, db);
  assert.equal(list.length, 1, 'одна модель');
  assert.equal(list[0].name, 'Ручка скоба', 'имя из базы визуализации');
  assert.equal(list[0].article, '000000006', 'артикул из базы');
  assert.equal(list[0].qty, 1, 'одна створка');
  assert.deepEqual(list[0].sashes, [2]);
});

test('ручки: две створки одной моделью — количество 2', () => {
  const db = memDb();
  const s = withConstructive(() => {
    const x = createSchema(1400, 1400);
    splitContour(x, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(x, 2);
    toggleSash(x, 3);
    x.constructions.find((c) => c.cnstr === 2).handle = 'h-skoba';
    x.constructions.find((c) => c.cnstr === 3).handle = 'h-skoba';
    return x;
  });
  const list = handlesFromSchema(s, db);
  assert.equal(list.length, 1, 'одна строка на модель');
  assert.equal(list[0].qty, 2, 'две створки');
  assert.deepEqual(list[0].sashes.sort(), [2, 3]);
});

test('ручки: разные модели — разные строки', () => {
  const db = memDb();
  const s = withConstructive(() => {
    const x = createSchema(1400, 1400);
    splitContour(x, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(x, 2);
    toggleSash(x, 3);
    x.constructions.find((c) => c.cnstr === 2).handle = 'h-skoba';
    x.constructions.find((c) => c.cnstr === 3).handle = 'h-okno';
    return x;
  });
  const list = handlesFromSchema(s, db);
  assert.equal(list.length, 2, 'две модели — две строки');
  assert.deepEqual(list.map((h) => h.name).sort(), ['Ручка оконная', 'Ручка скоба']);
});

test('ручки: у глухой полости ручки нет', () => {
  const db = memDb();
  const s = withConstructive(() => {
    const x = createSchema(1400, 1400);
    splitContour(x, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(x, 2);
    x.constructions.find((c) => c.cnstr === 2).handle = 'h-skoba';
    // правой полости ручку не ставим — она глухая
    return x;
  });
  const list = handlesFromSchema(s, db);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].sashes, [2], 'только створка');
});

test('ручки: fix_ruch = -1 исключает створку из спецификации', () => {
  const db = memDb();
  const s = withConstructive(() => {
    const x = createSchema(1400, 1400);
    splitContour(x, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(x, 2);
    const c = x.constructions.find((y) => y.cnstr === 2);
    c.handle = 'h-skoba';
    c.fix_ruch = -1;
    return x;
  });
  assert.equal(handlesFromSchema(s, db).length, 0, '«ручки нет» — строки нет');
});

test('ручки: наследование от родительского контура', () => {
  const db = memDb();
  const s = withConstructive(() => {
    const x = createSchema(1400, 1400);
    splitContour(x, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    x.constructions.find((c) => c.cnstr === 1).handle = 'h-skoba';
    toggleSash(x, 2);
    return x;
  });
  const list = handlesFromSchema(s, db);
  assert.equal(list.length, 1, 'унаследованная ручка попала в спецификацию');
});

test('ручки: неизвестная модель не выдумывает имя', () => {
  const db = memDb();
  const s = withConstructive(() => {
    const x = createSchema(1400, 1400);
    splitContour(x, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(x, 2);
    x.constructions.find((c) => c.cnstr === 2).handle = 'нет-такой';
    return x;
  });
  const list = handlesFromSchema(s, db);
  assert.equal(list.length, 1);
  assert.match(list[0].name, /не найдена/, 'честно сообщаем, а не придумываем');
});

test('ручки: строка появляется в спецификации с количеством и единицей', () => {
  const db = memDb();
  const s = withConstructive(() => {
    const x = createSchema(1400, 1400);
    splitContour(x, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(x, 2);
    x.constructions.find((c) => c.cnstr === 2).handle = 'h-skoba';
    return x;
  });
  const geo = adaptGeometry(buildGeometry(s), s);
  const catalog = {
    profiles: { f: { article: 'F', name: 'Рама', pricePerMeter: 100 } },
    hardware: {},
    glazing: {},
  };
  const spec = buildSpecification(geo, catalog, { handles: handlesFromSchema(s, db) });
  const line = spec.lines.find((l) => l.kind === 'handle');
  assert.ok(line, 'строка ручки есть в спецификации');
  assert.equal(line.name, 'Ручка скоба');
  assert.equal(line.unit, 'шт', 'ручки считаются штуками');
  assert.equal(line.qty, 1);
  assert.equal(line.article, '000000006');
});

test('ручки: нулевая цена даёт предупреждение, а не тихую нулевую строку', () => {
  const db = memDb();
  const s = withConstructive(() => {
    const x = createSchema(1400, 1400);
    splitContour(x, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(x, 2);
    x.constructions.find((c) => c.cnstr === 2).handle = 'h-skoba';
    return x;
  });
  const geo = adaptGeometry(buildGeometry(s), s);
  const catalog = { profiles: {}, hardware: {}, glazing: {} };
  const spec = buildSpecification(geo, catalog, { handles: handlesFromSchema(s, db) });
  const w = spec.warnings.find((x) => x.part === 'handle');
  assert.ok(w, 'предупреждение о цене ручки есть');
  assert.match(w.message, /Ручка скоба/);
});

test('ручки: без ручек спецификация не получает пустых строк', () => {
  const db = memDb();
  const s = withConstructive(() => {
    const x = createSchema(1400, 1400);
    splitContour(x, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    return x;
  });
  const geo = adaptGeometry(buildGeometry(s), s);
  const spec = buildSpecification(geo, { profiles: {}, hardware: {}, glazing: {} },
    { handles: handlesFromSchema(s, db) });
  assert.equal(spec.lines.filter((l) => l.kind === 'handle').length, 0);
  assert.equal(spec.warnings.filter((x) => x.part === 'handle').length, 0);
});
