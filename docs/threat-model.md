# ILN Protocol Threat Model

This document covers the protocol-wide attack surface for Invoice Liquidity Network across the SDK, frontend, API layer, and governance process.

It complements the smart contract threat model maintained with the Soroban contracts. Contract-specific risks such as authorization logic, state transitions, and on-chain invariants should be reviewed alongside this document before audit.

This document is part of a deliberately structured set of security-adjacent
documents. For the security documentation map, the unified disclosure policy,
and the reporter-facing entryway, see [Security](../SECURITY.md),
[Security Guide](./security-guide.md), [Security](./security.md), and
[Vulnerability Disclosure](./vulnerability-disclosure.md).

## Scope

In scope:

- SDK consumers and package dependencies
- Browser frontend and wallet integration
- API and indexer services built on Horizon or Stellar RPC
- Governance and maintainer workflows
- Protocol users interacting with invoices, liquidity positions, and payouts

Out of scope:

- Low-level consensus or validator compromise on Stellar
- Physical compromise of user devices
- Bugs that exist only inside the smart contract implementation and do not affect off-chain systems

## Assumptions

- Users sign transactions locally in a wallet or local key management flow.
- Off-chain services can observe and index on-chain events, but they must not be trusted as an authority for balances or final state.
- Every API response, SDK input, and frontend wallet connection should be treated as attacker-controlled until validated.

## Threat Summary

