import type { WordOrder } from '@mora/core/fsrs';
import {
  DEFAULT_THEME_ID,
  type GlassScrimSolution,
  type MoraThemeTokensV1,
  PAPER_LIGHT_THEME,
  PRESET_THEMES,
  parseThemeJson,
  solveGlassScrim,
} from '@mora/core/theme';
import { create } from 'zustand';
import { WORD_BOOKS } from '../data/sampleWords.ts';
import { isTauriRuntime } from '../platform/tauriBridge.ts';
import { loadDesktopFeedbackPrefs, saveDesktopFeedbackPrefs } from '../platform/uiFeedback.ts';
import { WALLPAPER_PRESETS, type WallpaperPreset } from './applyTheme.ts';

export type ViewportPresetId = 'compact' | 'medium' | 'tablet' | 'desktop';
export type ActiveRoute =
  'home' | 'learn' | 'review' | 'walkman' | 'dictation' | 'content' | 'settings' | 'stats';
export type LoadState = 'normal' | 'busy' | 'backlog';
export type MemoryPace = 'relaxed' | 'balanced' | 'solid';

export interface PreviewViewportSpec {
  id: ViewportPresetId;
  label: string;
  shortLabel: string;
  width: number;
  height: number;
}

export const VIEWPORT_PRESETS: readonly PreviewViewportSpec[] = [
  { id: 'compact', label: '手机 390×844', shortLabel: '手机', width: 390, height: 844 },
  { id: 'medium', label: '平板竖屏 744×960', shortLabel: '竖屏', width: 744, height: 960 },
  { id: 'tablet', label: '平板横屏 1140×740', shortLabel: '平板', width: 1140, height: 740 },
  { id: 'desktop', label: '桌面全屏', shortLabel: '桌面', width: 1440, height: 860 },
] as const;

const UI_PREFS_STORAGE_KEY = 'mora.uiPrefs.v2';

export interface PersistedUiPrefs {
  activeThemeId: string;
  wallpaperId: string;
  manualGlassAlpha: number | null;
  activeBookId: string;
  accentMode: 'us' | 'uk';
  showSyllablesOnReveal: boolean;
  fontStyle: 'sans' | 'serif';
  wordSize: 'normal' | 'large';
  groupSize: 10 | 15 | 20;
  memoryPace: MemoryPace;
  autoPlayAudio: boolean;
  soundEffectsEnabled: boolean;
  reducedMotion: boolean;
  dailyNewGoal: number;
  dailyReviewCap: number;
  freeStudyMode: boolean;
  wordOrder: WordOrder;
  onboardingCompleted: boolean;
}

function loadPersistedUiPrefs(): Partial<PersistedUiPrefs> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(UI_PREFS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return parsed as Partial<PersistedUiPrefs>;
  } catch {
    return {};
  }
}

function savePersistedUiPrefs(prefs: PersistedUiPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
  saveDesktopFeedbackPrefs({
    soundEffectsEnabled: prefs.soundEffectsEnabled,
    autoPlayAudio: prefs.autoPlayAudio,
    reducedMotion: prefs.reducedMotion,
  });
}

let onUserSettingChangedHook: ((patch: Partial<PersistedUiPrefs>) => void) | null = null;

export function setUiSettingsPersistenceHook(
  hook: ((patch: Partial<PersistedUiPrefs>) => void) | null,
): void {
  onUserSettingChangedHook = hook;
}

function isMemoryPace(v: unknown): v is MemoryPace {
  return v === 'relaxed' || v === 'balanced' || v === 'solid';
}

function isWordOrder(v: unknown): v is WordOrder {
  return v === 'ord' || v === 'freq' || v === 'random';
}

function isGroupSize(v: unknown): v is 10 | 15 | 20 {
  return v === 10 || v === 15 || v === 20;
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, Math.round(v)));
}

interface MoraUiState {
  themes: MoraThemeTokensV1[];
  activeThemeId: string;
  wallpaperId: string;
  manualGlassAlpha: number | null;
  viewportId: ViewportPresetId;
  showPreviewDock: boolean;
  showHotkeysModal: boolean;
  showLookupModal: boolean;
  showPlanModal: boolean;
  route: ActiveRoute;

