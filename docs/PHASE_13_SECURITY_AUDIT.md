# AETHERMIND Phase 13 — Independent Security & Reliability Audit

Date: 2026-12-15 · Scope: local repo at commit d9359e72 + live staging architecture (read-only; staging not modified, nothing deployed, nothing pushed)
Checkpoint: `checkpoints/pre-phase13-audit-20261215.tgz` SHA-256 `55febf17505da8d81c97e854e1ed216abd88fc1ac78bd7a4ffc4e3cfc7fb9077`
This is an internal independent-style audit. It is **not** an independent audit certification.

## 1. Executive summary

**Verdict: PASS WITH FINDINGS**

Baseline 63/63 tests passed, but attack testing found 3 High privilege-escalation flaws that the existing suite missed. All 3 are fixed locally with regression tests. Final suite: **68/68 pass, 0 fail, 0 skipped**. Coverage (Node experimental, backend+legacy core): **93.82% lines, 72.80% branches, 85.79% functions** (frontend `public/index.html` not instrumented).

No Critical findings. No cross-tenant data leak in normalized mode. No real-fund/mainnet/payment path exists; finance is SIM-USD only, enforced in schema (`currency='SIM-USD'`, `simulation=1` CHECKs).

Not production-ready: Medium findings remain (below), plus no MFA/password-reset/email-verification, per-isolate rate limiting, localStorage session token + CSP `unsafe-inline`, no external monitoring, no load test, dependency advisory check blocked in this environment (`npm audit` 403 policy_denied — not claimed clean).

## 2. Architecture and trust boundaries

- Frontend: single-file `public/index.html` (1,910 lines), Orbitron/Inter bundled, Three.js vendored, Bearer token in localStorage.
- Worker: `worker/src/index.mjs` route/method allowlist, rate limit, CSRF origin+JSON check, normalized D1 path (`db.mjs`, `upgrade.mjs`) and legacy entity-store path (`core.mjs`). Local Node server `src/server.js` + `src/core.js` is a weaker parallel implementation.
- DB: Cloudflare D1, migrations 0001/0002 (+ new 0003), composite FKs `(org_id,id)`, CHECK constraints, unique indexes for settlement/idempotency/evidence seq.
- Trust boundaries: unauthenticated → session/API-key auth → tenant membership+role → org admin → platform admin (DB-only `platform_role`). API keys are tenant-scoped credentials. Demo account is public.
- No server-side outbound fetch of user URLs (no SSRF surface), no WebSocket/streaming, no payment/blockchain provider.

## 3. Findings (confirmed, reproduced in isolated in-memory SQLite)

### High — fixed
1. **Read-only roles could write via base routes.** Viewer/auditor got 201/200 on POST agents/missions/ledger/security-scan/transition/swarm; `needWrite()` only ran in `dispatchUpgrade`. Fix: write-role gate for all tenant writes in normalized + legacy paths (`worker/src/index.mjs`). Regression: `tests/phase13-audit.test.mjs` viewer test (403 on 5 routes).
2. **Org admin could self-promote to org-owner and remove original owner.** Fix: only org-owner can grant/change/remove org-owner; actor role re-checked in `setMemberRole`/`removeMember` (`worker/src/upgrade.mjs`). Regression test added.
3. **API keys inherited creator's org-admin power; suspension didn't revoke them.** Write key could patch members, org settings, create enterprise license, toggle emergency stop; read key could list keys/invites/members; suspended creator's key still worked. Fix: API keys blocked from all admin surfaces, `needAdmin` rejects keys, `userForApiKey` checks creator status + membership + org status, platform suspension revokes creator keys. Regression test added.

### Medium — fixed
4. **Public demo was full org-owner** (creds in page; could mint API keys/invites). Fix: demo operator downgraded to viewer on seed and on every request for existing demo org; its keys/invites revoked. Demo is now read-only. Regression test added. Note: takes effect on next deploy; live staging still has old behavior until owner approves deploy.
5. **Local Node server weaker + cross-tenant:** no origin/method checks, mutating GETs, global emergency stop (org A blocked org B), whitelabel no role check, served `node_modules`, bound all interfaces. Fix: 127.0.0.1 bind, origin+JSON+method checks, POST-only mutations, org-scoped emergency stop (`src/core.js` `stopped()`), viewer gate, whitelabel admin gate, static public-only, CSP/Permissions headers, legacy session expiry.
6. **Concurrent SIM refunds could over-refund** (read-then-post race, non-atomic link). Fix: migration `0003_refund_claims` atomic reservation (`INSERT ... SELECT ... WHERE claims+legacy refunds+amount <= original`), rollback file, claim released on failure/idempotent replay. Regression: two concurrent 80 refunds on 100 journal → exactly one succeeds, ledger balanced.
7. **Evidence sequence gaps undetected** (verify checked prev_hash+hash only). Fix: seq continuity check. Tail truncation remains undetectable without external anchoring (remaining risk). Regression test added.

