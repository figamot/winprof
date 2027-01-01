/**
 * Общее ядро PDF для всех печатных форм «ОкнаПрофи».
 *
 * PDF 1.7: встроенный TrueType (весь файл, FlateDecode), композитный шрифт
 * Type0/Identity-H, текст как глифы UTF-16BE. Кириллица работает без внешних
 * библиотек. Фигуры — векторные (прямоугольники, линии, кривые).
 *
 * Использование: const doc = new PdfDocument(); doc.page(p => { p.text(...) });
 * затем doc.toBuffer().
 */

import { deflateSync } from 'node:zlib';
import { existsSync } from 'node:fs';
import { TrueTypeFont, buildEmbeddedFont } from './ttf.js';

export const PAGE_W = 595.28; // A4, pt
export const PAGE_H = 841.89;
export const MARGIN = 40;

/**
 * Фирменные цвета печатных форм.
 *
 * Те же, что в интерфейсе (public/style.css): документ и приложение должны
 * выглядеть одной системой. Держим их здесь, чтобы формы не заводили свои
 * оттенки.
 */
export const INK = {
  accent: '#1f6feb',      // основной акцент
  accentSoft: '#eef4ff',  // подложка акцентных блоков
  accentLine: '#cddffb',  // граница акцентных блоков
  ink: '#1d2a38',         // основной текст
  muted: '#6b7c90',       // подписи
  line: '#dde4ec',        // тонкие линии
  surface: '#f8fafc',     // подложка карточек и полос таблицы
};

/**
 * Компоненты цвета PDF из hex-строки: '0.1216 0.4353 0.9216'.
 *
 * Возвращаются ТОЛЬКО числа: вызывающий сам решает, заливка это (`rg`) или
 * обводка (`RG`). PDF принимает компоненты 0..1; альфа не поддерживается —
 * прозрачные цвета печатаются как есть (документ всегда на белой бумаге).
 *
 * @param {string} hex — '#1f6feb'
 * @returns {string} три компонента через пробел
 */
export function rgbOp(hex) {
  const h = String(hex ?? '').replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0');
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const f = (v) => (Number.isFinite(v) ? v : 0).toFixed(4);
  return `${f(r)} ${f(g)} ${f(b)}`;
}

const FONT_CANDIDATES = [
  'C:\\Windows\\Fonts\\arial.ttf',
  'C:\\Windows\\Fonts\\segoeui.ttf',
  'C:\\Windows\\Fonts\\calibri.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/TTF/DejaVuSans.ttf',
];

export function findSystemFont() {
  for (const p of FONT_CANDIDATES) if (existsSync(p)) return p;
  return null;
}

/** Набор символов, который поддерживается всеми формами: ASCII, кириллица, знаки. */
function charset() {
  const set = new Set();
  for (let c = 32; c < 127; c += 1) set.add(c);
  for (let c = 0x0400; c <= 0x04FF; c += 1) set.add(c);
  for (const ch of '«»№₽–—…·×²³°±') set.add(ch.codePointAt(0));
  return set;
}

/** Общий экземпляр шрифта: парсинг TTF один раз на процесс. */
let fontCache = null;
function loadFont(fontPath) {
  const path = fontPath ?? findSystemFont();
  if (!path) throw new Error('Не найден TTF-шрифт с кириллицей. Укажите fontPath.');
  if (fontCache && fontCache.path === path) return fontCache;
  const font = new TrueTypeFont(path);
  const embedded = buildEmbeddedFont(font, charset());
  fontCache = { path, font, embedded, units: font.head.unitsPerEm };
  return fontCache;
}

