/**
 * Выгрузить каталог фурнитуры (cat.furns) из эталонной системы в JSON.
 *
 * Зачем отдельный скрипт: каталог большой, и тянуть его через MCP-инструмент
 * вручную бессмысленно — данные нужны файлом для импорта. Скрипт поднимает тот
 * же MCP-сервер, что и агент, и складывает ответ в data/cat-furns.json.
 *
 * Ответ сервера обрезается по размеру: если запросить все 97 записей разом с
 * составом, придёт одна строка и `sizeTruncated: true`. Поэтому в два прохода:
 * сначала лёгкий список (без массивов), потом состав по каждой записи.
 *
 * Сервер берёт адрес и учётные данные из env-файла, поэтому секретов здесь нет:
 *   ~/.config/brusnika/.env       — MDM  (:2210, зона 10)
 *   ~/.config/brusnika/.env.prod  — prod (:2227, зона 27)
 *
 * Запуск:
 *   node scripts/dump-cat-furns.mjs                 # зона 27 (эталон)
 *   node scripts/dump-cat-furns.mjs --zone 10       # зона 10
 */

import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

// MCP-сервер лежит в установленном плагине, SDK — в его node_modules.
const PLUGIN = process.env.BRUSNIKA_PLUGIN_DIR
  || join(process.env.USERPROFILE || process.env.HOME || '', '.brusnika-windowbuilder');
const SERVER = join(PLUGIN, 'mcp', 'dist', 'index.js');
const SDK = join(PLUGIN, 'node_modules', '@modelcontextprotocol', 'sdk', 'dist', 'esm')
  .replace(/\\/g, '/');

const { Client } = await import(`file:///${SDK}/client/index.js`);
const { StdioClientTransport } = await import(`file:///${SDK}/client/stdio.js`);

const zoneArg = process.argv.indexOf('--zone');
const zone = zoneArg > 0 ? process.argv[zoneArg + 1] : '27';
const envFile = join(process.env.USERPROFILE || process.env.HOME || '', '.config', 'brusnika',
  zone === '27' ? '.env.prod' : '.env');

const outPath = join(ROOT, 'data', zone === '27' ? 'cat-furns.json' : `cat-furns-zone${zone}.json`);

// Лёгкие поля: без массивов, поэтому весь список приходит одним ответом.
const LIGHT_FIELDS = [
  'id', 'ref', 'name', 'parent', 'is_set', 'is_folder',
  'open_type', 'flap_weight_max', 'side_count', 'handle_side',
  'left_right', 'is_sliding', 'applying', 'direction',
  // furn_set — ссылка пресета на конкретный набор. Без неё неизвестно,
  // какой набор разворачивать: контур изделия ссылается на пресет,
  // а состав лежит в наборе.
  'furn_set', 'captured', 'attrs_option', 'selection_params',
];

// Тяжёлые поля: состав, ограничения по размерам, ограничения открывания.
const HEAVY_FIELDS = [
  'id', 'ref', 'specification', 'specification_restrictions', 'open_tunes',
  'furn_set',
];

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [SERVER],
  cwd: join(PLUGIN, 'mcp'),
  env: {
    PATH: process.env.PATH || '',
    HOME: process.env.HOME || '',
    USERPROFILE: process.env.USERPROFILE || '',
    BRUSNIKA_ENV_FILE: envFile,
  },
  stderr: 'ignore',
});

const client = new Client({ name: 'dump-cat-furns', version: '1.0.0' }, { capabilities: {} });
await client.connect(transport);

/** Один вызов find с разбором ответа и повтором при обрезке или таймауте. */
async function find(args, attempt = 0) {
  let res;
  try {
    // Первый запрос поднимает кэш снимка MDM с нуля — это может занять
    // минуты, поэтому лимит сильно больше стандартной минуты SDK.
    res = await client.callTool({ name: 'find', arguments: args }, undefined, { timeout: 600000 });
  } catch (e) {
    if (attempt < 2) {
      console.log(`  повтор после ошибки: ${e.message}`);
      return find(args, attempt + 1);
    }
    throw e;
  }
  const text = res?.content?.find((c) => c.type === 'text')?.text ?? '';
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`ответ не JSON: ${text.slice(0, 200)}`);
  }
  if (!data.ok) throw new Error(`сервер вернул ошибку: ${JSON.stringify(data).slice(0, 200)}`);
  // Обрезанный ответ бесполезен: в нём меньше строк, чем есть на самом деле
  if (data.sizeTruncated && attempt < 3) {
    return find({ ...args, limit: Math.max(1, Math.floor((args.limit || 10) / 2)) }, attempt + 1);
  }
  return data;
}

// ─── Проход 1: лёгкий список постранично ───
//
// Одним запросом список не приходит: ответ сервера ограничен по размеру, и
// при превышении он молча отдаёт меньше строк, чем есть. Поэтому идём
// страницами и сверяем итог с total.
const PAGE = 20;
const rows = [];
let total = null;
for (let offset = 0; ; offset += PAGE) {
  const page = await find({ class: 'cat.furns', limit: PAGE, offset, fields: LIGHT_FIELDS });
  if (total === null) total = page.total;
  const got = page.rows ?? [];
  rows.push(...got);
  if (!got.length || rows.length >= total) break;
  if (offset > 1000) break; // защита от зацикливания
}
console.log(`список: ${rows.length} записей (total ${total})`);
if (total != null && rows.length < total) {
  console.error(`ВНИМАНИЕ: получено ${rows.length} из ${total} — список неполный`);
}

// ─── Проход 2: состав по каждой записи ───
const details = new Map();
let done = 0;
let failed = 0;
for (const row of rows) {
  const id = row.id;
  try {
    const d = await find({
      class: 'cat.furns', limit: 1, fields: HEAVY_FIELDS, where: { id },
    });
    const rec = d.rows?.[0];
    if (rec) {
      details.set(id, {
        specification: rec.specification ?? [],
        specification_restrictions: rec.specification_restrictions ?? [],
        open_tunes: rec.open_tunes ?? [],
      });
    } else {
      failed++;
    }
  } catch (e) {
    failed++;
    console.error(`  ${id}: ${e.message}`);
  }
  done++;
  if (done % 20 === 0) console.log(`  загружено ${done}/${rows.length}`);
}

// ─── Сборка ───
const merged = rows.map((row) => ({ ...row, ...(details.get(row.id) ?? {}) }));
const sets = merged.filter((r) => r.is_set === true);
const folders = merged.filter((r) => r.is_folder === true);
const withSpec = merged.filter((r) => Array.isArray(r.specification) && r.specification.length);
const specRows = withSpec.reduce((s, r) => s + r.specification.length, 0);

writeFileSync(outPath, JSON.stringify({
  ok: true,
  class: 'cat.furns',
  zone,
  total: merged.length,
  rows: merged,
}, null, 1), 'utf8');

console.log(`\nзона ${zone} → ${outPath}`);
console.log(`  записей: ${merged.length} | наборов: ${sets.length} | папок: ${folders.length}`);
console.log(`  с составом: ${withSpec.length}, строк состава: ${specRows}`);
console.log(`  с ограничениями по размерам: ${merged.filter((r) => (r.specification_restrictions || []).length).length}`);
console.log(`  с ограничениями открывания: ${merged.filter((r) => (r.open_tunes || []).length).length}`);
if (failed) console.log(`  не удалось загрузить: ${failed}`);

await client.close();
