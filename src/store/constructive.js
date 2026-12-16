/**
 * Настройки конструктива из базы.
 *
 * Ширины профилей, зазоры, правила обрезки углов и габарита живут не в
 * справочнике материалов, а в таблице `constructive_settings` — это настройки
 * производства. Производств может быть несколько (системы: ОДА 13/30,
 * ПВХ 70 мм…), поэтому настройки привязаны к системе: ключ таблицы — пара
 * «система + ключ».
 *
 * Движок (`schemaBuilder`) хранит их в модульном состоянии, поэтому перед
 * любой работой с геометрией их надо применить: иначе расчёт пойдёт по
 * дефолтам и результат разойдётся с тем, что видит пользователь в
 * конструкторе. Для другой системы — применить её настройки, а не текущие.
 *
 * Раньше функция жила внутри server.js. Она понадобилась ещё и печати (КП
 * рисует эскизы тем же движком), а импортировать её из server.js нельзя:
 * server.js сам импортирует print/documents.js, получился бы цикл. Поэтому
 * вынесена в отдельный модуль.
 */

import * as coreEngine from '../core/schemaBuilder.js';
import { resolveSystemId } from './systems.js';

/** Ключи правил обрезки углов (дерево и накладки). */
export const CORNER_KEYS = [
  'cornerJointFrame', 'cornerJointSash', 'cornerCutFrame', 'cornerCutSash',
  'cornerJointFrameOnlay', 'cornerJointSashOnlay',
  'cornerCutFrameOnlay', 'cornerCutSashOnlay',
];

/**
 * Есть ли в таблице настроек колонка системы.
 *
 * Таблица `constructive_settings` была переделана миграцией 031: ключ стал
 * парой «система + ключ». Но базы, собранные до неё (минимальные схемы в
 * тестах, выгрузки прежних версий), содержат старую таблицу без этой колонки,
 * и запрос `WHERE system_id = ?` в них падает. Проверяем и читаем такую
 * таблицу целиком — в ней настройки одни на всех, то есть система по
 * умолчанию.
 *
 * @param {object} db
 * @returns {boolean}
 */
function hasSystemColumn(db) {
  try {
    const cols = db.prepare('PRAGMA table_info(constructive_settings)').all().map((r) => r.name);
    return cols.includes('system_id');
  } catch {
    return false;
  }
}

/**
 * Применить настройки конструктива из базы к состоянию движка.
 *
 * ВАЖНО про `engine`. Движок существует в двух экземплярах: `src/core/
 * schemaBuilder.js` (серверный расчёт) и его точная копия `public/
 * schemaBuilder.js` (тот, что грузит браузер и что использует рендерер
 * `public/schemaRender.js`). Это РАЗНЫЕ модули с независимым состоянием:
 * `setConstructive` в одном не меняет `PROFILE_WIDTHS` в другом.
 *
 * Поэтому печать эскизов обязана применять настройки к тому экземпляру, из
 * которого берёт `drawSchema`, иначе эскиз считается по дефолтам (рама 78
 * вместо 66, импост 118 вместо 80) и расходится с конструктором.
 *
 * Идемпотентна: повторный вызов с теми же данными ничего не меняет.
 * Ошибки не пробрасываются — если таблицы нет, остаются значения по умолчанию
 * (так бывает в тестах на чистой базе).
 *
 * @param {object} db — открытая база
 * @param {object} [engine] — модуль движка; по умолчанию серверный
 * @param {string} [systemId] — система; без неё берётся система по умолчанию
 * @returns {boolean} удалось ли прочитать настройки
 */
export function applyConstructiveFromDb(db, engine = coreEngine, systemId = null) {
  try {
    // Система не задана — значит запрос пришёл без неё (старый клиент,
    // печать старого заказа). Берём систему по умолчанию: раньше настройки
    // были одни на всех, и это ровно они.
    const sid = systemId ? resolveSystemId(db, systemId) : resolveSystemId(db, null);

    // Сначала возвращаем движок к встроенным значениям, потом накладываем
    // настройки системы.
    //
    // Без сброса настройки ПРОТЕКАЛИ между системами: `setConstructive`
    // обновляет только те ключи, что пришли, поэтому система без своего
    // «импост» унаследовала бы импост предыдущей системы. А движок один на
    // процесс и переиспользуется для всех расчётов — значит «у ПВХ импост 118,
    // потому что до него считали дерево» был реальным поведением.
    //
    // Сброс обязателен и по смыслу: система, у которой ключа нет, должна
    // считаться по дефолту движка, а не по чужому значению.
    engine.resetConstructive();
    engine.resetVisual();
    engine.resetSizeOptions();
    engine.resetCornerOptions();
    engine.resetOnlayOutlineOptions();

    // Таблица настроек могла быть создана до появления систем: там нет
    // колонки system_id, и запрос с ней падал бы. Такая база встречается в
    // тестах и в выгрузках прежних версий — читаем её целиком.
    const perSystem = hasSystemColumn(db);
    const rows = perSystem && sid
      ? db.prepare('SELECT key, value FROM constructive_settings WHERE system_id = ?').all(sid)
      : db.prepare('SELECT key, value FROM constructive_settings').all();
    if (!rows.length) return false;
    const values = {};
    for (const r of rows) {
      const n = Number(r.value);
      if (Number.isFinite(n)) values[r.key] = n;
    }
    engine.setConstructive(values);
    // Габарит и площадь, накладки снаружи — не размеры профиля, а правила
    // расчёта: отдельное состояние, но хранится в той же таблице настроек.
    // Передаём все известные движку ключи, чтобы новое правило не забылось.
    const size = {};
    for (const k of Object.keys(engine.SIZE_DEFAULTS || {})) {
      if (k in values) size[k] = values[k];
    }
    if (Object.keys(size).length) engine.setSizeOptions(size);
    // Соединение углов рамы, створки и их накладок — тоже правило расчёта,
    // а не размер. Галки «Обрезать по углу» лежат в той же группе: в базе они
    // хранятся числами 0/1, setCornerOptions сам приводит их к boolean.
    const corners = {};
    for (const k of CORNER_KEYS) {
      if (k in values) corners[k] = values[k];
    }
    if (Object.keys(corners).length) engine.setCornerOptions(corners);
    // Показ контура накладок на эскизе — настройка отображения, но лежит в той
    // же таблице: сохраняется той же кнопкой конструктива.
    if ('showOnlayOutline' in values) {
      engine.setOnlayOutlineOptions({ showOnlayOutline: values.showOnlayOutline });
    }
    return true;
  } catch {
    // Таблицы может не быть — остаются значения по умолчанию
    return false;
  }
}
