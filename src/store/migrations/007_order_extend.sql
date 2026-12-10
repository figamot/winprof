-- Расширение таблицы orders до полного соответствия doc.calc_order
-- Миграция 007: расширение заказа

-- Добавляем недостающие поля (note, difficult, approval, delivery_state уже есть в 001/003)
ALTER TABLE orders ADD COLUMN posted INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN date TEXT;
ALTER TABLE orders ADD COLUMN manager TEXT REFERENCES users(id);
ALTER TABLE orders ADD COLUMN organization TEXT;
ALTER TABLE orders ADD COLUMN amount_operation INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN amount_internal INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN vat_consider INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN vat_included INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN settlements_course REAL DEFAULT 1;
ALTER TABLE orders ADD COLUMN settlements_multiplicity REAL DEFAULT 0;
ALTER TABLE orders ADD COLUMN extra_charge_external INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN obj_delivery_state TEXT DEFAULT 'Черновик';
ALTER TABLE orders ADD COLUMN weight REAL DEFAULT 0;

-- Табулярные части (JSON)
ALTER TABLE orders ADD COLUMN planning TEXT DEFAULT '[]';
ALTER TABLE orders ADD COLUMN composition TEXT DEFAULT '[]';
ALTER TABLE orders ADD COLUMN links TEXT DEFAULT '[]';
ALTER TABLE orders ADD COLUMN contact_information TEXT DEFAULT '[]';
ALTER TABLE orders ADD COLUMN extra_fields TEXT DEFAULT '[]';

-- Индексы для поиска
CREATE INDEX IF NOT EXISTS idx_orders_number ON orders(number);
CREATE INDEX IF NOT EXISTS idx_orders_date ON orders(date);
CREATE INDEX IF NOT EXISTS idx_orders_manager ON orders(manager);
CREATE INDEX IF NOT EXISTS idx_orders_state ON orders(obj_delivery_state);
