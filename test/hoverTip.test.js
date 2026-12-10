/**
 * Тесты данных для подсказки на холсте.
 *
 * При наведении на элемент показывается: номер элемента, наименование
 * материала, артикул, группа, цена за единицу и размер (длина у профилей,
 * габариты у заполнения). Всё это берётся из каталога, который отдаёт
 * /api/catalog/db, поэтому проверяем, что нужные поля там есть и заполнены
 * человекочитаемыми значениями — без кодов вроде «mg-profiles» и «mp».
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/store/db.js';
import * as mat from '../src/store/materials.js';

/** Каталог так, как его собирает /api/catalog/db. */
function catalogRow(it) {
  const out = {
    ref: it.legacy_ref || it.id,
    id: it.code || it.id,
    name: it.name,
    priceCents: it.price_cents,
    group: it.group_name || '',
    unit: it.unit_name || '',
  };
  for (const v of it.values ?? []) out[v.attr_code] = v.value_num ?? v.value_text ?? (v.value_bool ? 1 : 0);
  return out;
}

/** База с тремя материалами: профиль, заполнение, фурнитура. */
function seededDb() {
  const db = openDatabase(':memory:');
  mat.createItem(db, {
    code: 'PRDR0000003', name: 'Штапик', group_id: 'mg-profiles', unit: 'mp',
    price_cents: 17500, legacy_ref: 'ref-shtapik',
  });
  mat.createItem(db, {
    code: 'STP00000184', name: 'СПД 48мм (6VLt)-18AL-(4М1)-16AL-(4М1)', group_id: 'mg-glazing', unit: 'm2',
    price_cents: 450000, legacy_ref: 'ref-spd',
  });
  mat.createItem(db, {
    code: 'KRS00000035', name: 'Cetol WМ 6900-03 изолятор', group_id: 'mg-hardware', unit: 'pcs',
    price_cents: 230000, legacy_ref: 'ref-cetol',
  });
  return db;
}

function rowsOf(db, group) {
  return mat.listItems(db, { group, limit: 5000 }).map(catalogRow);
}

test('подсказка: профиль отдаёт номер, материал, артикул, группу, цену и единицу', () => {
  const db = seededDb();
  const [p] = rowsOf(db, 'mg-profiles');
  assert.ok(p, 'профиль есть в каталоге');
  assert.equal(p.ref, 'ref-shtapik', 'ref — по нему элемент схемы находит материал');
  assert.equal(p.name, 'Штапик');
  assert.equal(p.id, 'PRDR0000003', 'артикул');
  assert.equal(p.group, 'Профили', 'группа — названием, а не кодом');
  assert.equal(p.unit, 'м.п.', 'единица — названием, а не кодом');
  assert.equal(p.priceCents, 17500);
  db.close();
});

test('подсказка: заполнение отдаёт группу «Заполнения» и единицу «м²»', () => {
  const db = seededDb();
  const [g] = rowsOf(db, 'mg-glazing');
  assert.ok(g);
  assert.equal(g.group, 'Заполнения');
  assert.equal(g.unit, 'м²');
  assert.equal(g.id, 'STP00000184');
  db.close();
});

test('подсказка: фурнитура отдаёт группу «Фурнитура» и единицу «шт»', () => {
  const db = seededDb();
  const [h] = rowsOf(db, 'mg-hardware');
  assert.ok(h);
  assert.equal(h.group, 'Фурнитура');
  assert.equal(h.unit, 'шт');
  db.close();
});

test('подсказка: группа и единица — названиями, а не кодами', () => {
  const db = seededDb();
  for (const group of ['mg-profiles', 'mg-hardware', 'mg-glazing']) {
    for (const r of rowsOf(db, group)) {
      assert.ok(r.group && r.group !== group, `${r.name}: группа должна быть названием, получено «${r.group}»`);
      assert.ok(r.unit, `${r.name}: единица не заполнена`);
      // Коды единиц: mp, m2, pcs — их в подсказке быть не должно
      assert.ok(!['mp', 'm2', 'm3', 'pcs', 'set', 'kg'].includes(r.unit),
        `${r.name}: единица должна быть названием, получено «${r.unit}»`);
    }
  }
  db.close();
});

test('подсказка: цена форматируется как «513,00 ₽ / м.п.»', () => {
  const fmt = (m) => {
    if (!m || m.priceCents == null) return '—';
    const rub = (m.priceCents / 100).toFixed(2).replace('.', ',');
    return rub + ' ₽' + (m.unit ? ' / ' + m.unit : '');
  };
  assert.equal(fmt({ priceCents: 51300, unit: 'м.п.' }), '513,00 ₽ / м.п.');
  assert.equal(fmt({ priceCents: 450000, unit: 'м²' }), '4500,00 ₽ / м²');
  assert.equal(fmt({ priceCents: 17500, unit: 'шт' }), '175,00 ₽ / шт');
  assert.equal(fmt({ priceCents: null, unit: 'м' }), '—');
  assert.equal(fmt(null), '—');
});

test('подсказка: у профиля длина переводится из метров в миллиметры', () => {
  const mm = (len) => Math.round((len || 0) * 1000);
  assert.equal(mm(1.4), 1400);
  assert.equal(mm(0.6352605764566222), 635);
  assert.equal(mm(0), 0);
  assert.equal(mm(undefined), 0);
});

test('подсказка: материал находится по ref из поля nom', () => {
  const db = seededDb();
  const byRef = new Map(rowsOf(db, 'mg-profiles').map((r) => [r.ref, r]));
  // Элемент схемы хранит nom = ref материала
  assert.ok(byRef.get('ref-shtapik'), 'материал по nom находится');
  assert.equal(byRef.get('ref-shtapik').name, 'Штапик');
  // Неизвестный ref — материала нет, подсказка скажет «не найден в базе»
  assert.equal(byRef.get('00000000-0000-0000-0000-000000000000'), undefined);
  db.close();
});

test('подсказка: у заполнения нет своего nom — материал берётся с контура', () => {
  // У стекла в геометрии нет поля nom: заполнение выбирается на контуре
  // полости (constructions[].insert), иначе берётся материал по умолчанию.
  const glassMaterialRef = (sch, glass) => {
    const c = (sch.constructions || []).find((x) => x.cnstr === glass?.cnstr);
    if (c?.insert) return c.insert;
    return sch.defaultMaterials?.glazing ?? null;
  };
  const own = { cnstr: 2, insert: 'ref-own' };
  const sch = { constructions: [own], defaultMaterials: { glazing: 'ref-default' } };
  assert.equal(glassMaterialRef(sch, { cnstr: 2 }), 'ref-own', 'выбранное в полости важнее');
  assert.equal(glassMaterialRef(sch, { cnstr: 9 }), 'ref-default', 'иначе материал по умолчанию');
  assert.equal(glassMaterialRef({ constructions: [] }, { cnstr: 2 }), null, 'нет ничего — null');
});