### Medium — open (design gates, not fixed here)
8. **Self-issued enterprise license / subscription plan** by org admin, no payment/approval. Documented staging behavior; unsafe if entitlements gate anything real. Phase 14: platform-issued licenses only.
9. **Invite acceptance trusts unverified email** (registration has no email verification). Attacker still needs the invite token, so risk is token-leak + pre-registration. Phase 14: email verification.
10. **Rate limiting per-isolate, IP-based, XFF fallback off-Cloudflare; no per-account lockout.** Behind Cloudflare `cf-connecting-ip` is authoritative. Phase 14: Cloudflare rate rules + account lockout.
11. **Session token in localStorage + CSP `unsafe-inline`** (inline script/style in single-file frontend). Any future XSS = session theft. Phase 14: extract inline JS, nonce/hash CSP, consider HttpOnly cookie sessions.
12. **Entitlement enforcement partial:** agent/seat limits enforced (seat now counts pending invites; accept re-checks), mission limit now enforced; but edition features not gated per-route, license expiry doesn't downgrade edition, limit races remain read-then-insert.

### Low — fixed
13. Agent `verification:'verified'`/`demo:true` self-assertable → forced unverified/non-demo unless internal trusted seed. Mission-count limit enforced. Registration timing (hash before existence check). Ledger entry amount safe-integer + cap (was `|0` overflow). Backup/data/checkpoint files chmod 600.

### Low / informational — open
14. PBKDF2-HMAC-SHA256 100k iterations (OWASP suggests 600k), password floor 10 chars, no MFA/reset. Unbounded list endpoints (ledger/missions/agents/search). Unlimited keys/invites/sessions within rate limit. Lockfile metadata stale (version/`^` range vs exact pin). Only dependency `three@0.170.0` exact-pinned, vendored copy hash-identical; advisory status unverified (audit endpoint blocked).
15. Frontend: XSS sinks escaped (`esc`/`escAttr`), no unescaped user-field sink found; inline `onclick` with entity-encoded IDs is fragile but IDs are server-generated. 3D state mapping verified by `tests/3d-state.test.mjs` (particles only from persisted events, decorative motion `source:null`, DEMO/perf synthetic labelled). WebGL fallback list present; reduced-motion honored; 500-node perf previously 17 FPS SwiftShader, no thousands claim. Token storage is finding 11.

## 4. Verified controls

PBKDF2+salt, constant-time compare, generic auth errors, dummy-hash login timing, 256-bit hashed session tokens, 7-day expiry, revoke/rotate/revoke-all, suspended-user blocking, hashed one-time invite/API-key/license secrets, tenant membership+role per request, cross-tenant 403, org suspension, composite FKs, platform-admin DB-only + keys excluded + self-suspend blocked, CSRF origin/JSON, method allowlist, 64KB body cap, security headers API+static, parameterized SQL, LIKE escaping, enum/cap validation, generic 500s, mission lifecycle + version/status-guarded transitions, duplicate settlement unique index, idempotency keys, swarm simulation labelled, double-entry balanced journals, evidence hash recompute + tamper detection, emergency stop blocks mission create/running/settled/swarm/ledger, migration checksum/idempotency, backup drill PASS (98 rows, FK violations 0).

## 5. Test results

- Baseline: 63/63. Final: **68/68 pass, 0 fail, 0 skipped** (`npm test`, includes new `tests/phase13-audit.test.mjs` 5 tests).
- Coverage: 93.82% lines / 72.80% branches / 85.79% functions (backend+legacy; frontend uninstrumented).
- Existing tests updated for intentional behavior change: viewer denial now 403 (was 400), public demo read-only, legacy emergency stop org-scoped.

## 6. Git diff summary (vs checkpoint; repo working tree is untracked locally, nothing committed/pushed)

