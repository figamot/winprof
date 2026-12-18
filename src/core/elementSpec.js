/**
 * Спецификация элемента: дополнительные материалы к детали чертежа.
 *
 * У профиля, накладки, заполнения или комплекта фурнитуры кроме собственного
 * материала есть сопутствующие позиции: уплотнитель по длине, крепёж с шагом,
 * заглушки по количеству. Всё это берётся из базы материалов, но количество
 * считается по-разному — от меры конкретного элемента или по формуле.
 *
 * Мера зависит от типа элемента:
 *   length — погонные метры (профили, штапик, накладки)
 *   area   — квадратные метры (заполнения)
 *   count  — штуки (фурнитура, ручки)
 *
 * Правила количества:
 *   length  — погонные метры: qty = L(м) × коэффициент
 *   area    — площадь: qty = A(м²) × коэффициент
 *   step    — по шагу вдоль элемента: qty = ceil(L(мм) / шаг)
 *   count   — фиксированное число на элемент
 *   formula — выражение с переменными L, Lmm, A, N
 *
 * Строки живут в двух местах:
 *   — в схеме изделия (`schema.elementSpecs[elm]`) — только это окно;
 *   — в базе (`spec_rules`), привязанные к группе «тип + марка» — все окна
 *     и заказы.
 *
 * Группа — это тип элемента вместе с маркой: «накладка рамы» и «накладка
 * створки» — разные группы, а накладки рамы прав, лев, верх и низ — одна.
 * Так одна спецификация работает на все стороны одной детали, но не
 * смешивается со спецификацией другого вида.
 */

/**
 * Типы элементов, к которым можно привязать спецификацию, и их мера.
 *
 * Ключ — `elm_type` из геометрии. `nom` в ключе поиска правил базы: правила
 * типа действуют на элементы того же наименования (одна и та же марка
 * профиля), иначе уплотнитель рамы попал бы на штапик.
 */
export const SPEC_TARGETS = {
  'Рама': { measure: 'length', label: 'профиль рамы', short: 'рамы' },
  'Створка': { measure: 'length', label: 'профиль створки', short: 'створки' },
  'Импост': { measure: 'length', label: 'импост', short: 'импосты' },
  'Штапик': { measure: 'length', label: 'штапик', short: 'штапики' },
  'Накладка': { measure: 'length', label: 'накладка', short: 'накладки' },
  'Заполнение': { measure: 'area', label: 'заполнение', short: 'заполнения' },
  'Фурнитура': { measure: 'count', label: 'фурнитура', short: 'фурнитура' },
  // Приставные профили: крепятся снаружи к стороне рамы и идут вдоль неё.
  // Длина у всех равна длине стороны рамы, поэтому мера — длина.
  'Добор': { measure: 'length', label: 'добор', short: 'доборы' },
  'Эркер': { measure: 'length', label: 'эркер', short: 'эркеры' },
  'Соединитель': { measure: 'length', label: 'соединитель рам', short: 'соединители' },
};

export const SPEC_TARGET_TYPES = Object.keys(SPEC_TARGETS);

/**
 * Стороны детали, которым можно задать свою спецификацию.
 *
 * Группа спецификации — «тип + марка + сторона». Пустая сторона означает
 * «все стороны»: правила, заведённые до появления сторон, так и работают.
 * Сторона есть у рам, створок, штапика и накладок: у деталей кольца она
 * приходит из геометрии (`pos`), у накладок импоста — как «Импост» + сторона.
 */
export const SPEC_SIDES = ['Лев', 'Верх', 'Прав', 'Низ'];

/**
 * Сторона элемента по его `pos` из геометрии.
 *
 * Возвращает одну из SPEC_SIDES или пустую строку — «стороны нет, правило
 * действует на все». «ИмпостПрав» у штапика на стороне импоста читается как
 * «Прав»: это та же сторона изделия.
 */
export function specSideOf(pos) {
  const raw = String(pos ?? '').trim();
  if (SPEC_SIDES.includes(raw)) return raw;
  const m = /^Импост(.+)$/.exec(raw);
  return m && SPEC_SIDES.includes(m[1]) ? m[1] : '';
}

/**
 * Области действия спецификации элемента.
 *
 * Пользователь выбирает, куда пробросить состав материалов. Порядок — от
 * самого узкого к самому широкому; в интерфейсе он показан так же.
 *
 * Уровни `element` и `product` живут в схеме изделия, `order`, `new` и `all`
 * — в базе. Уровень `new` действует только на заказы, созданные после
 * правила; `all` — и на новые, и на старые.
 */
