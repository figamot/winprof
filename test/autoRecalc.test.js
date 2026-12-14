/**
 * Автопересчёт заказов и отсутствие кнопки «Обновить расчёт».
 *
 * Раньше суммы в заказе обновлялись только по кнопке. Теперь всё
 * пересчитывается в момент записи:
 *
 *   - правка позиции (количество, цвет, фурнитура) — PATCH;
 *   - сохранение материала (цена, единица, название) — все черновики;
 *   - сохранение конструктива (размеры профилей) — все черновики;
 *   - правка допусков фурнитуры — все черновики.
 *
 * Поэтому кнопка в карточке заказа не нужна, и её убрали.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP = readFileSync(join(__dirname, '..', 'public', 'app.js'), 'utf8');
const CSS = readFileSync(join(__dirname, '..', 'public', 'style.css'), 'utf8');
const SERVER = readFileSync(join(__dirname, '..', 'src', 'app', 'server.js'), 'utf8');

// ─── Кнопки нет ───

test('кнопка: «Обновить расчёт» убрана из карточки заказа', () => {
  assert.doesNotMatch(APP, /Обновить расчёт/, 'надписи нет');
  assert.doesNotMatch(APP, /recalcOrder/, 'функции нет');
  assert.doesNotMatch(CSS, /recalc-actions/, 'стиль удалён');
});

test('кнопка: эндпоинт пересчёта остался для сервера и тестов', () => {
  // Убирали только кнопку: сам пересчёт нужен внутри (после правки
  // справочников) и в тестах.
  assert.ok(SERVER.includes('/recalc'), 'маршрут на месте');
  assert.match(SERVER, /recalcMatch/, 'переменная маршрута');
  assert.match(SERVER, /function recalcOrders/, 'функция пересчёта');
  assert.match(SERVER, /function recalcDrafts/, 'пересчёт черновиков');
});

// ─── Автопересчёт ───

test('автопересчёт: конструктив пересчитывает черновики', () => {
  // Блок PUT /api/constructive: от объявления до следующего маршрута
  const start = SERVER.indexOf("method === 'PUT' && path === '/api/constructive'");
  assert.ok(start > 0, 'обработчик найден');
  const block = SERVER.slice(start, SERVER.indexOf("path === '/api/palettes'", start));
  // Пересчёт идёт по системе: у каждой свои размеры профилей, и правка
  // конструктива ПВХ не должна менять деревянные заказы.
  assert.match(block, /recalcDrafts\(db, systemId\)/, 'вызван пересчёт этой системы');
  assert.match(block, /saved, recalc/, 'результат возвращается клиенту');
});

test('автопересчёт: допуски фурнитуры пересчитывают черновики', () => {
  const block = SERVER.slice(SERVER.indexOf('furnPresetMatch'));
  const put = block.slice(0, 3000);
  assert.match(put, /recalcDrafts\(db\)/, 'вызван пересчёт');
  assert.match(put, /recalc }|recalc,/, 'результат возвращается клиенту');
});

test('автопересчёт: материалы пересчитывали и раньше', () => {
  const block = SERVER.slice(SERVER.indexOf("matItemMatch"));
  assert.match(block.slice(0, 3000), /recalcDrafts\(db\)/, 'пересчёт материалов на месте');
});

test('автопересчёт: согласованные заказы не трогаются', () => {
  // recalcDrafts берёт только черновики
  const fn = SERVER.slice(SERVER.indexOf('function recalcDrafts'));
  const body = fn.slice(0, 700);
  assert.match(body, /status === 'draft'/, 'только черновики');
  assert.match(body, /!o\.readonly/, 'только редактируемые');
});

// ─── Клиент сообщает о пересчёте ───

test('конструктив: после сохранения обновляются список и открытый заказ', () => {
  const fn = APP.slice(APP.indexOf('async function saveConstructive'));
  const body = fn.slice(0, 1600);
  assert.match(body, /res\?\.recalc\?\.updated/, 'читает число пересчитанных');
  assert.match(body, /loadOrders\(\)/, 'список заказов обновлён');
  assert.match(body, /renderOrderDetail/, 'открытая карточка перерисована');
  assert.match(body, /пересчитано заказов/, 'пользователь видит результат');
});

// ─── Пересчёт не должен терять цвета позиции ───
//
// Цвета живут в payload рядом со схемой, а `prepareOrderItem` собирает
// спецификацию заново из схемы и системного цвета. Двухцветная раскраска
// (снаружи RAL, изнутри дерево) в схеме не хранится — без явного переноса
// «Обновить расчёт» стирал её, и чертёж терял оформление.

test('пересчёт: цвета позиции переносятся в новую спецификацию', () => {
  const at = SERVER.indexOf('function recalcOrders');
  assert.ok(at > 0, 'функция найдена');
  const body = SERVER.slice(at, SERVER.indexOf('function recalcDrafts'));
  assert.match(body, /it\.spec\?\.colors/, 'читает сохранённые цвета');
  assert.match(body, /p\.item\.spec\.colors\s*=/, 'записывает их в новую позицию');
});

