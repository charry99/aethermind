// AETHERMIND backend upgrade (migration 0002): normalized-mode APIs added after the
// initial audit (docs/AUDIT-INITIAL.md). Tenant-scoped, validated, audited, idempotent
// where a retry could duplicate. Finance stays SIM-USD simulation only; subscriptions
// are architecture/config records with payment_status='none' - no provider, no charges.
import { id, now, hash, EDITIONS, MISSION_FLOW } from './core.mjs';
import { cleanStr, cleanCaps, enumOr, AGENT_STATUS, MAX_SIM_AMOUNT } from './security.mjs';
import * as repo from './db.mjs';

const run = (db, sql, ...b) => db.prepare(sql).bind(...b).run();
const all = async (db, sql, ...b) => (await db.prepare(sql).bind(...b).all()).results || [];
const first = (db, sql, ...b) => db.prepare(sql).bind(...b).first();
const changes = r => (r && r.meta && typeof r.meta.changes === 'number') ? r.meta.changes : 0;
const audit = (db, orgId, actor, action, detail) =>
  db.prepare('INSERT INTO audit_records(id,org_id,actor_user_id,action,detail,created_at) VALUES(?,?,?,?,?,?)')
    .bind(id('aud'), orgId, actor || null, action, String(detail || '').slice(0, 500), now());
const usage = (db, orgId, actor, metric, resourceId) =>
  db.prepare('INSERT INTO usage_events(id,org_id,user_id,metric,quantity,resource_id,created_at) VALUES(?,?,?,?,1,?,?)')
    .bind(id('use'), orgId, actor || null, metric, resourceId || null, now());
export const WRITE_ROLES = ['org-owner', 'admin', 'operator', 'developer'];
export const ADMIN_ROLES = ['org-owner', 'admin'];
export const ORG_ROLES = ['org-owner', 'admin', 'operator', 'developer', 'auditor', 'viewer'];
export const AGENT_PERMISSIONS = ['missions.read', 'missions.execute', 'missions.submit', 'evidence.read', 'evidence.write', 'ledger.read', 'negotiations.participate', 'alliances.participate'];
export const API_SCOPES = ['read', 'write'];
const AVAILABILITY = ['available', 'busy', 'offline', 'on-leave'];
const PRIORITIES = ['low', 'normal', 'high', 'critical'];
const hex = n => [...crypto.getRandomValues(new Uint8Array(n))].map(x => x.toString(16).padStart(2, '0')).join('');

export async function roleOrThrow(db, userId, orgId, allowed) {
  const role = await repo.roleOf(db, userId, orgId);
  if (!role) throw new Error('tenant access denied');
  if (allowed && !allowed.includes(role)) throw new Error('insufficient role: requires ' + allowed.join('/'));
  return role;
}
async function idemLookup(db, orgId, operation, key) {
  if (!key) return null;
  const r = await first(db, 'SELECT resource_id,response_json FROM idempotency_keys WHERE org_id=? AND operation=? AND key=?', orgId, operation, key);
  return r || null;
}
const idemStmt = (db, orgId, operation, key, resourceId, response) =>
  db.prepare('INSERT INTO idempotency_keys(org_id,key,operation,resource_id,response_json,created_at) VALUES(?,?,?,?,?,?)')
    .bind(orgId, key, operation, resourceId || null, response ? JSON.stringify(response) : null, now());
function validIsoDate(v, field) {
  if (v === undefined || v === null || v === '') return null;
  const s = cleanStr(v, 40);
  if (Number.isNaN(Date.parse(s))) throw new Error(field + ' must be a valid ISO date');
  return new Date(s).toISOString();
}
const jsonObj = (v, field) => {
  if (v === undefined) return undefined;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(field + ' must be an object');
  const s = JSON.stringify(v);
  if (s.length > 8192) throw new Error(field + ' too large');
  return JSON.parse(s);
};

// ---------- Agents ----------
export async function agentProfile(db, orgId, agentId) {
  const agent = await repo.getAgent(db, orgId, agentId);
  if (!agent) return null;
  const r = await first(db, 'SELECT availability,availability_note,suspended_reason,price_minor FROM agents WHERE org_id=? AND id=?', orgId, agentId);
  const perms = await all(db, 'SELECT permission FROM agent_permissions WHERE org_id=? AND agent_id=? ORDER BY permission', orgId, agentId);
  return { ...agent, availability: r?.availability || 'available', availabilityNote: r?.availability_note || '',
    suspendedReason: r?.suspended_reason || null, price: (r?.price_minor || 0) / 100, priceMinor: r?.price_minor || 0,
    currency: 'SIM-USD', permissions: perms.map(p => p.permission) };
}
export async function updateAgentProfile(db, orgId, actor, agentId, b = {}) {
  const cur = await agentProfile(db, orgId, agentId);
  if (!cur) throw new Error('agent not found in org');
  const sets = [], binds = [];
  if (b.name !== undefined) { if (!cleanStr(b.name, 80)) throw new Error('agent name required'); sets.push('name=?'); binds.push(cleanStr(b.name, 80)); }
  if (b.description !== undefined) { sets.push('description=?'); binds.push(cleanStr(b.description, 500)); }
  if (b.category !== undefined) { sets.push('category=?'); binds.push(cleanStr(b.category, 40) || 'general'); }
  if (b.status !== undefined) {
    if (!AGENT_STATUS.includes(b.status)) throw new Error('invalid agent status');
    if (b.status === 'suspended') throw new Error('use suspend endpoint for suspension');
    sets.push('status=?'); binds.push(b.status);
  }
  if (b.availability !== undefined) {
    if (!AVAILABILITY.includes(b.availability)) throw new Error('invalid availability');
    sets.push('availability=?'); binds.push(b.availability);
  }
  if (b.availabilityNote !== undefined) { sets.push('availability_note=?'); binds.push(cleanStr(b.availabilityNote, 200)); }
  if (b.price !== undefined) {
    const minor = Math.round(Number(b.price) * 100);
    if (!(minor >= 0 && minor <= MAX_SIM_AMOUNT * 100)) throw new Error('price out of range');
    sets.push('price_minor=?'); binds.push(minor);
  }
  if (b.protocols !== undefined) {
    if (!Array.isArray(b.protocols)) throw new Error('protocols must be an array');
    sets.push('protocols_json=?'); binds.push(JSON.stringify(b.protocols.slice(0, 10).map(x => cleanStr(x, 40))));
  }
  const caps = b.capabilities !== undefined ? cleanCaps(b.capabilities) : null;
  if (!sets.length && !caps) throw new Error('nothing to update');
  const expected = b.expectedVersion ?? cur.version;
  const stmts = [db.prepare(`UPDATE agents SET ${sets.length ? sets.join(',') + ',' : ''} version=version+1, updated_at=? WHERE org_id=? AND id=? AND version=?`)
    .bind(...binds, now(), orgId, agentId, expected)];
  if (caps) {
    // Guarded by the new version so a lost race cannot rewrite capabilities.
    const guard = 'WHERE EXISTS(SELECT 1 FROM agents WHERE org_id=? AND id=? AND version=?)';
    stmts.push(db.prepare(`DELETE FROM agent_capabilities WHERE org_id=? AND agent_id=? AND EXISTS(SELECT 1 FROM agents WHERE org_id=? AND id=? AND version=?)`)
      .bind(orgId, agentId, orgId, agentId, expected + 1));
    for (const c of caps) stmts.push(db.prepare(`INSERT INTO agent_capabilities(org_id,agent_id,capability) SELECT ?,?,? ${guard}`)
      .bind(orgId, agentId, c, orgId, agentId, expected + 1));
  }
  stmts.push(audit(db, orgId, actor, 'agent.updated', agentId));
  const results = await db.batch(stmts);
  if (!changes(results[0])) throw new repo.ConflictError('agent version conflict or not found in org');
  return agentProfile(db, orgId, agentId);
}
export async function setAgentSuspended(db, orgId, actor, agentId, suspend, reason) {
  const cur = await agentProfile(db, orgId, agentId);
  if (!cur) throw new Error('agent not found in org');
  if (suspend && cur.status === 'suspended') return cur;
  if (!suspend && cur.status !== 'suspended') return cur;
  await db.batch([
    db.prepare('UPDATE agents SET status=?, suspended_reason=?, availability=?, version=version+1, updated_at=? WHERE org_id=? AND id=?')
      .bind(suspend ? 'suspended' : 'available', suspend ? cleanStr(reason, 300) || 'suspended by operator' : null,
        suspend ? 'offline' : 'available', now(), orgId, agentId),
    audit(db, orgId, actor, suspend ? 'agent.suspended' : 'agent.unsuspended', agentId + (reason ? ': ' + cleanStr(reason, 200) : '')),
  ]);
  return agentProfile(db, orgId, agentId);
}
export async function setAgentAvailability(db, orgId, actor, agentId, b = {}) {
  if (!AVAILABILITY.includes(b.availability)) throw new Error('invalid availability');
  const cur = await agentProfile(db, orgId, agentId);
  if (!cur) throw new Error('agent not found in org');
  if (cur.status === 'suspended' && b.availability !== 'offline') throw new Error('suspended agent cannot become available');
  await db.batch([
    db.prepare('UPDATE agents SET availability=?, availability_note=?, version=version+1, updated_at=? WHERE org_id=? AND id=?')
      .bind(b.availability, cleanStr(b.note, 200), now(), orgId, agentId),
    audit(db, orgId, actor, 'agent.availability', agentId + ' -> ' + b.availability),
  ]);
  return agentProfile(db, orgId, agentId);
}
export async function setAgentPermissions(db, orgId, actor, agentId, permissions) {
  if (!Array.isArray(permissions)) throw new Error('permissions must be an array');
  const clean = [...new Set(permissions.map(p => cleanStr(p, 60)))];
  for (const p of clean) if (!AGENT_PERMISSIONS.includes(p)) throw new Error('unknown permission: ' + p);
  if (!(await repo.getAgent(db, orgId, agentId))) throw new Error('agent not found in org');
  const stmts = [db.prepare('DELETE FROM agent_permissions WHERE org_id=? AND agent_id=?').bind(orgId, agentId)];
  for (const p of clean) stmts.push(db.prepare('INSERT INTO agent_permissions(org_id,agent_id,permission,granted_by,created_at) VALUES(?,?,?,?,?)')
    .bind(orgId, agentId, p, actor, now()));
  stmts.push(audit(db, orgId, actor, 'agent.permissions', agentId + ': ' + clean.join(',')));
  await db.batch(stmts);
  return { agentId, permissions: clean, available: AGENT_PERMISSIONS };
}
export async function reputationBreakdown(db, orgId, agentId) {
  const agent = await agentProfile(db, orgId, agentId);
  if (!agent) return null;
  const events = await all(db, 'SELECT * FROM reputation_events WHERE org_id=? AND agent_id=? ORDER BY created_at DESC LIMIT 100', orgId, agentId);
  const byReason = {};
  for (const e of events) { byReason[e.reason] ||= { count: 0, delta: 0 }; byReason[e.reason].count++; byReason[e.reason].delta += e.delta; }
  const missions = await first(db, `SELECT
    SUM(CASE WHEN status IN ('approved','settled') THEN 1 ELSE 0 END) approved,
    SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) failed,
    SUM(CASE WHEN status='rejected' THEN 1 ELSE 0 END) rejected,
    SUM(CASE WHEN status='disputed' THEN 1 ELSE 0 END) disputed,
    COUNT(*) total FROM missions WHERE org_id=? AND assigned_agent_id=?`, orgId, agentId);
  const total = missions?.total || 0, approved = missions?.approved || 0;
  return { agentId, reputation: agent.reputation, completed: agent.completed, failed: agent.failed,
    verification: agent.verification, status: agent.status, availability: agent.availability,
    missions: { total, approved, failed: missions?.failed || 0, rejected: missions?.rejected || 0, disputed: missions?.disputed || 0,
      successRate: total ? Math.round((approved / total) * 1000) / 10 : null },
    byReason, events: events.map(e => ({ id: e.id, missionId: e.mission_id, delta: e.delta, reason: e.reason, at: e.created_at })) };
}

