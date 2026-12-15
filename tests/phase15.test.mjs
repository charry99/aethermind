import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as repo from '../worker/src/db.mjs';
import * as ix from '../worker/src/integrations.mjs';
import { openSqlite } from '../db/sqlite-adapter.mjs';
import { SCHEMA_0005 } from '../worker/src/schema-sql.mjs';
import worker from '../worker/src/index.mjs';
import { _resetRateLimits } from '../worker/src/security.mjs';

const sql = f => readFileSync(new URL('../db/migrations/' + f, import.meta.url), 'utf8');
async function fresh() {
  const db = openSqlite();
  for (const [v, f] of [['0001','0001_normalized_schema.sql'],['0002','0002_backend_upgrade.sql'],['0003','0003_refund_claims.sql'],['0004_scalability_jobs','0004_scalability_jobs.sql'],['0005_agent_integrations','0005_agent_integrations.sql']])
    await repo.applyMigration(db, v, sql(f));
  return db;
}
const reg = (db, n) => repo.register(db, { name: n, email: n.toLowerCase() + '@p15.local', password: 'password-123', orgName: n + ' Org' });
const publicResolver = async () => ['93.184.216.34'];
const a2aCard = (challenge) => ({ name: 'Fixture Agent', description: 'local test fixture', version: '1.0.0',
  supportedInterfaces: [{ url: 'https://agent.example.com/a2a', protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
  capabilities: { streaming: false }, defaultInputModes: ['text/plain'], defaultOutputModes: ['text/plain'],
  skills: [{ id: 'research', name: 'Research', description: 'research tasks', tags: ['research'] }],
  ...(challenge ? { aethermindChallenge: challenge } : {}) });
const jsonResp = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

test('migration 0005 idempotent, schema sync, rollback preserves orgs', async () => {
  assert.equal(SCHEMA_0005, sql('0005_agent_integrations.sql'));
  const db = await fresh();
  assert.equal((await repo.applyMigration(db, '0005_agent_integrations', sql('0005_agent_integrations.sql'))).idempotentReplay, true);
  const { org } = await reg(db, 'Mig15');
  await db.batch(repo.splitSql(sql('0005_rollback.sql')).map(s => db.prepare(s)));
  const tables = (await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).results.map(r => r.name);
  assert.ok(!tables.includes('external_agents')); assert.ok(tables.includes('organizations'));
  assert.ok(await repo.getOrg(db, org.id));
});

test('SSRF: private/local/metadata/http/credential URLs blocked, DNS rebinding blocked', async () => {
  for (const u of ['http://agent.example.com/', 'https://127.0.0.1/', 'https://10.0.0.5/', 'https://169.254.169.254/latest/meta-data/',
    'https://[::1]/', 'https://localhost/', 'https://svc.internal/', 'https://user:pass@agent.example.com/', 'https://agent.example.com:22/'])
    assert.throws(() => ix.validateEndpoint(u), /blocked|https|credentials|port/, u);
  assert.ok(ix.validateEndpoint('https://agent.example.com/a2a'));
  await assert.rejects(() => ix.assertPublicDestination(new URL('https://agent.example.com/'), async () => ['127.0.0.1']), /rebinding/);
  await assert.rejects(() => ix.secureFetch('https://agent.example.com/', { resolver: async () => ['192.168.1.1'], fetchImpl: async () => jsonResp({}) }), /rebinding/);
  await assert.rejects(() => ix.secureFetch('https://agent.example.com/', { resolver: publicResolver,
    fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/' } }) }), /redirect refused/);
});

test('discovery parsers: A2A/MCP/OpenAPI/webhook valid + malformed rejected', () => {
  const a = ix.parseDiscovery('a2a', a2aCard());
  assert.equal(a.protocolVersion, '1.0'); assert.equal(a.capabilities[0].name, 'research');
  assert.throws(() => ix.parseDiscovery('a2a', { name: 'x' }), /missing required/);
  const m = ix.parseDiscovery('mcp', { result: { protocolVersion: '2026-07-28', serverInfo: { name: 'srv', version: '2' }, tools: [{ name: 'search' }] } });
  assert.equal(m.capabilities[0].name, 'search');
  assert.throws(() => ix.parseDiscovery('mcp', { result: { protocolVersion: '1999-01-01' } }), /unsupported MCP/);
  const o = ix.parseDiscovery('openapi', { openapi: '3.1.0', info: { title: 'API', version: '1' }, paths: { '/run': {} } });
  assert.equal(o.protocolVersion, '3.1');
  assert.throws(() => ix.parseDiscovery('openapi', { openapi: '2.0', info: { title: 'x' }, paths: {} }), /unsupported OpenAPI/);
  assert.equal(ix.parseDiscovery('webhook', { aethermindWebhook: '1.0', name: 'Hook' }).protocolVersion, '1.0');
  assert.throws(() => ix.validateCapabilities([{ name: 'bad name!' }]), /invalid capability/);
});

test('register: duplicate, raw secret, bad credentialRef rejected; secret never returned', async () => {
  const db = await fresh(); const { user, org } = await reg(db, 'Reg15');
  const base = { name: 'Fixture', protocol: 'a2a', protocolVersion: '1.0', endpointUrl: 'https://agent.example.com/a2a', fixture: true };
  await assert.rejects(() => ix.registerExternalAgent(db, org.id, user.id, { ...base, secret: 'x' }), /raw credentials/);
  await assert.rejects(() => ix.registerExternalAgent(db, org.id, user.id, { ...base, authType: 'bearer', credentialRef: 'MY_SECRET' }), /credentialRef/);
  const { agent, verificationChallenge } = await ix.registerExternalAgent(db, org.id, user.id,
    { ...base, fixture:false, authType: 'hmac', credentialRef: 'INTEGRATION_SECRET_'+org.id.toUpperCase().replace(/[^A-Z0-9]/g,'')+'_FIXTURE', capabilities: [{ name: 'research' }] });
  assert.equal(agent.identityStatus, 'unverified'); assert.equal(agent.credentialConfigured, true);
  assert.ok(!JSON.stringify(agent).includes('INTEGRATION_SECRET_'), 'credential ref name not exposed');
  assert.equal(agent.fixture,false); await assert.rejects(()=>ix.registerExternalAgent(db,org.id,user.id,{...base,endpointUrl:'https://fx2.example.com/a2a',externalId:'fx2',authType:'bearer',credentialRef:'INTEGRATION_SECRET_'+org.id.toUpperCase().replace(/[^A-Z0-9]/g,'')+'_X'}),/fixture agents must not carry/);
  await assert.rejects(() => ix.registerExternalAgent(db, org.id, user.id, base), /duplicate/);
  // identity verification via discovery challenge (fixture fetch)
  const fetchImpl = async () => jsonResp(a2aCard(verificationChallenge));
  const v = await ix.verifyExternalAgent(db, org.id, user.id, agent.id, { resolver: publicResolver, fetchImpl });
  assert.equal(v.agent.identityStatus, 'verified');
  const bad = await ix.registerExternalAgent(db, org.id, user.id, { ...base, endpointUrl: 'https://other.example.com/a2a', externalId: 'other' });
  await assert.rejects(() => ix.verifyExternalAgent(db, org.id, user.id, bad.agent.id,
    { resolver: publicResolver, fetchImpl: async () => jsonResp(a2aCard('wrong')) }), /not proven|origin does not match/);
  assert.equal((await ix.getExternalAgent(db, org.id, bad.agent.id)).identityStatus, 'unverified');
});

test('negotiation lifecycle, duplicate accept, execute fixture, reputation only verified', async () => {
  const db = await fresh(); const { user, org } = await reg(db, 'Neg15');
  const { agent } = await ix.registerExternalAgent(db, org.id, user.id,
    { name: 'Fixture', protocol: 'a2a', endpointUrl: 'https://agent.example.com/a2a', fixture: true, capabilities: [{ name: 'research' }] });
  await assert.rejects(() => ix.createNegotiation(db, org.id, user.id, { externalAgentId: agent.id, taskType: 'nope' }), /not in external agent capabilities/);
  const { negotiation } = await ix.createNegotiation(db, org.id, user.id, { externalAgentId: agent.id, taskType: 'research', input: { q: 'x' } }, 'idem-1');
  const replay = await ix.createNegotiation(db, org.id, user.id, { externalAgentId: agent.id, taskType: 'research', input: { q: 'x' } }, 'idem-1');
  assert.equal(replay.negotiation.id, negotiation.id); assert.equal(replay.idempotentReplay, true);
  await assert.rejects(() => ix.transitionNegotiation(db, org.id, user.id, negotiation.id, 'EXECUTING'), /invalid negotiation transition/);
  await ix.transitionNegotiation(db, org.id, user.id, negotiation.id, 'PROPOSED');
  const accepts = await Promise.allSettled([1, 2].map(() => ix.transitionNegotiation(db, org.id, user.id, negotiation.id, 'ACCEPTED')));
  assert.equal(accepts.filter(a => a.status === 'fulfilled').length, 1, 'duplicate acceptance: one winner');
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    assert.equal(body.method, 'SendMessage'); assert.equal(opts.headers['a2a-version'], '1.0');
    return jsonResp({ jsonrpc: '2.0', id: body.id, result: { task: { id: 't1', status: { state: 'TASK_STATE_COMPLETED' } } } });
  };
  const exec = await ix.executeNegotiation(db, org.id, user.id, negotiation.id, {}, { resolver: publicResolver, fetchImpl });
  assert.equal(exec.negotiation.status, 'SUBMITTED'); assert.equal(exec.fixture, true);
  await assert.rejects(() => ix.executeNegotiation(db, org.id, user.id, negotiation.id, {}, { resolver: publicResolver, fetchImpl }), /invalid negotiation transition/);
  await ix.transitionNegotiation(db, org.id, user.id, negotiation.id, 'REVIEWED');
  await assert.rejects(() => ix.transitionNegotiation(db, org.id, user.id, negotiation.id, 'COMPLETED'), /verifiedOutcome/);
  const done = await ix.transitionNegotiation(db, org.id, user.id, negotiation.id, 'COMPLETED', { verifiedOutcome: true });
  assert.equal(done.negotiation.status, 'COMPLETED');
  const after = await ix.getExternalAgent(db, org.id, agent.id);
  assert.equal(after.completed, 1); assert.equal(after.reputation, 2);
  const chain = await repo.verifyEvidenceChain(db, org.id); assert.equal(chain.ok, true);
});

test('emergency stop + unverified + cross-tenant + malformed response + TLS failure', async () => {
  const db = await fresh(); const a = await reg(db, 'Stop15'); const b = await reg(db, 'Other15');
  const { agent } = await ix.registerExternalAgent(db, a.org.id, a.user.id,
    { name: 'Real', protocol: 'webhook', endpointUrl: 'https://hook.example.com/run', capabilities: [{ name: 'research' }] });
  assert.equal(await ix.getExternalAgent(db, b.org.id, agent.id), null, 'cross-tenant invisible');
  await assert.rejects(() => ix.createNegotiation(db, b.org.id, b.user.id, { externalAgentId: agent.id, taskType: 'research' }), /not found/);
  const { negotiation } = await ix.createNegotiation(db, a.org.id, a.user.id, { externalAgentId: agent.id, taskType: 'research' });
  await ix.transitionNegotiation(db, a.org.id, a.user.id, negotiation.id, 'PROPOSED');
  await ix.transitionNegotiation(db, a.org.id, a.user.id, negotiation.id, 'ACCEPTED');
  await assert.rejects(() => ix.executeNegotiation(db, a.org.id, a.user.id, negotiation.id, {},
    { resolver: publicResolver, fetchImpl: async () => jsonResp({}) }), /unverified/);
  // fixture agent + emergency stop
  const fx = await ix.registerExternalAgent(db, a.org.id, a.user.id,
    { name: 'Fx', protocol: 'webhook', endpointUrl: 'https://fx.example.com/run', fixture: true, capabilities: [{ name: 'research' }] });
  const n2 = (await ix.createNegotiation(db, a.org.id, a.user.id, { externalAgentId: fx.agent.id, taskType: 'research' })).negotiation;
  await ix.transitionNegotiation(db, a.org.id, a.user.id, n2.id, 'PROPOSED');
  await repo.setEmergencyStop(db, a.org.id, a.user.id, true);
  await assert.rejects(() => ix.transitionNegotiation(db, a.org.id, a.user.id, n2.id, 'ACCEPTED'), /emergency stop/);
  await repo.setEmergencyStop(db, a.org.id, a.user.id, false);
  await ix.transitionNegotiation(db, a.org.id, a.user.id, n2.id, 'ACCEPTED');
  await assert.rejects(() => ix.executeNegotiation(db, a.org.id, a.user.id, n2.id, {},
    { resolver: publicResolver, fetchImpl: async () => { throw new Error('certificate expired'); } }), /network\/TLS/);
  assert.equal((await ix.getNegotiation(db, a.org.id, n2.id)).status, 'FAILED');
  // malformed JSON response
  const n3 = (await ix.createNegotiation(db, a.org.id, a.user.id, { externalAgentId: fx.agent.id, taskType: 'research' })).negotiation;
  await ix.transitionNegotiation(db, a.org.id, a.user.id, n3.id, 'PROPOSED');
  await ix.transitionNegotiation(db, a.org.id, a.user.id, n3.id, 'ACCEPTED');
  await assert.rejects(() => ix.executeNegotiation(db, a.org.id, a.user.id, n3.id, {},
    { resolver: publicResolver, fetchImpl: async () => new Response('not json', { status: 200 }) }), /not valid JSON/);
  // timeout
  await assert.rejects(() => ix.secureFetch('https://agent.example.com/', { resolver: publicResolver, timeoutMs: 50,
    fetchImpl: (u, o) => new Promise((_, rej) => o.signal.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); })) }), /timed out/);
});

test('signed webhook envelope: verify, tamper, expiry, replay nonce', async () => {
  const db = await fresh(); const { user, org } = await reg(db, 'Hook15');
  const { agent } = await ix.registerExternalAgent(db, org.id, user.id,
    { name: 'Hook', protocol: 'webhook', endpointUrl: 'https://hook.example.com/run', authType: 'hmac', credentialRef: 'INTEGRATION_SECRET_'+org.id.toUpperCase().replace(/[^A-Z0-9]/g,'')+'_HOOK' });
  const env = { ['INTEGRATION_SECRET_'+org.id.toUpperCase().replace(/[^A-Z0-9]/g,'')+'_HOOK']: 'test-secret-value' };
  const body = JSON.stringify({ type: 'done' });
  const envelope = await ix.signEnvelope('test-secret-value', body);
  assert.deepEqual(await ix.acceptWebhookCallback(db, org.id, agent.id, body, envelope, env), { accepted: true });
  await assert.rejects(() => ix.acceptWebhookCallback(db, org.id, agent.id, body, envelope, env), /replayed/);
  const env2 = await ix.signEnvelope('test-secret-value', body);
  await assert.rejects(() => ix.acceptWebhookCallback(db, org.id, agent.id, body + 'x', env2, env), /invalid signature/);
  const old = await ix.signEnvelope('test-secret-value', body, { timestamp: Math.floor(Date.now() / 1000) - 3600 });
  await assert.rejects(() => ix.acceptWebhookCallback(db, org.id, agent.id, body, old, env), /replay protection/);
  assert.ok(!(await ix.integrationDashboard(db, org.id)).agents.some(x => JSON.stringify(x).includes('test-secret-value')));
});

test('worker API: integrations register/list/dashboard, tenant + role gates', async () => {
  _resetRateLimits();
  const db = openSqlite();
  const env = { aethermind_db: db, AETHERMIND_DATA_MODE: 'normalized', ASSETS: { fetch: async () => new Response('x') } };
  const call = async (method, path, body, token) => {
    const r = await worker.fetch(new Request('https://x.local' + path, { method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined }), env);
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const reg1 = await call('POST', '/api/register', { name: 'W15', email: 'w15@p15.local', password: 'password-123', orgName: 'W15 Org' });
  assert.equal(reg1.status, 201);
  const orgId = reg1.body.org.id;
  const login = await call('POST', '/api/login', { email: 'w15@p15.local', password: 'password-123' });
  const token = login.body.token; assert.ok(token, JSON.stringify(login.body));
  const created = await call('POST', '/api/integrations/agents?orgId=' + orgId,
    { name: 'Fixture', protocol: 'mcp', protocolVersion: '2026-07-28', endpointUrl: 'https://mcp.example.com/mcp', fixture: true }, token);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.agent.identityStatus, 'unverified');
  const dash = await call('GET', '/api/integrations?orgId=' + orgId, null, token);
  assert.equal(dash.status, 200); assert.equal(dash.body.agents.length, 1);
  const noAuth = await call('GET', '/api/integrations?orgId=' + orgId);
  assert.equal(noAuth.status, 401);
  const bad = await call('POST', '/api/integrations/agents?orgId=' + orgId,
    { name: 'Bad', protocol: 'a2a', endpointUrl: 'https://127.0.0.1/' }, token);
  assert.equal(bad.status, 400);
});
