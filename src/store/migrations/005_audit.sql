-- Журнал изменений (блок 12.4): кто, когда, что сделал.

CREATE TABLE IF NOT EXISTS audit_log (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  at        TEXT NOT NULL,
  actor     TEXT NOT NULL,           -- логин или "anonymous"
  action    TEXT NOT NULL,           -- order.create | order.sections | catalog.import | user.create | auth.login | auth.failed
  entity    TEXT,                    -- order | catalog | user | auth
  entity_id TEXT,
  details   TEXT                     -- JSON
);

CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity, entity_id);
