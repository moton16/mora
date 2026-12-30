import type { SqlStatement } from '@mora/core/db';
import {
  type DeviceId,
  type GlobalWordId,
  isGlobalWordId,
  makeCustomWordId,
  parseBuiltinWordId,
} from '@mora/core/domain';
import { CARD_STATE, createMoraFsrs6Engine, createNewFsrsCard, DAY_MS } from '@mora/core/fsrs';
import { generateUuidV7 } from '@mora/core/sync';
import { BRIDGE_LIMITS, MoraBridgeError } from '../config/errors.ts';
import type { NodeSqliteExecutor } from '../db/nodeSqliteExecutor.ts';
import type { UserRepo } from '../db/userRepo.ts';
import {
  getWordsSchemaCaps,
  loadWordEnDefs,
  resolvePosDefsWithFallback,
} from '../db/wordsSchemaCompat.ts';
import type { SyncCoordinator } from '../sync/coordinator.ts';
import { loadSchedulerSettings } from './diagnose.service.ts';
import type { LemmaService } from './lemma.service.ts';

export interface AddWordItemInput {
  word: string;
  context_en?: string;
  context_zh?: string;
  source_ref?: string;
  custom_meaning_zh?: string;
  custom_pos?: string;
  custom_phonetic_us?: string;
  custom_phonetic_uk?: string;
  star?: boolean;
}

export class WordsService {
  private readonly userDb: NodeSqliteExecutor;
  private readonly wordsDb: NodeSqliteExecutor | null;
  private readonly userRepo: UserRepo;
  private readonly lemmaService: LemmaService;
  private readonly deviceId: DeviceId;
  private readonly syncCoordinator: SyncCoordinator;

  constructor(deps: {
    userDb: NodeSqliteExecutor;
    wordsDb: NodeSqliteExecutor | null;
    userRepo: UserRepo;
    lemmaService: LemmaService;
    deviceId: DeviceId;
    syncCoordinator: SyncCoordinator;
  }) {
    this.userDb = deps.userDb;
    this.wordsDb = deps.wordsDb;
    this.userRepo = deps.userRepo;
    this.lemmaService = deps.lemmaService;
    this.deviceId = deps.deviceId;
    this.syncCoordinator = deps.syncCoordinator;
  }

