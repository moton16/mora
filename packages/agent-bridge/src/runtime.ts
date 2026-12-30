import fs from 'node:fs';
import path from 'node:path';
import type { WebDavTransport } from '@mora/core/sync';
import {
  type BridgeConfig,
  loadOrInitBridgeConfig,
  type SyncMode,
} from './config/bridge-config.ts';
import { ensureDataLayout, resolveDataDir } from './config/paths.ts';
import { type MoraDatabaseHandles, openMoraDatabases } from './db/nodeSqliteExecutor.ts';
import { UserRepo } from './db/userRepo.ts';
import { ArticleService } from './services/article.service.ts';
import { AuditService } from './services/audit.service.ts';
import { DiagnoseService } from './services/diagnose.service.ts';
import { EnrichService } from './services/enrich.service.ts';
import { LemmaService } from './services/lemma.service.ts';
import { ScheduleService } from './services/schedule.service.ts';
import { WordsService } from './services/words.service.ts';
import { SyncCoordinator } from './sync/coordinator.ts';

export interface CreateBridgeRuntimeOptions {
  dataDir?: string;
  allowSystemDrive?: boolean;
  syncMode?: SyncMode;
  transport?: WebDavTransport;
  deviceId?: string;
  persistConfig?: boolean;
  configPath?: string;
}

export class MoraBridgeRuntime {
  readonly dataDir: string;
  readonly layout: ReturnType<typeof ensureDataLayout>;
  readonly config: BridgeConfig;
  readonly dbs: MoraDatabaseHandles;
  readonly userRepo: UserRepo;
  readonly syncCoordinator: SyncCoordinator;
  readonly lemmaService: LemmaService;
  readonly diagnoseService: DiagnoseService;
  readonly wordsService: WordsService;
  readonly enrichService: EnrichService;
  readonly articleService: ArticleService;
  readonly scheduleService: ScheduleService;
  readonly auditService: AuditService;

  private constructor(params: {
    dataDir: string;
    layout: ReturnType<typeof ensureDataLayout>;
    config: BridgeConfig;
    dbs: MoraDatabaseHandles;
    transport?: WebDavTransport;
  }) {
    this.dataDir = params.dataDir;
    this.layout = params.layout;
    this.config = params.config;
    this.dbs = params.dbs;
    this.userRepo = new UserRepo(params.dbs.userDb, params.config.deviceId);
    this.syncCoordinator = new SyncCoordinator({
      config: params.config,
      userDb: params.dbs.userDb,
      userRepo: this.userRepo,
      syncLockPath: params.layout.syncLockPath,
      transport: params.transport,
    });
    this.lemmaService = new LemmaService(params.dbs.wordsDb, params.dbs.userDb);
    this.diagnoseService = new DiagnoseService({
      userDb: params.dbs.userDb,
      wordsDb: params.dbs.wordsDb,
      deviceId: params.config.deviceId,
      syncCoordinator: this.syncCoordinator,
    });
    this.wordsService = new WordsService({
      userDb: params.dbs.userDb,
      wordsDb: params.dbs.wordsDb,
      userRepo: this.userRepo,
      lemmaService: this.lemmaService,
      deviceId: params.config.deviceId,
      syncCoordinator: this.syncCoordinator,
    });
    this.enrichService = new EnrichService({
      userDb: params.dbs.userDb,
      wordsDb: params.dbs.wordsDb,
      userRepo: this.userRepo,
      deviceId: params.config.deviceId,
      syncCoordinator: this.syncCoordinator,
    });
    this.articleService = new ArticleService({
      userDb: params.dbs.userDb,
      userRepo: this.userRepo,
      deviceId: params.config.deviceId,
      syncCoordinator: this.syncCoordinator,
    });
    this.scheduleService = new ScheduleService({
      userDb: params.dbs.userDb,
      userRepo: this.userRepo,
      deviceId: params.config.deviceId,
      syncCoordinator: this.syncCoordinator,
    });
    this.auditService = new AuditService({
      userDb: params.dbs.userDb,
      userRepo: this.userRepo,
      deviceId: params.config.deviceId,
      syncCoordinator: this.syncCoordinator,
    });
  }

  static async create(options: CreateBridgeRuntimeOptions = {}): Promise<MoraBridgeRuntime> {
    const dataDir = resolveDataDir({
      explicitDataDir: options.dataDir,
      allowSystemDrive: options.allowSystemDrive,
    });
    const layout = ensureDataLayout(dataDir);
    const config = loadOrInitBridgeConfig(
      dataDir,
      {
        ...(options.syncMode ? { syncMode: options.syncMode } : {}),
        ...(options.deviceId ? { deviceId: options.deviceId } : {}),
      },
      { persist: options.persistConfig ?? true, configPath: options.configPath },
    );
    const dbs = await openMoraDatabases({
      userDbPath: layout.userDbPath,
      wordsDbPath: layout.wordsDbPath,
    });

    return new MoraBridgeRuntime({
      dataDir,
      layout,
      config,
      dbs,
      transport: options.transport,
    });
  }

  log(level: 'INFO' | 'WARN' | 'ERROR', message: string): void {
    const line = `[${new Date().toISOString()}] [${level}] ${message}\n`;
    try {
      const logFile = path.join(this.layout.logsDir, 'agent-bridge.log');
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 10 * 1024 * 1024) {
        fs.renameSync(logFile, `${logFile}.1`);
      }
      fs.appendFileSync(logFile, line, 'utf8');
    } catch {
      // fallback to stderr only (never stdout!)
    }
    process.stderr.write(line);
  }

  async close(): Promise<void> {
    this.syncCoordinator.dispose();
    await this.dbs.close();
  }
}
