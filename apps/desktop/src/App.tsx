import { computeLayoutMetrics } from '@mora/core/layout';
import {
  BookOpen,
  EyeOff,
  Home,
  Keyboard,
  Monitor,
  Palette,
  SlidersHorizontal,
  Smartphone,
  Tablet,
  X,
} from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { useMoraHotkeys } from './hotkeys/useMoraHotkeys.ts';
import { applyThemeToCssVars, WALLPAPER_PRESETS } from './theme/applyTheme.ts';
import {
  computeActiveGlassSolution,
  selectActiveTheme,
  selectActiveWallpaper,
  useMoraUiStore,
  VIEWPORT_PRESETS,
} from './theme/useMoraUiStore.ts';
import { ContentInboxView } from './views/ContentInboxView.tsx';
import { HomeView } from './views/HomeView.tsx';
import { LearnView } from './views/LearnView.tsx';
import { ReviewView } from './views/ReviewView.tsx';
import { ThemeStudioView } from './views/ThemeStudioView.tsx';

const HOTKEY_ROWS = [
  ['1 – 4', 'Learn 选干扰项 / Review 评定（Again / Hard / Good）'],
  ['Q / W', '播放美音（US）/ 英音（UK）单词发音'],
  ['E', 'Review 呼出单句英文例句脚手架（自动按 Hard 防虚高）'],
  ['D', '揭晓页切换助记 Tab（词根 / 派生 / 搭配 / 辨析 / 笔记）'],
  ['F', 'Learn 标「熟」直接跳过'],
  ['P', '全局循环切换主题包（极简纸感 / 暗黑 / 毛玻璃）'],
  ['Esc', '退出输入框聚焦 / 关闭弹窗 / 返回首页'],
];

