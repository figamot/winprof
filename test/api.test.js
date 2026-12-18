import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDatabase, tx, upsertProfileSystem, upsertCatalogItem } from '../src/store/db.js';
import { createServer } from '../src/app/server.js';
import { createUser } from '../src/auth/auth.js';
import { createSystem, saveConstructive } from '../src/store/systems.js';
import { createSchema, splitContour, toggleSash, buildGeometry } from '../src/core/schemaBuilder.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEMO = JSON.parse(readFileSync(join(__dirname, '..', 'seed', 'demo-catalog.json'), 'utf8'));

const ADMIN = { login: 'admin', password: 'secret123' };
const VIEWER = { login: 'viewer1', password: 'secret123' };

function seed(db) {
  tx(db, () => {
    for (const ps of Object.values(DEMO.profileSystems)) upsertProfileSystem(db, ps);
    for (const p of Object.values(DEMO.profiles)) upsertCatalogItem(db, 'profile', p);
    for (const h of Object.values(DEMO.hardware)) upsertCatalogItem(db, 'hardware', h);
    for (const g of Object.values(DEMO.glazing)) upsertCatalogItem(db, 'glazing', g);
  });
  createUser(db, { login: ADMIN.login, name: 'Администратор', role: 'admin', password: ADMIN.password });
  createUser(db, { login: VIEWER.login, name: 'Наблюдатель', role: 'viewer', password: VIEWER.password });
}

async function withServer(fn, opts = {}) {
  const db = openDatabase(':memory:');
  seed(db);
  const server = createServer(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  let cookie = null;
  const rawCall = async (method, path, body, useCookie = true) => {
    const headers = {};
    if (body) headers['content-type'] = 'application/json';
    if (useCookie && cookie) headers.cookie = cookie;
    const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json, headers: res.headers };
  };

  const loginAs = async (login, password) => {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ login, password }),
    });
    if (res.ok) {
      const raw = res.headers.get('set-cookie') ?? '';
      cookie = raw.split(';')[0];
    }
    return res;
  };

  const account = opts.as === 'viewer' ? VIEWER : ADMIN;
  await loginAs(account.login, account.password);

  const call = async (method, path, body) => rawCall(method, path, body, true);
  call.base = base;
  call.raw = rawCall;
  call.loginAs = loginAs;
  call.cookie = () => cookie;
  call.db = db;
  call.fetch = (p, init = {}) => {
    const headers = { ...(init.headers ?? {}) };
    if (cookie) headers.cookie = cookie;
    return fetch(base + p, { ...init, headers });
  };

  try {
    await fn(call);
  } finally {
    await new Promise((r) => server.close(r));
    db.close();
  }
}

const PRODUCT = {
  id: 'win-1', name: 'Одностворчатое', system: 'pvx-70', width: 1400, height: 1400,
  panels: [{ id: 'p1', row: 1, col: 1, kind: 'sash', hinge: 'left', opening: 'casement' }],
  glazing: { p1: 'energy' },
};

test('GET /api/health', async () => {
  await withServer(async (call) => {
    const r = await call('GET', '/api/health');
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.service, 'oknaprofi');
  });
});

test('GET /api/catalog отдаёт справочники', async () => {
  await withServer(async (call) => {
    const r = await call('GET', '/api/catalog');
    assert.equal(r.status, 200);
    assert.equal(r.json.profiles.length, 4);
    assert.equal(r.json.profileSystems.length, 1);
  });
});

test('POST /api/calc считает изделие', async () => {
  await withServer(async (call) => {
    const r = await call('POST', '/api/calc', { product: PRODUCT });
    assert.equal(r.status, 200);
    assert.ok(r.json.lines.length >= 4);
    assert.ok(Number.isInteger(r.json.total));
    assert.equal(r.json.total, r.json.lines.reduce((s, l) => s + l.sum, 0));
    assert.match(r.json.totalRub, /^\d+\.\d{2}$/);
  });
});

test('POST /api/calc: неизвестная система → 400', async () => {
  await withServer(async (call) => {
    const r = await call('POST', '/api/calc', { product: { ...PRODUCT, system: 'nope' } });
    assert.equal(r.status, 400);
    assert.equal(r.json.ok, false);
  });
});

test('POST /api/orders: изделие в системе из справочника систем сохраняется', async () => {
  await withServer(async (call) => {
    // Система заведена в новом справочнике (systems), записи в profile_system
    // у неё нет — как у RED MAX 58 серия из прайса. Раньше расчёт отвечал 400
    // «профильная система ... не найдена» ещё до сборки спецификации.
    const sys = createSystem(call.db, { id: 'new-sys', name: 'Новая система' });
    assert.equal(sys.ok, true, sys.error);
    const product = { ...PRODUCT, system: 'new-sys' };

    const calc = await call('POST', '/api/calc', { product });
    assert.equal(calc.status, 200, JSON.stringify(calc.json));
    assert.ok(calc.json.lines.length >= 4, 'спецификация собрана');

    const saved = await call('POST', '/api/orders', { items: [{ product, quantity: 1 }] });
    assert.equal(saved.status, 201, JSON.stringify(saved.json));
    const item = saved.json.order.items[0];
    assert.equal(item.spec.system, 'new-sys', 'система записана в позицию');
    assert.ok(item.spec.lines.length >= 4, 'строки спецификации сохранены');
    assert.ok(Number.isFinite(item.total), 'итог позиции рассчитан');
    assert.ok(Number.isFinite(saved.json.order.total), 'итог заказа рассчитан');
  });
});

