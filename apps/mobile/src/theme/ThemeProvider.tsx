import {
  DEFAULT_THEME_ID,
  type GlassScrimSolution,
  type MoraThemeTokensV1,
  PAPER_LIGHT_THEME,
  PRESET_THEMES,
  parseThemeJson,
  solveGlassScrim,
  type WallpaperLumaSample,
} from '@mora/core/theme';
import type React from 'react';
import { createContext, useContext, useMemo } from 'react';
import { create } from 'zustand';
import { findMobileWallpaperPreset, MOBILE_WALLPAPER_PRESETS } from './wallpaperPresets.ts';

interface MobileThemeStoreState {
  themes: MoraThemeTokensV1[];
  activeThemeId: string;
  wallpaperId: string;
  customWallpaperUri: string | null;
  customWallpaperSample: WallpaperLumaSample | null;
  manualGlassAlpha: number | null;
  setThemeById: (id: string) => void;
  setWallpaperId: (id: string) => void;
  setCustomWallpaper: (uri: string) => void;
  setCustomWallpaperSample: (sample: WallpaperLumaSample) => void;
  clearCustomWallpaper: () => void;
  setManualGlassAlpha: (alpha: number | null) => void;
  importCustomTheme: (rawJson: string) => { ok: boolean; errors?: string[]; warnings?: string[] };
}

export const useMobileThemeStore = create<MobileThemeStoreState>((set, get) => ({
  themes: [...PRESET_THEMES],
  activeThemeId: DEFAULT_THEME_ID,
  wallpaperId: MOBILE_WALLPAPER_PRESETS[0]?.id ?? 'mist-mountain',
  customWallpaperUri: null,
  customWallpaperSample: null,
  manualGlassAlpha: null,

  setThemeById: (id) => {
    const found = get().themes.find((t) => t.id === id);
    if (!found) return;
    const nextWallpaper =
      found.id === 'glass-dusk'
        ? 'dusk-study'
        : found.id === 'glass-warm'
          ? 'mist-mountain'
          : get().wallpaperId;
    set({
      activeThemeId: found.id,
      wallpaperId: nextWallpaper,
      manualGlassAlpha: null,
    });
  },

  setWallpaperId: (id) =>
    set({
      wallpaperId: id,
      customWallpaperUri: null,
      customWallpaperSample: null,
      manualGlassAlpha: null,
    }),

  setCustomWallpaper: (uri) =>
    set({
      customWallpaperUri: uri,
      manualGlassAlpha: null,
    }),

  setCustomWallpaperSample: (sample) => set({ customWallpaperSample: sample }),

  clearCustomWallpaper: () =>
    set({
      customWallpaperUri: null,
      customWallpaperSample: null,
      manualGlassAlpha: null,
    }),

  setManualGlassAlpha: (alpha) => set({ manualGlassAlpha: alpha }),

  importCustomTheme: (rawJson) => {
    const parsed = parseThemeJson(rawJson);
    if (!parsed.ok) {
      return { ok: false, errors: parsed.errors };
    }
    const filtered = get().themes.filter((t) => t.id !== parsed.theme.id);
    set({
      themes: [...filtered, parsed.theme],
      activeThemeId: parsed.theme.id,
      manualGlassAlpha: null,
    });
    return {
      ok: true,
      warnings: parsed.audit.warnings,
    };
  },
}));

interface ResolvedThemeContextValue {
  rawTheme: MoraThemeTokensV1;
  effectiveTheme: MoraThemeTokensV1;
  glassSolution: GlassScrimSolution | null;
}

const ThemeContext = createContext<ResolvedThemeContextValue>({
  rawTheme: PAPER_LIGHT_THEME,
  effectiveTheme: PAPER_LIGHT_THEME,
  glassSolution: null,
});

/**
 * Lightweight native RN ThemeProvider (C2 decision: native StyleSheet + Zustand).
 * In `wallpaper-glass` mode, automatically runs `@mora/core/theme`'s `solveGlassScrim`
 * against the active wallpaper luminance sample and exposes transparent canvas + WCAG-safe
 * frosted card colors to all downstream screens.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const themes = useMobileThemeStore((s) => s.themes);
  const activeThemeId = useMobileThemeStore((s) => s.activeThemeId);
  const wallpaperId = useMobileThemeStore((s) => s.wallpaperId);
  const customWallpaperUri = useMobileThemeStore((s) => s.customWallpaperUri);
  const customWallpaperSample = useMobileThemeStore((s) => s.customWallpaperSample);
  const manualGlassAlpha = useMobileThemeStore((s) => s.manualGlassAlpha);

  const value = useMemo<ResolvedThemeContextValue>(() => {
    const rawTheme = themes.find((t) => t.id === activeThemeId) ?? PAPER_LIGHT_THEME;
    const isGlass = rawTheme.mode === 'wallpaper-glass' && rawTheme.glass.enabled;
    if (!isGlass) {
      return { rawTheme, effectiveTheme: rawTheme, glassSolution: null };
    }

    const preset = findMobileWallpaperPreset(wallpaperId);
    const sample =
      customWallpaperUri && customWallpaperSample ? customWallpaperSample : preset.sample;
    const preferredPolarity =
      rawTheme.id === 'glass-dusk'
        ? 'dark-scrim'
        : rawTheme.id === 'glass-warm'
          ? 'light-scrim'
          : 'auto';

    const glassSolution = solveGlassScrim(sample, {
      minAlpha: manualGlassAlpha ?? rawTheme.glass.minScrimAlpha,
      maxAlpha: manualGlassAlpha ?? rawTheme.glass.maxScrimAlpha,
      contrastFloor: rawTheme.glass.autoContrastFloor,
      preferredPolarity,
    });

    const effectiveTheme: MoraThemeTokensV1 = {
      ...rawTheme,
      colors: {
        ...rawTheme.colors,
        bgCanvas: 'transparent',
        bgCard: glassSolution.scrimRgba,
        bgCardElevated: glassSolution.elevatedRgba,
        borderSubtle: glassSolution.borderSubtleRgba,
        textPrimary: glassSolution.textPrimaryHex,
        textSecondary: glassSolution.textSecondaryHex,
        textMuted: glassSolution.textMutedHex,
      },
    };

    return { rawTheme, effectiveTheme, glassSolution };
  }, [
    themes,
    activeThemeId,
    wallpaperId,
    customWallpaperUri,
    customWallpaperSample,
    manualGlassAlpha,
  ]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useMoraTheme(): MoraThemeTokensV1 {
  return useContext(ThemeContext).effectiveTheme;
}

export function useMoraThemeRaw(): MoraThemeTokensV1 {
  return useContext(ThemeContext).rawTheme;
}

export function useMoraGlassSolution(): GlassScrimSolution | null {
  return useContext(ThemeContext).glassSolution;
}
