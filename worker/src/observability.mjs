// Phase 19 observability: structured logs (no secrets/PII), persisted bounded
// request/error metrics, deep readiness, alert rules with a truthful provider
// interface, synthetic checks, retention, and an ops dashboard over real rows.
// Nothing invents uptime, sends, or backups: unconfigured providers report
// not_configured, uptime is computed only from recorded synthetic checks.
const startedAt = Date.now();
const counters = { requests: 0, errors: 0, byStatus: {}, byRoute: {}, durationMsTotal: 0, durationMsMax: 0 };
export function correlationId(req) {
  const given = req.headers.get('x-request-id') || '';
  if (/^[A-Za-z0-9_-]{8,64}$/.test(given)) return given;
  return 'req_' + [...crypto.getRandomValues(new Uint8Array(12))].map(x => x.toString(16).padStart(2, '0')).join('');
}
export const routeKey = p => String(p || '').split('?')[0].split('/')
  .map(seg => (/^[A-Za-z0-9_-]{6,}$/.test(seg) && (/[0-9_]/.test(seg) || seg.length >= 20)) ? ':id' : seg)
  .join('/').slice(0, 160);
const SECRET_KEY = /(token|secret|password|passwd|authorization|cookie|api[-_]?key|credential|session|otp|email|phone|address|user[-_]?agent)/i;
export function redactValue(v, depth = 0) {
  if (depth > 4) return '[truncated]';
  if (typeof v === 'string') {
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return '[redacted-email]';
    if (/^(Bearer\s+|amk_|sk-|re_|whsec_)/i.test(v)) return '[redacted]';
    if (/^[a-f0-9]{32,}$/i.test(v)) return '[redacted-hex]';
    return v.slice(0, 300);
  }
  if (Array.isArray(v)) return v.slice(0, 20).map(x => redactValue(x, depth + 1));
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v).slice(0, 40))
      out[k] = SECRET_KEY.test(k) ? '[redacted]' : redactValue(val, depth + 1);
    return out;
  }
  return v;
}
export function structuredLog(level, event, fields = {}) {
  const line = { ts: new Date().toISOString(), level, event, ...redactValue(fields) };
  (level === 'error' ? console.error : console.log)(JSON.stringify(line));
  return line;
}
export function observe({ requestId, method, path, status, durationMs }) {
  counters.requests++;
  if (status >= 500) counters.errors++;
  counters.byStatus[status] = (counters.byStatus[status] || 0) + 1;
  const k = method + ' ' + routeKey(path);
  counters.byRoute[k] = (counters.byRoute[k] || 0) + 1;
  counters.durationMsTotal += durationMs;
  counters.durationMsMax = Math.max(counters.durationMsMax, durationMs);
  if (status >= 500 || durationMs > 1000)
    structuredLog(status >= 500 ? 'error' : 'warn', 'http.request',
      { requestId, method, path: routeKey(path), status, durationMs: Math.round(durationMs) });
}
export function metricsSnapshot() {
  return { scope: 'this worker isolate since start; resets on redeploy/isolate recycle',
    isolateStartedAt: new Date(startedAt).toISOString(),
    isolateUptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    requests: counters.requests, serverErrors: counters.errors,
    byStatus: { ...counters.byStatus }, byRoute: { ...counters.byRoute },
    avgDurationMs: counters.requests ? +(counters.durationMsTotal / counters.requests).toFixed(2) : 0,
    maxDurationMs: Math.round(counters.durationMsMax) };
}
export const _resetMetrics = () => { counters.requests = 0; counters.errors = 0; counters.byStatus = {}; counters.byRoute = {}; counters.durationMsTotal = 0; counters.durationMsMax = 0; };

