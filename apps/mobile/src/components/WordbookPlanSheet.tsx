import {
  DEFAULT_CATALOG_SOURCE,
  DEFAULT_RESOURCE_CATALOG,
  formatResourceSize,
  getCatalogSourceHint,
  getRecommendedCatalogSources,
  resolveWordbookPackages,
} from '@mora/core/catalog';
import {
  clampDailyNewGoal,
  DAILY_NEW_GOAL_PRESETS,
  estimateCompletionDate,
  type WordOrder,
} from '@mora/core/fsrs';
import { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useMobileStudyStore } from '../store/useMobileStudyStore.ts';
import {
  type CatalogDownloadProgress,
  cancelActiveCatalogDownload,
  downloadDictionaryPack,
  loadMobileCatalogSource,
  saveMobileCatalogSource,
} from '../sync/catalogDownload.ts';
import { getCardSurfaceStyle } from '../theme/surfaceStyles.ts';
import { useMoraFonts, useMoraTheme, useMoraThemeSemantics } from '../theme/ThemeProvider.tsx';
import { MoraIcon } from './MoraIcon.tsx';
import { MoraPressable } from './MoraPressable.tsx';
import { MoraSegmentedControl } from './MoraSegmentedControl.tsx';
import { MoraSwitch } from './MoraSwitch.tsx';

const WORD_ORDER_OPTIONS: readonly { value: WordOrder; label: string }[] = [
  { value: 'freq', label: '考频' },
  { value: 'ord', label: '正序' },
  { value: 'random', label: '乱序' },
];

interface WordbookPlanSheetProps {
  open: boolean;
  mode: 'onboarding' | 'switcher';
  onClose: () => void;
}

/**
 * Dual-purpose modal sheet:
 * - `onboarding`: clean 3-step first-run flow (选词书 -> 学习计划 -> 开始学习)
 * - `switcher`: in-place Home top-bar sheet to switch wordbooks & tune daily plan without leaving Home
 */
