/**
 * Отверстия под ручку на эскизе.
 *
 * Пока модель ручки не выбрана, на створке рисуется условное обозначение мест
 * крепления: три кружка друг над другом — два винта ⌀10 мм и ось ручки ⌀12 мм
 * между ними. Центры крайних отверстий разнесены на 43 мм, среднее стоит
 * посередине. Ось кружков идёт по центру вертикального профиля створки,
 * центр среднего кружка — на высоте ручки.
 *
 * Размеры НАСТОЯЩИЕ: никакого минимального экранного размера и увеличения нет.
 * Заливка чуть темнее рамы, контур ещё темнее заливки, толщина 1 px.
 *
 * Проверяем операции рисования: подменяем канву и разбираем окружности,
 * у которых контур отличается от цвета выделения — других таких на чертеже нет.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { drawSchema } from '../public/schemaRender.js';
import { createSchema, splitContour, toggleSash, buildGeometry, handleSpot, KIND_SASH, PROFILE_WIDTHS }
  from '../src/core/schemaBuilder.js';

// Цвет выделения — по нему отличаем отверстия от рамки выделения контура
const SELECT = '#1f6feb';

/** Канва-двойник: запоминает окружности вместе с их стилем. */
function mockCtx() {
  const arcs = [];
  let cur = null;
  const state = { strokeStyle: '#000', lineWidth: 1, fillStyle: '#000' };

  const api = {
    canvas: { width: 1200, height: 1200 },
    beginPath() { cur = null; },
    moveTo() {},
    lineTo() {},
    closePath() {},
    rect() {},
    arc(x, y, r) {
      cur = {
        x, y, r,
        stroke: state.strokeStyle,
        fill: state.fillStyle,
        lw: state.lineWidth,
      };
    },
    fill() {},
    stroke() { if (cur) arcs.push(cur); },
    measureText() { return { width: 20 }; },
    createLinearGradient() { return { addColorStop() {} }; },
  };

  return {
    ctx: new Proxy(api, {
      get(target, key) {
        if (key in state) return state[key];
        if (key in target) return target[key];
        return () => {};
      },
      set(target, key, value) {
        if (key in state) state[key] = value;
        else target[key] = value;
        return true;
      },
    }),
    arcs,
  };
}

/**
 * Схема: рама с импостом + створка в правой полости.
 *
 * Фурнитура по умолчанию НАЗНАЧЕНА: отверстия — признак оснащённой створки,
 * к неоснащённой ручку прикручивать не к чему. Чтобы проверить обратное,
 * передайте furn = null.
 */
function sashSchema(direction = 'Левое', hRuch = 0, furn = 'furn-preset') {
  const s = createSchema(1200, 2400);
  const { parts } = splitContour(s, 1, 'v', 600);
  toggleSash(s, parts[1].cnstr);
  const sash = s.constructions.find((c) => c.kind === KIND_SASH);
  assert.ok(sash, 'створка есть');
  sash.direction = direction;
  if (furn) sash.furn = furn;
  if (hRuch) sash.h_ruch = hRuch;
  return { schema: s, sash };
}

/**
 * Схема с промежуточным контейнером: рама → контейнер → створка.
 *
 * Так устроены эталонные схемы: пресет фурнитуры стоит на контуре-контейнере,
 * а створка — его потомок и наследует пресет. Корень (рама) источником
 * фурнитуры не считается: он описывает изделие целиком, а не проём.
 */
function nestedSashSchema(furnOnContainer, direction = 'Левое', hRuch = 0) {
  const s = createSchema(1200, 2400);
  const a = splitContour(s, 1, 'v', 600);
  const b = splitContour(s, a.parts[1].cnstr, 'h', 1200);
  toggleSash(s, b.parts[1].cnstr);
  const sash = s.constructions.find((c) => c.kind === KIND_SASH);
  assert.ok(sash, 'створка есть');
  const container = s.constructions.find((c) => c.cnstr === sash.parent);
  assert.ok(container && container.parent !== 0, 'между рамой и створкой есть контейнер');
  sash.direction = direction;
  if (hRuch) sash.h_ruch = hRuch;
  if (furnOnContainer) container.furn = furnOnContainer;
  return { schema: s, sash, container };
}

