/**
 * Печатные формы «ОкнаПрофи» (блок 12).
 *
 *   renderProposalPdf(order)           коммерческое предложение (КП)
 *   renderSpecificationPdf(order)      спецификация: все материалы и фурнитура
 *   renderGlassSpecificationPdf(order) спецификация стеклопакетов
 *
 * Все формы: шапка с реквизитами, таблица с пагинацией (шапка таблицы
 * повторяется), итоги, QR-код с идентификатором заказа, номера страниц.
 */

import { fromCents } from '../core/money.js';
import { aggregateOrderSpec } from '../core/specAggregate.js';
import { PdfDocument, MARGIN, PAGE_H, PAGE_W, tableLayout, fitText } from './pdfCore.js';
import { qrMatrix } from './qr.js';

const TABLE_TOP_GAP = 14;
const ROW_H = 15;
const FOOTER_Y = MARGIN - 6;

/** Текст QR: только ASCII, чтобы любой сканер прочитал однозначно. */
export function orderQrPayload(order) {
  return `OKNAPROFI;ORDER=${order.number};TOTAL=${fromCents(order.total)};CUR=RUB`;
}

/**
 * Общий генератор табличного документа.
 * @param {object} d
 * @param {string} d.title
 * @param {Array<[string,string]>} [d.meta]        реквизиты шапки
 * @param {Array<{key,label,width,align?,size?}>} d.columns
 * @param {Array<object>} d.rows                    объекты с ключами колонок
 * @param {Array<[string,string]>} [d.totals]       итоги внизу
 * @param {string} [d.qrText]                       текст для QR
 * @param {string} [d.fontPath]
 */
