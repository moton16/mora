import { auditThemeContrast, exportThemeJson } from '@mora/core/theme';
import { Check, Copy, Download, Palette, ShieldCheck, Sliders, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { SAMPLE_CUSTOM_THEME_JSON } from '../data/sampleWords.ts';
import { WALLPAPER_PRESETS } from '../theme/applyTheme.ts';
import {
  computeActiveGlassSolution,
  selectActiveTheme,
  selectActiveWallpaper,
  useMoraUiStore,
} from '../theme/useMoraUiStore.ts';

interface ThemeStudioViewProps {
  isDualPane: boolean;
}

const SWATCH_KEYS = [
  { key: 'bgCanvas', label: 'bgCanvas', desc: '画布底色' },
  { key: 'bgCard', label: 'bgCard', desc: '主词卡面' },
  { key: 'bgCardElevated', label: 'bgCardElevated', desc: '浮层抽屉' },
  { key: 'borderSubtle', label: 'borderSubtle', desc: '1px 描边' },
  { key: 'textPrimary', label: 'textPrimary', desc: '主词形字' },
  { key: 'textSecondary', label: 'textSecondary', desc: '音标副文' },
  { key: 'textMuted', label: 'textMuted', desc: '弱提示标' },
  { key: 'accentPrimary', label: 'accentPrimary', desc: '主强调色' },
  { key: 'statusGood', label: 'statusGood', desc: '认识 / 熟' },
  { key: 'statusHard', label: 'statusHard', desc: '模糊 / 脚手架' },
  { key: 'statusAgain', label: 'statusAgain', desc: '忘记 / 易忘' },
  { key: 'statusNew', label: 'statusNew', desc: '在学 / 新词' },
  { key: 'inkDefault', label: 'inkDefault', desc: '手写笔墨' },
] as const;

export function ThemeStudioView({ isDualPane }: ThemeStudioViewProps) {
  const themes = useMoraUiStore((s) => s.themes);
  const activeTheme = useMoraUiStore(selectActiveTheme);
  const activeWallpaper = useMoraUiStore(selectActiveWallpaper);
  const manualGlassAlpha = useMoraUiStore((s) => s.manualGlassAlpha);
  const syllableSplitEnabled = useMoraUiStore((s) => s.syllableSplitEnabled);

  const setThemeById = useMoraUiStore((s) => s.setThemeById);
  const setWallpaperId = useMoraUiStore((s) => s.setWallpaperId);
  const setManualGlassAlpha = useMoraUiStore((s) => s.setManualGlassAlpha);
  const importCustomTheme = useMoraUiStore((s) => s.importCustomTheme);
  const toggleSyllableSplit = useMoraUiStore((s) => s.toggleSyllableSplit);

  const [jsonDraft, setJsonDraft] = useState(() => exportThemeJson(activeTheme));
  const [importStatus, setImportStatus] = useState<{
    tone: 'ok' | 'warn' | 'err';
    messages: string[];
  } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setJsonDraft(exportThemeJson(activeTheme));
  }, [activeTheme]);

  const audit = auditThemeContrast(activeTheme);
  const glassSolution = computeActiveGlassSolution(activeTheme, activeWallpaper, manualGlassAlpha);

  const handleApplyJson = () => {
    const res = importCustomTheme(jsonDraft);
    if (!res.ok) {
      setImportStatus({ tone: 'err', messages: res.errors ?? ['主题校验失败'] });
      return;
    }
    if (res.warnings && res.warnings.length > 0) {
      setImportStatus({
        tone: 'warn',
        messages: ['主题已热加载，但检测到对比度提醒：', ...res.warnings],
      });
      return;
    }
    setImportStatus({
      tone: 'ok',
      messages: ['主题 JSON 校验与 WCAG 对比度审计全部通过，已实时热切换。'],
    });
  };

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(jsonDraft);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setImportStatus({ tone: 'warn', messages: ['剪贴板不可用，请直接全选文本框复制。'] });
    }
  };

  const handleDownloadJson = () => {
    const blob = new Blob([jsonDraft], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mora-theme-${activeTheme.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mora-studio-shell">
      <header className="mora-section-header">
        <div>
          <h1 className="mora-page-title">主题包与设计语言工作台</h1>
          <p className="mora-page-subtitle">
            跨 Android / 平板 / Windows 桌面共用的 Theme Token v1 规范与 WCAG 实时验算
          </p>
        </div>
        <button
          type="button"
          className={`mora-pill-btn ${syllableSplitEnabled ? 'is-active' : ''}`}
          onClick={toggleSyllableSplit}
        >
          音节切分 de·pos·it：{syllableSplitEnabled ? '开' : '关'}
        </button>
      </header>

      <section className="mora-theme-grid">
        {themes.map((theme) => {
          const isActive = theme.id === activeTheme.id;
          return (
            <button
              key={theme.id}
              type="button"
              className={`mora-theme-preset-card ${isActive ? 'is-active' : ''}`}
              onClick={() => setThemeById(theme.id)}
            >
              <div
                className="mora-theme-mini-preview"
                style={{
                  background: theme.colors.bgCanvas,
                  borderColor: theme.colors.borderSubtle,
                }}
              >
                <div
                  className="mora-theme-mini-card"
                  style={{
                    background: theme.colors.bgCard,
                    color: theme.colors.textPrimary,
                    borderColor: theme.colors.borderSubtle,
                    borderRadius: `${Math.min(12, theme.radius.card * 0.6)}px`,
                  }}
                >
                  <span style={{ fontFamily: theme.typography.fontSerif }}>de·pos·it</span>
                  <div className="mora-theme-mini-dots">
                    <span
                      className="mora-theme-mini-dot"
                      style={{ background: theme.colors.accentPrimary }}
                    />
                    <span
                      className="mora-theme-mini-dot"
                      style={{ background: theme.colors.statusGood }}
                    />
                    <span
                      className="mora-theme-mini-dot"
                      style={{ background: theme.colors.statusHard }}
                    />
                    <span
                      className="mora-theme-mini-dot"
                      style={{ background: theme.colors.statusAgain }}
                    />
                  </div>
                </div>
              </div>

              <div className="mora-theme-preset-meta">
                <div className="mora-theme-preset-title-row">
                  <strong>{theme.name}</strong>
                  <span className="mora-mono-chip">{theme.mode}</span>
                </div>
                <p className="mora-theme-preset-desc">{theme.description ?? `ID: ${theme.id}`}</p>
              </div>
            </button>
          );
        })}
      </section>

      <div className={`mora-studio-columns ${isDualPane ? 'is-dual' : ''}`}>
        <div className="mora-studio-col">
          <section className="mora-card-surface mora-studio-panel">
            <div className="mora-panel-head">
              <span className="mora-panel-title">
                <ShieldCheck size={15} strokeWidth={1.75} />
                <span>WCAG 2.1 对比度体检</span>
              </span>
              <span className={`mora-audit-pill ${audit.passed ? 'is-pass' : 'is-warn'}`}>
                {audit.passed ? '全项通过 AA' : '存在对比度提醒'}
              </span>
            </div>

            <div className="mora-audit-metrics">
              {audit.items.map((item) => (
                <div key={item.pair} className="mora-audit-metric-row">
                  <span className="mora-mono-text">{item.pair}</span>
                  <span className={`mora-metric-val ${item.pass ? 'is-pass' : 'is-warn'}`}>
                    {item.ratio.toFixed(2)}:1 (≥ {item.threshold.toFixed(1)})
                  </span>
                </div>
              ))}
            </div>
          </section>

          <section className="mora-card-surface mora-studio-panel">
            <div className="mora-panel-head">
              <span className="mora-panel-title">
                <Sliders size={15} strokeWidth={1.75} />
                <span>壁纸毛玻璃 · 最小蒙版 Alpha 实时求解</span>
              </span>
              {activeTheme.mode !== 'wallpaper-glass' && (
                <button
                  type="button"
                  className="mora-mini-btn"
                  onClick={() => setThemeById('glass-warm')}
                >
                  切到毛玻璃体验
                </button>
              )}
            </div>

            <div className="mora-wallpaper-grid">
              {WALLPAPER_PRESETS.map((wp) => (
                <button
                  key={wp.id}
                  type="button"
                  className={`mora-wp-btn ${activeWallpaper.id === wp.id ? 'is-active' : ''}`}
                  onClick={() => {
                    if (activeTheme.mode !== 'wallpaper-glass') {
                      setThemeById(wp.sample.avgLuma < 0.25 ? 'glass-dusk' : 'glass-warm');
                    }
                    setWallpaperId(wp.id);
                  }}
                >
                  <span className="mora-wp-swatch" style={{ background: wp.cssBackdrop }} />
                  <span className="mora-wp-name">{wp.name}</span>
                  <span className="mora-wp-sub">
                    p10={wp.sample.p10Luma.toFixed(2)} / p90={wp.sample.p90Luma.toFixed(2)}
                  </span>
                </button>
              ))}
            </div>

            {glassSolution && (
              <div className="mora-glass-readout">
                <div className="mora-glass-stats">
                  <div>
                    <span className="mora-stat-k">求解极性</span>
                    <strong className="mora-mono-text">{glassSolution.polarity}</strong>
                  </div>
                  <div>
                    <span className="mora-stat-k">最小安全 Alpha</span>
                    <strong className="mora-mono-text">
                      {Math.round(glassSolution.scrimAlpha * 100)}%
                    </strong>
                  </div>
                  <div>
                    <span className="mora-stat-k">极端局部对比度</span>
                    <strong
                      className={`mora-mono-text ${glassSolution.meetsFloor ? 'is-pass' : 'is-warn'}`}
                    >
                      {glassSolution.worstCaseContrast.toFixed(2)}:1
                    </strong>
                  </div>
                </div>

                <label className="mora-alpha-slider-row">
                  <span>手动试探蒙版 Alpha（重置即回到解析最优解）</span>
                  <div className="mora-slider-controls">
                    <input
                      type="range"
                      min={0.2}
                      max={0.92}
                      step={0.02}
                      value={manualGlassAlpha ?? glassSolution.scrimAlpha}
                      onChange={(e) => setManualGlassAlpha(Number(e.target.value))}
                    />
                    {manualGlassAlpha !== null && (
                      <button
                        type="button"
                        className="mora-mini-btn"
                        onClick={() => setManualGlassAlpha(null)}
                      >
                        自动求解
                      </button>
                    )}
                  </div>
                </label>
              </div>
            )}
          </section>

          <section className="mora-card-surface mora-studio-panel">
            <div className="mora-panel-head">
              <span className="mora-panel-title">
                <Palette size={15} strokeWidth={1.75} />
                <span>语义 Token 色板（13 色）</span>
              </span>
              <span className="mora-mono-chip">schemaVersion: 1</span>
            </div>

            <div className="mora-swatch-grid">
              {SWATCH_KEYS.map(({ key, label, desc }) => {
                const value = activeTheme.colors[key];
                return (
                  <div key={key} className="mora-swatch-item">
                    <span className="mora-swatch-chip" style={{ background: value }} />
                    <div className="mora-swatch-meta">
                      <span className="mora-swatch-name">{desc}</span>
                      <code className="mora-swatch-code">{label}</code>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>

        <div className="mora-studio-col">
          <section className="mora-card-surface mora-studio-panel mora-json-panel">
            <div className="mora-panel-head">
              <span className="mora-panel-title">Theme Token JSON v1 导入 / 导出</span>
              <div className="mora-json-actions">
                <button
                  type="button"
                  className="mora-mini-btn"
                  onClick={() => {
                    setJsonDraft(SAMPLE_CUSTOM_THEME_JSON);
                    setImportStatus(null);
                  }}
                >
                  载入外部示例包
                </button>
                <button
                  type="button"
                  className="mora-icon-pill"
                  onClick={handleCopyJson}
                  title="复制 JSON"
                >
                  {copied ? (
                    <Check size={14} strokeWidth={2} />
                  ) : (
                    <Copy size={14} strokeWidth={1.75} />
                  )}
                </button>
                <button
                  type="button"
                  className="mora-icon-pill"
                  onClick={handleDownloadJson}
                  title="下载 .json 主题文件"
                >
                  <Download size={14} strokeWidth={1.75} />
                </button>
              </div>
            </div>

            <p className="mora-panel-desc">
              直接修改下方 JSON（如改 <code>accentPrimary</code> 或 <code>radius.card</code>
              ）后点击热应用；由 Zod 白名单严格防注入并实时执行 WCAG 审计。
            </p>

            <textarea
              className="mora-json-editor"
              value={jsonDraft}
              onChange={(e) => setJsonDraft(e.target.value)}
              spellCheck={false}
              aria-label="Theme Token JSON 编辑器"
            />

            <div className="mora-json-footer">
              <button type="button" className="mora-btn mora-btn--accent" onClick={handleApplyJson}>
                <Upload size={15} strokeWidth={1.75} />
                <span>校验并热应用主题包</span>
              </button>
            </div>

            {importStatus && (
              <div className={`mora-status-banner mora-status-banner--${importStatus.tone}`}>
                {importStatus.messages.map((m) => (
                  <div key={m}>{m}</div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
