-- ============================================================================
--  Системы: профильная система как единица производства.
--
--  До этой миграции всё производство было «одно на всех»: один набор настроек
--  конструктива, один справочник материалов, один каталог фурнитуры. На деле
--  дерево-алюминиевое окно (ОДА 13/30) и ПВХ 70 мм — это разные производства:
--  у них разные ширины профилей, разные материалы, разная фурнитура и разные
--  цвета. Считать ПВХ по настройкам дерева нельзя.
--
--  Система объединяет:
--    • настройки конструктора  — constructive_settings / constructive_colors;
--    • материалы и цвета       — system_items (ссылки на mat_items);
--    • фурнитуру               — system_furniture (ссылки на furn_sets).
--
--  Связи «многие ко многим»: один и тот же материал, цвет или комплект
--  фурнитуры может использоваться в нескольких системах (уплотнитель,
--  крепёж, ручка встречаются и в дереве, и в ПВХ).
-- ============================================================================

-- ── Системы ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS systems (
  id              TEXT PRIMARY KEY,
  -- Артикул системы: короткий машинный код, необязательный
  code            TEXT,
  name            TEXT NOT NULL,
  note            TEXT,
  is_active       INTEGER NOT NULL DEFAULT 1,
  sorting         INTEGER NOT NULL DEFAULT 100,
  -- Пределы системы: минимальные габариты изделия и максимальный вес створки.
  -- Это ограничения производства, а не размеры профилей — те лежат в
  -- constructive_settings и правятся панелью конструктива.
  min_width       INTEGER NOT NULL DEFAULT 0,
  min_height      INTEGER NOT NULL DEFAULT 0,
  max_sash_weight INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Артикул уникален, но может отсутствовать: у систем, заведённых миграцией
-- из старых данных, его нет. Частичный индекс разрешает много NULL.
CREATE UNIQUE INDEX IF NOT EXISTS idx_systems_code ON systems(code) WHERE code IS NOT NULL;

-- ── Материалы и цвета системы ──────────────────────────────────────────────
--
-- Цвета — это тоже материалы (группа «Цвета и покрытия»), поэтому отдельной
-- таблицы для них нет: одна связь покрывает и профили, и заполнения, и RAL с
-- Sikkens. Иначе пришлось бы держать две почти одинаковые таблицы и помнить,
-- в какую класть цвет.
CREATE TABLE IF NOT EXISTS system_items (
  system_id TEXT NOT NULL REFERENCES systems(id) ON DELETE CASCADE,
  item_id   TEXT NOT NULL REFERENCES mat_items(id) ON DELETE CASCADE,
  PRIMARY KEY (system_id, item_id)
);

CREATE INDEX IF NOT EXISTS idx_system_items_item ON system_items(item_id);

-- ── Фурнитура системы ──────────────────────────────────────────────────────
--
-- Ссылка идёт на узел каталога фурнитуры (furn_sets), а не на отдельную
-- деталь состава: в конструкторе выбирают пресет, а состав набора — его
-- внутреннее дело. Поэтому система «владеет» пресетами и наборами, а детали
-- приезжают вместе с ними.
CREATE TABLE IF NOT EXISTS system_furniture (
  system_id TEXT NOT NULL REFERENCES systems(id) ON DELETE CASCADE,
  set_ref   TEXT NOT NULL REFERENCES furn_sets(ref) ON DELETE CASCADE,
  PRIMARY KEY (system_id, set_ref)
);

CREATE INDEX IF NOT EXISTS idx_system_furniture_set ON system_furniture(set_ref);

-- ── Перенос существующих данных ────────────────────────────────────────────
--
-- Системы, которые уже были в работе. Обе известны из данных:
--   oda-13-30 — умолчание движка (DEFAULT_PROFILE_SYSTEM), на него ссылаются
--               32 сохранённые позиции заказов;
--   pvx-70    — запись таблицы profile_system, на неё ссылаются 5 позиций.
-- Заводим их с теми же идентификаторами: ссылки в сохранённых заказах
-- (spec.system) должны остаться рабочими.
INSERT OR IGNORE INTO systems (id, name, note, sorting)
VALUES ('oda-13-30', 'ОДА 13/30',
  'Дерево-алюминиевая система. Система по умолчанию: сюда перенесены материалы, фурнитура и настройки, заведённые до появления систем.',
  10);

INSERT OR IGNORE INTO systems (id, name, note, sorting)
SELECT ps.id, ps.name,
  'Система перенесена из прежнего справочника профильных систем.',
  20
FROM profile_system ps
WHERE NOT EXISTS (SELECT 1 FROM systems s WHERE s.id = ps.id);

-- ── Настройки конструктива становятся настройками системы ──────────────────
--
-- Ключ таблицы был «key», становится «(system_id, key)». Значения копируем в
-- КАЖДУЮ систему: до миграции они были общими, и если бы у новой системы
-- настроек не оказалось, конструктор считал бы её по встроенным дефолтам
-- движка (рама 78 вместо 66) — то есть миграция изменила бы результат.
--
-- system_id имеет DEFAULT: старый код и старые выгрузки, вставляющие
-- (key, value, updated_at), продолжают работать и попадают в систему по
-- умолчанию. Это осознанная совместимость, а не небрежность.
CREATE TABLE constructive_settings_new (
  system_id  TEXT NOT NULL DEFAULT 'oda-13-30' REFERENCES systems(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  value      REAL NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (system_id, key)
);

INSERT INTO constructive_settings_new (system_id, key, value, updated_at)
SELECT s.id, cs.key, cs.value, cs.updated_at
FROM constructive_settings cs CROSS JOIN systems s;

DROP TABLE constructive_settings;
ALTER TABLE constructive_settings_new RENAME TO constructive_settings;

CREATE TABLE constructive_colors_new (
  system_id  TEXT NOT NULL DEFAULT 'oda-13-30' REFERENCES systems(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  value      TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (system_id, key)
);

INSERT INTO constructive_colors_new (system_id, key, value, updated_at)
SELECT s.id, cc.key, cc.value, cc.updated_at
FROM constructive_colors cc CROSS JOIN systems s;

DROP TABLE constructive_colors;
ALTER TABLE constructive_colors_new RENAME TO constructive_colors;

-- ── Материалы и фурнитура достаются всем существующим системам ─────────────
--
-- До систем справочники были общими, поэтому привязываем их ко всем системам
-- сразу: так миграция ничего не меняет в расчётах и печати. Дальше
-- пользователь сам разложит материалы по системам в карточках.
INSERT OR IGNORE INTO system_items (system_id, item_id)
SELECT s.id, m.id FROM systems s CROSS JOIN mat_items m;

INSERT OR IGNORE INTO system_furniture (system_id, set_ref)
SELECT s.id, f.ref FROM systems s CROSS JOIN furn_sets f;
