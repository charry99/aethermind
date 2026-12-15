// Phase 18 durable email delivery. Truthful states only: an email is "sent"
// only after the provider accepts it; "delivered"/"bounced" only from a
// signature-verified Resend (Svix) webhook. Raw account tokens are never
// stored: the retry payload is AES-GCM ciphertext under AETHERMIND_ACCOUNT_KEY
// and is erased on send, permanent failure, expiry, or suppression.
import { id, now, hash } from './core.mjs';
import { cleanStr, timingSafeEqualStr } from './security.mjs';

const run = (db, sql, ...b) => db.prepare(sql).bind(...b).run();
const all = async (db, sql, ...b) => (await db.prepare(sql).bind(...b).all()).results || [];
const first = (db, sql, ...b) => db.prepare(sql).bind(...b).first();
const changes = r => (r && r.meta && typeof r.meta.changes === 'number') ? r.meta.changes : 0;
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
export const EMAIL_MAX_ATTEMPTS = 5;
export const emailProviderConfigured = (env = {}) => !!(env.RESEND_API_KEY && env.EMAIL_FROM);
export const emailWebhookConfigured = (env = {}) => !!env.RESEND_WEBHOOK_SECRET;

export async function hasEmailSchema(db) {
  const r = await first(db, "SELECT name FROM sqlite_master WHERE type='table' AND name='email_events'");
  return !!r;
}

// ---------- payload encryption (same key/format family as MFA secrets) ----------
function accountKey(env = {}) {
  const raw = String(env.AETHERMIND_ACCOUNT_KEY || '');
  let bytes = null;
  if (/^[a-f0-9]{64}$/i.test(raw)) bytes = Uint8Array.from(raw.match(/../g).map(h => parseInt(h, 16)));
  else if (raw) { try { bytes = Uint8Array.from(atob(raw.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)); } catch {} }
  return bytes && bytes.length === 32 ? bytes : null;
}
const b64url = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function encryptPayload(plain, env) {
  const kb = accountKey(env); if (!kb) return null;
  const key = await crypto.subtle.importKey('raw', kb, 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain));
  return 'v1.' + b64url(iv) + '.' + b64url(ct);
}
async function decryptPayload(enc, env) {
  const kb = accountKey(env); if (!kb) throw new Error('email payload key not configured');
  const [, iv, ct] = String(enc || '').split('.');
  if (!iv || !ct) throw new Error('stored email payload is invalid');
  const key = await crypto.subtle.importKey('raw', kb, 'AES-GCM', false, ['decrypt']);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64url(iv) }, key, unb64url(ct)));
}

// ---------- templates with deep links ----------
const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function appBaseUrl(env = {}) {
  try {
    const u = new URL(String(env.APP_BASE_URL || ''));
    if (u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)))
      return u.origin + u.pathname.replace(/\/$/, '');
  } catch {}
  return '';
}
export function emailTemplate(purpose, token, env = {}) {
  const reset = purpose === 'password_reset';
  const label = reset ? 'password reset' : 'email verification';
  const expiry = reset ? '30 minutes' : '24 hours';
  const base = appBaseUrl(env);
  const param = reset ? 'resetToken' : 'verifyToken';
  const link = base ? `${base}/?${param}=${encodeURIComponent(token)}#auth` : '';
  const subject = reset ? 'Reset your AETHERMIND password' : 'Verify your AETHERMIND email';
  const action = reset ? 'Reset password' : 'Verify email';
  const text = [
    `Your AETHERMIND ${label} link expires in ${expiry} and can be used once.`,
    link ? `Open: ${link}` : `Enter this token in AETHERMIND Account recovery: ${token}`,
    link ? `If the link does not open, enter this token in AETHERMIND Account recovery: ${token}` : '',
    'If you did not request this, ignore this email. No changes were made.',
  ].filter(Boolean).join('\n\n');
  const html = '<!doctype html><html><body style="font-family:Arial,sans-serif;color:#111;line-height:1.5">'
    + `<h1 style="font-size:20px">AETHERMIND ${escHtml(label)}</h1>`
    + `<p>This link expires in ${expiry} and can be used once.</p>`
    + (link ? `<p><a href="${escHtml(link)}" style="display:inline-block;padding:10px 18px;background:#111;color:#fff;text-decoration:none">${action}</a></p>`
            + `<p style="word-break:break-all">${escHtml(link)}</p>` : '')
    + `<p>If the link does not open, enter this token in AETHERMIND Account recovery:</p><p><code>${escHtml(token)}</code></p>`
    + '<p>If you did not request this, ignore this email. No changes were made.</p></body></html>';
  return { subject, text, html, link };
}

