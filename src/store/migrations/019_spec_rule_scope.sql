-- Область действия правила спецификации элемента.
--
-- Раньше правило было одно на все случаи: материал, добавленный «для всех»,
-- действовал сразу во всех заказах. На практике нужны разные охваты, и
-- пользователь должен выбирать его сам:
--
--   element — только этот элемент этого изделия (живёт в схеме, не здесь)
--   product — все элементы той же группы в этом изделии (тоже в схеме)
--   order   — все элементы той же группы в этом заказе
--   new     — все элементы той же группы в заказах, созданных после правила
--   all     — все элементы той же группы во всех заказах, включая старые
--
-- В таблице хранятся три последних уровня. Старые правила получают 'all':
-- до появления выбора они и работали как «для всех заказов».
ALTER TABLE spec_rules ADD COLUMN scope TEXT NOT NULL DEFAULT 'all';

-- Заказ для уровня 'order'. У глобальных уровней остаётся NULL.
ALTER TABLE spec_rules ADD COLUMN order_id INTEGER REFERENCES orders(id) ON DELETE CASCADE;

-- Уникальность теперь внутри области: один материал может быть заведён и
-- на уровень заказа, и глобально — это разные записи с разным охватом.
-- COALESCE нужен по той же причине, что и раньше: в SQLite NULL не равен
-- NULL, и обычный индекс пропустил бы дубли.
DROP INDEX IF EXISTS idx_spec_rules_group;

DELETE FROM spec_rules
WHERE id NOT IN (
  SELECT id FROM (
    SELECT id,
           ROW_NUMBER() OVER (
             PARTITION BY scope, COALESCE(order_id, -1), elm_type,
                          COALESCE(nom, ''), material_id
             ORDER BY updated_at DESC, id DESC
           ) AS rn
    FROM spec_rules
  )
  WHERE rn = 1
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_spec_rules_scope
  ON spec_rules (scope, COALESCE(order_id, -1), elm_type, COALESCE(nom, ''), material_id);

CREATE INDEX IF NOT EXISTS idx_spec_rules_order ON spec_rules (order_id);
