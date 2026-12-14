/**
 * Эскизы изделий для коммерческого предложения.
 *
 * Главное требование: эскиз в КП должен быть ТЕМ ЖЕ эскизом, что в
 * конструкторе, и с теми же размерами. Поэтому здесь не «свой рисователь»,
 * а настоящий drawSchema из public/schemaRender.js: ему подсовывается
 * CanvasRecorder, который записывает вызовы Canvas2D, а затем команды
 * переносятся в PDF. Никакого дублирования геометрии — все размеры, штапики,
 * накладки, приставные профили и треугольники открывания считает движок.
 *
 * Эскизов два: вид изнутри и вид снаружи. Вид снаружи — это тот же движок с
 * opts.view = 'outside' (зеркалирование по X), поэтому накладки оказываются
 * на переднем плане, как в конструкторе.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { drawSchema } from '../../public/schemaRender.js';
import { CanvasRecorder } from '../render/canvasRecorder.js';
import { installPath2D } from '../render/path2d.js';
import { paintSketch } from './sketchPdf.js';

// Движок рисует ручку через new Path2D(svgPathData). В браузере Path2D есть,
// в Node — нет: без подмены эскиз печатался бы без ручки. Ставим до первого
// вызова drawSchema.
installPath2D();

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Движок, из которого drawSchema берёт геометрию.
 *
 * Тонкость, на которой всё ломалось. `public/schemaRender.js` импортирует
 * движок так:
 *
 *     import { buildGeometry, … } from './schemaBuilder.js?v=341';
 *
 * Параметр `?v=` нужен браузеру для сброса кеша, но в Node он делает
 * спецификатор ДРУГИМ модулем: `schemaBuilder.js` и `schemaBuilder.js?v=341`
 * — два независимых экземпляра со своим состоянием. `setConstructive()` в
 * одном не меняет `PROFILE_WIDTHS` в другом.
 *
 * Поэтому здесь мы читаем точный спецификатор из исходника рендерера и
 * импортируем ровно его. Тогда настройки конструктива (ширины профилей,
 * отступы стекла) попадают в тот же экземпляр, из которого drawSchema берёт
 * геометрию, и эскиз в PDF совпадает с конструктором.
 *
 * Если спецификатор не найдётся (файл перепишут), берём модуль без query —
 * эскиз нарисуется по умолчанию, но печать не упадёт.
 */
function engineSpecifier() {
  try {
    const src = readFileSync(join(__dirname, '..', '..', 'public', 'schemaRender.js'), 'utf8');
    const m = /from\s+'\.\/schemaBuilder\.js(\?[^']*)?'/.exec(src);
    return `../../public/schemaBuilder.js${m?.[1] ?? ''}`;
  } catch {
    return '../../public/schemaBuilder.js';
  }
}

/** Тот же экземпляр движка, что использует drawSchema. */
export const PRINT_ENGINE = await import(new URL(engineSpecifier(), import.meta.url).href);

const { rebuildContourSizes, resolvePalette } = PRINT_ENGINE;

/** Размер холста эскиза в px: крупнее — мельче относительный шрифт размеров. */
const SKETCH_W = 380;
const SKETCH_H = 380;

/**
 * Высота шрифта размерных подписей на эскизе, px холста.
 *
 * На экране конструктора размеры рисуются 11 px — там холст крупный и всё
 * читается. На A4 эскиз ужимается примерно до 220 pt, и даже 8 px давали
 * подпись, спорящую с чертежом. 6 px даёт на печати ~4 pt: размер читается,
 * но не забивает геометрию.
 */
const SKETCH_DIM_FONT = 6;

/**
 * Показывать ли размер заполнения в центре полости.
 *
 * В КП он дублирует строку «Заполнения» в описании позиции и забивает
 * чертёж — на печати оставляем только размерные линии.
 */
const SKETCH_SHOW_FILL_SIZES = false;

/**
 * Подготовить схему позиции к отрисовке.
 *
 * Повторяет то, что делает клиент перед показом эскиза: пересобирает размеры
 * полостей (в старых заказах они могли сохраниться растянутыми). Спецификации
 * элементов не мигрируем — на чертёж они не влияют.
 */
