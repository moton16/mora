import { buildStudyCalendar } from '@mora/core/fsrs';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { MoraIcon } from '../../components/MoraIcon.tsx';
import {
  MoraAnimatedCadenceBar,
  MoraAnimatedProgressBar,
} from '../../components/MoraMotionParts.tsx';
import { MoraPressable } from '../../components/MoraPressable.tsx';
import { WordbookPlanSheet } from '../../components/WordbookPlanSheet.tsx';
import { WordSearchSheet } from '../../components/WordSearchSheet.tsx';
import { useBreakpoint } from '../../layout/useBreakpoint.ts';
import { selectMobileHomePlan, useMobileStudyStore } from '../../store/useMobileStudyStore.ts';
import { getCardSurfaceStyle } from '../../theme/surfaceStyles.ts';
import { useMoraFonts, useMoraTheme, useMoraThemeSemantics } from '../../theme/ThemeProvider.tsx';

/**
 * Design System v2 Home Screen:
 * - compact (< 640dp): strictly 3 visual blocks (top wordbook + search icon -> progress & 7-day bars
 *   -> Learn/Review dual cards + 1-line consolidation strip), flex 1.25 / 0.78 spacers, 18px bottom anchor.
 * - expanded (>= 1024dp): centered max-width 960dp 3-row equal-height 2-col Bento.
 */
