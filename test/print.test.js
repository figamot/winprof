import { inflateSync } from 'node:zlib';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDatabase, tx, upsertProfileSystem, upsertCatalogItem, createOrder, addOrderItem, getOrder, getProfileSystem, getCatalogMap } from '../src/store/db.js';
import { computeGeometry } from '../src/core/geometry.js';
import { buildSpecification } from '../src/core/specification.js';
import { PdfDocument, PageCanvas, fitText, findSystemFont } from '../src/print/pdfCore.js';
import { TrueTypeFont } from '../src/print/ttf.js';
import { renderProposalPdf, renderSpecificationPdf, renderGlassSpecificationPdf, renderTableDocument, orderQrPayload, glassRows, specificationRows } from '../src/print/documents.js';
import { renderOrderCsv, csvField } from '../src/print/csv.js';
import { aggregateOrderSpec } from '../src/core/specAggregate.js';
import { formatCents, fromCents } from '../src/core/money.js';
import { qrMatrix, checkQrStructure } from '../src/print/qr.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEMO = JSON.parse(readFileSync(join(__dirname, '..', 'seed', 'demo-catalog.json'), 'utf8'));

/** База с демо-каталогом и заказом, посчитанным тем же путём, что и сервер. */
function dbWithOrder(products) {
  const db = openDatabase(':memory:');
  tx(db, () => {
    for (const ps of Object.values(DEMO.profileSystems)) upsertProfileSystem(db, ps);
    for (const p of Object.values(DEMO.profiles)) upsertCatalogItem(db, 'profile', p);
    for (const h of Object.values(DEMO.hardware)) upsertCatalogItem(db, 'hardware', h);
    for (const g of Object.values(DEMO.glazing)) upsertCatalogItem(db, 'glazing', g);
  });
  const catalog = getCatalogMap(db);
  const items = products.map((p) => {
    const system = getProfileSystem(db, p.product.system);
    const geom = computeGeometry({ width: p.product.width, height: p.product.height, system, panels: p.product.panels });
    const spec = buildSpecification(geom, catalog, { glazingByPanel: p.product.glazing ?? {}, pricing: DEMO.pricing });
    return { product: p.product, geom, spec, qty: p.quantity ?? 1, total: spec.total * (p.quantity ?? 1) };
  });
  const total = items.reduce((s, i) => s + i.total, 0);
  const id = tx(db, () => {
    const oid = createOrder(db, { number: 'OP-000001', customer: 'ООО «Тест»', total });
    for (const it of items) {
      addOrderItem(db, oid, {
        productId: it.product.id ?? null, name: it.product.name ?? 'Изделие',
        width: it.geom.outer.width, height: it.geom.outer.height, quantity: it.qty,
        unitPrice: it.spec.total, total: it.total,
        spec: { lines: it.spec.lines, totals: it.spec.totals, warnings: it.spec.warnings },
      });
    }
    return oid;
  });
  return { db, order: getOrder(db, id) };
}

const WIN2 = { id: 'win-2', name: 'Окно двустворчатое', system: 'pvx-70', width: 2000, height: 1400,
  panels: [{ id: 'left', row: 1, col: 1, kind: 'sash', hinge: 'left', opening: 'tilt-turn' }, { id: 'right', row: 1, col: 2, kind: 'fixed' }],
  glazing: { left: 'energy', right: 'energy' } };
const WIN3 = { id: 'win-3', name: 'Витраж 2×2', system: 'pvx-70', width: 2400, height: 2000,
  panels: [{ id: 'a', row: 1, col: 1, kind: 'sash', hinge: 'left' }, { id: 'b', row: 1, col: 2, kind: 'fixed' }, { id: 'c', row: 2, col: 1, kind: 'fixed' }, { id: 'd', row: 2, col: 2, kind: 'sash', hinge: 'right' }],
  glazing: { a: 'quiet', b: 'quiet', c: 'quiet', d: 'quiet' } };

/** Проверка таблицы xref по смещениям (как в предыдущих тестах PDF). */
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

const pageCount = (buf) => (buf.toString('latin1').match(/\/Type \/Page[^s]/g) || []).length;

