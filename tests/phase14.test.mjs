import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as repo from '../worker/src/db.mjs';
import * as up from '../worker/src/upgrade.mjs';
import * as jobs from '../worker/src/jobs.mjs';
import { openSqlite } from '../db/sqlite-adapter.mjs';
import { SCHEMA_0004 } from '../worker/src/schema-sql.mjs';
import worker from '../worker/src/index.mjs';
import { _resetRateLimits } from '../worker/src/security.mjs';

const sql = f => readFileSync(new URL('../db/migrations/' + f, import.meta.url), 'utf8');
async function fresh() {
  const db = openSqlite();
  for (const [v, f] of [['0001','0001_normalized_schema.sql'],['0002','0002_backend_upgrade.sql'],['0003','0003_refund_claims.sql'],['0004_scalability_jobs','0004_scalability_jobs.sql']])
    await repo.applyMigration(db, v, sql(f));
  return db;
}
const reg = (db, n) => repo.register(db, { name: n, email: n.toLowerCase() + '@p14.local', password: 'password-123', orgName: n + ' Org' });

test('migration 0004 idempotent, schema-sql in sync, rollback drops jobs only', async () => {
  assert.equal(SCHEMA_0004, sql('0004_scalability_jobs.sql'));
  const db = await fresh();
  const again = await repo.applyMigration(db, '0004_scalability_jobs', sql('0004_scalability_jobs.sql'));
  assert.equal(again.idempotentReplay, true);
  const { org } = await reg(db, 'Mig');
  await db.batch(repo.splitSql(sql('0004_rollback.sql')).map(s => db.prepare(s)));
  const tables = (await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).results.map(r => r.name);
  assert.ok(!tables.includes('execution_jobs')); assert.ok(tables.includes('organizations'));
  assert.ok(await repo.getOrg(db, org.id), 'org data preserved through rollback');
});