export function renderTableDocument(d) {
  const doc = new PdfDocument(d.fontPath);
  const cols = tableLayout(d.columns);
  const qr = d.qrText ? qrMatrix(d.qrText, 'M') : null;
  const qrSize = 78;

  const pageHeader = (page, cont) => {
    let y = PAGE_H - MARGIN;
    page.text(MARGIN, y, 16, d.title + (cont ? ' (продолжение)' : ''));
    y -= 20;
    for (const [k, v] of d.meta ?? []) {
      page.text(MARGIN, y, 9.5, `${k}: ${v}`);
      y -= 13;
    }
    return y - 6;
  };

  const tableHeader = (page, y) => {
    for (const c of cols) {
      const align = c.align ?? 'left';
      const x = align === 'right' ? c.x + c.w : align === 'center' ? c.x + c.w / 2 : c.x + 2;
      page.text(x, y, 8, c.label, align);
    }
    y -= 5;
    page.line(MARGIN, y, PAGE_W - MARGIN, y, 0.8, 0.2);
    return y - 11;
  };

  let page = doc.page();
  let y = pageHeader(page, false);
  if (qr) {
    // QR в правом верхнем углу первой страницы
    page.qr(PAGE_W - MARGIN - qrSize, PAGE_H - MARGIN - qrSize + 4, qrSize, qr.modules);
    page.text(PAGE_W - MARGIN - qrSize / 2, PAGE_H - MARGIN - qrSize - 6, 7, 'QR заказа', 'center');
  }
  y -= TABLE_TOP_GAP;
  y = tableHeader(page, y);

  const footerReserve = (d.totals?.length ?? 0) * 14 + 40;
  for (const row of d.rows) {
    if (y < MARGIN + footerReserve) {
      page = doc.page();
      y = tableHeader(page, pageHeader(page, true));
    }
    for (const c of cols) {
      const align = c.align ?? 'left';
      const size = c.size ?? 9;
      const raw = row[c.key] ?? '';
      const txt = fitText(page, String(raw), size, c.w - 4);
      const x = align === 'right' ? c.x + c.w - 2 : align === 'center' ? c.x + c.w / 2 : c.x + 2;
      page.text(x, y, size, txt, align);
    }
    y -= ROW_H;
  }

  if (d.totals?.length) {
    y -= 4;
    page.line(MARGIN, y + 6, PAGE_W - MARGIN, y + 6, 0.8, 0.2);
    y -= 10;
    for (const [label, value] of d.totals) {
      page.text(PAGE_W - MARGIN - 110, y, 10.5, label, 'right');
      page.text(PAGE_W - MARGIN, y, 10.5, value, 'right');
      y -= 14;
    }
  }

  // Дополнительный блок таблицы на той же странице: сводка по заказу после
  // построчного состава. Заголовок и колонки у блока свои.
  for (const block of d.blocks ?? []) {
    const bcols = tableLayout(block.columns);
    const rows = block.rows ?? [];
    if (!rows.length) continue;
    // Блок начинаем с новой страницы, если не помещается хотя бы частично
    if (y < MARGIN + 120) {
      page = doc.page();
      y = pageHeader(page, true);
    } else {
      y -= 18;
    }
    page.text(MARGIN, y, 11, block.title);
    y -= 16;
    for (const c of bcols) {
      const align = c.align ?? 'left';
      const x = align === 'right' ? c.x + c.w : align === 'center' ? c.x + c.w / 2 : c.x + 2;
      page.text(x, y, 8, c.label, align);
    }
    y -= 5;
    page.line(MARGIN, y, PAGE_W - MARGIN, y, 0.8, 0.2);
    y -= 11;
    for (const row of rows) {
      if (y < MARGIN + 40) {
        page = doc.page();
        y = pageHeader(page, true);
      }
      for (const c of bcols) {
        const align = c.align ?? 'left';
        const size = c.size ?? 9;
        const txt = fitText(page, String(row[c.key] ?? ''), size, c.w - 4);
        const x = align === 'right' ? c.x + c.w - 2 : align === 'center' ? c.x + c.w / 2 : c.x + 2;
        page.text(x, y, size, txt, align);
      }
      y -= ROW_H;
    }
    for (const [label, value] of block.totals ?? []) {
      y -= 4;
      page.line(MARGIN, y + 6, PAGE_W - MARGIN, y + 6, 0.8, 0.2);
      y -= 10;
      page.text(PAGE_W - MARGIN - 110, y, 10.5, label, 'right');
      page.text(PAGE_W - MARGIN, y, 10.5, value, 'right');
      y -= 14;
    }
  }

  // Нижние колонтитулы с номерами страниц
  const total = doc.pages.length;
  doc.pages.forEach((p, i) => {
    p.text(MARGIN, FOOTER_Y, 7.5, d.footer ?? 'Сформировано в ОкнаПрофи');
    p.text(PAGE_W - MARGIN, FOOTER_Y, 7.5, `Стр. ${i + 1} из ${total}`, 'right');
  });

  // ops — операторы страниц: для проверок (QR, повтор шапки) без разбора сжатого потока
  return { buffer: doc.toBuffer(), pages: total, ops: doc.pages.map((p) => p.ops) };
}

// ─── КП ───────────────────────────────────────────────────────────────

export function renderProposalPdf(order, opts = {}) {
  const rows = order.items.map((it, i) => ({
    idx: String(i + 1),
    name: it.name,
    size: `${it.width}×${it.height}`,
    qty: String(it.quantity),
    price: fromCents(it.unitPrice),
    sum: fromCents(it.total),
  }));
  return renderTableDocument({
    title: 'Коммерческое предложение',
    meta: [
      ['Заказ', order.number],
      ['Покупатель', order.customer || '—'],
      ['Дата', (order.createdAt ?? new Date().toISOString()).slice(0, 10)],
    ],
    columns: [
      { key: 'idx', label: '№', width: 4, align: 'center' },
      { key: 'name', label: 'Наименование', width: 34 },
      { key: 'size', label: 'Размер, мм', width: 13, align: 'center' },
      { key: 'qty', label: 'Кол-во', width: 7, align: 'right' },
      { key: 'price', label: 'Цена, ₽', width: 12, align: 'right' },
      { key: 'sum', label: 'Сумма, ₽', width: 13, align: 'right' },
    ],
    rows,
    totals: [['ИТОГО:', `${fromCents(order.total)} руб.`]],
    qrText: orderQrPayload(order),
    footer: 'Цены в рублях. Расчёт в целых копейках.',
    fontPath: opts.fontPath,
  });
}

