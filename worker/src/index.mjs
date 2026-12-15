import * as core from './core.mjs';
import * as repo from './db.mjs';
import { SCHEMA_0001 } from './schema-sql.mjs';
import { SEC_HEADERS, withSecurityHeaders, checkRate, csrfCheck } from './security.mjs';

const SEC = SEC_HEADERS;
const ROUTES = { '/api/health':['GET'], '/api/register':['POST'], '/api/login':['POST'], '/api/logout':['POST'], '/api/session/rotate':['POST'], '/api/sessions/revoke-all':['POST'], '/api/me':['GET'], '/api/stats':['GET'], '/api/agents':['GET','POST'], '/api/missions':['GET','POST'], '/api/missions/transition':['POST'], '/api/swarm/run':['POST'], '/api/ledger':['GET','POST'], '/api/evidence':['GET'], '/api/security/scan':['POST'], '/api/security':['GET'], '/api/audit':['GET'], '/api/licenses':['GET'], '/api/whitelabel':['POST'], '/api/emergency-stop':['POST'] };
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...SEC, 'Content-Type': 'application/json' } });
const KINDS = ['users', 'orgs', 'memberships', 'agents', 'missions', 'workflows', 'evidence', 'ledger', 'security', 'licenses', 'audit'];

async function init(db) {
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS aethermind_entities(kind TEXT NOT NULL, id TEXT NOT NULL, org_id TEXT, doc TEXT NOT NULL, updated_at TEXT, PRIMARY KEY(kind,id))'),
    db.prepare('CREATE INDEX IF NOT EXISTS idx_aethermind_org ON aethermind_entities(kind, org_id)'),
    db.prepare('CREATE TABLE IF NOT EXISTS aethermind_meta(k TEXT PRIMARY KEY, v TEXT)'),
  ]);
}
async function loadStore(db) {
  const store = core.emptyStore();
  const { results } = await db.prepare('SELECT kind, doc FROM aethermind_entities').all();
  for (const row of results) if (KINDS.includes(row.kind)) { try { store[row.kind].push(JSON.parse(row.doc)); } catch {} }
  const meta = await db.prepare("SELECT v FROM aethermind_meta WHERE k='state'").first();
  if (meta) { try { const s = JSON.parse(meta.v); store.sessions = s.sessions || {}; store.emergencyStop = !!s.emergencyStop; } catch {} }
  if (!store.orgs.some(o => o.demo)) { await core.seedDemo(store); await saveStore(db, store); }
  return store;
}
async function saveStore(db, store) {
  const stmts = [db.prepare('DELETE FROM aethermind_entities')];
  for (const kind of KINDS) for (const item of store[kind]) {
    stmts.push(db.prepare('INSERT INTO aethermind_entities(kind,id,org_id,doc,updated_at) VALUES(?,?,?,?,?)')
      .bind(kind, item.id, item.orgId || null, JSON.stringify(item), new Date().toISOString()));
  }
  stmts.push(db.prepare("INSERT INTO aethermind_meta(k,v) VALUES('state',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
    .bind(JSON.stringify({ sessions: store.sessions, emergencyStop: store.emergencyStop })));
  // Single atomic D1 batch; staging scale only (see docs/PHASES-AND-LIMITATIONS.md).
  await db.batch(stmts);
}


// Phase 12 normalized path. Enabled only when AETHERMIND_DATA_MODE=normalized (deploy gate:
// verified D1 backup + migration rehearsal + owner approval). Default remains legacy staging.
async function handleNormalized(req, env, url, p, b) {
  const db = env.aethermind_db;
  await repo.applyMigration(db, '0001_normalized_schema', SCHEMA_0001);
  await repo.seedDemoNormalized(db);
  if (p === '/api/register' && req.method === 'POST') return json(await repo.register(db, b), 201);
  if (p === '/api/login' && req.method === 'POST') return json(await repo.login(db, b.email, b.password));
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (p === '/api/logout' && req.method === 'POST') return json({ revoked: await repo.revokeSession(db, token) });
  if (p === '/api/session/rotate' && req.method === 'POST') return json(await repo.rotateSession(db, token));
  const user = await repo.userForToken(db, token);
  if (p === '/api/sessions/revoke-all' && req.method === 'POST') { if (!user) return json({ error: 'sign in required' }, 401); return json({ revoked: await repo.revokeAllSessions(db, user.id) }); }
  if (!user) return json({ error: 'sign in required' }, 401);
  if (p === '/api/me') return json({ user, orgs: await repo.orgsForUser(db, user.id), emergencyStop: false });
  const orgId = url.searchParams.get('orgId') || b.orgId;
  if (!orgId || !(await repo.canAccess(db, user.id, orgId))) return json({ error: 'tenant access denied' }, 403);
  const org = await repo.getOrg(db, orgId);
  const idem = req.headers.get('idempotency-key') || b.idempotencyKey || undefined;
  if (p === '/api/stats') return json({ org, stats: await repo.stats(db, orgId), ledger: await repo.ledgerBalance(db, orgId), evidenceChain: await repo.verifyEvidenceChain(db, orgId) });
  if (p === '/api/agents' && req.method === 'GET') return json({ agents: await repo.searchAgents(db, orgId, url.searchParams.get('q') || '', url.searchParams.get('cap') || '') });
  if (p === '/api/agents' && req.method === 'POST') return json({ agent: await repo.createAgent(db, orgId, user.id, b, idem) }, 201);
  if (p === '/api/missions' && req.method === 'GET') return json({ missions: await repo.listMissions(db, orgId) });
  if (p === '/api/missions' && req.method === 'POST') return json({ mission: await repo.createMission(db, orgId, user.id, b, idem) }, 201);
  if (p === '/api/missions/transition' && req.method === 'POST')
    return json({ mission: await repo.transitionMission(db, orgId, user.id, b.missionId, b.to, b.note, { expectedVersion: b.expectedVersion, idempotencyKey: idem }) });
  if (p === '/api/swarm/run' && req.method === 'POST') return json({ workflow: await repo.runSwarm(db, orgId, user.id, b.missionId, idem) });
  if (p === '/api/ledger' && req.method === 'GET') return json({ ledger: await repo.listLedger(db, orgId), balance: await repo.ledgerBalance(db, orgId), simulation: true });
  if (p === '/api/ledger' && req.method === 'POST') return json(await repo.ledgerEntry(db, orgId, user.id, { ...b, idempotencyKey: idem }), 201);
  if (p === '/api/evidence') return json({ evidence: await repo.listEvidence(db, orgId), chain: await repo.verifyEvidenceChain(db, orgId) });
  if (p === '/api/security/scan' && req.method === 'POST') return json({ events: await repo.securityScan(db, orgId) });
  if (p === '/api/security') return json({ events: await repo.listSecurity(db, orgId) });
  if (p === '/api/audit') return json({ audit: await repo.listAudit(db, orgId) });
  if (p === '/api/licenses') return json({ licenses: await repo.listLicenses(db, orgId), editions: core.EDITIONS });
  if (p === '/api/whitelabel' && req.method === 'POST') return json({ org: await repo.setWhiteLabel(db, orgId, user.id, b, b.expectedVersion) });
  if (p === '/api/emergency-stop' && req.method === 'POST') return json(await repo.setEmergencyStop(db, orgId, user.id, !!b.on, b.expectedVersion));
  return json({ error: 'not found' }, 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    if (!p.startsWith('/api/')) return withSecurityHeaders(await env.ASSETS.fetch(req));
    try {
      if (!ROUTES[p]) return json({ error: 'not found' }, 404);
      if (!ROUTES[p].includes(req.method)) return json({ error: 'method not allowed' }, 405);
      const rl = checkRate(req, p);
      if (!rl.ok) { const r = json({ error: 'too many requests' }, 429); r.headers.set('Retry-After', String(rl.retryAfter)); return r; }
      const csrf = csrfCheck(req, url);
      if (csrf) return json({ error: csrf }, 403);
      const db = env.aethermind_db;
      await init(db);
      if (p === '/api/health') {
        await db.prepare('SELECT 1 AS ok').first();
        return json({ ok: true, product: 'AETHERMIND', mode: 'staging', dataMode: env.AETHERMIND_DATA_MODE === 'normalized' ? 'normalized' : 'legacy-entity', mainnet: false, realFunds: false, finance: 'simulation-only', database: 'D1', demoDataLabelled: true });
      }
      let b = {};
      if (req.method === 'POST') {
        const text = await req.text();
        if (text.length > 65536) return json({ error: 'body too large' }, 413);
        if (text.trim()) { try { b = JSON.parse(text); } catch { return json({ error: 'invalid JSON' }, 400); } }
      }
      if (env.AETHERMIND_DATA_MODE === 'normalized') return await handleNormalized(req, env, url, p, b);
      const store = await loadStore(db);
      if (p === '/api/register' && req.method === 'POST') { const r = await core.register(store, b); await saveStore(db, store); return json(r, 201); }
      if (p === '/api/login' && req.method === 'POST') { const r = await core.login(store, b.email, b.password); await saveStore(db, store); return json(r); }
      const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      if (p === '/api/logout' && req.method === 'POST') { const n = await core.revokeSession(store, token); await saveStore(db, store); return json({ revoked: n }); }
      if (p === '/api/session/rotate' && req.method === 'POST') { const r = await core.rotateSession(store, token); await saveStore(db, store); return json(r); }
      const user = await core.userForToken(store, token);
      if (p === '/api/sessions/revoke-all' && req.method === 'POST') { if (!user) return json({ error: 'sign in required' }, 401); const n = await core.revokeAllSessions(store, user.id); await saveStore(db, store); return json({ revoked: n }); }
      if (!user) return json({ error: 'sign in required' }, 401);
      const orgId = url.searchParams.get('orgId') || b.orgId;
      if (p === '/api/me') {
        const orgs = store.orgs.filter(o => core.canAccess(store, user.id, o.id));
        return json({ user: { id: user.id, name: user.name, email: user.email }, orgs, emergencyStop: false });
      }
      if (!orgId || !core.canAccess(store, user.id, orgId)) return json({ error: 'tenant access denied' }, 403);
      const org = store.orgs.find(o => o.id === orgId);
      const save = () => saveStore(db, store);
      if (p === '/api/stats') return json({ org, stats: core.stats(store, orgId), ledger: core.ledgerBalance(store, orgId), evidenceChain: core.verifyEvidenceChain(store, orgId) });
      if (p === '/api/agents' && req.method === 'GET') return json({ agents: core.searchAgents(store, orgId, url.searchParams.get('q') || '', url.searchParams.get('cap') || '') });
      if (p === '/api/agents' && req.method === 'POST') { const a = core.createAgent(store, orgId, user.id, b); await save(); return json({ agent: a }, 201); }
      if (p === '/api/missions' && req.method === 'GET') return json({ missions: core.orgMissions(store, orgId) });
      if (p === '/api/missions' && req.method === 'POST') { const m = core.createMission(store, orgId, user.id, b); await save(); return json({ mission: m }, 201); }
      if (p === '/api/missions/transition' && req.method === 'POST') { const m = await core.transitionMission(store, orgId, user.id, b.missionId, b.to, b.note); await save(); return json({ mission: m }); }
      if (p === '/api/swarm/run' && req.method === 'POST') { const wf = await core.runSwarm(store, orgId, user.id, b.missionId); await save(); return json({ workflow: wf }); }
      if (p === '/api/ledger' && req.method === 'GET') return json({ ledger: store.ledger.filter(l => l.orgId === orgId), balance: core.ledgerBalance(store, orgId), simulation: true });
      if (p === '/api/ledger' && req.method === 'POST') { const r = core.ledgerEntry(store, orgId, user.id, b); await save(); return json(r, 201); }
      if (p === '/api/evidence') return json({ evidence: store.evidence.filter(e => e.orgId === orgId).slice(-100), chain: core.verifyEvidenceChain(store, orgId) });
      if (p === '/api/security/scan' && req.method === 'POST') { const events = core.securityScan(store, orgId); await save(); return json({ events }); }
      if (p === '/api/security') return json({ events: store.security.filter(s => s.orgId === orgId).slice(-100) });
      if (p === '/api/audit') return json({ audit: store.audit.filter(a => a.orgId === orgId).slice(-100) });
      if (p === '/api/licenses') return json({ licenses: store.licenses.filter(l => l.orgId === orgId), editions: core.EDITIONS });
      if (p === '/api/whitelabel' && req.method === 'POST') { if (!['org-owner', 'admin'].includes(core.roleOf(store, user.id, orgId))) return json({ error: 'owner/admin only' }, 403); org.whiteLabel = { brand: String(b.brand || 'AETHERMIND').slice(0, 40), accent: String(b.accent || '#22d3ee').slice(0, 20) }; await save(); return json({ org }); }
      if (p === '/api/emergency-stop' && req.method === 'POST') {
        if (!['org-owner', 'admin'].includes(core.roleOf(store, user.id, orgId))) return json({ error: 'owner/admin only' }, 403);
        org.emergencyStop = !!b.on; await save(); return json({ emergencyStop: org.emergencyStop });
      }
      return json({ error: 'not found' }, 404);
    } catch (e) {
      if (e && e.code === 'CONFLICT') return json({ error: e.message }, 409);
      const known = /required|invalid|not found|denied|only|blocked|rejected|out of range|positive|limit reached|registration failed|sign in|unbalanced|one-sided|nothing to update/i;
      if (e && known.test(e.message || '')) return json({ error: e.message }, 400);
      console.error('aethermind internal error', e && e.message);
      return json({ error: 'internal error' }, 500);
    }
  },
};
