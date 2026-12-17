/**
 * Габарит и площадь изделия с приставными профилями.
 *
 * Добор, эркер и соединитель рам выходят за раму. По умолчанию в габарит они
 * не входят — так площади и суммы считались исторически. Опция конструктива
 * `attachInSize` включает полный вынос: тогда и габарит позиции, и площадь
 * считаются вместе с приставными профилями.
 *
 * Опция ГЛОБАЛЬНАЯ: это правило расчёта на всю программу, а не свойство
 * отдельного окна. Живёт в constructive_settings рядом с ширинами профилей и
 * меняется галочкой в панели «Конструктив».
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  buildGeometry, attachmentsBounds, createSchema,
  DEFAULT_BUILDER_PROPS, SIZE_DEFAULTS, SIZE_STATE,
  setSizeOptions, sizeOptions, resetSizeOptions, ATTACH_KINDS,
} from '../src/core/schemaBuilder.js';
import { adaptGeometry } from '../src/app/server.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP = readFileSync(join(__dirname, '..', 'public', 'app.js'), 'utf8');
const CSS = readFileSync(join(__dirname, '..', 'public', 'style.css'), 'utf8');
// applyConstructiveFromDb вынесена в src/store/constructive.js (её же
// использует печать КП). Читаем оба файла: проверки исходника не должны
// зависеть от того, в каком модуле лежит функция.
const SERVER = readFileSync(join(__dirname, '..', 'src', 'app', 'server.js'), 'utf8')
  + readFileSync(join(__dirname, '..', 'src', 'store', 'constructive.js'), 'utf8');

/** Схема с рамой и двумя доборами: снизу 80 мм, слева 120 мм. */
function schemaWithDobors() {
  const s = createSchema(1400, 1400);
  s.attachments = [
    { id: 1, kind: 'dobor', side: 'Низ', nom: null, name: 'Добор 80', height: 80 },
    { id: 2, kind: 'dobor', side: 'Лев', nom: null, name: 'Добор 120', height: 120 },
  ];
  return s;
}

/** Выполнить с заданной глобальной опцией и вернуть результат. */
function withOption(value, fn) {
  const prev = sizeOptions();
  setSizeOptions({ attachInSize: value });
  try { return fn(); } finally { setSizeOptions(prev); }
}

// ─── Опция глобальная ───

test('опция: это глобальное состояние, а не поле схемы', () => {
  assert.ok('attachInSize' in SIZE_DEFAULTS, 'флаг объявлен в SIZE_DEFAULTS');
  assert.equal(SIZE_DEFAULTS.attachInSize, false,
    'по умолчанию выключено — старые заказы не должны меняться');
  // В схеме изделия флага нет: это правило расчёта, а не свойство окна
  assert.ok(!('attachInSize' in DEFAULT_BUILDER_PROPS),
    'в builderProps схемы флага быть не должно');
});

test('опция: setSizeOptions принимает булевы значения и 1/0 из базы', () => {
  const prev = sizeOptions();
  try {
    assert.equal(setSizeOptions({ attachInSize: true }).attachInSize, true);
    assert.equal(setSizeOptions({ attachInSize: 1 }).attachInSize, true, 'из базы приходит 1');
    assert.equal(setSizeOptions({ attachInSize: '1' }).attachInSize, true);
    assert.equal(setSizeOptions({ attachInSize: false }).attachInSize, false);
    assert.equal(setSizeOptions({ attachInSize: 0 }).attachInSize, false);
    // Неизвестные ключи игнорируются
    assert.equal(setSizeOptions({ нетТакого: true }).attachInSize, false);
  } finally { setSizeOptions(prev); }
});

test('опция: resetSizeOptions возвращает значение по умолчанию', () => {
  setSizeOptions({ attachInSize: true });
  resetSizeOptions();
  assert.equal(sizeOptions().attachInSize, false);
});

test('опция: одно состояние на все изделия', () => {
  // Одна и та же настройка действует на любую схему — это и есть «глобально»
  const a = schemaWithDobors();
  const b = schemaWithDobors();
  withOption(true, () => {
    assert.equal(adaptGeometry(buildGeometry(a), a).outer.width, 1520);
    assert.equal(adaptGeometry(buildGeometry(b), b).outer.width, 1520);
  });
});

// ─── Габарит ───

test('габарит: без опции считается только по раме', () => {
  const s = schemaWithDobors();
  const geo = withOption(false, () => adaptGeometry(buildGeometry(s), s));
  assert.equal(geo.outer.width, 1400);
  assert.equal(geo.outer.height, 1400);
});

