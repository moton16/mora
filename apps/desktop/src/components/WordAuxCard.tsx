import { Check, Info, Volume2 } from 'lucide-react';
import { useState } from 'react';
import type { PreviewWordCard, WordStatus } from '../data/sampleWords.ts';
import { speakWordSample } from '../hotkeys/useMoraHotkeys.ts';

export type AuxTabId = 'colloc' | 'derive' | 'root' | 'confusion' | 'note';

export const AUX_TABS: readonly { id: AuxTabId; label: string }[] = [
  { id: 'colloc', label: '搭配' },
  { id: 'derive', label: '派生' },
  { id: 'root', label: '词根' },
  { id: 'confusion', label: '辨析' },
  { id: 'note', label: '笔记' },
] as const;

interface WordAuxCardProps {
  word: PreviewWordCard;
  activeTab: AuxTabId;
  onTabChange: (tab: AuxTabId) => void;
  noteValue: string;
  onNoteChange: (next: string) => void;
  derivationStatuses: Record<string, WordStatus>;
  onToggleMasterDerivation: (id: string) => void;
  showMemoryInfo?: boolean;
}

function renderBoldTarget(sentence: string, target: string) {
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = sentence.split(new RegExp(`(${escaped}\\w*)`, 'gi'));
  return parts.map((seg, idx) => {
    const isMatch = seg.toLowerCase().startsWith(target.toLowerCase());
    const key = `${seg.slice(0, 12)}-${idx}`;
    return isMatch ? (
      <strong key={key} className="mora-sentence-target">
        {seg}
      </strong>
    ) : (
      <span key={key}>{seg}</span>
    );
  });
}

export function WordAuxCard({
  word,
  activeTab,
  onTabChange,
  noteValue,
  onNoteChange,
  derivationStatuses,
  onToggleMasterDerivation,
  showMemoryInfo = false,
}: WordAuxCardProps) {
  const [infoOpen, setInfoOpen] = useState(false);

  return (
    <div className="mora-reveal-stack">
      <div className="mora-def-list">
        {word.defs.map((d) => (
          <div key={`${d.pos}-${d.zh}`} className="mora-def-row">
            <span className="mora-def-pos">{d.pos}</span>
            <span className={`mora-def-zh ${d.isKey ? 'is-key' : ''}`}>{d.zh}</span>
          </div>
        ))}
      </div>

      <section className="mora-surface-card mora-example-card" aria-label="双语例句">
        {(word.examples && word.examples.length > 0
          ? word.examples
          : [{ id: word.exampleId ?? undefined, en: word.exampleEn, zh: word.exampleZh }]
        ).map((ex, idx) => (
          <button
            key={ex.en}
            type="button"
            className={`mora-example-item ${idx > 0 ? 'has-divider' : ''}`}
            onClick={() =>
              speakWordSample(ex.en, 'us', {
                targetType: 'example',
                targetId: ex.id ?? null,
              })
            }
            title="点击朗读例句"
          >
            <p className="mora-example-en">
              {renderBoldTarget(ex.en, word.word)}
              <Volume2
                size={14}
                strokeWidth={1.65}
                className="mora-example-speak-icon"
                aria-hidden="true"
              />
            </p>
            <p className="mora-example-zh">{ex.zh}</p>
          </button>
        ))}
      </section>

      <section className="mora-surface-card mora-aux-card">
        <div className="mora-aux-body">
          {activeTab === 'colloc' && (
            <div className="mora-colloc-list">
              {word.collocations.length > 0 ? (
                word.collocations.map((item) => (
                  <div key={item.phrase} className="mora-colloc-row">
                    <span className="mora-colloc-en">{item.phrase}</span>
                    <span className="mora-colloc-zh">{item.zh}</span>
                  </div>
                ))
              ) : (
                <p className="mora-empty-hint">暂无常用搭配</p>
              )}
            </div>
          )}

          {activeTab === 'derive' && (
            <div className="mora-derive-list">
              {word.derivations.length > 0 ? (
                word.derivations.map((rel) => {
                  const status = derivationStatuses[rel.id] ?? rel.status;
                  const isMastered = status === 'mastered';
                  return (
                    <div key={rel.id} className="mora-derive-row">
                      <span className={`mora-status-dot is-${status}`} aria-hidden="true" />
                      <div className="mora-derive-main">
                        <span className="mora-derive-word">{rel.word}</span>
                        <span className="mora-derive-pos">{rel.pos}</span>
                        <span className="mora-derive-zh">{rel.zh}</span>
                      </div>
                      <button
                        type="button"
                        className={`mora-inline-master ${isMastered ? 'is-done' : ''}`}
                        onClick={() => onToggleMasterDerivation(rel.id)}
                      >
                        {isMastered ? (
                          <>
                            <Check size={12} strokeWidth={2} />
                            <span>已熟</span>
                          </>
                        ) : (
                          <span>标熟</span>
                        )}
                      </button>
                    </div>
                  );
                })
              ) : (
                <p className="mora-empty-hint">暂无关联派生词</p>
              )}
            </div>
          )}

          {activeTab === 'root' && (
            <div className="mora-root-body">
              {word.etymology.morphemes.length > 0 && (
                <div className="mora-root-chips">
                  {word.etymology.morphemes.map((part) => (
                    <span key={part} className="mora-root-chip">
                      {part}
                    </span>
                  ))}
                </div>
              )}
              <p className="mora-root-chain">{word.etymology.chain || '暂无词根拆解'}</p>
            </div>
          )}

          {activeTab === 'confusion' && (
            <div className="mora-confusion-list">
              {word.confusions.length > 0 ? (
                word.confusions.map((item) => (
                  <div key={item.word} className="mora-confusion-row">
                    <span className="mora-confusion-word">{item.word}</span>
                    <p className="mora-confusion-diff">{item.diff}</p>
                  </div>
                ))
              ) : (
                <p className="mora-empty-hint">暂无易混词辨析</p>
              )}
            </div>
          )}

          {activeTab === 'note' && (
            <textarea
              className="mora-note-input"
              rows={3}
              value={noteValue}
              onChange={(e) => onNoteChange(e.target.value)}
              placeholder="写下你的记忆联想或例句笔记…"
            />
          )}
        </div>

        <footer className="mora-aux-footer">
          <div className="mora-aux-tabs" role="tablist" aria-label="词条助记">
            {AUX_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={`mora-aux-tab ${activeTab === tab.id ? 'is-active' : ''}`}
                onClick={() => onTabChange(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {showMemoryInfo && (
            <div className="mora-aux-info-wrap">
              <button
                type="button"
                className={`mora-icon-btn ${infoOpen ? 'is-active' : ''}`}
                onClick={() => setInfoOpen((v) => !v)}
                title="记忆详情"
                aria-label="记忆详情"
              >
                <Info size={15} strokeWidth={1.7} />
              </button>
              {infoOpen && (
                <div className="mora-memory-popover">
                  <div className="mora-memory-row">
                    <span>记忆稳定度</span>
                    <strong>{word.stabilityDays} 天</strong>
                  </div>
                  <div className="mora-memory-row">
                    <span>当前回忆率</span>
                    <strong>{Math.round(word.retrievability * 100)}%</strong>
                  </div>
                  <div className="mora-memory-row">
                    <span>预计下次复习</span>
                    <strong>{word.nextIntervalDays} 天后</strong>
                  </div>
                </div>
              )}
            </div>
          )}
        </footer>
      </section>
    </div>
  );
}
