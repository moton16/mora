import {
  createDictationSession,
  diffSpelling,
  getCurrentDictationEntry,
  getDictationSummary,
  reduceDictationSession,
} from '@mora/core/machine';
import {
  ArrowLeft,
  Check,
  Eraser,
  Eye,
  EyeOff,
  Keyboard,
  PenTool,
  RotateCcw,
  Volume2,
  X,
} from 'lucide-react';
import { type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PreviewWordCard } from '../data/sampleWords.ts';
import { useMoraStudyStore } from '../engine/useMoraStudyStore.ts';
import { speakWordSample, useMoraHotkeys } from '../hotkeys/useMoraHotkeys.ts';
import { stopDesktopAudio } from '../platform/audioPlayer.ts';
import { playDesktopUiSound } from '../platform/uiFeedback.ts';
import { useMoraUiStore } from '../theme/useMoraUiStore.ts';

interface DictationViewProps {
  isCompact: boolean;
}

const DICTATION_GROUP_SIZE = 8;

function pickDictationCohort(
  words: readonly PreviewWordCard[],
  cardsById: ReturnType<typeof useMoraStudyStore.getState>['cardsById'],
  batchIndex: number,
): PreviewWordCard[] {
  const active = words.filter((w) => cardsById[w.id]?.is_mastered !== 1);
  const pool = active.length > 0 ? active : words;
  if (pool.length <= DICTATION_GROUP_SIZE) return [...pool];
  const start = (batchIndex * DICTATION_GROUP_SIZE) % pool.length;
  const out: PreviewWordCard[] = [];
  for (let i = 0; i < DICTATION_GROUP_SIZE; i++) {
    const item = pool[(start + i) % pool.length];
    if (item) out.push(item);
  }
  return out;
}

/**
 * Fullscreen Dictation View for Desktop/Tablet/Phone:
 * - Supports both ruled handwriting canvas and keyboard scratchpad (no OCR auto-grading).
 * - During checking phase, ink/notes stay locked side-by-side with standard spelling for honest self-check.
 * - Missed words get a 7-day priority review boost upon completion.
 */