export function App() {
  const themes = useMoraUiStore((s) => s.themes);
  const activeTheme = useMoraUiStore(selectActiveTheme);
  const activeWallpaper = useMoraUiStore(selectActiveWallpaper);
  const manualGlassAlpha = useMoraUiStore((s) => s.manualGlassAlpha);
  const viewportId = useMoraUiStore((s) => s.viewportId);
  const showWorkbenchChrome = useMoraUiStore((s) => s.showWorkbenchChrome);
  const showHotkeysModal = useMoraUiStore((s) => s.showHotkeysModal);
  const route = useMoraUiStore((s) => s.route);
  const unreadAgentInbox = useMoraUiStore((s) => s.unreadAgentInbox);

  const setThemeById = useMoraUiStore((s) => s.setThemeById);
  const cycleTheme = useMoraUiStore((s) => s.cycleTheme);
  const setWallpaperId = useMoraUiStore((s) => s.setWallpaperId);
  const setViewportId = useMoraUiStore((s) => s.setViewportId);
  const toggleWorkbenchChrome = useMoraUiStore((s) => s.toggleWorkbenchChrome);
  const setShowHotkeysModal = useMoraUiStore((s) => s.setShowHotkeysModal);
  const setRoute = useMoraUiStore((s) => s.setRoute);

  const glassSolution = useMemo(
    () => computeActiveGlassSolution(activeTheme, activeWallpaper, manualGlassAlpha),
    [activeTheme, activeWallpaper, manualGlassAlpha],
  );

  useEffect(() => {
    applyThemeToCssVars(activeTheme, glassSolution);
  }, [activeTheme, glassSolution]);

  const globalHotkeys = useMemo(
    () => ({
      onP: cycleTheme,
      onQuestion: () => setShowHotkeysModal(!showHotkeysModal),
      onEsc: () => {
        if (showHotkeysModal) {
          setShowHotkeysModal(false);
        }
      },
    }),
    [cycleTheme, showHotkeysModal, setShowHotkeysModal],
  );

  useMoraHotkeys(globalHotkeys, showHotkeysModal);

  const viewport = VIEWPORT_PRESETS.find((v) => v.id === viewportId) ?? {
    id: 'tablet' as const,
    label: 'Android 平板横屏双栏',
    shortLabel: '平板双栏 1160',
    width: 1160,
    height: 760,
  };
  const layout = computeLayoutMetrics(viewport.width, viewport.height);
  const isGlass = activeTheme.mode === 'wallpaper-glass' && activeTheme.glass.enabled;
  const isStudyRoute = route === 'learn' || route === 'review';

  const navTab =
    route === 'content' ? 'content' : route === 'studio' ? 'studio' : ('home' as const);

  const frameStyle =
    viewportId === 'desktop'
      ? { width: '100%', minHeight: showWorkbenchChrome ? 'calc(100vh - 76px)' : '100vh' }
      : {
          width: `${viewport.width}px`,
          minHeight: `${viewport.height}px`,
        };

  return (
    <div className={`mora-preview-root ${isGlass ? 'is-glass' : ''}`}>
      {showWorkbenchChrome ? (
        <header className="mora-workbench-bar">
          <div className="mora-wb-brand">
            <span className="mora-logo-mark" aria-hidden="true">
              <span />
              <span />
            </span>
            <strong>Mora 词拍</strong>
            <span className="mora-wb-badge">UI & Theme v1 Preview</span>
          </div>

          <div className="mora-wb-group">
            {VIEWPORT_PRESETS.map((vp) => {
              const Icon =
                vp.id === 'compact' ? Smartphone : vp.id === 'desktop' ? Monitor : Tablet;
              return (
                <button
                  key={vp.id}
                  type="button"
                  className={`mora-wb-pill ${viewportId === vp.id ? 'is-active' : ''}`}
                  onClick={() => setViewportId(vp.id)}
                  title={vp.label}
                >
                  <Icon size={13} strokeWidth={1.8} />
                  <span>{vp.shortLabel}</span>
                </button>
              );
            })}
          </div>

          <div className="mora-wb-group">
            {themes.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`mora-wb-pill ${activeTheme.id === t.id ? 'is-active' : ''}`}
                onClick={() => setThemeById(t.id)}
              >
                {t.name}
              </button>
            ))}
          </div>

          {isGlass && (
            <div className="mora-wb-group">
              {WALLPAPER_PRESETS.map((wp) => (
                <button
                  key={wp.id}
                  type="button"
                  className={`mora-wb-wp-dot ${activeWallpaper.id === wp.id ? 'is-active' : ''}`}
                  style={{ background: wp.cssBackdrop }}
                  onClick={() => setWallpaperId(wp.id)}
                  title={`壁纸：${wp.name}`}
                />
              ))}
            </div>
          )}

          <div className="mora-wb-actions">
            <button
              type="button"
              className="mora-wb-icon-btn"
              onClick={() => setShowHotkeysModal(true)}
              title="快捷键一览 (?)"
            >
              <Keyboard size={15} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="mora-wb-icon-btn"
              onClick={toggleWorkbenchChrome}
              title="隐藏预览工具条进入沉浸体验"
            >
              <EyeOff size={15} strokeWidth={1.75} />
            </button>
          </div>
        </header>
      ) : (
        <button
          type="button"
          className="mora-restore-chrome-btn"
          onClick={toggleWorkbenchChrome}
          title="展开预览与主题切换工具条"
        >
          <SlidersHorizontal size={14} strokeWidth={1.8} />
          <span>预览控制条</span>
        </button>
      )}

      <main className={`mora-stage-outer ${viewportId === 'desktop' ? 'is-full' : ''}`}>
        <div
          className={`mora-app-frame mora-tier--${layout.tier} ${viewportId === 'desktop' ? 'is-desktop-full' : ''}`}
          style={{
            ...frameStyle,
            background: isGlass ? activeWallpaper.cssBackdrop : 'var(--mora-bg-canvas)',
          }}
        >
          {isGlass && <div className="mora-wallpaper-grain" aria-hidden="true" />}

          <div className={`mora-app-shell ${layout.isDualPane ? 'has-rail' : 'has-bottom-nav'}`}>
            {layout.isDualPane && (
              <nav className="mora-side-rail" aria-label="主导航">
                <button
                  type="button"
                  className="mora-rail-brand"
                  onClick={() => setRoute('home')}
                  title="Mora 词拍"
                >
                  <span className="mora-logo-mark" aria-hidden="true">
                    <span />
                    <span />
                  </span>
                </button>

                <div className="mora-rail-items">
                  <button
                    type="button"
                    className={`mora-nav-btn ${navTab === 'home' ? 'is-active' : ''}`}
                    onClick={() => setRoute('home')}
                    title="首页"
                  >
                    <Home size={19} strokeWidth={1.75} />
                    <span>首页</span>
                  </button>
                  <button
                    type="button"
                    className={`mora-nav-btn ${navTab === 'content' ? 'is-active' : ''}`}
                    onClick={() => setRoute('content')}
                    title="我的内容"
                  >
                    <span className="mora-nav-icon-wrap">
                      <BookOpen size={19} strokeWidth={1.75} />
                      {unreadAgentInbox && <span className="mora-calm-dot" aria-hidden="true" />}
                    </span>
                    <span>内容</span>
                  </button>
                  <button
                    type="button"
                    className={`mora-nav-btn ${navTab === 'studio' ? 'is-active' : ''}`}
                    onClick={() => setRoute('studio')}
                    title="主题与偏好"
                  >
                    <Palette size={19} strokeWidth={1.75} />
                    <span>主题</span>
                  </button>
                </div>

                <button
                  type="button"
                  className="mora-rail-kbd"
                  onClick={cycleTheme}
                  title="快速切主题 (快捷键 P)"
                >
                  P
                </button>
              </nav>
            )}

            <div className="mora-app-viewport">
              {route === 'home' && <HomeView isDualPane={layout.isDualPane} />}
              {route === 'learn' && <LearnView isDualPane={layout.isDualPane} />}
              {route === 'review' && <ReviewView isDualPane={layout.isDualPane} />}
              {route === 'content' && <ContentInboxView isDualPane={layout.isDualPane} />}
              {route === 'studio' && <ThemeStudioView isDualPane={layout.isDualPane} />}
            </div>

            {!layout.isDualPane && !isStudyRoute && (
              <nav className="mora-bottom-nav" aria-label="底部导航">
                <button
                  type="button"
                  className={`mora-nav-btn ${navTab === 'home' ? 'is-active' : ''}`}
                  onClick={() => setRoute('home')}
                >
                  <Home size={20} strokeWidth={1.75} />
                  <span>首页</span>
                </button>
                <button
                  type="button"
                  className={`mora-nav-btn ${navTab === 'content' ? 'is-active' : ''}`}
                  onClick={() => setRoute('content')}
                >
                  <span className="mora-nav-icon-wrap">
                    <BookOpen size={20} strokeWidth={1.75} />
                    {unreadAgentInbox && <span className="mora-calm-dot" aria-hidden="true" />}
                  </span>
                  <span>我的内容</span>
                </button>
                <button
                  type="button"
                  className={`mora-nav-btn ${navTab === 'studio' ? 'is-active' : ''}`}
                  onClick={() => setRoute('studio')}
                >
                  <Palette size={20} strokeWidth={1.75} />
                  <span>主题与偏好</span>
                </button>
              </nav>
            )}
          </div>
        </div>
      </main>

      {showHotkeysModal && (
        <div
          className="mora-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="桌面键盘快捷键一览"
        >
          <button
            type="button"
            className="mora-modal-scrim-btn"
            aria-label="关闭快捷键弹窗"
            onClick={() => setShowHotkeysModal(false)}
          />
          <div className="mora-modal-card">
            <header className="mora-modal-head">
              <strong>桌面全键盘快捷键（带焦点隔离防误触）</strong>
              <button
                type="button"
                className="mora-icon-pill"
                onClick={() => setShowHotkeysModal(false)}
              >
                <X size={15} strokeWidth={1.75} />
              </button>
            </header>
            <div className="mora-hotkey-table">
              {HOTKEY_ROWS.map(([key, desc]) => (
                <div key={key} className="mora-hotkey-row">
                  <kbd className="mora-kbd-badge">{key}</kbd>
                  <span>{desc}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
