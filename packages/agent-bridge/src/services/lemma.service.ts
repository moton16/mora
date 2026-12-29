import {
  type GlobalWordId,
  makeBuiltinWordId,
  makeCustomWordId,
  normalizeLemma,
} from '@mora/core/domain';
import type { NodeSqliteExecutor } from '../db/nodeSqliteExecutor.ts';

export type LemmaMatchMode = 'exact' | 'exchange_lemma' | 'rule_lemma' | 'custom' | 'none';

export interface ResolvedWordMatch {
  found: boolean;
  matchMode: LemmaMatchMode;
  source: 'builtin' | 'custom' | null;
  wordId: GlobalWordId | null;
  numericId: number | null;
  word: string | null;
  normLemma: string;
}

/**
 * 3-tier lemmatization pipeline (spec B2 §5.4):
 * L1: exact headword in `words.db` or `user.db.custom_words`
 * L2: reverse lookup built lazily from `words.db.words.exchange_json`
 * L3: validated suffix stripping (only accepted if stripped lemma exists in `words.db`)
 */
export class LemmaService {
  private readonly wordsDb: NodeSqliteExecutor | null;
  private readonly userDb: NodeSqliteExecutor;
  private exchangeMapPromise: Promise<Map<string, { id: number; word: string }>> | null = null;

  constructor(wordsDb: NodeSqliteExecutor | null, userDb: NodeSqliteExecutor) {
    this.wordsDb = wordsDb;
    this.userDb = userDb;
  }

  private async getExchangeMap(): Promise<Map<string, { id: number; word: string }>> {
    const wordsDb = this.wordsDb;
    if (!wordsDb) return new Map();
    if (!this.exchangeMapPromise) {
      this.exchangeMapPromise = (async () => {
        const map = new Map<string, { id: number; word: string }>();
        const rows = await wordsDb.query<{
          id: number;
          word: string;
          exchange_json: string | null;
          frq_rank: number | null;
        }>(
          `SELECT id, word, exchange_json, frq_rank
           FROM words
           WHERE exchange_json IS NOT NULL AND exchange_json != ''
           ORDER BY CASE WHEN frq_rank > 0 THEN frq_rank ELSE 999999 END ASC, id ASC;`,
        );

        for (const r of rows) {
          try {
            const parsed = JSON.parse(r.exchange_json ?? '{}') as Record<string, unknown>;
            for (const [key, val] of Object.entries(parsed)) {
              if (key === '1' || key === '0') continue;
              const forms = Array.isArray(val) ? val : [val];
              for (const rawForm of forms) {
                if (typeof rawForm !== 'string') continue;
                const norm = normalizeLemma(rawForm);
                if (norm && !map.has(norm)) {
                  map.set(norm, { id: r.id, word: r.word });
                }
              }
            }
          } catch {
            // ignore malformed exchange_json
          }
        }
        return map;
      })();
    }
    return this.exchangeMapPromise;
  }

  private async findBuiltinExact(norm: string): Promise<{ id: number; word: string } | null> {
    if (!this.wordsDb) return null;
    const row = await this.wordsDb.queryOne<{ id: number; word: string }>(
      `SELECT id, word FROM words WHERE lower(word) = ? LIMIT 1;`,
      [norm],
    );
    return row ?? null;
  }

  private async findCustomExact(
    norm: string,
  ): Promise<{ word_id: GlobalWordId; word: string } | null> {
    const row = await this.userDb.queryOne<{ word_id: string; word: string }>(
      `SELECT word_id, word FROM custom_words WHERE norm_lemma = ? AND deleted_at IS NULL LIMIT 1;`,
      [norm],
    );
    if (!row) return null;
    return { word_id: row.word_id as GlobalWordId, word: row.word };
  }

  private candidateRuleStems(norm: string): string[] {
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
    if (norm.endsWith('s') && norm.length > 3 && !norm.endsWith('ss'))
      cands.push(norm.slice(0, -1));
    if (norm.endsWith('ly') && norm.length > 4) cands.push(norm.slice(0, -2));
    return [...new Set(cands)];
  }

  async resolve(rawInput: string): Promise<ResolvedWordMatch> {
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
      };
    }

    // L1a: Builtin exact
    const exactBuiltin = await this.findBuiltinExact(norm);
    if (exactBuiltin) {
      return {
        found: true,
        matchMode: 'exact',
        source: 'builtin',
        wordId: makeBuiltinWordId(exactBuiltin.id),
        numericId: exactBuiltin.id,
        word: exactBuiltin.word,
        normLemma: norm,
      };
    }

    // L1b: Custom exact
    const exactCustom = await this.findCustomExact(norm);
    if (exactCustom) {
      return {
        found: true,
        matchMode: 'custom',
        source: 'custom',
        wordId: exactCustom.word_id,
        numericId: null,
        word: exactCustom.word,
        normLemma: norm,
      };
    }

    // L2: exchange_json reverse lookup
    const exMap = await this.getExchangeMap();
    const fromExchange = exMap.get(norm);
    if (fromExchange) {
      return {
        found: true,
        matchMode: 'exchange_lemma',
        source: 'builtin',
        wordId: makeBuiltinWordId(fromExchange.id),
        numericId: fromExchange.id,
        word: fromExchange.word,
        normLemma: normalizeLemma(fromExchange.word),
      };
    }

    // L3: Rule suffix fallback validated against words.db
    for (const stem of this.candidateRuleStems(norm)) {
      const hit = await this.findBuiltinExact(stem);
      if (hit) {
        return {
          found: true,
          matchMode: 'rule_lemma',
          source: 'builtin',
          wordId: makeBuiltinWordId(hit.id),
          numericId: hit.id,
          word: hit.word,
          normLemma: normalizeLemma(hit.word),
        };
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
    };
  }
}
