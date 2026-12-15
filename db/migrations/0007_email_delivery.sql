-- AETHERMIND Phase 18: durable email outbox delivery, retry, webhook events, suppression.
-- Raw account tokens are never stored. payload_enc is AES-GCM ciphertext (account key)
-- and is erased on send, permanent failure, expiry, bounce, complaint, or suppression.
PRAGMA foreign_keys = OFF;
CREATE TABLE email_outbox_v18 (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  recipient TEXT NOT NULL,
  purpose TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'none',
  status TEXT NOT NULL CHECK (status IN ('queued_no_provider','queued','sending','retry_scheduled','sent','delivered','delivery_delayed','bounced','complained','suppressed','failed','dead','expired')),
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  sent_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  next_attempt_at TEXT,
  last_attempt_at TEXT,
  provider_message_id TEXT,
  idempotency_key TEXT UNIQUE,
  payload_enc TEXT,
  token_expires_at TEXT,
  claim_token TEXT,
  claim_expires_at TEXT,
  delivery_status TEXT,
  delivered_at TEXT,
  bounced_at TEXT,
  complained_at TEXT,
  last_event_at TEXT,
  updated_at TEXT
);
INSERT INTO email_outbox_v18(id,user_id,recipient,purpose,provider,status,detail,created_at,sent_at,updated_at)
  SELECT id,user_id,recipient,purpose,provider,status,detail,created_at,sent_at,created_at FROM email_outbox;
DROP TABLE email_outbox;
ALTER TABLE email_outbox_v18 RENAME TO email_outbox;
PRAGMA foreign_keys = ON;
CREATE INDEX IF NOT EXISTS idx_email_outbox_user ON email_outbox(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_email_outbox_due ON email_outbox(status, next_attempt_at, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_email_outbox_provider_message ON email_outbox(provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS email_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'resend',
  provider_event_id TEXT NOT NULL UNIQUE,
  provider_message_id TEXT,
  event_type TEXT NOT NULL,
  recipient_hash TEXT,
  detail TEXT NOT NULL DEFAULT '',
  event_at TEXT,
  received_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_email_events_message ON email_events(provider_message_id, received_at);
CREATE TABLE IF NOT EXISTS email_suppressions (
  recipient_hash TEXT PRIMARY KEY,
  reason TEXT NOT NULL CHECK (reason IN ('bounced','complained','suppressed')),
  provider_message_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