export const SPEC_SCOPES = [
  {
    code: 'element',
    label: 'Только этот элемент',
    short: 'этот элемент',
    hint: 'Материал добавится к одной детали в текущем окне.',
  },
  {
    code: 'product',
    label: 'Все «{group}» в этом изделии',
    short: 'это изделие',
    hint: 'Материал получат все «{group}» этого окна — например, все четыре стороны рамы.',
  },
  {
    code: 'order',
    label: 'Все «{group}» в этом заказе',
    short: 'этот заказ',
    hint: 'Материал получат «{group}» во всех окнах текущего заказа.',
  },
  {
    code: 'new',
    label: 'Новые заказы — все «{group}»',
    short: 'новые заказы',
    hint: 'Материал попадёт в заказы, созданные после этого правила. Уже существующие заказы не изменятся.',
  },
  {
    code: 'all',
    label: 'Все заказы, включая старые — все «{group}»',
    short: 'все заказы',
    hint: 'Материал получат «{group}» во всех заказах, включая уже созданные. Черновики будут пересчитаны сразу.',
  },
];

/** Описание области по коду. */
export function specScopeInfo(code) {
  return SPEC_SCOPES.find((s) => s.code === code) ?? SPEC_SCOPES[0];
}

/** Подпись области с подстановкой названия группы. */
export function specScopeLabel(code, group) {
  const s = specScopeInfo(code);
  return String(s.label).replace('{group}', group ?? 'элементы');
}

/** Подпись короткая — для бейджа на строке. */
export function specScopeShort(code) {
  return specScopeInfo(code).short;
}

/** Мера элемента по его типу; неизвестный тип считаем длиной. */
export function measureOf(elmType) {
  return SPEC_TARGETS[elmType]?.measure ?? 'length';
}

/** Правила расчёта количества. Подписи — для интерфейса. */
export const SPEC_RULES = {
  length: {
    code: 'length',
    label: 'По длине элемента',
    hint: 'Количество = длина элемента в метрах × коэффициент',
    unit: 'м',
    measure: 'length',
  },
  area: {
    code: 'area',
    label: 'По площади',
    hint: 'Количество = площадь элемента в м² × коэффициент',
    unit: 'м²',
    measure: 'area',
  },
  step: {
    code: 'step',
    label: 'По шагу вдоль элемента',
    hint: 'Количество = длина элемента / шаг, с округлением вверх',
    unit: 'шт',
    measure: 'length',
  },
  count: {
    code: 'count',
    label: 'Фиксированное количество',
    hint: 'Одно и то же число на каждый элемент',
    unit: 'шт',
    measure: 'any',
  },
  formula: {
    code: 'formula',
    label: 'По формуле',
    hint: 'Выражение с переменными L (м), Lmm (мм), A (м²), N (штук)',
    unit: 'шт',
    measure: 'any',
  },
};

export const SPEC_RULE_CODES = Object.keys(SPEC_RULES);

/**
 * Правила, осмысленные для данной меры элемента.
 *
 * Кроме «своей» меры учитываем и смежные, если у элемента они есть. Заполнение
 * меряется площадью, но у полости есть и периметр: к стеклопакету добавляют
 * профиль, штапик или уплотнитель, и их количество считается погонными
 * метрами. Без этого список способов расчёта не содержал «по длине», и
 * выбранный способ отображался неверно.
 */
export function rulesForMeasure(measure) {
  return SPEC_RULE_CODES.filter((code) => {
    const m = SPEC_RULES[code].measure;
    if (m === 'any' || m === measure) return true;
    // У площади есть периметр — длина и шаг по нему тоже осмысленны
    return measure === 'area' && (m === 'length');
  });
}

/**
 * Подписи единиц измерения.
 *
 * Основной источник — справочник `mat_units` в базе материалов: там же, где
 * единицы заданы для самих материалов, поэтому подпись в спецификации и в
 * карточке материала совпадают. Таблица ниже — только запасной вариант на
 * случай, если справочник ещё не загружен (или для расчёта без базы).
 */
export const UNIT_LABELS = {
  mm: 'мм', cm: 'см', m: 'м', mp: 'м.п.', m2: 'м²', m3: 'м³',
  kg: 'кг', g: 'г', rub: 'руб', pcs: 'шт', set: 'компл', deg: '°', pct: '%',
};

