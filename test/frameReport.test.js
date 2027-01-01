/**
 * Отчёт «Чертежи рамы и створок»:
 *   • данные — элементы и материалы рамы/створок, размеры чертежей;
 *   • PDF — контурные чертежи (вектор), таблицы, перенос на страницы;
 *   • API — маршрут /api/orders/:number/frames.pdf и права доступа;
 *   • интерфейс — кнопка отчёта в карточке заказа.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  openDatabase, tx, upsertProfileSystem, upsertCatalogItem, createSpecRule,
} from '../src/store/db.js';
import { saveConstructive } from '../src/store/systems.js';
import { applyConstructiveFromDb } from '../src/store/constructive.js';
import { createItem } from '../src/store/materials.js';
import { createServer } from '../src/app/server.js';
import { createUser } from '../src/auth/auth.js';
import { createSchema, splitContour, toggleSash } from '../src/core/schemaBuilder.js';
import { PdfDocument, INK, rgbOp } from '../src/print/pdfCore.js';
import { frameReportData, renderFrameReportPdf } from '../src/print/frameReport.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEMO = JSON.parse(readFileSync(join(__dirname, '..', 'seed', 'demo-catalog.json'), 'utf8'));

/** Проверка таблицы xref по смещениям (как в test/print.test.js). */
function assertValidXref(buf) {
  const s = buf.toString('latin1');
  assert.ok(s.startsWith('%PDF-'), 'заголовок PDF');
  const m = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(s);
  assert.ok(m, 'есть startxref и %%EOF');
  const at = Number(m[1]);
  assert.equal(s.slice(at, at + 4), 'xref');
  const count = Number(/^xref\n0 (\d+)\n/.exec(s.slice(at))[1]);
  const lines = s.slice(at).split('\n');
  for (let i = 1; i < count; i += 1) {
    const off = Number(lines[2 + i - 1 + 1].slice(0, 10));
    assert.equal(s.slice(off, off + `${i} 0 obj`.length), `${i} 0 obj`, `смещение объекта ${i}`);
  }
}

/** Декодировать текстовые операторы страниц (CID → Unicode). */
function decodeOps(ops) {
  const probe = new PdfDocument();
  const inv = new Map();
  for (const [cp, cid] of probe.ctx.embedded.cpToCid) inv.set(cid, cp);
  const texts = [];
  const rotated = [];
  let rects = 0;
  let lines = 0;
  let polys = 0;
  for (const pageOps of ops) {
    for (const op of pageOps) {
      if (op.includes(' re S')) rects += 1;
      if (op.includes(' l S')) lines += 1;
      if (op.includes(' h S')) polys += 1;
      const isRotated = op.includes(' Tm ') && op.includes(' Tj ');
      for (const m of op.matchAll(/<([0-9a-f]+)> Tj/g)) {
        let out = '';
        for (let i = 0; i < m[1].length; i += 4) {
          const cp = inv.get(parseInt(m[1].slice(i, i + 4), 16));
          out += String.fromCodePoint(cp ?? 0x3f);
        }
        texts.push(out);
        if (isRotated) rotated.push(out);
      }
    }
  }
  return { text: texts.join('\n'), texts, rotated, rects, lines, polys };
}

/** Текстовые операторы с координатами и кеглем (для проверки вёрстки). */
function pageTextItems(ops) {
  const probe = new PdfDocument();
  const inv = new Map();
  for (const [cp, cid] of probe.ctx.embedded.cpToCid) inv.set(cid, cp);
  const items = [];
  const decode = (hex) => {
    let text = '';
    for (let i = 0; i < hex.length; i += 4) {
      text += String.fromCodePoint(inv.get(parseInt(hex.slice(i, i + 4), 16)) ?? 0x3f);
    }
    return text;
  };
  for (const op of ops) {
    const td = /\/F1 ([\d.]+) Tf ([-\d.]+) ([-\d.]+) Td <([0-9a-f]+)> Tj/.exec(op);
    if (td) {
      items.push({ size: Number(td[1]), x: Number(td[2]), y: Number(td[3]), text: decode(td[4]), rotated: false });
      continue;
    }
    // Повёрнутые подписи: матрица Tm, текст остаётся векторным. Для
    // выравнивания по центру после Tm идёт сдвиг `Td`, затем `Tj`.
    const tm = /\/F1 ([\d.]+) Tf [-\d.]+ [-\d.]+ [-\d.]+ [-\d.]+ ([-\d.]+) ([-\d.]+) Tm(?: [-\d.]+ [-\d.]+ Td)? <([0-9a-f]+)> Tj/.exec(op);
    if (tm) {
      items.push({ size: Number(tm[1]), x: Number(tm[2]), y: Number(tm[3]), text: decode(tm[4]), rotated: true });
    }
  }
  return items;
}

/**
 * Габариты нарисованных колец профилей в pt: каждый чертёж — 4 полигона
 * (`h S`), по ним видно фактический масштаб чертежа (pt на мм).
 */
function ringBBoxes(ops) {
  const polys = [];
  for (const op of ops) {
    if (!op.includes(' h S')) continue;
    const pts = [...op.matchAll(/([-\d.]+) ([-\d.]+) [ml]/g)]
      .map((m) => [Number(m[1]), Number(m[2])]);
    if (pts.length >= 3) polys.push(pts);
  }
  const boxes = [];
  for (let i = 0; i + 3 < polys.length; i += 4) {
    const pts = [...polys[i], ...polys[i + 1], ...polys[i + 2], ...polys[i + 3]];
    boxes.push({
      minX: Math.min(...pts.map((p) => p[0])), maxX: Math.max(...pts.map((p) => p[0])),
      minY: Math.min(...pts.map((p) => p[1])), maxY: Math.max(...pts.map((p) => p[1])),
    });
  }
  return boxes;
}

/** Проверить, что все чертежи изделия напечатаны в одном масштабе. */
function assertSameScale(blocks, boxes) {
  assert.equal(boxes.length, blocks.length, 'по кольцу профилей на каждый чертёж');
  const scales = blocks.map((b, i) => {
    const wMm = b.drawing.outer.x2 - b.drawing.outer.x1;
    const hMm = b.drawing.outer.y2 - b.drawing.outer.y1;
    return {
      sx: (boxes[i].maxX - boxes[i].minX) / wMm,
      sy: (boxes[i].maxY - boxes[i].minY) / hMm,
    };
  });
  for (const [i, s] of scales.entries()) {
    assert.ok(Math.abs(s.sx - s.sy) < 0.005,
      `${blocks[i].title}: масштаб по X и Y совпадает (${s.sx.toFixed(4)} / ${s.sy.toFixed(4)})`);
    assert.ok(Math.abs(s.sx - scales[0].sx) < 0.005
      && Math.abs(s.sy - scales[0].sy) < 0.005,
    `${blocks[i].title}: масштаб ${s.sx.toFixed(4)} совпадает с рамным ${scales[0].sx.toFixed(4)}`);
  }
  return scales[0].sx;
}

/** База: настройки конфигурации, материалы с legacy_ref и правила спецификаций. */
function dbWithMaterials(extraConstructive = {}) {
  const db = openDatabase(':memory:');
  saveConstructive(db, 'oda-13-30', {
    values: { frame: 66, sash: 81, impost: 80, shtapik: 20, ...extraConstructive },
  });
  // Ширины профилей нужны уже при построении схемы (splitContour режет
  // полость с учётом ширины импоста), поэтому применяем настройки сразу.
  applyConstructiveFromDb(db, undefined, 'oda-13-30');
  const mk = (data) => {
    const r = createItem(db, { group_id: 'mg-profiles', ...data });
    assert.equal(r.ok, true, r.error);
    return r.item;
  };
  const frameMat = mk({ name: 'Профиль рамы тест', code: 'T-FR', unit: 'mp', legacy_ref: 'frame' });
  const sashMat = mk({ name: 'Профиль створки тест', code: 'T-SA', unit: 'mp', legacy_ref: 'sash' });
  const impostMat = mk({ name: 'Импост тест', code: 'T-IM', unit: 'mp', legacy_ref: 'mullion' });
  const shtapikMat = mk({ name: 'Штапик тест', code: 'T-BE', unit: 'mp', legacy_ref: 'bead' });
  const sealFrame = mk({ name: 'Уплотнитель рамы тест', code: 'T-SF', unit: 'mp' });
  const screwFrame = mk({ name: 'Саморез рамы тест', code: 'T-KF', unit: 'pcs' });
  const sealSash = mk({ name: 'Уплотнитель створки тест', code: 'T-SS', unit: 'mp' });
  const screwSash = mk({ name: 'Саморез створки тест', code: 'T-KS', unit: 'pcs' });
  const sealImpost = mk({ name: 'Уплотнитель импоста тест', code: 'T-SI', unit: 'mp' });

  const rule = (elmType, nom, material, extra) => createSpecRule(db, {
    elmType, nom, systemId: 'oda-13-30', materialId: material.id,
    name: material.name, unit: material.unit, ...extra,
  });
  rule('Рама', 'frame', sealFrame, { rule: 'length', factor: 1 });
  rule('Рама', 'frame', screwFrame, { rule: 'count', factor: 4 });
  rule('Импост', 'mullion', sealImpost, { rule: 'length', factor: 1 });
  rule('Створка', 'sash', sealSash, { rule: 'length', factor: 1 });
  rule('Створка', 'sash', screwSash, { rule: 'count', factor: 2 });

  return {
    db, frameMat, sashMat, impostMat, shtapikMat,
    sealFrame, screwFrame, sealSash, screwSash, sealImpost,
  };
}

