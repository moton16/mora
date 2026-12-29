import { Volume2 } from 'lucide-react';
import { speakWordSample } from '../hotkeys/useMoraHotkeys.ts';

interface WordDisplayProps {
  word: string;
  wordNumericId?: number;
  syllables: string;
  phoneticUs: string;
  phoneticUk: string;
  accentMode: 'us' | 'uk';
  onToggleAccent: () => void;
  showSyllables: boolean;
  blindListening?: boolean;
  /** Optional 0..3 vertical stage dots beside the word (Learn flow only) */
  stageProgress?: number;
}

export function WordDisplay({
  word,
  wordNumericId,
  syllables,
  phoneticUs,
  phoneticUk,
  accentMode,
  onToggleAccent,
  showSyllables,
  blindListening = false,
  stageProgress,
}: WordDisplayProps) {
  const phonetic = accentMode === 'us' ? phoneticUs : phoneticUk;
  const parts = syllables.split('·');

  return (
    <div className="mora-word-header">
      {blindListening ? (
        <button
          type="button"
          className="mora-blind-audio-btn"
          onClick={() =>
            speakWordSample(word, accentMode, { targetType: 'word', targetId: wordNumericId })
          }
        >
          <Volume2 size={22} strokeWidth={1.7} />
          <span>点击重播发音</span>
        </button>
      ) : (
        <div className="mora-word-title-row">
          <h1 className="mora-word-headword">
            {showSyllables && parts.length > 1
              ? parts.map((chunk, idx) => (
                  <span key={`${chunk}-${idx < parts.length - 1 ? 'mid' : 'end'}`}>
                    {chunk}
                    {idx < parts.length - 1 && (
                      <span className="mora-syllable-dot" aria-hidden="true">
                        ·
                      </span>
                    )}
                  </span>
                ))
              : word}
          </h1>

          {stageProgress !== undefined && (
            <div
              className="mora-stage-dots"
              role="img"
              aria-label={`学习进度 ${Math.min(3, stageProgress)} / 3`}
            >
              {[1, 2, 3].map((step) => (
                <span
                  key={step}
                  className={`mora-stage-dot ${stageProgress >= step ? 'is-filled' : ''}`}
                />
              ))}
            </div>
          )}
        </div>
      )}

      <div className="mora-phonetic-pill">
        <button
          type="button"
          className="mora-accent-toggle"
          onClick={onToggleAccent}
          title="切换美音或英音"
        >
          {accentMode === 'us' ? '美' : '英'}
        </button>
        <button
          type="button"
          className="mora-phonetic-play"
          onClick={() =>
            speakWordSample(word, accentMode, { targetType: 'word', targetId: wordNumericId })
          }
          title="播放发音"
        >
          <Volume2 size={14} strokeWidth={1.7} />
          <span className="mora-phonetic-text">{phonetic}</span>
        </button>
      </div>
    </div>
  );
}
