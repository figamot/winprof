import test from 'node:test';
import assert from 'node:assert/strict';
import { detectDelimiter, parseCsv, mapHeaders, parsePriceList } from '../src/import/priceList.js';

test('разделитель определяется автоматически', () => {
  assert.equal(detectDelimiter('a;b;c'), ';');
  assert.equal(detectDelimiter('a,b,c'), ',');
  assert.equal(detectDelimiter('a\tb\tc'), '\t');
  assert.equal(detectDelimiter('\n\n;'), ';');
});

test('CSV: кавычки, удвоенные кавычки, переводы строк внутри поля', () => {
  const rows = parseCsv('a;"b;c";"d""e"\n1;2;3\n', ';');
  assert.deepEqual(rows, [['a', 'b;c', 'd"e'], ['1', '2', '3']]);
});

test('CSV: кавычка внутри незакавыченного поля — обычный символ', () => {
  const rows = parseCsv('a;b"c;d\n', ';');
  assert.deepEqual(rows, [['a', 'b"c', 'd']]);
});

test('CSV: пустые строки пропускаются, BOM снимается', () => {
  const rows = parseCsv('\uFEFFa;b\n\n1;2\n', ';');
  assert.deepEqual(rows, [['a', 'b'], ['1', '2']]);
});

test('CSV: CRLF и последняя строка без перевода', () => {
  const rows = parseCsv('a;b\r\n1;2\r\n3;4', ';');
  assert.deepEqual(rows, [['a', 'b'], ['1', '2'], ['3', '4']]);
});

test('заголовки: русские и английские синонимы', () => {
  const m1 = mapHeaders(['Код', 'Наименование', 'Артикул', 'Цена за м'], 'profile');
  assert.equal(m1.id, 0);
  assert.equal(m1.name, 1);
  assert.equal(m1.article, 2);
  assert.equal(m1.pricePerMeter, 3);

  const m2 = mapHeaders(['id', 'name', 'price'], 'glazing');
  assert.equal(m2.pricePerM2, 2);
});

test('прайс профилей: цены переводятся в копейки', () => {
  const csv = [
    'Код;Наименование;Артикул;Цена за м;Вес за м',
    'frame;Профиль рамы 70;P-FRAME;450,50;1.4',
    'sash;Профиль створки 70;P-SASH;520;1.5',
  ].join('\n');
  const r = parsePriceList(csv, 'profile');
  assert.equal(r.errors.length, 0);
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].pricePerMeter, 45050, '450,50 ₽ = 45050 коп.');
  assert.equal(r.items[0].weightPerMeter, 1.4);
  assert.equal(r.items[1].pricePerMeter, 52000);
});

test('прайс фурнитуры: ограничения по размеру и весу', () => {
  const csv = [
    'код;наименование;цена;макс_ширина;макс_высота;макс_вес',
    'std;Комплект стандарт;1800;900;1400;80',
    'big;Комплект усиленный;2900;1200;2200;130',
  ].join('\n');
  const r = parsePriceList(csv, 'hardware');
  assert.equal(r.errors.length, 0);
  assert.equal(r.items[1].pricePerItem, 290000);
  assert.equal(r.items[1].maxSashWeight, 130);
});

test('пустые и битые строки собираются в errors, не роняя импорт', () => {
  const csv = [
    'Код;Наименование;Цена за м²',
    'g1;Стеклопакет 4-16-4;3200',
    ';Без кода;100',
    'g2;;200',
    'g3;Без цены;',
    'g4;Отрицательная;-5',
    'g1;Дубликат;100',
  ].join('\n');
  const r = parsePriceList(csv, 'glazing');
  assert.equal(r.items.length, 1);
  assert.equal(r.errors.length, 5);
  const fields = r.errors.map((e) => e.field);
  assert.deepEqual(fields, ['id', 'name', 'pricePerM2', 'pricePerM2', 'id']);
  assert.ok(r.errors.every((e) => Number.isInteger(e.line)));
});

test('нет обязательной колонки → исключение с понятным текстом', () => {
  assert.throws(() => parsePriceList('Код;Наименование\na;b', 'profile'), /обязательной колонки/);
});

test('пустой файл → исключение', () => {
  assert.throws(() => parsePriceList('', 'profile'), /пустой файл/);
});

test('неизвестный вид прайса → исключение', () => {
  assert.throws(() => mapHeaders(['a'], 'nope'), /неизвестный вид/);
});