test('габарит: с опцией учитывает вынос доборов', () => {
  const s = schemaWithDobors();
  const geo = withOption(true, () => adaptGeometry(buildGeometry(s), s));
  // Добор слева 120 и снизу 80 расширяют габарит
  assert.equal(geo.outer.width, 1520, '1400 + 120 слева');
  assert.equal(geo.outer.height, 1480, '1400 + 80 снизу');
});

test('габарит: доборы с нескольких сторон складываются', () => {
  const s = createSchema(1400, 1400);
  s.attachments = [
    { id: 1, kind: 'dobor', side: 'Низ', nom: null, height: 80 },
    { id: 2, kind: 'dobor', side: 'Верх', nom: null, height: 60 },
    { id: 3, kind: 'dobor', side: 'Лев', nom: null, height: 120 },
    { id: 4, kind: 'dobor', side: 'Прав', nom: null, height: 40 },
  ];
  const geo = withOption(true, () => adaptGeometry(buildGeometry(s), s));
  assert.equal(geo.outer.width, 1400 + 120 + 40, 'слева + справа');
  assert.equal(geo.outer.height, 1400 + 80 + 60, 'снизу + сверху');
});

test('габарит: без приставных профилей опция ни на что не влияет', () => {
  const s = createSchema(1400, 1400);
  const geo = withOption(true, () => adaptGeometry(buildGeometry(s), s));
  assert.equal(geo.outer.width, 1400);
  assert.equal(geo.outer.height, 1400);
});

test('габарит: attachmentsBounds считает вынос наружу', () => {
  const b = attachmentsBounds(schemaWithDobors());
  assert.equal(b.x1, -120, 'слева выходит на 120');
  assert.equal(b.y1, -80, 'снизу выходит на 80');
  assert.equal(b.x2, 1400, 'справа по раме');
  assert.equal(b.y2, 1400, 'сверху по раме');
});

// ─── Площадь ───

test('площадь: считается от габарита с доборами', () => {
  const s = schemaWithDobors();
  const geo = withOption(true, () => adaptGeometry(buildGeometry(s), s));
  const area = (geo.outer.width * geo.outer.height) / 1e6;
  assert.equal(Number(area.toFixed(4)), 2.2496, '1520 × 1480');
});

test('площадь: без опции остаётся площадью рамы', () => {
  const s = schemaWithDobors();
  const geo = withOption(false, () => adaptGeometry(buildGeometry(s), s));
  const area = (geo.outer.width * geo.outer.height) / 1e6;
  assert.equal(Number(area.toFixed(4)), 1.96, '1400 × 1400');
});

// ─── Эркер и соединитель ───

test('габарит: эркер и соединитель тоже учитываются', () => {
  for (const kind of Object.keys(ATTACH_KINDS)) {
    const s = createSchema(1400, 1400);
    s.attachments = [{ id: 1, kind, side: 'Прав', nom: null, height: 100 }];
    const geo = withOption(true, () => adaptGeometry(buildGeometry(s), s));
    assert.equal(geo.outer.width, 1500, `${kind}: 1400 + 100 справа`);
  }
});

// ─── Сервер ───

test('сервер: читает опцию из настроек конструктива', () => {
  assert.match(SERVER, /sizeOptions\(\)\.attachInSize/, 'adaptGeometry берёт глобальное значение');
  // applyConstructiveFromDb передаёт движку все известные ему правила расчёта
  // из таблицы настроек — attachInSize и накладки снаружи разом.
  assert.match(SERVER, /for \(const k of Object\.keys\(engine\.SIZE_DEFAULTS \|\| \{\}\)\)/,
    'applyConstructiveFromDb читает правила из базы');
  assert.match(SERVER, /engine\.setSizeOptions\(size\)/,
    'applyConstructiveFromDb применяет флаги из базы');
});

test('сервер: конструктор может передать своё значение для предпросмотра', () => {
  // Галочку только что переключили и ещё не сохранили — расчёт должен
  // учитывать новое значение, иначе спецификация отставала бы от чертежа.
  assert.match(SERVER, /product\?\.sizeOptions/, 'значение из запроса');
  assert.match(SERVER, /setSizeOptions\(product\.sizeOptions\)/, 'применяется при расчёте');
});

// ─── Интерфейс ───

