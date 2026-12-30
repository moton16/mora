import {
  type ArticleBlock,
  type ArticleInlineSegment,
  buildWeakWordsArticlePrompt,
  type ParsedQuizItem,
  parseArticleMarkdown,
  validateImportedArticleMarkdown,
} from '@mora/core/article';
import { parseWordListInput, type WordListParseResult } from '@mora/core/domain';
import {
  BarChart3,
  BookMarked,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  FilePlus2,
  FileText,
  Headphones,
  History,
  PenLine,
  Plus,
  Quote,
  RotateCcw,
  Search,
  Star,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  type PreviewWordCard,
  SAMPLE_CONSOLIDATION_ARTICLE,
  SAMPLE_ORGANIZE_LOGS,
} from '../data/sampleWords.ts';
import { useMoraStudyStore } from '../engine/useMoraStudyStore.ts';
import { speakWordSample } from '../hotkeys/useMoraHotkeys.ts';
import { loadKnownWordLookup, loadWordbookItemIds } from '../platform/desktopRepo.ts';
import {
  describeTauriError,
  isTauriRuntime,
  tauriPickOpenFile,
  tauriReadTextFile,
} from '../platform/tauriBridge.ts';
import { playDesktopUiSound } from '../platform/uiFeedback.ts';
import { useMoraUiStore } from '../theme/useMoraUiStore.ts';

