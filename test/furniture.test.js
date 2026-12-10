/**
 * Тесты расчёта оконной фурнитуры.
 *
 * Данные взяты из каталога эталона (cat.furns): наборы VAR-00080 «0_FR_П/О»
 * и VAR-00050 «FN_GU K». Это настоящие составы и ограничения, а не выдуманные
 * числа — иначе тесты проверяли бы сами себя.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  FURN_SIDES, FURN_OPEN_TYPES, furnSideName, sideLength,
  setApplies, selectFurnSet, checkOpenTunes,
  furnLimitRanges, checkSashLimits,
  specRowKey, indexRestrictions, restrictionMatches, specRowMultiplicity,
  expandFurnSpec, mergeFurnLines, calcFurniture,
  partSide, partFitsHingeSide,
} from '../src/core/furniture.js';

// ─── Данные каталога ─────────────────────────────────────────────────

const REF = {
  ruchki: 'a78d4e46-1429-11ed-9611-84f1e8809c54',
  ugolPeredacha: 'a3cc21ca-4908-11f1-9473-8ed713128e46',
  privod: '077c0c0c-6ce1-11f1-a36f-a7e21bf0c046',
  nozhnicyPO: 'e04d4cca-490b-11f1-9473-8ed713128e46',
  petliNizhnie: '0ea4d72e-4843-11f1-9473-8ed713128e46',
  udliniteliPetli: 'cc9f91c0-484c-11f1-9473-8ed713128e46',
  udliniteliShirina: '52c95180-4868-11f1-9473-8ed713128e46',
  razgruzhatel: 'ca5a45e8-490c-11f1-9473-8ed713128e46',
  ugolVzlom: '08663302-4786-11f1-9473-8ed713128e46',
  shurup: '48d5299a-0c55-11ed-9611-84f1e8809c54',
  otvetka: '4ec41216-4848-11f1-9473-8ed713128e46',
  plastina: '62d39706-4797-11f1-9473-8ed713128e46',
  ogranichitel: 'f4882d38-4797-11f1-9473-8ed713128e46',
  mikrovents: '73735c90-4797-11f1-9473-8ed713128e46',
  blokirator: '9cbed764-4797-11f1-9473-8ed713128e46',
  mbu: 'fe816ef2-6e71-11f1-a36f-a7e21bf0c046',
  nozhnicyOtkid: '3bad9d78-4796-11ef-9c4f-d89f6adade46',
  podkladka: '5400e428-49e6-11ef-9c4f-d89f6adade46',
};

/** Строка состава в том же виде, что в каталоге. */
function row(elm, nom, quantity, extra = {}) {
  return {
    elm, dop: 0, nom, quantity,
    handle_height_base: 0, fix_ruch: false, handle_height_min: 0, handle_height_max: 0,
    handle_base_filter: 0, coefficient: 0, flap_weight_min: 0, flap_weight_max: 0,
    side: 0, overmeasure: false, is_set_row: 1, is_procedure_row: 0,
    demand: false, contraction: '',
    ...extra,
  };
}

/** Набор «0_FR_П/О» — поворотно-откидной, до 160 кг. Состав сокращён до сути. */
function setPO() {
  return {
    ref: 'd950299e-4909-11f1-9473-8ed713128e46',
    id: 'VAR-00080',
    name: '0_FR_П/О',
    isSet: true,
    openType: 'Поворотно-откидное',
    flapWeightMax: 160,
    sideCount: 0,
    systemRef: 'futuruss',
    systemName: 'Футурусс Дерево 13/30',
    leftRight: false,
    specification: [
      row(11, REF.ruchki, 1),
      row(18, REF.ugolPeredacha, 1),
      row(21, REF.privod, 1, { fix_ruch: true, handle_height_base: -1 }),
      row(13, REF.nozhnicyPO, 1),
      row(12, REF.petliNizhnie, 1),
      row(14, REF.udliniteliPetli, 1),
      row(15, REF.udliniteliShirina, 1),
      // Разгружатель — только для тяжёлых створок
      row(19, REF.razgruzhatel, 1, { flap_weight_min: 131, flap_weight_max: 160 }),
      row(16, REF.ugolVzlom, 1),
      row(16, REF.shurup, 4, { dop: 1 }),
      row(16, REF.otvetka, 1, { dop: 2 }),
      row(16, REF.plastina, 1, { dop: 1 }),
      row(20, REF.ogranichitel, 1, { flap_weight_min: 131, flap_weight_max: 160 }),
      row(20, REF.shurup, 6, { dop: 1 }),
      row(22, REF.mikrovents, 1, { flap_weight_min: 131, flap_weight_max: 160 }),
      row(22, REF.shurup, 2, { dop: 1 }),
      row(23, REF.blokirator, 1, { flap_weight_min: 131, flap_weight_max: 160 }),
      row(23, REF.shurup, 1, { dop: 1 }),
      row(24, REF.mbu, 1),
    ],
    specificationRestrictions: [],
    openTunes: [],
  };
}

