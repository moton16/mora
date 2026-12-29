import type { SqlStatement } from '@mora/core/db';
import { type DeviceId, type GlobalWordId, isGlobalWordId } from '@mora/core/domain';
import { generateUuidV7 } from '@mora/core/sync';
import { BRIDGE_LIMITS, MoraBridgeError } from '../config/errors.ts';
import type { NodeSqliteExecutor } from '../db/nodeSqliteExecutor.ts';
import type { UserRepo } from '../db/userRepo.ts';
import type { SyncCoordinator } from '../sync/coordinator.ts';

export type ArticleType = 'story' | 'dialogue' | 'confusion_guide' | 'quiz';

const MORA_WORD_LINK_RE = /(?<!\\)\[([^\]\n]+)\]\(mora:\/\/w\/((?:b:[0-9]+|c:[0-9a-f]{12}))\)/g;
const MORA_QUIZ_BLOCK_RE = /```mora-quiz\s*\n([\s\S]*?)\n```/g;

export function extractAnnotatedWordLinks(
  contentMd: string,
): Array<{ surface: string; wordId: GlobalWordId }> {
  const out: Array<{ surface: string; wordId: GlobalWordId }> = [];
  for (const match of contentMd.matchAll(MORA_WORD_LINK_RE)) {
    const surface = match[1];
    const wordId = match[2];
    if (surface && wordId && isGlobalWordId(wordId)) {
      out.push({ surface, wordId });
    }
  }
  return out;
}

export function countQuizItems(contentMd: string): number {
  let count = 0;
  for (const match of contentMd.matchAll(MORA_QUIZ_BLOCK_RE)) {
    try {
      const parsed = JSON.parse(match[1] ?? '[]');
      if (Array.isArray(parsed)) count += parsed.length;
    } catch {
      throw new MoraBridgeError('INVALID_INPUT', 'Invalid JSON inside ```mora-quiz fenced block');
    }
  }
  return count;
}

export class ArticleService {
  private readonly userDb: NodeSqliteExecutor;
  private readonly userRepo: UserRepo;
  private readonly deviceId: DeviceId;
  private readonly syncCoordinator: SyncCoordinator;

  constructor(deps: {
    userDb: NodeSqliteExecutor;
    userRepo: UserRepo;
    deviceId: DeviceId;
    syncCoordinator: SyncCoordinator;
  }) {
    this.userDb = deps.userDb;
    this.userRepo = deps.userRepo;
    this.deviceId = deps.deviceId;
    this.syncCoordinator = deps.syncCoordinator;
  }

  async createArticle(params: {
    title: string;
    article_type: ArticleType;
    content_md: string;
    target_word_ids: GlobalWordId[];
    dry_run?: boolean;
    reason: string;
  }) {
    if (!params.reason || params.reason.trim().length < BRIDGE_LIMITS.MIN_REASON_LEN) {
      throw new MoraBridgeError(
        'INVALID_INPUT',
        `reason must be at least ${BRIDGE_LIMITS.MIN_REASON_LEN} characters`,
      );
    }
    if (Buffer.byteLength(params.content_md, 'utf8') > BRIDGE_LIMITS.MAX_ARTICLE_BYTES) {
      throw new MoraBridgeError(
        'INVALID_INPUT',
        `content_md exceeds ${BRIDGE_LIMITS.MAX_ARTICLE_BYTES} bytes limit`,
      );
    }

    const links = extractAnnotatedWordLinks(params.content_md);
    const annotatedSet = new Set(links.map((l) => l.wordId));
    const unmatchedTargets = params.target_word_ids.filter((id) => !annotatedSet.has(id));
    const quizCount = countQuizItems(params.content_md);

    const dryRun = Boolean(params.dry_run);
    const nowMs = Date.now();
    const articleId = generateUuidV7(nowMs);
    const opId = dryRun ? null : generateUuidV7(nowMs);

    if (!dryRun && opId) {
      await this.userRepo.ensureDeviceRegistered();
      const { clock, nextSeq } = await this.userRepo.createClockAndSeq();
      const targetJson = JSON.stringify(params.target_word_ids);
      const ev = this.userRepo.buildEventEnvelope({
        clock,
        seq: nextSeq(),
        type: 'article.upserted',
        entityType: 'article',
        entityId: articleId,
        eventTime: nowMs,
        origin: 'agent',
        opId,
        batchId: opId,
        payload: {
          id: articleId,
          title: params.title.trim(),
          article_type: params.article_type,
          content_md: params.content_md,
          target_word_ids_json: targetJson,
          is_read: 0,
          origin: 'agent',
          batch_id: opId,
          created_at: nowMs,
          updated_at: nowMs,
          deleted_at: null,
        },
      });

      const stmts: SqlStatement[] = [
        ...this.userRepo.buildInsertSyncEventStmts(ev, nowMs),
        {
          sql: `INSERT INTO agent_articles (
            id, title, article_type, content_md, target_word_ids_json, is_read,
            origin, batch_id, hlc, read_hlc, created_at, updated_at, deleted_at
          ) VALUES (?,?,?,?,?,0,'agent',?,?, '', ?,?,NULL);`,
          params: [
            articleId,
            params.title.trim(),
            params.article_type,
            params.content_md,
            targetJson,
            opId,
            ev.hlc,
            nowMs,
            nowMs,
          ],
        },
        this.userRepo.buildInsertAuditStmt({
          opId,
          toolName: 'mora_create_article',
          deviceId: this.deviceId,
          reason: params.reason.trim(),
          summary: `Created ${params.article_type} article "${params.title.trim()}" (${params.target_word_ids.length} target words)`,
          beforeSnapshot: { kind: 'article', article_id: articleId, prev_row: null },
          afterSnapshot: { kind: 'article', article_id: articleId, title: params.title.trim() },
          affectedEventIds: [ev.event_id],
          affectedEntityIds: [articleId],
          createdAt: nowMs,
        }),
      ];

      await this.userDb.atomicBatch(stmts);
      this.syncCoordinator.notifyWrite();
    }

    return {
      ok: true as const,
      dry_run: dryRun,
      op_id: opId,
      article_id: articleId,
      annotated_count: links.length,
      unmatched_target_ids: unmatchedTargets,
      quiz_item_count: quizCount,
    };
  }

