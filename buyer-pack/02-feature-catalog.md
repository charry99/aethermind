# Feature Catalog

Status key: LIVE = on staging Phase 17. LOCAL = built and tested, not deployed.

## Workspace and identity (LIVE)
- Register/login, multi-tenant organizations, roles (owner/admin/member/viewer/auditor), invites
- Tenant isolation enforced in SQL composite foreign keys and API checks (cross-tenant 403/404)
- Demo workspace labelled DEMO, read-only. Real workspaces start empty
- MFA TOTP with hashed single-use recovery codes, account lockout, session list/revoke
- Password reset and email verification token flows (delivery provider buyer-configured)

## Agents (LIVE)
- Registry, profile, Agent DNA, capabilities, availability, suspend, permissions
- Discovery/search with pagination, reputation from reviewed verified outcomes only
- External agent registration with identity challenge, unverified until proven

## Missions and economy (LIVE)
- Lifecycle: draft, published, matched, accepted, running, submitted, verification, approved, settled
- Cancel, reject, dispute, expire, fail, retry, dependencies, history, logs
- Negotiations and alliances, deterministic swarm simulation (labelled, local only)
- SIM-USD escrow ledger: integer minor units, balanced journals, duplicate settlement blocked
- Refund claims with atomic reservation. Simulation only, no real money moves

## Trust (LIVE)
- SHA-256 proof vault hash chain, evidence reports, tamper detection tests
- Trust graph and reputation views from persisted records
- Human governance, emergency stop blocks mission creation and external execution

## Platform (LIVE)
- Licensing editions, entitlements, usage, white-label config, hashed scoped API keys
- Subscription config only: provider and price null, charges nothing
- Org export (secrets excluded), deletion request safeguard, search, platform admin
- Durable execution jobs: idempotent enqueue, atomic claim, lease/heartbeat, fencing, dead-letter
- API v1 alias, health live/ready, request IDs, per-principal and per-IP rate limits

## Integration gateway (LIVE, fixture-tested)
- A2A Agent Card, MCP discovery, OpenAPI and signed-webhook parsers
- SSRF defenses: HTTPS only, private/metadata hosts blocked, DNS public-address check,
  redirect refusal, timeout, 256KB response cap, HMAC signing, replay nonce store
- Negotiation lifecycle DISCOVERED to COMPLETED with atomic duplicate-accept guard
- No live external agent contacted. No live compatibility claim

## Email delivery (LOCAL, Phase 18)
- Durable outbox, retry backoff, idempotency keys, encrypted retry payload
- Svix-signed delivery/bounce webhooks, suppression list, truthful sent states
- Needs buyer Resend secrets. No live send proven

## Observability (LOCAL, Phase 19)
- Persisted request metrics, error events, deep readiness, 7 alert rules with dedupe
- Synthetic checks, backup ledger and drill automation, admin ops dashboard
- Alert webhook unconfigured by default, never claimed sent

## 3D universe (LIVE)
- Seven modes: Universe, Mission Galaxy, Swarm Lab, Trust, Economic, Security, Intelligence
- Nodes/routes/particles map to persisted fields/events (docs/3D-STATE-MAPPING.md)
- Search, filter, inspect, focus, fullscreen, reduced-motion, WebGL fallback
