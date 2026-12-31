import { computeLayoutMetrics } from '@mora/core/layout';
import {
  BookOpen,
  Home,
  Monitor,
  Search,
  Settings,
  SlidersHorizontal,
  Smartphone,
  Tablet,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BrandMark } from './components/BrandMark.tsx';
import { GlobalLookupModal } from './components/GlobalLookupModal.tsx';
import { DataDirSetupScreen, OnboardingModal, StudyPlanModal } from './components/SetupModals.tsx';
import { useMoraStudyStore } from './engine/useMoraStudyStore.ts';
import { useMoraHotkeys } from './hotkeys/useMoraHotkeys.ts';
import { isTauriRuntime } from './platform/tauriBridge.ts';
import { applyThemeToCssVars } from './theme/applyTheme.ts';
import {
  computeActiveGlassSolution,
  type LoadState,
  selectActiveTheme,
  selectActiveWallpaper,
  useMoraUiStore,
  VIEWPORT_PRESETS,
} from './theme/useMoraUiStore.ts';
import { ContentInboxView } from './views/ContentInboxView.tsx';
import { DictationView } from './views/DictationView.tsx';
import { HomeView } from './views/HomeView.tsx';
import { LearnView } from './views/LearnView.tsx';
import { ReviewView } from './views/ReviewView.tsx';
import { SettingsView } from './views/SettingsView.tsx';
import { StatsView } from './views/StatsView.tsx';
import { WalkmanView } from './views/WalkmanView.tsx';

const HOTKEY_ROWS = [
  ['Ctrl+K', '全局查词（内置词库、短语、自定义词与扩展词典）'],
  [
    '1 / 2 / 3',
    '复习：忘记了 / 模糊 / 认识（新学 2–3 阶：1 不认识 / 3 认识；揭晓后：1 记错了 / 3 下一词）',
  ],
  ['1 – 4', '新学 1 阶四选一'],
  ['Space / Enter', '看答案 / 下一词'],
  ['Q / W', '美音 / 英音发音'],
  ['E', '提示一句例句（或提示中文）'],
  ['D', '揭晓后切换助记标签'],
  ['F', '标为熟词'],
  ['S', '展开或收起悬浮手写草稿'],
  ['P', '切换主题'],
  ['Esc', '关闭浮层或返回首页'],
];

const LOAD_SCENARIOS: readonly { id: LoadState; label: string }[] = [
  { id: 'normal', label: '常规' },
  { id: 'busy', label: '偏多' },
  { id: 'backlog', label: '积压' },
] as const;

