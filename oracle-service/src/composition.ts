import type {
  ExternalVerificationResult,
  OracleCompositionOutcome,
  OracleConfidenceLevel,
  OracleExternalSignal,
  OracleHeuristicSignal,
  OracleSignalComposition,
} from './types';

/**
 * Composition policy for the fraud-heuristic signal and the external
 * KYB/identity signal.
 *
 * ── The reasoning ───────────────────────────────────────────────────────────
 *
 * The two signals answer different questions and are not interchangeable:
 *
 *   - The **fraud heuristic** asks "is this payer's *recent on-chain behaviour*
 *     consistent with a legitimate invoice?" It is evidence about the activity
 *     happening right now.
 *   - The **external provider** asks "is this legal entity *who they claim to
 *     be*?" It is an attestation about identity, typically refreshed on the
 *     order of months.
 *
 * That asymmetry drives the whole policy: **fraud signals are blocking and a
 * KYB pass cannot clear them.** A verified business can still be compromised,
 * coerced, or simply committing fraud; identity attestation says nothing about
 * whether the current burst of near-identical invoices is real. Letting KYB
 * override a fraud flag would make the attestation the single most valuable
 * thing to obtain before an attack, which inverts its purpose.
 *
 * The converse is not symmetric. A missing or negative KYB result is *not*
 * blocking, because this protocol funds pseudonymous on-chain payers by design
 * and most legitimate payers will never appear in a KYB database. Treating
 * `unverified` as disqualifying would reject the majority of honest traffic.
 * Instead the external signal moves **confidence**, not the verdict:
 *
 *   - `verified`   → confidence bonus. Two independent signals agreeing is
 *                    genuinely stronger evidence than one.
 *   - `unverified` → confidence cap. We are not rejecting, but we should not
 *                    claim high confidence about a payer a provider explicitly
 *                    could not confirm.
 *   - `unknown`    → no adjustment at all. "We could not check" must never be
 *                    read as "we checked and it failed", or a provider outage
 *                    silently degrades every verdict in the system.
 *
 * Confidence still has to clear the same threshold as before, so a capped
 * confidence *can* flip a marginal verdict to rejected. That is intended: it
 * is the mechanism by which a weak external signal tightens the bar without
 * being an outright veto.
 *
 * ── Precedence, highest first ────────────────────────────────────────────────
 *
 *   1. Stale source data           → rejected-stale-data
 *   2. Any fraud signal            → rejected-fraud-signals   (KYB cannot clear)
 *   3. Trust or confidence too low → rejected-low-trust
 *   4. Otherwise                   → verified, tagged with whether the external
 *                                    signal corroborated it
 *
 * Staleness outranks fraud only because a stale assessment is not evidence of
 * anything — we would be reporting a fraud verdict we cannot stand behind.
 */

/** Bumped whenever the rules below change, so stored verdicts stay auditable. */
export const COMPOSITION_POLICY_VERSION = 'heuristic-blocking-v1';

/**
 * Maximum age of an external KYB attestation before it is treated as `unknown`
 * regardless of its reported status.
 *
 * A KYB result checked months ago tells us nothing about the payer's current
 * standing — accounts get compromised, businesses change ownership, and
 * providers update their databases.  Letting a stale `verified` attestation
 * continue to add a confidence bonus would let an outdated check prop up a
 * marginal verdict indefinitely.
 *
 * Default: 30 days.  Callers that want a tighter window pass `externalMaxAgeMs`
 * to `toExternalSignal`.
 */
export const EXTERNAL_STALENESS_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

/**
 * Maximum amount an external attestation's `checkedAt` timestamp may lie in
 * the future relative to the oracle's clock before it is rejected as invalid.
 *
 * A modest 5-minute window absorbs normal NTP clock skew between the oracle
 * and third-party KYB providers while preventing far-future or forged
 * timestamps from bypassing staleness enforcement.
 */
