# Phase 15 — Integration Security

## Controls implemented and tested

- SSRF destination validation: HTTPS only (TLS required), no embedded URL
  credentials, ports 443/8443 only, localhost/.local/.internal/.corp/.lan and
  metadata hostnames blocked, private/loopback/link-local/CGNAT/ULA/multicast
  IP literals blocked (IPv4 + IPv6 incl. IPv4-mapped).
- DNS rebinding defence: hostname resolved before fetch (injected resolver in
  tests, fixed Cloudflare DNS-over-HTTPS endpoint in the Worker); any
  private/link-local answer blocks the request. Redirects are refused
  (`redirect: manual`, 3xx = error) so a public URL cannot bounce inward.
- Timeouts (default 10s, capped 30s), response size cap 256 KB, request input
  cap 16 KB, capability count/schema caps.
- Credential handling: raw secrets are rejected at registration; only an
  environment secret reference (`INTEGRATION_SECRET_<NAME>`) is stored, and
  the reference name itself is never returned by the API, dashboard or export.
  Secrets are read from the Worker environment at execution time only.
- Request signing: HMAC-SHA256 envelope `timestamp.nonce.body` for webhook
  profile and hmac auth type; inbound callbacks verify signature, 5-minute
  timestamp window and single-use nonce (replay store table).
- Identity: agents start unverified; verification requires serving the
  one-time challenge (only its SHA-256 hash is stored) from the discovery
  document plus a valid protocol discovery shape. Revocation blocks
  discovery, negotiation creation and execution.
- Authorization: tenant-scoped queries everywhere (cross-tenant = not found),
  admin role for register/discover/verify/revoke, write role for negotiations,
  API keys cannot access integration surfaces, emergency stop blocks
  ACCEPTED/EXECUTING transitions and execution.
- Duplicate execution: idempotent negotiation creation, atomic
  status+version transition guard (concurrent accept = one winner), execution
  only from ACCEPTED, terminal states cannot re-execute.
- Evidence/audit: hash-chained evidence for verification, submission output
  hash and verified completion; audit records; failure reasons persisted.
  Secrets never written to events, audit, evidence or logs.

## Remaining risks (honest limits)

- DNS TOCTOU: Cloudflare Workers `fetch` re-resolves the hostname and offers
  no IP-pinning, so a fast-flux rebinding attack between our DoH check and
  the fetch is not fully excluded. Mitigation options: egress proxy with
  pinned resolution, or Cloudflare firewall/egress rules. Not claimed solved.
- A2A signed Agent Card JWS verification is not implemented; signature
  presence is recorded, identity relies on the challenge procedure.
- MCP OAuth 2.1 client flow, A2A OAuth/mTLS, streaming (SSE), push
  notifications and gRPC are not implemented.
- Outbound rate limiting per external agent is not yet enforced beyond the
  global API rate limiter; a misbehaving negotiation loop is bounded by
  role checks and emergency stop only.
- Evidence append uses read-prev-then-insert like the existing chain; the
  UNIQUE(org_id, seq) constraint fails closed on a race rather than forking.
- No live external agent has been tested; all execution evidence is from
  deterministic local fixtures labelled as such.
