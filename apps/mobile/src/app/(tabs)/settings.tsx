import {
  type CatalogAudioPack,
  type CatalogDictionaryPack,
  type CatalogSourceConfig,
  type CatalogSourcePresetId,
  DEFAULT_CATALOG_SOURCE,
  DEFAULT_RESOURCE_CATALOG,
  formatResourceSize,
  getCatalogSourceHint,
  getRecommendedCatalogSources,
  parseGitHubReleaseUpdate,
  type ResourceCatalogV1,
  resolveWordbookPackages,
  type UpdateCheckResult,
} from '@mora/core/catalog';
import { type PdfWordListLayout, renderWordListPdfHtml } from '@mora/core/export';
import { DAILY_NEW_GOAL_PRESETS, estimateCompletionDate, type WordOrder } from '@mora/core/fsrs';
import { PRESET_THEMES } from '@mora/core/theme';
import Constants from 'expo-constants';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  clearExternalTtsApiKey,
  DEFAULT_EXTERNAL_TTS_CONFIG,
  type ExternalTtsProvider,
  loadExternalTtsConfig,
  saveExternalTtsConfig,
} from '../../audio/ttsConfig.ts';
import { MoraIcon } from '../../components/MoraIcon.tsx';
import { MoraPressable } from '../../components/MoraPressable.tsx';
import { MoraSegmentedControl } from '../../components/MoraSegmentedControl.tsx';
import { MoraSwitch } from '../../components/MoraSwitch.tsx';
import { exportWordListEntriesForPdf } from '../../db/mobileRepo.ts';
import { type MemoryPace, useMobileStudyStore } from '../../store/useMobileStudyStore.ts';
import {
  type CatalogDownloadProgress,
  cancelActiveCatalogDownload,
  clearTtsCache,
  downloadAudioPack,
  downloadDictionaryPack,
  exportUserDbBackupFile,
  exportWordListHtmlFile,
  fetchRemoteCatalog,
  getOfflineStorageStats,
  loadMobileCatalogSource,
  type OfflineStorageStats,
  pickAndImportLocalOfflineFile,
  pickAndRestoreUserDbBackup,
  pickLocalWallpaperImage,
  pickTextFileForImport,
  saveMobileCatalogSource,
} from '../../sync/catalogDownload.ts';
import {
  DEFAULT_MOBILE_WEBDAV_URL,
  formatMobileSyncStatus,
  type MobileSyncMode,
} from '../../sync/mobileSyncService.ts';
import { getCardSurfaceStyle } from '../../theme/surfaceStyles.ts';
import {
  useMobileThemeStore,
  useMoraFonts,
  useMoraTheme,
  useMoraThemeSemantics,
} from '../../theme/ThemeProvider.tsx';
import { MOBILE_WALLPAPER_PRESETS } from '../../theme/wallpaperPresets.ts';

const PRESET_THEME_IDS = new Set(PRESET_THEMES.map((t) => t.id));
const APP_VERSION = Constants.expoConfig?.version ?? '0.1.0-alpha.1';
const GITHUB_RELEASES_API = 'https://api.github.com/repos/moton16/mora/releases?per_page=5';

const PACE_OPTIONS: readonly { value: MemoryPace; label: string }[] = [
  { value: 'relaxed', label: '轻松' },
  { value: 'balanced', label: '均衡' },
  { value: 'solid', label: '扎实' },
];

const ACCENT_OPTIONS: readonly { value: 'us' | 'uk'; label: string }[] = [
  { value: 'us', label: '美音' },
  { value: 'uk', label: '英音' },
];

const WORD_ORDER_OPTIONS: readonly { value: WordOrder; label: string }[] = [
  { value: 'freq', label: '考频' },
  { value: 'ord', label: '正序' },
  { value: 'random', label: '乱序' },
];

const GROUP_SIZE_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '5', label: '5' },
  { value: '10', label: '10' },
  { value: '15', label: '15' },
  { value: '20', label: '20' },
];

const WORD_SCALE_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '0.85', label: '小' },
  { value: '1', label: '标准' },
  { value: '1.15', label: '大' },
  { value: '1.3', label: '特大' },
];

const REVIEW_CAP_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '40', label: '40' },
  { value: '80', label: '80' },
  { value: '120', label: '120' },
  { value: '200', label: '200' },
];

const SYNC_MODE_OPTIONS: readonly { value: MobileSyncMode; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'manual', label: '仅手动' },
];

const TTS_PROVIDER_OPTIONS: readonly { value: ExternalTtsProvider; label: string }[] = [
  { value: 'none', label: '关闭' },
  { value: 'lan_kokoro', label: '局域网' },
  { value: 'azure', label: '微软语音' },
];

const CATALOG_SOURCE_OPTIONS: readonly { value: CatalogSourcePresetId; label: string }[] = [
  { value: 'mirror_ghfast', label: '镜像 1' },
  { value: 'mirror_ghproxy', label: '镜像 2' },
  { value: 'github_direct', label: '直连' },
  { value: 'custom', label: '自定义' },
];

const PDF_LAYOUT_OPTIONS: readonly { value: PdfWordListLayout; label: string }[] = [
  { value: 'bilingual', label: '中英' },
  { value: 'en-only', label: '仅英文' },
  { value: 'zh-only', label: '仅中文' },
  { value: 'two-column', label: '双栏' },
];

const PDF_SOURCE_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '__active__', label: '在学词书' },
  { value: '__starred__', label: '生词本' },
  { value: '__learned__', label: '全部已学' },
];

