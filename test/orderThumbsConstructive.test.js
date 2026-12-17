/**
 * Эскизы позиций заказа — по настройкам конструктива своей системы.
 *
 * Раньше эскизы в карточке заказа рисовались настройками той системы, которая
 * последней открыта в конструкторе: в заказе из окон ОДА и «Безрамного
 * остекления» оба эскиза получали ширины ОДА. Теперь сервер отдаёт каждой
 * позиции настройки её системы (`constr`), а клиент подставляет их на время
 * отрисовки одного эскиза и возвращает движок в прежнее состояние.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const APP = read('public', 'app.js');
const SERVER = read('src', 'app', 'server.js');

// ─── Сервер: настройки каждой позиции ─────────────────────────────────

test('сервер: заказ отдаёт настройки конструктива каждой позиции', () => {
  const attach = SERVER.slice(SERVER.indexOf('function attachSystemNames('));
  const body = attach.slice(0, attach.indexOf('\n}\n') + 3);
  assert.match(body, /getConstructive\(db, sid\)/, 'читает настройки системы позиции');
  assert.match(body, /constr: constrOf\(sid\)/, 'кладёт их в позицию заказа');
  // Одна выборка на систему, а не на каждую позицию: в заказе десятки окон.
  assert.match(body, /const constrCache = new Map\(\)/, 'кеш по системам');
});

// ─── Клиент: подстановка настроек на время эскиза ──────────────────────

test('клиент: эскиз получает настройки конструктива своей позиции', () => {
  const thumb = APP.slice(APP.indexOf('function makeThumb('));
  assert.match(thumb.slice(0, 1600), /constr = null/, 'параметр настроек');
  assert.match(thumb.slice(0, 2200), /withConstructive\(constr,/, 'подставляет настройки позиции');
  const wrapper = APP.slice(APP.indexOf('function withConstructive('));
  assert.match(wrapper.slice(0, 900), /applyConstructiveValues\(values\)/, 'применяет настройки к движку');
});

test('клиент: карточка заказа передаёт настройки позиции в эскиз', () => {
  const detail = APP.slice(APP.indexOf('function renderOrderDetail('));
  assert.match(detail, /makeThumb\(it\.spec\?\.schema, 120, 96, thumbPalette, it\.constr\)/,
    'it.constr уходит в эскиз');
});

test('клиент: после эскиза движок возвращается в прежнее состояние', () => {
  const fn = APP.slice(APP.indexOf('function withConstructive('));
  const body = fn.slice(0, fn.indexOf('\n}\n') + 3);
  assert.match(body, /constructiveSnapshot\(\)/, 'снимок текущих настроек');
  assert.match(body, /applyConstructiveValues\(values\)/, 'настройки системы позиции');
  // В finally — иначе исключение при отрисовке оставило бы движок с чужими
  // размерами, и следующий эскиз/холст посчитался бы неправильно.
  const fin = body.slice(body.indexOf('finally'));
  assert.match(fin, /applyConstructiveValues\(saved\.values\)/, 'возвращает размеры');
  assert.match(fin, /setColors\(saved\.colors\)/, 'возвращает цвета слоёв');
});

test('клиент: снимок берёт все состояния движка, а не только ширины', () => {
  const fn = APP.slice(APP.indexOf('function constructiveSnapshot('));
  const body = fn.slice(0, 900);
  for (const part of ['PROFILE_WIDTHS', 'visualValues()', 'sizeOptions()', 'cornerOptions()', 'onlayOutlineOptions()', 'COLOR_STATE']) {
    assert.ok(body.includes(part), `в снимке есть ${part}`);
  }
});

test('клиент: разбор настроек по состояниям общий для загрузки и эскиза', () => {
  const fn = APP.slice(APP.indexOf('function applyConstructiveValues('));
  const body = fn.slice(0, 1200);
  for (const [key, setter] of [
    ['SIZE_DEFAULTS', 'setSizeOptions'],
    ['CORNER_DEFAULTS', 'setCornerOptions'],
    ['ONLAY_OUTLINE_DEFAULTS', 'setOnlayOutlineOptions'],
    ['VISUAL_DEFAULTS', 'setVisual'],
  ]) {
    assert.ok(body.includes(`${key}`), `разбирает ${key}`);
    assert.ok(body.includes(`${setter}(`), `применяет ${setter}`);
  }
  const load = APP.slice(APP.indexOf('async function loadConstructive('));
  assert.match(load.slice(0, 900), /applyConstructiveValues\(data\.values/, 'загрузка использует тот же разбор');
});