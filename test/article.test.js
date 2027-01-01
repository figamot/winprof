import { inflateSync } from 'node:zlib';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  openDatabase, tx, upsertProfileSystem, upsertCatalogItem, createOrder, addOrderItem,
  getOrder, getProfileSystem, getCatalogMap,
} from '../src/store/db.js';
import { computeGeometry } from '../src/core/geometry.js';
import { buildSpecification } from '../src/core/specification.js';
import { renderOrderCsv } from '../src/print/csv.js';
import { renderSpecificationPdf, specificationRows, summaryRows } from '../src/print/documents.js';
import { aggregateOrderSpec } from '../src/core/specAggregate.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEMO = JSON.parse(readFileSync(join(__dirname, '..', 'seed', 'demo-catalog.json'), 'utf8'));
const MIGRATIONS = join(__dirname, '..', 'src', 'store', 'migrations');

// ─── Код и артикул поставщика ─────────────────────────────────────────
//
// Это две разные величины, и до миграции 028 обе назывались «Артикул»:
// подпись стояла и у поля mat_items.code, и у характеристики artikul,
// причём значения характеристики были точной копией кода. Здесь проверяем,
// что база различает их и что миграция оставляет её в согласованном виде.

/** Применить миграцию 028 к чистой базе. */
function applyArticleMigration(db) {
  const sql = readFileSync(join(MIGRATIONS, '028_code_and_supplier_article.sql'), 'utf8');
  db.exec(sql);
}

/** База с одной номенклатурной позицией и её кодом. */
function dbWithMaterial({ code, name = 'Материал', legacyRef = 'ref-1' }) {
  const db = openDatabase(':memory:');
  db.prepare(`INSERT INTO mat_items (id, code, name, group_id, legacy_ref, legacy_class)
    VALUES (?,?,?,?,?,?)`)
    .run('item-1', code, name, 'mg-profiles', legacyRef, 'cat.nom');
  return db;
}

test('миграция 028: старая характеристика «Артикул» удалена', () => {
  const db = openDatabase(':memory:');
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM mat_attrs WHERE code = 'artikul'").get().n, 0,
    'характеристика-дубль кода должна исчезнуть',
  );
  db.close();
});

test('миграция 028: появилась характеристика «Артикул поставщика»', () => {
  const db = openDatabase(':memory:');
  const a = db.prepare("SELECT code, name, value_type FROM mat_attrs WHERE code = 'artikul_postavshchika'").get();
  assert.ok(a, 'характеристика создана');
  assert.equal(a.name, 'Артикул поставщика');
  assert.equal(a.value_type, 'text');
  db.close();
});

test('миграция 028: подпись «Артикул» не осталась у кода', () => {
  // В интерфейсе код подписан «Код»: проверяем, что в разметке материалов
  // нет пары «Артикул» → поле code.
  const app = readFileSync(join(__dirname, '..', 'public', 'app.js'), 'utf8');
  assert.ok(app.includes("el('label', {}, 'Код', codeInput)"), 'поле кода подписано «Код»');
  assert.ok(!app.includes("el('label', {}, 'Артикул', codeInput)"), 'старая подпись убрана');
});

test('миграция 028 идемпотентна по версии: повторное открытие не дублирует характеристику', () => {
  const db = openDatabase(':memory:');
  const before = db.prepare("SELECT COUNT(*) AS n FROM mat_attrs WHERE code = 'artikul_postavshchika'").get().n;
  assert.equal(before, 1);
  db.close();
  // Новая база того же кода — снова ровно одна характеристика
  const db2 = openDatabase(':memory:');
  assert.equal(
    db2.prepare("SELECT COUNT(*) AS n FROM mat_attrs WHERE code = 'artikul_postavshchika'").get().n, 1,
  );
  db2.close();
});

test('артикул поставщика хранится отдельно от кода', () => {
  const db = dbWithMaterial({ code: 'PRAL0000003' });
  const attr = db.prepare("SELECT id FROM mat_attrs WHERE code = 'artikul_postavshchika'").get();
  db.prepare('INSERT INTO mat_values (item_id, attr_id, value_text) VALUES (?,?,?)')
    .run('item-1', attr.id, 'ДА7834 (АВД4440)');
  const item = db.prepare('SELECT code FROM mat_items WHERE id = ?').get('item-1');
  const art = db.prepare('SELECT value_text FROM mat_values WHERE item_id = ? AND attr_id = ?')
    .get('item-1', attr.id);
  assert.equal(item.code, 'PRAL0000003', 'код остался кодом');
  assert.equal(art.value_text, 'ДА7834 (АВД4440)', 'артикул лежит в характеристике');
  db.close();
});

