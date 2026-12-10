/**
 * Треугольники направления открывания на створке.
 *
 * Поворотная створка открывается одним способом — поворотом. Поворотно-
 * откидная — двумя: поворотом и откидыванием (верх створки уходит в комнату).
 * На чертеже это показывают двумя треугольниками: у первого вершина на
 * стороне ручки, у второго — вверху.
 *
 * Проверяем не картинку, а операции рисования: подменяем канву и разбираем
 * путь, который рисует раздел треугольников. Путь узнаём по стилю обводки —
 * он единственный рисуется цветом TRI_STROKE.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { drawSchema, furnOpenTypeOf, furnOf, OPEN_TYPE_TURN_TILT }
  from '../public/schemaRender.js';
import { createSchema, splitContour, toggleSash, KIND_SASH, KIND_FRAME }
  from '../src/core/schemaBuilder.js';

// Цвет обводки треугольников — из schemaRender.js (TRI_STROKE)
const TRI_STROKE = 'rgba(40,40,40,0.75)';

/**
 * Канва-двойник: запоминает пути, нарисованные обводкой треугольников.
 *
 * drawSchema использует широкий набор методов (градиенты, текст, тени),
 * поэтому всё неизвестное молча принимаем как пустышку. Запоминаем только
 * то, что нужно: путь и его стиль.
 */
function mockCtx() {
  const strokes = [];
  let path = [];
  const state = { strokeStyle: '#000', lineWidth: 1 };

  const api = {
    canvas: { width: 900, height: 900 },
    beginPath() { path = []; },
    moveTo(x, y) { path.push(['M', x, y]); },
    lineTo(x, y) { path.push(['L', x, y]); },
    closePath() { path.push(['Z']); },
    rect() {},
    arc() {},
    stroke() {
      if (path.length) strokes.push({ style: state.strokeStyle, points: path.slice() });
    },
    measureText() { return { width: 20 }; },
    createLinearGradient() { return { addColorStop() {} }; },
  };

  // Прокси: неизвестный метод — пустышка, свойства стиля пишутся в state
  return {
    ctx: new Proxy(api, {
      get(target, key) {
        if (key === 'strokeStyle' || key === 'lineWidth') return state[key];
        if (key in target) return target[key];
        return () => {};
      },
      set(target, key, value) {
        if (key === 'strokeStyle' || key === 'lineWidth') state[key] = value;
        else target[key] = value;
        return true;
      },
    }),
    strokes,
  };
}

/**
 * Схема: рама с импостом + створка в правой полости.
 *
 * Створка именно ДОЧЕРНЯЯ, а не корень: иначе нечего проверять в наследовании
 * фурнитуры по дереву контуров.
 */
function sashSchema(furnRef) {
  const s = createSchema(1200, 2400);
  const { parts } = splitContour(s, 1, 'v', 600);
  toggleSash(s, parts[1].cnstr);
  const sash = s.constructions.find((c) => c.kind === KIND_SASH);
  assert.ok(sash, 'створка есть');
  assert.notEqual(sash.parent, 0, 'створка — дочерний контур');
  sash.direction = 'Правое';
  if (furnRef) sash.furn = furnRef;
  return { schema: s, sash };
}

/**
 * Схема с промежуточным контейнером: рама → контейнер → створка.
 *
 * Так устроены эталонные схемы: пресет фурнитуры стоит на контуре-контейнере,
 * а створка — его потомок и наследует пресет. Корень (рама) источником
 * фурнитуры не считается: он описывает изделие целиком, а не проём.
 */
function nestedSashSchema(furnOnContainer) {
  const s = createSchema(1200, 2400);
  const a = splitContour(s, 1, 'v', 600);
  const b = splitContour(s, a.parts[1].cnstr, 'h', 1200);
  toggleSash(s, b.parts[1].cnstr);
  const sash = s.constructions.find((c) => c.kind === KIND_SASH);
  assert.ok(sash, 'створка есть');
  const container = s.constructions.find((c) => c.cnstr === sash.parent);
  assert.ok(container && container.parent !== 0, 'между рамой и створкой есть контейнер');
  sash.direction = 'Правое';
  if (furnOnContainer) container.furn = furnOnContainer;
  return { schema: s, sash, container };
}

