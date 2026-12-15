import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as repo from '../worker/src/db.mjs';
import * as obs from '../worker/src/observability.mjs';
import { openSqlite } from '../db/sqlite-adapter.mjs';
import { SCHEMA_0008 } from '../worker/src/schema-sql.mjs';
import worker from '../worker/src/index.mjs';
import { _resetRateLimits } from '../worker/src/security.mjs';

const sql = f => readFileSync(new URL('../db/migrations/' + f, import.meta.url), 'utf8');
async function fresh(upto8 = true) {
  const db = openSqlite();
  const migs = [['0001_normalized_schema', '0001_normalized_schema.sql'], ['0002_backend_upgrade', '0002_backend_upgrade.sql'],
    ['0003_refund_claims', '0003_refund_claims.sql'], ['0004_scalability_jobs', '0004_scalability_jobs.sql'],
    ['0005_agent_integrations', '0005_agent_integrations.sql'], ['0006_account_security', '0006_account_security.sql'],
    ['0007_email_delivery', '0007_email_delivery.sql']];
  if (upto8) migs.push(['0008_observability', '0008_observability.sql']);
  for (const [v, f] of migs) await repo.applyMigration(db, v, sql(f));
  return db;
}
const reg = (db, n) => repo.register(db, { name: n, email: n.toLowerCase() + '@p19.local', password: 'password-123', orgName: n + ' Org' });

test('migration 0008 sync/idempotent/rollback preserves app data', async () => {
  assert.equal(SCHEMA_0008, sql('0008_observability.sql'));
  const db = await fresh(false);
  const { user, org } = await reg(db, 'Mig19');
  await repo.applyMigration(db, '0008_observability', sql('0008_observability.sql'));
  assert.equal((await repo.applyMigration(db, '0008_observability', sql('0008_observability.sql'))).idempotentReplay, true);
  assert.ok(await obs.hasOpsSchema(db));
  await db.batch(repo.splitSql(sql('0008_rollback.sql')).map(s => db.prepare(s)));
  assert.equal(await obs.hasOpsSchema(db), false);
  assert.ok(await repo.getOrg(db, org.id));
  assert.ok(await db.prepare('SELECT id FROM users WHERE id=?').bind(user.id).first());
  await repo.applyMigration(db, '0008_observability', sql('0008_observability.sql'));
  assert.ok(await obs.hasOpsSchema(db));
});

test('structured logs redact secrets/PII; route keys collapse ids and drop query', () => {
  const line = obs.structuredLog('info', 'test.event', {
    email: 'a@b.com', token: 'abc', nested: { password: 'x', ok: 'visible' },
    bearer: 'Bearer xyz', hex: 'a'.repeat(64), plain: 'hello' });
  const s = JSON.stringify(line);
  assert.ok(!s.includes('a@b.com') && !s.includes('Bearer xyz') && !s.includes('a'.repeat(64)));
  assert.equal(line.nested.ok, 'visible'); assert.equal(line.plain, 'hello');
  assert.equal(obs.routeKey('/api/agents/agt_123456789/permissions?token=secret'),
    '/api/agents/:id/permissions');
});

test('persisted metrics aggregate by minute/route/status, errors recorded, retention prunes', async () => {
  const db = await fresh();
  const t0 = Date.parse('2026-12-15T10:00:30Z');
  for (let i = 0; i < 3; i++)
    await obs.recordRequest(db, { requestId: 'req_' + i, method: 'GET', path: '/api/agents/agt_123456', status: 200, durationMs: 10 + i, nowMs: t0 + i * 1000 });
  await obs.recordRequest(db, { requestId: 'req_err', method: 'POST', path: '/api/missions', status: 500, durationMs: 99, nowMs: t0 });
  const rows = (await db.prepare('SELECT * FROM ops_request_metrics').all()).results;
  assert.equal(rows.length, 2);
  const get = rows.find(r => r.method === 'GET');
  assert.equal(get.requests, 3); assert.equal(get.route, '/api/agents/:id');
  assert.equal(get.duration_ms_max, 12);
  const errs = (await db.prepare('SELECT * FROM ops_error_events').all()).results;
  assert.equal(errs.length, 1); assert.equal(errs[0].error_code, 'http_500');
  assert.ok(!JSON.stringify(rows).includes('agt_123456'), 'no raw ids stored');
  // Old bucket pruned by retention.
  await obs.recordRequest(db, { requestId: 'req_old', method: 'GET', path: '/api/health', status: 200, durationMs: 1, nowMs: t0 - 40 * 86400e3 });
  const pruned = await obs.pruneObservability(db, {}, t0);
  assert.equal(pruned.pruned, true); assert.ok(pruned.deleted.metrics >= 1);
  assert.equal((await db.prepare('SELECT COUNT(*) c FROM ops_request_metrics').first()).c, 2);
});

