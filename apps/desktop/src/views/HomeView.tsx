import { buildStudyCalendar } from '@mora/core/fsrs';
import type { BreakpointTier } from '@mora/core/layout';
import {
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Headphones,
  PenLine,
  Plus,
  Search,
  SlidersHorizontal,
  Volume2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { SAMPLE_CONSOLIDATION_ARTICLE } from '../data/sampleWords.ts';
import { computeHomeSummary, useMoraStudyStore } from '../engine/useMoraStudyStore.ts';
import { speakWordSample } from '../hotkeys/useMoraHotkeys.ts';
import { useMoraUiStore } from '../theme/useMoraUiStore.ts';

interface HomeViewProps {
  tier: BreakpointTier;
}

const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

function stripMarkdownForExcerpt(md: string): string {
  return md
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#*_`>~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 148);
}

export function HomeView({ tier }: HomeViewProps) {
  const extraNewCount = useMoraUiStore((s) => s.extraNewCount);
  const addExtraNew = useMoraUiStore((s) => s.addExtraNew);
  const unreadArticleUi = useMoraUiStore((s) => s.unreadArticle);
  const accentMode = useMoraUiStore((s) => s.accentMode);
  const setRoute = useMoraUiStore((s) => s.setRoute);
  const setActiveBookIdUi = useMoraUiStore((s) => s.setActiveBookId);
  const setShowPlanModal = useMoraUiStore((s) => s.setShowPlanModal);
  const setShowLookupModal = useMoraUiStore((s) => s.setShowLookupModal);

  const studyState = useMoraStudyStore();
  const isRealDb = studyState.runtimeMode === 'tauri-db';
  const [bookMenuOpen, setBookMenuOpen] = useState(false);

  const wordbooks = studyState.wordbooks;
  const currentBook = wordbooks.find((b) => b.id === studyState.activeBookId) ?? wordbooks[0];
  const summary = computeHomeSummary(studyState, extraNewCount);
  const effectiveNew = summary.newCount;
  const dailyTotal = summary.dailyTotal;
  const progressPct = summary.progressPct;
  const base = {
    completed: summary.completedToday,
    reviewCount: summary.reviewCount,
    backlogCount: summary.backlogReliefCount,
    etaMinutes: summary.etaMinutes,
    statusLine: summary.statusLine,
  };
  const showSoftOverride = summary.canSoftOverrideNew;
  const reviewDisabled = isRealDb && base.reviewCount === 0;

  const bookLearned = currentBook?.learned ?? 0;
  const bookTotal = currentBook?.total ?? 0;
  const bookPct =
    bookTotal > 0 ? Math.min(100, Math.round((bookLearned / Math.max(1, bookTotal)) * 100)) : 0;
  const bookRemain = Math.max(0, bookTotal - bookLearned);

  const calendar = useMemo(
    () => buildStudyCalendar(studyState.reviewLogs, { nowMs: studyState.anchorNowMs, weeks: 12 }),
    [studyState.reviewLogs, studyState.anchorNowMs],
  );

  const cadence = calendar.last7Days.map((pt) =>
    pt.isToday
      ? { day: pt.dayLabel, count: summary.completedToday, isToday: true }
      : { day: pt.dayLabel, count: pt.count, isToday: false },
  );
  const maxDayCount = Math.max(...cadence.map((d) => d.count), 1);

  // Real DB: only show words that have actually been learned/lapsed (never hard-slice first 3 unlearned!)
  const trickyWords = useMemo(() => {
    const source = isRealDb
      ? studyState.words.filter((w) => {
          const c = studyState.cardsById[w.id];
          return c && c.lapses > 0 && c.is_mastered === 0;
        })
      : studyState.words;
    const byLapses = [...source].sort((a, b) => {
      const ca = studyState.cardsById[a.id];
      const cb = studyState.cardsById[b.id];
      return (cb?.lapses ?? 0) - (ca?.lapses ?? 0) || (ca?.stability ?? 99) - (cb?.stability ?? 99);
    });
    return byLapses.slice(0, 3);
  }, [isRealDb, studyState.words, studyState.cardsById]);

  const latestArticle = studyState.articles[0] ?? null;
  const hasUnreadArticle = latestArticle
    ? !latestArticle.isRead
    : isRealDb
      ? false
      : unreadArticleUi;
  const articleTitle = latestArticle
    ? latestArticle.title
    : isRealDb
      ? '还没有巩固短文'
      : SAMPLE_CONSOLIDATION_ARTICLE.title;
  const articleExcerpt = latestArticle
    ? stripMarkdownForExcerpt(latestArticle.contentMd)
    : isRealDb
      ? '学完一组词后，可在「内容」页复制易忘词 Prompt 生成短文并粘贴导入，或连接 AI 助手自动推送。'
      : 'Most lasting knowledge arrives like river silt: each quiet morning session leaves a thin deposit that reshapes the valley over a winter.';
  const articleTagWords = useMemo(() => {
    if (!latestArticle) return isRealDb ? [] : ['deposit', 'ubiquitous', 'compose', 'subtle'];
    return latestArticle.targetWordIds
      .slice(0, 4)
      .map((id) => studyState.wordsById[id]?.word)
      .filter((w): w is string => Boolean(w));
  }, [latestArticle, isRealDb, studyState.wordsById]);

  const todayDateLabel = useMemo(() => {
    const d = new Date(studyState.anchorNowMs);
    return `${d.getMonth() + 1} 月 ${d.getDate()} 日 · ${WEEKDAY_NAMES[d.getDay()] ?? ''}`;
  }, [studyState.anchorNowMs]);

  const handleSelectBook = (id: string) => {
    setActiveBookIdUi(id);
    void studyState.selectWordbook(id);
    setBookMenuOpen(false);
  };

  const handleOpenLearn = () => {
    void (async () => {
      if (studyState.learnSession.status !== 'active') {
        await studyState.startLearnSession();
      }
      setRoute('learn');
    })();
  };

  const handleOpenReview = () => {
    if (reviewDisabled) {
      handleOpenLearn();
      return;
    }
    void (async () => {
      const ok = await studyState.startReviewSession(extraNewCount);
      if (ok) {
        setRoute('review');
      }
    })();
  };

  const renderBookMenu = () => (
    <div className="mora-popover-menu mora-book-popover">
      {wordbooks.length > 0 ? (
        wordbooks.map((book) => (
          <button
            key={book.id}
            type="button"
            className={`mora-popover-item ${book.id === currentBook?.id ? 'is-active' : ''}`}
            onClick={() => handleSelectBook(book.id)}
          >
            <span className="mora-popover-title-row">
              <span>{book.name}</span>
              {book.entryType === 'phrase' && <span className="mora-entry-badge">短语</span>}
            </span>
            <span className="mora-popover-meta">
              {book.learned} / {book.total}
            </span>
          </button>
        ))
      ) : (
        <div className="mora-popover-empty">暂无词书，可在设置中下载</div>
      )}
      <div className="mora-popover-divider" />
      <button
        type="button"
        className="mora-popover-item"
        onClick={() => {
          setBookMenuOpen(false);
          setShowPlanModal(true);
        }}
      >
        <span className="mora-popover-title-row">
          <SlidersHorizontal size={13} strokeWidth={1.7} />
          <span>调整学习计划</span>
        </span>
      </button>
    </div>
  );

  // Strict 3-group compact layout (no extra home cards!)
  if (tier === 'compact') {
    return (
      <div className="mora-home-compact">
        <header className="mora-home-header">
          <div className="mora-book-picker-wrap">
            <button
              type="button"
              className="mora-book-trigger"
              onClick={() => setBookMenuOpen((v) => !v)}
            >
              <span className="mora-book-name">{currentBook?.name ?? '选择词书'}</span>
              <ChevronDown size={15} strokeWidth={1.7} />
            </button>
            {bookMenuOpen && renderBookMenu()}
          </div>

          <div className="mora-home-compact-right">
            <button
              type="button"
              className="mora-icon-btn"
              onClick={() => setShowLookupModal(true)}
              aria-label="查词"
              title="查词"
            >
              <Search size={16} strokeWidth={1.7} />
            </button>
            <button
              type="button"
              className="mora-home-streak is-clickable"
              onClick={() => setRoute('stats')}
              title="查看学习统计与负荷预测"
            >
              连续 {calendar.streakDays} 天
            </button>
          </div>
        </header>

        <div className="mora-compact-spacer-top" aria-hidden="true" />

        <section className="mora-home-center" aria-label="今日进度">
          <div className="mora-home-progress-label">今日已完成</div>
          <div className="mora-home-counter">
            <span className="mora-home-counter-done">{base.completed}</span>
            <span className="mora-home-counter-sep">/</span>
            <span className="mora-home-counter-total">{dailyTotal}</span>
          </div>
          <div className="mora-progress-track" aria-hidden="true">
            <div className="mora-progress-fill" style={{ width: `${progressPct}%` }} />
          </div>
          <p className="mora-home-status">{base.statusLine}</p>

          <button
            type="button"
            className="mora-mini-cadence is-clickable"
            onClick={() => setRoute('stats')}
            aria-label="近 7 日节拍，点击查看详细统计"
          >
            {cadence.map((pt) => (
              <div
                key={pt.day}
                className="mora-mini-cadence-col"
                title={`${pt.day}：${pt.count} 词`}
              >
                <div className="mora-mini-cadence-track">
                  <span
                    className={`mora-mini-cadence-bar ${pt.isToday ? 'is-today' : ''}`}
                    style={{
                      height: `${Math.max(24, Math.round((pt.count / maxDayCount) * 100))}%`,
                    }}
                  />
                </div>
                <span className={`mora-mini-cadence-day ${pt.isToday ? 'is-today' : ''}`}>
                  {pt.day}
                </span>
              </div>
            ))}
          </button>
        </section>

        <div className="mora-compact-spacer-mid" aria-hidden="true" />

        <section className="mora-home-actions" aria-label="开始学习">
          <div className="mora-home-action-grid">
            <div className={`mora-action-tile ${effectiveNew === 0 ? 'is-paused' : ''}`}>
              <button type="button" className="mora-action-tile-main" onClick={handleOpenLearn}>
                <div className="mora-action-tile-head">
                  <span className="mora-action-tile-title">新学</span>
                  <ArrowUpRight size={15} strokeWidth={1.7} className="mora-tile-arrow" />
                </div>
                <div className="mora-action-tile-foot">
                  <strong className="mora-action-tile-num">{effectiveNew}</strong>
                  <span className="mora-action-tile-sub">
                    {effectiveNew > 0
                      ? `约 ${Math.max(2, Math.round(effectiveNew * 0.3))} 分钟`
                      : '今日暂缓'}
                  </span>
                </div>
              </button>
              {showSoftOverride && (
                <button
                  type="button"
                  className="mora-action-tile-extra"
                  onClick={() => addExtraNew(5)}
                >
                  <Plus size={13} strokeWidth={1.8} />
                  <span>仍想学 5 个</span>
                </button>
              )}
            </div>

            <div className={`mora-action-tile ${reviewDisabled ? 'is-paused' : 'is-primary'}`}>
              <button
                type="button"
                className="mora-action-tile-main"
                onClick={handleOpenReview}
                disabled={reviewDisabled}
              >
                <div className="mora-action-tile-head">
                  <span className="mora-action-tile-title">复习</span>
                  <span className="mora-tile-start-dot" aria-hidden="true">
                    <ArrowUpRight size={14} strokeWidth={1.9} />
                  </span>
                </div>
                <div className="mora-action-tile-foot">
                  <strong className="mora-action-tile-num">{base.reviewCount}</strong>
                  <span className="mora-action-tile-sub">
                    {reviewDisabled
                      ? '暂无待复习'
                      : base.backlogCount > 0
                        ? `含 ${base.backlogCount} 个积压词`
                        : `约 ${base.etaMinutes} 分钟`}
                  </span>
                </div>
              </button>
            </div>
          </div>

          <button
            type="button"
            className="mora-home-article-strip"
            onClick={() => setRoute('content')}
          >
            {hasUnreadArticle && <span className="mora-calm-dot" aria-hidden="true" />}
            <span className="mora-home-article-text">巩固短文 · {articleTitle}</span>
            <ChevronRight size={15} strokeWidth={1.7} />
          </button>
        </section>
      </div>
    );
  }

  // Strict 3-row 6-block Bento for expanded >= 1024px (no 7th card!)
  return (
    <div className="mora-home-scroll">
      <div className={`mora-home-wide ${tier === 'medium' ? 'is-medium' : ''}`}>
        <header className="mora-home-header">
          <div className="mora-book-picker-wrap">
            <button
              type="button"
              className="mora-book-trigger"
              onClick={() => setBookMenuOpen((v) => !v)}
            >
              <BookOpen size={16} strokeWidth={1.7} className="mora-book-trigger-icon" />
              <span className="mora-book-name">{currentBook?.name ?? '选择词书'}</span>
              <ChevronDown size={15} strokeWidth={1.7} />
            </button>
            {bookMenuOpen && renderBookMenu()}
          </div>

          <div className="mora-home-meta-right">
            <span>{todayDateLabel}</span>
            <span className="mora-meta-sep" aria-hidden="true">
              ·
            </span>
            <button
              type="button"
              className="mora-home-streak is-clickable"
              onClick={() => setRoute('stats')}
              title="查看学习统计与负荷预测"
            >
              连续 {calendar.streakDays} 天
            </button>
          </div>
        </header>

        <div className="mora-home-bento">
          {/* Row 1 Left: Today Progress & 7-day Rhythm */}
          <section className="mora-surface-card mora-today-card" aria-label="今日进度">
            <div className="mora-today-left">
              <span className="mora-section-eyebrow">今日进度</span>
              <div className="mora-home-counter is-left">
                <span className="mora-home-counter-done">{base.completed}</span>
                <span className="mora-home-counter-sep">/</span>
                <span className="mora-home-counter-total">{dailyTotal}</span>
              </div>
              <div className="mora-progress-track is-wide" aria-hidden="true">
                <div className="mora-progress-fill" style={{ width: `${progressPct}%` }} />
              </div>
              <p className="mora-home-status">{base.statusLine}</p>
            </div>

            <button
              type="button"
              className="mora-today-cadence is-clickable"
              onClick={() => setRoute('stats')}
              title="查看学习统计与 14 天负荷预测"
              aria-label="近 7 日节拍，点击查看详细统计"
            >
              <span className="mora-cadence-caption">
                近 7 日 <ChevronRight size={12} strokeWidth={1.7} />
              </span>
              <div className="mora-cadence-bars">
                {cadence.map((pt) => (
                  <div
                    key={pt.day}
                    className="mora-cadence-col"
                    title={`${pt.day}：完成 ${pt.count} 词`}
                  >
                    <div className="mora-cadence-track">
                      <span
                        className={`mora-cadence-bar ${pt.isToday ? 'is-today' : ''}`}
                        style={{
                          height: `${Math.max(18, Math.round((pt.count / maxDayCount) * 100))}%`,
                        }}
                      />
                    </div>
                    <span className={`mora-cadence-day ${pt.isToday ? 'is-today' : ''}`}>
                      {pt.day}
                    </span>
                  </div>
                ))}
              </div>
            </button>
          </section>

          {/* Row 1 Right: Current Wordbook */}
          <section className="mora-surface-card mora-book-card" aria-label="词书进度">
            <div className="mora-card-top-row">
              <span className="mora-section-eyebrow">在学词书</span>
              <button
                type="button"
                className="mora-inline-link"
                onClick={() => setRoute('content')}
              >
                <span>词表</span>
                <ChevronRight size={14} strokeWidth={1.7} />
              </button>
            </div>

            <div className="mora-book-card-title">{currentBook?.name ?? '尚未选择词书'}</div>

            <div className="mora-book-progress-row">
              <div className="mora-progress-track is-full" aria-hidden="true">
                <div className="mora-progress-fill" style={{ width: `${bookPct}%` }} />
              </div>
              <span className="mora-book-pct">{bookPct}%</span>
            </div>

            <div className="mora-book-stats-row">
              <span>
                已学 <strong>{bookLearned.toLocaleString()}</strong> / {bookTotal.toLocaleString()}
              </span>
              <span>剩余 {bookRemain.toLocaleString()} 词</span>
            </div>
          </section>

          {/* Row 2 Left: Learn & Review Primary Action Cards */}
          <section className="mora-home-action-grid" aria-label="开始学习">
            <div className={`mora-action-tile ${effectiveNew === 0 ? 'is-paused' : ''}`}>
              <button type="button" className="mora-action-tile-main" onClick={handleOpenLearn}>
                <div className="mora-action-tile-head">
                  <span className="mora-action-tile-title">新学</span>
                  <ArrowUpRight size={16} strokeWidth={1.7} className="mora-tile-arrow" />
                </div>
                <div className="mora-action-tile-foot">
                  <strong className="mora-action-tile-num">{effectiveNew}</strong>
                  <span className="mora-action-tile-sub">
                    {effectiveNew > 0
                      ? `约 ${Math.max(2, Math.round(effectiveNew * 0.3))} 分钟`
                      : '今日暂缓'}
                  </span>
                </div>
              </button>
              {showSoftOverride && (
                <button
                  type="button"
                  className="mora-action-tile-extra"
                  onClick={() => addExtraNew(5)}
                >
                  <Plus size={13} strokeWidth={1.8} />
                  <span>仍想学 5 个</span>
                </button>
              )}
            </div>

            <div className={`mora-action-tile ${reviewDisabled ? 'is-paused' : 'is-primary'}`}>
              <button
                type="button"
                className="mora-action-tile-main"
                onClick={handleOpenReview}
                disabled={reviewDisabled}
              >
                <div className="mora-action-tile-head">
                  <span className="mora-action-tile-title">复习</span>
                  <span className="mora-tile-start-dot" aria-hidden="true">
                    <ArrowUpRight size={15} strokeWidth={1.9} />
                  </span>
                </div>
                <div className="mora-action-tile-foot">
                  <strong className="mora-action-tile-num">{base.reviewCount}</strong>
                  <span className="mora-action-tile-sub">
                    {reviewDisabled
                      ? '暂无待复习'
                      : base.backlogCount > 0
                        ? `含 ${base.backlogCount} 个积压词`
                        : `约 ${base.etaMinutes} 分钟`}
                  </span>
                </div>
              </button>
            </div>
          </section>

          {/* Row 2 Right: Walkman & Dictation Quick Pair */}
          <section className="mora-quick-tools-grid" aria-label="音频与听写">
            <button
              type="button"
              className="mora-surface-card mora-quick-tool"
              onClick={() => setRoute('walkman')}
            >
              <span className="mora-tool-icon-box is-warm">
                <Headphones size={16} strokeWidth={1.7} />
              </span>
              <div className="mora-quick-tool-text">
                <span className="mora-quick-tool-name">随身听</span>
                <span className="mora-quick-tool-sub">回顾 {base.completed} 词</span>
              </div>
            </button>

            <button
              type="button"
              className="mora-surface-card mora-quick-tool"
              onClick={() => setRoute('dictation')}
            >
              <span className="mora-tool-icon-box is-cool">
                <PenLine size={16} strokeWidth={1.7} />
              </span>
              <div className="mora-quick-tool-text">
                <span className="mora-quick-tool-name">听写</span>
                <span className="mora-quick-tool-sub">听音默写</span>
              </div>
            </button>
          </section>

          {/* Row 3 Left: Consolidation Reading Teaser */}
          <button
            type="button"
            className="mora-surface-card mora-reading-teaser"
            onClick={() => setRoute('content')}
          >
            <div className="mora-card-top-row">
              <span className="mora-teaser-kicker">
                {hasUnreadArticle && <span className="mora-calm-dot" aria-hidden="true" />}
                <span>巩固短文</span>
              </span>
              <ChevronRight size={15} strokeWidth={1.7} className="mora-list-meta" />
            </div>
            <div className="mora-teaser-title">{articleTitle}</div>
            <p className="mora-teaser-excerpt">{articleExcerpt}</p>
            {articleTagWords.length > 0 && (
              <div className="mora-teaser-tags">
                {articleTagWords.map((w) => (
                  <span key={w}>{w}</span>
                ))}
              </div>
            )}
          </button>

          {/* Row 3 Right: Recent Tricky Words Quick Glance */}
          <section className="mora-surface-card mora-tricky-card" aria-label="近期易忘">
            <div className="mora-card-top-row">
              <span className="mora-section-eyebrow">近期易忘</span>
              <button
                type="button"
                className="mora-inline-link"
                onClick={reviewDisabled ? handleOpenLearn : handleOpenReview}
              >
                <span>{reviewDisabled ? '去新学' : '去复习'}</span>
                <ChevronRight size={14} strokeWidth={1.7} />
              </button>
            </div>

            {trickyWords.length > 0 ? (
              <div className="mora-tricky-list">
                {trickyWords.map((item) => (
                  <div key={item.id} className="mora-tricky-row">
                    <div className="mora-tricky-word-col">
                      <span className="mora-tricky-word">{item.word}</span>
                      <span className="mora-tricky-def">{item.defs[0]?.zh}</span>
                    </div>
                    <button
                      type="button"
                      className="mora-icon-btn"
                      onClick={() =>
                        speakWordSample(item.word, accentMode, {
                          targetType: 'word',
                          targetId: item.numericId,
                        })
                      }
                      title={`播放 ${item.word}`}
                      aria-label={`播放 ${item.word}`}
                    >
                      <Volume2 size={15} strokeWidth={1.7} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mora-empty-hint">暂无近期遗忘词条，继续保持节奏。</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
