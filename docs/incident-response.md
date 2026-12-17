# Main-Repo Incident Response Runbook

This document defines the operational incident response runbook for the **Invoice Liquidity Network (ILN) Core Repository**, which hosts the **TypeScript SDK**, **Indexer Service**, **Notifications Service**, and **Oracle Service**.

Because both the **Soroban Smart Contracts (`backend`)** and the **Web Application (`frontend`)** depend directly on these core services and libraries, an incident originating in this repository has a protocol-wide blast radius that neither dependent repository's runbook can fully contain on its own.

---

## 1. Cross-Repo Escalation & Ownership Matrix

Incidents in the main repository frequently intersect with contract execution and frontend user interfaces. The table below establishes clear component ownership and escalation paths across all three repositories:

| Incident Type | Primary Escalation Owner | Impacted Downstream Repos | Immediate Containment Action | Cross-Repo Link |
| --- | --- | --- | --- | --- |
| **SDK Compromise** (malicious npm package, XDR mutation) | SDK Lead / Security Team | `frontend`, third-party integrators | Deprecate npm version, publish security advisory, enforce SLSA attestation verification | [Frontend Runbook](https://github.com/Invoice-Liquidity-Network/ILN-Frontend/blob/main/docs/incident-response.md#step-2-emergency-vercel-rollback-sev-1-mitigation) |
| **Indexer Data Loss / Corruption** | Infrastructure Lead | `frontend`, analytics dashboards | Switch frontend to direct Soroban RPC read mode, restore SQLite WAL backup | [Frontend Runbook](https://github.com/Invoice-Liquidity-Network/ILN-Frontend/blob/main/docs/incident-response.md#step-1-execute-feature-flag-kill-switches) |
| **Indexer Performance Degradation** (slow queries, stalled cursor) | Infrastructure Lead | `frontend` (stale data only) | Restart indexer service, investigate query plans, check index health | [Scenario C Details](#scenario-c-indexer-performance-degradation-slow-queries--ledger-cursor-stalled) |
| **Oracle-Service Compromise** | Security Lead & Governance Lead | `backend`, `frontend` | Disable oracle feature flag in frontend (`NEXT_PUBLIC_ORACLE_ENABLED=false`), trigger contract fallback mode | [Contract Policy](https://github.com/Invoice-Liquidity-Network/ILN-Smart-Contract/blob/main/docs/security.md#oracle-integration--manipulation) |
| **Notifications Abuse** (SSRF, Webhook flood) | Backend Services Lead | Integrator webhooks, user channels | Rotate HMAC signing keys, enforce IP blocklist, trip service circuit breaker | [Security Policy](../SECURITY.md#severity-classification) |
| **Contract-Level Emergency** (drained escrow, reentrancy) | Smart Contract Lead | `backend`, `frontend` | Trigger contract pause via admin multisig | [Contract Reentrancy Matrix](https://github.com/Invoice-Liquidity-Network/ILN-Smart-Contract/blob/main/docs/security.md#reentrancy-analysis-issue-535) |

### Emergency Notification Channels
- **Security Lead / Incident Commander**: `@sec-commander` / Contact via GitHub Private Advisory or `security@invoiceliquidity.network` (see [`SECURITY.md`](../SECURITY.md) if mail delivery fails)
- **Frontend Lead**: `@frontend-leads` (coordinates UI feature flags & Vercel rollbacks)
- **Contract Lead**: `@contract-leads` (coordinates Soroban contract pause/unpause)
- **Infrastructure Lead**: `@infra-leads` (manages indexer & notifications deployments)

---

## 2. Incident Severity Classification

| Level | Impact Description | Core Component Examples |
| --- | --- | --- |
| **SEV-1 (Critical)** | Active loss of funds, compromised SDK package on npm, corrupted ledger data leading to wrong payouts, or rogue Oracle responses. | - Malicious SDK package published to npm.<br>- Oracle service returning forged high trust scores for fraudulent payers.<br>- Database corruption causing false invoice status reporting across all users. |
| **SEV-2 (High)** | Degradation of core infrastructure services without direct loss of funds; notification service SSRF or unauthorized webhook relay. | - Indexer sync lag exceeding 100 ledgers.<br>- Webhook delivery SSRF vulnerability exploited to probe internal endpoints.<br>- Unhandled RPC rate-limiting blocking event ingestion. |
| **SEV-3 (Medium/Low)** | Non-critical service outage, isolated notification delivery failure, minor metrics API gap. | - SMS/Email provider quota exhaustion.<br>- Transient WebSocket connection drops.<br>- Indexer `/v1/stats` endpoint returning stale cache. |

---

## 3. Incident Scenarios & Response Procedures

### Scenario A: SDK Compromise or Supply-Chain Poisoning

#### 1. Blast Radius & Hop-by-Hop Trust Boundary
As documented in the [Protocol Threat Model](./threat-model.md#1-sdk-threat-surface) and [Security Guide](./security-guide.md#security-overview), the SDK sits between user input and wallet transaction signing:
`User Input → App UI → SDK Transaction Builder → Wallet Signing (Freighter) → Soroban RPC`.

A compromised SDK package (e.g. via stolen npm credentials or malicious transitive dependency) can inject forged XDR envelopes, alter target contract addresses, or substitute recipient keys prior to user signature.

#### 2. Containment & Remediation Workflow
1. **Unpublish / Deprecate Compromised NPM Releases**:
   ```bash
   # Deprecate the compromised package version immediately on npm registry
   npm deprecate @iln/sdk@<COMPROMISED_VERSION> "CRITICAL SECURITY ADVISORY: Do not use this version. Upgrade to patched release."
   ```
2. **Verify SLSA Level 3 Provenance Attestation**:
   Compare published artifact digests against GitHub Actions build attestations to confirm clean release hashes:
   ```bash
   gh attestation verify sdk-package.tgz --repo Invoice-Liquidity-Network/Invoice-Liquidity-Network
   ```
3. **Notify Downstream Consumers & Frontend Team**:
   - Instruct the **Frontend Team** to execute an emergency deployment pinning a verified safe SDK version ([Frontend Runbook Procedures](https://github.com/Invoice-Liquidity-Network/ILN-Frontend/blob/main/docs/incident-response.md#step-2-emergency-vercel-rollback-sev-1-mitigation)).
   - Issue an advisory instructing third-party integrators to verify lockfile integrity (`pnpm-lock.yaml`) and check package signatures via `npm audit signatures @iln/sdk`.
4. **Publish Clean Patch Release**:
   Publish a patched version built exclusively via automated CI (`.github/workflows/sdk-release.yml`) with updated SLSA attestations.

---

### Scenario B: Indexer Data-Loss or State Corruption

#### 1. Blast Radius
The indexer parses Soroban event streams to populate the REST API (`/v1/invoice/:id`, `/v1/stats`) and frontend dashboards. An indexer database crash, storage corruption, or missed ledger window causes stale or inaccurate protocol state reporting to users.

#### 2. Restoration & Recovery Workflow
1. **Switch Downstream Frontend to Direct On-Chain Read Mode**:
   If indexer data is corrupted, instruct the Frontend Lead to set `NEXT_PUBLIC_INDEXER_ENABLED=false` so the web app falls back to querying the Soroban RPC directly for authoritative state.
2. **Isolate & Stop Corrupted Indexer Service**:
   ```bash
   # Stop the running indexer process
   systemctl stop iln-indexer
   ```
3. **Restore SQLite WAL Backup**:
   Snapshots are written by the indexer's `BackupManager` when `BACKUP_ENABLED=true` (disabled by default) into `BACKUP_DIR`; see [Indexer Backup & Archive](./indexer/backup-archive.md#manual-recovery). If backups were never enabled there is nothing to restore: skip to a full resync from `START_LEDGER` on an empty database (Scenario H).
   ```bash
   # Backup corrupted file for forensic investigation
   mv indexer.db indexer_corrupted_$(date +%s).sqlite

   # Restore the latest clean snapshot from BACKUP_DIR (the file name is whatever BackupManager wrote)
   cp "$BACKUP_DIR/<latest-snapshot>" indexer.db
   ```
4. **Reconcile Ledger Cursor & Resync**:
   Inspect the last synced ledger marker in the restored database and restart the indexer with resynchronization enabled:
   ```bash
   # Verify database integrity
   sqlite3 indexer.db "PRAGMA quick_check;"

   # Restart service to resume catch-up sync from Horizon / Soroban RPC
   systemctl start iln-indexer
   ```
5. **Verify Indexer Data Integrity**:
   Run the synthetic canary check to ensure indexer REST endpoints return valid status:
   ```bash
   pnpm exec tsx scripts/synthetic-canary.ts
   ```

---

### Scenario C: Indexer Performance Degradation (Slow Queries / Ledger Cursor Stalled)

#### 1. Blast Radius

The indexer's polling loop fetches new ledger events every N milliseconds. If database queries become slow (> 5 seconds), the polling loop blocks and fails to advance the ledger cursor. The frontend receives stale state via `/v1/stats`, but on-chain state remains authoritative and unaffected.

**Key Distinction:** This is NOT data loss or corruption (Scenario B); the database is healthy but queries are slow. Frontline symptoms mimic data corruption but remediation is different.

#### 2. Detection & Diagnosis Workflow

1. **Check Indexer Health Endpoint**:
   ```bash
   curl http://indexer:3001/health
   # Should return: { "status": "ok", "db": "ok", "lastSync": "<ISO time the cursor last advanced>", "uptime": <ms> }
   # A database failure returns HTTP 503 with "status": "error".
   ```

2. **Check Cursor Advancement**:
   ```bash
   curl http://indexer:3001/metrics | grep 'iln_last_processed_ledger'
   # If flat-lining (not advancing for > 2 minutes), proceed to step 3
   ```

3. **Query Database Directly for Slow Query Indicators**:
   ```bash
   sqlite3 indexer.db "PRAGMA query_only=true; .timer on"
   sqlite3 indexer.db "SELECT last_ledger FROM cursor WHERE id = 1;"
   # If this takes > 5 seconds, the query plan is degraded
   ```

4. **Check for Index Corruption**:
   ```bash
   sqlite3 indexer.db "PRAGMA integrity_check;"
   # Should return: "ok"
   ```

#### 3. Containment & Recovery

**DO NOT escalate to the smart-contract team** unless `PRAGMA integrity_check` fails (which would indicate Scenario B).

1. **Quick Fix: Restart Indexer Service**:
   ```bash
   systemctl restart iln-indexer
   # Monitor cursor advancement for 2 minutes
   watch -n 1 'curl -s http://indexer:3001/metrics | grep iln_last_processed_ledger'
   # Should advance every 5–10 seconds after restart
   ```

2. **If Restart Doesn't Fix It: Investigate Query Plans**:
   ```bash
   sqlite3 indexer.db "EXPLAIN QUERY PLAN SELECT last_ledger FROM cursor WHERE id = 1;"
   # Output should show: "SEARCH cursor USING sqlite_autoindex_cursor_1 (id=?)"
   # If it shows "SCAN TABLE cursor", indexes are missing or corrupted
   ```

3. **If Indexes Are Missing: Let the Service Recreate Them**:
   `indexer/src/db.ts` creates every table and index with `CREATE ... IF NOT EXISTS` at startup, so restarting the service re-applies the schema. (`db.ts` is TypeScript, not SQL: it cannot be piped into `sqlite3`.)
   ```bash
   systemctl restart iln-indexer
   ```

4. **If Query Plans Are Still Degraded: Check for Query Regressions**:
   A recent deployment may have introduced a new query that lacks indexes. Compare recent commits to `indexer/src/db.ts` and `indexer/src/processor.ts` against the last known-good deployment.

#### 4. Escalation Decision Tree

- ✅ **Restart Fixed It:** No cross-repo escalation. Log the incident and investigate why restart was needed (memory leak? connection exhaustion?).
- ⚠️ **Restart Didn't Fix It + PRAGMA integrity_check Failed:** Escalate to **Scenario B (Data Loss / Corruption)** immediately.
- ⚠️ **Restart Didn't Fix It + Integrity OK:** Notify Infrastructure Lead and Smart Contract Lead that performance may degrade user experience, but no funds are at risk. Frontend can switch to direct RPC reads if desired.

#### 5. Prevention

No indexer slow-query or cursor-stall alert rules are shipped in this repository (`monitoring/prometheus/` has no indexer alert file; see the gap in the [prerequisites table](#7-incident-prerequisites-machine-checked)). Add rules like the following in your own alerting stack, using the metrics the indexer exports at `GET /metrics`:

```yaml
- alert: IndexerSlowQuery
  expr: histogram_quantile(0.95, rate(iln_db_query_duration_seconds_bucket[5m])) > 5
  for: 2m
  annotations:
    summary: "Indexer queries slower than 5s (p95)"
    description: "95th percentile query duration exceeds 5 seconds. Check PRAGMA integrity_check and query plans."

- alert: IndexerCursorStalled
  expr: iln_cursor_age_seconds > 120
  for: 1m
  annotations:
    summary: "Indexer cursor has not advanced in 2 minutes"
    description: "Ledger sync is stuck. Check slow queries, RPC connectivity, and service logs."
```

---

### Scenario D: Oracle-Service Compromise or Malfunction

#### 1. Blast Radius
The `oracle-service` assesses payer addresses and returns credit scores and verification markers (`/v1/verify`). A compromised or malfunctioning oracle service could return inflated trust scores for fraudulent payers or fail during invoice funding checks.

#### 2. Containment & Remediation Workflow
1. **Trigger Frontend Oracle Kill-Switch**:
   Instruct the Frontend Team to immediately disable live oracle verification via feature flag:
   ```bash
   # Disable oracle checks in frontend deployment
   vercel env add NEXT_PUBLIC_ORACLE_ENABLED production false
   vercel --prod
   ```
   *(See [Frontend Incident Response Runbook](https://github.com/Invoice-Liquidity-Network/ILN-Frontend/blob/main/docs/incident-response.md#step-1-execute-feature-flag-kill-switches)).*
2. **Invalidate Poisoned Verdicts per Payer**:
   If the oracle service cache holds a manipulated verdict for a payer, drop it. The only invalidation route is per payer; there is no purge-all route and no admin secret (`ORACLE_PORT` sets the port):
   ```bash
   curl -X POST "http://localhost:${ORACLE_PORT}/v1/cache/invalidate" \
     -H "Content-Type: application/json" \
     -d '{"payer":"<STELLAR_ADDRESS>"}'
   ```
   The route is unauthenticated (gap TM-3.6b in the [Threat Model](./threat-model.md#36-oracle-service-administrative-surface)): run it from inside the private network only. To clear every verdict at once, restart the service with its Redis cache flushed.
3. **Audit Smart Contract Fallback Mode**:
   Confirm that the Soroban contract's static bounds fallback is active. Per [backend/docs/security.md#oracle-integration--manipulation](https://github.com/Invoice-Liquidity-Network/ILN-Smart-Contract/blob/main/docs/security.md#oracle-integration--manipulation), smart contracts do not depend solely on off-chain oracle prices for accounting and enforce safety limits natively.
4. **Rotate Oracle Signing Keys & Update On-Chain Registry**:
   If oracle private key compromise is suspected:
   - Rotate oracle keypair in secret manager.
   - Submit a governance proposal or admin multisig transaction to update the oracle registry on-chain ([ADR-010 Oracle Registry](https://github.com/Invoice-Liquidity-Network/ILN-Smart-Contract/blob/main/docs/adr/ADR-010-oracle-registry.md)).

#### 3. Alert Reference

Every `oracle-service` paging alert (`monitoring/prometheus/oracle-service-alerts.yml`) carries a `runbook_url` annotation pointing at the matching heading below. `scripts/check-alert-runbook-links.mjs` fails CI if a new alert is added without one.

#### OracleFraudFlagRateHigh
- **Trigger**: >25% of oracle verdicts fraud-flagged over 10m.
- **Triage**: query `oracle_fraud_signal_total` broken out by heuristic — a single dominant signal indicates a heuristic bug, a spread across signals indicates a coordinated probe.
- **Action**: if a heuristic bug, roll back the last oracle-service deploy; if an attack, escalate to the Security Lead and consider tightening the fraud-flag threshold per Containment step 1 above.

#### OracleFraudFlagRateCritical
- **Trigger**: >60% of verdicts fraud-flagged over 5m — legitimate funding is almost certainly being blocked.
- **Action**: treat as SEV-1 heuristic regression until proven otherwise; page the Security Lead immediately, roll back the last heuristic change, and re-check the fraud-flag rate post-rollback.

#### OracleNoVerifications
- **Trigger**: zero verification requests for 15m while the service reports healthy.
- **Triage**: confirm whether upstream traffic to `/v1/verify` has actually stopped (indexer/frontend metrics), or requests are erroring before reaching the verifier (check ingress/load-balancer 5xx).
- **Action**: if requests are being dropped pre-verifier, check for a crash loop or an exhausted connection pool; restart the service if a leak is confirmed.

#### OracleAllVerificationsRejected
- **Trigger**: >95% rejection rate over 10m — `fund_invoice()`'s require_oracle_verification path is effectively closed.
- **Triage**: inspect the outcome breakdown — `rejected-stale-data` points at a broken indexer feed (Scenario B), `rejected-low-trust` at a reputation-lookup failure.
- **Action**: treat as SEV-1; follow Containment steps 1–3 above (kill-switch, per-payer cache invalidation, contract fallback audit).

#### OracleStaleResponsesRising
- **Trigger**: any stale verdicts served over 10m.
- **Triage**: compare against `ORACLE_MAX_ORACLE_AGE_MS`; check indexer sync lag and reputation-contract RPC reachability.
- **Action**: if the indexer has fallen behind, follow Scenario B's resync procedure; if the reputation contract is unreachable, check Soroban RPC health.

#### OracleVerificationLatencyHigh
- **Trigger**: p95 verification latency >2s for 10m — callers time out before the oracle does.
- **Triage**: check indexer response time and Soroban RPC latency; cross-reference `OracleCacheHitRateLow` below.
- **Action**: if RPC-bound, check for provider degradation; if cache-bound, restore the cache backend.

#### OracleCacheHitRateLow
- **Trigger**: cache hit rate <20% for 15m.
- **Triage**: expected briefly after a deploy or Redis restart; sustained low hit rate means the cache backend is unreachable and every request recomputes.
- **Action**: check Redis connectivity and restart the cache connection or fail over; expect `OracleVerificationLatencyHigh` to follow if left unresolved.

#### OracleExternalProviderUnavailable
- **Trigger**: >50% of external KYB lookups return `unknown` over 10m.
- **Triage**: the provider is likely down; verdicts still resolve (unknown is treated as inert), so this degrades confidence rather than causing an outage.
- **Action**: check the provider's status page; note reduced verdict confidence in the incident log if this coincides with a funding dispute.

---

### Scenario E: Notifications Service Abuse (SSRF / Webhook Spam)

#### 1. Blast Radius
The notifications service processes user subscriptions and dispatches webhooks, emails, and SMS alerts upon invoice state changes. Attackers may attempt Server-Side Request Forgery (SSRF) via malicious webhook URLs (`/subscribe`), send webhook spam, or exhaust SMS/email budgets.

#### 2. Containment & Remediation Workflow
1. **Know What Is Already Blocked**:
   Webhook targets are re-resolved immediately before every POST and rejected unless every resolved address is public (`notifications/src/ssrf.ts`); rejections are counted as `ssrf_rejected` in `GET /metrics`. There is no `BLOCKED_DOMAINS` or `DISALLOWED_WEBHOOK_HOSTS` setting and no admin circuit-breaker endpoint: the blocklist is code.
2. **Stop Dispatch**:
   If deliveries are abusive or failing repeatedly, stop the service. Notifications are journaled before sending and resume from the journal on restart (`notifications/tests/crash-recovery.test.ts`), so stopping delays delivery but does not lose it.
   ```bash
   systemctl stop iln-notifications
   ```
3. **Rotate a Leaked Webhook Secret**:
   Webhook secrets are per subscription (`webhook_secret`), not a global `WEBHOOK_HMAC_SECRET`. Ask the integrator to unsubscribe (`DELETE /unsubscribe`) and subscribe again with a new secret; deliveries are signed `X-ILN-Signature: sha256=<hex>` using the stored secret.
4. **Check the WebSocket Token**:
   `NOTIFICATIONS_WS_AUTH_TOKEN` must be set in production. When it is unset the server falls back to a built-in default token (gap TM-3.5b), so treat an unset variable as an exposed feed and restart with a new value.
5. **Dead-Letter Handling**:
   Review failed jobs through the [Notification reliability operator workflow](./runbooks/notification-reliability.md#dead-letter-operator-workflow) before replaying anything.

---

### Scenario F: Simultaneous Multi-Service Outage (Indexer + Oracle Service) (#1105)

#### 1. Blast Radius
A simultaneous failure of both the **Indexer Service** and **Oracle Service** creates severe protocol-wide degradation:
- Read queries (`/v1/invoice`, dashboards) fail or return stale cache.
- Oracle gating (`fund_invoice()` path with `require_oracle_verification: true`) blocks new funding operations.

#### 2. Emergency Containment & Feature Flag Priority
As validated during the multi-service outage game-day (`docs/game-days/2026-09-multi-service-outage-game-day.md`), execute containment in exact priority order:

1. **Step 1: Switch Frontend Read Path to Direct Soroban RPC**:
   ```env
   NEXT_PUBLIC_INDEXER_ENABLED=false
   ```
   *Impact*: Bypasses indexer; queries RPC node directly for authoritative invoice state.

2. **Step 2: Bypass Oracle Gating in Frontend**:
   ```env
   NEXT_PUBLIC_ORACLE_ENABLED=false
   ```
   *Impact*: Enables standard invoice funding while oracle service is restored.

3. **Step 3: Recover Indexer & Oracle Services**:
   - Restore Indexer SQLite snapshot & resync from ledger head.
   - Restart Oracle service with warm cache.
   - Un-toggle feature flags once health checks pass (`200 OK`).

### Scenario G: Chain Halt or Stellar RPC Outage

**Prerequisites**: IR-1, IR-2, IR-3, IR-4 in the [prerequisites table](#7-incident-prerequisites-machine-checked).

| Case | Behaviour | Operator action |
| --- | --- | --- |
| Normal | Cursor advances, `/health` `lastSync` is recent, `iln_cursor_age_seconds` stays low. | None. |
| Failed | Primary RPC times out; the indexer tries `RPC_FALLBACK_URLS` in order and counts `iln_rpc_failovers_total`. | Confirm on a second provider with `getLatestLedger` before declaring a halt. |
| Repeated | If every endpoint fails, polling retries each cycle; the cursor does not move. | Do not restart in a loop: a restart does not change the chain. |
| Stale | `lastSync` ages while the chain is halted. Dashboards show frozen state, not wrong state. | Tell integrators that data is stale; on-chain state is authoritative and unchanged. |
| Interrupted | Chain resumes: events are ingested only once `CONFIRMATION_DEPTH` ledgers behind the tip. If the tip comes back lower than the cursor, the poller rolls back and re-scans. | Watch `iln_reorg_rollbacks_total`; follow [Indexer Reorg Reconciliation](./runbooks/indexer-reorg-reconciliation.md) if a fork decision is quarantined. |

No funds are at risk from an indexer-side halt. Signing and submission need a working RPC: the SDK fails over between endpoints it is configured with.

---

### Scenario H: Indexer Gap (Missed Ledgers or Events)

**Prerequisites**: IR-5, IR-6, IR-7, IR-8.

| Case | Behaviour | Operator action |
| --- | --- | --- |
| Normal | Event application and cursor update are one transaction; replays are idempotent. | None. |
| Failed | An event that cannot be applied goes to the dead-letter queue (`iln_dlq_entries`). | Inspect the DLQ before resyncing; do not delete it. |
| Repeated | Replaying a ledger range produces no duplicate rows (`iln_duplicate_events_total` counts skips). | Safe to re-run a roll back and re-scan. |
| Stale | Hourly reconciliation compares derived invoice state with the chain; a mismatch is the signal for a gap. | Roll back to a ledger before the gap per [Cursor Divergence Recovery](./indexer/cursor-divergence-recovery.md#option-b-manual-cursor-reset--re-sync). Never call `setCursorLedger` to rewind: monotonicity refuses it. |
| Interrupted | A crash mid-rollback is resumed from the stored fork decision; after `MAX_REORG_RECOVERY_ATTEMPTS` it is quarantined and the poller falls back safely. | Review `reorg_quarantine` before restarting repeatedly. |

`START_LEDGER` only applies to an empty database; on a populated one it is ignored. The shipped `ILNIndexerLedgerSequenceGapDetected` alert watches metrics the indexer does not export, so it cannot fire today (gap IR-6).

---

### Scenario I: Oracle Outage

**Prerequisites**: IR-9, IR-10, IR-11, IR-12.

| Case | Behaviour | Operator action |
| --- | --- | --- |
| Normal | Verdicts come from the primary source; `oracle_source_health_state` is 0 (healthy). | None. |
| Failed | The source tracker fails over to the configured fallback (`ORACLE_INDEXER_FALLBACK_URL`, `ORACLE_REPUTATION_FALLBACK_RPC_URL`); a failing KYB provider yields fail-closed verdicts. | Follow the [Oracle source failover runbook](./oracle-source-failover-runbook.md). Do not restart to chase a degraded source. |
| Repeated | Flapping is damped by anti-flapping rules; `OracleFailoverChurn` fires. | Fix the source, not the service. |
| Stale | Stale data is rejected (`rejected-stale-data`) after `ORACLE_MAX_ORACLE_AGE_MS`. | Check indexer lag (Scenario G/H). |
| Interrupted | Redis loss degrades to recomputation; latency rises. | Restore the cache; see `OracleCacheHitRateLow`. |

Disabling oracle checks in the frontend (`NEXT_PUBLIC_ORACLE_ENABLED=false`) removes a protection and needs the Security lead's approval; that flag lives in the frontend repository and is not verified here.

---

### Scenario J: Contract Pause

**Prerequisites**: IR-13, IR-14, IR-15.

| Case | Behaviour | Operator action |
| --- | --- | --- |
| Normal | Admin multisig calls `pause()`; funding-path calls return `ContractPaused` (#26) before touching state. | Verify with a simulated `fund_invoice`, as in the [rehearsal](./emergency-pause-rehearsal.md). |
| Failed | A non-admin `pause()` is rejected by the network. | Escalate to the admin quorum. |
| Repeated | `pause()` on a paused contract succeeds. | Safe to retry. |
| Stale | Nothing in this repository alerts on a pause (gap IR-14); indexer and notification state can lag it. | Confirm on-chain, then tell integrators the pause is active. |
| Interrupted | Pause is preserved across an in-place upgrade; only the admin can `unpause()`. | Recovery needs the quorum; record who and when. |

The contract source is in `ILN-Smart-Contract`; pause authority is an external assumption (AA-1).

---

## 4. Post-Incident Review & Cross-Repo Sync

Following containment of any SEV-1 or SEV-2 incident:

1. **Post-Mortem Timeline**: Conduct a joint post-mortem within 72 hours involving representatives from `main`, `backend`, and `frontend` teams.
2. **Cross-Repo Verification**:
   - Run synthetic canary checks: `pnpm exec tsx scripts/synthetic-canary.ts`.
   - Run end-to-end integration tests across contract, SDK, and frontend packages.
3. **Public Advisory & Attribution**: Publish a coordinated GitHub Security Advisory per our root [SECURITY.md](../SECURITY.md) guidelines and credit reporting researchers in `HALL_OF_FAME.md`.

---

## 5. Related Incident Response Runbooks

- **Smart Contract Security & Reentrancy Policy**: [ILN-Smart-Contract `docs/security.md`](https://github.com/Invoice-Liquidity-Network/ILN-Smart-Contract/blob/main/docs/security.md)
- **Frontend Incident Response Runbook**: [ILN-Frontend `docs/incident-response.md`](https://github.com/Invoice-Liquidity-Network/ILN-Frontend/blob/main/docs/incident-response.md)
- **Multi-Service Outage Game-Day Report**: [`docs/game-days/2026-09-multi-service-outage-game-day.md`](./game-days/2026-09-multi-service-outage-game-day.md)
- **Repository Security Policy**: [`SECURITY.md`](../SECURITY.md)
- **Protocol Threat Model**: [`docs/threat-model.md`](./threat-model.md)
- **Security Guide**: [`docs/security-guide.md`](./security-guide.md)

---

## 6. Rehearsal Status and Residual Risk

- **Verified mechanically**: every prerequisite below is checked against the repository by `node scripts/check-security-ops-docs.mjs` (CI: [Security Docs workflow](../.github/workflows/security-docs.yml)). The check proves the control exists and is tested; it does not prove an operator can run the procedure.
- **Not rehearsed live**: no chain-halt, indexer-gap or contract-pause game-day has been run against these scenarios. The closest records are the [multi-service outage game day](./game-days/2026-09-multi-service-outage-game-day.md), the [RPC node outage drill](./game-days/2026-09-rpc-node-outage-drill.md) and the [pause rehearsal](./emergency-pause-rehearsal.md). Scheduling the missing drills is a maintainer decision.
- **Open gaps**: IR-4, IR-6, IR-14 and IR-15 below have no working alert today; detection depends on someone watching `/health` and `/metrics`.
- **Assumed, not verified**: frontend flags (`NEXT_PUBLIC_*`) and contract behaviour live in other repositories (AA-1, AA-2 in the [Threat Model](./threat-model.md#9-assumptions-that-require-external-audit-or-maintainer-decision)). Example commands assume systemd unit names `iln-indexer` and `iln-notifications`; with Docker Compose use the service names instead.

## 7. Incident Prerequisites (machine-checked)

<!-- prerequisites:begin -->
| ID | Scenario | Prerequisite | Status | Evidence | Owner |
|---|---|---|---|---|---|
| IR-1 | G | Indexer reads from ordered RPC fallbacks | enforced | `indexer/src/rpc.ts#RPC_FALLBACK_URLS`, `indexer/tests/rpc-failover.test.ts` | @Invoice-Liquidity-Network/indexer-team |
| IR-2 | G | Events are ingested only past the confirmation depth; a lower tip rolls back | enforced | `indexer/src/policy.ts#export class CanonicalConfirmationPolicy`, `indexer/tests/confirmation-depth.test.ts`, `indexer/tests/reorg-idempotency.test.ts` | @Invoice-Liquidity-Network/indexer-team |
| IR-3 | G | Staleness is visible: `/health` `lastSync` and `iln_cursor_age_seconds` | enforced | `indexer/src/api.ts#lastSync`, `indexer/src/metrics.ts#iln_cursor_age_seconds`, `indexer/tests/api.test.ts#lastSync`, `indexer/tests/health-metrics.test.ts` | @Invoice-Liquidity-Network/indexer-team |
| IR-4 | G | An alert fires when the cursor stalls or the chain halts | gap | — | @Invoice-Liquidity-Network/indexer-team |
| IR-5 | H | Event application is idempotent and crash-safe | enforced | `indexer/src/poller.ts#rollbackToLedger(`, `indexer/tests/reorg-idempotency.test.ts`, `indexer/tests/poller.test.ts` | @Invoice-Liquidity-Network/indexer-team |
| IR-6 | H | A ledger-gap alert fires from metrics the indexer exports (shipped rule reads `stellar_soroban_latest_ledger`, which nothing exports) | gap | — | @Invoice-Liquidity-Network/indexer-team |
| IR-7 | H | Events that cannot be applied are kept in a dead-letter queue | enforced | `indexer/src/dlq.ts`, `indexer/tests/dlq.test.ts` | @Invoice-Liquidity-Network/indexer-team |
| IR-8 | H | A manual rollback path exists and monotonicity blocks unsafe rewinds | enforced | `indexer/src/db.ts#Cursor monotonicity violation`, `indexer/tests/cursor-monotonicity.test.ts`, `docs/indexer/cursor-divergence-recovery.md#Option B: Manual Cursor Reset & Re-sync` | @Invoice-Liquidity-Network/indexer-team |
| IR-9 | I | Oracle fails over between sources and alerts on it | enforced | `oracle-service/src/sourceFailover.ts#export class SourceHealthTracker`, `oracle-service/src/sourceFailover.test.ts`, `monitoring/prometheus/oracle-service-alerts.yml#OracleSourceUnavailable` | @Invoice-Liquidity-Network/protocol-team |
| IR-10 | I | KYB provider failure fails closed | enforced | `oracle-service/src/kybFailClosed.test.ts`, `docs/oracle-source-failover-runbook.md#1.6 KYB Provider Fail-Closed Hardening (#1233)` | @Invoice-Liquidity-Network/protocol-team |
| IR-11 | I | A poisoned verdict can be invalidated per payer | enforced | `oracle-service/src/index.ts#/v1/cache/invalidate`, `oracle-service/src/indexRoutes.test.ts#cache/invalidate` | @Invoice-Liquidity-Network/protocol-team |
| IR-12 | I | Oracle alerts link to a runbook heading | enforced | `scripts/check-alert-runbook-links.mjs`, `scripts/__tests__/check-alert-runbook-links.test.mjs`, `monitoring/prometheus/oracle-service-alerts.yml#runbook_url` | @Invoice-Liquidity-Network/protocol-team |
| IR-13 | J | Pause and unpause are admin-only and were rehearsed on testnet (contract source is external) | external | [ILN-Smart-Contract](https://github.com/Invoice-Liquidity-Network/ILN-Smart-Contract); record `docs/emergency-pause-rehearsal.md#Rehearsal results (2026-08-26)` | @Invoice-Liquidity-Network/protocol-team |
| IR-14 | J | A pause raises an alert (same gap as SEC-P3 in `docs/security.md`) | gap | — | @Invoice-Liquidity-Network/indexer-team |
| IR-15 | J | The funding circuit-breaker metric is exported (same gap as SEC-P4) | gap | — | @Invoice-Liquidity-Network/protocol-team |
| IR-16 | all | Escalation contacts and ownership are recorded | enforced | `docs/incident-ownership-matrix.md`, `ops/on-call-checklist.json`, `scripts/__tests__/on-call-escalation-handoff.test.mjs` | @Invoice-Liquidity-Network/security-lead |
<!-- prerequisites:end -->
