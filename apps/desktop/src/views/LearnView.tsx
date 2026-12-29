import { getCurrentLearnWord } from '@mora/core/machine';
import { ArrowLeft, Headphones, Lightbulb, MoreHorizontal, PenTool, Volume2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { FloatingScratchpad } from '../components/FloatingScratchpad.tsx';
import { AUX_TABS, type AuxTabId, WordAuxCard } from '../components/WordAuxCard.tsx';
import { WordDisplay } from '../components/WordDisplay.tsx';
import {
  findStudyWordById,
  getLiveCardMemoryStats,
  useMoraStudyStore,
} from '../engine/useMoraStudyStore.ts';
import { speakWordSample, useMoraHotkeys } from '../hotkeys/useMoraHotkeys.ts';
import { useMoraUiStore } from '../theme/useMoraUiStore.ts';

interface LearnViewProps {
  isCompact: boolean;
}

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

  const studyState = useMoraStudyStore();
  const {
    learnSession,
    notesById,
    derivationStatuses,
    lastToast,
    dispatchLearn,
    startLearnSession,
    setWordNote,
    toggleMasterDerivation,
    clearToast,
  } = studyState;

  const [blindListening, setBlindListening] = useState(false);
  const [auxTab, setAuxTab] = useState<AuxTabId>('colloc');
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  useEffect(() => {
    if (!lastToast) return;
    const timer = window.setTimeout(() => clearToast(), 2000);
    return () => window.clearTimeout(timer);
  }, [lastToast, clearToast]);

  const currentItem = getCurrentLearnWord(learnSession);
  const current = currentItem
    ? findStudyWordById(studyState.wordsById, currentItem.wordId)
    : findStudyWordById(studyState.wordsById, 'b:1042');
  const liveStats = getLiveCardMemoryStats(studyState, current);
  const liveWord = useMemo(
    () => ({
      ...current,
      stabilityDays: liveStats.stabilityDays,
      retrievability: liveStats.retrievability,
      nextIntervalDays: liveStats.nextIntervalDays,
    }),
    [current, liveStats.stabilityDays, liveStats.retrievability, liveStats.nextIntervalDays],
  );

  const stage = currentItem?.stage ?? 1;
  const revealed = learnSession.phase === 'revealed';
  const showZhHint = learnSession.currentZhHintVisible;
  const selectedOptionId = learnSession.selectedChoiceId;
  const lastOutcome =
    learnSession.pendingOutcome === 'advance'
      ? 'pass'
      : learnSession.pendingOutcome === 'fail'
        ? 'miss'
        : null;
  const noteValue = notesById[current.id] ?? current.noteMd;
  const completedInGroup = learnSession.graduatedCount + learnSession.masteredCount;

  // Map @mora/core shuffled choices back to POS metadata for Stage 1 display
  const stageChoices = useMemo(() => {
    if (!currentItem) return [];
    return currentItem.shuffledChoices.map((c) => {
      const orig = current.distractors.find((d) => d.id === c.id);
      return {
        id: c.id,
        pos: orig?.pos ?? current.primaryPos,
        zh: c.label,
        isCorrect: c.isCorrect,
      };
    });
  }, [currentItem, current]);

  const handleContinue = useCallback(() => {
    dispatchLearn({ type: 'NEXT' });
    setAuxTab('colloc');
  }, [dispatchLearn]);

  const handlePickOption = useCallback(
    (optionId: string) => {
      if (revealed) return;
      dispatchLearn({ type: 'SELECT_CHOICE', choiceId: optionId });
    },
    [revealed, dispatchLearn],
  );

  const handleShowAnswer = useCallback(() => {
    if (revealed) return;
    dispatchLearn({ type: 'PEEK_ANSWER' });
  }, [revealed, dispatchLearn]);

  const handleStageJudgment = useCallback(
    (known: boolean) => {
      if (revealed) return;
      dispatchLearn({ type: known ? 'MARK_KNOWN' : 'MARK_UNKNOWN' });
    },
    [revealed, dispatchLearn],
  );

  const handleMarkWrong = useCallback(() => {
    dispatchLearn({ type: 'OOPS_FORGOT' });
  }, [dispatchLearn]);

  const handleMasterWord = useCallback(() => {
    dispatchLearn({ type: 'MARK_MASTERED' });
    setAuxTab('colloc');
  }, [dispatchLearn]);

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
        if (learnSession.status !== 'active') return;
        if (stage === 1 && !revealed) {
          const opt = stageChoices[digit - 1];
          if (opt) handlePickOption(opt.id);
          return;
        }
        if (stage >= 2 && !revealed) {
          if (digit === 1) handleStageJudgment(false);
          else if (digit === 3) handleStageJudgment(true);
        }
      },
      onSpace: () => {
        if (learnSession.status !== 'active') return;
        if (revealed) {
          handleContinue();
        } else if (stage === 1) {
          handleShowAnswer();
        }
      },
      onEnter: () => {
        if (learnSession.status === 'active' && revealed) {
          handleContinue();
        }
      },
      onQ: () =>
        speakWordSample(current.word, 'us', { targetType: 'word', targetId: current.numericId }),
      onW: () =>
        speakWordSample(current.word, 'uk', { targetType: 'word', targetId: current.numericId }),
      onE: () => {
        if (learnSession.status === 'active' && stage === 2 && !revealed) {
          dispatchLearn({ type: 'SHOW_ZH_HINT' });
        }
      },
      onD: () => {
        if (revealed) cycleAuxTab();
      },
      onF: () => {
        if (learnSession.status === 'active') handleMasterWord();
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
      learnSession.status,
      stage,
      revealed,
      stageChoices,
      current.word,
      current.numericId,
      handlePickOption,
      handleStageJudgment,
      handleContinue,
      handleShowAnswer,
      dispatchLearn,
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

  if (learnSession.status === 'summary' || !currentItem) {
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
              {learnSession.totalCount} / {learnSession.totalCount}
            </span>
          </div>
        </header>

        <div className="mora-study-scroll">
          <div className="mora-study-canvas is-front">
            <section className="mora-surface-card mora-sentence-prompt-card">
              <div className="mora-home-progress-label">本组新学已完成</div>
              <p className="mora-home-status">
                学会 {learnSession.graduatedCount} 个，标熟 {learnSession.masteredCount} 个。
              </p>
            </section>
          </div>
        </div>

        <footer className="mora-study-bottom-bar">
          <div className="mora-bottom-actions is-two">
            <button type="button" className="mora-bar-action" onClick={() => setRoute('home')}>
              <span>返回首页</span>
              <span className="mora-bar-accent is-hard" aria-hidden="true" />
            </button>
            <button
              type="button"
              className="mora-bar-action"
              onClick={() => {
                startLearnSession();
                setAuxTab('colloc');
              }}
            >
              <span>再学一组</span>
              <span className="mora-bar-accent is-good" aria-hidden="true" />
            </button>
          </div>
        </footer>
      </div>
    );
  }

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
            {Math.min(completedInGroup + 1, learnSession.totalCount)} / {learnSession.totalCount}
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
                {learnSession.lastMasteredUndo && (
                  <button
                    type="button"
                    className="mora-popover-item"
                    onClick={() => {
                      dispatchLearn({ type: 'UNDO_MASTERED' });
                      setMoreMenuOpen(false);
                    }}
                  >
                    <span>撤销上次标熟</span>
                  </button>
                )}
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
            wordNumericId={current.numericId}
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
              {stageChoices.map((opt, idx) => (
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
              <button
                type="button"
                className="mora-surface-card mora-sentence-prompt-card mora-sentence-prompt-btn"
                onClick={() =>
                  speakWordSample(current.exampleEn, 'us', {
                    targetType: 'example',
                    targetId: current.exampleId ?? null,
                  })
                }
                title="点击朗读例句"
              >
                <p className="mora-example-en">
                  {current.exampleEn}
                  <Volume2
                    size={14}
                    strokeWidth={1.65}
                    className="mora-example-speak-icon"
                    aria-hidden="true"
                  />
                </p>
                {showZhHint && <p className="mora-example-zh">{current.exampleZh}</p>}
              </button>

              {!showZhHint && (
                <button
                  type="button"
                  className="mora-hint-circle-btn"
                  onClick={() => dispatchLearn({ type: 'SHOW_ZH_HINT' })}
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
                  {stageChoices.find((d) => d.id === selectedOptionId)?.isCorrect ? (
                    <span className="mora-feedback-tag is-good">选择正确</span>
                  ) : (
                    <span className="mora-feedback-tag is-again">
                      已选：{stageChoices.find((d) => d.id === selectedOptionId)?.zh}
                    </span>
                  )}
                </div>
              )}

              <WordAuxCard
                word={liveWord}
                activeTab={auxTab}
                onTabChange={setAuxTab}
                noteValue={noteValue}
                onNoteChange={(val) => setWordNote(current.id, val)}
                derivationStatuses={derivationStatuses}
                onToggleMasterDerivation={toggleMasterDerivation}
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
        clearTrigger={`${current.id}-${stage}-${currentItem.attempts}`}
        showFab={!isCompact}
      />

      {lastToast && <div className="mora-toast">{lastToast}</div>}
    </div>
  );
}
