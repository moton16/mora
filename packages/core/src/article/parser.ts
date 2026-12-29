import { type GlobalWordId, isGlobalWordId } from '../domain/wordId.ts';

export type ArticleInlineSegment =
  | { kind: 'text'; id: string; text: string }
  | { kind: 'bold'; id: string; text: string }
  | { kind: 'code'; id: string; text: string }
  | { kind: 'word'; id: string; text: string; wordId: GlobalWordId };

export interface ParsedQuizItem {
  id: string;
  index: number;
  stemSegments: ArticleInlineSegment[];
  options: Array<{
    index: number;
    label: string;
    segments: ArticleInlineSegment[];
  }>;
  answerIndex: number;
  explanationSegments: ArticleInlineSegment[];
}

export type ArticleBlock =
  | { kind: 'heading'; id: string; level: 1 | 2 | 3; segments: ArticleInlineSegment[] }
  | { kind: 'paragraph'; id: string; segments: ArticleInlineSegment[] }
  | { kind: 'list'; id: string; ordered: boolean; items: ArticleInlineSegment[][] }
  | { kind: 'blockquote'; id: string; segments: ArticleInlineSegment[] }
  | { kind: 'code'; id: string; lang: string; code: string }
  | { kind: 'quiz'; id: string; items: ParsedQuizItem[] };

export interface ParsedArticleDocument {
  blocks: ArticleBlock[];
  annotatedWordIds: GlobalWordId[];
  quizCount: number;
}

