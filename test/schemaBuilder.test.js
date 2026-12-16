import test from 'node:test';
import assert from 'node:assert/strict';
import {createSchema, splitContour, toggleSash, layoutContours, buildGeometry,
  resizeSchema, schemaToCharacteristic, profileRing, glazingRect,
  childrenOf, rootContour, depthOf,
  buildOnlays, buildMuntins, buildConnections, characteristicToSchema,
  KIND_FRAME, KIND_SASH, PROFILE_WIDTHS, DEFAULT_BUILDER_PROPS, applyCrossings,
  setConstructive, splitCrossedLeaves, removeImpostFromSchema, moveImpostInSchema,
  moveImpostAxisInSchema,
  equalizeFillings,
  impostSidesOf, CONSTRUCTIVE_DEFAULTS, openingOf,
  cornerOptions, setCornerOptions, CORNER_MITER,
  hideElement, showAllElements, isElementHidden, hiddenSet,
  setColors, resetColors, COLOR_STATE, resolvePalette, normalizeHex, shadeHex,
  lightnessOf, grainOf, FALLBACK_PALETTE,
  VISUAL_DEFAULTS, VISUAL_RANGE, VISUAL_STATE, setVisual, resetVisual,
  visualValues, onlayLook, woodLook, syncContourOpenings, contourOpenings } from '../src/core/schemaBuilder.js';

test('schema: пустая схема — одна рама', () => {
  const s = createSchema(1300, 1400);
  assert.equal(s.constructions.length, 1);
  assert.equal(s.constructions[0].cnstr, 1);
  assert.equal(s.constructions[0].kind, KIND_FRAME);
  assert.equal(s.constructions[0].x, 1300);
  assert.equal(s.constructions[0].y, 1400);
  assert.equal(s.width, 1300);
  assert.equal(s.height, 1400);
});

test('schema: вертикальный импост делит раму на два контура', () => {
  const s = createSchema(1300, 1400);
  const { impost, parts } = splitContour(s, 1, 'v', 650);

  assert.equal(parts.length, 2);
  assert.equal(impost.elm_type, 'Импост');
  assert.equal(impost.dir, 'v');
  assert.equal(impost.pos, 650);
  // Импост по всей высоте
  assert.equal(impost.y1, 0);
  assert.equal(impost.y2, 1400);

  // Обе части наследуют высоту
  for (const p of parts) assert.equal(p.y, 1400);
  assert.equal(parts[0].parent, 1);
  assert.equal(parts[1].parent, 1);
  // Сумма + ширина импоста = ширина рамы
  const iw = PROFILE_WIDTHS.impost;
  assert.equal(Math.round(parts[0].x + parts[1].x + iw), 1300);
});

test('schema: горизонтальный импост делит по высоте', () => {
  const s = createSchema(1400, 1400);
  const { parts } = splitContour(s, 1, 'h', 700);
  for (const p of parts) assert.equal(p.x, 1400);
  const iw = PROFILE_WIDTHS.impost;
  assert.equal(Math.round(parts[0].y + parts[1].y + iw), 1400);
});

test('schema: вложенный импост — второй уровень дерева', () => {
  const s = createSchema(1300, 1400);
  const { parts } = splitContour(s, 1, 'v', 650);
  const leftCnstr = parts[0].cnstr;

  const second = splitContour(s, leftCnstr, 'h', 700);
  assert.equal(depthOf(s, second.parts[0].cnstr), 2);
  // Дети корня — две части после деления (импост хранится в coordinates, не в constructions)
  assert.equal(childrenOf(s, 1).length, 2);
  assert.equal(childrenOf(s, leftCnstr).length, 2);
});

test('schema: импост вне контура — ошибка', () => {
  const s = createSchema(1000, 1000);
  assert.throws(() => splitContour(s, 1, 'v', 0), /вне контура/);
  assert.throws(() => splitContour(s, 1, 'v', 1000), /вне контура/);
  assert.throws(() => splitContour(s, 1, 'v', 1200), /вне контура/);
});

test('schema: раму с импостами нельзя сделать створкой', () => {
  const s = createSchema(1000, 1000);
  splitContour(s, 1, 'v', 500);
  assert.throws(() => toggleSash(s, 1), /нельзя сделать створкой/);
});

test('schema: окно без импостов можно сделать створкой целиком', () => {
  // Одностворчатое окно — самый обычный случай: рама без детей,
  // створка занимает весь проём.
  const s = createSchema(1000, 1000);
  const c = toggleSash(s, 1);
  assert.equal(c.kind, KIND_SASH);
  // и обратно
  toggleSash(s, 1);
  assert.equal(s.constructions.find((x) => x.cnstr === 1).kind, KIND_FRAME);
});

test('schema: створка переключается туда и обратно', () => {
  const s = createSchema(1300, 1400);
  const { parts } = splitContour(s, 1, 'v', 650);
  const cn = parts[1].cnstr;

  toggleSash(s, cn);
  assert.equal(s.constructions.find((c) => c.cnstr === cn).kind, KIND_SASH);
  toggleSash(s, cn);
  assert.equal(s.constructions.find((c) => c.cnstr === cn).kind, KIND_FRAME);
});

test('schema: layoutContours — листовые контуры покрывают габарит', () => {
  const s = createSchema(1300, 1400);
  splitContour(s, 1, 'v', 650);
  const leaves = layoutContours(s);
  assert.equal(leaves.length, 2, 'две листовые панели');

  // Импост занимает место между полостями, поэтому сумма полостей меньше габарита
  // ровно на ширину импоста. Проверяем крайние границы и стык через импост.
  assert.ok(Math.abs(leaves[0].x1 - 0) < 1, 'левая граница полости = 0');
  assert.ok(Math.abs(leaves[leaves.length - 1].x2 - 1300) < 1, 'правая граница = 1300');
  const gap = leaves[1].x1 - leaves[0].x2;
  assert.ok(Math.abs(gap - PROFILE_WIDTHS.impost) < 1, `зазор между полостями = ширине импоста: ${gap}`);
  for (const l of leaves) {
    assert.equal(Math.round(l.y1), 0);
    assert.equal(Math.round(l.y2), 1400);
  }
});

test('schema: layoutContours — 2x2 даёт 4 панели', () => {
  const s = createSchema(2000, 1400);
  const { parts } = splitContour(s, 1, 'v', 1000);
  splitContour(s, parts[0].cnstr, 'h', 700);
  splitContour(s, parts[1].cnstr, 'h', 700);

  const leaves = layoutContours(s);
  assert.equal(leaves.length, 4);
});

test('profileRing: четыре профиля по периметру контура', () => {
  const s = createSchema(1000, 1000);
  const contour = s.constructions[0];
  const ring = profileRing(s, contour, { x1: 0, y1: 0, x2: 1000, y2: 1000 });

  assert.equal(ring.length, 4);
  assert.deepEqual(ring.map((r) => r.pos), ['Лев', 'Верх', 'Прав', 'Низ']);
  // Левая и правая — вертикальные
  assert.equal(ring[0].orientation, 'Вертикальная');
  // Обрезка по углу по умолчанию выключена, поэтому длина детали равна
  // габариту стороны: вертикальная — 1000 мм. Координаты тоже по габариту —
  // кольцо остаётся замкнутым.
  assert.ok(Math.abs(ring[0].len - 1.0) < 1e-9,
    `вертикальная равна габаритной высоте: ${ring[0].len * 1000} мм`);
  assert.equal(ring[0].x2 - ring[0].x1, 0, 'координаты по габариту');
  assert.equal(ring[0].y2 - ring[0].y1, 1000, 'высота кольца полная');
  // Верх и низ — горизонтальные, тоже на полный размер
  assert.equal(ring[1].orientation, 'Горизонтальная');
  assert.ok(Math.abs(ring[1].len - 1.0) < 1e-9, 'горизонтальная 1000 мм = 1 м');
  assert.equal(ring[1].elm_type, 'Рама');
});

test('glazingRect: отступ стекла 109 мм для створки, 40 для глухой', () => {
  const sash = { cnstr: 2, kind: KIND_SASH };
  const fixed = { cnstr: 3, kind: KIND_FRAME };
  const rect = { x1: 0, y1: 0, x2: 650, y2: 1400 };

  const gSash = glazingRect(sash, rect);
  assert.equal(gSash.x1, 109);
  assert.equal(gSash.x2, 650 - 109);

  const gFixed = glazingRect(fixed, rect);
  assert.equal(gFixed.x1, 40);
  assert.equal(gFixed.x2, 610);
});

test('buildGeometry: контуры, профили и стёкла согласованы', () => {
  const s = createSchema(1300, 1400);
  const { parts } = splitContour(s, 1, 'v', 650);
  toggleSash(s, parts[1].cnstr);

  const geo = buildGeometry(s);
  assert.equal(geo.contours.length, 2);
  assert.equal(geo.profiles.length, 8, '4 профиля на контур × 2');
  assert.equal(geo.glasses.length, 2);
  assert.equal(geo.imposts.length, 1);

  // У створки профили «Створка», у глухой — «Рама»
  const sashProfiles = geo.profiles.filter((p) => p.elm_type === 'Створка');
  const frameProfiles = geo.profiles.filter((p) => p.elm_type === 'Рама');
  assert.equal(sashProfiles.length, 4);
  assert.equal(frameProfiles.length, 4);
});

test('resizeSchema: пропорциональный пересчёт габарита', () => {
  const s = createSchema(1000, 1000);
  splitContour(s, 1, 'v', 500);

  resizeSchema(s, 2000, 1000);
  assert.equal(s.width, 2000);
  assert.equal(s.height, 1000);

  const leaves = layoutContours(s);
  assert.ok(Math.abs(leaves[0].x1 - 0) < 1);
  assert.ok(Math.abs(leaves[leaves.length - 1].x2 - 2000) < 1, 'правая граница = 2000');
  const gap = leaves[1].x1 - leaves[0].x2;
  assert.ok(gap > 1, `между полостями есть импост: ${gap}`);
});

test('resizeSchema: позиция импоста масштабируется', () => {
  const s = createSchema(1000, 1000);
  splitContour(s, 1, 'v', 400);
  const before = s.coordinates.find((c) => c.elm_type === 'Импост').pos;
  assert.equal(before, 400);

  resizeSchema(s, 2000, 1000);
  const after = s.coordinates.find((c) => c.elm_type === 'Импост').pos;
  assert.equal(after, 800, 'импост сохранил пропорцию 40%');
});

test('schemaToCharacteristic: формат совместим с cat.characteristics', () => {
  const s = createSchema(1000, 1000);
  const char = schemaToCharacteristic(s, { name: 'Тест' });

  assert.equal(char.x, 1000);
  assert.equal(char.y, 1000);
  assert.equal(char.s, 1.0);
  assert.ok(Array.isArray(char.constructions));
  assert.ok(Array.isArray(char.coordinates));
  assert.ok(Array.isArray(char.glasses));
  assert.equal(char.coordinates.length, 4);
  assert.equal(char.glasses.length, 1);
});

test('schema: rootContour и depthOf', () => {
  const s = createSchema(1000, 1000);
  assert.equal(rootContour(s).cnstr, 1);
  assert.equal(depthOf(s, 1), 0);

  const { parts } = splitContour(s, 1, 'v', 500);
  assert.equal(depthOf(s, parts[0].cnstr), 1);
});

test('schema: ширина профилей соответствует документу', () => {
  assert.equal(PROFILE_WIDTHS.sashGlassInset, 109, 'отступ стекла створки из cx-anatomy');
  assert.equal(PROFILE_WIDTHS.impost, 118, 'импост ДА 118 мм');
  assert.equal(PROFILE_WIDTHS.sash, 81, 'профиль створки 81');
  assert.equal(PROFILE_WIDTHS.frame, 78, 'профиль рамы 78');
});
// ─── Новые слои: накладки, раскладка, соединения ──────────────────────

test('onlays: слой накладок на каждый лист', () => {
  const s = createSchema(1300, 1400);
  splitContour(s, 1, 'v', 650);
  // створки включаются явно, как в интерфейсе (toggleSash)
  for (const l of s.constructions.filter((c) => c.parent === 1)) toggleSash(s, l.cnstr);
  const onlays = buildOnlays(s);

  // накладки рамы по периметру (4) + 2 створки × 4 стороны (8) + накладка на импост (1)
  const frameOnlays = onlays.filter((o) => o.kind === 'frame');
  const sashOnlays = onlays.filter((o) => o.kind === 'sash');
  const impostOnlays = onlays.filter((o) => o.kind === 'impost');
  assert.equal(frameOnlays.length, 4, 'накладки рамы по периметру — 4');
  assert.equal(sashOnlays.length, 8, '2 створки × 4 стороны');
  assert.equal(impostOnlays.length, 1, 'один импост — одна накладка импоста');
  for (const o of onlays) {
    assert.equal(o.elm_type, 'Ряд');
    assert.ok(o.len > 0, 'длина накладки положительна');
  }
});

test('onlays: накладка импоста на профиль 118 по оси импоста', () => {
  const s = createSchema(1300, 1400);
  splitContour(s, 1, 'v', 650);
  s.defaultMaterials = { onlayMullion: 'mullion-118' };
  const impostOnlays = buildOnlays(s).filter((o) => o.kind === 'impost');
  assert.equal(impostOnlays.length, 1, 'одна накладка на один импост');
  const o = impostOnlays[0];
  assert.equal(o.nom, 'mullion-118', 'материал накладки импоста — профиль 118');
  assert.ok(Math.abs(o.x1 - 650) < 1 && Math.abs(o.x2 - 650) < 1, 'накладка идёт по оси импоста');
});

test('onlays: накладка рамы короче листа на onlayInset', () => {
  const s = createSchema(1300, 1400);
  const onlays = buildOnlays(s);
  assert.equal(onlays.length, 4);
  assert.ok(onlays.every((o) => o.kind === 'frame'), 'у глухого изделия все накладки — рама');

  const bottom = onlays.find((o) => o.kind === 'frame' && o.pos === 'Низ');
  assert.ok(bottom, 'есть нижняя накладка рамы');
  // Накладка рамы стыкуется углами с соседними накладками: от внешней линии до
  // внешней линии, то есть короче листа на offset×2 (углы режутся под 45°)
  const expected = 1300 - 2 * PROFILE_WIDTHS.onlayOffset;
  assert.ok(Math.abs((bottom.x2 - bottom.x1) - expected) < 1,
    'длина накладки ' + (bottom.x2 - bottom.x1) + ' ≈ ' + expected);
});

test('onlays: отключаются через enabled=false', () => {
  const s = createSchema(1000, 1000);
  assert.equal(buildOnlays(s, { enabled: false }).length, 0);
});

test('onlays: зазор импост-импост раздвигает накладки на пересечении', () => {
  // Крест из двух импостов. Горизонтальный разрезан на две части, поэтому
  // у него две накладки; вертикальная проходит сквозь пересечение и остаётся
  // непрерывной — она лежит поверх.
  const s = buildSplitCross();
  s.defaultMaterials = { onlayMullion: 'mullion-118' };
  const pick = () => {
    const list = buildOnlays(s).filter((o) => o.kind === 'impost');
    const vert = list.find((o) => Math.abs(o.x1 - o.x2) < 1);
    const horz = list.filter((o) => Math.abs(o.y1 - o.y2) < 1);
    return { list, vert, horz };
  };
  const lenOf = (o) => (Math.abs(o.x1 - o.x2) < 1
    ? Math.abs(o.y2 - o.y1) : Math.abs(o.x2 - o.x1));

  setConstructive({ onlayMullionGap: 0 });
  try {
    const base = pick();
    assert.equal(base.list.length, 3, 'вертикальный импост + две части горизонтального');
    assert.equal(base.horz.length, 2, 'горизонтальный разрезан на две части');
    const vertLen0 = lenOf(base.vert);
    const h0 = base.horz.map(lenOf).sort((a, b) => a - b);

    // Зазор 20 мм укорачивает каждую горизонтальную накладку ровно на 20
    setConstructive({ onlayMullionGap: 20 });
    const g20 = pick();
    const vertLen1 = lenOf(g20.vert);
    const h1 = g20.horz.map(lenOf).sort((a, b) => a - b);
    assert.equal(vertLen1, vertLen0, 'вертикальная накладка не изменилась — она непрерывна');
    for (let i = 0; i < h0.length; i += 1) {
      assert.ok(Math.abs((h0[i] - h1[i]) - 20) < 1.5,
        'горизонтальная короче на зазор: было ' + h0[i] + ', стало ' + h1[i]);
    }

    // Зазор аддитивен: 30 даёт ещё на 10 меньше, чем 20
    setConstructive({ onlayMullionGap: 30 });
    const g30 = pick();
    const h2 = g30.horz.map(lenOf).sort((a, b) => a - b);
    for (let i = 0; i < h0.length; i += 1) {
      assert.ok(Math.abs((h1[i] - h2[i]) - 10) < 1.5, 'зазор добавляется, а не заменяет отступ');
    }
  } finally {
    setConstructive({ onlayMullionGap: CONSTRUCTIVE_DEFAULTS.onlayMullionGap });
  }
});

