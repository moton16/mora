import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CATALOG_SOURCE,
  DEFAULT_RESOURCE_CATALOG,
  formatResourceSize,
  hasSqliteHeaderMagic,
  parseResourceCatalog,
  resolveCatalogAssetUrl,
  resolveWordbookPackages,
} from './index.ts';

describe('@mora/core/catalog', () => {
  it('validates the built-in default catalog and resolves paired audio packs', () => {
    const parsed = parseResourceCatalog(DEFAULT_RESOURCE_CATALOG);
    expect(parsed.wordbooks).toHaveLength(3);

    const ky = resolveWordbookPackages(parsed, 'ky');
    expect(ky).not.toBeNull();
    expect(ky?.dictionaryPack.fileName).toBe('words.db');
    expect(ky?.audioPack?.packId).toBe('ky-cet6-v1');
    expect(ky?.audioPack?.fileName).toBe('ky-cet6-v1.mpack');
  });

  it('builds direct, mirror, and custom URLs safely while rejecting path traversal', () => {
    expect(resolveCatalogAssetUrl(DEFAULT_CATALOG_SOURCE, 'catalog.json')).toBe(
      'https://github.com/moton16/mora/releases/download/data-v1/catalog.json',
    );
    expect(
      resolveCatalogAssetUrl({ sourceId: 'mirror_ghfast', customBaseUrl: '' }, 'ky-cet6-v1.mpack'),
    ).toBe(
      'https://ghfast.top/https://github.com/moton16/mora/releases/download/data-v1/ky-cet6-v1.mpack',
    );
    expect(
      resolveCatalogAssetUrl(
        { sourceId: 'custom', customBaseUrl: 'https://cdn.example.com/mora///' },
        'words.db',
      ),
    ).toBe('https://cdn.example.com/mora/words.db');

    expect(() => resolveCatalogAssetUrl(DEFAULT_CATALOG_SOURCE, '../secret.db')).toThrow(
      /非法资源文件名/,
    );
    expect(() =>
      resolveCatalogAssetUrl({ sourceId: 'custom', customBaseUrl: 'ftp://bad.host' }, 'words.db'),
    ).toThrow(/https/);
  });

  it('verifies SQLite header magic bytes and human-readable size formatting', () => {
    const valid = new TextEncoder().encode('SQLite format 3\0extra');
    const invalid = new TextEncoder().encode('<html>404</html>');
    expect(hasSqliteHeaderMagic(valid)).toBe(true);
    expect(hasSqliteHeaderMagic(invalid)).toBe(false);
    expect(formatResourceSize(11_243_520)).toBe('10.7 MB');
    expect(formatResourceSize(253_503_961)).toBe('242 MB');
  });
});