  // User study state & preferences
  activeBookId: string;
  loadState: LoadState;
  extraNewCount: number;
  accentMode: 'us' | 'uk';
  showSyllablesOnReveal: boolean;
  soundEffectsEnabled: boolean;
  autoPlayAudio: boolean;
  reducedMotion: boolean;
  fontStyle: 'sans' | 'serif';
  wordSize: 'normal' | 'large';
  groupSize: 10 | 15 | 20;
  memoryPace: MemoryPace;
  dailyNewGoal: number;
  dailyReviewCap: number;
  freeStudyMode: boolean;
  wordOrder: WordOrder;
  onboardingCompleted: boolean;
  unreadArticle: boolean;
  scratchpadOpen: boolean;

  setThemeById: (id: string) => void;
  cycleTheme: () => void;
  importCustomTheme: (rawJson: string) => { ok: boolean; errors?: string[]; warnings?: string[] };
  setWallpaperId: (id: string) => void;
  setManualGlassAlpha: (alpha: number | null) => void;
  setViewportId: (id: ViewportPresetId) => void;
  setShowPreviewDock: (open: boolean) => void;
  setShowHotkeysModal: (open: boolean) => void;
  setShowLookupModal: (open: boolean) => void;
  setShowPlanModal: (open: boolean) => void;
  setRoute: (route: ActiveRoute) => void;
  setActiveBookId: (id: string) => void;
  setLoadState: (state: LoadState) => void;
  addExtraNew: (delta: number) => void;
  setAccentMode: (accent: 'us' | 'uk') => void;
  toggleAccentMode: () => void;
  toggleSyllablesOnReveal: () => void;
  setSoundEffectsEnabled: (enabled: boolean) => void;
  setAutoPlayAudio: (enabled: boolean) => void;
  setReducedMotion: (enabled: boolean) => void;
  setFontStyle: (style: 'sans' | 'serif') => void;
  setWordSize: (size: 'normal' | 'large') => void;
  setGroupSize: (size: 10 | 15 | 20) => void;
  setMemoryPace: (pace: MemoryPace) => void;
  setStudyPlan: (plan: {
    dailyNewGoal?: number;
    dailyReviewCap?: number;
    freeStudyMode?: boolean;
    wordOrder?: WordOrder;
  }) => void;
  setOnboardingCompleted: (completed: boolean) => void;
  hydratePersistedSettings: (incoming: Partial<PersistedUiPrefs>) => void;
  markArticleRead: () => void;
  setScratchpadOpen: (open: boolean) => void;
  toggleScratchpad: () => void;
}

const initialLocalFeedback = loadDesktopFeedbackPrefs();
const savedPrefs = loadPersistedUiPrefs();

function snapshotPrefs(s: MoraUiState): PersistedUiPrefs {
  return {
    activeThemeId: s.activeThemeId,
    wallpaperId: s.wallpaperId,
    manualGlassAlpha: s.manualGlassAlpha,
    activeBookId: s.activeBookId,
    accentMode: s.accentMode,
    showSyllablesOnReveal: s.showSyllablesOnReveal,
    fontStyle: s.fontStyle,
    wordSize: s.wordSize,
    groupSize: s.groupSize,
    memoryPace: s.memoryPace,
    autoPlayAudio: s.autoPlayAudio,
    soundEffectsEnabled: s.soundEffectsEnabled,
    reducedMotion: s.reducedMotion,
    dailyNewGoal: s.dailyNewGoal,
    dailyReviewCap: s.dailyReviewCap,
    freeStudyMode: s.freeStudyMode,
    wordOrder: s.wordOrder,
    onboardingCompleted: s.onboardingCompleted,
  };
}

function commitPatch(state: MoraUiState, patch: Partial<PersistedUiPrefs>, notifyDb = true): void {
  savePersistedUiPrefs({ ...snapshotPrefs(state), ...patch });
  if (notifyDb && onUserSettingChangedHook) {
    onUserSettingChangedHook(patch);
  }
}

