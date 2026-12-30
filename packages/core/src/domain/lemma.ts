import { detectWordEntryType, type WordEntryType } from './entry.ts';
import {
  type CustomWordId,
  type GlobalWordId,
  isBuiltinWordId,
  isCustomWordId,
  makeCustomWordId,
  normalizeLemma,
  parseBuiltinWordId,
} from './wordId.ts';

export type LemmaMatchMode =
  'exact' | 'irregular' | 'exchange_lemma' | 'rule_lemma' | 'custom' | 'none';

export interface KnownWordLookupEntry {
  wordId: GlobalWordId;
  word: string;
  numericId?: number | null;
}

export interface KnownWordLookup {
  getExact(normLemma: string): KnownWordLookupEntry | null;
  getByExchange?(normLemma: string): KnownWordLookupEntry | null;
}

export type KnownWordLookupInput = KnownWordLookup | ReadonlyMap<string, KnownWordLookupEntry>;

export interface ResolvedLemmaMatch {
  found: boolean;
  matchMode: LemmaMatchMode;
  source: 'builtin' | 'custom' | null;
  wordId: GlobalWordId | null;
  numericId: number | null;
  word: string | null;
  normLemma: string;
  entryType: WordEntryType;
}

/**
 * Compact built-in irregular inflection table for pure offline Tier-2 lemmatization.
 * Zero external data files or platform dependencies.
 */
export const COMMON_IRREGULAR_LEMMAS: Readonly<Record<string, string>> = Object.freeze({
  am: 'be',
  is: 'be',
  are: 'be',
  was: 'be',
  were: 'be',
  been: 'be',
  being: 'be',
  had: 'have',
  has: 'have',
  did: 'do',
  does: 'do',
  done: 'do',
  went: 'go',
  gone: 'go',
  came: 'come',
  ran: 'run',
  saw: 'see',
  seen: 'see',
  took: 'take',
  taken: 'take',
  gave: 'give',
  given: 'give',
  got: 'get',
  gotten: 'get',
  made: 'make',
  knew: 'know',
  known: 'know',
  thought: 'think',
  found: 'find',
  told: 'tell',
  became: 'become',
  left: 'leave',
  felt: 'feel',
  brought: 'bring',
  began: 'begin',
  begun: 'begin',
  kept: 'keep',
  held: 'hold',
  wrote: 'write',
  written: 'write',
  stood: 'stand',
  heard: 'hear',
  meant: 'mean',
  met: 'meet',
  paid: 'pay',
  sat: 'sit',
  spoke: 'speak',
  spoken: 'speak',
  led: 'lead',
  understood: 'understand',
  drew: 'draw',
  drawn: 'draw',
  broke: 'break',
  broken: 'break',
  spent: 'spend',
  grew: 'grow',
  grown: 'grow',
  won: 'win',
  lost: 'lose',
  sent: 'send',
  built: 'build',
  fell: 'fall',
  fallen: 'fall',
  sold: 'sell',
  caught: 'catch',
  bought: 'buy',
  chose: 'choose',
  chosen: 'choose',
  drove: 'drive',
  driven: 'drive',
  ate: 'eat',
  eaten: 'eat',
  flew: 'fly',
  flown: 'fly',
  forgot: 'forget',
  forgotten: 'forget',
  slept: 'sleep',
  taught: 'teach',
  threw: 'throw',
  thrown: 'throw',
  wore: 'wear',
  worn: 'wear',
  said: 'say',
  shown: 'show',
  children: 'child',
  men: 'man',
  women: 'woman',
  people: 'person',
  feet: 'foot',
  teeth: 'tooth',
  mice: 'mouse',
  geese: 'goose',
  criteria: 'criterion',
  phenomena: 'phenomenon',
  analyses: 'analysis',
  crises: 'crisis',
  theses: 'thesis',
  hypotheses: 'hypothesis',
  indices: 'index',
  vertices: 'vertex',
  data: 'datum',
  axes: 'axis',
  better: 'good',
  best: 'good',
  worse: 'bad',
  worst: 'bad',
  farther: 'far',
  further: 'far',
});

function toLookupInterface(input: KnownWordLookupInput): KnownWordLookup {
  if ('getExact' in input) {
    return input;
  }
  return {
    getExact: (norm) => input.get(norm) ?? null,
  };
}

