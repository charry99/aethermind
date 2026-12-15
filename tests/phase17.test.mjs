import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as repo from '../worker/src/db.mjs';
import * as account from '../worker/src/account.mjs';
import { hashPassword, verifyPassword, PBKDF2_ITERATIONS } from '../worker/src/core.mjs';
import { CSP } from '../worker/src/security.mjs';
import { openSqlite } from '../db/sqlite-adapter.mjs';
import { SCHEMA_0006 } from '../worker/src/schema-sql.mjs';
import worker from '../worker/src/index.mjs';
import { _resetRateLimits } from '../worker/src/security.mjs';

const sql = f => readFileSync(new URL('../db/migrations/' + f, import.meta.url), 'utf8');
const KEY = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
async function fresh(upto6 = true) {
  const db = openSqlite();
  const migs = [['0001','0001_normalized_schema.sql'],['0002','0002_backend_upgrade.sql'],['0003','0003_refund_claims.sql'],
    ['0004_scalability_jobs','0004_scalability_jobs.sql'],['0005_agent_integrations','0005_agent_integrations.sql']];
  if (upto6) migs.push(['0006_account_security','0006_account_security.sql']);
  for (const [v, f] of migs) await repo.applyMigration(db, v, sql(f));
  return db;
}
const reg = (db, n) => repo.register(db, { name: n, email: n.toLowerCase() + '@p17.local', password: 'password-123', orgName: n + ' Org' });

test('migration 0006 sync/idempotent/rollback preserves users+orgs, existing users grandfathered', async () => {
  assert.equal(SCHEMA_0006, sql('0006_account_security.sql'));
  const db = await fresh(false);
  const { user, org } = await reg(db, 'Grand17');
  await repo.applyMigration(db, '0006_account_security', sql('0006_account_security.sql'));
  assert.equal((await repo.applyMigration(db, '0006_account_security', sql('0006_account_security.sql'))).idempotentReplay, true);
  const u = await db.prepare('SELECT email_verified_at FROM users WHERE id=?').bind(user.id).first();
  assert.ok(u.email_verified_at, 'existing user grandfathered verified');
  await db.batch(repo.splitSql(sql('0006_rollback.sql')).map(s => db.prepare(s)));
  const tables = (await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).results.map(r => r.name);
  assert.ok(!tables.includes('account_tokens')); assert.ok(tables.includes('users'));
  assert.ok(await repo.getOrg(db, org.id));
});

test('PBKDF2 600k new hashes; legacy 100k verifies and rehashes on login', async () => {
  assert.equal(PBKDF2_ITERATIONS, 600000);
  const freshHash = await hashPassword('password-123');
  assert.ok(freshHash.startsWith('pbkdf2$600000$'));
  assert.ok(await verifyPassword('password-123', freshHash));
  const db = await fresh(); const { user } = await reg(db, 'Rehash17');
  const old = await hashPassword('password-123', 100000);
  await db.prepare('UPDATE users SET password_hash=? WHERE id=?').bind(old, user.id).run();
  const login = await account.loginAccount(db, 'rehash17@p17.local', 'password-123', { ip: '203.0.113.1' });
  assert.ok(login.token);
  const after = await db.prepare('SELECT password_hash FROM users WHERE id=?').bind(user.id).first();
  assert.ok(after.password_hash.startsWith('pbkdf2$600000$'), 'upgraded on login');
});

test('lockout: 5 failures lock account+pair, correct password still locked, unknown email generic', async () => {
  const db = await fresh(); await reg(db, 'Lock17');
  for (let i = 0; i < 5; i++)
    await assert.rejects(() => account.loginAccount(db, 'lock17@p17.local', 'wrong-password-1', { ip: '203.0.113.9' }), /invalid credentials/);
  await assert.rejects(() => account.loginAccount(db, 'lock17@p17.local', 'password-123', { ip: '203.0.113.9' }),
    e => e.code === 'LOCKED' && e.retryAfter > 0);
  // Different IP still locked via account scope.
  await assert.rejects(() => account.loginAccount(db, 'lock17@p17.local', 'password-123', { ip: '203.0.113.10' }),
    e => e.code === 'LOCKED');
  await assert.rejects(() => account.loginAccount(db, 'ghost@p17.local', 'password-123', { ip: '203.0.113.11' }), /invalid credentials/);
});