test('PDF: кириллица кодируется в CID и декодируется обратно', () => {
  const doc = new PdfDocument();
  const page = doc.page();
  const text = 'Коммерческое предложение №1 — ООО «Окна»';
  const hex = page.hex(text).slice(1, -1);
  // обратное отображение CID → кодовая точка
  const inv = new Map();
  for (const [cp, cid] of doc.ctx.embedded.cpToCid) inv.set(cid, cp);
  let out = '';
  for (let i = 0; i < hex.length; i += 4) out += String.fromCodePoint(inv.get(parseInt(hex.slice(i, i + 4), 16)));
  assert.equal(out, text);
});

test('PDF: ширина текста растёт с размером и длиной', () => {
  const doc = new PdfDocument();
  const page = doc.page();
  assert.ok(page.width('Окно', 10) > 0);
  assert.ok(Math.abs(page.width('Окно', 20) - 2 * page.width('Окно', 10)) < 1e-6);
  assert.ok(page.width('Окно двустворчатое', 10) > page.width('Окно', 10));
});

test('PDF: fitText обрезает с многоточием', () => {
  const doc = new PdfDocument();
  const page = doc.page();
  const s = fitText(page, 'очень длинное наименование изделия', 9, 60);
  assert.ok(s.endsWith('…'));
  assert.ok(page.width(s, 9) <= 60 + 0.01);
  assert.equal(fitText(page, 'ок', 9, 100), 'ок');
});

test('PDF: структура документа валидна (xref, %%EOF)', () => {
  const doc = new PdfDocument();
  doc.page().text(40, 800, 12, 'Тест');
  assertValidXref(doc.toBuffer());
});

test('QR: матрица соответствует стандарту (финдеры, тайминг, формат)', () => {
  for (const [t, ecc] of [['OP-000001', 'L'], ['OP-000001', 'M'], ['https://example.org/x', 'M'], ['Hello, world!', 'Q'], ['OKNAPROFI;ORDER=OP-000001;TOTAL=1.00;CUR=RUB', 'H']]) {
    const q = qrMatrix(t, ecc);
    assert.deepEqual(checkQrStructure(q), [], `${ecc} :: ${t}`);
  }
});

test('QR: повреждённая матрица обнаруживается', () => {
  const q = qrMatrix('OP-000001', 'M');
  q.modules[0][0] = !q.modules[0][0];
  assert.ok(checkQrStructure(q).length > 0);
});

test('QR: пустой и слишком длинный текст отклоняются', () => {
  assert.throws(() => qrMatrix(''), /пустой/);
  assert.throws(() => qrMatrix('x'.repeat(1001)), /1000/);
});

test('QR-payload заказа: только ASCII, содержит номер и сумму', () => {
  const p = orderQrPayload({ number: 'OP-000007', total: 1152800 });
  assert.match(p, /^OKNAPROFI;ORDER=OP-000007;TOTAL=11528\.00;CUR=RUB$/);
  assert.ok(/^[\x20-\x7E]+$/.test(p));
});

test('КП: PDF с заказом, QR и корректным xref', () => {
  const { db, order } = dbWithOrder([{ product: WIN2, quantity: 2 }, { product: WIN3, quantity: 1 }]);
  // Компактный вариант без эскизов: проверяем именно табличную страницу.
  // С эскизами документ длиннее — это отдельный тест ниже.
  const { buffer, pages, ops } = renderProposalPdf(order, { sketches: false });
  assertValidXref(buffer);
  assert.equal(pages, 1);
  assert.equal(pageCount(buffer), 1);
  // QR нарисован векторными прямоугольниками с заливкой чёрным
  const qrOps = ops[0].filter((o) => o.startsWith('0 g ') && o.endsWith(' f'));
  assert.equal(qrOps.length, 1, 'один блок QR-модулей на первой странице');
  const rects = (qrOps[0].match(/ re/g) || []).length;
  assert.ok(rects > 20, `QR должен содержать много модулей, получено ${rects}`);
  db.close();
});