test('deep health: ok on full schema, degraded on dead email, providers are flags only', async () => {
  const db = await fresh(); await reg(db, 'Health19');
  let h = await obs.deepHealth(db, { RESEND_API_KEY: 're_secretvalue', EMAIL_FROM: 'x@y.z' });
  assert.equal(h.status, 'ok'); assert.equal(h.ready, true);
  assert.equal(h.providers.email, true); assert.equal(h.providers.alertWebhook, false);
  assert.ok(!JSON.stringify(h).includes('re_secretvalue'));
  await db.prepare(`INSERT INTO email_outbox(id,recipient,purpose,status,created_at)
    VALUES('eml_dead','a@b.c','email_verify','dead','2026-12-15T00:00:00Z')`).run();
  h = await obs.deepHealth(db, {});
  assert.equal(h.status, 'degraded'); assert.equal(h.ready, true);
  const db2 = await fresh(false);
  h = await obs.deepHealth(db2, {});
  assert.equal(h.status, 'down'); assert.equal(h.ready, false);
});

test('alerts: truthful not_configured, dedupe, resolve, signed webhook delivery', async () => {
  const db = await fresh(); await reg(db, 'Alert19');
  // No backup recorded -> backup_stale fires; no provider -> not sent.
  let r = await obs.evaluateAlerts(db, {});
  assert.equal(r.alertProviderConfigured, false);
  const stale = r.firing.find(a => a.ruleId === 'backup_stale');
  assert.ok(stale); assert.equal(stale.deliveryStatus, 'not_configured'); assert.equal(stale.sent, false);
  // Dedupe on re-evaluate.
  r = await obs.evaluateAlerts(db, {});
  assert.equal(r.firing.find(a => a.ruleId === 'backup_stale').deduped, true);
  assert.equal((await db.prepare("SELECT COUNT(*) c FROM ops_alert_events WHERE rule_id='backup_stale' AND status='firing'").first()).c, 1);
  // Record backup -> resolves.
  const bak = await obs.recordBackupRun(db, { kind: 'drill', status: 'success', rows: 10, sha256: 'b'.repeat(64), locationLabel: 'backups/x.sql' });
  assert.ok(bak.id);
  await assert.rejects(() => obs.recordBackupRun(db, { kind: 'drill', status: 'success', sha256: 'nope' }), /sha256/);
  r = await obs.evaluateAlerts(db, {});
  assert.ok(r.resolved.some(a => a.ruleId === 'backup_stale'));
  // Signed webhook: dead email fires and delivers via injected fetch.
  await db.prepare(`INSERT INTO email_outbox(id,recipient,purpose,status,created_at)
    VALUES('eml_dead2','a@b.c','email_verify','dead','2026-12-15T00:00:00Z')`).run();
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init }; return { ok: true, status: 200 }; };
  r = await obs.evaluateAlerts(db, { ALERT_WEBHOOK_URL: 'https://alerts.example.test/hook', ALERT_WEBHOOK_SECRET: 's3cret' }, { fetchImpl });
  const dead = r.firing.find(a => a.ruleId === 'email_dead');
  assert.equal(dead.deliveryStatus, 'sent'); assert.equal(dead.sent, true);
  assert.match(seen.init.headers['X-Aethermind-Signature'], /^sha256=[a-f0-9]{64}$/);
  assert.ok(!seen.init.body.includes('s3cret') && !seen.init.body.includes('a@b.c'));
  // http webhook refused.
  const bad = await obs.deliverAlert({ id: 'x' }, { ALERT_WEBHOOK_URL: 'http://evil.example/hook' }, { fetchImpl });
  assert.equal(bad.deliveryStatus, 'failed'); assert.equal(bad.sent, false);
});

