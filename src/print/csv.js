/**
 * Табличная выгрузка заказа (блок 12.2) в CSV.
 *
 * Формат под Excel (русская локаль): UTF-8 с BOM, разделитель «;»,
 * десятичная запятая, CRLF. Поля экранируются по RFC 4180.
 */

import { fromCents } from '../core/money.js';
import { aggregateOrderSpec } from '../core/specAggregate.js';

const BOM = '\uFEFF';

/** Экранирование поля: кавычки, если есть разделитель, кавычка или перевод строки. */
export function csvField(value) {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[;"\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** Число с десятичной запятой. */
const num = (v, digits = 3) => (Number.isFinite(v) ? Number(v).toFixed(digits).replace('.', ',') : '');

/** Сумма в рублях из копеек, с запятой. */
const rub = (cents) => fromCents(cents).replace('.', ',');

// «Артикул» здесь — именно артикул поставщика: по нему позицию закупают, и
// в выгрузке для Excel нужно то же значение, что в прайсе поставщика. Код
// остаётся отдельной колонкой — он идентифицирует позицию в своей базе.
// «Система» — рядом с «Вид»: в выгрузке для закупки видно, к какому
// производству относится строка. В заказе бывают окна разных систем.
const HEADER = ['Заказ', 'Позиция', 'Вид', 'Система', 'Наименование', 'Код', 'Артикул поставщика', 'Ед.', 'Кол-во', 'Цена, руб', 'Сумма, руб', 'Примечание'];

/** Название системы позиции: в заказе хранится только id, название готовит сервер. */
const systemOf = (item) => item?.systemName ?? '';

/**
 * Строки заказа: одна строка на позицию изделия и по одной на строку спецификации.
 * @returns {string} CSV с BOM
 */
export function renderOrderCsv(order) {
  const out = [HEADER.map(csvField).join(';')];

  order.items.forEach((it, i) => {
    // Строки спецификации посчитаны на одно изделие, а в позиции их может
    // быть несколько — количество умножаем на число штук
    const times = Math.max(1, Number(it.quantity) || 1);
    // Строка изделия (итог позиции)
    out.push([
      order.number, String(i + 1), 'изделие', systemOf(it), it.name, '', '', 'шт',
      String(it.quantity), rub(it.unitPrice), rub(it.total),
      `${it.width}×${it.height} мм`,
    ].map(csvField).join(';'));

    for (const l of it.spec?.lines ?? []) {
      const qty = (Number(l.qty) || 0) * times;
      out.push([
        order.number, String(i + 1), kindLabel(l.kind), systemOf(it),
        l.name, l.article ?? '', l.articleSupplier ?? '', l.unit,
        l.unit === 'м' || l.unit === 'м²' || l.unit === 'м.п.' ? num(qty, 3) : num(qty, 0),
        rub(l.unitPrice), rub(Math.round(qty * (Number(l.unitPrice) || 0))), l.note ?? '',
      ].map(csvField).join(';'));
    }
  });

  out.push([order.number, '', 'итого', '', 'Итого по заказу', '', '', '', '', '', rub(order.total), ''].map(csvField).join(';'));

  // Сводная спецификация заказа отдельным блоком: одинаковый материал из всех
  // позиций одной строкой. Excel-выгрузку берут для закупки, и ей нужен
  // готовый свод, а не тринадцать повторов одного самореза.
  const summary = aggregateOrderSpec(order);
  if (summary.length) {
    out.push('');
    out.push(['Сводная спецификация заказа'].map(csvField).join(';'));
    out.push(['Наименование', 'Код', 'Артикул поставщика', 'Ед.', 'Кол-во', 'Цена, руб', 'Сумма, руб', 'Позиции'].map(csvField).join(';'));
    for (const l of summary) {
      out.push([
        l.name, l.article ?? '', l.articleSupplier ?? '', l.unit,
        l.unit === 'м' || l.unit === 'м²' || l.unit === 'м.п.' ? num(l.qty, 3) : num(l.qty, 0),
        rub(l.unitPrice), rub(l.sum), l.positionsText ?? (l.positions ?? []).join(' '),
      ].map(csvField).join(';'));
    }
    const total = summary.reduce((a, l) => a + (Number(l.sum) || 0), 0);
    out.push(['', '', '', '', '', 'Итого материалов', rub(total), ''].map(csvField).join(';'));
  }

  return BOM + out.join('\r\n') + '\r\n';
}

const KIND = { profile: 'профиль', hardware: 'фурнитура', glazing: 'стеклопакет' };
const kindLabel = (k) => KIND[k] ?? (k || '');
