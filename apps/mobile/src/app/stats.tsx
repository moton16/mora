import { buildLoadForecast14d, buildStudyCalendar, type ForecastDayPoint } from '@mora/core/fsrs';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MoraIcon } from '../components/MoraIcon.tsx';
import { MoraPressable } from '../components/MoraPressable.tsx';
import { MoraSegmentedControl } from '../components/MoraSegmentedControl.tsx';
import { useBreakpoint } from '../layout/useBreakpoint.ts';
import { paceToDesiredRetention, useMobileStudyStore } from '../store/useMobileStudyStore.ts';
import { getCardSurfaceStyle } from '../theme/surfaceStyles.ts';
import { useMoraFonts, useMoraTheme, useMoraThemeSemantics } from '../theme/ThemeProvider.tsx';

const FORECAST_MODE_OPTIONS = [
  { value: 'all', label: '含新词' },
  { value: 'review', label: '仅复习' },
] as const;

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
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();
  const layout = useBreakpoint();
  const router = useRouter();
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

  const cardSurface = getCardSurfaceStyle(theme, semantics, { radius: theme.radius.card });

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
          dailyNewGoal: study.dailyNewGoal,
          dailyReviewCap: study.dailyReviewCap,
          desiredRetention: paceToDesiredRetention(study.memoryPace),
        },
      }),
    [
      study.cardsById,
      nowMs,
      includeNewCards,
      study.memoryPace,
      study.dailyNewGoal,
      study.dailyReviewCap,
    ],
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
        <MoraPressable
          feedback="tap"
          noRipple
          accessibilityLabel="返回"
          onPress={() => router.back()}
          style={styles.backBtn}
        >
          <MoraIcon name="arrow-left" size={20} color={theme.colors.textSecondary} />
        </MoraPressable>
        <Text style={[styles.pageTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
          学习统计
        </Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          layout.tier === 'expanded' && styles.wideCenter,
        ]}
      >
        <View style={[styles.inner, layout.tier === 'expanded' && { maxWidth: 760 }]}>
          <View style={styles.kpiGrid}>
            <View style={[styles.kpiCard, cardSurface]}>
              <Text style={[styles.kpiLabel, fontMedium, { color: theme.colors.textMuted }]}>
                连续学习
              </Text>
              <Text style={[styles.kpiValue, fontSemiBold, { color: theme.colors.textPrimary }]}>
                {calendar.streakDays} 天
              </Text>
            </View>
            <View style={[styles.kpiCard, cardSurface]}>
              <Text style={[styles.kpiLabel, fontMedium, { color: theme.colors.textMuted }]}>
                近 12 周累计
              </Text>
              <Text style={[styles.kpiValue, fontSemiBold, { color: theme.colors.textPrimary }]}>
                {calendar.totalCompletedInRange} 词
              </Text>
            </View>
            <View style={[styles.kpiCard, cardSurface]}>
              <Text style={[styles.kpiLabel, fontMedium, { color: theme.colors.textMuted }]}>
                已掌握
              </Text>
              <Text style={[styles.kpiValue, fontSemiBold, { color: theme.colors.textPrimary }]}>
                {masteredCount} 词
              </Text>
            </View>
            <View style={[styles.kpiCard, cardSurface]}>
              <Text style={[styles.kpiLabel, fontMedium, { color: theme.colors.textMuted }]}>
                近 14 日峰值
              </Text>
              <Text style={[styles.kpiValue, fontSemiBold, { color: theme.colors.textPrimary }]}>
                {forecast.peakLoad} 词
              </Text>
            </View>
          </View>

          {/* 12-week study calendar heatmap */}
          <View style={[styles.card, cardSurface]}>
            <View style={styles.cardHeaderRow}>
              <View>
                <Text style={[styles.cardTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
                  学习日历
                </Text>
                <Text style={[styles.cardSub, fontRegular, { color: theme.colors.textMuted }]}>
                  近 12 周活跃 {calendar.activeDaysCount} 天
                </Text>
              </View>
              {selectedCalDay && (
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={[styles.selDate, fontRegular, { color: theme.colors.textMuted }]}>
                    {selectedCalDay.dateIso}
                  </Text>
                  <Text style={[styles.selVal, fontMedium, { color: theme.colors.textPrimary }]}>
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
                              backgroundColor: semantics.trackSubtle,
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
          <View style={[styles.card, cardSurface]}>
            <View style={styles.cardHeaderRow}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.cardTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
                  未来 14 天负荷预测
                </Text>
                <Text style={[styles.cardSub, fontRegular, { color: theme.colors.textMuted }]}>
                  日均约 {forecast.avgDailyLoad} 词 · 约 {forecast.avgDailyMinutes} 分钟
                </Text>
              </View>
              <MoraSegmentedControl
                options={FORECAST_MODE_OPTIONS}
                value={includeNewCards ? 'all' : 'review'}
                onChange={(next) => setIncludeNewCards(next === 'all')}
              />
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
                    <Text
                      style={[styles.forecastNum, fontRegular, { color: theme.colors.textMuted }]}
                    >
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
                        day.isToday ? fontSemiBold : fontMedium,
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
              <View style={[styles.detailRow, { borderTopColor: semantics.dividerSubtle }]}>
                <Text style={[styles.detailDate, fontRegular, { color: theme.colors.textMuted }]}>
                  {activeForecast.shortDate}
                </Text>
                <Text style={[styles.detailVal, fontMedium, { color: theme.colors.textPrimary }]}>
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
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pageTitle: {
    fontSize: 17,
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
    gap: 8,
  },
  kpiLabel: {
    fontSize: 12,
  },
  kpiValue: {
    fontSize: 22,
    fontVariant: ['tabular-nums'],
  },
  card: {
    padding: 16,
    gap: 16,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  cardTitle: {
    fontSize: 16,
  },
  cardSub: {
    fontSize: 12,
    marginTop: 4,
    fontVariant: ['tabular-nums'],
  },
  selDate: {
    fontSize: 11,
    fontVariant: ['tabular-nums'],
  },
  selVal: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  calRow: {
    flexDirection: 'row',
    gap: 4,
    paddingVertical: 4,
  },
  calCol: {
    gap: 4,
  },
  calCell: {
    width: 18,
    height: 18,
    borderRadius: 4,
    overflow: 'hidden',
  },
  forecastRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 4,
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
    gap: 4,
  },
  forecastSeg: {
    width: 7,
    borderRadius: 4,
  },
  forecastDay: {
    fontSize: 10,
    fontVariant: ['tabular-nums'],
  },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  detailDate: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  detailVal: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
    textAlign: 'right',
  },
});
