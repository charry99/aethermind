// Phase 17 account security: MFA TOTP, reset/verify tokens, lockout, cookie sessions.
// Secrets: passwords PBKDF2 (core), tokens/recovery codes SHA-256 hashed at rest,
// TOTP secret AES-GCM encrypted with env AETHERMIND_ACCOUNT_KEY (32 bytes hex/base64).
// Email: Resend only when RESEND_API_KEY + EMAIL_FROM are configured; otherwise an
// outbox row labelled queued_no_provider is recorded and NO email is claimed sent.
import { id, now, hash, hashPassword, verifyPassword, passwordNeedsRehash, DUMMY_HASH } from './core.mjs';
import { cleanStr, validPassword } from './security.mjs';

const run = (db, sql, ...b) => db.prepare(sql).bind(...b).run();
const all = async (db, sql, ...b) => (await db.prepare(sql).bind(...b).all()).results || [];
const first = (db, sql, ...b) => db.prepare(sql).bind(...b).first();
const changes = r => (r && r.meta && typeof r.meta.changes === 'number') ? r.meta.changes : 0;
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
export const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const DEMO_EMAIL = 'demo@aethermind.local';
export const isDemo = u => !!u && u.email === DEMO_EMAIL;

export async function hasAccountSchema(db) {
  const r = await first(db, "SELECT name FROM sqlite_master WHERE type='table' AND name='account_tokens'");
  return !!r;
}
async function requireSchema(db) { if (!(await hasAccountSchema(db))) throw new Error('account security requires migration 0006'); }

// ---------- email provider / outbox ----------
export function emailProviderConfigured(env = {}) { return !!(env.RESEND_API_KEY && env.EMAIL_FROM); }
export async function queueEmail(db, user, purpose, token, env = {}, opts = {}) {
  const at = now(); const outId = id('eml');
  const base = String(env.APP_BASE_URL || '').replace(/\/$/, '');
  const label = purpose === 'password_reset' ? 'password reset' : 'email verification';
  const link = base ? `\nOpen ${base}/#auth and enter this token: ${token}` : `\nEnter this token in AETHERMIND Account Security: ${token}`;
  if (!emailProviderConfigured(env) && !opts.provider) {
    await run(db, 'INSERT INTO email_outbox(id,user_id,recipient,purpose,provider,status,detail,created_at) VALUES(?,?,?,?,?,?,?,?)',
      outId, user.id, user.email, purpose, 'none', 'queued_no_provider',
      'No email provider configured; token hash only stored, email NOT sent. Re-request after configuring Resend.', at);
    return { queued: true, sent: false, provider: 'none', status: 'queued_no_provider' };
  }
  const fetchImpl = opts.fetchImpl || fetch;
  try {
    const resp = opts.provider
      ? await opts.provider({ to: user.email, purpose, token })
      : await fetchImpl('https://api.resend.com/emails', { method: 'POST',
          headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: env.EMAIL_FROM, to: [user.email],
            subject: 'AETHERMIND ' + label,
            text: `Your AETHERMIND ${label} token expires soon and can be used once.${link}\nIf you did not request this, ignore this email.` }) });
    const ok = opts.provider ? resp !== false : resp.ok;
    if (!ok) throw new Error('provider rejected');
    await run(db, 'INSERT INTO email_outbox(id,user_id,recipient,purpose,provider,status,detail,created_at,sent_at) VALUES(?,?,?,?,?,?,?,?,?)',
      outId, user.id, user.email, purpose, opts.provider ? 'injected-test-provider' : 'resend', 'sent', '', at, now());
    return { queued: true, sent: true, provider: opts.provider ? 'injected-test-provider' : 'resend', status: 'sent' };
  } catch {
    await run(db, 'INSERT INTO email_outbox(id,user_id,recipient,purpose,provider,status,detail,created_at) VALUES(?,?,?,?,?,?,?,?)',
      outId, user.id, user.email, purpose, opts.provider ? 'injected-test-provider' : 'resend', 'failed', 'Provider send failed; no token stored.', at);
    return { queued: true, sent: false, provider: 'resend', status: 'failed' };
  }
}