/** Схема 1400×1400: створка слева, импост 80 в середине, глухая часть справа. */
function oneSashSchema() {
  const schema = createSchema(1400, 1400);
  schema.defaultMaterials = {
    frame: 'frame', sash: 'sash', mullion: 'mullion', shtapik: 'bead', glazing: 'std-2',
  };
  splitContour(schema, 1, 'v', 700);
  toggleSash(schema, 2);
  return schema;
}

/**
 * Одиночная створка без отдельного контура рамы: в схеме одна конструкция
 * с kind = 5 (как в реальном заказе OP-000081). Движок всё равно строит
 * профили рамы в том же контуре cnstr, что и створку.
 */
function singleSashOnlySchema() {
  const schema = createSchema(1400, 1400);
  schema.defaultMaterials = {
    frame: 'frame', sash: 'sash', mullion: 'mullion', shtapik: 'bead', glazing: 'std-2',
  };
  schema.constructions[0].kind = 5;
  return schema;
}

function testOrder(schema, extra = {}) {
  return {
    id: 1,
    number: 'OP-TEST-1',
    customer: 'ООО «Тест»',
    createdAt: '2026-01-01T00:00:00.000Z',
    items: [{
      id: 1, name: 'Окно тест', width: 1400, height: 1400, quantity: 2,
      spec: { system: 'oda-13-30', schema },
    }],
    ...extra,
  };
}

test('данные отчёта: элементы и материалы рамы и створки разделены', () => {
  const { db, sealFrame, screwFrame, sealSash, screwSash, sealImpost } = dbWithMaterials();
  try {
    const schema = oneSashSchema();
    const data = frameReportData(testOrder(schema), { db });

    assert.equal(data.order.number, 'OP-TEST-1');
    assert.equal(data.items.length, 1);
    const item = data.items[0];
    assert.equal(item.index, 1);
    assert.equal(item.name, 'Окно тест');
    assert.equal(item.width, 1400);
    assert.equal(item.height, 1400);
    assert.equal(item.quantity, 2);
    assert.equal(item.systemName, 'ОДА 13/30');

    // ─── Рама ───
    const frame = item.frame;
    assert.ok(frame, 'блок рамы есть');
    assert.equal(frame.title, 'Рама');
    assert.match(frame.subtitle, /габарит 1400 × 1400 мм/);
    assert.match(frame.subtitle, /проём 1268 × 1268 мм/);
    assert.match(frame.subtitle, /импостов: 1/);
    assert.equal(frame.drawing.kind, 'frame');
    assert.deepEqual(frame.drawing.outer, { x1: 0, y1: 0, x2: 1400, y2: 1400 });
    assert.deepEqual(frame.drawing.inner, { x1: 66, y1: 66, x2: 1334, y2: 1334 });
    assert.deepEqual(frame.drawing.widths, { left: 66, top: 66, right: 66, bottom: 66 });
    assert.equal(frame.drawing.joint, 0, 'прямой угол правый (по умолчанию)');
    assert.equal(frame.drawing.jointLabel, 'Прямой угол правый');
    assert.equal(frame.drawing.imposts.length, 1);
    assert.deepEqual(frame.drawing.imposts[0], {
      dir: 'v', pos: 700, width: 80, a: 66, b: 1334,
    });

    const rowOf = (block, name, lengthMm) => block.elementRows
      .find((r) => r.name === name && (lengthMm == null || r.lengthMm === String(lengthMm)));
    const prof = rowOf(frame, 'Профиль рамы тест', 1400);
    assert.deepEqual(prof, {
      name: 'Профиль рамы тест', qty: '4', unit: 'шт', lengthMm: '1400',
      totalM: '5.600', note: 'лев, верх, прав, низ',
    });
    const imp = rowOf(frame, 'Импост тест', 1268);
    assert.equal(imp.qty, '1');
    assert.equal(imp.totalM, '1.268');
    assert.equal(imp.note, 'вертикальный: 700 мм от левого края');
    assert.deepEqual(rowOf(frame, 'Штапик тест', 594), {
      name: 'Штапик тест', qty: '2', unit: 'шт', lengthMm: '594',
      totalM: '1.188', note: 'низ, верх',
    });
    const shRight = rowOf(frame, 'Штапик тест', 1268);
    assert.equal(shRight.qty, '2');
    assert.equal(shRight.note, 'прав, импост прав');

    // Материалы рамы: из спецификаций её элементов (рама + импост),
    // в том числе материал правила «Импост».
    const matOf = (block, name) => block.materialRows.find((r) => r.name === name);
    assert.deepEqual(matOf(frame, 'Уплотнитель рамы тест'), {
      name: 'Уплотнитель рамы тест', qty: '5.6', unit: 'м.п.',
      lengthMm: '', totalM: '5.600', note: '',
    });
    assert.equal(matOf(frame, 'Саморез рамы тест').qty, '16');
    assert.equal(matOf(frame, 'Саморез рамы тест').totalM, '');
    assert.equal(matOf(frame, 'Уплотнитель импоста тест').qty, '1.268');
    assert.equal(matOf(frame, 'Уплотнитель импоста тест').totalM, '1.268');
    assert.equal(matOf(frame, 'Уплотнитель створки тест'), undefined, 'материал створки не в раме');
    assert.equal(matOf(frame, 'Саморез створки тест'), undefined);

    // Разделы таблицы идут в нужном порядке: элементы, затем материалы.
    assert.deepEqual(frame.rows[0], { type: 'section', title: 'Элементы' });
    const fSec = frame.rows.findIndex((r) => r.type === 'section' && r.title === 'Материалы из спецификации элементов');
    assert.ok(fSec > 0, 'раздел материалов рамы есть');
    assert.equal(frame.rows.filter((r) => r.type === 'section').length, 2);
    assert.ok(frame.rows.slice(fSec + 1).every((r) => r.type === 'row'), 'после раздела — строки материалов');
    assert.equal(frame.rows.length, 1 + frame.elementRows.length + 1 + frame.materialRows.length);

    // ─── Створка ───
    assert.equal(item.sashes.length, 1);
    const sash = item.sashes[0];
    assert.equal(sash.title, 'Створка');
    assert.match(sash.subtitle, /габарит 538 × 1212 мм · 1 шт/);
    assert.equal(sash.count, 1);
    assert.doesNotMatch(sash.subtitle, /стекло|проём/, 'размеры заполнения у створки не печатаются');
    assert.equal(sash.drawing.kind, 'sash');
    assert.deepEqual(sash.drawing.outer, { x1: 94, y1: 94, x2: 632, y2: 1306 });
    assert.deepEqual(sash.drawing.widths, { left: 81, top: 81, right: 81, bottom: 81 });
    assert.equal(sash.drawing.joint, 0);
    assert.equal(sash.drawing.jointLabel, 'Прямой угол правый');
    assert.equal(sash.drawing.glasses.length, 1);
    assert.deepEqual(sash.drawing.glasses[0], { x1: 203, y1: 203, x2: 523, y2: 1197 });
    assert.equal(sash.drawing.inner, null);

    assert.deepEqual(rowOf(sash, 'Профиль створки тест', 1212), {
      name: 'Профиль створки тест', qty: '2', unit: 'шт', lengthMm: '1212',
      totalM: '2.424', note: 'лев, прав',
    });
    assert.deepEqual(rowOf(sash, 'Профиль створки тест', 538), {
      name: 'Профиль створки тест', qty: '2', unit: 'шт', lengthMm: '538',
      totalM: '1.076', note: 'верх, низ',
    });

    // Материалы створки — только её собственные: профиль створки в её
    // спецификации элементов, без рамы и импоста.
    assert.deepEqual(matOf(sash, 'Уплотнитель створки тест'), {
      name: 'Уплотнитель створки тест', qty: '3.5', unit: 'м.п.',
      lengthMm: '', totalM: '3.500', note: '',
    });
    assert.equal(matOf(sash, 'Саморез створки тест').qty, '8');
    assert.equal(matOf(sash, 'Уплотнитель рамы тест'), undefined, 'материал рамы не в створке');
    assert.equal(matOf(sash, 'Уплотнитель импоста тест'), undefined);
    const sSec = sash.rows.findIndex((r) => r.type === 'section' && r.title === 'Материалы из спецификации элементов');
    assert.ok(sSec > 0, 'раздел материалов створки есть');
    assert.equal(sash.rows.filter((r) => r.type === 'section').length, 2);

    // ─── Чертежи рядом и единая спецификация изделия ───
    assert.deepEqual(item.blocks.map((b) => b.title), ['Рама', 'Створка']);
    assert.equal(item.blocks[0], item.frame);
    assert.equal(item.blocks[1], item.sashes[0]);
    const sections = item.specRows.filter((r) => r.type === 'section').map((r) => r.title);
    assert.deepEqual(sections, ['Элементы', 'Материалы из спецификации элементов']);
    assert.equal(item.specRows.length,
      frame.elementRows.length + frame.materialRows.length
      + sash.elementRows.length + sash.materialRows.length + 2);
    const dataRows = item.specRows.filter((r) => r.type === 'row');
    assert.equal(dataRows.filter((r) => r.detail === 'Рама').length,
      frame.elementRows.length + frame.materialRows.length);
    assert.equal(dataRows.filter((r) => r.detail === 'Створка').length,
      sash.elementRows.length + sash.materialRows.length);
  } finally {
    db.close();
  }
});

