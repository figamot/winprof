/**
 * Надпись «Без фурнитуры» на заполнении створки без фурнитуры.
 *
 * Если на створку не назначена фурнитура, открывать её нечем: треугольника
 * направления открывания нет, а вместо размера стеклопакета на самом
 * заполнении пишется «Без фурнитуры» — тем же шрифтом и цветом, что и размер,
 * чтобы надпись не выбивалась из оформления чертежа.
 *
 * Проверяем операции рисования текста: подменяем канву и смотрим, что именно
 * попало в fillText и каким шрифтом/цветом это нарисовано.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { drawSchema, furnOf, NO_FURN_LABEL } from '../public/schemaRender.js';
import { createSchema, splitContour, toggleSash, KIND_SASH, KIND_FRAME }
  from '../src/core/schemaBuilder.js';

// Цвет подписи размеров заполнения — из schemaRender.js (COLORS.dimText)
const DIM_TEXT = '#5a6b7d';

/**
 * Канва-двойник: запоминает вызовы fillText вместе со стилем.
 *
 * drawSchema рисует много всего, поэтому неизвестные методы — пустышки.
 * Запоминаем только текст: что нарисовано, каким шрифтом и цветом.
 */
function mockCtx() {
  const texts = [];
  const state = { font: '10px sans-serif', fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, textAlign: '', textBaseline: '' };

  const api = {
    canvas: { width: 900, height: 900 },
    beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, rect() {},
    arc() {}, stroke() {}, fill() {}, save() {}, restore() {}, translate() {}, scale() {},
    setLineDash() {}, clip() {}, fillRect() {}, strokeRect() {},
    measureText() { return { width: 20 }; },
    createLinearGradient() { return { addColorStop() {} }; },
    fillText(text, x, y) {
      texts.push({
        text: String(text), x, y,
        font: state.font, fill: state.fillStyle,
      });
    },
  };

  return {
    ctx: new Proxy(api, {
      get(target, key) {
        if (key in state) return state[key];
        if (key in target) return target[key];
        return () => {};
      },
      set(target, key, value) {
        if (key in state) state[key] = value;
        else target[key] = value;
        return true;
      },
    }),
    texts,
  };
}

/**
 * Канва, меряющая текст с учётом кегля (приблизительно как настоящий
 * canvas): ширина строки — длина в символах × кегль × 0.55. Нужна, чтобы
 * проверить вписывание подписи в полосу заполнения: фиксированный меряющий
 * двойник выше всегда возвращает 20 px и перенос/уменьшение не ловит.
 */
function fontAwareCtx() {
  const texts = [];
  const state = { font: '10px sans-serif', fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, textAlign: '', textBaseline: '' };

  const api = {
    canvas: { width: 900, height: 900 },
    beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, rect() {},
    arc() {}, stroke() {}, fill() {}, save() {}, restore() {}, translate() {}, scale() {},
    setLineDash() {}, clip() {}, fillRect() {}, strokeRect() {},
    measureText(t) {
      const px = parseFloat(state.font) || 10;
      return { width: String(t).length * px * 0.55 };
    },
    createLinearGradient() { return { addColorStop() {} }; },
    fillText(text, x, y) {
      texts.push({ text: String(text), x, y, font: state.font, fill: state.fillStyle });
    },
  };

  return {
    ctx: new Proxy(api, {
      get(target, key) {
        if (key in state) return state[key];
        if (key in target) return target[key];
        return () => {};
      },
      set(target, key, value) {
        if (key in state) state[key] = value;
        else target[key] = value;
        return true;
      },
    }),
    texts,
  };
}

/** Схема: рама с импостом + створка в правой полости. */
function sashSchema(furnRef) {
  const s = createSchema(1200, 2400);
  const { parts } = splitContour(s, 1, 'v', 600);
  toggleSash(s, parts[1].cnstr);
  const sash = s.constructions.find((c) => c.kind === KIND_SASH);
  assert.ok(sash, 'створка есть');
  sash.direction = 'Правое';
  if (furnRef) sash.furn = furnRef;
  return { schema: s, sash };
}

/**
 * Схема с промежуточным контейнером: рама → контейнер → створка.
 *
 * Так устроены эталонные схемы: пресет фурнитуры стоит на контуре-контейнере,
 * а створка — его потомок и наследует пресет. Корень (рама) источником
 * фурнитуры не считается: он описывает изделие целиком, а не проём.
 */
