#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type GlobalWordId, isGlobalWordId } from '@mora/core/domain';
import type { RetentionPreset } from '@mora/core/fsrs';
import type { OverlayKind } from '@mora/core/sync';
import { loadOrInitBridgeConfig, type SyncMode } from '../config/bridge-config.ts';
import { CLI_EXIT_CODE, MoraBridgeError } from '../config/errors.ts';
import { ensureDataLayout, resolveDataDir, resolveDataDirWithSource } from '../config/paths.ts';
import { exportAnkiApkg, importAnkiApkg } from '../export/anki-apkg.ts';
import { exportAnkiCsv, importAnkiCsv } from '../export/anki-csv.ts';
import { exportObsidianVault } from '../export/obsidian.ts';
import { runMcpServer } from '../mcp/index.ts';
import { MoraBridgeRuntime } from '../runtime.ts';
import type { ArticleType } from '../services/article.service.ts';
import { exportMoraTutorSkill, MORA_TUTOR_SKILL_CONTENT } from '../skill/moraTutorSkill.ts';

interface ParsedCli {
  positionals: string[];
  flags: Map<string, string | boolean>;
}

function parseArgv(argv: string[]): ParsedCli {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();
  const booleanFlags = new Set([
    'json',
    'dry-run',
    'no-sync',
    'quiet',
    'stdin',
    'allow-system-drive',
    'no-relations',
    'no-examples',
    'unread',
    'undo',
    'exclude-hints',
    'force-all',
    'status',
    'recreate-deleted',
    'force',
    'preserve-progress',
    'stdio',
    'http',
    'stdout',
    'help',
    'h',
  ]);

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === undefined) continue;
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx > 2) {
        flags.set(token.slice(2, eqIdx), token.slice(eqIdx + 1));
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (!booleanFlags.has(key) && next !== undefined && !next.startsWith('--')) {
          flags.set(key, next);
          i += 1;
        } else {
          flags.set(key, true);
        }
      }
    } else if (token === '-h') {
      flags.set('help', true);
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function strFlag(flags: Map<string, string | boolean>, key: string): string | undefined {
  const v = flags.get(key);
  return typeof v === 'string' ? v : undefined;
}

function boolFlag(flags: Map<string, string | boolean>, key: string): boolean {
  return flags.get(key) === true || flags.get(key) === 'true';
}

function intFlag(flags: Map<string, string | boolean>, key: string): number | undefined {
  const raw = strFlag(flags, key);
  if (raw === undefined) return undefined;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) {
    throw new MoraBridgeError('INVALID_INPUT', `Invalid integer for --${key}: ${raw}`);
  }
  return n;
}

function numFlag(flags: Map<string, string | boolean>, key: string): number | undefined {
  const raw = strFlag(flags, key);
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new MoraBridgeError('INVALID_INPUT', `Invalid number for --${key}: ${raw}`);
  }
  return n;
}

function readStdinText(): string {
  return fs.readFileSync(0, 'utf8');
}

function printOutput(data: unknown, asJson: boolean, quiet: boolean): void {
  if (quiet && !asJson) return;
  if (asJson || typeof data !== 'string') {
    process.stdout.write(`${JSON.stringify(data, null, asJson ? 0 : 2)}\n`);
  } else {
    process.stdout.write(`${data}\n`);
  }
}