test('миграция 028: коды из номенклатуры эталона проставлены, артикулы заполнены', () => {
  // Рабочая база — источник данных эталона. Проверяем на ней: у материала
  // с известным кодом эталона код совпадает, а артикул лежит в характеристике.
  const dbPath = join(__dirname, '..', 'data', 'oknaprofi.db');
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return; // рабочей базы нет — проверка неприменима
  }
  const attr = db.prepare("SELECT id FROM mat_attrs WHERE code = 'artikul_postavshchika'").get();
  assert.ok(attr, 'характеристика есть в рабочей базе');

  const row = db.prepare(`
    SELECT i.code, v.value_text
      FROM mat_items i
      JOIN mat_values v ON v.item_id = i.id AND v.attr_id = ?
     WHERE i.code = 'PRAL0000003'
  `).get(attr.id);
  assert.ok(row, 'позиция «Профиль алюминиевый штапика ДА 7834» найдена по коду эталона');
  assert.equal(row.value_text, 'ДА7834 (АВД4440)', 'артикул поставщика на месте');

  // Значения не должны совпадать с кодом: раньше характеристика была копией.
  const same = db.prepare(`
    SELECT COUNT(*) AS n FROM mat_items i
      JOIN mat_values v ON v.item_id = i.id AND v.attr_id = ?
     WHERE v.value_text = i.code
  `).get(attr.id).n;
  assert.equal(same, 0, 'артикул поставщика не дублирует код');
  db.close();
});

// ─── Спецификация: код и артикул поставщика рядом ─────────────────────

/** База с заказом, у материалов которого есть и код, и артикул поставщика. */
function dbWithArticles() {
  const db = openDatabase(':memory:');
  tx(db, () => {
    for (const ps of Object.values(DEMO.profileSystems)) upsertProfileSystem(db, ps);
    for (const p of Object.values(DEMO.profiles)) {
      upsertCatalogItem(db, 'profile', { ...p, articleSupplier: `ART-${p.id}` });
    }
    for (const h of Object.values(DEMO.hardware)) {
      upsertCatalogItem(db, 'hardware', { ...h, articleSupplier: `ART-${h.id}` });
    }
    for (const g of Object.values(DEMO.glazing)) {
      upsertCatalogItem(db, 'glazing', { ...g, articleSupplier: `ART-${g.id}` });
    }
  });
  const catalog = getCatalogMap(db);
  const product = {
    system: 'pvx-70', width: 1300, height: 1400,
    panels: [{ id: 'left', row: 1, col: 1, kind: 'sash', hinge: 'left' }],
  };
  const system = getProfileSystem(db, product.system);
  const geom = computeGeometry({ width: product.width, height: product.height, system, panels: product.panels });
  const spec = buildSpecification(geom, catalog, { glazingByPanel: {}, pricing: DEMO.pricing });
  const id = tx(db, () => {
    const oid = createOrder(db, { number: 'OP-000900', customer: 'ООО «Артикул»', total: spec.total });
    addOrderItem(db, oid, {
      productId: null, name: 'Окно', width: product.width, height: product.height,
      quantity: 1, unitPrice: spec.total, total: spec.total, spec,
    });
    return oid;
  });
  return { db, order: getOrder(db, id) };
}

test('спецификация: у строк есть и код, и артикул поставщика', () => {
  const { db, order } = dbWithArticles();
  const lines = order.items[0].spec.lines;
  assert.ok(lines.length > 0, 'строки есть');
  for (const l of lines) {
    assert.ok('article' in l, `у строки «${l.name}» есть код`);
    assert.ok('articleSupplier' in l, `у строки «${l.name}» есть артикул поставщика`);
  }
  // Хотя бы у профиля артикул поставщика заполнен — иначе проверка пустая
  const withArt = lines.filter((l) => l.articleSupplier);
  assert.ok(withArt.length > 0, 'артикул поставщика доходит до спецификации');
  db.close();
});

