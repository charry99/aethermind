// Phase 14 durable execution jobs (D1/SQLite).
// Atomic claim + lease + fencing token: a stale worker that lost its lease
// cannot complete/fail a job reclaimed by another worker (fencing mismatch).
// This is a job RECORD/lease system; it does not by itself run external agents.
import { id, now } from './core.mjs';
import { cleanStr } from './security.mjs';
const first = (db, sql, ...b) => db.prepare(sql).bind(...b).first();
const all = async (db, sql, ...b) => (await db.prepare(sql).bind(...b).all()).results || [];
const run = (db, sql, ...b) => db.prepare(sql).bind(...b).run();
const changes = r => (r && r.meta && typeof r.meta.changes === 'number') ? r.meta.changes : 0;
export const JOB_KINDS = ['mission-execution','swarm-simulation','evidence-verify','export','maintenance'];
const hex = n => [...crypto.getRandomValues(new Uint8Array(n))].map(x => x.toString(16).padStart(2,'0')).join('');
export const pageParams = (opts = {}) => ({
  limit: Math.min(500, Math.max(1, Math.floor(Number(opts.limit)) || 100)),
  offset: Math.min(100000, Math.max(0, Math.floor(Number(opts.offset)) || 0)),
});
function shape(r) { if (!r) return null; return { id: r.id, orgId: r.org_id, missionId: r.mission_id, kind: r.kind,
  status: r.status, payload: JSON.parse(r.payload_json || '{}'), result: r.result_json ? JSON.parse(r.result_json) : null,
  error: r.error, attempts: r.attempts, maxAttempts: r.max_attempts, availableAt: r.available_at,
  leaseOwner: r.lease_owner, leaseExpiresAt: r.lease_expires_at, fencingToken: r.fencing_token,
  createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at, completedAt: r.completed_at }; }
const eventStmt = (db, orgId, jobId, event, workerId, fencing, detail='') =>
  db.prepare('INSERT INTO execution_job_events(id,org_id,job_id,event,worker_id,fencing_token,detail,created_at) VALUES(?,?,?,?,?,?,?,?)')
    .bind(id('jev'), orgId, jobId, event, workerId || null, fencing || 0, cleanStr(detail,300), now());
const auditStmt = (db, orgId, actor, action, detail) =>
  db.prepare('INSERT INTO audit_records(id,org_id,actor_user_id,action,detail,created_at) VALUES(?,?,?,?,?,?)')
    .bind(id('aud'), orgId, actor || null, action, cleanStr(detail,300), now());

export async function enqueueJob(db, orgId, actor, b = {}, idempotencyKey) {
  const org = await first(db, 'SELECT emergency_stop,edition FROM organizations WHERE id=?', orgId);
  if (!org) throw new Error('org not found');
  if (org.emergency_stop) throw new Error('emergency stop active: job enqueue blocked');
  const kind = JOB_KINDS.includes(b.kind) ? b.kind : null;
  if (!kind) throw new Error('invalid job kind');
  if (b.missionId && !(await first(db, 'SELECT id FROM missions WHERE org_id=? AND id=?', orgId, b.missionId)))
    throw new Error('mission not found in org');
  if (idempotencyKey) {
    const prev = await first(db, 'SELECT * FROM execution_jobs WHERE org_id=? AND idempotency_key=?', orgId, idempotencyKey);
    if (prev) return { job: shape(prev), idempotentReplay: true };
  }
  const pending = (await first(db, "SELECT COUNT(*) c FROM execution_jobs WHERE org_id=? AND status IN ('queued','leased')", orgId)).c;
  const cap = { starter: 20, professional: 200, business: 2000, enterprise: 20000 }[org.edition] || 200;
  if (pending >= cap) throw new Error('pending job limit reached for edition ' + org.edition);
  const payload = (b.payload && typeof b.payload === 'object' && !Array.isArray(b.payload)) ? b.payload : {};
  if (JSON.stringify(payload).length > 8192) throw new Error('job payload too large');
  const job = { id: id('job'), orgId, missionId: b.missionId || null, kind,
    maxAttempts: Math.min(10, Math.max(1, Math.floor(Number(b.maxAttempts)) || 3)), createdAt: now() };
  try {
    await db.batch([
      db.prepare(`INSERT INTO execution_jobs(id,org_id,mission_id,kind,payload_json,idempotency_key,max_attempts,available_at,created_by,created_at,updated_at)
        SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM organizations WHERE id=? AND emergency_stop=0)`)
        .bind(job.id, orgId, job.missionId, kind, JSON.stringify(payload), idempotencyKey || null, job.maxAttempts, job.createdAt, actor, job.createdAt, job.createdAt, orgId),
      eventStmt(db, orgId, job.id, 'enqueued', actor, 0, kind),
      auditStmt(db, orgId, actor, 'job.enqueued', kind + ' ' + job.id),
    ]);
  } catch (e) {
    if (idempotencyKey && /UNIQUE|constraint/i.test(e.message)) {
      const prev = await first(db, 'SELECT * FROM execution_jobs WHERE org_id=? AND idempotency_key=?', orgId, idempotencyKey);
      if (prev) return { job: shape(prev), idempotentReplay: true };
    }
    throw e;
  }
  const row = await first(db, 'SELECT * FROM execution_jobs WHERE org_id=? AND id=?', orgId, job.id);
  if (!row) throw new Error('emergency stop active: job enqueue blocked');
  return { job: shape(row) };
}

