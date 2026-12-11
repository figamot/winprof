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
import { applyConstructiveFromDb } from '../store/constructive.js';
import { PdfDocument, MARGIN, PAGE_H, PAGE_W, tableLayout, fitText } from './pdfCore.js';
import { qrMatrix } from './qr.js';
import { drawItemSketches, enrichOrderColors, itemDescription, PRINT_ENGINE } from './sketches.js';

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
    // QR в правом верхнем углу первой страницы. Резервируем под него полосу
    // справа: иначе он наезжает на заголовки колонок «Цена, ₽» и «Сумма, ₽»,
    // когда таблица начинается высоко (в заказе одна позиция).
    page.qr(PAGE_W - MARGIN - qrSize, PAGE_H - MARGIN - qrSize + 4, qrSize, qr.modules);
    page.text(PAGE_W - MARGIN - qrSize / 2, PAGE_H - MARGIN - qrSize - 6, 7, 'QR заказа', 'center');
  }
  y -= TABLE_TOP_GAP;
  // Заголовок таблицы начинаем ниже QR, если тот занимает верхнюю полосу:
  // иначе подписи колонок попадают под код.
  const tableTop = qr ? Math.min(y, PAGE_H - MARGIN - qrSize - 14) : y;
  y = tableHeader(page, tableTop);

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

  // Дополнительные страницы (например, эскизы изделий). Рисуются до подсчёта
  // числа страниц, иначе в колонтитулах было бы «Стр. 1 из 1» на всех.
  for (const build of d.extraPages ?? []) {
    const p = doc.page();
    build(p, doc);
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

/** Перенос строки по ширине. Возвращает массив строк. */
function wrapText(page, str, size, maxWidth) {
  const words = String(str ?? '').split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (page.width(next, size) <= maxWidth || !cur) cur = next;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Высота блока одного изделия на странице эскизов, pt. */
const SKETCH_BLOCK_H = 352;
/** Отступ между блоками изделий, pt. */
const SKETCH_BLOCK_GAP = 8;
/** Резерв под заголовок позиции, pt. */
const SKETCH_TITLE_H = 17;
/**
 * Резерв под описание, pt.
 *
 * Пять строк «подпись — значение» (цвет одной строкой, фурнитура, габарит,
 * заполнения, итоги) плюс запас на перенос длинной фурнитуры. Если занизить,
 * эскиз рисуется слишком высоким и описание наезжает на размерные линии.
 */
const SKETCH_DESC_H = 72;
/**
 * Зазор между подписями вида и описанием, pt.
 *
 * Размерные линии эскиза (габарит 1700×2400) рисуются в самом низу холста, а
 * подпись «Вид изнутри» — под ним. Без этого зазора описание начиналось прямо
 * под подписью и визуально сливалось с размером.
 */
const SKETCH_LABEL_GAP = 10;

/**
 * Нарисовать блок одного изделия: заголовок, два эскиза, описание.
 *
 * Высоты считаются явно, а не «сколько осталось»: иначе эскиз второго изделия
 * наезжал на описание первого. Порядок блоков сверху вниз:
 *   заголовок → эскизы с подписями → описание.
 *
 * @returns {number} y нижней границы блока
 */
function drawItemBlock(page, item, index, yTop, desc, furnTypes) {
  const left = MARGIN;
  const width = PAGE_W - 2 * MARGIN;
  const bottom = yTop - SKETCH_BLOCK_H;

  // Заголовок позиции
  page.text(left, yTop - 11, 10.5, `Позиция ${desc.index}. ${desc.name}`);
  const sketchTop = yTop - SKETCH_TITLE_H;

  // Эскизы занимают всё, что осталось между заголовком и описанием.
  const sketchH = SKETCH_BLOCK_H - SKETCH_TITLE_H - SKETCH_DESC_H;

  const drew = drawItemSketches(page, item, {
    x: left, yTop: sketchTop, w: width, h: sketchH, furnTypes,
  });

  // Описание начинается от нижней границы блока и растёт вниз от своего верха.
  let y = bottom + SKETCH_DESC_H - SKETCH_LABEL_GAP;
  if (!drew) {
    page.text(left, sketchTop - 14, 9, 'Эскиз недоступен: у позиции нет сохранённой схемы изделия.');
  }

  // ─── Описание ───
  // Строки «подпись — значение»; длинные значения переносятся по ширине,
  // а не обрезаются: название фурнитуры и перечень заполнений длинные.
  const line = (label, value, size = 8.5) => {
    const labelW = 86;
    page.text(left, y, size, label, 'left');
    const parts = wrapText(page, value, size, width - labelW - 6);
    for (let i = 0; i < parts.length; i += 1) {
      page.text(left + labelW, y - i * (size + 1.6), size, parts[i]);
    }
    y -= parts.length * (size + 1.6) + 1.4;
  };

  const money2 = (v) => `${fromCents(v)} ₽`;
  // Цвет одной строкой: снаружи и изнутри — так описание короче на строку,
  // и оба значения видно рядом, что удобнее для сравнения.
  line('Цвет:', `снаружи — ${desc.colorOutside}; изнутри — ${desc.colorInside}`);
  line('Фурнитура:', desc.furniture);
  line('Габарит:', `${desc.size} мм · площадь ${desc.area.toFixed(3)} м²`);
  line('Заполнения:', desc.fillings.length ? desc.fillings.join('; ') : 'не заданы');

  // Итоговые величины — в ряд: они короткие и удобны для сравнения позиций.
  const totals = [
    ['Кол-во:', `${desc.quantity} шт.`],
    ['Цена:', money2(desc.price)],
    ['Сумма:', money2(desc.sum)],
  ];
  const colW = width / totals.length;
  totals.forEach(([label, value], i) => {
    const tx = left + i * colW;
    page.text(tx, y, 9, label);
    page.text(tx + page.width(label, 9) + 3, y, 9, value);
  });
  y -= 8;

  // Разделитель между позициями
  page.line(left, bottom, left + width, bottom, 0.4, 0.82);
  return bottom;
}

/**
 * Страницы с эскизами: по два изделия на страницу.
 *
 * Отдельные страницы, а не колонка в таблице: эскиз с размерами требует
 * места, иначе размерные линии и подписи полостей становятся нечитаемыми.
 */
function sketchPages(order, furnTypes, furnNames) {
  const items = order.items ?? [];
  if (!items.length) return [];
  const pages = [];
  const perPage = 2;
  for (let start = 0; start < items.length; start += perPage) {
    const chunk = items.slice(start, start + perPage);
    pages.push((page) => {
      let y = PAGE_H - MARGIN;
      page.text(MARGIN, y, 14, 'Эскизы изделий');
      y -= 13;
      page.text(MARGIN, y, 8.5, `Заказ ${order.number}${order.customer ? ` · ${order.customer}` : ''}`);
      y -= 18;

      for (let i = 0; i < chunk.length; i += 1) {
        const idx = start + i;
        const desc = itemDescription(chunk[i], idx, furnNames);
        y = drawItemBlock(page, chunk[i], idx, y, desc, furnTypes);
        y -= SKETCH_BLOCK_GAP;
      }
    });
  }
  return pages;
}

/**
 * @param {object} order
 * @param {object} [opts]
 * @param {string} [opts.fontPath]
 * @param {Map<string,string>} [opts.furnNames] — ссылка пресета → название фурнитуры
 * @param {Map<string,string>} [opts.furnTypes] — ссылка пресета → тип открывания
 * @param {object} [opts.db] — база: нужна, чтобы разрешить старые цвета позиций
 * @param {boolean} [opts.sketches] — печатать ли эскизы (по умолчанию да)
 */
export function renderProposalPdf(order, opts = {}) {
  // Ширины профилей и правила обрезки углов — настройки производства из
  // constructive_settings, а не константы движка. Без их применения эскиз
  // считался бы по дефолтам (рама 78 вместо 66, импост 118 вместо 80), и
  // чертёж в КП расходился бы с конструктором — именно так и было.
  //
  // Настройки применяем к PRINT_ENGINE, а не к серверному движку: drawSchema
  // читает PROFILE_WIDTHS из public/schemaBuilder.js, а это отдельный
  // экземпляр модуля со своим состоянием.
  if (opts.db) applyConstructiveFromDb(opts.db, PRINT_ENGINE);
  // Старые заказы хранят один цвет на изделие (spec.color) — разрешаем его в
  // название и hex, иначе в описании было бы «не задан» почти у всех позиций,
  // а эскиз печатался бы в цветах по умолчанию.
  const enriched = opts.db ? enrichOrderColors(order, opts.db) : order;
  const rows = order.items.map((it, i) => ({
    idx: String(i + 1),
    name: it.name,
    size: `${it.width}×${it.height}`,
    qty: String(it.quantity),
    price: fromCents(it.unitPrice),
    sum: fromCents(it.total),
  }));
  const withSketches = opts.sketches !== false;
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
    extraPages: withSketches ? sketchPages(enriched, opts.furnTypes ?? null, opts.furnNames ?? null) : [],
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
