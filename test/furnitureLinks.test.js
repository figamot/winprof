/**
 * Ссылки между пресетом и набором фурнитуры.
 *
 * Пресет и набор — разные узлы одного каталога: конструктор ставит на створку
 * пресет, а состав берётся из набора, на который пресет ссылается. Чтобы связь
 * просматривалась, имена в обоих направлениях должны быть ссылками:
 *
 *   пресет → его набор          (пункт «Текущий набор»)
 *   набор  → пресеты, что на него ссылаются
 *   панель спецификации створки → набор
 *
 * Проверяем исходник клиента: ссылки строятся помощником furnLink, а не
 * голым текстом. Это дешёвая, но надёжная проверка — если кто-то вернёт
 * обычный span, тест упадёт.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { furnOpening } from '../src/app/server.js';

const ROOT = join(import.meta.dirname, '..');
const APP = readFileSync(join(ROOT, 'public/app.js'), 'utf8');
const CSS = readFileSync(join(ROOT, 'public/style.css'), 'utf8');

/** Тело функции по её началу — до следующей функции того же уровня. */
function bodyOf(src, marker) {
  const i = src.indexOf(marker);
  if (i < 0) return null;
  // Ищем следующий "\nfunction " или "\nasync function " после маркера
  const rest = src.slice(i + marker.length);
  const m = /\n(?:async\s+)?function\s/.exec(rest);
  return m ? src.slice(i, i + marker.length + m.index) : src.slice(i);
}

// ─── Помощник ссылки ──────────────────────────────────────────────────