// ---------- enqueue ----------
const recipientHash = email => hash('email:' + String(email || '').toLowerCase().trim());
export async function isSuppressed(db, email) {
  if (!(await hasEmailSchema(db))) return false;
  return !!(await first(db, 'SELECT recipient_hash FROM email_suppressions WHERE recipient_hash=?', await recipientHash(email)));
}
const publicStatus = row => row ? {
  queued: true, sent: ['sent', 'delivered', 'delivery_delayed'].includes(row.status),
  provider: row.provider, status: row.status, deliveryStatus: row.delivery_status || null,
  attempts: row.attempts || 0, providerMessageId: row.provider_message_id || null,
} : { queued: false, sent: false, provider: 'none', status: 'unavailable' };

export async function enqueueEmail(db, user, purpose, token, env = {}, opts = {}) {
  const at = opts.nowIso || now();
  const providerReady = emailProviderConfigured(env) || !!opts.provider;
  // Legacy (pre-0007) fallback keeps Phase 17 behaviour and tests intact.
  if (!(await hasEmailSchema(db))) {
    if (!providerReady) {
      await run(db, 'INSERT INTO email_outbox(id,user_id,recipient,purpose,provider,status,detail,created_at) VALUES(?,?,?,?,?,?,?,?)',
        id('eml'), user.id, user.email, purpose, 'none', 'queued_no_provider',
        'No email provider configured; token hash only stored, email NOT sent. Re-request after configuring Resend.', at);
      return { queued: true, sent: false, provider: 'none', status: 'queued_no_provider' };
    }
    const r = await sendViaProvider(user.email, purpose, token, env, opts, 'legacy-' + await hash(token));
    await run(db, 'INSERT INTO email_outbox(id,user_id,recipient,purpose,provider,status,detail,created_at,sent_at) VALUES(?,?,?,?,?,?,?,?,?)',
      id('eml'), user.id, user.email, purpose, opts.provider ? 'injected-test-provider' : 'resend',
      r.ok ? 'sent' : 'failed', r.ok ? '' : 'Provider send failed; no token stored.', at, r.ok ? now() : null);
    return { queued: true, sent: r.ok, provider: opts.provider ? 'injected-test-provider' : 'resend', status: r.ok ? 'sent' : 'failed', providerMessageId: r.providerMessageId || null };
  }
  const idem = opts.idempotencyKey || ('eml_' + await hash(user.id + ':' + purpose + ':' + token));
  const existing = await first(db, 'SELECT * FROM email_outbox WHERE idempotency_key=?', idem);
  if (existing) return { ...publicStatus(existing), idempotentReplay: true };
  if (await isSuppressed(db, user.email)) {
    const outId = id('eml');
    await run(db, `INSERT INTO email_outbox(id,user_id,recipient,purpose,provider,status,detail,created_at,idempotency_key,delivery_status,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`, outId, user.id, user.email, purpose, 'resend', 'suppressed',
      'Recipient is suppressed after a bounce, complaint, or provider suppression. Email NOT sent.', at, idem, 'suppressed', at);
    return publicStatus(await first(db, 'SELECT * FROM email_outbox WHERE id=?', outId));
  }
  const payloadEnc = await encryptPayload(token, env);
  const outId = id('eml');
  const status = providerReady ? 'queued' : 'queued_no_provider';
  const detail = providerReady
    ? (payloadEnc ? '' : 'Payload encryption key not configured; single immediate attempt only, no durable retry.')
    : 'No email provider configured; email NOT sent.' + (payloadEnc ? ' Encrypted payload retained for dispatch after provider configuration, until token expiry.' : ' Token hash only stored; re-request after configuring Resend.');
  await run(db, `INSERT INTO email_outbox(id,user_id,recipient,purpose,provider,status,detail,created_at,max_attempts,next_attempt_at,idempotency_key,payload_enc,token_expires_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, outId, user.id, user.email, purpose,
    opts.provider ? 'injected-test-provider' : (providerReady ? 'resend' : 'none'), status, detail, at,
    EMAIL_MAX_ATTEMPTS, at, idem, payloadEnc, opts.tokenExpiresAt || null, at);
  if (providerReady && !opts.defer) {
    // No encrypted payload => dispatch needs the in-memory token for this one attempt.
    return dispatchEmail(db, outId, env, { ...opts, tokenOverride: payloadEnc ? undefined : token });
  }
  return publicStatus(await first(db, 'SELECT * FROM email_outbox WHERE id=?', outId));
}

// ---------- provider send ----------
async function sendViaProvider(to, purpose, token, env, opts, idempotencyKey) {
  const tpl = emailTemplate(purpose, token, env);
  try {
    if (opts.provider) {
      const r = await opts.provider({ to, purpose, token, subject: tpl.subject, text: tpl.text, html: tpl.html, link: tpl.link, idempotencyKey });
      if (r === false) return { ok: false, retryable: true, detail: 'injected provider rejected' };
      return { ok: true, providerMessageId: (r && r.id) || null };
    }
    const fetchImpl = opts.fetchImpl || fetch;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs || 10000);
    let resp;
    try {
      resp = await fetchImpl('https://api.resend.com/emails', { method: 'POST', signal: ctrl.signal,
        headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject: tpl.subject, text: tpl.text, html: tpl.html,
          tags: [{ name: 'purpose', value: purpose }] }) });
    } finally { clearTimeout(timer); }
    let data = null; try { data = await resp.json(); } catch {}
    if (resp.ok) return { ok: true, providerMessageId: (data && data.id) || null };
    const retryable = resp.status === 408 || resp.status === 429 || resp.status >= 500;
    return { ok: false, retryable, status: resp.status, detail: 'provider HTTP ' + resp.status };
  } catch (e) {
    return { ok: false, retryable: !(e && e.retryable === false), status: e && e.status, detail: 'provider request failed' };
  }
}
export const backoffMs = (attempt, rand = Math.random) =>
  Math.min(3600e3, 60e3 * 2 ** Math.max(0, attempt - 1)) + Math.floor(rand() * 30000);

// ---------- dispatch with atomic claim ----------
export async function dispatchEmail(db, outId, env = {}, opts = {}) {
  if (!(await hasEmailSchema(db))) return { queued: false, sent: false, status: 'unavailable' };
  const atMs = opts.nowMs ?? Date.now();
  const at = new Date(atMs).toISOString();
  let row = await first(db, 'SELECT * FROM email_outbox WHERE id=?', outId);
  if (!row) return { queued: false, sent: false, status: 'not_found' };
  if (['sent', 'delivered', 'delivery_delayed', 'bounced', 'complained', 'suppressed', 'dead', 'expired'].includes(row.status))
    return publicStatus(row);
  if (!emailProviderConfigured(env) && !opts.provider) {
    if (row.status !== 'queued_no_provider')
      await run(db, "UPDATE email_outbox SET status='queued_no_provider',provider='none',detail='No email provider configured; email NOT sent.',updated_at=? WHERE id=?", at, outId);
    return publicStatus(await first(db, 'SELECT * FROM email_outbox WHERE id=?', outId));
  }
  if (row.token_expires_at && row.token_expires_at <= at) {
    await run(db, "UPDATE email_outbox SET status='expired',payload_enc=NULL,claim_token=NULL,detail='Account token expired before dispatch; email NOT sent. Re-request.',updated_at=? WHERE id=?", at, outId);
    return publicStatus(await first(db, 'SELECT * FROM email_outbox WHERE id=?', outId));
  }
  const claim = hex(crypto.getRandomValues(new Uint8Array(16)));
  const claimExp = new Date(atMs + 120e3).toISOString();
  const claimed = changes(await run(db, `UPDATE email_outbox SET status='sending',claim_token=?,claim_expires_at=?,attempts=attempts+1,last_attempt_at=?,provider=?,updated_at=?
    WHERE id=? AND attempts<max_attempts AND (status IN ('queued','queued_no_provider','retry_scheduled') OR (status='sending' AND claim_expires_at<?))`,
    claim, claimExp, at, opts.provider ? 'injected-test-provider' : 'resend', at, outId, at));
  if (claimed !== 1) return { ...publicStatus(await first(db, 'SELECT * FROM email_outbox WHERE id=?', outId)), claimLost: true };
  row = await first(db, 'SELECT * FROM email_outbox WHERE id=?', outId);
  let token = opts.tokenOverride;
  if (!token) {
    if (!row.payload_enc) {
      await run(db, "UPDATE email_outbox SET status='dead',claim_token=NULL,detail='No encrypted payload available for retry; email NOT sent. Re-request.',updated_at=? WHERE id=? AND claim_token=?", at, outId, claim);
      return publicStatus(await first(db, 'SELECT * FROM email_outbox WHERE id=?', outId));
    }
    try { token = await decryptPayload(row.payload_enc, env); }
    catch {
      await run(db, "UPDATE email_outbox SET status='dead',payload_enc=NULL,claim_token=NULL,detail='Encrypted payload could not be decrypted; email NOT sent. Re-request.',updated_at=? WHERE id=? AND claim_token=?", at, outId, claim);
      return publicStatus(await first(db, 'SELECT * FROM email_outbox WHERE id=?', outId));
    }
  }
  const r = await sendViaProvider(row.recipient, row.purpose, token, env, opts, row.idempotency_key || row.id);
  const doneAt = new Date(opts.nowMs ?? Date.now()).toISOString();
  if (r.ok) {
    await run(db, `UPDATE email_outbox SET status='sent',delivery_status='accepted',provider_message_id=?,sent_at=?,payload_enc=NULL,claim_token=NULL,claim_expires_at=NULL,detail='',updated_at=?
      WHERE id=? AND claim_token=?`, r.providerMessageId, doneAt, doneAt, outId, claim);
  } else if (r.retryable && row.attempts < row.max_attempts && row.payload_enc) {
    const next = new Date(atMs + backoffMs(row.attempts, opts.random)).toISOString();
    await run(db, `UPDATE email_outbox SET status='retry_scheduled',next_attempt_at=?,claim_token=NULL,claim_expires_at=NULL,detail=?,updated_at=?
      WHERE id=? AND claim_token=?`, next, 'Provider attempt failed (' + cleanStr(r.detail, 80) + '); retry scheduled. Email NOT sent yet.', doneAt, outId, claim);
  } else {
    await run(db, `UPDATE email_outbox SET status=?,payload_enc=NULL,claim_token=NULL,claim_expires_at=NULL,detail=?,updated_at=?
      WHERE id=? AND claim_token=?`, r.retryable ? 'dead' : 'failed',
      'Provider attempt failed (' + cleanStr(r.detail, 80) + '); email NOT sent. Re-request.', doneAt, outId, claim);
  }
  return publicStatus(await first(db, 'SELECT * FROM email_outbox WHERE id=?', outId));
}

export async function processEmailOutbox(db, env = {}, opts = {}) {
  if (!(await hasEmailSchema(db))) return { processed: 0, sent: 0, retryScheduled: 0, dead: 0, skippedNoProvider: 0 };
  const at = new Date(opts.nowMs ?? Date.now()).toISOString();
  const limit = Math.min(50, Math.max(1, Math.floor(opts.limit) || 20));
  const rows = await all(db, `SELECT id FROM email_outbox
    WHERE attempts<max_attempts AND (next_attempt_at IS NULL OR next_attempt_at<=?)
      AND (status IN ('queued','queued_no_provider','retry_scheduled') OR (status='sending' AND claim_expires_at<?))
    ORDER BY created_at LIMIT ?`, at, at, limit);
  const summary = { processed: 0, sent: 0, retryScheduled: 0, dead: 0, skippedNoProvider: 0 };
  for (const { id: outId } of rows) {
    const r = await dispatchEmail(db, outId, env, opts);
    summary.processed++;
    if (r.sent) summary.sent++;
    else if (r.status === 'retry_scheduled') summary.retryScheduled++;
    else if (r.status === 'queued_no_provider') summary.skippedNoProvider++;
    else if (['dead', 'failed', 'expired', 'suppressed'].includes(r.status)) summary.dead++;
  }
  return summary;
}

// ---------- Resend / Svix webhook ----------
export async function verifyResendWebhook(rawBody, headers, secret, nowSec = Math.floor(Date.now() / 1000)) {
  const svixId = headers['svix-id'] || headers.id || '';
  const ts = headers['svix-timestamp'] || headers.timestamp || '';
  const sig = headers['svix-signature'] || headers.signature || '';
  if (!secret || !svixId || !ts || !sig) return false;
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > 300) return false;
  let keyBytes;
  try { keyBytes = Uint8Array.from(atob(String(secret).replace(/^whsec_/, '')), c => c.charCodeAt(0)); } catch { return false; }
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${svixId}.${ts}.${rawBody}`));
  const expected = 'v1,' + btoa(String.fromCharCode(...new Uint8Array(mac)));
  return String(sig).split(/\s+/).some(s => timingSafeEqualStr(s, expected));
}

