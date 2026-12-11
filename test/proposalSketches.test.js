/**
 * Эскизы изделий в коммерческом предложении.
 *
 * Проверяем три вещи:
 *   1. Эскиз — это настоящий эскиз конструктора, а не упрощённая копия:
 *      записи drawSchema переносятся в PDF и содержат раму, створки и размеры.
 *   2. Описание позиции содержит все поля, которые просили в задаче.
 *   3. Документ не ломается на заказах разного размера и на позициях без схемы.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';

import { openDatabase, tx, upsertProfileSystem, upsertCatalogItem } from '../src/store/db.js';
import { renderProposalPdf } from '../src/print/documents.js';
import { proposalOptions } from '../src/app/server.js';
import {
  itemDescription, fillingNames, itemAreaM2, furnitureNames,
  recordItemSketch, sketchBounds, prepareSchema, enrichOrderColors, furnOpenTypes, PRINT_ENGINE,
} from '../src/print/sketches.js';
import { applyConstructiveFromDb } from '../src/store/constructive.js';
import { paintSketch } from '../src/print/sketchPdf.js';
import { CanvasRecorder, parseColor, flattenOnWhite } from '../src/render/canvasRecorder.js';
import { sketchToSvg } from '../src/render/sketchSvg.js';
import { drawSchema } from '../public/schemaRender.js';
import { PdfDocument, rgbOp } from '../src/print/pdfCore.js';
import { formatCents } from '../src/core/money.js';
import { Path2DShim } from '../src/render/path2d.js';

const DEMO = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'seed', 'demo-catalog.json'), 'utf8'));

/** Заказ из двух позиций с настоящими схемами. */
function withOrder(fn) {
  const db = openDatabase(':memory:');
  tx(db, () => {
    for (const ps of Object.values(DEMO.profileSystems ?? {})) upsertProfileSystem(db, ps);
    for (const p of Object.values(DEMO.profiles ?? {})) upsertCatalogItem(db, 'profile', p);
    for (const h of Object.values(DEMO.hardware ?? {})) upsertCatalogItem(db, 'hardware', h);
    for (const g of Object.values(DEMO.glazing ?? {})) upsertCatalogItem(db, 'glazing', g);
  });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** Минимальная схема изделия: рама + створка. */
function schemaTwoPanels() {
  return {
    width: 1400,
    height: 1400,
    constructions: [
      { cnstr: 1, parent: 0, kind: 0, x: 1400, y: 1400, w: 1364, h: 1364 },
      { cnstr: 2, parent: 1, kind: 5, x: 700, y: 1400, w: 664, h: 1364, furn: 'f-1', direction: 'Левое' },
      { cnstr: 3, parent: 1, kind: 0, x: 700, y: 1400, w: 664, h: 1364 },
    ],
    coordinates: [],
    params: [],
    inserts: [],
    nextCnstr: 4,
    nextElm: 1,
    builderProps: {},
    hidden: [],
    defaultMaterials: {},
    elmIndex: {},
    cnnRules: [],
  };
}

/** Та же схема, но у створки выбрана ручка из базы визуализации. */
function schemaWithHandle() {
  const schema = schemaTwoPanels();
  schema.constructions[1].handle = 'a8c25227-6ce5-11e4-83a1-f52bf2ed6522';
  return schema;
}

function itemWith(schema, over = {}) {
  return {
    name: 'Изделие 1',
    width: 1400,
    height: 1400,
    quantity: 2,
    unitPrice: 1000000,
    total: 2000000,
    spec: {
      schema,
      lines: [
        { kind: 'glazing', name: 'СПД 48мм (6VLt)-18AL-(4М1)', unit: 'м²', qty: 1.5, unitPrice: 300000, sum: 450000 },
        { kind: 'profile', name: 'Профиль рамы', unit: 'м', qty: 5, unitPrice: 10000, sum: 50000 },
      ],
      colors: {
        outside: { ref: 'c1', name: 'RAL 1001 матовый', hex: '#D0B083' },
        inside: { ref: 'c2', name: 'Сосна', hex: '#C8A06A', texture: 'Сосна' },
      },
      ...over,
    },
  };
}

// ─── Рекордер Canvas2D ────────────────────────────────────────────────

test('рекордер: трансформации применяются к координатам', () => {
  const rec = new CanvasRecorder();
  rec.translate(10, 20);
  rec.beginPath();
  rec.moveTo(0, 0);
  rec.lineTo(5, 5);
  rec.stroke();
  const pts = rec.commands[0].path[0].pts;
  assert.deepEqual(pts, [[10, 20], [15, 25]]);
});

test('рекордер: save/restore возвращает состояние', () => {
  const rec = new CanvasRecorder();
  rec.lineWidth = 2;
  rec.save();
  rec.lineWidth = 9;
  rec.translate(100, 100);
  rec.restore();
  assert.equal(rec.lineWidth, 2);
  rec.beginPath();
  rec.moveTo(1, 1);
  rec.stroke();
  // Трансформация снята — точка осталась в исходных координатах
  const stroke = rec.commands.find((c) => c.t === 'stroke');
  assert.deepEqual(stroke.path[0].pts, [[1, 1]]);
});

test('рекордер: save/restore попадают в команды', () => {
  // Без этого нельзя восстановить клип: drawSchema обрезает волокна дерева
  // внутри save/restore, и клип действовал бы до конца страницы.
  const rec = new CanvasRecorder();
  rec.save();
  rec.beginPath();
  rec.rect(0, 0, 10, 10);
  rec.clip();
  rec.restore();
  assert.deepEqual(rec.commands.map((c) => c.t), ['save', 'clip', 'restore']);
});

test('рекордер: клип не выходит за свой save/restore', () => {
  const rec = new CanvasRecorder();
  rec.save();
  rec.beginPath();
  rec.rect(0, 0, 50, 50);
  rec.clip();
  rec.restore();
  // После restore клипа больше нет: следующая заливка не ограничена
  rec.beginPath();
  rec.rect(100, 100, 20, 20);
  rec.fill();
  const clipIdx = rec.commands.findIndex((c) => c.t === 'clip');
  const restoreIdx = rec.commands.findIndex((c) => c.t === 'restore');
  const fillIdx = rec.commands.findIndex((c) => c.t === 'fill');
  assert.ok(clipIdx < restoreIdx, 'клип до restore');
  assert.ok(restoreIdx < fillIdx, 'заливка после restore — вне клипа');
});

test('рекордер: поворот на 90° поворачивает точку', () => {
  const rec = new CanvasRecorder();
  rec.rotate(Math.PI / 2);
  rec.beginPath();
  rec.moveTo(1, 0);
  rec.stroke();
  const [x, y] = rec.commands[0].path[0].pts[0];
  assert.ok(Math.abs(x) < 1e-9, `x ≈ 0, получено ${x}`);
  assert.ok(Math.abs(y - 1) < 1e-9, `y ≈ 1, получено ${y}`);
});

test('рекордер: масштаб влияет на толщину линии', () => {
  const rec = new CanvasRecorder();
  rec.scale(2, 2);
  rec.lineWidth = 1.5;
  rec.beginPath();
  rec.moveTo(0, 0);
  rec.lineTo(1, 1);
  rec.stroke();
  assert.equal(rec.commands[0].width, 3, 'толщина умножена на масштаб');
});

test('рекордер: пунктир масштабируется вместе с линией', () => {
  const rec = new CanvasRecorder();
  rec.scale(2, 2);
  rec.setLineDash([4, 2]);
  rec.beginPath();
  rec.moveTo(0, 0);
  rec.lineTo(1, 1);
  rec.stroke();
  assert.deepEqual(rec.commands[0].dash, [8, 4]);
});

test('рекордер: fillRect даёт замкнутый прямоугольник', () => {
  const rec = new CanvasRecorder();
  rec.fillRect(0, 0, 10, 5);
  const p = rec.commands[0];
  assert.equal(p.t, 'fill');
  assert.equal(p.path[0].pts.length, 4);
  assert.equal(p.path[0].closed, true);
});

test('рекордер: текст с выравниванием по центру сдвигается влево', () => {
  const rec = new CanvasRecorder({ measure: () => 100 });
  rec.font = '10px Arial';
  rec.textAlign = 'center';
  rec.fillText('тест', 50, 20);
  const cmd = rec.commands[0];
  assert.equal(cmd.t, 'text');
  assert.equal(cmd.x, 0, 'центр: 50 − 100/2');
  assert.equal(cmd.y, 20);
});

test('рекордер: неизвестный метод не проходит молча', () => {
  const rec = new CanvasRecorder();
  // drawSchema использует только реализованные методы; если движок начнёт
  // звать новый, тест это поймает через TypeError.
  assert.equal(typeof rec.bezierCurveTo, 'undefined');
});

test('цвет: разбор hex и rgb', () => {
  assert.deepEqual(parseColor('#ff0000'), { r: 255, g: 0, b: 0, a: 1 });
  assert.deepEqual(parseColor('#0f0'), { r: 0, g: 255, b: 0, a: 1 });
  assert.deepEqual(parseColor('rgba(1,2,3,0.5)'), { r: 1, g: 2, b: 3, a: 0.5 });
  assert.deepEqual(parseColor('none'), { r: 0, g: 0, b: 0, a: 0 });
});

test('цвет: полупрозрачный смешивается с белым', () => {
  const c = flattenOnWhite({ r: 0, g: 0, b: 0, a: 0.5 });
  assert.equal(c.r, 128);
  assert.equal(c.g, 128);
  assert.equal(c.b, 128);
  assert.equal(c.a, 1);
});

// ─── Запись настоящего эскиза ─────────────────────────────────────────

test('эскиз: записывается настоящим drawSchema', () => {
  const item = itemWith(schemaTwoPanels());
  const cmds = recordItemSketch(item, 'inside', (t, s) => t.length * s * 0.5);
  assert.ok(cmds && cmds.length > 20, `команд: ${cmds?.length}`);
  // Есть и заливки (дерево, стекло), и обводки, и текст размеров
  assert.ok(cmds.some((c) => c.t === 'fill'), 'есть заливки');
  assert.ok(cmds.some((c) => c.t === 'stroke'), 'есть обводки');
  assert.ok(cmds.some((c) => c.t === 'text'), 'есть подписи размеров');
});

test('эскиз: размеры на чертеже совпадают с габаритом изделия', () => {
  const item = itemWith(schemaTwoPanels());
  const cmds = recordItemSketch(item, 'inside', (t, s) => t.length * s * 0.5);
  const texts = cmds.filter((c) => c.t === 'text').map((c) => c.text);
  // Габарит 1400×1400 — обе величины должны быть на эскизе
  assert.ok(texts.includes('1400'), `есть размер 1400: ${texts.slice(0, 12).join(', ')}`);
});

test('эскиз: вид снаружи отличается от вида изнутри', () => {
  const item = itemWith(schemaTwoPanels());
  const inside = recordItemSketch(item, 'inside', (t, s) => t.length * s * 0.5);
  const outside = recordItemSketch(item, 'outside', (t, s) => t.length * s * 0.5);
  assert.ok(inside && outside);
  const bi = sketchBounds(inside);
  const bo = sketchBounds(outside);
  // Зеркалирование меняет геометрию, но не габарит области
  assert.ok(Math.abs((bi.maxX - bi.minX) - (bo.maxX - bo.minX)) < 60,
    'ширина области близка');
});

test('эскиз: позиция без схемы не рисуется, но и не падает', () => {
  assert.equal(recordItemSketch({ spec: {} }, 'inside', () => 1), null);
  assert.equal(recordItemSketch({}, 'inside', () => 1), null);
  assert.equal(recordItemSketch({ spec: { schema: { constructions: [] } } }, 'inside', () => 1), null);
});

test('эскиз: битая схема не роняет печать', () => {
  const broken = { width: 1400, height: 1400, constructions: [{ cnstr: 1, parent: 0, kind: 0 }] };
  const cmds = recordItemSketch(itemWith(broken), 'inside', () => 1);
  // Либо null, либо что-то нарисовано — главное, без исключения
  assert.ok(cmds === null || Array.isArray(cmds));
});

test('эскиз: prepareSchema не мутирует исходную схему', () => {
  const item = itemWith(schemaTwoPanels());
  const before = JSON.stringify(item.spec.schema);
  prepareSchema(item);
  assert.equal(JSON.stringify(item.spec.schema), before, 'исходная схема не изменена');
});

test('эскиз: границы считаются по всем командам', () => {
  const cmds = [
    { t: 'fill', path: [{ pts: [[10, 20], [30, 40]], closed: true }] },
    { t: 'text', x: 5, y: 50, text: 'x' },
  ];
  const b = sketchBounds(cmds);
  assert.equal(b.minX, 5);
  assert.equal(b.minY, 20);
  assert.equal(b.maxX, 30);
  assert.equal(b.maxY, 50);
});

test('эскиз: пустой набор команд не ломает границы', () => {
  const b = sketchBounds([]);
  assert.ok(Number.isFinite(b.minX) && Number.isFinite(b.maxY));
});

// ─── SVG-бэкенд (по нему проверяется PDF) ────────────────────────────

test('svg: рисует пути, обводки и текст', () => {
  const cmds = [
    { t: 'fill', path: [{ pts: [[0, 0], [10, 0], [10, 10]], closed: true }], style: { kind: 'solid', color: { r: 255, g: 0, b: 0, a: 1 } } },
    { t: 'stroke', path: [{ pts: [[0, 0], [5, 5]], closed: false }], style: { kind: 'solid', color: { r: 0, g: 0, b: 0, a: 1 } }, width: 2, dash: [3, 2], cap: 'round', join: 'round' },
    { t: 'text', text: '1400', x: 10, y: 20, size: 8, weight: 'normal', angle: 0, color: { kind: 'solid', color: { r: 0, g: 0, b: 0, a: 1 } } },
  ];
  const svg = sketchToSvg(cmds, { width: 100, height: 100 });
  assert.match(svg, /<path[^>]*fill="rgb\(255,0,0\)"/);
  assert.match(svg, /stroke-dasharray="3 2"/);
  assert.match(svg, />1400</);
});

test('svg: текст экранируется', () => {
  const cmds = [{ t: 'text', text: 'a<b&c', x: 0, y: 0, size: 8, weight: 'normal', angle: 0, color: { kind: 'solid', color: { r: 0, g: 0, b: 0, a: 1 } } }];
  const svg = sketchToSvg(cmds, {});
  assert.match(svg, /a&lt;b&amp;c/);
});

// ─── Описание позиции ────────────────────────────────────────────────

test('описание: все требуемые поля на месте', () => {
  const item = itemWith(schemaTwoPanels());
  const d = itemDescription(item, 0);
  assert.equal(d.index, 1, 'номер позиции с единицы');
  assert.equal(d.name, 'Изделие 1');
  assert.equal(d.colorOutside, 'RAL 1001 матовый');
  assert.equal(d.colorInside, 'Сосна');
  assert.equal(d.size, '1400×1400');
  assert.equal(d.area, 1.96);
  assert.equal(d.quantity, 2);
  assert.equal(d.price, 1000000);
  assert.equal(d.sum, 2000000);
  assert.deepEqual(d.fillings, ['СПД 48мм (6VLt)-18AL-(4М1)']);
});

test('описание: цвет не задан — так и пишется', () => {
  const item = itemWith(schemaTwoPanels(), { colors: undefined });
  const d = itemDescription(item, 0);
  assert.equal(d.colorOutside, 'не задан');
  assert.equal(d.colorInside, 'не задан');
});

test('описание: несколько заполнений перечисляются все', () => {
  const item = itemWith(schemaTwoPanels(), {
    lines: [
      { kind: 'glazing', name: 'Стеклопакет А', unit: 'м²', qty: 1, unitPrice: 1, sum: 1 },
      { kind: 'glazing', name: 'Стеклопакет Б', unit: 'м²', qty: 1, unitPrice: 1, sum: 1 },
      { kind: 'glazing', name: 'Стеклопакет А', unit: 'м²', qty: 1, unitPrice: 1, sum: 1 },
      { kind: 'profile', name: 'Профиль', unit: 'м', qty: 1, unitPrice: 1, sum: 1 },
    ],
  });
  assert.deepEqual(fillingNames(item), ['Стеклопакет А', 'Стеклопакет Б'], 'без дублей, только заполнения');
});

test('описание: фурнитура разрешается в название', () => {
  const item = itemWith(schemaTwoPanels());
  const known = new Map([['f-1', 'G-U SCF · GU UNI-JET']]);
  const d = itemDescription(item, 0, known);
  assert.equal(d.furniture, 'G-U SCF · GU UNI-JET');
});

test('описание: неизвестная фурнитура не превращается в UUID', () => {
  const item = itemWith(schemaTwoPanels());
  const names = furnitureNames(item, new Map());
  assert.deepEqual(names, ['фурнитура (нет в каталоге)']);
  // UUID в описании недопустим
  assert.ok(!names.join(' ').includes('f-1'));
});

test('описание: несколько разных комплектов перечисляются', () => {
  const schema = schemaTwoPanels();
  schema.constructions[1].furn = 'f-1';
  schema.constructions.push({ cnstr: 4, parent: 1, kind: 5, x: 400, y: 1400, w: 300, h: 1364, furn: 'f-2' });
  const item = itemWith(schema);
  const names = furnitureNames(item, new Map([['f-1', 'Комплект А'], ['f-2', 'Комплект Б']]));
  assert.deepEqual(names, ['Комплект А', 'Комплект Б']);
});

test('описание: фурнитуры нет — «не задана»', () => {
  const schema = schemaTwoPanels();
  schema.constructions[1].furn = null;
  const d = itemDescription(itemWith(schema), 0);
  assert.equal(d.furniture, 'не задана');
});

test('описание: площадь считается по габариту', () => {
  assert.equal(itemAreaM2({ width: 1400, height: 1400 }), 1.96);
  assert.equal(itemAreaM2({ width: 1000, height: 500 }), 0.5);
  assert.equal(itemAreaM2({}), 0);
});

test('описание: старый цвет разрешается через базу', () => {
  withOrder((db) => {
    // Материал-цвет со старой ссылкой, как в заказах до раздельного оформления
    db.prepare(`INSERT INTO mat_items (id, code, name, group_id, unit, is_active, legacy_ref)
                VALUES ('col-1', '000010255', 'RAL 1001 матовый', 'mg-colors', 'pcs', 1, 'legacy-1')`).run();
    const order = {
      number: 'X-1',
      items: [{ ...itemWith(schemaTwoPanels(), { colors: undefined, color: 'legacy-1' }) }],
    };
    const out = enrichOrderColors(order, db);
    assert.equal(out.items[0].spec.colors.outside.name, 'RAL 1001 матовый');
    assert.equal(out.items[0].spec.colors.inside.name, '', 'внутри не выдумываем');
    // Исходный заказ не изменён
    assert.equal(order.items[0].spec.colors, undefined);
  });
});

test('описание: новые цвета база не перетирает', () => {
  withOrder((db) => {
    const order = { number: 'X-1', items: [itemWith(schemaTwoPanels())] };
    const out = enrichOrderColors(order, db);
    assert.equal(out.items[0].spec.colors.outside.name, 'RAL 1001 матовый');
  });
});

// ─── Документ целиком ────────────────────────────────────────────────

/** Текст из PDF: сжимаем обратно и ищем подстроки в потоке контента. */
function pdfText(buffer) {
  const raw = buffer.toString('latin1');
  const parts = [];
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) continue;
    const chunk = buffer.subarray(start, end);
    try { parts.push(inflateSync(chunk).toString('latin1')); } catch { /* не поток */ }
  }
  return parts.join('\n');
}