/**
 * Нарисовать и вернуть отверстия вместе с масштабом чертежа.
 *
 * Отверстия отличаем по заливке: она не совпадает ни с цветом выделения, ни
 * с цветом профиля, и таких окружностей на чертеже ровно три на створку.
 */
function holesWithScale(schema, opts = {}) {
  const { ctx, arcs } = mockCtx();
  const tr = drawSchema(ctx, opts.size ?? 1200, opts.size ?? 1200, schema, {
    showDims: false, margin: opts.margin ?? 20, view: opts.view ?? 'inside', ...opts.extra,
  });
  // Отверстия — окружности с заливкой, отличной от цвета выделения
  const holes = arcs.filter((a) => a.stroke !== SELECT);
  return { holes, scale: tr.scale };
}

/** Только отверстия. */
function holesOf(schema, opts = {}) {
  return holesWithScale(schema, opts).holes;
}

/** Отверстия сверху вниз. */
function sortedHoles(schema, opts = {}) {
  return [...holesOf(schema, opts)].sort((a, b) => a.y - b.y);
}

// ─── Наличие и число ──────────────────────────────────────────────────

test('отверстия: без ручки рисуются три кружка', () => {
  const { schema } = sashSchema();
  assert.equal(holesOf(schema).length, 3);
});

test('отверстия: с выбранной ручкой кружков нет', () => {
  const { schema, sash } = sashSchema();
  sash.handle = 'some-handle-ref';
  // Даже если контур ручки не загружен, отверстия рисоваться не должны:
  // значок означает «место свободно под ручку»
  assert.equal(holesOf(schema).length, 0);
});

test('отверстия: на виде снаружи ручки нет, значит и отверстий нет', () => {
  const { schema } = sashSchema();
  assert.equal(holesOf(schema, { view: 'outside' }).length, 0);
});

test('отверстия: fix_ruch = -1 убирает ручку вместе с отверстиями', () => {
  const { schema, sash } = sashSchema();
  sash.fix_ruch = -1;
  assert.equal(holesOf(schema).length, 0);
});

test('отверстия: створка без направления значок всё равно получает', () => {
  // Направление открывания задаёт только СТОРОНУ, на которой стоит ручка.
  // Оснащённой створке ручка нужна и без направления, поэтому отверстия есть.
  const { schema, sash } = sashSchema();
  sash.direction = '';
  assert.equal(holesOf(schema).length, 3, 'три кружка на месте');
});

test('отверстия: без фурнитуры значка нет', () => {
  // Ручку прикручивать не к чему — отверстий быть не должно.
  const { schema } = sashSchema('Левое', 0, null);
  assert.equal(holesOf(schema).length, 0);
});

test('отверстия: без фурнитуры нет значка и при заданном направлении', () => {
  const { schema } = sashSchema('Правое', 0, null);
  assert.equal(holesOf(schema).length, 0);
});

test('отверстия: фурнитура наследуется от контура-контейнера — значок есть', () => {
  const { schema } = nestedSashSchema('container-furn-preset');
  assert.equal(holesOf(schema).length, 3, 'створка оснащена через контейнер');
});

test('отверстия: фурнитура на раме не делает створку оснащённой', () => {
  // Корень — всё изделие, а не проём. Если пресет оказался на раме, створка
  // не должна выглядеть оснащённой: иначе снять с неё фурнитуру невозможно —
  // наследование подставит пресет обратно.
  const { schema, sash } = sashSchema('Левое', 0, null);
  const root = schema.constructions.find((c) => c.kind === 0 && c.parent === 0);
  assert.ok(root, 'корень есть');
  root.furn = 'root-furn-preset';
  assert.equal(holesOf(schema).length, 0, 'значка нет: у створки своей фурнитуры нет');
  assert.equal(sash.furn ?? null, null, 'на створке фурнитура не задана');
});

