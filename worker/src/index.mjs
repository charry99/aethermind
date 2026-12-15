import * as core from './core.mjs';
import * as repo from './db.mjs';
import { SCHEMA_0001, SCHEMA_0002, SCHEMA_0003, SCHEMA_0004, SCHEMA_0005, SCHEMA_0006, SCHEMA_0007, SCHEMA_0008 } from './schema-sql.mjs';
import * as account from './account.mjs';
import * as emailSvc from './email.mjs';
import * as integrations from './integrations.mjs';
import * as jobs from './jobs.mjs';
import { correlationId, observe, metricsSnapshot, recordRequest, deepHealth, evaluateAlerts, runSyntheticCheck, opsDashboard, recordBackupRun, pruneObservability, structuredLog } from './observability.mjs';
import * as up from './upgrade.mjs';
import { SEC_HEADERS, withSecurityHeaders, checkRate, csrfCheck, parseCookies, sessionCookie, csrfCookie, clearAuthCookies, clientIp, timingSafeEqualStr } from './security.mjs';

const SEC = SEC_HEADERS;
const ROUTES = { '/api/health':['GET'], '/api/register':['POST'], '/api/login':['POST'], '/api/logout':['POST'], '/api/session/rotate':['POST'], '/api/sessions/revoke-all':['POST'], '/api/sessions':['GET'], '/api/account/status':['GET'], '/api/account/email/request':['POST'], '/api/account/email/verify':['POST'], '/api/account/password/request-reset':['POST'], '/api/account/password/reset':['POST'], '/api/account/mfa/setup':['POST'], '/api/account/mfa/confirm':['POST'], '/api/account/mfa/disable':['POST'], '/api/account/mfa/verify':['POST'], '/api/me':['GET'], '/api/stats':['GET'], '/api/agents':['GET','POST'], '/api/missions':['GET','POST'], '/api/missions/transition':['POST'], '/api/swarm/run':['POST'], '/api/ledger':['GET','POST'], '/api/evidence':['GET'], '/api/security/scan':['POST'], '/api/security':['GET'], '/api/audit':['GET'], '/api/licenses':['GET','POST'], '/api/whitelabel':['POST'], '/api/emergency-stop':['POST'], '/api/search':['GET'], '/api/usage':['GET'], '/api/entitlements':['GET'],
  '/api/subscription':['GET','POST'], '/api/subscription/cancel':['POST'], '/api/licenses/activate':['POST'],
  '/api/api-keys':['GET','POST'], '/api/settings':['GET','PUT','PATCH'], '/api/settings/me':['GET','PUT','PATCH'],
  '/api/org':['GET','PATCH'], '/api/org/members':['GET'], '/api/org/invites':['GET','POST'],
  '/api/org/invites/accept':['POST'], '/api/negotiations':['GET','POST'], '/api/alliances':['GET','POST'],
  '/api/evidence/report':['GET'], '/api/ledger/refund':['POST'], '/api/workflows/dependencies':['GET','POST','DELETE'],
  '/api/admin/overview':['GET'], '/api/admin/orgs':['GET'], '/api/admin/users':['GET'],
  '/api/health/live':['GET'], '/api/health/ready':['GET'], '/api/ops/metrics':['GET'], '/api/ops/dashboard':['GET'], '/api/ops/alerts':['GET'], '/api/ops/alerts/evaluate':['POST'], '/api/ops/synthetic':['POST'], '/api/ops/backup-runs':['POST'],
  '/api/jobs':['GET','POST'], '/api/jobs/claim':['POST'], '/api/jobs/recover':['POST'],
  '/api/org/export':['GET'], '/api/org/deletion-request':['POST'], '/api/org/deletion-cancel':['POST'],
  '/api/webhooks/resend':['POST'], '/api/integrations':['GET'], '/api/integrations/agents':['GET','POST'], '/api/integrations/negotiations':['GET','POST'] };
