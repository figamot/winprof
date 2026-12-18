/**
 * Тесты каталога фурнитуры в базе: миграции, импорт, чтение, цепочка
 * «контур → пресет → набор».
 *
 * Проверяем на настоящей базе проекта, а не на выдуманных данных: каталог
 * импортирован из эталона скриптом, и тест должен ловить расхождение между
 * схемой, импортом и чтением. Если базы нет (чистый клон), тесты пропускаются.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { openDatabase } from '../src/store/db.js';
import {
  loadFurnCatalog, listFurnRoots, furnStats, resolveFurnPreset, makeItemLookup,
  setPresetLimits, getFurnSetDetail,
} from '../src/store/furniture.js';
import { expandFurnSpec, partSide } from '../src/core/furniture.js';
import { createSchema, splitContour } from '../src/core/schemaBuilder.js';
import { expandFurnitureLines, collectItemErrors } from '../src/app/server.js';

const DB_PATH = join(import.meta.dirname, '..', 'data', 'oknaprofi.db');
const HAS_DB = existsSync(DB_PATH);

// Каталог в базе не пустой — иначе проверять нечего
function withDb(fn) {
  if (!HAS_DB) return null;
  const db = openDatabase(DB_PATH);
  try {
    const stats = furnStats(db);
    if (!stats.sets) return null;
    return fn(db, stats);
  } finally {
    db.close();
  }
}

test('каталог фурнитуры: миграции 020 и 021 применены', () => {
  withDb((db) => {
    const version = db.prepare('SELECT MAX(version) v FROM schema_version').get().v;
    assert.ok(version >= 21, `схема должна быть не ниже 21, сейчас ${version}`);

    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'furn_%' ORDER BY name",
    ).all().map((r) => r.name);
    assert.deepEqual(tables, [
      'furn_open_tunes', 'furn_restrictions', 'furn_sets', 'furn_spec',
    ], 'четыре таблицы каталога');

    // Колонка связи пресета с набором появилась в 021
    const cols = db.prepare('PRAGMA table_info(furn_sets)').all().map((c) => c.name);
    assert.ok(cols.includes('furn_set_ref'), 'есть ссылка пресет → набор');
    assert.ok(cols.includes('captured'), 'есть признак захвата');
  });
});

test('каталог фурнитуры: наполнение совпадает с эталоном', () => {
  withDb((db, stats) => {
    // Эталонные числа — минимум: свою фурнитуру теперь заводят и в
    // интерфейсе, поэтому в рабочей базе узлов может быть больше. Состав
    // эталонных наборов от этого не меняется.
    assert.ok(stats.sets >= 78, 'наборов с составом не меньше эталонных');
    assert.ok(stats.folders >= 3, 'папки фурнитурных систем на месте');
    assert.ok(stats.presets >= 16, 'узлы-пресеты на месте');
    assert.ok(stats.linkedPresets >= 16, 'у эталонных пресетов есть ссылка на набор');
    for (const name of ['Общее', 'G-U SCF', 'Футурусс Дерево 13/30']) {
      assert.ok(
        db.prepare('SELECT 1 AS x FROM furn_sets WHERE is_folder = 1 AND name = ?').get(name),
        `папка «${name}» есть в каталоге`,
      );
    }
    // 776 строк было в эталоне. 13 из них ссылались на вложенный набор
    // «Ручки оконные» — ручки убраны из комплектов (миграция 023), осталось 763.
    assert.equal(stats.specRows, 763, 'строк состава');
    assert.equal(stats.restrictions, 219, 'ограничений по длине стороны');
    assert.ok(stats.openTunes >= 112, 'ограничения открывания эталона на месте');
  });
});

test('каталог фурнитуры: ручек нет в составе комплектов', () => {
  withDb((db) => {
    // Набор «Ручки оконные» остаётся в каталоге, но на него больше никто
    // не ссылается: ручка выбирается в свойствах створки и попадает в
    // спецификацию своей строкой, а не через комплект.
    const handleSet = db.prepare("SELECT ref, name FROM furn_sets WHERE code = 'VAR-00044'").get();
    assert.ok(handleSet, 'набор ручек есть в каталоге');
    assert.equal(handleSet.name, 'Ручки оконные');

    const refs = db.prepare('SELECT COUNT(*) c FROM furn_spec WHERE nom_ref = ?').get(handleSet.ref).c;
    assert.equal(refs, 0, 'на набор ручек не ссылается ни одна строка состава');

    // И ни одна строка состава вне самого набора ручек не ведёт на материал-ручку
    const direct = db.prepare(`
      SELECT COUNT(*) c FROM furn_spec s JOIN mat_items i ON i.legacy_ref = s.nom_ref
       WHERE (i.name LIKE '%ручка%' OR i.name LIKE '%Ручка%')
         AND s.set_ref <> ?
    `).get(handleSet.ref).c;
    assert.equal(direct, 0, 'материалов-ручек в комплектах нет');
  });
});

test('каталог фурнитуры: у каждого набора есть система и предел веса', () => {
  withDb((db) => {
    const bad = db.prepare(`
      SELECT code, name, system_name, flap_weight_max FROM furn_sets
       WHERE is_set = 1 AND (system_name IS NULL OR flap_weight_max IS NULL)
    `).all();
    assert.equal(bad.length, 0, `наборы без системы или веса: ${JSON.stringify(bad)}`);

    // Названия систем — это папки каталога
    const systems = db.prepare(
      'SELECT DISTINCT system_name FROM furn_sets WHERE is_set = 1 ORDER BY system_name',
    ).all().map((r) => r.system_name);
    // Эталонных систем две; свою папку теперь можно создать в интерфейсе,
    // поэтому проверяем, что обе эталонные на месте.
    for (const name of ['G-U SCF', 'Футурусс Дерево 13/30']) {
      assert.ok(systems.includes(name), `система «${name}» есть в каталоге`);
    }
  });
});

test('каталог фурнитуры: цепочка контур → пресет → набор работает', () => {
  withDb((db) => {
    // Реальный случай из эталона: контур «Ш1/05» ссылается на этот пресет
    const PRESET = '44624c42-0c4d-11ed-9611-84f1e8809c54';
    const r = resolveFurnPreset(db, PRESET);

    assert.ok(r.preset, 'пресет найден');
    assert.equal(r.preset.id, 'VAR000003');
    assert.equal(r.preset.name, 'GU UNI-JET SCF Пов/откдное');
    assert.equal(r.preset.openType, 'ПоворотноОткидное');

    assert.ok(r.set, 'по ссылке furn_set найден набор');
    assert.equal(r.set.id, 'VAR-00021', 'это FN_GU DK — как в спецификации эталона');
    assert.ok(r.set.specification.length > 0, 'у набора есть состав');
    assert.ok(r.openTunes.length > 0, 'ограничения открывания заданы у пресета');
  });
});

test('каталог фурнитуры: неизвестный пресет не роняет расчёт', () => {
  withDb((db) => {
    for (const bad of [null, '', 'нет-такого-ref']) {
      const r = resolveFurnPreset(db, bad);
      assert.equal(r.preset, null);
      assert.equal(r.set, null);
      assert.deepEqual(r.openTunes, []);
    }
  });
});

test('каталог фурнитуры: корневые наборы не пересекаются с вложенными', () => {
  withDb((db) => {
    const roots = listFurnRoots(db);
    // Было 22. После того как ручки убрали из комплектов, набор «Ручки
    // оконные» перестал быть вложенным и стал 23-м корневым — это следствие
    // правки, а не новый комплект: он не привязан ни к одному пресету.
    // 22 было в эталоне; после удаления ручек из комплектов стало 23.
    // Свои наборы добавляются через интерфейс, поэтому проверяем минимум.
    assert.ok(roots.length >= 23, 'эталонные корневые наборы на месте');
    for (const r of roots) {
      // Локальный набор может быть создан пустым — это нормально, пока в
      // него не добавили состав. Эталонные наборы всегда с составом.
      if (String(r.code ?? '').startsWith('VAR')) {
        assert.ok(r.rows_count > 0, `у корневого набора ${r.code} есть состав`);
      }
      assert.ok(r.system_name, `у ${r.code} есть система`);
    }
    // Ни один корневой не должен встречаться в составе другого набора
    const nested = new Set(
      db.prepare('SELECT DISTINCT nom_ref FROM furn_spec WHERE nom_ref IS NOT NULL')
        .all().map((r) => r.nom_ref),
    );
    for (const r of roots) {
      assert.ok(!nested.has(r.ref), `${r.code} не должен быть вложенным`);
    }
  });
});

test('каталог фурнитуры: состав ссылается на реальные детали или наборы', () => {
  withDb((db) => {
    const setRefs = new Set(db.prepare('SELECT ref FROM furn_sets WHERE is_set = 1').all().map((r) => r.ref));
    const itemRefs = new Set(
      db.prepare('SELECT legacy_ref FROM mat_items WHERE legacy_ref IS NOT NULL').all().map((r) => r.legacy_ref),
    );

    const rows = db.prepare('SELECT nom_ref FROM furn_spec WHERE nom_ref IS NOT NULL').all();
    let unknown = 0;
    const unknownRefs = new Set();
    for (const r of rows) {
      if (setRefs.has(r.nom_ref) || itemRefs.has(r.nom_ref)) continue;
      unknown++;
      unknownRefs.add(r.nom_ref);
    }
    // В эталоне ровно одна «висячая» ссылка, встречающаяся дважды
    assert.equal(unknown, 2, `неопознанных ссылок: ${unknown}`);
    assert.equal(unknownRefs.size, 1, `уникальных: ${unknownRefs.size}`);
  });
});

test('каталог фурнитуры: lookup отдаёт деталь с ценой и артикулом', () => {
  withDb((db) => {
    const lookup = makeItemLookup(db);
    // Шуруп из состава — самая частая деталь
    const screw = db.prepare(
      "SELECT legacy_ref FROM mat_items WHERE name LIKE 'Шуруп 4,0x40 мм MAXBAR%' LIMIT 1",
    ).get();
    assert.ok(screw, 'шуруп есть в номенклатуре');
    const info = lookup(screw.legacy_ref);
    assert.ok(info, 'деталь находится по legacy_ref');
    assert.ok(info.name.length > 0);
    assert.ok(info.article.length > 0, 'артикул заполнен');
    assert.ok(Number.isFinite(info.priceCents));

    // Повторный запрос идёт из кэша и даёт то же значение
    assert.deepEqual(lookup(screw.legacy_ref), info);
    // Неизвестная ссылка — null, а не падение
    assert.equal(lookup('нет-такой-ссылки'), null);
    assert.equal(lookup(null), null);
  });
});

test('каталог фурнитуры: расчёт по базе воспроизводит состав эталона', () => {
  withDb((db) => {
    const PRESET = '44624c42-0c4d-11ed-9611-84f1e8809c54';
    const r = resolveFurnPreset(db, PRESET);

    // Створка 882×1133 из изделия «Ш1/05», направление петель правое
    const res = expandFurnSpec({
      set: r.set,
      spec: r.set.specification,
      restrictions: r.set.specificationRestrictions,
      nested: r.nested,
      lookup: r.lookup,
      dims: { width: 882, height: 1133 },
      weight: 65.858,
      opts: { multiSide: 'once', hingeSide: 'right' },
    });

    assert.ok(res.lines.length > 0, 'состав развернулся');
    assert.equal(res.problems.length, 0, 'проблем нет');

    const byName = (re) => res.lines.filter((l) => re.test(l.name));
    // Планка ножниц выбрана по ширине 882 → диапазон 751…1000
    const planks = byName(/Планка ножниц/);
    assert.equal(planks.length, 1, 'одна планка ножниц');
    assert.match(planks[0].name, /751-1000/, 'именно вариант 751-1000, как в эталоне');

    // Запор по ширине 882 → 530/2 (651…1060), а не 215/1 (420…650)
    const zapor = byName(/Запор средний DK/);
    assert.equal(zapor.length, 1);
    assert.match(zapor[0].name, /530\/2/, 'вариант 530/2, как в эталоне');

    // Запор по высоте 1133 → 740/2 (1101…1350)
    const zaporV = byName(/Запор средний\s+740/);
    assert.equal(zaporV.length, 1, 'вертикальный запор 740/2');

    // Сторона петель: правая деталь есть, левой нет
    assert.equal(byName(/опора нижняя.*правая/i).length, 1, 'правая опора');
    assert.equal(byName(/опора нижняя.*левая/i).length, 0, 'левой опоры нет');
    assert.equal(byName(/правые/i).length, 1, 'правая створная часть');
    assert.equal(byName(/левые/i).length, 0, 'левой створной части нет');

    // Шурупы свёрнуты в одну строку
    const screws = byName(/Шуруп/);
    assert.equal(screws.length, 1, 'шурупы одной строкой');
    assert.ok(screws[0].qty > 0);
  });
});

test('каталог фурнитуры: левое открывание даёт левые детали', () => {
  withDb((db) => {
    const PRESET = '44624c42-0c4d-11ed-9611-84f1e8809c54';
    const r = resolveFurnPreset(db, PRESET);

    const res = expandFurnSpec({
      set: r.set, spec: r.set.specification, restrictions: r.set.specificationRestrictions,
      nested: r.nested, lookup: r.lookup,
      dims: { width: 508, height: 1248 }, weight: 40,
      opts: { multiSide: 'once', hingeSide: 'left' },
    });

    const left = res.lines.filter((l) => /опора нижняя.*левая/i.test(l.name));
    const right = res.lines.filter((l) => /опора нижняя.*правая/i.test(l.name));
    assert.equal(left.length, 1, 'левая опора выбрана');
    assert.equal(right.length, 0, 'правая отброшена');
  });
});

// ─── Разворот фурнитуры в спецификации ───────────────────────────────

test('фурнитура: контур с фурнитурой разворачивается в состав деталей', () => {
  withDb((db) => {
    // Реальный случай эталона: контур 882×1133, набор FN_GU DK
    const schema = {
      constructions: [
        { cnstr: 1, parent: 0, kind: 0, w: 0, h: 0 },
        {
          cnstr: 2, parent: 1, kind: 5, w: 882, h: 1133,
          furn: '44624c42-0c4d-11ed-9611-84f1e8809c54',
          direction: '',
        },
      ],
    };
    const res = expandFurnitureLines(schema, db);
    assert.ok(res.lines.length > 10, `состав развёрнут: ${res.lines.length} строк`);

    const byName = (re) => res.lines.filter((l) => re.test(l.name));
    // Варианты выбраны по ширине 882 и высоте 1133
    assert.equal(byName(/Планка ножниц/).length, 1);
    assert.match(byName(/Планка ножниц/)[0].name, /751-1000/);
    assert.match(byName(/Запор средний DK/)[0].name, /530\/2/);
    assert.equal(byName(/Запор средний\s+740/).length, 1);
    // Сторона петель по умолчанию правая
    assert.equal(byName(/опора нижняя.*правая/i).length, 1);
    assert.equal(byName(/опора нижняя.*левая/i).length, 0);
    // У каждой строки есть цена и количество
    for (const l of res.lines) {
      assert.equal(l.kind, 'furniture');
      assert.ok(Number(l.qty) > 0, `количество > 0 у «${l.name}»`);
      assert.ok(Number.isFinite(Number(l.unitPrice)));
      assert.match(String(l.note), /контур 2/, 'видно, с какого контура');
    }
  });
});

test('фурнитура: направление «Левое» даёт левые детали', () => {
  withDb((db) => {
    const schema = {
      constructions: [{
        cnstr: 3, parent: 1, kind: 5, w: 508, h: 1248,
        furn: '44624c42-0c4d-11ed-9611-84f1e8809c54',
        direction: 'Левое',
      }],
    };
    const res = expandFurnitureLines(schema, db);
    const left = res.lines.filter((l) => /опора нижняя.*левая/i.test(l.name));
    const right = res.lines.filter((l) => /опора нижняя.*правая/i.test(l.name));
    assert.equal(left.length, 1, 'левая опора выбрана');
    assert.equal(right.length, 0, 'правая отброшена');
  });
});

test('фурнитура: контур без фурнитуры ничего не добавляет', () => {
  withDb((db) => {
    const schema = {
      constructions: [
        { cnstr: 1, parent: 0, kind: 0, w: 1000, h: 2000 },
        { cnstr: 2, parent: 1, kind: 5, w: 900, h: 1900, furn: null },
      ],
    };
    const res = expandFurnitureLines(schema, db);
    assert.equal(res.lines.length, 0);
    assert.equal(res.problems.length, 0, 'и не жалуется');
  });
});

test('фурнитура: неизвестный пресет даёт понятное предупреждение', () => {
  withDb((db) => {
    const schema = {
      constructions: [{
        cnstr: 2, parent: 1, kind: 5, w: 900, h: 1900,
        furn: 'нет-такого-пресета',
      }],
    };
    const res = expandFurnitureLines(schema, db);
    assert.equal(res.lines.length, 0);
    assert.equal(res.problems.length, 1);
    assert.equal(res.problems[0].code, 'furn_preset_missing');
    assert.match(res.problems[0].message, /контура 2/);
  });
});

test('фурнитура: вес створки неизвестен — предупреждаем, а не выдумываем', () => {
  withDb((db) => {
    // В FN_GU DK есть строка с порогом flap_weight_min = 131 («Комплект для
    // снижения нагрузки»). Вес створки в нашей базе неизвестен, поэтому
    // отсечь её нечем — движок включает деталь и честно предупреждает.
    const dk = expandFurnitureLines({
      constructions: [{
        cnstr: 2, parent: 1, kind: 5, w: 882, h: 1133,
        furn: '44624c42-0c4d-11ed-9611-84f1e8809c54',
      }],
    }, db);
    const warn = dk.problems.filter((p) => p.code === 'furn_weight_unknown');
    assert.equal(warn.length, 1, 'предупреждение о неизвестном весе');
    assert.match(warn[0].message, /вес/i);
    // Деталь с порогом при этом попала в состав — это и есть следствие
    assert.ok(dk.lines.some((l) => /Комплект для снижения нагрузки/i.test(l.name)),
      'деталь с порогом включена, потому что вес неизвестен');
  });
});

test('фурнитура: предупреждения о весе нет, если в составе нет порогов', () => {
  withDb((db) => {
    // Берём набор без строк с порогом по весу и убеждаемся, что лишнего
    // предупреждения не появляется: иначе оно станет шумом на каждом расчёте.
    // Набор должен быть доступен через пресет — иначе расчёт до него не дойдёт.
    const pair = db.prepare(`
      SELECT p.ref AS preset_ref, s.ref AS set_ref, s.code, s.name
        FROM furn_sets p
        JOIN furn_sets s ON s.ref = p.furn_set_ref
       WHERE p.is_set = 0 AND p.is_folder = 0
         AND EXISTS (SELECT 1 FROM furn_spec f WHERE f.set_ref = s.ref)
         AND NOT EXISTS (SELECT 1 FROM furn_spec f WHERE f.set_ref = s.ref
                          AND (f.flap_weight_min > 0 OR f.flap_weight_max > 0))
       LIMIT 1
    `).get();
    assert.ok(pair, 'нашёлся пресет на набор без порогов по весу');

    const res = expandFurnitureLines({
      constructions: [{ cnstr: 2, parent: 1, kind: 5, w: 900, h: 1200, furn: pair.preset_ref }],
    }, db);
    assert.ok(res.lines.length > 0, `состав развернулся у ${pair.code} ${pair.name}`);
    assert.equal(res.problems.filter((p) => p.code === 'furn_weight_unknown').length, 0,
      'предупреждения о весе быть не должно');
  });
});

test('фурнитура: единицы измерения подписаны по-русски, а не кодами', () => {
  withDb((db) => {
    const res = expandFurnitureLines({
      constructions: [{
        cnstr: 2, parent: 1, kind: 5, w: 882, h: 1133,
        furn: '44624c42-0c4d-11ed-9611-84f1e8809c54',
      }],
    }, db);
    assert.ok(res.lines.length > 0);
    // В номенклатуре хранится код единицы (`pcs`), а в спецификации должна
    // быть подпись — иначе строка выбивается из остальных («шт», «м.п.»).
    for (const l of res.lines) {
      assert.notEqual(l.unit, 'pcs', `у «${l.name}» остался код единицы`);
      assert.ok(l.unit.length > 0, 'единица заполнена');
    }
    assert.ok(res.lines.every((l) => l.unit === 'шт'), 'фурнитура считается штуками');
  });
});

// ─── Ошибки подбора: размер и вес створки ─────────────────────────────
//
// Фурнитура нормирует и длину сторон створки (open_tunes у пресета), и её
// вес (flap_weight_max). Если створка выходит за предел, это ошибка, а не
// предупреждение: окно так не откроется, и детали подобраны неверно.

/** Пресет с известными пределами и его допуски. */
function presetWithLimits(db) {
  const p = db.prepare(`
    SELECT p.ref, p.name, p.flap_weight_max
      FROM furn_sets p
     WHERE p.is_set = 0 AND p.is_folder = 0 AND p.furn_set_ref IS NOT NULL
       AND p.flap_weight_max > 0
       AND EXISTS (SELECT 1 FROM furn_open_tunes t WHERE t.set_ref = p.ref AND t.lmax > 0)
     ORDER BY p.name LIMIT 1
  `).get();
  assert.ok(p, 'нашёлся пресет с пределами');
  const tunes = db.prepare(
    'SELECT side, lmin, lmax FROM furn_open_tunes WHERE set_ref = ? AND lmax > 0',
  ).all(p.ref);
  return { ...p, tunes };
}

