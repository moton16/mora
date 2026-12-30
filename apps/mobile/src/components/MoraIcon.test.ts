import codepoints from 'lucide-static/font/codepoints.json';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
  Text: 'Text',
  View: 'View',
}));

vi.mock('../theme/ThemeProvider.tsx', () => ({
  useMoraFonts: () => ({ loaded: true }),
}));

import { MORA_ICON_GLYPHS, type MoraIconName } from './MoraIcon.tsx';

describe('MoraIcon glyph mapping', () => {
  it('matches every codepoint in lucide-static/font/codepoints.json exactly', () => {
    const table = codepoints as Record<string, number>;
    const names = Object.keys(MORA_ICON_GLYPHS) as MoraIconName[];
    expect(names.length).toBe(37);

    for (const name of names) {
      expect(table[name], `missing codepoint for ${name}`).toBeTypeOf('number');
      expect(MORA_ICON_GLYPHS[name], `mismatch for ${name}`).toBe(table[name]);
    }
  });
});
