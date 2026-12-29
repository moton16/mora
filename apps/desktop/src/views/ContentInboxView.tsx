import {
  BookMarked,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileText,
  Headphones,
  History,
  PenLine,
  Quote,
  RotateCcw,
  Volume2,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  DEFAULT_SAMPLE_WORD,
  SAMPLE_CONSOLIDATION_ARTICLE,
  SAMPLE_ORGANIZE_LOGS,
  SAMPLE_WORDS,
} from '../data/sampleWords.ts';
import { speakWordSample } from '../hotkeys/useMoraHotkeys.ts';
import { useMoraUiStore } from '../theme/useMoraUiStore.ts';

interface ListSectionItem {
  id: string;
  label: string;
  meta: string;
  icon: typeof BookOpen;
}

const CONTENT_GROUPS: readonly (readonly ListSectionItem[])[] = [
  [{ id: 'active-book', label: '在学词书', meta: '6,500 词', icon: BookOpen }],
  [
    { id: 'recent', label: '近日已学', meta: '今日 34 词', icon: Calendar },
    { id: 'all-learned', label: '全部已学', meta: '1,420 词', icon: CheckCircle2 },
  ],
  [
    { id: 'wordbook', label: '生词本', meta: '18 词', icon: BookMarked },
    { id: 'sentences', label: '句库', meta: '12 句', icon: Quote },
    { id: 'notes', label: '笔记', meta: '9 条', icon: FileText },
  ],
] as const;

