/**
 * Встраивание TrueType-шрифта в PDF (подмножество, Identity-H).
 *
 * Минимальный парсер TTF: читает таблицы cmap (формат 4 и 12), hmtx/hhea
 * (ширины), head/maxp (число глифов), loca/glyf (контуры) и упаковывает
 * нужные CID-подмножества как Type0/CIDFontType2.
 *
 * Задача — корректный русский текст в КП без внешних зависимостей.
 */

import { readFileSync } from 'node:fs';

const U32 = (b, o) => b.readUInt32BE(o);
const U16 = (b, o) => b.readUInt16BE(o);
const I16 = (b, o) => b.readInt16BE(o);

function tableDirectory(buf) {
  const numTables = U16(buf, 4);
  const tables = {};
  for (let i = 0; i < numTables; i += 1) {
    const off = 12 + i * 16;
    const tag = buf.toString('latin1', off, off + 4);
    tables[tag] = { offset: U32(buf, off + 8), length: U32(buf, off + 12) };
  }
  return tables;
}

function parseHead(buf, t) {
  const o = t.offset;
  return {
    unitsPerEm: U16(buf, o + 18),
    indexToLocFormat: I16(buf, o + 50),
  };
}

function parseMaxp(buf, t) {
  return { numGlyphs: U16(buf, t.offset + 4) };
}

function parseHhea(buf, t) {
  const o = t.offset;
  return { numberOfHMetrics: U16(buf, o + 34) };
}

function parseHmtx(buf, t, numberOfHMetrics) {
  const advance = [];
  for (let i = 0; i < numberOfHMetrics; i += 1) {
    advance.push(U16(buf, t.offset + i * 4));
  }
  // Остальные глифы наследуют последнюю ширину — вернём через индексатор
  const last = advance[advance.length - 1] ?? 0;
  return { advance, last };
}

function parseCmap(buf, t) {
  const o = t.offset;
  const numTables = U16(buf, o + 2);
  let best = null;
  for (let i = 0; i < numTables; i += 1) {
    const rec = o + 4 + i * 8;
    const platformID = U16(buf, rec);
    const encodingID = U16(buf, rec + 2);
    const offset = U32(buf, rec + 4);
    const sub = o + offset;
    const format = U16(buf, sub);
    const score = (platformID === 3 && encodingID === 10) ? 3 : (platformID === 3 && encodingID === 1) ? 2 : (platformID === 0) ? 1 : 0;
    if (score > 0 && (!best || score > best.score)) best = { score, sub, format };
  }
  if (!best) throw new Error('cmap: не найдена Unicode-таблица');
  return parseCmapSubtable(buf, best.sub, best.format);
}

/** Возвращает Map codepoint → glyphId */
function parseCmapSubtable(buf, s, format) {
  const map = new Map();
  if (format === 4) {
    const segX2 = U16(buf, s + 6);
    const endBase = s + 14;
    const startBase = endBase + segX2 + 2;
    const deltaBase = startBase + segX2;
    const rangeBase = deltaBase + segX2;
    const segCount = segX2 / 2;
    for (let i = 0; i < segCount; i += 1) {
      const end = U16(buf, endBase + i * 2);
      const start = U16(buf, startBase + i * 2);
      const delta = I16(buf, deltaBase + i * 2);
      const rangeOffset = U16(buf, rangeBase + i * 2);
      if (start === 0xFFFF) continue;
      for (let c = start; c <= end && c !== 0x10000; c += 1) {
        let gid;
        if (rangeOffset === 0) {
          gid = (c + delta) & 0xFFFF;
        } else {
          const addr = rangeBase + i * 2 + rangeOffset + (c - start) * 2;
          if (addr + 1 >= buf.length) continue;
          gid = U16(buf, addr);
          if (gid !== 0) gid = (gid + delta) & 0xFFFF;
        }
        if (gid !== 0) map.set(c, gid);
      }
    }
    return map;
  }
  if (format === 12) {
    const nGroups = U32(buf, s + 12);
    for (let i = 0; i < nGroups; i += 1) {
      const g = s + 16 + i * 12;
      const startChar = U32(buf, g);
      const endChar = U32(buf, g + 4);
      const startGlyph = U32(buf, g + 8);
      for (let c = startChar; c <= endChar; c += 1) map.set(c, startGlyph + (c - startChar));
    }
    return map;
  }
  throw new Error(`cmap: неподдерживаемый формат ${format}`);
}

