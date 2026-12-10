-- Убираем дубли правил спецификаций.
--
-- Один материал на тип элемента должен встречаться один раз: иначе строки
-- складываются и количество удваивается. Оставляем самое позднее правило
-- (его правили последним), остальные удаляем.
DELETE FROM spec_rules
WHERE id NOT IN (
  SELECT id FROM (
    SELECT id,
           ROW_NUMBER() OVER (
             PARTITION BY elm_type, material_id
             ORDER BY updated_at DESC, id DESC
           ) AS rn
    FROM spec_rules
  )
  WHERE rn = 1
);

-- Уникальность на будущее: база сама не даст создать второй дубль.
CREATE UNIQUE INDEX IF NOT EXISTS idx_spec_rules_unique
  ON spec_rules (elm_type, material_id);