// ---------- single-use tokens ----------
async function issueToken(db, userId, purpose, ttlMs) {
  const token = randomToken();
  await run(db, 'UPDATE account_tokens SET used_at=? WHERE user_id=? AND purpose=? AND used_at IS NULL', now(), userId, purpose);
  await run(db, 'INSERT INTO account_tokens(id,user_id,purpose,token_hash,expires_at,created_at) VALUES(?,?,?,?,?,?)',
    id('atk'), userId, purpose, await hash(token), new Date(Date.now() + ttlMs).toISOString(), now());
  return token;
}
async function consumeToken(db, token, purpose) {
  if (!token || typeof token !== 'string' || token.length > 200) return null;
  const row = await first(db, 'SELECT * FROM account_tokens WHERE token_hash=? AND purpose=?', await hash(token), purpose);
  if (!row || row.used_at || row.expires_at <= now()) return null;
  const used = changes(await run(db, 'UPDATE account_tokens SET used_at=? WHERE id=? AND used_at IS NULL AND expires_at>?', now(), row.id, now()));
  return used === 1 ? row : null;
}
export async function requestEmailVerification(db, user, env = {}, opts = {}) {
  await requireSchema(db);
  if (isDemo(user)) throw new Error('demo account is read-only');
  const u = await first(db, 'SELECT * FROM users WHERE id=?', user.id);
  if (!u) throw new Error('sign in required');
  if (u.email_verified_at) return { ok: true, alreadyVerified: true, email: { sent: false, status: 'already_verified' } };
  const token = await issueToken(db, u.id, 'email_verify', 24 * 3600e3);
  const email = await queueEmail(db, u, 'email_verify', token, env, opts);
  return { ok: true, alreadyVerified: false, email };
}
export async function verifyEmail(db, token) {
  await requireSchema(db);
  const row = await consumeToken(db, token, 'email_verify');
  if (!row) throw new Error('invalid or expired verification token');
  await run(db, 'UPDATE users SET email_verified_at=?,updated_at=? WHERE id=?', now(), now(), row.user_id);
  return { ok: true, emailVerified: true };
}
export async function requestPasswordReset(db, email, env = {}, opts = {}) {
  await requireSchema(db);
  const u = await first(db, 'SELECT * FROM users WHERE email=? COLLATE NOCASE', String(email || '').toLowerCase().trim());
  // Generic response either way: no account enumeration, demo never resettable.
  if (u && !isDemo(u) && u.status !== 'suspended') {
    const token = await issueToken(db, u.id, 'password_reset', 30 * 60e3);
    await queueEmail(db, u, 'password_reset', token, env, opts);
  }
  return { ok: true, message: 'If that account exists, reset instructions were queued. Check the configured email provider/outbox status with the operator.' };
}
export async function resetPassword(db, token, newPassword) {
  await requireSchema(db);
  if (!validPassword(newPassword)) throw new Error('password (10+ chars with a letter and a number) required');
  const row = await consumeToken(db, token, 'password_reset');
  if (!row) throw new Error('invalid or expired reset token');
  const u = await first(db, 'SELECT * FROM users WHERE id=?', row.user_id);
  if (!u || isDemo(u)) throw new Error('invalid or expired reset token');
  await db.batch([
    db.prepare('UPDATE users SET password_hash=?,updated_at=? WHERE id=?').bind(await hashPassword(newPassword), now(), u.id),
    db.prepare('UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL').bind(now(), u.id),
    db.prepare("UPDATE account_tokens SET used_at=? WHERE user_id=? AND purpose='mfa_challenge' AND used_at IS NULL").bind(now(), u.id),
  ]);
  await clearLockouts(db, u.email, null, u.id);
  return { ok: true, sessionsRevoked: true };
}