/** Схема со створкой заданного проёма. */
function sashSchema(presetRef, width, height) {
  return {
    constructions: [
      { cnstr: 1, parent: 0, kind: 0, w: width + 200, h: height + 200 },
      {
        cnstr: 2, parent: 1, kind: 5, w: width, h: height,
        furn: presetRef, direction: '',
      },
    ],
  };
}

test('пределы: створка в допуске — ошибок размера нет', () => {
  withDb((db) => {
    const p = presetWithLimits(db);
    const wTune = p.tunes.find((t) => t.side === 1) ?? p.tunes[0];
    const hTune = p.tunes.find((t) => t.side === 2) ?? p.tunes[0];
    const width = Math.round((wTune.lmin + wTune.lmax) / 2);
    const height = Math.round((hTune.lmin + hTune.lmax) / 2);

    const res = expandFurnitureLines(sashSchema(p.ref, width, height), db);
    const errs = res.problems.filter((x) => x.code === 'furn_width_exceeded');
    assert.equal(errs.length, 0, `створка ${width}×${height} в допуске`);
  });
});

test('пределы: ширина больше предела — ошибка размера', () => {
  withDb((db) => {
    const p = presetWithLimits(db);
    const wTune = p.tunes.find((t) => t.side === 1) ?? p.tunes[0];
    const hTune = p.tunes.find((t) => t.side === 2) ?? p.tunes[0];
    const width = wTune.lmax + 200;
    const height = Math.round((hTune.lmin + hTune.lmax) / 2);

    const res = expandFurnitureLines(sashSchema(p.ref, width, height), db);
    const errs = res.problems.filter((x) => x.code === 'furn_width_exceeded');
    assert.ok(errs.length > 0, 'ошибка есть');
    assert.ok(errs.some((e) => e.message.includes(String(width))), 'видно фактическую длину');
    assert.ok(errs.some((e) => e.message.includes(String(wTune.lmax))), 'видно предел');
    assert.ok(errs.every((e) => e.cnstr === 2), 'указан контур');
  });
});