/** Набор «FN_GU K» — поворотный, 4 стороны, до 100 кг, с ограничениями по длине. */
function setGU() {
  return {
    ref: 'da212774-4794-11ef-9c4f-d89f6adade46',
    id: 'VAR-00050',
    name: 'FN_GU K',
    isSet: true,
    openType: 'Поворотное',
    flapWeightMax: 100,
    sideCount: 4,
    systemRef: 'gu',
    systemName: 'G-U SCF',
    leftRight: true,
    specification: [
      row(18, REF.nozhnicyOtkid, 1),
      row(19, REF.nozhnicyOtkid, 1),
      row(20, REF.nozhnicyOtkid, 2),
      row(21, REF.nozhnicyOtkid, 4),
      row(22, REF.nozhnicyOtkid, 1),
      row(23, REF.nozhnicyOtkid, 2),
      row(25, REF.podkladka, 1),
      row(26, REF.podkladka, 2),
    ],
    // Настоящие ограничения VAR-00050
    specificationRestrictions: [
      { elm: 18, dop: 0, side: 3, lmin: 480, lmax: 3000, amin: 0, amax: 360, for_direct_profile_only: 0 },
      { elm: 19, dop: 0, side: 3, lmin: 1201, lmax: 3000, amin: 0, amax: 360, for_direct_profile_only: 0 },
      { elm: 18, dop: 0, side: 2, lmin: 320, lmax: 435, amin: 0, amax: 360, for_direct_profile_only: 0 },
      { elm: 19, dop: 0, side: 4, lmin: 320, lmax: 435, amin: 0, amax: 360, for_direct_profile_only: 0 },
      { elm: 20, dop: 0, side: 3, lmin: 0, lmax: 1200, amin: 0, amax: 360, for_direct_profile_only: 0 },
      { elm: 20, dop: 0, side: 4, lmin: 436, lmax: 600, amin: 0, amax: 360, for_direct_profile_only: 0 },
      { elm: 21, dop: 0, side: 3, lmin: 1201, lmax: 3000, amin: 0, amax: 360, for_direct_profile_only: 0 },
      { elm: 21, dop: 0, side: 4, lmin: 436, lmax: 600, amin: 0, amax: 360, for_direct_profile_only: 0 },
      { elm: 22, dop: 0, side: 3, lmin: 0, lmax: 1200, amin: 0, amax: 360, for_direct_profile_only: 0 },
      { elm: 22, dop: 0, side: 4, lmin: 601, lmax: 3000, amin: 0, amax: 360, for_direct_profile_only: 0 },
      { elm: 23, dop: 0, side: 3, lmin: 1201, lmax: 3000, amin: 0, amax: 360, for_direct_profile_only: 0 },
      { elm: 23, dop: 0, side: 4, lmin: 601, lmax: 3000, amin: 0, amax: 360, for_direct_profile_only: 0 },
      { elm: 25, dop: 0, side: 3, lmin: 0, lmax: 1200, amin: 0, amax: 360, for_direct_profile_only: 0 },
      { elm: 25, dop: 0, side: 2, lmin: 436, lmax: 600, amin: 0, amax: 360, for_direct_profile_only: 0 },
      { elm: 26, dop: 0, side: 2, lmin: 436, lmax: 600, amin: 0, amax: 360, for_direct_profile_only: 0 },
      { elm: 26, dop: 0, side: 3, lmin: 1201, lmax: 3000, amin: 0, amax: 360, for_direct_profile_only: 0 },
    ],
    openTunes: [
      { side: 1, lmin: 0, lmax: 0, amin: 0, amax: 0, outline: 5 },
      { side: 2, lmin: 0, lmax: 0, amin: 0, amax: 0, outline: 6 },
      { side: 3, lmin: 0, lmax: 0, amin: 0, amax: 0, outline: 7 },
      { side: 4, lmin: 0, lmax: 0, amin: 0, amax: 0, outline: 8 },
    ],
  };
}

/** Справочник деталей: название, артикул, единица, цена в копейках. */
const CATALOG = {
  [REF.ruchki]: { name: 'Ручки оконные', article: 'FRN000035', unit: 'pcs', priceCents: 2200 },
  [REF.ugolPeredacha]: { name: 'Угловая передача нижняя П/О', article: 'VAR-00079', unit: 'pcs', priceCents: 15000 },
  [REF.privod]: { name: 'Привод в/у П/О D15', article: 'VAR-00085', unit: 'pcs', priceCents: 12000 },
  [REF.nozhnicyPO]: { name: 'Скрытые ножницы П/О', article: 'VAR-00081', unit: 'pcs', priceCents: 9000 },
  [REF.petliNizhnie]: { name: 'Скрытые петли нижние', article: 'VAR-00072', unit: 'pcs', priceCents: 7000 },
  [REF.udliniteliPetli]: { name: 'Удлинители со стороны петель', article: 'VAR-00075', unit: 'pcs', priceCents: 3000 },
  [REF.udliniteliShirina]: { name: 'Удлинители по ширине створки', article: 'VAR-00076', unit: 'pcs', priceCents: 3000 },
  [REF.razgruzhatel]: { name: 'Разгружатель скрытой петли', article: 'VAR-00082', unit: 'pcs', priceCents: 4500 },
  [REF.ugolVzlom]: { name: 'Угловая передача взломостойкая', article: 'NOM-001', unit: 'pcs', priceCents: 5000 },
  [REF.shurup]: { name: 'Шуруп 4,0×40', article: 'NOM-002', unit: 'pcs', priceCents: 100 },
  [REF.otvetka]: { name: 'Ответка в/у', article: 'VAR-00074', unit: 'pcs', priceCents: 2500 },
  [REF.plastina]: { name: 'Соединительная пластина', article: 'NOM-003', unit: 'pcs', priceCents: 800 },
  [REF.ogranichitel]: { name: 'Ограничитель угла открывания', article: 'NOM-004', unit: 'pcs', priceCents: 1200 },
  [REF.mikrovents]: { name: 'Микровентиляция', article: 'NOM-005', unit: 'pcs', priceCents: 3500 },
  [REF.blokirator]: { name: 'Кнопка-блокиратор ручки', article: 'FRNGU000034', unit: 'pcs', priceCents: 900 },
  [REF.mbu]: { name: 'MBU', article: 'VAR-00087', unit: 'pcs', priceCents: 2000 },
  [REF.nozhnicyOtkid]: { name: 'Ножницы откидные', article: 'NOM-006', unit: 'pcs', priceCents: 4000 },
  [REF.podkladka]: { name: 'Подкладка в фур-й паз', article: 'NOM-007', unit: 'pcs', priceCents: 300 },
};

