// Цены комплектующих фурнитуры GU: проверка после миграции 024.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DB_PATH = join(import.meta.dirname, '..', 'data', 'oknaprofi.db');
const HAS_DB = existsSync(DB_PATH);

function withDb(fn) {
  if (!HAS_DB) { test.skip('нет базы данных'); return; }
  const db = new DatabaseSync(DB_PATH);
  try { fn(db); } finally { db.close(); }
}

// Позиции папки «GU_» каталога фурнитуры — по ним прошла миграция
const GU_SAMPLES = [
  ['GU000000182', 'Запор средний DK UNI-JET 215/1', 30500],
  ['FRNGU000011', 'Петля верхняя UNI-JET SCF для дерева NL9, 750-1400, правая', 304400],
  ['FRNGU000029', 'Планка стопорная для дерева UNI-JET Eurofalz 20х8', 9800],
  ['FRNGU000013', 'Запор средний EURO-JET 1890/4', 91000],
  ['GU000000144', 'Удлинитель 250-500/1', 17500],
  ['FRNGU000005', 'Планка ножниц UNI-JET SCF 390-750/0', 143500],
];

test('цены GU: комплектующие подорожали в 100 раз', () => {
  withDb((db) => {
    for (const [code, name, expected] of GU_SAMPLES) {
      const r = db.prepare('SELECT name, price_cents FROM mat_items WHERE code = ?').get(code);
      assert.ok(r, `позиция ${code} есть в базе`);
      assert.equal(r.name, name, `название ${code} не изменилось`);
      assert.equal(r.price_cents, expected,
        `${code}: ожидалось ${expected / 100} ₽, получено ${(r.price_cents ?? 0) / 100} ₽`);
    }
  });
});

test('цены GU: ни одна позиция не осталась с копеечной ценой', () => {
  withDb((db) => {
    // После умножения все GU-петли, запоры и передачи стоят больше 50 ₽.
    // До правки они были в диапазоне 0,90…50,81 ₽.
    const cheap = db.prepare(`
      SELECT code, name, price_cents FROM mat_items
       WHERE code IN ('GU000000182','FRNGU000011','FRNGU000029','FRNGU000013',
                      'GU000000144','FRNGU000005','FRNGU000031','FRNGU000026')
         AND price_cents < 5000
    `).all();
    assert.equal(cheap.length, 0, `остались дешёвые позиции: ${JSON.stringify(cheap)}`);
  });
});

test('цены GU: крепёж и фурнитура других марок не тронуты', () => {
  withDb((db) => {
    // Шуруп — 1 ₽: если бы миграция задела крепёж, он стал бы 100 ₽
    const screw = db.prepare("SELECT price_cents FROM mat_items WHERE code = 'MT000000001'").get();
    assert.ok(screw, 'шуруп есть');
    assert.equal(screw.price_cents, 100, 'шуруп остался 1 ₽');

    // Футурусс — 950 ₽ (95000 коп): миграция его не касается
    const futurus = db.prepare("SELECT price_cents, name FROM mat_items WHERE code = 'FRNGU000108'").get();
    assert.ok(futurus, 'петля Футурусс есть');
    assert.equal(futurus.price_cents, 95000, 'Футурусс остался 950 ₽');

    // Клипса рамы — 8,85 ₽
    const clip = db.prepare("SELECT price_cents FROM mat_items WHERE code = 'SD000000006'").get();
    assert.equal(clip.price_cents, 885, 'клипса осталась 8,85 ₽');
  });
});

test('цены GU: в спецификации фурнитура даёт заметную долю', () => {
  withDb((db) => {
    // Сумма всех GU-позиций с ценой — она должна быть в рублях, а не в копейках
    const sum = db.prepare(`
      SELECT SUM(price_cents) s, COUNT(*) c FROM mat_items
       WHERE group_id = 'mg-hardware' AND price_cents > 0
    `).get();
    assert.ok(sum.c > 150, `позиций с ценой: ${sum.c}`);
    // До правки сумма была 27 925 ₽; после — сотни тысяч
    assert.ok(sum.s / 100 > 100000,
      `сумма цен фурнитуры должна быть больше 100 000 ₽, а она ${(sum.s / 100).toFixed(2)} ₽`);
  });
});

test('цены GU: версия схемы включает миграцию 024', () => {
  withDb((db) => {
    const v = db.prepare('SELECT MAX(version) v FROM schema_version').get().v;
    assert.ok(v >= 24, `версия схемы ${v}, ожидалась 24 или больше`);
  });
});

test('цены GU: характеристика «Цена» в карточке совпадает с полем цены', () => {
  withDb((db) => {
    // В карточке цена видна дважды: поле «Цена, руб» и характеристика «Цена».
    // После миграции 024 (поле) и 025 (характеристика) они должны совпадать,
    // иначе пользователь видит в одной карточке два разных числа.
    const ATTR = '18e38559-f499-4364-8ec1-2f2bf23711d3';
    const rows = db.prepare(`
      SELECT i.code, i.name, i.price_cents, v.value_num
        FROM mat_items i JOIN mat_values v ON v.item_id = i.id AND v.attr_id = ?
       WHERE i.code IN ('GU000000182','FRNGU000011','FRNGU000029',
                        'FRNGU000013','GU000000144','FRNGU000005')
    `).all(ATTR);
    assert.ok(rows.length >= 6, `проверено позиций: ${rows.length}`);

    for (const r of rows) {
      const field = r.price_cents / 100;
      assert.ok(Math.abs(field - r.value_num) < 0.01,
        `${r.code} «${r.name}»: поле ${field} ₽, характеристика ${r.value_num} ₽`);
    }
  });
});

test('цены GU: характеристика «Цена» у крепежа не тронута', () => {
  withDb((db) => {
    const ATTR = '18e38559-f499-4364-8ec1-2f2bf23711d3';
    const screw = db.prepare(`
      SELECT v.value_num FROM mat_values v JOIN mat_items i ON i.id = v.item_id
       WHERE v.attr_id = ? AND i.code = 'MT000000001'
    `).get(ATTR);
    assert.ok(screw, 'у шурупа есть характеристика «Цена»');
    assert.equal(screw.value_num, 1, 'шуруп остался 1 ₽');
  });
});

test('цены GU: версия схемы включает обе миграции', () => {
  withDb((db) => {
    const v = db.prepare('SELECT MAX(version) v FROM schema_version').get().v;
    assert.ok(v >= 25, `версия схемы ${v}, ожидалась 25 или больше`);
  });
});
