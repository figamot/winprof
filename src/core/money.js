/**
 * Денежные величины. Все суммы — целые копейки. Никаких float.
 * Округление — явное: half-up до копейки на границе операций.
 */

/** Копейки из рублёвой строки/числа: 1234.56 → 123456 */
export function toCents(value) {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new RangeError(`toCents: not a finite number: ${value}`);
    // Умножаем строково, чтобы не ловить 0.1+0.2
    return Math.round(Number((value * 100).toFixed(6)));
  }
  const s = String(value).trim().replace(/\s/g, '').replace(',', '.');
  const m = /^(-)?(\d+)(?:\.(\d{1,6}))?$/.exec(s);
  if (!m) throw new RangeError(`toCents: cannot parse money: ${value}`);
  const sign = m[1] ? -1 : 1;
  const whole = BigInt(m[2]) * 100n;
  const fracDigits = (m[3] || '').padEnd(3, '0').slice(0, 3);
  const frac = BigInt(fracDigits.slice(0, 2));
  const third = Number(fracDigits[2] || '0');
  let cents = BigInt(sign) * (whole + frac);
  if (third >= 5) cents += BigInt(sign);
  return Number(cents);
}

/** Копейки → рублёвая строка с двумя знаками: 123456 → "1234.56" */
export function fromCents(cents) {
  const c = BigInt(Math.trunc(cents));
  const sign = c < 0n ? '-' : '';
  const abs = c < 0n ? -c : c;
  const whole = abs / 100n;
  const rest = (abs % 100n).toString().padStart(2, '0');
  return `${sign}${whole}.${rest}`;
}

/**
 * Копейки → рублёвая строка с разделением тысяч: 405132604 → "4 051 326.04".
 *
 * Разряды разделяются ОБЫЧНЫМ пробелом, а не неразрывным. Причина в шрифте
 * PDF: у обычного пробела (U+0020) и неразрывного (U+00A0) один и тот же
 * глиф, а CID в документе выдаётся по глифу — обе кодовые точки получали один
 * CID, и карта /ToUnicode становилась неоднозначной: из документа все пробелы
 * извлекались как неразрывные. Обычный пробел ещё и лучше для копирования
 * текста и поиска по нему.
 *
 * @param {number} cents — целые копейки
 * @param {object} [opts]
 * @param {boolean} [opts.kopecks] — показывать копейки (по умолчанию да)
 * @returns {string}
 */
export function formatCents(cents, opts = {}) {
  const withKopecks = opts.kopecks !== false;
  const c = BigInt(Math.trunc(cents));
  const sign = c < 0n ? '−' : '';
  const abs = c < 0n ? -c : c;
  const whole = (abs / 100n).toString();
  const rest = (abs % 100n).toString().padStart(2, '0');
  // Группируем по три разряда справа налево.
  const groups = [];
  for (let i = whole.length; i > 0; i -= 3) {
    groups.unshift(whole.slice(Math.max(0, i - 3), i));
  }
  return `${sign}${groups.join(' ')}${withKopecks ? `.${rest}` : ''}`;
}

/** Умножить цену (коп) на количество (может быть дробным) с округлением half-up */
export function multiply(unitCents, qty) {
  const q = Number(qty);
  if (!Number.isFinite(q)) throw new RangeError(`multiply: bad qty ${qty}`);
  const scaled = unitCents * q;
  return Math.round(scaled + Number.EPSILON);
}

/** Применить процент к сумме: percent может быть отрицательным (скидка) */
export function applyPercent(cents, percent) {
  const p = Number(percent);
  if (!Number.isFinite(p)) throw new RangeError(`applyPercent: bad percent ${percent}`);
  const factor = 1 + p / 100;
  const r = cents * factor;
  return Math.round(r + Number.EPSILON);
}

/** Округление до заданного шага в копейках, half-up */
export function roundToStep(cents, stepCents) {
  const step = Math.trunc(stepCents);
  if (step <= 0) return Math.trunc(cents);
  return Math.round(cents / step) * step;
}

/** Сумма массива копеек без переполнения разрядности */
export function sumCents(list) {
  let total = 0n;
  for (const v of list) total += BigInt(Math.trunc(v));
  return Number(total);
}

/** НДС из суммы: вернуть {net, vat, gross} для ставки в процентах */
export function vatFromGross(grossCents, ratePercent) {
  const rate = Number(ratePercent) / 100;
  const net = Math.round(grossCents / (1 + rate));
  return { net, vat: grossCents - net, gross: grossCents };
}

/** НДС сверху: вернуть {net, vat, gross} */
export function vatFromNet(netCents, ratePercent) {
  const vat = Math.round((netCents * Number(ratePercent)) / 100);
  return { net: netCents, vat, gross: netCents + vat };
}
