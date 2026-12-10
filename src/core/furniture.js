/**
 * Расчёт оконной фурнитуры.
 *
 * Фурнитура — это не одна позиция, а набор: состав зависит от типа открывания,
 * габаритов створки, её веса и стороны петель. Каталог наборов хранит состав
 * (`specification`) и правила применимости (`specification_restrictions`,
 * `open_tunes`), а этот модуль разворачивает состав в спецификацию.
 *
 * Готовых библиотек для такой задачи нет: правила принадлежат производителям
 * фурнитуры (GU, Roto, Maco…) и публикуются каталогами, а не кодом. Поэтому
 * движок свой — он маленький, потому что структура каталога уже задаёт форму
 * вычисления. Подробности и модель данных эталона — в docs/furniture-research.md.
 *
 * Модуль чистый: данные приходят аргументами, БД и сети внутри нет. Так его
 * можно проверять тестами и считать на клиенте, как elementSpec.js.
 */

// ─── Чтение полей ────────────────────────────────────────────────────

/**
 * Прочитать поле, которое может быть записано в двух стилях.
 *
 * Каталог фурнитуры и таблицы БД отдают `snake_case` (`flap_weight_max`), а
 * внутри приложения принят `camelCase` (`flapWeightMax`). Движок принимает
 * оба варианта: иначе любая загрузка из БД молча давала бы нули, и отладка
 * такого расхождения стоит часов.
 *
 * @param {object} obj
 * @param {string} camel — имя в стиле приложения
 * @param {string} snake — имя в стиле каталога
 * @param {*} [fallback]
 */
export function pickField(obj, camel, snake, fallback = undefined) {
  if (!obj) return fallback;
  if (obj[camel] !== undefined && obj[camel] !== null) return obj[camel];
  if (obj[snake] !== undefined && obj[snake] !== null) return obj[snake];
  return fallback;
}

// ─── Стороны ─────────────────────────────────────────────────────────

/**
 * Стороны элемента и ось, по которой меряется длина.
 *
 * Оси проверены расчётом на эталоне, а не выведены из названий сторон.
 * Створка 882×1133 из изделия «Окно со створкой», набор `FN_GU DK`:
 *
 *   side 1, диапазон 751…1000  → эталон взял планку ножниц 751-1000  → 882
 *   side 3, диапазон 651…1060  → эталон взял запор 530/2            → 882
 *   side 2, диапазон 1101…1350 → эталон взял запор 740/2            → 1133
 *   side 4, диапазон 751…3000  → эталон взял микролифт              → 1133
 *
 * Отсюда: нечётные стороны меряются шириной, чётные — высотой. Обратное
 * прочтение (нечётные высотой) даёт 2 попадания из 5, это прочтение — 5 из 5.
 *
 * Физически это значит, что стороны нумеруются по рёбрам против часовой
 * стрелки от нижнего: 1 низ, 2 правое, 3 верх, 4 левое. Для отбора варианта
 * важна только ось, поэтому имена оставлены привычные.
 */
export const FURN_SIDES = [
  { code: 1, name: 'Нижняя', axis: 'width', short: 'низ' },
  { code: 2, name: 'Правая', axis: 'height', short: 'прав' },
  { code: 3, name: 'Верхняя', axis: 'width', short: 'верх' },
  { code: 4, name: 'Левая', axis: 'height', short: 'лев' },
];

/** Название стороны по коду. */
export function furnSideName(code) {
  return FURN_SIDES.find((s) => s.code === Number(code))?.name ?? `сторона ${code}`;
}

/**
 * Длина стороны в миллиметрах.
 *
 * @param {number} side — код стороны 1…4
 * @param {{width?:number, height?:number}} dims — габарит элемента, мм
 * @returns {number|null} null, если сторона неизвестна
 */
