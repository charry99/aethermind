-- AETHERMIND Phase 15: external agent protocol gateway (additive).
-- Credentials are NEVER stored here: only an environment secret reference name.
CREATE TABLE IF NOT EXISTS external_agents (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  external_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  protocol TEXT NOT NULL CHECK (protocol IN ('a2a','mcp','openapi','webhook')),
  protocol_version TEXT NOT NULL,
  endpoint_url TEXT NOT NULL,
  discovery_url TEXT,
  auth_type TEXT NOT NULL DEFAULT 'none' CHECK (auth_type IN ('none','bearer','api-key','hmac')),
  credential_ref TEXT,
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  identity_status TEXT NOT NULL DEFAULT 'unverified' CHECK (identity_status IN ('unverified','verified','revoked')),
  verification_method TEXT,
  verification_evidence_json TEXT NOT NULL DEFAULT '{}',
  challenge_hash TEXT,
  health_status TEXT NOT NULL DEFAULT 'unknown' CHECK (health_status IN ('unknown','healthy','unhealthy')),
  last_health_at TEXT,
  last_error TEXT,
  reputation INTEGER NOT NULL DEFAULT 0 CHECK (reputation BETWEEN 0 AND 100),
  completed INTEGER NOT NULL DEFAULT 0 CHECK (completed >= 0),
  failed INTEGER NOT NULL DEFAULT 0 CHECK (failed >= 0),
  fixture INTEGER NOT NULL DEFAULT 0 CHECK (fixture IN (0,1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (org_id, id),
  UNIQUE (org_id, protocol, external_id),
  UNIQUE (org_id, endpoint_url)
);
CREATE INDEX IF NOT EXISTS idx_external_agents_org ON external_agents(org_id, identity_status, health_status);

CREATE TABLE IF NOT EXISTS external_negotiations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  external_agent_id TEXT NOT NULL,
  mission_id TEXT,
  status TEXT NOT NULL DEFAULT 'DISCOVERED' CHECK (status IN ('DISCOVERED','PROPOSED','NEGOTIATING','ACCEPTED','EXECUTING','SUBMITTED','REVIEWED','COMPLETED','REJECTED','CANCELLED','TIMEOUT','FAILED')),
  task_type TEXT NOT NULL DEFAULT '',
  input_json TEXT NOT NULL DEFAULT '{}',
  output_json TEXT,
  terms_json TEXT NOT NULL DEFAULT '{}',
  failure_reason TEXT,
  idempotency_key TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, external_agent_id) REFERENCES external_agents(org_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, mission_id) REFERENCES missions(org_id, id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_external_neg_idem ON external_negotiations(org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_external_neg_org ON external_negotiations(org_id, status, created_at);

CREATE TABLE IF NOT EXISTS external_events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  external_agent_id TEXT NOT NULL,
  negotiation_id TEXT,
  event TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  FOREIGN KEY (org_id, external_agent_id) REFERENCES external_agents(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, negotiation_id) REFERENCES external_negotiations(org_id, id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_external_events_org ON external_events(org_id, created_at);

CREATE TABLE IF NOT EXISTS external_replay_nonces (
  org_id TEXT NOT NULL,
  external_agent_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (org_id, external_agent_id, nonce),
  FOREIGN KEY (org_id, external_agent_id) REFERENCES external_agents(org_id, id) ON DELETE CASCADE
);
