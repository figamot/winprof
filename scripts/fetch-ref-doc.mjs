/**
 * Получить документ эталонной базы целиком, минуя MCP.
 *
 * Зачем: MCP-инструменты обрезают ответ по размеру (25 000 символов), а
 * спецификация изделия — это 80–90 тысяч символов. Для сверки расчёта нужна
 * она целиком, поэтому здесь прямой запрос к эталону тем же способом, что и у
 * MCP-сервера: Basic-авторизация через /auth/couchdb, затем MDM-поток
 * `/couchdb/mdm/<зона>/<партиция>` с заголовком `types`, который сужает
 * выборку до нужного класса.
 *
 * Учётные данные берутся из env-файла, как у MCP-сервера; в коде их нет.
 *
 * Запуск:
 *   node scripts/fetch-ref-doc.mjs <ref> --class cat.characteristics
 *   node scripts/fetch-ref-doc.mjs <ref> --class cat.characteristics --out data/x.json
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i > 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const ref = argv[0];
if (!ref) {
  console.error('укажите ref документа');
  process.exit(2);
}

const klass = argOf('class', 'cat.characteristics');
const zone = argOf('zone', '27');
const partition = argOf('partition', 'other');
const out = argOf('out', null);
const envFile = argOf('env', join(process.env.USERPROFILE || process.env.HOME || '',
  '.config', 'brusnika', zone === '27' ? '.env.prod' : '.env'));

// ─── Чтение env-файла ───
const env = {};
for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
  const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/.exec(line);
  if (!m) continue;
  let value = m[2].trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  }
  env[m[1]] = value;
}

const baseUrl = env.BRUSNIKA_URL;
const login = env.BRUSNIKA_LOGIN;
const password = env.BRUSNIKA_PASSWORD;
if (!baseUrl || !login || !password) {
  console.error(`в ${envFile} нет BRUSNIKA_URL / BRUSNIKA_LOGIN / BRUSNIKA_PASSWORD`);
  process.exit(1);
}

const auth = `Basic ${Buffer.from(`${login}:${password}`, 'utf8').toString('base64')}`;
const headers = { Authorization: auth, zone: String(zone) };

// Эталон использует самоподписанный сертификат
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

async function main() {
  // Вход: без него CouchDB не отдаст данные закрытой зоны
  const authRes = await fetch(`${baseUrl}/auth/couchdb`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: login, password }),
  });
  if (authRes.status !== 200) {
    console.error(`авторизация: HTTP ${authRes.status} ${(await authRes.text()).slice(0, 300)}`);
    process.exit(1);
  }
  console.log(`вход выполнен (HTTP ${authRes.status})`);

  // Партиция MDM. Заголовок types сужает выборку до одного класса — иначе
  // ответ на сотни мегабайт.
  const path = `/couchdb/mdm/${encodeURIComponent(zone)}/${encodeURIComponent(partition)}`;
  const res = await fetch(`${baseUrl}${path}`, {
    headers: { ...headers, types: klass },
  });
  if (res.status !== 200) {
    console.error(`MDM: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
    process.exit(1);
  }
  const text = await res.text();
  console.log(`партиция ${partition} / ${klass}: ${(text.length / 1024).toFixed(0)} КБ`);

  const data = JSON.parse(text);
  const docs = Array.isArray(data) ? data : (data.docs ?? data.rows ?? []);
  console.log(`  документов в выборке: ${docs.length}`);

  const doc = docs.find((d) => d.ref === ref || d._id === ref);
  if (!doc) {
    console.error(`документ с ref=${ref} не найден`);
    // Подскажем, что есть, чтобы не гадать
    const sample = docs.slice(0, 3).map((d) => `${d._id ?? '?'} ref=${d.ref ?? '?'} ${String(d.name ?? '').slice(0, 30)}`);
    console.error('  первые документы:', sample);
    process.exit(1);
  }

  const spec = Array.isArray(doc.specification) ? doc.specification : [];
  console.log(`\nдокумент: ${doc.name ?? doc._id}`);
  console.log(`  размер: ${JSON.stringify(doc).length} символов | строк спецификации: ${spec.length}`);
  console.log(`  контуров: ${doc.constructions?.length ?? 0} | стёкол: ${doc.glasses?.length ?? 0}`);

  if (out) {
    writeFileSync(out, JSON.stringify(doc, null, 1), 'utf8');
    console.log(`  записано: ${out}`);
  }
  return doc;
}

const doc = await main();

if (doc) {
  const spec = doc.specification ?? [];
  const fields = new Set();
  for (const r of spec) for (const k of Object.keys(r)) fields.add(k);
  console.log('\nполя строки спецификации:', [...fields].sort().join(', '));
  console.log('\nконтуры с фурнитурой:');
  for (const c of doc.constructions ?? []) {
    if (c.furn) console.log(`  cnstr=${c.cnstr} kind=${c.kind} ${c.w}x${c.h} furn=${c.furn} direction=${JSON.stringify(c.direction)}`);
  }
}
