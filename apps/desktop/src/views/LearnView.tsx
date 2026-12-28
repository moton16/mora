import { ArrowLeft, Check, Headphones, PenTool, RotateCcw, Sparkles } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { InkScratchpad } from '../components/InkScratchpad.tsx';
import { WordDisplay } from '../components/WordDisplay.tsx';
import { DEFAULT_SAMPLE_WORD, SAMPLE_WORDS } from '../data/sampleWords.ts';
import { speakWordSample, useMoraHotkeys } from '../hotkeys/useMoraHotkeys.ts';
import { useMoraUiStore } from '../theme/useMoraUiStore.ts';

interface LearnViewProps {
  isDualPane: boolean;
}

export function LearnView({ isDualPane }: LearnViewProps) {
  const setRoute = useMoraUiStore((s) => s.setRoute);
  const showSyllables = useMoraUiStore((s) => s.syllableSplitEnabled);
  const showHotkeysModal = useMoraUiStore((s) => s.showHotkeysModal);

  const [wordIdx, setWordIdx] = useState(0);
  const [stage, setStage] = useState<1 | 2 | 3>(1);
  const [listenMode, setListenMode] = useState(false);
  const [wrongChoiceId, setWrongChoiceId] = useState<string | null>(null);
  const [graduatedCount, setGraduatedCount] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [showCompactInk, setShowCompactInk] = useState(false);

  const current = SAMPLE_WORDS[wordIdx % SAMPLE_WORDS.length] ?? DEFAULT_SAMPLE_WORD;
  const correctChoiceId = current.distractors[0]?.id ?? 'd1';

  const pushToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2400);
  }, []);

  const advanceNextWord = useCallback(() => {
    setWordIdx((i) => (i + 1) % SAMPLE_WORDS.length);
    setStage(1);
    setWrongChoiceId(null);
  }, []);

  const handleSelectChoice = useCallback(
    (choiceId: string) => {
      if (choiceId === correctChoiceId) {
        setWrongChoiceId(null);
        setStage(2);
      } else {
        setWrongChoiceId(choiceId);
        pushToast('已记入回炉，2 词后重排再见（不污染 FSRS 稳定度）');
      }
    },
    [correctChoiceId, pushToast],
  );

  const handleStage2Or3 = useCallback(
    (knew: boolean) => {
      if (!knew) {
        setStage(1);
        setWrongChoiceId(null);
        pushToast('进度已清零，回到 Stage 1 巩固');
        return;
      }
      if (stage === 2) {
        setStage(3);
      } else {
        setGraduatedCount((c) => c + 1);
        pushToast(`「${current.word}」3/3 毕业 · 写入 1 条 FSRS 初始记录`);
        advanceNextWord();
      }
    },
    [stage, current.word, advanceNextWord, pushToast],
  );

  const handleMarkMastered = useCallback(() => {
    setGraduatedCount((c) => c + 1);
    pushToast(`已标熟「${current.word}」直接跳过（可撤销）`);
    advanceNextWord();
  }, [current.word, advanceNextWord, pushToast]);

  const hotkeys = useMemo(
    () => ({
      onQ: () => speakWordSample(current.word, 'us'),
      onW: () => speakWordSample(current.word, 'uk'),
      onF: handleMarkMastered,
      onEsc: () => setRoute('home'),
      onDigit: (digit: 1 | 2 | 3 | 4) => {
        if (stage === 1) {
          const item = current.distractors[digit - 1];
          if (item) handleSelectChoice(item.id);
        } else if (digit === 1) {
          handleStage2Or3(true);
        } else if (digit === 2) {
          handleStage2Or3(false);
        }
      },
    }),
    [current, stage, handleMarkMastered, handleSelectChoice, handleStage2Or3, setRoute],
  );

  useMoraHotkeys(hotkeys, showHotkeysModal);

  const litDots = stage - 1;

  return (
    <div className="mora-study-shell">
      <header className="mora-study-topbar">
        <button type="button" className="mora-text-btn" onClick={() => setRoute('home')}>
          <ArrowLeft size={16} strokeWidth={1.75} />
          <span>返回</span>
        </button>

        <div className="mora-stage-indicator">
          <span className="mora-stage-label">
            Learn · 阶段 {stage}/3 · 组进度 {graduatedCount}/{SAMPLE_WORDS.length}
          </span>
          <div className="mora-dots-row">
            {[0, 1, 2].map((idx) => (
              <span key={idx} className={`mora-progress-dot ${idx < litDots ? 'is-lit' : ''}`} />
            ))}
          </div>
        </div>

        <div className="mora-study-top-actions">
          {!isDualPane && (
            <button
              type="button"
              className={`mora-icon-pill ${showCompactInk ? 'is-active' : ''}`}
              onClick={() => setShowCompactInk((v) => !v)}
              title="呼出随手草稿浮层"
            >
              <PenTool size={14} strokeWidth={1.75} />
            </button>
          )}
          <button
            type="button"
            className={`mora-icon-pill ${listenMode ? 'is-active' : ''}`}
            onClick={() => setListenMode((v) => !v)}
            title="切换听音选义"
          >
            <Headphones size={14} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className="mora-pill-btn"
            onClick={handleMarkMastered}
            title="快捷键 F"
          >
            熟
          </button>
        </div>
      </header>

      <div className={`mora-study-grid ${isDualPane ? 'is-dual' : ''}`}>
        <article className="mora-card-surface mora-study-card">
          <div className="mora-card-badges">
            <span className="mora-pill-subtle">
              {stage === 1
                ? '4 选 1 · 锁定同词性干扰项'
                : stage === 2
                  ? '单句语境回忆'
                  : '裸词无提示验收'}
            </span>
            {current.isLeech && <span className="mora-leech-pill">易忘软护栏</span>}
          </div>

          <WordDisplay
            word={current.word}
            syllables={current.syllables}
            phoneticUs={current.phoneticUs}
            phoneticUk={current.phoneticUk}
            showSyllables={showSyllables}
            hideSpelling={stage === 1 && listenMode}
          />

          {stage === 1 && (
            <div className="mora-choices-list">
              {current.distractors.map((choice, idx) => {
                const isWrong = wrongChoiceId === choice.id;
                return (
                  <button
                    key={choice.id}
                    type="button"
                    className={`mora-choice-btn ${isWrong ? 'is-wrong' : ''}`}
                    onClick={() => handleSelectChoice(choice.id)}
                  >
                    <span className="mora-kbd-badge">{idx + 1}</span>
                    <span className="mora-choice-pos">{choice.pos}</span>
                    <span className="mora-choice-text">{choice.zh}</span>
                  </button>
                );
              })}
            </div>
          )}

          {stage === 2 && (
            <div className="mora-context-box">
              <div className="mora-context-en">{current.exampleEn}</div>
              <div className="mora-context-hint">
                <Sparkles size={13} strokeWidth={1.75} />
                <span>根据单句语境确认词义，选对后进入裸词验收</span>
              </div>
              <div className="mora-binary-actions">
                <button
                  type="button"
                  className="mora-btn mora-btn--soft-again"
                  onClick={() => handleStage2Or3(false)}
                >
                  <RotateCcw size={15} strokeWidth={1.75} />
                  <span>不认识 · 回炉</span>
                  <kbd className="mora-kbd-inline">2</kbd>
                </button>
                <button
                  type="button"
                  className="mora-btn mora-btn--good"
                  onClick={() => handleStage2Or3(true)}
                >
                  <Check size={16} strokeWidth={2} />
                  <span>认识 · 亮第 2 点</span>
                  <kbd className="mora-kbd-inline">1</kbd>
                </button>
              </div>
            </div>
          )}

          {stage === 3 && (
            <div className="mora-context-box">
              <div className="mora-bare-prompt">无任何例句提示，是否能直接想起核心词义？</div>
              <div className="mora-binary-actions">
                <button
                  type="button"
                  className="mora-btn mora-btn--soft-again"
                  onClick={() => handleStage2Or3(false)}
                >
                  <RotateCcw size={15} strokeWidth={1.75} />
                  <span>记错了 · 清零回炉</span>
                  <kbd className="mora-kbd-inline">2</kbd>
                </button>
                <button
                  type="button"
                  className="mora-btn mora-btn--good"
                  onClick={() => handleStage2Or3(true)}
                >
                  <Check size={16} strokeWidth={2} />
                  <span>认识 · 3/3 毕业</span>
                  <kbd className="mora-kbd-inline">1</kbd>
                </button>
              </div>
            </div>
          )}
        </article>

        {(isDualPane || showCompactInk) && (
          <div className="mora-study-side">
            <InkScratchpad clearTrigger={current.id} />
          </div>
        )}
      </div>

      {toast && <div className="mora-toast">{toast}</div>}
    </div>
  );
}