const lookup = (ref) => CATALOG[ref] ?? null;
const qtyOf = (lines, article) => lines.find((l) => l.article === article)?.qty ?? 0;

// ─── Стороны и оси ───────────────────────────────────────────────────

test('фурнитура: стороны меряются по своей оси', () => {
  // Оси доказаны расчётом на эталоне: нечётные стороны меряются шириной,
  // чётные — высотой (см. комментарий к FURN_SIDES и §9 отчёта).
  const dims = { width: 1105, height: 2655 };
  assert.equal(sideLength(1, dims), 1105, 'нижняя — ширина');
  assert.equal(sideLength(2, dims), 2655, 'правая — высота');
  assert.equal(sideLength(3, dims), 1105, 'верхняя — ширина');
  assert.equal(sideLength(4, dims), 2655, 'левая — высота');
  assert.equal(sideLength(9, dims), null, 'неизвестная сторона');
  assert.equal(furnSideName(3), 'Верхняя');
  assert.equal(FURN_SIDES.length, 4);
  assert.ok(FURN_OPEN_TYPES.includes('Поворотно-откидное'));
});

// ─── Подбор набора ───────────────────────────────────────────────────

test('фурнитура: набор отсекается по типу открывания', () => {
  // В каталоге open_type недостоверен (у поворотно-откидного набора стоит
  // «Глухое»), поэтому сверка типа включается только явно.
  assert.equal(setApplies(setPO(), { openType: 'Поворотное' }).ok, true, 'без strictOpenType не отсекаем');
  const v = setApplies(setPO(), { openType: 'Поворотное', strictOpenType: true });
  assert.equal(v.ok, false);
  assert.ok(v.reasons.some((r) => r.includes('тип открывания')), 'объясняет причину');
});

test('фурнитура: набор отсекается по весу створки', () => {
  const v = setApplies(setPO(), { openType: 'Поворотно-откидное', weight: 170 });
  assert.equal(v.ok, false, '160 кг — предел, 170 не проходит');
  assert.ok(v.reasons.some((r) => r.includes('170')));
  assert.equal(setApplies(setPO(), { openType: 'Поворотно-откидное', weight: 160 }).ok, true, 'на пределе проходит');
});

test('фурнитура: папка каталога не считается набором', () => {
  const v = setApplies({ isSet: false, name: 'G-U SCF' }, {});
  assert.equal(v.ok, false);
  assert.ok(v.reasons.some((r) => r.includes('папка')));
});

test('фурнитура: набор отсекается по системе профилей', () => {
  assert.equal(setApplies(setPO(), { systemRef: 'gu' }).ok, false, 'чужая система');
  assert.equal(setApplies(setPO(), { systemRef: 'futuruss' }).ok, true, 'своя система');
  assert.equal(setApplies(setPO(), {}).ok, true, 'система не задана — не отсекаем');
});

test('фурнитура: из подходящих берётся наименее избыточный', () => {
  const light = { ...setPO(), ref: 'light', name: 'до 100', flapWeightMax: 100 };
  const heavy = { ...setPO(), ref: 'heavy', name: 'до 160', flapWeightMax: 160 };
  const huge = { ...setPO(), ref: 'huge', name: 'до 200', flapWeightMax: 200 };

  const for80 = selectFurnSet([huge, heavy, light], { openType: 'Поворотно-откидное', weight: 80 });
  assert.equal(for80.set.ref, 'light', 'для 80 кг — самый лёгкий подходящий');
  assert.equal(for80.candidates.length, 3);

  const for140 = selectFurnSet([huge, heavy, light], { openType: 'Поворотно-откидное', weight: 140 });
  assert.equal(for140.set.ref, 'heavy', 'для 140 кг — «до 160»');

  const for190 = selectFurnSet([huge, heavy, light], { openType: 'Поворотно-откидное', weight: 190 });
  assert.equal(for190.set.ref, 'huge');
});

test('фурнитура: если ничего не подошло — объясняет, почему', () => {
  const res = selectFurnSet([setPO()], { openType: 'Раздвижное', strictOpenType: true });
  assert.equal(res.set, null);
  assert.equal(res.rejected.length, 1);
  assert.ok(res.rejected[0].reasons.length > 0);
});

// ─── Ограничения открывания ──────────────────────────────────────────

test('фурнитура: нулевые границы означают «без ограничения»', () => {
  const tunes = setGU().openTunes;
  const res = checkOpenTunes(tunes, { width: 1105, height: 2655 });
  assert.equal(res.ok, true);
  assert.equal(res.problems.length, 0);
});

test('фурнитура: открывание вне допустимой длины отклоняется', () => {
  // Сторона 3 меряется шириной, поэтому ширину и делаем вне диапазона
  const tunes = [{ side: 3, lmin: 500, lmax: 1200, amin: 0, amax: 90 }];
  const res = checkOpenTunes(tunes, { width: 2655, height: 1105 });
  assert.equal(res.ok, false);
  assert.ok(res.problems[0].reason.includes('Верхняя'), 'называет сторону');
  assert.ok(res.problems[0].reason.includes('2655'), 'называет длину');
});

test('фурнитура: арочный профиль отсекает часть ограничений', () => {
  const tunes = [{ side: 3, lmin: 0, lmax: 3000, amin: 0, amax: 90, outline: 0 }];
  assert.equal(checkOpenTunes(tunes, { width: 1105, height: 2000 }).ok, true, 'прямой профиль');
  assert.equal(checkOpenTunes(tunes, { width: 1105, height: 2000 }, { arched: true }).ok, false, 'арочный');
});

// ─── Применимость строк состава ──────────────────────────────────────

