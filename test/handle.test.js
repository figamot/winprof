/**
 * Ручка створки: выбор из базы, позиция на эскизе, наследование.
 *
 * Ручка — отдельная деталь от фурнитуры. Фурнитура задаёт механизм (петли,
 * запоры, приводы), ручка — то, что видно на чертеже. В базе она лежит
 * элементами визуализации («Ручка оконная», «Ручка скоба», «Ручка банан»…),
 * поэтому хранится ссылкой на viz_elements.
 *
 * Движок не знает про справочники оформления: он отдаёт позицию и сторону в
 * geo.handles, а сам контур ручки подставляет рендерер по SVG-пути из базы.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSchema, splitContour, buildGeometry, toggleSash, mirrorGeo,
  effectiveHandle, effectiveDirection, handleSpot, PROFILE_WIDTHS,
  CONSTRUCTIVE_DEFAULTS, setConstructive,
} from '../src/core/schemaBuilder.js';

const HANDLE = 'a8c25227-6ce5-11e4-83a1-f52bf2ed6522'; // «Ручка оконная»

function withConstructive(fn) {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS, frame: 66, impost: 80 });
  try { return fn(); } finally { setConstructive(saved); }
}

/** Окно 1400×1400: левая полость — створка, правая глухая. */
function sashWindow(patch = {}) {
  return withConstructive(() => {
    const s = createSchema(1400, 1400);
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(s, 2);
    const c = s.constructions.find((x) => x.cnstr === 2);
    Object.assign(c, patch);
    return { s, g: buildGeometry(s) };
  });
}

test('ручка: без выбора в базе ручки на эскизе нет', () => {
  const { g } = sashWindow();
  assert.equal((g.handles || []).length, 0, 'ручка не выбрана — деталей нет');
});

test('ручка: выбранная ручка попадает в геометрию', () => {
  const { g } = sashWindow({ handle: HANDLE });
  assert.equal((g.handles || []).length, 1, 'одна ручка на одну створку');
  const h = g.handles[0];
  assert.equal(h.cnstr, 2, 'ручка принадлежит створке');
  assert.equal(h.ref, HANDLE, 'ссылка на элемент визуализации сохранена');
});

test('ручка: стоит на профиле створки, а не на стекле', () => {
  const { g } = sashWindow({ handle: HANDLE });
  const leaf = g.contours.find((c) => c.cnstr === 2);
  const h = g.handles[0];
  // Ручка крепится к профилю створки, поэтому она ближе к кромке, чем
  // половина ширины профиля.
  const fromEdge = Math.min(h.x - leaf.x1, leaf.x2 - h.x);
  assert.ok(fromEdge > 0, 'ручка внутри створки');
  assert.ok(fromEdge < PROFILE_WIDTHS.sash, `ручка на профиле (${fromEdge} мм от кромки при профиле ${PROFILE_WIDTHS.sash})`);
  assert.ok(h.y > leaf.y1 && h.y < leaf.y2, 'по высоте ручка внутри створки');
});

test('ручка: сторона зависит от направления открывания', () => {
  // Петли и ручка всегда на противоположных сторонах.
  const left = sashWindow({ handle: HANDLE, direction: 'Левое' }).g.handles[0];
  const right = sashWindow({ handle: HANDLE, direction: 'Правое' }).g.handles[0];
  assert.equal(left.side, 'right', '«Левое» — ручка справа');
  assert.equal(right.side, 'left', '«Правое» — ручка слева');
  // Пути в базе растут вправо от точки установки, поэтому у правой кромки
  // ручку отражаем — иначе она торчала бы за габарит створки.
  assert.equal(left.mirror, true, 'ручка у правой кромки отражена');
  assert.equal(right.mirror, false, 'ручка у левой кромки не отражена');
});

test('ручка: высота берётся из h_ruch, иначе середина створки', () => {
  const auto = sashWindow({ handle: HANDLE }).g;
  const leaf = auto.contours.find((c) => c.cnstr === 2);
  const hAuto = auto.handles[0];
  assert.ok(Math.abs(hAuto.y - (leaf.y1 + leaf.y2) / 2) < 1, 'по умолчанию — середина');

  const set = sashWindow({ handle: HANDLE, h_ruch: 900 }).g;
  const hSet = set.handles[0];
  const leafSet = set.contours.find((c) => c.cnstr === 2);
  assert.ok(Math.abs(hSet.y - (leafSet.y1 + 900)) < 1, 'высота h_ruch от низа');
});

test('ручка: наследуется от родительского контура', () => {
  withConstructive(() => {
    const s = createSchema(1400, 1400);
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    // Ручку задаём на корне — створка должна её унаследовать, как в референсе,
    // где фурнитура живёт на промежуточном контуре.
    s.constructions.find((c) => c.cnstr === 1).handle = HANDLE;
    toggleSash(s, 2);
    assert.equal(effectiveHandle(s, 2), HANDLE, 'наследование работает');
    const g = buildGeometry(s);
    assert.equal(g.handles.length, 1, 'унаследованная ручка построена');
  });
});

test('ручка: fix_ruch = -1 убирает ручку даже при выбранной модели', () => {
  const { g } = sashWindow({ handle: HANDLE, fix_ruch: -1 });
  assert.equal((g.handles || []).length, 0, '«ручки нет» уважается');
});

test('ручка: есть только у створки, у глухой полости её нет', () => {
  const { g } = sashWindow({ handle: HANDLE });
  const cnstrs = g.handles.map((h) => h.cnstr);
  assert.ok(cnstrs.includes(2), 'у створки есть');
  assert.ok(!cnstrs.includes(3), 'у глухой нет');
});

test('ручка: при виде снаружи сторона и отражение меняются', () => {
  const { g } = sashWindow({ handle: HANDLE, direction: 'Левое' });
  const inside = g.handles[0];
  const mirrored = mirrorGeo(g, 1400);
  const outside = mirrored.handles[0];
  assert.equal(inside.side, 'right');
  assert.equal(outside.side, 'left', 'снаружи сторона зеркальна');
  assert.notEqual(inside.mirror, outside.mirror, 'отражение переключается');
});

test('ручка: handleSpot не выпускает ручку за створку', () => {
  const leaf = { x1: 100, y1: 100, x2: 700, y2: 1300 };
  // Запрошенная высота больше высоты створки — позиция прижимается к краю,
  // но остаётся внутри.
  const spot = handleSpot(leaf, 'Левое', 5000);
  assert.ok(spot.y < leaf.y2 && spot.y > leaf.y1, 'ручка не вылезает за верх');
  const low = handleSpot(leaf, 'Левое', -500);
  assert.ok(low.y > leaf.y1, 'и не уходит за низ');
});

test('ручка: добавление створки из меню даёт ручке место', () => {
  // Пункт «Добавить створку» делает из глухой полости створку — после этого
  // ручку можно поставить и на неё.
  withConstructive(() => {
    const s = createSchema(1400, 1400);
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(s, 2);
    s.constructions.find((c) => c.cnstr === 2).handle = HANDLE;

    // Правая полость глухая — ручки нет
    let g = buildGeometry(s);
    assert.equal(g.handles.length, 1);

    // Делаем её створкой и ставим ручку
    toggleSash(s, 3);
    s.constructions.find((c) => c.cnstr === 3).handle = HANDLE;
    g = buildGeometry(s);
    assert.equal(g.handles.length, 2, 'теперь ручки на обеих створках');
  });
});