export const useMoraUiStore = create<MoraUiState>((set, get) => ({
  themes: [...PRESET_THEMES],
  activeThemeId:
    typeof savedPrefs.activeThemeId === 'string' &&
    PRESET_THEMES.some((t) => t.id === savedPrefs.activeThemeId)
      ? savedPrefs.activeThemeId
      : DEFAULT_THEME_ID,
  wallpaperId:
    typeof savedPrefs.wallpaperId === 'string' &&
    WALLPAPER_PRESETS.some((w) => w.id === savedPrefs.wallpaperId)
      ? savedPrefs.wallpaperId
      : (WALLPAPER_PRESETS[0]?.id ?? 'mist-mountain'),
  manualGlassAlpha:
    typeof savedPrefs.manualGlassAlpha === 'number' && Number.isFinite(savedPrefs.manualGlassAlpha)
      ? savedPrefs.manualGlassAlpha
      : null,
  viewportId: 'desktop',
  showPreviewDock: false,
  showHotkeysModal: false,
  showLookupModal: false,
  showPlanModal: false,
  route: 'home',

  activeBookId:
    typeof savedPrefs.activeBookId === 'string' && savedPrefs.activeBookId.trim()
      ? savedPrefs.activeBookId
      : (WORD_BOOKS[0]?.id ?? 'kaoyan-cet6'),
  loadState: 'normal',
  extraNewCount: 0,
  accentMode: savedPrefs.accentMode === 'uk' ? 'uk' : 'us',
  showSyllablesOnReveal:
    typeof savedPrefs.showSyllablesOnReveal === 'boolean' ? savedPrefs.showSyllablesOnReveal : true,
  soundEffectsEnabled:
    typeof savedPrefs.soundEffectsEnabled === 'boolean'
      ? savedPrefs.soundEffectsEnabled
      : initialLocalFeedback.soundEffectsEnabled,
  autoPlayAudio:
    typeof savedPrefs.autoPlayAudio === 'boolean'
      ? savedPrefs.autoPlayAudio
      : initialLocalFeedback.autoPlayAudio,
  reducedMotion:
    typeof savedPrefs.reducedMotion === 'boolean'
      ? savedPrefs.reducedMotion
      : initialLocalFeedback.reducedMotion,
  fontStyle: savedPrefs.fontStyle === 'serif' ? 'serif' : 'sans',
  wordSize: savedPrefs.wordSize === 'large' ? 'large' : 'normal',
  groupSize: isGroupSize(savedPrefs.groupSize) ? savedPrefs.groupSize : 10,
  memoryPace: isMemoryPace(savedPrefs.memoryPace) ? savedPrefs.memoryPace : 'balanced',
  dailyNewGoal: clampInt(savedPrefs.dailyNewGoal, 5, 100, 20),
  dailyReviewCap: clampInt(savedPrefs.dailyReviewCap, 10, 500, 80),
  freeStudyMode: Boolean(savedPrefs.freeStudyMode),
  wordOrder: isWordOrder(savedPrefs.wordOrder) ? savedPrefs.wordOrder : 'ord',
  onboardingCompleted:
    typeof savedPrefs.onboardingCompleted === 'boolean' ? savedPrefs.onboardingCompleted : false,
  // Never show fake unread dot on native Tauri startup before real DB loads
  unreadArticle: !isTauriRuntime(),
  scratchpadOpen: false,

  setThemeById: (id) => {
    const found = get().themes.find((t) => t.id === id);
    if (!found) return;
    const nextWallpaper =
      found.id === 'glass-dusk'
        ? 'dusk-study'
        : found.id === 'glass-warm'
          ? 'mist-mountain'
          : get().wallpaperId;
    set({ activeThemeId: found.id, wallpaperId: nextWallpaper, manualGlassAlpha: null });
    commitPatch(get(), {
      activeThemeId: found.id,
      wallpaperId: nextWallpaper,
      manualGlassAlpha: null,
    });
  },

  cycleTheme: () => {
    const { themes, activeThemeId } = get();
    const idx = themes.findIndex((t) => t.id === activeThemeId);
    const next = themes[(idx + 1) % themes.length];
    if (next) get().setThemeById(next.id);
  },

  importCustomTheme: (rawJson) => {
    const parsed = parseThemeJson(rawJson);
    if (!parsed.ok) {
      return { ok: false, errors: parsed.errors };
    }
    const existing = get().themes.filter((t) => t.id !== parsed.theme.id);
    set({
      themes: [...existing, parsed.theme],
      activeThemeId: parsed.theme.id,
      manualGlassAlpha: null,
    });
    commitPatch(get(), { activeThemeId: parsed.theme.id, manualGlassAlpha: null });
    return {
      ok: true,
      warnings: parsed.audit.warnings,
    };
  },

  setWallpaperId: (id) => {
    set({ wallpaperId: id, manualGlassAlpha: null });
    commitPatch(get(), { wallpaperId: id, manualGlassAlpha: null });
  },
  setManualGlassAlpha: (alpha) => {
    set({ manualGlassAlpha: alpha });
    commitPatch(get(), { manualGlassAlpha: alpha });
  },
  setViewportId: (id) => set({ viewportId: id }),
  setShowPreviewDock: (open) => set({ showPreviewDock: open }),
  setShowHotkeysModal: (open) => set({ showHotkeysModal: open }),
  setShowLookupModal: (open) => set({ showLookupModal: open }),
  setShowPlanModal: (open) => set({ showPlanModal: open }),
  setRoute: (route) => set({ route, scratchpadOpen: false }),
  setActiveBookId: (id) => {
    set({ activeBookId: id });
    commitPatch(get(), { activeBookId: id });
  },
  setLoadState: (state) => set({ loadState: state, extraNewCount: 0 }),
  addExtraNew: (delta) => set((s) => ({ extraNewCount: s.extraNewCount + delta })),
  setAccentMode: (accent) => {
    set({ accentMode: accent });
    commitPatch(get(), { accentMode: accent });
  },
  toggleAccentMode: () => {
    const next = get().accentMode === 'us' ? 'uk' : 'us';
    set({ accentMode: next });
    commitPatch(get(), { accentMode: next });
  },
  toggleSyllablesOnReveal: () => {
    const next = !get().showSyllablesOnReveal;
    set({ showSyllablesOnReveal: next });
    commitPatch(get(), { showSyllablesOnReveal: next });
  },
  setSoundEffectsEnabled: (enabled) => {
    set({ soundEffectsEnabled: enabled });
    commitPatch(get(), { soundEffectsEnabled: enabled }, false);
  },
  setAutoPlayAudio: (enabled) => {
    set({ autoPlayAudio: enabled });
    commitPatch(get(), { autoPlayAudio: enabled });
  },
  setReducedMotion: (enabled) => {
    set({ reducedMotion: enabled });
    commitPatch(get(), { reducedMotion: enabled }, false);
  },
  setFontStyle: (style) => {
    set({ fontStyle: style });
    commitPatch(get(), { fontStyle: style });
  },
  setWordSize: (size) => {
    set({ wordSize: size });
    commitPatch(get(), { wordSize: size });
  },
  setGroupSize: (size) => {
    set({ groupSize: size });
    commitPatch(get(), { groupSize: size });
  },
  setMemoryPace: (pace) => {
    set({ memoryPace: pace });
    commitPatch(get(), { memoryPace: pace });
  },
  setStudyPlan: (plan) => {
    const cur = get();
    const patch: Partial<PersistedUiPrefs> = {};
    if (plan.dailyNewGoal !== undefined) {
      patch.dailyNewGoal = clampInt(plan.dailyNewGoal, 5, 100, cur.dailyNewGoal);
    }
    if (plan.dailyReviewCap !== undefined) {
      patch.dailyReviewCap = clampInt(plan.dailyReviewCap, 10, 500, cur.dailyReviewCap);
    }
    if (plan.freeStudyMode !== undefined) {
      patch.freeStudyMode = Boolean(plan.freeStudyMode);
    }
    if (plan.wordOrder !== undefined && isWordOrder(plan.wordOrder)) {
      patch.wordOrder = plan.wordOrder;
    }
    set(patch);
    commitPatch(get(), patch);
  },
  setOnboardingCompleted: (completed) => {
    set({ onboardingCompleted: completed });
    commitPatch(get(), { onboardingCompleted: completed });
  },
  hydratePersistedSettings: (incoming) => {
    const cur = get();
    const next: Partial<PersistedUiPrefs> = {};
    if (
      typeof incoming.activeThemeId === 'string' &&
      cur.themes.some((t) => t.id === incoming.activeThemeId)
    ) {
      next.activeThemeId = incoming.activeThemeId;
    }
    if (
      typeof incoming.wallpaperId === 'string' &&
      WALLPAPER_PRESETS.some((w) => w.id === incoming.wallpaperId)
    ) {
      next.wallpaperId = incoming.wallpaperId;
    }
    if (incoming.manualGlassAlpha === null || typeof incoming.manualGlassAlpha === 'number') {
      next.manualGlassAlpha = incoming.manualGlassAlpha;
    }
    if (typeof incoming.activeBookId === 'string' && incoming.activeBookId.trim()) {
      next.activeBookId = incoming.activeBookId;
    }
    if (incoming.accentMode === 'us' || incoming.accentMode === 'uk') {
      next.accentMode = incoming.accentMode;
    }
    if (typeof incoming.showSyllablesOnReveal === 'boolean') {
      next.showSyllablesOnReveal = incoming.showSyllablesOnReveal;
    }
    if (typeof incoming.autoPlayAudio === 'boolean') {
      next.autoPlayAudio = incoming.autoPlayAudio;
    }
    if (incoming.fontStyle === 'sans' || incoming.fontStyle === 'serif') {
      next.fontStyle = incoming.fontStyle;
    }
    if (incoming.wordSize === 'normal' || incoming.wordSize === 'large') {
      next.wordSize = incoming.wordSize;
    }
    if (isGroupSize(incoming.groupSize)) {
      next.groupSize = incoming.groupSize;
    }
    if (isMemoryPace(incoming.memoryPace)) {
      next.memoryPace = incoming.memoryPace;
    }
    if (typeof incoming.dailyNewGoal === 'number') {
      next.dailyNewGoal = clampInt(incoming.dailyNewGoal, 5, 100, cur.dailyNewGoal);
    }
    if (typeof incoming.dailyReviewCap === 'number') {
      next.dailyReviewCap = clampInt(incoming.dailyReviewCap, 10, 500, cur.dailyReviewCap);
    }
    if (typeof incoming.freeStudyMode === 'boolean') {
      next.freeStudyMode = incoming.freeStudyMode;
    }
    if (isWordOrder(incoming.wordOrder)) {
      next.wordOrder = incoming.wordOrder;
    }
    if (typeof incoming.onboardingCompleted === 'boolean') {
      next.onboardingCompleted = incoming.onboardingCompleted;
    }
    set(next);
    savePersistedUiPrefs({ ...snapshotPrefs(get()), ...next });
  },
  markArticleRead: () => set({ unreadArticle: false }),
  setScratchpadOpen: (open) => set({ scratchpadOpen: open }),
  toggleScratchpad: () => set((s) => ({ scratchpadOpen: !s.scratchpadOpen })),
}));

