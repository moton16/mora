import { useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  SlideInRight,
  SlideOutRight,
} from 'react-native-reanimated';
import { InkScratchpadSlot } from '../../modules/mora-native/src/index.ts';
import { useMoraMotion } from '../motion/useMoraMotion.ts';
import { getCardSurfaceStyle } from '../theme/surfaceStyles.ts';
import { useMoraFonts, useMoraTheme, useMoraThemeSemantics } from '../theme/ThemeProvider.tsx';
import { MoraIcon } from './MoraIcon.tsx';
import { MoraPressable } from './MoraPressable.tsx';

interface FloatingScratchpadOverlayProps {
  open: boolean;
  onClose: () => void;
  clearTrigger: string;
  allowFingerDraw: boolean;
}

/**
 * Design System v2 §1 Principle 2:
 * Floating right-side overlay drawer for handwriting scratchpad.
 * Never occupies a permanent side column and never shifts word head coordinates.
 * Animates only the outer drawer wrapper (never touches StylusInkView touch layer).
 */
export function FloatingScratchpadOverlay({
  open,
  onClose,
  clearTrigger,
  allowFingerDraw,
}: FloatingScratchpadOverlayProps) {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();
  const motion = useMoraMotion();
  const { width } = useWindowDimensions();
  const [manualClear, setManualClear] = useState(0);

  const fontSemiBold = fonts.sansSemiBold
    ? { fontFamily: fonts.sansSemiBold }
    : { fontWeight: '600' as const };

  const drawerWidth = Math.min(350, Math.max(260, width - 32));
  const drawerSurface = getCardSurfaceStyle(theme, semantics, {
    radius: theme.radius.card,
    elevated: true,
  });

  return (
    <View style={styles.backdrop} pointerEvents={open ? 'box-none' : 'none'}>
      {open && (
        <Animated.View
          entering={motion.reduced ? undefined : FadeIn.duration(140)}
          exiting={motion.reduced ? undefined : FadeOut.duration(120)}
          style={styles.dismissArea}
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        </Animated.View>
      )}
      {open && (
        <Animated.View
          entering={
            motion.reduced ? undefined : SlideInRight.duration(180).easing(Easing.out(Easing.cubic))
          }
          exiting={
            motion.reduced ? undefined : SlideOutRight.duration(140).easing(Easing.in(Easing.quad))
          }
          style={[
            styles.drawer,
            drawerSurface,
            {
              width: drawerWidth,
            },
          ]}
        >
          <View style={[styles.header, { borderBottomColor: semantics.dividerSubtle }]}>
            <Text style={[styles.title, fontSemiBold, { color: theme.colors.textPrimary }]}>
              草稿
            </Text>
            <View style={styles.headerActions}>
              <MoraPressable
                onPress={() => setManualClear((n) => n + 1)}
                feedback="tap"
                noRipple
                accessibilityLabel="清空"
                style={styles.iconActionBtn}
              >
                <MoraIcon name="rotate-ccw" size={16} color={theme.colors.textSecondary} />
              </MoraPressable>
              <MoraPressable
                onPress={onClose}
                feedback="tap"
                noRipple
                accessibilityLabel="收起"
                style={styles.iconActionBtn}
              >
                <MoraIcon name="x" size={18} color={theme.colors.textPrimary} />
              </MoraPressable>
            </View>
          </View>

          <InkScratchpadSlot
            style={styles.canvas}
            clearTrigger={`${clearTrigger}-${manualClear}`}
            penColor={theme.colors.inkDefault}
            strokeWidth={2.5}
            allowFingerDraw={allowFingerDraw}
          />
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    flexDirection: 'row',
    justifyContent: 'flex-end',
    padding: 16,
    zIndex: 40,
  },
  dismissArea: {
    flex: 1,
  },
  drawer: {
    height: '100%',
    overflow: 'hidden',
  },
  header: {
    height: 48,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: {
    fontSize: 15,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iconActionBtn: {
    width: 32,
    height: 32,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  canvas: {
    flex: 1,
  },
});