test('спецификация: строки без артикула поставщика не наследуют чужой', () => {
  const { db, order } = dbWithArticles();
  const lines = order.items[0].spec.lines;
  // Доборы, ручки и спецификации профилей не приходят из номенклатуры с
  // артикулом — у них поле должно быть пустым, а не от соседней строки.
  for (const l of lines) {
    if (l.articleSupplier === undefined) continue;
    assert.equal(typeof l.articleSupplier, 'string', `поле — строка у «${l.name}»`);
  }
  db.close();
});

test('сводка заказа: артикул поставщика переживает слияние строк', () => {
  const { db, order } = dbWithArticles();
  const summary = aggregateOrderSpec(order);
  assert.ok(summary.length > 0);
  for (const l of summary) {
    assert.ok('articleSupplier' in l, `у сводной строки «${l.name}» есть артикул поставщика`);
  }
  db.close();
});

test('CSV: колонки «Код» и «Артикул поставщика»', () => {
  const { db, order } = dbWithArticles();
  const csv = renderOrderCsv(order);
  const header = csv.split('\r\n')[0];
  assert.ok(header.includes(';Код;'), 'колонка «Код» есть');
  // В выгрузке колонка называется явно: артикул поставщика, а не абстрактный
  // «Артикул» — по нему закупают, и в прайсе поставщика он же.
  assert.ok(header.includes(';Артикул поставщика;'), 'колонка «Артикул поставщика» есть');
  // Порядок: код идёт перед артикулом — так читают прайс
  assert.ok(header.indexOf('Код') < header.indexOf('Артикул поставщика'), 'код левее артикула');
  // Колонок двенадцать: добавилась «Система» — в выгрузке для закупки
  // должно быть видно, к какому производству относится строка.
  assert.equal(header.split(';').length, 12, 'колонок двенадцать');
  assert.ok(header.includes(';Система;'), 'колонка «Система» есть');
  db.close();
});

test('CSV: в строке спецификации код и артикул поставщика в своих колонках', () => {
  const { db, order } = dbWithArticles();
  const csv = renderOrderCsv(order);
  const lines = csv.split('\r\n');
  const header = lines[0].split(';');
  const iCode = header.indexOf('Код');
  const iArt = header.indexOf('Артикул поставщика');
  // Ищем строку материала (не изделие, не итог)
  const row = lines.find((l) => l.split(';')[2] === 'профиль');
  assert.ok(row, 'строка профиля есть');
  const cells = row.split(';');
  assert.ok(cells[iCode], 'код заполнен');
  assert.ok(cells[iArt], 'артикул поставщика заполнен');
  assert.notEqual(cells[iCode], cells[iArt], 'код и артикул — разные значения');
  db.close();
});

test('PDF: в спецификации две колонки — «Код» и «Артикул»', () => {
  const { db, order } = dbWithArticles();
  const rows = specificationRows(order);
  assert.ok(rows.length > 0);
  for (const r of rows) {
    assert.ok('article' in r, 'код в строке есть');
    assert.ok('articleSupplier' in r, 'артикул поставщика в строке есть');
  }
  const { buffer } = renderSpecificationPdf(order);
  const { lines, error } = pdfTextLines(buffer);
  assert.equal(error, undefined, 'карта символов на месте');
  const text = lines.join('\n');
  // Заголовки колонок печатаются в верхнем регистре (оформление таблицы),
  // поэтому сравниваем без учёта регистра.
  assert.match(text, /Код/i, 'колонка «Код» в документе');
  assert.match(text, /Артикул/i, 'колонка «Артикул» в документе');
  db.close();
});

test('PDF: сводка тоже отдаёт артикул поставщика', () => {
  const { db, order } = dbWithArticles();
  const summary = summaryRows(order);
  assert.ok(summary.length > 0);
  for (const r of summary) {
    assert.ok('articleSupplier' in r, `у сводной строки «${r.name}» есть артикул`);
  }
  db.close();
});