export const EXTERNAL_MAX_FUTURE_SKEW_MS = 5 * 60 * 1000; // 5 minutes

/** Minimum trust score for a verified verdict. */
export const MIN_TRUST_SCORE = 70;

/** Minimum composed confidence for a verified verdict. */
export const MIN_CONFIDENCE = 0.55;

/** Confidence added when an external provider corroborates a clean heuristic. */
export const EXTERNAL_VERIFIED_BONUS = 0.15;

/** Confidence ceiling applied when a provider explicitly could not verify. */
export const EXTERNAL_UNVERIFIED_CONFIDENCE_CAP = 0.6;

export function confidenceLevelFromScore(confidence: number): OracleConfidenceLevel {
  if (confidence < 0.4) {
    return 'low';
  }
  if (confidence < 0.75) {
    return 'medium';
  }
  return 'high';
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) {
    return false;
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

/**
 * Strictly parse an ISO-8601 `checkedAt` timestamp into epoch milliseconds.
 * Rejects blank strings, non-ISO formats, and impossible calendar dates
 * (e.g. `2026-02-30T00:00:00Z`) that `Date.parse` would otherwise roll over.
 */
function parseCheckedAtMs(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  const dateOnlyMatch = ISO_DATE_ONLY_RE.exec(trimmed);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    if (!isValidCalendarDate(year, month, day)) {
      return null;
    }
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }

  const dateTimeMatch = ISO_DATETIME_RE.exec(trimmed);
  if (!dateTimeMatch) {
    return null;
  }

  const year = Number(dateTimeMatch[1]);
  const month = Number(dateTimeMatch[2]);
  const day = Number(dateTimeMatch[3]);
  const hour = Number(dateTimeMatch[4]);
  const minute = Number(dateTimeMatch[5]);
  const second = dateTimeMatch[6] !== undefined ? Number(dateTimeMatch[6]) : 0;

  if (!isValidCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59) {
    return null;
  }

  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

function sanitizeTimestampForReason(raw: string): string {
  const cleaned = raw.replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').trim();
  if (!cleaned) {
    return '<empty>';
  }
  return cleaned.length > 64 ? `${cleaned.slice(0, 64)}…` : cleaned;
}

/**
 * Normalize a provider result (or its absence) into the reported sub-signal.
 *
 * Timestamp freshness policy (evaluated against a single `now` clock):
 *   - **Valid recent `checkedAt`** (`now - checkedAtMs <= maxAgeMs` and
 *     `checkedAtMs - now <= maxFutureSkewMs`): preserves reported status.
 *   - **Stale `checkedAt`** (`now - checkedAtMs > maxAgeMs`): downgraded to
 *     `'unknown'`; original `checkedAt` preserved and staleness reason recorded.
 *   - **Future `checkedAt`** (`checkedAtMs - now > maxFutureSkewMs`, default
 *     `EXTERNAL_MAX_FUTURE_SKEW_MS` = 5 minutes for modest clock skew):
 *     downgraded to `'unknown'`; original `checkedAt` preserved and skew reason
 *     recorded.
 *   - **Malformed supplied `checkedAt`** (empty, blank, unparseable, or invalid
 *     calendar date): cannot remain `'verified'` (downgraded to `'unknown'`);
 *     original `checkedAt` preserved and sanitized reason recorded.
 *   - **Missing `checkedAt`** (`undefined`): distinguished from malformed
 *     timestamps. By default (`requireCheckedAt: false`), omitted timestamps
 *     preserve the provider's status for backward compatibility with providers
 *     that do not emit `checkedAt`. When `requireCheckedAt: true`, a missing
 *     timestamp is downgraded to `'unknown'` with an explicit audit reason.
 *
 * "Provider throws" case: callers that catch a thrown error must pass
 * `undefined` (or a result with `status: 'unknown'`).  Passing `undefined`
 * here is the correct contract — this function normalises it to inert
 * `unknown`, which `composeConfidence` leaves unchanged.
 */
export function toExternalSignal(
  external: ExternalVerificationResult | undefined,
  opts: {
    maxAgeMs?: number;
    maxFutureSkewMs?: number;
    requireCheckedAt?: boolean;
    now?: number;
  } = {}
): OracleExternalSignal {
  if (!external) {
    return {
      status: 'unknown',
      provider: null,
      providerConfidence: null,
      checkedAt: null,
      reasons: [],
    };
  }

  const maxAgeMs = opts.maxAgeMs ?? EXTERNAL_STALENESS_MAX_AGE_MS;
  const maxFutureSkewMs = opts.maxFutureSkewMs ?? EXTERNAL_MAX_FUTURE_SKEW_MS;
  const requireCheckedAt = opts.requireCheckedAt ?? false;
  const now = opts.now ?? Date.now();

  let { status } = external;
  const reasons = [...(external.reasons ?? [])];

  if (external.checkedAt !== undefined) {
    const checkedAtMs =
      typeof external.checkedAt === 'string' ? parseCheckedAtMs(external.checkedAt) : null;

    if (checkedAtMs === null) {
      status = 'unknown';
      reasons.push(
        `External attestation has malformed checkedAt timestamp (${sanitizeTimestampForReason(
          String(external.checkedAt)
        )}); treated as unknown.`
      );
    } else if (now - checkedAtMs > maxAgeMs) {
      status = 'unknown';
      reasons.push(
        `External attestation is stale (checkedAt ${external.checkedAt}); treated as unknown.`
      );
    } else if (checkedAtMs - now > maxFutureSkewMs) {
      status = 'unknown';
      reasons.push(
        `External attestation timestamp is in the future beyond clock-skew tolerance (checkedAt ${external.checkedAt}); treated as unknown.`
      );
    }
  } else if (requireCheckedAt && status !== 'unknown') {
    status = 'unknown';
    reasons.push('External attestation is missing checkedAt timestamp; treated as unknown.');
  }

  return {
    status,
    provider: external.provider,
    providerConfidence:
      typeof external.providerConfidence === 'number'
        ? clamp(round(external.providerConfidence), 0, 1)
        : null,
    checkedAt: external.checkedAt ?? null,
    reasons,
  };
}

/**
 * Apply the external signal to the heuristic's confidence.
 *
 * Kept separate from the verdict so the confidence adjustment is testable in
 * isolation, and so `baseConfidence` can be reported next to the composed one.
 */
export function composeConfidence(baseConfidence: number, external: OracleExternalSignal): number {
  if (external.status === 'verified') {
    // A provider that reports its own confidence scales the bonus by it, so a
    // hedged attestation does not count the same as a firm one.
    const weight = external.providerConfidence ?? 1;
    return clamp(round(baseConfidence + EXTERNAL_VERIFIED_BONUS * weight), 0, 1);
  }

  if (external.status === 'unverified') {
    return clamp(round(Math.min(baseConfidence, EXTERNAL_UNVERIFIED_CONFIDENCE_CAP)), 0, 1);
  }

  // 'unknown' — no adjustment.
  return clamp(round(baseConfidence), 0, 1);
}

export interface ComposeVerdictInput {
  trustScore: number;
  baseConfidence: number;
  fraudSignals: string[];
  isFresh: boolean;
  external: ExternalVerificationResult | undefined;
  /**
   * Maximum age of the external attestation before it is downgraded to
   * `unknown`.  Defaults to `EXTERNAL_STALENESS_MAX_AGE_MS` (30 days).
   * Pass a custom value in tests to control staleness without wall-clock
   * manipulation.
   */
  externalMaxAgeMs?: number;
  /**
   * Maximum allowed future clock skew for external `checkedAt` timestamps.
   * Defaults to `EXTERNAL_MAX_FUTURE_SKEW_MS` (5 minutes).
   */
  externalMaxFutureSkewMs?: number;
  /**
   * When true, an external attestation with a missing (`undefined`) `checkedAt`
   * timestamp is downgraded to `unknown` rather than trusted.
   */
  requireExternalCheckedAt?: boolean;
  /** Inject a fake clock for deterministic staleness tests. */
  now?: number;
}

export interface ComposedVerdict {
  isVerified: boolean;
  confidence: number;
  confidenceLevel: OracleConfidenceLevel;
  composition: OracleSignalComposition;
  /** Extra evidence lines describing how the signals combined. */
  evidence: string[];
}

/** Apply the policy documented at the top of this file. */
export function composeVerdict(input: ComposeVerdictInput): ComposedVerdict {
  const external = toExternalSignal(input.external, {
    maxAgeMs: input.externalMaxAgeMs,
    maxFutureSkewMs: input.externalMaxFutureSkewMs,
    requireCheckedAt: input.requireExternalCheckedAt,
    now: input.now,
  });
  const composedConfidence = composeConfidence(input.baseConfidence, external);
  const confidenceLevel = confidenceLevelFromScore(composedConfidence);

  const heuristicPassed =
    input.trustScore >= MIN_TRUST_SCORE &&
    input.baseConfidence >= MIN_CONFIDENCE &&
    input.fraudSignals.length === 0;

  const heuristic: OracleHeuristicSignal = {
    trustScore: input.trustScore,
    confidence: round(input.baseConfidence),
    confidenceLevel: confidenceLevelFromScore(input.baseConfidence),
    fraudSignals: input.fraudSignals,
    passed: heuristicPassed,
  };

  let outcome: OracleCompositionOutcome;
  let rationale: string;
  let isVerified: boolean;

  if (!input.isFresh) {
    outcome = 'rejected-stale-data';
    rationale =
      'Source data is older than the configured maximum oracle age; no verdict can be stood behind.';
    isVerified = false;
  } else if (input.fraudSignals.length > 0) {
    outcome = 'rejected-fraud-signals';
    rationale =
      external.status === 'verified'
        ? 'Fraud heuristics fired. External KYB verification does not clear behavioural fraud signals.'
        : 'Fraud heuristics fired.';
    isVerified = false;
  } else if (input.trustScore < MIN_TRUST_SCORE || composedConfidence < MIN_CONFIDENCE) {
    outcome = 'rejected-low-trust';
    rationale =
      input.trustScore < MIN_TRUST_SCORE
        ? `Trust score ${input.trustScore} is below the ${MIN_TRUST_SCORE} threshold.`
        : `Composed confidence ${composedConfidence} is below the ${MIN_CONFIDENCE} threshold.`;
    isVerified = false;
  } else if (external.status === 'verified') {
    outcome = 'verified-both';
    rationale = 'Heuristics clean and external provider corroborated the payer.';
    isVerified = true;
  } else {
    outcome = 'verified-heuristic-only';
    rationale =
      external.status === 'unverified'
        ? 'Heuristics clean; external provider could not verify the payer, so confidence is capped.'
        : 'Heuristics clean; no external verification available.';
    isVerified = true;
  }

  const evidence: string[] = [];
  if (external.provider) {
    evidence.push(`External verification (${external.provider}): ${external.status}`);
  } else {
    evidence.push('External verification: not configured');
  }
  for (const reason of external.reasons) {
    evidence.push(`External provider note: ${reason}`);
  }
  if (composedConfidence !== round(input.baseConfidence)) {
    evidence.push(
      `Confidence adjusted by external signal: ${round(
        input.baseConfidence
      )} → ${composedConfidence}`
    );
  }
  evidence.push(`Composition outcome: ${outcome} — ${rationale}`);

  return {
    isVerified,
    confidence: composedConfidence,
    confidenceLevel,
    evidence,
    composition: {
      policy: COMPOSITION_POLICY_VERSION,
      outcome,
      rationale,
      heuristic,
      external,
      baseConfidence: round(input.baseConfidence),
      composedConfidence,
    },
  };
}