class Pdf {
  constructor() { this.objects = []; }
  add(body, stream = null) { this.objects.push({ body, stream }); return this.objects.length; }
  set(id, body) { this.objects[id - 1] = { body, stream: null }; }
  build(catalogId) {
    const parts = [Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
    let offset = parts[0].length;
    const offsets = [0];
    this.objects.forEach((obj, i) => {
      offsets.push(offset);
      let chunk;
      if (obj.stream) {
        const z = deflateSync(obj.stream.data, { level: 9 });
        chunk = Buffer.concat([
          Buffer.from(`${i + 1} 0 obj\n<< ${obj.stream.dict ?? ''} /Length ${z.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'),
          z,
          Buffer.from('\nendstream\nendobj\n', 'latin1'),
        ]);
      } else {
        chunk = Buffer.from(`${i + 1} 0 obj\n${obj.body}\nendobj\n`, 'latin1');
      }
      parts.push(chunk);
      offset += chunk.length;
    });
    const xref = offset;
    let tail = `xref\n0 ${this.objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= this.objects.length; i += 1) tail += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    tail += `trailer\n<< /Size ${this.objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    parts.push(Buffer.from(tail, 'latin1'));
    return Buffer.concat(parts);
  }
}

/** Страница: накапливает операторы, знает текст и шрифт. */
export class PageCanvas {
  constructor(ctx) {
    this.ctx = ctx;
    this.ops = [];
    // Обратная таблица CID → GID строится один раз на встроенный шрифт:
    // раньше width() на каждый символ перебирала весь gidToCid, и подбор
    // общего масштаба чертежей (много замеров ширины строк) заметно тормозил.
  const { font, embedded } = ctx;
    // Таблица CID (кодпоинт) → GID уже встроена в embedded; нужен только
    // глиф вопросительного знака — замена отсутствующим символам.
    if (embedded.missingGid === undefined) embedded.missingGid = font.gidFor(0x3F);
    this.widthCache = new Map();
  }

  /** Ширина строки в pt. */
  width(str, size) {
    const key = String(str);
    let per = this.widthCache.get(key);
    if (per === undefined) {
      const { font, embedded, units } = this.ctx;
      let w = 0;
      for (const ch of key) {
        const cp = ch.codePointAt(0);
        const cid = embedded.cpToCid.get(cp);
        const gid = cid === undefined ? embedded.missingGid : embedded.cidToGid.get(cid) ?? 0;
        const adv = gid < font.hmtx.advance.length ? font.hmtx.advance[gid] : font.hmtx.last;
        w += adv / units;
      }
      per = w;
      this.widthCache.set(key, per);
    }
    return per * size;
  }

  /**
   * Текст. align: left | right | center.
   *
   * @param {string} [rgb] — цвет вида '#1f6feb'; без него текст чёрный.
   *   Цвет задаётся оператором `rg` (non-stroking) прямо перед BT.
   *
   *   Чёрный подставляется ЯВНО, а не «по умолчанию в PDF»: цвет графики в
   *   PDF — состояние, и текст без своего цвета наследовал последнюю заливку.
   *   Из-за этого размерные подписи эскиза оказывались синими: перед ними
   *   рисовался акцентный заголовок позиции.
   */
  text(x, y, size, str, align = 'left', rgb = null) {
    let xx = x;
    if (align === 'right') xx = x - this.width(str, size);
    else if (align === 'center') xx = x - this.width(str, size) / 2;
    this.ops.push(`${rgbOp(rgb ?? '#000000')} rg BT /F1 ${size} Tf ${xx.toFixed(2)} ${y.toFixed(2)} Td ${this.hex(str)} Tj ET`);
  }

  /**
   * Повёрнутый текст.
   *
   * (x, y) — точка привязки базовой линии; align выравнивает строку вдоль
   * её собственного направления. Угол — в градусах против часовой стрелки:
   * 90° поворачивает горизонтальный текст вертикально, «снизу вверх» (так
   * подписывают вертикальные размеры на чертежах). Матрица поворота задаётся
   * оператором `Tm`, поэтому текст остаётся векторным и встраивается тем же
   * шрифтом.
   *
   * @param {number} angle — градусы против часовой стрелки
   */
  textRotated(x, y, size, str, angle = 90, align = 'left', rgb = null) {
    let shift = 0;
    if (align === 'right') shift = -this.width(str, size);
    else if (align === 'center') shift = -this.width(str, size) / 2;
    const rad = ((Number(angle) || 0) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const num = (v) => (Math.abs(v) < 1e-9 ? '0' : v.toFixed(6));
    this.ops.push(`${rgbOp(rgb ?? '#000000')} rg BT /F1 ${size} Tf `
      + `${num(cos)} ${num(sin)} ${num(-sin)} ${num(cos)} ${x.toFixed(2)} ${y.toFixed(2)} Tm `
      + `${shift.toFixed(2)} 0 Td ${this.hex(str)} Tj ET`);
  }

  hex(str) {
    const { embedded } = this.ctx;
    let out = '';
    for (const ch of String(str)) {
      let cid = embedded.cpToCid.get(ch.codePointAt(0));
      if (cid === undefined) cid = embedded.cpToCid.get(0x3F) ?? 1;
      out += cid.toString(16).padStart(4, '0');
    }
    return `<${out}>`;
  }

  /**
   * Линия.
   *
   * @param {number} [gray] — серый 0..1, если цвет не задан
   * @param {string} [rgb] — цвет вида '#dde4ec'
   */
  line(x1, y1, x2, y2, width = 0.5, gray = 0.55, rgb = null) {
    const stroke = rgb ? rgbOp(rgb) : `${gray} ${gray} ${gray}`;
    this.ops.push(`${width} w ${stroke} RG ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
  }

  /**
   * Заливка прямоугольника.
   *
   * @param {number} [gray] — серый 0..1
   * @param {string} [rgb] — цвет вида '#f8fafc'
   */
  fillRect(x, y, w, h, gray = 0, rgb = null) {
    const fill = rgb ? `${rgbOp(rgb)} rg` : `${gray} g`;
    this.ops.push(`${fill} ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
  }

  /** Рамка прямоугольника (без заливки). */
  strokeRect(x, y, w, h, width = 0.6, rgb = '#dde4ec') {
    this.ops.push(`${width} w ${rgbOp(rgb)} RG ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`);
  }

  /**
   * Контур многоугольника (без заливки).
   *
   * @param {Array<[number, number]>} points — вершины в pt
   */
  strokePoly(points, width = 0.6, rgb = '#000000') {
    if (!Array.isArray(points) || points.length < 2) return;
    const path = points
      .map(([px, py], i) => `${px.toFixed(2)} ${py.toFixed(2)} ${i ? 'l' : 'm'}`)
      .join(' ');
    this.ops.push(`${width} w ${rgbOp(rgb)} RG ${path} h S`);
  }

  /**
   * Залить многоугольник цветом (без обводки).
   *
   * Используется в цветном варианте отчёта: кольца профилей — это четыре
   * многоугольника сторон, их заливка даёт сплошной профиль указанного цвета.
   *
   * @param {Array<[number, number]>} points — вершины в pt
   * @param {string} [rgb] — цвет вида '#3C3534'
   */
  fillPoly(points, rgb = '#000000') {
    if (!Array.isArray(points) || points.length < 3) return;
    const path = points
      .map(([px, py], i) => `${px.toFixed(2)} ${py.toFixed(2)} ${i ? 'l' : 'm'}`)
      .join(' ');
    this.ops.push(`${rgbOp(rgb)} rg ${path} h f`);
  }

  /**
   * Прямоугольник со скруглёнными углами.
   *
   * PDF не умеет радиусы, поэтому углы строятся четырьмя кубическими
   * кривыми Безье. Коэффициент 0.5523 — стандартное приближение четверти
   * окружности, при радиусах 3–8 pt отличий от настоящей дуги не видно.
   *
   * @param {object} [style]
   * @param {string} [style.fill] — цвет заливки
   * @param {string} [style.stroke] — цвет обводки
   * @param {number} [style.width] — толщина обводки
   */
  roundRect(x, y, w, h, r = 4, style = {}) {
    const k = 0.5522847498;
    const rr = Math.min(r, w / 2, h / 2);
    const x1 = x; const y1 = y; const x2 = x + w; const y2 = y + h;
    const ops = [];
    ops.push(`${(x1 + rr).toFixed(2)} ${y1.toFixed(2)} m`);
    ops.push(`${(x2 - rr).toFixed(2)} ${y1.toFixed(2)} l`);
    ops.push(`${(x2 - rr + rr * k).toFixed(2)} ${y1.toFixed(2)} ${x2.toFixed(2)} ${(y1 + rr - rr * k).toFixed(2)} ${x2.toFixed(2)} ${(y1 + rr).toFixed(2)} c`);
    ops.push(`${x2.toFixed(2)} ${(y2 - rr).toFixed(2)} l`);
    ops.push(`${x2.toFixed(2)} ${(y2 - rr + rr * k).toFixed(2)} ${(x2 - rr + rr * k).toFixed(2)} ${y2.toFixed(2)} ${(x2 - rr).toFixed(2)} ${y2.toFixed(2)} c`);
    ops.push(`${(x1 + rr).toFixed(2)} ${y2.toFixed(2)} l`);
    ops.push(`${(x1 + rr - rr * k).toFixed(2)} ${y2.toFixed(2)} ${x1.toFixed(2)} ${(y2 - rr + rr * k).toFixed(2)} ${x1.toFixed(2)} ${(y2 - rr).toFixed(2)} c`);
    ops.push(`${x1.toFixed(2)} ${(y1 + rr).toFixed(2)} l`);
    ops.push(`${x1.toFixed(2)} ${(y1 + rr - rr * k).toFixed(2)} ${(x1 + rr - rr * k).toFixed(2)} ${y1.toFixed(2)} ${(x1 + rr).toFixed(2)} ${y1.toFixed(2)} c`);
    ops.push('h');
    if (style.fill) {
      const save = style.stroke ? 'q ' : '';
      const restore = style.stroke ? ' Q' : '';
      this.ops.push(`${save}${rgbOp(style.fill)} rg ${ops.join(' ')} f${restore}`);
    }
    if (style.stroke) {
      this.ops.push(`${style.width ?? 0.6} w ${rgbOp(style.stroke)} RG ${ops.join(' ')} S`);
    }
  }

}

/**
 * Документ: набор страниц, общий шрифт.
 */
export class PdfDocument {
  constructor(fontPath) {
    this.ctx = loadFont(fontPath);
    this.pages = [];
  }

  /** Новая страница. Возвращает PageCanvas для рисования. */
  page() {
    const p = new PageCanvas(this.ctx);
    this.pages.push(p);
    return p;
  }

  toBuffer() {
    const { font, embedded, units } = this.ctx;
    const pdf = new Pdf();

    const fontFile = pdf.add(null, { data: font.buf, dict: `/Length1 ${font.buf.length}` });
    const descriptor = pdf.add(`<< /Type /FontDescriptor /FontName /Embedded /Flags 4 /FontBBox [0 -200 1000 800] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 ${fontFile} 0 R >>`);
    // Код в потоке — сам кодпоинт Unicode (CID=код): массив /W ключуется
    // теми же кодами, а поток /CIDToGIDMap ведёт кодпоинт к глифу в
    // FontFile2. Тогда и просмотрщики по спецификации, и «наивные»,
    // читающие код как есть кодпоинтом (путь копирования в буфер),
    // возвращают настоящую кириллицу.
    const wPairs = [...embedded.cpToCid.keys()].sort((a, b) => a - b).map((cp) => {
      const gid = embedded.codeToGid.get(cp);
      const adv = gid < font.hmtx.advance.length ? font.hmtx.advance[gid] : font.hmtx.last;
      return `${cp} [${Math.round((adv / units) * 1000)}]`;
    }).join(' ');

    const cidToGid = pdf.add(null, { data: buildCidToGidMap(embedded), dict: '' });
    const cidFont = pdf.add(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Embedded /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descriptor} 0 R /W [${wPairs}] /CIDToGIDMap ${cidToGid} 0 R >>`);

    // ToUnicode: без этой карты просмотрщик не знает, какой CID какой букве
    // соответствует, и кириллица отображается «абракодаброй».
    const toUni = buildToUnicode(embedded);
    const toUniId = pdf.add(null, { data: Buffer.from(toUni, 'latin1'), dict: '' });
    const type0 = pdf.add(`<< /Type /Font /Subtype /Type0 /BaseFont /Embedded /Encoding /Identity-H /DescendantFonts [${cidFont} 0 R] /ToUnicode ${toUniId} 0 R >>`);

    const pagesId = pdf.add('PLACEHOLDER');
    const pageIds = this.pages.map((p) => {
      const content = Buffer.from(p.ops.join('\n'), 'latin1');
      const contentId = pdf.add(null, { data: content, dict: '' });
      return pdf.add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${type0} 0 R >> >> >>`);
    });
    pdf.set(pagesId, `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`);
    const catalog = pdf.add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
    return pdf.build(catalog);
  }
}

/**
 * Построить поток /CIDToGIDMap (кодпоинт → GID).
 *
 * Код в потоке — кодпоинт Unicode; по 2 байта big-endian на код, нулевые
 * записи нулевые. Поток ведёт просмотрщик от кода к глифу в FontFile2.
 *
 * @param {object} embedded — результат buildEmbeddedFont
 * @returns {Buffer}
 */
export function buildCidToGidMap(embedded) {
  const maxCid = Math.max(...embedded.cidToGid.keys());
  const buf = Buffer.alloc((maxCid + 1) * 2, 0);
  for (const [cid, gid] of embedded.cidToGid) {
    buf.writeUInt16BE(gid & 0xFFFF, cid * 2);
  }
  return buf;
}

/**
 * Построить CMap /ToUnicode (код → Unicode).
 *
 * Без этой таблицы просмотрщик PDF не знает, какой CID соответствует какой
 * букве: копирование текста из PDF даёт мусор.
 *
 * @param {object} embedded — результат buildEmbeddedFont
 * @returns {string} тело CMap для потокового объекта
 */
export function buildToUnicode(embedded) {
  // Обратный маппинг: CID → кодпоинт
  const cidToCp = new Map();
  for (const [cp, cid] of embedded.cpToCid) cidToCp.set(cid, cp);

  const cids = [...cidToCp.keys()].sort((a, b) => a - b);
  const hex4 = (n) => n.toString(16).toUpperCase().padStart(4, '0');

  // Подряд идущие CID+CP собираем в bfrange, одиночные — в bfchar
  const ranges = [];
  const singles = [];
  let i = 0;
  while (i < cids.length) {
    const start = cids[i];
    const startCp = cidToCp.get(start);
    let j = i + 1;
    while (
      j < cids.length
      && cids[j] === cids[j - 1] + 1
      && cidToCp.get(cids[j]) === cidToCp.get(cids[j - 1]) + 1
    ) j += 1;
    const end = cids[j - 1];
    const endCp = cidToCp.get(end);
    if (end > start) ranges.push(`<${hex4(start)}> <${hex4(end)}> <${hex4(startCp)}>`);
    else singles.push(`<${hex4(start)}> <${hex4(startCp)}>`);
    i = j;
  }

  // Блоки по 100 записей (лимит спецификации PDF для bfchar/bfrange)
  const chunks = [];
  for (let k = 0; k < singles.length; k += 100) {
    const part = singles.slice(k, k + 100);
    chunks.push(`${part.length} beginbfchar`, ...part, 'endbfchar');
  }
  for (let k = 0; k < ranges.length; k += 100) {
    const part = ranges.slice(k, k + 100);
    chunks.push(`${part.length} beginbfrange`, ...part, 'endbfrange');
  }

  return [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
    ...chunks,
    'endcmap',
    'CMapName currentdict /CMap defineresource pop',
    'end',
    'end',
  ].join('\n');
}

/** Табличная раскладка: колонки с шириной и выравниванием. */
export function tableLayout(columns, totalWidth = PAGE_W - 2 * MARGIN) {
  const sum = columns.reduce((s, c) => s + c.width, 0);
  const k = totalWidth / sum;
  let x = MARGIN;
  return columns.map((c) => {
    const col = { ...c, x, w: c.width * k };
    x += col.w;
    return col;
  });
}

/** Обрезать строку по ширине с многоточием. */
export function fitText(page, str, size, maxWidth) {
  let s = String(str ?? '');
  if (page.width(s, size) <= maxWidth) return s;
  while (s.length > 1 && page.width(s + '…', size) > maxWidth) s = s.slice(0, -1);
  return s + '…';
}
