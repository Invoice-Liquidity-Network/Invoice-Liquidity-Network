import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { Invoice } from '@iln/sdk';
import { CheckoutWidget } from './CheckoutWidget';
import { TestWrapper } from '../test/wrapper';
import { createMockILNClient } from '../test/mocks';

const TESTNET_USDC_SAC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const TESTNET_EURC_SAC = 'CCBINL4TCQVEQN2Q2GO66RS4CWUARIECZEJA7JVYQO3GVF4LG6HJN236';
const MERCHANT_ADDR = 'GDRMKYQMTNZ3XPRF7K7L3PFBJQI2S2Y2E3KJQF3KHKY3XT3LZXG3G5X2';
const OTHER_MERCHANT = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const FUNDER_ADDR = 'GBFUNDERADDRESS1234567890123456789012345678901234567890A';

const {
  mockGetInvoice,
  mockFundInvoice,
  mockGetPublicKey,
  mockCreateFreighterSigner,
} = vi.hoisted(() => {
  const mockGetInvoice = vi.fn();
  const mockFundInvoice = vi.fn();
  const mockGetPublicKey = vi.fn();
  const mockCreateFreighterSigner = vi.fn(() => ({
    getPublicKey: mockGetPublicKey,
    signTransaction: vi.fn(),
  }));
  return {
    mockGetInvoice,
    mockFundInvoice,
    mockGetPublicKey,
    mockCreateFreighterSigner,
  };
});

vi.mock('@iln/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@iln/sdk')>();
  class MockILNSdk {
    getInvoice = mockGetInvoice;
    fundInvoice = mockFundInvoice;
  }
  return {
    ...actual,
    ILNSdk: MockILNSdk,
    createFreighterSigner: mockCreateFreighterSigner,
  };
});

function makeInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: 42n,
    freelancer: MERCHANT_ADDR,
    payer: 'GPAYERADDRESS123456789012345678901234567890123456789012A',
    token: TESTNET_USDC_SAC,
    amount: 100_0000000n, // 100 USDC (7 decimals)
    dueDate: 1735689600,
    discountRate: 300,
    status: 'Pending',
    funder: null,
    fundedAt: null,
    amountFunded: 0n,
    amountPaid: 0n,
    submitterReputation: 85,
    referralCode: null,
    allowedLps: null,
    isAuction: false,
    auctionStartRate: null,
    auctionMinRate: null,
    auctionRateDecayPerHour: null,
    auctionStartedAt: null,
    ...overrides,
  };
}