test('synthetic checks recorded; dashboard uptime only from recorded checks', async () => {
  const db = await fresh(); await reg(db, 'Syn19');
  let d = await obs.opsDashboard(db, {});
  assert.equal(d.synthetic24h.recordedChecks, 0);
  assert.equal(d.synthetic24h.okRate, null, 'no checks is not 100% uptime');
  const r = await obs.runSyntheticCheck(db, {});
  assert.equal(r.health, 'ok');
  assert.equal(r.results.find(x => x.name === 'synthetic_http').status, 'degraded');
  const ext = await obs.runSyntheticCheck(db, { SYNTHETIC_ENABLED: '1', APP_BASE_URL: 'https://example.test' },
    { fetchImpl: async () => ({ ok: true, status: 200 }) });
  assert.equal(ext.results.find(x => x.name === 'synthetic_http').status, 'ok');
  d = await obs.opsDashboard(db, {});
  assert.ok(d.synthetic24h.recordedChecks >= 3);
  assert.ok(d.synthetic24h.okRate > 0 && d.synthetic24h.okRate <= 1);
  assert.equal(d.schemaApplied, true);
  assert.ok(Array.isArray(d.alertRules) && d.alertRules.length === 7);
});

test('worker: deep readiness, ops dashboard platform-admin only, requests persisted', async () => {
  _resetRateLimits();
  const db = await fresh();
  const env = { aethermind_db: db, AETHERMIND_DATA_MODE: 'normalized',
    ASSETS: { fetch: async () => new Response('asset') } };
  const call = async (path, opts = {}) => {
    const resp = await worker.fetch(new Request('https://x.test' + path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json', Origin: 'https://x.test',
        ...(opts.token ? { Authorization: 'Bearer ' + opts.token } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined }), env);
    return { status: resp.status, data: await resp.json().catch(() => ({})) };
  };
  let r = await call('/api/health/ready');
  assert.equal(r.status, 200); assert.equal(r.data.ready, true);
  assert.ok(r.data.checks.some(c => c.name === 'migrations' && c.status === 'ok'));
  assert.equal(r.data.mainnet, false); assert.equal(r.data.finance, 'simulation-only');
  r = await call('/api/register', { method: 'POST', body: { name: 'Ops19', email: 'ops19@p19.local', password: 'password-123', orgName: 'Ops19 Org' } });
  assert.equal(r.status, 201);
  r = await call('/api/login', { method: 'POST', body: { email: 'ops19@p19.local', password: 'password-123' } });
  assert.equal(r.status, 200);
  const token = r.data.token; assert.ok(token);
  r = await call('/api/ops/dashboard', { token });
  assert.equal(r.status, 403, 'non-platform-admin blocked');
  await db.prepare("UPDATE users SET platform_role='platform-admin' WHERE email='ops19@p19.local'").run();
  r = await call('/api/ops/dashboard', { token });
  assert.equal(r.status, 200);
  assert.ok(r.data.dashboard.persisted.last24h.requests >= 3, 'worker requests persisted');
  assert.ok(!JSON.stringify(r.data).includes('ops19@p19.local'), 'no PII in dashboard');
  r = await call('/api/ops/synthetic', { method: 'POST', token, body: {} });
  assert.equal(r.status, 200); assert.equal(r.data.health, 'ok');
  r = await call('/api/ops/backup-runs', { method: 'POST', token,
    body: { kind: 'drill', status: 'success', rows: 934, sha256: 'c'.repeat(64), locationLabel: 'backups/x.sql' } });
  assert.equal(r.status, 201);
  r = await call('/api/ops/alerts/evaluate', { method: 'POST', token, body: {} });
  assert.equal(r.status, 200); assert.equal(r.data.evaluated, true);
  assert.ok(!r.data.firing.some(a => a.ruleId === 'backup_stale'), 'fresh backup clears stale rule');
});