/**
 * Карта «код единицы → подпись» из справочника базы материалов.
 *
 * @param {Array<{code:string,name:string}>} units — строки mat_units
 * @returns {Map<string,string>}
 */
export function unitMap(units) {
  const map = new Map();
  for (const u of units ?? []) {
    if (u?.code && u?.name) map.set(String(u.code), String(u.name));
  }
  return map;
}

/**
 * Русская подпись единицы по коду.
 *
 * @param {string} code — код из базы (`pcs`, `mp`, `m2`)
 * @param {string} [fallback] — что вернуть для пустого кода
 * @param {Map<string,string>|Array<{code,name}>} [units] — справочник из базы
 * @returns {string}
 */
export function unitLabel(code, fallback = 'шт', units = null) {
  const key = String(code ?? '').trim();
  if (!key) return fallback;
  // Справочник базы главнее встроенной таблицы: там единицы могут быть
  // переименованы под производство.
  if (units) {
    const map = units instanceof Map ? units : unitMap(units);
    const fromDb = map.get(key);
    if (fromDb) return fromDb;
  }
  return UNIT_LABELS[key] ?? key;
}

/**
 * Безопасный вычислитель арифметических выражений.
 *
 * eval() здесь не годится: выражение приходит из интерфейса и сохраняется в
 * заказе, а расчёт идёт на сервере. Разбираем сами — только числа, четыре
 * действия, скобки и несколько функций. Ничего исполняемого снаружи не
 * попадает в процесс.
 *
 * @param {string} src — выражение, например "ceil(Lmm / 300) + 2"
 * @param {Object<string, number>} vars — переменные
 * @returns {number}
 */
export function evalFormula(src, vars = {}) {
  const text = String(src ?? '').trim();
  if (!text) return 0;

  let pos = 0;
  const fail = (msg) => {
    throw Object.assign(new Error(`формула «${text}»: ${msg}`), { code: 'bad_formula' });
  };
  const skipSpace = () => {
    while (pos < text.length && /\s/.test(text[pos])) pos++;
  };
  const peek = () => { skipSpace(); return text[pos]; };

  // Рекурсивный спуск: выражение → слагаемые → множители → атомы
  const parseExpr = () => {
    let v = parseTerm();
    for (;;) {
      const c = peek();
      if (c === '+') { pos++; v += parseTerm(); } else if (c === '-') { pos++; v -= parseTerm(); } else return v;
    }
  };
  const parseTerm = () => {
    let v = parseFactor();
    for (;;) {
      const c = peek();
      if (c === '*') { pos++; v *= parseFactor(); } else if (c === '/') {
        pos++;
        const d = parseFactor();
        if (d === 0) fail('деление на ноль');
        v /= d;
      } else return v;
    }
  };
  const parseFactor = () => {
    const c = peek();
    if (c === '-') { pos++; return -parseFactor(); }
    if (c === '+') { pos++; return parseFactor(); }
    return parseAtom();
  };
  const parseAtom = () => {
    const c = peek();
    if (c === '(') {
      pos++;
      const v = parseExpr();
      if (peek() !== ')') fail('не закрыта скобка');
      pos++;
      return v;
    }
    // Число (с десятичной точкой или запятой)
    if (/[0-9]/.test(c ?? '')) {
      const m = /^[0-9]+(?:[.,][0-9]+)?/.exec(text.slice(pos));
      pos += m[0].length;
      return Number(m[0].replace(',', '.'));
    }
    // Имя: переменная или функция
    if (/[A-Za-zА-Яа-я_]/.test(c ?? '')) {
      const m = /^[A-Za-zА-Яа-я_][A-Za-zА-Яа-я0-9_]*/.exec(text.slice(pos));
      const name = m[0];
      pos += name.length;
      if (peek() === '(') {
        pos++;
        const args = [];
        if (peek() !== ')') {
          for (;;) {
            args.push(parseExpr());
            if (peek() === ',') { pos++; continue; }
            break;
          }
        }
        if (peek() !== ')') fail(`не закрыта скобка после ${name}(`);
        pos++;
        return callFn(name, args, fail);
      }
      if (!(name in vars)) fail(`неизвестная переменная «${name}»`);
      return Number(vars[name]) || 0;
    }
    fail(`неожиданный символ «${c ?? 'конец'}»`);
    return 0;
  };

  const value = parseExpr();
  skipSpace();
  if (pos < text.length) fail(`лишние символы с позиции ${pos + 1}`);
  if (!Number.isFinite(value)) fail('результат не число');
  return value;
}

