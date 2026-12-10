import test from 'node:test';
import assert from 'node:assert/strict';
import { computeGeometry, splitEvenly, validateProfileSystem } from '../src/core/geometry.js';
import { buildSpecification, pickHardware, pickExplicitHardware, estimateSashWeight } from '../src/core/specification.js';
import { fromCents } from '../src/core/money.js';

const SYSTEM = {
  id: 'demo-70',
  frameWidth: 70,
  sashWidth: 70,
  mullionWidth: 82,
  beadWidth: 20,
  frameRebate: 20,
  sashRebate: 20,
  gap: 2,
  minWidth: 400,
  minHeight: 400,
  maxSashWeight: 130,
};

const CATALOG = {
  profiles: {
    frame: { id: 'frame', name: 'Профиль рамы 70', article: 'P-FRAME', pricePerMeter: 45000, weightPerMeter: 1.4 },
    sash: { id: 'sash', name: 'Профиль створки 70', article: 'P-SASH', pricePerMeter: 52000, weightPerMeter: 1.5 },
    mullion: { id: 'mullion', name: 'Импост 82', article: 'P-MUL', pricePerMeter: 58000, weightPerMeter: 1.7 },
    bead: { id: 'bead', name: 'Штапик 20', article: 'P-BEAD', pricePerMeter: 22000, weightPerMeter: 0.6 },
  },
  hardware: {
    std: { id: 'std', name: 'Комплект фурнитуры стандарт', article: 'H-STD', pricePerItem: 180000, maxSashWidth: 900, maxSashHeight: 1400, maxSashWeight: 80 },
    big: { id: 'big', name: 'Комплект фурнитуры усиленный', article: 'H-BIG', pricePerItem: 290000, maxSashWidth: 1200, maxSashHeight: 2200, maxSashWeight: 130 },
    xl: { id: 'xl', name: 'Комплект фурнитуры широкий', article: 'H-XL', pricePerItem: 340000, maxSashWidth: 1400, maxSashHeight: 2400, maxSashWeight: 140 },
  },
  glazing: {
    'std-2': { id: 'std-2', name: 'Стеклопакет 4-16-4', article: 'G-2', pricePerM2: 320000, weightPerM2: 20 },
    'energy': { id: 'energy', name: 'Стеклопакет энергосберегающий', article: 'G-E', pricePerM2: 480000, weightPerM2: 24 },
  },
};

test('splitEvenly: остаток распределяется первым частям', () => {
  assert.deepEqual(splitEvenly(10, 3), [4, 3, 3]);
  assert.deepEqual(splitEvenly(9, 3), [3, 3, 3]);
  assert.throws(() => splitEvenly(10, 0));
});

test('validateProfileSystem: ловит ошибки', () => {
  assert.deepEqual(validateProfileSystem(SYSTEM), []);
  const bad = validateProfileSystem({ id: 'x', frameWidth: 0 });
  assert.ok(bad.length > 0);
  assert.ok(bad.some((e) => e.includes('frameWidth')));
});

test('геометрия: одностворчатое окно', () => {
  const geom = computeGeometry({
    width: 1400,
    height: 1400,
    system: SYSTEM,
    panels: [{ id: 'p1', row: 1, col: 1, kind: 'sash', hinge: 'left', opening: 'casement' }],
  });
  assert.equal(geom.outer.width, 1400);
  assert.equal(geom.frame.innerWidth, 1400 - 140);
  assert.equal(geom.mullions.length, 0);
  assert.equal(geom.panels.length, 1);
  const p = geom.panels[0];
  assert.equal(p.sashWidth, 1260);
  assert.equal(p.sashHeight, 1260);
  // фальц = створка − 2 профиля − 2 зазора
  assert.equal(p.glazingWidth, 1260 - 140 - 4);
  assert.equal(p.glazingHeight, 1260 - 140 - 4);
  assert.ok(p.glazingAreaM2 > 1);
});

test('геометрия: две створки с вертикальным импостом', () => {
  const geom = computeGeometry({
    width: 2000,
    height: 1400,
    system: SYSTEM,
    panels: [
      { id: 'l', row: 1, col: 1, kind: 'sash', hinge: 'left', opening: 'tilt-turn' },
      { id: 'r', row: 1, col: 2, kind: 'fixed' },
    ],
  });
  assert.equal(geom.mullions.length, 1);
  assert.equal(geom.mullions[0].orientation, 'vertical');
  assert.equal(geom.panels.length, 2);
  // импост съедает 82 мм
  const totalSash = geom.panels.reduce((s, p) => s + p.sashWidth, 0);
  assert.equal(totalSash + SYSTEM.mullionWidth, geom.frame.innerWidth);
});

