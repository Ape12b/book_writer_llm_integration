import { safeStorage } from 'electron';
import type { SecretCipher } from '@nocturne/storage';

/**
 * API keys are protected with Electron `safeStorage`, async API (`encryptStringAsync` / `decryptStringAsync`), the one Electron 45
 * documents as current (the synchronous API is deprecated and removed in Electron 46). On Windows it uses DPAPI: other Windows users
 * cannot read the keys, other programs running as the same user could. When the operating system reports it is unavailable, no key is stored.
 */
export const safeStorageCipher: SecretCipher = {
  isAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
  encrypt: async (plain) => new Uint8Array(await safeStorage.encryptStringAsync(plain)),
  decrypt: async (data) => {
    const r = await safeStorage.decryptStringAsync(Buffer.from(data));
    return { text: r.result, reEncrypt: r.shouldReEncrypt };
  },
  describe: () => process.platform === 'win32'
    ? 'API keys are encrypted by Windows (DPAPI) for your Windows account and kept outside the catalog database and backups. Other programs running as you could still ask Windows to decrypt them.'
    : 'API keys are encrypted with the operating system key store and kept outside the catalog database and backups.'
};
