import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  evalFormula, specQty, SPEC_RULES, SPEC_RULE_CODES, rulesForMeasure, specRuleOptions,
  SPEC_TARGETS, SPEC_TARGET_TYPES, measureOf, unitLabel, unitMap, UNIT_LABELS, specGroupOf, ruleForUnit,
  elementSpecRows, setElementSpecRows, addElementSpecRow, updateElementSpecRow,
  removeElementSpecRow, hasElementSpec, normalizeSpecRow,
  rulesForElement, buildElementSpecLines, specKeyOf, migrateElementSpecs,
  SPEC_SCOPES, specScopeInfo, specScopeLabel, productSpecRows, setProductSpecRows,
  addProductSpecRow, updateProductSpecRow, removeProductSpecRow,
  SPEC_SIDES, specSideOf, ruleAppliesToSide, productSpecKey,
} from '../src/core/elementSpec.js';

import {
  openDatabase, createSpecRule, listSpecRules, getSpecRule, updateSpecRule, deleteSpecRule,
  listSpecRulesForOrder, specRuleAppliesToSystem,
} from '../src/store/db.js';

/**
 * Спецификация элемента: материалы к детали чертежа, действующие либо только
 * на это окно, либо на все элементы того же типа и наименования.
 */

const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

function withDb(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'okna-spec-'));
  const db = openDatabase(join(dir, 'test.db'));
  try {
    return fn(db);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const schema = () => ({ constructions: [], coordinates: [] });

// ─── Типы элементов и меры ───

test('типы: покрыты профили, штапик, накладки, заполнения, фурнитура', () => {
  assert.deepEqual(SPEC_TARGET_TYPES.sort(),
    ['Заполнение', 'Импост', 'Накладка', 'Рама', 'Створка', 'Фурнитура', 'Штапик',
      'Добор', 'Эркер', 'Соединитель'].sort());
});

test('типы: мера зависит от типа элемента', () => {
  assert.equal(measureOf('Рама'), 'length');
  assert.equal(measureOf('Штапик'), 'length');
  assert.equal(measureOf('Накладка'), 'length');
  assert.equal(measureOf('Заполнение'), 'area');
  assert.equal(measureOf('Фурнитура'), 'count');
  assert.equal(measureOf('Неизвестный'), 'length', 'по умолчанию длина');
});

test('типы: у каждого есть подпись', () => {
  for (const [type, info] of Object.entries(SPEC_TARGETS)) {
    assert.ok(info.label, `${type}: label`);
    assert.ok(info.short, `${type}: short`);
    assert.ok(info.measure, `${type}: measure`);
  }
});

// ─── Правила под меру ───

test('правила: пять способов расчёта', () => {
  assert.deepEqual(SPEC_RULE_CODES, ['length', 'area', 'step', 'count', 'formula']);
});

test('правила: для длины нет правила «по площади»', () => {
  const codes = rulesForMeasure('length');
  assert.ok(codes.includes('length'));
  assert.ok(codes.includes('step'));
  assert.ok(!codes.includes('area'), 'площадь бессмысленна для профиля');
});

test('правила: для площади доступны и площадь, и периметр', () => {
  const codes = rulesForMeasure('area');
  assert.ok(codes.includes('area'), 'своя мера');
  // У полости есть периметр: к стеклопакету добавляют профиль, штапик или
  // уплотнитель, и их количество считается погонными метрами
  assert.ok(codes.includes('length'), 'длина по периметру');
  assert.ok(codes.includes('step'), 'шаг по периметру');
});

test('правила: у длины нет правила «по площади»', () => {
  const codes = rulesForMeasure('length');
  assert.ok(codes.includes('length'));
  assert.ok(!codes.includes('area'), 'площади у профиля нет');
});

test('правила: фиксированное и формула доступны всегда', () => {
  for (const m of ['length', 'area', 'count']) {
    const codes = rulesForMeasure(m);
    assert.ok(codes.includes('count'), `${m}: count`);
    assert.ok(codes.includes('formula'), `${m}: formula`);
  }
});

test('правила: список для интерфейса фильтруется мерой', () => {
  const opts = specRuleOptions('area');
  assert.ok(opts.some((o) => o.code === 'area'));
  assert.ok(opts.some((o) => o.code === 'length'), 'периметр полости');
  // У профиля площади нет
  assert.ok(!specRuleOptions('length').some((o) => o.code === 'area'));
});

test('правила: сохранённый способ не теряется в списке', () => {
  // Правило завели у профиля, а открыли у заполнения: код обязан остаться
  // в списке, иначе выпадающий список покажет чужой способ как выбранный
  const opts = specRuleOptions('length', 'area');
  assert.ok(opts.some((o) => o.code === 'area'), 'текущий код добавлен');
  assert.equal(opts[0].code, 'area', 'и стоит первым');
  // Дубля не появляется
  const twice = specRuleOptions('length', 'length');
  assert.equal(twice.filter((o) => o.code === 'length').length, 1);
});

// ─── Количество ───

test('количество: по длине — метры × коэффициент', () => {
  assert.ok(near(specQty({ rule: 'length', factor: 1.05 }, { lenMm: 2500 }), 2.625));
  assert.ok(near(specQty({ rule: 'length', factor: 1 }, { lenMm: 1640 }), 1.64));
});

test('количество: по площади — м² × коэффициент', () => {
  assert.ok(near(specQty({ rule: 'area', factor: 1 }, { areaM2: 2.5 }), 2.5));
  assert.ok(near(specQty({ rule: 'area', factor: 0.5 }, { areaM2: 4 }), 2));
});

test('количество: по шагу округляет вверх', () => {
  assert.equal(specQty({ rule: 'step', stepMm: 300 }, { lenMm: 2500 }), 9);
  assert.equal(specQty({ rule: 'step', stepMm: 500 }, { lenMm: 2500 }), 5);
  assert.equal(specQty({ rule: 'step', stepMm: 1000 }, { lenMm: 400 }), 1);
  assert.equal(specQty({ rule: 'step', stepMm: 0 }, { lenMm: 2000 }), 0);
});

test('количество: фиксированное не зависит от меры', () => {
  assert.equal(specQty({ rule: 'count', factor: 2 }, { lenMm: 500 }), 2);
  assert.equal(specQty({ rule: 'count', factor: 2 }, { areaM2: 10 }), 2);
});

test('количество: формула видит L, Lmm, A, N', () => {
  assert.equal(specQty({ rule: 'formula', formula: 'ceil(Lmm / 300)' }, { lenMm: 2500 }), 9);
  assert.equal(specQty({ rule: 'formula', formula: 'A * 2' }, { areaM2: 1.5 }), 3);
  assert.equal(specQty({ rule: 'formula', formula: 'N * 3' }, { count: 2 }), 6);
  assert.equal(specQty({ rule: 'formula', formula: 'L * 10' }, { lenMm: 2000 }), 20);
});

test('количество: битая формула даёт ноль, а не падает', () => {
  assert.equal(specQty({ rule: 'formula', formula: 'L *' }, { lenMm: 2000 }), 0);
  assert.equal(specQty({ rule: 'formula', formula: '0 - 5' }, { lenMm: 2000 }), 0);
});

test('количество: неизвестное правило считается как «по длине»', () => {
  assert.ok(near(specQty({ rule: 'nonsense', factor: 1 }, { lenMm: 2000 }), 2));
});

test('формула: посторонний код не исполняется', () => {
  assert.throws(() => evalFormula('process.exit(1)', {}), (e) => e.code === 'bad_formula');
  assert.throws(() => evalFormula('require("fs")', {}), (e) => e.code === 'bad_formula');
  assert.throws(() => evalFormula('alert(1)', {}), /неизвестная функция/);
});

// ─── Хранение в схеме (только это окно) ───

test('схема: добавление строки уровня элемента', () => {
  const s = schema();
  const row = addElementSpecRow(s, 6, { materialId: 'm1', name: 'Уплотнитель', rule: 'length', factor: 1.05 });
  assert.equal(row.id, 'es1');
  assert.equal(elementSpecRows(s, 6).length, 1);
  assert.equal(hasElementSpec(s, 6), true);
});

test('схема: id строк не повторяются', () => {
  const s = schema();
  addElementSpecRow(s, 6, { name: 'A' });
  addElementSpecRow(s, 6, { name: 'B' });
  assert.deepEqual(elementSpecRows(s, 6).map((r) => r.id), ['es1', 'es2']);
});

test('схема: разные элементы не мешают друг другу', () => {
  const s = schema();
  addElementSpecRow(s, 6, { name: 'Для рамы' });
  addElementSpecRow(s, 7, { name: 'Для верха' });
  assert.equal(elementSpecRows(s, 6)[0].name, 'Для рамы');
  assert.equal(elementSpecRows(s, 7)[0].name, 'Для верха');
});

test('схема: изменение и удаление строки', () => {
  const s = schema();
  const row = addElementSpecRow(s, 6, { name: 'Крепёж', rule: 'length' });
  updateElementSpecRow(s, 6, row.id, { rule: 'step', stepMm: 250 });
  assert.equal(elementSpecRows(s, 6)[0].rule, 'step');
  removeElementSpecRow(s, 6, row.id);
  assert.equal(elementSpecRows(s, 6).length, 0);
  assert.equal(s.elementSpecs, undefined, 'пустой объект не остаётся');
});

test('схема: неверное правило заменяется на «по длине»', () => {
  const s = schema();
  const row = addElementSpecRow(s, 6, { name: 'A', rule: 'nonsense' });
  assert.equal(row.rule, 'length');
});

// ─── Хранение в базе (все окна и заказы) ───

test('база: создание правила', () => withDb((db) => {
  const rule = createSpecRule(db, {
    elmType: 'Штапик', nom: 'nom-1', materialId: 'mat-1',
    name: 'Уплотнитель', article: 'УП-1', unit: 'mp', priceCents: 12000,
    rule: 'length', factor: 1.05,
  });
  assert.ok(rule.id);
  assert.equal(rule.elmType, 'Штапик');
  assert.equal(rule.nom, 'nom-1');
  assert.equal(rule.name, 'Уплотнитель');
  assert.equal(rule.priceCents, 12000);
}));

test('база: список правил и фильтр по типу', () => withDb((db) => {
  createSpecRule(db, { elmType: 'Штапик', nom: 'n1', materialId: 'm1', name: 'A' });
  createSpecRule(db, { elmType: 'Рама', nom: 'n2', materialId: 'm2', name: 'B' });

  assert.equal(listSpecRules(db).length, 2);
  const beads = listSpecRules(db, { elmType: 'Штапик' });
  assert.equal(beads.length, 1);
  assert.equal(beads[0].name, 'A');
}));

test('база: изменение правила', () => withDb((db) => {
  const rule = createSpecRule(db, { elmType: 'Рама', materialId: 'm1', name: 'A', rule: 'length', factor: 1 });
  const updated = updateSpecRule(db, rule.id, { rule: 'step', stepMm: 400 });
  assert.equal(updated.rule, 'step');
  assert.equal(updated.stepMm, 400);
  assert.equal(updated.name, 'A', 'остальные поля не потерялись');
}));

test('база: удаление правила', () => withDb((db) => {
  const rule = createSpecRule(db, { elmType: 'Рама', materialId: 'm1', name: 'A' });
  assert.equal(deleteSpecRule(db, rule.id), true);
  assert.equal(getSpecRule(db, rule.id), null);
  assert.equal(deleteSpecRule(db, rule.id), false, 'повторное удаление — false');
}));

test('база: правило без обязательных полей не создаётся', () => withDb((db) => {
  // materialId обязателен — SQLite отвергает NOT NULL
  assert.throws(() => createSpecRule(db, { elmType: 'Рама', name: 'X' }), /NOT NULL|constraint|cannot be bound/i);
}));

// ─── Поиск правил под элемент ───

test('поиск: правило действует на всю группу «тип + марка»', () => {
  const rules = [
    { elmType: 'Рама', nom: 'frame-1', name: 'A' },
    { elmType: 'Рама', nom: 'frame-2', name: 'B' },
    { elmType: 'Штапик', nom: 'frame-1', name: 'C' },
  ];
  const found = rulesForElement(rules, 'Рама', 'frame-1');
  assert.equal(found.length, 1, 'только своя марка');
  assert.equal(found[0].name, 'A');
});

test('поиск: стороны одной детали — одна группа', () => {
  // Накладка рамы лев, верх, прав, низ имеют одну марку, поэтому правило,
  // добавленное к одной стороне, действует на все остальные.
  const rules = [{ elmType: 'Накладка', nom: 'onlay-frame', name: 'Лак' }];
  const found = rulesForElement(rules, 'Накладка', 'onlay-frame');
  assert.equal(found.length, 1);
});

test('поиск: другая марка того же типа — правило не применяется', () => {
  // У накладок три марки: рама, створка, импост. Это разные группы.
  const rules = [{ elmType: 'Накладка', nom: 'onlay-frame', name: 'Лак' }];
  assert.deepEqual(rulesForElement(rules, 'Накладка', 'onlay-sash'), []);
  assert.deepEqual(rulesForElement(rules, 'Накладка', 'onlay-impost'), []);
});

test('поиск: другой тип — правило не применяется', () => {
  const rules = [{ elmType: 'Рама', nom: 'n1', name: 'A' }];
  assert.deepEqual(rulesForElement(rules, 'Створка', 'n1'), []);
  assert.deepEqual(rulesForElement(rules, 'Штапик', 'n1'), []);
});

test('поиск: пустой список правил безопасен', () => {
  assert.deepEqual(rulesForElement([], 'Рама', 'n1'), []);
  assert.deepEqual(rulesForElement(null, 'Рама', 'n1'), []);
});

test('группа: ключ — тип и марка, сторона не входит', () => {
  const a = specGroupOf({ elm_type: 'Накладка', nom: 'onlay-frame', groupLabel: 'Накладка рамы' });
  const b = specGroupOf({ elm_type: 'Накладка', nom: 'onlay-frame', groupLabel: 'Накладка рамы' });
  assert.equal(a.key, b.key, 'одна группа на все стороны');
  assert.equal(a.key, 'Накладка|onlay-frame');
  assert.equal(a.label, 'Накладка рамы');

  const c = specGroupOf({ elm_type: 'Накладка', nom: 'onlay-sash' });
  assert.notEqual(a.key, c.key, 'другая марка — другая группа');
});

test('сборка: марка различает группы, сторона — нет', () => {
  const rules = [{ elmType: 'Накладка', nom: 'onlay-frame', materialId: 'm1', name: 'Лак', unit: 'pcs', rule: 'count', factor: 1 }];
  const els = [
    { elm: 16, elm_type: 'Накладка', nom: 'onlay-frame', label: 'Накладка рамы лев', measure: { lenMm: 1000 } },
    { elm: 17, elm_type: 'Накладка', nom: 'onlay-frame', label: 'Накладка рамы верх', measure: { lenMm: 1000 } },
    { elm: 18, elm_type: 'Накладка', nom: 'onlay-sash', label: 'Накладка створки', measure: { lenMm: 1000 } },
  ];
  const lines = buildElementSpecLines(schema(), els, rules,
    () => ({ name: 'Лак', article: '', unit: 'pcs', price_cents: 100 }));
  assert.equal(lines.length, 1, 'одна строка');
  assert.equal(lines[0].qty, 2, 'две полосы рамы, створка не в счёт');
});

// ─── Сборка строк спецификации изделия ───

test('сборка: правило уровня типа даёт строку', () => {
  const s = schema();
  const rules = [{ elmType: 'Рама', nom: 'n1', materialId: 'm1', name: 'Уплотнитель', unit: 'mp', rule: 'length', factor: 1 }];
  const els = [{ elm: 6, elm_type: 'Рама', nom: 'n1', label: 'Рама лев', measure: { lenMm: 2655 } }];
  const lines = buildElementSpecLines(s, els, rules, () => ({ name: 'Уплотнитель', article: '', unit: 'mp', priceCents: 10000 }));
  assert.equal(lines.length, 1);
  assert.ok(near(lines[0].qty, 2.655));
  assert.equal(lines[0].kind, 'element-extra');
});

test('сборка: строки типа и элемента складываются', () => {
  const s = schema();
  addElementSpecRow(s, 6, { materialId: 'm2', name: 'Крепёж', unit: 'pcs', rule: 'step', stepMm: 300 });
  const rules = [{ elmType: 'Рама', nom: 'n1', materialId: 'm1', name: 'Уплотнитель', unit: 'mp', rule: 'length', factor: 1 }];
  const els = [{ elm: 6, elm_type: 'Рама', nom: 'n1', label: 'Рама лев', measure: { lenMm: 3000 } }];
  const lines = buildElementSpecLines(s, els, rules, (id) => ({ name: id, article: '', unit: 'pcs', price_cents: 100 }));
  assert.equal(lines.length, 2, 'и общая, и своя строка');
});

test('сборка: одинаковые материалы складываются в одну строку', () => {
  const s = schema();
  const rules = [{ elmType: 'Рама', nom: 'n1', materialId: 'm1', name: 'Уплотнитель', unit: 'mp', rule: 'length', factor: 1 }];
  const els = [
    { elm: 6, elm_type: 'Рама', nom: 'n1', label: 'Рама лев', measure: { lenMm: 2655 } },
    { elm: 8, elm_type: 'Рама', nom: 'n1', label: 'Рама прав', measure: { lenMm: 2655 } },
  ];
  const lines = buildElementSpecLines(s, els, rules, () => ({ name: 'Уплотнитель', article: '', unit: 'mp', price_cents: 100 }));
  assert.equal(lines.length, 1);
  assert.ok(near(lines[0].qty, 5.31), '2.655 + 2.655');
});

test('сборка: разные правила не смешиваются', () => {
  const s = schema();
  addElementSpecRow(s, 6, { materialId: 'm1', name: 'Крепёж', unit: 'pcs', rule: 'step', stepMm: 300 });
  addElementSpecRow(s, 6, { materialId: 'm1', name: 'Крепёж', unit: 'pcs', rule: 'count', factor: 2 });
  const lines = buildElementSpecLines(s, [{ elm: 6, elm_type: 'Рама', nom: null, measure: { lenMm: 2500 } }], [],
    () => ({ name: 'Крепёж', article: '', unit: 'pcs', priceCents: 500 }));
  assert.equal(lines.length, 2);
  assert.ok(lines.some((l) => l.qty === 9));
  assert.ok(lines.some((l) => l.qty === 2));
});

test('сборка: заполнение считает по площади', () => {
  const s = schema();
  const rules = [{ elmType: 'Заполнение', nom: 'gl-1', materialId: 'm1', name: 'Плёнка', unit: 'm2', rule: 'area', factor: 1 }];
  const els = [{ elm: 14, elm_type: 'Заполнение', nom: 'gl-1', label: 'Заполнение', measure: { areaM2: 2.5 } }];
  const lines = buildElementSpecLines(s, els, rules, () => ({ name: 'Плёнка', article: '', unit: 'm2', priceCents: 30000 }));
  assert.equal(lines.length, 1);
  assert.ok(near(lines[0].qty, 2.5));
  assert.equal(lines[0].unit, 'м²', 'код единицы переведён в подпись');
});

test('сборка: фурнитура считает по количеству', () => {
  const s = schema();
  const rules = [{ elmType: 'Фурнитура', nom: null, materialId: 'm1', name: 'Смазка', unit: 'pcs', rule: 'count', factor: 1 }];
  const els = [{ elm: null, elm_type: 'Фурнитура', nom: null, label: 'Фурнитура', measure: { count: 2 } }];
  const lines = buildElementSpecLines(s, els, rules, () => ({ name: 'Смазка', article: '', unit: 'pcs', priceCents: 5000 }));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].qty, 1, 'фиксированное количество на элемент');
});

