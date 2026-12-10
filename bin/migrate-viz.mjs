/**
 * Перенос элементов визуализации из бэкапа с MDM в собственную таблицу
 * viz_elements. Нужно, чтобы SVG-чертёж продолжал рисовать ручки и петли.
 *
 * Запуск: node bin/migrate-viz.mjs [--dry]
 */

import { DatabaseSync } from 'node:sqlite';

const DRY = process.argv.includes('--dry');
const DB_PATH = process.env.DB || 'data/oknaprofi.db';
const BACKUP = process.env.BACKUP || 'data/oknaprofi.backup-before-drop.db';

const db = new DatabaseSync(DB_PATH);
const src = new DatabaseSync(BACKUP, { readOnly: true });

let rows = [];
try {
  rows = src.prepare(`SELECT ref, id, name, predefined_name, svg_path, rotate, offset, side,
    elm_side, cx, cy, angle_hor, priority, mode FROM cat_elm_visualization`).all();
} catch (e) {
  console.error('в бэкапе нет cat_elm_visualization: ' + e.message);
  process.exit(1);
}

console.log('=== Перенос элементов визуализации ===');
console.log(`  в бэкапе: ${rows.length} строк`);

const ins = db.prepare(`INSERT INTO viz_elements
  (ref, code, name, predefined_name, svg_path, rotate, offset, side, elm_side, cx, cy, angle_hor, priority, mode)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(ref) DO UPDATE SET
    code = excluded.code, name = excluded.name, predefined_name = excluded.predefined_name,
    svg_path = excluded.svg_path, rotate = excluded.rotate, offset = excluded.offset,
    side = excluded.side, elm_side = excluded.elm_side, cx = excluded.cx, cy = excluded.cy,
    angle_hor = excluded.angle_hor, priority = excluded.priority, mode = excluded.mode`);

let n = 0;
if (!DRY) {
  db.exec('BEGIN');
  try {
    for (const r of rows) {
      ins.run(
        r.ref, r.id ?? null, r.name ?? '', r.predefined_name ?? null, r.svg_path ?? null,
        r.rotate ?? 0, r.offset ?? 0, r.side ?? null, r.elm_side ?? 0,
        r.cx ?? 0, r.cy ?? 0, r.angle_hor ?? 0, r.priority ?? 0, r.mode ?? 0,
      );
      n += 1;
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
} else {
  n = rows.length;
}

console.log(`  перенесено: ${n}`);
console.log(`  в таблице: ${db.prepare('SELECT COUNT(*) c FROM viz_elements').get().c}`);
console.log(`  с predefined_name: ${db.prepare('SELECT COUNT(*) c FROM viz_elements WHERE predefined_name IS NOT NULL').get().c}`);
if (DRY) console.log('\n  (пробный прогон — ничего не записано)');

src.close();
db.close();
