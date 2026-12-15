import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as core from '../worker/src/core.mjs';
import * as repo from '../worker/src/db.mjs';
import { rateLimit, _resetRateLimits, csrfCheck, cleanCaps, validPassword, SEC_HEADERS } from '../worker/src/security.mjs';
import { openSqlite } from '../db/sqlite-adapter.mjs';
import worker from '../worker/src/index.mjs';

const schema = readFileSync(new URL('../db/migrations/0001_normalized_schema.sql', import.meta.url), 'utf8');
async function freshDb() { const db = openSqlite(); await repo.applyMigration(db, '0001_normalized_schema', schema); return db; }
function env(db) {
  return { aethermind_db: db, AETHERMIND_DATA_MODE: 'normalized',
    ASSETS: { fetch: async () => new Response('<html>ok</html>', { headers: { 'Content-Type': 'text/html' } }) } };
}
const req = (path, opts = {}) => new Request('https://staging.test' + path, {
  method: opts.method || 'GET',
  headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': opts.ip || '10.0.0.1', ...(opts.headers || {}) },
  body: opts.body ? JSON.stringify(opts.body) : undefined,
});

test('rate limiter: fixed window blocks then resets', () => {
  _resetRateLimits();
  for (let i = 0; i < 3; i++) assert.equal(rateLimit('k', 3, 1000, 0).ok, true);
  const blocked = rateLimit('k', 3, 1000, 100);
  assert.equal(blocked.ok, false); assert.ok(blocked.retryAfter >= 1);
  assert.equal(rateLimit('k', 3, 1000, 2000).ok, true);
});

test('password policy + generic registration error (no enumeration)', async () => {
  assert.equal(validPassword('short1'), false);
  assert.equal(validPassword('onlylettersxx'), false);
  assert.equal(validPassword('password-123'), true);
  const db = await freshDb();
  await repo.register(db, { name: 'A', email: 'a@p13.local', password: 'password-123' });
  await assert.rejects(() => repo.register(db, { name: 'A2', email: 'a@p13.local', password: 'password-456' }), /registration failed/);
  await assert.rejects(() => repo.register(db, { name: 'B', email: 'b@p13.local', password: 'weak' }), /10\+ chars/);
});

test('login: unknown email and wrong password same generic error', async () => {
  const db = await freshDb();
  await repo.register(db, { name: 'A', email: 'a@p13.local', password: 'password-123' });
  await assert.rejects(() => repo.login(db, 'ghost@p13.local', 'password-123'), /invalid credentials/);
  await assert.rejects(() => repo.login(db, 'a@p13.local', 'wrong-password-1'), /invalid credentials/);
});

test('session rotation revokes old token; revoke-all kills every session', async () => {
  const db = await freshDb();
  const { org } = await repo.register(db, { name: 'A', email: 'a@p13.local', password: 'password-123' });
  const s1 = await repo.login(db, 'a@p13.local', 'password-123');
  const s2 = await repo.rotateSession(db, s1.token);
  assert.notEqual(s1.token, s2.token);
  assert.equal(await repo.userForToken(db, s1.token), null);
  assert.ok(await repo.userForToken(db, s2.token));
  const s3 = await repo.login(db, 'a@p13.local', 'password-123');
  assert.equal(await repo.revokeAllSessions(db, s2.user.id), 2);
  assert.equal(await repo.userForToken(db, s2.token), null);
  assert.equal(await repo.userForToken(db, s3.token), null);
  assert.ok(org.id);
});

test('input validation: caps sanitized/capped, enums forced, budget/amount caps', async () => {
  assert.deepEqual(cleanCaps(['Research', 'research', '<script>', 'x'.repeat(60)]), ['research', 'x'.repeat(40)]);
  assert.equal(cleanCaps(Array.from({ length: 50 }, (_, i) => 'cap' + i)).length, 20);
  const db = await freshDb();
  const { user, org } = await repo.register(db, { name: 'A', email: 'a@p13.local', password: 'password-123' });
  const a = await repo.createAgent(db, org.id, user.id, { name: '<b>Agent</b>', capabilities: 'research,<img src=x>', status: 'hacked', verification: 'verified-by-me' });
  assert.equal(a.status, 'available'); assert.equal(a.verification, 'unverified');
  assert.deepEqual(a.capabilities, ['research']);
  await assert.rejects(() => repo.createMission(db, org.id, user.id, { title: 'M', budget: 99999999 }), /budget out of range/);
  await assert.rejects(() => repo.createMission(db, org.id, user.id, { title: 'M', budget: -5 }), /budget out of range/);
  await assert.rejects(() => repo.ledgerEntry(db, org.id, user.id, { amount: 99999999 }), /simulation cap/);
  await assert.rejects(() => repo.ledgerEntry(db, org.id, user.id, { amount: -1 }), /simulation cap/);
});

test('SQL injection attempts are inert (parameterized)', async () => {
  const db = await freshDb();
  const { user, org } = await repo.register(db, { name: "A'); DROP TABLE users;--", email: 'a@p13.local', password: 'password-123' });
  await repo.createAgent(db, org.id, user.id, { name: "x' OR '1'='1", capabilities: 'research' });
  const found = await repo.searchAgents(db, org.id, "' OR 1=1 --", '');
  assert.equal(found.length, 0);
  assert.equal((await repo.searchAgents(db, org.id, '', '')).length, 1);
  await assert.rejects(() => repo.login(db, "' OR 1=1 --", 'password-123'), /invalid credentials/);
});

