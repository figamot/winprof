import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createModel, panels, clearanceOf, sashOffsets, sashRect,
  computeSketch, hitTest, DEFAULT_WIDTHS,
} from '../src/core/sketchEngine.js';

// Ширины из документа «Архитектура-эскиза.md» §8
const W = {
  bottom: 39, top: 110, side: 40, sash: 38, sash_v: 10,
  gap: 1, bottom_h: 39, gap_sash: 4, edge: 10,
  gap_top: 3, gap_bottom: 6, trim: 9,
};

test('sketch: числовой пример из документа — 1500×1500, одна створка', () => {
  const model = { ...createModel(1500, 1500), sashes: [0] };
  const ps = panels(model);
  assert.equal(ps.length, 1);

  // Шаг 2: просвет x 40…1460, y 39…1390
  const z = clearanceOf(ps[0], model, W);
  assert.equal(z.x1, 40, 'просвет x1');
  assert.equal(z.x2, 1460, 'просвет x2');
  assert.equal(z.y1, 39, 'просвет y1');
  assert.equal(z.y2, 1390, 'просвет y2');

  // Шаг 3: отступы — соседей-створок нет, оба по 10
  const sashSet = new Set(model.sashes);
  const off = sashOffsets(0, ps, sashSet, W);
  assert.deepEqual(off, { left: 10, right: 10 });

  // Шаг 4-5: створка 50…1450 × 45…1387
  const sr = sashRect(ps[0], z, off, W);
  assert.equal(sr.x1, 50, 'створка x1');
  assert.equal(sr.x2, 1450, 'створка x2');
  assert.equal(sr.y1, 45, 'створка y1');
  assert.equal(sr.y2, 1387, 'створка y2');
});

test('sketch: заполнение внутри створки и длина горизонтального профиля', () => {
  const model = { ...createModel(1500, 1500), sashes: [0] };
  const { elements } = computeSketch(model, W);

  const glass = elements.find((e) => e.type === 'glass');
  assert.ok(glass, 'есть заполнение');
  // x 60…1440, y 83…1349
  assert.equal(glass.x1, 60);
  assert.equal(glass.x2, 1440);
  assert.equal(glass.y1, 83);
  assert.equal(glass.y2, 1349);

  // Длина горизонтального профиля створки = 1400 - 2*9 = 1382
  const hProf = elements.find((e) => e.type === 'sash_profile_h');
  assert.equal(hProf.x2 - hProf.x1, 1382);
});

test('sketch: панели — декартово произведение импостов', () => {
  const model = { ...createModel(2000, 1400), vlines: [1000] };
  const ps = panels(model);
  assert.equal(ps.length, 2);
  assert.equal(ps[0].x1, 0);
  assert.equal(ps[0].x2, 1000);
  assert.equal(ps[1].x1, 1000);
  assert.equal(ps[1].x2, 2000);
});

test('sketch: 2x2 — четыре панели, правильные индексы col/row', () => {
  const model = { ...createModel(2000, 1400), vlines: [1000], hlines: [700] };
  const ps = panels(model);
  assert.equal(ps.length, 4);
  const ids = ps.map((p) => `${p.row}/${p.col}`);
  assert.deepEqual(ids, ['0/0', '0/1', '1/0', '1/1']);
  assert.equal(ps[0].i, 0);
  assert.equal(ps[3].i, 3);
});

test('sketch: просвет сужается только у внешних кромок', () => {
  const model = { ...createModel(2000, 1400), vlines: [1000] };
  const ps = panels(model);
  const z0 = clearanceOf(ps[0], model, W);
  const z1 = clearanceOf(ps[1], model, W);
  // левая панель: слева рама (40), справа импост (без сужения)
  assert.equal(z0.x1, 40);
  assert.equal(z0.x2, 1000);
  // правая панель: слева импост, справа рама (40)
  assert.equal(z1.x1, 1000);
  assert.equal(z1.x2, 1960);
});

test('sketch: отступ створки между двумя створками — gap_sash/2', () => {
  const model = { ...createModel(2000, 1400), vlines: [1000], sashes: [0, 1] };
  const ps = panels(model);
  const sashSet = new Set(model.sashes);
  const off0 = sashOffsets(0, ps, sashSet, W);
  const off1 = sashOffsets(1, ps, sashSet, W);
  assert.equal(off0.left, 10, 'у рамы — edge');
  assert.equal(off0.right, 2, 'между створками — 2');
  assert.equal(off1.left, 2, 'между створками — 2');
  assert.equal(off1.right, 10, 'у рамы — edge');
});

test('sketch: створка никогда не вылезает за раму', () => {
  // Слишком большой отступ — створка ужимается, но не выходит
  const bigW = { ...W, edge: 900 };
  const model = { ...createModel(1000, 1000), sashes: [0] };
  const ps = panels(model);
  const z = clearanceOf(ps[0], model, bigW);
  const off = sashOffsets(0, ps, new Set([0]), bigW);
  const sr = sashRect(ps[0], z, off, bigW);
  assert.ok(sr.x1 >= z.x1, 'x1 не левее просвета');
  assert.ok(sr.x2 <= z.x2, 'x2 не правее просвета');
  assert.ok(sr.w >= 0, 'ширина не отрицательна');
});

test('sketch: hitTest попадает в панель и возвращает -1 мимо', () => {
  const model = { ...createModel(2000, 1400), vlines: [1000] };
  const cw = 800, ch = 600;
  // Центр левой панели
  const MARGIN = 40;
  const scale = Math.min((cw - 2 * MARGIN) / model.width, (ch - 2 * MARGIN) / model.height);
  const ox = (cw - model.width * scale) / 2;
  const oy = (ch + model.height * scale) / 2;
  const toPx = (mx, my) => [ox + mx * scale, oy - my * scale];

  const [pxL, pyL] = toPx(500, 700);
  assert.equal(hitTest(pxL, pyL, cw, ch, model), 0, 'левая панель');
  const [pxR, pyR] = toPx(1500, 700);
  assert.equal(hitTest(pxR, pyR, cw, ch, model), 1, 'правая панель');
  assert.equal(hitTest(5, 5, cw, ch, model), -1, 'мимо изделия');
});

test('sketch: computeSketch содержит раму, импосты и панели', () => {
  const model = { ...createModel(2000, 1400), vlines: [1000], sashes: [1] };
  const { panels: ps, elements } = computeSketch(model, W);
  assert.equal(ps.length, 2);
  assert.equal(elements.filter((e) => e.type === 'frame').length, 4, 'четыре профиля коробки');
  assert.equal(elements.filter((e) => e.type === 'impost').length, 1, 'один импост');
  assert.equal(elements.filter((e) => e.type === 'sash').length, 1, 'одна створка');
  assert.equal(elements.filter((e) => e.type === 'glass').length, 2, 'два заполнения');
});

test('sketch: DEFAULT_WIDTHS совпадает с документом', () => {
  assert.equal(DEFAULT_WIDTHS.bottom, 39);
  assert.equal(DEFAULT_WIDTHS.top, 110);
  assert.equal(DEFAULT_WIDTHS.side, 40);
  assert.equal(DEFAULT_WIDTHS.sash, 38);
  assert.equal(DEFAULT_WIDTHS.sash_v, 10);
  assert.equal(DEFAULT_WIDTHS.gap_sash, 4);
  assert.equal(DEFAULT_WIDTHS.edge, 10);
  assert.equal(DEFAULT_WIDTHS.gap_top, 3);
  assert.equal(DEFAULT_WIDTHS.gap_bottom, 6);
  assert.equal(DEFAULT_WIDTHS.trim, 9);
});