/** Точки пути треугольников (все створки вместе). */
function trianglePoints(strokes) {
  const paths = strokes.filter((s) => s.style === TRI_STROKE);
  assert.ok(paths.length > 0, 'треугольники нарисованы');
  return paths.flatMap((p) => p.points);
}

/** Сколько операций начала/отрезка в пути треугольников. */
function triOps(strokes) {
  const pts = trianglePoints(strokes);
  return {
    moves: pts.filter((p) => p[0] === 'M').length,
    lines: pts.filter((p) => p[0] === 'L').length,
    points: pts,
  };
}

/**
 * Найти вершины треугольников.
 *
 * Вершина — точка, к которой ведут два отрезка. Но одного этого мало: у двух
 * треугольников на одной створке основания могут упираться в общий угол, и
 * тогда угол тоже получает два входящих отрезка. Настоящая вершина
 * равнобедренного треугольника равноудалена от обоих своих углов основания —
 * этим она и отличается от случайного общего угла.
 *
 * Возвращает вершины вместе с их углами основания.
 */
function apexes(points) {
  // Куда ведёт каждый отрезок и откуда он начался
  const incoming = new Map();
  let from = null;
  for (const p of points) {
    if (p[0] === 'M') { from = [p[1], p[2]]; continue; }
    if (p[0] !== 'L' || !from) continue;
    const key = `${Math.round(p[1])},${Math.round(p[2])}`;
    if (!incoming.has(key)) incoming.set(key, []);
    incoming.get(key).push(from);
    from = null;
  }

  const result = [];
  for (const [key, sources] of incoming) {
    if (sources.length !== 2) continue;
    const [ax, ay] = key.split(',').map(Number);
    const d = sources.map(([sx, sy]) => Math.hypot(sx - ax, sy - ay));
    // Допуск в 1 px: координаты на экране дробные
    if (Math.abs(d[0] - d[1]) <= 1) result.push({ apex: [ax, ay], base: sources });
  }
  return result;
}

const PRESETS = new Map([
  ['turn', 'Поворотное'],
  ['turnTilt', OPEN_TYPE_TURN_TILT],
  ['tilt', 'Откидное'],
]);

// ─── Тип открывания ───────────────────────────────────────────────────

test('треугольники: тип открывания берётся у пресета фурнитуры', () => {
  const { schema, sash } = sashSchema('turnTilt');
  assert.equal(furnOpenTypeOf(schema, sash.cnstr, PRESETS), OPEN_TYPE_TURN_TILT);

  const turn = sashSchema('turn');
  assert.equal(furnOpenTypeOf(turn.schema, turn.sash.cnstr, PRESETS), 'Поворотное');
});

test('треугольники: без карты типов тип неизвестен, отрисовка не падает', () => {
  const { schema, sash } = sashSchema('turnTilt');
  assert.equal(furnOpenTypeOf(schema, sash.cnstr, null), '');
  assert.equal(furnOpenTypeOf(schema, sash.cnstr, new Map()), '');

  const { ctx, strokes } = mockCtx();
  drawSchema(ctx, 900, 900, schema, { showDims: false, view: 'inside' });
  assert.equal(triOps(strokes).moves, 3, 'без типов рисуется один треугольник');
});

test('треугольники: тип наследуется от контура-контейнера', () => {
  const { schema, sash } = nestedSashSchema('turnTilt');
  assert.equal(furnOpenTypeOf(schema, sash.cnstr, PRESETS), OPEN_TYPE_TURN_TILT);

  const { ctx, strokes } = mockCtx();
  drawSchema(ctx, 900, 900, schema, { showDims: false, view: 'inside', furnOpenTypes: PRESETS });
  assert.equal(triOps(strokes).lines, 6, 'второй треугольник унаследован от контейнера');
});

test('треугольники: карта типов работает и объектом, и Map', () => {
  const { schema, sash } = sashSchema('turnTilt');
  assert.equal(furnOpenTypeOf(schema, sash.cnstr, { turnTilt: OPEN_TYPE_TURN_TILT }),
    OPEN_TYPE_TURN_TILT);
});

// ─── Число треугольников ──────────────────────────────────────────────

