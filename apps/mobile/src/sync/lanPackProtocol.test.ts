import { describe, expect, it } from 'vitest';
import {
  buildLanDownloadUrl,
  hasSqliteHeaderMagic,
  normalizeLanBaseUrl,
  parseLanManifest,
  validatePairingToken,
} from './lanPackProtocol.ts';

describe('LAN pack transfer protocol', () => {
  it('normalizes host:port strings and builds tokenized download URLs', () => {
    expect(normalizeLanBaseUrl('192.168.1.25:54321/')).toBe('http://192.168.1.25:54321');
    expect(validatePairingToken(' 482910 ')).toBe('482910');
    expect(buildLanDownloadUrl('192.168.1.25:54321', '/files/words.db', '482910')).toBe(
      'http://192.168.1.25:54321/files/words.db?token=482910',
    );
    expect(() => validatePairingToken('123')).toThrow();
  });

  it('filters invalid manifest entries and validates SQLite magic', () => {
    const manifest = parseLanManifest({
      version: 1,
      files: [
        {
          kind: 'words_db',
          id: 'words.db',
          name: 'words.db',
          sizeBytes: 11_000_000,
          entryCount: null,
          urlPath: '/files/words.db',
        },
        {
          kind: 'mpack',
          id: 'ky-cet6-v1',
          name: 'ky-cet6-v1.mpack',
          sizeBytes: 253_000_000,
          entryCount: 25874,
          urlPath: '/files/packs/ky-cet6-v1.mpack',
        },
        {
          kind: 'mpack',
          id: '../evil',
          name: 'evil.mpack',
          sizeBytes: 100,
          entryCount: 1,
          urlPath: '/files/packs/evil.mpack',
        },
      ],
    });
    expect(manifest.files).toHaveLength(2);
    expect(manifest.files[1]?.id).toBe('ky-cet6-v1');

    const validSqlite = new TextEncoder().encode('SQLite format 3\0extra');
    expect(hasSqliteHeaderMagic(validSqlite)).toBe(true);
    expect(hasSqliteHeaderMagic(new Uint8Array([1, 2, 3]))).toBe(false);
  });
});
