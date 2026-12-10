// Проверка движка на реальных данных каталога эталона (cat.furns).
// Данные выгружены через MCP: VAR-00080 «0_FR_П/О» и VAR-00050 «FN_GU K».

import { calcFurniture, expandFurnSpec, checkOpenTunes, setApplies } from '../src/core/furniture.js';

const NOM = {
  'a78d4e46-1429-11ed-9611-84f1e8809c54': ['Ручки оконные', 'VAR-00044', 'pcs', 0],
  'a3cc21ca-4908-11f1-9473-8ed713128e46': ['Угловая передача нижняя П/О', 'VAR-00079', 'pcs', 0],
  '077c0c0c-6ce1-11f1-a36f-a7e21bf0c046': ['Привод в/у П/О D15', 'VAR-00085', 'pcs', 0],
  'e04d4cca-490b-11f1-9473-8ed713128e46': ['Скрытые ножницы П/О', 'VAR-00081', 'pcs', 0],
  '0ea4d72e-4843-11f1-9473-8ed713128e46': ['Скрытые петли нижние', 'VAR-00072', 'pcs', 0],
  'cc9f91c0-484c-11f1-9473-8ed713128e46': ['Удлинители со стороны петель', 'VAR-00075', 'pcs', 0],
  '52c95180-4868-11f1-9473-8ed713128e46': ['Удлинители по ширине створки', 'VAR-00076', 'pcs', 0],
  'ca5a45e8-490c-11f1-9473-8ed713128e46': ['Разгружатель скрытой петли', 'VAR-00082', 'pcs', 0],
  '08663302-4786-11f1-9473-8ed713128e46': ['Угловая передача взломостойкая', 'NOM-001', 'pcs', 0],
  '48d5299a-0c55-11ed-9611-84f1e8809c54': ['Шуруп 4,0x40', 'NOM-002', 'pcs', 0],
  '4ec41216-4848-11f1-9473-8ed713128e46': ['Ответка в/у', 'VAR-00074', 'pcs', 0],
  '62d39706-4797-11f1-9473-8ed713128e46': ['Соединительная пластина', 'NOM-003', 'pcs', 0],
  'f4882d38-4797-11f1-9473-8ed713128e46': ['Ограничитель угла открывания', 'NOM-004', 'pcs', 0],
  '73735c90-4797-11f1-9473-8ed713128e46': ['Микровентиляция', 'NOM-005', 'pcs', 0],
  '9cbed764-4797-11f1-9473-8ed713128e46': ['Кнопка-блокиратор ручки', 'FRNGU000034', 'pcs', 0],
  'fe816ef2-6e71-11f1-a36f-a7e21bf0c046': ['MBU', 'VAR-00087', 'pcs', 0],
  '3bad9d78-4796-11ef-9c4f-d89f6adade46': ['Ножницы откидные', 'NOM-006', 'pcs', 0],
  '5400e428-49e6-11ef-9c4f-d89f6adade46': ['Подкладка в фур-й паз', 'NOM-007', 'pcs', 0],
  '5f5047b6-70e8-11ed-9611-84f1e8809c54': ['Наконечник верхний 90/1', 'NOM-008', 'pcs', 0],
  '91593dbe-4795-11ef-9c4f-d89f6adade46': ['Наконечник с роликом 180/1', 'NOM-009', 'pcs', 0],
  'a43d4e1a-10c5-11ed-9611-84f1e8809c54': ['Отв. планка дерево', 'VAR-00022', 'pcs', 0],
  '085c5d02-479a-11ef-9c4f-d89f6adade46': ['Петли фрамуга', 'VAR-00052', 'pcs', 0],
  '31d9ccd2-4795-11ef-9c4f-d89f6adade46': ['Передачи фрамуга', 'VAR-00051', 'pcs', 0],
  'e9e088fe-479d-11ef-9c4f-d89f6adade46': ['Страх. ножницы фрамуга', 'VAR-00053', 'pcs', 0],
  '721ce766-479f-11ef-9c4f-d89f6adade46': ['Средние прижимы фрамуга', 'VAR-00054', 'pcs', 0],
  '0462fc66-49e7-11ef-9c4f-d89f6adade46': ['Комплект подкладок', 'NOM-010', 'pcs', 0],
};

const lookup = (ref) => {
  const n = NOM[ref];
  return n ? { name: n[0], article: n[1], unit: n[2], priceCents: n[3] } : null;
};

// ─── VAR-00080 «0_FR_П/О» — реальный состав из каталога ───
const R = (elm, dop, nom, quantity, extra = {}) => ({
  elm, dop, nom, quantity,
  handle_height_base: 0, fix_ruch: false, handle_height_min: 0, handle_height_max: 0,
  handle_base_filter: 0, coefficient: 0, flap_weight_min: 0, flap_weight_max: 0,
  side: 0, overmeasure: false, is_set_row: 1, is_procedure_row: 0,
  demand: false, contraction: '', ...extra,
});

