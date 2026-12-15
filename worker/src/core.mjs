// AETHERMIND Worker core: same domain rules as src/core.js, WebCrypto instead of node:crypto.
import { cleanStr, cleanCaps, enumOr, AGENT_STATUS, AGENT_VERIFICATION, validPassword, MAX_SIM_AMOUNT } from './security.mjs';
const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
export const id = p => p + '_' + hex(crypto.getRandomValues(new Uint8Array(8)));
export const now = () => new Date().toISOString();
export async function hash(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(String(s)))); }
export const PBKDF2_ITERATIONS = 600000;
async function pbkdf2(pw, saltHex, iterations = PBKDF2_ITERATIONS) {
  // Cloudflare Workers WebCrypto caps PBKDF2 at 100,000 iterations per call.
  // Chain 100k chunks (each feeding the next) to reach the full iteration
  // count. <=100k stays byte-identical to standard PBKDF2 for legacy hashes.
  const salt = Uint8Array.from(saltHex.match(/../g).map(h => parseInt(h, 16)));
  let material = String(pw), remaining = iterations, chunk = 0, out = '';
  while (remaining > 0) {
    const n = Math.min(100000, remaining);
    const chunkSalt = chunk === 0 ? salt : Uint8Array.from([...salt, chunk]);
    const k = await crypto.subtle.importKey('raw', enc.encode(material), 'PBKDF2', false, ['deriveBits']);
    out = hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: chunkSalt, iterations: n, hash: 'SHA-256' }, k, 256));
    material = String(pw) + ':' + out;
    remaining -= n; chunk++;
  }
  return out;
}
export const DUMMY_HASH = 'pbkdf2$600000$00000000000000000000000000000000$0000000000000000000000000000000000000000000000000000000000000000';
export async function hashPassword(pw, iterations = PBKDF2_ITERATIONS) { const salt = hex(crypto.getRandomValues(new Uint8Array(16))); return `pbkdf2$${iterations}$${salt}$${await pbkdf2(pw, salt, iterations)}`; }
export function passwordNeedsRehash(stored) { const n = Number(String(stored || '').split('$')[1]); return !Number.isFinite(n) || n < PBKDF2_ITERATIONS; }
function eq(a, b) { if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
export async function verifyPassword(pw, stored) {
  if (!stored || !stored.startsWith('pbkdf2$')) return false;
  const [, iterRaw, salt, h] = stored.split('$');
  const iterations = Number(iterRaw);
  if (!salt || !h || !Number.isInteger(iterations) || iterations < 1 || iterations > 2000000) return false;
  return eq(await pbkdf2(pw, salt, iterations), h);
}
export const MISSION_FLOW = { draft: ['published', 'cancelled'], published: ['matched', 'cancelled', 'expired'], matched: ['accepted', 'cancelled'], accepted: ['running', 'cancelled'], running: ['submitted', 'failed', 'suspended'], submitted: ['verification', 'rejected'], verification: ['approved', 'rejected', 'disputed'], approved: ['settled', 'disputed'], settled: [], rejected: [], disputed: ['approved', 'cancelled'], cancelled: [], expired: [], failed: ['running', 'cancelled'], suspended: ['running', 'cancelled'] };
export const EDITIONS = { starter: { agents: 5, missions: 20, seats: 1, features: ['universe', 'agents', 'missions'] }, professional: { agents: 50, missions: 500, seats: 10, features: ['universe', 'agents', 'missions', 'swarm', 'trust'] }, business: { agents: 500, missions: 5000, seats: 50, features: ['universe', 'agents', 'missions', 'swarm', 'trust', 'finance-sim', 'security'] }, enterprise: { agents: 100000, missions: 100000, seats: 1000, features: ['universe', 'agents', 'missions', 'swarm', 'trust', 'finance-sim', 'security', 'whitelabel', 'admin'] } };
export function emptyStore() { return { users: [], orgs: [], memberships: [], agents: [], missions: [], workflows: [], evidence: [], ledger: [], security: [], licenses: [], audit: [], sessions: {}, emergencyStop: false }; }
function audit(store, orgId, actor, action, detail) { store.audit.push({ id: id('aud'), orgId, actor, action, detail, at: now() }); }
export const orgAgents = (s, o) => s.agents.filter(a => a.orgId === o);
export const orgMissions = (s, o) => s.missions.filter(m => m.orgId === o);
export const stopped = (s, o) => { const org = s.orgs.find(x => x.id === o); return !!(org && org.emergencyStop); };
export const canAccess = (s, u, o) => s.memberships.some(m => m.userId === u && m.orgId === o);
export function roleOf(s, u, o) { const m = s.memberships.find(m => m.userId === u && m.orgId === o); return m ? m.role : null; }

export async function register(store, { name, email, password, orgName }) {
  if (!name || !email || !validPassword(password)) throw new Error('name, email and password (10+ chars with a letter and a number) required');
  email = String(email).toLowerCase().trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('valid email required');
  if (store.users.some(u => u.email === email)) throw new Error('registration failed'); // generic: no account enumeration
  const user = { id: id('usr'), name: cleanStr(name,120), email, passwordHash: await hashPassword(password), createdAt: now() };
  const org = { id: id('org'), name: cleanStr(orgName || (name + ' Workspace'),120), edition: 'professional', whiteLabel: { brand: 'AETHERMIND', accent: '#22d3ee' }, demo: false, emergencyStop: false, createdAt: now() };
  store.users.push(user); store.orgs.push(org);
  store.memberships.push({ id: id('mem'), userId: user.id, orgId: org.id, role: 'org-owner' });
  store.licenses.push({ id: id('lic'), orgId: org.id, edition: org.edition, status: 'trial-staging', seats: EDITIONS[org.edition].seats, expiresAt: null, note: 'Staging evaluation license. No payment taken.' });
  audit(store, org.id, user.id, 'org.created', org.name);
  return { user: { id: user.id, name: user.name, email: user.email }, org };
}
export async function login(store, email, password) {
  const u = store.users.find(x => x.email === String(email || '').toLowerCase().trim());
  // Dummy verify keeps unknown-email timing close to wrong-password timing.
  const ok = await verifyPassword(String(password || ''), u ? u.passwordHash : DUMMY_HASH);
  if (!u || !ok) throw new Error('invalid credentials');
  if (passwordNeedsRehash(u.passwordHash)) u.passwordHash = await hashPassword(String(password));
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  store.sessions[await hash(token)] = { userId: u.id, createdAt: now(), expiresAt: new Date(Date.now() + 7 * 864e5).toISOString() };
  return { token, user: { id: u.id, name: u.name, email: u.email } };
}
export async function userForToken(store, token) {
  if (!token) return null;
  const s = store.sessions[await hash(token)];
  if (!s || s.revokedAt || (s.expiresAt && s.expiresAt <= now())) return null;
  return store.users.find(u => u.id === s.userId) || null;
}
export function createAgent(store, orgId, actor, data) {
  const org = store.orgs.find(o => o.id === orgId); if (!org) throw new Error('org not found');
  if (orgAgents(store, orgId).length >= EDITIONS[org.edition].agents) throw new Error('agent limit reached for edition ' + org.edition);
  if (!data.name) throw new Error('agent name required');
  const caps = cleanCaps(data.capabilities);
  const agent = { id: id('agt'), orgId, name: cleanStr(data.name,80), owner: actor, description: cleanStr(data.description,500), capabilities: caps, category: cleanStr(data.category||'general',40), status: enumOr(data.status,AGENT_STATUS,'available'), verification: enumOr(data.verification,AGENT_VERIFICATION,'unverified'), protocols: Array.isArray(data.protocols)?data.protocols.slice(0,10).map(x=>cleanStr(x,40)):[], reputation: 0, completed: 0, failed: 0, workload: 0, lastActivity: now(), createdAt: now(), demo: !!data.demo, dna: { capabilities: caps, category: cleanStr(data.category||'general',40), risk: enumOr(data.risk,['low','standard','high'],'standard'), shadowMode: true } };
  store.agents.push(agent); audit(store, orgId, actor, 'agent.created', agent.name); return agent;
}
export function searchAgents(store, orgId, q = '', cap = '') {
  return orgAgents(store, orgId).filter(a => (!q || (a.name + ' ' + a.description + ' ' + a.capabilities.join(' ')).toLowerCase().includes(q.toLowerCase())) && (!cap || a.capabilities.includes(cap))).sort((a, b) => b.reputation - a.reputation);
}
export function createMission(store, orgId, actor, data) {
  if (stopped(store, orgId)) throw new Error('emergency stop active: new missions blocked');
  if (!data.title) throw new Error('mission title required');
  if (data.assignedAgentId && !store.agents.some(a => a.id === data.assignedAgentId && a.orgId === orgId)) throw new Error('assigned agent not found in org');
  const budget = Number(data.budget) || 0; if (!(budget >= 0 && budget <= MAX_SIM_AMOUNT)) throw new Error('budget out of range');
  const m = { id: id('mis'), orgId, title: cleanStr(data.title,120), description: cleanStr(data.description,1000), capabilities: cleanCaps(data.capabilities), budget, currency: 'SIM-USD', deadline: data.deadline ? cleanStr(data.deadline,40) : null, status: 'draft', assignedAgentId: data.assignedAgentId || null, deliverable: null, verification: null, createdBy: actor, createdAt: now(), demo: !!data.demo, history: [{ status: 'draft', at: now(), by: actor }] };
  store.missions.push(m); audit(store, orgId, actor, 'mission.created', m.title); return m;
}
export async function addEvidence(store, orgId, actor, type, payload) {
  const prev = store.evidence.filter(e => e.orgId === orgId).slice(-1)[0];
  const prevHash = prev ? prev.hash : 'GENESIS';
  const at = now();
  const body = JSON.stringify({ orgId, actor, type, payload, prevHash, at });
  const ev = { id: id('evd'), orgId, actor, type, payload, prevHash, hash: await hash(body), at };
  store.evidence.push(ev); return ev;
}
export async function transitionMission(store, orgId, actor, missionId, to, note = '') {
  const m = store.missions.find(x => x.id === missionId && x.orgId === orgId); if (!m) throw new Error('mission not found in org');
  if (stopped(store, orgId) && ['running', 'settled'].includes(to)) throw new Error('emergency stop active: execution/settlement blocked');
  if (!(MISSION_FLOW[m.status] || []).includes(to)) throw new Error(`invalid transition ${m.status} -> ${to}`);
  m.status = to; m.history.push({ status: to, at: now(), by: actor, note });
  if (to === 'approved' && m.assignedAgentId) { const a = store.agents.find(x => x.id === m.assignedAgentId && x.orgId === orgId); if (a) { a.completed++; a.reputation = Math.min(100, a.reputation + 5); a.lastActivity = now(); } }
  if (to === 'failed' && m.assignedAgentId) { const a = store.agents.find(x => x.id === m.assignedAgentId && x.orgId === orgId); if (a) { a.failed++; a.reputation = Math.max(0, a.reputation - 3); } }
  audit(store, orgId, actor, 'mission.' + to, m.title);
  await addEvidence(store, orgId, actor, 'mission-transition', { missionId, to, note });
  return m;
}
export function verifyEvidenceChain(store, orgId) {
  const list = store.evidence.filter(e => e.orgId === orgId); let prev = 'GENESIS';
  for (const e of list) { if (e.prevHash !== prev) return { ok: false, at: e.id }; prev = e.hash; }
  return { ok: true, count: list.length };
}
// Deterministic local swarm: clearly labelled simulation, no external agent/model calls.
export async function runSwarm(store, orgId, actor, missionId, idempotencyKey) {
  if (idempotencyKey) { const prev = store.workflows.find(w => w.orgId === orgId && w.missionId === missionId && w.idempotencyKey === idempotencyKey); if (prev) return prev; }
  if (stopped(store, orgId)) throw new Error('emergency stop active');
  const m = store.missions.find(x => x.id === missionId && x.orgId === orgId); if (!m) throw new Error('mission not found');
  const roles = ['planner', 'researcher', 'developer', 'auditor', 'verifier'];
  const steps = roles.map((role, i) => ({ role, status: 'done', output: `[${role}] deterministic local step ${i + 1} for "${m.title}": ${['plan drafted', 'requirements checked', 'deliverable assembled locally', 'policy scan passed', 'evidence hashed'][i]}`, at: now() }));
  const wf = { id: id('wfl'), orgId, missionId, mode: 'deterministic-local-simulation', label: 'SIMULATION - no external agent or model was called', steps, status: 'completed', idempotencyKey: idempotencyKey || null, createdBy: actor, createdAt: now() };
  store.workflows.push(wf);
  await addEvidence(store, orgId, actor, 'swarm-run', { missionId, workflowId: wf.id, mode: wf.mode });
  audit(store, orgId, actor, 'swarm.run', m.title);
  return wf;
}
// Simulation-only double-entry ledger. No real funds, no chain writes.
export function ledgerEntry(store, orgId, actor, { missionId, amount, memo, kind, idempotencyKey }) {
  if (idempotencyKey) { const prev = store.ledger.find(l => l.orgId === orgId && l.idempotencyKey === idempotencyKey); if (prev) return { tx: prev.tx, rows: store.ledger.filter(l => l.tx === prev.tx), simulation: true, idempotentReplay: true, note: 'Simulation only. No real funds moved.' }; }
  if (missionId && !store.missions.some(m => m.id === missionId && m.orgId === orgId)) throw new Error('mission not found in org');
  if (kind === 'settlement' && missionId && store.ledger.some(l => l.orgId === orgId && l.missionId === missionId && l.kind === 'settlement')) throw new Error('duplicate settlement rejected');
  if (stopped(store, orgId)) throw new Error('emergency stop active: payment authorization blocked');
  amount = Number(amount); if (!(amount > 0 && amount <= MAX_SIM_AMOUNT)) throw new Error('amount must be positive and within simulation cap'); memo = cleanStr(memo,200);
  const tx = id('simtx');
  const rows = [
    { id: id('led'), orgId, tx, account: 'escrow-sim', debit: amount, credit: 0, currency: 'SIM-USD', missionId: missionId || null, memo: memo || '', kind: kind || 'escrow-sim', idempotencyKey: idempotencyKey || null, simulation: true, at: now() },
    { id: id('led'), orgId, tx, account: 'agent-earnings-sim', debit: 0, credit: amount, currency: 'SIM-USD', missionId: missionId || null, memo: memo || '', kind: kind || 'escrow-sim', idempotencyKey: idempotencyKey || null, simulation: true, at: now() }];
  store.ledger.push(...rows); audit(store, orgId, actor, 'ledger.sim-entry', tx);
  return { tx, rows, simulation: true, note: 'Simulation only. No real funds moved.' };
}
export function ledgerBalance(store, orgId) {
  const rows = store.ledger.filter(l => l.orgId === orgId);
  const debit = rows.reduce((s, r) => s + r.debit, 0), credit = rows.reduce((s, r) => s + r.credit, 0);
  return { debit, credit, balanced: Math.abs(debit - credit) < 1e-9, entries: rows.length, currency: 'SIM-USD', simulation: true };
}
export function securityScan(store, orgId) {
  const events = [];
  for (const a of orgAgents(store, orgId)) if (a.verification !== 'verified') events.push({ id: id('sec'), orgId, severity: 'low', rule: 'agent-unverified', resource: a.id, evidence: a.name + ' is not verified', status: 'open', at: now() });
  const titles = {}; for (const m of orgMissions(store, orgId)) titles[m.title] = (titles[m.title] || 0) + 1;
  for (const [t, c] of Object.entries(titles)) if (c > 1) events.push({ id: id('sec'), orgId, severity: 'medium', rule: 'duplicate-mission-title', resource: t, evidence: c + ' missions share this title', status: 'open', at: now() });
  store.security.push(...events); return events;
}
export function stats(store, orgId) {
  const agents = orgAgents(store, orgId), missions = orgMissions(store, orgId);
  return { agents: agents.length, activeAgents: agents.filter(a => a.status === 'active').length, availableAgents: agents.filter(a => a.status === 'available').length, runningMissions: missions.filter(m => m.status === 'running').length, completedMissions: missions.filter(m => ['approved', 'settled'].includes(m.status)).length, failedMissions: missions.filter(m => m.status === 'failed').length, pendingApprovals: missions.filter(m => m.status === 'verification').length, settlementsSim: store.ledger.filter(l => l.orgId === orgId).length / 2, securityEvents: store.security.filter(s => s.orgId === orgId && s.status === 'open').length, evidence: store.evidence.filter(e => e.orgId === orgId).length, emergencyStop: stopped(store, orgId) };
}
export async function seedDemo(store) {
  if (store.orgs.some(o => o.demo)) return null;
  const { user, org } = await register(store, { name: 'Demo Operator', email: 'demo@aethermind.local', password: 'demo-password-123', orgName: 'DEMO Universe (labelled demo data)' });
  org.demo = true; org.edition = 'business';
  const defs = [['Planner Prime', 'planning,orchestration', 'planner'], ['Research Relay', 'research,analysis', 'researcher'], ['Builder Node', 'development,testing', 'developer'], ['Sentinel Audit', 'security,audit', 'auditor'], ['Verifier Core', 'verification,proof', 'verifier'], ['Data Cartographer', 'data,analytics', 'analyst']];
  const agents = defs.map(([name, caps, cat], i) => { const a = createAgent(store, org.id, user.id, { name, capabilities: caps, category: cat, description: 'DEMO agent for product evaluation. Not a real external agent.', verification: 'verified', status: i % 2 ? 'active' : 'available', demo: true }); a.reputation = 60 + i * 5; return a; });
  const m = createMission(store, org.id, user.id, { title: 'DEMO: verify a sample deliverable', description: 'Demo mission showing lifecycle, swarm simulation and proof vault.', capabilities: 'verification', budget: 250, assignedAgentId: agents[4].id, demo: true });
  for (const to of ['published', 'matched', 'accepted', 'running']) await transitionMission(store, org.id, user.id, m.id, to);
  await runSwarm(store, org.id, user.id, m.id);
  ledgerEntry(store, org.id, user.id, { missionId: m.id, amount: 250, memo: 'DEMO escrow simulation' });
  securityScan(store, org.id);
  return { user, org };
}

export async function revokeSession(store, token) {
  const s = store.sessions[await hash(token || '')];
  if (!s || s.revokedAt) return 0;
  s.revokedAt = now(); return 1;
}
export async function rotateSession(store, token) {
  const user = await userForToken(store, token);
  if (!user) throw new Error('sign in required');
  await revokeSession(store, token);
  const next = hex(crypto.getRandomValues(new Uint8Array(32)));
  store.sessions[await hash(next)] = { userId: user.id, createdAt: now(), expiresAt: new Date(Date.now() + 7 * 864e5).toISOString() };
  return { token: next, user: { id: user.id, name: user.name, email: user.email } };
}
export async function revokeAllSessions(store, userId) {
  let n = 0;
  for (const s of Object.values(store.sessions)) if (s.userId === userId && !s.revokedAt) { s.revokedAt = now(); n++; }
  return n;
}
