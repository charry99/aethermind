# AETHERMIND backend audit — initial findings (2026-12-15, pre-upgrade)

Scope inspected: `worker/src/{index,core,db,security,schema-sql}.mjs`, `db/` (migrate,
sqlite-adapter, migrations/0001 + rollback), `tests/` (48 tests, all passing at start),
`docs/PHASE12*`, `PHASE13-SECURITY.md`, `PHASES-AND-LIMITATIONS.md`.
Frontend (`public/index.html`) and README were not audited for changes and are not edited.

## What exists and works
- Two data modes. Legacy: whole-store JSON entity rows in D1 (`aethermind_entities`),
  loaded/saved as one atomic batch per write. Normalized (deployed per Phase 12 doc,
  `AETHERMIND_DATA_MODE=normalized`): entity-level repository `worker/src/db.mjs` over
  20 normalized tables (migration 0001), composite FKs carrying `org_id`, optimistic
  version checks, idempotency keys, integer SIM-USD minor units, hash-chained evidence
  with unique `(org_id, seq)`, session expiry/revoke/rotate, PBKDF2 passwords,
  rate limiting + CSRF/origin checks + security headers (Phase 13).
- Routes (20): health, register, login, logout, session rotate, revoke-all, me, stats,
  agents GET/POST, missions GET/POST, missions/transition, swarm/run, ledger GET/POST,
  evidence GET, security GET + scan, audit GET, licenses GET, whitelabel POST,
  emergency-stop POST. Tenant check (`canAccess`) before every org-scoped route.
- Mission state machine (`MISSION_FLOW`) already names cancelled/expired/failed/
  rejected/disputed/suspended, but only via the generic transition endpoint.
- Local parity: `db/sqlite-adapter.mjs` (node:sqlite) mirrors the D1 interface; tests
  run the real repository and Worker fetch handler against it.

## Gaps found (backend)
1. Agents: no profile read by id, no update route (repo `updateAgent` exists, unrouted,
   unvalidated enums, no audit), no suspend/unsuspend, no availability, no permissions.
2. Missions: no detail route, no update, no named cancel/reject/dispute/expire/fail/retry
   actions, no retry counter, no history/logs routes (events exist in DB only),
   no dependencies between missions/workflows, no assignment change.
3. No negotiation or alliance records between agents.
4. Reputation: single integer + events table; no breakdown endpoint.
5. Evidence: list + chain verify only; no downloadable report.
6. Ledger: `refund-sim` kind exists in CHECK but no refund/reversal operation, no link
   from a refund to the journal it reverses, no per-journal read.
7. Org: no member list, no role change/remove, no invites. Roles exist in schema only.
8. Usage/entitlements: edition limits partly enforced (agent count); no usage endpoint,
   no entitlement view, licenses read-only (no activation, no expiry handling).
9. No subscription architecture at all (plans, status lifecycle) — must stay config-only,
   no payment provider, no charges.
10. No API keys (hashed, scoped, revocable) for programmatic access.
11. Settings: white-label only; no general org/user settings.
12. Admin: no platform-role concept; org owner/admin is the only privilege tier, so there
    is no safe cross-tenant admin surface.
13. Search: agent search only; no tenant-wide search across missions/evidence/members.
14. Validation holes: `updateAgent` writes raw status/verification strings; mission
    deadline unvalidated; no priority; body fields largely trusted after cleanStr.
15. Legacy mode has none of the above either, and whole-store save can lose concurrent
    writes (documented). New APIs should target normalized mode; legacy must keep
    working unchanged for existing routes.
16. `schema-sql.mjs` embeds migration 0001 as a string and a test asserts equality with
    the .sql file; any new migration needs the same treatment or the Worker cannot
    apply it on D1.

## Constraints for the upgrade
- Additive, versioned migration (0002) + rollback; never edit 0001 (checksum guard).
- Preserve every existing route/response shape. SIM finance only. No payments, no
  deploy, no secrets, no fabricated data. Tenant isolation on every new query,
  validation + audit + idempotency on writes, emergency-stop respected.
