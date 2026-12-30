import { Volume2 } from 'lucide-react';
import { useState } from 'react';
import { speakWordSample } from '../hotkeys/useMoraHotkeys.ts';

interface WordDisplayProps {
  word: string;
  wordNumericId?: number;
  entryType?: 'word' | 'phrase';
  freqStars?: 1 | 2 | 3 | 4 | 5 | null;
  syllables: string;
  phoneticUs: string;
  phoneticUk: string;
  accentMode: 'us' | 'uk';
  onToggleAccent: () => void;
  showSyllables: boolean;
  blindListening?: boolean;
  /** Optional 0..3 vertical stage dots beside the word (Learn flow only) */
  stageProgress?: number;
  /** External counter incremented when auto-play or shortcut fires pronunciation */
  speakPulse?: number;
}

export function WordDisplay({
  word,
  wordNumericId,
  entryType,
  freqStars,
  syllables,
  phoneticUs,
  phoneticUk,
  accentMode,
  onToggleAccent,
  showSyllables,
  blindListening = false,
  stageProgress,
  speakPulse = 0,
}: WordDisplayProps) {
  const [localPulse, setLocalPulse] = useState(0);
  const phonetic = accentMode === 'us' ? phoneticUs : phoneticUk;
  const parts = syllables.split('·');
  const combinedPulse = speakPulse + localPulse;

  const handlePlay = () => {
    setLocalPulse((n) => n + 1);
    speakWordSample(word, accentMode, { targetType: 'word', targetId: wordNumericId });
  };

  return (
    <div className="mora-word-header">
      {blindListening ? (
        <button
          key={`blind-${combinedPulse}`}
          type="button"
          className={`mora-blind-audio-btn ${combinedPulse > 0 ? 'is-pulsing' : ''}`}
          onClick={handlePlay}
        >
          <Volume2 size={22} strokeWidth={1.7} />
          <span>点击重播发音</span>
        </button>
      ) : (
        <div className="mora-word-title-row">
          <button
            type="button"
            className="mora-word-headword-btn"
            onClick={handlePlay}
            aria-label={`播放 ${word} 发音`}
            title="点击播放发音"
          >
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
          </button>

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

      <div className="mora-phonetic-row">
        <div className="mora-phonetic-pill">
          <button
            type="button"
            className="mora-accent-toggle"
            onClick={onToggleAccent}
            title="切换美音或英音"
            aria-label={`当前${accentMode === 'us' ? '美音' : '英音'}，点击切换`}
          >
            {accentMode === 'us' ? '美' : '英'}
          </button>
          <span className="mora-phonetic-sep" aria-hidden="true" />
          <button
            key={`play-${combinedPulse}`}
            type="button"
            className={`mora-phonetic-play ${combinedPulse > 0 ? 'is-pulsing' : ''}`}
            onClick={handlePlay}
            title="播放发音"
            aria-label={`播放${accentMode === 'us' ? '美音' : '英音'}发音`}
          >
            <Volume2 size={14} strokeWidth={1.7} />
            {phonetic ? (
              <span className="mora-phonetic-text">{phonetic}</span>
            ) : (
              <span className="mora-phonetic-text">朗读</span>
            )}
          </button>
        </div>

        {entryType === 'phrase' && <span className="mora-entry-badge">短语</span>}

        {freqStars && freqStars >= 1 && (
          <span
            className="mora-freq-dots"
            role="img"
            aria-label={`常用度 ${freqStars} / 5`}
            title={`常用度 ${freqStars} / 5`}
          >
            {[1, 2, 3, 4, 5].map((i) => (
              <span
                key={i}
                className={`mora-freq-dot ${i <= freqStars ? 'is-filled' : ''}`}
                aria-hidden="true"
              />
            ))}
          </span>
        )}
      </div>
    </div>
  );
}
