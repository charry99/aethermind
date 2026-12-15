import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import * as repo from '../worker/src/db.mjs';
import * as account from '../worker/src/account.mjs';
import * as emailSvc from '../worker/src/email.mjs';
import { openSqlite } from '../db/sqlite-adapter.mjs';
import { SCHEMA_0007 } from '../worker/src/schema-sql.mjs';
import worker from '../worker/src/index.mjs';
import { _resetRateLimits } from '../worker/src/security.mjs';

const sql = f => readFileSync(new URL('../db/migrations/' + f, import.meta.url), 'utf8');
const KEY = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const ENV = { AETHERMIND_ACCOUNT_KEY: KEY, APP_BASE_URL: 'https://aethermind-staging.alexagent690.workers.dev' };
async function fresh(upto7 = true) {
  const db = openSqlite();
  const migs = [['0001','0001_normalized_schema.sql'],['0002','0002_backend_upgrade.sql'],['0003','0003_refund_claims.sql'],
    ['0004_scalability_jobs','0004_scalability_jobs.sql'],['0005_agent_integrations','0005_agent_integrations.sql'],
    ['0006_account_security','0006_account_security.sql']];
  if (upto7) migs.push(['0007_email_delivery','0007_email_delivery.sql']);
  for (const [v, f] of migs) await repo.applyMigration(db, v, sql(f));
  return db;
}
const reg = (db, n) => repo.register(db, { name: n, email: n.toLowerCase() + '@p18.local', password: 'password-123', orgName: n + ' Org' });
const outbox = async db => (await db.prepare('SELECT * FROM email_outbox ORDER BY created_at DESC, rowid DESC').all()).results;

test('migration 0007 sync/idempotent/rollback preserves users, orgs and Phase 17 outbox rows truthfully', async () => {
  assert.equal(SCHEMA_0007, sql('0007_email_delivery.sql'));
  const db = await fresh(false);
  const { user, org } = await reg(db, 'Mig18');
  await account.requestEmailVerification(db, user, {});
  await repo.applyMigration(db, '0007_email_delivery', sql('0007_email_delivery.sql'));
  assert.equal((await repo.applyMigration(db, '0007_email_delivery', sql('0007_email_delivery.sql'))).idempotentReplay, true);
  let rows = await outbox(db);
  assert.equal(rows.length, 1); assert.equal(rows[0].status, 'queued_no_provider');
  await db.batch(repo.splitSql(sql('0007_rollback.sql')).map(s => db.prepare(s)));
  const tables = (await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).results.map(r => r.name);
  assert.ok(!tables.includes('email_events')); assert.ok(tables.includes('email_outbox')); assert.ok(tables.includes('users'));
  rows = await outbox(db); assert.equal(rows[0].status, 'queued_no_provider');
  assert.ok(await repo.getOrg(db, org.id));
  // Re-apply after rollback works.
  await repo.applyMigration(db, '0007_email_delivery', sql('0007_email_delivery.sql'));
  assert.ok(await emailSvc.hasEmailSchema(db));
});