export function sideLength(side, dims) {
  const s = FURN_SIDES.find((x) => x.code === Number(side));
  if (!s) return null;
  const value = s.axis === 'width' ? dims?.width : dims?.height;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

// ─── Сторона петель ──────────────────────────────────────────────────

/**
 * Признаки левой и правой детали в названии.
 *
 * Каталог хранит обе детали пары отдельными строками: в наборе «петли нижние»
 * `elm=1` — «опора нижняя **левая**» и «створная часть **левые**», `elm=2` —
 * правые. Ни `side`, ни `left_right` у этих строк не заполнены, поэтому
 * единственный признак стороны — само название детали.
 *
 * Проверено на эталоне: изделие «Ш1/08» с двумя створками, одна с
 * направлением «Левое», другая «Правое», даёт два комплекта по 16 строк —
 * в первом детали «левая/левые», во втором «правая/правые». У изделия
 * «Ш1/05» направление пустое, и эталон берёт правые.
 */
const LEFT_PART = /(^|[^а-яё])(левая|левые|левый|левое|лев\.)([^а-яё]|$)/i;
const RIGHT_PART = /(^|[^а-яё])(правая|правые|правый|правое|прав\.)([^а-яё]|$)/i;

/**
 * Сторона, к которой относится деталь по её названию.
 *
 * @param {string} name
 * @returns {'left'|'right'|null} null — деталь не парная
 */
export function partSide(name) {
  const text = String(name ?? '');
  const left = LEFT_PART.test(text);
  const right = RIGHT_PART.test(text);
  // «левая/правая» одновременно в названии не встречается, но если встретится —
  // считаем деталь непарной, чтобы не отбросить нужную
  if (left && right) return null;
  if (left) return 'left';
  if (right) return 'right';
  return null;
}

/**
 * Подходит ли деталь под сторону петель.
 *
 * Непарные детали подходят всегда: они ставятся на створку независимо от
 * того, с какой стороны петли.
 *
 * @param {string} name — название детали
 * @param {'left'|'right'|null} [hingeSide] — сторона петель; null — не фильтровать
 * @returns {boolean}
 */
export function partFitsHingeSide(name, hingeSide) {
  if (!hingeSide) return true;
  const side = partSide(name);
  if (!side) return true;
  return side === hingeSide;
}

// ─── Типы открывания ─────────────────────────────────────────────────

/**
 * Типы открывания, которые встречаются в каталоге.
 *
 * Список нужен интерфейсу для выбора; движок сравнивает строки как есть, а не
 * по этому перечню — в каталоге могут появиться новые значения, и жёсткая
 * проверка по списку их бы отбросила.
 */
export const FURN_OPEN_TYPES = [
  'Глухое',
  'Поворотное',
  'Поворотно-откидное',
  'Откидное',
  'Фрамуга',
  'Штульп',
  'Раздвижное',
];

// ─── Применимость набора ─────────────────────────────────────────────

/**
 * Подходит ли набор под условия изделия.
 *
 * Возвращает не только «да/нет», но и причины отказа: без них пользователь
 * видит пустой список и не понимает, почему ни один набор не подошёл.
 *
 * Про тип открывания отдельно. В каталоге есть поле `open_type`, но доверять
 * ему нельзя: у набора `VAR-00080 «0_FR_П/О»` (поворотно-откидной по
 * названию) там записано «Глухое», и так у 65 из 78 наборов. Поэтому отбор по
 * типу открывания выключен и включается только явным `strictOpenType` —
 * иначе проверка отбросила бы заведомо подходящие наборы. Настоящий тип
 * открывания задаётся у створки изделия, а не в каталоге.
 *
 * @param {object} set — набор каталога
 * @param {object} params — условия
 * @param {string} [params.systemRef] — фурнитурная система (папка каталога)
 * @param {string} [params.openType] — тип открывания
 * @param {boolean} [params.strictOpenType] — сверять тип открывания с каталогом
 * @param {number} [params.weight] — вес створки, кг
 * @param {number} [params.sideCount] — число сторон запирания
 * @param {boolean} [params.leftRight] — сторона петель
 * @param {boolean} [params.sliding] — раздвижное
 * @returns {{ok:boolean, reasons:string[]}}
 */
export function setApplies(set, params = {}) {
  if (!set) return { ok: false, reasons: ['набор не задан'] };
  const reasons = [];

  if (pickField(set, 'isSet', 'is_set', true) === false) reasons.push('это папка, а не набор');

  const wantSystem = params.systemRef ?? null;
  const setSystem = pickField(set, 'systemRef', 'system_ref', null);
  if (wantSystem && setSystem && String(wantSystem) !== String(setSystem)) {
    reasons.push('другая фурнитурная система');
  }

  if (params.strictOpenType) {
    const wantType = String(params.openType ?? '').trim();
    const setType = String(pickField(set, 'openType', 'open_type', '') ?? '').trim();
    if (wantType && setType && wantType !== setType) {
      reasons.push(`тип открывания «${setType}», а нужен «${wantType}»`);
    }
  }

  // Вес — верхняя граница набора. Набор «до 100 кг» не годится для створки
  // 130 кг, но подходит для 80 кг; выбор среди подходящих — в selectFurnSet.
  const weight = Number(params.weight);
  const maxWeight = Number(pickField(set, 'flapWeightMax', 'flap_weight_max', 0));
  if (Number.isFinite(weight) && weight > 0 && Number.isFinite(maxWeight) && maxWeight > 0) {
    if (weight > maxWeight) reasons.push(`вес ${weight} кг больше предела ${maxWeight} кг`);
  }

  const wantSides = params.sideCount;
  const setSides = Number(pickField(set, 'sideCount', 'side_count', 0));
  if (wantSides != null && Number.isFinite(Number(wantSides)) && Number(setSides) > 0
    && Number(wantSides) !== Number(setSides)) {
    reasons.push(`сторон запирания ${setSides}, а нужно ${wantSides}`);
  }

  // Зеркальность: левый и правый наборы не взаимозаменяемы.
  const setLeftRight = pickField(set, 'leftRight', 'left_right', null);
  if (params.leftRight != null && setLeftRight != null) {
    if (Boolean(params.leftRight) !== Boolean(setLeftRight)) reasons.push('другая сторона петель');
  }

  if (pickField(set, 'isSliding', 'is_sliding', false) && !params.sliding) {
    reasons.push('набор для раздвижного открывания');
  }

  return { ok: reasons.length === 0, reasons };
}

/**
 * Подобрать набор из каталога.
 *
 * Среди подходящих берём набор с наименьшим предельным весом, который ещё
 * покрывает створку: для 80 кг лучше набор «до 100 кг», чем «до 160 кг» —
 * второй дороже и в нём лишние детали для тяжёлых створок.
 *
 * @param {object[]} sets
 * @param {object} params — как у setApplies
 * @returns {{set:object|null, candidates:object[], rejected:{set:object,reasons:string[]}[]}}
 */
export function selectFurnSet(sets, params = {}) {
  const candidates = [];
  const rejected = [];
  for (const set of sets ?? []) {
    const verdict = setApplies(set, params);
    if (verdict.ok) candidates.push(set);
    else rejected.push({ set, reasons: verdict.reasons });
  }
  const limitOf = (s) => {
    const n = Number(pickField(s, 'flapWeightMax', 'flap_weight_max', 0));
    return Number.isFinite(n) && n > 0 ? n : Infinity;
  };
  candidates.sort((a, b) => limitOf(a) - limitOf(b));
  return { set: candidates[0] ?? null, candidates, rejected };
}

// ─── Ограничения открывания ──────────────────────────────────────────

/**
 * Проверить, допустимо ли открывание на сторонах элемента.
 *
 * `open_tunes` описывает, какие открывания доступны на каждой стороне и при
 * какой длине. Нулевые границы означают «без ограничения» — в каталоге так
 * записаны стороны, где открывание не нормируется.
 *
 * @param {object[]} tunes
 * @param {{width?:number, height?:number}} dims
 * @param {{arched?:boolean}} [opts]
 * @returns {{ok:boolean, problems:{side:number, reason:string, tune:object}[]}}
 */
export function checkOpenTunes(tunes, dims, opts = {}) {
  const problems = [];
  for (const tune of tunes ?? []) {
    if (!tune || tune.side == null) continue;
    const len = sideLength(tune.side, dims);
    if (len == null) continue;

    const min = Number(tune.lmin) || 0;
    const maxRaw = Number(tune.lmax);
    const max = Number.isFinite(maxRaw) && maxRaw > 0 ? maxRaw : Infinity;
    // Обе границы нулевые — сторона не ограничена
    const bounded = min > 0 || max !== Infinity;
    if (bounded && (len < min || len > max)) {
      // Причину различаем: «длиннее предела» и «короче минимума» — разные
      // ошибки, и в конструкторе они подписаны по-разному.
      const exceeds = len > max;
      problems.push({
        side: Number(tune.side),
        kind: exceeds ? 'max' : 'min',
        length: Math.round(len),
        limit: { min, max },
        reason: `на стороне «${furnSideName(tune.side)}» длина ${Math.round(len)} мм `
          + `вне допустимых ${min}…${max === Infinity ? '∞' : max} мм`,
        tune,
      });
      continue;
    }
    if (opts.arched && tune.outline != null && Number(tune.outline) === 0) {
      problems.push({
        side: Number(tune.side),
        kind: 'arched',
        reason: `на стороне «${furnSideName(tune.side)}» открывание не для арочного профиля`,
        tune,
      });
    }
  }
  return { ok: problems.length === 0, problems };
}

/**
 * Коды, которые означают ОШИБКУ подбора фурнитуры, а не замечание.
 *
 * Отдельный список нужен, чтобы заказ и конструктор понимали «есть ошибки»
 * одинаково: ошибка — это когда окно так не работает (створка не влезает в
 * фурнитуру, фурнитура не задана), а не когда что-то не посчиталось по цене.
 */
export const FURN_ERROR_CODES = new Set([
  'furn_width_exceeded',
  'furn_height_exceeded',
  'furn_width_too_small',
  'furn_height_too_small',
  'furn_weight_exceeded',
  'furn_open_tune',
  'furn_preset_missing',
  'furn_set_missing',
  'furn_contour_empty',
]);

/** Является ли предупреждение ошибкой подбора фурнитуры. */
export function isFurnError(code) {
  return FURN_ERROR_CODES.has(String(code ?? ''));
}

/**
 * Допустимые размеры створки для набора фурнитуры — по осям, а не по сторонам.
 *
 * `open_tunes` задаёт диапазон для каждой из четырёх сторон: нижняя и верхняя
 * меряются шириной, правая и левая — высотой. Пользователю же важны две
 * величины: ширина и высота створки. Поэтому диапазоны сторон одного
 * направления сводим в один — створка должна пройти по каждой нормируемой
 * стороне, значит берём пересечение.
 *
 * Сторона с нулевыми границами не нормируется и в пересечение не входит:
 * иначе «без ограничения» обнулило бы предел, заданный на парной стороне.
 *
 * @param {object[]} tunes — строки furn_open_tunes
 * @returns {{width: {min:number, max:number}, height: {min:number, max:number}}}
 *   max = Infinity, если предел не задан
 */
export function furnLimitRanges(tunes) {
  const out = {
    width: { min: 0, max: Infinity },
    height: { min: 0, max: Infinity },
  };
  for (const tune of tunes ?? []) {
    if (!tune || tune.side == null) continue;
    const axis = FURN_SIDES.find((s) => s.code === Number(tune.side))?.axis;
    if (!axis) continue;

    const min = Number(tune.lmin) || 0;
    const maxRaw = Number(tune.lmax);
    const max = Number.isFinite(maxRaw) && maxRaw > 0 ? maxRaw : Infinity;
    // Обе границы нулевые (или max = 0) — сторона не нормируется
    if (min <= 0 && max === Infinity) continue;

    out[axis].min = Math.max(out[axis].min, min);
    out[axis].max = Math.min(out[axis].max, max);
  }
  // Пересечение пусто (min > max) — значит требования сторон противоречат
  // друг другу; такое возможно только при ошибке в каталоге. Отдаём как есть,
  // проверка тогда сработает на любой створке — это лучше, чем молчать.
  return out;
}

/**
 * Проверить створку по допустимым размерам и весу фурнитуры.
 *
 * Сообщения — то, что увидит пользователь в конструкторе: «превышена ширина
 * створки», «превышена высота створки», «превышен допустимый вес створки».
 * В скобках — фактические значения и предел, иначе непонятно, что править.
 *
 * @param {object} params
 * @param {number} [params.width] — ширина створки, мм
 * @param {number} [params.height] — высота створки, мм
 * @param {number} [params.weight] — вес створки, кг
 * @param {object[]} [params.tunes] — ограничения открывания (open_tunes)
 * @param {number} [params.maxWeight] — предел веса, кг
 * @param {string} [params.presetName] — название фурнитуры для подписи
 * @returns {{ok:boolean, problems:object[]}}
 */
export function checkSashLimits(params = {}) {
  const problems = [];
  const limits = furnLimitRanges(params.tunes);
  const name = String(params.presetName ?? '').trim();
  const suffix = name ? ` (фурнитура «${name}»)` : '';

  const check = (value, axis) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return; // размер неизвестен — не проверяем
    const lim = limits[axis];
    const label = axis === 'width' ? 'ширина' : 'высота';

    if (lim.max !== Infinity && n > lim.max) {
      problems.push({
        code: axis === 'width' ? 'furn_width_exceeded' : 'furn_height_exceeded',
        dimension: axis,
        value: n,
        limit: lim.max,
        message: `Превышена ${label} створки: ${Math.round(n)} мм `
          + `при пределе ${Math.round(lim.max)} мм${suffix}`,
      });
    } else if (lim.min > 0 && n < lim.min) {
      problems.push({
        code: axis === 'width' ? 'furn_width_too_small' : 'furn_height_too_small',
        dimension: axis,
        value: n,
        limit: lim.min,
        message: `Недостаточная ${label} створки: ${Math.round(n)} мм `
          + `при минимуме ${Math.round(lim.min)} мм${suffix}`,
      });
    }
  };

  check(params.width, 'width');
  check(params.height, 'height');

  // Вес: 0 и пусто означают «неизвестен» — это не превышение, о нём отдельное
  // предупреждение. Предел 0 — не задан.
  const maxWeight = Number(params.maxWeight);
  const weight = Number(params.weight);
  if (Number.isFinite(maxWeight) && maxWeight > 0 && Number.isFinite(weight) && weight > 0
    && weight > maxWeight) {
    problems.push({
      code: 'furn_weight_exceeded',
      value: weight,
      limit: maxWeight,
      message: `Превышен допустимый вес створки: ${Math.round(weight * 10) / 10} кг `
        + `при пределе ${maxWeight} кг${suffix}`,
    });
  }

  return { ok: problems.length === 0, problems };
}

