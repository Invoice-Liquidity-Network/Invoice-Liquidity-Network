import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, statSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, createCipheriv, randomBytes } from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';

describe('wallet encryption and permissions', () => {
  let tempHome: string;
  let originalHome: string | undefined;
  let walletMod: typeof import('../src/wallet');
  let cliMod: typeof import('../src/cli');

  beforeAll(async () => {
    originalHome = process.env.HOME;
    tempHome = mkdtempSync(join(tmpdir(), 'iln-wallet-test-'));
    process.env.HOME = tempHome;
    walletMod = await import('../src/wallet');
    cliMod = await import('../src/cli');
  });

  afterAll(() => {
    if (originalHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = originalHome;
    }
    rmSync(tempHome, { recursive: true, force: true });
  });

  it('encrypts with v2 scrypt + AES-256-GCM and round-trips plaintext', () => {
    const plaintext = JSON.stringify({ secret: 'STESTSECRET', publicKey: 'GTEST' });
    const encrypted = walletMod.encryptData(plaintext, 'strong-passphrase');
    const parts = encrypted.split(':');

    expect(parts).toHaveLength(5);
    expect(parts[0]).toBe('v2');
    expect(walletMod.decryptData(encrypted, 'strong-passphrase')).toBe(plaintext);
  });

  it('rejects tampered ciphertext or wrong password via AEAD auth tag', () => {
    const encrypted = walletMod.encryptData('sensitive-secret', 'correct-password');
    const parts = encrypted.split(':');
    const tampered = [
      parts[0],
      parts[1],
      parts[2],
      parts[3],
      Buffer.from('tampered-ciphertext').toString('hex'),
    ].join(':');

    expect(() => walletMod.decryptData(tampered, 'correct-password')).toThrow();
    expect(() => walletMod.decryptData(encrypted, 'wrong-password')).toThrow();
  });

  it('retains backwards-compatible decryption for legacy v1 SHA-256 + AES-256-CBC payloads', () => {
    const password = 'legacy-password';
    const salt = randomBytes(16);
    const key = createHash('sha256')
      .update(Buffer.concat([salt, Buffer.from(password)]))
      .digest();
    const iv = randomBytes(16);
    const cipher = createCipheriv('aes-256-cbc', key, iv);
    const encrypted = Buffer.concat([cipher.update('legacy-secret', 'utf8'), cipher.final()]);
    const legacyPayload = `${salt.toString('hex')}:${iv.toString('hex')}:${encrypted.toString('hex')}`;

    expect(walletMod.decryptData(legacyPayload, password)).toBe('legacy-secret');
  });

  it('writes wallet files with 0600 permissions and directory with 0700 permissions', () => {
    const info = walletMod.createWallet('primary-wallet', 's3cr3t-pass');
    expect(info.name).toBe('primary-wallet');

    const walletFile = join(walletMod.WALLET_DIR, 'primary-wallet.enc');
    const indexFile = join(walletMod.WALLET_DIR, 'index.json');
    expect(existsSync(walletFile)).toBe(true);

    const dirMode = statSync(walletMod.WALLET_DIR).mode & 0o777;
    const walletMode = statSync(walletFile).mode & 0o777;
    const indexMode = statSync(indexFile).mode & 0o777;

    expect(dirMode).toBe(0o700);
    expect(walletMode).toBe(0o600);
    expect(indexMode).toBe(0o600);

    const raw = readFileSync(walletFile, 'utf8');
    expect(raw.startsWith('v2:')).toBe(true);
    const decrypted = JSON.parse(walletMod.decryptData(raw, 's3cr3t-pass')) as {
      secretKey: string;
      publicKey: string;
    };
    expect(decrypted.publicKey).toBe(info.publicKey);

    const importedKp = Keypair.random();
    const imported = walletMod.importWallet('imported-wallet', importedKp.secret(), 'import-pass');
    expect(imported.publicKey).toBe(importedKp.publicKey());
    const importedFile = join(walletMod.WALLET_DIR, 'imported-wallet.enc');
    expect(statSync(importedFile).mode & 0o777).toBe(0o600);
  });

  it('rejects --password and --secret flags on wallet subcommands', async () => {
    const { Writable } = await import('node:stream');
    const makeStream = () => {
      const chunks: string[] = [];
      return new Writable({
        write(chunk, _enc, cb) {
          chunks.push(chunk.toString());
          cb();
        },
      });
    };

    const createExit = await cliMod.runCli(
      ['node', 'iln', 'wallet', 'create', '--name', 'test', '--password', 'leak'],
      { stdout: makeStream(), stderr: makeStream() }
    );
    expect(createExit).not.toBe(0);

    const importExit = await cliMod.runCli(
      ['node', 'iln', 'wallet', 'import', '--name', 'test', '--secret', 'SABC'],
      { stdout: makeStream(), stderr: makeStream() }
    );
    expect(importExit).not.toBe(0);
  });
});
