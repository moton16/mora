import { requireNativeViewManager } from 'expo-modules-core';
import type React from 'react';
import { Platform, StyleSheet, Text, View, type ViewProps } from 'react-native';

export interface InkSlotProps extends ViewProps {
  /** Pass wordId or counter; native canvas clears immediately when this changes. */
  clearTrigger?: string | number;
  /** Lock ink during dictation verification (allows finger scroll without marking). */
  readOnly?: boolean;
  /** Allow finger drawing on phones without stylus (default false on tablets). */
  allowFingerDraw?: boolean;
  penColor?: string;
  strokeWidth?: number;
  onInkChange?: (event: { nativeEvent: { hasInk: boolean; strokeCount: number } }) => void;
}

export interface DictationCanvasSlotProps extends InkSlotProps {
  lineSpacing?: number;
  lineColor?: string;
  showRuledLines?: boolean;
}

type NativeInkProps = DictationCanvasSlotProps & { clearTrigger?: string };

let NativeStylusInkView: React.ComponentType<NativeInkProps> | null = null;
if (Platform.OS === 'android') {
  try {
    NativeStylusInkView = requireNativeViewManager<NativeInkProps>('MoraInk');
  } catch {
    NativeStylusInkView = null;
  }
}

/**
 * Contract C14 wrapper: enforces `collapsable={false}` to prevent Fabric View Flattening
 * from breaking native MotionEvent TOOL_TYPE_STYLUS / TOOL_TYPE_FINGER splitting.
 */
export function InkScratchpadSlot({
  clearTrigger,
  readOnly = false,
  allowFingerDraw = false,
  penColor = '#1E1A16',
  strokeWidth = 2.5,
  onInkChange,
  style,
  ...rest
}: InkSlotProps) {
  const triggerStr = clearTrigger !== undefined ? String(clearTrigger) : undefined;

  return (
    <View collapsable={false} style={[styles.slot, style]} {...rest}>
      {NativeStylusInkView ? (
        <NativeStylusInkView
          style={StyleSheet.absoluteFill}
          clearTrigger={triggerStr}
          readOnly={readOnly}
          allowFingerDraw={allowFingerDraw}
          penColor={penColor}
          strokeWidth={strokeWidth}
          showRuledLines={false}
          onInkChange={onInkChange}
        />
      ) : (
        <View style={styles.fallback}>
          <Text style={styles.fallbackText}>提笔书写</Text>
        </View>
      )}
    </View>
  );
}

export function DictationCanvasSlot({
  clearTrigger,
  readOnly = false,
  allowFingerDraw = false,
  penColor = '#1E1A16',
  strokeWidth = 2.5,
  lineSpacing = 56,
  lineColor = '#3364748B',
  showRuledLines = true,
  onInkChange,
  style,
  ...rest
}: DictationCanvasSlotProps) {
  const triggerStr = clearTrigger !== undefined ? String(clearTrigger) : undefined;

  return (
    <View collapsable={false} style={[styles.slot, style]} {...rest}>
      {NativeStylusInkView ? (
        <NativeStylusInkView
          style={StyleSheet.absoluteFill}
          clearTrigger={triggerStr}
          readOnly={readOnly}
          allowFingerDraw={allowFingerDraw}
          penColor={penColor}
          strokeWidth={strokeWidth}
          lineSpacing={lineSpacing}
          lineColor={lineColor}
          showRuledLines={showRuledLines}
          onInkChange={onInkChange}
        />
      ) : (
        <View style={styles.fallback}>
          <Text style={styles.fallbackText}>听音默写</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  slot: {
    flex: 1,
    overflow: 'hidden',
  },
  fallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fallbackText: {
    fontSize: 13,
    opacity: 0.45,
  },
});
