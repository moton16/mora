import { buildLoadForecast14d, buildStudyCalendar, type ForecastDayPoint } from '@mora/core/fsrs';
import { ArrowLeft } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useMoraStudyStore } from '../engine/useMoraStudyStore.ts';
import { useMoraUiStore } from '../theme/useMoraUiStore.ts';

const WEEKDAY_AXIS = [
  { id: 'mon', label: '一' },
  { id: 'tue', label: '' },
  { id: 'wed', label: '三' },
  { id: 'thu', label: '' },
  { id: 'fri', label: '五' },
  { id: 'sat', label: '' },
  { id: 'sun', label: '日' },
] as const;

function zoneLabelZh(zone: ForecastDayPoint['zone']): string {
  if (zone === 'red') return '偏重';
  if (zone === 'yellow') return '适中';
  return '轻松';
}

function formatAxisDayLabel(day: ForecastDayPoint): string {
  if (day.isToday) return '今';
  const [m, d] = day.shortDate.split('/');
  if (d === '1') return `${m}/1`;
  return d ?? day.shortDate;
}

export function StatsView() {
  const setRoute = useMoraUiStore((s) => s.setRoute);
  const study = useMoraStudyStore();

  const [includeNewCards, setIncludeNewCards] = useState(true);
  const [selectedDateIso, setSelectedDateIso] = useState<string | null>(null);
  const [selectedForecastIdx, setSelectedForecastIdx] = useState(0);

  const nowMs = study.anchorNowMs;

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
          desiredRetention: study.desiredRetention,
        },
      }),
    [
      study.cardsById,
      nowMs,
      includeNewCards,
      study.desiredRetention,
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
      const found = calendar.days.find((d) => d.dateIso === selectedDateIso && !d.isFuturePad);
      if (found) return found;
    }
    return calendar.days.find((d) => d.isToday) ?? calendar.days[calendar.days.length - 1] ?? null;
  }, [calendar.days, selectedDateIso]);

  const activeForecast = forecast.days[selectedForecastIdx] ?? forecast.days[0] ?? null;
  const maxChartLoad = useMemo(() => {
    const peak = Math.max(...forecast.days.map((d) => Math.max(d.totalLoad, d.effectiveCap)), 20);
    return peak;
  }, [forecast.days]);

  const capTrackPx = Math.min(
    122,
    Math.max(12, Math.round(((forecast.days[0]?.effectiveCap ?? 80) / maxChartLoad) * 124)),
  );

  return (
    <div className="mora-page-container">
      <header className="mora-page-header is-subpage">
        <button
          type="button"
          className="mora-icon-btn"
          onClick={() => setRoute('home')}
          aria-label="返回"
        >
          <ArrowLeft size={18} strokeWidth={1.7} />
        </button>
        <h1 className="mora-page-title">学习统计</h1>
      </header>

      <div className="mora-stats-stack">
        {/* 4-cell quiet KPI summary */}
        <section className="mora-stats-kpi-grid" aria-label="学习概览">
          <div className="mora-surface-card mora-stats-kpi">
            <span className="mora-stats-kpi-label">连续学习</span>
            <strong className="mora-stats-kpi-val">
              {calendar.streakDays}
              <span className="mora-stats-kpi-unit"> 天</span>
            </strong>
          </div>
          <div className="mora-surface-card mora-stats-kpi">
            <span className="mora-stats-kpi-label">近 12 周累计</span>
            <strong className="mora-stats-kpi-val">
              {calendar.totalCompletedInRange.toLocaleString()}
              <span className="mora-stats-kpi-unit"> 词</span>
            </strong>
          </div>
          <div className="mora-surface-card mora-stats-kpi">
            <span className="mora-stats-kpi-label">已掌握</span>
            <strong className="mora-stats-kpi-val">
              {masteredCount.toLocaleString()}
              <span className="mora-stats-kpi-unit"> 词</span>
            </strong>
          </div>
          <div className="mora-surface-card mora-stats-kpi">
            <span className="mora-stats-kpi-label">近 14 日峰值</span>
            <strong className="mora-stats-kpi-val">
              {forecast.peakLoad}
              <span className="mora-stats-kpi-unit"> 词</span>
            </strong>
          </div>
        </section>

        {/* 12-week study calendar heatmap */}
        <section className="mora-surface-card mora-stats-card" aria-label="学习打卡日历">
          <div className="mora-stats-card-head">
            <div>
              <h2 className="mora-stats-card-title">学习日历</h2>
              <p className="mora-stats-card-sub">近 12 周活跃 {calendar.activeDaysCount} 天</p>
            </div>
            {selectedCalDay && (
              <div className="mora-stats-selection">
                <span>{selectedCalDay.dateIso}</span>
                <strong>
                  {selectedCalDay.totalCount > 0
                    ? `复习 ${selectedCalDay.reviewCount} · 新学 ${selectedCalDay.learnCount}`
                    : '当日未学习'}
                </strong>
              </div>
            )}
          </div>

          <div className="mora-cal-wrap">
            <div className="mora-cal-weekdays" aria-hidden="true">
              {WEEKDAY_AXIS.map((item) => (
                <span key={item.id} className="mora-cal-weekday-label">
                  {item.label}
                </span>
              ))}
            </div>

            <div className="mora-cal-scroll">
              <div className="mora-cal-grid">
                {calendar.weeks.map((week, wIdx) => (
                  <div key={`wk-${week[0]?.dateIso ?? wIdx}`} className="mora-cal-col">
                    {week.map((cell) => {
                      const active = selectedCalDay?.dateIso === cell.dateIso;
                      return (
                        <button
                          key={cell.dateIso}
                          type="button"
                          disabled={cell.isFuturePad}
                          className={`mora-cal-cell is-l${cell.level} ${cell.isToday ? 'is-today' : ''} ${active ? 'is-selected' : ''} ${cell.isFuturePad ? 'is-pad' : ''}`}
                          onClick={() => setSelectedDateIso(cell.dateIso)}
                          onMouseEnter={() => {
                            if (!cell.isFuturePad) setSelectedDateIso(cell.dateIso);
                          }}
                          title={
                            cell.isFuturePad ? '' : `${cell.dateIso}：完成 ${cell.totalCount} 词`
                          }
                          aria-label={
                            cell.isFuturePad
                              ? '空白'
                              : `${cell.dateIso}，完成 ${cell.totalCount} 词`
                          }
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="mora-cal-legend">
            <span>少</span>
            <span className="mora-cal-cell is-l0 is-legend" />
            <span className="mora-cal-cell is-l1 is-legend" />
            <span className="mora-cal-cell is-l2 is-legend" />
            <span className="mora-cal-cell is-l3 is-legend" />
            <span className="mora-cal-cell is-l4 is-legend" />
            <span>多</span>
          </div>
        </section>

        {/* Next 14 days workload forecast */}
        <section className="mora-surface-card mora-stats-card" aria-label="未来 14 天复习量预测">
          <div className="mora-stats-card-head">
            <div>
              <h2 className="mora-stats-card-title">未来 14 天负荷预测</h2>
              <p className="mora-stats-card-sub">
                日均约 {forecast.avgDailyLoad} 词 · 约 {forecast.avgDailyMinutes} 分钟
                {forecast.peakLoad > 0 ? ` · 峰值 ${forecast.peakShortDate}` : ''}
              </p>
            </div>
            <div className="mora-seg-control">
              <button
                type="button"
                className={includeNewCards ? 'is-active' : ''}
                onClick={() => setIncludeNewCards(true)}
              >
                含新词
              </button>
              <button
                type="button"
                className={!includeNewCards ? 'is-active' : ''}
                onClick={() => setIncludeNewCards(false)}
              >
                仅复习
              </button>
            </div>
          </div>

          <div className="mora-forecast-chart-wrap">
            <span className="mora-forecast-cap-tag" aria-hidden="true">
              日上限 {forecast.days[0]?.effectiveCap ?? study.dailyReviewCap}
            </span>
            <div
              className="mora-forecast-cap-line"
              style={{ bottom: `${26 + capTrackPx}px` }}
              aria-hidden="true"
            />

            <div className="mora-forecast-bars">
              {forecast.days.map((day, idx) => {
                const reviewPct = Math.round((day.dueExisting / maxChartLoad) * 100);
                const newPct = Math.round((day.projectedNew / maxChartLoad) * 100);
                const selected = idx === selectedForecastIdx;
                return (
                  <button
                    key={day.dateIso}
                    type="button"
                    className={`mora-forecast-col ${selected ? 'is-selected' : ''} ${day.isToday ? 'is-today' : ''}`}
                    onClick={() => setSelectedForecastIdx(idx)}
                    onMouseEnter={() => setSelectedForecastIdx(idx)}
                    title={`${day.shortDate}：复习 ${day.dueExisting} 词，新学 ${day.projectedNew} 词`}
                  >
                    <span className="mora-forecast-num">{day.totalLoad}</span>
                    <div className="mora-forecast-track">
                      <div className="mora-forecast-stack">
                        {day.projectedNew > 0 && (
                          <span
                            className="mora-forecast-seg is-new"
                            style={{ height: `${Math.max(4, newPct)}%` }}
                          />
                        )}
                        {day.dueExisting > 0 && (
                          <span
                            className={`mora-forecast-seg is-review is-${day.zone}`}
                            style={{ height: `${Math.max(6, reviewPct)}%` }}
                          />
                        )}
                      </div>
                    </div>
                    <span className="mora-forecast-day">{formatAxisDayLabel(day)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="mora-forecast-foot">
            <div className="mora-forecast-legend">
              <span className="mora-legend-item">
                <span className="mora-legend-dot is-review" />
                <span>待复习</span>
              </span>
              {includeNewCards && (
                <span className="mora-legend-item">
                  <span className="mora-legend-dot is-new" />
                  <span>预计新学</span>
                </span>
              )}
            </div>

            {activeForecast && (
              <div className="mora-forecast-detail">
                <span>
                  {activeForecast.shortDate}（
                  {activeForecast.isToday
                    ? `今天·周${activeForecast.weekdayLabel}`
                    : `周${activeForecast.weekdayLabel}`}
                  ）
                </span>
                <strong>
                  复习 {activeForecast.dueExisting} · 新学 {activeForecast.projectedNew} · 约{' '}
                  {activeForecast.estimatedMinutes} 分钟（{zoneLabelZh(activeForecast.zone)}）
                </strong>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