type ContentSubPanel =
  | 'root'
  | 'active-book'
  | 'books'
  | 'all-learned'
  | 'wordbook'
  | 'mastered'
  | 'sentences'
  | 'notes';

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
  const isTauriDb = study.runtimeMode === 'tauri-db';

  const [subPanel, setSubPanel] = useState<ContentSubPanel>('root');
  const [searchText, setSearchText] = useState('');
  const [bookWords, setBookWords] = useState<PreviewWordCard[]>([]);
  const [listWords, setListWords] = useState<PreviewWordCard[]>([]);
  const [listLoading, setListLoading] = useState(false);

  const [selectedArticleId, setSelectedArticleId] = useState<string | null>(null);
  const [lookupWord, setLookupWord] = useState<PreviewWordCard | null>(null);
  const [lookupMissingMsg, setLookupMissingMsg] = useState<string | null>(null);
  const [articleExpanded, setArticleExpanded] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [sampleRevertedIds, setSampleRevertedIds] = useState<Record<string, boolean>>({});
  const [revertingOpId, setRevertingOpId] = useState<string | null>(null);
  const [quizAnswers, setQuizAnswers] = useState<Record<string, number>>({});

  // Article prompt / paste import modal
  const [importArticleOpen, setImportArticleOpen] = useState(false);
  const [articleTitleInput, setArticleTitleInput] = useState('');
  const [articleMdInput, setArticleMdInput] = useState('');
  const [articleFeedback, setArticleFeedback] = useState<{
    kind: 'ok' | 'error';
    lines: string[];
  } | null>(null);

  // Custom wordbook drawer state
  const [newBookName, setNewBookName] = useState('');
  const [editingBookId, setEditingBookId] = useState<string | null>(null);
  const [editingBookName, setEditingBookName] = useState('');
  const [importBookId, setImportBookId] = useState<string>('');
  const [wordListText, setWordListText] = useState('');
  const [wordListPreview, setWordListPreview] = useState<WordListParseResult | null>(null);
  const [wordListBusy, setWordListBusy] = useState(false);
  const [bookFeedback, setBookFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    null,
  );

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

  const currentBook =
    study.wordbooks.find((b) => b.id === study.activeBookId) ?? study.wordbooks[0];

  const allLearnedIds = useMemo(
    () =>
      Object.values(study.cardsById)
        .filter((c) => c.state !== 0 || c.reps > 0 || c.is_mastered === 1)
        .map((c) => c.word_id),
    [study.cardsById],
  );
  const starredIds = useMemo(
    () =>
      Object.values(study.cardsById)
        .filter((c) => c.is_starred === 1)
        .map((c) => c.word_id),
    [study.cardsById],
  );
  const masteredIds = useMemo(
    () =>
      Object.values(study.cardsById)
        .filter((c) => c.is_mastered === 1)
        .map((c) => c.word_id),
    [study.cardsById],
  );
  const noteWordIds = useMemo(
    () =>
      Object.entries(study.notesById)
        .filter(([, text]) => text.trim().length > 0)
        .map(([id]) => id),
    [study.notesById],
  );
  const notesTotal = noteWordIds.length;

  const customBooks = useMemo(
    () => study.wordbooks.filter((b) => b.sourceType === 'custom' || b.sourceType === 'agent'),
    [study.wordbooks],
  );

  // Hydrate subpanel word lists lazily when opened
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (subPanel === 'root' || subPanel === 'books' || subPanel === 'sentences') return;
      setListLoading(true);
      try {
        if (subPanel === 'active-book' && currentBook) {
          if (isTauriDb && study.userDb) {
            const ids = await loadWordbookItemIds(study.wordsDb, study.userDb, currentBook.id, 300);
            const hydrated = await study.hydrateWordIds(ids);
            if (!cancelled) setBookWords(hydrated);
          } else {
            if (!cancelled) setBookWords(study.words);
          }
          return;
        }
        const ids =
          subPanel === 'all-learned'
            ? allLearnedIds.slice(0, 300)
            : subPanel === 'wordbook'
              ? starredIds
              : subPanel === 'mastered'
                ? masteredIds
                : noteWordIds;
        const hydrated = await study.hydrateWordIds(ids);
        if (!cancelled) setListWords(hydrated);
      } finally {
        if (!cancelled) setListLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [
    subPanel,
    currentBook,
    isTauriDb,
    study.userDb,
    study.wordsDb,
    study.words,
    study.hydrateWordIds,
    allLearnedIds,
    starredIds,
    masteredIds,
    noteWordIds,
  ]);

  const parsedArticle = useMemo(() => {
    if (activeRealArticle) return parseArticleMarkdown(activeRealArticle.contentMd);
    if (!isTauriDb) return parseArticleMarkdown(SAMPLE_CONSOLIDATION_ARTICLE.contentMd);
    return null;
  }, [activeRealArticle, isTauriDb]);

  const quizBlocks = useMemo(
    () =>
      parsedArticle
        ? parsedArticle.blocks.filter(
            (b): b is Extract<ArticleBlock, { kind: 'quiz' }> => b.kind === 'quiz',
          )
        : [],
    [parsedArticle],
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

  // Fix ContentInboxView bug: NEVER silently fall back to DEFAULT_SAMPLE_WORD ('deposit') on lookup!
  const handleLookupWordId = async (wordId: string) => {
    setLookupMissingMsg(null);
    const found = await study.ensureWordHydrated(wordId);
    if (found) {
      setLookupWord(found);
      return;
    }
    const existing = study.wordsById[wordId];
    if (existing) {
      setLookupWord(existing);
      return;
    }
    setLookupWord(null);
    setLookupMissingMsg(`暂未找到词条「${wordId}」的释义（可能已被删除或尚未导入）`);
  };

  const handleCopyWeakWordsPrompt = async () => {
    const tricky = Object.values(study.cardsById)
      .filter((c) => c.lapses > 0 && c.is_mastered === 0)
      .sort((a, b) => b.lapses - a.lapses)
      .slice(0, 8);
    const sourceIds =
      tricky.length > 0 ? tricky.map((c) => c.word_id) : study.words.slice(0, 6).map((w) => w.id);
    const hydrated = await study.hydrateWordIds(sourceIds);
    const prompt = buildWeakWordsArticlePrompt(
      hydrated.map((w) => ({
        wordId: w.id,
        word: w.word,
        meaning: w.defs[0]?.zh ?? w.word,
        phonetic: accentMode === 'us' ? w.phoneticUs : w.phoneticUk,
        lapses: study.cardsById[w.id]?.lapses,
      })),
      { articleType: 'story', quizCount: 3, lengthWords: 220 },
    );
    try {
      await navigator.clipboard.writeText(prompt);
      setArticleFeedback({
        kind: 'ok',
        lines: ['已复制易忘词 Prompt，可直接发给任意 AI 助手生成短文后再粘贴导入。'],
      });
    } catch {
      setArticleFeedback({ kind: 'error', lines: ['复制失败，请检查剪贴板权限。'] });
    }
  };

  const handleImportArticle = async () => {
    const md = articleMdInput.trim();
    const validation = validateImportedArticleMarkdown(md);
    if (!validation.valid) {
      setArticleFeedback({
        kind: 'error',
        lines: validation.errors.length > 0 ? validation.errors : ['短文内容格式校验未通过'],
      });
      return;
    }
    const parsed = parseArticleMarkdown(md);
    const wordIds = new Set<string>();
    for (const block of parsed.blocks) {
      if ('segments' in block && Array.isArray(block.segments)) {
        for (const seg of block.segments) {
          if (seg.kind === 'word') wordIds.add(seg.wordId);
        }
      }
    }
    const title =
      articleTitleInput.trim() ||
      parsed.blocks
        .find((b) => b.kind === 'heading')
        ?.segments.map((s) => s.text)
        .join('') ||
      `巩固短文 ${new Date().toLocaleDateString('zh-CN')}`;
    const created = await study.importArticleMarkdown({
      title,
      contentMd: md,
      targetWordIds: Array.from(wordIds),
      articleType: validation.stats.quizCount > 0 ? 'quiz' : 'story',
    });
    if (created) {
      setSelectedArticleId(created.id);
      setArticleTitleInput('');
      setArticleMdInput('');
      setArticleFeedback(null);
      setImportArticleOpen(false);
    }
  };

  const handlePreviewWordList = async () => {
    if (!wordListText.trim()) {
      setWordListPreview(null);
      return;
    }
    setWordListBusy(true);
    setBookFeedback(null);
    try {
      const lookup = isTauriDb ? await loadKnownWordLookup(study.wordsDb) : new Map();
      const parsed = parseWordListInput(wordListText, lookup);
      setWordListPreview(parsed);
    } catch (err) {
      setBookFeedback({ kind: 'error', text: describeTauriError(err) });
    } finally {
      setWordListBusy(false);
    }
  };

  const handleLoadWordListFile = async () => {
    try {
      const path = await tauriPickOpenFile([
        { name: '词表文件', extensions: ['txt', 'csv', 'tsv'] },
      ]);
      if (!path) return;
      const content = await tauriReadTextFile(path);
      setWordListText(content);
      setBookFeedback({ kind: 'ok', text: '已载入词表文件，请先点击「预览匹配」确认。' });
    } catch (err) {
      setBookFeedback({ kind: 'error', text: describeTauriError(err) });
    }
  };

  const handleCommitWordList = async () => {
    if (!wordListPreview) return;
    let bookId = importBookId || customBooks[0]?.id || '';
    if (!bookId) {
      const created = await study.createBook(newBookName.trim() || '我的词本');
      if (!created) return;
      bookId = created;
      setImportBookId(created);
    }
    setWordListBusy(true);
    try {
      const res = await study.addWordsToBook(
        bookId,
        wordListPreview.matchedBuiltin.map((m) => m.wordId),
        wordListPreview.customToCreate.map((c) => ({
          word: c.word,
          meaning: c.meaning ?? c.word,
        })),
      );
      setWordListText('');
      setWordListPreview(null);
      setBookFeedback({
        kind: 'ok',
        text: `已导入 ${res.addedCount} 个词（新建自定义词 ${res.createdCustomCount} 个）。`,
      });
    } catch (err) {
      setBookFeedback({ kind: 'error', text: describeTauriError(err) });
    } finally {
      setWordListBusy(false);
    }
  };

  const handleStarredToNewBook = async () => {
    if (starredIds.length === 0) {
      setBookFeedback({ kind: 'error', text: '生词本暂无收藏词条。' });
      return;
    }
    const created = await study.createBook(`生词本整理 ${new Date().toLocaleDateString('zh-CN')}`);
    if (!created) return;
    await study.addWordsToBook(
      created,
      starredIds.filter((id) => id.startsWith('b:')),
      [],
    );
    setBookFeedback({ kind: 'ok', text: `已将 ${starredIds.length} 个收藏词整理为新词本。` });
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
                  setQuizAnswers((prev) => ({ ...prev, [answerKey]: opt.index }));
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

  const filterList = (items: PreviewWordCard[]) => {
    const q = searchText.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (w) =>
        w.word.toLowerCase().includes(q) ||
        w.defs.some((d) => d.zh.toLowerCase().includes(q)) ||
        (study.notesById[w.id] ?? '').toLowerCase().includes(q),
    );
  };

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
          meta: `${(currentBook?.total ?? 0).toLocaleString()} 词`,
          icon: BookOpen,
          onClick: () => {
            setSearchText('');
            setSubPanel('active-book');
          },
        },
        {
          id: 'books',
          label: '自建词本与导入',
          meta: `${customBooks.length} 本自建`,
          icon: FilePlus2,
          onClick: () => {
            setBookFeedback(null);
            setSubPanel('books');
          },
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
          meta: `${allLearnedIds.length.toLocaleString()} 词`,
          icon: CheckCircle2,
          onClick: () => {
            setSearchText('');
            setSubPanel('all-learned');
          },
        },
        {
          id: 'mastered',
          label: '熟词本',
          meta: `${masteredIds.length} 词`,
          icon: CheckCircle2,
          onClick: () => {
            setSearchText('');
            setSubPanel('mastered');
          },
        },
      ],
      [
        {
          id: 'wordbook',
          label: '生词本',
          meta: `${starredIds.length} 词`,
          icon: BookMarked,
          onClick: () => {
            setSearchText('');
            setSubPanel('wordbook');
          },
        },
        {
          id: 'sentences',
          label: '句库',
          meta: `${study.words.length} 句`,
          icon: Quote,
          onClick: () => {
            setSearchText('');
            setSubPanel('sentences');
          },
        },
        {
          id: 'notes',
          label: '全部笔记',
          meta: `${notesTotal} 条`,
          icon: FileText,
          onClick: () => {
            setSearchText('');
            setSubPanel('notes');
          },
        },
      ],
    ],
    [
      currentBook,
      customBooks.length,
      allLearnedIds.length,
      masteredIds.length,
      starredIds.length,
      notesTotal,
      setRoute,
      study.completedToday,
      study.words.length,
    ],
  );

  // Sub-panel: custom wordbook manager + text/CSV/TSV import preview
  if (subPanel === 'books') {
    return (
      <div className="mora-page-container">
        <header className="mora-page-header is-subpage">
          <button
            type="button"
            className="mora-icon-btn"
            onClick={() => setSubPanel('root')}
            aria-label="返回内容"
          >
            <X size={18} strokeWidth={1.7} />
          </button>
          <h1 className="mora-page-title">自建词本与导入</h1>
        </header>

        <div className="mora-settings-stack">
          <section className="mora-surface-card mora-tool-section-card">
            <div className="mora-tool-section-head">
              <h2 className="mora-tool-section-title">新建词本</h2>
              <button
                type="button"
                className="mora-subtle-btn"
                onClick={() => void handleStarredToNewBook()}
              >
                <BookMarked size={13} strokeWidth={1.7} />
                <span>生词本转为词书</span>
              </button>
            </div>
            <div className="mora-inline-form-row">
              <input
                type="text"
                className="mora-text-input"
                value={newBookName}
                onChange={(e) => setNewBookName(e.target.value)}
                placeholder="例如：真题阅读高频生词"
              />
              <button
                type="button"
                className="mora-primary-btn"
                disabled={!newBookName.trim()}
                onClick={() => {
                  void study.createBook(newBookName).then((id) => {
                    if (id) {
                      setImportBookId(id);
                      setNewBookName('');
                    }
                  });
                }}
              >
                <Plus size={14} strokeWidth={1.8} />
                <span>创建</span>
              </button>
            </div>

            {customBooks.length > 0 && (
              <div className="mora-catalog-list">
                {customBooks.map((book) => (
                  <div key={book.id} className="mora-catalog-item">
                    <div className="mora-catalog-item-head">
                      {editingBookId === book.id ? (
                        <div className="mora-inline-form-row" style={{ flex: 1 }}>
                          <input
                            type="text"
                            className="mora-text-input"
                            value={editingBookName}
                            onChange={(e) => setEditingBookName(e.target.value)}
                          />
                          <button
                            type="button"
                            className="mora-subtle-btn"
                            onClick={() => {
                              void study.renameBook(book.id, editingBookName);
                              setEditingBookId(null);
                            }}
                          >
                            保存
                          </button>
                        </div>
                      ) : (
                        <div>
                          <strong>{book.name}</strong>
                          <span className="mora-list-meta" style={{ marginLeft: 8 }}>
                            {book.learned} / {book.total} 词
                          </span>
                        </div>
                      )}
                      <div className="mora-catalog-audio-btns">
                        <button
                          type="button"
                          className="mora-subtle-btn"
                          onClick={() => {
                            setEditingBookId(book.id);
                            setEditingBookName(book.name);
                          }}
                        >
                          重命名
                        </button>
                        <button
                          type="button"
                          className="mora-subtle-btn"
                          onClick={() => void study.deleteBook(book.id)}
                          aria-label={`删除 ${book.name}`}
                        >
                          <Trash2 size={13} strokeWidth={1.7} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="mora-surface-card mora-tool-section-card">
            <div className="mora-tool-section-head">
              <h2 className="mora-tool-section-title">批量导入词单（粘贴 / TXT / CSV / TSV）</h2>
              {isTauriRuntime() && (
                <button
                  type="button"
                  className="mora-subtle-btn"
                  onClick={() => void handleLoadWordListFile()}
                >
                  <Upload size={13} strokeWidth={1.7} />
                  <span>选择文件</span>
                </button>
              )}
            </div>
            <p className="mora-tool-hint">
              每行一个单词或「单词,中文释义」；会自动识别词形并匹配内置词库。Anki .apkg 请在「设置 →
              数据与工具」导入。
            </p>
            {customBooks.length > 0 && (
              <select
                className="mora-select"
                value={importBookId || customBooks[0]?.id || ''}
                onChange={(e) => setImportBookId(e.target.value)}
              >
                {customBooks.map((b) => (
                  <option key={b.id} value={b.id}>
                    目标词本：{b.name}
                  </option>
                ))}
              </select>
            )}
            <textarea
              className="mora-json-editor"
              rows={7}
              value={wordListText}
              onChange={(e) => {
                setWordListText(e.target.value);
                setWordListPreview(null);
              }}
              placeholder={'deposited\nubiquitous\ncustom_term,自定义释义示例'}
              spellCheck={false}
            />
            <div className="mora-sync-actions">
              <button
                type="button"
                className="mora-subtle-btn"
                disabled={wordListBusy || !wordListText.trim()}
                onClick={() => void handlePreviewWordList()}
              >
                <span>预览匹配</span>
              </button>
              {wordListPreview && (
                <button
                  type="button"
                  className="mora-primary-btn"
                  disabled={wordListBusy}
                  onClick={() => void handleCommitWordList()}
                >
                  <span>确认导入</span>
                </button>
              )}
            </div>

            {wordListPreview && (
              <div className="mora-import-feedback is-ok">
                <div>
                  共解析 {wordListPreview.total} 行：命中内置词库{' '}
                  <strong>{wordListPreview.matchedBuiltin.length}</strong> 个 · 需新建自定义词{' '}
                  <strong>{wordListPreview.customToCreate.length}</strong> 个 · 重复{' '}
                  <strong>{wordListPreview.duplicates.length}</strong> 个
                  {wordListPreview.invalidLines.length > 0
                    ? ` · 无效 ${wordListPreview.invalidLines.length} 行`
                    : ''}
                </div>
              </div>
            )}

            {bookFeedback && (
              <p
                className={`mora-status-feedback ${bookFeedback.kind === 'ok' ? 'is-good' : 'is-error'}`}
              >
                {bookFeedback.text}
              </p>
            )}
          </section>
        </div>
      </div>
    );
  }

  // Real searchable list sub-panels (active-book, all-learned, wordbook, mastered, sentences, notes)
  if (subPanel !== 'root') {
    const titleMap: Record<Exclude<ContentSubPanel, 'root' | 'books'>, string> = {
      'active-book': currentBook?.name ?? '在学词书',
      'all-learned': '全部已学',
      wordbook: '生词本',
      mastered: '熟词本',
      sentences: '句库',
      notes: '全部笔记',
    };
    const sourceItems =
      subPanel === 'active-book'
        ? bookWords
        : subPanel === 'sentences'
          ? study.words.filter((w) => w.exampleEn)
          : listWords;
    const filtered = filterList(sourceItems);

    return (
      <div className="mora-page-container">
        <header className="mora-page-header is-subpage">
          <button
            type="button"
            className="mora-icon-btn"
            onClick={() => setSubPanel('root')}
            aria-label="返回内容"
          >
            <X size={18} strokeWidth={1.7} />
          </button>
          <h1 className="mora-page-title">{titleMap[subPanel]}</h1>
        </header>

        <div className="mora-settings-stack">
          <div className="mora-search-field">
            <Search size={15} strokeWidth={1.7} className="mora-search-field-icon" />
            <input
              type="text"
              className="mora-search-field-input"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="筛选单词、中文释义或笔记…"
            />
          </div>

          <section className="mora-surface-card mora-word-table-card">
            {listLoading ? (
              <p className="mora-empty-hint">正在加载…</p>
            ) : filtered.length === 0 ? (
              <p className="mora-empty-hint">暂无匹配记录。</p>
            ) : (
              filtered.map((item) => {
                const starred = study.cardsById[item.id]?.is_starred === 1;
                const mastered = study.cardsById[item.id]?.is_mastered === 1;
                const noteText = study.notesById[item.id] ?? '';
                return (
                  <div key={item.id} className="mora-word-table-row">
                    <div className="mora-word-table-main">
                      <div className="mora-lookup-result-main">
                        <strong className="mora-tricky-word">{item.word}</strong>
                        {item.entryType === 'phrase' && (
                          <span className="mora-entry-badge">短语</span>
                        )}
                        <span className="mora-list-meta">{item.defs[0]?.pos}</span>
                      </div>
                      {subPanel === 'sentences' ? (
                        <>
                          <p className="mora-example-en">{item.exampleEn}</p>
                          <p className="mora-example-zh">{item.exampleZh}</p>
                        </>
                      ) : subPanel === 'notes' ? (
                        <p className="mora-word-table-note">{noteText || '（空笔记）'}</p>
                      ) : (
                        <span className="mora-tricky-def">{item.defs[0]?.zh ?? ''}</span>
                      )}
                    </div>

                    <div className="mora-word-table-actions">
                      <button
                        type="button"
                        className="mora-icon-btn"
                        onClick={() =>
                          speakWordSample(
                            subPanel === 'sentences' ? item.exampleEn : item.word,
                            accentMode,
                            {
                              targetType: subPanel === 'sentences' ? 'example' : 'word',
                              targetId: subPanel === 'sentences' ? item.exampleId : item.numericId,
                            },
                          )
                        }
                        aria-label="播放发音"
                      >
                        <Volume2 size={15} strokeWidth={1.7} />
                      </button>
                      <button
                        type="button"
                        className={`mora-icon-btn ${starred ? 'is-active' : ''}`}
                        onClick={() => study.toggleStarWord(item.id)}
                        aria-label={starred ? '移出生词本' : '收藏'}
                      >
                        <Star
                          size={15}
                          strokeWidth={1.7}
                          className={starred ? 'mora-star-filled' : ''}
                        />
                      </button>
                      {mastered && (
                        <button
                          type="button"
                          className="mora-subtle-btn"
                          onClick={() => study.unmasterWord(item.id)}
                        >
                          取消标熟
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </section>
        </div>
      </div>
    );
  }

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
                {activeRealArticle && (
                  <>
                    <span>·</span>
                    <span>{formatShortTimestamp(activeRealArticle.createdAt)}</span>
                  </>
                )}
              </div>
              <h2 className="mora-article-title">
                {activeRealArticle
                  ? activeRealArticle.title
                  : isTauriDb
                    ? '还没有巩固短文'
                    : SAMPLE_CONSOLIDATION_ARTICLE.title}
              </h2>
              <p className="mora-article-sub">
                {activeRealArticle
                  ? `串联 ${activeRealArticle.targetWordIds.length} 个目标词${
                      quizStats.total > 0 ? ` · ${quizStats.total} 道小题` : ''
                    }`
                  : isTauriDb
                    ? '复制易忘词 Prompt 生成短文，或粘贴 Markdown 导入'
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
            <div className="mora-article-toolbar">
              <button
                type="button"
                className="mora-subtle-btn"
                onClick={() => void handleCopyWeakWordsPrompt()}
              >
                <Copy size={13} strokeWidth={1.7} />
                <span>复制易忘词 Prompt</span>
              </button>
              <button
                type="button"
                className="mora-subtle-btn"
                onClick={() => {
                  setArticleFeedback(null);
                  setImportArticleOpen(true);
                }}
              >
                <Upload size={13} strokeWidth={1.7} />
                <span>粘贴导入短文</span>
              </button>
            </div>
          )}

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
                      setLookupMissingMsg(null);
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
              {parsedArticle ? (
                <>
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
                          <button
                            type="button"
                            className="mora-subtle-btn"
                            onClick={handleResetQuiz}
                          >
                            <RotateCcw size={13} strokeWidth={1.7} />
                            <span>重做</span>
                          </button>
                        )}
                      </div>
                      {allQuizItems.map((item, idx) => renderQuizItem(item, idx))}
                    </section>
                  )}
                </>
              ) : (
                <p className="mora-empty-hint">
                  暂无巩固短文。你可以先点击上方「复制易忘词 Prompt」发给常用 AI
                  生成，再粘贴导入；也可以在「设置 → AI 助手与开放接口（MCP）」接入自动推送。
                </p>
              )}
              {lookupMissingMsg && (
                <p className="mora-status-feedback is-error">{lookupMissingMsg}</p>
              )}
              {articleFeedback && !importArticleOpen && (
                <p
                  className={`mora-status-feedback ${articleFeedback.kind === 'ok' ? 'is-good' : 'is-error'}`}
                >
                  {articleFeedback.lines.join(' ')}
                </p>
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
                className={`mora-icon-btn ${study.cardsById[lookupWord.id]?.is_starred === 1 ? 'is-active' : ''}`}
                onClick={() => study.toggleStarWord(lookupWord.id)}
                aria-label="收藏"
              >
                <Star
                  size={16}
                  strokeWidth={1.7}
                  className={
                    study.cardsById[lookupWord.id]?.is_starred === 1 ? 'mora-star-filled' : ''
                  }
                />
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

      {importArticleOpen && (
        <div className="mora-modal-backdrop">
          <button
            type="button"
            className="mora-modal-scrim"
            onClick={() => setImportArticleOpen(false)}
            aria-label="关闭导入短文"
          />
          <div
            className="mora-modal-card"
            role="dialog"
            aria-modal="true"
            aria-label="粘贴导入巩固短文"
          >
            <div className="mora-modal-header">
              <strong>粘贴导入巩固短文</strong>
              <button
                type="button"
                className="mora-icon-btn"
                onClick={() => setImportArticleOpen(false)}
                aria-label="关闭"
              >
                <X size={16} strokeWidth={1.7} />
              </button>
            </div>
            <label className="mora-form-field">
              <span className="mora-form-label">标题（可选，留空自动提取）</span>
              <input
                type="text"
                className="mora-text-input"
                value={articleTitleInput}
                onChange={(e) => setArticleTitleInput(e.target.value)}
                placeholder="例如：Morning Reading Review"
              />
            </label>
            <textarea
              className="mora-json-editor"
              rows={9}
              value={articleMdInput}
              onChange={(e) => setArticleMdInput(e.target.value)}
              placeholder="在此粘贴包含 [word](mora://w/...) 与可选 mora-quiz 代码块的 Markdown 短文…"
              spellCheck={false}
            />
            {articleFeedback && (
              <div className={`mora-import-feedback is-${articleFeedback.kind}`}>
                {articleFeedback.lines.map((line) => (
                  <div key={line}>{line}</div>
                ))}
              </div>
            )}
            <div className="mora-sync-actions">
              <button
                type="button"
                className="mora-primary-btn"
                onClick={() => void handleImportArticle()}
              >
                <span>校验并导入</span>
              </button>
            </div>
          </div>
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
    </div>
  );
}