test('данные отчёта и PDF: одинаковые створки показываются одной, количество — в заголовке', () => {
  const { db } = dbWithMaterials();
  try {
    const schema = createSchema(1400, 1400);
    schema.defaultMaterials = {
      frame: 'frame', sash: 'sash', mullion: 'mullion', shtapik: 'bead', glazing: 'std-2',
    };
    splitContour(schema, 1, 'v', 700);
    toggleSash(schema, 2);
    toggleSash(schema, 3);
    const data = frameReportData(testOrder(schema), { db });
    const item = data.items[0];
    // Две одинаковые створки → один чертёж, в заголовке общее количество.
    assert.equal(item.sashes.length, 1, 'одинаковые створки объединены в один блок');
    const sash = item.sashes[0];
    assert.equal(sash.count, 2);
    assert.equal(sash.title, 'Створка 1');
    assert.match(sash.subtitle, /габарит 538 × 1212 мм · 2 шт/);
    assert.match(sash.shortSubtitle, /^538 × 1212 мм · 2 шт$/);
    assert.deepEqual(item.blocks.map((b) => b.title), ['Рама', 'Створка 1']);

    // Количества и метраж пересчитаны на обе створки.
    const profs = sash.elementRows.filter((r) => r.name === 'Профиль створки тест');
    assert.ok(profs.length >= 2, 'вертикальные и горизонтальные профили створки');
    for (const r of profs) {
      assert.equal(r.qty, '4', '2 шт на створку × 2 одинаковые створки');
      assert.equal(r.totalM, ((Number(r.lengthMm) * 4) / 1000).toFixed(3));
    }
    const seal = sash.materialRows.find((r) => r.name === 'Уплотнитель створки тест');
    assert.ok(seal);
    assert.equal(seal.totalM, Number(seal.qty).toFixed(3));

    const secs = item.specRows.filter((r) => r.type === 'section').map((r) => r.title);
    assert.deepEqual(secs, ['Элементы', 'Материалы из спецификации элементов']);
    const details = item.specRows.filter((r) => r.type === 'row').map((r) => r.detail);
    assert.ok(details.includes('Створка 1'), 'номера створок в колонке «Деталь»');
    assert.ok(!details.includes('Створка 2'), 'вторая одинаковая створка не повторяется');
    assert.equal(details.filter((d) => d === 'Створка 1').length,
      sash.elementRows.length + sash.materialRows.length,
      'элементы и материалы одной створки (умножены на количество); накладки сюда не входят');

    const { buffer, pages, ops } = renderFrameReportPdf(testOrder(schema), { db, data });
    assertValidXref(buffer);
    assert.equal(pages, 1, 'изделие целиком на одной странице');
    const { text, polys } = decodeOps(ops);
    assert.ok(polys >= 8, `рама и одна створка нарисованы (h S: ${polys})`);
    const p1 = decodeOps([ops[0]]).text;
    assert.ok(p1.includes('Створка 1'), 'чертёж створки на странице');
    assert.ok(!p1.includes('Створка 2'), 'одинаковая створка не дублируется');
    assert.ok(p1.includes('габарит 538 × 1212 мм · 2 шт'), 'количество в заголовке створки');
    assert.ok(text.includes('Элементы') && text.includes('Материалы из спецификации элементов'));
    assert.ok(!text.includes('стекло'), 'размеров заполнения у створок нет');
  } finally {
    db.close();
  }
});

test('PDF отчёта: рама и створка на одной странице, спецификация объединена', () => {
  const { db } = dbWithMaterials();
  try {
    const order = testOrder(oneSashSchema());
    const { buffer, pages, ops } = renderFrameReportPdf(order, { db });
    assertValidXref(buffer);
    assert.equal(pages, ops.length, 'число страниц совпадает с операторами');
    assert.equal(pages, 1, 'одно изделие — ровно одна страница');

    const { text, rotated, rects, lines, polys } = decodeOps(ops);
    // Кольца профилей — 4 полигона на раму и 4 на створку (с контурами и
    // линиями стыков в углах); импост и стекло — прямоугольники (re S).
    assert.ok(polys >= 8, `кольца профилей со стыками нарисованы (h S: ${polys})`);
    assert.ok(rects >= 2, `импост и стекло нарисованы (re S: ${rects})`);
    assert.ok(lines >= 10, `размерные линии нарисованы (l S: ${lines})`);

    // Оба чертежа — в одном ряду на странице изделия.
    const p1 = text;
    for (const s of [
      'Окно тест',
      'Заказ OP-TEST-1',
      'Позиция 1 из 1',
      'Позиция № 1',
      'Рама',
      'Створка',
      'габарит 1400 × 1400 мм',
      'габарит 538 × 1212 мм',
      'Элементы',
      'Материалы из спецификации элементов',
      'Профиль рамы тест',
      'Профиль створки тест',
      'Импост тест',
      'Штапик тест',
      'Уплотнитель рамы тест',
      'Уплотнитель створки тест',
      'Уплотнитель импоста тест',
      '700',
    ]) {
      assert.ok(p1.includes(s), `на первой странице есть «${s}»`);
    }

    // Единая спецификация: два раздела, элементы раньше материалов.
    const iEl = text.indexOf('Элементы');
    const iMat = text.indexOf('Материалы из спецификации элементов');
    assert.ok(iEl >= 0 && iMat > iEl, 'сначала элементы, затем материалы');
    assert.ok(p1.includes('Деталь') || p1.includes('ДЕТАЛЬ'), 'колонка «Деталь» есть');

    // У створки размеры заполнения не печатаются.
    assert.ok(!text.includes('стекло'), 'нет подписи «стекло»');
    assert.ok(!text.includes('320 × 994'), 'нет размера заполнения створки');
    assert.ok(!text.includes('Соединение углов'), 'подпись о соединении углов не печатается');
    assert.ok(!text.includes('Контурные чертежи'), 'подпись в нижнем колонтитуле убрана');
    assert.ok(!text.includes('Чертежи рамы и створок'), 'названия отчёта на странице нет');
    assert.ok(!text.includes('undefined'), 'в тексте нет undefined');
    assert.ok(!text.includes('NaN'), 'в тексте нет NaN');

    // Вертикальные размеры повёрнуты на 90° против часовой стрелки:
    // высота рамы 1400 и высота створки 1212 — в числе повёрнутых подписей.
    assert.ok(rotated.includes('1400'), 'высота рамы 1400 повёрнута');
    assert.ok(rotated.includes('1212'), 'высота створки 1212 повёрнута');
    // Матрица поворота Tm для +90° (против часовой): [0 1 -1 0].
    const rotOp = ops.flat().find((op) => op.includes(' Tm ') && op.includes(' Tj ')
      && /0 1\.000000 -1\.000000 0/.test(op));
    assert.ok(rotOp, 'вертикальная подпись выводится матрицей поворота 90° CCW');

    assert.ok(text.includes('Стр. 1 из 1'), 'колонтитул с номером страницы');
  } finally {
    db.close();
  }
});

