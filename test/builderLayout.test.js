/**
 * Раскладка правой панели конструктора.
 *
 * Спецификация должна идти сразу под конструктивом, а не висеть прижатой
 * к низу панели. Свернули конструктив — таблица поднимается наверх; развернули
 * — опускается следом. Обеспечивается flex-раскладкой, а не процентами:
 * проценты давали пустую полосу под таблицей в свёрнутом виде.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CSS = readFileSync(join(__dirname, '..', 'public', 'style.css'), 'utf8');
const HTML = readFileSync(join(__dirname, '..', 'public', 'index.html'), 'utf8');

/** Тело CSS-правила по точному селектору (берём последнее — оно и работает). */
function rule(selector) {
  const needle = `\n${selector} {`;
  const at = CSS.lastIndexOf(needle);
  if (at < 0) return null;
  const end = CSS.indexOf('}', at);
  return end < 0 ? null : CSS.slice(at, end + 1);
}

test('панель: конструктив идёт первым, спецификация за ним', () => {
  const props = HTML.slice(HTML.indexOf('class="builder-props"'));
  const constructive = props.indexOf('id="constructive-panel"');
  const spec = props.indexOf('class="props-spec"');
  assert.ok(constructive > 0, 'блок конструктива на месте');
  assert.ok(spec > 0, 'блок спецификации на месте');
  assert.ok(constructive < spec, 'конструктив выше спецификации');
});

test('панель: конструктив по содержимому, а не растянут на всё место', () => {
  const r = rule('.constructive-panel');
  assert.ok(r, 'правило есть');
  // 0 1 auto — высота по содержимому и право сжиматься.
  // Было 1 1 auto: конструктив забирал всё свободное место, и спецификация
  // прижималась к низу, оставляя пустую полосу при свёрнутом виде.
  assert.match(r, /flex:\s*0 1 auto/, 'не тянется на всё свободное место');
  assert.match(r, /min-height:\s*0/, 'может сжиматься');
  assert.match(r, /overflow-y:\s*auto/, 'прокручивается внутри себя');
});

test('панель: конструктиву не больше 60% высоты', () => {
  const r = rule('.constructive-panel');
  assert.match(r, /max-height:\s*60%/, 'потолок высоты');
});

test('панель: спецификация забирает остаток высоты', () => {
  const r = rule('.props-spec');
  assert.ok(r, 'правило есть');
  // flex-basis: 0 — спецификация не заявляет свою высоту заранее, а берёт
  // ровно остаток под конструктивом. С basis: auto её содержимое складывалось
  // с конструктивом, и при появившемся блоке ошибок конструктив сжимался.
  assert.match(r, /flex:\s*1 1 0/, 'растёт на остаток от нулевой базы');
  assert.match(r, /min-height:\s*140px/, 'но не меньше 140 px');
  // Потолок в процентах остался от прежней схемы и оставлял пустую полосу
  assert.doesNotMatch(r, /max-height:\s*\d+%/, 'без процентного потолка');
});

test('панель: таблица спецификации прокручивается внутри блока', () => {
  const r = rule('.props-spec .spec-scroll');
  assert.ok(r, 'правило есть');
  assert.match(r, /flex:\s*1 1 auto/, 'тянется на высоту блока');
  assert.match(r, /overflow-y:\s*auto/, 'своя прокрутка');
});

test('панель: разворот спецификации на всю панель', () => {
  const block = CSS.slice(CSS.indexOf('.builder-props.spec-expanded'));
  assert.ok(block.length > 0, 'режим разворота описан');
  assert.match(block, /\.constructive-panel[\s\S]{0,200}display:\s*none/,
    'конструктив скрывается');
  assert.match(block, /\.props-spec[\s\S]{0,200}flex:\s*1 1 auto/,
    'спецификация занимает всё место');
});

