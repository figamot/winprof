/**
 * Карточка заказа: новые колонки и действия.
 *
 *  1. Кнопка «Новое изделие» — конструктор с пустым шаблоном, но в контексте
 *     открытого заказа: сохранение добавит окно именно в него.
 *  2. Название позиции правится на месте.
 *  3. Колонка «Цвет снаружи / изнутри» с выбором из палитры.
 *  4. Колонка «Тип фурнитуры» с выбором пресета.
 *  5. Эскиз кликабелен и открывает изделие в конструкторе.
 *
 * Проверяем исходники клиента: поведение в браузере проверяется отдельно,
 * а здесь важно, что обработчики и колонки на месте и связаны с API.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP = readFileSync(join(__dirname, '..', 'public', 'app.js'), 'utf8');
const HTML = readFileSync(join(__dirname, '..', 'public', 'index.html'), 'utf8');
const CSS = readFileSync(join(__dirname, '..', 'public', 'style.css'), 'utf8');

/** Тело функции по её объявлению (до следующей функции верхнего уровня). */
function bodyOf(src, decl) {
  const i = src.indexOf(decl);
  if (i < 0) return null;
  const rest = src.slice(i + decl.length);
  const end = rest.search(/\n(?:async )?function |\n\/\*\*|\n\/\/ ───/);
  return rest.slice(0, end < 0 ? 4000 : end);
}

// ─── 1. Кнопка «Новое изделие» ───

test('новое изделие: кнопка есть в шапке карточки заказа', () => {
  assert.match(HTML, /id="btn-new-item"/, 'кнопка в разметке');
  assert.match(HTML, /Новое изделие/, 'подпись');
  // Кнопка должна быть внутри шапки карточки заказа, а не где-то ещё
  const card = HTML.slice(HTML.indexOf('id="order-detail-card"'));
  assert.ok(card.indexOf('btn-new-item') < card.indexOf('id="order-detail"'),
    'кнопка в шапке, до таблицы позиций');
});

test('новое изделие: создаёт окно в контексте открытого заказа', () => {
  const body = bodyOf(APP, 'function newItemInOrder(');
  assert.ok(body, 'newItemInOrder найдена');
  assert.match(body, /orderNumber = order\.number/, 'заказ запоминается');
  assert.match(body, /itemId = null/, 'позиции ещё нет — сохранение добавит новую');
  assert.match(body, /createSchema/, 'пустой шаблон');
  assert.match(body, /switchTab\('builder'\)/, 'открывает конструктор');
});

test('новое изделие: в закрытом заказе не создаётся', () => {
  const body = bodyOf(APP, 'function newItemInOrder(');
  assert.match(body, /order\.readonly/, 'проверка статуса');
  assert.match(body, /нельзя/i, 'сообщение пользователю');
});