test('сборка: удалённый материал берётся из сохранённой копии', () => {
  const s = schema();
  addElementSpecRow(s, 6, {
    materialId: 'gone', name: 'Снятый материал', article: 'СТ-1', unit: 'pcs', priceCents: 7700,
    rule: 'count', factor: 1,
  });
  const lines = buildElementSpecLines(s, [{ elm: 6, elm_type: 'Рама', nom: null, measure: { lenMm: 2000 } }], [], () => null);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].name, 'Снятый материал');
  assert.equal(lines[0].unitPrice, 7700);
});

test('сборка: нулевое количество не попадает в спецификацию', () => {
  const s = schema();
  addElementSpecRow(s, 6, { materialId: 'm1', name: 'Крепёж', rule: 'step', stepMm: 0 });
  const lines = buildElementSpecLines(s, [{ elm: 6, elm_type: 'Рама', nom: null, measure: { lenMm: 2000 } }], [],
    () => ({ name: 'Крепёж', article: '', unit: 'pcs', priceCents: 500 }));
  assert.deepEqual(lines, []);
});

test('сборка: элемент без правил ничего не даёт', () => {
  const lines = buildElementSpecLines(schema(), [{ elm: 6, elm_type: 'Рама', nom: null, measure: { lenMm: 2000 } }], [], () => null);
  assert.deepEqual(lines, []);
});

test('сборка: количество растёт вместе с длиной элемента', () => {
  const s = schema();
  const rules = [{ elmType: 'Рама', nom: 'n1', materialId: 'm1', name: 'Уплотнитель', unit: 'mp', rule: 'length', factor: 1 }];
  const mk = (lenMm) => buildElementSpecLines(s,
    [{ elm: 6, elm_type: 'Рама', nom: 'n1', measure: { lenMm } }], rules,
    () => ({ name: 'Уплотнитель', article: '', unit: 'mp', price_cents: 100 }));
  assert.ok(near(mk(1000)[0].qty, 1));
  assert.ok(near(mk(5000)[0].qty, 5));
});

// ─── Единицы ───

test('единицы: коды базы переводятся в подписи', () => {
  assert.equal(unitLabel('pcs'), 'шт');
  assert.equal(unitLabel('mp'), 'м.п.');
  assert.equal(unitLabel('m2'), 'м²');
  assert.equal(unitLabel(null), 'шт');
});

// ─── Интерфейс и сервер ───

test('интерфейс: пять режимов проброса в окне спецификации', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  // Выбор области действия вместо прежней галочки «для всех»
  assert.match(app, /spec-scope-select/, 'выпадающий список области');
  assert.match(app, /SPEC_SCOPES/, 'список режимов из движка');
  assert.match(app, /specScopeLabel\(s\.code, groupLabel\)/, 'подписи с названием группы');
  // Каждый уровень уходит в своё хранилище
  assert.match(app, /addElementSpecRow\(schema, target\.elm, rowData\)/, 'элемент — в схему');
  assert.match(app, /addProductSpecRow\(schema, target\.elm_type, target\.nom, rowData, specSide\)/,
    'изделие — в схему (со стороной детали)');
  assert.match(app, /\/api\/spec-rules',[\s\S]{0,700}scope,/, 'заказ и глобальные — в базу');
  assert.match(app, /orderNumber,/, 'номер заказа передаётся на сервер');
});

test('интерфейс: пять режимов описаны и упорядочены от узкого к широкому', () => {
  assert.deepEqual(SPEC_SCOPES.map((s) => s.code),
    ['element', 'product', 'order', 'new', 'all']);
  for (const s of SPEC_SCOPES) {
    assert.ok(s.label, `у режима ${s.code} есть подпись`);
    assert.ok(s.hint, `у режима ${s.code} есть пояснение`);
  }
  assert.equal(specScopeLabel('product', 'Профиль рамы'), 'Все «Профиль рамы» в этом изделии');
  assert.equal(specScopeLabel('order', 'Штапик'), 'Все «Штапик» в этом заказе');
  assert.equal(specScopeInfo('нет-такого').code, 'element', 'неизвестный код — самый узкий');
});

test('интерфейс: один материал не добавляется дважды на одном уровне', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  // Повторное добавление того же материала удваивало количество: строка
  // «для всех» складывалась с такой же строкой «только это окно».
  assert.match(app, /const sharedRule = \(state\.specRules \|\| \[\]\)\.find/, 'ищем правило базы');
  assert.match(app, /const ownRow = elementSpecRows\(schema, target\.elm\)\.find/, 'ищем строку элемента');
  assert.match(app, /const productRow = \[/, 'ищем строку изделия');
  assert.match(app, /productSpecRows\(schema, target\.elm_type, target\.nom, specSide\)/, 'в том числе для выбранной стороны');
  assert.match(app, /уже есть в спецификации этого элемента/, 'сообщение о дубле элемента');
  assert.match(app, /уже добавлен для «\$\{groupLabel\}» в этом изделии/, 'сообщение о дубле изделия');
  // Дубль ищется в пределах группы «тип + марка», а не по всему типу
  assert.match(app, /r\.materialId === m\.id && \(r\.nom \?\? null\) === \(target\.nom \?\? null\)/, 'дубль в пределах группы');
  // Дубль уровня базы проверяется внутри той же области
  assert.match(app, /\(r\.scope \|\| 'all'\) === scope/, 'дубль в пределах области');
});

test('интерфейс: выбранная область не сбрасывается после добавления материала', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  // Состояние живёт в state, а не в замыкании окна: окно перерисовывается
  // после каждого добавления, и сброшенный выбор путал пользователя.
  assert.match(app, /specScope/, 'состояние области в state');
  assert.match(app, /let scope = state\.builder\.specScope \|\| 'element'/, 'читается из state');
  assert.match(app, /state\.builder\.specScope = scope/, 'пишется в state');
});

