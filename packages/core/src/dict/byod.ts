import { z } from 'zod';
import { normalizeLemma } from '../domain/wordId.ts';

export type ByodDictErrorCode =
  'INVALID_FORMAT' | 'COMPRESSED_UNSUPPORTED' | 'ENCRYPTED_UNSUPPORTED';

export class ByodDictError extends Error {
  readonly code: ByodDictErrorCode;

  constructor(code: ByodDictErrorCode, message: string) {
    super(message);
    this.name = 'ByodDictError';
    this.code = code;
  }
}

// ==================== 1. Mora Custom Dictionary (.mora-dict.json) ====================

export const MoraDictEntryDefSchema = z.object({
  pos: z.string().max(40).default(''),
  def: z.string().min(1).max(4000),
  register: z.string().max(60).optional(),
});

export const MoraDictEntryExampleSchema = z.object({
  en: z.string().min(1).max(1000),
  zh: z.string().max(1000).optional(),
});

export const MoraDictEntrySchema = z.object({
  word: z.string().min(1).max(160),
  phoneticUs: z.string().max(120).optional(),
  phoneticUk: z.string().max(120).optional(),
  defs: z.array(MoraDictEntryDefSchema).min(1),
  examples: z.array(MoraDictEntryExampleSchema).optional(),
  entryType: z.enum(['word', 'phrase']).optional(),
  tags: z.array(z.string().max(40)).optional(),
});

export const MoraDictPackV1Schema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/, 'Invalid dictionary id'),
  name: z.string().min(1).max(100),
  language: z.string().min(2).max(20).default('en'),
  description: z.string().max(400).optional(),
  source: z.string().max(160).optional(),
  license: z.string().max(80).optional(),
  entries: z.array(MoraDictEntrySchema).min(1),
});

export type MoraDictEntry = z.infer<typeof MoraDictEntrySchema>;
export type MoraDictPackV1 = z.infer<typeof MoraDictPackV1Schema>;

export function parseMoraDictJson(raw: string | unknown): MoraDictPackV1 {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw.replace(/^\uFEFF/, ''));
    } catch {
      throw new ByodDictError('INVALID_FORMAT', '词典 JSON 解析失败，请检查文件编码与语法。');
    }
  }
  const parsed = MoraDictPackV1Schema.safeParse(obj);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ByodDictError(
      'INVALID_FORMAT',
      `词典文件格式不符合 Mora Dictionary v1 规范：${first ? first.message : '未知字段错误'}`,
    );
  }
  return parsed.data;
}

export interface MoraDictLookup {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  lookup(query: string): MoraDictEntry | null;
}

export function createMoraDictLookup(pack: MoraDictPackV1): MoraDictLookup {
  const index = new Map<string, MoraDictEntry>();
  for (const entry of pack.entries) {
    const key = normalizeLemma(entry.word);
    if (key && !index.has(key)) {
      index.set(key, entry);
    }
  }
  return {
    id: pack.id,
    name: pack.name,
    size: index.size,
    lookup: (query: string) => {
      const key = normalizeLemma(query);
      return key ? (index.get(key) ?? null) : null;
    },
  };
}

// ==================== 2. StarDict (.ifo / .idx / uncompressed .dict) ====================

export interface StarDictIfo {
  version: string;
  bookName: string;
  wordCount: number;
  idxFileSize: number;
  idxOffsetBits: 32 | 64;
  sameTypeSequence: string;
}

export interface StarDictIndexEntry {
  word: string;
  normWord: string;
  offset: number;
  size: number;
}

export interface StarDictLookupResult {
  word: string;
  rawText: string;
  typeSequence: string;
}

const UTF8_DECODER = new TextDecoder('utf-8');

