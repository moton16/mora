import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { type MemoryPace, useMobileStudyStore } from '../../store/useMobileStudyStore.ts';
import { useMobileThemeStore, useMoraTheme } from '../../theme/ThemeProvider.tsx';

const PACES: { id: MemoryPace; label: string }[] = [
  { id: 'relaxed', label: '轻松' },
  { id: 'balanced', label: '均衡' },
  { id: 'solid', label: '扎实' },
];

export default function SettingsScreen() {
  const theme = useMoraTheme();
  const themes = useMobileThemeStore((s) => s.themes);
  const activeThemeId = useMobileThemeStore((s) => s.activeThemeId);
  const setThemeById = useMobileThemeStore((s) => s.setThemeById);
  const importCustomTheme = useMobileThemeStore((s) => s.importCustomTheme);

  const study = useMobileStudyStore();
  const [showCustomImport, setShowCustomImport] = useState(false);
  const [jsonInput, setJsonInput] = useState('');
  const [importMsg, setImportMsg] = useState<string | null>(null);

  const handleImport = () => {
    const res = importCustomTheme(jsonInput);
    if (!res.ok) {
      setImportMsg(`主题格式校验未通过：${res.errors?.[0] ?? '请检查 JSON'}`);
      return;
    }
    setImportMsg(
      res.warnings && res.warnings.length > 0
        ? `已应用主题（对比度提示：${res.warnings[0]}）`
        : '自定义主题已应用',
    );
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.bgCanvas }}
      contentContainerStyle={styles.container}
    >
      <Text style={[styles.pageTitle, { color: theme.colors.textPrimary }]}>外观与设置</Text>

      <View
        style={[
          styles.card,
          { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
        ]}
      >
        <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>主题风格</Text>
        <View style={styles.chipRow}>
          {themes.map((t) => {
            const active = t.id === activeThemeId;
            return (
              <Pressable
                key={t.id}
                onPress={() => setThemeById(t.id)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: active
                      ? theme.colors.accentPrimary
                      : theme.colors.bgCardElevated,
                    borderRadius: theme.radius.pill,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    { color: active ? '#FFFFFF' : theme.colors.textPrimary },
                  ]}
                >
                  {t.name}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View
        style={[
          styles.card,
          { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
        ]}
      >
        <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>学习偏好</Text>

        <View style={styles.prefRow}>
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>复习节奏</Text>
          <View style={styles.segRow}>
            {PACES.map((p) => {
              const active = study.memoryPace === p.id;
              return (
                <Pressable
                  key={p.id}
                  onPress={() => study.setMemoryPace(p.id)}
                  style={[
                    styles.segBtn,
                    {
                      backgroundColor: active
                        ? theme.colors.accentPrimary
                        : theme.colors.bgCardElevated,
                      borderRadius: theme.radius.pill,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.segText,
                      { color: active ? '#FFFFFF' : theme.colors.textSecondary },
                    ]}
                  >
                    {p.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <Pressable
          onPress={study.toggleAccentMode}
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: theme.colors.borderSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>默认发音</Text>
          <Text style={[styles.prefVal, { color: theme.colors.textSecondary }]}>
            {study.accentMode === 'us' ? '美音' : '英音'}
          </Text>
        </Pressable>

        <Pressable
          onPress={study.toggleSyllablesOnReveal}
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: theme.colors.borderSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>
            揭晓时拆分音节
          </Text>
          <Text style={[styles.prefVal, { color: theme.colors.textSecondary }]}>
            {study.showSyllablesOnReveal ? '开' : '关'}
          </Text>
        </Pressable>
      </View>

      <View
        style={[
          styles.card,
          { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
        ]}
      >
        <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>离线资源</Text>
        <View style={styles.prefRow}>
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>词典数据</Text>
          <Text style={[styles.prefVal, { color: theme.colors.textSecondary }]}>
            {study.wordsSource === 'words.db'
              ? `已加载 ${study.wordsTotalInDb} 词`
              : '内置基础词表'}
          </Text>
        </View>
        <View
          style={[
            styles.prefRow,
            styles.prefRowBorder,
            { borderTopColor: theme.colors.borderSubtle },
          ]}
        >
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>离线语音包</Text>
          <Text style={[styles.prefVal, { color: theme.colors.textSecondary }]}>
            {study.installedPacks.length > 0
              ? study.installedPacks.map((p) => `${p.packId} (${p.entryCount})`).join('、')
              : '未导入（当前走系统语音）'}
          </Text>
        </View>
      </View>

      <View
        style={[
          styles.card,
          { backgroundColor: theme.colors.bgCard, borderRadius: theme.radius.card },
        ]}
      >
        <Pressable onPress={() => setShowCustomImport((v) => !v)} style={styles.prefRow}>
          <Text style={[styles.prefLabel, { color: theme.colors.textPrimary }]}>自定义主题包</Text>
          <Text style={[styles.prefVal, { color: theme.colors.accentPrimary }]}>
            {showCustomImport ? '收起' : '展开'}
          </Text>
        </Pressable>

        {showCustomImport && (
          <View style={styles.importArea}>
            <TextInput
              multiline
              numberOfLines={5}
              value={jsonInput}
              onChangeText={setJsonInput}
              placeholder="粘贴主题包 JSON 配置…"
              placeholderTextColor={theme.colors.textMuted}
              style={[
                styles.jsonInput,
                {
                  color: theme.colors.textPrimary,
                  backgroundColor: theme.colors.bgCardElevated,
                  borderColor: theme.colors.borderSubtle,
                  borderRadius: theme.radius.button,
                },
              ]}
            />
            <Pressable
              onPress={handleImport}
              style={[
                styles.applyBtn,
                { backgroundColor: theme.colors.accentPrimary, borderRadius: theme.radius.button },
              ]}
            >
              <Text style={styles.applyBtnText}>校验并应用主题</Text>
            </Pressable>
            {importMsg && (
              <Text style={[styles.importMsg, { color: theme.colors.textSecondary }]}>
                {importMsg}
              </Text>
            )}
          </View>
        )}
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
  card: {
    padding: 16,
    gap: 12,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '500',
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '500',
  },
  prefRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 36,
  },
  prefRowBorder: {
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  prefLabel: {
    fontSize: 15,
    fontWeight: '500',
  },
  prefVal: {
    fontSize: 14,
  },
  segRow: {
    flexDirection: 'row',
    gap: 8,
  },
  segBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  segText: {
    fontSize: 13,
    fontWeight: '500',
  },
  importArea: {
    gap: 10,
  },
  jsonInput: {
    minHeight: 110,
    padding: 12,
    fontSize: 12,
    borderWidth: 1,
    textAlignVertical: 'top',
  },
  applyBtn: {
    paddingVertical: 12,
    alignItems: 'center',
  },
  applyBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
  },
  importMsg: {
    fontSize: 13,
  },
});