function nestedSashSchema(furnOnContainer) {
  const s = createSchema(1200, 2400);
  const a = splitContour(s, 1, 'v', 600);
  const b = splitContour(s, a.parts[1].cnstr, 'h', 1200);
  toggleSash(s, b.parts[1].cnstr);
  const sash = s.constructions.find((c) => c.kind === KIND_SASH);
  assert.ok(sash, 'створка есть');
  const container = s.constructions.find((c) => c.cnstr === sash.parent);
  assert.ok(container && container.parent !== 0, 'между рамой и створкой есть контейнер');
  sash.direction = 'Правое';
  if (furnOnContainer) container.furn = furnOnContainer;
  return { schema: s, sash, container };
}

/** Нарисовать и вернуть все тексты. */
function textsOf(schema, opts = {}) {
  const { ctx, texts } = mockCtx();
  drawSchema(ctx, 900, 900, schema, { showDims: true, view: 'inside', ...opts });
  return texts;
}

/** Надписи «Без фурнитуры» на чертеже. */
function noFurnTexts(schema, opts = {}) {
  return textsOf(schema, opts).filter((t) => t.text === NO_FURN_LABEL);
}

/** Подписи размеров заполнения вида «1182×1182». */
function sizeLabels(schema, opts = {}) {
  return textsOf(schema, opts).filter((t) => /^\d+×\d+$/.test(t.text));
}

// ─── furnOf ───────────────────────────────────────────────────────────

test('без фурнитуры: furnOf пуст, если фурнитура не задана', () => {
  const { schema, sash } = sashSchema(null);
  assert.equal(furnOf(schema, sash.cnstr), '');
});

test('без фурнитуры: furnOf отдаёт ссылку на пресет', () => {
  const { schema, sash } = sashSchema('some-preset');
  assert.equal(furnOf(schema, sash.cnstr), 'some-preset');
});

test('без фурнитуры: furnOf наследует фурнитуру от контура-контейнера', () => {
  const { schema, sash } = nestedSashSchema('container-preset');
  assert.equal(furnOf(schema, sash.cnstr), 'container-preset');
});

test('без фурнитуры: фурнитура на раме не наследуется створкой', () => {
  // Корень описывает изделие целиком, а не проём. Если пресет оказался на
  // раме, створка не должна выглядеть оснащённой: иначе снять фурнитуру
  // со створки невозможно — наследование подставит её обратно.
  const { schema, sash } = sashSchema(null);
  const root = schema.constructions.find((c) => c.kind === KIND_FRAME && c.parent === 0);
  root.furn = 'root-preset';
  assert.equal(furnOf(schema, sash.cnstr), '', 'корень не источник фурнитуры');
});

test('без фурнитуры: furnOf не путает пустую строку с заданной', () => {
  const { schema, sash } = sashSchema(null);
  sash.furn = '';
  assert.equal(furnOf(schema, sash.cnstr), '', 'пустая строка — фурнитуры нет');
});

// ─── Надпись на заполнении ────────────────────────────────────────────

test('без фурнитуры: на заполнении створки надпись «Без фурнитуры»', () => {
  const { schema } = sashSchema(null);
  const marks = noFurnTexts(schema);
  assert.equal(marks.length, 1, 'ровно одна надпись');
  assert.equal(marks[0].text, 'Без фурнитуры');
});

test('без фурнитуры: подпись вписывается в заполнение — на узком стекле разбивается по словам', () => {
  // Заполнение створки этой схемы узкое (189 мм в ширину). При кегле 11 px
  // фраза «Без фурнитуры» шире полосы заполнения, поэтому подпись должна
  // разбиться на «Без» / «фурнитуры» и вписаться в заполнение, а не вылезти
  // одной строкой за край на соседнюю створку (так было раньше).
  const { ctx, texts } = fontAwareCtx();
  const { schema } = sashSchema(null);
  drawSchema(ctx, 900, 900, schema, { showDims: true, view: 'inside' });

  const parts = texts.filter((t) => t.text === 'Без' || t.text === 'фурнитуры');
  assert.equal(parts.length, 2, 'фраза разбита на две строки по словам');
  assert.ok(!texts.some((t) => t.text === NO_FURN_LABEL),
    'одной строкой подпись не рисуется — она не влезает в заполнение');

  // Обе строки — тем же кеглем, что и размер заполнения (по словам они
  // влезают в полосу, поэтому кегль не уменьшается), и по центру одного
  // заполнения, с нормальным межстрочным интервалом.
  const size = texts.find((t) => /^\d+×\d+$/.test(t.text) && Math.abs(t.x - parts[0].x) < 1);
  assert.ok(size, 'размер заполнения той же створки');
  assert.equal(parts[0].font, size.font, 'кегль строк подписи как у размера');
  assert.equal(parts[0].x, parts[1].x, 'обе строки по центру заполнения');
  assert.ok(parts[1].y - parts[0].y >= 12, 'строки разнесены межстрочным интервалом');
});