const PO = {
  ref: 'd950299e-4909-11f1-9473-8ed713128e46',
  id: 'VAR-00080',
  name: '0_FR_П/О',
  is_set: true,
  open_type: 'Поворотно-откидное',
  flap_weight_max: 160,
  side_count: 0,
  system_ref: '24cd34e6-483f-11f1-9473-8ed713128e46',
  system_name: 'Футурусс Дерево 13/30',
  left_right: false,
  is_sliding: false,
  specification: [
    R(11, 0, 'a78d4e46-1429-11ed-9611-84f1e8809c54', 1),
    R(18, 0, 'a3cc21ca-4908-11f1-9473-8ed713128e46', 1),
    R(21, 0, '077c0c0c-6ce1-11f1-a36f-a7e21bf0c046', 1, { fix_ruch: true, handle_height_base: -1 }),
    R(13, 0, 'e04d4cca-490b-11f1-9473-8ed713128e46', 1),
    R(12, 0, '0ea4d72e-4843-11f1-9473-8ed713128e46', 1),
    R(14, 0, 'cc9f91c0-484c-11f1-9473-8ed713128e46', 1),
    R(15, 0, '52c95180-4868-11f1-9473-8ed713128e46', 1),
    R(19, 0, 'ca5a45e8-490c-11f1-9473-8ed713128e46', 1, { flap_weight_min: 131, flap_weight_max: 160 }),
    R(16, 0, '08663302-4786-11f1-9473-8ed713128e46', 1),
    R(16, 1, '48d5299a-0c55-11ed-9611-84f1e8809c54', 4),
    R(16, 2, '4ec41216-4848-11f1-9473-8ed713128e46', 1),
    R(16, 1, '62d39706-4797-11f1-9473-8ed713128e46', 1),
    R(20, 0, 'f4882d38-4797-11f1-9473-8ed713128e46', 1, { flap_weight_min: 131, flap_weight_max: 160 }),
    R(20, 1, '48d5299a-0c55-11ed-9611-84f1e8809c54', 6),
    R(22, 0, '73735c90-4797-11f1-9473-8ed713128e46', 1, { flap_weight_min: 131, flap_weight_max: 160 }),
    R(22, 1, '48d5299a-0c55-11ed-9611-84f1e8809c54', 2),
    R(23, 0, '9cbed764-4797-11f1-9473-8ed713128e46', 1, { flap_weight_min: 131, flap_weight_max: 160 }),
    R(23, 1, '48d5299a-0c55-11ed-9611-84f1e8809c54', 1),
    R(24, 0, 'fe816ef2-6e71-11f1-a36f-a7e21bf0c046', 1),
  ],
  specification_restrictions: [],
  open_tunes: [],
};

// ─── VAR-00050 «FN_GU K» — реальный состав и ограничения ───
const GU = {
  ref: 'da212774-4794-11ef-9c4f-d89f6adade46',
  id: 'VAR-00050',
  name: 'FN_GU K',
  is_set: true,
  open_type: 'Поворотное',
  flap_weight_max: 100,
  side_count: 4,
  system_ref: '6d5a5a36-6e95-11ed-9611-84f1e8809c54',
  system_name: 'G-U SCF',
  left_right: true,
  is_sliding: false,
  specification: [
    R(1, 0, '5f5047b6-70e8-11ed-9611-84f1e8809c54', 1),
    R(1, 1, 'a43d4e1a-10c5-11ed-9611-84f1e8809c54', 1),
    R(2, 0, '91593dbe-4795-11ef-9c4f-d89f6adade46', 1),
    R(13, 0, 'a78d4e46-1429-11ed-9611-84f1e8809c54', 1),
    R(16, 0, '085c5d02-479a-11ef-9c4f-d89f6adade46', 1),
    R(17, 0, '31d9ccd2-4795-11ef-9c4f-d89f6adade46', 1),
    R(2, 1, 'a43d4e1a-10c5-11ed-9611-84f1e8809c54', 1),
    R(18, 0, '3bad9d78-4796-11ef-9c4f-d89f6adade46', 1),
    R(19, 0, '3bad9d78-4796-11ef-9c4f-d89f6adade46', 1),
    R(20, 0, '3bad9d78-4796-11ef-9c4f-d89f6adade46', 2),
    R(21, 0, '3bad9d78-4796-11ef-9c4f-d89f6adade46', 4),
    R(22, 0, '3bad9d78-4796-11ef-9c4f-d89f6adade46', 1),
    R(22, 1, 'e9e088fe-479d-11ef-9c4f-d89f6adade46', 1),
    R(23, 0, '3bad9d78-4796-11ef-9c4f-d89f6adade46', 2),
    R(23, 1, 'e9e088fe-479d-11ef-9c4f-d89f6adade46', 1),
    R(24, 0, '721ce766-479f-11ef-9c4f-d89f6adade46', 1),
    R(23, 2, '0462fc66-49e7-11ef-9c4f-d89f6adade46', 2),
    R(22, 2, '0462fc66-49e7-11ef-9c4f-d89f6adade46', 1),
    R(25, 0, '5400e428-49e6-11ef-9c4f-d89f6adade46', 1),
    R(26, 0, '5400e428-49e6-11ef-9c4f-d89f6adade46', 2),
  ],
  specification_restrictions: [
    { elm: 18, dop: 0, side: 3, lmin: 480, lmax: 3000 },
    { elm: 19, dop: 0, side: 3, lmin: 1201, lmax: 3000 },
    { elm: 18, dop: 0, side: 2, lmin: 320, lmax: 435 },
    { elm: 19, dop: 0, side: 4, lmin: 320, lmax: 435 },
    { elm: 20, dop: 0, side: 3, lmin: 0, lmax: 1200 },
    { elm: 20, dop: 0, side: 4, lmin: 436, lmax: 600 },
    { elm: 21, dop: 0, side: 3, lmin: 1201, lmax: 3000 },
    { elm: 21, dop: 0, side: 4, lmin: 436, lmax: 600 },
    { elm: 22, dop: 0, side: 3, lmin: 0, lmax: 1200 },
    { elm: 22, dop: 0, side: 4, lmin: 601, lmax: 3000 },
    { elm: 23, dop: 0, side: 3, lmin: 1201, lmax: 3000 },
    { elm: 23, dop: 0, side: 4, lmin: 601, lmax: 3000 },
    { elm: 25, dop: 0, side: 3, lmin: 0, lmax: 1200 },
    { elm: 25, dop: 0, side: 2, lmin: 436, lmax: 600 },
    { elm: 26, dop: 0, side: 2, lmin: 436, lmax: 600 },
    { elm: 26, dop: 0, side: 3, lmin: 1201, lmax: 3000 },
  ],
  open_tunes: [
    { side: 1, lmin: 0, lmax: 0, amin: 0, amax: 0, outline: 5 },
    { side: 2, lmin: 0, lmax: 0, amin: 0, amax: 0, outline: 6 },
    { side: 3, lmin: 0, lmax: 0, amin: 0, amax: 0, outline: 7 },
    { side: 4, lmin: 0, lmax: 0, amin: 0, amax: 0, outline: 8 },
  ],
};