  async listArticles(
    params: {
      article_type?: ArticleType;
      is_read?: boolean;
      include_content?: boolean;
      limit?: number;
      cursor?: string;
    } = {},
  ) {
    const limit = Math.min(50, Math.max(1, params.limit ?? 20));
    const offset = params.cursor ? Math.max(0, Number.parseInt(params.cursor, 10) || 0) : 0;
    const includeContent = Boolean(params.include_content);

    const conditions = ['deleted_at IS NULL'];
    const sqlParams: (string | number)[] = [];
    if (params.article_type) {
      conditions.push('article_type = ?');
      sqlParams.push(params.article_type);
    }
    if (params.is_read !== undefined) {
      conditions.push('is_read = ?');
      sqlParams.push(params.is_read ? 1 : 0);
    }

    const rows = await this.userDb.query<{
      id: string;
      title: string;
      article_type: ArticleType;
      content_md: string;
      target_word_ids_json: string;
      is_read: number;
      created_at: number;
      updated_at: number;
    }>(
      `SELECT id, title, article_type, content_md, target_word_ids_json, is_read, created_at, updated_at
       FROM agent_articles
       WHERE ${conditions.join(' AND ')}
       ORDER BY created_at DESC, id DESC
       LIMIT ? OFFSET ?;`,
      [...sqlParams, limit + 1, offset],
    );

    const hasMore = rows.length > limit;
    const slice = rows.slice(0, limit);
    return {
      ok: true as const,
      next_cursor: hasMore ? String(offset + limit) : null,
      items: slice.map((r) => ({
        id: r.id,
        title: r.title,
        article_type: r.article_type,
        target_word_ids: JSON.parse(r.target_word_ids_json) as string[],
        ...(includeContent ? { content_md: r.content_md } : {}),
        is_read: r.is_read === 1,
        created_at: r.created_at,
        updated_at: r.updated_at,
      })),
    };
  }

  async getArticleById(articleId: string) {
    const row = await this.userDb.queryOne<{
      id: string;
      title: string;
      article_type: ArticleType;
      content_md: string;
      target_word_ids_json: string;
      is_read: number;
      created_at: number;
      updated_at: number;
    }>(
      `SELECT id, title, article_type, content_md, target_word_ids_json, is_read, created_at, updated_at
       FROM agent_articles WHERE id = ? AND deleted_at IS NULL;`,
      [articleId],
    );
    if (!row) {
      throw new MoraBridgeError('NOT_FOUND', `Article not found: ${articleId}`);
    }
    return {
      ...row,
      target_word_ids: JSON.parse(row.target_word_ids_json) as string[],
      is_read: row.is_read === 1,
    };
  }

