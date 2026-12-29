import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  clearExternalTtsApiKey,
  DEFAULT_EXTERNAL_TTS_CONFIG,
  type ExternalTtsProvider,
  loadExternalTtsConfig,
  saveExternalTtsConfig,
} from '../../audio/ttsConfig.ts';
import { type MemoryPace, useMobileStudyStore } from '../../store/useMobileStudyStore.ts';
import {
  type LanTransferProgress,
  pickAndImportLocalOfflineFile,
  pickLocalWallpaperImage,
  receiveLanOfflineAssets,
} from '../../sync/lanPackTransfer.ts';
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

  // LAN pack transfer & local import state
  const [showLanPanel, setShowLanPanel] = useState(false);
  const [lanUrl, setLanUrl] = useState('');
  const [lanToken, setLanToken] = useState('');
  const [lanBusy, setLanBusy] = useState(false);
  const [lanProgress, setLanProgress] = useState<LanTransferProgress | null>(null);
  const [lanMsg, setLanMsg] = useState<string | null>(null);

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

  const handleReceiveLanPacks = async () => {
    setLanBusy(true);
    setLanMsg(null);
    setLanProgress(null);
    try {
      const res = await receiveLanOfflineAssets(lanUrl, lanToken, setLanProgress);
      await study.reloadOfflineAssets('离线资源已更新');
      const parts: string[] = [];
      if (res.receivedWordsDb) parts.push('离线词典');
      if (res.receivedPacks.length > 0) parts.push(`语音包 ${res.receivedPacks.join('、')}`);
      setLanMsg(`接收完成：${parts.join(' 与 ')}`);
    } catch (err) {
      setLanMsg(err instanceof Error ? err.message : '接收失败，请检查地址和配对码');
    } finally {
      setLanBusy(false);
    }
  };

  const handlePickLocalOfflineFile = async () => {
    setLanBusy(true);
    setLanMsg(null);
    try {
      const res = await pickAndImportLocalOfflineFile();
      if (!res.canceled) {
        await study.reloadOfflineAssets(res.summary);
        setLanMsg(res.summary ?? '导入完成');
      }
    } catch (err) {
      setLanMsg(err instanceof Error ? err.message : '导入失败');
    } finally {
      setLanBusy(false);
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
              <Pressable
                key={t.id}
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
              </Pressable>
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
                <Pressable
                  key={p.id}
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
                </Pressable>
              );
            })}
          </View>
        </View>

        <Pressable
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
        </Pressable>

        <Pressable
          onPress={study.toggleSyllablesOnReveal}
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: theme.colors.borderSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>
            揭晓时拆分音节
          </Text>
          <Text style={[styles.prefVal, { color: theme.colors.textSecondary }]}>
            {study.showSyllablesOnReveal ? '开' : '关'}
          </Text>
        </Pressable>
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
            <Pressable
              onPress={() => setSyncEnabled((v) => !v)}
              style={[
                styles.prefRow,
                styles.prefRowBorder,
                { borderTopColor: theme.colors.borderSubtle },
              ]}
            >
              <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>
                启用云同步
              </Text>
              <Text style={[styles.prefVal, { color: theme.colors.accentPrimary }]}>
                {syncEnabled ? '已开启' : '未开启'}
              </Text>
            </Pressable>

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
        <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>离线资源</Text>
        <View style={styles.prefRow}>
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>词典数据</Text>
          <Text style={[styles.prefVal, { color: theme.colors.textSecondary }]}>
            {study.wordsSource === 'words.db'
              ? `已加载 ${study.wordsTotalInDb} 词`
              : '内置基础词表'}
          </Text>
        </View>
        <View
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: theme.colors.borderSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>离线语音包</Text>
          <Text style={[styles.prefVal, { color: theme.colors.textSecondary }]}>
            {study.installedPacks.length > 0
              ? study.installedPacks.map((p) => `${p.packId} (${p.entryCount})`).join('、')
              : '未导入（当前走系统语音）'}
          </Text>
        </View>

        <Pressable
          onPress={() => setShowLanPanel((v) => !v)}
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: theme.colors.borderSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>
            局域网接收与本机导入
          </Text>
          <Text style={[styles.prefVal, { color: theme.colors.accentPrimary }]}>
            {showLanPanel ? '收起' : '展开'}
          </Text>
        </Pressable>

        {showLanPanel && (
          <View style={styles.importArea}>
            <Text style={[styles.syncHint, { color: theme.colors.textMuted }]}>
              在电脑端「设置 → 数据与工具」开启局域网传包后，填入下方地址与 6 位配对码。
            </Text>
            <TextInput
              value={lanUrl}
              onChangeText={setLanUrl}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="电脑地址，例如 http://192.168.1.10:51234"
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
              value={lanToken}
              onChangeText={setLanToken}
              keyboardType="number-pad"
              maxLength={6}
              placeholder="6 位配对码"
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
                onPress={() => void handleReceiveLanPacks()}
                disabled={lanBusy}
                style={[
                  styles.secondaryBtn,
                  {
                    backgroundColor: theme.colors.accentPrimary,
                    borderRadius: theme.radius.button,
                    opacity: lanBusy ? 0.6 : 1,
                  },
                ]}
              >
                <Text style={styles.applyBtnText}>{lanBusy ? '接收中…' : '从电脑接收'}</Text>
              </Pressable>
              <Pressable
                onPress={() => void handlePickLocalOfflineFile()}
                disabled={lanBusy}
                style={[
                  styles.secondaryBtn,
                  {
                    backgroundColor: theme.colors.bgCardElevated,
                    borderRadius: theme.radius.button,
                  },
                ]}
              >
                <Text style={[styles.secondaryBtnText, { color: theme.colors.textPrimary }]}>
                  选本机文件
                </Text>
              </Pressable>
            </View>
            {lanProgress && lanBusy && (
              <Text style={[styles.syncHint, { color: theme.colors.textSecondary }]}>
                正在接收 {lanProgress.currentFileName}（{lanProgress.fileIndex}/
                {lanProgress.totalFiles}）· {lanProgress.percent}%
              </Text>
            )}
            {lanMsg && (
              <Text style={[styles.importMsg, { color: theme.colors.textSecondary }]}>
                {lanMsg}
              </Text>
            )}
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
});