export default function SettingsScreen() {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();
  const themes = useMobileThemeStore((s) => s.themes);
  const activeThemeId = useMobileThemeStore((s) => s.activeThemeId);
  const wallpaperId = useMobileThemeStore((s) => s.wallpaperId);
  const customWallpaperUri = useMobileThemeStore((s) => s.customWallpaperUri);
  const setThemeById = useMobileThemeStore((s) => s.setThemeById);
  const setWallpaperId = useMobileThemeStore((s) => s.setWallpaperId);
  const setCustomWallpaper = useMobileThemeStore((s) => s.setCustomWallpaper);
  const clearCustomWallpaper = useMobileThemeStore((s) => s.clearCustomWallpaper);
  const importCustomTheme = useMobileThemeStore((s) => s.importCustomTheme);
  const removeCustomTheme = useMobileThemeStore((s) => s.removeCustomTheme);

  const fontRegular = fonts.sansRegular
    ? { fontFamily: fonts.sansRegular }
    : { fontWeight: '400' as const };
  const fontMedium = fonts.sansMedium
    ? { fontFamily: fonts.sansMedium }
    : { fontWeight: '500' as const };
  const fontSemiBold = fonts.sansSemiBold
    ? { fontFamily: fonts.sansSemiBold }
    : { fontWeight: '600' as const };

  const cardSurface = getCardSurfaceStyle(theme, semantics, { radius: theme.radius.card });
  const sheetSurface = getCardSurfaceStyle(theme, semantics, {
    radius: theme.radius.card,
    elevated: true,
  });

  const study = useMobileStudyStore();
  const [showCustomImport, setShowCustomImport] = useState(false);
  const [jsonInput, setJsonInput] = useState('');
  const [importMsg, setImportMsg] = useState<string | null>(null);

  // Wordbook catalog & companion audio pack download state
  const [showCatalogPanel, setShowCatalogPanel] = useState(true);
  const [catalog, setCatalog] = useState<ResourceCatalogV1>(DEFAULT_RESOURCE_CATALOG);
  const [catalogSource, setCatalogSource] = useState<CatalogSourceConfig>(DEFAULT_CATALOG_SOURCE);
  const [catalogRefreshing, setCatalogRefreshing] = useState(false);
  const [downloadBusyId, setDownloadBusyId] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<CatalogDownloadProgress | null>(null);
  const [catalogMsg, setCatalogMsg] = useState<string | null>(null);
  const [storageStats, setStorageStats] = useState<OfflineStorageStats | null>(null);

  // External TTS config state
  const [showTtsPanel, setShowTtsPanel] = useState(false);
  const [ttsProvider, setTtsProvider] = useState<ExternalTtsProvider>(
    DEFAULT_EXTERNAL_TTS_CONFIG.provider,
  );
  const [ttsLanUrl, setTtsLanUrl] = useState('');
  const [ttsAzureRegion, setTtsAzureRegion] = useState(DEFAULT_EXTERNAL_TTS_CONFIG.azureRegion);
  const [ttsApiKey, setTtsApiKey] = useState('');
  const [ttsHasKey, setTtsHasKey] = useState(false);
  const [ttsMsg, setTtsMsg] = useState<string | null>(null);

  // Cloud sync panel state
  const [showSyncPanel, setShowSyncPanel] = useState(false);
  const [syncEnabled, setSyncEnabled] = useState(study.syncConfig.enabled);
  const [syncUrl, setSyncUrl] = useState(study.syncConfig.baseUrl || DEFAULT_MOBILE_WEBDAV_URL);
  const [syncUser, setSyncUser] = useState(study.syncConfig.username);
  const [syncPassword, setSyncPassword] = useState('');
  const [syncMode, setSyncMode] = useState<MobileSyncMode>(study.syncConfig.syncMode);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [testingConn, setTestingConn] = useState(false);

  // BYOD dictionary state
  const [showDictPanel, setShowDictPanel] = useState(false);
  const [dictMsg, setDictMsg] = useState<string | null>(null);
  const [dictQuery, setDictQuery] = useState('');

  // Backup & export state
  const [backupMsg, setBackupMsg] = useState<string | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false);
  const [pdfLayout, setPdfLayout] = useState<PdfWordListLayout>('bilingual');
  const [pdfSource, setPdfSource] = useState<string>('__active__');

  // Update check state
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);

  const recommendedSourceLabel = useMemo(() => {
    const first = getRecommendedCatalogSources({ preferMirror: true })[0];
    return first?.label ?? '镜像 1';
  }, []);

  const refreshStorageStats = useCallback(() => {
    try {
      setStorageStats(getOfflineStorageStats());
    } catch {
      // ignore fs error
    }
  }, []);

  useEffect(() => {
    setSyncEnabled(study.syncConfig.enabled);
    setSyncUrl(study.syncConfig.baseUrl || DEFAULT_MOBILE_WEBDAV_URL);
    setSyncUser(study.syncConfig.username);
    setSyncMode(study.syncConfig.syncMode);
  }, [study.syncConfig]);

  useEffect(() => {
    void loadExternalTtsConfig()
      .then((cfg) => {
        setTtsProvider(cfg.provider);
        setTtsLanUrl(cfg.lanBaseUrl);
        setTtsAzureRegion(cfg.azureRegion);
        setTtsHasKey(cfg.hasApiKey);
      })
      .catch(() => undefined);
    void loadMobileCatalogSource()
      .then(setCatalogSource)
      .catch(() => undefined);
    refreshStorageStats();
  }, [refreshStorageStats]);

  const isGlassTheme = theme.mode === 'wallpaper-glass' && theme.glass.enabled;
  const syncSummary = useMemo(() => formatMobileSyncStatus(study.syncStatus), [study.syncStatus]);
  const customThemes = useMemo(() => themes.filter((t) => !PRESET_THEME_IDS.has(t.id)), [themes]);
  const activeBook = useMemo(
    () => study.wordbooks.find((b) => b.id === study.activeBookId) ?? study.wordbooks[0] ?? null,
    [study.wordbooks, study.activeBookId],
  );
  const remainingWords = Math.max(0, (activeBook?.total ?? 0) - (activeBook?.learned ?? 0));
  const estDate = useMemo(
    () =>
      estimateCompletionDate(remainingWords, study.dailyNewGoal, undefined, {
        freeStudyMode: study.freeStudyMode,
      }),
    [remainingWords, study.dailyNewGoal, study.freeStudyMode],
  );

  const trimmedDictQuery = dictQuery.trim();
  const byodHits = trimmedDictQuery ? study.lookupByodDict(trimmedDictQuery).slice(0, 6) : [];

  const handleImport = () => {
    const res = importCustomTheme(jsonInput);
    if (!res.ok) {
      setImportMsg(`主题格式校验未通过：${res.errors?.[0] ?? '请检查 JSON'}`);
      return;
    }
    setJsonInput('');
    setImportMsg(
      res.warnings && res.warnings.length > 0
        ? `已应用主题（对比度提示：${res.warnings[0]}）`
        : '自定义主题已应用',
    );
  };

  const handleSaveSync = async () => {
    setSyncMsg(null);
    try {
      await study.saveSyncConfig({
        enabled: syncEnabled,
        baseUrl: syncUrl,
        username: syncUser,
        syncMode,
        password: syncPassword.trim() ? syncPassword : undefined,
      });
      setSyncPassword('');
      setSyncMsg('同步配置已保存，密码已加密存于系统安全存储');
    } catch (err) {
      setSyncMsg(err instanceof Error ? err.message : '保存失败');
    }
  };

  const handleTestSync = async () => {
    setTestingConn(true);
    setSyncMsg(null);
    try {
      const res = await study.testSyncConnection({
        baseUrl: syncUrl,
        username: syncUser,
        passwordOverride: syncPassword.trim() || undefined,
      });
      setSyncMsg(res.message);
    } finally {
      setTestingConn(false);
    }
  };

  const handleSyncNow = async () => {
    setSyncMsg(null);
    const res = await study.runSyncNow('both');
    if (!res) {
      setSyncMsg('请先完成同步配置并开启云同步');
      return;
    }
    setSyncMsg(
      res.ok
        ? res.deferred
          ? '同步暂缓中，本地记录已安全保存'
          : `同步完成：拉取 ${res.pulled_events} 条，上传 ${res.pushed_events} 条`
        : '同步未完成，请检查网络与账号密码',
    );
  };

  const handlePickWallpaper = async () => {
    try {
      const uri = await pickLocalWallpaperImage();
      if (uri) setCustomWallpaper(uri);
    } catch {
      // user cancelled or permission denied
    }
  };

  const updateCatalogSource = (next: CatalogSourceConfig) => {
    setCatalogSource(next);
    void saveMobileCatalogSource(next).catch(() => undefined);
  };

  const handleRefreshCatalog = async () => {
    setCatalogRefreshing(true);
    setCatalogMsg(null);
    try {
      const remote = await fetchRemoteCatalog(catalogSource);
      setCatalog(remote);
      setCatalogMsg(`词书清单已更新，共 ${remote.wordbooks.length} 本`);
    } catch (err) {
      setCatalogMsg(err instanceof Error ? err.message : '拉取词书清单失败，可切换镜像线路重试');
    } finally {
      setCatalogRefreshing(false);
    }
  };

  const handleCancelDownload = () => {
    if (cancelActiveCatalogDownload()) {
      setCatalogMsg('正在取消下载…');
    }
  };

  const handleDownloadDictionary = async (pack: CatalogDictionaryPack, bookId?: string) => {
    setDownloadBusyId(pack.id);
    setDownloadProgress(null);
    setCatalogMsg(null);
    try {
      await study.closeWordsDbForReplace();
      const res = await downloadDictionaryPack(catalogSource, pack, setDownloadProgress);
      await study.reloadOfflineAssets('离线词典已就绪', bookId);
      refreshStorageStats();
      setCatalogMsg(
        `词书已下载就绪（${res.wordCount.toLocaleString()} 词 · ${formatResourceSize(res.fileSizeBytes)}${res.sha256Verified ? ' · 已通过完整性校验' : ''}）`,
      );
    } catch (err) {
      await study.reloadOfflineAssets().catch(() => undefined);
      setCatalogMsg(err instanceof Error ? err.message : '下载词书失败，可切换镜像线路重试');
    } finally {
      setDownloadBusyId(null);
      setDownloadProgress(null);
    }
  };

  const handleDownloadAudioPack = async (pack: CatalogAudioPack) => {
    setDownloadBusyId(pack.packId);
    setDownloadProgress(null);
    setCatalogMsg(null);
    try {
      const res = await downloadAudioPack(catalogSource, pack, setDownloadProgress);
      await study.reloadOfflineAssets(`已安装 ${pack.name}`);
      refreshStorageStats();
      setCatalogMsg(
        `已下载「${pack.name}」（${res.entryCount.toLocaleString()} 条 · ${formatResourceSize(res.fileSizeBytes)}${res.sha256Verified ? ' · 已通过完整性校验' : ''}）`,
      );
    } catch (err) {
      setCatalogMsg(err instanceof Error ? err.message : '下载离线语音包失败，可切换镜像线路重试');
    } finally {
      setDownloadBusyId(null);
      setDownloadProgress(null);
    }
  };

  const handleDownloadBookWithAudio = async (bookId: string) => {
    const resolved = resolveWordbookPackages(catalog, bookId);
    if (!resolved) return;
    if (study.wordsSource !== 'words.db') {
      await handleDownloadDictionary(resolved.dictionaryPack, bookId);
    }
    if (
      resolved.audioPack &&
      !study.installedPacks.some((p) => p.packId === resolved.audioPack?.packId)
    ) {
      await handleDownloadAudioPack(resolved.audioPack);
    }
  };

  const handleRemoveAudioPack = async (packId: string) => {
    setDownloadBusyId(packId);
    setCatalogMsg(null);
    try {
      await study.removeAudioPack(packId);
      refreshStorageStats();
      setCatalogMsg('已移除离线语音包并释放存储空间');
    } catch (err) {
      setCatalogMsg(err instanceof Error ? err.message : '移除语音包失败');
    } finally {
      setDownloadBusyId(null);
    }
  };

  const handleClearTtsCache = () => {
    const freed = clearTtsCache();
    refreshStorageStats();
    setCatalogMsg(
      freed > 0 ? `已清理语音缓存，释放 ${formatResourceSize(freed)}` : '当前无多余语音缓存',
    );
  };

  const handlePickLocalOfflineFile = async () => {
    setDownloadBusyId('local-import');
    setCatalogMsg(null);
    try {
      await study.closeWordsDbForReplace();
      const res = await pickAndImportLocalOfflineFile();
      if (!res.canceled) {
        await study.reloadOfflineAssets(res.summary);
        refreshStorageStats();
        setCatalogMsg(res.summary ?? '导入完成');
      } else {
        await study.reloadOfflineAssets().catch(() => undefined);
      }
    } catch (err) {
      await study.reloadOfflineAssets().catch(() => undefined);
      setCatalogMsg(err instanceof Error ? err.message : '导入失败');
    } finally {
      setDownloadBusyId(null);
    }
  };

  const handleSaveTts = async () => {
    setTtsMsg(null);
    try {
      const updated = await saveExternalTtsConfig({
        provider: ttsProvider,
        lanBaseUrl: ttsLanUrl,
        azureRegion: ttsAzureRegion,
        apiKey: ttsApiKey.trim() || undefined,
      });
      setTtsHasKey(updated.hasApiKey);
      setTtsApiKey('');
      setTtsMsg('扩展语音设置已保存，离线语音包未覆盖的词条将自动缓存');
    } catch (err) {
      setTtsMsg(err instanceof Error ? err.message : '保存失败');
    }
  };

  const handleImportByodDict = async () => {
    setDictMsg(null);
    try {
      const picked = await pickTextFileForImport();
      if (picked.canceled || !picked.content) return;
      const pack = await study.importByodDictJson(picked.content);
      refreshStorageStats();
      setDictMsg(`已导入「${pack.name}」，共 ${pack.entries.length.toLocaleString()} 条`);
    } catch (err) {
      setDictMsg(err instanceof Error ? err.message : '导入词典失败，请确认为合法 .mora-dict.json');
    }
  };

  const handleExportBackup = async () => {
    setBackupBusy(true);
    setBackupMsg(null);
    try {
      const res = await exportUserDbBackupFile();
      setBackupMsg(
        res.shared
          ? `备份已生成（${formatResourceSize(res.sizeBytes)}），已唤起分享面板保存`
          : `备份已保存（${formatResourceSize(res.sizeBytes)}）`,
      );
    } catch (err) {
      setBackupMsg(err instanceof Error ? err.message : '备份导出失败');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleConfirmRestoreBackup = async () => {
    setRestoreConfirmOpen(false);
    setBackupBusy(true);
    setBackupMsg(null);
    try {
      await study.closeUserDbForRestore();
      const res = await pickAndRestoreUserDbBackup();
      if (res.canceled) {
        await study.retryBootstrap();
        return;
      }
      await study.retryBootstrap();
      setBackupMsg(`已恢复学习备份（${formatResourceSize(res.restoredBytes ?? 0)}）`);
    } catch (err) {
      await study.retryBootstrap().catch(() => undefined);
      setBackupMsg(err instanceof Error ? err.message : '恢复备份失败');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleExportWordListHtml = async () => {
    setBackupBusy(true);
    setBackupMsg(null);
    try {
      const targetId = pdfSource === '__active__' ? study.activeBookId : pdfSource;
      const { title, entries } = await exportWordListEntriesForPdf(
        study.wordsDb,
        study.userDb,
        targetId,
        study.cardsById,
      );
      if (entries.length === 0) {
        setBackupMsg('所选范围暂无词条可导出');
        return;
      }
      const html = renderWordListPdfHtml(entries, {
        title,
        subtitle: `共 ${entries.length} 条`,
        layout: pdfLayout,
      });
      const res = await exportWordListHtmlFile(title, html);
      setBackupMsg(
        res.shared
          ? `已生成「${title}」打印网页（${entries.length} 词），用浏览器打开即可存为 PDF`
          : `已保存「${title}」打印网页（${entries.length} 词）`,
      );
    } catch (err) {
      setBackupMsg(err instanceof Error ? err.message : '导出词单失败');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setUpdateMsg(null);
    setUpdateResult(null);
    try {
      const res = await fetch(GITHUB_RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!res.ok) {
        setUpdateMsg(`检查更新失败（状态码 ${res.status}），可稍后重试`);
        return;
      }
      const data: unknown = await res.json();
      const parsed = parseGitHubReleaseUpdate(data, APP_VERSION);
      if (!parsed) {
        setUpdateMsg('暂未获取到有效发布版本信息');
        return;
      }
      setUpdateResult(parsed);
      setUpdateMsg(parsed.hasUpdate ? `发现新版本 ${parsed.tagName}` : '当前已是最新版本');
    } catch {
      setUpdateMsg('网络连接失败，请稍后重试');
    } finally {
      setCheckingUpdate(false);
    }
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.bgCanvas }}
      contentContainerStyle={styles.container}
    >
      <Text style={[styles.pageTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
        外观与设置
      </Text>

      {/* Theme Style */}
      <View style={[styles.card, cardSurface]}>
        <Text style={[styles.sectionTitle, fontMedium, { color: theme.colors.textMuted }]}>
          主题风格
        </Text>
        <View style={styles.swatchRow}>
          {themes.map((t) => {
            const active = t.id === activeThemeId;
            const isGlassSwatch = t.mode === 'wallpaper-glass';
            const isDarkSwatch = t.mode === 'dark' || t.id === 'glass-dusk';
            const baseBg =
              t.id === 'glass-dusk'
                ? '#27374D'
                : t.id === 'glass-warm'
                  ? '#ECE5D8'
                  : t.colors.bgCanvas;
            const accentBlobColor =
              t.id === 'glass-dusk' ? '#151C27' : t.id === 'glass-warm' ? '#9DB0A6' : null;
            const contourColor = isDarkSwatch ? 'rgba(255, 255, 255, 0.16)' : 'rgba(0, 0, 0, 0.12)';

            return (
              <MoraPressable
                key={t.id}
                feedback="select"
                scaleTo={0.94}
                noRipple
                accessibilityLabel={t.name}
                onPress={() => setThemeById(t.id)}
                style={styles.swatchItem}
              >
                <View
                  style={[
                    styles.swatchRing,
                    {
                      borderColor: active ? theme.colors.accentPrimary : 'transparent',
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.swatchCircle,
                      {
                        backgroundColor: baseBg,
                        borderColor: contourColor,
                      },
                    ]}
                  >
                    {isGlassSwatch && accentBlobColor && (
                      <View
                        style={[styles.swatchGlassBlob, { backgroundColor: accentBlobColor }]}
                      />
                    )}
                  </View>
                  {active && (
                    <View
                      style={[
                        styles.swatchCheckBadge,
                        {
                          backgroundColor: theme.colors.accentPrimary,
                          borderColor: semantics.isGlassSurface
                            ? semantics.isDarkSurface
                              ? 'rgba(20, 25, 34, 0.85)'
                              : 'rgba(255, 255, 255, 0.65)'
                            : theme.colors.bgCard,
                        },
                      ]}
                    >
                      <MoraIcon name="check" size={11} color={semantics.onAccent} />
                    </View>
                  )}
                </View>
                <Text
                  style={[
                    styles.swatchName,
                    active ? fontSemiBold : fontMedium,
                    {
                      color: active ? theme.colors.textPrimary : theme.colors.textSecondary,
                    },
                  ]}
                >
                  {t.name}
                </Text>
              </MoraPressable>
            );
          })}
        </View>

        {isGlassTheme && (
          <View
            style={[
              styles.importArea,
              styles.prefRowBorder,
              { borderTopColor: semantics.dividerSubtle },
            ]}
          >
            <Text style={[styles.sectionTitle, fontMedium, { color: theme.colors.textMuted }]}>
              背景光影
            </Text>
            <View style={styles.wpOrbRow}>
              {MOBILE_WALLPAPER_PRESETS.map((wp) => {
                const active = !customWallpaperUri && wallpaperId === wp.id;
                const isDarkPreset = wp.sample.avgLuma < 0.25;
                return (
                  <Pressable
                    key={wp.id}
                    accessibilityLabel={wp.name}
                    onPress={() => setWallpaperId(wp.id)}
                    style={styles.wpOrbItem}
                  >
                    <View
                      style={[
                        styles.wpOrbRing,
                        {
                          borderColor: active ? theme.colors.accentPrimary : 'transparent',
                        },
                      ]}
                    >
                      <View
                        style={[
                          styles.wpOrbCircle,
                          {
                            backgroundColor: wp.baseColors[0],
                            borderColor: isDarkPreset
                              ? 'rgba(255, 255, 255, 0.16)'
                              : 'rgba(0, 0, 0, 0.12)',
                          },
                        ]}
                      >
                        <View
                          style={[styles.wpOrbDeepBlob, { backgroundColor: wp.baseColors[2] }]}
                        />
                        {wp.blobs[0] && (
                          <View
                            style={[styles.wpOrbLightBlob, { backgroundColor: wp.blobs[0].color }]}
                          />
                        )}
                      </View>
                    </View>
                    <Text
                      style={[
                        styles.wpOrbName,
                        active ? fontSemiBold : fontRegular,
                        {
                          color: active ? theme.colors.textPrimary : theme.colors.textMuted,
                        },
                      ]}
                    >
                      {wp.name}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <View style={styles.actionBtnRow}>
              <Pressable
                onPress={() => void handlePickWallpaper()}
                style={[
                  styles.secondaryBtn,
                  styles.btnWithIcon,
                  {
                    backgroundColor: theme.colors.bgCardElevated,
                    borderRadius: theme.radius.button,
                  },
                ]}
              >
                <MoraIcon name="image" size={15} color={theme.colors.textPrimary} />
                <Text
                  style={[styles.secondaryBtnText, fontMedium, { color: theme.colors.textPrimary }]}
                >
                  从相册选图
                </Text>
              </Pressable>
              {customWallpaperUri && (
                <Pressable
                  onPress={clearCustomWallpaper}
                  style={[
                    styles.secondaryBtn,
                    {
                      backgroundColor: theme.colors.bgCardElevated,
                      borderRadius: theme.radius.button,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.secondaryBtnText,
                      fontMedium,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    恢复预设
                  </Text>
                </Pressable>
              )}
            </View>
          </View>
        )}
      </View>

      {/* Learning Plan */}
      <View style={[styles.card, cardSurface]}>
        <Text style={[styles.sectionTitle, fontMedium, { color: theme.colors.textMuted }]}>
          学习计划
        </Text>

        <View style={styles.prefRow}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
              不设计划，自由学
            </Text>
            <Text style={[styles.syncHint, fontRegular, { color: theme.colors.textMuted }]}>
              开启后不催促每日进度，想学多少学多少
            </Text>
          </View>
          <MoraSwitch
            value={study.freeStudyMode}
            onValueChange={(next) => void study.setDailyPlan({ freeStudyMode: next })}
            accessibilityLabel="不设计划，自由学"
          />
        </View>

        {!study.freeStudyMode && (
          <View
            style={[
              styles.importArea,
              styles.prefRowBorder,
              { borderTopColor: semantics.dividerSubtle },
            ]}
          >
            <View style={styles.prefRow}>
              <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
                每日新学
              </Text>
              <View style={styles.stepperRow}>
                <MoraPressable
                  feedback="tap"
                  onPress={() => void study.setDailyPlan({ dailyNewGoal: study.dailyNewGoal - 5 })}
                  style={[
                    styles.stepBtn,
                    {
                      backgroundColor: theme.colors.bgCardElevated,
                      borderRadius: theme.radius.button,
                    },
                  ]}
                >
                  <Text
                    style={[styles.stepBtnText, fontSemiBold, { color: theme.colors.textPrimary }]}
                  >
                    -
                  </Text>
                </MoraPressable>
                <Text
                  style={[styles.stepperValue, fontSemiBold, { color: theme.colors.textPrimary }]}
                >
                  {study.dailyNewGoal} 词
                </Text>
                <MoraPressable
                  feedback="tap"
                  onPress={() => void study.setDailyPlan({ dailyNewGoal: study.dailyNewGoal + 5 })}
                  style={[
                    styles.stepBtn,
                    {
                      backgroundColor: theme.colors.bgCardElevated,
                      borderRadius: theme.radius.button,
                    },
                  ]}
                >
                  <Text
                    style={[styles.stepBtnText, fontSemiBold, { color: theme.colors.textPrimary }]}
                  >
                    +
                  </Text>
                </MoraPressable>
              </View>
            </View>

            <View style={styles.presetChipRow}>
              {DAILY_NEW_GOAL_PRESETS.filter(
                (n) => n <= 100 && [10, 20, 30, 50, 75, 100].includes(n),
              ).map((preset) => {
                const active = study.dailyNewGoal === preset;
                return (
                  <MoraPressable
                    key={preset}
                    feedback="select"
                    noRipple
                    onPress={() => void study.setDailyPlan({ dailyNewGoal: preset })}
                    style={[
                      styles.presetChip,
                      {
                        backgroundColor: active
                          ? theme.colors.accentPrimary
                          : theme.colors.bgCardElevated,
                        borderRadius: theme.radius.pill,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.presetChipText,
                        active ? fontSemiBold : fontRegular,
                        { color: active ? semantics.onAccent : theme.colors.textSecondary },
                      ]}
                    >
                      {preset}
                    </Text>
                  </MoraPressable>
                );
              })}
            </View>

            <Text style={[styles.syncHint, fontRegular, { color: theme.colors.textMuted }]}>
              {activeBook && activeBook.total > 0
                ? remainingWords === 0
                  ? `「${activeBook.name}」已全部学完`
                  : estDate
                    ? `按当前计划，「${activeBook.name}」剩余 ${remainingWords.toLocaleString()} 词，预计 ${estDate} 学完`
                    : `「${activeBook.name}」剩余 ${remainingWords.toLocaleString()} 词`
                : '下载词书后自动估算预计学完日期'}
            </Text>
          </View>
        )}

        <View
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: semantics.dividerSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
            每日复习上限
          </Text>
          <MoraSegmentedControl
            options={REVIEW_CAP_OPTIONS}
            value={
              REVIEW_CAP_OPTIONS.some((o) => o.value === String(study.dailyReviewCap))
                ? String(study.dailyReviewCap)
                : '80'
            }
            onChange={(v) => void study.setDailyPlan({ dailyReviewCap: Number(v) })}
          />
        </View>

        <View
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: semantics.dividerSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
            选词顺序
          </Text>
          <MoraSegmentedControl
            options={WORD_ORDER_OPTIONS}
            value={study.wordOrder}
            onChange={(next) => void study.setDailyPlan({ wordOrder: next })}
          />
        </View>

        <View
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: semantics.dividerSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
            每组词数
          </Text>
          <MoraSegmentedControl
            options={GROUP_SIZE_OPTIONS}
            value={String(study.groupSize)}
            onChange={(v) => study.setGroupSize(Number(v))}
          />
        </View>

        <View
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: semantics.dividerSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
            词头字号
          </Text>
          <MoraSegmentedControl
            options={WORD_SCALE_OPTIONS}
            value={
              WORD_SCALE_OPTIONS.some((o) => o.value === String(study.wordSizeScale))
                ? String(study.wordSizeScale)
                : '1'
            }
            onChange={(v) => study.setWordSizeScale(Number(v))}
          />
        </View>
      </View>

      {/* Learning Preferences */}
      <View style={[styles.card, cardSurface]}>
        <Text style={[styles.sectionTitle, fontMedium, { color: theme.colors.textMuted }]}>
          学习偏好
        </Text>

        <View style={styles.prefRow}>
          <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
            复习节奏
          </Text>
          <MoraSegmentedControl
            options={PACE_OPTIONS}
            value={study.memoryPace}
            onChange={study.setMemoryPace}
          />
        </View>

        <View
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: semantics.dividerSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
            默认发音
          </Text>
          <MoraSegmentedControl
            options={ACCENT_OPTIONS}
            value={study.accentMode}
            onChange={(next) => {
              if (next !== study.accentMode) study.toggleAccentMode();
            }}
          />
        </View>

        <View
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: semantics.dividerSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
            揭晓时拆分音节
          </Text>
          <MoraSwitch
            value={study.showSyllablesOnReveal}
            onValueChange={study.toggleSyllablesOnReveal}
            accessibilityLabel="揭晓时拆分音节"
          />
        </View>
      </View>

      {/* Interaction & Sound */}
      <View style={[styles.card, cardSurface]}>
        <Text style={[styles.sectionTitle, fontMedium, { color: theme.colors.textMuted }]}>
          交互与声音
        </Text>

        <View style={styles.prefRow}>
          <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
            自动朗读单词
          </Text>
          <MoraSwitch
            value={study.autoPlayAudio}
            onValueChange={study.setAutoPlayAudio}
            accessibilityLabel="自动朗读单词"
          />
        </View>

        <View
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: semantics.dividerSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
            按键音效
          </Text>
          <MoraSwitch
            value={study.soundEffectsEnabled}
            onValueChange={study.setSoundEffectsEnabled}
            accessibilityLabel="按键音效"
          />
        </View>

        <View
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: semantics.dividerSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
            触觉反馈
          </Text>
          <MoraSwitch
            value={study.hapticsEnabled}
            onValueChange={study.setHapticsEnabled}
            accessibilityLabel="触觉反馈"
          />
        </View>

        <View
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: semantics.dividerSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
            减弱动效
          </Text>
          <MoraSwitch
            value={study.reducedMotion}
            onValueChange={study.setReducedMotion}
            accessibilityLabel="减弱动效"
          />
        </View>
      </View>

      {/* Cloud Sync Card */}
      <View style={[styles.card, cardSurface]}>
        <Pressable onPress={() => setShowSyncPanel((v) => !v)} style={styles.prefRow}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
              云同步
            </Text>
            <Text style={[styles.syncHint, fontRegular, { color: theme.colors.textMuted }]}>
              {syncSummary.headline} · {syncSummary.detail}
            </Text>
          </View>
          <View style={styles.rowRight}>
            <Text style={[styles.prefVal, fontMedium, { color: theme.colors.accentPrimary }]}>
              {showSyncPanel ? '收起' : '配置'}
            </Text>
            <MoraIcon
              name={showSyncPanel ? 'chevron-down' : 'chevron-right'}
              size={15}
              color={theme.colors.textMuted}
            />
          </View>
        </Pressable>

        {showSyncPanel && (
          <View style={styles.importArea}>
            <View
              style={[
                styles.prefRow,
                styles.prefRowBorder,
                { borderTopColor: semantics.dividerSubtle },
              ]}
            >
              <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
                启用云同步
              </Text>
              <MoraSwitch
                value={syncEnabled}
                onValueChange={setSyncEnabled}
                accessibilityLabel="启用云同步"
              />
            </View>

            <View style={styles.prefRow}>
              <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
                同步方式
              </Text>
              <MoraSegmentedControl
                options={SYNC_MODE_OPTIONS}
                value={syncMode}
                onChange={setSyncMode}
              />
            </View>

            <TextInput
              value={syncUrl}
              onChangeText={setSyncUrl}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={DEFAULT_MOBILE_WEBDAV_URL}
              placeholderTextColor={theme.colors.textMuted}
              style={[
                styles.singleInput,
                fontRegular,
                {
                  color: theme.colors.textPrimary,
                  backgroundColor: theme.colors.bgCardElevated,
                  borderColor: semantics.dividerSubtle,
                  borderRadius: theme.radius.button,
                },
              ]}
            />

            <TextInput
              value={syncUser}
              onChangeText={setSyncUser}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="坚果云账号（邮箱）"
              placeholderTextColor={theme.colors.textMuted}
              style={[
                styles.singleInput,
                fontRegular,
                {
                  color: theme.colors.textPrimary,
                  backgroundColor: theme.colors.bgCardElevated,
                  borderColor: semantics.dividerSubtle,
                  borderRadius: theme.radius.button,
                },
              ]}
            />

            <TextInput
              value={syncPassword}
              onChangeText={setSyncPassword}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              placeholder={
                study.syncConfig.hasStoredPassword
                  ? '应用密码已加密保存（留空保持不变）'
                  : '请输入应用专用密码'
              }
              placeholderTextColor={theme.colors.textMuted}
              style={[
                styles.singleInput,
                fontRegular,
                {
                  color: theme.colors.textPrimary,
                  backgroundColor: theme.colors.bgCardElevated,
                  borderColor: semantics.dividerSubtle,
                  borderRadius: theme.radius.button,
                },
              ]}
            />

            <View style={styles.actionBtnRow}>
              <Pressable
                onPress={() => void handleTestSync()}
                disabled={testingConn}
                style={[
                  styles.secondaryBtn,
                  {
                    backgroundColor: theme.colors.bgCardElevated,
                    borderRadius: theme.radius.button,
                  },
                ]}
              >
                <Text
                  style={[styles.secondaryBtnText, fontMedium, { color: theme.colors.textPrimary }]}
                >
                  {testingConn ? '测试中…' : '测试连接'}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => void handleSyncNow()}
                disabled={study.syncBusy || !study.syncConfig.enabled}
                style={[
                  styles.secondaryBtn,
                  {
                    backgroundColor: theme.colors.bgCardElevated,
                    borderRadius: theme.radius.button,
                    opacity: study.syncBusy || !study.syncConfig.enabled ? 0.5 : 1,
                  },
                ]}
              >
                <Text
                  style={[styles.secondaryBtnText, fontMedium, { color: theme.colors.textPrimary }]}
                >
                  {study.syncBusy ? '同步中…' : '立即同步'}
                </Text>
              </Pressable>
            </View>

            <Pressable
              onPress={() => void handleSaveSync()}
              style={[
                styles.applyBtn,
                { backgroundColor: theme.colors.accentPrimary, borderRadius: theme.radius.button },
              ]}
            >
              <Text style={[styles.applyBtnText, fontSemiBold, { color: semantics.onAccent }]}>
                保存同步设置
              </Text>
            </Pressable>

            {study.syncConfig.hasStoredPassword && (
              <Pressable
                onPress={() => {
                  void study.clearSyncPassword();
                  setSyncMsg('已清除保存的密码');
                }}
                style={{ alignItems: 'center', paddingVertical: 4 }}
              >
                <Text style={[styles.importMsg, fontRegular, { color: theme.colors.textMuted }]}>
                  移除已保存的应用密码
                </Text>
              </Pressable>
            )}

            {syncMsg && (
              <Text style={[styles.importMsg, fontRegular, { color: theme.colors.textSecondary }]}>
                {syncMsg}
              </Text>
            )}
          </View>
        )}
      </View>

      {/* Desktop AI Assistant Collaboration Card (below Cloud Sync) */}
      <View style={[styles.card, cardSurface]}>
        <View style={styles.sectionHeadRow}>
          <Text style={[styles.sectionTitle, fontMedium, { color: theme.colors.textMuted }]}>
            电脑端 AI 助手协作
          </Text>
          <MoraIcon name="sparkles" size={14} color={theme.colors.accentPrimary} />
        </View>
        <Text style={[styles.descCopy, fontRegular, { color: theme.colors.textSecondary }]}>
          在上方配置好坚果云或 WebDAV 云同步后，你在电脑端用 AI
          助手推送的巩固短文、单词助记与自定义生词，会在同步完成后自动出现在手机端「内容」页与对应词卡的助记栏中，无需重复录入。
        </Text>
      </View>

      {/* Wordbooks & Offline Audio */}
      <View style={[styles.card, cardSurface]}>
        <Pressable onPress={() => setShowCatalogPanel((v) => !v)} style={styles.prefRow}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
              词书与离线语音
            </Text>
            <Text style={[styles.syncHint, fontRegular, { color: theme.colors.textMuted }]}>
              {study.wordsSource === 'words.db'
                ? `已装载 ${study.wordsTotalInDb.toLocaleString()} 词`
                : '尚未下载词书'}
              {' · '}
              {study.installedPacks.length > 0
                ? `${study.installedPacks.length} 个语音包已配套`
                : '未下离线语音'}
            </Text>
          </View>
          <View style={styles.rowRight}>
            <Text style={[styles.prefVal, fontMedium, { color: theme.colors.accentPrimary }]}>
              {showCatalogPanel ? '收起' : '管理'}
            </Text>
            <MoraIcon
              name={showCatalogPanel ? 'chevron-down' : 'chevron-right'}
              size={15}
              color={theme.colors.textMuted}
            />
          </View>
        </Pressable>

        {showCatalogPanel && (
          <View style={styles.importArea}>
            <View
              style={[
                styles.prefRow,
                styles.prefRowBorder,
                { borderTopColor: semantics.dividerSubtle },
              ]}
            >
              <Text style={[styles.sectionTitle, fontMedium, { color: theme.colors.textMuted }]}>
                下载线路（国内推荐{recommendedSourceLabel}）
              </Text>
              <Pressable
                onPress={() => void handleRefreshCatalog()}
                disabled={catalogRefreshing || downloadBusyId !== null}
              >
                <Text style={[styles.prefVal, fontMedium, { color: theme.colors.accentPrimary }]}>
                  {catalogRefreshing ? '刷新中…' : '刷新清单'}
                </Text>
              </Pressable>
            </View>

            <MoraSegmentedControl
              options={CATALOG_SOURCE_OPTIONS}
              value={catalogSource.sourceId}
              onChange={(next) => updateCatalogSource({ ...catalogSource, sourceId: next })}
            />

            <Text style={[styles.syncHint, fontRegular, { color: theme.colors.textMuted }]}>
              {getCatalogSourceHint(catalogSource.sourceId)}
            </Text>

            {catalogSource.sourceId === 'custom' && (
              <TextInput
                value={catalogSource.customBaseUrl}
                onChangeText={(v) => updateCatalogSource({ ...catalogSource, customBaseUrl: v })}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="自定义镜像或下载地址，例如 https://cdn.example.com/mora/data-v1"
                placeholderTextColor={theme.colors.textMuted}
                style={[
                  styles.singleInput,
                  fontRegular,
                  {
                    color: theme.colors.textPrimary,
                    backgroundColor: theme.colors.bgCardElevated,
                    borderColor: semantics.dividerSubtle,
                    borderRadius: theme.radius.button,
                  },
                ]}
              />
            )}

            {downloadProgress && downloadBusyId && (
              <View
                style={[
                  styles.downloadBanner,
                  {
                    backgroundColor: theme.colors.bgCardElevated,
                    borderRadius: theme.radius.button,
                  },
                ]}
              >
                <View style={styles.prefRow}>
                  <Text style={[styles.syncHint, fontMedium, { color: theme.colors.textPrimary }]}>
                    {downloadProgress.phase === 'verifying'
                      ? downloadProgress.label
                      : `正在下载 ${downloadProgress.label}`}
                  </Text>
                  <Text
                    style={[styles.syncHint, fontRegular, { color: theme.colors.textSecondary }]}
                  >
                    {formatResourceSize(downloadProgress.bytesWritten)} /{' '}
                    {formatResourceSize(downloadProgress.totalBytes)} · {downloadProgress.percent}%
                  </Text>
                </View>
                <View style={[styles.downloadTrack, { backgroundColor: semantics.trackSubtle }]}>
                  <View
                    style={[
                      styles.downloadFill,
                      {
                        width: `${downloadProgress.percent}%`,
                        backgroundColor: theme.colors.accentPrimary,
                      },
                    ]}
                  />
                </View>
                {downloadProgress.phase !== 'verifying' && (
                  <Pressable onPress={handleCancelDownload} style={{ alignSelf: 'flex-end' }}>
                    <Text
                      style={[styles.syncHint, fontMedium, { color: theme.colors.statusAgain }]}
                    >
                      取消下载
                    </Text>
                  </Pressable>
                )}
              </View>
            )}

            {catalogMsg && (
              <Text style={[styles.importMsg, fontRegular, { color: theme.colors.textSecondary }]}>
                {catalogMsg}
              </Text>
            )}

            {catalog.wordbooks.map((book) => {
              const resolved = resolveWordbookPackages(catalog, book.id);
              const audioPack = resolved?.audioPack ?? null;
              const localMeta = study.wordbooks.find((wb) => wb.id === book.id);
              const hasDict = study.wordsSource === 'words.db';
              const audioInstalled = audioPack
                ? study.installedPacks.some((p) => p.packId === audioPack.packId)
                : false;
              const isActive = hasDict && study.activeBookId === book.id;
              const isBusy = downloadBusyId !== null;
              const sourceText = book.source ?? localMeta?.source;
              const licenseText = book.license ?? localMeta?.license;
              const yearText = book.year ?? localMeta?.year;
              const isPhraseBook = (book.entryType ?? localMeta?.entryType) === 'phrase';

              return (
                <View
                  key={book.id}
                  style={[styles.catalogBookItem, { borderTopColor: semantics.dividerSubtle }]}
                >
                  <View style={styles.catalogBookHead}>
                    <View style={{ flex: 1, gap: 4 }}>
                      <View style={styles.catalogTitleRow}>
                        <Text
                          style={[
                            styles.prefLabel,
                            fontMedium,
                            { color: theme.colors.textPrimary },
                          ]}
                        >
                          {book.name}
                        </Text>
                        {isPhraseBook && (
                          <Text
                            style={[
                              styles.miniTag,
                              fontMedium,
                              {
                                color: theme.colors.accentPrimary,
                                backgroundColor: theme.colors.bgCardElevated,
                              },
                            ]}
                          >
                            短语
                          </Text>
                        )}
                        {isActive && (
                          <Text
                            style={[
                              styles.catalogBadge,
                              fontSemiBold,
                              { color: theme.colors.accentPrimary },
                            ]}
                          >
                            在学中
                          </Text>
                        )}
                      </View>
                      {book.description.length > 0 && (
                        <Text
                          style={[styles.syncHint, fontRegular, { color: theme.colors.textMuted }]}
                        >
                          {book.description}
                        </Text>
                      )}
                      {(sourceText || licenseText || yearText) && (
                        <Text
                          style={[styles.syncHint, fontRegular, { color: theme.colors.textMuted }]}
                        >
                          {[
                            sourceText ? `来源：${sourceText}` : null,
                            licenseText ? `许可：${licenseText}` : null,
                            yearText ? `${yearText}` : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </Text>
                      )}
                    </View>
                    <Text
                      style={[styles.syncHint, fontRegular, { color: theme.colors.textSecondary }]}
                    >
                      {book.wordCount.toLocaleString()} 词
                    </Text>
                  </View>

                  <View style={styles.actionBtnRow}>
                    {!hasDict && resolved ? (
                      <>
                        <Pressable
                          onPress={() =>
                            void handleDownloadDictionary(resolved.dictionaryPack, book.id)
                          }
                          disabled={isBusy}
                          style={[
                            styles.secondaryBtn,
                            styles.btnWithIcon,
                            {
                              backgroundColor: theme.colors.accentPrimary,
                              borderRadius: theme.radius.button,
                              opacity: isBusy ? 0.6 : 1,
                            },
                          ]}
                        >
                          <MoraIcon name="download" size={14} color={semantics.onAccent} />
                          <Text
                            style={[
                              styles.applyBtnText,
                              fontSemiBold,
                              { color: semantics.onAccent },
                            ]}
                          >
                            下载词书（{formatResourceSize(resolved.dictionaryPack.sizeBytes)}）
                          </Text>
                        </Pressable>
                        {audioPack && (
                          <Pressable
                            onPress={() => void handleDownloadBookWithAudio(book.id)}
                            disabled={isBusy}
                            style={[
                              styles.secondaryBtn,
                              {
                                backgroundColor: theme.colors.bgCardElevated,
                                borderRadius: theme.radius.button,
                                opacity: isBusy ? 0.6 : 1,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.secondaryBtnText,
                                fontMedium,
                                { color: theme.colors.textPrimary },
                              ]}
                            >
                              含配套语音
                            </Text>
                          </Pressable>
                        )}
                      </>
                    ) : !isActive ? (
                      <Pressable
                        onPress={() => void study.selectWordbook(book.id)}
                        style={[
                          styles.secondaryBtn,
                          {
                            backgroundColor: theme.colors.bgCardElevated,
                            borderRadius: theme.radius.button,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.secondaryBtnText,
                            fontMedium,
                            { color: theme.colors.textPrimary },
                          ]}
                        >
                          设为在学
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>

                  {audioPack && (
                    <View
                      style={[
                        styles.catalogAudioBox,
                        {
                          backgroundColor: theme.colors.bgCardElevated,
                          borderRadius: theme.radius.button,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.syncHint,
                          fontRegular,
                          { flex: 1, color: theme.colors.textSecondary },
                        ]}
                      >
                        配套离线语音 · {formatResourceSize(audioPack.sizeBytes)}（含美/英音与例句）
                      </Text>
                      {audioInstalled ? (
                        <View style={styles.catalogAudioActions}>
                          <Text
                            style={[
                              styles.catalogBadge,
                              fontSemiBold,
                              { color: theme.colors.statusGood },
                            ]}
                          >
                            已配套
                          </Text>
                          <Pressable
                            onPress={() => void handleRemoveAudioPack(audioPack.packId)}
                            disabled={isBusy}
                            style={styles.inlineIconBtn}
                          >
                            <MoraIcon name="trash-2" size={13} color={theme.colors.textMuted} />
                            <Text
                              style={[
                                styles.syncHint,
                                fontRegular,
                                { color: theme.colors.textMuted },
                              ]}
                            >
                              移除
                            </Text>
                          </Pressable>
                        </View>
                      ) : (
                        <Pressable
                          onPress={() => void handleDownloadAudioPack(audioPack)}
                          disabled={isBusy}
                        >
                          <Text
                            style={[
                              styles.prefVal,
                              fontMedium,
                              {
                                color: theme.colors.accentPrimary,
                                opacity: isBusy ? 0.5 : 1,
                              },
                            ]}
                          >
                            {downloadBusyId === audioPack.packId ? '下载中…' : '下载语音'}
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  )}
                </View>
              );
            })}

            {storageStats && (
              <View
                style={[
                  styles.catalogAudioBox,
                  {
                    backgroundColor: theme.colors.bgCardElevated,
                    borderRadius: theme.radius.button,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.syncHint,
                    fontRegular,
                    { flex: 1, color: theme.colors.textSecondary },
                  ]}
                >
                  已占空间：{formatResourceSize(storageStats.totalBytes)}（词库{' '}
                  {formatResourceSize(storageStats.wordsDbBytes)} · 语音{' '}
                  {formatResourceSize(storageStats.audioPacksBytes)} · 缓存{' '}
                  {formatResourceSize(storageStats.ttsCacheBytes)}）
                </Text>
                <Pressable onPress={handleClearTtsCache}>
                  <Text
                    style={[styles.syncHint, fontMedium, { color: theme.colors.accentPrimary }]}
                  >
                    清理缓存
                  </Text>
                </Pressable>
              </View>
            )}

            <Pressable
              onPress={() => void handlePickLocalOfflineFile()}
              disabled={downloadBusyId !== null}
              style={[
                styles.prefRow,
                styles.prefRowBorder,
                { borderTopColor: semantics.dividerSubtle },
              ]}
            >
              <Text style={[styles.syncHint, fontRegular, { color: theme.colors.textMuted }]}>
                无网环境？从本机文件导入（.mpack / words.db）
              </Text>
              <Text style={[styles.prefVal, fontMedium, { color: theme.colors.accentPrimary }]}>
                选择文件
              </Text>
            </Pressable>
          </View>
        )}

        <Pressable
          onPress={() => setShowTtsPanel((v) => !v)}
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: semantics.dividerSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
            扩展补充发音
          </Text>
          <View style={styles.rowRight}>
            <Text style={[styles.prefVal, fontMedium, { color: theme.colors.accentPrimary }]}>
              {showTtsPanel ? '收起' : ttsProvider === 'none' ? '未开启' : '已配置'}
            </Text>
            <MoraIcon
              name={showTtsPanel ? 'chevron-down' : 'chevron-right'}
              size={15}
              color={theme.colors.textMuted}
            />
          </View>
        </Pressable>

        {showTtsPanel && (
          <View style={styles.importArea}>
            <MoraSegmentedControl
              options={TTS_PROVIDER_OPTIONS}
              value={ttsProvider}
              onChange={setTtsProvider}
            />

            {ttsProvider === 'lan_kokoro' && (
              <TextInput
                value={ttsLanUrl}
                onChangeText={setTtsLanUrl}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="局域网语音服务地址，例如 http://192.168.1.10:8880"
                placeholderTextColor={theme.colors.textMuted}
                style={[
                  styles.singleInput,
                  fontRegular,
                  {
                    color: theme.colors.textPrimary,
                    backgroundColor: theme.colors.bgCardElevated,
                    borderColor: semantics.dividerSubtle,
                    borderRadius: theme.radius.button,
                  },
                ]}
              />
            )}

            {ttsProvider === 'azure' && (
              <>
                <TextInput
                  value={ttsAzureRegion}
                  onChangeText={setTtsAzureRegion}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="服务区域，例如 eastasia"
                  placeholderTextColor={theme.colors.textMuted}
                  style={[
                    styles.singleInput,
                    fontRegular,
                    {
                      color: theme.colors.textPrimary,
                      backgroundColor: theme.colors.bgCardElevated,
                      borderColor: semantics.dividerSubtle,
                      borderRadius: theme.radius.button,
                    },
                  ]}
                />
                <TextInput
                  value={ttsApiKey}
                  onChangeText={setTtsApiKey}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder={ttsHasKey ? '密钥已加密保存（留空保持不变）' : '请输入语音服务密钥'}
                  placeholderTextColor={theme.colors.textMuted}
                  style={[
                    styles.singleInput,
                    fontRegular,
                    {
                      color: theme.colors.textPrimary,
                      backgroundColor: theme.colors.bgCardElevated,
                      borderColor: semantics.dividerSubtle,
                      borderRadius: theme.radius.button,
                    },
                  ]}
                />
              </>
            )}

            <View style={styles.actionBtnRow}>
              <Pressable
                onPress={() => void handleSaveTts()}
                style={[
                  styles.secondaryBtn,
                  {
                    backgroundColor: theme.colors.accentPrimary,
                    borderRadius: theme.radius.button,
                  },
                ]}
              >
                <Text style={[styles.applyBtnText, fontSemiBold, { color: semantics.onAccent }]}>
                  保存语音设置
                </Text>
              </Pressable>
              {ttsHasKey && (
                <Pressable
                  onPress={() => {
                    void clearExternalTtsApiKey().then((c) => {
                      setTtsHasKey(c.hasApiKey);
                      setTtsMsg('已清除保存的语音密钥');
                    });
                  }}
                  style={[
                    styles.secondaryBtn,
                    {
                      backgroundColor: theme.colors.bgCardElevated,
                      borderRadius: theme.radius.button,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.secondaryBtnText,
                      fontMedium,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    清除密钥
                  </Text>
                </Pressable>
              )}
            </View>
            {ttsMsg && (
              <Text style={[styles.importMsg, fontRegular, { color: theme.colors.textSecondary }]}>
                {ttsMsg}
              </Text>
            )}
          </View>
        )}
      </View>

      {/* Local Extension Dictionary (BYOD .mora-dict.json) */}
      <View style={[styles.card, cardSurface]}>
        <Pressable onPress={() => setShowDictPanel((v) => !v)} style={styles.prefRow}>
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
              本地扩展词典
            </Text>
            <Text style={[styles.syncHint, fontRegular, { color: theme.colors.textMuted }]}>
              支持导入 .mora-dict.json · 已导入 {study.byodDicts.length} 本
            </Text>
          </View>
          <View style={styles.rowRight}>
            <Text style={[styles.prefVal, fontMedium, { color: theme.colors.accentPrimary }]}>
              {showDictPanel ? '收起' : '管理'}
            </Text>
            <MoraIcon
              name={showDictPanel ? 'chevron-down' : 'chevron-right'}
              size={15}
              color={theme.colors.textMuted}
            />
          </View>
        </Pressable>

        {showDictPanel && (
          <View style={styles.importArea}>
            <MoraPressable
              feedback="tap"
              onPress={() => void handleImportByodDict()}
              style={[
                styles.secondaryBtn,
                styles.btnWithIcon,
                {
                  backgroundColor: theme.colors.bgCardElevated,
                  borderRadius: theme.radius.button,
                },
              ]}
            >
              <MoraIcon name="upload" size={14} color={theme.colors.textPrimary} />
              <Text
                style={[styles.secondaryBtnText, fontMedium, { color: theme.colors.textPrimary }]}
              >
                导入 .mora-dict.json 词典
              </Text>
            </MoraPressable>

            {study.byodDicts.map((d) => (
              <View
                key={d.id}
                style={[
                  styles.catalogAudioBox,
                  {
                    backgroundColor: theme.colors.bgCardElevated,
                    borderRadius: theme.radius.button,
                  },
                ]}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
                    {d.name}
                  </Text>
                  <Text style={[styles.syncHint, fontRegular, { color: theme.colors.textMuted }]}>
                    {d.entries.length.toLocaleString()} 条{d.license ? ` · ${d.license}` : ''}
                  </Text>
                </View>
                <Pressable
                  onPress={() => {
                    study.removeByodDict(d.id);
                    refreshStorageStats();
                    setDictMsg(`已移除「${d.name}」`);
                  }}
                  style={styles.inlineIconBtn}
                >
                  <MoraIcon name="trash-2" size={14} color={theme.colors.textMuted} />
                  <Text style={[styles.syncHint, fontRegular, { color: theme.colors.textMuted }]}>
                    移除
                  </Text>
                </Pressable>
              </View>
            ))}

            {study.byodDicts.length > 0 && (
              <View style={styles.importArea}>
                <TextInput
                  value={dictQuery}
                  onChangeText={setDictQuery}
                  placeholder="快速试查扩展词典词条…"
                  placeholderTextColor={theme.colors.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[
                    styles.singleInput,
                    fontRegular,
                    {
                      color: theme.colors.textPrimary,
                      backgroundColor: theme.colors.bgCardElevated,
                      borderColor: semantics.dividerSubtle,
                      borderRadius: theme.radius.button,
                    },
                  ]}
                />
                {byodHits.map((hit) => (
                  <View
                    key={`${hit.dictName}-${hit.entry.word}`}
                    style={[
                      styles.catalogAudioBox,
                      {
                        backgroundColor: theme.colors.bgCardElevated,
                        borderRadius: theme.radius.button,
                      },
                    ]}
                  >
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text
                        style={[
                          styles.prefLabel,
                          fontSemiBold,
                          { color: theme.colors.textPrimary },
                        ]}
                      >
                        {hit.entry.word}
                      </Text>
                      <Text
                        numberOfLines={2}
                        style={[
                          styles.syncHint,
                          fontRegular,
                          { color: theme.colors.textSecondary },
                        ]}
                      >
                        {hit.entry.defs
                          .map((df) => (df.pos ? `${df.pos} ${df.def}` : df.def))
                          .join('；')}
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            )}

            {dictMsg && (
              <Text style={[styles.importMsg, fontRegular, { color: theme.colors.textSecondary }]}>
                {dictMsg}
              </Text>
            )}
          </View>
        )}
      </View>

      {/* Data Backup & Word List HTML Export */}
      <View style={[styles.card, cardSurface]}>
        <Text style={[styles.sectionTitle, fontMedium, { color: theme.colors.textMuted }]}>
          数据备份与词单导出
        </Text>

        <View style={styles.actionBtnRow}>
          <MoraPressable
            feedback="tap"
            disabled={backupBusy}
            onPress={() => void handleExportBackup()}
            style={[
              styles.secondaryBtn,
              styles.btnWithIcon,
              {
                backgroundColor: theme.colors.bgCardElevated,
                borderRadius: theme.radius.button,
                opacity: backupBusy ? 0.6 : 1,
              },
            ]}
          >
            <MoraIcon name="download" size={14} color={theme.colors.textPrimary} />
            <Text
              style={[styles.secondaryBtnText, fontMedium, { color: theme.colors.textPrimary }]}
            >
              备份学习数据
            </Text>
          </MoraPressable>
          <MoraPressable
            feedback="tap"
            disabled={backupBusy}
            onPress={() => setRestoreConfirmOpen(true)}
            style={[
              styles.secondaryBtn,
              styles.btnWithIcon,
              {
                backgroundColor: theme.colors.bgCardElevated,
                borderRadius: theme.radius.button,
                opacity: backupBusy ? 0.6 : 1,
              },
            ]}
          >
            <MoraIcon name="upload" size={14} color={theme.colors.textPrimary} />
            <Text
              style={[styles.secondaryBtnText, fontMedium, { color: theme.colors.textPrimary }]}
            >
              恢复备份
            </Text>
          </MoraPressable>
        </View>

        <View
          style={[
            styles.importArea,
            styles.prefRowBorder,
            { borderTopColor: semantics.dividerSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
            免费导出可打印词单（HTML → PDF）
          </Text>
          <MoraSegmentedControl
            options={PDF_SOURCE_OPTIONS}
            value={pdfSource}
            onChange={setPdfSource}
          />
          <MoraSegmentedControl
            options={PDF_LAYOUT_OPTIONS}
            value={pdfLayout}
            onChange={setPdfLayout}
          />
          <MoraPressable
            feedback="select"
            disabled={backupBusy}
            onPress={() => void handleExportWordListHtml()}
            style={[
              styles.secondaryBtn,
              styles.btnWithIcon,
              {
                backgroundColor: theme.colors.bgCardElevated,
                borderRadius: theme.radius.button,
                opacity: backupBusy ? 0.6 : 1,
              },
            ]}
          >
            <MoraIcon name="share" size={14} color={theme.colors.accentPrimary} />
            <Text
              style={[styles.secondaryBtnText, fontMedium, { color: theme.colors.accentPrimary }]}
            >
              生成词单 HTML 并分享打印
            </Text>
          </MoraPressable>
          <Text style={[styles.syncHint, fontRegular, { color: theme.colors.textMuted }]}>
            当前未内置原生打印组件，导出后用系统浏览器打开 HTML 即可选择「打印 → 存为 PDF」。
          </Text>
        </View>

        {backupMsg && (
          <Text style={[styles.importMsg, fontRegular, { color: theme.colors.textSecondary }]}>
            {backupMsg}
          </Text>
        )}
      </View>

      {/* About & Update Check */}
      <View style={[styles.card, cardSurface]}>
        <View style={styles.prefRow}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
              关于 Mora（词拍）
            </Text>
            <Text style={[styles.syncHint, fontRegular, { color: theme.colors.textMuted }]}>
              当前版本 {APP_VERSION}
            </Text>
          </View>
          <MoraPressable
            feedback="tap"
            disabled={checkingUpdate}
            onPress={() => void handleCheckUpdate()}
            style={[
              styles.smallPillBtn,
              {
                backgroundColor: theme.colors.bgCardElevated,
                borderRadius: theme.radius.pill,
                opacity: checkingUpdate ? 0.6 : 1,
              },
            ]}
          >
            <MoraIcon name="refresh-cw" size={13} color={theme.colors.accentPrimary} />
            <Text style={[styles.prefVal, fontMedium, { color: theme.colors.accentPrimary }]}>
              {checkingUpdate ? '检查中…' : '检查更新'}
            </Text>
          </MoraPressable>
        </View>
        {updateMsg && (
          <Text style={[styles.importMsg, fontRegular, { color: theme.colors.textSecondary }]}>
            {updateMsg}
          </Text>
        )}
        {updateResult?.hasUpdate && (
          <View
            style={[
              styles.downloadBanner,
              {
                backgroundColor: theme.colors.bgCardElevated,
                borderRadius: theme.radius.button,
              },
            ]}
          >
            {updateResult.notes.length > 0 && (
              <Text
                numberOfLines={4}
                style={[styles.syncHint, fontRegular, { color: theme.colors.textSecondary }]}
              >
                {updateResult.notes}
              </Text>
            )}
            <Pressable onPress={() => void Linking.openURL(updateResult.releaseUrl)}>
              <Text style={[styles.prefVal, fontMedium, { color: theme.colors.accentPrimary }]}>
                前往发布页下载
              </Text>
            </Pressable>
          </View>
        )}
      </View>

      {/* Custom Theme JSON */}
      <View style={[styles.card, cardSurface]}>
        <Pressable onPress={() => setShowCustomImport((v) => !v)} style={styles.prefRow}>
          <Text style={[styles.prefLabel, fontMedium, { color: theme.colors.textPrimary }]}>
            自定义主题包
          </Text>
          <View style={styles.rowRight}>
            <Text style={[styles.prefVal, fontMedium, { color: theme.colors.accentPrimary }]}>
              {showCustomImport ? '收起' : '展开'}
            </Text>
            <MoraIcon
              name={showCustomImport ? 'chevron-down' : 'chevron-right'}
              size={15}
              color={theme.colors.textMuted}
            />
          </View>
        </Pressable>

        {showCustomImport && (
          <View style={styles.importArea}>
            {customThemes.map((ct) => (
              <View
                key={ct.id}
                style={[
                  styles.catalogAudioBox,
                  {
                    backgroundColor: theme.colors.bgCardElevated,
                    borderRadius: theme.radius.button,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.prefLabel,
                    fontMedium,
                    { flex: 1, color: theme.colors.textPrimary },
                  ]}
                >
                  {ct.name}
                </Text>
                <Pressable onPress={() => removeCustomTheme(ct.id)} style={styles.inlineIconBtn}>
                  <MoraIcon name="trash-2" size={14} color={theme.colors.textMuted} />
                  <Text style={[styles.syncHint, fontRegular, { color: theme.colors.textMuted }]}>
                    删除
                  </Text>
                </Pressable>
              </View>
            ))}

            <TextInput
              multiline
              numberOfLines={5}
              value={jsonInput}
              onChangeText={setJsonInput}
              placeholder="粘贴主题包 JSON 配置…"
              placeholderTextColor={theme.colors.textMuted}
              style={[
                styles.jsonInput,
                fontRegular,
                {
                  color: theme.colors.textPrimary,
                  backgroundColor: theme.colors.bgCardElevated,
                  borderColor: semantics.dividerSubtle,
                  borderRadius: theme.radius.button,
                },
              ]}
            />
            <Pressable
              onPress={handleImport}
              style={[
                styles.applyBtn,
                { backgroundColor: theme.colors.accentPrimary, borderRadius: theme.radius.button },
              ]}
            >
              <Text style={[styles.applyBtnText, fontSemiBold, { color: semantics.onAccent }]}>
                校验并应用主题
              </Text>
            </Pressable>
            {importMsg && (
              <Text style={[styles.importMsg, fontRegular, { color: theme.colors.textSecondary }]}>
                {importMsg}
              </Text>
            )}
          </View>
        )}
      </View>

      {/* Restore Backup Confirmation Modal */}
      <Modal
        visible={restoreConfirmOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setRestoreConfirmOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setRestoreConfirmOpen(false)} />
          <View style={[styles.modalCard, sheetSurface]}>
            <Text style={[styles.modalTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
              确认恢复学习备份
            </Text>
            <Text style={[styles.descCopy, fontRegular, { color: theme.colors.textSecondary }]}>
              恢复将覆盖当前手机上的本地学习进度、笔记与自建词本。建议先点击「备份学习数据」保留当前快照。
            </Text>
            <View style={styles.actionBtnRow}>
              <MoraPressable
                feedback="tap"
                onPress={() => setRestoreConfirmOpen(false)}
                style={[
                  styles.secondaryBtn,
                  {
                    backgroundColor: theme.colors.bgCardElevated,
                    borderRadius: theme.radius.button,
                  },
                ]}
              >
                <Text
                  style={[styles.secondaryBtnText, fontMedium, { color: theme.colors.textPrimary }]}
                >
                  取消
                </Text>
              </MoraPressable>
              <MoraPressable
                feedback="select"
                onPress={() => void handleConfirmRestoreBackup()}
                style={[
                  styles.secondaryBtn,
                  {
                    backgroundColor: theme.colors.statusAgain,
                    borderRadius: theme.radius.button,
                  },
                ]}
              >
                <Text style={[styles.applyBtnText, fontSemiBold, { color: semantics.onAccent }]}>
                  选择文件并覆盖
                </Text>
              </MoraPressable>
            </View>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: 20,
    paddingBottom: 36,
    gap: 16,
  },
  pageTitle: {
    fontSize: 22,
  },
  card: {
    padding: 16,
    gap: 12,
  },
  sectionTitle: {
    fontSize: 12,
  },
  sectionHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  descCopy: {
    fontSize: 13,
    lineHeight: 20,
  },
  swatchRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    justifyContent: 'space-around',
    paddingVertical: 4,
    gap: 12,
  },
  swatchItem: {
    alignItems: 'center',
    gap: 8,
  },
  swatchRing: {
    width: 52,
    height: 52,
    borderRadius: 26,
    borderWidth: 2,
    padding: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatchCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    overflow: 'hidden',
  },
  swatchGlassBlob: {
    position: 'absolute',
    right: -10,
    bottom: -10,
    width: 36,
    height: 36,
    borderRadius: 18,
    opacity: 0.9,
  },
  swatchCheckBadge: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatchName: {
    fontSize: 13,
  },
  wpOrbRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 16,
    paddingVertical: 4,
  },
  wpOrbItem: {
    alignItems: 'center',
    gap: 4,
  },
  wpOrbRing: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 2,
    padding: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wpOrbCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    overflow: 'hidden',
  },
  wpOrbDeepBlob: {
    position: 'absolute',
    right: -8,
    bottom: -8,
    width: 24,
    height: 24,
    borderRadius: 12,
    opacity: 0.9,
  },
  wpOrbLightBlob: {
    position: 'absolute',
    left: -6,
    top: -6,
    width: 20,
    height: 20,
    borderRadius: 10,
    opacity: 0.72,
  },
  wpOrbName: {
    fontSize: 11,
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  stepBtn: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnText: {
    fontSize: 18,
  },
  stepperValue: {
    fontSize: 15,
    minWidth: 56,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  presetChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  presetChipText: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  prefRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 36,
    gap: 12,
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  prefRowBorder: {
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  prefLabel: {
    fontSize: 15,
  },
  prefVal: {
    fontSize: 14,
  },
  syncHint: {
    fontSize: 12,
    lineHeight: 18,
    fontVariant: ['tabular-nums'],
  },
  importArea: {
    gap: 12,
  },
  singleInput: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  jsonInput: {
    minHeight: 110,
    padding: 12,
    fontSize: 12,
    borderWidth: StyleSheet.hairlineWidth,
    textAlignVertical: 'top',
  },
  actionBtnRow: {
    flexDirection: 'row',
    gap: 12,
  },
  btnWithIcon: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
  },
  inlineIconBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  smallPillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  secondaryBtn: {
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  secondaryBtnText: {
    fontSize: 14,
  },
  applyBtn: {
    paddingVertical: 12,
    alignItems: 'center',
  },
  applyBtnText: {
    fontSize: 14,
  },
  importMsg: {
    fontSize: 13,
    lineHeight: 19,
  },
  downloadBanner: {
    padding: 12,
    gap: 8,
  },
  downloadTrack: {
    width: '100%',
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
  },
  downloadFill: {
    height: '100%',
    borderRadius: 2,
  },
  catalogBookItem: {
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  catalogBookHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  catalogTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  miniTag: {
    fontSize: 11,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: 'hidden',
  },
  catalogBadge: {
    fontSize: 12,
  },
  catalogAudioBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 12,
  },
  catalogAudioActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.42)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    padding: 20,
    gap: 14,
  },
  modalTitle: {
    fontSize: 17,
  },
});
