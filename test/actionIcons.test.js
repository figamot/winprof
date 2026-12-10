import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Действия в списках — кнопки с пиктограммами вместо текстовых ссылок.
 *
 * Раньше в строке заказа стояло шесть подписей подряд («в конструктор»,
 * «копировать», «удалить»), и строка расползалась на пол-экрана. Проверяем,
 * что подписи заменены иконками, а доступность не потеряна.
 */

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const cssSrc = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');

test('пиктограммы: набор ICON_PATHS содержит все нужные действия', () => {
  for (const name of ['edit', 'copy', 'trash', 'open', 'pdf', 'restore']) {
    assert.match(appSrc, new RegExp(`${name}: '<`), `иконка ${name} объявлена`);
  }
});

test('пиктограммы: iconButton отдаёт кнопку с title и aria-label', () => {
  assert.match(appSrc, /function iconButton\(name, label, onclick, opts = \{\}\)/);
  assert.match(appSrc, /title: label/, 'подпись уходит в title');
  assert.match(appSrc, /'aria-label': label/, 'подпись уходит в aria-label');
});

test('пиктограммы: SVG рисуется через currentColor', () => {
  assert.match(appSrc, /stroke="currentColor"/, 'иконка наследует цвет кнопки');
  assert.match(appSrc, /aria-hidden="true"/, 'иконка скрыта от скринридера');
});

test('пиктограммы: PDF остаётся ссылкой, чтобы работал Ctrl+клик', () => {
  assert.match(appSrc, /if \(opts\.href\)/, 'ветка ссылки есть');
  assert.match(appSrc, /rel: 'noopener'/, 'внешняя вкладка без opener');
});

test('пиктограммы: в позициях заказа нет текстовых ссылок действий', () => {
  assert.ok(!/}, 'в конструктор'\)/.test(appSrc), 'нет текста «в конструктор»');
  assert.ok(!/}, 'копировать'\)/.test(appSrc), 'нет текста «копировать»');
});

test('пиктограммы: в списке заказов нет текстовых ссылок действий', () => {
  assert.ok(!/}, 'открыть'\)/.test(appSrc), 'нет текста «открыть»');
  assert.ok(!/}, 'PDF'\)/.test(appSrc), 'нет текста «PDF»');
  assert.ok(!/}, 'восстановить'\)/.test(appSrc), 'нет текста «восстановить»');
});

test('пиктограммы: все шесть действий вызывают iconButton', () => {
  for (const name of ['edit', 'copy', 'trash', 'open', 'pdf', 'restore']) {
    assert.match(appSrc, new RegExp(`iconButton\\(\\s*'${name}'`), `${name} используется`);
  }
});

test('пиктограммы: кнопки-иконки не растягивают колонку таблицы', () => {
  // display:flex на <td> уже ломал ширину колонки — на этом спотыкались
  assert.ok(!/\.row-actions\s*\{[^}]*display:\s*flex/.test(cssSrc),
    'на ячейке не должно быть display:flex');
  assert.match(cssSrc, /\.row-actions \{ white-space: nowrap; \}/);
});

test('пиктограммы: стили кнопки задают размер и состояния', () => {
  assert.match(cssSrc, /\.icon-btn \{[^}]*width: 26px/, 'квадратная кнопка');
  assert.match(cssSrc, /\.icon-btn:hover/, 'есть наведение');
  assert.match(cssSrc, /\.icon-btn:focus-visible/, 'есть видимый фокус для клавиатуры');
  assert.match(cssSrc, /\.icon-btn:disabled/, 'есть состояние «недоступно»');
  assert.match(cssSrc, /\.icon-btn\.danger:hover/, 'удаление выделено красным');
});
