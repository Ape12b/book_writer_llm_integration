import { existsSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { AppError, type CredentialStoreInfo } from '@nocturne/domain';
import type { ManagedFiles } from './managed-files';

/**
 * Encrypts and decrypts one secret with a key the operating system protects. The desktop app supplies Electron `safeStorage`
 * (Windows DPAPI, async API). Tests supply a clearly labelled mock. There is no software fallback: when the cipher is unavailable,
 * no secret is stored.
 */
export interface SecretCipher {
  isAvailable(): Promise<boolean>;
  encrypt(plain: string): Promise<Uint8Array>;
  decrypt(data: Uint8Array): Promise<{ text: string; reEncrypt: boolean }>;
  /** One sentence for the UI: what protects the key, or why nothing does. */
  describe(): string;
}

/** The default when no operating-system cipher was provided: stores nothing, says so. */
export const unavailableCipher: SecretCipher = {
  isAvailable: async () => false,
  encrypt: async () => { throw new AppError('STORAGE', 'Credential protection is not available.', { kind: 'credential_store_unavailable' }); },
  decrypt: async () => { throw new AppError('STORAGE', 'Credential protection is not available.', { kind: 'credential_store_unavailable' }); },
  describe: () => 'No operating-system credential protection is available in this session.'
};

const MAGIC = Buffer.from('NCRED1\n', 'utf8');
const ID = /^[0-9a-f-]{36}$/i;

const unavailableError = (): AppError => new AppError(
  'STORAGE',
  'This computer cannot protect API keys right now (operating-system encryption is unavailable), so Nocturne will not store one. Connections that need no key still work.',
  { kind: 'credential_store_unavailable' }
);

/**
 * API keys on disk: one file per connection under `secrets/`, holding only operating-system-encrypted bytes behind a short header.
 * The directory is outside the catalog database and outside backups. A key file is written under a pending name first and renamed
 * only after the catalog row is committed, so a failed save never leaves a half-applied key.
 */
export class CredentialVault {
  constructor(private readonly files: ManagedFiles, private readonly cipher: SecretCipher) {}

  async info(): Promise<CredentialStoreInfo> {
    let available = false;
    try { available = await this.cipher.isAvailable(); } catch { available = false; }
    return { available, description: this.cipher.describe() };
  }

  private rel(id: string, ext: 'bin' | 'pending'): string {
    if (!ID.test(id)) throw new AppError('VALIDATION', 'Invalid connection id');
    return `secrets/${id}.${ext}`;
  }

  has(id: string): boolean {
    return existsSync(this.files.resolve(this.rel(id, 'bin')));
  }

  /** Encrypts a secret. Throws a typed STORAGE error (kind `credential_store_unavailable`) when the OS cannot protect it. */
  async seal(secret: string): Promise<Buffer> {
    let ok = false;
    try { ok = await this.cipher.isAvailable(); } catch { ok = false; }
    if (!ok) throw unavailableError();
    try {
      return Buffer.concat([MAGIC, Buffer.from(await this.cipher.encrypt(secret))]);
    } catch {
      // The cipher's own message is not passed on: it could quote its input.
      throw new AppError('STORAGE', 'The operating system could not encrypt the API key, so it was not stored.', { kind: 'credential_encrypt_failed' });
    }
  }

  /** Writes sealed bytes under the pending name (atomic). Nothing is visible to `get` until `commit`. */
  stage(id: string, sealed: Buffer): void {
    this.files.writeAtomic(this.rel(id, 'pending'), sealed);
  }

  commit(id: string): void {
    try {
      renameSync(this.files.resolve(this.rel(id, 'pending')), this.files.resolve(this.rel(id, 'bin')));
    } catch {
      throw new AppError('STORAGE', 'The connection was saved, but its API key could not be stored. Open the connection and enter the key again.', { kind: 'credential_commit_failed' });
    }
  }

  discardStaged(id: string): void {
    rmSync(this.files.resolve(this.rel(id, 'pending')), { force: true });
  }

  remove(id: string): void {
    rmSync(this.files.resolve(this.rel(id, 'bin')), { force: true });
    this.discardStaged(id);
  }

  /** The decrypted key, or null when none is stored. Only the main process calls this; the result never goes to the renderer. */
  async get(id: string): Promise<string | null> {
    const path = this.files.resolve(this.rel(id, 'bin'));
    if (!existsSync(path)) return null;
    const unreadable = (): AppError => new AppError('STORAGE', 'The stored API key cannot be read (it may have been saved by another Windows user or on another computer). Enter the key again.', { kind: 'credential_unreadable' });
    let raw: Buffer;
    try { raw = readFileSync(path); } catch { throw unreadable(); }
    if (raw.length <= MAGIC.length || !raw.subarray(0, MAGIC.length).equals(MAGIC)) throw unreadable();
    let out: { text: string; reEncrypt: boolean };
    try { out = await this.cipher.decrypt(raw.subarray(MAGIC.length)); } catch { throw unreadable(); }
    if (out.reEncrypt) {
      // The operating system asked for the key to be sealed again (key rotation). Best effort; reading never fails because of it.
      try { this.stage(id, await this.seal(out.text)); this.commit(id); } catch { this.discardStaged(id); }
    }
    return out.text;
  }

  /** Deletes pending files and key files whose connection no longer exists. Returns how many files were removed. */
  sweep(knownIds: ReadonlySet<string>): number {
    let removed = 0;
    let names: string[] = [];
    try { names = readdirSync(this.files.resolve('secrets')); } catch { return 0; }
    for (const n of names) {
      const m = /^([0-9a-f-]{36})\.(bin|pending)$/i.exec(n);
      if (!m) continue;
      if (m[2] === 'pending' || !knownIds.has(m[1]!)) {
        try { rmSync(this.files.resolve(`secrets/${n}`), { force: true }); removed++; } catch { /* retried at the next start */ }
      }
    }
    return removed;
  }
}
