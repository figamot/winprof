-- Уникальность правила задаётся группой «тип + марка + материал».
--
-- Спецификация привязана к группе одинаковых деталей: «накладка рамы» и
-- «накладка створки» — разные группы с разными марками, а стороны одной
-- детали (лев/верх/прав/низ) входят в одну группу. Поэтому один и тот же
-- материал может встречаться в разных группах, но не дважды в одной.
--
-- COALESCE нужен из-за того, что nom бывает NULL (заполнения без марки,
-- фурнитура без артикула): в SQLite NULL не равен NULL, и обычный индекс
-- пропустил бы дубли.

-- Старый индекс считал уникальность только по типу и мешал правилам разных
-- марок. Убираем его до чистки.
DROP INDEX IF EXISTS idx_spec_rules_unique;

-- Чистка дублей внутри группы: оставляем самое позднее правило.
DELETE FROM spec_rules
WHERE id NOT IN (
  SELECT id FROM (
    SELECT id,
           ROW_NUMBER() OVER (
             PARTITION BY elm_type, COALESCE(nom, ''), material_id
             ORDER BY updated_at DESC, id DESC
           ) AS rn
    FROM spec_rules
  )
  WHERE rn = 1
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_spec_rules_group
  ON spec_rules (elm_type, COALESCE(nom, ''), material_id);
