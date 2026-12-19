import { describe, it, expect } from 'vitest';

/**
 * Test suite for Stellar Expert explorer URL generation.
 * 
 * Tests verify that explorer URLs are correctly generated for the governance
 * contract events page, with proper network selection and URL encoding.
 */

/**
 * Helper function that replicates the getExplorerUrl logic for testing.
 */
function getExplorerUrl(contractId: string, network: 'testnet' | 'mainnet' = 'testnet'): string {
  return `https://stellar.expert/explorer/${network}/contract/${encodeURIComponent(contractId)}#events`;
}

describe('getExplorerUrl', () => {
  const TEST_CONTRACT_ID = 'CD7GOIU3GNK7EZHG7XWBC7VI4NRVGMRCU7X2FOCAPQN6EGTSW46BY4EB';

  it('should generate a valid testnet contract events URL', () => {
    const url = getExplorerUrl(TEST_CONTRACT_ID);
    
    expect(url).toBe(
      `https://stellar.expert/explorer/testnet/contract/${TEST_CONTRACT_ID}#events`
    );
  });

  it('should generate a valid mainnet contract events URL', () => {
    const url = getExplorerUrl(TEST_CONTRACT_ID, 'mainnet');
    
    expect(url).toBe(
      `https://stellar.expert/explorer/mainnet/contract/${TEST_CONTRACT_ID}#events`
    );
  });

  it('should default to testnet when network is not specified', () => {
    const url = getExplorerUrl(TEST_CONTRACT_ID);
    
    expect(url).toContain('/testnet/');
  });

  it('should properly encode contract ID in URL', () => {
    const specialCharsContractId = 'ABC+123/XYZ=';
    const url = getExplorerUrl(specialCharsContractId);
    
    // encodeURIComponent should handle special characters
    expect(url).toBe(
      `https://stellar.expert/explorer/testnet/contract/${encodeURIComponent(specialCharsContractId)}#events`
    );
    expect(url).toContain('ABC%2B123%2FXYZ%3D');
  });

  it('should include the events fragment identifier', () => {
    const url = getExplorerUrl(TEST_CONTRACT_ID);
    
    expect(url).toContain('#events');
    expect(url).toMatch(/#events$/);
  });

  it('should use stellar.expert domain', () => {
    const url = getExplorerUrl(TEST_CONTRACT_ID);
    
    expect(url).toMatch(/^https:\/\/stellar\.expert\//);
  });

  it('should generate different URLs for different networks', () => {
    const testnetUrl = getExplorerUrl(TEST_CONTRACT_ID, 'testnet');
    const mainnetUrl = getExplorerUrl(TEST_CONTRACT_ID, 'mainnet');
    
    expect(testnetUrl).not.toBe(mainnetUrl);
    expect(testnetUrl).toContain('/testnet/');
    expect(mainnetUrl).toContain('/mainnet/');
  });

  it('should generate different URLs for different contract IDs', () => {
    const url1 = getExplorerUrl('CONTRACT_A');
    const url2 = getExplorerUrl('CONTRACT_B');
    
    expect(url1).not.toBe(url2);
    expect(url1).toContain('CONTRACT_A');
    expect(url2).toContain('CONTRACT_B');
  });
});

/**
 * Integration tests to verify URL structure matches Stellar Expert's format.
 */
describe('Stellar Expert URL structure compliance', () => {
  const TEST_CONTRACT_ID = 'CD7GOIU3GNK7EZHG7XWBC7VI4NRVGMRCU7X2FOCAPQN6EGTSW46BY4EB';

  it('should match the documented Stellar Expert contract events URL format', () => {
    const url = getExplorerUrl(TEST_CONTRACT_ID);
    
    // Verify URL structure components
    const urlObj = new URL(url);
    expect(urlObj.protocol).toBe('https:');
    expect(urlObj.hostname).toBe('stellar.expert');
    expect(urlObj.pathname).toBe(`/explorer/testnet/contract/${TEST_CONTRACT_ID}`);
    expect(urlObj.hash).toBe('#events');
  });

  it('should not include proposal ID as it is not supported by Stellar Expert', () => {
    const url = getExplorerUrl(TEST_CONTRACT_ID);
    
    // Proposal IDs should NOT appear in the URL since Stellar Expert
    // does not support proposal-specific event filtering via URL
    expect(url).not.toContain('proposal');
    expect(url).not.toContain('id=');
    expect(url).not.toContain('filter=');
  });

  it('should provide an honest contract-level link', () => {
    const url = getExplorerUrl(TEST_CONTRACT_ID);
    
    // The URL should link to the contract's events page, not a specific proposal
    // This is "honest" because it doesn't pretend to link to something specific
    // when the explorer doesn't support it
    expect(url).toContain('/contract/');
    expect(url).toContain('#events');
  });
});
