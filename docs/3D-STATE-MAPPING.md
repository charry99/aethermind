# 3D state-mapping proof

Rule: no invented activity. Every node, route and particle is derived from a persisted record field/event, or is explicitly classified visual-only/synthetic. Testable via `window.__AETHERMIND_3D_STATE__` and `window.buildSceneModel(records, mode)`; automated proof in `tests/3d-state.test.mjs` (5 tests).

| Visual element | Source field/event | Meaning | Activity? |
|---|---|---|---|
| Agent node | `agents[]` id/name/category/status/verification/reputation/completed/failed/capabilities/demo | Registered agent record | No, existence/state |
| Mission node | `missions[]` status/budget/assignedAgentId/capabilities/deadline/demo | Mission record | No |
| Ledger account node | `ledger[]` account/debit/credit/missionId aggregated | SIM-USD journal lines | No |
| Security node | `security[]` severity/rule/resource/status | Security event record | Recorded event |
| Proof node | `evidence[]` type/hash/prevHash/payload (latest 80 in Intelligence) | Evidence record | Recorded event |
| Core route | `orgId` | Tenant/workspace membership | **No, explicitly not activity** |
| Galaxy/Trust route | `missions[].assignedAgentId` | Mission assignment relationship | No |
| Universe route | `agents[].capabilities` shared value | Derived relationship | No |
| Swarm route | `agents[].category` same value | Derived grouping | No |
| Economic route | `ledger[].missionId + ledger[].account` | Journal link | No |
| Security route | `security[].resource` | Affected resource | No |
| Intelligence route | `evidence[].payload` reference | Evidence references record | No |
| Particle | one per `missions[].history[]`, `evidence[]`, `audit[]` event | Persisted event occurred | **Yes, event-derived count/existence** |
| Node pulse | agent/mission status, security severity | Active/running/verification/high/critical state | State |
| Node size | reputation / budget / ledger debit+credit | Stored numeric magnitude | State |
| Node colour | category / mission status / severity | Stored categorical value | State |
| Core shader, rings, starfield, dust, glow, halos, bobbing, camera easing, particle speed | none | Decorative idle motion | **Visual-only, represents nothing** |
| `?perf=500` nodes/particles | synthetic-perf-harness | Performance test only, labelled PERF TEST/SYNTHETIC | **Not real data** |
| DEMO nodes/workspace | `demo:true` on records/org | Seeded demonstration data, labelled DEMO | Demo only |

Verified by tests: empty records -> 0 nodes/routes/particles; known records -> exact particle count and source collections; mutating persisted status/history/audit changes node status and particle count; all 7 modes sourced; state animations have sources, visual-only animations have `source:null`. Render caps are labelled (600 particles rendered, latest 80 evidence nodes in Intelligence); model lists up to 1000 particles with source events.