// ─── Правила применимости строк состава ──────────────────────────────

/** Ключ строки состава: слот набора + подвариант. */
export function specRowKey(elm, dop) {
  return `${Number(elm) || 0}|${Number(dop) || 0}`;
}

/**
 * Собрать ограничения в индекс по строке состава.
 *
 * @param {object[]} restrictions
 * @returns {Map<string, object[]>}
 */
export function indexRestrictions(restrictions) {
  const map = new Map();
  for (const r of restrictions ?? []) {
    if (!r) continue;
    const key = specRowKey(r.elm, r.dop);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(r);
  }
  return map;
}

/**
 * Подходит ли ограничение под габариты.
 *
 * @param {object} restriction
 * @param {{width?:number, height?:number}} dims
 * @param {{arched?:boolean}} [opts]
 * @returns {boolean}
 */
export function restrictionMatches(restriction, dims, opts = {}) {
  if (!restriction) return false;
  const len = sideLength(restriction.side, dims);
  if (len == null) return false;

  const min = Number(restriction.lmin) || 0;
  const maxRaw = Number(restriction.lmax);
  const max = Number.isFinite(maxRaw) && maxRaw > 0 ? maxRaw : Infinity;
  if (len < min || len > max) return false;

  // Арочный профиль: часть деталей для него не применяется
  if (opts.arched && Number(pickField(restriction, 'forDirectProfileOnly', 'for_direct_profile_only', 0)) === 1) {
    return false;
  }

  return true;
}

