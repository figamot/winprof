/**
 * Размеры на эскизе с приставными профилями.
 *
 * Правила:
 *   — габарит рамы остаётся и правится, как раньше;
 *   — когда доборы выходят за раму, добавляется габарит «в сборе» на уровень
 *     дальше, и он справочный (правка запрещена);
 *   — высота каждого добора показывается отдельным размером: длина равна длине
 *     стороны рамы и уже стоит на габарите, а высота нигде не видна;
 *   — горизонтальные доборы меряются вертикально слева, вертикальные —
 *     горизонтально сверху, чтобы не наезжать на габаритные линии.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSchema, splitContour, buildGeometry, toggleSash, addAttachment,
  attachmentsBounds, PROFILE_WIDTHS, CONSTRUCTIVE_DEFAULTS, setConstructive,
} from '../src/core/schemaBuilder.js';
import { planDimensions } from '../public/schemaRender.js';

const W = 1400;
const H = 1400;

function withConstructive(fn) {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS, frame: 66, impost: 80, sash: 81 });
  try { return fn(); } finally { setConstructive(saved); }
}

/** Окно с вертикальным импостом и створкой — как на рабочем эскизе. */
function withImpost(attachments = []) {
  const s = createSchema(W, H);
  splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: H });
  toggleSash(s, 2);
  for (const a of attachments) addAttachment(s, a);
  const geo = buildGeometry(s);
  const bnd = attachmentsBounds(s);
  return { schema: s, geo, bnd };
}

const plan = (attachments) => {
  const { geo, bnd } = withImpost(attachments);
  return planDimensions({ W, H, geo, bnd });
};

const byKind = (dims, kind) => dims.filter((d) => d.kind === kind);

// ─── Без доборов ───

test('размеры: без доборов общего габарита нет', () => {
  const p = plan([]);
  assert.equal(byKind(p.hDims, 'overall-width').length, 0, 'габарита в сборе по ширине нет');
  assert.equal(byKind(p.vDims, 'overall-height').length, 0, 'и по высоте тоже');
  assert.equal(p.attachDims.length, 0, 'и размеров доборов нет');
});

test('размеры: без доборов уровни как раньше', () => {
  const p = plan([]);
  // Цепочка между осями — уровень 0, габарит изделия — уровень 1
  assert.equal(byKind(p.hDims, 'impost-span').length, 2, 'два звена цепочки');
  assert.ok(byKind(p.hDims, 'impost-span').every((d) => d.level === 0));
  const width = byKind(p.hDims, 'width')[0];
  assert.equal(width.level, 1, 'габарит изделия на уровень дальше');
  assert.equal(width.label, '1400');
});

test('размеры: без импостов габарит встаёт на ближний уровень', () => {
  const s = createSchema(W, H);
  const geo = buildGeometry(s);
  const p = planDimensions({ W, H, geo, bnd: attachmentsBounds(s) });
  assert.equal(byKind(p.hDims, 'width')[0].level, 0, 'габарит на месте цепочки');
  assert.equal(byKind(p.vDims, 'height')[0].level, 0);
});

// ─── Габарит вместе с добором ───

test('размеры: габарит в сборе по ширине учитывает боковые доборы', () => {
  const p = plan([
    { kind: 'dobor', side: 'Лев', nom: 'n', height: 40 },
    { kind: 'dobor', side: 'Прав', nom: 'n', height: 80 },
  ]);
  const overall = byKind(p.hDims, 'overall-width')[0];
  assert.ok(overall, 'габарит в сборе есть');
  assert.equal(overall.label, String(W + 40 + 80), '1400 + 40 + 80 = 1520');
});

