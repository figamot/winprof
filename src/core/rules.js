/**
 * Интерпретатор декларативных правил расчёта.
 *
 * Правило — дерево выражений в JSON. Никакого eval и Function:
 * только операции из белого списка. Неизвестная операция или
 * выход за лимиты глубины/узлов — ошибка, а не тихий ноль.
 *
 * Выражение:
 *   5                     число
 *   "literal text"        строка (если не похожа на путь и не операция)
 *   "$.w"                 путь к данным
 *   ["mul", 2, "$.w"]     операция
 */

const BINARY = new Set(['add', 'sub', 'mul', 'div', 'mod', 'min', 'max', 'pow']);
const UNARY = new Set(['abs', 'neg', 'round', 'ceil', 'floor', 'sqrt']);
const NARY = new Set(['sum', 'avg', 'product']);

export class RuleError extends Error {
  constructor(message, path) {
    super(message);
    this.name = 'RuleError';
    this.path = path;
  }
}

const MAX_DEPTH = 64;
const MAX_NODES = 20000;

function readPath(data, path) {
  if (path === '$') return data;
  if (!path.startsWith('$.')) throw new RuleError(`bad path "${path}"`, path);
  const parts = path.slice(2).split('.');
  let cur = data;
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(part);
      if (!Number.isInteger(idx)) return undefined;
      cur = cur[idx];
    } else if (typeof cur === 'object') {
      cur = cur[part];
    } else {
      return undefined;
    }
  }
  return cur;
}

function num(v, op, path) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  if (v === undefined || v === null) throw new RuleError(`${op}: missing operand at ${path}`, path);
  if (typeof v === 'boolean') return v ? 1 : 0;
  throw new RuleError(`${op}: operand is not a number (${typeof v}) at ${path}`, path);
}

/**
 * Вычислить выражение.
 * @param {any} expr — дерево правила
 * @param {object} data — исходные данные (доступны через "$.field")
 * @param {object} [opts] — { depth, counter }
 */
export function evaluate(expr, data, opts = {}) {
  const state = { depth: 0, counter: { n: 0 }, maxNodes: opts.maxNodes ?? MAX_NODES, vars: opts.vars ?? null };
  return evalNode(expr, data, state, '$');
}

