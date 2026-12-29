import { buildLoadForecast14d, buildStudyCalendar, type ForecastDayPoint } from '@mora/core/fsrs';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MoraPressable } from '../components/MoraPressable.tsx';
import { useBreakpoint } from '../layout/useBreakpoint.ts';
import { paceToDesiredRetention, useMobileStudyStore } from '../store/useMobileStudyStore.ts';
import { useMoraTheme } from '../theme/ThemeProvider.tsx';

function zoneLabel(zone: ForecastDayPoint['zone']): string {
  if (zone === 'red') return '偏重';
  if (zone === 'yellow') return '适中';
  return '轻松';
}

function heatCellOpacity(level: 0 | 1 | 2 | 3 | 4): number {
  if (level === 1) return 0.28;
  if (level === 2) return 0.52;
  if (level === 3) return 0.78;
  if (level === 4) return 1;
  return 0;
}

export default function StatsScreen() {
  const theme = useMoraTheme();
  const layout = useBreakpoint();
  const router = useRouter();
  const study = useMobileStudyStore();

  const [includeNewCards, setIncludeNewCards] = useState(true);
  const [selectedDateIso, setSelectedDateIso] = useState<string | null>(null);
  const [selectedForecastIdx, setSelectedForecastIdx] = useState(0);

  const nowMs = useMemo(() => Date.now(), []);

  const calendar = useMemo(
    () => buildStudyCalendar(study.reviewLogs, { nowMs, weeks: 12 }),
    [study.reviewLogs, nowMs],
  );

  const forecast = useMemo(
    () =>
      buildLoadForecast14d(Object.values(study.cardsById), {
        nowMs,
        days: 14,
        includeNewCards,
        settings: {
          dailyNewGoal: 20,
          dailyReviewCap: 80,
          desiredRetention: paceToDesiredRetention(study.memoryPace),
        },
      }),
    [study.cardsById, nowMs, includeNewCards, study.memoryPace],
  );

  const masteredCount = useMemo(
    () => Object.values(study.cardsById).filter((c) => c.is_mastered === 1).length,
    [study.cardsById],
  );

  const selectedCalDay = useMemo(() => {
    if (selectedDateIso) {
      const hit = calendar.days.find((d) => d.dateIso === selectedDateIso && !d.isFuturePad);
      if (hit) return hit;
    }
    return calendar.days.find((d) => d.isToday) ?? calendar.days[calendar.days.length - 1] ?? null;
  }, [calendar.days, selectedDateIso]);

  const activeForecast = forecast.days[selectedForecastIdx] ?? forecast.days[0] ?? null;
  const maxChartLoad = useMemo(
    () => Math.max(...forecast.days.map((d) => Math.max(d.totalLoad, d.effectiveCap)), 20),
    [forecast.days],
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.colors.bgCanvas }}>
      <View style={styles.topBar}>
        <MoraPressable feedback="tap" noRipple onPress={() => router.back()} style={styles.backBtn}>
          <Text style={[styles.backText, { color: theme.colors.textSecondary }]}>返回</Text>
        </MoraPressable>
        <Text style={[styles.pageTitle, { color: theme.colors.textPrimary }]}>学习统计</Text>
        <View style={{ width: 44 }} />
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          layout.tier === 'expanded' && styles.wideCenter,
        ]}
      >
        <View style={[styles.inner, layout.tier === 'expanded' && { maxWidth: 760 }]}>
          <View style={styles.kpiGrid}>
            <View
              style={[
                styles.kpiCard,
                { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
              ]}
            >
              <Text style={[styles.kpiLabel, { color: theme.colors.textMuted }]}>连续学习</Text>
              <Text style={[styles.kpiValue, { color: theme.colors.textPrimary }]}>
                {calendar.streakDays} 天
              </Text>
            </View>
            <View
              style={[
                styles.kpiCard,
                { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
              ]}
            >
              <Text style={[styles.kpiLabel, { color: theme.colors.textMuted }]}>近 12 周累计</Text>
              <Text style={[styles.kpiValue, { color: theme.colors.textPrimary }]}>
                {calendar.totalCompletedInRange} 词
              </Text>
            </View>
            <View
              style={[
                styles.kpiCard,
                { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
              ]}
            >
              <Text style={[styles.kpiLabel, { color: theme.colors.textMuted }]}>已掌握</Text>
              <Text style={[styles.kpiValue, { color: theme.colors.textPrimary }]}>
                {masteredCount} 词
              </Text>
            </View>
            <View
              style={[
                styles.kpiCard,
                { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
              ]}
            >
              <Text style={[styles.kpiLabel, { color: theme.colors.textMuted }]}>近 14 日峰值</Text>
              <Text style={[styles.kpiValue, { color: theme.colors.textPrimary }]}>
                {forecast.peakLoad} 词
              </Text>
            </View>
          </View>

          {/* 12-week study calendar heatmap */}
          <View
            style={[
              styles.card,
              { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
            ]}
          >
            <View style={styles.cardHeaderRow}>
              <View>
                <Text style={[styles.cardTitle, { color: theme.colors.textPrimary }]}>
                  学习日历
                </Text>
                <Text style={[styles.cardSub, { color: theme.colors.textMuted }]}>
                  近 12 周活跃 {calendar.activeDaysCount} 天
                </Text>
              </View>
              {selectedCalDay && (
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={[styles.selDate, { color: theme.colors.textMuted }]}>
                    {selectedCalDay.dateIso}
                  </Text>
                  <Text style={[styles.selVal, { color: theme.colors.textPrimary }]}>
                    {selectedCalDay.totalCount > 0
                      ? `复习 ${selectedCalDay.reviewCount} · 新学 ${selectedCalDay.learnCount}`
                      : '当日未学习'}
                  </Text>
                </View>
              )}
            </View>

            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <View style={styles.calRow}>
                {calendar.weeks.map((week, wIdx) => (
                  <View key={`mwk-${week[0]?.dateIso ?? wIdx}`} style={styles.calCol}>
                    {week.map((cell) => {
                      const opacity = heatCellOpacity(cell.level);
                      return (
                        <MoraPressable
                          key={cell.dateIso}
                          feedback="tap"
                          noRipple
                          scaleTo={0.9}
                          disabled={cell.isFuturePad}
                          onPress={() => setSelectedDateIso(cell.dateIso)}
                          style={[
                            styles.calCell,
                            {
                              backgroundColor: theme.colors.bgCardElevated,
                              opacity: cell.isFuturePad ? 0 : 1,
                              borderWidth: cell.isToday ? 1.5 : 0,
                              borderColor: theme.colors.textPrimary,
                            },
                          ]}
                        >
                          {opacity > 0 && (
                            <View
                              style={[
                                StyleSheet.absoluteFill,
                                {
                                  backgroundColor: theme.colors.accentPrimary,
                                  opacity,
                                  borderRadius: 4,
                                },
                              ]}
                            />
                          )}
                        </MoraPressable>
                      );
                    })}
                  </View>
                ))}
              </View>
            </ScrollView>
          </View>

          {/* 14-day load forecast */}
          <View
            style={[
              styles.card,
              { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
            ]}
          >
            <View style={styles.cardHeaderRow}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.cardTitle, { color: theme.colors.textPrimary }]}>
                  未来 14 天负荷预测
                </Text>
                <Text style={[styles.cardSub, { color: theme.colors.textMuted }]}>
                  日均约 {forecast.avgDailyLoad} 词 · 约 {forecast.avgDailyMinutes} 分钟
                </Text>
              </View>
              <View style={styles.segRow}>
                <MoraPressable
                  feedback="select"
                  scaleTo={0.95}
                  onPress={() => setIncludeNewCards(true)}
                  style={[
                    styles.segBtn,
                    {
                      backgroundColor: includeNewCards
                        ? theme.colors.accentPrimary
                        : theme.colors.bgCardElevated,
                      borderRadius: theme.radius.pill,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.segText,
                      { color: includeNewCards ? '#FFFFFF' : theme.colors.textSecondary },
                    ]}
                  >
                    含新词
                  </Text>
                </MoraPressable>
                <MoraPressable
                  feedback="select"
                  scaleTo={0.95}
                  onPress={() => setIncludeNewCards(false)}
                  style={[
                    styles.segBtn,
                    {
                      backgroundColor: !includeNewCards
                        ? theme.colors.accentPrimary
                        : theme.colors.bgCardElevated,
                      borderRadius: theme.radius.pill,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.segText,
                      { color: !includeNewCards ? '#FFFFFF' : theme.colors.textSecondary },
                    ]}
                  >
                    仅复习
                  </Text>
                </MoraPressable>
              </View>
            </View>

            <View style={styles.forecastRow}>
              {forecast.days.map((day, idx) => {
                const reviewH = Math.round((day.dueExisting / maxChartLoad) * 96);
                const newH = Math.round((day.projectedNew / maxChartLoad) * 96);
                const selected = idx === selectedForecastIdx;
                const reviewColor =
                  day.zone === 'red'
                    ? theme.colors.statusAgain
                    : day.zone === 'yellow'
                      ? theme.colors.statusHard
                      : theme.colors.accentPrimary;

                return (
                  <MoraPressable
                    key={day.dateIso}
                    feedback="tap"
                    noRipple
                    scaleTo={0.95}
                    onPress={() => setSelectedForecastIdx(idx)}
                    style={[
                      styles.forecastCol,
                      selected && {
                        backgroundColor: theme.colors.bgCardElevated,
                        borderRadius: 8,
                      },
                    ]}
                  >
                    <Text style={[styles.forecastNum, { color: theme.colors.textMuted }]}>
                      {day.totalLoad}
                    </Text>
                    <View style={styles.forecastTrack}>
                      {day.projectedNew > 0 && (
                        <View
                          style={[
                            styles.forecastSeg,
                            {
                              height: Math.max(4, newH),
                              backgroundColor: theme.colors.statusNew,
                              opacity: 0.72,
                            },
                          ]}
                        />
                      )}
                      {day.dueExisting > 0 && (
                        <View
                          style={[
                            styles.forecastSeg,
                            {
                              height: Math.max(5, reviewH),
                              backgroundColor: reviewColor,
                            },
                          ]}
                        />
                      )}
                    </View>
                    <Text
                      style={[
                        styles.forecastDay,
                        {
                          color: day.isToday ? theme.colors.accentPrimary : theme.colors.textMuted,
                        },
                      ]}
                    >
                      {day.isToday ? '今' : day.shortDate.split('/')[1]}
                    </Text>
                  </MoraPressable>
                );
              })}
            </View>

            {activeForecast && (
              <View style={[styles.detailRow, { borderTopColor: theme.colors.borderSubtle }]}>
                <Text style={[styles.detailDate, { color: theme.colors.textMuted }]}>
                  {activeForecast.shortDate}
                </Text>
                <Text style={[styles.detailVal, { color: theme.colors.textPrimary }]}>
                  复习 {activeForecast.dueExisting} · 新学 {activeForecast.projectedNew} · 约{' '}
                  {activeForecast.estimatedMinutes} 分钟（{zoneLabel(activeForecast.zone)}）
                </Text>
              </View>
            )}
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  backBtn: {
    paddingVertical: 6,
    paddingHorizontal: 8,
    minWidth: 44,
  },
  backText: {
    fontSize: 15,
    fontWeight: '500',
  },
  pageTitle: {
    fontSize: 17,
    fontWeight: '600',
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 32,
  },
  wideCenter: {
    alignItems: 'center',
  },
  inner: {
    width: '100%',
    gap: 16,
  },
  kpiGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  kpiCard: {
    width: '47.5%',
    flexGrow: 1,
    padding: 16,
    gap: 6,
  },
  kpiLabel: {
    fontSize: 12,
    fontWeight: '500',
  },
  kpiValue: {
    fontSize: 22,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  card: {
    padding: 16,
    gap: 14,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '600',
  },
  cardSub: {
    fontSize: 12,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  selDate: {
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  selVal: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  calRow: {
    flexDirection: 'row',
    gap: 5,
    paddingVertical: 4,
  },
  calCol: {
    gap: 5,
  },
  calCell: {
    width: 18,
    height: 18,
    borderRadius: 4,
    overflow: 'hidden',
  },
  segRow: {
    flexDirection: 'row',
    gap: 6,
  },
  segBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  segText: {
    fontSize: 12,
    fontWeight: '500',
  },
  forecastRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 2,
  },
  forecastCol: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 4,
    gap: 4,
  },
  forecastNum: {
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  forecastTrack: {
    height: 98,
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 2,
  },
  forecastSeg: {
    width: 7,
    borderRadius: 4,
  },
  forecastDay: {
    fontSize: 10,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  detailDate: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  detailVal: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
    textAlign: 'right',
  },
});
