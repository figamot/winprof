/**
 * Рендеринг схемы окна на Canvas 2D — по модели «дерево контуров + профили».
 * Браузерный модуль (импортирует schemaBuilder.js).
 */

import {
  buildGeometry, layoutContours, rootContour, buildMuntins, mirrorGeo, fillSizeOf, handleSpot,
  attachmentsBounds,
  KIND_SASH, PROFILE_WIDTHS, sideWidths, resolvePalette, shadeHex, onlayLook, woodLook,
  cornerOptions, ringPolysForJoint, onlayOutlineOptions,
  CORNER_H_LONG, CORNER_V_LONG, CORNER_MITER,
} from './schemaBuilder.js?v=399';

// Геометрия подписей размеров. Объявлена до drawSchema: от неё зависит расчёт
// отступов холста под размерные линии.
// У горизонтального размера текст стоит НАД линией на DIM_TEXT_GAP, у
// вертикального — повёрнут на 90° и стоит СЛЕВА от линии. Концы линий
// заканчиваются залитой стрелкой длиной в высоту текста.
//
// DIM_FONT — высота текста размера на ЭКРАНЕ. Печатные формы могут попросить
// мельче через opts.dimFont; тогда шаг между линиями и длина стрелки
// пересчитываются от фактического шрифта (см. drawSchema).
const DIM_FONT = 11;
const DIM_TEXT_GAP = 5;
// Шаг между соседними размерными линиями: высота текста + 15 px. Пятёрка сверх
// прежних 10 px — запас, чтобы подписи соседних уровней не слипались, когда
// добавляется габарит «в сборе» и размеры доборов.
const DIM_STEP_EXTRA = 15;
const DIM_ARROW_HALF = 3;
// Длина засечки на конце размерной линии (перпендикулярно линии), px.
// 10 px: длинные засечки в 20 px на эскизе в КП выглядели как кресты и
// забивали сам чертёж — при уменьшении шрифта размеров они стали заметнее
// подписей.
const DIM_TICK_LEN = 10;
// Отступ ТЕКСТА размера от края рамы. Текст стоит над размерной линией
// (горизонтальные) или слева от неё (вертикальные), поэтому сама линия
// отодвигается дальше на DIM_TEXT_GAP.
const DIM_TEXT_EDGE_GAP = 20;
// Смещение размерной линии уровня 0 от края рамы
const DIM_LINE_GAP = DIM_TEXT_EDGE_GAP + DIM_TEXT_GAP;

// Линии открывания створки (треугольник направления).
// Изнутри — сплошная тонкая линия. Снаружи — пунктир: ручка с той стороны
// створки не видна, и пунктир показывает, что это условная линия, а не ребро
// изделия на фасаде.
const TRI_STROKE = 'rgba(40,40,40,0.75)';
const TRI_WIDTH = 0.9;
const TRI_DASH = [4, 3];

// Отверстия под ручку на эскизе — их рисуем, пока модель ручки не выбрана.
// Три кружка друг над другом: два винта ⌀10 мм и ось ручки ⌀12 мм между ними.
// Размеры настоящие, в миллиметрах, и на холст переносятся как есть —
// без нижней границы и без увеличения: отверстие на чертеже должно быть
// того же размера, что и в изделии.
const HANDLE_HOLE_SMALL_R = 5;    // ⌀10 мм — отверстия под винты
const HANDLE_HOLE_MID_R = 6;      // ⌀12 мм — отверстие под ось ручки
// Расстояние между центрами крайних отверстий, мм. Среднее стоит посередине.
const HANDLE_HOLE_SPAN = 43;
// Насколько заливка темнее цвета рамы: отверстие — углубление, оно затенено
const HANDLE_HOLE_FILL_K = -0.15;
// Контур чуть темнее заливки — так отверстие читается как выемка, а не как
// наклейка. Толщина 1 px: тонкая линия не съедает сам кружок.
const HANDLE_HOLE_EDGE_K = -0.3;
const HANDLE_HOLE_WIDTH = 1;

// Отверстия рисуются ТОЛЬКО в реальных миллиметрах, без нижней границы и без
// увеличения. На масштабе конструктора (~0.25 px/мм) отверстие ⌀10 мм — это
// 2.5 px: на общем виде его почти не видно, и это правильно для чертежа.
// Видно его становится при увеличении — размер при этом не меняется, растёт
// только масштаб чертежа. Так же ведут себя размеры деталей в любой CAD.

const COLORS = {
  wood: '#8B6B47',
  woodDark: '#6B5235',
  woodLight: '#A8865E',
  alu: '#9AA5B1',
  aluLight: '#B8C4D2',
  aluDark: '#7A8591',
  glassA: '#ddeeff',
  glassB: '#d0ddff',
  glassC: '#eeffff',
  ink: '#233348',
  dim: '#8899aa',
  dimText: '#5a6b7d',
  select: '#1f6feb',
  hover: 'rgba(31,111,235,0.10)',
};

/**
 * Нарисовать схему.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} cssW
 * @param {number} cssH
 * @param {Object} schema
 * @param {Object} [opts] {selectedCnstr, selectedFillings, hoverCnstr, showDims}
 * @returns {Object} трансформация {scale, ox, oy, toModel}
 */
/** Затемнить hex-цвет (#rrggbb) на долю k (0..1). */
function darken(hex, k) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.round(((n >> 16) & 255) * (1 - k));
  const g = Math.round(((n >> 8) & 255) * (1 - k));
  const b = Math.round((n & 255) * (1 - k));
  return `rgb(${r},${g},${b})`;
}

/**
 * Значение поля контура с наследованием вверх по дереву.
 * В референсе фурнитура задана на промежуточном контуре, а не на створке.
 *
 * `skipRoot` исключает корневой контур из поиска (сам запрошенный контур
 * учитывается всегда). Корень — всё изделие, а не проём: если ссылка на
 * пресет оказалась на раме, все створки «наследовали» её, и снять фурнитуру
 * со створки было нельзя — наследование подставляло её обратно.
 */
function inherited(schema, cnstr, field, opts = {}) {
  let cur = schema.constructions.find((c) => c.cnstr === cnstr);
  let guard = 0;
  while (cur && guard++ < 100) {
    const isRoot = cur.parent === 0;
    if (!(opts.skipRoot && isRoot && cur.cnstr !== cnstr)) {
      const v = cur[field];
      if (v !== undefined && v !== null && v !== '' && v !== 0) return v;
    }
    if (isRoot) break;
    cur = schema.constructions.find((c) => c.cnstr === cur.parent);
  }
  return null;
}

/**
 * План размерных линий на эскизе: что мерить и на каком уровне.
 *
 * Отдельная чистая функция, потому что раскладка уровней — самая хрупкая часть
 * чертежа: от неё зависит, наедут ли подписи друг на друга и не уедет ли
 * размер за холст. Здесь только арифметика по модели, без канвы.
 *
 * Уровни (от ближнего к дальнему):
 *   0 — цепочка между осями импостов (есть только когда есть импосты);
 *   1 — габарит изделия (без импостов встаёт на уровень 0);
 *   следующий — габарит ВМЕСТЕ с приставными профилями, только если доборы
 *   действительно выходят за раму, иначе он дублировал бы габарит изделия.
 *
 * Плюс отдельно — высота каждого приставного профиля. Длина добора равна длине
 * стороны рамы и уже стоит на габарите, а высота нигде не показана.
 * Горизонтальные доборы меряем по вертикали слева от чертежа, вертикальные —
 * по горизонтали сверху: габаритные линии идут снизу и справа, так они не
 * пересекаются.
 *
 * @param {{W:number, H:number, geo:Object, bnd:Object, isVisible?:Function}} o
 * @returns {{hDims:Object[], vDims:Object[], attachDims:Object[]}}
 */
export function planDimensions({ W, H, geo, bnd, isVisible }) {
  const visible = typeof isVisible === 'function' ? isVisible : () => true;

  // Уникальные оси импостов вдоль оси X (вертикальные) или Y (горизонтальные).
  // Половины разрезанного импоста стоят на одной оси — это одно звено.
  const axisPositions = (dir) => {
    const extent = dir === 'v' ? W : H;
    const seen = [];
    for (const imp of geo.imposts || []) {
      if (!visible(imp) || imp.dir !== dir) continue;
      const pos = dir === 'v' ? imp.x1 : imp.y1;
      if (!(pos > 1 && pos < extent - 1)) continue;
      if (seen.some((o) => Math.abs(o.pos - pos) < 1)) continue;
      seen.push({ pos, imp });
    }
    return seen.sort((a, b) => a.pos - b.pos);
  };

  // Цепочка от края до края: 0 → ось1 → … → осьN → габарит.
  // Звено правит ТУ ось, что стоит на его дальнем конце: у первого звена это
  // первая ось, у средних — следующая, у последнего звена ось стоит на
  // ближнем конце (дальний — неподвижный край изделия).
  const buildChain = (axes, extent, dir) => {
    if (!axes.length) return [];
    const stops = [0, ...axes.map((a) => a.pos), extent];
    const out = [];
    for (let i = 0; i + 1 < stops.length; i += 1) {
      const from = stops[i];
      const to = stops[i + 1];
      const isLast = i === stops.length - 2;
      out.push({
        from, to,
        label: String(Math.round(to - from)),
        kind: 'impost-span', dir, level: 0,
        // Ось, которую двигает правка этого звена
        movePos: isLast ? from : to,
        // Начало отсчёта для нового размера (для последнего звена — край)
        anchor: isLast ? extent : from,
        last: isLast,
        extent,
      });
    }
    return out;
  };

  const hChain = buildChain(axisPositions('v'), W, 'v');
  const vChain = buildChain(axisPositions('h'), H, 'h');
  // Габаритные линии добавляются в самом конце: они всегда на последнем
  // уровне, дальше всех остальных размеров. Поэтому здесь только цепочки.
  const hDims = [...hChain];
  const vDims = [...vChain];

  // Высота каждого приставного профиля.
  //
  // Все размеры на чертеже стоят снизу и справа, поэтому и эти идут туда же.
  // Куда именно — решает направление измерения, а не сторона профиля:
  //   — у профиля Низ/Верх высота — это протяжённость по Y, значит размер
  //     вертикальный, и его линия встаёт в правый столбец;
  //   — у профиля Лев/Прав высота — протяжённость по X, размер горизонтальный,
  //     линия встаёт в нижний ряд.
  // Уровень — только 0 или 1: размеры доборов не должны отодвигать чертёж.
  // Сначала пробуем ближний, при наложении — следующий; если заняты оба,
  // остаёмся на уровне 1 и дальше не уходим.
  const ATTACH_LEVELS = [0, 1];
  const overlaps = (a, b) => Math.min(a.to, b.to) - Math.max(a.from, b.from) > 0.5;
  // Уже занятые участки по столбцам: габаритные линии плюс ранее поставленные
  // размеры доборов. Без второго на два добора одной высоты на одной стороне
  // подписи легли бы одна на другую.
  const placed = { h: [], v: [] };
  const packLevel = (axis, span) => {
    for (const level of ATTACH_LEVELS) {
      const busy = [...(axis === 'h' ? hDims : vDims), ...placed[axis]]
        .filter((d) => d.level === level);
      if (!busy.some((d) => overlaps(d, span))) return level;
    }
    return ATTACH_LEVELS[ATTACH_LEVELS.length - 1];
  };
  // ─── Размеры заполнения створки без профиля по стороне ───
  // Если ширина стороны створки равна нулю, детали там нет, и габарит створки
  // по этой стороне задаёт стекло. Поэтому и размерная линия снизу (ширина)
  // или сбоку (высота) ставится по заполнению: створка без профиля по
  // горизонтальной стороне меряется шириной стекла, по вертикальной — высотой.
  // Отсутствие профиля видно по геометрии: у створки есть полосы с pos, и
  // сторона без профиля помечена `_removed`. Так правило работает и для
  // нулевой ширины, и для стороны, снятой командой «Удалить …».
  const sashProfiles = (geo.profiles || []).filter((p) => p.elm_type === 'Створка');
  const sideGone = (pos) => sashProfiles.some((p) => p.pos === pos && p._removed);
  const fillByWidth = sideGone('Лев') || sideGone('Прав');
  const fillByHeight = sideGone('Верх') || sideGone('Низ');
  if (fillByWidth || fillByHeight) {
    for (const g of (geo.glasses || [])) {
      if (!visible(g) || g.kind !== KIND_SASH) continue;
      if (!(g.w > 10 && g.h > 10)) continue;
      if (fillByWidth) {
        const span = { from: g.x1, to: g.x2 };
        const dim = {
          kind: 'fill-width', readOnly: true, axis: 'h',
          label: String(Math.round(g.w)),
          from: span.from, to: span.to,
          level: packLevel('h', span),
        };
        hDims.push(dim);
        placed.h.push(dim);
      }
      if (fillByHeight) {
        const span = { from: g.y1, to: g.y2 };
        const dim = {
          kind: 'fill-height', readOnly: true, axis: 'v',
          label: String(Math.round(g.h)),
          from: span.from, to: span.to,
          level: packLevel('v', span),
        };
        vDims.push(dim);
        placed.v.push(dim);
      }
    }
  }

  const attachDims = [];
  const seenSize = new Set();
  for (const a of (geo.attachments || [])) {
    if (!visible(a)) continue;
    const hgt = Math.round(a.height);
    if (!(hgt > 0)) continue;
    // Один размер на сторону и высоту: доборы одной высоты на одной стороне
    // лежат друг поверх друга, и подписи наложились бы одна на другую.
    const key = a.side + '|' + hgt;
    if (seenSize.has(key)) continue;
    seenSize.add(key);
    const alongY = a.side === 'Низ' || a.side === 'Верх';
    // Вдоль Y — вертикальный размер справа; вдоль X — горизонтальный снизу
    const axis = alongY ? 'v' : 'h';
    const span = alongY
      ? { from: a.y1, to: a.y2 }
      : { from: a.x1, to: a.x2 };
    const dim = {
      kind: 'attach-size',
      side: a.side,
      attachId: a.attachId,
      label: String(hgt),
      readOnly: true,
      axis,
      level: packLevel(axis, span),
      from: span.from,
      to: span.to,
    };
    attachDims.push(dim);
    placed[axis].push(dim);
  }

  // ─── Габаритные линии — всегда последний уровень ───
  // Габарит изделия встаёт дальше всех цепочек, размеров заполнений и доборов;
  // габарит «в сборе» (когда доборы выступают за раму) — ещё дальше. Так
  // главный размер всегда читается первым по внешнему краю чертежа.
  // Размеры доборов лежат отдельным списком, но на тех же линиях: их уровни
  // тоже заняты, иначе габарит встал бы на чужую линию.
  const lastLevel = (dims, axis) => {
    let max = -1;
    for (const d of dims) max = Math.max(max, Number(d.level) || 0);
    for (const d of attachDims) {
      if (d.axis === axis) max = Math.max(max, Number(d.level) || 0);
    }
    return max + 1;
  };
  hDims.push({
    from: 0, to: W, label: String(Math.round(W)), kind: 'width', level: lastLevel(hDims, 'h'),
  });
  vDims.push({
    from: 0, to: H, label: String(Math.round(H)), kind: 'height', level: lastLevel(vDims, 'v'),
  });
  const bndW = bnd.x2 - bnd.x1;
  const bndH = bnd.y2 - bnd.y1;
  if (bndW > W + 0.5) {
    hDims.push({
      from: bnd.x1, to: bnd.x2, label: String(Math.round(bndW)),
      kind: 'overall-width', level: lastLevel(hDims, 'h'), readOnly: true,
    });
  }
  if (bndH > H + 0.5) {
    vDims.push({
      from: bnd.y1, to: bnd.y2, label: String(Math.round(bndH)),
      kind: 'overall-height', level: lastLevel(vDims, 'v'), readOnly: true,
    });
  }

  return { hDims, vDims, attachDims };
}