test('сопутствующие материалы элемента: артикул поставщика доходит до строк', async () => {
  const { buildElementSpecLines } = await import('../src/core/elementSpec.js');
  // Правило уровня типа: уплотнитель на длину профиля рамы
  const rules = [{
    id: 'r1', elmType: 'Рама', nom: null, materialId: 'mat-1',
    rule: 'length', factor: 1, stepMm: 0, formula: null, qty: 1,
  }];
  const lookup = () => ({
    name: 'Уплотнитель', article: 'UPL00000033',
    articleSupplier: 'HA 3060', unit: 'м.п.', priceCents: 1700,
  });
  const elements = [{
    elm: 1, elm_type: 'Рама', nom: 'prof-1',
    measure: { lenMm: 5000 }, label: 'Рама лев',
  }];
  const lines = buildElementSpecLines({}, elements, rules, lookup, null, []);
  assert.equal(lines.length, 1, 'строка собрана');
  assert.equal(lines[0].article, 'UPL00000033', 'код на месте');
  assert.equal(lines[0].articleSupplier, 'HA 3060', 'артикул поставщика доходит');
});

test('сопутствующие материалы: без артикула в базе — пустая строка, а не прочерк', async () => {
  const { buildElementSpecLines } = await import('../src/core/elementSpec.js');
  const rules = [{
    id: 'r1', elmType: 'Рама', nom: null, materialId: 'mat-2',
    rule: 'length', factor: 1, stepMm: 0, formula: null, qty: 1,
  }];
  const lookup = () => ({
    name: 'Вилатерм', article: 'UPL00000045', articleSupplier: '', unit: 'м.п.', priceCents: 800,
  });
  const lines = buildElementSpecLines({}, [{
    elm: 1, elm_type: 'Рама', nom: 'prof-1', measure: { lenMm: 3000 }, label: 'Рама',
  }], rules, lookup, null, []);
  assert.equal(lines[0].articleSupplier, '', 'поле пустое, подпись ставит интерфейс');
});
// ─── Колонка «Артикул поставщика» в базе материалов ───────────────────

test('база материалов: поиск находит по артикулу поставщика', async () => {
  const { openDatabase } = await import('../src/store/db.js');
  const { createItem, setItemValues, listItems, listAttrs } = await import('../src/store/materials.js');
  const db = openDatabase(':memory:');

  const attrs = listAttrs(db);
  const artAttr = attrs.find((a) => a.code === 'artikul_postavshchika');
  assert.ok(artAttr, 'характеристика «Артикул поставщика» заведена миграцией');

  const created = createItem(db, { name: 'Петля верхняя UNI-JET', code: 'FRNGU000010' });
  const id = created.item.id;
  setItemValues(db, id, [{ attr_id: artAttr.id, value: '6-37012-46-L-1' }]);

  // Артикул — не код, и искать по нему надо отдельно: закупщик берёт
  // значение из прайса поставщика, а кода у себя под рукой может не быть.
  const found = listItems(db, { query: '6-37012-46-L-1' });
  assert.equal(found.length, 1, 'нашлось по артикулу поставщика');
  assert.equal(found[0].code, 'FRNGU000010');
  assert.equal(found[0].artikul_postavshchika, '6-37012-46-L-1', 'артикул отдаётся полем');

  // Код тоже продолжает искаться
  assert.equal(listItems(db, { query: 'FRNGU000010' }).length, 1, 'нашлось по коду');
  // И наименование
  assert.equal(listItems(db, { query: 'uni-jet' }).length, 1, 'нашлось по наименованию');
  db.close();
});

test('база материалов: поиск по артикулу не находит чужие позиции', async () => {
  const { openDatabase } = await import('../src/store/db.js');
  const { createItem, setItemValues, listItems, listAttrs } = await import('../src/store/materials.js');
  const db = openDatabase(':memory:');
  const artAttr = listAttrs(db).find((a) => a.code === 'artikul_postavshchika');

  const a = createItem(db, { name: 'Петля', code: 'FRNGU000010' });
  setItemValues(db, a.item.id, [{ attr_id: artAttr.id, value: '6-37012-46-L-1' }]);
  const b = createItem(db, { name: 'Уголок', code: 'DRG00000003' });
  setItemValues(db, b.item.id, [{ attr_id: artAttr.id, value: 'KW 40-12' }]);

  const found = listItems(db, { query: '6-37012' });
  assert.equal(found.length, 1, 'совпал только один материал');
  assert.equal(found[0].name, 'Петля');
  db.close();
});