/** Функции, доступные в формулах. */
function callFn(name, args, fail) {
  const f = name.toLowerCase();
  const num = (i) => {
    if (args[i] === undefined) fail(`${name}: не хватает аргумента`);
    return Number(args[i]) || 0;
  };
  switch (f) {
    case 'ceil': return Math.ceil(num(0));
    case 'floor': return Math.floor(num(0));
    case 'round': return Math.round(num(0));
    case 'abs': return Math.abs(num(0));
    case 'sqrt': return Math.sqrt(Math.max(0, num(0)));
    case 'min': return Math.min(...args.map((a) => Number(a) || 0));
    case 'max': return Math.max(...args.map((a) => Number(a) || 0));
    default: fail(`неизвестная функция «${name}»`); return 0;
  }
}

const round3 = (v) => Math.round(v * 1000) / 1000;

/**
 * Количество материала для одной строки спецификации.
 *
 * @param {Object} row — строка: { rule, factor, stepMm, formula }
 * @param {{lenMm?:number, areaM2?:number, count?:number}} measure — мера элемента
 * @returns {number} количество в единицах строки
 */
export function specQty(row, measure = {}) {
  const lenMm = Math.max(0, Number(measure.lenMm) || 0);
  const lenM = lenMm / 1000;
  const areaM2 = Math.max(0, Number(measure.areaM2) || 0);
  const count = Math.max(1, Number(measure.count) || 1);
  const rule = SPEC_RULES[row?.rule] ? row.rule : 'length';

  if (rule === 'length') {
    const factor = Number(row.factor);
    return round3(lenM * (Number.isFinite(factor) ? factor : 1));
  }
  if (rule === 'area') {
    const factor = Number(row.factor);
    return round3(areaM2 * (Number.isFinite(factor) ? factor : 1));
  }
  if (rule === 'step') {
    const step = Number(row.stepMm);
    if (!(step > 0)) return 0;
    return Math.ceil(lenMm / step);
  }
  if (rule === 'count') {
    const factor = Number(row.factor);
    return round3(Number.isFinite(factor) ? factor : 1);
  }
  // formula: L и Lmm — на один элемент, A — площадь, N — сколько элементов
  try {
    const v = evalFormula(row.formula, { L: lenM, Lmm: lenMm, A: areaM2, N: count });
    return v > 0 ? round3(v) : 0;
  } catch {
    return 0;
  }
}

// ─── Хранение в схеме изделия (только это окно) ──────────────────────
//
// Ключ записи — устойчивый смысловой ключ элемента («Рама|1|Лев»), а не
// числовой elm. Числовой номер выдаётся при сборке геометрии и может
// смениться после правки окна: тогда спецификация либо пропадала, либо
// доставалась другому элементу. Смысловой ключ переживает изменение размера
// и перестройку импостов.
//
// Старые схемы хранят спецификации по номеру — их переносит
// migrateElementSpecs() при открытии окна.

/**
 * Смысловой ключ элемента по его номеру.
 * @returns {string|null}
 */
export function specKeyOf(schema, elm) {
  if (elm == null) return null;
  const index = schema?.elmIndex;
  if (!index) return null;
  for (const [key, id] of Object.entries(index)) {
    if (String(id) === String(elm)) return key;
  }
  return null;
}

/**
 * Ключ, под которым лежит спецификация элемента.
 *
 * Принимает и смысловой ключ, и номер: интерфейс передаёт то, что знает, а
 * старые данные хранят номер.
 */
function storageKey(schema, elmOrKey) {
  if (elmOrKey == null) return null;
  const raw = String(elmOrKey);
  // Уже смысловой ключ (содержит разделитель) — используем как есть
  if (raw.includes('|')) return raw;
  // Числовой номер — переводим в смысловой, если он известен
  const key = specKeyOf(schema, elmOrKey);
  return key ?? raw;
}

/** Строки спецификации элемента (пустой массив, если нет). */
export function elementSpecRows(schema, elm) {
  const all = schema?.elementSpecs ?? schema?.profileSpecs;
  if (!all || elm == null) return [];
  const key = storageKey(schema, elm);
  // Сначала по смысловому ключу, потом по номеру — так читаются старые схемы
  const rows = (key != null ? all[key] : null) ?? all[String(elm)];
  return Array.isArray(rows) ? rows : [];
}

