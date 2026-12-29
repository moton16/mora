import {
  CATALOG_SOURCE_PRESETS,
  type CatalogAudioPack,
  type CatalogDictionaryPack,
  type CatalogSourceConfig,
  type CatalogSourcePresetId,
  DEFAULT_CATALOG_SOURCE,
  DEFAULT_RESOURCE_CATALOG,
  formatResourceSize,
  type ResourceCatalogV1,
  resolveWordbookPackages,
} from '@mora/core/catalog';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  clearExternalTtsApiKey,
  DEFAULT_EXTERNAL_TTS_CONFIG,
  type ExternalTtsProvider,
  loadExternalTtsConfig,
  saveExternalTtsConfig,
} from '../../audio/ttsConfig.ts';
import { MoraPressable } from '../../components/MoraPressable.tsx';
import { MoraSwitch } from '../../components/MoraSwitch.tsx';
import { type MemoryPace, useMobileStudyStore } from '../../store/useMobileStudyStore.ts';
import {
  type CatalogDownloadProgress,
  downloadAudioPack,
  downloadDictionaryPack,
  fetchRemoteCatalog,
  loadMobileCatalogSource,
  pickAndImportLocalOfflineFile,
  pickLocalWallpaperImage,
  saveMobileCatalogSource,
} from '../../sync/catalogDownload.ts';
import {
  DEFAULT_MOBILE_WEBDAV_URL,
  formatMobileSyncStatus,
  type MobileSyncMode,
} from '../../sync/mobileSyncService.ts';
import { useMobileThemeStore, useMoraTheme } from '../../theme/ThemeProvider.tsx';
import { MOBILE_WALLPAPER_PRESETS } from '../../theme/wallpaperPresets.ts';

const PACES: { id: MemoryPace; label: string }[] = [
  { id: 'relaxed', label: '轻松' },
  { id: 'balanced', label: '均衡' },
  { id: 'solid', label: '扎实' },
];

const SYNC_MODES: { id: MobileSyncMode; label: string }[] = [
  { id: 'auto', label: '自动' },
  { id: 'manual', label: '仅手动' },
];

const TTS_PROVIDERS: { id: ExternalTtsProvider; label: string }[] = [
  { id: 'none', label: '关闭' },
  { id: 'lan_kokoro', label: '局域网' },
  { id: 'azure', label: '微软语音' },
];

const CATALOG_SOURCES: { id: CatalogSourcePresetId; label: string }[] = [
  ...CATALOG_SOURCE_PRESETS.map((p) => ({ id: p.id as CatalogSourcePresetId, label: p.label })),
  { id: 'custom', label: '自定义' },
];