export function parseStarDictIfo(ifoText: string): StarDictIfo {
  const cleaned = ifoText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const lines = cleaned.split('\n');
  const header = (lines[0] ?? '').trim();
  if (header !== "StarDict's dict ifo file") {
    throw new ByodDictError('INVALID_FORMAT', '无效的 StarDict .ifo 文件头。');
  }

  const kv = new Map<string, string>();
  for (let i = 1; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim();
    if (!line) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    kv.set(line.slice(0, eq).trim().toLowerCase(), line.slice(eq + 1).trim());
  }

  const version = kv.get('version') ?? '';
  const bookName = kv.get('bookname') ?? '';
  const wordCount = Number(kv.get('wordcount') ?? '0');
  const idxFileSize = Number(kv.get('idxfilesize') ?? '0');
  const idxOffsetBitsRaw = Number(kv.get('idxoffsetbits') ?? '32');
  const sameTypeSequence = kv.get('sametypesequence') ?? '';

  if (!bookName || !Number.isSafeInteger(wordCount) || wordCount < 0) {
    throw new ByodDictError('INVALID_FORMAT', 'StarDict .ifo 缺少有效书名或词条数。');
  }
  if (!Number.isSafeInteger(idxFileSize) || idxFileSize < 0) {
    throw new ByodDictError('INVALID_FORMAT', 'StarDict .ifo 的 idxfilesize 无效。');
  }
  if (idxOffsetBitsRaw !== 32 && idxOffsetBitsRaw !== 64) {
    throw new ByodDictError('INVALID_FORMAT', `不支持的 idxoffsetbits：${idxOffsetBitsRaw}`);
  }

  return {
    version,
    bookName,
    wordCount,
    idxFileSize,
    idxOffsetBits: idxOffsetBitsRaw,
    sameTypeSequence,
  };
}

function readUint64BeSafe(view: DataView, pos: number): number {
  const hi = view.getUint32(pos, false);
  const lo = view.getUint32(pos + 4, false);
  const val = hi * 0x100000000 + lo;
  if (!Number.isSafeInteger(val)) {
    throw new ByodDictError('INVALID_FORMAT', 'StarDict 64 位偏移超出安全整数范围。');
  }
  return val;
}

export function parseStarDictIdx(idxBytes: Uint8Array, ifo: StarDictIfo): StarDictIndexEntry[] {
  if (ifo.idxFileSize > 0 && idxBytes.byteLength !== ifo.idxFileSize) {
    throw new ByodDictError(
      'INVALID_FORMAT',
      `StarDict .idx 大小不匹配：期望 ${ifo.idxFileSize} 字节，实际 ${idxBytes.byteLength} 字节。`,
    );
  }

  const view = new DataView(idxBytes.buffer, idxBytes.byteOffset, idxBytes.byteLength);
  const offsetByteLen = ifo.idxOffsetBits === 64 ? 8 : 4;
  const trailerByteLen = offsetByteLen + 4;
  const entries: StarDictIndexEntry[] = [];
  let cursor = 0;

  while (cursor < idxBytes.byteLength) {
    let nul = cursor;
    while (nul < idxBytes.byteLength && idxBytes[nul] !== 0) {
      nul += 1;
    }
    if (nul >= idxBytes.byteLength) {
      throw new ByodDictError('INVALID_FORMAT', 'StarDict .idx 词条缺少结尾空字节。');
    }
    if (idxBytes.byteLength - (nul + 1) < trailerByteLen) {
      throw new ByodDictError('INVALID_FORMAT', 'StarDict .idx 偏移记录截断。');
    }

    const word = UTF8_DECODER.decode(idxBytes.subarray(cursor, nul));
    const metaPos = nul + 1;
    const offset =
      offsetByteLen === 8 ? readUint64BeSafe(view, metaPos) : view.getUint32(metaPos, false);
    const size = view.getUint32(metaPos + offsetByteLen, false);

    entries.push({
      word,
      normWord: normalizeLemma(word),
      offset,
      size,
    });
    cursor = metaPos + trailerByteLen;
  }

  return entries;
}

export function lookupStarDictEntry(
  query: string,
  index: readonly StarDictIndexEntry[],
  dictBytes: Uint8Array,
  ifo?: StarDictIfo,
): StarDictLookupResult | null {
  if (dictBytes.byteLength >= 2 && dictBytes[0] === 0x1f && dictBytes[1] === 0x8b) {
    throw new ByodDictError(
      'COMPRESSED_UNSUPPORTED',
      '检测到压缩的 StarDict .dict.dz 文件，当前纯 TS 解析器仅支持未压缩 .dict。',
    );
  }

  const target = normalizeLemma(query);
  if (!target) return null;

  const hit = index.find((entry) => entry.normWord === target);
  if (!hit) return null;

  if (hit.offset > dictBytes.byteLength || hit.size > dictBytes.byteLength - hit.offset) {
    throw new ByodDictError('INVALID_FORMAT', `StarDict 词条 "${hit.word}" 偏移越界。`);
  }

  const slice = dictBytes.subarray(hit.offset, hit.offset + hit.size);
  return {
    word: hit.word,
    rawText: UTF8_DECODER.decode(slice),
    typeSequence: ifo?.sameTypeSequence ?? '',
  };
}

