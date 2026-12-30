import {
  ArrowLeft,
  Headphones,
  Pause,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  Volume2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PreviewWordCard } from '../data/sampleWords.ts';
import { useMoraStudyStore } from '../engine/useMoraStudyStore.ts';
import { useMoraHotkeys } from '../hotkeys/useMoraHotkeys.ts';
import { playDesktopAudioAndWait, stopDesktopAudio } from '../platform/audioPlayer.ts';
import { useMoraUiStore } from '../theme/useMoraUiStore.ts';

interface WalkmanViewProps {
  isCompact: boolean;
}

type WalkmanSource = 'active' | 'recent' | 'tricky';
type PauseSpeed = 'short' | 'normal' | 'long';

const PAUSE_MS: Record<PauseSpeed, { afterWord: number; afterItem: number; label: string }> = {
  short: { afterWord: 700, afterItem: 1100, label: '紧凑' },
  normal: { afterWord: 1200, afterItem: 1800, label: '适中' },
  long: { afterWord: 1800, afterItem: 2600, label: '舒缓' },
};

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const t = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(t);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Pure audio review player (Walkman):
 * - Plays offline `.mpack` word + optional example slices sequentially without mutating any schedule state.
 * - Hides primary navigation shell for calm listening.
 */
export function WalkmanView({ isCompact }: WalkmanViewProps) {
  const accentMode = useMoraUiStore((s) => s.accentMode);
  const toggleAccentMode = useMoraUiStore((s) => s.toggleAccentMode);
  const setRoute = useMoraUiStore((s) => s.setRoute);
  const study = useMoraStudyStore();

  const [source, setSource] = useState<WalkmanSource>('active');
  const [includeExample, setIncludeExample] = useState(true);
  const [repeatAll, setRepeatAll] = useState(true);
  const [pauseSpeed, setPauseSpeed] = useState<PauseSpeed>('normal');
  const [playing, setPlaying] = useState(false);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [playingStage, setPlayingStage] = useState<'idle' | 'word' | 'example'>('idle');

  const abortRef = useRef<AbortController | null>(null);
  const indexRef = useRef(0);
  const playlistRef = useRef<PreviewWordCard[]>([]);
  const prefsRef = useRef({ accentMode, includeExample, pauseSpeed, repeatAll });

  const playlist = useMemo<PreviewWordCard[]>(() => {
    const nonMastered = study.words.filter((w) => study.cardsById[w.id]?.is_mastered !== 1);
    const base = nonMastered.length > 0 ? nonMastered : study.words;

    if (source === 'recent') {
      const reviewed = base.filter((w) => (study.cardsById[w.id]?.reps ?? 0) > 0);
      return (reviewed.length > 0 ? reviewed : base).slice(0, 30);
    }
    if (source === 'tricky') {
      return [...base]
        .sort((a, b) => {
          const ca = study.cardsById[a.id];
          const cb = study.cardsById[b.id];
          return (
            (cb?.lapses ?? 0) - (ca?.lapses ?? 0) || (ca?.stability ?? 99) - (cb?.stability ?? 99)
          );
        })
        .slice(0, 24);
    }
    return base.slice(0, 30);
  }, [source, study.words, study.cardsById]);

  const safeIndex = playlist.length > 0 ? currentIndex % playlist.length : 0;
  const currentWord = playlist[safeIndex] ?? null;

  useEffect(() => {
    indexRef.current = safeIndex;
  }, [safeIndex]);

  useEffect(() => {
    playlistRef.current = playlist;
  }, [playlist]);

  useEffect(() => {
    prefsRef.current = { accentMode, includeExample, pauseSpeed, repeatAll };
  }, [accentMode, includeExample, pauseSpeed, repeatAll]);

  const stopLoop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    stopDesktopAudio();
    setPlayingStage('idle');
  }, []);

  useEffect(() => {
    return () => {
      stopLoop();
    };
  }, [stopLoop]);

  // Ref-driven playback loop: changing index while playing will NOT abort freshly started audio
  useEffect(() => {
    if (!playing || playlistRef.current.length === 0) {
      stopLoop();
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;

    const run = async () => {
      let idx = indexRef.current;
      while (!controller.signal.aborted) {
        const list = playlistRef.current;
        if (list.length === 0) break;
        const word = list[idx % list.length];
        if (!word) break;
        const prefs = prefsRef.current;
        const timing = PAUSE_MS[prefs.pauseSpeed];
        indexRef.current = idx % list.length;
        setCurrentIndex(idx % list.length);

        setPlayingStage('word');
        await playDesktopAudioAndWait({
          text: word.word,
          accent: prefs.accentMode,
          targetType: 'word',
          targetId: word.numericId,
          signal: controller.signal,
        });
        if (controller.signal.aborted) break;

        if (prefs.includeExample && word.exampleEn) {
          await sleepAbortable(timing.afterWord, controller.signal);
          if (controller.signal.aborted) break;

          setPlayingStage('example');
          const primaryExample = word.examples?.[0];
          await playDesktopAudioAndWait({
            text: primaryExample?.en ?? word.exampleEn,
            accent: 'us',
            targetType: 'example',
            targetId: primaryExample?.id ?? word.exampleId ?? null,
            signal: controller.signal,
          });
          if (controller.signal.aborted) break;
        }

        setPlayingStage('idle');
        await sleepAbortable(timing.afterItem, controller.signal);
        if (controller.signal.aborted) break;

        if (idx + 1 < list.length) {
          idx += 1;
        } else if (prefs.repeatAll) {
          idx = 0;
        } else {
          setPlaying(false);
          break;
        }
      }
    };

    void run();
    return () => {
      controller.abort();
      stopDesktopAudio();
    };
  }, [playing, stopLoop]);

  const handleStep = useCallback(
    (delta: number) => {
      if (playlist.length === 0) return;
      const nextIdx = (indexRef.current + delta + playlist.length) % playlist.length;
      indexRef.current = nextIdx;
      setCurrentIndex(nextIdx);
      if (playing) {
        stopLoop();
        setPlaying(false);
        window.setTimeout(() => setPlaying(true), 0);
      }
    },
    [playlist.length, playing, stopLoop],
  );

  const handleBack = useCallback(() => {
    stopLoop();
    setPlaying(false);
    setRoute('home');
  }, [stopLoop, setRoute]);

  const hotkeys = useMemo(
    () => ({
      onSpace: () => setPlaying((p) => !p),
      onQ: () => {
        if (!currentWord) return;
        void playDesktopAudioAndWait({
          text: currentWord.word,
          accent: 'us',
          targetType: 'word',
          targetId: currentWord.numericId,
        });
      },
      onW: () => {
        if (!currentWord) return;
        void playDesktopAudioAndWait({
          text: currentWord.word,
          accent: 'uk',
          targetType: 'word',
          targetId: currentWord.numericId,
        });
      },
      onEsc: handleBack,
    }),
    [currentWord, handleBack],
  );

  useMoraHotkeys(hotkeys, false);

  return (
    <div className="mora-study-shell">
      <header className="mora-study-topbar">
        <div className="mora-study-top-left">
          <button type="button" className="mora-icon-btn" onClick={handleBack} aria-label="返回">
            <ArrowLeft size={18} strokeWidth={1.7} />
          </button>
          <span className="mora-study-progress">
            随身听 · {playlist.length > 0 ? `${safeIndex + 1} / ${playlist.length}` : '0 词'}
          </span>
        </div>

        <div className="mora-study-top-right">
          <button type="button" className="mora-subtle-btn" onClick={toggleAccentMode}>
            {accentMode === 'us' ? '美音' : '英音'}
          </button>
        </div>
      </header>

      <main className="mora-study-canvas is-revealed">
        <div className="mora-walkman-source-row" role="tablist" aria-label="播放词单">
          {(
            [
              { id: 'active', label: '在学词表' },
              { id: 'recent', label: '近日已学' },
              { id: 'tricky', label: '近期易忘' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={source === item.id}
              className={`mora-article-tab ${source === item.id ? 'is-active' : ''}`}
              onClick={() => {
                setPlaying(false);
                stopLoop();
                setSource(item.id);
                setCurrentIndex(0);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>

        {currentWord ? (
          <section className="mora-surface-card mora-walkman-stage" aria-label="当前播报词条">
            <div className="mora-walkman-status-row">
              <span className="mora-section-eyebrow">
                <Headphones size={13} strokeWidth={1.7} className="mora-inline-icon" />
                {playing
                  ? playingStage === 'example'
                    ? '正在朗读例句'
                    : '正在朗读词条'
                  : '只听不计入复习记录'}
              </span>
              <span className="mora-list-meta">
                {accentMode === 'us' ? currentWord.phoneticUs : currentWord.phoneticUk}
              </span>
            </div>

            <h1 className="mora-word-headword">{currentWord.word}</h1>

            <div className="mora-def-list">
              {currentWord.defs.slice(0, 3).map((d) => (
                <div key={`${d.pos}-${d.zh}`} className="mora-def-row">
                  <span className="mora-def-pos">{d.pos}</span>
                  <span className="mora-def-zh">{d.zh}</span>
                </div>
              ))}
            </div>

            {includeExample && currentWord.exampleEn && (
              <div className="mora-walkman-example">
                <p className="mora-example-en">{currentWord.exampleEn}</p>
                {currentWord.exampleZh && (
                  <p className="mora-example-zh">{currentWord.exampleZh}</p>
                )}
              </div>
            )}
          </section>
        ) : (
          <section className="mora-surface-card mora-walkman-stage">
            <p className="mora-modal-desc">当前词单暂无可播报词条。</p>
          </section>
        )}

        <section className="mora-surface-card mora-walkman-controls" aria-label="播放控制">
          <div className="mora-walkman-transport">
            <button
              type="button"
              className="mora-icon-btn"
              onClick={() => setRepeatAll((v) => !v)}
              title={repeatAll ? '列表循环：开' : '列表循环：关'}
              aria-label="列表循环"
            >
              <Repeat size={17} strokeWidth={1.7} className={repeatAll ? 'mora-accent-icon' : ''} />
            </button>

            <button
              type="button"
              className="mora-icon-btn"
              onClick={() => handleStep(-1)}
              aria-label="上一词"
            >
              <SkipBack size={19} strokeWidth={1.7} />
            </button>

            <button
              type="button"
              className="mora-walkman-play-btn"
              onClick={() => setPlaying((p) => !p)}
              disabled={playlist.length === 0}
              aria-label={playing ? '暂停播放' : '开始播放'}
            >
              {playing ? (
                <Pause size={20} strokeWidth={1.8} />
              ) : (
                <Play size={20} strokeWidth={1.8} />
              )}
              <span>{playing ? '暂停' : '开始听读'}</span>
              {!isCompact && <kbd className="mora-kbd-on-accent">Space</kbd>}
            </button>

            <button
              type="button"
              className="mora-icon-btn"
              onClick={() => handleStep(1)}
              aria-label="下一词"
            >
              <SkipForward size={19} strokeWidth={1.7} />
            </button>

            <button
              type="button"
              className="mora-icon-btn"
              onClick={() => {
                if (!currentWord) return;
                void playDesktopAudioAndWait({
                  text: currentWord.word,
                  accent: accentMode,
                  targetType: 'word',
                  targetId: currentWord.numericId,
                });
              }}
              aria-label="重读当前词"
            >
              <Volume2 size={17} strokeWidth={1.7} />
            </button>
          </div>

          <div className="mora-walkman-prefs">
            <div className="mora-setting-row">
              <span className="mora-row-label">连读例句</span>
              <button
                type="button"
                role="switch"
                aria-checked={includeExample}
                className={`mora-switch ${includeExample ? 'is-on' : ''}`}
                onClick={() => setIncludeExample((v) => !v)}
              >
                <span className="mora-switch-thumb" />
              </button>
            </div>

            <div className="mora-setting-row">
              <span className="mora-row-label">停顿间隔</span>
              <div className="mora-seg-control">
                {(Object.keys(PAUSE_MS) as PauseSpeed[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    className={pauseSpeed === key ? 'is-active' : ''}
                    onClick={() => setPauseSpeed(key)}
                  >
                    {PAUSE_MS[key].label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section className="mora-surface-card mora-walkman-queue" aria-label="播报列表">
          <div className="mora-card-top-row">
            <span className="mora-section-eyebrow">待播列表</span>
            <span className="mora-list-meta">{playlist.length} 词</span>
          </div>
          <div className="mora-walkman-list">
            {playlist.map((w, idx) => {
              const active = idx === safeIndex;
              return (
                <button
                  key={w.id}
                  type="button"
                  className={`mora-walkman-row ${active ? 'is-active' : ''}`}
                  onClick={() => {
                    stopLoop();
                    setCurrentIndex(idx);
                  }}
                >
                  <span className="mora-walkman-idx">{idx + 1}</span>
                  <span className="mora-walkman-word">{w.word}</span>
                  <span className="mora-walkman-def">{w.defs[0]?.zh ?? ''}</span>
                </button>
              );
            })}
          </div>
        </section>
      </main>
    </div>
  );
}
