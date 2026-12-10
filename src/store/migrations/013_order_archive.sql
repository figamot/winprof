-- Архив заказов.
--
-- «Удалить заказ» на самом деле переносит его в архив: заказ остаётся в базе
-- со всеми позициями и схемами, но пропадает из рабочего списка. Удалять
-- физически нельзя — в заказе лежат схемы окон, и восстановить их будет
-- неоткуда.
--
-- archived_at = NULL  → заказ рабочий
-- archived_at = дата  → заказ в архиве, показан только в разделе «Архив»
ALTER TABLE orders ADD COLUMN archived_at TEXT;
ALTER TABLE orders ADD COLUMN archived_by TEXT;
ALTER TABLE orders ADD COLUMN archive_reason TEXT;

-- Индекс по рабочему списку: почти все запросы фильтруют по archived_at IS NULL
CREATE INDEX IF NOT EXISTS idx_orders_archived ON orders (archived_at);