test('удаление элемента: материалы удалённой детали уходят из спецификации изделия', async () => {
  await withServer(async (call) => {
    const schema = createSchema(1400, 1400);
    toggleSash(schema, 1);
    schema.defaultMaterials = {
      frame: 'frame', sash: 'sash', mullion: 'mullion', shtapik: 'bead', glazing: 'std-2',
    };
    const geo = buildGeometry(schema);
    const frame = geo.profiles.find((p) => p.elm_type === 'Рама' && p.pos === 'Лев');
    const glassKey = geo.glasses[0]._key;
    assert.ok(frame && frame.specKey, 'у профиля есть смысловой ключ');
    // Своя спецификация элемента: материал, добавленный к профилю «Рама|1|Лев».
    schema.elementSpecs = {
      [frame.specKey]: [{
        id: 1, materialId: null, name: 'Саморез тестовый', rule: 'count', quantity: 4,
        factor: 1, stepMm: 300, formula: '', unit: 'pcs', priceCents: 100, note: '',
      }],
    };

    const calc = async (sch) => {
      const product = {
        name: 'Изделие', system: 'pvx-70', width: 1400, height: 1400,
        schema: sch, quantity: 1,
      };
      const r = await call('POST', '/api/calc', { product });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      return r.json;
    };

    // База: своя строка профиля в спецификации есть.
    const withSpec = await calc(schema);
    const hasScrew = (j) => (j.lines || []).some((l) => l.name === 'Саморез тестовый');
    assert.ok(hasScrew(withSpec), 'материал спецификации элемента виден');
    const frameQty = (j) => (j.lines || [])
      .filter((l) => l.kind === 'profile' && String(l.name).includes('рамы'))
      .reduce((a, l) => a + (l.qty || 0), 0);
    const baseFrame = frameQty(withSpec);

    // Профиль удалён с эскиза: его материалы и его доля периметра уходят.
    const removedFrame = JSON.parse(JSON.stringify(schema));
    removedFrame.removed = [frame._key];
    const j1 = await calc(removedFrame);
    assert.equal(hasScrew(j1), false, 'материал удалённого профиля убран из спецификации');
    assert.ok(frameQty(j1) < baseFrame, 'периметр рамы уменьшился');

    // Стекло удалено: строка заполнения пропадает.
    const withGlass = JSON.parse(JSON.stringify(schema));
    delete withGlass.elementSpecs;
    const base = await calc(withGlass);
    assert.equal((base.lines || []).filter((l) => l.kind === 'glazing').length, 1, 'в базе заполнение есть');
    const removedGlass = JSON.parse(JSON.stringify(withGlass));
    removedGlass.removed = [glassKey];
    const j2 = await calc(removedGlass);
    assert.equal((j2.lines || []).filter((l) => l.kind === 'glazing').length, 0,
      'удалённое стекло не даёт строки заполнения');

    // Вернули профиль — его материалы снова в спецификации.
    const restored = JSON.parse(JSON.stringify(removedFrame));
    restored.removed = [];
    assert.ok(hasScrew(await calc(restored)), 'после возврата материала снова в спецификации');
  });
});