const first = async (db, sql, ...a) => db.prepare(sql).bind(...a).first();
const all = async (db, sql, ...a) => (await db.prepare(sql).bind(...a).all()).results || [];
const run = (db, sql, ...a) => db.prepare(sql).bind(...a).run();
const iso = ms => new Date(ms).toISOString();
const uid = p => p + '_' + [...crypto.getRandomValues(new Uint8Array(10))].map(x => x.toString(16).padStart(2, '0')).join('');
const statusClass = s => s >= 200 && s < 300 ? '2xx' : s < 400 ? '3xx' : s < 500 ? '4xx' : s < 600 ? '5xx' : 'other';
export const RETENTION = { metricsDays: 30, errorDays: 30, errorCap: 5000,
  healthDays: 30, healthCap: 10000, resolvedAlertDays: 90, backupDays: 365 };
function clampInt(v, lo, hi, dflt) { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? Math.floor(n) : dflt; }
const retentionOf = env => ({ ...RETENTION,
  metricsDays: clampInt(env?.OPS_METRICS_RETENTION_DAYS, 1, 365, RETENTION.metricsDays),
  errorCap: clampInt(env?.OPS_ERROR_CAP, 100, 50000, RETENTION.errorCap) });
export async function hasOpsSchema(db) {
  try { return !!(await first(db, "SELECT name FROM sqlite_master WHERE type='table' AND name='ops_request_metrics'")); }
  catch { return false; }
}
export async function recordRequest(db, { requestId, method, path, status, durationMs, nowMs = Date.now() }) {
  if (!(await hasOpsSchema(db))) return { recorded: false, reason: 'ops schema not applied' };
  const bucket = iso(Math.floor(nowMs / 60000) * 60000);
  const dur = Math.max(0, Math.round(durationMs || 0));
  await run(db, `INSERT INTO ops_request_metrics(bucket_minute,method,route,status_class,requests,errors,duration_ms_total,duration_ms_max,updated_at)
    VALUES(?,?,?,?,1,?,?,?,?) ON CONFLICT(bucket_minute,method,route,status_class) DO UPDATE SET
    requests=requests+1, errors=errors+excluded.errors,
    duration_ms_total=duration_ms_total+excluded.duration_ms_total,
    duration_ms_max=MAX(duration_ms_max,excluded.duration_ms_max), updated_at=excluded.updated_at`,
    bucket, String(method).slice(0, 10), routeKey(path), statusClass(status),
    status >= 500 ? 1 : 0, dur, dur, iso(nowMs));
  if (status >= 500) await recordErrorEvent(db, { requestId, method, path, status, errorCode: 'http_' + status, nowMs });
  return { recorded: true, bucket };
}
export async function recordErrorEvent(db, { requestId, method, path, status, errorCode, nowMs = Date.now() }) {
  if (!(await hasOpsSchema(db))) return { recorded: false };
  const code = String(errorCode || 'error').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64);
  await run(db, 'INSERT INTO ops_error_events(id,request_id,method,route,status,error_code,created_at) VALUES(?,?,?,?,?,?,?)',
    uid('err'), String(requestId || 'unknown').slice(0, 64), String(method).slice(0, 10),
    routeKey(path), status | 0, code, iso(nowMs));
  return { recorded: true };
}
export async function pruneObservability(db, env = {}, nowMs = Date.now()) {
  if (!(await hasOpsSchema(db))) return { pruned: false };
  const r = retentionOf(env); const day = 86400e3; const out = {};
  const del = async (key, sql, ...a) => { const res = await run(db, sql, ...a); out[key] = res?.meta?.changes ?? 0; };
  await del('metrics', 'DELETE FROM ops_request_metrics WHERE bucket_minute < ?', iso(nowMs - r.metricsDays * day));
  await del('errorsOld', 'DELETE FROM ops_error_events WHERE created_at < ?', iso(nowMs - r.errorDays * day));
  await del('errorsCap', `DELETE FROM ops_error_events WHERE id IN
    (SELECT id FROM ops_error_events ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?)`, r.errorCap);
  await del('healthOld', 'DELETE FROM ops_health_checks WHERE checked_at < ?', iso(nowMs - r.healthDays * day));
  await del('healthCap', `DELETE FROM ops_health_checks WHERE id IN
    (SELECT id FROM ops_health_checks ORDER BY checked_at DESC, id DESC LIMIT -1 OFFSET ?)`, r.healthCap);
  await del('alerts', "DELETE FROM ops_alert_events WHERE status='resolved' AND resolved_at < ?",
    iso(nowMs - r.resolvedAlertDays * day));
  await del('backups', 'DELETE FROM ops_backup_runs WHERE finished_at < ?', iso(nowMs - r.backupDays * day));
  return { pruned: true, retention: r, deleted: out };
}

