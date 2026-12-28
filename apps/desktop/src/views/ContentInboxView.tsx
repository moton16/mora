import {
  BookMarked,
  Check,
  FileText,
  Headphones,
  NotebookPen,
  PenLine,
  RotateCcw,
  Sparkles,
  Volume2,
} from 'lucide-react';
import { useState } from 'react';
import {
  DEFAULT_SAMPLE_WORD,
  SAMPLE_AUDIT_LOG,
  SAMPLE_CONSOLIDATION_ARTICLE,
  SAMPLE_WORDS,
} from '../data/sampleWords.ts';
import { speakWordSample } from '../hotkeys/useMoraHotkeys.ts';
import { useMoraUiStore } from '../theme/useMoraUiStore.ts';

interface ContentInboxViewProps {
  isDualPane: boolean;
}

export function ContentInboxView({ isDualPane }: ContentInboxViewProps) {
  const unreadInbox = useMoraUiStore((s) => s.unreadAgentInbox);
  const markInboxRead = useMoraUiStore((s) => s.markInboxRead);

  const [selectedWordId, setSelectedWordId] = useState<string>('b:1042');
  const [reverted, setReverted] = useState(false);

  const selectedWord = SAMPLE_WORDS.find((w) => w.id === selectedWordId) ?? DEFAULT_SAMPLE_WORD;

  return (
    <div className={`mora-content-shell ${isDualPane ? 'is-dual' : ''}`}>
      <div className="mora-content-main">
        <header className="mora-section-header">
          <div>
            <h1 className="mora-page-title">我的内容</h1>
            <p className="mora-page-subtitle">随身听、听写画板、词单与 Agent 巩固短文轻收件箱</p>
          </div>
        </header>

        <section className="mora-tool-cards">
          <div className="mora-card-surface mora-tool-card">
            <div className="mora-tool-icon">
              <Headphones size={18} strokeWidth={1.75} />
            </div>
            <div>
              <div className="mora-tool-title">离线随身听</div>
              <div className="mora-tool-sub">纯被动磨耳朵 · 绝不改写 FSRS · Media3 锁屏保活</div>
            </div>
          </div>

          <div className="mora-card-surface mora-tool-card">
            <div className="mora-tool-icon">
              <PenLine size={18} strokeWidth={1.75} />
            </div>
            <div>
              <div className="mora-tool-title">原笔迹听写画板</div>
              <div className="mora-tool-sub">手写默写 + 左 60% 原笔迹 / 右 40% 标准拼写自核</div>
            </div>
          </div>
        </section>

        <section className="mora-card-surface mora-article-card">
          <div className="mora-article-head">
            <div>
              <div className="mora-article-eyebrow">
                <Sparkles size={13} strokeWidth={1.75} />
                <span>Agent 巩固短文</span>
                <span className="mora-source-badge">{SAMPLE_CONSOLIDATION_ARTICLE.origin}</span>
                <span>· {SAMPLE_CONSOLIDATION_ARTICLE.createdAt}</span>
              </div>
              <h2 className="mora-article-title">{SAMPLE_CONSOLIDATION_ARTICLE.title}</h2>
              <p className="mora-article-sub">{SAMPLE_CONSOLIDATION_ARTICLE.subtitle}</p>
            </div>

            <button
              type="button"
              className={`mora-pill-btn ${!unreadInbox ? 'is-active' : ''}`}
              onClick={markInboxRead}
            >
              <Check size={14} strokeWidth={2} />
              <span>{unreadInbox ? '标记已读' : '已读'}</span>
            </button>
          </div>

          <div className="mora-article-body">
            {SAMPLE_CONSOLIDATION_ARTICLE.paragraphs.map((segs) => {
              const paraKey = segs
                .map((s) => s.text)
                .join('')
                .slice(0, 24);
              return (
                <p key={paraKey} className="mora-article-para">
                  {segs.map((seg) =>
                    seg.wordId ? (
                      <button
                        key={`${paraKey}-${seg.wordId}`}
                        type="button"
                        className={`mora-inline-word ${selectedWordId === seg.wordId ? 'is-selected' : ''}`}
                        onClick={() => {
                          if (seg.wordId) setSelectedWordId(seg.wordId);
                        }}
                      >
                        {seg.text}
                      </button>
                    ) : (
                      <span key={`${paraKey}-${seg.text.slice(0, 16)}`}>{seg.text}</span>
                    ),
                  )}
                </p>
              );
            })}
          </div>
          <div className="mora-article-foot">
            点击带虚下划线的目标词，可在{isDualPane ? '右栏' : '下方'}即时查义与听发音
          </div>
        </section>

        <section className="mora-card-surface mora-audit-card">
          <div className="mora-audit-head">
            <div className="mora-audit-title-row">
              <FileText size={15} strokeWidth={1.75} />
              <span>Agent 操作审计日志（乐观直通）</span>
              <span className="mora-mono-chip">{SAMPLE_AUDIT_LOG.time}</span>
            </div>

            <button
              type="button"
              className={`mora-btn ${reverted ? 'mora-btn--ghost' : 'mora-btn--soft-hard'}`}
              onClick={() => setReverted((v) => !v)}
            >
              <RotateCcw size={14} strokeWidth={1.75} />
              <span>{reverted ? '已撤回（可重试）' : '一键撤回'}</span>
            </button>
          </div>
          <p className={`mora-audit-summary ${reverted ? 'is-reverted' : ''}`}>
            {SAMPLE_AUDIT_LOG.summary}
          </p>
          <div className="mora-audit-detail">{SAMPLE_AUDIT_LOG.detail}</div>
        </section>

        <section className="mora-card-surface mora-list-card">
          <div className="mora-list-row">
            <BookMarked size={16} strokeWidth={1.75} />
            <span className="mora-list-name">在学词书 · 考研 & CET-6</span>
            <span className="mora-list-meta">6,500 词</span>
          </div>
          <div className="mora-list-row">
            <NotebookPen size={16} strokeWidth={1.75} />
            <span className="mora-list-name">个人 Markdown 笔记与 Obsidian 归档</span>
            <span className="mora-list-meta">148 条</span>
          </div>
        </section>
      </div>

      <aside className="mora-content-side">
        <div className="mora-card-surface mora-lookup-drawer">
          <div className="mora-lookup-head">
            <div>
              <div className="mora-lookup-kicker">点词即时查义</div>
              <div className="mora-lookup-word">{selectedWord.syllables}</div>
            </div>
            <button
              type="button"
              className="mora-icon-pill"
              onClick={() => speakWordSample(selectedWord.word, 'us')}
              title="朗读美音"
            >
              <Volume2 size={15} strokeWidth={1.75} />
            </button>
          </div>

          <div className="mora-lookup-ipa">
            <span>US {selectedWord.phoneticUs}</span>
            <span>·</span>
            <span>UK {selectedWord.phoneticUk}</span>
          </div>

          <div className="mora-lookup-defs">
            {selectedWord.defs.map((d) => (
              <div key={`${d.pos}-${d.zh}`} className="mora-def-row">
                <span className="mora-def-pos">{d.pos}</span>
                <span className="mora-def-zh">{d.zh}</span>
              </div>
            ))}
          </div>

          <div className="mora-lookup-etym">
            <div className="mora-etym-head">
              <span className="mora-mono-chip">{selectedWord.etymology.origin}</span>
              {selectedWord.etymology.source === 'agent' && (
                <span className="mora-source-badge">Agent</span>
              )}
            </div>
            <p className="mora-etym-chain">{selectedWord.etymology.chain}</p>
          </div>
        </div>
      </aside>
    </div>
  );
}