  async lookupWord(params: {
    query: string;
    include_relations?: boolean;
    include_examples?: boolean;
  }) {
    const includeRelations = params.include_relations ?? true;
    const includeExamples = params.include_examples ?? true;

    const rawQuery = params.query.trim();
    let resolved = await this.lemmaService.resolve(rawQuery);
    if (!resolved.found && isGlobalWordId(rawQuery)) {
      const bId = parseBuiltinWordId(rawQuery);
      if (bId !== null && this.wordsDb) {
        const w = await this.wordsDb.queryOne<{ id: number; word: string }>(
          `SELECT id, word FROM words WHERE id = ?;`,
          [bId],
        );
        if (w) {
          resolved = {
            found: true,
            matchMode: 'exact',
            source: 'builtin',
            wordId: rawQuery,
            numericId: w.id,
            word: w.word,
            normLemma: w.word.toLowerCase(),
          };
        }
      } else if (rawQuery.startsWith('c:')) {
        const c = await this.userDb.queryOne<{
          word_id: string;
          word: string;
          norm_lemma: string;
        }>(
          `SELECT word_id, word, norm_lemma FROM custom_words WHERE word_id = ? AND deleted_at IS NULL;`,
          [rawQuery],
        );
        if (c) {
          resolved = {
            found: true,
            matchMode: 'custom',
            source: 'custom',
            wordId: c.word_id as GlobalWordId,
            numericId: null,
            word: c.word,
            normLemma: c.norm_lemma,
          };
        }
      }
    }

    if (!resolved.found || !resolved.wordId) {
      return {
        ok: true as const,
        found: false,
        match_mode: 'none' as const,
        word_id: null,
        word: null,
        source: null,
        card: null,
        dictionary: null,
        overlays: [],
        notes: [],
        dual_notes: { user_notes: [], agent_notes: [] },
      };
    }

    const nowMs = Date.now();
    const cardRow = await this.userDb.queryOne<Record<string, unknown>>(
      `SELECT * FROM fsrs_cards WHERE word_id = ?;`,
      [resolved.wordId],
    );
    let cardView: Record<string, unknown> | null = null;
    if (cardRow) {
      const { scheduler, activeWeights } = await loadSchedulerSettings(this.userDb);
      const engine = createMoraFsrs6Engine({
        desiredRetention: scheduler.desiredRetention,
        weights: activeWeights,
      });
      const r =
        Number(cardRow.state) === CARD_STATE.New
          ? 1
          : Math.round(
              engine.retrievability(
                {
                  state: Number(cardRow.state) as 0 | 1 | 2 | 3,
                  stability: Number(cardRow.stability),
                  last_review_at: (cardRow.last_review_at as number | null) ?? null,
                },
                nowMs,
              ) * 10000,
            ) / 10000;
      const dueAt = (cardRow.due_at as number | null) ?? null;
      cardView = {
        ...cardRow,
        retrievability: r,
        overdue_days:
          dueAt && dueAt < nowMs ? Math.round(((nowMs - dueAt) / DAY_MS) * 100) / 100 : 0,
      };
    }

    let dictionary: Record<string, unknown> | null = null;
    if (resolved.source === 'builtin' && resolved.numericId !== null && this.wordsDb) {
      const caps = await getWordsSchemaCaps(this.wordsDb);
      const wRow = await this.wordsDb.queryOne<{
        id: number;
        word: string;
        phonetic_us: string | null;
        phonetic_uk: string | null;
        syllable_display: string;
        primary_pos: string | null;
        pos_defs_json: string;
        domain_notes_json?: string | null;
        entry_type?: 'word' | 'phrase';
        freq_stars?: number | null;
        tags: string | null;
        frq_rank: number | null;
        family_root_id: string | null;
      }>(`SELECT * FROM words WHERE id = ?;`, [resolved.numericId]);

      if (wRow) {
        const { posDefs, domainNotes, usedDomainFallback } = resolvePosDefsWithFallback(
          wRow.pos_defs_json,
          caps.hasDomainNotes ? wRow.domain_notes_json : null,
        );
        const enDefs = await loadWordEnDefs(this.wordsDb, caps, resolved.numericId);
        const etym = await this.wordsDb.queryOne<Record<string, unknown>>(
          `SELECT origin_lang, morphemes_json, etymology_chain_json, raw_etymology_en, root_key
           FROM word_etymology_sa WHERE word_id = ?;`,
          [resolved.numericId],
        );
        const examples = includeExamples
          ? await this.wordsDb.query<Record<string, unknown>>(
              `SELECT id, en_text, zh_text, sense_pos, register_score, is_primary, source
               FROM word_examples WHERE word_id = ?
               ORDER BY is_primary DESC, register_score DESC, id ASC;`,
              [resolved.numericId],
            )
          : [];
        const relations = includeRelations
          ? await this.wordsDb.query<Record<string, unknown>>(
              `SELECT r.rel_type, r.target_word_id, COALESCE(w.word, r.target_text) AS target_word, w.primary_pos, r.meaning_zh
               FROM word_relations r
               LEFT JOIN words w ON w.id = r.target_word_id
               WHERE r.word_id = ? LIMIT 30;`,
              [resolved.numericId],
            )
          : [];

        dictionary = {
          ...wRow,
          entry_type: caps.hasEntryType && wRow.entry_type === 'phrase' ? 'phrase' : 'word',
          freq_stars: caps.hasFreqStars ? (wRow.freq_stars ?? null) : null,
          pos_defs: posDefs,
          domain_notes: domainNotes,
          used_domain_fallback: usedDomainFallback,
          en_defs: enDefs,
          etymology: etym ?? null,
          examples,
          relations,
        };
      }
    } else if (resolved.source === 'custom') {
      const cRow = await this.userDb.queryOne<Record<string, unknown>>(
        `SELECT * FROM custom_words WHERE word_id = ? AND deleted_at IS NULL;`,
        [resolved.wordId],
      );
      if (cRow) {
        dictionary = {
          ...cRow,
          entry_type: 'word',
          freq_stars: null,
          pos_defs: JSON.parse(String(cRow.pos_defs_json ?? '[]')),
          domain_notes: null,
          en_defs: [],
        };
      }
    }

    const overlays = await this.userDb.query<Record<string, unknown>>(
      `SELECT id, kind, payload_json, origin, batch_id, license_tag, rank_priority, updated_at
       FROM agent_word_overlays
       WHERE word_id = ? AND deleted_at IS NULL
       ORDER BY rank_priority DESC, updated_at DESC;`,
      [resolved.wordId],
    );

    const notes = await this.userDb.query<{
      id: string;
      content_md: string;
      origin: string;
      conflict_of_id: string | null;
      updated_at: number;
    }>(
      `SELECT id, content_md, origin, conflict_of_id, updated_at
       FROM user_notes
       WHERE word_id = ? AND deleted_at IS NULL
       ORDER BY CASE WHEN origin = 'user' THEN 0 ELSE 1 END, updated_at DESC;`,
      [resolved.wordId],
    );

    return {
      ok: true as const,
      found: true,
      match_mode: resolved.matchMode,
      word_id: resolved.wordId,
      word: resolved.word,
      source: resolved.source,
      card: cardView,
      dictionary,
      overlays: overlays.map((o) => ({ ...o, payload: JSON.parse(String(o.payload_json)) })),
      notes,
      dual_notes: {
        user_notes: notes.filter((n) => n.origin === 'user'),
        agent_notes: notes.filter((n) => n.origin === 'agent'),
      },
    };
  }