/** Записать строки спецификации элемента целиком (пустой список — удалить). */
export function setElementSpecRows(schema, elm, rows) {
  if (!schema || elm == null) return false;
  if (!schema.elementSpecs) schema.elementSpecs = {};
  const key = storageKey(schema, elm);
  if (key == null) return false;
  if (!Array.isArray(rows) || rows.length === 0) {
    delete schema.elementSpecs[key];
    // Строки могли остаться под старым числовым ключом — чистим и его
    delete schema.elementSpecs[String(elm)];
    if (!Object.keys(schema.elementSpecs).length) delete schema.elementSpecs;
    return true;
  }
  schema.elementSpecs[key] = rows;
  // Числовой дубль больше не нужен: он разъедется с ключом после правки
  if (key !== String(elm)) delete schema.elementSpecs[String(elm)];
  return true;
}

// ─── Уровень изделия (все элементы одной группы в этом окне) ─────────
//
// Спецификация «для всех профилей рамы в этом изделии» хранится в самой
// схеме, а не в базе: она принадлежит одному окну и не должна влиять на
// другие. Ключ — группа «тип + марка», та же, что у правил базы.

/** Ключ группы «тип + марка». */
export function productSpecKey(elmType, nom, pos = '') {
  const side = specSideOf(pos);
  return `${elmType ?? ''}|${nom ?? ''}${side ? '|' + side : ''}`;
}

/** Строки спецификации изделия для группы элементов. */
export function productSpecRows(schema, elmType, nom, pos = '') {
  const all = schema?.productSpecs;
  if (!all || !elmType) return [];
  const rows = all[productSpecKey(elmType, nom, pos)];
  return Array.isArray(rows) ? rows : [];
}

/** Записать строки уровня изделия целиком (пустой список — удалить). */
export function setProductSpecRows(schema, elmType, nom, rows, pos = '') {
  if (!schema || !elmType) return false;
  const key = productSpecKey(elmType, nom, pos);
  if (!Array.isArray(rows) || rows.length === 0) {
    if (!schema.productSpecs) return true;
    delete schema.productSpecs[key];
    if (!Object.keys(schema.productSpecs).length) delete schema.productSpecs;
    return true;
  }
  if (!schema.productSpecs) schema.productSpecs = {};
  schema.productSpecs[key] = rows;
  return true;
}

