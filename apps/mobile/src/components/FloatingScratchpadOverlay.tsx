import { useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { InkScratchpadSlot } from '../../modules/mora-native/src/index.ts';
import { useMoraTheme } from '../theme/ThemeProvider.tsx';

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
 */
export function FloatingScratchpadOverlay({
  open,
  onClose,
  clearTrigger,
  allowFingerDraw,
}: FloatingScratchpadOverlayProps) {
  const theme = useMoraTheme();
  const { width } = useWindowDimensions();
  const [manualClear, setManualClear] = useState(0);

  if (!open) return null;

  const drawerWidth = Math.min(350, Math.max(260, width - 32));

  return (
    <View style={styles.backdrop} pointerEvents="box-none">
      <Pressable style={styles.dismissArea} onPress={onClose} />
      <View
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
            <Pressable
              onPress={() => setManualClear((n) => n + 1)}
              style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
            >
              <Text style={[styles.actionText, { color: theme.colors.textSecondary }]}>清空</Text>
            </Pressable>
            <Pressable
              onPress={onClose}
              style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
            >
              <Text style={[styles.actionText, { color: theme.colors.textPrimary }]}>收起</Text>
            </Pressable>
          </View>
        </View>

        <InkScratchpadSlot
          style={styles.canvas}
          clearTrigger={`${clearTrigger}-${manualClear}`}
          penColor={theme.colors.inkDefault}
          strokeWidth={2.5}
          allowFingerDraw={allowFingerDraw}
        />
      </View>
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
  pressed: {
    opacity: 0.6,
  },
  canvas: {
    flex: 1,
  },
});