Modified: `package.json`, `src/core.js`, `src/server.js`, `worker/src/db.mjs`, `worker/src/index.mjs`, `worker/src/schema-sql.mjs`, `worker/src/upgrade.mjs`, `tests/audit-upgrade.test.mjs`, `tests/core.test.js`, `tests/phase12.test.mjs`.
Added: `db/migrations/0003_refund_claims.sql`, `db/migrations/0003_rollback.sql`, `tests/phase13-audit.test.mjs`, this report.
Rollback: restore checkpoint tarball; migration 0003 rollback drops only `ledger_refund_claims`.

## 7. Production-readiness blockers

Deploy of these fixes (owner approval, fresh D1 backup, apply 0003, live verify — live staging still runs pre-fix code including High findings 1–3 and demo-owner), email verification, MFA/password reset, global rate limiting/lockout, CSP without unsafe-inline + session storage redesign, platform-issued licensing, monitoring/alerting, load + real-GPU perf testing, dependency advisory verification, independent external audit.

## 8. Recommended Phase 14 scope

1. Deploy Phase 13 fixes to staging with backup + live attack re-test.
2. Email verification + password reset + MFA (TOTP), account lockout, Cloudflare rate rules.
3. Extract inline frontend JS/CSS; nonce CSP; HttpOnly Secure SameSite session cookies + CSRF tokens.
4. Platform-issued licenses; edition feature gating; license-expiry downgrade; atomic limit enforcement.
5. Pagination on list endpoints; per-org caps on keys/invites/sessions; PBKDF2 600k or Argon2id where available.
6. Evidence external anchoring (periodic signed head hash) for tail-truncation detection; audit-log hash chain.
7. Monitoring, alerting, load test, real-GPU 3D perf, dependency scanning in CI.
8. Independent external security audit before any production/real-fund claim.

## Reliability + frontend audit (independent sub-audits, same day)

Additional confirmed findings, fixed locally unless marked open:

- **High fixed: migration 0002 partial-apply outage.** Bare `ALTER ADD COLUMN` + separate migration-row insert made crash/rollback re-apply fail `duplicate column`, and migrations+seed ran per request. Fix: skip existing columns, migration row in same batch, per-isolate init cache, seed race returns null. Residual: first request per isolate still runs checks.
- **High fixed: version-conflict side effects.** Mission update assignment/audit, negotiation/alliance audit, org-settings rename/audit committed despite 409. All side statements now guarded by post-update version/status existence.
- **High fixed: legacy mode concurrent write loss** (10 creates, 1 survived) and rollback divergence. Legacy entity mode is now read-only (login allowed, writes 501); normalized mode required for writes.
- **High fixed: emergency-stop TOCTOU** on mission create, running/settled transition, swarm, ledger: guard is inside the atomic write (`emergency_stop=0` existence), side rows guarded by parent existence. Scope note: agent create, mission edit, draft→published, negotiation/alliance remain allowed while stopped (documented behavior, not execution/payment).
- **High fixed: frontend inline-handler encoding.** `escAttr` entity-encoded quotes, which browsers decode before JS parse. Now IDs in handler context are restricted to `[A-Za-z0-9_-]`; server IDs already match. Unescaped license edition/status escaped; CSV formula injection neutralized.
- **Medium fixed:** evidence report silent truncation (now `count` = chain total, `returned`, `truncated` flag); legacy local evidence verify recomputes hashes + timestamp consistency; swarm/settlement on terminal missions blocked; reputation credited once per mission (dispute loop no longer farms); last-owner demotion guard atomic; swarm idempotent replay before stop check.
- **Open Medium:** evidence tail-truncation/full-rewrite undetectable without external anchor; idempotency concurrent same-key can 500 and key reuse lacks payload fingerprint; limit races (agents/invites/seats), dependency-cycle race, session-rotation race; evidence append not atomic with transition/swarm; legacy→normalized migration partial-commit/session-resurrection (one-time tool, run offline with backup); backup drill passes truncated backups (verify manifest/integrity before restore); frontend WebGL module-load fallback, GPU texture leak per redraw, unbounded DOM renders, all-or-nothing loadAll stale display, invalid-payload crashes, filtered nodes still glow/emit packets, selection index not remapped, reduced-motion 3D preference on reload, particle/route mapping overclaims (model count vs rendered, trust route source label, substring evidence linking, security mode empty-state bodies).
- **Open Low:** finance numeric truncation edges, constraint gaps under direct SQL, splitSql string-literal edge, O(n) evidence verify per stats call.

Verdict remains **PASS WITH FINDINGS** for staging/simulation scope: no unresolved Critical/High in the configured normalized path after local fixes; open Mediums block production/enterprise claims. Fixes are local only until owner-approved deploy + live retest.