test('геометрия: сетка 2×2 даёт два импоста', () => {
  const geom = computeGeometry({
    width: 2400,
    height: 2000,
    system: SYSTEM,
    panels: [
      { id: 'a', row: 1, col: 1, kind: 'sash', hinge: 'left' },
      { id: 'b', row: 1, col: 2, kind: 'fixed' },
      { id: 'c', row: 2, col: 1, kind: 'fixed' },
      { id: 'd', row: 2, col: 2, kind: 'sash', hinge: 'right' },
    ],
  });
  assert.equal(geom.mullions.length, 2);
  assert.equal(geom.panels.length, 4);
});

test('геометрия: слишком маленькая створка — ошибка', () => {
  // 500×500 при профиле 70 даёт створку 360×360 — ниже порога 400 мм
  assert.throws(() => computeGeometry({
    width: 500,
    height: 500,
    system: SYSTEM,
    panels: [{ id: 'p', row: 1, col: 1, kind: 'sash' }],
  }), /below minimum/);
});

test('фурнитура: подбор по весу и размеру', () => {
  const panels = [
    { id: 'small', isSash: true, sashWidth: 700, sashHeight: 1200, glazingAreaM2: 0.6, glazingType: 'std-2' },
    { id: 'huge', isSash: true, sashWidth: 1100, sashHeight: 2000, glazingAreaM2: 2.0, glazingType: 'std-2' },
  ];
  const { kits, problems } = pickHardware(panels, CATALOG);
  assert.equal(problems.length, 0);
  assert.equal(kits[0].hardware.id, 'std');
  assert.equal(kits[1].hardware.id, 'big');
});

test('фурнитура: нет подходящего комплекта — проблема, а не тихий ноль', () => {
  // 1600 мм шире любого из комплектов каталога
  const panels = [{ id: 'x', isSash: true, sashWidth: 1600, sashHeight: 2400, glazingAreaM2: 3.2, glazingType: 'std-2' }];
  const { problems } = pickHardware(panels, CATALOG);
  assert.equal(problems.length, 1);
  assert.equal(problems[0].code, 'hardware_not_found');
});

test('фурнитура: заданная в схеме не подменяется автоподбором', () => {
  // Схема конструктора известна: если пользователь снял фурнитуру со створки,
  // подставлять первый подходящий комплект нельзя — чертёж пишет такую створку
  // «Без фурнитуры», и спецификация обязана говорить то же самое.
  const panels = [{ id: 'x', isSash: true, sashWidth: 700, sashHeight: 1200, glazingAreaM2: 0.6, glazingType: 'std-2' }];

  const auto = pickHardware(panels, CATALOG);
  assert.equal(auto.kits.length, 1, 'автоподбор комплект находит');

  const explicit = pickExplicitHardware(panels, CATALOG, null);
  assert.equal(explicit.kits.length, 0, 'без ссылки строк нет');
  assert.equal(explicit.problems.length, 0, 'и это не ошибка');
});

test('фурнитура: ссылка из схемы разворачивается на створки', () => {
  const panels = [
    { id: 'a', isSash: true, sashWidth: 700, sashHeight: 1200, glazingAreaM2: 0.6, glazingType: 'std-2' },
    { id: 'b', isSash: true, sashWidth: 700, sashHeight: 1200, glazingAreaM2: 0.6, glazingType: 'std-2' },
    { id: 'c', isSash: false, sashWidth: 0, sashHeight: 0, glazingAreaM2: 1, glazingType: 'std-2' },
  ];
  const { kits } = pickExplicitHardware(panels, CATALOG, 'std');
  assert.equal(kits.length, 2, 'по комплекту на створку, глухая панель не в счёте');
  assert.ok(kits.every((k) => k.hardware.id === 'std'));
});

test('вес створки: заполнение + профиль', () => {
  const w = estimateSashWeight({ sashWidth: 1000, sashHeight: 1000, glazingAreaM2: 1, glazingType: 'std-2' }, CATALOG);
  assert.ok(Math.abs(w - (20 + 4 * 1.6)) < 1e-9);
});

