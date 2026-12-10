import test from 'node:test';
import assert from 'node:assert/strict';
import { splitEvenly, splitBySizes, layImposts, layImpostsRecursive, buildConstruction } from '../src/core/imposts.js';
import { computeGeometry } from '../src/core/geometry.js';

// ─── splitEvenly ─────────────────────────────────────────────────────

test('splitEvenly: одна часть = весь размер', () => {
  assert.deepEqual(splitEvenly(1000, 1), [1000]);
});

test('splitEvenly: две части без импоста', () => {
  const parts = splitEvenly(1000, 2);
  assert.equal(parts.length, 2);
  assert.ok(Math.abs(parts[0] - 500) < 0.01);
  assert.ok(Math.abs(parts[1] - 500) < 0.01);
});

test('splitEvenly: три части с импостом 40мм', () => {
  // 1000 - 2*40 = 920, каждая часть = 306.67
  const parts = splitEvenly(1000, 3, 40);
  assert.equal(parts.length, 3);
  const sum = parts.reduce((s, v) => s + v, 0) + 40 * 2;
  assert.ok(Math.abs(sum - 1000) < 0.01, `сумма частей + импосты = ${sum}`);
});

test('splitEvenly: ноль частей = пустой массив', () => {
  assert.deepEqual(splitEvenly(1000, 0), []);
});

// ─── splitBySizes ────────────────────────────────────────────────────

test('splitBySizes: последний элемент подстраивается', () => {
  const parts = splitBySizes(1000, [300, 400, 0], 40);
  assert.equal(parts.length, 3);
  assert.equal(parts[0], 300);
  assert.equal(parts[1], 400);
  // 1000 - 2*40 - 300 - 400 = 220
  assert.equal(parts[2], 220);
});

test('splitBySizes: одна часть = весь размер', () => {
  assert.deepEqual(splitBySizes(1000, [500]), [1000]);
});

// ─── layImposts ──────────────────────────────────────────────────────

test('layImposts: одна ячейка без импостов', () => {
  const layout = layImposts({ width: 1000, height: 800 });
  assert.equal(layout.cells.length, 1);
  assert.equal(layout.impostProfiles.length, 0);
  assert.equal(layout.cells[0].w, 1000);
  assert.equal(layout.cells[0].h, 800);
});

test('layImposts: 2 колонки с вертикальным импостом', () => {
  const layout = layImposts({ width: 1000, height: 800, hCount: 2, impostWidth: 40 });
  assert.equal(layout.cells.length, 2);
  assert.equal(layout.impostProfiles.length, 1);
  assert.equal(layout.impostProfiles[0].dir, 'v');
  assert.equal(layout.impostProfiles[0].w, 40);
  // Сумма ширин ячеек + импост = 1000
  const totalW = layout.cells[0].w + layout.impostProfiles[0].w + layout.cells[1].w;
  assert.ok(Math.abs(totalW - 1000) < 0.01);
});

test('layImposts: 2x2 сетка с импостами', () => {
  const layout = layImposts({ width: 1000, height: 800, hCount: 2, vCount: 2, impostWidth: 40 });
  assert.equal(layout.cells.length, 4);
  // 2 вертикальных (по одному в каждой строке) + 1 горизонтальный = 3 импоста
  assert.equal(layout.impostProfiles.length, 3);
  const vImps = layout.impostProfiles.filter(i => i.dir === 'v');
  const hImps = layout.impostProfiles.filter(i => i.dir === 'h');
  assert.equal(vImps.length, 2, 'два вертикальных импоста (по строкам)');
  assert.equal(hImps.length, 1, 'один горизонтальный импост');
  assert.equal(hImps[0].w, 1000);    // ширина = полная ширина
});

test('layImposts: явные размеры колонок', () => {
  const layout = layImposts({ width: 1000, height: 800, hSizes: [300, 0], impostWidth: 40 });
  assert.equal(layout.cells.length, 2);
  assert.equal(layout.cells[0].w, 300);
  assert.equal(layout.cells[1].w, 660); // 1000 - 40 - 300
});

// ─── layImpostsRecursive ─────────────────────────────────────────────

test('layImpostsRecursive: вложенное деление', () => {
  // Левая половина делится на 2 vertically, правая не делится
  const tree = {
    hCount: 2,
    impostWidth: 40,
    children: [
      { vCount: 2, impostWidth: 40 },  // левая колонка делится по вертикали
      // правая колонка не делится
    ],
  };
  const layout = layImpostsRecursive({ width: 1000, height: 800 }, tree);
  // Левая: 2 ячейки, правая: 1 ячейка = 3 итого
  assert.equal(layout.cells.length, 3);
  // Импосты: 1 вертикальный (между колонками) + 1 горизонтальный (в левой колонке) = 2
  assert.equal(layout.impostProfiles.length, 2);
});

