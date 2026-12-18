// Тесты редактора фурнитуры: чтение каталога, правка состава, привязка пресета.
// Требуют базы данных, поэтому пропускаются, если файла базы нет.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  listFurnPresets, listFurnNodes, getFurnSetDetail, createFurnRow,
  updateFurnRow, deleteFurnRow, deleteFurnPlace, setPresetSet, listFurnParts, furnStats,
  createFurnRestriction, updateFurnRestriction, deleteFurnRestriction,
  setPresetLimits, previewFurnSpec, FURN_SIDE_LABELS,
} from '../src/store/furniture.js';

const DB_PATH = join(import.meta.dirname, '..', 'data', 'oknaprofi.db');
const HAS_DB = existsSync(DB_PATH);

function withDb(fn) {
  if (!HAS_DB) { test.skip('нет базы данных'); return; }
  const db = new DatabaseSync(DB_PATH);
  // Правки откатываем: тесты не должны менять рабочий каталог
  db.exec('BEGIN');
  try { fn(db); } finally { db.exec('ROLLBACK'); db.close(); }
}

test('фурнитура: список пресетов для выбора в конструкторе', () => {
  withDb((db) => {
    const presets = listFurnPresets(db);
    // Эталонных пресетов 16; свои узлы добавляются через интерфейс, поэтому
    // проверяем минимум, а не точное число.
    assert.ok(presets.length >= 16, 'эталонные пресеты каталога на месте');

    // У эталонного пресета должен быть набор: иначе расчёт не найдёт состав.
    const linked = presets.filter((p) => p.furn_set_ref);
    assert.ok(linked.length >= 16, 'у эталонных пресетов задан набор');

    // В подписи видно, во что пресет развернётся; локальный пресет может быть
    // ещё без набора — это допустимо, пока его не поставили на створку.
    for (const p of presets) {
      assert.ok(p.name, 'у пресета есть название');
      if (!p.furn_set_ref) continue;
      assert.ok(p.set_name, `у пресета «${p.name}» есть название набора`);
      // Эталонный набор всегда с составом; свой можно завести пустым и
      // наполнить позже.
      if (String(p.code ?? '').startsWith('VAR')) {
        assert.ok(p.rows_count > 0, `набор «${p.set_name}» не пустой`);
      }
    }
  });
});

test('фурнитура: список пресетов отдаёт тип открывания и предел веса', () => {
  withDb((db) => {
    const presets = listFurnPresets(db);
    const pvo = presets.find((p) => /Пов\/откдное$/.test(p.name));
    assert.ok(pvo, 'есть пресет «GU UNI-JET SCF Пов/откдное»');
    assert.equal(pvo.open_type, 'ПоворотноОткидное');
    assert.ok(pvo.set_name, 'набор подписан');
  });
});

test('фурнитура: узлы каталога — наборы, пресеты и папки различимы', () => {
  withDb((db) => {
    const nodes = listFurnNodes(db);
    assert.ok(nodes.length > 90, 'весь каталог в списке');

    const folders = nodes.filter((n) => n.is_folder);
    const presets = nodes.filter((n) => !n.is_folder && !n.is_set);
    const sets = nodes.filter((n) => n.is_set);
    // Своя фурнитура добавляется в рабочую базу через интерфейс, поэтому
    // проверяем, что эталонные узлы на месте, а не точное число строк.
    for (const name of ['Общее', 'G-U SCF', 'Футурусс Дерево 13/30']) {
      assert.ok(folders.some((f) => f.name === name), `папка «${name}» есть в списке`);
    }
    assert.ok(folders.length >= 3, 'папки-системы различимы');
    assert.ok(presets.length >= 16, 'пресеты различимы');
    assert.ok(sets.length >= 78, 'наборы различимы');

    // Папка не должна попадать в пресеты: иначе в списке выбора появится
    // узел, на который нельзя сослаться
    for (const f of folders) assert.equal(f.is_set, 0);
  });
});

test('фурнитура: сводка каталога', () => {
  withDb((db) => {
    const s = furnStats(db);
    assert.ok(s.sets >= 78, 'наборов не меньше эталонных');
    assert.ok(s.presets >= 16, 'пресетов не меньше эталонных');
    assert.ok(s.linkedPresets >= 16, 'эталонные пресеты привязаны к наборам');
    // 776 было до удаления ручек из комплектов (миграция 023)
    assert.equal(s.specRows, 763);
    assert.equal(s.restrictions, 219);
    assert.ok(s.openTunes >= 112, 'ограничения открывания эталона на месте');
  });
});

test('фурнитура: состав набора расшифрован — детали с артикулами и именами', () => {
  withDb((db) => {
    const nodes = listFurnNodes(db);
    const dk = nodes.find((n) => n.code === 'VAR-00021');
    assert.ok(dk, 'набор FN_GU DK есть в каталоге');

    const detail = getFurnSetDetail(db, dk.ref);
    assert.ok(detail, 'состав читается');
    assert.equal(detail.set.name, 'FN_GU DK');
    // 16 строк: было 17, но строка «Ручки оконные» убрана (миграция 023)
    assert.equal(detail.rows.length, 16, 'шестнадцать строк состава');

    // Каждая строка должна быть расшифрована: пользователь правит состав по
    // названиям деталей, а не по UUID
    for (const r of detail.rows) {
      assert.ok(r.item || r.nested, `строка elm=${r.elm} расшифрована`);
      assert.ok((r.item?.name || r.nested?.name), `у строки elm=${r.elm} есть название`);
    }

    // Набор используется двумя пресетами — это видно в карточке
    assert.equal(detail.presets.length, 2, 'два пресета ссылаются на FN_GU DK');
  });
});

