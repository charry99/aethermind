# Phase 15 — Compatibility

Compatibility claims below are limited to what the deterministic fixture
tests in `tests/phase15.test.mjs` actually exercised. Nothing here claims a
live external integration.

| Surface | Version | Tested | Not tested / not implemented |
|---|---|---|---|
| A2A Agent Card parsing | 1.0 (required fields, JSONRPC/HTTP+JSON interface, skills → capabilities) | Fixture card parse, missing-field rejection, version mismatch rejection | JWS signature verification, extended card, registries |
| A2A execution | 1.0 `SendMessage`, 0.3 `message/send` request build | Fixture JSON-RPC request shape + `A2A-Version` header, result/error parsing | Streaming, push notifications, gRPC, multi-turn, artifacts/files, OAuth/mTLS |
| MCP discovery shape | 2026-07-28 `server/discover`-style result, ≤2025-11-25 initialize-style result | Fixture parse, unsupported version rejection | Live handshake/discover call, session handling |
| MCP execution | 2026-07-28 `tools/call` + `Mcp-Method`/`Mcp-Name`/`MCP-Protocol-Version` headers, `_meta` | Request build path via adapter code, JSON-RPC response validation | stdio transport, OAuth 2.1 flow, sampling/elicitation/roots, SSE streams |
| OpenAPI discovery | 3.1 / 3.0 document shape | Fixture parse, unsupported version rejection | Operation routing, parameter templating, full JSON Schema validation |
| Signed webhook profile | AETHERMIND 1.0 (own profile) | HMAC envelope sign/verify, tamper, expiry, replay nonce | Interop with third-party webhook schemes (e.g. Standard Webhooks) not claimed |
| Identity verification | Discovery challenge | Fixture challenge success/failure, unverified execution refusal | Domain-control proofs (DNS TXT), DID, signed-card trust chains |

## Test evidence

- `tests/phase15.test.mjs`: 8 tests covering migration idempotency/rollback,
  SSRF + DNS rebinding + redirect refusal, discovery parsers, registration
  secret rules + identity verification, negotiation lifecycle + duplicate
  acceptance + fixture execution + verified-only reputation, emergency stop /
  unverified / cross-tenant / malformed response / TLS failure / timeout,
  signed webhook replay protection, and Worker API gates.
- Full suite result is recorded in the Phase 15 report to the owner.

## Next steps before any live claim

1. Deploy to staging with owner approval, apply migration 0005, retest live.
2. Connect one real external A2A or MCP agent in a sandbox org, complete
   discovery → verify → negotiate → execute → review with evidence recorded.
3. Add per-agent outbound rate limits and JWS Agent Card verification.
4. Independent security review of the SSRF/TOCTOU posture before production.