test('размеры: габарит в сборе по высоте учитывает верх и низ', () => {
  const p = plan([
    { kind: 'dobor', side: 'Низ', nom: 'n', height: 150 },
    { kind: 'dobor', side: 'Верх', nom: 'n', height: 60 },
  ]);
  const overall = byKind(p.vDims, 'overall-height')[0];
  assert.ok(overall, 'габарит в сборе есть');
  assert.equal(overall.label, String(H + 150 + 60), '1400 + 150 + 60 = 1610');
});

test('размеры: габарит в сборе идёт на уровень дальше габарита изделия', () => {
  const p = plan([{ kind: 'dobor', side: 'Низ', nom: 'n', height: 150 }]);
  // Сравниваем внутри одной оси: по высоте импостов нет, цепочки нет,
  // поэтому габарит изделия на уровне 0, а габарит в сборе — на 1.
  const height = byKind(p.vDims, 'height')[0];
  const overallH = byKind(p.vDims, 'overall-height')[0];
  assert.equal(overallH.level, height.level + 1, 'на один уровень дальше');
});

test('размеры: габаритная линия всегда на последнем уровне', () => {
  // Главный размер читается по внешнему краю чертежа: что бы ни появилось
  // ближе к эскизу (цепочка импостов, размеры заполнений, высоты доборов),
  // габарит изделия стоит дальше всех, а габарит в сборе — ещё дальше.
  const cases = [
    [],
    [{ kind: 'dobor', side: 'Лев', nom: 'n', height: 40 }],
    [{ kind: 'dobor', side: 'Лев', nom: 'n', height: 40 }, { kind: 'dobor', side: 'Низ', nom: 'n', height: 150 }],
    [{ kind: 'dobor', side: 'Прав', nom: 'n', height: 80 }, { kind: 'dobor', side: 'Верх', nom: 'n', height: 60 }],
  ];
  for (const atts of cases) {
    const p = plan(atts);
    const width = byKind(p.hDims, 'width')[0];
    const height = byKind(p.vDims, 'height')[0];
    // Размеры доборов лежат отдельным списком, но занимают те же линии.
    const allH = [...p.hDims, ...p.attachDims.filter((d) => d.axis === 'h')];
    const allV = [...p.vDims, ...p.attachDims.filter((d) => d.axis === 'v')];
    const overallW = byKind(p.hDims, 'overall-width')[0];
    const overallH = byKind(p.vDims, 'overall-height')[0];
    // Габарит изделия дальше всех цепочек, размеров заполнений и доборов.
    assert.ok(p.hDims.filter((d) => d !== width && d !== overallW).every((d) => d.level < width.level),
      `габарит по ширине дальше остальных (${JSON.stringify(atts)})`);
    assert.ok(p.vDims.filter((d) => d !== height && d !== overallH).every((d) => d.level < height.level),
      `габарит по высоте дальше остальных (${JSON.stringify(atts)})`);
    // Самый последний уровень всегда габаритный: либо изделия, либо «в сборе».
    const lastH = allH.find((d) => d.level === Math.max(...allH.map((x) => x.level)));
    const lastV = allV.find((d) => d.level === Math.max(...allV.map((x) => x.level)));
    assert.ok(lastH.kind === 'width' || lastH.kind === 'overall-width', 'последняя линия снизу — габарит');
    assert.ok(lastV.kind === 'height' || lastV.kind === 'overall-height', 'последняя линия сбоку — габарит');
    if (overallW) assert.equal(overallW.level, Math.max(...allH.map((d) => d.level)), 'габарит в сборе — последний');
    if (overallH) assert.equal(overallH.level, Math.max(...allV.map((d) => d.level)), 'габарит в сборе по высоте — последний');
  }
});

test('размеры: добор только снизу — по ширине габарита в сборе нет', () => {
  const p = plan([{ kind: 'dobor', side: 'Низ', nom: 'n', height: 150 }]);
  assert.equal(byKind(p.hDims, 'overall-width').length, 0, 'ширина не изменилась');
  assert.ok(byKind(p.vDims, 'overall-height')[0], 'а высота изменилась');
});

