-- Цвета и текстуры слоёв изделия.
-- Отдельная таблица, потому что значения здесь текстовые (ссылки на cat.clrs
-- и hex-цвета), а constructive_settings.value имеет числовой тип.
CREATE TABLE IF NOT EXISTS constructive_colors (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL
);

-- Цвета по слоям: дерево (Sikkens) одно на раму/импост/створку/штапик,
-- накладки (RAL), плюс порода дерева для рисунка волокон.
INSERT INTO constructive_colors (key, value, updated_at) VALUES
  ('woodColor', '', datetime('now')),
  ('woodHex', '', datetime('now')),
  ('onlayColor', '', datetime('now')),
  ('onlayHex', '', datetime('now')),
  ('woodTexture', '', datetime('now'))
ON CONFLICT(key) DO NOTHING;
