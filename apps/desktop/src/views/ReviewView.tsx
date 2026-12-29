import { ArrowLeft, Lightbulb, MoreHorizontal, PenTool } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { FloatingScratchpad } from '../components/FloatingScratchpad.tsx';
import { AUX_TABS, type AuxTabId, WordAuxCard } from '../components/WordAuxCard.tsx';
import { WordDisplay } from '../components/WordDisplay.tsx';
import { DEFAULT_SAMPLE_WORD, SAMPLE_WORDS, type WordStatus } from '../data/sampleWords.ts';
import { speakWordSample, useMoraHotkeys } from '../hotkeys/useMoraHotkeys.ts';
import { useMoraUiStore } from '../theme/useMoraUiStore.ts';

interface ReviewViewProps {
  isCompact: boolean;
}

type ReviewDecision = 'again' | 'hard' | 'good';

export function ReviewView({ isCompact }: ReviewViewProps) {
  const accentMode = useMoraUiStore((s) => s.accentMode);
  const toggleAccentMode = useMoraUiStore((s) => s.toggleAccentMode);
  const showSyllablesOnReveal = useMoraUiStore((s) => s.showSyllablesOnReveal);
  const toggleSyllablesOnReveal = useMoraUiStore((s) => s.toggleSyllablesOnReveal);
  const setRoute = useMoraUiStore((s) => s.setRoute);
  const showHotkeysModal = useMoraUiStore((s) => s.showHotkeysModal);
  const setShowHotkeysModal = useMoraUiStore((s) => s.setShowHotkeysModal);
  const scratchpadOpen = useMoraUiStore((s) => s.scratchpadOpen);
  const toggleScratchpad = useMoraUiStore((s) => s.toggleScratchpad);
  const setScratchpadOpen = useMoraUiStore((s) => s.setScratchpadOpen);

  const [wordIndex, setWordIndex] = useState(0);
  const [hintOpened, setHintOpened] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [pendingDecision, setPendingDecision] = useState<ReviewDecision | null>(null);
  const [auxTab, setAuxTab] = useState<AuxTabId>('colloc');
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [notesById, setNotesById] = useState<Record<string, string>>({});
  const [derivationStatuses, setDerivationStatuses] = useState<Record<string, WordStatus>>({});

  const current = SAMPLE_WORDS[wordIndex] ?? DEFAULT_SAMPLE_WORD;
  const noteValue = notesById[current.id] ?? current.noteMd;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 1800);
  }, []);

  const handleChoose = useCallback(
    (choice: ReviewDecision) => {
      if (revealed) return;
      const effective: ReviewDecision = choice === 'good' && hintOpened ? 'hard' : choice;
      setPendingDecision(effective);
      setRevealed(true);
    },
    [revealed, hintOpened],
  );

  const handleAdvance = useCallback(() => {
    setWordIndex((prev) => (prev + 1) % SAMPLE_WORDS.length);
    setHintOpened(false);
    setRevealed(false);
    setPendingDecision(null);
    setAuxTab('colloc');
  }, []);

  const handleRegret = useCallback(() => {
    setPendingDecision('again');
    showToast('已改为「忘记了」，稍后再次复习');
  }, [showToast]);

  const cycleAuxTab = useCallback(() => {
    setAuxTab((prev) => {
      const idx = AUX_TABS.findIndex((t) => t.id === prev);
      const next = AUX_TABS[(idx + 1) % AUX_TABS.length];
      return next ? next.id : 'colloc';
    });
  }, []);

  const hotkeys = useMemo(
    () => ({
      onDigit: (digit: 1 | 2 | 3 | 4) => {
        if (revealed) return;
        if (digit === 1) handleChoose('again');
        else if (digit === 2) handleChoose('hard');
        else if (digit === 3) handleChoose('good');
      },
      onSpace: () => {
        if (revealed) handleAdvance();
      },
      onEnter: () => {
        if (revealed) handleAdvance();
      },
      onQ: () => speakWordSample(current.word, 'us'),
      onW: () => speakWordSample(current.word, 'uk'),
      onE: () => {
        if (!revealed) setHintOpened(true);
      },
      onD: () => {
        if (revealed) cycleAuxTab();
      },
      onS: toggleScratchpad,
      onEsc: () => {
        if (moreMenuOpen) {
          setMoreMenuOpen(false);
        } else if (scratchpadOpen) {
          setScratchpadOpen(false);
        } else {
          setRoute('home');
        }
      },
    }),
    [
      revealed,
      current.word,
      handleChoose,
      handleAdvance,
      cycleAuxTab,
      toggleScratchpad,
      moreMenuOpen,
      scratchpadOpen,
      setScratchpadOpen,
      setRoute,
    ],
  );

  useMoraHotkeys(hotkeys, showHotkeysModal);

  return (
    <div className="mora-study-page">
      <header className="mora-study-topbar">
        <div className="mora-study-topbar-left">
          <button
            type="button"
            className="mora-icon-btn"
            onClick={() => setRoute('home')}
            aria-label="返回首页"
          >
            <ArrowLeft size={18} strokeWidth={1.7} />
          </button>
          <span className="mora-study-progress">
            {wordIndex + 1} / {SAMPLE_WORDS.length}
          </span>
        </div>

        <div className="mora-study-topbar-right">
          {isCompact && (
            <button
              type="button"
              className={`mora-icon-btn ${scratchpadOpen ? 'is-active' : ''}`}
              onClick={toggleScratchpad}
              title="手写草稿"
              aria-label="手写草稿"
            >
              <PenTool size={16} strokeWidth={1.7} />
            </button>
          )}

          <div className="mora-more-wrap">
            <button
              type="button"
              className="mora-icon-btn"
              onClick={() => setMoreMenuOpen((v) => !v)}
              title="更多选项"
              aria-label="更多选项"
            >
              <MoreHorizontal size={18} strokeWidth={1.7} />
            </button>
            {moreMenuOpen && (
              <div className="mora-popover-menu is-right">
                <button
                  type="button"
                  className="mora-popover-item"
                  onClick={() => {
                    toggleSyllablesOnReveal();
                    setMoreMenuOpen(false);
                  }}
                >
                  <span>揭晓时拆分音节</span>
                  <span className="mora-popover-meta">{showSyllablesOnReveal ? '开' : '关'}</span>
                </button>
                <button
                  type="button"
                  className="mora-popover-item"
                  onClick={() => {
                    toggleAccentMode();
                    setMoreMenuOpen(false);
                  }}
                >
                  <span>默认发音</span>
                  <span className="mora-popover-meta">{accentMode === 'us' ? '美音' : '英音'}</span>
                </button>
                {!isCompact && (
                  <button
                    type="button"
                    className="mora-popover-item"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setShowHotkeysModal(true);
                    }}
                  >
                    <span>快捷键说明</span>
                    <span className="mora-popover-meta">?</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="mora-study-scroll">
        <div className={`mora-study-canvas ${revealed ? 'is-revealed' : 'is-front'}`}>
          <WordDisplay
            word={current.word}
            syllables={current.syllables}
            phoneticUs={current.phoneticUs}
            phoneticUk={current.phoneticUk}
            accentMode={accentMode}
            onToggleAccent={toggleAccentMode}
            showSyllables={revealed && showSyllablesOnReveal}
          />

          {!revealed && (
            <div className="mora-review-front-body">
              <div className="mora-skeleton-stack" aria-hidden="true">
                <div className="mora-skeleton-line is-long" />
                <div className="mora-skeleton-line is-short" />
              </div>

              {hintOpened ? (
                <div className="mora-surface-card mora-sentence-prompt-card">
                  <p className="mora-example-en">{current.exampleEn}</p>
                  <p className="mora-hint-note">看过例句，认识将记为模糊</p>
                </div>
              ) : (
                <button
                  type="button"
                  className="mora-hint-circle-btn"
                  onClick={() => setHintOpened(true)}
                >
                  <span className="mora-hint-circle-icon">
                    <Lightbulb size={16} strokeWidth={1.7} />
                  </span>
                  <span>提示一句例句</span>
                </button>
              )}
            </div>
          )}

          {revealed && (
            <WordAuxCard
              word={current}
              activeTab={auxTab}
              onTabChange={setAuxTab}
              noteValue={noteValue}
              onNoteChange={(val) => setNotesById((prev) => ({ ...prev, [current.id]: val }))}
              derivationStatuses={derivationStatuses}
              onToggleMasterDerivation={(relId) =>
                setDerivationStatuses((prev) => ({
                  ...prev,
                  [relId]: prev[relId] === 'mastered' ? 'learning' : 'mastered',
                }))
              }
              showMemoryInfo
            />
          )}
        </div>
      </div>

      <footer className="mora-study-bottom-bar">
        {!revealed ? (
          <div className="mora-bottom-actions is-three">
            <button type="button" className="mora-bar-action" onClick={() => handleChoose('again')}>
              <span>忘记了</span>
              <span className="mora-bar-accent is-again" aria-hidden="true" />
              {!isCompact && <span className="mora-bar-key">1</span>}
            </button>
            <button type="button" className="mora-bar-action" onClick={() => handleChoose('hard')}>
              <span>模糊</span>
              <span className="mora-bar-accent is-hard" aria-hidden="true" />
              {!isCompact && <span className="mora-bar-key">2</span>}
            </button>
            <button type="button" className="mora-bar-action" onClick={() => handleChoose('good')}>
              <span>{hintOpened ? '靠例句想起' : '认识'}</span>
              <span
                className={`mora-bar-accent ${hintOpened ? 'is-hard' : 'is-good'}`}
                aria-hidden="true"
              />
              {!isCompact && <span className="mora-bar-key">3</span>}
            </button>
          </div>
        ) : (
          <div
            className={`mora-bottom-actions ${pendingDecision === 'again' ? 'is-single' : 'is-two'}`}
          >
            <button type="button" className="mora-bar-action" onClick={handleAdvance}>
              <span>下一词</span>
              <span className="mora-bar-accent is-good" aria-hidden="true" />
            </button>
            {pendingDecision !== 'again' && (
              <button type="button" className="mora-bar-action" onClick={handleRegret}>
                <span>记错了</span>
                <span className="mora-bar-accent is-again" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </footer>

      <FloatingScratchpad
        open={scratchpadOpen}
        onToggle={toggleScratchpad}
        onClose={() => setScratchpadOpen(false)}
        clearTrigger={current.id}
        showFab={!isCompact}
      />

      {toast && <div className="mora-toast">{toast}</div>}
    </div>
  );
}
