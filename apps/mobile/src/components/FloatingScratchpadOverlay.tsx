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
import { useMoraTheme } from '../theme/ThemeProvider.tsx';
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
  const motion = useMoraMotion();
  const { width } = useWindowDimensions();
  const [manualClear, setManualClear] = useState(0);

  const drawerWidth = Math.min(350, Math.max(260, width - 32));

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
            {
              width: drawerWidth,
              backgroundColor: theme.colors.bgCardElevated,
              borderColor: theme.colors.borderSubtle,
              borderRadius: theme.radius.card,
            },
          ]}
        >
          <View style={[styles.header, { borderBottomColor: theme.colors.borderSubtle }]}>
            <Text style={[styles.title, { color: theme.colors.textPrimary }]}>草稿</Text>
            <View style={styles.headerActions}>
              <MoraPressable
                onPress={() => setManualClear((n) => n + 1)}
                feedback="tap"
                noRipple
                style={styles.actionBtn}
              >
                <Text style={[styles.actionText, { color: theme.colors.textSecondary }]}>清空</Text>
              </MoraPressable>
              <MoraPressable onPress={onClose} feedback="tap" noRipple style={styles.actionBtn}>
                <Text style={[styles.actionText, { color: theme.colors.textPrimary }]}>收起</Text>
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
    borderWidth: 1,
    overflow: 'hidden',
    elevation: 8,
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
    fontWeight: '600',
  },
  headerActions: {
    flexDirection: 'row',
    gap: 12,
  },
  actionBtn: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  actionText: {
    fontSize: 13,
    fontWeight: '500',
  },
  canvas: {
    flex: 1,
  },
});