test('фурнитура: у набора видны строки с порогом по весу', () => {
  withDb((db) => {
    const nodes = listFurnNodes(db);
    const dk = nodes.find((n) => n.code === 'VAR-00021');
    const detail = getFurnSetDetail(db, dk.ref);
    const weighted = detail.rows.filter((r) => r.flap_weight_min > 0 || r.flap_weight_max > 0);
    assert.ok(weighted.length > 0, 'есть детали с порогом по весу');
    const part = weighted.find((r) => /снижения нагрузки/i.test(r.item?.name ?? ''));
    assert.ok(part, 'разгружатель с порогом виден в составе');
    assert.equal(part.flap_weight_min, 131, 'порог 131 кг');
  });
});

test('фурнитура: материалы для добавления в состав', () => {
  withDb((db) => {
    const parts = listFurnParts(db);
    assert.ok(parts.length > 300, `материалов достаточно много: ${parts.length}`);
    for (const p of parts) {
      assert.ok(p.ref, 'у материала есть ссылка на номенклатуру');
      assert.ok(p.name, 'у материала есть название');
    }
    // Поиск по названию
    const found = listFurnParts(db, 'ножницы');
    assert.ok(found.length > 0, 'поиск по «ножницы» что-то находит');
    for (const p of found) assert.match(p.name.toLowerCase(), /ножниц/);
  });
});

test('фурнитура: добавление, правка и удаление строки состава', () => {
  withDb((db) => {
    const nodes = listFurnNodes(db);
    const dk = nodes.find((n) => n.code === 'VAR-00021');
    const before = getFurnSetDetail(db, dk.ref).rows.length;

    const parts = listFurnParts(db, 'шуруп');
    assert.ok(parts.length > 0, 'есть шуруп для добавления');

    const created = createFurnRow(db, dk.ref, {
      elm: 99, nom_ref: parts[0].ref, quantity: 7, side: 0,
    });
    assert.ok(created.ok, `строка добавлена: ${created.error ?? ''}`);
    assert.ok(created.id > 0);

    let detail = getFurnSetDetail(db, dk.ref);
    assert.equal(detail.rows.length, before + 1, 'состав вырос на строку');
    const added = detail.rows.find((r) => r.id === created.id);
    assert.ok(added, 'добавленная строка читается');
    assert.equal(added.elm, 99);
    assert.equal(added.quantity, 7);
    assert.ok(added.item?.name, 'деталь расшифрована');

    // Правка количества
    const upd = updateFurnRow(db, created.id, { quantity: 25 });
    assert.ok(upd.ok, 'строка изменена');
    detail = getFurnSetDetail(db, dk.ref);
    assert.equal(detail.rows.find((r) => r.id === created.id).quantity, 25);

    // Удаление
    const del = deleteFurnRow(db, created.id);
    assert.ok(del.ok, 'строка удалена');
    detail = getFurnSetDetail(db, dk.ref);
    assert.equal(detail.rows.length, before, 'состав вернулся к исходному');
  });
});

test('фурнитура: строку нельзя добавить без детали', () => {
  withDb((db) => {
    const nodes = listFurnNodes(db);
    const dk = nodes.find((n) => n.code === 'VAR-00021');

    const noNom = createFurnRow(db, dk.ref, { elm: 5, quantity: 1 });
    assert.equal(noNom.ok, false, 'без детали строку не создать');
    assert.match(noNom.error, /материал/i);

    const badSet = createFurnRow(db, 'нет-такого-набора', { elm: 1, nom_ref: 'x' });
    assert.equal(badSet.ok, false, 'в несуществующий набор строку не добавить');
  });
});

test('места: без номера места создаётся НОВОЕ место', () => {
  withDb((db) => {
    const nodes = listFurnNodes(db);
    const dk = nodes.find((n) => n.code === 'VAR-00021');
    const d = getFurnSetDetail(db, dk.ref);
    const maxElm = Math.max(...d.rows.map((r) => r.elm));

    // elm не передан — сервер назначает следующий свободный
    const r = createFurnRow(db, dk.ref, { nom_ref: 'x', quantity: 1 });
    assert.equal(r.ok, true, 'строка создана');
    assert.equal(r.elm, maxElm + 1, `новое место ${r.elm} — следующее после ${maxElm}`);
    assert.equal(r.dop, 0, 'основная деталь, добавка 0');
  });
});

test('места: без добавки деталь встаёт спутником в существующее место', () => {
  withDb((db) => {
    const nodes = listFurnNodes(db);
    const dk = nodes.find((n) => n.code === 'VAR-00021');
    const d = getFurnSetDetail(db, dk.ref);
    // Место, где уже есть основная деталь
    const elm = d.rows.find((r) => Number(r.dop) === 0).elm;

    const r1 = createFurnRow(db, dk.ref, { elm, nom_ref: 'x', quantity: 1 });
    assert.equal(r1.ok, true);
    assert.equal(r1.elm, elm, 'деталь в том же месте');
    assert.ok(r1.dop > 0, `добавка ${r1.dop} — спутник, а не дубль основной`);

    // Вторая — следующая свободная добавка
    const r2 = createFurnRow(db, dk.ref, { elm, nom_ref: 'x', quantity: 1 });
    assert.equal(r2.ok, true);
    assert.notEqual(r2.dop, r1.dop, 'добавки не повторяются');
  });
});

