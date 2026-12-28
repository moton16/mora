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
import { WALLPAPER_PRESETS, type WallpaperPreset } from './applyTheme.ts';

export type ViewportPresetId = 'compact' | 'medium' | 'tablet' | 'desktop';
export type NavTab = 'home' | 'content' | 'studio';
export type ActiveRoute = 'home' | 'learn' | 'review' | 'content' | 'studio';
export type GateZone = 'green' | 'yellow' | 'red';

export interface PreviewViewportSpec {
  id: ViewportPresetId;
  label: string;
  shortLabel: string;
  width: number;
  height: number;
}

export const VIEWPORT_PRESETS: readonly PreviewViewportSpec[] = [
  { id: 'compact', label: 'Android 手机单栏', shortLabel: '手机 390', width: 390, height: 800 },
  { id: 'medium', label: '平板竖屏 / 分屏', shortLabel: '分屏 720', width: 720, height: 820 },
  {
    id: 'tablet',
    label: 'Android 平板横屏双栏',
    shortLabel: '平板双栏 1160',
    width: 1160,
    height: 760,
  },
  { id: 'desktop', label: 'Windows 全宽桌面', shortLabel: '桌面全宽', width: 1440, height: 860 },
] as const;

interface MoraUiState {
  themes: MoraThemeTokensV1[];
  activeThemeId: string;
  wallpaperId: string;
  /** Optional manual override for testing glass contrast in Theme Studio */
  manualGlassAlpha: number | null;
  viewportId: ViewportPresetId;
  showWorkbenchChrome: boolean;
  showHotkeysModal: boolean;
  route: ActiveRoute;
  gateZone: GateZone;
  manualNewBoost: number;
  syllableSplitEnabled: boolean;
  accentMode: 'us' | 'uk';
  unreadAgentInbox: boolean;

  setThemeById: (id: string) => void;
  cycleTheme: () => void;
  importCustomTheme: (rawJson: string) => { ok: boolean; errors?: string[]; warnings?: string[] };
  setWallpaperId: (id: string) => void;
  setManualGlassAlpha: (alpha: number | null) => void;
  setViewportId: (id: ViewportPresetId) => void;
  toggleWorkbenchChrome: () => void;
  setShowHotkeysModal: (open: boolean) => void;
  setRoute: (route: ActiveRoute) => void;
  setGateZone: (zone: GateZone) => void;
  addManualNewBoost: (delta: number) => void;
  toggleSyllableSplit: () => void;
  setAccentMode: (accent: 'us' | 'uk') => void;
  markInboxRead: () => void;
}

export const useMoraUiStore = create<MoraUiState>((set, get) => ({
  themes: [...PRESET_THEMES],
  activeThemeId: DEFAULT_THEME_ID,
  wallpaperId: WALLPAPER_PRESETS[0]?.id ?? 'mist-mountain',
  manualGlassAlpha: null,
  viewportId: 'tablet',
  showWorkbenchChrome: true,
  showHotkeysModal: false,
  route: 'home',
  gateZone: 'red',
  manualNewBoost: 0,
  syllableSplitEnabled: true,
  accentMode: 'us',
  unreadAgentInbox: true,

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
  toggleWorkbenchChrome: () => set((s) => ({ showWorkbenchChrome: !s.showWorkbenchChrome })),
  setShowHotkeysModal: (open) => set({ showHotkeysModal: open }),
  setRoute: (route) => set({ route }),
  setGateZone: (zone) => set({ gateZone: zone, manualNewBoost: 0 }),
  addManualNewBoost: (delta) => set((s) => ({ manualNewBoost: s.manualNewBoost + delta })),
  toggleSyllableSplit: () => set((s) => ({ syllableSplitEnabled: !s.syllableSplitEnabled })),
  setAccentMode: (accent) => set({ accentMode: accent }),
  markInboxRead: () => set({ unreadAgentInbox: false }),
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

  const solved = solveGlassScrim(wallpaper.sample, {
    minAlpha: manualAlpha ?? theme.glass.minScrimAlpha,
    maxAlpha: manualAlpha ?? theme.glass.maxScrimAlpha,
    contrastFloor: theme.glass.autoContrastFloor,
    preferredPolarity,
  });

  return solved;
}