/**
 * Проходит ли строка состава отбор по весу створки.
 *
 * Вынесено отдельно, потому что этот признак наследуют строки-спутники:
 * шурупы и подкладки заведены отдельными строками с `dop > 0` и своего
 * ограничения по весу не имеют, но ставить их нужно только вместе с основной
 * деталью. Без наследования шурупы крепления разгружателя попадали бы в
 * спецификацию лёгкой створки, где самого разгружателя нет.
 *
 * @param {object} row
 * @param {number} [weight]
 * @returns {boolean}
 */
export function rowPassesWeight(row, weight) {
  const w = Number(weight);
  if (!Number.isFinite(w) || w <= 0) return true;
  const minW = Number(pickField(row, 'flapWeightMin', 'flap_weight_min', 0));
  const maxW = Number(pickField(row, 'flapWeightMax', 'flap_weight_max', 0));
  if (Number.isFinite(minW) && minW > 0 && w < minW) return false;
  if (Number.isFinite(maxW) && maxW > 0 && w > maxW) return false;
  return true;
}

/**
 * Применима ли строка состава и сколько раз.
 *
 * Возвращает количество применений, а не булево: одна и та же строка может
 * подойти на нескольких сторонах, и тогда деталь ставится на каждую. Политика
 * задаётся аргументом, потому что из каталога нельзя однозначно вывести,
 * суммировать ли по сторонам — это проверяется расчётом на эталоне.
 *
 * @param {object} row — строка specification
 * @param {Map<string,object[]>} restrictionIndex
 * @param {{width?:number, height?:number}} dims
 * @param {{arched?:boolean, multiSide?:'per-side'|'once', weight?:number}} [opts]
 * @returns {number} 0 — не применять, 1 — применить один раз, N — на N сторон
 */