test('email verify + password reset: outbox labelled no-provider, injected provider token single-use, reset revokes sessions', async () => {
  const db = await fresh(); const { user } = await reg(db, 'Mail17');
  // No provider: queued_no_provider, nothing claimed sent, token not stored in outbox.
  const noProv = await account.requestEmailVerification(db, user, {});
  assert.equal(noProv.email.sent, false); assert.equal(noProv.email.status, 'queued_no_provider');
  const out = await db.prepare('SELECT * FROM email_outbox ORDER BY created_at DESC LIMIT 1').first();
  assert.equal(out.status, 'queued_no_provider'); assert.ok(!JSON.stringify(out).match(/[a-f0-9]{64}/), 'no raw token in outbox');
  // Injected provider captures token (test fixture, labelled).
  let captured;
  const provider = async ({ token }) => { captured = token; return true; };
  const sent = await account.requestEmailVerification(db, user, {}, { provider });
  assert.equal(sent.email.sent, true); assert.ok(captured);
  assert.deepEqual(await account.verifyEmail(db, captured), { ok: true, emailVerified: true });
  await assert.rejects(() => account.verifyEmail(db, captured), /invalid or expired/);
  // Reset: generic for unknown, real token single-use, sessions revoked.
  assert.match((await account.requestPasswordReset(db, 'ghost@p17.local', {}, { provider })).message, /If that account exists/);
  const login = await account.loginAccount(db, 'mail17@p17.local', 'password-123', { ip: '203.0.113.2' });
  await account.requestPasswordReset(db, 'mail17@p17.local', {}, { provider });
  await account.resetPassword(db, captured, 'new-password-456');
  await assert.rejects(() => account.resetPassword(db, captured, 'new-password-789'), /invalid or expired/);
  assert.equal(await repo.userForToken(db, login.token), null, 'old session revoked');
  assert.ok((await account.loginAccount(db, 'mail17@p17.local', 'new-password-456', { ip: '203.0.113.2' })).token);
});

