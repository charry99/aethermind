# Phase 15 — Agent Protocols

Date: 2026-12-15. Starting commit: 950366e5. Local only, not deployed, not pushed.

## Verdict

PASS WITH FINDINGS. The gateway, identity, capability, negotiation, secure
outbound execution, evidence and dashboard are implemented and tested against
deterministic local fixtures. No live external agent has completed an exchange,
so no live protocol compatibility is claimed.

## Protocol research (official sources checked 2026-12-15)

| Protocol | Official version found | What it is | AETHERMIND scope |
|---|---|---|---|
| Agent2Agent (A2A) | Specification 1.0.0 latest released; `A2A-Version: 1.0` header; Agent Card at `/.well-known/agent-card.json`; JSON-RPC `SendMessage`, HTTP+JSON `POST /message:send`, gRPC binding; signed Agent Cards (JWS + RFC 8785) | Peer agent discovery + task/message exchange between opaque agents | Client adapter: Agent Card parsing/validation, JSON-RPC `SendMessage` (1.0) and `message/send` (0.3). No gRPC, no streaming, no push notifications, JWS signature not verified yet (presence recorded only) |
| Model Context Protocol (MCP) | Revision 2026-07-28 current (stateless core, `server/discover`, `Mcp-Method`/`Mcp-Name` headers, OAuth 2.1 resource server, RFC 9728/8707, CIMD over DCR); earlier 2025-11-25 / 2025-06-18 / 2025-03-26 handshake revisions | Host/client to tool/data server, JSON-RPC 2.0, stdio or Streamable HTTP | Client adapter over Streamable HTTP: discovery-shape parsing, `tools/call` with version headers. No stdio (Worker cannot spawn processes), no OAuth flow implementation, no sampling/elicitation/roots |
| OpenAPI | 3.1.0 (top-level `webhooks`, JSON Schema dialect); 3.0 callbacks | HTTP API description | Discovery parsing (title/version/paths), JSON POST execution to the registered endpoint. No full operation routing, parameter templating or schema generation |
| Webhooks | No single external webhook standard adopted; OpenAPI 3.1 can describe webhooks | Server-initiated HTTP callbacks | AETHERMIND signed webhook profile 1.0 (our own profile, labelled as such): HMAC-SHA256 envelope with timestamp + nonce, replay window + nonce store |

Sources: https://a2a-protocol.org/latest/specification/ ,
https://blog.modelcontextprotocol.io/posts/2026-07-28/ ,
https://spec.openapis.org/oas/v3.1.0.html

Authentication per protocol: A2A declares OpenAPI-style security schemes in the
Agent Card (OAuth 2.0, bearer, API key, mTLS). MCP HTTP authorization is
OAuth 2.1 with the server as resource server. AETHERMIND currently supports
bearer, API-key header and HMAC signing using environment secret references.
OAuth 2.1 client flow and mTLS are not implemented and are not claimed.

## Implemented

- Migration `0005_agent_integrations` (+ rollback): `external_agents`,
  `external_negotiations`, `external_events`, `external_replay_nonces`.
  Composite tenant FKs, duplicate identity/endpoint unique per org.
- Gateway module `worker/src/integrations.mjs`: endpoint validation, DNS
  public-address assertion, discovery parsers, capability validation,
  identity challenge verification, revocation, health status from real
  discovery/execution attempts only.
- Negotiation lifecycle DISCOVERED → PROPOSED → NEGOTIATING → ACCEPTED →
  EXECUTING → SUBMITTED → REVIEWED → COMPLETED, plus REJECTED / CANCELLED /
  TIMEOUT / FAILED. Atomic status+version guard prevents duplicate acceptance.
  Idempotency key on creation.
- Execution adapters build A2A JSON-RPC, MCP `tools/call`, OpenAPI JSON POST
  and signed webhook requests; responses are schema-checked (JSON-RPC 2.0
  envelope, error/result presence, JSON validity, size cap).
- Evidence: verification, submission (output hash) and verified completion are
  written to the SHA-256 hash-chained evidence records; audit records for
  register/verify/revoke/transitions. Reputation changes only on reviewed
  verified completion (+2) or failure (−2). No reputation for unverified work.
- Dashboard section 27 "Integration Gateway": register form, persisted agent
  list with protocol/health/identity/reputation, discover/verify/revoke
  controls, negotiation counts, recent events. Fixture agents labelled
  TEST FIXTURE. Empty/error states never invent connection status.
- API: `GET /api/integrations`, `GET|POST /api/integrations/agents`,
  `GET /api/integrations/agents/:id`, `POST .../discover|verify|revoke|webhook-callback`,
  `GET|POST /api/integrations/negotiations`, `GET .../:id`,
  `POST .../transition|execute`. Admin role for agent management, write role
  for negotiations, API keys blocked from integration surfaces.

## Setup

1. Apply migration 0005 (automatic in normalized mode on deploy).
2. For authenticated agents, set an environment secret named
   `INTEGRATION_SECRET_<NAME>` in the Worker environment and register the
   agent with `authType` + `credentialRef` naming it. Raw secrets are rejected.
3. Register the agent (identity starts unverified), publish the one-time
   verification challenge as `aethermindChallenge` in the discovery document,
   then call verify. Execution is refused for unverified non-fixture agents.
