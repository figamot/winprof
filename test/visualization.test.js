import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/store/db.js';
import { loadVisualizationElements, getVisualizationElement, renderVisualizationElement, listVisualizationElements, resetVisualizationCache } from '../src/render/visualization.js';

test('visualization: загрузка элементов из БД', () => {
  const db = openDatabase(':memory:');
  // Создаём тестовые данные
  db.exec(`INSERT INTO viz_elements (ref, code, name, predefined_name, svg_path, rotate, offset, elm_side, cx, cy, angle_hor, priority, mode)
    VALUES ('v1', '001', 'Ручка оконная', 'Ручка_нажимная', 'M -20 -20 l 40 0 z', -1, 0, -1, 100, 60, -90, 0, 0)`);
  db.exec(`INSERT INTO viz_elements (ref, code, name, predefined_name, svg_path, rotate, offset, elm_side, cx, cy, angle_hor, priority, mode)
    VALUES ('v2', '002', 'Стеклопакет', 'Стеклопакет', '', 0, 0, 0, 0, 0, 0, 0, 0)`);
  
  resetVisualizationCache();
  const elements = loadVisualizationElements(db);
  assert.ok(elements instanceof Map);
  assert.ok(elements.size >= 2);
  
  const handle = getVisualizationElement(elements, 'Ручка_нажимная');
  assert.ok(handle);
  assert.equal(handle.name, 'Ручка оконная');
  assert.equal(handle.svg_path, 'M -20 -20 l 40 0 z');
  
  db.close();
});

test('visualization: рендер элемента с SVG path', () => {
  const elem = {
    ref: 'v1', name: 'Тест', svg_path: 'M 0 0 L 10 10',
    rotate: 0, offset: 0, elm_side: 0, cx: 0, cy: 0, angle_hor: 0, priority: 0, mode: 0,
  };
  const svg = renderVisualizationElement(elem, { x: 100, y: 200 });
  assert.ok(svg.includes('<g'));
  assert.ok(svg.includes('translate(100,200)'));
  assert.ok(svg.includes('M 0 0 L 10 10'));
});

test('visualization: рендер с поворотом и масштабом', () => {
  const elem = {
    ref: 'v1', name: 'Тест', svg_path: 'M 0 0 L 5 5',
    rotate: 0, offset: 0, elm_side: 0, cx: 0, cy: 0, angle_hor: -90, priority: 0, mode: 0,
  };
  const svg = renderVisualizationElement(elem, { x: 50, y: 50, scale: 0.5 });
  assert.ok(svg.includes('scale(0.5)'));
  assert.ok(svg.includes('rotate(-90)'));
});

test('visualization: зеркальное отражение', () => {
  const elem = {
    ref: 'v1', name: 'Тест', svg_path: 'M 0 0 L 5 5',
    rotate: 0, offset: 0, elm_side: 0, cx: 0, cy: 0, angle_hor: 0, priority: 0, mode: 0,
  };
  const svg = renderVisualizationElement(elem, { x: 0, y: 0, mirrorX: true });
  assert.ok(svg.includes('scale(-1,1)'));
});

test('visualization: элемент без svg_path возвращает пустую строку', () => {
  const elem = { ref: 'v2', name: 'Без SVG', svg_path: null };
  assert.equal(renderVisualizationElement(elem), '');
  assert.equal(renderVisualizationElement(null), '');
});

test('visualization: JSON-описание линии', () => {
  const elem = {
    ref: 'v3', name: 'Линия', 
    svg_path: '{"method":"subpath_outer","strokeWidth":7,"strokeColor":"green"}',
    rotate: 0, offset: 0, elm_side: 0, cx: 0, cy: 0, angle_hor: 0, priority: 0, mode: 0,
  };
  const svg = renderVisualizationElement(elem, { x: 0, y: 0 });
  assert.ok(svg.includes('line-element'));
  assert.ok(svg.includes('subpath_outer'));
});

test('visualization: список элементов без дубликатов', () => {
  const db = openDatabase(':memory:');
  db.exec(`INSERT INTO viz_elements (ref, code, name, predefined_name, svg_path, rotate, offset, elm_side, cx, cy, angle_hor, priority, mode)
    VALUES ('v1', '001', 'Ручка', 'Ручка_нажимная', 'M 0 0', 0, 0, 0, 0, 0, 0, 0, 0)`);
  db.exec(`INSERT INTO viz_elements (ref, code, name, predefined_name, svg_path, rotate, offset, elm_side, cx, cy, angle_hor, priority, mode)
    VALUES ('v2', '002', 'Петля', '', 'M 1 1', 0, 0, 0, 0, 0, 0, 0, 0)`);
  
  resetVisualizationCache();
  const elements = loadVisualizationElements(db);
  const list = listVisualizationElements(elements);
  assert.equal(list.length, 2, 'без дубликатов по ref');
  
  db.close();
});
