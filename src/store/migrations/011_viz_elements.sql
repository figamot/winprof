-- ============================================================================
--  Элементы визуализации чертежа (ручки, петли, маркеры заполнений).
--
--  Раньше это был справочник MDM cat.elm_visualization. Таблица удалена,
--  но сами элементы нужны: по ним SVG-чертёж рисует ручки и петли.
--  Поэтому заводим собственную таблицу и переносим данные скриптом
--  bin/migrate-materials.mjs.
-- ============================================================================

CREATE TABLE IF NOT EXISTS viz_elements (
  ref TEXT PRIMARY KEY,
  code TEXT,                          -- прежний id (000000009)
  name TEXT NOT NULL,
  -- Имя, по которому элемент ищут в коде: «Ручка_нажимная», «Стеклопакет»
  predefined_name TEXT,
  -- SVG path или JSON-описание линии
  svg_path TEXT,
  rotate REAL NOT NULL DEFAULT 0,
  offset REAL NOT NULL DEFAULT 0,
  side TEXT,
  elm_side INTEGER NOT NULL DEFAULT 0,   -- 0 изнутри, 1 снаружи, -1 обе
  cx REAL NOT NULL DEFAULT 0,
  cy REAL NOT NULL DEFAULT 0,
  angle_hor REAL NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 0,
  mode INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_viz_predefined ON viz_elements(predefined_name);
CREATE INDEX IF NOT EXISTS idx_viz_name ON viz_elements(name);
