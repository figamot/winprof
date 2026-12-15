-- Спецификации элементов принадлежат системе.
--
-- Раньше правило жило «вообще»: привязанное к типу и марке, оно действовало
-- во всех системах, где встречался тот же материал. У разных систем свои
-- профили, заполнения и фурнитура, но один и тот же материал (уплотнитель,
-- крепёж, стеклопакет) может стоять в нескольких системах. Из-за этого
-- правило, заведённое в одной системе, неожиданно меняло спецификацию в
-- другой, а одинаковый набор материалов нельзя было задать по-разному.
--
-- Теперь у правила есть система. Уникальность — в пределах системы: один и
-- тот же материал к тому же типу и марке в одной системе встречается один раз,
-- а в разных системах — это разные правила.
ALTER TABLE spec_rules ADD COLUMN system_id TEXT REFERENCES systems(id) ON DELETE CASCADE;

-- Привязка существующих правил.
--
-- Система правила определяется системой элемента: `nom` — это материал
-- марки (профиль, стеклопакет, фурнитура), и он привязан к системе через
-- system_items. Если марки нет (правило «для всех элементов типа»), берём
-- систему добавляемого материала. Если материал не привязан ни к одной
-- системе, правило уходит в систему по умолчанию — иначе оно осталось бы
-- висеть без системы и не переносилось бы с системами.
UPDATE spec_rules SET system_id = COALESCE(
  (SELECT si.system_id FROM system_items si WHERE si.item_id = spec_rules.nom ORDER BY si.system_id LIMIT 1),
  (SELECT si.system_id FROM system_items si WHERE si.item_id = spec_rules.material_id ORDER BY si.system_id LIMIT 1),
  (SELECT id FROM systems ORDER BY sorting, id LIMIT 1)
) WHERE system_id IS NULL;

-- Старый уникальный индекс не знает про систему: копия правила для другой
-- системы нарушила бы его. Убираем его до дублирования, новый создадим
-- после.
DROP INDEX IF EXISTS idx_spec_rules_scope;

-- Если элемент или материал встречается в нескольких системах, правило
-- раньше действовало во всех них. Сохраняем это: дублируем правило на
-- каждую такую систему (кроме той, что уже назначена). Это касается и
-- правил уровня заказа: заказ может содержать изделия разных систем, и до
-- миграции такое правило действовало на все его элементы этого типа.
INSERT INTO spec_rules
  (id, elm_type, nom, material_id, name, article, unit, price_cents,
   rule, factor, step_mm, formula, note, scope, order_id, system_id,
   created_at, updated_at)
SELECT 'sr-m-' || r.id || '-' || si.system_id,
       r.elm_type, r.nom, r.material_id, r.name, r.article, r.unit, r.price_cents,
       r.rule, r.factor, r.step_mm, r.formula, r.note, r.scope, r.order_id, si.system_id,
       r.created_at, r.updated_at
  FROM spec_rules r
  JOIN system_items si ON si.item_id = COALESCE(r.nom, r.material_id)
 WHERE r.system_id IS NOT NULL
   AND si.system_id <> r.system_id
   AND NOT EXISTS (
     SELECT 1 FROM spec_rules x
      WHERE x.system_id = si.system_id
        AND x.scope = r.scope
        AND COALESCE(x.order_id, -1) = COALESCE(r.order_id, -1)
        AND x.elm_type = r.elm_type
        AND COALESCE(x.nom, '') = COALESCE(r.nom, '')
        AND x.material_id = r.material_id
   );

-- Уникальность теперь внутри системы. Старый индекс её не учитывал: одно и
-- то же правило нельзя было завести в двух системах.
CREATE UNIQUE INDEX IF NOT EXISTS idx_spec_rules_system_scope
  ON spec_rules (COALESCE(system_id, ''), scope, COALESCE(order_id, -1),
                 elm_type, COALESCE(nom, ''), material_id);

CREATE INDEX IF NOT EXISTS idx_spec_rules_system ON spec_rules (system_id);