  async updateArticle(params: {
    article_id: string;
    title?: string;
    content_md?: string;
    target_word_ids?: GlobalWordId[];
    is_read?: boolean;
    deleted?: boolean;
    dry_run?: boolean;
    reason: string;
  }) {
    if (!params.reason || params.reason.trim().length < BRIDGE_LIMITS.MIN_REASON_LEN) {
      throw new MoraBridgeError(
        'INVALID_INPUT',
        `reason must be at least ${BRIDGE_LIMITS.MIN_REASON_LEN} characters`,
      );
    }
    const existing = await this.userDb.queryOne<{
      id: string;
      title: string;
      article_type: ArticleType;
      content_md: string;
      target_word_ids_json: string;
      is_read: 0 | 1;
      origin: 'ai' | 'agent';
      batch_id: string | null;
      hlc: string;
      read_hlc: string;
      created_at: number;
      updated_at: number;
      deleted_at: number | null;
    }>(`SELECT * FROM agent_articles WHERE id = ? AND deleted_at IS NULL;`, [params.article_id]);

    if (!existing) {
      throw new MoraBridgeError('NOT_FOUND', `Article not found: ${params.article_id}`);
    }
    if (
      params.content_md &&
      Buffer.byteLength(params.content_md, 'utf8') > BRIDGE_LIMITS.MAX_ARTICLE_BYTES
    ) {
      throw new MoraBridgeError(
        'INVALID_INPUT',
        `content_md exceeds ${BRIDGE_LIMITS.MAX_ARTICLE_BYTES} bytes limit`,
      );
    }
    if (params.content_md) {
      countQuizItems(params.content_md);
    }

    const dryRun = Boolean(params.dry_run);
    const nowMs = Date.now();
    const opId = dryRun ? null : generateUuidV7(nowMs);

    if (!dryRun && opId) {
      await this.userRepo.ensureDeviceRegistered();
      const { clock, nextSeq } = await this.userRepo.createClockAndSeq();
      const stmts: SqlStatement[] = [];
      const affectedEventIds: string[] = [];

      if (params.deleted) {
        const delEv = this.userRepo.buildEventEnvelope({
          clock,
          seq: nextSeq(),
          type: 'article.deleted',
          entityType: 'article',
          entityId: existing.id,
          eventTime: nowMs,
          origin: 'agent',
          opId,
          payload: { id: existing.id, deleted_at: nowMs },
        });
        affectedEventIds.push(delEv.event_id);
        stmts.push(...this.userRepo.buildInsertSyncEventStmts(delEv, nowMs));
        stmts.push({
          sql: `UPDATE agent_articles SET deleted_at = ?, updated_at = ?, hlc = ? WHERE id = ?;`,
          params: [nowMs, nowMs, delEv.hlc, existing.id],
        });
      } else {
        const hasContentUpdate =
          params.title !== undefined ||
          params.content_md !== undefined ||
          params.target_word_ids !== undefined;

        if (hasContentUpdate) {
          const nextTitle = params.title?.trim() ?? existing.title;
          const nextContent = params.content_md ?? existing.content_md;
          const nextTargets = params.target_word_ids
            ? JSON.stringify(params.target_word_ids)
            : existing.target_word_ids_json;
          const upEv = this.userRepo.buildEventEnvelope({
            clock,
            seq: nextSeq(),
            type: 'article.upserted',
            entityType: 'article',
            entityId: existing.id,
            eventTime: nowMs,
            origin: 'agent',
            opId,
            payload: {
              id: existing.id,
              title: nextTitle,
              article_type: existing.article_type,
              content_md: nextContent,
              target_word_ids_json: nextTargets,
              is_read: params.is_read !== undefined ? (params.is_read ? 1 : 0) : existing.is_read,
              origin: existing.origin,
              batch_id: existing.batch_id,
              created_at: existing.created_at,
              updated_at: nowMs,
              deleted_at: null,
            },
          });
          affectedEventIds.push(upEv.event_id);
          stmts.push(...this.userRepo.buildInsertSyncEventStmts(upEv, nowMs));
          stmts.push({
            sql: `UPDATE agent_articles
                  SET title = ?, content_md = ?, target_word_ids_json = ?, hlc = ?, updated_at = ?
                  WHERE id = ?;`,
            params: [nextTitle, nextContent, nextTargets, upEv.hlc, nowMs, existing.id],
          });
        }

        if (params.is_read !== undefined) {
          const isReadNum: 0 | 1 = params.is_read ? 1 : 0;
          const readEv = this.userRepo.buildEventEnvelope({
            clock,
            seq: nextSeq(),
            type: 'article.read_changed',
            entityType: 'article',
            entityId: existing.id,
            eventTime: nowMs,
            origin: 'user',
            opId,
            payload: { id: existing.id, is_read: isReadNum },
          });
          affectedEventIds.push(readEv.event_id);
          stmts.push(...this.userRepo.buildInsertSyncEventStmts(readEv, nowMs));
          stmts.push({
            sql: `UPDATE agent_articles SET is_read = ?, read_hlc = ?, updated_at = ? WHERE id = ?;`,
            params: [isReadNum, readEv.hlc, nowMs, existing.id],
          });
        }
      }

      if (stmts.length > 0) {
        stmts.push(
          this.userRepo.buildInsertAuditStmt({
            opId,
            toolName: 'mora_update_article',
            deviceId: this.deviceId,
            reason: params.reason.trim(),
            summary: params.deleted
              ? `Deleted article ${existing.id}`
              : `Updated article ${existing.id}`,
            beforeSnapshot: { kind: 'article', article_id: existing.id, prev_row: existing },
            afterSnapshot: {
              kind: 'article',
              article_id: existing.id,
              deleted: Boolean(params.deleted),
              is_read: params.is_read ?? existing.is_read === 1,
            },
            affectedEventIds,
            affectedEntityIds: [existing.id],
            createdAt: nowMs,
          }),
        );
        await this.userDb.atomicBatch(stmts);
        this.syncCoordinator.notifyWrite();
      }
    }

    return {
      ok: true as const,
      dry_run: dryRun,
      op_id: opId,
      article_id: existing.id,
      updated_at: nowMs,
    };
  }
}
