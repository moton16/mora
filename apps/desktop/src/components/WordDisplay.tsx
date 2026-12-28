import { Volume2 } from 'lucide-react';
import { useState } from 'react';
import { speakWordSample } from '../hotkeys/useMoraHotkeys.ts';

interface WordDisplayProps {
  word: string;
  syllables: string;
  phoneticUs: string;
  phoneticUk: string;
  showSyllables: boolean;
  hideSpelling?: boolean;
  size?: 'lg' | 'md';
}

export function WordDisplay({
  word,
  syllables,
  phoneticUs,
  phoneticUk,
  showSyllables,
  hideSpelling = false,
  size = 'lg',
}: WordDisplayProps) {
  const [speaking, setSpeaking] = useState<'us' | 'uk' | null>(null);

  const play = (accent: 'us' | 'uk') => {
    setSpeaking(accent);
    speakWordSample(word, accent);
    window.setTimeout(() => setSpeaking(null), 650);
  };

  const parts = (showSyllables ? syllables.split('·') : [word]).map((part, offset) => ({
    part,
    key: `${word}-${part}-${offset}`,
    isFirst: offset === 0,
  }));

  return (
    <div className={`mora-word-head mora-word-head--${size}`}>
      {hideSpelling ? (
        <button
          type="button"
          className="mora-listen-blind-pill"
          onClick={() => play('us')}
          title="点击听音辨义 (Q)"
        >
          <Volume2 size={20} strokeWidth={1.75} />
          <span>听音辨义模式 · 点击重播</span>
        </button>
      ) : (
        <h1 className="mora-word-display">
          {parts.map((item) => (
            <span key={item.key}>
              {!item.isFirst && <span className="mora-syllable-dot">·</span>}
              <span>{item.part}</span>
            </span>
          ))}
        </h1>
      )}

      <div className="mora-phonetic-row">
        <button
          type="button"
          className={`mora-phonetic-btn ${speaking === 'us' ? 'is-speaking' : ''}`}
          onClick={() => play('us')}
          title="美音 (快捷键 Q)"
        >
          <span className="mora-phonetic-tag">US</span>
          <span className="mora-phonetic-ipa">{phoneticUs}</span>
          <Volume2 size={14} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          className={`mora-phonetic-btn ${speaking === 'uk' ? 'is-speaking' : ''}`}
          onClick={() => play('uk')}
          title="英音 (快捷键 W)"
        >
          <span className="mora-phonetic-tag">UK</span>
          <span className="mora-phonetic-ipa">{phoneticUk}</span>
          <Volume2 size={14} strokeWidth={1.75} />
        </button>
      </div>
    </div>
  );
}