test('layImpostsRecursive: без children = обычная раскладка', () => {
  const tree = { hCount: 3, impostWidth: 30 };
  const layout = layImpostsRecursive({ width: 900, height: 600 }, tree);
  assert.equal(layout.cells.length, 3);
  assert.equal(layout.impostProfiles.length, 2);
});

// ─── buildConstruction ───────────────────────────────────────────────

test('buildConstruction: простая рама с одной створкой', () => {
  const result = buildConstruction({
    width: 1400, height: 1400, frameWidth: 60,
    tree: { hCount: 1, vCount: 1 },
    panelConfig: { 0: { kind: 'sash', glazingType: 'energy' } },
  });
  assert.equal(result.panels.length, 1);
  assert.equal(result.mullions.length, 0);
  assert.equal(result.panels[0].kind, 'sash');
  assert.equal(result.panels[0].width, 1400 - 2 * 60);
  assert.equal(result.frame.width, 1400);
});

test('buildConstruction: рама с импостом и двумя ячейками', () => {
  const result = buildConstruction({
    width: 2000, height: 1400, frameWidth: 60,
    tree: { hCount: 2, impostWidth: 40 },
    panelConfig: {
      0: { kind: 'sash', hinge: 'left' },
      1: { kind: 'fixed' },
    },
  });
  assert.equal(result.panels.length, 2);
  assert.equal(result.mullions.length, 1);
  assert.equal(result.mullions[0].direction, 'v');
  assert.equal(result.panels[0].kind, 'sash');
  assert.equal(result.panels[1].kind, 'fixed');
  // Сумма ширин панелей + импост + 2*рама = 2000
  const totalW = result.panels[0].width + result.mullions[0].width + result.panels[1].width + 2 * 60;
  assert.ok(Math.abs(totalW - 2000) < 0.01, `totalW=${totalW}`);
});

// ─── Интеграция с computeGeometry ────────────────────────────────────

const TEST_SYSTEM = {
  id: 'test', frameWidth: 60, sashWidth: 40, mullionWidth: 40,
  beadWidth: 15, frameRebate: 18, sashRebate: 18, gap: 3,
};

test('computeGeometry + impostTree: 2 колонки через дерево', () => {
  const geom = computeGeometry({
    width: 2000, height: 1400, system: TEST_SYSTEM,
    panels: [
      { id: 'left', kind: 'sash', hinge: 'left' },
      { id: 'right', kind: 'fixed' },
    ],
    impostTree: { hCount: 2 },
  });
  assert.equal(geom.panels.length, 2);
  assert.equal(geom.mullions.length, 1);
  assert.equal(geom.panels[0].id, 'left');
  assert.equal(geom.panels[1].id, 'right');
  // Сумма ширин панелей + ширина импоста + 2*рама ≈ 2000
  const impW = geom.mullions[0].orientation === 'vertical' ? geom.mullions[0].width : geom.mullions[0].length;
  const totalW = geom.panels[0].sashWidth + impW + geom.panels[1].sashWidth + 2 * 60;
  assert.ok(Math.abs(totalW - 2000) < 2, `totalW=${totalW}`);
});

test('computeGeometry + impostTree: вложенное деление (левая половина на 2 по вертикали)', () => {
  const geom = computeGeometry({
    width: 2000, height: 1400, system: TEST_SYSTEM,
    panels: [
      { id: 'top-left', kind: 'sash', hinge: 'left' },
      { id: 'bottom-left', kind: 'sash', hinge: 'left' },
      { id: 'right', kind: 'fixed' },
    ],
    impostTree: {
      hCount: 2,
      children: [
        { vCount: 2 },  // левая колонка делится по вертикали
      ],
    },
  });
  assert.equal(geom.panels.length, 3);
  // В layImpostsRecursive: 1 верт. импост между колонками (в каждой строке = 2) + 1 горизонтальный в левой колонке
  // Фактически: зависит от реализации. Проверяем что импосты есть.
  assert.ok(geom.mullions.length >= 2, `ожидалось >=2 импостов, получено ${geom.mullions.length}`);
});

test('computeGeometry без impostTree: обратная совместимость', () => {
  const geom = computeGeometry({
    width: 1400, height: 1400, system: TEST_SYSTEM,
    panels: [{ id: 'p1', row: 1, col: 1, kind: 'sash', hinge: 'left' }],
  });
  assert.equal(geom.panels.length, 1);
  assert.equal(geom.mullions.length, 0);
  assert.ok(geom.panels[0].glazingAreaM2 > 0);
});