// ─── Спецификация ─────────────────────────────────────────────────────

/**
 * Все строки спецификации по позициям заказа, с номером позиции.
 *
 * Строки спецификации посчитаны на одно изделие, а в позиции их может быть
 * несколько — количество умножаем на число штук, иначе в документе окажется
 * материал на одно окно вместо пяти.
 */
export function specificationRows(order) {
  const rows = [];
  order.items.forEach((it, i) => {
    const lines = it.spec?.lines ?? [];
    if (!lines.length) {
      rows.push({ pos: String(i + 1), name: it.name, article: '', articleSupplier: '', unit: '', qty: '', price: '', sum: '' });
      return;
    }
    const times = Math.max(1, Number(it.quantity) || 1);
    for (const l of lines) {
      const qty = (Number(l.qty) || 0) * times;
      rows.push({
        pos: String(i + 1),
        name: l.name,
        article: l.article ?? '',
        articleSupplier: l.articleSupplier ?? '',
        unit: l.unit,
        qty: l.unit === 'м' || l.unit === 'м²' ? qty.toFixed(3) : String(qty),
        price: fromCents(l.unitPrice),
        sum: fromCents(Math.round(qty * (Number(l.unitPrice) || 0))),
      });
    }
  });
  return rows;
}

/**
 * Сводные строки заказа: одинаковый материал из всех позиций — одна строка.
 *
 * Второй блок того же документа. Первый показывает, из чего состоит каждая
 * позиция, второй — что и сколько нужно закупить на весь заказ.
 */
export function summaryRows(order) {
  return aggregateOrderSpec(order).map((l) => ({
    name: l.name,
    article: l.article ?? '',
    articleSupplier: l.articleSupplier ?? '',
    unit: l.unit,
    qty: l.unit === 'м' || l.unit === 'м²' || l.unit === 'м.п.'
      ? Number(l.qty).toFixed(3) : String(l.qty),
    price: fromCents(l.unitPrice),
    sum: fromCents(l.sum),
  }));
}

export function renderSpecificationPdf(order, opts = {}) {
  const rows = specificationRows(order);
  const summary = summaryRows(order);
  // Итог сводки считаем из агрегата в копейках — строки уже переведены в рубли
  const summaryTotal = aggregateOrderSpec(order).reduce((a, l) => a + (Number(l.sum) || 0), 0);
  // Итог считаем из строк: в сохранённом заказе поля subtotal нет.
  const materialTotal = order.items.reduce(
    (s, it) => s + (it.spec?.lines ?? []).reduce((a, l) => a + l.sum, 0) * Math.max(1, Number(it.quantity) || 1),
    0,
  );
  return renderTableDocument({
    title: 'Спецификация',
    meta: [
      ['Заказ', order.number],
      ['Покупатель', order.customer || '—'],
      ['Позиций в заказе', String(order.items.length)],
    ],
    columns: [
      { key: 'pos', label: 'Поз.', width: 5, align: 'center' },
      { key: 'name', label: 'Наименование', width: 28 },
      // Код и артикул — кеглем мельче: коды номенклатуры это 11–12 знаков
      // без пробелов, и при общем кегле они не влезали в колонку целиком
      // («PRDR00000…» вместо «PRDR0000022»). Обрезанный код бесполезен:
      // по нему ищут позицию.
      { key: 'article', label: 'Код', width: 12, size: 8 },
      { key: 'articleSupplier', label: 'Артикул поставщика', width: 16, size: 8 },
      { key: 'unit', label: 'Ед.', width: 5, align: 'center' },
      { key: 'qty', label: 'Кол-во', width: 9, align: 'right' },
      { key: 'price', label: 'Цена, ₽', width: 11, align: 'right' },
      { key: 'sum', label: 'Сумма, ₽', width: 12, align: 'right' },
    ],
    rows,
    totals: [['Итого по спецификации:', `${fromCents(materialTotal)} руб.`]],
    // Сводка по заказу: одинаковый материал из всех позиций одной строкой.
    // Построчный состав выше отвечает «из чего состоит изделие», сводка —
    // «что и сколько закупать на весь заказ».
    blocks: summary.length
      ? [{
        title: 'Сводная спецификация заказа',
        columns: [
          { key: 'name', label: 'Наименование', width: 33 },
          { key: 'article', label: 'Код', width: 12, size: 8 },
          { key: 'articleSupplier', label: 'Артикул поставщика', width: 17, size: 8 },
          { key: 'unit', label: 'Ед.', width: 6, align: 'center' },
          { key: 'qty', label: 'Кол-во', width: 11, align: 'right' },
          { key: 'price', label: 'Цена, ₽', width: 11, align: 'right' },
          { key: 'sum', label: 'Сумма, ₽', width: 14, align: 'right' },
        ],
        rows: summary,
        totals: [['Итого материалов:', `${fromCents(summaryTotal)} руб.`]],
      }]
      : [],
    qrText: orderQrPayload(order),
    footer: 'Спецификация материалов и фурнитуры.',
    fontPath: opts.fontPath,
  });
}