test('треугольники: у поворотной створки один треугольник', () => {
  const { schema } = sashSchema('turn');
  const { ctx, strokes } = mockCtx();
  drawSchema(ctx, 900, 900, schema, { showDims: false, view: 'inside', furnOpenTypes: PRESETS });

  const ops = triOps(strokes);
  // Один треугольник: две линии к вершине + линия по основанию.
  // Основание рисуется отдельным moveTo, поэтому точек начала три.
  assert.equal(ops.moves, 3, 'три точки начала пути');
  assert.equal(ops.lines, 3, 'три отрезка');
});

test('треугольники: у поворотно-откидной створки два треугольника', () => {
  const { schema } = sashSchema('turnTilt');
  const { ctx, strokes } = mockCtx();
  drawSchema(ctx, 900, 900, schema, { showDims: false, view: 'inside', furnOpenTypes: PRESETS });

  const ops = triOps(strokes);
  assert.equal(ops.moves, 6, 'шесть точек начала пути');
  assert.equal(ops.lines, 6, 'шесть отрезков');
  assert.equal(apexes(ops.points).length, 2, 'две вершины — два треугольника');
});

test('треугольники: у откидной фурнитуры второго треугольника нет', () => {
  const { schema } = sashSchema('tilt');
  const { ctx, strokes } = mockCtx();
  drawSchema(ctx, 900, 900, schema, { showDims: false, view: 'inside', furnOpenTypes: PRESETS });

  assert.equal(triOps(strokes).lines, 3, 'один треугольник');
});

test('треугольники: у створки без фурнитуры треугольника нет вовсе', () => {
  // Створка без фурнитуры не открывается — направление открывания показать
  // нечем. Раньше в этом случае всё равно рисовался треугольник поворота по
  // направлению; теперь его нет, а на заполнении пишется «Без фурнитуры».
  const { schema } = sashSchema(null);
  const { ctx, strokes } = mockCtx();
  drawSchema(ctx, 900, 900, schema, { showDims: false, view: 'inside', furnOpenTypes: PRESETS });

  const paths = strokes.filter((s) => s.style === TRI_STROKE);
  assert.equal(paths.length, 0, 'путей треугольников нет');
});

test('треугольники: без фурнитуры треугольников нет и снаружи', () => {
  const { schema } = sashSchema(null);
  const { ctx, strokes } = mockCtx();
  drawSchema(ctx, 900, 900, schema, { showDims: false, view: 'outside', furnOpenTypes: PRESETS });

  assert.equal(strokes.filter((s) => s.style === TRI_STROKE).length, 0);
});

test('треугольники: без фурнитуры, но с направлением — всё равно нет', () => {
  // Направление задано, а фурнитуры нет: открывать створку нечем, значит и
  // показывать направление не нужно.
  const { schema, sash } = sashSchema(null);
  sash.direction = 'Левое';
  const { ctx, strokes } = mockCtx();
  drawSchema(ctx, 900, 900, schema, { showDims: false, view: 'inside', furnOpenTypes: PRESETS });

  assert.equal(strokes.filter((s) => s.style === TRI_STROKE).length, 0);
});

test('треугольники: без карты типов, но с фурнитурой — треугольник есть', () => {
  // Фурнитура назначена, просто тип неизвестен. Створка открывается, поэтому
  // треугольник поворота рисоваться должен: решает наличие фурнитуры, а не
  // знание её типа.
  const { schema } = sashSchema('turnTilt');
  const { ctx, strokes } = mockCtx();
  drawSchema(ctx, 900, 900, schema, { showDims: false, view: 'inside' });

  assert.equal(triOps(strokes).lines, 3, 'треугольник поворота нарисован');
});

test('треугольники: фурнитура на раме не даёт треугольник створке', () => {
  // Корень — изделие целиком, а не проём. Пресет на раме не должен
  // превращать створку в открывающуюся: иначе снять с неё фурнитуру нельзя —
  // наследование подставит пресет обратно, и треугольники останутся.
  const { schema, sash } = sashSchema(null);
  const root = schema.constructions.find((c) => c.kind === KIND_FRAME && c.parent === 0);
  assert.ok(root, 'корень есть');
  root.furn = 'turn';

  assert.equal(furnOpenTypeOf(schema, sash.cnstr, PRESETS), '');
  assert.equal(furnOf(schema, sash.cnstr), '');

  const { ctx, strokes } = mockCtx();
  drawSchema(ctx, 900, 900, schema, { showDims: false, view: 'inside', furnOpenTypes: PRESETS });
  assert.equal(strokes.filter((s) => s.style === TRI_STROKE).length, 0,
    'треугольников нет: створка без фурнитуры');
});

