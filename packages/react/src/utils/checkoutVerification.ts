/**
 * Checkout-vs-invoice verification (#1668).
 *
 * The checkout flow currently feeds Freighter whatever the caller
 * passed in. If a page component is wrong — or tampered with via a
 * storage/URL hop — the wallet signs the wrong transaction. This
 * module is the diffing step the flow runs *before* opening the
 * wallet: it compares the user-visible checkout details against the
 * authoritative invoice (fetched server-side) and reports every
 * field that disagrees so the UI can refuse to proceed with a
 * specific error.
 *
 * Pure function — the React caller fetches the invoice, calls
 * `verifyCheckout(invoice, checkout)`, and opens Freighter only when
 * the result is `ok: true`.
 */

export interface InvoiceSnapshot {
  id: string;
  amount: bigint;
  tokenCode: string;
  recipient: string;
  memo: string | null;
}

export interface CheckoutInputs {
  invoiceId: string;
  amount: bigint;
  tokenCode: string;
  recipient: string;
  memo?: string | null;
}

export type CheckoutMismatchField =
  | 'invoiceId'
  | 'amount'
  | 'tokenCode'
  | 'recipient'
  | 'memo';

export interface CheckoutMismatch {
  field: CheckoutMismatchField;
  expected: string;
  got: string;
}

export type CheckoutVerificationResult =
  | { ok: true }
  | { ok: false; mismatches: CheckoutMismatch[] };

function normaliseMemo(memo: string | null | undefined): string {
  if (memo === null || memo === undefined) return '';
  return memo.trim();
}

function normaliseAccount(addr: string): string {
  // Stellar public keys are base32; case matters by spec so a case
  // difference is a real mismatch, not a formatting one. Trim only.
  return addr.trim();
}

/**
 * Diff the checkout the user is about to sign against the invoice
 * the server has on file. Returns `{ ok: true }` when every field
 * matches; otherwise returns every mismatching field so the UI can
 * show a specific error ("recipient on file is G…X, you were about
 * to send to G…Y") instead of a generic "verification failed".
 */
export function verifyCheckout(
  invoice: InvoiceSnapshot,
  checkout: CheckoutInputs,
): CheckoutVerificationResult {
  const mismatches: CheckoutMismatch[] = [];

  if (invoice.id !== checkout.invoiceId) {
    mismatches.push({
      field: 'invoiceId',
      expected: invoice.id,
      got: checkout.invoiceId,
    });
  }
  if (invoice.amount !== checkout.amount) {
    mismatches.push({
      field: 'amount',
      expected: invoice.amount.toString(),
      got: checkout.amount.toString(),
    });
  }
  if (invoice.tokenCode !== checkout.tokenCode) {
    mismatches.push({
      field: 'tokenCode',
      expected: invoice.tokenCode,
      got: checkout.tokenCode,
    });
  }
  const expectedRecipient = normaliseAccount(invoice.recipient);
  const gotRecipient = normaliseAccount(checkout.recipient);
  if (expectedRecipient !== gotRecipient) {
    mismatches.push({
      field: 'recipient',
      expected: expectedRecipient,
      got: gotRecipient,
    });
  }
  const expectedMemo = normaliseMemo(invoice.memo);
  const gotMemo = normaliseMemo(checkout.memo);
  if (expectedMemo !== gotMemo) {
    mismatches.push({ field: 'memo', expected: expectedMemo, got: gotMemo });
  }

  return mismatches.length === 0 ? { ok: true } : { ok: false, mismatches };
}