test('спецификация: строки, итог, инварианты', () => {
  const geom = computeGeometry({
    width: 1400, height: 1400, system: SYSTEM,
    panels: [{ id: 'p1', row: 1, col: 1, kind: 'sash', hinge: 'left', opening: 'casement' }],
  });
  const spec = buildSpecification(geom, CATALOG, {
    glazingByPanel: { p1: 'energy' },
    pricing: { discountPercent: 5, roundingStepCents: 100 },
  });

  assert.ok(spec.lines.length >= 4, 'ожидаем раму, створку, штапик, заполнение, фурнитуру');
  const kinds = new Set(spec.lines.map((l) => l.kind));
  for (const k of ['profile', 'glazing', 'hardware']) assert.ok(kinds.has(k), `нет строки ${k}`);

  // инвариант: сумма строк = subtotal
  assert.equal(spec.lines.reduce((s, l) => s + l.sum, 0), spec.subtotal);

  // каждая строка: сумма = цена × количество
  for (const l of spec.lines) {
    assert.equal(l.sum, Math.round(l.unitPrice * l.qty), `строка ${l.name}`);
    assert.ok(Number.isInteger(l.sum), 'сумма в копейках целая');
  }

  // скидка 5% и округление до рубля
  assert.equal(spec.total, Math.round(spec.subtotal * 0.95 / 100) * 100);
  assert.ok(spec.total < spec.subtotal);
  assert.equal(spec.totals.sashes, 1);
  assert.equal(spec.warnings.length, 0);
  assert.ok(/^\d+\.\d{2}$/.test(fromCents(spec.total)));
});

test('спецификация: предупреждения при отсутствии справочников', () => {
  const geom = computeGeometry({
    width: 1400, height: 1400, system: SYSTEM,
    panels: [{ id: 'p1', row: 1, col: 1, kind: 'sash' }],
  });
  const spec = buildSpecification(geom, { profiles: {}, hardware: {}, glazing: {} });
  assert.ok(spec.warnings.length > 0);
  assert.ok(spec.warnings.some((w) => w.code === 'catalog_missing'));
  assert.equal(spec.subtotal, 0);
});

test('golden: конкретное изделие даёт устойчивую сумму', () => {
  const geom = computeGeometry({
    width: 1400, height: 1400, system: SYSTEM,
    panels: [{ id: 'p1', row: 1, col: 1, kind: 'sash', hinge: 'left', opening: 'casement' }],
  });
  const spec = buildSpecification(geom, CATALOG);
  // Эталон зафиксирован вручную по правилам расчёта, не взят из внешнего сервиса.
  assert.equal(spec.total, spec.subtotal);
  const byName = Object.fromEntries(spec.lines.map((l) => [l.name, l]));
  assert.equal(byName['Профиль рамы 70'].sum, Math.round(45000 * 5.6));
  assert.equal(byName['Профиль створки 70'].sum, Math.round(52000 * 5.04));
  assert.equal(byName['Стеклопакет 4-16-4'].unit, 'м²');
});

// ─── Регрессия: ошибка «layout must have positive rows and cols» ─────────
// Появлялась при сохранении заказа из конструктора: панели приходили с
// row=0/col=0 и без layout, а условный Math.max(…[]) давал -Infinity.

test('geometry: layout выводится из 1-based панелей', () => {
  const geom = computeGeometry({
    width: 1400, height: 1400, system: SYSTEM,
    panels: [
      { id: 'p1', row: 1, col: 1, kind: 'fixed' },
      { id: 'p2', row: 1, col: 2, kind: 'sash' },
    ],
  });
  assert.equal(geom.panels.length, 2);
  assert.ok(geom.outer.width > 0);
});

test('geometry: явный layout принимается', () => {
  const geom = computeGeometry({
    width: 1400, height: 1400, system: SYSTEM,
    layout: { rows: 2, cols: 1 },
    panels: [
      { id: 'p1', row: 1, col: 1, kind: 'fixed' },
      { id: 'p2', row: 2, col: 1, kind: 'sash' },
    ],
  });
  assert.equal(geom.panels.length, 2);
});

test('geometry: пустой список панелей даёт понятную ошибку', () => {
  assert.throws(
    () => computeGeometry({ width: 1400, height: 1400, system: SYSTEM, panels: [] }),
    /layout must have positive rows and cols/,
  );
});

test('geometry: панели с row=0/col=0 не дают -Infinity, а нормализуются', () => {
  // Так выглядел баг: конструктор присылал row=0
  const geom = computeGeometry({
    width: 1400, height: 1400, system: SYSTEM,
    panels: [
      { id: 'p1', row: 0, col: 0, kind: 'fixed' },
      { id: 'p2', row: 0, col: 1, kind: 'sash' },
    ],
  });
  assert.equal(geom.panels.length, 2);
  assert.ok(Number.isFinite(geom.outer.width));
});
