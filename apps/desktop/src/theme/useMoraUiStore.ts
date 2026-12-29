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

interface MoraUiState {
  themes: MoraThemeTokensV1[];
  activeThemeId: string;
  wallpaperId: string;
  manualGlassAlpha: number | null;
  viewportId: ViewportPresetId;
  showPreviewDock: boolean;
  showHotkeysModal: boolean;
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
  markArticleRead: () => void;
  setScratchpadOpen: (open: boolean) => void;
  toggleScratchpad: () => void;
}

const initialLocalPrefs = loadDesktopFeedbackPrefs();

export const useMoraUiStore = create<MoraUiState>((set, get) => ({
  themes: [...PRESET_THEMES],
  activeThemeId: DEFAULT_THEME_ID,
  wallpaperId: WALLPAPER_PRESETS[0]?.id ?? 'mist-mountain',
  manualGlassAlpha: null,
  viewportId: 'desktop',
  showPreviewDock: false,
  showHotkeysModal: false,
  route: 'home',

  activeBookId: WORD_BOOKS[0]?.id ?? 'kaoyan-cet6',
  loadState: 'normal',
  extraNewCount: 0,
  accentMode: 'us',
  showSyllablesOnReveal: true,
  soundEffectsEnabled: initialLocalPrefs.soundEffectsEnabled,
  autoPlayAudio: initialLocalPrefs.autoPlayAudio,
  reducedMotion: initialLocalPrefs.reducedMotion,
  fontStyle: 'sans',
  wordSize: 'normal',
  groupSize: 10,
  memoryPace: 'balanced',
  unreadArticle: true,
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
    return {
      ok: true,
      warnings: parsed.audit.warnings,
    };
  },

  setWallpaperId: (id) => set({ wallpaperId: id, manualGlassAlpha: null }),
  setManualGlassAlpha: (alpha) => set({ manualGlassAlpha: alpha }),
  setViewportId: (id) => set({ viewportId: id }),
  setShowPreviewDock: (open) => set({ showPreviewDock: open }),
  setShowHotkeysModal: (open) => set({ showHotkeysModal: open }),
  setRoute: (route) => set({ route, scratchpadOpen: false }),
  setActiveBookId: (id) => set({ activeBookId: id }),
  setLoadState: (state) => set({ loadState: state, extraNewCount: 0 }),
  addExtraNew: (delta) => set((s) => ({ extraNewCount: s.extraNewCount + delta })),
  setAccentMode: (accent) => set({ accentMode: accent }),
  toggleAccentMode: () => set((s) => ({ accentMode: s.accentMode === 'us' ? 'uk' : 'us' })),
  toggleSyllablesOnReveal: () => set((s) => ({ showSyllablesOnReveal: !s.showSyllablesOnReveal })),
  setSoundEffectsEnabled: (enabled) => {
    set({ soundEffectsEnabled: enabled });
    const s = get();
    saveDesktopFeedbackPrefs({
      soundEffectsEnabled: enabled,
      autoPlayAudio: s.autoPlayAudio,
      reducedMotion: s.reducedMotion,
    });
  },
  setAutoPlayAudio: (enabled) => {
    set({ autoPlayAudio: enabled });
    const s = get();
    saveDesktopFeedbackPrefs({
      soundEffectsEnabled: s.soundEffectsEnabled,
      autoPlayAudio: enabled,
      reducedMotion: s.reducedMotion,
    });
  },
  setReducedMotion: (enabled) => {
    set({ reducedMotion: enabled });
    const s = get();
    saveDesktopFeedbackPrefs({
      soundEffectsEnabled: s.soundEffectsEnabled,
      autoPlayAudio: s.autoPlayAudio,
      reducedMotion: enabled,
    });
  },
  setFontStyle: (style) => set({ fontStyle: style }),
  setWordSize: (size) => set({ wordSize: size }),
  setGroupSize: (size) => set({ groupSize: size }),
  setMemoryPace: (pace) => set({ memoryPace: pace }),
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