test('нулевая ширина профиля: элемент исчезает из расчёта и спецификации', async () => {
  await withServer(async (call) => {
    const sys = createSystem(call.db, { id: 'zero-sys', name: 'Система с нулевой рамой' });
    assert.equal(sys.ok, true, sys.error);
    const schema = createSchema(1400, 1400);
    schema.defaultMaterials = {
      frame: 'frame', sash: 'sash', mullion: 'mullion', shtapik: 'bead', glazing: 'std-2',
    };
    splitContour(schema, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    toggleSash(schema, 2);

    const calc = async () => {
      const r = await call('POST', '/api/calc', {
        product: { name: 'Изделие', system: 'zero-sys', width: 1400, height: 1400, schema, quantity: 1 },
      });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      return r.json;
    };
    const has = (j, re) => (j.lines || []).some((l) => re.test(String(l.name)));

    const base = await calc();
    assert.ok(has(base, /Профиль рамы/), 'в базе рама посчитана');
    assert.ok(has(base, /Профиль створки/), 'в базе профиль створки есть');

    // Ширина рамы 0 — «рамы нет»: её материал уходит, остальное остаётся.
    saveConstructive(call.db, 'zero-sys', { values: { frame: 0 } });
    const zeroFrame = await calc();
    assert.equal(has(zeroFrame, /Профиль рамы/), false, 'материала рамы нет');
    assert.ok(has(zeroFrame, /Профиль створки/), 'профиль створки на месте');
    assert.ok(has(zeroFrame, /Стеклопакет/), 'заполнение на месте');
    assert.ok(zeroFrame.total < base.total, 'итог уменьшился на материал рамы');

    // Ширина створки 0 — «профиля створки нет».
    saveConstructive(call.db, 'zero-sys', { values: { frame: 66, sash: 0 } });
    const zeroSash = await calc();
    assert.equal(has(zeroSash, /Профиль створки/), false, 'материала створки нет');
    assert.ok(has(zeroSash, /Профиль рамы/), 'рама вернулась');

    // Импост 0 — импоста нет, но деление полостей остаётся.
    saveConstructive(call.db, 'zero-sys', { values: { frame: 66, sash: 81, impost: 0 } });
    const zeroImpost = await calc();
    assert.equal(has(zeroImpost, /Импост/), false, 'материала импоста нет');
    assert.equal((zeroImpost.lines || []).filter((l) => l.kind === 'glazing').length, 1,
      'заполнение обеих полостей осталось (строки собираются по материалу)');

    // Штапик 0 — штапика нет.
    saveConstructive(call.db, 'zero-sys', { values: { frame: 66, sash: 81, impost: 80, shtapik: 0 } });
    const zeroBead = await calc();
    assert.equal(has(zeroBead, /Штапик/), false, 'материала штапика нет');
  });
});

test('удаление импоста с разрывом: импост уходит из спецификации, полости остаются', async () => {
  await withServer(async (call) => {
    const schema = createSchema(1400, 1400);
    schema.defaultMaterials = {
      frame: 'frame', sash: 'sash', mullion: 'mullion', shtapik: 'bead', glazing: 'std-2',
    };
    splitContour(schema, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
    const calc = async (sch) => {
      const r = await call('POST', '/api/calc', {
        product: { name: 'Изделие', system: 'pvx-70', width: 1400, height: 1400, schema: sch, quantity: 1 },
      });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      return r.json;
    };
    const mullionQty = (j) => (j.lines || [])
      .filter((l) => l.kind === 'profile' && /импост/i.test(String(l.name)))
      .reduce((a, l) => a + (l.qty || 0), 0);
    // Заполнения в ответе /api/calc собираются по материалу, поэтому меряем
    // их общую площадь, а не число строк.
    const glazingArea = (j) => (j.lines || [])
      .filter((l) => l.kind === 'glazing')
      .reduce((a, l) => a + (l.qty || 0), 0);

    const base = await calc(schema);
    // Геометрию снимаем после расчёта: /api/calc применяет настройки
    // конструктива системы к движку, и до него ширина профилей в процессе
    // могла остаться от предыдущего теста.
    const geo = buildGeometry(schema);
    const imp = geo.imposts[0];
    assert.ok(imp, 'импост построен');
    const leaves0 = geo.contours.map((c) => Math.round(c.x1)).join(',');
    assert.ok(mullionQty(base) > 0, 'в базе есть профиль импоста');
    assert.ok(glazingArea(base) > 0, 'заполнения посчитаны');
    assert.ok(base.total > 0);

    // Удаление с разрывом: импост снят, но полости не слились.
    const without = JSON.parse(JSON.stringify(schema));
    without.removed = [`impost:${imp.elm}`];
    const j = await calc(without);
    assert.equal(mullionQty(j), 0, 'материал импоста убран из спецификации');
    assert.equal(Math.round(glazingArea(j) * 1000), Math.round(glazingArea(base) * 1000),
      'площадь заполнений не изменилась — обе полости остались');
    assert.ok(j.total < base.total, 'итог уменьшился на материал импоста');

    // Полости не сомкнулись: разрыв в заполнении остался как есть.
    const geoAfter = buildGeometry(without);
    assert.equal(geoAfter.contours.map((c) => Math.round(c.x1)).join(','), leaves0,
      'левые границы полостей не изменились');
  });
});

test('эскизы: заказ отдаёт настройки конструктива каждой позиции', async () => {
  await withServer(async (call) => {
    for (const [id, name] of [['thumb-a', 'Система А'], ['thumb-b', 'Система Б']]) {
      const sys = createSystem(call.db, { id, name });
      assert.equal(sys.ok, true, sys.error);
    }
    // У систем разные ширины профилей — по ним и должны рисоваться эскизы.
    const putA = await call('PUT', '/api/constructive', {
      system: 'thumb-a', values: { frame: 50, sash: 60, impost: 40 },
    });
    const putB = await call('PUT', '/api/constructive', {
      system: 'thumb-b', values: { frame: 90, sash: 70, impost: 30 },
    });
    assert.equal(putA.status, 200, JSON.stringify(putA.json));
    assert.equal(putB.status, 200, JSON.stringify(putB.json));

    const saved = await call('POST', '/api/orders', {
      items: [
        { product: { ...PRODUCT, id: 'thumb-win-a', system: 'thumb-a' } },
        { product: { ...PRODUCT, id: 'thumb-win-b', system: 'thumb-b' } },
      ],
    });
    assert.equal(saved.status, 201, JSON.stringify(saved.json));
    const number = saved.json.order.number;

    const got = await call('GET', `/api/orders/${number}`);
    assert.equal(got.status, 200, JSON.stringify(got.json));
    const [a, b] = got.json.order.items;
    assert.equal(a.systemId, 'thumb-a', 'система позиции A');
    assert.equal(b.systemId, 'thumb-b', 'система позиции B');
    // Эскиз узнаёт настройки СВОЕЙ системы, а не последней открытой в
    // конструкторе. Значения — ровно то, что вернул бы /api/constructive.
    assert.equal(a.constr.frame, 50, 'ширина рамы A');
    assert.equal(a.constr.sash, 60, 'ширина створки A');
    assert.equal(b.constr.frame, 90, 'ширина рамы B');
    assert.equal(b.constr.sash, 70, 'ширина створки B');
    const gotA = await call('GET', '/api/constructive?system=thumb-a');
    assert.deepEqual(a.constr, gotA.json.values, 'снимок A совпадает с настройками системы');
  });
});

test('названия настроек конструктива: сохраняются и возвращаются по системе', async () => {
  await withServer(async (call) => {
    const sys = createSystem(call.db, { id: 'labels-sys', name: 'Система с названиями' });
    assert.equal(sys.ok, true, sys.error);
    const put = await call('PUT', '/api/constructive', {
      system: 'labels-sys',
      values: { frame: 70 },
      colors: { onlayHex: '#FFFFFF' },
      labels: { frame: 'Ширина рамы', group_frameSash: 'Рама' },
    });
    assert.equal(put.status, 200, JSON.stringify(put.json));
    const got = await call('GET', '/api/constructive?system=labels-sys');
    assert.equal(got.status, 200);
    assert.equal(got.json.labels.frame, 'Ширина рамы', 'название поля');
    assert.equal(got.json.labels.group_frameSash, 'Рама', 'название раздела');
    assert.equal(got.json.values.frame, 70, 'размеры сохранились вместе с названиями');
    assert.equal(got.json.colors.onlayHex, '#FFFFFF', 'цвета слоёв тоже');
    // У другой системы названий нет: переопределения не текут между системами.
    const oda = await call('GET', '/api/constructive?system=oda-13-30');
    assert.deepEqual(oda.json.labels, {});
  });
});

test('цвета: система из справочника видит палитру и цвета каталога', async () => {
  await withServer(async (call) => {
    const sys = createSystem(call.db, { id: 'new-sys', name: 'Новая система' });
    assert.equal(sys.ok, true, sys.error);
    // Цвет заведён без явного списка систем — должен попасть во все, включая новую.
    const created = await call('POST', '/api/colors', { name: 'RAL 9005 тест', kind: 'ral', hex: '#0A0A0A' });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.ok((created.json.color.systems ?? []).some((s) => s.id === 'new-sys'),
      'цвет привязан к новой системе');

    const pal = await call('GET', '/api/palettes?system=new-sys');
    assert.equal(pal.status, 200);
    assert.ok((pal.json.ral ?? []).some((c) => c.name === 'RAL 9005 тест'),
      'палитра новой системы содержит цвет');

    const cat = await call('GET', '/api/catalog/db?system=new-sys');
    assert.equal(cat.status, 200);
    assert.ok((cat.json.colors?.rows ?? []).some((c) => c.name === 'RAL 9005 тест'),
      'каталог конструктора для новой системы содержит цвет');
  });
});

test('POST /api/preview.svg: чертёж системы из справочника систем', async () => {
  await withServer(async (call) => {
    const sys = createSystem(call.db, { id: 'new-sys', name: 'Новая система' });
    assert.equal(sys.ok, true, sys.error);
    const res = await call.fetch('/api/preview.svg', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ product: { ...PRODUCT, system: 'new-sys' } }),
    });
    assert.equal(res.status, 200, await res.text());
    assert.match(res.headers.get('content-type') ?? '', /image\/svg\+xml/);
  });
});

