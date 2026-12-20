# Security

> **This page has moved.** The canonical vulnerability-reporting policy — supported versions,
> how to report, vulnerability classes, severity, and response timelines — now lives in the
> repository root [`SECURITY.md`](../SECURITY.md).

For the SDK's trust boundaries — what it validates, what it delegates to Freighter and
Soroban RPC, and what integrators must protect themselves — see the
**[SDK Trust Model](./sdk-trust-model.md)**. Sibling repos link the same document from
their `SECURITY.md` files; the cross-repo snippets live in
[Cross-repo SDK Trust Model visibility](./sdk-trust-model-cross-repo.md).

For broader security practices (integrator guidance, node-operator hardening, package
provenance verification, audit information, and general incident response), see the
[Security Guide](./security-guide.md).

For operational incident handling procedures across SDK, indexer, oracle, and notifications services, see the
[Incident Response Runbook](./incident-response.md).

For the protocol-level attack surface analysis, see the [Threat Model](./threat-model.md).

The [Vulnerability Disclosure Policy](./vulnerability-disclosure.md) is a
reporter-facing summary; the repository root [`SECURITY.md`](../SECURITY.md)
remains the single canonical policy. If the GitHub private reporting page
returns 404 or the documented email is unavailable, use the
[private security channel request](../.github/ISSUE_TEMPLATE/security-private-channel.md)
described in `SECURITY.md`.

## Verified controls: disclosure channels, emergency pause, upgrades

Every control below is checked against the repository by
`node scripts/check-security-ops-docs.mjs` (CI: [Security Docs workflow](../.github/workflows/security-docs.yml)).
A row is one of:

- **enforced** — each evidence path exists, each `path#text` anchor appears in that file, and a test or CI workflow is cited.
- **external** — the control lives outside this repository and links to where it does.
- **gap** — not implemented. No evidence may be claimed and an owner is required, so the gap stays visible.

<!-- controls:begin -->
| ID | Control | Status | Evidence | Owner |
|---|---|---|---|---|
| SEC-D1 | Preferred disclosure channel: GitHub private vulnerability advisory | external | [GitHub private reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability) (repository setting, not auditable from code); policy in `SECURITY.md#GitHub Private Vulnerability Advisory` | @Invoice-Liquidity-Network/security-lead |
| SEC-D2 | Fallback when the advisory button or email is unavailable: private channel request issue that carries no vulnerability detail | enforced | `.github/ISSUE_TEMPLATE/security-private-channel.md#Do not write anything about the finding here`, `SECURITY.md#Opening a private channel for a reporter`, `.github/workflows/security-docs.yml` | @Invoice-Liquidity-Network/security-lead |
| SEC-D3 | Email channel `security@invoiceliquidity.network` delivers reliably | gap | — | @Invoice-Liquidity-Network/security-lead |
| SEC-P1 | Pause state survives an in-place upgrade until an admin unpauses (simulated upgrade harness) | enforced | `packages/upgrade-tests/src/authorization-and-emergency.test.ts#preserves emergency pause state across contract upgrade`, `docs/emergency-pause-rehearsal.md#Procedure (rehearsed on testnet)` | @Invoice-Liquidity-Network/protocol-team |
| SEC-P2 | The deployed contract's `pause` / `unpause` are admin-only and were rehearsed on testnet (contract source is not in this repository) | external | [ILN-Smart-Contract](https://github.com/Invoice-Liquidity-Network/ILN-Smart-Contract); rehearsal record `docs/emergency-pause-rehearsal.md#Rehearsal results (2026-08-26)` | @Invoice-Liquidity-Network/protocol-team |
| SEC-P3 | An on-chain pause raises an alert for the on-call responder | gap | — | @Invoice-Liquidity-Network/indexer-team |
| SEC-P4 | Service-level funding circuit breaker exports `iln_circuit_breaker_active` | gap | — | @Invoice-Liquidity-Network/protocol-team |
| SEC-U1 | Upgrade keeps storage layout and authorization (simulated upgrade harness) | enforced | `packages/upgrade-tests/src/contract-upgrade.test.ts`, `packages/upgrade-tests/src/storage-integrity.test.ts`, `packages/upgrade-tests/src/sdk-compatibility.test.ts` | @Invoice-Liquidity-Network/protocol-team |
| SEC-U2 | Production upgrade authority is a multi-sig admin with timelock | external | [Governance guide](https://github.com/Invoice-Liquidity-Network/ILN-Smart-Contract) (authoritative runbook lives in the contract repository); local summary `docs/governance-guide.md#Multi-Sig Admin and Key Custody` | @Invoice-Liquidity-Network/security-lead |
| SEC-U3 | Published SDK packages carry verifiable provenance | enforced | `.github/workflows/release.yml#provenance`, `docs/release-process.md#Package Provenance Verification`, `scripts/__tests__/release-provenance.test.js` | @Invoice-Liquidity-Network/security-lead |
<!-- controls:end -->

### Behaviour by case

| Case | Disclosure channels | Emergency pause | Upgrades |
|---|---|---|---|
| Normal | Reporter opens a private advisory; maintainers acknowledge within 48 hours for Critical, High and Medium reports (`SECURITY.md`). | Admin calls `pause()`; funding-path entry points return `ContractPaused` (#26) before touching state. | Admin upgrades the WASM; storage and the paused flag are preserved (SEC-P1, SEC-U1). |
| Failed | Email bounces (SEC-D3) or the advisory button is missing: open a private channel request issue (SEC-D2) and give only a username. | A non-admin `pause()` is rejected by the network and state is unchanged (rehearsal record). | An unauthorised upgrade is rejected by the harness; the production check is external (SEC-U2). |
| Repeated | Each report is triaged on its own; credit for verified findings follows `HALL_OF_FAME.md` after coordinated disclosure. | `pause()` on a paused contract succeeds (idempotent). | Re-running an upgrade must not change storage; covered by the storage-integrity suite. |
| Stale | A report with no acknowledgement inside the window (`SECURITY.md` severity table) should be re-sent through the other channel; nothing automated tracks this, so it is a maintainer-approval item below. | Nothing in this repository tells a responder the contract is paused (SEC-P3): indexer and notifications state can lag the chain, so confirm on-chain before acting. | A stale SDK against an upgraded contract is the SDK compatibility suite's case. |
| Interrupted | A reporter who loses the advisory thread reopens contact through the same private channel. | A pause that is never followed by `unpause()` leaves funding closed; recovery needs the admin quorum. | A half-finished upgrade is not exercised by the harness; treated as a maintainer-approval decision below. |

### Residual risk and decisions that need a maintainer or an auditor

- **Open gaps** — SEC-D3, SEC-P3 and SEC-P4 are unowned by any shipped control; each has a named owner above. SEC-P4 matters because the `ILNFundingCircuitBreakerActive` alert in `monitoring/prometheus/liquidity-alerts.yml` watches a metric that no service in this repository exports, so that alert cannot fire today.
- **External audit** — contract pause authorization, upgrade authority and multi-sig custody are assumptions AA-1 and AA-3 in the [Threat Model](./threat-model.md#9-assumptions-that-require-external-audit-or-maintainer-decision) and stay open until `docs/evidence/external-security-audit.json` is `complete`.
- **Maintainer decision** — who tracks acknowledgement deadlines on reports is not automated or assigned; and whether an interrupted upgrade needs its own rehearsal before mainnet is not decided; record the decision in the [mainnet launch checklist](./mainnet-launch-checklist.md).

This stub is kept so existing links to `docs/security.md` continue to resolve.