export function selectActiveTheme(state: MoraUiState): MoraThemeTokensV1 {
  return state.themes.find((t) => t.id === state.activeThemeId) ?? PAPER_LIGHT_THEME;
}

export function selectActiveWallpaper(state: MoraUiState): WallpaperPreset {
  const found = WALLPAPER_PRESETS.find((w) => w.id === state.wallpaperId);
  if (found) return found;
  const first = WALLPAPER_PRESETS[0];
  if (!first) throw new Error('WALLPAPER_PRESETS cannot be empty');
  return first;
}

export function computeActiveGlassSolution(
  theme: MoraThemeTokensV1,
  wallpaper: WallpaperPreset,
  manualAlpha: number | null,
): GlassScrimSolution | null {
  if (theme.mode !== 'wallpaper-glass' || !theme.glass.enabled) return null;
  const preferredPolarity =
    theme.id === 'glass-dusk' ? 'dark-scrim' : theme.id === 'glass-warm' ? 'light-scrim' : 'auto';

  return solveGlassScrim(wallpaper.sample, {
    minAlpha: manualAlpha ?? theme.glass.minScrimAlpha,
    maxAlpha: manualAlpha ?? theme.glass.maxScrimAlpha,
    contrastFloor: theme.glass.autoContrastFloor,
    preferredPolarity,
  });
}