test('пределы: высота больше предела — ошибка размера', () => {
  withDb((db) => {
    const p = presetWithLimits(db);
    const wTune = p.tunes.find((t) => t.side === 1) ?? p.tunes[0];
    const hTune = p.tunes.find((t) => t.side === 2) ?? p.tunes[0];
    const width = Math.round((wTune.lmin + wTune.lmax) / 2);
    const height = hTune.lmax + 200;

    const res = expandFurnitureLines(sashSchema(p.ref, width, height), db);
    const errs = res.problems.filter((x) => x.code === 'furn_height_exceeded');
    assert.ok(errs.length > 0, 'ошибка есть');
    assert.ok(errs.some((e) => e.message.includes(String(height))), 'видно фактическую высоту');
  });
});

test('пределы: вес больше предела — ошибка веса', () => {
  withDb((db) => {
    const p = presetWithLimits(db);
    const wTune = p.tunes.find((t) => t.side === 1) ?? p.tunes[0];
    const hTune = p.tunes.find((t) => t.side === 2) ?? p.tunes[0];
    const width = Math.round((wTune.lmin + wTune.lmax) / 2);
    const height = Math.round((hTune.lmin + hTune.lmax) / 2);
    const heavy = p.flap_weight_max + 20;

    const res = expandFurnitureLines(sashSchema(p.ref, width, height), db, {
      weightByCnstr: new Map([[2, heavy]]),
    });
    const errs = res.problems.filter((x) => x.code === 'furn_weight_exceeded');
    assert.equal(errs.length, 1, 'одна ошибка веса');
    assert.match(errs[0].message, new RegExp(String(heavy)), 'видно фактический вес');
    assert.match(errs[0].message, new RegExp(String(p.flap_weight_max)), 'видно предел');
    assert.equal(errs[0].cnstr, 2, 'указан контур');
  });
});