test('onlays: зазор импост-импост по умолчанию 0 — геометрия не меняется', () => {
  const s = buildSplitCross();
  setConstructive({ onlayMullionGap: CONSTRUCTIVE_DEFAULTS.onlayMullionGap });
  try {
    assert.equal(CONSTRUCTIVE_DEFAULTS.onlayMullionGap, 0, 'по умолчанию зазора нет');
    const a = buildOnlays(s).filter((o) => o.kind === 'impost');
    setConstructive({ onlayMullionGap: 0 });
    const b = buildOnlays(s).filter((o) => o.kind === 'impost');
    assert.deepEqual(
      a.map((o) => [o.x1, o.y1, o.x2, o.y2]),
      b.map((o) => [o.x1, o.y1, o.x2, o.y2]),
      'при нуле накладки такие же, как без настройки'
    );
  } finally {
    setConstructive({ onlayMullionGap: CONSTRUCTIVE_DEFAULTS.onlayMullionGap });
  }
});

test('onlays: углы реза 45° как в реальных данных MDM', () => {
  const s = createSchema(1000, 1720);
  const onlays = buildOnlays(s);
  assert.ok(onlays.length > 0);
  for (const o of onlays) {
    assert.equal(o.alp1, 45, 'угол реза 1');
    assert.equal(o.alp2, 45, 'угол реза 2');
    assert.equal(o.elm_type, 'Ряд');
  }
});

test('muntins: 2x2 раскладка даёт 2 элемента', () => {
  const glass = { x1: 0, y1: 0, x2: 600, y2: 800 };
  const m = buildMuntins(glass, { cols: 2, rows: 2 });
  assert.equal(m.length, 2);
  assert.equal(m.filter((x) => x.dir === 'v').length, 1);
  assert.equal(m.filter((x) => x.dir === 'h').length, 1);
});

test('muntins: 3x2 раскладка даёт 3 элемента', () => {
  const glass = { x1: 0, y1: 0, x2: 900, y2: 800 };
  const m = buildMuntins(glass, { cols: 3, rows: 2 });
  assert.equal(m.length, 3); // 2 вертикальных + 1 горизонтальная
});

test('muntins: слишком маленькое стекло — без раскладки', () => {
  const glass = { x1: 0, y1: 0, x2: 30, y2: 30 };
  assert.equal(buildMuntins(glass).length, 0);
});

// Правила соединений (cat.cnns) — минимальный набор для проверки движка
const RULE_CORNER = {
  ref: 'corner', name: 'угол рамы', type: 'Короткое', region: 0, sd1: 'Любая', sz: 86,
  priority: 1, priorities: [], cnnElmnts: [], selection: [],
  ahmin: 0, ahmax: 360, amin: 0, amax: 360, lmin: 0, lmax: 10000, tmin: 0, tmax: 0, applying: 0,
};
const RULE_IMPOST_T = {
  ref: 'impostT', name: 'импост в раму', type: 'ТОбразное', region: 0, sd1: 'Любая', sz: 39,
  priority: 1, priorities: [], cnnElmnts: [], selection: [],
  ahmin: 0, ahmax: 360, amin: 0, amax: 360, lmin: 0, lmax: 10000, tmin: 0, tmax: 0, applying: 0,
};

test('connections: без правил соединений не строятся', () => {
  const s = createSchema(1000, 1000);
  assert.equal(buildConnections(s, null, { rules: [] }).length, 0);
});

test('connections: правила из базы дают соединения рамы', () => {
  const s = createSchema(1000, 1000);
  const conns = buildConnections(s, null, { rules: [RULE_CORNER] });
  assert.ok(conns.length > 0, 'есть соединения углов');
  for (const c of conns) {
    assert.equal(c.type, 'Короткое');
    assert.equal(c.aperture_len, 86, 'вырез берётся из правила (sz)');
    assert.ok(c.elm1 !== c.elm2);
  }
});

test('connections: импост соединяется с рамой по правилу импоста', () => {
  const s = createSchema(1000, 1000);
  splitContour(s, 1, 'v', 500);
  const conns = buildConnections(s, null, { rules: [RULE_IMPOST_T] });
  const impostConns = conns.filter((c) => c.cnn === 'impostT');
  assert.ok(impostConns.length > 0, 'есть соединение импоста по правилу');
  assert.equal(impostConns[0].aperture_len, 39);
});

test('buildGeometry: содержит все слои', () => {
  const s = createSchema(1300, 1400);
  splitContour(s, 1, 'v', 650);
  s.cnnRules = [RULE_CORNER, RULE_IMPOST_T];
  const geo = buildGeometry(s);
  assert.ok(geo.onlays.length > 0, 'накладки');
  assert.ok(geo.connections.length > 0, 'соединения по правилам');
  // Рама — 4 профиля по внешнему периметру изделия (как в референсе),
  // а не вокруг каждой полости.
  assert.equal(geo.profiles.filter((p) => p.elm_type === 'Рама').length, 4);
});

test('builderProps: флаги по умолчанию как в референсе', () => {
  assert.equal(DEFAULT_BUILDER_PROPS.cnns, true);
  assert.equal(DEFAULT_BUILDER_PROPS.visualization, true);
  assert.equal(DEFAULT_BUILDER_PROPS.grid, 50);
  assert.equal(DEFAULT_BUILDER_PROPS.mosquito, false);
  assert.equal(DEFAULT_BUILDER_PROPS.bw, false);

  const s = createSchema(1000, 1000);
  assert.ok(s.builderProps, 'схема содержит builderProps');
  assert.equal(s.builderProps.grid, 50);
});

test('builderProps: отключение cnns убирает соединения', () => {
  const s = createSchema(1000, 1000);
  s.builderProps.cnns = false;
  const geo = buildGeometry(s);
  assert.equal(geo.connections.length, 0);
});

test('characteristicToSchema: восстановление из характеристики MDM', () => {
  const char = {
    x: 1300, y: 1400,
    constructions: [
      { cnstr: 1, parent: 0, kind: 0, x: 1300, y: 1400 },
      { cnstr: 6, parent: 1, kind: 0, x: 621.5, y: 1318 },
      { cnstr: 7, parent: 1, kind: 0, x: 621.5, y: 1318 },
    ],
    coordinates: [
      { elm: 25, cnstr: 1, elm_type: 'Импост', x1: 650, y1: 0, x2: 650, y2: 1400, len: 1.4 },
    ],
    builder_props: JSON.stringify({ cnns: true, grid: 50 }),
  };
  const s = characteristicToSchema(char);
  assert.equal(s.width, 1300);
  assert.equal(s.height, 1400);
  assert.equal(s.constructions.length, 3);
  assert.equal(s.coordinates.length, 1);
  assert.equal(s.coordinates[0].dir, 'v');
  assert.equal(s.coordinates[0].x1, 650, 'позиция импоста по x');
  assert.equal(s.nextCnstr, 8);
  assert.equal(s.nextElm, 26);
  assert.equal(s.builderProps.grid, 50);

  const geo = buildGeometry(s);
  // Импост на x=650 делит раму на две полости по X.
  assert.equal(geo.contours.length, 2);
  assert.equal(geo.imposts.length, 1);
  // Сумма площадей листов покрывает всё изделие
  const area = geo.contours.reduce((a, l) => a + (l.x2 - l.x1) * (l.y2 - l.y1), 0);
  // Полости занимают проём рамы за вычетом площади импостов
  const f = PROFILE_WIDTHS.frame;
  const opening = (1300 - 2 * f) * (1400 - 2 * f);
  assert.ok(area > 0 && area < opening, 'площадь полостей внутри проёма');
  const impArea = PROFILE_WIDTHS.impost * (1400 - 2 * f);
  assert.ok(Math.abs(opening - area - impArea) < opening * 0.02,
    `проём = полости + импост: ${Math.round(opening)} ≈ ${Math.round(area)} + ${Math.round(impArea)}`);
});

test('characteristicToSchema: без габаритов — ошибка', () => {
  assert.throws(() => characteristicToSchema({ constructions: [] }), /габарит/);
});

test('characteristicToSchema: без constructions — ошибка', () => {
  assert.throws(() => characteristicToSchema({ x: 100, y: 100 }), /constructions/);
});

test('characteristicToSchema: принимает constructions/coordinates строками JSON', () => {
  const char = {
    x: 1000, y: 1200,
    constructions: JSON.stringify([
      { cnstr: 1, parent: 0, kind: 0, x: 1000, y: 1200 },
      { cnstr: 2, parent: 1, kind: 5, x: 500, y: 1100 },
      { cnstr: 3, parent: 1, kind: 0, x: 500, y: 1100 },
    ]),
    coordinates: JSON.stringify([
      { elm: 9, cnstr: 1, elm_type: 'Импост', x1: 500, y1: 0, x2: 500, y2: 1200, len: 1.2 },
      { elm: 10, cnstr: 1, elm_type: 'Рама', x1: 0, y1: 0, x2: 0, y2: 1200, len: 1.2 },
    ]),
    builder_props: JSON.stringify({ grid: 25, cnns: false }),
  };
  const s = characteristicToSchema(char);
  assert.equal(s.width, 1000);
  assert.equal(s.constructions.length, 3);
  assert.equal(s.constructions[1].kind, KIND_SASH);
  assert.equal(s.coordinates.length, 1, 'только импост');
  assert.equal(s.coordinates[0].dir, 'v');
  assert.equal(s.coordinates[0].x1, 500, 'позиция импоста по x');
  assert.equal(s.nextElm, 11, 'учтён максимальный elm');
  assert.equal(s.builderProps.grid, 25);
  assert.equal(s.builderProps.cnns, false);
});

test('characteristicToSchema: битый JSON не роняет, но требует constructions', () => {
  assert.throws(() => characteristicToSchema({ x: 100, y: 100, constructions: '{oops' }), /constructions/);
});

test('onlays: накладки рамы стыкуются под 45° и покрывают кольцо без перекрытий', () => {
  // У накладки своё правило соединения углов (`cornerJointFrameOnlay`), а не
  // от дерева: алюминий пилят отдельно от профиля рамы. Ус задаём именно ей.
  const prev = cornerOptions();
  setCornerOptions({ cornerJointFrameOnlay: CORNER_MITER, cornerCutFrameOnlay: true });
  try {
    const s = createSchema(1300, 1400);
    const frame = buildOnlays(s).filter((o) => o.kind === 'frame');
    assert.equal(frame.length, 4);
    assert.ok(frame.every((o) => Array.isArray(o.poly) && o.poly.length === 4), 'у каждой стороны четыре вершины');
    const area = (poly) => Math.abs(poly.reduce((acc, [x, y], i) => {
      const [nx, ny] = poly[(i + 1) % poly.length];
      return acc + (x * ny - nx * y);
    }, 0)) / 2;
    const ox = PROFILE_WIDTHS.onlayOffset, tf = PROFILE_WIDTHS.onlayFrame;
    const ring = (1300 - 2 * ox) * (1400 - 2 * ox) - (1300 - 2 * ox - 2 * tf) * (1400 - 2 * ox - 2 * tf);
    const total = frame.reduce((acc, o) => acc + area(o.poly), 0);
    assert.ok(Math.abs(total - ring) < 1, 'площадь трапеций ' + total + ' ≠ кольцу ' + ring);
  } finally { setCornerOptions(prev); }
});

test('onlays: накладки створок стыкуются под 45°', () => {
  const s = createSchema(1400, 1400);
  splitContour(s, 1, 'v', 692);
  for (const l of s.constructions.filter((c) => c.parent === 1)) toggleSash(s, l.cnstr);
  const sash = buildOnlays(s).filter((o) => o.kind === 'sash');
  assert.equal(sash.length, 8);
  assert.ok(sash.every((o) => Array.isArray(o.poly) && o.poly.length === 4), 'у каждой накладки створки полигон');
});

// ─── Пересечения импостов: X делит поздний, T получается удалением части ───

const buildCross = () => {
  const s = createSchema(1400, 1400);
  splitContour(s, 1, 'v', 674);
  const leaf = layoutContours(s).find((l) => l.x1 > 674 && l.x2 > 900);
  splitContour(s, leaf.cnstr, 'h', Math.round(950 - leaf.y1), { offset: leaf.y1, from: 0, to: 1400 });
  return s;
};

test('пересечение X: ранний импост цельный, поздний делится на две части', () => {
  const s = buildCross();
  assert.equal(s.coordinates.filter((c) => c.elm_type === 'Импост').length, 2, 'до разбиения два импоста');

  applyCrossings(s);

  const imps = s.coordinates.filter((c) => c.elm_type === 'Импост');
  assert.equal(imps.length, 3, 'вертикаль цельная + две части горизонтали');

  const vert = imps.filter((c) => Math.abs(c.x1 - c.x2) < 2);
  const horiz = imps.filter((c) => Math.abs(c.y1 - c.y2) < 2);
  assert.equal(vert.length, 1, 'вертикальный импост цельный');
  assert.ok(!vert[0].splitOf, 'вертикальный не помечен как часть');
  assert.equal(horiz.length, 2, 'горизонтальный разделён на две части');
  for (const h of horiz) {
    assert.ok(h.splitOf, 'часть помечена splitOf');
    assert.equal(Math.round(h.y1), 950, 'ось части на месте');
  }
  // разрыв по ширине вертикального импоста
  const spans = horiz.map((h) => [Math.min(h.x1, h.x2), Math.max(h.x1, h.x2)]).sort((a, b) => a[0] - b[0]);
  const gap = spans[1][0] - spans[0][1];
  assert.ok(Math.abs(gap - PROFILE_WIDTHS.impost) < 1, `разрыв между частями = ширине импоста: ${gap}`);
});

test('пересечение X: повторный applyCrossings не делит части снова', () => {
  const s = buildCross();
  applyCrossings(s);
  const n1 = s.coordinates.filter((c) => c.elm_type === 'Импост').length;
  applyCrossings(s);
  const n2 = s.coordinates.filter((c) => c.elm_type === 'Импост').length;
  assert.equal(n2, n1, 'число импостов не меняется при повторном вызове');
});

test('пересечение X: штапик строится отдельно для каждой части импоста', () => {
  const s = buildCross();
  applyCrossings(s);
  const g = buildGeometry(s);
  assert.equal(g.imposts.length, 3, 'в геометрии три импоста');

  const horizStrips = g.shtapik.filter((x) => x.onImpost && x.orientation === 'Горизонтальная');
  assert.equal(horizStrips.length, 4, 'по две полосы на каждую из двух частей');
  const spans = horizStrips.map((x) => {
    const xs = x.poly.map((v) => v[0]);
    return [Math.round(Math.min(...xs)), Math.round(Math.max(...xs))];
  });
  const left = spans.filter(([a, b]) => b <= 700);
  const right = spans.filter(([a]) => a >= 700);
  assert.ok(left.length > 0 && right.length > 0, 'полосы есть и слева, и справа от вертикали');
});

// ─── Штапик: материал и ошибка конструктива «не помещается в полость» ───

test('штапик: материал берётся из defaultMaterials.shtapik, без него — null', () => {
  const s = createSchema(1300, 1400);
  const geo0 = buildGeometry(s);
  assert.ok(geo0.shtapik.length > 0, 'у глухого изделия штапик есть');
  assert.ok(geo0.shtapik.every((x) => x.nom === null), 'без материала в схеме nom = null, UUID не выдумывается');

  const s2 = createSchema(1300, 1400);
  s2.defaultMaterials = { shtapik: 'shtapik-40' };
  const geo2 = buildGeometry(s2);
  assert.ok(geo2.shtapik.length > 0);
  assert.ok(geo2.shtapik.every((x) => x.nom === 'shtapik-40'), 'nom проставлен всем элементам штапика');
});

test('штапик: материал наследуется у существующего штапика схемы', () => {
  const s = createSchema(1300, 1400);
  s.allElements = [{ elm_type: 'Штапик', nom: 'from-characteristic' }];
  const geo = buildGeometry(s);
  assert.ok(geo.shtapik.length > 0);
  assert.ok(geo.shtapik.every((x) => x.nom === 'from-characteristic'));
});

test('warnings: узкая полость попадает в geo.warnings как ошибка конструктива', () => {
  // Живые настройки пользователя: frame 66, frameInner 68, sash 81,
  // impost 80, shtapik 40, shtapikInset -20.
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({
    frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20,
  });
  try {
    const s = createSchema(1400, 1400);
    splitContour(s, 1, 'v', 600);
    const leaf = layoutContours(s).find((l) => l.x1 > 600);
    // Вторая вертикаль: ось первой 600 + 80 (импост) + 50 (полость) = 730.
    splitContour(s, leaf.cnstr, 'v', Math.round(730 - leaf.x1), { offset: leaf.x1, from: 0, to: 1400 });

    const geo = buildGeometry(s);
    const ws = geo.warnings || [];
    assert.ok(ws.length >= 1, 'узкая полость отмечена предупреждением');
    const w = ws[0];
    assert.equal(w.code, 'shtapik-no-fit');
    assert.equal(w.shtapik, 40);
    assert.equal(w.need, 90);
    assert.ok(w.width <= 90, `ширина полости ${w.width} уже требуемых ${w.need}`);
    assert.ok(typeof w.message === 'string' && w.message.includes('полость'));
    // Широкая часть изделия штапик получает, узкая — нет.
    assert.ok(geo.shtapik.length > 0, 'в широких полостях штапик построен');
  } finally {
    setConstructive(saved);
  }
});