test('MFA TOTP: key+password gated setup, recovery hashed, challenge login, replay rejected, recovery single-use, disable', async () => {
  const db = await fresh(); const { user } = await reg(db, 'Mfa17');
  await assert.rejects(() => account.setupMfa(db, user, 'password-123', {}), /encryption key not configured/);
  await assert.rejects(() => account.setupMfa(db, user, 'wrong-password-1', { AETHERMIND_ACCOUNT_KEY: KEY }), /invalid credentials/);
  const setup = await account.setupMfa(db, user, 'password-123', { AETHERMIND_ACCOUNT_KEY: KEY });
  assert.match(setup.otpauthUrl, /^otpauth:\/\/totp\//);
  const code = await account.totpCode(setup.secret, Math.floor(Date.now() / 30000));
  const confirmed = await account.confirmMfa(db, user, code, { AETHERMIND_ACCOUNT_KEY: KEY });
  assert.equal(confirmed.recoveryCodes.length, 8);
  const stored = await db.prepare('SELECT mfa_secret_enc FROM users WHERE id=?').bind(user.id).first();
  assert.ok(!stored.mfa_secret_enc.includes(setup.secret), 'secret encrypted at rest');
  const recRows = (await db.prepare('SELECT code_hash FROM mfa_recovery_codes WHERE user_id=?').bind(user.id).all()).results;
  assert.ok(recRows.every(r => !confirmed.recoveryCodes.join(' ').includes(r.code_hash)), 'recovery hashed');
  // Password alone no longer creates a session.
  const step1 = await account.loginAccount(db, 'mfa17@p17.local', 'password-123', { ip: '203.0.113.3' }, { AETHERMIND_ACCOUNT_KEY: KEY });
  assert.equal(step1.mfaRequired, true); assert.ok(!step1.token);
  // Replay of the enrollment code (same counter) rejected.
  await assert.rejects(() => account.verifyMfaLogin(db, step1.challenge, code, { ip: '203.0.113.3' }, { AETHERMIND_ACCOUNT_KEY: KEY }), /invalid MFA code/);
  // Recovery code works once.
  const session = await account.verifyMfaLogin(db, step1.challenge, confirmed.recoveryCodes[0], { ip: '203.0.113.3' }, { AETHERMIND_ACCOUNT_KEY: KEY });
  assert.ok(session.token);
  const step2 = await account.loginAccount(db, 'mfa17@p17.local', 'password-123', { ip: '203.0.113.3' }, { AETHERMIND_ACCOUNT_KEY: KEY });
  await assert.rejects(() => account.verifyMfaLogin(db, step2.challenge, confirmed.recoveryCodes[0], { ip: '203.0.113.3' }, { AETHERMIND_ACCOUNT_KEY: KEY }), /invalid MFA code/);
  const nextCode = await account.totpCode(setup.secret, Math.floor(Date.now() / 30000) + 1);
  assert.deepEqual(await account.disableMfa(db, user, 'password-123', nextCode, { AETHERMIND_ACCOUNT_KEY: KEY }), { mfaEnabled: false });
  assert.ok((await account.loginAccount(db, 'mfa17@p17.local', 'password-123', { ip: '203.0.113.3' })).token);
});

test('worker: HttpOnly cookie session + CSRF double-submit, bearer migration, sessions list/revoke, demo read-only', async () => {
  _resetRateLimits();
  const db = openSqlite();
  const env = { aethermind_db: db, AETHERMIND_DATA_MODE: 'normalized', AETHERMIND_ACCOUNT_KEY: KEY,
    ASSETS: { fetch: async () => new Response('x') } };
  const call = async (method, path, body, headers = {}) => {
    const r = await worker.fetch(new Request('https://x.local' + path, { method,
      headers: { 'content-type': 'application/json', origin: 'https://x.local', ...headers },
      body: body ? JSON.stringify(body) : undefined }), env);
    return { status: r.status, body: await r.json().catch(() => ({})), cookies: r.headers.getSetCookie ? r.headers.getSetCookie() : [] };
  };
  const reg1 = await call('POST', '/api/register', { name: 'W17', email: 'w17@p17.local', password: 'password-123', orgName: 'W17 Org' });
  assert.equal(reg1.status, 201, JSON.stringify(reg1.body));
  assert.equal(reg1.body.emailVerification.status, 'queued_no_provider');
  const orgId = reg1.body.org.id;
  const login = await call('POST', '/api/login', { email: 'w17@p17.local', password: 'password-123' });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const sessionCookie = login.cookies.find(c => c.startsWith('am_session='));
  const csrfCookie = login.cookies.find(c => c.startsWith('am_csrf='));
  assert.match(sessionCookie, /HttpOnly/); assert.match(sessionCookie, /Secure/); assert.match(sessionCookie, /SameSite=Lax/);
  assert.ok(csrfCookie && !/HttpOnly/.test(csrfCookie));
  const cookieHeader = login.cookies.map(c => c.split(';')[0]).join('; ');
  const csrf = decodeURIComponent(csrfCookie.split(';')[0].split('=')[1]);
  const me = await call('GET', '/api/me', null, { cookie: cookieHeader });
  assert.equal(me.status, 200); assert.equal(me.body.account.emailVerified, false);
  const noCsrf = await call('POST', '/api/agents?orgId=' + orgId, { name: 'NoCsrf' }, { cookie: cookieHeader });
  assert.equal(noCsrf.status, 403); assert.match(noCsrf.body.error, /CSRF/);
  const withCsrf = await call('POST', '/api/agents?orgId=' + orgId, { name: 'WithCsrf' }, { cookie: cookieHeader, 'x-csrf-token': csrf });
  assert.equal(withCsrf.status, 201, JSON.stringify(withCsrf.body));
  // Bearer migration path still works for API clients.
  const bearer = await call('GET', '/api/me', null, { authorization: 'Bearer ' + login.body.token });
  assert.equal(bearer.status, 200);
  const sessions = await call('GET', '/api/sessions', null, { cookie: cookieHeader });
  assert.equal(sessions.status, 200); assert.ok(sessions.body.sessions.some(s => s.current));
  const other = await call('POST', '/api/login', { email: 'w17@p17.local', password: 'password-123' });
  const sessions2 = await call('GET', '/api/sessions', null, { cookie: cookieHeader });
  const otherSession = sessions2.body.sessions.find(s => !s.current && !s.revoked);
  const revoked = await call('POST', '/api/sessions/' + otherSession.id + '/revoke', {}, { cookie: cookieHeader, 'x-csrf-token': csrf });
  assert.equal(revoked.status, 200);
  assert.equal((await call('GET', '/api/me', null, { authorization: 'Bearer ' + other.body.token })).status, 401);
  // Demo remains read-only for account changes.
  const demo = await call('POST', '/api/login', { email: 'demo@aethermind.local', password: 'demo-password-123' });
  assert.equal(demo.status, 200, JSON.stringify(demo.body));
  const demoCookies = demo.cookies.map(c => c.split(';')[0]).join('; ');
  const demoCsrf = decodeURIComponent(demo.cookies.find(c => c.startsWith('am_csrf=')).split(';')[0].split('=')[1]);
  const demoMfa = await call('POST', '/api/account/mfa/setup', { password: 'demo-password-123' }, { cookie: demoCookies, 'x-csrf-token': demoCsrf });
  assert.equal(demoMfa.status, 400); assert.match(demoMfa.body.error, /read-only/);
});

test('frontend: extracted JS/CSS, no inline handlers/scripts, no session token in localStorage, CSP script self', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const universe = readFileSync(new URL('../public/universe.js', import.meta.url), 'utf8');
  const headers = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
  for (const src of [html, app, universe]) assert.ok(!/on(click|change|input)=/.test(src), 'no inline handlers');
  assert.ok(!/<script(?![^>]+src=)/.test(html), 'no inline script blocks');
  assert.ok(!/<style/.test(html), 'no inline style block');
  assert.ok(html.includes('/app.js') && html.includes('/universe.js') && html.includes('/app.css'));
  assert.ok(!app.includes("localStorage.setItem('am_token'"), 'session token never stored');
  assert.ok(app.includes("credentials:'same-origin'") && app.includes('X-CSRF-Token'));
  assert.match(CSP, /script-src 'self'(;|$)/); assert.ok(!/script-src[^;]*unsafe/.test(CSP));
  assert.match(headers, /script-src 'self';/); assert.ok(!/script-src[^;]*unsafe/.test(headers));
});
