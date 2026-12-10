/**
 * Агрегация спецификаций: одинаковый материал — одна строка.
 *
 * В спецификации изделия один и тот же материал приходит из разных мест:
 * стеклопакет — по строке на каждую полость, фурнитура — по строке на створку,
 * приставной профиль — по строке на сторону, материалы спецификации элемента —
 * по строке на деталь. Для закупки нужен итог: «саморез 3,5×32 — 59 шт», а не
 * двадцать строк по одной штуке.
 *
 * Ключ строки — артикул (или наименование, если артикула нет), единица
 * измерения и цена. Разные цены не смешиваем: у одного артикула может быть
 * несколько поставщиков с разной ценой, и это разные позиции закупки.
 */

/** Округление количества до тысячных: миллиметры и метры не должны «плыть». */
const round3 = (v) => Math.round(v * 1000) / 1000;
/**
 * Ключ, по которому строки считаются одной позицией.
 *
 * @param {{article?:string, name?:string, unit?:string, unitPrice?:number}} line
 * @returns {string}
 */
export function specLineKey(line) {
  const article = String(line?.article ?? '').trim();
  // Артикул надёжнее наименования: у «Профиль рамы 66/78» бывает несколько
  // артикулов с разной ценой, и наоборот — одно наименование у разных марок.
  const id = article || String(line?.name ?? '').trim();
  const unit = String(line?.unit ?? '').trim();
  const price = Number(line?.unitPrice) || 0;
  return `${id}|${unit}|${price}`;
}

/**
 * Слить одинаковые строки спецификации изделия.
 *
 * Количество складывается, сумма пересчитывается от общего количества: одна
 * строка — одна цена, и сумма должна с ней сходиться. Исходные строки не
 * меняются.
 *
 * Подробности (примечание, мета) сохраняются: у стеклопакетов в `meta.panels`
 * остаётся список полостей с размерами, иначе из спецификации пропала бы
 * раскройная ведомость.
 *
 * @param {Array} lines — строки спецификации
 * @returns {Array} агрегированные строки в порядке первого появления
 */
export function aggregateSpecLines(lines) {
  const groups = new Map();

  for (const line of lines ?? []) {
    if (!line) continue;
    const key = specLineKey(line);
    const qty = Number(line.qty) || 0;
    // Сумму берём из строки, если она есть: в сохранённом заказе каждая строка
    // уже округлена до копейки, и складывать надо именно округлённые значения.
    // Пересчёт «количество × цена» от общей суммы дал бы расхождение в копейки.
    const lineSum = line.sum !== undefined && line.sum !== null
      ? Number(line.sum) || 0
      : Math.round(qty * (Number(line.unitPrice) || 0));
    const g = groups.get(key);

    if (!g) {
      groups.set(key, {
        ...line,
        qty,
        sum: lineSum,
        // Сколько исходных строк слилось: нужно для подписи и для отладки
        merged: 1,
        notes: line.note ? [line.note] : [],
        metas: line.meta ? [line.meta] : [],
        kinds: line.kind ? [line.kind] : [],
      });
      continue;
    }

    g.qty = round3(g.qty + qty);
    g.sum += lineSum;
    g.merged += 1;
    if (line.note && !g.notes.includes(line.note)) g.notes.push(line.note);
    if (line.meta) g.metas.push(line.meta);
    if (line.kind && !g.kinds.includes(line.kind)) g.kinds.push(line.kind);
  }

  return [...groups.values()].map((g) => {
    const unitPrice = Number(g.unitPrice) || 0;
    const out = {
      kind: g.kind,
      article: g.article ?? '',
      // Артикул поставщика переживает слияние: строки с одинаковым кодом
      // приходят из одной номенклатуры, поэтому артикул у них один и тот же.
      articleSupplier: g.articleSupplier ?? '',
      name: g.name,
      unit: g.unit,
      qty: g.qty,
      unitPrice,
      // Сумма — накопленная из строк, а не «количество × цена»: так итог
      // сводки совпадает с суммой по позициям до копейки.
      sum: g.sum,
      note: mergeNotes(g.notes),
    };
    // Смешанный вид (например, профиль и он же как материал элемента) —
    // сохраняем список, чтобы разметка могла подсветить строку.
    if (g.kinds.length > 1) out.kinds = g.kinds;
    // Мета: одиночная строка сохраняет свой объект, слитая — список полостей
    if (g.metas.length === 1) out.meta = g.metas[0];
    else if (g.metas.length > 1) out.meta = { panels: g.metas };
    if (g.merged > 1) out.merged = g.merged;
    return out;
  });
}