/**
 * Тип открывания поворотно-откидной фурнитуры — так он записан в каталоге.
 *
 * Поворотно-откидная створка открывается двумя способами, и на чертеже это
 * показывают ДВУМЯ треугольниками: один — поворот (вершина на стороне ручки),
 * второй — откидывание (вершина вверху). У поворотной створки треугольник
 * один, поэтому тип нужно различать.
 */
export const OPEN_TYPE_TURN_TILT = 'ПоворотноОткидное';

/**
 * Тип открывания фурнитуры, стоящей на контуре.
 *
 * В схеме у контура есть только ссылка на пресет (`furn`), а тип открывания —
 * свойство самого пресета в каталоге. Карту «пресет → тип» передаёт
 * вызывающий код: она уже загружена для выпадающего списка фурнитуры.
 *
 * Тип наследуется по дереву контуров: если на створке фурнитура не выбрана,
 * берётся ближайшая заданная выше по дереву — ровно так же, как это делает
 * расчёт спецификации.
 *
 * @param {object} schema
 * @param {number} cnstr
 * @param {Map<string,string>|Record<string,string>|null} types
 * @returns {string} 'Поворотное' | 'ПоворотноОткидное' | 'Откидное' | ''
 */
export function furnOpenTypeOf(schema, cnstr, types) {
  if (!types) return '';
  const ref = inherited(schema, cnstr, 'furn', { skipRoot: true });
  if (!ref) return '';
  const value = types instanceof Map ? types.get(ref) : types[ref];
  return String(value ?? '');
}

/**
 * Фурнитура контура (с наследованием по дереву) — ссылка на пресет или ''.
 *
 * Отдельно от furnOpenTypeOf: тот отдаёт ТИП открывания и пустую строку ещё и
 * тогда, когда пресет есть, но его нет в карте типов. Здесь важно только
 * одно — выбрана фурнитура или нет. Створка без фурнитуры не открывается,
 * поэтому у неё нет ни треугольника направления, ни типа открывания, а на
 * заполнении пишется «Без фурнитуры».
 *
 * Ссылка может устареть: пресет удалили из каталога, или схему принесли из
 * другой базы. Панель свойств в этом случае показывает «— не задана —»,
 * потому что такого варианта в списке нет. Чертёж должен считать так же,
 * иначе на створке остаются треугольники открывания при пустом поле, а
 * надпись «Без фурнитуры» не появляется — створка выглядит открывающейся,
 * хотя открывать её нечем.
 *
 * Поэтому, если передан набор известных каталогу ссылок, ссылка вне набора
 * считается отсутствующей. Пустой набор означает «каталог не загружен» —
 * тогда проверять нечем и поведение остаётся прежним.
 *
 * Наследуется по дереву контуров так же, как direction и h_ruch.
 *
 * @param {object} schema
 * @param {number} cnstr
 * @param {Set<string>} [known] — ссылки пресетов, которые есть в каталоге
 * @returns {string} ref пресета или ''
 */
export function furnOf(schema, cnstr, known = null) {
  const ref = inherited(schema, cnstr, 'furn', { skipRoot: true }) || '';
  if (!ref) return '';
  if (known instanceof Set && known.size && !known.has(ref)) return '';
  return ref;
}

/**
 * Надпись на заполнении створки, на которую не назначена фурнитура.
 *
 * Такой створке нечего открывать: фурнитуры нет, направления открывания нет,
 * треугольника на чертеже тоже нет. Вместо размера стеклопакета на самом
 * заполнении пишется эта надпись — тем же шрифтом и цветом, что и размер,
 * чтобы не выбиваться из оформления чертежа.
 */
export const NO_FURN_LABEL = 'Без фурнитуры';

// Расстояние между строками двухстрочной подписи заполнения, px. Шрифт
// подписи — 11 px, поэтому 16 px даёт нормальный межстрочный интервал:
// строки не слипаются и не разъезжаются.
const LABEL_LINE = 16;

// Нижний предел кегля подписей, вписываемых в полосу заполнения: меньше
// 6 px текст превращается в нечитаемый шум, поэтому дальше не уменьшаем.
const MIN_FIT_FONT = 6;

/**
 * Нарисовать подпись по центру (cx, cy), вписав её в полосу maxWidth px.
 *
 * Фраза не помещается при данном кегле — разбиваем её по словам на строки
 * («Без» / «фурнитуры») с тем же LABEL_LINE, что и двухстрочная подпись
 * заполнения. Отдельное слово шире полосы — уменьшаем кегль (не ниже
 * MIN_FIT_FONT px): подпись не должна выезжать за край заполнения и
 * наезжать на соседнюю створку. Блок строк центрируется по cy.
 *
 * @param {Object} ctx
 * @param {string} text — подпись
 * @param {number} cx @param {number} cy — центр блока строк, px
 * @param {number} maxWidth — максимальная ширина строки, px
 * @param {number} font — базовый кегль, px
 */
