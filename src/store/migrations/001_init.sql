-- Схема «ОкнаПрофи» v1. Собственная модель, деньги — целые копейки.

CREATE TABLE IF NOT EXISTS profile_system (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  frame_width     INTEGER NOT NULL,
  sash_width      INTEGER NOT NULL,
  mullion_width   INTEGER NOT NULL,
  bead_width      INTEGER NOT NULL,
  frame_rebate    INTEGER NOT NULL,
  sash_rebate     INTEGER NOT NULL,
  gap             INTEGER NOT NULL,
  min_width       INTEGER NOT NULL DEFAULT 0,
  min_height      INTEGER NOT NULL DEFAULT 0,
  max_sash_weight INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS catalog_item (
  kind    TEXT NOT NULL,          -- profile | hardware | glazing
  id      TEXT NOT NULL,
  name    TEXT NOT NULL,
  article TEXT,
  price   INTEGER NOT NULL DEFAULT 0,   -- копейки за единицу
  meta    TEXT NOT NULL,                -- полное описание позиции в JSON
  PRIMARY KEY (kind, id)
);

CREATE TABLE IF NOT EXISTS orders (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  number     TEXT NOT NULL UNIQUE,
  customer   TEXT,
  status     TEXT NOT NULL DEFAULT 'draft',
  note       TEXT,
  total      INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS order_item (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id   INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id TEXT,
  name       TEXT NOT NULL,
  width      INTEGER NOT NULL,
  height     INTEGER NOT NULL,
  quantity   INTEGER NOT NULL DEFAULT 1,
  unit_price INTEGER NOT NULL DEFAULT 0,
  total      INTEGER NOT NULL DEFAULT 0,
  payload    TEXT
);

CREATE INDEX IF NOT EXISTS idx_order_item_order ON order_item(order_id);
CREATE INDEX IF NOT EXISTS idx_catalog_kind ON catalog_item(kind);
