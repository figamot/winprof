-- Соединение углов накладок рамы и створки.
--
-- Накладка — отдельная деталь из алюминия (68 мм у рамы, 39 мм у створки), и
-- пилят её независимо от деревянного профиля: раму могут запиливать в прямой
-- угол, а накладку — на ус. Раньше правило было общим с деревом, и развести
-- эти два производства было нельзя.
--
-- Ключи парные, как у дерева: вид угла и галка «Обрезать по углу».
--
-- Значения берём из уже настроенного дерева, а не из константы: так у
-- действующего производства вид накладки не меняется от появления настройки.
-- Дальше их можно развести — они независимы.
--
-- Коды те же, что в CORNER_JOINTS (src/core/schemaBuilder.js):
-- 0 — прямой угол, горизонтальные длинные; 1 — прямой угол, вертикальные
-- длинные; 2 — 45°.

INSERT OR IGNORE INTO constructive_settings (key, value, updated_at)
SELECT 'cornerJointFrameOnlay', COALESCE(
  (SELECT value FROM constructive_settings WHERE key = 'cornerJointFrame'), 0),
  '2026-12-10T00:00:00.000Z';

INSERT OR IGNORE INTO constructive_settings (key, value, updated_at)
SELECT 'cornerJointSashOnlay', COALESCE(
  (SELECT value FROM constructive_settings WHERE key = 'cornerJointSash'), 0),
  '2026-12-10T00:00:00.000Z';

INSERT OR IGNORE INTO constructive_settings (key, value, updated_at)
SELECT 'cornerCutFrameOnlay', COALESCE(
  (SELECT value FROM constructive_settings WHERE key = 'cornerCutFrame'), 0),
  '2026-12-10T00:00:00.000Z';

INSERT OR IGNORE INTO constructive_settings (key, value, updated_at)
SELECT 'cornerCutSashOnlay', COALESCE(
  (SELECT value FROM constructive_settings WHERE key = 'cornerCutSash'), 0),
  '2026-12-10T00:00:00.000Z';