test('места: занятую пару (место, добавка) создать нельзя', () => {
  withDb((db) => {
    const nodes = listFurnNodes(db);
    const dk = nodes.find((n) => n.code === 'VAR-00021');
    const d = getFurnSetDetail(db, dk.ref);
    const row = d.rows[0];

    const clash = createFurnRow(db, dk.ref, { elm: row.elm, dop: row.dop, nom_ref: 'x' });
    assert.equal(clash.ok, false, 'дубль пары отклонён');
    assert.match(clash.error, /уже есть/i);
  });
});

test('места: перенос строки на занятую пару отклоняется', () => {
  withDb((db) => {
    const nodes = listFurnNodes(db);
    const dk = nodes.find((n) => n.code === 'VAR-00021');
    const d = getFurnSetDetail(db, dk.ref);
    // Две строки в разных местах
    const a = d.rows.find((r) => Number(r.dop) === 0);
    const b = d.rows.find((r) => r.elm !== a.elm && Number(r.dop) === 0);

    const r = updateFurnRow(db, b.id, { elm: a.elm, dop: 0 });
    assert.equal(r.ok, false, 'перенос на занятое место отклонён');
    assert.equal(r.code, 'bad_request', 'это ошибка запроса, а не «не найдено»');
  });
});

test('места: перенос строки в свободное место работает', () => {
  withDb((db) => {
    const nodes = listFurnNodes(db);
    const dk = nodes.find((n) => n.code === 'VAR-00021');
    const d = getFurnSetDetail(db, dk.ref);
    const row = d.rows.find((r) => Number(r.dop) === 0);
    const freeElm = Math.max(...d.rows.map((r) => r.elm)) + 100;

    const r = updateFurnRow(db, row.id, { elm: freeElm, dop: 0 });
    assert.equal(r.ok, true, 'перенос прошёл');
    const after = getFurnSetDetail(db, dk.ref).rows.find((x) => x.id === row.id);
    assert.equal(after.elm, freeElm, 'строка в новом месте');
  });
});

test('места: удаление места убирает основную деталь и спутники', () => {
  withDb((db) => {
    const nodes = listFurnNodes(db);
    const dk = nodes.find((n) => n.code === 'VAR-00021');
    const d = getFurnSetDetail(db, dk.ref);

    // Берём место с самой большой группой — там точно есть спутники
    const byElm = new Map();
    for (const r of d.rows) {
      if (!byElm.has(r.elm)) byElm.set(r.elm, []);
      byElm.get(r.elm).push(r);
    }
    const [elm, list] = [...byElm.entries()].sort((a, b) => b[1].length - a[1].length)[0];

    const before = d.rows.length;
    const res = deleteFurnPlace(db, dk.ref, elm);
    assert.equal(res.ok, true, 'место удалено');
    assert.equal(res.deleted, list.length, `удалено ${res.deleted} из ${list.length}`);

    const after = getFurnSetDetail(db, dk.ref);
    assert.equal(after.rows.filter((r) => r.elm === elm).length, 0, 'в месте пусто');
    assert.equal(after.rows.length, before - list.length, 'остальные места не тронуты');
  });
});

test('места: удаление места убирает его условия по размеру', () => {
  withDb((db) => {
    const nodes = listFurnNodes(db);
    const dk = nodes.find((n) => n.code === 'VAR-00021');
    const d = getFurnSetDetail(db, dk.ref);

    // Место, у которого есть условие по размеру
    const withRestr = d.rows.find((r) => (r.restrictions || []).length > 0);
    if (!withRestr) return; // в этом наборе таких нет

    const elm = withRestr.elm;
    const cntBefore = db.prepare(
      'SELECT COUNT(*) c FROM furn_restrictions WHERE set_ref = ? AND elm = ?',
    ).get(dk.ref, elm).c;
    assert.ok(cntBefore > 0, 'условия были');

    deleteFurnPlace(db, dk.ref, elm);

    const cntAfter = db.prepare(
      'SELECT COUNT(*) c FROM furn_restrictions WHERE set_ref = ? AND elm = ?',
    ).get(dk.ref, elm).c;
    assert.equal(cntAfter, 0, 'условия удалены вместе со строками');
  });
});

test('места: удалить несуществующее место нельзя', () => {
  withDb((db) => {
    const nodes = listFurnNodes(db);
    const dk = nodes.find((n) => n.code === 'VAR-00021');
    const r = deleteFurnPlace(db, dk.ref, 99999);
    assert.equal(r.ok, false);
    assert.match(r.error, /нет деталей/i);
  });
});

test('фурнитура: пресет привязывается к набору', () => {
  withDb((db) => {
    const presets = listFurnPresets(db);
    // Берём пресет и меняем ему набор, потом возвращаем
    const p = presets.find((x) => x.furn_set_ref);
    assert.ok(p, 'есть пресет с набором');
    const original = p.furn_set_ref;

    const nodes = listFurnNodes(db).filter((n) => n.is_set);
    const other = nodes.find((n) => n.ref !== original);
    assert.ok(other, 'есть другой набор');

    const r = setPresetSet(db, p.ref, other.ref);
    assert.ok(r.ok, `связь изменена: ${r.error ?? ''}`);
    assert.equal(listFurnPresets(db).find((x) => x.ref === p.ref).furn_set_ref, other.ref);

    setPresetSet(db, p.ref, original);
    assert.equal(listFurnPresets(db).find((x) => x.ref === p.ref).furn_set_ref, original);
  });
});

test('фурнитура: пресет нельзя привязать к другому пресету', () => {
  withDb((db) => {
    const presets = listFurnPresets(db);
    const a = presets[0];
    const b = presets[1];
    const r = setPresetSet(db, a.ref, b.ref);
    assert.equal(r.ok, false, 'пресет не может ссылаться на пресет');
    assert.match(r.error, /набор/i);
  });
});