test('новое изделие: обработчик привязан к кнопке', () => {
  assert.match(APP, /#btn-new-item'\)\.addEventListener/, 'обработчик клика');
  assert.match(APP, /newItemInOrder\(order\)/, 'вызывает создание');
});

// ─── 2. Название позиции ───

test('название: ячейка правится на месте', () => {
  const body = bodyOf(APP, 'function itemNameCell(');
  assert.ok(body, 'itemNameCell найдена');
  assert.match(body, /is-editable/, 'признак редактируемости');
  assert.match(body, /item-name-input/, 'поле ввода');
  assert.match(body, /Enter/, 'Enter сохраняет');
  assert.match(body, /Escape/, 'Esc отменяет');
  assert.match(body, /patchOrderItem\(order, item, \{ name:/, 'сохраняет через API');
});

test('название: используется в строке позиции', () => {
  const body = bodyOf(APP, 'function renderOrderDetail(');
  assert.match(body, /itemNameCell\(o, it, canEdit\)/, 'ячейка названия');
});

// ─── 3. Цвет снаружи/изнутри ───

test('цвет: колонка объявлена в шапке таблицы', () => {
  const body = bodyOf(APP, 'function renderOrderDetail(');
  assert.match(body, /Цвет снаружи \/ изнутри/, 'заголовок колонки');
  assert.match(body, /col-colors/, 'класс колонки');
});

test('цвет: две стороны — снаружи RAL, изнутри дерево', () => {
  const body = bodyOf(APP, 'function itemColorsCell(');
  assert.ok(body, 'itemColorsCell найдена');
  assert.match(body, /chip\('outside'/, 'снаружи');
  assert.match(body, /chip\('inside'/, 'изнутри');
  assert.match(body, /paletteFor\(side\)/, 'палитра по стороне');

  const pal = bodyOf(APP, 'function paletteFor(');
  assert.match(pal, /pal\.ral/, 'снаружи — RAL');
  assert.match(pal, /sikkens|wood/, 'изнутри — тона дерева');
});

test('цвет: выбор сохраняется в заказ', () => {
  const body = bodyOf(APP, 'function itemColorsCell(');
  assert.match(body, /pickFromBase/, 'палитра выбора');
  assert.match(body, /patchOrderItem\(order, item, \{ colors: next \}/, 'сохраняет через API');
});

test('цвет: образец цвета виден и в таблице, и в палитре', () => {
  assert.match(CSS, /\.color-chip-mini/, 'образец в ячейке');
  assert.match(CSS, /\.pick-swatch/, 'образец в списке выбора');
  // Плашка палитры должна получать цвет строки
  assert.match(APP, /pick-swatch'\)\.style\.background = hex/, 'образец красится');
});

test('цвет: оформление уходит на сервер вместе с изделием', () => {
  const body = bodyOf(APP, 'function buildProduct(');
  assert.match(body, /colors: itemColorsOfState\(\)/, 'цвета в изделии');
});

test('цвет: оформление применяется при открытии позиции', () => {
  const body = bodyOf(APP, 'function openItemInBuilder(');
  assert.match(body, /resetColors\(\)/, 'сброс прошлых цветов');
  assert.match(body, /applyItemColors\(item\.spec\?\.colors\)/, 'цвета позиции');
});

// ─── 4. Тип фурнитуры ───

test('фурнитура: колонка объявлена в шапке таблицы', () => {
  const body = bodyOf(APP, 'function renderOrderDetail(');
  assert.match(body, /Тип фурнитуры/, 'заголовок колонки');
  assert.match(body, /col-furn/, 'класс колонки');
});

test('фурнитура: показывает пресет изделия', () => {
  const body = bodyOf(APP, 'function itemFurnLabel(');
  assert.ok(body, 'itemFurnLabel найдена');
  assert.match(body, /furnPresetName/, 'название пресета');
  assert.match(body, /разные/, 'несколько створок с разной фурнитурой');

  const refs = bodyOf(APP, 'function itemFurnRefs(');
  assert.match(refs, /kind\) !== 5/, 'створки');
  assert.match(refs, /c\.furn/, 'и контуры с фурнитурой');
});

test('фурнитура: меняется через API и пересчитывает изделие', () => {
  const body = bodyOf(APP, 'function itemFurnCell(');
  assert.match(body, /pickFromBase/, 'выбор из каталога');
  assert.match(body, /patchOrderItem\(order, item, \{ furn:/, 'сохраняет через API');
  // Смена фурнитуры меняет состав и цену — сервер должен пересчитать
  assert.match(body, /состав и цена пересчитываются/, 'подсказка об изменении цены');
});

test('фурнитура: без схемы не редактируется', () => {
  const body = bodyOf(APP, 'function itemFurnCell(');
  assert.match(body, /hasSchema/, 'проверка схемы');
  assert.match(body, /canEdit && hasSchema && hasSashes/, 'условие редактируемости');
});

test('фурнитура: в глухом окне выбор заблокирован', () => {
  // Фурнитура крепится к створке. В глухом окне ставить её не на что:
  // выбор должен быть заблокирован, иначе комплект никуда не попал бы,
  // а цена пересчиталась бы.
  const body = bodyOf(APP, 'function itemFurnCell(');
  assert.match(body, /itemHasSashes\(item\)/, 'проверка створок');
  assert.match(body, /нет створок/i, 'подсказка пользователю');
});

test('фурнитура: створка определяется и по виду контура, и по элементу', () => {
  const body = bodyOf(APP, 'function itemHasSashes(');
  assert.ok(body, 'itemHasSashes найдена');
  assert.match(body, /KIND_SASH/, 'вид контура');
  // У схем из шаблона вид контура может быть задан только элементом
  assert.match(body, /elm_type === 'Створка'/, 'элемент «Створка»');
});

test('фурнитура: сервер тоже отказывает глухому окну', () => {
  const SERVER = readFileSync(join(__dirname, '..', 'src', 'app', 'server.js'), 'utf8');
  assert.match(SERVER, /export function schemaHasSashes/, 'проверка на сервере');
  assert.match(SERVER, /no_sashes/, 'код отказа');
  assert.match(SERVER, /нет створок — фурнитуру ставить не на что/, 'сообщение');
  // Проверка стоит до пересчёта, иначе он прошёл бы впустую
  const furn = SERVER.slice(SERVER.indexOf('// ─── Тип фурнитуры ───'));
  assert.ok(furn.indexOf('schemaHasSashes') < furn.indexOf('prepareOrderItem'),
    'отказ до пересчёта');
});

// ─── 5. Кликабельный эскиз ───

test('эскиз: клик открывает изделие в конструкторе', () => {
  const body = bodyOf(APP, 'function renderOrderDetail(');
  assert.match(body, /thumb-btn/, 'эскиз — кнопка');
  assert.match(body, /openItemInBuilder\(o, it\)/, 'открывает изделие');
});

test('эскиз: без схемы остаётся картинкой без кнопки', () => {
  const body = bodyOf(APP, 'function renderOrderDetail(');
  // Ветка else нужна, чтобы не предлагать открыть окно, которого нет
  assert.match(body, /if \(hasSchema\)[\s\S]{0,300}thumb-btn/, 'кнопка только при схеме');
});

test('эскиз: стиль кнопки задан', () => {
  assert.match(CSS, /\.thumb-btn/, 'класс кнопки');
  assert.match(CSS, /\.thumb-btn:hover \.order-thumb/, 'подсветка при наведении');
});

// ─── Общий путь правки ───

test('правка позиции: один путь для имени, цвета и фурнитуры', () => {
  const body = bodyOf(APP, 'async function patchOrderItem(');
  assert.ok(body, 'patchOrderItem найдена');
  assert.match(body, /method: 'PATCH'/, 'метод PATCH');
  assert.match(body, /renderOrderDetail\(data\.order\)/, 'перерисовка по ответу сервера');
  assert.match(body, /toast\(e\.message, true\)/, 'ошибка показывается');
});