test('пределы: вес равен пределу — ошибки нет', () => {
  withDb((db) => {
    const p = presetWithLimits(db);
    const wTune = p.tunes.find((t) => t.side === 1) ?? p.tunes[0];
    const hTune = p.tunes.find((t) => t.side === 2) ?? p.tunes[0];

    const res = expandFurnitureLines(
      sashSchema(p.ref, Math.round((wTune.lmin + wTune.lmax) / 2),
        Math.round((hTune.lmin + hTune.lmax) / 2)),
      db,
      { weightByCnstr: new Map([[2, p.flap_weight_max]]) },
    );
    assert.equal(res.problems.filter((x) => x.code === 'furn_weight_exceeded').length, 0,
      'ровно на пределе — ещё допустимо');
  });
});

test('пределы: вес неизвестен — ошибки веса нет', () => {
  withDb((db) => {
    const p = presetWithLimits(db);
    const wTune = p.tunes.find((t) => t.side === 1) ?? p.tunes[0];
    const hTune = p.tunes.find((t) => t.side === 2) ?? p.tunes[0];

    const res = expandFurnitureLines(
      sashSchema(p.ref, Math.round((wTune.lmin + wTune.lmax) / 2),
        Math.round((hTune.lmin + hTune.lmax) / 2)),
      db,
    );
    assert.equal(res.problems.filter((x) => x.code === 'furn_weight_exceeded').length, 0,
      'неизвестный вес не считается превышением');
  });
});

