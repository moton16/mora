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
import { useMoraTheme } from '../theme/ThemeProvider.tsx';

export default function LearnScreen() {
  const theme = useMoraTheme();
  const motion = useMoraMotion();
  const layout = useBreakpoint();
  const router = useRouter();
  const study = useMobileStudyStore();
  const [scratchOpen, setScratchOpen] = useState(false);
  const [auxTab, setAuxTab] = useState<MobileAuxTabId>('colloc');
  const [pendingChoiceId, setPendingChoiceId] = useState<string | null>(null);
  const [speakPulse, setSpeakPulse] = useState(0);

  const choiceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoSpokeKeyRef = useRef<string | null>(null);
  const summaryChimePlayedRef = useRef(false);

  const session = study.learnSession;
  const currentItem = getCurrentLearnWord(session);
  const current =
    (currentItem ? study.words.find((w) => w.id === currentItem.wordId) : null) ?? study.words[0];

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
      study.stopSpeech();
    };
  }, [clearPendingChoiceTimer, study.stopSpeech]);

  useEffect(() => {
    if (!cardKey) return;
    clearPendingChoiceTimer();
    setPendingChoiceId(null);
    setAuxTab('colloc');
  }, [cardKey, clearPendingChoiceTimer]);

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
          <Text style={[styles.summaryTitle, { color: theme.colors.textPrimary }]}>
            本组新学已完成
          </Text>
          <Text style={[styles.summarySub, { color: theme.colors.textSecondary }]}>
            学会 {session.graduatedCount} 个，标熟 {session.masteredCount} 个
          </Text>
        </Animated.View>
        <View style={styles.bottomBar}>
          <MoraPressable
            feedback="tap"
            onPress={() => router.back()}
            style={[
              styles.bottomBtn,
              { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
            ]}
          >
            <Text style={[styles.bottomBtnText, { color: theme.colors.textPrimary }]}>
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
            style={[
              styles.bottomBtn,
              { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
            ]}
          >
            <Text style={[styles.bottomBtnText, { color: theme.colors.textPrimary }]}>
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
            onPress={() => {
              study.stopSpeech();
              router.back();
            }}
            style={styles.topBtn}
          >
            <Text style={[styles.topBtnText, { color: theme.colors.textPrimary }]}>返回</Text>
          </MoraPressable>
          <Text style={[styles.progressText, { color: theme.colors.textMuted }]}>
            {Math.min(completedCount + 1, session.totalCount)} / {session.totalCount}
          </Text>
        </View>
        <View style={styles.topRight}>
          <MoraPressable
            feedback="correct"
            noRipple
            onPress={() => {
              clearPendingChoiceTimer();
              setPendingChoiceId(null);
              void study.dispatchLearn({ type: 'MARK_MASTERED' });
            }}
            style={styles.topBtn}
          >
            <Text style={[styles.topBtnText, { color: theme.colors.textSecondary }]}>熟</Text>
          </MoraPressable>
          <MoraPressable
            feedback="tap"
            noRipple
            onPress={() => setScratchOpen((v) => !v)}
            style={styles.topBtn}
          >
            <Text
              style={[
                styles.topBtnText,
                {
                  color: scratchOpen ? theme.colors.accentPrimary : theme.colors.textSecondary,
                },
              ]}
            >
              草稿
            </Text>
          </MoraPressable>
        </View>
      </View>

      <ScrollView
        style={{ flex: 1 }}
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

          <Text style={[styles.headword, { color: theme.colors.textPrimary }]}>
            {revealed && study.showSyllablesOnReveal ? current.syllables : current.word}
          </Text>

          <MoraSpeakPulse pulseKey={speakPulse}>
            <MoraPressable
              onPress={handleSpeakCurrent}
              onLongPress={() => {
                triggerMobileFeedback('toggle');
                study.toggleAccentMode();
              }}
              scaleTo={0.96}
              style={[
                styles.phoneticPill,
                { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.pill },
              ]}
            >
              <Text style={[styles.accentTag, { color: theme.colors.accentPrimary }]}>
                {study.accentMode === 'us' ? '美' : '英'}
              </Text>
              <Text style={[styles.phoneticText, { color: theme.colors.textSecondary }]}>
                {phonetic || '朗读'}
              </Text>
            </MoraPressable>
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
                      <Text style={[styles.choicePos, { color: theme.colors.textMuted }]}>
                        {orig?.pos ?? current.primaryPos}
                      </Text>
                      <Text
                        style={[
                          styles.choiceZh,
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
                style={[
                  styles.exampleCard,
                  { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
                ]}
              >
                <Text style={[styles.exampleEn, { color: theme.colors.textPrimary }]}>
                  {current.exampleEn}
                </Text>
                {session.currentZhHintVisible && (
                  <Animated.Text
                    entering={motion.reduced ? undefined : FadeIn.duration(140)}
                    style={[styles.exampleZh, { color: theme.colors.textSecondary }]}
                  >
                    {current.exampleZh}
                  </Animated.Text>
                )}
              </MoraPressable>
              {!session.currentZhHintVisible && (
                <MoraPressable
                  feedback="soft"
                  onPress={() => void study.dispatchLearn({ type: 'SHOW_ZH_HINT' })}
                  style={[
                    styles.hintBtn,
                    { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.pill },
                  ]}
                >
                  <Text style={[styles.hintBtnText, { color: theme.colors.textSecondary }]}>
                    提示一下
                  </Text>
                </MoraPressable>
              )}
            </View>
          )}

          {!revealed && stage === 3 && (
            <Text style={[styles.bareHint, { color: theme.colors.textMuted }]}>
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
                    style={[styles.defLine, { color: theme.colors.textPrimary }]}
                  >
                    <Text style={{ color: theme.colors.textMuted }}>{d.pos} </Text>
                    {d.zh}
                  </Text>
                ))}
              </View>

              <View
                style={[
                  styles.exampleCard,
                  { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
                ]}
              >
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
                        ? [styles.exampleDivider, { borderTopColor: theme.colors.borderSubtle }]
                        : styles.exampleEntry
                    }
                  >
                    <Text style={[styles.exampleEn, { color: theme.colors.textPrimary }]}>
                      {ex.en}
                    </Text>
                    <Text style={[styles.exampleZh, { color: theme.colors.textSecondary }]}>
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
            onPress={() => {
              clearPendingChoiceTimer();
              setPendingChoiceId(null);
              void study.dispatchLearn({ type: 'PEEK_ANSWER' });
            }}
            style={[
              styles.bottomBtn,
              { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
            ]}
          >
            <Text style={[styles.bottomBtnText, { color: theme.colors.textPrimary }]}>看答案</Text>
            <View style={[styles.accentDash, { backgroundColor: theme.colors.statusAgain }]} />
          </MoraPressable>
        )}

        {!revealed && stage >= 2 && (
          <>
            <MoraPressable
              feedback="wrong"
              onPress={() => void study.dispatchLearn({ type: 'MARK_UNKNOWN' })}
              style={[
                styles.bottomBtn,
                { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
              ]}
            >
              <Text style={[styles.bottomBtnText, { color: theme.colors.textPrimary }]}>
                不认识
              </Text>
              <View style={[styles.accentDash, { backgroundColor: theme.colors.statusAgain }]} />
            </MoraPressable>
            <MoraPressable
              feedback="correct"
              onPress={() => void study.dispatchLearn({ type: 'MARK_KNOWN' })}
              style={[
                styles.bottomBtn,
                { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
              ]}
            >
              <Text style={[styles.bottomBtnText, { color: theme.colors.textPrimary }]}>认识</Text>
              <View style={[styles.accentDash, { backgroundColor: theme.colors.statusGood }]} />
            </MoraPressable>
          </>
        )}

        {revealed && (
          <>
            <MoraPressable
              feedback="tap"
              onPress={() => void study.dispatchLearn({ type: 'NEXT' })}
              style={[
                styles.bottomBtn,
                { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
              ]}
            >
              <Text style={[styles.bottomBtnText, { color: theme.colors.textPrimary }]}>
                下一词
              </Text>
              <View style={[styles.accentDash, { backgroundColor: theme.colors.statusGood }]} />
            </MoraPressable>
            {passed && (
              <MoraPressable
                feedback="wrong"
                onPress={() => void study.dispatchLearn({ type: 'OOPS_FORGOT' })}
                style={[
                  styles.bottomBtn,
                  { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
                ]}
              >
                <Text style={[styles.bottomBtnText, { color: theme.colors.textPrimary }]}>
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
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  topLeft: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  topRight: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  topBtn: { paddingHorizontal: 8, paddingVertical: 6 },
  topBtnText: { fontSize: 14, fontWeight: '500' },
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
  headword: { fontSize: 38, fontWeight: '600', letterSpacing: -0.5 },
  phoneticPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    overflow: 'hidden',
  },
  accentTag: { fontSize: 12, fontWeight: '600' },
  phoneticText: { fontSize: 14 },
  choiceList: { width: '100%', gap: 10, marginTop: 8 },
  choiceBoxWrap: { overflow: 'hidden' },
  choiceBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 15,
  },
  choicePos: { fontSize: 13, width: 32 },
  choiceZh: { flex: 1, fontSize: 15, fontWeight: '500' },
  stageBox: { width: '100%', alignItems: 'center', gap: 12 },
  exampleCard: { width: '100%', padding: 16, gap: 12, overflow: 'hidden' },
  exampleEntry: { gap: 4 },
  exampleDivider: { gap: 4, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  exampleEn: { fontSize: 15, lineHeight: 23 },
  exampleZh: { fontSize: 14, lineHeight: 21 },
  hintBtn: { paddingHorizontal: 16, paddingVertical: 10, overflow: 'hidden' },
  hintBtnText: { fontSize: 13, fontWeight: '500' },
  bareHint: { fontSize: 14, marginTop: 12 },
  revealStack: { width: '100%', gap: 12 },
  defBlock: { width: '100%', gap: 6, paddingHorizontal: 4 },
  defLine: { fontSize: 16, lineHeight: 24, fontWeight: '500' },
  bottomBar: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  bottomBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    gap: 6,
    overflow: 'hidden',
  },
  bottomBtnText: { fontSize: 15, fontWeight: '500' },
  accentDash: { width: 18, height: 3, borderRadius: 2 },
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  summaryTitle: { fontSize: 22, fontWeight: '600' },
  summarySub: { fontSize: 14 },
});