test('PDF отчёта: каждое изделие начинается и заканчивается на своей странице', () => {
  const { db } = dbWithMaterials();
  try {
    const item = testOrder(oneSashSchema()).items[0];
    const order = {
      id: 2, number: 'OP-TEST-2', customer: 'ООО «Тест»', createdAt: '2026-01-01T00:00:00.000Z',
      items: [
        { ...item, id: 1, name: 'Окно тест 1' },
        { ...item, id: 2, name: 'Окно тест 2' },
      ],
    };
    const { buffer, pages, ops } = renderFrameReportPdf(order, { db });
    assertValidXref(buffer);
    assert.equal(pages, 2, 'две позиции — две страницы, по одной на изделие');
    const pageTexts = ops.map((p) => decodeOps([p]).text);
    assert.ok(pageTexts[0].includes('Окно тест 1'), 'название изделия — в шапке страницы');
    assert.ok(pageTexts[0].includes('Позиция № 1'));
    assert.ok(pageTexts[0].includes('Позиция 1 из 2'));
    assert.ok(!pageTexts[0].includes('Позиция № 2'), 'второе изделие не начинается на чужой странице');
    assert.ok(pageTexts[1].includes('Окно тест 2'));
    assert.ok(pageTexts[1].includes('Позиция № 2'));
    assert.ok(pageTexts[1].includes('Позиция 2 из 2'));
    assert.ok(!pageTexts[1].includes('Позиция № 1'), 'первое изделие не продолжается на следующей');
    for (const [t, name] of [[pageTexts[0], 'Окно тест 1'], [pageTexts[1], 'Окно тест 2']]) {
      assert.ok(t.includes(name), 'название изделия — в шапке страницы');
      assert.ok(t.includes('Элементы') && t.includes('Материалы из спецификации элементов'));
      assert.ok(!t.includes('продолжение'), 'разрывов изделия между страницами нет');
    }
  } finally {
    db.close();
  }
});

test('PDF отчёта: длинная спецификация с двумя створками помещается на одну страницу', () => {
  const { db } = dbWithMaterials();
  try {
    const schema = createSchema(1400, 1400);
    schema.defaultMaterials = {
      frame: 'frame', sash: 'sash', mullion: 'mullion', shtapik: 'bead', glazing: 'std-2',
    };
    splitContour(schema, 1, 'v', 700);
    toggleSash(schema, 2);
    toggleSash(schema, 3);
    const order = testOrder(schema);
    // Добиваем спецификацию до 55 строк (как у самого длинного изделия в
    // рабочей базе) материалами рамы: по строке на материал.
    const baseRows = frameReportData(order, { db }).items[0].specRows.length;
    const extra = Math.max(0, 55 - baseRows);
    const ins = db.prepare(`INSERT INTO mat_items
      (id, code, name, group_id, unit, price_cents, price_unit, is_active)
      VALUES (?,?,?,?,?,?,?,1)`);
    for (let i = 0; i < extra; i += 1) {
      const n = String(i + 1).padStart(2, '0');
      ins.run(`dense-mat-${i}`, `DM-${n}`, `Материал рамы ${n}`, 'mg-fasteners', 'pcs', 100, null);
      createSpecRule(db, {
        elmType: 'Рама', nom: 'frame', systemId: 'oda-13-30',
        materialId: `dense-mat-${i}`, name: `Материал рамы ${n}`, unit: 'pcs',
        rule: 'count', factor: 1,
      });
    }
    const data = frameReportData(order, { db });
    const item = data.items[0];
    assert.ok(item.specRows.length >= 55, `строк в спецификации: ${item.specRows.length}`);

    const { buffer, pages, ops } = renderFrameReportPdf(order, { db, data });
    assertValidXref(buffer);
    assert.equal(pages, 1, 'изделие с длинной спецификацией всё равно на одной странице');
    const { text } = decodeOps(ops);
    assert.ok(text.includes(`Материал рамы ${String(extra).padStart(2, '0')}`), 'все материалы напечатаны');
    assert.ok(text.includes('Створка 1'), 'створка подписана');
    assert.ok(text.includes('· 2 шт'), 'количество одинаковых створок в заголовке');
    assert.ok(!text.includes('Створка 2'), 'одинаковые створки не дублируются');
    assert.ok(text.includes('Стр. 1 из 1'));

    // Ни одна строка таблицы не заходит в колонтитул: самый нижний текст
    // (кроме номера страницы на y=22) должен находиться выше BOTTOM (34 pt).
    const baselines = ops[0].filter((op) => op.includes(' Tj ')).map((op) => {
      const tm = / [-\d.]+ [-\d.]+ [-\d.]+ [-\d.]+ ([-\d.]+) ([-\d.]+) Tm /.exec(op);
      if (tm) return Number(tm[2]);
      const td = / ([-\d.]+) ([-\d.]+) Td /.exec(op);
      return td ? Number(td[2]) : null;
    }).filter((v) => v != null);
    const lowest = Math.min(...baselines.filter((y) => Math.abs(y - 22) > 0.01));
    assert.ok(lowest >= 34, `нижняя строка таблицы выше колонтитула (y=${lowest.toFixed(1)})`);
  } finally {
    db.close();
  }
});

test('соединение углов: стыки рамы и створки берутся из настроек системы', () => {
  // Рама — на ус 45°, створка — прямой угол с длинными вертикальными деталями.
  const { db } = dbWithMaterials({ cornerJointFrame: 2, cornerJointSash: 1 });
  try {
    const order = testOrder(oneSashSchema());
    const data = frameReportData(order, { db });
    const item = data.items[0];
    assert.equal(item.frame.drawing.joint, 2);
    assert.equal(item.frame.drawing.jointLabel, '45°');
    assert.equal(item.sashes[0].drawing.joint, 1);
    assert.equal(item.sashes[0].drawing.jointLabel, 'Прямой угол левый');

    const { buffer, ops } = renderFrameReportPdf(order, { db, data });
    assertValidXref(buffer);
    const { text, polys } = decodeOps(ops);
    assert.ok(polys >= 8, 'на каждом кольце по 4 полигона со стыками');
    assert.ok(!text.includes('Соединение углов'),
      'тип стыка виден на чертежах, отдельной подписи нет');
  } finally {
    db.close();
  }
});

test('PDF отчёта: одиночная створка без контура рамы — рама рисуется и попадает в спецификацию', () => {
  // Регрессия OP-000081: в схеме один контур kind 5 (створка), но движок
  // строит и профили рамы в том же контуре cnstr. Раньше они отбрасывались,
  // и вместо чертежа рамы печаталось «Чертёж недоступен».
  const { db } = dbWithMaterials();
  try {
    const schema = singleSashOnlySchema();
    const order = testOrder(schema);
    const data = frameReportData(order, { db });
    const item = data.items[0];
    assert.deepEqual(item.blocks.map((b) => b.title), ['Рама', 'Створка']);
    assert.ok(item.frame, 'блок рамы есть');
    assert.ok(item.frame.drawing, 'у рамы есть чертёж');
    assert.equal(item.frame.drawing.kind, 'frame');
    assert.deepEqual(item.frame.drawing.outer, { x1: 0, y1: 0, x2: 1400, y2: 1400 });
    assert.ok(item.frame.elementRows.some((r) => r.name === 'Профиль рамы тест'
      && r.qty === '4' && r.lengthMm === '1400'),
    'профили рамы попали в спецификацию рамы');
    assert.ok(item.frame.materialRows.some((r) => r.name === 'Уплотнитель рамы тест'),
      'материалы рамы посчитаны по её профилям');
    assert.ok(item.sashes[0].drawing, 'створка нарисована');

    const { buffer, pages, ops } = renderFrameReportPdf(order, { db, data });
    assertValidXref(buffer);
    assert.equal(pages, 1, 'изделие на одной странице');
    const { text, polys } = decodeOps(ops);
    assert.ok(!text.includes('Чертёж недоступен'), 'заглушки вместо чертежа рамы нет');
    assert.ok(polys >= 8, `нарисованы кольца рамы и створки (h S: ${polys})`);
    assert.ok(text.includes('Профиль рамы тест'), 'строка профиля рамы в PDF');
  } finally {
    db.close();
  }
});

test('PDF отчёта: заголовки чертежей не налезают на разделительную линию', () => {
  const { db } = dbWithMaterials();
  try {
    const { buffer, ops } = renderFrameReportPdf(testOrder(oneSashSchema()), { db });
    assertValidXref(buffer);
    // Тонкая (0.7 pt) линия под заголовком позиции на всю ширину страницы.
    const lineOp = ops[0].find((op) => /^0\.7 w .* 40\.00 ([-\d.]+) m 555\.28 \1 l S$/.test(op));
    assert.ok(lineOp, 'разделительная линия под заголовком позиции найдена');
    const lineY = Number(/ 40\.00 ([-\d.]+) m /.exec(lineOp)[1]);
    const titles = pageTextItems(ops[0])
      .filter((t) => t.size === 10 && (t.text === 'Рама' || t.text === 'Створка'));
    assert.deepEqual(titles.map((t) => t.text).sort(), ['Рама', 'Створка'], 'заголовки обоих чертежей');
    for (const t of titles) {
      // У 10-пт шрифта верх заглавных букв поднимается над базовой линией
      // примерно на 7 pt. Между линией и заголовком должен остаться зазор.
      const top = t.y + 7.2;
      assert.ok(top <= lineY - 3,
        `«${t.text}» не налезает на линию: зазор ${(lineY - top).toFixed(1)} pt`);
    }
  } finally {
    db.close();
  }
});

