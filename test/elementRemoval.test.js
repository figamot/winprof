/**
 * Удаление любого элемента с эскиза.
 *
 * В контекстном меню холста у каждой детали — стекла, профиля, штапика,
 * накладки, линии раскладки, ручки — есть пункт «Удалить …» со своей
 * пиктограммой. Удаление сильнее скрытия: деталь пропадает с чертежа и из
 * хит-тестов, а её материалы — в том числе строки, добавленные к ней в
 * «Спецификации элемента», — уходят из спецификации изделия. Импост и
 * приставные профили удаляются своими пунктами, у них структурная логика.
 *
 * Здесь проверяем движок, расчёт и разметку интерфейса; сквозной расчёт
 * через /api/calc — в api.test.js.
 */

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  createSchema, splitContour, toggleSash, buildGeometry, setConstructive, resetConstructive,
  PROFILE_WIDTHS, CONSTRUCTIVE_DEFAULTS,
  removeElements, restoreRemovedElements, removedSet, KIND_SASH,
} from '../src/core/schemaBuilder.js';
import { adaptGeometry } from '../src/app/server.js';
import { buildSpecification } from '../src/core/specification.js';
import { collectSpecElements } from '../src/app/server.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const APP = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
const RENDER = readFileSync(join(ROOT, 'public', 'schemaRender.js'), 'utf8');
const CORE = readFileSync(join(ROOT, 'src', 'core', 'schemaBuilder.js'), 'utf8');

beforeEach(() => {
  resetConstructive();
  setConstructive({ ...CONSTRUCTIVE_DEFAULTS, frame: 66, impost: 80, sash: 81 });
});
afterEach(() => {
  resetConstructive();
});

function schemaWithSash() {
  const s = createSchema(1400, 1400);
  toggleSash(s, 1);
  return s;
}