// Atomic claim: single UPDATE picks the oldest ready job (queued, or leased with
// expired lease) in this org. Fencing token increments on every claim.
export async function claimJob(db, orgId, workerId, opts = {}) {
  workerId = cleanStr(workerId, 80); if (!workerId) throw new Error('workerId required');
  const leaseSec = Math.min(3600, Math.max(5, Math.floor(Number(opts.leaseSeconds)) || 60));
  const at = now(), expires = new Date(Date.now() + leaseSec * 1000).toISOString(), token = 'lease_' + hex(16);
  const r = await run(db, `UPDATE execution_jobs SET status='leased', lease_owner=?, lease_token=?, lease_expires_at=?,
      fencing_token=fencing_token+1, attempts=attempts+1, updated_at=?
    WHERE org_id=? AND id=(SELECT id FROM execution_jobs WHERE org_id=? AND available_at<=?
      AND attempts<max_attempts AND (status='queued' OR (status='leased' AND lease_expires_at<=?))
      AND EXISTS(SELECT 1 FROM organizations WHERE id=? AND emergency_stop=0)
      ORDER BY created_at,id LIMIT 1)`, workerId, token, expires, at, orgId, orgId, at, at, orgId);
  if (!changes(r)) return { job: null, note: 'no ready job (empty, backing off, or emergency stop)' };
  const row = await first(db, 'SELECT * FROM execution_jobs WHERE lease_token=?', token);
  await eventStmt(db, orgId, row.id, row.attempts > 1 ? 'reclaimed' : 'claimed', workerId, row.fencing_token).run();
  return { job: shape(row), leaseToken: token };
}
async function leasedRow(db, orgId, jobId, workerId, fencingToken, leaseToken) {
  const r = await first(db, 'SELECT * FROM execution_jobs WHERE org_id=? AND id=?', orgId, jobId);
  if (!r) throw new Error('job not found in org');
  if (r.status !== 'leased' || r.lease_owner !== workerId || r.fencing_token !== Number(fencingToken) || r.lease_token !== leaseToken || !r.lease_expires_at || r.lease_expires_at<=now())
    throw new Error('lease/fencing mismatch: stale worker cannot mutate this job');
  return r;
}
export async function heartbeatJob(db, orgId, jobId, b = {}) {
  await leasedRow(db, orgId, jobId, cleanStr(b.workerId,80), b.fencingToken, b.leaseToken);
  const leaseSec = Math.min(3600, Math.max(5, Math.floor(Number(b.leaseSeconds)) || 60));
  const expires = new Date(Date.now() + leaseSec * 1000).toISOString();
  const r = await run(db, `UPDATE execution_jobs SET lease_expires_at=?, updated_at=? WHERE org_id=? AND id=?
    AND status='leased' AND lease_owner=? AND fencing_token=? AND lease_token=?`,
    expires, now(), orgId, jobId, cleanStr(b.workerId,80), Number(b.fencingToken), b.leaseToken);
  if (!changes(r)) throw new Error('lease/fencing mismatch: stale worker cannot mutate this job');
  return { job: shape(await first(db, 'SELECT * FROM execution_jobs WHERE org_id=? AND id=?', orgId, jobId)) };
}
export async function completeJob(db, orgId, actor, jobId, b = {}) {
  const row = await leasedRow(db, orgId, jobId, cleanStr(b.workerId,80), b.fencingToken, b.leaseToken);
  const result = (b.result && typeof b.result === 'object') ? b.result : {};
  if (JSON.stringify(result).length > 8192) throw new Error('job result too large');
  const r = await run(db, `UPDATE execution_jobs SET status='completed', result_json=?, error=NULL, completed_at=?,
      lease_owner=NULL, lease_token=NULL, lease_expires_at=NULL, updated_at=?
    WHERE org_id=? AND id=? AND status='leased' AND lease_owner=? AND fencing_token=? AND lease_token=?`,
    JSON.stringify(result), now(), now(), orgId, jobId, cleanStr(b.workerId,80), Number(b.fencingToken), b.leaseToken);
  if (!changes(r)) throw new Error('lease/fencing mismatch: stale worker cannot mutate this job');
  await db.batch([eventStmt(db, orgId, jobId, 'completed', b.workerId, row.fencing_token),
    auditStmt(db, orgId, actor, 'job.completed', row.kind + ' ' + jobId)]);
  return { job: shape(await first(db, 'SELECT * FROM execution_jobs WHERE org_id=? AND id=?', orgId, jobId)) };
}
export async function failJob(db, orgId, actor, jobId, b = {}) {
  const row = await leasedRow(db, orgId, jobId, cleanStr(b.workerId,80), b.fencingToken, b.leaseToken);
  const dead = row.attempts >= row.max_attempts;
  const backoffSec = Math.min(3600, 5 * 2 ** Math.max(0, row.attempts - 1));
  const available = new Date(Date.now() + backoffSec * 1000).toISOString();
  const r = await run(db, `UPDATE execution_jobs SET status=?, error=?, available_at=?,
      lease_owner=NULL, lease_token=NULL, lease_expires_at=NULL, updated_at=?
    WHERE org_id=? AND id=? AND status='leased' AND lease_owner=? AND fencing_token=? AND lease_token=?`,
    dead ? 'dead' : 'queued', cleanStr(b.error || 'failed', 500), dead ? row.available_at : available, now(),
    orgId, jobId, cleanStr(b.workerId,80), Number(b.fencingToken), b.leaseToken);
  if (!changes(r)) throw new Error('lease/fencing mismatch: stale worker cannot mutate this job');
  await db.batch([eventStmt(db, orgId, jobId, dead ? 'dead-letter' : 'failed-retry', b.workerId, row.fencing_token, b.error || ''),
    auditStmt(db, orgId, actor, dead ? 'job.dead-letter' : 'job.failed', row.kind + ' ' + jobId)]);
  return { job: shape(await first(db, 'SELECT * FROM execution_jobs WHERE org_id=? AND id=?', orgId, jobId)),
    deadLetter: dead, retryInSeconds: dead ? null : backoffSec };
}
export async function cancelJob(db, orgId, actor, jobId) {
  const r = await run(db, `UPDATE execution_jobs SET status='cancelled', lease_owner=NULL, lease_token=NULL,
    lease_expires_at=NULL, updated_at=? WHERE org_id=? AND id=? AND status IN ('queued','leased')`, now(), orgId, jobId);
  if (!changes(r)) throw new Error('cancellable job not found in org');
  await eventStmt(db, orgId, jobId, 'cancelled', actor, 0).run();
  return { job: shape(await first(db, 'SELECT * FROM execution_jobs WHERE org_id=? AND id=?', orgId, jobId)) };
}
// Recovery sweep: expired leases become claimable via claimJob; this reports them
// and dead-letters jobs that exhausted attempts while leased.
export async function recoverJobs(db, orgId) {
  const at = now();
  const dead = await run(db, `UPDATE execution_jobs SET status='dead', error='lease expired after final attempt',
    lease_owner=NULL, lease_token=NULL, lease_expires_at=NULL, updated_at=?
    WHERE org_id=? AND status='leased' AND lease_expires_at<=? AND attempts>=max_attempts`, at, orgId, at);
  const expired = (await first(db, `SELECT COUNT(*) c FROM execution_jobs WHERE org_id=? AND status='leased' AND lease_expires_at<=?`, orgId, at)).c;
  return { expiredLeasesClaimable: expired, deadLettered: changes(dead) };
}
export async function listJobs(db, orgId, opts = {}) {
  const { limit, offset } = pageParams(opts);
  const status = ['queued','leased','completed','failed','dead','cancelled'].includes(opts.status) ? opts.status : null;
  const rows = await all(db, `SELECT * FROM execution_jobs WHERE org_id=? AND (? IS NULL OR status=?)
    ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`, orgId, status, status, limit, offset);
  const total = (await first(db, 'SELECT COUNT(*) c FROM execution_jobs WHERE org_id=? AND (? IS NULL OR status=?)', orgId, status, status)).c;
  return { jobs: rows.map(shape), pagination: { limit, offset, total, hasMore: offset + rows.length < total } };
}
export async function getJob(db, orgId, jobId) {
  const r = await first(db, 'SELECT * FROM execution_jobs WHERE org_id=? AND id=?', orgId, jobId);
  if (!r) return null;
  const events = await all(db, 'SELECT event,worker_id,fencing_token,detail,created_at FROM execution_job_events WHERE org_id=? AND job_id=? ORDER BY created_at,rowid LIMIT 100', orgId, jobId);
  return { ...shape(r), events: events.map(e => ({ event: e.event, workerId: e.worker_id, fencingToken: e.fencing_token, detail: e.detail, at: e.created_at })) };
}