test('pagination caps + SQL-side search + status filter', async () => {
  const db = await fresh(); const { user, org } = await reg(db, 'Page');
  const at = new Date().toISOString(); const stmts = [];
  for (let i = 0; i < 250; i++) stmts.push(db.prepare("INSERT INTO agents(id,org_id,owner_user_id,name,description,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
    .bind('agt_p' + i, org.id, user.id, 'Agent ' + i, i === 249 ? 'needle' : 'hay', at, at));
  for (let i = 0; i < 150; i++) stmts.push(db.prepare("INSERT INTO missions(id,org_id,title,status,created_by,created_at,updated_at) VALUES(?,?,?,'draft',?,?,?)")
    .bind('mis_p' + i, org.id, 'M' + i, user.id, at, at));
  await db.batch(stmts);
  assert.equal((await repo.searchAgents(db, org.id)).length, 100, 'default page 100');
  assert.equal((await repo.searchAgents(db, org.id, '', '', { limit: 9999 })).length, 250, 'cap 500 not 9999');
  assert.equal((await repo.searchAgents(db, org.id, '', '', { limit: 100, offset: 200 })).length, 50);
  const found = await repo.searchAgents(db, org.id, 'needle');
  assert.equal(found.length, 1); assert.equal(found[0].id, 'agt_p249');
  assert.equal((await repo.listMissions(db, org.id)).length, 100);
  assert.equal((await repo.listMissions(db, org.id, { status: 'running' })).length, 0);
});

test('jobs: enqueue idempotent, atomic claim, fencing, heartbeat, complete', async () => {
  const db = await fresh(); const { user, org } = await reg(db, 'Jobs');
  const a = await jobs.enqueueJob(db, org.id, user.id, { kind: 'mission-execution', payload: { x: 1 } }, 'k1');
  const b = await jobs.enqueueJob(db, org.id, user.id, { kind: 'mission-execution' }, 'k1');
  assert.equal(a.job.id, b.job.id); assert.equal(b.idempotentReplay, true);
  // 10 concurrent claims, one job: exactly one winner
  const claims = await Promise.all(Array.from({ length: 10 }, (_, i) => jobs.claimJob(db, org.id, 'w' + i)));
  const winners = claims.filter(c => c.job);
  assert.equal(winners.length, 1);
  const w = winners[0];
  await assert.rejects(() => jobs.completeJob(db, org.id, user.id, w.job.id,
    { workerId: 'stale', fencingToken: w.job.fencingToken, leaseToken: w.leaseToken }), /fencing/);
  await assert.rejects(() => jobs.completeJob(db, org.id, user.id, w.job.id,
    { workerId: w.job.leaseOwner, fencingToken: w.job.fencingToken - 1, leaseToken: w.leaseToken }), /fencing/);
  const hb = await jobs.heartbeatJob(db, org.id, w.job.id,
    { workerId: w.job.leaseOwner, fencingToken: w.job.fencingToken, leaseToken: w.leaseToken, leaseSeconds: 120 });
  assert.ok(hb.job.leaseExpiresAt > w.job.leaseExpiresAt);
  const done = await jobs.completeJob(db, org.id, user.id, w.job.id,
    { workerId: w.job.leaseOwner, fencingToken: w.job.fencingToken, leaseToken: w.leaseToken, result: { ok: true } });
  assert.equal(done.job.status, 'completed');
  const detail = await jobs.getJob(db, org.id, w.job.id);
  assert.ok(detail.events.some(e => e.event === 'completed'));
});

test('jobs: retry backoff, dead-letter, lease-expiry reclaim + recovery', async () => {
  const db = await fresh(); const { user, org } = await reg(db, 'Retry');
  const { job } = await jobs.enqueueJob(db, org.id, user.id, { kind: 'export', maxAttempts: 2 });
  const c1 = await jobs.claimJob(db, org.id, 'w1');
  const f1 = await jobs.failJob(db, org.id, user.id, job.id,
    { workerId: 'w1', fencingToken: c1.job.fencingToken, leaseToken: c1.leaseToken, error: 'boom' });
  assert.equal(f1.job.status, 'queued'); assert.equal(f1.deadLetter, false); assert.ok(f1.retryInSeconds >= 5);
  assert.equal((await jobs.claimJob(db, org.id, 'w2')).job, null, 'backoff not yet claimable');
  await db.prepare("UPDATE execution_jobs SET available_at='2000-01-01T00:00:00.000Z' WHERE id=?").bind(job.id).run();
  const c2 = await jobs.claimJob(db, org.id, 'w2');
  assert.equal(c2.job.attempts, 2); assert.ok(c2.job.fencingToken > c1.job.fencingToken);
  // stale w1 cannot complete after reclaim
  await assert.rejects(() => jobs.completeJob(db, org.id, user.id, job.id,
    { workerId: 'w1', fencingToken: c1.job.fencingToken, leaseToken: c1.leaseToken }), /fencing/);
  const f2 = await jobs.failJob(db, org.id, user.id, job.id,
    { workerId: 'w2', fencingToken: c2.job.fencingToken, leaseToken: c2.leaseToken, error: 'boom2' });
  assert.equal(f2.job.status, 'dead'); assert.equal(f2.deadLetter, true);
  // expired lease reclaim + recover sweep
  const j2 = (await jobs.enqueueJob(db, org.id, user.id, { kind: 'maintenance', maxAttempts: 1 })).job;
  await jobs.claimJob(db, org.id, 'w3');
  await db.prepare("UPDATE execution_jobs SET lease_expires_at='2000-01-01T00:00:00.000Z' WHERE id=?").bind(j2.id).run();
  const rec = await jobs.recoverJobs(db, org.id);
  assert.equal(rec.deadLettered, 1);
  assert.equal((await jobs.getJob(db, org.id, j2.id)).status, 'dead');
});

test('jobs: tenant isolation + emergency stop blocks enqueue/claim', async () => {
  const db = await fresh(); const A = await reg(db, 'TenA'); const B = await reg(db, 'TenB');
  const { job } = await jobs.enqueueJob(db, A.org.id, A.user.id, { kind: 'export' });
  assert.equal(await jobs.getJob(db, B.org.id, job.id), null);
  assert.equal((await jobs.listJobs(db, B.org.id)).jobs.length, 0);
  assert.equal((await jobs.claimJob(db, B.org.id, 'wb')).job, null);
  await repo.setEmergencyStop(db, A.org.id, A.user.id, true);
  await assert.rejects(() => jobs.enqueueJob(db, A.org.id, A.user.id, { kind: 'export' }), /emergency stop/);
  assert.equal((await jobs.claimJob(db, A.org.id, 'wa')).job, null);
});

test('load: 5 orgs x 20 concurrent mission creates, no cross-tenant leak, ledger balanced', async () => {
  const db = await fresh();
  const orgs = [];
  for (let i = 0; i < 5; i++) orgs.push(await reg(db, 'Load' + i));
  const t0 = performance.now();
  const results = await Promise.all(orgs.flatMap(({ user, org }, oi) =>
    Array.from({ length: 20 }, (_, i) => repo.createMission(db, org.id, user.id, { title: 'L' + oi + '-' + i }, 'load-' + oi + '-' + i))));
  const ms = performance.now() - t0;
  assert.equal(results.length, 100);
  assert.equal(new Set(results.map(m => m.id)).size, 100, 'no duplicate mission ids');
  for (const { org } of orgs) {
    const list = await repo.listMissions(db, org.id, { limit: 500 });
    assert.equal(list.length, 20); assert.ok(list.every(m => m.orgId === org.id));
    assert.equal((await repo.ledgerBalance(db, org.id)).balanced, true);
  }
  console.log('load 100 concurrent mission creates ms=' + ms.toFixed(1));
  // duplicate idempotency keys concurrently -> same mission
  const { user, org } = orgs[0];
  const dups = await Promise.all(Array.from({ length: 5 }, () =>
    repo.createMission(db, org.id, user.id, { title: 'dup' }, 'same-key').catch(e => e)));
  const ok = dups.filter(d => d && d.id);
  assert.ok(ok.length >= 1); assert.equal(new Set(ok.map(d => d.id)).size, 1);
});

test('export excludes secrets; deletion safeguard owner+confirm, no data deleted', async () => {
  const db = await fresh(); const { user, org } = await reg(db, 'Export');
  await up.createApiKey(db, org.id, user.id, { name: 'k' });
  const data = await up.exportOrg(db, org.id, user.id);
  const text = JSON.stringify(data);
  assert.ok(!/password_hash|key_hash|token_hash|amk_/.test(text), 'no secret material in export');
  assert.equal(data.org.id, org.id);
  await assert.rejects(() => up.requestOrgDeletion(db, org.id, user.id, 'wrong name'), /confirmName/);
  const r = await up.requestOrgDeletion(db, org.id, user.id, org.name);
  assert.equal(r.deletionRequested, true);
  assert.ok(await repo.getOrg(db, org.id), 'org still exists after deletion request');
  assert.equal((await up.cancelOrgDeletion(db, org.id, user.id)).deletionRequested, false);
});

test('license expiry downgrades effective edition + entitlements', async () => {
  const db = await fresh(); const { org } = await reg(db, 'Lic');
  assert.equal(await repo.effectiveEdition(db, org.id, org.edition), org.edition);
  await db.prepare("UPDATE licenses SET status='expired' WHERE org_id=?").bind(org.id).run();
  assert.equal(await repo.effectiveEdition(db, org.id, org.edition), 'starter');
  const ent = await up.entitlements(db, org.id);
  assert.equal(ent.effectiveEdition, 'starter'); assert.equal(ent.limits.agents, 5);
});

test('worker: v1 alias, correlation id, health live/ready, jobs API, metrics gate', async () => {
  _resetRateLimits();
  const db = openSqlite();
  const env = { aethermind_db: db, AETHERMIND_DATA_MODE: 'normalized',
    ASSETS: { fetch: async () => new Response('asset', { status: 200 }) } };
  const call = (path, opts = {}) => worker.fetch(new Request('https://x.test' + path, {
    method: opts.method || 'GET',
    headers: { 'content-type': 'application/json', ...(opts.token ? { authorization: 'Bearer ' + opts.token } : {}), ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined }), env);
  const live = await call('/api/v1/health/live');
  assert.equal(live.status, 200); assert.ok(live.headers.get('x-request-id'));
  assert.equal(live.headers.get('x-api-version'), '1');
  const given = await call('/api/health/live', { headers: { 'x-request-id': 'test-req-1234' } });
  assert.equal(given.headers.get('x-request-id'), 'test-req-1234');
  assert.equal((await call('/api/v2/health')).status, 404);
  assert.equal((await call('/api/health/ready')).status, 200);
  const regR = await (await call('/api/v1/register', { method: 'POST', body: { name: 'W', email: 'w@p14.local', password: 'password-123', orgName: 'W Org' } })).json();
  const login = await (await call('/api/login', { method: 'POST', body: { email: 'w@p14.local', password: 'password-123' } })).json();
  const orgId = regR.org.id;
  const enq = await call('/api/jobs?orgId=' + orgId, { method: 'POST', token: login.token, body: { orgId, kind: 'export' } });
  assert.equal(enq.status, 201);
  const claim = await (await call('/api/jobs/claim?orgId=' + orgId, { method: 'POST', token: login.token, body: { orgId, workerId: 'api-w1' } })).json();
  assert.ok(claim.job && claim.leaseToken);
  const list = await (await call('/api/jobs?orgId=' + orgId + '&limit=10', { token: login.token })).json();
  assert.equal(list.pagination.total, 1);
  assert.equal((await call('/api/ops/metrics', { token: login.token })).status, 403, 'metrics platform-admin only');
  const exp = await call('/api/org/export?orgId=' + orgId, { token: login.token });
  assert.equal(exp.status, 200);
  assert.ok(!(await exp.text()).includes('password_hash'));
});