test('отверстия: ось кружков совпадает с точкой установки ручки', () => {
  // Значок и ручка считаются одной функцией handleSpot, поэтому ось кружков
  // должна стоять ровно там, где встала бы ручка — иначе после выбора ручки
  // она «прыгала» бы в сторону.
  const { schema } = sashSchema('Левое');
  const holes = sortedHoles(schema);
  assert.equal(holes.length, 3);

  const geo = buildGeometry(schema);
  const leaf = geo.contours.find((c) => c.kind === KIND_SASH);
  const spot = handleSpot(leaf, 'Левое', 0);
  const tr = drawSchema(mockCtx().ctx, 1200, 1200, schema, { showDims: false, margin: 20, view: 'inside' });

  const expectedX = tr.ox + spot.x * tr.scale;
  const expectedY = tr.oy - spot.y * tr.scale;
  assert.ok(Math.abs(holes[1].x - expectedX) < 0.5,
    `ось X ${holes[1].x.toFixed(1)} против точки ручки ${expectedX.toFixed(1)}`);
  assert.ok(Math.abs(holes[1].y - expectedY) < 0.5,
    `ось Y ${holes[1].y.toFixed(1)} против точки ручки ${expectedY.toFixed(1)}`);
});

// ─── Реальные размеры ─────────────────────────────────────────────────

test('отверстия: диаметры ровно 10 — 12 — 10 мм', () => {
  const { schema } = sashSchema();
  const { holes, scale } = holesWithScale(schema);
  const sorted = [...holes].sort((a, b) => a.y - b.y);
  assert.equal(sorted.length, 3);

  // Переводим пиксели обратно в миллиметры масштабом чертежа
  const smallMm = (sorted[0].r * 2) / scale;
  const midMm = (sorted[1].r * 2) / scale;
  const bottomMm = (sorted[2].r * 2) / scale;

  assert.ok(Math.abs(smallMm - 10) < 0.05, `верхний ⌀10 мм, получено ${smallMm.toFixed(2)}`);
  assert.ok(Math.abs(midMm - 12) < 0.05, `средний ⌀12 мм, получено ${midMm.toFixed(2)}`);
  assert.ok(Math.abs(bottomMm - 10) < 0.05, `нижний ⌀10 мм, получено ${bottomMm.toFixed(2)}`);
});

test('отверстия: расстояние между центрами крайних ровно 43 мм', () => {
  const { schema } = sashSchema();
  const { holes, scale } = holesWithScale(schema);
  const sorted = [...holes].sort((a, b) => a.y - b.y);

  const spanMm = (sorted[2].y - sorted[0].y) / scale;
  assert.ok(Math.abs(spanMm - 43) < 0.05, `размах ${spanMm.toFixed(2)} мм, ожидалось 43`);
});

test('отверстия: среднее отверстие ровно посередине между крайними', () => {
  const { schema } = sashSchema();
  const sorted = sortedHoles(schema);
  const midOfEnds = (sorted[0].y + sorted[2].y) / 2;
  assert.ok(Math.abs(sorted[1].y - midOfEnds) < 0.01,
    `центр среднего ${sorted[1].y.toFixed(2)}, середина крайних ${midOfEnds.toFixed(2)}`);
});

test('отверстия: размеры в миллиметрах одинаковы при любом масштабе холста', () => {
  const { schema } = sashSchema();
  // Главное требование: отверстие всегда реального размера. Нижней границы
  // читаемости и увеличения нет — на любом холсте диаметр остаётся 10/12 мм.
  const mm = ({ holes, scale }) => {
    const s = [...holes].sort((p, q) => p.y - q.y);
    return {
      small: (s[0].r * 2) / scale,
      mid: (s[1].r * 2) / scale,
      span: (s[2].y - s[0].y) / scale,
    };
  };

  for (const size of [100, 120, 200, 400, 800, 1200, 2400, 4800]) {
    const r = mm(holesWithScale(schema, { size, margin: size < 200 ? 4 : 20 }));
    assert.ok(Math.abs(r.small - 10) < 0.05,
      `холст ${size}: ⌀10 мм, получено ${r.small.toFixed(2)}`);
    assert.ok(Math.abs(r.mid - 12) < 0.05,
      `холст ${size}: ⌀12 мм, получено ${r.mid.toFixed(2)}`);
    assert.ok(Math.abs(r.span - 43) < 0.05,
      `холст ${size}: 43 мм, получено ${r.span.toFixed(2)}`);
  }
});