export function specRowMultiplicity(row, restrictionIndex, dims, opts = {}) {
  if (!row) return 0;

  // Отбор по весу створки: часть деталей ставится только на тяжёлые створки
  if (!rowPassesWeight(row, opts.weight)) return 0;

  const list = restrictionIndex?.get(specRowKey(row.elm, row.dop)) ?? [];
  // Ограничений нет — строка применяется всегда
  if (!list.length) return 1;

  const matched = list.filter((r) => restrictionMatches(r, dims, opts));
  if (!matched.length) return 0;
  if (opts.multiSide === 'once') return 1;
  // Считаем по числу разных сторон: два ограничения на одну сторону — это
  // всё ещё одна установка, а не две.
  return new Set(matched.map((r) => Number(r.side))).size;
}

// ─── Разворот состава ────────────────────────────────────────────────

/**
 * Развернуть состав набора в строки спецификации.
 *
 * Вложенные наборы (`nom` ссылается на другой набор) разворачиваются
 * рекурсивно: в каталоге так устроены составные комплекты — например, набор
 * «0_FR_П/О» включает набор «Ручки оконные».
 *
 * @param {object} input
 * @param {object} input.set — выбранный набор
 * @param {object[]} input.spec — строки specification этого набора
 * @param {object[]} [input.restrictions] — specification_restrictions
 * @param {Map<string,object>} [input.nested] — ref → {set, spec, restrictions}
 *   для вложенных наборов
 * @param {(ref:string)=>({name?:string, article?:string, unit?:string, priceCents?:number}|null)} [input.lookup]
 *   — данные детали по ссылке
 * @param {{width?:number, height?:number}} [input.dims]
 * @param {number} [input.weight]
 * @param {{arched?:boolean, multiSide?:'per-side'|'once', depth?:number}} [input.opts]
 * @returns {{lines:object[], problems:object[], usedSets:string[]}}
 */