test('панель: заголовок конструктива не уезжает при прокрутке', () => {
  // Панель конструктива прокручивается, и обычный заголовок уходил вверх —
  // надпись «Конструктив» словно проваливалась под спецификацию.
  const r = rule('.constructive-panel summary');
  assert.ok(r, 'правило есть');
  assert.match(r, /position:\s*sticky/, 'закреплён сверху');
  assert.match(r, /top:\s*0/, 'прилипает к верхней кромке');
  assert.match(r, /background:/, 'непрозрачный фон — иначе под ним просвечивают поля');
});

test('панель: ошибки показаны текстом, а не плашкой', () => {
  // Плашка «Есть ошибки» не объясняла, что сломано.
  const box = HTML.slice(HTML.indexOf('id="ind-errors"'), HTML.indexOf('id="ind-errors"') + 120);
  assert.ok(box, 'узел ошибок есть');
  assert.doesNotMatch(box, />Есть ошибки</, 'нет текста-плашки');
  assert.match(HTML, /id="ind-errors"[^>]*><\/div>/, 'пустой контейнер под список');

  const r = rule('.ind-errors');
  assert.ok(r, 'стиль блока есть');
  assert.match(r, /max-height:/, 'высота ограничена — десяток ошибок не выдавит конструктив');
  assert.match(r, /overflow-y:\s*auto/, 'лишние ошибки прокручиваются');
});

test('конструктив: правка ширины импоста пересобирает раскладку', () => {
  // Ширина импоста — размер, по которому импост делит полость. Без пересборки
  // чертёж оставался прежним: настройка менялась только в цифре поля, а
  // полости сохраняли старый зазор. От этого «уровнять заполнения» отказывала
  // с «полости ряда разделены не одним импостом».
  const app = readFileSync(join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const at = app.indexOf("inp.addEventListener('input'");
  assert.ok(at > 0, 'обработчик поля найден');
  const body = app.slice(at, at + 1200);
  assert.match(body, /setConstructive/, 'значение применяется');
  assert.match(body, /rebuildContourSizes\(state\.builder\.schema\)/, 'раскладка пересобирается');
  assert.match(body, /recalcCells\(\)/, 'чертёж и расчёт обновляются');
});


test('модули: schemaBuilder загружается одним экземпляром', () => {
  // Схема живёт в модуле: `setConstructive` пишет в его PROFILE_WIDTHS.
  // Если app.js и schemaRender.js импортируют РАЗНЫЕ URL модуля, браузер
  // создаёт два экземпляра с независимыми настройками: расчёт идёт по базе,
  // а чертёж — по значениям по умолчанию. Подписи на эскизе расходились с
  // расчётом (540×2070 на чертеже против 728×2282 в спецификации).
  const files = ['app.js', 'schemaRender.js'];
  const versions = new Set();
  for (const f of files) {
    const src = readFileSync(join(__dirname, '..', 'public', f), 'utf8');
    // Только настоящие импорты, не упоминания в комментариях
    for (const m of src.matchAll(/from\s+'\.\/schemaBuilder\.js(\?v=\d+)?'/g)) {
      versions.add(m[1] ?? 'без версии');
    }
  }
  assert.equal(versions.size, 1, 'одна версия во всех модулях: ' + [...versions].join(', '));
  assert.doesNotMatch([...versions][0], /без версии/, 'версия указана — иначе кэш не обновится');
});

test('модули: версия ассетов одна во всех импортах и в index.html', () => {
  const html = readFileSync(join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const entry = /src="\/app\.js\?v=(\d+)"/.exec(html);
  assert.ok(entry, 'index.html грузит app.js с версией');
  const v = entry[1];

  for (const f of ['app.js', 'schemaRender.js', 'schemaBuilder.js']) {
    const src = readFileSync(join(__dirname, '..', 'public', f), 'utf8');
    for (const m of src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
      const spec = m[1];
      if (!/\.js$/.test(spec)) continue;
      // lib.js и cnnRules.js — чистые функции без состояния: их версия не важна
      if (/\.\/(lib|cnnRules)\.js/.test(spec)) continue;
      assert.match(spec, new RegExp(`\\?v=${v}$`),
        `${f}: импорт ${spec} должен быть версии ${v}`);
    }
  }
});

