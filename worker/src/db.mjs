// AETHERMIND Phase 12 normalized repository (D1 / SQLite).
// Entity-level atomic writes only: no whole-store load/save, no DELETE-all rewrite.
// Every tenant-scoped query/write carries org_id; composite FKs enforce it in the DB too.
// Finance is SIM-USD simulation only, integer minor units. No real funds, no signing.
import { id, now, hash, hashPassword, verifyPassword, passwordNeedsRehash, DUMMY_HASH, MISSION_FLOW, EDITIONS } from './core.mjs';
import { cleanStr, cleanCaps, enumOr, AGENT_STATUS, AGENT_VERIFICATION, validPassword, MAX_SIM_AMOUNT } from './security.mjs';

export class ConflictError extends Error { constructor(m) { super(m); this.code = 'CONFLICT'; } }
const SESSION_DAYS = 7;
const run = (db, sql, ...b) => db.prepare(sql).bind(...b).run();
const all = async (db, sql, ...b) => (await db.prepare(sql).bind(...b).all()).results || [];
const first = (db, sql, ...b) => db.prepare(sql).bind(...b).first();
export const pageParams = (opts = {}) => ({
  limit: Math.min(500, Math.max(1, Math.floor(Number(opts.limit)) || 100)),
  offset: Math.min(100000, Math.max(0, Math.floor(Number(opts.offset)) || 0)),
});
// License expiry downgrade: no active/trial license => starter limits apply.
export async function effectiveEdition(db, orgId, edition) {
  const lic = await first(db, `SELECT COUNT(*) c FROM licenses WHERE org_id=?
    AND status IN ('active','trial-staging') AND (expires_at IS NULL OR expires_at>?)`, orgId, now());
  return lic.c > 0 ? edition : 'starter';
}
const changes = r => (r && r.meta && typeof r.meta.changes === 'number') ? r.meta.changes : 0;

export function splitSql(text) {
  return text.split(/;\s*\n/).map(s => s.replace(/--.*$/gm, '').trim()).filter(Boolean);
}
export async function applyMigration(db, version, sqlText) {
  const checksum = await hash(sqlText);
  const stmts = splitSql(sqlText);
  // schema_migrations is created by 0001 itself; check existence first for idempotency.
  const exists = await first(db, "SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'");
  if (exists) {
    const prev = await first(db, 'SELECT checksum FROM schema_migrations WHERE version=?', version);
    if (prev) {
      if (prev.checksum !== checksum) throw new Error(`migration ${version} checksum mismatch: applied file changed`);
      return { version, applied: false, idempotentReplay: true };
    }
  }
  // Recoverable: skip ALTER ADD COLUMN for columns already present (partial apply / rollback re-apply).
  const filtered = [];
  for (const stmt of stmts) {
    const m = stmt.match(/^ALTER TABLE (\w+) ADD COLUMN (\w+)/i);
    if (m) { const cols = await all(db, `PRAGMA table_info(${m[1]})`); if (cols.some(c => c.name === m[2])) continue; }
    filtered.push(stmt);
  }
  const batch = filtered.map(s => db.prepare(s));
  if (exists) batch.push(db.prepare('INSERT OR IGNORE INTO schema_migrations(version,applied_at,checksum) VALUES(?,?,?)').bind(version, now(), checksum));
  await db.batch(batch);
  if (!exists) await run(db, 'INSERT OR IGNORE INTO schema_migrations(version,applied_at,checksum) VALUES(?,?,?)', version, now(), checksum);
  return { version, applied: true, statements: stmts.length };
}

const auditStmt = (db, orgId, actor, action, detail) =>
  db.prepare('INSERT INTO audit_records(id,org_id,actor_user_id,action,detail,created_at) VALUES(?,?,?,?,?,?)')
    .bind(id('aud'), orgId, actor || null, action, String(detail || ''), now());

