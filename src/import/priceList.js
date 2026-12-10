/**
 * Импорт прайсов из CSV.
 *
 * Формат — собственный, документированный: первая строка заголовков,
 * разделитель определяется автоматически (; , \t). Цены в рублях,
 * переводятся в копейки на входе. Ошибки собираются по строкам и
 * не останавливают импорт целиком — но импорт атомарен: при ошибках
 * ничего не записывается, если opts.strict.
 */

import { toCents } from '../core/money.js';

const DELIMITERS = [';', ',', '\t'];

/** Определить разделитель по первой непустой строке */
export function detectDelimiter(text) {
  const firstLine = text.split(/\r?\n/).find((l) => l.trim()) ?? '';
  let best = ';';
  let bestCount = 0;
  for (const d of DELIMITERS) {
    const count = firstLine.split(d).length - 1;
    if (count > bestCount) { bestCount = count; best = d; }
  }
  return best;
}

/** Разбор CSV с поддержкой кавычек и удвоенных кавычек */
export function parseCsv(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const src = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') {
      // Кавычка открывает поле только в его начале; внутри уже начатого поля — это символ.
      if (field === '') inQuotes = true;
      else field += ch;
    } else if (ch === delimiter) {
      row.push(field); field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    if (row.some((c) => c.trim() !== '')) rows.push(row);
  }
  return rows;
}

/** Нормализовать заголовки: нижний регистр, без пробелов, ё→е */
const normKey = (k) => String(k)
  .trim()
  .toLowerCase()
  .replace(/²/g, '2')
  .replace(/\s+/g, '_')
  .replace(/ё/g, 'е');

const ALIASES = {
  profile: {
    id: ['id', 'код', 'шифр'],
    name: ['name', 'наименование', 'название'],
    article: ['article', 'артикул'],
    pricePerMeter: ['цена_за_м', 'цена_м', 'цена_метр', 'price'],
    weightPerMeter: ['вес_за_м', 'масса_за_м', 'вес', 'масса'],
  },
  hardware: {
    id: ['id', 'код'],
    name: ['name', 'наименование', 'название'],
    article: ['article', 'артикул'],
    pricePerItem: ['цена', 'цена_за_компл', 'price'],
    maxSashWidth: ['макс_ширина', 'макс_ширина_створки'],
    maxSashHeight: ['макс_высота', 'макс_высота_створки'],
    maxSashWeight: ['макс_вес', 'макс_вес_створки'],
  },
  glazing: {
    id: ['id', 'код'],
    name: ['name', 'наименование', 'название'],
    article: ['article', 'артикул'],
    pricePerM2: ['цена_за_м2', 'цена_м2', 'цена_кв_м', 'price'],
    weightPerM2: ['вес_за_м2', 'масса_за_м2', 'вес_м2'],
  },
};

const NUMERIC = new Set(['pricePerMeter', 'weightPerMeter', 'pricePerItem', 'maxSashWidth', 'maxSashHeight', 'maxSashWeight', 'pricePerM2', 'weightPerM2']);
const MONEY = new Set(['pricePerMeter', 'pricePerItem', 'pricePerM2']);

/**
 * Сопоставить заголовки CSV с полями сущности.
 * @returns {Record<string, number>} поле → индекс колонки
 */
export function mapHeaders(headers, kind) {
  const aliases = ALIASES[kind];
  if (!aliases) throw new Error(`неизвестный вид прайса "${kind}"`);
  const cols = {};
  const normalized = headers.map(normKey);
  for (const [field, names] of Object.entries(aliases)) {
    const idx = normalized.findIndex((h) => names.includes(h));
    if (idx >= 0) cols[field] = idx;
  }
  return cols;
}

const parseNum = (v) => {
  if (v === undefined || v === null) return undefined;
  const s = String(v).trim().replace(/\s/g, '').replace(',', '.');
  if (s === '') return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
};

/**
 * Разобрать прайс.
 * @param {string} text
 * @param {'profile'|'hardware'|'glazing'} kind
 * @returns {{items: object[], errors: object[], delimiter: string, headerMap: object}}
 */
export function parsePriceList(text, kind) {
  const delimiter = detectDelimiter(text);
  const rows = parseCsv(text, delimiter);
  if (rows.length === 0) throw new Error('пустой файл');

  const headerMap = mapHeaders(rows[0], kind);
  const errors = [];

  const required = ['id', 'name'];
  const priceField = kind === 'profile' ? 'pricePerMeter' : kind === 'hardware' ? 'pricePerItem' : 'pricePerM2';
  required.push(priceField);
  for (const f of required) {
    if (headerMap[f] === undefined) {
      throw new Error(`в заголовке нет обязательной колонки для поля "${f}"`);
    }
  }

  const items = [];
  const seen = new Set();
  for (let r = 1; r < rows.length; r += 1) {
    const row = rows[r];
    const lineNo = r + 1;
    const item = {};
    for (const [field, idx] of Object.entries(headerMap)) {
      const raw = row[idx];
      if (NUMERIC.has(field)) {
        const n = parseNum(raw);
        if (n !== undefined) item[field] = MONEY.has(field) ? toCents(n) : n;
      } else if (raw !== undefined && String(raw).trim() !== '') {
        item[field] = String(raw).trim();
      }
    }

    if (!item.id) { errors.push({ line: lineNo, field: 'id', message: 'пустой код' }); continue; }
    if (!item.name) { errors.push({ line: lineNo, field: 'name', message: 'пустое наименование' }); continue; }
    if (item[priceField] === undefined) { errors.push({ line: lineNo, field: priceField, message: 'нет цены' }); continue; }
    if (item[priceField] < 0) { errors.push({ line: lineNo, field: priceField, message: 'отрицательная цена' }); continue; }
    if (seen.has(item.id)) { errors.push({ line: lineNo, field: 'id', message: `дубликат кода "${item.id}"` }); continue; }
    seen.add(item.id);
    items.push(item);
  }

  return { items, errors, delimiter, headerMap, kind };
}