test('интерфейс: подсказка объясняет охват выбранного режима', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /function updateScopeHint/, 'подсказка под списком области');
  assert.match(app, /String\(info\.hint\)\.replace\('\{group\}', groupLabel\)/, 'подсказка из движка');
  assert.match(app, /В этом окне таких элементов/, 'называет число элементов');
  assert.match(app, /Заказ \$\{orderNumber\}/, 'и говорит, в каком заказе');
});

test('интерфейс: материал без цены предупреждает, что сумма не изменится', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /цена не задана/, 'в списке материалов');
  assert.match(app, /не задана цена/, 'в сообщении после добавления');
});

test('интерфейс: в заказе видно состав спецификации', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /order-spec-fold/, 'раскрывающийся блок');
  assert.match(app, /Состав спецификации/, 'подпись блока');
  assert.match(app, /row-extra/, 'строки спецификаций элементов выделены');
});

test('стили: блок состава и подсказка галочки заданы', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  for (const cls of ['.spec-scope-hint', '.order-spec-fold', '.order-spec-item', 'tr.row-extra']) {
    assert.ok(css.includes(cls), `стиль ${cls}`);
  }
});

test('интерфейс: после сохранения в базу обновляются заказы', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /loadOrders\(\)/, 'список заказов обновляется после пересчёта');
  assert.match(app, /пересчитано заказов/, 'сообщение о пересчёте');
});

test('сервер: пересчёт зависит от охвата правила', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  assert.match(src, /function recalcDrafts/, 'пересчёт черновиков');
  assert.match(src, /function recalcOrders/, 'общий пересчёт');
  // Охват решает, кого пересчитывать: «все заказы» — все черновики,
  // «этот заказ» — только он, «новые» — никого (их правило не видит).
  const at = src.indexOf("method === 'POST' && path === '/api/spec-rules'");
  assert.ok(at > 0, 'маршрут создания правила найден');
  const block = src.slice(at, at + 4000);
  assert.match(block, /if \(scope === 'order'\)[\s\S]{0,200}recalcOrders\(db, \[order\]\)/, 'заказ — только он');
  assert.match(block, /else if \(scope === 'all'\)[\s\S]{0,160}recalcDrafts\(db, systemId\)/, 'все заказы — черновики своей системы');
  assert.match(block, /scope === 'new'[\s\S]{0,400}new-only/, 'новые заказы — без пересчёта');
});

test('сервер: позиции без схемы пропускаются, а не блокируют пересчёт', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  // Старые позиции без схемы попадают в skipped, а не в failed
  assert.match(src, /skipped\.push\(\{[^}]*нет сохранённой схемы/);
  assert.match(src, /if \(failed\.length\) return/, 'фатальны только ошибки расчёта');
});

test('интерфейс: спецификация доступна для накладок и заполнений', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /hit\.kind === 'onlay'[\s\S]{0,400}Накладка рамы/, 'накладка');
  assert.match(app, /hit\.kind === 'glass'[\s\S]{0,700}Заполнение/, 'заполнение');
});

test('сервер: маршруты правил и пересчёта заказа', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');

  assert.match(src, /path === '\/api\/spec-rules'/, 'список и создание правил');
  assert.match(src, /specRuleMatch/, 'изменение и удаление правила');
  assert.match(src, /recalcMatch/, 'пересчёт заказа');
  assert.match(src, /store\.listSpecRulesForOrder\(db, orderCtx, productSystemId\)/, 'правила применяются при расчёте изделия с учётом системы');
  // Пересчёт черновика проверяет право записи: согласованный заказ не трогаем
  const at = src.indexOf('recalcMatch');
  const body = src.slice(at, at + 1200);
  assert.match(body, /requireWritable\(order\)/, 'пересчёт только для черновика');
  assert.match(src, /collectSpecElements/, 'элементы всех типов собираются');
});

test('сервер: правила уровня типа попадают в расчёт изделия', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  assert.match(src, /buildElementSpecLines\(/, 'сборка строк');
  assert.match(src, /function collectSpecElements/, 'элементы всех типов');
  for (const t of ['Штапик', 'Накладка', 'Заполнение', 'Фурнитура']) {
    assert.ok(src.includes(`'${t}'`), `тип ${t} собирается`);
  }
});

test('сервер: копия модуля в public совпадает с src', async () => {
  const { readFileSync } = await import('node:fs');
  const a = readFileSync(new URL('../src/core/elementSpec.js', import.meta.url), 'utf8');
  const b = readFileSync(new URL('../public/elementSpec.js', import.meta.url), 'utf8');
  assert.equal(a, b, 'public/elementSpec.js должен быть точной копией');
});

test('интерфейс: накладки открываются из меню профиля', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  // На виде «изнутри» накладка лежит под профилем и не выбирается напрямую,
  // поэтому пункт добавляется к профилю.
  assert.match(app, /function onlaysOfProfile/, 'поиск накладок профиля');
  assert.match(app, /function specTargetOfOnlay/, 'приведение накладки');
  assert.match(app, /'Спецификация накладок'/, 'пункт меню');
});

test('длина: клиент и сервер берут её из одного поля len', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');

  // Раньше клиент считал длину накладки по координатам (в мм), а сервер — по
  // len (в метрах). Из-за этого количество в окне спецификации не совпадало
  // с тем, что попадало в заказ.
  const clientFn = app.slice(app.indexOf('function specTargetOfOnlay'), app.indexOf('function specTargetOfOnlay') + 900);
  assert.match(clientFn, /Number\(o\.len\)/, 'клиент берёт len');
  assert.doesNotMatch(clientFn, /Math\.hypot/, 'и не считает по координатам');
  assert.match(clientFn, /groupLabel/, 'и отдаёт группу для подписи');

  const serverOnlay = src.slice(src.indexOf('geo.onlays || []'), src.indexOf('geo.onlays || []') + 600);
  assert.match(serverOnlay, /lenMeasure\(o\.len\)/, 'сервер берёт len накладки');
});

test('длина: штапик считается по len, а не по габариту', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  // Цикл сбора элементов спецификации: geo.shtapik теперь ещё и фильтруется
  // по удалённым, поэтому ищем сам цикл, а не первое упоминание geo.shtapik.
  const at = src.indexOf('for (const s of (geo.shtapik');
  assert.ok(at > 0, 'цикл штапика найден');
  const block = src.slice(at, at + 700);
  // len уже учитывает торцы; гипотенуза по координатам короче и давала
  // расхождение с окном спецификации
  assert.match(block, /Number\(s\.len\)/, 'длина из len');
  assert.match(block, /fromLen \|\| fromBox/, 'координаты только как запасной вариант');
});

test('единицы: справочник базы главнее встроенной таблицы', () => {
  // В базе единицу могли переименовать под производство
  const units = [{ code: 'pcs', name: 'штук' }, { code: 'mp', name: 'пог. м' }];
  assert.equal(unitLabel('pcs', 'шт', units), 'штук');
  assert.equal(unitLabel('mp', 'шт', units), 'пог. м');
  // Чего нет в базе — берём из встроенной таблицы
  assert.equal(unitLabel('m2', 'шт', units), 'м²');
  // Пустой справочник не ломает подпись
  assert.equal(unitLabel('pcs', 'шт', []), 'шт');
  assert.equal(unitLabel('pcs', 'шт', null), 'шт');
});

test('единицы: карта из справочника базы', () => {
  const map = unitMap([{ code: 'pcs', name: 'шт' }, { code: 'mp', name: 'м.п.' }]);
  assert.equal(map.get('pcs'), 'шт');
  assert.equal(map.get('mp'), 'м.п.');
  assert.equal(map.size, 2);
  // Записи без кода или названия пропускаются
  assert.equal(unitMap([{ code: 'x' }, { name: 'y' }, null]).size, 0);
});

test('единицы: справочник доходит до строки спецификации', () => {
  const s = schema();
  addElementSpecRow(s, 6, { materialId: 'm1', name: 'Уплотнитель', unit: 'mp', rule: 'length', factor: 1 });
  const units = [{ code: 'mp', name: 'пог. метр' }];
  const lines = buildElementSpecLines(s, [{ elm: 6, elm_type: 'Рама', nom: null, measure: { lenMm: 2000 } }], [],
    () => ({ name: 'Уплотнитель', article: '', unit: 'mp', price_cents: 100 }), units);
  assert.equal(lines[0].unit, 'пог. метр', 'подпись из справочника базы');
});

test('интерфейс: строки «для всех» тоже дают выбрать способ расчёта', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  // Раньше общая строка рисовалась статичной карточкой без select — второй
  // добавленный материал нельзя было переключить на другой способ расчёта.
  assert.match(app, /function specRowCard/, 'единый рендер строки');
  assert.match(app, /specRowCard\(\{[\s\S]{0,200}source: 'shared'/, 'общая строка через тот же рендер');
  assert.match(app, /specRowCard\(\{[\s\S]{0,200}source: 'own'/, 'строка окна через тот же рендер');
  // Способ расчёта есть в общей карточке
  const at = app.indexOf('function specRowCard');
  const card = app.slice(at, at + 4000);
  assert.match(card, /specRuleOptions\(measure, rule\.rule\)/, 'выбор способа расчёта');
  assert.match(card, /'Способ расчёта'/, 'подпись поля');
  // Правка общей строки уходит в базу через PATCH
  assert.match(app, /\/api\/spec-rules\/' \+ encodeURIComponent\(rule\.id\), \{ method: 'PATCH'/, 'PATCH правила');
});

test('интерфейс: единицы берутся из справочника базы', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /function unitName/, 'хелпер подписи единицы');
  assert.match(app, /unitLabel\(code, fallback, matMeta\.units\)/, 'источник — справочник базы');
  assert.match(app, /await loadMatMeta\(\)/, 'справочник грузится при старте');
});

test('сервер: справочник единиц передаётся в расчёт', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  assert.match(src, /mat\.listUnits\(db\)/, 'единицы из базы в расчёте изделия');
});

test('база: повторное добавление того же материала не создаёт дубль', () => withDb((db) => {
  const first = createSpecRule(db, {
    elmType: 'Штапик', nom: 'n1', materialId: 'mat-1', name: 'Лак', rule: 'length', factor: 1,
  });
  // Второй раз тот же материал к тому же типу — это правка, а не новая строка
  const rules = listSpecRules(db, { elmType: 'Штапик' });
  assert.equal(rules.length, 1);
  // Дубль в той же группе запрещён уникальным индексом
  assert.throws(() => createSpecRule(db, {
    elmType: 'Штапик', nom: 'n1', materialId: 'mat-1', name: 'Лак', rule: 'length',
  }), /UNIQUE|constraint/i);
  assert.equal(getSpecRule(db, first.id).name, 'Лак');
}));

test('база: та же марка в другой группе не конфликтует', () => withDb((db) => {
  // Марка — часть ключа группы, поэтому накладка рамы и накладка створки
  // могут иметь одинаковый материал независимо друг от друга
  createSpecRule(db, { elmType: 'Накладка', nom: 'onlay-frame', materialId: 'mat-1', name: 'Лак' });
  createSpecRule(db, { elmType: 'Накладка', nom: 'onlay-sash', materialId: 'mat-1', name: 'Лак' });
  assert.equal(listSpecRules(db).length, 2, 'разные марки — разные правила');
  // А внутри одной марки дубль запрещён
  assert.throws(() => createSpecRule(db, {
    elmType: 'Накладка', nom: 'onlay-frame', materialId: 'mat-1', name: 'Лак',
  }), /UNIQUE|constraint/i);
}));

test('база: один материал к разным типам — это разные правила', () => withDb((db) => {
  createSpecRule(db, { elmType: 'Штапик', nom: null, materialId: 'mat-1', name: 'Лак' });
  createSpecRule(db, { elmType: 'Рама', nom: null, materialId: 'mat-1', name: 'Лак' });
  assert.equal(listSpecRules(db).length, 2, 'разные типы не конфликтуют');
}));

test('сервер: повторное добавление обновляет правило в той же области', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  const start = src.indexOf("method === 'POST' && path === '/api/spec-rules'");
  assert.ok(start > 0, 'маршрут создания правила найден');
  const block = src.slice(start, start + 4000);
  assert.match(block, /const existing = store\.listSpecRules/, 'ищем существующее правило');
  // Дубль определяется в пределах группы «тип + марка» и той же области:
  // один материал может быть заведён и на заказ, и глобально.
  assert.match(block, /\(r\.nom \?\? null\) === wantNom/, 'учитываем марку группы');
  assert.match(block, /\{ elmType: body\.elmType, scope, orderId, systemId \}/, 'учитываем область и систему');
  assert.match(block, /existing\s*\?[\s\S]{0,160}updateSpecRule/, 'обновляем вместо создания');
  assert.match(block, /replaced: Boolean\(existing\)/, 'сообщаем, что было обновление');
});

