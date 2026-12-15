// Phase 13 security helpers. Free, dependency-free.
// Rate limiter is per-isolate in-memory: honest limit, not a global WAF.
// Production should also enable Cloudflare rate-limiting rules (see docs/PHASE13-SECURITY.md).
export const CSP = [
  "default-src 'self'",
  // Phase 17: JS extracted to /app.js + /universe.js, handlers delegated. No script unsafe-inline/eval.
  // Inline style attributes remain for dynamic bars; scoped to style-src-attr only.
  "script-src 'self'",
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
export const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': CSP,
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
export function withSecurityHeaders(resp) {
  const h = new Headers(resp.headers);
  for (const [k, v] of Object.entries(SEC_HEADERS)) h.set(k, v);
  return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers: h });
}

const buckets = new Map();
export function rateLimit(key, limit, windowMs, nowMs = Date.now()) {
  const b = buckets.get(key);
  if (!b || nowMs >= b.reset) {
    buckets.set(key, { count: 1, reset: nowMs + windowMs });
    if (buckets.size > 10000) for (const [k, v] of buckets) if (nowMs >= v.reset) buckets.delete(k);
    return { ok: true, remaining: limit - 1, retryAfter: 0 };
  }
  b.count++;
  if (b.count > limit) return { ok: false, remaining: 0, retryAfter: Math.max(1, Math.ceil((b.reset - nowMs) / 1000)) };
  return { ok: true, remaining: limit - b.count, retryAfter: 0 };
}
export const _resetRateLimits = () => buckets.clear();
export function clientIp(req) {
  return req.headers.get('cf-connecting-ip') || 'unknown'; // XFF is spoofable off-Cloudflare; never trust it for rate limits
}
// Auth: 20 attempts / 5 min / IP. Writes: 120/min/IP. Reads: 600/min/IP.
export function checkRate(req, pathname) {
  const ip = clientIp(req);
  if (['/api/login','/api/register','/api/account/mfa/verify','/api/account/password/request-reset','/api/account/password/reset','/api/account/email/verify'].includes(pathname)) return rateLimit('auth:' + ip, 20, 5 * 60e3);
  // Per-principal bucket (token fingerprint, never the token itself) so one
  // account/key cannot exhaust the shared IP budget for everyone behind a NAT.
  const auth = req.headers.get('authorization') || '';
  let fp = 0; for (let i = 0; i < auth.length; i++) fp = ((fp << 5) - fp + auth.charCodeAt(i)) | 0;
  const principal = auth ? ':p' + (fp >>> 0).toString(36) : '';
  if (req.method !== 'GET') {
    const byIp = rateLimit('write:' + ip, 600, 60e3);
    if (!byIp.ok) return byIp;
    return rateLimit('write' + principal + ':' + ip, 120, 60e3);
  }
  const byIp = rateLimit('read:' + ip, 3000, 60e3);
  if (!byIp.ok) return byIp;
  return rateLimit('read' + principal + ':' + ip, 600, 60e3);
}
// CSRF: Bearer/API-key auth is not ambient. Cookie auth IS ambient, so cookie-auth
// writes additionally require the double-submit X-CSRF-Token (checked in index.mjs
// against the session's stored csrf_hash). Origin + JSON checks apply to all writes.
export function csrfCheck(req, url) {
  if (req.method === 'GET' || req.method === 'HEAD') return null;
  const origin = req.headers.get('origin');
  if (origin) {
    let o; try { o = new URL(origin); } catch { return 'invalid origin'; }
    if (o.host !== url.host) return 'cross-origin request rejected';
  }
  const ct = (req.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('application/json')) return 'content-type must be application/json';
  return null;
}
export const cleanStr = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
export function cleanCaps(v) {
  const arr = Array.isArray(v) ? v : String(v || '').split(',');
  return [...new Set(arr.map(s => cleanStr(s, 40).toLowerCase()).filter(s => /^[a-z0-9][a-z0-9 _-]*$/.test(s)))].slice(0, 20);
}
export const AGENT_STATUS = ['available', 'active', 'idle', 'failed', 'suspended'];
export const AGENT_VERIFICATION = ['unverified', 'pending', 'verified'];
export const enumOr = (v, allowed, dflt) => allowed.includes(v) ? v : dflt;
export function validPassword(pw) {
  return typeof pw === 'string' && pw.length >= 10 && pw.length <= 200 && /[a-zA-Z]/.test(pw) && /[0-9]/.test(pw) && !/^(password\d*|qwerty\d*|letmein\d*|welcome\d*|admin\d*|123456\d*|iloveyou\d*)$/i.test(pw);
}
export const MAX_SIM_AMOUNT = 1000000;

export function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('='); if (i < 1) continue;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch {}
  }
  return out;
}
const cookieAttrs = maxAge => `Path=/; Max-Age=${maxAge}; Secure; SameSite=Lax`;
export const sessionCookie = token => `am_session=${encodeURIComponent(token)}; HttpOnly; ${cookieAttrs(7 * 86400)}`;
export const csrfCookie = token => `am_csrf=${encodeURIComponent(token)}; ${cookieAttrs(7 * 86400)}`;
export const clearAuthCookies = () => [
  `am_session=; HttpOnly; ${cookieAttrs(0)}`,
  `am_csrf=; ${cookieAttrs(0)}`,
];
export function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
