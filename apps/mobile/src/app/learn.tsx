import { getCurrentLearnWord } from '@mora/core/machine';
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
  type ChoiceVisualState,
  choiceTextColor,
  MoraChoiceFeedbackBox,
  MoraOutcomeBadge,
  MoraSpeakPulse,
  MoraStageDots,
  MoraToast,
  type OutcomeTone,
} from '../components/MoraMotionParts.tsx';
import { MoraPressable } from '../components/MoraPressable.tsx';
import { triggerMobileFeedback } from '../feedback/mobileFeedback.ts';
import { useBreakpoint } from '../layout/useBreakpoint.ts';
import { useMoraMotion } from '../motion/useMoraMotion.ts';
import { useMobileStudyStore } from '../store/useMobileStudyStore.ts';
import { getCardSurfaceStyle } from '../theme/surfaceStyles.ts';
import { useMoraFonts, useMoraTheme, useMoraThemeSemantics } from '../theme/ThemeProvider.tsx';

export default function LearnScreen() {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();
  const motion = useMoraMotion();
  const layout = useBreakpoint();
  const router = useRouter();
  const study = useMobileStudyStore();
  const [scratchOpen, setScratchOpen] = useState(false);
  const [auxTab, setAuxTab] = useState<MobileAuxTabId>('colloc');
  const [pendingChoiceId, setPendingChoiceId] = useState<string | null>(null);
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

  const choiceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoSpokeKeyRef = useRef<string | null>(null);
  const summaryChimePlayedRef = useRef(false);

  const session = study.learnSession;
  const currentItem = getCurrentLearnWord(session);
  const current =
    (currentItem
      ? (study.wordsById[currentItem.wordId] ??
        study.words.find((w) => w.id === currentItem.wordId))
      : null) ?? study.words[0];

  const cardKey = currentItem
    ? `${currentItem.wordId}-${currentItem.stage}-${currentItem.attempts}`
    : 'summary';

  const clearPendingChoiceTimer = useCallback(() => {
    if (choiceTimerRef.current !== null) {
      clearTimeout(choiceTimerRef.current);
      choiceTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearPendingChoiceTimer();
      void study.flushAllPendingNotes();
      study.stopSpeech();
    };
  }, [clearPendingChoiceTimer, study.stopSpeech, study.flushAllPendingNotes]);

  useEffect(() => {
    if (!cardKey) return;
    clearPendingChoiceTimer();
    setPendingChoiceId(null);
    setAuxTab('colloc');
    setShowStickySpeak(false);
    void study.flushAllPendingNotes();
  }, [cardKey, clearPendingChoiceTimer, study.flushAllPendingNotes]);

  useEffect(() => {
    if (!study.toast) return;
    const t = setTimeout(() => study.clearToast(), 1800);
    return () => clearTimeout(t);
  }, [study.toast, study.clearToast]);

  // Auto-pronounce new word prompt when enabled
  useEffect(() => {
    if (session.status !== 'active' || !currentItem || !current || session.phase !== 'prompt') {
      return;
    }
    if (!study.autoPlayAudio) return;
    if (autoSpokeKeyRef.current === cardKey) return;
    autoSpokeKeyRef.current = cardKey;
    setSpeakPulse((n) => n + 1);
    void study.speakWord(current);
  }, [
    session.status,
    session.phase,
    currentItem,
    current,
    cardKey,
    study.autoPlayAudio,
    study.speakWord,
  ]);

  // Calm completion cadence chime when finishing a group
  useEffect(() => {
    const isSummary = session.status === 'summary' || !currentItem || !current;
    if (isSummary && !summaryChimePlayedRef.current) {
      summaryChimePlayedRef.current = true;
      triggerMobileFeedback('complete');
    } else if (!isSummary) {
      summaryChimePlayedRef.current = false;
    }
  }, [session.status, currentItem, current]);

  const handleSelectChoice = useCallback(
    (choiceId: string, isCorrect: boolean) => {
      if (session.phase !== 'prompt') return;

      // Second tap during brief feedback beat skips straight to reveal (never blocks rapid users)
      if (pendingChoiceId !== null) {
        clearPendingChoiceTimer();
        const committed = pendingChoiceId;
        setPendingChoiceId(null);
        void study.dispatchLearn({ type: 'SELECT_CHOICE', choiceId: committed });
        return;
      }

      triggerMobileFeedback(isCorrect ? 'correct' : 'wrong');

      if (motion.reduced) {
        void study.dispatchLearn({ type: 'SELECT_CHOICE', choiceId });
        return;
      }

      setPendingChoiceId(choiceId);
      const delayMs = isCorrect ? 170 : 260;
      choiceTimerRef.current = setTimeout(() => {
        choiceTimerRef.current = null;
        setPendingChoiceId(null);
        void study.dispatchLearn({ type: 'SELECT_CHOICE', choiceId });
      }, delayMs);
    },
    [session.phase, pendingChoiceId, clearPendingChoiceTimer, motion.reduced, study],
  );

  const handleSpeakCurrent = useCallback(() => {
    if (!current) return;
    triggerMobileFeedback('tap');
    setSpeakPulse((n) => n + 1);
    void study.speakWord(current);
  }, [current, study]);

  if (session.status === 'summary' || !currentItem || !current) {
    return (
      <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.bgCanvas }]}>
        <Animated.View
          entering={
            motion.reduced ? undefined : FadeInUp.duration(220).easing(Easing.out(Easing.cubic))
          }
          style={styles.centerBox}
        >
          <Text style={[styles.summaryTitle, fontSemiBold, { color: theme.colors.textPrimary }]}>
            {session.totalCount === 0 ? '暂无可学词条' : '本组新学已完成'}
          </Text>
          <Text style={[styles.summarySub, fontRegular, { color: theme.colors.textSecondary }]}>
            {session.totalCount === 0
              ? '请先在设置中下载或选择词书后再开始新学'
              : `学会 ${session.graduatedCount} 个，标熟 ${session.masteredCount} 个`}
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
              study.startLearn();
            }}
            style={[styles.bottomBtn, btnSurface]}
          >
            <Text style={[styles.bottomBtnText, fontMedium, { color: theme.colors.textPrimary }]}>
              再学一组
            </Text>
            <View style={[styles.accentDash, { backgroundColor: theme.colors.statusGood }]} />
          </MoraPressable>
        </View>
      </SafeAreaView>
    );
  }

  const stage = currentItem.stage;
  const revealed = session.phase === 'revealed';
  const passed = session.pendingOutcome === 'advance';
  const stageDotsFilled = revealed && passed ? stage : stage - 1;
  const completedCount = session.graduatedCount + session.masteredCount;
  const phonetic = study.accentMode === 'us' ? current.phoneticUs : current.phoneticUk;
  const currentCard = study.cardsById[current.id];
  const isStarred = currentCard?.is_starred === 1;
  const isMastered = currentCard?.is_mastered === 1;
  const agentNotes = study.agentNotesById[current.id] ?? current.agentNotes ?? [];
  const headwordSize = Math.round(38 * study.wordSizeScale);

  // Build concise, calm reveal outcome badge
  let outcomeBadge: { tone: OutcomeTone; label: string } | null = null;
  if (revealed) {
    if (stage === 1) {
      if (session.selectedChoiceId) {
        const picked = currentItem.shuffledChoices.find((c) => c.id === session.selectedChoiceId);
        if (picked?.isCorrect && passed) {
          outcomeBadge = { tone: 'good', label: '选对了' };
        } else if (picked && !picked.isCorrect) {
          outcomeBadge = { tone: 'again', label: `答错了 · 已选「${picked.label}」，稍后重练` };
        } else {
          outcomeBadge = { tone: 'again', label: '已改为未掌握 · 稍后重练' };
        }
      } else {
        outcomeBadge = { tone: 'hard', label: '已查看答案 · 稍后重练' };
      }
    } else if (passed) {
      outcomeBadge = {
        tone: 'good',
        label: stage === 3 ? '已记住 · 即将加入复习' : '已记住 · 下轮巩固',
      };
    } else {
      outcomeBadge = { tone: 'again', label: '暂不熟悉 · 稍后重练' };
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
            {Math.min(completedCount + 1, session.totalCount)} / {session.totalCount}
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
              clearPendingChoiceTimer();
              setPendingChoiceId(null);
              if (isMastered) {
                void study.undoMasteredWord(current.id);
              } else {
                void study.dispatchLearn({ type: 'MARK_MASTERED' });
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
          <MoraStageDots filled={stageDotsFilled} />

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

          {!revealed && stage === 1 && (
            <View style={styles.choiceList}>
              {currentItem.shuffledChoices.map((choice) => {
                const orig = current.distractors.find((d) => d.id === choice.id);
                let visualState: ChoiceVisualState = 'idle';
                if (pendingChoiceId !== null) {
                  if (choice.isCorrect) visualState = 'correct';
                  else if (choice.id === pendingChoiceId) visualState = 'wrong';
                  else visualState = 'dim';
                }

                return (
                  <MoraChoiceFeedbackBox
                    key={choice.id}
                    state={visualState}
                    baseBg={theme.colors.bgCard}
                    radius={theme.radius.button}
                    style={styles.choiceBoxWrap}
                  >
                    <MoraPressable
                      onPress={() => handleSelectChoice(choice.id, choice.isCorrect)}
                      scaleTo={0.985}
                      style={styles.choiceBtn}
                    >
                      <Text
                        style={[styles.choicePos, fontRegular, { color: theme.colors.textMuted }]}
                      >
                        {orig?.pos ?? current.primaryPos}
                      </Text>
                      <Text
                        style={[
                          styles.choiceZh,
                          fontMedium,
                          { color: choiceTextColor(visualState, theme.colors) },
                        ]}
                      >
                        {choice.label}
                      </Text>
                    </MoraPressable>
                  </MoraChoiceFeedbackBox>
                );
              })}
            </View>
          )}

          {!revealed && stage === 2 && (
            <View style={styles.stageBox}>
              <MoraPressable
                feedback="tap"
                scaleTo={0.988}
                onPress={() => void study.speakExample(current)}
                style={[styles.exampleCard, cardSurface]}
              >
                <Text style={[styles.exampleEn, fontRegular, { color: theme.colors.textPrimary }]}>
                  {current.exampleEn}
                </Text>
                {session.currentZhHintVisible && (
                  <Animated.Text
                    entering={motion.reduced ? undefined : FadeIn.duration(140)}
                    style={[styles.exampleZh, fontRegular, { color: theme.colors.textSecondary }]}
                  >
                    {current.exampleZh}
                  </Animated.Text>
                )}
              </MoraPressable>
              {!session.currentZhHintVisible && (
                <MoraPressable
                  feedback="soft"
                  onPress={() => void study.dispatchLearn({ type: 'SHOW_ZH_HINT' })}
                  style={[styles.hintBtn, pillSurface]}
                >
                  <Text
                    style={[styles.hintBtnText, fontMedium, { color: theme.colors.textSecondary }]}
                  >
                    提示一下
                  </Text>
                </MoraPressable>
              )}
            </View>
          )}

          {!revealed && stage === 3 && (
            <Text style={[styles.bareHint, fontRegular, { color: theme.colors.textMuted }]}>
              最后一遍，直接回想词义
            </Text>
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
              {outcomeBadge && (
                <MoraOutcomeBadge tone={outcomeBadge.tone} label={outcomeBadge.label} />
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
              />
            </Animated.View>
          )}
        </Animated.View>
      </ScrollView>

      <View style={styles.bottomBar}>
        {!revealed && stage === 1 && (
          <MoraPressable
            feedback="soft"
            noRipple
            onPress={() => {
              clearPendingChoiceTimer();
              setPendingChoiceId(null);
              void study.dispatchLearn({ type: 'PEEK_ANSWER' });
            }}
            style={styles.bareBottomBtn}
          >
            <Text style={[styles.bottomBtnText, fontMedium, { color: theme.colors.textSecondary }]}>
              看答案
            </Text>
            <View style={[styles.accentDash, { backgroundColor: theme.colors.statusAgain }]} />
          </MoraPressable>
        )}

        {!revealed && stage >= 2 && (
          <>
            <MoraPressable
              feedback="wrong"
              onPress={() => void study.dispatchLearn({ type: 'MARK_UNKNOWN' })}
              style={[styles.bottomBtn, btnSurface]}
            >
              <Text style={[styles.bottomBtnText, fontMedium, { color: theme.colors.textPrimary }]}>
                不认识
              </Text>
              <View style={[styles.accentDash, { backgroundColor: theme.colors.statusAgain }]} />
            </MoraPressable>
            <MoraPressable
              feedback="correct"
              onPress={() => void study.dispatchLearn({ type: 'MARK_KNOWN' })}
              style={[styles.bottomBtn, btnSurface]}
            >
              <Text style={[styles.bottomBtnText, fontMedium, { color: theme.colors.textPrimary }]}>
                认识
              </Text>
              <View style={[styles.accentDash, { backgroundColor: theme.colors.statusGood }]} />
            </MoraPressable>
          </>
        )}

        {revealed && (
          <>
            {passed && (
              <MoraPressable
                feedback="wrong"
                onPress={() => void study.dispatchLearn({ type: 'OOPS_FORGOT' })}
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
            <MoraPressable
              feedback="tap"
              onPress={() => void study.dispatchLearn({ type: 'NEXT' })}
              style={[styles.bottomBtn, btnSurface]}
            >
              <Text style={[styles.bottomBtnText, fontMedium, { color: theme.colors.textPrimary }]}>
                下一词
              </Text>
              <View style={[styles.accentDash, { backgroundColor: theme.colors.statusGood }]} />
            </MoraPressable>
          </>
        )}
      </View>

      <FloatingScratchpadOverlay
        open={scratchOpen}
        onClose={() => setScratchOpen(false)}
        clearTrigger={`${current.id}-${stage}-${currentItem.attempts}`}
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
  choiceList: { width: '100%', gap: 12, marginTop: 8 },
  choiceBoxWrap: { overflow: 'hidden' },
  choiceBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 16,
  },
  choicePos: { fontSize: 13, width: 32 },
  choiceZh: { flex: 1, fontSize: 15 },
  stageBox: { width: '100%', alignItems: 'center', gap: 12 },
  exampleCard: { width: '100%', padding: 16, gap: 12, overflow: 'hidden' },
  exampleEntry: { gap: 4 },
  exampleDivider: { gap: 4, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  exampleEn: { fontSize: 15, lineHeight: 23 },
  exampleZh: { fontSize: 14, lineHeight: 21 },
  hintBtn: { paddingHorizontal: 16, paddingVertical: 10, overflow: 'hidden' },
  hintBtnText: { fontSize: 13 },
  bareHint: { fontSize: 14, marginTop: 12 },
  revealStack: { width: '100%', gap: 12 },
  defBlock: { width: '100%', gap: 8, paddingHorizontal: 4 },
  defLine: { fontSize: 16, lineHeight: 24 },
  bottomBar: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  bareBottomBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    gap: 8,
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
