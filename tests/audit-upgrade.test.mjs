// Backend upgrade tests (migration 0002 APIs). Local node:sqlite D1 adapter only.
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as repo from '../worker/src/db.mjs';
import * as up from '../worker/src/upgrade.mjs';
import { SCHEMA_0002 } from '../worker/src/schema-sql.mjs';
import { _resetRateLimits } from '../worker/src/security.mjs';
import { openSqlite } from '../db/sqlite-adapter.mjs';
import worker from '../worker/src/index.mjs';

const s1 = readFileSync(new URL('../db/migrations/0001_normalized_schema.sql', import.meta.url), 'utf8');
const s2 = readFileSync(new URL('../db/migrations/0002_backend_upgrade.sql', import.meta.url), 'utf8');
const rb2 = readFileSync(new URL('../db/migrations/0002_rollback.sql', import.meta.url), 'utf8');
let ipSeq = 0;
async function setup() {
  _resetRateLimits();
  const db = openSqlite();
  const env = { aethermind_db: db, AETHERMIND_DATA_MODE: 'normalized',
    ASSETS: { fetch: async () => new Response('ok') } };
  const ip = '10.7.' + (++ipSeq) + '.1';
  async function call(path, { method = 'GET', token, body, headers } = {}) {
    const r = await worker.fetch(new Request('https://staging.test' + path, {
      method, headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': ip,
        ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(headers || {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined }), env);
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data, headers: r.headers };
  }
  async function makeUser(email, orgName) {
    const reg = await call('/api/register', { method: 'POST', body: { name: email, email, password: 'password-123', orgName } });
    assert.equal(reg.status, 201, JSON.stringify(reg.data));
    const login = await call('/api/login', { method: 'POST', body: { email, password: 'password-123' } });
    return { token: login.data.token, user: reg.data.user, org: reg.data.org };
  }
  const a = await makeUser('a@up.local', 'Org A');
  const b = await makeUser('b@up.local', 'Org B');
  const mkAgent = async (u, name) => (await call('/api/agents', { method: 'POST', token: u.token,
    body: { orgId: u.org.id, name, capabilities: 'research' } })).data.agent;
  const mkMission = async (u, title, extra = {}) => (await call('/api/missions', { method: 'POST', token: u.token,
    body: { orgId: u.org.id, title, budget: 100, ...extra } })).data.mission;
  const transition = (u, missionId, to) => call('/api/missions/transition', { method: 'POST', token: u.token,
    body: { orgId: u.org.id, missionId, to } });
  return { db, env, call, a, b, mkAgent, mkMission, transition };
}

test('migration 0002: schema-sql sync, apply, idempotent, rollback drops only new tables', async () => {
  assert.equal(SCHEMA_0002, s2);
  const db = openSqlite();
  await repo.applyMigration(db, '0001_normalized_schema', s1);
  assert.equal((await repo.applyMigration(db, '0002_backend_upgrade', s2)).applied, true);
  assert.equal((await repo.applyMigration(db, '0002_backend_upgrade', s2)).idempotentReplay, true);
  await assert.rejects(() => repo.applyMigration(db, '0002_backend_upgrade', s2 + '\n-- x'), /checksum mismatch/);
  const tables = (await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).results.map(r => r.name);
  for (const t of ['agent_permissions','mission_dependencies','mission_logs','negotiations','alliances','org_invites','usage_events','subscriptions','api_keys','user_settings'])
    assert.ok(tables.includes(t), t);
  await db.batch(repo.splitSql(rb2).map(s => db.prepare(s)));
  const left = (await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).results.map(r => r.name);
  assert.ok(!left.includes('api_keys') && left.includes('organizations') && left.includes('agents'));
});

test('agents: profile, update+version, suspend, availability, permissions, reputation, tenant isolation', async () => {
  const { call, a, b, mkAgent, mkMission, transition } = await setup();
  const ag = await mkAgent(a, 'Alpha');
  let r = await call(`/api/agents/${ag.id}?orgId=${a.org.id}`, { token: a.token });
  assert.equal(r.status, 200); assert.equal(r.data.agent.availability, 'available');
  r = await call(`/api/agents/${ag.id}?orgId=${b.org.id}`, { token: b.token });
  assert.equal(r.status, 404);
  r = await call(`/api/agents/${ag.id}`, { method: 'PATCH', token: a.token,
    body: { orgId: a.org.id, description: 'does research', price: 12.5, capabilities: 'research,analysis', expectedVersion: r.data.agent?.version ?? 1 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.agent.price, 12.5); assert.deepEqual(r.data.agent.capabilities.sort(), ['analysis', 'research']);
  const stale = await call(`/api/agents/${ag.id}`, { method: 'PATCH', token: a.token,
    body: { orgId: a.org.id, name: 'Nope', expectedVersion: 1 } });
  assert.equal(stale.status, 409);
  const bad = await call(`/api/agents/${ag.id}`, { method: 'PATCH', token: a.token,
    body: { orgId: a.org.id, status: 'hacked' } });
  assert.equal(bad.status, 400);
  r = await call(`/api/agents/${ag.id}/permissions`, { method: 'PUT', token: a.token,
    body: { orgId: a.org.id, permissions: ['missions.execute', 'evidence.write'] } });
  assert.deepEqual(r.data.permissions, ['missions.execute', 'evidence.write']);
  r = await call(`/api/agents/${ag.id}/permissions`, { method: 'PUT', token: a.token,
    body: { orgId: a.org.id, permissions: ['root.everything'] } });
  assert.equal(r.status, 400);
  r = await call(`/api/agents/${ag.id}/availability`, { method: 'POST', token: a.token,
    body: { orgId: a.org.id, availability: 'busy', note: 'on a mission' } });
  assert.equal(r.data.agent.availability, 'busy');
  r = await call(`/api/agents/${ag.id}/suspend`, { method: 'POST', token: a.token,
    body: { orgId: a.org.id, reason: 'policy review' } });
  assert.equal(r.data.agent.status, 'suspended'); assert.equal(r.data.agent.suspendedReason, 'policy review');
  r = await call(`/api/agents/${ag.id}/availability`, { method: 'POST', token: a.token,
    body: { orgId: a.org.id, availability: 'available' } });
  assert.equal(r.status, 400);
  await call(`/api/agents/${ag.id}/unsuspend`, { method: 'POST', token: a.token, body: { orgId: a.org.id } });
  const m = await mkMission(a, 'Rep mission', { assignedAgentId: ag.id });
  for (const to of ['published', 'matched', 'accepted', 'running', 'submitted', 'verification', 'approved'])
    assert.equal((await transition(a, m.id, to)).status, 200, to);
  r = await call(`/api/agents/${ag.id}/reputation?orgId=${a.org.id}`, { token: a.token });
  assert.equal(r.data.reputation.reputation, 5);
  assert.equal(r.data.reputation.byReason['mission-approved'].delta, 5);
  assert.equal(r.data.reputation.missions.successRate, 100);
});

test('missions: detail, update, named actions, retry, history, logs, dependencies + cycle + gate', async () => {
  const { call, a, mkAgent, mkMission, transition } = await setup();
  const ag = await mkAgent(a, 'Worker');
  const dep = await mkMission(a, 'Dependency');
  const m = await mkMission(a, 'Main', { assignedAgentId: ag.id });
  let r = await call(`/api/missions/${m.id}/dependencies`, { method: 'POST', token: a.token,
    body: { orgId: a.org.id, dependsOnMissionId: dep.id } });
  assert.equal(r.status, 201);
  r = await call(`/api/missions/${dep.id}/dependencies`, { method: 'POST', token: a.token,
    body: { orgId: a.org.id, dependsOnMissionId: m.id } });
  assert.equal(r.status, 400); assert.match(r.data.error, /cycle/);
  r = await call(`/api/workflows/dependencies?orgId=${a.org.id}`, { token: a.token });
  assert.equal(r.data.dependencies.length, 1); assert.equal(r.data.dependencies[0].satisfied, false);
  for (const to of ['published', 'matched', 'accepted']) await transition(a, m.id, to);
  r = await transition(a, m.id, 'running');
  assert.equal(r.status, 400); assert.match(r.data.error, /dependencies not satisfied/);
  for (const to of ['published', 'matched', 'accepted', 'running', 'submitted', 'verification', 'approved'])
    await transition(a, dep.id, to);
  assert.equal((await transition(a, m.id, 'running')).status, 200);
  r = await call(`/api/missions/${m.id}`, { method: 'PATCH', token: a.token,
    body: { orgId: a.org.id, priority: 'high', deadline: '2027-01-01T00:00:00Z' } });
  assert.equal(r.data.mission.priority, 'high');
  r = await call(`/api/missions/${m.id}/fail`, { method: 'POST', token: a.token,
    body: { orgId: a.org.id, note: 'tool error' } });
  assert.equal(r.data.mission.status, 'failed');
  r = await call(`/api/missions/${m.id}/retry`, { method: 'POST', token: a.token, body: { orgId: a.org.id } });
  assert.equal(r.data.mission.status, 'running'); assert.equal(r.data.mission.retryCount, 1);
  r = await call(`/api/missions/${m.id}/logs`, { method: 'POST', token: a.token,
    body: { orgId: a.org.id, level: 'info', message: 'checkpoint saved' } });
  assert.equal(r.status, 201);
  r = await call(`/api/missions/${m.id}?orgId=${a.org.id}`, { token: a.token });
  assert.equal(r.data.mission.dependencies[0].satisfied, true);
  assert.ok(r.data.mission.recentLogs.some(l => l.message.includes('checkpoint')));
  r = await call(`/api/missions/${m.id}/history?orgId=${a.org.id}`, { token: a.token });
  assert.ok(r.data.history.some(h => h.to === 'failed'));
  // remaining named actions on fresh missions
  const c1 = await mkMission(a, 'Cancel me');
  r = await call(`/api/missions/${c1.id}/cancel`, { method: 'POST', token: a.token, body: { orgId: a.org.id } });
  assert.equal(r.data.mission.status, 'cancelled');
  const e1 = await mkMission(a, 'Expire me'); await transition(a, e1.id, 'published');
  r = await call(`/api/missions/${e1.id}/expire`, { method: 'POST', token: a.token, body: { orgId: a.org.id } });
  assert.equal(r.data.mission.status, 'expired');
  const d1 = await mkMission(a, 'Dispute me');
  for (const to of ['published', 'matched', 'accepted', 'running', 'submitted', 'verification']) await transition(a, d1.id, to);
  r = await call(`/api/missions/${d1.id}/dispute`, { method: 'POST', token: a.token, body: { orgId: a.org.id } });
  assert.equal(r.status, 400); // reason required
  r = await call(`/api/missions/${d1.id}/dispute`, { method: 'POST', token: a.token,
    body: { orgId: a.org.id, reason: 'deliverable mismatch' } });
  assert.equal(r.data.mission.status, 'disputed'); assert.equal(r.data.mission.disputeReason, 'deliverable mismatch');
  const r1 = await mkMission(a, 'Reject me');
  for (const to of ['published', 'matched', 'accepted', 'running', 'submitted']) await transition(a, r1.id, to);
  r = await call(`/api/missions/${r1.id}/reject`, { method: 'POST', token: a.token, body: { orgId: a.org.id, note: 'low quality' } });
  assert.equal(r.data.mission.status, 'rejected');
});

test('negotiations + alliances: lifecycle, counter, idempotency, validation', async () => {
  const { call, a, b, mkAgent } = await setup();
  const x = await mkAgent(a, 'X'); const y = await mkAgent(a, 'Y');
  const foreign = await mkAgent(b, 'Foreign');
  let r = await call('/api/negotiations', { method: 'POST', token: a.token,
    headers: { 'Idempotency-Key': 'neg-1' },
    body: { orgId: a.org.id, initiatorAgentId: x.id, counterpartyAgentId: y.id, topic: 'Split research task', proposedAmount: 40 } });
  assert.equal(r.status, 201); const neg = r.data.negotiation;
  r = await call('/api/negotiations', { method: 'POST', token: a.token,
    headers: { 'Idempotency-Key': 'neg-1' },
    body: { orgId: a.org.id, initiatorAgentId: x.id, counterpartyAgentId: y.id, topic: 'dup', proposedAmount: 1 } });
  assert.equal(r.data.negotiation.id, neg.id);
  r = await call('/api/negotiations', { method: 'POST', token: a.token,
    body: { orgId: a.org.id, initiatorAgentId: x.id, counterpartyAgentId: foreign.id, topic: 'cross tenant' } });
  assert.equal(r.status, 400);
  r = await call(`/api/negotiations/${neg.id}/counter`, { method: 'POST', token: a.token,
    body: { orgId: a.org.id, proposedAmount: 35, terms: { deadlineDays: 2 } } });
  assert.equal(r.data.negotiation.status, 'countered'); assert.equal(r.data.negotiation.proposedAmount, 35);
  r = await call(`/api/negotiations/${neg.id}/accept`, { method: 'POST', token: a.token, body: { orgId: a.org.id } });
  assert.equal(r.data.negotiation.status, 'accepted');
  r = await call(`/api/negotiations/${neg.id}/reject`, { method: 'POST', token: a.token, body: { orgId: a.org.id } });
  assert.equal(r.status, 400);
  r = await call('/api/alliances', { method: 'POST', token: a.token,
    body: { orgId: a.org.id, agentAId: y.id, agentBId: x.id, name: 'Research pact' } });
  assert.equal(r.status, 201); const aly = r.data.alliance;
  r = await call('/api/alliances', { method: 'POST', token: a.token,
    body: { orgId: a.org.id, agentAId: x.id, agentBId: y.id } });
  assert.equal(r.status, 400); assert.match(r.data.error, /already exists/);
  r = await call(`/api/alliances/${aly.id}/suspend`, { method: 'POST', token: a.token, body: { orgId: a.org.id } });
  assert.equal(r.data.alliance.status, 'suspended');
  r = await call(`/api/alliances/${aly.id}/end`, { method: 'POST', token: a.token, body: { orgId: a.org.id } });
  assert.equal(r.data.alliance.status, 'ended');
  r = await call(`/api/negotiations?orgId=${a.org.id}&status=accepted`, { token: a.token });
  assert.equal(r.data.negotiations.length, 1);
});

test('evidence report download + ledger refund (partial, cap, idempotent, SIM)', async () => {
  const { call, a, mkMission, transition } = await setup();
  const m = await mkMission(a, 'Paid sim');
  for (const to of ['published','matched','accepted','running','submitted','verification','approved']) await transition(a,m.id,to);
  let r = await call('/api/ledger', { method: 'POST', token: a.token,
    body: { orgId: a.org.id, missionId: m.id, amount: 80, kind: 'settlement' } });
  assert.equal(r.status, 201); const tx = r.data.tx;
  r = await call(`/api/evidence/report?orgId=${a.org.id}`, { token: a.token });
  assert.equal(r.status, 200); assert.match(r.headers.get('content-disposition'), /attachment/);
  assert.equal(r.data.chain.ok, true);
  r = await call(`/api/evidence/report?orgId=${a.org.id}&format=text`, { token: a.token });
  assert.match(r.data, /AETHERMIND evidence report/);
  r = await call('/api/ledger/refund', { method: 'POST', token: a.token,
    headers: { 'Idempotency-Key': 'ref-1' }, body: { orgId: a.org.id, journalId: tx, amount: 30 } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.kind, 'refund-sim'); assert.equal(r.data.reversesJournalId, tx); assert.equal(r.data.total, 30);
  const refundTx = r.data.tx;
  r = await call('/api/ledger/refund', { method: 'POST', token: a.token,
    headers: { 'Idempotency-Key': 'ref-1' }, body: { orgId: a.org.id, journalId: tx, amount: 30 } });
  assert.equal(r.data.tx, refundTx); assert.equal(r.data.idempotentReplay, true);
  r = await call('/api/ledger/refund', { method: 'POST', token: a.token,
    body: { orgId: a.org.id, journalId: tx, amount: 60 } });
  assert.equal(r.status, 400); assert.match(r.data.error, /exceeds/);
  r = await call('/api/ledger/refund', { method: 'POST', token: a.token,
    body: { orgId: a.org.id, journalId: refundTx } });
  assert.equal(r.status, 400);
  r = await call(`/api/ledger/${tx}?orgId=${a.org.id}`, { token: a.token });
  assert.equal(r.data.journal.refunds.length, 1);
  r = await call(`/api/ledger?orgId=${a.org.id}`, { token: a.token });
  assert.equal(r.data.balance.balanced, true); assert.equal(r.data.simulation, true);
});

test('org members, invites, roles, settings (org + user)', async () => {
  const { call, a, b } = await setup();
  let r = await call(`/api/org/members?orgId=${a.org.id}`, { token: a.token });
  assert.equal(r.data.members.length, 1); assert.equal(r.data.members[0].role, 'org-owner');
  r = await call('/api/org/invites', { method: 'POST', token: a.token,
    body: { orgId: a.org.id, email: 'b@up.local', role: 'viewer' } });
  assert.equal(r.status, 201); const inviteToken = r.data.token;
  assert.ok(inviteToken.startsWith('ami_'));
  r = await call('/api/org/invites/accept', { method: 'POST', token: a.token, body: { token: inviteToken } });
  assert.equal(r.status, 400); // wrong email
  r = await call('/api/org/invites/accept', { method: 'POST', token: b.token, body: { token: inviteToken } });
  assert.equal(r.status, 200); assert.equal(r.data.role, 'viewer');
  r = await call('/api/org/invites/accept', { method: 'POST', token: b.token, body: { token: inviteToken } });
  assert.equal(r.status, 400); // single use
  // viewer is read-only on upgrade writes
  r = await call('/api/negotiations', { method: 'POST', token: b.token,
    body: { orgId: a.org.id, initiatorAgentId: 'x', counterpartyAgentId: 'y', topic: 'nope' } });
  assert.equal(r.status, 403); assert.match(r.data.error, /read-only/);
  r = await call(`/api/org/members/${b.user.id}`, { method: 'PATCH', token: a.token,
    body: { orgId: a.org.id, role: 'operator' } });
  assert.equal(r.data.members.find(m => m.userId === b.user.id).role, 'operator');
  r = await call(`/api/org/members/${a.user.id}`, { method: 'PATCH', token: a.token,
    body: { orgId: a.org.id, role: 'viewer' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /last org-owner/);
  r = await call(`/api/org/members/${b.user.id}`, { method: 'DELETE', token: a.token, body: { orgId: a.org.id } });
  assert.equal(r.data.removed, true);
  r = await call(`/api/settings?orgId=${a.org.id}`, { token: a.token });
  assert.deepEqual(r.data.settings, {});
  r = await call('/api/settings', { method: 'PUT', token: a.token,
    body: { orgId: a.org.id, settings: { theme: 'dark', notifications: true } } });
  assert.equal(r.data.settings.theme, 'dark');
  r = await call('/api/settings/me', { method: 'PUT', token: a.token, body: { settings: { lang: 'en' } } });
  assert.equal(r.data.settings.lang, 'en');
  r = await call('/api/org', { method: 'PATCH', token: a.token, body: { orgId: a.org.id, name: 'Org A Renamed' } });
  assert.equal(r.data.org.name, 'Org A Renamed');
});

test('usage, entitlements, license activation/expiry, subscription config (no payments)', async () => {
  const { db, call, a, mkAgent, mkMission } = await setup();
  await db.prepare("UPDATE users SET platform_role='platform-admin' WHERE id=?").bind(a.user.id).run(); // license issuance is platform-only (Phase 16)
  await mkAgent(a, 'U1'); await mkMission(a, 'U mission');
  let r = await call(`/api/usage?orgId=${a.org.id}`, { token: a.token });
  assert.equal(r.data.usage.current.agents, 1); assert.ok(r.data.usage.remaining.agents > 0);
  r = await call(`/api/entitlements?orgId=${a.org.id}`, { token: a.token });
  assert.equal(r.data.entitlements.licenseActive, true);
  assert.match(r.data.entitlements.note, /No payment/);
  r = await call('/api/licenses', { method: 'POST', token: a.token,
    body: { orgId: a.org.id, edition: 'business', expiresAt: '2027-06-01T00:00:00Z' } });
  assert.equal(r.status, 201); const code = r.data.activationCode;
  assert.equal(r.data.license.status, 'pending-activation');
  r = await call('/api/licenses/activate', { method: 'POST', token: a.token, body: { orgId: a.org.id, code: 'aml_wrong' } });
  assert.equal(r.status, 400);
  r = await call('/api/licenses/activate', { method: 'POST', token: a.token, body: { orgId: a.org.id, code } });
  assert.equal(r.data.license.status, 'active'); assert.equal(r.data.org.edition, 'business');
  r = await call('/api/licenses', { method: 'POST', token: a.token,
    body: { orgId: a.org.id, edition: 'starter', expiresAt: '2020-01-01T00:00:00Z' } });
  const expiredCode = r.data.activationCode;
  r = await call('/api/licenses/activate', { method: 'POST', token: a.token, body: { orgId: a.org.id, code: expiredCode } });
  assert.equal(r.status, 400); assert.match(r.data.error, /expired/);
  r = await call(`/api/subscription?orgId=${a.org.id}`, { token: a.token });
  assert.equal(r.data.subscription, null);
  assert.equal(r.data.plans.business.price, null);
  assert.equal(r.data.plans.business.billing, 'not-configured');
  r = await call('/api/subscription', { method: 'POST', token: a.token, body: { orgId: a.org.id, plan: 'business' } });
  assert.equal(r.data.subscription.status, 'trial');
  assert.equal(r.data.subscription.paymentStatus, 'none');
  assert.equal(r.data.subscription.provider, null);
  r = await call('/api/subscription/cancel', { method: 'POST', token: a.token, body: { orgId: a.org.id } });
  assert.equal(r.data.subscription.status, 'cancelled');
});

test('api keys: hashed, scoped, revocable, tenant-bound, cannot admin', async () => {
  const { db, call, a, b, mkAgent } = await setup();
  await mkAgent(a, 'KeyVisible');
  let r = await call('/api/api-keys', { method: 'POST', token: a.token,
    body: { orgId: a.org.id, name: 'reader', scopes: ['read'] } });
  assert.equal(r.status, 201); const secret = r.data.secret; const keyId = r.data.apiKey.id;
  const stored = await db.prepare('SELECT key_hash FROM api_keys WHERE id=?').bind(keyId).first();
  assert.notEqual(stored.key_hash, secret); assert.equal(stored.key_hash.length, 64);
  r = await call(`/api/agents?orgId=${a.org.id}`, { token: secret });
  assert.equal(r.status, 200); assert.equal(r.data.agents.length, 1);
  r = await call('/api/agents', { method: 'POST', token: secret, body: { orgId: a.org.id, name: 'Nope' } });
  assert.equal(r.status, 403); assert.match(r.data.error, /scope/);
  r = await call(`/api/agents?orgId=${b.org.id}`, { token: secret });
  assert.equal(r.status, 403);
  r = await call('/api/admin/overview', { token: secret });
  assert.equal(r.status, 403);
  r = await call('/api/api-keys', { method: 'POST', token: secret, body: { orgId: a.org.id, name: 'escalate', scopes: ['write'] } });
  assert.equal(r.status, 403);
  r = await call(`/api/api-keys/${keyId}/revoke`, { method: 'POST', token: a.token, body: { orgId: a.org.id } });
  assert.equal(r.data.revoked, true);
  r = await call(`/api/agents?orgId=${a.org.id}`, { token: secret });
  assert.equal(r.status, 401);
  r = await call(`/api/api-keys?orgId=${a.org.id}`, { token: a.token });
  assert.equal(r.data.apiKeys[0].status, 'revoked');
  assert.ok(!JSON.stringify(r.data).includes(secret));
});

test('platform admin: role-gated, suspend org/user, no self-grant', async () => {
  const { db, call, a, b } = await setup();
  let r = await call('/api/admin/overview', { token: a.token });
  assert.equal(r.status, 403);
  // registration payload cannot self-grant platform role
  r = await call('/api/register', { method: 'POST',
    body: { name: 'Eve', email: 'eve@up.local', password: 'password-123', platformRole: 'platform-admin' } });
  assert.equal(r.status, 201);
  const eve = await call('/api/login', { method: 'POST', body: { email: 'eve@up.local', password: 'password-123' } });
  r = await call('/api/admin/overview', { token: eve.data.token });
  assert.equal(r.status, 403);
  // operator grants via DB only (documented), then admin surface works
  await db.prepare("UPDATE users SET platform_role='platform-admin' WHERE id=?").bind(a.user.id).run();
  r = await call('/api/admin/overview', { token: a.token });
  assert.equal(r.status, 200); assert.ok(r.data.overview.orgs >= 2);
  assert.equal(r.data.overview.realFunds, false);
  r = await call('/api/admin/orgs', { token: a.token });
  assert.ok(r.data.orgs.some(o => o.id === b.org.id));
  r = await call(`/api/admin/orgs/${b.org.id}/suspend`, { method: 'POST', token: a.token, body: {} });
  assert.equal(r.data.status, 'suspended');
  r = await call(`/api/stats?orgId=${b.org.id}`, { token: b.token });
  assert.equal(r.status, 403); assert.match(r.data.error, /suspended/);
  await call(`/api/admin/orgs/${b.org.id}/activate`, { method: 'POST', token: a.token, body: {} });
  r = await call(`/api/admin/users/${b.user.id}/suspend`, { method: 'POST', token: a.token, body: {} });
  assert.equal(r.data.status, 'suspended');
  r = await call(`/api/me`, { token: b.token });
  assert.equal(r.status, 401); // sessions revoked
  r = await call(`/api/admin/users/${a.user.id}/suspend`, { method: 'POST', token: a.token, body: {} });
  assert.equal(r.status, 400); // cannot suspend self
});

test('search, emergency stop on new writes, legacy mode 501, audit trail', async () => {
  const { db, env, call, a, mkAgent, mkMission } = await setup();
  const x = await mkAgent(a, 'Searchable Sentinel'); const y = await mkAgent(a, 'Other');
  await mkMission(a, 'Sentinel mission');
  let r = await call(`/api/search?orgId=${a.org.id}&q=sentinel`, { token: a.token });
  assert.equal(r.status, 200);
  assert.ok(r.data.results.agents.some(ag => ag.id === x.id));
  assert.ok(r.data.results.missions.length >= 1);
  r = await call(`/api/search?orgId=${a.org.id}`, { token: a.token });
  assert.equal(r.status, 400);
  await call('/api/emergency-stop', { method: 'POST', token: a.token, body: { orgId: a.org.id, on: true } });
  r = await call('/api/negotiations', { method: 'POST', token: a.token,
    body: { orgId: a.org.id, initiatorAgentId: x.id, counterpartyAgentId: y.id, topic: 'blocked' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /emergency stop/);
  r = await call('/api/ledger/refund', { method: 'POST', token: a.token, body: { orgId: a.org.id, journalId: 'simtx_nope' } });
  assert.equal(r.status, 400);
  await call('/api/emergency-stop', { method: 'POST', token: a.token, body: { orgId: a.org.id, on: false } });
  r = await call(`/api/audit?orgId=${a.org.id}`, { token: a.token });
  assert.ok(r.data.audit.some(e => e.action === 'emergency-stop.on'));
  // legacy mode: existing routes preserved, upgrade routes 501
  const legacyEnv = { ...env, AETHERMIND_DATA_MODE: 'legacy' };
  const lr = await worker.fetch(new Request('https://staging.test/api/search?q=x', {
    headers: { 'cf-connecting-ip': '10.8.8.8' } }), legacyEnv);
  assert.equal(lr.status, 501);
  const health = await worker.fetch(new Request('https://staging.test/api/health', {
    headers: { 'cf-connecting-ip': '10.8.8.9' } }), legacyEnv);
  assert.equal(health.status, 200);
  assert.ok(db);
});
