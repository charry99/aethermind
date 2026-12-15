-- AETHERMIND Phase 14 migration 0004: durable execution jobs + scale indexes.
-- Additive only. No data deleted. SIM finance unchanged, no payments/mainnet.
PRAGMA foreign_keys = ON;

ALTER TABLE organizations ADD COLUMN deletion_requested_at TEXT;
ALTER TABLE organizations ADD COLUMN deletion_requested_by TEXT;

CREATE TABLE IF NOT EXISTS execution_jobs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  mission_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('mission-execution','swarm-simulation','evidence-verify','export','maintenance')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','leased','completed','failed','dead','cancelled')),
  payload_json TEXT NOT NULL DEFAULT '{}',
  result_json TEXT,
  error TEXT,
  idempotency_key TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  available_at TEXT NOT NULL,
  lease_owner TEXT,
  lease_token TEXT,
  lease_expires_at TEXT,
  fencing_token INTEGER NOT NULL DEFAULT 0 CHECK (fencing_token >= 0),
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, mission_id) REFERENCES missions(org_id, id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_jobs_idem
  ON execution_jobs(org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_jobs_claim ON execution_jobs(status, available_at, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_org_status ON execution_jobs(org_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_lease_expiry ON execution_jobs(status, lease_expires_at);

CREATE TABLE IF NOT EXISTS execution_job_events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  event TEXT NOT NULL,
  worker_id TEXT,
  fencing_token INTEGER NOT NULL DEFAULT 0,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (org_id, job_id) REFERENCES execution_jobs(org_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_job_events ON execution_job_events(org_id, job_id, created_at);

-- Measured Phase 14: missions ORDER BY created_at used a temp B-tree at 2,000 rows.
CREATE INDEX IF NOT EXISTS idx_missions_org_created ON missions(org_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_agents_org_created ON agents(org_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_ledger_journals_org_created ON ledger_journals(org_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_workflows_org_created ON workflow_executions(org_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_licenses_org_created ON licenses(org_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_api_keys_org_created ON api_keys(org_id, created_at, id);
