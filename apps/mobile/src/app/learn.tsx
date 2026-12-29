import { getCurrentLearnWord } from '@mora/core/machine';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { FloatingScratchpadOverlay } from '../components/FloatingScratchpadOverlay.tsx';
import { type MobileAuxTabId, MobileWordAuxCard } from '../components/MobileWordAuxCard.tsx';
import { useBreakpoint } from '../layout/useBreakpoint.ts';
import { useMobileStudyStore } from '../store/useMobileStudyStore.ts';
import { useMoraTheme } from '../theme/ThemeProvider.tsx';

export default function LearnScreen() {
  const theme = useMoraTheme();
  const layout = useBreakpoint();
  const router = useRouter();
  const study = useMobileStudyStore();
  const [scratchOpen, setScratchOpen] = useState(false);
  const [auxTab, setAuxTab] = useState<MobileAuxTabId>('colloc');

  const session = study.learnSession;
  const currentItem = getCurrentLearnWord(session);
  const current =
    (currentItem ? study.words.find((w) => w.id === currentItem.wordId) : null) ?? study.words[0];

  useEffect(() => {
    if (!study.toast) return;
    const t = setTimeout(() => study.clearToast(), 1800);
    return () => clearTimeout(t);
  }, [study.toast, study.clearToast]);

  if (session.status === 'summary' || !currentItem || !current) {
    return (
      <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.bgCanvas }]}>
        <View style={styles.centerBox}>
          <Text style={[styles.summaryTitle, { color: theme.colors.textPrimary }]}>
            本组新学已完成
          </Text>
          <Text style={[styles.summarySub, { color: theme.colors.textSecondary }]}>
            学会 {session.graduatedCount} 个，标熟 {session.masteredCount} 个
          </Text>
        </View>
        <View style={styles.bottomBar}>
          <Pressable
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
          </Pressable>
          <Pressable
            onPress={() => study.startLearn()}
            style={[
              styles.bottomBtn,
              { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
            ]}
          >
            <Text style={[styles.bottomBtnText, { color: theme.colors.textPrimary }]}>
              再学一组
            </Text>
            <View style={[styles.accentDash, { backgroundColor: theme.colors.statusGood }]} />
          </Pressable>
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

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: theme.colors.bgCanvas }]}>
      <View style={styles.topBar}>
        <View style={styles.topLeft}>
          <Pressable onPress={() => router.back()} style={styles.topBtn}>
            <Text style={[styles.topBtnText, { color: theme.colors.textPrimary }]}>返回</Text>
          </Pressable>
          <Text style={[styles.progressText, { color: theme.colors.textMuted }]}>
            {Math.min(completedCount + 1, session.totalCount)} / {session.totalCount}
          </Text>
        </View>
        <View style={styles.topRight}>
          <Pressable
            onPress={() => void study.dispatchLearn({ type: 'MARK_MASTERED' })}
            style={styles.topBtn}
          >
            <Text style={[styles.topBtnText, { color: theme.colors.textSecondary }]}>熟</Text>
          </Pressable>
          <Pressable onPress={() => setScratchOpen((v) => !v)} style={styles.topBtn}>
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
          </Pressable>
        </View>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[styles.canvas, !revealed && styles.canvasFrontCenter]}
      >
        <View style={styles.canvasInner}>
          <View style={styles.dotsRow}>
            {[1, 2, 3].map((idx) => (
              <View
                key={idx}
                style={[
                  styles.stageDot,
                  {
                    backgroundColor:
                      idx <= stageDotsFilled ? theme.colors.statusGood : theme.colors.borderSubtle,
                  },
                ]}
              />
            ))}
          </View>

          <Text style={[styles.headword, { color: theme.colors.textPrimary }]}>
            {revealed && study.showSyllablesOnReveal ? current.syllables : current.word}
          </Text>

          <Pressable
            onPress={() => void study.speakWord(current)}
            onLongPress={study.toggleAccentMode}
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
          </Pressable>

          {!revealed && stage === 1 && (
            <View style={styles.choiceList}>
              {currentItem.shuffledChoices.map((choice) => {
                const orig = current.distractors.find((d) => d.id === choice.id);
                return (
                  <Pressable
                    key={choice.id}
                    onPress={() =>
                      void study.dispatchLearn({ type: 'SELECT_CHOICE', choiceId: choice.id })
                    }
                    style={[
                      styles.choiceBtn,
                      { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
                    ]}
                  >
                    <Text style={[styles.choicePos, { color: theme.colors.textMuted }]}>
                      {orig?.pos ?? current.primaryPos}
                    </Text>
                    <Text style={[styles.choiceZh, { color: theme.colors.textPrimary }]}>
                      {choice.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          {!revealed && stage === 2 && (
            <View style={styles.stageBox}>
              <Pressable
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
                  <Text style={[styles.exampleZh, { color: theme.colors.textSecondary }]}>
                    {current.exampleZh}
                  </Text>
                )}
              </Pressable>
              {!session.currentZhHintVisible && (
                <Pressable
                  onPress={() => void study.dispatchLearn({ type: 'SHOW_ZH_HINT' })}
                  style={[
                    styles.hintBtn,
                    { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.pill },
                  ]}
                >
                  <Text style={[styles.hintBtnText, { color: theme.colors.textSecondary }]}>
                    提示一下
                  </Text>
                </Pressable>
              )}
            </View>
          )}

          {!revealed && stage === 3 && (
            <Text style={[styles.bareHint, { color: theme.colors.textMuted }]}>
              最后一遍，直接回想词义
            </Text>
          )}

          {revealed && (
            <View style={styles.revealStack}>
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
                  <Pressable
                    key={`${ex.id ?? idx}-${ex.en.slice(0, 16)}`}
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
                  </Pressable>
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
            </View>
          )}
        </View>
      </ScrollView>

      <View style={styles.bottomBar}>
        {!revealed && stage === 1 && (
          <Pressable
            onPress={() => void study.dispatchLearn({ type: 'PEEK_ANSWER' })}
            style={[
              styles.bottomBtn,
              { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
            ]}
          >
            <Text style={[styles.bottomBtnText, { color: theme.colors.textPrimary }]}>看答案</Text>
            <View style={[styles.accentDash, { backgroundColor: theme.colors.statusAgain }]} />
          </Pressable>
        )}

        {!revealed && stage >= 2 && (
          <>
            <Pressable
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
            </Pressable>
            <Pressable
              onPress={() => void study.dispatchLearn({ type: 'MARK_KNOWN' })}
              style={[
                styles.bottomBtn,
                { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
              ]}
            >
              <Text style={[styles.bottomBtnText, { color: theme.colors.textPrimary }]}>认识</Text>
              <View style={[styles.accentDash, { backgroundColor: theme.colors.statusGood }]} />
            </Pressable>
          </>
        )}

        {revealed && (
          <>
            <Pressable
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
            </Pressable>
            {passed && (
              <Pressable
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
              </Pressable>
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

      {study.toast && (
        <View style={[styles.toast, { backgroundColor: theme.colors.textPrimary }]}>
          <Text style={[styles.toastText, { color: theme.colors.bgCard }]}>{study.toast}</Text>
        </View>
      )}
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
  dotsRow: { flexDirection: 'row', gap: 8 },
  stageDot: { width: 8, height: 8, borderRadius: 4 },
  headword: { fontSize: 38, fontWeight: '600', letterSpacing: -0.5 },
  phoneticPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  accentTag: { fontSize: 12, fontWeight: '600' },
  phoneticText: { fontSize: 14 },
  choiceList: { width: '100%', gap: 10, marginTop: 8 },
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
  exampleCard: { width: '100%', padding: 16, gap: 12 },
  exampleEntry: { gap: 4 },
  exampleDivider: { gap: 4, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  exampleEn: { fontSize: 15, lineHeight: 23 },
  exampleZh: { fontSize: 14, lineHeight: 21 },
  hintBtn: { paddingHorizontal: 16, paddingVertical: 10 },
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
  },
  bottomBtnText: { fontSize: 15, fontWeight: '500' },
  accentDash: { width: 18, height: 3, borderRadius: 2 },
  centerBox: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  summaryTitle: { fontSize: 22, fontWeight: '600' },
  summarySub: { fontSize: 14 },
  toast: {
    position: 'absolute',
    bottom: 92,
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
  },
  toastText: { fontSize: 13, fontWeight: '500' },
});
