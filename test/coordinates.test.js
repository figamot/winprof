import test from 'node:test';
import assert from 'node:assert/strict';
import { computeDrawingCoordinates, coordinatesToSvg } from '../src/core/coordinates.js';
import { computeGeometry } from '../src/core/geometry.js';

const TEST_SYSTEM = {
  id: 'test', frameWidth: 60, sashWidth: 40, mullionWidth: 40,
  beadWidth: 15, frameRebate: 18, sashRebate: 18, gap: 3,
};

test('coordinates: базовые координаты для одного изделия', () => {
  const geom = computeGeometry({
    width: 1400, height: 1400, system: TEST_SYSTEM,
    panels: [{ id: 'p1', row: 1, col: 1, kind: 'sash', hinge: 'left', opening: 'casement' }],
  });
  
  const coords = computeDrawingCoordinates(geom);
  
  assert.ok(coords.frame.outer.w > 0);
  assert.ok(coords.frame.outer.h > 0);
  assert.equal(coords.panels.length, 1);
  assert.equal(coords.markers.length, 2, 'ручка + треугольник открывания');
});

test('coordinates: два изделия с импостом', () => {
  const geom = computeGeometry({
    width: 2000, height: 1400, system: TEST_SYSTEM,
    panels: [
      { id: 'left', row: 1, col: 1, kind: 'sash', hinge: 'left' },
      { id: 'right', row: 1, col: 2, kind: 'fixed' },
    ],
  });
  
  const coords = computeDrawingCoordinates(geom);
  
  assert.equal(coords.panels.length, 2);
  assert.ok(coords.mullions.length >= 1, 'есть импосты');
});

test('coordinates: без размеров и маркеров', () => {
  const geom = computeGeometry({
    width: 1000, height: 1000, system: TEST_SYSTEM,
    panels: [{ id: 'p1', row: 1, col: 1, kind: 'fixed' }],
  });
  
  const coords = computeDrawingCoordinates(geom, { showDimensions: false, showMarkers: false });
  
  assert.equal(coords.dimensions.length, 0);
  assert.equal(coords.markers.length, 0);
});

test('coordinates: SVG-генерация', () => {
  const geom = computeGeometry({
    width: 1400, height: 1400, system: TEST_SYSTEM,
    panels: [{ id: 'p1', row: 1, col: 1, kind: 'sash', hinge: 'left', opening: 'casement' }],
  });
  
  const coords = computeDrawingCoordinates(geom);
  const svg = coordinatesToSvg(coords);
  
  assert.ok(svg.includes('<rect'), 'есть прямоугольники');
  assert.ok(svg.includes('stroke="#233348"'), 'рама');
  assert.ok(svg.includes('stroke-dasharray'), 'треугольник открывания');
});

test('coordinates: масштаб влияет на размеры', () => {
  const geom = computeGeometry({
    width: 1000, height: 1000, system: TEST_SYSTEM,
    panels: [{ id: 'p1', row: 1, col: 1, kind: 'fixed' }],
  });
  
  const coords1 = computeDrawingCoordinates(geom, { scale: 0.35 });
  const coords2 = computeDrawingCoordinates(geom, { scale: 0.5 });
  
  assert.ok(coords2.frame.outer.w > coords1.frame.outer.w, 'больший масштаб = больше размер');
});