test('фурнитура: строка без ограничений применяется всегда', () => {
  const index = indexRestrictions([]);
  assert.equal(specRowMultiplicity(row(11, REF.ruchki, 1), index, { width: 1105, height: 2655 }), 1);
});

test('фурнитура: ограничение по длине отбирает вариант передачи', () => {
  const index = indexRestrictions(setGU().specificationRestrictions);

  // Слот 19 ограничен стороной 3 (верхняя = ширина), диапазон 1201…3000
  const wide = { width: 2655, height: 1105 };
  assert.equal(specRowMultiplicity(row(19, REF.nozhnicyOtkid, 1), index, wide) >= 1, true, 'слот 19 подходит');

  // Ширина 400 не попадает в 1201…3000
  const narrow = { width: 400, height: 900 };
  assert.equal(specRowMultiplicity(row(19, REF.nozhnicyOtkid, 1), index, narrow), 0, 'слот 19 не подходит');
});

test('фурнитура: ограничение по весу отсекает детали для тяжёлых створок', () => {
  const index = indexRestrictions([]);
  const heavy = row(19, REF.razgruzhatel, 1, { flap_weight_min: 131, flap_weight_max: 160 });
  assert.equal(specRowMultiplicity(heavy, index, { width: 1105, height: 2655 }, { weight: 140 }), 1, 'тяжёлая — нужен');
  assert.equal(specRowMultiplicity(heavy, index, { width: 1105, height: 2655 }, { weight: 80 }), 0, 'лёгкая — не нужен');
  assert.equal(specRowMultiplicity(heavy, index, { width: 1105, height: 2655 }, { weight: 131 }), 1, 'на нижней границе');
  assert.equal(specRowMultiplicity(heavy, index, { width: 1105, height: 2655 }, { weight: 161 }), 0, 'выше верхней');
});

test('фурнитура: арочный профиль отсекает детали только для прямого', () => {
  const r = { elm: 5, dop: 0, side: 3, lmin: 0, lmax: 3000, for_direct_profile_only: 1 };
  const dims = { width: 1105, height: 2000 };
  assert.equal(restrictionMatches(r, dims), true, 'прямой профиль');
  assert.equal(restrictionMatches(r, dims, { arched: true }), false, 'арочный');
});

test('фурнитура: количество по нескольким сторонам зависит от политики', () => {
  const index = indexRestrictions([
    { elm: 23, dop: 0, side: 3, lmin: 1201, lmax: 3000 },
    { elm: 23, dop: 0, side: 4, lmin: 601, lmax: 3000 },
  ]);
  // side 3 (ширина) 1201…3000 и side 4 (высота) 601…3000 — попадают обе
  const dims = { width: 2655, height: 2655 };
  assert.equal(specRowMultiplicity(row(23, REF.nozhnicyOtkid, 2), index, dims), 2, 'по сторонам — две установки');
  assert.equal(specRowMultiplicity(row(23, REF.nozhnicyOtkid, 2), index, dims, { multiSide: 'once' }), 1, 'одна установка');
});

test('фурнитура: два ограничения на одну сторону не удваивают установку', () => {
  const index = indexRestrictions([
    { elm: 18, dop: 0, side: 3, lmin: 0, lmax: 3000 },
    { elm: 18, dop: 0, side: 3, lmin: 500, lmax: 3000 },
  ]);
  assert.equal(specRowMultiplicity(row(18, REF.nozhnicyOtkid, 1), index, { width: 1105, height: 2655 }), 1);
});

// ─── Разворот состава ────────────────────────────────────────────────

test('фурнитура: состав набора разворачивается в спецификацию', () => {
  const set = setPO();
  const res = expandFurnSpec({
    set, spec: set.specification, restrictions: [], lookup,
    dims: { width: 1105, height: 2655 }, weight: 140,
  });
  assert.equal(res.problems.length, 0);
  assert.equal(res.lines.length, 16, 'шестнадцать разных артикулов');
  // Шурупы приходят из трёх мест набора и сворачиваются в одну строку
  assert.equal(qtyOf(res.lines, 'NOM-002'), 13, '4 + 6 + 2 + 1 шурупов');
  assert.equal(qtyOf(res.lines, 'FRN000035'), 1, 'ручка одна');
  assert.equal(qtyOf(res.lines, 'VAR-00082'), 1, 'разгружатель для 140 кг');
});

test('фурнитура: для лёгкой створки детали усиления не берутся', () => {
  const set = setPO();
  const res = expandFurnSpec({
    set, spec: set.specification, restrictions: [], lookup,
    dims: { width: 1105, height: 2655 }, weight: 80,
  });
  assert.equal(qtyOf(res.lines, 'VAR-00082'), 0, 'разгружателя нет');
  assert.equal(qtyOf(res.lines, 'NOM-004'), 0, 'ограничителя нет');
  assert.equal(qtyOf(res.lines, 'NOM-005'), 0, 'микровентиляции нет');
  assert.equal(qtyOf(res.lines, 'FRNGU000034'), 0, 'блокиратора нет');
  assert.equal(qtyOf(res.lines, 'NOM-002'), 4, 'только базовые шурупы');
  assert.equal(res.lines.length, 12, 'меньше позиций, чем для тяжёлой');
});