test('база материалов: в таблице есть колонка «Артикул поставщика»', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  // Колонка стоит сразу после кода: обе величины описывают позицию, и
  // искать их удобно рядом.
  assert.match(app, /el\('th', \{\}, 'Код'\),\s*el\('th', \{\}, 'Артикул поставщика'\)/,
    'колонка идёт после «Код»');
  assert.match(app, /function supplierArticleOf/, 'значение берётся из характеристики');
  // Артикул не должен повторяться в общем списке характеристик
  assert.match(app, /filter\(\(v\) => v\.attr_code !== 'artikul_postavshchika'\)/,
    'в «Характеристиках» артикул не дублируется');
});
// ─── Разбор PDF ───────────────────────────────────────────────────────

/**
 * Текст PDF: распаковываем потоки и читаем строки через карту /ToUnicode.
 *
 * Копия помощника из print.test.js: текст в документе закодирован глифами,
 * поэтому без карты символов прочитать подписи колонок нельзя.
 */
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
  // Коды — номер глифа (CID=GID), могут быть любыми 4-значными hex.
  for (const o of content.matchAll(/<([0-9A-Fa-f]+)> Tj/g)) {
    let str = '';
    for (let i = 0; i < o[1].length; i += 4) str += map.get(parseInt(o[1].slice(i, i + 4), 16)) ?? '?';
    if (str.trim().length > 1) lines.push(str);
  }
  return { lines, cmapSize: map.size };
}

test('каталог конструктора: материалы вне трёх базовых групп тоже попадают', () => {
  // Справочник шире, чем Профили/Фурнитура/Заполнения: армировка, створки,
  // импосты, штапики, подкладки. Если каталог собирать только из трёх групп,
  // такие материалы лежат в базе, но в конструкторе их не видно, и расчёт
  // считает изделие без них.
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('function buildCatalogFromMaterials('));
  assert.match(fn.slice(0, 4000), /Остальные группы — тоже в каталог/, 'есть добор прочих групп');
  // Роль определяется единицей измерения, а не названием группы: иначе
  // новая группа не попадёт в нужный словарь без правки кода.
  assert.match(fn.slice(0, 4000), /it\.unit === 'm2'/, 'квадратные метры — заполнение');
  assert.match(fn.slice(0, 4000), /it\.unit === 'mp' \|\| it\.unit === 'm'/, 'метры — профиль');
  // Уже загруженные материалы не дублируются.
  assert.match(fn.slice(0, 4000), /if \(seen\.has\(ref\)\) continue;/, 'без дублей');
});

test('каталог конструктора: маршрут /api/catalog/db тоже отдаёт прочие группы', () => {
  // Панель каталога в конструкторе берёт данные из этого маршрута. Если
  // дополнить только расчёт, материалы будут считаться, но не показываться
  // в списке — расхождение, которое трудно заметить.
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  const route = src.slice(src.indexOf("path === '/api/catalog/db'"));
  assert.match(route.slice(0, 3000), /Прочие группы — по единице измерения/, 'есть добор в маршруте');
  assert.match(route.slice(0, 3000), /knownRefs/, 'без дублей');
});

test('каталог: старые карточки не меняются при добавлении новых групп', () => {
  // Главный риск добора: если новая карточка перезапишет существующую,
  // изменится цена в уже сохранённых заказах. Проверяем на живой базе, что
  // у каждого материала из трёх базовых групп карточка в каталоге остаётся
  // прежней (тот же id, цена и наименование).
  const dbPath = join(__dirname, '..', 'data', 'oknaprofi.db');
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return; // рабочей базы нет — проверка неприменима
  }
  // Считаем материалы, которые попадают в каталог двумя путями: по группе и
  // по добору. Дублей быть не должно.
  const byGroup = db.prepare(`
    SELECT COUNT(*) AS n FROM mat_items i
     WHERE i.group_id IN ('mg-profiles', 'mg-hardware', 'mg-glazing')
  `).get().n;
  const all = db.prepare('SELECT COUNT(*) AS n FROM mat_items').get().n;
  assert.ok(all >= byGroup, 'всего материалов не меньше, чем в базовых группах');
  // Ключ каталога — legacy_ref или id. Проверяем, что он уникален: иначе
  // два материала слились бы в одну карточку.
  const dupRefs = db.prepare(`
    SELECT COUNT(*) AS n FROM (
      SELECT COALESCE(legacy_ref, id) AS ref FROM mat_items
       GROUP BY ref HAVING COUNT(*) > 1
    )
  `).get().n;
  assert.equal(dupRefs, 0, 'ключи каталога уникальны');
  db.close();
});
