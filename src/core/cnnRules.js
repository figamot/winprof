/**
 * Выбор соединения между двумя элементами по правилам cat.cnns.
 *
 * Правило из базы MDM применяется к паре элементов, если:
 *   1. region правила совпадает с областью хотя бы одного элемента (0 — рама/створка/импост, 2 — накладки);
 *   2. номенклатура элемента входит в nom1 (первый элемент) или nom2 (второй) правила; пустой список = любая;
 *   3. условия selection_params: «ne» — параметр не равен значению; без comparison_type — равен.
 *      Если параметр элемента неизвестен, условие «ne» выполняется, условие «равно» — нет;
 *   4. sd2 = 1 — только для порогов (elements.threshold); sd1 = «Снаружи» — только для наружных (elements.outside);
 *   5. угол в диапазоне ahmin..ahmax, длина первого элемента в диапазоне lmin..lmax,
 *      толщина стекла — в диапазоне tmin..tmax (если tmax > 0).
 *
 * Из подходящих выбирается правило с наибольшим приоритетом: приоритет по ориентации
 * первого элемента (priorities), иначе priority; при равенстве — правило с явной номенклатурой.
 */

const toArr = (v) => (Array.isArray(v) ? v : (typeof v === 'string' && v ? JSON.parse(v) : []));

/** Нормализация правила из строки базы. */
export function normalizeRule(row) {
  return {
    ref: row.ref,
    name: row.name,
    type: row.cnn_type,
    region: Number(row.region) || 0,
    sd1: row.sd1 || 'Любая',
    sd2: Number(row.sd2) || 0,
    sz: Number(row.sz) || 0,
    priority: Number(row.priority) || 0,
    priorities: toArr(row.priorities),
    cnnElmnts: toArr(row.cnn_elmnts),
    selection: toArr(row.selection_params),
    ahmin: Number(row.ahmin ?? 0), ahmax: Number(row.ahmax ?? 360),
    amin: Number(row.amin ?? 0), amax: Number(row.amax ?? 360),
    lmin: Number(row.lmin ?? 0), lmax: Number(row.lmax ?? 10000),
    tmin: Number(row.tmin ?? 0), tmax: Number(row.tmax ?? 0),
    applying: Number(row.applying) || 0,
  };
}

/** Номенклатура из правила: nom1 или nom2 по стороне. */
function nomsOf(rule, side) {
  const key = side === 1 ? 'nom1' : 'nom2';
  return rule.cnnElmnts.filter((x) => x[key]).map((x) => x[key]);
}

/** Выполняется ли условие selection_params для элемента. */
function selectionOk(rule, elm) {
  for (const s of rule.selection) {
    const has = !!elm.params && Object.prototype.hasOwnProperty.call(elm.params, s.param);
    const eq = has && elm.params[s.param] === s.value;
    if (s.comparison_type === 'ne') {
      if (eq) return false;
    } else if (!eq) {
      return false;
    }
  }
  return true;
}

/** Угол стыка в диапазоне правила. */
function angleOk(rule, angle) {
  const a = ((angle % 360) + 360) % 360;
  return a >= rule.ahmin && a <= rule.ahmax;
}

/**
 * Подобрать правило для пары (e1 — первый элемент, e2 — второй).
 * @returns {{rule: Object, score: number}|null}
 */
export function pickRuleDetailed(rules, e1, e2, ctx = {}) {
  let best = null;
  let bestScore = -Infinity;
  for (const r of rules) {
    if (r.region !== (e1.region ?? 0) && r.region !== (e2.region ?? 0)) continue;

    const n1 = nomsOf(r, 1);
    const n2 = nomsOf(r, 2);
    if (n1.length && !n1.includes(e1.nom)) continue;
    if (n2.length && !n2.includes(e2.nom)) continue;

    if (!selectionOk(r, e1) || !selectionOk(r, e2)) continue;
    // sd2 = 1: правило только для порога — порог должен быть первым элементом пары
    if (r.sd2 === 1 && !e1.threshold) continue;
    if (r.sd1 === 'Снаружи' && !(e1.outside || e2.outside)) continue;
    if (ctx.angle !== undefined && !angleOk(r, ctx.angle)) continue;
    if (e1.length !== undefined && (e1.length < r.lmin || e1.length > r.lmax)) continue;
    if (ctx.glassThickness !== undefined && r.tmax > 0
      && (ctx.glassThickness < r.tmin || ctx.glassThickness > r.tmax)) continue;

    let pri = r.priority;
    const byOri = r.priorities.find((p) => p.orientation === e1.orientation);
    if (byOri) pri = byOri.priority;

    const specificity = (n1.length ? 1 : 0) + (n2.length ? 1 : 0);
    const score = pri * 10 + specificity;
    if (score > bestScore) { best = r; bestScore = score; }
  }
  return best ? { rule: best, score: bestScore } : null;
}

/** Правило без оценки (для совместимости). */
export function pickRule(rules, e1, e2, ctx = {}) {
  const d = pickRuleDetailed(rules, e1, e2, ctx);
  return d ? d.rule : null;
}
