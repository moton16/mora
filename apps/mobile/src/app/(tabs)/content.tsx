import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { MoraAudio } from '../../../modules/mora-native/src/index.ts';
import { resolveMpackUriFromWordsDb } from '../../audio/audioResolver.ts';
import { useMobileStudyStore } from '../../store/useMobileStudyStore.ts';
import { useMoraTheme } from '../../theme/ThemeProvider.tsx';

export default function ContentScreen() {
  const theme = useMoraTheme();
  const router = useRouter();
  const study = useMobileStudyStore();
  const [walkmanPlaying, setWalkmanPlaying] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const toggleWalkman = async () => {
    if (walkmanPlaying) {
      await MoraAudio.stopWalkman();
      setWalkmanPlaying(false);
      setStatusMsg('随身听已暂停');
      return;
    }

    const tracks = [];
    for (const w of study.words.slice(0, 20)) {
      if (study.cardsById[w.id]?.is_mastered === 1) continue;
      const wordUri = await resolveMpackUriFromWordsDb(
        study.wordsDb,
        'word',
        w.numericId,
        study.accentMode,
      );
      if (!wordUri) continue;
      const exUri = w.exampleId
        ? await resolveMpackUriFromWordsDb(study.wordsDb, 'example', w.exampleId, 'us')
        : null;
      tracks.push({
        wordId: w.id,
        wordUri,
        exampleUri: exUri,
        title: w.word,
        subtitle: w.defs[0]?.zh ?? '',
      });
    }

    if (tracks.length === 0) {
      setStatusMsg('尚未导入离线音频包，推送后即可开启锁屏随身听');
      return;
    }
    await MoraAudio.startWalkman(tracks, {
      pauseAfterWordMs: 1200,
      pauseAfterItemMs: 1800,
      repeatAll: true,
    });
    setWalkmanPlaying(true);
    setStatusMsg(`正在循环播报 ${tracks.length} 个词`);
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.bgCanvas }}
      contentContainerStyle={styles.container}
    >
      <Text style={[styles.pageTitle, { color: theme.colors.textPrimary }]}>我的内容</Text>

      <View style={styles.toolRow}>
        <Pressable
          onPress={() => void toggleWalkman()}
          style={[
            styles.toolCard,
            { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
          ]}
        >
          <Text style={[styles.toolTitle, { color: theme.colors.textPrimary }]}>
            {walkmanPlaying ? '停止随身听' : '随身听'}
          </Text>
          <Text style={[styles.toolSub, { color: theme.colors.textMuted }]}>
            回顾 {study.words.length} 词
          </Text>
        </Pressable>

        <View
          style={[
            styles.toolCard,
            { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
          ]}
        >
          <Text style={[styles.toolTitle, { color: theme.colors.textPrimary }]}>听写</Text>
          <Text style={[styles.toolSub, { color: theme.colors.textMuted }]}>
            听音默写，对照核查
          </Text>
        </View>
      </View>

      {statusMsg && (
        <View
          style={[
            styles.noticeCard,
            { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.button },
          ]}
        >
          <Text style={[styles.noticeText, { color: theme.colors.textSecondary }]}>
            {statusMsg}
          </Text>
        </View>
      )}

      <Pressable
        onPress={() => router.push('/stats')}
        style={[
          styles.sectionCard,
          { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
        ]}
      >
        <Text style={[styles.sectionEyebrow, { color: theme.colors.textMuted }]}>学习统计</Text>
        <Text style={[styles.articleTitle, { color: theme.colors.textPrimary }]}>
          学习日历与未来 14 天负荷预测
        </Text>
        <Text style={[styles.toolSub, { color: theme.colors.textSecondary }]}>
          查看近 12 周打卡记录与每日预计复习量
        </Text>
      </Pressable>

      <View
        style={[
          styles.sectionCard,
          { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
        ]}
      >
        <Text style={[styles.sectionEyebrow, { color: theme.colors.textMuted }]}>巩固短文</Text>
        <Text style={[styles.articleTitle, { color: theme.colors.textPrimary }]}>
          The Quiet Geology of Daily Habit
        </Text>
        <Text style={[styles.articleBody, { color: theme.colors.textSecondary }]}>
          Most lasting knowledge arrives like river silt: each quiet morning session leaves a thin
          deposit that reshapes the entire valley over a winter.
        </Text>
      </View>

      <View
        style={[
          styles.sectionCard,
          { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
        ]}
      >
        <Text style={[styles.sectionEyebrow, { color: theme.colors.textMuted }]}>在学词表</Text>
        {study.words.slice(0, 8).map((w) => (
          <Pressable
            key={w.id}
            onPress={() => void study.speakWord(w)}
            style={[styles.wordRow, { borderTopColor: theme.colors.borderSubtle }]}
          >
            <Text style={[styles.wordText, { color: theme.colors.textPrimary }]}>{w.word}</Text>
            <Text numberOfLines={1} style={[styles.wordDef, { color: theme.colors.textSecondary }]}>
              {w.defs[0]?.zh}
            </Text>
          </Pressable>
        ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: 20,
    gap: 16,
  },
  pageTitle: {
    fontSize: 22,
    fontWeight: '600',
  },
  toolRow: {
    flexDirection: 'row',
    gap: 12,
  },
  toolCard: {
    flex: 1,
    padding: 16,
    gap: 6,
  },
  toolTitle: {
    fontSize: 16,
    fontWeight: '600',
  },
  toolSub: {
    fontSize: 12,
  },
  noticeCard: {
    padding: 12,
  },
  noticeText: {
    fontSize: 13,
  },
  sectionCard: {
    padding: 16,
    gap: 8,
  },
  sectionEyebrow: {
    fontSize: 12,
    fontWeight: '500',
  },
  articleTitle: {
    fontSize: 17,
    fontWeight: '600',
  },
  articleBody: {
    fontSize: 14,
    lineHeight: 22,
  },
  wordRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  wordText: {
    fontSize: 15,
    fontWeight: '600',
  },
  wordDef: {
    flex: 1,
    fontSize: 13,
    textAlign: 'right',
  },
});