test('интерфейс: галочка есть в панели конструктива', () => {
  const body = APP.slice(APP.indexOf('function renderConstructiveGrid('));
  assert.match(body, /chk-attach-in-size/, 'галочка с id');
  assert.match(body, /Учитывать доборы в габарите и площади/, 'подпись');
  assert.match(body, /Габарит и площадь/, 'свой раздел в панели');
});

test('интерфейс: галочка пишет глобальную настройку, а не схему изделия', () => {
  const body = APP.slice(APP.indexOf('function renderConstructiveGrid('));
  assert.match(body, /setSizeOptions\(\{ attachInSize: check\.checked \}\)/, 'глобальное состояние');
  // В схему изделия флаг писать не должно
  assert.doesNotMatch(body, /builderProps\.attachInSize/, 'в схему не пишется');
  assert.match(body, /sizeOptions\(\)\.attachInSize/, 'читает глобальное значение');
});

test('интерфейс: галочка перерисовывает чертёж и спецификацию', () => {
  const body = APP.slice(APP.indexOf('function renderConstructiveGrid('));
  const handler = body.slice(body.indexOf('check.addEventListener'));
  assert.match(handler, /renderCanvas\(\)/, 'перерисовка чертежа');
  assert.match(handler, /renderSpecTable\(\)/, 'пересчёт спецификации');
  assert.match(handler, /markConstructiveDirty\(\)/, 'пометка о несохранённых правках');
  // Настройка общая — напоминаем сохранить конструктив
  assert.match(handler, /сохранить конструктив/, 'напоминание о сохранении');
});

test('интерфейс: подсказки про вынос приставных профилей нет', () => {
  const body = APP.slice(APP.indexOf('function renderConstructiveGrid('));
  // Раньше под галочкой печаталось «Приставных профилей: N. Вынос: ...»
  assert.doesNotMatch(body, /Приставных профилей/, 'счётчик убран');
  assert.doesNotMatch(body, /Вынос:/, 'величина выноса убрана');
});

test('интерфейс: настройка сохраняется вместе с конструктивом', () => {
  assert.match(APP, /\.\.\.sizeOptions\(\)/, 'уходит в values при сохранении');
  // Набор настроек разбирается по состояниям движка в applyConstructiveValues:
  // так их применяют и загрузка системы, и эскиз позиции заказа.
  const apply = APP.slice(APP.indexOf('function applyConstructiveValues('));
  assert.match(apply.slice(0, 1200), /setSizeOptions\(size\)/, 'применяется к движку');
  const load = APP.slice(APP.indexOf('async function loadConstructive('));
  assert.match(load.slice(0, 900), /applyConstructiveValues\(data\.values/, 'читается при загрузке');
});

test('интерфейс: сброс конструктива возвращает галочку', () => {
  const handler = APP.slice(APP.indexOf('#btn-constructive-reset'));
  assert.match(handler.slice(0, 400), /resetSizeOptions\(\)/, 'сброс опции');
});

test('интерфейс: стиль галочки задан', () => {
  assert.match(CSS, /\.constructive-check/, 'класс галочки');
  assert.match(CSS, /\.constructive-check input/, 'стиль самого чекбокса');
});

// ─── Подпись над холстом ───

test('подпись: габарит в подписи учитывает доборы', () => {
  const fn = APP.slice(APP.indexOf('function productOuter('));
  assert.ok(fn, 'productOuter найдена');
  assert.match(fn.slice(0, 900), /sizeOptions\(\)\.attachInSize/, 'читает глобальную опцию');
  assert.match(fn.slice(0, 900), /attachmentsBounds/, 'считает по приставным профилям');
  // Без опции — габарит рамы
  assert.match(fn.slice(0, 900), /Math\.round\(schema\.width\)/, 'габарит рамы');
});

test('подпись: надпись строится от габарита изделия', () => {
  const fn = APP.slice(APP.indexOf('function updateCanvasCaption('));
  assert.ok(fn, 'updateCanvasCaption найдена');
  // Раньше здесь стоял Math.round(schema.width) — подпись не знала о доборах
  assert.match(fn.slice(0, 800), /productOuter\(schema\)/, 'берёт габарит из productOuter');
  assert.doesNotMatch(fn.slice(0, 800), /Math\.round\(schema\.width\)/,
    'не считает габарит напрямую от рамы');
});

test('подпись: галочка обновляет надпись над холстом', () => {
  const body = APP.slice(APP.indexOf('function renderConstructiveGrid('));
  const handler = body.slice(body.indexOf('check.addEventListener'));
  assert.match(handler, /updateCanvasCaption\(\)/, 'подпись перерисована');
});