test('миграция: область действия и заказ в правилах', async () => {
  const { readFileSync } = await import('node:fs');
  const sql = readFileSync(new URL('../src/store/migrations/019_spec_rule_scope.sql', import.meta.url), 'utf8');
  assert.match(sql, /ADD COLUMN scope TEXT NOT NULL DEFAULT 'all'/, 'старые правила = «все заказы»');
  assert.match(sql, /ADD COLUMN order_id INTEGER/, 'ссылка на заказ для уровня заказа');
  // Уникальность теперь внутри области, иначе одно правило нельзя было бы
  // завести и на заказ, и глобально
  assert.match(sql, /DROP INDEX IF EXISTS idx_spec_rules_group/, 'старый индекс убирается');
  assert.match(sql, /PARTITION BY scope, COALESCE\(order_id, -1\), elm_type/, 'группировка по области');
  assert.match(sql, /CREATE UNIQUE INDEX[\s\S]{0,200}idx_spec_rules_scope/, 'новый уникальный индекс');
});

test('миграция: дубли удаляются, уникальность по группе «тип + марка»', async () => {
  const { readFileSync } = await import('node:fs');
  const sql = readFileSync(new URL('../src/store/migrations/017_spec_rules_group.sql', import.meta.url), 'utf8');
  assert.match(sql, /DELETE FROM spec_rules/, 'чистка дублей');
  // Группа — это тип вместе с маркой; стороны одной детали в одну группу
  assert.match(sql, /PARTITION BY elm_type, COALESCE\(nom, ''\), material_id/, 'группировка по типу и марке');
  assert.match(sql, /CREATE UNIQUE INDEX[\s\S]{0,160}idx_spec_rules_group/, 'уникальный индекс');
  assert.match(sql, /\(elm_type, COALESCE\(nom, ''\), material_id\)/, 'ключ индекса');
  // Старый индекс только по типу мешал правилам разных марок
  assert.match(sql, /DROP INDEX IF EXISTS idx_spec_rules_unique/, 'старый индекс убирается');
});

test('сборка: материал уровня типа не дублируется строкой окна', () => {
  const s = schema();
  // Тот же материал задан и для всех накладок, и локально для этой
  addElementSpecRow(s, 16, { materialId: 'm1', name: 'Лак', unit: 'pcs', rule: 'count', factor: 1 });
  const rules = [{ elmType: 'Накладка', nom: 'n1', materialId: 'm1', name: 'Лак', unit: 'pcs', rule: 'count', factor: 1 }];
  const els = [{ elm: 16, elm_type: 'Накладка', nom: 'n1', measure: { lenMm: 2000 } }];
  const lines = buildElementSpecLines(s, els, rules,
    () => ({ name: 'Лак', article: '', unit: 'pcs', price_cents: 100 }));
  assert.equal(lines.length, 1, 'одна строка, а не две');
  assert.equal(lines[0].qty, 1, 'количество не удвоилось');
});

test('сборка: локальный материал другого наименования не теряется', () => {
  const s = schema();
  addElementSpecRow(s, 16, { materialId: 'm2', name: 'Грунт', unit: 'pcs', rule: 'count', factor: 1 });
  const rules = [{ elmType: 'Накладка', nom: 'n1', materialId: 'm1', name: 'Лак', unit: 'pcs', rule: 'count', factor: 1 }];
  const els = [{ elm: 16, elm_type: 'Накладка', nom: 'n1', measure: { lenMm: 2000 } }];
  const lines = buildElementSpecLines(s, els, rules, (id) => ({ name: id, article: '', unit: 'pcs', price_cents: 100 }));
  assert.equal(lines.length, 2, 'оба материала на месте');
});

test('профили и заполнения: доступны в списке материалов спецификации', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  // Раньше группа «Профили» отсекалась целиком — добавить армирование,
  // соединительный или приставной профиль было нельзя. Заполнения тоже были
  // исключены, хотя в конструкторе материал заполнению назначается только
  // через спецификацию элемента.
  const at = app.indexOf('const buildMaterials = () => (state.matItems || [])');
  const block = app.slice(at, at + 700);
  assert.ok(at > 0, 'список материалов найден');
  assert.doesNotMatch(block, /mg-profiles/, 'профили не отсекаются');
  assert.doesNotMatch(block, /mg-glazing/, 'заполнения не отсекаются');
  assert.match(block, /groupName/, 'группа для заголовков в списке');
});

test('профили: способ расчёта берётся от единицы материала', () => {
  // Профиль меряется погонными метрами даже на заполнении: правило от меры
  // элемента дало бы «по площади» и ноль
  assert.equal(ruleForUnit('mp'), 'length');
  assert.equal(ruleForUnit('m'), 'length');
  assert.equal(ruleForUnit('m2'), 'area');
  assert.equal(ruleForUnit('m3'), 'area');
  assert.equal(ruleForUnit('pcs'), 'count');
  assert.equal(ruleForUnit('set'), 'count');
  assert.equal(ruleForUnit('kg'), 'count');
  assert.equal(ruleForUnit(null), 'count');
});

test('заполнение: у полости есть и площадь, и периметр', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');

  const clientGlass = app.slice(app.indexOf("hit.kind === 'glass'"), app.indexOf("hit.kind === 'glass'") + 900);
  assert.match(clientGlass, /areaM2/, 'площадь');
  assert.match(clientGlass, /lenMm: Math\.round\(2 \* \(w \+ h\)\)/, 'периметр на клиенте');

  // На сервере периметр считается в сборщике элементов изделия
  const serverGlassAt = src.indexOf('measure: { areaM2');
  assert.ok(serverGlassAt > 0, 'мера заполнения на сервере');
  const serverGlass = src.slice(serverGlassAt, serverGlassAt + 200);
  assert.match(serverGlass, /areaM2/, 'площадь на сервере');
  assert.match(serverGlass, /lenMm: Math\.round\(2 \* \(w \+ h\)\)/, 'периметр на сервере');
});

test('заполнение: профиль в спецификации считается по периметру', () => {
  // Полость 953×2437 мм: периметр 6.780 м, площадь 2.322 м²
  const measure = { areaM2: (953 * 2437) / 1e6, lenMm: 2 * (953 + 2437) };
  const qty = specQty({ rule: 'length', factor: 1 }, measure);
  assert.ok(near(qty, 6.78), `периметр, получено ${qty}`);
  // А «по площади» на той же полости даёт площадь — способы не путаются
  assert.ok(near(specQty({ rule: 'area', factor: 1 }, measure), 2.322));
});

test('профиль: добавляется к элементу и попадает в изделие', () => {
  const s = schema();
  // Профиль рамы как дополнительный материал: армирование сверх собственного
  addElementSpecRow(s, 6, {
    materialId: 'prof-1', name: 'Профиль рамы 66/78', article: 'DRV00000014',
    unit: 'mp', priceCents: 45000, rule: 'length', factor: 1,
  });
  const lines = buildElementSpecLines(
    s,
    [{ elm: 6, elm_type: 'Рама', nom: 'frame-1', measure: { lenMm: 2655 } }],
    [],
    () => ({ name: 'Профиль рамы 66/78', article: 'DRV00000014', unit: 'mp', priceCents: 45000 }),
    [{ code: 'mp', name: 'м.п.' }],
  );
  assert.equal(lines.length, 1);
  assert.equal(lines[0].unit, 'м.п.', 'единица из справочника базы');
  assert.ok(near(lines[0].qty, 2.655), 'длина рамы в метрах');
  assert.equal(lines[0].unitPrice, 45000);
});

test('стили: строка «для всех» и галочка видны', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  for (const cls of ['.spec-row.is-shared', '.spec-badge', '.spec-shared-note', '.spec-scope-row']) {
    assert.ok(css.includes(cls), `стиль ${cls}`);
  }
});

// ─── Устойчивые ключи: спецификация не теряется при правке окна ───────
//
// Симптом: добавили материал к раме, изменили размер окна — материал исчез
// или появился у другого элемента. Причина: спецификация хранилась по
// числовому elm, а он выдаётся при сборке геометрии и может смениться.

/** Схема с elmIndex и elementSpecs — минимальный слепок для проверки ключей. */
function schemaWithIndex(index) {
  const elmIndex = {};
  let n = 1;
  for (const key of index) elmIndex[key] = n++;
  return { elmIndex, nextElm: n };
}

test('ключ: номер переводится в смысловой ключ', () => {
  const schema = schemaWithIndex(['Рама|1|Лев', 'Рама|1|Верх']);
  assert.equal(specKeyOf(schema, 1), 'Рама|1|Лев');
  assert.equal(specKeyOf(schema, 2), 'Рама|1|Верх');
  assert.equal(specKeyOf(schema, 99), null, 'неизвестный номер');
});

test('ключ: спецификация пишется под смысловым ключом, а не под номером', () => {
  const schema = schemaWithIndex(['Рама|1|Лев']);
  setElementSpecRows(schema, 1, [{ id: 'es1', materialId: 'm1', name: 'X', unit: 'pcs', rule: 'count', factor: 1 }]);
  assert.ok(schema.elementSpecs['Рама|1|Лев'], 'лежит под смысловым ключом');
  assert.equal(schema.elementSpecs['1'], undefined, 'числового дубля нет');
});

test('ключ: после смены номера спецификация находится по ключу', () => {
  const schema = schemaWithIndex(['Рама|1|Лев']);
  setElementSpecRows(schema, 1, [{ id: 'es1', materialId: 'm1', name: 'X', unit: 'pcs', rule: 'count', factor: 1 }]);
  // Геометрия пересобралась: у той же рамы теперь другой номер
  schema.elmIndex = { 'Рама|1|Лев': 77 };
  schema.nextElm = 78;
  assert.equal(elementSpecRows(schema, 77).length, 1, 'по новому номеру находится');
  assert.equal(elementSpecRows(schema, 77)[0].materialId, 'm1');
});

test('ключ: удаление чистит и смысловой, и числовой ключ', () => {
  const schema = schemaWithIndex(['Рама|1|Лев']);
  schema.elementSpecs = { 'Рама|1|Лев': [{ id: 'es1' }], '1': [{ id: 'es1' }] };
  setElementSpecRows(schema, 1, []);
  assert.equal(schema.elementSpecs, undefined, 'схема очищена целиком');
});

test('ключ: чтение старых схем по номеру работает', () => {
  const schema = schemaWithIndex(['Рама|1|Лев']);
  // Старая схема: спецификация под номером
  schema.elementSpecs = { '1': [{ id: 'es1', materialId: 'old' }] };
  const rows = elementSpecRows(schema, 1);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].materialId, 'old', 'старая запись читается');
});

test('миграция: числовые ключи переносятся на смысловые', () => {
  const schema = schemaWithIndex(['Рама|1|Лев', 'Створка|2|Низ']);
  schema.elementSpecs = {
    '1': [{ id: 'es1', materialId: 'frame' }],
    '2': [{ id: 'es2', materialId: 'sash' }],
  };
  const r = migrateElementSpecs(schema);
  assert.equal(r.moved, 2);
  assert.equal(r.orphaned, 0);
  assert.ok(schema.elementSpecs['Рама|1|Лев']);
  assert.ok(schema.elementSpecs['Створка|2|Низ']);
  assert.equal(schema.elementSpecs['1'], undefined, 'числовых ключей не осталось');
});

test('миграция: уже смысловые ключи не трогаются', () => {
  const schema = schemaWithIndex(['Рама|1|Лев']);
  schema.elementSpecs = { 'Рама|1|Лев': [{ id: 'es1' }] };
  const r = migrateElementSpecs(schema);
  assert.equal(r.moved, 0);
  assert.ok(schema.elementSpecs['Рама|1|Лев']);
});

test('миграция: осиротевшая запись не удаляется', () => {
  const schema = schemaWithIndex(['Рама|1|Лев']);
  schema.elementSpecs = { '999': [{ id: 'es1', materialId: 'keep' }] };
  const r = migrateElementSpecs(schema);
  assert.equal(r.orphaned, 1);
  assert.ok(schema.elementSpecs['999'], 'данные не потеряны');
});

test('миграция: пустая схема безопасна', () => {
  assert.deepEqual(migrateElementSpecs({}), { moved: 0, orphaned: 0 });
  assert.deepEqual(migrateElementSpecs(null), { moved: 0, orphaned: 0 });
});

// ─── Проброс на другие элементы ───

