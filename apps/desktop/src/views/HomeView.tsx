import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { useState } from 'react';
import { WORD_BOOKS } from '../data/sampleWords.ts';
import { type LoadState, useMoraUiStore } from '../theme/useMoraUiStore.ts';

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

export function HomeView() {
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

  return (
    <div className="mora-home-page">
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
