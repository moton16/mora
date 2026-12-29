import { useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import type { MobileAuditLogItem } from '../data/starterWords.ts';
import { useBreakpoint } from '../layout/useBreakpoint.ts';
import { useMoraTheme } from '../theme/ThemeProvider.tsx';
import { MoraPressable } from './MoraPressable.tsx';

interface AuditHistoryDrawerProps {
  open: boolean;
  onClose: () => void;
  auditLogs: MobileAuditLogItem[];
  onRevertOp: (opId: string) => Promise<void>;
}

function formatShortTimestamp(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`;
}

/**
 * Mobile / Tablet Audit History & One-Click Partial Revert Drawer:
 * - Compact: smooth bottom sheet
 * - Medium / Expanded: right-aligned drawer card
 * - Calls shared `@mora/core/sync` partial revert (preserves user reviews & modifications).
 */
export function AuditHistoryDrawer({
  open,
  onClose,
  auditLogs,
  onRevertOp,
}: AuditHistoryDrawerProps) {
  const theme = useMoraTheme();
  const layout = useBreakpoint();
  const { width, height } = useWindowDimensions();
  const [revertingId, setRevertingId] = useState<string | null>(null);

  const isWide = layout.tier !== 'compact';
  const sheetWidth = isWide ? Math.min(420, width - 48) : width;
  const maxSheetHeight = isWide ? height - 48 : Math.round(height * 0.78);

  const handleRevert = async (opId: string) => {
    setRevertingId(opId);
    try {
      await onRevertOp(opId);
    } finally {
      setRevertingId(null);
    }
  };

  return (
    <Modal
      visible={open}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={[styles.backdrop, isWide ? styles.backdropWide : styles.backdropCompact]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View
          style={[
            styles.sheet,
            {
              width: sheetWidth,
              maxHeight: maxSheetHeight,
              backgroundColor: theme.colors.bgCard,
              borderTopLeftRadius: theme.radius.card,
              borderTopRightRadius: theme.radius.card,
              borderBottomLeftRadius: isWide ? theme.radius.card : 0,
              borderBottomRightRadius: isWide ? theme.radius.card : 0,
            },
          ]}
        >
          <View style={[styles.header, { borderBottomColor: theme.colors.borderSubtle }]}>
            <View style={styles.headerTitleGroup}>
              <Text style={[styles.title, { color: theme.colors.textPrimary }]}>整理记录</Text>
              <Text style={[styles.subtitle, { color: theme.colors.textMuted }]}>
                已手动复习过的词条不会被误撤回
              </Text>
            </View>
            <MoraPressable onPress={onClose} feedback="tap" noRipple style={styles.closeBtn}>
              <Text style={[styles.closeText, { color: theme.colors.textSecondary }]}>关闭</Text>
            </MoraPressable>
          </View>

          <ScrollView contentContainerStyle={styles.listContent}>
            {auditLogs.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={[styles.emptyTitle, { color: theme.colors.textSecondary }]}>
                  暂无整理记录
                </Text>
                <Text style={[styles.emptySub, { color: theme.colors.textMuted }]}>
                  当学习助手帮你调整计划、补充笔记或生成巩固短文后，会在这里留档并支持随时撤回。
                </Text>
              </View>
            ) : (
              auditLogs.map((entry) => {
                const isFull = entry.revertStatus === 'full';
                const isPartial = entry.revertStatus === 'partial';
                const busy = revertingId === entry.opId;
                const statusText = isFull ? '已撤回' : isPartial ? '已部分撤回' : '可撤回';
                const statusColor = isFull
                  ? theme.colors.textMuted
                  : isPartial
                    ? theme.colors.statusHard
                    : theme.colors.accentPrimary;

                return (
                  <View
                    key={entry.opId}
                    style={[
                      styles.itemCard,
                      {
                        backgroundColor: theme.colors.bgCardElevated,
                        borderRadius: theme.radius.button,
                      },
                    ]}
                  >
                    <View style={styles.itemMetaRow}>
                      <Text style={[styles.itemMeta, { color: theme.colors.textMuted }]}>
                        {formatShortTimestamp(entry.createdAt)} · 涉及 {entry.affectedCount} 项
                      </Text>
                      <Text style={[styles.itemStatus, { color: statusColor }]}>{statusText}</Text>
                    </View>

                    <Text style={[styles.itemSummary, { color: theme.colors.textPrimary }]}>
                      {entry.summary}
                    </Text>

                    {entry.reason.length > 0 && entry.reason !== entry.summary && (
                      <Text style={[styles.itemReason, { color: theme.colors.textSecondary }]}>
                        说明：{entry.reason}
                      </Text>
                    )}

                    <View style={styles.itemFooter}>
                      <MoraPressable
                        disabled={isFull || busy}
                        onPress={() => void handleRevert(entry.opId)}
                        feedback="soft"
                        style={[
                          styles.revertBtn,
                          {
                            backgroundColor: theme.colors.bgCard,
                            borderRadius: theme.radius.pill,
                            opacity: isFull || busy ? 0.5 : 1,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.revertBtnText,
                            {
                              color: isFull ? theme.colors.textMuted : theme.colors.statusAgain,
                            },
                          ]}
                        >
                          {busy
                            ? '正在撤回…'
                            : isFull
                              ? '已撤回'
                              : isPartial
                                ? '再次尝试撤回其余项'
                                : '撤回此项'}
                        </Text>
                      </MoraPressable>
                    </View>
                  </View>
                );
              })
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.36)',
  },
  backdropCompact: {
    justifyContent: 'flex-end',
  },
  backdropWide: {
    justifyContent: 'center',
    alignItems: 'flex-end',
    padding: 24,
  },
  sheet: {
    overflow: 'hidden',
    elevation: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  headerTitleGroup: {
    flex: 1,
    gap: 4,
  },
  title: {
    fontSize: 17,
    fontWeight: '600',
  },
  subtitle: {
    fontSize: 12,
  },
  closeBtn: {
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  closeText: {
    fontSize: 14,
    fontWeight: '500',
  },
  listContent: {
    padding: 16,
    gap: 12,
  },
  emptyBox: {
    paddingVertical: 32,
    paddingHorizontal: 16,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  emptySub: {
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'center',
  },
  itemCard: {
    padding: 16,
    gap: 8,
  },
  itemMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  itemMeta: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  itemStatus: {
    fontSize: 12,
    fontWeight: '500',
  },
  itemSummary: {
    fontSize: 14,
    lineHeight: 21,
    fontWeight: '500',
  },
  itemReason: {
    fontSize: 12,
    lineHeight: 18,
  },
  itemFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginTop: 4,
  },
  revertBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  revertBtnText: {
    fontSize: 13,
    fontWeight: '500',
  },
});
