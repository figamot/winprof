/**
 * Печатные формы «ОкнаПрофи» (блок 12).
 *
 *   renderProposalPdf(order)           коммерческое предложение (КП)
 *   renderSpecificationPdf(order)      спецификация: все материалы и фурнитура
 *   renderGlassSpecificationPdf(order) спецификация стеклопакетов
 *
 * Все формы: шапка с реквизитами, таблица с пагинацией (шапка таблицы
 * повторяется), итоги, номера страниц.
 */

import { formatCents } from '../core/money.js';
import { aggregateOrderSpec } from '../core/specAggregate.js';
import { applyConstructiveFromDb } from '../store/constructive.js';
import { PdfDocument, INK, MARGIN, PAGE_H, PAGE_W, tableLayout, fitText } from './pdfCore.js';
import { drawItemSketches, enrichOrderColors, itemAreaM2, itemDescription, PRINT_ENGINE } from './sketches.js';

const TABLE_TOP_GAP = 14;
const ROW_H = 15;
const FOOTER_Y = MARGIN - 6;

/**
 * Общий генератор табличного документа.
 * @param {object} d
 * @param {string} d.title
 * @param {Array<[string,string]>} [d.meta]        реквизиты шапки
 * @param {Array<{key,label,width,align?,size?}>} d.columns
 * @param {Array<object>} d.rows                    объекты с ключами колонок
 * @param {Array<[string,string]>} [d.totals]       итоги внизу
 * @param {string} [d.fontPath]
 */