/* ---------- deep readiness ---------- */
const EXPECTED_MIGRATIONS = ['0001_normalized_schema', '0002_backend_upgrade', '0003_refund_claims',
  '0004_scalability_jobs', '0005_agent_integrations', '0006_account_security',
  '0007_email_delivery', '0008_observability'];
const REQUIRED_TABLES = ['organizations', 'users', 'missions', 'ledger_journals', 'evidence_records',
  'email_outbox', 'execution_jobs', 'ops_request_metrics'];
export function providerConfig(env = {}) {
  return { email: !!(env.RESEND_API_KEY && env.EMAIL_FROM),
    emailWebhook: !!env.RESEND_WEBHOOK_SECRET, accountKey: !!env.AETHERMIND_ACCOUNT_KEY,
    alertWebhook: !!env.ALERT_WEBHOOK_URL, alertSigning: !!env.ALERT_WEBHOOK_SECRET,
    syntheticExternal: env.SYNTHETIC_ENABLED === '1' && !!(env.SYNTHETIC_BASE_URL || env.APP_BASE_URL) };
}
export async function deepHealth(db, env = {}) {
  const checks = [];
  const check = async (name, fn) => {
    const t = Date.now();
    try { const r = await fn(); checks.push({ name, status: r.status || 'ok',
      latencyMs: Date.now() - t, detail: String(r.detail || '').slice(0, 200), ...(r.data || {}) }); }
    catch (e) { checks.push({ name, status: 'down', latencyMs: Date.now() - t,
      detail: 'check failed: ' + String(e?.name || 'Error').slice(0, 60) }); }
  };
  await check('database', async () => { await first(db, 'SELECT 1 AS ok'); return { detail: 'D1/SQLite ping ok' }; });
  await check('migrations', async () => {
    const applied = (await all(db, 'SELECT version FROM schema_migrations')).map(r => r.version);
    const missing = EXPECTED_MIGRATIONS.filter(m => !applied.includes(m));
    return { status: missing.length ? 'down' : 'ok', detail: missing.length
      ? 'missing: ' + missing.join(',') : applied.length + ' migrations applied', data: { applied: applied.length } };
  });
  await check('tables', async () => {
    const have = new Set((await all(db, "SELECT name FROM sqlite_master WHERE type='table'")).map(r => r.name));
    const missing = REQUIRED_TABLES.filter(t => !have.has(t));
    return { status: missing.length ? 'down' : 'ok', detail: missing.length ? 'missing: ' + missing.join(',') : 'required tables present' };
  });
  await check('email_outbox', async () => {
    const r = await first(db, `SELECT
      SUM(CASE WHEN status IN ('queued','queued_no_provider','retry_scheduled','sending') THEN 1 ELSE 0 END) backlog,
      SUM(CASE WHEN status='dead' THEN 1 ELSE 0 END) dead FROM email_outbox`);
    const backlog = r?.backlog || 0, dead = r?.dead || 0;
    return { status: dead ? 'degraded' : 'ok', detail: `backlog ${backlog}, dead ${dead}`, data: { backlog, dead } };
  });
  await check('jobs', async () => {
    const r = await first(db, `SELECT SUM(CASE WHEN status='dead' THEN 1 ELSE 0 END) dead,
      SUM(CASE WHEN status='leased' AND lease_expires_at < ? THEN 1 ELSE 0 END) expired_leases
      FROM execution_jobs`, iso(Date.now()));
    const dead = r?.dead || 0, expired = r?.expired_leases || 0;
    return { status: dead || expired ? 'degraded' : 'ok',
      detail: `dead ${dead}, expired leases ${expired}`, data: { dead, expiredLeases: expired } };
  });
  await check('ledger', async () => {
    const r = await first(db, `SELECT COUNT(*) c FROM ledger_journals j WHERE
      COALESCE((SELECT SUM(debit_minor) FROM ledger_entries e WHERE e.journal_id=j.id),0) <>
      COALESCE((SELECT SUM(credit_minor) FROM ledger_entries e WHERE e.journal_id=j.id),0)`);
    const unbalanced = r?.c || 0;
    return { status: unbalanced ? 'down' : 'ok',
      detail: unbalanced ? unbalanced + ' unbalanced SIM journals' : 'SIM ledger journals balanced',
      data: { unbalanced } };
  });
  const providers = providerConfig(env);
  checks.push({ name: 'providers', status: 'ok', latencyMs: 0,
    detail: 'configured flags only; no secret values', providers });
  const status = checks.some(c => c.status === 'down') ? 'down'
    : checks.some(c => c.status === 'degraded') ? 'degraded' : 'ok';
  return { status, ready: status !== 'down', checkedAt: iso(Date.now()), checks, providers };
}
export async function runSyntheticCheck(db, env = {}, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now();
  const health = await deepHealth(db, env);
  const results = [{ name: 'synthetic_internal', status: health.status,
    latencyMs: health.checks.reduce((a, c) => a + (c.latencyMs || 0), 0),
    detail: 'deep readiness ' + health.status }];
  const base = env.SYNTHETIC_BASE_URL || env.APP_BASE_URL;
  if ((opts.external ?? (env.SYNTHETIC_ENABLED === '1')) && base) {
    const t = Date.now();
    try {
      const url = new URL('/api/health/live', base);
      if (url.protocol !== 'https:' && url.hostname !== 'localhost') throw new Error('https required');
      const fetchImpl = opts.fetchImpl || fetch;
      const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 5000);
      try {
        const resp = await fetchImpl(url.toString(), { signal: ctrl.signal });
        results.push({ name: 'synthetic_http', status: resp.ok ? 'ok' : 'down',
          latencyMs: Date.now() - t, detail: 'GET /api/health/live -> ' + resp.status });
      } finally { clearTimeout(timer); }
    } catch (e) {
      results.push({ name: 'synthetic_http', status: 'down', latencyMs: Date.now() - t,
        detail: 'synthetic fetch failed: ' + String(e?.name || 'Error').slice(0, 60) });
    }
  } else {
    results.push({ name: 'synthetic_http', status: 'degraded', latencyMs: 0,
      detail: 'external synthetic not enabled (SYNTHETIC_ENABLED/base URL); not counted as uptime' });
  }
  if (await hasOpsSchema(db))
    for (const r of results)
      await run(db, 'INSERT INTO ops_health_checks(id,check_name,status,latency_ms,detail,checked_at) VALUES(?,?,?,?,?,?)',
        uid('chk'), r.name, r.status, r.latencyMs, r.detail.slice(0, 200), iso(nowMs));
  return { checkedAt: iso(nowMs), health: health.status, results };
}

