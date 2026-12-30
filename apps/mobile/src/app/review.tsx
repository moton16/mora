import { REVIEW_RATING } from '@mora/core/fsrs';
import { getCurrentReviewEntry, isReviewSpoilerAllowed } from '@mora/core/machine';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  FadeInUp,
  LinearTransition,
} from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { FloatingScratchpadOverlay } from '../components/FloatingScratchpadOverlay.tsx';
import { type MobileAuxTabId, MobileWordAuxCard } from '../components/MobileWordAuxCard.tsx';
import { MoraIcon } from '../components/MoraIcon.tsx';
import {
  MoraOutcomeBadge,
  MoraSpeakPulse,
  MoraToast,
  type OutcomeTone,
} from '../components/MoraMotionParts.tsx';
import { MoraPressable } from '../components/MoraPressable.tsx';
import { triggerMobileFeedback } from '../feedback/mobileFeedback.ts';
import { useBreakpoint } from '../layout/useBreakpoint.ts';
import { useMoraMotion } from '../motion/useMoraMotion.ts';
import { selectLiveMemoryStats, useMobileStudyStore } from '../store/useMobileStudyStore.ts';
import { getCardSurfaceStyle } from '../theme/surfaceStyles.ts';
import { useMoraFonts, useMoraTheme, useMoraThemeSemantics } from '../theme/ThemeProvider.tsx';

/**
 * Design System v2 Review Screen:
 * - Zero spoilers while `isReviewSpoilerAllowed(session) === false`
 * - Example hint automatically downgrades Good -> Hard in `@mora/core/machine`
 * - Equal-width, equal-weight 3-button rating bar (18x3 accent dash only, no solid green CTA)
 * - Delayed commit with symmetric `下一词 | 记错了` regret channel
 * - Differentiated tactile/audio feedback + post-reveal rating pill so choices feel unmistakable
 */
