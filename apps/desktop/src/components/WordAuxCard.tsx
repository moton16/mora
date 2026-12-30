import { Check, ChevronDown, Info, Volume2 } from 'lucide-react';
import { useState } from 'react';
import type { PreviewWordCard, WordStatus } from '../data/sampleWords.ts';
import type { NoteSaveState } from '../engine/useMoraStudyStore.ts';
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
  noteSaveState?: NoteSaveState;
  onNoteBlur?: () => void;
  onAdoptAgentNote?: (contentMd: string) => void;
  derivationStatuses: Record<string, WordStatus>;
  onToggleMasterDerivation: (id: string) => void;
  onQuickLookup?: (wordId: string) => void;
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
  noteSaveState = 'idle',
  onNoteBlur,
  onAdoptAgentNote,
  derivationStatuses,
  onToggleMasterDerivation,
  onQuickLookup,
  showMemoryInfo = false,
}: WordAuxCardProps) {
  const [infoOpen, setInfoOpen] = useState(false);
  const [enDefsOpen, setEnDefsOpen] = useState(false);
  const [agentNotesOpen, setAgentNotesOpen] = useState(true);

  const enDefs = word.enDefs ?? [];
  const agentNotes = word.agentNotes ?? [];
  const saveLabel =
    noteSaveState === 'saving'
      ? '保存中…'
      : noteSaveState === 'saved'
        ? '已保存'
        : noteSaveState === 'error'
          ? '保存失败'
          : '';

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

      {enDefs.length > 0 && (
        <div className="mora-endef-wrap">
          <button
            type="button"
            className="mora-endef-toggle"
            onClick={() => setEnDefsOpen((v) => !v)}
            aria-expanded={enDefsOpen}
          >
            <span>英英释义（{enDefs.length}）</span>
            <ChevronDown
              size={14}
              strokeWidth={1.7}
              className={`mora-chevron-down ${enDefsOpen ? 'is-open' : ''}`}
            />
          </button>
          {enDefsOpen && (
            <div className="mora-surface-card mora-endef-card">
              {enDefs.map((ed) => (
                <div key={`${ed.pos}-${ed.source}-${ed.def}`} className="mora-endef-row">
                  <div className="mora-endef-meta">
                    {ed.pos && <span className="mora-def-pos">{ed.pos}</span>}
                    {ed.register && <span className="mora-endef-register">{ed.register}</span>}
                  </div>
                  <p className="mora-endef-text">{ed.def}</p>
                </div>
              ))}
              <p className="mora-endef-footnote">
                来源：{enDefs[0]?.source ?? 'Wiktionary'}（{enDefs[0]?.license ?? 'CC BY-SA'}）
              </p>
            </div>
          )}
        </div>
      )}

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
                  <button
                    key={item.phrase}
                    type="button"
                    className="mora-colloc-row is-clickable"
                    onClick={() => speakWordSample(item.phrase, 'us')}
                    title="点击朗读搭配"
                  >
                    <span className="mora-colloc-en">{item.phrase}</span>
                    <span className="mora-colloc-zh">{item.zh}</span>
                  </button>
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
                      <button
                        type="button"
                        className="mora-derive-main is-clickable"
                        onClick={() => {
                          speakWordSample(rel.word, 'us');
                          if (onQuickLookup && /^b:\d+$|^c:[0-9a-f]{12}$/.test(rel.id)) {
                            onQuickLookup(rel.id);
                          }
                        }}
                        title="点击发音并速览"
                      >
                        <span className="mora-derive-word">{rel.word}</span>
                        <span className="mora-derive-pos">{rel.pos}</span>
                        <span className="mora-derive-zh">{rel.zh}</span>
                      </button>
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
                  <div
                    key={`${item.word}-${item.diff.slice(0, 12)}`}
                    className="mora-confusion-row"
                  >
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
            <div className="mora-dual-note-wrap">
              <div className="mora-note-head">
                <span className="mora-note-label">我的笔记</span>
                {saveLabel && (
                  <span className={`mora-note-save-state is-${noteSaveState}`}>{saveLabel}</span>
                )}
              </div>
              <textarea
                className="mora-note-input"
                rows={3}
                value={noteValue}
                onChange={(e) => onNoteChange(e.target.value)}
                onBlur={onNoteBlur}
                placeholder="写下你的记忆联想或例句笔记…"
              />
              {agentNotes.length > 0 && (
                <div className="mora-agent-notes-box">
                  <button
                    type="button"
                    className="mora-endef-toggle"
                    onClick={() => setAgentNotesOpen((v) => !v)}
                    aria-expanded={agentNotesOpen}
                  >
                    <span>助手助记（{agentNotes.length}）</span>
                    <ChevronDown
                      size={14}
                      strokeWidth={1.7}
                      className={`mora-chevron-down ${agentNotesOpen ? 'is-open' : ''}`}
                    />
                  </button>
                  {agentNotesOpen &&
                    agentNotes.map((an) => (
                      <div key={an.id} className="mora-agent-note-item">
                        <p className="mora-agent-note-text">{an.contentMd}</p>
                        {onAdoptAgentNote && (
                          <button
                            type="button"
                            className="mora-subtle-btn"
                            onClick={() => onAdoptAgentNote(an.contentMd)}
                          >
                            采纳到我的笔记
                          </button>
                        )}
                      </div>
                    ))}
                </div>
              )}
            </div>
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
                {tab.id === 'note' && agentNotes.length > 0 && (
                  <span className="mora-tab-dot" aria-hidden="true" />
                )}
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
