-- Phase 18 rollback: restores the Phase 17 outbox shape. Delivery metadata, events,
-- suppressions, encrypted retry payloads, and non-Phase-17 statuses are discarded.
-- queued/retry/sending rows become queued_no_provider (truthful: not sent);
-- delivered becomes sent; bounced/complained/suppressed/dead/expired become failed.
PRAGMA foreign_keys = OFF;
CREATE TABLE email_outbox_v17 (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  recipient TEXT NOT NULL,
  purpose TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'none',
  status TEXT NOT NULL CHECK (status IN ('queued_no_provider','sent','failed')),
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  sent_at TEXT
);
INSERT INTO email_outbox_v17(id,user_id,recipient,purpose,provider,status,detail,created_at,sent_at)
  SELECT id,user_id,recipient,purpose,provider,
    CASE WHEN status IN ('sent','delivered','delivery_delayed') THEN 'sent'
         WHEN status IN ('queued_no_provider','queued','sending','retry_scheduled') THEN 'queued_no_provider'
         ELSE 'failed' END,
    detail,created_at,sent_at FROM email_outbox;
DROP TABLE email_outbox;
ALTER TABLE email_outbox_v17 RENAME TO email_outbox;
PRAGMA foreign_keys = ON;
CREATE INDEX IF NOT EXISTS idx_email_outbox_user ON email_outbox(user_id, created_at);
DROP TABLE IF EXISTS email_events;
DROP TABLE IF EXISTS email_suppressions;
DELETE FROM schema_migrations WHERE version = '0007_email_delivery';