test('размеры: габарит изделия остаётся правимым, габарит в сборе — нет', () => {
  const p = plan([{ kind: 'dobor', side: 'Низ', nom: 'n', height: 150 }]);
  const width = byKind(p.hDims, 'width')[0];
  const overall = byKind(p.vDims, 'overall-height')[0];
  assert.ok(!width.readOnly, 'габарит изделия правится');
  assert.equal(overall.readOnly, true, 'габарит в сборе только для чтения');
});

test('размеры: звенья цепочки по-прежнему правимые', () => {
  const p = plan([{ kind: 'dobor', side: 'Низ', nom: 'n', height: 150 }]);
  assert.ok(byKind(p.hDims, 'impost-span').every((d) => !d.readOnly),
    'импосты двигаются, как раньше');
});

// ─── Размер самого добора ───

test('размер добора: высота профиля отдельным размером', () => {
  const p = plan([{ kind: 'dobor', side: 'Низ', nom: 'n', height: 150 }]);
  assert.equal(p.attachDims.length, 1);
  assert.equal(p.attachDims[0].label, '150', 'подпись — высота профиля');
  assert.equal(p.attachDims[0].side, 'Низ');
  assert.equal(p.attachDims[0].readOnly, true, 'высоту задаёт материал');
});

test('размер добора: нижний добор меряется вертикально, справа', () => {
  const p = plan([{ kind: 'dobor', side: 'Низ', nom: 'n', height: 150 }]);
  // Высота нижнего добора — протяжённость по Y, значит размер вертикальный
  // и его линия встаёт в правый столбец.
  assert.equal(p.attachDims[0].axis, 'v', 'низ — вертикальный размер справа');
});

test('размер добора: боковой добор меряется горизонтально, снизу', () => {
  const p = plan([{ kind: 'dobor', side: 'Лев', nom: 'n', height: 40 }]);
  // Высота бокового добора — протяжённость по X, размер горизонтальный,
  // линия встаёт в нижний ряд.
  assert.equal(p.attachDims[0].axis, 'h', 'лево — горизонтальный размер снизу');
});

test('размер добора: все размеры только снизу и справа', () => {
  const p = plan([
    { kind: 'dobor', side: 'Низ', nom: 'n', height: 150 },
    { kind: 'dobor', side: 'Верх', nom: 'n', height: 60 },
    { kind: 'dobor', side: 'Лев', nom: 'n', height: 40 },
    { kind: 'dobor', side: 'Прав', nom: 'n', height: 80 },
  ]);
  for (const d of p.attachDims) {
    assert.ok(d.axis === 'h' || d.axis === 'v', `${d.side}: направление задано`);
  }
  // Нижний и верхний — в правом столбце, левый и правый — в нижнем ряду
  const bySide = Object.fromEntries(p.attachDims.map((d) => [d.side, d.axis]));
  assert.deepEqual(bySide, { 'Низ': 'v', 'Верх': 'v', 'Лев': 'h', 'Прав': 'h' });
});

test('размер добора: уровни подбираются без наложения', () => {
  const p = plan([
    { kind: 'dobor', side: 'Низ', nom: 'n', height: 150 },
    { kind: 'dobor', side: 'Верх', nom: 'n', height: 60 },
    { kind: 'dobor', side: 'Лев', nom: 'n', height: 40 },
    { kind: 'dobor', side: 'Прав', nom: 'n', height: 80 },
  ]);
  // Внутри каждого столбца линии на одном уровне не должны перекрываться
  for (const axis of ['h', 'v']) {
    const stack = axis === 'h' ? p.hDims : p.vDims;
    const mine = p.attachDims.filter((d) => d.axis === axis);
    for (const d of mine) {
      const busy = stack.filter((o) => o.level === d.level);
      for (const o of busy) {
        const overlap = Math.min(d.to, o.to) - Math.max(d.from, o.from);
        assert.ok(overlap <= 0.5,
          `${d.side} (${d.label}) накладывается на ${o.kind} (${o.label}) на уровне ${d.level}`);
      }
    }
  }
});

