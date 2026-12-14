/**
 * Версия приложения — из package.json, а не из константы в коде.
 *
 * Раньше версия была захардкожена в ответе /api/health, и при выпуске новой
 * версии её забывали обновлять: сервер продолжал рапортовать старый номер.
 * Теперь единственный источник — package.json, а сервер и интерфейс читают
 * версию оттуда.
 *
 * Файл читается один раз за процесс: package.json на диске меняется только
 * при обновлении программы, а на каждый запрос к /api/health читать его с
 * диска незачем.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Корень проекта: от этого файла (src/app) на два уровня вверх. */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

let cached = null;

/**
 * Версия приложения, например «0.3.0».
 *
 * Если package.json недоступен или в нём нет поля version, отдаём «0.0.0»:
 * отсутствие версии не повод ронять сервер.
 *
 * @returns {string}
 */
export function appVersion() {
  if (cached !== null) return cached;
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    cached = typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '0.0.0';
  } catch {
    cached = '0.0.0';
  }
  return cached;
}

/** Сбросить кэш версии — нужен тестам, которые подменяют package.json. */
export function resetVersionCache() {
  cached = null;
}