export default function HomeScreen() {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();
  const layout = useBreakpoint();
  const router = useRouter();
  const study = useMobileStudyStore();

  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  const fontRegular = fonts.sansRegular
    ? { fontFamily: fonts.sansRegular }
    : { fontWeight: '400' as const };
  const fontMedium = fonts.sansMedium
    ? { fontFamily: fonts.sansMedium }
    : { fontWeight: '500' as const };
  const fontSemiBold = fonts.sansSemiBold
    ? { fontFamily: fonts.sansSemiBold }
    : { fontWeight: '600' as const };
  const serifMedium = fonts.serifMedium
    ? { fontFamily: fonts.serifMedium }
    : { fontWeight: '500' as const };

  const cardSurface = getCardSurfaceStyle(theme, semantics, { radius: theme.radius.card });
  const stripSurface = getCardSurfaceStyle(theme, semantics, { radius: theme.radius.button });

  const plan = selectMobileHomePlan(study);
  const completed = study.completedToday;
  const reviewCount = plan.queue.length;
  const backlogCount = plan.reliefSelectedCount;
  const newCount =
    study.wordsSource === 'words.db' || study.words.length > 0 ? plan.gate.effectiveNewToday : 0;
  const dailyTotal = Math.max(1, completed + reviewCount + newCount);
  const progressPct = Math.min(100, Math.round((completed / dailyTotal) * 100));
  const etaMinutes = Math.max(1, Math.round(reviewCount * 0.2 + newCount * 0.3));

  const statusLine =
    reviewCount === 0 && newCount === 0 && completed === 0
      ? study.wordsSource === 'words.db'
        ? '今日任务已清空'
        : '请先下载词书开始学习'
      : plan.gate.zone === 'red' && !study.freeStudyMode
        ? '先消化手头复习，今天暂缓新词'
        : plan.gate.zone === 'yellow' && !study.freeStudyMode
          ? '今天复习略多，新词已适当减少'
          : `预计还需 ${etaMinutes} 分钟`;

  const calendar = useMemo(
    () => buildStudyCalendar(study.reviewLogs, { nowMs: Date.now(), weeks: 12 }),
    [study.reviewLogs],
  );

  const cadence = calendar.last7Days.map((pt) => ({
    dateIso: pt.dateIso,
    day: pt.dayLabel,
    count: pt.isToday ? Math.max(pt.count, completed) : pt.count,
    isToday: pt.isToday,
  }));
  const maxDayCount = Math.max(...cadence.map((d) => d.count), 1);

  const latestArticle = study.articles[0] ?? null;
  const activeBook =
    study.wordbooks.find((b) => b.id === study.activeBookId) ?? study.wordbooks[0] ?? null;
  const activeBookName = activeBook?.name ?? '选择学习词书';
  const activeBookCountText =
    study.wordsSource === 'words.db' || activeBook?.isCustom
      ? activeBook
        ? `${activeBook.learned}/${activeBook.total} 词`
        : `${study.wordsTotalInDb} 词`
      : '去下载';

  const openLearn = () => {
    if (study.words.length === 0) {
      setSwitcherOpen(true);
      return;
    }
    if (study.learnSession.status !== 'active') study.startLearn();
    router.push('/learn');
  };

  const openReview = async () => {
    if (reviewCount === 0) {
      if (newCount > 0 && study.words.length > 0) {
        openLearn();
      } else {
        router.push('/walkman');
      }
      return;
    }
    await study.startReview();
    router.push('/review');
  };

  const openArticleOrContent = () => {
    if (latestArticle) {
      router.push({ pathname: '/article', params: { id: latestArticle.id } });
    } else {
      router.replace('/content');
    }
  };

  const showOnboarding = study.initialized && !study.onboardingCompleted;

  if (layout.tier === 'compact') {
    return (
      <View style={[styles.compactRoot, { backgroundColor: theme.colors.bgCanvas }]}>
        {/* Block 1: Top bar wordbook pill (opens in-place switcher) + discreet search icon */}
        <View style={styles.headerRow}>
          <MoraPressable
            feedback="tap"
            noRipple
            scaleTo={0.985}
            onPress={() => setSwitcherOpen(true)}
            style={styles.bookTitleRow}
          >
            <MoraIcon name="book-open" size={15} color={theme.colors.textSecondary} />
            <Text
              numberOfLines={1}
              style={[styles.bookName, fontSemiBold, { color: theme.colors.textPrimary }]}
            >
              {activeBookName}
            </Text>
            <MoraIcon name="chevron-down" size={14} color={theme.colors.textMuted} />
          </MoraPressable>
          <View style={styles.headerRight}>
            <Text style={[styles.metaText, fontRegular, { color: theme.colors.textMuted }]}>
              {activeBookCountText}
            </Text>
            <MoraPressable
              feedback="tap"
              noRipple
              accessibilityLabel="查词"
              onPress={() => setSearchOpen(true)}
              style={styles.searchIconBtn}
            >
              <MoraIcon name="search" size={17} color={theme.colors.textSecondary} />
            </MoraPressable>
          </View>
        </View>

        {study.bootstrapError && (
          <MoraPressable
            feedback="tap"
            onPress={() => void study.retryBootstrap()}
            style={[
              styles.errorStrip,
              { backgroundColor: theme.colors.bgCardElevated, borderRadius: theme.radius.button },
            ]}
          >
            <Text
              numberOfLines={2}
              style={[styles.errorText, fontRegular, { color: theme.colors.statusAgain }]}
            >
              {study.bootstrapError} · 点此重试
            </Text>
          </MoraPressable>
        )}

        <View style={{ flex: 1.25 }} />

        {/* Block 2: Progress counter + thin bar + 7-day cadence micro-chart */}
        <View style={styles.centerProgress}>
          <Text style={[styles.eyebrow, fontMedium, { color: theme.colors.textMuted }]}>
            今日已完成
          </Text>
          <View style={styles.counterRow}>
            <Text style={[styles.counterDone, fontSemiBold, { color: theme.colors.textPrimary }]}>
              {completed}
            </Text>
            <Text style={[styles.counterSep, fontRegular, { color: theme.colors.textMuted }]}>
              /
            </Text>
            <Text style={[styles.counterTotal, fontMedium, { color: theme.colors.textSecondary }]}>
              {dailyTotal}
            </Text>
          </View>

          <MoraAnimatedProgressBar percent={progressPct} widthStyle={styles.progressTrack} />
          <Text style={[styles.statusLine, fontRegular, { color: theme.colors.textSecondary }]}>
            {statusLine}
          </Text>

          <MoraPressable
            feedback="tap"
            noRipple
            scaleTo={0.985}
            onPress={() => router.push('/stats')}
            style={styles.cadenceRow}
          >
            {cadence.map((pt) => (
              <View key={pt.dateIso} style={styles.cadenceCol}>
                <View style={styles.cadenceTrack}>
                  <MoraAnimatedCadenceBar
                    heightPct={Math.max(24, Math.round((pt.count / maxDayCount) * 100))}
                    isToday={Boolean(pt.isToday)}
                  />
                </View>
                <Text
                  style={[
                    styles.cadenceDay,
                    pt.isToday ? fontMedium : fontRegular,
                    {
                      color: pt.isToday ? theme.colors.accentPrimary : theme.colors.textMuted,
                    },
                  ]}
                >
                  {pt.day}
                </Text>
              </View>
            ))}
          </MoraPressable>
        </View>

        <View style={{ flex: 0.78 }} />

        {/* Block 3: Learn/Review dual cards + single-line consolidation strip */}
        <View style={styles.compactBottomBlock}>
          <View style={styles.actionRow}>
            <View style={[styles.actionCard, cardSurface]}>
              <MoraPressable
                feedback="select"
                scaleTo={0.98}
                onPress={openLearn}
                style={styles.actionCardInner}
              >
                <View style={styles.actionHeadRow}>
                  <Text
                    style={[styles.actionTitle, fontMedium, { color: theme.colors.textSecondary }]}
                  >
                    新学
                  </Text>
                  <MoraIcon name="arrow-up-right" size={15} color={theme.colors.textMuted} />
                </View>
                <View style={styles.actionFoot}>
                  <Text
                    style={[styles.actionNum, fontSemiBold, { color: theme.colors.textPrimary }]}
                  >
                    {newCount}
                  </Text>
                  <Text style={[styles.actionSub, fontRegular, { color: theme.colors.textMuted }]}>
                    {study.words.length === 0
                      ? '先下载词书'
                      : newCount > 0
                        ? `约 ${Math.max(2, Math.round(newCount * 0.3))} 分钟`
                        : '今日暂缓'}
                  </Text>
                </View>
              </MoraPressable>
              {plan.gate.zone === 'red' && !study.freeStudyMode && study.words.length > 0 && (
                <MoraPressable
                  feedback="tap"
                  onPress={() => study.addExtraNew(5)}
                  style={[styles.softOverrideBtn, { borderTopColor: semantics.dividerSubtle }]}
                >
                  <Text
                    style={[
                      styles.softOverrideText,
                      fontMedium,
                      { color: theme.colors.accentPrimary },
                    ]}
                  >
                    + 仍想学 5 个
                  </Text>
                </MoraPressable>
              )}
            </View>

            <View style={[styles.actionCard, cardSurface, reviewCount === 0 && styles.dimCard]}>
              <MoraPressable
                feedback="select"
                scaleTo={0.98}
                onPress={() => void openReview()}
                style={styles.actionCardInner}
              >
                <View style={styles.actionHeadRow}>
                  <Text
                    style={[styles.actionTitle, fontMedium, { color: theme.colors.textSecondary }]}
                  >
                    复习
                  </Text>
                  <MoraIcon name="arrow-up-right" size={15} color={theme.colors.textMuted} />
                </View>
                <View style={styles.actionFoot}>
                  <Text
                    style={[
                      styles.actionNum,
                      fontSemiBold,
                      {
                        color:
                          reviewCount > 0 ? theme.colors.accentPrimary : theme.colors.textMuted,
                      },
                    ]}
                  >
                    {reviewCount}
                  </Text>
                  <Text style={[styles.actionSub, fontRegular, { color: theme.colors.textMuted }]}>
                    {reviewCount === 0
                      ? newCount > 0
                        ? '暂无待复习 · 去新学'
                        : '暂无待复习 · 随身听'
                      : backlogCount > 0
                        ? `含 ${backlogCount} 个积压词`
                        : `约 ${etaMinutes} 分钟`}
                  </Text>
                </View>
              </MoraPressable>
            </View>
          </View>

          <MoraPressable
            feedback="tap"
            scaleTo={0.988}
            onPress={openArticleOrContent}
            style={[styles.articleStrip, stripSurface]}
          >
            <Text
              numberOfLines={1}
              style={[styles.articleStripText, fontMedium, { color: theme.colors.textSecondary }]}
            >
              {latestArticle ? (
                <>
                  巩固短文 · <Text style={serifMedium}>{latestArticle.title}</Text>
                </>
              ) : (
                '巩固短文 · 暂无短文，去导入'
              )}
            </Text>
            <MoraIcon name="chevron-right" size={15} color={theme.colors.textMuted} />
          </MoraPressable>
        </View>

        <WordbookPlanSheet
          open={switcherOpen || showOnboarding}
          mode={showOnboarding ? 'onboarding' : 'switcher'}
          onClose={() => setSwitcherOpen(false)}
        />
        <WordSearchSheet open={searchOpen} onClose={() => setSearchOpen(false)} />
      </View>
    );
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.bgCanvas }}
      contentContainerStyle={styles.wideScrollContent}
    >
      <View style={[styles.wideContainer, { maxWidth: layout.tier === 'expanded' ? 960 : 640 }]}>
        <View style={styles.headerRow}>
          <MoraPressable
            feedback="tap"
            noRipple
            onPress={() => setSwitcherOpen(true)}
            style={styles.bookTitleRow}
          >
            <MoraIcon name="book-open" size={15} color={theme.colors.textSecondary} />
            <Text style={[styles.bookName, fontSemiBold, { color: theme.colors.textPrimary }]}>
              {activeBookName}
            </Text>
            <MoraIcon name="chevron-down" size={14} color={theme.colors.textMuted} />
          </MoraPressable>
          <View style={styles.headerRight}>
            <Text style={[styles.metaText, fontRegular, { color: theme.colors.textMuted }]}>
              已装载 {study.wordsTotalInDb} 词 · 离线语音包 {study.installedPacks.length} 个
            </Text>
            <MoraPressable
              feedback="tap"
              noRipple
              accessibilityLabel="查词"
              onPress={() => setSearchOpen(true)}
              style={styles.searchIconBtn}
            >
              <MoraIcon name="search" size={17} color={theme.colors.textSecondary} />
            </MoraPressable>
          </View>
        </View>

        {study.bootstrapError && (
          <MoraPressable
            feedback="tap"
            onPress={() => void study.retryBootstrap()}
            style={[
              styles.errorStrip,
              { backgroundColor: theme.colors.bgCardElevated, borderRadius: theme.radius.button },
            ]}
          >
            <Text style={[styles.errorText, fontRegular, { color: theme.colors.statusAgain }]}>
              {study.bootstrapError} · 点此重试
            </Text>
          </MoraPressable>
        )}

        <View style={layout.tier === 'expanded' ? styles.bentoRow : styles.stackCol}>
          <MoraPressable
            feedback="tap"
            scaleTo={0.988}
            onPress={() => router.push('/stats')}
            style={[styles.bentoCard, layout.tier === 'expanded' && { flex: 1.32 }, cardSurface]}
          >
            <Text style={[styles.eyebrow, fontMedium, { color: theme.colors.textMuted }]}>
              今日进度 · 查看统计
            </Text>
            <View style={styles.counterRow}>
              <Text style={[styles.counterDone, fontSemiBold, { color: theme.colors.textPrimary }]}>
                {completed}
              </Text>
              <Text style={[styles.counterSep, fontRegular, { color: theme.colors.textMuted }]}>
                /
              </Text>
              <Text
                style={[styles.counterTotal, fontMedium, { color: theme.colors.textSecondary }]}
              >
                {dailyTotal}
              </Text>
            </View>
            <MoraAnimatedProgressBar percent={progressPct} widthStyle={styles.progressTrackWide} />
            <Text style={[styles.statusLine, fontRegular, { color: theme.colors.textSecondary }]}>
              {statusLine}
            </Text>
          </MoraPressable>

          <MoraPressable
            feedback="tap"
            scaleTo={0.988}
            onPress={() => setSwitcherOpen(true)}
            style={[styles.bentoCard, layout.tier === 'expanded' && { flex: 0.92 }, cardSurface]}
          >
            <Text style={[styles.eyebrow, fontMedium, { color: theme.colors.textMuted }]}>
              在学词书 · 切换与计划
            </Text>
            <Text style={[styles.bookCardTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
              {activeBookName}
            </Text>
            <Text style={[styles.actionSub, fontRegular, { color: theme.colors.textSecondary }]}>
              {study.wordsSource === 'words.db' || activeBook?.isCustom
                ? `${activeBookCountText} · 每日新学 ${study.freeStudyMode ? '自由学' : `${study.dailyNewGoal} 词`}`
                : '点此下载离线词书与设定计划'}
            </Text>
          </MoraPressable>
        </View>

        <View style={layout.tier === 'expanded' ? styles.bentoRow : styles.stackCol}>
          <View style={[styles.actionRow, layout.tier === 'expanded' && { flex: 1.32 }]}>
            <View style={[styles.actionCard, cardSurface]}>
              <MoraPressable
                feedback="select"
                scaleTo={0.98}
                onPress={openLearn}
                style={styles.actionCardInner}
              >
                <View style={styles.actionHeadRow}>
                  <Text
                    style={[styles.actionTitle, fontMedium, { color: theme.colors.textSecondary }]}
                  >
                    新学
                  </Text>
                  <MoraIcon name="arrow-up-right" size={15} color={theme.colors.textMuted} />
                </View>
                <View style={styles.actionFoot}>
                  <Text
                    style={[styles.actionNum, fontSemiBold, { color: theme.colors.textPrimary }]}
                  >
                    {newCount}
                  </Text>
                  <Text style={[styles.actionSub, fontRegular, { color: theme.colors.textMuted }]}>
                    {newCount > 0
                      ? `约 ${Math.max(2, Math.round(newCount * 0.3))} 分钟`
                      : '今日暂缓'}
                  </Text>
                </View>
              </MoraPressable>
            </View>

            <View style={[styles.actionCard, cardSurface, reviewCount === 0 && styles.dimCard]}>
              <MoraPressable
                feedback="select"
                scaleTo={0.98}
                onPress={() => void openReview()}
                style={styles.actionCardInner}
              >
                <View style={styles.actionHeadRow}>
                  <Text
                    style={[styles.actionTitle, fontMedium, { color: theme.colors.textSecondary }]}
                  >
                    复习
                  </Text>
                  <MoraIcon name="arrow-up-right" size={15} color={theme.colors.textMuted} />
                </View>
                <View style={styles.actionFoot}>
                  <Text
                    style={[
                      styles.actionNum,
                      fontSemiBold,
                      {
                        color:
                          reviewCount > 0 ? theme.colors.accentPrimary : theme.colors.textMuted,
                      },
                    ]}
                  >
                    {reviewCount}
                  </Text>
                  <Text style={[styles.actionSub, fontRegular, { color: theme.colors.textMuted }]}>
                    {reviewCount === 0
                      ? '暂无待复习'
                      : backlogCount > 0
                        ? `含 ${backlogCount} 个积压词`
                        : `约 ${etaMinutes} 分钟`}
                  </Text>
                </View>
              </MoraPressable>
            </View>
          </View>

          <View style={[styles.actionRow, layout.tier === 'expanded' && { flex: 0.92 }]}>
            <MoraPressable
              feedback="tap"
              scaleTo={0.98}
              onPress={() => router.push('/walkman')}
              style={[styles.quickTile, cardSurface]}
            >
              <View style={styles.actionHeadRow}>
                <Text
                  style={[styles.quickTitle, fontSemiBold, { color: theme.colors.textPrimary }]}
                >
                  随身听
                </Text>
                <MoraIcon name="arrow-up-right" size={15} color={theme.colors.textMuted} />
              </View>
              <Text style={[styles.actionSub, fontRegular, { color: theme.colors.textMuted }]}>
                循环听记预习
              </Text>
            </MoraPressable>
            <MoraPressable
              feedback="tap"
              scaleTo={0.98}
              onPress={() => router.push('/dictation')}
              style={[styles.quickTile, cardSurface]}
            >
              <View style={styles.actionHeadRow}>
                <Text
                  style={[styles.quickTitle, fontSemiBold, { color: theme.colors.textPrimary }]}
                >
                  听写
                </Text>
                <MoraIcon name="arrow-up-right" size={15} color={theme.colors.textMuted} />
              </View>
              <Text style={[styles.actionSub, fontRegular, { color: theme.colors.textMuted }]}>
                手写与键盘默写
              </Text>
            </MoraPressable>
          </View>
        </View>
      </View>

      <WordbookPlanSheet
        open={switcherOpen || showOnboarding}
        mode={showOnboarding ? 'onboarding' : 'switcher'}
        onClose={() => setSwitcherOpen(false)}
      />
      <WordSearchSheet open={searchOpen} onClose={() => setSearchOpen(false)} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  compactRoot: {
    flex: 1,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 18,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 36,
    gap: 12,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchIconBtn: {
    width: 32,
    height: 32,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bookTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  bookName: {
    fontSize: 16,
    flexShrink: 1,
  },
  metaText: {
    fontSize: 13,
    fontVariant: ['tabular-nums'],
  },
  errorStrip: {
    marginTop: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  errorText: {
    fontSize: 12,
  },
  centerProgress: {
    alignItems: 'center',
    gap: 8,
  },
  eyebrow: {
    fontSize: 13,
  },
  counterRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
  },
  counterDone: {
    fontSize: 44,
    fontVariant: ['tabular-nums'],
  },
  counterSep: {
    fontSize: 20,
  },
  counterTotal: {
    fontSize: 22,
    fontVariant: ['tabular-nums'],
  },
  progressTrack: {
    width: 180,
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
    marginTop: 4,
  },
  progressTrackWide: {
    width: '100%',
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
    marginVertical: 8,
  },
  statusLine: {
    fontSize: 13,
    marginTop: 4,
  },
  cadenceRow: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 12,
  },
  cadenceCol: {
    alignItems: 'center',
    gap: 4,
  },
  cadenceTrack: {
    width: 8,
    height: 28,
    justifyContent: 'flex-end',
  },
  cadenceDay: {
    fontSize: 11,
  },
  compactBottomBlock: {
    gap: 12,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 12,
  },
  actionCard: {
    flex: 1,
    minHeight: 132,
    overflow: 'hidden',
  },
  dimCard: {
    opacity: 0.72,
  },
  actionCardInner: {
    flex: 1,
    padding: 16,
    justifyContent: 'space-between',
  },
  actionHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  actionTitle: {
    fontSize: 15,
  },
  actionFoot: {
    gap: 4,
  },
  actionNum: {
    fontSize: 32,
    fontVariant: ['tabular-nums'],
  },
  actionSub: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  softOverrideBtn: {
    paddingVertical: 10,
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  softOverrideText: {
    fontSize: 13,
  },
  articleStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  articleStripText: {
    flex: 1,
    fontSize: 13,
  },
  wideScrollContent: {
    padding: 24,
    alignItems: 'center',
  },
  wideContainer: {
    width: '100%',
    gap: 16,
  },
  bentoRow: {
    flexDirection: 'row',
    gap: 16,
  },
  stackCol: {
    gap: 16,
  },
  bentoCard: {
    padding: 20,
    gap: 8,
  },
  bookCardTitle: {
    fontSize: 20,
    marginTop: 4,
  },
  quickTile: {
    flex: 1,
    padding: 16,
    justifyContent: 'space-between',
    minHeight: 132,
  },
  quickTitle: {
    fontSize: 16,
  },
});