test('фурнитура: вложенный набор разворачивается рекурсивно', () => {
  const ruchkiSet = {
    ref: REF.ruchki, name: 'Ручки оконные', isSet: true,
    specification: [row(1, 'handle-1', 1), row(2, 'handle-2', 1)],
    specificationRestrictions: [],
  };
  const parent = {
    ref: 'parent', name: 'Основной набор', isSet: true,
    specification: [row(1, REF.ruchki, 1), row(2, REF.mbu, 2)],
    specificationRestrictions: [],
  };
  const nested = new Map([[REF.ruchki, {
    set: ruchkiSet, spec: ruchkiSet.specification, restrictions: [],
  }]]);
  const catalog = {
    ...CATALOG,
    'handle-1': { name: 'Ручка левая', article: 'H-1', unit: 'pcs', priceCents: 1000 },
    'handle-2': { name: 'Ручка правая', article: 'H-2', unit: 'pcs', priceCents: 1000 },
  };
  const res = expandFurnSpec({
    set: parent, spec: parent.specification, restrictions: [],
    nested, lookup: (ref) => catalog[ref] ?? null,
    dims: { width: 1105, height: 2655 },
  });
  assert.equal(qtyOf(res.lines, 'H-1'), 1, 'деталь из вложенного набора');
  assert.equal(qtyOf(res.lines, 'H-2'), 1);
  assert.equal(qtyOf(res.lines, 'VAR-00087'), 2, 'своя деталь родителя');
  assert.deepEqual(res.usedSets.sort(), ['parent', REF.ruchki].sort(), 'оба набора отмечены использованными');
});

test('фурнитура: длинномерная деталь считается по длине с коэффициентом', () => {
  const set = {
    ref: 's', name: 'Набор', isSet: true,
    specification: [row(1, 'upor', 1, { coefficient: 2, side: 3 })],
    specificationRestrictions: [],
  };
  const res = expandFurnSpec({
    set, spec: set.specification, restrictions: [],
    lookup: () => ({ name: 'Упор', article: 'U-1', unit: 'm', priceCents: 5000 }),
    dims: { width: 1105, height: 2655 },
  });
  // 1 × 2 × 1,105 м = 2,21 м (side 3 меряется шириной)
  assert.equal(qtyOf(res.lines, 'U-1'), 2.21);
});

test('фурнитура: свёртка одинаковых артикулов сохраняет источник', () => {
  const lines = mergeFurnLines([
    { ref: 'a', name: 'Шуруп', article: 'A', unit: 'pcs', qty: 4, unitPrice: 100, source: 'Набор 1' },
    { ref: 'a', name: 'Шуруп', article: 'A', unit: 'pcs', qty: 6, unitPrice: 100, source: 'Набор 2' },
  ]);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].qty, 10);
  assert.equal(lines[0].sum, 1000, 'сумма в копейках');
  assert.ok(lines[0].note.includes('Набор 1') && lines[0].note.includes('Набор 2'));
  assert.equal(lines[0].kind, 'furniture');
});

// ─── Полный расчёт ───────────────────────────────────────────────────

test('фурнитура: полный расчёт подбирает набор и считает состав', () => {
  const res = calcFurniture({
    sets: [setPO()],
    lookup,
    params: { openType: 'Поворотно-откидное', weight: 140, systemRef: 'futuruss' },
    dims: { width: 1105, height: 2655 },
  });
  assert.ok(res.set, 'набор найден');
  assert.equal(res.set.id, 'VAR-00080');
  assert.equal(res.problems.length, 0);
  const total = res.lines.reduce((s, l) => s + l.sum, 0);
  assert.ok(total > 0, 'сумма посчитана: ' + (total / 100).toFixed(2) + ' ₽');
  assert.ok(res.lines.every((l) => l.kind === 'furniture'));
});

test('фурнитура: полный расчёт без подходящего набора не падает', () => {
  const res = calcFurniture({
    sets: [setPO()],
    params: { openType: 'Раздвижное', strictOpenType: true },
    dims: { width: 1105, height: 2655 },
  });
  assert.equal(res.set, null);
  assert.equal(res.lines.length, 0);
  assert.equal(res.problems[0].code, 'no-set');
});

test('фурнитура: полный расчёт на наборе с ограничениями по длине', () => {
  const res = calcFurniture({
    sets: [setGU()],
    lookup,
    params: { openType: 'Поворотное', weight: 60, systemRef: 'gu', sideCount: 4 },
    dims: { width: 1105, height: 2655 },
    opts: { multiSide: 'per-side' },
  });
  assert.ok(res.set);
  assert.equal(res.set.id, 'VAR-00050');
  assert.ok(res.lines.length > 0, 'состав не пуст');
  // Ножницы откидные набираются только по подходящим слотам
  const nozhnicy = qtyOf(res.lines, 'NOM-006');
  assert.ok(nozhnicy > 0, 'ножницы есть: ' + nozhnicy);
  assert.ok(nozhnicy <= 11, 'не больше, чем слотов в наборе: ' + nozhnicy);
});

test('фурнитура: политика сторон меняет итог, но не ломает расчёт', () => {
  const base = {
    sets: [setGU()], lookup,
    params: { openType: 'Поворотное', weight: 60 },
    dims: { width: 1105, height: 2655 },
  };
  const perSide = calcFurniture({ ...base, opts: { multiSide: 'per-side' } });
  const once = calcFurniture({ ...base, opts: { multiSide: 'once' } });
  const q1 = qtyOf(perSide.lines, 'NOM-006');
  const q2 = qtyOf(once.lines, 'NOM-006');
  assert.ok(q1 >= q2, 'по сторонам не меньше, чем один раз: ' + q1 + ' ≥ ' + q2);
});

test('фурнитура: количество округляется до тысячных', () => {
  const set = {
    ref: 's', name: 'Набор', isSet: true,
    specification: [row(1, 'x', 1, { coefficient: 0.333, side: 3 })],
    specificationRestrictions: [],
  };
  const res = expandFurnSpec({
    set, spec: set.specification, restrictions: [],
    lookup: () => ({ name: 'X', article: 'X', unit: 'm', priceCents: 100 }),
    dims: { width: 2655, height: 1000 },
  });
  assert.equal(res.lines[0].qty, 0.884, '0,333 × 2,655 = 0,884 (округлено)');
});