export function prepareSchema(item) {
  const schema = item?.spec?.schema;
  if (!schema || !Array.isArray(schema.constructions) || !schema.constructions.length) return null;
  const copy = JSON.parse(JSON.stringify(schema));
  try {
    rebuildContourSizes(copy);
  } catch {
    // Битая схема не должна ломать печать всего заказа: нарисуем как есть.
  }
  return copy;
}

/**
 * Палитра эскиза позиции.
 *
 * В новых заказах цвета хранятся в позиции (spec.colors: снаружи — RAL
 * накладок, изнутри — Sikkens дерева). В старых их нет — тогда берём цвета
 * по умолчанию, ровно как карточка заказа.
 */
export function itemPalette(item) {
  const c = item?.spec?.colors;
  return resolvePalette({
    woodHex: c?.inside?.hex || '',
    onlayHex: c?.outside?.hex || '',
    woodTexture: c?.inside?.texture || '',
    woodColor: c?.inside?.ref || '',
  });
}

/**
 * Дополнить позиции заказа цветами из старых данных.
 *
 * До появления раздельного оформления у изделия был один цвет (spec.color) —
 * ссылка на материал-цвет (RAL/Sikkens). В карточке заказа такие позиции
 * показываются как «не задан», но в КП это выглядело бы поломкой: у 96
 * позиций из 99 цвет просто не был записан в новом формате.
 *
 * Здесь разрешаем старую ссылку через базу материалов и подставляем её как
 * цвет СНАРУЖИ (старый цвет — это RAL накладок). Внутри остаётся «не задан»:
 * придумывать за заказчика породу дерева нельзя.
 *
 * @param {object} order — заказ (не мутируется)
 * @param {object} db
 * @returns {object} копия заказа с дополненными цветами
 */
export function enrichOrderColors(order, db) {
  const items = order?.items ?? [];
  const need = [];
  for (const it of items) {
    const c = it?.spec?.colors;
    if (c?.outside?.name || c?.inside?.name) continue;
    const ref = it?.spec?.color;
    if (ref && !need.includes(ref)) need.push(ref);
  }
  if (!need.length || !db) return order;

  // Один запрос на весь заказ: ссылки старых цветов лежат в legacy_ref.
  const found = new Map();
  try {
    const marks = need.map(() => '?').join(',');
    const rows = db.prepare(
      `SELECT i.id, i.legacy_ref, i.name,
              (SELECT v.value_text FROM mat_values v
                 JOIN mat_attrs a ON a.id = v.attr_id
                WHERE v.item_id = i.id AND a.code = 'kod_cveta') AS hex
         FROM mat_items i
        WHERE i.legacy_ref IN (${marks})`,
    ).all(...need);
    for (const r of rows) {
      found.set(r.legacy_ref, {
        ref: r.id,
        name: r.name || '',
        hex: r.hex ? `#${r.hex}` : '',
      });
    }
  } catch {
    // База без характеристик — печатаем без цвета, это не повод падать.
    return order;
  }

  const items2 = items.map((it) => {
    const c = it?.spec?.colors;
    if (c?.outside?.name || c?.inside?.name) return it;
    const hit = found.get(it?.spec?.color);
    if (!hit) return it;
    return {
      ...it,
      spec: {
        ...it.spec,
        colors: {
          outside: hit,
          inside: { ref: '', name: '', hex: '', texture: '' },
        },
      },
    };
  });
  return { ...order, items: items2 };
}

/**
 * Записать эскиз изделия в команды.
 *
 * @param {object} item — позиция заказа
 * @param {'inside'|'outside'} view
 * @param {(text: string, sizePt: number) => number} measure — измеритель текста
 * @param {Map<string,string>} [handleSvg] — ref ручки → SVG-путь из базы
 * @param {Map<string,string>} [furnTypes] — ref пресета фурнитуры → тип открывания
 * @param {Set<string>} [knownFurn] — ссылки пресетов, которые есть в каталоге
 * @returns {Array<object>|null} команды или null, если схемы нет
 */