| Layer | Attacker model | Attack vector | Current mitigation | Residual risk |
| --- | --- | --- | --- | --- |
| SDK | Malicious dependency, compromised npm package, or attacker-controlled host app | Dependency injection, prototype pollution, monkey-patched globals, or crafted XDR/transaction objects passed into SDK helpers | Prefer typed helpers, keep transaction construction small and explicit, validate payload shapes before encode/sign, pin dependencies in lockfiles, review transitive dependencies | A compromised application can still misuse the SDK or sign a bad transaction if it trusts unvalidated input |
| SDK | Network attacker or malicious integration partner | XDR manipulation between simulation, signing, and submission | Build/sign/submit from the same validated transaction object, re-decode or re-simulate before submission where practical, reject unexpected source accounts, fees, time bounds, and memo fields | Users can still be tricked into signing a transaction that is syntactically valid but economically harmful |
| Frontend | Malicious browser extension, injected script, or spoofed wallet provider | Wallet injection attacks, fake provider objects, UI redress, or DOM tampering | Owned by the frontend repository ([ILN-Frontend](https://github.com/Invoice-Liquidity-Network/ILN-Frontend)), not this one: CSP, provider detection and signing preview are its controls — see TM-2.1 in [Mitigation evidence](#7-mitigation-evidence-machine-checked) | Browser extension compromise remains a high-impact client-side risk |
| Frontend / API | Cross-site attacker | Clickjacking, open redirect abuse, or form/iframe abuse | API services in this repository refuse framing (`X-Frame-Options: DENY`, `frame-ancestors 'none'`) — TM-2.3; the frontend's own headers are TM-2.1 | Users can still be socially engineered away from the canonical app URL |
| Frontend | Cross-origin web attacker | CORS misconfiguration or overly permissive credentialed requests | Tight CORS allowlists, no wildcard origins with credentials, server-side auth where needed, separate read-only endpoints from privileged actions | Public read endpoints can still be abused for scraping and traffic amplification |
| API / Indexer | Scripted abuser or botnet | Horizon or RPC query floods, streaming abuse, pagination abuse, cache-busting, or expensive filter permutations | Server-side rate limiting, per-IP quotas, request timeouts, pagination caps, indexed query patterns, and backpressure on streams | Distributed attacks and legitimate high-volume usage can still exhaust shared infrastructure |
| API / Indexer | Attacker trying to manipulate protocol state perception | Feeding stale or partial event data to dashboards, replaying responses, or desynchronising indexers | Source data should be derived from canonical network responses, store cursor/ledger markers, verify latest ledger continuity, and surface freshness metadata | Indexers are still eventually consistent and can lag the chain temporarily |
| API / Indexer | Adversarial client | Horizon RPC abuse via repeated simulation, transaction submission, or event polling | Separate read and write tiers, rate limit simulation and submission, enforce body size limits, log abusive patterns, and prefer self-hosted RPC for critical operations | Public RPC endpoints will always be a shared resource and can be degraded under load |
| API / Indexer | Attacker or oracle provider | Oracle price manipulation, stale price feeds, or price deviation attacks | Cross-reference oracle prices against multiple independent sources, implement circuit breakers for suspicious price deltas, audit oracle provider code and architecture, rate-limit price-update transaction simulation | A sophisticated oracle attack can still exploit windows of time between price updates or coordination failures between oracle sources |
| API / Indexer | Network partition, ledger fork, or chain reorganization | Indexer chain-reorg edge cases, missing ledger continuity checks, partial event ingestion leading to state divergence | Confirmation-depth policy, tip-regression rollback with crash-safe fork decisions, monotonic cursor, hourly reconciliation (TM-3.4). Ledger-hash continuity is **not** implemented (TM-3.4b) | A ledger reorg affecting the indexer before reconciliation can still lead to temporary state divergence and mis-reporting |
| Notifications | Subscriber or network attacker | Webhook SSRF, forged webhook deliveries, or an unauthenticated WebSocket feed | Delivery re-resolves and rejects non-public targets, signs bodies with HMAC-SHA256 — TM-3.5 | WebSocket falls back to a default token when unset (TM-3.5b); integrators must verify signatures |
| Governance | Social engineer, impersonator, or malicious contributor | Phishing maintainers, fake “audit” requests, rogue governance links, or PRs that redirect treasury/control | Publicly documented maintainer list, explicit review requirements, off-channel confirmation for privileged actions, branch protection, and provenance checks for releases | Humans remain vulnerable to pressure, urgency, and impersonation |
| Governance | Internal compromise of a trusted maintainer account | Malicious approvals, poisoned release notes, or misleading issue triage | Require at least two maintainer reviews for security-sensitive changes, use short-lived credentials, and verify release artifacts | A multi-account compromise can still bypass process controls |

## 1. SDK Threat Surface

The SDK is a trust boundary because it often becomes the place where user input is transformed into signed transaction payloads.

### 1.1 Dependency injection and package compromise

Attacker model:

- A malicious npm dependency
- A compromised transitive dependency
- A host application that passes in attacker-controlled extensions or callbacks

Attack vector:

- Overriding globals such as `fetch`, `URL`, or crypto helpers
- Supplying crafted callbacks that mutate requests after validation
- Poisoning transaction builders through unexpected object prototypes or nested fields

Current mitigation:

- Keep the public SDK surface minimal and typed
- Validate all externally supplied payloads before encoding or signing
- Avoid relying on implicit ambient state when building transactions
- Lock dependency versions and review dependency updates carefully

Residual risk:

- If the consuming app is compromised, the SDK can still be used to build and sign a harmful transaction
- Supply-chain compromise can bypass review if package integrity checks are not enforced

### 1.2 XDR manipulation

Stellar transactions and related network objects are represented in XDR, and Horizon exposes XDR fields for transaction data.

Attacker model:

- Network attacker altering data in transit for poorly configured clients
- Malicious integrator feeding manipulated XDR into parsing helpers
- User-interface attacker trying to hide or rewrite transaction details before signature

Attack vector:

- Mutating XDR between simulation, user review, and submission
- Swapping destination, amount, memo, fee, or time bounds inside a serialized envelope
- Replaying stale transaction envelopes or metadata into a different context

Current mitigation:

- Re-decode and verify XDR before signing or submitting
- Display the transaction fields that materially affect user intent
- Treat XDR from any untrusted source as opaque until parsed and validated
- Prefer building transactions from known-good inputs rather than accepting raw envelopes

Residual risk:

- A syntactically valid XDR object can still represent a bad deal for the user
- If the user cannot independently verify destination and amount, social engineering remains effective

## 2. Frontend Threat Surface

The frontend is a trust boundary because it mediates wallet connection, transaction review, and governance participation.

### 2.1 Wallet injection attacks

Attacker model:

- Malicious browser extension
- Compromised injected wallet provider
- Clone site that mimics the canonical ILN frontend

Attack vector:

- Replacing or wrapping wallet provider APIs
- Returning forged account data or falsified connection state
- Presenting a fake signing prompt that differs from the actual transaction payload

Current mitigation:

- Use a strict Content Security Policy
- Never trust an injected provider without checking its identity and capabilities
- Show clear transaction intent before signing
- Require users to verify the domain and wallet prompt details

Residual risk:

- Browser extension compromise can defeat most in-browser controls
- A user can still approve an attacker-crafted transaction if they trust the wrong site or provider

### 2.2 CORS and cross-origin abuse

Attacker model:

- Cross-origin web application trying to read private responses
- Malicious script abusing permissive API headers

Attack vector:

- Overly broad `Access-Control-Allow-Origin`
- Credentialed responses exposed to untrusted origins
- Improperly partitioned public and privileged endpoints

Current mitigation:

- Restrict CORS to known origins only
- Avoid wildcard origins when credentials are enabled
- Separate public read paths from authenticated or privileged write paths

Residual risk:

- Public data is still public, so scraping and indexing cannot be fully prevented
- A future misconfiguration can reopen the cross-origin attack surface

### 2.3 CSP and clickjacking

Attacker model:

- Phisher framing the app inside a hostile page
- Script injector exploiting permissive script loading

Attack vector:

- Embedding wallet or governance pages in hidden frames
- Injecting inline scripts or loading third-party script assets
- Redirecting users into a look-alike flow after a successful session

Current mitigation:

- Enforce a restrictive CSP, including `default-src`, `script-src`, `connect-src`, and `frame-ancestors`
- Avoid inline scripts and inline event handlers
- Refuse to be framed by untrusted origins

Residual risk:

- CSP reduces but does not eliminate risk if the app already trusts a compromised script origin
- Users can still be socially engineered to abandon the protected page and visit a clone

## 3. API and Indexer Threat Surface

The API layer is a trust boundary because dashboards, alerts, and analytics often depend on it more than they depend on the chain directly.

### 3.1 Horizon and RPC abuse

Attacker model:

- Botnet or scraping client
- Competitor or malicious user trying to degrade service
- Integration that accidentally or intentionally generates unbounded traffic

Attack vector:

- Flooding transaction simulation endpoints
- Repeated event polling or streaming reconnect loops
- Large pagination scans across invoices, addresses, or history windows

Current mitigation:

- Apply rate limiting and request budgets at the edge
- Cap page sizes, stream fan-out, and request body sizes
- Cache expensive reads where possible
- Monitor 429s, latency spikes, and anomalous query patterns

Residual risk:

- Shared infrastructure can still be degraded by distributed attacks
- Heavy but legitimate usage can look like abuse without careful tuning

### 3.2 Staleness and data integrity

Attacker model:

- Any party relying on stale API output as authoritative state

Attack vector:

- Consuming outdated indexer data as if it were final
- Missing a rollback, ledger gap, or stream interruption
- Building decisions from partial event ingestion

Current mitigation:

- Record the latest ledger or cursor seen by the indexer
- Expose freshness metadata in API responses and dashboards
- Reconcile derived state against canonical chain data when precision matters

Residual risk:

- Off-chain systems are eventually consistent by design
- A stale dashboard can still mislead users into taking a bad action

### 3.3 Oracle Price Manipulation

Attacker model:

- A malicious or compromised oracle provider
- An oracle provider with business incentives misaligned with the protocol
- A network attacker intercepting oracle price updates
- A front-runner observing price feed timing patterns

Attack vector:

- Supplying stale, artificially inflated, or manipulated price feeds for collateral assessment
- Creating temporary price spikes or dips that trigger unintended funding gates or defaults
- Coordinating price feeds across multiple oracles to create artificial consensus
- Exploiting time windows between price updates to push through bad transactions
- Diverging oracle sources such that different integrations see different prices

Current mitigation:

- Cross-reference oracle prices against multiple independent sources (decentralized oracle design)
- Implement circuit breakers that reject price deltas exceeding expected volatility bounds
- Audit oracle provider code, architecture, and incentive structure before integration
- Log and monitor all oracle price updates and the reasoning behind large deltas
- Rate-limit price-update transaction simulation to prevent abuse
- Document the trust assumptions and operational dependencies for each oracle provider

Residual risk:

- A sophisticated oracle attack can exploit windows between price updates or desynchronization between oracle sources
- An oracle provider compromise or incentive misalignment may not be detected in real-time
- Dependent systems (frontend gates, liquidation triggers) can still be misled by coordinated oracle manipulation

### 3.4 Indexer Chain Reorganization and Data Integrity

Attacker model:

- A network partition that causes the Stellar network or indexer to fork
- A ledger reorganization (reorg) due to network-level consensus corrections
- An indexer bug or network condition that causes partial event ingestion or gap
- An attacker replaying stale events or hiding recent events from the indexer

Attack vector:

- Missing or incomplete ledger-continuity checks when ingesting new blocks
- Building derived state without validating that the chain hash linkage is unbroken
- Consuming indexer snapshots without verifying freshness and ancestry
- Partial event ingestion (e.g., invoice submitted but funding missed) leading to state divergence
- Replaying or re-ordering events such that the indexer sees a different timeline

Current mitigation (implemented — evidence in TM-3.4):

- Events are only indexed once they are `CONFIRMATION_DEPTH` ledgers behind the tip (`CanonicalConfirmationPolicy`)
- When the RPC tip falls below the stored cursor, the poller rolls derived state back to the tip and re-scans, recording the fork decision so a crash mid-rollback is resumed on restart
- The cursor is monotonic: any rewind outside an authorised rollback is refused and counted (`iln_cursor_monotonicity_violations_total`)
- Derived state is reconciled against the chain hourly (`startReconciliationScheduler`)
- `/health` exposes `lastSync`, the time the cursor last advanced

Not implemented (gap TM-3.4b): ledger-hash continuity (`parentLedgerHash`) and a window of recent ledger hashes. Detection relies on tip regression, so a same-height fork is not detected by hash.

Residual risk:

- A ledger reorg affecting the indexer before the next reconciliation pass can lead to temporary state divergence
- Dependent systems relying on stale indexer snapshots may not detect the reorg immediately
- A deep reorg (affecting many ledgers) can cause cascading state corrections across dependent systems

### 3.5 Notifications webhook delivery and WebSocket feed

Attacker model:

- A subscriber who registers a webhook URL that points at internal infrastructure
- A network attacker replaying or forging webhook deliveries
- An unauthenticated client connecting to the WebSocket feed

Attack vector:

- Server-side request forgery (SSRF) through `/subscribe` webhook URLs, including DNS rebinding between validation and delivery
- Forged webhook bodies sent to an integrator who does not verify the signature
- WebSocket connections that fall back to a well-known default token

Current mitigation (verified — evidence in TM-3.5):

- Delivery re-resolves the hostname immediately before each POST and rejects the target unless every resolved address is public (`assertWebhookTargetPublic`); a rejection is counted as `ssrf_rejected`
- Webhook bodies are signed with HMAC-SHA256 and sent as `X-ILN-Signature: sha256=<hex>`

Not implemented (gap TM-3.5b): the WebSocket server reads `NOTIFICATIONS_WS_AUTH_TOKEN` but falls back to a hard-coded default token when it is unset, so an operator who forgets the variable runs an effectively unauthenticated feed. The service does not refuse to start without it.

Residual risk:

- Webhook signing protects integrators only if they verify the signature; the service cannot enforce that
- Until TM-3.5b is closed, production safety depends on the deployment setting `NOTIFICATIONS_WS_AUTH_TOKEN`

### 3.6 Oracle service administrative surface

Attacker model:

- Any network client that can reach the oracle service port
- A compromised internal service holding network access to the oracle

Attack vector:

- Calling `POST /v1/cache/invalidate` repeatedly to defeat the verdict cache and force recomputation on every request
- Probing `/v1/verify` with crafted payer addresses to measure verdict timing

Current mitigation (verified — evidence in TM-3.6):

- Payer addresses are validated before any cache or RPC work
- Rate limiting (`createRateLimitMiddleware`) and a 256 KB body limit apply to every route

Not implemented (gap TM-3.6b): `POST /v1/cache/invalidate` has no authentication of its own. The only effect is dropping cached verdicts for one payer, so the impact is bounded to availability and latency, but the route must not be exposed beyond the internal network. Earlier revisions of the incident runbook described a bearer-token purge endpoint; no such route exists.

Residual risk:

- Network placement is the only control on the invalidation route until TM-3.6b is closed
- Cache churn degrades latency (`OracleCacheHitRateLow`) rather than integrity: verdicts are recomputed from source data

### 3.7 Analytics collector worker

Attacker model:

- Any browser or script posting usage events to the public collector
- An integrator whose SDK telemetry accidentally includes wallet or invoice data

Attack vector:

- Posting payloads that carry addresses, amounts, or keys
- Flooding the collector to inflate analytics or exhaust the database

Current mitigation (verified by reading the worker, not by a test — see TM-3.7):

- The worker rejects payloads containing blocked fields (`address`, `payer`, `funder`, `secretKey`, `amount`, `invoiceId`, and similar) and accepts only a fixed set of SDK method names

Not implemented (gap TM-3.7): the worker has no automated test, answers every origin (`Access-Control-Allow-Origin: *`), and has no rate limit in the worker itself. A regression in the blocked-field list would go unnoticed.

Residual risk:

- Analytics counts are untrusted and must never gate protocol behaviour
- A privacy regression in the blocked-field list is detected only by review until a test exists

## 4. Governance and Social Engineering

Governance is a trust boundary because attackers often target people before they target code.

### 4.1 Phishing the governance process

Attacker model:

- Impersonator posing as a maintainer, auditor, or ecosystem partner
- Attacker with a convincing but fake emergency story

Attack vector:

- Fake review requests, “urgent audit” links, or spoofed meeting invites
- Malicious proposal descriptions that hide privileged changes
- Social pressure to bypass normal review or merge procedures

Current mitigation:

- Require at least two maintainer reviews for sensitive changes
- Verify high-impact links and identities out of band
- Publish canonical governance and maintainer contact channels
- Treat audit, upgrade, and treasury actions as slow-path operations

Residual risk:

- Social engineering is never fully eliminated
- A rushed maintainer can still approve a malicious action if process discipline slips

## 5. Cross-Reference With the Smart Contract Threat Model

This document intentionally avoids duplicating contract-internal threats.

Use the smart contract threat model to review:

- Authorization and threshold logic
- Asset custody and settlement flows
- State-machine correctness for invoice lifecycle transitions
- Upgrade, admin, and governance-controlled entry points

Use this document to review:

- How users and integrations construct transactions
- How the frontend renders signing intent
- How APIs and indexers expose protocol state
- How maintainers protect the governance process

## 6. Residual Risk Summary

The highest residual risks after the current mitigations are:

1. User-side compromise through browser extensions or phishing
2. Transaction manipulation between construction and signature
3. RPC and indexer abuse that degrades availability
4. Oracle price manipulation and desynchronization between oracle sources
5. Indexer chain-reorg edge cases and temporary state divergence
6. Governance impersonation or maintainer compromise
7. Notifications WebSocket default token and unauthenticated oracle cache route (TM-3.5b, TM-3.6b) — owned gaps that depend on network placement
8. Unverified assumptions listed in §9, which stay open until the external audit manifest is `complete`

These risks are acceptable only as long as they remain visible, monitored, and covered by process controls before mainnet expansion.

### Mitigations Cross-Reference

Every threat above maps to a row in [§7 Mitigation evidence](#7-mitigation-evidence-machine-checked),
which names the code and tests that implement it — or says plainly that it is
a gap and who owns it. An earlier version of this section cited three files that never existed: `oracle-service/src/fraud-heuristics.ts`, `indexer/src/ledger-processor.ts` and `indexer/src/state-reconciler.ts`.
That is why the table is now verified in CI rather than trusted.

## 7. Mitigation evidence (machine-checked)

`node scripts/check-security-docs.mjs` fails CI when this table drifts from the
code. Rules:

- **enforced** — every evidence path exists, every `path#anchor` text appears
  in that file, and at least one path is a test or a CI workflow.
- **external** — the control lives outside this repository (another repository
  or a GitHub setting), linked by URL; any local path cited beside it must
  exist, but this repository makes no claim to enforce it.
- **gap** — not implemented. No evidence may be claimed, and an owner is
  required: a gap is visible and owned, never silent.
- Every `### N.M` threat section must be covered by at least one row.

<!-- mitigations:begin -->
| ID | Threat | Status | Evidence | Owner |
|---|---|---|---|---|
| TM-1.1 | §1.1 Dependency injection and package compromise | enforced | `pnpm-lock.yaml`, `scripts/check-dependency-confusion.mjs`, `scripts/dependency-audit.js`, `scripts/__tests__/dependency-audit.test.js`, `.github/workflows/snyk.yml#--all-projects` | @Invoice-Liquidity-Network/security-lead |
| TM-1.2 | §1.2 XDR manipulation — simulate and sign the same object | enforced | `packages/sdk/src/simulation.ts#export async function preflightMutation`, `packages/sdk/src/simulation.test.ts` | @Invoice-Liquidity-Network/sdk-team |
| TM-1.2b | §1.2 XDR manipulation — reject unexpected source, fee, time bounds, memo | gap | — | @Invoice-Liquidity-Network/sdk-team |
| TM-2.1 | §2.1 Wallet injection; frontend CSP and provider detection | external | [ILN-Frontend](https://github.com/Invoice-Liquidity-Network/ILN-Frontend) | @Invoice-Liquidity-Network/frontend-team |
| TM-2.2 | §2.2 CORS and cross-origin abuse — no service grants cross-origin reads | enforced | `indexer/src/securityHeaders.ts#Cross-Origin-Resource-Policy`, `oracle-service/src/securityHeaders.ts#Cross-Origin-Resource-Policy`, `oracle-service/src/security-headers.test.ts#access-control-allow-origin`, `indexer/tests/security-headers.test.ts` | @Invoice-Liquidity-Network/security-lead |
| TM-2.3 | §2.3 CSP and clickjacking — API services refuse framing and sniffing | enforced | `indexer/src/securityHeaders.ts#frame-ancestors 'none'`, `oracle-service/src/securityHeaders.ts#frame-ancestors 'none'`, `indexer/tests/security-headers.test.ts`, `oracle-service/src/security-headers.test.ts`, `.github/workflows/security-docs.yml` | @Invoice-Liquidity-Network/security-lead |
| TM-2.3b | §2.3 Notifications API security headers | gap | — | @Invoice-Liquidity-Network/notifications-team |
| TM-3.1 | §3.1 Horizon and RPC abuse — rate limits and query budgets | enforced | `indexer/src/rateLimit.ts#export function createApiRateLimiter`, `indexer/tests/rateLimit.test.ts`, `indexer/tests/rateLimit.distributed.test.ts`, `indexer/src/graphql.ts#export function queryLimitsRule`, `indexer/tests/graphql.complexity.test.ts`, `oracle-service/src/index.ts#function createRateLimitMiddleware`, `oracle-service/src/index.ts#limit: '256kb'` | @Invoice-Liquidity-Network/indexer-team |
| TM-3.2 | §3.2 Staleness and data integrity — freshness metadata | enforced | `indexer/src/api.ts#lastSync`, `indexer/tests/api.test.ts#lastSync` | @Invoice-Liquidity-Network/indexer-team |
| TM-3.3 | §3.3 Oracle price manipulation — delta bounds and source failover | enforced | `oracle-service/src/deltaBounds.ts#export class DeltaBoundsGuard`, `oracle-service/src/deltaBounds.test.ts`, `oracle-service/src/sourceFailover.ts#export class SourceHealthTracker`, `oracle-service/src/sourceFailover.test.ts` | @Invoice-Liquidity-Network/protocol-team |
| TM-3.4 | §3.4 Chain reorganization — confirmation depth, rollback, monotonic cursor | enforced | `indexer/src/policy.ts#export class CanonicalConfirmationPolicy`, `indexer/tests/confirmation-depth.test.ts`, `indexer/src/poller.ts#rollbackToLedger(`, `indexer/tests/reorg-idempotency.test.ts`, `indexer/src/db.ts#Cursor monotonicity violation`, `indexer/tests/cursor-monotonicity.test.ts`, `indexer/src/reconciliation.ts#export function startReconciliationScheduler` | @Invoice-Liquidity-Network/indexer-team |
| TM-3.4b | §3.4 Ledger-hash continuity (`parentLedgerHash`) | gap | — | @Invoice-Liquidity-Network/indexer-team |
| TM-3.5 | §3.5 Notifications webhook delivery — SSRF rejection and signed deliveries | enforced | `notifications/src/ssrf.ts#export class SSRFError`, `notifications/src/delivery.ts#assertWebhookTargetPublic`, `notifications/src/delivery.ts#X-ILN-Signature`, `notifications/tests/ssrf.test.ts` | @Invoice-Liquidity-Network/notifications-team |
| TM-3.5b | §3.5 WebSocket feed falls back to a default auth token when `NOTIFICATIONS_WS_AUTH_TOKEN` is unset | gap | — | @Invoice-Liquidity-Network/notifications-team |
| TM-3.6 | §3.6 Oracle service — address validation, rate limit and body limit on every route | enforced | `oracle-service/src/index.ts#isValidStellarAddress(payer)`, `oracle-service/src/index.ts#function createRateLimitMiddleware`, `oracle-service/src/index.test.ts` | @Invoice-Liquidity-Network/protocol-team |
| TM-3.6b | §3.6 Oracle `POST /v1/cache/invalidate` is unauthenticated | gap | — | @Invoice-Liquidity-Network/protocol-team |
| TM-3.7 | §3.7 Analytics collector worker — blocked-field list, no automated test | gap | — | @Invoice-Liquidity-Network/sdk-team |
| TM-4.1 | §4.1 Phishing the governance process — required reviews | external | [GitHub branch protection](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches) (repository settings), audited by `scripts/verify-branch-protection.sh#required_approving_review_count`; owners in `.github/CODEOWNERS#@Invoice-Liquidity-Network/security-lead` | @Invoice-Liquidity-Network/maintainers |
<!-- mitigations:end -->

## 8. Verified deployed surfaces

This table is the inventory of what this repository deploys or publishes, so the threat sections above cannot silently omit a service. `node scripts/check-security-docs.mjs` fails CI when a listed source path disappears, when a surface cites a `TM-` row that does not exist, or when a deployable component (`indexer`, `oracle-service`, `notifications`, `workers/analytics-collector`, `packages/sdk`, `cli`, `.github/workflows`) is missing from the table.

Normal, failed, repeated, stale and interrupted behaviour for each surface is documented in the matching threat section and in [Incident Response](./incident-response.md); the table records only the source of truth and which threat rows cover it.

<!-- surfaces:begin -->
| ID | Surface | Source of truth | Exposure | Threat rows |
|---|---|---|---|---|
| DS-1 | Indexer REST and GraphQL API | `indexer/src/api.ts` | Public read API; SQLite store; `/health` reports `lastSync` | TM-2.2, TM-2.3, TM-3.1, TM-3.2, TM-3.4, TM-3.4b |
| DS-2 | Oracle verification service | `oracle-service/src/index.ts` | `/v1/verify` for funding gates; `/v1/cache/invalidate` for the indexer only | TM-2.2, TM-2.3, TM-3.3, TM-3.6, TM-3.6b |
| DS-3 | Notifications service and WebSocket feed | `notifications/src/api.ts` | Subscriber API, outbound webhooks, email and SMS, `/ws` feed | TM-2.3b, TM-3.1, TM-3.5, TM-3.5b |
| DS-4 | Analytics collector worker | `workers/analytics-collector/worker.ts` | Public POST endpoint on Cloudflare Workers | TM-3.7 |
| DS-5 | TypeScript SDK | `packages/sdk/src/simulation.ts` | Published npm package; builds and simulates transactions | TM-1.1, TM-1.2, TM-1.2b |
| DS-6 | CLI | `cli/src` | Published npm package; runs on operator machines | TM-1.1 |
| DS-7 | Release and CI pipeline | `.github/workflows` | Publishes packages, runs the checks in this document | TM-1.1, TM-4.1 |
| DS-8 | Frontend dApp | [ILN-Frontend](https://github.com/Invoice-Liquidity-Network/ILN-Frontend) | External repository; not verified here | TM-2.1 |
| DS-9 | Soroban contracts | [ILN-Smart-Contract](https://github.com/Invoice-Liquidity-Network/ILN-Smart-Contract) | External repository; pause and upgrade controls were rehearsed on testnet (see AA-1 in §9) | TM-4.1 |
<!-- surfaces:end -->

## 9. Assumptions that require external audit or maintainer decision

Nothing below is verified by this repository. Each row stays `open` until the independent audit manifest ([`docs/evidence/external-security-audit.json`](./evidence/external-security-audit.json)) reports `complete` and the decision owner records the outcome. The check fails if a row claims `closed` while the manifest is not `complete`.

<!-- audit-assumptions:begin -->
| ID | Assumption | Decision owner | State |
|---|---|---|---|
| AA-1 | Contract authorization, pause and upgrade logic behaves as the rehearsal records; contract source is audited in `ILN-Smart-Contract`, not here | @Invoice-Liquidity-Network/protocol-team | open |
| AA-2 | Frontend CSP, wallet-provider detection and signing preview (TM-2.1) are enforced in `ILN-Frontend` | @Invoice-Liquidity-Network/frontend-team | open |
| AA-3 | Production admin multi-sig quorum and timelock match the governance guide | @Invoice-Liquidity-Network/security-lead | open |
| AA-4 | External price and KYB providers behave within the trust assumptions in §3.3 | @Invoice-Liquidity-Network/protocol-team | open |
| AA-5 | The confirmation depth in §3.4 is sufficient for Stellar finality; same-height forks are not hash-checked (TM-3.4b) | @Invoice-Liquidity-Network/indexer-team | open |
| AA-6 | Deployment network placement keeps the oracle cache route (TM-3.6b) and the WebSocket token setting (TM-3.5b) off the public internet | @Invoice-Liquidity-Network/security-lead | open |
<!-- audit-assumptions:end -->

## 10. Review Requirements

Before merging, this document should be reviewed by at least two maintainers, with one review focused on protocol design and one on implementation or operations.

## References

- [SECURITY.md](../SECURITY.md) — vulnerability disclosure policy and severity classification
- [Security Guide](./security-guide.md) — best practices, audit information, and incident response
- [Stellar XDR](https://developers.stellar.org/docs/learn/fundamentals/data-format/xdr)
- [Horizon XDR fields](https://developers.stellar.org/docs/data/apis/horizon/api-reference/structure/xdr)
- [Transactions and envelopes](https://developers.stellar.org/docs/learn/fundamentals/transactions/operations-and-transactions)
- [Stellar RPC](https://developers.stellar.org/docs/data/apis/rpc)
- [Horizon rate limiting](https://developers.stellar.org/docs/data/apis/horizon/api-reference/structure/rate-limiting)
- [OWASP Content Security Policy](https://owasp.org/www-community/controls/Content_Security_Policy)
- [OWASP Clickjacking](https://owasp.org/www-community/attacks/Clickjacking)
