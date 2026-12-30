import type { NodeSqliteExecutor } from './nodeSqliteExecutor.ts';

export interface WordsSchemaCaps {
  hasEntryType: boolean;
  hasDomainNotes: boolean;
  hasFreqStars: boolean;
  hasEnDefsTable: boolean;
  enDefsCols: ReadonlySet<string>;
}

export interface ParsedPosDef {
  pos: string;
  zh: string;
  is_key?: boolean;
  meaning_zh?: string;
}

export interface WordEnDefRow {
  pos: string | null;
  def_en: string;
  register: string | null;
  source: string | null;
  license: string | null;
}

const schemaCapsCache = new WeakMap<NodeSqliteExecutor, WordsSchemaCaps>();

/**
 * Probes optional extended columns/tables on `words.db` once per executor handle
 * so older `words.db` snapshots degrade smoothly without SQL errors.
 */
export async function getWordsSchemaCaps(
  wordsDb: NodeSqliteExecutor | null,
): Promise<WordsSchemaCaps> {
  if (!wordsDb) {
    return {
      hasEntryType: false,
      hasDomainNotes: false,
      hasFreqStars: false,
      hasEnDefsTable: false,
      enDefsCols: new Set(),
    };
  }
  const cached = schemaCapsCache.get(wordsDb);
  if (cached) return cached;

  const wordCols = new Set<string>();
  try {
    const rows = await wordsDb.query<{ name: string }>(`PRAGMA table_info(words);`);
    for (const r of rows) wordCols.add(r.name);
  } catch {
    // leave empty on malformed schema
  }

  let hasEnDefsTable = false;
  const enDefsCols = new Set<string>();
  try {
    const tbl = await wordsDb.queryOne<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'word_en_defs_sa';`,
    );
    if (tbl) {
      hasEnDefsTable = true;
      const cols = await wordsDb.query<{ name: string }>(`PRAGMA table_info(word_en_defs_sa);`);
      for (const c of cols) enDefsCols.add(c.name);
    }
  } catch {
    hasEnDefsTable = false;
  }

  const caps: WordsSchemaCaps = {
    hasEntryType: wordCols.has('entry_type'),
    hasDomainNotes: wordCols.has('domain_notes_json'),
    hasFreqStars: wordCols.has('freq_stars'),
    hasEnDefsTable,
    enDefsCols,
  };
  schemaCapsCache.set(wordsDb, caps);
  return caps;
}

function parseJsonSafe(raw: string | null | undefined): unknown {
  if (!raw?.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function extractDomainFallbackDefs(
  domainNotesJson: string | null | undefined,
): ParsedPosDef[] {
  const parsed = parseJsonSafe(domainNotesJson);
  if (!parsed) return [];

  const out: ParsedPosDef[] = [];
  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      if (typeof entry === 'string') {
        const text = entry.trim();
        if (text) out.push({ pos: '', zh: text });
      } else if (entry && typeof entry === 'object') {
        const obj = entry as Record<string, unknown>;
        const rawText = obj.zh ?? obj.meaning_zh ?? obj.note ?? obj.def ?? obj.text;
        if (typeof rawText === 'string' && rawText.trim()) {
          const domain = typeof obj.domain === 'string' ? obj.domain.trim() : '';
          const pos = typeof obj.pos === 'string' ? obj.pos.trim() : domain;
          out.push({ pos, zh: rawText.trim() });
        }
      }
    }
    return out;
  }

  if (typeof parsed === 'object') {
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) {
        out.push({ pos: k.trim(), zh: v.trim() });
      } else if (Array.isArray(v)) {
        const joined = v
          .map((item) => (typeof item === 'string' ? item.trim() : ''))
          .filter(Boolean)
          .join('；');
        if (joined) out.push({ pos: k.trim(), zh: joined });
      }
    }
  }
  return out;
}

/**
 * Resolves `pos_defs_json` with graceful fallback to `domain_notes_json` so entries
 * whose ECDICT definitions landed in domain tags (e.g. `internet`, `online`) never render empty.
 */
export function resolvePosDefsWithFallback(
  posDefsJson: string | null | undefined,
  domainNotesJson?: string | null,
): { posDefs: ParsedPosDef[]; domainNotes: unknown; usedDomainFallback: boolean } {
  const domainNotes = parseJsonSafe(domainNotesJson);
  const rawPosDefs = parseJsonSafe(posDefsJson);
  const posDefs: ParsedPosDef[] = [];

  if (Array.isArray(rawPosDefs)) {
    for (const item of rawPosDefs) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const zh =
        typeof obj.zh === 'string'
          ? obj.zh.trim()
          : typeof obj.meaning_zh === 'string'
            ? obj.meaning_zh.trim()
            : '';
      if (!zh) continue;
      posDefs.push({
        pos: typeof obj.pos === 'string' ? obj.pos.trim() : '',
        zh,
        ...(typeof obj.is_key === 'boolean' ? { is_key: obj.is_key } : {}),
        ...(typeof obj.meaning_zh === 'string' ? { meaning_zh: obj.meaning_zh.trim() } : {}),
      });
    }
  }

  if (posDefs.length > 0) {
    return { posDefs, domainNotes, usedDomainFallback: false };
  }

  const fallback = extractDomainFallbackDefs(domainNotesJson);
  return {
    posDefs: fallback,
    domainNotes,
    usedDomainFallback: fallback.length > 0,
  };
}

export function extractBriefMeaningWithFallback(
  posDefsJson: string | null | undefined,
  domainNotesJson?: string | null,
): string {
  const { posDefs } = resolvePosDefsWithFallback(posDefsJson, domainNotesJson);
  const first = posDefs[0];
  if (!first) return '';
  return first.pos ? `${first.pos} ${first.zh}`.trim() : first.zh;
}

export async function loadWordEnDefs(
  wordsDb: NodeSqliteExecutor | null,
  caps: WordsSchemaCaps,
  wordId: number,
  limit = 20,
): Promise<WordEnDefRow[]> {
  if (!wordsDb || !caps.hasEnDefsTable) return [];
  const cols = caps.enDefsCols;
  const defCol = cols.has('def_en') ? 'def_en' : cols.has('def') ? 'def' : null;
  if (!defCol || !cols.has('word_id')) return [];

  const posExpr = cols.has('pos') ? 'pos' : 'NULL AS pos';
  const regExpr = cols.has('register')
    ? 'register'
    : cols.has('register_label')
      ? 'register_label AS register'
      : 'NULL AS register';
  const srcExpr = cols.has('source') ? 'source' : 'NULL AS source';
  const licExpr = cols.has('license')
    ? 'license'
    : cols.has('license_tag')
      ? 'license_tag AS license'
      : 'NULL AS license';

  const orderBy = cols.has('ord')
    ? cols.has('id')
      ? 'ORDER BY ord ASC, id ASC'
      : 'ORDER BY ord ASC'
    : '';

  return wordsDb.query<WordEnDefRow>(
    `SELECT ${posExpr}, ${defCol} AS def_en, ${regExpr}, ${srcExpr}, ${licExpr}
     FROM word_en_defs_sa
     WHERE word_id = ?
     ${orderBy}
     LIMIT ?;`,
    [wordId, limit],
  );
}