export function recordItemSketch(item, view, measure, handleSvg = null, furnTypes = null, knownFurn = null) {
  const schema = prepareSchema(item);
  if (!schema) return null;
  const rec = new CanvasRecorder({ measure });
  try {
    drawSchema(rec, SKETCH_W, SKETCH_H, schema, {
      showDims: true,
      showFillSizes: SKETCH_SHOW_FILL_SIZES,
      dimFont: SKETCH_DIM_FONT,
      margin: 30,
      view,
      palette: itemPalette(item),
      // Тип открывания решает, сколько треугольников рисовать на створке:
      // у поворотно-откидной их два (поворот и откидывание), у поворотной
      // один. Без этой карты движок считает створку поворотной и рисует один
      // треугольник — эскиз расходился с конструктором.
      furnOpenTypes: furnOpenTypes(item, furnTypes),
      // Тот же набор, что у конструктора: ссылка на удалённый из каталога
      // пресет считается отсутствующей фурнитурой, и треугольника нет.
      knownFurn: knownFurn || null,
      // Ручка из базы визуализации: тот же контур, что в конструкторе.
      handleSvg: handleSvg || null,
    });
  } catch {
    return null;
  }
  return rec.commands;
}

/**
 * Типы открывания фурнитуры: нужны движку, чтобы рисовать правильные
 * треугольники (поворот/откидывание/поворотно-откидное).
 *
 * На клиенте это Map из каталога пресетов. На сервере каталог под рукой не
 * всегда, поэтому берём open_type из самой схемы, если он там сохранён, и
 * подставляем по ссылке пресета из переданного справочника.
 *
 * @param {object} item
 * @param {Map<string,string>} [known] — ref пресета → тип открывания
 */
export function furnOpenTypes(item, known = null) {
  const map = new Map(known ?? []);
  const schema = item?.spec?.schema;
  for (const c of schema?.constructions ?? []) {
    if (c?.furn && c?.open_type) map.set(c.furn, c.open_type);
  }
  return map;
}

/**
 * Фактические границы команд эскиза.
 *
 * Нужны, чтобы вписывать в область рисования весь чертёж: drawSchema
 * резервирует место под размерные линии, но на некоторых пропорциях
 * изделия последняя линия выходит за холст на 10–20 px.
 *
 * @param {Array<object>} commands
 * @returns {{minX:number,minY:number,maxX:number,maxY:number}}
 */
export function sketchBounds(commands) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const acc = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  for (const c of commands) {
    // clearRect покрывает весь холст — его границы не должны попадать в
    // расчёт: иначе рамка вписывания всегда равна холсту, и маленькое
    // изделие рисовалось бы в углу крошечным.
    if (c.t === 'clear') continue;
    if (c.path) for (const sp of c.path) for (const [x, y] of sp.pts) acc(x, y);
    if (c.t === 'text') acc(c.x, c.y);
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: SKETCH_W, maxY: SKETCH_H };
  return { minX, minY, maxX, maxY };
}

/**
 * Нарисовать два эскиза позиции на странице PDF.
 *
 * @param {import('./pdfCore.js').PageCanvas} page
 * @param {object} item
 * @param {object} box
 * @param {number} box.x — левый край области, pt
 * @param {number} box.yTop — верх области, pt
 * @param {number} box.w — ширина области, pt
 * @param {number} box.h — высота области, pt
 * @param {Map<string,string>} [box.furnTypes] — ref пресета → тип открывания
 * @param {Set<string>} [box.knownFurn] — ссылки пресетов, которые есть в каталоге
 * @param {Map<string,string>} [box.handleSvg] — ref ручки → SVG-путь из базы
 * @returns {boolean} удалось ли нарисовать
 */
