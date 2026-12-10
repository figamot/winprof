/**
 * Найти в эталоне изделия с заданным направлением открывания.
 *
 * Нужно, чтобы понять правило выбора левых и правых деталей фурнитуры:
 * каталог хранит обе детали пары, а признака в данных нет. Если найти
 * изделие с левым открыванием и посмотреть, какие детали выбрал эталон,
 * правило станет видно.
 *
 * Скрипт загружает партицию MDM с характеристиками один раз и сканирует
 * контуры. Ответ большой (десятки мегабайт), поэтому качаем напрямую,
 * а не через MCP-инструмент с его лимитом на размер ответа.
 *
 * Запуск:
 *   node scripts/find-open-direction.mjs            # сводка по direction
 *   node scripts/find-open-direction.mjs --save     # ещё и сохранить выборку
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
const auth = `Basic ${Buffer.from(`${env.BRUSNIKA_LOGIN}:${env.BRUSNIKA_PASSWORD}`, 'utf8').toString('base64')}`;
const zone = env.BRUSNIKA_ZONE || '27';
const headers = { Authorization: auth, zone };

await fetch(`${baseUrl}/auth/couchdb`, {
  method: 'POST',
  headers: { ...headers, 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: env.BRUSNIKA_LOGIN, password: env.BRUSNIKA_PASSWORD }),
});

const res = await fetch(`${baseUrl}/couchdb/mdm/${encodeURIComponent(zone)}/other`, {
  headers: { ...headers, types: 'cat.characteristics' },
});
if (res.status !== 200) {
  console.error(`MDM: HTTP ${res.status}`);
  process.exit(1);
}
const data = JSON.parse(await res.text());
const docs = Array.isArray(data) ? data : (data.docs ?? data.rows ?? []);
console.log(`характеристик: ${docs.length}`);

// ─── Сводка по direction ───
const dirs = new Map();
let withFurn = 0;
const samples = [];
for (const d of docs) {
  for (const c of d.constructions ?? []) {
    const dir = String(c.direction ?? '');
    dirs.set(dir, (dirs.get(dir) || 0) + 1);
    if (c.furn) {
      withFurn++;
      if (dir && samples.length < 20) {
        samples.push({
          ref: d.ref, name: d.name, cnstr: c.cnstr, kind: c.kind,
          w: c.w, h: c.h, furn: c.furn, direction: dir,
          h_ruch: c.h_ruch, fix_ruch: c.fix_ruch,
        });
      }
    }
  }
}

console.log('\n=== значения direction по всем контурам ===');
for (const [k, n] of [...dirs.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${JSON.stringify(k).padEnd(16)} ${n}`);
}
console.log(`\nконтуров с фурнитурой: ${withFurn}`);

console.log('\n=== контуры с фурнитурой И непустым direction ===');
for (const s of samples) {
  console.log(`  ${String(s.name).slice(0, 46)}`);
  console.log(`    cnstr=${s.cnstr} kind=${s.kind} ${s.w}x${s.h} direction=${s.direction} h_ruch=${s.h_ruch} fix_ruch=${s.fix_ruch}`);
}

// ─── Все контуры с фурнитурой: как задано направление ───
console.log('\n=== все контуры с фурнитурой (до 30) ===');
let n = 0;
for (const d of docs) {
  for (const c of d.constructions ?? []) {
    if (!c.furn || n >= 30) continue;
    n++;
    console.log(`  ${String(d.name).slice(0, 40).padEnd(42)} cnstr=${c.cnstr} kind=${c.kind} ${c.w}x${c.h} dir=${JSON.stringify(c.direction ?? '')} furn=${String(c.furn).slice(0, 8)}`);
  }
}

if (process.argv.includes('--save')) {
  const out = join(ROOT, 'data', 'ref-characteristics.json');
  writeFileSync(out, JSON.stringify(docs), 'utf8');
  console.log(`\nсохранено: ${out}`);
}