export function expandFurnSpec(input = {}) {
  const {
    set, spec, restrictions = [], nested = new Map(), lookup = () => null,
    dims = {}, weight, opts = {},
  } = input;

  const lines = [];
  const problems = [];
  const usedSets = [];
  const maxDepth = Number(opts.maxDepth) || 8;

  const walk = (currentSet, currentSpec, currentRestrictions, depth, path) => {
    if (depth > maxDepth) {
      problems.push({ code: 'depth', reason: `слишком глубокая вложенность наборов: ${path.join(' → ')}` });
      return;
    }
    if (currentSet?.ref) usedSets.push(currentSet.ref);

    const index = indexRestrictions(currentRestrictions);

    // Применимость основной детали слота. Строки-спутники (`dop > 0`:
    // шурупы, подкладки, ответные планки) своего ограничения не имеют и
    // должны следовать за основной деталью того же слота `elm` — и по весу,
    // и по размеру.
    //
    // Без учёта размера получалось так: в слоте 1…6 лежат шесть вариантов
    // передачи (по длине стороны), а рядом с каждым — своя ответная планка
    // без ограничений. Разворот включал планки ВСЕХ вариантов, хотя
    // применима только одна передача. На створке 882×1133 выходило 18 планок
    // вместо 6 по эталону.
    const baseApplicable = new Map();
    for (const row of currentSpec ?? []) {
      const elm = Number(row?.elm) || 0;
      const dop = Number(row?.dop) || 0;
      if (dop !== 0) continue;
      baseApplicable.set(
        elm,
        specRowMultiplicity(row, index, dims, { ...opts, weight }) > 0,
      );
    }

    for (const row of currentSpec ?? []) {
      const elm = Number(row?.elm) || 0;
      const dop = Number(row?.dop) || 0;
      // Спутник без своей основной детали ставить не с чем
      if (dop > 0 && baseApplicable.get(elm) === false) continue;

      const times = specRowMultiplicity(row, index, dims, { ...opts, weight });
      if (!times) continue;

      const ref = row.nom;
      if (!ref) continue;

      // Ссылка может вести на вложенный набор — тогда идём внутрь
      const child = nested.get?.(ref);
      if (child) {
        walk(child.set ?? { ref }, child.spec ?? [], child.restrictions ?? [],
          depth + 1, [...path, child.set?.name || ref]);
        continue;
      }

      const info = lookup(ref) ?? null;

      // Сторона петель: из пары «левая/правая» берём только нужную деталь.
      // Название — единственный признак стороны в каталоге, см. partSide.
      if (!partFitsHingeSide(info?.name, opts.hingeSide)) continue;

      const baseQty = Number(row.quantity) || 0;
      if (!(baseQty > 0)) continue;

      // Длинномерные детали: количество = длина × коэффициент. Длину берём
      // по стороне ограничения, иначе по стороне строки, иначе по высоте.
      const coefficient = Number(pickField(row, 'coefficient', 'coefficient', 0)) || 0;
      let qty = baseQty * times;
      let lengthMm = null;
      if (coefficient > 0) {
        const side = Number(row.side) || null;
        lengthMm = side ? sideLength(side, dims) : null;
        if (lengthMm == null) lengthMm = Number(dims.height) || 0;
        qty = baseQty * coefficient * (lengthMm / 1000) * times;
      }

      lines.push({
        ref,
        name: info?.name ?? null,
        article: info?.article ?? '',
        unit: info?.unit ?? 'шт',
        qty: round3(qty),
        unitPrice: Number(info?.priceCents) || 0,
        elm: Number(row.elm) || 0,
        dop: Number(row.dop) || 0,
        side: Number(row.side) || 0,
        lengthMm,
        source: currentSet?.name ?? '',
      });
    }
  };

  walk(set ?? {}, spec ?? [], restrictions, 0, [set?.name || 'набор']);

  return { lines: mergeFurnLines(lines), problems, usedSets: [...new Set(usedSets)] };
}