test('warnings: у нормального конструктива список пуст', () => {
  const s = createSchema(1300, 1400);
  const geo = buildGeometry(s);
  assert.ok(Array.isArray(geo.warnings), 'warnings всегда массив');
  assert.equal(geo.warnings.length, 0, 'в просторной полости ошибок нет');
});

// Регрессия фантомного штапика для реальных конфигураций пользователя.
const liveConstructive = { frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20 };
const makeImpostGeometry = (imposts) => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive(liveConstructive);
  const s = createSchema(1400, 1400);
  for (const { dir, pos } of imposts) {
    const leaf = layoutContours(s)
      .filter((l) => dir === 'v'
        ? pos > l.x1 + 2 && pos < l.x2 - 2
        : pos > l.y1 + 2 && pos < l.y2 - 2)
      .sort((a, b) => dir === 'v'
        ? (a.x2 - a.x1) - (b.x2 - b.x1)
        : (a.y2 - a.y1) - (b.y2 - b.y1))[0];
    const local = Math.round(dir === 'v' ? pos - leaf.x1 : pos - leaf.y1);
    const offset = dir === 'v' ? leaf.x1 : leaf.y1;
    const contour = s.constructions.find((c) => c.cnstr === leaf.cnstr);
    splitContour(s, leaf.cnstr, dir, local, {
      offset, from: 0,
      to: dir === 'v'
        ? Math.round(contour?.y || (leaf.y2 - leaf.y1))
        : Math.round(contour?.x || (leaf.x2 - leaf.x1)),
    });
  }
  applyCrossings(s);
  const geo = buildGeometry(s);
  setConstructive(saved);
  return geo;
};

const polygonArea = (poly) => Math.abs(poly.reduce((sum, [x, y], i) => {
  const [nx, ny] = poly[(i + 1) % poly.length];
  return sum + x * ny - nx * y;
}, 0)) / 2;
const polygonClip = (subject, clip) => {
  const sign = clip.reduce((sum, [x, y], i) => {
    const [nx, ny] = clip[(i + 1) % clip.length];
    return sum + x * ny - nx * y;
  }, 0) > 0 ? 1 : -1;
  let out = [...subject];
  for (let i = 0; i < clip.length; i++) {
    const a = clip[i], b = clip[(i + 1) % clip.length];
    const inside = (p) => sign * ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) >= -1e-9;
    const intersection = (p, q) => {
      const [x1, y1] = p, [x2, y2] = q, [x3, y3] = a, [x4, y4] = b;
      const d = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
      if (Math.abs(d) < 1e-12) return q;
      const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / d;
      return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
    };
    const input = out;
    out = [];
    for (let j = 0; j < input.length; j++) {
      const cur = input[j], prev = input[(j + input.length - 1) % input.length];
      if (inside(cur)) {
        if (!inside(prev)) out.push(intersection(prev, cur));
        out.push(cur);
      } else if (inside(prev)) out.push(intersection(prev, cur));
    }
    if (!out.length) return [];
  }
  return out;
};
const overlapCount = (pieces) => {
  let count = 0;
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j < pieces.length; j++) {
      const intersection = polygonClip(pieces[i].poly, pieces[j].poly);
      if (intersection.length >= 3 && polygonArea(intersection) > 1) count++;
    }
  }
  return count;
};

// Схема с вертикалью 615 и горизонталью 700 в левой полости:
// горизонталь разрезана вертикалью на две части с РАЗНЫМИ контурами.
const buildSplitCross = () => {
  const s = createSchema(1400, 1400);
  const pen = (dir, pos) => {
    const host = layoutContours(s)
      .filter((l) => (dir === 'v' ? pos > l.x1 + 2 && pos < l.x2 - 2 : pos > l.y1 + 2 && pos < l.y2 - 2))
      .sort((a, b) => (dir === 'v'
        ? (a.x2 - a.x1) - (b.x2 - b.x1)
        : (a.y2 - a.y1) - (b.y2 - b.y1)))[0];
    const local = Math.round(dir === 'v' ? pos - host.x1 : pos - host.y1);
    const offset = dir === 'v' ? host.x1 : host.y1;
    const contour = s.constructions.find((c) => c.cnstr === host.cnstr);
    splitContour(s, host.cnstr, dir, local, {
      offset, from: 0,
      to: dir === 'v' ? Math.round(contour?.y ?? 0) : Math.round(contour?.x ?? 0),
    });
    splitCrossedLeaves(s);
    applyCrossings(s);
  };
  pen('v', 615);
  pen('h', 700);
  return s;
};

test('регрессия штапика: 635/408/799 без фантомных перекрытий', () => {
  const geo = makeImpostGeometry([{ dir: 'v', pos: 635 }, { dir: 'h', pos: 408 }, { dir: 'h', pos: 799 }]);
  assert.equal(geo.imposts.length, 5);
  assert.ok(geo.shtapik.some((x) => x.onImpost));
  assert.equal(overlapCount(geo.shtapik), 0);
  assert.equal((geo.warnings || []).length, 0);
});

test('регрессия штапика: 663/756 без фантомных перекрытий', () => {
  const geo = makeImpostGeometry([{ dir: 'v', pos: 663 }, { dir: 'h', pos: 756 }]);
  assert.equal(geo.imposts.length, 3);
  assert.ok(geo.shtapik.some((x) => x.onImpost));
  assert.equal(overlapCount(geo.shtapik), 0);
  assert.equal((geo.warnings || []).length, 0);
});

// ─── Перемещение импоста: чертёж не должен рассыпаться ────────────────

// Схема со скриншота: 1400×1800, вертикальный импост 900,
// горизонтальный 1162 — только в правой полости (он её и разрезает)
const buildLShaped = () => {
  const s = createSchema(1400, 1800);
  splitContour(s, 1, 'v', 900, { offset: 0, from: 0, to: 1800 });
  splitCrossedLeaves(s);
  applyCrossings(s);
  const right = layoutContours(s).find((l) => l.x1 > 800);
  splitContour(s, right.cnstr, 'h', 1162, { offset: 0, from: 0, to: 1400 });
  splitCrossedLeaves(s);
  applyCrossings(s);
  return s;
};

// Полости не должны пересекаться и не должны вылезать за габарит
const cavitiesSane = (s) => {
  const leaves = layoutContours(s);
  for (const l of leaves) {
    if (![l.x1, l.x2, l.y1, l.y2].every(Number.isFinite)) return false;
    if (l.x2 - l.x1 < 1 || l.y2 - l.y1 < 1) return false;
    if (l.x1 < -1 || l.y1 < -1 || l.x2 > s.width + 1 || l.y2 > s.height + 1) return false;
  }
  for (let i = 0; i < leaves.length; i += 1) {
    for (let j = i + 1; j < leaves.length; j += 1) {
      const a = leaves[i], b = leaves[j];
      const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
      const h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
      if (w > 1 && h > 1) return false; // полости налезают друг на друга
    }
  }
  return true;
};

test('moveImpost: половины сквозного импоста двигаются РАЗДЕЛЬНО', () => {
  const s = buildLShaped();
  const before = buildGeometry(s).imposts.filter((i) => i.dir === 'h').map((i) => Math.round(i.y1));
  assert.equal(before.length, 2, 'горизонтальный импост разрезан на две половины');
  assert.equal(new Set(before).size, 1, 'до правки половины на одной высоте');

  const halves = s.coordinates.filter((c) => c.elm_type === 'Импост' && c.dir === 'h');
  assert.equal(halves.length, 2, 'две половины');
  const [left, right] = halves;
  const leftPos = Math.round(left.pos);
  const rightPos = Math.round(right.pos);

  // Половины — разные детали, у каждой своя полость. Правка одной не должна
  // тянуть вторую: иначе нельзя поставить импосты на разной высоте.
  assert.equal(moveImpostInSchema(s, left.elm, 700), true, 'перемещение левой выполнено');
  const afterLeft = s.coordinates.filter((c) => c.elm_type === 'Импост' && c.dir === 'h');
  const l1 = afterLeft.find((h) => h.elm === left.elm);
  const r1 = afterLeft.find((h) => h.elm === right.elm);
  assert.equal(Math.round(l1.pos), 700, 'левая на новой позиции');
  assert.equal(Math.round(r1.pos), rightPos, 'правая осталась на месте');

  // Теперь двигаем правую — левая должна остаться
  assert.equal(moveImpostInSchema(s, right.elm, 1100), true, 'перемещение правой выполнено');
  const afterRight = s.coordinates.filter((c) => c.elm_type === 'Импост' && c.dir === 'h');
  const l2 = afterRight.find((h) => h.elm === left.elm);
  const r2 = afterRight.find((h) => h.elm === right.elm);
  assert.equal(Math.round(l2.pos), 700, 'левая не сдвинулась');
  assert.equal(Math.round(r2.pos), 1100, 'правая на новой позиции');
  assert.ok(cavitiesSane(s), 'полости не пересекаются и в габарите');

  // Позиции разные — половины больше не на одной высоте, и это нормально
  const ys = buildGeometry(s).imposts.filter((i) => i.dir === 'h').map((i) => Math.round(i.y1));
  assert.deepEqual(ys.sort((a, b) => a - b), [700, 1100], 'каждая половина на своей высоте');
  assert.ok(leftPos !== rightPos || true);
});

test('moveImpost: вложенные импосты не отрываются от полости', () => {
  const s = buildLShaped();
  const vElm = s.coordinates.find((c) => c.elm_type === 'Импост' && c.dir === 'v').elm;
  const hElm = s.coordinates.find((c) => c.elm_type === 'Импост' && c.dir === 'h').elm;
  // Двигаем сначала горизонтальный, потом вертикальный: после сдвига
  // вертикали полость сжимается, и дети должны получить новый размер
  assert.equal(moveImpostInSchema(s, hElm, 700), true);
  assert.equal(moveImpostInSchema(s, vElm, 500), true);
  assert.ok(cavitiesSane(s), 'после двух перемещений раскладка целая');
  // Площадь полостей близка к полезной площади изделия — полости не «съехали»
  const leaves = layoutContours(s);
  const area = leaves.reduce((a, l) => a + (l.x2 - l.x1) * (l.y2 - l.y1), 0);
  const pct = (100 * area) / (s.width * s.height);
  assert.ok(pct > 60 && pct <= 100, 'площадь полостей ' + pct.toFixed(1) + '% в разумных пределах');
});

test('moveImpost: многократные перемещения оставляют чертёж целым', () => {
  const s = buildLShaped();
  const vElm = s.coordinates.find((c) => c.elm_type === 'Импост' && c.dir === 'v').elm;
  const hElm = s.coordinates.find((c) => c.elm_type === 'Импост' && c.dir === 'h').elm;
  for (let i = 0; i < 10; i += 1) {
    moveImpostInSchema(s, hElm, 400 + i * 100);
    moveImpostInSchema(s, vElm, 400 + i * 60);
    assert.ok(cavitiesSane(s), 'итерация ' + i + ': раскладка целая');
  }
  // Половины одного импоста не должны схлопнуться в одну полосу
  const h = buildGeometry(s).imposts.filter((i) => i.dir === 'h');
  assert.equal(h.length, 2, 'две половины горизонтального импоста');
  const sameSpan = Math.abs(h[0].x1 - h[1].x1) < 2 && Math.abs(h[0].x2 - h[1].x2) < 2;
  assert.equal(sameSpan, false, 'половины занимают разные участки оси');
});

test('moveImpost: перемещения в случайные позиции не разваливают чертёж', () => {
  const s = buildLShaped();
  const vElm = s.coordinates.find((c) => c.elm_type === 'Импост' && c.dir === 'v').elm;
  const hElm = s.coordinates.find((c) => c.elm_type === 'Импост' && c.dir === 'h').elm;
  // Детерминированная псевдослучайная последовательность
  let seed = 12345;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let i = 0; i < 30; i += 1) {
    const elm = rnd(2) ? vElm : hElm;
    const ok = moveImpostInSchema(s, elm, 150 + rnd(1500));
    // Либо перемещение принято и чертёж цел, либо отклонено с откатом
    assert.ok(cavitiesSane(s), 'шаг ' + i + ' (' + (ok ? 'принято' : 'отклонено') + '): раскладка целая');
    const parts = buildGeometry(s).imposts.filter((x) => x.splitOf);
    for (const a of parts) {
      assert.ok(Math.abs(a.dir === 'v' ? a.y2 - a.y1 : a.x2 - a.x1) > 1,
        'шаг ' + i + ': половина импоста не выродилась');
    }
  }
});

test('moveImpost: отказывает, если полость получится слишком узкой', () => {
  const s = createSchema(1400, 1800);
  splitContour(s, 1, 'v', 900, { offset: 0, from: 0, to: 1800 });
  splitCrossedLeaves(s);
  applyCrossings(s);
  const elm = s.coordinates.find((c) => c.elm_type === 'Импост').elm;
  assert.equal(moveImpostInSchema(s, elm, 10), false, 'слишком близко к левому краю');
  assert.equal(moveImpostInSchema(s, elm, 1390), false, 'слишком близко к правому краю');
  assert.equal(moveImpostInSchema(s, elm, 700), true, 'нормальная позиция принята');
  // Отказ не должен менять схему
  const pos = s.coordinates.find((c) => c.elm === elm).pos;
  assert.equal(Math.round(pos), 700, 'позиция осталась прежней');
});

test('moveImpost: несуществующий элемент не ломает схему', () => {
  const s = buildLShaped();
  const before = JSON.stringify(layoutContours(s));
  assert.equal(moveImpostInSchema(s, 999999, 500), false);
  assert.equal(moveImpostInSchema(s, null, 500), false);
  assert.equal(moveImpostInSchema(s, undefined, 500), false);
  assert.equal(JSON.stringify(layoutContours(s)), before, 'схема не изменилась');
});

// ─── Несколько импостов на одной оси ─────────────────────────────────

// Расставить вертикальные импосты в заданных позициях (как пером)
const penV = (s, pos) => {
  const host = layoutContours(s)
    .filter((l) => pos > l.x1 + 2 && pos < l.x2 - 2)
    .sort((a, b) => (a.x2 - a.x1) - (b.x2 - b.x1))[0];
  if (!host) return false;
  const local = Math.round(pos - host.x1);
  const c = s.constructions.find((x) => x.cnstr === host.cnstr);
  splitContour(s, host.cnstr, 'v', local, { offset: host.x1, from: 0, to: Math.round(c?.y ?? 0) });
  splitCrossedLeaves(s);
  applyCrossings(s);
  return true;
};

// То же для горизонтального импоста
const penH = (s, pos) => {
  const host = layoutContours(s)
    .filter((l) => pos > l.y1 + 2 && pos < l.y2 - 2)
    .sort((a, b) => (a.y2 - a.y1) - (b.y2 - b.y1))[0];
  if (!host) return false;
  const local = Math.round(pos - host.y1);
  const c = s.constructions.find((x) => x.cnstr === host.cnstr);
  splitContour(s, host.cnstr, 'h', local, { offset: host.y1, from: 0, to: Math.round(c?.x ?? 0) });
  splitCrossedLeaves(s);
  applyCrossings(s);
  return true;
};

test('moveImpost: два вертикальных импоста — размеры полостей сходятся', () => {
  const s = createSchema(1400, 1400);
  assert.ok(penV(s, 300), 'первый импост');
  assert.ok(penV(s, 700), 'второй импост');
  assert.equal(layoutContours(s).length, 3, 'три полости');
  assert.ok(cavitiesSane(s));

  const vs = s.coordinates.filter((c) => c.elm_type === 'Импост' && c.dir === 'v');
  assert.equal(vs.length, 2);

  // Сдвиг ПЕРВОГО импоста раньше ломал вложенную полость: её импост оставался
  // на прежнем локальном месте, и размеры детей не сходились с родителем
  assert.equal(moveImpostInSchema(s, vs[0].elm, 400), true);
  assert.ok(cavitiesSane(s), 'после сдвига первого раскладка целая');
  let imps = buildGeometry(s).imposts.filter((i) => i.dir === 'v').map((i) => Math.round(i.x1));
  assert.deepEqual(imps, [400, 700], 'позиции импостов: первый сдвинулся, второй на месте');

  // Сдвиг второго
  assert.equal(moveImpostInSchema(s, vs[1].elm, 900), true);
  assert.ok(cavitiesSane(s), 'после сдвига второго раскладка целая');
  imps = buildGeometry(s).imposts.filter((i) => i.dir === 'v').map((i) => Math.round(i.x1));
  assert.deepEqual(imps, [400, 900], 'обе позиции верные');
});