test('треугольники: снаружи второй треугольник тоже рисуется', () => {
  const { schema } = sashSchema('turnTilt');
  const { ctx, strokes } = mockCtx();
  drawSchema(ctx, 900, 900, schema, { showDims: false, view: 'outside', furnOpenTypes: PRESETS });

  assert.equal(triOps(strokes).lines, 6, 'снаружи тоже два треугольника');
});

// ─── Ориентация второго треугольника ──────────────────────────────────

/** Самая верхняя вершина (экранная ось Y растёт вниз). */
function topApexOf(list) {
  return list.reduce((a, b) => (a.apex[1] <= b.apex[1] ? a : b));
}

test('треугольники: вершина второго треугольника вверху створки', () => {
  const { schema } = sashSchema('turnTilt');
  const { ctx, strokes } = mockCtx();
  drawSchema(ctx, 900, 900, schema, { showDims: false, view: 'inside', furnOpenTypes: PRESETS });

  const ops = triOps(strokes);
  const all = apexes(ops.points);
  assert.equal(all.length, 2, 'две вершины');

  // Экранная ось Y растёт вниз, поэтому верх — это минимум Y.
  const ys = ops.points.filter((p) => p[0] !== 'Z').map((p) => p[2]);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  const top = topApexOf(all);
  assert.ok(Math.abs(top.apex[1] - minY) < 1.5,
    `вершина на верхней кромке (Y=${top.apex[1]}, верх=${minY.toFixed(1)})`);
  assert.ok(top.apex[1] < maxY - 100, 'вершина заметно выше основания');

  // Вторая вершина — на стороне ручки, ниже: это поворот.
  const other = all.find((a) => a !== top);
  assert.ok(other.apex[1] > top.apex[1], 'вершина поворота ниже вершины откидывания');
});

test('треугольники: основание второго треугольника внизу створки', () => {
  const { schema } = sashSchema('turnTilt');
  const { ctx, strokes } = mockCtx();
  drawSchema(ctx, 900, 900, schema, { showDims: false, view: 'inside', furnOpenTypes: PRESETS });

  const ops = triOps(strokes);
  const top = topApexOf(apexes(ops.points));

  // Углы основания — те точки, откуда идут отрезки к верхней вершине.
  assert.equal(top.base.length, 2, 'у вершины два угла основания');
  const [b1, b2] = top.base;
  assert.equal(Math.round(b1[1]), Math.round(b2[1]), 'основание горизонтально');
  assert.ok(b1[1] > top.apex[1], 'основание ниже вершины');

  // Основание стоит у нижней кромки створки.
  const maxY = Math.max(...ops.points.filter((p) => p[0] !== 'Z').map((p) => p[2]));
  assert.ok(Math.abs(b1[1] - maxY) < 1.5,
    `основание у нижней кромки (Y=${b1[1]}, низ=${maxY.toFixed(1)})`);
});

test('треугольники: второй треугольник по центру створки', () => {
  const { schema } = sashSchema('turnTilt');
  const { ctx, strokes } = mockCtx();
  drawSchema(ctx, 900, 900, schema, { showDims: false, view: 'inside', furnOpenTypes: PRESETS });

  const ops = triOps(strokes);
  const top = topApexOf(apexes(ops.points));
  const [apexX] = top.apex;

  // Створка занимает правую половину чертежа.
  const xs = ops.points.filter((p) => p[0] === 'M').map((p) => p[1]);
  const sashLeft = Math.min(...xs);
  const sashRight = Math.max(...xs);
  const center = (sashLeft + sashRight) / 2;
  assert.ok(Math.abs(apexX - center) < (sashRight - sashLeft) / 2,
    `вершина по центру створки (X=${apexX}, центр=${center.toFixed(0)})`);

  // Основание симметрично относительно вершины.
  const [b1, b2] = top.base;
  const baseCenter = (b1[0] + b2[0]) / 2;
  assert.ok(Math.abs(baseCenter - apexX) < 1.5, 'вершина над серединой основания');
});