test('КП: по умолчанию печатает эскизы изделий', () => {
  // Свой заказ со схемами: dbWithOrder собирает позиции из panels без схемы,
  // а эскиз рисуется именно по сохранённой схеме конструктора.
  const order = {
    number: 'T-1',
    customer: 'ООО «Тест»',
    total: 200,
    items: [
      {
        name: 'Окно двустворчатое',
        width: 2000,
        height: 1400,
        quantity: 2,
        unitPrice: 100,
        total: 200,
        spec: {
          lines: [],
          schema: {
            width: 2000,
            height: 1400,
            constructions: [
              { cnstr: 1, parent: 0, kind: 0, x: 2000, y: 1400, w: 1964, h: 1364 },
              { cnstr: 2, parent: 1, kind: 5, x: 1000, y: 1400, w: 964, h: 1364 },
              { cnstr: 3, parent: 1, kind: 0, x: 1000, y: 1400, w: 964, h: 1364 },
            ],
            coordinates: [], params: [], inserts: [],
            nextCnstr: 4, nextElm: 1, builderProps: {}, hidden: [],
            defaultMaterials: {}, elmIndex: {}, cnnRules: [],
          },
        },
      },
    ],
  };
  const full = renderProposalPdf(order);
  const compact = renderProposalPdf(order, { sketches: false });
  assert.equal(compact.pages, 1, 'без эскизов — только таблица');
  assert.equal(full.pages, 2, 'с эскизами — таблица + страница эскизов');
  assertValidXref(full.buffer);
  // Операторы — отдельные строки: заливка это ровно 'f', обводка 'S'.
  // Порог небольшой: простая схема (рама + створка + глухая) даёт около
  // десятка заливок, реальное изделие с накладками и штапиками — сотни.
  const ops = full.ops[1];
  const count = (op) => ops.filter((o) => o === op).length;
  assert.ok(count('f') >= 5, `заливки эскиза: ${count('f')}`);
  assert.ok(count('S') >= 3, `обводки эскиза: ${count('S')}`);
  assert.ok(ops.some((o) => o.includes('BT /F1')), 'подписи и размеры');
});

test('КП: позиция без схемы печатается с пометкой', () => {
  // dbWithOrder не сохраняет схему — как раз этот случай.
  const { db, order } = dbWithOrder([{ product: WIN2, quantity: 1 }]);
  const r = renderProposalPdf(order);
  assert.equal(r.pages, 2, 'страница эскизов всё равно добавляется');
  const ops = r.ops[1];
  // Вместо чертежа — текст-пометка: заливок нет, но подписи есть
  assert.equal(ops.filter((o) => o === 'f').length, 0, 'рисовать нечего');
  assert.ok(ops.some((o) => o.includes('BT /F1')), 'пометка и описание напечатаны');
  db.close();
});

test('КП: QR в документе совпадает с payload заказа', () => {
  const { db, order } = dbWithOrder([{ product: WIN2, quantity: 1 }]);
  const { ops } = renderProposalPdf(order);
  const qr = qrMatrix(orderQrPayload(order), 'M');
  const dark = qr.modules.flat().filter(Boolean).length;
  const qrOps = ops[0].find((o) => o.startsWith('0 g ') && o.endsWith(' f'));
  // каждый прямоугольник покрывает ровно столько модулей, сколько тёмных в строке-полосе
  const width = [...qrOps.matchAll(/ ([\d.]+) ([\d.]+) re/g)].reduce((s, m) => s + Math.round(Number(m[1]) / (78 / qr.size)), 0);
  assert.equal(width, dark, 'сумма тёмных модулей по полосам равна матрице');
  db.close();
});

test('спецификация: строки по позициям, итог равен сумме строк', () => {
  const { db, order } = dbWithOrder([{ product: WIN2, quantity: 1 }]);
  const rows = specificationRows(order);
  assert.ok(rows.length >= 5, 'профили, штапик, стекло, фурнитура');
  assert.ok(rows.every((r) => r.pos === '1'));
  const { buffer } = renderSpecificationPdf(order);
  assertValidXref(buffer);
  db.close();
});

test('стеклопакеты: только заполнения, с размером створки', () => {
  const { db, order } = dbWithOrder([{ product: WIN2, quantity: 1 }]);
  const glass = glassRows(order);
  assert.equal(glass.length, 2, 'две створки — два стеклопакета');
  for (const g of glass) {
    assert.match(g.size, /^\d+×\d+$/);
    assert.ok(Number(g.area) > 0);
    assert.equal(g.glass, 'Стеклопакет энергосберегающий 4-16-Ar-4');
  }
  const { buffer } = renderGlassSpecificationPdf(order);
  assertValidXref(buffer);
  db.close();
});

