/**
 * Приставные профили: добор, эркер, соединитель рам.
 *
 * Все три крепятся к стороне рамы и идут вдоль неё. Правила из задачи:
 *   — добор — «Доборный профиль NNNмм», высота берётся из наименования;
 *   — эркер — PRDR0000028, высота из характеристики (40 мм);
 *   — соединитель — PRDR0000026, высота из характеристики (10 мм);
 *   — накладка есть только у эркера («Накладка импоста»), её длина равна
 *     длине эркера; у добора и соединителя накладок нет;
 *   — длина всех трёх равна длине элемента, с которым они сопрягаются,
 *     то есть длине стороны рамы.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  createSchema, splitContour, buildGeometry, toggleSash, mirrorGeo,
  addAttachment, removeAttachment, attachmentsBounds, ATTACH_KINDS, ATTACH_SIDES,
  PROFILE_WIDTHS, CONSTRUCTIVE_DEFAULTS, setConstructive,
} from '../src/core/schemaBuilder.js';
import { buildSpecification } from '../src/core/specification.js';
import { attachmentsFromGeometry, adaptGeometry } from '../src/app/server.js';

const W = 1400;
const H = 1400;

function withConstructive(fn) {
  const saved = { ...PROFILE_WIDTHS };
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS, frame: 66, impost: 80 });
  try { return fn(); } finally { setConstructive(saved); }
}

// ─── 1. Модель ───

test('приставные: три вида объявлены', () => {
  assert.ok(ATTACH_KINDS.dobor, 'добор');
  assert.ok(ATTACH_KINDS.erker, 'эркер');
  assert.ok(ATTACH_KINDS.connector, 'соединитель рам');
  assert.equal(ATTACH_KINDS.dobor.hasOnlay, false, 'у добора накладки нет');
  assert.equal(ATTACH_KINDS.connector.hasOnlay, false, 'у соединителя накладки нет');
  assert.equal(ATTACH_KINDS.erker.hasOnlay, true, 'у эркера накладка есть');
});

test('приставные: четыре стороны рамы', () => {
  assert.deepEqual(ATTACH_SIDES, ['Низ', 'Верх', 'Лев', 'Прав']);
});

test('приставные: добавляется и удаляется', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    const a = addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n1', name: 'Доборный профиль 50мм', height: 50 });
    assert.ok(a.id > 0, 'id выдан');
    assert.equal(s.attachments.length, 1);
    assert.equal(removeAttachment(s, a.id), true);
    assert.equal(s.attachments.length, 0, 'удалён');
    assert.equal(removeAttachment(s, 999), false, 'чужой id — false');
  });
});

test('приставные: у каждого свой id', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    const a = addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n1', height: 50 });
    const b = addAttachment(s, { kind: 'erker', side: 'Лев', nom: 'n2', height: 40 });
    assert.notEqual(a.id, b.id, 'id не повторяются');
  });
});

test('приставные: без высоты не добавляется', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    assert.throws(() => addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 0 }),
      /высота/, 'нулевая высота — ошибка');
    assert.throws(() => addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n' }),
      /высота/, 'без высоты — ошибка');
  });
});

test('приставные: неизвестный вид и сторона отклоняются', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    assert.throws(() => addAttachment(s, { kind: 'нет', side: 'Низ', height: 50 }), /вид/);
    assert.throws(() => addAttachment(s, { kind: 'dobor', side: 'Наискосок', height: 50 }), /сторон/);
  });
});

// ─── 2. Геометрия: высота и длина ───

test('геометрия: высота профиля становится шириной полосы', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 50 });
    addAttachment(s, { kind: 'erker', side: 'Лев', nom: 'e', height: 40 });
    addAttachment(s, { kind: 'connector', side: 'Прав', nom: 'c', height: 10 });
    const g = buildGeometry(s);
    const bySide = Object.fromEntries(g.attachments.map((a) => [a.side, a]));
    assert.equal(bySide['Низ'].y2 - bySide['Низ'].y1, 50, 'добор 50 мм — полоса 50 мм');
    assert.equal(bySide['Лев'].x2 - bySide['Лев'].x1, 40, 'эркер 40 мм — полоса 40 мм');
    assert.equal(bySide['Прав'].x2 - bySide['Прав'].x1, 10, 'соединитель 10 мм — полоса 10 мм');
  });
});

test('геометрия: длина равна длине сопрягаемой стороны рамы', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 50 });
    addAttachment(s, { kind: 'dobor', side: 'Верх', nom: 'n', height: 50 });
    addAttachment(s, { kind: 'dobor', side: 'Лев', nom: 'n', height: 50 });
    addAttachment(s, { kind: 'dobor', side: 'Прав', nom: 'n', height: 50 });
    const g = buildGeometry(s);
    const bySide = Object.fromEntries(g.attachments.map((a) => [a.side, a]));
    // Горизонтальные стороны — длина равна ширине изделия
    assert.equal(Math.round(bySide['Низ'].len * 1000), W, 'низ = ширина');
    assert.equal(Math.round(bySide['Верх'].len * 1000), W, 'верх = ширина');
    // Вертикальные — высоте
    assert.equal(Math.round(bySide['Лев'].len * 1000), H, 'лево = высота');
    assert.equal(Math.round(bySide['Прав'].len * 1000), H, 'право = высота');
  });
});

test('геометрия: длина следует за изменением размера изделия', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 50 });
    assert.equal(Math.round(buildGeometry(s).attachments[0].len * 1000), W);
    // Растянули изделие — добор вырос вместе с рамой
    s.width = 2000;
    assert.equal(Math.round(buildGeometry(s).attachments[0].len * 1000), 2000,
      'длина не хранится, а считается от рамы');
  });
});

test('геометрия: полосы идут НАРУЖУ от габарита рамы', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 50 });
    addAttachment(s, { kind: 'dobor', side: 'Верх', nom: 'n', height: 60 });
    addAttachment(s, { kind: 'dobor', side: 'Лев', nom: 'n', height: 70 });
    addAttachment(s, { kind: 'dobor', side: 'Прав', nom: 'n', height: 80 });
    const g = buildGeometry(s);
    const bySide = Object.fromEntries(g.attachments.map((a) => [a.side, a]));
    // Профиль приставляется снаружи: начинается на габарите и уходит наружу.
    // Внутрь окна он не заходит — иначе занимал бы место полости.
    assert.equal(bySide['Низ'].y2, 0, 'низ примыкает к габариту снизу');
    assert.equal(bySide['Низ'].y1, -50, 'и уходит наружу на высоту профиля');
    assert.equal(bySide['Верх'].y1, H, 'верх примыкает к габариту сверху');
    assert.equal(bySide['Верх'].y2, H + 60, 'и уходит наружу');
    assert.equal(bySide['Лев'].x2, 0, 'лево примыкает к габариту слева');
    assert.equal(bySide['Лев'].x1, -70, 'и уходит наружу');
    assert.equal(bySide['Прав'].x1, W, 'право примыкает к габариту справа');
    assert.equal(bySide['Прав'].x2, W + 80, 'и уходит наружу');
  });
});

test('геометрия: профили не заходят внутрь окна', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 50 });
    addAttachment(s, { kind: 'erker', side: 'Лев', nom: 'e', height: 40 });
    addAttachment(s, { kind: 'connector', side: 'Прав', nom: 'c', height: 10 });
    const g = buildGeometry(s);
    for (const a of g.attachments) {
      // Пересечение с полотном окна (0…W, 0…H) должно быть пустым
      const insideX = Math.min(a.x2, W) - Math.max(a.x1, 0);
      const insideY = Math.min(a.y2, H) - Math.max(a.y1, 0);
      const overlapsInside = insideX > 1 && insideY > 1;
      assert.equal(overlapsInside, false,
        `${a.elm_type} ${a.side} не заходит в полотно окна`);
    }
  });
});

test('габарит: расширяется на высоту приставных профилей', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    assert.deepEqual(attachmentsBounds(s), { x1: 0, y1: 0, x2: W, y2: H }, 'без профилей — габарит рамы');
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 80 });
    assert.equal(attachmentsBounds(s).y1, -80, 'низ расширен вниз');
    addAttachment(s, { kind: 'erker', side: 'Верх', nom: 'e', height: 40 });
    assert.equal(attachmentsBounds(s).y2, H + 40, 'верх расширен вверх');
    addAttachment(s, { kind: 'dobor', side: 'Лев', nom: 'n', height: 70 });
    assert.equal(attachmentsBounds(s).x1, -70, 'лево расширено');
    addAttachment(s, { kind: 'connector', side: 'Прав', nom: 'c', height: 10 });
    assert.equal(attachmentsBounds(s).x2, W + 10, 'право расширено');
  });
});

// ─── Углы: горизонтальный профиль перекрывает вертикальный ───

test('угол: торец нижнего добора доходит до внешней грани левого', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 100 });
    addAttachment(s, { kind: 'dobor', side: 'Лев', nom: 'n', height: 40 });
    const g = buildGeometry(s);
    const bySide = Object.fromEntries(g.attachments.map((a) => [a.side, a]));
    // Левый профиль занимает x от −40 до 0. Нижний должен начаться там же,
    // иначе в углу остался бы незакрытый квадрат 40×100.
    assert.equal(bySide['Лев'].x1, -40, 'вертикальный начинается на −40');
    assert.equal(bySide['Низ'].x1, -40, 'и горизонтальный дотянут до той же грани');
    assert.equal(bySide['Низ'].x2, W, 'правый торец не тронут — справа профиля нет');
  });
});

test('угол: дотягиваются оба торца, если вертикальные с двух сторон', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 100 });
    addAttachment(s, { kind: 'dobor', side: 'Лев', nom: 'n', height: 40 });
    addAttachment(s, { kind: 'dobor', side: 'Прав', nom: 'n', height: 70 });
    const g = buildGeometry(s);
    const bottom = g.attachments.find((a) => a.side === 'Низ');
    assert.equal(bottom.x1, -40, 'левый торец до внешней грани левого');
    assert.equal(bottom.x2, W + 70, 'правый торец до внешней грани правого');
  });
});

test('угол: верхний профиль дотягивается так же, как нижний', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Верх', nom: 'n', height: 60 });
    addAttachment(s, { kind: 'erker', side: 'Лев', nom: 'e', height: 40 });
    const g = buildGeometry(s);
    const top = g.attachments.find((a) => a.side === 'Верх');
    assert.equal(top.x1, -40, 'торец до внешней грани эркера');
    assert.equal(top.x2, W);
  });
});

test('угол: без вертикального профиля торцы не дотягиваются', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 100 });
    const g = buildGeometry(s);
    assert.equal(g.attachments[0].x1, 0, 'левый торец на габарите');
    assert.equal(g.attachments[0].x2, W, 'правый тоже');
  });
});

test('угол: вертикальный профиль остаётся целым, его не режут', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 100 });
    addAttachment(s, { kind: 'dobor', side: 'Лев', nom: 'n', height: 40 });
    const g = buildGeometry(s);
    const left = g.attachments.find((a) => a.side === 'Лев');
    // Вертикальный идёт на всю высоту изделия, от 0 до H — перекрывает его
    // горизонтальный, а не наоборот
    assert.equal(left.y1, 0, 'низ вертикального на габарите');
    assert.equal(left.y2, H, 'верх вертикального на габарите');
  });
});

test('угол: угол закрыт — прямоугольники не оставляют дыры', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 100 });
    addAttachment(s, { kind: 'dobor', side: 'Лев', nom: 'n', height: 40 });
    const g = buildGeometry(s);
    const bottom = g.attachments.find((a) => a.side === 'Низ');
    // Область угла: x −40…0, y −100…0. Её должен покрывать горизонтальный.
    const covers = bottom.x1 <= -40 && bottom.y1 <= -100 && bottom.y2 >= 0;
    assert.ok(covers, 'горизонтальный профиль закрывает угол');
  });
});

test('угол: длина в спецификации остаётся длиной стороны рамы', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 100 });
    addAttachment(s, { kind: 'dobor', side: 'Лев', nom: 'n', height: 40 });
    const g = buildGeometry(s);
    const bottom = g.attachments.find((a) => a.side === 'Низ');
    // Дотяжка — это перекрытие стыка, а не лишний материал
    assert.equal(Math.round(bottom.len * 1000), W, 'в спецификацию идёт ширина изделия');
    assert.ok(bottom.x2 - bottom.x1 > W, 'а нарисовано шире — за счёт угла');
  });
});

test('угол: накладка эркера дотягивается вместе с эркером', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    s.defaultMaterials = { onlayErker: 'onlay-erker' };
    addAttachment(s, { kind: 'erker', side: 'Низ', nom: 'e', height: 40 });
    addAttachment(s, { kind: 'dobor', side: 'Лев', nom: 'n', height: 70 });
    const g = buildGeometry(s);
    const erker = g.attachments.find((a) => a.side === 'Низ');
    const onlay = g.onlays.find((o) => o.kind === 'erker-onlay');
    assert.equal(onlay.x1, -70, 'накладка дотянута как эркер');
    assert.equal(onlay.x1, erker.x1, 'и совпадает с эркером');
    assert.equal(onlay.x2, erker.x2);
  });
});

test('геометрия: ориентация полосы по стороне', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 50 });
    addAttachment(s, { kind: 'dobor', side: 'Лев', nom: 'n', height: 50 });
    const g = buildGeometry(s);
    const bySide = Object.fromEntries(g.attachments.map((a) => [a.side, a]));
    assert.equal(bySide['Низ'].orientation, 'Горизонтальная');
    assert.equal(bySide['Лев'].orientation, 'Вертикальная');
  });
});

test('геометрия: эл. ключи стабильны между вызовами', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 50 });
    const k1 = buildGeometry(s).attachments[0]._key;
    const k2 = buildGeometry(s).attachments[0]._key;
    assert.equal(k1, k2, 'ключ не меняется при перерисовке');
    assert.equal(k1, 'attach:1');
  });
});

// ─── 3. Накладка эркера ───

test('накладка: только у эркера, у добора и соединителя её нет', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    s.defaultMaterials = { onlayErker: 'onlay-erker' };
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'd', height: 50 });
    addAttachment(s, { kind: 'connector', side: 'Прав', nom: 'c', height: 10 });
    addAttachment(s, { kind: 'erker', side: 'Лев', nom: 'e', height: 40 });
    const g = buildGeometry(s);
    const erkerOnlays = g.onlays.filter((o) => o.kind === 'erker-onlay');
    assert.equal(erkerOnlays.length, 1, 'ровно одна накладка — у эркера');
    assert.equal(erkerOnlays[0].nom, 'onlay-erker', 'материал накладки эркера');
  });
});

test('накладка: длина равна длине эркера', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    s.defaultMaterials = { onlayErker: 'onlay-erker' };
    addAttachment(s, { kind: 'erker', side: 'Лев', nom: 'e', height: 40 });
    const g = buildGeometry(s);
    const erker = g.attachments[0];
    const onlay = g.onlays.find((o) => o.kind === 'erker-onlay');
    assert.equal(onlay.len, erker.len, 'длина накладки = длина эркера');
    assert.equal(Math.round(onlay.len * 1000), H, 'и равна высоте изделия');
  });
});

test('накладка: прямоугольник совпадает с прямоугольником эркера', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    s.defaultMaterials = { onlayErker: 'onlay-erker' };
    addAttachment(s, { kind: 'erker', side: 'Низ', nom: 'e', height: 40 });
    const g = buildGeometry(s);
    const erker = g.attachments[0];
    const onlay = g.onlays.find((o) => o.kind === 'erker-onlay');
    assert.equal(onlay.x1, erker.x1);
    assert.equal(onlay.y1, erker.y1);
    assert.equal(onlay.x2, erker.x2);
    assert.equal(onlay.y2, erker.y2);
  });
});

test('накладка: без материала накладки эркер всё равно рисуется', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    s.defaultMaterials = {}; // материала накладки нет
    addAttachment(s, { kind: 'erker', side: 'Лев', nom: 'e', height: 40 });
    const g = buildGeometry(s);
    assert.equal(g.attachments.length, 1, 'эркер на месте');
    assert.equal(g.onlays.filter((o) => o.kind === 'erker-onlay').length, 0, 'накладки нет — и ладно');
  });
});

// ─── 4. Зеркалирование ───

test('зеркало: сторона переворачивается, полоса зеркалится', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Лев', nom: 'n', height: 70 });
    const gIn = buildGeometry(s);
    const gOut = mirrorGeo(gIn, W);
    const aIn = gIn.attachments[0];
    const aOut = gOut.attachments[0];
    assert.equal(aOut.side, 'Прав', 'лево → право');
    assert.equal(aOut.x1, W - aIn.x2, 'полоса отзеркалена по X');
    assert.equal(aOut.x2, W - aIn.x1);
  });
});

test('зеркало: нижний добор остаётся снизу', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 50 });
    const gOut = mirrorGeo(buildGeometry(s), W);
    assert.equal(gOut.attachments[0].side, 'Низ', 'низ не переворачивается');
    assert.equal(gOut.attachments[0].y2, 0, 'и по-прежнему примыкает снизу');
    assert.equal(gOut.attachments[0].y1, -50, 'наружу вниз');
  });
});

test('зеркало: приставной профиль остаётся снаружи', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Лев', nom: 'n', height: 70 });
    const gOut = mirrorGeo(buildGeometry(s), W);
    const a = gOut.attachments[0];
    assert.equal(a.side, 'Прав');
    // После зеркала полоса должна примыкать к правому габариту снаружи
    assert.equal(a.x1, W, 'начинается на габарите');
    assert.equal(a.x2, W + 70, 'и уходит наружу');
  });
});

test('зеркало: накладка эркера едет вместе с эркером', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    s.defaultMaterials = { onlayErker: 'onlay-erker' };
    addAttachment(s, { kind: 'erker', side: 'Лев', nom: 'e', height: 40 });
    const gOut = mirrorGeo(buildGeometry(s), W);
    const onlay = gOut.onlays.find((o) => o.kind === 'erker-onlay');
    assert.ok(onlay, 'накладка есть и после зеркала');
    assert.equal(onlay.x1, W, 'эркер уехал к правому краю, наружу');
    assert.equal(onlay.x2, W + 40, 'и остался снаружи');
    // Сторона накладки — как у эркера, а не исходная
    assert.equal(onlay.side, gOut.attachments[0].side, 'сторона накладки = сторона эркера');
  });
});

// ─── 5. Спецификация ───

function memDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE mat_items (
    id TEXT PRIMARY KEY, code TEXT, name TEXT, price_cents INTEGER, unit TEXT
  )`);
  const ins = db.prepare('INSERT INTO mat_items (id, code, name, price_cents, unit) VALUES (?,?,?,?,?)');
  ins.run('d50', 'PRDR0000006', 'Доборный профиль 50мм', 28200, 'mp');
  ins.run('erker', 'PRDR0000028', 'Эркерный профиль 140 град.', 69000, 'mp');
  ins.run('conn', 'PRDR0000026', 'Нащельник "грибок"', 14100, 'mp');
  ins.run('onlay', '000001395', 'Накладка импоста 124', 0, 'pcs');
  return db;
}

test('спецификация: три профиля дают строки с длиной стороны', () => {
  const db = memDb();
  const s = withConstructive(() => {
    const x = createSchema(W, H);
    x.defaultMaterials = { onlayErker: 'onlay' };
    addAttachment(x, { kind: 'dobor', side: 'Низ', nom: 'd50', name: 'Доборный профиль 50мм', height: 50 });
    addAttachment(x, { kind: 'erker', side: 'Лев', nom: 'erker', name: 'Эркерный профиль', height: 40 });
    addAttachment(x, { kind: 'connector', side: 'Прав', nom: 'conn', name: 'Нащельник', height: 10 });
    return x;
  });
  const g = buildGeometry(s);
  const rows = attachmentsFromGeometry(g, db);
  assert.equal(rows.length, 4, 'три профиля + накладка эркера');
  const dob = rows.find((r) => r.nom === 'd50');
  assert.equal(dob.name, 'Доборный профиль 50мм', 'имя из базы');
  assert.equal(dob.article, 'PRDR0000006', 'артикул из базы');
  assert.equal(Math.round(dob.lenMm), W, 'длина = ширина изделия');
  assert.equal(dob.height, 50, 'высота профиля');
  const onlay = rows.find((r) => r.elmType === 'Накладка');
  assert.ok(onlay, 'накладка эркера в списке');
  assert.equal(Math.round(onlay.lenMm), H, 'длина накладки = высота изделия');
});

test('спецификация: строки попадают в buildSpecification', () => {
  const db = memDb();
  const s = withConstructive(() => {
    const x = createSchema(W, H);
    addAttachment(x, { kind: 'dobor', side: 'Низ', nom: 'd50', name: 'Доборный профиль 50мм', height: 50 });
    return x;
  });
  const geo = adaptGeometry(buildGeometry(s), s);
  const catalog = { profiles: {}, hardware: {}, glazing: {} };
  const spec = buildSpecification(geo, catalog, { attachments: attachmentsFromGeometry(buildGeometry(s), db) });
  const line = spec.lines.find((l) => l.kind === 'attach');
  assert.ok(line, 'строка приставного профиля есть');
  assert.equal(line.name, 'Доборный профиль 50мм');
  assert.equal(line.unit, 'м', 'считается погонными метрами');
  assert.equal(line.qty, 1.4, '1.4 м при ширине 1400 мм');
  assert.equal(line.unitPrice, 28200, 'цена из базы');
  assert.match(line.note, /Добор 50 мм/, 'в примечании вид и высота');
});

test('спецификация: без приставных строк нет', () => {
  const db = memDb();
  const s = withConstructive(() => createSchema(W, H));
  const geo = adaptGeometry(buildGeometry(s), s);
  const spec = buildSpecification(geo, { profiles: {}, hardware: {}, glazing: {} },
    { attachments: attachmentsFromGeometry(buildGeometry(s), db) });
  assert.equal(spec.lines.filter((l) => l.kind === 'attach').length, 0);
});

test('спецификация: материал не найден — строка не выдумывает имя', () => {
  const db = memDb();
  const s = withConstructive(() => {
    const x = createSchema(W, H);
    addAttachment(x, { kind: 'dobor', side: 'Низ', nom: 'нет-такого', name: '', height: 50 });
    return x;
  });
  const rows = attachmentsFromGeometry(buildGeometry(s), db);
  assert.match(rows[0].name, /не найден/, 'честно сообщаем');
});

// ─── 6. Взаимодействие с остальной геометрией ───

test('приставные: не ломают контуры и заполнения', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: H });
    toggleSash(s, 2);
    const before = buildGeometry(s);
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 50 });
    const after = buildGeometry(s);
    assert.equal(after.contours.length, before.contours.length, 'контуры те же');
    assert.equal(after.glasses.length, before.glasses.length, 'заполнения те же');
    assert.equal(after.attachments.length, 1, 'добор добавлен');
  });
});

test('приставные: несколько профилей на одной стороне', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'a', height: 50 });
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'b', height: 80 });
    const g = buildGeometry(s);
    assert.equal(g.attachments.length, 2, 'оба на месте');
    assert.deepEqual(g.attachments.map((a) => a.height), [50, 80]);
  });
});

test('приставные: скрытие элемента работает по ключу', () => {
  withConstructive(() => {
    const s = createSchema(W, H);
    addAttachment(s, { kind: 'dobor', side: 'Низ', nom: 'n', height: 50 });
    const g = buildGeometry(s);
    s.hidden = [g.attachments[0]._key];
    const g2 = buildGeometry(s);
    assert.equal(g2.attachments[0]._key, g.attachments[0]._key, 'ключ тот же — скрытие сработает');
  });
});