export function parseStarDictBundle(
  ifoText: string,
  idxBytes: Uint8Array,
  dictBytes: Uint8Array,
): {
  ifo: StarDictIfo;
  size: number;
  lookup(query: string): StarDictLookupResult | null;
} {
  if (dictBytes.byteLength >= 2 && dictBytes[0] === 0x1f && dictBytes[1] === 0x8b) {
    throw new ByodDictError(
      'COMPRESSED_UNSUPPORTED',
      '检测到压缩的 StarDict .dict.dz 文件，当前纯 TS 解析器仅支持未压缩 .dict。',
    );
  }
  const ifo = parseStarDictIfo(ifoText);
  const index = parseStarDictIdx(idxBytes, ifo);
  const byNorm = new Map<string, StarDictIndexEntry>();
  for (const entry of index) {
    if (entry.normWord && !byNorm.has(entry.normWord)) {
      byNorm.set(entry.normWord, entry);
    }
  }
  return {
    ifo,
    size: byNorm.size,
    lookup: (query: string) => {
      const target = normalizeLemma(query);
      const hit = target ? byNorm.get(target) : undefined;
      if (!hit) return null;
      if (hit.offset > dictBytes.byteLength || hit.size > dictBytes.byteLength - hit.offset) {
        throw new ByodDictError('INVALID_FORMAT', `StarDict 词条 "${hit.word}" 偏移越界。`);
      }
      return {
        word: hit.word,
        rawText: UTF8_DECODER.decode(dictBytes.subarray(hit.offset, hit.offset + hit.size)),
        typeSequence: ifo.sameTypeSequence,
      };
    },
  };
}

// ==================== 3. ABBYY Lingvo Plain-Text (.dsl) ====================

export interface DslEntry {
  headwords: string[];
  rawBody: string;
  plainText: string;
}

export interface DslDictionary {
  name: string;
  indexLanguage: string;
  contentsLanguage: string;
  entries: DslEntry[];
  size: number;
  lookup(query: string): DslEntry | null;
}

function stripDslTags(raw: string): string {
  // Replace escaped literal characters via temporary placeholders, strip DSL markup tags, restore.
  const sentinel = '\u0000';
  return raw
    .replace(/\\\[/g, `${sentinel}LB`)
    .replace(/\\\]/g, `${sentinel}RB`)
    .replace(/\\\{/g, `${sentinel}LC`)
    .replace(/\\\}/g, `${sentinel}RC`)
    .replace(
      /\[\/?(?:m\d?|c(?:\s+[^\]\n]+)?|b|i|u|p|trn|ex|com|lang(?:\s+[^\]\n]+)?|s|ref|\*|'|t)\]/gi,
      '',
    )
    .replace(/\{\{[^}\n]*\}\}/g, '')
    .replace(new RegExp(`${sentinel}LB`, 'g'), '[')
    .replace(new RegExp(`${sentinel}RB`, 'g'), ']')
    .replace(new RegExp(`${sentinel}LC`, 'g'), '{')
    .replace(new RegExp(`${sentinel}RC`, 'g'), '}')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

export function parseDslDictionary(dslText: string): DslDictionary {
  const lines = dslText
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  let name = '';
  let indexLanguage = '';
  let contentsLanguage = '';

  const entries: DslEntry[] = [];
  const lookupMap = new Map<string, DslEntry>();

  let currentHeadwords: string[] = [];
  let currentBodyLines: string[] = [];

  const flushEntry = () => {
    if (currentHeadwords.length === 0 || currentBodyLines.length === 0) {
      currentHeadwords = [];
      currentBodyLines = [];
      return;
    }
    const rawBody = currentBodyLines.join('\n').trim();
    const entry: DslEntry = {
      headwords: currentHeadwords,
      rawBody,
      plainText: stripDslTags(rawBody),
    };
    entries.push(entry);
    for (const hw of currentHeadwords) {
      const key = normalizeLemma(hw);
      if (key && !lookupMap.has(key)) lookupMap.set(key, entry);
    }
    currentHeadwords = [];
    currentBodyLines = [];
  };

  for (const rawLine of lines) {
    if (rawLine.startsWith('#')) {
      const dirMatch = /^#([A-Z_]+)\s+"?([^"\n]*)"?\s*$/i.exec(rawLine.trim());
      if (dirMatch?.[1]) {
        const key = dirMatch[1].toUpperCase();
        const val = (dirMatch[2] ?? '').trim();
        if (key === 'NAME') name = val;
        else if (key === 'INDEX_LANGUAGE') indexLanguage = val;
        else if (key === 'CONTENTS_LANGUAGE') contentsLanguage = val;
      }
      continue;
    }

    if (rawLine.trim().length === 0) {
      flushEntry();
      continue;
    }

    if (rawLine.startsWith(' ') || rawLine.startsWith('\t')) {
      if (currentHeadwords.length > 0) {
        currentBodyLines.push(rawLine.trim());
      }
      continue;
    }

    if (currentBodyLines.length > 0) {
      flushEntry();
    }
    currentHeadwords.push(stripDslTags(rawLine.trim()));
  }
  flushEntry();

  return {
    name,
    indexLanguage,
    contentsLanguage,
    entries,
    size: lookupMap.size,
    lookup: (query: string) => {
      const key = normalizeLemma(query);
      return key ? (lookupMap.get(key) ?? null) : null;
    },
  };
}