test('PDF отчёта: чертежи выровнены по низу, между рамой и створкой запас, размеры одного кегля', () => {
  const { db } = dbWithMaterials();
  try {
    const order = testOrder(oneSashSchema());
    const data = frameReportData(order, { db });
    const item = data.items[0];
    const { buffer, ops } = renderFrameReportPdf(order, { db, data });
    assertValidXref(buffer);
    // Рама 1400 × 1400 и створка 538 × 1212: высоты разные, но низ наружных
    // контуров должен лежать на одной линии — по низу рамы.
    const boxes = ringBBoxes(ops[0]);
    assert.equal(boxes.length, 2, 'рама и створка');
    assert.ok(Math.abs(boxes[0].minY - boxes[1].minY) < 0.05,
      `низ рамы и створки на одной линии (${boxes[0].minY.toFixed(2)} / ${boxes[1].minY.toFixed(2)})`);
    assert.ok(boxes[0].maxY > boxes[1].maxY + 1, 'рама выше створки');
    const gap = boxes[1].minX - boxes[0].maxX;
    assert.ok(gap >= 28, `между рамой и створкой есть свободное место (${gap.toFixed(1)} pt)`);

    // Все размерные подписи над таблицей — габариты и цепочки импостов,
    // горизонтальные и повёрнутые — одного кегля (8 pt).
    const tableLine = ops[0].find((op) => /^0\.7 w .* 52\.00 ([-\d.]+) m 543\.28 \1 l S$/.test(op));
    assert.ok(tableLine, 'линия шапки таблицы найдена');
    const tableY = Number(/ 52\.00 ([-\d.]+) m /.exec(tableLine)[1]);
    const dims = pageTextItems(ops[0]).filter((t) => /^\d+$/.test(t.text) && t.y > tableY);
    assert.ok(dims.length >= 6, `размерных подписей: ${dims.length}`);
    assert.deepEqual([...new Set(dims.map((t) => t.size))], [8],
      'все размерные подписи одного кегля');
    assert.ok(dims.some((t) => t.rotated), 'вертикальные размеры повёрнуты');
  } finally {
    db.close();
  }
});

test('PDF отчёта: подписи габарита и цепочки импостов слева не налезают друг на друга', () => {
  const { db } = dbWithMaterials();
  try {
    // Рама с вертикальным и горизонтальным импостами: слева одновременно
    // есть габаритная высота (2500) и цепочка (848 + 1652).
    const schema = createSchema(2000, 2500);
    schema.defaultMaterials = {
      frame: 'frame', sash: 'sash', mullion: 'mullion', shtapik: 'bead', glazing: 'std-2',
    };
    splitContour(schema, 1, 'v', 703);
    splitContour(schema, 2, 'h', 1652);
    const order = testOrder(schema);
    const data = frameReportData(order, { db });
    const item = data.items[0];
    assert.equal(item.blocks.length, 1, 'только рама');
    assert.ok(item.frame.drawing.imposts.some((i) => i.dir === 'v'));
    assert.ok(item.frame.drawing.imposts.some((i) => i.dir === 'h'));

    const { buffer, ops } = renderFrameReportPdf(order, { db, data });
    assertValidXref(buffer);
    const dims = pageTextItems(ops[0]).filter((t) => t.rotated && /^\d+$/.test(t.text));
    const overall = dims.find((t) => t.text === '2500');
    const chain = dims.filter((t) => t.text === '1652' || t.text === '848');
    assert.ok(overall, 'габаритная высота 2500 повёрнута');
    assert.equal(chain.length, 2, 'цепочка 848 и 1652 повёрнута');
    assert.deepEqual([...new Set(dims.map((t) => t.size))], [8], 'все подписи слева — 8 pt');
    assert.ok(overall.x < chain[0].x, 'габаритная линия снаружи, цепочка ближе к раме');
    const dx = chain[0].x - overall.x;
    assert.ok(dx >= 14,
      `подписи габарита и цепочки разнесены по горизонтали (${dx.toFixed(1)} pt)`);
    assert.ok(Math.abs(chain[0].x - chain[1].x) < 0.01, 'подписи цепочки на одной линии');
  } finally {
    db.close();
  }
});

