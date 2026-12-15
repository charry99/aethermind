-- AETHERMIND Phase 19: persisted, bounded observability.
-- No request bodies, query strings, emails, IPs, tokens, or secrets are stored here.
-- Routes are normalized (ids collapsed to :id) before they reach these tables.
CREATE TABLE IF NOT EXISTS ops_request_metrics (
  bucket_minute TEXT NOT NULL,
  method TEXT NOT NULL,
  route TEXT NOT NULL,
  status_class TEXT NOT NULL CHECK (status_class IN ('2xx','3xx','4xx','5xx','other')),
  requests INTEGER NOT NULL DEFAULT 0 CHECK (requests >= 0),
  errors INTEGER NOT NULL DEFAULT 0 CHECK (errors >= 0),
  duration_ms_total INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms_total >= 0),
  duration_ms_max INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms_max >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (bucket_minute, method, route, status_class)
);
CREATE INDEX IF NOT EXISTS idx_ops_metrics_bucket ON ops_request_metrics(bucket_minute);
CREATE TABLE IF NOT EXISTS ops_error_events (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  method TEXT NOT NULL,
  route TEXT NOT NULL,
  status INTEGER NOT NULL,
  error_code TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ops_errors_created ON ops_error_events(created_at);
CREATE TABLE IF NOT EXISTS ops_health_checks (
  id TEXT PRIMARY KEY,
  check_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok','degraded','down')),
  latency_ms INTEGER,
  detail TEXT NOT NULL DEFAULT '',
  checked_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ops_health_name_time ON ops_health_checks(check_name, checked_at);
CREATE TABLE IF NOT EXISTS ops_alert_events (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('critical','high','medium','low')),
  status TEXT NOT NULL CHECK (status IN ('firing','resolved')),
  summary TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  delivery_status TEXT NOT NULL DEFAULT 'not_configured'
    CHECK (delivery_status IN ('not_configured','sent','failed')),
  delivery_attempts INTEGER NOT NULL DEFAULT 0 CHECK (delivery_attempts >= 0),
  last_delivery_at TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ops_alerts_rule_status ON ops_alert_events(rule_id, status);
CREATE INDEX IF NOT EXISTS idx_ops_alerts_seen ON ops_alert_events(last_seen_at);
CREATE TABLE IF NOT EXISTS ops_backup_runs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('export','drill','restore')),
  status TEXT NOT NULL CHECK (status IN ('success','failed')),
  rows INTEGER,
  sha256 TEXT,
  location_label TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ops_backup_finished ON ops_backup_runs(finished_at);
