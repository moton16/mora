import { buildStudyCalendar } from '@mora/core/fsrs';
import { useRouter } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SAMPLE_MOBILE_ARTICLE, WEEKLY_CADENCE } from '../../data/starterWords.ts';
import { useBreakpoint } from '../../layout/useBreakpoint.ts';
import { selectMobileHomePlan, useMobileStudyStore } from '../../store/useMobileStudyStore.ts';
import { useMoraTheme } from '../../theme/ThemeProvider.tsx';

/**
 * Design System v2 Home Screen:
 * - compact (< 640dp): calm 3-section vertical rhythm (top wordbook, progress + 7-day bars,
 *   Learn/Review tiles + 1-line consolidation strip), flex 1.25 / 0.78 spacers, 18px bottom anchor.
 * - expanded (>= 1024dp): centered max-width 960dp 3-row equal-height 2-col Bento.
 */
export default function HomeScreen() {
  const theme = useMoraTheme();
  const layout = useBreakpoint();
  const router = useRouter();
  const study = useMobileStudyStore();

  const plan = selectMobileHomePlan(study);
  const completed = study.completedToday;
  const reviewCount = plan.queue.length;
  const backlogCount = plan.reliefSelectedCount;
  const newCount = plan.gate.effectiveNewToday;
  const dailyTotal = Math.max(1, completed + reviewCount + newCount);
  const progressPct = Math.min(100, Math.round((completed / dailyTotal) * 100));
  const etaMinutes = Math.max(1, Math.round(reviewCount * 0.2 + newCount * 0.3));

  const statusLine =
    plan.gate.zone === 'red'
      ? '先消化手头复习，今天暂缓新词'
      : plan.gate.zone === 'yellow'
        ? '今天复习略多，新词已适当减少'
        : `预计还需 ${etaMinutes} 分钟`;

  const calendar = useMemo(
    () => buildStudyCalendar(study.reviewLogs, { nowMs: Date.now(), weeks: 12 }),
    [study.reviewLogs],
  );

  const cadence =
    study.reviewLogs.length > 0
      ? calendar.last7Days.map((pt) => ({
          day: pt.dayLabel,
          count: pt.isToday ? Math.max(pt.count, completed) : pt.count,
          isToday: pt.isToday,
        }))
      : WEEKLY_CADENCE.map((pt) =>
          pt.isToday ? { ...pt, count: Math.max(pt.count, completed) } : pt,
        );
  const maxDayCount = Math.max(...cadence.map((d) => d.count), 1);

  const latestArticle = study.articles[0] ?? SAMPLE_MOBILE_ARTICLE;

  const openLearn = () => {
    if (study.learnSession.status !== 'active') study.startLearn();
    router.push('/learn');
  };

  const openReview = () => {
    if (study.reviewSession.status !== 'active') study.startReview();
    router.push('/review');
  };

  if (layout.tier === 'compact') {
    return (
      <View style={[styles.compactRoot, { backgroundColor: theme.colors.bgCanvas }]}>
        <View style={styles.headerRow}>
          <Text style={[styles.bookName, { color: theme.colors.textPrimary }]}>
            考研 · 六级核心词
          </Text>
          <Text style={[styles.metaText, { color: theme.colors.textMuted }]}>
            {study.wordsSource === 'words.db' ? `${study.wordsTotalInDb} 词` : '离线就绪'}
          </Text>
        </View>

        <View style={{ flex: 1.25 }} />

        <View style={styles.centerProgress}>
          <Text style={[styles.eyebrow, { color: theme.colors.textMuted }]}>今日已完成</Text>
          <View style={styles.counterRow}>
            <Text style={[styles.counterDone, { color: theme.colors.textPrimary }]}>
              {completed}
            </Text>
            <Text style={[styles.counterSep, { color: theme.colors.textMuted }]}>/</Text>
            <Text style={[styles.counterTotal, { color: theme.colors.textSecondary }]}>
              {dailyTotal}
            </Text>
          </View>

          <View style={[styles.progressTrack, { backgroundColor: theme.colors.borderSubtle }]}>
            <View
              style={[
                styles.progressFill,
                {
                  width: `${progressPct}%`,
                  backgroundColor: theme.colors.accentPrimary,
                },
              ]}
            />
          </View>
          <Text style={[styles.statusLine, { color: theme.colors.textSecondary }]}>
            {statusLine}
          </Text>

          <Pressable onPress={() => router.push('/stats')} style={styles.cadenceRow}>
            {cadence.map((pt) => (
              <View key={pt.day} style={styles.cadenceCol}>
                <View style={styles.cadenceTrack}>
                  <View
                    style={[
                      styles.cadenceBar,
                      {
                        height: `${Math.max(24, Math.round((pt.count / maxDayCount) * 100))}%`,
                        backgroundColor: pt.isToday
                          ? theme.colors.accentPrimary
                          : theme.colors.borderSubtle,
                      },
                    ]}
                  />
                </View>
                <Text
                  style={[
                    styles.cadenceDay,
                    {
                      color: pt.isToday ? theme.colors.accentPrimary : theme.colors.textMuted,
                    },
                  ]}
                >
                  {pt.day}
                </Text>
              </View>
            ))}
          </Pressable>
        </View>

        <View style={{ flex: 0.78 }} />

        <View style={styles.compactBottomBlock}>
          <View style={styles.actionRow}>
            <View
              style={[
                styles.actionCard,
                {
                  backgroundColor: theme.colors.bgCard,
                  borderRadius: theme.radius.card,
                },
              ]}
            >
              <Pressable onPress={openLearn} style={styles.actionCardInner}>
                <Text style={[styles.actionTitle, { color: theme.colors.textSecondary }]}>
                  新学
                </Text>
                <View style={styles.actionFoot}>
                  <Text style={[styles.actionNum, { color: theme.colors.textPrimary }]}>
                    {newCount}
                  </Text>
                  <Text style={[styles.actionSub, { color: theme.colors.textMuted }]}>
                    {newCount > 0
                      ? `约 ${Math.max(2, Math.round(newCount * 0.3))} 分钟`
                      : '今日暂缓'}
                  </Text>
                </View>
              </Pressable>
              {plan.gate.zone === 'red' && (
                <Pressable
                  onPress={() => study.addExtraNew(5)}
                  style={[styles.softOverrideBtn, { borderTopColor: theme.colors.borderSubtle }]}
                >
                  <Text style={[styles.softOverrideText, { color: theme.colors.accentPrimary }]}>
                    + 仍想学 5 个
                  </Text>
                </Pressable>
              )}
            </View>

            <View
              style={[
                styles.actionCard,
                {
                  backgroundColor: theme.colors.bgCard,
                  borderRadius: theme.radius.card,
                },
              ]}
            >
              <Pressable onPress={openReview} style={styles.actionCardInner}>
                <Text style={[styles.actionTitle, { color: theme.colors.accentPrimary }]}>
                  复习
                </Text>
                <View style={styles.actionFoot}>
                  <Text style={[styles.actionNum, { color: theme.colors.textPrimary }]}>
                    {reviewCount}
                  </Text>
                  <Text style={[styles.actionSub, { color: theme.colors.textMuted }]}>
                    {backlogCount > 0 ? `含 ${backlogCount} 个积压词` : `约 ${etaMinutes} 分钟`}
                  </Text>
                </View>
              </Pressable>
            </View>
          </View>

          <Pressable
            onPress={() => router.push({ pathname: '/article', params: { id: latestArticle.id } })}
            style={[
              styles.articleStrip,
              {
                backgroundColor: theme.colors.bgCard,
                borderRadius: theme.radius.button,
              },
            ]}
          >
            <Text
              numberOfLines={1}
              style={[styles.articleStripText, { color: theme.colors.textSecondary }]}
            >
              巩固短文 · {latestArticle.title}
            </Text>
          </Pressable>
        </View>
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
          <Text style={[styles.bookName, { color: theme.colors.textPrimary }]}>
            考研 · 六级核心词
          </Text>
          <Text style={[styles.metaText, { color: theme.colors.textMuted }]}>
            已装载 {study.wordsTotalInDb} 词 · 离线包 {study.installedPacks.length} 个
          </Text>
        </View>

        <View style={layout.tier === 'expanded' ? styles.bentoRow : styles.stackCol}>
          <Pressable
            onPress={() => router.push('/stats')}
            style={[
              styles.bentoCard,
              layout.tier === 'expanded' && { flex: 1.32 },
              { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
            ]}
          >
            <Text style={[styles.eyebrow, { color: theme.colors.textMuted }]}>
              今日进度 · 查看统计
            </Text>
            <View style={styles.counterRow}>
              <Text style={[styles.counterDone, { color: theme.colors.textPrimary }]}>
                {completed}
              </Text>
              <Text style={[styles.counterSep, { color: theme.colors.textMuted }]}>/</Text>
              <Text style={[styles.counterTotal, { color: theme.colors.textSecondary }]}>
                {dailyTotal}
              </Text>
            </View>
            <View
              style={[styles.progressTrackWide, { backgroundColor: theme.colors.borderSubtle }]}
            >
              <View
                style={[
                  styles.progressFill,
                  { width: `${progressPct}%`, backgroundColor: theme.colors.accentPrimary },
                ]}
              />
            </View>
            <Text style={[styles.statusLine, { color: theme.colors.textSecondary }]}>
              {statusLine}
            </Text>
          </Pressable>

          <View
            style={[
              styles.bentoCard,
              layout.tier === 'expanded' && { flex: 0.92 },
              { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
            ]}
          >
            <Text style={[styles.eyebrow, { color: theme.colors.textMuted }]}>在学词书</Text>
            <Text style={[styles.bookCardTitle, { color: theme.colors.textPrimary }]}>
              考研 · 六级核心词
            </Text>
            <Text style={[styles.actionSub, { color: theme.colors.textSecondary }]}>
              词库来源：{study.wordsSource === 'words.db' ? '本地离线词库' : '内置基础词表'}
            </Text>
          </View>
        </View>

        <View style={layout.tier === 'expanded' ? styles.bentoRow : styles.stackCol}>
          <View style={[styles.actionRow, layout.tier === 'expanded' && { flex: 1.32 }]}>
            <View
              style={[
                styles.actionCard,
                { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
              ]}
            >
              <Pressable onPress={openLearn} style={styles.actionCardInner}>
                <Text style={[styles.actionTitle, { color: theme.colors.textSecondary }]}>
                  新学
                </Text>
                <View style={styles.actionFoot}>
                  <Text style={[styles.actionNum, { color: theme.colors.textPrimary }]}>
                    {newCount}
                  </Text>
                  <Text style={[styles.actionSub, { color: theme.colors.textMuted }]}>
                    {newCount > 0
                      ? `约 ${Math.max(2, Math.round(newCount * 0.3))} 分钟`
                      : '今日暂缓'}
                  </Text>
                </View>
              </Pressable>
            </View>

            <View
              style={[
                styles.actionCard,
                { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
              ]}
            >
              <Pressable onPress={openReview} style={styles.actionCardInner}>
                <Text style={[styles.actionTitle, { color: theme.colors.accentPrimary }]}>
                  复习
                </Text>
                <View style={styles.actionFoot}>
                  <Text style={[styles.actionNum, { color: theme.colors.textPrimary }]}>
                    {reviewCount}
                  </Text>
                  <Text style={[styles.actionSub, { color: theme.colors.textMuted }]}>
                    {backlogCount > 0 ? `含 ${backlogCount} 个积压词` : `约 ${etaMinutes} 分钟`}
                  </Text>
                </View>
              </Pressable>
            </View>
          </View>

          <View style={[styles.actionRow, layout.tier === 'expanded' && { flex: 0.92 }]}>
            <Pressable
              onPress={() => router.replace('/content')}
              style={[
                styles.quickTile,
                { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
              ]}
            >
              <Text style={[styles.quickTitle, { color: theme.colors.textPrimary }]}>随身听</Text>
              <Text style={[styles.actionSub, { color: theme.colors.textMuted }]}>
                离线循环听记
              </Text>
            </Pressable>
            <Pressable
              onPress={() => router.push('/dictation')}
              style={[
                styles.quickTile,
                { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
              ]}
            >
              <Text style={[styles.quickTitle, { color: theme.colors.textPrimary }]}>听写</Text>
              <Text style={[styles.actionSub, { color: theme.colors.textMuted }]}>
                听音默写核查
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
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
  },
  bookName: {
    fontSize: 16,
    fontWeight: '600',
  },
  metaText: {
    fontSize: 13,
    fontVariant: ['tabular-nums'],
  },
  centerProgress: {
    alignItems: 'center',
    gap: 8,
  },
  eyebrow: {
    fontSize: 13,
    fontWeight: '500',
  },
  counterRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
  },
  counterDone: {
    fontSize: 44,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  counterSep: {
    fontSize: 20,
    fontWeight: '400',
  },
  counterTotal: {
    fontSize: 22,
    fontWeight: '500',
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
  progressFill: {
    height: '100%',
    borderRadius: 2,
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
  cadenceBar: {
    width: 8,
    borderRadius: 4,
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
  actionCardInner: {
    flex: 1,
    padding: 16,
    justifyContent: 'space-between',
  },
  actionTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  actionFoot: {
    gap: 4,
  },
  actionNum: {
    fontSize: 32,
    fontWeight: '600',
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
    fontWeight: '500',
  },
  articleStrip: {
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  articleStripText: {
    fontSize: 13,
    fontWeight: '500',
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
    fontWeight: '600',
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
    fontWeight: '600',
  },
});