/** Следующий свободный id строки в наборе. */
function nextRowIdIn(rows) {
  let max = 0;
  for (const r of rows) {
    const m = /^es(\d+)$/.exec(String(r?.id ?? ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return 'es' + (max + 1);
}

/** Добавить строку на уровень изделия. */
export function addProductSpecRow(schema, elmType, nom, row, pos = '') {
  const rows = productSpecRows(schema, elmType, nom, pos).slice();
  const next = normalizeSpecRow({ ...row, id: row?.id || nextRowIdIn(rows) });
  rows.push(next);
  setProductSpecRows(schema, elmType, nom, rows, pos);
  return next;
}

/** Изменить строку уровня изделия. */
export function updateProductSpecRow(schema, elmType, nom, rowId, patch, pos = '') {
  const rows = productSpecRows(schema, elmType, nom, pos).map(
    (r) => (r.id === rowId ? normalizeSpecRow({ ...r, ...patch, id: rowId }) : r),
  );
  setProductSpecRows(schema, elmType, nom, rows, pos);
  return rows.find((r) => r.id === rowId) ?? null;
}

/** Убрать строку уровня изделия. */
export function removeProductSpecRow(schema, elmType, nom, rowId, pos = '') {
  const rows = productSpecRows(schema, elmType, nom, pos).filter((r) => r.id !== rowId);
  setProductSpecRows(schema, elmType, nom, rows, pos);
  return rows.length;
}

/**
 * Перенести спецификации со старых числовых ключей на смысловые.
 *
 * Вызывается при открытии окна. Записи, которым не нашлось элемента, не
 * удаляем: элемент мог временно отсутствовать, и терять данные нельзя.
 *
 * @returns {{moved: number, orphaned: number}}
 */
export function migrateElementSpecs(schema) {  const all = schema?.elementSpecs;
  if (!all) return { moved: 0, orphaned: 0 };
  let moved = 0;
  let orphaned = 0;
  for (const key of Object.keys(all)) {
    if (key.includes('|')) continue; // уже смысловой
    const semantic = specKeyOf(schema, key);
    if (!semantic) { orphaned += 1; continue; }
    // Если под смысловым ключом уже что-то есть, числовая запись устарела
    if (all[semantic] === undefined) all[semantic] = all[key];
    delete all[key];
    moved += 1;
  }
  if (!Object.keys(all).length) delete schema.elementSpecs;
  return { moved, orphaned };
}

/** Следующий свободный id строки внутри спецификации элемента. */
function nextRowId(rows) {
  let max = 0;
  for (const r of rows) {
    const m = /^es(\d+)$/.exec(String(r?.id ?? ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return 'es' + (max + 1);
}

/** Привести строку к полному виду (значения по умолчанию). */
export function normalizeSpecRow(row) {
  const rule = SPEC_RULES[row?.rule] ? row.rule : 'length';
  return {
    id: row?.id ?? null,
    materialId: row?.materialId ?? null,
    name: row?.name ?? '',
    article: row?.article ?? '',
    unit: row?.unit || SPEC_RULES[rule].unit,
    priceCents: Math.round(Number(row?.priceCents) || 0),
    rule,
    factor: Number.isFinite(Number(row?.factor)) ? Number(row.factor) : 1,
    stepMm: Number.isFinite(Number(row?.stepMm)) ? Number(row.stepMm) : 300,
    formula: String(row?.formula ?? ''),
    note: String(row?.note ?? ''),
  };
}

/** Добавить материал в спецификацию элемента. Возвращает добавленную строку. */
export function addElementSpecRow(schema, elm, row) {
  const rows = elementSpecRows(schema, elm).slice();
  const full = { ...normalizeSpecRow(row), id: nextRowId(rows) };
  rows.push(full);
  setElementSpecRows(schema, elm, rows);
  return full;
}

/** Изменить строку спецификации элемента по её id. */
export function updateElementSpecRow(schema, elm, rowId, patch) {
  const rows = elementSpecRows(schema, elm).map((r) => {
    if (r.id !== rowId) return r;
    const next = { ...r, ...patch, id: r.id };
    if (!SPEC_RULES[next.rule]) next.rule = r.rule;
    return next;
  });
  setElementSpecRows(schema, elm, rows);
  return rows.find((r) => r.id === rowId) ?? null;
}

/** Удалить строку спецификации элемента. */
export function removeElementSpecRow(schema, elm, rowId) {
  const rows = elementSpecRows(schema, elm).filter((r) => r.id !== rowId);
  setElementSpecRows(schema, elm, rows);
  return true;
}

/** Есть ли у элемента хоть одна строка спецификации. */
export function hasElementSpec(schema, elm) {
  return elementSpecRows(schema, elm).length > 0;
}

// ─── Применение правил к элементам ──────────────────────────────────

/**
 * Группа спецификации: тип элемента вместе с его маркой.
 *
 * Спецификация задаётся не на отдельную деталь, а на группу одинаковых
 * деталей: «накладка рамы» — одна группа, «накладка створки» — другая.
 * Стороны (лев/верх/прав/низ) в группу не входят: у накладки рамы прав и
 * накладки рамы верх марка одна, поэтому и спецификация одна.
 *
 * Ключ группы — пара «тип + марка». Марка (`nom`) — это UUID материала из
 * схемы: у профилей и накладок он свой у каждого вида, у заполнений — марка
 * стеклопакета, у фурнитуры — артикул комплекта.
 *
 * @param {{elm_type:string, nom?:string|null, groupLabel?:string}} el
 * @returns {{key:string, elmType:string, nom:string|null, label:string}}
 */
export function specGroupOf(el) {
  const elmType = el?.elm_type ?? '';
  const nom = el?.nom ?? null;
  const pos = specSideOf(el?.pos);
  const base = el?.groupLabel || SPEC_TARGETS[elmType]?.label || elmType;
  return {
    key: `${elmType}|${nom ?? ''}${pos ? '|' + pos : ''}`,
    elmType,
    nom,
    pos,
    // Подпись группы: без стороны — как раньше («профиль рамы»), со
    // стороной — «Рама Лев», «Створка Низ». Так в списке областей действия
    // сразу видно, к каким деталям применится материал.
    label: pos ? `${elmType} ${pos}` : base,
  };
}

/**
 * Подходит ли правило стороне элемента.
 *
 * Правило без стороны действует на все стороны марки; правило со стороной —
 * только на неё. Сравниваем нормализованные стороны: «ИмпостПрав» у штапика
 * совпадает с «Прав».
 */
export function ruleAppliesToSide(rule, pos) {
  const want = specSideOf(rule?.pos);
  if (!want) return true;
  return want === specSideOf(pos);
}

/**
 * Правила, подходящие элементу: тот же тип, та же марка и та же сторона.
 *
 * Марка обязательна. У накладок марок три (рама, створка, импост), у
 * профилей — свои; спецификация одной марки не должна попадать на другую.
 * Внутри марки стороны не различаются — накладка рамы прав и накладка рамы
 * верх получают одно правило, как и требуется.
 */
export function rulesForElement(rules, elmType, nom, pos = '') {
  if (!Array.isArray(rules) || !rules.length) return [];
  const want = nom ?? null;
  return rules.filter((r) => {
    if (r.elmType !== elmType) return false;
    if (!ruleAppliesToSide(r, pos)) return false;
    const ruleNom = r.nom ?? null;
    // Правило без марки действует на все марки этого типа: так работает
    // галочка «Использовать для всех элементов этого типа». Раньше оно
    // сравнивалось с маркой элемента и не находило ни одного — материал,
    // сохранённый «для всех», не попадал никуда.
    if (ruleNom === null) return true;
    return ruleNom === want;
  });
}

/**
 * Собрать строки спецификации изделия из спецификаций элементов.
 *
 * Одинаковые материалы с одинаковым правилом и ценой складываются в одну
 * строку: в заказе нужен итог «саморез 3.9×25 — 48 шт», а не двенадцать
 * строк по числу профилей. Разные правила не смешиваем — у них разный смысл
 * количества.
 *
 * @param {Object} schema — схема изделия (для строк уровня элемента и изделия)
 * @param {Array} elements — элементы с полями {elm, elm_type, nom, measure}
 * @param {Array} typeRules — правила из базы (глобальные уровни и уровень заказа)
 * @param {(materialId:string)=>({name,article,unit,priceCents}|null)} lookup
 * @param {Map<string,string>|Array<{code,name}>|null} [units] — справочник единиц из базы
 * @param {Array} [orderRules] — правила уровня заказа (передаются отдельно от
 *   глобальных: у них разный охват, но считаются они одинаково)
 * @returns {Array<{name,article,unit,qty,unitPrice,note,kind}>}
 */
export function buildElementSpecLines(schema, elements, typeRules, lookup, units = null, orderRules = []) {
  const groups = new Map();
  const unitMapFromDb = units ? (units instanceof Map ? units : unitMap(units)) : null;

  const addRow = (row, elmType, measure, sourceNote) => {
    const qty = specQty(row, measure);
    if (!(qty > 0)) return;
    const material = row.materialId ? lookup(row.materialId) : null;
    // Материал мог быть удалён из базы — тогда берём сохранённую копию
    // названия и цены, чтобы строка не пропала из заказа молча.
    const name = material?.name || row.name || 'Материал';
    const article = material?.article || row.article || '';
    const articleSupplier = material?.articleSupplier || row.articleSupplier || '';
    const unit = unitLabel(material?.unit || row.unit, 'шт', unitMapFromDb);
    const priceCents = material ? (material.priceCents ?? 0) : (row.priceCents ?? 0);
    const key = [row.materialId ?? name, row.rule, row.factor, row.stepMm, row.formula, priceCents].join('|');
    const g = groups.get(key) ?? {
      name, article, articleSupplier, unit, qty: 0, unitPrice: priceCents,
      rule: row.rule, note: row.note, where: [],
    };
    g.qty = round3(g.qty + qty);
    g.where.push(sourceNote);
    groups.set(key, g);
  };

  for (const el of elements ?? []) {
    const elmType = el.elm_type;
    if (!elmType) continue;
    const measure = el.measure ?? { lenMm: Math.round((Number(el.len) || 0) * 1000) };
    const where = el.label || elmType;
    // Сторона элемента: правило со стороной уточняет правило «на все
    // стороны». Если для этой стороны тот же материал заведён отдельно,
    // общее правило того же материала в этом слое не считаем — иначе
    // материал посчитался бы дважды.
    const side = specSideOf(el.pos);
    const preferSide = (rows) => {
      const sideMaterials = new Set(rows
        .filter((r) => specSideOf(r.pos))
        .map((r) => r.materialId)
        .filter(Boolean));
      if (!sideMaterials.size) return rows;
      return rows.filter((r) => specSideOf(r.pos) || !sideMaterials.has(r.materialId));
    };
    const typeRulesForEl = preferSide(rulesForElement(typeRules, elmType, el.nom, side));

    // Правило на конкретную марку важнее общего правила типа: если материал
    // заведён и «для всех рам», и отдельно «для рамы этой марки», считаем по
    // марке. Иначе материал попал бы в заказ дважды.
    const specific = typeRulesForEl.filter((r) => (r.nom ?? null) !== null);
    const specificMaterials = new Set(specific.map((r) => r.materialId).filter(Boolean));
    const typeRows = typeRulesForEl
      .filter((r) => (r.nom ?? null) !== null || !specificMaterials.has(r.materialId));

    // Слои от широкого к узкому: глобальные правила → уровень заказа →
    // уровень изделия → конкретный элемент. Материал считается один раз,
    // побеждает самый широкий слой: если материал завели «для всех заказов»,
    // правка этого правила должна быть видна везде, а не перекрываться
    // случайной строкой, добавленной когда-то к одному окну.
    //
    // Внутри одного слоя повтор материала допустим: к детали можно добавить
    // один и тот же крепёж дважды с разным расчётом — «по шагу вдоль
    // профиля» и «фиксированное количество на угол». Это разные строки, и
    // обе нужны.
    // Уровень изделия хранит строки и «для всех сторон» (ключ без стороны),
    // и отдельно для стороны (ключ со стороной). Сначала общие, потом
    // уточнение стороны; повтор материала уже отсеян в preferSide.
    const productRows = preferSide(side
      ? [...productSpecRows(schema, elmType, el.nom, ''), ...productSpecRows(schema, elmType, el.nom, side)]
      : productSpecRows(schema, elmType, el.nom, ''));

    const layers = [
      typeRows,
      preferSide(rulesForElement(orderRules, elmType, el.nom, side)),
      productRows,
      elementSpecRows(schema, el.elm),
    ];
    const seen = new Set();
    for (const layer of layers) {
      for (const row of layer) {
        const mid = row.materialId;
        if (mid && seen.has(mid)) continue;
        addRow(row, elmType, measure, where);
      }
      // Материалы этого слоя перекрывают такие же в более узких слоях
      for (const row of layer) {
        if (row.materialId) seen.add(row.materialId);
      }
    }
  }

  return [...groups.values()].map((g) => ({
    kind: 'element-extra',
    name: g.name,
    article: g.article,
    articleSupplier: g.articleSupplier,
    unit: g.unit,
    qty: g.qty,
    unitPrice: g.unitPrice,
    note: g.note || `спецификация: ${[...new Set(g.where)].join(', ')}`,
  }));
}

/**
 * Способ расчёта по умолчанию — по единице измерения материала.
 *
 * Погонные метры считаются от длины элемента, квадратные — от площади,
 * остальное (штуки, комплекты, килограммы) — фиксированным числом.
 *
 * Именно единица материала, а не мера элемента: профиль меряется в метрах
 * даже когда добавлен к заполнению, у которого своя мера — площадь. Если
 * брать правило от меры элемента, профиль получил бы «по площади» и
 * посчитался бы нулём.
 *
 * @param {string} unit — код единицы из справочника базы (mp, m2, pcs…)
 * @returns {'length'|'area'|'count'}
 */
export function ruleForUnit(unit) {
  const code = String(unit || '').toLowerCase();
  if (code === 'mp' || code === 'm') return 'length';
  if (code === 'm2' || code === 'm3') return 'area';
  return 'count';
}

/**
 * Подписи правил для выпадающего списка (с учётом меры элемента).
 *
 * @param {string} measure — мера элемента: length, area, count
 * @param {string} [current] — код правила, уже сохранённого в строке
 *
 * Если сохранённый способ не входит в набор для этой меры (например, правило
 * завели для профиля, а потом открыли у заполнения), он всё равно попадёт в
 * список — иначе выпадающий список показал бы чужой способ как выбранный.
 */
export function specRuleOptions(measure, current = null) {
  const codes = measure ? rulesForMeasure(measure) : [...SPEC_RULE_CODES];
  if (current && SPEC_RULES[current] && !codes.includes(current)) codes.unshift(current);
  return codes.map((code) => ({
    code,
    label: SPEC_RULES[code].label,
    hint: SPEC_RULES[code].hint,
    unit: SPEC_RULES[code].unit,
  }));
}
