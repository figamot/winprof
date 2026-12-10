-- Каталог фурнитуры: наборы, состав и правила применимости.
--
-- Фурнитура окна — не одна позиция, а набор. Какой набор взять и что в него
-- входит, зависит от типа открывания, габаритов створки, её веса и стороны
-- петель. Раньше каталог лежал в mat_items плоским списком: 105 записей
-- VAR-* с кодом и названием, но без состава — посчитать по ним было нечего.
--
-- Здесь переносится структура эталонного каталога (cat.furns):
--   furn_sets          — наборы и папки фурнитурных систем
--   furn_spec          — состав набора (BOM)
--   furn_restrictions  — применимость строк состава по длине стороны
--   furn_open_tunes    — допустимость открывания на стороне
--
-- Источник данных — выгрузка scripts/dump-cat-furns.mjs, импорт —
-- scripts/import-furniture.mjs. Таблицы пересоздаются при импорте целиком:
-- каталог приходит из эталона, локальных правок в нём быть не должно.

-- ── Наборы и папки ──────────────────────────────────────────────────────────
--
-- Одна таблица на три уровня каталога: папка (is_folder=1) — фурнитурная
-- система, набор (is_set=1) — то, что разворачивается в спецификацию.
-- Записи с is_set=0 и is_folder=0 — узлы-пресеты типа открывания, состава не
-- имеют и нужны только как точки выбора в дереве.
CREATE TABLE IF NOT EXISTS furn_sets (
  ref             TEXT PRIMARY KEY,          -- UUID эталонной записи
  code            TEXT,                      -- артикул: VAR-00080, VAR000007
  name            TEXT NOT NULL,
  parent_ref      TEXT,                      -- папка-система
  -- Название системы продублировано: без него список наборов пришлось бы
  -- склеивать с деревом на каждом запросе ради одной подписи.
  system_name     TEXT,
  is_folder       INTEGER NOT NULL DEFAULT 0,
  is_set          INTEGER NOT NULL DEFAULT 1,
  open_type       TEXT,                      -- Глухое, Поворотное, Поворотно-откидное…
  flap_weight_max REAL,                      -- предел веса створки, кг
  side_count      INTEGER,                   -- число сторон запирания
  handle_side     INTEGER,
  left_right      INTEGER,                   -- сторона петель: 0/1
  is_sliding      INTEGER NOT NULL DEFAULT 0,
  applying        INTEGER NOT NULL DEFAULT 0,
  direction       INTEGER NOT NULL DEFAULT 0,
  note            TEXT,
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_furn_sets_code ON furn_sets (code);
CREATE INDEX IF NOT EXISTS idx_furn_sets_parent ON furn_sets (parent_ref);
CREATE INDEX IF NOT EXISTS idx_furn_sets_pick ON furn_sets (open_type, flap_weight_max);

-- ── Состав набора ───────────────────────────────────────────────────────────
--
-- Строка BOM. `elm` — слот набора, `dop` — подвариант того же слота: так
-- заведены строки-спутники (крепёж, ответки, подкладки), которые ставятся
-- вместе с основной деталью слота и наследуют её применимость.
--
-- `nom_ref` ведёт либо в mat_items (деталь), либо в furn_sets (вложенный
-- набор) — состав в каталоге вложенный, и разворот рекурсивный.
--
-- Уникального ключа нет намеренно: одна и та же деталь может стоять в наборе
-- дважды (например, шурупы в двух местах), и это разные строки.
CREATE TABLE IF NOT EXISTS furn_spec (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  set_ref            TEXT NOT NULL REFERENCES furn_sets(ref) ON DELETE CASCADE,
  elm                INTEGER NOT NULL,
  dop                INTEGER NOT NULL DEFAULT 0,
  nom_ref            TEXT,
  quantity           REAL NOT NULL DEFAULT 0,
  -- Множитель для длинномерных деталей: количество = длина × коэффициент
  coefficient        REAL NOT NULL DEFAULT 0,
  -- Применимость по весу створки: часть деталей только для тяжёлых створок
  flap_weight_min    REAL NOT NULL DEFAULT 0,
  flap_weight_max    REAL NOT NULL DEFAULT 0,
  -- Сторона установки: 1 левая, 2 верхняя, 3 правая, 4 нижняя; 0 — любая
  side               INTEGER NOT NULL DEFAULT 0,
  overmeasure        INTEGER NOT NULL DEFAULT 0,
  handle_height_base INTEGER NOT NULL DEFAULT 0,
  handle_height_min  INTEGER NOT NULL DEFAULT 0,
  handle_height_max  INTEGER NOT NULL DEFAULT 0,
  fix_ruch           INTEGER NOT NULL DEFAULT 0,
  handle_base_filter INTEGER NOT NULL DEFAULT 0,
  is_set_row         INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_furn_spec_set ON furn_spec (set_ref);
CREATE INDEX IF NOT EXISTS idx_furn_spec_elm ON furn_spec (set_ref, elm, dop);

-- ── Применимость строк по длине стороны ─────────────────────────────────────
--
-- Строка состава с ограничением применяется только тогда, когда длина
-- указанной стороны створки попадает в [lmin, lmax]. Именно так каталог
-- выбирает вариант передачи под ширину: в названиях деталей это видно как
-- «передача с G 240-375», «…376-600».
CREATE TABLE IF NOT EXISTS furn_restrictions (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  set_ref                TEXT NOT NULL REFERENCES furn_sets(ref) ON DELETE CASCADE,
  elm                    INTEGER NOT NULL,
  dop                    INTEGER NOT NULL DEFAULT 0,
  side                   INTEGER NOT NULL DEFAULT 0,
  lmin                   REAL NOT NULL DEFAULT 0,
  lmax                   REAL NOT NULL DEFAULT 0,
  amin                   REAL NOT NULL DEFAULT 0,
  amax                   REAL NOT NULL DEFAULT 0,
  -- 1 — деталь не применяется на арочном профиле
  for_direct_profile_only INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_furn_restrictions_row ON furn_restrictions (set_ref, elm, dop);

-- ── Допустимость открывания ─────────────────────────────────────────────────
--
-- Описывает, какое открывание возможно на стороне и при какой длине.
-- Нулевые границы означают «без ограничения»: так в каталоге записаны
-- стороны, где открывание не нормируется.
CREATE TABLE IF NOT EXISTS furn_open_tunes (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  set_ref          TEXT NOT NULL REFERENCES furn_sets(ref) ON DELETE CASCADE,
  side             INTEGER NOT NULL,
  lmin             REAL NOT NULL DEFAULT 0,
  lmax             REAL NOT NULL DEFAULT 0,
  amin             REAL NOT NULL DEFAULT 0,
  amax             REAL NOT NULL DEFAULT 0,
  arc_available    INTEGER NOT NULL DEFAULT 0,
  shtulp_available INTEGER NOT NULL DEFAULT 0,
  shtulp_fix_here  INTEGER NOT NULL DEFAULT 0,
  rotation_axis    INTEGER NOT NULL DEFAULT 0,
  partial_opening  INTEGER NOT NULL DEFAULT 0,
  outline          INTEGER
);

CREATE INDEX IF NOT EXISTS idx_furn_open_tunes_set ON furn_open_tunes (set_ref, side);