test('пределы: ошибка размера отличается от «открывание не предусмотрено»', () => {
  withDb((db) => {
    const p = presetWithLimits(db);
    const wTune = p.tunes.find((t) => t.side === 1) ?? p.tunes[0];
    const hTune = p.tunes.find((t) => t.side === 2) ?? p.tunes[0];

    // Слишком широко — это именно превышение, а не «такое открывание нельзя»
    const res = expandFurnitureLines(
      sashSchema(p.ref, wTune.lmax + 300, Math.round((hTune.lmin + hTune.lmax) / 2)), db,
    );
    const codes = res.problems.map((x) => x.code);
    assert.ok(codes.includes('furn_width_exceeded'), 'превышение размера');
    assert.ok(!codes.includes('furn_open_tune'), 'не подменяется общим кодом');
  });
});

test('пределы: створка меньше минимума — отдельный код', () => {
  withDb((db) => {
    const p = presetWithLimits(db);
    const wTune = p.tunes.find((t) => t.side === 1) ?? p.tunes[0];
    const hTune = p.tunes.find((t) => t.side === 2) ?? p.tunes[0];
    if (!(wTune.lmin > 100)) return; // в этом пресете минимум не задан

    const res = expandFurnitureLines(
      sashSchema(p.ref, Math.max(50, wTune.lmin - 100),
        Math.round((hTune.lmin + hTune.lmax) / 2)), db,
    );
    const codes = res.problems.map((x) => x.code);
    assert.ok(codes.includes('furn_width_too_small'), 'слишком узкая — свой код');
    assert.ok(!codes.includes('furn_width_exceeded'), 'не путается с превышением');
  });
});

