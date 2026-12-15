-- AETHERMIND Phase 12 migration 0001: normalized schema (SQLite / Cloudflare D1 dialect).
-- Additive only: legacy aethermind_entities / aethermind_meta are NOT touched or dropped.
-- Money is integer minor units (cents) of SIM-USD simulation currency. No real funds.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL,
  checksum TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  edition TEXT NOT NULL CHECK (edition IN ('starter','professional','business','enterprise')),
  demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0,1)),
  emergency_stop INTEGER NOT NULL DEFAULT 0 CHECK (emergency_stop IN (0,1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memberships (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN ('org-owner','admin','operator','developer','auditor','viewer')),
  created_at TEXT NOT NULL,
  UNIQUE (org_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_memberships_user ON memberships(user_id);
CREATE INDEX IF NOT EXISTS idx_memberships_org ON memberships(org_id);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS organization_settings (
  org_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  white_label_brand TEXT NOT NULL DEFAULT 'AETHERMIND',
  white_label_accent TEXT NOT NULL DEFAULT '#22d3ee',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'general',
  status TEXT NOT NULL DEFAULT 'available',
  verification TEXT NOT NULL DEFAULT 'unverified',
  protocols_json TEXT NOT NULL DEFAULT '[]',
  dna_json TEXT NOT NULL DEFAULT '{}',
  reputation INTEGER NOT NULL DEFAULT 0 CHECK (reputation BETWEEN 0 AND 100),
  completed INTEGER NOT NULL DEFAULT 0 CHECK (completed >= 0),
  failed INTEGER NOT NULL DEFAULT 0 CHECK (failed >= 0),
  workload INTEGER NOT NULL DEFAULT 0 CHECK (workload >= 0),
  demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0,1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  last_activity_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (org_id, id)
);
CREATE INDEX IF NOT EXISTS idx_agents_org_status ON agents(org_id, status);
CREATE INDEX IF NOT EXISTS idx_agents_org_reputation ON agents(org_id, reputation DESC);

CREATE TABLE IF NOT EXISTS agent_capabilities (
  org_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  PRIMARY KEY (org_id, agent_id, capability),
  FOREIGN KEY (org_id, agent_id) REFERENCES agents(org_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_capabilities_lookup ON agent_capabilities(org_id, capability);

CREATE TABLE IF NOT EXISTS missions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  budget_minor INTEGER NOT NULL DEFAULT 0 CHECK (budget_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'SIM-USD' CHECK (currency = 'SIM-USD'),
  deadline TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft','published','matched','accepted','running','submitted','verification','approved','settled','rejected','disputed','cancelled','expired','failed','suspended')),
  assigned_agent_id TEXT,
  deliverable TEXT,
  verification TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0,1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  last_transition_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, assigned_agent_id) REFERENCES agents(org_id, id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_missions_org_status ON missions(org_id, status);
CREATE INDEX IF NOT EXISTS idx_missions_org_agent ON missions(org_id, assigned_agent_id);

CREATE TABLE IF NOT EXISTS mission_assignments (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  mission_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'executor',
  status TEXT NOT NULL DEFAULT 'assigned',
  created_at TEXT NOT NULL,
  UNIQUE (org_id, mission_id, agent_id, role),
  FOREIGN KEY (org_id, mission_id) REFERENCES missions(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, agent_id) REFERENCES agents(org_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS mission_events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  mission_id TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_user_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (org_id, mission_id) REFERENCES missions(org_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_mission_events_mission ON mission_events(org_id, mission_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_mission_events_idem
  ON mission_events(org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS workflow_definitions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  definition_json TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (org_id, id)
);

CREATE TABLE IF NOT EXISTS workflow_executions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  mission_id TEXT,
  definition_id TEXT,
  mode TEXT NOT NULL,
  label TEXT NOT NULL,
  steps_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL,
  idempotency_key TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, mission_id) REFERENCES missions(org_id, id) ON DELETE SET NULL,
  FOREIGN KEY (org_id, definition_id) REFERENCES workflow_definitions(org_id, id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_workflows_org_mission ON workflow_executions(org_id, mission_id);
-- Duplicate execution prevention: one execution per (org, mission, idempotency key).
CREATE UNIQUE INDEX IF NOT EXISTS uq_workflow_idem
  ON workflow_executions(org_id, mission_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS reputation_events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  mission_id TEXT,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (org_id, agent_id) REFERENCES agents(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, mission_id) REFERENCES missions(org_id, id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_reputation_agent ON reputation_events(org_id, agent_id, created_at);

CREATE TABLE IF NOT EXISTS evidence_records (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  actor_user_id TEXT,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  created_at TEXT NOT NULL,
  UNIQUE (org_id, seq),
  UNIQUE (org_id, hash)
);
CREATE INDEX IF NOT EXISTS idx_evidence_org_seq ON evidence_records(org_id, seq);

CREATE TABLE IF NOT EXISTS ledger_accounts (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  code TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'SIM-USD' CHECK (currency = 'SIM-USD'),
  simulation INTEGER NOT NULL DEFAULT 1 CHECK (simulation = 1),
  UNIQUE (org_id, code),
  UNIQUE (org_id, id)
);

CREATE TABLE IF NOT EXISTS ledger_journals (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  mission_id TEXT,
  kind TEXT NOT NULL DEFAULT 'escrow-sim' CHECK (kind IN ('escrow-sim','settlement','refund-sim')),
  currency TEXT NOT NULL DEFAULT 'SIM-USD' CHECK (currency = 'SIM-USD'),
  simulation INTEGER NOT NULL DEFAULT 1 CHECK (simulation = 1),
  memo TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, mission_id) REFERENCES missions(org_id, id) ON DELETE SET NULL
);
-- Duplicate settlement prevention: at most one settlement journal per mission.
CREATE UNIQUE INDEX IF NOT EXISTS uq_ledger_settlement_once
  ON ledger_journals(org_id, mission_id) WHERE kind = 'settlement' AND mission_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_ledger_idem
  ON ledger_journals(org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS ledger_entries (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  journal_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  debit_minor INTEGER NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
  credit_minor INTEGER NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'SIM-USD' CHECK (currency = 'SIM-USD'),
  simulation INTEGER NOT NULL DEFAULT 1 CHECK (simulation = 1),
  created_at TEXT NOT NULL,
  CHECK ((debit_minor > 0 AND credit_minor = 0) OR (credit_minor > 0 AND debit_minor = 0)),
  FOREIGN KEY (org_id, journal_id) REFERENCES ledger_journals(org_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, account_id) REFERENCES ledger_accounts(org_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_org ON ledger_entries(org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_journal ON ledger_entries(journal_id);

CREATE TABLE IF NOT EXISTS security_events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  severity TEXT NOT NULL,
  rule TEXT NOT NULL,
  resource TEXT NOT NULL,
  evidence TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  dedupe_key TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_security_org_status ON security_events(org_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS uq_security_open_dedupe
  ON security_events(org_id, dedupe_key) WHERE dedupe_key IS NOT NULL AND status = 'open';

CREATE TABLE IF NOT EXISTS audit_records (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_org_time ON audit_records(org_id, created_at);

CREATE TABLE IF NOT EXISTS licenses (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  edition TEXT NOT NULL,
  status TEXT NOT NULL,
  seats INTEGER NOT NULL CHECK (seats >= 0),
  expires_at TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_licenses_org ON licenses(org_id);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  org_id TEXT NOT NULL,
  key TEXT NOT NULL,
  operation TEXT NOT NULL,
  resource_id TEXT,
  response_json TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (org_id, operation, key)
);