// ---------- lockout (account + pair email/IP + IP) ----------
const LOCK_MAX = 5, LOCK_WINDOW_MS = 15 * 60e3, LOCK_MS = 15 * 60e3;
async function lockKeys(email, ip, userId) {
  const e = String(email || '').toLowerCase().trim(), i = String(ip || 'unknown');
  return [
    ...(userId ? [['account', await hash('account:' + userId)]] : []),
    ['pair', await hash('pair:' + e + '|' + i)],
    ['ip', await hash('ip:' + i)],
  ];
}
export async function lockoutStatus(db, email, ip, userId) {
  if (!(await hasAccountSchema(db))) return { locked: false };
  for (const [scope, key] of await lockKeys(email, ip, userId)) {
    const r = await first(db, 'SELECT locked_until FROM login_lockouts WHERE scope=? AND key_hash=?', scope, key);
    if (r && r.locked_until && r.locked_until > now())
      return { locked: true, retryAfter: Math.max(1, Math.ceil((Date.parse(r.locked_until) - Date.now()) / 1000)) };
  }
  return { locked: false };
}
async function recordFailure(db, email, ip, userId) {
  const at = now();
  for (const [scope, key] of await lockKeys(email, ip, userId)) {
    const r = await first(db, 'SELECT * FROM login_lockouts WHERE scope=? AND key_hash=?', scope, key);
    const fresh = !r || Date.parse(r.window_started_at) + LOCK_WINDOW_MS <= Date.now();
    const count = fresh ? 1 : r.fail_count + 1;
    const lockedUntil = count >= LOCK_MAX ? new Date(Date.now() + LOCK_MS).toISOString() : null;
    await run(db, `INSERT INTO login_lockouts(scope,key_hash,fail_count,window_started_at,locked_until,updated_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(scope,key_hash) DO UPDATE SET fail_count=excluded.fail_count,window_started_at=excluded.window_started_at,locked_until=excluded.locked_until,updated_at=excluded.updated_at`,
      scope, key, count, fresh ? at : r.window_started_at, lockedUntil, at);
  }
}
async function clearLockouts(db, email, ip, userId) {
  if (!(await hasAccountSchema(db))) return;
  for (const [scope, key] of await lockKeys(email, ip, userId))
    if (scope !== 'ip') await run(db, 'DELETE FROM login_lockouts WHERE scope=? AND key_hash=?', scope, key);
}

// ---------- sessions ----------
export async function createSession(db, user, meta = {}, authMethod = 'password') {
  const token = randomToken(), csrfToken = randomToken(), sessionId = id('ses');
  const exp = new Date(Date.now() + 7 * 864e5).toISOString();
  if (await hasAccountSchema(db)) {
    await run(db, `INSERT INTO sessions(token_hash,user_id,created_at,expires_at,session_id,csrf_hash,user_agent,ip_hash,auth_method,last_seen_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`, await hash(token), user.id, now(), exp, sessionId, await hash(csrfToken),
      cleanStr(meta.userAgent, 200) || null, meta.ip ? await hash('ip:' + meta.ip) : null, authMethod, now());
  } else {
    await run(db, 'INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)', await hash(token), user.id, now(), exp);
  }
  return { token, csrfToken, sessionId, expiresAt: exp, user: { id: user.id, name: user.name, email: user.email } };
}
export async function sessionForToken(db, token) {
  if (!token) return null;
  const cols = (await hasAccountSchema(db)) ? '*' : 'token_hash,user_id,expires_at,revoked_at';
  const s = await first(db, `SELECT ${cols} FROM sessions WHERE token_hash=?`, await hash(token));
  if (!s || s.revoked_at || s.expires_at <= now()) return null;
  return s;
}
export async function listSessions(db, userId, currentToken) {
  await requireSchema(db);
  const currentHash = currentToken ? await hash(currentToken) : '';
  const rows = await all(db, `SELECT token_hash,session_id,created_at,expires_at,revoked_at,user_agent,auth_method,last_seen_at
    FROM sessions WHERE user_id=? ORDER BY created_at DESC LIMIT 50`, userId);
  return rows.map(r => ({ id: r.session_id || ('legacy_' + r.token_hash.slice(0, 16)), current: r.token_hash === currentHash,
    createdAt: r.created_at, expiresAt: r.expires_at, revoked: !!r.revoked_at,
    userAgent: r.user_agent || null, authMethod: r.auth_method || 'password', lastSeenAt: r.last_seen_at || null }));
}
export async function revokeSessionById(db, user, sessionId) {
  await requireSchema(db);
  if (isDemo(user)) throw new Error('demo account is read-only');
  let n = changes(await run(db, 'UPDATE sessions SET revoked_at=? WHERE user_id=? AND session_id=? AND revoked_at IS NULL', now(), user.id, String(sessionId || '')));
  if (!n && String(sessionId || '').startsWith('legacy_')) {
    const prefix = String(sessionId).slice(7);
    if (/^[a-f0-9]{16}$/.test(prefix))
      n = changes(await run(db, 'UPDATE sessions SET revoked_at=? WHERE user_id=? AND token_hash LIKE ? AND revoked_at IS NULL', now(), user.id, prefix + '%'));
  }
  if (!n) throw new Error('session not found');
  return { revoked: n };
}