test('фурнитура: у набора нельзя запросить несуществующий состав', () => {
  withDb((db) => {
    assert.equal(getFurnSetDetail(db, 'нет-такого'), null);
  });
});

// ─── Ограничения по размеру ────────────────────────────────────────────
//
// Это механизм «деталь ставится при такой-то длине стороны». Проверяем и
// хранение правки, и то, что расчёт её действительно учитывает.

test('ограничения: у строки состава видны условия по размеру', () => {
  withDb((db) => {
    const dk = listFurnNodes(db).find((n) => n.code === 'VAR-00021');
    const d = getFurnSetDetail(db, dk.ref);
    const withCond = d.rows.filter((r) => r.restrictions.length > 0);
    assert.ok(withCond.length >= 4, `строк с условием: ${withCond.length}`);

    for (const r of withCond) {
      for (const x of r.restrictions) {
        assert.ok(x.side >= 1 && x.side <= 4, 'сторона от 1 до 4');
        assert.ok(x.lmax === 0 || x.lmin <= x.lmax, 'границы не перевёрнуты');
      }
    }
  });
});

test('ограничения: стороны подписаны тем, чем меряются', () => {
  // 1 и 3 — ширина, 2 и 4 — высота. Это доказано прогоном эталона, и
  // подпись в интерфейсе должна совпадать с расчётом.
  assert.match(FURN_SIDE_LABELS[1], /ширина/);
  assert.match(FURN_SIDE_LABELS[2], /высота/);
  assert.match(FURN_SIDE_LABELS[3], /ширина/);
  assert.match(FURN_SIDE_LABELS[4], /высота/);
});

test('ограничения: добавить, изменить и удалить условие', () => {
  withDb((db) => {
    const dk = listFurnNodes(db).find((n) => n.code === 'VAR-00021');
    const d = getFurnSetDetail(db, dk.ref);
    const row = d.rows.find((r) => r.restrictions.length === 0);
    assert.ok(row, 'есть строка без условия');

    const c = createFurnRestriction(db, row.id, { side: 1, lmin: 900, lmax: 1100 });
    assert.ok(c.ok, `условие добавлено: ${c.error ?? ''}`);

    let detail = getFurnSetDetail(db, dk.ref);
    let found = detail.rows.find((r) => r.id === row.id).restrictions;
    assert.equal(found.length, 1);
    assert.equal(found[0].side, 1);
    assert.equal(found[0].lmin, 900);
    assert.equal(found[0].lmax, 1100);

    assert.ok(updateFurnRestriction(db, c.id, { lmin: 950 }).ok);
    detail = getFurnSetDetail(db, dk.ref);
    found = detail.rows.find((r) => r.id === row.id).restrictions;
    assert.equal(found[0].lmin, 950, 'нижняя граница изменилась');

    assert.ok(deleteFurnRestriction(db, c.id).ok);
    detail = getFurnSetDetail(db, dk.ref);
    assert.equal(detail.rows.find((r) => r.id === row.id).restrictions.length, 0);
  });
});

test('ограничения: одно условие на сторону — повтор заменяет', () => {
  withDb((db) => {
    const dk = listFurnNodes(db).find((n) => n.code === 'VAR-00021');
    const row = getFurnSetDetail(db, dk.ref).rows.find((r) => r.restrictions.length === 0);

    const a = createFurnRestriction(db, row.id, { side: 2, lmin: 500, lmax: 600 });
    const b = createFurnRestriction(db, row.id, { side: 2, lmin: 700, lmax: 800 });
    assert.ok(a.ok && b.ok);

    const found = getFurnSetDetail(db, dk.ref).rows.find((r) => r.id === row.id).restrictions;
    assert.equal(found.length, 1, 'условие на сторону одно');
    assert.equal(found[0].lmin, 700, 'осталось последнее');
  });
});

test('ограничения: некорректные значения отклоняются', () => {
  withDb((db) => {
    const dk = listFurnNodes(db).find((n) => n.code === 'VAR-00021');
    const row = getFurnSetDetail(db, dk.ref).rows[0];

    const badSide = createFurnRestriction(db, row.id, { side: 9 });
    assert.equal(badSide.ok, false);
    assert.match(badSide.error, /сторон/i);

    const badRange = createFurnRestriction(db, row.id, { side: 1, lmin: 2000, lmax: 1000 });
    assert.equal(badRange.ok, false);
    assert.match(badRange.error, /границ/i);

    const noRow = createFurnRestriction(db, 999999, { side: 1 });
    assert.equal(noRow.ok, false);
  });
});

test('ограничения: условие меняет состав при разном размере', () => {
  withDb((db) => {
    const PRESET = '44624c42-0c4d-11ed-9611-84f1e8809c54';
    // Планка ножниц выбирается по ширине: до 750 одна, от 751 другая
    const small = previewFurnSpec(db, { presetRef: PRESET, width: 600, height: 1200 });
    const big = previewFurnSpec(db, { presetRef: PRESET, width: 1100, height: 1200 });
    assert.ok(small.lines.length > 0 && big.lines.length > 0);

    const nameOf = (r) => r.lines.map((l) => String(l.name)).join(' | ');
    assert.match(nameOf(small), /ножниц.*390-750|ножниц.*390/);
    assert.match(nameOf(big), /ножниц.*951-1400|ножниц.*751-1000/);
    assert.notEqual(nameOf(small), nameOf(big), 'состав зависит от ширины');
  });
});

// ─── Предпросмотр состава ──────────────────────────────────────────────