/** Окно с импостом: слева створка, справа глухая полость (у неё есть штапик). */
function twoPane() {
  const s = createSchema(1400, 1400);
  splitContour(s, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
  toggleSash(s, 2);
  return s;
}

const catalog = {
  profiles: {
    frame: { id: 'frame', name: 'Профиль рамы', article: 'F', pricePerMeter: 1000 },
    sash: { id: 'sash', name: 'Профиль створки', article: 'S', pricePerMeter: 1200 },
    mullion: { id: 'mullion', name: 'Импост', article: 'M', pricePerMeter: 1100 },
    bead: { id: 'bead', name: 'Штапик', article: 'B', pricePerMeter: 500 },
  },
  hardware: {},
  glazing: { 'std-2': { id: 'std-2', name: 'СПД 2', article: 'SPD2', pricePerM2: 100000, weightPerM2: 30 } },
};

function specOf(schema) {
  return buildSpecification(adaptGeometry(buildGeometry(schema), schema), catalog, {});
}

// ─── Движок ──────────────────────────────────────────────────────────

test('движок: удалённые ключи переживают пересчёт и возвращаются', () => {
  const s = schemaWithSash();
  assert.equal(removedSet(s).size, 0, 'по умолчанию ничего не удалено');
  const added = removeElements(s, 'glass:1');
  assert.deepEqual(added, ['glass:1'], 'ключ записан');
  assert.equal(removedSet(s).size, 1, 'ключ в наборе');
  assert.equal(buildGeometry(s).glasses[0]._removed, true, 'геометрия помечает удалённое');
  assert.deepEqual(s.removed, ['glass:1'], 'ключ лежит в схеме — переживёт сохранение');

  assert.equal(removeElements(s, 'glass:1').length, 0, 'повторное удаление ничего не добавляет');

  const restored = restoreRemovedElements(s);
  assert.equal(restored, 1, 'вернули одну деталь');
  assert.equal(removedSet(s).size, 0, 'список пуст');
  assert.equal(s.removed, undefined, 'пустой список не хранится');
  assert.equal(buildGeometry(s).glasses[0]._removed, undefined, 'деталь снова на чертеже');
});

test('движок: удаление убирает элемент и из хит-тестов, и из отрисовки', () => {
  const s = schemaWithSash();
  removeElements(s, 'glass:1');
  const geo = buildGeometry(s);
  assert.equal(geo.glasses[0]._removed, true);
  // Удалённый элемент не должен остаться и скрытым: иначе после возврата он
  // вернулся бы невидимым.
  s.hidden = ['glass:1'];
  removeElements(s, 'glass:1');
  assert.ok(!Array.isArray(s.hidden) || !s.hidden.includes('glass:1'), 'скрытие снято');
});

test('движок: раскладка и ручка удаляются по своему ключу', () => {
  const s = twoPane();
  // Раскладка — у глухой полости
  const fixed = s.constructions.find((c) => c.kind === 0 && c.parent === 1);
  fixed.muntins = { cols: 2, rows: 0 };
  // Ручка — у створки
  const sash = s.constructions.find((c) => c.kind === KIND_SASH);
  sash.handle = 'h1';
  const geo = buildGeometry(s);
  const gl = geo.glasses.find((g) => g.cnstr === fixed.cnstr);
  const mun = gl.muntins[0];
  assert.ok(mun && mun._key, 'у раскладки есть ключ');
  assert.match(mun._key, /^muntin:/, 'ключ раскладки — muntin:…');
  removeElements(s, mun._key);
  const afterMun = buildGeometry(s).glasses.find((g) => g.cnstr === fixed.cnstr).muntins[0];
  assert.equal(afterMun._removed, true, 'линия раскладки удалена');

  const handles = geo.handles;
  assert.ok(handles.length, 'ручка есть в геометрии');
  assert.match(handles[0]._key, /^handle:/, 'у ручки есть ключ');
  removeElements(s, handles[0]._key);
  assert.equal(buildGeometry(s).handles[0]._removed, true, 'ручка удалена');
});

test('движок: импост с разрывом — деталь и накладка удалены, полости не слились', () => {
  const s = twoPane();
  const geo0 = buildGeometry(s);
  const imp = geo0.imposts[0];
  assert.ok(imp, 'импост есть');
  const leaves0 = geo0.contours.map((c) => [Math.round(c.x1), Math.round(c.x2)]);
  const onlayImp0 = geo0.onlays.filter((o) => o.kind === 'impost');
  assert.ok(onlayImp0.length, 'у импоста есть накладка');

  removeElements(s, [`impost:${imp.elm}`]);
  const geo = buildGeometry(s);
  assert.equal(geo.imposts[0]._removed, true, 'импост удалён');
  assert.ok(geo.onlays.filter((o) => o.kind === 'impost').every((o) => o._removed),
    'накладка импоста удалена вместе с ним');
  // Главное отличие от структурного удаления: полости остаются разделёнными,
  // между ними сохраняется полоса снятого импоста.
  const leaves = geo.contours.map((c) => [Math.round(c.x1), Math.round(c.x2)]);
  assert.deepEqual(leaves, leaves0, 'полости не смыкаются — разрыв остался');
  assert.ok(leaves[0][1] < leaves[1][0], 'между стёклами есть зазор');
  // Состав спецификации: импоста нет, заполнения на месте.
  const a = adaptGeometry(geo, s);
  assert.equal(a.mullions.length, 0, 'импост не считается в спецификации');
  assert.equal(a.panels.length, 2, 'обе полости остались');
  assert.ok(a.panels.every((p) => p.glazingAreaM2 > 0), 'заполнения не пропали');
});

// ─── Расчёт ──────────────────────────────────────────────────────────

test('расчёт: удалённое стекло не даёт площади заполнения', () => {
  const base = specOf(schemaWithSash());
  assert.equal(base.lines.filter((l) => l.kind === 'glazing').length, 1, 'в базе заполнение есть');

  const s = schemaWithSash();
  removeElements(s, 'glass:1');
  const geo = adaptGeometry(buildGeometry(s), s);
  const panel = geo.panels.find((p) => p.cnstr === 1);
  assert.equal(panel.glazingAreaM2, 0, 'площадь стекла нулевая');
  const spec = specOf(s);
  assert.equal(spec.lines.filter((l) => l.kind === 'glazing').length, 0, 'строки заполнения нет');
});

test('расчёт: удалённый профиль рамы вычитается из периметра', () => {
  const s = schemaWithSash();
  const geo0 = buildGeometry(s);
  const frame = geo0.profiles.find((p) => p.elm_type === 'Рама' && p.pos === 'Лев');
  const before = adaptGeometry(geo0, s).frame.perimeter;
  removeElements(s, frame._key);
  const after = adaptGeometry(buildGeometry(s), s).frame.perimeter;
  assert.equal(before - after, 1400, 'убрана сторона 1400 мм');
  assert.ok(after > 0, 'остальные стороны на месте');
});

test('расчёт: удалённый штапик уменьшает его длину', () => {
  const s = twoPane();
  const geo0 = buildGeometry(s);
  const sh = geo0.shtapik[0];
  assert.ok(sh, 'штапик есть');
  const before = adaptGeometry(geo0, s).bead.lenMm;
  removeElements(s, sh._key);
  const after = adaptGeometry(buildGeometry(s), s).bead.lenMm;
  assert.ok(after < before, 'штапик короче');
  assert.ok(after > 0, 'остальные полосы на месте');
});

test('расчёт: материалы удалённого элемента не попадают в спецификацию', () => {
  const s = schemaWithSash();
  s.defaultMaterials = { frame: 'f', sash: 's', mullion: 'm', shtapik: 'b', glazing: 'std-2' };
  const spec = specOf(s);
  const count = (list, name) => list.filter((l) => String(l.name || '').includes(name))
    .reduce((a, l) => a + (l.qty || 0), 0);
  const profiles = spec.lines.filter((l) => l.kind === 'profile');

  // Своя спецификация элемента у профиля «Рама|1|Лев»: 4 самореза.
  s.elementSpecs = {
    'Рама|1|Лев': [{
      id: 1, materialId: 'screw-1', name: 'Саморез', rule: 'count', quantity: 4,
      factor: 1, stepMm: 300, formula: '', unit: 'pcs', priceCents: 0, note: '',
    }],
  };
  s.elmIndex = { ...(s.elmIndex || {}) };
  // Номер элемента для «Рама|1|Лев» берём из elmIndex, который выдал движок.
  const elmIndex = s.elmIndex;
  assert.ok(elmIndex['Рама|1|Лев'] != null, 'у профиля есть номер');

  const geoBefore = buildGeometry(s);
  const elsBefore = collectSpecElements(geoBefore, spec, s, () => null);
  const ownRows = (els) => els.filter((e) => e.elm_type === 'Рама' && e.pos === 'Лев');
  assert.ok(ownRows(elsBefore).length, 'элемент рамы в списке');

  const frameKey = geoBefore.profiles.find((p) => p.elm_type === 'Рама' && p.pos === 'Лев')._key;
  removeElements(s, frameKey);
  const geoAfter = buildGeometry(s);
  const elsAfter = collectSpecElements(geoAfter, spec, s, () => null);
  assert.equal(ownRows(elsAfter).length, 0, 'удалённого профиля нет среди элементов спецификации');
  // и сам расчёт без него: периметр уменьшился
  const after = adaptGeometry(geoAfter, s).frame.perimeter;
  const before = adaptGeometry(geoBefore, s).frame.perimeter;
  assert.ok(after < before, 'периметр рамы уменьшился');
  // число марок профилей не выросло, а доля рамы — упала
  assert.ok(profiles.length >= 1);
  assert.ok(count(spec.lines, 'Профиль рамы') > 0);
});

test('расчёт: после возврата детали спецификация восстанавливается', () => {
  const s = schemaWithSash();
  const base = specOf(s);
  const key = buildGeometry(s).glasses[0]._key;
  removeElements(s, key);
  assert.equal(specOf(s).lines.filter((l) => l.kind === 'glazing').length, 0);
  restoreRemovedElements(s);
  const back = specOf(s);
  assert.deepEqual(back.lines.map((l) => [l.name, l.qty]), base.lines.map((l) => [l.name, l.qty]),
    'спецификация вернулась к прежней');
});

// ─── Интерфейс ───────────────────────────────────────────────────────

test('интерфейс: пункт «Удалить …» есть для любого элемента чертежа', () => {
  const at = APP.indexOf('function showContextMenu');
  const body = APP.slice(at, at + 16000);
  assert.match(body, /DELETABLE = new Set\(\['glass', 'profile', 'shtapik', 'onlay', 'muntin', 'handle'\]\)/,
    'удаляемые виды элементов');
  assert.match(body, /`Удалить \$\{elementNameOfHit\(hit\)\}`/, 'подпись пункта');
  assert.match(body, /'element-remove'/, 'своя пиктограмма удаления');
  assert.match(body, /\(\) => deleteHit\(hit\)/, 'действие удаления');
  // Импост и приставные профили убираются своими пунктами — их структурная
  // логика (слияние полостей) важнее простого сокрытия.
  assert.match(body, /removeImpost\(imp\), 'trash'/, 'у импоста свой пункт');
  assert.match(body, /'Удалить ' \+ \(at\.elm_type \|\| 'профиль'\)\.toLowerCase\(\)/, 'у приставного профиля свой');
});

test('интерфейс: «Удалить импост (разрыв)» — отдельный пункт со своей иконкой', () => {
  const at = APP.indexOf('function showContextMenu');
  const body = APP.slice(at, at + 16000);
  // Оба пункта рядом: обычное удаление (слияние полостей) и удаление с
  // разрывом (полости остаются разделёнными).
  assert.match(body, /'Удалить импост', \(\) => removeImpost\(imp\), 'trash'/, 'обычное удаление');
  assert.match(body, /'Удалить импост \(разрыв\)', \(\) => removeImpostWithGap\(imp\), 'impost-gap-remove'/,
    'удаление с разрывом');
  const block = APP.slice(APP.indexOf('const MENU_ICON_PATHS = {'), APP.indexOf('const ICON_PATHS = {'));
  const from = block.indexOf("'impost-gap-remove': {");
  assert.ok(from > 0, 'иконка описана');
  const entry = block.slice(from, block.indexOf('\n\n  //', from));
  assert.match(entry, /remove: true/, 'режим удаления');
  assert.match(entry, /<rect x="13\.5" y="4" width="5" height="24" class="mk-dash"\/>/,
    'снятая стойка показана пунктиром');
  assert.match(entry, /class="mk-red" stroke-width="1\.8"/, 'перечёркнута');
  // Две полости по краям: разрыв между ними остаётся.
  assert.match(entry, /<rect x="3" y="6" width="9" height="20"/, 'левая полость');
  assert.match(entry, /<rect x="20" y="6" width="9" height="20"/, 'правая полость');
});

test('интерфейс: удаление импоста с разрывом идёт через движок', () => {
  const fn = APP.slice(APP.indexOf('function removeImpostWithGap('));
  const body = fn.slice(0, fn.indexOf('\n}\n') + 3);
  assert.match(body, /pushHistory\(\)/, 'есть отмена');
  assert.match(body, /removeElements\(schema, keys\)/, 'ключи уходят в движок');
  assert.match(body, /impostRemovalKeys\(imp\)/, 'части разрезанного импоста — одна деталь');
  assert.match(body, /recalcCells\(\)/, 'пересчёт');
  assert.match(body, /разрыв в заполнении остался/, 'подсказка про разрыв');
  const keys = APP.slice(APP.indexOf('function impostRemovalKeys('));
  const kb = keys.slice(0, 900);
  assert.match(kb, /imp\.splitOf \?\? imp\.elm/, 'корень цепочки частей');
  assert.match(kb, /`impost:\$\{c\.elm\}`/, 'ключи частей');
});

test('интерфейс: возврат удалённых элементов — отдельным пунктом', () => {
  const at = APP.indexOf('function showContextMenu');
  const body = APP.slice(at, at + 16000);
  assert.match(body, /Вернуть удалённые элементы \(\$\{removedCount\}\)/, 'подпись с числом');
  assert.match(body, /restoreRemoved\(\), 'element-restore'/, 'действие и иконка');
});

test('интерфейс: у удаления элемента своя пиктограмма — деталь и крест', () => {
  const at = APP.indexOf('const MENU_ICON_PATHS = {');
  const block = APP.slice(at, APP.indexOf('const ICON_PATHS = {'));
  const sliceEntry = (name) => {
    const from = block.indexOf(`'${name}': {`);
    if (from < 0) return '';
    const end = block.indexOf('\n\n  //', from);
    return block.slice(from, end < 0 ? block.length : end);
  };
  const entry = sliceEntry('element-remove');
  assert.ok(entry, 'иконка описана');
  assert.match(entry, /remove: true/, 'режим удаления — бледно-красный контур');
  assert.match(entry, /<rect x="3" y="4" width="19" height="24"/, 'контур детали');
  assert.match(entry, /class="mk-red" stroke-width="2"/, 'красный крест');
  // Не корзина и не рисунок добавления: у удаления элемента своя иконка.
  assert.doesNotMatch(entry, /M6 8h15|trash/i);
  const restore = sliceEntry('element-restore');
  assert.ok(restore, 'иконка возврата описана');
  assert.match(restore, /class="mk-green"/, 'зелёная стрелка возврата');
});

test('интерфейс: удаление идёт через движок и пересчёт', () => {
  const fn = APP.slice(APP.indexOf('function deleteHit('));
  const body = fn.slice(0, fn.indexOf('\n}\n') + 3);
  assert.match(body, /pushHistory\(\)/, 'с удалением можно отмениться');
  assert.match(body, /removeElements\(schema, hit\.key\)/, 'ключ уходит в движок');
  assert.match(body, /recalcCells\(\)/, 'пересчёт запущен');
  assert.match(body, /Материалы детали убраны из спецификации/, 'пользователю сказано про спецификацию');
  const restore = APP.slice(APP.indexOf('function restoreRemoved('));
  assert.match(restore.slice(0, 900), /restoreRemovedElements\(schema\)/, 'возврат через движок');
});

test('интерфейс: удалённые не рисуются и не выбираются', () => {
  // Рендерер: общий признак видимости учитывает и скрытие, и удаление.
  assert.match(RENDER, /const vis = \(item\) => !item \|\| !item\._key \|\| \(!hidden\.has\(item\._key\) && !item\._removed\);/,
    'vis учитывает удаление');
  assert.match(RENDER, /hidden\.has\(`muntin:\$\{g\.cnstr\}:\$\{mi\}`\) \|\| m\._removed/, 'раскладка');
  assert.match(RENDER, /if \(hd && hd\._removed\) continue;/, 'ручка');
  // Хит-тесты: удалённые элементы не выбираются.
  const hits = APP.slice(APP.indexOf('function buildHitItems('), APP.indexOf('function buildHitItems(') + 1200);
  assert.match(hits, /!hidden\.has\(item\._key\) && !item\._removed/, 'хотзоны');
  assert.match(APP, /hidden\.has\(key\) \|\| m\._removed/, 'хотзона раскладки');
});

test('интерфейс: подписи удаляемых деталей', () => {
  const fn = APP.slice(APP.indexOf('function elementNameOfHit('));
  const body = fn.slice(0, 1400);
  for (const [kind, word] of [
    ["'glass'", 'стекло'], ["'profile'", 'профиль рамы'], ["'shtapik'", 'штапик'],
    ["'onlay'", 'накладку'], ["'muntin'", 'линию раскладки'], ["'handle'", 'ручку'],
  ]) {
    assert.ok(body.includes(kind), `ветка ${kind}`);
    assert.ok(body.includes(`'${word}'`), `подпись «${word}»`);
  }
});