test('фурнитура: строки-спутники следуют за основной деталью', () => {
  // Шурупы крепления разгружателя заведены отдельной строкой (dop > 0) и
  // своего ограничения по весу не имеют. Ставить их без самого разгружателя
  // нельзя — иначе в спецификации лёгкой створки появятся лишние шурупы.
  const set = {
    ref: 's', name: 'Набор', isSet: true,
    specification: [
      row(1, 'base', 1),
      row(2, 'gated', 1, { flap_weight_min: 131, flap_weight_max: 160 }),
      row(2, 'screw', 6, { dop: 1 }),   // спутник разгружателя
      row(3, 'plain', 1),
      row(3, 'plain-screw', 2, { dop: 1 }),
    ],
    specificationRestrictions: [],
  };
  const catalog = {
    base: { name: 'Основа', article: 'B', unit: 'pcs', priceCents: 100 },
    gated: { name: 'Разгружатель', article: 'G', unit: 'pcs', priceCents: 100 },
    screw: { name: 'Шуруп', article: 'S', unit: 'pcs', priceCents: 10 },
    plain: { name: 'Обычная', article: 'P', unit: 'pcs', priceCents: 100 },
    'plain-screw': { name: 'Шуруп обычный', article: 'PS', unit: 'pcs', priceCents: 10 },
  };
  const lk = (ref) => catalog[ref] ?? null;

  const heavy = expandFurnSpec({
    set, spec: set.specification, restrictions: [], lookup: lk,
    dims: { width: 1000, height: 2000 }, weight: 140,
  });
  assert.equal(qtyOf(heavy.lines, 'G'), 1, 'тяжёлая — разгружатель есть');
  assert.equal(qtyOf(heavy.lines, 'S'), 6, 'и шурупы к нему тоже');

  const light = expandFurnSpec({
    set, spec: set.specification, restrictions: [], lookup: lk,
    dims: { width: 1000, height: 2000 }, weight: 80,
  });
  assert.equal(qtyOf(light.lines, 'G'), 0, 'лёгкая — разгружателя нет');
  assert.equal(qtyOf(light.lines, 'S'), 0, 'и шурупов к нему тоже нет');
  // Спутник обычной детали без ограничения по весу остаётся
  assert.equal(qtyOf(light.lines, 'PS'), 2, 'спутник обычной детали на месте');
});

test('фурнитура: поля читаются и в snake_case, и в camelCase', async () => {
  const { pickField, rowPassesWeight } = await import('../src/core/furniture.js');
  assert.equal(pickField({ flap_weight_max: 160 }, 'flapWeightMax', 'flap_weight_max'), 160, 'snake');
  assert.equal(pickField({ flapWeightMax: 100 }, 'flapWeightMax', 'flap_weight_max'), 100, 'camel');
  assert.equal(pickField({ flapWeightMax: 100, flap_weight_max: 160 }, 'flapWeightMax', 'flap_weight_max'), 100, 'camel главнее');
  assert.equal(pickField({}, 'a', 'b', 'fallback'), 'fallback', 'значение по умолчанию');
  assert.equal(pickField(null, 'a', 'b', 0), 0, 'null безопасен');

  // Отбор по весу понимает оба стиля — иначе загрузка из БД молча давала бы нули
  assert.equal(rowPassesWeight({ flap_weight_min: 131 }, 140), true);
  assert.equal(rowPassesWeight({ flap_weight_min: 131 }, 80), false);
  assert.equal(rowPassesWeight({ flapWeightMin: 131 }, 80), false);
  assert.equal(rowPassesWeight({}, 80), true, 'без ограничения — проходит');
});

test('фурнитура: набор из БД в snake_case считается так же', () => {
  // Загрузка из таблиц отдаёт snake_case: движок обязан понимать оба стиля,
  // иначе расчёт из интерфейса и из базы дадут разные результаты.
  const snakeSet = {
    ref: 'db-set', name: 'Из базы', is_set: 1,
    open_type: 'Поворотное', flap_weight_max: 100, side_count: 4,
    system_ref: 'gu', left_right: 1, is_sliding: 0,
    specification: [
      { elm: 1, dop: 0, nom: 'part', quantity: 2 },
      { elm: 2, dop: 0, nom: 'part', quantity: 3, flap_weight_min: 131 },
    ],
    specification_restrictions: [],
    open_tunes: [],
  };
  const res = calcFurniture({
    sets: [snakeSet],
    lookup: () => ({ name: 'Деталь', article: 'D', unit: 'pcs', priceCents: 100 }),
    params: { openType: 'Поворотное', weight: 60, systemRef: 'gu' },
    dims: { width: 1000, height: 2000 },
  });
  assert.ok(res.set, 'набор подобрался из snake_case');
  assert.equal(res.lines.length, 1, 'одна строка');
  assert.equal(res.lines[0].qty, 2, 'деталь для тяжёлых створок отсечена по весу');
});