/* ---------- alerts ---------- */
export const ALERT_RULES = [
  { id: 'readiness_down', severity: 'critical', summary: 'Deep readiness is down' },
  { id: 'ledger_unbalanced', severity: 'critical', summary: 'SIM ledger has unbalanced journals' },
  { id: 'error_rate_15m', severity: 'high', summary: '5xx error rate above 20% over 15 minutes (min 20 requests)' },
  { id: 'email_dead', severity: 'medium', summary: 'Email outbox has dead letters' },
  { id: 'jobs_dead', severity: 'medium', summary: 'Execution jobs are dead or leases expired' },
  { id: 'backup_stale', severity: 'medium', summary: 'No successful backup/drill recorded in ops ledger within 26 hours' },
  { id: 'synthetic_down', severity: 'high', summary: 'Latest recorded synthetic check is down' },
];
async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text));
  return [...new Uint8Array(sig)].map(x => x.toString(16).padStart(2, '0')).join('');
}
export async function deliverAlert(alert, env = {}, opts = {}) {
  if (!env.ALERT_WEBHOOK_URL) return { deliveryStatus: 'not_configured', sent: false };
  let url;
  try { url = new URL(env.ALERT_WEBHOOK_URL); } catch { return { deliveryStatus: 'failed', sent: false, error: 'invalid alert webhook URL' }; }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost')
    return { deliveryStatus: 'failed', sent: false, error: 'alert webhook must be https' };
  const body = JSON.stringify({ product: 'AETHERMIND', kind: 'alert', alert: redactValue(alert) });
  const headers = { 'Content-Type': 'application/json', 'X-Aethermind-Event': 'alert.firing' };
  if (env.ALERT_WEBHOOK_SECRET) {
    const ts = String(Math.floor((opts.nowMs ?? Date.now()) / 1000));
    headers['X-Aethermind-Timestamp'] = ts;
    headers['X-Aethermind-Signature'] = 'sha256=' + await hmacHex(env.ALERT_WEBHOOK_SECRET, ts + '.' + body);
  }
  const fetchImpl = opts.fetchImpl || fetch;
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const resp = await fetchImpl(url.toString(), { method: 'POST', headers, body, signal: ctrl.signal });
    return resp.ok ? { deliveryStatus: 'sent', sent: true, status: resp.status }
      : { deliveryStatus: 'failed', sent: false, status: resp.status };
  } catch (e) {
    return { deliveryStatus: 'failed', sent: false, error: String(e?.name || 'Error').slice(0, 60) };
  } finally { clearTimeout(timer); }
}
export async function evaluateAlerts(db, env = {}, opts = {}) {
  if (!(await hasOpsSchema(db))) return { evaluated: false, reason: 'ops schema not applied', firing: [] };
  const nowMs = opts.nowMs ?? Date.now();
  const health = await deepHealth(db, env);
  const byName = Object.fromEntries(health.checks.map(c => [c.name, c]));
  const m = await first(db, `SELECT COALESCE(SUM(requests),0) req, COALESCE(SUM(errors),0) err
    FROM ops_request_metrics WHERE bucket_minute >= ?`, iso(nowMs - 15 * 60000));
  const backup = await first(db, `SELECT finished_at FROM ops_backup_runs
    WHERE status='success' ORDER BY finished_at DESC LIMIT 1`);
  const synthetic = await first(db, `SELECT status, checked_at FROM ops_health_checks
    WHERE check_name IN ('synthetic_internal','synthetic_http') AND detail NOT LIKE '%not enabled%'
    ORDER BY checked_at DESC, id DESC LIMIT 1`);
  const signals = {
    readiness_down: health.status === 'down',
    ledger_unbalanced: (byName.ledger?.unbalanced || 0) > 0,
    error_rate_15m: (m?.req || 0) >= 20 && (m.err / m.req) > 0.2,
    email_dead: (byName.email_outbox?.dead || 0) > 0,
    jobs_dead: (byName.jobs?.dead || 0) > 0 || (byName.jobs?.expiredLeases || 0) > 0,
    backup_stale: !backup || Date.parse(backup.finished_at) < nowMs - 26 * 3600e3,
    synthetic_down: synthetic?.status === 'down',
  };
  const detail = { health: health.status, requests15m: m?.req || 0, errors15m: m?.err || 0,
    lastBackupAt: backup?.finished_at || null, lastSynthetic: synthetic || null };
  const firing = [], resolved = [];
  for (const rule of ALERT_RULES) {
    const existing = await first(db, `SELECT * FROM ops_alert_events
      WHERE rule_id=? AND status='firing' ORDER BY first_seen_at DESC LIMIT 1`, rule.id);
    if (signals[rule.id]) {
      if (existing) {
        await run(db, 'UPDATE ops_alert_events SET last_seen_at=?, detail_json=? WHERE id=?',
          iso(nowMs), JSON.stringify(redactValue(detail)), existing.id);
        firing.push({ id: existing.id, ruleId: rule.id, severity: rule.severity,
          deliveryStatus: existing.delivery_status, deduped: true });
      } else {
        const alert = { id: uid('alr'), ruleId: rule.id, severity: rule.severity,
          status: 'firing', summary: rule.summary, firstSeenAt: iso(nowMs) };
        const delivery = await deliverAlert(alert, env, opts);
        await run(db, `INSERT INTO ops_alert_events(id,rule_id,severity,status,summary,detail_json,
          delivery_status,delivery_attempts,last_delivery_at,first_seen_at,last_seen_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?)`, alert.id, rule.id, rule.severity, 'firing', rule.summary,
          JSON.stringify(redactValue(detail)), delivery.deliveryStatus,
          delivery.deliveryStatus === 'not_configured' ? 0 : 1,
          delivery.deliveryStatus === 'not_configured' ? null : iso(nowMs), iso(nowMs), iso(nowMs));
        structuredLog('warn', 'alert.firing', { ruleId: rule.id, severity: rule.severity,
          deliveryStatus: delivery.deliveryStatus });
        firing.push({ ...alert, deliveryStatus: delivery.deliveryStatus, sent: delivery.sent });
      }
    } else if (existing) {
      await run(db, "UPDATE ops_alert_events SET status='resolved', resolved_at=?, last_seen_at=? WHERE id=?",
        iso(nowMs), iso(nowMs), existing.id);
      resolved.push({ id: existing.id, ruleId: rule.id });
    }
  }
  return { evaluated: true, evaluatedAt: iso(nowMs), signals, firing, resolved,
    alertProviderConfigured: !!env.ALERT_WEBHOOK_URL };
}
export async function recordBackupRun(db, b = {}, nowMs = Date.now()) {
  if (!(await hasOpsSchema(db))) throw new Error('ops schema not applied');
  const kind = ['export', 'drill', 'restore'].includes(b.kind) ? b.kind : null;
  const status = ['success', 'failed'].includes(b.status) ? b.status : null;
  if (!kind || !status) throw new Error('backup kind/status invalid');
  const sha = b.sha256 ? String(b.sha256).toLowerCase() : null;
  if (sha && !/^[a-f0-9]{64}$/.test(sha)) throw new Error('sha256 invalid');
  const rows = b.rows === undefined || b.rows === null ? null : Number(b.rows);
  if (rows !== null && (!Number.isInteger(rows) || rows < 0)) throw new Error('rows invalid');
  const started = b.startedAt && !isNaN(Date.parse(b.startedAt)) ? iso(Date.parse(b.startedAt)) : iso(nowMs);
  const finished = b.finishedAt && !isNaN(Date.parse(b.finishedAt)) ? iso(Date.parse(b.finishedAt)) : iso(nowMs);
  const id = uid('bak');
  await run(db, `INSERT INTO ops_backup_runs(id,kind,status,rows,sha256,location_label,detail,started_at,finished_at)
    VALUES(?,?,?,?,?,?,?,?,?)`, id, kind, status, rows, sha,
    String(b.locationLabel || '').replace(/[^\w .:/-]/g, '').slice(0, 120),
    String(b.detail || '').slice(0, 200), started, finished);
  return { id, kind, status, rows, sha256: sha, startedAt: started, finishedAt: finished };
}
export async function opsDashboard(db, env = {}, nowMs = Date.now()) {
  const health = await deepHealth(db, env);
  if (!(await hasOpsSchema(db)))
    return { schemaApplied: false, health, isolate: metricsSnapshot(),
      note: 'Persisted metrics unavailable until migration 0008 is applied.' };
  const windowAgg = async mins => {
    const r = await first(db, `SELECT COALESCE(SUM(requests),0) requests, COALESCE(SUM(errors),0) errors,
      COALESCE(SUM(duration_ms_total),0) dur_total, COALESCE(MAX(duration_ms_max),0) dur_max
      FROM ops_request_metrics WHERE bucket_minute >= ?`, iso(nowMs - mins * 60000));
    return { windowMinutes: mins, requests: r.requests, serverErrors: r.errors,
      errorRate: r.requests ? +(r.errors / r.requests).toFixed(4) : 0,
      avgDurationMs: r.requests ? +(r.dur_total / r.requests).toFixed(2) : 0, maxDurationMs: r.dur_max };
  };
  const byRoute = await all(db, `SELECT method, route, SUM(requests) requests, SUM(errors) errors,
    SUM(duration_ms_total) dur_total FROM ops_request_metrics WHERE bucket_minute >= ?
    GROUP BY method, route ORDER BY requests DESC LIMIT 20`, iso(nowMs - 24 * 3600e3));
  const byStatusClass = await all(db, `SELECT status_class, SUM(requests) requests
    FROM ops_request_metrics WHERE bucket_minute >= ? GROUP BY status_class`, iso(nowMs - 24 * 3600e3));
  const errors = await all(db, `SELECT request_id, method, route, status, error_code, created_at
    FROM ops_error_events ORDER BY created_at DESC, id DESC LIMIT 20`);
  const alerts = await all(db, `SELECT id, rule_id, severity, status, summary, delivery_status,
    delivery_attempts, first_seen_at, last_seen_at, resolved_at FROM ops_alert_events
    ORDER BY last_seen_at DESC LIMIT 20`);
  const synthetic = await first(db, `SELECT COUNT(*) total,
    SUM(CASE WHEN status='ok' THEN 1 ELSE 0 END) ok FROM ops_health_checks
    WHERE check_name IN ('synthetic_internal','synthetic_http') AND detail NOT LIKE '%not enabled%'
    AND checked_at >= ?`, iso(nowMs - 24 * 3600e3));
  const latestChecks = await all(db, `SELECT check_name, status, latency_ms, detail, checked_at
    FROM ops_health_checks ORDER BY checked_at DESC, id DESC LIMIT 10`);
  const backups = await all(db, `SELECT id, kind, status, rows, sha256, location_label, started_at, finished_at
    FROM ops_backup_runs ORDER BY finished_at DESC LIMIT 10`);
  return { schemaApplied: true, generatedAt: iso(nowMs), health, isolate: metricsSnapshot(),
    persisted: { lastHour: await windowAgg(60), last24h: await windowAgg(1440),
      byRoute24h: byRoute.map(r => ({ method: r.method, route: r.route, requests: r.requests,
        errors: r.errors, avgDurationMs: r.requests ? +(r.dur_total / r.requests).toFixed(2) : 0 })),
      byStatusClass24h: Object.fromEntries(byStatusClass.map(r => [r.status_class, r.requests])) },
    recentErrors: errors.map(r => ({ requestId: r.request_id, method: r.method, route: r.route,
      status: r.status, errorCode: r.error_code, at: r.created_at })),
    alerts: alerts.map(r => ({ id: r.id, ruleId: r.rule_id, severity: r.severity, status: r.status,
      summary: r.summary, deliveryStatus: r.delivery_status, deliveryAttempts: r.delivery_attempts,
      firstSeenAt: r.first_seen_at, lastSeenAt: r.last_seen_at, resolvedAt: r.resolved_at })),
    synthetic24h: { recordedChecks: synthetic?.total || 0, okChecks: synthetic?.ok || 0,
      okRate: synthetic?.total ? +(synthetic.ok / synthetic.total).toFixed(4) : null,
      note: 'Rate over recorded synthetic checks only; null means no checks recorded, not 100% uptime.' },
    latestChecks: latestChecks.map(r => ({ name: r.check_name, status: r.status,
      latencyMs: r.latency_ms, detail: r.detail, at: r.checked_at })),
    backups: backups.map(r => ({ id: r.id, kind: r.kind, status: r.status, rows: r.rows,
      sha256: r.sha256, locationLabel: r.location_label, startedAt: r.started_at, finishedAt: r.finished_at })),
    retention: retentionOf(env), providers: providerConfig(env), alertRules: ALERT_RULES };
}