test('размер добора: противоположные стороны делят один уровень', () => {
  const p = plan([
    { kind: 'dobor', side: 'Низ', nom: 'n', height: 150 },
    { kind: 'dobor', side: 'Верх', nom: 'n', height: 60 },
  ]);
  // Нижний добор занимает низ оси Y, верхний — верх. Они не пересекаются,
  // поэтому стоят на одном уровне и не растягивают чертёж.
  assert.equal(p.attachDims[0].level, p.attachDims[1].level,
    'низ и верх делят уровень');
});

test('размер добора: уровень не глубже 1', () => {
  // Размеры доборов не должны отодвигать чертёж: только уровень 0 или 1.
  const cases = [
    [{ kind: 'dobor', side: 'Низ', nom: 'n', height: 150 }],
    [{ kind: 'dobor', side: 'Низ', nom: 'n', height: 150 },
      { kind: 'dobor', side: 'Верх', nom: 'n', height: 60 },
      { kind: 'dobor', side: 'Лев', nom: 'n', height: 40 },
      { kind: 'dobor', side: 'Прав', nom: 'n', height: 80 }],
    // Два разных по высоте на одной стороне перекрываются — второй уходит на 1
    [{ kind: 'dobor', side: 'Низ', nom: 'a', height: 150 },
      { kind: 'dobor', side: 'Низ', nom: 'b', height: 50 }],
    [{ kind: 'erker', side: 'Лев', nom: 'e', height: 40 },
      { kind: 'connector', side: 'Прав', nom: 'c', height: 10 }],
  ];
  for (const att of cases) {
    const p = plan(att);
    for (const d of p.attachDims) {
      assert.ok(d.level === 0 || d.level === 1,
        `${d.side} ${d.label}: уровень ${d.level}, а должен быть 0 или 1`);
    }
  }
});

test('размер добора: свободный уровень — ближний, уровень 0', () => {
  const p = plan([
    { kind: 'dobor', side: 'Низ', nom: 'n', height: 150 },
    { kind: 'dobor', side: 'Лев', nom: 'n', height: 40 },
  ]);
  assert.ok(p.attachDims.every((d) => d.level === 0), 'оба встали в уровень 0');
});

test('размер добора: меряется ровно по полосе профиля', () => {
  const { geo, bnd } = withImpost([{ kind: 'dobor', side: 'Низ', nom: 'n', height: 150 }]);
  const p = planDimensions({ W, H, geo, bnd });
  const band = geo.attachments.find((a) => a.side === 'Низ');
  assert.equal(p.attachDims[0].from, band.y1, 'от наружной грани');
  assert.equal(p.attachDims[0].to, band.y2, 'до кромки рамы');
  assert.equal(Math.round(p.attachDims[0].to - p.attachDims[0].from), 150, 'длина размера = высоте');
});

test('размер добора: боковой меряется по полосе вдоль X', () => {
  const { geo, bnd } = withImpost([{ kind: 'dobor', side: 'Лев', nom: 'n', height: 40 }]);
  const p = planDimensions({ W, H, geo, bnd });
  const band = geo.attachments.find((a) => a.side === 'Лев');
  assert.equal(p.attachDims[0].from, band.x1, 'от наружной грани');
  assert.equal(p.attachDims[0].to, band.x2, 'до кромки рамы');
  assert.equal(Math.round(p.attachDims[0].to - p.attachDims[0].from), 40, 'длина размера = высоте');
});