test('фурнитура: оси сторон сверены с эталоном на створке 882×1133', () => {
  // Эталон: изделие «Окно со створкой» 1000×1720, набор FN_GU DK,
  // створка 882×1133. После пересчёта эталон выбрал конкретные варианты
  // деталей — по ним и восстановлено, какая ось у какой стороны.
  const dims = { width: 882, height: 1133 };

  // side 1, диапазон 751…1000 → эталон взял планку ножниц 751-1000
  assert.equal(sideLength(1, dims), 882, 'сторона 1 — ширина');
  assert.ok(sideLength(1, dims) >= 751 && sideLength(1, dims) <= 1000);

  // side 3, диапазон 651…1060 → эталон взял запор 530/2
  assert.equal(sideLength(3, dims), 882, 'сторона 3 — тоже ширина');
  assert.ok(sideLength(3, dims) >= 651 && sideLength(3, dims) <= 1060);

  // side 2, диапазон 1101…1350 → эталон взял запор 740/2
  assert.equal(sideLength(2, dims), 1133, 'сторона 2 — высота');
  assert.ok(sideLength(2, dims) >= 1101 && sideLength(2, dims) <= 1350);

  // side 4, диапазон 751…3000 → эталон взял микролифт
  assert.equal(sideLength(4, dims), 1133, 'сторона 4 — тоже высота');
  assert.ok(sideLength(4, dims) >= 751 && sideLength(4, dims) <= 3000);

  // Обратное прочтение дало бы 2 попадания из 5 — фиксируем, что оно неверно
  assert.notEqual(sideLength(1, dims), 1133, 'сторона 1 НЕ меряется высотой');
  assert.notEqual(sideLength(2, dims), 882, 'сторона 2 НЕ меряется шириной');
});

test('фурнитура: open_type каталога недостоверен и не отсекает наборы', () => {
  // У VAR-00080 «0_FR_П/О» (поворотно-откидной по названию) в каталоге
  // записано open_type = «Глухое», и так у 65 из 78 наборов. Если бы отбор
  // шёл по этому полю, подходящие наборы отбрасывались бы молча.
  const po = setPO();
  delete po.openType;          // убираем camelCase, чтобы читалось поле каталога
  po.open_type = 'Глухое';
  assert.equal(setApplies(po, { openType: 'Поворотно-откидное' }).ok, true, 'по умолчанию не сверяем');
  assert.equal(setApplies(po, { openType: 'Поворотно-откидное', strictOpenType: true }).ok, false, 'явная сверка работает');
});

// ─── Сторона петель ──────────────────────────────────────────────────

test('фурнитура: сторона детали читается из названия', () => {
  assert.equal(partSide('Опора нижняя UNI JET SCF левая, для дерева'), 'left');
  assert.equal(partSide('Опора нижняя UNI JET SCF правая, для дерева'), 'right');
  assert.equal(partSide('Створная часть скрытой нижней петли, левые 9мм'), 'left');
  assert.equal(partSide('Створная часть скрытой нижней петли, правые 9мм'), 'right');
  assert.equal(partSide('Петля верхняя UNI-JET SCF для дерева NL9, 750-1400, левая'), 'left');
  // Непарные детали
  assert.equal(partSide('Шуруп 4,0x40 мм MAXBAR'), null);
  assert.equal(partSide('Планка стопорная Se20x8 с функцией откидывания'), null);
  assert.equal(partSide(''), null);
  assert.equal(partSide(null), null);
  // «Правое» как направление открывания в названии детали не встречается,
  // но и не должно ложно срабатывать на слово «правая» внутри другого слова
  assert.equal(partSide('Правобережная'), null, 'не ловим подстроку внутри слова');
});

test('фурнитура: непарные детали проходят при любой стороне петель', () => {
  const screw = 'Шуруп 4,0x40 мм MAXBAR';
  assert.equal(partFitsHingeSide(screw, 'left'), true);
  assert.equal(partFitsHingeSide(screw, 'right'), true);
  assert.equal(partFitsHingeSide(screw, null), true);

  assert.equal(partFitsHingeSide('Опора нижняя левая', 'left'), true);
  assert.equal(partFitsHingeSide('Опора нижняя левая', 'right'), false);
  assert.equal(partFitsHingeSide('Опора нижняя правая', 'right'), true);
  assert.equal(partFitsHingeSide('Опора нижняя правая', 'left'), false);

  // Сторона не задана — не фильтруем вовсе
  assert.equal(partFitsHingeSide('Опора нижняя левая', null), true);
  assert.equal(partFitsHingeSide('Опора нижняя правая', null), true);
});

test('фурнитура: фильтр по стороне петель убирает вторую деталь пары', () => {
  // Пара «левая/правая» в одном наборе: без фильтра в спецификацию попадут обе
  const set = {
    ref: 's', name: 'Петли', isSet: true,
    specification: [row(1, 'left-hinge', 1), row(2, 'right-hinge', 1), row(3, 'screw', 4)],
    specificationRestrictions: [],
  };
  const catalog = {
    'left-hinge': { name: 'Опора нижняя UNI JET SCF левая', article: 'L', unit: 'pcs', priceCents: 1000 },
    'right-hinge': { name: 'Опора нижняя UNI JET SCF правая', article: 'R', unit: 'pcs', priceCents: 1000 },
    screw: { name: 'Шуруп 4,0x40', article: 'S', unit: 'pcs', priceCents: 10 },
  };
  const lk = (ref) => catalog[ref] ?? null;

  const right = expandFurnSpec({
    set, spec: set.specification, restrictions: [], lookup: lk,
    dims: { width: 900, height: 1200 }, opts: { hingeSide: 'right' },
  });
  assert.equal(qtyOf(right.lines, 'R'), 1, 'правая деталь на месте');
  assert.equal(qtyOf(right.lines, 'L'), 0, 'левая отброшена');
  assert.equal(qtyOf(right.lines, 'S'), 4, 'непарная деталь осталась');

  const left = expandFurnSpec({
    set, spec: set.specification, restrictions: [], lookup: lk,
    dims: { width: 900, height: 1200 }, opts: { hingeSide: 'left' },
  });
  assert.equal(qtyOf(left.lines, 'L'), 1, 'левая деталь на месте');
  assert.equal(qtyOf(left.lines, 'R'), 0, 'правая отброшена');

  // Без указания стороны остаются обе — так видно, что фильтр не задан
  const both = expandFurnSpec({
    set, spec: set.specification, restrictions: [], lookup: lk,
    dims: { width: 900, height: 1200 },
  });
  assert.equal(both.lines.length, 3, 'без стороны обе детали пары');
});