test('отверстия: диаметр в пикселях строго равен масштаб × 10 мм', () => {
  const { schema } = sashSchema();
  // Проверка «в лоб»: никакого коэффициента поверх масштаба нет.
  for (const size of [400, 1200, 2400]) {
    const { holes, scale } = holesWithScale(schema, { size, margin: 20 });
    const sorted = [...holes].sort((a, b) => a.y - b.y);
    assert.ok(Math.abs(sorted[0].r * 2 - 10 * scale) < 1e-9,
      `холст ${size}: ⌀${(sorted[0].r * 2).toFixed(4)} px против 10×${scale.toFixed(4)} = ${(10 * scale).toFixed(4)}`);
    assert.ok(Math.abs(sorted[1].r * 2 - 12 * scale) < 1e-9, `холст ${size}: ⌀12 = 12×масштаб`);
    assert.ok(Math.abs((sorted[2].y - sorted[0].y) - 43 * scale) < 1e-9, `холст ${size}: размах = 43×масштаб`);
  }
});

test('отверстия: на масштабе конструктора это мелкие кружки, а не значок', () => {
  const { schema } = sashSchema();
  // Честное следствие реальных размеров: при масштабе ~0.25 px/мм отверстие
  // занимает пару пикселей. Так и должно быть — его видно при увеличении.
  const { holes, scale } = holesWithScale(schema, { size: 1200, margin: 20 });
  const sorted = [...holes].sort((a, b) => a.y - b.y);
  const smallPx = sorted[0].r * 2;
  assert.ok(scale < 0.5, `масштаб конструктора ${scale.toFixed(3)} px/мм`);
  assert.ok(smallPx < 6, `⌀10 мм на экране ${smallPx.toFixed(2)} px — мелко, как и должно быть`);
});

test('отверстия: при увеличении чертежа растут вместе с ним', () => {
  const { schema } = sashSchema();
  // Зум увеличивает масштаб — отверстие становится видимым, но в
  // миллиметрах не меняется.
  const at = (size) => {
    const { holes, scale } = holesWithScale(schema, { size, margin: 20 });
    const s = [...holes].sort((a, b) => a.y - b.y);
    return { px: s[0].r * 2, mm: (s[0].r * 2) / scale, scale };
  };
  const small = at(1200);
  const big = at(4800);

  assert.ok(big.px > small.px * 3, `на крупном холсте кружок крупнее (${big.px.toFixed(1)} против ${small.px.toFixed(1)} px)`);
  assert.ok(Math.abs(big.mm - small.mm) < 0.05, `в миллиметрах одинаково (${big.mm.toFixed(2)} / ${small.mm.toFixed(2)})`);
  assert.ok(big.px >= 9, `при масштабе ${big.scale.toFixed(2)} px/мм кружок ${big.px.toFixed(1)} px — уже виден`);
});

test('отверстия: кружки не сливаются — между ними просвет', () => {
  const { schema } = sashSchema();
  // Размах 43 мм при диаметрах 10 и 12 мм оставляет просвет 43/2 − 5 − 6 =
  // 10.5 мм с каждой стороны. Проверяем, что это соблюдено в пикселях.
  const { holes, scale } = holesWithScale(schema, { size: 2400, margin: 20 });
  const sorted = [...holes].sort((a, b) => a.y - b.y);

  const gapTop = (sorted[1].y - sorted[1].r) - (sorted[0].y + sorted[0].r);
  const gapBottom = (sorted[2].y - sorted[2].r) - (sorted[1].y + sorted[1].r);
  const expectedGapPx = 10.5 * scale;

  assert.ok(Math.abs(gapTop - expectedGapPx) < 0.05, `просвет сверху ${gapTop.toFixed(2)} px, ожидалось ${expectedGapPx.toFixed(2)}`);
  assert.ok(Math.abs(gapBottom - expectedGapPx) < 0.05, `просвет снизу ${gapBottom.toFixed(2)} px, ожидалось ${expectedGapPx.toFixed(2)}`);
  assert.ok(gapTop > 0 && gapBottom > 0, 'просвет положительный — кружки не пересекаются');
});

// ─── Оформление ───────────────────────────────────────────────────────

test('отверстия: толщина контура 1 px', () => {
  const { schema } = sashSchema();
  for (const h of holesOf(schema)) assert.equal(h.lw, 1, 'контур 1 px');
});