test('предпросмотр: состав для створки заданного размера', () => {
  withDb((db) => {
    const PRESET = '44624c42-0c4d-11ed-9611-84f1e8809c54';
    const r = previewFurnSpec(db, { presetRef: PRESET, width: 882, height: 1133 });
    assert.ok(r.lines.length > 10, `деталей: ${r.lines.length}`);
    assert.equal(r.problems.length, 0, 'без предупреждений');
    assert.ok(r.setName, 'название набора известно');

    // Все строки расшифрованы: имя, количество, единица
    for (const l of r.lines) {
      assert.ok(l.name, 'у детали есть название');
      assert.ok(l.qty > 0, 'количество положительное');
      assert.ok(l.unit, 'единица измерения задана');
    }
  });
});

test('предпросмотр: ручек в составе нет', () => {
  withDb((db) => {
    const PRESET = '44624c42-0c4d-11ed-9611-84f1e8809c54';
    const r = previewFurnSpec(db, { presetRef: PRESET, width: 882, height: 1133 });
    const handles = r.lines.filter((l) => /ручк|HOPPE|REHAU|KISI/i.test(String(l.name)));
    assert.equal(handles.length, 0, 'ручка приходит из свойств створки, а не из комплекта');
  });
});

test('предпросмотр: без размеров и без фурнитуры — внятная ошибка', () => {
  withDb((db) => {
    const noDims = previewFurnSpec(db, { presetRef: 'x', width: 0, height: 0 });
    assert.equal(noDims.lines.length, 0);
    assert.match(noDims.problems[0].message, /размер/i);

    const noPreset = previewFurnSpec(db, { presetRef: 'нет-такого', width: 800, height: 1200 });
    assert.equal(noPreset.lines.length, 0);
    assert.match(noPreset.problems[0].message, /не найдена/i);
  });
});

test('предпросмотр: вес створки отсекает детали для тяжёлых', () => {
  withDb((db) => {
    const PRESET = '44624c42-0c4d-11ed-9611-84f1e8809c54';
    const light = previewFurnSpec(db, { presetRef: PRESET, width: 882, height: 1133, weight: 40 });
    const heavy = previewFurnSpec(db, { presetRef: PRESET, width: 882, height: 1133, weight: 200 });

    const hasBooster = (r) => r.lines.some((l) => /снижения нагрузки/i.test(String(l.name)));
    assert.equal(hasBooster(light), false, 'на 40 кг разгружателя нет');
    assert.equal(hasBooster(heavy), true, 'на 200 кг разгружатель есть');
  });
});

// ─── Ссылка «провалиться в набор» ─────────────────────────────────────
//
// В спецификации пресета и в панели «Спецификация фурнитуры» конструктора
// имя набора — ссылка: по клику открывается его состав. Чтобы это работало,
// предпросмотр должен отдавать ref набора, а не только его имя.

test('ссылка: предпросмотр отдаёт ref набора вместе с именем', () => {
  withDb((db) => {
    const PRESET = '44624c42-0c4d-11ed-9611-84f1e8809c54';
    const r = previewFurnSpec(db, { presetRef: PRESET, width: 882, height: 1133 });

    assert.ok(r.setName, 'имя набора есть');
    assert.ok(r.setRef, 'ref набора есть');
    assert.equal(typeof r.setRef, 'string', 'ref — строка');

    // Ref действительно указывает на набор в каталоге, а не на что попало:
    // по нему интерфейс открывает состав.
    const row = db.prepare('SELECT ref, name, is_set FROM furn_sets WHERE ref = ?').get(r.setRef);
    assert.ok(row, 'набор с таким ref существует');
    assert.equal(row.name, r.setName, 'имя совпадает с набором по ссылке');
    assert.equal(row.is_set, 1, 'ссылка ведёт именно на набор, а не на пресет');
  });
});

test('ссылка: без размеров ref пуст — ссылаться не на что', () => {
  withDb((db) => {
    const r = previewFurnSpec(db, { presetRef: 'x', width: 0, height: 0 });
    assert.equal(r.setRef, null);
  });
});

test('ссылка: без пресета ref пуст', () => {
  withDb((db) => {
    const r = previewFurnSpec(db, { presetRef: 'нет-такого', width: 800, height: 1200 });
    assert.equal(r.setRef, null);
  });
});

test('ссылка: набор из предпросмотра открывается своим детальным запросом', () => {
  withDb((db) => {
    const PRESET = '44624c42-0c4d-11ed-9611-84f1e8809c54';
    const r = previewFurnSpec(db, { presetRef: PRESET, width: 882, height: 1133 });

    // Ровно то, что делает клик по ссылке: загрузка состава по ref
    const detail = getFurnSetDetail(db, r.setRef);
    assert.ok(detail, 'состав набора получен по ссылке');
    assert.equal(detail.set.ref, r.setRef, 'открылся тот же набор');
    assert.ok(detail.rows.length > 0, 'у набора есть состав');
    assert.ok(detail.presets.length > 0, 'видно, какие пресеты на него ссылаются');
  });
});

test('ссылка: все пресеты с набором отдают рабочий ref', () => {
  withDb((db) => {
    const presets = listFurnPresets(db).filter((p) => p.furn_set_ref);
    assert.ok(presets.length > 0, 'в каталоге есть привязанные пресеты');

    for (const p of presets) {
      const r = previewFurnSpec(db, { presetRef: p.ref, width: 900, height: 1200 });
      assert.ok(r.setRef, `у пресета «${p.name}» есть ссылка на набор`);
      assert.ok(getFurnSetDetail(db, r.setRef), `ссылка «${p.name}» открывается`);
    }
  });
});

