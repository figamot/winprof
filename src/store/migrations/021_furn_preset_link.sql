-- Связь пресета с набором фурнитуры.
--
-- Контур изделия ссылается не на набор, а на пресет: узел каталога с типом
-- открывания, пределом веса и ссылкой `furn_set` на конкретный набор.
-- Без этой ссылки неизвестно, какой набор разворачивать в спецификацию:
-- у пресета своего состава нет.
--
-- Пример: контур ссылается на `VAR000003 «GU UNI-JET SCF Пов/откдное»`,
-- у него `furn_set` → `VAR-00021 «FN_GU DK»`, и именно состав FN_GU DK
-- попадает в спецификацию изделия.
ALTER TABLE furn_sets ADD COLUMN furn_set_ref TEXT REFERENCES furn_sets(ref) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_furn_sets_furn_set ON furn_sets (furn_set_ref);

-- Признак захвата (в каталоге служебный, но переносится как есть)
ALTER TABLE furn_sets ADD COLUMN captured INTEGER NOT NULL DEFAULT 0;