/** Округлить до тысячных — так же, как остальные количества в спецификации. */
function round3(value) {
  const n = Number(value) || 0;
  return Math.round(n * 1000) / 1000;
}

/**
 * Свернуть строки по ссылке на деталь.
 *
 * Одна и та же деталь приходит из разных мест набора: например, шурупы
 * ставятся и на угловую передачу, и на ответку. В спецификации это одна
 * строка с суммарным количеством, а не несколько одинаковых.
 *
 * `ref` сохраняется: по нему строка связывается с номенклатурой, и без него
 * сверка со спецификацией эталона невозможна.
 *
 * @param {object[]} lines
 * @returns {object[]}
 */
export function mergeFurnLines(lines) {
  const byRef = new Map();
  for (const line of lines ?? []) {
    const key = line.ref;
    const existing = byRef.get(key);
    if (!existing) {
      byRef.set(key, { ...line, where: [line.source].filter(Boolean) });
      continue;
    }
    existing.qty = round3(existing.qty + line.qty);
    if (line.source && !existing.where.includes(line.source)) existing.where.push(line.source);
  }
  return [...byRef.values()].map((line) => ({
    kind: 'furniture',
    ref: line.ref,
    name: line.name || line.ref,
    article: line.article || '',
    unit: line.unit,
    qty: line.qty,
    unitPrice: line.unitPrice,
    sum: Math.round(line.qty * line.unitPrice),
    note: line.where.length ? `фурнитура: ${line.where.join(', ')}` : 'фурнитура',
  }));
}