// ==================== 4. Clean-Room MDict (.mdx) Header Inspector ====================

export interface MdxHeaderInfo {
  engineVersion: string;
  encryptedRaw: string;
  encrypted: boolean;
  title: string;
  description: string;
  encoding: string;
  format: string;
  creationDate: string;
  headerByteLength: number;
  attributes: Record<string, string>;
}

export type MdxInspectResult =
  | { ok: true; header: MdxHeaderInfo }
  | {
      ok: false;
      code: 'INVALID_FORMAT' | 'ENCRYPTED_UNSUPPORTED';
      message: string;
      header?: MdxHeaderInfo;
    };

const MAX_MDX_HEADER_BYTES = 1024 * 1024;

/**
 * Pure TypeScript UTF-16LE decoder (works identically across Node, WebView, and Hermes).
 */
function decodeUtf16Le(bytes: Uint8Array): string {
  const usable = bytes.byteLength - (bytes.byteLength % 2);
  let out = '';
  for (let i = 0; i < usable; i += 2) {
    const code = (bytes[i] ?? 0) | ((bytes[i + 1] ?? 0) << 8);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out;
}

function unescapeXmlAttr(raw: string): string {
  return raw
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseXmlAttributes(xml: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z_][A-Za-z0-9_:-]*)\s*=\s*"([^"]*)"/g;
  for (const match of xml.matchAll(attrRe)) {
    if (match[1] !== undefined && match[2] !== undefined) {
      attrs[match[1]] = unescapeXmlAttr(match[2]);
    }
  }
  return attrs;
}

function isMdxEncryptedFlag(raw: string): boolean {
  const norm = raw.trim().toLowerCase();
  if (!norm || norm === 'no' || norm === 'false' || norm === '0') return false;
  return true;
}

/**
 * Clean-room MDict `.mdx` header detector (strictly refuses encrypted / DRM-protected files;
 * never implements key derivation or decryption).
 */
export function inspectMdxHeader(bytes: Uint8Array): MdxInspectResult {
  if (bytes.byteLength < 16) {
    return {
      ok: false,
      code: 'INVALID_FORMAT',
      message: '文件过短，不是有效的 MDict .mdx 词典文件。',
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerByteLength = view.getUint32(0, false);

  if (
    headerByteLength === 0 ||
    headerByteLength > MAX_MDX_HEADER_BYTES ||
    headerByteLength > bytes.byteLength - 8
  ) {
    return {
      ok: false,
      code: 'INVALID_FORMAT',
      message: 'MDict .mdx 文件头长度异常或文件已损坏。',
    };
  }

  const xmlText = decodeUtf16Le(bytes.subarray(4, 4 + headerByteLength)).trim();
  if (!xmlText.startsWith('<Dictionary') && !xmlText.includes('<Dictionary ')) {
    return {
      ok: false,
      code: 'INVALID_FORMAT',
      message: '未识别到 MDict Dictionary XML 文件头。',
    };
  }

  const attributes = parseXmlAttributes(xmlText);
  const encryptedRaw = attributes.Encrypted ?? 'No';
  const encrypted = isMdxEncryptedFlag(encryptedRaw);

  const header: MdxHeaderInfo = {
    engineVersion: attributes.GeneratedByEngineVersion ?? '',
    encryptedRaw,
    encrypted,
    title: attributes.Title ?? '',
    description: attributes.Description ?? '',
    encoding: attributes.Encoding ?? '',
    format: attributes.Format ?? '',
    creationDate: attributes.CreationDate ?? '',
    headerByteLength,
    attributes,
  };

  if (encrypted) {
    return {
      ok: false,
      code: 'ENCRYPTED_UNSUPPORTED',
      message: '检测到该 MDict 词典已加密或受 DRM 保护，Mora 仅支持未加密的开源/自有词典。',
      header,
    };
  }

  return { ok: true, header };
}