describe('CheckoutWidget', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetInvoice.mockResolvedValue(makeInvoice());
    mockFundInvoice.mockResolvedValue(undefined);
    mockGetPublicKey.mockResolvedValue(FUNDER_ADDR);
  });

  it('does not prompt the wallet before invoice details load', async () => {
    let resolveInvoice!: (invoice: Invoice) => void;
    mockGetInvoice.mockReturnValue(
      new Promise<Invoice>((resolve) => {
        resolveInvoice = resolve;
      })
    );

    render(
      <CheckoutWidget
        orderId={42n}
        amount="100.00"
        token="USDC"
        merchantAddress={MERCHANT_ADDR}
      />
    );

    expect(screen.getByText(/Verifying invoice #42/i)).toBeTruthy();
    const button = screen.getByRole('button', { name: /Verifying invoice/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(button);
    expect(mockCreateFreighterSigner).not.toHaveBeenCalled();
    expect(mockFundInvoice).not.toHaveBeenCalled();

    resolveInvoice(makeInvoice());
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Pay 100\.0000000 USDC/i })).toBeTruthy();
    });
    expect(mockCreateFreighterSigner).not.toHaveBeenCalled();
  });

  it('displays verified invoice fields with invoice token precision and funds matching invoice', async () => {
    const onSuccess = vi.fn();
    mockGetInvoice.mockResolvedValue(makeInvoice({ amount: 12_3450000n }));

    render(
      <CheckoutWidget
        orderId={42n}
        amount="12.345"
        token="USDC"
        merchantAddress={MERCHANT_ADDR}
        onSuccess={onSuccess}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('12.3450000 USDC')).toBeTruthy();
    });
    expect(screen.getByTitle(MERCHANT_ADDR)).toBeTruthy();

    const payButton = screen.getByRole('button', { name: 'Pay 12.3450000 USDC' });
    expect((payButton as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(payButton);

    await waitFor(() => {
      expect(screen.getByText(/Payment submitted/i)).toBeTruthy();
    });

    expect(mockCreateFreighterSigner).toHaveBeenCalledTimes(1);
    expect(mockFundInvoice).toHaveBeenCalledWith({
      funder: FUNDER_ADDR,
      invoiceId: 42n,
    });
    expect(onSuccess).toHaveBeenCalledWith(42n, FUNDER_ADDR);
  });

  it('uses custom token precision when formatting and verifying amounts', async () => {
    mockGetInvoice.mockResolvedValue(
      makeInvoice({
        token: 'CCUSTOMTOKENCONTRACTID',
        amount: 25_500000n, // 25.5 with 6 decimals
      })
    );

    render(
      <CheckoutWidget
        orderId={42n}
        amount="25.5"
        token="CCUSTOMTOKENCONTRACTID"
        tokenDecimals={6}
        merchantAddress={MERCHANT_ADDR}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('25.500000 CCUSTOMTOKENCONTRACTID')).toBeTruthy();
    });
    const payButton = screen.getByRole('button', {
      name: 'Pay 25.500000 CCUSTOMTOKENCONTRACTID',
    });
    expect((payButton as HTMLButtonElement).disabled).toBe(false);
  });

  it('blocks funding when on-chain amount does not match checkout amount', async () => {
    mockGetInvoice.mockResolvedValue(makeInvoice({ amount: 250_0000000n }));

    render(
      <CheckoutWidget
        orderId={42n}
        amount="100.00"
        token="USDC"
        merchantAddress={MERCHANT_ADDR}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy();
    });
    expect(screen.getByText('250.0000000 USDC')).toBeTruthy();
    expect(screen.getByText(/Amount mismatch/i)).toBeTruthy();

    const button = screen.getByRole('button', { name: /Checkout details mismatch/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(button);
    expect(mockCreateFreighterSigner).not.toHaveBeenCalled();
    expect(mockFundInvoice).not.toHaveBeenCalled();
  });

  it('blocks funding when on-chain token does not match checkout token', async () => {
    mockGetInvoice.mockResolvedValue(makeInvoice({ token: TESTNET_EURC_SAC }));

    render(
      <CheckoutWidget
        orderId={42n}
        amount="100.00"
        token="USDC"
        merchantAddress={MERCHANT_ADDR}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy();
    });
    expect(screen.getByText('100.0000000 EURC')).toBeTruthy();
    expect(screen.getByText(/Token mismatch/i)).toBeTruthy();

    const button = screen.getByRole('button', { name: /Checkout details mismatch/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(button);
    expect(mockCreateFreighterSigner).not.toHaveBeenCalled();
    expect(mockFundInvoice).not.toHaveBeenCalled();
  });

  it('blocks funding when on-chain merchant (freelancer) does not match checkout merchantAddress', async () => {
    mockGetInvoice.mockResolvedValue(makeInvoice({ freelancer: OTHER_MERCHANT }));

    render(
      <CheckoutWidget
        orderId={42n}
        amount="100.00"
        token="USDC"
        merchantAddress={MERCHANT_ADDR}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy();
    });
    expect(screen.getByTitle(OTHER_MERCHANT)).toBeTruthy();
    expect(screen.getByText(/Merchant mismatch/i)).toBeTruthy();

    const button = screen.getByRole('button', { name: /Checkout details mismatch/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(button);
    expect(mockCreateFreighterSigner).not.toHaveBeenCalled();
    expect(mockFundInvoice).not.toHaveBeenCalled();
  });

  it('blocks funding when loaded invoice ID does not match orderId', async () => {
    mockGetInvoice.mockResolvedValue(makeInvoice({ id: 99n }));

    render(
      <CheckoutWidget
        orderId={42n}
        amount="100.00"
        token="USDC"
        merchantAddress={MERCHANT_ADDR}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy();
    });
    expect(screen.getByText(/Invoice ID mismatch/i)).toBeTruthy();

    const button = screen.getByRole('button', { name: /Checkout details mismatch/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(button);
    expect(mockFundInvoice).not.toHaveBeenCalled();
  });

  it('surfaces invoice lookup failures through onError and blocks funding', async () => {
    const lookupError = new Error('Invoice #42 not found');
    const onError = vi.fn();
    mockGetInvoice.mockRejectedValue(lookupError);

    render(
      <CheckoutWidget
        orderId={42n}
        amount="100.00"
        token="USDC"
        merchantAddress={MERCHANT_ADDR}
        onError={onError}
      />
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy();
    });
    expect(screen.getByText(/Invoice #42 not found/i)).toBeTruthy();
    expect(onError).toHaveBeenCalledWith(lookupError);

    const button = screen.getByRole('button', { name: /Invoice verification failed/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(button);
    expect(mockCreateFreighterSigner).not.toHaveBeenCalled();
    expect(mockFundInvoice).not.toHaveBeenCalled();
  });

  it('uses the configured ILNProvider client when wrapped in ILNProvider', async () => {
    const providerGetInvoice = vi.fn().mockResolvedValue(makeInvoice());
    const providerFundInvoice = vi.fn().mockResolvedValue(undefined);
    const client = createMockILNClient({
      getInvoice: providerGetInvoice,
      fundInvoice: providerFundInvoice,
    });

    render(
      <TestWrapper client={client}>
        <CheckoutWidget
          orderId={42n}
          amount="100"
          token="USDC"
          merchantAddress={MERCHANT_ADDR}
        />
      </TestWrapper>
    );

    await waitFor(() => {
      expect(screen.getByText('100.0000000 USDC')).toBeTruthy();
    });
    expect(providerGetInvoice).toHaveBeenCalledWith(42n);
    expect(mockGetInvoice).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Pay 100.0000000 USDC' }));

    await waitFor(() => {
      expect(screen.getByText(/Payment submitted/i)).toBeTruthy();
    });
    expect(providerFundInvoice).toHaveBeenCalledWith({
      funder: FUNDER_ADDR,
      invoiceId: 42n,
    });
    expect(mockFundInvoice).not.toHaveBeenCalled();
  });
});
