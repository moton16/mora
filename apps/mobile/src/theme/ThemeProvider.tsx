import {
  DEFAULT_THEME_ID,
  type MoraThemeTokensV1,
  PAPER_LIGHT_THEME,
  PRESET_THEMES,
  parseThemeJson,
} from '@mora/core/theme';
import type React from 'react';
import { createContext, useContext, useMemo } from 'react';
import { create } from 'zustand';

interface MobileThemeStoreState {
  themes: MoraThemeTokensV1[];
  activeThemeId: string;
  setThemeById: (id: string) => void;
  importCustomTheme: (rawJson: string) => { ok: boolean; errors?: string[]; warnings?: string[] };
}

export const useMobileThemeStore = create<MobileThemeStoreState>((set, get) => ({
  themes: [...PRESET_THEMES],
  activeThemeId: DEFAULT_THEME_ID,

  setThemeById: (id) => {
    const found = get().themes.find((t) => t.id === id);
    if (found) set({ activeThemeId: found.id });
  },

  importCustomTheme: (rawJson) => {
    const parsed = parseThemeJson(rawJson);
    if (!parsed.ok) {
      return { ok: false, errors: parsed.errors };
    }
    const filtered = get().themes.filter((t) => t.id !== parsed.theme.id);
    set({
      themes: [...filtered, parsed.theme],
      activeThemeId: parsed.theme.id,
    });
    return {
      ok: true,
      warnings: parsed.audit.warnings,
    };
  },
}));

const ThemeContext = createContext<MoraThemeTokensV1>(PAPER_LIGHT_THEME);

/**
 * Lightweight native RN ThemeProvider (C2 decision: native StyleSheet + Zustand,
 * rejecting unistyles v3 & NativeWind for instant external JSON theme hot-switching).
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const themes = useMobileThemeStore((s) => s.themes);
  const activeThemeId = useMobileThemeStore((s) => s.activeThemeId);

  const activeTheme = useMemo(
    () => themes.find((t) => t.id === activeThemeId) ?? PAPER_LIGHT_THEME,
    [themes, activeThemeId],
  );

  return <ThemeContext.Provider value={activeTheme}>{children}</ThemeContext.Provider>;
}

export function useMoraTheme(): MoraThemeTokensV1 {
  return useContext(ThemeContext);
}