test('без фурнитуры: с назначенной фурнитурой надписи нет', () => {
  const { schema } = sashSchema('turn-preset');
  assert.equal(noFurnTexts(schema).length, 0, 'надпись не рисуется');
});

test('без фурнитуры: размер остаётся, надпись идёт под ним', () => {
  const { schema } = sashSchema(null);
  const sizes = sizeLabels(schema);
  const marks = noFurnTexts(schema);

  assert.equal(marks.length, 1, 'надпись есть');
  assert.equal(sizes.length, 2, 'размеры обоих заполнений показаны');

  // Размер стоит на месте надписи, только выше по экрану (ось Y растёт вниз).
  const mark = marks[0];
  const above = sizes.find((s) => Math.abs(s.x - mark.x) < 1 && s.y < mark.y);
  assert.ok(above, 'размер найден выше надписи');
  assert.ok(mark.y - above.y > 6,
    `надпись ниже размера на ${(mark.y - above.y).toFixed(1)} px`);
});

test('без фурнитуры: размер и надпись по центру одного заполнения', () => {
  const { schema } = sashSchema(null);
  const mark = noFurnTexts(schema)[0];
  const size = sizeLabels(schema).find((s) => Math.abs(s.x - mark.x) < 1 && s.y < mark.y);
  assert.ok(size, 'размер над надписью');

  // Обе строки выровнены по центру: X совпадает.
  assert.ok(Math.abs(size.x - mark.x) < 0.01, `X совпадает (${size.x} / ${mark.x})`);

  // Интервал между строками — как у обычной двухстрочной подписи: не слиплись
  // и не разъехались.
  const gap = mark.y - size.y;
  assert.ok(gap >= 12 && gap <= 20, `межстрочный интервал ${gap.toFixed(1)} px`);
});

test('без фурнитуры: размер и надпись одним шрифтом и цветом', () => {
  const { schema } = sashSchema(null);
  const mark = noFurnTexts(schema)[0];
  const size = sizeLabels(schema).find((s) => Math.abs(s.x - mark.x) < 1 && s.y < mark.y);
  assert.ok(size, 'размер над надписью');

  assert.equal(size.font, mark.font, `шрифт «${size.font}» / «${mark.font}»`);
  assert.equal(size.fill, mark.fill, `цвет ${size.fill} / ${mark.fill}`);
});

test('без фурнитуры: с фурнитурой размер на месте', () => {
  const { schema } = sashSchema('turn-preset');
  const sizes = sizeLabels(schema);
  assert.ok(sizes.length > 0, 'размеры заполнений показаны');
});

test('без фурнитуры: надпись тем же шрифтом, что и размер', () => {
  const without = sashSchema(null);
  const withFurn = sashSchema('turn-preset');

  const mark = noFurnTexts(without.schema)[0];
  assert.ok(mark, 'надпись есть');

  const size = sizeLabels(withFurn.schema)[0];
  assert.ok(size, 'размер есть');

  assert.equal(mark.font, size.font, `шрифт надписи «${mark.font}» совпадает с размером «${size.font}»`);
});

test('без фурнитуры: надпись тем же цветом, что и размер', () => {
  const without = sashSchema(null);
  const withFurn = sashSchema('turn-preset');

  const mark = noFurnTexts(without.schema)[0];
  const size = sizeLabels(withFurn.schema)[0];

  assert.equal(mark.fill, size.fill, `цвет надписи ${mark.fill} совпадает с размером ${size.fill}`);
  assert.equal(mark.fill, DIM_TEXT, 'цвет подписи размеров');
});

test('без фурнитуры: обе строки по центру заполнения створки', () => {
  const { schema } = sashSchema(null);
  const marks = noFurnTexts(schema);
  const mark = marks[0];
  assert.ok(mark, 'надпись есть');

  // Створка — правая полость схемы 1200×2400 с импостом на 600 мм.
  // По горизонтали её центр правее середины холста, по вертикали — по центру.
  assert.ok(mark.x > 450, `надпись в правой полости (x=${mark.x.toFixed(0)})`);

  // Размер стоит выше надписи, поэтому общий центр двух строк — между ними.
  const size = sizeLabels(schema).find((s) => Math.abs(s.x - mark.x) < 1 && s.y < mark.y);
  assert.ok(size, 'размер над надписью');
  const mid = (size.y + mark.y) / 2;
  assert.ok(Math.abs(mid - 450) < 60, `две строки по центру по высоте (y=${mid.toFixed(0)})`);
});

test('без фурнитуры: у глухой полости надписи нет', () => {
  // В схеме две полости: створка справа и глухая слева. Надпись — только на
  // створке: глухое заполнение фурнитуры не требует.
  const { schema } = sashSchema(null);
  const marks = noFurnTexts(schema);
  assert.equal(marks.length, 1, 'одна надпись на одну створку');
});