// ---------- Missions ----------
export async function missionDetail(db, orgId, missionId) {
  const m = await repo.getMission(db, orgId, missionId);
  if (!m) return null;
  const r = await first(db, 'SELECT priority,retry_count,dispute_reason,parent_mission_id FROM missions WHERE org_id=? AND id=?', orgId, missionId);
  const deps = await listDependencies(db, orgId, missionId);
  const dependents = await all(db, 'SELECT mission_id FROM mission_dependencies WHERE org_id=? AND depends_on_mission_id=?', orgId, missionId);
  const logs = await missionLogs(db, orgId, missionId, 20);
  const agent = m.assignedAgentId ? await agentProfile(db, orgId, m.assignedAgentId) : null;
  return { ...m, priority: r?.priority || 'normal', retryCount: r?.retry_count || 0,
    disputeReason: r?.dispute_reason || null, parentMissionId: r?.parent_mission_id || null,
    dependencies: deps, dependents: dependents.map(d => d.mission_id), recentLogs: logs, assignedAgent: agent,
    allowedTransitions: MISSION_FLOW[m.status] || [] };
}
export async function updateMission(db, orgId, actor, missionId, b = {}) {
  const cur = await repo.getMission(db, orgId, missionId);
  if (!cur) throw new Error('mission not found in org');
  if (['settled', 'cancelled', 'expired'].includes(cur.status)) throw new Error('terminal mission cannot be updated');
  const sets = [], binds = [];
  if (b.title !== undefined) { if (!cleanStr(b.title, 120)) throw new Error('mission title required'); sets.push('title=?'); binds.push(cleanStr(b.title, 120)); }
  if (b.description !== undefined) { sets.push('description=?'); binds.push(cleanStr(b.description, 1000)); }
  if (b.capabilities !== undefined) { sets.push('capabilities_json=?'); binds.push(JSON.stringify(cleanCaps(b.capabilities))); }
  if (b.budget !== undefined) {
    const budget = Number(b.budget);
    if (!(budget >= 0 && budget <= MAX_SIM_AMOUNT)) throw new Error('budget out of range');
    sets.push('budget_minor=?'); binds.push(Math.round(budget * 100));
  }
  if (b.deadline !== undefined) { sets.push('deadline=?'); binds.push(validIsoDate(b.deadline, 'deadline')); }
  if (b.priority !== undefined) {
    if (!PRIORITIES.includes(b.priority)) throw new Error('invalid priority');
    sets.push('priority=?'); binds.push(b.priority);
  }
  if (b.assignedAgentId !== undefined) {
    if (b.assignedAgentId && !(await repo.getAgent(db, orgId, b.assignedAgentId))) throw new Error('assigned agent not found in org');
    sets.push('assigned_agent_id=?'); binds.push(b.assignedAgentId || null);
  }
  if (b.deliverable !== undefined) { sets.push('deliverable=?'); binds.push(cleanStr(b.deliverable, 2000) || null); }
  if (!sets.length) throw new Error('nothing to update');
  const expected = b.expectedVersion ?? cur.version;
  const stmts = [db.prepare(`UPDATE missions SET ${sets.join(',')}, version=version+1, updated_at=? WHERE org_id=? AND id=? AND version=?`)
    .bind(...binds, now(), orgId, missionId, expected)];
  if (b.assignedAgentId) stmts.push(db.prepare(`INSERT OR IGNORE INTO mission_assignments(id,org_id,mission_id,agent_id,created_at)
    SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM missions WHERE org_id=? AND id=? AND version=?)`)
    .bind(id('asn'), orgId, missionId, b.assignedAgentId, now(), orgId, missionId, expected + 1));
  stmts.push(db.prepare(`INSERT INTO audit_records(id,org_id,actor_user_id,action,detail,created_at)
    SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM missions WHERE org_id=? AND id=? AND version=?)`)
    .bind(id('aud'), orgId, actor, 'mission.updated', missionId, now(), orgId, missionId, expected + 1));
  const results = await db.batch(stmts);
  if (!changes(results[0])) throw new repo.ConflictError('mission version conflict or not found in org');
  return missionDetail(db, orgId, missionId);
}
const ACTION_TO = { cancel: 'cancelled', reject: 'rejected', dispute: 'disputed', expire: 'expired', fail: 'failed' };
export async function missionAction(db, orgId, actor, missionId, action, b = {}, idempotencyKey) {
  if (action === 'retry') return retryMission(db, orgId, actor, missionId, b, idempotencyKey);
  const to = ACTION_TO[action];
  if (!to) throw new Error('unknown mission action');
  const note = cleanStr(b.note || b.reason, 500);
  if (action === 'dispute' && !note) throw new Error('dispute reason required');
  const m = await repo.transitionMission(db, orgId, actor, missionId, to, note,
    { expectedVersion: b.expectedVersion, idempotencyKey });
  if (action === 'dispute') await run(db, 'UPDATE missions SET dispute_reason=? WHERE org_id=? AND id=?', note, orgId, missionId);
  await addMissionLog(db, orgId, actor, missionId, action === 'fail' ? 'error' : 'warn', 'mission ' + action + (note ? ': ' + note : ''));
  return missionDetail(db, orgId, missionId);
}
export async function retryMission(db, orgId, actor, missionId, b = {}, idempotencyKey) {
  const org = await repo.getOrg(db, orgId);
  if (org?.emergencyStop) throw new Error('emergency stop active: retry blocked');
  const cur = await missionDetail(db, orgId, missionId);
  if (!cur) throw new Error('mission not found in org');
  if (!['failed', 'suspended'].includes(cur.status)) throw new Error('only failed or suspended missions can retry');
  if (cur.retryCount >= 5) throw new Error('retry limit reached (5)');
  await repo.transitionMission(db, orgId, actor, missionId, 'running', cleanStr(b.note, 500) || 'retry',
    { expectedVersion: b.expectedVersion, idempotencyKey });
  await run(db, 'UPDATE missions SET retry_count=retry_count+1 WHERE org_id=? AND id=?', orgId, missionId);
  await addMissionLog(db, orgId, actor, missionId, 'info', 'retry ' + (cur.retryCount + 1) + ' started');
  return missionDetail(db, orgId, missionId);
}
export const missionHistory = async (db, orgId, missionId) => {
  if (!(await repo.getMission(db, orgId, missionId))) return null;
  const rows = await all(db, 'SELECT * FROM mission_events WHERE org_id=? AND mission_id=? ORDER BY created_at,rowid', orgId, missionId);
  return rows.map(r => ({ id: r.id, from: r.from_status, to: r.to_status, by: r.actor_user_id, note: r.note, at: r.created_at }));
};
export async function missionLogs(db, orgId, missionId, limit = 100) {
  const rows = await all(db, 'SELECT * FROM mission_logs WHERE org_id=? AND mission_id=? ORDER BY created_at DESC,rowid DESC LIMIT ?', orgId, missionId, Math.min(200, Math.max(1, limit | 0 || 100)));
  return rows.reverse().map(r => ({ id: r.id, level: r.level, message: r.message, by: r.actor_user_id, at: r.created_at }));
}
export async function addMissionLog(db, orgId, actor, missionId, level, message) {
  if (!(await repo.getMission(db, orgId, missionId))) throw new Error('mission not found in org');
  const log = { id: id('mlog'), level: enumOr(level, ['debug', 'info', 'warn', 'error'], 'info'),
    message: cleanStr(message, 1000), by: actor, at: now() };
  if (!log.message) throw new Error('log message required');
  await run(db, 'INSERT INTO mission_logs(id,org_id,mission_id,level,message,actor_user_id,created_at) VALUES(?,?,?,?,?,?,?)',
    log.id, orgId, missionId, log.level, log.message, actor, log.at);
  return log;
}
// Workflow/mission dependencies with cycle detection.
export async function listDependencies(db, orgId, missionId) {
  const rows = missionId
    ? await all(db, `SELECT d.*, m.title, m.status FROM mission_dependencies d JOIN missions m ON m.org_id=d.org_id AND m.id=d.depends_on_mission_id
        WHERE d.org_id=? AND d.mission_id=? ORDER BY d.created_at`, orgId, missionId)
    : await all(db, `SELECT d.*, m.title, m.status FROM mission_dependencies d JOIN missions m ON m.org_id=d.org_id AND m.id=d.depends_on_mission_id
        WHERE d.org_id=? ORDER BY d.created_at`, orgId);
  return rows.map(r => ({ id: r.id, missionId: r.mission_id, dependsOnMissionId: r.depends_on_mission_id,
    dependsOnTitle: r.title || null, dependsOnStatus: r.status || null,
    satisfied: r.status ? ['approved', 'settled'].includes(r.status) : null, createdAt: r.created_at }));
}
async function wouldCycle(db, orgId, missionId, dependsOn) {
  const seen = new Set(); const stack = [dependsOn];
  while (stack.length) {
    const cur = stack.pop();
    if (cur === missionId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const r of await all(db, 'SELECT depends_on_mission_id d FROM mission_dependencies WHERE org_id=? AND mission_id=?', orgId, cur)) stack.push(r.d);
  }
  return false;
}
export async function addDependency(db, orgId, actor, missionId, dependsOnMissionId) {
  if (!missionId || !dependsOnMissionId) throw new Error('missionId and dependsOnMissionId required');
  if (missionId === dependsOnMissionId) throw new Error('mission cannot depend on itself');
  if (!(await repo.getMission(db, orgId, missionId))) throw new Error('mission not found in org');
  if (!(await repo.getMission(db, orgId, dependsOnMissionId))) throw new Error('dependency mission not found in org');
  if (await wouldCycle(db, orgId, missionId, dependsOnMissionId)) throw new Error('dependency would create a cycle');
  const dep = { id: id('dep'), missionId, dependsOnMissionId, createdAt: now() };
  try {
    await db.batch([
      db.prepare('INSERT INTO mission_dependencies(id,org_id,mission_id,depends_on_mission_id,created_by,created_at) VALUES(?,?,?,?,?,?)')
        .bind(dep.id, orgId, missionId, dependsOnMissionId, actor, dep.createdAt),
      audit(db, orgId, actor, 'mission.dependency.added', missionId + ' -> ' + dependsOnMissionId),
    ]);
  } catch (e) { if (/UNIQUE|constraint/i.test(e.message)) throw new Error('dependency already exists'); throw e; }
  return dep;
}
export async function removeDependency(db, orgId, actor, missionId, dependsOnMissionId) {
  const r = await run(db, 'DELETE FROM mission_dependencies WHERE org_id=? AND mission_id=? AND depends_on_mission_id=?', orgId, missionId, dependsOnMissionId);
  if (!changes(r)) throw new Error('dependency not found');
  await audit(db, orgId, actor, 'mission.dependency.removed', missionId + ' -> ' + dependsOnMissionId).run();
  return { removed: true };
}