test('проброс: правило без марки действует на все марки типа', () => {
  const rules = [
    { elmType: 'Рама', nom: null, materialId: 'm1', rule: 'count', factor: 1 },
  ];
  // У элементов марки заданы, у правила — нет: «для всех элементов типа»
  assert.equal(rulesForElement(rules, 'Рама', 'mark-a').length, 1);
  assert.equal(rulesForElement(rules, 'Рама', 'mark-b').length, 1);
  assert.equal(rulesForElement(rules, 'Створка', 'mark-a').length, 0, 'чужой тип не затронут');
});

test('проброс: правило на марку не достаётся другой марке', () => {
  const rules = [{ elmType: 'Рама', nom: 'mark-a', materialId: 'm1', rule: 'count', factor: 1 }];
  assert.equal(rulesForElement(rules, 'Рама', 'mark-a').length, 1);
  assert.equal(rulesForElement(rules, 'Рама', 'mark-b').length, 0);
});

test('проброс: правило марки важнее общего для того же материала', () => {
  const elements = [
    { elm: 1, elm_type: 'Рама', nom: 'mark-a', measure: { lenMm: 1000 } },
    { elm: 2, elm_type: 'Рама', nom: 'mark-a', measure: { lenMm: 1000 } },
  ];
  const rules = [
    { elmType: 'Рама', nom: null, materialId: 'same', name: 'М', unit: 'pcs', rule: 'count', factor: 1 },
    { elmType: 'Рама', nom: 'mark-a', materialId: 'same', name: 'М', unit: 'pcs', rule: 'count', factor: 3 },
  ];
  const lines = buildElementSpecLines({}, elements, rules, () => ({ name: 'М', article: 'A', unit: 'pcs', price_cents: 100 }), []);
  assert.equal(lines.length, 1, 'одна строка');
  assert.equal(lines[0].qty, 6, '2 рамы × коэффициент 3 из правила марки');
});

test('проброс: общее правило и правило марки с разными материалами складываются', () => {
  const elements = [{ elm: 1, elm_type: 'Рама', nom: 'mark-a', measure: { lenMm: 1000 } }];
  const rules = [
    { elmType: 'Рама', nom: null, materialId: 'all', name: 'Все', unit: 'pcs', rule: 'count', factor: 1 },
    { elmType: 'Рама', nom: 'mark-a', materialId: 'spec', name: 'Марка', unit: 'pcs', rule: 'count', factor: 1 },
  ];
  const lines = buildElementSpecLines({}, elements, rules, (id) => ({ name: id, article: id, unit: 'pcs', price_cents: 100 }), []);
  assert.equal(lines.length, 2, 'оба материала');
});

test('проброс: материал идёт только в свой элемент, не в соседние', () => {
  const elements = [
    { elm: 1, elm_type: 'Рама', nom: 'f', label: 'Рама лев', measure: { lenMm: 1000 } },
    { elm: 2, elm_type: 'Рама', nom: 'f', label: 'Рама прав', measure: { lenMm: 1000 } },
    { elm: 3, elm_type: 'Створка', nom: 's', label: 'Створка лев', measure: { lenMm: 1000 } },
  ];
  const schema = {
    elmIndex: { 'Рама|1|Лев': 1, 'Рама|1|Прав': 2, 'Створка|2|Лев': 3 },
    elementSpecs: {
      'Рама|1|Лев': [{ id: 'es1', materialId: 'only-left', name: 'Только лев', unit: 'pcs', rule: 'count', factor: 1 }],
    },
  };
  const lines = buildElementSpecLines(schema, elements, [], (id) => ({ name: id, article: id, unit: 'pcs', price_cents: 100 }), []);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].qty, 1, 'одна рама, а не три элемента');
  assert.match(lines[0].note, /Рама лев/);
  assert.ok(!/Рама прав/.test(lines[0].note), 'соседняя рама не затронута');
});

// ─── Приставные профили: добор, эркер, соединитель ───
//
// Добор, эркер и соединитель рам крепятся снаружи к стороне рамы. Длина у них
// равна длине этой стороны, поэтому спецификация считается по погонным метрам
// и по шагу — так же, как у профилей.

test('приставные:SPEC_TARGETS знает добор, эркер и соединитель', () => {
  for (const t of ['Добор', 'Эркер', 'Соединитель']) {
    assert.ok(SPEC_TARGET_TYPES.includes(t), `тип ${t} в списке`);
    assert.equal(measureOf(t), 'length', `мера ${t} — длина`);
  }
  // Прочие типы не сломались
  assert.equal(measureOf('Заполнение'), 'area');
  assert.equal(measureOf('Фурнитура'), 'count');
});

test('приставные:подпись группы у каждого вида своя', () => {
  const mk = (elmType, groupLabel) => specGroupOf({ elm_type: elmType, nom: 'n1', groupLabel });
  const d = mk('Добор', 'Добор');
  const e = mk('Эркер', 'Эркер');
  const c = mk('Соединитель', 'Соединитель рам');
  assert.notEqual(d.key, e.key, 'добор и эркер — разные группы');
  assert.notEqual(e.key, c.key, 'эркер и соединитель — разные группы');
  assert.equal(d.label, 'Добор');
  assert.equal(c.label, 'Соединитель рам');
});

test('приставные:спецификация по длине считается в погонных метрах', () => {
  const elements = [
    { elm: 1, elm_type: 'Добор', nom: 'd1', label: 'Добор низ', measure: { lenMm: 1700 } },
    { elm: 2, elm_type: 'Добор', nom: 'd1', label: 'Добор прав', measure: { lenMm: 2655 } },
  ];
  const rules = [{
    elmType: 'Добор', nom: null, materialId: 'm1', name: 'Уплотнитель',
    unit: 'м', rule: 'length', factor: 1,
  }];
  const lines = buildElementSpecLines({}, elements, rules, () => ({ name: 'Уплотнитель', article: 'A', unit: 'm', price_cents: 100 }), []);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].qty, 4.355, '1.7 + 2.655 м');
  assert.match(lines[0].note, /Добор низ/);
  assert.match(lines[0].note, /Добор прав/);
});

test('приставные:по шагу считается от длины каждого профиля', () => {
  const elements = [
    { elm: 1, elm_type: 'Добор', nom: 'd1', measure: { lenMm: 1700 } },
    { elm: 2, elm_type: 'Добор', nom: 'd1', measure: { lenMm: 2655 } },
  ];
  const rules = [{
    elmType: 'Добор', nom: null, materialId: 'm1', name: 'Крепёж',
    unit: 'шт', rule: 'step', stepMm: 300, factor: 1,
  }];
  const lines = buildElementSpecLines({}, elements, rules, () => ({ name: 'Крепёж', article: 'A', unit: 'pcs', price_cents: 100 }), []);
  assert.equal(lines[0].qty, 15, 'ceil(1700/300) + ceil(2655/300) = 6 + 9');
});

test('приставные:правило добора не попадает на эркер и соединитель', () => {
  const rules = [{ elmType: 'Добор', nom: null, materialId: 'm1', rule: 'length', factor: 1 }];
  assert.equal(rulesForElement(rules, 'Добор', 'd1').length, 1, 'добор получает');
  assert.equal(rulesForElement(rules, 'Эркер', 'd1').length, 0, 'эркер не получает');
  assert.equal(rulesForElement(rules, 'Соединитель', 'd1').length, 0, 'соединитель не получает');
});

test('приставные:марка отделяет добор 100 мм от добора 150 мм', () => {
  const rules = [{ elmType: 'Добор', nom: 'dob-100', materialId: 'm1', rule: 'length', factor: 1 }];
  assert.equal(rulesForElement(rules, 'Добор', 'dob-100').length, 1, 'своя марка');
  assert.equal(rulesForElement(rules, 'Добор', 'dob-150').length, 0, 'чужая марка');
});

test('приставные:своя спецификация на профиль не задевает соседние', () => {
  const elements = [
    { elm: 1, elm_type: 'Добор', nom: 'd1', label: 'Добор низ', measure: { lenMm: 1700 } },
    { elm: 2, elm_type: 'Эркер', nom: 'e1', label: 'Эркер верх', measure: { lenMm: 1700 } },
    { elm: 3, elm_type: 'Соединитель', nom: 'c1', label: 'Соединитель прав', measure: { lenMm: 2655 } },
  ];
  const schema = {
    elmIndex: { 'Приставной|1': 1, 'Приставной|2': 2, 'Приставной|3': 3 },
    elementSpecs: {
      'Приставной|1': [{ id: 'es1', materialId: 'only-dobor', name: 'Только добор', unit: 'pcs', rule: 'count', factor: 1 }],
    },
  };
  const lines = buildElementSpecLines(schema, elements, [], (id) => ({ name: id, article: id, unit: 'pcs', price_cents: 100 }), []);
  assert.equal(lines.length, 1, 'одна строка');
  assert.match(lines[0].note, /Добор низ/);
  assert.ok(!/Эркер/.test(lines[0].note), 'эркер не затронут');
  assert.ok(!/Соединитель/.test(lines[0].note), 'соединитель не затронут');
});

test('приставные:сервер собирает элементы всех трёх видов', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  // Блок сборки приставных профилей идёт после заполнений
  const at = src.indexOf('const ATTACH_LABEL');
  assert.ok(at > 0, 'приставные попадают в сборку');
  const body = src.slice(at, at + 1400);
  assert.match(body, /ATTACH_LABEL/, 'виды подписаны');
  for (const t of ['Добор', 'Эркер', 'Соединитель рам']) {
    assert.ok(body.includes(t), `вид ${t} в подписях`);
  }
  assert.match(body, /elm_type: at\.elm_type/, 'тип берётся из геометрии');
  assert.match(body, /lenMeasure\(at\.len\)/, 'мера — длина полосы');
});

test('приставные:интерфейс открывает спецификацию приставного профиля', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /hit\.kind === 'attach'[\s\S]{0,700}Приставной профиль/, 'пункт меню у приставного');
  assert.match(app, /ATTACH_LABEL[\s\S]{0,200}connector/, 'виды подписаны');
  // Галочка «для всех» должна считать и приставные профили
  assert.match(app, /geo\.attachments \|\| \[\]/, 'приставные учтены в подсчёте группы');
});

// ─── Пять режимов проброса материалов ───
//
// Уровни от узкого к широкому:
//   element — только этот элемент (в схеме)
//   product — все такие элементы в этом изделии (в схеме)
//   order   — все такие элементы в этом заказе (в базе)
//   new     — в новых заказах (в базе, с датой)
//   all     — во всех заказах, включая старые (в базе)

const mkEl = (elm, elmType, nom, lenMm) => ({ elm, elm_type: elmType, nom, label: `${elmType} ${elm}`, measure: { lenMm } });
const mklookup = (id) => ({ name: id, article: id, unit: 'm', price_cents: 100 });

test('уровни: спецификация только этого элемента не задевает соседние', () => {
  const s = {
    elmIndex: { 'Рама|1|Лев': 6, 'Рама|1|Верх': 7 },
    elementSpecs: { 'Рама|1|Лев': [{ id: 'es1', materialId: 'only', name: 'Только лев', unit: 'm', rule: 'count', factor: 1 }] },
  };
  const els = [mkEl(6, 'Рама', 'f', 2000), mkEl(7, 'Рама', 'f', 2000)];
  const lines = buildElementSpecLines(s, els, [], mklookup);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].qty, 1, 'одна деталь, не две');
});

test('уровни: спецификация изделия действует на все элементы группы', () => {
  const s = { elmIndex: {}, productSpecs: {} };
  setProductSpecRows(s, 'Рама', 'f', [{ id: 'es1', materialId: 'all-frame', name: 'Все рамы', unit: 'm', rule: 'count', factor: 1 }]);
  const els = [mkEl(6, 'Рама', 'f', 2000), mkEl(7, 'Рама', 'f', 2000), mkEl(8, 'Створка', 's', 2000)];
  const lines = buildElementSpecLines(s, els, [], mklookup);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].qty, 2, 'две рамы, створка не затронута');
});

test('уровни: изделие не выходит за свою марку', () => {
  const s = { productSpecs: {} };
  setProductSpecRows(s, 'Рама', 'mark-a', [{ id: 'es1', materialId: 'mark-a-mat', name: 'A', unit: 'm', rule: 'count', factor: 1 }]);
  const els = [mkEl(6, 'Рама', 'mark-a', 2000), mkEl(7, 'Рама', 'mark-b', 2000)];
  const lines = buildElementSpecLines(s, els, [], mklookup);
  assert.equal(lines[0].qty, 1, 'только своя марка');
});