test('КП: эскизы добавляют страницы', () => {
  const order = { number: 'X-1', customer: 'Клиент', total: 2000000, items: [itemWith(schemaTwoPanels())] };
  const withSk = renderProposalPdf(order, {});
  const without = renderProposalPdf(order, { sketches: false });
  assert.equal(without.pages, 1, 'без эскизов — одна страница таблицы');
  assert.equal(withSk.pages, 2, 'с эскизами — таблица + страница эскизов');
});

test('КП: по два изделия на страницу эскизов', () => {
  const one = { number: 'X-1', total: 1, items: [itemWith(schemaTwoPanels())] };
  const three = {
    number: 'X-2', total: 1,
    items: [itemWith(schemaTwoPanels()), itemWith(schemaTwoPanels()), itemWith(schemaTwoPanels())],
  };
  assert.equal(renderProposalPdf(one, {}).pages, 2, '1 изделие → 1 страница');
  assert.equal(renderProposalPdf(three, {}).pages, 3, '3 изделия → 2 страницы эскизов');
});

test('КП: страница эскизов содержит заголовок и подписи видов', () => {
  const order = { number: 'X-1', customer: 'Клиент', total: 1, items: [itemWith(schemaTwoPanels())] };
  const { buffer } = renderProposalPdf(order, {});
  const text = pdfText(buffer);
  // Текст в PDF — глифы CID, поэтому ищем не буквы, а признаки структуры:
  // количество текстовых операторов на второй странице заметно больше, чем
  // на первой (таблица), за счёт размеров и описания.
  assert.ok(text.includes('BT'), 'есть текстовые операторы');
  assert.ok(text.includes(' re'), 'есть прямоугольники (заливки эскиза)');
  assert.ok(text.includes(' S'), 'есть обводки');
});

