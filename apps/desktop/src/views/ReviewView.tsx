import { REVIEW_RATING, type ReviewRating } from '@mora/core/fsrs';
import { getCurrentReviewEntry, isReviewSpoilerAllowed } from '@mora/core/machine';
import { ArrowLeft, Lightbulb, MoreHorizontal, PenTool, Volume2 } from 'lucide-react';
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

interface ReviewViewProps {
  isCompact: boolean;
}

export function ReviewView({ isCompact }: ReviewViewProps) {
  const accentMode = useMoraUiStore((s) => s.accentMode);
  const toggleAccentMode = useMoraUiStore((s) => s.toggleAccentMode);
  const showSyllablesOnReveal = useMoraUiStore((s) => s.showSyllablesOnReveal);
  const toggleSyllablesOnReveal = useMoraUiStore((s) => s.toggleSyllablesOnReveal);
  const soundEffectsEnabled = useMoraUiStore((s) => s.soundEffectsEnabled);
  const autoPlayAudio = useMoraUiStore((s) => s.autoPlayAudio);
  const extraNewCount = useMoraUiStore((s) => s.extraNewCount);
  const setRoute = useMoraUiStore((s) => s.setRoute);
  const showHotkeysModal = useMoraUiStore((s) => s.showHotkeysModal);
  const setShowHotkeysModal = useMoraUiStore((s) => s.setShowHotkeysModal);
  const scratchpadOpen = useMoraUiStore((s) => s.scratchpadOpen);
  const toggleScratchpad = useMoraUiStore((s) => s.toggleScratchpad);
  const setScratchpadOpen = useMoraUiStore((s) => s.setScratchpadOpen);

  const studyState = useMoraStudyStore();
  const {
    reviewSession,
    notesById,
    derivationStatuses,
    lastToast,
    dispatchReview,
    startReviewSession,
    setWordNote,
    toggleMasterDerivation,
    clearToast,
  } = studyState;

  const [auxTab, setAuxTab] = useState<AuxTabId>('colloc');
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [speakPulse, setSpeakPulse] = useState(0);

  const autoSpokeKeyRef = useRef<string | null>(null);
  const completeChimeRef = useRef(false);

  useEffect(() => {
    return () => {
      stopDesktopAudio();
    };
  }, []);

  useEffect(() => {
    if (!lastToast) return;
    const timer = window.setTimeout(() => clearToast(), 1800);
    return () => window.clearTimeout(timer);
  }, [lastToast, clearToast]);

  const currentEntry = getCurrentReviewEntry(reviewSession);
  const current = currentEntry
    ? findStudyWordById(studyState.wordsById, currentEntry.wordId)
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

  // Strict zero-spoiler gate backed by @mora/core/machine
  const revealed = isReviewSpoilerAllowed(reviewSession);
  const hintOpened = reviewSession.usedExampleHint;
  const pendingCommit = reviewSession.pendingCommit;
  const pendingRating = pendingCommit?.effectiveRating ?? null;
  const noteValue = notesById[current.id] ?? current.noteMd;
  const doneCount = reviewSession.committedWordIds.length + reviewSession.masteredWordIds.length;
  const cardKey = currentEntry ? `${currentEntry.wordId}-${doneCount}` : 'completed';

  // Auto-pronounce word on prompt entrance when enabled
  useEffect(() => {
    if (reviewSession.status !== 'active' || !currentEntry || revealed) return;
    if (!autoPlayAudio) return;
    if (autoSpokeKeyRef.current === cardKey) return;
    autoSpokeKeyRef.current = cardKey;
    setSpeakPulse((n) => n + 1);
    speakWordSample(current.word, accentMode, {
      targetType: 'word',
      targetId: current.numericId,
    });
  }, [
    reviewSession.status,
    currentEntry,
    revealed,
    autoPlayAudio,
    cardKey,
    current.word,
    current.numericId,
    accentMode,
  ]);

  // Calm completion chime
  useEffect(() => {
    const isCompleted = reviewSession.status === 'completed' || !currentEntry;
    if (isCompleted && !completeChimeRef.current) {
      completeChimeRef.current = true;
      playDesktopUiSound('complete', soundEffectsEnabled);
    } else if (!isCompleted) {
      completeChimeRef.current = false;
    }
  }, [reviewSession.status, currentEntry, soundEffectsEnabled]);

  const handleChoose = useCallback(
    (rating: ReviewRating) => {
      if (revealed || reviewSession.status !== 'active') return;
      if (rating === REVIEW_RATING.Again) {
        playDesktopUiSound('wrong', soundEffectsEnabled);
      } else if (rating === REVIEW_RATING.Hard || hintOpened) {
        playDesktopUiSound('soft', soundEffectsEnabled);
      } else {
        playDesktopUiSound('correct', soundEffectsEnabled);
      }
      dispatchReview({ type: 'RATE', rating, nowMs: Date.now() });
    },
    [revealed, reviewSession.status, soundEffectsEnabled, hintOpened, dispatchReview],
  );

  const handleAdvance = useCallback(() => {
    dispatchReview({ type: 'CONFIRM_NEXT', nowMs: Date.now() });
    setAuxTab('colloc');
  }, [dispatchReview]);

  const handleRegret = useCallback(() => {
    playDesktopUiSound('wrong', soundEffectsEnabled);
    dispatchReview({ type: 'OOPS_FORGOT', nowMs: Date.now() });
  }, [soundEffectsEnabled, dispatchReview]);

  const handleMasterWord = useCallback(() => {
    if (reviewSession.status !== 'active') return;
    playDesktopUiSound('correct', soundEffectsEnabled);
    dispatchReview({ type: 'MARK_MASTERED', nowMs: Date.now() });
    setAuxTab('colloc');
  }, [reviewSession.status, soundEffectsEnabled, dispatchReview]);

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
        if (revealed || reviewSession.status !== 'active') return;
        if (digit === 1) handleChoose(REVIEW_RATING.Again);
        else if (digit === 2) handleChoose(REVIEW_RATING.Hard);
        else if (digit === 3) handleChoose(REVIEW_RATING.Good);
      },
      onSpace: () => {
        if (reviewSession.status === 'active' && revealed) handleAdvance();
      },
      onEnter: () => {
        if (reviewSession.status === 'active' && revealed) handleAdvance();
      },
      onQ: () => {
        setSpeakPulse((n) => n + 1);
        speakWordSample(current.word, 'us', { targetType: 'word', targetId: current.numericId });
      },
      onW: () => {
        setSpeakPulse((n) => n + 1);
        speakWordSample(current.word, 'uk', { targetType: 'word', targetId: current.numericId });
      },
      onE: () => {
        if (reviewSession.status === 'active' && !revealed) {
          playDesktopUiSound('soft', soundEffectsEnabled);
          dispatchReview({ type: 'REQUEST_EXAMPLE_HINT' });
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
          stopDesktopAudio();
          setRoute('home');
        }
      },
    }),
    [
      revealed,
      reviewSession.status,
      current.word,
      current.numericId,
      soundEffectsEnabled,
      handleChoose,
      handleAdvance,
      dispatchReview,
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

  let ratingBadge: { tone: 'good' | 'hard' | 'again'; label: string } | null = null;
  if (revealed && pendingCommit) {
    if (pendingCommit.effectiveRating === REVIEW_RATING.Again) {
      ratingBadge = { tone: 'again', label: '忘记了 · 稍后重练' };
    } else if (pendingCommit.effectiveRating === REVIEW_RATING.Hard) {
      ratingBadge = {
        tone: 'hard',
        label: pendingCommit.downgradedByHint ? '靠例句想起 · 记为模糊' : '模糊 · 缩短复习间隔',
      };
    } else {
      ratingBadge = { tone: 'good', label: '认识' };
    }
  }

  if (reviewSession.status === 'completed' || !currentEntry) {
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
              {reviewSession.totalInitialCount} / {reviewSession.totalInitialCount}
            </span>
          </div>
        </header>

        <div className="mora-study-scroll">
          <div className="mora-study-canvas is-front mora-card-enter">
            <section className="mora-surface-card mora-sentence-prompt-card">
              <div className="mora-home-progress-label">本组复习已完成</div>
              <p className="mora-home-status">
                已完成 {reviewSession.committedWordIds.length} 个词的记忆更新。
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
                startReviewSession(extraNewCount);
                setAuxTab('colloc');
              }}
            >
              <span>继续复习</span>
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
            {Math.min(doneCount + 1, reviewSession.totalInitialCount)} /{' '}
            {reviewSession.totalInitialCount}
          </span>
        </div>

        <div className="mora-study-topbar-right">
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
        <div
          key={cardKey}
          className={`mora-study-canvas mora-card-enter ${revealed ? 'is-revealed' : 'is-front'}`}
        >
          <WordDisplay
            word={current.word}
            wordNumericId={current.numericId}
            syllables={current.syllables}
            phoneticUs={current.phoneticUs}
            phoneticUk={current.phoneticUk}
            accentMode={accentMode}
            onToggleAccent={toggleAccentMode}
            showSyllables={revealed && showSyllablesOnReveal}
            speakPulse={speakPulse}
          />

          {!revealed && (
            <div className="mora-review-front-body">
              <div className="mora-skeleton-stack" aria-hidden="true">
                <div className="mora-skeleton-line is-long" />
                <div className="mora-skeleton-line is-short" />
              </div>

              {hintOpened ? (
                <button
                  type="button"
                  className="mora-surface-card mora-sentence-prompt-card mora-sentence-prompt-btn mora-reveal-enter"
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
                  <p className="mora-hint-note">看过例句，认识将记为模糊</p>
                </button>
              ) : (
                <button
                  type="button"
                  className="mora-hint-circle-btn"
                  onClick={() => {
                    playDesktopUiSound('soft', soundEffectsEnabled);
                    dispatchReview({ type: 'REQUEST_EXAMPLE_HINT' });
                  }}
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
            <div className="mora-reveal-enter">
              {ratingBadge && (
                <div className="mora-choice-feedback">
                  <span className={`mora-feedback-tag is-${ratingBadge.tone}`}>
                    {ratingBadge.label}
                  </span>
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
                showMemoryInfo
              />
            </div>
          )}
        </div>
      </div>

      <footer className="mora-study-bottom-bar">
        {!revealed ? (
          <div className="mora-bottom-actions is-three">
            <button
              type="button"
              className="mora-bar-action"
              onClick={() => handleChoose(REVIEW_RATING.Again)}
            >
              <span>忘记了</span>
              <span className="mora-bar-accent is-again" aria-hidden="true" />
              {!isCompact && <span className="mora-bar-key">1</span>}
            </button>
            <button
              type="button"
              className="mora-bar-action"
              onClick={() => handleChoose(REVIEW_RATING.Hard)}
            >
              <span>模糊</span>
              <span className="mora-bar-accent is-hard" aria-hidden="true" />
              {!isCompact && <span className="mora-bar-key">2</span>}
            </button>
            <button
              type="button"
              className="mora-bar-action"
              onClick={() => handleChoose(REVIEW_RATING.Good)}
            >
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
            className={`mora-bottom-actions ${pendingRating === REVIEW_RATING.Again ? 'is-single' : 'is-two'}`}
          >
            <button type="button" className="mora-bar-action" onClick={handleAdvance}>
              <span>下一词</span>
              <span className="mora-bar-accent is-good" aria-hidden="true" />
            </button>
            {pendingRating !== REVIEW_RATING.Again && (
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
        clearTrigger={`${current.id}-${doneCount}`}
        showFab={!isCompact}
      />

      {lastToast && <div className="mora-toast">{lastToast}</div>}
    </div>
  );
}