function drawFittedLabel(ctx, text, cx, cy, maxWidth, font) {
  const words = String(text).split(' ');
  let size = Math.max(MIN_FIT_FONT, font);
  let lines = [String(text)];
  // Жадная раскладка по словам; если слово шире полосы — кегль вниз.
  for (;;) {
    ctx.font = `${size}px system-ui, Arial`;
    lines = [];
    let cur = '';
    for (const w of words) {
      const candidate = cur ? `${cur} ${w}` : w;
      if (!cur || ctx.measureText(candidate).width <= maxWidth) cur = candidate;
      else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    const longest = Math.max(...lines.map((l) => ctx.measureText(l).width));
    if (longest <= maxWidth || size <= MIN_FIT_FONT) break;
    size -= 1;
  }
  const y0 = cy - ((lines.length - 1) * LABEL_LINE) / 2;
  for (let i = 0; i < lines.length; i += 1) ctx.fillText(lines[i], cx, y0 + i * LABEL_LINE);
}

/**
 * Прямоугольники четырёх деталей кольца (рама или створка) в миллиметрах.
 *
 * Длинная деталь идёт на полную сторону, короткая упирается в неё торцом —
 * поэтому короткая короче на две ширины профиля. Её торец и есть шов, а
 * контур детали уже обводит его линией, отдельный шов рисовать не нужно.
 *
 * `cutByCorner === false` — обрезки нет: все четыре детали идут на полный
 * габарит стороны и перекрываются в углах. Так изделие и выглядит, когда
 * галка «Обрезать по углу» выключена: длина детали равна габариту.
 *
 * Функция на уровне модуля, потому что её зовут двое: отрисовка кольца
 * (`drawRing`) и построение хотзон в app.js. Пока прямоугольники считались в
 * двух местах, хотзоны отставали от картинки: они были привязаны к ширине
 * профиля по периметру и не учитывали вид соединения углов.
 *
 * Прямоугольник — это габарит нарисованной детали (по её полигону). Форма
 * стыка от галки «Обрезать по углу» не зависит, поэтому и хотзона от неё не
 * зависит: галка меняет только длину заготовки в спецификации.
 *
 * @param {{x1:number,y1:number,x2:number,y2:number}} r — габарит кольца, мм
 * @param {number|{left:number,top:number,right:number,bottom:number}} pw —
 *   общая ширина профиля кольца или своя ширина каждой стороны, мм
 * @param {number} joint — код соединения
 * @param {boolean} [_cutByCorner] — не используется, см. выше
 * @returns {{Лев:Object, Прав:Object, Верх:Object, Низ:Object}} прямоугольники
 *   в форме {x, y, w, h}
 */
export function ringRects(r, pw, joint, _cutByCorner = true) {
  const polys = ringPolysForJoint(r.x1, r.y1, r.x2, r.y2, pw, joint, true);
  const box = (poly) => {
    const xs = poly.map((p) => p[0]);
    const ys = poly.map((p) => p[1]);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  };
  return {
    Лев: box(polys.Лев),
    Прав: box(polys.Прав),
    Верх: box(polys.Верх),
    Низ: box(polys.Низ),
  };
}

export function drawSchema(ctx, cssW, cssH, schema, opts = {}) {
  // Поле вокруг чертежа. Для эскизов в списке заказов холст крошечный, и
  // стандартные 56 px съели бы всё место — там поле задаётся через opts.margin.
  const MARGIN = Number.isFinite(opts.margin) ? Math.max(0, opts.margin) : 56;
  const W = schema.width;
  // Ссылки пресетов, которые есть в каталоге. Нужны, чтобы чертёж считал
  // «фурнитура задана» так же, как панель свойств: устаревшая ссылка там
  // выглядит как «— не задана —», и треугольники на чертеже ей противоречили.
  const knownFurn = opts.knownFurn instanceof Set && opts.knownFurn.size
    ? opts.knownFurn
    : null;
  const H = schema.height;

  // Вид «снаружи» — поворот на 180° вокруг вертикальной оси: X' = W − X.
  // Накладки оказываются ближе к наблюдателю, дерево уходит за них.
  // Нужен уже здесь: на виде снаружи зеркалятся и границы приставных профилей.
  const flipX = opts.view === 'outside';

  /**
   * Ширины сторон кольца с учётом зеркала вида снаружи.
   *
   * Геометрия на виде снаружи уже отражена (X' = W − X), поэтому своя ширина
   * правой стороны встаёт слева, а левой — справа. Верх и низ не меняются.
   * Без этого при разных ширинах сторон кольцо и хотзоны не совпадали бы с
   * зеркальной геометрией.
   */
  const sideW = (kind) => {
    const w = sideWidths(kind);
    return flipX ? { left: w.right, right: w.left, top: w.top, bottom: w.bottom } : w;
  };

  // ─── Габарит для подгонки ───
  // Приставные профили (добор, эркер, соединитель рам) выходят ЗА габарит
  // рамы наружу, поэтому масштаб и центрирование считаем по расширенному
  // прямоугольнику: иначе полоса уезжала бы за край холста.
  const bndModel = attachmentsBounds(schema);
  // На виде снаружи X зеркалится, поэтому прямоугольник переворачивается
  // относительно ширины изделия. Без этого центрирование уезжало бы на
  // разницу выступов слева и справа.
  const bnd = flipX
    ? { x1: W - bndModel.x2, y1: bndModel.y1, x2: W - bndModel.x1, y2: bndModel.y2 }
    : bndModel;
  const BX = bnd.x1;
  const BY = bnd.y1;
  const BW = Math.max(1, bnd.x2 - bnd.x1);
  const BH = Math.max(1, bnd.y2 - bnd.y1);

  // Скрытые элементы и геометрия нужны уже здесь: от числа уровней размерных
  // линий зависит резерв места под них, а уровни считает planDimensions.
  const hidden = opts.hidden instanceof Set ? opts.hidden : new Set(opts.hidden || []);
  // Элемент виден, если он не скрыт и не удалён. Удаление сильнее
  // скрытия: такие элементы не рисуются и не дают хотзон.
  const vis = (item) => !item || !item._key || (!hidden.has(item._key) && !item._removed);
  const geo = flipX ? mirrorGeo(buildGeometry(schema), W) : buildGeometry(schema);

  // ─── fit() ───
  // Снизу и справа рисуются размерные линии. Что мерить и на каком уровне —
  // решает planDimensions: там же габарит «в сборе» и размеры доборов.
  // Резерв под размеры считаем заранее, чтобы ничего не уезжало за край.
  const plan = opts.showDims !== false
    ? planDimensions({ W, H, geo, bnd, isVisible: vis })
    : null;

  // Высота шрифта размерных подписей, px.
  //
  // По умолчанию DIM_FONT (11 px) — это размер для экрана, где холст крупный.
  // Печать КП ужимает эскиз до ~240 pt на A4, и те же 11 px превращались в
  // подпись крупнее самого чертежа. Печатные формы просят мельче через
  // opts.dimFont. Шаг между уровнями пересчитываем от фактического шрифта:
  // иначе соседние подписи слипались бы при уменьшении.
  const dimFont = Math.max(6, Number(opts.dimFont) || DIM_FONT);
  const dimStep = dimFont + DIM_STEP_EXTRA;

  // Отступ линии самого дальнего уровня от кромки чертежа. Считаем его по
  // ФАКТИЧЕСКИМ уровням, а не по их числу: с появлением габарита «в сборе» и
  // размеров доборов уровней стало больше, и прежняя прикидка «уровней × шаг»
  // оставляла последнюю линию за холстом.
  const maxLevel = (dims) => (dims.length
    ? Math.max(...dims.map((d) => d.level ?? 0))
    : -1);
  const dimSpan = (level) => (level < 0
    ? 0
    : DIM_LINE_GAP + dimStep * level + DIM_ARROW_HALF + DIM_TEXT_GAP);
  // Горизонтальные линии уходят вниз, вертикальные — вправо
  const hDimsAll = plan ? [...plan.hDims, ...plan.attachDims.filter((d) => d.axis === 'h')] : [];
  const vDimsAll = plan ? [...plan.vDims, ...plan.attachDims.filter((d) => d.axis === 'v')] : [];
  const dimsH = dimSpan(maxLevel(hDimsAll)); // полоса под размеры снизу
  const dimsW = dimSpan(maxLevel(vDimsAll)); // полоса под размеры справа
  const padBottom = Math.max(MARGIN, dimsH);
  const padRight = Math.max(MARGIN, dimsW);
  const padTop = MARGIN;
  const padLeft = MARGIN;
  const availW = Math.max(40, cssW - padLeft - padRight);
  const availH = Math.max(40, cssH - padTop - padBottom);

  const zoom = opts.zoom || 1;
  const scale = Math.min(availW / BW, availH / BH) * zoom;
  // Изделие центрируем по холсту. Размеры рисуются справа и снизу, поэтому
  // центр слегка подтягиваем, чтобы весь блок вместе с размерами выглядел
  // посередине: сначала пробуем точный центр, а если размеры не влезают —
  // сдвигаем изделие внутрь на недостающее место.
  // ox — экранная позиция модели x = 0. Считаем от левой границы габарита.
  const centerX = (cssW - BW * scale) / 2 - BX * scale;
  // Ось Y направлена вверх: oy — это НИЗ изделия на экране (модель y = 0).
  // Верх расширенного габарита — bnd.y2.
  const centerY = (cssH - BH * scale) / 2 + bnd.y2 * scale;
  // Допустимый диапазон: слева не выходим за MARGIN, справа оставляем полосу
  // под размеры; сверху MARGIN, снизу полоса под размеры.
  const oxMin = MARGIN - BX * scale;
  const oxMax = cssW - dimsW - (BX + BW) * scale;
  let ox = oxMax >= oxMin ? Math.min(Math.max(centerX, oxMin), oxMax) : centerX;
  const oyMin = MARGIN + bnd.y2 * scale;
  const oyMax = cssH - dimsH + BY * scale;
  let oy = oyMax >= oyMin ? Math.min(Math.max(centerY, oyMin), oyMax) : centerY;

  // ─── Якорь масштабирования ───
  // При зуме колесом изделие должно приближаться К КУРСОРУ, а не к центру:
  // точка модели под курсором остаётся на месте. Приложение передаёт её
  // экранные координаты и координаты модели, посчитанные по ПРЕДЫДУЩЕМУ
  // масштабу. Здесь только пересчитываем смещение под новый масштаб.
  const anchor = opts.zoomAnchor;
  if (anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.mx)) {
    ox = anchor.x - anchor.mx * scale;
    oy = anchor.y + anchor.my * scale;
    // Не даём изделию уехать за край целиком: хотя бы 60 px остаётся видно
    const keep = 60;
    ox = Math.min(Math.max(ox, keep - (BX + BW) * scale), cssW - keep);
    oy = Math.min(Math.max(oy, keep + BY * scale), cssH - keep + bnd.y2 * scale);
  }

  // Вид «снаружи» — поворот на 180° вокруг вертикальной оси: X' = W − X.
  // Накладки оказываются ближе к наблюдателю, дерево уходит за них.
  const X = (x) => ox + x * scale;
  const Y = (y) => oy - y * scale;

  ctx.clearRect(0, 0, cssW, cssH);

  // Цвета слоёв из настроек конструитива: дерево (Sikkens) и накладки (RAL).
  // Производные тона (кромка, тень, штапик) считаются от базового цвета,
  // поэтому смена цвета автоматически перекрашивает весь слой.
  //
  // Палитру можно передать готовой (opts.palette): в заказе у каждого изделия
  // свои цвета, и рисовать эскизы по общему состоянию конструктора нельзя —
  // все они перекрашивались бы под последнее сохранённое окно.
  const pal = opts.palette || resolvePalette();
  const C = {
    ...COLORS,
    wood: pal.wood,
    woodDark: pal.woodDark,
    woodLight: pal.woodLight,
    woodEdge: pal.woodEdge,
    alu: pal.alu,
    aluLight: pal.aluLight,
    aluDark: pal.aluDark,
  };
  const grain = pal.texture;

  // ─── Рисунок волокон дерева ───
  // Рисуется поверх заливки и обрезается по контуру детали, чтобы волокна
  // не выходили за профиль. Параметры берутся из выбранной породы (grainOf).
  //
  // Волокна чередуют тёмный и светлый тон: на тёмных породах (венге, орех)
  // одни только тёмные линии сливаются с основой и рисунка не видно.
  const grainTone = (i) => shadeHex(pal.wood, i % 2 === 0 ? -grain.strength : grain.strength * 0.75);

  // Волокна в прямоугольной детали: вдоль длинной стороны
  const grainRect = (x, y, w, h) => {
    if (!grain) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(X(x), Y(y + h), w * scale, h * scale);
    ctx.clip();
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = Math.max(0.5, scale * 0.5);
    const vertical = h >= w;
    const across = vertical ? w : h;
    const along = vertical ? h : w;
    const n = Math.max(1, Math.round((across / 1000) * grain.density * 10));
    for (let i = 0; i <= n; i += 1) {
      ctx.strokeStyle = grainTone(i);
      const off = ((i + 0.5) / (n + 1)) * across;
      ctx.beginPath();
      const segs = 12;
      for (let s = 0; s <= segs; s += 1) {
        const q = s / segs;
        const ph = (grain.seed % 360) * 0.0175 + i * 1.7 + q * Math.PI * 2;
        const wob = grain.wavy ? Math.sin(ph) * grain.amp : 0;
        const px = vertical ? x + off + wob : x + q * along;
        const py = vertical ? y + q * along : y + off + wob;
        ctx.lineTo(X(px), Y(py));
      }
      ctx.stroke();
    }
    ctx.restore();
  };

  // Волокна в полигональной детали (штапик со скосами)
  const grainPoly = (poly) => {
    if (!grain) return;
    const xs = poly.map((p) => p[0]);
    const ys = poly.map((p) => p[1]);
    const bx = Math.min(...xs);
    const by = Math.min(...ys);
    const bw = Math.max(...xs) - bx;
    const bh = Math.max(...ys) - by;
    if (bw <= 0 || bh <= 0) return;
    ctx.save();
    ctx.beginPath();
    poly.forEach(([px, py], k) => (k ? ctx.lineTo(X(px), Y(py)) : ctx.moveTo(X(px), Y(py))));
    ctx.closePath();
    ctx.clip();
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = Math.max(0.5, scale * 0.5);
    const vertical = bh >= bw;
    const across = vertical ? bw : bh;
    const along = vertical ? bh : bw;
    const n = Math.max(1, Math.round((across / 1000) * grain.density * 10));
    for (let i = 0; i <= n; i += 1) {
      ctx.strokeStyle = grainTone(i);
      const off = ((i + 0.5) / (n + 1)) * across;
      ctx.beginPath();
      const segs = 10;
      for (let s = 0; s <= segs; s += 1) {
        const q = s / segs;
        const ph = (grain.seed % 360) * 0.0175 + i * 1.7 + q * Math.PI * 2;
        const wob = grain.wavy ? Math.sin(ph) * grain.amp : 0;
        const px = vertical ? bx + off + wob : bx + q * along;
        const py = vertical ? by + q * along : by + off + wob;
        ctx.lineTo(X(px), Y(py));
      }
      ctx.stroke();
    }
    ctx.restore();
  };

  // Скрытые элементы чертежа: набор ключей вида «glass:4», «impost:200».
  // Скрытие — только визуальное: геометрия и спецификация не меняются.
  // hidden и vis объявлены выше — они нужны были уже для раскладки размеров.
  // Хотзоны для наведения и выбора: прямоугольники элементов в координатах холста
  const hits = [];
  const rectHit = (kind, id, x1, y1, x2, y2, data) => {
    const rx = Math.min(X(x1), X(x2));
    const ry = Math.min(Y(y1), Y(y2));
    hits.push({ kind, id, x: rx, y: ry, w: Math.abs(X(x2) - X(x1)), h: Math.abs(Y(y2) - Y(y1)), data });
  };

  // ─── 1. Фон изделия
  ctx.fillStyle = '#fbfbfb';
  ctx.fillRect(X(0), Y(H), W * scale, H * scale);

  // ─── 3. Заполнения (стёкла)
  for (const g of geo.glasses) {
    if (!vis(g)) continue;
    const grd = ctx.createLinearGradient(X(g.x1), Y(g.y2), X(g.x2), Y(g.y1));
    grd.addColorStop(0, COLORS.glassA);
    grd.addColorStop(0.5, COLORS.glassB);
    grd.addColorStop(1, COLORS.glassC);
    ctx.fillStyle = grd;
    ctx.fillRect(X(g.x1), Y(g.y2), (g.x2 - g.x1) * scale, (g.y2 - g.y1) * scale);
    ctx.strokeStyle = '#A8BED4';
    ctx.lineWidth = 0.8;
    ctx.strokeRect(X(g.x1), Y(g.y2), (g.x2 - g.x1) * scale, (g.y2 - g.y1) * scale);

    // ─── Раскладка внутри стеклопакета
    const mun = g.muntins || [];
    for (let mi = 0; mi < mun.length; mi++) {
      const m = mun[mi];
      // Ключ раскладки — по полости и номеру линии
      if (hidden.has(`muntin:${g.cnstr}:${mi}`) || m._removed) continue;
      ctx.strokeStyle = '#B0BEC5';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(X(m.x1), Y(m.y1));
      ctx.lineTo(X(m.x2), Y(m.y2));
      ctx.stroke();
    }
  }

  // ─── 2b. Слой накладок: при виде «снаружи» рисуется поверх дерева (ближе к наблюдателю)
  //
  // `opts.outlineOnly` — режим «невидимых линий» для вида изнутри. Накладка
  // лежит СНАРУЖИ, поэтому изнутри её не видно: заливка полностью перекрывалась
  // деревом, и переключение вида угла накладки ничего не меняло на эскизе.
  // На чертеже невидимую деталь показывают штриховой линией — так и делаем:
  // контур накладки рисуется поверх дерева, и её форма видна.
  const drawOnlays = (opts2 = {}) => {
    const outlineOnly = opts2.outlineOnly === true;
    // ─── 2. Слой накладок (алюминий). Геометрия накладки: ось (x1..x2, y1..y2),
    // ширина — профиль накладки. Рама 68 мм: полоса от внутреннего отступа 20 мм
    // от габарита деревянной рамы внутрь. Видим со стороны накладок (вид «снаружи»)
    // и со стороны дерева (вид «изнутри») — различие только в порядке слоёв.
    const outside = opts.view === 'outside';
    if (geo.onlays && geo.onlays.length) {
      // Порядок отрисовки задаёт, что лежит сверху. Накладка створки уходит
      // ПОД накладку рамы: на стыке видно рамную полосу, а створчатая уходит
      // под неё, как в собранном изделии. Поэтому створка рисуется первой,
      // импост — последним (он шире всех и лежит поверх).
      const onlayOrder = (o) => (o.kind === 'sash' ? 0 : o.kind === 'frame' ? 1 : 2);
      const ordered = geo.onlays
        .map((o, i) => ({ o, i }))
        .sort((a, b) => onlayOrder(a.o) - onlayOrder(b.o) || a.i - b.i)
        .map((x) => x.o);
      for (const o of ordered) {
        if (!vis(o)) continue;
        // Накладка эркера рисуется вместе с полосой эркера (секция 5c):
        // в общем слое накладок она оказалась бы под рамой на виде изнутри.
        if (o.kind === 'erker-onlay') continue;
        // Накладка импоста шире самого импоста (118 против 80), поэтому изнутри она
        // выглядывала бы по бокам дерева. Снаружи накладка есть, изнутри — только дерево.
        if (o.kind === 'impost' && !outside) continue;
        const dx = Math.abs(o.x2 - o.x1);
        const dy = Math.abs(o.y2 - o.y1);
        const isVertical = dx < 1;
        const t = o.kind === 'impost' ? PROFILE_WIDTHS.onlayMullionWidth
          : o.kind === 'sash' ? PROFILE_WIDTHS.onlaySash
            : PROFILE_WIDTHS.onlayFrame;
        // Отступ 20 мм от внешнего габарита рамы внутрь: ось накладки сдвигается
        // к центру изделия на onlayOffset, полоса — внутрь на ширину профиля.
        let rx, ry, rw, rh;
        if (isVertical) {
          // накладка импоста — полоса по центру его оси; накладки рамы — от оси внутрь
          const axis = (o.x1 + o.x2) / 2;
          const left = Math.min(o.x1, o.x2);
          const onLeftEdge = left < schema.width / 2;
          // Накладка створки: полоса уже посчитана в движке (o.band), симметрично створке
          if (o.kind === 'sash' && o.band) rx = o.band[0];
          else if (o.kind === 'impost') rx = axis - t / 2;
          else rx = (onLeftEdge ? left : left - t);

          ry = Math.min(o.y1, o.y2);
          rw = t;
          rh = dy;
        } else {
          // Накладка горизонтального импоста — полоса по центру его оси,
          // как и для вертикального: от оси в обе стороны на t/2.
          const axisY = (o.y1 + o.y2) / 2;
          if (o.kind === 'impost') ry = axisY - t / 2;
          else {
            const bottom = Math.min(o.y1, o.y2);
            const onBottomEdge = bottom < schema.height / 2;
            ry = onBottomEdge ? bottom : bottom - t;
          }
          rx = Math.min(o.x1, o.x2);
          rw = dx;
          rh = t;
        }
        // ─── Объём накладки ───
        // Все накладки одного цвета: рама, створка и импост берут общий тон
        // слоя. Объём даёт не цвет, а свет: градиент поперёк полосы имитирует
        // скруглённый алюминиевый профиль. Выразительность настраивается
        // ползунками в конструктиве (VISUAL_STATE), чтобы не было навязчиво.
        const base = C.alu;
        const bx = o.poly ? Math.min(...o.poly.map((p) => p[0])) : rx;
        const by = o.poly ? Math.min(...o.poly.map((p) => p[1])) : ry;
        const bw = o.poly ? Math.max(...o.poly.map((p) => p[0])) - bx : rw;
        const bh = o.poly ? Math.max(...o.poly.map((p) => p[1])) - by : rh;
        const isVertStrip = bh > bw;
        const look = onlayLook();
        // Свет падает сверху-слева: блик у верхней кромки горизонтальной полосы
        // и у левой кромки вертикальной.
        const grad = isVertStrip
          ? ctx.createLinearGradient(X(bx), 0, X(bx + bw), 0)
          : ctx.createLinearGradient(0, Y(by + bh), 0, Y(by));
        const stops = [0, 0.10, 0.30, 0.55, 0.80, 1];
        for (let gi = 0; gi < stops.length; gi += 1) {
          grad.addColorStop(stops[gi], shadeHex(base, look.grad[gi]));
        }

        const pathOnlay = () => {
          if (!o.poly) { ctx.beginPath(); ctx.rect(X(bx), Y(by + bh), bw * scale, bh * scale); return; }
          ctx.beginPath();
          o.poly.forEach(([px, py], k) => (k ? ctx.lineTo(X(px), Y(py)) : ctx.moveTo(X(px), Y(py))));
          ctx.closePath();
        };

        // Мягкая тень под деталью: накладка лежит поверх дерева, без тени она
        // сливается с плоскостью чертежа. Тень отключается ползунком.
        const sh = look.shadow;
        if (outlineOnly) {
          // Вид изнутри: накладка за деревом, поэтому заливки и тени нет —
          // только штриховой контур, как невидимая линия на чертеже. Цвет
          // берём приглушённый, чтобы не спорить с деревом.
          ctx.save();
          ctx.strokeStyle = 'rgba(60, 90, 120, 0.55)';
          ctx.lineWidth = 1.1;
          ctx.setLineDash([5, 3]);
          pathOnlay();
          ctx.stroke();
          ctx.restore();
        } else {
          ctx.save();
          if (sh.blur > 0.05 && sh.alpha > 0.005) {
            ctx.shadowColor = `rgba(0,0,0,${sh.alpha.toFixed(3)})`;
            ctx.shadowBlur = sh.blur;
            ctx.shadowOffsetX = 0;
            ctx.shadowOffsetY = sh.offsetY;
          }
          ctx.fillStyle = grad;
          pathOnlay();
          ctx.fill();
          ctx.restore();

          // Контур: тёмная кромка отделяет накладку от дерева
          if (look.edge.on) {
            ctx.strokeStyle = shadeHex(base, look.edge.tone);
            ctx.lineWidth = look.edge.width;
            pathOnlay();
            ctx.stroke();
          }
        }

        // Тонкий блик вдоль полосы убран: на плоском чертеже он читался
        // как лишняя деталь и мешал восприятию профиля.
        ctx.globalAlpha = 1;
        // Хотзона накладки — ровно по нарисованной фигуре, а не по оси элемента:
        // полоса смещена от габарита на onlayOffset и имеет свою ширину профиля,
        // поэтому хотзона по оси (x1..x2) с картинкой не совпадала.
        if (o.poly) {
          const poly = o.poly.map(([px, py]) => [X(px), Y(py)]);
          const pxs = poly.map((q) => q[0]);
          const pys = poly.map((q) => q[1]);
          hits.push({
            kind: 'onlay', id: o.elm, poly, data: o,
            x: Math.min(...pxs), y: Math.min(...pys),
            w: Math.max(...pxs) - Math.min(...pxs), h: Math.max(...pys) - Math.min(...pys),
          });
        } else {
          rectHit('onlay', o.elm, rx, ry, rx + rw, ry + rh, o);
        }
      }
    }


  };

  // ─── 4. Рама: 4 профиля по внешнему периметру изделия (как в референсе).
  // Каждый профиль — полоса внутри изделия; ширина своя у каждой стороны
  // (0 в настройке — общая ширина профиля рамы).
  const FR = sideW('frame');
  // Светотень дерева: тот же приём, что у накладок, но мягче — дерево матовое.
  // Регулируется ползунками woodVolume / woodShadow / woodEdge.
  const wlook = woodLook();
  const woodGrad = (x, y, w, h) => {
    const isVert = h > w;
    const g = isVert
      ? ctx.createLinearGradient(X(x), 0, X(x + w), 0)
      : ctx.createLinearGradient(0, Y(y + h), 0, Y(y));
    const stops = [0, 0.15, 0.45, 0.75, 1];
    for (let gi = 0; gi < stops.length; gi += 1) {
      g.addColorStop(stops[gi], shadeHex(C.wood, wlook.grad[gi]));
    }
    return g;
  };
  // Заливка деревянной детали с волокнами, светотенью и контуром
  const woodFillRect = (x, y, w, h) => {
    const sh = wlook.shadow;
    ctx.save();
    if (sh.blur > 0.05 && sh.alpha > 0.005) {
      ctx.shadowColor = `rgba(0,0,0,${sh.alpha.toFixed(3)})`;
      ctx.shadowBlur = sh.blur;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = sh.offsetY;
    }
    ctx.fillStyle = woodGrad(x, y, w, h);
    ctx.fillRect(X(x), Y(y + h), w * scale, h * scale);
    ctx.restore();
    grainRect(x, y, w, h);
    if (wlook.edge.on) {
      ctx.strokeStyle = shadeHex(C.wood, wlook.edge.tone);
      ctx.lineWidth = wlook.edge.width;
      ctx.strokeRect(X(x), Y(y + h), w * scale, h * scale);
    }
  };

  /**
   * Заливка деревянной детали произвольной формы.
   *
   * Нужна для стыка на ус: там торец детали не прямой, а срезан по диагонали,
   * и прямоугольником такую деталь не нарисовать.
   *
   * @param {Array<[number,number]>} pts — вершины в мм, по порядку обхода
   */
  const woodFillPoly = (pts) => {
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const bx = Math.min(...xs);
    const by = Math.min(...ys);
    const bw = Math.max(...xs) - bx;
    const bh = Math.max(...ys) - by;
    if (bw <= 0 || bh <= 0) return;
    const trace = () => {
      ctx.beginPath();
      pts.forEach(([px, py], k) => (k ? ctx.lineTo(X(px), Y(py)) : ctx.moveTo(X(px), Y(py))));
      ctx.closePath();
    };
    const sh = wlook.shadow;
    ctx.save();
    if (sh.blur > 0.05 && sh.alpha > 0.005) {
      ctx.shadowColor = `rgba(0,0,0,${sh.alpha.toFixed(3)})`;
      ctx.shadowBlur = sh.blur;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = sh.offsetY;
    }
    trace();
    ctx.fillStyle = woodGrad(bx, by, bw, bh);
    ctx.fill();
    ctx.restore();
    grainPoly(pts);
    if (wlook.edge.on) {
      trace();
      ctx.strokeStyle = shadeHex(C.wood, wlook.edge.tone);
      ctx.lineWidth = wlook.edge.width;
      ctx.stroke();
    }
  };

  // Прямоугольники деталей кольца берём из ringRects (уровень модуля):
  // те же самые считает app.js для хотзон, иначе они расходятся с картинкой.

  /**
   * Четыре детали кольца по правилу соединения углов.
   *
   * Форма стыка зависит ТОЛЬКО от вида угла: галка «Обрезать по углу» на неё
   * не влияет — она про длину заготовки в спецификации. Иначе при выключенной
   * галке все три вида угла давали одинаковую картинку, и переключение
   * выглядело сломанным.
   *
   * @param {{x1:number,y1:number,x2:number,y2:number}} r — габарит кольца, мм
   * @param {number} pw — ширина профиля кольца, мм
   * @param {number} joint — код соединения
   * @returns {{Лев:Array, Прав:Array, Верх:Array, Низ:Array}} вершины деталей
   */
  const ringPolys = (r, pw, joint) => ringPolysForJoint(
    r.x1, r.y1, r.x2, r.y2, pw, joint, true);

  /**
   * Нарисовать кольцо по правилу соединения углов.
   *
   * @param {{x1:number,y1:number,x2:number,y2:number}} r — габарит кольца, мм
   * @param {number} pw — ширина профиля, мм
   * @param {number} joint — код соединения
   * @param {string} type — 'Рама' | 'Створка'
   * @param {number|null} cnstr — контур створки (для рамы null)
   * @param {boolean} [_cutByCorner] — на рисунок не влияет, см. ringPolys
   */
  const drawRing = (r, pw, joint, type, cnstr = null, _cutByCorner = true) => {
    const positions = ['Лев', 'Прав', 'Верх', 'Низ'];
    const rects = ringRects(r, pw, joint);
    const polys = ringPolys(r, pw, joint);

    for (const pos of positions) {
      const q = rects[pos];
      if (!visProf(type, pos, cnstr)) continue;
      // На виде снаружи сторона на экране зеркальна физической: рамка «Прав»
      // стоит слева. Ширины уже зеркалированы (sideW), поэтому и профиль для
      // проверки скрытия и подсказки берём по физической стороне.
      rectHit('profile', pos, q.x, q.y, q.x + q.w, q.y + q.h,
        { elm_type: type, pos: profPos(pos) });
    }
    for (const pos of positions) {
      if (!visProf(type, pos, cnstr)) continue;
      woodFillPoly(polys[pos]);
    }
  };

  // Профиль по типу и позиции — для проверки скрытия отдельной стороны.
  // На виде снаружи левая и правая стороны на экране — зеркало физических.
  const profPos = (pos) => (flipX
    ? (pos === 'Лев' ? 'Прав' : pos === 'Прав' ? 'Лев' : pos)
    : pos);
  const profAt = (type, pos, cnstr) => geo.profiles.find((p) => p.elm_type === type
    && p.pos === profPos(pos) && (cnstr == null || p.cnstr === cnstr));
  const visProf = (type, pos, cnstr) => {
    const p = profAt(type, pos, cnstr);
    return !p || vis(p);
  };

  // ─── Рама: кольцо по правилу соединения углов ───
  drawRing({ x1: 0, y1: 0, x2: W, y2: H }, FR,
    cornerOptions().cornerJointFrame, 'Рама', null,
    cornerOptions().cornerCutFrame);

  // ─── 5-pre. Импосты до створок на виде «изнутри» (створка накладывается сверху)
  const drawImposts = () => {
    // ─── 5. Импосты: полоса 118 мм по оси разреза, между профилями
    for (const imp of geo.imposts) {
      if (!vis(imp)) continue;
      const w = PROFILE_WIDTHS.impost;
      if (imp.dir === 'v') {
        const px = imp.x1;
        const yA = Math.min(imp.y1, imp.y2);
        const yB = Math.max(imp.y1, imp.y2);
        woodFillRect(px - w / 2, yA, w, yB - yA);
      } else {
        const py = imp.y1;
        const xA = Math.min(imp.x1, imp.x2);
        const xB = Math.max(imp.x1, imp.x2);
        woodFillRect(xA, py - w / 2, xB - xA, w);
      }
    }


  };
  if (!flipX) drawImposts();

  // ─── 4a. Штапик: кольцо по внутреннему периметру глухой части, углы 45°.
  // Лежит поверх рамы; виден только на виде изнутри (на виде снаружи не рисуется).
  // Цвет — тот же, что у дерева: та же порода и тот же лак. Отличается штапик
  // светотенью профиля и собственным контуром, а не тоном.
  if (!flipX && geo.shtapik && geo.shtapik.length) {
    for (const sh of geo.shtapik) {
      if (sh.view && sh.view !== 'inside') continue;
      if (!vis(sh)) continue;
      if (sh.poly) {
        const xs = sh.poly.map((p) => p[0]);
        const ys = sh.poly.map((p) => p[1]);
        const bx = Math.min(...xs);
        const by = Math.min(...ys);
        const bw = Math.max(...xs) - bx;
        const bh = Math.max(...ys) - by;
        ctx.beginPath();
        sh.poly.forEach(([px, py], k) => (k ? ctx.lineTo(X(px), Y(py)) : ctx.moveTo(X(px), Y(py))));
        ctx.closePath();
        // Светотень поперёк полосы штапика
        const g = bh > bw
          ? ctx.createLinearGradient(X(bx), 0, X(bx + bw), 0)
          : ctx.createLinearGradient(0, Y(by + bh), 0, Y(by));
        const stops = [0, 0.15, 0.45, 0.75, 1];
        for (let gi = 0; gi < stops.length; gi += 1) {
          g.addColorStop(stops[gi], shadeHex(C.wood, wlook.grad[gi]));
        }
        ctx.fillStyle = g;
        ctx.fill();
        grainPoly(sh.poly);
        if (wlook.edge.on) {
          ctx.strokeStyle = shadeHex(C.wood, wlook.edge.tone);
          ctx.lineWidth = wlook.edge.width;
          ctx.stroke();
        }
      }
    }
  }


  // ─── 4b. Створки: собственный периметр внутри контура створки
  for (const leaf of geo.contours) {
    if (leaf.kind !== KIND_SASH) continue;
    const SW = sideW('sash');
    const sx1 = leaf.x1, sy1 = leaf.y1, sx2 = leaf.x2, sy2 = leaf.y2;
    // Кольцо створки — по своему правилу соединения углов: профиль створки
    // отличается от профиля рамы, и пилят его отдельно. Галка «Обрезать по
    // углу» у створки тоже своя.
    drawRing({ x1: sx1, y1: sy1, x2: sx2, y2: sy2 }, SW,
      cornerOptions().cornerJointSash, 'Створка', leaf.cnstr,
      cornerOptions().cornerCutSash);
  }

  if (flipX) drawImposts();

  // ─── 5b. Соединения по правилам cat.cnns (выбраны в buildConnections).
  // Вид правила задаёт способ рисования и цвет:
  //   угловые (Короткое / Длинное / УгловоеДиагональное) — срез 45° в точке стыка;
  //   ТОбразное — врезка: риска поперёк элемента;
  //   Наложение / НезамкнутыйКонтур — внахлёст: короткая линия по стыку;
  //   пара без правила (Концевой профиль) — тонкая серая метка «нет правила».
  // Вырез (aperture_len) задаёт длину метки на стыке.
  const propsR = schema.builderProps || {};
  if (propsR.cnns && propsR.visualization && geo.connections && geo.connections.length) {
    ctx.save();
    ctx.lineWidth = 1.2;
    for (const cn of geo.connections) {
      if (!vis(cn)) continue;
      const x = cn.x ?? null;
      const y = cn.y ?? null;
      if (x === null || y === null) continue;
      const t = String(cn.type || '');
      const name = String(cn.name || '');
      const noRule = name === 'Концевой профиль';
      const isCorner = /Короткое|Длинное|УгловоеДиагональное/.test(t);
      const isT = /ТОбразное/.test(t);
      const isLap = /Наложение|НезамкнутыйКонтур/.test(t);

      ctx.strokeStyle = noRule ? 'rgba(150,150,150,0.55)'
        : isCorner ? 'rgba(220,80,80,0.9)'
          : isT ? 'rgba(40,110,220,0.9)'
            : isLap ? 'rgba(40,160,90,0.9)'
              : 'rgba(120,120,120,0.8)';
      ctx.lineWidth = noRule ? 0.8 : 1.2;

      const cx = X(x);
      const cy = Y(y);
      const len = Math.max(6, Math.min(Math.abs(cn.aperture_len || 0), 120) * scale * 0.5);
      ctx.beginPath();
      if (isCorner) {
        // срез угла 45°: диагональ через точку стыка
        ctx.moveTo(cx - len / 2, cy + len / 2);
        ctx.lineTo(cx + len / 2, cy - len / 2);
      } else if (isT) {
        // врезка: риска поперёк элемента
        ctx.moveTo(cx - len / 2, cy);
        ctx.lineTo(cx + len / 2, cy);
      } else if (isLap) {
        // наложение: короткая линия по стыку
        ctx.moveTo(cx - len / 3, cy);
        ctx.lineTo(cx + len / 3, cy);
      } else {
        // пара без правила — точка
        ctx.arc(cx, cy, 2, 0, Math.PI * 2);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // Слой накладок.
  //
  // Снаружи накладка ближе к наблюдателю — рисуется заливкой поверх дерева.
  // Изнутри её закрывает дерево, поэтому по умолчанию её не рисуют вовсе.
  // Если в конструктиве включена галка «Показывать контур накладок», она
  // показывается штриховым контуром поверх дерева — чертёжной «невидимой
  // линией»: форма стыка читается, а деталь остаётся снаружи.
  if (flipX) drawOnlays();
  else if (onlayOutlineOptions().showOnlayOutline === true) drawOnlays({ outlineOnly: true });

  // ─── 5c. Номера элементов и соединений на эскизе (для отладки и выбора)
  if (opts.showNumbers === true) {
    ctx.save();
    ctx.font = '10px system-ui, Arial';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const tag = (text, px, py, color) => {
      const w = ctx.measureText(text).width + 6;
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      ctx.fillRect(px - w / 2, py - 7, w, 14);
      ctx.strokeStyle = color;
      ctx.lineWidth = 0.8;
      ctx.strokeRect(px - w / 2, py - 7, w, 14);
      ctx.fillStyle = color;
      ctx.fillText(text, px, py);
    };
    for (const cn of geo.connections || []) {
      if (cn.x == null) continue;
      tag('c' + cn.elm1 + '-' + cn.elm2, X(cn.x) + 10, Y(cn.y) - 10, '#7a3e9d');
    }
    for (const o of geo.onlays || []) {
      if (!o.elm) continue;
      tag('#' + o.elm, X((o.x1 + o.x2) / 2), Y((o.y1 + o.y2) / 2), '#4a5a6a');
    }
    ctx.restore();
  }

  // ─── 5c. Приставные профили: добор, эркер, соединитель рам.
  // Крепятся к стороне рамы и идут вдоль неё полосой от внешнего края внутрь
  // изделия. Рисуются последними из слоёв дерева — они лежат поверх рамы и
  // заполнений, как и в собранном изделии.
  // Накладка эркера («Накладка импоста») рисуется здесь же, поверх полосы:
  // в общем слое накладок она оказалась бы ПОД рамой на виде изнутри.
  {
    const attachBands = geo.attachments || [];
    const erkerOnlays = (geo.onlays || []).filter((o) => o.kind === 'erker-onlay');
    for (const a of attachBands) {
      if (!vis(a)) continue;
      const rx = X(a.x1), ry = Y(a.y2);
      const rw = (a.x2 - a.x1) * scale;
      const rh = (a.y2 - a.y1) * scale;
      woodFillRect(a.x1, a.y1, a.x2 - a.x1, a.y2 - a.y1);
      ctx.save();
      ctx.strokeStyle = shadeHex(C.wood, 0.62);
      ctx.lineWidth = 1;
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
      hits.push({
        kind: 'attach', id: a.elm, data: a,
        x: rx, y: ry, w: rw, h: rh,
        poly: [[rx, ry], [rx + rw, ry], [rx + rw, ry + rh], [rx, ry + rh]],
      });
    }
    // Накладка эркера — алюминий поверх полосы, той же длины.
    // Как и накладка импоста, она есть только снаружи: изнутри виден сам
    // деревянный профиль эркера, алюминий туда не заходит.
    const aluLook = onlayLook();
    const outsideView = opts.view === 'outside';
    for (const o of (outsideView ? erkerOnlays : [])) {
      if (!vis(o)) continue;
      const rx = X(o.x1), ry = Y(o.y2);
      const rw = (o.x2 - o.x1) * scale;
      const rh = (o.y2 - o.y1) * scale;
      ctx.save();
      // Светотень та же, что у прочих накладок: блик у верхней кромки
      // горизонтальной полосы и у левой — вертикальной.
      const isVertStrip = (o.y2 - o.y1) > (o.x2 - o.x1);
      const grad = isVertStrip
        ? ctx.createLinearGradient(X(o.x1), 0, X(o.x2), 0)
        : ctx.createLinearGradient(0, Y(o.y2), 0, Y(o.y1));
      const stops = [0, 0.10, 0.30, 0.55, 0.80, 1];
      for (let gi = 0; gi < stops.length; gi += 1) {
        grad.addColorStop(stops[gi], shadeHex(C.alu, aluLook.grad[gi]));
      }
      ctx.fillStyle = grad;
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = shadeHex(C.alu, 0.7);
      ctx.lineWidth = 1;
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
      hits.push({
        kind: 'onlay', id: o.elm, data: o,
        x: rx, y: ry, w: rw, h: rh,
        poly: [[rx, ry], [rx + rw, ry], [rx + rw, ry + rh], [rx, ry + rh]],
      });
    }
  }

  // ─── 5d. Подсветка элемента под курсором (хотзона из opts.hoverItem)
  // Ручку не подсвечиваем рамкой: это готовая деталь из базы, а не зона
  // чертежа. Оранжевый прямоугольник вокруг неё только мешал — ручка и так
  // видна, а подсказка при наведении показывает всё нужное.
  if (shouldHighlightHover(opts.hoverItem)) {
    const h = opts.hoverItem;
    ctx.save();
    ctx.strokeStyle = '#f59e0b';
    ctx.fillStyle = 'rgba(245,158,11,0.18)';
    ctx.lineWidth = 2;
    ctx.fillRect(h.x, h.y, h.w, h.h);
    ctx.strokeRect(h.x, h.y, h.w, h.h);
    ctx.restore();
  }
  if (opts.hoverItem && opts.hoverItem.kind === 'connection') {
    ctx.save();
    ctx.beginPath();
    ctx.arc(opts.hoverItem.x, opts.hoverItem.y, 9, 0, Math.PI * 2);
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.restore();
  }

  // ─── 6. Выделение / подсветка
  // Набор заполнений для выравнивания (Ctrl+ЛКМ) подсвечиваем заливкой,
  // а последнее выбранное — ещё и рамкой.
  const fillSel = new Set((opts.selectedFillings || []).map(Number));
  if (fillSel.size) {
    for (const leaf of geo.contours) {
      if (!fillSel.has(leaf.cnstr)) continue;
      const w = (leaf.x2 - leaf.x1) * scale;
      const h = (leaf.y2 - leaf.y1) * scale;
      ctx.save();
      ctx.fillStyle = 'rgba(37, 99, 235, 0.18)';
      ctx.fillRect(X(leaf.x1), Y(leaf.y2), w, h);
      ctx.strokeStyle = 'rgba(37, 99, 235, 0.75)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(X(leaf.x1), Y(leaf.y2), w, h);
      ctx.restore();
    }
  }
  for (const leaf of geo.contours) {
    const isSel = leaf.cnstr === opts.selectedCnstr;
    const isHov = leaf.cnstr === opts.hoverCnstr;
    if (!isSel && !isHov) continue;
    const w = (leaf.x2 - leaf.x1) * scale;
    const h = (leaf.y2 - leaf.y1) * scale;
    if (isHov && !isSel) {
      ctx.fillStyle = COLORS.hover;
      ctx.fillRect(X(leaf.x1), Y(leaf.y2), w, h);
    }
    if (isSel) {
      ctx.strokeStyle = COLORS.select;
      ctx.lineWidth = 2.5;
      ctx.strokeRect(X(leaf.x1), Y(leaf.y2), w, h);
    }
  }

  // ─── 7. Линии открывания створки (треугольник, как в референсе):
  // от двух дальних углов створки к точке на стороне ручки.
  //
  // Треугольник есть на ОБОИХ видах: направление открывания — свойство изделия,
  // а не слоя, поэтому и снаружи его видно.
  //
  // Точку вершины берём из geo.handles, а не считаем заново от направления:
  // на виде снаружи геометрия уже зеркалирована, и повторный расчёт по строке
  // «Левое» дал бы сторону, противоположную зеркалированной створке. В
  // geo.handles вершина уже проехала вместе со створкой.
  // Если ручки нет (fix_ruch = -1 или не выбрана) — считаем по направлению:
  // треугольник открывания нужен и для створки без ручки.
  //
  // Тонкость: geo.handles на виде снаружи уже зеркалированы mirrorGeo, а вот
  // СТРОКА направления — нет, она читается из исходной схемы. Поэтому точку
  // для створки без ручки считаем в ИСХОДНОЙ системе координат: возвращаем
  // створку обратно, считаем по ней и переносим точку сами.
  //
  // Раньше здесь переворачивалась сама строка направления (oppositeDirection).
  // Это работало только когда направление задано: у створки с пустым
  // направлением переворачивать нечего, и треугольник оставался на той же
  // стороне, что и изнутри. А пустое направление — обычное дело: в заказах
  // так у 25 створок из 29.
  const sashHandleByCnstr = new Map();
  for (const h of geo.handles || []) sashHandleByCnstr.set(h.cnstr, h);
  // Тип открывания нужен, чтобы отличить поворотную створку от
  // поворотно-откидной: у второй треугольников два.
  const openTypes = opts.furnOpenTypes || null;
  for (const leaf of geo.contours) {
    if (leaf.kind !== KIND_SASH) continue;
    // Створка без фурнитуры не открывается: направление открывания показать
    // нечем, поэтому треугольника у неё нет вовсе. Вместо него на заполнении
    // пишется «Без фурнитуры» (см. блок подписей ниже).
    if (!furnOf(schema, leaf.cnstr, knownFurn)) continue;
    const dir = inherited(schema, leaf.cnstr, 'direction') || '';
    const hRuch = inherited(schema, leaf.cnstr, 'h_ruch');
    const mirrored = sashHandleByCnstr.get(leaf.cnstr);
    // Створка в исходной системе координат: на виде снаружи geo уже отражена,
    // поэтому для расчёта точки ручки возвращаем её обратно.
    const leafOrig = flipX ? { ...leaf, x1: W - leaf.x2, x2: W - leaf.x1 } : leaf;
    const spotOrig = handleSpot(leafOrig, dir, hRuch);
    // Сторону и точку переносим сами, а не через строку направления: так
    // зеркальность не зависит от того, заполнено ли направление.
    const handleLeft = mirrored
      ? mirrored.side === 'left'
      : (flipX ? spotOrig.side === 'right' : spotOrig.side === 'left');
    const hx = mirrored && Number.isFinite(mirrored.apexX)
      ? mirrored.apexX
      : (flipX ? W - (spotOrig.apexX ?? spotOrig.x) : (spotOrig.apexX ?? spotOrig.x));
    const hy = mirrored ? mirrored.y : spotOrig.y;
    // Дальние углы створки (противоположная ручке сторона) — тоже на
    // внутренней кромке своего профиля. Своя ширина стороны створки
    // сдвигает кромку именно с этой стороны.
    const swH = sideW('sash');
    const farX = handleLeft ? leaf.x2 - swH.right : leaf.x1 + swH.left;
    const corners = [[farX, leaf.y2 - swH.top], [farX, leaf.y1 + swH.bottom]];
    ctx.save();
    ctx.strokeStyle = TRI_STROKE;
    ctx.lineWidth = TRI_WIDTH;
    // Снаружи — пунктир: ручка с той стороны створки не видна, поэтому линия
    // открывания условная. Изнутри остаётся сплошной, как в референсе.
    if (dashForOutside(flipX)) ctx.setLineDash(TRI_DASH);
    ctx.beginPath();
    for (const [cx, cy] of corners) {
      ctx.moveTo(X(cx), Y(cy));
      ctx.lineTo(X(hx), Y(hy));
    }
    // Линия по нижней/верхней стороне — как в референсе
    ctx.moveTo(X(corners[0][0]), Y(corners[0][1]));
    ctx.lineTo(X(corners[1][0]), Y(corners[1][1]));

    // ─── Второй треугольник — откидывание ───
    // Поворотно-откидная створка открывается ещё и откидыванием: низ на
    // петлях, верх уходит в комнату. Направление показывают треугольником с
    // вершиной ВВЕРХУ — вершина там, где створка открывается, основание у
    // неподвижной нижней кромки. У поворотной створки откидывания нет, и
    // второй треугольник ей не рисуем.
    //
    // В модели ось Y направлена вверх: y1 — нижняя кромка, y2 — верхняя.
    // Поэтому основание берём у y1, а вершину — у y2. На экране Y(y)
    // перевёрнут, так что вершина окажется сверху и на чертеже.
    //
    // Строим по тем же правилам, что и первый: основание и вершина — на
    // внутренней кромке профиля створки. Зеркалить отдельно не нужно: на виде
    // снаружи X уже отражён в geo, а верх и низ при повороте вокруг
    // вертикальной оси не меняются.
    if (furnOpenTypeOf(schema, leaf.cnstr, openTypes) === OPEN_TYPE_TURN_TILT) {
      const swT = sideW('sash');
      const baseY = leaf.y1 + swT.bottom;
      const apexY = leaf.y2 - swT.top;
      const base = [[leaf.x1 + swT.left, baseY], [leaf.x2 - swT.right, baseY]];
      const apexX = (leaf.x1 + leaf.x2) / 2;
      for (const [bx, by] of base) {
        ctx.moveTo(X(bx), Y(by));
        ctx.lineTo(X(apexX), Y(apexY));
      }
      ctx.moveTo(X(base[0][0]), Y(base[0][1]));
      ctx.lineTo(X(base[1][0]), Y(base[1][1]));
    }

    ctx.stroke();
    ctx.restore();
  }


  // ─── 7b. Ручки и петли (визуализация фурнитуры)
  // Ручка — отдельная деталь: её выбирают в базе визуализации («Ручка оконная»,
  // «Ручка скоба», «Ручка банан»…), а движок отдаёт позицию и сторону в
  // geo.handles. Здесь рисуем настоящий контур ручки из базы; если ручка не
  // выбрана — рисуем отверстия под её установку (три кружка 8–13–8 мм).
  // На виде «снаружи» ручек нет вовсе: они стоят с внутренней стороны створки,
  // и на фасаде их не видно. Вместе с ними пропадают и хотзоны — иначе
  // подсказка всплывала бы над пустым местом.
  const handleByCnstr = new Map();
  for (const h of geo.handles || []) handleByCnstr.set(h.cnstr, h);
  const handleSvg = opts.handleSvg || null;
  const handlePathCache = new Map();
  const pathFor = (ref) => {
    if (!handleSvg) return null;
    if (handlePathCache.has(ref)) return handlePathCache.get(ref);
    const d = handleSvg.get(ref);
    let p = null;
    if (d && typeof d === 'string' && !d.trim().startsWith('{')) {
      try { p = new Path2D(d.trim()); } catch { p = null; }
    }
    handlePathCache.set(ref, p);
    return p;
  };

  if ((schema.builderProps || {}).visualization !== false && handlesVisibleOnView(opts.view)) {
    for (const leaf of geo.contours) {
      if (leaf.kind !== KIND_SASH) continue;
      const dir = inherited(schema, leaf.cnstr, 'direction');
      const hRuch = inherited(schema, leaf.cnstr, 'h_ruch');
      const fixRuch = inherited(schema, leaf.cnstr, 'fix_ruch');
      if (fixRuch === -1) continue;

      const hd = handleByCnstr.get(leaf.cnstr);
      // Удалённая ручка не рисуется и не даёт хотзоны.
      if (hd && hd._removed) continue;
      const path = hd ? pathFor(hd.ref) : null;

      if (path) {
        // Контур ручки из базы: путь задан в миллиметрах от точки установки,
        // ось Y вверх. Холст уже перевёрнут (Y(y) = oy - y*scale), поэтому
        // достаточно переноса и масштаба.
        ctx.save();
        ctx.translate(X(hd.x), Y(hd.y));
        ctx.scale(hd.mirror ? -scale : scale, scale);
        ctx.fillStyle = COLORS.ink;
        ctx.strokeStyle = COLORS.ink;
        ctx.lineWidth = 1.1 / scale;
        ctx.fill(path);
        ctx.stroke(path);
        ctx.restore();

        // Хотзона ручки — по фактическому габариту её контура. Считаем его из
        // SVG-пути и прогоняем через ту же трансформацию, что и рисование,
        // иначе наведение не попадало бы в ручку (она тонкая и стоит поверх
        // профиля, где иначе выбирался бы профиль створки).
        // Вместе с габаритом кладём сам Path2D и параметры трансформации:
        // точную проверку попадания делает хит-тест через isPointInPath.
        const dRaw = handleSvg ? handleSvg.get(hd.ref) : null;
        const bb = dRaw ? svgPathBBox(dRaw) : null;
        if (bb) {
          // Точки габарита в единицах пути → миллиметры от точки установки →
          // экран. У отражённой ручки знак X меняется.
          const toScreen = (px, py) => [
            X(hd.x + (hd.mirror ? -px : px)),
            Y(hd.y + py),
          ];
          const poly = [
            toScreen(bb.x1, bb.y1), toScreen(bb.x2, bb.y1),
            toScreen(bb.x2, bb.y2), toScreen(bb.x1, bb.y2),
          ];
          const hx = poly.map((q) => q[0]);
          const hy = poly.map((q) => q[1]);
          hits.push({
            kind: 'handle', id: hd.elm, poly,
            data: { ...hd, bb },
            x: Math.min(...hx), y: Math.min(...hy),
            w: Math.max(...hx) - Math.min(...hx), h: Math.max(...hy) - Math.min(...hy),
          });
        }
        continue;
      }

      // Ручка не выбрана — рисуем отверстия под её установку: три кружка друг
      // над другом. Это условное обозначение мест крепления на чертеже, а не
      // сама ручка: два отверстия ⌀10 мм под винты и ⌀12 мм под ось между ними.
      // Значок стоит по центру вертикального профиля створки, середина
      // среднего кружка — на высоте ручки.
      //
      // Если ручка ВЫБРАНА, отверстия не рисуем даже когда её контур не
      // загружен: значок означает «место свободно под ручку», а не «ручки нет
      // на картинке». Иначе на изделии с ручкой висели бы отверстия.
      if (hd) continue;

      // Отверстия — признак того, что на створке ЕСТЬ фурнитура: только к
      // оснащённой створке ручку можно прикрутить. Направление открывания
      // здесь ни при чём: оно задаёт лишь СТОРОНУ, и у створки с фурнитурой,
      // но без направления, отверстия всё равно нужны. Сторону и высоту берём
      // из handleSpot — той же функции, что ставит ручку и вершину
      // треугольника, поэтому значок всегда совпадает с местом ручки.
      if (!furnOf(schema, leaf.cnstr, knownFurn)) continue;
      const spot = handleSpot(leaf, dir, hRuch);
      const px = spot.x;
      const py = spot.y;

      // Сверху вниз: винт ⌀10 — ось ⌀12 — винт ⌀10. Центры крайних отверстий
      // разнесены на 43 мм, среднее стоит ровно посередине — по 21.5 мм от
      // каждого.
      //
      // Размеры переводятся в пиксели ТОЛЬКО масштабом чертежа и больше ничем
      // не поправляются: на эскизе отверстие всегда того же размера, что и в
      // изделии. При увеличении оно растёт вместе с чертежом, в миллиметрах
      // оставаясь неизменным.
      //
      // Ось Y на холсте перевёрнута, поэтому верхнее отверстие — с минусом.
      const half = (HANDLE_HOLE_SPAN / 2) * scale;
      const cx = X(px);
      const cy = Y(py);
      const holes = [
        { r: HANDLE_HOLE_SMALL_R * scale, dy: -half },  // верхний винт
        { r: HANDLE_HOLE_MID_R * scale, dy: 0 },        // ось ручки
        { r: HANDLE_HOLE_SMALL_R * scale, dy: half },   // нижний винт
      ];

      ctx.save();
      // Отверстие — углубление в профиле, поэтому заливка чуть темнее рамы,
      // а контур ещё чуть темнее заливки: так видно и саму выемку, и её край.
      const fill = shadeHex(C.wood, HANDLE_HOLE_FILL_K);
      ctx.fillStyle = fill;
      ctx.strokeStyle = shadeHex(fill, HANDLE_HOLE_EDGE_K);
      ctx.lineWidth = HANDLE_HOLE_WIDTH;
      for (const hole of holes) {
        ctx.beginPath();
        ctx.arc(cx, cy + hole.dy, hole.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  // ─── 8. Контур изделия
  // Чёрную рамку габарита не рисуем: профиль рамы уже очерчен собственной
  // кромкой, и рамка поверх него давала двойной контур, который читался как
  // граница холста, а не как деталь изделия. Внешний вид изделия задаёт
  // профиль рамы, а не эта линия.

  // ─── 9. Размерные линии
  // Подписи возвращаются как хотзоны: по размеру можно дважды кликнуть и
  // ввести новое значение прямо на эскизе.
  //
  // Уровень 0 — последовательная цепочка: край → ось1 → ось2 → … → край.
  // Он существует ТОЛЬКО когда есть импосты: без них делить нечего.
  // Уровень 1 — габарит изделия. Если импостов нет, габарит занимает
  // ближний уровень 0.
  // Промежуточных «размеров от края» нет: они дублировали звенья цепочки.
  const dimHits = [];
  if (plan) {
    // Уровень 0 — линия в DIM_LINE_GAP от края рамы, чтобы ТЕКСТ над ней
    // оказался ровно в DIM_TEXT_EDGE_GAP от рамы. Каждый следующий уровень
    // дальше на dimStep. Горизонтальные размеры идут под изделием (ось Y
    // вверх, поэтому плюс), вертикальные — справа от него.
    // Отсчёт ведём от РАСШИРЕННОГО габарита: приставные профили выходят за
    // раму наружу, и размерная линия не должна ложиться поверх них.
    const dimOffset = (level) => DIM_LINE_GAP + dimStep * level;
    for (const d of plan.hDims) {
      const py = Y(bnd.y1) + dimOffset(d.level);
      const hit = drawDimH(ctx, X(d.from), X(d.to), py, d.label, dimFont);
      dimHits.push({ ...d, ...hit });
    }
    for (const d of plan.vDims) {
      const px = X(bnd.x2) + dimOffset(d.level);
      const hit = drawDimV(ctx, Y(d.from), Y(d.to), px, d.label, dimFont);
      dimHits.push({ ...d, ...hit });
    }

    // Размер самого добора — в тех же столбцах: горизонтальные линии внизу,
    // вертикальные справа. Отдельных сторон у них нет: все размеры чертежа
    // собраны снизу и справа.
    for (const d of plan.attachDims) {
      if (d.axis === 'v') {
        const px = X(bnd.x2) + dimOffset(d.level);
        const hit = drawDimV(ctx, Y(d.from), Y(d.to), px, d.label, dimFont);
        dimHits.push({ ...d, ...hit });
      } else {
        const py = Y(bnd.y1) + dimOffset(d.level);
        const hit = drawDimH(ctx, X(d.from), X(d.to), py, d.label, dimFont);
        dimHits.push({ ...d, ...hit });
      }
    }

    // Размер заполнения — подпись в центре полости (только для чтения).
    // Показываем РАЗМЕР СТЕКЛОПАКЕТА, а не полости: подпись лежит на стекле,
    // и раньше она расходилась с тем, что видно в подсказке при наведении и в
    // спецификации — полость шире стекла на отступы фальца (для полости
    // 594×594 стеклопакет 580×580). Если заполнения нет (полость слишком
    // узкая), показываем размер полости.
    // Подпись ставим по центру СТЕКЛА: отступы бывают несимметричными
    // (impostGlassInset действует только со стороны импоста), и по центру
    // полости текст мог съехать с заполнения.
    // Расчёт — в fillSizeOf: тот же, что читает подсказка на холсте.
    //
    // Если на створку не назначена фурнитура, открывать её нечем: сверху
    // пишем размер заполнения, под ним — «Без фурнитуры». Обе строки одним
    // шрифтом и цветом, что и обычная подпись размера, чтобы надпись не
    // выбивалась из оформления чертежа. Размер остаётся на месте: он нужен
    // и для створки без фурнитуры.
    // Размер заполнения в центре полости можно отключить (opts.showFillSizes
    // = false). На экране он полезен, а в печатном КП дублирует строку
    // «Заполнения» в описании позиции и забивает чертёж. Предупреждение
    // «Без фурнитуры» остаётся всегда: это не размер, а признак ошибки.
    const showFillSizes = opts.showFillSizes !== false;
    ctx.fillStyle = COLORS.dimText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const leaf of geo.contours) {
      // Удалённое стекло не рисуется, поэтому и размер заполнения в центре
      // полости показывать не над чем. Предупреждение «Без фурнитуры» — про
      // створку, а не про стекло, и остаётся.
      const gl = (geo.glasses || []).find((g) => g.cnstr === leaf.cnstr);
      const glassGone = !!(gl && gl._removed);
      const sz = fillSizeOf(leaf, geo.glasses);
      const cx = X(sz.cx);
      const cy = Y(sz.cy);
      // Подпись вписываем в полосу заполнения (стекло в px, минус 4 px на
      // обводку), чтобы она не выезжала за край полости и не наезжала на
      // соседнюю створку: на узких створках фраза разбивается по словам,
      // а при очень узком заполнении кегль уменьшается (см. drawFittedLabel).
      const maxW = Math.max(0, sz.w * scale - 4);
      const noFurn = leaf.kind === KIND_SASH && !furnOf(schema, leaf.cnstr, knownFurn);
      if (noFurn && showFillSizes && !glassGone) {
        // Экранная ось Y растёт вниз, поэтому размер — с минусом (выше).
        drawFittedLabel(ctx, sz.label, cx, cy - LABEL_LINE / 2, maxW, dimFont);
        drawFittedLabel(ctx, NO_FURN_LABEL, cx, cy + LABEL_LINE / 2, maxW, dimFont);
      } else if (noFurn) {
        drawFittedLabel(ctx, NO_FURN_LABEL, cx, cy, maxW, dimFont);
      } else if (showFillSizes && !glassGone) {
        drawFittedLabel(ctx, sz.label, cx, cy, maxW, dimFont);
      }
    }
  }

  // ─── 10. Превью рисования импоста пером
  if (opts.penPreview) {
    const { x1, y1, x2, y2, vertical } = opts.penPreview;
    ctx.save();
    ctx.strokeStyle = COLORS.select;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(X(x1), Y(y1));
    ctx.lineTo(X(x2), Y(y2));
    ctx.stroke();
    ctx.setLineDash([]);
    // Маркеры концов
    ctx.fillStyle = COLORS.select;
    for (const [px, py] of [[x1, y1], [x2, y2]]) {
      ctx.beginPath();
      ctx.arc(X(px), Y(py), 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // ─── 11. Магнит-подсказка при рисовании
  if (opts.snapPoint) {
    const { x, y } = opts.snapPoint;
    ctx.save();
    ctx.strokeStyle = '#16a34a';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(X(x), Y(y), 6, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  return {
    scale, ox, oy, dimHits, hits,
    /** пиксели → модельные мм */
    view: flipX ? 'outside' : 'inside',
    toModel: (px, py) => {
      const mx0 = (px - ox) / scale;
      return { mx: flipX ? W - mx0 : mx0, my: (oy - py) / scale };
    },
  };
}

// ─── Размерные линии ────────────────────────────────────────────────
// Константы DIM_FONT / DIM_TEXT_GAP / DIM_ARROW_HALF объявлены
// в начале файла — от них зависит расчёт отступов холста в drawSchema.

/**
 * Залитая стрелка размерной линии.
 * @param {number} tx,ty — остриё стрелки (экранные px)
 * @param {number} angle — направление, куда смотрит остриё (радианы)
 * @param {number} [font] — высота текста размера: длина стрелки
 */
function dimArrow(ctx, tx, ty, angle, font = DIM_FONT) {
  const L = font;              // длина стрелки = высота текста размера
  const h = DIM_ARROW_HALF;
  const c = Math.cos(angle), s = Math.sin(angle);
  // Остриё в (0,0), основание — на расстоянии L против направления острия
  const baseX = -L * c, baseY = -L * s;
  ctx.beginPath();
  ctx.moveTo(tx, ty);
  ctx.lineTo(tx + baseX - h * s, ty + baseY + h * c);
  ctx.lineTo(tx + baseX + h * s, ty + baseY - h * c);
  ctx.closePath();
  ctx.fill();
}

/**
 * Засечка на конце размерной линии: короткий штрих ПЕРПЕНДИКУЛЯРНО линии
 * размера. Рисуется тем же цветом и той же толщиной, что и сама линия.
 * Стоит по центру конца — половина выше, половина ниже линии.
 */
function dimTickH(ctx, x, py) {
  ctx.beginPath();
  ctx.moveTo(x, py - DIM_TICK_LEN / 2);
  ctx.lineTo(x, py + DIM_TICK_LEN / 2);
  ctx.stroke();
}

function dimTickV(ctx, y, px) {
  ctx.beginPath();
  ctx.moveTo(px - DIM_TICK_LEN / 2, y);
  ctx.lineTo(px + DIM_TICK_LEN / 2, y);
  ctx.stroke();
}

/**
 * Горизонтальная размерная линия со стрелками и подписью над линией.
 * @param {number} [font] — высота текста размера, px
 * @returns {{x,y,w,h,label}} хотзона подписи в экранных px
 */
function drawDimH(ctx, x1, x2, py, label, font = DIM_FONT) {
  const ax = Math.min(x1, x2), bx = Math.max(x1, x2);
  ctx.save();
  ctx.strokeStyle = COLORS.dim;
  ctx.fillStyle = COLORS.dim;
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.moveTo(ax, py);
  ctx.lineTo(bx, py);
  ctx.stroke();
  // Засечки на концах — перпендикулярно линии, тем же цветом и толщиной
  dimTickH(ctx, ax, py);
  dimTickH(ctx, bx, py);
  // Стрелки смотрят наружу, острия на концах линии
  dimArrow(ctx, ax, py, Math.PI, font);
  dimArrow(ctx, bx, py, 0, font);
  // Подпись — над линией
  ctx.font = font + 'px system-ui, Arial';
  ctx.fillStyle = COLORS.dimText;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  const cx = (ax + bx) / 2;
  ctx.fillText(label, cx, py - DIM_TEXT_GAP);
  const tw = ctx.measureText(label).width;
  ctx.restore();
  return {
    x: cx - tw / 2 - 3, y: py - DIM_TEXT_GAP - font - 2,
    w: tw + 6, h: font + 4, label,
  };
}

/**
 * Вертикальная размерная линия со стрелками и повёрнутой подписью слева.
 * @param {number} [font] — высота текста размера, px
 * @returns {{x,y,w,h,label}} хотзона подписи в экранных px
 */
function drawDimV(ctx, y1, y2, px, label, font = DIM_FONT) {
  const ay = Math.min(y1, y2), by = Math.max(y1, y2);
  ctx.save();
  ctx.strokeStyle = COLORS.dim;
  ctx.fillStyle = COLORS.dim;
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.moveTo(px, ay);
  ctx.lineTo(px, by);
  ctx.stroke();
  // Засечки на концах — перпендикулярно линии, тем же цветом и толщиной
  dimTickV(ctx, ay, px);
  dimTickV(ctx, by, px);
  // Остриё внизу смотрит вниз, вверху — вверх (экранная ось Y направлена вниз)
  dimArrow(ctx, px, by, Math.PI / 2, font);
  dimArrow(ctx, px, ay, -Math.PI / 2, font);
  // Подпись — слева от линии, повёрнута на 90° (читается снизу вверх)
  ctx.translate(px - DIM_TEXT_GAP, (ay + by) / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.font = font + 'px system-ui, Arial';
  ctx.fillStyle = COLORS.dimText;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText(label, 0, 0);
  const tw = ctx.measureText(label).width;
  ctx.restore();
  const cy = (ay + by) / 2;
  // Повёрнутая подпись: ширина = высота текста, высота = длина текста
  return {
    x: px - DIM_TEXT_GAP - font - 2, y: cy - tw / 2 - 3,
    w: font + 4, h: tw + 6, label,
  };
}

/**
 * Рисовать ли оранжевую рамку вокруг элемента под курсором.
 *
 * Ручку не подсвечиваем: это готовая деталь из базы, а не зона чертежа.
 * Рамка вокруг неё только мешала — ручка и так видна, а подсказка при
 * наведении показывает всё нужное. Соединения тоже не рамкой: они точки,
 * для них отдельная круглая метка.
 *
 * @param {{kind?:string}|null} hoverItem — хотзона под курсором
 * @returns {boolean}
 */
export function shouldHighlightHover(hoverItem) {
  if (!hoverItem) return false;
  return hoverItem.kind !== 'connection' && hoverItem.kind !== 'handle';
}

/**
 * Рисовать ли треугольник открывания пунктиром.
 *
 * Снаружи ручки не видно (она с внутренней стороны створки), поэтому и линия
 * открывания — условная: пунктир говорит, что это направление открывания, а
 * не ребро изделия на фасаде. Изнутри линия сплошная, как в референсе.
 *
 * @param {boolean} isOutside — текущий вид «снаружи»
 * @returns {boolean}
 */
export function dashForOutside(isOutside) {
  return !!isOutside;
}

/**
 * Видны ли ручки на текущем виде.
 *
 * Ручка стоит с внутренней стороны створки — снаружи её не видно. На виде
 * «снаружи» эскиз показывает фасад, поэтому ручки (и их хотзоны с подсказкой)
 * там не рисуются. Так же уже сделано для накладок и штапика: они тоже
 * принадлежат внутреннему слою.
 *
 * @param {'inside'|'outside'|string} [view]
 * @returns {boolean}
 */
export function handlesVisibleOnView(view) {
  return (view || 'inside') !== 'outside';
}

/**
 * Габарит SVG-пути в единицах самого пути (мм для ручек из базы).
 *
 * Нужен для хотзоны ручки: Path2D не умеет отдавать bbox, а наводить курсор
 * надо по фактической фигуре. Кривые оцениваем по их опорным точкам — кривая
 * Безье лежит внутри выпуклой оболочки своих контрольных точек, поэтому
 * габарит получается не меньше настоящего. Для дуг добавляем полуоси.
 *
 * @param {string} d — данные SVG-пути
 * @returns {{x1:number,y1:number,x2:number,y2:number}|null}
 */
export function svgPathBBox(d) {
  if (typeof d !== 'string' || !d.trim() || d.trim().startsWith('{')) return null;
  const tokens = d.match(/[a-zA-Z]|-?\d*\.?\d+(?:[eE][-+]?\d+)?/g);
  if (!tokens || !tokens.length) return null;

  const ARITY = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7 };
  let i = 0;
  let cmd = null;
  let cx = 0, cy = 0;   // текущая точка
  let sx = 0, sy = 0;   // начало подпути (для Z)
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  const num = () => Number(tokens[i++]);

  while (i < tokens.length) {
    const tk = tokens[i];
    if (/^[a-zA-Z]$/.test(tk)) { cmd = tk; i += 1; continue; }
    if (!cmd) return null;
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    if (C === 'Z') { cx = sx; cy = sy; cmd = null; continue; }
    const n = ARITY[C];
    if (!n || i + n > tokens.length) break;

    if (C === 'M' || C === 'L' || C === 'T') {
      const x = num(), y = num();
      const ax = rel ? cx + x : x;
      const ay = rel ? cy + y : y;
      cx = ax; cy = ay;
      add(cx, cy);
      // Пары после M — это неявные L, а не новые подпути
      if (C === 'M') { sx = ax; sy = ay; cmd = rel ? 'l' : 'L'; }
    } else if (C === 'H') {
      const x = num();
      cx = rel ? cx + x : x;
      add(cx, cy);
    } else if (C === 'V') {
      const y = num();
      cy = rel ? cy + y : y;
      add(cx, cy);
    } else if (C === 'C') {
      const a = [num(), num(), num(), num(), num(), num()];
      const pts = rel
        ? [[cx + a[0], cy + a[1]], [cx + a[2], cy + a[3]], [cx + a[4], cy + a[5]]]
        : [[a[0], a[1]], [a[2], a[3]], [a[4], a[5]]];
      for (const [x, y] of pts) add(x, y);
      cx = pts[2][0]; cy = pts[2][1];
    } else if (C === 'S' || C === 'Q') {
      const a = [num(), num(), num(), num()];
      const pts = rel
        ? [[cx + a[0], cy + a[1]], [cx + a[2], cy + a[3]]]
        : [[a[0], a[1]], [a[2], a[3]]];
      for (const [x, y] of pts) add(x, y);
      cx = pts[1][0]; cy = pts[1][1];
    } else if (C === 'A') {
      const rx = num(), ry = num(), rot = num(), laf = num(), sf = num(), x = num(), y = num();
      void rot; void laf; void sf;
      const ex = rel ? cx + x : x;
      const ey = rel ? cy + y : y;
      add(ex, ey);
      // Дуга может выйти за хорду — учитываем полуоси на обоих концах
      const arx = Math.abs(rx), ary = Math.abs(ry);
      add(cx - arx, cy - ary); add(cx + arx, cy + ary);
      add(ex - arx, ey - ary); add(ex + arx, ey + ary);
      cx = ex; cy = ey;
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { x1: minX, y1: minY, x2: maxX, y2: maxY };
}

/**
 * Определить контур под курсором.
 * @returns {number} cnstr или -1
 */
export function hitContour(px, py, transform, schema) {
  const { mx, my } = transform.toModel(px, py);
  const leaves = layoutContours(schema);
  for (const leaf of leaves) {
    if (mx >= leaf.x1 && mx <= leaf.x2 && my >= leaf.y1 && my <= leaf.y2) {
      return leaf.cnstr;
    }
  }
  return -1;
}