export function App() {
  const themes = useMoraUiStore((s) => s.themes);
  const activeTheme = useMoraUiStore(selectActiveTheme);
  const activeWallpaper = useMoraUiStore(selectActiveWallpaper);
  const manualGlassAlpha = useMoraUiStore((s) => s.manualGlassAlpha);
  const viewportId = useMoraUiStore((s) => s.viewportId);
  const showPreviewDock = useMoraUiStore((s) => s.showPreviewDock);
  const showHotkeysModal = useMoraUiStore((s) => s.showHotkeysModal);
  const showLookupModal = useMoraUiStore((s) => s.showLookupModal);
  const showPlanModal = useMoraUiStore((s) => s.showPlanModal);
  const route = useMoraUiStore((s) => s.route);
  const unreadArticle = useMoraUiStore((s) => s.unreadArticle);
  const loadState = useMoraUiStore((s) => s.loadState);
  const memoryPace = useMoraUiStore((s) => s.memoryPace);
  const groupSize = useMoraUiStore((s) => s.groupSize);
  const dailyNewGoal = useMoraUiStore((s) => s.dailyNewGoal);
  const dailyReviewCap = useMoraUiStore((s) => s.dailyReviewCap);
  const freeStudyMode = useMoraUiStore((s) => s.freeStudyMode);
  const wordOrder = useMoraUiStore((s) => s.wordOrder);
  const onboardingCompleted = useMoraUiStore((s) => s.onboardingCompleted);
  const fontStyle = useMoraUiStore((s) => s.fontStyle);
  const wordSize = useMoraUiStore((s) => s.wordSize);
  const reducedMotion = useMoraUiStore((s) => s.reducedMotion);

  const syncStudyPreferences = useMoraStudyStore((s) => s.syncPreferences);
  const bootstrapDesktop = useMoraStudyStore((s) => s.bootstrapDesktop);
  const runtimeMode = useMoraStudyStore((s) => s.runtimeMode);
  const bootstrapped = useMoraStudyStore((s) => s.bootstrapped);
  const realArticles = useMoraStudyStore((s) => s.articles);
  const isNativeDesktop = isTauriRuntime();

  useEffect(() => {
    void bootstrapDesktop();
  }, [bootstrapDesktop]);

  useEffect(() => {
    syncStudyPreferences(loadState, memoryPace, groupSize, {
      dailyNewGoal,
      dailyReviewCap,
      freeStudyMode,
      wordOrder,
    });
  }, [
    loadState,
    memoryPace,
    groupSize,
    dailyNewGoal,
    dailyReviewCap,
    freeStudyMode,
    wordOrder,
    syncStudyPreferences,
  ]);

  const setThemeById = useMoraUiStore((s) => s.setThemeById);
  const cycleTheme = useMoraUiStore((s) => s.cycleTheme);
  const setViewportId = useMoraUiStore((s) => s.setViewportId);
  const setShowPreviewDock = useMoraUiStore((s) => s.setShowPreviewDock);
  const setShowHotkeysModal = useMoraUiStore((s) => s.setShowHotkeysModal);
  const setShowLookupModal = useMoraUiStore((s) => s.setShowLookupModal);
  const setShowPlanModal = useMoraUiStore((s) => s.setShowPlanModal);
  const setRoute = useMoraUiStore((s) => s.setRoute);
  const setLoadState = useMoraUiStore((s) => s.setLoadState);

  const frameRef = useRef<HTMLDivElement | null>(null);
  const [measured, setMeasured] = useState({ width: 1280, height: 800 });

  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;

    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setMeasured({ width: Math.round(rect.width), height: Math.round(rect.height) });
      }
    };

    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const glassSolution = useMemo(
    () => computeActiveGlassSolution(activeTheme, activeWallpaper, manualGlassAlpha),
    [activeTheme, activeWallpaper, manualGlassAlpha],
  );

  useEffect(() => {
    applyThemeToCssVars(activeTheme, glassSolution, { fontStyle, wordSize, reducedMotion });
  }, [activeTheme, glassSolution, fontStyle, wordSize, reducedMotion]);

  const anyModalOpen = showHotkeysModal || showLookupModal || showPlanModal;

  const globalHotkeys = useMemo(
    () => ({
      onP: cycleTheme,
      onLookup: () => setShowLookupModal(!showLookupModal),
      onQuestion: () => setShowHotkeysModal(!showHotkeysModal),
      onEsc: () => {
        if (showLookupModal) {
          setShowLookupModal(false);
        } else if (showPlanModal) {
          setShowPlanModal(false);
        } else if (showHotkeysModal) {
          setShowHotkeysModal(false);
        } else if (showPreviewDock) {
          setShowPreviewDock(false);
        }
      },
    }),
    [
      cycleTheme,
      showLookupModal,
      setShowLookupModal,
      showPlanModal,
      setShowPlanModal,
      showHotkeysModal,
      setShowHotkeysModal,
      showPreviewDock,
      setShowPreviewDock,
    ],
  );

  useMoraHotkeys(globalHotkeys, anyModalOpen);

  const viewport =
    VIEWPORT_PRESETS.find((v) => v.id === viewportId) ?? VIEWPORT_PRESETS[3] ?? VIEWPORT_PRESETS[0];

  const effectiveWidth =
    viewportId === 'desktop' ? measured.width : (viewport?.width ?? measured.width);
  const effectiveHeight =
    viewportId === 'desktop' ? measured.height : (viewport?.height ?? measured.height);

  const layout = computeLayoutMetrics(effectiveWidth, effectiveHeight);
  const isGlass = activeTheme.mode === 'wallpaper-glass' && activeTheme.glass.enabled;
  const isStudyRoute =
    route === 'learn' || route === 'review' || route === 'walkman' || route === 'dictation';
  const isCompact = layout.tier === 'compact';
  const hasUnreadDot =
    runtimeMode === 'tauri-db'
      ? realArticles.some((a) => !a.isRead)
      : realArticles.length > 0
        ? realArticles.some((a) => !a.isRead)
        : unreadArticle;

  const navTab =
    route === 'content' ? 'content' : route === 'settings' ? 'settings' : ('home' as const);

  const frameStyle =
    viewportId === 'desktop'
      ? { width: '100%', height: '100dvh' }
      : {
          width: `min(${viewport?.width ?? 390}px, calc(100vw - 32px))`,
          height: `min(${viewport?.height ?? 844}px, calc(100dvh - 32px))`,
        };

  const showSetupScreen =
    isNativeDesktop &&
    bootstrapped &&
    (runtimeMode === 'tauri-setup' || runtimeMode === 'tauri-error');
  const showOnboarding =
    isNativeDesktop && bootstrapped && runtimeMode === 'tauri-db' && !onboardingCompleted;

  return (
    <div
      className={`mora-stage-root ${viewportId === 'desktop' ? 'is-desktop-full' : 'is-device-preview'}`}
    >
      <div
        ref={frameRef}
        className={`mora-app-frame mora-tier--${layout.tier} ${viewportId === 'desktop' ? 'is-full' : ''} ${isGlass ? 'is-glass' : ''}`}
        style={{
          ...frameStyle,
          background: isGlass ? activeWallpaper.cssBackdrop : 'var(--mora-bg-canvas)',
        }}
      >
        {showSetupScreen ? (
          <DataDirSetupScreen />
        ) : (
          <div
            className={`mora-app-shell ${!isStudyRoute && layout.hasRail ? 'has-rail' : 'has-bottom-nav'}`}
          >
            {!isStudyRoute && layout.hasRail && (
              <nav className="mora-side-rail" aria-label="主导航">
                <button
                  type="button"
                  className="mora-rail-brand"
                  onClick={() => setRoute('home')}
                  title="Mora"
                  aria-label="Mora 首页"
                >
                  <BrandMark size={22} />
                </button>

                <div className="mora-rail-items">
                  <button
                    type="button"
                    className={`mora-nav-item ${navTab === 'home' ? 'is-active' : ''}`}
                    onClick={() => setRoute('home')}
                  >
                    <Home size={19} strokeWidth={1.65} />
                    <span>首页</span>
                  </button>
                  <button
                    type="button"
                    className={`mora-nav-item ${navTab === 'content' ? 'is-active' : ''}`}
                    onClick={() => setRoute('content')}
                  >
                    <span className="mora-nav-icon-wrap">
                      <BookOpen size={19} strokeWidth={1.65} />
                      {hasUnreadDot && <span className="mora-calm-dot" aria-hidden="true" />}
                    </span>
                    <span>内容</span>
                  </button>
                  <button
                    type="button"
                    className={`mora-nav-item ${navTab === 'settings' ? 'is-active' : ''}`}
                    onClick={() => setRoute('settings')}
                  >
                    <Settings size={19} strokeWidth={1.65} />
                    <span>设置</span>
                  </button>
                  <button
                    type="button"
                    className={`mora-nav-item mora-rail-lookup ${showLookupModal ? 'is-active' : ''}`}
                    onClick={() => setShowLookupModal(true)}
                    title="查词（Ctrl+K）"
                    aria-label="全局查词"
                  >
                    <Search size={18} strokeWidth={1.65} />
                    <span>查词</span>
                  </button>
                </div>
              </nav>
            )}

            <div className="mora-app-content">
              {route === 'home' && <HomeView tier={layout.tier} />}
              {route === 'learn' && <LearnView isCompact={isCompact} />}
              {route === 'review' && <ReviewView isCompact={isCompact} />}
              {route === 'walkman' && <WalkmanView isCompact={isCompact} />}
              {route === 'dictation' && <DictationView isCompact={isCompact} />}
              {route === 'content' && <ContentInboxView />}
              {route === 'settings' && <SettingsView />}
              {route === 'stats' && <StatsView />}
            </div>

            {!isStudyRoute && !layout.hasRail && (
              <nav className="mora-bottom-nav" aria-label="主导航">
                <button
                  type="button"
                  className={`mora-bottom-nav-item ${navTab === 'home' ? 'is-active' : ''}`}
                  onClick={() => setRoute('home')}
                >
                  <Home size={20} strokeWidth={1.65} />
                  <span>首页</span>
                </button>
                <button
                  type="button"
                  className={`mora-bottom-nav-item ${navTab === 'content' ? 'is-active' : ''}`}
                  onClick={() => setRoute('content')}
                >
                  <span className="mora-nav-icon-wrap">
                    <BookOpen size={20} strokeWidth={1.65} />
                    {hasUnreadDot && <span className="mora-calm-dot" aria-hidden="true" />}
                  </span>
                  <span>内容</span>
                </button>
                <button
                  type="button"
                  className={`mora-bottom-nav-item ${navTab === 'settings' ? 'is-active' : ''}`}
                  onClick={() => setRoute('settings')}
                >
                  <Settings size={20} strokeWidth={1.65} />
                  <span>设置</span>
                </button>
              </nav>
            )}
          </div>
        )}
      </div>

      {/* Compact floating viewport & theme switcher (Web preview only; hidden in native Tauri window) */}
      {!isNativeDesktop && (
        <div className="mora-preview-dock-wrap">
          {showPreviewDock && (
            <div className="mora-preview-popover" role="dialog" aria-label="主题与模拟词量">
              <div className="mora-preview-pop-head">
                <span>主题与词量模拟</span>
                <button
                  type="button"
                  className="mora-icon-btn"
                  onClick={() => setShowPreviewDock(false)}
                  aria-label="关闭面板"
                >
                  <X size={15} strokeWidth={1.7} />
                </button>
              </div>

              <div className="mora-preview-section">
                <span className="mora-preview-label">主题</span>
                <div className="mora-preview-pills">
                  {themes.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`mora-preview-pill ${activeTheme.id === t.id ? 'is-active' : ''}`}
                      onClick={() => setThemeById(t.id)}
                    >
                      {t.name}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mora-preview-section">
                <span className="mora-preview-label">首页词量状态</span>
                <div className="mora-preview-pills">
                  {LOAD_SCENARIOS.map((sc) => (
                    <button
                      key={sc.id}
                      type="button"
                      className={`mora-preview-pill ${loadState === sc.id ? 'is-active' : ''}`}
                      onClick={() => setLoadState(sc.id)}
                    >
                      {sc.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          <div className="mora-preview-bar" role="toolbar" aria-label="切换预览设备">
            {VIEWPORT_PRESETS.map((vp) => {
              const Icon =
                vp.id === 'compact' ? Smartphone : vp.id === 'desktop' ? Monitor : Tablet;
              return (
                <button
                  key={vp.id}
                  type="button"
                  className={`mora-preview-bar-btn ${viewportId === vp.id ? 'is-active' : ''}`}
                  onClick={() => setViewportId(vp.id)}
                  title={vp.label}
                >
                  <Icon size={13} strokeWidth={1.7} />
                  <span>{vp.shortLabel}</span>
                </button>
              );
            })}
            <span className="mora-preview-bar-sep" aria-hidden="true" />
            <button
              type="button"
              className={`mora-preview-bar-btn ${showPreviewDock ? 'is-active' : ''}`}
              onClick={() => setShowPreviewDock(!showPreviewDock)}
              title="主题与词量模拟"
              aria-label="主题与词量模拟"
            >
              <SlidersHorizontal size={13} strokeWidth={1.7} />
            </button>
          </div>
        </div>
      )}

      {showOnboarding && <OnboardingModal />}
      {showPlanModal && <StudyPlanModal onClose={() => setShowPlanModal(false)} />}
      {showLookupModal && <GlobalLookupModal onClose={() => setShowLookupModal(false)} />}

      {showHotkeysModal && (
        <div className="mora-modal-backdrop">
          <button
            type="button"
            className="mora-modal-scrim"
            onClick={() => setShowHotkeysModal(false)}
            aria-label="关闭快捷键说明"
          />
          <div className="mora-modal-card" role="dialog" aria-modal="true" aria-label="快捷键说明">
            <div className="mora-modal-header">
              <strong>键盘快捷键</strong>
              <button
                type="button"
                className="mora-icon-btn"
                onClick={() => setShowHotkeysModal(false)}
                aria-label="关闭"
              >
                <X size={16} strokeWidth={1.7} />
              </button>
            </div>
            <div className="mora-hotkey-table">
              {HOTKEY_ROWS.map(([key, desc]) => (
                <div key={key} className="mora-hotkey-row">
                  <kbd>{key}</kbd>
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
