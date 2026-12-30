export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: Array<string | number>;
  build: string | null;
  raw: string;
}

const SEMVER_RE =
  /^[vV]?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

const NUMERIC_ID_RE = /^\d+$/;

/**
 * Parses a SemVer 2.0.0 string (with optional leading `v`/`V`).
 */
export function parseSemver(raw: string): ParsedSemver | null {
  const trimmed = raw.trim();
  const match = SEMVER_RE.exec(trimmed);
  if (!match?.[1] || !match[2] || !match[3]) return null;

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }

  const prerelease: Array<string | number> = match[4]
    ? match[4].split('.').map((part) => (NUMERIC_ID_RE.test(part) ? Number(part) : part))
    : [];

  return {
    major,
    minor,
    patch,
    prerelease,
    build: match[5] ?? null,
    raw: trimmed,
  };
}

/**
 * Strict SemVer 2.0.0 comparator: returns -1 if a < b, 0 if equal, 1 if a > b.
 * Correctly orders `0.1.0-alpha.1` < `0.1.0-alpha.2` < `0.1.0-alpha.10` < `0.1.0`.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    throw new Error(`Invalid semver comparison: "${a}" vs "${b}"`);
  }

  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;

    const aIsNum = typeof ai === 'number';
    const bIsNum = typeof bi === 'number';
    if (aIsNum && bIsNum) return ai < bi ? -1 : 1;
    if (aIsNum) return -1;
    if (bIsNum) return 1;
    return ai < bi ? -1 : 1;
  }

  return 0;
}

export function isNewerVersion(currentVersion: string, candidateVersion: string): boolean {
  const cur = parseSemver(currentVersion);
  const cand = parseSemver(candidateVersion);
  if (!cur || !cand) return false;
  return compareSemver(candidateVersion, currentVersion) > 0;
}

export interface ReleaseAssetInfo {
  name: string;
  size: number;
  downloadUrl: string;
  contentType?: string;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  tagName: string;
  hasUpdate: boolean;
  isPrerelease: boolean;
  releaseUrl: string;
  publishedAt: string | null;
  notes: string;
  assets: ReleaseAssetInfo[];
}

function isSafeHttpUrl(url: string): boolean {
  return /^https?:\/\/[^/\s]+/i.test(url.trim());
}

function parseSingleRelease(raw: unknown): {
  tagName: string;
  normalizedVersion: string;
  parsed: ParsedSemver;
  isPrerelease: boolean;
  releaseUrl: string;
  publishedAt: string | null;
  notes: string;
  assets: ReleaseAssetInfo[];
} | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.draft === true) return null;

  const tagName = typeof obj.tag_name === 'string' ? obj.tag_name.trim() : '';
  const parsed = parseSemver(tagName);
  if (!parsed) return null;

  const releaseUrl = typeof obj.html_url === 'string' ? obj.html_url.trim() : '';
  if (releaseUrl && !isSafeHttpUrl(releaseUrl)) return null;

  const isPrerelease = Boolean(obj.prerelease) || parsed.prerelease.length > 0;
  const publishedAt = typeof obj.published_at === 'string' ? obj.published_at : null;
  const notes = typeof obj.body === 'string' ? obj.body.trim() : '';

  const rawAssets = Array.isArray(obj.assets) ? obj.assets : [];
  const assets: ReleaseAssetInfo[] = [];
  for (const a of rawAssets) {
    if (!a || typeof a !== 'object') continue;
    const assetObj = a as Record<string, unknown>;
    const name = typeof assetObj.name === 'string' ? assetObj.name.trim() : '';
    const size =
      typeof assetObj.size === 'number' && Number.isFinite(assetObj.size) ? assetObj.size : 0;
    const downloadUrl =
      typeof assetObj.browser_download_url === 'string' ? assetObj.browser_download_url.trim() : '';
    if (!name || !downloadUrl || !isSafeHttpUrl(downloadUrl)) continue;
    const contentType =
      typeof assetObj.content_type === 'string' ? assetObj.content_type : undefined;
    assets.push({ name, size, downloadUrl, ...(contentType ? { contentType } : {}) });
  }

  return {
    tagName,
    normalizedVersion: tagName.replace(/^[vV]/, ''),
    parsed,
    isPrerelease,
    releaseUrl,
    publishedAt,
    notes,
    assets,
  };
}

/**
 * Parses a GitHub Releases API payload (single release object or array of releases)
 * and computes whether a newer compatible version is available.
 * Defaults `includePrerelease` to `true` when `currentVersion` is itself a prerelease.
 */
export function parseGitHubReleaseUpdate(
  raw: unknown,
  currentVersion: string,
  options?: { includePrerelease?: boolean },
): UpdateCheckResult | null {
  const parsedCurrent = parseSemver(currentVersion);
  if (!parsedCurrent) return null;

  const includePrerelease = options?.includePrerelease ?? parsedCurrent.prerelease.length > 0;
  const list = Array.isArray(raw) ? raw : [raw];

  const candidates = list
    .map((item) => parseSingleRelease(item))
    .filter((item): item is NonNullable<typeof item> => Boolean(item))
    .filter((item) => includePrerelease || !item.isPrerelease);

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => compareSemver(b.normalizedVersion, a.normalizedVersion));
  const latest = candidates[0];
  if (!latest) return null;

  return {
    currentVersion: currentVersion.trim().replace(/^[vV]/, ''),
    latestVersion: latest.normalizedVersion,
    tagName: latest.tagName,
    hasUpdate: compareSemver(latest.normalizedVersion, currentVersion) > 0,
    isPrerelease: latest.isPrerelease,
    releaseUrl: latest.releaseUrl,
    publishedAt: latest.publishedAt,
    notes: latest.notes,
    assets: latest.assets,
  };
}