// ─── Полный расчёт ───────────────────────────────────────────────────

/**
 * Подобрать набор и развернуть его состав — одним вызовом.
 *
 * Это точка входа для сервера и интерфейса: остальные функции модуля нужны,
 * чтобы каждый шаг можно было проверить отдельно.
 *
 * @param {object} input
 * @param {object[]} input.sets — каталог наборов
 * @param {Map<string,object>} input.nested — вложенные наборы по ссылке
 * @param {(ref:string)=>object|null} [input.lookup] — данные детали
 * @param {object} input.params — условия подбора (см. setApplies)
 * @param {{width?:number, height?:number}} input.dims — габарит створки, мм
 * @param {object[]} [input.openTunes] — ограничения открывания выбранного набора
 * @param {object} [input.opts]
 * @returns {{set:object|null, lines:object[], problems:object[], rejected:object[]}}
 */
export function calcFurniture(input = {}) {
  const { sets = [], nested = new Map(), lookup = () => null, params = {}, dims = {}, opts = {} } = input;

  const chosen = selectFurnSet(sets, params);
  if (!chosen.set) {
    return {
      set: null,
      lines: [],
      problems: [{ code: 'no-set', reason: 'подходящий набор фурнитуры не найден' }],
      rejected: chosen.rejected,
    };
  }

  const problems = [];

  // Открывание проверяем до разворота состава: если оно недопустимо, считать
  // спецификацию бессмысленно — детали будут те, но окно так не откроется.
  const tunes = input.openTunes ?? pickField(chosen.set, 'openTunes', 'open_tunes', []) ?? [];
  const tuneCheck = checkOpenTunes(tunes, dims, opts);
  if (!tuneCheck.ok) problems.push(...tuneCheck.problems.map((p) => ({ code: 'open-tune', ...p })));

  const expanded = expandFurnSpec({
    set: chosen.set,
    spec: pickField(chosen.set, 'specification', 'specification', []) ?? [],
    restrictions: pickField(chosen.set, 'specificationRestrictions', 'specification_restrictions', []) ?? [],
    nested,
    lookup,
    dims,
    weight: params.weight,
    opts,
  });

  return {
    set: chosen.set,
    lines: expanded.lines,
    problems: [...problems, ...expanded.problems],
    rejected: chosen.rejected,
  };
}
