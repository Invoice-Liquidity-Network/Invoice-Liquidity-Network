/**
 * Invoice-ID validation for the React layer (#1669).
 *
 * Invoice IDs on-chain are `u64`. The React query hooks accept
 * `invoiceId: number`, which silently truncates above
 * `Number.MAX_SAFE_INTEGER` (2^53 - 1). A caller that trusts a
 * non-safe value through the SDK layer would fetch the wrong
 * invoice — or no invoice — without any error at the boundary.
 *
 * Pure helpers — the hook calls `assertSafeInvoiceId(id)` before
 * reaching for `useILNClient()`. Keeping the guard out of the hook
 * body makes it easy to unit test and reusable from the imperative
 * SDK clients that do not go through React.
 */

export class UnsafeInvoiceIdError extends Error {
  readonly invoiceId: unknown;
  constructor(invoiceId: unknown, reason: string) {
    super(
      `Invoice ID ${String(invoiceId)} cannot be used safely: ${reason}. ` +
        'Pass the ID as a bigint or decimal string; a plain number can ' +
        'only represent values up to 2^53 - 1.',
    );
    this.name = 'UnsafeInvoiceIdError';
    this.invoiceId = invoiceId;
  }
}

/** Range in which a JS `number` can round-trip through a `u64`
 *  without losing precision. Values outside this range reach the
 *  SDK as the *nearest* representable number, which is almost
 *  always the wrong invoice. */
export const MIN_SAFE_INVOICE_ID = 0;
export const MAX_SAFE_INVOICE_ID = Number.MAX_SAFE_INTEGER;

/**
 * Returns `true` when the id is a safe non-negative integer suitable
 * for the React hooks' current `invoiceId: number` signature.
 * Values outside the safe range or of a non-number type are rejected
 * so the caller can surface a typed error rather than issuing a
 * silently-wrong query.
 */
export function isSafeInvoiceId(id: unknown): id is number {
  return (
    typeof id === 'number' &&
    Number.isFinite(id) &&
    Number.isInteger(id) &&
    id >= MIN_SAFE_INVOICE_ID &&
    id <= MAX_SAFE_INVOICE_ID
  );
}

/**
 * Throws `UnsafeInvoiceIdError` when the id is anything other than a
 * non-negative safe integer. Each failure mode (NaN, Infinity, float,
 * negative, overflow, wrong type) gets its own reason string so the
 * caller's error UI can show something more useful than "invalid id".
 */
export function assertSafeInvoiceId(id: unknown): asserts id is number {
  if (typeof id !== 'number') {
    throw new UnsafeInvoiceIdError(id, `expected a number, got ${typeof id}`);
  }
  if (Number.isNaN(id)) {
    throw new UnsafeInvoiceIdError(id, 'value is NaN');
  }
  if (!Number.isFinite(id)) {
    throw new UnsafeInvoiceIdError(id, 'value is Infinity or -Infinity');
  }
  if (!Number.isInteger(id)) {
    throw new UnsafeInvoiceIdError(id, 'value is not an integer');
  }
  if (id < MIN_SAFE_INVOICE_ID) {
    throw new UnsafeInvoiceIdError(id, 'value is negative');
  }
  if (id > MAX_SAFE_INVOICE_ID) {
    throw new UnsafeInvoiceIdError(
      id,
      `value exceeds MAX_SAFE_INTEGER (${MAX_SAFE_INVOICE_ID})`,
    );
  }
}