/**
 * Примечание слитой строки.
 *
 * Одинаковые примечания не повторяем. Если их много (у стеклопакета — размер
 * каждой полости), показываем первые, чтобы строка таблицы не расползлась.
 */
function mergeNotes(notes) {
  const list = (notes ?? []).filter(Boolean);
  if (!list.length) return '';
  if (list.length === 1) return list[0];
  const LIMIT = 4;
  const head = list.slice(0, LIMIT).join('; ');
  return list.length > LIMIT ? `${head}; ещё ${list.length - LIMIT}` : head;
}

/**
 * Номера позиций в компактном виде: подряд идущие — диапазоном.
 *
 * В заказе на тринадцать окон один материал встречается во всех позициях, и
 * список «1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13» занимает всю колонку.
 * «1–13» читается быстрее, а пропуски видны: «1–4, 7–13».
 *
 * @param {number[]} positions
 * @returns {string}
 */
export function formatPositions(positions) {
  const list = [...new Set((positions ?? []).map(Number).filter(Number.isFinite))]
    .sort((a, b) => a - b);
  if (!list.length) return '';
  const parts = [];
  let start = list[0];
  let prev = list[0];
  for (let i = 1; i <= list.length; i += 1) {
    const cur = list[i];
    // Разрыв или конец списка — закрываем текущий диапазон
    if (cur === undefined || cur !== prev + 1) {
      parts.push(start === prev ? String(start) : `${start}–${prev}`);
      start = cur;
    }
    prev = cur;
  }
  return parts.join(', ');
}

/**
 * Сводная спецификация заказа: одинаковый материал из всех позиций — одна строка.
 *
 * Количество строки умножается на количество изделий в позиции: в заказе
 * «окно ×5» материала нужно в пять раз больше, а `spec.lines` хранит расчёт
 * на одно изделие.
 *
 * @param {{items: Array<{quantity:number, spec?:{lines?:Array}}>}} order
 * @returns {Array<{name, article, unit, qty, unitPrice, sum, positions:number[]}>}
 */
export function aggregateOrderSpec(order) {
  const flat = [];
  const positions = new Map();

  (order?.items ?? []).forEach((it, i) => {
    const times = Math.max(1, Number(it.quantity) || 1);
    for (const line of it.spec?.lines ?? []) {
      if (!line) continue;
      const key = specLineKey(line);
      const qty = (Number(line.qty) || 0) * times;
      // Сумму берём из сохранённой строки и умножаем на количество изделий.
      // Пересчёт «количество × цена» даёт копеечные расхождения: цена изделия
      // округляется один раз на позицию, а не на каждой строке. Из-за этого
      // итог сводки не сходился с итогом заказа на 15 копеек.
      const lineSum = Math.round((Number(line.sum) || 0) * times);
      flat.push({ ...line, qty, sum: lineSum });
      const pos = positions.get(key) ?? new Set();
      pos.add(i + 1);
      positions.set(key, pos);
    }
  });

  return aggregateSpecLines(flat).map((line) => {
    const nums = [...(positions.get(specLineKey(line)) ?? [])].sort((a, b) => a - b);
    return {
      ...line,
      positions: nums,
      // Компактная подпись для таблицы: «1–13» вместо перечисления
      positionsText: formatPositions(nums),
    };
  });
}
