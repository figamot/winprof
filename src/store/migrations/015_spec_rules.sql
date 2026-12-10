-- Спецификации элементов уровня типа.
--
-- Материал, добавленный к профилю, накладке, заполнению или фурнитуре, может
-- действовать не только на одно окно, но на все элементы того же типа и
-- наименования во всех заказах. Такие правила живут здесь, а не в схеме
-- изделия: иначе их пришлось бы заводить заново в каждом окне.
--
-- Строки уровня отдельного окна остаются в схеме (elementSpecs) и в базу не
-- попадают — они нужны, когда материал специфичен для конкретного изделия.
CREATE TABLE IF NOT EXISTS spec_rules (
  id           TEXT PRIMARY KEY,
  -- Тип элемента: Рама, Створка, Импост, Штапик, Накладка, Заполнение, Фурнитура
  elm_type     TEXT NOT NULL,
  -- Наименование материала элемента: правило действует только на ту же марку
  nom          TEXT,
  -- Добавляемый материал из базы
  material_id  TEXT NOT NULL,
  -- Копия названия и цены на случай, если материал уберут из базы
  name         TEXT NOT NULL DEFAULT '',
  article      TEXT NOT NULL DEFAULT '',
  unit         TEXT NOT NULL DEFAULT 'pcs',
  price_cents  INTEGER NOT NULL DEFAULT 0,
  -- Правило расчёта количества
  rule         TEXT NOT NULL DEFAULT 'length',
  factor       REAL NOT NULL DEFAULT 1,
  step_mm      REAL NOT NULL DEFAULT 300,
  formula      TEXT NOT NULL DEFAULT '',
  note         TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_spec_rules_target ON spec_rules (elm_type, nom);
