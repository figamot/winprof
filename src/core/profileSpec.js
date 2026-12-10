/**
 * Спецификация профиля: дополнительные материалы к одному элементу чертежа.
 *
 * У профиля (рама, створка, импост, штапик) кроме самого материала есть
 * сопутствующие позиции: уплотнитель по длине, крепёж с шагом, заглушки по
 * количеству. Всё это берётся из базы материалов, но количество считается
 * по-разному — от длины конкретного профиля или по формуле.
 *
 * Правила количества:
 *   length  — погонные метры: qty = L(м) × коэффициент (уплотнитель 1.05 м/м)
 *   step    — по шагу вдоль профиля: qty = ceil(L(мм) / шаг) (саморез каждые 300 мм)
 *   count   — фиксированное число на профиль (2 заглушки)
 *   formula — произвольное выражение с переменными L, Lmm, N
 *
 * Данные живут в самой схеме изделия (`schema.profileSpecs`), поэтому
 * сохраняются вместе с окном и попадают в расчёт заказа без отдельного
 * хранилища. Ключ — стабильный номер элемента `elm` из движка геометрии:
 * он не меняется при перерисовке и пересборке схемы.
 */

/**
 * Подписи единиц измерения.
 *
 * В базе материалов единица хранится кодом (`pcs`, `mp`, `m2`), а в заказе
 * и на печати нужна русская подпись. Держим таблицу здесь, чтобы спецификация
 * профиля не зависела от того, загружен ли справочник единиц.
 */
export const UNIT_LABELS = {
  mm: 'мм', cm: 'см', m: 'м', mp: 'м.п.', m2: 'м²', m3: 'м³',
  kg: 'кг', g: 'г', rub: 'руб', pcs: 'шт', set: 'компл', deg: '°', pct: '%',
};

/** Русская подпись единицы по коду; незнакомый код возвращаем как есть. */
export function unitLabel(code, fallback = 'шт') {
  const key = String(code ?? '').trim();
  if (!key) return fallback;
  return UNIT_LABELS[key] ?? key;
}

/** Правила расчёта количества. Подписи — для интерфейса. */
export const PROFILE_SPEC_RULES = {
  length: {
    code: 'length',
    label: 'По длине профиля',
    hint: 'Количество = длина профиля в метрах × коэффициент',
    unit: 'м',
    hasFactor: true,
  },
  step: {
    code: 'step',
    label: 'По шагу вдоль профиля',
    hint: 'Количество = длина профиля / шаг, с округлением вверх',
    unit: 'шт',
    hasStep: true,
  },
  count: {
    code: 'count',
    label: 'Фиксированное количество',
    hint: 'Одно и то же число на каждый профиль',
    unit: 'шт',
    hasFactor: true,
  },
  formula: {
    code: 'formula',
    label: 'По формуле',
    hint: 'Выражение с переменными L (м), Lmm (мм), N (число профилей)',
    unit: 'шт',
    hasFormula: true,
  },
};

export const PROFILE_SPEC_RULE_CODES = Object.keys(PROFILE_SPEC_RULES);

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
 * Количество материала для одной строки спецификации профиля.
 *
 * @param {Object} row — строка: { rule, factor, stepMm, formula }
 * @param {number} lengthMm — длина профиля в мм
 * @param {{count?:number}} [opts] — count: сколько таких профилей (по умолчанию 1)
 * @returns {number} количество в единицах строки
 */