// ---------- Negotiations & alliances ----------
const negShape = r => ({ id: r.id, orgId: r.org_id, missionId: r.mission_id, initiatorAgentId: r.initiator_agent_id,
  counterpartyAgentId: r.counterparty_agent_id, topic: r.topic, terms: JSON.parse(r.terms_json || '{}'),
  proposedAmount: r.proposed_amount_minor / 100, proposedAmountMinor: r.proposed_amount_minor, currency: 'SIM-USD',
  status: r.status, expiresAt: r.expires_at, version: r.version, createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at });
export async function createNegotiation(db, orgId, actor, b = {}, idempotencyKey) {
  const org = await repo.getOrg(db, orgId);
  if (org?.emergencyStop) throw new Error('emergency stop active: negotiations blocked');
  if (idempotencyKey) { const prev = await idemLookup(db, orgId, 'negotiation.create', idempotencyKey); if (prev) return getNegotiation(db, orgId, prev.resource_id); }
  if (!cleanStr(b.topic, 160)) throw new Error('negotiation topic required');
  if (!b.initiatorAgentId || !b.counterpartyAgentId) throw new Error('initiatorAgentId and counterpartyAgentId required');
  if (b.initiatorAgentId === b.counterpartyAgentId) throw new Error('agents must differ');
  for (const a of [b.initiatorAgentId, b.counterpartyAgentId])
    if (!(await repo.getAgent(db, orgId, a))) throw new Error('agent not found in org');
  if (b.missionId && !(await repo.getMission(db, orgId, b.missionId))) throw new Error('mission not found in org');
  const amount = Number(b.proposedAmount) || 0;
  if (!(amount >= 0 && amount <= MAX_SIM_AMOUNT)) throw new Error('proposed amount out of range');
  const n = { id: id('neg'), createdAt: now() };
  const stmts = [db.prepare(`INSERT INTO negotiations(id,org_id,mission_id,initiator_agent_id,counterparty_agent_id,topic,terms_json,proposed_amount_minor,expires_at,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(n.id, orgId, b.missionId || null, b.initiatorAgentId, b.counterpartyAgentId, cleanStr(b.topic, 160),
      JSON.stringify(jsonObj(b.terms, 'terms') || {}), Math.round(amount * 100),
      validIsoDate(b.expiresAt, 'expiresAt'), actor, n.createdAt, n.createdAt),
    audit(db, orgId, actor, 'negotiation.created', n.id), usage(db, orgId, actor, 'negotiations', n.id)];
  if (idempotencyKey) stmts.push(idemStmt(db, orgId, 'negotiation.create', idempotencyKey, n.id));
  await db.batch(stmts);
  return getNegotiation(db, orgId, n.id);
}
export async function getNegotiation(db, orgId, negotiationId) {
  const r = await first(db, 'SELECT * FROM negotiations WHERE org_id=? AND id=?', orgId, negotiationId);
  return r ? negShape(r) : null;
}
export const listNegotiations = async (db, orgId, status) =>
  (await all(db, 'SELECT * FROM negotiations WHERE org_id=? AND (? IS NULL OR status=?) ORDER BY created_at DESC LIMIT 100', orgId, status || null, status || null)).map(negShape);
export async function negotiationAction(db, orgId, actor, negotiationId, action, b = {}) {
  const cur = await getNegotiation(db, orgId, negotiationId);
  if (!cur) throw new Error('negotiation not found in org');
  const flow = { accept: ['proposed', 'countered'], reject: ['proposed', 'countered'], counter: ['proposed', 'countered'],
    expire: ['proposed', 'countered'], cancel: ['proposed', 'countered'] };
  if (!flow[action]) throw new Error('unknown negotiation action');
  if (!flow[action].includes(cur.status)) throw new Error(`invalid negotiation transition ${cur.status} -> ${action}`);
  if (cur.expiresAt && cur.expiresAt <= now() && action !== 'expire') throw new Error('negotiation expired');
  const to = { accept: 'accepted', reject: 'rejected', counter: 'countered', expire: 'expired', cancel: 'cancelled' }[action];
  const sets = ['status=?'], binds = [to];
  if (action === 'counter') {
    if (b.proposedAmount !== undefined) {
      const amount = Number(b.proposedAmount);
      if (!(amount >= 0 && amount <= MAX_SIM_AMOUNT)) throw new Error('proposed amount out of range');
      sets.push('proposed_amount_minor=?'); binds.push(Math.round(amount * 100));
    }
    if (b.terms !== undefined) { sets.push('terms_json=?'); binds.push(JSON.stringify(jsonObj(b.terms, 'terms'))); }
  }
  const expected = b.expectedVersion ?? cur.version;
  const results = await db.batch([
    db.prepare(`UPDATE negotiations SET ${sets.join(',')}, version=version+1, updated_at=? WHERE org_id=? AND id=? AND version=? AND status=?`)
      .bind(...binds, now(), orgId, negotiationId, expected, cur.status),
    db.prepare(`INSERT INTO audit_records(id,org_id,actor_user_id,action,detail,created_at)
      SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM negotiations WHERE org_id=? AND id=? AND version=? AND status=?)`)
      .bind(id('aud'), orgId, actor, 'negotiation.' + to, negotiationId, now(), orgId, negotiationId, expected + 1, to),
  ]);
  if (!changes(results[0])) throw new repo.ConflictError('negotiation version conflict');
  return getNegotiation(db, orgId, negotiationId);
}
const allianceShape = r => ({ id: r.id, orgId: r.org_id, agentAId: r.agent_a_id, agentBId: r.agent_b_id, name: r.name,
  terms: JSON.parse(r.terms_json || '{}'), status: r.status, version: r.version, createdAt: r.created_at, updatedAt: r.updated_at });
export async function createAlliance(db, orgId, actor, b = {}, idempotencyKey) {
  if (idempotencyKey) { const prev = await idemLookup(db, orgId, 'alliance.create', idempotencyKey); if (prev) return getAlliance(db, orgId, prev.resource_id); }
  if (!b.agentAId || !b.agentBId || b.agentAId === b.agentBId) throw new Error('two different agent ids required');
  for (const a of [b.agentAId, b.agentBId]) if (!(await repo.getAgent(db, orgId, a))) throw new Error('agent not found in org');
  const [lo, hi] = [b.agentAId, b.agentBId].sort();
  const al = { id: id('aly'), createdAt: now() };
  const stmts = [db.prepare('INSERT INTO alliances(id,org_id,agent_a_id,agent_b_id,name,terms_json,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .bind(al.id, orgId, lo, hi, cleanStr(b.name, 120), JSON.stringify(jsonObj(b.terms, 'terms') || {}), actor, al.createdAt, al.createdAt),
    audit(db, orgId, actor, 'alliance.created', al.id), usage(db, orgId, actor, 'alliances', al.id)];
  if (idempotencyKey) stmts.push(idemStmt(db, orgId, 'alliance.create', idempotencyKey, al.id));
  try { await db.batch(stmts); }
  catch (e) { if (/UNIQUE|constraint/i.test(e.message)) throw new Error('alliance already exists for this agent pair'); throw e; }
  return getAlliance(db, orgId, al.id);
}
export async function getAlliance(db, orgId, allianceId) {
  const r = await first(db, 'SELECT * FROM alliances WHERE org_id=? AND id=?', orgId, allianceId);
  return r ? allianceShape(r) : null;
}
export const listAlliances = async (db, orgId, status) =>
  (await all(db, 'SELECT * FROM alliances WHERE org_id=? AND (? IS NULL OR status=?) ORDER BY created_at DESC LIMIT 100', orgId, status || null, status || null)).map(allianceShape);
export async function allianceAction(db, orgId, actor, allianceId, action, b = {}) {
  const to = { suspend: 'suspended', activate: 'active', end: 'ended' }[action];
  if (!to) throw new Error('unknown alliance action');
  const cur = await getAlliance(db, orgId, allianceId);
  if (!cur) throw new Error('alliance not found in org');
  if (cur.status === 'ended') throw new Error('ended alliance cannot change');
  const expected = b.expectedVersion ?? cur.version;
  const results = await db.batch([
    db.prepare('UPDATE alliances SET status=?, version=version+1, updated_at=? WHERE org_id=? AND id=? AND version=?')
      .bind(to, now(), orgId, allianceId, expected),
    db.prepare(`INSERT INTO audit_records(id,org_id,actor_user_id,action,detail,created_at)
      SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM alliances WHERE org_id=? AND id=? AND version=? AND status=?)`)
      .bind(id('aud'), orgId, actor, 'alliance.' + to, allianceId, now(), orgId, allianceId, expected + 1, to),
  ]);
  if (!changes(results[0])) throw new repo.ConflictError('alliance version conflict');
  return getAlliance(db, orgId, allianceId);
}

// ---------- Evidence report & ledger refund ----------
export async function evidenceReport(db, orgId) {
  const org = await repo.getOrg(db, orgId);
  const evidence = await repo.listEvidence(db, orgId);
  const chain = await repo.verifyEvidenceChain(db, orgId);
  return { product: 'AETHERMIND', report: 'evidence', generatedAt: now(), org: { id: org.id, name: org.name, demo: org.demo },
    chain, count: chain.count, returned: evidence.length, truncated: chain.count > evidence.length, evidence,
    note: 'SHA-256 hash-chained records. Simulation platform: no real funds, no chain writes.' };
}
export function evidenceReportText(report) {
  const lines = ['AETHERMIND evidence report', 'Generated: ' + report.generatedAt,
    'Org: ' + report.org.name + ' (' + report.org.id + ')' + (report.org.demo ? ' [DEMO]' : ''),
    'Chain ok: ' + report.chain.ok + '  Records: ' + report.count, ''];
  for (const e of report.evidence)
    lines.push(`#${e.seq} ${e.at} ${e.type} actor=${e.actor || '-'} hash=${e.hash} prev=${e.prevHash} payload=${JSON.stringify(e.payload)}`);
  lines.push('', report.note);
  return lines.join('\n') + '\n';
}
export async function journalDetail(db, orgId, journalId) {
  const j = await first(db, 'SELECT * FROM ledger_journals WHERE org_id=? AND id=?', orgId, journalId);
  if (!j) return null;
  const rows = await all(db, `SELECT e.*, a.code account FROM ledger_entries e JOIN ledger_accounts a ON a.id=e.account_id
    WHERE e.org_id=? AND e.journal_id=? ORDER BY e.rowid`, orgId, journalId);
  const refunds = await all(db, 'SELECT id,created_at FROM ledger_journals WHERE org_id=? AND reverses_journal_id=?', orgId, journalId);
  return { tx: j.id, orgId, missionId: j.mission_id, kind: j.kind, memo: j.memo, currency: 'SIM-USD', simulation: true,
    reversesJournalId: j.reverses_journal_id || null, refunds: refunds.map(r => ({ tx: r.id, at: r.created_at })),
    total: rows.reduce((s, r) => s + r.debit_minor, 0) / 100, createdAt: j.created_at,
    rows: rows.map(r => ({ id: r.id, account: r.account, debit: r.debit_minor / 100, credit: r.credit_minor / 100, at: r.created_at })) };
}
export async function ledgerRefund(db, orgId, actor, b = {}, idempotencyKey) {
  const journalId = b.journalId || b.tx;
  if (!journalId) throw new Error('journalId (tx) required');
  if (idempotencyKey) {
    const prev = await first(db, 'SELECT id FROM ledger_journals WHERE org_id=? AND idempotency_key=?', orgId, idempotencyKey);
    if (prev) return { ...(await journalDetail(db, orgId, prev.id)), idempotentReplay: true, note: 'Simulation only. No real funds moved.' };
  }
  const orig = await journalDetail(db, orgId, journalId);
  if (!orig) throw new Error('journal not found in org');
  if (orig.kind === 'refund-sim') throw new Error('cannot refund a refund');
  const origMinor = Math.round(orig.total * 100);
  const refunded = await first(db, `SELECT COALESCE(SUM(e.debit_minor),0) d FROM ledger_entries e
    JOIN ledger_journals j ON j.id=e.journal_id WHERE e.org_id=? AND j.reverses_journal_id=?`, orgId, journalId);
  const already = refunded?.d || 0;
  const amountMinor = b.amount !== undefined ? Math.round(Number(b.amount) * 100) : origMinor - already;
  if (!(amountMinor > 0)) throw new Error('refund amount must be positive');
  if (already + amountMinor > origMinor) throw new Error('refund exceeds original journal total');
  // Reverse the original accounts proportionally for the common 2-row journal; for
  // multi-row journals only a full refund is unambiguous.
  if (orig.rows.length !== 2 && amountMinor !== origMinor) throw new Error('partial refund only supported for two-entry journals');
  const scale = amountMinor / origMinor;
  const entries = orig.rows.map(r => ({
    account: r.account,
    debitMinor: Math.round(r.credit * 100 * scale),
    creditMinor: Math.round(r.debit * 100 * scale),
  })).filter(e => e.debitMinor > 0 || e.creditMinor > 0);
  const claimId = id('rfc');
  const claim = await run(db, `INSERT INTO ledger_refund_claims(id,org_id,journal_id,amount_minor,created_at)
    SELECT ?,?,?,?,? WHERE COALESCE((SELECT SUM(amount_minor) FROM ledger_refund_claims WHERE org_id=? AND journal_id=?),0)
      + COALESCE((SELECT SUM(e.debit_minor) FROM ledger_entries e JOIN ledger_journals j ON j.id=e.journal_id
        WHERE e.org_id=? AND j.reverses_journal_id=? AND NOT EXISTS (SELECT 1 FROM ledger_refund_claims c WHERE c.refund_journal_id=j.id)),0) + ? <= ?`,
    claimId, orgId, journalId, amountMinor, now(), orgId, journalId, orgId, journalId, amountMinor, origMinor);
  if (!changes(claim)) throw new Error('refund exceeds original journal total');
  let result;
  try {
    result = await repo.postJournal(db, orgId, actor, {
      missionId: orig.missionId, kind: 'refund-sim',
      memo: cleanStr(b.memo, 200) || ('refund of ' + journalId), entries, idempotencyKey });
  } catch (e) { await run(db, 'DELETE FROM ledger_refund_claims WHERE id=? AND refund_journal_id IS NULL', claimId); throw e; }
  if (result.idempotentReplay) { await run(db, 'DELETE FROM ledger_refund_claims WHERE id=?', claimId); return { ...(await journalDetail(db, orgId, result.tx)), idempotentReplay: true, note: 'Simulation only. No real funds moved.' }; }
  await db.batch([
    db.prepare('UPDATE ledger_journals SET reverses_journal_id=? WHERE org_id=? AND id=?').bind(journalId, orgId, result.tx),
    db.prepare('UPDATE ledger_refund_claims SET refund_journal_id=? WHERE id=?').bind(result.tx, claimId)]);
  await audit(db, orgId, actor, 'ledger.refund-sim', result.tx + ' reverses ' + journalId).run();
  return { ...(await journalDetail(db, orgId, result.tx)), note: 'Simulation only. No real funds moved.' };
}