export function drawItemSketches(page, item, box) {
  const measure = (text, sizePt) => page.width(text, sizePt);
  const gap = 16;
  const eachW = (box.w - gap) / 2;
  const labelH = 9;
  let drawn = false;

  // Сначала записываем оба вида: общий масштаб считаем по их суммарным
  // границам, иначе чертежи в двух рамках были бы разного размера.
  const views = ['inside', 'outside'].map((view) => {
    const cmds = recordItemSketch(item, view, measure,
      box.handleSvg ?? null, box.furnTypes ?? null, box.knownFurn ?? null);
    return cmds ? { view, cmds, b: sketchBounds(cmds) } : null;
  }).filter(Boolean);
  if (!views.length) return false;

  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const v of views) {
    minX = Math.min(minX, v.b.minX); minY = Math.min(minY, v.b.minY);
    maxX = Math.max(maxX, v.b.maxX); maxY = Math.max(maxY, v.b.maxY);
  }
  const artW = Math.max(1, maxX - minX);
  const artH = Math.max(1, maxY - minY);
  // Масштаб: один px шкалы на оба вида, чтобы не искажать пропорции.
  const scale = Math.min(eachW / artW, (box.h - labelH) / artH);
  const drawW = artW * scale;
  const drawH = artH * scale;

  views.forEach((v, i) => {
    const colX = box.x + i * (eachW + gap);
    const x = colX + (eachW - drawW) / 2;
    const yTop = box.yTop - (box.h - labelH - drawH) / 2;
    paintSketch(page, v.cmds, {
      x, yTop, scale, heightPx: artH, widthPx: artW, bounds: { minX, minY, maxX, maxY },
    });
    page.text(colX + eachW / 2, yTop - drawH - 6, 7.5,
      v.view === 'inside' ? 'Вид изнутри' : 'Вид снаружи', 'center', '#6b7c90');
    drawn = true;
  });

  return drawn;
}

/**
 * Плоский список заполнений изделия.
 *
 * Строки спецификации агрегированы по материалу, поэтому у одного
 * стеклопакета может быть несколько полостей — они лежат в meta.panels.
 * Возвращаем уникальные названия в порядке появления: в описании позиции
 * нужно перечислить ВСЕ заполнения, а не только первое.
 */
export function fillingNames(item) {
  const seen = new Set();
  const out = [];
  for (const l of item?.spec?.lines ?? []) {
    if (l.kind !== 'glazing') continue;
    const name = String(l.name ?? '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/** Площадь изделия в м² (габарит), с тремя знаками — как в спецификации. */
export function itemAreaM2(item) {
  const w = Number(item?.width) || 0;
  const h = Number(item?.height) || 0;
  return Math.round((w * h) / 1e6 * 1000) / 1000;
}

/**
 * Описание позиции для КП: ровно те поля, что просили.
 *
 * @param {object} item
 * @param {number} index — номер позиции, с нуля
 * @param {Map<string,string>} [furnNames] — ref пресета → название фурнитуры
 */
export function itemDescription(item, index, furnNames = null) {
  const colors = item?.spec?.colors ?? {};
  const nameOf = (side) => {
    const c = colors[side];
    return c?.name || (c?.ref ? 'выбран' : 'не задан');
  };
  const furn = furnitureNames(item, furnNames);
  const area = itemAreaM2(item);
  const price = Number(item?.unitPrice) || 0;
  return {
    index: index + 1,
    name: item?.name || '',
    // Система производства: по ней видно, по каким профилям и фурнитуре
    // посчитано именно это окно. Приходит с сервера готовым названием.
    system: item?.systemName || null,
    colorOutside: nameOf('outside'),
    colorInside: nameOf('inside'),
    furniture: furn.length ? furn.join('; ') : 'не задана',
    size: `${item?.width ?? 0}×${item?.height ?? 0}`,
    fillings: fillingNames(item),
    area,
    quantity: Number(item?.quantity) || 0,
    price,
    sum: Number(item?.total) || 0,
    /**
     * Стоимость 1 м² по этой позиции, коп.
     *
     * Цена изделия делится на его площадь по габариту — той же, что стоит
     * строкой «Габарит». Считать от суммы нельзя: в неё уже входит
     * количество, и «цена метра» менялась бы от числа штук.
     */
    pricePerM2: area > 0 ? Math.round(price / area) : 0,
  };
}

/**
 * Названия фурнитуры позиции.
 *
 * Створок в изделии может быть несколько, и на них могут стоять разные
 * комплекты — поэтому возвращаем уникальные названия в порядке появления.
 */
export function furnitureNames(item, known = null) {
  const refs = [];
  for (const c of item?.spec?.schema?.constructions ?? []) {
    if (!c?.furn) continue;
    if (!refs.includes(c.furn)) refs.push(c.furn);
  }
  if (!refs.length) return [];
  const out = [];
  for (const ref of refs) {
    const name = known?.get(ref);
    if (name) {
      if (!out.includes(name)) out.push(name);
    } else {
      // Ссылка есть, названия нет — лучше показать это, чем пустоту.
      const fallback = 'фурнитура (нет в каталоге)';
      if (!out.includes(fallback)) out.push(fallback);
    }
  }
  return out;
}
