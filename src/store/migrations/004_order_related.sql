-- Связанные заказы (6.2.3) и состав (6.2.4).

CREATE TABLE IF NOT EXISTS order_related (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  number   TEXT NOT NULL,
  note     TEXT
);

CREATE TABLE IF NOT EXISTS order_composition (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  item     TEXT NOT NULL,
  quantity REAL NOT NULL DEFAULT 1,
  note     TEXT
);

CREATE INDEX IF NOT EXISTS idx_related_order ON order_related(order_id);
CREATE INDEX IF NOT EXISTS idx_composition_order ON order_composition(order_id);
