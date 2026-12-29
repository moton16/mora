import {
  type ArticleBlock,
  type ArticleInlineSegment,
  type ParsedQuizItem,
  parseArticleMarkdown,
} from '@mora/core/article';
import {
  BarChart3,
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
import { useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_SAMPLE_WORD,
  type PreviewWordCard,
  SAMPLE_CONSOLIDATION_ARTICLE,
  SAMPLE_ORGANIZE_LOGS,
} from '../data/sampleWords.ts';
import { useMoraStudyStore } from '../engine/useMoraStudyStore.ts';
import { speakWordSample } from '../hotkeys/useMoraHotkeys.ts';
import { playDesktopUiSound } from '../platform/uiFeedback.ts';
import { useMoraUiStore } from '../theme/useMoraUiStore.ts';

function formatShortTimestamp(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`;
}

export function ContentInboxView() {
  const accentMode = useMoraUiStore((s) => s.accentMode);
  const markArticleReadUi = useMoraUiStore((s) => s.markArticleRead);
  const setRoute = useMoraUiStore((s) => s.setRoute);
  const soundEffectsEnabled = useMoraUiStore((s) => s.soundEffectsEnabled);

  const study = useMoraStudyStore();

  const [selectedArticleId, setSelectedArticleId] = useState<string | null>(null);
  const [lookupWord, setLookupWord] = useState<PreviewWordCard | null>(null);
  const [articleExpanded, setArticleExpanded] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [sampleRevertedIds, setSampleRevertedIds] = useState<Record<string, boolean>>({});
  const [revertingOpId, setRevertingOpId] = useState<string | null>(null);
  const [activeSheet, setActiveSheet] = useState<string | null>(null);
  const [quizAnswers, setQuizAnswers] = useState<Record<string, number>>({});

  const activeRealArticle = useMemo(() => {
    if (study.articles.length === 0) return null;
    if (selectedArticleId) {
      return study.articles.find((a) => a.id === selectedArticleId) ?? study.articles[0] ?? null;
    }
    return study.articles[0] ?? null;
  }, [selectedArticleId, study.articles]);

  const activeArticleKey = activeRealArticle?.id ?? SAMPLE_CONSOLIDATION_ARTICLE.id;

  useEffect(() => {
    markArticleReadUi();
    if (activeRealArticle && !activeRealArticle.isRead) {
      void study.markDesktopArticleRead(activeRealArticle.id);
    }
  }, [markArticleReadUi, activeRealArticle, study.markDesktopArticleRead]);

  const parsedArticle = useMemo(
    () =>
      parseArticleMarkdown(
        activeRealArticle ? activeRealArticle.contentMd : SAMPLE_CONSOLIDATION_ARTICLE.contentMd,
      ),
    [activeRealArticle],
  );

  const quizBlocks = useMemo(
    () =>
      parsedArticle.blocks.filter(
        (b): b is Extract<ArticleBlock, { kind: 'quiz' }> => b.kind === 'quiz',
      ),
    [parsedArticle.blocks],
  );

  const allQuizItems = useMemo(() => quizBlocks.flatMap((b) => b.items), [quizBlocks]);

  const quizStats = useMemo(() => {
    let answered = 0;
    let correct = 0;
    for (const item of allQuizItems) {
      const key = `${activeArticleKey}:${item.id}`;
      const picked = quizAnswers[key];
      if (picked !== undefined) {
        answered += 1;
        if (picked === item.answerIndex) correct += 1;
      }
    }
    return { total: allQuizItems.length, answered, correct };
  }, [activeArticleKey, allQuizItems, quizAnswers]);

  const handleResetQuiz = () => {
    setQuizAnswers((prev) => {
      const next: Record<string, number> = {};
      const prefix = `${activeArticleKey}:`;
      for (const [k, v] of Object.entries(prev)) {
        if (!k.startsWith(prefix)) next[k] = v;
      }
      return next;
    });
  };

  const currentBook =
    study.wordbooks.find((b) => b.id === study.activeBookId) ?? study.wordbooks[0];
  const learnedTotal = useMemo(
    () =>
      Object.values(study.cardsById).filter(
        (c) => c.state !== 0 || c.reps > 0 || c.is_mastered === 1,
      ).length,
    [study.cardsById],
  );
  const starredTotal = useMemo(
    () => Object.values(study.cardsById).filter((c) => c.is_starred === 1).length,
    [study.cardsById],
  );
  const notesTotal = Object.values(study.notesById).filter((n) => n.trim().length > 0).length;

  const contentGroups = useMemo(
    () => [
      [
        {
          id: 'stats',
          label: '学习统计与负荷预测',
          meta: '日历 · 14 日预测',
          icon: BarChart3,
          onClick: () => setRoute('stats'),
        },
        {
          id: 'active-book',
          label: '在学词书',
          meta: `${(currentBook?.total ?? 6559).toLocaleString()} 词`,
          icon: BookOpen,
          onClick: () =>
            setActiveSheet(
              `${currentBook?.name ?? '当前词书'}：已学 ${currentBook?.learned ?? 0} / ${currentBook?.total ?? 0} 词。`,
            ),
        },
      ],
      [
        {
          id: 'recent',
          label: '近日已学',
          meta: `今日 ${study.completedToday} 词`,
          icon: Calendar,
          onClick: () => setRoute('stats'),
        },
        {
          id: 'all-learned',
          label: '全部已学',
          meta: `${learnedTotal.toLocaleString()} 词`,
          icon: CheckCircle2,
          onClick: () => setActiveSheet(`已累计学习 ${learnedTotal.toLocaleString()} 个词条。`),
        },
      ],
      [
        {
          id: 'wordbook',
          label: '生词本',
          meta: `${starredTotal} 词`,
          icon: BookMarked,
          onClick: () => setActiveSheet(`生词本当前收录 ${starredTotal} 个标星词条。`),
        },
        {
          id: 'sentences',
          label: '句库',
          meta: `${study.words.length} 句`,
          icon: Quote,
          onClick: () => setActiveSheet(`当前工作词表已载入 ${study.words.length} 条原声例句。`),
        },
        {
          id: 'notes',
          label: '笔记',
          meta: `${notesTotal} 条`,
          icon: FileText,
          onClick: () => setActiveSheet(`已保存 ${notesTotal} 条个人助记笔记。`),
        },
      ],
    ],
    [
      currentBook,
      learnedTotal,
      notesTotal,
      setRoute,
      starredTotal,
      study.completedToday,
      study.words.length,
    ],
  );

  const handleLookupWordId = async (wordId: string) => {
    const found = await study.ensureWordHydrated(wordId);
    setLookupWord(found ?? study.wordsById[wordId] ?? DEFAULT_SAMPLE_WORD);
  };

  const renderInline = (segments: ArticleInlineSegment[], interactiveWords: boolean) =>
    segments.map((seg) => {
      if (seg.kind === 'word') {
        if (!interactiveWords) {
          return <strong key={seg.id}>{seg.text}</strong>;
        }
        return (
          <button
            key={seg.id}
            type="button"
            className={`mora-inline-word ${lookupWord?.id === seg.wordId ? 'is-active' : ''}`}
            onClick={() => void handleLookupWordId(seg.wordId)}
          >
            {seg.text}
          </button>
        );
      }
      if (seg.kind === 'bold') {
        return <strong key={seg.id}>{seg.text}</strong>;
      }
      if (seg.kind === 'code') {
        return (
          <code key={seg.id} className="mora-article-inline-code">
            {seg.text}
          </code>
        );
      }
      return <span key={seg.id}>{seg.text}</span>;
    });

  const renderQuizItem = (item: ParsedQuizItem, ordinal: number) => {
    const answerKey = `${activeArticleKey}:${item.id}`;
    const picked = quizAnswers[answerKey];
    const isAnswered = picked !== undefined;
    return (
      <div key={item.id} className="mora-quiz-item">
        <p className="mora-quiz-stem">
          <span className="mora-quiz-num">{ordinal + 1}.</span>
          {renderInline(item.stemSegments, true)}
        </p>
        <div className="mora-quiz-options">
          {item.options.map((opt) => {
            const isCorrectOpt = opt.index === item.answerIndex;
            const isPickedOpt = picked === opt.index;
            const stateClass = !isAnswered
              ? ''
              : isCorrectOpt
                ? 'is-correct'
                : isPickedOpt
                  ? 'is-wrong'
                  : 'is-dim';
            return (
              <button
                key={`${item.id}-opt-${opt.index}`}
                type="button"
                className={`mora-quiz-option ${stateClass}`}
                disabled={isAnswered}
                onClick={() => {
                  playDesktopUiSound(isCorrectOpt ? 'correct' : 'wrong', soundEffectsEnabled);
                  setQuizAnswers((prev) => ({
                    ...prev,
                    [answerKey]: opt.index,
                  }));
                }}
              >
                <span className="mora-quiz-label">{opt.label}</span>
                <span>{renderInline(opt.segments, false)}</span>
              </button>
            );
          })}
        </div>
        {isAnswered && (
          <p className="mora-quiz-explain mora-reveal-enter">
            <span
              className={`mora-feedback-tag ${picked === item.answerIndex ? 'is-good' : 'is-again'}`}
              style={{ marginRight: 8 }}
            >
              {picked === item.answerIndex
                ? '回答正确'
                : `正确答案：${item.options[item.answerIndex]?.label ?? 'A'}`}
            </span>
            {item.explanationSegments.length > 0 && renderInline(item.explanationSegments, true)}
          </p>
        )}
      </div>
    );
  };

  const renderArticleBlock = (block: ArticleBlock) => {
    if (block.kind === 'heading') {
      return (
        <h3 key={block.id} className="mora-article-h">
          {renderInline(block.segments, true)}
        </h3>
      );
    }
    if (block.kind === 'paragraph') {
      return (
        <p key={block.id} className="mora-article-p">
          {renderInline(block.segments, true)}
        </p>
      );
    }
    if (block.kind === 'list') {
      const ListTag = block.ordered ? 'ol' : 'ul';
      return (
        <ListTag key={block.id} className="mora-article-list">
          {block.items.map((itemSegs) => (
            <li key={itemSegs[0]?.id ?? block.id}>{renderInline(itemSegs, true)}</li>
          ))}
        </ListTag>
      );
    }
    if (block.kind === 'blockquote') {
      return (
        <blockquote key={block.id} className="mora-article-quote">
          {renderInline(block.segments, true)}
        </blockquote>
      );
    }
    if (block.kind === 'code') {
      return (
        <pre key={block.id} className="mora-article-code">
          <code>{block.code}</code>
        </pre>
      );
    }
    return null;
  };

  const handleRevertRealAudit = async (opId: string) => {
    setRevertingOpId(opId);
    try {
      await study.revertAuditOp(opId);
    } finally {
      setRevertingOpId(null);
    }
  };

  const isTauriDb = study.runtimeMode === 'tauri-db';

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
            onClick={() => setRoute('walkman')}
          >
            <div className="mora-tool-icon-box is-warm">
              <Headphones size={18} strokeWidth={1.7} />
            </div>
            <div className="mora-tool-info">
              <span className="mora-tool-name">随身听</span>
              <span className="mora-tool-desc">离线顺序听读 · 不改复习进度</span>
            </div>
          </button>

          <button
            type="button"
            className="mora-surface-card mora-tool-card"
            onClick={() => setRoute('dictation')}
          >
            <div className="mora-tool-icon-box is-cool">
              <PenLine size={18} strokeWidth={1.7} />
            </div>
            <div className="mora-tool-info">
              <span className="mora-tool-name">听写</span>
              <span className="mora-tool-desc">听音默写，并排核对拼写</span>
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
                <span>
                  {activeRealArticle
                    ? formatShortTimestamp(activeRealArticle.createdAt)
                    : SAMPLE_CONSOLIDATION_ARTICLE.createdAt}
                </span>
              </div>
              <h2 className="mora-article-title">
                {activeRealArticle ? activeRealArticle.title : SAMPLE_CONSOLIDATION_ARTICLE.title}
              </h2>
              <p className="mora-article-sub">
                {activeRealArticle
                  ? `串联 ${activeRealArticle.targetWordIds.length} 个目标词${
                      quizStats.total > 0 ? ` · ${quizStats.total} 道小题` : ''
                    }`
                  : SAMPLE_CONSOLIDATION_ARTICLE.subtitle}
              </p>
            </div>
            <ChevronRight
              size={16}
              strokeWidth={1.7}
              className={`mora-chevron ${articleExpanded ? 'is-open' : ''}`}
            />
          </button>

          {articleExpanded && study.articles.length > 1 && (
            <div className="mora-article-tabs" role="tablist" aria-label="短文列表">
              {study.articles.slice(0, 8).map((art) => {
                const isSelected = activeRealArticle?.id === art.id;
                return (
                  <button
                    key={art.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    className={`mora-article-tab ${isSelected ? 'is-active' : ''}`}
                    onClick={() => {
                      setSelectedArticleId(art.id);
                      setLookupWord(null);
                    }}
                  >
                    {!art.isRead && <span className="mora-article-unread-dot" aria-hidden="true" />}
                    <span>{art.title}</span>
                  </button>
                );
              })}
            </div>
          )}

          {articleExpanded && (
            <div className="mora-article-body">
              {parsedArticle.blocks
                .filter((b) => b.kind !== 'quiz')
                .map((block) => renderArticleBlock(block))}

              <p className="mora-article-hint">点按加粗词即可查义</p>

              {allQuizItems.length > 0 && (
                <section className="mora-quiz-section" aria-label="随文测验">
                  <div className="mora-quiz-head">
                    <div className="mora-quiz-head-left">
                      <h3 className="mora-quiz-title">随文测验</h3>
                      <span className="mora-quiz-score">
                        {quizStats.answered > 0
                          ? `已答 ${quizStats.answered}/${quizStats.total} · 答对 ${quizStats.correct}`
                          : `共 ${quizStats.total} 题`}
                      </span>
                    </div>
                    {quizStats.answered > 0 && (
                      <button type="button" className="mora-subtle-btn" onClick={handleResetQuiz}>
                        <RotateCcw size={13} strokeWidth={1.7} />
                        <span>重做</span>
                      </button>
                    )}
                  </div>
                  {allQuizItems.map((item, idx) => renderQuizItem(item, idx))}
                </section>
              )}
            </div>
          )}
        </section>

        <div className="mora-list-groups">
          {contentGroups.map((group, gIdx) => (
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
                    onClick={item.onClick}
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
                onClick={() =>
                  speakWordSample(lookupWord.word, accentMode, {
                    targetType: 'word',
                    targetId: lookupWord.numericId,
                  })
                }
                aria-label="播放发音"
              >
                <Volume2 size={16} strokeWidth={1.7} />
              </button>
              <button
                type="button"
                className="mora-icon-btn"
                onClick={() => setLookupWord(null)}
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
              {isTauriDb ? (
                study.auditLogs.length > 0 ? (
                  study.auditLogs.map((entry) => {
                    const isFull = entry.revertStatus === 'full';
                    const isPartial = entry.revertStatus === 'partial';
                    const busy = revertingOpId === entry.opId;
                    return (
                      <div key={entry.opId} className="mora-history-item">
                        <div className="mora-history-meta">
                          <Clock size={13} strokeWidth={1.7} />
                          <span>{formatShortTimestamp(entry.createdAt)}</span>
                          <span>·</span>
                          <span>涉及 {entry.affectedCount} 项</span>
                        </div>
                        <p className="mora-history-text">{entry.summary}</p>
                        <button
                          type="button"
                          className="mora-subtle-btn"
                          disabled={isFull || busy}
                          onClick={() => void handleRevertRealAudit(entry.opId)}
                        >
                          <RotateCcw size={13} strokeWidth={1.7} />
                          <span>
                            {busy
                              ? '正在撤回…'
                              : isFull
                                ? '已撤回'
                                : isPartial
                                  ? '已部分撤回'
                                  : '撤回此项'}
                          </span>
                        </button>
                      </div>
                    );
                  })
                ) : (
                  <p className="mora-modal-desc">暂无整理记录。</p>
                )
              ) : (
                SAMPLE_ORGANIZE_LOGS.map((entry) => {
                  const reverted = Boolean(sampleRevertedIds[entry.id]);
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
                        onClick={() =>
                          setSampleRevertedIds((prev) => ({ ...prev, [entry.id]: true }))
                        }
                      >
                        <RotateCcw size={13} strokeWidth={1.7} />
                        <span>{reverted ? '已撤回' : '撤回此项'}</span>
                      </button>
                    </div>
                  );
                })
              )}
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
              <strong>详情</strong>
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
