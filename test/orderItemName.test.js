import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Имя позиции заказа при пересохранении окна.
 *
 * Регрессия: конструктор собирает product из схемы, а имя позиции живёт в
 * заказе. Раньше product.name не передавался, сервер подставлял «Изделие»,
 * и отредактированное окно теряло название (в OP-000066 так пропало «ББ-9»).
 * Проверяем обе половины исправления — клиентскую и серверную.
 */

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const serverSrc = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');

test('имя позиции: buildProduct передаёт name из состояния конструктора', () => {
  assert.match(appSrc, /name: state\.builder\.itemName \|\| undefined/,
    'buildProduct отдаёт имя позиции');
});

test('имя позиции: openItemInBuilder запоминает название', () => {
  assert.match(appSrc, /state\.builder\.itemName = item\.name \?\? null/,
    'при открытии окна имя сохраняется в состоянии');
});

test('имя позиции: itemName объявлен в state.builder', () => {
  assert.match(appSrc, /itemName: null,\s+\/\/ название позиции/,
    'поле объявлено');
});

test('имя позиции: контекст заказа сбрасывает itemName', () => {
  // detachOrderContext, newBlankTemplate, archiveOrder, removeOrderItem
  const resets = appSrc.match(/state\.builder\.itemName = null/g) ?? [];
  assert.ok(resets.length >= 4, `ожидали минимум 4 сброса, нашли ${resets.length}`);
});

test('имя позиции: сервер сохраняет прежнее имя при PUT без name', () => {
  assert.match(serverSrc, /if \(!body\?\.product\?\.name && existing\.name\) p\.item\.name = existing\.name;/,
    'сервер не затирает имя на «Изделие»');
});

test('имя позиции: серверная подстановка стоит после prepareOrderItem', () => {
  const prep = serverSrc.indexOf('const p = prepareOrderItem(db, body);');
  const guard = serverSrc.indexOf('if (!body?.product?.name && existing.name) p.item.name = existing.name;');
  assert.ok(prep > 0 && guard > prep, 'проверка идёт после расчёта позиции');
});

test('имя позиции: fallback «Изделие» остаётся для новых изделий', () => {
  assert.match(serverSrc, /name: product\.name \?\? 'Изделие'/,
    'новое изделие без имени по-прежнему получает «Изделие»');
});
