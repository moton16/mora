import type { GlobalWordId } from '../domain/wordId.ts';
import { normalizeLemma } from '../domain/wordId.ts';

export interface SpreadCandidate {
  wordId: GlobalWordId;
  word: string;
  /** Non-PIE Latin/Greek root key (e.g., `pos` for compose/expose/impose). */
  etymSpreadKey?: string | null;
  /** Derivation family ID (e.g., deposit / deposition / depositor). */
  familyRootId?: string | null;
}

export interface SiblingSpreadOptions {
  /** Words already introduced today or in the recent spreading window. */
  recentWords?: readonly SpreadCandidate[];
  /** Normalized similarity threshold above which words count as confusable (default 0.72). */
  maxOrthoSimilarity?: number;
  /** If candidate pool is too small, relax constraints to reach targetCount (default true). */
  allowFallbackIfShort?: boolean;
}

export interface SiblingSpreadResult<T extends SpreadCandidate> {
  selected: T[];
  deferred: T[];
  relaxedCount: number;
  conflictsAvoided: {
    familyRoot: number;
    etymRoot: number;
    orthographic: number;
  };
}

/**
 * Optimal String Alignment (Damerau-Levenshtein) distance.
 * Captures single-character transpositions (`quiet`/`quite`, `diary`/`dairy`) as distance 1.
 */
export function damerauLevenshtein(rawA: string, rawB: string): number {
  const a = normalizeLemma(rawA);
  const b = normalizeLemma(rawB);
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) {
    const row = dp[i];
    if (row) row[0] = i;
  }
  for (let j = 0; j <= n; j++) {
    const firstRow = dp[0];
    if (firstRow) firstRow[j] = j;
  }

  for (let i = 1; i <= m; i++) {
    const row = dp[i];
    const prevRow = dp[i - 1];
    const prevPrevRow = dp[i - 2];
    if (!row || !prevRow) continue;

    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(
        (prevRow[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        (prevRow[j - 1] ?? 0) + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] && prevPrevRow) {
        best = Math.min(best, (prevPrevRow[j - 2] ?? 0) + 1);
      }
      row[j] = best;
    }
  }

  return dp[m]?.[n] ?? Math.max(m, n);
}

export function orthographicSimilarity(a: string, b: string): number {
  const na = normalizeLemma(a);
  const nb = normalizeLemma(b);
  const maxLen = Math.max(na.length, nb.length);
  if (maxLen === 0) return 1;
  return 1 - damerauLevenshtein(na, nb) / maxLen;
}

/**
 * Checks whether two words are orthographically close enough to cause short-term interference
 * (e.g., adapt/adopt, affect/effect, complement/compliment, quiet/quite, desert/dessert).
 */
export function areOrthographicSiblings(a: string, b: string, maxOrthoSimilarity = 0.72): boolean {
  const na = normalizeLemma(a);
  const nb = normalizeLemma(b);
  if (na === nb) return true;
  const minLen = Math.min(na.length, nb.length);
  const maxLen = Math.max(na.length, nb.length);
  if (minLen < 4) return false;

  const dist = damerauLevenshtein(na, nb);
  if (dist <= 1) return true;
  if (maxLen >= 5 && 1 - dist / maxLen >= maxOrthoSimilarity) return true;
  return false;
}

function normKey(key: string | null | undefined): string | null {
  if (!key) return null;
  const trimmed = key.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Dual-Key + Orthographic Sibling Spreading for daily Learn batch selection.
 *
 * Prevents interference from words sharing:
 * 1. `familyRootId` (derivation family: deposit / deposition / depositor)
 * 2. `etymSpreadKey` (non-PIE Latin/Greek real root: compose / expose / impose)
 * 3. High orthographic similarity (adapt / adopt, affect / effect, complement / compliment)
 */
export function selectSpreadNewWords<T extends SpreadCandidate>(
  candidates: readonly T[],
  targetCount: number,
  options: SiblingSpreadOptions = {},
): SiblingSpreadResult<T> {
  const limit = Math.max(0, Math.round(targetCount));
  const maxOrthoSimilarity = options.maxOrthoSimilarity ?? 0.72;
  const allowFallbackIfShort = options.allowFallbackIfShort ?? true;

  const usedFamilies = new Set<string>();
  const usedEtyms = new Set<string>();
  const usedWords: string[] = [];

  for (const recent of options.recentWords ?? []) {
    const f = normKey(recent.familyRootId);
    if (f) usedFamilies.add(f);
    const e = normKey(recent.etymSpreadKey);
    if (e) usedEtyms.add(e);
    usedWords.push(recent.word);
  }

  const selected: T[] = [];
  const skipped: T[] = [];
  const conflictsAvoided = {
    familyRoot: 0,
    etymRoot: 0,
    orthographic: 0,
  };

  // Pass 1: strict spreading (zero family, etym, or orthographic collision).
  for (const cand of candidates) {
    if (selected.length >= limit) {
      skipped.push(cand);
      continue;
    }

    const fam = normKey(cand.familyRootId);
    const etym = normKey(cand.etymSpreadKey);

    if (fam && usedFamilies.has(fam)) {
      conflictsAvoided.familyRoot++;
      skipped.push(cand);
      continue;
    }
    if (etym && usedEtyms.has(etym)) {
      conflictsAvoided.etymRoot++;
      skipped.push(cand);
      continue;
    }
    if (usedWords.some((w) => areOrthographicSiblings(w, cand.word, maxOrthoSimilarity))) {
      conflictsAvoided.orthographic++;
      skipped.push(cand);
      continue;
    }

    selected.push(cand);
    if (fam) usedFamilies.add(fam);
    if (etym) usedEtyms.add(etym);
    usedWords.push(cand.word);
  }

  // Pass 2 (optional graceful fallback): if pool is smaller than targetCount,
  // relax constraints in safest order: ortho -> etym -> family.
  let relaxedCount = 0;
  let remaining = skipped;

  if (allowFallbackIfShort && selected.length < limit && remaining.length > 0) {
    const relaxationTiers: Array<{ checkFamily: boolean; checkEtym: boolean }> = [
      { checkFamily: true, checkEtym: true }, // relax ortho only
      { checkFamily: true, checkEtym: false }, // relax ortho + etym
      { checkFamily: false, checkEtym: false }, // relax all
    ];

    for (const tier of relaxationTiers) {
      if (selected.length >= limit) break;
      const stillRemaining: T[] = [];
      for (const cand of remaining) {
        if (selected.length >= limit) {
          stillRemaining.push(cand);
          continue;
        }
        const fam = normKey(cand.familyRootId);
        const etym = normKey(cand.etymSpreadKey);
        if (tier.checkFamily && fam && usedFamilies.has(fam)) {
          stillRemaining.push(cand);
          continue;
        }
        if (tier.checkEtym && etym && usedEtyms.has(etym)) {
          stillRemaining.push(cand);
          continue;
        }
        selected.push(cand);
        relaxedCount++;
        if (fam) usedFamilies.add(fam);
        if (etym) usedEtyms.add(etym);
        usedWords.push(cand.word);
      }
      remaining = stillRemaining;
    }
  }

  return {
    selected,
    deferred: remaining,
    relaxedCount,
    conflictsAvoided,
  };
}