test('длинная спецификация: несколько страниц, шапка повторяется, номера страниц', () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ product: { ...WIN2, id: `w${i}`, name: `Окно ${i + 1}` }, quantity: 1 }));
  const { db, order } = dbWithOrder(many);
  const { buffer, pages, ops } = renderSpecificationPdf(order);
  assert.ok(pages > 1, `ожидалось несколько страниц, получено ${pages}`);
  assert.equal(pageCount(buffer), pages);
  assertValidXref(buffer);

  // hex() даёт строку в <…>; для поиска в потоке берём только содержимое
  const probe = new PdfDocument().page();
  const body = (s) => probe.hex(s).slice(1, -1);
  ops.forEach((pageOps, i) => {
    const joined = pageOps.join('\n');
    assert.ok(joined.includes(body('Спецификация')), `заголовок на странице ${i + 1}`);
    assert.equal(joined.includes(body(' (продолжение)')), i > 0, `метка продолжения только со второй страницы (стр. ${i + 1})`);
    assert.ok(joined.includes(body(`Стр. ${i + 1} из ${pages}`)), `номер страницы ${i + 1}`);
  });
  db.close();
});

test('таблица: пустые строки и пустые итоги не ломают документ', () => {
  const { buffer, pages } = renderTableDocument({
    title: 'Пусто',
    columns: [{ key: 'a', label: 'A', width: 1 }],
    rows: [],
  });
  assert.equal(pages, 1);
  assertValidXref(buffer);
});

// ─── CSV ─────────────────────────────────────────────────────────────

test('CSV: BOM, разделитель «;», десятичная запятая, CRLF', () => {
  const { db, order } = dbWithOrder([{ product: WIN2, quantity: 1 }]);
  const csv = renderOrderCsv(order);
  assert.equal(csv.charCodeAt(0), 0xFEFF, 'BOM для Excel');
  const lines = csv.slice(1).split('\r\n').filter(Boolean);
  assert.match(lines[0], /^Заказ;Позиция;Вид;/);
  // Основная таблица — по 10 полей; ниже идёт сводный блок с 7 полями
  const summaryAt = lines.findIndex((l) => l.startsWith('Сводная спецификация'));
  const main = summaryAt >= 0 ? lines.slice(0, summaryAt) : lines;
  assert.ok(main.every((l) => l.split(';').length >= 10 || l.includes('"')), 'все строки с 10 полями');
  assert.match(csv, /\d+,\d{2}/, 'цена с запятой');
  assert.ok(!/\d\.\d{2};/.test(csv), 'нет точки-разделителя в деньгах');
  db.close();
});

test('CSV: экранирование кавычек, разделителя и перевода строки', () => {
  assert.equal(csvField('a;b'), '"a;b"');
  assert.equal(csvField('он "сказал"'), '"он ""сказал"""');
  assert.equal(csvField('строка\nвторая'), '"строка\nвторая"');
  assert.equal(csvField('просто'), 'просто');
  assert.equal(csvField(null), '');
});

test('CSV: итоговая строка совпадает с суммой заказа', () => {
  const { db, order } = dbWithOrder([{ product: WIN2, quantity: 2 }]);
  const csv = renderOrderCsv(order);
  // Строка «Итого по заказу» в основной таблице; ниже идёт сводный блок,
  // поэтому ищем её по метке, а не по позиции в конце файла
  const totalRow = csv.split('\r\n').find((l) => l.includes('Итого по заказу'));
  assert.ok(totalRow, 'строка итога есть');
  assert.ok(totalRow.includes(`${(order.total / 100).toFixed(2).replace('.', ',')}`), 'итог в строке');
  db.close();
});

test('CSV: сводный блок по заказу', () => {
  const { db, order } = dbWithOrder([{ product: WIN2, quantity: 2 }]);
  const csv = renderOrderCsv(order);
  assert.ok(csv.includes('Сводная спецификация заказа'), 'заголовок блока');
  // У сводки своя шапка: код и артикул поставщика — разные колонки, плюс
  // «Позиции» — из каких позиций сложился материал.
  const header = csv.split('\r\n').find((l) => l.startsWith('Наименование;Код;Артикул поставщика;Ед.;Кол-во'));
  assert.ok(header, 'шапка сводки');
  assert.ok(header.includes('Позиции'), 'из каких позиций сложилось');
  db.close();
});


