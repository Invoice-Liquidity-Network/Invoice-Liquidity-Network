import { Keypair } from '@stellar/stellar-sdk';
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import {
  createHash,
  randomBytes,
  createCipheriv,
  createDecipheriv,
  scryptSync,
} from 'node:crypto';

const WALLET_DIR = join(homedir(), '.iln', 'wallets');
const WALLET_INDEX_FILE = join(WALLET_DIR, 'index.json');

const SCRYPT_PARAMS = {
  N: 32768,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024,
} as const;
const KEY_LENGTH = 32;
const GCM_IV_LENGTH = 12;
const GCM_TAG_LENGTH = 16;
const FORMAT_V2_PREFIX = 'v2';

export interface WalletInfo {
  name: string;
  publicKey: string;
  createdAt: string;
}

export interface WalletIndex {
  wallets: WalletInfo[];
}

function ensureWalletDir(): void {
  if (!existsSync(WALLET_DIR)) {
    mkdirSync(WALLET_DIR, { recursive: true, mode: 0o700 });
  }
  chmodSync(WALLET_DIR, 0o700);
}

function loadWalletIndex(): WalletIndex {
  ensureWalletDir();
  if (!existsSync(WALLET_INDEX_FILE)) {
    return { wallets: [] };
  }
  const content = readFileSync(WALLET_INDEX_FILE, 'utf8');
  return JSON.parse(content) as WalletIndex;
}

function saveWalletIndex(index: WalletIndex): void {
  ensureWalletDir();
  writeFileSync(WALLET_INDEX_FILE, JSON.stringify(index, null, 2), { mode: 0o600 });
  chmodSync(WALLET_INDEX_FILE, 0o600);
}

function deriveKeyScrypt(password: string, salt: Buffer): Buffer {
  return scryptSync(password, salt, KEY_LENGTH, SCRYPT_PARAMS);
}

function deriveLegacyKeySha256(password: string, salt: Buffer): Buffer {
  return createHash('sha256')
    .update(Buffer.concat([salt, Buffer.from(password)]))
    .digest();
}

export function encryptData(data: string, password: string): string {
  const salt = randomBytes(16);
  const key = deriveKeyScrypt(password, salt);
  const iv = randomBytes(GCM_IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_TAG_LENGTH });
  const encrypted = Buffer.concat([cipher.update(data, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${FORMAT_V2_PREFIX}:${salt.toString('hex')}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptData(payload: string, password: string): string {
  const parts = payload.split(':');
  if (parts.length === 5 && parts[0] === FORMAT_V2_PREFIX) {
    const [, saltHex, ivHex, tagHex, ciphertextHex] = parts;
    const salt = Buffer.from(saltHex, 'hex');
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(tagHex, 'hex');
    const ciphertext = Buffer.from(ciphertextHex, 'hex');
    const key = deriveKeyScrypt(password, salt);
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_TAG_LENGTH });
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }

  if (parts.length === 3) {
    const [saltHex, ivHex, ciphertextHex] = parts;
    const salt = Buffer.from(saltHex, 'hex');
    const iv = Buffer.from(ivHex, 'hex');
    const ciphertext = Buffer.from(ciphertextHex, 'hex');
    const key = deriveLegacyKeySha256(password, salt);
    const decipher = createDecipheriv('aes-256-cbc', key, iv);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }

  throw new Error('Invalid encrypted wallet payload format.');
}

function writeEncryptedWalletFile(walletFile: string, encryptedData: string): void {
  ensureWalletDir();
  writeFileSync(walletFile, encryptedData, { mode: 0o600 });
  chmodSync(walletFile, 0o600);
}

export function createWallet(name: string, password: string): WalletInfo {
  const index = loadWalletIndex();

  if (index.wallets.some((w) => w.name === name)) {
    throw new Error(`Wallet '${name}' already exists.`);
  }

  const keypair = Keypair.random();
  const walletData = {
    secretKey: keypair.secret(),
    publicKey: keypair.publicKey(),
    createdAt: new Date().toISOString(),
  };

  const encryptedData = encryptData(JSON.stringify(walletData), password);
  const walletFile = join(WALLET_DIR, `${name}.enc`);
  writeEncryptedWalletFile(walletFile, encryptedData);

  const walletInfo: WalletInfo = {
    name,
    publicKey: keypair.publicKey(),
    createdAt: walletData.createdAt,
  };

  index.wallets.push(walletInfo);
  saveWalletIndex(index);

  return walletInfo;
}

export function importWallet(name: string, secretKey: string, password: string): WalletInfo {
  const index = loadWalletIndex();

  if (index.wallets.some((w) => w.name === name)) {
    throw new Error(`Wallet '${name}' already exists.`);
  }

  if (!secretKey.startsWith('S')) {
    throw new Error("Invalid Stellar secret key. Must start with 'S'.");
  }

  let keypair: Keypair;
  try {
    keypair = Keypair.fromSecret(secretKey);
  } catch {
    throw new Error('Invalid Stellar secret key format.');
  }

  const walletData = {
    secretKey: keypair.secret(),
    publicKey: keypair.publicKey(),
    createdAt: new Date().toISOString(),
  };

  const encryptedData = encryptData(JSON.stringify(walletData), password);
  const walletFile = join(WALLET_DIR, `${name}.enc`);
  writeEncryptedWalletFile(walletFile, encryptedData);

  const walletInfo: WalletInfo = {
    name,
    publicKey: keypair.publicKey(),
    createdAt: walletData.createdAt,
  };

  index.wallets.push(walletInfo);
  saveWalletIndex(index);

  return walletInfo;
}

export function listWallets(): WalletInfo[] {
  const index = loadWalletIndex();
  return index.wallets;
}

export function deleteWallet(name: string): void {
  const index = loadWalletIndex();
  const walletIndex = index.wallets.findIndex((w) => w.name === name);

  if (walletIndex === -1) {
    throw new Error(`Wallet '${name}' not found.`);
  }

  const walletFile = join(WALLET_DIR, `${name}.enc`);
  if (existsSync(walletFile)) {
    unlinkSync(walletFile);
  }

  index.wallets.splice(walletIndex, 1);
  saveWalletIndex(index);
}

export async function fundWalletFromFriendbot(
  publicKey: string,
  friendbotUrl: string = 'https://friendbot.stellar.org'
): Promise<void> {
  const response = await fetch(`${friendbotUrl}?addr=${publicKey}`);
  if (!response.ok) {
    throw new Error(`Failed to fund account: ${response.statusText}`);
  }
}

export { WALLET_DIR };