test('no provider: queued_no_provider truthful, encrypted payload only, dispatch after provider configured sends deep link', async () => {
  const db = await fresh(); const { user } = await reg(db, 'Queue18');
  const r = await account.requestEmailVerification(db, user, ENV);
  assert.equal(r.email.sent, false); assert.equal(r.email.status, 'queued_no_provider');
  const [row] = await outbox(db);
  assert.ok(row.payload_enc && row.payload_enc.startsWith('v1.'));
  assert.ok(row.idempotency_key.startsWith('eml_'));
  assert.ok(!JSON.stringify(row).includes('verifyToken='), 'no raw token/link stored');
  // Provider appears later: cron-style process dispatches the retained payload.
  let captured;
  const provider = async msg => { captured = msg; return { id: 're_test_1' }; };
  const summary = await emailSvc.processEmailOutbox(db, ENV, { provider });
  assert.deepEqual(summary, { processed: 1, sent: 1, retryScheduled: 0, dead: 0, skippedNoProvider: 0 });
  assert.match(captured.link, /^https:\/\/aethermind-staging\.alexagent690\.workers\.dev\/\?verifyToken=[a-f0-9]{64}#auth$/);
  assert.match(captured.html, /Verify email/); assert.match(captured.text, /expires in 24 hours/);
  const [after] = await outbox(db);
  assert.equal(after.status, 'sent'); assert.equal(after.provider_message_id, 're_test_1');
  assert.equal(after.payload_enc, null, 'payload erased after send');
  const token = new URL(captured.link).searchParams.get('verifyToken');
  assert.deepEqual(await account.verifyEmail(db, token), { ok: true, emailVerified: true });
});

test('retry/backoff/idempotency: provider 500s retry with same key, then dead after max attempts; duplicate enqueue replays', async () => {
  const db = await fresh(); const { user } = await reg(db, 'Retry18');
  const keys = [];
  let calls = 0;
  const flaky = async msg => { keys.push(msg.idempotencyKey); calls++; if (calls < 3) { const e = new Error('boom'); e.status = 500; throw e; } return { id: 're_retry' }; };
  const t0 = Date.now();
  const r1 = await emailSvc.enqueueEmail(db, user, 'password_reset', 'a'.repeat(64), ENV, { provider: flaky, nowMs: t0, random: () => 0 });
  assert.equal(r1.status, 'retry_scheduled'); assert.equal(r1.sent, false);
  let [row] = await outbox(db);
  assert.equal(row.attempts, 1);
  assert.equal(Date.parse(row.next_attempt_at) - t0, 60000, 'first backoff 60s + zero jitter');
  // Not due yet.
  assert.equal((await emailSvc.processEmailOutbox(db, ENV, { provider: flaky, nowMs: t0 + 1000 })).processed, 0);
  const s2 = await emailSvc.processEmailOutbox(db, ENV, { provider: flaky, nowMs: t0 + 61000, random: () => 0 });
  assert.equal(s2.retryScheduled, 1);
  [row] = await outbox(db);
  assert.equal(Date.parse(row.next_attempt_at) - (t0 + 61000), 120000, 'second backoff 120s');
  const s3 = await emailSvc.processEmailOutbox(db, ENV, { provider: flaky, nowMs: t0 + 200000 });
  assert.equal(s3.sent, 1);
  assert.equal(new Set(keys).size, 1, 'same idempotency key across retries');
  // Duplicate enqueue of same token replays, no second row/send.
  const dup = await emailSvc.enqueueEmail(db, user, 'password_reset', 'a'.repeat(64), ENV, { provider: flaky });
  assert.equal(dup.idempotentReplay, true); assert.equal(calls, 3);
  assert.equal((await outbox(db)).length, 1);
  // Permanent failure: 4xx -> failed, payload erased, no retry.
  const bad = async () => { const e = new Error('bad'); e.status = 422; e.retryable = false; throw e; };
  const r2 = await emailSvc.enqueueEmail(db, user, 'email_verify', 'b'.repeat(64), ENV, { provider: bad });
  assert.equal(r2.status, 'failed');
  const rows = await outbox(db);
  assert.equal(rows[0].payload_enc, null);
  // Exhaustion: always-retryable provider dies at max attempts.
  const always = async () => { const e = new Error('down'); e.status = 503; throw e; };
  await emailSvc.enqueueEmail(db, user, 'email_verify', 'c'.repeat(64), ENV, { provider: always, nowMs: t0, random: () => 0 });
  let t = t0;
  for (let i = 0; i < 6; i++) { t += 3700e3; await emailSvc.processEmailOutbox(db, ENV, { provider: always, nowMs: t, random: () => 0 }); }
  const dead = (await outbox(db)).find(x => x.status === 'dead');
  assert.ok(dead); assert.equal(dead.attempts, 5); assert.equal(dead.payload_enc, null);
});

test('Resend fetch path: Idempotency-Key header, provider id stored, HTTP 429 retryable, 422 permanent', async () => {
  const db = await fresh(); const { user } = await reg(db, 'Fetch18');
  const env = { ...ENV, RESEND_API_KEY: 're_test_key_not_real', EMAIL_FROM: 'AETHERMIND <no-reply@blockpay.world>' };
  let seen;
  const okFetch = async (url, init) => { seen = { url, init }; return { ok: true, status: 200, json: async () => ({ id: 're_live_shape' }) }; };
  const r = await emailSvc.enqueueEmail(db, user, 'email_verify', 'd'.repeat(64), env, { fetchImpl: okFetch });
  assert.equal(r.status, 'sent'); assert.equal(r.providerMessageId, 're_live_shape');
  assert.equal(seen.url, 'https://api.resend.com/emails');
  assert.ok(seen.init.headers['Idempotency-Key'].startsWith('eml_'));
  const body = JSON.parse(seen.init.body);
  assert.equal(body.from, 'AETHERMIND <no-reply@blockpay.world>');
  assert.match(body.html, /verifyToken=/);
  const r429 = await emailSvc.enqueueEmail(db, user, 'email_verify', 'e'.repeat(64), env,
    { fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }), random: () => 0 });
  assert.equal(r429.status, 'retry_scheduled');
  const r422 = await emailSvc.enqueueEmail(db, user, 'email_verify', 'f'.repeat(64), env,
    { fetchImpl: async () => ({ ok: false, status: 422, json: async () => ({}) }) });
  assert.equal(r422.status, 'failed');
});