function buildMatchedResult(
  entry: KnownWordLookupEntry,
  matchMode: Exclude<LemmaMatchMode, 'none'>,
  normFallback: string,
): ResolvedLemmaMatch {
  const isBuiltin = isBuiltinWordId(entry.wordId);
  const resolvedMode: Exclude<LemmaMatchMode, 'none'> =
    matchMode === 'exact' && isCustomWordId(entry.wordId) ? 'custom' : matchMode;
  return {
    found: true,
    matchMode: resolvedMode,
    source: isBuiltin ? 'builtin' : 'custom',
    wordId: entry.wordId,
    numericId: entry.numericId ?? (isBuiltin ? parseBuiltinWordId(entry.wordId) : null),
    word: entry.word,
    normLemma: normalizeLemma(entry.word) || normFallback,
    entryType: detectWordEntryType(entry.word),
  };
}

/**
 * Rule-based English suffix-stripping stem candidates for Tier-3 lookup validation.
 */
export function candidateRuleStems(norm: string): string[] {
  if (!norm || norm.includes(' ')) return [];
  const cands: string[] = [];
  if (norm.endsWith('ies') && norm.length > 4) cands.push(`${norm.slice(0, -3)}y`);
  if (norm.endsWith('ied') && norm.length > 4) cands.push(`${norm.slice(0, -3)}y`);
  if (norm.endsWith('ing') && norm.length > 5) {
    const stem = norm.slice(0, -3);
    cands.push(stem, `${stem}e`);
    if (stem.length >= 2 && stem[stem.length - 1] === stem[stem.length - 2]) {
      cands.push(stem.slice(0, -1));
    }
  }
  if (norm.endsWith('ed') && norm.length > 4) {
    const stem = norm.slice(0, -2);
    cands.push(stem, `${stem}e`);
    if (stem.length >= 2 && stem[stem.length - 1] === stem[stem.length - 2]) {
      cands.push(stem.slice(0, -1));
    }
  }
  if (norm.endsWith('es') && norm.length > 4) cands.push(norm.slice(0, -2), norm.slice(0, -1));
  if (
    norm.endsWith('s') &&
    norm.length > 3 &&
    !norm.endsWith('ss') &&
    !norm.endsWith('us') &&
    !norm.endsWith('is')
  ) {
    cands.push(norm.slice(0, -1));
  }
  if (norm.endsWith('ly') && norm.length > 4) cands.push(norm.slice(0, -2));
  return [...new Set(cands)];
}

/**
 * Pure TypeScript 3-tier lemmatization & lookup pipeline:
 * L1: exact headword (builtin `b:*` or custom `c:*`)
 * L2: built-in irregular inflection table + optional `exchange_json` reverse lookup
 * L3: validated suffix stripping (single words only, accepted only if stem exists in lookup)
 */
export function resolveWordLemma(
  rawInput: string,
  knownLookup: KnownWordLookupInput,
): ResolvedLemmaMatch {
  const norm = normalizeLemma(rawInput);
  if (!norm) {
    return {
      found: false,
      matchMode: 'none',
      source: null,
      wordId: null,
      numericId: null,
      word: null,
      normLemma: '',
      entryType: 'word',
    };
  }

  const lookup = toLookupInterface(knownLookup);
  const entryType = detectWordEntryType(norm);

  // L1: exact headword match
  const exact = lookup.getExact(norm);
  if (exact) {
    return buildMatchedResult(exact, 'exact', norm);
  }

  // L2a: exchange_json reverse lookup (supports phrases if indexed)
  const fromExchange = lookup.getByExchange?.(norm) ?? null;
  if (fromExchange) {
    return buildMatchedResult(fromExchange, 'exchange_lemma', norm);
  }

  // L2b: compact built-in irregular table (single words only)
  if (entryType === 'word') {
    const irregularBase = COMMON_IRREGULAR_LEMMAS[norm];
    if (irregularBase) {
      const irregHit =
        lookup.getExact(irregularBase) ?? lookup.getByExchange?.(irregularBase) ?? null;
      if (irregHit) {
        return buildMatchedResult(irregHit, 'irregular', norm);
      }
    }
  }

  // L3: rule-based suffix stripping validated against lookup
  for (const stem of candidateRuleStems(norm)) {
    const hit = lookup.getExact(stem) ?? lookup.getByExchange?.(stem) ?? null;
    if (hit) {
      return buildMatchedResult(hit, 'rule_lemma', norm);
    }
  }

  return {
    found: false,
    matchMode: 'none',
    source: null,
    wordId: makeCustomWordId(norm),
    numericId: null,
    word: null,
    normLemma: norm,
    entryType,
  };
}