export function WordbookPlanSheet({ open, mode, onClose }: WordbookPlanSheetProps) {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();
  const study = useMobileStudyStore();

  const fontRegular = fonts.sansRegular
    ? { fontFamily: fonts.sansRegular }
    : { fontWeight: '400' as const };
  const fontMedium = fonts.sansMedium
    ? { fontFamily: fonts.sansMedium }
    : { fontWeight: '500' as const };
  const fontSemiBold = fonts.sansSemiBold
    ? { fontFamily: fonts.sansSemiBold }
    : { fontWeight: '600' as const };

  const sheetSurface = getCardSurfaceStyle(theme, semantics, {
    radius: theme.radius.card,
    elevated: true,
  });

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [selectedBookId, setSelectedBookId] = useState(study.activeBookId);
  const [goalDraft, setGoalDraft] = useState(study.dailyNewGoal);
  const [freeDraft, setFreeDraft] = useState(study.freeStudyMode);
  const [orderDraft, setOrderDraft] = useState<WordOrder>(study.wordOrder);
  const [sourceId, setSourceId] = useState(DEFAULT_CATALOG_SOURCE.sourceId);
  const [downloading, setDownloading] = useState(false);
  const [dlProgress, setDlProgress] = useState<CatalogDownloadProgress | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const recommendedSources = useMemo(
    () => getRecommendedCatalogSources({ preferMirror: true }),
    [],
  );

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setSelectedBookId(study.activeBookId);
    setGoalDraft(study.dailyNewGoal);
    setFreeDraft(study.freeStudyMode);
    setOrderDraft(study.wordOrder);
    setStatusMsg(null);
    void loadMobileCatalogSource()
      .then((cfg) => setSourceId(cfg.sourceId))
      .catch(() => undefined);
  }, [open, study.activeBookId, study.dailyNewGoal, study.freeStudyMode, study.wordOrder]);

  const catalogBooks = DEFAULT_RESOURCE_CATALOG.wordbooks;
  const displayBooks = useMemo(() => {
    if (study.wordbooks.length > 0) return study.wordbooks;
    return catalogBooks.map((b) => ({
      id: b.id,
      name: b.name,
      learned: 0,
      total: b.wordCount,
      isCustom: false,
      description: b.description,
      source: b.source,
      license: b.license,
      year: b.year,
      inclusionRule: b.inclusionRule,
      entryType: b.entryType,
      recommendedOrder: b.recommendedOrder,
    }));
  }, [study.wordbooks]);

  const activeBook = displayBooks.find((b) => b.id === selectedBookId) ?? displayBooks[0] ?? null;
  const remainingWords = Math.max(0, (activeBook?.total ?? 0) - (activeBook?.learned ?? 0));
  const etaDate = useMemo(
    () =>
      estimateCompletionDate(remainingWords, goalDraft, undefined, {
        freeStudyMode: freeDraft,
      }),
    [remainingWords, goalDraft, freeDraft],
  );

  const handleDownloadCoreDict = async () => {
    const resolved = resolveWordbookPackages(DEFAULT_RESOURCE_CATALOG, selectedBookId);
    if (!resolved) return;
    setDownloading(true);
    setDlProgress(null);
    setStatusMsg(null);
    try {
      const cfg = { sourceId, customBaseUrl: '' };
      await saveMobileCatalogSource(cfg);
      await study.closeWordsDbForReplace();
      const res = await downloadDictionaryPack(cfg, resolved.dictionaryPack, setDlProgress);
      await study.reloadOfflineAssets('离线词典已下载就绪', selectedBookId);
      setStatusMsg(
        `已就绪（${res.wordCount.toLocaleString()} 词 · ${formatResourceSize(res.fileSizeBytes)}）`,
      );
    } catch (err) {
      await study.reloadOfflineAssets().catch(() => undefined);
      setStatusMsg(err instanceof Error ? err.message : '下载失败，可切换镜像线路重试');
    } finally {
      setDownloading(false);
      setDlProgress(null);
    }
  };

  const handleSaveSwitcher = async () => {
    await study.setDailyPlan({
      dailyNewGoal: goalDraft,
      freeStudyMode: freeDraft,
      wordOrder: orderDraft,
    });
    if (selectedBookId && selectedBookId !== study.activeBookId) {
      await study.selectWordbook(selectedBookId);
    }
    onClose();
  };

  const handleFinishOnboarding = async () => {
    await study.setDailyPlan({
      dailyNewGoal: goalDraft,
      freeStudyMode: freeDraft,
      wordOrder: orderDraft,
    });
    await study.completeOnboarding({ bookId: selectedBookId });
    onClose();
  };

  if (!open) return null;

  return (
    <Modal
      visible={open}
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (mode === 'switcher') onClose();
      }}
      statusBarTranslucent
    >
      <View style={styles.backdrop}>
        {mode === 'switcher' && <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />}
        <View style={[styles.sheet, sheetSurface]}>
          <View style={[styles.header, { borderBottomColor: semantics.dividerSubtle }]}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={[styles.title, fontSemiBold, { color: theme.colors.textPrimary }]}>
                {mode === 'onboarding'
                  ? step === 1
                    ? '选择学习词书'
                    : step === 2
                      ? '设定学习计划'
                      : '准备就绪'
                  : '切换词书与计划'}
              </Text>
              {mode === 'onboarding' && (
                <Text style={[styles.subtitle, fontRegular, { color: theme.colors.textMuted }]}>
                  第 {step} / 3 步
                </Text>
              )}
            </View>
            {mode === 'switcher' && (
              <MoraPressable
                feedback="tap"
                noRipple
                accessibilityLabel="关闭"
                onPress={onClose}
                style={styles.closeBtn}
              >
                <MoraIcon name="x" size={18} color={theme.colors.textSecondary} />
              </MoraPressable>
            )}
          </View>

          <ScrollView contentContainerStyle={styles.body}>
            {(mode === 'switcher' || step === 1) && (
              <View style={styles.section}>
                <Text style={[styles.sectionLabel, fontMedium, { color: theme.colors.textMuted }]}>
                  词书列表
                </Text>
                {displayBooks.map((book) => {
                  const active = book.id === selectedBookId;
                  return (
                    <MoraPressable
                      key={book.id}
                      feedback="select"
                      scaleTo={0.99}
                      onPress={() => setSelectedBookId(book.id)}
                      style={[
                        styles.bookItem,
                        {
                          backgroundColor: active
                            ? theme.colors.bgCardElevated
                            : semantics.trackSubtle,
                          borderRadius: theme.radius.button,
                          borderWidth: active ? 1 : 0,
                          borderColor: active ? theme.colors.accentPrimary : 'transparent',
                        },
                      ]}
                    >
                      <View style={styles.bookHead}>
                        <View style={styles.bookTitleRow}>
                          <Text
                            style={[
                              styles.bookName,
                              fontSemiBold,
                              { color: theme.colors.textPrimary },
                            ]}
                          >
                            {book.name}
                          </Text>
                          {book.entryType === 'phrase' && (
                            <Text
                              style={[
                                styles.badge,
                                fontMedium,
                                {
                                  color: theme.colors.accentPrimary,
                                  backgroundColor: theme.colors.bgCard,
                                },
                              ]}
                            >
                              短语
                            </Text>
                          )}
                          {book.isCustom && (
                            <Text
                              style={[
                                styles.badge,
                                fontMedium,
                                {
                                  color: theme.colors.textSecondary,
                                  backgroundColor: theme.colors.bgCard,
                                },
                              ]}
                            >
                              自建
                            </Text>
                          )}
                        </View>
                        <Text
                          style={[
                            styles.bookCount,
                            fontRegular,
                            { color: theme.colors.textSecondary },
                          ]}
                        >
                          {book.learned > 0
                            ? `${book.learned}/${book.total} 词`
                            : `${book.total} 词`}
                        </Text>
                      </View>
                      {(book.source || book.license) && (
                        <Text
                          numberOfLines={2}
                          style={[styles.bookMeta, fontRegular, { color: theme.colors.textMuted }]}
                        >
                          {[
                            book.source ? `来源：${book.source}` : null,
                            book.license ? `许可：${book.license}` : null,
                            book.year ? `${book.year}` : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </Text>
                      )}
                    </MoraPressable>
                  );
                })}

                {study.wordsSource !== 'words.db' && (
                  <View
                    style={[
                      styles.downloadBox,
                      {
                        backgroundColor: theme.colors.bgCardElevated,
                        borderRadius: theme.radius.button,
                      },
                    ]}
                  >
                    <Text style={[styles.dlTitle, fontMedium, { color: theme.colors.textPrimary }]}>
                      下载离线词典（约 11 MB）
                    </Text>
                    <View style={styles.sourceRow}>
                      {recommendedSources.map((src) => {
                        const active = sourceId === src.id;
                        return (
                          <MoraPressable
                            key={src.id}
                            feedback="tap"
                            onPress={() => setSourceId(src.id)}
                            style={[
                              styles.chip,
                              {
                                backgroundColor: active
                                  ? theme.colors.accentPrimary
                                  : semantics.trackSubtle,
                                borderRadius: theme.radius.pill,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.chipText,
                                fontMedium,
                                {
                                  color: active ? semantics.onAccent : theme.colors.textSecondary,
                                },
                              ]}
                            >
                              {src.label}
                            </Text>
                          </MoraPressable>
                        );
                      })}
                    </View>
                    <Text style={[styles.dlHint, fontRegular, { color: theme.colors.textMuted }]}>
                      {getCatalogSourceHint(sourceId)}
                    </Text>
                    {dlProgress && (
                      <View style={styles.progressWrap}>
                        <View
                          style={[styles.progressTrack, { backgroundColor: semantics.trackSubtle }]}
                        >
                          <View
                            style={[
                              styles.progressFill,
                              {
                                width: `${dlProgress.percent}%`,
                                backgroundColor: theme.colors.accentPrimary,
                              },
                            ]}
                          />
                        </View>
                        <Text
                          style={[
                            styles.dlHint,
                            fontRegular,
                            { color: theme.colors.textSecondary },
                          ]}
                        >
                          {dlProgress.label} · {dlProgress.percent}%
                        </Text>
                      </View>
                    )}
                    <View style={styles.dlActionRow}>
                      <MoraPressable
                        feedback="select"
                        disabled={downloading}
                        onPress={() => void handleDownloadCoreDict()}
                        style={[
                          styles.primaryBtn,
                          {
                            flex: 1,
                            backgroundColor: theme.colors.accentPrimary,
                            borderRadius: theme.radius.button,
                            opacity: downloading ? 0.65 : 1,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.primaryBtnText,
                            fontSemiBold,
                            { color: semantics.onAccent },
                          ]}
                        >
                          {downloading ? '正在下载…' : '立即下载词典'}
                        </Text>
                      </MoraPressable>
                      {downloading && (
                        <MoraPressable
                          feedback="tap"
                          onPress={() => cancelActiveCatalogDownload()}
                          style={[
                            styles.secondaryBtn,
                            {
                              backgroundColor: semantics.trackSubtle,
                              borderRadius: theme.radius.button,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.secondaryBtnText,
                              fontMedium,
                              { color: theme.colors.statusAgain },
                            ]}
                          >
                            取消
                          </Text>
                        </MoraPressable>
                      )}
                    </View>
                    {statusMsg && (
                      <Text
                        style={[styles.dlHint, fontRegular, { color: theme.colors.textSecondary }]}
                      >
                        {statusMsg}
                      </Text>
                    )}
                  </View>
                )}
              </View>
            )}

            {(mode === 'switcher' || step === 2) && (
              <View
                style={[
                  styles.section,
                  mode === 'switcher' && {
                    paddingTop: 16,
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: semantics.dividerSubtle,
                  },
                ]}
              >
                <Text style={[styles.sectionLabel, fontMedium, { color: theme.colors.textMuted }]}>
                  学习计划
                </Text>

                <View style={styles.rowBetween}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text
                      style={[styles.rowTitle, fontMedium, { color: theme.colors.textPrimary }]}
                    >
                      不设计划，我要自由学
                    </Text>
                    <Text style={[styles.rowSub, fontRegular, { color: theme.colors.textMuted }]}>
                      开启后不因积压复习锁定今日新词
                    </Text>
                  </View>
                  <MoraSwitch
                    value={freeDraft}
                    onValueChange={setFreeDraft}
                    accessibilityLabel="不设计划自由学"
                  />
                </View>

                {!freeDraft && (
                  <View style={styles.goalBlock}>
                    <View style={styles.rowBetween}>
                      <Text
                        style={[styles.rowTitle, fontMedium, { color: theme.colors.textPrimary }]}
                      >
                        每日新学词数
                      </Text>
                      <View style={styles.stepperRow}>
                        <MoraPressable
                          feedback="tap"
                          onPress={() => setGoalDraft((g) => clampDailyNewGoal(g - 5))}
                          style={[styles.stepCircle, { backgroundColor: semantics.trackSubtle }]}
                        >
                          <Text
                            style={[
                              styles.stepSymbol,
                              fontSemiBold,
                              { color: theme.colors.textPrimary },
                            ]}
                          >
                            -
                          </Text>
                        </MoraPressable>
                        <Text
                          style={[
                            styles.goalValue,
                            fontSemiBold,
                            { color: theme.colors.accentPrimary },
                          ]}
                        >
                          {goalDraft}
                        </Text>
                        <MoraPressable
                          feedback="tap"
                          onPress={() => setGoalDraft((g) => clampDailyNewGoal(g + 5))}
                          style={[styles.stepCircle, { backgroundColor: semantics.trackSubtle }]}
                        >
                          <Text
                            style={[
                              styles.stepSymbol,
                              fontSemiBold,
                              { color: theme.colors.textPrimary },
                            ]}
                          >
                            +
                          </Text>
                        </MoraPressable>
                      </View>
                    </View>

                    <View style={styles.presetRow}>
                      {DAILY_NEW_GOAL_PRESETS.filter((p) => p <= 60 || p === 100).map((preset) => {
                        const active = goalDraft === preset;
                        return (
                          <MoraPressable
                            key={preset}
                            feedback="tap"
                            onPress={() => setGoalDraft(preset)}
                            style={[
                              styles.chip,
                              {
                                backgroundColor: active
                                  ? theme.colors.accentPrimary
                                  : semantics.trackSubtle,
                                borderRadius: theme.radius.pill,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.chipText,
                                fontMedium,
                                {
                                  color: active ? semantics.onAccent : theme.colors.textSecondary,
                                },
                              ]}
                            >
                              {preset}
                            </Text>
                          </MoraPressable>
                        );
                      })}
                    </View>

                    <Text
                      style={[styles.etaText, fontRegular, { color: theme.colors.textSecondary }]}
                    >
                      {etaDate
                        ? `剩余 ${remainingWords.toLocaleString()} 词 · 预计 ${etaDate} 学完`
                        : '当前词书已全部学完'}
                    </Text>
                  </View>
                )}

                <View style={styles.rowBetween}>
                  <Text style={[styles.rowTitle, fontMedium, { color: theme.colors.textPrimary }]}>
                    选词顺序
                  </Text>
                  <MoraSegmentedControl
                    options={WORD_ORDER_OPTIONS}
                    value={orderDraft}
                    onChange={setOrderDraft}
                  />
                </View>
              </View>
            )}

            {mode === 'onboarding' && step === 3 && (
              <View style={styles.readyCard}>
                <View
                  style={[styles.readyIconBox, { backgroundColor: theme.colors.bgCardElevated }]}
                >
                  <MoraIcon name="check" size={24} color={theme.colors.accentPrimary} />
                </View>
                <Text
                  style={[styles.readyTitle, fontSemiBold, { color: theme.colors.textPrimary }]}
                >
                  一切准备就绪
                </Text>
                <Text
                  style={[styles.readyDesc, fontRegular, { color: theme.colors.textSecondary }]}
                >
                  当前词书：{activeBook?.name ?? '未选择'}
                  {'\n'}
                  {freeDraft
                    ? '模式：自由学习（不设每日新词限制）'
                    : `每日新学：${goalDraft} 词${etaDate ? ` · 预计 ${etaDate} 学完` : ''}`}
                  {'\n'}
                  选词顺序：
                  {orderDraft === 'freq' ? '考频优先' : orderDraft === 'random' ? '乱序' : '正序'}
                </Text>
                <Text style={[styles.readyHint, fontRegular, { color: theme.colors.textMuted }]}>
                  后续可随时点首页左上角词书名称调整计划，或在「设置」下载离线语音包与开启云同步。
                </Text>
              </View>
            )}
          </ScrollView>

          <View style={[styles.footer, { borderTopColor: semantics.dividerSubtle }]}>
            {mode === 'switcher' ? (
              <MoraPressable
                feedback="select"
                onPress={() => void handleSaveSwitcher()}
                style={[
                  styles.primaryBtn,
                  {
                    flex: 1,
                    backgroundColor: theme.colors.accentPrimary,
                    borderRadius: theme.radius.button,
                  },
                ]}
              >
                <Text style={[styles.primaryBtnText, fontSemiBold, { color: semantics.onAccent }]}>
                  应用切换与计划
                </Text>
              </MoraPressable>
            ) : (
              <>
                {step > 1 && (
                  <MoraPressable
                    feedback="tap"
                    onPress={() => setStep((s) => (s === 3 ? 2 : 1))}
                    style={[
                      styles.secondaryBtn,
                      {
                        backgroundColor: semantics.trackSubtle,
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
                      上一步
                    </Text>
                  </MoraPressable>
                )}
                {step < 3 ? (
                  <MoraPressable
                    feedback="select"
                    onPress={() => setStep((s) => (s === 1 ? 2 : 3))}
                    style={[
                      styles.primaryBtn,
                      {
                        flex: 1,
                        backgroundColor: theme.colors.accentPrimary,
                        borderRadius: theme.radius.button,
                      },
                    ]}
                  >
                    <Text
                      style={[styles.primaryBtnText, fontSemiBold, { color: semantics.onAccent }]}
                    >
                      下一步
                    </Text>
                  </MoraPressable>
                ) : (
                  <MoraPressable
                    feedback="select"
                    onPress={() => void handleFinishOnboarding()}
                    style={[
                      styles.primaryBtn,
                      {
                        flex: 1,
                        backgroundColor: theme.colors.accentPrimary,
                        borderRadius: theme.radius.button,
                      },
                    ]}
                  >
                    <Text
                      style={[styles.primaryBtnText, fontSemiBold, { color: semantics.onAccent }]}
                    >
                      开始学习
                    </Text>
                  </MoraPressable>
                )}
              </>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.42)',
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '86%',
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  title: { fontSize: 18 },
  subtitle: { fontSize: 12, fontVariant: ['tabular-nums'] },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    padding: 20,
    gap: 20,
  },
  section: { gap: 12 },
  sectionLabel: { fontSize: 12 },
  bookItem: {
    padding: 14,
    gap: 6,
  },
  bookHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  bookTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    flexWrap: 'wrap',
  },
  bookName: { fontSize: 15 },
  badge: {
    fontSize: 11,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: 'hidden',
  },
  bookCount: { fontSize: 12, fontVariant: ['tabular-nums'] },
  bookMeta: { fontSize: 11, lineHeight: 16 },
  downloadBox: {
    padding: 14,
    gap: 10,
  },
  dlTitle: { fontSize: 14 },
  sourceRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  dlHint: { fontSize: 12, lineHeight: 18, fontVariant: ['tabular-nums'] },
  progressWrap: { gap: 6 },
  progressTrack: { height: 4, borderRadius: 2, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 2 },
  dlActionRow: { flexDirection: 'row', gap: 8 },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  rowTitle: { fontSize: 15 },
  rowSub: { fontSize: 12 },
  goalBlock: { gap: 12 },
  stepperRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  stepCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepSymbol: { fontSize: 18, lineHeight: 20 },
  goalValue: { fontSize: 20, minWidth: 36, textAlign: 'center', fontVariant: ['tabular-nums'] },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 12, paddingVertical: 6 },
  chipText: { fontSize: 12, fontVariant: ['tabular-nums'] },
  etaText: { fontSize: 13, fontVariant: ['tabular-nums'] },
  readyCard: {
    alignItems: 'center',
    paddingVertical: 16,
    gap: 12,
  },
  readyIconBox: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  readyTitle: { fontSize: 20 },
  readyDesc: { fontSize: 14, lineHeight: 24, textAlign: 'center', fontVariant: ['tabular-nums'] },
  readyHint: { fontSize: 12, lineHeight: 19, textAlign: 'center', paddingHorizontal: 12 },
  footer: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  primaryBtn: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: { fontSize: 15 },
  secondaryBtn: {
    paddingVertical: 12,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: { fontSize: 14 },
});
