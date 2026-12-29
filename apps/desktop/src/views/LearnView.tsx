import { ArrowLeft, Headphones, Lightbulb, MoreHorizontal, PenTool } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { FloatingScratchpad } from '../components/FloatingScratchpad.tsx';
import { AUX_TABS, type AuxTabId, WordAuxCard } from '../components/WordAuxCard.tsx';
import { WordDisplay } from '../components/WordDisplay.tsx';
import { DEFAULT_SAMPLE_WORD, SAMPLE_WORDS, type WordStatus } from '../data/sampleWords.ts';
import { speakWordSample, useMoraHotkeys } from '../hotkeys/useMoraHotkeys.ts';
import { useMoraUiStore } from '../theme/useMoraUiStore.ts';

interface LearnViewProps {
  isCompact: boolean;
}

type LearnStage = 1 | 2 | 3;

export function LearnView({ isCompact }: LearnViewProps) {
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
  const [stage, setStage] = useState<LearnStage>(1);
  const [revealed, setRevealed] = useState(false);
  const [selectedOptionId, setSelectedOptionId] = useState<string | null>(null);
  const [lastOutcome, setLastOutcome] = useState<'pass' | 'miss' | null>(null);
  const [showZhHint, setShowZhHint] = useState(false);
  const [blindListening, setBlindListening] = useState(false);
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
    }, 2000);
  }, []);

  const resetForNextStep = useCallback((nextStage: LearnStage, nextWordIdx: number) => {
    setStage(nextStage);
    setWordIndex(nextWordIdx);
    setRevealed(false);
    setSelectedOptionId(null);
    setLastOutcome(null);
    setShowZhHint(false);
    setAuxTab('colloc');
  }, []);

  const handleContinue = useCallback(() => {
    if (lastOutcome === 'pass') {
      if (stage < 3) {
        resetForNextStep((stage + 1) as LearnStage, wordIndex);
      } else {
        showToast(`已学会「${current.word}」`);
        resetForNextStep(1, (wordIndex + 1) % SAMPLE_WORDS.length);
      }
      return;
    }
    resetForNextStep(1, wordIndex);
  }, [lastOutcome, stage, wordIndex, current.word, resetForNextStep, showToast]);

  const handlePickOption = useCallback(
    (optionId: string) => {
      if (revealed) return;
      setSelectedOptionId(optionId);
      setLastOutcome(optionId === current.correctOptionId ? 'pass' : 'miss');
      setRevealed(true);
    },
    [revealed, current.correctOptionId],
  );

  const handleShowAnswer = useCallback(() => {
    if (revealed) return;
    setSelectedOptionId(null);
    setLastOutcome('miss');
    setRevealed(true);
  }, [revealed]);

  const handleStageJudgment = useCallback((known: boolean) => {
    setLastOutcome(known ? 'pass' : 'miss');
    setRevealed(true);
  }, []);

  const handleMarkWrong = useCallback(() => {
    setLastOutcome('miss');
    showToast('已记为未掌握，稍后重练');
  }, [showToast]);

  const handleMasterWord = useCallback(() => {
    showToast(`已将「${current.word}」标为熟词`);
    resetForNextStep(1, (wordIndex + 1) % SAMPLE_WORDS.length);
  }, [current.word, wordIndex, resetForNextStep, showToast]);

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
        if (stage === 1 && !revealed) {
          const opt = current.distractors[digit - 1];
          if (opt) handlePickOption(opt.id);
          return;
        }
        if (stage >= 2 && !revealed) {
          if (digit === 1) handleStageJudgment(false);
          else if (digit === 3) handleStageJudgment(true);
        }
      },
      onSpace: () => {
        if (revealed) {
          handleContinue();
        } else if (stage === 1) {
          handleShowAnswer();
        }
      },
      onEnter: () => {
        if (revealed) {
          handleContinue();
        }
      },
      onQ: () => speakWordSample(current.word, 'us'),
      onW: () => speakWordSample(current.word, 'uk'),
      onE: () => {
        if (stage === 2 && !revealed) {
          setShowZhHint(true);
        }
      },
      onD: () => {
        if (revealed) cycleAuxTab();
      },
      onF: handleMasterWord,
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
      stage,
      revealed,
      current,
      handlePickOption,
      handleStageJudgment,
      handleContinue,
      handleShowAnswer,
      cycleAuxTab,
      handleMasterWord,
      toggleScratchpad,
      moreMenuOpen,
      scratchpadOpen,
      setScratchpadOpen,
      setRoute,
    ],
  );

  useMoraHotkeys(hotkeys, showHotkeysModal);

  const stageDotsFilled = revealed && lastOutcome === 'pass' ? stage : stage - 1;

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
          <button
            type="button"
            className={`mora-icon-btn ${blindListening ? 'is-active' : ''}`}
            onClick={() => setBlindListening((v) => !v)}
            title="听音辨义"
            aria-label="听音辨义"
          >
            <Headphones size={16} strokeWidth={1.7} />
          </button>

          <button
            type="button"
            className="mora-text-tool-btn"
            onClick={handleMasterWord}
            title="标为熟词"
          >
            熟
          </button>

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
            blindListening={blindListening && !revealed}
            stageProgress={stageDotsFilled}
          />

          {!revealed && stage === 1 && (
            <div className="mora-choice-list">
              {current.distractors.map((opt, idx) => (
                <button
                  key={opt.id}
                  type="button"
                  className="mora-choice-item"
                  onClick={() => handlePickOption(opt.id)}
                >
                  <span className="mora-choice-pos">{opt.pos}</span>
                  <span className="mora-choice-zh">{opt.zh}</span>
                  {!isCompact && <span className="mora-key-hint">{idx + 1}</span>}
                </button>
              ))}
            </div>
          )}

          {!revealed && stage === 2 && (
            <div className="mora-context-prompt">
              <div className="mora-surface-card mora-sentence-prompt-card">
                <p className="mora-example-en">{current.exampleEn}</p>
                {showZhHint && <p className="mora-example-zh">{current.exampleZh}</p>}
              </div>

              {!showZhHint && (
                <button
                  type="button"
                  className="mora-hint-circle-btn"
                  onClick={() => setShowZhHint(true)}
                >
                  <span className="mora-hint-circle-icon">
                    <Lightbulb size={16} strokeWidth={1.7} />
                  </span>
                  <span>提示一下</span>
                </button>
              )}
            </div>
          )}

          {!revealed && stage === 3 && (
            <div className="mora-bare-placeholder">
              <div className="mora-skeleton-line is-long" aria-hidden="true" />
              <div className="mora-skeleton-line is-short" aria-hidden="true" />
              <p className="mora-bare-hint">最后一遍，直接回想词义</p>
            </div>
          )}

          {revealed && (
            <>
              {stage === 1 && selectedOptionId && (
                <div className="mora-choice-feedback">
                  {selectedOptionId === current.correctOptionId ? (
                    <span className="mora-feedback-tag is-good">选择正确</span>
                  ) : (
                    <span className="mora-feedback-tag is-again">
                      已选：{current.distractors.find((d) => d.id === selectedOptionId)?.zh}
                    </span>
                  )}
                </div>
              )}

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
              />
            </>
          )}
        </div>
      </div>

      <footer className="mora-study-bottom-bar">
        {!revealed && stage === 1 && (
          <div className="mora-bottom-actions is-single">
            <button type="button" className="mora-bar-action" onClick={handleShowAnswer}>
              <span>看答案</span>
              <span className="mora-bar-accent is-again" aria-hidden="true" />
            </button>
          </div>
        )}

        {!revealed && stage >= 2 && (
          <div className="mora-bottom-actions is-two">
            <button
              type="button"
              className="mora-bar-action"
              onClick={() => handleStageJudgment(false)}
            >
              <span>不认识</span>
              <span className="mora-bar-accent is-again" aria-hidden="true" />
              {!isCompact && <span className="mora-bar-key">1</span>}
            </button>
            <button
              type="button"
              className="mora-bar-action"
              onClick={() => handleStageJudgment(true)}
            >
              <span>认识</span>
              <span className="mora-bar-accent is-good" aria-hidden="true" />
              {!isCompact && <span className="mora-bar-key">3</span>}
            </button>
          </div>
        )}

        {revealed && (
          <div className={`mora-bottom-actions ${lastOutcome === 'pass' ? 'is-two' : 'is-single'}`}>
            <button type="button" className="mora-bar-action" onClick={handleContinue}>
              <span>下一词</span>
              <span className="mora-bar-accent is-good" aria-hidden="true" />
            </button>
            {lastOutcome === 'pass' && (
              <button type="button" className="mora-bar-action" onClick={handleMarkWrong}>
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
        clearTrigger={`${current.id}-${stage}`}
        showFab={!isCompact}
      />

      {toast && <div className="mora-toast">{toast}</div>}
    </div>
  );
}