test('спецификация: сводный блок по заказу в PDF', () => {
  const { db, order } = dbWithOrder([{ product: WIN2, quantity: 2 }]);
  const { buffer } = renderSpecificationPdf(order);
  const { lines, error } = pdfTextLines(buffer);
  assert.equal(error, undefined, 'карта символов на месте');
  const all = lines.join('\n');
  assert.match(all, /Сводная спецификация заказа/, 'заголовок сводки');
  // Итог сводки совпадает с суммой материалов по позициям
  const agg = aggregateOrderSpec(order);
  // В документе тысячи разделены неразрывным пробелом, а извлекатель текста
  // может отдать обычный — сравниваем без разделителей вообще.
  const total = formatCents(agg.reduce((a, l) => a + l.sum, 0));
  const bare = (t) => t.replace(/[\s\u00A0]/g, '');
  assert.ok(bare(all).includes(bare(total)), `итог сводки ${total} в документе`);
  db.close();
});

test('спецификация: размеры стекла в раскрое — целые миллиметры', () => {
  const { db, order } = dbWithOrder([{ product: WIN2, quantity: 1 }]);
  const g = order.items[0].spec.lines.filter((l) => l.kind === 'glazing');
  assert.ok(g.length, 'стеклопакеты есть');
  for (const l of g) {
    // Дробные «932.268×2437 мм» в раскройной ведомости нечитаемы
    assert.match(l.note, /^\d+×\d+ мм/, `примечание «${l.note}» — целые мм`);
    assert.equal(l.meta.width, Math.round(l.meta.width), 'ширина целая');
    assert.equal(l.meta.height, Math.round(l.meta.height), 'высота целая');
  }
  db.close();
});

// ─── Регрессия: кириллица в PDF ──────────────────────────────────────────
// Симптом: в отчётах вместо букв «абракодабра». Причина — отсутствие карты
// /ToUnicode: шрифт встроен как Identity-H, и просмотрщик не знал, какой CID
// какой букве соответствует.

function pdfTextLines(buf) {
  const txt = buf.toString('latin1');
  const streams = [];
  let pos = 0;
  for (;;) {
    const si = txt.indexOf('stream\n', pos);
    if (si < 0) break;
    const se = txt.indexOf('\nendstream', si);
    if (se < 0) break;
    let data;
    try { data = inflateSync(buf.subarray(si + 7, se)); } catch { data = buf.subarray(si + 7, se); }
    streams.push(data);
    pos = se + 10;
  }
  const cm = streams.map((d) => d.toString('latin1')).find((t) => t.includes('begincmap'));
  if (!cm) return { error: 'ToUnicode missing', lines: [] };
  const map = new Map();
  for (const m of cm.matchAll(/<([0-9A-F]{4})> <([0-9A-F]{4})> <([0-9A-F]{4})>/g)) {
    const from = parseInt(m[1], 16); const to = parseInt(m[2], 16); const cp = parseInt(m[3], 16);
    for (let c = from; c <= to; c += 1) map.set(c, String.fromCodePoint(cp + (c - from)));
  }
  for (const m of cm.matchAll(/<([0-9A-F]{4})> <([0-9A-F]{4})>(?!>)/g)) {
    const cid = parseInt(m[1], 16);
    if (!map.has(cid)) map.set(cid, String.fromCodePoint(parseInt(m[2], 16)));
  }
  const content = streams.map((d) => d.toString('latin1')).find((t) => t.includes('BT ')) || '';
  const lines = [];
  for (const o of content.matchAll(/<(00[0-9A-Fa-f]{6,})> Tj/g)) {
    let str = '';
    for (let i = 0; i < o[1].length; i += 4) str += map.get(parseInt(o[1].slice(i, i + 4), 16)) ?? '?';
    if (str.trim().length > 1) lines.push(str);
  }
  return { lines, cmapSize: map.size };
}

/** Собрать PDF с одной страницей заданного текста. */
function makePdf(texts) {
  const doc = new PdfDocument();
  const page = doc.page();
  texts.forEach((t, i) => page.text(40, 800 - i * 20, 12, t));
  return doc.toBuffer();
}

test('PDF: содержит карту /ToUnicode', () => {
  const buf = makePdf(['Проверка']);
  assert.ok(buf.toString('latin1').includes('/ToUnicode'), 'должна быть ссылка /ToUnicode');
});

