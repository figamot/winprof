/**
 * База шаблонов в конструкторе: интерфейс.
 *
 * Шаблон — сохранённое изделие. Переход в базу шаблонов живёт в конструкторе:
 * кнопка «Шаблоны» открывает список сохранённых изделий, из него шаблон
 * вставляется в текущее окно, а текущее изделие сохраняется как шаблон.
 *
 * Здесь проверяется статически то, что видно в разметке и коде: кнопка,
 * окно, запросы к API и то, что при вставке возвращаются все настройки
 * изделия, а не только схема.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const APP = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
const HTML = readFileSync(join(ROOT, 'public', 'index.html'), 'utf8');
const CSS = readFileSync(join(ROOT, 'public', 'style.css'), 'utf8');

test('интерфейс: в конструкторе есть переход в базу шаблонов', () => {
  // Кнопка в тулбаре конструктора — вход в базу шаблонов.
  assert.match(HTML, /id="tb-templates"/, 'кнопка «Шаблоны» в тулбаре');
  assert.match(HTML, /id="tb-templates"[^>]*title="[^"]*[Бб]аза шаблонов/, 'подсказка объясняет назначение');
  const btn = HTML.slice(HTML.indexOf('id="tb-templates"') - 200, HTML.indexOf('id="tb-templates"') + 400);
  assert.match(btn, /Шаблоны/, 'у кнопки есть подпись');
  // Кнопка подключена к обработчику.
  assert.match(APP, /\$\('#tb-templates'\)\?\.addEventListener\('click', \(\) => \{ openTemplatesBase\(\); \}\)/,
    'клик открывает базу шаблонов');
});

test('интерфейс: окно базы шаблонов и сохранение изделия', () => {
  assert.match(APP, /async function openTemplatesBase\(\)/, 'окно базы шаблонов');
  assert.match(APP, /const overlay = el\('div', \{ id: 'templates-modal', class: 'pick-overlay' \}\)/,
    'модальное окно в общем стиле');
  assert.match(APP, /'База шаблонов'/, 'заголовок окна');
  assert.match(APP, /'Сохранить как шаблон'/, 'кнопка сохранения текущего изделия');
  assert.match(APP, /'Вставить'/, 'кнопка вставки шаблона');
  // Список и сохранение ходят в одни и те же ручки API.
  assert.match(APP, /api\('\/api\/templates'\)/, 'список шаблонов');
  assert.match(APP, /api\('\/api\/templates', \{\s*method: 'POST'/, 'сохранение шаблона');
  assert.match(APP, /method: 'DELETE'/, 'удаление шаблона');
});

test('интерфейс: шаблон хранит изделие целиком, а не только схему', () => {
  const save = APP.slice(APP.indexOf('async function saveCurrentAsTemplate'),
    APP.indexOf('/**', APP.indexOf('async function saveCurrentAsTemplate')));
  assert.match(save, /buildProduct\(\)/, 'в шаблон уходит то же изделие, что и в заказ');
  const apply = APP.slice(APP.indexOf('async function applyTemplateToBuilder'),
    APP.indexOf('/** База шаблонов:'));
  assert.match(apply, /applyBuilderSystem\(sysId, \{ force: true \}\)/, 'система шаблона');
  assert.match(apply, /attachSchemaDefaults\(clone\)/, 'схема клонируется и применяется');
  assert.match(apply, /applyItemColors\(payload\.colors\)/, 'цвета снаружи и изнутри');
  assert.match(apply, /setSizeOptions\(payload\.sizeOptions\)/, 'правило габарита и площади');
  assert.match(apply, /setCornerOptions\(payload\.cornerOptions\)/, 'соединение углов');
  assert.match(apply, /setConstructive\(payload\.constructive\)/, 'ширины профилей');
  // Схему шаблона не портим: правим копию.
  assert.match(apply, /JSON\.parse\(JSON\.stringify\(schema\)\)/, 'схема клонируется');
});

test('интерфейс: в списке шаблонов есть мини-эскиз', () => {
  // Эскиз рисуем тем же makeThumb, что и позиции заказа: сохранённый шаблон и
  // окно в заказе должны выглядеть одинаково.
  assert.match(APP, /function templateThumb\(tpl\)/, 'хелпер эскиза шаблона');
  assert.match(APP, /makeThumb\(preview\.schema, 84, 64, templatePalette\(preview\), preview\.constructive\)/,
    'эскиз по схеме, цветам и ширинам профилей шаблона');
  assert.match(APP, /function templatePalette\(preview\)/, 'палитра по цветам изделия');
  assert.match(APP, /templateThumb\(t\)/, 'эскиз вставляется в строку списка');
  // Данные эскиза приходят списком: отдельный запрос на каждую строку не нужен.
  assert.match(APP, /const preview = tpl\?\.preview;/, 'схема берётся из миниатюры списка');
  assert.match(CSS, /\.tpl-thumb \{/, 'стиль эскиза');
  assert.match(CSS, /\.tpl-thumb\.is-empty/, 'состояние без схемы');
});

test('интерфейс: у окна шаблонов есть стили', () => {
  for (const cls of ['.tb-btn-text', '.tpl-box', '.tpl-form', '.tpl-save', '.tpl-row', '.tpl-meta', '.tpl-insert', '.tpl-del']) {
    assert.ok(CSS.includes(cls), `стиль ${cls}`);
  }
});