test('уровни: правило заказа действует на все элементы группы в заказе', () => {
  const orderRules = [{ elmType: 'Рама', nom: 'f', materialId: 'order-mat', name: 'Заказ', unit: 'm', rule: 'count', factor: 1, scope: 'order' }];
  const els = [mkEl(6, 'Рама', 'f', 2000), mkEl(7, 'Рама', 'f', 2000)];
  const lines = buildElementSpecLines({}, els, [], mklookup, null, orderRules);
  assert.equal(lines[0].qty, 2);
});

test('уровни: широкий слой главнее узкого для того же материала', () => {
  // Материал завели и «во всех заказах», и когда-то добавили к одному окну.
  // Считаться должен один раз, по широкому правилу.
  const s = {
    elementSpecs: { '1': [{ id: 'es1', materialId: 'same', name: 'Узкий', unit: 'm', rule: 'count', factor: 5 }] },
  };
  const rules = [{ elmType: 'Рама', nom: null, materialId: 'same', name: 'Широкий', unit: 'm', rule: 'count', factor: 1, scope: 'all' }];
  const els = [mkEl(1, 'Рама', 'f', 2000), mkEl(2, 'Рама', 'f', 2000)];
  const lines = buildElementSpecLines(s, els, rules, mklookup);
  assert.equal(lines.length, 1, 'одна строка');
  assert.equal(lines[0].qty, 2, 'по широкому правилу: 1 × 2 детали, а не 5');
});

test('уровни: разные материалы на разных уровнях складываются', () => {
  const s = {
    elementSpecs: { '1': [{ id: 'es1', materialId: 'elem', name: 'Элемент', unit: 'm', rule: 'count', factor: 1 }] },
    productSpecs: { 'Рама|f': [{ id: 'es2', materialId: 'prod', name: 'Изделие', unit: 'm', rule: 'count', factor: 1 }] },
  };
  const rules = [{ elmType: 'Рама', nom: 'f', materialId: 'global', name: 'Глобальный', unit: 'm', rule: 'count', factor: 1, scope: 'all' }];
  const els = [mkEl(1, 'Рама', 'f', 2000)];
  const lines = buildElementSpecLines(s, els, rules, mklookup);
  assert.equal(lines.length, 3, 'все три уровня видны');
  assert.deepEqual(lines.map((l) => l.name).sort(), ['elem', 'global', 'prod']);
});

test('уровни: изделие хранится в схеме и не попадает в другие окна', () => {
  const a = { productSpecs: {} };
  const b = {};
  setProductSpecRows(a, 'Рама', 'f', [{ id: 'es1', materialId: 'm1', name: 'X', unit: 'm', rule: 'count', factor: 1 }]);
  assert.equal(productSpecRows(a, 'Рама', 'f').length, 1, 'в своей схеме есть');
  assert.equal(productSpecRows(b, 'Рама', 'f').length, 0, 'в чужой схеме нет');
});

test('уровни: правка и удаление строки изделия', () => {
  const s = { productSpecs: {} };
  const row = addProductSpecRow(s, 'Штапик', 'nom1', { materialId: 'm1', name: 'X', unit: 'm', rule: 'length', factor: 1 });
  assert.ok(row.id, 'у строки есть id');
  updateProductSpecRow(s, 'Штапик', 'nom1', row.id, { factor: 3 });
  assert.equal(productSpecRows(s, 'Штапик', 'nom1')[0].factor, 3);
  removeProductSpecRow(s, 'Штапик', 'nom1', row.id);
  assert.equal(productSpecRows(s, 'Штапик', 'nom1').length, 0, 'удалено');
  assert.equal(s.productSpecs, undefined, 'пустой набор убран целиком');
});

test('уровни: группы изделия не смешиваются по типу и марке', () => {
  const s = { productSpecs: {} };
  setProductSpecRows(s, 'Рама', 'f', [{ id: 'es1', materialId: 'm1', name: 'X', unit: 'm', rule: 'count', factor: 1 }]);
  assert.equal(productSpecRows(s, 'Створка', 'f').length, 0, 'другой тип');
  assert.equal(productSpecRows(s, 'Рама', 'other').length, 0, 'другая марка');
  assert.equal(productSpecRows(s, 'Рама', 'f').length, 1, 'своя группа');
});

test('уровни: два разных правила одного материала в одном слое сохраняются', () => {
  // Крепёж можно добавить дважды с разным расчётом — по шагу и фиксированно.
  // Это разные строки, обе нужны.
  const s = {
    elementSpecs: {
      '1': [
        { id: 'es1', materialId: 'm1', name: 'Крепёж', unit: 'pcs', rule: 'step', stepMm: 300 },
        { id: 'es2', materialId: 'm1', name: 'Крепёж', unit: 'pcs', rule: 'count', factor: 2 },
      ],
    },
  };
  const els = [mkEl(1, 'Рама', 'f', 2500)];
  const lines = buildElementSpecLines(s, els, [], () => ({ name: 'Крепёж', article: '', unit: 'pcs', priceCents: 500 }));
  assert.equal(lines.length, 2, 'две строки');
  assert.ok(lines.some((l) => l.qty === 9), 'по шагу: ceil(2500/300) = 9');
  assert.ok(lines.some((l) => l.qty === 2), 'фиксированно: 2');
});

test('уровни: правило «новые заказы» не действует на старый заказ', async () => {
  const { openDatabase, createSpecRule, createOrder, listSpecRulesForOrder, specRuleAppliesToOrder } = await import('../src/store/db.js');
  const db = openDatabase(':memory:');
  const base = {
    elmType: 'Рама', nom: 'f', materialId: 'm1', name: 'X', unit: 'm',
    rule: 'length', factor: 1,
  };
  const old = createSpecRule(db, { ...base, materialId: 'old-rule', scope: 'new' });
  // Правило создано «сейчас», заказ — в прошлом
  const past = { id: 1, createdAt: '2020-01-01T00:00:00.000Z' };
  const future = { id: 2, createdAt: new Date(Date.now() + 86400000).toISOString() };

  assert.equal(specRuleAppliesToOrder(old, past), false, 'старый заказ правило не видит');
  assert.equal(specRuleAppliesToOrder(old, future), true, 'новый заказ видит');
  assert.equal(specRuleAppliesToOrder(old, null), true, 'собираемое изделие считается новым');

  const forOld = listSpecRulesForOrder(db, past);
  assert.equal(forOld.length, 0, 'в расчёт старого заказа не попадает');
  assert.equal(listSpecRulesForOrder(db, future).length, 1, 'в новый попадает');
  db.close();
});

test('уровни: правило заказа действует только в своём заказе', async () => {
  const { openDatabase, createSpecRule, createOrder, listSpecRulesForOrder, specRuleAppliesToOrder } = await import('../src/store/db.js');
  const db = openDatabase(':memory:');
  const orderId = createOrder(db, { number: 'OP-000066' });
  const rule = createSpecRule(db, {
    elmType: 'Рама', nom: 'f', materialId: 'm1', name: 'X', unit: 'm',
    rule: 'length', factor: 1, scope: 'order', orderId,
  });
  assert.equal(rule.scope, 'order');
  assert.equal(rule.orderId, orderId, 'привязано к своему заказу');
  assert.equal(specRuleAppliesToOrder(rule, { id: orderId, createdAt: '2020-01-01T00:00:00.000Z' }), true, 'свой заказ');
  assert.equal(specRuleAppliesToOrder(rule, { id: orderId + 1, createdAt: '2020-01-01T00:00:00.000Z' }), false, 'чужой заказ');
  assert.equal(specRuleAppliesToOrder(rule, { id: null, createdAt: null }), false, 'без заказа некуда');
  db.close();
});

test('уровни: правило «все заказы» действует везде', async () => {
  const { openDatabase, createSpecRule, createOrder, listSpecRulesForOrder, specRuleAppliesToOrder } = await import('../src/store/db.js');
  const db = openDatabase(':memory:');
  const rule = createSpecRule(db, {
    elmType: 'Рама', nom: 'f', materialId: 'm1', name: 'X', unit: 'm',
    rule: 'length', factor: 1, scope: 'all',
  });
  assert.equal(specRuleAppliesToOrder(rule, { id: 1, createdAt: '2020-01-01T00:00:00.000Z' }), true, 'старый заказ');
  assert.equal(specRuleAppliesToOrder(rule, { id: 2, createdAt: new Date().toISOString() }), true, 'новый заказ');
  assert.equal(specRuleAppliesToOrder(rule, null), true, 'без контекста');
  db.close();
});

test('уровни: порядок слоёв от широкого к узкому', async () => {
  const { openDatabase, createSpecRule, createOrder, listSpecRulesForOrder } = await import('../src/store/db.js');
  const db = openDatabase(':memory:');
  const base = { elmType: 'Рама', nom: 'f', unit: 'm', rule: 'length', factor: 1 };
  const orderId = createOrder(db, { number: 'OP-000005' });
  createSpecRule(db, { ...base, materialId: 'g', name: 'Global', scope: 'all' });
  createSpecRule(db, { ...base, materialId: 'n', name: 'New', scope: 'new' });
  createSpecRule(db, { ...base, materialId: 'o', name: 'Order', scope: 'order', orderId });
  const ctx = { id: orderId, createdAt: new Date(Date.now() + 86400000).toISOString() };
  const rules = listSpecRulesForOrder(db, ctx);
  assert.deepEqual(rules.map((r) => r.scope), ['all', 'new', 'order'], 'широкое раньше узкого');
  db.close();
});

test('уровни: одна и та же запись в разных областях не конфликтует', async () => {
  const { openDatabase, createSpecRule, createOrder, listSpecRules } = await import('../src/store/db.js');
  const db = openDatabase(':memory:');
  const base = { elmType: 'Рама', nom: 'f', materialId: 'm1', name: 'X', unit: 'm', rule: 'length', factor: 1 };
  const orderId = createOrder(db, { number: 'OP-000007' });
  const a = createSpecRule(db, { ...base, scope: 'all' });
  const b = createSpecRule(db, { ...base, scope: 'new' });
  const c = createSpecRule(db, { ...base, scope: 'order', orderId });
  assert.notEqual(a.id, b.id, 'разные записи');
  assert.notEqual(b.id, c.id);
  assert.equal(listSpecRules(db).length, 3, 'все три живут одновременно');
  // В пределах одной области дубль не создаётся — это проверяет сервер
  assert.equal(listSpecRules(db, { scope: 'all' }).length, 1);
  db.close();
});

// ─── Поиск без учёта регистра ───
//
// SQLite сворачивает регистр в LIKE только для латиницы, поэтому поиск по
// кириллице шёл через JS. Тесты держат это поведение: строчный запрос
// обязан находить материал, записанный с заглавной буквы.

test('поиск: строчный запрос находит материал с заглавной буквы', async () => {
  const { openDatabase } = await import('../src/store/db.js');
  const { createItem, listItems } = await import('../src/store/materials.js');
  const db = openDatabase(':memory:');
  const mk = (name, code) => createItem(db, { name, code, unit: 'pcs', price_cents: 100 });
  mk('Клипса створки DH-4-8', 'SD000000011');
  mk('Саморез универсальный', 'MTZ00000004');
  mk('Профиль рамы 66 мм', 'PRAL0000001');

  // Именно этот случай был сломан: «клипса» не находила «Клипсу»
  assert.equal(listItems(db, { query: 'клипса' }).length, 1, 'строчный запрос');
  assert.equal(listItems(db, { query: 'Клипса' }).length, 1, 'заглавная');
  assert.equal(listItems(db, { query: 'КЛИПСА' }).length, 1, 'все заглавные');
  assert.equal(listItems(db, { query: 'саморез' }).length, 1);
  assert.equal(listItems(db, { query: 'профиль' }).length, 1);
  db.close();
});

test('поиск: ищет по артикулу и группе', async () => {
  const { openDatabase } = await import('../src/store/db.js');
  const { createItem, listItems } = await import('../src/store/materials.js');
  const db = openDatabase(':memory:');
  createItem(db, { name: 'Клипса створки', code: 'SD000000011', unit: 'pcs', price_cents: 1100, group_id: 'mg-hardware' });

  assert.equal(listItems(db, { query: 'SD000000011' }).length, 1, 'по артикулу');
  assert.equal(listItems(db, { query: 'sd000000011' }).length, 1, 'артикул строчными');
  assert.equal(listItems(db, { query: 'фурнитура' }).length, 1, 'по названию группы');
  db.close();
});

