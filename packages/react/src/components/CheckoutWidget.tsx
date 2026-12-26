import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ILNSdk,
  ILN_TESTNET,
  TOKENS,
  createFreighterSigner,
  formatAmount,
  parseAmount,
} from '@iln/sdk';
import type { ILNSdkConfig, Invoice } from '@iln/sdk';
import { ILNContext } from '../context/ILNContext';

export interface CheckoutWidgetProps {
  /** The invoice ID to fund (the checkout order). */
  orderId: bigint;
  /** Expected human-readable amount (e.g. "100.00") verified against the on-chain invoice. */
  amount: string;
  /** Expected token symbol or contract address (e.g. "USDC" or "C...") verified against the invoice. */
  token: string;
  /** Expected merchant's Stellar address (invoice freelancer) verified against the invoice. */
  merchantAddress: string;
  /** Optional token decimal precision override (defaults to the invoice token's known precision or 7). */
  tokenDecimals?: number;
  /** Optional SDK config override (defaults to ILN testnet). */
  sdkConfig?: Partial<ILNSdkConfig>;
  onSuccess?: (orderId: bigint, funder: string) => void;
  onError?: (error: Error) => void;
}

type PaymentStatus = 'idle' | 'connecting' | 'submitting' | 'success' | 'error';

interface TokenMetadata {
  symbol: string;
  decimals: number;
}

interface CheckoutVerification {
  matches: boolean;
  mismatches: string[];
  displayAmount: string;
  displayToken: string;
  merchantAddress: string;
  decimals: number;
}

interface InvoiceLookupClient {
  getInvoice(invoiceId: bigint): Promise<Invoice>;
  fundInvoice?(params: { funder: string; invoiceId: bigint }): Promise<void>;
}

const DEFAULT_TOKEN_DECIMALS = 7;

const KNOWN_TOKENS_BY_ADDRESS: Record<string, TokenMetadata> = {
  // Stellar Testnet SAC addresses
  CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC: { symbol: 'XLM', decimals: 7 },
  CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA: {
    symbol: TOKENS.USDC.symbol,
    decimals: TOKENS.USDC.decimals,
  },
  CCBINL4TCQVEQN2Q2GO66RS4CWUARIECZEJA7JVYQO3GVF4LG6HJN236: {
    symbol: TOKENS.EURC.symbol,
    decimals: TOKENS.EURC.decimals,
  },
  // Stellar Mainnet SAC addresses
  CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA: { symbol: 'XLM', decimals: 7 },
  CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75: {
    symbol: TOKENS.USDC.symbol,
    decimals: TOKENS.USDC.decimals,
  },
  CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV: {
    symbol: TOKENS.EURC.symbol,
    decimals: TOKENS.EURC.decimals,
  },
};

const KNOWN_TOKENS_BY_SYMBOL: Record<string, TokenMetadata> = {
  XLM: { symbol: 'XLM', decimals: 7 },
  USDC: { symbol: TOKENS.USDC.symbol, decimals: TOKENS.USDC.decimals },
  EURC: { symbol: TOKENS.EURC.symbol, decimals: TOKENS.EURC.decimals },
};

function resolveTokenMetadata(invoiceToken: string, tokenDecimalsOverride?: number): TokenMetadata {
  const trimmed = invoiceToken.trim();
  const byAddress = KNOWN_TOKENS_BY_ADDRESS[trimmed];
  if (byAddress) {
    return {
      symbol: byAddress.symbol,
      decimals: tokenDecimalsOverride ?? byAddress.decimals,
    };
  }

  const bySymbol = KNOWN_TOKENS_BY_SYMBOL[trimmed.toUpperCase()];
  if (bySymbol) {
    return {
      symbol: bySymbol.symbol,
      decimals: tokenDecimalsOverride ?? bySymbol.decimals,
    };
  }

  return {
    symbol: trimmed,
    decimals: tokenDecimalsOverride ?? DEFAULT_TOKEN_DECIMALS,
  };
}

function tokensMatch(invoiceToken: string, expectedToken: string, resolvedSymbol: string): boolean {
  const actual = invoiceToken.trim();
  const expected = expectedToken.trim();
  if (!actual || !expected) {
    return false;
  }
  if (actual === expected) {
    return true;
  }
  const actualByAddress = KNOWN_TOKENS_BY_ADDRESS[actual];
  if (actualByAddress && actualByAddress.symbol.toUpperCase() === expected.toUpperCase()) {
    return true;
  }
  const actualBySymbol = KNOWN_TOKENS_BY_SYMBOL[actual.toUpperCase()];
  if (actualBySymbol && actualBySymbol.symbol.toUpperCase() === expected.toUpperCase()) {
    return true;
  }
  return resolvedSymbol.toUpperCase() === expected.toUpperCase() && actual.toUpperCase() === expected.toUpperCase();
}

