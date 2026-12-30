import { Plus, Search, Star, Volume2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PreviewWordCard } from '../data/sampleWords.ts';
import { useMoraStudyStore } from '../engine/useMoraStudyStore.ts';
import { speakWordSample } from '../hotkeys/useMoraHotkeys.ts';
import { searchDesktopDictionary } from '../platform/desktopRepo.ts';
import {
  isTauriRuntime,
  type TauriLocalDictLookupHit,
  tauriLookupLocalDict,
} from '../platform/tauriBridge.ts';
import { useMoraUiStore } from '../theme/useMoraUiStore.ts';

/**
 * Global quick dictionary lookup modal (triggered via rail/bottom bar icon or Ctrl+K).
 * Searches built-in words.db, phrases, c:* custom words, and imported BYOD local dictionaries.
 */
export function GlobalLookupModal({ onClose }: { onClose: () => void }) {
  const study = useMoraStudyStore();
  const accentMode = useMoraUiStore((s) => s.accentMode);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PreviewWordCard[]>([]);
  const [localHits, setLocalHits] = useState<TauriLocalDictLookupHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<PreviewWordCard | null>(null);
  const [targetBookId, setTargetBookId] = useState<string>('');

  const customBooks = useMemo(
    () => study.wordbooks.filter((b) => b.sourceType === 'custom' || b.sourceType === 'agent'),
    [study.wordbooks],
  );

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!targetBookId && customBooks[0]) {
      setTargetBookId(customBooks[0].id);
    }
  }, [customBooks, targetBookId]);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      setLocalHits([]);
      setSelected(null);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        if (study.runtimeMode === 'tauri-db' && study.userDb) {
          const [dictRes, byodRes] = await Promise.all([
            searchDesktopDictionary(study.wordsDb, study.userDb, q, study.cardsById, 24),
            isTauriRuntime() ? tauriLookupLocalDict(q).catch(() => []) : Promise.resolve([]),
          ]);
          if (!cancelled) {
            setResults(dictRes);
            setLocalHits(byodRes);
            setSelected(dictRes[0] ?? null);
          }
        } else {
          const lower = q.toLowerCase();
          const matched = study.words.filter(
            (w) =>
              w.word.toLowerCase().includes(lower) ||
              w.defs.some((d) => d.zh.toLowerCase().includes(lower)),
          );
          if (!cancelled) {
            setResults(matched);
            setLocalHits([]);
            setSelected(matched[0] ?? null);
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, study.runtimeMode, study.userDb, study.wordsDb, study.cardsById, study.words]);

  const handleAddToCustomBook = async (word: PreviewWordCard) => {
    let bookId = targetBookId || customBooks[0]?.id || '';
    if (!bookId) {
      const created = await study.createBook('我的词本');
      if (!created) return;
      bookId = created;
      setTargetBookId(created);
    }
    if (word.id.startsWith('b:')) {
      await study.addWordsToBook(bookId, [word.id], []);
    } else {
      await study.addWordsToBook(
        bookId,
        [],
        [{ word: word.word, pos: word.primaryPos, meaning: word.defs[0]?.zh }],
      );
    }
  };

  return (
    <div className="mora-modal-backdrop">
      <button type="button" className="mora-modal-scrim" onClick={onClose} aria-label="关闭查词" />
      <div
        className="mora-modal-card mora-lookup-modal"
        role="dialog"
        aria-modal="true"
        aria-label="全局查词"
      >
        <div className="mora-lookup-search-bar">
          <Search size={16} strokeWidth={1.7} className="mora-list-icon" />
          <input
            ref={inputRef}
            type="text"
            className="mora-lookup-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
            }}
            placeholder="输入英文单词、短语或中文释义…"
            autoComplete="off"
            spellCheck={false}
          />
          <button type="button" className="mora-icon-btn" onClick={onClose} aria-label="关闭">
            <X size={16} strokeWidth={1.7} />
          </button>
        </div>

        <div className="mora-lookup-modal-body">
          {!query.trim() && (
            <p className="mora-empty-hint">可搜索内置词库、短语、自定义词与已导入的本地词典。</p>
          )}
          {loading && <p className="mora-empty-hint">正在查找…</p>}

          {query.trim() && !loading && results.length === 0 && localHits.length === 0 && (
            <p className="mora-empty-hint">未找到与「{query.trim()}」匹配的词条。</p>
          )}

          {results.length > 0 && (
            <div className="mora-lookup-results">
              <div className="mora-lookup-result-list">
                {results.map((item) => {
                  const active = selected?.id === item.id;
                  const starred = study.cardsById[item.id]?.is_starred === 1;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`mora-lookup-result-row ${active ? 'is-active' : ''}`}
                      onClick={() => setSelected(item)}
                    >
                      <div className="mora-lookup-result-main">
                        <span className="mora-lookup-result-word">{item.word}</span>
                        {item.entryType === 'phrase' && (
                          <span className="mora-entry-badge">短语</span>
                        )}
                        {starred && <Star size={12} strokeWidth={2} className="mora-star-filled" />}
                      </div>
                      <span className="mora-lookup-result-zh">{item.defs[0]?.zh ?? ''}</span>
                    </button>
                  );
                })}
              </div>

              {selected && (
                <div className="mora-lookup-detail">
                  <div className="mora-lookup-head">
                    <div>
                      <strong className="mora-lookup-word">{selected.word}</strong>
                      <span className="mora-lookup-phonetic">
                        {accentMode === 'us' ? selected.phoneticUs : selected.phoneticUk}
                      </span>
                    </div>
                    <div className="mora-lookup-actions">
                      <button
                        type="button"
                        className="mora-icon-btn"
                        onClick={() =>
                          speakWordSample(selected.word, accentMode, {
                            targetType: 'word',
                            targetId: selected.numericId,
                          })
                        }
                        aria-label="播放发音"
                      >
                        <Volume2 size={16} strokeWidth={1.7} />
                      </button>
                      <button
                        type="button"
                        className={`mora-icon-btn ${study.cardsById[selected.id]?.is_starred === 1 ? 'is-active' : ''}`}
                        onClick={() => study.toggleStarWord(selected.id)}
                        title={
                          study.cardsById[selected.id]?.is_starred === 1
                            ? '移出生词本'
                            : '收藏到生词本'
                        }
                        aria-label="收藏"
                      >
                        <Star
                          size={16}
                          strokeWidth={1.7}
                          className={
                            study.cardsById[selected.id]?.is_starred === 1 ? 'mora-star-filled' : ''
                          }
                        />
                      </button>
                    </div>
                  </div>

                  <div className="mora-lookup-defs">
                    {selected.defs.map((d) => (
                      <div key={`${d.pos}-${d.zh}`} className="mora-def-row">
                        <span className="mora-def-pos">{d.pos}</span>
                        <span className="mora-def-zh">{d.zh}</span>
                      </div>
                    ))}
                  </div>

                  {selected.exampleEn && (
                    <div className="mora-lookup-example">
                      <p className="mora-example-en">{selected.exampleEn}</p>
                      {selected.exampleZh && (
                        <p className="mora-example-zh">{selected.exampleZh}</p>
                      )}
                    </div>
                  )}

                  <div className="mora-lookup-add-row">
                    {customBooks.length > 0 && (
                      <select
                        className="mora-select"
                        value={targetBookId}
                        onChange={(e) => setTargetBookId(e.target.value)}
                        aria-label="选择目标词本"
                      >
                        {customBooks.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      className="mora-subtle-btn"
                      onClick={() => void handleAddToCustomBook(selected)}
                    >
                      <Plus size={13} strokeWidth={1.8} />
                      <span>加入自建词本</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {localHits.length > 0 && (
            <div className="mora-lookup-byod">
              <span className="mora-section-eyebrow">扩展词典释义</span>
              {localHits.map((hit) => (
                <div key={`${hit.dictId}-${hit.headword}`} className="mora-lookup-byod-item">
                  <div className="mora-lookup-byod-head">
                    <strong>{hit.headword}</strong>
                    <span className="mora-list-meta">{hit.dictName}</span>
                  </div>
                  {hit.definitions.slice(0, 4).map((def) => (
                    <div
                      key={`${hit.dictId}-${def.pos ?? ''}-${def.text}`}
                      className="mora-def-row"
                    >
                      {def.pos && <span className="mora-def-pos">{def.pos}</span>}
                      <span className="mora-def-zh">{def.text}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