// ─── Сводка ошибок изделия для плашки в заказе ────────────────────────
//
// Заказ должен помнить, что окно сохранено с ошибкой: плашка «Есть ошибки»
// читается из payload позиции, а не пересчитывается при каждом открытии.

test('ошибки изделия: фурнитура вне допуска попадает в сводку', () => {
  withDb((db) => {
    const p = db.prepare(`
      SELECT p.ref, p.name FROM furn_sets p
       WHERE p.is_set = 0 AND p.is_folder = 0 AND p.furn_set_ref IS NOT NULL
       LIMIT 1
    `).get();
    assert.ok(p, 'пресет с набором');

    setPresetLimits(db, p.ref, {
      flap_weight_max: 100, width: { min: 420, max: 1400 }, height: { min: 480, max: 2800 },
    });

    const schema = {
      width: 2000, height: 2000,
      constructions: [
        { cnstr: 1, parent: 0, kind: 0, x: 2000, y: 2000 },
        { cnstr: 2, parent: 1, kind: 5, x: 1600, y: 1400, furn: p.ref },
      ],
    };
    const res = expandFurnitureLines(schema, db);
    const errors = collectItemErrors(schema, res.problems);

    assert.ok(errors.count > 0, `ошибки есть: ${errors.count}`);
    const codes = errors.items.map((e) => e.code);
    assert.ok(codes.includes('furn_width_exceeded'), `превышение ширины: ${codes.join(',')}`);
    assert.ok(errors.items.every((e) => e.message), 'у каждой причины есть текст');
  });
});