export function ContentInboxView() {
  const accentMode = useMoraUiStore((s) => s.accentMode);
  const markArticleRead = useMoraUiStore((s) => s.markArticleRead);

  const [lookupWordId, setLookupWordId] = useState<string | null>(null);
  const [articleExpanded, setArticleExpanded] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [revertedIds, setRevertedIds] = useState<Record<string, boolean>>({});
  const [activeSheet, setActiveSheet] = useState<string | null>(null);

  useEffect(() => {
    markArticleRead();
  }, [markArticleRead]);

  const lookupWord =
    lookupWordId !== null
      ? (SAMPLE_WORDS.find((w) => w.id === lookupWordId) ?? DEFAULT_SAMPLE_WORD)
      : null;

  return (
    <div className="mora-page-container">
      <header className="mora-page-header">
        <h1 className="mora-page-title">内容</h1>
        <button
          type="button"
          className="mora-icon-btn"
          onClick={() => setHistoryOpen(true)}
          title="整理记录"
          aria-label="整理记录"
        >
          <History size={18} strokeWidth={1.7} />
        </button>
      </header>

      <div className="mora-content-layout">
        <section className="mora-tool-pair" aria-label="音频与听写">
          <button
            type="button"
            className="mora-surface-card mora-tool-card"
            onClick={() => setActiveSheet('随身听：可循环播放今日已学 34 词或预习下一组新词。')}
          >
            <div className="mora-tool-icon-box is-warm">
              <Headphones size={18} strokeWidth={1.7} />
            </div>
            <div className="mora-tool-info">
              <span className="mora-tool-name">随身听</span>
              <span className="mora-tool-desc">回顾 34 词 · 预习 20 词</span>
            </div>
          </button>

          <button
            type="button"
            className="mora-surface-card mora-tool-card"
            onClick={() => setActiveSheet('听写：播放发音后手写默写，结束后并排核对拼写。')}
          >
            <div className="mora-tool-icon-box is-cool">
              <PenLine size={18} strokeWidth={1.7} />
            </div>
            <div className="mora-tool-info">
              <span className="mora-tool-name">听写</span>
              <span className="mora-tool-desc">听音默写，对照核查</span>
            </div>
          </button>
        </section>

        <section className="mora-surface-card mora-article-card" aria-label="巩固短文">
          <button
            type="button"
            className="mora-article-head-btn"
            onClick={() => setArticleExpanded((v) => !v)}
          >
            <div className="mora-article-head-text">
              <div className="mora-article-kicker">
                <span>今日巩固短文</span>
                <span>·</span>
                <span>{SAMPLE_CONSOLIDATION_ARTICLE.createdAt}</span>
              </div>
              <h2 className="mora-article-title">{SAMPLE_CONSOLIDATION_ARTICLE.title}</h2>
              <p className="mora-article-sub">{SAMPLE_CONSOLIDATION_ARTICLE.subtitle}</p>
            </div>
            <ChevronRight
              size={16}
              strokeWidth={1.7}
              className={`mora-chevron ${articleExpanded ? 'is-open' : ''}`}
            />
          </button>

          {articleExpanded && (
            <div className="mora-article-body">
              {SAMPLE_CONSOLIDATION_ARTICLE.paragraphs.map((para, pIdx) => (
                <p key={`para-${pIdx === 0 ? 'a' : 'b'}`} className="mora-article-p">
                  {para.map((seg) =>
                    seg.wordId ? (
                      <button
                        key={seg.wordId}
                        type="button"
                        className={`mora-inline-word ${lookupWordId === seg.wordId ? 'is-active' : ''}`}
                        onClick={() => setLookupWordId(seg.wordId ?? null)}
                      >
                        {seg.text}
                      </button>
                    ) : (
                      <span key={seg.text}>{seg.text}</span>
                    ),
                  )}
                </p>
              ))}
              <p className="mora-article-hint">点按加粗词即可查义</p>
            </div>
          )}
        </section>

        <div className="mora-list-groups">
          {CONTENT_GROUPS.map((group, gIdx) => (
            <div
              key={`grp-${group[0]?.id ?? gIdx}`}
              className="mora-surface-card mora-grouped-list"
            >
              {group.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="mora-list-row"
                    onClick={() => setActiveSheet(`${item.label}（${item.meta}）`)}
                  >
                    <span className="mora-list-row-left">
                      <Icon size={17} strokeWidth={1.65} className="mora-list-icon" />
                      <span>{item.label}</span>
                    </span>
                    <span className="mora-list-row-right">
                      <span className="mora-list-meta">{item.meta}</span>
                      <ChevronRight size={15} strokeWidth={1.65} />
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      {lookupWord && (
        <div className="mora-lookup-sheet" role="dialog" aria-label={lookupWord.word}>
          <div className="mora-lookup-head">
            <div>
              <strong className="mora-lookup-word">{lookupWord.word}</strong>
              <span className="mora-lookup-phonetic">
                {accentMode === 'us' ? lookupWord.phoneticUs : lookupWord.phoneticUk}
              </span>
            </div>
            <div className="mora-lookup-actions">
              <button
                type="button"
                className="mora-icon-btn"
                onClick={() => speakWordSample(lookupWord.word, accentMode)}
                aria-label="播放发音"
              >
                <Volume2 size={16} strokeWidth={1.7} />
              </button>
              <button
                type="button"
                className="mora-icon-btn"
                onClick={() => setLookupWordId(null)}
                aria-label="关闭释义"
              >
                <X size={16} strokeWidth={1.7} />
              </button>
            </div>
          </div>

          <div className="mora-lookup-defs">
            {lookupWord.defs.map((d) => (
              <div key={`${d.pos}-${d.zh}`} className="mora-def-row">
                <span className="mora-def-pos">{d.pos}</span>
                <span className="mora-def-zh">{d.zh}</span>
              </div>
            ))}
          </div>

          <p className="mora-lookup-chain">{lookupWord.etymology.chain}</p>
        </div>
      )}

      {historyOpen && (
        <div className="mora-modal-backdrop">
          <button
            type="button"
            className="mora-modal-scrim"
            onClick={() => setHistoryOpen(false)}
            aria-label="关闭整理记录"
          />
          <div className="mora-modal-card" role="dialog" aria-modal="true" aria-label="整理记录">
            <div className="mora-modal-header">
              <strong>整理记录</strong>
              <button
                type="button"
                className="mora-icon-btn"
                onClick={() => setHistoryOpen(false)}
                aria-label="关闭"
              >
                <X size={16} strokeWidth={1.7} />
              </button>
            </div>
            <div className="mora-history-list">
              {SAMPLE_ORGANIZE_LOGS.map((entry) => {
                const reverted = Boolean(revertedIds[entry.id]);
                return (
                  <div key={entry.id} className="mora-history-item">
                    <div className="mora-history-meta">
                      <Clock size={13} strokeWidth={1.7} />
                      <span>{entry.time}</span>
                      <span>·</span>
                      <span>{entry.count}</span>
                    </div>
                    <p className="mora-history-text">{entry.summary}</p>
                    <button
                      type="button"
                      className="mora-subtle-btn"
                      disabled={reverted}
                      onClick={() => setRevertedIds((prev) => ({ ...prev, [entry.id]: true }))}
                    >
                      <RotateCcw size={13} strokeWidth={1.7} />
                      <span>{reverted ? '已撤回' : '撤回此项'}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {activeSheet && (
        <div className="mora-modal-backdrop">
          <button
            type="button"
            className="mora-modal-scrim"
            onClick={() => setActiveSheet(null)}
            aria-label="关闭"
          />
          <div className="mora-modal-card is-compact" role="dialog" aria-modal="true">
            <div className="mora-modal-header">
              <strong>预览提示</strong>
              <button
                type="button"
                className="mora-icon-btn"
                onClick={() => setActiveSheet(null)}
                aria-label="关闭"
              >
                <X size={16} strokeWidth={1.7} />
              </button>
            </div>
            <p className="mora-modal-desc">{activeSheet}</p>
          </div>
        </div>
      )}
    </div>
  );
}
