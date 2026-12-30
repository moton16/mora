import type { WordNoteRecord } from '@mora/core/domain';
import type { MoraFsrsCard } from '@mora/core/fsrs';
import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import type { MobileWordCard, WordStatus } from '../data/starterWords.ts';
import { useMoraMotion } from '../motion/useMoraMotion.ts';
import type { NoteSaveState } from '../store/useMobileStudyStore.ts';
import { getCardSurfaceStyle } from '../theme/surfaceStyles.ts';
import { useMoraFonts, useMoraTheme, useMoraThemeSemantics } from '../theme/ThemeProvider.tsx';
import { MoraIcon } from './MoraIcon.tsx';
import { MoraPressable } from './MoraPressable.tsx';

export type MobileAuxTabId = 'colloc' | 'derive' | 'root' | 'confusion' | 'note';

export const MOBILE_AUX_TABS: readonly { id: MobileAuxTabId; label: string }[] = [
  { id: 'colloc', label: '搭配' },
  { id: 'derive', label: '派生' },
  { id: 'root', label: '词根' },
  { id: 'confusion', label: '辨析' },
  { id: 'note', label: '笔记' },
] as const;

interface MobileWordAuxCardProps {
  word: MobileWordCard;
  activeTab: MobileAuxTabId;
  onTabChange: (tab: MobileAuxTabId) => void;
  noteValue: string;
  onNoteChange: (next: string) => void;
  noteSaveState?: NoteSaveState;
  agentNotes?: readonly WordNoteRecord[];
  onAdoptAgentNote?: (contentMd: string) => void;
  cardsById: Record<string, MoraFsrsCard>;
  derivationStatuses: Record<string, WordStatus>;
  onToggleMasterDerivation: (wordId: string) => void;
  onSpeakDerivation?: (wordText: string) => void;
  memoryStats?: {
    stabilityDays: number;
    retrievabilityPct: number;
    nextIntervalDays: number;
  } | null;
}

function resolveLiveDerivationStatus(
  id: string,
  fallback: WordStatus,
  cardsById: Record<string, MoraFsrsCard>,
  derivationStatuses: Record<string, WordStatus>,
): WordStatus {
  const card = cardsById[id];
  if (card) {
    if (card.is_mastered === 1) return 'mastered';
    if (card.is_leech === 1) return 'leech';
    if (card.reps > 0) return 'learning';
    return 'new';
  }
  return derivationStatuses[id] ?? fallback;
}

/**
 * Design System v2 5-Tab Mnemonic Card for Learn & Review reveal screens:
 * - Tabs: 搭配 / 派生（活态联动标熟）/ 词根 / 辨析 / 笔记
 * - Memory metrics stay hidden behind the footer toggle in Review mode.
 */