// Parameterized upgrade routes (normalized mode). Each: [regex, methods]
const PARAM_ROUTES = [
  [/^\/api\/agents\/[^/]+$/, ['GET','PATCH','PUT']],
  [/^\/api\/agents\/[^/]+\/(suspend|unsuspend|availability)$/, ['POST']],
  [/^\/api\/agents\/[^/]+\/permissions$/, ['GET','PUT','POST']],
  [/^\/api\/agents\/[^/]+\/reputation$/, ['GET']],
  [/^\/api\/missions\/[^/]+$/, ['GET','PATCH','PUT']],
  [/^\/api\/missions\/[^/]+\/(cancel|reject|dispute|expire|fail|retry)$/, ['POST']],
  [/^\/api\/missions\/[^/]+\/(history|logs)$/, ['GET','POST']],
  [/^\/api\/missions\/[^/]+\/dependencies$/, ['GET','POST','DELETE']],
  [/^\/api\/negotiations\/[^/]+$/, ['GET']],
  [/^\/api\/negotiations\/[^/]+\/(accept|reject|counter|expire|cancel)$/, ['POST']],
  [/^\/api\/alliances\/[^/]+$/, ['GET']],
  [/^\/api\/alliances\/[^/]+\/(suspend|activate|end)$/, ['POST']],
  [/^\/api\/ledger\/[^/]+$/, ['GET']],
  [/^\/api\/org\/members\/[^/]+$/, ['PATCH','PUT','DELETE']],
  [/^\/api\/org\/invites\/[^/]+\/revoke$/, ['POST']],
  [/^\/api\/api-keys\/[^/]+(\/revoke)?$/, ['POST','DELETE']],
  [/^\/api\/admin\/(orgs|users)\/[^/]+\/(suspend|activate)$/, ['POST']],
  [/^\/api\/licenses$/, ['GET','POST']],
  [/^\/api\/jobs\/[^/]+$/, ['GET']],
  [/^\/api\/jobs\/[^/]+\/(heartbeat|complete|fail|cancel)$/, ['POST']],
  [/^\/api\/integrations\/agents\/[^/]+$/, ['GET']],
  [/^\/api\/integrations\/agents\/[^/]+\/(discover|verify|revoke|webhook-callback)$/, ['POST']],
  [/^\/api\/integrations\/negotiations\/[^/]+$/, ['GET']],
  [/^\/api\/integrations\/negotiations\/[^/]+\/(transition|execute)$/, ['POST']],
  [/^\/api\/sessions\/[^/]+\/revoke$/, ['POST']],
];
const paramRoute = p => PARAM_ROUTES.find(([re]) => re.test(p));
const isUpgradeRoute = p => !!paramRoute(p) || ['/api/search','/api/usage','/api/entitlements','/api/subscription','/api/subscription/cancel','/api/licenses/activate','/api/api-keys','/api/settings','/api/settings/me','/api/org','/api/org/members','/api/org/invites','/api/org/invites/accept','/api/negotiations','/api/alliances','/api/evidence/report','/api/ledger/refund','/api/workflows/dependencies','/api/jobs','/api/jobs/claim','/api/jobs/recover','/api/org/export','/api/org/deletion-request','/api/org/deletion-cancel','/api/ops/metrics','/api/integrations','/api/integrations/agents','/api/integrations/negotiations'].includes(p) || p.startsWith('/api/integrations/') || p.startsWith('/api/admin/');
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...SEC, 'Content-Type': 'application/json' } });
const withCookies = (resp, cookies) => { for (const c of cookies) resp.headers.append('Set-Cookie', c); return resp; };
const authCookies = r => r && r.token ? [sessionCookie(r.token), csrfCookie(r.csrfToken || '')] : [];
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


