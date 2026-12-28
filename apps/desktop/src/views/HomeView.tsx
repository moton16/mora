import { ArrowRight, BookOpen, Calendar, Plus, Sparkles } from 'lucide-react';
import { type GateZone, useMoraUiStore } from '../theme/useMoraUiStore.ts';

interface HomeViewProps {
  isDualPane: boolean;
}

const GATE_COPY: Record<
  GateZone,
  {
    label: string;
    badgeTone: 'good' | 'hard' | 'new';
    baseNew: number;
    reviewCount: number;
    reviewSub: string;
    gateReason: string;
    loadRatio: string;
  }
> = {
  green: {
    label: '绿区 · 负荷顺畅',
    badgeTone: 'good',
    baseNew: 20,
    reviewCount: 48,
    reviewSub: '全部为新鲜到期词 · 预计 12 分钟',
    gateReason: '7 日预测负荷 ρ = 0.58，新词满额开放',
    loadRatio: '58%',
  },
  yellow: {
    label: '黄区 · 温和减速',
    badgeTone: 'hard',
    baseNew: 10,
    reviewCount: 68,
    reviewSub: '含 9 个历史缓释词 · 预计 17 分钟',
    gateReason: '7 日预测负荷 ρ = 0.84，新词线性减速至 50%',
    loadRatio: '84%',
  },
  red: {
    label: '红区 · 积压缓释',
    badgeTone: 'new',
    baseNew: 0,
    reviewCount: 80,
    reviewSub: '含 24 个积压缓释 · 剩余积压预计 5 天消化完',
    gateReason: '断更恢复期自动压新词至 0，防高利贷滚雪球（可软覆盖）',
    loadRatio: '108%',
  },
};