// ─── Вложенные наборы и материалы ─────────────────────────────────────
//
// Строка состава ссылается либо на вложенный НАБОР, либо на одиночный
// МАТЕРИАЛ — и то и другое должно быть ссылкой, но вести в разные места.
// Признак вложенности — флаг is_set_row, а не «не нашлось среди материалов»:
// комплект заведён и как материал тоже (продаётся отдельной позицией).

test('вложенность: вложенный набор отличается от материала', () => {
  withDb((db) => {
    const sets = listFurnNodes(db).filter((n) => n.is_set && n.rows_count > 0);
    let found = null;
    for (const s of sets) {
      const d = getFurnSetDetail(db, s.ref);
      if (d.rows.some((r) => r.nested)) { found = d; break; }
    }
    assert.ok(found, 'в каталоге есть набор с вложениями');

    const nested = found.rows.filter((r) => r.nested);
    const materials = found.rows.filter((r) => r.item);
    assert.ok(nested.length > 0, 'вложенные наборы найдены');
    assert.ok(materials.length > 0, 'материалы найдены');

    // Строка не может быть одновременно набором и материалом
    for (const r of found.rows) {
      assert.ok(!(r.nested && r.item),
        `строка elm ${r.elm} не может быть и набором, и материалом`);
    }
  });
});

test('вложенность: у вложенного набора есть ref, имя и число строк', () => {
  withDb((db) => {
    const sets = listFurnNodes(db).filter((n) => n.is_set && n.rows_count > 0);
    let found = null;
    for (const s of sets) {
      const d = getFurnSetDetail(db, s.ref);
      if (d.rows.some((r) => r.nested)) { found = d; break; }
    }
    assert.ok(found);

    for (const r of found.rows.filter((x) => x.nested)) {
      assert.ok(r.nested.ref, 'у вложенного набора есть ref');
      assert.ok(r.nested.name, 'есть имя');
      assert.ok(r.nested.rowsCount > 0, 'есть число строк состава');
      assert.equal(typeof r.nested.isSet, 'boolean', 'признак набора');
    }
  });
});

test('вложенность: вложенный набор открывается своим составом', () => {
  withDb((db) => {
    const sets = listFurnNodes(db).filter((n) => n.is_set && n.rows_count > 0);
    let found = null;
    for (const s of sets) {
      const d = getFurnSetDetail(db, s.ref);
      if (d.rows.some((r) => r.nested)) { found = d; break; }
    }
    const nested = found.rows.find((r) => r.nested);

    // Ровно то, что делает клик по ссылке
    const detail = getFurnSetDetail(db, nested.nested.ref);
    assert.ok(detail, 'вложенный набор открывается');
    assert.equal(detail.set.name, nested.nested.name, 'открылся тот же набор');
    assert.ok(detail.rows.length > 0, 'у него есть состав');
  });
});

test('вложенность: у материала есть id для карточки', () => {
  withDb((db) => {
    const d = getFurnSetDetail(db, '034a09f4-3fc3-11f1-9473-8ed713128e46');
    assert.ok(d, 'набор найден');
    const items = d.rows.filter((r) => r.item);
    assert.ok(items.length > 0, 'в наборе есть материалы');

    for (const r of items) {
      assert.ok(r.item.id, 'у материала есть id — по нему открывается карточка');
      assert.ok(r.item.legacyRef, 'сохранён legacy_ref — исходная ссылка каталога');
    }
  });
});

test('вложенность: карточка материала находится по id', () => {
  withDb((db) => {
    const d = getFurnSetDetail(db, '034a09f4-3fc3-11f1-9473-8ed713128e46');
    const row = d.rows.find((r) => r.item);

    // Ровно то, что делает клик по ссылке материала
    const item = db.prepare('SELECT id, name FROM mat_items WHERE id = ?').get(row.item.id);
    assert.ok(item, 'материал найден по id');
    assert.equal(item.name, row.item.name, 'открылся тот же материал');
  });
});

test('вложенность: глубина каталога больше одного уровня', () => {
  withDb((db) => {
    // В каталоге есть цепочки набор → набор → набор. Переход рекурсивный,
    // поэтому такая глубина должна открываться.
    const byRef = new Map(listFurnNodes(db).map((n) => [n.ref, n]));
    let maxDepth = 0;

    const walk = (ref, depth, seen) => {
      if (depth > 10 || seen.has(ref)) return;
      seen.add(ref);
      const d = getFurnSetDetail(db, ref);
      if (!d) return;
      for (const r of d.rows) {
        if (r.nested) {
          maxDepth = Math.max(maxDepth, depth + 1);
          walk(r.nested.ref, depth + 1, new Set(seen));
        }
      }
    };
    for (const n of byRef.values()) if (n.is_set && n.rows_count > 0) walk(n.ref, 1, new Set());

    assert.ok(maxDepth >= 2, `глубина вложенности ${maxDepth}`);
  });
});

test('вложенность: предпросмотр отдаёт itemId у строк', () => {
  withDb((db) => {
    const PRESET = '44624c42-0c4d-11ed-9611-84f1e8809c54';
    const r = previewFurnSpec(db, { presetRef: PRESET, width: 882, height: 1133 });
    assert.ok(r.lines.length > 0);

    const withId = r.lines.filter((l) => l.itemId);
    assert.equal(withId.length, r.lines.length, 'у каждой строки есть id материала');

    // id ведёт на существующий материал
    for (const l of r.lines.slice(0, 5)) {
      const it = db.prepare('SELECT name FROM mat_items WHERE id = ?').get(l.itemId);
      assert.ok(it, `материал по id строки «${l.name}» найден`);
      assert.equal(it.name, l.name, 'название совпадает');
    }
  });
});

