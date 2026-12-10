-- ============================================================================
--  Новая база номенклатуры материалов.
--
--  Заменяет справочники MDM (cat.*, cch.*, ireg.*, raw.*) собственной моделью,
--  заточенной под материалы окна: профили, фурнитура, заполнения, цвета.
--
--  Ключевая идея — характеристики описываются ОДИН раз. Одна и та же величина
--  («Ширина», «ширина», «Ширина, мм», «ШИРИНА») не должна заводиться заново
--  под разными названиями, поэтому у характеристики есть нормализованное
--  название name_norm с уникальным индексом, а все варианты написания
--  собираются в mat_attr_aliases.
-- ============================================================================

-- ── Единицы измерения ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS mat_units (
  code TEXT PRIMARY KEY,              -- 'mm', 'm2', 'kg', 'rub', 'pcs'
  name TEXT NOT NULL,                 -- 'мм', 'м²', 'кг', 'руб', 'шт'
  name_full TEXT,                     -- 'миллиметр'
  kind TEXT NOT NULL DEFAULT 'length' -- length | area | mass | money | count | other
);

-- ── Группы характеристик (для навигации в форме) ───────────────────────────
CREATE TABLE IF NOT EXISTS mat_attr_groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_norm TEXT NOT NULL UNIQUE,
  sorting INTEGER NOT NULL DEFAULT 100,
  note TEXT
);