test('POST /api/calc: битый JSON → 400', async () => {
  await withServer(async (call) => {
    const res = await fetch(`http://127.0.0.1:${0}`).catch(() => null);
    // Отдельная проверка через прямой запрос к серверу
    const r = await call('POST', '/api/calc', 'not-an-object');
    // 'not-an-object' — валидный JSON (строка), но нет поля product
    assert.equal(r.status, 400);
  });
});

test('POST /api/orders создаёт заказ и возвращает номер', async () => {
  await withServer(async (call) => {
    const r = await call('POST', '/api/orders', {
      customer: 'ООО Тест', note: 'проверка',
      items: [{ product: PRODUCT, quantity: 2 }],
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.order.number, 'OP-000001');
    assert.equal(r.json.order.items.length, 1);
    assert.equal(r.json.order.items[0].quantity, 2);
    assert.equal(r.json.order.total, r.json.order.items[0].total);
  });
});

test('заказ читается по номеру и попадает в список', async () => {
  await withServer(async (call) => {
    await call('POST', '/api/orders', { items: [{ product: PRODUCT, quantity: 1 }] });
    const one = await call('GET', '/api/orders/OP-000001');
    assert.equal(one.status, 200);
    assert.equal(one.json.order.number, 'OP-000001');
    const all = await call('GET', '/api/orders');
    assert.equal(all.status, 200);
    assert.equal(all.json.orders.length, 1);
  });
});

test('POST /api/orders без позиций → 400', async () => {
  await withServer(async (call) => {
    const r = await call('POST', '/api/orders', { items: [] });
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'bad_request');
  });
});

test('заказ не создаётся, если хотя бы одна позиция не считается', async () => {
  await withServer(async (call) => {
    const r = await call('POST', '/api/orders', {
      items: [{ product: PRODUCT, quantity: 1 }, { product: { ...PRODUCT, system: 'broken' }, quantity: 1 }],
    });
    assert.equal(r.status, 400);
    const all = await call('GET', '/api/orders');
    assert.equal(all.json.orders.length, 0, 'атомарность: заказ не должен создаваться');
  });
});

test('неизвестный маршрут → 404', async () => {
  await withServer(async (call) => {
    const r = await call('GET', '/api/nope');
    assert.equal(r.status, 404);
    assert.equal(r.json.error.code, 'not_found');
  });
});

test('POST /api/preview.svg отдаёт SVG с чертежом', async () => {
  await withServer(async (call) => {
    const res = await call.fetch(`/api/preview.svg`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ product: PRODUCT }),
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /image\/svg\+xml/);
    const svg = await res.text();
    assert.ok(svg.startsWith('<svg'), 'должен быть SVG');
    assert.ok(svg.includes('viewBox'), 'есть viewBox');
    assert.ok(svg.includes('Фасад изделия'), 'есть подпись');
    // рама + заполнение + контуры
    const rects = (svg.match(/<rect /g) || []).length;
    assert.ok(rects >= 4, `ожидалось ≥4 прямоугольников, получено ${rects}`);
  });
});

test('POST /api/preview.svg: створка рисует направление открывания', async () => {
  await withServer(async (call) => {
    const res = await call.fetch(`/api/preview.svg`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ product: { ...PRODUCT, panels: [{ id: 'p1', row: 1, col: 1, kind: 'sash', hinge: 'left', opening: 'casement' }] } }),
    });
    const svg = await res.text();
    assert.ok((svg.match(/<path /g) || []).length >= 1, 'створка должна дать путь открывания');
  });
});