test('размер добора: у каждого свой, по сторонам', () => {
  const p = plan([
    { kind: 'dobor', side: 'Низ', nom: 'n', height: 150 },
    { kind: 'dobor', side: 'Верх', nom: 'n', height: 60 },
    { kind: 'dobor', side: 'Лев', nom: 'n', height: 40 },
    { kind: 'dobor', side: 'Прав', nom: 'n', height: 80 },
  ]);
  assert.equal(p.attachDims.length, 4, 'четыре размера — по одному на сторону');
  const bySide = Object.fromEntries(p.attachDims.map((d) => [d.side, d.label]));
  assert.deepEqual(bySide, { 'Низ': '150', 'Верх': '60', 'Лев': '40', 'Прав': '80' });
});

test('размер добора: эркер и соединитель тоже меряются', () => {
  const p = plan([
    { kind: 'erker', side: 'Лев', nom: 'e', height: 40 },
    { kind: 'connector', side: 'Прав', nom: 'c', height: 10 },
  ]);
  assert.equal(p.attachDims.length, 2);
  const bySide = Object.fromEntries(p.attachDims.map((d) => [d.side, d.label]));
  assert.equal(bySide['Лев'], '40', 'эркер 40 мм');
  assert.equal(bySide['Прав'], '10', 'соединитель 10 мм');
});

test('размер добора: два одинаковых на одной стороне дают один размер', () => {
  const p = plan([
    { kind: 'dobor', side: 'Низ', nom: 'a', height: 100 },
    { kind: 'dobor', side: 'Низ', nom: 'b', height: 100 },
  ]);
  assert.equal(p.attachDims.length, 1, 'подписи не накладываются друг на друга');
});

test('размер добора: разные высоты на одной стороне — два размера', () => {
  const p = plan([
    { kind: 'dobor', side: 'Низ', nom: 'a', height: 100 },
    { kind: 'dobor', side: 'Низ', nom: 'b', height: 50 },
  ]);
  assert.equal(p.attachDims.length, 2);
});

// ─── Скрытые элементы ───

test('размеры: скрытый добор не даёт ни размера, ни габарита', () => {
  const { geo, bnd } = withImpost([{ kind: 'dobor', side: 'Низ', nom: 'n', height: 150 }]);
  const hidden = new Set([geo.attachments[0]._key]);
  const p = planDimensions({
    W, H, geo, bnd,
    isVisible: (item) => !item || !item._key || !hidden.has(item._key),
  });
  assert.equal(p.attachDims.length, 0, 'размера скрытого добора нет');
});

// ─── Согласованность с габаритом ───

test('размеры: габарит в сборе стоит на своём уровне, а не поверх габарита изделия', () => {
  const p = plan([
    { kind: 'dobor', side: 'Низ', nom: 'n', height: 150 },
    { kind: 'dobor', side: 'Лев', nom: 'n', height: 40 },
  ]);
  // На каждом уровне по ширине — одна линия, иначе подписи наложатся
  const widthByLevel = new Map();
  for (const d of p.hDims) {
    const n = (widthByLevel.get(d.level) || 0) + 1;
    widthByLevel.set(d.level, n);
  }
  // Уровень 0 — цепочка (два звена), уровень 1 — габарит изделия,
  // уровень 2 — габарит в сборе
  assert.equal(widthByLevel.get(0), 2, 'на уровне цепочки два звена');
  assert.equal(widthByLevel.get(1), 1, 'на уровне габарита изделия одна линия');
  assert.equal(widthByLevel.get(2), 1, 'на уровне габарита в сборе одна линия');
});

test('размеры: габарит в сборе равен сумме рамы и выступов', () => {
  const p = plan([
    { kind: 'dobor', side: 'Лев', nom: 'n', height: 40 },
    { kind: 'dobor', side: 'Низ', nom: 'n', height: 150 },
  ]);
  const ow = Number(byKind(p.hDims, 'overall-width')[0].label);
  const oh = Number(byKind(p.vDims, 'overall-height')[0].label);
  assert.equal(ow, W + 40, 'ширина: рама + левый добор');
  assert.equal(oh, H + 150, 'высота: рама + нижний добор');
});
