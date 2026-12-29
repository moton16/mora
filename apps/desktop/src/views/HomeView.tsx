import type { BreakpointTier } from '@mora/core/layout';
import {
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Headphones,
  PenLine,
  Plus,
} from 'lucide-react';
import { useState } from 'react';
import { SAMPLE_CONSOLIDATION_ARTICLE, WEEKLY_CADENCE, WORD_BOOKS } from '../data/sampleWords.ts';
import { type LoadState, useMoraUiStore } from '../theme/useMoraUiStore.ts';

interface HomeViewProps {
  tier: BreakpointTier;
}

interface HomeLoadMetrics {
  completed: number;
  reviewCount: number;
  newCount: number;
  backlogCount: number;
  etaMinutes: number;
  statusLine: string;
}

const LOAD_MAP: Record<LoadState, HomeLoadMetrics> = {
  normal: {
    completed: 34,
    reviewCount: 46,
    newCount: 20,
    backlogCount: 0,
    etaMinutes: 12,
    statusLine: '预计还需 18 分钟',
  },
  busy: {
    completed: 34,
    reviewCount: 65,
    newCount: 10,
    backlogCount: 12,
    etaMinutes: 15,
    statusLine: '今天复习略多，新词已减半',
  },
  backlog: {
    completed: 34,
    reviewCount: 80,
    newCount: 0,
    backlogCount: 24,
    etaMinutes: 16,
    statusLine: '先消化手头复习，今天暂缓新词',
  },
};