// ─── Спецификация стеклопакетов ───────────────────────────────────────

/**
 * Строки стеклопакетов: только kind === 'glazing', с размером из meta.
 *
 * Строки спецификации агрегированы по материалу, поэтому у одного
 * стеклопакета может быть несколько полостей — они лежат в `meta.panels`.
 * Раскройная ведомость должна показывать каждую полость отдельно.
 */
export function glassRows(order) {
  const rows = [];
  let n = 0;
  order.items.forEach((it, i) => {
    for (const l of it.spec?.lines ?? []) {
      if (l.kind !== 'glazing') continue;
      // Одиночная строка хранит мету полости напрямую, слитая — списком
      const panels = Array.isArray(l.meta?.panels) ? l.meta.panels : [l.meta ?? {}];
      const times = Math.max(1, Number(it.quantity) || 1);
      for (const m of panels) {
        n += 1;
        rows.push({
          n: String(n),
          pos: String(i + 1),
          glass: l.name,
          panel: m.panel ?? '',
          size: m.width && m.height ? `${m.width}×${m.height}` : '',
          // Количество полостей в изделии, умноженное на число изделий
          area: ((m.width && m.height ? (m.width * m.height) / 1e6 : 0) * times).toFixed(3),
          price: fromCents(l.unitPrice),
          sum: fromCents(Math.round((m.width && m.height ? (m.width * m.height) / 1e6 : 0) * times * l.unitPrice)),
        });
      }
    }
  });
  return rows;
}

export function renderGlassSpecificationPdf(order, opts = {}) {
  const rows = glassRows(order);
  const area = rows.reduce((s, r) => s + Number(r.area), 0);
  const sum = order.items.reduce((s, it) => s + (it.spec?.lines ?? []).filter((l) => l.kind === 'glazing').reduce((a, l) => a + l.sum, 0), 0);
  return renderTableDocument({
    title: 'Спецификация стеклопакетов',
    meta: [
      ['Заказ', order.number],
      ['Покупатель', order.customer || '—'],
      ['Стеклопакетов', String(rows.length)],
    ],
    columns: [
      { key: 'n', label: '№', width: 4, align: 'center' },
      { key: 'pos', label: 'Изд.', width: 5, align: 'center' },
      { key: 'glass', label: 'Стеклопакет', width: 30 },
      { key: 'panel', label: 'Створка', width: 9 },
      { key: 'size', label: 'Размер, мм', width: 12, align: 'center' },
      { key: 'area', label: 'Площадь, м²', width: 10, align: 'right' },
      { key: 'price', label: 'Цена, ₽/м²', width: 10, align: 'right' },
      { key: 'sum', label: 'Сумма, ₽', width: 11, align: 'right' },
    ],
    rows,
    totals: [['Площадь, м²:', area.toFixed(3)], ['Итого по стеклопакетам:', `${fromCents(sum)} руб.`]],
    qrText: orderQrPayload(order),
    footer: 'Размер — по световому проёму заполнения.',
    fontPath: opts.fontPath,
  });
}
