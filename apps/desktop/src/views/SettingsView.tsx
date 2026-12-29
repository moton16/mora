import { auditThemeContrast, exportThemeJson } from '@mora/core/theme';
import { ArrowLeft, Check, ChevronRight, Copy, Upload } from 'lucide-react';
import { useMemo, useState } from 'react';
import { SAMPLE_CUSTOM_THEME_JSON } from '../data/sampleWords.ts';
import { WALLPAPER_PRESETS } from '../theme/applyTheme.ts';
import {
  computeActiveGlassSolution,
  type MemoryPace,
  selectActiveTheme,
  selectActiveWallpaper,
  useMoraUiStore,
} from '../theme/useMoraUiStore.ts';

const PACE_OPTIONS: readonly { id: MemoryPace; label: string }[] = [
  { id: 'relaxed', label: '轻松' },
  { id: 'balanced', label: '均衡' },
  { id: 'solid', label: '扎实' },
] as const;

const GROUP_OPTIONS = [10, 15, 20] as const;

export function SettingsView() {
  const themes = useMoraUiStore((s) => s.themes);
  const activeTheme = useMoraUiStore(selectActiveTheme);
  const activeWallpaper = useMoraUiStore(selectActiveWallpaper);
  const manualGlassAlpha = useMoraUiStore((s) => s.manualGlassAlpha);
  const accentMode = useMoraUiStore((s) => s.accentMode);
  const showSyllablesOnReveal = useMoraUiStore((s) => s.showSyllablesOnReveal);
  const fontStyle = useMoraUiStore((s) => s.fontStyle);
  const wordSize = useMoraUiStore((s) => s.wordSize);
  const groupSize = useMoraUiStore((s) => s.groupSize);
  const memoryPace = useMoraUiStore((s) => s.memoryPace);

  const setThemeById = useMoraUiStore((s) => s.setThemeById);
  const setWallpaperId = useMoraUiStore((s) => s.setWallpaperId);
  const setManualGlassAlpha = useMoraUiStore((s) => s.setManualGlassAlpha);
  const importCustomTheme = useMoraUiStore((s) => s.importCustomTheme);
  const setAccentMode = useMoraUiStore((s) => s.setAccentMode);
  const toggleSyllablesOnReveal = useMoraUiStore((s) => s.toggleSyllablesOnReveal);
  const setFontStyle = useMoraUiStore((s) => s.setFontStyle);
  const setWordSize = useMoraUiStore((s) => s.setWordSize);
  const setGroupSize = useMoraUiStore((s) => s.setGroupSize);
  const setMemoryPace = useMoraUiStore((s) => s.setMemoryPace);
  const setShowHotkeysModal = useMoraUiStore((s) => s.setShowHotkeysModal);

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [jsonInput, setJsonInput] = useState(SAMPLE_CUSTOM_THEME_JSON);
  const [importFeedback, setImportFeedback] = useState<{
    kind: 'ok' | 'error';
    lines: string[];
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const isGlass = activeTheme.mode === 'wallpaper-glass' && activeTheme.glass.enabled;
  const audit = useMemo(() => auditThemeContrast(activeTheme), [activeTheme]);
  const glassSolution = useMemo(
    () => computeActiveGlassSolution(activeTheme, activeWallpaper, manualGlassAlpha),
    [activeTheme, activeWallpaper, manualGlassAlpha],
  );

  const handleImport = () => {
    const res = importCustomTheme(jsonInput);
    if (!res.ok) {
      setImportFeedback({ kind: 'error', lines: res.errors ?? ['主题格式有误'] });
      return;
    }
    setImportFeedback({
      kind: 'ok',
      lines:
        res.warnings && res.warnings.length > 0
          ? ['已应用主题包，存在对比度提醒：', ...res.warnings]
          : ['主题包校验通过，已切换生效。'],
    });
  };

  const handleCopyCurrent = async () => {
    const text = exportThemeJson(activeTheme);
    setJsonInput(text);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  if (advancedOpen) {
    return (
      <div className="mora-page-container">
        <header className="mora-page-header is-subpage">
          <button
            type="button"
            className="mora-icon-btn"
            onClick={() => setAdvancedOpen(false)}
            aria-label="返回设置"
          >
            <ArrowLeft size={18} strokeWidth={1.7} />
          </button>
          <h1 className="mora-page-title">自定义主题包</h1>
        </header>

        <div className="mora-settings-stack">
          <section className="mora-surface-card mora-adv-section">
            <div className="mora-adv-head">
              <strong>对比度校验（WCAG AA）</strong>
              <span className={`mora-audit-badge ${audit.passed ? 'is-pass' : 'is-warn'}`}>
                {audit.passed ? '全部通过' : '需调整'}
              </span>
            </div>
            <div className="mora-audit-grid">
              {audit.items.map((item) => (
                <div key={item.pair} className="mora-audit-item">
                  <span>{item.pair}</span>
                  <strong className={item.pass ? 'is-pass' : 'is-warn'}>{item.ratio}:1</strong>
                </div>
              ))}
            </div>

            {isGlass && glassSolution && (
              <div className="mora-alpha-control">
                <div className="mora-alpha-head">
                  <span>磨砂蒙层透明度</span>
                  <strong>{Math.round(glassSolution.scrimAlpha * 100)}%</strong>
                </div>
                <input
                  type="range"
                  min={0.36}
                  max={0.88}
                  step={0.02}
                  value={manualGlassAlpha ?? glassSolution.scrimAlpha}
                  onChange={(e) => setManualGlassAlpha(Number(e.target.value))}
                  aria-label="磨砂蒙层透明度"
                />
                {manualGlassAlpha !== null && (
                  <button
                    type="button"
                    className="mora-subtle-btn"
                    onClick={() => setManualGlassAlpha(null)}
                  >
                    恢复自动计算
                  </button>
                )}
              </div>
            )}
          </section>

          <section className="mora-surface-card mora-adv-section">
            <div className="mora-adv-head">
              <strong>导入 / 导出 JSON（Schema v1）</strong>
              <div className="mora-adv-actions">
                <button type="button" className="mora-subtle-btn" onClick={handleCopyCurrent}>
                  <Copy size={13} strokeWidth={1.7} />
                  <span>{copied ? '已复制' : '导出当前'}</span>
                </button>
                <button
                  type="button"
                  className="mora-subtle-btn"
                  onClick={() => {
                    setJsonInput(SAMPLE_CUSTOM_THEME_JSON);
                    setImportFeedback(null);
                  }}
                >
                  填入示例
                </button>
              </div>
            </div>

            <textarea
              className="mora-json-editor"
              rows={11}
              value={jsonInput}
              onChange={(e) => setJsonInput(e.target.value)}
              spellCheck={false}
            />

            <div className="mora-adv-footer">
              <button type="button" className="mora-primary-btn" onClick={handleImport}>
                <Upload size={14} strokeWidth={1.7} />
                <span>校验并导入主题</span>
              </button>
            </div>

            {importFeedback && (
              <div className={`mora-import-feedback is-${importFeedback.kind}`}>
                {importFeedback.lines.map((line) => (
                  <div key={line}>{line}</div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    );
  }

  return (
    <div className="mora-page-container">
      <header className="mora-page-header">
        <h1 className="mora-page-title">外观与设置</h1>
      </header>

      <div className="mora-settings-stack">
        <section className="mora-surface-card mora-appearance-card" aria-label="主题外观">
          <div className="mora-theme-swatches">
            {themes.map((theme) => {
              const active = theme.id === activeTheme.id;
              const swatchBg =
                theme.mode === 'wallpaper-glass'
                  ? theme.id === 'glass-dusk'
                    ? 'linear-gradient(135deg, #27374d 0%, #151c27 100%)'
                    : 'linear-gradient(135deg, #ece5d8 0%, #9db0a6 100%)'
                  : theme.colors.bgCanvas;
              return (
                <button
                  key={theme.id}
                  type="button"
                  className={`mora-swatch-btn ${active ? 'is-active' : ''}`}
                  onClick={() => setThemeById(theme.id)}
                >
                  <span className="mora-swatch-circle" style={{ background: swatchBg }}>
                    {active && (
                      <span className="mora-swatch-check">
                        <Check size={12} strokeWidth={2.4} />
                      </span>
                    )}
                  </span>
                  <span className="mora-swatch-name">{theme.name}</span>
                </button>
              );
            })}
          </div>

          {isGlass && (
            <div className="mora-wallpaper-row">
              <span className="mora-row-label">背景光影</span>
              <div className="mora-wp-dots">
                {WALLPAPER_PRESETS.map((wp) => (
                  <button
                    key={wp.id}
                    type="button"
                    className={`mora-wp-dot ${activeWallpaper.id === wp.id ? 'is-active' : ''}`}
                    style={{ background: wp.cssBackdrop }}
                    onClick={() => setWallpaperId(wp.id)}
                    title={wp.name}
                    aria-label={wp.name}
                  />
                ))}
              </div>
            </div>
          )}
        </section>

        <section className="mora-surface-card mora-grouped-list" aria-label="排版设置">
          <div className="mora-setting-row">
            <span className="mora-row-label">词头字体</span>
            <div className="mora-seg-control">
              <button
                type="button"
                className={fontStyle === 'sans' ? 'is-active' : ''}
                onClick={() => setFontStyle('sans')}
              >
                现代
              </button>
              <button
                type="button"
                className={fontStyle === 'serif' ? 'is-active' : ''}
                onClick={() => setFontStyle('serif')}
              >
                书卷
              </button>
            </div>
          </div>

          <div className="mora-setting-row">
            <span className="mora-row-label">词头字号</span>
            <div className="mora-seg-control">
              <button
                type="button"
                className={wordSize === 'normal' ? 'is-active' : ''}
                onClick={() => setWordSize('normal')}
              >
                标准
              </button>
              <button
                type="button"
                className={wordSize === 'large' ? 'is-active' : ''}
                onClick={() => setWordSize('large')}
              >
                偏大
              </button>
            </div>
          </div>
        </section>

        <section className="mora-surface-card mora-grouped-list" aria-label="学习偏好">
          <div className="mora-setting-row">
            <span className="mora-row-label">默认发音</span>
            <div className="mora-seg-control">
              <button
                type="button"
                className={accentMode === 'us' ? 'is-active' : ''}
                onClick={() => setAccentMode('us')}
              >
                美音
              </button>
              <button
                type="button"
                className={accentMode === 'uk' ? 'is-active' : ''}
                onClick={() => setAccentMode('uk')}
              >
                英音
              </button>
            </div>
          </div>

          <div className="mora-setting-row">
            <span className="mora-row-label">揭晓时拆分音节</span>
            <button
              type="button"
              role="switch"
              aria-checked={showSyllablesOnReveal}
              className={`mora-switch ${showSyllablesOnReveal ? 'is-on' : ''}`}
              onClick={toggleSyllablesOnReveal}
            >
              <span className="mora-switch-thumb" />
            </button>
          </div>

          <div className="mora-setting-row">
            <span className="mora-row-label">每组词数</span>
            <div className="mora-seg-control">
              {GROUP_OPTIONS.map((n) => (
                <button
                  key={n}
                  type="button"
                  className={groupSize === n ? 'is-active' : ''}
                  onClick={() => setGroupSize(n)}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>

          <div className="mora-setting-row">
            <span className="mora-row-label">复习节奏</span>
            <div className="mora-seg-control">
              {PACE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={memoryPace === opt.id ? 'is-active' : ''}
                  onClick={() => setMemoryPace(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </section>

        <section className="mora-surface-card mora-grouped-list" aria-label="更多设置">
          <button type="button" className="mora-list-row" onClick={() => setShowHotkeysModal(true)}>
            <span>键盘快捷键</span>
            <ChevronRight size={15} strokeWidth={1.65} className="mora-list-meta" />
          </button>

          <button type="button" className="mora-list-row" onClick={() => setAdvancedOpen(true)}>
            <span>自定义主题包</span>
            <span className="mora-list-row-right">
              <span className="mora-list-meta">导入 / 校验</span>
              <ChevronRight size={15} strokeWidth={1.65} />
            </span>
          </button>
        </section>
      </div>
    </div>
  );
}
