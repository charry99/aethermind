-- AETHERMIND migration 0002: backend upgrade (additive only, SIM finance, no payments).
-- New tables + nullable/defaulted columns. 0001 tables and legacy entity store untouched.
PRAGMA foreign_keys = ON;

ALTER TABLE users ADD COLUMN platform_role TEXT NOT NULL DEFAULT 'user' CHECK (platform_role IN ('user','platform-admin'));
ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended'));
ALTER TABLE organizations ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended'));
ALTER TABLE agents ADD COLUMN availability TEXT NOT NULL DEFAULT 'available' CHECK (availability IN ('available','busy','offline','on-leave'));
ALTER TABLE agents ADD COLUMN availability_note TEXT NOT NULL DEFAULT '';
ALTER TABLE agents ADD COLUMN suspended_reason TEXT;
ALTER TABLE agents ADD COLUMN price_minor INTEGER NOT NULL DEFAULT 0 CHECK (price_minor >= 0);
ALTER TABLE missions ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','critical'));
ALTER TABLE missions ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0);
ALTER TABLE missions ADD COLUMN dispute_reason TEXT;
ALTER TABLE missions ADD COLUMN parent_mission_id TEXT;
ALTER TABLE organization_settings ADD COLUMN settings_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE licenses ADD COLUMN activated_at TEXT;
ALTER TABLE licenses ADD COLUMN activation_hash TEXT;
ALTER TABLE licenses ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1);
ALTER TABLE ledger_journals ADD COLUMN reverses_journal_id TEXT;

CREATE TABLE IF NOT EXISTS agent_permissions (
  org_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  permission TEXT NOT NULL,
  granted_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (org_id, agent_id, permission),
  FOREIGN KEY (org_id, agent_id) REFERENCES agents(org_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS mission_dependencies (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  mission_id TEXT NOT NULL,
  depends_on_mission_id TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (org_id, mission_id, depends_on_mission_id),
  CHECK (mission_id <> depends_on_mission_id),
  FOREIGN KEY (org_id, mission_id) REFERENCES missions(org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, depends_on_mission_id) REFERENCES missions(org_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_mission_deps_org ON mission_dependencies(org_id, mission_id);

CREATE TABLE IF NOT EXISTS mission_logs (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  mission_id TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('debug','info','warn','error')),
  message TEXT NOT NULL,
  actor_user_id TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (org_id, mission_id) REFERENCES missions(org_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_mission_logs ON mission_logs(org_id, mission_id, created_at);

CREATE TABLE IF NOT EXISTS negotiations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  mission_id TEXT,
  initiator_agent_id TEXT NOT NULL,
  counterparty_agent_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  terms_json TEXT NOT NULL DEFAULT '{}',
  proposed_amount_minor INTEGER NOT NULL DEFAULT 0 CHECK (proposed_amount_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'SIM-USD' CHECK (currency = 'SIM-USD'),
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','countered','accepted','rejected','expired','cancelled')),
  expires_at TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (org_id, id),
  CHECK (initiator_agent_id <> counterparty_agent_id),
  FOREIGN KEY (org_id, mission_id) REFERENCES missions(org_id, id) ON DELETE SET NULL,
  FOREIGN KEY (org_id, initiator_agent_id) REFERENCES agents(org_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, counterparty_agent_id) REFERENCES agents(org_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_negotiations_org_status ON negotiations(org_id, status);

CREATE TABLE IF NOT EXISTS alliances (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  agent_a_id TEXT NOT NULL,
  agent_b_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  terms_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','ended')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (org_id, agent_a_id, agent_b_id),
  CHECK (agent_a_id < agent_b_id),
  FOREIGN KEY (org_id, agent_a_id) REFERENCES agents(org_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (org_id, agent_b_id) REFERENCES agents(org_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_alliances_org_status ON alliances(org_id, status);

CREATE TABLE IF NOT EXISTS org_invites (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','operator','developer','auditor','viewer')),
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked','expired')),
  invited_by TEXT,
  accepted_by TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (org_id, id)
);
CREATE INDEX IF NOT EXISTS idx_invites_org_status ON org_invites(org_id, status);

CREATE TABLE IF NOT EXISTS usage_events (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id TEXT,
  metric TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
  resource_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_org_metric ON usage_events(org_id, metric, created_at);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
  plan TEXT NOT NULL CHECK (plan IN ('starter','professional','business','enterprise')),
  status TEXT NOT NULL DEFAULT 'trial' CHECK (status IN ('trial','active','past-due','cancelled','expired')),
  provider TEXT,
  payment_status TEXT NOT NULL DEFAULT 'none' CHECK (payment_status = 'none'),
  current_period_end TEXT,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK (cancel_at_period_end IN (0,1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  created_by TEXT,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL DEFAULT '["read"]',
  expires_at TEXT,
  revoked_at TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (org_id, id)
);
CREATE INDEX IF NOT EXISTS idx_api_keys_org ON api_keys(org_id, revoked_at);

CREATE TABLE IF NOT EXISTS user_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  settings_json TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at TEXT NOT NULL
);