export function HomeView({ tier }: HomeViewProps) {
  const activeBookId = useMoraUiStore((s) => s.activeBookId);
  const setActiveBookId = useMoraUiStore((s) => s.setActiveBookId);
  const loadState = useMoraUiStore((s) => s.loadState);
  const extraNewCount = useMoraUiStore((s) => s.extraNewCount);
  const addExtraNew = useMoraUiStore((s) => s.addExtraNew);
  const unreadArticle = useMoraUiStore((s) => s.unreadArticle);
  const setRoute = useMoraUiStore((s) => s.setRoute);

  const [bookMenuOpen, setBookMenuOpen] = useState(false);

  const currentBook = WORD_BOOKS.find((b) => b.id === activeBookId) ?? WORD_BOOKS[0];
  const base = LOAD_MAP[loadState];
  const effectiveNew = base.newCount + extraNewCount;
  const dailyTotal = base.completed + base.reviewCount + effectiveNew;
  const progressPct = Math.min(100, Math.round((base.completed / Math.max(1, dailyTotal)) * 100));

  const bookLearned = currentBook?.learned ?? 1420;
  const bookTotal = currentBook?.total ?? 6500;
  const bookPct = Math.min(100, Math.round((bookLearned / Math.max(1, bookTotal)) * 100));
  const bookRemain = Math.max(0, bookTotal - bookLearned);

  const maxDayCount = Math.max(...WEEKLY_CADENCE.map((d) => d.count), 1);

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
              <span className="mora-book-name">{currentBook?.name}</span>
              <ChevronDown size={15} strokeWidth={1.7} />
            </button>

            {bookMenuOpen && (
              <div className="mora-popover-menu">
                {WORD_BOOKS.map((book) => (
                  <button
                    key={book.id}
                    type="button"
                    className={`mora-popover-item ${book.id === currentBook?.id ? 'is-active' : ''}`}
                    onClick={() => {
                      setActiveBookId(book.id);
                      setBookMenuOpen(false);
                    }}
                  >
                    <span>{book.name}</span>
                    <span className="mora-popover-meta">
                      {book.learned} / {book.total}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <span className="mora-home-streak">连续 19 天</span>
        </header>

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

          <div className="mora-mini-cadence" role="img" aria-label="近 7 日节拍">
            {WEEKLY_CADENCE.map((pt) => (
              <div
                key={pt.day}
                className="mora-mini-cadence-col"
                title={`${pt.day}：${pt.count} 词`}
              >
                <span
                  className={`mora-mini-cadence-bar ${pt.isToday ? 'is-today' : ''}`}
                  style={{ height: `${Math.max(22, Math.round((pt.count / maxDayCount) * 100))}%` }}
                />
                <span className={`mora-mini-cadence-day ${pt.isToday ? 'is-today' : ''}`}>
                  {pt.day}
                </span>
              </div>
            ))}
          </div>
        </section>

        <section className="mora-home-actions" aria-label="开始学习">
          <div className="mora-home-action-grid">
            <div className={`mora-action-tile ${effectiveNew === 0 ? 'is-paused' : ''}`}>
              <button
                type="button"
                className="mora-action-tile-main"
                onClick={() => setRoute('learn')}
              >
                <span className="mora-action-tile-title">新学</span>
                <strong className="mora-action-tile-num">{effectiveNew}</strong>
                <span className="mora-action-tile-sub">
                  {effectiveNew > 0
                    ? `约 ${Math.max(2, Math.round(effectiveNew * 0.3))} 分钟`
                    : '今日暂缓'}
                </span>
              </button>
              {loadState === 'backlog' && (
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

            <div className="mora-action-tile is-primary">
              <button
                type="button"
                className="mora-action-tile-main"
                onClick={() => setRoute('review')}
              >
                <span className="mora-action-tile-title">复习</span>
                <strong className="mora-action-tile-num">{base.reviewCount}</strong>
                <span className="mora-action-tile-sub">
                  {base.backlogCount > 0
                    ? `含 ${base.backlogCount} 个积压词`
                    : `约 ${base.etaMinutes} 分钟`}
                </span>
              </button>
            </div>
          </div>

          {unreadArticle && (
            <button
              type="button"
              className="mora-home-article-strip"
              onClick={() => setRoute('content')}
            >
              <span className="mora-calm-dot" aria-hidden="true" />
              <span className="mora-home-article-text">有一篇新的巩固短文，串联近 7 天易忘词</span>
              <ChevronRight size={15} strokeWidth={1.7} />
            </button>
          )}
        </section>
      </div>
    );
  }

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
              <span className="mora-book-name">{currentBook?.name}</span>
              <ChevronDown size={15} strokeWidth={1.7} />
            </button>

            {bookMenuOpen && (
              <div className="mora-popover-menu">
                {WORD_BOOKS.map((book) => (
                  <button
                    key={book.id}
                    type="button"
                    className={`mora-popover-item ${book.id === currentBook?.id ? 'is-active' : ''}`}
                    onClick={() => {
                      setActiveBookId(book.id);
                      setBookMenuOpen(false);
                    }}
                  >
                    <span>{book.name}</span>
                    <span className="mora-popover-meta">
                      {book.learned} / {book.total}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="mora-home-meta-right">
            <span>12 月 28 日 · 周一</span>
            <span className="mora-meta-sep" aria-hidden="true">
              ·
            </span>
            <span className="mora-home-streak">连续 19 天</span>
          </div>
        </header>

        <div className="mora-home-bento">
          <div className="mora-home-col-primary">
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

              <div className="mora-today-cadence" role="img" aria-label="近 7 日节拍">
                <span className="mora-cadence-caption">近 7 日</span>
                <div className="mora-cadence-bars">
                  {WEEKLY_CADENCE.map((pt) => (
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
              </div>
            </section>

            <section className="mora-home-action-grid is-tall" aria-label="开始学习">
              <div className={`mora-action-tile ${effectiveNew === 0 ? 'is-paused' : ''}`}>
                <button
                  type="button"
                  className="mora-action-tile-main"
                  onClick={() => setRoute('learn')}
                >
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
                {loadState === 'backlog' && (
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

              <div className="mora-action-tile is-primary">
                <button
                  type="button"
                  className="mora-action-tile-main"
                  onClick={() => setRoute('review')}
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
                      {base.backlogCount > 0
                        ? `含 ${base.backlogCount} 个积压词`
                        : `约 ${base.etaMinutes} 分钟`}
                    </span>
                  </div>
                </button>
              </div>
            </section>
          </div>

          <div className="mora-home-col-side">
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

              <div className="mora-book-card-title">{currentBook?.name}</div>

              <div className="mora-book-progress-row">
                <div className="mora-progress-track is-full" aria-hidden="true">
                  <div className="mora-progress-fill" style={{ width: `${bookPct}%` }} />
                </div>
                <span className="mora-book-pct">{bookPct}%</span>
              </div>

              <div className="mora-book-stats-row">
                <span>
                  已学 <strong>{bookLearned.toLocaleString()}</strong> /{' '}
                  {bookTotal.toLocaleString()}
                </span>
                <span>剩余 {bookRemain.toLocaleString()} 词</span>
              </div>
            </section>

            <section className="mora-quick-tools-grid" aria-label="音频与听写">
              <button
                type="button"
                className="mora-surface-card mora-quick-tool"
                onClick={() => setRoute('content')}
              >
                <span className="mora-tool-icon-box is-warm">
                  <Headphones size={16} strokeWidth={1.7} />
                </span>
                <span className="mora-quick-tool-name">随身听</span>
                <span className="mora-quick-tool-sub">回顾 34 词</span>
              </button>

              <button
                type="button"
                className="mora-surface-card mora-quick-tool"
                onClick={() => setRoute('content')}
              >
                <span className="mora-tool-icon-box is-cool">
                  <PenLine size={16} strokeWidth={1.7} />
                </span>
                <span className="mora-quick-tool-name">听写</span>
                <span className="mora-quick-tool-sub">听音默写</span>
              </button>
            </section>

            <button
              type="button"
              className="mora-surface-card mora-reading-teaser"
              onClick={() => setRoute('content')}
            >
              <div className="mora-card-top-row">
                <span className="mora-teaser-kicker">
                  {unreadArticle && <span className="mora-calm-dot" aria-hidden="true" />}
                  <span>巩固短文</span>
                </span>
                <ChevronRight size={15} strokeWidth={1.7} className="mora-list-meta" />
              </div>
              <div className="mora-teaser-title">{SAMPLE_CONSOLIDATION_ARTICLE.title}</div>
              <p className="mora-teaser-excerpt">
                Most lasting knowledge arrives like river silt: each quiet morning session leaves a
                thin deposit…
              </p>
              <div className="mora-teaser-tags">
                <span>deposit</span>
                <span>ubiquitous</span>
                <span>compose</span>
                <span>subtle</span>
              </div>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