- Platform admin must not be self-grantable through any API.

## Upgrade implemented after this audit (same pass, local only, not deployed)
Migration `0002_backend_upgrade` (additive tables/columns + rollback; embedded in
`worker/src/schema-sql.mjs` as SCHEMA_0002, applied by the Worker in normalized mode and
by `db/migrate.mjs` CLI). New module `worker/src/upgrade.mjs`; routing in
`worker/src/index.mjs`. Legacy mode: existing routes unchanged, upgrade routes 501.
All org-scoped routes require membership; viewer/auditor are read-only on upgrade
writes; owner/admin gate members/invites/api-keys/settings/subscription/licenses;
platform admin requires `users.platform_role='platform-admin'` set directly in DB by
the operator (no API can grant it). API keys (`amk_…`, SHA-256 hashed, scopes
read/write, revocable, tenant-bound) work as Bearer auth except admin/invite/settings-me
and key/invite/subscription/license management. Writes are validated + audited;
creates accept `Idempotency-Key`; emergency stop blocks negotiations, mission retry and
ledger refunds (via journal posting). Subscriptions/licenses are config only:
`payment_status='none'`, provider null, no charges. Finance remains SIM-USD.

New APIs (all take `orgId` query or body unless noted):
- Agents: GET/PATCH `/api/agents/:id`, POST `…/suspend|unsuspend|availability`,
  GET/PUT `…/permissions`, GET `…/reputation`
- Missions: GET/PATCH `/api/missions/:id`, POST `…/cancel|reject|dispute|expire|fail|retry`,
  GET `…/history`, GET/POST `…/logs`, GET/POST/DELETE `…/dependencies`,
  GET/POST/DELETE `/api/workflows/dependencies` (cycle-checked; running blocked until
  dependencies approved/settled)
- POST/GET `/api/negotiations`, GET `/api/negotiations/:id`, POST `…/accept|reject|counter|expire|cancel`
- POST/GET `/api/alliances`, GET `/api/alliances/:id`, POST `…/suspend|activate|end`
- GET `/api/evidence/report?format=json|text` (attachment download, chain verified)
- POST `/api/ledger/refund`, GET `/api/ledger/:tx`
- GET `/api/org`, PATCH `/api/org`, GET `/api/org/members`, PATCH/DELETE `/api/org/members/:userId`,
  GET/POST `/api/org/invites` (token shown once, hashed, 7-day expiry, email-bound),
  POST `/api/org/invites/:id/revoke`, POST `/api/org/invites/accept` {token} (no orgId)
- GET `/api/usage`, GET `/api/entitlements`, GET/POST `/api/licenses` (activation code
  shown once, hashed), POST `/api/licenses/activate` {code}
- GET/POST `/api/subscription`, POST `/api/subscription/cancel` (config only)
- GET/POST `/api/api-keys` (secret shown once), POST/DELETE `/api/api-keys/:id[/revoke]`
- GET/PUT `/api/settings`, GET/PUT `/api/settings/me` (no orgId)
- GET `/api/search?q=&types=agents,missions,members,evidence,negotiations,alliances`
- Admin: GET `/api/admin/overview|orgs|users`, POST `/api/admin/orgs/:id/suspend|activate`,
  POST `/api/admin/users/:id/suspend|activate` (suspend revokes sessions; suspended org
  returns 403 to members)

Defects fixed along the way: sqlite adapter batch queue stayed rejected after a failed
batch, poisoning every later batch; `updateAgent` accepted raw status/verification
strings; mission deadline unvalidated; CSRF check covered POST only (now all writes).

Limits: normalized mode only for new APIs; invite/license/api-key secrets shown once and
no email is sent; partial ledger refund only for two-entry journals; retry cap 5;
evidence report capped at latest 100 records (existing list limit); rollback drops 0002
tables but leaves additive columns inert; D1 behaviour of 0002 untested live (no deploy
in this pass); platform-admin grant is a manual DB operation by design.