const EVENT_MAP = {
  'email.sent': ['sent', 'accepted'], 'email.delivered': ['delivered', 'delivered'],
  'email.delivery_delayed': ['delivery_delayed', 'delivery_delayed'],
  'email.bounced': ['bounced', 'bounced'], 'email.complained': ['complained', 'complained'],
  'email.failed': ['failed', 'failed'], 'email.suppressed': ['suppressed', 'suppressed'],
  'email.opened': [null, 'opened'], 'email.clicked': [null, 'clicked'],
};
const TERMINAL = ['bounced', 'complained', 'suppressed'];
export async function handleResendWebhook(db, rawBody, headers, env = {}, opts = {}) {
  if (!emailWebhookConfigured(env)) { const e = new Error('email webhook not configured'); e.code = 'WEBHOOK_NOT_CONFIGURED'; throw e; }
  if (!(await hasEmailSchema(db))) { const e = new Error('email delivery requires migration 0007'); e.code = 'WEBHOOK_NOT_CONFIGURED'; throw e; }
  const ok = await verifyResendWebhook(rawBody, headers, env.RESEND_WEBHOOK_SECRET, opts.nowSec);
  if (!ok) { const e = new Error('invalid webhook signature'); e.code = 'BAD_SIGNATURE'; throw e; }
  let evt; try { evt = JSON.parse(rawBody); } catch { const e = new Error('invalid webhook body'); e.code = 'BAD_BODY'; throw e; }
  const type = cleanStr(evt && evt.type, 60);
  const data = (evt && evt.data) || {};
  const messageId = cleanStr(data.email_id, 120) || null;
  const eventId = cleanStr(headers['svix-id'] || headers.id, 160);
  const to = Array.isArray(data.to) ? data.to[0] : data.to;
  const rHash = to ? await recipientHash(to) : null;
  const bounce = data.bounce || {};
  const detail = cleanStr([bounce.type, bounce.subType, bounce.message].filter(Boolean).join(': '), 240);
  const receivedAt = now();
  const inserted = changes(await run(db, `INSERT OR IGNORE INTO email_events(id,provider,provider_event_id,provider_message_id,event_type,recipient_hash,detail,event_at,received_at)
    VALUES(?,?,?,?,?,?,?,?,?)`, id('eev'), 'resend', eventId, messageId, type || 'unknown', rHash, detail,
    cleanStr(evt.created_at, 40) || null, receivedAt));
  if (!inserted) return { ok: true, duplicate: true, type };
  const mapped = EVENT_MAP[type];
  if (!mapped || !messageId) return { ok: true, ignored: true, type };
  const row = await first(db, 'SELECT * FROM email_outbox WHERE provider_message_id=?', messageId);
  if (!row) return { ok: true, unmatched: true, type };
  const [status, delivery] = mapped;
  // Out-of-order guard: never downgrade a terminal state or a delivered email.
  if (TERMINAL.includes(row.status) && !TERMINAL.includes(status)) return { ok: true, type, status: row.status, outOfOrder: true };
  if (row.status === 'delivered' && ['sent', 'delivery_delayed'].includes(status)) return { ok: true, type, status: row.status, outOfOrder: true };
  const sets = ['delivery_status=?', 'last_event_at=?', 'updated_at=?'];
  const binds = [delivery, receivedAt, receivedAt];
  if (status) { sets.push('status=?'); binds.push(status); }
  if (type === 'email.delivered') { sets.push('delivered_at=?'); binds.push(receivedAt); }
  if (type === 'email.bounced') { sets.push('bounced_at=?', 'payload_enc=NULL'); binds.push(receivedAt); }
  if (type === 'email.complained') { sets.push('complained_at=?', 'payload_enc=NULL'); binds.push(receivedAt); }
  if (type === 'email.suppressed' || type === 'email.failed') sets.push('payload_enc=NULL');
  if (detail) { sets.push('detail=?'); binds.push(detail); }
  binds.push(row.id);
  await run(db, `UPDATE email_outbox SET ${sets.join(',')} WHERE id=?`, ...binds);
  const suppress = type === 'email.complained' || type === 'email.suppressed'
    || (type === 'email.bounced' && String(bounce.type || '').toLowerCase() === 'permanent');
  if (suppress) {
    const reason = type === 'email.complained' ? 'complained' : type === 'email.suppressed' ? 'suppressed' : 'bounced';
    await run(db, `INSERT INTO email_suppressions(recipient_hash,reason,provider_message_id,created_at,updated_at) VALUES(?,?,?,?,?)
      ON CONFLICT(recipient_hash) DO UPDATE SET reason=excluded.reason,provider_message_id=excluded.provider_message_id,updated_at=excluded.updated_at`,
      await recipientHash(row.recipient), reason, messageId, receivedAt, receivedAt);
  }
  return { ok: true, type, status: status || row.status, suppressed: suppress };
}

// ---------- sanitized status for the account UI ----------
export async function emailDeliveryStatus(db, userId, env = {}) {
  const base = { providerConfigured: emailProviderConfigured(env), webhookConfigured: emailWebhookConfigured(env), latest: null };
  try {
    const row = await first(db, 'SELECT * FROM email_outbox WHERE user_id=? ORDER BY created_at DESC LIMIT 1', userId);
    if (!row) return base;
    base.latest = { purpose: row.purpose, status: row.status, deliveryStatus: row.delivery_status || null,
      attempts: row.attempts || 0, createdAt: row.created_at, sentAt: row.sent_at || null,
      deliveredAt: row.delivered_at || null, nextAttemptAt: row.next_attempt_at || null };
  } catch { /* pre-0007 */ }
  return base;
}