const INLINE_TOKEN_RE =
  /(`[^`\n]+`)|((?<!\\)\[([^\]\n]+)\]\(mora:\/\/w\/((?:b:[0-9]+|c:[0-9a-f]{12}))\))|(\*\*([^*\n]+)\*\*)/g;

/**
 * Parses inline Markdown spans including `[surface](mora://w/<word_id>)`,
 * `**bold**`, and `` `inline code` `` (skipping word links inside code spans or escaped `\[`).
 */
export function parseArticleInline(raw: string, prefix = 'seg'): ArticleInlineSegment[] {
  const segments: ArticleInlineSegment[] = [];
  let lastIdx = 0;
  let seq = 0;

  for (const match of raw.matchAll(INLINE_TOKEN_RE)) {
    const idx = match.index ?? 0;
    if (idx > lastIdx) {
      const plain = raw.slice(lastIdx, idx).replace(/\\\[/g, '[');
      if (plain.length > 0) {
        segments.push({ kind: 'text', id: `${prefix}-t${seq++}`, text: plain });
      }
    }

    if (match[1]) {
      // Inline code span `...`
      segments.push({
        kind: 'code',
        id: `${prefix}-c${seq++}`,
        text: match[1].slice(1, -1),
      });
    } else if (match[2] && match[3] && match[4] && isGlobalWordId(match[4])) {
      segments.push({
        kind: 'word',
        id: `${prefix}-w${seq++}-${match[4]}`,
        text: match[3],
        wordId: match[4],
      });
    } else if (match[5] && match[6]) {
      segments.push({
        kind: 'bold',
        id: `${prefix}-b${seq++}`,
        text: match[6],
      });
    } else {
      segments.push({ kind: 'text', id: `${prefix}-r${seq++}`, text: match[0] });
    }

    lastIdx = idx + match[0].length;
  }

  if (lastIdx < raw.length) {
    const tail = raw.slice(lastIdx).replace(/\\\[/g, '[');
    if (tail.length > 0) {
      segments.push({ kind: 'text', id: `${prefix}-t${seq++}`, text: tail });
    }
  }

  if (segments.length === 0 && raw.length > 0) {
    segments.push({ kind: 'text', id: `${prefix}-only`, text: raw });
  }

  return segments;
}

interface RawQuizJsonItem {
  stem?: unknown;
  question?: unknown;
  options?: unknown;
  choices?: unknown;
  answer_index?: unknown;
  answerIndex?: unknown;
  explanation_md?: unknown;
  explanation?: unknown;
}

function parseQuizJsonBlock(rawJson: string, blockId: string): ParsedQuizItem[] | null {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    const list: RawQuizJsonItem[] = Array.isArray(parsed)
      ? (parsed as RawQuizJsonItem[])
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)
        ? ((parsed as { items: RawQuizJsonItem[] }).items ?? [])
        : [];
    if (list.length === 0) return null;

    const items: ParsedQuizItem[] = [];
    for (let i = 0; i < list.length; i++) {
      const raw = list[i];
      if (!raw || typeof raw !== 'object') continue;
      const stemText =
        typeof raw.stem === 'string'
          ? raw.stem.trim()
          : typeof raw.question === 'string'
            ? raw.question.trim()
            : '';
      const rawOpts = Array.isArray(raw.options)
        ? raw.options
        : Array.isArray(raw.choices)
          ? raw.choices
          : [];
      const optStrings = rawOpts
        .map((o) => (typeof o === 'string' ? o.trim() : ''))
        .filter((o) => o.length > 0);
      if (!stemText || optStrings.length < 2) continue;

      const rawAns =
        typeof raw.answer_index === 'number'
          ? raw.answer_index
          : typeof raw.answerIndex === 'number'
            ? raw.answerIndex
            : 0;
      const answerIndex = Math.max(0, Math.min(optStrings.length - 1, Math.trunc(rawAns)));

      const expText =
        typeof raw.explanation_md === 'string'
          ? raw.explanation_md.trim()
          : typeof raw.explanation === 'string'
            ? raw.explanation.trim()
            : '';

      const itemPrefix = `${blockId}-q${i}`;
      items.push({
        id: itemPrefix,
        index: items.length,
        stemSegments: parseArticleInline(stemText, `${itemPrefix}-s`),
        options: optStrings.map((opt, j) => ({
          index: j,
          label: String.fromCharCode(65 + j),
          segments: parseArticleInline(opt, `${itemPrefix}-o${j}`),
        })),
        answerIndex,
        explanationSegments: expText ? parseArticleInline(expText, `${itemPrefix}-e`) : [],
      });
    }

    return items.length > 0 ? items : null;
  } catch {
    return null;
  }
}

function collectWordIdsFromSegments(
  segments: readonly ArticleInlineSegment[],
  out: Set<GlobalWordId>,
): void {
  for (const seg of segments) {
    if (seg.kind === 'word') out.add(seg.wordId);
  }
}

/**
 * Pure cross-platform parser for Mora Agent consolidation articles (`agent_articles.content_md`).
 *
 * Supports:
 * - Headings (`#`, `##`, `###`), paragraphs, unordered/ordered lists, blockquotes
 * - Fenced code blocks (preserving inner text verbatim without parsing `mora://w/`)
 * - Interactive ` ```mora-quiz ` JSON blocks with inline `mora://w/` links inside stems/options/explanations
 * - Inline `[surface](mora://w/<word_id>)` links, `**bold**`, and `` `code` ``
 */
export function parseArticleMarkdown(contentMd: string): ParsedArticleDocument {
  const lines = contentMd.replace(/\r\n/g, '\n').split('\n');
  const blocks: ArticleBlock[] = [];
  const wordIdSet = new Set<GlobalWordId>();
  let blockSeq = 0;
  let quizCount = 0;

  let paraBuf: string[] = [];
  let listBuf: { ordered: boolean; items: string[] } | null = null;
  let quoteBuf: string[] = [];
  let fence: { marker: string; lang: string; lines: string[] } | null = null;

  const flushPara = () => {
    if (paraBuf.length === 0) return;
    const text = paraBuf.join(' ').trim();
    paraBuf = [];
    if (!text) return;
    const id = `blk-${blockSeq++}`;
    const segments = parseArticleInline(text, id);
    collectWordIdsFromSegments(segments, wordIdSet);
    blocks.push({ kind: 'paragraph', id, segments });
  };

  const flushList = () => {
    if (!listBuf || listBuf.items.length === 0) {
      listBuf = null;
      return;
    }
    const id = `blk-${blockSeq++}`;
    const items = listBuf.items.map((raw, idx) => {
      const segs = parseArticleInline(raw, `${id}-li${idx}`);
      collectWordIdsFromSegments(segs, wordIdSet);
      return segs;
    });
    blocks.push({ kind: 'list', id, ordered: listBuf.ordered, items });
    listBuf = null;
  };

  const flushQuote = () => {
    if (quoteBuf.length === 0) return;
    const text = quoteBuf.join(' ').trim();
    quoteBuf = [];
    if (!text) return;
    const id = `blk-${blockSeq++}`;
    const segments = parseArticleInline(text, id);
    collectWordIdsFromSegments(segments, wordIdSet);
    blocks.push({ kind: 'blockquote', id, segments });
  };

  const flushAllText = () => {
    flushPara();
    flushList();
    flushQuote();
  };

  for (const line of lines) {
    const trimmed = line.trim();

    if (fence) {
      if (trimmed.startsWith(fence.marker)) {
        const id = `blk-${blockSeq++}`;
        const rawBody = fence.lines.join('\n');
        if (fence.lang === 'mora-quiz') {
          const parsedItems = parseQuizJsonBlock(rawBody, id);
          if (parsedItems) {
            for (const q of parsedItems) {
              collectWordIdsFromSegments(q.stemSegments, wordIdSet);
              for (const opt of q.options) collectWordIdsFromSegments(opt.segments, wordIdSet);
              collectWordIdsFromSegments(q.explanationSegments, wordIdSet);
            }
            quizCount += parsedItems.length;
            blocks.push({ kind: 'quiz', id, items: parsedItems });
          } else {
            blocks.push({ kind: 'code', id, lang: 'json', code: rawBody });
          }
        } else {
          blocks.push({ kind: 'code', id, lang: fence.lang, code: rawBody });
        }
        fence = null;
      } else {
        fence.lines.push(line);
      }
      continue;
    }

    const fenceMatch = /^(`{3,}|~{3,})\s*([^\s]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      flushAllText();
      fence = {
        marker: (fenceMatch[1] ?? '```').slice(0, 3),
        lang: (fenceMatch[2] ?? '').toLowerCase(),
        lines: [],
      };
      continue;
    }

    if (trimmed.length === 0) {
      flushAllText();
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flushAllText();
      const level = Math.min(3, Math.max(1, (headingMatch[1] ?? '#').length)) as 1 | 2 | 3;
      const id = `blk-${blockSeq++}`;
      const segments = parseArticleInline((headingMatch[2] ?? '').trim(), id);
      collectWordIdsFromSegments(segments, wordIdSet);
      blocks.push({ kind: 'heading', id, level, segments });
      continue;
    }

    const quoteMatch = /^>\s?(.*)$/.exec(trimmed);
    if (quoteMatch) {
      flushPara();
      flushList();
      const body = (quoteMatch[1] ?? '').trim();
      if (body) quoteBuf.push(body);
      continue;
    }

    const ulMatch = /^[-*+]\s+(.+)$/.exec(trimmed);
    const olMatch = /^\d+[.)]\s+(.+)$/.exec(trimmed);
    if (ulMatch || olMatch) {
      flushPara();
      flushQuote();
      const ordered = Boolean(olMatch);
      const text = ((ulMatch ? ulMatch[1] : olMatch?.[1]) ?? '').trim();
      if (!listBuf || listBuf.ordered !== ordered) {
        flushList();
        listBuf = { ordered, items: [] };
      }
      if (text) listBuf.items.push(text);
      continue;
    }

    flushList();
    flushQuote();
    paraBuf.push(trimmed);
  }

  if (fence) {
    const id = `blk-${blockSeq++}`;
    blocks.push({ kind: 'code', id, lang: fence.lang, code: fence.lines.join('\n') });
  }
  flushAllText();

  return {
    blocks,
    annotatedWordIds: Array.from(wordIdSet),
    quizCount,
  };
}