test('ссылки: помощник furnLink строит ссылку, а не текст', () => {
  const body = bodyOf(APP, 'function furnLink(');
  assert.ok(body, 'furnLink объявлена');

  assert.match(body, /el\('a'/, 'создаётся элемент a');
  assert.match(body, /class: 'furn-link/, 'класс ссылки');
  assert.match(body, /preventDefault/, 'переход по href отменяется');
  assert.match(body, /loadFurnDetail/, 'клик открывает состав узла');
});

test('ссылки: furnLink принимает ref и подпись', () => {
  const body = bodyOf(APP, 'function furnLink(');
  assert.match(body, /name/, 'подпись передаётся');
  assert.match(body, /ref/, 'ref передаётся');
  assert.match(body, /title/, 'есть подсказка при наведении');
});

// ─── Пресет → набор ───────────────────────────────────────────────────

test('ссылки: в пресете текущий набор — ссылка', () => {
  const body = bodyOf(APP, 'function renderFurnDetail(');
  assert.ok(body, 'renderFurnDetail найдена');

  assert.match(body, /Текущий набор/, 'есть пункт «Текущий набор»');
  assert.match(body, /furnLink\(/, 'набор выводится ссылкой');
  assert.match(body, /set\.furn_set_ref/, 'ссылка ведёт на набор пресета');
});

test('ссылки: подпись набора в пресете содержит число деталей', () => {
  const body = bodyOf(APP, 'function renderFurnDetail(');
  assert.match(body, /rows_count/, 'в подписи число деталей');
});

// ─── Набор → пресеты ──────────────────────────────────────────────────

test('ссылки: в наборе пресеты — ссылки, а не список текстом', () => {
  const body = bodyOf(APP, 'function renderFurnDetail(');
  assert.match(body, /Используется в пресетах/, 'есть строка про пресеты');
  assert.match(body, /usage\.append\(furnLink\(/, 'каждый пресет выводится ссылкой');
  // Старый вариант склеивал имена в строку — так ссылок не сделать
  assert.doesNotMatch(body, /d\.presets\.map\(\(p\) => p\.name\)\.join/,
    'имена больше не склеиваются в одну строку');
});

test('ссылки: ссылки на пресеты ведут на их ref', () => {
  const body = bodyOf(APP, 'function renderFurnDetail(');
  assert.match(body, /furnLink\(p\.name, p\.ref/, 'ref пресета передаётся в ссылку');
});

// ─── Панель спецификации в конструкторе → набор ───────────────────────

test('ссылки: в панели спецификации фурнитуры набор — ссылка', () => {
  const body = bodyOf(APP, 'async function renderFurnSpecPanel(');
  assert.ok(body, 'renderFurnSpecPanel найдена');

  assert.match(body, /'Набор'/, 'есть строка «Набор»');
  assert.match(body, /openFurnSetInCatalog/, 'клик переходит в каталог');
  assert.match(body, /data\.setRef/, 'переход использует ref из предпросмотра');
});

test('ссылки: переход открывает именно фурнитуру, а не материалы', () => {
  const body = bodyOf(APP, 'async function openFurnSetInCatalog(');
  assert.ok(body, 'openFurnSetInCatalog объявлена');

  assert.match(body, /switchTab\('catalog'\)/, 'открывается раздел «Материалы»');
  assert.match(body, /switchMatTab\('furn'\)/, 'внутри — вкладка «Фурнитура»');
  assert.match(body, /loadFurnDetail\(ref\)/, 'открывается нужный набор');

  // initMaterialsTab() асинхронно переключает вкладку на «Материалы» и могла
  // бы перебить переход — поэтому её метаданные дожидаются заранее.
  assert.match(body, /await loadMatMeta\(\)/, 'метаданные дождались до переключения');
});

test('ссылки: если ref нет, панель показывает имя текстом', () => {
  const body = bodyOf(APP, 'async function renderFurnSpecPanel(');
  // Ветка без setRef: старая схема или ответ без набора
  assert.match(body, /data\.setRef\s*\n?\s*\?/, 'есть проверка наличия ref');
});

// ─── Список слева ─────────────────────────────────────────────────────

test('ссылки: после перехода список прокручивается к активному узлу', () => {
  const body = bodyOf(APP, 'async function loadFurnDetail(');
  assert.match(body, /scrollIntoView/, 'активный узел показывается в списке');
});

test('ссылки: параллельные загрузки каталога не дублируются', () => {
  // Вкладка «Фурнитура» и переход по ссылке вызывают loadFurnNodes; без
  // защиты два запроса гоняли бы друг друга и список мигал.
  assert.match(APP, /furnNodesInFlight/, 'есть защита от параллельной загрузки');
  const body = bodyOf(APP, 'async function loadFurnNodes(');
  assert.match(body, /if \(furnNodesInFlight\) return furnNodesInFlight/,
    'повторный вызов переиспользует идущую загрузку');
});

// ─── Оформление ───────────────────────────────────────────────────────

test('ссылки: у ссылки есть стиль и подчёркивание', () => {
  const i = CSS.indexOf('.furn-link');
  assert.ok(i >= 0, 'стиль .furn-link объявлен');
  const block = CSS.slice(i, CSS.indexOf('}', i) + 1);
  assert.match(block, /color:/, 'цвет задан');
  assert.match(block, /text-decoration:\s*underline/, 'подчёркнута — видно, что кликабельна');
  assert.match(block, /cursor:\s*pointer/, 'курсор-рука');
});

test('ссылки: у ссылки есть видимый фокус с клавиатуры', () => {
  assert.match(CSS, /\.furn-link:focus-visible/, 'фокус с клавиатуры виден');
});

test('ссылки: ссылка не ломает вёрстку строки свойств', () => {
  // Ссылка живёт внутри .prop-row — рядом с подписью поля
  const body = bodyOf(APP, 'async function renderFurnSpecPanel(');
  assert.match(body, /prop-row/, 'ссылка внутри строки свойств');
  assert.match(body, /prop-key/, 'подпись поля на месте');
});

// ─── Строки состава: наборы и материалы ───────────────────────────────

test('состав: furnRowName выбирает набор или материал', () => {
  const body = bodyOf(APP, 'function furnRowName(');
  assert.ok(body, 'furnRowName объявлена');

  assert.match(body, /r\.nested/, 'сначала проверяется вложенный набор');
  assert.match(body, /r\.item/, 'затем материал');
  assert.match(body, /furnLink\(/, 'набор — ссылка на состав');
  assert.match(body, /materialLink\(/, 'материал — ссылка на карточку');
});

test('состав: вложенный набор показывается с числом деталей', () => {
  const body = bodyOf(APP, 'function furnRowName(');
  assert.match(body, /rowsCount/, 'в подписи число деталей вложенного набора');
});

test('состав: материал без id показывается текстом, без битой ссылки', () => {
  const body = bodyOf(APP, 'function furnRowName(');
  assert.match(body, /item\.id\s*\n?\s*\?/, 'ссылка только при наличии id');
});

test('состав: таблица использует furnRowName для ячейки детали', () => {
  const body = bodyOf(APP, 'function renderFurnDetail(');
  assert.match(body, /furnRowName\(r\)/, 'ячейка детали строится помощником');
  // Старый вариант выводил имя голым текстом
  assert.doesNotMatch(body, /el\('td', \{\}, name, code \?/, 'имя больше не выводится текстом');
});

test('состав: ссылка на карточку материала открывает форму материала', () => {
  const body = bodyOf(APP, 'async function openItemCard(');
  assert.ok(body, 'openItemCard объявлена');

  assert.match(body, /api\('\/api\/materials\/items\//, 'материал запрашивается по id');
  assert.match(body, /switchTab\('catalog'\)/, 'открывается раздел «Материалы»');
  assert.match(body, /switchMatTab\('items'\)/, 'внутри — вкладка «Материалы»');
  assert.match(body, /openItemForm\(data\.item\)/, 'открывается карточка материала');
});

test('состав: материал запрашивается точечно, а не полным списком', () => {
  const body = bodyOf(APP, 'async function openItemCard(');
  // Полный список весит больше мегабайта — ради одной карточки его не грузим
  assert.match(body, /\/api\/materials\/items\//, 'точечный запрос по id');
  assert.doesNotMatch(body, /api\('\/api\/materials\/items'\s*\)/, 'полный список не запрашивается');
});

test('состав: в спецификации конструктора детали тоже ссылки', () => {
  const body = bodyOf(APP, 'async function renderFurnSpecPanel(');
  assert.match(body, /materialLink\(name, l\.itemId/, 'строка спецификации — ссылка на материал');
});

test('состав: у materialLink есть подсказка и обработчик', () => {
  const body = bodyOf(APP, 'function materialLink(');
  assert.ok(body, 'materialLink объявлена');
  assert.match(body, /openItemCard\(itemId\)/, 'клик открывает карточку');
  assert.match(body, /preventDefault/, 'переход по href отменяется');
  assert.match(body, /furn-link/, 'тот же класс оформления');
});

// ─── Предупреждение «нигде не используется» ───────────────────────────

test('предупреждение: показывается только когда набор нигде не используется', () => {
  const body = bodyOf(APP, 'function renderFurnDetail(');
  assert.ok(body, 'renderFurnDetail найдена');

  // Условие учитывает ОБА способа попасть в расчёт
  assert.match(body, /!d\.presets\.length && !usedInSets\.length/,
    'предупреждение только при отсутствии и пресетов, и родителей');
});

test('предупреждение: у вложенного набора выводится «Входит в наборы»', () => {
  const body = bodyOf(APP, 'function renderFurnDetail(');
  assert.match(body, /Входит в наборы/, 'есть строка про родительские наборы');
  assert.match(body, /d\.usedInSets/, 'используется поле с родителями');
});

test('предупреждение: родительские наборы — ссылки', () => {
  const body = bodyOf(APP, 'function renderFurnDetail(');
  const i = body.indexOf('Входит в наборы');
  assert.ok(i > 0);
  const chunk = body.slice(i, i + 600);
  assert.match(chunk, /furnLink\(/, 'родители выводятся ссылками');
});

test('предупреждение: старый безусловный warn убран', () => {
  const body = bodyOf(APP, 'function renderFurnDetail(');
  // Раньше был блок else сразу после пресетов — он ругался на любой
  // набор без пресета, включая вложенные.
  assert.doesNotMatch(body, /\} else \{\s*\n\s*frag\.append\(el\('p', \{ class: 'furn-usage warn' \}/,
    'нет безусловного предупреждения в else');
});

// ─── Места в составе: группировка и правка ────────────────────────────

test('места: состав группируется по местам, а не плоским списком', () => {
  const body = bodyOf(APP, 'function renderFurnDetail(');
  assert.ok(body, 'renderFurnDetail найдена');

  assert.match(body, /byElm/, 'строки раскладываются по местам');
  assert.match(body, /furn-place-row/, 'есть строка-заголовок места');
  assert.match(body, /furn-place-title/, 'номер места виден');
});

test('места: в заголовке видно основную деталь и число деталей', () => {
  const body = bodyOf(APP, 'function renderFurnDetail(');
  assert.match(body, /furn-place-base/, 'основная деталь в заголовке');
  assert.match(body, /furn-place-count/, 'число деталей в месте');
});

test('места: у каждого места есть кнопки «+ деталь» и «Удалить место»', () => {
  const body = bodyOf(APP, 'function renderFurnDetail(');
  assert.match(body, /\+ деталь/, 'кнопка добавления в место');
  assert.match(body, /Удалить место/, 'кнопка удаления места');
  assert.match(body, /removeFurnPlace/, 'удаление вызывает свою функцию');
});

test('места: форма добавления встроена в место, а не отдельно', () => {
  const body = bodyOf(APP, 'function renderFurnDetail(');
  assert.match(body, /furn-place-add/, 'форма показывается под заголовком места');
  assert.match(body, /addFurnRowIntoPlace/, 'добавление идёт в конкретное место');
});

test('места: роль детали в месте видна — основная или спутник', () => {
  const body = bodyOf(APP, 'function renderFurnDetail(');
  assert.match(body, /furn-role/, 'есть колонка роли');
  assert.match(body, /основная/, 'подписана основная деталь');
  // Спутник показывается как +N — номер добавки
  assert.match(body, /\+\$\{r\.dop\}/, 'спутник подписан номером добавки');
});

test('места: создание нового места не спрашивает номер', () => {
  const body = bodyOf(APP, 'function renderFurnDetail(');
  // Поля «Место» с ручным номером больше нет — номер назначает сервер
  assert.doesNotMatch(body, /id: 'furn-new-elm'/, 'нет поля ручного номера места');
  assert.match(body, /Создать место/, 'кнопка называется «Создать место»');
});

test('места: addFurnRow не передаёт elm — это новое место', () => {
  const body = bodyOf(APP, 'async function addFurnRow(');
  assert.ok(body, 'addFurnRow найдена');
  assert.doesNotMatch(body, /elm:/, 'elm не передаётся: номер назначит сервер');
  assert.match(body, /nom_ref/, 'деталь передаётся');
});

test('места: добавление в место передаёт elm, но не dop', () => {
  const body = bodyOf(APP, 'async function addFurnRowIntoPlace(');
  assert.ok(body, 'addFurnRowIntoPlace найдена');
  assert.match(body, /elm: Number\(elm\)/, 'место передаётся');
  assert.doesNotMatch(body, /dop:/, 'добавку назначает сервер — иначе дубль пары');
});

test('места: удаление места спрашивает подтверждение с составом', () => {
  const body = bodyOf(APP, 'async function removeFurnPlace(');
  assert.ok(body, 'removeFurnPlace найдена');
  assert.match(body, /confirm\(/, 'есть подтверждение');
  assert.match(body, /places\//, 'вызывается маршрут удаления места');
  assert.match(body, /rows\.length/, 'в подтверждении число строк');
});

test('места: перенос строки правит и место, и добавку', () => {
  const body = bodyOf(APP, 'function renderFurnDetail(');
  // В режиме правки место и добавка — поля ввода
  assert.match(body, /'data-f': 'elm'/, 'место правится');
  assert.match(body, /'data-f': 'dop'/, 'добавка правится');
});

test('места: в шапке объяснено, что такое место', () => {
  const body = bodyOf(APP, 'function renderFurnDetail(');
  assert.match(body, /узел установки/, 'есть объяснение');
  assert.match(body, /спутник/, 'объяснены спутники');
});

// ─── Ошибки фурнитуры в конструкторе ──────────────────────────────────
//
// Размер и вес створки сверяет сервер: у пресета хранятся допустимые длины
// сторон и предел веса. Клиент показывает готовые сообщения в двух местах —
// индикатор «Есть ошибки» и свойства створки.

test('ошибки: клиент знает коды превышения размера и веса', () => {
  const src = APP;
  assert.match(src, /FURN_ERROR_CODES/, 'есть набор кодов');
  assert.match(src, /'furn_width_exceeded'/, 'превышение ширины');
  assert.match(src, /'furn_height_exceeded'/, 'превышение высоты');
  assert.match(src, /'furn_weight_exceeded'/, 'превышение веса');
  assert.match(src, /'furn_width_too_small'/, 'створка уже минимума');
  assert.match(src, /'furn_height_too_small'/, 'створка ниже минимума');
});

test('ошибки: блок ошибок конструктора показывает причины фурнитуры', () => {
  // Плашку «Есть ошибки» заменили списком причин: по плашке не было видно,
  // что именно сломано. Тексты берём готовые — их формулирует сервер.
  const body = bodyOf(APP, 'function errorMessagesOf(');
  assert.ok(body, 'errorMessagesOf найдена');
  assert.match(body, /furnProblemsOf\(\)/, 'берёт ошибки фурнитуры');
  assert.match(body, /p\.message/, 'показывает сообщение сервера, а не счётчик');

  const ind = bodyOf(APP, 'function updateIndicators(');
  assert.ok(ind, 'updateIndicators найдена');
  assert.match(ind, /errorMessagesOf\(\)/, 'рисует список причин');
  assert.match(ind, /ind-errors-list/, 'список, а не плашка');
});

test('ошибки: свойства створки показывают блок ошибок', () => {
  const body = bodyOf(APP, 'function renderSashProps(');
  assert.ok(body, 'renderSashProps найдена');
  assert.match(body, /furnProblemsOf\(cnstr\)/, 'ошибки именно этой створки');
  assert.match(body, /sash-errors/, 'есть блок для них');
  assert.match(body, /role: 'alert'/, 'блок объявлен как предупреждение');
});

test('ошибки: предупреждения расчёта сохраняются в состоянии', () => {
  const body = bodyOf(APP, 'async function runCalc(');
  assert.ok(body, 'runCalc найдена');
  assert.match(body, /lastSpecWarnings = res\.warnings/, 'сохраняются предупреждения сервера');
  assert.match(body, /updateIndicators\(\)/, 'индикатор обновляется');
});

test('ошибки: свойства створки перерисовываются только при изменении ошибок', () => {
  const body = bodyOf(APP, 'async function runCalc(');
  // Пересчёт идёт на каждое движение — перерисовка сбрасывала бы фокус
  assert.match(body, /furnErrorSignature\(\)/, 'считается отпечаток');
  assert.match(body, /furnErrSig/, 'сравнивается с прошлым');
});

test('ошибки: фильтр по контуру не пускает чужие ошибки', () => {
  const body = bodyOf(APP, 'function furnProblemsOf(');
  assert.ok(body, 'furnProblemsOf найдена');
  assert.match(body, /Number\(p\.cnstr\) === Number\(cnstr\)/, 'сверяется контур');
});

test('ошибки: стиль блока задан', () => {
  assert.match(CSS, /\.sash-errors/, 'есть стиль блока');
  assert.match(CSS, /\.sash-errors[\s\S]{0,200}#fef2f2/, 'фон предупреждения');
});

// ─── Расчёт запускается и для окна, собранного с нуля ─────────────────
//
// Ошибки подбора фурнитуры приходят из расчёта. Если расчёт не запускается,
// ошибок нет вовсе — и пользователь видит «всё хорошо» на недопустимом окне.

test('расчёт: считается окно без готового блока элементов', () => {
  const body = bodyOf(APP, 'async function runCalc(');
  assert.ok(body, 'runCalc найдена');
  // Признак «считать» — конструкции, а не таблица элементов: у окна,
  // собранного с нуля, allElements и coordinates пусты, но окно уже есть.
  assert.match(body, /schema\.constructions/, 'решение по конструкциям');
  assert.doesNotMatch(body, /const els = schema\.allElements \|\| schema\.coordinates/,
    'старая проверка по таблице элементов убрана');
});

test('расчёт: пустой шаблон всё равно считается', () => {
  const body = bodyOf(APP, 'async function runCalc(');
  // Пустой шаблон — это рама, то есть одна конструкция: спецификация на неё
  // должна посчитаться, иначе в конструкторе не будет ни цены, ни ошибок.
  assert.match(body, /hasContours/, 'проверка по числу контуров');
  assert.match(body, /length > 0/, 'считаем при наличии хотя бы одной конструкции');
});

// ─── Размер створки в ошибке: единицы каталога фурнитуры ───────────────
//
// Ошибка «превышена ширина/высота створки» должна называть размер в тех же
// единицах, в которых заданы пределы каталога. Пределы `furn_open_tunes`
// закреплены за проёмом эталонной модели: габарит контура минус 36 мм. Это
// проверено на 580 контурах эталона (створка «Ш1/05» — 882×1133 при габарите
// 918×1169) и держится в `w`/`h` контура.
//
// Раньше сервер брал лист геометрии — физический размер створки по профилям
// НАШЕЙ системы. Другая шкала: створка 500 мм проверялась как 418 мм и не
// проходила по минимуму 420 мм, хотя в единицах каталога она 464 мм. Лист
// к тому же мог выйти шире своего контура (864 при контуре 814).

test('ошибки: сервер берёт размер в единицах каталога, а не лист геометрии', () => {
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  const at = src.indexOf('export function furnOpening');
  const body = src.slice(at, src.indexOf('export function furnOpeningsFromGeometry'));
  assert.match(body, /contour\?\.w/, 'берёт проём контура (`w`)');
  assert.match(body, /contour\?\.h/, 'берёт проём контура (`h`)');
  assert.match(body, /INSET = 18/, 'формула «габарит − 36» осталась запасной');
  // Лист геометрии — только когда габарита нет вовсе
  assert.match(body, /if \(!\(width > 0\) && geoRect/, 'геометрия — последний вариант');
});

test('ошибки: проём не может быть больше контура', () => {
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  const at = src.indexOf('export function furnOpening');
  const body = src.slice(at, src.indexOf('export function furnOpeningsFromGeometry'));
  assert.match(body, /Math\.min\(n, outer\)/, 'ограничен габаритом');
});

test('ошибки: проёмы считаются через общий движок', () => {
  const src = readFileSync(new URL('../src/app/server.js', import.meta.url), 'utf8');
  assert.match(src, /contourOpenings/, 'тот же помощник, что у чертежа');
  const at = src.indexOf('export function furnOpeningsFromGeometry');
  const body = src.slice(at, at + 600);
  assert.match(body, /contourOpenings\(schema\)/, 'делегирует движку');
});

test('ошибки: панель спецификации считает размер так же, как сервер', () => {
  const body = bodyOf(APP, 'function furnOpeningOf(');
  assert.ok(body, 'furnOpeningOf найдена');
  assert.match(body, /contour\?\.w/, 'берёт проём контура');
  assert.match(body, /INSET = 18/, 'запасная формула на месте');
  assert.match(body, /Math\.min\(n, outer\)/, 'ограничен габаритом');
});

// ─── Реальные числа: сверка с эталоном ────────────────────────────────
//
// Контуры взяты из эталонных характеристик «Ш1/05» и «Ш1/07». У них
// `w = x − 36` и `h = y − 36` — это и есть проём, в котором каталог задаёт
// пределы. Лист геометрии нашей системы для тех же контуров даёт другие
// числа, и именно он раньше попадал в сообщение об ошибке.

test('проём: эталонный контур 918×1169 даёт 882×1133', () => {
  const r = furnOpening({ cnstr: 2, x: 918, y: 1169, w: 882, h: 1133 });
  assert.equal(r.width, 882, 'ширина — как в эталоне');
  assert.equal(r.height, 1133, 'высота — как в эталоне');
});

test('проём: створка 500 мм проверяется как 464, а не как 418', () => {
  // Окно 500×2000 из заказа: контур во всю раму, лист геометрии 418×1918.
  // Минимум каталога — 420 мм, поэтому лист давал ложную ошибку «створка
  // слишком узкая», хотя в единицах каталога створка проходит.
  const r = furnOpening({ cnstr: 1, x: 500, y: 2000, w: 464, h: 1964 },
    { w: 418, h: 1918 });
  assert.equal(r.width, 464, 'размер в единицах каталога');
  assert.equal(r.height, 1964, 'высота в единицах каталога');
  assert.ok(r.width >= 420, 'минимум 420 мм соблюдён — ложной ошибки нет');
});

test('проём: не берёт лист, даже если он есть', () => {
  const r = furnOpening({ cnstr: 4, x: 814, y: 2300, w: 778, h: 2264 },
    { w: 864, h: 2218 });
  assert.equal(r.width, 778, 'из контура, а не из листа');
  assert.equal(r.height, 2264, 'из контура');
});

test('проём: лист шире контура не даёт «проём больше габарита»', () => {
  // Лист 864 при контуре 814 — так бывает, когда створка находит на импост.
  const r = furnOpening({ cnstr: 4, x: 814, y: 2300 }, { w: 864, h: 2218 });
  assert.ok(r.width <= 814, `проём ${r.width} не больше габарита 814`);
});

test('проём: без w/h работает формула «габарит − 36»', () => {
  const r = furnOpening({ cnstr: 2, x: 918, y: 1169 });
  assert.equal(r.width, 882, 'габарит − 36 по ширине');
  assert.equal(r.height, 1133, 'габарит − 36 по высоте');
});

test('проём: вырожденный контур не даёт отрицательных чисел', () => {
  const r = furnOpening({ cnstr: 1, x: 0, y: 0 });
  assert.equal(r.width, 0, 'ширина неизвестна');
  assert.equal(r.height, 0, 'высота неизвестна');
  assert.ok(!(r.width < 0) && !(r.height < 0), 'отрицательных нет');
});



// ─── Плашка «Есть ошибки» у позиции заказа ────────────────────────────
//
// Заказ помнит, что окно сохранено с ошибкой: сводку считает сервер при
// сохранении и кладёт в payload позиции. Клиент только рисует плашку.

test('плашка: клиент читает сводку ошибок из позиции заказа', () => {
  const body = bodyOf(APP, 'function itemErrorsOf(');
  assert.ok(body, 'itemErrorsOf найдена');
  assert.match(body, /spec\?\.errors/, 'берёт готовую сводку сервера');
  assert.match(body, /saved\.count/, 'по ней решает, есть ли ошибки');
});

test('плашка: старые позиции без сводки не получают ложную плашку', () => {
  const body = bodyOf(APP, 'function itemErrorsOf(');
  assert.ok(body, 'itemErrorsOf найдена');
  // В старых позициях лежат предупреждения, посчитанные по прежней формуле
  // проёма (габарит − 36 вместо отступа с двух сторон). Они могут врать,
  // поэтому плашку по ним не ставим: ложная ошибка хуже отсутствия.
  assert.doesNotMatch(body, /spec\.warnings/, 'не берёт устаревшие предупреждения');
  assert.match(body, /typeof saved\.count !== 'number'/, 'без сводки — пусто');
});

test('плашка: текст и подсказка с причинами', () => {
  const body = bodyOf(APP, 'function itemErrorsBadge(');
  assert.ok(body, 'itemErrorsBadge найдена');
  assert.match(body, /Есть ошибки/, 'текст плашки');
  assert.match(body, /title:/, 'подсказка с причинами');
  assert.match(body, /item-errors/, 'свой класс для стиля');
});

test('плашка: рисуется в строке позиции заказа', () => {
  const body = bodyOf(APP, 'function renderOrderDetail(');
  assert.ok(body, 'renderOrderDetail найдена');
  assert.match(body, /itemErrorsOf\(it\)/, 'сводка по позиции');
  assert.match(body, /itemErrorsBadge\(itemErrors\)/, 'плашка в строке');
});

test('плашка: при сохранении видно, что изделие с ошибками', () => {
  const body = bodyOf(APP, 'function savedItemErrorsNote(');
  assert.ok(body, 'savedItemErrorsNote найдена');
  assert.match(body, /изделие с ошибками/, 'текст в тосте');
  // Тост должен быть во всех путях сохранения: создание, добавление, правка
  assert.match(APP, /savedItemErrorsNote\(data\.order, itemId\)/, 'правка окна');
  assert.match(APP, /savedItemErrorsNote\(data\.order, state\.builder\.itemId\)/, 'создание и добавление');
});

test('плашка: стиль задан', () => {
  assert.match(CSS, /\.item-errors/, 'класс плашки');
  assert.match(CSS, /\.item-name[\s\S]{0,300}display: flex/, 'название и плашка в строку');
});