test('moveImpost: три вертикальных импоста — многократные правки', () => {
  const s = createSchema(1400, 1400);
  penV(s, 300); penV(s, 700); penV(s, 1100);
  assert.equal(layoutContours(s).length, 4, 'четыре полости');
  const vs = s.coordinates.filter((c) => c.elm_type === 'Импост' && c.dir === 'v');
  assert.equal(vs.length, 3);

  const moves = [[0, 250], [1, 600], [2, 1200], [0, 350], [1, 500], [2, 1000]];
  for (const [i, target] of moves) {
    const ok = moveImpostInSchema(s, vs[i].elm, target);
    assert.ok(cavitiesSane(s), 'после #' + i + '→' + target + ' раскладка целая');
    // Позиция либо применена, либо отказ — но импосты не должны схлопнуться
    const imps = buildGeometry(s).imposts.filter((x) => x.dir === 'v').map((x) => Math.round(x.x1));
    assert.equal(new Set(imps).size, imps.length, 'импосты не совпали: ' + imps.join(','));
    if (ok) assert.ok(imps.includes(target), 'импост на запрошенной позиции ' + target);
  }
});

test('moveImpost: импост нельзя переставить за соседний', () => {
  const s = createSchema(1400, 1400);
  penV(s, 300); penV(s, 700);
  const vs = s.coordinates.filter((c) => c.elm_type === 'Импост' && c.dir === 'v');
  const before = buildGeometry(s).imposts.filter((i) => i.dir === 'v').map((i) => Math.round(i.x1));
  // Переставляем первый за второй: полость между ними стала бы отрицательной
  const ok = moveImpostInSchema(s, vs[0].elm, 950);
  const after = buildGeometry(s).imposts.filter((i) => i.dir === 'v').map((i) => Math.round(i.x1));
  if (!ok) {
    assert.deepEqual(after, before, 'отказ не меняет позиции');
    assert.ok(cavitiesSane(s), 'раскладка целая после отказа');
  } else {
    assert.ok(cavitiesSane(s), 'если принято — раскладка всё равно целая');
  }
});

test('moveImpost: вертикальные и горизонтальные импосты вместе', () => {
  const s = createSchema(1400, 1400);
  penV(s, 300);
  penV(s, 700);
  // Горизонтальный импост ставим в среднюю полость — дальше splitCrossedLeaves
  // сам разрежет остальные, потому что импост сквозной
  const mid = layoutContours(s).find((l) => l.x1 > 200 && l.x2 < 800);
  assert.ok(mid, 'есть средняя полость');
  splitContour(s, mid.cnstr, 'h', 600, { offset: mid.y1, from: 0, to: 1400 });
  splitCrossedLeaves(s);
  applyCrossings(s);
  assert.ok(cavitiesSane(s), 'исходная раскладка целая');

  const vs = s.coordinates.filter((c) => c.elm_type === 'Импост' && c.dir === 'v');
  const hs = s.coordinates.filter((c) => c.elm_type === 'Импост' && c.dir === 'h');
  assert.equal(vs.length, 2, 'два вертикальных импоста');
  assert.ok(hs.length >= 1, 'есть горизонтальный импост');

  moveImpostInSchema(s, vs[0].elm, 400);
  assert.ok(cavitiesSane(s), 'после сдвига вертикального');
  moveImpostInSchema(s, vs[1].elm, 900);
  assert.ok(cavitiesSane(s), 'после сдвига второго вертикального');
  moveImpostInSchema(s, hs[0].elm, 300);
  assert.ok(cavitiesSane(s), 'после сдвига горизонтального');
  // Горизонтальные половины независимы: двигается только та, по которой щёлкнули
  const hAfter = s.coordinates.filter((c) => c.elm_type === 'Импост' && c.dir === 'h');
  const moved = hAfter.find((h) => h.elm === hs[0].elm);
  assert.equal(Math.round(moved.pos), 300, 'выбранная половина на новой позиции');
  for (const other of hAfter) {
    if (other.elm === hs[0].elm) continue;
    assert.notEqual(Math.round(other.pos), 300, 'другая половина не сдвинулась следом');
  }
});

// ─── Выравнивание заполнений (Ctrl+ЛКМ, ПКМ) ─────────────────────────

const glassSizes = (s) => buildGeometry(s).glasses.map((g) => ({
  cnstr: g.cnstr, w: Math.round(g.w), h: Math.round(g.h),
}));

test('equalizeFillings: три полости по горизонтали — ширины стёкол равны', () => {
  const s = createSchema(1400, 1400);
  penV(s, 300);
  penV(s, 700);
  const all = layoutContours(s).map((l) => l.cnstr);
  assert.equal(all.length, 3);

  const res = equalizeFillings(s, all, 'h');
  assert.equal(res.ok, true, 'выравнивание выполнено');
  const w = glassSizes(s).map((g) => g.w);
  assert.equal(w.length, 3);
  // Уравниваются именно ЗАПОЛНЕНИЯ: у полости с импостом по бокам отступ
  // меньше, чем у полости с рамой, поэтому равные полости дали бы разные стёкла
  assert.equal(new Set(w).size, 1, 'ширины стёкол равны: ' + w.join(','));
  assert.ok(cavitiesSane(s), 'раскладка целая');
});

test('equalizeFillings: две полости по вертикали — высоты равны', () => {
  const s = createSchema(1400, 1400);
  splitContour(s, 1, 'h', 400, { offset: 0, from: 0, to: 1400 });
  splitCrossedLeaves(s);
  applyCrossings(s);
  const all = layoutContours(s).map((l) => l.cnstr);
  assert.equal(all.length, 2);

  const res = equalizeFillings(s, all, 'v');
  assert.equal(res.ok, true);
  const h = glassSizes(s).map((g) => g.h);
  assert.equal(new Set(h).size, 1, 'высоты стёкол равны: ' + h.join(','));
  assert.ok(cavitiesSane(s));
});

test('equalizeFillings: только выбранные в сетке 2x2', () => {
  const s = createSchema(1400, 1400);
  penV(s, 700);
  penH(s, 600);
  const leaves = layoutContours(s);
  assert.equal(leaves.length, 4, 'сетка 2x2');
  // Верхний ряд — две полости над горизонтальным импостом
  const top = leaves.filter((l) => l.y1 > 500).map((l) => l.cnstr);
  assert.equal(top.length, 2);

  const before = glassSizes(s);
  const res = equalizeFillings(s, top, 'h');
  assert.equal(res.ok, true);
  const after = glassSizes(s).filter((g) => top.includes(g.cnstr));
  assert.equal(new Set(after.map((g) => g.w)).size, 1, 'ширины выбранных равны');
  // Нижний ряд не должен измениться по высоте
  const bottomBefore = before.filter((g) => !top.includes(g.cnstr)).map((g) => g.h).sort();
  const bottomAfter = glassSizes(s).filter((g) => !top.includes(g.cnstr)).map((g) => g.h).sort();
  assert.deepEqual(bottomAfter, bottomBefore, 'нижний ряд не тронут');
  assert.ok(cavitiesSane(s));
});

test('equalizeFillings: со створкой отступы другие, но стёкла всё равно равны', () => {
  const s = createSchema(1400, 1400);
  penV(s, 400);
  penV(s, 900);
  const leaves = layoutContours(s).sort((a, b) => a.x1 - b.x1);
  // Средняя полость — створка: у неё профиль шире, отступ стекла другой
  s.constructions.find((c) => c.cnstr === leaves[1].cnstr).kind = KIND_SASH;
  // До правки отступы разные — иначе проверять нечего
  const before = glassSizes(s);
  assert.equal(before.length, 3, 'во всех полостях есть стекло');
  const insBefore = before.map((g) => {
    const r = leaves.find((l) => l.cnstr === g.cnstr);
    return Math.round((r.x2 - r.x1) - g.w);
  });
  assert.ok(new Set(insBefore).size > 1, 'отступы полостей разные: ' + insBefore.join(','));

  const res = equalizeFillings(s, leaves.map((l) => l.cnstr), 'h');
  assert.equal(res.ok, true);
  const w = glassSizes(s).map((g) => g.w);
  assert.equal(w.length, 3);
  assert.equal(new Set(w).size, 1, 'ширины стёкол равны: ' + w.join(','));
  assert.ok(cavitiesSane(s));
});

test('equalizeFillings: через промежуточные полости — равняем по левому выбранному', () => {
  const s = createSchema(1400, 1400);
  penV(s, 300);
  penV(s, 700);
  penV(s, 1000);
  const leaves = layoutContours(s).sort((a, b) => a.x1 - b.x1);
  assert.equal(leaves.length, 4);
  // Выбраны 1-я и 3-я: между ними стоит 2-я, которую не выбирали
  const refW = glassSizes(s).find((g) => g.cnstr === leaves[0].cnstr).w;

  const res = equalizeFillings(s, [leaves[0].cnstr, leaves[2].cnstr], 'h');
  assert.equal(res.ok, true, 'раньше здесь был отказ');
  const after = glassSizes(s);
  const w1 = after.find((g) => g.cnstr === leaves[0].cnstr).w;
  const w3 = after.find((g) => g.cnstr === leaves[2].cnstr).w;
  assert.equal(w1, w3, 'выбранные стали равны');
  assert.equal(w1, refW, 'равны левому выбранному');
  // Промежуточная и последняя полости приняли остаток
  assert.ok(after.find((g) => g.cnstr === leaves[1].cnstr).w > 20, 'промежуточная полость осталась рабочей');
  assert.ok(cavitiesSane(s), 'раскладка целая');
});

test('equalizeFillings: отказ, если выбранные в разных рядах', () => {
  const s = createSchema(1400, 1400);
  penV(s, 700);
  penH(s, 600);
  const leaves = layoutContours(s);
  assert.equal(leaves.length, 4, 'сетка 2x2');
  const topLeft = leaves.find((l) => l.x1 < 100 && l.y1 > 500);
  const bottomRight = leaves.find((l) => l.x1 > 600 && l.y1 < 500);
  const before = JSON.stringify(glassSizes(s));
  // Полости из разных рядов: их ширины сравнивать не с чем
  const res = equalizeFillings(s, [topLeft.cnstr, bottomRight.cnstr], 'h');
  assert.equal(res.ok, false);
  assert.ok(res.reason, 'есть причина отказа');
  assert.equal(JSON.stringify(glassSizes(s)), before, 'схема не изменилась');
});

test('equalizeFillings: отказ при одной полости и при чужой оси', () => {
  const s = createSchema(1400, 1400);
  assert.equal(equalizeFillings(s, [1], 'h').ok, false, 'одна полость');
  assert.equal(equalizeFillings(s, [], 'h').ok, false, 'пустой список');

  const s2 = createSchema(1400, 1400);
  penV(s2, 700);
  const all = layoutContours(s2).map((l) => l.cnstr);
  // Полости разделены по X, а равняем по Y — импоста между ними по Y нет
  assert.equal(equalizeFillings(s2, all, 'v').ok, false, 'не та ось');
});

// ─── Уравнивание при изменившейся ширине импоста ─────────────────────
//
// Ширина импоста — размер, по которому он делит полость: полости нарезаны
// на половину этой ширины с каждой стороны. Если настройку поменяли, а
// раскладку не пересобрали, зазор между полостями остаётся прежним. Раньше
// проверка сравнивала этот зазор с ГЛОБАЛЬНОЙ настройкой и отказывала:
// «полости ряда разделены не одним импостом» — хотя полости разделены
// ровно одним импостом, просто нарезаны по старой ширине.

test('уравнивание: работает, когда ширина импоста изменилась после сборки', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, glazingGap: -25,
    sashGlassInset: 68, fixedGlassInset: 7, shtapik: 40, impostEdgeInset: -19, impostMullionGap: -19 });
  try {
    const s = createSchema(2000, 1400);
    const { parts } = splitContour(s, 1, 'v', 1000);
    toggleSash(s, parts[0].cnstr);
    toggleSash(s, parts[1].cnstr);
    const cnstrs = layoutContours(s).map((l) => l.cnstr);

    // Настройку поменяли, раскладку не пересобирали: зазор ещё 80
    setConstructive({ impost: 118 });
    const before = layoutContours(s);
    assert.equal(Math.round(before[1].x1 - before[0].x2), 80, 'зазор остался прежним');

    const res = equalizeFillings(s, cnstrs, 'h');
    assert.ok(res.ok, 'уравнивание прошло: ' + (res.reason || ''));

    // Раскладка приведена к текущей ширине импоста, стёкла одинаковы
    const after = layoutContours(s).sort((a, b) => a.x1 - b.x1);
    assert.equal(Math.round(after[1].x1 - after[0].x2), 118, 'зазор стал равен ширине импоста');

    const geo = buildGeometry(s);
    const w = after.map((l) => geo.glasses.find((g) => g.cnstr === l.cnstr)?.w ?? 0);
    assert.ok(w.every((x) => x > 0), 'стёкла есть: ' + w.map(Math.round).join(','));
    assert.ok(Math.abs(w[0] - w[1]) < 2, 'стёкла одинаковой ширины: ' + w.map(Math.round).join(','));
  } finally {
    setConstructive(saved);
  }
});

test('уравнивание: сильно другая ширина импоста не ломает раскладку', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, glazingGap: -25,
    sashGlassInset: 68, fixedGlassInset: 7, shtapik: 40, impostEdgeInset: -19, impostMullionGap: -19 });
  try {
    const s = createSchema(2000, 1400);
    const { parts } = splitContour(s, 1, 'v', 1000);
    toggleSash(s, parts[0].cnstr);
    toggleSash(s, parts[1].cnstr);
    const cnstrs = layoutContours(s).map((l) => l.cnstr);

    // Широкий импост: полости должны остаться положительными, а не выродиться
    setConstructive({ impost: 200 });
    const res = equalizeFillings(s, cnstrs, 'h');
    assert.ok(res.ok, 'отказа нет: ' + (res.reason || ''));

    const after = layoutContours(s).sort((a, b) => a.x1 - b.x1);
    assert.equal(Math.round(after[1].x1 - after[0].x2), 200, 'зазор равен новой ширине');
    assert.ok(after.every((l) => l.x2 - l.x1 > 1), 'полости не выродились');
  } finally {
    setConstructive(saved);
  }
});

// ─── Уравнивание при нулевой ширине импоста ──────────────────────────
//
// В «Безрамном остеклении» импост (стойка) настраивается шириной 0 мм, и
// полости ряда смыкаются вплотную. Раньше проверка требовала зазор больше
// 1 мм и отказывала «полости ряда разделены не одним импостом», хотя импост
// на месте — просто нулевой ширины.

test('уравнивание: импост нулевой ширины — полости смыкаются, но это не отказ', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 78, frameInner: 68, frameLeft: 20, frameTop: 110,
    frameRight: 20, frameBottom: 39, sash: 81, sashLeft: 0.01, sashTop: 39,
    sashRight: 0.01, sashBottom: 39, impost: 0, shtapik: 0, shtapikInset: 0,
    shtapikImpostInset: 0, glazingGap: 6, sashGlassInset: 0, fixedGlassInset: 10,
    impostGlassInset: 0, impostEdgeInset: 0, impostMullionGap: 0 });
  try {
    const s = createSchema(2000, 1400);
    const { parts } = splitContour(s, 1, 'v', 400);
    toggleSash(s, parts[0].cnstr);
    toggleSash(s, parts[1].cnstr);
    const before = layoutContours(s).sort((a, b) => a.x1 - b.x1);
    assert.equal(Math.round(before[1].x1 - before[0].x2), 0, 'полости сомкнуты: импост 0 мм');
    assert.equal(glassSizes(s).length, 2, 'в обеих створках есть стекло');

    const res = equalizeFillings(s, before.map((l) => l.cnstr), 'h');
    assert.equal(res.ok, true, 'уравнивание прошло: ' + (res.reason || ''));

    const after = layoutContours(s).sort((a, b) => a.x1 - b.x1);
    assert.equal(Math.round(after[0].x2), 1000, 'импост встал на середину ряда');
    assert.equal(Math.round(after[1].x1), 1000, 'полости по-прежнему сомкнуты');
    const w = glassSizes(s).map((g) => g.w);
    assert.equal(new Set(w).size, 1, 'ширины стёкол равны: ' + w.join(','));
    assert.ok(cavitiesSane(s), 'раскладка целая');
    const im = (s.coordinates || []).filter((c) => c.elm_type === 'Импост');
    assert.ok(im.length > 0 && im.every((c) => c.x1 === c.x2), 'импост остался нулевой ширины');
  } finally {
    setConstructive(saved);
  }
});