  async addWords(params: {
    target_wordbook_id?: string;
    target_wordbook_name?: string;
    dry_run?: boolean;
    reason: string;
    items: AddWordItemInput[];
  }) {
    if (!params.reason || params.reason.trim().length < BRIDGE_LIMITS.MIN_REASON_LEN) {
      throw new MoraBridgeError(
        'INVALID_INPUT',
        `reason must be at least ${BRIDGE_LIMITS.MIN_REASON_LEN} characters`,
      );
    }
    if (!Array.isArray(params.items) || params.items.length === 0) {
      throw new MoraBridgeError('INVALID_INPUT', 'items must contain at least 1 word');
    }
    if (params.items.length > BRIDGE_LIMITS.MAX_BATCH_ADD) {
      throw new MoraBridgeError(
        'BATCH_LIMIT_EXCEEDED',
        `Batch add exceeds limit of ${BRIDGE_LIMITS.MAX_BATCH_ADD} words (got ${params.items.length})`,
      );
    }

    const dryRun = Boolean(params.dry_run);
    const wordbookId = params.target_wordbook_id?.trim() || 'wb_agent_inbox';
    const wordbookName =
      params.target_wordbook_name?.trim() ||
      (wordbookId === 'wb_agent_inbox' ? 'Agent 生词本' : wordbookId);
    const nowMs = Date.now();
    const opId = dryRun ? null : generateUuidV7(nowMs);

    const existingBook = await this.userDb.queryOne<{ id: string }>(
      `SELECT id FROM wordbooks WHERE id = ? AND deleted_at IS NULL;`,
      [wordbookId],
    );
    const existingBookItems = new Set(
      (
        await this.userDb.query<{ word_id: string }>(
          `SELECT word_id FROM wordbook_items WHERE book_id = ? AND deleted_at IS NULL;`,
          [wordbookId],
        )
      ).map((r) => r.word_id),
    );
    const maxOrdRow = await this.userDb.queryOne<{ m: number | null }>(
      `SELECT MAX(ord) AS m FROM wordbook_items WHERE book_id = ?;`,
      [wordbookId],
    );
    let nextOrd = Number(maxOrdRow?.m ?? 0) + 1;

    const { clock, nextSeq } = await this.userRepo.createClockAndSeq();
    const stmts: SqlStatement[] = [];
    const affectedEventIds: string[] = [];
    const affectedEntityIds: string[] = [];
    const beforeItems: Array<Record<string, unknown>> = [];
    const afterItems: Array<Record<string, unknown>> = [];

    if (!existingBook && !dryRun && opId) {
      const wbEv = this.userRepo.buildEventEnvelope({
        clock,
        seq: nextSeq(),
        type: 'wordbook.upserted',
        entityType: 'wordbook',
        entityId: wordbookId,
        eventTime: nowMs,
        origin: 'agent',
        opId,
        payload: {
          id: wordbookId,
          name: wordbookName,
          category: 'agent',
          description: params.reason,
          source_type: 'agent',
          created_at: nowMs,
          updated_at: nowMs,
          deleted_at: null,
        },
      });
      affectedEventIds.push(wbEv.event_id);
      stmts.push(...this.userRepo.buildInsertSyncEventStmts(wbEv, nowMs));
      stmts.push({
        sql: `INSERT INTO wordbooks (id, name, category, description, source_type, hlc, created_at, updated_at, deleted_at)
              VALUES (?,?, 'agent', ?, 'agent', ?, ?, ?, NULL)
              ON CONFLICT(id) DO UPDATE SET name = excluded.name, hlc = excluded.hlc, updated_at = excluded.updated_at, deleted_at = NULL;`,
        params: [wordbookId, wordbookName, params.reason, wbEv.hlc, nowMs, nowMs],
      });
    }

    let builtinMatched = 0;
    let lemmatized = 0;
    let customCreated = 0;
    let customExisting = 0;
    let examplesAdded = 0;
    let alreadyInBook = 0;
    let warnings = 0;
    const results: Array<{
      input_word: string;
      resolved_word: string;
      word_id: string;
      match_mode: 'exact' | 'exchange_lemma' | 'rule_lemma' | 'custom_created' | 'custom_existing';
      action: 'added' | 'already_in_book' | 'would_add' | 'warning';
      warning?: string;
    }> = [];

    const seenInBatch = new Set<string>();

    for (const item of params.items) {
      const raw = item.word.trim();
      const res = await this.lemmaService.resolve(raw);
      if (!res.normLemma) {
        warnings += 1;
        results.push({
          input_word: raw,
          resolved_word: raw,
          word_id: 'c:invalid',
          match_mode: 'custom_created',
          action: 'warning',
          warning: 'Empty word skipped',
        });
        continue;
      }

      const wordId: GlobalWordId = res.wordId ?? makeCustomWordId(res.normLemma);
      const resolvedWord = res.word ?? res.normLemma;
      let matchMode:
        | 'exact'
        | 'exchange_lemma'
        | 'rule_lemma'
        | 'custom_created'
        | 'custom_existing';

      if (res.found) {
        if (res.source === 'custom') {
          customExisting += 1;
          matchMode = 'custom_existing';
        } else if (res.matchMode === 'exact') {
          builtinMatched += 1;
          matchMode = 'exact';
        } else {
          builtinMatched += 1;
          lemmatized += 1;
          matchMode = res.matchMode === 'exchange_lemma' ? 'exchange_lemma' : 'rule_lemma';
        }
      } else {
        // Collision check against custom_words.norm_lemma
        const collision = await this.userDb.queryOne<{ norm_lemma: string }>(
          `SELECT norm_lemma FROM custom_words WHERE word_id = ?;`,
          [wordId],
        );
        if (collision && collision.norm_lemma !== res.normLemma) {
          warnings += 1;
          results.push({
            input_word: raw,
            resolved_word: resolvedWord,
            word_id: wordId,
            match_mode: 'custom_created',
            action: 'warning',
            warning: `Hash collision with custom word "${collision.norm_lemma}"`,
          });
          continue;
        }
        customCreated += 1;
        matchMode = 'custom_created';

        if (!dryRun && opId && !seenInBatch.has(wordId)) {
          const posDefs = JSON.stringify([
            {
              pos: item.custom_pos?.trim() || 'n.',
              zh: item.custom_meaning_zh?.trim() || raw,
              is_key: true,
            },
          ]);
          const cwEv = this.userRepo.buildEventEnvelope({
            clock,
            seq: nextSeq(),
            type: 'custom_word.upserted',
            entityType: 'custom_word',
            entityId: wordId,
            eventTime: nowMs,
            origin: 'agent',
            opId,
            payload: {
              word_id: wordId,
              word: raw,
              norm_lemma: res.normLemma,
              phonetic_us: item.custom_phonetic_us ?? null,
              phonetic_uk: item.custom_phonetic_uk ?? null,
              syllable_display: null,
              pos_defs_json: posDefs,
              source_ref: item.source_ref ?? null,
              origin: 'agent',
              license_tag: 'user-private',
              updated_at: nowMs,
              deleted_at: null,
            },
          });
          affectedEventIds.push(cwEv.event_id);
          affectedEntityIds.push(wordId);
          stmts.push(...this.userRepo.buildInsertSyncEventStmts(cwEv, nowMs));
          stmts.push({
            sql: `INSERT INTO custom_words (
              word_id, word, norm_lemma, phonetic_us, phonetic_uk, syllable_display,
              pos_defs_json, source_ref, origin, license_tag, hlc, updated_at, deleted_at
            ) VALUES (?,?,?,?,?,NULL,?,?, 'agent', 'user-private', ?,?,NULL)
            ON CONFLICT(word_id) DO UPDATE SET deleted_at = NULL, updated_at = excluded.updated_at, hlc = excluded.hlc;`,
            params: [
              wordId,
              raw,
              res.normLemma,
              item.custom_phonetic_us ?? null,
              item.custom_phonetic_uk ?? null,
              posDefs,
              item.source_ref ?? null,
              cwEv.hlc,
              nowMs,
            ],
          });
        }
      }

      const inBookAlready = existingBookItems.has(wordId) || seenInBatch.has(wordId);
      if (inBookAlready) {
        alreadyInBook += 1;
      } else {
        seenInBatch.add(wordId);
        if (!dryRun && opId) {
          const itemEv = this.userRepo.buildEventEnvelope({
            clock,
            seq: nextSeq(),
            type: 'wordbook.item_added',
            entityType: 'wordbook',
            entityId: `${wordbookId}::${wordId}`,
            eventTime: nowMs,
            origin: 'agent',
            opId,
            payload: {
              book_id: wordbookId,
              word_id: wordId,
              ord: nextOrd,
              added_at: nowMs,
              updated_at: nowMs,
              deleted_at: null,
            },
          });
          affectedEventIds.push(itemEv.event_id);
          affectedEntityIds.push(wordId);
          stmts.push(...this.userRepo.buildInsertSyncEventStmts(itemEv, nowMs));
          stmts.push({
            sql: `INSERT INTO wordbook_items (book_id, word_id, ord, added_at, hlc, updated_at, deleted_at)
                  VALUES (?,?,?,?,?,?,NULL)
                  ON CONFLICT(book_id, word_id) DO UPDATE SET deleted_at = NULL, hlc = excluded.hlc, updated_at = excluded.updated_at;`,
            params: [wordbookId, wordId, nextOrd, nowMs, itemEv.hlc, nowMs],
          });
          nextOrd += 1;

          // Ensure fsrs_cards row exists without overwriting existing learning progress
          const blankCard = createNewFsrsCard(wordId);
          stmts.push({
            sql: `INSERT OR IGNORE INTO fsrs_cards (
              word_id, state, due_at, stability, difficulty, reps, lapses, last_review_at,
              is_mastered, is_starred, is_leech, boost_until, due_override_event_id,
              last_hlc, last_event_id, updated_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?);`,
            params: [
              blankCard.word_id,
              blankCard.state,
              blankCard.due_at,
              blankCard.stability,
              blankCard.difficulty,
              blankCard.reps,
              blankCard.lapses,
              blankCard.last_review_at,
              blankCard.is_mastered,
              item.star ? 1 : 0,
              blankCard.is_leech,
              blankCard.boost_until,
              blankCard.due_override_event_id,
              itemEv.hlc,
              itemEv.event_id,
              nowMs,
            ],
          });

          if (item.star) {
            const starEv = this.userRepo.buildEventEnvelope({
              clock,
              seq: nextSeq(),
              type: 'card.starred',
              entityType: 'card',
              entityId: wordId,
              eventTime: nowMs,
              origin: 'agent',
              opId,
              payload: {},
            });
            affectedEventIds.push(starEv.event_id);
            stmts.push(...this.userRepo.buildInsertSyncEventStmts(starEv, nowMs));
            stmts.push({
              sql: `UPDATE fsrs_cards SET is_starred = 1, last_hlc = ?, last_event_id = ?, updated_at = ? WHERE word_id = ?;`,
              params: [starEv.hlc, starEv.event_id, nowMs, wordId],
            });
          }

          beforeItems.push({
            entity_type: 'wordbook_item',
            entity_id: `${wordbookId}::${wordId}`,
            word_id: wordId,
            existed: false,
          });
          afterItems.push({
            entity_type: 'wordbook_item',
            entity_id: `${wordbookId}::${wordId}`,
            word_id: wordId,
            added: true,
          });
        }
      }

      if (item.context_en?.trim()) {
        examplesAdded += 1;
        if (!dryRun && opId) {
          const ovId = generateUuidV7(nowMs);
          const payloadObj = {
            en_text: item.context_en.trim(),
            zh_text: item.context_zh?.trim() || item.custom_meaning_zh?.trim() || '阅读原句摘录',
            scene: item.source_ref?.trim() || 'reading_excerpt',
          };
          const ovEv = this.userRepo.buildEventEnvelope({
            clock,
            seq: nextSeq(),
            type: 'overlay.upserted',
            entityType: 'overlay',
            entityId: ovId,
            eventTime: nowMs,
            origin: 'agent',
            opId,
            payload: {
              id: ovId,
              word_id: wordId,
              kind: 'example',
              payload_json: JSON.stringify(payloadObj),
              origin: 'agent',
              batch_id: opId,
              license_tag: 'agent-generated',
              rank_priority: 85,
              updated_at: nowMs,
              deleted_at: null,
            },
          });
          affectedEventIds.push(ovEv.event_id);
          affectedEntityIds.push(ovId);
          stmts.push(...this.userRepo.buildInsertSyncEventStmts(ovEv, nowMs));
          stmts.push({
            sql: `INSERT INTO agent_word_overlays (
              id, word_id, kind, payload_json, origin, batch_id, license_tag, rank_priority, hlc, updated_at, deleted_at
            ) VALUES (?,?,?,?, 'agent', ?, 'agent-generated', 85, ?, ?, NULL);`,
            params: [ovId, wordId, 'example', JSON.stringify(payloadObj), opId, ovEv.hlc, nowMs],
          });
        }
      }

      const warnText =
        matchMode === 'custom_created' && !item.custom_meaning_zh?.trim()
          ? 'Custom word created without custom_meaning_zh'
          : undefined;
      if (warnText) warnings += 1;

      results.push({
        input_word: raw,
        resolved_word: resolvedWord,
        word_id: wordId,
        match_mode: matchMode,
        action: inBookAlready ? 'already_in_book' : dryRun ? 'would_add' : 'added',
        ...(warnText ? { warning: warnText } : {}),
      });
    }

    if (!dryRun && stmts.length > 0 && opId) {
      await this.userRepo.ensureDeviceRegistered();
      stmts.push(
        this.userRepo.buildInsertAuditStmt({
          opId,
          toolName: 'mora_add_words',
          deviceId: this.deviceId,
          reason: params.reason.trim(),
          summary: `Added ${seenInBatch.size} words into ${wordbookId} (custom: ${customCreated}, examples: ${examplesAdded})`,
          beforeSnapshot: { kind: 'add_words', wordbook_id: wordbookId, items: beforeItems },
          afterSnapshot: { kind: 'add_words', wordbook_id: wordbookId, items: afterItems },
          affectedEventIds,
          affectedEntityIds: [...new Set(affectedEntityIds)],
          createdAt: nowMs,
        }),
      );
      await this.userDb.atomicBatch(stmts);
      this.syncCoordinator.notifyWrite();
    }

    return {
      ok: true as const,
      dry_run: dryRun,
      op_id: opId,
      wordbook_id: wordbookId,
      summary: {
        total: params.items.length,
        builtin_matched: builtinMatched,
        lemmatized,
        custom_created: customCreated,
        custom_existing: customExisting,
        examples_added: examplesAdded,
        already_in_book: alreadyInBook,
        warnings,
      },
      results,
    };
  }
}