export function HomeView({ isDualPane }: HomeViewProps) {
  const gateZone = useMoraUiStore((s) => s.gateZone);
  const manualNewBoost = useMoraUiStore((s) => s.manualNewBoost);
  const setGateZone = useMoraUiStore((s) => s.setGateZone);
  const addManualNewBoost = useMoraUiStore((s) => s.addManualNewBoost);
  const setRoute = useMoraUiStore((s) => s.setRoute);

  const info = GATE_COPY[gateZone];
  const effectiveNew = info.baseNew + manualNewBoost;

  const progressPct = 0.42;
  const radius = 58;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - progressPct);

  return (
    <div className={`mora-home ${isDualPane ? 'mora-home--dual' : ''}`}>
      <div className="mora-home-primary">
        <header className="mora-home-topbar">
          <div className="mora-book-chip">
            <BookOpen size={15} strokeWidth={1.75} />
            <span>考研 · CET-6 核心词书</span>
            <span className="mora-book-chip-meta">1,420 / 6,500</span>
          </div>
          <div className="mora-retention-pill" title="均衡甜点目标保留率">
            DR 0.87 · 均衡档
          </div>
        </header>

        <section className="mora-hero-card">
          <div className="mora-ring-wrap">
            <svg className="mora-progress-ring" width="144" height="144" viewBox="0 0 144 144">
              <title>今日记忆节拍进度</title>
              <circle className="mora-ring-track" cx="72" cy="72" r={radius} />
              <circle
                className="mora-ring-fill"
                cx="72"
                cy="72"
                r={radius}
                strokeDasharray={circumference}
                strokeDashoffset={dashOffset}
              />
            </svg>
            <div className="mora-ring-center">
              <div className="mora-ring-number">34</div>
              <div className="mora-ring-label">今日已拍词</div>
            </div>
          </div>

          <div className="mora-hero-copy">
            <div className="mora-hero-eyebrow">
              <Calendar size={13} strokeWidth={1.75} />
              <span>已保持温和节拍 19 天 · 预计还需 16 分钟</span>
            </div>
            <h2 className="mora-hero-quote">
              “按自己的拍子慢慢来，今天只管这 {info.reviewCount + effectiveNew} 个词。”
            </h2>
            <p className="mora-hero-sub">{info.gateReason}</p>
          </div>
        </section>

        <section className="mora-action-grid">
          <div className="mora-action-card">
            <div className="mora-action-meta">
              <span className="mora-action-kicker">LEARN · 新词渐进流</span>
              <span className={`mora-tone-dot mora-tone-dot--${info.badgeTone}`} />
            </div>

            <div className="mora-action-count-row">
              <span className="mora-action-count">{effectiveNew}</span>
              <span className="mora-action-unit">词待学</span>
            </div>

            <p className="mora-action-caption">
              {effectiveNew === 0
                ? '闸门保护中：先稳稳消化缓释复习，不新增明天的债务。'
                : '3 阶渐进 + 词族防串台，每组 10 词毕业再写 1 条 FSRS 记录。'}
            </p>

            <div className="mora-action-footer">
              <button
                type="button"
                className="mora-btn mora-btn--primary"
                onClick={() => setRoute('learn')}
              >
                <span>{effectiveNew === 0 ? '体验新词流' : '开始学新词'}</span>
                <ArrowRight size={16} strokeWidth={1.75} />
              </button>

              {gateZone === 'red' && (
                <button
                  type="button"
                  className="mora-btn mora-btn--ghost"
                  onClick={() => addManualNewBoost(5)}
                >
                  <Plus size={14} strokeWidth={2} />
                  <span>仍要学 +5</span>
                </button>
              )}
            </div>
          </div>

          <div className="mora-action-card mora-action-card--review">
            <div className="mora-action-meta">
              <span className="mora-action-kicker">REVIEW · 双池防饿死队列</span>
              <span className="mora-pill-subtle">3 新鲜 : 1 缓释</span>
            </div>

            <div className="mora-action-count-row">
              <span className="mora-action-count">{info.reviewCount}</span>
              <span className="mora-action-unit">词今日上限</span>
            </div>

            <p className="mora-action-caption">{info.reviewSub}</p>

            <div className="mora-action-footer">
              <button
                type="button"
                className="mora-btn mora-btn--accent"
                onClick={() => setRoute('review')}
              >
                <span>开始今日复习</span>
                <ArrowRight size={16} strokeWidth={1.75} />
              </button>
            </div>
          </div>
        </section>
      </div>

      <aside className="mora-home-secondary">
        <div className="mora-panel-card">
          <div className="mora-panel-head">
            <span className="mora-panel-title">动态新词闸门演示</span>
            <span className="mora-mono-chip">ρ = {info.loadRatio}</span>
          </div>
          <p className="mora-panel-desc">
            切换不同复习负荷区间，直观检验首页如何诚实呈现积压却绝不制造红色数字焦虑：
          </p>
          <div className="mora-segmented">
            {(['green', 'yellow', 'red'] as const).map((zone) => (
              <button
                key={zone}
                type="button"
                className={`mora-segmented-btn ${gateZone === zone ? 'is-active' : ''}`}
                onClick={() => setGateZone(zone)}
              >
                {zone === 'green' ? '绿区' : zone === 'yellow' ? '黄区' : '红区'}
              </button>
            ))}
          </div>
        </div>

        <div className="mora-panel-card">
          <div className="mora-panel-head">
            <span className="mora-panel-title">
              <Sparkles size={14} strokeWidth={1.75} />
              <span>Agent 轻收件箱</span>
            </span>
            <span className="mora-agent-tag">1 篇未读短文</span>
          </div>
          <p className="mora-panel-desc">
            已将近 7 天易忘的 <code>deposit / subtle / compose / ubiquitous</code>{' '}
            编织为巩固短文，支持点词查义。
          </p>
          <button
            type="button"
            className="mora-btn mora-btn--ghost mora-btn--full"
            onClick={() => setRoute('content')}
          >
            前往「我的内容」阅读
          </button>
        </div>
      </aside>
    </div>
  );
}
