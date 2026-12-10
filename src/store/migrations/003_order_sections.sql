-- Табличные части заказа (блок 6 матрёшки): план, контакты, доп. свойства, связи, состояние доставки.

ALTER TABLE orders ADD COLUMN delivery_state TEXT NOT NULL DEFAULT 'Шаблон';
ALTER TABLE orders ADD COLUMN approval INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN difficult INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS order_planning (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  plan_date TEXT NOT NULL,            -- YYYY-MM-DD
  item_ref  TEXT,                     -- ссылка на позицию (order_item.id как текст)
  power     INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS order_contact (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  kind     TEXT NOT NULL,             -- телефон | email | адрес | …
  value    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS order_extra_field (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  property TEXT NOT NULL,
  value    TEXT
);

CREATE TABLE IF NOT EXISTS order_link (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id     INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  linked_number TEXT NOT NULL        -- номер связанного заказа
);

CREATE INDEX IF NOT EXISTS idx_planning_order ON order_planning(order_id);
CREATE INDEX IF NOT EXISTS idx_contact_order ON order_contact(order_id);
CREATE INDEX IF NOT EXISTS idx_extra_order ON order_extra_field(order_id);
CREATE INDEX IF NOT EXISTS idx_link_order ON order_link(order_id);