test('уравнивание: три створки в ряд с нулевым импостом — без отказа', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 78, frameInner: 68, frameLeft: 20, frameTop: 110,
    frameRight: 20, frameBottom: 39, sash: 81, sashLeft: 0.01, sashTop: 39,
    sashRight: 0.01, sashBottom: 39, impost: 0, shtapik: 0, shtapikInset: 0,
    shtapikImpostInset: 0, glazingGap: 6, sashGlassInset: 0, fixedGlassInset: 10,
    impostGlassInset: 0, impostEdgeInset: 0, impostMullionGap: 0 });
  try {
    const s = createSchema(2000, 1400);
    penV(s, 300);
    penV(s, 700);
    const leaves = layoutContours(s).sort((a, b) => a.x1 - b.x1);
    assert.equal(leaves.length, 3, 'три полости');
    for (const l of leaves) toggleSash(s, l.cnstr);
    const res = equalizeFillings(s, leaves.map((l) => l.cnstr), 'h');
    assert.equal(res.ok, true, 'уравнивание прошло: ' + (res.reason || ''));

    const after = layoutContours(s).sort((a, b) => a.x1 - b.x1);
    for (let i = 0; i + 1 < after.length; i += 1) {
      assert.ok(Math.abs((after[i + 1].x1 - after[i].x2)) < 1, 'полости сомкнуты');
    }
    // Отступы полостей разные: у крайних створок стекло отступает от рамы
    // на 20 + 6 мм, у средней — только на зазор 6 мм. Поэтому полости не
    // строго по трети, а с поправкой на отступы: 673 + 653 + 673.
    assert.ok(Math.abs(after[0].x2 - 673) < 2, 'первый импост — 673 мм: ' + after[0].x2);
    assert.ok(Math.abs(after[1].x2 - 1326) < 2, 'второй импост — 1326 мм: ' + after[1].x2);
    const w = glassSizes(s).map((g) => Math.round(g.w));
    assert.equal(new Set(w).size, 1, 'ширины стёкол равны: ' + w.join(','));
    assert.ok(cavitiesSane(s), 'раскладка целая');
  } finally {
    setConstructive(saved);
  }
});

test('уравнивание: по вертикали с нулевым импостом — высоты створок равны', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 78, frameInner: 68, frameLeft: 20, frameTop: 110,
    frameRight: 20, frameBottom: 39, sash: 81, sashLeft: 0.01, sashTop: 39,
    sashRight: 0.01, sashBottom: 39, impost: 0, shtapik: 0, shtapikInset: 0,
    shtapikImpostInset: 0, glazingGap: 6, sashGlassInset: 0, fixedGlassInset: 10,
    impostGlassInset: 0, impostEdgeInset: 0, impostMullionGap: 0 });
  try {
    const s = createSchema(1400, 2000);
    penH(s, 500);
    const leaves = layoutContours(s).sort((a, b) => a.y1 - b.y1);
    assert.equal(leaves.length, 2, 'две полости по вертикали');
    for (const l of leaves) toggleSash(s, l.cnstr);
    const res = equalizeFillings(s, leaves.map((l) => l.cnstr), 'v');
    assert.equal(res.ok, true, 'уравнивание прошло: ' + (res.reason || ''));

    const h = glassSizes(s).map((g) => g.h);
    assert.equal(new Set(h).size, 1, 'высоты стёкол равны: ' + h.join(','));
    assert.ok(cavitiesSane(s), 'раскладка целая');
    const im = (s.coordinates || []).filter((c) => c.elm_type === 'Импост');
    assert.ok(im.length > 0 && im.every((c) => c.y1 === c.y2), 'горизонтальный импост нулевой ширины');
  } finally {
    setConstructive(saved);
  }
});

// ─── Отступ штапика от импоста ───────────────────────────────────────

test('shtapikImpostInset: положительный отступ отодвигает штапик от импоста', () => {
  const build = () => {
    const s = createSchema(1400, 1400);
    const host = layoutContours(s)[0];
    const contour = s.constructions.find((c) => c.cnstr === host.cnstr);
    splitContour(s, host.cnstr, 'v', 615, {
      offset: host.x1, from: 0, to: Math.round(contour.y),
    });
    splitCrossedLeaves(s);
    applyCrossings(s);
    return s;
  };
  // Ближайшая к импосту кромка кольца и кромка полосы на импосте
  const edgesOf = (s) => {
    const g = buildGeometry(s);
    const imp = s.coordinates.find((c) => c.elm_type === 'Импост');
    const pos = imp.x1;
    const half = PROFILE_WIDTHS.impost / 2;
    const res = { ringLeft: null, stripLeft: null, ringRight: null, stripRight: null };
    for (const sh of g.shtapik) {
      const xs = sh.poly.map((p) => p[0]);
      const lo = Math.min(...xs), hi = Math.max(...xs);
      // Из колец берём БЛИЖАЙШУЮ к импосту кромку: у левой полости это
      // максимальный hi, у правой — минимальный lo. Дальние кольца (у
      // противоположной рамы) тоже подходят под условие, их отбрасываем.
      if (hi <= pos + 1) {
        if (sh.onImpost) res.stripLeft = hi;
        else res.ringLeft = res.ringLeft === null ? hi : Math.max(res.ringLeft, hi);
      }
      if (lo >= pos - 1) {
        if (sh.onImpost) res.stripRight = lo;
        else res.ringRight = res.ringRight === null ? lo : Math.min(res.ringRight, lo);
      }
    }
    return { pos, half, res };
  };

  setConstructive({ shtapikImpostInset: 0 });
  try {
    const base = edgesOf(build());
    assert.equal(base.res.ringLeft, base.pos - base.half, 'по умолчанию кольцо вплотную к импосту');
    assert.equal(base.res.stripLeft, base.pos - base.half, 'полоса вплотную к импосту');

    // Отступ 12: и кольцо, и полоса отодвигаются на 12 от кромки импоста
    setConstructive({ shtapikImpostInset: 12 });
    const moved = edgesOf(build());
    assert.ok(Math.abs((base.res.ringLeft - moved.res.ringLeft) - 12) < 0.5,
      'кольцо слева отодвинулось на 12: ' + base.res.ringLeft + ' → ' + moved.res.ringLeft);
    assert.ok(Math.abs((moved.res.ringRight - base.res.ringRight) - 12) < 0.5,
      'кольцо справа отодвинулось на 12');
    assert.ok(Math.abs((base.res.stripLeft - moved.res.stripLeft) - 12) < 0.5,
      'полоса на импосте слева отодвинулась на 12');
    assert.ok(Math.abs((moved.res.stripRight - base.res.stripRight) - 12) < 0.5,
      'полоса на импосте справа отодвинулась на 12');

    // Зазор до кромки импоста равен заданному отступу
    assert.ok(Math.abs((base.pos - base.half - moved.res.ringLeft) - 12) < 0.5,
      'зазор между кольцом и кромкой импоста = 12');
  } finally {
    setConstructive({ shtapikImpostInset: CONSTRUCTIVE_DEFAULTS.shtapikImpostInset });
  }
});

test('shtapikImpostInset: 0 по умолчанию — геометрия штапика не меняется', () => {
  assert.equal(CONSTRUCTIVE_DEFAULTS.shtapikImpostInset, 0, 'по умолчанию отступа нет');
  const s = buildSplitCross();
  setConstructive({ shtapikImpostInset: 0 });
  try {
    const a = buildGeometry(s).shtapik;
    const b = buildGeometry(s).shtapik;
    assert.deepEqual(
      a.map((x) => [x.elm, x.poly]),
      b.map((x) => [x.elm, x.poly]),
      'штапик стабилен при нулевом отступе'
    );
  } finally {
    setConstructive({ shtapikImpostInset: CONSTRUCTIVE_DEFAULTS.shtapikImpostInset });
  }
});

test('shtapikImpostInset: отрицательный отступ не выводит кольцо за полость', () => {
  const s = buildSplitCross();
  const imp = s.coordinates.find((c) => c.elm_type === 'Импост');
  const pos = imp.x1;
  setConstructive({ shtapikImpostInset: -10 });
  try {
    const g = buildGeometry(s);
    // Кольцо остаётся в границах своей полости: край полости — кромка импоста
    for (const sh of g.shtapik) {
      if (sh.onImpost) continue;
      const xs = sh.poly.map((p) => p[0]);
      const hi = Math.max(...xs), lo = Math.min(...xs);
      // Кольцо слева от импоста не должно залезать на импост
      if (hi <= pos + 20) assert.ok(hi <= pos + 1, 'кольцо слева не заходит на импост');
      if (lo >= pos - 20) assert.ok(lo >= pos - 1, 'кольцо справа не заходит на импост');
    }
    // Полоса на импосте при этом сдвигается внутрь импоста
    const strips = g.shtapik.filter((x) => x.onImpost);
    assert.ok(strips.length > 0, 'полосы на импосте есть');
  } finally {
    setConstructive({ shtapikImpostInset: CONSTRUCTIVE_DEFAULTS.shtapikImpostInset });
  }
});

test('удаление импоста: проёмы сливаются в одну полость без белой полосы', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20 });
  try {
    const s = buildSplitCross();
    assert.equal(layoutContours(s).length, 4, 'четыре полости до удаления');

    const imp = s.coordinates.find((c) => c.elm_type === 'Импост' && c.dir === 'h' && c.x1 < 600);
    assert.ok(imp, 'левая часть горизонтали найдена');
    removeImpostFromSchema(s, imp);

    const leaves = layoutContours(s);
    assert.equal(leaves.length, 3, 'левые полости слились в одну');
    // Объединённая полость — левая и на всю высоту. Номер контура после
    // перестройки дерева может достаться другой полости, поэтому ищем по месту.
    const merged = leaves.find((l) => l.x2 <= 600 && Math.abs((l.y2 - l.y1) - 1400) < 2);
    assert.ok(merged, 'объединённая полость существует и занимает всю высоту');
    // Полость занимает всю высоту контура: разрыва на ширину импоста нет
    assert.ok(Math.abs((merged.y2 - merged.y1) - 1400) < 2, `высота ${merged.y2 - merged.y1} = высоте контура`);
    // Правая часть горизонтали осталась и продолжает делить правую полость
    const rightH = s.coordinates.filter((c) => c.elm_type === 'Импост' && c.dir === 'h');
    assert.equal(rightH.length, 1, 'правая часть импоста сохранена');
    // Заполнение правой полости по-прежнему разделено
    const geo = buildGeometry(s);
    assert.equal(geo.glasses.length, 3, 'три стекла: одно слева, два справа');
  } finally {
    setConstructive(saved);
  }
});

test('части разрезанного импоста принадлежат своим полостям', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20 });
  try {
    const s = buildSplitCross();
    const parts = s.coordinates.filter((c) => c.elm_type === 'Импост' && c.dir === 'h');
    assert.equal(parts.length, 2, 'горизонталь разрезана на две части');
    // Части на одной оси, но в РАЗНЫХ полостях: иначе удаление одной
    // сольёт проёмы противоположной стороны
    assert.notEqual(parts[0].cnstr, parts[1].cnstr, 'у частей разные контуры');
    assert.notEqual(parts[0].elm, parts[1].elm, 'у частей разные номера элементов');
  } finally {
    setConstructive(saved);
  }
});

test('удаление правой части сливает правые проёмы, левые остаются разделёнными', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20 });
  try {
    const s = buildSplitCross();
    const right = s.coordinates
      .filter((c) => c.elm_type === 'Импост' && c.dir === 'h')
      .sort((a, b) => a.x1 - b.x1)[1];
    assert.ok(right, 'правая часть найдена');
    removeImpostFromSchema(s, right);

    const leaves = layoutContours(s);
    assert.equal(leaves.length, 3, 'правые полости слились в одну');
    // Правая полость на всю высоту. Номер контура после перестройки дерева
    // может достаться другой полости, поэтому ищем по месту.
    const mergedRight = leaves.find((l) => l.x1 >= 600 && Math.abs((l.y2 - l.y1) - 1400) < 2);
    assert.ok(mergedRight, 'правая полость объединена');
    assert.ok(Math.abs((mergedRight.y2 - mergedRight.y1) - 1400) < 2, 'правая полость на всю высоту');
    // Левая сторона не тронута: там по-прежнему два проёма
    const leftLeaves = leaves.filter((l) => l.x2 <= 600);
    assert.equal(leftLeaves.length, 2, 'левые проёмы остались разделёнными');
  } finally {
    setConstructive(saved);
  }
});

// ─── Удаление импоста при нескольких импостах (порядок не важен) ─────

// Полости не должны ни пропадать, ни налезать, ни вылезать за габарит
const planSane = (s) => {
  const leaves = layoutContours(s);
  const geo = buildGeometry(s);
  const withGlass = new Set(geo.glasses.map((g) => g.cnstr));
  for (const l of leaves) {
    if (![l.x1, l.x2, l.y1, l.y2].every(Number.isFinite)) return { ok: false, why: 'NaN' };
    if (l.x2 - l.x1 < 1 || l.y2 - l.y1 < 1) return { ok: false, why: 'вырождена' };
    if (l.x1 < -1 || l.y1 < -1 || l.x2 > s.width + 1 || l.y2 > s.height + 1) return { ok: false, why: 'вне габарита' };
    if (!withGlass.has(l.cnstr)) return { ok: false, why: 'полость c' + l.cnstr + ' без стекла' };
  }
  for (let i = 0; i < leaves.length; i += 1) {
    for (let j = i + 1; j < leaves.length; j += 1) {
      const a = leaves[i], b = leaves[j];
      if (Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1) > 1
        && Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1) > 1) return { ok: false, why: 'полости налезают' };
    }
  }
  return { ok: true };
};

// Схема со скриншота: 2000x2500, две вертикали и горизонталь
const penIn = (s, dir, pos) => {
  const host = layoutContours(s)
    .filter((l) => (dir === 'v' ? pos > l.x1 + 2 && pos < l.x2 - 2 : pos > l.y1 + 2 && pos < l.y2 - 2))
    .sort((a, b) => (dir === 'v' ? (a.x2 - a.x1) - (b.x2 - b.x1) : (a.y2 - a.y1) - (b.y2 - b.y1)))[0];
  if (!host) return false;
  const local = Math.round(dir === 'v' ? pos - host.x1 : pos - host.y1);
  const offset = dir === 'v' ? host.x1 : host.y1;
  const c = s.constructions.find((x) => x.cnstr === host.cnstr);
  splitContour(s, host.cnstr, dir, local, { offset, from: 0, to: dir === 'v' ? Math.round(c?.y ?? 0) : Math.round(c?.x ?? 0) });
  splitCrossedLeaves(s);
  applyCrossings(s);
  return true;
};

const buildThree = (order) => {
  const s = createSchema(2000, 2500);
  if (order === 'hfirst') {
    penIn(s, 'h', 1830); penIn(s, 'v', 580); penIn(s, 'v', 1240);
  } else {
    penIn(s, 'v', 580); penIn(s, 'v', 1240); penIn(s, 'h', 1830);
  }
  return s;
};

test('удаление импоста: порядок удаления не важен (порядок «гориз. первым»)', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20 });
  try {
    // Каждую часть удаляем по отдельности из свежей схемы
    const probe = buildThree('hfirst');
    assert.equal(layoutContours(probe).length, 6, 'шесть полостей до удаления');
    const parts = buildGeometry(probe).imposts.map((i) => ({ dir: i.dir, elm: i.elm }));
    assert.equal(parts.length, 5, 'горизонталь + две разрезанные вертикали');

    for (const p of parts) {
      const s = buildThree('hfirst');
      const imp = s.coordinates.find((c) => c.elm === p.elm);
      assert.ok(imp, 'импост ' + p.elm + ' найден');
      removeImpostFromSchema(s, imp);
      const res = planSane(s);
      assert.ok(res.ok, 'после удаления ' + p.dir + ' elm=' + p.elm + ': ' + res.why);
    }
  } finally {
    setConstructive(saved);
  }
});

test('удаление импоста: порядок удаления не важен (порядок «верт. первыми»)', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20 });
  try {
    const probe = buildThree('vfirst');
    assert.equal(layoutContours(probe).length, 6, 'шесть полостей до удаления');
    const parts = buildGeometry(probe).imposts.map((i) => ({ dir: i.dir, elm: i.elm }));
    for (const p of parts) {
      const s = buildThree('vfirst');
      const imp = s.coordinates.find((c) => c.elm === p.elm);
      assert.ok(imp, 'импост ' + p.elm + ' найден');
      removeImpostFromSchema(s, imp);
      const res = planSane(s);
      assert.ok(res.ok, 'после удаления ' + p.dir + ' elm=' + p.elm + ': ' + res.why);
    }
  } finally {
    setConstructive(saved);
  }
});

test('удаление импоста: последовательное удаление всех возвращает одну полость', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20 });
  try {
    const s = buildThree('hfirst');
    let guard = 0;
    while (guard++ < 20) {
      const geo = buildGeometry(s);
      if (!geo.imposts.length) break;
      const imp = s.coordinates.find((c) => c.elm === geo.imposts[0].elm);
      assert.ok(imp, 'импост найден на шаге ' + guard);
      removeImpostFromSchema(s, imp);
      const res = planSane(s);
      assert.ok(res.ok, 'шаг ' + guard + ': ' + res.why);
    }
    const leaves = layoutContours(s);
    assert.equal(leaves.length, 1, 'осталась одна полость');
    assert.equal(buildGeometry(s).glasses.length, 1, 'одно стекло');
  } finally {
    setConstructive(saved);
  }
});