export function profileSpecQty(row, lengthMm, opts = {}) {
  const lenMm = Math.max(0, Number(lengthMm) || 0);
  const lenM = lenMm / 1000;
  const count = Math.max(1, Number(opts.count) || 1);
  const rule = PROFILE_SPEC_RULES[row?.rule] ? row.rule : 'length';

  if (rule === 'length') {
    const factor = Number(row.factor);
    return round3(lenM * (Number.isFinite(factor) ? factor : 1));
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
  // formula: L и Lmm — на один профиль, N — сколько профилей
  try {
    const v = evalFormula(row.formula, { L: lenM, Lmm: lenMm, N: count });
    return v > 0 ? round3(v) : 0;
  } catch {
    return 0;
  }
}

/** Строки спецификации профиля по номеру элемента (пустой массив, если нет). */
export function profileSpecRows(schema, elm) {
  const all = schema?.profileSpecs;
  if (!all || elm == null) return [];
  const rows = all[elm] ?? all[String(elm)];
  return Array.isArray(rows) ? rows : [];
}

/** Записать строки спецификации профиля целиком (пустой список — удалить). */
export function setProfileSpecRows(schema, elm, rows) {
  if (!schema || elm == null) return false;
  if (!schema.profileSpecs) schema.profileSpecs = {};
  const key = String(elm);
  if (!Array.isArray(rows) || rows.length === 0) {
    delete schema.profileSpecs[key];
    if (!Object.keys(schema.profileSpecs).length) delete schema.profileSpecs;
    return true;
  }
  schema.profileSpecs[key] = rows;
  return true;
}

/** Следующий свободный id строки внутри спецификации профиля. */
function nextRowId(rows) {
  let max = 0;
  for (const r of rows) {
    const m = /^ps(\d+)$/.exec(String(r?.id ?? ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return 'ps' + (max + 1);
}

/** Добавить материал в спецификацию профиля. Возвращает добавленную строку. */
export function addProfileSpecRow(schema, elm, row) {
  const rows = profileSpecRows(schema, elm).slice();
  const rule = PROFILE_SPEC_RULES[row?.rule] ? row.rule : 'length';
  const full = {
    id: nextRowId(rows),
    materialId: row?.materialId ?? null,
    name: row?.name ?? '',
    article: row?.article ?? '',
    unit: row?.unit || PROFILE_SPEC_RULES[rule].unit,
    priceCents: Math.round(Number(row?.priceCents) || 0),
    rule,
    factor: Number.isFinite(Number(row?.factor)) ? Number(row.factor) : 1,
    stepMm: Number.isFinite(Number(row?.stepMm)) ? Number(row.stepMm) : 300,
    formula: String(row?.formula ?? ''),
    note: String(row?.note ?? ''),
  };
  rows.push(full);
  setProfileSpecRows(schema, elm, rows);
  return full;
}

/** Изменить строку спецификации профиля по её id. */
export function updateProfileSpecRow(schema, elm, rowId, patch) {
  const rows = profileSpecRows(schema, elm).map((r) => {
    if (r.id !== rowId) return r;
    const next = { ...r, ...patch, id: r.id };
    if (!PROFILE_SPEC_RULES[next.rule]) next.rule = r.rule;
    return next;
  });
  setProfileSpecRows(schema, elm, rows);
  return rows.find((r) => r.id === rowId) ?? null;
}

/** Удалить строку спецификации профиля. */
export function removeProfileSpecRow(schema, elm, rowId) {
  const rows = profileSpecRows(schema, elm).filter((r) => r.id !== rowId);
  setProfileSpecRows(schema, elm, rows);
  return true;
}

/** Есть ли у элемента хоть одна строка спецификации. */
export function hasProfileSpec(schema, elm) {
  return profileSpecRows(schema, elm).length > 0;
}

/**
 * Развернуть спецификации профилей в строки спецификации изделия.
 *
 * Одинаковые материалы с одинаковым правилом и ценой складываются в одну
 * строку: в заказе нужен итог «саморез 3.9×25 — 48 шт», а не двенадцать
 * строк по числу профилей. Разные правила (длина и шаг) не смешиваем —
 * у них разный смысл количества.
 *
 * @param {Object} schema — схема изделия
 * @param {Array} profiles — профили из buildGeometry (с elm и len)
 * @param {(materialId:string)=>({name:string,article:string,unit:string,priceCents:number}|null)} lookup
 * @returns {Array<{name,article,unit,qty,unitPrice,note,kind,elmList}>}
 */
export function buildProfileSpecLines(schema, profiles, lookup) {
  if (!schema?.profileSpecs) return [];
  const groups = new Map();

  for (const prof of profiles ?? []) {
    const elm = prof?.elm;
    if (elm == null) continue;
    const rows = profileSpecRows(schema, elm);
    if (!rows.length) continue;
    const lengthMm = Math.round((Number(prof.len) || 0) * 1000);
    for (const row of rows) {
      const qty = profileSpecQty(row, lengthMm);
      if (!(qty > 0)) continue;
      const material = row.materialId ? lookup(row.materialId) : null;
      // Материал мог быть удалён из базы — тогда берём сохранённую копию
      // названия и цены, чтобы строка не пропала из заказа молча.
      const name = material?.name || row.name || 'Материал';
      const article = material?.article || row.article || '';
      const articleSupplier = material?.articleSupplier || row.articleSupplier || '';
      const unit = unitLabel(material?.unit || row.unit, 'шт');
      const priceCents = material ? (material.priceCents ?? 0) : (row.priceCents ?? 0);
      const key = [row.materialId ?? name, row.rule, row.factor, row.stepMm, row.formula, priceCents].join('|');
      const g = groups.get(key) ?? {
        name, article, articleSupplier, unit, qty: 0, unitPrice: priceCents,
        rule: row.rule, note: row.note, elmList: [],
      };
      g.qty = round3(g.qty + qty);
      g.elmList.push(prof.elm_type ? `${prof.elm_type} ${prof.pos}` : String(elm));
      groups.set(key, g);
    }
  }

  return [...groups.values()].map((g) => ({
    kind: 'profile-extra',
    name: g.name,
    article: g.article,
    articleSupplier: g.articleSupplier,
    unit: g.unit,
    qty: g.qty,
    unitPrice: g.unitPrice,
    note: g.note || `спецификация профиля: ${[...new Set(g.elmList)].join(', ')}`,
  }));
}

/** Подписи правил для выпадающего списка. */
export function profileSpecRuleOptions() {
  return PROFILE_SPEC_RULE_CODES.map((code) => ({
    code,
    label: PROFILE_SPEC_RULES[code].label,
    hint: PROFILE_SPEC_RULES[code].hint,
    unit: PROFILE_SPEC_RULES[code].unit,
  }));
}