test('PDF отчёта: цветной вариант заливает профили указанным цветом изнутри', () => {
  const { db } = dbWithMaterials();
  try {
    const order = testOrder(oneSashSchema());
    order.items[0].spec.colors = {
      outside: { ref: 'ral', hex: '#908270', name: 'RAL 1035' },
      inside: { ref: 'sik', hex: '#3C3534', name: 'Темно-коричневый', texture: '' },
    };
    const data = frameReportData(order, { db });
    const item = data.items[0];
    assert.deepEqual(item.profileColor,
      { hex: '#3C3534', name: 'Темно-коричневый', specified: true });
    assert.equal(item.palette.wood, '#3C3534');
    assert.equal(item.palette.alu, '#908270', 'цвет накладок снаружи тоже разобран');

    const bw = renderFrameReportPdf(order, { db });
    const col = renderFrameReportPdf(order, { db, colored: true });
    assertValidXref(col.buffer);
    assert.equal(col.pages, 1, 'цветной вариант тоже на одной странице');
    const bwText = decodeOps(bw.ops).text;
    const colText = decodeOps(col.ops).text;
    assert.ok(bwText.includes('Окно тест') && !bwText.includes('в цвете'));
    assert.ok(colText.includes('Окно тест'), 'название изделия — в шапке страницы');
    // Образец цвета и название — в строке позиции; hex не печатаем,
    // сам цвет виден в образце.
    assert.ok(colText.includes('Темно-коричневый'), 'название цвета в строке позиции');
    assert.ok(!colText.includes('#3C3534'), 'hex не печатается в названии');
    assert.ok(!colText.includes('Цвет профилей (изнутри)'), 'отдельной строки легенды больше нет');
    assert.ok(!bwText.includes('Темно-коричневый') && !bwText.includes('#3C3534'),
      'в обычном варианте цвета нет');

    // Кольца профилей (4 полигона рамы + 4 створки) залиты цветом #3C3534.
    const rgb = rgbOp('#3C3534');
    const ringFills = col.ops[0].filter((op) => op.includes(`${rgb} rg`) && op.endsWith(' h f'));
    assert.equal(ringFills.length, 8, 'залиты кольца рамы и створки');
    // Прямоугольные заливки (re f): образец цвета в шапке и импосты.
    const rectFills = col.ops[0].filter((op) => op.includes(`${rgb} rg`) && op.endsWith(' re f'));
    assert.ok(rectFills.length >= 1, 'есть прямоугольные заливки (образец цвета, импост)');
    // Образец цвета стоит в шапке — высоко на странице, а не под чертежами.
    const headerY = rectFills.map((op) => Number(/ ([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re f$/.exec(op)?.[2]))
      .filter((y) => Number.isFinite(y));
    assert.ok(headerY.some((y) => y > 600), 'образец цвета — в шапке позиции');
    // Обводка контура чёрная (INK.ink) при любом цвете заливки:
    // светлой обводки на тёмной заливке больше нет.
    const inkStroke = rgbOp(INK.ink);
    assert.ok(col.ops[0].some((op) => op.includes(`${inkStroke} RG`) && op.endsWith(' h S')),
      'стыки на тёмной заливке обведены чёрным контуром');
    assert.ok(!col.ops[0].some((op) => op.includes('1.0000 1.0000 1.0000 RG') && op.endsWith(' h S')),
      'светлой обводки контуров не осталось');
    // В обычном (ч/б) варианте цветных заливок нет.
    assert.ok(!bw.ops[0].some((op) => op.includes(`${rgb} rg`)
      && (op.endsWith(' h f') || op.endsWith(' re f'))));

    // Цвет не задан — заливка цветом по умолчанию, и это написано в легенде.
    const def = renderFrameReportPdf(testOrder(oneSashSchema()), { db, colored: true });
    assert.ok(decodeOps(def.ops).text
      .includes('#8B6B47 (не задан'), 'в шапке помечено, что цвет не задан');
  } finally {
    db.close();
  }
});

test('PDF отчёта: вариант накладок заливает алюминиевые накладки цветом RAL', () => {
  // У накладки своё правило угла; в реальных заказах с накладками стык —
  // 45° (на ус), при нём длины деталей в таблице равны их полигонам.
  const { db } = dbWithMaterials({ cornerJointFrameOnlay: 2, cornerJointSashOnlay: 2 });
  try {
    const order = testOrder(oneSashSchema());
    order.items[0].spec.colors = {
      outside: { ref: 'ral', hex: '#1F3A5F', name: 'Синий RAL 5014' },
      inside: { ref: 'sik', hex: '#3C3534', name: 'Темно-коричневый', texture: '' },
    };
    const data = frameReportData(order, { db });
    const item = data.items[0];
    assert.deepEqual(item.onlayColor,
      { hex: '#1F3A5F', name: 'Синий RAL 5014', specified: true });
    assert.equal(item.palette.alu, '#1F3A5F', 'цвет накладок снаружи разобран');
    // Спецификация накладок: раздел «Накладки», а не полная спецификация.
    assert.ok(item.onlaySpecRows.some((r) => r.type === 'section' && r.title === 'Накладки'),
      'в данных есть раздел «Накладки»');
    assert.ok(item.frame.onlayElementRows.length >= 2,
      'накладки рамы собраны в строки (горизонтальные и вертикальные)');

    const res = renderFrameReportPdf(order, { db, onlays: true });
    assertValidXref(res.buffer);
    assert.equal(res.pages, 1, 'вариант накладок тоже на одной странице');
    const text = decodeOps(res.ops).text;
    assert.ok(text.includes('Накладки'), 'раздел «Накладки» напечатан');
    assert.ok(!text.includes('Материалы из спецификации элементов'),
      'полной спецификации в варианте накладок нет');
    assert.ok(text.includes('Синий RAL 5014'), 'название цвета накладок в строке позиции');
    assert.ok(!text.includes('#1F3A5F'), 'hex не печатается в названии');
    assert.ok(text.includes('Окно тест'), 'название изделия — в шапке страницы');

    // Заливки накладками: кольца рамы (4 полигона) + створки (4) + полоса
    // накладки импоста; обводка контура чёрная при любом цвете заливки.
    const rgb = rgbOp('#1F3A5F');
    const fills = res.ops[0].filter((op) => op.includes(`${rgb} rg`)
      && (op.endsWith(' h f') || op.endsWith(' re f')));
    assert.ok(fills.length >= 8, `алюминиевые накладки залиты указанным цветом (${fills.length})`);
    const inkStroke = rgbOp(INK.ink);
    assert.ok(res.ops[0].some((op) => op.includes(`${inkStroke} RG`) && op.endsWith(' h S')),
      'накладки обведены чёрным контуром');
    assert.ok(!res.ops[0].some((op) => op.includes('1.0000 1.0000 1.0000 RG') && op.endsWith(' h S')),
      'светлой обводки контуров не осталось');
    // Образец цвета — в шапке позиции, высоко на странице.
    const headerY = fills.map((op) => Number(/ ([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re f$/.exec(op)?.[2]))
      .filter((y) => Number.isFinite(y));
    assert.ok(headerY.some((y) => y > 600), 'образец цвета накладок — в шапке');

    // На листе — только накладки: деревянные профили не рисуются и не
    // заливаются, а размеры (габарит и цепочки) считаются по длинам
    // накладок и совпадают с их длинами в таблице.
    const woodRgb = rgbOp('#3C3534');
    assert.ok(!res.ops[0].some((op) => op.includes(`${woodRgb} rg`)
      && (op.endsWith(' h f') || op.endsWith(' re f'))),
      'дерево в варианте накладок не заливается');
    const od = item.frame.drawing?.onlayDims;
    assert.ok(od && od.ringW > 0 && od.ringH > 0, 'у рамы есть размеры по накладкам');
    assert.ok(text.includes(`накладки ${od.ringW} × ${od.ringH} мм`),
      'подпись под чертежом рамы — по размерам накладок');
    const frameRowLens = new Set(item.frame.onlayElementRows.map((r) => Number(r.lengthMm)));
    assert.ok(frameRowLens.has(od.ringW),
      'габарит по горизонтали равен длине накладок рамы в таблице');
    assert.ok(frameRowLens.has(od.ringH),
      'габарит по вертикали равен длине накладок рамы в таблице');
    // Цепочки — расстояния от краёв до накладок импостов, как в чертеже рамы:
    // сверху по вертикальным накладкам импостов, слева — по горизонтальным;
    // границы — края кольца и оси полос.
    const r2 = (v) => Math.round(v * 100) / 100;
    const impV = (item.frame.drawing?.onlayShapes ?? []).filter((s) => s.kind === 'impost' && s.vertical);
    const impH = (item.frame.drawing?.onlayShapes ?? []).filter((s) => s.kind === 'impost' && !s.vertical);
    if (impV.length) {
      const axes = impV.map((s) => r2((Math.min(...s.poly.map((p) => p[0])) + Math.max(...s.poly.map((p) => p[0]))) / 2));
      assert.ok(Array.isArray(od.xBounds) && od.xBounds.length >= 2,
        'цепочка сверху есть при вертикальных накладках импостов');
      assert.equal(od.xBounds[0], r2(od.hBox.x1), 'цепочка сверху начинается с левого края кольца');
      assert.equal(od.xBounds.at(-1), r2(od.hBox.x2), 'цепочка сверху заканчивается правым краем кольца');
      assert.ok(axes.every((a) => od.xBounds.includes(a)), 'оси накладок импостов на цепочке сверху');
      assert.ok(text.includes(String(Math.round(od.xBounds[1] - od.xBounds[0]))),
        'расстояние до первого импоста напечатано');
    }
    if (impH.length) {
      const axes = impH.map((s) => r2((Math.min(...s.poly.map((p) => p[1])) + Math.max(...s.poly.map((p) => p[1]))) / 2));
      assert.ok(Array.isArray(od.yBounds) && od.yBounds.length >= 2,
        'цепочка слева есть при горизонтальных накладках импостов');
      assert.equal(od.yBounds[0], r2(od.vBox.y1), 'цепочка слева начинается с вернего края кольца');
      assert.equal(od.yBounds.at(-1), r2(od.vBox.y2), 'цепочка слева заканчивается нижним краем кольца');
      assert.ok(axes.every((a) => od.yBounds.includes(a)), 'оси накладок импостов на цепочке слева');
    }

    // В цветном варианте заливают дерево «изнутри», накладки — нет.
    const col = renderFrameReportPdf(order, { db, colored: true });
    assert.ok(!col.ops[0].some((op) => op.includes(`${rgb} rg`) && op.endsWith(' h f')),
      'в цветном варианте накладки не заливаются');
    // В обычном варианте цветных заливок нет вовсе.
    const bw = renderFrameReportPdf(order, { db });
    assert.ok(!bw.ops[0].some((op) => op.includes(`${rgb} rg`)
      && (op.endsWith(' h f') || op.endsWith(' re f'))));
    // Контур элементов — тонкая линия 0.2 пт: старых толстых линий
    // (0.7–0.9 пт) в ч/б варианте не осталось.
    const bwOps = bw.ops.flat();
    assert.ok(bwOps.some((op) => /^0\.2 w .* h S$/.test(op)),
      'контур элементов рисуется линией 0.2 пт');
    assert.ok(!bwOps.some((op) => /^(0\.7|0\.75|0\.8|0\.9) w .* (h|re) S$/.test(op)),
      'толстых контуров (0.7–0.9 пт) не осталось');

    // Основные варианты (ч/б и цветной) без накладок: ни строк накладок,
    // ни их материалов — у них свой отчёт «Чертежи накладок».
    assert.ok(!decodeOps(col.ops).text.includes('Накладка'),
      'в цветном варианте накладки не печатаются');
    assert.ok(!decodeOps(bw.ops).text.includes('Накладка'),
      'в обычном варианте накладки не печатаются');
    assert.ok(item.specRows.every((r) => !/накладк/i.test(`${r.name ?? ''}${r.title ?? ''}`)),
      'в данных спецификации нет строк накладок');
    assert.ok(item.onlaySpecRows.some((r) => /накладк/i.test(`${r.name ?? ''}${r.title ?? ''}`)),
      'в варианте накладок они остаются');

    // Цвет накладок не задан — заливка цветом по умолчанию, пометка в шапке.
    const def = renderFrameReportPdf(testOrder(oneSashSchema()), { db, onlays: true });
    assert.ok(decodeOps(def.ops).text.includes('#9AA5B1 (не задан'),
      'в шапке помечено, что цвет накладок не задан');

    // Система без наружных накладок (безрамное остекление): таблицы нет,
    // вместо неё — понятное пояснение, образец цвета не печатается.
    const { db: dbNo } = dbWithMaterials({ addOnlaysOutside: false });
    try {
      const no = renderFrameReportPdf(testOrder(oneSashSchema()), { db: dbNo, onlays: true });
      assertValidXref(no.buffer);
      assert.equal(no.pages, 1, 'изделие без накладок тоже на одной странице');
      const noText = decodeOps(no.ops).text;
      assert.ok(noText.includes('алюминиевые накладки не предусмотрены'),
        'пояснение вместо пустой таблицы');
      assert.ok(!noText.includes('Накладки'), 'раздела «Накладки» нет');
      assert.ok(!noText.includes('не задан — заливка'), 'образец цвета не печатается');
    } finally {
      dbNo.close();
    }
  } finally {
    db.close();
  }
});

test('PDF отчёта: разные створки пронумерованы и нарисованы в одном масштабе с рамой', () => {
  const { db } = dbWithMaterials();
  try {
    const schema = createSchema(1400, 1400);
    schema.defaultMaterials = {
      frame: 'frame', sash: 'sash', mullion: 'mullion', shtapik: 'bead', glazing: 'std-2',
    };
    splitContour(schema, 1, 'v', 500); // левая и правая створки разной ширины
    toggleSash(schema, 2);
    toggleSash(schema, 3);
    const order = testOrder(schema);
    const data = frameReportData(order, { db });
    const item = data.items[0];
    assert.equal(item.sashes.length, 2, 'разные створки не объединяются');
    assert.deepEqual(item.sashes.map((s) => s.title), ['Створка 1', 'Створка 2']);
    for (const s of item.sashes) {
      assert.match(s.subtitle, / · 1 шт$/, 'количество створок указывается всегда');
    }

    const { buffer, pages, ops } = renderFrameReportPdf(order, { db, data });
    assertValidXref(buffer);
    assert.equal(pages, 1, 'изделие на одной странице');
    assert.equal(item.layout.mode, 'single', 'чертежи помещаются в один ряд');
    assert.deepEqual(item.layout.rows, [['Рама', 'Створка 1', 'Створка 2']]);

    const boxes = ringBBoxes(ops[0]);
    assertSameScale(item.blocks, boxes);
    // Порядок слева направо: рама, створка 1, створка 2.
    assert.ok(boxes[0].minX < boxes[1].minX && boxes[1].minX < boxes[2].minX,
      'чертежи идут в порядке рама → створки');
    const { text } = decodeOps(ops);
    assert.ok(text.includes('Створка 1') && text.includes('Створка 2'));
  } finally {
    db.close();
  }
});

test('PDF отчёта: если в одном ряду общий масштаб слишком мелкий, чертежи идут друг под другом', () => {
  const { db } = dbWithMaterials();
  try {
    // Широкое низкое изделие: рама 4000 × 500, две разные створки.
    // В один ряд при общем масштабе они были бы слишком мелкими, поэтому
    // отчёт переносит створки под раму и сохраняет общий масштаб.
    const schema = createSchema(4000, 500);
    schema.defaultMaterials = {
      frame: 'frame', sash: 'sash', mullion: 'mullion', shtapik: 'bead', glazing: 'std-2',
    };
    splitContour(schema, 1, 'v', 1800);
    toggleSash(schema, 2);
    toggleSash(schema, 3);
    const order = testOrder(schema);
    const data = frameReportData(order, { db });
    const item = data.items[0];
    assert.equal(item.sashes.length, 2, 'створки разной ширины');

    const { buffer, pages, ops } = renderFrameReportPdf(order, { db, data });
    assertValidXref(buffer);
    assert.equal(pages, 1, 'изделие всё равно на одной странице');
    assert.equal(item.layout.mode, 'wrap', 'один ряд дал бы слишком мелкие чертежи');
    assert.ok(item.layout.rows.length > 1, 'чертежи разложены по рядам');
    assert.equal(item.layout.rows[0][0], 'Рама');
    const minH = Math.min(...item.blocks.map((b) => b.drawing.outer.y2 - b.drawing.outer.y1));
    assert.ok(Math.abs(item.layout.minActual - minH * item.layout.scale) < 0.01,
      'масштаб общий для всех чертежей');

    const boxes = ringBBoxes(ops[0]);
    assertSameScale(item.blocks, boxes);
    assert.ok(boxes[1].maxY < boxes[0].minY, 'створки расположены под рамой');
  } finally {
    db.close();
  }
});

test('PDF отчёта: заказ без изделий со схемой не падает', () => {
  const { db } = dbWithMaterials();
  try {
    const { buffer, pages, ops } = renderFrameReportPdf({ number: 'OP-0', customer: '', items: [] }, { db });
    assertValidXref(buffer);
    assert.equal(pages, 1);
    const { text } = decodeOps(ops);
    assert.match(text, /нет изделий с сохранённой схемой/);

    // Позиция без схемы просто не попадает в отчёт.
    const data = frameReportData({ ...testOrder(oneSashSchema()), items: [{ name: 'Без схемы' }] }, { db });
    assert.deepEqual(data.items, []);
  } finally {
    db.close();
  }
});

// ─── API и интерфейс ─────────────────────────────────────────────────

function seedDemo(db) {
  tx(db, () => {
    for (const ps of Object.values(DEMO.profileSystems)) upsertProfileSystem(db, ps);
    for (const p of Object.values(DEMO.profiles)) upsertCatalogItem(db, 'profile', p);
    for (const h of Object.values(DEMO.hardware)) upsertCatalogItem(db, 'hardware', h);
    for (const g of Object.values(DEMO.glazing)) upsertCatalogItem(db, 'glazing', g);
  });
  createUser(db, { login: 'admin', name: 'Администратор', role: 'admin', password: 'secret123' });
}

async function withServer(fn) {
  const db = openDatabase(':memory:');
  seedDemo(db);
  const server = createServer(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ login: 'admin', password: 'secret123' }),
  });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  const call = async (method, path, body) => {
    const headers = {};
    if (body) headers['content-type'] = 'application/json';
    if (cookie) headers.cookie = cookie;
    const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json, headers: res.headers };
  };
  const callFetch = (path, init = {}) => fetch(base + path, {
    ...init, headers: { ...(init.headers ?? {}), ...(cookie ? { cookie } : {}) },
  });
  try {
    await fn({ call, fetch: callFetch, base, db });
  } finally {
    await new Promise((r) => server.close(r));
    db.close();
  }
}

