-- Atomic SIM refund reservations: prevents concurrent over-refund.
CREATE TABLE IF NOT EXISTS ledger_refund_claims (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  journal_id TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  refund_journal_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, journal_id) REFERENCES ledger_journals(org_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_refund_claims ON ledger_refund_claims(org_id, journal_id);