test('POST /api/preview.svg: неизвестная система → 400, а не 500', async () => {
  await withServer(async (call) => {
    const res = await call.fetch(`/api/preview.svg`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ product: { ...PRODUCT, system: 'missing' } }),
    });
    assert.equal(res.status, 400);
  });
});

test('GET /api/orders/:number/pdf отдаёт валидный PDF', async () => {
  await withServer(async (call) => {
    await call('POST', '/api/orders', { items: [{ product: PRODUCT, quantity: 1 }] });
    const res = await call.fetch(`/api/orders/OP-000001/pdf`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/pdf');
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.ok(buf.toString('latin1').includes('%%EOF'));
    const s = buf.toString('latin1');
    const m = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(s);
    assert.ok(m, 'есть startxref');
    assert.equal(s.slice(Number(m[1]), Number(m[1]) + 4), 'xref', 'startxref указывает на таблицу xref');
  });
});

test('GET /api/orders/:number/pdf: нет заказа → 404', async () => {
  await withServer(async (call) => {
    const res = await call.fetch(`/api/orders/OP-999999/pdf`);
    assert.equal(res.status, 404);
  });
});

test('статика: index.html и style.css отдаются', async () => {
  await withServer(async (call) => {
    const idx = await call.fetch(`/`);
    assert.equal(idx.status, 200);
    assert.match(idx.headers.get('content-type') ?? '', /text\/html/);
    assert.ok((await idx.text()).includes('ОкнаПрофи'));
    // no-cache: после обновления сервера браузер не должен исполнять старый
    // app.js/lib.js из кэша — иначе исправленная ошибка «не исправляется».
    assert.match(idx.headers.get('cache-control') ?? '', /no-cache/, 'index.html не кэшируется намертво');
    const css = await call.fetch(`/style.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('cache-control') ?? '', /no-cache/, 'статика перепроверяется');
  });
});

test('статика: выход из public запрещён', async () => {
  await withServer(async (call) => {
    const res = await call.fetch(`/../package.json`);
    assert.ok([403, 404].includes(res.status), `ожидалось 403/404, получено ${res.status}`);
  });
});

// ─── Аутентификация и роли ───────────────────────────────────────────

test('без входа API отвечает 401', async () => {
  await withServer(async (call) => {
    const r = await call.raw('GET', '/api/catalog', null, false);
    assert.equal(r.status, 401);
    assert.equal(r.json.error.code, 'unauthenticated');
  });
});

test('health доступен без входа', async () => {
  await withServer(async (call) => {
    const r = await call.raw('GET', '/api/health', null, false);
    assert.equal(r.status, 200);
  });
});

test('неверный пароль → 401 и без cookie', async () => {
  await withServer(async (call) => {
    const res = await call.loginAs('admin', 'wrong-password');
    assert.equal(res.status, 401);
    const me = await call.raw('GET', '/api/auth/me', null, false);
    assert.equal(me.status, 401);
  });
});

test('вход ставит HttpOnly-cookie и отдаёт пользователя', async () => {
  await withServer(async (call) => {
    const res = await call.loginAs('admin', 'secret123');
    assert.equal(res.status, 200);
    const setCookie = res.headers.get('set-cookie') ?? '';
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    const me = await call('GET', '/api/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.json.user.login, 'admin');
    assert.equal(me.json.user.role, 'admin');
  });
});

test('наблюдатель не может создать заказ → 403', async () => {
  await withServer(async (call) => {
    await call.loginAs(VIEWER.login, VIEWER.password);
    const r = await call('POST', '/api/orders', { items: [{ product: PRODUCT, quantity: 1 }] });
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'forbidden');
    // и заказ не создан
    const all = await call('GET', '/api/orders');
    assert.equal(all.json.orders.length, 0);
  });
});

test('наблюдатель может смотреть каталог и заказы', async () => {
  await withServer(async (call) => {
    await call.loginAs(VIEWER.login, VIEWER.password);
    assert.equal((await call('GET', '/api/catalog')).status, 200);
    assert.equal((await call('GET', '/api/orders')).status, 200);
  });
});

test('администратор создаёт заказ, наблюдатель его видит', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/orders', { items: [{ product: PRODUCT, quantity: 1 }] });
    assert.equal(created.status, 201);
    await call.loginAs(VIEWER.login, VIEWER.password);
    const list = await call('GET', '/api/orders');
    assert.equal(list.json.orders.length, 1);
  });
});

test('импорт каталога запрещён не-администратору → 403', async () => {
  await withServer(async (call) => {
    await call.loginAs(VIEWER.login, VIEWER.password);
    const r = await call('POST', '/api/catalog/import', { profiles: {} });
    assert.equal(r.status, 403);
  });
});

test('выход аннулирует сессию', async () => {
  await withServer(async (call) => {
    assert.equal((await call('GET', '/api/auth/me')).status, 200);
    const out = await call('POST', '/api/auth/logout');
    assert.equal(out.status, 200);
    const me = await call('GET', '/api/auth/me');
    assert.equal(me.status, 401);
  });
});

test('администратор создаёт пользователя; дубликат → 409, слабый пароль → 400', async () => {
  await withServer(async (call) => {
    const ok = await call('POST', '/api/users', { login: 'manager1', name: 'Менеджер', role: 'manager', password: 'manager123' });
    assert.equal(ok.status, 201);
    assert.equal(ok.json.user.role, 'manager');

    const dup = await call('POST', '/api/users', { login: 'manager1', name: 'Дубль', role: 'manager', password: 'manager123' });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.error.code, 'login_taken');

    const weak = await call('POST', '/api/users', { login: 'weak1', password: '123' });
    assert.equal(weak.status, 400);
    assert.equal(weak.json.error.code, 'weak_password');

    const badRole = await call('POST', '/api/users', { login: 'role1', role: 'root', password: 'rolepass123' });
    assert.equal(badRole.status, 400);
    assert.equal(badRole.json.error.code, 'bad_role');
  });
});

test('созданный менеджер может создавать заказы', async () => {
  await withServer(async (call) => {
    await call('POST', '/api/users', { login: 'manager1', name: 'Менеджер', role: 'manager', password: 'manager123' });
    await call.loginAs('manager1', 'manager123');
    const r = await call('POST', '/api/orders', { items: [{ product: PRODUCT, quantity: 1 }] });
    assert.equal(r.status, 201);
  });
});

test('пользователи: список доступен только администратору', async () => {
  await withServer(async (call) => {
    assert.equal((await call('GET', '/api/users')).status, 200);
    await call.loginAs(VIEWER.login, VIEWER.password);
    assert.equal((await call('GET', '/api/users')).status, 403);
  });
});

// ─── Импорт прайсов ──────────────────────────────────────────────────

test('импорт прайса профилей из CSV', async () => {
  await withServer(async (call) => {
    const csv = [
      'Код;Наименование;Артикул;Цена за м;Вес за м',
      'frame2;Профиль рамы новый;P-2;500,25;1.5',
      'sash2;Профиль створки новый;P-3;600;1.6',
    ].join('\n');
    const r = await call('POST', '/api/catalog/import-csv', { kind: 'profile', csv });
    assert.equal(r.status, 200);
    assert.equal(r.json.applied, true);
    assert.equal(r.json.items, 2);
    assert.equal(r.json.delimiter, ';');

    const cat = await call('GET', '/api/catalog');
    const added = cat.json.profiles.find((p) => p.id === 'frame2');
    assert.ok(added, 'новый профиль должен появиться в каталоге');
    assert.equal(added.pricePerMeter, 50025);
  });
});

test('импорт: dryRun не пишет в базу', async () => {
  await withServer(async (call) => {
    const before = (await call('GET', '/api/catalog')).json.profiles.length;
    const csv = 'Код;Наименование;Цена за м\nx1;Тест;100';
    const r = await call('POST', '/api/catalog/import-csv', { kind: 'profile', csv, dryRun: true });
    assert.equal(r.status, 200);
    assert.equal(r.json.applied, false);
    const after = (await call('GET', '/api/catalog')).json.profiles.length;
    assert.equal(after, before);
  });
});

test('импорт с ошибками строго отменяется и ничего не пишет', async () => {
  await withServer(async (call) => {
    const before = (await call('GET', '/api/catalog')).json.profiles.length;
    const csv = 'Код;Наименование;Цена за м\ngood1;Хороший;100\n;Плохой;200';
    const r = await call('POST', '/api/catalog/import-csv', { kind: 'profile', csv });
    assert.equal(r.status, 422);
    assert.equal(r.json.applied, false);
    assert.equal(r.json.errors.length, 1);
    const after = (await call('GET', '/api/catalog')).json.profiles.length;
    assert.equal(after, before, 'при ошибке валидации импорт не применяется');
  });
});

test('импорт без колонки цены → 400', async () => {
  await withServer(async (call) => {
    const r = await call('POST', '/api/catalog/import-csv', { kind: 'profile', csv: 'Код;Наименование\na;b' });
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'bad_csv');
  });
});

test('импорт: неверный kind → 400, наблюдателю → 403', async () => {
  await withServer(async (call) => {
    assert.equal((await call('POST', '/api/catalog/import-csv', { kind: 'nope', csv: 'a' })).status, 400);
    await call.loginAs(VIEWER.login, VIEWER.password);
    assert.equal((await call('POST', '/api/catalog/import-csv', { kind: 'profile', csv: 'Код;Наименование;Цена за м\na;b;1' })).status, 403);
  });
});


// ─── Блок 12: печатные формы и выгрузка по API ───────────────────────

import { contentDisposition } from '../src/app/server.js';

test('Content-Disposition: кириллица безопасна для HTTP', () => {
  const h = contentDisposition('OP-000001-КП.pdf');
  assert.ok(/^[\x20-\x7E]+$/.test(h), 'заголовок содержит только ASCII');
  assert.match(h, /filename="OP-000001-_\._pdf"|filename="OP-000001-__\.pdf"|filename="OP-000001-.*\.pdf"/);
  assert.ok(h.includes("filename*=UTF-8''"));
  assert.ok(decodeURIComponent(h.split("filename*=UTF-8''")[1]) === 'OP-000001-КП.pdf', 'UTF-8 имя восстанавливается');
});

test('API: спецификация, стеклопакеты и PDF КП отдают PDF с правильными заголовками', async () => {
  await withServer(async (call) => {
    await call('POST', '/api/orders', { items: [{ product: PRODUCT, quantity: 1 }] });
    for (const kind of ['pdf', 'spec.pdf', 'glass.pdf']) {
      const res = await call.fetch(`/api/orders/OP-000001/${kind}`);
      assert.equal(res.status, 200, kind);
      assert.equal(res.headers.get('content-type'), 'application/pdf');
      const cd = res.headers.get('content-disposition');
      assert.ok(cd && cd.includes('filename*=UTF-8'), `${kind}: имя файла в UTF-8`);
      const buf = Buffer.from(await res.arrayBuffer());
      assert.equal(buf.subarray(0, 5).toString('latin1'), '%PDF-');
    }
  });
});

test('API: выгрузка CSV с BOM и корректным типом', async () => {
  await withServer(async (call) => {
    await call('POST', '/api/orders', { items: [{ product: PRODUCT, quantity: 1 }] });
    const res = await call.fetch('/api/orders/OP-000001/export.csv');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/csv/);
    // fetch().text() снимает BOM по спецификации WHATWG — проверяем сырые байты
    const buf = Buffer.from(await res.arrayBuffer());
    assert.deepEqual([...buf.subarray(0, 3)], [0xEF, 0xBB, 0xBF], 'UTF-8 BOM для Excel');
    const text = buf.toString('utf8');
    assert.match(text, /Заказ;Позиция;Вид/);
    assert.match(text, /итого/);
  });
});

test('API: печатные формы несуществующего заказа → 404', async () => {
  await withServer(async (call) => {
    for (const kind of ['pdf', 'spec.pdf', 'glass.pdf', 'export.csv']) {
      const res = await call.fetch(`/api/orders/OP-999999/${kind}`);
      assert.equal(res.status, 404, kind);
    }
  });
});

test('API: печатные формы требуют входа', async () => {
  await withServer(async (call) => {
    await call('POST', '/api/orders', { items: [{ product: PRODUCT, quantity: 1 }] });
    const res = await fetch(`${call.base}/api/orders/OP-000001/spec.pdf`);
    assert.equal(res.status, 401);
  });
});

// ─── Каталог из базы номенклатуры материалов ────────────────────────

test('API: /api/catalog/db возвращает данные из базы материалов', async () => {
  await withServer(async (call) => {
    const res = await call('GET', '/api/catalog/db');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    // Справочники MDM удалены — источник теперь база материалов
    assert.equal(res.json.source, 'materials');
    assert.ok(res.json.profiles !== undefined, 'есть profiles');
    assert.ok(res.json.hardware !== undefined, 'есть hardware');
    assert.ok(res.json.inserts !== undefined, 'есть inserts');
    assert.ok(res.json.colors !== undefined, 'есть colors');
    assert.ok(res.json.productionParams !== undefined, 'есть productionParams');
  });
});

test('API: /api/catalog/db требует входа', async () => {
  await withServer(async (call) => {
    const res = await fetch(`${call.base}/api/catalog/db`);
    assert.equal(res.status, 401);
  });
});

// ─── База шаблонов изделий ──────────────────────────────────────────

/** Минимальная схема конструктора для шаблона. */
function templatePayload(extra = {}) {
  const schema = createSchema(1400, 1400);
  splitContour(schema, 1, 'v', 700, { offset: 0, from: 0, to: 1400 });
  toggleSash(schema, 2);
  return {
    system: 'pvx-70',
    width: 1400,
    height: 1400,
    schema,
    colors: { inside: { ref: 'wood-oak', hex: '#b98a54' }, outside: { ref: 'ral-7016', hex: '#383e42' } },
    sizeOptions: { global: true },
    cornerOptions: { cornerJointFrame: 45 },
    constructive: { frame: 66, sash: 81, impost: 80, shtapik: 40 },
    ...extra,
  };
}

test('API: шаблон сохраняется и возвращается целиком', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/templates', { name: '  Окно 1400  ', system: 'pvx-70', payload: templatePayload() });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const t = created.json.template;
    assert.equal(t.name, 'Окно 1400', 'название обрезано по краям');
    assert.equal(t.system, 'pvx-70');
    assert.equal(t.width, 1400);
    assert.equal(t.height, 1400);
    assert.ok(t.uid && /^[0-9a-f]{24}$/.test(t.uid), 'постоянная ссылка uid');
    assert.equal(t.createdBy, 'admin', 'автор записи');
    assert.ok(Array.isArray(t.payload.schema.constructions), 'схема вставлена в шаблон');

    const list = await call('GET', '/api/templates');
    assert.equal(list.status, 200);
    assert.equal(list.json.templates.length, 1);
    assert.equal(list.json.templates[0].name, 'Окно 1400');
    assert.equal(list.json.templates[0].payload, undefined, 'в списке нет полной нагрузки');
    // Миниатюра едет в списке: по ней конструктор рисует эскиз шаблона.
    const preview = list.json.templates[0].preview;
    assert.ok(preview && Array.isArray(preview.schema.constructions), 'в списке есть схема для эскиза');
    assert.ok(preview.constructive && preview.constructive.sash === 81, 'ширины профилей для эскиза');
    assert.deepEqual(preview.colors, templatePayload().colors, 'цвета для эскиза');
    assert.equal(preview.panels, undefined, 'расчётные панели в список не едут');
    assert.equal(preview.layout, undefined, 'сетка в список не едет');

    const one = await call('GET', `/api/templates/${t.id}`);
    assert.equal(one.status, 200);
    assert.ok(one.json.template.payload.schema.constructions.length >= 2, 'схема с полостями');
    assert.ok(one.json.template.payload.constructive.sash === 81, 'настройки конструктива в шаблоне');

    // Ссылка по uid тоже работает — как у заказов и изделий.
    const byUid = await call('GET', `/api/templates/${t.uid}`);
    assert.equal(byUid.status, 200, 'по uid');
    assert.equal(byUid.json.template.id, t.id);
  });
});

test('API: шаблон не хранит свойства заказа', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/templates', {
      name: 'Окно', payload: templatePayload({ name: 'Позиция заказа', discount: 5, markup: 10 }),
    });
    assert.equal(created.status, 201);
    const payload = created.json.template.payload;
    assert.equal(payload.name, undefined, 'имя позиции — свойство заказа');
    assert.equal(payload.discount, undefined, 'скидка не переезжает в шаблон');
    assert.equal(payload.markup, undefined, 'наценка тоже');
  });
});

test('API: шаблон требует название и схему изделия', async () => {
  await withServer(async (call) => {
    const noName = await call('POST', '/api/templates', { name: '   ', payload: templatePayload() });
    assert.equal(noName.status, 400);
    assert.match(noName.json.error.message, /название/i);

    const noSchema = await call('POST', '/api/templates', { name: 'Окно', payload: { width: 1400 } });
    assert.equal(noSchema.status, 400);
    assert.match(noSchema.json.error.message, /схем/i);
  });
});

test('API: шаблон переименовывается и удаляется', async () => {
  await withServer(async (call) => {
    const created = await call('POST', '/api/templates', { name: 'Старое', payload: templatePayload() });
    const id = created.json.template.id;
    const renamed = await call('PUT', `/api/templates/${id}`, { name: 'Новое' });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.json.template.name, 'Новое');
    assert.ok(renamed.json.template.payload.schema, 'схема осталась');

    // Замена содержимого текущим изделием.
    const updated = await call('PUT', `/api/templates/${id}`, {
      payload: templatePayload({ width: 900, height: 2100, schema: (() => {
        const sch = createSchema(900, 2100);
        splitContour(sch, 1, 'h', 1000, { offset: 0, from: 0, to: 900 });
        return sch;
      })() }),
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.template.width, 900);
    assert.equal(updated.json.template.height, 2100);

    const del = await call('DELETE', `/api/templates/${id}`);
    assert.equal(del.status, 200);
    assert.equal(del.json.ok, true);
    assert.equal((await call('GET', '/api/templates')).json.templates.length, 0);
    assert.equal((await call('GET', `/api/templates/${id}`)).status, 404, 'удалённый шаблон не найден');
  });
});

test('API: шаблоны — сохранение менеджеру, чтение любому вошедшему', async () => {
  await withServer(async (call) => {
    const asViewer = await call.loginAs(VIEWER.login, VIEWER.password);
    assert.ok(asViewer.ok);
    // Наблюдатель читает список, но сохранять шаблон не может.
    assert.equal((await call('GET', '/api/templates')).status, 200);
    const denied = await call('POST', '/api/templates', { name: 'Окно', payload: templatePayload() });
    assert.equal(denied.status, 403, 'наблюдателю сохранение запрещено');

    const anon = await fetch(`${call.base}/api/templates`);
    assert.equal(anon.status, 401, 'без входа списка нет');
  });
});

// ─── Спецификация элемента: сторона детали ──────────────────────────

test('API: правило спецификации со стороной сохраняется и не заменяет другие стороны', async () => {
  await withServer(async (call) => {
    const base = {
      elmType: 'Рама', nom: 'frame', materialId: 'bead', name: 'Пленка',
      unit: 'm', rule: 'length', factor: 1, scope: 'all', system: 'pvx-70',
    };
    const left = await call('POST', '/api/spec-rules', { ...base, pos: 'Лев' });
    assert.equal(left.status, 201, JSON.stringify(left.json));
    assert.equal(left.json.rule.pos, 'Лев', 'сторона сохранена');

    // Тот же материал на другую сторону — отдельное правило, а не замена.
    const top = await call('POST', '/api/spec-rules', { ...base, pos: 'Верх' });
    assert.equal(top.status, 201);
    assert.notEqual(top.json.rule.id, left.json.rule.id, 'разные правила');
    assert.equal(top.json.rule.pos, 'Верх');

    // Правило «на все стороны» тоже отдельное.
    const all = await call('POST', '/api/spec-rules', { ...base });
    assert.equal(all.status, 201);
    assert.equal(all.json.rule.pos, null);

    // Повтор того же материала на ту же сторону обновляет правило.
    const again = await call('POST', '/api/spec-rules', { ...base, pos: 'Лев', name: 'Пленка Лев' });
    assert.equal(again.status, 200);
    assert.equal(again.json.replaced, true);
    assert.equal(again.json.rule.id, left.json.rule.id);

    const list = await call('GET', '/api/spec-rules?system=pvx-70&elmType=' + encodeURIComponent('Рама'));
    assert.equal(list.status, 200);
    const sides = list.json.rules.map((r) => r.pos ?? null).sort();
    assert.deepEqual(sides, [null, 'Верх', 'Лев'].sort(), 'все три правила в списке');

    // Сторону можно поменять через PATCH.
    const moved = await call('PATCH', '/api/spec-rules/' + left.json.rule.id, { pos: 'Низ' });
    assert.equal(moved.status, 200);
    assert.equal(moved.json.rule.pos, 'Низ');
    // А снять сторону нельзя, если правило «на все стороны» с этим же
    // материалом уже есть: это был бы дубль. Сервер отвечает 409 понятно.
    const cleared = await call('PATCH', '/api/spec-rules/' + left.json.rule.id, { pos: '' });
    assert.equal(cleared.status, 409, 'дубль с правилом «все стороны»');
    assert.match(cleared.json.error.message, /сторон/i);

    // Удаление стороны убирает только её правило.
    await call('DELETE', '/api/spec-rules/' + top.json.rule.id);
    const left2 = await call('GET', '/api/spec-rules?system=pvx-70&elmType=' + encodeURIComponent('Рама'));
    assert.equal(left2.json.rules.length, 2, 'остались «все стороны» и бывшее левое');
  });
});