// Phase 12 normalized path + backend upgrade (migration 0002). Enabled only when
// AETHERMIND_DATA_MODE=normalized. Default legacy mode keeps existing routes unchanged;
// upgrade routes return 501 there (documented in docs/AUDIT-INITIAL.md).
async function dispatchUpgrade(req, db, url, p, b, user, orgId, role, idem, env = {}) {
  const seg = p.split('/').filter(Boolean); // ['api', ...]
  const write = req.method !== 'GET';
  const needWrite = () => { if (write && !up.WRITE_ROLES.includes(role)) throw new Error('insufficient role: read-only role cannot write'); };
  const needAdmin = () => { if (user.apiKey || !up.ADMIN_ROLES.includes(role)) throw new Error('owner/admin only'); };
  const notFound = what => json({ error: what + ' not found in org' }, 404);
  // Agents
  if (seg[1] === 'agents' && seg[2]) {
    const agentId = decodeURIComponent(seg[2]);
    if (!seg[3] && req.method === 'GET') { const a = await up.agentProfile(db, orgId, agentId); return a ? json({ agent: a }) : notFound('agent'); }
    needWrite();
    if (!seg[3] && write) return json({ agent: await up.updateAgentProfile(db, orgId, user.id, agentId, b) });
    if (seg[3] === 'suspend') return json({ agent: await up.setAgentSuspended(db, orgId, user.id, agentId, true, b.reason) });
    if (seg[3] === 'unsuspend') return json({ agent: await up.setAgentSuspended(db, orgId, user.id, agentId, false) });
    if (seg[3] === 'availability') return json({ agent: await up.setAgentAvailability(db, orgId, user.id, agentId, b) });
    if (seg[3] === 'permissions' && req.method === 'GET') {
      const a = await up.agentProfile(db, orgId, agentId); return a ? json({ agentId, permissions: a.permissions, available: up.AGENT_PERMISSIONS }) : notFound('agent');
    }
    if (seg[3] === 'permissions') { needAdmin(); return json(await up.setAgentPermissions(db, orgId, user.id, agentId, b.permissions)); }
    if (seg[3] === 'reputation') { const r = await up.reputationBreakdown(db, orgId, agentId); return r ? json({ reputation: r }) : notFound('agent'); }
  }
  // Missions
  if (seg[1] === 'missions' && seg[2] && seg[2] !== 'transition') {
    const missionId = decodeURIComponent(seg[2]);
    if (!seg[3] && req.method === 'GET') { const m = await up.missionDetail(db, orgId, missionId); return m ? json({ mission: m }) : notFound('mission'); }
    if (seg[3] === 'history' && req.method === 'GET') { const h = await up.missionHistory(db, orgId, missionId); return h ? json({ history: h }) : notFound('mission'); }
    if (seg[3] === 'logs' && req.method === 'GET') {
      if (!(await repo.getMission(db, orgId, missionId))) return notFound('mission');
      return json({ logs: await up.missionLogs(db, orgId, missionId, Number(url.searchParams.get('limit')) || 100) });
    }
    if (seg[3] === 'dependencies' && req.method === 'GET') return json({ dependencies: await up.listDependencies(db, orgId, missionId) });
    needWrite();
    if (!seg[3] && write) return json({ mission: await up.updateMission(db, orgId, user.id, missionId, b) });
    if (['cancel', 'reject', 'dispute', 'expire', 'fail', 'retry'].includes(seg[3]))
      return json({ mission: await up.missionAction(db, orgId, user.id, missionId, seg[3], b, idem) });
    if (seg[3] === 'logs') return json({ log: await up.addMissionLog(db, orgId, user.id, missionId, b.level, b.message) }, 201);
    if (seg[3] === 'dependencies' && req.method === 'POST')
      return json({ dependency: await up.addDependency(db, orgId, user.id, missionId, b.dependsOnMissionId) }, 201);
    if (seg[3] === 'dependencies' && req.method === 'DELETE')
      return json(await up.removeDependency(db, orgId, user.id, missionId, b.dependsOnMissionId || url.searchParams.get('dependsOnMissionId')));
  }
  if (p === '/api/workflows/dependencies') {
    if (req.method === 'GET') return json({ dependencies: await up.listDependencies(db, orgId, url.searchParams.get('missionId') || undefined) });
    needWrite();
    if (req.method === 'POST') return json({ dependency: await up.addDependency(db, orgId, user.id, b.missionId, b.dependsOnMissionId) }, 201);
    if (req.method === 'DELETE') return json(await up.removeDependency(db, orgId, user.id, b.missionId, b.dependsOnMissionId));
  }
  // Negotiations / alliances
  if (seg[1] === 'negotiations') {
    if (!seg[2] && req.method === 'GET') return json({ negotiations: await up.listNegotiations(db, orgId, url.searchParams.get('status') || undefined) });
    needWrite();
    if (!seg[2]) return json({ negotiation: await up.createNegotiation(db, orgId, user.id, b, idem) }, 201);
    if (!seg[3]) { const n = await up.getNegotiation(db, orgId, seg[2]); return n ? json({ negotiation: n }) : notFound('negotiation'); }
    return json({ negotiation: await up.negotiationAction(db, orgId, user.id, seg[2], seg[3], b) });
  }
  if (seg[1] === 'alliances') {
    if (!seg[2] && req.method === 'GET') return json({ alliances: await up.listAlliances(db, orgId, url.searchParams.get('status') || undefined) });
    needWrite();
    if (!seg[2]) return json({ alliance: await up.createAlliance(db, orgId, user.id, b, idem) }, 201);
    if (!seg[3]) { const a = await up.getAlliance(db, orgId, seg[2]); return a ? json({ alliance: a }) : notFound('alliance'); }
    return json({ alliance: await up.allianceAction(db, orgId, user.id, seg[2], seg[3], b) });
  }
  // Evidence report (download)
  if (p === '/api/evidence/report') {
    const report = await up.evidenceReport(db, orgId);
    if ((url.searchParams.get('format') || 'json') === 'text') {
      return new Response(up.evidenceReportText(report), { status: 200, headers: { ...SEC,
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': 'attachment; filename="aethermind-evidence-report.txt"' } });
    }
    const r = json(report);
    r.headers.set('Content-Disposition', 'attachment; filename="aethermind-evidence-report.json"');
    return r;
  }
  // Ledger refund / journal detail
  if (p === '/api/ledger/refund') { needWrite(); return json(await up.ledgerRefund(db, orgId, user.id, b, idem), 201); }
  if (seg[1] === 'ledger' && seg[2]) { const j = await up.journalDetail(db, orgId, decodeURIComponent(seg[2])); return j ? json({ journal: j }) : notFound('journal'); }
  // Org members / invites / org
  if (p === '/api/org' && req.method === 'GET') return json(await up.getOrgSettings(db, orgId));
  if (p === '/api/org' && write) { needAdmin(); return json(await up.updateOrgSettings(db, orgId, user.id, { orgName: b.name, settings: b.settings || {}, expectedVersion: b.expectedVersion })); }
  if (p === '/api/org/members') return json({ members: await up.listMembers(db, orgId), roles: up.ORG_ROLES });
  if (seg[1] === 'org' && seg[2] === 'members' && seg[3]) {
    needAdmin();
    if (req.method === 'DELETE') return json(await up.removeMember(db, orgId, user.id, decodeURIComponent(seg[3])));
    return json({ members: await up.setMemberRole(db, orgId, user.id, decodeURIComponent(seg[3]), b.role) });
  }
  if (p === '/api/org/invites' && req.method === 'GET') { needAdmin(); return json({ invites: await up.listInvites(db, orgId) }); }
  if (p === '/api/org/invites' && write) { needAdmin(); return json(await up.createInvite(db, orgId, user.id, b, idem), 201); }
  if (seg[1] === 'org' && seg[2] === 'invites' && seg[4] === 'revoke') { needAdmin(); return json({ invite: await up.revokeInvite(db, orgId, user.id, seg[3]) }); }
  // Usage / entitlements / licenses / subscription
  if (p === '/api/usage') return json({ usage: await up.usageReport(db, orgId) });
  if (p === '/api/entitlements') return json({ entitlements: await up.entitlements(db, orgId) });
  if (p === '/api/licenses' && req.method === 'GET') return json({ licenses: await up.listLicensesFull(db, orgId), editions: core.EDITIONS });
  if (p === '/api/licenses' && write) { needAdmin(); if(!(await up.isPlatformAdmin(db,user.id))) throw new Error('license issuance is platform-admin only; org admins may only activate externally issued codes'); return json(await up.createLicense(db, orgId, user.id, b), 201); }
  if (p === '/api/licenses/activate') { needAdmin(); return json(await up.activateLicense(db, orgId, user.id, b.code || b.activationCode)); }
  if (p === '/api/subscription' && req.method === 'GET') return json(await up.getSubscription(db, orgId));
  if (p === '/api/subscription' && write) { needAdmin(); return json(await up.setSubscription(db, orgId, user.id, b)); }
  if (p === '/api/subscription/cancel') { needAdmin(); return json(await up.cancelSubscription(db, orgId, user.id, b)); }
  // API keys / settings / search
  if (p === '/api/api-keys' && req.method === 'GET') { needAdmin(); return json({ apiKeys: await up.listApiKeys(db, orgId), scopes: up.API_SCOPES }); }
  if (p === '/api/api-keys' && write) { needAdmin(); return json(await up.createApiKey(db, orgId, user.id, b, idem), 201); }
  if (seg[1] === 'api-keys' && seg[2]) { needAdmin(); return json(await up.revokeApiKey(db, orgId, user.id, seg[2])); }
  if (p === '/api/settings' && req.method === 'GET') return json(await up.getOrgSettings(db, orgId));
  if (p === '/api/settings' && write) { needAdmin(); return json(await up.updateOrgSettings(db, orgId, user.id, b)); }
  if (p === '/api/jobs' && req.method === 'GET')
    return json(await jobs.listJobs(db, orgId, { limit: url.searchParams.get('limit'), offset: url.searchParams.get('offset'), status: url.searchParams.get('status') }));
  if (p === '/api/jobs' && write) { needWrite(); const r = await jobs.enqueueJob(db, orgId, user.id, b, idem); return json(r, r.idempotentReplay ? 200 : 201); }
  if (p === '/api/jobs/claim') { needWrite(); return json(await jobs.claimJob(db, orgId, b.workerId, b)); }
  if (p === '/api/jobs/recover') { needAdmin(); return json(await jobs.recoverJobs(db, orgId)); }
  if (seg[1] === 'jobs' && seg[2]) {
    if (!seg[3] && req.method === 'GET') { const j = await jobs.getJob(db, orgId, decodeURIComponent(seg[2])); return j ? json({ job: j }) : notFound('job'); }
    needWrite();
    if (seg[3] === 'heartbeat') return json(await jobs.heartbeatJob(db, orgId, decodeURIComponent(seg[2]), b));
    if (seg[3] === 'complete') return json(await jobs.completeJob(db, orgId, user.id, decodeURIComponent(seg[2]), b));
    if (seg[3] === 'fail') return json(await jobs.failJob(db, orgId, user.id, decodeURIComponent(seg[2]), b));
    if (seg[3] === 'cancel') return json(await jobs.cancelJob(db, orgId, user.id, decodeURIComponent(seg[2])));
  }
  if (p === '/api/org/export') { needAdmin(); const r = json(await up.exportOrg(db, orgId, user.id));
    r.headers.set('Content-Disposition', 'attachment; filename="aethermind-org-export.json"'); return r; }
  if (p === '/api/org/deletion-request') return json(await up.requestOrgDeletion(db, orgId, user.id, b.confirmName));
  if (p === '/api/org/deletion-cancel') return json(await up.cancelOrgDeletion(db, orgId, user.id));
  if (p === '/api/integrations') return json(await integrations.integrationDashboard(db, orgId));
  if (seg[1] === 'integrations' && seg[2] === 'agents') {
    if (!seg[3] && req.method === 'GET') return json(await integrations.listExternalAgents(db, orgId, { limit: url.searchParams.get('limit'), offset: url.searchParams.get('offset') }));
    needAdmin();
    if (!seg[3]) return json(await integrations.registerExternalAgent(db, orgId, user.id, b), 201);
    const xid = decodeURIComponent(seg[3]);
    if (!seg[4]) { const a = await integrations.getExternalAgent(db, orgId, xid); return a ? json({ agent: a }) : notFound('external agent'); }
    if (seg[4] === 'discover') return json(await integrations.discoverExternalAgent(db, orgId, user.id, xid));
    if (seg[4] === 'verify') return json(await integrations.verifyExternalAgent(db, orgId, user.id, xid));
    if (seg[4] === 'revoke') return json(await integrations.revokeExternalAgent(db, orgId, user.id, xid));
    if (seg[4] === 'webhook-callback') return json(await integrations.acceptWebhookCallback(db, orgId, xid, JSON.stringify(b.payload || {}), b.envelope || {}, env));
  }
  if (seg[1] === 'integrations' && seg[2] === 'negotiations') {
    if (!seg[3] && req.method === 'GET') return json(await integrations.listNegotiations(db, orgId, { limit: url.searchParams.get('limit'), offset: url.searchParams.get('offset') }));
    needWrite();
    if (!seg[3]) { const r = await integrations.createNegotiation(db, orgId, user.id, b, idem); return json(r, r.idempotentReplay ? 200 : 201); }
    const nid = decodeURIComponent(seg[3]);
    if (!seg[4]) { const n = await integrations.getNegotiation(db, orgId, nid); return n ? json({ negotiation: n }) : notFound('negotiation'); }
    if (seg[4] === 'transition') return json(await integrations.transitionNegotiation(db, orgId, user.id, nid, String(b.to || ''), b));
    if (seg[4] === 'execute') return json(await integrations.executeNegotiation(db, orgId, user.id, nid, env));
  }
  if (p === '/api/search') {
    const types = (url.searchParams.get('types') || '').split(',').map(s => s.trim()).filter(Boolean);
    return json({ results: await up.search(db, orgId, url.searchParams.get('q') || '', types.length ? types : undefined) });
  }
  return null;
}

const _initDone = new WeakSet();
async function ensureMigrations(db) {
  if (_initDone.has(db)) return;
  await repo.applyMigration(db, '0001_normalized_schema', SCHEMA_0001);
  await repo.applyMigration(db, '0002_backend_upgrade', SCHEMA_0002);
  await repo.applyMigration(db, '0003_refund_claims', SCHEMA_0003);
  await repo.applyMigration(db, '0004_scalability_jobs', SCHEMA_0004);
  await repo.applyMigration(db, '0005_agent_integrations', SCHEMA_0005);
  await repo.applyMigration(db, '0006_account_security', SCHEMA_0006);
  await repo.applyMigration(db, '0007_email_delivery', SCHEMA_0007);
  await repo.applyMigration(db, '0008_observability', SCHEMA_0008);
  await repo.seedDemoNormalized(db);
  _initDone.add(db);
}
async function handleNormalized(req, env, url, p, b) {
  const db = env.aethermind_db;
  await ensureMigrations(db);
  const meta = { ip: clientIp(req), userAgent: req.headers.get('user-agent') || '' };
  if (p === '/api/register' && req.method === 'POST') {
    const r = await repo.register(db, b);
    let email = null;
    try { email = (await account.requestEmailVerification(db, r.user, env)).email; } catch { email = { sent: false, status: 'unavailable' }; }
    return json({ ...r, emailVerification: email }, 201);
  }
  if (p === '/api/login' && req.method === 'POST') {
    const r = await account.loginAccount(db, b.email, b.password, meta, env);
    return r.mfaRequired ? json(r) : withCookies(json(r), authCookies(r));
  }
  if (p === '/api/account/mfa/verify' && req.method === 'POST') {
    const r = await account.verifyMfaLogin(db, b.challenge, b.code, meta, env);
    return withCookies(json(r), authCookies(r));
  }
  if (p === '/api/account/email/verify' && req.method === 'POST') return json(await account.verifyEmail(db, b.token));
  if (p === '/api/account/password/request-reset' && req.method === 'POST') return json(await account.requestPasswordReset(db, b.email, env));
  if (p === '/api/account/password/reset' && req.method === 'POST')
    return withCookies(json(await account.resetPassword(db, b.token, b.password)), clearAuthCookies());
  const cookies = parseCookies(req);
  const cookieToken = cookies.am_session || '';
  const bearerToken = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const token = cookieToken || bearerToken;
  const cookieAuth = !!cookieToken;
  const apiKeyUser = !cookieAuth && token.startsWith('amk_') ? await up.userForApiKey(db, token) : null;
  if (cookieAuth && req.method !== 'GET' && req.method !== 'HEAD') {
    const sess = await account.sessionForToken(db, token);
    const presented = req.headers.get('x-csrf-token') || '';
    if (!sess || !sess.csrf_hash || !timingSafeEqualStr(await core.hash(presented), sess.csrf_hash))
      return json({ error: 'CSRF token required for cookie-authenticated writes' }, 403);
  }
  if (p === '/api/logout' && req.method === 'POST')
    return withCookies(json({ revoked: apiKeyUser ? 0 : await repo.revokeSession(db, token) }), clearAuthCookies());
  if (p === '/api/session/rotate' && req.method === 'POST') {
    if (apiKeyUser) return json({ error: 'api keys cannot rotate sessions' }, 403);
    const current = await repo.userForToken(db, token);
    if (!current) return json({ error: 'sign in required' }, 401);
    await repo.revokeSession(db, token);
    const r = await account.createSession(db, current, meta, 'rotated');
    return withCookies(json(r), authCookies(r));
  }
  const user = apiKeyUser || await repo.userForToken(db, token);
  if (p === '/api/sessions/revoke-all' && req.method === 'POST') {
    if (!user || user.apiKey) return json({ error: 'sign in required' }, 401);
    if (user.email==='demo@aethermind.local') return json({ error: 'demo account is read-only' }, 403);
    return withCookies(json({ revoked: await repo.revokeAllSessions(db, user.id) }), clearAuthCookies());
  }
  if (!user) return json({ error: 'sign in required' }, 401);
  if (p === '/api/sessions' && req.method === 'GET') {
    if (user.apiKey) return json({ error: 'api keys have no sessions' }, 403);
    return json({ sessions: await account.listSessions(db, user.id, token) });
  }
  const sessRevoke = p.match(/^\/api\/sessions\/([^/]+)\/revoke$/);
  if (sessRevoke && req.method === 'POST') {
    if (user.apiKey) return json({ error: 'api keys have no sessions' }, 403);
    return json(await account.revokeSessionById(db, user, decodeURIComponent(sessRevoke[1])));
  }
  if (p.startsWith('/api/account/')) {
    if (user.apiKey) return json({ error: 'api keys cannot manage account security' }, 403);
    if (p === '/api/account/status') return json(await account.mfaStatus(db, user.id, env));
    if (p === '/api/account/email/request') return json(await account.requestEmailVerification(db, user, env));
    if (p === '/api/account/mfa/setup') return json(await account.setupMfa(db, user, b.password, env));
    if (p === '/api/account/mfa/confirm') return json(await account.confirmMfa(db, user, b.code, env));
    if (p === '/api/account/mfa/disable') return json(await account.disableMfa(db, user, b.password, b.code, env));
    return json({ error: 'not found' }, 404);
  }
  if (p === '/api/me') return json({ user: { id: user.id, name: user.name, email: user.email, apiKey: !!user.apiKey },
    orgs: user.apiKey ? [await repo.getOrg(db, user.apiKeyOrgId)].filter(Boolean) : await repo.orgsForUser(db, user.id),
    account: user.apiKey ? null : await account.mfaStatus(db, user.id, env).catch(() => null),
    platformAdmin: user.apiKey ? false : await up.isPlatformAdmin(db, user.id), emergencyStop: false });
  // Non-tenant upgrade routes (session auth only, never API keys).
  if (p === '/api/org/invites/accept' && req.method === 'POST') {
    if (user.apiKey) return json({ error: 'api keys cannot accept invites' }, 403);
    if (user.email==='demo@aethermind.local') return json({ error: 'demo account is read-only' }, 403);
    return json(await up.acceptInvite(db, user, b.token));
  }
  if (p === '/api/settings/me') {
    if (user.apiKey) return json({ error: 'api keys have no user settings' }, 403);
    if (req.method!=='GET' && user.email==='demo@aethermind.local') return json({ error: 'demo account is read-only' }, 403);
    return req.method === 'GET' ? json(await up.getUserSettings(db, user.id))
      : json(await up.updateUserSettings(db, user.id, b));
  }
  if (p.startsWith('/api/ops/')) {
    if (user.apiKey || !(await up.isPlatformAdmin(db, user.id))) return json({ error: 'platform admin only' }, 403);
    if (p === '/api/ops/metrics') return json({ metrics: metricsSnapshot() });
    if (p === '/api/ops/dashboard') return json({ dashboard: await opsDashboard(db, env) });
    if (p === '/api/ops/alerts') { const d = await opsDashboard(db, env);
      return json({ alerts: d.alerts || [], rules: d.alertRules || [], providers: d.providers }); }
    if (p === '/api/ops/alerts/evaluate') return json(await evaluateAlerts(db, env));
    if (p === '/api/ops/synthetic') return json(await runSyntheticCheck(db, env));
    if (p === '/api/ops/backup-runs') return json({ backupRun: await recordBackupRun(db, b) }, 201);
    return json({ error: 'not found' }, 404);
  }
  if (p.startsWith('/api/admin/')) {
    if (user.apiKey || !(await up.isPlatformAdmin(db, user.id)))
      return json({ error: 'platform admin only' }, 403);
    const seg = p.split('/').filter(Boolean);
    if (p === '/api/admin/overview') return json({ overview: await up.adminOverview(db) });
    if (p === '/api/admin/orgs') return json({ orgs: await up.adminOrgs(db) });
    if (p === '/api/admin/users') return json({ users: await up.adminUsers(db) });
    if (seg[2] === 'orgs') return json(await up.adminSetOrgStatus(db, user.id, seg[3], seg[4] === 'suspend' ? 'suspended' : 'active'));
    if (seg[2] === 'users') return json(await up.adminSetUserStatus(db, user.id, seg[3], seg[4] === 'suspend' ? 'suspended' : 'active'));
    return json({ error: 'not found' }, 404);
  }
  const orgId = url.searchParams.get('orgId') || b.orgId || (user.apiKey ? user.apiKeyOrgId : undefined);
  if (user.apiKey && orgId !== user.apiKeyOrgId) return json({ error: 'tenant access denied' }, 403);
  if (user.apiKey) {
    const need = req.method === 'GET' ? 'read' : 'write';
    if (!user.scopes.includes(need)) return json({ error: 'api key scope denied: requires ' + need }, 403);
    if (['/api/api-keys', '/api/org/invites', '/api/org/members', '/api/subscription', '/api/licenses', '/api/settings', '/api/org', '/api/whitelabel', '/api/emergency-stop', '/api/org/export', '/api/org/deletion-request', '/api/org/deletion-cancel', '/api/ops', '/api/integrations'].some(x => p === x || p.startsWith(x + '/')))
      return json({ error: 'api keys cannot access admin surfaces' }, 403);
  }
  const role = orgId ? await repo.roleOf(db, user.id, orgId) : null;
  if (!orgId || !role) return json({ error: 'tenant access denied' }, 403);
  const org = await repo.getOrg(db, orgId);
  if (org && org.status === 'suspended') return json({ error: 'organization suspended by platform admin' }, 403);
  const idem = req.headers.get('idempotency-key') || b.idempotencyKey || undefined;
  if (req.method !== 'GET' && !up.WRITE_ROLES.includes(role))
    return json({ error: 'insufficient role: read-only role cannot write' }, 403);
  const upgraded = await dispatchUpgrade(req, db, url, p, b, user, orgId, role, idem, env);
  if (upgraded) return upgraded;
  if (p === '/api/stats') return json({ org, stats: await repo.stats(db, orgId), ledger: await repo.ledgerBalance(db, orgId), evidenceChain: await repo.verifyEvidenceChain(db, orgId) });
  if (p === '/api/agents' && req.method === 'GET') return json({ agents: await repo.searchAgents(db, orgId, url.searchParams.get('q') || '', url.searchParams.get('cap') || '', { limit: url.searchParams.get('limit'), offset: url.searchParams.get('offset') }) });
  if (p === '/api/agents' && req.method === 'POST') return json({ agent: await repo.createAgent(db, orgId, user.id, b, idem) }, 201);
  if (p === '/api/missions' && req.method === 'GET') return json({ missions: await repo.listMissions(db, orgId, { limit: url.searchParams.get('limit'), offset: url.searchParams.get('offset'), status: url.searchParams.get('status') }) });
  if (p === '/api/missions' && req.method === 'POST') return json({ mission: await repo.createMission(db, orgId, user.id, b, idem) }, 201);
  if (p === '/api/missions/transition' && req.method === 'POST')
    return json({ mission: await repo.transitionMission(db, orgId, user.id, b.missionId, b.to, b.note, { expectedVersion: b.expectedVersion, idempotencyKey: idem }) });
  if (p === '/api/swarm/run' && req.method === 'POST') return json({ workflow: await repo.runSwarm(db, orgId, user.id, b.missionId, idem) });
  if (p === '/api/ledger' && req.method === 'GET') return json({ ledger: await repo.listLedger(db, orgId, { limit: url.searchParams.get('limit'), offset: url.searchParams.get('offset') }), balance: await repo.ledgerBalance(db, orgId), simulation: true });
  if (p === '/api/ledger' && req.method === 'POST') return json(await repo.ledgerEntry(db, orgId, user.id, { ...b, idempotencyKey: idem }), 201);
  if (p === '/api/evidence') return json({ evidence: await repo.listEvidence(db, orgId, { limit: url.searchParams.get('limit'), offset: url.searchParams.get('offset') }), chain: await repo.verifyEvidenceChain(db, orgId) });
  if (p === '/api/security/scan' && req.method === 'POST') return json({ events: await repo.securityScan(db, orgId) });
  if (p === '/api/security') return json({ events: await repo.listSecurity(db, orgId, { limit: url.searchParams.get('limit') }) });
  if (p === '/api/audit') return json({ audit: await repo.listAudit(db, orgId, { limit: url.searchParams.get('limit') }) });
  if (p === '/api/whitelabel' && req.method === 'POST') return json({ org: await repo.setWhiteLabel(db, orgId, user.id, b, b.expectedVersion) });
  if (p === '/api/emergency-stop' && req.method === 'POST') return json(await repo.setEmergencyStop(db, orgId, user.id, !!b.on, b.expectedVersion));
  return json({ error: 'not found' }, 404);
}
export default {
  // Phase 18: cron-driven outbox retry. No-op truthful summary when no provider
  // is configured; never claims a send that did not happen.
  async scheduled(event, env, ctx) {
    if (env.AETHERMIND_DATA_MODE !== 'normalized') return;
    const db = env.aethermind_db;
    await ensureMigrations(db);
    const summary = await emailSvc.processEmailOutbox(db, env, { limit: 20 });
    const synthetic = await runSyntheticCheck(db, env);
    const alerts = await evaluateAlerts(db, env);
    const prune = await pruneObservability(db, env);
    structuredLog('info', 'cron.tick', { email: summary, synthetic: synthetic.health,
      firingAlerts: alerts.firing.length, pruned: prune.pruned });
  },
  async fetch(req, env, ctx) {
    const started = Date.now();
    const requestId = correlationId(req);
    const url = new URL(req.url);
    let p = url.pathname;
    if (p.startsWith('/api/v1/')) p = '/api/' + p.slice(8);
    else if (/^\/api\/v\d+\//.test(p)) {
      const r = json({ error: 'unsupported API version; use /api/v1/' }, 404);
      r.headers.set('X-Request-Id', requestId); return r;
    }
    const finish = async (resp) => { resp.headers.set('X-Request-Id', requestId);
      resp.headers.set('X-API-Version', '1');
      resp.headers.set('Server-Timing', 'app;dur=' + (Date.now() - started));
      const rec = { requestId, method: req.method, path: p, status: resp.status, durationMs: Date.now() - started };
      observe(rec);
      if (p.startsWith('/api/') && env.AETHERMIND_DATA_MODE === 'normalized' && env.aethermind_db) {
        const persist = recordRequest(env.aethermind_db, rec).catch(() => {});
        if (ctx && ctx.waitUntil) ctx.waitUntil(persist); else await persist;
      }
      return resp; };
    try { return await finish(await this._handle(req, env, url, p)); }
    catch (e) { structuredLog('error', 'http.unhandled', { requestId, method: req.method, path: p, errorName: e?.name || 'Error' });
      return await finish(json({ error: 'internal error' }, 500)); }
  },
  async _handle(req, env, url, p) {
    if (!p.startsWith('/api/')) return withSecurityHeaders(await env.ASSETS.fetch(req));
    try {
      const allowed = ROUTES[p] || (paramRoute(p) || [])[1];
      if (!allowed) return json({ error: 'not found' }, 404);
      if (!allowed.includes(req.method)) return json({ error: 'method not allowed' }, 405);
      const rl = checkRate(req, p);
      if (!rl.ok) { const r = json({ error: 'too many requests' }, 429); r.headers.set('Retry-After', String(rl.retryAfter)); return r; }
      const csrf = p === '/api/webhooks/resend' ? null : csrfCheck(req, url);
      if (csrf) return json({ error: csrf }, 403);
      const db = env.aethermind_db;
      await init(db);
      if (p === '/api/health/live') return json({ ok: true, live: true, product: 'AETHERMIND', apiVersion: 1 });
      if (p === '/api/health' || p === '/api/health/ready') {
        const base = { product: 'AETHERMIND', mode: 'staging', apiVersion: 1,
          dataMode: env.AETHERMIND_DATA_MODE === 'normalized' ? 'normalized' : 'legacy-entity',
          mainnet: false, realFunds: false, finance: 'simulation-only', database: 'D1', demoDataLabelled: true };
        if (env.AETHERMIND_DATA_MODE !== 'normalized') {
          await db.prepare('SELECT 1 AS ok').first();
          return json({ ok: true, ready: true, ...base });
        }
        await ensureMigrations(db);
        const health = await deepHealth(db, env);
        return json({ ok: health.ready, ready: health.ready, status: health.status,
          checkedAt: health.checkedAt, checks: health.checks, providers: health.providers, ...base },
          health.ready ? 200 : 503);
      }
      if (p === '/api/webhooks/resend' && req.method === 'POST') {
        // Public provider webhook: Svix signature over the RAW body is the auth.
        // No session, no CSRF cookie check; origin header is absent from Resend.
        if (env.AETHERMIND_DATA_MODE !== 'normalized') return json({ error: 'email webhook requires normalized data mode' }, 501);
        const raw = await req.text();
        if (raw.length > 65536) return json({ error: 'body too large' }, 413);
        await ensureMigrations(db);
        try {
          const r = await emailSvc.handleResendWebhook(db, raw, {
            'svix-id': req.headers.get('svix-id') || '', 'svix-timestamp': req.headers.get('svix-timestamp') || '',
            'svix-signature': req.headers.get('svix-signature') || '' }, env);
          return json(r);
        } catch (e) {
          if (e.code === 'WEBHOOK_NOT_CONFIGURED') return json({ error: 'email webhook not configured' }, 501);
          if (e.code === 'BAD_SIGNATURE') return json({ error: 'invalid webhook signature' }, 401);
          if (e.code === 'BAD_BODY') return json({ error: 'invalid webhook body' }, 400);
          throw e;
        }
      }
      let b = {};
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const text = await req.text();
        if (text.length > 65536) return json({ error: 'body too large' }, 413);
        if (text.trim()) { try { b = JSON.parse(text); } catch { return json({ error: 'invalid JSON' }, 400); } if(!b||typeof b!=='object'||Array.isArray(b)) return json({ error: 'invalid body' }, 400); }
      }
      if (env.AETHERMIND_DATA_MODE === 'normalized') return await handleNormalized(req, env, url, p, b);
      if (isUpgradeRoute(p)) return json({ error: 'this API requires normalized data mode (AETHERMIND_DATA_MODE=normalized)' }, 501);
      // Legacy entity-store mode is read-only: whole-store rewrite loses concurrent writes.
      if (req.method !== 'GET' && p !== '/api/login') return json({ error: 'legacy data mode is read-only; enable normalized mode for writes' }, 501);
      const store = await loadStore(db);
      if (p === '/api/register' && req.method === 'POST') { const r = await core.register(store, b); await saveStore(db, store); return json(r, 201); }
      if (p === '/api/login' && req.method === 'POST') { const r = await core.login(store, b.email, b.password); await saveStore(db, store); return withCookies(json(r), [sessionCookie(r.token)]); }
      const token = parseCookies(req).am_session || (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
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
      if (req.method !== 'GET' && !['org-owner','admin','operator','developer'].includes(core.roleOf(store, user.id, orgId))) return json({ error: 'insufficient role: read-only role cannot write' }, 403);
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
      if (e && e.code === 'LOCKED') { const r = json({ error: e.message }, 429); r.headers.set('Retry-After', String(e.retryAfter || 900)); return r; }
      const known = /required|invalid|not found|denied|only|blocked|rejected|out of range|positive|limit reached|registration failed|sign in|unbalanced|one-sided|nothing to update|insufficient|cycle|already exists|exceeds|expired|suspended|cannot|unknown|must be|too large|not satisfied|duplicate|different email|invite|read-only|terminal|only failed|must not|fixture|MFA|verification token|reset token|already enabled|setup not started|backup kind|sha256 invalid|rows invalid|ops schema/i;
      if (e && known.test(e.message || '')) return json({ error: e.message }, 400);
      structuredLog('error', 'http.internal', { path: p, method: req.method, errorName: e?.name || 'Error' });
      return json({ error: 'internal error' }, 500);
    }
  },
};