test('отверстия: контур чуть темнее заливки', () => {
  const { schema } = sashSchema();
  const holes = holesOf(schema);
  assert.ok(holes.length, 'кружки есть');

  const parse = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const lum = (hex) => {
    const [r, g, b] = parse(hex);
    return 0.299 * r + 0.587 * g + 0.114 * b;
  };

  for (const h of holes) {
    assert.match(h.fill, /^#[0-9A-F]{6}$/, `заливка — hex, получено ${h.fill}`);
    assert.match(h.stroke, /^#[0-9A-F]{6}$/, `контур — hex, получено ${h.stroke}`);
    assert.ok(lum(h.stroke) < lum(h.fill),
      `контур ${h.stroke} темнее заливки ${h.fill}`);
    // «Чуть» темнее — не чёрный и не контраст в разы
    assert.ok(lum(h.fill) - lum(h.stroke) < lum(h.fill) * 0.5,
      `контур лишь немного темнее (${lum(h.fill).toFixed(0)} → ${lum(h.stroke).toFixed(0)})`);
  }
});

test('отверстия: заливка темнее цвета рамы', () => {
  const { schema } = sashSchema();
  const holes = holesOf(schema);

  const n = parseInt(holes[0].fill.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  // Цвет рамы по умолчанию #8B6B47
  assert.ok(r < 0x8b && g < 0x6b && b < 0x47,
    `заливка ${holes[0].fill} темнее рамы #8B6B47`);
});

// ─── Положение ────────────────────────────────────────────────────────

test('отверстия: ось кружков вертикальна', () => {
  const { schema } = sashSchema();
  const holes = holesOf(schema);
  const xs = holes.map((h) => h.x);
  for (const x of xs) assert.ok(Math.abs(x - xs[0]) < 0.01, 'все центры на одной вертикали');
});

test('отверстия: ось по центру вертикального профиля створки', () => {
  const { schema } = sashSchema('Левое');
  const { holes } = holesWithScale(schema);
  assert.ok(holes.length, 'кружки есть');

  // Габарит створки в модели — из геометрии: у контура в схеме только
  // размеры (x, y), а границы полости считает buildGeometry.
  const geo = buildGeometry(schema);
  const leaf = geo.contours.find((c) => c.kind === KIND_SASH);
  assert.ok(leaf, 'створка в геометрии есть');

  // «Левое» — петли слева, ручка справа, профиль у правой кромки полости
  const half = (PROFILE_WIDTHS.sash ?? 81) / 2;
  const expectedMm = leaf.x2 - half;

  // Восстанавливаем модельную координату из экранной
  const probe = mockCtx();
  const tr = drawSchema(probe.ctx, 1200, 1200, schema, { showDims: false, margin: 20, view: 'inside' });
  const a = tr.toModel(0, 0);
  const b = tr.toModel(1000, 0);
  const mmPerPx = (b.mx - a.mx) / 1000;
  const holeMm = a.mx + holes[0].x * mmPerPx;

  assert.ok(Math.abs(holeMm - expectedMm) < 0.5,
    `ось на ${holeMm.toFixed(1)} мм, центр профиля ${expectedMm.toFixed(1)} мм`);
});

test('отверстия: сторона зависит от направления открывания', () => {
  const left = sashSchema('Левое');
  const right = sashSchema('Правое');
  const xl = holesOf(left.schema)[0].x;
  const xr = holesOf(right.schema)[0].x;
  assert.notEqual(xl, xr, 'у «Левое» и «Правое» ручка на разных сторонах');
});

test('отверстия: середина среднего кружка на высоте ручки', () => {
  const plain = sashSchema('Левое');
  const high = sashSchema('Левое', 1200);
  const yPlain = sortedHoles(plain.schema)[1].y;
  const yHigh = sortedHoles(high.schema)[1].y;
  // h_ruch отсчитывается от низа створки, ось Y на экране перевёрнута:
  // большая высота ручки — меньший экранный Y
  assert.ok(yHigh < yPlain, `высота ручки 1200 поднимает значок (${yHigh} < ${yPlain})`);
});

test('отверстия: h_ruch по умолчанию — середина створки', () => {
  const { schema } = sashSchema();
  const midY = sortedHoles(schema)[1].y;
  // Середина створки по вертикали рядом с серединой холста
  assert.ok(Math.abs(midY - 600) < 120, `середина значка на середине створки (y=${midY})`);
});

test('отверстия: значок помещается в холст-миниатюру', () => {
  const { schema } = sashSchema();
  const holes = holesOf(schema, { size: 120, margin: 4 });
  for (const h of holes) {
    assert.ok(h.y - h.r >= 0 && h.y + h.r <= 120,
      `кружок в границах холста (y=${h.y}, r=${h.r})`);
  }
});