export function renderTableDocument(d) {
  const doc = new PdfDocument(d.fontPath);
  const cols = tableLayout(d.columns);
  const left = MARGIN;
  const width = PAGE_W - 2 * MARGIN;

  /**
   * Шапка страницы: название, реквизиты и акцентная линия под ними.
   *
   * Реквизиты идут в две колонки, а не столбиком: столбик из трёх строк
   * отъедал у таблицы 40 pt на каждой странице.
   */
  const pageHeader = (page, cont) => {
    let y = PAGE_H - MARGIN;
    // Заголовок документа и, справа, название компании-исполнителя.
    page.text(left, y, 17, d.title + (cont ? ' (продолжение)' : ''), 'left', INK.ink);
    y -= 8;
    // Акцентная линия под заголовком.
    page.line(left, y, left + width, y, 1.4, 0, INK.accent);

    // Реквизиты в две колонки.
    const meta = d.meta ?? [];
    y -= 16;
    const half = Math.ceil(meta.length / 2);
    const colX = [left, left + width / 2];
    meta.forEach(([k, v], i) => {
      const cx = colX[i < half ? 0 : 1];
      const cy = y - (i % half) * 12;
      page.text(cx, cy, 8, `${k}:`, 'left', INK.muted);
      page.text(cx + page.width(`${k}: `, 8), cy, 9, String(v), 'left', INK.ink);
    });
    y -= half * 12;
    return y - 6;
  };

  /**
   * Шапка таблицы: подложка, подписи, линия.
   *
   * Подложка отделяет шапку от строк — без неё таблица выглядела как список
   * текста. Повторяется на каждой странице, как и положено.
   *
   * Подписи печатаются в верхнем регистре и мельче строк: «АРТИКУЛ
   * ПОСТАВЩИКА» при кегле строк не влезал в свою колонку и наезжал на
   * соседнюю «ЕД.». Кегль подписи подбирается под ширину колонки.
   */
  const tableHeader = (page, y) => {
    const headH = 16;
    page.fillRect(left, y - headH + 4, width, headH, 0, INK.surface);
    for (const c of cols) {
      const align = c.align ?? 'left';
      const x = align === 'right' ? c.x + c.w - 2 : align === 'center' ? c.x + c.w / 2 : c.x + 2;
      const label = c.label.toUpperCase();
      // Подбираем кегль: от 7.5 вниз до 6, лишь бы влезло в колонку.
      let size = 7.5;
      while (size > 6 && page.width(label, size) > c.w - 3) size -= 0.5;
      page.text(x, y - 7, size, label, align, INK.muted);
    }
    y -= headH;
    page.line(left, y + 4, left + width, y + 4, 0.8, 0, INK.accentLine);
    return y - 4;
  };

  let page = doc.page();
  let y = pageHeader(page, false);
  y -= TABLE_TOP_GAP;
  y = tableHeader(page, y);

  const footerReserve = (d.totals?.length ?? 0) * 14 + 40;
  let rowIndex = 0;
  for (const row of d.rows) {
    if (y < MARGIN + footerReserve) {
      page = doc.page();
      y = tableHeader(page, pageHeader(page, true));
    }
    // Полосатая подложка строк: читать длинную таблицу так легче.
    if (rowIndex % 2 === 1) page.fillRect(left, y - 4, width, ROW_H - 2, 0, INK.surface);
    for (const c of cols) {
      const align = c.align ?? 'left';
      let size = c.size ?? 9;
      const raw = String(row[c.key] ?? '');
      // noEllipsis: ячейка печатается полностью, кегль подбирается под
      // колонку (до 6 pt вниз) вместо многоточия — так название
      // стеклопакета читается целиком.
      let txt = raw;
      if (c.noEllipsis) {
        while (size > 6 && page.width(txt, size) > c.w - 4) size -= 0.5;
      } else {
        txt = fitText(page, raw, size, c.w - 4);
      }
      const x = align === 'right' ? c.x + c.w - 2 : align === 'center' ? c.x + c.w / 2 : c.x + 2;
      page.text(x, y, size, txt, align, INK.ink);
    }
    y -= ROW_H;
    rowIndex += 1;
  }

  if (d.totals?.length) {
    y -= 4;
    page.line(left, y + 6, left + width, y + 6, 0.8, 0, INK.accentLine);
    y -= 10;
    for (const [label, value] of d.totals) {
      // Итоговая строка — на акцентной подложке: главная цифра документа.
      const boxH = 20;
      page.roundRect(left + width - 250, y - 6, 250, boxH, 5, { fill: INK.accentSoft });
      page.text(left + width - 240, y, 10, label, 'left', INK.muted);
      page.text(left + width - 12, y, 13, value, 'right', INK.accent);
      y -= boxH + 4;
    }
  }

  // ─── Сводные карточки ───
  // Короткие величины заказа в ряд — как карточки в интерфейсе. Заполняют
  // низ страницы и дают цифры, которые обычно спрашивают по телефону:
  // сколько позиций, сколько окон, какая площадь и цена метра.
  if (d.cards?.length) {
    const gap = 10;
    const n = d.cards.length;
    const cardW = (width - gap * (n - 1)) / n;
    const cardH = 44;
    y -= 18;
    d.cards.forEach((card, i) => {
      const cx = left + i * (cardW + gap);
      page.roundRect(cx, y - cardH, cardW, cardH, 5, { fill: INK.surface, stroke: INK.line, width: 0.5 });
      page.text(cx + 10, y - 14, 7, card.label.toUpperCase(), 'left', INK.muted);
      // Значение: число крупно, единица мельче — так читается как показатель.
      const val = String(card.value);
      page.text(cx + 10, y - 32, 13, val, 'left', card.accent ? INK.accent : INK.ink);
      if (card.note) page.text(cx + cardW - 10, y - 32, 7.5, card.note, 'right', INK.muted);
    });
    y -= cardH + 8;
  }

  // Дополнительный блок таблицы на той же странице: сводка по заказу после
  // построчного состава. Заголовок и колонки у блока свои.
  for (const block of d.blocks ?? []) {
    const bcols = tableLayout(block.columns);
    const rows = block.rows ?? [];
    if (!rows.length) continue;

    /**
     * Заголовок блока: акцентная полоска, название и подписи колонок.
     *
     * Вынесен в функцию, потому что повторяется на каждой странице, куда
     * перетекает блок. Без повтора страница-продолжение оставалась без
     * подписей колонок — столбцы шли голыми числами, и было непонятно,
     * где количество, а где цена.
     */
    const blockHeader = (p, top, cont) => {
      let yy = top;
      p.fillRect(left, yy - 2, 2.5, 10, 0, INK.accent);
      p.text(left + 8, yy, 11, block.title + (cont ? ' (продолжение)' : ''), 'left', INK.ink);
      yy -= 16;
      p.fillRect(left, yy - 8, width, 16, 0, INK.surface);
      for (const c of bcols) {
        const align = c.align ?? 'left';
        const x = align === 'right' ? c.x + c.w : align === 'center' ? c.x + c.w / 2 : c.x + 2;
        const label = c.label.toUpperCase();
        let size = 7.5;
        while (size > 6 && p.width(label, size) > c.w - 3) size -= 0.5;
        p.text(x, yy - 4, size, label, align, INK.muted);
      }
      yy -= 16;
      p.line(left, yy + 4, left + width, yy + 4, 0.8, 0, INK.accentLine);
      return yy - 4;
    };

    // Блок начинаем с новой страницы, если не помещается хотя бы частично
    if (y < MARGIN + 120) {
      page = doc.page();
      y = blockHeader(page, pageHeader(page, true), false);
    } else {
      y = blockHeader(page, y - 18, false);
    }

    let bi = 0;
    for (const row of rows) {
      if (y < MARGIN + 40) {
        page = doc.page();
        y = blockHeader(page, pageHeader(page, true), true);
      }
      if (bi % 2 === 1) page.fillRect(left, y - 4, width, ROW_H - 2, 0, INK.surface);
      for (const c of bcols) {
        const align = c.align ?? 'left';
        let size = c.size ?? 9;
        const raw = String(row[c.key] ?? '');
        let txt = raw;
        if (c.noEllipsis) {
          while (size > 6 && page.width(txt, size) > c.w - 4) size -= 0.5;
        } else {
          txt = fitText(page, raw, size, c.w - 4);
        }
        const x = align === 'right' ? c.x + c.w - 2 : align === 'center' ? c.x + c.w / 2 : c.x + 2;
        page.text(x, y, size, txt, align, INK.ink);
      }
      y -= ROW_H;
      bi += 1;
    }
    for (const [label, value] of block.totals ?? []) {
      y -= 4;
      page.line(left, y + 6, left + width, y + 6, 0.8, 0, INK.accentLine);
      y -= 10;
      page.roundRect(left + width - 250, y - 6, 250, 20, 5, { fill: INK.accentSoft });
      page.text(left + width - 240, y, 10, label, 'left', INK.muted);
      page.text(left + width - 12, y, 13, value, 'right', INK.accent);
      y -= 24;
    }
  }

  // Дополнительные страницы (например, эскизы изделий). Рисуются до подсчёта
  // числа страниц, иначе в колонтитулах было бы «Стр. 1 из 1» на всех.
  for (const build of d.extraPages ?? []) {
    const p = doc.page();
    build(p, doc);
  }

  // Нижние колонтитулы с номерами страниц.
  //
  // Слева подпись печатается, только если она задана: пустой колонтитул
  // оставляет строку номеров страниц и не рисует лишнего текста.
  const total = doc.pages.length;
  doc.pages.forEach((p, i) => {
    // Тонкая линия над колонтитулом отделяет его от содержимого.
    p.line(left, FOOTER_Y + 9, left + width, FOOTER_Y + 9, 0.5, 0, INK.line);
    if (d.footer) p.text(left, FOOTER_Y, 7.5, d.footer, 'left', INK.muted);
    p.text(PAGE_W - MARGIN, FOOTER_Y, 7.5, `Стр. ${i + 1} из ${total}`, 'right', INK.muted);
  });

  // ops — операторы страниц: для проверок (повтор шапки) без разбора сжатого потока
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
/** Внутренние поля карточки, pt. */
const SKETCH_PAD = 12;
/**
 * Резерв под заголовок позиции, pt.
 *
 * Сюда входят номер и название (11 pt) и акцентная линия под ними. Раньше
 * резерв был 20 pt, а линия рисовалась на 22 pt ниже верха — то есть НИЖЕ
 * начала области чертежа. Эскиз начинался прямо под линией, и его верхний
 * размер (вертикальная цепочка справа) налезал на подчёркивание заголовка.
 */
const SKETCH_TITLE_H = 24;
/**
 * Зазор между подчёркиванием заголовка и областью чертежа, pt.
 *
 * Отдельный отступ нужен именно здесь: чертёж вписывается в область по
 * фактическим границам команд, а верхняя размерная линия у высоких изделий
 * поднимается до самой кромки области.
 */
const SKETCH_TOP_GAP = 12;
/**
 * Резерв под описание, pt.
 *
 * Четыре строки «подпись — значение» (цвет одной строкой, фурнитура, габарит,
 * заполнения) плюс итоговая полоса и запас на перенос длинной фурнитуры.
 */
const SKETCH_DESC_H = 88;
/**
 * Зазор между подписью вида и описанием, pt.
 *
 * Подпись «Вид изнутри» стоит под чертежом; без зазора описание начиналось
 * прямо под ней и сливалось с размерными линиями.
 */
const SKETCH_LABEL_GAP = 12;

/**
 * Нарисовать блок одного изделия: карточка с заголовком, двумя эскизами,
 * описанием и итоговой полосой.
 *
 * Высоты считаются явно, а не «сколько осталось»: иначе эскиз второго изделия
 * наезжал на описание первого. Порядок блоков сверху вниз:
 *   карточка → заголовок → эскизы с подписями → описание → итоги.
 *
 * @returns {number} y нижней границы блока
 */
function drawItemBlock(page, item, index, yTop, desc, furnTypes, handleSvg, knownFurn) {
  const left = MARGIN;
  const width = PAGE_W - 2 * MARGIN;
  const bottom = yTop - SKETCH_BLOCK_H;

  // Карточка позиции: светлая подложка и тонкая рамка. Отделяет позиции друг
  // от друга лучше, чем линия-разделитель: у каждой свой визуальный блок.
  page.roundRect(left, bottom, width, SKETCH_BLOCK_H, 6,
    { fill: INK.surface, stroke: INK.line, width: 0.6 });

  const pad = SKETCH_PAD;
  const inner = left + pad;
  const innerW = width - pad * 2;

  // ─── Заголовок позиции ───
  // Номер — акцентным цветом и крупнее: по нему позиции ищут в документе.
  // Размер изделия здесь не дублируем: он в строке «Габарит» описания, а
  // справа заголовка его перекрывал бы вертикальный размерный размер эскиза.
  const titleY = yTop - 16;
  const num = `№ ${desc.index}`;
  page.text(inner, titleY, 11, num, 'left', INK.accent);
  const numW = page.width(num, 11);
  page.text(inner + numW + 7, titleY, 11, desc.name);

  // Полоса под заголовком — тонкая акцентная.
  page.line(inner, titleY - 7, inner + innerW, titleY - 7, 0.7, 0, INK.accentLine);

  // Область чертежа начинается НИЖЕ подчёркивания с зазором: иначе верхняя
  // размерная линия высокого изделия ложится на линию заголовка.
  const sketchTop = yTop - SKETCH_TITLE_H - SKETCH_TOP_GAP;
  const sketchH = SKETCH_BLOCK_H - SKETCH_TITLE_H - SKETCH_TOP_GAP - SKETCH_DESC_H - pad;

  const drew = drawItemSketches(page, item, {
    x: inner, yTop: sketchTop, w: innerW, h: sketchH, furnTypes, handleSvg, knownFurn,
  });

  // Описание начинается от нижней границы блока и растёт вниз от своего верха.
  let y = bottom + SKETCH_DESC_H + pad - SKETCH_LABEL_GAP;
  if (!drew) {
    page.text(inner, sketchTop - 14, 9, 'Эскиз недоступен: у позиции нет сохранённой схемы изделия.');
  }

  // ─── Описание ───
  // Строки «подпись — значение»; длинные значения переносятся по ширине,
  // а не обрезаются: название фурнитуры и перечень заполнений длинные.
  const labelW = 74;
  const line = (label, value, size = 8.5) => {
    page.text(inner, y, size, label, 'left', INK.muted);
    const parts = wrapText(page, value, size, innerW - labelW - 6);
    for (let i = 0; i < parts.length; i += 1) {
      page.text(inner + labelW, y - i * (size + 1.6), size, parts[i], 'left', INK.ink);
    }
    y -= parts.length * (size + 1.6) + 1.2;
  };

  // Цены с разделением тысяч: 543 026.00 ₽ вместо 543026.00 ₽.
  const money2 = (v) => `${formatCents(v)} ₽`;
  // Цвет одной строкой: снаружи и изнутри — так описание короче на строку,
  // и оба значения видно рядом, что удобнее для сравнения.
  // Система — первой строкой: она определяет, по каким профилям и фурнитуре
  // посчитано окно, и её ищут в документе в первую очередь.
  line('Система:', desc.system || '—');
  line('Цвет:', `снаружи — ${desc.colorOutside}; изнутри — ${desc.colorInside}`);
  line('Фурнитура:', desc.furniture);
  line('Габарит:', `${desc.size} мм · площадь ${desc.area.toFixed(3)} м²`);
  line('Заполнения:', desc.fillings.length ? desc.fillings.join('; ') : 'не заданы');

  // ─── Итоговая полоса ───
  // Отделена сплошной линией, под ней пропускаем две строки, затем величины.
  // Так цена не «прилипает» к описанию и блок читается как карточка товара.
  y -= 4;
  page.line(inner, y, inner + innerW, y, 0.9, 0, INK.line);
  y -= 20;

  const totals = [
    ['Кол-во', `${desc.quantity} шт.`, 'left'],
    ['Цена', money2(desc.price), 'left'],
    ['Стоимость 1 м²', money2(desc.pricePerM2), 'left'],
    ['Сумма', money2(desc.sum), 'right'],
  ];
  // Ширины колонок: три первые равные, «Сумма» прижата к правому краю.
  const colW = (innerW - 90) / 3;
  totals.forEach(([label, value, align], i) => {
    const tx = align === 'right' ? inner + innerW : inner + i * colW;
    const a = align === 'right' ? 'right' : 'left';
    // Подпись — мелкая и серая, значение — под ней. Отступ 13 pt: при 10 pt
    // крупная «Сумма» наезжала верхом на свою же подпись.
    page.text(tx, y, 6.5, label.toUpperCase(), a, INK.muted);
    const isSum = label === 'Сумма';
    page.text(tx, y - 13, isSum ? 11 : 9.5, value, a, isSum ? INK.accent : INK.ink);
  });

  return bottom;
}

/**
 * Страницы с эскизами: по два изделия на страницу.
 *
 * Отдельные страницы, а не колонка в таблице: эскиз с размерами требует
 * места, иначе размерные линии и подписи полостей становятся нечитаемыми.
 */
function sketchPages(order, furnTypes, furnNames, handleSvg, knownFurn, opts = {}) {
  const items = order.items ?? [];
  if (!items.length) return [];
  const pages = [];
  const perPage = 2;
  for (let start = 0; start < items.length; start += perPage) {
    const chunk = items.slice(start, start + perPage);
    pages.push((page) => {
      const left = MARGIN;
      const width = PAGE_W - 2 * MARGIN;
      let y = PAGE_H - MARGIN;

      // Шапка страницы: акцентная плашка с названием раздела. Тот же приём,
      // что в интерфейсе — заголовок на цветной подложке, а не голый текст.
      // Счётчика позиций справа нет: он дублировал заголовки карточек ниже
      // и ничего не сообщал — позиции и так пронумерованы.
      const headH = 34;
      page.roundRect(left, y - headH, width, headH, 6, { fill: INK.accentSoft });
      // Левая акцентная полоса — визуальный якорь шапки.
      page.fillRect(left, y - headH, 3, headH, 0, INK.accent);
      page.text(left + 12, y - 15, 13, 'Эскизы изделий', 'left', INK.ink);
      page.text(left + 12, y - 27, 8, `Заказ ${order.number}${order.customer ? ` · ${order.customer}` : ''}`,
        'left', INK.muted);
      y -= headH + 12;

      for (let i = 0; i < chunk.length; i += 1) {
        const idx = start + i;
        const item = chunk[i];
        // У каждой позиции своя система, а значит свои ширины профилей и
        // правила обрезки углов. В заказе могут встретиться изделия разных
        // систем, поэтому настройки применяем перед КАЖДЫМ эскизом, а не один
        // раз на документ: иначе эскиз ПВХ-окна печатался бы по настройкам
        // дерева.
        if (opts.db) applyConstructiveFromDb(opts.db, PRINT_ENGINE, item?.spec?.system ?? null);
        const desc = itemDescription(item, idx, furnNames);
        y = drawItemBlock(page, item, idx, y, desc, furnTypes, handleSvg, knownFurn);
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
    system: systemLabel(it),
    name: it.name,
    size: `${it.width}×${it.height}`,
    qty: String(it.quantity),
    price: formatCents(it.unitPrice),
    sum: formatCents(it.total),
  }));
  const withSketches = opts.sketches !== false;
  // Сводные величины заказа: те же, что показывает карточка в интерфейсе.
  // Считаем по позициям, а не по строкам спецификации: это характеристики
  // изделий, а не материалов.
  const items = enriched.items ?? [];
  const qty = items.reduce((s, it) => s + (Number(it.quantity) || 0), 0);
  const areaM2 = items.reduce((s, it) => s + itemAreaM2(it) * (Number(it.quantity) || 0), 0);
  const total = Number(order.total) || 0;
  const cards = [
    { label: 'Позиций', value: String(items.length) },
    { label: 'Изделий', value: `${qty} шт.` },
    { label: 'Площадь', value: `${areaM2.toFixed(2)} м²` },
    {
      label: 'Средняя цена м²',
      value: areaM2 > 0 ? `${formatCents(Math.round(total / areaM2))} ₽` : '—',
    },
  ];
  return renderTableDocument({
    title: 'Коммерческое предложение',
    meta: [
      ['Заказ', order.number],
      ['Покупатель', order.customer || '—'],
      ['Дата', (order.createdAt ?? new Date().toISOString()).slice(0, 10)],
    ],
    columns: [
      { key: 'idx', label: '№', width: 4, align: 'center' },
      // Система — рядом с наименованием: по ней видно, по каким профилям и
      // фурнитуре посчитано окно. Ширину наименования уменьшили, чтобы
      // колонка системы не отняла места у остальных.
      { key: 'system', label: 'Система', width: 16, size: 8 },
      { key: 'name', label: 'Наименование', width: 26 },
      { key: 'size', label: 'Размер, мм', width: 13, align: 'center' },
      { key: 'qty', label: 'Кол-во', width: 7, align: 'right' },
      { key: 'price', label: 'Цена, ₽', width: 12, align: 'right' },
      { key: 'sum', label: 'Сумма, ₽', width: 13, align: 'right' },
    ],
    rows,
    cards,
    totals: [['ИТОГО:', `${formatCents(order.total)} ₽`]],
    extraPages: withSketches
      ? sketchPages(enriched, opts.furnTypes ?? null, opts.furnNames ?? null,
        opts.handleSvg ?? null, opts.furnPresets ?? null, { db: opts.db ?? null })
      : [],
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
/**
 * Название системы изделия для отчёта.
 *
 * Позиция хранит id системы (spec.system), а в документе нужно название:
 * «oda-13-30» в КП бесполезно, заказчик и производство знают «ОДА 13/30».
 * Название приходит с сервера (attachSystemNames) — отчёт не должен сам
 * лазить в базу за справочником.
 *
 * Пусто — значит система не записана (заказ старше систем) или справочника
 * нет. Печатаем «—», а не выдумываем название по умолчанию: документ не
 * должен утверждать того, чего нет в заказе.
 */
function systemLabel(item) {
  const name = item?.systemName ?? null;
  return name ? String(name) : '—';
}

export function specificationRows(order) {
  const rows = [];
  order.items.forEach((it, i) => {
    const lines = it.spec?.lines ?? [];
    if (!lines.length) {
      rows.push({
        pos: String(i + 1), system: systemLabel(it), name: it.name,
        article: '', articleSupplier: '', unit: '', qty: '', price: '', sum: '',
      });
      return;
    }
    const times = Math.max(1, Number(it.quantity) || 1);
    for (const l of lines) {
      const qty = (Number(l.qty) || 0) * times;
      rows.push({
        pos: String(i + 1),
        system: systemLabel(it),
        name: l.name,
        article: l.article ?? '',
        articleSupplier: l.articleSupplier ?? '',
        unit: l.unit,
        qty: l.unit === 'м' || l.unit === 'м²' ? qty.toFixed(3) : String(qty),
        price: formatCents(l.unitPrice),
        sum: formatCents(Math.round(qty * (Number(l.unitPrice) || 0))),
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
    price: formatCents(l.unitPrice),
    sum: formatCents(l.sum),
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
      // Система у каждой строки: в одном заказе бывают окна разных систем,
      // и закупщик должен видеть, к какому производству относится материал.
      { key: 'system', label: 'Система', width: 14, size: 8 },
      { key: 'name', label: 'Наименование', width: 21 },
      // Код и артикул — кеглем мельче: коды номенклатуры это 11–12 знаков
      // без пробелов, и при общем кегле они не влезали в колонку целиком
      // («PRDR00000…» вместо «PRDR0000022»). Обрезанный код бесполезен:
      // по нему ищут позицию.
      { key: 'article', label: 'Код', width: 12, size: 8 },
      { key: 'articleSupplier', label: 'Артикул поставщика', width: 16, size: 8 },
      // «Ед.» шире прочих узких колонок: единица бывает «компл», и при
      // ширине 5 pt она обрезалась в «ко…» — единица измерения терялась.
      { key: 'unit', label: 'Ед.', width: 7, align: 'center' },
      { key: 'qty', label: 'Кол-во', width: 9, align: 'right' },
      { key: 'price', label: 'Цена, ₽', width: 11, align: 'right' },
      { key: 'sum', label: 'Сумма, ₽', width: 12, align: 'right' },
    ],
    rows,
    totals: [['Итого по спецификации:', `${formatCents(materialTotal)} ₽`]],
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
        totals: [['Итого материалов:', `${formatCents(summaryTotal)} ₽`]],
      }]
      : [],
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
          size: m.width && m.height ? `${m.width}×${m.height}` : '',
          // Количество полостей в изделии, умноженное на число изделий
          area: ((m.width && m.height ? (m.width * m.height) / 1e6 : 0) * times).toFixed(3),
          price: formatCents(l.unitPrice),
          sum: formatCents(Math.round((m.width && m.height ? (m.width * m.height) / 1e6 : 0) * times * l.unitPrice)),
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
      // Название стеклопакета печатается полностью: колонка получает место,
      // освободившееся от убранной «Системы», а кегль подбирается под
      // колонку (noEllipsis — без многоточия).
      { key: 'glass', label: 'Стеклопакет', width: 34, noEllipsis: true },
      { key: 'size', label: 'Размер, мм', width: 12, align: 'center' },
      { key: 'area', label: 'Площадь, м²', width: 10, align: 'right' },
      { key: 'price', label: 'Цена, ₽/м²', width: 10, align: 'right' },
      { key: 'sum', label: 'Сумма, ₽', width: 11, align: 'right' },
    ],
    rows,
    totals: [['Площадь, м²:', area.toFixed(3)], ['Итого по стеклопакетам:', `${formatCents(sum)} ₽`]],
    footer: 'Размер — по световому проёму заполнения.',
    fontPath: opts.fontPath,
  });
}