test('поиск: несколько слов должны встретиться все', async () => {
  const { openDatabase } = await import('../src/store/db.js');
  const { createItem, listItems } = await import('../src/store/materials.js');
  const db = openDatabase(':memory:');
  createItem(db, { name: 'Клипса створки DH-4-8', code: 'A1', unit: 'pcs', price_cents: 100 });
  createItem(db, { name: 'Клипса рамы DK-4', code: 'A2', unit: 'pcs', price_cents: 100 });

  assert.equal(listItems(db, { query: 'клипса створки' }).length, 1, 'два слова сужают выборку');
  assert.equal(listItems(db, { query: 'клипса' }).length, 2, 'одно слово — оба');
  assert.equal(listItems(db, { query: 'клипса импост' }).length, 0, 'нет такого сочетания');
  db.close();
});

test('поиск: «ё» и «е» считаются одной буквой', async () => {
  const { normalizeSearch } = await import('../src/store/materials.js');
  assert.equal(normalizeSearch('Фёст'), 'фест');
  assert.equal(normalizeSearch('ФЕСТ'), 'фест');
  assert.equal(normalizeSearch('  Клипса  '), 'клипса', 'пробелы по краям убираются');
  assert.equal(normalizeSearch(null), '');
});

test('поиск: пустой запрос возвращает всё', async () => {
  const { openDatabase } = await import('../src/store/db.js');
  const { createItem, listItems } = await import('../src/store/materials.js');
  const db = openDatabase(':memory:');
  for (let i = 0; i < 5; i++) createItem(db, { name: `Материал ${i}`, code: `C${i}`, unit: 'pcs', price_cents: 100 });
  assert.equal(listItems(db, {}).length, 5);
  assert.equal(listItems(db, { query: '' }).length, 5);
  assert.equal(listItems(db, { query: '   ' }).length, 5, 'пробелы — не запрос');
  db.close();
});

test('поиск: характеристики ищутся так же', async () => {
  const { openDatabase } = await import('../src/store/db.js');
  const { createAttr, listAttrs } = await import('../src/store/materials.js');
  const db = openDatabase(':memory:');
  createAttr(db, { name: 'Ширина', code: 'width', value_type: 'number', unit: 'mm' });
  createAttr(db, { name: 'Высота', code: 'height', value_type: 'number', unit: 'mm' });

  assert.equal(listAttrs(db, { query: 'ширина' }).length, 1, 'строчными');
  assert.equal(listAttrs(db, { query: 'ШИРИНА' }).length, 1, 'заглавными');
  assert.equal(listAttrs(db, { query: 'высот' }).length, 1, 'по части слова');
  assert.equal(listAttrs(db, { query: 'глубина' }).length, 0, 'чего нет — того нет');
  db.close();
});

test('интерфейс: вкладка «Материалы» открывает список материалов', async () => {
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  // Панель материалов активна по умолчанию, характеристики — скрыты
  assert.match(html, /data-mat-tab="items">Материалы</, 'кнопка материалов');
  assert.match(html, /class="mat-pane active" data-mat-pane="items"/, 'панель материалов открыта');
  assert.match(html, /class="mat-pane" data-mat-pane="attrs"/, 'характеристики скрыты');
  // При переходе на вкладку открывается именно список материалов
  assert.match(app, /async function initMaterialsTab\(\)[\s\S]{0,600}switchMatTab\('items'\)/, 'открывается список материалов');
});

test('интерфейс: подсказки поиска называют поля, по которым он идёт', async () => {
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  // В базе материалов ищут и по коду, и по артикулу поставщика: код — свой
  // идентификатор позиции, артикул — из прайса поставщика.
  assert.match(html, /Поиск по наименованию, коду, артикулу или группе/, 'подсказка материалов');
});

// ─── Свежесть данных материала ───
//
// Единицу измерения, цену и название правят в разделе «Материалы». Окно
// спецификации держит справочник в памяти, и без обновления показывало
// прежнюю единицу — «м.п.» вместо «шт».

test('материалы: точечная выборка отдаёт текущие поля', async () => {
  const { openDatabase } = await import('../src/store/db.js');
  const { createItem, listItemsByIds, updateItem } = await import('../src/store/materials.js');
  const db = openDatabase(':memory:');
  const created = createItem(db, { name: 'Вилатерм 10мм', code: 'UPL1', unit: 'mp', price_cents: 800 });
  const id = created.item.id;

  let rows = listItemsByIds(db, [id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].unit, 'mp', 'до правки — м.п.');
  assert.equal(rows[0].price_cents, 800);

  updateItem(db, id, { name: 'Вилатерм 10мм', code: 'UPL1', unit: 'pcs', price_cents: 1200 });
  rows = listItemsByIds(db, [id]);
  assert.equal(rows[0].unit, 'pcs', 'после правки — шт');
  assert.equal(rows[0].price_cents, 1200, 'и новая цена');
  db.close();
});

test('материалы: точечная выборка переживает пустой список и дубли', async () => {
  const { openDatabase } = await import('../src/store/db.js');
  const { createItem, listItemsByIds } = await import('../src/store/materials.js');
  const db = openDatabase(':memory:');
  const a = createItem(db, { name: 'A', code: 'A', unit: 'pcs', price_cents: 100 }).item.id;
  const b = createItem(db, { name: 'B', code: 'B', unit: 'm', price_cents: 200 }).item.id;

  assert.deepEqual(listItemsByIds(db, []), [], 'пустой список — пустой ответ');
  assert.deepEqual(listItemsByIds(db, null), [], 'null — пустой ответ');
  assert.equal(listItemsByIds(db, [a, a, b]).length, 2, 'дубли не размножают строки');
  assert.equal(listItemsByIds(db, [a, 'нет-такого']).length, 1, 'неизвестный id пропускается');
  db.close();
});

test('материалы: в выборке есть поля для подписи строки', async () => {
  const { openDatabase } = await import('../src/store/db.js');
  const { createItem, listItemsByIds } = await import('../src/store/materials.js');
  const db = openDatabase(':memory:');
  const id = createItem(db, { name: 'Клипса створки', code: 'SD11', unit: 'pcs', price_cents: 1100, group_id: 'mg-hardware' }).item.id;
  const [row] = listItemsByIds(db, [id]);
  for (const field of ['id', 'code', 'name', 'unit', 'price_cents', 'group_id', 'group_name', 'unit_name']) {
    assert.ok(field in row, `поле ${field} нужно окну спецификации`);
  }
  assert.equal(row.group_name, 'Фурнитура', 'название группы расшифровано');
  db.close();
});

test('сервер: маршрут точечной выборки материалов', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  assert.match(src, /path === '\/api\/materials\/lookup'/, 'маршрут есть');
  assert.match(src, /mat\.listItemsByIds\(db, ids\)/, 'использует точечную выборку');
  // Список id приходит в query и ограничен, чтобы запрос не разросся
  assert.match(src, /split\(','\)[\s\S]{0,120}slice\(0, 200\)/, 'ограничение на число id');
});

test('интерфейс: окно спецификации обновляет данные материалов', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  // Справочник вынесен в функцию: его перечитывают после правки материала
  assert.match(app, /async function loadSpecMaterials\(\)/, 'загрузка справочника');
  assert.match(app, /async function refreshMaterialsByIds\(ids\)/, 'точечное обновление');
  // Окно берёт материал через materialOf: сначала свежие данные
  assert.match(app, /const materialOf = \(id\) => \(id \? freshMaterials\.get\(id\) : null\)/, 'свежие данные главнее');
  assert.match(app, /refreshShownMaterials\(\)/, 'обновление показанных строк');
  // После сохранения и удаления материала справочник перечитывается
  const saves = app.match(/await loadSpecMaterials\(\);/g) ?? [];
  assert.ok(saves.length >= 3, 'перечитывание после старта, сохранения и удаления: ' + saves.length);
});

test('интерфейс: расхождение единицы и способа расчёта показывается', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  // Материал стал штучным, а считается по длине — количество выйдет дробным
  assert.match(app, /const RULE_KINDS = \{/, 'виды величин у способов расчёта');
  assert.match(app, /spec-unit-warn/, 'класс предупреждения');
  assert.match(app, /Проверьте способ расчёта/, 'текст предупреждения');
  assert.match(css, /\.spec-unit-warn\s*\{/, 'стиль предупреждения');
});

test('сервер: правка материала пересчитывает черновики', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  const at = src.indexOf("const matItemMatch = /^\\/api\\/materials\\/items\\/([^/]+)$/");
  assert.ok(at > 0, 'маршрут материала найден');
  const block = src.slice(at, at + 2200);
  const put = block.indexOf("if (method === 'PUT')");
  assert.ok(put > 0, 'обработчик PUT найден');
  const putBlock = block.slice(put, put + 1200);
  // Единица и цена материала попадают в строки спецификаций — без пересчёта
  // в заказе и в печати осталась бы прежняя единица измерения
  assert.match(putBlock, /recalcDrafts\(db\)/, 'черновики пересчитываются');
  assert.match(putBlock, /recalc/, 'результат возвращается клиенту');
});

test('интерфейс: сохранение материала сообщает о пересчёте', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /пересчитано заказов: \$\{n\}/, 'сообщение о числе заказов');
  assert.match(app, /if \(res\?\.recalc\?\.updated\) loadOrders\(\)/, 'список заказов обновляется');
});

// ─── Спецификации элементов принадлежат системе ───────────────────────
//
// Раньше правило было общим на все системы: материал, добавленный «для всех
// рам», действовал в каждой системе, где встречалась та же марка. Теперь у
// правила есть система: одинаковый набор можно задать по-разному, и правка
// одной системы не меняет расчёт другой.

/** Материал и его привязка к системе — для проверки вывода системы правила. */
function itemInSystem(db, itemId, systemId) {
  db.prepare('INSERT INTO mat_items (id, code, name, is_active) VALUES (?,?,?,1)').run(itemId, itemId, `Материал ${itemId}`);
  db.prepare('INSERT OR IGNORE INTO system_items (system_id, item_id) VALUES (?,?)').run(systemId, itemId);
}

