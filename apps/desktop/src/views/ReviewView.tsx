import { ArrowLeft, Check, Eye, Lightbulb, Sparkles, Volume2 } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { InkScratchpad } from '../components/InkScratchpad.tsx';
import { WordDisplay } from '../components/WordDisplay.tsx';
import { DEFAULT_SAMPLE_WORD, SAMPLE_WORDS, type WordStatus } from '../data/sampleWords.ts';
import { speakWordSample, useMoraHotkeys } from '../hotkeys/useMoraHotkeys.ts';
import { useMoraUiStore } from '../theme/useMoraUiStore.ts';

interface ReviewViewProps {
  isDualPane: boolean;
}

type AuxTab = 'etymology' | 'derivations' | 'collocations' | 'confusions' | 'note';

const AUX_TABS: { id: AuxTab; label: string }[] = [
  { id: 'etymology', label: '词根词缀' },
  { id: 'derivations', label: '派生词族' },
  { id: 'collocations', label: '词组搭配' },
  { id: 'confusions', label: '形近辨析' },
  { id: 'note', label: '笔记' },
];

const STATUS_META: Record<WordStatus, { label: string; tone: string }> = {
  mastered: { label: '已掌握', tone: 'good' },
  learning: { label: '在学', tone: 'new' },
  leech: { label: '易忘', tone: 'again' },
  new: { label: '未学', tone: 'muted' },
};