-- ── Справочник характеристик материала ────────────────────────────────────
CREATE TABLE IF NOT EXISTS mat_attrs (
  id TEXT PRIMARY KEY,
  -- Машинный код характеристики: profile_width, glass_thickness.
  -- Уникален, латиница; по нему работают формулы и конструктор.
  code TEXT NOT NULL UNIQUE,
  -- Отображаемое название, как его видит пользователь
  name TEXT NOT NULL,
  -- Нормализованное название: по нему ловятся дубли
  name_norm TEXT NOT NULL UNIQUE,
  group_id TEXT REFERENCES mat_attr_groups(id) ON DELETE SET NULL,
  -- Тип значения
  value_type TEXT NOT NULL DEFAULT 'number',  -- number | text | bool | enum
  unit TEXT REFERENCES mat_units(code) ON DELETE SET NULL,
  -- Для чисел: допустимый диапазон и точность
  min_value REAL,
  max_value REAL,
  precision INTEGER NOT NULL DEFAULT 1,
  -- Для enum: варианты значения через перевод строки
  options TEXT,
  -- Обязательна ли для каждого материала
  is_required INTEGER NOT NULL DEFAULT 0,
  -- Показывать в карточке материала в первую очередь
  is_key INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_mat_attrs_group ON mat_attrs(group_id);

-- ── Варианты написания характеристики (синонимы) ──────────────────────────
-- Нужны, чтобы «толщина профиля» и «толщина» не заводились как две разные
-- характеристики: пользователь при создании видит подсказку из этого списка.
CREATE TABLE IF NOT EXISTS mat_attr_aliases (
  id TEXT PRIMARY KEY,
  attr_id TEXT NOT NULL REFERENCES mat_attrs(id) ON DELETE CASCADE,
  alias TEXT NOT NULL,
  alias_norm TEXT NOT NULL UNIQUE
);

CREATE INDEX IF NOT EXISTS idx_mat_attr_aliases_attr ON mat_attr_aliases(attr_id);

-- ── Группы материалов (номенклатуры) ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS mat_groups (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,          -- 'profiles', 'hardware', 'glazing', 'colors'
  name TEXT NOT NULL,
  sorting INTEGER NOT NULL DEFAULT 100,
  note TEXT
);

-- ── Материалы (номенклатура) ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS mat_items (
  id TEXT PRIMARY KEY,
  code TEXT,                          -- артикул
  name TEXT NOT NULL,
  group_id TEXT REFERENCES mat_groups(id) ON DELETE SET NULL,
  unit TEXT REFERENCES mat_units(code) ON DELETE SET NULL,
  -- Цена за единицу, в копейках: деньги в этой базе целые
  price_cents INTEGER,
  -- Ставка цены: за метр, за м², за штуку
  price_unit TEXT,
  note TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  -- Ссылка на прежнюю запись MDM — чтобы после переноса конструктор
  -- продолжал находить свои профили и фурнитуру
  legacy_ref TEXT,
  legacy_class TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_mat_items_legacy ON mat_items(legacy_class, legacy_ref)
  WHERE legacy_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_mat_items_group ON mat_items(group_id);
CREATE INDEX IF NOT EXISTS idx_mat_items_name ON mat_items(name);

-- ── Значения характеристик у материала ────────────────────────────────────
-- Одна строка на пару (материал, характеристика). Значение хранится в
-- колонке своего типа — так числа можно сортировать и фильтровать по
-- диапазону, не разбирая текст.
CREATE TABLE IF NOT EXISTS mat_values (
  item_id TEXT NOT NULL REFERENCES mat_items(id) ON DELETE CASCADE,
  attr_id TEXT NOT NULL REFERENCES mat_attrs(id) ON DELETE CASCADE,
  value_num REAL,
  value_text TEXT,
  value_bool INTEGER,
  PRIMARY KEY (item_id, attr_id)
);

CREATE INDEX IF NOT EXISTS idx_mat_values_attr ON mat_values(attr_id);

-- ── Начальное наполнение ──────────────────────────────────────────────────

INSERT INTO mat_units (code, name, name_full, kind) VALUES
  ('mm',  'мм',   'миллиметр',            'length'),
  ('cm',  'см',   'сантиметр',            'length'),
  ('m',   'м',    'метр',                 'length'),
  ('mp',  'м.п.', 'метр погонный',        'length'),
  ('m2',  'м²',   'метр квадратный',      'area'),
  ('m3',  'м³',   'метр кубический',      'area'),
  ('kg',  'кг',   'килограмм',            'mass'),
  ('g',   'г',    'грамм',                'mass'),
  ('rub', 'руб',  'рубль',                'money'),
  ('pcs', 'шт',   'штука',                'count'),
  ('set', 'компл','комплект',             'count'),
  ('deg', '°',    'градус',               'other'),
  ('pct', '%',    'процент',              'other')
ON CONFLICT(code) DO NOTHING;

INSERT INTO mat_attr_groups (id, name, name_norm, sorting, note) VALUES
  ('grp-geometry', 'Геометрия',    'геометрия',    10, 'Размеры и форма'),
  ('grp-material', 'Материал',     'материал',     20, 'Сырьё, плотность, состав'),
  ('grp-thermal',  'Теплотехника', 'теплотехника', 30, 'Сопротивление теплопередаче, паропроницаемость'),
  ('grp-acoustic', 'Акустика',     'акустика',     40, 'Звукоизоляция'),
  ('grp-light',    'Свет',         'свет',         50, 'Светопропускание, затемнение'),
  ('grp-color',    'Цвет',         'цвет',         60, 'RAL, тон, покрытие'),
  ('grp-price',    'Цена',         'цена',         70, 'Стоимость и наценки'),
  ('grp-stock',    'Склад',        'склад',        80, 'Остатки, кратность, сроки'),
  ('grp-other',    'Прочее',       'прочее',       90, 'Всё остальное')
ON CONFLICT(id) DO NOTHING;

INSERT INTO mat_groups (id, code, name, sorting, note) VALUES
  ('mg-profiles',  'profiles',  'Профили',          10, 'Рама, створка, импост, штапик'),
  ('mg-hardware',  'hardware',  'Фурнитура',        20, 'Петли, ручки, запоры, приводы'),
  ('mg-glazing',   'glazing',   'Заполнения',       30, 'Стеклопакеты, стекло, панели'),
  ('mg-colors',    'colors',    'Цвета и покрытия', 40, 'RAL, Sikkens, ламинация'),
  ('mg-seals',     'seals',     'Уплотнители',      50, 'Контуры притвора и стекла'),
  ('mg-fasteners', 'fasteners', 'Крепёж',           60, 'Саморезы, анкеры, клипсы'),
  ('mg-consumables','consumables','Расходные',      70, 'Герметик, клей, плёнка')
ON CONFLICT(id) DO NOTHING;
