/**
 * Версия приложения в верхнем баре.
 *
 * Версия должна быть одна на всю программу: сервер берёт её из package.json,
 * интерфейс показывает ту, что прислал сервер. Раньше номер был захардкожен в
 * ответе /api/health, и при выпуске он расходился с package.json — здесь это
 * и проверяем.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { appVersion, resetVersionCache } from '../src/app/version.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

test('версия: совпадает с package.json', () => {
  resetVersionCache();
  assert.equal(appVersion(), pkg.version);
});

test('версия: в формате x.y.z', () => {
  resetVersionCache();
  assert.match(appVersion(), /^\d+\.\d+\.\d+$/, 'версия читаемая человеком');
});

test('версия: не захардкожена в ответе /api/health', () => {
  // Именно эта ошибка и была: номер в коде отставал от package.json.
  const server = readFileSync(join(ROOT, 'src', 'app', 'server.js'), 'utf8');
  const health = server.slice(server.indexOf("path === '/api/health'"), server.indexOf("path === '/api/health'") + 400);
  assert.ok(health.includes('appVersion()'), 'health отдаёт версию из package.json');
  assert.ok(!/version:\s*'\d+\.\d+\.\d+'/.test(health), 'в health нет захардкоженной версии');
});

test('версия: сервер отдаёт её вместе с профилем', () => {
  // Интерфейс показывает версию, не делая отдельный запрос к /api/health.
  const server = readFileSync(join(ROOT, 'src', 'app', 'server.js'), 'utf8');
  const i = server.indexOf("path === '/api/auth/me'");
  assert.ok(i > 0, 'маршрут /api/auth/me есть');
  const block = server.slice(i, i + 500);
  assert.ok(block.includes('appVersion()'), 'в ответе есть версия');
});

test('версия: кэш не мешает перечитать после сброса', () => {
  resetVersionCache();
  const first = appVersion();
  const second = appVersion();
  assert.equal(first, second, 'повторный вызов даёт то же значение');
  resetVersionCache();
  assert.equal(appVersion(), pkg.version, 'после сброса читается заново');
});

test('версия: в интерфейсе показывается плашка', () => {
  // Без элемента в разметке функция показа версии молча ничего не делает.
  const html = readFileSync(join(ROOT, 'public', 'index.html'), 'utf8');
  assert.ok(html.includes('id="app-version"'), 'элемент версии в верхнем баре');
  const app = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
  assert.ok(app.includes('function showVersion('), 'функция показа есть');
  assert.ok(/showVersion\(me\.version\)/.test(app), 'версия берётся из ответа сервера');
});

test('версия: package.json и README не расходятся', () => {
  // README — первое, что читают при обновлении: версия в нём должна быть та же.
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  const mentioned = readme.match(/\b\d+\.\d+\.\d+\b/g) ?? [];
  if (mentioned.length) {
    assert.ok(mentioned.includes(pkg.version), `версия ${pkg.version} упомянута в README`);
  }
});