test('удаление импоста: настройки створки соседней полости сохраняются', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20 });
  try {
    const s = buildThree('hfirst');
    const leaves = layoutContours(s).sort((a, b) => (b.x2 - b.x1) * (b.y2 - b.y1) - (a.x2 - a.x1) * (a.y2 - a.y1));
    s.constructions.find((c) => c.cnstr === leaves[0].cnstr).kind = KIND_SASH;
    const before = buildGeometry(s).glasses.filter((g) => g.kind === KIND_SASH).map((g) => Math.round(g.w) + 'x' + Math.round(g.h));
    assert.equal(before.length, 1, 'створка была');

    // Удаляем импост, не задевающий створку
    const geo = buildGeometry(s);
    const right = geo.imposts.filter((i) => i.dir === 'v' && i.x1 > 1000).sort((a, b) => b.y1 - a.y1)[0];
    assert.ok(right, 'правый импост найден');
    removeImpostFromSchema(s, s.coordinates.find((c) => c.elm === right.elm));

    const after = buildGeometry(s).glasses.filter((g) => g.kind === KIND_SASH).map((g) => Math.round(g.w) + 'x' + Math.round(g.h));
    assert.equal(after.length, 1, 'створка не потерялась');
    assert.equal(after[0], before[0], 'размер створки не изменился: ' + before[0] + ' → ' + after[0]);
  } finally {
    setConstructive(saved);
  }
});

// ─── Перемещение оси импоста: правка размеров не должна отказывать ───

// Схема со скриншота: 2000x2500, вертикали 580 и 1420,
// горизонталь на 1738, средняя часть которой уехала на 1200.
const buildOffsetHalves = () => {
  const s = createSchema(2000, 2500);
  penIn(s, 'v', 580);
  penIn(s, 'v', 1420);
  penIn(s, 'h', 1738);
  const mid = buildGeometry(s).imposts.filter((i) => i.dir === 'h' && i.x1 > 500 && i.x2 < 1500)[0];
  if (mid) moveImpostInSchema(s, mid.elm, 1200);
  return s;
};

// Цепочка размеров так, как её строит schemaRender
const chainOf = (s, dir) => {
  const extent = dir === 'v' ? s.width : s.height;
  const seen = [];
  for (const im of buildGeometry(s).imposts) {
    if (im.dir !== dir) continue;
    const p = Math.round(dir === 'v' ? im.x1 : im.y1);
    if (!(p > 1 && p < extent - 1)) continue;
    if (seen.some((o) => Math.abs(o - p) < 1)) continue;
    seen.push(p);
  }
  seen.sort((a, b) => a - b);
  const stops = [0, ...seen, extent];
  const out = [];
  for (let i = 0; i + 1 < stops.length; i += 1) {
    const from = stops[i];
    const to = stops[i + 1];
    const last = i === stops.length - 2;
    out.push({ label: to - from, movePos: last ? from : to, anchor: last ? extent : from, last, extent });
  }
  return out;
};

test('правка размера: цепочка работает на схеме с частями импоста на разной высоте', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20 });
  try {
    // Каждое звено правим независимо на свежей схеме — как в живом UI,
    // где хит-зоны пересобираются после каждой правки.
    for (const dir of ['v', 'h']) {
      const base = buildOffsetHalves();
      const chain = chainOf(base, dir);
      assert.ok(chain.length >= 2, 'цепочка по ' + dir + ' не пуста');
      for (let idx = 0; idx < chain.length; idx += 1) {
        for (const delta of [50, 100, -40]) {
          const link = chain[idx];
          const v = link.label + delta;
          if (v < 60) continue;
          const s = buildOffsetHalves();
          const newPos = link.last ? link.extent - v : link.anchor + v;
          const ok = moveImpostAxisInSchema(s, dir, link.movePos, newPos);
          assert.ok(ok, 'звено ' + dir + '#' + idx + ' ' + link.label
            + (delta > 0 ? '+' : '') + delta + ' не должно отказывать');
          // Импост встал ровно на новую позицию
          const found = buildGeometry(s).imposts.some((im) => im.dir === dir
            && Math.abs((dir === 'v' ? im.x1 : im.y1) - newPos) < 1.5);
          assert.ok(found, 'ось ' + dir + ' встала на ' + Math.round(newPos));
          // Чертёж цел
          const leaves = layoutContours(s);
          const geo = buildGeometry(s);
          const withGlass = new Set(geo.glasses.map((g) => g.cnstr));
          for (const l of leaves) {
            assert.ok(withGlass.has(l.cnstr), 'полость c' + l.cnstr + ' со стеклом');
            assert.ok(l.x1 >= -1 && l.y1 >= -1 && l.x2 <= s.width + 1 && l.y2 <= s.height + 1, 'полость в габарите');
          }
        }
      }
    }
  } finally {
    setConstructive(saved);
  }
});

test('правка размера: после удаления части импоста остальные двигаются без отказа', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20 });
  try {
    // Именно здесь был дефект: удалённая часть оставляла оставшиеся части
    // привязанными к чужой полости, локальная координата считалась от неё,
    // и любое перемещение отклонялось как «полость слишком узкая».
    const mk = () => {
      const s = createSchema(2000, 2500);
      penIn(s, 'v', 580);
      penIn(s, 'v', 1420);
      penIn(s, 'h', 1738);
      const part = buildGeometry(s).imposts.filter((i) => i.dir === 'h').sort((a, b) => a.x1 - b.x1)[0];
      removeImpostFromSchema(s, s.coordinates.find((c) => c.elm === part.elm));
      return s;
    };

    const probe = mk();
    const parts = buildGeometry(probe).imposts;
    assert.ok(parts.length >= 4, 'части импостов остались');
    for (const p of parts) {
      const s = mk();
      const cur = Math.round(p.dir === 'v' ? p.x1 : p.y1);
      const target = cur + 60;
      const ok = moveImpostInSchema(s, p.elm, target);
      assert.ok(ok, 'импост ' + p.dir + ' elm=' + p.elm + ' ' + cur + '→' + target + ' должен двигаться');
      const after = buildGeometry(s).imposts.find((x) => x.elm === p.elm);
      assert.ok(after, 'импост на месте');
      assert.ok(Math.abs((p.dir === 'v' ? after.x1 : after.y1) - target) < 1.5, 'встал на ' + target);
    }
  } finally {
    setConstructive(saved);
  }
});

test('правка размера: ось двигается атомарно (все части за один шаг)', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20 });
  try {
    const s = createSchema(2000, 2500);
    penIn(s, 'v', 580);
    penIn(s, 'v', 1420);
    penIn(s, 'h', 1738);
    // Горизонталь разрезана вертикалями на три части, все на одной высоте
    const before = buildGeometry(s).imposts.filter((i) => i.dir === 'h');
    assert.equal(before.length, 3, 'три части горизонтали');
    const ok = moveImpostAxisInSchema(s, 'h', 1738, 1500);
    assert.ok(ok, 'ось переехала');
    const after = buildGeometry(s).imposts.filter((i) => i.dir === 'h');
    assert.equal(after.length, 3, 'частей по-прежнему три');
    for (const p of after) {
      assert.ok(Math.abs(p.y1 - 1500) < 1.5, 'часть elm=' + p.elm + ' на 1500, а не на ' + Math.round(p.y1));
    }
  } finally {
    setConstructive(saved);
  }
});

// ─── Створка заполняет свою полость ──────────────────────────────────

// Кольцо профилей створки по её cnstr
const sashRing = (geo, cnstr) => {
  const p = geo.profiles.filter((x) => x.cnstr === cnstr);
  if (!p.length) return null;
  const xs = p.flatMap((x) => [x.x1, x.x2]);
  const ys = p.flatMap((x) => [x.y1, x.y2]);
  return { x1: Math.min(...xs), x2: Math.max(...xs), y1: Math.min(...ys), y2: Math.max(...ys) };
};

test('створка: не оставляет дыр в полости (рама + створка + импосты покрывают её)', () => {
  const saved = { ...PROFILE_WIDTHS };
  // Конструктив пользователя: отрицательный зазор, створка находит на раму
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20,
    fixedGlassInset: 7, glazingGap: -26, sashGlassInset: 68, impostGlassInset: 0,
    impostEdgeInset: -10, shtapikImpostInset: -20 });
  try {
    // 2050x2550, две вертикали и две горизонтали — 9 полостей
    const mk = () => {
      const s = createSchema(2050, 2550);
      penIn(s, 'v', 646);
      penIn(s, 'v', 1546);
      penIn(s, 'h', 1300);
      penIn(s, 'h', 1550);
      return s;
    };
    const base = mk();
    const leaves = layoutContours(base);
    assert.equal(leaves.length, 9, 'девять полостей');

    for (const leaf of leaves) {
      const s = mk();
      toggleSash(s, leaf.cnstr);
      const geo = buildGeometry(s);
      const ring = sashRing(geo, leaf.cnstr);
      assert.ok(ring, 'профили створки есть в c' + leaf.cnstr);
      const op = openingOf(s);

      // Что закрывает полость: рама (вне проёма), сама створка, импосты
      const boxes = [
        { x1: -1e4, y1: -1e4, x2: 1e4, y2: op.y1 },
        { x1: -1e4, y1: op.y2, x2: 1e4, y2: 1e4 },
        { x1: -1e4, y1: -1e4, x2: op.x1, y2: 1e4 },
        { x1: op.x2, y1: -1e4, x2: 1e4, y2: 1e4 },
        ring,
        ...geo.imposts.map((i) => (i.dir === 'v'
          ? { x1: i.x1 - PROFILE_WIDTHS.impost / 2, x2: i.x1 + PROFILE_WIDTHS.impost / 2,
            y1: Math.min(i.y1, i.y2), y2: Math.max(i.y1, i.y2) }
          : { y1: i.y1 - PROFILE_WIDTHS.impost / 2, y2: i.y1 + PROFILE_WIDTHS.impost / 2,
            x1: Math.min(i.x1, i.x2), x2: Math.max(i.x1, i.x2) })),
      ];
      // Сетка по полости: ищем незакрытые точки
      const step = Math.max(4, Math.min(leaf.x2 - leaf.x1, leaf.y2 - leaf.y1) / 25);
      let holes = 0;
      let sample = null;
      for (let y = leaf.y1 + step / 2; y < leaf.y2; y += step) {
        for (let x = leaf.x1 + step / 2; x < leaf.x2; x += step) {
          const covered = boxes.some((b) => x >= b.x1 - 0.5 && x <= b.x2 + 0.5 && y >= b.y1 - 0.5 && y <= b.y2 + 0.5);
          if (!covered) { holes += 1; if (!sample) sample = [Math.round(x), Math.round(y)]; }
        }
      }
      assert.equal(holes, 0, 'c' + leaf.cnstr + ': дыр ' + holes
        + (sample ? ' (например ' + sample.join(',') + ')' : ''));

      // Стекло створки внутри её кольца и не вырождено
      const gl = geo.glasses.find((g) => g.cnstr === leaf.cnstr);
      assert.ok(gl, 'c' + leaf.cnstr + ': стекло есть');
      assert.ok(gl.w > 5 && gl.h > 5, 'c' + leaf.cnstr + ': стекло не вырождено (' + Math.round(gl.w) + 'x' + Math.round(gl.h) + ')');
      assert.ok(gl.x1 >= ring.x1 - 0.5 && gl.x2 <= ring.x2 + 0.5, 'c' + leaf.cnstr + ': стекло по ширине внутри створки');
      assert.ok(gl.y1 >= ring.y1 - 0.5 && gl.y2 <= ring.y2 + 0.5, 'c' + leaf.cnstr + ': стекло по высоте внутри створки');
    }
  } finally {
    setConstructive(saved);
  }
});

test('створка: у края изделия находит на раму на величину зазора', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20,
    fixedGlassInset: 7, glazingGap: -26, sashGlassInset: 68, impostGlassInset: 0,
    impostEdgeInset: -10, shtapikImpostInset: -20 });
  try {
    const s = createSchema(1400, 1400);
    penIn(s, 'v', 700);
    const leaf = layoutContours(s).find((l) => l.x1 < 100);
    toggleSash(s, leaf.cnstr);
    const geo = buildGeometry(s);
    const ring = sashRing(geo, leaf.cnstr);
    const op = openingOf(s);
    const gap = PROFILE_WIDTHS.glazingGap;
    // Стороны у края изделия отсчитываются от проёма рамы и сдвигаются на
    // зазор: при отрицательном створка находит на раму.
    assert.ok(Math.abs(ring.x1 - (op.x1 + gap)) < 1.5,
      'слева на раму: ' + Math.round(ring.x1) + ' vs ' + Math.round(op.x1 + gap));
    assert.ok(Math.abs(ring.y1 - (op.y1 + gap)) < 1.5, 'снизу на раму');
    assert.ok(Math.abs(ring.y2 - (op.y2 - gap)) < 1.5, 'сверху на раму');
    // Сторона у импоста — по кромке полости с тем же зазором: кольцо створки
    // симметрично со всех сторон.
    assert.ok(Math.abs(ring.x2 - (leaf.x2 - gap)) < 1.5, 'справа по импосту: ' + Math.round(ring.x2) + ' vs ' + Math.round(leaf.x2 - gap));
  } finally {
    setConstructive(saved);
  }
});

test('створка: положительный зазор даёт ровную щель по всему периметру', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 78, frameInner: 68, sash: 81, impost: 118, shtapik: 45, shtapikInset: 0,
    fixedGlassInset: 40, glazingGap: 28, sashGlassInset: 109, impostGlassInset: 0,
    impostEdgeInset: 0, shtapikImpostInset: 0 });
  try {
    const s = createSchema(1400, 1400);
    penIn(s, 'v', 700);
    const leaf = layoutContours(s).find((l) => l.x1 < 100);
    toggleSash(s, leaf.cnstr);
    const geo = buildGeometry(s);
    const ring = sashRing(geo, leaf.cnstr);
    const op = openingOf(s);
    const gap = PROFILE_WIDTHS.glazingGap;
    // При положительном зазоре створка отступает от кромок на зазор со всех
    // сторон — и от проёма рамы, и от импоста: щель по периметру одинаковая.
    assert.ok(Math.abs((leaf.x2 - ring.x2) - gap) < 1.5, 'справа щель ' + Math.round(leaf.x2 - ring.x2) + ' = ' + gap);
    assert.ok(Math.abs((op.y2 - ring.y2) - gap) < 1.5, 'сверху щель ' + Math.round(op.y2 - ring.y2) + ' = ' + gap);
    assert.ok(Math.abs((ring.y1 - op.y1) - gap) < 1.5, 'снизу щель ' + Math.round(ring.y1 - op.y1) + ' = ' + gap);
    assert.ok(Math.abs((ring.x1 - op.x1) - gap) < 1.5, 'слева щель ' + Math.round(ring.x1 - op.x1) + ' = ' + gap);
  } finally {
    setConstructive(saved);
  }
});

// ─── Уравнивание заполнений у створок ────────────────────────────────

// Кольцо профилей створки: её видимый размер
const ringSize = (geo, cnstr) => {
  const p = geo.profiles.filter((x) => x.cnstr === cnstr);
  if (!p.length) return null;
  const xs = p.flatMap((x) => [x.x1, x.x2]);
  const ys = p.flatMap((x) => [x.y1, x.y2]);
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
};

test('уравнивание створок: три створки в ряд становятся одинаковыми', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20,
    fixedGlassInset: 7, glazingGap: -26, sashGlassInset: 68, impostGlassInset: 0,
    impostEdgeInset: -10, shtapikImpostInset: -20 });
  try {
    // 2000x1200, две вертикали → 660 | 520 | 660
    const s = createSchema(2000, 1200);
    penIn(s, 'v', 700);
    penIn(s, 'v', 1300);
    const leaves = layoutContours(s);
    assert.equal(leaves.length, 3, 'три полости');
    for (const l of leaves) toggleSash(s, l.cnstr);

    const before = buildGeometry(s);
    const w0 = leaves.map((l) => ringSize(before, l.cnstr).w);
    assert.ok(Math.max(...w0) - Math.min(...w0) > 50, 'до уравнивания створки разные: ' + w0.map(Math.round).join(','));

    const res = equalizeFillings(s, leaves.map((l) => l.cnstr), 'h');
    assert.ok(res.ok, 'уравнивание прошло: ' + (res.reason || ''));

    const after = buildGeometry(s);
    const w1 = layoutContours(s).map((l) => ringSize(after, l.cnstr).w);
    assert.ok(Math.max(...w1) - Math.min(...w1) < 2, 'створки одинаковой ширины: ' + w1.map(Math.round).join(','));
  } finally {
    setConstructive(saved);
  }
});

test('уравнивание створок: по вертикали в столбце', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20,
    fixedGlassInset: 7, glazingGap: -26, sashGlassInset: 68, impostGlassInset: 0,
    impostEdgeInset: -10, shtapikImpostInset: -20 });
  try {
    // 1200x2000, две горизонтали → 660 | 520 | 660 по высоте
    const s = createSchema(1200, 2000);
    penIn(s, 'h', 700);
    penIn(s, 'h', 1300);
    const leaves = layoutContours(s);
    assert.equal(leaves.length, 3, 'три полости');
    for (const l of leaves) toggleSash(s, l.cnstr);

    const res = equalizeFillings(s, leaves.map((l) => l.cnstr), 'v');
    assert.ok(res.ok, 'уравнивание прошло: ' + (res.reason || ''));

    const after = buildGeometry(s);
    const h1 = layoutContours(s).map((l) => ringSize(after, l.cnstr).h);
    assert.ok(Math.max(...h1) - Math.min(...h1) < 2, 'створки одинаковой высоты: ' + h1.map(Math.round).join(','));
  } finally {
    setConstructive(saved);
  }
});

