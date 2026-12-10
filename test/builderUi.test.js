// Конструктор: панель инструментов, вёрстка, артикулы, хотзоны, подсказки.
//
// Проверяем четыре правки одного захода:
//   1. подсказки показывают удельную массу заполнения, массу створки и
//      название установленной фурнитуры;
//   2. хотзоны профилей считаются по тем же прямоугольникам, что и отрисовка,
//      поэтому меняются вместе с соединением углов;
//   3. инструменты переехали в верхнюю панель, лишние кнопки убраны;
//   4. конструктор занимает всё окно, правая панель шире, в спецификации
//      появился столбец артикулов.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const appSrc = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const htmlSrc = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const cssSrc = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const renderSrc = readFileSync(new URL('../public/schemaRender.js', import.meta.url), 'utf8');

// ─── 1. Подсказки ────────────────────────────────────────────────────

test('подсказки: удельная масса заполнения берётся из карточки материала', () => {
  assert.match(appSrc, /function glazingUnitWeight\(mat\)/, 'есть чтение характеристики');
  assert.match(appSrc, /mat\?\.ves_zapolneniya/, 'характеристика «Вес заполнения»');
  assert.match(appSrc, /\['Удельная масса', unit == null \? 'не задана в карточке'/, 'строка подсказки');
  // Масса самого заполнения — произведение площади на удельную массу
  assert.match(appSrc, /\['Масса заполнения', unit == null \? '—' : numText\(areaM2 \* unit\) \+ ' кг'\]/);
});

test('подсказки: масса створки читается из расчёта, а не считается заново', () => {
  assert.match(appSrc, /function sashWeightOf\(cnstr\)/, 'есть поиск массы по контуру');
  // Форма meta зависит от числа створок: у одиночной это объект, у слитой
  // строки — {panels: [...]}. Оба вида обязаны читаться.
  assert.match(appSrc, /Array\.isArray\(line\.meta\.panels\) \? line\.meta\.panels : \[line\.meta\]/,
    'одиночная и слитая строки читаются одинаково');
  assert.match(appSrc, /startsWith\(prefix\)/, 'панель ищется по номеру контура');
});

test('подсказки: название установленной фурнитуры', () => {
  assert.match(appSrc, /function sashFurnitureOf\(sch, cnstr\)/);
  assert.match(appSrc, /effectiveFurn\(sch, cnstr\)/, 'берём действующую фурнитуру контура');
  assert.match(appSrc, /furnPresetName\(ref\)/, 'подпись пресета, а не UUID');
  assert.match(appSrc, /\['Фурнитура', furn \? furn\.name : 'Без фурнитуры'\]/);
});

test('подсказки: масса и фурнитура есть и на профиле створки, и на заполнении', () => {
  assert.match(appSrc, /function sashInfoRows\(sch, cnstr\)/, 'общий набор строк');
  // Профиль створки
  assert.match(appSrc, /const extra = p\.elm_type === 'Створка' \? sashInfoRows\(sch, p\.cnstr\) : \[\]/);
  // Заполнение: только если полость принадлежит створке
  assert.match(appSrc, /owner\.kind === KIND_SASH \? sashInfoRows\(sch, g\.cnstr\) : \[\]/);
});

test('подсказки: без фурнитуры масса не выдумывается', () => {
  // Вес считает сервер и только для подбора комплекта. Без фурнитуры строки
  // расчёта нет — подсказка объясняет причину, а не подставляет число.
  assert.match(appSrc, /'не считается без фурнитуры'/);
});

// ─── 2. Хотзоны ──────────────────────────────────────────────────────

test('хотзоны: прямоугольники деталей считает одна функция для чертежа и выбора', () => {
  assert.match(renderSrc, /export function ringRects\(r, pw, joint, _cutByCorner = true\)/,
    'ringRects экспортирована');
  assert.match(renderSrc, /const rects = ringRects\(r, pw, joint\)/,
    'отрисовка кольца берёт их же');
  assert.match(appSrc, /import \{ drawSchema, hitContour, ringRects \}/, 'app.js импортирует');
  assert.match(appSrc, /const frameRects = ringRects\(\{ x1: 0, y1: 0, x2: W, y2: H \}/,
    'хотзоны рамы');
  assert.match(appSrc, /const sashRects = ringRects\(\{ x1: leaf\.x1, y1: leaf\.y1, x2: leaf\.x2, y2: leaf\.y2 \}/,
    'хотзоны створки');
});

test('хотзоны: вид соединения и галка обрезки учитываются', () => {
  // Раньше стояли жёсткие полосы по периметру: зона не менялась вместе с
  // картинкой. Теперь в ringRects передаётся состояние конструктива.
  assert.match(appSrc, /co\.cornerJointFrame, co\.cornerCutFrame/, 'рама — своё правило');
  assert.match(appSrc, /co\.cornerJointSash, co\.cornerCutSash/, 'створка — своё');
  assert.ok(!/const frameBoxes = \[/.test(appSrc), 'жёстких полос по периметру больше нет');
});

test('хотзоны: прямоугольник детали — габарит её полигона', () => {
  // Форму детали считает одна функция правила (ringPolysForJoint), а хотзона
  // берёт габарит её полигона. Поэтому зона наведения совпадает с картинкой
  // при любом виде угла: у трапеции на ус габарит полный, у короткой детали
  // прямого угла — укороченный.
  assert.match(renderSrc, /const polys = ringPolysForJoint\(r\.x1, r\.y1, r\.x2, r\.y2, pw, joint, true\)/,
    'вершины из общего правила');
  assert.match(renderSrc, /const box = \(poly\) =>/, 'габарит полигона');
  assert.match(renderSrc, /Лев: box\(polys\.Лев\)/, 'прямоугольник левой детали');
});

// ─── 3. Панель инструментов ──────────────────────────────────────────

test('панель: вертикальной колонки инструментов больше нет', () => {
  assert.ok(!/class="builder-tools"/.test(htmlSrc), 'блок .builder-tools убран из разметки');
  assert.ok(!/data-tool="pan"/.test(htmlSrc), 'инструмент «панорама» убран');
  assert.ok(!/data-tool="zoomfit"/.test(htmlSrc), 'инструмент «вписать в окно» убран');
});

test('панель: инструменты переехали в верхнюю строку', () => {
  const topbar = htmlSrc.slice(htmlSrc.indexOf('builder-topbar'), htmlSrc.indexOf('builder-main'));
  assert.match(topbar, /data-tool="select"/, 'выделение в верхней панели');
  assert.match(topbar, /data-tool="pen"/, 'перо в верхней панели');
  assert.match(topbar, /class="tb-btn tool-btn active"/, 'кнопка инструмента — того же вида');
});

test('панель: убраны дублирующие кнопки', () => {
  for (const id of ['tb-save', 'tb-calc', 'tb-blank', 'tb-spec', 'btn-zoom-fit']) {
    assert.ok(!htmlSrc.includes(`id="${id}"`), `кнопки ${id} нет в разметке`);
  }
  // Панорама была отдельным инструментом — её тоже нет
  assert.ok(!htmlSrc.includes('data-tool="pan"'), 'панорамы нет');
});

test('панель: рабочие кнопки остались', () => {
  for (const id of ['tb-undo', 'tb-redo', 'tb-mirror', 'tb-close', 'tb-add-item']) {
    assert.ok(htmlSrc.includes(`id="${id}"`), `кнопка ${id} на месте`);
  }
  // Обработчики для убранных кнопок тоже убраны, иначе они висели бы вхолостую
  assert.ok(!/\$\('#tb-calc'\)/.test(appSrc), 'обработчик «Рассчитать» убран');
  assert.ok(!/\$\('#tb-blank'\)/.test(appSrc), 'обработчик пустого шаблона убран');
  assert.ok(!/\$\('#tb-spec'\)/.test(appSrc), 'обработчик спецификации убран');
  assert.ok(!/btn-zoom-fit/.test(appSrc), 'кнопки масштаба нет в коде');
});

test('панель: вписать в окно осталось функцией', () => {
  // Кнопку убрали, но действие нужно после загрузки изделия и смены размера.
  assert.match(appSrc, /function zoomFit\(\)/);
  assert.ok(!/\$\('#btn-zoom-fit'\)\?\.click\(\)/.test(appSrc), 'кликов по убранной кнопке нет');
  assert.match(appSrc, /^\s+zoomFit\(\);$/m, 'вызывается напрямую');
});

// ─── 4. Вёрстка и артикулы ───────────────────────────────────────────

test('вёрстка: конструктор разворачивается на всё окно', () => {
  assert.match(cssSrc, /main\.builder-full \{/, 'класс разворота');
  assert.match(cssSrc, /max-width: none/, 'ограничение ширины снято');
  assert.match(appSrc, /classList\.toggle\('builder-full', name === 'builder'\)/,
    'класс ставится на вкладке конструктора');
  // Остальные вкладки остаются в полях — им нужна ограниченная ширина
  assert.match(cssSrc, /main \{ padding: 18px 20px 60px; max-width: 1560px/, 'базовые поля целы');
});

test('вёрстка: правая панель шире, первой колонки инструментов нет', () => {
  assert.match(cssSrc, /grid-template-columns: minmax\(0, 1fr\) 480px/);
  assert.ok(!/grid-template-columns: 44px minmax\(280px, 1fr\) 340px/.test(cssSrc),
    'прежняя сетка с колонкой инструментов убрана');
});

test('вёрстка: узкие экраны без колонки инструментов', () => {
  assert.match(cssSrc, /@media \(max-width: 1100px\) \{\s*\.builder-main \{ grid-template-columns: minmax\(180px, 1fr\) 380px; \}/);
  assert.match(cssSrc, /@media \(max-width: 900px\) \{\s*\.builder-main \{ grid-template-columns: 1fr; \}/);
});

test('спецификация: столбец артикула поставщика, без кода', () => {
  const at = appSrc.indexOf('function renderSpecLines');
  assert.ok(at > 0);
  const body = appSrc.slice(at, at + 2200);
  // В узкой панели конструктора остаётся один столбец — артикул поставщика.
  // Код тут не нужен: он есть в карточке материала и в базе материалов.
  assert.match(body, /el\('th', \{ class: 'art' \}, 'Артикул поставщика'\)/, 'заголовок столбца');
  assert.doesNotMatch(body, /el\('th', \{ class: 'art' \}, 'Код'\)/, 'столбца кода нет');
  assert.match(body, /l\.articleSupplier/, 'значение из строки спецификации');
  assert.match(body, /'—'/, 'пустой артикул не оставляет пустую ячейку');
  // Стиль: узкая колонка, длинный артикул обрезается, полный — в title
  assert.match(cssSrc, /table\.spec th\.art,/);
  assert.match(cssSrc, /text-overflow: ellipsis/);
});

test('спецификация: колонка не ломает узкую панель', () => {
  // Значения артикула не переносятся: артикул читают целиком, перенос делал
  // бы строку выше. Перенос разрешён только шапке — «Артикул поставщика»
  // длиннее самих значений.
  const at = cssSrc.indexOf('table.spec th.art,');
  const block = cssSrc.slice(at, at + 400);
  assert.match(block, /white-space: nowrap/);
  assert.match(block, /width: 1%/);
});

// ─── 5. Контекстное меню: пиктограммы ────────────────────────────────
//
// Меню холста раньше было списком текстовых подписей. Теперь у каждого
// пункта своя предметная пиктограмма в стиле чертежа, подпись стоит рядом.
// При наведении иконка и подпись красятся, фон подсвечивается, жирности нет.

// Достать запись иконки как объект: { g, remove }.
//   g      — геометрия (конкатенация строк: длинную разметку делят на части),
//   remove — иконка удаления: тот же рисунок бледно-красным контуром.
function menuEntry(block, key) {
  const forms = [`'${key}':`, `"${key}":`, `${key}:`];
  const start = forms.map((f) => block.indexOf(f)).find((i) => i >= 0);
  assert.ok(start !== undefined, `иконка «${key}» найдена`);
  const rest = block.slice(start);
  // Следующий ключ набора — строка вида `  name:` или `  'name':`
  const next = /\n {2}(?:'[a-z0-9-]+'|[a-z][a-zA-Z0-9-]*):/.exec(rest.slice(1));
  const expr = next ? rest.slice(0, next.index + 1) : rest;
  const gi = expr.indexOf('g:');
  assert.ok(gi >= 0, key + ': геометрия описана');
  return {
    g: [...expr.slice(gi).matchAll(/'([^']*)'/g)].map((m) => m[1]).join(''),
    remove: /remove:\s*true/.test(expr),
  };
}

function iconGeometry(block, key) {
  return menuEntry(block, key).g;
}

function menuIconBlock() {
  const at = appSrc.indexOf('const MENU_ICON_PATHS = {');
  assert.ok(at > 0, 'набор пиктограмм объявлен');
  return appSrc.slice(at, appSrc.indexOf('const ICON_PATHS = {'));
}

test('меню: у каждого пункта своя пиктограмма', () => {
  const block = menuIconBlock();
  const expected = [
    'sash-add', 'sash-remove', 'furniture', 'direction', 'handle', 'glazing',
    'spec', 'dobor-add', 'dobor-remove', 'erker-add', 'erker-remove',
    'connector-add', 'connector-remove', 'hide', 'show', 'align-h', 'align-v',
    'trash', 'none',
  ];
  for (const name of expected) {
    assert.match(block, new RegExp(`['"]?${name}['"]?\\s*:`), `пиктограмма «${name}» описана`);
    assert.ok(iconGeometry(block, name).length > 0, `${name}: геометрия не пуста`);
  }
});

test('меню: пиктограммы на сетке 32×32', () => {
  // Рисунки взяты из готового набора CAD-иконок: сетка 32×32, на экране
  // 30 px, штрих 1.5. Контур без заливки, поэтому иконка красится цветом
  // кнопки.
  const drawAt = appSrc.indexOf('function showContextMenu');
  const drawBody = appSrc.slice(drawAt, drawAt + 14000);
  assert.match(drawBody, /viewBox="0 0 32 32"/, 'сетка 32×32');
  assert.match(drawBody, /width="30" height="30"/, 'на экране 30 px');
  assert.match(drawBody, /fill="none"/, 'контур без заливки');
  assert.match(drawBody, /stroke="currentColor"/, 'штрих наследует цвет кнопки');
  assert.match(drawBody, /stroke-width="1\.5"/, 'толщина контура');

  assert.doesNotMatch(menuIconBlock(), /fill=/, 'в геометрии нет заливок атрибутом');
});

test('меню: слои окрашены по смыслу', () => {
  const block = menuIconBlock();
  // Внутренние линии деталей темнее контура
  assert.match(block, /class="mk-dim"/, 'внутренние линии');
  // Стрелки выравнивания — зелёные
  assert.match(block, /class="mk-green"/, 'стрелки выравнивания');
  // Механизм фурнитуры — жёлтый
  assert.match(block, /class="mk-yellow"/, 'механизм фурнитуры');
  // Направление открывания — красное
  assert.match(block, /class="mk-red/, 'направление открывания');
  // Приставные профили — оранжевые
  assert.match(block, /class="mk-orange/, 'приставные профили');
  // Пунктир
  assert.match(block, /mk-dash/, 'пунктир');

  // Стили заданы и заданы цветом через color — так слой перекрашивается
  // одним правилом, не трогая геометрию.
  for (const cls of ['mk-dim', 'mk-green', 'mk-yellow', 'mk-red', 'mk-orange']) {
    assert.match(cssSrc, new RegExp(`\\.canvas-menu \\.${cls}[^\\{]*\\{[^}]*color: #[0-9a-f]{6}`),
      `стиль .${cls} задан цветом`);
  }
});

test('меню: удаление — тот же рисунок бледно-красным контуром', () => {
  const block = menuIconBlock();
  // Требование: иконки удаления — те же, только с бледно-красным контуром.
  // Отдельных «минусов» и корзин для приставных профилей больше нет.
  for (const [add, rem] of [
    ['sash-add', 'sash-remove'],
    ['dobor-add', 'dobor-remove'],
    ['erker-add', 'erker-remove'],
    ['connector-add', 'connector-remove'],
  ]) {
    assert.equal(menuEntry(block, rem).g, menuEntry(block, add).g, `${rem}: рисунок как у ${add}`);
    assert.equal(menuEntry(block, add).remove, false, `${add}: не помечен как удаление`);
    assert.equal(menuEntry(block, rem).remove, true, `${rem}: помечен как удаление`);
  }
  // Корзина — тоже действие удаления
  assert.equal(menuEntry(block, 'trash').remove, true, 'корзина бледно-красная');

  // Флаг ставит класс, а класс перекрывает цвет всех слоёв сразу
  const drawAt = appSrc.indexOf('function showContextMenu');
  assert.match(appSrc.slice(drawAt, drawAt + 14000), /class="mk-remove-mode"/, 'класс режима удаления');
  assert.match(cssSrc, /\.menu-ico svg\.mk-remove-mode \*/,
    'цвет перекрывается у всех слоёв');
  const css = cssSrc.slice(cssSrc.indexOf('svg.mk-remove-mode'));
  assert.match(css.slice(0, 300), /color: #c98b8b/, 'бледно-красный контур');
});

test('меню: створка — рама и полотно', () => {
  const g = iconGeometry(menuIconBlock(), 'sash-add');
  // Наружная рама со скруглением и внутренний контур полотна
  assert.match(g, /<rect x="3" y="3" width="26" height="26" rx="1\.5"\/>/, 'наружная рама');
  assert.match(g, /<rect x="7" y="7" width="18" height="18" class="mk-dim"\/>/, 'полотно');
});

test('меню: стеклопакет — двойной контур, пунктир слоя и блики', () => {
  const g = iconGeometry(menuIconBlock(), 'glazing');
  assert.match(g, /<rect x="4" y="4" width="24" height="24" rx="1"\/>/, 'внешний контур стекла');
  assert.match(g, /rx="0\.5" class="mk-dash"/, 'пунктирный слой пакета');
  assert.match(g, /<line /, 'блики на стекле');
});

test('меню: иконки выравнивания смотрят по своей оси', () => {
  const block = menuIconBlock();
  const h = iconGeometry(block, 'align-h');
  const v = iconGeometry(block, 'align-v');

  // «По горизонтали» — два полотна в ряд и горизонтальная стрелка
  assert.match(h, /<line x1="13" y1="16" x2="19" y2="16"/, 'align-h: горизонтальная стрелка');
  // «По вертикали» — два полотна столбиком и вертикальная стрелка
  assert.match(v, /<line x1="16" y1="13" x2="16" y2="19"/, 'align-v: вертикальная стрелка');

  // Полотна: у горизонтального два столбца (два rect с одинаковым y),
  // у вертикального две строки (два rect с одинаковым x)
  const yOf = (d) => [...d.matchAll(/<rect x="[\d.]+" y="([\d.]+)"/g)].map((m) => m[1]);
  const xOf = (d) => [...d.matchAll(/<rect x="([\d.]+)" y="[\d.]+"/g)].map((m) => m[1]);
  assert.equal(new Set(yOf(h)).size, 1, 'align-h: полотна в один ряд');
  assert.equal(new Set(xOf(v)).size, 1, 'align-v: полотна в один столбец');
  assert.equal(yOf(h).length, 2, 'align-h: два полотна');
  assert.equal(xOf(v).length, 2, 'align-v: два полотна');
});

test('меню: эркер — две створки под углом', () => {
  const g = iconGeometry(menuIconBlock(), 'erker-add');
  const polys = [...g.matchAll(/<polygon points="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(polys.length, 2, 'два крыла эркера');
  // Стойка по центру — общая грань крыльев
  assert.match(g, /<line x1="15" y1="6" x2="15" y2="22"/, 'центральная стойка');
  assert.match(g, /class="mk-dim-faint"/, 'линии глубины');
});

test('меню: соединитель — две рамы и сплошная вставка', () => {
  const g = iconGeometry(menuIconBlock(), 'connector-add');
  const rects = [...g.matchAll(/<rect x="(\d+)" y="4"/g)].map((m) => m[1]);
  assert.deepEqual(rects, ['4', '18', '14'], 'две рамы и вставка между ними');
  assert.match(g, /class="mk-orange-fill"/, 'вставка залита');
});

test('меню: фурнитура — два треугольника механизма под прямым углом', () => {
  const g = iconGeometry(menuIconBlock(), 'furniture');
  const tris = [...g.matchAll(/<polyline points="([^"]+)" class="mk-yellow"/g)];
  assert.equal(tris.length, 2, 'поворотный и откидной механизмы');
  // Треугольники смотрят в разные стороны: у одного вершина сверху, у другого снизу
  assert.match(tris[0][1], /^8,7 /, 'первый треугольник от верхнего угла');
  assert.match(tris[1][1], /^8,25 /, 'второй — от нижнего');
  assert.match(g, /class="mk-dim-fill"/, 'точки крепления');
});

test('меню: направление открывания — створка и треугольник поворота', () => {
  const g = iconGeometry(menuIconBlock(), 'direction');
  assert.match(g, /<rect x="5" y="4" width="22" height="24"/, 'створка');
  assert.match(g, /<path d="M24,7 L8,16 L24,25" class="mk-red mk-dash"\/>/, 'пунктирный треугольник');
  assert.match(g, /<polygon points="12,13 8,16 12,19" class="mk-red-fill"\/>/, 'указатель вращения');
});

test('меню: ручка — розетка, ось и Г-образный рычаг', () => {
  const g = iconGeometry(menuIconBlock(), 'handle');
  // Без изображения человеческой руки: розетка на створке, ось и рычаг
  assert.match(g, /<polygon points="8,15 15,11 15,21 8,25"\/>/, 'розетка');
  assert.match(g, /<line x1="11\.5" y1="18" x2="19\.5" y2="13\.5"/, 'ось');
  assert.match(g, /M19\.5,13\.5 L25,10 L25,20 L23\.5,21/, 'рычаг');
  assert.doesNotMatch(g, /рука|hand/i, 'руки в рисунке нет');
});

test('меню: спецификация — лист с отрезанным углом', () => {
  const g = iconGeometry(menuIconBlock(), 'spec');
  assert.match(g, /<polygon points="5,3 21,3 27,9 27,29 5,29"\/>/, 'лист');
  assert.match(g, /<polyline points="21,3 21,9 27,9"\/>/, 'отрезанный угол');
  const lines = (g.match(/<line /g) || []).length;
  assert.equal(lines, 3, 'три строки параметров');
});

test('меню: скрыть — перечёркнутый глаз, показать — тот же глаз без черты', () => {
  const block = menuIconBlock();
  const hide = iconGeometry(block, 'hide');
  const show = iconGeometry(block, 'show');
  const eye = /<path d="M4,16 C8,8 24,8 28,16 C24,24 8,24 4,16 Z"\/>/;
  assert.match(hide, eye, 'контур глаза');
  assert.match(show, eye, 'тот же контур глаза');
  assert.match(hide, /class="mk-red"/, 'перечёркивание красное');
  assert.doesNotMatch(show, /<line /, 'у «показать» черты нет');
});

test('меню: корзина — действие удаления', () => {
  const g = iconGeometry(menuIconBlock(), 'trash');
  assert.match(g, /M6 8h20/, 'крышка');
  assert.match(g, /M9 8l1\.4 19/, 'корпус');
});

/**
 * Границы фигуры по её геометрии.
 *
 * Разбираем команды пути с накоплением текущей точки — иначе относительные
 * h/v/l не учитывались бы, и проверка проходила бы вхолостую: Math.min по
 * пустому массиву даёт Infinity, и сравнение «проходит» на пустом месте.
 * Дуги (a) учитываем по конечной точке — приближать кривую мы не берёмся.
 * null означает, что координат не нашлось вовсе; молча пропускать такую
 * иконку нельзя.
 */
function geometryBounds(d) {
  const xs = [];
  const ys = [];
  let x = 0;
  let y = 0;

  // Сколько чисел съедает одна команда пути. Без этой таблицы парсер читал
  // «s9 6 9 6» как две пары координат и уводил точку в отрицательные x —
  // проверка ругалась на исправные иконки.
  const ARITY = {
    M: 2, L: 2, T: 2,
    H: 1, V: 1,
    C: 6, S: 4, Q: 4,
    A: 7,
  };

  for (const m of d.matchAll(/\sd="([^"]+)"/g)) {
    for (const cmd of m[1].matchAll(/([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/g)) {
      const op = cmd[1].toUpperCase();
      if (op === 'Z') continue;
      // SVG допускает «.7» и «-.7» без ведущего нуля: регулярка с
      // обязательной цифрой перед точкой рвала такие числа на части.
      const nums = (cmd[2].match(/-?(?:\d+\.?\d*|\.\d+)/g) || []).map(Number);
      const step = ARITY[op];
      const rel = cmd[1] === cmd[1].toLowerCase();

      for (let i = 0; i + step - 1 < nums.length; i += step) {
        const group = nums.slice(i, i + step);
        if (op === 'H') { x = rel ? x + group[0] : group[0]; xs.push(x); continue; }
        if (op === 'V') { y = rel ? y + group[0] : group[0]; ys.push(y); continue; }
        // Конечная точка сегмента — последняя пара чисел в группе
        const ex = group[group.length - 2];
        const ey = group[group.length - 1];
        if (rel) { x += ex; y += ey; } else { x = ex; y = ey; }
        xs.push(x);
        ys.push(y);
      }
    }
  }

  // Прямоугольники и круги: край и противоположный край
  for (const m of d.matchAll(/<rect x="(-?[\d.]+)" y="(-?[\d.]+)" width="(-?[\d.]+)" height="(-?[\d.]+)"/g)) {
    xs.push(Number(m[1]), Number(m[1]) + Number(m[3]));
    ys.push(Number(m[2]), Number(m[2]) + Number(m[4]));
  }
  for (const m of d.matchAll(/<circle cx="(-?[\d.]+)" cy="(-?[\d.]+)" r="(-?[\d.]+)"/g)) {
    xs.push(Number(m[1]) - Number(m[3]), Number(m[1]) + Number(m[3]));
    ys.push(Number(m[2]) - Number(m[3]), Number(m[2]) + Number(m[3]));
  }
  // Многоугольники и ломаные: точки через пробел, координаты через запятую
  for (const m of d.matchAll(/<poly(?:gon|line) points="([^"]+)"/g)) {
    for (const pair of m[1].trim().split(/\s+/)) {
      const [px, py] = pair.split(',').map(Number);
      if (Number.isFinite(px)) xs.push(px);
      if (Number.isFinite(py)) ys.push(py);
    }
  }
  // Отрезки: обе конечные точки
  for (const m of d.matchAll(/<line x1="(-?[\d.]+)" y1="(-?[\d.]+)" x2="(-?[\d.]+)" y2="(-?[\d.]+)"/g)) {
    xs.push(Number(m[1]), Number(m[3]));
    ys.push(Number(m[2]), Number(m[4]));
  }

  if (!xs.length || !ys.length) return null;
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

test('меню: все пиктограммы помещаются в сетку', () => {
  // Иконка, вылезшая за viewBox, обрезается краем svg.
  const block = menuIconBlock();
  const names = [...block.matchAll(/(?:'([a-z0-9-]+)'|([a-z][a-zA-Z0-9-]*)):\s*\{/g)]
    .map((m) => m[1] || m[2]);
  assert.ok(names.length >= 19, 'набор прочитан: ' + names.length + ' иконок');

  for (const name of names) {
    const box = geometryBounds(iconGeometry(block, name));
    assert.ok(box, name + ': геометрия прочитана');
    // Зазор 0.75 единицы: штрих 1.5 рисуется вокруг линии, и вплотную к краю
    // он срезался бы половиной.
    assert.ok(box.minX >= -0.75, name + ': левый край не срезан (' + box.minX.toFixed(1) + ')');
    assert.ok(box.minY >= -0.75, name + ': верхний край не срезан (' + box.minY.toFixed(1) + ')');
    assert.ok(box.maxX <= 32.75, name + ': правый край не срезан (' + box.maxX.toFixed(1) + ')');
    assert.ok(box.maxY <= 32.75, name + ': нижний край не срезан (' + box.maxY.toFixed(1) + ')');
  }
});

test('меню: пункт называется «Установить ручку»', () => {
  const at = appSrc.indexOf('function showContextMenu');
  const body = appSrc.slice(at, at + 14000);
  // Как соседний «Установить фурнитуру»: действие ставит деталь.
  assert.match(body, /'Установить ручку'/, 'подпись пункта');
  assert.doesNotMatch(body, /'Выбрать ручку'/, 'старая подпись убрана');
});

test('меню: подпись стоит рядом с пиктограммой', () => {
  const at = appSrc.indexOf('function showContextMenu');
  const body = appSrc.slice(at, at + 14000);
  // Иконка и подпись — соседние узлы одного пункта
  assert.match(body, /b\.append\(ico\)/, 'иконка в кнопке');
  assert.match(body, /class: 'menu-label'/, 'подпись отдельным узлом');
  assert.match(body, /menu-ico/, 'класс иконки');
});

test('меню: при наведении иконка цветнеет, подпись подсвечивается', () => {
  const at = cssSrc.indexOf('.canvas-menu {');
  assert.ok(at > 0);
  const block = cssSrc.slice(at, at + 6000);

  // По умолчанию иконка серо-чёрная
  assert.match(block, /\.canvas-menu \.menu-ico\s*\{[^}]*color: #8a95a5/, 'иконка по умолчанию серая');
  // Наведение: акцентный цвет иконки
  assert.match(block, /\.canvas-menu button:hover:not\(:disabled\) \.menu-ico \{ color: var\(--accent\); \}/,
    'иконка красится в акцент');
  // Наведение: подпись тоже становится акцентной
  assert.match(block, /\.canvas-menu button:hover:not\(:disabled\) \.menu-label \{ color: var\(--accent\); \}/,
    'подпись красится в акцент');
  // Насыщенность подписи не меняется: жирного текста нет ни тенью, ни весом
  assert.doesNotMatch(block, /text-shadow/, 'жирность через тень убрана');
  assert.doesNotMatch(block, /\.canvas-menu button:hover[^{]*\{[^}]*font-weight/,
    'вес шрифта при наведении не меняется');
  // Наведение: фон строки подсвечен
  assert.match(block, /\.canvas-menu button:hover:not\(:disabled\) \{ background: #eef3fb; \}/,
    'фон пункта подсвечивается');
  // Смысловые слои при наведении тоже цветнеют, иначе иконка осталась бы
  // разноцветной и спорила с акцентной подписью
  assert.match(block, /button:hover:not\(:disabled\) \.mk-dim,/, 'слои перекрашиваются');
});

test('меню: у удаления добора, эркера и соединителя свой рисунок', () => {
  const at = appSrc.indexOf('function showContextMenu');
  const body = appSrc.slice(at, at + 14000);
  // Пункт удаления берёт иконку по виду приставного профиля, а не общую
  // корзину: на чертеже видно, какую именно деталь убираем.
  assert.match(body, /dobor: 'dobor-remove'/, 'добор');
  assert.match(body, /erker: 'erker-remove'/, 'эркер');
  assert.match(body, /connector: 'connector-remove'/, 'соединитель');
  assert.match(body, /\?\? 'trash'/, 'запасной вариант — корзина');

  // Импост по-прежнему корзиной
  assert.match(body, /removeImpost\(imp\), 'trash'/, 'удаление импоста');
});

test('меню: иконка выросла, но шаг строк прежний', () => {
  const at = cssSrc.indexOf('.canvas-menu button {');
  assert.ok(at > 0);
  const block = cssSrc.slice(at, at + 1200);

  // Требование: иконки крупнее, межстрочное расстояние не растёт. Высота
  // строки складывается из вертикального отступа и высоты иконки, поэтому
  // при иконке 30 px отступ уменьшен до 4 px: 4 + 30 + 4 = 38 px.
  const pad = /\.canvas-menu button \{[^}]*padding: (\d+)px/.exec(block);
  assert.ok(pad, 'отступ пункта задан');
  const ico = /\.canvas-menu \.menu-ico \{[^}]*width: (\d+)px/.exec(block);
  assert.ok(ico, 'размер иконки задан');

  assert.equal(Number(ico[1]), 30, 'иконка 30 px');
  assert.equal(Number(pad[1]), 4, 'вертикальный отступ 4 px');
  const rowHeight = Number(pad[1]) * 2 + Number(ico[1]);
  assert.equal(rowHeight, 38, 'высота строки осталась 38 px');

  // Иконка не должна наезжать на подпись: зазор задан в пункте
  assert.match(block, /gap: 9px/, 'зазор между иконкой и подписью');
});
