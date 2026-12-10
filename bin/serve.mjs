#!/usr/bin/env node
/**
 * Запуск HTTP API «ОкнаПрофи».
 *
 *   node bin/serve.mjs                  # :3000, файл data/oknaprofi.db
 *   PORT=8080 DB=:memory: node bin/serve.mjs
 *   node bin/serve.mjs --seed           # загрузить демо-каталог перед стартом
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDatabase, tx, upsertProfileSystem, upsertCatalogItem } from '../src/store/db.js';
import { createServer } from '../src/app/server.js';
import { countUsers, createUser } from '../src/auth/auth.js';
import { randomBytes } from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const PORT = Number(process.env.PORT ?? 3000);
const DB_PATH = process.env.DB ?? join(ROOT, 'data', 'oknaprofi.db');
const seed = process.argv.includes('--seed');

const db = openDatabase(DB_PATH);

if (seed) {
  // Демо-каталог лежит в seed/, а не в data/: папка data/ в репозиторий не
  // входит (там рабочая база и кэш), поэтому после `git clone` её нет.
  // Каталог нужен, чтобы свежий клон сразу запускался с рабочими
  // справочниками, а не с пустыми таблицами.
  const catalogPath = join(ROOT, 'seed', 'demo-catalog.json');
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  tx(db, () => {
    for (const ps of Object.values(catalog.profileSystems ?? {})) upsertProfileSystem(db, ps);
    for (const p of Object.values(catalog.profiles ?? {})) upsertCatalogItem(db, 'profile', p);
    for (const h of Object.values(catalog.hardware ?? {})) upsertCatalogItem(db, 'hardware', h);
    for (const g of Object.values(catalog.glazing ?? {})) upsertCatalogItem(db, 'glazing', g);
  });
  console.log(`[oknaprofi] демо-каталог загружен в ${DB_PATH}`);
}

const server = createServer(db);

// Первый запуск: создать администратора.
if (countUsers(db) === 0) {
  const password = process.env.OKNAPROFI_ADMIN_PASSWORD || randomBytes(9).toString('base64url');
  createUser(db, { login: 'admin', name: 'Администратор', role: 'admin', password });
  console.log('');
  console.log('  ┌─────────────────────────────────────────────────────────');
  console.log('  │ Создан администратор');
  console.log(`  │   логин:  admin`);
  console.log(`  │   пароль: ${password}`);
  console.log('  │ Смените пароль или задайте OKNAPROFI_ADMIN_PASSWORD заранее.');
  console.log('  └─────────────────────────────────────────────────────────');
  console.log('');
}

server.listen(PORT, () => {
  // Без аргумента-хоста Node слушает все интерфейсы (0.0.0.0) — это нужно в
  // контейнере: при bind на 127.0.0.1 снаружи контейнера порт был бы недоступен.
  // В сообщении показываем оба адреса, иначе при отладке деплоя кажется,
  // что сервер доступен только локально.
  console.log(`[oknaprofi] API слушает порт ${PORT} на всех интерфейсах`
    + ` (локально http://127.0.0.1:${PORT}, база: ${DB_PATH})`);
});

const shutdown = (signal) => {
  console.log(`\n[oknaprofi] ${signal}, останавливаюсь…`);
  server.close(() => { try { db.close(); } catch {} process.exit(0); });
  setTimeout(() => process.exit(1), 5000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