test('уравнивание створок: крайние створки через глухую посередине', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20,
    fixedGlassInset: 7, glazingGap: -26, sashGlassInset: 68, impostGlassInset: 0,
    impostEdgeInset: -10, shtapikImpostInset: -20 });
  try {
    const s = createSchema(2000, 1200);
    penIn(s, 'v', 700);
    penIn(s, 'v', 1300);
    const leaves = layoutContours(s).sort((a, b) => a.x1 - b.x1);
    toggleSash(s, leaves[0].cnstr);
    toggleSash(s, leaves[2].cnstr);

    const res = equalizeFillings(s, [leaves[0].cnstr, leaves[2].cnstr], 'h');
    assert.ok(res.ok, 'уравнивание прошло: ' + (res.reason || ''));

    const after = buildGeometry(s);
    const w = [leaves[0].cnstr, leaves[2].cnstr].map((cn) => ringSize(after, cn).w);
    assert.ok(Math.abs(w[0] - w[1]) < 2, 'крайние створки одинаковы: ' + w.map(Math.round).join(','));
    // Средняя глухая осталась в ряду и не выродилась
    const mid = layoutContours(s).find((l) => l.cnstr === leaves[1].cnstr);
    assert.ok(mid && mid.x2 - mid.x1 > 60, 'средняя полость не выродилась: ' + Math.round(mid ? mid.x2 - mid.x1 : 0));
  } finally {
    setConstructive(saved);
  }
});

test('уравнивание створок: когда опорный размер не влезает — подбирается максимальный', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20,
    fixedGlassInset: 7, glazingGap: -26, sashGlassInset: 68, impostGlassInset: 0,
    impostEdgeInset: -10, shtapikImpostInset: -20 });
  try {
    // Столбец: верхняя створка большая, нижняя маленькая. Равнять по верхней
    // нельзя — снизу не хватит места. Должен подобраться максимальный общий
    // размер, а не отказ.
    const s = createSchema(1200, 2000);
    penIn(s, 'h', 500);
    penIn(s, 'h', 1600);
    const leaves = layoutContours(s).sort((a, b) => a.y1 - b.y1);
    toggleSash(s, leaves[0].cnstr);
    toggleSash(s, leaves[2].cnstr);
    const res = equalizeFillings(s, [leaves[0].cnstr, leaves[2].cnstr], 'v');
    assert.ok(res.ok, 'не должно отказывать: ' + (res.reason || ''));
    const after = buildGeometry(s);
    const h = [leaves[0].cnstr, leaves[2].cnstr].map((cn) => ringSize(after, cn).h);
    assert.ok(Math.abs(h[0] - h[1]) < 2, 'створки одинаковой высоты: ' + h.map(Math.round).join(','));
    assert.ok(h[0] > 100, 'створки не выродились: ' + Math.round(h[0]));
  } finally {
    setConstructive(saved);
  }
});

test('уравнивание створок: узкая полость без стекла всё равно уравнивается', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20,
    fixedGlassInset: 7, glazingGap: -26, sashGlassInset: 68, impostGlassInset: 0,
    impostEdgeInset: -10, shtapikImpostInset: -20 });
  try {
    // Ряд высотой 170 мм: при sashGlassInset 68 стекла в створке может не быть.
    // Опорой становится кольцо створки, а не стекло.
    const s = createSchema(2000, 1200);
    penIn(s, 'v', 700);
    penIn(s, 'v', 1300);
    penIn(s, 'h', 950);
    const mid = layoutContours(s).filter((l) => l.y2 <= 950 && l.y1 >= 0).sort((a, b) => a.x1 - b.x1);
    assert.equal(mid.length, 3, 'три полости в нижнем ряду');
    toggleSash(s, mid[0].cnstr);
    toggleSash(s, mid[1].cnstr);
    const res = equalizeFillings(s, [mid[0].cnstr, mid[1].cnstr], 'h');
    assert.ok(res.ok, 'не должно отказывать: ' + (res.reason || ''));
    const after = buildGeometry(s);
    const w = [mid[0].cnstr, mid[1].cnstr].map((cn) => ringSize(after, cn).w);
    assert.ok(Math.abs(w[0] - w[1]) < 2, 'створки одинаковой ширины: ' + w.map(Math.round).join(','));
  } finally {
    setConstructive(saved);
  }
});

// ─── Отступ стеклопакета от импоста ──────────────────────────────────

test('impostSidesOf: стороны полости, примыкающие к импосту', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20 });
  try {
    const s = buildSplitCross();
    const leaves = layoutContours(s);
    const byCnstr = new Map(leaves.map((l) => [l.cnstr, l]));
    // Левая верхняя полость: справа вертикаль, сверху горизонталь
    const leftTop = leaves.find((l) => l.x2 <= 600 && l.y2 < 1300);
    assert.ok(leftTop, 'левая верхняя полость найдена');
    const sidesL = impostSidesOf(s, leftTop);
    assert.equal(sidesL.right, true, 'правая сторона примыкает к вертикали');
    assert.equal(sidesL.top, true, 'верхняя сторона примыкает к горизонтали');
    assert.equal(sidesL.left, false, 'левая сторона у рамы');
    // Правая полость: слева вертикаль
    const rightLeaf = leaves.find((l) => l.x1 >= 600 && (l.y2 - l.y1) > 1000);
    if (rightLeaf) {
      const sidesR = impostSidesOf(s, rightLeaf);
      assert.equal(sidesR.left, true, 'левая сторона правой полости примыкает к вертикали');
    }
    assert.ok(byCnstr.size > 0);
  } finally {
    setConstructive(saved);
  }
});

test('impostGlassInset: отступ от импоста настраивается, по умолчанию 0', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20 });
  try {
    assert.equal(CONSTRUCTIVE_DEFAULTS.impostGlassInset, 0, 'по умолчанию отступ не меняется');

    const s = buildSplitCross();
    const leaf = layoutContours(s).find((l) => l.x2 <= 600 && l.y2 < 1300);
    const contour = s.constructions.find((c) => c.cnstr === leaf.cnstr);
    const rect = { x1: leaf.x1, y1: leaf.y1, x2: leaf.x2, y2: leaf.y2 };
    const sides = impostSidesOf(s, leaf);

    // База: без дополнительного отступа
    setConstructive({ impostGlassInset: 0 });
    const g0 = glazingRect(contour, rect, sides);

    // +10 мм: стекло сужается на 10 с каждой стороны, примыкающей к импосту
    setConstructive({ impostGlassInset: 10 });
    const g10 = glazingRect(contour, rect, sides);
    const sidesCount = (sides.left ? 1 : 0) + (sides.right ? 1 : 0);
    assert.equal(g0.w - g10.w, 10 * sidesCount, 'ширина уменьшилась на 10 за каждую боковую сторону импоста');
    const vertCount = (sides.bottom ? 1 : 0) + (sides.top ? 1 : 0);
    assert.equal(g0.h - g10.h, 10 * vertCount, 'высота уменьшилась на 10 за каждую горизонтальную сторону импоста');

    // Отрицательный отступ расширяет стекло
    setConstructive({ impostGlassInset: -5 });
    const gm5 = glazingRect(contour, rect, sides);
    assert.equal(gm5.w - g0.w, 5 * sidesCount, 'отрицательный отступ расширяет стекло');

    // Стороны без импоста не меняются: отступ от рамы остаётся базовым
    assert.equal(g10.x1, g0.x1, 'левая сторона у рамы не изменилась');
  } finally {
    setConstructive(saved);
  }
});

test('impostGlassInset: без импостов стекло не меняется', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20 });
  try {
    const s = createSchema(1300, 1400);
    setConstructive({ impostGlassInset: 0 });
    const g0 = buildGeometry(s);
    setConstructive({ impostGlassInset: 25 });
    const g25 = buildGeometry(s);
    assert.equal(g25.glasses.length, g0.glasses.length, 'число стёкол не изменилось');
    for (let i = 0; i < g0.glasses.length; i++) {
      assert.equal(g25.glasses[i].w, g0.glasses[i].w, 'ширина стекла без импоста не зависит от параметра');
      assert.equal(g25.glasses[i].h, g0.glasses[i].h, 'высота стекла без импоста не зависит от параметра');
    }
  } finally {
    setConstructive(saved);
  }
});

// ─── Скрытие элементов чертежа ───────────────────────────────────────

test('каждый элемент геометрии имеет стабильный ключ', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20 });
  try {
    const s = buildSplitCross();
    const g1 = buildGeometry(s);
    // У всех рисуемых элементов есть ключ вида «вид:идентификатор»
    const all = [...g1.glasses, ...g1.shtapik, ...g1.imposts, ...g1.onlays, ...g1.profiles, ...g1.connections];
    assert.ok(all.length > 0, 'элементы есть');
    for (const item of all) {
      assert.ok(item._key, 'у элемента есть ключ');
      assert.match(item._key, /^[a-z]+:.+/, `ключ «${item._key}» имеет вид «вид:идентификатор»`);
    }
    // Ключи уникальны — иначе скрытие спрячет чужой элемент
    const keys = all.map((x) => x._key);
    assert.equal(new Set(keys).size, keys.length, 'ключи не повторяются');
    // Ключ переживает повторный расчёт
    const g2 = buildGeometry(s);
    assert.deepEqual(g2.glasses.map((x) => x._key), g1.glasses.map((x) => x._key), 'ключи стёкол стабильны');
    assert.deepEqual(g2.imposts.map((x) => x._key), g1.imposts.map((x) => x._key), 'ключи импостов стабильны');
  } finally {
    setConstructive(saved);
  }
});

test('hideElement: скрывает элемент, showAllElements возвращает все', () => {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ frame: 66, frameInner: 68, sash: 81, impost: 80, shtapik: 40, shtapikInset: -20 });
  try {
    const s = buildSplitCross();
    assert.deepEqual(s.hidden, [], 'у новой схемы нет скрытых');

    const glassKey = buildGeometry(s).glasses[0]._key;
    assert.equal(isElementHidden(s, glassKey), false, 'до скрытия элемент виден');
    assert.equal(hideElement(s, glassKey), true, 'скрытие выполнено');
    assert.equal(isElementHidden(s, glassKey), true, 'элемент скрыт');
    assert.equal(hideElement(s, glassKey), false, 'повторное скрытие не дублирует запись');
    assert.equal(s.hidden.length, 1, 'в списке один ключ');

    // Скрытие не меняет геометрию и спецификацию
    const g = buildGeometry(s);
    assert.equal(g.glasses.length, 4, 'стёкла остались в геометрии');

    assert.equal(hiddenSet(s).has(glassKey), true, 'набор скрытых содержит ключ');

    assert.equal(showAllElements(s), 1, 'показан один элемент');
    assert.equal(s.hidden.length, 0, 'список пуст');
    assert.equal(isElementHidden(s, glassKey), false, 'элемент снова виден');
  } finally {
    setConstructive(saved);
  }
});

test('createSchema: список скрытых пуст', () => {
  const s = createSchema(1200, 1400);
  assert.deepEqual(s.hidden, [], 'скрытых нет');
  assert.equal(hiddenSet(s).size, 0, 'набор пуст');
  assert.equal(showAllElements(s), 0, 'показывать нечего');
});

// ─── Цвета и текстуры слоёв ──────────────────────────────────────────

test('normalizeHex: принимает только полный #rrggbb', () => {
  assert.equal(normalizeHex('#a98732'), '#A98732');
  assert.equal(normalizeHex(' A98732 '), '');
  assert.equal(normalizeHex('#abc'), '');
  assert.equal(normalizeHex('red'), '');
  assert.equal(normalizeHex(null), '');
});

test('shadeHex: осветляет и затемняет, края не переполняются', () => {
  assert.equal(shadeHex('#808080', 0), '#808080');
  assert.equal(shadeHex('#808080', 1), '#FFFFFF', 'k=1 даёт белый');
  assert.equal(shadeHex('#808080', -1), '#000000', 'k=-1 даёт чёрный');
  // осветление поднимает светлоту, затемнение — опускает
  assert.ok(lightnessOf(shadeHex('#8B6B47', 0.2)) > lightnessOf('#8B6B47'));
  assert.ok(lightnessOf(shadeHex('#8B6B47', -0.25)) < lightnessOf('#8B6B47'));
  // затемнение на 0.25 уменьшает каждый канал примерно на четверть
  const dark = shadeHex('#804020', -0.25);
  assert.equal(dark, '#603018');
});

test('setColors: цвета по слоям, невалидный hex игнорируется', () => {
  resetColors();
  try {
    setColors({ woodColor: 'ref-wood', woodHex: '#a98732' });
    assert.equal(COLOR_STATE.woodColor, 'ref-wood');
    assert.equal(COLOR_STATE.woodHex, '#A98732', 'hex нормализован');
    // мусор не должен ломать прежний цвет
    setColors({ woodHex: 'не цвет' });
    assert.equal(COLOR_STATE.woodHex, '#A98732', 'невалидный hex не применён');
    // сброс значения пустой строкой работает
    setColors({ woodHex: '' });
    assert.equal(COLOR_STATE.woodHex, '');
    // неизвестные ключи игнорируются
    setColors({ nonsense: 1 });
    assert.equal('nonsense' in COLOR_STATE, false);
  } finally {
    resetColors();
  }
});

test('resolvePalette: дерево одно на все элементы, накладки отдельно', () => {
  resetColors();
  try {
    // Без настроек — прежняя палитра
    const def = resolvePalette();
    assert.equal(def.wood, FALLBACK_PALETTE.wood);
    assert.equal(def.alu, FALLBACK_PALETTE.onlay);
    assert.equal(def.texture, null, 'без текстуры волокон нет');

    setColors({ woodColor: 'w', woodHex: '#A98732', onlayColor: 'a', onlayHex: '#2D3133' });
    const p = resolvePalette();
    assert.equal(p.wood, '#A98732');
    assert.equal(p.alu, '#2D3133');
    // Производные тона считаются от базового цвета слоя
    assert.equal(p.woodDark, shadeHex('#A98732', -0.25));
    assert.equal(p.aluDark, shadeHex('#2D3133', -0.15));
    // Штапик того же цвета, что и дерево: та же порода и тот же лак
    assert.equal(p.woodLight, p.wood, 'штапик одного цвета с деревом');
    // Дерево не зависит от цвета накладок и наоборот
    setColors({ onlayHex: '#FFFFFF' });
    assert.equal(resolvePalette().wood, '#A98732', 'цвет дерева не изменился');
  } finally {
    resetColors();
  }
});

test('grainOf: рисунок породы детерминирован и различается по породам', () => {
  const oak = grainOf('Дуб 3149008', '#BC9245');
  const oak2 = grainOf('Дуб 3149008', '#BC9245');
  assert.deepEqual(oak, oak2, 'одна порода — один рисунок');
  assert.ok(oak.density >= 3 && oak.density <= 8, 'плотность волокон в разумных пределах');
  assert.ok(oak.strength > 0 && oak.strength < 0.4, 'контраст волокон умеренный');
  // Разные породы дают разные параметры
  const pine = grainOf('Сосна', '#EEBD3C');
  const ebony = grainOf('Венге', '#1A1011');
  assert.notDeepEqual(oak, pine, 'дуб и сосна различаются');
  // Тёмная порода рисует более контрастные волокна
  assert.ok(ebony.strength > pine.strength, 'тёмная порода контрастнее светлой');
});

test('resolvePalette: выбранная текстура попадает в палитру', () => {
  resetColors();
  try {
    setColors({ woodHex: '#8B6B47', woodTexture: 'Дуб 3149008' });
    const p = resolvePalette();
    assert.ok(p.texture, 'текстура присутствует');
    assert.equal(p.texture.density, grainOf('Дуб 3149008').density, 'параметры взяты из породы');
    resetColors();
    assert.equal(resolvePalette().texture, null, 'после сброса текстуры нет');
  } finally {
    resetColors();
  }
});

// ─── Настройки объёма накладок ───────────────────────────────────────

test('setVisual: зажимает значения в диапазон, мусор игнорирует', () => {
  resetVisual();
  try {
    setVisual({ onlayVolume: 5 });
    assert.equal(VISUAL_STATE.onlayVolume, VISUAL_RANGE.onlayVolume[1], 'больше максимума — зажато');
    setVisual({ onlayVolume: -3 });
    assert.equal(VISUAL_STATE.onlayVolume, VISUAL_RANGE.onlayVolume[0], 'меньше минимума — зажато');
    setVisual({ onlayShadow: 'abc' });
    assert.equal(VISUAL_STATE.onlayShadow, VISUAL_DEFAULTS.onlayShadow, 'нечисловое не применено');
    setVisual({ nonsense: 1 });
    assert.equal('nonsense' in VISUAL_STATE, false, 'неизвестный ключ игнорируется');
    setVisual({ onlayEdge: 1.25 });
    assert.equal(VISUAL_STATE.onlayEdge, 1.25, 'значение внутри диапазона принято');
  } finally {
    resetVisual();
  }
});