/** Вторая система в базе (по умолчанию там уже есть «ОДА 13/30»). */
function addSystem(db, id, name) {
  db.prepare('INSERT INTO systems (id, name, sorting, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(id, name, 20, new Date().toISOString(), new Date().toISOString());
}

test('система: одно правило в разных системах не конфликтует', () => withDb((db) => {
  addSystem(db, 'sys-b', 'Система Б');
  const base = { elmType: 'Рама', nom: 'n1', materialId: 'mat-1', name: 'Уплотнитель', rule: 'length' };
  const a = createSpecRule(db, { ...base, systemId: 'oda-13-30' });
  const b = createSpecRule(db, { ...base, systemId: 'sys-b' });
  assert.equal(a.systemId, 'oda-13-30');
  assert.equal(b.systemId, 'sys-b');
  assert.notEqual(a.id, b.id, 'это две разные записи');

  assert.equal(listSpecRules(db, { systemId: 'oda-13-30' }).length, 1);
  assert.equal(listSpecRules(db, { systemId: 'sys-b' }).length, 1);

  // В пределах одной системы дубль по-прежнему запрещён: иначе материал
  // посчитался бы дважды.
  assert.throws(
    () => createSpecRule(db, { ...base, systemId: 'sys-b' }),
    /UNIQUE|constraint/i,
  );
}));

test('система: правило без явной системы привязывается к системе элемента', () => withDb((db) => {
  addSystem(db, 'sys-a', 'Система А');
  addSystem(db, 'sys-b', 'Система Б');
  itemInSystem(db, 'nom-a', 'sys-a');
  itemInSystem(db, 'mat-b', 'sys-b');

  // Система марки элемента точнее системы добавляемого материала.
  const byNom = createSpecRule(db, {
    elmType: 'Рама', nom: 'nom-a', materialId: 'mat-b', name: 'X',
  });
  assert.equal(byNom.systemId, 'sys-a', 'по марке элемента');

  // Марки нет — берём систему материала.
  const byMaterial = createSpecRule(db, {
    elmType: 'Рама', nom: null, materialId: 'mat-b', name: 'Y',
  });
  assert.equal(byMaterial.systemId, 'sys-b', 'по материалу');

  // Ничего не привязано — система по умолчанию.
  const fallback = createSpecRule(db, {
    elmType: 'Рама', nom: null, materialId: 'mat-nowhere', name: 'Z',
  });
  assert.equal(fallback.systemId, 'oda-13-30', 'система по умолчанию');
}));

test('система: правило чужой системы не попадает в расчёт', () => withDb((db) => {
  addSystem(db, 'sys-b', 'Система Б');
  const base = { elmType: 'Рама', nom: 'f', materialId: 'm1', name: 'X', rule: 'length', factor: 1 };
  createSpecRule(db, { ...base, materialId: 'm-a', name: 'Только А', systemId: 'oda-13-30' });
  createSpecRule(db, { ...base, materialId: 'm-b', name: 'Только Б', systemId: 'sys-b' });

  const forA = listSpecRulesForOrder(db, null, 'oda-13-30');
  const forB = listSpecRulesForOrder(db, null, 'sys-b');
  assert.deepEqual(forA.map((r) => r.materialId), ['m-a'], 'система А видит только своё');
  assert.deepEqual(forB.map((r) => r.materialId), ['m-b'], 'система Б видит только своё');

  // Без системы (старый вызов) фильтра нет — все правила.
  assert.equal(listSpecRulesForOrder(db, null).length, 2);

  // Та же проверка на уровне отдельного правила.
  assert.equal(specRuleAppliesToSystem({ systemId: 'sys-b' }, 'sys-b'), true);
  assert.equal(specRuleAppliesToSystem({ systemId: 'sys-b' }, 'oda-13-30'), false);
  assert.equal(specRuleAppliesToSystem({ systemId: null }, 'oda-13-30'), true, 'старое правило — везде');
  assert.equal(specRuleAppliesToSystem({ systemId: 'sys-b' }, null), true, 'без контекста — не сужаем');
}));

test('система: старое правило без системы действует везде', () => withDb((db) => {
  addSystem(db, 'sys-b', 'Система Б');
  const base = { elmType: 'Рама', nom: 'f', materialId: 'm1', name: 'X', rule: 'length', factor: 1 };
  const legacy = createSpecRule(db, { ...base, systemId: 'oda-13-30' });
  // Имитируем правило, пережившее миграцию без системы.
  db.prepare('UPDATE spec_rules SET system_id = NULL WHERE id = ?').run(legacy.id);
  const own = createSpecRule(db, { ...base, materialId: 'm-b', systemId: 'sys-b' });

  assert.equal(listSpecRulesForOrder(db, null, 'sys-b').length, 2, 'старое правило видят все');
  assert.equal(listSpecRules(db, { systemId: 'sys-b', includeGlobal: false }).length, 1,
    'для переноса системы берём только её правила');
  assert.equal(listSpecRules(db, { systemId: 'sys-b', includeGlobal: false })[0].id, own.id);
}));

test('миграция: система в правилах спецификаций и уникальность по системе', async () => {
  const { readFileSync } = await import('node:fs');
  const sql = readFileSync(new URL('../src/store/migrations/034_spec_rules_system.sql', import.meta.url), 'utf8');
  assert.match(sql, /ADD COLUMN system_id TEXT REFERENCES systems\(id\) ON DELETE CASCADE/, 'колонка системы');
  // Существующие правила привязываются к системе элемента через system_items,
  // а не остаются «общими».
  assert.match(sql, /UPDATE spec_rules SET system_id = COALESCE\(/, 'привязка существующих правил');
  assert.match(sql, /FROM system_items si WHERE si\.item_id = spec_rules\.nom/, 'по марке элемента');
  // Если материал встречается в нескольких системах, правило дублируется:
  // раньше оно действовало во всех них.
  assert.match(sql, /INSERT INTO spec_rules[\s\S]{0,700}JOIN system_items si ON si\.item_id = COALESCE\(r\.nom, r\.material_id\)/,
    'копии для остальных систем');
  // Уникальность теперь включает систему.
  assert.match(sql, /DROP INDEX IF EXISTS idx_spec_rules_scope/, 'старый индекс убирается');
  // Старый индекс не знает про систему: копия правила для другой системы
  // нарушила бы его. Поэтому он снимается ДО дублирования, иначе миграция
  // падает на базе, где материал встречается в нескольких системах.
  assert.ok(
    sql.indexOf('DROP INDEX IF EXISTS idx_spec_rules_scope') < sql.indexOf('INSERT INTO spec_rules'),
    'старый индекс снимается до копирования правил',
  );
  assert.match(sql, /CREATE UNIQUE INDEX[\s\S]{0,220}idx_spec_rules_system_scope/, 'новый уникальный индекс');
  assert.match(sql, /ON spec_rules \(COALESCE\(system_id, ''\), scope, COALESCE\(order_id, -1\)/, 'ключ включает систему');
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_spec_rules_system/, 'индекс по системе');
});

test('сервер: правила фильтруются системой и создаются в ней', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  // Список — с учётом системы из запроса, а без неё — без фильтра (старый
  // клиент получает правила всех систем, как до появления систем).
  assert.match(
    src,
    /const systemParam = url\.searchParams\.get\('system'\);\s*\n\s*const systemId = systemParam \? resolveSystemId\(db, systemParam\) : null;/,
    'система в GET',
  );
  // Создание — с системой из тела; без неё — система по умолчанию.
  assert.match(src, /const systemId = resolveSystemId\(db, body\.system\) \?\? defaultSystemId\(db\)/, 'система в POST');
  assert.match(src, /store\.createSpecRule\(db, \{ \.\.\.body, scope, orderId, systemId, pos: wantPos \}\)/, 'правило сохраняет систему и сторону');
  // Дубль ищется в пределах своей системы: тот же материал в другой системе —
  // отдельное правило.
  assert.match(src, /\{ elmType: body\.elmType, scope, orderId, systemId \}/, 'дубль в пределах системы');
});

test('интерфейс: правило уходит в базу с системой конструктора', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  // loadSpecRules передаёт систему: иначе в окне одной системы показывались
  // бы правила других.
  assert.match(app, /if \(sys\) qs\.set\('system', sys\)/, 'система в запросе правил');
  // Создание правила — с системой.
  assert.match(app, /system: state\.builder\.systemRef \|\| state\.defaultSystemId \|\| ''/, 'система в теле POST');
  // В интерфейсе видно, что правило действует в своей системе.
  assert.match(app, /Система: «\$\{sysName\}»\./, 'подсказка про систему');
  assert.match(app, /система «\$\{sysName\}»/, 'подпись системы в окне');
});

// ─── Стороны деталей ─────────────────────────────────────────────────
//
// Спецификацию можно привязать к стороне детали: «Рама Лев», «Створка Низ» и
// т.д. Правило без стороны действует на все стороны марки, как раньше.

test('стороны: нормализация и группа со стороной', () => {
  assert.deepEqual(SPEC_SIDES, ['Лев', 'Верх', 'Прав', 'Низ']);
  assert.equal(specSideOf('Лев'), 'Лев');
  assert.equal(specSideOf('ИмпостПрав'), 'Прав', 'штапик на стороне импоста');
  assert.equal(specSideOf('Импост'), '', 'у импоста стороны нет');
  assert.equal(specSideOf(null), '');

  const all = specGroupOf({ elm_type: 'Рама', nom: 'f', groupLabel: 'профиль рамы' });
  assert.equal(all.key, 'Рама|f');
  assert.equal(all.pos, '');
  assert.equal(all.label, 'профиль рамы', 'без стороны — прежняя подпись');

  const left = specGroupOf({ elm_type: 'Рама', nom: 'f', pos: 'Лев' });
  assert.equal(left.key, 'Рама|f|Лев');
  assert.equal(left.label, 'Рама Лев', 'группа называет сторону');
});

test('стороны: правило без стороны действует на все, со стороной — только на неё', () => {
  const rules = [
    { id: 'all', elmType: 'Рама', nom: 'f', pos: null, materialId: 'm-all' },
    { id: 'left', elmType: 'Рама', nom: 'f', pos: 'Лев', materialId: 'm-left' },
  ];
  assert.deepEqual(rulesForElement(rules, 'Рама', 'f', '').map((r) => r.id), ['all'],
    'без стороны — только общее правило');
  assert.deepEqual(rulesForElement(rules, 'Рама', 'f', 'Лев').map((r) => r.id), ['all', 'left'],
    'левая сторона видит и общее, и своё');
  assert.deepEqual(rulesForElement(rules, 'Рама', 'f', 'Верх').map((r) => r.id), ['all']);
  assert.equal(ruleAppliesToSide({ pos: 'Лев' }, 'Лев'), true);
  assert.equal(ruleAppliesToSide({ pos: 'Лев' }, 'Прав'), false);
  assert.equal(ruleAppliesToSide({ pos: null }, 'Прав'), true);
});

test('стороны: материал стороны не задваивается общим правилом', () => {
  // Один и тот же материал заведён и «на все стороны», и отдельно «на левую».
  // Для левой стороны должно считаться правило стороны, а не два сразу.
  const rules = [
    { id: 'all', elmType: 'Рама', nom: 'f', pos: null, materialId: 'seal', name: 'Уплотнитель', unit: 'm', rule: 'count', factor: 1 },
    { id: 'left', elmType: 'Рама', nom: 'f', pos: 'Лев', materialId: 'seal', name: 'Уплотнитель', unit: 'm', rule: 'count', factor: 2 },
  ];
  const els = [
    { elm: 1, elm_type: 'Рама', nom: 'f', pos: 'Лев', label: 'Рама лев', measure: { lenMm: 1000 } },
    { elm: 2, elm_type: 'Рама', nom: 'f', pos: 'Верх', label: 'Рама верх', measure: { lenMm: 1000 } },
  ];
  const lines = buildElementSpecLines({}, els, rules, () => null);
  // Коэффициенты правил разные, поэтому строки складываются по правилу:
  // 2 — левая сторона, 1 — верхняя. Главное, что материал не посчитан
  // дважды на одной детали.
  assert.equal(lines.reduce((a, l) => a + l.qty, 0), 3,
    '2 (левая сторона) + 1 (верхняя), без задвоения');
});

test('стороны: спецификация изделия для стороны не задевает другие стороны', () => {
  const s = { productSpecs: {} };
  setProductSpecRows(s, 'Створка', 's', [
    { id: 'es1', materialId: 'hinge', name: 'Петля', unit: 'pcs', rule: 'count', factor: 1 },
  ], 'Низ');
  const els = [
    { elm: 1, elm_type: 'Створка', nom: 's', pos: 'Низ', label: 'Створка низ', measure: { lenMm: 1000 } },
    { elm: 2, elm_type: 'Створка', nom: 's', pos: 'Верх', label: 'Створка верх', measure: { lenMm: 1000 } },
  ];
  const lines = buildElementSpecLines(s, els, [], () => null);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].qty, 1, 'только нижняя сторона');
  // Общий ключ и ключ стороны сосуществуют.
  assert.equal(productSpecKey('Створка', 's'), 'Створка|s');
  assert.equal(productSpecKey('Створка', 's', 'Низ'), 'Створка|s|Низ');
  assert.equal(productSpecRows(s, 'Створка', 's', 'Низ').length, 1);
  assert.equal(productSpecRows(s, 'Створка', 's', '').length, 0);
});

test('стороны: правило базы со стороной сохраняется и читается', () => {
  withDb((db) => {
    const all = createSpecRule(db, {
      elmType: 'Рама', nom: 'f', materialId: 'm1', name: 'Уплотнитель',
      unit: 'm', rule: 'length', scope: 'all', pos: null,
    });
    const left = createSpecRule(db, {
      elmType: 'Рама', nom: 'f', materialId: 'm2', name: 'Пленка',
      unit: 'm', rule: 'length', scope: 'all', pos: 'Лев',
    });
    assert.equal(all.pos, null, 'без стороны');
    assert.equal(left.pos, 'Лев', 'сторона сохранена');
    // Тот же материал на другой стороне — отдельное правило.
    const right = createSpecRule(db, {
      elmType: 'Рама', nom: 'f', materialId: 'm2', name: 'Пленка',
      unit: 'm', rule: 'length', scope: 'all', pos: 'Прав',
    });
    assert.equal(right.pos, 'Прав');
    // Пустая строка и «ИмпостПрав» нормализуются.
    const norm = updateSpecRule(db, right.id, { pos: 'ИмпостПрав' });
    assert.equal(norm.pos, 'Прав', 'нормализация стороны');
    const cleared = updateSpecRule(db, right.id, { pos: '' });
    assert.equal(cleared.pos, null, 'пусто — все стороны');
    assert.equal(listSpecRules(db, { elmType: 'Рама' }).length, 3, 'все три правила');
  });
});

test('стороны: интерфейс передаёт сторону в правило', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /SPEC_SIDES, specSideOf, ruleAppliesToSide/, 'стороны из движка');
  assert.match(app, /К деталям:/, 'селектор «к каким деталям»');
  assert.match(app, /Все «\$\{baseGroupLabel\}» — все стороны/, 'вариант «все стороны»');
  assert.match(app, /specSides\[target\.elm_type\] = sideSel\.value/, 'выбор стороны запоминается');
  assert.match(app, /pos: specSide \|\| null/, 'сторона уходит на сервер');
  assert.match(app, /addProductSpecRow\(schema, target\.elm_type, target\.nom, rowData, specSide\)/,
    'строка изделия — с ключом стороны');
  // Сторона показывается в подписи охвата правила.
  assert.match(app, /rulePos \? `\$\{target\.elm_type\} \$\{rulePos\}` : baseGroupLabel/, 'подпись со стороной');
});