test('ошибки изделия: в норме сводка пуста', () => {
  withDb((db) => {
    const p = db.prepare(`
      SELECT p.ref FROM furn_sets p
       WHERE p.is_set = 0 AND p.is_folder = 0 AND p.furn_set_ref IS NOT NULL
       LIMIT 1
    `).get();
    setPresetLimits(db, p.ref, {
      flap_weight_max: 100, width: { min: 420, max: 1400 }, height: { min: 480, max: 2800 },
    });
    const schema = {
      width: 1400, height: 1400,
      constructions: [
        { cnstr: 1, parent: 0, kind: 0, x: 1400, y: 1400 },
        { cnstr: 2, parent: 1, kind: 5, x: 900, y: 1000, furn: p.ref },
      ],
    };
    const res = expandFurnitureLines(schema, db, { weightByCnstr: new Map([[2, 40]]) });
    const errors = collectItemErrors(schema, res.problems);
    assert.equal(errors.count, 0, `ошибок нет: ${errors.items.map((e) => e.code).join(',')}`);
  });
});

test('ошибки изделия: замечание о цене ошибкой не считается', () => {
  // «Цена не задана» — это не ошибка конструктива: окно собирается и
  // продаётся, просто сумма может быть неполной. Плашку она не включает.
  const errors = collectItemErrors(null, [
    { code: 'price_missing', message: 'Цена фурнитуры не задана' },
    { code: 'catalog_missing', message: 'Профиль не найден' },
  ]);
  assert.equal(errors.count, 0, 'замечания не ошибки');
});

test('ошибки изделия: без схемы сводка строится по предупреждениям', () => {
  const errors = collectItemErrors(null, [
    { code: 'furn_weight_exceeded', cnstr: 2, message: 'Превышен допустимый вес створки' },
  ]);
  assert.equal(errors.count, 1);
  assert.equal(errors.items[0].code, 'furn_weight_exceeded');
  assert.equal(errors.items[0].cnstr, 2);
});