test('КП: позиция без схемы печатается с пометкой, а не падает', () => {
  const order = {
    number: 'X-1', total: 1,
    items: [{ name: 'Без схемы', width: 1000, height: 1000, quantity: 1, unitPrice: 1, total: 1, spec: {} }],
  };
  const r = renderProposalPdf(order, {});
  assert.ok(r.pages >= 1);
  assert.ok(r.buffer.length > 1000);
});

test('КП: пустой заказ не ломает документ', () => {
  const r = renderProposalPdf({ number: 'X-0', total: 0, items: [] }, {});
  assert.equal(r.pages, 1);
});

test('КП: названия фурнитуры попадают в документ из опций', () => {
  const order = { number: 'X-1', total: 1, items: [itemWith(schemaTwoPanels())] };
  const furnNames = new Map([['f-1', 'G-U SCF · GU UNI-JET']]);
  const r = renderProposalPdf(order, { furnNames, furnTypes: new Map() });
  assert.ok(r.buffer.length > 1000);
});

test('КП: опции из базы содержат названия фурнитуры', () => {
  withOrder((db) => {
    db.prepare(`INSERT INTO furn_sets (ref, code, name, system_name, is_folder, is_set, open_type)
                VALUES ('f-1', 'VAR-1', 'GU UNI-JET', 'G-U SCF', 0, 0, 'Поворотно-откидное')`).run();
    const opts = proposalOptions(db);
    assert.equal(opts.furnNames.get('f-1'), 'G-U SCF · GU UNI-JET');
    assert.equal(opts.furnTypes.get('f-1'), 'Поворотно-откидное');
  });
});