// ---------- Org members / invites ----------
export async function listMembers(db, orgId) {
  const rows = await all(db, `SELECT m.id,m.role,m.created_at,u.id user_id,u.name,u.email FROM memberships m
    JOIN users u ON u.id=m.user_id WHERE m.org_id=? ORDER BY m.created_at`, orgId);
  return rows.map(r => ({ membershipId: r.id, userId: r.user_id, name: r.name, email: r.email, role: r.role, joinedAt: r.created_at }));
}
export async function setMemberRole(db, orgId, actor, userId, role) {
  if (!ORG_ROLES.includes(role)) throw new Error('invalid role');
  const actorRole = await repo.roleOf(db, actor, orgId);
  if (!ADMIN_ROLES.includes(actorRole)) throw new Error('owner/admin only');
  const cur = await first(db, 'SELECT role FROM memberships WHERE org_id=? AND user_id=?', orgId, userId);
  if (!cur) throw new Error('member not found in org');
  if ((role === 'org-owner' || cur.role === 'org-owner') && actorRole !== 'org-owner')
    throw new Error('only org-owner can grant or change org-owner role');
  if (cur.role === 'org-owner' && role !== 'org-owner') {
    const owners = await first(db, "SELECT COUNT(*) c FROM memberships WHERE org_id=? AND role='org-owner'", orgId);
    if (owners.c <= 1) throw new Error('cannot demote the last org-owner');
  }
  await db.batch([
    db.prepare(`UPDATE memberships SET role=? WHERE org_id=? AND user_id=?
      AND NOT (role='org-owner' AND ?<>'org-owner' AND (SELECT COUNT(*) FROM memberships WHERE org_id=? AND role='org-owner')<=1)`)
      .bind(role, orgId, userId, role, orgId),
    audit(db, orgId, actor, 'member.role', userId + ' -> ' + role),
  ]);
  return listMembers(db, orgId);
}
export async function removeMember(db, orgId, actor, userId) {
  const actorRole = await repo.roleOf(db, actor, orgId);
  if (!ADMIN_ROLES.includes(actorRole)) throw new Error('owner/admin only');
  const cur = await first(db, 'SELECT role FROM memberships WHERE org_id=? AND user_id=?', orgId, userId);
  if (!cur) throw new Error('member not found in org');
  if (cur.role === 'org-owner' && actorRole !== 'org-owner') throw new Error('only org-owner can remove an org-owner');
  if (cur.role === 'org-owner') {
    const owners = await first(db, "SELECT COUNT(*) c FROM memberships WHERE org_id=? AND role='org-owner'", orgId);
    if (owners.c <= 1) throw new Error('cannot remove the last org-owner');
  }
  await db.batch([
    db.prepare('DELETE FROM memberships WHERE org_id=? AND user_id=?').bind(orgId, userId),
    audit(db, orgId, actor, 'member.removed', userId),
  ]);
  return { removed: true, members: await listMembers(db, orgId) };
}
export async function createInvite(db, orgId, actor, b = {}, idempotencyKey) {
  const email = String(b.email || '').toLowerCase().trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('valid invite email required');
  const role = enumOr(b.role, ['admin', 'operator', 'developer', 'auditor', 'viewer'], null);
  if (!role) throw new Error('invalid invite role (org-owner cannot be invited)');
  const org = await repo.getOrg(db, orgId);
  const members = await first(db, "SELECT (SELECT COUNT(*) FROM memberships WHERE org_id=?) + (SELECT COUNT(*) FROM org_invites WHERE org_id=? AND status='pending' AND expires_at>?) c", orgId, orgId, now());
  const effSeats=await repo.effectiveEdition(db,orgId,org.edition); if (members.c >= EDITIONS[effSeats].seats) throw new Error('seat limit reached for edition ' + effSeats);
  if (idempotencyKey) {
    const prev = await idemLookup(db, orgId, 'invite.create', idempotencyKey);
    if (prev) return { invite: await getInvite(db, orgId, prev.resource_id), idempotentReplay: true, note: 'Invite token is shown only once at creation.' };
  }
  const token = 'ami_' + hex(24);
  const invite = { id: id('inv'), orgId, email, role, status: 'pending',
    expiresAt: new Date(Date.now() + 7 * 864e5).toISOString(), createdAt: now() };
  const stmts = [db.prepare('INSERT INTO org_invites(id,org_id,email,role,token_hash,invited_by,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .bind(invite.id, orgId, email, role, await hash(token), actor, invite.expiresAt, invite.createdAt),
    audit(db, orgId, actor, 'invite.created', email + ' as ' + role)];
  if (idempotencyKey) stmts.push(idemStmt(db, orgId, 'invite.create', idempotencyKey, invite.id));
  await db.batch(stmts);
  return { invite, token, note: 'Share this token with the invitee once. Only its hash is stored. No email is sent by the platform.' };
}
async function getInvite(db, orgId, inviteId) {
  const r = await first(db, 'SELECT * FROM org_invites WHERE org_id=? AND id=?', orgId, inviteId);
  return r ? inviteShape(r) : null;
}
const inviteShape = r => ({ id: r.id, orgId: r.org_id, email: r.email, role: r.role,
  status: r.status === 'pending' && r.expires_at <= now() ? 'expired' : r.status,
  expiresAt: r.expires_at, createdAt: r.created_at });
export const listInvites = async (db, orgId) =>
  (await all(db, 'SELECT * FROM org_invites WHERE org_id=? ORDER BY created_at DESC LIMIT 100', orgId)).map(inviteShape);
export async function revokeInvite(db, orgId, actor, inviteId) {
  const r = await run(db, "UPDATE org_invites SET status='revoked' WHERE org_id=? AND id=? AND status='pending'", orgId, inviteId);
  if (!changes(r)) throw new Error('pending invite not found');
  await audit(db, orgId, actor, 'invite.revoked', inviteId).run();
  return getInvite(db, orgId, inviteId);
}
export async function acceptInvite(db, user, token) {
  if (!token) throw new Error('invite token required');
  const r = await first(db, 'SELECT * FROM org_invites WHERE token_hash=?', await hash(String(token)));
  if (!r || r.status !== 'pending') throw new Error('invite invalid or already used');
  if (r.expires_at <= now()) { await run(db, "UPDATE org_invites SET status='expired' WHERE id=?", r.id); throw new Error('invite expired'); }
  if (r.email.toLowerCase() !== user.email.toLowerCase()) throw new Error('invite was issued to a different email');
  const existing = await first(db, 'SELECT role FROM memberships WHERE org_id=? AND user_id=?', r.org_id, user.id);
  if (!existing) { const org = await repo.getOrg(db, r.org_id); const mc = await first(db, 'SELECT COUNT(*) c FROM memberships WHERE org_id=?', r.org_id);
    const effSeats=await repo.effectiveEdition(db,r.org_id,org.edition); if (mc.c >= EDITIONS[effSeats].seats) throw new Error('seat limit reached for edition ' + effSeats); }
  const stmts = [db.prepare("UPDATE org_invites SET status='accepted', accepted_by=? WHERE id=? AND status='pending'").bind(user.id, r.id)];
  if (!existing) stmts.push(db.prepare('INSERT INTO memberships(id,org_id,user_id,role,created_at) VALUES(?,?,?,?,?)')
    .bind(id('mem'), r.org_id, user.id, r.role, now()));
  stmts.push(audit(db, r.org_id, user.id, 'invite.accepted', user.email + ' as ' + r.role));
  const results = await db.batch(stmts);
  if (!changes(results[0])) throw new Error('invite invalid or already used');
  return { org: await repo.getOrg(db, r.org_id), role: existing ? existing.role : r.role };
}

// ---------- Usage / entitlements / licenses / subscription ----------
export async function usageReport(db, orgId) {
  const org = await repo.getOrg(db, orgId);
  const limits = EDITIONS[org.edition];
  const count = async (sql, ...b) => (await first(db, sql, orgId, ...b)).c;
  const current = {
    agents: await count('SELECT COUNT(*) c FROM agents WHERE org_id=?'),
    missions: await count('SELECT COUNT(*) c FROM missions WHERE org_id=?'),
    seats: await count('SELECT COUNT(*) c FROM memberships WHERE org_id=?'),
    workflows: await count('SELECT COUNT(*) c FROM workflow_executions WHERE org_id=?'),
    evidence: await count('SELECT COUNT(*) c FROM evidence_records WHERE org_id=?'),
    ledgerJournals: await count('SELECT COUNT(*) c FROM ledger_journals WHERE org_id=?'),
    negotiations: await count('SELECT COUNT(*) c FROM negotiations WHERE org_id=?'),
    alliances: await count('SELECT COUNT(*) c FROM alliances WHERE org_id=?'),
    apiKeys: await count('SELECT COUNT(*) c FROM api_keys WHERE org_id=? AND revoked_at IS NULL'),
  };
  const events = await all(db, 'SELECT metric, SUM(quantity) total FROM usage_events WHERE org_id=? GROUP BY metric', orgId);
  return { orgId, edition: org.edition, current,
    limits: { agents: limits.agents, missions: limits.missions, seats: limits.seats },
    remaining: { agents: Math.max(0, limits.agents - current.agents),
      missions: Math.max(0, limits.missions - current.missions), seats: Math.max(0, limits.seats - current.seats) },
    events: Object.fromEntries(events.map(e => [e.metric, e.total])) };
}
const licenseShape = r => ({ id: r.id, orgId: r.org_id, edition: r.edition,
  status: r.expires_at && r.expires_at <= now() && r.status === 'active' ? 'expired' : r.status,
  seats: r.seats, expiresAt: r.expires_at, activatedAt: r.activated_at || null, note: r.note, version: r.version || 1 });
export const listLicensesFull = async (db, orgId) =>
  (await all(db, 'SELECT * FROM licenses WHERE org_id=? ORDER BY created_at,id LIMIT 200', orgId)).map(licenseShape);
export async function entitlements(db, orgId) {
  const org = await repo.getOrg(db, orgId);
  const licenses = await listLicensesFull(db, orgId);
  const active = licenses.filter(l => ['active', 'trial-staging'].includes(l.status));
  const sub = await getSubscription(db, orgId);
  const eff = await repo.effectiveEdition(db, orgId, org.edition);
  return { orgId, edition: org.edition, effectiveEdition: eff, features: EDITIONS[eff].features,
    limits: { agents: EDITIONS[eff].agents, missions: EDITIONS[eff].missions, seats: EDITIONS[eff].seats },
    licenses, licenseActive: active.length > 0,
    subscription: sub.subscription, editions: EDITIONS,
    note: 'Entitlements are configuration only. No payment is taken or required in staging.' };
}
export async function createLicense(db, orgId, actor, b = {}) {
  const edition = enumOr(b.edition, Object.keys(EDITIONS), null);
  if (!edition) throw new Error('invalid edition');
  const seats = b.seats !== undefined ? Math.floor(Number(b.seats)) : EDITIONS[edition].seats;
  if (!(seats >= 0 && seats <= 100000)) throw new Error('seats out of range');
  const code = 'aml_' + hex(16);
  const lic = { id: id('lic'), orgId, edition, status: 'pending-activation', seats,
    expiresAt: validIsoDate(b.expiresAt, 'expiresAt'), createdAt: now() };
  await db.batch([
    db.prepare('INSERT INTO licenses(id,org_id,edition,status,seats,expires_at,note,created_at,activation_hash) VALUES(?,?,?,?,?,?,?,?,?)')
      .bind(lic.id, orgId, edition, lic.status, seats, lic.expiresAt,
        cleanStr(b.note, 200) || 'Staging license. No payment taken.', lic.createdAt, await hash(code)),
    audit(db, orgId, actor, 'license.created', edition),
  ]);
  return { license: lic, activationCode: code, note: 'Activation code shown once; only its hash is stored. No payment taken.' };
}
export async function activateLicense(db, orgId, actor, code) {
  if (!code) throw new Error('activation code required');
  const r = await first(db, 'SELECT * FROM licenses WHERE org_id=? AND activation_hash=?', orgId, await hash(String(code)));
  if (!r) throw new Error('activation code invalid for this org');
  if (r.status === 'active') return { license: licenseShape(r), idempotentReplay: true };
  if (r.status !== 'pending-activation') throw new Error('license is not pending activation');
  if (r.expires_at && r.expires_at <= now()) throw new Error('license expired');
  await db.batch([
    db.prepare("UPDATE licenses SET status='active', activated_at=?, version=version+1 WHERE org_id=? AND id=?").bind(now(), orgId, r.id),
    db.prepare('UPDATE organizations SET edition=?, version=version+1, updated_at=? WHERE id=?').bind(r.edition, now(), orgId),
    audit(db, orgId, actor, 'license.activated', r.edition),
  ]);
  return { license: licenseShape(await first(db, 'SELECT * FROM licenses WHERE org_id=? AND id=?', orgId, r.id)),
    org: await repo.getOrg(db, orgId) };
}
export const SUBSCRIPTION_PLANS = Object.fromEntries(Object.entries(EDITIONS).map(([name, e]) =>
  [name, { plan: name, agents: e.agents, missions: e.missions, seats: e.seats, features: e.features,
    price: null, currency: null, billing: 'not-configured',
    note: 'Architecture/config only. No payment provider connected, no charge possible.' }]));
export async function getSubscription(db, orgId) {
  const r = await first(db, 'SELECT * FROM subscriptions WHERE org_id=?', orgId);
  return { plans: SUBSCRIPTION_PLANS,
    subscription: r ? { id: r.id, orgId, plan: r.plan,
      status: r.current_period_end && r.current_period_end <= now() && ['trial', 'active'].includes(r.status) ? 'expired' : r.status,
      provider: r.provider, paymentStatus: r.payment_status, currentPeriodEnd: r.current_period_end,
      cancelAtPeriodEnd: !!r.cancel_at_period_end, version: r.version } : null,
    note: 'No payment provider is connected. Selecting a plan records configuration only and charges nothing.' };
}
export async function setSubscription(db, orgId, actor, b = {}) {
  const plan = enumOr(b.plan, Object.keys(EDITIONS), null);
  if (!plan) throw new Error('invalid plan');
  const periodEnd = validIsoDate(b.currentPeriodEnd, 'currentPeriodEnd') ||
    new Date(Date.now() + 30 * 864e5).toISOString();
  const existing = await first(db, 'SELECT id,version FROM subscriptions WHERE org_id=?', orgId);
  const stmts = [existing
    ? db.prepare("UPDATE subscriptions SET plan=?, status='trial', provider=NULL, payment_status='none', current_period_end=?, cancel_at_period_end=0, version=version+1, updated_at=? WHERE org_id=?")
        .bind(plan, periodEnd, now(), orgId)
    : db.prepare("INSERT INTO subscriptions(id,org_id,plan,status,provider,payment_status,current_period_end,created_at,updated_at) VALUES(?,?,?,'trial',NULL,'none',?,?,?)")
        .bind(id('sub'), orgId, plan, periodEnd, now(), now()),
    audit(db, orgId, actor, 'subscription.configured', plan + ' (no payment)')];
  await db.batch(stmts);
  return getSubscription(db, orgId);
}
export async function cancelSubscription(db, orgId, actor, b = {}) {
  const r = await run(db, "UPDATE subscriptions SET status=?, cancel_at_period_end=?, version=version+1, updated_at=? WHERE org_id=? AND status IN ('trial','active')",
    b.atPeriodEnd ? 'active' : 'cancelled', b.atPeriodEnd ? 1 : 0, now(), orgId);
  if (!changes(r)) throw new Error('no active subscription configuration');
  await audit(db, orgId, actor, 'subscription.cancelled', b.atPeriodEnd ? 'at period end' : 'immediate').run();
  return getSubscription(db, orgId);
}

// ---------- API keys ----------
const keyShape = r => ({ id: r.id, orgId: r.org_id, name: r.name, prefix: r.prefix,
  scopes: JSON.parse(r.scopes_json || '["read"]'), expiresAt: r.expires_at,
  revokedAt: r.revoked_at, lastUsedAt: r.last_used_at, createdAt: r.created_at,
  status: r.revoked_at ? 'revoked' : (r.expires_at && r.expires_at <= now() ? 'expired' : 'active') });
export const listApiKeys = async (db, orgId) =>
  (await all(db, 'SELECT * FROM api_keys WHERE org_id=? ORDER BY created_at DESC,id DESC LIMIT 200', orgId)).map(keyShape);
export async function createApiKey(db, orgId, actor, b = {}, idempotencyKey) {
  const activeKeys = (await first(db, 'SELECT COUNT(*) c FROM api_keys WHERE org_id=? AND revoked_at IS NULL', orgId)).c;
  if (activeKeys >= 20) throw new Error('api key limit reached (20 active)');
  if (!cleanStr(b.name, 80)) throw new Error('api key name required');
  const scopes = [...new Set(Array.isArray(b.scopes) && b.scopes.length ? b.scopes : ['read'])];
  for (const s of scopes) if (!API_SCOPES.includes(s)) throw new Error('unknown scope: ' + s);
  if (idempotencyKey) {
    const prev = await idemLookup(db, orgId, 'apikey.create', idempotencyKey);
    if (prev) return { idempotentReplay: true, note: 'API key secret is shown only once at creation.' };
  }
  const secret = 'amk_' + hex(24);
  const key = { id: id('key'), orgId, name: cleanStr(b.name, 80), prefix: secret.slice(0, 12),
    scopes, expiresAt: validIsoDate(b.expiresAt, 'expiresAt'), createdAt: now() };
  const stmts = [db.prepare('INSERT INTO api_keys(id,org_id,created_by,name,prefix,key_hash,scopes_json,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .bind(key.id, orgId, actor, key.name, key.prefix, await hash(secret), JSON.stringify(scopes), key.expiresAt, key.createdAt),
    audit(db, orgId, actor, 'apikey.created', key.name + ' scopes=' + scopes.join(','))];
  if (idempotencyKey) stmts.push(idemStmt(db, orgId, 'apikey.create', idempotencyKey, key.id));
  await db.batch(stmts);
  return { apiKey: key, secret, note: 'Secret shown once; only its SHA-256 hash is stored. Use Authorization: Bearer <secret>.' };
}
export async function revokeApiKey(db, orgId, actor, keyId) {
  const r = await run(db, 'UPDATE api_keys SET revoked_at=? WHERE org_id=? AND id=? AND revoked_at IS NULL', now(), orgId, keyId);
  if (!changes(r)) throw new Error('active api key not found');
  await audit(db, orgId, actor, 'apikey.revoked', keyId).run();
  return { revoked: true, apiKeys: await listApiKeys(db, orgId) };
}
export async function userForApiKey(db, token) {
  if (!token || !token.startsWith('amk_')) return null;
  const r = await first(db, 'SELECT * FROM api_keys WHERE key_hash=?', await hash(token));
  if (!r || r.revoked_at || (r.expires_at && r.expires_at <= now())) return null;
  const creator = r.created_by ? await first(db, 'SELECT id,name,email,status FROM users WHERE id=?', r.created_by) : null;
  if (!creator || creator.status === 'suspended') return null;
  if (!(await repo.roleOf(db, r.created_by, r.org_id))) return null;
  const org = await repo.getOrg(db, r.org_id); if (!org || org.status === 'suspended') return null;
  await run(db, 'UPDATE api_keys SET last_used_at=? WHERE id=?', now(), r.id);
  return { id: r.created_by, name: creator?.name || 'API key', email: creator?.email || '',
    apiKey: true, apiKeyId: r.id, apiKeyOrgId: r.org_id, scopes: JSON.parse(r.scopes_json || '["read"]') };
}

// ---------- Settings ----------
export async function getOrgSettings(db, orgId) {
  const org = await repo.getOrg(db, orgId);
  const r = await first(db, 'SELECT settings_json,version FROM organization_settings WHERE org_id=?', orgId);
  return { org, settings: JSON.parse(r?.settings_json || '{}'), version: r?.version || 1 };
}
export async function updateOrgSettings(db, orgId, actor, b = {}) {
  const cur = await getOrgSettings(db, orgId);
  const merged = { ...cur.settings, ...(jsonObj(b.settings, 'settings') || {}) };
  const expected = b.expectedVersion ?? cur.version;
  const stmts = [db.prepare('UPDATE organization_settings SET settings_json=?, version=version+1, updated_at=? WHERE org_id=? AND version=?')
      .bind(JSON.stringify(merged), now(), orgId, expected),
    db.prepare(`INSERT INTO audit_records(id,org_id,actor_user_id,action,detail,created_at)
      SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM organization_settings WHERE org_id=? AND version=?)`)
      .bind(id('aud'), orgId, actor, 'settings.updated', Object.keys(b.settings || {}).join(','), now(), orgId, expected + 1)];
  if (b.orgName !== undefined) {
    if (!cleanStr(b.orgName, 120)) throw new Error('org name required');
    stmts.push(db.prepare(`UPDATE organizations SET name=?, version=version+1, updated_at=? WHERE id=?
      AND EXISTS(SELECT 1 FROM organization_settings WHERE org_id=? AND version=?)`)
      .bind(cleanStr(b.orgName, 120), now(), orgId, orgId, expected + 1));
  }
  const results = await db.batch(stmts);
  if (!changes(results[0])) throw new repo.ConflictError('settings version conflict');
  return getOrgSettings(db, orgId);
}
export async function getUserSettings(db, userId) {
  const r = await first(db, 'SELECT settings_json,version FROM user_settings WHERE user_id=?', userId);
  return { settings: JSON.parse(r?.settings_json || '{}'), version: r?.version || 0 };
}
export async function updateUserSettings(db, userId, b = {}) {
  const cur = await getUserSettings(db, userId);
  const merged = { ...cur.settings, ...(jsonObj(b.settings, 'settings') || {}) };
  await run(db, `INSERT INTO user_settings(user_id,settings_json,version,updated_at) VALUES(?,?,1,?)
    ON CONFLICT(user_id) DO UPDATE SET settings_json=excluded.settings_json, version=version+1, updated_at=excluded.updated_at`,
    userId, JSON.stringify(merged), now());
  return getUserSettings(db, userId);
}

// ---------- Search ----------
export async function search(db, orgId, q, types) {
  const needle = cleanStr(q, 100).toLowerCase();
  if (!needle) throw new Error('search query q required');
  const want = t => !types || !types.length || types.includes(t);
  const like = '%' + needle.replace(/[%_\\]/g, '\\$&') + '%';
  const out = { query: needle, agents: [], missions: [], members: [], evidence: [], negotiations: [], alliances: [] };
  if (want('agents')) out.agents = (await repo.searchAgents(db, orgId, needle, '')).slice(0, 20);
  if (want('missions')) out.missions = (await all(db,
    "SELECT * FROM missions WHERE org_id=? AND (LOWER(title) LIKE ? ESCAPE '\\' OR LOWER(description) LIKE ? ESCAPE '\\') ORDER BY created_at DESC LIMIT 20",
    orgId, like, like)).map(r => ({ id: r.id, title: r.title, status: r.status, budget: r.budget_minor / 100, assignedAgentId: r.assigned_agent_id }));
  if (want('members')) out.members = (await listMembers(db, orgId))
    .filter(m => (m.name + ' ' + m.email).toLowerCase().includes(needle)).slice(0, 20);
  if (want('evidence')) out.evidence = (await repo.listEvidence(db, orgId))
    .filter(e => JSON.stringify(e).toLowerCase().includes(needle)).slice(0, 20);
  if (want('negotiations')) out.negotiations = (await listNegotiations(db, orgId))
    .filter(n => n.topic.toLowerCase().includes(needle)).slice(0, 20);
  if (want('alliances')) out.alliances = (await listAlliances(db, orgId))
    .filter(a => a.name.toLowerCase().includes(needle)).slice(0, 20);
  out.total = Object.values(out).filter(Array.isArray).reduce((s, a) => s + a.length, 0);
  return out;
}

// ---------- Platform admin (platform_role only, never self-grantable via API) ----------
export async function isPlatformAdmin(db, userId) {
  const r = await first(db, "SELECT platform_role,status FROM users WHERE id=?", userId);
  return !!r && r.platform_role === 'platform-admin' && r.status === 'active';
}
export async function adminOverview(db) {
  const count = async sql => (await first(db, sql)).c;
  return { orgs: await count('SELECT COUNT(*) c FROM organizations'),
    users: await count('SELECT COUNT(*) c FROM users'),
    agents: await count('SELECT COUNT(*) c FROM agents'),
    missions: await count('SELECT COUNT(*) c FROM missions'),
    suspendedOrgs: await count("SELECT COUNT(*) c FROM organizations WHERE status='suspended'"),
    suspendedUsers: await count("SELECT COUNT(*) c FROM users WHERE status='suspended'"),
    evidence: await count('SELECT COUNT(*) c FROM evidence_records'),
    ledgerJournals: await count('SELECT COUNT(*) c FROM ledger_journals'),
    finance: 'simulation-only', realFunds: false };
}
export const adminOrgs = async db =>
  (await all(db, `SELECT o.*, (SELECT COUNT(*) FROM memberships m WHERE m.org_id=o.id) members,
    (SELECT COUNT(*) FROM agents a WHERE a.org_id=o.id) agents FROM organizations o ORDER BY o.created_at`))
    .map(r => ({ id: r.id, name: r.name, edition: r.edition, demo: !!r.demo, status: r.status || 'active',
      emergencyStop: !!r.emergency_stop, members: r.members, agents: r.agents, createdAt: r.created_at }));
export const adminUsers = async db =>
  (await all(db, 'SELECT id,name,email,platform_role,status,created_at FROM users ORDER BY created_at'))
    .map(r => ({ id: r.id, name: r.name, email: r.email, platformRole: r.platform_role || 'user',
      status: r.status || 'active', createdAt: r.created_at }));
export async function adminSetOrgStatus(db, actor, orgId, status) {
  const r = await run(db, 'UPDATE organizations SET status=?, version=version+1, updated_at=? WHERE id=?', status, now(), orgId);
  if (!changes(r)) throw new Error('org not found');
  await audit(db, orgId, actor, 'admin.org.' + status, orgId).run();
  return { orgId, status };
}
export async function adminSetUserStatus(db, actor, userId, status) {
  if (userId === actor && status === 'suspended') throw new Error('platform admin cannot suspend itself');
  const r = await run(db, 'UPDATE users SET status=?, version=version+1, updated_at=? WHERE id=?', status, now(), userId);
  if (!changes(r)) throw new Error('user not found');
  if (status === 'suspended') { await repo.revokeAllSessions(db, userId); await run(db, 'UPDATE api_keys SET revoked_at=? WHERE created_by=? AND revoked_at IS NULL', now(), userId); }
  return { userId, status };
}

// ---------- Phase 14: data export + tenant deletion safeguards ----------
// Export is admin-only at the route layer, capped, and never includes password
// hashes, session tokens, API-key hashes, or invite token hashes.
export async function exportOrg(db, orgId, actor) {
  const cap = 500;
  const q = async (sql) => all(db, sql + ' LIMIT ?', orgId, cap);
  const org = await repo.getOrg(db, orgId);
  const data = {
    exportedAt: now(), org, capPerCollection: cap,
    note: 'Tenant data export. Secrets (password/session/api-key/invite hashes) are excluded. Finance rows are SIM-USD simulation only.',
    members: await q(`SELECT m.user_id,m.role,m.created_at,u.name,u.email FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.org_id=? ORDER BY m.created_at`),
    agents: await repo.searchAgents(db, orgId, '', '', { limit: cap }),
    missions: await repo.listMissions(db, orgId, { limit: cap }),
    ledger: await repo.listLedger(db, orgId, { limit: cap }),
    evidence: await repo.listEvidence(db, orgId, { limit: cap }),
    audit: await repo.listAudit(db, orgId, { limit: cap }),
    licenses: await listLicensesFull(db, orgId),
    usage: await usageReport(db, orgId),
  };
  await audit(db, orgId, actor, 'org.exported', 'cap=' + cap).run();
  return data;
}
// Deletion is a two-step safeguard: owner requests with exact org-name confirm,
// data is NOT deleted by this call; a platform operator completes it out of band
// after retention/legal checks. Cancel clears the request.
export async function requestOrgDeletion(db, orgId, actor, confirmName) {
  const role = await repo.roleOf(db, actor, orgId);
  if (role !== 'org-owner') throw new Error('org-owner only: deletion request denied');
  const org = await repo.getOrg(db, orgId);
  if (org.demo) throw new Error('demo organization cannot be deleted');
  if (String(confirmName || '') !== org.name) throw new Error('confirmName must exactly match organization name');
  const r = await run(db, `UPDATE organizations SET deletion_requested_at=?, deletion_requested_by=?, version=version+1, updated_at=?
    WHERE id=? AND deletion_requested_at IS NULL`, now(), actor, now(), orgId);
  if (!changes(r)) throw new Error('deletion already requested for this organization');
  await audit(db, orgId, actor, 'org.deletion-requested', org.name).run();
  return { deletionRequested: true, orgId, note: 'No data deleted yet. Platform operator completes deletion after retention checks; cancel anytime before completion.' };
}
export async function cancelOrgDeletion(db, orgId, actor) {
  const role = await repo.roleOf(db, actor, orgId);
  if (role !== 'org-owner') throw new Error('org-owner only: deletion cancel denied');
  const r = await run(db, `UPDATE organizations SET deletion_requested_at=NULL, deletion_requested_by=NULL, version=version+1, updated_at=?
    WHERE id=? AND deletion_requested_at IS NOT NULL`, now(), orgId);
  if (!changes(r)) throw new Error('no deletion request to cancel');
  await audit(db, orgId, actor, 'org.deletion-cancelled', '').run();
  return { deletionRequested: false, orgId };
}
