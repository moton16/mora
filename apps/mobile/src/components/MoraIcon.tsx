import type React from 'react';
import { type StyleProp, Text, type TextStyle, View } from 'react-native';
import { useMoraFonts } from '../theme/ThemeProvider.tsx';

export type MoraIconName =
  | 'house'
  | 'book-open'
  | 'settings'
  | 'arrow-left'
  | 'arrow-up-right'
  | 'volume-2'
  | 'pen-line'
  | 'check'
  | 'chevron-right'
  | 'chevron-down'
  | 'history'
  | 'headphones'
  | 'sparkles'
  | 'info'
  | 'x'
  | 'rotate-ccw'
  | 'bar-chart-2'
  | 'plus'
  | 'trash-2'
  | 'download'
  | 'image'
  | 'search'
  | 'star'
  | 'keyboard'
  | 'play'
  | 'pause'
  | 'skip-back'
  | 'skip-forward'
  | 'copy'
  | 'file-text'
  | 'folder-plus'
  | 'share'
  | 'refresh-cw'
  | 'undo-2'
  | 'sliders-horizontal'
  | 'upload'
  | 'list-plus';

export interface MoraIconProps {
  name: MoraIconName;
  size?: number;
  color: string;
  style?: StyleProp<TextStyle>;
}

/** Verified Unicode codepoints from `lucide-static/font/codepoints.json`. */
export const MORA_ICON_GLYPHS: Record<MoraIconName, number> = {
  house: 0xe0f5,
  'book-open': 0xe05f,
  settings: 0xe154,
  'arrow-left': 0xe048,
  'arrow-up-right': 0xe04d,
  'volume-2': 0xe1ab,
  'pen-line': 0xe130,
  check: 0xe06c,
  'chevron-right': 0xe06f,
  'chevron-down': 0xe06d,
  history: 0xe1f5,
  headphones: 0xe0f1,
  sparkles: 0xe412,
  info: 0xe0f9,
  x: 0xe1b2,
  'rotate-ccw': 0xe148,
  'bar-chart-2': 0xe068,
  plus: 0xe13d,
  'trash-2': 0xe18e,
  download: 0xe0b2,
  image: 0xe0f6,
  search: 0xe151,
  star: 0xe176,
  keyboard: 0xe284,
  play: 0xe13c,
  pause: 0xe12e,
  'skip-back': 0xe15f,
  'skip-forward': 0xe160,
  copy: 0xe09e,
  'file-text': 0xe0cc,
  'folder-plus': 0xe0d9,
  share: 0xe155,
  'refresh-cw': 0xe145,
  'undo-2': 0xe2a1,
  'sliders-horizontal': 0xe29a,
  upload: 0xe19e,
  'list-plus': 0xe23f,
};

/**
 * Pure vector icon rendered from the bundled `lucide-static` TTF font (zero native dependencies).
 * Reserves identical layout bounds while fonts load to prevent tofu glyph flashes.
 */
export function MoraIcon({
  name,
  size = 18,
  color,
  style,
}: MoraIconProps): React.ReactElement | null {
  const fonts = useMoraFonts();
  const codepoint = MORA_ICON_GLYPHS[name];
  if (codepoint === undefined) return null;

  if (!fonts.loaded) {
    return <View style={{ width: size, height: size }} />;
  }

  return (
    <Text
      allowFontScaling={false}
      accessible={false}
      style={[
        {
          fontFamily: 'LucideIcons',
          fontSize: size,
          lineHeight: size,
          width: size,
          height: size,
          textAlign: 'center',
          color,
        },
        style,
      ]}
    >
      {String.fromCodePoint(codepoint)}
    </Text>
  );
}