export function MobileWordAuxCard({
  word,
  activeTab,
  onTabChange,
  noteValue,
  onNoteChange,
  noteSaveState = 'idle',
  agentNotes = [],
  onAdoptAgentNote,
  cardsById,
  derivationStatuses,
  onToggleMasterDerivation,
  onSpeakDerivation,
  memoryStats = null,
}: MobileWordAuxCardProps) {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();
  const motion = useMoraMotion();
  const [infoOpen, setInfoOpen] = useState(false);
  const [enDefsOpen, setEnDefsOpen] = useState(false);
  const [agentNotesOpen, setAgentNotesOpen] = useState(false);

  const fontRegular = fonts.sansRegular
    ? { fontFamily: fonts.sansRegular }
    : { fontWeight: '400' as const };
  const fontMedium = fonts.sansMedium
    ? { fontFamily: fonts.sansMedium }
    : { fontWeight: '500' as const };
  const fontSemiBold = fonts.sansSemiBold
    ? { fontFamily: fonts.sansSemiBold }
    : { fontWeight: '600' as const };

  const cardSurface = getCardSurfaceStyle(theme, semantics, { radius: theme.radius.card });

  const statusDotColor = (status: WordStatus): string => {
    if (status === 'mastered') return theme.colors.statusGood;
    if (status === 'leech') return theme.colors.statusAgain;
    if (status === 'learning') return theme.colors.accentPrimary;
    return semantics.trackSubtle;
  };

  return (
    <View style={[styles.card, cardSurface]}>
      <Animated.View
        key={`${word.id}-${activeTab}`}
        entering={motion.reduced ? undefined : FadeIn.duration(130)}
        style={styles.body}
      >
        {activeTab === 'colloc' && (
          <View style={styles.listStack}>
            {word.collocations.length > 0 ? (
              word.collocations.map((item, idx) => (
                <View
                  key={`${item.phrase}-${item.zh}`}
                  style={[
                    styles.collocRow,
                    idx > 0 && {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: semantics.dividerSubtle,
                      paddingTop: 12,
                    },
                  ]}
                >
                  <Text
                    style={[styles.collocEn, fontSemiBold, { color: theme.colors.textPrimary }]}
                  >
                    {item.phrase}
                  </Text>
                  <Text
                    style={[styles.collocZh, fontRegular, { color: theme.colors.textSecondary }]}
                  >
                    {item.zh}
                  </Text>
                </View>
              ))
            ) : (
              <Text style={[styles.emptyHint, { color: theme.colors.textMuted }]}>
                暂无常用搭配
              </Text>
            )}
          </View>
        )}

        {activeTab === 'derive' && (
          <View style={styles.listStack}>
            {word.derivations.length > 0 ? (
              word.derivations.map((rel, idx) => {
                const status = resolveLiveDerivationStatus(
                  rel.id,
                  rel.status,
                  cardsById,
                  derivationStatuses,
                );
                const isMastered = status === 'mastered';
                return (
                  <View
                    key={rel.id}
                    style={[
                      styles.deriveRow,
                      idx > 0 && {
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: semantics.dividerSubtle,
                        paddingTop: 12,
                      },
                    ]}
                  >
                    <View style={[styles.statusDot, { backgroundColor: statusDotColor(status) }]} />
                    <MoraPressable
                      onPress={() => onSpeakDerivation?.(rel.word)}
                      feedback="tap"
                      noRipple
                      scaleTo={0.985}
                      style={styles.deriveMain}
                    >
                      <View style={styles.deriveTop}>
                        <Text
                          style={[
                            styles.deriveWord,
                            fontSemiBold,
                            { color: theme.colors.textPrimary },
                          ]}
                        >
                          {rel.word}
                        </Text>
                        <Text
                          style={[styles.derivePos, fontRegular, { color: theme.colors.textMuted }]}
                        >
                          {rel.pos}
                        </Text>
                      </View>
                      {rel.zh.length > 0 && (
                        <Text
                          numberOfLines={2}
                          style={[
                            styles.deriveZh,
                            fontRegular,
                            { color: theme.colors.textSecondary },
                          ]}
                        >
                          {rel.zh}
                        </Text>
                      )}
                    </MoraPressable>
                    <MoraPressable
                      onPress={() => onToggleMasterDerivation(rel.id)}
                      feedback="select"
                      style={[
                        styles.masterBtn,
                        {
                          backgroundColor: isMastered
                            ? theme.colors.bgCardElevated
                            : semantics.trackSubtle,
                          borderRadius: theme.radius.pill,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.masterBtnText,
                          fontMedium,
                          {
                            color: isMastered
                              ? theme.colors.statusGood
                              : theme.colors.textSecondary,
                          },
                        ]}
                      >
                        {isMastered ? '已熟' : '标熟'}
                      </Text>
                    </MoraPressable>
                  </View>
                );
              })
            ) : (
              <Text style={[styles.emptyHint, { color: theme.colors.textMuted }]}>
                暂无关联派生词
              </Text>
            )}
          </View>
        )}

        {activeTab === 'root' && (
          <View style={styles.rootStack}>
            {word.etymology.origin.length > 0 && (
              <Text style={[styles.originLabel, fontMedium, { color: theme.colors.textMuted }]}>
                词源：{word.etymology.origin}
              </Text>
            )}
            {word.etymology.morphemes.length > 0 && (
              <View style={styles.chipWrap}>
                {word.etymology.morphemes.map((part) => (
                  <View
                    key={part}
                    style={[
                      styles.rootChip,
                      {
                        backgroundColor: theme.colors.bgCardElevated,
                        borderRadius: theme.radius.pill,
                      },
                    ]}
                  >
                    <Text
                      style={[styles.rootChipText, fontMedium, { color: theme.colors.textPrimary }]}
                    >
                      {part}
                    </Text>
                  </View>
                ))}
              </View>
            )}
            <Text style={[styles.rootChain, fontRegular, { color: theme.colors.textPrimary }]}>
              {word.etymology.chain || '暂无词根拆解'}
            </Text>
          </View>
        )}

        {activeTab === 'confusion' && (
          <View style={styles.listStack}>
            {word.confusions.length > 0 ? (
              word.confusions.map((item, idx) => (
                <View
                  key={`${item.word}-${item.diff}`}
                  style={[
                    styles.confusionRow,
                    idx > 0 && {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: semantics.dividerSubtle,
                      paddingTop: 12,
                    },
                  ]}
                >
                  <View style={styles.deriveTop}>
                    <Text
                      style={[
                        styles.confusionWord,
                        fontSemiBold,
                        { color: theme.colors.accentPrimary },
                      ]}
                    >
                      {item.word}
                    </Text>
                    {item.meaningZh && (
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.derivePos,
                          fontRegular,
                          { color: theme.colors.textMuted, flex: 1 },
                        ]}
                      >
                        {item.meaningZh}
                      </Text>
                    )}
                  </View>
                  <Text
                    style={[
                      styles.confusionDiff,
                      fontRegular,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    {item.diff}
                  </Text>
                </View>
              ))
            ) : (
              <Text style={[styles.emptyHint, { color: theme.colors.textMuted }]}>
                暂无易混词辨析
              </Text>
            )}
          </View>
        )}

        {activeTab === 'note' && (
          <View style={styles.noteWrap}>
            <TextInput
              value={noteValue}
              onChangeText={onNoteChange}
              multiline
              textAlignVertical="top"
              placeholder="写下你的记忆联想或例句笔记…"
              placeholderTextColor={theme.colors.textMuted}
              style={[
                styles.noteInput,
                {
                  backgroundColor: theme.colors.bgCardElevated,
                  color: theme.colors.textPrimary,
                  borderRadius: theme.radius.button,
                },
              ]}
            />
            <View style={styles.noteStatusRow}>
              <Text
                style={[
                  styles.noteStatusText,
                  fontRegular,
                  {
                    color:
                      noteSaveState === 'error'
                        ? theme.colors.statusAgain
                        : noteSaveState === 'saved'
                          ? theme.colors.statusGood
                          : theme.colors.textMuted,
                  },
                ]}
              >
                {noteSaveState === 'saving'
                  ? '保存中…'
                  : noteSaveState === 'saved'
                    ? '已保存'
                    : noteSaveState === 'error'
                      ? '保存失败，请重试'
                      : '本地自动保存，切词即刻落盘'}
              </Text>
            </View>

            {agentNotes.length > 0 && (
              <View style={[styles.agentNotesBox, { borderTopColor: semantics.dividerSubtle }]}>
                <MoraPressable
                  feedback="tap"
                  noRipple
                  onPress={() => setAgentNotesOpen((v) => !v)}
                  style={styles.collapseHeader}
                >
                  <Text
                    style={[
                      styles.collapseTitle,
                      fontMedium,
                      { color: theme.colors.textSecondary },
                    ]}
                  >
                    AI 助记（{agentNotes.length} 条）
                  </Text>
                  <MoraIcon
                    name={agentNotesOpen ? 'chevron-down' : 'chevron-right'}
                    size={14}
                    color={theme.colors.textMuted}
                  />
                </MoraPressable>
                {agentNotesOpen &&
                  agentNotes.map((an) => (
                    <View
                      key={an.id}
                      style={[
                        styles.agentNoteCard,
                        {
                          backgroundColor: theme.colors.bgCardElevated,
                          borderRadius: theme.radius.button,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.agentNoteBody,
                          fontRegular,
                          { color: theme.colors.textPrimary },
                        ]}
                      >
                        {an.contentMd}
                      </Text>
                      {onAdoptAgentNote && (
                        <MoraPressable
                          feedback="select"
                          onPress={() => onAdoptAgentNote(an.contentMd)}
                          style={styles.adoptBtn}
                        >
                          <Text
                            style={[
                              styles.adoptBtnText,
                              fontMedium,
                              { color: theme.colors.accentPrimary },
                            ]}
                          >
                            采纳到我的笔记
                          </Text>
                        </MoraPressable>
                      )}
                    </View>
                  ))}
              </View>
            )}
          </View>
        )}
      </Animated.View>

      {word.enDefsSa && word.enDefsSa.length > 0 && (
        <View style={[styles.enDefsBox, { borderTopColor: semantics.dividerSubtle }]}>
          <MoraPressable
            feedback="tap"
            noRipple
            onPress={() => setEnDefsOpen((v) => !v)}
            style={styles.collapseHeader}
          >
            <Text style={[styles.collapseTitle, fontMedium, { color: theme.colors.textSecondary }]}>
              英英释义（{word.enDefsSa.length}）
            </Text>
            <MoraIcon
              name={enDefsOpen ? 'chevron-down' : 'chevron-right'}
              size={14}
              color={theme.colors.textMuted}
            />
          </MoraPressable>
          {enDefsOpen && (
            <View style={styles.enDefsList}>
              {word.enDefsSa.map((ed) => (
                <Text
                  key={`${ed.pos}-${ed.register ?? ''}-${ed.def}`}
                  style={[styles.enDefText, fontRegular, { color: theme.colors.textPrimary }]}
                >
                  {ed.pos ? (
                    <Text style={[fontMedium, { color: theme.colors.textMuted }]}>{ed.pos} </Text>
                  ) : null}
                  {ed.register ? (
                    <Text style={{ color: theme.colors.textMuted }}>[{ed.register}] </Text>
                  ) : null}
                  {ed.def}
                </Text>
              ))}
              <Text style={[styles.enDefFooter, fontRegular, { color: theme.colors.textMuted }]}>
                来源：{word.enDefsSa[0]?.source ?? 'Wiktionary'} · 许可：
                {word.enDefsSa[0]?.license ?? 'CC BY-SA'}
              </Text>
            </View>
          )}
        </View>
      )}

      {memoryStats && infoOpen && (
        <Animated.View
          entering={motion.reduced ? undefined : FadeIn.duration(140)}
          style={[
            styles.memoryBox,
            {
              backgroundColor: theme.colors.bgCardElevated,
              borderTopColor: semantics.dividerSubtle,
            },
          ]}
        >
          <View style={styles.memoryCell}>
            <Text style={[styles.memoryLabel, fontRegular, { color: theme.colors.textMuted }]}>
              记忆稳定度
            </Text>
            <Text style={[styles.memoryVal, fontSemiBold, { color: theme.colors.textPrimary }]}>
              {memoryStats.stabilityDays} 天
            </Text>
          </View>
          <View style={styles.memoryCell}>
            <Text style={[styles.memoryLabel, fontRegular, { color: theme.colors.textMuted }]}>
              当前回忆率
            </Text>
            <Text style={[styles.memoryVal, fontSemiBold, { color: theme.colors.textPrimary }]}>
              {memoryStats.retrievabilityPct}%
            </Text>
          </View>
          <View style={styles.memoryCell}>
            <Text style={[styles.memoryLabel, fontRegular, { color: theme.colors.textMuted }]}>
              预计下次复习
            </Text>
            <Text style={[styles.memoryVal, fontSemiBold, { color: theme.colors.textPrimary }]}>
              {memoryStats.nextIntervalDays} 天后
            </Text>
          </View>
        </Animated.View>
      )}

      <View style={[styles.footer, { borderTopColor: semantics.dividerSubtle }]}>
        <View style={styles.tabRow}>
          {MOBILE_AUX_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <MoraPressable
                key={tab.id}
                onPress={() => onTabChange(tab.id)}
                feedback="tap"
                scaleTo={0.96}
                style={[
                  styles.tabBtn,
                  active && {
                    backgroundColor: theme.colors.bgCardElevated,
                    borderRadius: theme.radius.pill,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.tabLabel,
                    active ? fontSemiBold : fontMedium,
                    {
                      color: active ? theme.colors.accentPrimary : theme.colors.textMuted,
                    },
                  ]}
                >
                  {tab.label}
                </Text>
              </MoraPressable>
            );
          })}
        </View>

        {memoryStats && (
          <MoraPressable
            onPress={() => setInfoOpen((v) => !v)}
            feedback="tap"
            scaleTo={0.94}
            accessibilityLabel="记忆详情"
            style={[
              styles.infoBtn,
              infoOpen && {
                backgroundColor: theme.colors.bgCardElevated,
                borderRadius: theme.radius.pill,
              },
            ]}
          >
            <MoraIcon
              name="info"
              size={16}
              color={infoOpen ? theme.colors.accentPrimary : theme.colors.textMuted}
            />
          </MoraPressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    width: '100%',
    overflow: 'hidden',
  },
  body: {
    padding: 16,
    minHeight: 88,
  },
  listStack: {
    gap: 12,
  },
  collocRow: {
    gap: 4,
  },
  collocEn: {
    fontSize: 14,
  },
  collocZh: {
    fontSize: 13,
    lineHeight: 20,
  },
  deriveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  deriveMain: {
    flex: 1,
    gap: 4,
  },
  deriveTop: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 8,
  },
  deriveWord: {
    fontSize: 15,
  },
  derivePos: {
    fontSize: 12,
  },
  deriveZh: {
    fontSize: 13,
    lineHeight: 19,
  },
  masterBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  masterBtnText: {
    fontSize: 12,
  },
  rootStack: {
    gap: 12,
  },
  originLabel: {
    fontSize: 12,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  rootChip: {
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  rootChipText: {
    fontSize: 12,
  },
  rootChain: {
    fontSize: 14,
    lineHeight: 22,
  },
  confusionRow: {
    gap: 4,
  },
  confusionWord: {
    fontSize: 14,
  },
  confusionDiff: {
    fontSize: 13,
    lineHeight: 20,
  },
  noteWrap: {
    width: '100%',
    gap: 8,
  },
  noteInput: {
    minHeight: 84,
    padding: 12,
    fontSize: 14,
    lineHeight: 21,
  },
  noteStatusRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  noteStatusText: {
    fontSize: 11,
  },
  agentNotesBox: {
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  collapseHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  collapseTitle: {
    fontSize: 12,
  },
  agentNoteCard: {
    padding: 12,
    gap: 8,
  },
  agentNoteBody: {
    fontSize: 13,
    lineHeight: 20,
  },
  adoptBtn: {
    alignSelf: 'flex-end',
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  adoptBtnText: {
    fontSize: 12,
  },
  enDefsBox: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  enDefsList: {
    gap: 6,
  },
  enDefText: {
    fontSize: 13,
    lineHeight: 19,
  },
  enDefFooter: {
    fontSize: 11,
    paddingTop: 4,
  },
  emptyHint: {
    fontSize: 13,
    paddingVertical: 8,
  },
  memoryBox: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  memoryCell: {
    flex: 1,
    gap: 4,
  },
  memoryLabel: {
    fontSize: 11,
  },
  memoryVal: {
    fontSize: 13,
    fontVariant: ['tabular-nums'],
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  tabRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 4,
    flex: 1,
  },
  tabBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  tabLabel: {
    fontSize: 13,
  },
  infoBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
