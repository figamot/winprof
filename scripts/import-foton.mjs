/**
 * Импорт номенклатуры Foton в базу материалов «ОкнаПрофи».
 *
 * Вход — data/foton-materials-bundle.json (см. scripts/foton-xlsx-to-bundle.py):
 * 90 материалов листа «Foton» из «Номенклатура_Foton_с_фото.zip» с фото,
 * ценами, единицами, шириной/массой и привязкой к системе «Безрамное
 * остекление» (id `bezramnoe-osteklenie`).
 *
 * Импорт идёт через штатный импорт базы материалов (`importMaterialsBundle`,
 * режим merge): он сам проверяет формат, раскладывает фото из base64 и
 * пишет связи system_items. Скрипт лишь проверяет входные данные до записи,
 * пишет событие в журнал и отчитывается о покрытии.
 *
 * Повторный запуск безопасен: материалы и фотографии имеют стабильные id
 * (uuid5 от артикула), поэтому те же записи обновляются, а не дублируются.
 *
 * Запуск (сервер лучше остановить, чтобы он не держал базу):
 *   node scripts/import-foton.mjs                       # применить
 *   node scripts/import-foton.mjs --dry                 # только проверка
 *   node scripts/import-foton.mjs --bundle путь.json --db путь.db
 */

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, writeAudit } from '../src/store/db.js';
import { importMaterialsBundle, validateMaterialsBundle } from '../src/store/transfer.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const DRY = process.argv.includes('--dry');
const BUNDLE = resolve(ROOT, arg('--bundle', 'data/foton-materials-bundle.json'));
const DB_PATH = resolve(ROOT, arg('--db', process.env.DB || 'data/oknaprofi.db'));

if (!existsSync(BUNDLE)) {
  console.error(`нет файла импорта: ${BUNDLE}`);
  console.error('соберите его: python scripts/foton-xlsx-to-bundle.py --zip <архив> --out data/foton-materials-bundle.json');
  process.exit(1);
}
if (!existsSync(DB_PATH)) {
  console.error(`нет базы: ${DB_PATH}`);
  process.exit(1);
}

const raw = JSON.parse(readFileSync(BUNDLE, 'utf8'));
const { data, counts } = validateMaterialsBundle(raw);
const items = data.mat_items;
const systemId = data.system_items?.[0]?.system_id ?? null;
if (!systemId) {
  console.error('в файле нет привязки к системе (system_items)');
  process.exit(1);
}

const db = openDatabase(DB_PATH);
const one = (sql, ...args) => db.prepare(sql).get(...args);

/** Проверки до записи: система есть, коды не конфликтуют с чужими id. */
const system = one('SELECT id, name FROM systems WHERE id = ?', systemId);
if (!system) {
  console.error(`в базе нет системы «${systemId}» — импорт отменён`);
  db.close();
  process.exit(1);
}
// Если такой артикул уже заведён вручную под другим id, молча плодить
// дубль нельзя: показываем конфликт и просим разобраться.
const conflicts = [];
const byCode = db.prepare('SELECT id, name FROM mat_items WHERE code = ? COLLATE NOCASE');
const ids = new Set(items.map((it) => it.id));
for (const it of items) {
  for (const row of byCode.all(it.code)) {
    if (!ids.has(row.id)) conflicts.push({ code: it.code, existingId: row.id, existingName: row.name });
  }
}
if (conflicts.length) {
  console.error(`конфликт артикулов с существующими материалами (${conflicts.length}):`);
  for (const c of conflicts.slice(0, 20)) console.error(`  ${c.code}: уже есть «${c.existingName}» (${c.existingId})`);
  console.error('импорт отменён — устраните конфликт или замените id в файле');
  db.close();
  process.exit(1);
}