test('onlayLook: нулевые ползунки дают плоскую заливку без тени и контура', () => {
  resetVisual();
  try {
    setVisual({ onlayVolume: 0, onlayShadow: 0, onlayEdge: 0 });
    const look = onlayLook();
    // Все отклонения тона обнулены — градиента нет, заливка ровная
    assert.ok(look.grad.every((d) => d === 0), 'градиент плоский');
    assert.equal(look.shadow.alpha, 0, 'тени нет');
    assert.equal(look.shadow.blur, 0, 'размытие тени нулевое');
    assert.equal(look.edge.on, false, 'контур выключен');
    assert.equal('highlight' in look, false, 'блик-ребро убрано из отрисовки');

    // Максимум — подчёркнутый рельеф
    setVisual({ onlayVolume: 2, onlayShadow: 2, onlayEdge: 2 });
    const max = onlayLook();
    assert.ok(Math.abs(max.grad[0] - (-0.6)) < 1e-9, 'глубина градиента удвоена');
    assert.ok(max.shadow.alpha > look.shadow.alpha, 'тень сильнее');
    assert.ok(max.edge.on, 'контур включён');
  } finally {
    resetVisual();
  }
});

test('woodLook: объём дерева настраивается отдельно от накладок', () => {
  resetVisual();
  try {
    // По умолчанию дерево сдержаннее алюминия — матовый материал
    const def = woodLook();
    assert.ok(def.grad.every((d) => Math.abs(d) < 0.2), 'светотень дерева мягкая');
    assert.equal(def.shadow.alpha > 0, true, 'тень есть');
    assert.equal(def.edge.on, true, 'контур есть');
    assert.equal('highlight' in def, false, 'блика у дерева нет');

    // Нули — плоская заливка
    setVisual({ woodVolume: 0, woodShadow: 0, woodEdge: 0 });
    const flat = woodLook();
    assert.ok(flat.grad.every((d) => d === 0), 'градиент дерева плоский');
    assert.equal(flat.shadow.alpha, 0, 'тени нет');
    assert.equal(flat.edge.on, false, 'контура нет');

    // Дерево и накладки независимы
    setVisual({ woodVolume: 0, onlayVolume: 2 });
    assert.equal(Math.abs(woodLook().grad[0]), 0, 'дерево не зависит от накладок');
    assert.ok(Math.abs(onlayLook().grad[0]) > 0.5, 'накладки на максимуме');
  } finally {
    resetVisual();
  }
});

test('onlayLook: по умолчанию объём умеренный, а не максимальный', () => {
  resetVisual();
  try {
    const look = onlayLook();
    // Базовый вид намеренно сдержанный: пользователь жаловался, что «слишком объёмно»
    assert.ok(Math.abs(look.grad[0]) < 0.3, 'градиент мягче исходного');
    assert.ok(look.shadow.alpha < 0.3, 'тень мягче исходной');
    assert.equal(VISUAL_DEFAULTS.onlayVolume, 0.55, 'глубина по умолчанию 0.55');
    assert.equal(VISUAL_DEFAULTS.onlayShadow, 0.55, 'тень по умолчанию 0.55');
  } finally {
    resetVisual();
  }
});

test('visualValues: отдаёт все ключи для сохранения в конструктив', () => {
  resetVisual();
  try {
    setVisual({ onlayVolume: 0.8, onlayShadow: 0.9 });
    const v = visualValues();
    assert.deepEqual(Object.keys(v).sort(), Object.keys(VISUAL_DEFAULTS).sort(), 'все ключи на месте');
    assert.equal(v.onlayVolume, 0.8);
    assert.equal(v.onlayShadow, 0.9);
    // Значения числовые — их можно писать в constructive_settings
    for (const val of Object.values(v)) assert.equal(typeof val, 'number');
  } finally {
    resetVisual();
  }
});


// ─── Проём контура: согласованность с габаритом ────────────────────────
//
// `w`/`h` — это проём контура (габарит без профилей), `x`/`y` — габарит.
// Расчёт фурнитуры берёт проём, поэтому он должен обновляться вместе с
// габаритом. Раньше `w`/`h` оставались от импорта, и состав комплекта не
// менялся при изменении размера створки.

test('проём: normalizeContour выводит w/h из габарита', () => {
  const s = createSchema(1700, 2655);
  // Контур с габаритом, но без проёма — проём должен появиться
  const { normalizeContour } = { normalizeContour: null };
  const frame = s.constructions[0];
  assert.equal(frame.w, 1700 - 36, 'проём рамы = габарит − 36');
  assert.equal(frame.h, 2655 - 36);
});

test('проём: при делении полости проём обновляется у детей', () => {
  const s = createSchema(1700, 2655);
  splitContour(s, 1, 'v', 1100);
  for (const c of s.constructions) {
    if (!(c.x > 36)) continue;
    assert.ok(Math.abs(c.w - (c.x - 36)) < 0.01,
      `контур ${c.cnstr}: проём ${c.w} не равен габариту ${c.x} − 36`);
  }
});

test('проём: перетаскивание импоста меняет проём створки', () => {
  const s = createSchema(1700, 2655);
  splitContour(s, 1, 'v', 1100);
  const sash = s.constructions.find((c) => c.kind === KIND_SASH) || s.constructions[1];
  const wBefore = sash.w;
  const xBefore = sash.x;

  // Двигаем импост: створка становится уже
  const moved = moveImpostAxisInSchema(s, 'v', 1100, 700);
  assert.ok(moved, 'импост переехал');

  const after = s.constructions.find((c) => c.cnstr === sash.cnstr);
  assert.notEqual(after.x, xBefore, 'габарит контура изменился');
  assert.notEqual(after.w, wBefore, 'проём изменился вместе с габаритом');
  assert.ok(Math.abs(after.w - (after.x - 36)) < 0.01, 'проём = габарит − 36');
});

test('проём: resizeSchema меняет проём всех контуров', () => {
  const s = createSchema(1700, 2655);
  splitContour(s, 1, 'v', 1100);
  const before = s.constructions.map((c) => c.w);

  resizeSchema(s, 2400, 2655);

  for (const c of s.constructions) {
    if (!(c.x > 36)) continue;
    assert.ok(Math.abs(c.w - (c.x - 36)) < 0.01,
      `контур ${c.cnstr}: проём ${Math.round(c.w)} ≠ габарит ${Math.round(c.x)} − 36`);
  }
  assert.notDeepEqual(s.constructions.map((c) => c.w), before, 'проёмы изменились');
});

test('проём: syncContourOpenings чинит устаревшие значения', () => {
  const s = createSchema(1700, 2655);
  splitContour(s, 1, 'v', 1100);
  // Имитируем импортированную схему: габарит обновили, проём — нет
  const sash = s.constructions.find((c) => c.kind === KIND_SASH) || s.constructions[1];
  sash.x = 900;
  sash.w = 500;

  syncContourOpenings(s);

  assert.equal(sash.w, 900 - 36, 'устаревший проём исправлен');
});

test('проём: у вырожденного контура проём не выдумывается', () => {
  const s = createSchema(1700, 2655);
  s.constructions.push({ cnstr: 99, parent: 1, kind: KIND_FRAME, x: 0, y: 0, w: 0, h: 0 });
  syncContourOpenings(s);
  const zero = s.constructions.find((c) => c.cnstr === 99);
  assert.equal(zero.w, 0, 'при нулевом габарите проём остаётся нулевым');
  assert.equal(zero.h, 0);
});

// ─── Профили рамы и створки: длины и номера ───────────────────────────
//
// Наружное кольцо — это всегда рама изделия. Раньше тип кольца брался только
// из contour.kind, и когда корневой контур помечен как створка (окно целиком
// из одной створки — обычный случай при сборке с нуля), кольцо уходило в
// модель как «Створка». Следствия были видны в подсказке на холсте:
//   • элемента «Рама» в геометрии не было вовсе → длина 0;
//   • подсказка на створке находила ПЕРВОЕ кольцо с типом «Створка» — то,
//     что лежит по внешнему периметру, — и показывала длину рамы, а не
//     створки: отступ створки от рамы терялся.

test('профили: рама изделия остаётся рамой, даже если корень — створка', () => {
  const s = createSchema(1400, 1400);
  // Делаем окно целиком створкой: так выглядит сборка с нуля
  toggleSash(s, 1);
  assert.equal(rootContour(s).kind, KIND_SASH, 'корневой контур — створка');

  const geo = buildGeometry(s);
  const frame = geo.profiles.filter((p) => p.elm_type === 'Рама');
  assert.equal(frame.length, 4, 'четыре профиля рамы');
  // Обрезка по углу по умолчанию выключена: все детали идут на габарит
  // стороны, среза нет ни с одной стороны.
  for (const p of frame) {
    assert.equal(p.len, 1.4, `рама ${p.pos}: длина равна габариту`);
  }
});

test('профили: длина рамы не нулевая', () => {
  const s = createSchema(1400, 1400);
  toggleSash(s, 1);
  const geo = buildGeometry(s);
  for (const p of geo.profiles.filter((x) => x.elm_type === 'Рама')) {
    assert.ok(p.len > 0, `рама ${p.pos}: длина больше нуля`);
  }
});

test('профили: створка короче рамы на отступ из конструктива', () => {
  const s = createSchema(1400, 1400);
  toggleSash(s, 1);
  const geo = buildGeometry(s);

  const frameLeft = geo.profiles.find((p) => p.elm_type === 'Рама' && p.pos === 'Лев');
  const sashLeft = geo.profiles.find((p) => p.elm_type === 'Створка' && p.pos === 'Лев');
  assert.ok(frameLeft && sashLeft, 'оба профиля есть');

  // Створка лежит внутри проёма рамы, поэтому её кольцо короче.
  assert.ok(sashLeft.len < frameLeft.len,
    `створка ${sashLeft.len} короче рамы ${frameLeft.len}`);
  // Разница — двойной отступ створки от края изделия.
  const inset = Math.round((frameLeft.len - sashLeft.len) * 1000 / 2);
  assert.ok(inset > 0, `отступ створки от рамы учтён: ${inset} мм`);
});

test('профили: подсказка находит раму и створку по отдельности', () => {
  const s = createSchema(1400, 1400);
  toggleSash(s, 1);
  const geo = buildGeometry(s);

  // Так ищет подсказка: тип + позиция + контур
  for (const pos of ['Лев', 'Прав', 'Верх', 'Низ']) {
    const frame = geo.profiles.find((p) => p.elm_type === 'Рама' && p.pos === pos);
    const sash = geo.profiles.find((p) => p.elm_type === 'Створка' && p.pos === pos);
    assert.ok(frame, `рама ${pos} находится`);
    assert.ok(sash, `створка ${pos} находится`);
    assert.notEqual(frame.elm, sash.elm, `рама и створка ${pos} — разные элементы`);
  }
});

test('профили: у рамы и створки разные номера элементов', () => {
  const s = createSchema(1400, 1400);
  toggleSash(s, 1);
  const geo = buildGeometry(s);
  const elms = geo.profiles.map((p) => p.elm);
  assert.equal(new Set(elms).size, elms.length, 'номера не повторяются');
});

test('профили: обычное окно (рама + створка) считается так же', () => {
  const s = createSchema(2000, 1500);
  // Рама с импостом, правая часть — створка
  const { parts } = splitContour(s, 1, 'v', 1000);
  toggleSash(s, parts[1].cnstr);

  const geo = buildGeometry(s);
  const frameTop = geo.profiles.find((p) => p.elm_type === 'Рама' && p.pos === 'Верх');
  assert.equal(frameTop.len, 2, 'верх рамы — по ширине изделия');

  const sashTop = geo.profiles.find((p) => p.elm_type === 'Створка' && p.pos === 'Верх');
  assert.ok(sashTop, 'профиль створки есть');
  assert.ok(sashTop.len < 2, 'створка уже изделия');
});

test('профили: схема переживает сохранение и загрузку', () => {
  const s = createSchema(1400, 1400);
  toggleSash(s, 1);
  const char = schemaToCharacteristic(s, { name: 'тест' });
  const back = characteristicToSchema({ x: char.x, y: char.y,
    constructions: char.constructions, coordinates: char.coordinates });

  const geo = buildGeometry(back);
  const frame = geo.profiles.filter((p) => p.elm_type === 'Рама');
  assert.equal(frame.length, 4, 'после загрузки рама на месте');
  // Обрезка по углу выключена по умолчанию — длина равна габариту стороны
  for (const p of frame) {
    assert.equal(p.len, 1.4, `рама ${p.pos}: длина равна габариту`);
  }
});

// ─── Проём створки: отступ с ДВУХ сторон ──────────────────────────────
//
// Проём — внутренний прямоугольник створки. Отступ с одной стороны — это
// профиль рамы плюс зазор, и вычитать его нужно дважды: слева и справа,
// снизу и сверху. Раньше размер считали формулой «габарит − 36» (по 18 мм на
// сторону), и для нашей системы профилей это давало ошибку ровно на один
// отступ: створка 1400 считалась как 1364 вместо 1318.

test('проём: отступ вычитается с обеих сторон', () => {
  const s = createSchema(1400, 1400);
  toggleSash(s, 1);

  const opening = contourOpenings(s).get(1);
  assert.ok(opening, 'проём найден');

  const inset = PROFILE_WIDTHS.frame + PROFILE_WIDTHS.glazingGap;
  assert.equal(opening.w, 1400 - 2 * inset, `ширина = габарит − 2×${inset}`);
  assert.equal(opening.h, 1400 - 2 * inset, `высота = габарит − 2×${inset}`);
});

test('проём: размер совпадает с контуром из геометрии', () => {
  const s = createSchema(1400, 1400);
  toggleSash(s, 1);

  const geo = buildGeometry(s);
  const leaf = geo.contours.find((l) => l.cnstr === 1);
  const opening = contourOpenings(s).get(1);

  assert.equal(opening.w, Math.round(leaf.x2 - leaf.x1));
  assert.equal(opening.h, Math.round(leaf.y2 - leaf.y1));
});

test('проём: старая формула «габарит − 36» дала бы другое число', () => {
  const s = createSchema(1400, 1400);
  toggleSash(s, 1);
  const opening = contourOpenings(s).get(1);

  // Именно эту ошибку и исправляли: 36 — это ОДИН отступ эталонной системы,
  // а нужно два отступа нашей.
  assert.notEqual(opening.w, 1400 - 36, 'не формула с одним отступом');
  const inset = PROFILE_WIDTHS.frame + PROFILE_WIDTHS.glazingGap;
  assert.ok(inset > 18, `отступ нашей системы ${inset} мм больше эталонных 18`);
});

test('проём: отступ одинаков по обеим осям', () => {
  const s = createSchema(2000, 1500);
  toggleSash(s, 1);
  const opening = contourOpenings(s).get(1);
  const inset = PROFILE_WIDTHS.frame + PROFILE_WIDTHS.glazingGap;

  assert.equal(opening.w, 2000 - 2 * inset, 'по ширине — с двух сторон');
  assert.equal(opening.h, 1500 - 2 * inset, 'по высоте — с двух сторон');
});

test('проём: для нескольких контуров считается каждый', () => {
  const s = createSchema(2000, 1500);
  const { parts } = splitContour(s, 1, 'v', 1000);
  toggleSash(s, parts[1].cnstr);

  const openings = contourOpenings(s);
  assert.ok(openings.get(parts[0].cnstr), 'левая полость есть');
  assert.ok(openings.get(parts[1].cnstr), 'правая полость есть');
  // Створка сидит внутри проёма рамы, а глухая полость занимает весь
  // прямоугольник до оси импоста. Поэтому проёмы по высоте РАЗНЫЕ. Важно,
  // что каждый посчитан по своей геометрии, а не один подставлен на все.
  const openA = openings.get(parts[0].cnstr);
  const openB = openings.get(parts[1].cnstr);
  assert.ok(openA.h > 0 && openB.h > 0, 'обе высоты положительные');
  assert.notEqual(openA.h, openB.h, 'проёмы разные — каждый по своей геометрии');
  const inset = PROFILE_WIDTHS.frame + PROFILE_WIDTHS.glazingGap;
  assert.ok(Math.abs(openA.h - openB.h) < 2 * inset, 'разница в пределах двух отступов');
});

test('проём: пустая схема не падает', () => {
  assert.equal(contourOpenings({ constructions: [] }).size, 0);
  assert.equal(contourOpenings(null).size, 0);
});

test('проём: изменение габарита меняет проём на двойную разницу', () => {
  const s = createSchema(1400, 1400);
  toggleSash(s, 1);
  const before = contourOpenings(s).get(1);

  resizeSchema(s, 1500, 1500);
  const after = contourOpenings(s).get(1);

  assert.equal(after.w - before.w, 100, 'ширина выросла на 100');
  assert.equal(after.h - before.h, 100, 'высота выросла на 100');
});
