/**
 * Выгрузить из эталона массу заполнений вместе с формулой стеклопакета.
 *
 * `density` в каталоге — масса квадратного метра, кг/м². Но у части позиций
 * она не заполнена, хотя тот же стеклопакет встречается в каталоге под другим
 * наименованием и с массой. Чтобы найти такие пары, кроме `name` тянем
 * `name_full` — там записан чистый состав без толщины изделия и бренда:
 * «(6VLt)-18Al-(4M1)-18AL-(4M1)». Состав однозначно определяет массу:
 * суммарная толщина стекла × 2500 кг/м³.
 *
 * Запуск: node scripts/dump-ref-density2.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const envFile = join(process.env.USERPROFILE || process.env.HOME || '', '.config', 'brusnika', '.env.prod');

const env = {};
for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
  const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/.exec(line);
  if (!m) continue;
  let v = m[2].trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  env[m[1]] = v;
}

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const baseUrl = env.BRUSNIKA_URL;
const zone = env.BRUSNIKA_ZONE || '27';
const auth = `Basic ${Buffer.from(`${env.BRUSNIKA_LOGIN}:${env.BRUSNIKA_PASSWORD}`, 'utf8').toString('base64')}`;
const headers = { Authorization: auth, zone };

const authRes = await fetch(`${baseUrl}/auth/couchdb`, {
  method: 'POST',
  headers: { ...headers, 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: env.BRUSNIKA_LOGIN, password: env.BRUSNIKA_PASSWORD }),
});
if (authRes.status !== 200) { console.error(`авторизация: ${authRes.status}`); process.exit(1); }
console.log('вход выполнен');

const result = {};

for (const klass of ['cat.nom', 'cat.inserts']) {
  const url = `${baseUrl}/couchdb/mdm/${encodeURIComponent(zone)}/other`;
  const res = await fetch(url, { headers: { ...headers, types: klass } });
  if (res.status !== 200) { console.error(`${klass}: HTTP ${res.status}`); continue; }

  // Ответ может быть как массивом, так и JSON-строками подряд — читаем потоком
  const text = await res.text();
  let docs = [];
  try {
    const data = JSON.parse(text);
    docs = Array.isArray(data) ? data : (data.docs ?? data.rows ?? []);
  } catch {
    // Построчный JSON: по одному документу на строку
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      try { docs.push(JSON.parse(t)); } catch { /* пропускаем обрывок */ }
    }
  }
  console.log(`${klass}: ${docs.length} документов`);

  for (const doc of docs) {
    if (!doc?.ref) continue;
    result[doc.ref] = {
      klass,
      id: doc.id ?? null,
      name: doc.name ?? null,
      name_full: doc.name_full ?? null,
      article: doc.article ?? null,
      density: Number(doc.density) || 0,
      thickness: Number(doc.thickness) || 0,
      elm_type: doc.elm_type ?? null,
      is_folder: Boolean(doc.is_folder),
    };
  }
}

const withDensity = Object.values(result).filter((d) => d.density > 0 && !d.is_folder);
console.log(`\nвсего записей: ${Object.keys(result).length}`);
console.log(`с плотностью > 0: ${withDensity.length}`);
console.log(`с name_full: ${Object.values(result).filter((d) => d.name_full).length}`);

const out = join(ROOT, 'data', 'ref-density2.json');
writeFileSync(out, JSON.stringify(result, null, 1), 'utf8');
console.log(`записано: ${out}`);
