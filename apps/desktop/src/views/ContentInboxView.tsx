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
import { useMoraUiStore } from '../theme/useMoraUiStore.ts';

interface ParsedSegment {
  id: string;
  text: string;
  wordId?: string;
}

interface ParsedParagraph {
  id: string;
  segments: ParsedSegment[];
}

function parseArticleMarkdownParagraphs(md: string): ParsedParagraph[] {
  const rawParas = md
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !p.startsWith('```'));

  const linkRe = /\[([^\]]+)\]\(mora:\/\/w\/([^)]+)\)/g;
  return rawParas.map((para, pIndex) => {
    const clean = para.replace(/^#+\s+/, '');
    const segs: ParsedSegment[] = [];
    let lastIdx = 0;
    let segOrdinal = 0;
    for (const match of clean.matchAll(linkRe)) {
      const idx = match.index ?? 0;
      if (idx > lastIdx) {
        segs.push({ id: `p${pIndex}-t${segOrdinal++}`, text: clean.slice(lastIdx, idx) });
      }
      segs.push({
        id: `p${pIndex}-w${segOrdinal++}-${match[2] ?? ''}`,
        text: match[1] ?? '',
        wordId: match[2] ?? undefined,
      });
      lastIdx = idx + match[0].length;
    }
    if (lastIdx < clean.length) {
      segs.push({ id: `p${pIndex}-t${segOrdinal++}`, text: clean.slice(lastIdx) });
    }
    return {
      id: `para-${pIndex}-${clean.slice(0, 16)}`,
      segments: segs.length > 0 ? segs : [{ id: `p${pIndex}-only`, text: clean }],
    };
  });
}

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

  const study = useMoraStudyStore();

  const [lookupWord, setLookupWord] = useState<PreviewWordCard | null>(null);
  const [articleExpanded, setArticleExpanded] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [sampleRevertedIds, setSampleRevertedIds] = useState<Record<string, boolean>>({});
  const [revertingOpId, setRevertingOpId] = useState<string | null>(null);
  const [activeSheet, setActiveSheet] = useState<string | null>(null);

  const realArticle = study.articles[0] ?? null;

  useEffect(() => {
    markArticleReadUi();
    if (realArticle && !realArticle.isRead) {
      void study.markDesktopArticleRead(realArticle.id);
    }
  }, [markArticleReadUi, realArticle, study.markDesktopArticleRead]);

  const parsedRealParagraphs = useMemo(
    () => (realArticle ? parseArticleMarkdownParagraphs(realArticle.contentMd) : null),
    [realArticle],
  );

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
            onClick={() =>
              setActiveSheet(
                `随身听：可循环播放今日已学 ${study.completedToday} 词或预习下一组新词。`,
              )
            }
          >
            <div className="mora-tool-icon-box is-warm">
              <Headphones size={18} strokeWidth={1.7} />
            </div>
            <div className="mora-tool-info">
              <span className="mora-tool-name">随身听</span>
              <span className="mora-tool-desc">回顾 {study.completedToday} 词 · 预习 20 词</span>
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
                <span>
                  {realArticle
                    ? formatShortTimestamp(realArticle.createdAt)
                    : SAMPLE_CONSOLIDATION_ARTICLE.createdAt}
                </span>
              </div>
              <h2 className="mora-article-title">
                {realArticle ? realArticle.title : SAMPLE_CONSOLIDATION_ARTICLE.title}
              </h2>
              <p className="mora-article-sub">
                {realArticle
                  ? `串联 ${realArticle.targetWordIds.length} 个目标词`
                  : SAMPLE_CONSOLIDATION_ARTICLE.subtitle}
              </p>
            </div>
            <ChevronRight
              size={16}
              strokeWidth={1.7}
              className={`mora-chevron ${articleExpanded ? 'is-open' : ''}`}
            />
          </button>

          {articleExpanded && (
            <div className="mora-article-body">
              {parsedRealParagraphs
                ? parsedRealParagraphs.map((para) => (
                    <p key={para.id} className="mora-article-p">
                      {para.segments.map((seg) => {
                        const targetWordId = seg.wordId;
                        return targetWordId ? (
                          <button
                            key={seg.id}
                            type="button"
                            className={`mora-inline-word ${lookupWord?.id === targetWordId ? 'is-active' : ''}`}
                            onClick={() => void handleLookupWordId(targetWordId)}
                          >
                            {seg.text}
                          </button>
                        ) : (
                          <span key={seg.id}>{seg.text}</span>
                        );
                      })}
                    </p>
                  ))
                : SAMPLE_CONSOLIDATION_ARTICLE.paragraphs.map((para, pIdx) => (
                    <p key={`para-${pIdx === 0 ? 'a' : 'b'}`} className="mora-article-p">
                      {para.map((seg) => {
                        const targetWordId = seg.wordId;
                        return targetWordId ? (
                          <button
                            key={targetWordId}
                            type="button"
                            className={`mora-inline-word ${lookupWord?.id === targetWordId ? 'is-active' : ''}`}
                            onClick={() => void handleLookupWordId(targetWordId)}
                          >
                            {seg.text}
                          </button>
                        ) : (
                          <span key={seg.text}>{seg.text}</span>
                        );
                      })}
                    </p>
                  ))}
              <p className="mora-article-hint">点按加粗词即可查义</p>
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
                  <p className="mora-modal-desc">暂无外部学习助手整理记录。</p>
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
