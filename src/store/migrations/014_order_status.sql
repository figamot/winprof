-- Статусы заказа: черновик / согласовано / в производство.
--
-- Раньше статус был служебным полем со значением 'draft' и в интерфейсе не
-- использовался. Теперь он управляет записью: «approved» и «production» —
-- только на чтение. Старые значения приводим к новым кодам, чтобы выборка
-- по статусу не спотыкалась на неизвестных строках.
UPDATE orders SET status = 'draft'
 WHERE status IS NULL OR status NOT IN ('draft', 'approved', 'production');

CREATE INDEX IF NOT EXISTS idx_orders_status ON orders (status);