// ─── Допуски створки: диапазоны по осям и проверка ────────────────────
//
// open_tunes задаёт диапазон для каждой из четырёх сторон: нижняя и верхняя
// меряются шириной, правая и левая — высотой. Пользователю важны две
// величины, поэтому стороны одного направления сводим в один диапазон.

const TUNES = [
  { side: 1, lmin: 420, lmax: 1400 },
  { side: 2, lmin: 480, lmax: 2800 },
  { side: 3, lmin: 420, lmax: 1400 },
  { side: 4, lmin: 480, lmax: 2800 },
];

test('допуски: стороны сводятся в диапазоны по осям', () => {
  const r = furnLimitRanges(TUNES);
  assert.equal(r.width.min, 420, 'ширина от');
  assert.equal(r.width.max, 1400, 'ширина до');
  assert.equal(r.height.min, 480, 'высота от');
  assert.equal(r.height.max, 2800, 'высота до');
});

test('допуски: без ограничений max = Infinity', () => {
  const r = furnLimitRanges([]);
  assert.equal(r.width.max, Infinity);
  assert.equal(r.height.max, Infinity);
  assert.equal(r.width.min, 0);
});

test('допуски: сторона с нулевыми границами не нормируется', () => {
  // «Без фурнитуры» в каталоге записан как 0…10000: это не предел
  const r = furnLimitRanges([
    { side: 1, lmin: 0, lmax: 10000 },
    { side: 2, lmin: 0, lmax: 10000 },
    { side: 3, lmin: 0, lmax: 10000 },
    { side: 4, lmin: 0, lmax: 10000 },
  ]);
  // 10000 — это верхняя граница, она участвует; минимум 0 — нет
  assert.equal(r.width.min, 0);
  assert.equal(r.width.max, 10000);
});

test('допуски: противоречивые стороны дают пустой диапазон', () => {
  // Такого в каталоге нет, но если появится — проверка должна сработать
  const r = furnLimitRanges([
    { side: 1, lmin: 500, lmax: 1000 },
    { side: 3, lmin: 1500, lmax: 2000 },
  ]);
  assert.ok(r.width.min > r.width.max, 'пересечение пусто');
});

test('допуски: створка в норме — ошибок нет', () => {
  const r = checkSashLimits({ width: 900, height: 1500, weight: 50, tunes: TUNES, maxWeight: 100 });
  assert.equal(r.ok, true);
  assert.equal(r.problems.length, 0);
});

test('допуски: превышена ширина — свой код и сообщение', () => {
  const r = checkSashLimits({ width: 1600, height: 1500, tunes: TUNES });
  assert.equal(r.ok, false);
  const p = r.problems.find((x) => x.code === 'furn_width_exceeded');
  assert.ok(p, 'код превышения ширины');
  assert.match(p.message, /Превышена ширина створки/);
  assert.match(p.message, /1600/);
  assert.match(p.message, /1400/);
  assert.equal(r.problems.filter((x) => x.code === 'furn_height_exceeded').length, 0,
    'высота в норме — про неё молчим');
});

test('допуски: превышена высота — свой код и сообщение', () => {
  const r = checkSashLimits({ width: 900, height: 3000, tunes: TUNES });
  const p = r.problems.find((x) => x.code === 'furn_height_exceeded');
  assert.ok(p, 'код превышения высоты');
  assert.match(p.message, /Превышена высота створки/);
  assert.equal(r.problems.filter((x) => x.code === 'furn_width_exceeded').length, 0);
});

test('допуски: превышен вес — свой код и сообщение', () => {
  const r = checkSashLimits({ width: 900, height: 1500, weight: 120, tunes: TUNES, maxWeight: 100 });
  const p = r.problems.find((x) => x.code === 'furn_weight_exceeded');
  assert.ok(p, 'код превышения веса');
  assert.match(p.message, /Превышен допустимый вес створки/);
  assert.match(p.message, /120/);
  assert.match(p.message, /100/);
});

test('допуски: вес ровно на пределе — не ошибка', () => {
  const r = checkSashLimits({ width: 900, height: 1500, weight: 100, tunes: TUNES, maxWeight: 100 });
  assert.equal(r.problems.filter((x) => x.code === 'furn_weight_exceeded').length, 0);
});

test('допуски: неизвестный вес — не превышение', () => {
  const r = checkSashLimits({ width: 900, height: 1500, weight: null, tunes: TUNES, maxWeight: 100 });
  assert.equal(r.problems.filter((x) => x.code === 'furn_weight_exceeded').length, 0);
});

test('допуски: неизвестный размер не проверяется', () => {
  const r = checkSashLimits({ width: 0, height: 1500, tunes: TUNES });
  assert.equal(r.problems.filter((x) => x.code === 'furn_width_exceeded').length, 0);
});

test('допуски: в сообщении видно название фурнитуры', () => {
  const r = checkSashLimits({
    width: 1600, height: 1500, tunes: TUNES, presetName: 'G-U П/О. рег. h ручки',
  });
  assert.match(r.problems[0].message, /G-U П\/О\. рег\. h ручки/);
});

test('допуски: створка уже минимума — свой код', () => {
  const r = checkSashLimits({ width: 300, height: 1500, tunes: TUNES });
  const p = r.problems.find((x) => x.code === 'furn_width_too_small');
  assert.ok(p, 'код недостаточной ширины');
  assert.match(p.message, /Недостаточная ширина створки/);
});

test('допуски: обе оси сразу — два сообщения', () => {
  const r = checkSashLimits({ width: 1600, height: 3000, tunes: TUNES });
  const codes = r.problems.map((x) => x.code).sort();
  assert.deepEqual(codes, ['furn_height_exceeded', 'furn_width_exceeded']);
});
