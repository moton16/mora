import {
  CATALOG_SOURCE_PRESETS,
  type CatalogAudioPack,
  type CatalogDictionaryPack,
  type CatalogSourceConfig,
  type CatalogSourcePresetId,
  DEFAULT_CATALOG_SOURCE,
  DEFAULT_RESOURCE_CATALOG,
  formatResourceSize,
  parseResourceCatalog,
  type ResourceCatalogV1,
  resolveCatalogAssetUrl,
  resolveWordbookPackages,
} from '@mora/core/catalog';
import { auditThemeContrast, exportThemeJson } from '@mora/core/theme';
import {
  ArrowLeft,
  BookOpen,
  Check,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  FolderOpen,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Trash2,
  Upload,
  Volume2,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { SAMPLE_CUSTOM_THEME_JSON } from '../data/sampleWords.ts';
import { useMoraStudyStore } from '../engine/useMoraStudyStore.ts';
import {
  isTauriRuntime,
  listenDownloadProgress,
  type TauriDownloadProgressEvent,
  tauriCancelDownload,
  tauriDeleteAudioPack,
  tauriDownloadOfflineAsset,
  tauriExportAnki,
  tauriExportObsidian,
  tauriFetchCatalogJson,
  tauriImportAnki,
  tauriImportOfflineAsset,
  tauriPickFolder,
  tauriPickOpenFile,
  tauriPickSaveFile,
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
import {
  AboutMaintenanceSubPage,
  LocalDictsSubPage,
  McpAssistantSubPage,
} from './SettingsExtraPages.tsx';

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

type SettingsSubPage = 'root' | 'catalog' | 'theme' | 'sync' | 'tools' | 'mcp' | 'dicts' | 'about';

const CATALOG_SOURCE_STORAGE_KEY = 'mora.catalogSource.v1';

function loadSavedCatalogSource(): CatalogSourceConfig {
  try {
    const raw = window.localStorage.getItem(CATALOG_SOURCE_STORAGE_KEY);
    if (!raw) return DEFAULT_CATALOG_SOURCE;
    const parsed = JSON.parse(raw) as Partial<CatalogSourceConfig>;
    if (
      parsed.sourceId === 'github_direct' ||
      parsed.sourceId === 'mirror_ghfast' ||
      parsed.sourceId === 'mirror_ghproxy' ||
      parsed.sourceId === 'custom'
    ) {
      return {
        sourceId: parsed.sourceId,
        customBaseUrl: typeof parsed.customBaseUrl === 'string' ? parsed.customBaseUrl : '',
      };
    }
  } catch {
    // ignore storage failures
  }
  return DEFAULT_CATALOG_SOURCE;
}

function saveCatalogSource(cfg: CatalogSourceConfig): void {
  try {
    window.localStorage.setItem(CATALOG_SOURCE_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage failures
  }
}

function formatBytesMb(bytes: number): string {
  return formatResourceSize(bytes);
}

export function SettingsView() {
  const themes = useMoraUiStore((s) => s.themes);
  const activeTheme = useMoraUiStore(selectActiveTheme);
  const activeWallpaper = useMoraUiStore(selectActiveWallpaper);
  const manualGlassAlpha = useMoraUiStore((s) => s.manualGlassAlpha);
  const accentMode = useMoraUiStore((s) => s.accentMode);
  const showSyllablesOnReveal = useMoraUiStore((s) => s.showSyllablesOnReveal);
  const soundEffectsEnabled = useMoraUiStore((s) => s.soundEffectsEnabled);
  const autoPlayAudio = useMoraUiStore((s) => s.autoPlayAudio);
  const reducedMotion = useMoraUiStore((s) => s.reducedMotion);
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
  const setSoundEffectsEnabled = useMoraUiStore((s) => s.setSoundEffectsEnabled);
  const setAutoPlayAudio = useMoraUiStore((s) => s.setAutoPlayAudio);
  const setReducedMotion = useMoraUiStore((s) => s.setReducedMotion);
  const setFontStyle = useMoraUiStore((s) => s.setFontStyle);
  const setWordSize = useMoraUiStore((s) => s.setWordSize);
  const setGroupSize = useMoraUiStore((s) => s.setGroupSize);
  const setMemoryPace = useMoraUiStore((s) => s.setMemoryPace);
  const setActiveBookIdUi = useMoraUiStore((s) => s.setActiveBookId);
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

  // Catalog & offline packs state
  const [catalog, setCatalog] = useState<ResourceCatalogV1>(DEFAULT_RESOURCE_CATALOG);
  const [catalogSource, setCatalogSource] = useState<CatalogSourceConfig>(loadSavedCatalogSource);
  const [catalogRefreshing, setCatalogRefreshing] = useState(false);
  const [downloadBusyId, setDownloadBusyId] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<TauriDownloadProgressEvent | null>(null);
  const [showLocalImport, setShowLocalImport] = useState(false);
  const [assetPath, setAssetPath] = useState('');
  const [assetBusy, setAssetBusy] = useState(false);
  const [assetFeedback, setAssetFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    null,
  );

  const [obsVaultPath, setObsVaultPath] = useState('');
  const [obsSubfolder, setObsSubfolder] = useState('Mora Archive');
  const [obsBusy, setObsBusy] = useState(false);
  const [obsFeedback, setObsFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    null,
  );

  const [ankiFormat, setAnkiFormat] = useState<'apkg' | 'csv'>('apkg');
  const [ankiOutPath, setAnkiOutPath] = useState('');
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

  // Dynamic default export path based on real `dataDirPath` (never hardcoded D:\MoraData!)
  useEffect(() => {
    if (!ankiOutPath && study.dataDirPath) {
      const sep = study.dataDirPath.endsWith('\\') || study.dataDirPath.endsWith('/') ? '' : '\\';
      setAnkiOutPath(`${study.dataDirPath}${sep}mora-export.${ankiFormat}`);
    }
  }, [ankiOutPath, study.dataDirPath, ankiFormat]);

  useEffect(() => {
    if (subPage !== 'catalog' || !isTauriRuntime()) return;
    let dispose: (() => void) | null = null;
    void listenDownloadProgress((ev) => {
      setDownloadProgress(ev);
    }).then((unlisten) => {
      dispose = unlisten;
    });
    return () => {
      dispose?.();
    };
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

  const updateCatalogSource = (next: CatalogSourceConfig) => {
    setCatalogSource(next);
    saveCatalogSource(next);
  };

  const handleRefreshCatalog = async () => {
    setCatalogRefreshing(true);
    setAssetFeedback(null);
    try {
      const url = resolveCatalogAssetUrl(catalogSource, 'catalog.json');
      let jsonText: string;
      if (isTauriRuntime()) {
        jsonText = await tauriFetchCatalogJson(url);
      } else {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`拉取清单失败（状态码 ${res.status}）`);
        jsonText = await res.text();
      }
      const parsed = parseResourceCatalog(JSON.parse(jsonText));
      setCatalog(parsed);
      setAssetFeedback({
        kind: 'ok',
        text: `已更新词书清单，共 ${parsed.wordbooks.length} 本词书`,
      });
    } catch (err) {
      setAssetFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : '拉取词书清单失败，可切换下载线路重试',
      });
    } finally {
      setCatalogRefreshing(false);
    }
  };

  const handleDownloadDictionary = async (dictPack: CatalogDictionaryPack, bookId?: string) => {
    if (!isTauriRuntime()) {
      setAssetFeedback({ kind: 'error', text: '请在桌面端应用中下载离线词书' });
      return;
    }
    setDownloadBusyId(dictPack.id);
    setDownloadProgress(null);
    setAssetFeedback(null);
    try {
      const url = resolveCatalogAssetUrl(catalogSource, dictPack.fileName);
      const res = await tauriDownloadOfflineAsset({
        kind: 'words_db',
        id: dictPack.id,
        url,
        expectedSha256: dictPack.sha256,
        expectedSizeBytes: dictPack.sizeBytes,
      });
      await study.reloadOfflineAssets();
      if (bookId) {
        setActiveBookIdUi(bookId);
        await study.selectWordbook(bookId);
      }
      setAssetFeedback({
        kind: 'ok',
        text: `词书已下载就绪（${res.entryCount.toLocaleString()} 词，${formatBytesMb(res.fileSizeBytes)}）`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAssetFeedback({
        kind: msg.includes('DOWNLOAD_CANCELLED') ? 'ok' : 'error',
        text: msg.includes('DOWNLOAD_CANCELLED') ? '已取消下载，未完成文件已清理。' : msg,
      });
    } finally {
      setDownloadBusyId(null);
      setDownloadProgress(null);
    }
  };

  const handleDownloadAudioPack = async (audioPack: CatalogAudioPack) => {
    if (!isTauriRuntime()) {
      setAssetFeedback({ kind: 'error', text: '请在桌面端应用中下载离线语音包' });
      return;
    }
    setDownloadBusyId(audioPack.packId);
    setDownloadProgress(null);
    setAssetFeedback(null);
    try {
      const url = resolveCatalogAssetUrl(catalogSource, audioPack.fileName);
      const res = await tauriDownloadOfflineAsset({
        kind: 'mpack',
        id: audioPack.packId,
        url,
        expectedSha256: audioPack.sha256,
        expectedSizeBytes: audioPack.sizeBytes,
      });
      await study.reloadOfflineAssets();
      setAssetFeedback({
        kind: 'ok',
        text: `已下载「${audioPack.name}」（${res.entryCount.toLocaleString()} 条，${formatBytesMb(res.fileSizeBytes)}）`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAssetFeedback({
        kind: msg.includes('DOWNLOAD_CANCELLED') ? 'ok' : 'error',
        text: msg.includes('DOWNLOAD_CANCELLED') ? '已取消下载，未完成文件已清理。' : msg,
      });
    } finally {
      setDownloadBusyId(null);
      setDownloadProgress(null);
    }
  };

  const handleDownloadBookWithAudio = async (bookId: string) => {
    const resolved = resolveWordbookPackages(catalog, bookId);
    if (!resolved) return;
    if (!study.wordsDb) {
      await handleDownloadDictionary(resolved.dictionaryPack, bookId);
    }
    if (
      resolved.audioPack &&
      !study.audioPacks.some((p) => p.packId === resolved.audioPack?.packId)
    ) {
      await handleDownloadAudioPack(resolved.audioPack);
    }
  };

  const handleRemoveAudioPack = async (packId: string) => {
    if (!isTauriRuntime()) return;
    setDownloadBusyId(packId);
    setAssetFeedback(null);
    try {
      await tauriDeleteAudioPack(packId);
      await study.reloadOfflineAssets();
      setAssetFeedback({ kind: 'ok', text: '已移除离线语音包并释放存储空间' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAssetFeedback({
        kind: msg.includes('DOWNLOAD_CANCELLED') ? 'ok' : 'error',
        text: msg.includes('DOWNLOAD_CANCELLED') ? '已取消下载，未完成文件已清理。' : msg,
      });
    } finally {
      setDownloadBusyId(null);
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
      setAssetPath('');
      setAssetFeedback({
        kind: 'ok',
        text:
          res.kind === 'mpack'
            ? `已导入语音包 ${res.id}（${res.entryCount.toLocaleString()} 条，${formatBytesMb(res.fileSizeBytes)}）`
            : `已更新本地词典（${res.entryCount.toLocaleString()} 词，${formatBytesMb(res.fileSizeBytes)}）`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAssetFeedback({
        kind: msg.includes('DOWNLOAD_CANCELLED') ? 'ok' : 'error',
        text: msg.includes('DOWNLOAD_CANCELLED') ? '已取消下载，未完成文件已清理。' : msg,
      });
    } finally {
      setAssetBusy(false);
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

  if (subPage === 'about') {
    return <AboutMaintenanceSubPage onBack={() => setSubPage('root')} />;
  }

  if (subPage === 'mcp') {
    return <McpAssistantSubPage onBack={() => setSubPage('root')} />;
  }

  if (subPage === 'dicts') {
    return <LocalDictsSubPage onBack={() => setSubPage('root')} />;
  }

  if (subPage === 'catalog') {
    const installedPackIds = new Set(study.audioPacks.map((p) => p.packId));
    const hasDict = Boolean(study.wordsDb);
    const sourceOptions: readonly { id: CatalogSourcePresetId; label: string }[] = [
      ...CATALOG_SOURCE_PRESETS.map((p) => ({ id: p.id as CatalogSourcePresetId, label: p.label })),
      { id: 'custom', label: '自定义' },
    ];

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
          <h1 className="mora-page-title">词书与离线语音</h1>
        </header>

        <div className="mora-settings-stack">
          <section className="mora-surface-card mora-tool-section-card" aria-label="下载线路">
            <div className="mora-tool-section-head">
              <h2 className="mora-tool-section-title">下载线路</h2>
              <button
                type="button"
                className="mora-subtle-btn"
                disabled={catalogRefreshing || downloadBusyId !== null}
                onClick={() => void handleRefreshCatalog()}
              >
                <RefreshCw
                  size={13}
                  strokeWidth={1.7}
                  className={catalogRefreshing ? 'is-spin' : ''}
                />
                <span>{catalogRefreshing ? '刷新中…' : '刷新清单'}</span>
              </button>
            </div>
            <div className="mora-seg-control mora-catalog-source-seg">
              {sourceOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={catalogSource.sourceId === opt.id ? 'is-active' : ''}
                  onClick={() => updateCatalogSource({ ...catalogSource, sourceId: opt.id })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {catalogSource.sourceId === 'custom' && (
              <label className="mora-form-field">
                <span className="mora-form-label">自定义镜像或对象存储基址</span>
                <input
                  type="url"
                  className="mora-text-input"
                  value={catalogSource.customBaseUrl}
                  onChange={(e) =>
                    updateCatalogSource({ ...catalogSource, customBaseUrl: e.target.value })
                  }
                  placeholder="例如 https://your-cdn.example.com/mora/data-v1"
                />
              </label>
            )}
            <p className="mora-tool-hint">
              词书与配套语音均支持断网使用；如直连较慢，可直接切换镜像线路。存储目录：
              {study.dataDirPath ?? '尚未配置'}。
            </p>
          </section>

          {downloadProgress && downloadBusyId && (
            <section className="mora-surface-card mora-tool-section-card" aria-label="下载进度">
              <div className="mora-tool-section-head">
                <strong className="mora-tool-section-title">
                  {downloadProgress.kind === 'words_db'
                    ? '正在下载离线词典…'
                    : '正在下载离线语音包…'}
                </strong>
                <div className="mora-catalog-audio-btns">
                  <span className="mora-list-meta">
                    {formatBytesMb(downloadProgress.bytesWritten)} /{' '}
                    {formatBytesMb(downloadProgress.totalBytes)} · {downloadProgress.percent}%
                  </span>
                  <button
                    type="button"
                    className="mora-subtle-btn"
                    onClick={() => void tauriCancelDownload(downloadBusyId).catch(() => undefined)}
                  >
                    <Square size={12} strokeWidth={1.8} />
                    <span>取消下载</span>
                  </button>
                </div>
              </div>
              <div className="mora-catalog-progress-track">
                <div
                  className="mora-catalog-progress-fill"
                  style={{ width: `${downloadProgress.percent}%` }}
                />
              </div>
            </section>
          )}

          {assetFeedback && (
            <p
              className={`mora-status-feedback ${assetFeedback.kind === 'ok' ? 'is-good' : 'is-error'}`}
            >
              {assetFeedback.text}
            </p>
          )}

          <section className="mora-surface-card mora-tool-section-card" aria-label="词书列表">
            <div className="mora-tool-section-head">
              <div className="mora-sync-status-title-row">
                <BookOpen size={16} strokeWidth={1.7} className="mora-list-icon" />
                <h2 className="mora-tool-section-title">词书目录</h2>
              </div>
              <span className="mora-list-meta">{hasDict ? '离线词典已就绪' : '未下载词典'}</span>
            </div>

            <div className="mora-catalog-list">
              {catalog.wordbooks.map((book) => {
                const resolved = resolveWordbookPackages(catalog, book.id);
                const audioPack = resolved?.audioPack ?? null;
                const audioInstalled = audioPack ? installedPackIds.has(audioPack.packId) : false;
                const isActive = study.activeBookId === book.id;
                const isBusy = downloadBusyId !== null;

                return (
                  <div key={book.id} className="mora-catalog-item">
                    <div className="mora-catalog-item-head">
                      <div>
                        <div className="mora-catalog-item-title-row">
                          <strong>{book.name}</strong>
                          {book.entryType === 'phrase' && (
                            <span className="mora-entry-badge">短语</span>
                          )}
                          {isActive && <span className="mora-catalog-badge is-active">在学中</span>}
                        </div>
                        <p className="mora-catalog-item-desc">{book.description}</p>
                        {(book.source || book.license) && (
                          <p className="mora-catalog-item-desc">
                            来源：{book.source ?? 'ECDICT'} · 许可：{book.license ?? 'MIT'}
                            {book.year ? ` · ${book.year}` : ''}
                            {book.inclusionRule ? ` · ${book.inclusionRule}` : ''}
                          </p>
                        )}
                      </div>
                      <span className="mora-list-meta">{book.wordCount.toLocaleString()} 词</span>
                    </div>

                    <div className="mora-catalog-item-actions">
                      {!hasDict && resolved ? (
                        <>
                          <button
                            type="button"
                            className="mora-primary-btn"
                            disabled={isBusy}
                            onClick={() =>
                              void handleDownloadDictionary(resolved.dictionaryPack, book.id)
                            }
                          >
                            <Download size={14} strokeWidth={1.7} />
                            <span>
                              下载词书（{formatBytesMb(resolved.dictionaryPack.sizeBytes)}）
                            </span>
                          </button>
                          {audioPack && (
                            <button
                              type="button"
                              className="mora-subtle-btn"
                              disabled={isBusy}
                              onClick={() => void handleDownloadBookWithAudio(book.id)}
                            >
                              <span>含配套语音</span>
                            </button>
                          )}
                        </>
                      ) : !isActive ? (
                        <button
                          type="button"
                          className="mora-subtle-btn"
                          onClick={() => {
                            setActiveBookIdUi(book.id);
                            void study.selectWordbook(book.id);
                          }}
                        >
                          <span>设为在学</span>
                        </button>
                      ) : null}
                    </div>

                    {audioPack && (
                      <div className="mora-catalog-audio-row">
                        <div className="mora-catalog-audio-meta">
                          <Volume2 size={14} strokeWidth={1.7} className="mora-list-icon" />
                          <span>
                            配套离线语音 · {formatBytesMb(audioPack.sizeBytes)}（含美/英音与例句）
                          </span>
                        </div>
                        {audioInstalled ? (
                          <div className="mora-catalog-audio-btns">
                            <span className="mora-catalog-badge is-good">已配套</span>
                            <button
                              type="button"
                              className="mora-subtle-btn"
                              disabled={isBusy}
                              onClick={() => void handleRemoveAudioPack(audioPack.packId)}
                            >
                              <Trash2 size={13} strokeWidth={1.7} />
                              <span>移除</span>
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="mora-subtle-btn"
                            disabled={isBusy}
                            onClick={() => void handleDownloadAudioPack(audioPack)}
                          >
                            <Download size={13} strokeWidth={1.7} />
                            <span>
                              {downloadBusyId === audioPack.packId ? '下载中…' : '下载语音'}
                            </span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          <section className="mora-surface-card mora-grouped-list" aria-label="本机离线导入">
            <button
              type="button"
              className="mora-list-row"
              onClick={() => setShowLocalImport((v) => !v)}
            >
              <span>从本机文件导入（无网兜底）</span>
              <span className="mora-list-meta">{showLocalImport ? '收起' : '展开'}</span>
            </button>

            {showLocalImport && (
              <div className="mora-tool-section-card">
                <label className="mora-form-field">
                  <span className="mora-form-label">本地文件路径（.mpack 或 words.db）</span>
                  <div className="mora-inline-form-row">
                    <input
                      type="text"
                      className="mora-text-input"
                      value={assetPath}
                      onChange={(e) => setAssetPath(e.target.value)}
                      placeholder="点击右侧选择 .mpack 或 words.db 文件"
                    />
                    <button
                      type="button"
                      className="mora-subtle-btn"
                      onClick={() => {
                        void tauriPickOpenFile([
                          { name: 'Mora 离线资源', extensions: ['mpack', 'db'] },
                        ]).then((p) => {
                          if (p) setAssetPath(p);
                        });
                      }}
                    >
                      <FolderOpen size={14} strokeWidth={1.7} />
                      <span>浏览</span>
                    </button>
                  </div>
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
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    );
  }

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

          {/* 2. Obsidian export */}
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
              <div className="mora-inline-form-row">
                <input
                  type="text"
                  className="mora-text-input"
                  value={obsVaultPath}
                  onChange={(e) => setObsVaultPath(e.target.value)}
                  placeholder="选择本地 Obsidian 知识库文件夹"
                />
                <button
                  type="button"
                  className="mora-subtle-btn"
                  onClick={() => {
                    void tauriPickFolder().then((p) => {
                      if (p) setObsVaultPath(p);
                    });
                  }}
                >
                  <FolderOpen size={14} strokeWidth={1.7} />
                  <span>浏览</span>
                </button>
              </div>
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
              <div className="mora-inline-form-row">
                <input
                  type="text"
                  className="mora-text-input"
                  value={ankiOutPath}
                  onChange={(e) => setAnkiOutPath(e.target.value)}
                  placeholder="选择保存位置"
                />
                <button
                  type="button"
                  className="mora-subtle-btn"
                  onClick={() => {
                    void tauriPickSaveFile(`mora-export.${ankiFormat}`, [
                      {
                        name: ankiFormat === 'apkg' ? 'Anki 词牌' : 'CSV 词表',
                        extensions: [ankiFormat],
                      },
                    ]).then((p) => {
                      if (p) setAnkiOutPath(p);
                    });
                  }}
                >
                  <FolderOpen size={14} strokeWidth={1.7} />
                  <span>浏览</span>
                </button>
              </div>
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
              <div className="mora-inline-form-row">
                <input
                  type="text"
                  className="mora-text-input"
                  value={ankiInPath}
                  onChange={(e) => setAnkiInPath(e.target.value)}
                  placeholder="选择 .apkg、.csv 或 .tsv 文件"
                />
                <button
                  type="button"
                  className="mora-subtle-btn"
                  onClick={() => {
                    void tauriPickOpenFile([
                      { name: '词表 / Anki 文件', extensions: ['apkg', 'csv', 'tsv', 'txt'] },
                    ]).then((p) => {
                      if (p) setAnkiInPath(p);
                    });
                  }}
                >
                  <FolderOpen size={14} strokeWidth={1.7} />
                  <span>浏览</span>
                </button>
              </div>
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

          <div className="mora-setting-row">
            <span className="mora-row-label">自动朗读单词</span>
            <button
              type="button"
              role="switch"
              aria-checked={autoPlayAudio}
              className={`mora-switch ${autoPlayAudio ? 'is-on' : ''}`}
              onClick={() => setAutoPlayAudio(!autoPlayAudio)}
            >
              <span className="mora-switch-thumb" />
            </button>
          </div>

          <div className="mora-setting-row">
            <span className="mora-row-label">按键音效</span>
            <button
              type="button"
              role="switch"
              aria-checked={soundEffectsEnabled}
              className={`mora-switch ${soundEffectsEnabled ? 'is-on' : ''}`}
              onClick={() => setSoundEffectsEnabled(!soundEffectsEnabled)}
            >
              <span className="mora-switch-thumb" />
            </button>
          </div>

          <div className="mora-setting-row">
            <span className="mora-row-label">减弱动效</span>
            <button
              type="button"
              role="switch"
              aria-checked={reducedMotion}
              className={`mora-switch ${reducedMotion ? 'is-on' : ''}`}
              onClick={() => setReducedMotion(!reducedMotion)}
            >
              <span className="mora-switch-thumb" />
            </button>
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
          <button type="button" className="mora-list-row" onClick={() => setSubPage('catalog')}>
            <span>词书与离线语音</span>
            <span className="mora-list-row-right">
              <span className="mora-list-meta">
                {study.audioPacks.length > 0
                  ? `${study.audioPacks.length} 个语音包已配套`
                  : '下载词书与语音'}
              </span>
              <ChevronRight size={15} strokeWidth={1.65} />
            </span>
          </button>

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
              <span className="mora-list-meta">校准 · Obsidian · Anki</span>
              <ChevronRight size={15} strokeWidth={1.65} />
            </span>
          </button>

          <button type="button" className="mora-list-row" onClick={() => setSubPage('mcp')}>
            <span>AI 助手与开放接口（MCP）</span>
            <span className="mora-list-row-right">
              <span className="mora-list-meta">配置 · Skill · HTTP 服务</span>
              <ChevronRight size={15} strokeWidth={1.65} />
            </span>
          </button>

          <button type="button" className="mora-list-row" onClick={() => setSubPage('dicts')}>
            <span>本地扩展词典</span>
            <span className="mora-list-row-right">
              <span className="mora-list-meta">BYOD · JSON / DSL / StarDict / MDX</span>
              <ChevronRight size={15} strokeWidth={1.65} />
            </span>
          </button>

          <button type="button" className="mora-list-row" onClick={() => setSubPage('about')}>
            <span>关于与数据维护</span>
            <span className="mora-list-row-right">
              <span className="mora-list-meta">备份 · PDF 词单 · 更新</span>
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
