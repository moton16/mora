import { parseWordListInput, type WordListParseResult } from '@mora/core/domain';
import { useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useMobileStudyStore } from '../store/useMobileStudyStore.ts';
import { pickTextFileForImport } from '../sync/catalogDownload.ts';
import { getCardSurfaceStyle } from '../theme/surfaceStyles.ts';
import { useMoraFonts, useMoraTheme, useMoraThemeSemantics } from '../theme/ThemeProvider.tsx';
import { MoraIcon } from './MoraIcon.tsx';
import { MoraPressable } from './MoraPressable.tsx';

interface WordbookManagerSheetProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Custom wordbook manager:
 * - Create / rename / delete custom wordbooks
 * - Paste plain text / CSV / TSV or pick local `.txt`/`.csv`/`.tsv`
 * - Preview using `@mora/core/domain` `parseWordListInput` ("命中内置 X / 新建自定义 Y / 重复 Z")
 * - One-tap convert starred words (`生词本`) into a custom wordbook
 */
export function WordbookManagerSheet({ open, onClose }: WordbookManagerSheetProps) {
  const theme = useMoraTheme();
  const semantics = useMoraThemeSemantics();
  const fonts = useMoraFonts();
  const study = useMobileStudyStore();

  const fontRegular = fonts.sansRegular
    ? { fontFamily: fonts.sansRegular }
    : { fontWeight: '400' as const };
  const fontMedium = fonts.sansMedium
    ? { fontFamily: fonts.sansMedium }
    : { fontWeight: '500' as const };
  const fontSemiBold = fonts.sansSemiBold
    ? { fontFamily: fonts.sansSemiBold }
    : { fontWeight: '600' as const };

  const sheetSurface = getCardSurfaceStyle(theme, semantics, {
    radius: theme.radius.card,
    elevated: true,
  });

  const [newName, setNewName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const [targetBookId, setTargetBookId] = useState<string | null>(null);
  const [rawListText, setRawListText] = useState('');
  const [preview, setPreview] = useState<WordListParseResult | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const customBooks = useMemo(() => study.wordbooks.filter((b) => b.isCustom), [study.wordbooks]);
  const starredCount = useMemo(
    () => Object.values(study.cardsById).filter((c) => c.is_starred === 1).length,
    [study.cardsById],
  );

  const activeTargetId =
    targetBookId && customBooks.some((b) => b.id === targetBookId)
      ? targetBookId
      : (customBooks[0]?.id ?? null);

  const handleCreateBook = async () => {
    if (!newName.trim()) return;
    setBusy(true);
    try {
      const id = await study.createWordbook(newName.trim());
      if (id) setTargetBookId(id);
      setNewName('');
      setStatusMsg('词本已创建');
    } finally {
      setBusy(false);
    }
  };

  const handleRenameSubmit = async (bookId: string) => {
    if (!renameText.trim()) return;
    await study.renameWordbook(bookId, renameText.trim());
    setRenamingId(null);
    setRenameText('');
  };

  const handlePickFile = async () => {
    try {
      const picked = await pickTextFileForImport();
      if (!picked.canceled && picked.content) {
        setRawListText(picked.content);
        setPreview(null);
        setStatusMsg(`已载入文件 ${picked.fileName ?? ''}`);
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : '读取文件失败');
    }
  };

  const handlePreviewParse = async () => {
    if (!rawListText.trim()) {
      setStatusMsg('请先粘贴词单或选择文本文件');
      return;
    }
    setBusy(true);
    try {
      const lookup = await study.getKnownWordLookup();
      const parsed = parseWordListInput(rawListText, lookup);
      setPreview(parsed);
      setStatusMsg(null);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!preview || !activeTargetId) return;
    setBusy(true);
    try {
      const res = await study.importWordListToBook(activeTargetId, preview);
      setStatusMsg(
        `导入完成：共加入 ${res.addedCount} 词（新建自定义词 ${res.createdCustomCount}）`,
      );
      setRawListText('');
      setPreview(null);
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  return (
    <Modal
      visible={open}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[styles.sheet, sheetSurface]}>
          <View style={[styles.header, { borderBottomColor: semantics.dividerSubtle }]}>
            <Text style={[styles.title, fontSemiBold, { color: theme.colors.textPrimary }]}>
              自建词本与导入
            </Text>
            <MoraPressable
              feedback="tap"
              noRipple
              accessibilityLabel="关闭"
              onPress={onClose}
              style={styles.closeBtn}
            >
              <MoraIcon name="x" size={18} color={theme.colors.textSecondary} />
            </MoraPressable>
          </View>

          <ScrollView contentContainerStyle={styles.body}>
            {/* Create new custom wordbook */}
            <View style={styles.section}>
              <Text style={[styles.sectionLabel, fontMedium, { color: theme.colors.textMuted }]}>
                新建词本
              </Text>
              <View style={styles.rowGap}>
                <TextInput
                  value={newName}
                  onChangeText={setNewName}
                  placeholder="词本名称，例如 论文生词"
                  placeholderTextColor={theme.colors.textMuted}
                  style={[
                    styles.input,
                    fontRegular,
                    {
                      color: theme.colors.textPrimary,
                      backgroundColor: theme.colors.bgCard,
                      borderColor: semantics.dividerSubtle,
                      borderRadius: theme.radius.button,
                    },
                  ]}
                />
                <MoraPressable
                  feedback="select"
                  disabled={busy || !newName.trim()}
                  onPress={() => void handleCreateBook()}
                  style={[
                    styles.accentBtn,
                    {
                      backgroundColor: theme.colors.accentPrimary,
                      borderRadius: theme.radius.button,
                      opacity: busy || !newName.trim() ? 0.5 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.accentBtnText, fontSemiBold, { color: semantics.onAccent }]}>
                    新建
                  </Text>
                </MoraPressable>
              </View>

              <MoraPressable
                feedback="tap"
                disabled={starredCount === 0}
                onPress={() => void study.createWordbookFromStarred()}
                style={[
                  styles.ghostRowBtn,
                  {
                    backgroundColor: theme.colors.bgCard,
                    borderRadius: theme.radius.button,
                    opacity: starredCount === 0 ? 0.5 : 1,
                  },
                ]}
              >
                <MoraIcon name="star" size={15} color={theme.colors.statusHard} />
                <Text
                  style={[styles.ghostRowText, fontMedium, { color: theme.colors.textPrimary }]}
                >
                  生词本一键转词书（当前 {starredCount} 词）
                </Text>
              </MoraPressable>
            </View>

            {/* Existing custom wordbooks */}
            {customBooks.length > 0 && (
              <View style={styles.section}>
                <Text style={[styles.sectionLabel, fontMedium, { color: theme.colors.textMuted }]}>
                  已有自建词本
                </Text>
                {customBooks.map((book) => {
                  const isTarget = book.id === activeTargetId;
                  const isRenaming = renamingId === book.id;
                  return (
                    <View
                      key={book.id}
                      style={[
                        styles.bookCard,
                        {
                          backgroundColor: theme.colors.bgCard,
                          borderRadius: theme.radius.button,
                          borderWidth: isTarget ? 1 : 0,
                          borderColor: isTarget ? theme.colors.accentPrimary : 'transparent',
                        },
                      ]}
                    >
                      {isRenaming ? (
                        <View style={styles.rowGap}>
                          <TextInput
                            value={renameText}
                            onChangeText={setRenameText}
                            style={[
                              styles.input,
                              fontRegular,
                              {
                                color: theme.colors.textPrimary,
                                backgroundColor: theme.colors.bgCardElevated,
                                borderColor: semantics.dividerSubtle,
                                borderRadius: theme.radius.button,
                              },
                            ]}
                          />
                          <MoraPressable
                            feedback="select"
                            onPress={() => void handleRenameSubmit(book.id)}
                            style={[
                              styles.accentBtn,
                              {
                                backgroundColor: theme.colors.accentPrimary,
                                borderRadius: theme.radius.button,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.accentBtnText,
                                fontSemiBold,
                                { color: semantics.onAccent },
                              ]}
                            >
                              保存
                            </Text>
                          </MoraPressable>
                        </View>
                      ) : (
                        <View style={styles.bookRow}>
                          <MoraPressable
                            feedback="tap"
                            noRipple
                            onPress={() => setTargetBookId(book.id)}
                            style={{ flex: 1, gap: 2 }}
                          >
                            <Text
                              style={[
                                styles.bookName,
                                fontSemiBold,
                                { color: theme.colors.textPrimary },
                              ]}
                            >
                              {book.name}
                            </Text>
                            <Text
                              style={[
                                styles.bookMeta,
                                fontRegular,
                                { color: theme.colors.textMuted },
                              ]}
                            >
                              {book.total} 词{isTarget ? ' · 当前导入目标' : ''}
                            </Text>
                          </MoraPressable>
                          <View style={styles.bookActions}>
                            <MoraPressable
                              feedback="tap"
                              onPress={() => void study.selectWordbook(book.id)}
                              style={[
                                styles.miniChip,
                                { backgroundColor: theme.colors.bgCardElevated },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.miniChipText,
                                  fontMedium,
                                  { color: theme.colors.accentPrimary },
                                ]}
                              >
                                学习
                              </Text>
                            </MoraPressable>
                            <MoraPressable
                              feedback="tap"
                              onPress={() => {
                                setRenamingId(book.id);
                                setRenameText(book.name);
                              }}
                              style={[
                                styles.miniChip,
                                { backgroundColor: theme.colors.bgCardElevated },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.miniChipText,
                                  fontMedium,
                                  { color: theme.colors.textSecondary },
                                ]}
                              >
                                改名
                              </Text>
                            </MoraPressable>
                            <MoraPressable
                              feedback="wrong"
                              onPress={() => void study.deleteWordbook(book.id)}
                              style={[
                                styles.miniChip,
                                { backgroundColor: theme.colors.bgCardElevated },
                              ]}
                            >
                              <MoraIcon name="trash-2" size={14} color={theme.colors.statusAgain} />
                            </MoraPressable>
                          </View>
                        </View>
                      )}
                    </View>
                  );
                })}
              </View>
            )}

            {/* Import words into target wordbook */}
            <View style={styles.section}>
              <View style={styles.rowBetween}>
                <Text style={[styles.sectionLabel, fontMedium, { color: theme.colors.textMuted }]}>
                  批量导入词单（纯文本 / CSV / TSV）
                </Text>
                <MoraPressable
                  feedback="tap"
                  onPress={() => void handlePickFile()}
                  style={styles.inlineLink}
                >
                  <MoraIcon name="upload" size={13} color={theme.colors.accentPrimary} />
                  <Text
                    style={[
                      styles.inlineLinkText,
                      fontMedium,
                      { color: theme.colors.accentPrimary },
                    ]}
                  >
                    选文件
                  </Text>
                </MoraPressable>
              </View>

              <TextInput
                value={rawListText}
                onChangeText={(txt) => {
                  setRawListText(txt);
                  setPreview(null);
                }}
                multiline
                textAlignVertical="top"
                placeholder={'每行一个词，支持：\nabandon\ntake off, 起飞\nserendipity - 意外发现'}
                placeholderTextColor={theme.colors.textMuted}
                style={[
                  styles.textarea,
                  fontRegular,
                  {
                    color: theme.colors.textPrimary,
                    backgroundColor: theme.colors.bgCard,
                    borderColor: semantics.dividerSubtle,
                    borderRadius: theme.radius.button,
                  },
                ]}
              />

              <MoraPressable
                feedback="tap"
                disabled={busy || !activeTargetId}
                onPress={() => void handlePreviewParse()}
                style={[
                  styles.ghostRowBtn,
                  {
                    backgroundColor: theme.colors.bgCard,
                    borderRadius: theme.radius.button,
                    justifyContent: 'center',
                    opacity: busy || !activeTargetId ? 0.5 : 1,
                  },
                ]}
              >
                <Text
                  style={[styles.ghostRowText, fontMedium, { color: theme.colors.textPrimary }]}
                >
                  {activeTargetId ? '解析并预览匹配结果' : '请先新建一个自建词本'}
                </Text>
              </MoraPressable>

              {preview && (
                <View
                  style={[
                    styles.previewBox,
                    {
                      backgroundColor: theme.colors.bgCard,
                      borderRadius: theme.radius.button,
                    },
                  ]}
                >
                  <Text
                    style={[styles.previewStats, fontMedium, { color: theme.colors.textPrimary }]}
                  >
                    命中内置词库 {preview.matchedBuiltin.length} · 需新建自定义词{' '}
                    {preview.customToCreate.length} · 重复 {preview.duplicates.length}
                    {preview.invalidLines.length > 0
                      ? ` · 跳过无效 ${preview.invalidLines.length}`
                      : ''}
                  </Text>
                  <MoraPressable
                    feedback="select"
                    disabled={
                      busy || preview.matchedBuiltin.length + preview.customToCreate.length === 0
                    }
                    onPress={() => void handleConfirmImport()}
                    style={[
                      styles.accentBtn,
                      {
                        backgroundColor: theme.colors.accentPrimary,
                        borderRadius: theme.radius.button,
                        opacity:
                          busy ||
                          preview.matchedBuiltin.length + preview.customToCreate.length === 0
                            ? 0.5
                            : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[styles.accentBtnText, fontSemiBold, { color: semantics.onAccent }]}
                    >
                      确认导入 {preview.matchedBuiltin.length + preview.customToCreate.length} 词
                    </Text>
                  </MoraPressable>
                </View>
              )}

              {statusMsg && (
                <Text
                  style={[styles.statusMsg, fontRegular, { color: theme.colors.textSecondary }]}
                >
                  {statusMsg}
                </Text>
              )}
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.42)',
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '86%',
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { fontSize: 18 },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    padding: 20,
    gap: 20,
  },
  section: { gap: 10 },
  sectionLabel: { fontSize: 12 },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  rowGap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  input: {
    flex: 1,
    height: 40,
    paddingHorizontal: 12,
    fontSize: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  accentBtn: {
    height: 40,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  accentBtnText: { fontSize: 14 },
  ghostRowBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  ghostRowText: { fontSize: 13, fontVariant: ['tabular-nums'] },
  bookCard: { padding: 12 },
  bookRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  bookName: { fontSize: 14 },
  bookMeta: { fontSize: 12, fontVariant: ['tabular-nums'] },
  bookActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  miniChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  miniChipText: { fontSize: 12 },
  inlineLink: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  inlineLinkText: { fontSize: 12 },
  textarea: {
    minHeight: 112,
    padding: 12,
    fontSize: 13,
    lineHeight: 20,
    borderWidth: StyleSheet.hairlineWidth,
  },
  previewBox: {
    padding: 12,
    gap: 10,
  },
  previewStats: { fontSize: 13, fontVariant: ['tabular-nums'] },
  statusMsg: { fontSize: 12 },
});