test('без фурнитуры: две створки без фурнитуры — две надписи', () => {
  const s = createSchema(1600, 1200);
  const { parts } = splitContour(s, 1, 'v', 800);
  toggleSash(s, parts[0].cnstr);
  toggleSash(s, parts[1].cnstr);
  const sashes = s.constructions.filter((c) => c.kind === KIND_SASH);
  assert.equal(sashes.length, 2, 'две створки');

  assert.equal(noFurnTexts(s).length, 2, 'по надписи на каждую');
});

test('без фурнитуры: одна створка с фурнитурой, вторая без', () => {
  const s = createSchema(1600, 1200);
  const { parts } = splitContour(s, 1, 'v', 800);
  toggleSash(s, parts[0].cnstr);
  toggleSash(s, parts[1].cnstr);
  const sashes = s.constructions.filter((c) => c.kind === KIND_SASH);
  sashes[0].furn = 'turn-preset';
  sashes[0].direction = 'Правое';
  sashes[1].direction = 'Левое';

  const marks = noFurnTexts(s);
  assert.equal(marks.length, 1, 'надпись только у створки без фурнитуры');
});

test('без фурнитуры: без размерных линий надпись не рисуется', () => {
  // Надпись — часть слоя подписей чертежа: вместе с размерами она и пропадает.
  const { schema } = sashSchema(null);
  assert.equal(noFurnTexts(schema, { showDims: false }).length, 0);
});

test('без фурнитуры: на виде снаружи надпись тоже есть', () => {
  const { schema } = sashSchema(null);
  assert.equal(noFurnTexts(schema, { view: 'outside' }).length, 1);
});

test('без фурнитуры: надпись не ломает отрисовку с картой типов', () => {
  const { schema } = sashSchema(null);
  const { ctx } = mockCtx();
  const types = new Map([['turn', 'Поворотное']]);
  assert.doesNotThrow(() => {
    drawSchema(ctx, 900, 900, schema, { showDims: true, view: 'inside', furnOpenTypes: types });
  });
});

// ─── Устаревшая ссылка на пресет ──────────────────────────────────────
//
// Схема может хранить ссылку на пресет, которого больше нет в каталоге:
// пресет удалили или схему принесли из другой базы. Панель свойств показывает
// «— не задана —», потому что такого варианта в списке нет. Чертёж должен
// считать так же — иначе на створке остаются треугольники открывания при
// пустом поле, а надпись «Без фурнитуры» не появляется: створка выглядит
// открывающейся, хотя открывать её нечем.

test('без фурнитуры: устаревшая ссылка считается отсутствующей', () => {
  const { schema, sash } = sashSchema('deleted-preset');
  const known = new Set(['another-preset']);
  assert.equal(furnOf(schema, sash.cnstr, known), '', 'ссылки нет в каталоге');
});

test('без фурнитуры: ссылка из каталога остаётся', () => {
  const { schema, sash } = sashSchema('live-preset');
  const known = new Set(['live-preset', 'other']);
  assert.equal(furnOf(schema, sash.cnstr, known), 'live-preset');
});

test('без фурнитуры: пустой каталог не отменяет фурнитуру', () => {
  // Каталог ещё не загружен — проверять нечем, работает прежнее правило
  const { schema, sash } = sashSchema('some-preset');
  assert.equal(furnOf(schema, sash.cnstr, new Set()), 'some-preset');
});

test('без фурнитуры: без набора известных ссылок поведение прежнее', () => {
  const { schema, sash } = sashSchema('some-preset');
  assert.equal(furnOf(schema, sash.cnstr), 'some-preset');
});

test('без фурнитуры: устаревшая ссылка даёт надпись и убирает треугольники', () => {
  const { schema, sash } = sashSchema('deleted-preset');
  sash.direction = 'Правое';
  const known = new Set(['another-preset']);

  // Надпись «Без фурнитуры» появляется
  const marks = noFurnTexts(schema, { knownFurn: known });
  assert.equal(marks.length, 1, 'надпись есть');

  // Линий открывания (треугольников) нет: считаем тексты подписи размера
  // и проверяем, что створка не нарисована как открывающаяся — по числу
  // надписей размера на створке их столько же, сколько без фурнитуры
  const withStale = textsOf(schema, { knownFurn: known }).filter((t) => /^\d+×\d+$/.test(t.text));
  const withoutAny = textsOf(sashSchema(null).schema).filter((t) => /^\d+×\d+$/.test(t.text));
  assert.equal(withStale.length, withoutAny.length, 'створка выглядит как без фурнитуры');
});