export interface WordListMatchedItem {
  rawLine: string;
  rawWord: string;
  wordId: GlobalWordId;
  matchedWord: string;
  matchMode: Exclude<LemmaMatchMode, 'none'>;
  entryType: WordEntryType;
  customMeaning?: string;
}

export interface WordListCustomItem {
  rawLine: string;
  word: string;
  normLemma: string;
  wordId: CustomWordId;
  entryType: WordEntryType;
  meaning?: string;
  phonetic?: string;
  example?: string;
  existingCustom?: boolean;
}

export interface WordListDuplicateItem {
  rawLine: string;
  rawWord: string;
  wordId: GlobalWordId;
  reason: 'in_batch';
}

export interface WordListInvalidLine {
  lineNumber: number;
  rawLine: string;
  reason: string;
}

export interface WordListParseResult {
  matchedBuiltin: WordListMatchedItem[];
  customToCreate: WordListCustomItem[];
  duplicates: WordListDuplicateItem[];
  invalidLines: WordListInvalidLine[];
  total: number;
}

const VALID_TERM_RE = /^[a-zA-Z][a-zA-Z0-9\s'.-]{0,79}$/;
const HEADER_WORD_RE = /^(word|term|lemma|headword|vocab|vocabulary|单词|词条|英文)$/i;
const HEADER_MEANING_RE = /^(meaning|def|definition|translation|gloss|chinese|zh|释义|中文|翻译)$/i;
const CJK_RE = /[\u4e00-\u9fff]/;

function splitDelimitedLine(line: string, delimiter: '\t' | ','): string[] {
  const fields: string[] = [];
  let cur = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === delimiter && !inQuotes) {
      fields.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch ?? '';
  }
  fields.push(cur.trim());
  return fields;
}

function looksLikeHeaderRow(cols: readonly string[]): boolean {
  if (cols.length < 2) return false;
  const c0 = (cols[0] ?? '').trim();
  const c1 = (cols[1] ?? '').trim();
  return HEADER_WORD_RE.test(c0) && (HEADER_MEANING_RE.test(c1) || c1.length === 0);
}

function detectFileFormat(lines: readonly string[]): 'tsv' | 'csv' | 'plain' {
  let tsvCount = 0;
  let csvPairCount = 0;
  for (const line of lines) {
    if (line.includes('\t')) {
      tsvCount += 1;
      continue;
    }
    if (line.includes(',')) {
      const cols = splitDelimitedLine(line, ',');
      if (
        cols.length >= 2 &&
        (looksLikeHeaderRow(cols) ||
          CJK_RE.test(cols[1] ?? '') ||
          /^(n|v|vt|vi|adj|adv|prep|conj|pron|num|art)\./i.test(cols[1] ?? '') ||
          (cols[1] ?? '').includes(';'))
      ) {
        csvPairCount += 1;
      }
    }
  }
  if (tsvCount > 0 && tsvCount >= lines.length * 0.5) return 'tsv';
  if (csvPairCount > 0 && csvPairCount >= lines.length * 0.5) return 'csv';
  return 'plain';
}

interface ParsedRawToken {
  word: string;
  meaning?: string;
  phonetic?: string;
  example?: string;
}