test('треугольники: у поворотной створки вершина на стороне ручки', () => {
  // «Правое» направление — петли справа, ручка и вершина треугольника слева.
  const right = sashSchema('turn');
  right.sash.direction = 'Правое';
  const r = mockCtx();
  drawSchema(r.ctx, 900, 900, right.schema,
    { showDims: false, view: 'inside', furnOpenTypes: PRESETS });
  const rOps = triOps(r.strokes);
  const rApex = apexes(rOps.points);
  assert.equal(rApex.length, 1, 'одна вершина');
  const rXs = rOps.points.filter((p) => p[0] === 'M').map((p) => p[1]);
  const rMid = (Math.min(...rXs) + Math.max(...rXs)) / 2;
  assert.ok(rApex[0].apex[0] < rMid,
    `«Правое»: вершина слева от середины (X=${rApex[0].apex[0]}, середина=${rMid.toFixed(0)})`);

  // «Левое» — зеркально: вершина справа.
  const left = sashSchema('turn');
  left.sash.direction = 'Левое';
  const l = mockCtx();
  drawSchema(l.ctx, 900, 900, left.schema,
    { showDims: false, view: 'inside', furnOpenTypes: PRESETS });
  const lOps = triOps(l.strokes);
  const lApex = apexes(lOps.points);
  assert.equal(lApex.length, 1, 'одна вершина');
  const lXs = lOps.points.filter((p) => p[0] === 'M').map((p) => p[1]);
  const lMid = (Math.min(...lXs) + Math.max(...lXs)) / 2;
  assert.ok(lApex[0].apex[0] > lMid,
    `«Левое»: вершина справа от середины (X=${lApex[0].apex[0]}, середина=${lMid.toFixed(0)})`);
});

// ─── Зеркальность на виде снаружи ─────────────────────────────────────
//
// Вид «снаружи» — поворот на 180° вокруг вертикальной оси: X' = W − X.
// Треугольник открывания — свойство изделия, поэтому он должен ехать вместе
// со створкой: вершина и основание меняют сторону.
//
// Проверяем именно геометрию, а не строку направления: у створки с пустым
// направлением (а таких в заказах большинство) переворачивать строку нечего,
// и раньше треугольник оставался на прежней стороне.

/** Вершины треугольников в координатах холста для заданного вида. */
function apexesFor(schema, view) {
  const { ctx, strokes } = mockCtx();
  drawSchema(ctx, 900, 900, schema, { showDims: false, view, furnOpenTypes: PRESETS });
  return apexes(trianglePoints(strokes));
}

/** Центр изделия на холсте: чертёж центрируется, поэтому это центр холста. */
const CANVAS_CX = 450;

test('зеркальность: вершина треугольника отражается относительно центра', () => {
  const { schema } = sashSchema('turn');
  const inside = apexesFor(schema, 'inside');
  const outside = apexesFor(schema, 'outside');

  assert.equal(inside.length, 1, 'изнутри один треугольник');
  assert.equal(outside.length, 1, 'снаружи один треугольник');

  const expX = 2 * CANVAS_CX - inside[0].apex[0];
  assert.ok(Math.abs(outside[0].apex[0] - expX) <= 2,
    `вершина: изнутри ${inside[0].apex[0]}, снаружи ${outside[0].apex[0]}, ждали ${expX}`);
});

test('зеркальность: основание треугольника тоже отражается', () => {
  const { schema } = sashSchema('turn');
  const inside = apexesFor(schema, 'inside');
  const outside = apexesFor(schema, 'outside');

  for (const b of inside[0].base) {
    const expX = 2 * CANVAS_CX - b[0];
    const found = outside[0].base.some((x) => Math.abs(x[0] - expX) <= 2);
    assert.ok(found, `угол основания ${b[0]} отразился в ${expX}`);
  }
});

test('зеркальность: высота вершины при зеркале не меняется', () => {
  const { schema } = sashSchema('turn');
  const inside = apexesFor(schema, 'inside');
  const outside = apexesFor(schema, 'outside');
  // Поворот вокруг ВЕРТИКАЛЬНОЙ оси: Y остаётся на месте
  assert.ok(Math.abs(inside[0].apex[1] - outside[0].apex[1]) <= 2,
    `Y: ${inside[0].apex[1]} → ${outside[0].apex[1]}`);
});