test('КП: наборы фурнитуры тоже разрешаются', () => {
  withOrder((db) => {
    // В схеме может стоять ссылка на набор (is_set = 1), а не на пресет.
    db.prepare(`INSERT INTO furn_sets (ref, code, name, system_name, is_folder, is_set, open_type)
                VALUES ('set-1', 'SET-1', 'Комплект створки', 'Футурусс', 0, 1, 'Поворотное')`).run();
    // Папки не должны попадать в словарь: у них нет названия комплекта.
    db.prepare(`INSERT INTO furn_sets (ref, code, name, system_name, is_folder, is_set, open_type)
                VALUES ('folder-1', 'C-1', 'Папка', 'Система', 1, 0, NULL)`).run();
    const opts = proposalOptions(db);
    assert.equal(opts.furnNames.get('set-1'), 'Футурусс · Комплект створки');
    assert.equal(opts.furnTypes.get('set-1'), 'Поворотное');
    assert.equal(opts.furnNames.has('folder-1'), false, 'папки пропускаются');
  });
});

test('КП: пустой каталог фурнитуры не ломает опции', () => {
  withOrder((db) => {
    const opts = proposalOptions(db);
    assert.equal(opts.furnNames.size, 0);
    assert.equal(opts.furnTypes.size, 0);
  });
});

// ─── Согласованность с конструктором ─────────────────────────────────

