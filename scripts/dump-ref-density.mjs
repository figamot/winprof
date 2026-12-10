/**
 * Выгрузить массу заполнений (кг/м²) из эталонной системы.
 *
 * В каталоге эталона масса единицы площади заполнения лежит в поле `density`
 * у `cat.nom` — это и есть кг/м². Проверяется физикой: стеклопакет
 * 6-16-4-14-4 содержит 14 мм стекла, а стекло весит 2500 кг/м³, то есть
 * 0,014 × 2500 = 35 кг/м² — ровно то, что записано в `density`.
 *
 * Скрипт качает партиции `cat.nom` и `cat.inserts`, оставляет только записи с
 * ненулевой плотностью и складывает их в data/ref-density.json.
 *
 * Запуск: node scripts/dump-ref-density.mjs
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
if (authRes.status !== 200) {
  console.error(`авторизация: HTTP ${authRes.status}`);
  process.exit(1);
}
console.log('вход выполнен');

/** Загрузить партицию с фильтром по классу. */
async function loadClass(klass) {
  const path = `/couchdb/mdm/${encodeURIComponent(zone)}/other`;
  const res = await fetch(`${baseUrl}${path}`, { headers: { ...headers, types: klass } });
  if (res.status !== 200) {
    console.error(`${klass}: HTTP ${res.status}`);
    return [];
  }
  const data = JSON.parse(await res.text());
  const docs = Array.isArray(data) ? data : (data.docs ?? data.rows ?? []);
  console.log(`${klass}: ${docs.length} документов`);
  return docs;
}

const result = {};

for (const klass of ['cat.nom', 'cat.inserts']) {
  for (const doc of await loadClass(klass)) {
    const ref = doc.ref;
    if (!ref) continue;
    const density = Number(doc.density);
    result[ref] = {
      klass,
      id: doc.id ?? null,
      name: doc.name ?? null,
      density: Number.isFinite(density) ? density : 0,
      thickness: Number(doc.thickness) || 0,
      elm_type: doc.elm_type ?? null,
    };
  }
}

const withDensity = Object.entries(result).filter(([, v]) => v.density > 0);
console.log(`\nвсего записей: ${Object.keys(result).length}`);
console.log(`с плотностью > 0: ${withDensity.length}`);

// Распределение плотностей — чтобы видеть, что значения осмысленные
const dist = new Map();
for (const [, v] of withDensity) dist.set(v.density, (dist.get(v.density) || 0) + 1);
console.log('распределение плотности:');
for (const [d, n] of [...dist.entries()].sort((a, b) => a[0] - b[0])) {
  console.log(`  ${String(d).padStart(5)} кг/м² — ${n} записей`);
}

const out = join(ROOT, 'data', 'ref-density.json');
writeFileSync(out, JSON.stringify(result, null, 1), 'utf8');
console.log(`\nзаписано: ${out}`);