function parsePlainLineTokens(line: string): ParsedRawToken[] {
  // Handle single-line comma/semicolon-separated word lists like "abandon, absorb, abstract"
  if ((line.includes(',') || line.includes('，')) && !CJK_RE.test(line)) {
    const parts = line
      .split(/[,，]/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (
      parts.length >= 2 &&
      parts.every((p) => VALID_TERM_RE.test(p) && p.split(/\s+/).length <= 4)
    ) {
      return parts.map((word) => ({ word }));
    }
  }

  // Handle "word - meaning", "word: meaning", "word  中文释义", or "word, 中文释义"
  const sepMatch =
    /^([a-zA-Z][a-zA-Z0-9\s'.-]{0,79}?)(?:\s*[,，]\s*|\s*[:：]\s*|\s+[-–—]\s+|\s{2,})(.+)$/.exec(
      line,
    );
  if (sepMatch?.[1] && sepMatch[2]) {
    const candidateWord = sepMatch[1].trim();
    const candidateMeaning = sepMatch[2].trim();
    if (
      VALID_TERM_RE.test(candidateWord) &&
      (CJK_RE.test(candidateMeaning) ||
        line.includes(':') ||
        line.includes('：') ||
        line.includes(' - ') ||
        line.includes('\t') ||
        /\s{2,}/.test(line) ||
        line.includes(',') ||
        line.includes('，'))
    ) {
      return [{ word: candidateWord, meaning: candidateMeaning }];
    }
  }

  // Handle "word 中文释义" (single space directly before CJK meaning)
  const cjkSplit = /^([a-zA-Z][a-zA-Z0-9\s'.-]{0,79}?)\s+([\u4e00-\u9fff].*)$/.exec(line);
  if (cjkSplit?.[1] && cjkSplit[2]) {
    return [{ word: cjkSplit[1].trim(), meaning: cjkSplit[2].trim() }];
  }

  return [{ word: line.trim() }];
}

/**
 * Parses pasted plain-text word lists, CSV, or TSV content and previews how each entry maps
 * against known builtin/custom words using the 3-tier lemmatizer.
 */
export function parseWordListInput(
  text: string,
  knownLookup: KnownWordLookupInput,
): WordListParseResult {
  const cleaned = text.replace(/^\uFEFF/, '');
  const rawLines = cleaned.split(/\r?\n/);

  const nonEmptyLines: Array<{ lineNumber: number; text: string }> = [];
  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = (rawLines[i] ?? '').trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    nonEmptyLines.push({ lineNumber: i + 1, text: trimmed });
  }

  const format = detectFileFormat(nonEmptyLines.map((l) => l.text));
  const matchedBuiltin: WordListMatchedItem[] = [];
  const customToCreate: WordListCustomItem[] = [];
  const duplicates: WordListDuplicateItem[] = [];
  const invalidLines: WordListInvalidLine[] = [];
  const seenIds = new Set<GlobalWordId>();

  let headerChecked = false;
  let total = 0;

  for (const item of nonEmptyLines) {
    let tokens: ParsedRawToken[];

    if (format === 'tsv' || format === 'csv') {
      const cols = splitDelimitedLine(item.text, format === 'tsv' ? '\t' : ',');
      if (!headerChecked) {
        headerChecked = true;
        if (looksLikeHeaderRow(cols)) continue;
      }
      const word = (cols[0] ?? '').trim();
      const meaning = (cols[1] ?? '').trim() || undefined;
      const phonetic = (cols[2] ?? '').trim() || undefined;
      const example = (cols[3] ?? '').trim() || undefined;
      tokens = [{ word, meaning, phonetic, example }];
    } else {
      headerChecked = true;
      tokens = parsePlainLineTokens(item.text);
    }

    for (const token of tokens) {
      total += 1;
      const rawWord = token.word.trim();
      if (!rawWord || !VALID_TERM_RE.test(rawWord)) {
        invalidLines.push({
          lineNumber: item.lineNumber,
          rawLine: item.text,
          reason: rawWord ? '包含不支持的字符或格式异常' : '词条为空',
        });
        continue;
      }

      const resolved = resolveWordLemma(rawWord, knownLookup);
      if (!resolved.wordId) {
        invalidLines.push({
          lineNumber: item.lineNumber,
          rawLine: item.text,
          reason: '无法规范化词条',
        });
        continue;
      }

      if (seenIds.has(resolved.wordId)) {
        duplicates.push({
          rawLine: item.text,
          rawWord,
          wordId: resolved.wordId,
          reason: 'in_batch',
        });
        continue;
      }
      seenIds.add(resolved.wordId);

      if (
        resolved.found &&
        resolved.source === 'builtin' &&
        resolved.word &&
        resolved.matchMode !== 'none'
      ) {
        matchedBuiltin.push({
          rawLine: item.text,
          rawWord,
          wordId: resolved.wordId,
          matchedWord: resolved.word,
          matchMode: resolved.matchMode,
          entryType: resolved.entryType,
          ...(token.meaning ? { customMeaning: token.meaning } : {}),
        });
      } else {
        customToCreate.push({
          rawLine: item.text,
          word: resolved.word ?? rawWord.replace(/\s+/g, ' '),
          normLemma: resolved.normLemma,
          wordId: resolved.wordId as CustomWordId,
          entryType: resolved.entryType,
          ...(token.meaning ? { meaning: token.meaning } : {}),
          ...(token.phonetic ? { phonetic: token.phonetic } : {}),
          ...(token.example ? { example: token.example } : {}),
          ...(resolved.source === 'custom' ? { existingCustom: true } : {}),
        });
      }
    }
  }

  return {
    matchedBuiltin,
    customToCreate,
    duplicates,
    invalidLines,
    total,
  };
}