/** Прочитать контуры глифа из glyf/loca (нужно для встраивания) */
function glyphData(buf, tables, indexToLocFormat, gid) {
  const loca = tables.loca.offset;
  const glyf = tables.glyf.offset;
  let start, end;
  if (indexToLocFormat === 0) {
    start = U16(buf, loca + gid * 2) * 2;
    end = U16(buf, loca + (gid + 1) * 2) * 2;
  } else {
    start = U32(buf, loca + gid * 4);
    end = U32(buf, loca + (gid + 1) * 4);
  }
  return buf.subarray(glyf + start, glyf + end);
}

export class TrueTypeFont {
  constructor(path) {
    this.buf = readFileSync(path);
    this.tables = tableDirectory(this.buf);
    this.head = parseHead(this.buf, this.tables.head);
    this.maxp = parseMaxp(this.buf, this.tables.maxp);
    this.hhea = parseHhea(this.buf, this.tables.hhea);
    this.hmtx = parseHmtx(this.buf, this.tables.hmtx, this.hhea.numberOfHMetrics);
    this.cmap = parseCmap(this.buf, this.tables.cmap);
    this.name = path;
  }

  advance(gid) {
    const a = this.hmtx.advance;
    return gid < a.length ? a[gid] : this.hmtx.last;
  }

  /** gid для символа (0, если нет) */
  gidFor(codepoint) {
    return this.cmap.get(codepoint) ?? 0;
  }

  /** Ширина текста в единицах шрифта (1000/em) */
  widthOf(str) {
    let w = 0;
    for (const ch of str) {
      const gid = this.gidFor(ch.codePointAt(0));
      w += this.advance(gid);
    }
    return (w * 1000) / this.head.unitsPerEm;
  }
}

/**
 * Собрать CIDFontType2 и сопутствующие объекты для подмножества.
 * Возвращает { fontDescriptorParts, cidFontParts, widths, subsetBuffer }.
 *
 * Упрощение: встраиваем полный glyf/loca как FontFile2 (TTC-безопасно),
 * — это допустимо для PDF и надёжнее, чем подрезать контуры.
 */
export function buildEmbeddedFont(font, usedCodepoints) {
  const gids = [...new Set([...usedCodepoints].map((c) => font.gidFor(c)).filter((g) => g !== 0))].sort((a, b) => a - b);
  // CID = GID глифа: код в потоке — одновременно CID композитного шрифта и
  // номер глифа в FontFile2. Тогда /CIDToGIDMap может быть /Identity, и
  // просмотрщики, читающие шрифт напрямую (игнорирующие карту и ToUnicode,
  // в том числе при копировании текста), возвращают настоящие буквы, а не
  // мусор от «чужого» номера глифа.
  const cpToCid = new Map();
  for (const cp of usedCodepoints) {
    const gid = font.gidFor(cp);
    if (gid) cpToCid.set(cp, gid);
  }
  const gidToCid = new Map(gids.map((g) => [g, g]));
  const maxCid = Math.max(0, ...cpToCid.values());
  if (maxCid > 0xFFFE) throw new Error(`шрифт: GID ${maxCid} не помещается в 2 байта Identity-H`);

  // FontFile2: используем исходный файл шрифта целиком (без подмножества).
  // Для PDF это допустимо; размер КП ~1 МБ не критичен.
  return {
    gids,
    gidToCid,
    cpToCid,
    cidToGid: new Map([...gidToCid.entries()].map(([gid, cid]) => [cid, gid])),
    fontFile: font.buf,
    unitsPerEm: font.head.unitsPerEm,
    advance: font.hmtx,
  };
}