export function DictationView({ isCompact }: DictationViewProps) {
  const accentMode = useMoraUiStore((s) => s.accentMode);
  const toggleAccentMode = useMoraUiStore((s) => s.toggleAccentMode);
  const soundEffectsEnabled = useMoraUiStore((s) => s.soundEffectsEnabled);
  const setRoute = useMoraUiStore((s) => s.setRoute);
  const study = useMoraStudyStore();
  const completeChimeRef = useRef(false);

  const [batchIndex, setBatchIndex] = useState(0);
  const [inputMode, setInputMode] = useState<'canvas' | 'keyboard'>('canvas');
  const [drawTool, setDrawTool] = useState<'pen' | 'eraser'>('pen');
  const [typedDrafts, setTypedDrafts] = useState<Record<string, string>>({});
  const [hasInk, setHasInk] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);

  // Lock cohort snapshot per batchIndex so background sync updates to cardsById never wipe canvas!
  const [cohort, setCohort] = useState<PreviewWordCard[]>(() =>
    pickDictationCohort(study.words, study.cardsById, 0),
  );
  const cohortBatchRef = useRef<number>(0);

  useEffect(() => {
    if (cohortBatchRef.current !== batchIndex || cohort.length === 0) {
      cohortBatchRef.current = batchIndex;
      const latest = useMoraStudyStore.getState();
      const next = pickDictationCohort(latest.words, latest.cardsById, batchIndex);
      if (next.length > 0) {
        setCohort(next);
      }
    }
  }, [batchIndex, cohort.length]);

  const cohortById = useMemo(() => {
    const map: Record<string, PreviewWordCard> = {};
    for (const w of cohort) map[w.id] = w;
    return map;
  }, [cohort]);

  const [session, setSession] = useState(() => createDictationSession(cohort.map((w) => w.id)));

  const clearCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasInk(false);
  }, []);

  useEffect(() => {
    setSession(createDictationSession(cohort.map((w) => w.id)));
    setTypedDrafts({});
    clearCanvas();
  }, [cohort, clearCanvas]);

  const currentEntry = getCurrentDictationEntry(session);
  const currentWord = currentEntry ? (cohortById[currentEntry.wordId] ?? null) : null;
  const isChecking = session.phase === 'checking';
  const summary = getDictationSummary(session);

  const speakCurrent = useCallback(
    (accent?: 'us' | 'uk') => {
      if (!currentWord) return;
      speakWordSample(currentWord.word, accent ?? accentMode, {
        targetType: 'word',
        targetId: currentWord.numericId,
      });
    },
    [currentWord, accentMode],
  );

  useEffect(() => {
    if (session.phase === 'writing' && currentWord) {
      speakCurrent();
    }
  }, [session.phase, currentWord, speakCurrent]);

  useEffect(() => {
    if (session.phase === 'completed' && !completeChimeRef.current) {
      completeChimeRef.current = true;
      playDesktopUiSound('complete', soundEffectsEnabled);
    } else if (session.phase !== 'completed') {
      completeChimeRef.current = false;
    }
  }, [session.phase, soundEffectsEnabled]);

  useEffect(() => {
    return () => stopDesktopAudio();
  }, []);

  const dispatch = useCallback(
    (action: Parameters<typeof reduceDictationSession>[1]) => {
      const res = reduceDictationSession(session, action);
      setSession(res.state);
      for (const eff of res.effects) {
        if (eff.type === 'boost_wrong_words') {
          void study.applyDictationBoost(eff.wordIds);
        }
      }
    },
    [session, study],
  );

  const hotkeys = useMemo(
    () => ({
      onQ: () => speakCurrent('us'),
      onW: () => speakCurrent('uk'),
      onE: () => {
        if (session.phase === 'writing') dispatch({ type: 'TOGGLE_MEANING_HINT' });
      },
      onEsc: () => setRoute('home'),
    }),
    [speakCurrent, session.phase, dispatch, setRoute],
  );

  useMoraHotkeys(hotkeys, false);

  const getLocalPoint = (e: PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) * canvas.width) / Math.max(1, rect.width),
      y: ((e.clientY - rect.top) * canvas.height) / Math.max(1, rect.height),
    };
  };

  const handlePointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (isChecking) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    lastPtRef.current = getLocalPoint(e);
  };

  const handlePointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (isChecking || !drawingRef.current || !lastPtRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const pt = getLocalPoint(e);
    const inkColor =
      getComputedStyle(document.documentElement).getPropertyValue('--mora-ink-default').trim() ||
      '#26221D';

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (drawTool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.lineWidth = 26;
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = inkColor;
      const pressure = e.pressure > 0 ? e.pressure : 0.5;
      ctx.lineWidth = 2.4 + pressure * 2.2;
    }
    ctx.beginPath();
    ctx.moveTo(lastPtRef.current.x, lastPtRef.current.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();

    lastPtRef.current = pt;
    if (drawTool === 'pen' && !hasInk) setHasInk(true);
  };

  const handlePointerUp = () => {
    drawingRef.current = false;
    lastPtRef.current = null;
  };

  if (session.phase === 'completed') {
    return (
      <div className="mora-study-shell">
        <header className="mora-study-topbar">
          <div className="mora-study-top-left">
            <button
              type="button"
              className="mora-icon-btn"
              onClick={() => setRoute('home')}
              aria-label="返回首页"
            >
              <ArrowLeft size={18} strokeWidth={1.7} />
            </button>
            <span className="mora-study-progress">听写完成</span>
          </div>
        </header>

        <main className="mora-study-canvas is-front">
          <section className="mora-surface-card mora-dictation-summary">
            <h1 className="mora-page-title">本组核查完成</h1>
            <div className="mora-dictation-kpi-row">
              <div className="mora-dictation-kpi">
                <span className="mora-section-eyebrow">拼写正确</span>
                <strong className="is-good">{summary.correctCount}</strong>
              </div>
              <div className="mora-dictation-kpi">
                <span className="mora-section-eyebrow">待加强</span>
                <strong className="is-again">{summary.wrongCount}</strong>
              </div>
            </div>
            <p className="mora-home-status">
              {summary.wrongCount > 0
                ? `已将 ${summary.wrongCount} 个待加强词加入近期优先复习`
                : '这组词拼写都很扎实'}
            </p>
            <div className="mora-dictation-finish-actions">
              <button type="button" className="mora-subtle-btn" onClick={() => setRoute('content')}>
                返回内容
              </button>
              <button
                type="button"
                className="mora-primary-btn"
                onClick={() => setBatchIndex((n) => n + 1)}
              >
                再听一组
              </button>
            </div>
          </section>
        </main>
      </div>
    );
  }

  return (
    <div className="mora-study-shell">
      <header className="mora-study-topbar">
        <div className="mora-study-top-left">
          <button
            type="button"
            className="mora-icon-btn"
            onClick={() => setRoute('home')}
            aria-label="返回"
          >
            <ArrowLeft size={18} strokeWidth={1.7} />
          </button>
          <span className="mora-study-progress">
            {isChecking
              ? `对照核查 · ${session.items.length} 词`
              : `听写 · ${session.currentIndex + 1} / ${session.items.length}`}
          </span>
        </div>

        <div className="mora-study-top-right">
          <button type="button" className="mora-subtle-btn" onClick={toggleAccentMode}>
            {accentMode === 'us' ? '美音' : '英音'}
          </button>
          {!isChecking && (
            <button
              type="button"
              className="mora-subtle-btn"
              onClick={() => setInputMode((m) => (m === 'canvas' ? 'keyboard' : 'canvas'))}
            >
              {inputMode === 'canvas' ? (
                <>
                  <Keyboard size={14} strokeWidth={1.7} />
                  <span>切键盘默写</span>
                </>
              ) : (
                <>
                  <PenTool size={14} strokeWidth={1.7} />
                  <span>切手写板</span>
                </>
              )}
            </button>
          )}
        </div>
      </header>

      <div className={`mora-dictation-split ${isCompact ? 'is-compact' : ''}`}>
        {/* Left 60%: Writing Board (Canvas or Keyboard list), read-only during checking */}
        <section className="mora-surface-card mora-dictation-board" aria-label="默写区域">
          <div className="mora-dictation-board-head">
            <span className="mora-section-eyebrow">
              {isChecking ? '已锁定默写记录' : inputMode === 'canvas' ? '手写纸' : '键盘默写'}
            </span>
            {inputMode === 'canvas' && !isChecking && (
              <div className="mora-scratch-drawer-tools">
                <button
                  type="button"
                  className={`mora-icon-btn ${drawTool === 'pen' ? 'is-active' : ''}`}
                  onClick={() => setDrawTool('pen')}
                  aria-label="书写"
                >
                  <PenTool size={15} strokeWidth={1.7} />
                </button>
                <button
                  type="button"
                  className={`mora-icon-btn ${drawTool === 'eraser' ? 'is-active' : ''}`}
                  onClick={() => setDrawTool('eraser')}
                  aria-label="橡皮"
                >
                  <Eraser size={15} strokeWidth={1.7} />
                </button>
                <button
                  type="button"
                  className="mora-icon-btn"
                  onClick={clearCanvas}
                  disabled={!hasInk}
                  aria-label="清空"
                >
                  <RotateCcw size={15} strokeWidth={1.7} />
                </button>
              </div>
            )}
          </div>

          {inputMode === 'canvas' ? (
            <div className="mora-dictation-canvas-wrap">
              {!hasInk && !isChecking && (
                <span className="mora-scratch-empty-hint">按序写下听到的单词</span>
              )}
              <canvas
                ref={canvasRef}
                width={960}
                height={1120}
                className={`mora-dictation-canvas ${isChecking ? 'is-locked' : ''}`}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
              />
            </div>
          ) : (
            <div className="mora-dictation-typed-list">
              {session.items.map((item, idx) => {
                const isCurrent = !isChecking && idx === session.currentIndex;
                return (
                  <label
                    key={item.wordId}
                    className={`mora-dictation-typed-row ${isCurrent ? 'is-current' : ''}`}
                  >
                    <span className="mora-walkman-idx">{idx + 1}</span>
                    <input
                      type="text"
                      className="mora-text-input"
                      readOnly={isChecking}
                      value={typedDrafts[item.wordId] ?? ''}
                      onChange={(e) =>
                        setTypedDrafts((prev) => ({ ...prev, [item.wordId]: e.target.value }))
                      }
                      onFocus={() => {
                        if (!isChecking) dispatch({ type: 'JUMP_WORD', index: idx });
                      }}
                      placeholder={isCurrent ? '在此默写当前听到的词…' : '等待听写'}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                );
              })}
            </div>
          )}
        </section>

        {/* Right 40%: Playback controls during writing -> Self-check spelling list during checking */}
        <section className="mora-surface-card mora-dictation-side" aria-label="发音与核查">
          {!isChecking ? (
            <div className="mora-dictation-writing-panel">
              <div className="mora-dictation-ord">
                第 {session.currentIndex + 1} 词 / 共 {session.items.length} 词
              </div>

              <button type="button" className="mora-blind-audio-btn" onClick={() => speakCurrent()}>
                <Volume2 size={18} strokeWidth={1.7} />
                <span>重播发音</span>
                {!isCompact && <kbd className="mora-key-hint">Q</kbd>}
              </button>

              {session.showMeaningHint && currentWord && (
                <div className="mora-dictation-hint-box">
                  <span className="mora-def-pos">{currentWord.defs[0]?.pos}</span>
                  <span>{currentWord.defs[0]?.zh}</span>
                </div>
              )}

              <button
                type="button"
                className="mora-subtle-btn"
                onClick={() => dispatch({ type: 'TOGGLE_MEANING_HINT' })}
              >
                {session.showMeaningHint ? (
                  <>
                    <EyeOff size={14} strokeWidth={1.7} />
                    <span>隐藏中文提示</span>
                  </>
                ) : (
                  <>
                    <Eye size={14} strokeWidth={1.7} />
                    <span>提示一下中文</span>
                  </>
                )}
              </button>

              <div className="mora-dictation-nav-row">
                <button
                  type="button"
                  className="mora-subtle-btn"
                  disabled={session.currentIndex === 0}
                  onClick={() => dispatch({ type: 'PREV_WORD' })}
                >
                  上一词
                </button>
                {session.currentIndex + 1 < session.items.length ? (
                  <button
                    type="button"
                    className="mora-primary-btn"
                    onClick={() => dispatch({ type: 'NEXT_WORD' })}
                  >
                    下一词
                  </button>
                ) : (
                  <button
                    type="button"
                    className="mora-primary-btn"
                    onClick={() => dispatch({ type: 'ENTER_CHECK' })}
                  >
                    开始对照核查
                  </button>
                )}
              </div>

              {session.currentIndex + 1 < session.items.length && (
                <button
                  type="button"
                  className="mora-inline-link"
                  onClick={() => dispatch({ type: 'ENTER_CHECK' })}
                >
                  提前核查本组
                </button>
              )}
            </div>
          ) : (
            <div className="mora-dictation-check-panel">
              <div className="mora-card-top-row">
                <span className="mora-section-eyebrow">对照标准拼写</span>
                <span className="mora-list-meta">
                  已核 {summary.total - summary.unmarkedCount}/{summary.total}
                </span>
              </div>

              <div className="mora-dictation-check-list">
                {session.items.map((item, idx) => {
                  const w = cohortById[item.wordId];
                  if (!w) return null;
                  const typed = typedDrafts[item.wordId] ?? '';
                  const spellingDiff =
                    inputMode === 'keyboard' && typed.trim().length > 0
                      ? diffSpelling(typed, w.word)
                      : null;
                  return (
                    <div key={item.wordId} className="mora-dictation-check-row">
                      <button
                        type="button"
                        className="mora-dictation-check-word"
                        onClick={() =>
                          speakWordSample(w.word, accentMode, {
                            targetType: 'word',
                            targetId: w.numericId,
                          })
                        }
                      >
                        <span className="mora-walkman-idx">{idx + 1}</span>
                        <div>
                          <strong>{w.word}</strong>
                          <span className="mora-dictation-check-zh">{w.defs[0]?.zh ?? ''}</span>
                          {spellingDiff && (
                            <div className="mora-spell-diff" role="img" aria-label="拼写比对结果">
                              {spellingDiff.segments.map((seg, sIdx) => {
                                const display =
                                  seg.kind === 'missing'
                                    ? seg.expected
                                    : seg.actual || seg.expected;
                                const segKey = `${seg.kind}-${seg.expected}-${seg.actual}-${sIdx > 0 ? 'b' : 'a'}`;
                                return (
                                  <span key={segKey} className={`mora-diff-seg is-${seg.kind}`}>
                                    {display}
                                  </span>
                                );
                              })}
                              <span className="mora-diff-badge">
                                {spellingDiff.isExactMatch ? '完全匹配' : '有差异'}
                              </span>
                            </div>
                          )}
                        </div>
                      </button>

                      <div className="mora-dictation-mark-btns">
                        <button
                          type="button"
                          className={`mora-dictation-mark-btn ${item.mark === 'correct' ? 'is-good' : ''}`}
                          onClick={() => {
                            playDesktopUiSound('correct', soundEffectsEnabled);
                            dispatch({
                              type: 'MARK_RESULT',
                              wordId: item.wordId,
                              mark: 'correct',
                            });
                          }}
                          aria-label={`标记 ${w.word} 拼写正确`}
                        >
                          <Check size={14} strokeWidth={2} />
                        </button>
                        <button
                          type="button"
                          className={`mora-dictation-mark-btn ${item.mark === 'wrong' ? 'is-again' : ''}`}
                          onClick={() => {
                            playDesktopUiSound('wrong', soundEffectsEnabled);
                            dispatch({
                              type: 'MARK_RESULT',
                              wordId: item.wordId,
                              mark: 'wrong',
                            });
                          }}
                          aria-label={`标记 ${w.word} 待加强`}
                        >
                          <X size={14} strokeWidth={2} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                className="mora-primary-btn mora-dictation-commit-btn"
                onClick={() => dispatch({ type: 'FINISH' })}
              >
                完成核查
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