const HELP_TEXT = `Mora Headless CLI (mora)

Usage:
  mora status [--json]
  mora diagnose leech [--limit 30]
  mora diagnose forecast [--days 14]
  mora diagnose simulate --dr 0.85 --cap 80 --days 30
  mora lookup <word> [--no-relations]
  mora add [words...] [--book <id>] [--context-en <s>] [--stdin] [--format lines|json|jsonl]
  mora enrich (--stdin | --file <path>)
  mora note add <word_or_id> (--text <md> | --stdin) [--heading <h>]
  mora article create --type <story|dialogue|confusion_guide|quiz> --title <t> --targets <ids> (--file <p> | --stdin)
  mora article list [--unread] [--type <t>]
  mora article read <id>
  mora schedule master (<word_ids...> | --stdin) [--undo]
  mora schedule quota [--new N] [--cap N] [--preset easy|balanced|sprint] [--weekend-light on|off]
  mora schedule break --start YYYY-MM-DD --end YYYY-MM-DD [--before 5] [--after 5]
  mora schedule flatten --cap N [--max-days 21] [--strategy utility_aging_buckets|even_spread]
  mora schedule fit-fsrs [--exclude-hints]
  mora audit [--status active|partial|full] [--limit 20]
  mora revert <op_id> [--force-all]
  mora sync [pull|push|both] [--status]
  mora export obsidian --vault <path> [--vault-sub "Mora Archive"] [--scope learned|all-active|all-dict] [--recreate-deleted] [--force]
  mora export anki --out <file.apkg> [--format modern|legacy] [--deck <name>] [--book <id>]
  mora export csv --out <file.csv> [--deck <name>] [--book <id>]
  mora import anki <file.apkg> [--book <id>] [--preserve-progress]
  mora import csv <file.csv> [--book <id>]
  mora config init --data-dir <D:\\MoraData> [--obsidian-dir <path>] [--sync-mode on-write]
  mora config show
  mora skill show
  mora skill export [<path>] [--stdout]
  mora mcp [--stdio | --http --port 38417]
`;

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  const { positionals, flags } = parseArgv(argv);
  const asJson = boolFlag(flags, 'json');
  const dryRun = boolFlag(flags, 'dry-run');
  const noSync = boolFlag(flags, 'no-sync');
  const quiet = boolFlag(flags, 'quiet');
  const explicitDataDir = strFlag(flags, 'data-dir');
  const allowSystemDrive = boolFlag(flags, 'allow-system-drive');
  const reason = strFlag(flags, 'reason') ?? 'mora CLI invocation';

  const cmd = positionals[0];
  const sub = positionals[1];

  if (!cmd || boolFlag(flags, 'help')) {
    process.stdout.write(HELP_TEXT);
    return CLI_EXIT_CODE.OK;
  }

  if (cmd === 'mcp') {
    await runMcpServer(argv.slice(1));
    return CLI_EXIT_CODE.OK;
  }

  if (cmd === 'skill') {
    if (sub === 'show' || (sub === 'export' && (boolFlag(flags, 'stdout') || !positionals[2]))) {
      process.stdout.write(MORA_TUTOR_SKILL_CONTENT);
      return CLI_EXIT_CODE.OK;
    }
    if (sub === 'export' && positionals[2]) {
      const res = exportMoraTutorSkill(positionals[2]);
      printOutput(res, asJson, quiet);
      return CLI_EXIT_CODE.OK;
    }
    throw new MoraBridgeError(
      'INVALID_INPUT',
      `Usage: mora skill show | mora skill export [<path>] [--stdout]`,
    );
  }

  if (cmd === 'config') {
    if (sub === 'init') {
      const dataDir = resolveDataDir({ explicitDataDir, allowSystemDrive });
      ensureDataLayout(dataDir);
      const syncModeRaw = strFlag(flags, 'sync-mode') as SyncMode | undefined;
      const cfg = loadOrInitBridgeConfig(dataDir, {
        dataDir,
        ...(syncModeRaw ? { syncMode: syncModeRaw } : {}),
        ...(strFlag(flags, 'obsidian-dir')
          ? { obsidianVaultPath: strFlag(flags, 'obsidian-dir') }
          : {}),
        ...(strFlag(flags, 'vault-sub') ? { obsidianVaultSub: strFlag(flags, 'vault-sub') } : {}),
      });
      printOutput({ ok: true, config: cfg }, asJson, quiet);
      return CLI_EXIT_CODE.OK;
    }
    if (sub === 'show') {
      const { dataDir, source } = resolveDataDirWithSource({ explicitDataDir, allowSystemDrive });
      const cfg = loadOrInitBridgeConfig(dataDir);
      printOutput(
        {
          ok: true,
          data_dir_source: source,
          config: { ...cfg, webdavPassword: cfg.webdavPassword ? '***' : undefined },
        },
        asJson,
        quiet,
      );
      return CLI_EXIT_CODE.OK;
    }
    throw new MoraBridgeError('INVALID_INPUT', `Unknown config subcommand: ${sub ?? '(missing)'}`);
  }

  const runtime = await MoraBridgeRuntime.create({
    dataDir: explicitDataDir,
    allowSystemDrive,
    ...(noSync ? { syncMode: 'manual' as const } : {}),
  });

  let exitCode: number = CLI_EXIT_CODE.OK;
  let didWrite = false;

  try {
    switch (cmd) {
      case 'status': {
        const res = await runtime.diagnoseService.getOverview({});
        printOutput(res, asJson, quiet);
        break;
      }

      case 'diagnose': {
        if (sub === 'leech') {
          const res = await runtime.diagnoseService.queryWords({
            is_leech: true,
            limit: intFlag(flags, 'limit') ?? 30,
          });
          printOutput(res, asJson, quiet);
        } else if (sub === 'forecast') {
          const res = await runtime.diagnoseService.forecastLoad({
            days: intFlag(flags, 'days') ?? 14,
          });
          printOutput(res, asJson, quiet);
        } else if (sub === 'simulate') {
          const res = await runtime.diagnoseService.simulateFsrs({
            horizon_days: intFlag(flags, 'days') ?? 30,
            simulated_break_days: intFlag(flags, 'break-days') ?? 0,
            scenarios: [
              {
                label: 'candidate',
                desired_retention: numFlag(flags, 'dr'),
                daily_review_cap: intFlag(flags, 'cap'),
                daily_new_goal: intFlag(flags, 'new'),
              },
            ],
          });
          printOutput(res, asJson, quiet);
        } else {
          throw new MoraBridgeError(
            'INVALID_INPUT',
            `Unknown diagnose subcommand: ${sub ?? '(missing)'}`,
          );
        }
        break;
      }

      case 'lookup': {
        const word = positionals[1];
        if (!word) throw new MoraBridgeError('INVALID_INPUT', 'Usage: mora lookup <word>');
        const res = await runtime.wordsService.lookupWord({
          query: word,
          include_relations: !boolFlag(flags, 'no-relations'),
          include_examples: !boolFlag(flags, 'no-examples'),
        });
        printOutput(res, asJson, quiet);
        if (!res.found) exitCode = CLI_EXIT_CODE.NOT_FOUND;
        break;
      }

      case 'add': {
        const fmt = strFlag(flags, 'format') ?? 'lines';
        let items: Array<{
          word: string;
          context_en?: string;
          context_zh?: string;
          custom_meaning_zh?: string;
        }> = [];
        if (boolFlag(flags, 'stdin')) {
          const raw = readStdinText().trim();
          if (fmt === 'json') {
            items = JSON.parse(raw);
          } else if (fmt === 'jsonl') {
            items = raw
              .split(/\r?\n/)
              .filter(Boolean)
              .map((l) => JSON.parse(l));
          } else {
            items = raw
              .split(/\r?\n/)
              .map((w) => w.trim())
              .filter(Boolean)
              .map((word) => ({ word }));
          }
        } else {
          const ctxEn = strFlag(flags, 'context-en');
          const ctxZh = strFlag(flags, 'context-zh');
          items = positionals.slice(1).map((word) => ({
            word,
            ...(ctxEn ? { context_en: ctxEn } : {}),
            ...(ctxZh ? { context_zh: ctxZh } : {}),
          }));
        }
        const res = await runtime.wordsService.addWords({
          target_wordbook_id: strFlag(flags, 'book'),
          dry_run: dryRun,
          reason,
          items,
        });
        didWrite = !dryRun;
        printOutput(res, asJson, quiet);
        break;
      }

      case 'enrich': {
        const filePath = strFlag(flags, 'file');
        const raw = boolFlag(flags, 'stdin')
          ? readStdinText()
          : filePath
            ? fs.readFileSync(filePath, 'utf8')
            : '';
        if (!raw.trim()) {
          throw new MoraBridgeError('INVALID_INPUT', 'Provide --stdin or --file <path>');
        }
        const trimmed = raw.trim();
        const entries = trimmed.startsWith('[')
          ? JSON.parse(trimmed)
          : trimmed.startsWith('{') && !trimmed.includes('\n')
            ? (JSON.parse(trimmed).entries ?? [JSON.parse(trimmed)])
            : trimmed
                .split(/\r?\n/)
                .filter(Boolean)
                .map((l) => JSON.parse(l));
        const res = await runtime.enrichService.batchEnrichWords({
          dry_run: dryRun,
          reason,
          replace_existing_agent_kind: boolFlag(flags, 'replace'),
          entries: entries as Array<{
            word_id: GlobalWordId;
            kind: OverlayKind;
            payload: Record<string, unknown>;
          }>,
        });
        didWrite = !dryRun;
        printOutput(res, asJson, quiet);
        break;
      }

      case 'note': {
        if (sub !== 'add')
          throw new MoraBridgeError(
            'INVALID_INPUT',
            'Usage: mora note add <word_or_id> (--text <md> | --stdin)',
          );
        const target = positionals[2];
        if (!target) throw new MoraBridgeError('INVALID_INPUT', 'Missing <word_or_id>');
        const text = boolFlag(flags, 'stdin') ? readStdinText() : strFlag(flags, 'text');
        if (!text) throw new MoraBridgeError('INVALID_INPUT', 'Provide --text <md> or --stdin');

        let wordId: GlobalWordId;
        if (isGlobalWordId(target)) {
          wordId = target;
        } else {
          const lu = await runtime.wordsService.lookupWord({ query: target });
          if (!lu.found || !lu.word_id) {
            throw new MoraBridgeError('NOT_FOUND', `Word not found: ${target}`);
          }
          wordId = lu.word_id as GlobalWordId;
        }
        const res = await runtime.enrichService.appendAgentNote({
          dry_run: dryRun,
          reason,
          items: [{ word_id: wordId, content_md: text, heading: strFlag(flags, 'heading') }],
        });
        didWrite = !dryRun;
        printOutput(res, asJson, quiet);
        break;
      }

      case 'article': {
        if (sub === 'create') {
          const type = (strFlag(flags, 'type') ?? 'story') as ArticleType;
          const title = strFlag(flags, 'title');
          const targetsRaw = strFlag(flags, 'targets');
          const file = strFlag(flags, 'file');
          const contentMd = boolFlag(flags, 'stdin')
            ? readStdinText()
            : file
              ? fs.readFileSync(file, 'utf8')
              : '';
          if (!title || !targetsRaw || !contentMd) {
            throw new MoraBridgeError(
              'INVALID_INPUT',
              'article create requires --title, --targets, and --file/--stdin',
            );
          }
          const targetIds = targetsRaw
            .split(',')
            .map((s) => s.trim())
            .filter(isGlobalWordId);
          const res = await runtime.articleService.createArticle({
            title,
            article_type: type,
            content_md: contentMd,
            target_word_ids: targetIds,
            dry_run: dryRun,
            reason,
          });
          didWrite = !dryRun;
          printOutput(res, asJson, quiet);
        } else if (sub === 'list') {
          const res = await runtime.articleService.listArticles({
            article_type: strFlag(flags, 'type') as ArticleType | undefined,
            is_read: boolFlag(flags, 'unread') ? false : undefined,
            limit: intFlag(flags, 'limit') ?? 20,
          });
          printOutput(res, asJson, quiet);
        } else if (sub === 'read') {
          const id = positionals[2];
          if (!id) throw new MoraBridgeError('INVALID_INPUT', 'Usage: mora article read <id>');
          const art = await runtime.articleService.getArticleById(id);
          if (asJson) {
            printOutput({ ok: true, article: art }, true, quiet);
          } else {
            printOutput(art.content_md, false, quiet);
          }
        } else {
          throw new MoraBridgeError(
            'INVALID_INPUT',
            `Unknown article subcommand: ${sub ?? '(missing)'}`,
          );
        }
        break;
      }

      case 'schedule': {
        if (sub === 'master') {
          const rawIds = boolFlag(flags, 'stdin')
            ? readStdinText().split(/\s+/).filter(Boolean)
            : positionals.slice(2);
          const wordIds = rawIds.filter(isGlobalWordId);
          const res = await runtime.scheduleService.batchSetMastery({
            word_ids: wordIds,
            mastered: !boolFlag(flags, 'undo'),
            dry_run: dryRun,
            reason,
          });
          didWrite = !dryRun;
          printOutput(res, asJson, quiet);
        } else if (sub === 'quota') {
          const wl = strFlag(flags, 'weekend-light');
          const res = await runtime.scheduleService.updateQuotaSettings({
            daily_new_goal: intFlag(flags, 'new'),
            daily_review_cap: intFlag(flags, 'cap'),
            desired_retention_preset: strFlag(flags, 'preset') as RetentionPreset | undefined,
            weekend_light_mode: wl === 'on' ? true : wl === 'off' ? false : undefined,
            dry_run: dryRun,
            reason,
          });
          didWrite = !dryRun;
          printOutput(res, asJson, quiet);
        } else if (sub === 'break') {
          const startDate = strFlag(flags, 'start');
          const endDate = strFlag(flags, 'end');
          if (!startDate || !endDate) {
            throw new MoraBridgeError(
              'INVALID_INPUT',
              'schedule break requires --start YYYY-MM-DD --end YYYY-MM-DD',
            );
          }
          const res = await runtime.scheduleService.scheduleBreak({
            start_date: startDate,
            end_date: endDate,
            spread_days_before: intFlag(flags, 'before'),
            spread_days_after: intFlag(flags, 'after'),
            dry_run: dryRun,
            reason,
          });
          didWrite = !dryRun;
          printOutput(res, asJson, quiet);
        } else if (sub === 'flatten') {
          const cap = intFlag(flags, 'cap');
          if (!cap)
            throw new MoraBridgeError('INVALID_INPUT', 'schedule flatten requires --cap <N>');
          const res = await runtime.scheduleService.flattenBacklog({
            target_daily_cap: cap,
            max_days: intFlag(flags, 'max-days'),
            strategy: strFlag(flags, 'strategy') as
              | 'utility_aging_buckets'
              | 'even_spread'
              | undefined,
            dry_run: dryRun,
            reason,
          });
          didWrite = !dryRun;
          printOutput(res, asJson, quiet);
        } else if (sub === 'fit-fsrs') {
          const res = await runtime.scheduleService.fitFsrsWeights({
            exclude_hint_reviews: boolFlag(flags, 'exclude-hints') || undefined,
            dry_run: dryRun,
            reason,
          });
          didWrite = !dryRun && res.applied;
          printOutput(res, asJson, quiet);
        } else {
          throw new MoraBridgeError(
            'INVALID_INPUT',
            `Unknown schedule subcommand: ${sub ?? '(missing)'}`,
          );
        }
        break;
      }

      case 'audit': {
        const res = await runtime.auditService.listAuditLogs({
          revert_status: strFlag(flags, 'status') as
            | 'all'
            | 'active'
            | 'partial'
            | 'full'
            | undefined,
          limit: intFlag(flags, 'limit') ?? 20,
        });
        printOutput(res, asJson, quiet);
        break;
      }

      case 'revert': {
        const opId = positionals[1];
        if (!opId)
          throw new MoraBridgeError('INVALID_INPUT', 'Usage: mora revert <op_id> [--force-all]');
        const res = await runtime.auditService.revertOperation({
          op_id: opId,
          skip_if_user_modified: !boolFlag(flags, 'force-all'),
          dry_run: dryRun,
          reason,
        });
        didWrite = !dryRun && res.reverted_count > 0;
        printOutput(res, asJson, quiet);
        if (res.revert_mode === 'partial' && res.skipped_count > 0) {
          exitCode = CLI_EXIT_CODE.PARTIAL_REVERT_CONFLICT;
        }
        break;
      }

      case 'sync': {
        if (boolFlag(flags, 'status')) {
          const status = await runtime.syncCoordinator.getStatus();
          printOutput({ ok: true, sync: status }, asJson, quiet);
        } else {
          const dir = (sub === 'pull' || sub === 'push' || sub === 'both' ? sub : 'both') as
            | 'pull'
            | 'push'
            | 'both';
          const res = await runtime.syncCoordinator.syncNow(dir, true);
          printOutput(res, asJson, quiet);
          if (
            res.deferred &&
            (res.deferred_reason === 'circuit_open' || res.deferred_reason === 'sync_lock_held')
          ) {
            exitCode = CLI_EXIT_CODE.SYNC_DEFERRED;
          }
        }
        break;
      }

      case 'export': {
        if (sub === 'obsidian') {
          const vaultPath = strFlag(flags, 'vault') ?? runtime.config.obsidianVaultPath;
          if (!vaultPath) {
            throw new MoraBridgeError(
              'CONFIG_MISSING',
              'Provide --vault <path> or configure obsidianVaultPath via mora config init',
            );
          }
          const res = await exportObsidianVault({
            vaultPath,
            vaultSub: strFlag(flags, 'vault-sub') ?? runtime.config.obsidianVaultSub,
            stateDir: runtime.layout.stateDir,
            scope: strFlag(flags, 'scope') as 'learned' | 'all-active' | 'all-dict' | undefined,
            recreateDeleted: boolFlag(flags, 'recreate-deleted'),
            force: boolFlag(flags, 'force'),
            userDb: runtime.dbs.userDb,
            wordsDb: runtime.dbs.wordsDb,
          });
          printOutput(res, asJson, quiet);
        } else if (sub === 'anki') {
          const outPath = strFlag(flags, 'out');
          if (!outPath)
            throw new MoraBridgeError('INVALID_INPUT', 'export anki requires --out <file.apkg>');
          const res = await exportAnkiApkg({
            outPath,
            format: (strFlag(flags, 'format') as 'modern' | 'legacy' | undefined) ?? 'modern',
            deck: strFlag(flags, 'deck'),
            bookId: strFlag(flags, 'book'),
            userDb: runtime.dbs.userDb,
            wordsDb: runtime.dbs.wordsDb,
          });
          printOutput(res, asJson, quiet);
        } else if (sub === 'csv') {
          const outPath = strFlag(flags, 'out');
          if (!outPath)
            throw new MoraBridgeError('INVALID_INPUT', 'export csv requires --out <file.csv>');
          const res = await exportAnkiCsv({
            outPath,
            deck: strFlag(flags, 'deck'),
            bookId: strFlag(flags, 'book'),
            userDb: runtime.dbs.userDb,
            wordsDb: runtime.dbs.wordsDb,
          });
          printOutput(res, asJson, quiet);
        } else {
          throw new MoraBridgeError(
            'INVALID_INPUT',
            `Unknown export subcommand: ${sub ?? '(missing)'}`,
          );
        }
        break;
      }

      case 'import': {
        const filePath = positionals[2];
        if (!filePath)
          throw new MoraBridgeError(
            'INVALID_INPUT',
            `Usage: mora import ${sub ?? 'anki|csv'} <file>`,
          );
        if (sub === 'anki') {
          const res = await importAnkiApkg({
            filePath,
            bookId: strFlag(flags, 'book'),
            preserveProgress: boolFlag(flags, 'preserve-progress'),
            userDb: runtime.dbs.userDb,
            userRepo: runtime.userRepo,
            lemmaService: runtime.lemmaService,
            deviceId: runtime.config.deviceId,
            syncCoordinator: runtime.syncCoordinator,
          });
          didWrite = true;
          printOutput(res, asJson, quiet);
        } else if (sub === 'csv') {
          const res = await importAnkiCsv({
            filePath,
            bookId: strFlag(flags, 'book'),
            wordsService: runtime.wordsService,
          });
          didWrite = true;
          printOutput(res, asJson, quiet);
        } else {
          throw new MoraBridgeError(
            'INVALID_INPUT',
            `Unknown import subcommand: ${sub ?? '(missing)'}`,
          );
        }
        break;
      }

      default:
        throw new MoraBridgeError('INVALID_INPUT', `Unknown command: ${cmd}`);
    }

    if (didWrite && !noSync) {
      await runtime.syncCoordinator.flushOnCliExit().catch(() => {});
    }
    return exitCode;
  } finally {
    await runtime.close();
  }
}

function isDirectCliModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectCliModule()) {
  runCli()
    .then((code) => {
      process.exit(code);
    })
    .catch((err) => {
      if (err instanceof MoraBridgeError) {
        process.stderr.write(`${JSON.stringify(err.toToolErrorPayload())}\n`);
        process.exit(err.toCliExitCode());
      }
      process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
      process.exit(CLI_EXIT_CODE.ERROR);
    });
}
