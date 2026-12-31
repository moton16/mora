import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { GlobalWordId } from '@mora/core/domain';
import { z } from 'zod';
import { MoraBridgeError } from '../config/errors.ts';
import type { MoraBridgeRuntime } from '../runtime.ts';
import type { ArticleType } from '../services/article.service.ts';

const GLOBAL_WORD_ID_Z = z.string().regex(/^(b:[0-9]+|c:[0-9a-f]{12})$/) as z.ZodType<GlobalWordId>;

function okResult<T extends Record<string, unknown>>(payload: T, summaryText?: string) {
  return {
    content: [{ type: 'text' as const, text: summaryText ?? JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function errorResult(err: unknown) {
  const bridgeErr =
    err instanceof MoraBridgeError
      ? err
      : new MoraBridgeError('INTERNAL_ERROR', err instanceof Error ? err.message : String(err));
  const payload = bridgeErr.toToolErrorPayload();
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

async function runSafe<T extends Record<string, unknown>>(
  fn: () => Promise<T>,
  summarize?: (v: T) => string,
) {
  try {
    const res = await fn();
    return okResult(res, summarize ? summarize(res) : undefined);
  } catch (err) {
    return errorResult(err);
  }
}

export function createMoraMcpServer(runtime: MoraBridgeRuntime): McpServer {
  const server = new McpServer({
    name: 'mora-agent-bridge',
    version: '0.1.0-alpha.4',
  });

  // 1. mora_get_overview
  server.registerTool(
    'mora_get_overview',
    {
      description:
        '获取用户当前学习全局概览：今日新词闸门状态（绿/黄/红区及负荷比 ρ）、到期新鲜池与积压缓释池分布、总词数/已掌握/蚂蟥词计数、目标保留率档位及同步状态。',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        active_book_id: z.string().optional(),
        timezone: z.string().optional(),
      },
    },
    (args) => runSafe(() => runtime.diagnoseService.getOverview(args)),
  );

  // 2. mora_query_words
  server.registerTool(
    'mora_query_words',
    {
      description:
        '按学情条件分页检索用户词卡（蚂蟥词、高遗忘、逾期天数、指定词书、是否有 Agent 增强层、自定义超纲词等）。单次上限 100 条。',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        is_leech: z.boolean().optional(),
        min_lapses: z.number().int().min(0).optional(),
        max_stability: z.number().min(0).optional(),
        max_retrievability: z.number().min(0).max(1).optional(),
        min_overdue_days: z.number().int().min(0).optional(),
        states: z.array(z.number().int().min(0).max(3)).max(4).optional(),
        is_mastered: z.boolean().optional(),
        is_starred: z.boolean().optional(),
        source: z.enum(['all', 'builtin', 'custom']).optional(),
        book_id: z.string().optional(),
        has_agent_overlay: z.boolean().optional(),
        keyword: z.string().max(64).optional(),
        sort_by: z
          .enum([
            'lapses_desc',
            'overdue_desc',
            'stability_asc',
            'retrievability_asc',
            'updated_desc',
          ])
          .optional(),
        limit: z.number().int().min(1).max(100).optional(),
        cursor: z.string().optional(),
      },
    },
    (args) => runSafe(() => runtime.diagnoseService.queryWords(args)),
  );

  // 3. mora_forecast_load
  server.registerTool(
    'mora_forecast_load',
    {
      description:
        '预测未来 1~30 天（默认 14 天）每日到期复习量、预计积压消解趋势、新词闸门区位与预计学习耗时。',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        days: z.number().int().min(1).max(30).optional(),
        include_new_cards: z.boolean().optional(),
        timezone: z.string().optional(),
      },
    },
    (args) => runSafe(() => runtime.diagnoseService.forecastLoad(args)),
  );

  // 4. mora_simulate_fsrs
  server.registerTool(
    'mora_simulate_fsrs',
    {
      description:
        '只读 FSRS-6 参数 what-if 仿真，对比 1~4 组参数在未来 horizon_days 内的复习量、积压与遗忘率。',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        horizon_days: z.number().int().min(7).max(180).optional(),
        simulated_break_days: z.number().int().min(0).max(30).optional(),
        scenarios: z
          .array(
            z.object({
              label: z.string().max(32),
              desired_retention: z.number().min(0.75).max(0.95).optional(),
              daily_new_goal: z.number().int().min(0).max(200).optional(),
              daily_review_cap: z.number().int().min(10).max(500).optional(),
              weekend_light_mode: z.boolean().optional(),
            }),
          )
          .min(1)
          .max(4),
      },
    },
    (args) => runSafe(() => runtime.diagnoseService.simulateFsrs(args)),
  );

  // 5. mora_lookup_word
  server.registerTool(
    'mora_lookup_word',
    {
      description:
        '查询单个英文单词或短语的完整联合视图（内置 words.db + 自定义词条 + Agent 增强层 + 助记 + FSRS 学情），支持三级词形还原。',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        query: z.string().min(1).max(100),
        include_relations: z.boolean().optional(),
        include_examples: z.boolean().optional(),
      },
    },
    (args) => runSafe(() => runtime.wordsService.lookupWord(args)),
  );

  // 6. mora_add_words
  server.registerTool(
    'mora_add_words',
    {
      description:
        '批量将生词及阅读原句推入 Mora 指定生词本，未命中内置库时自动写入 custom_words。单次上限 100 条，支持 dry_run。',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        target_wordbook_id: z.string().optional(),
        target_wordbook_name: z.string().max(64).optional(),
        dry_run: z.boolean().optional(),
        reason: z.string().min(4).max(200),
        items: z
          .array(
            z.object({
              word: z.string().min(1).max(100),
              context_en: z.string().max(500).optional(),
              context_zh: z.string().max(500).optional(),
              source_ref: z.string().max(200).optional(),
              custom_meaning_zh: z.string().max(300).optional(),
              custom_pos: z.string().max(32).optional(),
              custom_phonetic_us: z.string().max(64).optional(),
              custom_phonetic_uk: z.string().max(64).optional(),
              star: z.boolean().optional(),
            }),
          )
          .min(1)
          .max(100),
      },
    },
    (args) => runSafe(() => runtime.wordsService.addWords(args)),
  );

  // 7. mora_batch_enrich_words
  server.registerTool(
    'mora_batch_enrich_words',
    {
      description:
        '批量向指定词条追加或更新 Agent 增强层（example / root_chain / confusion / derive / colloc / syllable），单次上限 50 词。',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        batch_id: z.string().max(64).optional(),
        replace_existing_agent_kind: z.boolean().optional(),
        dry_run: z.boolean().optional(),
        reason: z.string().min(4).max(200),
        entries: z
          .array(
            z.object({
              word_id: GLOBAL_WORD_ID_Z,
              kind: z.enum(['example', 'root_chain', 'confusion', 'derive', 'colloc', 'syllable']),
              rank_priority: z.number().int().min(0).max(100).optional(),
              payload: z.record(z.string(), z.unknown()),
            }),
          )
          .min(1)
          .max(50),
      },
    },
    (args) => runSafe(() => runtime.enrichService.batchEnrichWords(args)),
  );

  // 8. mora_append_agent_note
  server.registerTool(
    'mora_append_agent_note',
    {
      description:
        '为指定词条写入或追加 origin="agent" 的 Markdown 助记笔记，物理隔离严禁覆盖 origin="user" 笔记。',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        conflict_policy: z.enum(['append_block', 'replace_agent_only']).optional(),
        dry_run: z.boolean().optional(),
        reason: z.string().min(4).max(200),
        items: z
          .array(
            z.object({
              word_id: GLOBAL_WORD_ID_Z,
              content_md: z.string().min(1).max(8192),
              heading: z.string().max(80).optional(),
            }),
          )
          .min(1)
          .max(50),
      },
    },
    (args) => runSafe(() => runtime.enrichService.appendAgentNote(args)),
  );

  // 9. mora_create_article
  server.registerTool(
    'mora_create_article',
    {
      description:
        '创建巩固短文、对话、易混词指南或专项测验，正文使用 [surface](mora://w/<word_id>) 标注目标词。',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        title: z.string().min(2).max(120),
        article_type: z.enum(['story', 'dialogue', 'confusion_guide', 'quiz']),
        content_md: z.string().min(20).max(65536),
        target_word_ids: z.array(GLOBAL_WORD_ID_Z).min(1).max(60),
        dry_run: z.boolean().optional(),
        reason: z.string().min(4).max(200),
      },
    },
    (args) => runSafe(() => runtime.articleService.createArticle(args)),
  );

  // 10. mora_list_articles
  server.registerTool(
    'mora_list_articles',
    {
      description: '分页查询 Mora 内的 Agent 巩固短文/测验列表；传 include_content=true 读取全文。',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        article_type: z.enum(['story', 'dialogue', 'confusion_guide', 'quiz']).optional(),
        is_read: z.boolean().optional(),
        include_content: z.boolean().optional(),
        limit: z.number().int().min(1).max(50).optional(),
        cursor: z.string().optional(),
      },
    },
    (args) => runSafe(() => runtime.articleService.listArticles(args)),
  );

  // 11. mora_update_article
  server.registerTool(
    'mora_update_article',
    {
      description: '更新指定 Agent 短文的标题、正文、已读状态或软删除。写入审计日志支持撤回。',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        article_id: z.string().min(1),
        title: z.string().min(2).max(120).optional(),
        content_md: z.string().min(20).max(65536).optional(),
        target_word_ids: z.array(GLOBAL_WORD_ID_Z).max(60).optional(),
        is_read: z.boolean().optional(),
        deleted: z.boolean().optional(),
        dry_run: z.boolean().optional(),
        reason: z.string().min(4).max(200),
      },
    },
    (args) => runSafe(() => runtime.articleService.updateArticle(args)),
  );

  // 12. mora_batch_set_mastery
  server.registerTool(
    'mora_batch_set_mastery',
    {
      description:
        '批量标熟或取消标熟，不删除历史 review_logs。单次上限 200 词，支持跨端部分撤回。',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        word_ids: z.array(GLOBAL_WORD_ID_Z).min(1).max(200),
        mastered: z.boolean(),
        dry_run: z.boolean().optional(),
        reason: z.string().min(4).max(200),
      },
    },
    (args) => runSafe(() => runtime.scheduleService.batchSetMastery(args)),
  );

  // 13. mora_update_quota_settings
  server.registerTool(
    'mora_update_quota_settings',
    {
      description:
        '调整每日新词目标、每日复习上限、目标保留率档位（easy/balanced/sprint）与周末轻松日开关。',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        daily_new_goal: z.number().int().min(0).max(200).optional(),
        daily_review_cap: z.number().int().min(20).max(500).optional(),
        desired_retention_preset: z.enum(['easy', 'balanced', 'sprint']).optional(),
        weekend_light_mode: z.boolean().optional(),
        weekend_cap_ratio: z.number().min(0.3).max(1.0).optional(),
        dry_run: z.boolean().optional(),
        reason: z.string().min(4).max(200),
      },
    },
    (args) => runSafe(() => runtime.scheduleService.updateQuotaSettings(args)),
  );

  // 14. mora_schedule_break
  server.registerTool(
    'mora_schedule_break',
    {
      description:
        '提前假期分摊（Schedule a Break）：仅调整排期 due_at，绝不篡改 FSRS S/D/last_review_at。建议先 dry_run=true。',
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        spread_days_before: z.number().int().min(0).max(14).optional(),
        spread_days_after: z.number().int().min(0).max(14).optional(),
        max_affected_words: z.number().int().min(1).max(500).optional(),
        dry_run: z.boolean().optional(),
        reason: z.string().min(4).max(200),
      },
    },
    (args) => runSafe(() => runtime.scheduleService.scheduleBreak(args)),
  );

  // 15. mora_flatten_backlog
  server.registerTool(
    'mora_flatten_backlog',
    {
      description:
        '极端断更摊平（Flatten）：按目标日上限把逾期词铺排到未来 max_days 天，绝不篡改 FSRS S/D/last_review_at。',
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        target_daily_cap: z.number().int().min(20).max(300),
        max_days: z.number().int().min(3).max(60).optional(),
        strategy: z.enum(['utility_aging_buckets', 'even_spread']).optional(),
        min_overdue_days: z.number().int().min(2).max(365).optional(),
        max_affected_words: z.number().int().min(1).max(500).optional(),
        dry_run: z.boolean().optional(),
        reason: z.string().min(4).max(200),
      },
    },
    (args) => runSafe(() => runtime.scheduleService.flattenBacklog(args)),
  );

  // 16. mora_fit_fsrs_weights
  server.registerTool(
    'mora_fit_fsrs_weights',
    {
      description:
        '基于本地 review_logs 执行 FSRS-6 21 维权重拟合（硬门槛 >=500 条日志 + 80/20 时序验证集防过拟合门禁）。',
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
      inputSchema: {
        exclude_hint_reviews: z.boolean().optional(),
        min_improvement_delta: z.number().min(0).max(0.1).optional(),
        dry_run: z.boolean().optional(),
        reason: z.string().min(4).max(200),
      },
    },
    (args) => runSafe(() => runtime.scheduleService.fitFsrsWeights(args)),
  );

  // 17. mora_list_audit_logs
  server.registerTool(
    'mora_list_audit_logs',
    {
      description: '分页查询 agent_audit_logs，查看近期 Agent 操作摘要、影响词数与撤回状态。',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        revert_status: z.enum(['all', 'active', 'partial', 'full']).optional(),
        tool_name: z.string().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        cursor: z.string().optional(),
      },
    },
    (args) => runSafe(() => runtime.auditService.listAuditLogs(args)),
  );

  // 18. mora_revert_operation
  server.registerTool(
    'mora_revert_operation',
    {
      description:
        '按 op_id 一键撤回指定 Agent 操作，默认 skip_if_user_modified=true 保护用户新刷或手改词条。',
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        op_id: z.string().min(8).max(64),
        skip_if_user_modified: z.boolean().optional(),
        dry_run: z.boolean().optional(),
        reason: z.string().max(200).optional(),
      },
    },
    (args) => runSafe(() => runtime.auditService.revertOperation(args)),
  );

  // 19. mora_get_sync_status
  server.registerTool(
    'mora_get_sync_status',
    {
      description:
        '读取当前坚果云 WebDAV 同步状态、待上传 Outbox 条数、30 分钟请求窗口计数与熔断器状态。',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {},
    },
    () =>
      runSafe(async () => ({ ok: true as const, sync: await runtime.syncCoordinator.getStatus() })),
  );

  // 20. mora_sync_now
  server.registerTool(
    'mora_sync_now',
    {
      description:
        '显式触发一次与坚果云 WebDAV 的增量拉取/合并推送（受 .sync.lock 与熔断限流预算保护）。',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      inputSchema: {
        direction: z.enum(['both', 'pull', 'push']).optional(),
      },
    },
    (args) =>
      runSafe(async () => {
        const res = await runtime.syncCoordinator.syncNow(args.direction ?? 'both', true);
        return {
          ok: res.ok,
          deferred: res.deferred,
          deferred_reason: res.deferred_reason,
          pulled_events: res.pulled_events,
          pushed_events: res.pushed_events,
          http_requests_used: res.http_requests_used,
          sync: res.status,
        };
      }),
  );

  // ==================== 6 MCP Resources (spec B2 §2.8) ====================

  server.registerResource(
    'stats_today',
    'mora://stats/today',
    { mimeType: 'application/json', description: 'Today learning overview snapshot' },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(await runtime.diagnoseService.getOverview(), null, 2),
        },
      ],
    }),
  );

  server.registerResource(
    'stats_forecast_14d',
    'mora://stats/forecast/14d',
    { mimeType: 'application/json', description: '14-day review load forecast' },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(await runtime.diagnoseService.forecastLoad({ days: 14 }), null, 2),
        },
      ],
    }),
  );

  server.registerResource(
    'wordbooks',
    'mora://wordbooks',
    { mimeType: 'application/json', description: 'All wordbooks and custom lists' },
    async (uri) => {
      const books = await runtime.dbs.userDb.query<Record<string, unknown>>(
        `SELECT w.*, COUNT(wi.word_id) AS word_count
         FROM wordbooks w
         LEFT JOIN wordbook_items wi ON wi.book_id = w.id AND wi.deleted_at IS NULL
         WHERE w.deleted_at IS NULL
         GROUP BY w.id
         ORDER BY w.updated_at DESC;`,
      );
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify({ ok: true, wordbooks: books }, null, 2),
          },
        ],
      };
    },
  );

  server.registerResource(
    'audit_recent',
    'mora://audit/recent',
    { mimeType: 'application/json', description: 'Recent 20 agent_audit_logs entries' },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(await runtime.auditService.listAuditLogs({ limit: 20 }), null, 2),
        },
      ],
    }),
  );

  server.registerResource(
    'word_detail',
    new ResourceTemplate('mora://words/{word}', { list: undefined }),
    {
      mimeType: 'application/json',
      description: 'Joint dictionary + FSRS + overlay view for a word',
    },
    async (uri, variables) => {
      const word = String(variables.word ?? '');
      const view = await runtime.wordsService.lookupWord({ query: decodeURIComponent(word) });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(view, null, 2),
          },
        ],
      };
    },
  );

  server.registerResource(
    'article_markdown',
    new ResourceTemplate('mora://articles/{id}', {
      list: async () => {
        const list = await runtime.articleService.listArticles({ limit: 50 });
        return {
          resources: list.items.map(
            (a: { id: string; title: string; article_type: ArticleType }) => ({
              uri: `mora://articles/${a.id}`,
              name: a.title,
              mimeType: 'text/markdown',
            }),
          ),
        };
      },
    }),
    {
      mimeType: 'text/markdown',
      description: 'Consolidation article Markdown with YAML frontmatter',
    },
    async (uri, variables) => {
      const id = String(variables.id ?? '');
      const art = await runtime.articleService.getArticleById(decodeURIComponent(id));
      const md = [
        '---',
        `id: ${JSON.stringify(art.id)}`,
        `title: ${JSON.stringify(art.title)}`,
        `article_type: ${JSON.stringify(art.article_type)}`,
        `is_read: ${art.is_read}`,
        '---',
        '',
        art.content_md,
        '',
      ].join('\n');
      return {
        contents: [{ uri: uri.href, mimeType: 'text/markdown', text: md }],
      };
    },
  );

  return server;
}