test('API: /api/orders/:number/frames.pdf отдаёт PDF отчёта и защищён входом', async () => {
  await withServer(async ({ call, fetch: authFetch, base }) => {
    const schema = createSchema(1400, 1400);
    toggleSash(schema, 1);
    schema.defaultMaterials = {
      frame: 'frame', sash: 'sash', mullion: 'mullion', shtapik: 'bead', glazing: 'std-2',
    };
    const saved = await call('POST', '/api/orders', {
      items: [{
        product: { name: 'Окно тест', system: 'pvx-70', width: 1400, height: 1400, schema },
        quantity: 1,
      }],
    });
    assert.equal(saved.status, 201, JSON.stringify(saved.json));
    const number = saved.json.order.number;
    assert.ok(number, 'заказ сохранён с номером');

    const res = await authFetch(`/api/orders/${number}/frames.pdf`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /^application\/pdf/);
    const cd = res.headers.get('content-disposition') ?? '';
    assert.ok(cd.includes(`${number}-`), `имя файла содержит номер: ${cd}`);
    assert.ok(decodeURIComponent(cd).includes('рама-и-створки'), `имя файла: ${cd}`);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.ok(buf.length > 20000, `PDF не пустой (${buf.length} байт)`);
    assert.ok((buf.toString('latin1').match(/\/Type \/Page[^s]/g) ?? []).length >= 1,
      'в PDF есть хотя бы одна страница');

    // Цветной вариант: отдельный маршрут, тот же PDF-отчёт с заливкой.
    const colRes = await authFetch(`/api/orders/${number}/frames-color.pdf`);
    assert.equal(colRes.status, 200);
    assert.match(colRes.headers.get('content-type') ?? '', /^application\/pdf/);
    const colCd = decodeURIComponent(colRes.headers.get('content-disposition') ?? '');
    assert.ok(colCd.includes(`${number}-`), `имя файла содержит номер: ${colCd}`);
    assert.ok(colCd.includes('рама-и-створки-в-цвете'), `имя цветного файла: ${colCd}`);
    const colBuf = Buffer.from(await colRes.arrayBuffer());
    assert.equal(colBuf.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.ok(colBuf.length > 20000, `цветной PDF не пустой (${colBuf.length} байт)`);
    assert.notEqual(colBuf.length, buf.length, 'цветной вариант отличается от обычного');

    // Вариант накладок: отдельный маршрут, чертежи алюминиевых накладок.
    const onRes = await authFetch(`/api/orders/${number}/onlays.pdf`);
    assert.equal(onRes.status, 200);
    assert.match(onRes.headers.get('content-type') ?? '', /^application\/pdf/);
    const onCd = decodeURIComponent(onRes.headers.get('content-disposition') ?? '');
    assert.ok(onCd.includes(`${number}-`), `имя файла содержит номер: ${onCd}`);
    assert.ok(onCd.includes('чертежи-накладок'), `имя файла накладок: ${onCd}`);
    const onBuf = Buffer.from(await onRes.arrayBuffer());
    assert.equal(onBuf.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.ok(onBuf.length > 20000, `PDF накладок не пустой (${onBuf.length} байт)`);
    assert.notEqual(onBuf.length, buf.length, 'вариант накладок отличается от обычного');

    // Без входа — 401.
    const anon = await fetch(`${base}/api/orders/${number}/frames.pdf`);
    assert.equal(anon.status, 401);
    const anonCol = await fetch(`${base}/api/orders/${number}/frames-color.pdf`);
    assert.equal(anonCol.status, 401);
    const anonOn = await fetch(`${base}/api/orders/${number}/onlays.pdf`);
    assert.equal(anonOn.status, 401);
    // Неизвестный заказ — 404.
    const missing = await authFetch('/api/orders/NO-SUCH/frames.pdf');
    assert.equal(missing.status, 404);
    const missingCol = await authFetch('/api/orders/NO-SUCH/frames-color.pdf');
    assert.equal(missingCol.status, 404);
    const missingOn = await authFetch('/api/orders/NO-SUCH/onlays.pdf');
    assert.equal(missingOn.status, 404);
  });
});

test('UI и сервер: кнопка «Чертежи рамы и створок» ведёт на frames.pdf', () => {
  const appJs = readFileSync(join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const serverJs = readFileSync(join(__dirname, '..', 'src', 'app', 'server.js'), 'utf8');
  assert.ok(appJs.includes('/api/orders/${o.number}/frames.pdf'), 'кнопка в карточке заказа');
  assert.ok(appJs.includes('Чертежи рамы и створок'), 'подпись кнопки');
  assert.ok(appJs.includes('/api/orders/${o.number}/frames-color.pdf'), 'кнопка цветного варианта');
  assert.ok(appJs.includes('Чертежи в цвете'), 'подпись цветной кнопки');
  assert.ok(appJs.includes('/api/orders/${o.number}/onlays.pdf'), 'кнопка варианта накладок');
  assert.ok(appJs.includes('Чертежи накладок'), 'подпись кнопки накладок');
  assert.ok(serverJs.includes("'frames.pdf': renderFrameReportPdf"), 'маршрут подключён к отчёту');
  assert.ok(serverJs.includes("'frames-color.pdf': renderFrameReportPdf"),
    'цветной маршрут подключён к отчёту');
  assert.ok(serverJs.includes("'onlays.pdf': renderFrameReportPdf"),
    'маршрут накладок подключён к отчёту');
  assert.ok(serverJs.includes('frames-color\\.pdf'), 'frames-color.pdf в разборе пути');
  assert.ok(serverJs.includes("kind === 'frames-color.pdf' ? { db, colored: true }"),
    'цветной маршрут включает цветной режим');
  assert.ok(serverJs.includes("kind === 'onlays.pdf' ? { db, onlays: true }"),
    'маршрут накладок включает режим накладок');
  assert.match(serverJs, /pdf\|spec\\\.pdf\|glass\\\.pdf\|frames\\\.pdf/, 'frames.pdf в разборе пути');
});

test('чертёж створки без вертикальных профилей: сторон нет, как в конструкторе', () => {
  // Безрамное остекление: sashLeft/sashRight = 0 — вертикальных профилей
  // створки нет. Конструктор такую сторону не рисует (visProf в
  // schemaRender.js: запись профиля есть и помечена _removed), и в отчёте
  // её быть не должно: раньше чертёж рисовал все четыре стороны, подставляя
  // ширину первой известной (пунктирные полосы там, где профиля нет).
  const { db } = dbWithMaterials({ sashLeft: 0, sashRight: 0 });
  try {
    const schema = oneSashSchema();
    const order = testOrder(schema);
    const data = frameReportData(order, { db });
    const item = data.items[0];

    assert.ok(item.frame?.drawing, 'чертёж рамы есть');
    assert.deepEqual(item.frame.drawing.goneSides, [], 'у рамы все стороны живы');
    assert.equal(item.frame.drawing.widths.left, 66, 'ширина стороны рамы из конструктива');

    const sash = item.sashes[0];
    assert.ok(sash?.drawing, 'чертёж створки есть');
    assert.equal(sash.drawing.widths.left, 0, 'вертикальная сторона без профиля: ширина 0');
    assert.equal(sash.drawing.widths.right, 0);
    assert.ok(sash.drawing.widths.top > 0 && sash.drawing.widths.bottom > 0,
      'горизонтальные стороны створки живы');
    assert.deepEqual([...sash.drawing.goneSides].sort(), ['Лев', 'Прав']);
    assert.ok((sash.drawing.glasses ?? []).length > 0, 'стекло створки осталось');

    const { buffer, pages, ops } = renderFrameReportPdf(order, { db, data });
    assertValidXref(buffer);
    assert.equal(pages, 1, 'изделие помещается на одну страницу');
    const dec = decodeOps(ops);
    // Кольцо рамы — 4 полигона, створка без вертикальных профилей — 2 (Верх
    // и Низ). До правки створка рисовалась на всех четырёх сторонах (8).
    assert.equal(dec.polys, 6, '4 полигона рамы + 2 полигона створки');
    assert.ok(dec.rects >= 1, 'стекло и импосты рисуются');
  } finally {
    db.close();
  }
});

test('размеры створки без профиля по стороне — по заполнению, как в конструкторе', () => {
  // Конструктор (planDimensions в schemaRender.js) при отсутствии профиля
  // по вертикальной стороне створки (fill-width) меряет её ширину по
  // заполнению — стеклу, а при отсутствии по горизонтальной (fill-height) —
  // высоту. Отчёт должен подписывать и чертить размеры так же, а не по
  // наружному контуру: у безрамной створки стекло выступает за контур.
  //
  // 1) Ширина: sashLeft/sashRight = 0, стекло шире контура на 9 мм с каждой
  //    стороны (sashGlassInsetLeft/Right = -9).
  const { db } = dbWithMaterials({
    sashLeft: 0, sashRight: 0, sashGlassInsetLeft: -9, sashGlassInsetRight: -9,
  });
  try {
    const schema = oneSashSchema();
    const order = testOrder(schema);
    const data = frameReportData(order, { db });
    const sash = data.items[0].sashes[0];
    const d = sash.drawing;
    const glass = d.glasses[0];
    const glassW = Math.round(glass.x2 - glass.x1);
    const contourW = Math.round(d.outer.x2 - d.outer.x1);
    const contourH = Math.round(d.outer.y2 - d.outer.y1);
    assert.ok(glassW > contourW, `стекло шире контура (${glassW} > ${contourW})`);
    assert.match(sash.subtitle, new RegExp(`^габарит ${glassW} × ${contourH} мм · 1 шт$`),
      'в подписи ширина створки — по заполнению, высота — по контуру');

    const { buffer, ops } = renderFrameReportPdf(order, { db, data });
    assertValidXref(buffer);
    const tableLine = ops[0].find((op) => /^0\.7 w .* 52\.00 ([-\d.]+) m 543\.28 \1 l S$/.test(op));
    assert.ok(tableLine, 'линия шапки таблицы найдена');
    const tableY = Number(/ 52\.00 ([-\d.]+) m /.exec(tableLine)[1]);
    const dims = pageTextItems(ops[0]).filter((t) => t.size === 8 && t.y > tableY && /^\d+$/.test(t.text));
    const wLabel = dims.find((t) => !t.rotated && t.text === String(glassW));
    const hLabel = dims.find((t) => t.rotated && t.text === String(contourH));
    assert.ok(wLabel, `ширина створки подписана по стеклу (${glassW})`);
    assert.ok(hLabel, `высота створки подписана по контуру (${contourH})`);
    assert.ok(!dims.some((t) => !t.rotated && t.text === String(contourW)),
      'ширины по контуру на чертеже нет');
  } finally {
    db.close();
  }

  // 2) Высота: sashTop/sashBottom = 0, стекло выступает за контур сверху и
  //    снизу (sashGlassInsetTop/Bottom = -10) — высота меряется по стеклу.
  const { db: db2 } = dbWithMaterials({
    sashTop: 0, sashBottom: 0, sashGlassInsetTop: -10, sashGlassInsetBottom: -10,
  });
  try {
    const schema = oneSashSchema();
    const order = testOrder(schema);
    const data = frameReportData(order, { db: db2 });
    const sash = data.items[0].sashes[0];
    const d = sash.drawing;
    const glass = d.glasses[0];
    const glassH = Math.round(glass.y2 - glass.y1);
    const contourW = Math.round(d.outer.x2 - d.outer.x1);
    const contourH = Math.round(d.outer.y2 - d.outer.y1);
    assert.ok(glassH > contourH, `стекло выше контура (${glassH} > ${contourH})`);
    assert.match(sash.subtitle, new RegExp(`^габарит ${contourW} × ${glassH} мм · 1 шт$`),
      'в подписи высота створки — по заполнению, ширина — по контуру');

    const { buffer, ops } = renderFrameReportPdf(order, { db: db2, data });
    assertValidXref(buffer);
    const tableLine = ops[0].find((op) => /^0\.7 w .* 52\.00 ([-\d.]+) m 543\.28 \1 l S$/.test(op));
    assert.ok(tableLine, 'линия шапки таблицы найдена');
    const tableY = Number(/ 52\.00 ([-\d.]+) m /.exec(tableLine)[1]);
    const dims = pageTextItems(ops[0]).filter((t) => t.size === 8 && t.y > tableY && /^\d+$/.test(t.text));
    const hLabel = dims.find((t) => t.rotated && t.text === String(glassH));
    const wLabel = dims.find((t) => !t.rotated && t.text === String(contourW));
    assert.ok(hLabel, `высота створки подписана по стеклу (${glassH})`);
    assert.ok(wLabel, `ширина створки подписана по контуру (${contourW})`);
    assert.ok(!dims.some((t) => t.rotated && t.text === String(contourH)),
      'высоты по контуру на чертеже нет');
  } finally {
    db2.close();
  }
});