test('зеркальность: направление «Левое» отражается', () => {
  const { schema, sash } = sashSchema('turn');
  sash.direction = 'Левое';
  const inside = apexesFor(schema, 'inside');
  const outside = apexesFor(schema, 'outside');
  const expX = 2 * CANVAS_CX - inside[0].apex[0];
  assert.ok(Math.abs(outside[0].apex[0] - expX) <= 2, 'вершина отражена');
});

test('зеркальность: направление «Правое» отражается', () => {
  const { schema, sash } = sashSchema('turn');
  sash.direction = 'Правое';
  const inside = apexesFor(schema, 'inside');
  const outside = apexesFor(schema, 'outside');
  const expX = 2 * CANVAS_CX - inside[0].apex[0];
  assert.ok(Math.abs(outside[0].apex[0] - expX) <= 2, 'вершина отражена');
});

test('зеркальность: ПУСТОЕ направление тоже отражается', () => {
  // Главный случай: у створки без направления нечего переворачивать в строке,
  // поэтому зеркалить надо саму геометрию. Раньше здесь треугольник оставался
  // на той же стороне, что и изнутри.
  const { schema, sash } = sashSchema('turn');
  sash.direction = '';
  const inside = apexesFor(schema, 'inside');
  const outside = apexesFor(schema, 'outside');

  assert.equal(inside.length, 1);
  assert.equal(outside.length, 1);
  const expX = 2 * CANVAS_CX - inside[0].apex[0];
  assert.ok(Math.abs(outside[0].apex[0] - expX) <= 2,
    `вершина: изнутри ${inside[0].apex[0]}, снаружи ${outside[0].apex[0]}, ждали ${expX}`);
});

test('зеркальность: направление не задано вовсе — тоже отражается', () => {
  const { schema, sash } = sashSchema('turn');
  delete sash.direction;
  const inside = apexesFor(schema, 'inside');
  const outside = apexesFor(schema, 'outside');
  const expX = 2 * CANVAS_CX - inside[0].apex[0];
  assert.ok(Math.abs(outside[0].apex[0] - expX) <= 2, 'вершина отражена');
});

test('зеркальность: у поворотно-откидной отражаются оба треугольника', () => {
  const { schema } = sashSchema('turnTilt');
  const inside = apexesFor(schema, 'inside');
  const outside = apexesFor(schema, 'outside');

  assert.equal(inside.length, 2, 'изнутри два треугольника');
  assert.equal(outside.length, 2, 'снаружи два треугольника');

  // Вершина поворотного треугольника едет по X, откидного — стоит по центру
  const turnIn = inside.find((a) => a.apex[1] > CANVAS_CX) ?? inside[0];
  const turnOut = outside.find((a) => Math.abs(a.apex[1] - turnIn.apex[1]) <= 2);
  assert.ok(turnOut, 'пара нашлась по высоте');
  const expX = 2 * CANVAS_CX - turnIn.apex[0];
  assert.ok(Math.abs(turnOut.apex[0] - expX) <= 2, 'поворотный треугольник отражён');
});

test('зеркальность: зеркало не зависит от того, есть ли ручка', () => {
  // Створка с ручкой берёт вершину из geo.handles (они уже зеркальны),
  // без ручки — считает по направлению. Оба пути должны давать зеркало.
  const a = sashSchema('turn');
  const insideA = apexesFor(a.schema, 'inside');
  const outsideA = apexesFor(a.schema, 'outside');
  const expA = 2 * CANVAS_CX - insideA[0].apex[0];
  assert.ok(Math.abs(outsideA[0].apex[0] - expA) <= 2, 'без ручки зеркально');

  // С ручкой: задаём ref ручки на створке
  const b = sashSchema('turn');
  b.sash.handle = 'handle-ref';
  const insideB = apexesFor(b.schema, 'inside');
  const outsideB = apexesFor(b.schema, 'outside');
  if (insideB.length && outsideB.length) {
    const expB = 2 * CANVAS_CX - insideB[0].apex[0];
    assert.ok(Math.abs(outsideB[0].apex[0] - expB) <= 2, 'с ручкой зеркально');
  }
});