async function evidenceStmt(db, orgId, actor, type, payload) {
  const prev = await first(db, 'SELECT hash,seq FROM evidence_records WHERE org_id=? ORDER BY seq DESC LIMIT 1', orgId);
  const prevHash = prev ? prev.hash : 'GENESIS';
  const seq = prev ? prev.seq + 1 : 1;
  const at = now();
  const body = JSON.stringify({ orgId, actor: actor || null, type, payload, prevHash, at });
  const ev = { id: id('evd'), orgId, actor, type, payload, prevHash, hash: await hash(body), seq, at };
  const stmt = db.prepare('INSERT INTO evidence_records(id,org_id,actor_user_id,type,payload_json,prev_hash,hash,seq,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .bind(ev.id, orgId, actor || null, type, JSON.stringify(payload), prevHash, ev.hash, seq, at);
  return { ev, stmt };
}
export async function appendEvidence(db, orgId, actor, type, payload) {
  // Unique (org_id,seq) makes concurrent appends fail atomically; retry with fresh prev.
  let lastErr;
  for (let i = 0; i < 50; i++) {
    const { ev, stmt } = await evidenceStmt(db, orgId, actor, type, payload);
    try { await stmt.run(); return ev; } catch (e) { lastErr = e; if (!/UNIQUE|constraint/i.test(e.message)) throw e; }
  }
  throw new ConflictError('evidence append contention: ' + lastErr.message);
}

export async function register(db, { name, email, password, orgName }) {
  if (!name || !email || !validPassword(password)) throw new Error('name, email and password (10+ chars with a letter and a number) required');
  email = String(email).toLowerCase().trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('valid email required');
  const pwHash = await hashPassword(password);
  if (await first(db, 'SELECT id FROM users WHERE email=? COLLATE NOCASE', email)) throw new Error('registration failed');
  const user = { id: id('usr'), name: cleanStr(name,120), email };
  const org = { id: id('org'), name: cleanStr(orgName || (name + ' Workspace'),120), edition: 'professional', demo: false, emergencyStop: false, whiteLabel: { brand: 'AETHERMIND', accent: '#22d3ee' } };
  const at = now();
  await db.batch([
    db.prepare('INSERT INTO users(id,name,email,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)')
      .bind(user.id, user.name, email, pwHash, at, at),
    db.prepare('INSERT INTO organizations(id,name,edition,demo,emergency_stop,created_at,updated_at) VALUES(?,?,?,0,0,?,?)')
      .bind(org.id, org.name, org.edition, at, at),
    db.prepare('INSERT INTO memberships(id,org_id,user_id,role,created_at) VALUES(?,?,?,?,?)')
      .bind(id('mem'), org.id, user.id, 'org-owner', at),
    db.prepare('INSERT INTO organization_settings(org_id,updated_at) VALUES(?,?)').bind(org.id, at),
    db.prepare('INSERT INTO licenses(id,org_id,edition,status,seats,expires_at,note,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .bind(id('lic'), org.id, org.edition, 'trial-staging', EDITIONS[org.edition].seats, new Date(Date.now()+30*864e5).toISOString(), 'Staging evaluation license (30-day trial). No payment taken.', at),
    auditStmt(db, org.id, user.id, 'org.created', org.name),
  ]);
  return { user, org };
}
export async function login(db, email, password) {
  const u = await first(db, 'SELECT * FROM users WHERE email=? COLLATE NOCASE', String(email || '').toLowerCase().trim());
  const ok = await verifyPassword(String(password || ''), u ? u.password_hash : DUMMY_HASH);
  if (!u || !ok || u.status === 'suspended') throw new Error('invalid credentials');
  if (passwordNeedsRehash(u.password_hash)) await run(db, 'UPDATE users SET password_hash=?,updated_at=? WHERE id=?', await hashPassword(String(password)), now(), u.id);
  const token = [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, '0')).join('');
  const exp = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await run(db, 'INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)', await hash(token), u.id, now(), exp);
  const m = await first(db, 'SELECT org_id FROM memberships WHERE user_id=? ORDER BY created_at LIMIT 1', u.id);
  if (m) await auditStmt(db, m.org_id, u.id, 'auth.login', '').run();
  return { token, user: { id: u.id, name: u.name, email: u.email } };
}
export async function userForToken(db, token) {
  if (!token) return null;
  const s = await first(db, 'SELECT user_id,expires_at,revoked_at FROM sessions WHERE token_hash=?', await hash(token));
  if (!s || s.revoked_at || s.expires_at <= now()) return null;
  const u = await first(db, 'SELECT * FROM users WHERE id=?', s.user_id);
  if (!u || u.status === 'suspended') return null;
  return { id: u.id, name: u.name, email: u.email };
}
export async function revokeSession(db, token) {
  return changes(await run(db, 'UPDATE sessions SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL', now(), await hash(token || '')));
}
export async function rotateSession(db, token) {
  const user = await userForToken(db, token);
  if (!user) throw new Error('sign in required');
  await revokeSession(db, token);
  const next = [...crypto.getRandomValues(new Uint8Array(32))].map(x => x.toString(16).padStart(2, '0')).join('');
  const exp = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await run(db, 'INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)', await hash(next), user.id, now(), exp);
  return { token: next, user };
}
export async function revokeAllSessions(db, userId) {
  return changes(await run(db, 'UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL', now(), userId));
}
export const roleOf = async (db, userId, orgId) =>
  (await first(db, 'SELECT role FROM memberships WHERE user_id=? AND org_id=?', userId, orgId))?.role || null;
export const canAccess = async (db, userId, orgId) => !!(await roleOf(db, userId, orgId));
export async function orgsForUser(db, userId) {
  const rows = await all(db, `SELECT o.*, s.white_label_brand, s.white_label_accent FROM organizations o
    JOIN memberships m ON m.org_id=o.id LEFT JOIN organization_settings s ON s.org_id=o.id
    WHERE m.user_id=? ORDER BY o.created_at`, userId);
  return rows.map(orgShape);
}
function orgShape(r) {
  return { id: r.id, name: r.name, edition: r.edition, demo: !!r.demo, status: r.status || 'active', emergencyStop: !!r.emergency_stop,
    version: r.version, whiteLabel: { brand: r.white_label_brand || 'AETHERMIND', accent: r.white_label_accent || '#22d3ee' }, createdAt: r.created_at };
}
export async function getOrg(db, orgId) {
  const r = await first(db, `SELECT o.*, s.white_label_brand, s.white_label_accent FROM organizations o
    LEFT JOIN organization_settings s ON s.org_id=o.id WHERE o.id=?`, orgId);
  return r ? orgShape(r) : null;
}
async function requireOrg(db, orgId) { const o = await getOrg(db, orgId); if (!o) throw new Error('org not found'); return o; }

function agentShape(r, caps) {
  return { id: r.id, orgId: r.org_id, name: r.name, owner: r.owner_user_id, description: r.description,
    capabilities: caps || [], category: r.category, status: r.status, verification: r.verification,
    protocols: JSON.parse(r.protocols_json || '[]'), reputation: r.reputation, completed: r.completed,
    failed: r.failed, workload: r.workload, demo: !!r.demo, version: r.version,
    dna: JSON.parse(r.dna_json || '{}'), lastActivity: r.last_activity_at, createdAt: r.created_at };
}
async function capsFor(db, orgId, agentIds) {
  const map = {}; if (!agentIds.length) return map;
  const rows = await all(db, `SELECT agent_id,capability FROM agent_capabilities WHERE org_id=? AND agent_id IN (${agentIds.map(() => '?').join(',')})`, orgId, ...agentIds);
  for (const r of rows) (map[r.agent_id] ||= []).push(r.capability);
  return map;
}
export async function createAgent(db, orgId, actor, data, idempotencyKey, trusted = false) {
  const org = await requireOrg(db, orgId);
  if (idempotencyKey) {
    const prev = await first(db, 'SELECT resource_id FROM idempotency_keys WHERE org_id=? AND operation=? AND key=?', orgId, 'agent.create', idempotencyKey);
    if (prev) return getAgent(db, orgId, prev.resource_id);
  }
  const count = (await first(db, 'SELECT COUNT(*) c FROM agents WHERE org_id=?', orgId)).c;
  const effA = await effectiveEdition(db, orgId, org.edition);
  if (count >= EDITIONS[effA].agents) throw new Error('agent limit reached for edition ' + effA);
  if (!data.name) throw new Error('agent name required');
  const caps = cleanCaps(data.capabilities);
  const a = { id: id('agt'), orgId, name: cleanStr(data.name,80), owner: actor, description: cleanStr(data.description,500),
    capabilities: caps, category: cleanStr(data.category||'general',40), status: enumOr(data.status,AGENT_STATUS,'available'),
    verification: trusted ? enumOr(data.verification,AGENT_VERIFICATION,'unverified') : 'unverified', protocols: Array.isArray(data.protocols)?data.protocols.slice(0,10).map(x=>cleanStr(x,40)):[], reputation: 0, completed: 0,
    failed: 0, workload: 0, demo: trusted && !!data.demo, version: 1, lastActivity: now(), createdAt: now(),
    dna: { capabilities: caps, category: cleanStr(data.category||'general',40), risk: enumOr(data.risk,['low','standard','high'],'standard'), shadowMode: true } };
  const stmts = [db.prepare(`INSERT INTO agents(id,org_id,owner_user_id,name,description,category,status,verification,protocols_json,dna_json,demo,last_activity_at,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(a.id, orgId, actor, a.name, a.description, a.category, a.status, a.verification, JSON.stringify(a.protocols), JSON.stringify(a.dna), a.demo ? 1 : 0, a.lastActivity, a.createdAt, a.createdAt)];
  for (const c of [...new Set(caps)]) stmts.push(db.prepare('INSERT INTO agent_capabilities(org_id,agent_id,capability) VALUES(?,?,?)').bind(orgId, a.id, c));
  if (idempotencyKey) stmts.push(db.prepare('INSERT INTO idempotency_keys(org_id,key,operation,resource_id,created_at) VALUES(?,?,?,?,?)').bind(orgId, idempotencyKey, 'agent.create', a.id, now()));
  stmts.push(auditStmt(db, orgId, actor, 'agent.created', a.name));
  await db.batch(stmts);
  return a;
}
export async function getAgent(db, orgId, agentId) {
  const r = await first(db, 'SELECT * FROM agents WHERE org_id=? AND id=?', orgId, agentId);
  if (!r) return null;
  return agentShape(r, (await capsFor(db, orgId, [agentId]))[agentId] || []);
}
export async function searchAgents(db, orgId, q = '', cap = '', opts = {}) {
  const { limit, offset } = pageParams(opts);
  const like = q ? '%' + String(q).toLowerCase().replace(/[%_\\]/g, '\\$&') + '%' : null;
  const rows = cap
    ? await all(db, `SELECT a.* FROM agents a JOIN agent_capabilities c ON c.org_id=a.org_id AND c.agent_id=a.id
        WHERE a.org_id=? AND c.capability=? AND (? IS NULL OR LOWER(a.name) LIKE ? ESCAPE '\\' OR LOWER(a.description) LIKE ? ESCAPE '\\')
        ORDER BY a.reputation DESC,a.id LIMIT ? OFFSET ?`, orgId, cap, like, like, like, limit, offset)
    : await all(db, `SELECT * FROM agents WHERE org_id=?
        AND (? IS NULL OR LOWER(name) LIKE ? ESCAPE '\\' OR LOWER(description) LIKE ? ESCAPE '\\' OR LOWER(category) LIKE ? ESCAPE '\\')
        ORDER BY reputation DESC,id LIMIT ? OFFSET ?`, orgId, like, like, like, like, limit, offset);
  const caps = await capsFor(db, orgId, rows.map(r => r.id));
  return rows.map(r => agentShape(r, caps[r.id] || []));
}
// Optimistic concurrency: caller supplies the version it read; stale writers lose.
export async function updateAgent(db, orgId, agentId, expectedVersion, patch) {
  const fields = { name: 'name', description: 'description', status: 'status', verification: 'verification', category: 'category' };
  const sets = [], binds = [];
  for (const [k, col] of Object.entries(fields)) if (patch[k] !== undefined) {
    if (k === 'status' && !AGENT_STATUS.includes(patch[k])) throw new Error('invalid agent status');
    if (k === 'verification' && !AGENT_VERIFICATION.includes(patch[k])) throw new Error('invalid verification status');
    sets.push(`${col}=?`); binds.push(cleanStr(patch[k], k === 'name' ? 80 : 500));
  }
  if (!sets.length) throw new Error('nothing to update');
  const r = await run(db, `UPDATE agents SET ${sets.join(',')}, version=version+1, updated_at=? WHERE org_id=? AND id=? AND version=?`,
    ...binds, now(), orgId, agentId, expectedVersion);
  if (!changes(r)) throw new ConflictError('agent version conflict or not found in org');
  return getAgent(db, orgId, agentId);
}

function missionShape(r) {
  return { id: r.id, orgId: r.org_id, title: r.title, description: r.description,
    capabilities: JSON.parse(r.capabilities_json || '[]'), budget: r.budget_minor / 100, budgetMinor: r.budget_minor,
    currency: r.currency, deadline: r.deadline, status: r.status, assignedAgentId: r.assigned_agent_id,
    deliverable: r.deliverable, verification: r.verification, createdBy: r.created_by, demo: !!r.demo,
    version: r.version, createdAt: r.created_at };
}
export async function createMission(db, orgId, actor, data, idempotencyKey, trusted = false) {
  const org = await requireOrg(db, orgId);
  if (org.emergencyStop) throw new Error('emergency stop active: new missions blocked');
  const mcount = (await first(db, 'SELECT COUNT(*) c FROM missions WHERE org_id=?', orgId)).c;
  const effM = await effectiveEdition(db, orgId, org.edition);
  if (mcount >= EDITIONS[effM].missions) throw new Error('mission limit reached for edition ' + effM);
  if (idempotencyKey) {
    const prev = await first(db, 'SELECT resource_id FROM idempotency_keys WHERE org_id=? AND operation=? AND key=?', orgId, 'mission.create', idempotencyKey);
    if (prev) return getMission(db, orgId, prev.resource_id);
  }
  if (!data.title) throw new Error('mission title required');
  if (data.assignedAgentId && !(await getAgent(db, orgId, data.assignedAgentId))) throw new Error('assigned agent not found in org');
  const budget = Number(data.budget) || 0; if (!(budget >= 0 && budget <= MAX_SIM_AMOUNT)) throw new Error('budget out of range');
  const caps = cleanCaps(data.capabilities);
  const m = { id: id('mis'), orgId, title: cleanStr(data.title,120), description: cleanStr(data.description,1000),
    capabilities: caps, budgetMinor: Math.round((Number(data.budget) || 0) * 100), currency: 'SIM-USD',
    deadline: data.deadline ? (Number.isNaN(Date.parse(data.deadline)) ? (() => { throw new Error('deadline must be a valid ISO date'); })() : new Date(data.deadline).toISOString()) : null, status: 'draft', assignedAgentId: data.assignedAgentId || null,
    createdBy: actor, demo: trusted && !!data.demo, version: 1, createdAt: now() };
  const stmts = [db.prepare(`INSERT INTO missions(id,org_id,title,description,capabilities_json,budget_minor,currency,deadline,status,assigned_agent_id,created_by,demo,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM organizations WHERE id=? AND emergency_stop=0)`)
    .bind(m.id, orgId, m.title, m.description, JSON.stringify(caps), m.budgetMinor, 'SIM-USD', m.deadline, 'draft', m.assignedAgentId, actor, m.demo ? 1 : 0, m.createdAt, m.createdAt, orgId),
    db.prepare(`INSERT INTO mission_events(id,org_id,mission_id,from_status,to_status,actor_user_id,created_at)
      SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM missions WHERE org_id=? AND id=?)`)
      .bind(id('mev'), orgId, m.id, null, 'draft', actor, m.createdAt, orgId, m.id)];
  if (m.assignedAgentId) stmts.push(db.prepare(`INSERT INTO mission_assignments(id,org_id,mission_id,agent_id,created_at) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM missions WHERE org_id=? AND id=?)`).bind(id('asn'), orgId, m.id, m.assignedAgentId, m.createdAt, orgId, m.id));
  if (idempotencyKey) stmts.push(db.prepare(`INSERT INTO idempotency_keys(org_id,key,operation,resource_id,created_at) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM missions WHERE org_id=? AND id=?)`).bind(orgId, idempotencyKey, 'mission.create', m.id, now(), orgId, m.id));
  stmts.push(db.prepare(`INSERT INTO audit_records(id,org_id,actor_user_id,action,detail,created_at)
    SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM missions WHERE org_id=? AND id=?)`)
    .bind(id('aud'), orgId, actor, 'mission.created', m.title, now(), orgId, m.id));
  const cres = await db.batch(stmts);
  if (!changes(cres[0])) throw new Error('emergency stop active: new missions blocked');
  return { ...m, budget: m.budgetMinor / 100, history: [{ status: 'draft', at: m.createdAt, by: actor }] };
}
export async function getMission(db, orgId, missionId) {
  const r = await first(db, 'SELECT * FROM missions WHERE org_id=? AND id=?', orgId, missionId);
  if (!r) return null;
  const hist = await all(db, 'SELECT to_status,actor_user_id,note,created_at FROM mission_events WHERE org_id=? AND mission_id=? ORDER BY created_at,rowid', orgId, missionId);
  return { ...missionShape(r), history: hist.map(h => ({ status: h.to_status, at: h.created_at, by: h.actor_user_id, note: h.note })) };
}
export async function listMissions(db, orgId, opts = {}) {
  const { limit, offset } = pageParams(opts);
  const status = opts.status || null;
  return (await all(db, `SELECT * FROM missions WHERE org_id=? AND (? IS NULL OR status=?)
    ORDER BY created_at,id LIMIT ? OFFSET ?`, orgId, status, status, limit, offset)).map(missionShape);
}

export async function transitionMission(db, orgId, actor, missionId, to, note = '', opts = {}) {
  const org = await requireOrg(db, orgId);
  if (opts.idempotencyKey) {
    const prev = await first(db, 'SELECT id FROM mission_events WHERE org_id=? AND idempotency_key=?', orgId, opts.idempotencyKey);
    if (prev) return getMission(db, orgId, missionId);
  }
  const r = await first(db, 'SELECT * FROM missions WHERE org_id=? AND id=?', orgId, missionId);
  if (!r) throw new Error('mission not found in org');
  if (org.emergencyStop && ['running', 'settled'].includes(to)) throw new Error('emergency stop active: execution/settlement blocked');
  if (!(MISSION_FLOW[r.status] || []).includes(to)) throw new Error(`invalid transition ${r.status} -> ${to}`);
  if (to === 'running') {
    const depTable = await first(db, "SELECT name FROM sqlite_master WHERE type='table' AND name='mission_dependencies'");
    if (depTable) {
      const unmet = await first(db, `SELECT COUNT(*) c FROM mission_dependencies d JOIN missions m
        ON m.org_id=d.org_id AND m.id=d.depends_on_mission_id
        WHERE d.org_id=? AND d.mission_id=? AND m.status NOT IN ('approved','settled')`, orgId, missionId);
      if (unmet.c > 0) throw new Error('mission dependencies not satisfied: ' + unmet.c + ' unmet');
    }
  }
  const expected = opts.expectedVersion ?? r.version;
  // Guarded inserts: they only land if the conditional mission update won the race.
  const transitionId = id('trn');
  const guard = 'WHERE EXISTS(SELECT 1 FROM missions WHERE org_id=? AND id=? AND version=? AND status=? AND last_transition_id=?)';
  const g = [orgId, missionId, expected + 1, to, transitionId];
  const stmts = [
    db.prepare(`UPDATE missions SET status=?, version=version+1, last_transition_id=?, updated_at=? WHERE org_id=? AND id=? AND status=? AND version=?
        AND (? NOT IN ('running','settled') OR EXISTS(SELECT 1 FROM organizations WHERE id=? AND emergency_stop=0))`)
      .bind(to, transitionId, now(), orgId, missionId, r.status, expected, to, orgId),
    db.prepare(`INSERT INTO mission_events(id,org_id,mission_id,from_status,to_status,actor_user_id,note,idempotency_key,created_at)
      SELECT ?,?,?,?,?,?,?,?,? ${guard}`)
      .bind(id('mev'), orgId, missionId, r.status, to, actor, note || '', opts.idempotencyKey || null, now(), ...g),
    db.prepare(`INSERT INTO audit_records(id,org_id,actor_user_id,action,detail,created_at) SELECT ?,?,?,?,?,? ${guard}`)
      .bind(id('aud'), orgId, actor, 'mission.' + to, r.title, now(), ...g),
  ];
  if ((to === 'approved' || to === 'failed') && r.assigned_agent_id) {
    const delta = to === 'approved' ? 5 : -3;
    stmts.push(db.prepare(`UPDATE agents SET ${to === 'approved' ? 'completed=completed+1' : 'failed=failed+1'},
        reputation=MIN(100,MAX(0,reputation+?)), version=version+1, last_activity_at=?, updated_at=?
        WHERE org_id=? AND id=? AND EXISTS(SELECT 1 FROM missions WHERE org_id=? AND id=? AND version=? AND status=? AND last_transition_id=?) AND NOT EXISTS(SELECT 1 FROM reputation_events WHERE org_id=? AND mission_id=? AND reason=?)`)
      .bind(delta, now(), now(), orgId, r.assigned_agent_id, ...g, orgId, missionId, 'mission-' + to));
    stmts.push(db.prepare(`INSERT INTO reputation_events(id,org_id,agent_id,mission_id,delta,reason,created_at)
        SELECT ?,?,?,?,?,?,? ${guard} AND NOT EXISTS(SELECT 1 FROM reputation_events WHERE org_id=? AND mission_id=? AND reason=?)`)
      .bind(id('rep'), orgId, r.assigned_agent_id, missionId, delta, 'mission-' + to, now(), ...g, orgId, missionId, 'mission-' + to));
  }
  let results;
  try { results = await db.batch(stmts); }
  catch (e) { if (/UNIQUE|constraint/i.test(e.message)) throw new ConflictError('concurrent transition rejected: ' + e.message); throw e; }
  if (!changes(results[0])) throw new ConflictError('mission version/status conflict: another writer won');
  // Evidence after the atomic transition; appendEvidence retries on seq contention.
  await appendEvidence(db, orgId, actor, 'mission-transition', { missionId, to, note });
  return getMission(db, orgId, missionId);
}

export async function runSwarm(db, orgId, actor, missionId, idempotencyKey) {
  const org = await requireOrg(db, orgId);
  const m = await getMission(db, orgId, missionId);
  if (!m) throw new Error('mission not found');
  if (idempotencyKey) {
    const prev = await first(db, 'SELECT * FROM workflow_executions WHERE org_id=? AND mission_id=? AND idempotency_key=?', orgId, missionId, idempotencyKey);
    if (prev) return workflowShape(prev);
  }
  if (org.emergencyStop) throw new Error('emergency stop active');
  if (['settled','cancelled','expired','rejected'].includes(m.status)) throw new Error('terminal mission cannot run swarm');
  const roles = ['planner', 'researcher', 'developer', 'auditor', 'verifier'];
  const steps = roles.map((role, i) => ({ role, status: 'done', output: `[${role}] deterministic local step ${i + 1} for "${m.title}": ${['plan drafted', 'requirements checked', 'deliverable assembled locally', 'policy scan passed', 'evidence hashed'][i]}`, at: now() }));
  const wf = { id: id('wfl'), orgId, missionId, mode: 'deterministic-local-simulation', label: 'SIMULATION - no external agent or model was called', steps, status: 'completed', createdBy: actor, createdAt: now() };
  try {
    const wres = await db.batch([
      db.prepare(`INSERT INTO workflow_executions(id,org_id,mission_id,mode,label,steps_json,status,idempotency_key,created_by,created_at)
        SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM organizations WHERE id=? AND emergency_stop=0)`)
        .bind(wf.id, orgId, missionId, wf.mode, wf.label, JSON.stringify(steps), 'completed', idempotencyKey || null, actor, wf.createdAt, orgId),
      db.prepare(`INSERT INTO audit_records(id,org_id,actor_user_id,action,detail,created_at)
        SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM workflow_executions WHERE org_id=? AND id=?)`)
        .bind(id('aud'), orgId, actor, 'swarm.run', m.title, now(), orgId, wf.id),
    ]);
    if (!changes(wres[0])) throw new Error('emergency stop active');
  } catch (e) {
    if (idempotencyKey && /UNIQUE|constraint/i.test(e.message)) {
      const prev = await first(db, 'SELECT * FROM workflow_executions WHERE org_id=? AND mission_id=? AND idempotency_key=?', orgId, missionId, idempotencyKey);
      if (prev) return workflowShape(prev);
    }
    throw e;
  }
  await appendEvidence(db, orgId, actor, 'swarm-run', { missionId, workflowId: wf.id, mode: wf.mode });
  return wf;
}
function workflowShape(r) {
  return { id: r.id, orgId: r.org_id, missionId: r.mission_id, mode: r.mode, label: r.label,
    steps: JSON.parse(r.steps_json || '[]'), status: r.status, createdBy: r.created_by, createdAt: r.created_at };
}

async function ensureAccount(db, orgId, code) {
  const existing = await first(db, 'SELECT id FROM ledger_accounts WHERE org_id=? AND code=?', orgId, code);
  if (existing) return existing.id;
  const accId = id('acc');
  await run(db, 'INSERT OR IGNORE INTO ledger_accounts(id,org_id,code) VALUES(?,?,?)', accId, orgId, code);
  return (await first(db, 'SELECT id FROM ledger_accounts WHERE org_id=? AND code=?', orgId, code)).id;
}
// Generic balanced journal. entries: [{account, debitMinor, creditMinor}]
export async function postJournal(db, orgId, actor, { missionId, kind = 'escrow-sim', memo = '', entries, idempotencyKey }) {
  const org = await requireOrg(db, orgId);
  if (org.emergencyStop) throw new Error('emergency stop active: payment authorization blocked');
  if (!Array.isArray(entries) || entries.length < 2) throw new Error('journal needs at least two entries');
  let debit = 0, credit = 0;
  for (const e of entries) {
    const d = Number(e.debitMinor), c = Number(e.creditMinor); if(!Number.isSafeInteger(d)||!Number.isSafeInteger(c)||d>MAX_SIM_AMOUNT*100||c>MAX_SIM_AMOUNT*100) throw new Error('entry amount out of range');
    if (!((d > 0 && c === 0) || (c > 0 && d === 0))) throw new Error('each entry must be one-sided positive minor units');
    debit += d; credit += c;
  }
  if (debit !== credit || debit === 0) throw new Error(`unbalanced journal: debit ${debit} != credit ${credit}`);
  if (missionId) { const mm = await getMission(db, orgId, missionId); if (!mm) throw new Error('mission not found in org');
    if (kind === 'settlement' && !['approved','settled'].includes(mm.status)) throw new Error('settlement requires an approved mission'); }
  if (kind === 'settlement' && !missionId) throw new Error('settlement requires a missionId');
  if (idempotencyKey) {
    const prev = await first(db, 'SELECT id FROM ledger_journals WHERE org_id=? AND idempotency_key=?', orgId, idempotencyKey);
    if (prev) return { tx: prev.id, simulation: true, idempotentReplay: true, note: 'Simulation only. No real funds moved.' };
  }
  if (kind === 'settlement' && missionId &&
      await first(db, "SELECT id FROM ledger_journals WHERE org_id=? AND mission_id=? AND kind='settlement'", orgId, missionId))
    throw new Error('duplicate settlement rejected');
  const journalId = id('simtx'), at = now();
  const stmts = [db.prepare(`INSERT INTO ledger_journals(id,org_id,mission_id,kind,memo,idempotency_key,created_by,created_at)
    SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM organizations WHERE id=? AND emergency_stop=0)`)
    .bind(journalId, orgId, missionId || null, kind, memo, idempotencyKey || null, actor, at, orgId)];
  for (const e of entries) {
    const accId = await ensureAccount(db, orgId, e.account);
    stmts.push(db.prepare(`INSERT INTO ledger_entries(id,org_id,journal_id,account_id,debit_minor,credit_minor,created_at)
      SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM ledger_journals WHERE org_id=? AND id=?)`)
      .bind(id('led'), orgId, journalId, accId, Number(e.debitMinor), Number(e.creditMinor), at, orgId, journalId));
  }
  stmts.push(db.prepare(`INSERT INTO audit_records(id,org_id,actor_user_id,action,detail,created_at)
    SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM ledger_journals WHERE org_id=? AND id=?)`)
    .bind(id('aud'), orgId, actor, 'ledger.sim-entry', journalId, now(), orgId, journalId));
  try { const lres = await db.batch(stmts); if (!changes(lres[0])) throw new Error('emergency stop active: payment authorization blocked'); }
  catch (e) {
    if (/UNIQUE|constraint/i.test(e.message)) {
      if (kind === 'settlement') throw new Error('duplicate settlement rejected');
      if (idempotencyKey) {
        const prev = await first(db, 'SELECT id FROM ledger_journals WHERE org_id=? AND idempotency_key=?', orgId, idempotencyKey);
        if (prev) return { tx: prev.id, simulation: true, idempotentReplay: true, note: 'Simulation only. No real funds moved.' };
      }
    }
    throw e;
  }
  const rows = await all(db, `SELECT e.*, a.code account FROM ledger_entries e JOIN ledger_accounts a ON a.id=e.account_id
    WHERE e.org_id=? AND e.journal_id=?`, orgId, journalId);
  return { tx: journalId, simulation: true, note: 'Simulation only. No real funds moved.',
    rows: rows.map(r => ({ id: r.id, orgId, tx: journalId, account: r.account, debit: r.debit_minor / 100, credit: r.credit_minor / 100, currency: 'SIM-USD', missionId: missionId || null, simulation: true, at: r.created_at })) };
}
export function ledgerEntry(db, orgId, actor, { missionId, amount, memo, kind, idempotencyKey }) {
  const minor = Math.round(Number(amount) * 100);
  if (!(minor > 0 && minor <= MAX_SIM_AMOUNT * 100)) return Promise.reject(new Error('amount must be positive and within simulation cap'));
  return postJournal(db, orgId, actor, { missionId, kind: enumOr(kind,['escrow-sim','settlement','refund-sim'],'escrow-sim'), memo: cleanStr(memo,200), idempotencyKey,
    entries: [{ account: 'escrow-sim', debitMinor: minor, creditMinor: 0 },
              { account: 'agent-earnings-sim', debitMinor: 0, creditMinor: minor }] });
}
export async function ledgerBalance(db, orgId) {
  const r = await first(db, 'SELECT COALESCE(SUM(debit_minor),0) d, COALESCE(SUM(credit_minor),0) c, COUNT(*) n FROM ledger_entries WHERE org_id=?', orgId);
  return { debit: r.d / 100, credit: r.c / 100, balanced: r.d === r.c, entries: r.n, currency: 'SIM-USD', simulation: true };
}
export async function listLedger(db, orgId, opts = {}) {
  const { limit, offset } = pageParams(opts);
  const rows = await all(db, `SELECT e.*, a.code account, j.mission_id, j.kind, j.memo FROM ledger_entries e
    JOIN ledger_accounts a ON a.id=e.account_id JOIN ledger_journals j ON j.id=e.journal_id
    WHERE e.org_id=? ORDER BY e.created_at,e.rowid LIMIT ? OFFSET ?`, orgId, limit, offset);
  return rows.map(r => ({ id: r.id, orgId, tx: r.journal_id, account: r.account, debit: r.debit_minor / 100,
    credit: r.credit_minor / 100, currency: 'SIM-USD', missionId: r.mission_id, kind: r.kind, memo: r.memo, simulation: true, at: r.created_at }));
}

export async function verifyEvidenceChain(db, orgId) {
  const rows = await all(db, 'SELECT * FROM evidence_records WHERE org_id=? ORDER BY seq', orgId);
  let prev = 'GENESIS', expectSeq = 1;
  for (const e of rows) {
    if (e.seq !== expectSeq) return { ok: false, at: e.id, reason: 'sequence gap: expected ' + expectSeq + ' got ' + e.seq };
    expectSeq++;
    if (e.prev_hash !== prev) return { ok: false, at: e.id, reason: 'prev_hash mismatch' };
    const body = JSON.stringify({ orgId, actor: e.actor_user_id, type: e.type, payload: JSON.parse(e.payload_json), prevHash: e.prev_hash, at: e.created_at });
    if (await hash(body) !== e.hash) return { ok: false, at: e.id, reason: 'hash mismatch (tampered or migrated legacy record)' };
    prev = e.hash;
  }
  return { ok: true, count: rows.length };
}
export const listEvidence = async (db, orgId, opts = {}) =>
  (await all(db, 'SELECT * FROM evidence_records WHERE org_id=? ORDER BY seq ASC LIMIT ? OFFSET ?', orgId, pageParams(opts).limit, pageParams(opts).offset))
    .map(e => ({ id: e.id, orgId, actor: e.actor_user_id, type: e.type, payload: JSON.parse(e.payload_json), prevHash: e.prev_hash, hash: e.hash, seq: e.seq, at: e.created_at }));

export async function securityScan(db, orgId) {
  const events = [];
  const agents = await all(db, "SELECT id,name FROM agents WHERE org_id=? AND verification<>'verified'", orgId);
  for (const a of agents) events.push({ severity: 'low', rule: 'agent-unverified', resource: a.id, evidence: a.name + ' is not verified', dedupe: 'agent-unverified:' + a.id });
  const dup = await all(db, 'SELECT title, COUNT(*) c FROM missions WHERE org_id=? GROUP BY title HAVING c>1', orgId);
  for (const d of dup) events.push({ severity: 'medium', rule: 'duplicate-mission-title', resource: d.title, evidence: d.c + ' missions share this title', dedupe: 'duplicate-mission-title:' + d.title });
  const out = [];
  for (const e of events) {
    const ev = { id: id('sec'), orgId, ...e, status: 'open', at: now() };
    const r = await run(db, `INSERT OR IGNORE INTO security_events(id,org_id,severity,rule,resource,evidence,status,dedupe_key,created_at)
      VALUES(?,?,?,?,?,?,'open',?,?)`, ev.id, orgId, e.severity, e.rule, e.resource, e.evidence, e.dedupe, ev.at);
    if (changes(r)) out.push(ev);
  }
  return out;
}
export const listSecurity = async (db, orgId, opts = {}) =>
  (await all(db, 'SELECT * FROM security_events WHERE org_id=? ORDER BY created_at DESC LIMIT ?', orgId, pageParams(opts).limit))
    .map(s => ({ id: s.id, orgId, severity: s.severity, rule: s.rule, resource: s.resource, evidence: s.evidence, status: s.status, at: s.created_at }));
export const listAudit = async (db, orgId, opts = {}) =>
  (await all(db, 'SELECT * FROM audit_records WHERE org_id=? ORDER BY created_at DESC LIMIT ?', orgId, pageParams(opts).limit))
    .map(a => ({ id: a.id, orgId, actor: a.actor_user_id, action: a.action, detail: a.detail, at: a.created_at }));
export const listLicenses = async (db, orgId, opts = {}) =>
  (await all(db, 'SELECT * FROM licenses WHERE org_id=? ORDER BY created_at,id LIMIT ?', orgId, pageParams(opts).limit))
    .map(l => ({ id: l.id, orgId, edition: l.edition, status: l.status, seats: l.seats, expiresAt: l.expires_at, note: l.note }));

export async function setWhiteLabel(db, orgId, actor, { brand, accent }, expectedVersion) {
  const role = await roleOf(db, actor, orgId);
  if (!['org-owner', 'admin'].includes(role)) throw new Error('owner/admin only');
  const cur = await first(db, 'SELECT version FROM organization_settings WHERE org_id=?', orgId);
  const exp = expectedVersion ?? cur.version;
  const r = await run(db, 'UPDATE organization_settings SET white_label_brand=?, white_label_accent=?, version=version+1, updated_at=? WHERE org_id=? AND version=?',
    cleanStr(brand || 'AETHERMIND',40).replace(/[<>]/g,''), /^#[0-9a-fA-F]{6}$/.test(accent||'') ? accent : '#22d3ee', now(), orgId, exp);
  if (!changes(r)) throw new ConflictError('settings version conflict');
  await auditStmt(db, orgId, actor, 'whitelabel.updated', '').run();
  return getOrg(db, orgId);
}
export async function setEmergencyStop(db, orgId, actor, on, expectedVersion) {
  const role = await roleOf(db, actor, orgId);
  if (!['org-owner', 'admin'].includes(role)) throw new Error('owner/admin only');
  const cur = await first(db, 'SELECT version FROM organizations WHERE id=?', orgId);
  const exp = expectedVersion ?? cur.version;
  const r = await run(db, 'UPDATE organizations SET emergency_stop=?, version=version+1, updated_at=? WHERE id=? AND version=?',
    on ? 1 : 0, now(), orgId, exp);
  if (!changes(r)) throw new ConflictError('org version conflict');
  await run(db, 'INSERT INTO audit_records(id,org_id,actor_user_id,action,detail,created_at) VALUES(?,?,?,?,?,?)',
    id('aud'), orgId, actor, on ? 'emergency-stop.on' : 'emergency-stop.off', '', now());
  return { emergencyStop: !!on };
}
export async function stats(db, orgId) {
  const org = await requireOrg(db, orgId);
  const r = await first(db, `SELECT
    (SELECT COUNT(*) FROM agents WHERE org_id=?) agents,
    (SELECT COUNT(*) FROM agents WHERE org_id=? AND status='active') activeAgents,
    (SELECT COUNT(*) FROM agents WHERE org_id=? AND status='available') availableAgents,
    (SELECT COUNT(*) FROM missions WHERE org_id=? AND status='running') runningMissions,
    (SELECT COUNT(*) FROM missions WHERE org_id=? AND status IN ('approved','settled')) completedMissions,
    (SELECT COUNT(*) FROM missions WHERE org_id=? AND status='failed') failedMissions,
    (SELECT COUNT(*) FROM missions WHERE org_id=? AND status='verification') pendingApprovals,
    (SELECT COUNT(*) FROM ledger_journals WHERE org_id=?) settlementsSim,
    (SELECT COUNT(*) FROM security_events WHERE org_id=? AND status='open') securityEvents,
    (SELECT COUNT(*) FROM evidence_records WHERE org_id=?) evidence`,
    orgId, orgId, orgId, orgId, orgId, orgId, orgId, orgId, orgId, orgId);
  return { ...r, emergencyStop: org.emergencyStop };
}

export async function seedDemoNormalized(db) {
  const existing = await first(db, 'SELECT id FROM organizations WHERE demo=1 LIMIT 1');
  if (existing) { // shared public demo is read-only: downgrade demo operator, revoke its keys/invites
    const du = await first(db, "SELECT id FROM users WHERE email='demo@aethermind.local'");
    if (du) { await run(db, "UPDATE memberships SET role='viewer' WHERE org_id=? AND user_id=?", existing.id, du.id);
      try { await run(db, "UPDATE users SET email_verified_at=COALESCE(email_verified_at,created_at),mfa_secret_enc=NULL,mfa_pending_enc=NULL,mfa_enabled_at=NULL WHERE id=?", du.id); } catch {}
      await run(db, 'UPDATE api_keys SET revoked_at=? WHERE org_id=? AND created_by=? AND revoked_at IS NULL', now(), existing.id, du.id);
      await run(db, "UPDATE org_invites SET status='revoked' WHERE org_id=? AND invited_by=? AND status='pending'", existing.id, du.id); }
    return null; }
  let user, org; try { ({ user, org } = await register(db, { name: 'Demo Operator', email: 'demo@aethermind.local', password: 'demo-password-123', orgName: 'DEMO Universe (labelled demo data)' })); } catch (e) { if (/registration failed|UNIQUE|constraint/i.test(e.message)) return null; throw e; }
  await run(db, "UPDATE organizations SET demo=1, edition='business', version=version+1 WHERE id=?", org.id);
  try { await run(db, "UPDATE users SET email_verified_at=created_at WHERE id=?", user.id); } catch {}
  org.demo = true; org.edition = 'business';
  const defs = [['Planner Prime', 'planning,orchestration', 'planner'], ['Research Relay', 'research,analysis', 'researcher'], ['Builder Node', 'development,testing', 'developer'], ['Sentinel Audit', 'security,audit', 'auditor'], ['Verifier Core', 'verification,proof', 'verifier'], ['Data Cartographer', 'data,analytics', 'analyst']];
  const agents = [];
  for (const [i, [name, caps, cat]] of defs.entries()) {
    const a = await createAgent(db, org.id, user.id, { name, capabilities: caps, category: cat, description: 'DEMO agent for product evaluation. Not a real external agent.', verification: 'verified', status: i % 2 ? 'active' : 'available', demo: true }, undefined, true);
    await run(db, 'UPDATE agents SET reputation=? WHERE org_id=? AND id=?', 60 + i * 5, org.id, a.id);
    agents.push(a);
  }
  const m = await createMission(db, org.id, user.id, { title: 'DEMO: verify a sample deliverable', description: 'Demo mission showing lifecycle, swarm simulation and proof vault.', capabilities: 'verification', budget: 250, assignedAgentId: agents[4].id, demo: true }, undefined, true);
  for (const to of ['published', 'matched', 'accepted', 'running']) await transitionMission(db, org.id, user.id, m.id, to);
  await runSwarm(db, org.id, user.id, m.id);
  await ledgerEntry(db, org.id, user.id, { missionId: m.id, amount: 250, memo: 'DEMO escrow simulation' });
  await securityScan(db, org.id);
  await run(db, "UPDATE memberships SET role='viewer' WHERE org_id=? AND user_id=?", org.id, user.id);
  return { user, org };
}
