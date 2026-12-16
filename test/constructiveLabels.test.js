/**
 * Названия настроек конструктива: правка подписей в панели.
 *
 * Поля «Профиль рамы, ширина», «Штапик: отступ…» и заголовки разделов были
 * зашиты в интерфейсе. Теперь их можно переименовать под свою технологию —
 * у каждой системы свои названия. Хранятся они в текстовой таблице
 * конструктива (constructive_colors, ключи label_*), поэтому переезжают вместе
 * с системой при копировании и обмене; на расчёт не влияют.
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
const SERVER = readFileSync(join(__dirname, '..', 'src', 'app', 'server.js'), 'utf8');
const STORE = readFileSync(join(__dirname, '..', 'src', 'store', 'systems.js'), 'utf8');

// ─── Интерфейс: кнопка и окно ─────────────────────────────────────────

test('интерфейс: кнопка «Названия» в заголовке конструктива', () => {
  const panel = HTML.slice(HTML.indexOf('id="constructive-panel"'), HTML.indexOf('id="visual-settings"'));
  assert.match(panel, /id="btn-constructive-labels"/, 'кнопка есть в панели');
  assert.match(panel, /✎ Названия/, 'подпись кнопки');
  // Кнопка внутри сворачиваемого заголовка: клик не должен закрывать панель.
  const handler = APP.slice(APP.indexOf("'#btn-constructive-labels'"));
  assert.match(handler.slice(0, 400), /e\.preventDefault\(\)/, 'не сворачивает панель');
  assert.match(handler.slice(0, 400), /e\.stopPropagation\(\)/, 'клик не доходит до summary');
  assert.match(handler.slice(0, 400), /openConstructiveLabels\(\)/, 'открывает окно');
});

test('интерфейс: окно названий собирает все поля конструктива', () => {
  const fn = APP.slice(APP.indexOf('function constructiveLabelGroups('));
  const body = fn.slice(0, 4500);
  assert.match(body, /CONSTRUCTIVE_GROUPS\.map/, 'поля разделов из той же константы, что и панель');
  assert.match(body, /check_attachInSize/, 'галочка доборов');
  assert.match(body, /group_/, 'названия разделов');
  assert.match(body, /corner_frame/, 'строки соединения углов');
  assert.match(body, /visual_/, 'подписи ползунков объёма');
  assert.match(body, /color_woodColor/, 'подписи цветов и текстур');
});

test('интерфейс: переопределённое название подменяет подпись в панели', () => {
  const helper = APP.slice(APP.indexOf('function constructiveLabel('));
  assert.match(helper.slice(0, 500), /state\.constructiveLabels\?\.\[key\]/, 'читает переопределение');
  assert.match(helper.slice(0, 500), /custom\.trim\(\)\) \? custom : fallback/, 'пустое — по умолчанию');

  const grid = APP.slice(APP.indexOf('function renderConstructiveGrid('), APP.indexOf('let constructiveDirty'));
  assert.match(grid, /constructiveLabel\(key, CONSTRUCTIVE_LABELS\[key\] \|\| key\)/, 'подпись поля');
  assert.match(grid, /constructiveLabel\('group_' \+ g\.key, g\.title\)/, 'заголовок раздела');
  assert.match(grid, /const titleText = constructiveLabel\(titleKey, title\)/, 'строка соединения углов');
  assert.match(grid, /constructiveLabel\('check_cornerCut', 'Обрезать по углу'\)/, 'галочка обрезки');
  assert.match(grid, /constructiveLabel\('check_onlayOutline', 'Показывать контур накладок'\)/, 'галочка контура');

  const visual = APP.slice(APP.indexOf('function renderVisualSettings('), APP.indexOf('function constructiveLabelGroups('));
  assert.match(visual, /constructiveLabel\('group_' \+ group\.key, group\.title\)/, 'заголовки объёма');
  assert.match(visual, /constructiveLabel\('visual_' \+ key, VISUAL_LABELS\[key\] \|\| key\)/, 'подписи ползунков');

  const colors = APP.slice(APP.indexOf('function renderColorSettings('), APP.indexOf('function markConstructiveDirty('));
  assert.match(colors, /constructiveLabel\('color_woodColor', 'Цвет дерева'\)/, 'подпись цвета дерева');
  assert.match(colors, /constructiveLabel\('group_colorRal', 'Алюминиевые накладки \(RAL\)'\)/, 'заголовок RAL');
});

test('интерфейс: окно сохраняет названия и умеет их сбросить', () => {
  const fn = APP.slice(APP.indexOf('function openConstructiveLabels('));
  const body = fn.slice(0, 6500);
  assert.match(body, /state\.builder\.systemRef/, 'работает с выбранной системой');
  assert.match(body, /Система «\$\{systemName\}»/, 'подписано, чья система');
  assert.match(body, /constructiveLabelGroups\(\)/, 'строит поля по реестру');
  assert.match(body, /labels-row/, 'строки формы');
  assert.match(body, /Сбросить названия/, 'кнопка сброса переопределений');
  assert.match(body, /state\.constructiveLabels = labels/, 'запоминает переопределения');
  assert.match(body, /text !== def/, 'совпавшее с исходным не хранится');
  assert.match(body, /await saveConstructive\(\)/, 'сразу сохраняет конструктив');
  assert.match(body, /renderConstructiveGrid\(\)[\s\S]{0,200}renderVisualSettings\(\)[\s\S]{0,200}renderColorSettings\(\)/,
    'перерисовывает панель после сохранения');
});

test('интерфейс: загрузка, сохранение и сброс конструктива включают названия', () => {
  const load = APP.slice(APP.indexOf('async function loadConstructive('), APP.indexOf('async function saveConstructive('));
  assert.match(load, /state\.constructiveLabels = \(data\.labels/, 'читает названия при загрузке');
  const save = APP.slice(APP.indexOf('async function saveConstructive('), APP.indexOf('function attachSchemaDefaults('));
  assert.match(save, /labels: \{ \.\.\.state\.constructiveLabels \}/, 'отправляет названия вместе с размерами');
  const reset = APP.slice(APP.indexOf('function resetConstructiveState('), APP.indexOf('async function loadConstructive('));
  assert.match(reset, /state\.constructiveLabels = \{\}/, 'сброс состояния при смене системы');
  const resetBtn = APP.slice(APP.indexOf("'#btn-constructive-reset'"));
  assert.match(resetBtn.slice(0, 500), /state\.constructiveLabels = \{\}/, 'кнопка «Сбросить» возвращает подписи по умолчанию');
});

test('интерфейс: стили окна названий', () => {
  assert.match(CSS, /\.constructive-summary/, 'заголовок с кнопкой');
  assert.match(CSS, /\.labels-box/, 'окно шире обычного выбора');
  assert.match(CSS, /\.labels-body/, 'прокручиваемая часть');
  assert.match(CSS, /\.labels-row/, 'строка «подпись по умолчанию — поле»');
  assert.match(CSS, /\.labels-input/, 'поле ввода');
  assert.match(CSS, /\.labels-actions/, 'кнопки окна');
});

// ─── Сервер и хранилище ───────────────────────────────────────────────

test('хранилище: названия лежат в текстовой таблице с префиксом label_', () => {
  assert.match(STORE, /r\.key\.startsWith\('label_'\)/, 'чтение отделяет названия от цветов');
  assert.match(STORE, /labels\[r\.key\.slice\(6\)\] = text/, 'префикс снимается при чтении');
  assert.match(STORE, /substr\(key, 1, 6\) = 'label_'/, 'сохранение заменяет весь набор названий');
  assert.match(STORE, /updLabel\.run\(systemId, `label_\$\{k\}`, text, now\)/, 'запись с префиксом');
});

test('сервер: конструктив отдаёт названия и принимает их', () => {
  assert.match(SERVER, /const \{ values, colors, labels \} = getConstructive\(db, systemId\)/, 'читает из хранилища');
  assert.match(SERVER, /values, colors, labels \}/, 'возвращает клиенту');
  const put = SERVER.slice(SERVER.indexOf("method === 'PUT' && path === '/api/constructive'"));
  assert.match(put.slice(0, 500), /saveConstructive\(db, systemId, body\)/, 'названия сохраняются вместе с телом запроса');
});
