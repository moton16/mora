import { getCurrentLearnWord } from '@mora/core/machine';
import {
  ArrowLeft,
  Headphones,
  Lightbulb,
  MoreHorizontal,
  PenTool,
  Star,
  Volume2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FloatingScratchpad } from '../components/FloatingScratchpad.tsx';
import { AUX_TABS, type AuxTabId, WordAuxCard } from '../components/WordAuxCard.tsx';
import { WordDisplay } from '../components/WordDisplay.tsx';
import {
  findStudyWordById,
  getLiveCardMemoryStats,
  useMoraStudyStore,
} from '../engine/useMoraStudyStore.ts';
import { speakWordSample, useMoraHotkeys } from '../hotkeys/useMoraHotkeys.ts';
import { stopDesktopAudio } from '../platform/audioPlayer.ts';
import { playDesktopUiSound } from '../platform/uiFeedback.ts';
import { useMoraUiStore } from '../theme/useMoraUiStore.ts';

interface LearnViewProps {
  isCompact: boolean;
}

export function LearnView({ isCompact }: LearnViewProps) {
  const accentMode = useMoraUiStore((s) => s.accentMode);
  const toggleAccentMode = useMoraUiStore((s) => s.toggleAccentMode);
  const showSyllablesOnReveal = useMoraUiStore((s) => s.showSyllablesOnReveal);
  const toggleSyllablesOnReveal = useMoraUiStore((s) => s.toggleSyllablesOnReveal);
  const soundEffectsEnabled = useMoraUiStore((s) => s.soundEffectsEnabled);
  const autoPlayAudio = useMoraUiStore((s) => s.autoPlayAudio);
  const reducedMotion = useMoraUiStore((s) => s.reducedMotion);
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
    noteSaveStateById,
    derivationStatuses,
    lastToast,
    dispatchLearn,
    startLearnSession,
    toggleStarWord,
    setWordNote,
    flushWordNote,
    adoptAgentNote,
    toggleMasterDerivation,
    clearToast,
  } = studyState;

  const [blindListening, setBlindListening] = useState(false);
  const [auxTab, setAuxTab] = useState<AuxTabId>('colloc');
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [pendingChoiceId, setPendingChoiceId] = useState<string | null>(null);
  const [speakPulse, setSpeakPulse] = useState(0);

  const choiceTimerRef = useRef<number | null>(null);
  const autoSpokeKeyRef = useRef<string | null>(null);
  const summaryChimeRef = useRef(false);

  const clearPendingChoiceTimer = useCallback(() => {
    if (choiceTimerRef.current !== null) {
      window.clearTimeout(choiceTimerRef.current);
      choiceTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearPendingChoiceTimer();
      void flushWordNote();
      stopDesktopAudio();
    };
  }, [clearPendingChoiceTimer, flushWordNote]);

  useEffect(() => {
    if (!lastToast) return;
    const timer = window.setTimeout(() => clearToast(), 2000);
    return () => window.clearTimeout(timer);
  }, [lastToast, clearToast]);

  const currentItem = getCurrentLearnWord(learnSession);
  const current = currentItem ? findStudyWordById(studyState.wordsById, currentItem.wordId) : null;
  const fallbackWord = current ?? studyState.words[0] ?? null;
  const liveStats = fallbackWord ? getLiveCardMemoryStats(studyState, fallbackWord) : null;
  const liveWord = useMemo(
    () =>
      fallbackWord && liveStats
        ? {
            ...fallbackWord,
            stabilityDays: liveStats.stabilityDays,
            retrievability: liveStats.retrievability,
            nextIntervalDays: liveStats.nextIntervalDays,
          }
        : null,
    [fallbackWord, liveStats],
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
  const noteValue = fallbackWord ? (notesById[fallbackWord.id] ?? fallbackWord.noteMd) : '';
  const completedInGroup = learnSession.graduatedCount + learnSession.masteredCount;
  const cardKey = currentItem
    ? `${currentItem.wordId}-${currentItem.stage}-${currentItem.attempts}`
    : 'summary';
  const isStarred = fallbackWord
    ? Boolean(studyState.cardsById[fallbackWord.id]?.is_starred)
    : false;

  useEffect(() => {
    if (!cardKey) return;
    clearPendingChoiceTimer();
    setPendingChoiceId(null);
  }, [cardKey, clearPendingChoiceTimer]);

  // Auto-pronounce new prompt card when enabled
  useEffect(() => {
    if (learnSession.status !== 'active' || !currentItem || !current || revealed) return;
    if (!autoPlayAudio) return;
    if (autoSpokeKeyRef.current === cardKey) return;
    autoSpokeKeyRef.current = cardKey;
    setSpeakPulse((n) => n + 1);
    speakWordSample(current.word, accentMode, {
      targetType: 'word',
      targetId: current.numericId,
    });
  }, [learnSession.status, currentItem, current, revealed, autoPlayAudio, cardKey, accentMode]);

  // Calm completion chime
  useEffect(() => {
    const isSummary = learnSession.status === 'summary' || !currentItem;
    if (isSummary && !summaryChimeRef.current) {
      summaryChimeRef.current = true;
      playDesktopUiSound('complete', soundEffectsEnabled);
    } else if (!isSummary) {
      summaryChimeRef.current = false;
    }
  }, [learnSession.status, currentItem, soundEffectsEnabled]);

  // Map @mora/core shuffled choices back to POS metadata for Stage 1 display
  const stageChoices = useMemo(() => {
    if (!currentItem || !current) return [];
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

  const flushPendingChoice = useCallback(() => {
    if (pendingChoiceId === null) return false;
    clearPendingChoiceTimer();
    const committed = pendingChoiceId;
    setPendingChoiceId(null);
    dispatchLearn({ type: 'SELECT_CHOICE', choiceId: committed });
    return true;
  }, [pendingChoiceId, clearPendingChoiceTimer, dispatchLearn]);

  const handleContinue = useCallback(() => {
    if (current) void flushWordNote(current.id);
    dispatchLearn({ type: 'NEXT' });
    setAuxTab('colloc');
  }, [current, flushWordNote, dispatchLearn]);

  const handlePickOption = useCallback(
    (optionId: string) => {
      if (revealed) return;
      if (flushPendingChoice()) return;

      const opt = stageChoices.find((c) => c.id === optionId);
      const isCorrect = Boolean(opt?.isCorrect);
      playDesktopUiSound(isCorrect ? 'correct' : 'wrong', soundEffectsEnabled);

      if (reducedMotion) {
        dispatchLearn({ type: 'SELECT_CHOICE', choiceId: optionId });
        return;
      }

      setPendingChoiceId(optionId);
      choiceTimerRef.current = window.setTimeout(
        () => {
          choiceTimerRef.current = null;
          setPendingChoiceId(null);
          dispatchLearn({ type: 'SELECT_CHOICE', choiceId: optionId });
        },
        isCorrect ? 170 : 260,
      );
    },
    [revealed, flushPendingChoice, stageChoices, soundEffectsEnabled, reducedMotion, dispatchLearn],
  );

  const handleShowAnswer = useCallback(() => {
    if (revealed) return;
    clearPendingChoiceTimer();
    setPendingChoiceId(null);
    playDesktopUiSound('soft', soundEffectsEnabled);
    dispatchLearn({ type: 'PEEK_ANSWER' });
  }, [revealed, clearPendingChoiceTimer, soundEffectsEnabled, dispatchLearn]);

  const handleStageJudgment = useCallback(
    (known: boolean) => {
      if (revealed) return;
      playDesktopUiSound(known ? 'correct' : 'wrong', soundEffectsEnabled);
      dispatchLearn({ type: known ? 'MARK_KNOWN' : 'MARK_UNKNOWN' });
    },
    [revealed, soundEffectsEnabled, dispatchLearn],
  );

  const handleMarkWrong = useCallback(() => {
    playDesktopUiSound('wrong', soundEffectsEnabled);
    dispatchLearn({ type: 'OOPS_FORGOT' });
  }, [soundEffectsEnabled, dispatchLearn]);

  const handleMasterWord = useCallback(() => {
    clearPendingChoiceTimer();
    setPendingChoiceId(null);
    playDesktopUiSound('correct', soundEffectsEnabled);
    dispatchLearn({ type: 'MARK_MASTERED' });
    setAuxTab('colloc');
  }, [clearPendingChoiceTimer, soundEffectsEnabled, dispatchLearn]);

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
          return;
        }
        if (revealed) {
          if (digit === 1 && lastOutcome === 'pass') handleMarkWrong();
          else if (digit === 3) handleContinue();
        }
      },
      onSpace: () => {
        if (learnSession.status !== 'active') return;
        if (flushPendingChoice()) return;
        if (revealed) {
          handleContinue();
        } else if (stage === 1) {
          handleShowAnswer();
        }
      },
      onEnter: () => {
        if (learnSession.status !== 'active') return;
        if (flushPendingChoice()) return;
        if (revealed) {
          handleContinue();
        }
      },
      onQ: () => {
        if (!current) return;
        setSpeakPulse((n) => n + 1);
        speakWordSample(current.word, 'us', { targetType: 'word', targetId: current.numericId });
      },
      onW: () => {
        if (!current) return;
        setSpeakPulse((n) => n + 1);
        speakWordSample(current.word, 'uk', { targetType: 'word', targetId: current.numericId });
      },
      onE: () => {
        if (learnSession.status === 'active' && stage === 2 && !revealed) {
          playDesktopUiSound('soft', soundEffectsEnabled);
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
          void flushWordNote();
          stopDesktopAudio();
          setRoute('home');
        }
      },
    }),
    [
      learnSession.status,
      stage,
      revealed,
      lastOutcome,
      stageChoices,
      current,
      soundEffectsEnabled,
      flushPendingChoice,
      flushWordNote,
      handlePickOption,
      handleStageJudgment,
      handleMarkWrong,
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

  // Build concise semantic outcome pill for reveal view across all 3 stages
  let outcomeBadge: { tone: 'good' | 'hard' | 'again'; label: string } | null = null;
  if (revealed) {
    if (stage === 1) {
      if (selectedOptionId) {
        const picked = stageChoices.find((d) => d.id === selectedOptionId);
        if (picked?.isCorrect && lastOutcome === 'pass') {
          outcomeBadge = { tone: 'good', label: '选对了' };
        } else if (picked && !picked.isCorrect) {
          outcomeBadge = { tone: 'again', label: `答错了 · 已选「${picked.zh}」，稍后重练` };
        } else {
          outcomeBadge = { tone: 'again', label: '已改为未掌握 · 稍后重练' };
        }
      } else {
        outcomeBadge = { tone: 'hard', label: '已查看答案 · 稍后重练' };
      }
    } else if (lastOutcome === 'pass') {
      outcomeBadge = {
        tone: 'good',
        label: stage === 3 ? '已记住 · 即将加入复习' : '已记住 · 下轮巩固',
      };
    } else {
      outcomeBadge = { tone: 'again', label: '暂不熟悉 · 稍后重练' };
    }
  }

  if (learnSession.status === 'summary' || !currentItem || !current || !liveWord) {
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
          <div className="mora-study-canvas is-front mora-card-enter">
            <section className="mora-surface-card mora-sentence-prompt-card">
              <div className="mora-home-progress-label">
                {learnSession.totalCount === 0 ? '暂无新词可学' : '本组新学已完成'}
              </div>
              <p className="mora-home-status">
                {learnSession.totalCount === 0
                  ? '当前词书已无未学词条，可切换词书或在内容页管理词本。'
                  : `学会 ${learnSession.graduatedCount} 个，标熟 ${learnSession.masteredCount} 个。`}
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
                autoSpokeKeyRef.current = null;
                void startLearnSession();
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
            onClick={() => {
              stopDesktopAudio();
              setRoute('home');
            }}
            aria-label="返回首页"
          >
            <ArrowLeft size={18} strokeWidth={1.7} />
          </button>
          <span className="mora-study-progress">
            {Math.min(completedInGroup + 1, learnSession.totalCount)} / {learnSession.totalCount}
          </span>
        </div>

        <div className="mora-study-topbar-right">
          {revealed && (
            <button
              type="button"
              className="mora-icon-btn"
              onClick={() => {
                setSpeakPulse((n) => n + 1);
                speakWordSample(current.word, accentMode, {
                  targetType: 'word',
                  targetId: current.numericId,
                });
              }}
              title="重听发音"
              aria-label="重听发音"
            >
              <Volume2 size={16} strokeWidth={1.7} />
            </button>
          )}

          <button
            type="button"
            className={`mora-icon-btn ${isStarred ? 'is-active' : ''}`}
            onClick={() => toggleStarWord(current.id)}
            title={isStarred ? '移出生词本' : '收藏到生词本'}
            aria-label={isStarred ? '移出生词本' : '收藏到生词本'}
          >
            <Star size={16} strokeWidth={1.7} className={isStarred ? 'mora-star-filled' : ''} />
          </button>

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
        <div
          key={cardKey}
          className={`mora-study-canvas mora-card-enter ${revealed ? 'is-revealed' : 'is-front'}`}
        >
          <WordDisplay
            word={current.word}
            wordNumericId={current.numericId}
            entryType={current.entryType}
            freqStars={current.freqStars}
            syllables={current.syllables}
            phoneticUs={current.phoneticUs}
            phoneticUk={current.phoneticUk}
            accentMode={accentMode}
            onToggleAccent={toggleAccentMode}
            showSyllables={revealed && showSyllablesOnReveal}
            blindListening={blindListening && !revealed}
            stageProgress={stageDotsFilled}
            speakPulse={speakPulse}
          />

          {!revealed && stage === 1 && (
            <div className="mora-choice-list">
              {stageChoices.map((opt, idx) => {
                let stateClass = '';
                if (pendingChoiceId !== null) {
                  if (opt.isCorrect) stateClass = 'is-correct';
                  else if (opt.id === pendingChoiceId) stateClass = 'is-wrong';
                  else stateClass = 'is-dim';
                }
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`mora-choice-item ${stateClass}`}
                    onClick={() => handlePickOption(opt.id)}
                  >
                    <span className="mora-choice-pos">{opt.pos}</span>
                    <span className="mora-choice-zh">{opt.zh}</span>
                    {!isCompact && <span className="mora-key-hint">{idx + 1}</span>}
                  </button>
                );
              })}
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
                  onClick={() => {
                    playDesktopUiSound('soft', soundEffectsEnabled);
                    dispatchLearn({ type: 'SHOW_ZH_HINT' });
                  }}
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
            <div className="mora-reveal-enter">
              {outcomeBadge && (
                <div className="mora-choice-feedback">
                  <span className={`mora-feedback-tag is-${outcomeBadge.tone}`}>
                    {outcomeBadge.label}
                  </span>
                </div>
              )}

              <WordAuxCard
                word={liveWord}
                activeTab={auxTab}
                onTabChange={setAuxTab}
                noteValue={noteValue}
                onNoteChange={(val) => setWordNote(current.id, val)}
                noteSaveState={noteSaveStateById[current.id]}
                onNoteBlur={() => void flushWordNote(current.id)}
                onAdoptAgentNote={(md) => adoptAgentNote(current.id, md)}
                derivationStatuses={derivationStatuses}
                onToggleMasterDerivation={toggleMasterDerivation}
              />
            </div>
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
            {lastOutcome === 'pass' && (
              <button type="button" className="mora-bar-action" onClick={handleMarkWrong}>
                <span>记错了</span>
                <span className="mora-bar-accent is-again" aria-hidden="true" />
                {!isCompact && <span className="mora-bar-key">1</span>}
              </button>
            )}
            <button type="button" className="mora-bar-action" onClick={handleContinue}>
              <span>下一词</span>
              <span className="mora-bar-accent is-good" aria-hidden="true" />
              {!isCompact && <span className="mora-bar-key">3</span>}
            </button>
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
