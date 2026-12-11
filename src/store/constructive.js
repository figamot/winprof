/**
 * Настройки конструктива из базы.
 *
 * Ширины профилей, зазоры, правила обрезки углов и габарита живут не в
 * справочнике материалов, а в таблице `constructive_settings` — это настройки
 * всего производства, одни на всех. Движок (`schemaBuilder`) хранит их в
 * модульном состоянии, поэтому перед любой работой с геометрией их надо
 * применить: иначе расчёт пойдёт по дефолтам и результат разойдётся с тем,
 * что видит пользователь в конструкторе.
 *
 * Раньше функция жила внутри server.js. Она понадобилась ещё и печати (КП
 * рисует эскизы тем же движком), а импортировать её из server.js нельзя:
 * server.js сам импортирует print/documents.js, получился бы цикл. Поэтому
 * вынесена в отдельный модуль.
 */

import * as coreEngine from '../core/schemaBuilder.js';

/** Ключи правил обрезки углов (дерево и накладки). */
export const CORNER_KEYS = [
  'cornerJointFrame', 'cornerJointSash', 'cornerCutFrame', 'cornerCutSash',
  'cornerJointFrameOnlay', 'cornerJointSashOnlay',
  'cornerCutFrameOnlay', 'cornerCutSashOnlay',
];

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
 * @returns {boolean} удалось ли прочитать настройки
 */
export function applyConstructiveFromDb(db, engine = coreEngine) {
  try {
    const rows = db.prepare('SELECT key, value FROM constructive_settings').all();
    if (!rows.length) return false;
    const values = {};
    for (const r of rows) {
      const n = Number(r.value);
      if (Number.isFinite(n)) values[r.key] = n;
    }
    engine.setConstructive(values);
    // Габарит и площадь — не размер профиля, а правило расчёта: отдельное
    // состояние, но хранится в той же таблице настроек.
    if ('attachInSize' in values) engine.setSizeOptions({ attachInSize: values.attachInSize });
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
