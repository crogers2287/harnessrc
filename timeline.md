# Timeline

Per-request log for this repo. Work before 2026-11-20 is recorded in `git log`
(182 commits up to 0a374c8, version 0.1.41).

## 2026-11-20

### REQ-001 — Web UI redesign and cross-harness session handoff

Source: Relay chat paste — "the web UI sucks … overlapping text, overlapping
windows … I accidentally restarted [St. Charles Tile Estimator] with Codex …
when I try to go back … it doesn't give me the option … create a compaction
report on the prior session and then use prompt master to continue that
session in the next harness."

#### Items

| Item                                                                        | Status         | Evidence                                                                                                       |
| --------------------------------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------- |
| 1. Unstick St. Charles Tile Estimator                                       | 🟡 fixed       | Uncertain swap receipt reconciled to started (read-only receipt check). Queue still paused, left for the user. |
| 2. Continue in another harness (LLM handoff report → prefilled new session) | 🟡 fixed       | `packages/testing/src/handoff.test.ts` 3/3; full suite 235/235; typecheck and eslint clean                     |
| 3. Web UI redesign (overlapping text/windows)                               | 🔴 outstanding | —                                                                                                              |

#### Files modified

- apps/gateway/src/handoff.ts — transcript, report brief, digest fallback, continuation prompt
- apps/gateway/src/helper.ts — `summaryConnection()`
- apps/gateway/src/server.ts — `POST /api/sessions/:id/handoff`
- apps/web/src/ProviderSwap.tsx, SessionActions.tsx, style.css — handoff button, labels
- docs/PROVIDER_SWAP.md — handoff section
- tests/e2e/mobile.spec.ts — renamed button

**REQ-001 status: IN-PROGRESS.**
