import { describe, expect, it } from 'vitest';
import {
  compareSemver,
  DEFAULT_CATALOG_SOURCE,
  DEFAULT_RESOURCE_CATALOG,
  formatResourceSize,
  getCatalogSourceHint,
  getRecommendedCatalogSources,
  hasSqliteHeaderMagic,
  isNewerVersion,
  parseGitHubReleaseUpdate,
  parseResourceCatalog,
  pickFallbackCatalogSource,
  resolveCatalogAssetUrl,
  resolveWordbookPackages,
} from './index.ts';

describe('@mora/core/catalog', () => {
  it('validates the built-in default catalog and resolves paired audio packs', () => {
    const parsed = parseResourceCatalog(DEFAULT_RESOURCE_CATALOG);
    expect(parsed.releaseTag).toBe('data-v2');
    expect(parsed.wordbooks).toHaveLength(11);

    const ky = resolveWordbookPackages(parsed, 'ky');
    expect(ky).not.toBeNull();
    expect(ky?.dictionaryPack.fileName).toBe('words.db');
    expect(ky?.audioPack?.packId).toBe('ky-cet6-v1');
    expect(ky?.audioPack?.fileName).toBe('ky-cet6-v1.mpack');
  });

  it('builds direct, mirror, and custom URLs safely while rejecting path traversal', () => {
    expect(resolveCatalogAssetUrl(DEFAULT_CATALOG_SOURCE, 'catalog.json')).toBe(
      'https://github.com/moton16/mora/releases/download/data-v2/catalog.json',
    );
    expect(
      resolveCatalogAssetUrl({ sourceId: 'mirror_ghfast', customBaseUrl: '' }, 'ky-cet6-v1.mpack'),
    ).toBe(
      'https://ghfast.top/https://github.com/moton16/mora/releases/download/data-v2/ky-cet6-v1.mpack',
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

  it('exposes provenance metadata and domestic mirror routing helpers', () => {
    const parsed = parseResourceCatalog(DEFAULT_RESOURCE_CATALOG);
    for (const book of parsed.wordbooks) {
      expect(book.source).toBeTruthy();
      expect(book.license).toBeTruthy();
      expect(book.inclusionRule).toBeTruthy();
    }
    const zhOrder = getRecommendedCatalogSources({ locale: 'zh-CN' });
    expect(zhOrder[0]?.id).toBe('mirror_ghfast');
    expect(getCatalogSourceHint('github_direct')).toContain('镜像线路');
    expect(pickFallbackCatalogSource('github_direct')).toBe('mirror_ghfast');
    expect(pickFallbackCatalogSource('mirror_ghfast')).toBe('mirror_ghproxy');
    expect(pickFallbackCatalogSource('mirror_ghproxy')).toBeNull();
  });

  it('compares SemVer prereleases accurately and parses GitHub Release responses', () => {
    expect(compareSemver('0.1.0-alpha.1', '0.1.0-alpha.2')).toBe(-1);
    expect(compareSemver('0.1.0-alpha.2', '0.1.0-alpha.10')).toBe(-1);
    expect(compareSemver('0.1.0-alpha.10', '0.1.0')).toBe(-1);
    expect(compareSemver('v0.1.0+build.1', '0.1.0')).toBe(0);
    expect(isNewerVersion('0.1.0-alpha.1', '0.1.0-alpha.2')).toBe(true);
    expect(isNewerVersion('0.1.0', '0.1.0-beta.1')).toBe(false);

    const check = parseGitHubReleaseUpdate(
      [
        {
          tag_name: 'v0.1.0-alpha.2',
          prerelease: true,
          draft: false,
          html_url: 'https://github.com/moton16/mora/releases/tag/v0.1.0-alpha.2',
          published_at: '2026-12-30T00:00:00Z',
          body: 'Alpha 2 fixes',
          assets: [
            {
              name: 'mora.apk',
              size: 1024,
              browser_download_url:
                'https://github.com/moton16/mora/releases/download/v0.1.0-alpha.2/mora.apk',
            },
          ],
        },
        {
          tag_name: 'v0.1.0-alpha.1',
          prerelease: true,
          html_url: 'https://github.com/moton16/mora/releases/tag/v0.1.0-alpha.1',
        },
      ],
      '0.1.0-alpha.1',
    );
    expect(check).not.toBeNull();
    expect(check?.hasUpdate).toBe(true);
    expect(check?.latestVersion).toBe('0.1.0-alpha.2');
    expect(check?.assets).toHaveLength(1);
    expect(parseGitHubReleaseUpdate({ invalid: true }, '0.1.0')).toBeNull();
  });
});
