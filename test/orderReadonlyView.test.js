import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Просмотр окна из заказа, закрытого на запись.
 *
 * «Согласовано» и «В производство» запрещают запись в заказ, но не должны
 * запрещать посмотреть изделие: окно открывается в конструкторе, его можно
 * крутить, разбирать, строить заново — только сохранить нельзя. Копирование
 * в новый заказ остаётся доступным, иначе изделие нельзя взять в работу.
 */

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const serverSrc = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
const cssSrc = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');

test('просмотр: состояние readonly объявлено в конструкторе', () => {
  // Поле объявлено в builder и инициализировано false; после него в объекте
  // могут идти другие поля, поэтому проверяем именно объявление.
  assert.match(appSrc, /readonly:\s*false,/, 'поле в state.builder');
  assert.match(appSrc, /builder:\s*\{[\s\S]{0,1200}?readonly:\s*false,/, 'именно внутри builder');
});

test('просмотр: openItemInBuilder запоминает режим из заказа', () => {
  assert.match(appSrc, /state\.builder\.readonly = Boolean\(order\.readonly\)/);
});

test('просмотр: режим сбрасывается при отвязке от заказа', () => {
  const resets = appSrc.match(/state\.builder\.readonly = false/g) ?? [];
  assert.ok(resets.length >= 4, `ожидали минимум 4 сброса, нашли ${resets.length}`);
});

test('просмотр: сохранение заблокировано в интерфейсе', () => {
  assert.match(appSrc, /function updateReadonlyUi/, 'есть функция обновления UI');
  assert.match(appSrc, /btn\.classList\.toggle\('is-locked', ro\)/, 'кнопки гасятся классом');
  // Кнопка «Рассчитать и записать» из тулбара убрана — сохранение живёт в
  // правой панели. Гасим то, что осталось: добавление окна в заказ.
  assert.match(appSrc, /\['#tb-add-item'\]/, 'гасим добавление окна в заказ');
  // disabled не используем: на отключённой кнопке браузер не показывает title
  assert.ok(!/btn\.disabled = ro/.test(appSrc), 'кнопка остаётся кликабельной');
  assert.match(appSrc, /aria-disabled/, 'состояние объявлено для скринридера');
});

test('просмотр: saveOrder отказывает в закрытом заказе', () => {
  const at = appSrc.indexOf('async function saveOrder()');
  assert.ok(at > 0);
  const body = appSrc.slice(at, at + 700);
  assert.match(body, /if \(state\.builder\.readonly\)/, 'проверка стоит в начале');
  assert.match(body, /сохранение запрещено/);
});

test('просмотр: addItemToOrder отказывает в закрытом заказе', () => {
  const at = appSrc.indexOf('async function addItemToOrder()');
  const body = appSrc.slice(at, at + 400);
  assert.match(body, /if \(state\.builder\.readonly\)/);
  assert.match(body, /добавить окно нельзя/);
});

test('просмотр: подпись в тулбаре говорит о просмотре', () => {
  assert.match(appSrc, /· просмотр`/);
  assert.match(appSrc, /is-readonly/);
});

test('просмотр: кнопка «в конструктор» не заблокирована статусом', () => {
  // disabled зависит только от наличия схемы, но не от locked
  assert.match(appSrc, /\{ disabled: !hasSchema \},\s*\n\s*\)\);/, 'карандаш активен и в закрытом заказе');
  assert.ok(!/disabled: !hasSchema \|\| locked/.test(appSrc), 'прежняя блокировка убрана');
});

test('просмотр: копирование доступно и в закрытом заказе', () => {
  assert.match(appSrc, /if \(isManager\) \{/, 'копирование по роли, не по статусу');
  assert.match(appSrc, /Скопировать окно в новый заказ/, 'подсказка для закрытого заказа');
});

test('просмотр: удаление окна в закрытом заказе недоступно', () => {
  const at = appSrc.indexOf("actions.append(iconButton('copy'");
  const body = appSrc.slice(at, at + 600);
  assert.match(body, /if \(canEdit\) \{[\s\S]*?'trash'/, 'удаление под canEdit');
});

test('просмотр: копия в новый заказ создаёт заказ на сервере', () => {
  assert.match(serverSrc, /if \(body\.newOrder\) \{/, 'ветка нового заказа');
  assert.match(serverSrc, /store\.nextOrderNumber\(db\)/, 'номер берётся из счётчика');
  assert.match(serverSrc, /store\.copyOrderItem\(db, order\.id, itemId, id\)/, 'позиция копируется');
  assert.match(serverSrc, /created: true/, 'клиент узнаёт о создании');
  // Новый заказ создаётся в черновике — проверка записи к нему не применяется
  assert.match(serverSrc, /status: 'draft'/, 'новый заказ — черновик');
});

test('просмотр: копия в новый заказ не требует права записи в источник', () => {
  const at = serverSrc.indexOf('if (body.newOrder) {');
  const end = serverSrc.indexOf('const targetKey = body.targetOrder', at);
  const body = serverSrc.slice(at, end);
  assert.ok(!/requireWritable/.test(body), 'в ветке нового заказа нет проверки записи');
});

test('просмотр: клиент шлёт newOrder для закрытого заказа', () => {
  assert.match(appSrc, /locked \? \{ newOrder: true \} : \{\}/, 'пустой ввод → новый заказ');
  assert.match(appSrc, /data\.created/, 'обрабатывается ответ о создании');
});

test('просмотр: подсветка просмотра в тулбаре видна поверх подсветки правки', () => {
  assert.match(cssSrc, /\.tb-order\.is-editing\.is-readonly/, 'селектор специфичнее is-editing');
  assert.match(cssSrc, /\.tb-btn\.is-locked/, 'стиль заблокированной кнопки');
});