const show = (title, res) => {
  console.log(`\n${'═'.repeat(70)}\n${title}\n${'═'.repeat(70)}`);
  if (res.set) console.log(`набор: ${res.set.name} (${res.set.id})`);
  else console.log('набор: не найден');
  if (res.problems?.length) for (const p of res.problems) console.log(`  ⚠ ${p.reason ?? p.code}`);
  for (const l of res.lines) {
    console.log(`  ${String(l.name).slice(0, 34).padEnd(36)} ${String(l.qty).padStart(7)} ${l.unit}`);
  }
  console.log(`  — всего позиций: ${res.lines.length}`);
};

// Створка из заказа OP-000066: 1105 × 2655
const DIMS = { width: 1105, height: 2655 };

// 1. Поворотно-откидная, тяжёлая (140 кг)
show('VAR-00080 «0_FR_П/О», 1105×2655, вес 140 кг',
  calcFurniture({
    sets: [PO], lookup,
    params: { openType: 'Поворотно-откидное', weight: 140, systemRef: PO.system_ref },
    dims: DIMS,
  }));

// 2. Поворотно-откидная, лёгкая (80 кг)
show('VAR-00080 «0_FR_П/О», 1105×2655, вес 80 кг',
  calcFurniture({
    sets: [PO], lookup,
    params: { openType: 'Поворотно-откидное', weight: 80, systemRef: PO.system_ref },
    dims: DIMS,
  }));

// 3. Поворотная G-U, ограничения по длинам
show('VAR-00050 «FN_GU K», 1105×2655, вес 60 кг',
  calcFurniture({
    sets: [GU], lookup,
    params: { openType: 'Поворотное', weight: 60, systemRef: GU.system_ref },
    dims: DIMS,
    opts: { multiSide: 'per-side' },
  }));

// 4. Отказы подбора
console.log(`\n${'═'.repeat(70)}\nПочему набор не подошёл\n${'═'.repeat(70)}`);
for (const p of [
  { openType: 'Раздвижное', weight: 80 },
  { openType: 'Поворотно-откидное', weight: 200 },
  { openType: 'Поворотно-откидное', weight: 140, systemRef: 'gu' },
]) {
  const v = setApplies(PO, p);
  console.log(`  ${JSON.stringify(p)}\n    → ${v.ok ? 'подходит' : v.reasons.join('; ')}`);
}

// 5. Проверка открывания
console.log(`\n${'═'.repeat(70)}\nПроверка открывания\n${'═'.repeat(70)}`);
const narrow = checkOpenTunes(
  [{ side: 3, lmin: 1201, lmax: 3000, amin: 0, amax: 90 }],
  { width: 800, height: 900 },
);
console.log('  створка 800×900 при ограничении 1201…3000 на правой:',
  narrow.ok ? 'допустимо' : narrow.problems[0].reason);