function verifyInvoiceAgainstCheckout(
  invoice: Invoice,
  expected: {
    orderId: bigint;
    amount: string;
    token: string;
    merchantAddress: string;
    tokenDecimals?: number;
  }
): CheckoutVerification {
  const invoiceId = BigInt(invoice.id);
  const invoiceAmount = BigInt(invoice.amount);
  const invoiceMerchant = (
    invoice.freelancer ??
    (invoice as unknown as { issuer?: string }).issuer ??
    ''
  ).trim();
  const tokenMeta = resolveTokenMetadata(invoice.token, expected.tokenDecimals);
  const displayAmount = formatAmount(invoiceAmount, { decimals: tokenMeta.decimals });
  const mismatches: string[] = [];

  if (invoiceId !== expected.orderId) {
    mismatches.push(
      `Invoice ID mismatch: expected #${expected.orderId.toString()}, loaded #${invoiceId.toString()}.`
    );
  }

  if (!tokensMatch(invoice.token, expected.token, tokenMeta.symbol)) {
    mismatches.push(
      `Token mismatch: expected ${expected.token}, on-chain invoice requires ${tokenMeta.symbol}.`
    );
  }

  let expectedRawAmount: bigint | null = null;
  try {
    expectedRawAmount = parseAmount(expected.amount, { decimals: tokenMeta.decimals });
  } catch {
    mismatches.push(
      `Amount mismatch: expected "${expected.amount}" is not valid for ${tokenMeta.symbol} (${tokenMeta.decimals} decimals).`
    );
  }

  if (expectedRawAmount !== null && expectedRawAmount !== invoiceAmount) {
    mismatches.push(
      `Amount mismatch: expected ${expected.amount} ${expected.token}, on-chain invoice is ${displayAmount} ${tokenMeta.symbol}.`
    );
  }

  if (!invoiceMerchant || invoiceMerchant !== expected.merchantAddress.trim()) {
    mismatches.push(
      `Merchant mismatch: expected ${expected.merchantAddress}, on-chain invoice belongs to ${invoiceMerchant || 'unknown'}.`
    );
  }

  return {
    matches: mismatches.length === 0,
    mismatches,
    displayAmount,
    displayToken: tokenMeta.symbol,
    merchantAddress: invoiceMerchant,
    decimals: tokenMeta.decimals,
  };
}