function evalNode(node, data, state, path) {
  state.counter.n += 1;
  if (state.counter.n > state.maxNodes) throw new RuleError('rule too large', path);
  if (state.depth > MAX_DEPTH) throw new RuleError('rule nested too deep', path);

  if (node === null || node === undefined) return undefined;
  if (typeof node === 'number') return Number.isFinite(node) ? node : 0;
  if (typeof node === 'boolean') return node;

  if (typeof node === 'string') {
    if (node.startsWith('$')) return readPath(data, node);
    if (state.vars && Object.prototype.hasOwnProperty.call(state.vars, node)) return state.vars[node];
    return node;
  }

  if (!Array.isArray(node) || node.length === 0) {
    throw new RuleError(`bad expression node: ${JSON.stringify(node)}`, path);
  }

  const op = node[0];
  const args = node.slice(1);
  state.depth += 1;
  try {
    if (op === 'if') {
      if (args.length < 2 || args.length > 3) throw new RuleError('if expects 2 or 3 args', path);
      const cond = evalNode(args[0], data, state, `${path}[0]`);
      const truthy = Array.isArray(cond) ? cond.length > 0 : Boolean(cond) && cond !== 0 && cond !== '';
      if (truthy) return evalNode(args[1], data, state, `${path}[1]`);
      return args.length === 3 ? evalNode(args[2], data, state, `${path}[2]`) : undefined;
    }
    if (op === 'and' || op === 'or') {
      const vals = args.map((a, i) => evalNode(a, data, state, `${path}[${i}]`));
      const truthy = (v) => (Array.isArray(v) ? v.length > 0 : Boolean(v) && v !== 0 && v !== '');
      return op === 'and' ? vals.every(truthy) : vals.some(truthy);
    }
    if (op === 'not') {
      if (args.length !== 1) throw new RuleError('not expects 1 arg', path);
      const v = evalNode(args[0], data, state, `${path}[0]`);
      return !(Array.isArray(v) ? v.length > 0 : Boolean(v) && v !== 0 && v !== '');
    }
    if (op === 'cmp') {
      // ["cmp", "gt", a, b]
      if (args.length !== 3) throw new RuleError('cmp expects [op, a, b]', path);
      const rel = args[0];
      const a = num(evalNode(args[1], data, state, `${path}[1]`), 'cmp', path);
      const b = num(evalNode(args[2], data, state, `${path}[2]`), 'cmp', path);
      switch (rel) {
        case 'gt': return a > b;
        case 'ge': return a >= b;
        case 'lt': return a < b;
        case 'le': return a <= b;
        case 'eq': return a === b;
        case 'ne': return a !== b;
        default: throw new RuleError(`cmp: unknown relation "${rel}"`, path);
      }
    }
    if (op === 'ceilTo') {
      if (args.length !== 2) throw new RuleError('ceilTo expects [value, step]', path);
      const v = num(evalNode(args[0], data, state, `${path}[0]`), 'ceilTo', path);
      const step = num(evalNode(args[1], data, state, `${path}[1]`), 'ceilTo', path);
      if (step <= 0) throw new RuleError('ceilTo: step must be > 0', path);
      return Math.ceil(v / step) * step;
    }
    if (op === 'let') {
      // ["let", {name: expr...}, body]
      if (args.length !== 2) throw new RuleError('let expects [bindings, body]', path);
      const bindings = args[0];
      if (typeof bindings !== 'object' || bindings === null) throw new RuleError('let: bindings must be object', path);
      const prevVars = state.vars;
      state.vars = { ...(prevVars || {}) };
      for (const [k, v] of Object.entries(bindings)) state.vars[k] = evalNode(v, data, state, `${path}.${k}`);
      try {
        return evalNode(args[1], data, state, `${path}[body]`);
      } finally {
        state.vars = prevVars;
      }
    }
    if (UNARY.has(op)) {
      if (args.length !== 1) throw new RuleError(`${op} expects 1 arg`, path);
      const v = num(evalNode(args[0], data, state, `${path}[0]`), op, path);
      switch (op) {
        case 'abs': return Math.abs(v);
        case 'neg': return -v;
        case 'round': return Math.round(v);
        case 'ceil': return Math.ceil(v);
        case 'floor': return Math.floor(v);
        case 'sqrt': return v < 0 ? 0 : Math.sqrt(v);
        default: throw new RuleError(`unreachable ${op}`, path);
      }
    }
    if (BINARY.has(op)) {
      if (args.length !== 2) throw new RuleError(`${op} expects 2 args`, path);
      const a = num(evalNode(args[0], data, state, `${path}[0]`), op, path);
      const b = num(evalNode(args[1], data, state, `${path}[1]`), op, path);
      switch (op) {
        case 'add': return a + b;
        case 'sub': return a - b;
        case 'mul': return a * b;
        case 'div':
          if (b === 0) throw new RuleError('div by zero', path);
          return a / b;
        case 'mod':
          if (b === 0) throw new RuleError('mod by zero', path);
          return a % b;
        case 'min': return Math.min(a, b);
        case 'max': return Math.max(a, b);
        case 'pow': return Math.pow(a, b);
        default: throw new RuleError(`unreachable ${op}`, path);
      }
    }
    if (NARY.has(op)) {
      const vals = args.map((a, i) => num(evalNode(a, data, state, `${path}[${i}]`), op, path));
      if (vals.length === 0) return op === 'product' ? 1 : 0;
      switch (op) {
        case 'sum': return vals.reduce((s, v) => s + v, 0);
        case 'avg': return vals.reduce((s, v) => s + v, 0) / vals.length;
        case 'product': return vals.reduce((s, v) => s * v, 1);
        default: throw new RuleError(`unreachable ${op}`, path);
      }
    }
    throw new RuleError(`unknown operation "${op}"`, path);
  } finally {
    state.depth -= 1;
  }
}

/** Вычислить набор правил: [{id, expr}] → {id: value} */
export function evaluateAll(rules, data) {
  const out = {};
  for (const rule of rules) {
    out[rule.id] = evaluate(rule.expr, data);
  }
  return out;
}