// ---------- TOTP MFA ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(bytes) {
  let bits = 0, val = 0, out = '';
  for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function base32Decode(s) {
  let bits = 0, val = 0; const out = [];
  for (const c of String(s).toUpperCase().replace(/[^A-Z2-7]/g, '')) { val = (val << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return new Uint8Array(out);
}
export async function totpCode(secretB32, counter) {
  const key = await crypto.subtle.importKey('raw', base32Decode(secretB32), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const msg = new Uint8Array(8); let c = BigInt(counter);
  for (let i = 7; i >= 0; i--) { msg[i] = Number(c & 255n); c >>= 8n; }
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const off = mac[19] & 15;
  const code = (((mac[off] & 127) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3]) % 1000000;
  return String(code).padStart(6, '0');
}
async function verifyTotp(secretB32, code, lastCounter) {
  const clean = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(clean)) return null;
  const counter = Math.floor(Date.now() / 30000);
  for (const c of [counter, counter - 1, counter + 1]) {
    if (lastCounter != null && c <= lastCounter) continue;
    if ((await totpCode(secretB32, c)) === clean) return c;
  }
  return null;
}
function accountKey(env = {}) {
  const raw = String(env.AETHERMIND_ACCOUNT_KEY || '');
  let bytes = null;
  if (/^[a-f0-9]{64}$/i.test(raw)) bytes = Uint8Array.from(raw.match(/../g).map(h => parseInt(h, 16)));
  else if (raw) { try { bytes = Uint8Array.from(atob(raw.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)); } catch {} }
  if (!bytes || bytes.length !== 32) throw new Error('MFA encryption key not configured: set AETHERMIND_ACCOUNT_KEY to 32 bytes (64 hex chars) as a Worker secret');
  return bytes;
}
const b64url = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function encryptSecret(plain, env) {
  const key = await crypto.subtle.importKey('raw', accountKey(env), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain));
  return 'v1.' + b64url(iv) + '.' + b64url(ct);
}
async function decryptSecret(enc, env) {
  const [, iv, ct] = String(enc || '').split('.');
  if (!iv || !ct) throw new Error('stored MFA secret is invalid');
  const key = await crypto.subtle.importKey('raw', accountKey(env), 'AES-GCM', false, ['decrypt']);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64url(iv) }, key, unb64url(ct)));
}
async function requirePassword(db, userId, password) {
  const u = await first(db, 'SELECT * FROM users WHERE id=?', userId);
  if (!u || !(await verifyPassword(String(password || ''), u.password_hash))) throw new Error('invalid credentials');
  return u;
}
export async function mfaStatus(db, userId) {
  await requireSchema(db);
  const u = await first(db, 'SELECT email_verified_at,mfa_enabled_at FROM users WHERE id=?', userId);
  const rec = await first(db, 'SELECT COUNT(*) c FROM mfa_recovery_codes WHERE user_id=? AND used_at IS NULL', userId);
  return { emailVerified: !!(u && u.email_verified_at), mfaEnabled: !!(u && u.mfa_enabled_at), recoveryCodesRemaining: rec ? rec.c : 0 };
}
export async function setupMfa(db, user, password, env = {}) {
  await requireSchema(db);
  if (isDemo(user)) throw new Error('demo account is read-only');
  const u = await requirePassword(db, user.id, password);
  if (u.mfa_enabled_at) throw new Error('MFA already enabled; disable it before re-enrolling');
  const secret = base32Encode(crypto.getRandomValues(new Uint8Array(20)));
  await run(db, 'UPDATE users SET mfa_pending_enc=?,updated_at=? WHERE id=?', await encryptSecret(secret, env), now(), u.id);
  const label = encodeURIComponent('AETHERMIND:' + u.email);
  return { secret, otpauthUrl: `otpauth://totp/${label}?secret=${secret}&issuer=AETHERMIND&algorithm=SHA1&digits=6&period=30`,
    note: 'Secret shown once. Confirm with a current TOTP code to enable MFA.' };
}
export async function confirmMfa(db, user, code, env = {}) {
  await requireSchema(db);
  if (isDemo(user)) throw new Error('demo account is read-only');
  const u = await first(db, 'SELECT * FROM users WHERE id=?', user.id);
  if (!u || !u.mfa_pending_enc) throw new Error('MFA setup not started');
  const secret = await decryptSecret(u.mfa_pending_enc, env);
  const counter = await verifyTotp(secret, code, null);
  if (counter == null) throw new Error('invalid MFA code');
  const recoveryCodes = Array.from({ length: 8 }, () => {
    const raw = base32Encode(crypto.getRandomValues(new Uint8Array(10)));
    return raw.slice(0, 4) + '-' + raw.slice(4, 8) + '-' + raw.slice(8, 12);
  });
  const stmts = [
    db.prepare('UPDATE users SET mfa_secret_enc=mfa_pending_enc,mfa_pending_enc=NULL,mfa_enabled_at=?,mfa_last_counter=?,updated_at=? WHERE id=?')
      .bind(now(), counter, now(), u.id),
    db.prepare('DELETE FROM mfa_recovery_codes WHERE user_id=?').bind(u.id),
  ];
  for (const rc of recoveryCodes)
    stmts.push(db.prepare('INSERT INTO mfa_recovery_codes(id,user_id,code_hash,created_at) VALUES(?,?,?,?)')
      .bind(id('rec'), u.id, await hash(rc.replace(/-/g, '')), now()));
  await db.batch(stmts);
  return { mfaEnabled: true, recoveryCodes, note: 'Recovery codes shown once; only hashes are stored.' };
}
async function consumeRecoveryCode(db, userId, code) {
  const clean = String(code || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  if (clean.length < 10) return false;
  const row = await first(db, 'SELECT id FROM mfa_recovery_codes WHERE user_id=? AND code_hash=? AND used_at IS NULL', userId, await hash(clean));
  if (!row) return false;
  return changes(await run(db, 'UPDATE mfa_recovery_codes SET used_at=? WHERE id=? AND used_at IS NULL', now(), row.id)) === 1;
}
export async function disableMfa(db, user, password, code, env = {}) {
  await requireSchema(db);
  if (isDemo(user)) throw new Error('demo account is read-only');
  const u = await requirePassword(db, user.id, password);
  if (!u.mfa_enabled_at) return { mfaEnabled: false };
  const secret = await decryptSecret(u.mfa_secret_enc, env);
  const counter = await verifyTotp(secret, code, u.mfa_last_counter);
  if (counter == null && !(await consumeRecoveryCode(db, u.id, code))) throw new Error('invalid MFA code');
  await db.batch([
    db.prepare('UPDATE users SET mfa_secret_enc=NULL,mfa_pending_enc=NULL,mfa_enabled_at=NULL,mfa_last_counter=NULL,updated_at=? WHERE id=?').bind(now(), u.id),
    db.prepare('DELETE FROM mfa_recovery_codes WHERE user_id=?').bind(u.id),
  ]);
  return { mfaEnabled: false };
}

// ---------- login with lockout + MFA challenge ----------
export async function loginAccount(db, email, password, meta = {}, env = {}) {
  const cleanEmail = String(email || '').toLowerCase().trim();
  const u = await first(db, 'SELECT * FROM users WHERE email=? COLLATE NOCASE', cleanEmail);
  if (await hasAccountSchema(db)) {
    const lock = await lockoutStatus(db, cleanEmail, meta.ip, u && u.id);
    if (lock.locked) { const e = new Error('too many failed attempts; try again later'); e.code = 'LOCKED'; e.retryAfter = lock.retryAfter; throw e; }
  }
  const ok = await verifyPassword(String(password || ''), u ? u.password_hash : DUMMY_HASH);
  if (!u || !ok || u.status === 'suspended') {
    if (await hasAccountSchema(db)) await recordFailure(db, cleanEmail, meta.ip, u && u.id);
    throw new Error('invalid credentials');
  }
  if (passwordNeedsRehash(u.password_hash))
    await run(db, 'UPDATE users SET password_hash=?,updated_at=? WHERE id=?', await hashPassword(String(password)), now(), u.id);
  if ((await hasAccountSchema(db)) && u.mfa_enabled_at && !isDemo(u)) {
    const challenge = await issueToken(db, u.id, 'mfa_challenge', 5 * 60e3);
    return { mfaRequired: true, challenge, user: { id: u.id, name: u.name, email: u.email } };
  }
  await clearLockouts(db, cleanEmail, meta.ip, u.id);
  const session = await createSession(db, u, meta, 'password');
  const m = await first(db, 'SELECT org_id FROM memberships WHERE user_id=? ORDER BY created_at LIMIT 1', u.id);
  if (m) await run(db, 'INSERT INTO audit_records(id,org_id,actor_user_id,action,detail,created_at) VALUES(?,?,?,?,?,?)',
    id('aud'), m.org_id, u.id, 'auth.login', '', now());
  return session;
}
export async function verifyMfaLogin(db, challenge, code, meta = {}, env = {}) {
  await requireSchema(db);
  const row = await first(db, 'SELECT * FROM account_tokens WHERE token_hash=? AND purpose=?', await hash(String(challenge || '')), 'mfa_challenge');
  if (!row || row.used_at || row.expires_at <= now()) throw new Error('invalid or expired MFA challenge');
  const u = await first(db, 'SELECT * FROM users WHERE id=?', row.user_id);
  if (!u || !u.mfa_enabled_at || u.status === 'suspended') throw new Error('invalid MFA challenge');
  const lock = await lockoutStatus(db, u.email, meta.ip, u.id);
  if (lock.locked) { const e = new Error('too many failed attempts; try again later'); e.code = 'LOCKED'; e.retryAfter = lock.retryAfter; throw e; }
  const secret = await decryptSecret(u.mfa_secret_enc, env);
  const counter = await verifyTotp(secret, code, u.mfa_last_counter);
  const viaRecovery = counter == null && await consumeRecoveryCode(db, u.id, code);
  if (counter == null && !viaRecovery) { await recordFailure(db, u.email, meta.ip, u.id); throw new Error('invalid MFA code'); }
  const used = changes(await run(db, 'UPDATE account_tokens SET used_at=? WHERE id=? AND used_at IS NULL AND expires_at>?', now(), row.id, now()));
  if (used !== 1) throw new Error('invalid or expired MFA challenge');
  if (counter != null) await run(db, 'UPDATE users SET mfa_last_counter=? WHERE id=?', counter, u.id);
  await clearLockouts(db, u.email, meta.ip, u.id);
  return createSession(db, u, meta, viaRecovery ? 'password+recovery-code' : 'password+totp');
}