export default function ReviewScreen() {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();
  const motion = useMoraMotion();
  const layout = useBreakpoint();
  const router = useRouter();
  const study = useMobileStudyStore();
  const [scratchOpen, setScratchOpen] = useState(false);
  const [auxTab, setAuxTab] = useState<MobileAuxTabId>('colloc');
  const [speakPulse, setSpeakPulse] = useState(0);
  const [showStickySpeak, setShowStickySpeak] = useState(false);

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
  const btnSurface = getCardSurfaceStyle(theme, semantics, { radius: theme.radius.button });
  const pillSurface = getCardSurfaceStyle(theme, semantics, { radius: theme.radius.pill });

  const autoSpokeKeyRef = useRef<string | null>(null);
  const completeChimePlayedRef = useRef(false);

  const session = study.reviewSession;
  const currentEntry = getCurrentReviewEntry(session);
  const current =
    (currentEntry
      ? (study.wordsById[currentEntry.wordId] ??
        study.words.find((w) => w.id === currentEntry.wordId))
      : null) ?? null;

  const doneCount = session.committedWordIds.length + session.masteredWordIds.length;
  const cardKey = currentEntry ? `${currentEntry.wordId}-${doneCount}` : 'completed';

  useEffect(() => {
    return () => {
      void study.flushAllPendingNotes();
      study.stopSpeech();
    };
  }, [study.stopSpeech, study.flushAllPendingNotes]);

  useEffect(() => {
    if (!cardKey) return;
    setAuxTab('colloc');
    setShowStickySpeak(false);
    void study.flushAllPendingNotes();
  }, [cardKey, study.flushAllPendingNotes]);

  useEffect(() => {
    if (!study.toast) return;
    const t = setTimeout(() => study.clearToast(), 1800);
    return () => clearTimeout(t);
  }, [study.toast, study.clearToast]);

  const revealed = isReviewSpoilerAllowed(session);

  // Auto-pronounce word on prompt entrance when enabled
  useEffect(() => {
    if (session.status !== 'active' || !currentEntry || !current || revealed) return;
    if (!study.autoPlayAudio) return;
    if (autoSpokeKeyRef.current === cardKey) return;
    autoSpokeKeyRef.current = cardKey;
    setSpeakPulse((n) => n + 1);
    void study.speakWord(current);
  }, [
    session.status,
    currentEntry,
    current,
    revealed,
    cardKey,
    study.autoPlayAudio,
    study.speakWord,
  ]);

  // Gentle cadence chime on group completion
  useEffect(() => {
    const isCompleted = session.status === 'completed' || !currentEntry || !current;
    if (isCompleted && !completeChimePlayedRef.current) {
      completeChimePlayedRef.current = true;
      triggerMobileFeedback('complete');
    } else if (!isCompleted) {
      completeChimePlayedRef.current = false;
    }
  }, [session.status, currentEntry, current]);

  const handleSpeakCurrent = useCallback(() => {
    if (!current) return;
    triggerMobileFeedback('tap');
    setSpeakPulse((n) => n + 1);
    void study.speakWord(current);
  }, [current, study]);

  if (session.status === 'completed' || !currentEntry || !current) {
    const emptyQueue = session.totalInitialCount === 0;
    return (
      <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.bgCanvas }]}>
        <Animated.View
          entering={
            motion.reduced ? undefined : FadeInUp.duration(220).easing(Easing.out(Easing.cubic))
          }
          style={styles.centerBox}
        >
          <Text style={[styles.summaryTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
            {emptyQueue ? '当前没有待复习词条' : '本组复习已完成'}
          </Text>
          <Text style={[styles.summarySub, fontRegular, { color: theme.colors.textSecondary }]}>
            {emptyQueue
              ? '可以先去新学一组词，或打开随身听预习'
              : `已完成 ${session.committedWordIds.length} 个词的记忆更新`}
          </Text>
        </Animated.View>
        <View style={styles.bottomBar}>
          <MoraPressable
            feedback="tap"
            onPress={() => router.back()}
            style={[styles.bottomBtn, btnSurface]}
          >
            <Text style={[styles.bottomBtnText, fontMedium, { color: theme.colors.textPrimary }]}>
              返回首页
            </Text>
            <View style={[styles.accentDash, { backgroundColor: theme.colors.statusHard }]} />
          </MoraPressable>
          <MoraPressable
            feedback="select"
            onPress={() => {
              autoSpokeKeyRef.current = null;
              if (emptyQueue) {
                router.replace('/learn');
              } else {
                void study.startReview();
              }
            }}
            style={[styles.bottomBtn, btnSurface]}
          >
            <Text style={[styles.bottomBtnText, fontMedium, { color: theme.colors.textPrimary }]}>
              {emptyQueue ? '去新学' : '继续复习'}
            </Text>
            <View style={[styles.accentDash, { backgroundColor: theme.colors.statusGood }]} />
          </MoraPressable>
        </View>
      </SafeAreaView>
    );
  }

  const hintOpened = session.usedExampleHint;
  const pendingCommit = session.pendingCommit;
  const pendingRating = pendingCommit?.effectiveRating ?? null;
  const phonetic = study.accentMode === 'us' ? current.phoneticUs : current.phoneticUk;
  const memStats = selectLiveMemoryStats(study, current);
  const currentCard = study.cardsById[current.id];
  const isStarred = currentCard?.is_starred === 1;
  const isMastered = currentCard?.is_mastered === 1;
  const agentNotes = study.agentNotesById[current.id] ?? current.agentNotes ?? [];
  const headwordSize = Math.round(38 * study.wordSizeScale);

  let ratingBadge: { tone: OutcomeTone; label: string } | null = null;
  if (revealed && pendingCommit) {
    if (pendingCommit.effectiveRating === REVIEW_RATING.Again) {
      ratingBadge = { tone: 'again', label: '忘记了 · 稍后重练' };
    } else if (pendingCommit.effectiveRating === REVIEW_RATING.Hard) {
      ratingBadge = {
        tone: 'hard',
        label: pendingCommit.downgradedByHint ? '靠例句想起 · 记为模糊' : '模糊 · 缩短复习间隔',
      };
    } else {
      ratingBadge = { tone: 'good', label: '认识' };
    }
  }

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.bgCanvas }]}>
      <View style={styles.topBar}>
        <View style={styles.topLeft}>
          <MoraPressable
            feedback="tap"
            noRipple
            accessibilityLabel="返回"
            onPress={() => {
              study.stopSpeech();
              router.back();
            }}
            style={styles.topIconBtn}
          >
            <MoraIcon name="arrow-left" size={20} color={theme.colors.textSecondary} />
          </MoraPressable>
          <Text style={[styles.progressText, fontRegular, { color: theme.colors.textMuted }]}>
            {Math.min(doneCount + 1, session.totalInitialCount)} / {session.totalInitialCount}
          </Text>
        </View>
        <View style={styles.topRight}>
          {showStickySpeak && (
            <MoraPressable
              feedback="tap"
              noRipple
              accessibilityLabel="重听发音"
              onPress={handleSpeakCurrent}
              style={styles.topIconBtn}
            >
              <MoraIcon name="volume-2" size={18} color={theme.colors.accentPrimary} />
            </MoraPressable>
          )}
          <MoraPressable
            feedback="select"
            noRipple
            accessibilityLabel={isStarred ? '取消收藏' : '收藏'}
            onPress={() => void study.toggleStarWord(current.id)}
            style={styles.topIconBtn}
          >
            <MoraIcon
              name="star"
              size={18}
              color={isStarred ? theme.colors.statusHard : theme.colors.textSecondary}
            />
          </MoraPressable>
          <MoraPressable
            feedback="correct"
            noRipple
            accessibilityLabel={isMastered ? '撤熟' : '标熟'}
            onPress={() => {
              if (isMastered) {
                void study.undoMasteredWord(current.id);
              } else {
                void study.dispatchReview({ type: 'MARK_MASTERED', nowMs: Date.now() });
              }
            }}
            style={styles.topBtn}
          >
            <Text
              style={[
                styles.topBtnText,
                fontMedium,
                { color: isMastered ? theme.colors.statusGood : theme.colors.textSecondary },
              ]}
            >
              {isMastered ? '撤熟' : '熟'}
            </Text>
          </MoraPressable>
          <MoraPressable
            feedback="tap"
            noRipple
            accessibilityLabel="草稿"
            onPress={() => setScratchOpen((v) => !v)}
            style={styles.topIconBtn}
          >
            <MoraIcon
              name="pen-line"
              size={18}
              color={scratchOpen ? theme.colors.accentPrimary : theme.colors.textSecondary}
            />
          </MoraPressable>
        </View>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        scrollEventThrottle={32}
        onScroll={(e) => setShowStickySpeak(e.nativeEvent.contentOffset.y > 120)}
        contentContainerStyle={[styles.canvas, !revealed && styles.canvasFrontCenter]}
      >
        <Animated.View
          key={cardKey}
          entering={motion.reduced ? undefined : FadeIn.duration(140)}
          layout={
            motion.reduced
              ? undefined
              : LinearTransition.duration(180).easing(Easing.out(Easing.cubic))
          }
          style={styles.canvasInner}
        >
          <MoraPressable
            feedback="tap"
            noRipple
            scaleTo={0.985}
            accessibilityLabel={`朗读 ${current.word}`}
            onPress={handleSpeakCurrent}
            style={styles.headwordWrap}
          >
            <Text
              style={[
                styles.headword,
                fontSemiBold,
                { color: theme.colors.textPrimary, fontSize: headwordSize },
              ]}
            >
              {revealed && study.showSyllablesOnReveal ? current.syllables : current.word}
            </Text>
          </MoraPressable>

          {(current.entryType === 'phrase' || current.freqStars) && (
            <View style={styles.metaBadgeRow}>
              {current.entryType === 'phrase' && (
                <Text
                  style={[
                    styles.phraseBadge,
                    fontMedium,
                    {
                      color: theme.colors.accentPrimary,
                      backgroundColor: theme.colors.bgCardElevated,
                    },
                  ]}
                >
                  短语
                </Text>
              )}
              {current.freqStars ? (
                <View style={styles.starsRow} accessibilityLabel={`频度 ${current.freqStars} 级`}>
                  {[1, 2, 3, 4, 5].map((dot) => (
                    <View
                      key={dot}
                      style={[
                        styles.starDot,
                        {
                          backgroundColor:
                            dot <= (current.freqStars ?? 0)
                              ? theme.colors.accentPrimary
                              : semantics.trackSubtle,
                        },
                      ]}
                    />
                  ))}
                </View>
              ) : null}
            </View>
          )}

          <MoraSpeakPulse pulseKey={speakPulse}>
            <View style={[styles.phoneticPill, pillSurface]}>
              <MoraPressable
                feedback="toggle"
                noRipple
                scaleTo={0.94}
                accessibilityLabel="切换美音或英音"
                onPress={() => {
                  study.toggleAccentMode();
                  setSpeakPulse((n) => n + 1);
                }}
                style={styles.accentSwitchBtn}
              >
                <Text
                  style={[styles.accentTag, fontSemiBold, { color: theme.colors.accentPrimary }]}
                >
                  {study.accentMode === 'us' ? '美' : '英'}
                </Text>
              </MoraPressable>
              <View style={[styles.pillDivider, { backgroundColor: semantics.dividerSubtle }]} />
              <MoraPressable
                feedback="tap"
                noRipple
                scaleTo={0.96}
                accessibilityLabel="播放发音"
                onPress={handleSpeakCurrent}
                style={styles.phoneticPlayBtn}
              >
                <Text
                  style={[styles.phoneticText, fontRegular, { color: theme.colors.textSecondary }]}
                >
                  {phonetic || '朗读'}
                </Text>
                <MoraIcon name="volume-2" size={15} color={theme.colors.accentPrimary} />
              </MoraPressable>
            </View>
          </MoraSpeakPulse>

          {!revealed && (
            <View style={styles.frontBody}>
              {hintOpened ? (
                <Animated.View
                  entering={motion.reduced ? undefined : FadeInDown.duration(160)}
                  style={{ width: '100%' }}
                >
                  <MoraPressable
                    feedback="tap"
                    scaleTo={0.988}
                    onPress={() => void study.speakExample(current)}
                    style={[styles.exampleCard, cardSurface]}
                  >
                    <Text
                      style={[styles.exampleEn, fontRegular, { color: theme.colors.textPrimary }]}
                    >
                      {current.exampleEn}
                    </Text>
                    <Text style={[styles.hintNote, fontMedium, { color: theme.colors.statusHard }]}>
                      看过例句，认识将记为模糊
                    </Text>
                  </MoraPressable>
                </Animated.View>
              ) : (
                <MoraPressable
                  feedback="soft"
                  onPress={() => void study.dispatchReview({ type: 'REQUEST_EXAMPLE_HINT' })}
                  style={[styles.hintBtn, pillSurface]}
                >
                  <Text
                    style={[styles.hintBtnText, fontMedium, { color: theme.colors.textSecondary }]}
                  >
                    提示一句例句
                  </Text>
                </MoraPressable>
              )}
            </View>
          )}

          {revealed && (
            <Animated.View
              entering={
                motion.reduced
                  ? undefined
                  : FadeInDown.duration(180).easing(Easing.out(Easing.cubic))
              }
              style={styles.revealStack}
            >
              {ratingBadge && (
                <MoraOutcomeBadge tone={ratingBadge.tone} label={ratingBadge.label} />
              )}

              <View style={styles.defBlock}>
                {current.defs.map((d) => (
                  <Text
                    key={`${d.pos}-${d.zh}`}
                    style={[styles.defLine, fontMedium, { color: theme.colors.textPrimary }]}
                  >
                    <Text style={[fontRegular, { color: theme.colors.textMuted }]}>{d.pos} </Text>
                    {d.zh}
                  </Text>
                ))}
              </View>

              <View style={[styles.exampleCard, cardSurface]}>
                {(current.examples && current.examples.length > 0
                  ? current.examples
                  : [{ id: current.exampleId, en: current.exampleEn, zh: current.exampleZh }]
                ).map((ex, idx) => (
                  <MoraPressable
                    key={`${ex.id ?? idx}-${ex.en.slice(0, 16)}`}
                    feedback="tap"
                    noRipple
                    scaleTo={0.99}
                    onPress={() => void study.speakExample(current, ex)}
                    style={
                      idx > 0
                        ? [styles.exampleDivider, { borderTopColor: semantics.dividerSubtle }]
                        : styles.exampleEntry
                    }
                  >
                    <Text
                      style={[styles.exampleEn, fontRegular, { color: theme.colors.textPrimary }]}
                    >
                      {ex.en}
                    </Text>
                    <Text
                      style={[styles.exampleZh, fontRegular, { color: theme.colors.textSecondary }]}
                    >
                      {ex.zh}
                    </Text>
                  </MoraPressable>
                ))}
              </View>

              <MobileWordAuxCard
                word={current}
                activeTab={auxTab}
                onTabChange={setAuxTab}
                noteValue={study.notesById[current.id] ?? current.noteMd}
                onNoteChange={(next) => study.setWordNote(current.id, next)}
                noteSaveState={study.noteSaveStatus[current.id] ?? 'idle'}
                agentNotes={agentNotes}
                onAdoptAgentNote={(txt) => void study.adoptAgentNote(current.id, txt)}
                cardsById={study.cardsById}
                derivationStatuses={study.derivationStatuses}
                onToggleMasterDerivation={(wid) => void study.toggleMasterDerivation(wid)}
                onSpeakDerivation={(txt) => void study.speakText(txt)}
                memoryStats={memStats}
              />
            </Animated.View>
          )}
        </Animated.View>
      </ScrollView>

      <View style={styles.bottomBar}>
        {!revealed ? (
          <>
            <MoraPressable
              feedback="wrong"
              onPress={() =>
                void study.dispatchReview({
                  type: 'RATE',
                  rating: REVIEW_RATING.Again,
                  nowMs: Date.now(),
                })
              }
              style={[styles.bottomBtn, btnSurface]}
            >
              <Text style={[styles.bottomBtnText, fontMedium, { color: theme.colors.textPrimary }]}>
                忘记了
              </Text>
              <View style={[styles.accentDash, { backgroundColor: theme.colors.statusAgain }]} />
            </MoraPressable>
            <MoraPressable
              feedback="soft"
              onPress={() =>
                void study.dispatchReview({
                  type: 'RATE',
                  rating: REVIEW_RATING.Hard,
                  nowMs: Date.now(),
                })
              }
              style={[styles.bottomBtn, btnSurface]}
            >
              <Text style={[styles.bottomBtnText, fontMedium, { color: theme.colors.textPrimary }]}>
                模糊
              </Text>
              <View style={[styles.accentDash, { backgroundColor: theme.colors.statusHard }]} />
            </MoraPressable>
            <MoraPressable
              feedback={hintOpened ? 'soft' : 'correct'}
              onPress={() =>
                void study.dispatchReview({
                  type: 'RATE',
                  rating: REVIEW_RATING.Good,
                  nowMs: Date.now(),
                })
              }
              style={[styles.bottomBtn, btnSurface]}
            >
              <Text style={[styles.bottomBtnText, fontMedium, { color: theme.colors.textPrimary }]}>
                {hintOpened ? '靠例句想起' : '认识'}
              </Text>
              <View
                style={[
                  styles.accentDash,
                  {
                    backgroundColor: hintOpened ? theme.colors.statusHard : theme.colors.statusGood,
                  },
                ]}
              />
            </MoraPressable>
          </>
        ) : (
          <>
            <MoraPressable
              feedback="tap"
              onPress={() => {
                void study.dispatchReview({ type: 'CONFIRM_NEXT', nowMs: Date.now() });
              }}
              style={[styles.bottomBtn, btnSurface]}
            >
              <Text style={[styles.bottomBtnText, fontMedium, { color: theme.colors.textPrimary }]}>
                下一词
              </Text>
              <View style={[styles.accentDash, { backgroundColor: theme.colors.statusGood }]} />
            </MoraPressable>
            {pendingRating !== REVIEW_RATING.Again && (
              <MoraPressable
                feedback="wrong"
                onPress={() =>
                  void study.dispatchReview({ type: 'OOPS_FORGOT', nowMs: Date.now() })
                }
                style={[styles.bottomBtn, btnSurface]}
              >
                <Text
                  style={[styles.bottomBtnText, fontMedium, { color: theme.colors.textPrimary }]}
                >
                  记错了
                </Text>
                <View style={[styles.accentDash, { backgroundColor: theme.colors.statusAgain }]} />
              </MoraPressable>
            )}
          </>
        )}
      </View>

      <FloatingScratchpadOverlay
        open={scratchOpen}
        onClose={() => setScratchOpen(false)}
        clearTrigger={`${current.id}-${doneCount}`}
        allowFingerDraw={layout.tier === 'compact'}
      />

      <MoraToast message={study.toast} bottomOffset={92} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  topBar: {
    height: 48,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  topLeft: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  topRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  topBtn: { paddingHorizontal: 12, paddingVertical: 8 },
  topIconBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topBtnText: { fontSize: 14 },
  progressText: { fontSize: 13, fontVariant: ['tabular-nums'] },
  canvas: {
    paddingHorizontal: 20,
    paddingVertical: 16,
    alignItems: 'center',
  },
  canvasFrontCenter: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  canvasInner: {
    width: '100%',
    maxWidth: 600,
    alignItems: 'center',
    gap: 16,
  },
  headwordWrap: {
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  headword: { fontSize: 38, letterSpacing: -0.5, textAlign: 'center' },
  metaBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: -8,
  },
  phraseBadge: {
    fontSize: 11,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: 'hidden',
  },
  starsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  starDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
  },
  phoneticPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 4,
    paddingHorizontal: 6,
    overflow: 'hidden',
  },
  accentSwitchBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  pillDivider: {
    width: StyleSheet.hairlineWidth,
    height: 16,
  },
  phoneticPlayBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  accentTag: { fontSize: 12 },
  phoneticText: { fontSize: 14 },
  frontBody: { width: '100%', alignItems: 'center', marginTop: 12 },
  exampleCard: { width: '100%', padding: 16, gap: 12, overflow: 'hidden' },
  exampleEntry: { gap: 4 },
  exampleDivider: { gap: 4, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  exampleEn: { fontSize: 15, lineHeight: 23 },
  exampleZh: { fontSize: 14, lineHeight: 21 },
  hintNote: { fontSize: 12 },
  hintBtn: { paddingHorizontal: 16, paddingVertical: 10, overflow: 'hidden' },
  hintBtnText: { fontSize: 13 },
  revealStack: { width: '100%', gap: 12 },
  defBlock: { width: '100%', gap: 8, paddingHorizontal: 4 },
  defLine: { fontSize: 16, lineHeight: 24 },
  bottomBar: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  bottomBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    gap: 8,
    overflow: 'hidden',
  },
  bottomBtnText: { fontSize: 15 },
  accentDash: { width: 18, height: 3, borderRadius: 2 },
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  summaryTitle: { fontSize: 22 },
  summarySub: { fontSize: 14, fontVariant: ['tabular-nums'] },
});