// ─── Набор входит в чужой состав ──────────────────────────────────────
//
// Набор попадает в расчёт не только через пресет: он бывает вложенным, и
// тогда его разворачивает родительский набор. Такой набор используется —
// предупреждать о нём нельзя.

test('вхождение: у набора видны наборы, в состав которых он входит', () => {
  withDb((db) => {
    const d = getFurnSetDetail(db, '034a09f4-3fc3-11f1-9473-8ed713128e46');
    assert.ok(d, 'набор найден');
    assert.ok(Array.isArray(d.usedInSets), 'поле usedInSets есть');

    // FN_GU GV входит в чьи-то наборы — проверяем на вложенном
    const nested = db.prepare(`
      SELECT f.set_ref, s.name FROM furn_spec f
        JOIN furn_sets s ON s.ref = f.set_ref
       WHERE f.is_set_row = 1 AND f.nom_ref = ? LIMIT 1
    `).get('034a09f4-3fc3-11f1-9473-8ed713128e46');

    if (nested) {
      const parent = getFurnSetDetail(db, nested.set_ref);
      const child = parent.rows.find((r) => r.nested?.ref === '034a09f4-3fc3-11f1-9473-8ed713128e46');
      if (child) {
        const childDetail = getFurnSetDetail(db, '034a09f4-3fc3-11f1-9473-8ed713128e46');
        const names = childDetail.usedInSets.map((x) => x.name);
        assert.ok(names.includes(nested.name), `вложенный набор виден в «входит в» (${names.join(', ')})`);
      }
    }
  });
});

test('вхождение: у вложенного набора есть ref, имя и число строк', () => {
  withDb((db) => {
    // Берём набор, который точно вложен
    const row = db.prepare(`
      SELECT f.nom_ref FROM furn_spec f
       WHERE f.is_set_row = 1
         AND EXISTS (SELECT 1 FROM furn_sets s WHERE s.ref = f.nom_ref)
       LIMIT 1
    `).get();
    assert.ok(row, 'вложенная строка есть');

    const d = getFurnSetDetail(db, row.nom_ref);
    assert.ok(d, 'вложенный набор открывается');
    assert.ok(d.usedInSets.length > 0, 'видно, в какие наборы он входит');
    for (const s of d.usedInSets) {
      assert.ok(s.ref, 'у родителя есть ref');
      assert.ok(s.name, 'есть имя');
      assert.ok(s.rows_count > 0, 'есть число строк');
    }
  });
});

test('вхождение: набор без пресета, но вложенный — не сирота', () => {
  withDb((db) => {
    // Ищем набор, у которого нет пресетов, но он входит в чей-то состав
    const candidates = db.prepare(`
      SELECT s.ref FROM furn_sets s
       WHERE s.is_set = 1 AND s.is_folder = 0
         AND NOT EXISTS (SELECT 1 FROM furn_sets p WHERE p.furn_set_ref = s.ref)
         AND EXISTS (SELECT 1 FROM furn_spec f WHERE f.nom_ref = s.ref AND f.is_set_row = 1)
       LIMIT 1
    `).get();
    if (!candidates) return; // все наборы привязаны к пресетам

    const d = getFurnSetDetail(db, candidates.ref);
    assert.equal(d.presets.length, 0, 'пресетов нет');
    assert.ok(d.usedInSets.length > 0, 'но входит в наборы — значит используется');
  });
});

test('вхождение: сирота не входит ни в один набор', () => {
  withDb((db) => {
    const orphan = db.prepare(`
      SELECT s.ref FROM furn_sets s
       WHERE s.is_set = 1 AND s.is_folder = 0
         AND NOT EXISTS (SELECT 1 FROM furn_sets p WHERE p.furn_set_ref = s.ref)
         AND NOT EXISTS (SELECT 1 FROM furn_spec f WHERE f.nom_ref = s.ref AND f.is_set_row = 1)
       LIMIT 1
    `).get();
    if (!orphan) return;

    const d = getFurnSetDetail(db, orphan.ref);
    assert.equal(d.presets.length, 0, 'пресетов нет');
    assert.equal(d.usedInSets.length, 0, 'ни в один набор не входит — предупреждение уместно');
  });
});

test('вхождение: родитель находится только по строкам-наборам', () => {
  withDb((db) => {
    // Строка, которая ссылается на набор, но НЕ помечена как набор (такие
    // в каталоге тоже есть) — родителем считаться не должна: движок её
    // разворачивает как материал.
    const mismatch = db.prepare(`
      SELECT f.set_ref, f.nom_ref FROM furn_spec f
       WHERE f.is_set_row = 0
         AND EXISTS (SELECT 1 FROM furn_sets s WHERE s.ref = f.nom_ref)
       LIMIT 1
    `).get();
    if (!mismatch) return;

    const d = getFurnSetDetail(db, mismatch.nom_ref);
    if (!d) return;
    const names = d.usedInSets.map((x) => x.ref);
    const parent = db.prepare('SELECT name FROM furn_sets WHERE ref = ?').get(mismatch.set_ref);
    assert.ok(!names.includes(mismatch.set_ref),
      `родитель «${parent?.name}» не учитывается: строка не помечена как набор`);
  });
});

// ─── Допуски пресета: сохранение ──────────────────────────────────────
//
// Допуски живут у пресета: конструктор ставит на створку именно его. Размеры
// задаются по осям (ширина и высота), а в базе разложены по четырём сторонам,
// поэтому сохранение пишет значение в обе стороны оси.