async function svixHeaders(secret, body, ts = Math.floor(Date.now() / 1000), msgId = 'msg_test_1') {
  const keyBytes = Uint8Array.from(atob(secret.replace(/^whsec_/, '')), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${msgId}.${ts}.${body}`));
  return { 'svix-id': msgId, 'svix-timestamp': String(ts),
    'svix-signature': 'v1,' + btoa(String.fromCharCode(...new Uint8Array(mac))) };
}
const WHSEC = 'whsec_' + btoa('phase18-test-signing-secret-32b!');

test('Svix webhook: signature, replay window, dedupe, delivered/bounced/complained, suppression blocks future sends', async () => {
  const db = await fresh(); const { user } = await reg(db, 'Hook18');
  const env = { ...ENV, RESEND_WEBHOOK_SECRET: WHSEC };
  const provider = async () => ({ id: 're_hook_1' });
  await emailSvc.enqueueEmail(db, user, 'email_verify', '1'.repeat(64), env, { provider });
  const evt = (type, extra = {}) => JSON.stringify({ type, created_at: new Date().toISOString(),
    data: { email_id: 're_hook_1', to: [user.email], ...extra } });
  // Bad signature + stale timestamp rejected.
  const body1 = evt('email.delivered');
  await assert.rejects(() => emailSvc.handleResendWebhook(db, body1,
    { 'svix-id': 'msg_x', 'svix-timestamp': String(Math.floor(Date.now() / 1000)), 'svix-signature': 'v1,invalid' }, env), /invalid webhook signature/);
  const stale = await svixHeaders(WHSEC, body1, Math.floor(Date.now() / 1000) - 3600, 'msg_stale');
  await assert.rejects(() => emailSvc.handleResendWebhook(db, body1, stale, env), /invalid webhook signature/);
  // Delivered, then duplicate delivery deduped by svix-id.
  const h1 = await svixHeaders(WHSEC, body1, undefined, 'msg_delivered');
  assert.equal((await emailSvc.handleResendWebhook(db, body1, h1, env)).status, 'delivered');
  assert.equal((await emailSvc.handleResendWebhook(db, body1, h1, env)).duplicate, true);
  let [row] = await outbox(db);
  assert.equal(row.status, 'delivered'); assert.ok(row.delivered_at);
  // Out-of-order sent does not downgrade delivered.
  const bodySent = evt('email.sent');
  const rSent = await emailSvc.handleResendWebhook(db, bodySent, await svixHeaders(WHSEC, bodySent, undefined, 'msg_sent_late'), env);
  assert.equal(rSent.outOfOrder, true);
  // Permanent bounce suppresses the recipient; future enqueue is suppressed, not sent.
  const bodyBounce = evt('email.bounced', { bounce: { type: 'Permanent', subType: 'General', message: 'mailbox does not exist' } });
  const rB = await emailSvc.handleResendWebhook(db, bodyBounce, await svixHeaders(WHSEC, bodyBounce, undefined, 'msg_bounce'), env);
  assert.equal(rB.status, 'bounced'); assert.equal(rB.suppressed, true);
  [row] = await outbox(db); assert.equal(row.status, 'bounced'); assert.match(row.detail, /Permanent/);
  let providerCalls = 0;
  const rSup = await emailSvc.enqueueEmail(db, user, 'password_reset', '2'.repeat(64), env,
    { provider: async () => { providerCalls++; return { id: 'x' }; } });
  assert.equal(rSup.status, 'suppressed'); assert.equal(rSup.sent, false); assert.equal(providerCalls, 0);
  // Complaint also suppresses (fresh user/message).
  const { user: u2 } = await reg(db, 'Hook18b');
  await emailSvc.enqueueEmail(db, u2, 'email_verify', '3'.repeat(64), env, { provider: async () => ({ id: 're_hook_2' }) });
  const bodyC = JSON.stringify({ type: 'email.complained', created_at: new Date().toISOString(), data: { email_id: 're_hook_2', to: [u2.email] } });
  const rC = await emailSvc.handleResendWebhook(db, bodyC, await svixHeaders(WHSEC, bodyC, undefined, 'msg_complaint'), env);
  assert.equal(rC.status, 'complained'); assert.equal(rC.suppressed, true);
  assert.ok(await emailSvc.isSuppressed(db, u2.email));
  // Unknown event type ignored but recorded; unmatched message id tolerated.
  const bodyU = JSON.stringify({ type: 'domain.created', data: {} });
  assert.equal((await emailSvc.handleResendWebhook(db, bodyU, await svixHeaders(WHSEC, bodyU, undefined, 'msg_unknown'), env)).ignored, true);
  // No secret configured -> explicit not-configured, never silently accepted.
  await assert.rejects(() => emailSvc.handleResendWebhook(db, body1, h1, ENV), e => e.code === 'WEBHOOK_NOT_CONFIGURED');
});

test('worker route: POST /api/webhooks/resend raw-body Svix auth, 501 unconfigured, 401 bad signature; account status exposes delivery truth', async () => {
  _resetRateLimits();
  const db = openSqlite();
  const env = { aethermind_db: db, AETHERMIND_DATA_MODE: 'normalized', AETHERMIND_ACCOUNT_KEY: KEY,
    ASSETS: { fetch: async () => new Response('asset') } };
  const call = async (method, path, body, headers = {}) => {
    const resp = await worker.fetch(new Request('https://x.local' + path, { method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) }), env);
    return { status: resp.status, body: await resp.json().catch(() => null), headers: resp.headers };
  };
  const reg1 = await call('POST', '/api/register', { name: 'W18', email: 'w18@p18.local', password: 'password-123', orgName: 'W18 Org' });
  assert.equal(reg1.status, 201);
  assert.equal(reg1.body.emailVerification.status, 'queued_no_provider');
  assert.equal(reg1.body.emailVerification.sent, false);
  const evtBody = JSON.stringify({ type: 'email.delivered', data: { email_id: 're_none', to: ['w18@p18.local'] } });
  const unconf = await call('POST', '/api/webhooks/resend', evtBody, await svixHeaders(WHSEC, evtBody));
  assert.equal(unconf.status, 501);
  env.RESEND_WEBHOOK_SECRET = WHSEC;
  const bad = await call('POST', '/api/webhooks/resend', evtBody,
    { 'svix-id': 'msg_bad', 'svix-timestamp': String(Math.floor(Date.now() / 1000)), 'svix-signature': 'v1,nope' });
  assert.equal(bad.status, 401);
  const good = await call('POST', '/api/webhooks/resend', evtBody, await svixHeaders(WHSEC, evtBody, undefined, 'msg_route'));
  assert.equal(good.status, 200); assert.equal(good.body.unmatched, true);
  const login = await call('POST', '/api/login', { email: 'w18@p18.local', password: 'password-123' });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const status = await call('GET', '/api/account/status', undefined, { cookie });
  assert.equal(status.status, 200);
  assert.equal(status.body.emailDelivery.providerConfigured, false);
  assert.equal(status.body.emailDelivery.webhookConfigured, true);
  assert.equal(status.body.emailDelivery.latest.status, 'queued_no_provider');
  assert.ok(!JSON.stringify(status.body).includes('payload'), 'no payload leaked in status');
  // Frontend deep-link consumption + truthful copy present, no inline handlers added.
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /consumeEmailDeepLink/); assert.match(app, /history\.replaceState/);
  assert.match(app, /queued, not sent/);
});

test('expired token payload is not dispatched; template escapes and rejects unsafe base URL', async () => {
  const db = await fresh(); const { user } = await reg(db, 'Exp18');
  const past = new Date(Date.now() - 1000).toISOString();
  const r = await emailSvc.enqueueEmail(db, user, 'password_reset', '4'.repeat(64), ENV,
    { provider: async () => ({ id: 'never' }), tokenExpiresAt: past });
  assert.equal(r.status, 'expired'); assert.equal(r.sent, false);
  const [row] = await outbox(db); assert.equal(row.payload_enc, null);
  const tpl = emailSvc.emailTemplate('password_reset', 'tok"><script>', { APP_BASE_URL: 'javascript:alert(1)' });
  assert.equal(tpl.link, '');
  assert.ok(!tpl.html.includes('<script>'));
  assert.match(tpl.text, /30 minutes/);
});
