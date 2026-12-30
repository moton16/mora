import { sha256Hex } from './hash.ts';

/** Device ID: lowercase ASCII, WebDAV path-safe, 3–32 chars (mob-*, tab-*, win-*, agent-*). */
export type DeviceId = string;

export type BuiltinWordId = `b:${number}`;
export type CustomWordId = `c:${string}`;
export type GlobalWordId = BuiltinWordId | CustomWordId;

export const DEVICE_ID_REGEX = /^[a-z0-9][a-z0-9-]{2,31}$/;
export const BUILTIN_WORD_ID_REGEX = /^b:([0-9]+)$/;
export const CUSTOM_WORD_ID_REGEX = /^c:([0-9a-f]{12})$/;
export const GLOBAL_WORD_ID_REGEX = /^(b:[0-9]+|c:[0-9a-f]{12})$/;

export function isValidDeviceId(id: string): id is DeviceId {
  return DEVICE_ID_REGEX.test(id);
}

export function isGlobalWordId(id: string): id is GlobalWordId {
  return GLOBAL_WORD_ID_REGEX.test(id);
}

export function isBuiltinWordId(id: string): id is BuiltinWordId {
  return BUILTIN_WORD_ID_REGEX.test(id);
}

export function isCustomWordId(id: string): id is CustomWordId {
  return CUSTOM_WORD_ID_REGEX.test(id);
}

/**
 * Normalizes any raw English lemma/phrase consistently across all platforms
 * before lookup or custom word ID hashing.
 */
export function normalizeLemma(raw: string): string {
  return raw.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function makeBuiltinWordId(builtinId: number): BuiltinWordId {
  if (!Number.isSafeInteger(builtinId) || builtinId < 0) {
    throw new RangeError(`Invalid builtin word id: ${builtinId}`);
  }
  return `b:${builtinId}`;
}

export function parseBuiltinWordId(wordId: string): number | null {
  const m = BUILTIN_WORD_ID_REGEX.exec(wordId);
  if (!m?.[1]) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) ? n : null;
}

export function parseCustomWordId(wordId: string): string | null {
  const m = CUSTOM_WORD_ID_REGEX.exec(wordId);
  return m?.[1] ?? null;
}

/**
 * Deterministically maps an out-of-dictionary lemma to `"c:<sha256_12(norm_lemma)>"`
 * so offline devices independently adding the same word converge on the same ID.
 */
export function makeCustomWordId(rawLemma: string): CustomWordId {
  const norm = normalizeLemma(rawLemma);
  if (norm.length === 0) {
    throw new Error('Cannot create custom word id for empty lemma');
  }
  return `c:${sha256Hex(norm).slice(0, 12)}`;
}