test('worker: security headers on API + assets, CSP present', async () => {
  _resetRateLimits();
  const db = await freshDb();
  const api = await worker.fetch(req('/api/health'), env(db));
  assert.equal(api.status, 200);
  assert.match(api.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(api.headers.get('x-frame-options'), 'DENY');
  const page = await worker.fetch(req('/'), env(db));
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(SEC_HEADERS['X-Content-Type-Options'], 'nosniff');
});

test('worker: method allowlist, unknown route, CSRF origin, content-type', async () => {
  _resetRateLimits();
  const db = await freshDb();
  assert.equal((await worker.fetch(req('/api/login'), env(db))).status, 405);
  assert.equal((await worker.fetch(req('/api/nope'), env(db))).status, 404);
  const cross = await worker.fetch(req('/api/login', { method: 'POST', body: { email: 'a@b.co', password: 'password-123' }, headers: { Origin: 'https://evil.example' } }), env(db));
  assert.equal(cross.status, 403);
  const badCt = await worker.fetch(new Request('https://staging.test/api/login', { method: 'POST', headers: { 'Content-Type': 'text/plain', 'cf-connecting-ip': '10.0.0.2' }, body: 'x' }), env(db));
  assert.equal(badCt.status, 403);
  assert.ok(csrfCheck(req('/api/login', { method: 'POST', body: {} }), new URL('https://staging.test/api/login')) === null);
});

test('worker: auth rate limit returns 429 with Retry-After', async () => {
  _resetRateLimits();
  const db = await freshDb();
  let last;
  for (let i = 0; i < 21; i++)
    last = await worker.fetch(req('/api/login', { method: 'POST', ip: '10.9.9.9', body: { email: 'ghost@p13.local', password: 'password-123' } }), env(db));
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers.get('retry-after')) >= 1);
});

test('worker: logout + rotate endpoints, oversized body, tenant regression', async () => {
  _resetRateLimits();
  const db = await freshDb();
  const reg = await worker.fetch(req('/api/register', { method: 'POST', body: { name: 'A', email: 'a@p13.local', password: 'password-123', orgName: 'Org A' } }), env(db));
  assert.equal(reg.status, 201);
  const login = await (await worker.fetch(req('/api/login', { method: 'POST', body: { email: 'a@p13.local', password: 'password-123' } }), env(db))).json();
  const auth = { Authorization: 'Bearer ' + login.token };
  const me = await (await worker.fetch(req('/api/me', { headers: auth }), env(db))).json();
  const orgId = me.orgs[0].id;
  // cross-tenant: forged org id denied
  assert.equal((await worker.fetch(req('/api/stats?orgId=org_forged', { headers: auth }), env(db))).status, 403);
  // rotate then old token dead
  const rotated = await (await worker.fetch(req('/api/session/rotate', { method: 'POST', body: {}, headers: auth }), env(db))).json();
  assert.ok(rotated.token && rotated.token !== login.token);
  assert.equal((await worker.fetch(req('/api/me', { headers: auth }), env(db))).status, 401);
  const auth2 = { Authorization: 'Bearer ' + rotated.token };
  assert.equal((await worker.fetch(req('/api/stats?orgId=' + orgId, { headers: auth2 }), env(db))).status, 200);
  // logout revokes server-side
  await worker.fetch(req('/api/logout', { method: 'POST', body: {}, headers: auth2 }), env(db));
  assert.equal((await worker.fetch(req('/api/me', { headers: auth2 }), env(db))).status, 401);
  // oversized body
  const big = await worker.fetch(req('/api/register', { method: 'POST', ip: '10.0.0.7', body: { name: 'x'.repeat(70000), email: 'big@p13.local', password: 'password-123' } }), env(db));
  assert.equal(big.status, 413);
});

test('worker: internal errors do not leak details', async () => {
  _resetRateLimits();
  const broken = { prepare: () => { throw new Error('secret-db-detail-xyz'); }, batch: async () => { throw new Error('secret-db-detail-xyz'); } };
  const r = await worker.fetch(req('/api/health', { ip: '10.0.0.8' }), { aethermind_db: broken, AETHERMIND_DATA_MODE: 'normalized', ASSETS: env(await freshDb()).ASSETS });
  const body = await r.text();
  assert.ok(!body.includes('secret-db-detail-xyz'), body);
});

test('legacy core: session expiry + revoke + rotate', async () => {
  const store = core.emptyStore();
  await core.register(store, { name: 'A', email: 'a@p13.local', password: 'password-123' });
  const s = await core.login(store, 'a@p13.local', 'password-123');
  assert.ok(await core.userForToken(store, s.token));
  const s2 = await core.rotateSession(store, s.token);
  assert.equal(await core.userForToken(store, s.token), null);
  assert.ok(await core.userForToken(store, s2.token));
  await core.revokeSession(store, s2.token);
  assert.equal(await core.userForToken(store, s2.token), null);
});

test('emergency stop + audit trail still enforced after hardening', async () => {
  const db = await freshDb();
  const { user, org } = await repo.register(db, { name: 'A', email: 'a@p13.local', password: 'password-123' });
  await repo.login(db, 'a@p13.local', 'password-123');
  await repo.setEmergencyStop(db, org.id, user.id, true);
  await assert.rejects(() => repo.createMission(db, org.id, user.id, { title: 'M' }), /emergency stop/);
  await repo.setWhiteLabel(db, org.id, user.id, { brand: '<script>x</script>', accent: 'red;evil' });
  const after = await repo.getOrg(db, org.id);
  assert.ok(!after.whiteLabel.brand.includes('<'));
  assert.equal(after.whiteLabel.accent, '#22d3ee');
  const actions = (await repo.listAudit(db, org.id)).map(a => a.action);
  for (const a of ['org.created', 'auth.login', 'emergency-stop.on', 'whitelabel.updated']) assert.ok(actions.includes(a), 'missing audit ' + a);
});