test('PDF: кириллица извлекается из текста', () => {
  const buf = makePdf(['Коммерческое предложение', 'Заказ: OP-000001']);
  const { lines, error } = pdfTextLines(buf);
  assert.equal(error, undefined, 'ToUnicode должен присутствовать');
  assert.ok(lines.includes('Коммерческое предложение'), 'строки: ' + JSON.stringify(lines));
  assert.ok(lines.some((l) => l.startsWith('Заказ:')), 'должна быть строка заказа');
});

test('PDF: спецсимволы рубль и умножение', () => {
  const buf = makePdf(['Цена, ₽', '1400×1400']);
  const { lines } = pdfTextLines(buf);
  assert.ok(lines.some((l) => l.includes('₽')), 'рубль: ' + JSON.stringify(lines));
  assert.ok(lines.some((l) => l.includes('×')), 'умножение: ' + JSON.stringify(lines));
});

// ─── CIDToGIDMap: глифы должны соответствовать буквам ────────────────────
// Симптом: текст в PDF отображался мусором даже при наличии /ToUnicode.
// Причина: CID перенумерованы (1..N), а /CIDToGIDMap стоял /Identity,
// поэтому просмотрщик брал глиф по номеру CID, а не по настоящему GID.

test('PDF: /CIDToGIDMap указывает на поток, а не /Identity', () => {
  const buf = makePdf(['Проверка']);
  const txt = buf.toString('latin1');
  assert.ok(!txt.includes('/CIDToGIDMap /Identity'), 'не должно быть /Identity');
  assert.match(txt, /\/CIDToGIDMap \d+ 0 R/, 'должна быть ссылка на поток карты');
});

test('PDF: карта CID→GID ведёт к правильным глифам', () => {
  const buf = makePdf(['Коммерческое предложение']);
  const data = cidToGidMap(buf);
  assert.ok(data, 'карта должна читаться');

  // Сверяем с настоящими GID в шрифте
  const font = new TrueTypeFont(findSystemFont());
  for (const ch of ['К', 'о', 'м', 'Ц', '₽']) {
    const cp = ch.codePointAt(0);
    const cid = cidFor(buf, cp);
    if (cid === undefined) continue;
    const mapped = data.readUInt16BE(cid * 2);
    assert.equal(mapped, font.gidFor(cp), `${ch}: CID ${cid} должен вести на GID ${font.gidFor(cp)}`);
  }
});

/** Достать поток /CIDToGIDMap. */
function cidToGidMap(buf) {
  const streams = inflateStreams(buf);
  const txt = buf.toString('latin1');
  const m = /\/CIDToGIDMap (\d+) 0 R/.exec(txt);
  if (!m) return null;
  const oi = txt.indexOf(`${m[1]} 0 obj`);
  const si = txt.indexOf('stream\n', oi) + 7;
  const se = txt.indexOf('\nendstream', si);
  let d;
  try { d = inflateSync(buf.subarray(si, se)); } catch { d = buf.subarray(si, se); }
  return d.length > 4 ? d : null;
}

/** Найти CID для кодпоинта по CMap. */
function cidFor(buf, cp) {
  const streams = inflateStreams(buf);
  const cm = streams.map((d) => d.toString('latin1')).find((t) => t.includes('begincmap'));
  if (!cm) return undefined;
  const map = new Map();
  for (const m of cm.matchAll(/<([0-9A-F]{4})> <([0-9A-F]{4})> <([0-9A-F]{4})>/g)) {
    const from = parseInt(m[1], 16); const to = parseInt(m[2], 16); const c = parseInt(m[3], 16);
    for (let i = from; i <= to; i += 1) map.set(c + (i - from), i);
  }
  for (const m of cm.matchAll(/<([0-9A-F]{4})> <([0-9A-F]{4})>(?!>)/g)) {
    map.set(parseInt(m[2], 16), parseInt(m[1], 16));
  }
  return map.get(cp);
}

/** Все распакованные потоки PDF. */
function inflateStreams(buf) {
  const txt = buf.toString('latin1');
  const out = [];
  let pos = 0;
  for (;;) {
    const si = txt.indexOf('stream\n', pos);
    if (si < 0) break;
    const se = txt.indexOf('\nendstream', si);
    if (se < 0) break;
    try { out.push(inflateSync(buf.subarray(si + 7, se))); } catch { out.push(buf.subarray(si + 7, se)); }
    pos = se + 10;
  }
  return out;
}