const before = {
  items: one('SELECT COUNT(*) n FROM mat_items').n,
  systemItems: one('SELECT COUNT(*) n FROM system_items WHERE system_id = ?', systemId).n,
  photos: one('SELECT COUNT(*) n FROM mat_item_photos').n,
  values: one('SELECT COUNT(*) n FROM mat_values').n,
  group: one('SELECT 1 x FROM mat_groups WHERE id = ?', data.mat_groups?.[0]?.id ?? '') ? 1 : 0,
  attr: one('SELECT 1 x FROM mat_attrs WHERE id = ?', data.mat_attrs?.[0]?.id ?? '') ? 1 : 0,
};

console.log(`файл: ${BUNDLE}`);
console.log(`база: ${DB_PATH}`);
console.log(`система: ${system.name} (${system.id})`);
console.log(`в файле: материалов ${counts.mat_items}, фото ${counts.mat_item_photos}, `
  + `значений ${counts.mat_values}, привязок ${counts.system_items}`);
console.log(`до импорта: материалов ${before.items}, привязано к системе ${before.systemItems}, `
  + `фото ${before.photos}`);
if (DRY) {
  console.log('--dry: база не изменяется');
  db.close();
  process.exit(0);
}

let result;
try {
  result = importMaterialsBundle(db, raw, { mode: 'merge' });
  writeAudit(db, {
    actor: 'admin',
    action: 'materials.import',
    entity: 'materials',
    entityId: systemId,
    details: {
      mode: 'merge',
      source: 'Номенклатура_Foton_с_фото.zip (лист Foton)',
      items: result.items,
      created: result.created,
      updated: result.updated,
      system: systemId,
    },
  });
} catch (e) {
  console.error('импорт отменён:', e.message);
  db.close();
  process.exit(1);
}

const after = {
  items: one('SELECT COUNT(*) n FROM mat_items').n,
  systemItems: one('SELECT COUNT(*) n FROM system_items WHERE system_id = ?', systemId).n,
  photos: one('SELECT COUNT(*) n FROM mat_item_photos').n,
  values: one('SELECT COUNT(*) n FROM mat_values').n,
};
// Контроль покрытия: каждый материал файла есть в базе, привязан к системе,
// а фотографии — только у тех, у кого они были в выгрузке.
const missingItems = items.filter((it) => !one('SELECT 1 x FROM mat_items WHERE id = ?', it.id));
const missingLinks = data.system_items.filter((l) =>
  !one('SELECT 1 x FROM system_items WHERE system_id = ? AND item_id = ?', l.system_id, l.item_id));
const withPhoto = new Set(data.mat_item_photos.map((p) => p.item_id));
const missingPhotos = [...withPhoto].filter((id) => !one('SELECT 1 x FROM mat_item_photos WHERE item_id = ?', id));
const extraPhotos = items.filter((it) => !withPhoto.has(it.id)
  && one('SELECT COUNT(*) n FROM mat_item_photos WHERE item_id = ?', it.id).n > 0);

console.log('\nзаписано:');
for (const t of ['mat_items', 'mat_values', 'mat_item_photos', 'system_items', 'mat_groups', 'mat_attrs']) {
  const c = result.created?.[t] ?? 0;
  const u = result.updated?.[t] ?? 0;
  if (c || u) console.log(`  ${t}: создано ${c}, обновлено ${u}`);
}
console.log(`  всего материалов: ${after.items} (+${after.items - before.items}), `
  + `привязано к системе: ${after.systemItems} (+${after.systemItems - before.systemItems}), `
  + `фото: ${after.photos} (+${after.photos - before.photos})`);
console.log(`  у материалов файла: без записи ${missingItems.length}, без привязки ${missingLinks.length}, `
  + `без обещанного фото ${missingPhotos.length}, лишних фото ${extraPhotos.length}`);

db.close();
if (missingItems.length || missingLinks.length || missingPhotos.length || extraPhotos.length) {
  console.error('проверка покрытия не прошла');
  process.exit(1);
}
console.log('готово');