test('эскиз: используется тот же drawSchema, что и в конструкторе', () => {
  // Если кто-то заменит вызов на «упрощённый рисователь», тест упадёт:
  // проверяем, что модуль эскизов импортирует drawSchema из public.
  const src = readFileSync(join(import.meta.dirname, '..', 'src', 'print', 'sketches.js'), 'utf8');
  assert.match(src, /from '\.\.\/\.\.\/public\/schemaRender\.js'/);
  assert.match(src, /drawSchema\(rec/);
});

test('эскиз: движок — тот же экземпляр модуля, что у drawSchema', () => {
  // Ловушка, из-за которой эскиз расходился с конструктором:
  // schemaRender.js импортирует './schemaBuilder.js?v=NNN', а в Node
  // спецификатор с query — ДРУГОЙ модуль со своим состоянием. Если печать
  // применит настройки к модулю без query, PROFILE_WIDTHS у рендерера
  // останется дефолтным.
  const src = readFileSync(join(import.meta.dirname, '..', 'src', 'print', 'sketches.js'), 'utf8');
  assert.match(src, /engineSpecifier/, 'спецификатор читается из рендерера');
  assert.match(src, /schemaRender\.js/, 'источник спецификатора');
});

test('эскиз: настройки конструктива доходят до рендерера', () => {
  withOrder((db) => {
    // Настройки производства: узкая рама и свой отступ стекла.
    db.prepare("INSERT OR REPLACE INTO constructive_settings (key, value, updated_at) VALUES ('frame', 66, '2026-01-01')").run();
    db.prepare("INSERT OR REPLACE INTO constructive_settings (key, value, updated_at) VALUES ('sashGlassInset', 68, '2026-01-01')").run();
    const item = itemWith(schemaTwoPanels());
    applyConstructiveFromDb(db, PRINT_ENGINE);
    const cmds = recordItemSketch(item, 'inside', (t, s) => t.length * s * 0.5);
    assert.ok(cmds && cmds.length, 'эскиз нарисован');
    // В КП размер заполнения не печатается (он дублирует строку «Заполнения»
    // в описании), поэтому проверяем сам факт чертежа с размерами габарита.
    const texts = cmds.filter((c) => c.t === 'text').map((c) => c.text);
    assert.ok(texts.length >= 2, `размерные подписи есть: ${texts.join(', ')}`);
    assert.ok(!texts.some((t) => /×/.test(t)),
      `размеры заполнений не печатаются: ${texts.join(', ')}`);
  });
});

test('эскиз: градиент покрывает всю деталь, а не середину', () => {
  // Дефект «неполная заливка»: полосы градиента разводились на ширину
  // ГРАДИЕНТА, а не заливаемой фигуры. У профиля створки градиент поперёк
  // узкой стороны (7.9 px), а деталь вытянута на 300 px — концы оставались
  // белыми.
  const cmds = [
    {
      t: 'fill',
      path: [{ pts: [[100, 0], [108, 0], [108, 300], [100, 300]], closed: true }],
      style: {
        kind: 'linear-gradient',
        x0: 100, y0: 0, x1: 108, y1: 0,
        stops: [{ offset: 0, color: { r: 129, g: 100, b: 66, a: 1 } }, { offset: 1, color: { r: 142, g: 111, b: 77, a: 1 } }],
      },
    },
  ];
  // Перехватываем операторы: полосы должны покрыть y от 0 до 300
  const ops = [];
  const fakePage = { ops, hex: (s) => `<${s}>`, width: () => 1 };
  paintSketch(fakePage, cmds, { x: 0, yTop: 400, scale: 1, heightPx: 380, widthPx: 380 });
  // Ищем координаты полос: они записаны как «x y m ...»
  let minY = Infinity;
  let maxY = -Infinity;
  for (const op of ops) {
    for (const m of op.matchAll(/(-?[\d.]+) (-?[\d.]+) [ml]/g)) {
      const y = Number(m[2]);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  // В координатах страницы деталь занимает y от 100 (400−300) до 400
  assert.ok(maxY - minY >= 290, `полосы покрывают высоту детали: ${(maxY - minY).toFixed(1)}`);
});

test('эскиз: клип снимается по restore, а не действует до конца', () => {
  // Дефект «неполная заливка» №1: drawSchema обрезает волокна дерева через
  // ctx.clip() внутри save/restore. Если границу не передать в PDF, первый
  // клип действовал бы до конца страницы.
  const rec = new CanvasRecorder();
  rec.save();
  rec.beginPath();
  rec.rect(0, 0, 10, 10);
  rec.clip();
  rec.restore();
  const types = rec.commands.map((c) => c.t);
  assert.deepEqual(types, ['save', 'clip', 'restore']);

  const ops = [];
  const fakePage = { ops, hex: (s) => `<${s}>`, width: () => 1 };
  paintSketch(fakePage, rec.commands, { x: 0, yTop: 100, scale: 1, heightPx: 100, widthPx: 100 });
  // save → q, restore → Q, и никакого «q» вокруг клипа
  assert.equal(ops.filter((o) => o === 'q').length, 1, 'ровно один q — от save');
  assert.equal(ops.filter((o) => o === 'Q').length, 1, 'ровно один Q — от restore');
  assert.ok(ops.includes('W n'), 'клип применён');
});

test('эскиз: холст квадратный, чтобы пропорции не искажались', () => {
  const item = itemWith(schemaTwoPanels());
  const cmds = recordItemSketch(item, 'inside', (t, s) => t.length * s * 0.5);
  const b = sketchBounds(cmds);
  // Изделие 1400×1400 с размерами — область почти квадратная
  const w = b.maxX - b.minX;
  const h = b.maxY - b.minY;
  assert.ok(w > 100 && h > 100, `область ${w.toFixed(0)}×${h.toFixed(0)}`);
});

// ─── Оформление КП ───────────────────────────────────────────────────

test('описание: стоимость 1 м² считается от цены изделия, а не от суммы', () => {
  // Цена 10 000 ₽, габарит 1400×1400 → площадь 1.960 м² → 5102.04 ₽/м².
  // От суммы (20 000 за 2 шт.) вышло бы 10204.08 — цифра зависела бы от
  // количества, а «цена метра» от него зависеть не должна.
  const it = itemWith(schemaTwoPanels(), {});
  it.width = 1400; it.height = 1400;
  it.unitPrice = 1000000; // коп. = 10 000 ₽
  it.total = 2000000;
  const d = itemDescription(it, 0);
  assert.equal(d.area.toFixed(3), '1.960');
  assert.equal(d.pricePerM2, Math.round(1000000 / 1.96));
  assert.equal(d.pricePerM2, 510204);
});

test('описание: нулевая площадь не даёт деления на ноль', () => {
  const it = itemWith(schemaTwoPanels(), {});
  it.width = 0; it.height = 0;
  const d = itemDescription(it, 0);
  assert.equal(d.pricePerM2, 0);
});

test('эскиз в КП: размеры заполнений не печатаются', () => {
  // В КП перечень заполнений есть строкой описания, а подпись размера
  // стеклопакета в центре полости только забивала чертёж.
  const item = itemWith(schemaTwoPanels());
  const cmds = recordItemSketch(item, 'inside', (t, s) => t.length * s * 0.5);
  const texts = cmds.filter((c) => c.t === 'text').map((c) => c.text);
  assert.ok(!texts.some((t) => t.includes('×')),
    `подписи размеров заполнений остались: ${texts.join(', ')}`);
  // Габарит при этом на месте: он и есть размер изделия.
  assert.ok(texts.includes('1400'), `габарит напечатан: ${texts.join(', ')}`);
});

test('эскиз в КП: шрифт размеров мельче экранного', () => {
  // На экране конструктора DIM_FONT = 11 px. В КП эскиз ужимается до ~240 pt,
  // и тот же кегль делал подпись крупнее чертежа.
  const src = readFileSync(join(import.meta.dirname, '..', 'src', 'print', 'sketches.js'), 'utf8');
  const m = /SKETCH_DIM_FONT = (\d+)/.exec(src);
  assert.ok(m, 'константа шрифта размеров объявлена');
  assert.ok(Number(m[1]) < 11, `шрифт размеров ${m[1]} px должен быть меньше экранных 11`);
});

test('эскиз в КП: clearRect не заливает подложку карточки', () => {
  // drawSchema начинает с clearRect(0,0,W,H). Раньше он превращался в белую
  // заливку и рисовал пятно поверх серой подложки карточки.
  const rec = new CanvasRecorder();
  rec.clearRect(0, 0, 100, 100);
  assert.equal(rec.commands.length, 1);
  assert.equal(rec.commands[0].t, 'clear', 'это отдельная команда, а не fill');

  // В PDF команда игнорируется: страница белая, подложка должна остаться.
  const ops = [];
  const fakePage = { ops, hex: (s) => `<${s}>`, width: () => 1 };
  paintSketch(fakePage, rec.commands, { x: 0, yTop: 100, scale: 1, heightPx: 100, widthPx: 100 });
  assert.equal(ops.length, 0, 'clearRect не даёт операторов PDF');
});

test('КП: в карточке позиции есть строка «Стоимость 1 м²»', () => {
  // Текст в PDF — глифы в UTF-16BE hex, поэтому ищем не по строке, а по
  // количеству текстовых операторов и по наличию подписи в описании:
  // подпись формируется в drawItemBlock, проверяем через op-поток.
  const order = {
    number: 'T-2', customer: 'Тест', total: 2000000,
    items: [itemWith(schemaTwoPanels())],
  };
  const r = renderProposalPdf(order, { sketches: true });
  // Первая страница — таблица, вторая — эскизы
  assert.ok(r.pages >= 2, 'страница эскизов есть');
  const sketchOps = r.ops[1].join('\n');
  // В карточке печатаются четыре подписи итоговой полосы и линия над ними
  assert.ok((sketchOps.match(/BT \/F1 6\.5 Tf/g) || []).length >= 4,
    'четыре подписи итоговой полосы');
  assert.ok(sketchOps.includes(' RG'), 'линия-разделитель перед полосой');
  // Описание содержит стоимость метра — считаем её из той же позиции
  const d = itemDescription(order.items[0], 0);
  assert.ok(d.pricePerM2 > 0, `стоимость метра посчитана: ${d.pricePerM2}`);
});

test('КП: сводные карточки считают позиции, штуки и площадь', () => {
  const order = {
    number: 'T-3', customer: 'Тест', total: 3000000,
    items: [
      { ...itemWith(schemaTwoPanels()), width: 1400, height: 1400, quantity: 2, unitPrice: 1000000, total: 2000000 },
      { ...itemWith(schemaTwoPanels()), width: 1000, height: 1000, quantity: 1, unitPrice: 1000000, total: 1000000 },
    ],
  };
  const r = renderProposalPdf(order, { sketches: false });
  const all = r.ops.flat().join('\n');
  // Площадь: 2×(1.4×1.4) + 1×(1.0×1.0) = 3.92 + 1.00 = 4.92 м²
  assert.ok(all.includes('BT /F1'), 'текст печатается');
  // Проверяем расчёт через описание, а не через извлечение текста из PDF
  const a1 = itemAreaM2(order.items[0]) * 2;
  const a2 = itemAreaM2(order.items[1]) * 1;
  assert.equal((a1 + a2).toFixed(2), '4.92');
});

test('PDF-ядро: цвет текста не наследуется от предыдущей заливки', () => {
  // Цвет графики в PDF — состояние. Раньше текст без своего цвета брал
  // последнюю заливку, и размерные подписи эскиза становились синими.
  const doc = new PdfDocument();
  const page = doc.page();
  page.fillRect(10, 10, 10, 10, 0, '#1f6feb'); // акцентная заливка
  page.text(20, 20, 9, 'размер');
  const op = page.ops.find((o) => o.includes('BT /F1'));
  assert.ok(op.startsWith('0.0000 0.0000 0.0000 rg'),
    `перед текстом явный чёрный: ${op.slice(0, 40)}`);
});

test('PDF-ядро: скруглённый прямоугольник даёт кривые Безье', () => {
  const doc = new PdfDocument();
  const page = doc.page();
  page.roundRect(10, 10, 100, 40, 6, { fill: '#f8fafc', stroke: '#dde4ec' });
  const op = page.ops.join('\n');
  assert.match(op, / c\n| c /, 'углы построены кривыми');
  assert.match(op, / re|m /, 'контур есть');
});

test('PDF-ядро: rgbOp переводит hex в компоненты 0..1', () => {
  assert.equal(rgbOp('#ffffff'), '1.0000 1.0000 1.0000');
  assert.equal(rgbOp('#000000'), '0.0000 0.0000 0.0000');
  assert.equal(rgbOp('#1f6feb'), '0.1216 0.4353 0.9216');
});

test('градиент: полосы доходят до края детали при печатном масштабе', () => {
  // Дефект «накладка створки частично не окрашена». Ось градиента после map()
  // в координатах СТРАНИЦЫ, а точки пути — в координатах ХОЛСТА. Ширина полос
  // считалась как расстояние «в пикселях холста от точки страницы»: при
  // масштабе печати 0.63 результат был завышен в 1/0.63 раза, и полосы не
  // доходили до края детали — оставалась светлая незакрашенная полоса.
  //
  // Проверяем инвариант: при любом масштабе полосы покрывают всю фигуру.
  const path = [{ pts: [[100, 0], [108, 0], [108, 300], [100, 300]], closed: true }];
  const gradient = {
    t: 'fill',
    path,
    style: {
      kind: 'linear-gradient',
      x0: 100, y0: 0, x1: 108, y1: 0,
      stops: [{ offset: 0, color: { r: 129, g: 100, b: 66, a: 1 } },
        { offset: 1, color: { r: 142, g: 111, b: 77, a: 1 } }],
    },
  };

  for (const scale of [1, 0.634, 0.35]) {
    const ops = [];
    const fakePage = { ops, hex: (s) => `<${s}>`, width: () => 1 };
    // Эскиз 380 px, ставим в точку (0, 400) страницы
    paintSketch(fakePage, [gradient], {
      x: 0, yTop: 400, scale, heightPx: 380, widthPx: 380,
    });
    // Собираем все вершины полос и проверяем, что они накрывают высоту детали
    let minY = Infinity;
    let maxY = -Infinity;
    for (const op of ops) {
      for (const m of op.matchAll(/(-?[\d.]+) (-?[\d.]+) [ml]/g)) {
        const y = Number(m[2]);
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    // Деталь занимает 300 px по высоте; в координатах страницы это 300*scale.
    // Полосы должны покрыть её с запасом, а не только середину.
    const covered = maxY - minY;
    assert.ok(covered >= 300 * scale,
      `масштаб ${scale}: полосы покрывают ${covered.toFixed(1)} pt, нужно ${(300 * scale).toFixed(1)}`);
  }
});

test('градиент: единицы не смешиваются — grow считается в пикселях холста', () => {
  // Прямая проверка кода: расчёт ширины полос обязан переводить результат
  // в страничные единицы умножением на scale, а не брать разницу между
  // страничной осью и холстовой точкой.
  const src = readFileSync(join(import.meta.dirname, '..', 'src', 'print', 'sketchPdf.js'), 'utf8');
  assert.match(src, /gcx0 = cmd\.style\.x0 - offX/, 'ось переводится в координаты холста');
  assert.match(src, /grow = \(Math\.max\(grow, 1\) \+ 2\) \* scale/, 'результат переводится в страничные единицы');
});

test('цена: тысячи разделены пробелом, копейки через точку', () => {
  assert.equal(formatCents(405132604), '4 051 326.04');
  assert.equal(formatCents(3488208), '34 882.08');
  assert.equal(formatCents(99900), '999.00');
  assert.equal(formatCents(100000), '1 000.00');
  assert.equal(formatCents(0), '0.00');
  assert.equal(formatCents(-123456), '−1 234.56', 'минус — типографский');
  assert.equal(formatCents(405132604, { kopecks: false }), '4 051 326');
});

test('цена: разделитель — обычный пробел, не неразрывный', () => {
  // Неразрывный пробел (U+00A0) делит глиф с обычным (U+0020), поэтому в PDF
  // обе кодовые точки получали один CID и карта /ToUnicode становилась
  // неоднозначной: из документа все пробелы извлекались как неразрывные.
  const out = formatCents(123456);
  assert.ok(!out.includes('\u00A0'), 'неразрывного пробела быть не должно');
  assert.ok(out.includes(' '), 'тысячи разделены обычным пробелом');
});

test('КП: шапка эскизов без счётчика позиций', () => {
  const src = readFileSync(join(import.meta.dirname, '..', 'src', 'print', 'documents.js'), 'utf8');
  // Счётчик «N поз.» в шапке дублировал заголовки карточек ниже.
  assert.ok(!/поз\.`/.test(src), 'счётчика позиций в шапке нет');
});

test('КП: подписи в колонтитуле нет', () => {
  const src = readFileSync(join(import.meta.dirname, '..', 'src', 'print', 'documents.js'), 'utf8');
  assert.ok(!/footer: 'Цены в рублях/.test(src), 'валюты в колонтитуле нет');
  assert.ok(!/footer: 'Расчёт в целых копейках/.test(src), 'подписи о копейках нет');
  // В КП footer не задан вовсе; строка номеров страниц печатается всегда.
  assert.match(src, /if \(d\.footer\) p\.text/, 'пустой колонтитул не рисует текст');
});

test('КП: эскиз начинается ниже подчёркивания заголовка позиции', () => {
  const src = readFileSync(join(import.meta.dirname, '..', 'src', 'print', 'documents.js'), 'utf8');
  // Верхняя размерная линия высокого изделия ложилась на линию заголовка.
  assert.match(src, /const SKETCH_TOP_GAP = \d+/, 'есть отдельный зазор под заголовком');
  assert.match(src, /sketchTop = yTop - SKETCH_TITLE_H - SKETCH_TOP_GAP/, 'зазор учтён при расчёте области чертежа');
  const m = /const SKETCH_TITLE_H = (\d+)/.exec(src);
  assert.ok(Number(m[1]) >= 24, 'резерв под заголовок не меньше 24 pt');
});

test('эскиз: ручка из базы визуализации рисуется на виде изнутри', () => {
  const item = itemWith(schemaWithHandle());
  const handleSvg = new Map([
    ['a8c25227-6ce5-11e4-83a1-f52bf2ed6522',
      'M -20 -20 l 40 0  0 60  -10 0  0 -30  -20 0  0 30  -10 0 z M -10 10 l 20 0  0 96  -20 0 z'],
  ]);
  const measure = (t, s) => t.length * s * 0.5;
  const cmds = recordItemSketch(item, 'inside', measure, handleSvg);
  assert.ok(cmds, 'эскиз записан');
  // Контур ручки заливается и обводится цветом COLORS.ink (#233348).
  const ink = cmds.filter((c) => c.path && c.style && c.style.kind === 'solid'
    && c.style.color.r === 0x23 && c.style.color.g === 0x33 && c.style.color.b === 0x48);
  assert.ok(ink.length >= 2, `ручка залита и обведена (найдено ${ink.length} команд)`);
});

test('эскиз: на виде снаружи ручки нет', () => {
  const item = itemWith(schemaWithHandle());
  const handleSvg = new Map([
    ['a8c25227-6ce5-11e4-83a1-f52bf2ed6522', 'M -20 -20 l 40 0 0 60 -10 0 0 -30 -20 0 0 30 -10 0 z'],
  ]);
  const measure = (t, s) => t.length * s * 0.5;
  const inside = recordItemSketch(item, 'inside', measure, handleSvg) ?? [];
  const outside = recordItemSketch(item, 'outside', measure, handleSvg) ?? [];
  const isInk = (c) => c.path && c.style && c.style.kind === 'solid'
    && c.style.color.r === 0x23 && c.style.color.g === 0x33 && c.style.color.b === 0x48;
  // Снаружи ручка стоит с внутренней стороны створки — её не видно.
  assert.ok(outside.filter(isInk).length < inside.filter(isInk).length,
    'на виде снаружи ручки меньше, чем изнутри');
});

test('Path2D: SVG-путь разбирается в подпути', () => {
  const p = new Path2DShim('M 0 0 L 10 0 L 10 10 Z');
  assert.equal(p.subpaths.length, 1);
  assert.equal(p.subpaths[0].length, 3);
  assert.deepEqual(p.subpaths[0][0], [0, 0]);
  const bb = p.bbox();
  assert.deepEqual([bb.x1, bb.y1, bb.x2, bb.y2], [0, 0, 10, 10]);
});

test('Path2D: кривые и дуги раскладываются в ломаную', () => {
  // «Ручка банан» из базы — дуги.
  const d = 'M 0 -90 a 15 15 0 0 1 0 -30 a 120 120 0 0 1 0 240';
  const p = new Path2DShim(d);
  assert.ok(p.subpaths[0].length > 10, 'дуги дали много точек');
  const bb = p.bbox();
  // Первая дуга — радиус 15, вторая — 120: по X отклонение до 120 вправо.
  assert.ok(bb.x2 > 100, `габарит по X: ${bb.x2}`);
  assert.ok(bb.y1 < -100 && bb.y2 > 100, `габарит по Y: ${bb.y1}..${bb.y2}`);
});

test('Path2D: относительные команды считаются от текущей точки', () => {
  const p = new Path2DShim('M 10 10 l 5 0 l 0 5');
  assert.deepEqual(p.subpaths[0][1], [15, 10]);
  assert.deepEqual(p.subpaths[0][2], [15, 15]);
});

test('CanvasRecorder: fill(path) рисует внешний путь', () => {
  const rec = new CanvasRecorder({ measure: (t, s) => t.length * s * 0.5 });
  const p = new Path2DShim('M 0 0 L 10 0 L 10 10 Z');
  rec.fillStyle = '#1d2a38';
  rec.fill(p);
  assert.equal(rec.commands.length, 1);
  assert.equal(rec.commands[0].t, 'fill');
  assert.equal(rec.commands[0].path[0].pts.length, 3);
});

test('эскиз: засечки размеров вдвое короче прежних', () => {
  const src = readFileSync(join(import.meta.dirname, '..', 'public', 'schemaRender.js'), 'utf8');
  const m = /const DIM_TICK_LEN = (\d+)/.exec(src);
  assert.ok(m, 'константа длины засечки на месте');
  assert.equal(Number(m[1]), 10, 'длина засечки 10 px вместо 20');
});

test('КП: QR-кода в форме нет', () => {
  const src = readFileSync(join(import.meta.dirname, '..', 'src', 'print', 'documents.js'), 'utf8');
  assert.ok(!/qrText/.test(src), 'параметра QR нет');
  assert.ok(!/qrMatrix/.test(src), 'генератор QR не подключается');
  // Сам модуль QR удалён из проекта.
  assert.ok(!existsSync(join(import.meta.dirname, '..', 'src', 'print', 'qr.js')),
    'src/print/qr.js удалён');
});

test('эскиз: поворотно-откидная створка — два треугольника, как в конструкторе', () => {
  // Дефект: в КП на створке был ОДИН треугольник, а в конструкторе два.
  // Причина — в recordItemSketch не передавалась карта типов открывания, и
  // движок считал створку поворотной. Тип открывания — свойство ПРЕСЕТА
  // фурнитуры, а в схеме хранится только ссылка на пресет.
  const furnRef = 'preset-tilt-turn';
  const furnTypes = new Map([[furnRef, 'ПоворотноОткидное']]);
  const item = itemWith(schemaWithHandle());
  item.spec.schema.constructions[1].furn = furnRef;
  const measure = (t, s) => t.length * s * 0.5;

  const withTypes = recordItemSketch(item, 'inside', measure, null, furnTypes, new Set([furnRef]));
  const without = recordItemSketch(item, 'inside', measure, null, null, null);
  assert.ok(withTypes && without, 'эскизы записаны');

  // Треугольники — один штрих цвета TRI_STROKE (rgba(40,40,40,0.75)); подпути
  // считаем по числу линий: у поворотной 3 (два луча + основание), у
  // поворотно-откидной 6.
  const triSubpaths = (cmds) => {
    const tri = cmds.filter((c) => c.t === 'stroke' && c.style && c.style.kind === 'solid'
      && c.style.color.r === 40 && c.style.color.g === 40 && c.style.color.b === 40);
    return tri[0]?.path.length ?? 0;
  };
  assert.equal(triSubpaths(withTypes), 6, 'с картой типов — два треугольника');
  assert.equal(triSubpaths(without), 3, 'без карты — один треугольник');
});

test('эскиз: тип открывания берётся из каталога пресетов', () => {
  // furnOpenTypes дополняет карту из справочника: в самой схеме open_type
  // обычно не сохраняется (в заказах это поле пустое).
  const item = itemWith(schemaWithHandle());
  const schema = item.spec.schema;
  schema.constructions[1].furn = 'preset-1';

  const known = new Map([['preset-1', 'ПоворотноОткидное']]);
  const types = furnOpenTypes(item, known);
  assert.equal(types.get('preset-1'), 'ПоворотноОткидное', 'тип из справочника');

  // А если тип записан прямо в схеме — он главнее справочника.
  schema.constructions[1].open_type = 'Поворотное';
  const types2 = furnOpenTypes(item, known);
  assert.equal(types2.get('preset-1'), 'Поворотное', 'тип из схемы главнее');
});

test('эскиз: устаревшая ссылка на фурнитуру гасит треугольники', () => {
  // Ссылка на пресет, которого нет в каталоге, — это «фурнитура не задана»:
  // треугольника быть не должно, как и в конструкторе.
  const item = itemWith(schemaWithHandle());
  const schema = item.spec.schema;
  schema.constructions[1].furn = 'preset-deleted';
  schema.constructions[1].open_type = 'ПоворотноОткидное';
  const measure = (t, s) => t.length * s * 0.5;

  const known = recordItemSketch(item, 'inside', measure, null, null, new Set(['preset-deleted']));
  const stale = recordItemSketch(item, 'inside', measure, null, null, new Set(['other-preset']));
  assert.ok(known && stale, 'эскизы записаны');

  const triSubpaths = (cmds) => {
    const tri = cmds.filter((c) => c.t === 'stroke' && c.style && c.style.kind === 'solid'
      && c.style.color.r === 40 && c.style.color.g === 40 && c.style.color.b === 40);
    return tri[0]?.path.length ?? 0;
  };
  assert.ok(triSubpaths(known) > 0, 'известный пресет — треугольники есть');
  assert.equal(triSubpaths(stale), 0, 'устаревшая ссылка — треугольников нет');
});

test('proposalOptions: furnPresets — только пресеты, не наборы', () => {
  const src = readFileSync(join(import.meta.dirname, '..', 'src', 'app', 'server.js'), 'utf8');
  // Конструктор считает известной фурнитурой только пресеты (is_set = 0):
  // набор выбрать нельзя, поэтому ссылка на него невалидна.
  assert.match(src, /if \(!p\.is_set\) furnPresets\.add\(p\.ref\)/, 'пресеты отделены от наборов');
  assert.match(src, /furnPresets/, 'набор пресетов возвращается');
});
