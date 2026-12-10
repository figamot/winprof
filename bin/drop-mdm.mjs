/**
 * Удаление справочников MDM после переноса в базу материалов.
 *
 * К этому моменту всё нужное уже в mat_items / mat_values, а конструктор
 * читает данные из новой базы. Скрипт удаляет таблицы MDM и чистит код,
 * который на них ссылался.
 *
 * Запуск: node bin/drop-mdm.mjs [--dry]
 */

import { DatabaseSync } from 'node:sqlite';

const DRY = process.argv.includes('--dry');
const DB_PATH = process.env.DB || 'data/oknaprofi.db';
const db = new DatabaseSync(DB_PATH);

// Таблицы MDM: справочники, свойства, регистры и сырые данные референса.
// profile_system, catalog_item, orders и прочие собственные таблицы НЕ трогаем.
const MDM_TABLES = [
  // Справочники (cat.*)
  'cat_abonents', 'cat_banks_qualifier', 'cat_branches', 'cat_cash_flow_articles',
  'cat_cashboxes', 'cat_charges_discounts', 'cat_characteristics', 'cat_choice_params',
  'cat_clrs', 'cat_cnns', 'cat_color_price_groups', 'cat_contact_information_kinds',
  'cat_countries', 'cat_currencies', 'cat_delivery_areas', 'cat_delivery_directions',
  'cat_destinations', 'cat_divisions', 'cat_elm_visualization', 'cat_formulas',
  'cat_furns', 'cat_http_apis', 'cat_individuals', 'cat_insert_bind', 'cat_inserts',
  'cat_lead_src', 'cat_leads', 'cat_margin_coefficients', 'cat_meta_ids', 'cat_nom',
  'cat_nom_groups', 'cat_nom_kinds', 'cat_nom_prices_types', 'cat_organizations',
  'cat_parameters_keys', 'cat_params_links', 'cat_partners', 'cat_price_groups',
  'cat_product_fragments', 'cat_production_kinds', 'cat_production_params', 'cat_products',
  'cat_project_categories', 'cat_project_stages', 'cat_projects', 'cat_property_values',
  'cat_property_values_hierarchy', 'cat_scheme_settings', 'cat_specifications',
  'cat_stores', 'cat_supplier_restrictions', 'cat_templates', 'cat_units', 'cat_users',
  'cat_values_options', 'cat_work_center_kinds', 'cat_work_centers', 'cat_work_shifts',
  // Свойства (cch.*)
  'cch_predefined_elmnts', 'cch_properties',
  // Регистры (ireg.*)
  'ireg_currency_courses', 'ireg_margin_coefficients',
  // Сырые данные референса (raw.*)
  'raw_cat_cert_ppk',
];

const existing = new Set(
  db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name),
);

const toDrop = MDM_TABLES.filter((t) => existing.has(t));
const absent = MDM_TABLES.filter((t) => !existing.has(t));

console.log('=== Удаление справочников MDM ===');
console.log(`  к удалению: ${toDrop.length}`);
console.log(`  уже отсутствуют: ${absent.length}`);

// Сколько строк удаляем
let totalRows = 0;
const withRows = [];
for (const t of toDrop) {
  try {
    const c = db.prepare(`SELECT COUNT(*) AS c FROM "${t}"`).get().c;
    totalRows += c;
    if (c > 0) withRows.push([t, c]);
  } catch { /* пропускаем */ }
}
withRows.sort((a, b) => b[1] - a[1]);
console.log(`  строк в них: ${totalRows}`);
if (withRows.length) {
  console.log('  непустые:');
  for (const [t, c] of withRows.slice(0, 15)) console.log(`    ${t}: ${c}`);
  if (withRows.length > 15) console.log(`    … и ещё ${withRows.length - 15}`);
}

if (!DRY) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    let dropped = 0;
    for (const t of toDrop) {
      try {
        db.exec(`DROP TABLE IF EXISTS "${t}"`);
        dropped += 1;
      } catch (e) {
        console.error(`  не удалось удалить ${t}: ${e.message}`);
      }
    }
    db.exec('COMMIT');
    console.log(`\n  удалено таблиц: ${dropped}`);
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

// Проверка: что осталось
const left = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
console.log(`\n=== Осталось таблиц: ${left.length} ===`);
console.log('  ' + left.map((r) => r.name).join(', '));

// Проверка целостности базы материалов
console.log('\n=== База материалов ===');
console.log(`  характеристик: ${db.prepare('SELECT COUNT(*) c FROM mat_attrs').get().c}`);
console.log(`  материалов:    ${db.prepare('SELECT COUNT(*) c FROM mat_items').get().c}`);
console.log(`  значений:      ${db.prepare('SELECT COUNT(*) c FROM mat_values').get().c}`);
console.log(`  заказов:       ${db.prepare('SELECT COUNT(*) c FROM orders').get().c}`);

// Проверка внешних ключей
const fk = db.prepare('PRAGMA foreign_key_check').all();
console.log(`  нарушений внешних ключей: ${fk.length}`);

if (DRY) console.log('\n  (пробный прогон — ничего не удалено)');
db.close();