export function ReviewView({ isDualPane }: ReviewViewProps) {
  const setRoute = useMoraUiStore((s) => s.setRoute);
  const showSyllables = useMoraUiStore((s) => s.syllableSplitEnabled);
  const showHotkeysModal = useMoraUiStore((s) => s.showHotkeysModal);

  const [idx, setIdx] = useState(0);
  const [usedHint, setUsedHint] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [activeTab, setActiveTab] = useState<AuxTab>('etymology');
  const [showScratchpad, setShowScratchpad] = useState(false);
  const [relatedOverrides, setRelatedOverrides] = useState<Record<string, WordStatus>>({});
  const [toast, setToast] = useState<string | null>(null);

  const current = SAMPLE_WORDS[idx % SAMPLE_WORDS.length] ?? DEFAULT_SAMPLE_WORD;

  const pushToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2400);
  }, []);

  const nextCard = useCallback(() => {
    setIdx((i) => (i + 1) % SAMPLE_WORDS.length);
    setUsedHint(false);
    setRevealed(false);
  }, []);

  const handleRate = useCallback(
    (rating: 'again' | 'hard' | 'good') => {
      const effective = rating === 'good' && usedHint ? 'hard' : rating;
      const label =
        effective === 'good'
          ? 'Good (认识)'
          : effective === 'hard'
            ? usedHint
              ? 'Hard (靠例句想起来了 · 自动防虚高降档)'
              : 'Hard (模糊)'
            : 'Again (忘记了)';
      pushToast(`「${current.word}」已按 FSRS ${label} 落盘`);
      if (!revealed) {
        setRevealed(true);
      } else {
        nextCard();
      }
    },
    [usedHint, current.word, revealed, nextCard, pushToast],
  );

  const toggleRelatedMastered = (relId: string, relWord: string, original: WordStatus) => {
    const cur = relatedOverrides[relId] ?? original;
    const next: WordStatus = cur === 'mastered' ? 'learning' : 'mastered';
    setRelatedOverrides((prev) => ({ ...prev, [relId]: next }));
    pushToast(next === 'mastered' ? `已原地标熟派生词「${relWord}」` : `已取消「${relWord}」标熟`);
  };

  const hotkeys = useMemo(
    () => ({
      onQ: () => speakWordSample(current.word, 'us'),
      onW: () => speakWordSample(current.word, 'uk'),
      onE: () => {
        if (!usedHint) {
          setUsedHint(true);
          speakWordSample(current.exampleEn, 'us');
        } else {
          speakWordSample(current.exampleEn, 'us');
        }
      },
      onD: () => {
        const curIndex = AUX_TABS.findIndex((t) => t.id === activeTab);
        const next = AUX_TABS[(curIndex + 1) % AUX_TABS.length];
        if (next) setActiveTab(next.id);
      },
      onEsc: () => setRoute('home'),
      onDigit: (digit: 1 | 2 | 3 | 4) => {
        if (digit === 1) handleRate('again');
        else if (digit === 2) handleRate('hard');
        else if (digit === 3 || digit === 4) handleRate('good');
      },
    }),
    [current, usedHint, activeTab, handleRate, setRoute],
  );

  useMoraHotkeys(hotkeys, showHotkeysModal);

  const auxPanel = (
    <section className="mora-card-surface mora-aux-card">
      <div className="mora-aux-tabs" role="tablist">
        {AUX_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={`mora-aux-tab ${activeTab === tab.id ? 'is-active' : ''}`}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="mora-aux-body">
        {activeTab === 'etymology' && (
          <div className="mora-etym-block">
            <div className="mora-etym-head">
              <span className="mora-mono-chip">{current.etymology.origin}</span>
              {current.etymology.source === 'agent' && (
                <span className="mora-source-badge">Agent</span>
              )}
            </div>
            <div className="mora-morpheme-row">
              {current.etymology.morphemes.map((m) => (
                <span key={m} className="mora-morpheme-chip">
                  {m}
                </span>
              ))}
            </div>
            <p className="mora-etym-chain">{current.etymology.chain}</p>
          </div>
        )}

        {activeTab === 'derivations' && (
          <div className="mora-rel-list">
            {current.derivations.map((item) => {
              const status = relatedOverrides[item.id] ?? item.status;
              const meta = STATUS_META[status];
              return (
                <div key={item.id} className="mora-rel-row">
                  <div className="mora-rel-main">
                    <span
                      className={`mora-status-dot mora-status-dot--${meta.tone}`}
                      title={meta.label}
                    />
                    <span className="mora-rel-word">{item.word}</span>
                    <span className="mora-rel-pos">{item.pos}</span>
                    <span className="mora-rel-zh">{item.zh}</span>
                  </div>
                  <div className="mora-rel-actions">
                    <span className="mora-rel-status-label">{meta.label}</span>
                    <button
                      type="button"
                      className={`mora-mini-btn ${status === 'mastered' ? 'is-done' : ''}`}
                      onClick={() => toggleRelatedMastered(item.id, item.word, item.status)}
                    >
                      {status === 'mastered' ? '已熟' : '标熟'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {activeTab === 'collocations' && (
          <div className="mora-colloc-list">
            {current.collocations.map((c) => (
              <div key={c.phrase} className="mora-colloc-row">
                <div className="mora-colloc-en">{c.phrase}</div>
                <div className="mora-colloc-zh">{c.zh}</div>
              </div>
            ))}
          </div>
        )}

        {activeTab === 'confusions' && (
          <div className="mora-colloc-list">
            {current.confusions.map((c) => (
              <div key={c.word} className="mora-confusion-row">
                <div className="mora-etym-head">
                  <strong>vs. {c.word}</strong>
                  {c.source === 'agent' && <span className="mora-source-badge">Agent</span>}
                </div>
                <p className="mora-confusion-text">{c.diff}</p>
              </div>
            ))}
          </div>
        )}

        {activeTab === 'note' && (
          <div className="mora-note-box">
            <p>{current.noteMd}</p>
            <div className="mora-note-foot">
              Markdown 笔记 · 与 Agent 物理隔离，同步至 Obsidian 归档
            </div>
          </div>
        )}
      </div>
    </section>
  );

  return (
    <div className="mora-study-shell">
      <header className="mora-study-topbar">
        <button type="button" className="mora-text-btn" onClick={() => setRoute('home')}>
          <ArrowLeft size={16} strokeWidth={1.75} />
          <span>返回</span>
        </button>

        <div className="mora-stage-indicator">
          <span className="mora-stage-label">
            Review · {current.overdueDays >= 2 ? '历史缓释池' : '新鲜到期池'} · S=
            {current.stabilityDays}d · R={Math.round(current.retrievability * 100)}%
          </span>
        </div>

        <div className="mora-study-top-actions">
          {isDualPane && (
            <button
              type="button"
              className={`mora-pill-btn ${showScratchpad ? 'is-active' : ''}`}
              onClick={() => setShowScratchpad((v) => !v)}
            >
              {showScratchpad ? '切回助记' : '手写草稿'}
            </button>
          )}
          <button type="button" className="mora-pill-btn" onClick={nextCard}>
            下一词
          </button>
        </div>
      </header>

      <div className={`mora-study-grid ${isDualPane ? 'is-dual' : ''}`}>
        <article className="mora-card-surface mora-study-card">
          <div className="mora-card-badges">
            <span className="mora-pill-subtle">
              {revealed ? '揭晓页 · 词族活态联动' : '裸词开场 · 支持例句脚手架'}
            </span>
            {current.overdueDays >= 2 && (
              <span className="mora-pill-subtle">
                黄金窗延迟红利 · 逾期 {current.overdueDays} 天
              </span>
            )}
          </div>

          <WordDisplay
            word={current.word}
            syllables={current.syllables}
            phoneticUs={current.phoneticUs}
            phoneticUk={current.phoneticUk}
            showSyllables={showSyllables}
          />

          {!revealed && !usedHint && (
            <button
              type="button"
              className="mora-scaffold-trigger"
              onClick={() => {
                setUsedHint(true);
                speakWordSample(current.exampleEn, 'us');
              }}
            >
              <Lightbulb size={15} strokeWidth={1.75} />
              <span>呼出单句英文例句脚手架（不直接剧透中文）</span>
              <kbd className="mora-kbd-inline">E</kbd>
            </button>
          )}

          {(usedHint || revealed) && (
            <div className="mora-example-card">
              <div className="mora-example-en-row">
                <p className="mora-example-en">{current.exampleEn}</p>
                <button
                  type="button"
                  className="mora-icon-pill"
                  onClick={() => speakWordSample(current.exampleEn, 'us')}
                  title="朗读例句 (E)"
                >
                  <Volume2 size={14} strokeWidth={1.75} />
                </button>
              </div>
              {revealed && <p className="mora-example-zh">{current.exampleZh}</p>}
              {usedHint && !revealed && (
                <div className="mora-hint-guard-note">
                  <Sparkles size={13} strokeWidth={1.75} />
                  <span>已借用语境脚手架 · 点选记起将自动按 Hard 落盘，守住 FSRS 诚实度</span>
                </div>
              )}
            </div>
          )}

          {revealed && (
            <div className="mora-defs-block">
              {current.defs.map((d) => (
                <div key={`${d.pos}-${d.zh}`} className="mora-def-row">
                  <span className="mora-def-pos">{d.pos}</span>
                  <span className="mora-def-zh">{d.zh}</span>
                </div>
              ))}
            </div>
          )}

          <div className="mora-review-actions">
            <button
              type="button"
              className="mora-btn mora-btn--soft-again"
              onClick={() => handleRate('again')}
            >
              <span>忘记了</span>
              <kbd className="mora-kbd-inline">1</kbd>
            </button>

            <button
              type="button"
              className="mora-btn mora-btn--soft-hard"
              onClick={() => handleRate('hard')}
            >
              <span>模糊</span>
              <kbd className="mora-kbd-inline">2</kbd>
            </button>

            <button
              type="button"
              className={`mora-btn ${usedHint ? 'mora-btn--hard-solid' : 'mora-btn--good'}`}
              onClick={() => handleRate('good')}
            >
              <Check size={16} strokeWidth={2} />
              <span>{usedHint ? '靠例句想起来了' : revealed ? '继续下一词' : '认识'}</span>
              <kbd className="mora-kbd-inline">3</kbd>
            </button>
          </div>

          {!revealed && (
            <button type="button" className="mora-reveal-link" onClick={() => setRevealed(true)}>
              <Eye size={14} strokeWidth={1.75} />
              <span>直接展开揭晓页与词族助记</span>
            </button>
          )}
        </article>

        {isDualPane ? (
          <div className="mora-study-side">
            {showScratchpad ? <InkScratchpad clearTrigger={current.id} /> : auxPanel}
          </div>
        ) : (
          revealed && <div className="mora-study-side">{auxPanel}</div>
        )}
      </div>

      {toast && <div className="mora-toast">{toast}</div>}
    </div>
  );
}