export default function SettingsScreen() {
  const theme = useMoraTheme();
  const themes = useMobileThemeStore((s) => s.themes);
  const activeThemeId = useMobileThemeStore((s) => s.activeThemeId);
  const wallpaperId = useMobileThemeStore((s) => s.wallpaperId);
  const customWallpaperUri = useMobileThemeStore((s) => s.customWallpaperUri);
  const setThemeById = useMobileThemeStore((s) => s.setThemeById);
  const setWallpaperId = useMobileThemeStore((s) => s.setWallpaperId);
  const setCustomWallpaper = useMobileThemeStore((s) => s.setCustomWallpaper);
  const clearCustomWallpaper = useMobileThemeStore((s) => s.clearCustomWallpaper);
  const importCustomTheme = useMobileThemeStore((s) => s.importCustomTheme);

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
  }, []);

  const isGlassTheme = theme.mode === 'wallpaper-glass' && theme.glass.enabled;
  const syncSummary = useMemo(() => formatMobileSyncStatus(study.syncStatus), [study.syncStatus]);

  const handleImport = () => {
    const res = importCustomTheme(jsonInput);
    if (!res.ok) {
      setImportMsg(`主题格式校验未通过：${res.errors?.[0] ?? '请检查 JSON'}`);
      return;
    }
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

  const handleDownloadDictionary = async (pack: CatalogDictionaryPack, bookId?: string) => {
    setDownloadBusyId(pack.id);
    setDownloadProgress(null);
    setCatalogMsg(null);
    try {
      await study.closeWordsDbForReplace();
      const res = await downloadDictionaryPack(catalogSource, pack, setDownloadProgress);
      await study.reloadOfflineAssets('离线词典已就绪', bookId);
      setCatalogMsg(
        `词书已下载就绪（${res.wordCount.toLocaleString()} 词 · ${formatResourceSize(res.fileSizeBytes)}）`,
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
      setCatalogMsg(
        `已下载「${pack.name}」（${res.entryCount.toLocaleString()} 条 · ${formatResourceSize(res.fileSizeBytes)}）`,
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
      setCatalogMsg('已移除离线语音包并释放存储空间');
    } catch (err) {
      setCatalogMsg(err instanceof Error ? err.message : '移除语音包失败');
    } finally {
      setDownloadBusyId(null);
    }
  };

  const handlePickLocalOfflineFile = async () => {
    setDownloadBusyId('local-import');
    setCatalogMsg(null);
    try {
      await study.closeWordsDbForReplace();
      const res = await pickAndImportLocalOfflineFile();
      if (!res.canceled) {
        await study.reloadOfflineAssets(res.summary);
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

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.bgCanvas }}
      contentContainerStyle={styles.container}
    >
      <Text style={[styles.pageTitle, { color: theme.colors.textPrimary }]}>外观与设置</Text>

      <View
        style={[
          styles.card,
          { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
        ]}
      >
        <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>主题风格</Text>
        <View style={styles.chipRow}>
          {themes.map((t) => {
            const active = t.id === activeThemeId;
            return (
              <MoraPressable
                key={t.id}
                feedback="select"
                scaleTo={0.96}
                onPress={() => setThemeById(t.id)}
                style={[
                  styles.chip,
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
                    styles.chipText,
                    { color: active ? '#FFFFFF' : theme.colors.textPrimary },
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
              { borderTopColor: theme.colors.borderSubtle },
            ]}
          >
            <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>背景壁纸</Text>
            <View style={styles.chipRow}>
              {MOBILE_WALLPAPER_PRESETS.map((wp) => {
                const active = !customWallpaperUri && wallpaperId === wp.id;
                return (
                  <Pressable
                    key={wp.id}
                    onPress={() => setWallpaperId(wp.id)}
                    style={[
                      styles.chip,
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
                        styles.chipText,
                        { color: active ? '#FFFFFF' : theme.colors.textPrimary },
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
                  {
                    backgroundColor: theme.colors.bgCardElevated,
                    borderRadius: theme.radius.button,
                  },
                ]}
              >
                <Text style={[styles.secondaryBtnText, { color: theme.colors.textPrimary }]}>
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
                  <Text style={[styles.secondaryBtnText, { color: theme.colors.textSecondary }]}>
                    恢复预设
                  </Text>
                </Pressable>
              )}
            </View>
          </View>
        )}
      </View>

      <View
        style={[
          styles.card,
          { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
        ]}
      >
        <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>学习偏好</Text>

        <View style={styles.prefRow}>
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>复习节奏</Text>
          <View style={styles.segRow}>
            {PACES.map((p) => {
              const active = study.memoryPace === p.id;
              return (
                <MoraPressable
                  key={p.id}
                  feedback="select"
                  scaleTo={0.95}
                  onPress={() => study.setMemoryPace(p.id)}
                  style={[
                    styles.segBtn,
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
                      styles.segText,
                      { color: active ? '#FFFFFF' : theme.colors.textSecondary },
                    ]}
                  >
                    {p.label}
                  </Text>
                </MoraPressable>
              );
            })}
          </View>
        </View>

        <MoraPressable
          feedback="toggle"
          noRipple
          scaleTo={0.99}
          onPress={study.toggleAccentMode}
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: theme.colors.borderSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>默认发音</Text>
          <Text style={[styles.prefVal, { color: theme.colors.textSecondary }]}>
            {study.accentMode === 'us' ? '美音' : '英音'}
          </Text>
        </MoraPressable>

        <View
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: theme.colors.borderSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>
            揭晓时拆分音节
          </Text>
          <MoraSwitch
            value={study.showSyllablesOnReveal}
            onValueChange={study.toggleSyllablesOnReveal}
            accessibilityLabel="揭晓时拆分音节"
          />
        </View>
      </View>

      <View
        style={[
          styles.card,
          { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
        ]}
      >
        <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>交互与声音</Text>

        <View style={styles.prefRow}>
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>自动朗读单词</Text>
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
            { borderTopColor: theme.colors.borderSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>按键音效</Text>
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
            { borderTopColor: theme.colors.borderSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>触觉反馈</Text>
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
            { borderTopColor: theme.colors.borderSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>减弱动效</Text>
          <MoraSwitch
            value={study.reducedMotion}
            onValueChange={study.setReducedMotion}
            accessibilityLabel="减弱动效"
          />
        </View>
      </View>

      {/* Cloud Sync Card */}
      <View
        style={[
          styles.card,
          { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
        ]}
      >
        <Pressable onPress={() => setShowSyncPanel((v) => !v)} style={styles.prefRow}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>云同步</Text>
            <Text style={[styles.syncHint, { color: theme.colors.textMuted }]}>
              {syncSummary.headline} · {syncSummary.detail}
            </Text>
          </View>
          <Text style={[styles.prefVal, { color: theme.colors.accentPrimary }]}>
            {showSyncPanel ? '收起' : '配置'}
          </Text>
        </Pressable>

        {showSyncPanel && (
          <View style={styles.importArea}>
            <View
              style={[
                styles.prefRow,
                styles.prefRowBorder,
                { borderTopColor: theme.colors.borderSubtle },
              ]}
            >
              <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>
                启用云同步
              </Text>
              <MoraSwitch
                value={syncEnabled}
                onValueChange={setSyncEnabled}
                accessibilityLabel="启用云同步"
              />
            </View>

            <View style={styles.prefRow}>
              <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>同步方式</Text>
              <View style={styles.segRow}>
                {SYNC_MODES.map((m) => {
                  const active = syncMode === m.id;
                  return (
                    <Pressable
                      key={m.id}
                      onPress={() => setSyncMode(m.id)}
                      style={[
                        styles.segBtn,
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
                          styles.segText,
                          { color: active ? '#FFFFFF' : theme.colors.textSecondary },
                        ]}
                      >
                        {m.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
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
                {
                  color: theme.colors.textPrimary,
                  backgroundColor: theme.colors.bgCardElevated,
                  borderColor: theme.colors.borderSubtle,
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
                {
                  color: theme.colors.textPrimary,
                  backgroundColor: theme.colors.bgCardElevated,
                  borderColor: theme.colors.borderSubtle,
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
                {
                  color: theme.colors.textPrimary,
                  backgroundColor: theme.colors.bgCardElevated,
                  borderColor: theme.colors.borderSubtle,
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
                <Text style={[styles.secondaryBtnText, { color: theme.colors.textPrimary }]}>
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
                <Text style={[styles.secondaryBtnText, { color: theme.colors.textPrimary }]}>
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
              <Text style={styles.applyBtnText}>保存同步设置</Text>
            </Pressable>

            {study.syncConfig.hasStoredPassword && (
              <Pressable
                onPress={() => {
                  void study.clearSyncPassword();
                  setSyncMsg('已清除保存的密码');
                }}
                style={{ alignItems: 'center', paddingVertical: 4 }}
              >
                <Text style={[styles.importMsg, { color: theme.colors.textMuted }]}>
                  移除已保存的应用密码
                </Text>
              </Pressable>
            )}

            {syncMsg && (
              <Text style={[styles.importMsg, { color: theme.colors.textSecondary }]}>
                {syncMsg}
              </Text>
            )}
          </View>
        )}
      </View>

      <View
        style={[
          styles.card,
          { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
        ]}
      >
        <Pressable onPress={() => setShowCatalogPanel((v) => !v)} style={styles.prefRow}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>
              词书与离线语音
            </Text>
            <Text style={[styles.syncHint, { color: theme.colors.textMuted }]}>
              {study.wordsSource === 'words.db'
                ? `已装载 ${study.wordsTotalInDb.toLocaleString()} 词`
                : '尚未下载词书'}
              {' · '}
              {study.installedPacks.length > 0
                ? `${study.installedPacks.length} 个语音包已配套`
                : '未下离线语音'}
            </Text>
          </View>
          <Text style={[styles.prefVal, { color: theme.colors.accentPrimary }]}>
            {showCatalogPanel ? '收起' : '管理'}
          </Text>
        </Pressable>

        {showCatalogPanel && (
          <View style={styles.importArea}>
            <View
              style={[
                styles.prefRow,
                styles.prefRowBorder,
                { borderTopColor: theme.colors.borderSubtle },
              ]}
            >
              <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>下载线路</Text>
              <Pressable
                onPress={() => void handleRefreshCatalog()}
                disabled={catalogRefreshing || downloadBusyId !== null}
              >
                <Text style={[styles.prefVal, { color: theme.colors.accentPrimary }]}>
                  {catalogRefreshing ? '刷新中…' : '刷新清单'}
                </Text>
              </Pressable>
            </View>

            <View style={styles.chipRow}>
              {CATALOG_SOURCES.map((src) => {
                const active = catalogSource.sourceId === src.id;
                return (
                  <Pressable
                    key={src.id}
                    onPress={() => updateCatalogSource({ ...catalogSource, sourceId: src.id })}
                    style={[
                      styles.segBtn,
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
                        styles.segText,
                        { color: active ? '#FFFFFF' : theme.colors.textSecondary },
                      ]}
                    >
                      {src.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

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
                  {
                    color: theme.colors.textPrimary,
                    backgroundColor: theme.colors.bgCardElevated,
                    borderColor: theme.colors.borderSubtle,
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
                  <Text style={[styles.syncHint, { color: theme.colors.textPrimary }]}>
                    正在下载 {downloadProgress.label}
                  </Text>
                  <Text style={[styles.syncHint, { color: theme.colors.textSecondary }]}>
                    {formatResourceSize(downloadProgress.bytesWritten)} /{' '}
                    {formatResourceSize(downloadProgress.totalBytes)} · {downloadProgress.percent}%
                  </Text>
                </View>
                <View
                  style={[styles.downloadTrack, { backgroundColor: theme.colors.borderSubtle }]}
                >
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
              </View>
            )}

            {catalogMsg && (
              <Text style={[styles.importMsg, { color: theme.colors.textSecondary }]}>
                {catalogMsg}
              </Text>
            )}

            {catalog.wordbooks.map((book) => {
              const resolved = resolveWordbookPackages(catalog, book.id);
              const audioPack = resolved?.audioPack ?? null;
              const hasDict = study.wordsSource === 'words.db';
              const audioInstalled = audioPack
                ? study.installedPacks.some((p) => p.packId === audioPack.packId)
                : false;
              const isActive = hasDict && study.activeBookId === book.id;
              const isBusy = downloadBusyId !== null;

              return (
                <View
                  key={book.id}
                  style={[styles.catalogBookItem, { borderTopColor: theme.colors.borderSubtle }]}
                >
                  <View style={styles.catalogBookHead}>
                    <View style={{ flex: 1, gap: 4 }}>
                      <View style={styles.catalogTitleRow}>
                        <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>
                          {book.name}
                        </Text>
                        {isActive && (
                          <Text
                            style={[styles.catalogBadge, { color: theme.colors.accentPrimary }]}
                          >
                            在学中
                          </Text>
                        )}
                      </View>
                      <Text style={[styles.syncHint, { color: theme.colors.textMuted }]}>
                        {book.description}
                      </Text>
                    </View>
                    <Text style={[styles.syncHint, { color: theme.colors.textSecondary }]}>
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
                            {
                              backgroundColor: theme.colors.accentPrimary,
                              borderRadius: theme.radius.button,
                              opacity: isBusy ? 0.6 : 1,
                            },
                          ]}
                        >
                          <Text style={styles.applyBtnText}>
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
                              style={[styles.secondaryBtnText, { color: theme.colors.textPrimary }]}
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
                          style={[styles.secondaryBtnText, { color: theme.colors.textPrimary }]}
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
                        style={[styles.syncHint, { flex: 1, color: theme.colors.textSecondary }]}
                      >
                        配套离线语音 · {formatResourceSize(audioPack.sizeBytes)}（含美/英音与例句）
                      </Text>
                      {audioInstalled ? (
                        <View style={styles.catalogAudioActions}>
                          <Text style={[styles.catalogBadge, { color: theme.colors.statusGood }]}>
                            已配套
                          </Text>
                          <Pressable
                            onPress={() => void handleRemoveAudioPack(audioPack.packId)}
                            disabled={isBusy}
                          >
                            <Text style={[styles.syncHint, { color: theme.colors.textMuted }]}>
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

            <Pressable
              onPress={() => void handlePickLocalOfflineFile()}
              disabled={downloadBusyId !== null}
              style={[
                styles.prefRow,
                styles.prefRowBorder,
                { borderTopColor: theme.colors.borderSubtle },
              ]}
            >
              <Text style={[styles.syncHint, { color: theme.colors.textMuted }]}>
                无网环境？从本机文件导入（.mpack / words.db）
              </Text>
              <Text style={[styles.prefVal, { color: theme.colors.accentPrimary }]}>选择文件</Text>
            </Pressable>
          </View>
        )}

        <Pressable
          onPress={() => setShowTtsPanel((v) => !v)}
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: theme.colors.borderSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>扩展补充发音</Text>
          <Text style={[styles.prefVal, { color: theme.colors.accentPrimary }]}>
            {showTtsPanel ? '收起' : ttsProvider === 'none' ? '未开启' : '已配置'}
          </Text>
        </Pressable>

        {showTtsPanel && (
          <View style={styles.importArea}>
            <View style={styles.segRow}>
              {TTS_PROVIDERS.map((p) => {
                const active = ttsProvider === p.id;
                return (
                  <Pressable
                    key={p.id}
                    onPress={() => setTtsProvider(p.id)}
                    style={[
                      styles.segBtn,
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
                        styles.segText,
                        { color: active ? '#FFFFFF' : theme.colors.textSecondary },
                      ]}
                    >
                      {p.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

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
                  {
                    color: theme.colors.textPrimary,
                    backgroundColor: theme.colors.bgCardElevated,
                    borderColor: theme.colors.borderSubtle,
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
                    {
                      color: theme.colors.textPrimary,
                      backgroundColor: theme.colors.bgCardElevated,
                      borderColor: theme.colors.borderSubtle,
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
                    {
                      color: theme.colors.textPrimary,
                      backgroundColor: theme.colors.bgCardElevated,
                      borderColor: theme.colors.borderSubtle,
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
                <Text style={styles.applyBtnText}>保存语音设置</Text>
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
                  <Text style={[styles.secondaryBtnText, { color: theme.colors.textSecondary }]}>
                    清除密钥
                  </Text>
                </Pressable>
              )}
            </View>
            {ttsMsg && (
              <Text style={[styles.importMsg, { color: theme.colors.textSecondary }]}>
                {ttsMsg}
              </Text>
            )}
          </View>
        )}
      </View>

      <View
        style={[
          styles.card,
          { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
        ]}
      >
        <Pressable onPress={() => setShowCustomImport((v) => !v)} style={styles.prefRow}>
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>自定义主题包</Text>
          <Text style={[styles.prefVal, { color: theme.colors.accentPrimary }]}>
            {showCustomImport ? '收起' : '展开'}
          </Text>
        </Pressable>

        {showCustomImport && (
          <View style={styles.importArea}>
            <TextInput
              multiline
              numberOfLines={5}
              value={jsonInput}
              onChangeText={setJsonInput}
              placeholder="粘贴主题包 JSON 配置…"
              placeholderTextColor={theme.colors.textMuted}
              style={[
                styles.jsonInput,
                {
                  color: theme.colors.textPrimary,
                  backgroundColor: theme.colors.bgCardElevated,
                  borderColor: theme.colors.borderSubtle,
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
              <Text style={styles.applyBtnText}>校验并应用主题</Text>
            </Pressable>
            {importMsg && (
              <Text style={[styles.importMsg, { color: theme.colors.textSecondary }]}>
                {importMsg}
              </Text>
            )}
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: 20,
    gap: 16,
  },
  pageTitle: {
    fontSize: 22,
    fontWeight: '600',
  },
  card: {
    padding: 16,
    gap: 12,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '500',
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '500',
  },
  prefRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 36,
    gap: 12,
  },
  prefRowBorder: {
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  prefLabel: {
    fontSize: 15,
    fontWeight: '500',
  },
  prefVal: {
    fontSize: 14,
  },
  syncHint: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  segRow: {
    flexDirection: 'row',
    gap: 8,
  },
  segBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  segText: {
    fontSize: 13,
    fontWeight: '500',
  },
  importArea: {
    gap: 10,
  },
  singleInput: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    borderWidth: 1,
  },
  jsonInput: {
    minHeight: 110,
    padding: 12,
    fontSize: 12,
    borderWidth: 1,
    textAlignVertical: 'top',
  },
  actionBtnRow: {
    flexDirection: 'row',
    gap: 10,
  },
  secondaryBtn: {
    flex: 1,
    paddingVertical: 10,
    alignItems: 'center',
  },
  secondaryBtnText: {
    fontSize: 14,
    fontWeight: '500',
  },
  applyBtn: {
    paddingVertical: 12,
    alignItems: 'center',
  },
  applyBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
  },
  importMsg: {
    fontSize: 13,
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
    gap: 10,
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
    gap: 8,
  },
  catalogBadge: {
    fontSize: 12,
    fontWeight: '600',
  },
  catalogAudioBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10,
  },
  catalogAudioActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
});