export function CheckoutWidget({
  orderId,
  amount,
  token,
  merchantAddress,
  tokenDecimals,
  sdkConfig,
  onSuccess,
  onError,
}: CheckoutWidgetProps): React.ReactElement {
  const contextClient = useContext(ILNContext) as InvoiceLookupClient | null;
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [isLoadingInvoice, setIsLoadingInvoice] = useState<boolean>(true);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus>('idle');
  const [paymentError, setPaymentError] = useState<string | null>(null);

  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    let cancelled = false;
    setIsLoadingInvoice(true);
    setLookupError(null);
    setInvoice(null);
    setPaymentStatus('idle');
    setPaymentError(null);

    async function fetchInvoice() {
      try {
        const readClient: InvoiceLookupClient =
          contextClient && !sdkConfig
            ? contextClient
            : new ILNSdk({
                ...ILN_TESTNET,
                ...sdkConfig,
              });

        const loaded = await readClient.getInvoice(orderId);
        if (cancelled) return;
        setInvoice(loaded);
      } catch (err) {
        if (cancelled) return;
        const error = err instanceof Error ? err : new Error(String(err));
        setLookupError(error.message);
        onErrorRef.current?.(error);
      } finally {
        if (!cancelled) {
          setIsLoadingInvoice(false);
        }
      }
    }

    void fetchInvoice();

    return () => {
      cancelled = true;
    };
  }, [orderId, sdkConfig, contextClient]);

  const verification = useMemo<CheckoutVerification | null>(() => {
    if (!invoice) return null;
    return verifyInvoiceAgainstCheckout(invoice, {
      orderId,
      amount,
      token,
      merchantAddress,
      tokenDecimals,
    });
  }, [invoice, orderId, amount, token, merchantAddress, tokenDecimals]);

  const canPay =
    !isLoadingInvoice &&
    !lookupError &&
    invoice !== null &&
    verification !== null &&
    verification.matches &&
    paymentStatus !== 'connecting' &&
    paymentStatus !== 'submitting' &&
    paymentStatus !== 'success';

  async function handlePay() {
    if (!canPay || !invoice || !verification || !verification.matches) {
      return;
    }

    setPaymentStatus('connecting');
    setPaymentError(null);
    try {
      const signer = createFreighterSigner();
      const funder = await signer.getPublicKey();

      setPaymentStatus('submitting');

      const verifiedInvoiceId = BigInt(invoice.id);
      if (contextClient && !sdkConfig && typeof contextClient.fundInvoice === 'function') {
        await contextClient.fundInvoice({ funder, invoiceId: verifiedInvoiceId });
      } else {
        const sdk = new ILNSdk({
          ...ILN_TESTNET,
          ...sdkConfig,
          signer,
        });

        await sdk.fundInvoice({ funder, invoiceId: verifiedInvoiceId });
      }

      setPaymentStatus('success');
      onSuccess?.(verifiedInvoiceId, funder);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      setPaymentStatus('error');
      setPaymentError(error.message);
      onError?.(error);
    }
  }

  const verifiedMerchant = verification?.merchantAddress ?? '';
  const displayAmount = verification?.displayAmount ?? '';
  const displayToken = verification?.displayToken ?? '';

  return (
    <div style={styles.container} role="region" aria-label="Checkout">
      {isLoadingInvoice && (
        <p style={styles.loading} role="status" aria-busy="true">
          Verifying invoice #{orderId.toString()}…
        </p>
      )}

      {!isLoadingInvoice && lookupError && (
        <p style={styles.error} role="alert">
          Unable to verify invoice: {lookupError}
        </p>
      )}

      {!isLoadingInvoice && !lookupError && verification && (
        <>
          <p style={styles.summary}>
            Pay{' '}
            <strong>
              {displayAmount} {displayToken}
            </strong>{' '}
            to{' '}
            <code style={styles.address} title={verifiedMerchant}>
              {verifiedMerchant.slice(0, 8)}…
            </code>
          </p>

          {!verification.matches && (
            <div style={styles.mismatch} role="alert">
              <p style={styles.mismatchTitle}>
                Checkout details do not match on-chain invoice #{orderId.toString()}. Funding is
                blocked.
              </p>
              <ul style={styles.mismatchList}>
                {verification.mismatches.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      {paymentStatus === 'error' && paymentError && (
        <p style={styles.error} role="alert">
          {paymentError}
        </p>
      )}

      {paymentStatus === 'success' ? (
        <p style={styles.success} role="status">
          Payment submitted ✓
        </p>
      ) : (
        <button
          style={canPay ? styles.button : { ...styles.button, ...styles.buttonDisabled }}
          onClick={handlePay}
          disabled={!canPay}
          aria-busy={
            isLoadingInvoice || paymentStatus === 'connecting' || paymentStatus === 'submitting'
          }
          aria-label={
            isLoadingInvoice
              ? 'Verifying invoice'
              : lookupError
              ? 'Invoice verification failed'
              : verification && !verification.matches
              ? 'Checkout details mismatch'
              : paymentStatus === 'connecting'
              ? 'Connecting wallet'
              : paymentStatus === 'submitting'
              ? 'Submitting payment'
              : `Pay ${displayAmount} ${displayToken}`
          }
        >
          {isLoadingInvoice
            ? 'Verifying invoice…'
            : lookupError
            ? 'Verification failed'
            : verification && !verification.matches
            ? 'Checkout mismatch — payment blocked'
            : paymentStatus === 'connecting'
            ? 'Connecting wallet…'
            : paymentStatus === 'submitting'
            ? 'Submitting…'
            : `Pay ${displayAmount} ${displayToken}`}
        </button>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    fontFamily: 'sans-serif',
    border: '1px solid #e2e8f0',
    borderRadius: 8,
    padding: '1.25rem 1.5rem',
    maxWidth: 360,
    boxSizing: 'border-box',
  },
  summary: { margin: '0 0 1rem', fontSize: 15 },
  loading: { margin: '0 0 1rem', fontSize: 14, color: '#475569' },
  address: { fontSize: 13, background: '#f1f5f9', padding: '1px 4px', borderRadius: 4 },
  button: {
    width: '100%',
    padding: '0.625rem 1rem',
    background: '#6366f1',
    color: '#fff',
    border: 'none',
    borderRadius: 6,
    fontSize: 15,
    cursor: 'pointer',
  },
  buttonDisabled: {
    opacity: 0.6,
    cursor: 'not-allowed',
  },
  mismatch: {
    margin: '0 0 0.75rem',
    padding: '0.625rem 0.75rem',
    background: '#fef2f2',
    border: '1px solid #fecaca',
    borderRadius: 6,
    color: '#b91c1c',
    fontSize: 13,
  },
  mismatchTitle: { margin: '0 0 0.375rem', fontWeight: 600 },
  mismatchList: { margin: 0, paddingLeft: '1.125rem' },
  success: { margin: 0, color: '#16a34a', fontWeight: 600 },
  error: { margin: '0 0 0.75rem', color: '#dc2626', fontSize: 13 },
};
