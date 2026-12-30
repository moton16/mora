export type WordEntryType = 'word' | 'phrase';

export type FreqStars = 1 | 2 | 3 | 4 | 5;

export interface WordEnDef {
  pos: string;
  def: string;
  register?: string;
  source: string;
  license: string;
}

export interface WordNoteRecord {
  id: string;
  contentMd: string;
  origin: 'user' | 'ai' | 'agent';
  updatedAt: number;
  conflictOfId?: string | null;
}

export interface DualWordNotes {
  userNote: WordNoteRecord | null;
  agentNotes: WordNoteRecord[];
}

export function detectWordEntryType(rawWord: string): WordEntryType {
  return rawWord.trim().includes(' ') ? 'phrase' : 'word';
}

/**
 * Splits a word's active notes into the editable primary user note and independent
 * agent/ai notes so neither side silently hides or overwrites the other.
 */
export function splitDualWordNotes(notes: readonly WordNoteRecord[]): DualWordNotes {
  const userNotes: WordNoteRecord[] = [];
  const agentNotes: WordNoteRecord[] = [];

  for (const note of notes) {
    if (note.origin === 'user') {
      userNotes.push(note);
    } else {
      agentNotes.push(note);
    }
  }

  userNotes.sort((a, b) => {
    const aIsPrimary = a.conflictOfId ? 0 : 1;
    const bIsPrimary = b.conflictOfId ? 0 : 1;
    if (aIsPrimary !== bIsPrimary) return bIsPrimary - aIsPrimary;
    return b.updatedAt - a.updatedAt;
  });

  agentNotes.sort((a, b) => b.updatedAt - a.updatedAt);

  return {
    userNote: userNotes[0] ?? null,
    agentNotes,
  };
}

function maybeParseJson(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  return trimmed;
}

function formatPosDefList(raw: unknown): string {
  const value = maybeParseJson(raw);
  if (!value) return '';

  if (typeof value === 'string') {
    return value.trim();
  }

  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      if (typeof item === 'string') {
        const cleaned = item.trim();
        if (cleaned) parts.push(cleaned);
        continue;
      }
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const pos = typeof obj.pos === 'string' ? obj.pos.trim() : '';
        const text =
          typeof obj.def === 'string'
            ? obj.def.trim()
            : typeof obj.meaning === 'string'
              ? obj.meaning.trim()
              : typeof obj.zh === 'string'
                ? obj.zh.trim()
                : '';
        if (text) {
          parts.push(pos ? `${pos} ${text}` : text);
        }
      }
    }
    return parts.join('；');
  }

  if (typeof value === 'object') {
    const parts: string[] = [];
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (typeof v !== 'string') continue;
      const text = v.trim();
      if (!text) continue;
      parts.push(k.trim() ? `${k.trim()} ${text}` : text);
    }
    return parts.join('；');
  }

  return '';
}

function formatDomainNotes(raw: unknown): string {
  const value = maybeParseJson(raw);
  if (!value) return '';

  if (typeof value === 'string') {
    return value.trim();
  }

  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      if (typeof item === 'string') {
        const cleaned = item.trim();
        if (cleaned) parts.push(cleaned);
        continue;
      }
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const tag =
          typeof obj.domain === 'string'
            ? obj.domain.trim()
            : typeof obj.tag === 'string'
              ? obj.tag.trim()
              : typeof obj.label === 'string'
                ? obj.label.trim()
                : '';
        const text =
          typeof obj.note === 'string'
            ? obj.note.trim()
            : typeof obj.def === 'string'
              ? obj.def.trim()
              : typeof obj.meaning === 'string'
                ? obj.meaning.trim()
                : typeof obj.zh === 'string'
                  ? obj.zh.trim()
                  : '';
        if (text) {
          parts.push(tag ? `[${tag.replace(/^\[|\]$/g, '')}] ${text}` : text);
        }
      }
    }
    return parts.join('；');
  }

  if (typeof value === 'object') {
    const parts: string[] = [];
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (typeof v !== 'string') continue;
      const text = v.trim();
      if (!text) continue;
      const key = k.trim();
      parts.push(key ? `[${key.replace(/^\[|\]$/g, '')}] ${text}` : text);
    }
    return parts.join('；');
  }

  return '';
}

/**
 * Resolves a human-readable Chinese meaning from `pos_defs_json` with automatic fallback
 * to `domain_notes_json` (preventing words tagged `[计]`/`[经]` from rendering raw English headwords).
 */
export function resolveWordMeaningFallback(
  posDefs: unknown,
  domainNotes: unknown,
  fallback: string,
): string {
  const fromPos = formatPosDefList(posDefs);
  if (fromPos) return fromPos;

  const fromDomain = formatDomainNotes(domainNotes);
  if (fromDomain) return fromDomain;

  return fallback;
}