test('ошибки изделия: полость без заполнения попадает в сводку', () => {
  // Окно с импостом: две полости, заполнение не выбрано ни в одной.
  const schema = createSchema(2000, 1400);
  splitContour(schema, 1, 'v', 1000);

  const errors = collectItemErrors(schema, []);
  const codes = errors.items.map((e) => e.code);
  assert.ok(codes.includes('glass_missing'), `нет заполнения: ${codes.join(',')}`);
  assert.ok(errors.count >= 2, 'по ошибке на каждую полость');
});

test('ошибки изделия: сводка не падает на битой схеме', () => {
  const errors = collectItemErrors({ width: 100, constructions: [] }, []);
  assert.equal(errors.count, 0);
});

// ─── Фурнитура проверяется на створке, а не на любом контуре ──────────
//
// Раньше в проверку попадал ЛЮБОЙ контур с непустым `furn`. Если ссылка на
// пресет оказывалась на корневом контуре (рама), ошибка считалась по габариту
// всего изделия: «превышена ширина створки: 1964 мм» на окне 2000 мм. И она
// не исчезала, когда правили размер створки, — правили не тот контур.
//
// Фурнитура принадлежит створке (kind 5), а ссылку на пресет она может
// наследовать от родителя — в эталонных схемах пресет стоит на контуре-
// контейнере, створка же его потомок.

test('фурнитура: рама с пресетом не проверяется как створка', () => {
  withDb((db) => {
    const p = presetWithLimits(db);
    const wTune = p.tunes.find((t) => t.side === 1) ?? p.tunes[0];
    const width = wTune.lmax + 500;

    // Корневой контур — рама во всё изделие, пресет ошибочно стоит на ней
    const schema = {
      constructions: [
        { cnstr: 1, parent: 0, kind: 0, w: width, h: 2000, furn: p.ref },
      ],
    };
    const res = expandFurnitureLines(schema, db);
    assert.equal(res.lines.length, 0, 'состав не разворачивается: створки нет');
    assert.equal(res.problems.length, 0, 'ошибки размера нет: проверять нечего');
  });
});

test('фурнитура: створка наследует пресет от контура-контейнера', () => {
  withDb((db) => {
    const p = presetWithLimits(db);
    const wTune = p.tunes.find((t) => t.side === 1) ?? p.tunes[0];
    const hTune = p.tunes.find((t) => t.side === 2) ?? p.tunes[0];
    const width = Math.round((wTune.lmin + wTune.lmax) / 2);
    const height = Math.round((hTune.lmin + hTune.lmax) / 2);

    // Пресет на контейнере (kind 0), створка — его потомок без своего furn
    const schema = {
      constructions: [
        { cnstr: 1, parent: 0, kind: 0, w: width + 200, h: height + 200 },
        { cnstr: 2, parent: 1, kind: 0, w: width, h: height, furn: p.ref },
        { cnstr: 3, parent: 2, kind: 5, w: width, h: height },
      ],
    };
    const res = expandFurnitureLines(schema, db);
    assert.ok(res.lines.length > 0, 'состав развёрнут по наследству');
    const errs = res.problems.filter((x) => /^furn_(width|height)_/.test(x.code));
    assert.equal(errs.length, 0, 'размер в допуске: ' + JSON.stringify(errs.map((e) => e.message)));
  });
});

test('фурнитура: размер берётся у створки, а не у рамы', () => {
  withDb((db) => {
    const p = presetWithLimits(db);
    const wTune = p.tunes.find((t) => t.side === 1) ?? p.tunes[0];
    const hTune = p.tunes.find((t) => t.side === 2) ?? p.tunes[0];
    const okWidth = Math.round((wTune.lmin + wTune.lmax) / 2);
    const okHeight = Math.round((hTune.lmin + hTune.lmax) / 2);

    // Створка в допуске, но рама во всё изделие — намного больше предела.
    // Проверяться должна створка, поэтому ошибки быть не должно.
    const schema = {
      constructions: [
        { cnstr: 1, parent: 0, kind: 0, w: wTune.lmax + 3000, h: 3000 },
        { cnstr: 2, parent: 1, kind: 5, w: okWidth, h: okHeight, furn: p.ref },
      ],
    };
    const res = expandFurnitureLines(schema, db);
    const errs = res.problems.filter((x) => /^furn_(width|height)_/.test(x.code));
    assert.equal(errs.length, 0, 'рама не влияет: ' + JSON.stringify(errs.map((e) => e.message)));
  });
});