test('допуски пресета: ширина и высота сохраняются в обе стороны оси', () => {
  withDb((db) => {
    const p = db.prepare(
      'SELECT ref, name FROM furn_sets WHERE is_set = 0 AND is_folder = 0 LIMIT 1',
    ).get();
    assert.ok(p, 'пресет есть');

    const r = setPresetLimits(db, p.ref, {
      flap_weight_max: 90,
      width: { min: 500, max: 1200 },
      height: { min: 600, max: 2400 },
    });
    assert.equal(r.ok, true, r.error);

    const d = getFurnSetDetail(db, p.ref);
    assert.equal(d.set.flap_weight_max, 90, 'вес сохранён');
    assert.equal(d.limits.width.min, 500, 'ширина от');
    assert.equal(d.limits.width.max, 1200, 'ширина до');
    assert.equal(d.limits.height.min, 600, 'высота от');
    assert.equal(d.limits.height.max, 2400, 'высота до');

    // Стороны 1 и 3 меряются шириной, 2 и 4 — высотой
    const bySide = new Map(d.tunes.map((x) => [x.side, x]));
    assert.equal(bySide.get(1).lmin, 500, 'нижняя = ширина от');
    assert.equal(bySide.get(3).lmax, 1200, 'верхняя = ширина до');
    assert.equal(bySide.get(2).lmin, 600, 'правая = высота от');
    assert.equal(bySide.get(4).lmax, 2400, 'левая = высота до');
  });
});

test('допуски пресета: пустое поле снимает ограничение', () => {
  withDb((db) => {
    const p = db.prepare(
      'SELECT ref FROM furn_sets WHERE is_set = 0 AND is_folder = 0 LIMIT 1',
    ).get();

    setPresetLimits(db, p.ref, {
      flap_weight_max: 90, width: { min: 500, max: 1200 }, height: { min: 600, max: 2400 },
    });
    const r = setPresetLimits(db, p.ref, {
      flap_weight_max: null, width: { min: 0, max: 0 }, height: { min: 0, max: 0 },
    });
    assert.equal(r.ok, true, r.error);

    const d = getFurnSetDetail(db, p.ref);
    assert.equal(d.set.flap_weight_max, null, 'вес снят');
    assert.equal(d.limits.width.max, Infinity, 'ширина без предела');
    assert.equal(d.limits.height.max, Infinity, 'высота без предела');
  });
});

test('допуски пресета: минимум больше максимума отклоняется', () => {
  withDb((db) => {
    const p = db.prepare(
      'SELECT ref FROM furn_sets WHERE is_set = 0 AND is_folder = 0 LIMIT 1',
    ).get();
    const r = setPresetLimits(db, p.ref, { width: { min: 1500, max: 1000 } });
    assert.equal(r.ok, false);
    assert.match(r.error, /минимум 1500 больше максимума 1000/);
  });
});

test('допуски пресета: у набора допуски не правятся', () => {
  withDb((db) => {
    const set = db.prepare('SELECT ref FROM furn_sets WHERE is_set = 1 LIMIT 1').get();
    const r = setPresetLimits(db, set.ref, { flap_weight_max: 90 });
    assert.equal(r.ok, false);
    assert.match(r.error, /это набор, а не пресет/);
  });
});

test('допуски пресета: несуществующий пресет отклоняется', () => {
  withDb((db) => {
    const r = setPresetLimits(db, 'нет-такого', { flap_weight_max: 90 });
    assert.equal(r.ok, false);
    assert.match(r.error, /не найден/);
  });
});

test('допуски пресета: отрицательный вес отклоняется', () => {
  withDb((db) => {
    const p = db.prepare(
      'SELECT ref FROM furn_sets WHERE is_set = 0 AND is_folder = 0 LIMIT 1',
    ).get();
    const r = setPresetLimits(db, p.ref, { flap_weight_max: -5 });
    assert.equal(r.ok, false);
    assert.match(r.error, /неотрицательное/);
  });
});

test('допуски пресета: допуски видны в детали как диапазоны по осям', () => {
  withDb((db) => {
    const p = db.prepare(
      'SELECT ref FROM furn_sets WHERE is_set = 0 AND is_folder = 0 LIMIT 1',
    ).get();
    setPresetLimits(db, p.ref, {
      width: { min: 500, max: 1000 }, height: { min: 600, max: 2000 },
    });
    const d = getFurnSetDetail(db, p.ref);
    assert.ok(d.limits, 'поле limits есть');
    assert.equal(d.limits.width.min, 500);
    assert.equal(d.limits.width.max, 1000);
    assert.equal(d.limits.height.min, 600);
    assert.equal(d.limits.height.max, 2000);
  });
});

test('допуски пресета: предпросмотр сообщает об ошибке размера', () => {
  withDb((db) => {
    const p = db.prepare(`
      SELECT p.ref, p.name FROM furn_sets p
       WHERE p.is_set = 0 AND p.is_folder = 0 AND p.furn_set_ref IS NOT NULL
       LIMIT 1
    `).get();
    assert.ok(p, 'пресет с набором');

    setPresetLimits(db, p.ref, {
      flap_weight_max: 80, width: { min: 500, max: 1000 }, height: { min: 600, max: 2000 },
    });

    const wide = previewFurnSpec(db, { presetRef: p.ref, width: 1500, height: 1500 });
    const codes = (wide.problems || []).map((x) => x.code);
    assert.ok(codes.includes('furn_width_exceeded'), `превышение ширины: ${codes.join(',')}`);

    const ok = previewFurnSpec(db, { presetRef: p.ref, width: 800, height: 1500, weight: 50 });
    const okCodes = (ok.problems || []).map((x) => x.code);
    assert.ok(!okCodes.some((c) => /^furn_(width|height|weight)_exceeded$/.test(c)),
      `в норме без ошибок: ${okCodes.join(',')}`);
  });
});
