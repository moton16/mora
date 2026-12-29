import { auditThemeContrast, exportThemeJson } from '@mora/core/theme';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  HardDrive,
  Radio,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Upload,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { SAMPLE_CUSTOM_THEME_JSON } from '../data/sampleWords.ts';
import { useMoraStudyStore } from '../engine/useMoraStudyStore.ts';
import {
  isTauriRuntime,
  type TauriLanShareStatus,
  tauriExportAnki,
  tauriExportObsidian,
  tauriImportAnki,
  tauriImportOfflineAsset,
  tauriLanShareStart,
  tauriLanShareStatus,
  tauriLanShareStop,
} from '../platform/tauriBridge.ts';
import {
  DEFAULT_WEBDAV_URL,
  type DesktopSyncMode,
  formatSyncStatusSummary,
} from '../sync/desktopSyncService.ts';
import { WALLPAPER_PRESETS } from '../theme/applyTheme.ts';
import {
  computeActiveGlassSolution,
  type MemoryPace,
  selectActiveTheme,
  selectActiveWallpaper,
  useMoraUiStore,
} from '../theme/useMoraUiStore.ts';

const PACE_OPTIONS: readonly { id: MemoryPace; label: string }[] = [
  { id: 'relaxed', label: '轻松' },
  { id: 'balanced', label: '均衡' },
  { id: 'solid', label: '扎实' },
] as const;

const GROUP_OPTIONS = [10, 15, 20] as const;

const SYNC_MODE_OPTIONS: readonly { id: DesktopSyncMode; label: string }[] = [
  { id: 'auto', label: '自动' },
  { id: 'manual', label: '仅手动' },
] as const;

type SettingsSubPage = 'root' | 'theme' | 'sync' | 'tools';

function formatBytesMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function SettingsView() {
  const themes = useMoraUiStore((s) => s.themes);
  const activeTheme = useMoraUiStore(selectActiveTheme);
  const activeWallpaper = useMoraUiStore(selectActiveWallpaper);
  const manualGlassAlpha = useMoraUiStore((s) => s.manualGlassAlpha);
  const accentMode = useMoraUiStore((s) => s.accentMode);
  const showSyllablesOnReveal = useMoraUiStore((s) => s.showSyllablesOnReveal);
  const fontStyle = useMoraUiStore((s) => s.fontStyle);
  const wordSize = useMoraUiStore((s) => s.wordSize);
  const groupSize = useMoraUiStore((s) => s.groupSize);
  const memoryPace = useMoraUiStore((s) => s.memoryPace);

  const setThemeById = useMoraUiStore((s) => s.setThemeById);
  const setWallpaperId = useMoraUiStore((s) => s.setWallpaperId);
  const setManualGlassAlpha = useMoraUiStore((s) => s.setManualGlassAlpha);
  const importCustomTheme = useMoraUiStore((s) => s.importCustomTheme);
  const setAccentMode = useMoraUiStore((s) => s.setAccentMode);
  const toggleSyllablesOnReveal = useMoraUiStore((s) => s.toggleSyllablesOnReveal);
  const setFontStyle = useMoraUiStore((s) => s.setFontStyle);
  const setWordSize = useMoraUiStore((s) => s.setWordSize);
  const setGroupSize = useMoraUiStore((s) => s.setGroupSize);
  const setMemoryPace = useMoraUiStore((s) => s.setMemoryPace);
  const setShowHotkeysModal = useMoraUiStore((s) => s.setShowHotkeysModal);

  const study = useMoraStudyStore();

  const [subPage, setSubPage] = useState<SettingsSubPage>('root');
  const [jsonInput, setJsonInput] = useState(SAMPLE_CUSTOM_THEME_JSON);
  const [importFeedback, setImportFeedback] = useState<{
    kind: 'ok' | 'error';
    lines: string[];
  } | null>(null);
  const [copied, setCopied] = useState(false);

  // Cloud sync form state
  const [syncEnabled, setSyncEnabled] = useState(study.syncConfig.enabled);
  const [syncUrl, setSyncUrl] = useState(study.syncConfig.baseUrl || DEFAULT_WEBDAV_URL);
  const [syncUser, setSyncUser] = useState(study.syncConfig.username);
  const [syncPassword, setSyncPassword] = useState('');
  const [syncMode, setSyncMode] = useState<DesktopSyncMode>(study.syncConfig.syncMode);
  const [syncFeedback, setSyncFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    null,
  );
  const [testingConn, setTestingConn] = useState(false);

  // Tools subpage state
  const [calibrating, setCalibrating] = useState(false);
  const [calibrateFeedback, setCalibrateFeedback] = useState<{
    kind: 'ok' | 'error';
    text: string;
  } | null>(null);

  const [assetPath, setAssetPath] = useState('');
  const [assetBusy, setAssetBusy] = useState(false);
  const [assetFeedback, setAssetFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    null,
  );
  const [lanStatus, setLanStatus] = useState<TauriLanShareStatus | null>(null);
  const [lanBusy, setLanBusy] = useState(false);

  const [obsVaultPath, setObsVaultPath] = useState('');
  const [obsSubfolder, setObsSubfolder] = useState('Mora Archive');
  const [obsBusy, setObsBusy] = useState(false);
  const [obsFeedback, setObsFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    null,
  );

  const [ankiFormat, setAnkiFormat] = useState<'apkg' | 'csv'>('apkg');
  const [ankiOutPath, setAnkiOutPath] = useState('D:\\MoraData\\mora-export.apkg');
  const [ankiInPath, setAnkiInPath] = useState('');
  const [ankiPreserveProgress, setAnkiPreserveProgress] = useState(true);
  const [ankiBusy, setAnkiBusy] = useState(false);
  const [ankiFeedback, setAnkiFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    null,
  );

  useEffect(() => {
    setSyncEnabled(study.syncConfig.enabled);
    setSyncUrl(study.syncConfig.baseUrl || DEFAULT_WEBDAV_URL);
    setSyncUser(study.syncConfig.username);
    setSyncMode(study.syncConfig.syncMode);
  }, [study.syncConfig]);

  useEffect(() => {
    if (subPage === 'tools' && isTauriRuntime()) {
      void tauriLanShareStatus()
        .then(setLanStatus)
        .catch(() => undefined);
    }
  }, [subPage]);

  const isGlass = activeTheme.mode === 'wallpaper-glass' && activeTheme.glass.enabled;
  const audit = useMemo(() => auditThemeContrast(activeTheme), [activeTheme]);
  const glassSolution = useMemo(
    () => computeActiveGlassSolution(activeTheme, activeWallpaper, manualGlassAlpha),
    [activeTheme, activeWallpaper, manualGlassAlpha],
  );
  const syncSummary = useMemo(() => formatSyncStatusSummary(study.syncStatus), [study.syncStatus]);

  const handleImport = () => {
    const res = importCustomTheme(jsonInput);
    if (!res.ok) {
      setImportFeedback({ kind: 'error', lines: res.errors ?? ['主题格式有误'] });
      return;
    }
    setImportFeedback({
      kind: 'ok',
      lines:
        res.warnings && res.warnings.length > 0
          ? ['已应用主题包，存在对比度提醒：', ...res.warnings]
          : ['主题包校验通过，已切换生效。'],
    });
  };

  const handleCopyCurrent = async () => {
    const text = exportThemeJson(activeTheme);
    setJsonInput(text);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  const handleSaveSync = async () => {
    setSyncFeedback(null);
    try {
      await study.saveSyncConfig({
        enabled: syncEnabled,
        baseUrl: syncUrl,
        username: syncUser,
        syncMode,
        password: syncPassword.trim() ? syncPassword : undefined,
      });
      setSyncPassword('');
      setSyncFeedback({ kind: 'ok', text: '同步配置已保存，密码仅保存在系统凭据库中。' });
    } catch (err) {
      setSyncFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : '保存失败，请稍后重试',
      });
    }
  };

  const handleTestSync = async () => {
    setTestingConn(true);
    setSyncFeedback(null);
    try {
      const res = await study.testSyncConnection({
        baseUrl: syncUrl,
        username: syncUser,
        passwordOverride: syncPassword.trim() || undefined,
      });
      setSyncFeedback({ kind: res.ok ? 'ok' : 'error', text: res.message });
    } finally {
      setTestingConn(false);
    }
  };

  const handleSyncNow = async () => {
    setSyncFeedback(null);
    const res = await study.runSyncNow('both');
    if (!res) {
      setSyncFeedback({ kind: 'error', text: '请在桌面端应用中执行云同步' });
      return;
    }
    if (!res.ok) {
      setSyncFeedback({ kind: 'error', text: '本次同步未完成，请检查网络或密码是否正确' });
    } else if (res.deferred) {
      setSyncFeedback({ kind: 'ok', text: '同步暂缓中，本地记录已安全保存' });
    } else {
      setSyncFeedback({
        kind: 'ok',
        text: `同步完成：拉取 ${res.pulled_events} 条，上传 ${res.pushed_events} 条`,
      });
    }
  };

  const handleCalibrateMemory = async () => {
    setCalibrating(true);
    setCalibrateFeedback(null);
    try {
      const res = await study.fitMemoryWeights();
      setCalibrateFeedback({
        kind: res.status === 'applied' || res.status === 'kept' ? 'ok' : 'error',
        text: res.message,
      });
    } catch (err) {
      setCalibrateFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : '校准失败，请稍后重试',
      });
    } finally {
      setCalibrating(false);
    }
  };

  const handleImportOfflineAsset = async () => {
    if (!isTauriRuntime()) {
      setAssetFeedback({ kind: 'error', text: '请在桌面端应用中导入本地词典或语音包' });
      return;
    }
    if (!assetPath.trim()) {
      setAssetFeedback({ kind: 'error', text: '请先填入 .mpack 语音包或 words.db 的完整路径' });
      return;
    }
    setAssetBusy(true);
    setAssetFeedback(null);
    try {
      const res = await tauriImportOfflineAsset(assetPath.trim());
      await study.reloadOfflineAssets();
      const updatedLan = await tauriLanShareStatus().catch(() => null);
      if (updatedLan) setLanStatus(updatedLan);
      setAssetPath('');
      setAssetFeedback({
        kind: 'ok',
        text:
          res.kind === 'mpack'
            ? `已导入语音包 ${res.id}（${res.entryCount.toLocaleString()} 条，${formatBytesMb(res.fileSizeBytes)}）`
            : `已更新本地词典（${res.entryCount.toLocaleString()} 词，${formatBytesMb(res.fileSizeBytes)}）`,
      });
    } catch (err) {
      setAssetFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setAssetBusy(false);
    }
  };

  const handleToggleLanShare = async () => {
    if (!isTauriRuntime()) {
      setAssetFeedback({ kind: 'error', text: '请在桌面端应用中开启局域网传包' });
      return;
    }
    setLanBusy(true);
    setAssetFeedback(null);
    try {
      if (lanStatus?.running) {
        await tauriLanShareStop();
        setLanStatus(await tauriLanShareStatus());
      } else {
        setLanStatus(await tauriLanShareStart());
      }
    } catch (err) {
      setAssetFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLanBusy(false);
    }
  };

  const handleExportObsidian = async () => {
    if (!isTauriRuntime()) {
      setObsFeedback({ kind: 'error', text: '请在桌面端应用中执行 Obsidian 导出' });
      return;
    }
    if (!obsVaultPath.trim()) {
      setObsFeedback({ kind: 'error', text: '请填写本地 Obsidian 知识库文件夹路径' });
      return;
    }
    setObsBusy(true);
    setObsFeedback(null);
    try {
      const res = await tauriExportObsidian({
        vaultPath: obsVaultPath.trim(),
        vaultSub: obsSubfolder.trim() || 'Mora Archive',
        scope: 'learned',
      });
      setObsFeedback({
        kind: 'ok',
        text: `已写入 ${res.written} 篇词条笔记、${res.articlesWritten} 篇短文（跳过未变化 ${res.skippedUnchanged} 篇${res.skippedMissingMarkers > 0 ? `，保护冲突 ${res.skippedMissingMarkers} 篇` : ''}）`,
      });
    } catch (err) {
      setObsFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setObsBusy(false);
    }
  };

  const handleExportAnki = async () => {
    if (!isTauriRuntime()) {
      setAnkiFeedback({ kind: 'error', text: '请在桌面端应用中执行词牌导出' });
      return;
    }
    if (!ankiOutPath.trim()) {
      setAnkiFeedback({ kind: 'error', text: '请填写导出文件保存路径' });
      return;
    }
    setAnkiBusy(true);
    setAnkiFeedback(null);
    try {
      const res = await tauriExportAnki({
        outPath: ankiOutPath.trim(),
        format: ankiFormat,
      });
      setAnkiFeedback({
        kind: 'ok',
        text: `已导出 ${res.exportedCards} 张词卡至 ${res.outPath}（${Math.max(1, Math.round(res.bytes / 1024))} KB）`,
      });
    } catch (err) {
      setAnkiFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setAnkiBusy(false);
    }
  };

  const handleImportAnki = async () => {
    if (!isTauriRuntime()) {
      setAnkiFeedback({ kind: 'error', text: '请在桌面端应用中执行词表导入' });
      return;
    }
    if (!ankiInPath.trim()) {
      setAnkiFeedback({ kind: 'error', text: '请填写待导入的 .apkg 或 .csv 文件路径' });
      return;
    }
    setAnkiBusy(true);
    setAnkiFeedback(null);
    try {
      const res = await tauriImportAnki({
        filePath: ankiInPath.trim(),
        preserveProgress: ankiPreserveProgress,
      });
      await study.reloadFromUserDb();
      setAnkiInPath('');
      setAnkiFeedback({
        kind: 'ok',
        text: `已导入 ${res.importedCount} 个词条（关联内置词典 ${res.matchedBuiltin} 个，新建词条 ${res.createdCustom} 个）`,
      });
    } catch (err) {
      setAnkiFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setAnkiBusy(false);
    }
  };

  if (subPage === 'tools') {
    const validLogsApprox = study.reviewLogs.length;
    return (
      <div className="mora-page-container">
        <header className="mora-page-header is-subpage">
          <button
            type="button"
            className="mora-icon-btn"
            onClick={() => setSubPage('root')}
            aria-label="返回设置"
          >
            <ArrowLeft size={18} strokeWidth={1.7} />
          </button>
          <h1 className="mora-page-title">数据与工具</h1>
        </header>

        <div className="mora-settings-stack">
          {/* 1. Memory curve calibration */}
          <section className="mora-surface-card mora-tool-section-card" aria-label="记忆曲线校准">
            <div className="mora-tool-section-head">
              <div className="mora-sync-status-title-row">
                <SlidersHorizontal size={16} strokeWidth={1.7} className="mora-list-icon" />
                <h2 className="mora-tool-section-title">记忆曲线校准</h2>
              </div>
              <span className="mora-list-meta">
                {study.fsrsWeights ? '已应用个性参数' : `已积累 ${validLogsApprox} / 500 条`}
              </span>
            </div>
            <p className="mora-tool-hint">
              积累满 500
              条独立复习记录后，可根据你的真实遗忘习惯微调复习间隔，效果有把握提升时才会生效。
            </p>
            <div className="mora-sync-actions">
              <button
                type="button"
                className="mora-primary-btn"
                disabled={calibrating}
                onClick={() => void handleCalibrateMemory()}
              >
                <span>{calibrating ? '正在分析…' : '开始校准'}</span>
              </button>
            </div>
            {calibrateFeedback && (
              <p
                className={`mora-status-feedback ${calibrateFeedback.kind === 'ok' ? 'is-good' : 'is-error'}`}
              >
                {calibrateFeedback.text}
              </p>
            )}
          </section>

          {/* 2. Offline packs & LAN transfer */}
          <section
            className="mora-surface-card mora-tool-section-card"
            aria-label="离线词典与局域网传包"
          >
            <div className="mora-tool-section-head">
              <div className="mora-sync-status-title-row">
                <HardDrive size={16} strokeWidth={1.7} className="mora-list-icon" />
                <h2 className="mora-tool-section-title">离线词库与局域网传包</h2>
              </div>
              <span className="mora-list-meta">{study.audioPacks.length} 个语音包</span>
            </div>
            <p className="mora-tool-hint">
              数据目录：{study.dataDirPath ?? 'D:\\MoraData'}。可从本机导入词典与语音包，或在同
              Wi-Fi 下直接发给手机和平板。
            </p>

            <label className="mora-form-field">
              <span className="mora-form-label">导入本地词库或语音包（.mpack / words.db）</span>
              <input
                type="text"
                className="mora-text-input"
                value={assetPath}
                onChange={(e) => setAssetPath(e.target.value)}
                placeholder="例如 D:\Downloads\ky-cet6-v1.mpack"
              />
            </label>

            <div className="mora-sync-actions">
              <button
                type="button"
                className="mora-subtle-btn"
                disabled={assetBusy}
                onClick={() => void handleImportOfflineAsset()}
              >
                <Upload size={14} strokeWidth={1.7} />
                <span>{assetBusy ? '校验导入中…' : '导入到本地'}</span>
              </button>
              <button
                type="button"
                className="mora-primary-btn"
                disabled={lanBusy}
                onClick={() => void handleToggleLanShare()}
              >
                <Radio size={14} strokeWidth={1.7} />
                <span>{lanStatus?.running ? '停止局域网传包' : '局域网发送到手机 / 平板'}</span>
              </button>
            </div>

            {lanStatus?.running && (
              <div className="mora-lan-banner">
                <span className="mora-form-label">
                  在手机 / 平板端「设置 → 离线资源 → 局域网接收」输入以下信息：
                </span>
                <div className="mora-lan-url">服务地址：{lanStatus.url}</div>
                <div className="mora-lan-code">{lanStatus.token}</div>
                <span className="mora-tool-hint">
                  可传输：
                  {lanStatus.files.length > 0
                    ? lanStatus.files
                        .map((f) => `${f.name}（${formatBytesMb(f.sizeBytes)}）`)
                        .join('、')
                    : '暂无可传文件'}
                </span>
              </div>
            )}

            {assetFeedback && (
              <p
                className={`mora-status-feedback ${assetFeedback.kind === 'ok' ? 'is-good' : 'is-error'}`}
              >
                {assetFeedback.text}
              </p>
            )}
          </section>

          {/* 3. Obsidian export */}
          <section
            className="mora-surface-card mora-tool-section-card"
            aria-label="Obsidian 笔记导出"
          >
            <div className="mora-tool-section-head">
              <h2 className="mora-tool-section-title">Obsidian 笔记导出</h2>
              <span className="mora-list-meta">增量 · 不覆盖手写笔记</span>
            </div>
            <p className="mora-tool-hint">
              仅更新词条内的 Mora 区块与巩固短文，你在区块外补充的笔记和标签会完整保留。
            </p>
            <label className="mora-form-field">
              <span className="mora-form-label">知识库根目录</span>
              <input
                type="text"
                className="mora-text-input"
                value={obsVaultPath}
                onChange={(e) => setObsVaultPath(e.target.value)}
                placeholder="例如 D:\Documents\Obsidian Vault"
              />
            </label>
            <label className="mora-form-field">
              <span className="mora-form-label">归档子目录</span>
              <input
                type="text"
                className="mora-text-input"
                value={obsSubfolder}
                onChange={(e) => setObsSubfolder(e.target.value)}
                placeholder="Mora Archive"
              />
            </label>
            <div className="mora-sync-actions">
              <button
                type="button"
                className="mora-primary-btn"
                disabled={obsBusy}
                onClick={() => void handleExportObsidian()}
              >
                <Download size={14} strokeWidth={1.7} />
                <span>{obsBusy ? '正在导出…' : '导出到 Obsidian'}</span>
              </button>
            </div>
            {obsFeedback && (
              <p
                className={`mora-status-feedback ${obsFeedback.kind === 'ok' ? 'is-good' : 'is-error'}`}
              >
                {obsFeedback.text}
              </p>
            )}
          </section>

          {/* 4. Anki import / export */}
          <section className="mora-surface-card mora-tool-section-card" aria-label="Anki 词牌互导">
            <div className="mora-tool-section-head">
              <h2 className="mora-tool-section-title">Anki 词牌互导</h2>
              <div className="mora-seg-control">
                <button
                  type="button"
                  className={ankiFormat === 'apkg' ? 'is-active' : ''}
                  onClick={() => {
                    setAnkiFormat('apkg');
                    setAnkiOutPath((p) => (p.endsWith('.csv') ? `${p.slice(0, -4)}.apkg` : p));
                  }}
                >
                  .apkg
                </button>
                <button
                  type="button"
                  className={ankiFormat === 'csv' ? 'is-active' : ''}
                  onClick={() => {
                    setAnkiFormat('csv');
                    setAnkiOutPath((p) => (p.endsWith('.apkg') ? `${p.slice(0, -5)}.csv` : p));
                  }}
                >
                  CSV
                </button>
              </div>
            </div>

            <label className="mora-form-field">
              <span className="mora-form-label">导出保存路径</span>
              <input
                type="text"
                className="mora-text-input"
                value={ankiOutPath}
                onChange={(e) => setAnkiOutPath(e.target.value)}
              />
            </label>
            <div className="mora-sync-actions">
              <button
                type="button"
                className="mora-subtle-btn"
                disabled={ankiBusy}
                onClick={() => void handleExportAnki()}
              >
                <Download size={14} strokeWidth={1.7} />
                <span>{ankiBusy ? '处理中…' : '导出当前词牌'}</span>
              </button>
            </div>

            <label className="mora-form-field">
              <span className="mora-form-label">从文件导入（.apkg / .csv / .tsv）</span>
              <input
                type="text"
                className="mora-text-input"
                value={ankiInPath}
                onChange={(e) => setAnkiInPath(e.target.value)}
                placeholder="例如 D:\Downloads\kaoyan.apkg"
              />
            </label>
            <div className="mora-setting-row">
              <span className="mora-row-label">导入时保留原有复习进度</span>
              <button
                type="button"
                role="switch"
                aria-checked={ankiPreserveProgress}
                className={`mora-switch ${ankiPreserveProgress ? 'is-on' : ''}`}
                onClick={() => setAnkiPreserveProgress((v) => !v)}
              >
                <span className="mora-switch-thumb" />
              </button>
            </div>
            <div className="mora-sync-actions">
              <button
                type="button"
                className="mora-primary-btn"
                disabled={ankiBusy}
                onClick={() => void handleImportAnki()}
              >
                <Upload size={14} strokeWidth={1.7} />
                <span>{ankiBusy ? '处理中…' : '导入词表'}</span>
              </button>
            </div>

            {ankiFeedback && (
              <p
                className={`mora-status-feedback ${ankiFeedback.kind === 'ok' ? 'is-good' : 'is-error'}`}
              >
                {ankiFeedback.text}
              </p>
            )}
          </section>
        </div>
      </div>
    );
  }

  if (subPage === 'sync') {
    return (
      <div className="mora-page-container">
        <header className="mora-page-header is-subpage">
          <button
            type="button"
            className="mora-icon-btn"
            onClick={() => setSubPage('root')}
            aria-label="返回设置"
          >
            <ArrowLeft size={18} strokeWidth={1.7} />
          </button>
          <h1 className="mora-page-title">云同步</h1>
        </header>

        <div className="mora-settings-stack">
          <section className="mora-surface-card mora-sync-status-card" aria-label="同步状态">
            <div className="mora-sync-status-head">
              <div className="mora-sync-status-title-row">
                <Cloud
                  size={17}
                  strokeWidth={1.7}
                  className={`mora-sync-icon is-${syncSummary.tone}`}
                />
                <strong>{syncSummary.headline}</strong>
              </div>
              <button
                type="button"
                className="mora-subtle-btn"
                disabled={study.syncBusy || !study.syncConfig.enabled}
                onClick={() => void handleSyncNow()}
              >
                <RefreshCw
                  size={13}
                  strokeWidth={1.7}
                  className={study.syncBusy ? 'is-spin' : ''}
                />
                <span>{study.syncBusy ? '同步中…' : '立即同步'}</span>
              </button>
            </div>
            <p className="mora-sync-status-detail">{syncSummary.detail}</p>
          </section>

          <section className="mora-surface-card mora-grouped-list" aria-label="同步开关与频率">
            <div className="mora-setting-row">
              <span className="mora-row-label">启用云同步</span>
              <button
                type="button"
                role="switch"
                aria-checked={syncEnabled}
                className={`mora-switch ${syncEnabled ? 'is-on' : ''}`}
                onClick={() => setSyncEnabled((v) => !v)}
              >
                <span className="mora-switch-thumb" />
              </button>
            </div>

            <div className="mora-setting-row">
              <span className="mora-row-label">同步方式</span>
              <div className="mora-seg-control">
                {SYNC_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={syncMode === opt.id ? 'is-active' : ''}
                    onClick={() => setSyncMode(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section className="mora-surface-card mora-adv-section" aria-label="服务器与账号">
            <div className="mora-adv-head">
              <strong>同步服务器（坚果云 / 兼容网盘）</strong>
              <span className="mora-sync-secure-tag">
                <ShieldCheck size={13} strokeWidth={1.8} />
                <span>系统凭据加密存储</span>
              </span>
            </div>

            <label className="mora-form-field">
              <span className="mora-form-label">服务器地址</span>
              <input
                type="url"
                className="mora-text-input"
                value={syncUrl}
                onChange={(e) => setSyncUrl(e.target.value)}
                placeholder={DEFAULT_WEBDAV_URL}
              />
            </label>

            <label className="mora-form-field">
              <span className="mora-form-label">账号（邮箱）</span>
              <input
                type="text"
                className="mora-text-input"
                value={syncUser}
                onChange={(e) => setSyncUser(e.target.value)}
                placeholder="name@example.com"
              />
            </label>

            <label className="mora-form-field">
              <span className="mora-form-label">应用专用密码</span>
              <input
                type="password"
                className="mora-text-input"
                value={syncPassword}
                onChange={(e) => setSyncPassword(e.target.value)}
                placeholder={
                  study.syncConfig.hasStoredPassword
                    ? '已安全保存，如需更换请输入新密码'
                    : '请输入坚果云应用密码'
                }
              />
            </label>

            <div className="mora-sync-actions">
              <button
                type="button"
                className="mora-subtle-btn"
                disabled={testingConn}
                onClick={() => void handleTestSync()}
              >
                <span>{testingConn ? '测试中…' : '测试连接'}</span>
              </button>

              {study.syncConfig.hasStoredPassword && (
                <button
                  type="button"
                  className="mora-subtle-btn"
                  onClick={() => {
                    void study.clearSyncPassword();
                    setSyncFeedback({ kind: 'ok', text: '已清除保存的密码' });
                  }}
                >
                  <Trash2 size={13} strokeWidth={1.7} />
                  <span>清除密码</span>
                </button>
              )}

              <button
                type="button"
                className="mora-primary-btn"
                onClick={() => void handleSaveSync()}
              >
                <span>保存设置</span>
              </button>
            </div>

            {syncFeedback && (
              <div className={`mora-import-feedback is-${syncFeedback.kind}`}>
                <div>{syncFeedback.text}</div>
              </div>
            )}
          </section>
        </div>
      </div>
    );
  }

  if (subPage === 'theme') {
    return (
      <div className="mora-page-container">
        <header className="mora-page-header is-subpage">
          <button
            type="button"
            className="mora-icon-btn"
            onClick={() => setSubPage('root')}
            aria-label="返回设置"
          >
            <ArrowLeft size={18} strokeWidth={1.7} />
          </button>
          <h1 className="mora-page-title">自定义主题包</h1>
        </header>

        <div className="mora-settings-stack">
          <section className="mora-surface-card mora-adv-section">
            <div className="mora-adv-head">
              <strong>对比度校验（WCAG AA）</strong>
              <span className={`mora-audit-badge ${audit.passed ? 'is-pass' : 'is-warn'}`}>
                {audit.passed ? '全部通过' : '需调整'}
              </span>
            </div>
            <div className="mora-audit-grid">
              {audit.items.map((item) => (
                <div key={item.pair} className="mora-audit-item">
                  <span>{item.pair}</span>
                  <strong className={item.pass ? 'is-pass' : 'is-warn'}>{item.ratio}:1</strong>
                </div>
              ))}
            </div>

            {isGlass && glassSolution && (
              <div className="mora-alpha-control">
                <div className="mora-alpha-head">
                  <span>磨砂蒙层透明度</span>
                  <strong>{Math.round(glassSolution.scrimAlpha * 100)}%</strong>
                </div>
                <input
                  type="range"
                  min={0.36}
                  max={0.88}
                  step={0.02}
                  value={manualGlassAlpha ?? glassSolution.scrimAlpha}
                  onChange={(e) => setManualGlassAlpha(Number(e.target.value))}
                  aria-label="磨砂蒙层透明度"
                />
                {manualGlassAlpha !== null && (
                  <button
                    type="button"
                    className="mora-subtle-btn"
                    onClick={() => setManualGlassAlpha(null)}
                  >
                    恢复自动计算
                  </button>
                )}
              </div>
            )}
          </section>

          <section className="mora-surface-card mora-adv-section">
            <div className="mora-adv-head">
              <strong>导入 / 导出 JSON（Schema v1）</strong>
              <div className="mora-adv-actions">
                <button type="button" className="mora-subtle-btn" onClick={handleCopyCurrent}>
                  <Copy size={13} strokeWidth={1.7} />
                  <span>{copied ? '已复制' : '导出当前'}</span>
                </button>
                <button
                  type="button"
                  className="mora-subtle-btn"
                  onClick={() => {
                    setJsonInput(SAMPLE_CUSTOM_THEME_JSON);
                    setImportFeedback(null);
                  }}
                >
                  填入示例
                </button>
              </div>
            </div>

            <textarea
              className="mora-json-editor"
              rows={11}
              value={jsonInput}
              onChange={(e) => setJsonInput(e.target.value)}
              spellCheck={false}
            />

            <div className="mora-adv-footer">
              <button type="button" className="mora-primary-btn" onClick={handleImport}>
                <Upload size={14} strokeWidth={1.7} />
                <span>校验并导入主题</span>
              </button>
            </div>

            {importFeedback && (
              <div className={`mora-import-feedback is-${importFeedback.kind}`}>
                {importFeedback.lines.map((line) => (
                  <div key={line}>{line}</div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    );
  }

  return (
    <div className="mora-page-container">
      <header className="mora-page-header">
        <h1 className="mora-page-title">外观与设置</h1>
      </header>

      <div className="mora-settings-stack">
        <section className="mora-surface-card mora-appearance-card" aria-label="主题外观">
          <div className="mora-theme-swatches">
            {themes.map((theme) => {
              const active = theme.id === activeTheme.id;
              const swatchBg =
                theme.mode === 'wallpaper-glass'
                  ? theme.id === 'glass-dusk'
                    ? 'linear-gradient(135deg, #27374d 0%, #151c27 100%)'
                    : 'linear-gradient(135deg, #ece5d8 0%, #9db0a6 100%)'
                  : theme.colors.bgCanvas;
              return (
                <button
                  key={theme.id}
                  type="button"
                  className={`mora-swatch-btn ${active ? 'is-active' : ''}`}
                  onClick={() => setThemeById(theme.id)}
                >
                  <span className="mora-swatch-circle" style={{ background: swatchBg }}>
                    {active && (
                      <span className="mora-swatch-check">
                        <Check size={12} strokeWidth={2.4} />
                      </span>
                    )}
                  </span>
                  <span className="mora-swatch-name">{theme.name}</span>
                </button>
              );
            })}
          </div>

          {isGlass && (
            <div className="mora-wallpaper-row">
              <span className="mora-row-label">背景光影</span>
              <div className="mora-wp-dots">
                {WALLPAPER_PRESETS.map((wp) => (
                  <button
                    key={wp.id}
                    type="button"
                    className={`mora-wp-dot ${activeWallpaper.id === wp.id ? 'is-active' : ''}`}
                    style={{ background: wp.cssBackdrop }}
                    onClick={() => setWallpaperId(wp.id)}
                    title={wp.name}
                    aria-label={wp.name}
                  />
                ))}
              </div>
            </div>
          )}
        </section>

        <section className="mora-surface-card mora-grouped-list" aria-label="排版设置">
          <div className="mora-setting-row">
            <span className="mora-row-label">词头字体</span>
            <div className="mora-seg-control">
              <button
                type="button"
                className={fontStyle === 'sans' ? 'is-active' : ''}
                onClick={() => setFontStyle('sans')}
              >
                现代
              </button>
              <button
                type="button"
                className={fontStyle === 'serif' ? 'is-active' : ''}
                onClick={() => setFontStyle('serif')}
              >
                书卷
              </button>
            </div>
          </div>

          <div className="mora-setting-row">
            <span className="mora-row-label">词头字号</span>
            <div className="mora-seg-control">
              <button
                type="button"
                className={wordSize === 'normal' ? 'is-active' : ''}
                onClick={() => setWordSize('normal')}
              >
                标准
              </button>
              <button
                type="button"
                className={wordSize === 'large' ? 'is-active' : ''}
                onClick={() => setWordSize('large')}
              >
                偏大
              </button>
            </div>
          </div>
        </section>

        <section className="mora-surface-card mora-grouped-list" aria-label="学习偏好">
          <div className="mora-setting-row">
            <span className="mora-row-label">默认发音</span>
            <div className="mora-seg-control">
              <button
                type="button"
                className={accentMode === 'us' ? 'is-active' : ''}
                onClick={() => setAccentMode('us')}
              >
                美音
              </button>
              <button
                type="button"
                className={accentMode === 'uk' ? 'is-active' : ''}
                onClick={() => setAccentMode('uk')}
              >
                英音
              </button>
            </div>
          </div>

          <div className="mora-setting-row">
            <span className="mora-row-label">揭晓时拆分音节</span>
            <button
              type="button"
              role="switch"
              aria-checked={showSyllablesOnReveal}
              className={`mora-switch ${showSyllablesOnReveal ? 'is-on' : ''}`}
              onClick={toggleSyllablesOnReveal}
            >
              <span className="mora-switch-thumb" />
            </button>
          </div>

          <div className="mora-setting-row">
            <span className="mora-row-label">每组词数</span>
            <div className="mora-seg-control">
              {GROUP_OPTIONS.map((n) => (
                <button
                  key={n}
                  type="button"
                  className={groupSize === n ? 'is-active' : ''}
                  onClick={() => setGroupSize(n)}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>

          <div className="mora-setting-row">
            <span className="mora-row-label">复习节奏</span>
            <div className="mora-seg-control">
              {PACE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={memoryPace === opt.id ? 'is-active' : ''}
                  onClick={() => setMemoryPace(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </section>

        {study.runtimeMode === 'tauri-db' && (
          <section className="mora-surface-card mora-grouped-list" aria-label="离线资源">
            <div className="mora-setting-row">
              <span className="mora-row-label">本地词典</span>
              <span className="mora-list-meta">
                {study.wordsDb
                  ? `${study.wordbooks[0]?.total.toLocaleString() ?? 6559} 词已就绪`
                  : '未检测到离线词典'}
              </span>
            </div>
            <div className="mora-setting-row">
              <span className="mora-row-label">离线语音包</span>
              <span className="mora-list-meta">
                {study.audioPacks.length > 0
                  ? study.audioPacks
                      .map((p) => `${p.packId}（${p.entryCount.toLocaleString()} 条）`)
                      .join('、')
                  : '使用系统朗读'}
              </span>
            </div>
          </section>
        )}

        <section className="mora-surface-card mora-grouped-list" aria-label="更多设置">
          <button type="button" className="mora-list-row" onClick={() => setSubPage('sync')}>
            <span>云同步</span>
            <span className="mora-list-row-right">
              <span className="mora-list-meta">
                {study.syncConfig.enabled ? '已开启' : '未开启'}
              </span>
              <ChevronRight size={15} strokeWidth={1.65} />
            </span>
          </button>

          <button type="button" className="mora-list-row" onClick={() => setSubPage('tools')}>
            <span>数据与工具</span>
            <span className="mora-list-row-right">
              <span className="mora-list-meta">导入导出 · 校准 · 传包</span>
              <ChevronRight size={15} strokeWidth={1.65} />
            </span>
          </button>

          <button type="button" className="mora-list-row" onClick={() => setShowHotkeysModal(true)}>
            <span>键盘快捷键</span>
            <ChevronRight size={15} strokeWidth={1.65} className="mora-list-meta" />
          </button>

          <button type="button" className="mora-list-row" onClick={() => setSubPage('theme')}>
            <span>自定义主题包</span>
            <span className="mora-list-row-right">
              <span className="mora-list-meta">导入 / 校验</span>
              <ChevronRight size={15} strokeWidth={1.65} />
            </span>
          </button>
        </section>
      </div>
    </div>
  );
}
