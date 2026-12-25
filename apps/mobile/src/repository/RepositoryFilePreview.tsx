import { useMemo, useRef, useState } from 'react';
import { FlatList, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { repositoryFormattedJson, repositoryHtmlDocument, repositoryPreviewKind, repositoryTable } from '@task-handoff/control-plane-client';
import { RepositoryWebView } from './RepositoryWebView';

import { MarkdownContent } from '../components/MarkdownContent';
import { Icon } from '../components/Icon';
import { useMobileTheme, type MobileThemeColors } from '../components/theme';
import { useI18n } from '../i18n';
import { RepositoryCodeText } from './RepositoryCodeText';
import { RepositorySvgPreview } from './RepositorySvgPreview';
import { repositoryMarkdownBasePath } from './repositoryChangePresentation';
import { sourceLanguageForPath } from './sourceLanguage';

export type RepositoryFileView = 'preview' | 'source';

function TablePreview({ colors, content, path }: { colors: MobileThemeColors; content: string; path: string }) {
  const { t } = useI18n();
  const table = useMemo(() => repositoryTable(path, content), [path, content]);
  if (!table?.rows.length) return <Text style={[styles.empty, { color: colors.textMuted }]}>{t(content ? 'sessionResources.previewFailed' : 'sessionResources.emptyFile')}</Text>;
  const columns = Math.max(...table.rows.map((row) => row.length));
  return <View style={styles.sourceScroll} testID="repository-table-preview">
    {table.truncated && <Text style={[styles.empty, { color: colors.textMuted }]}>{t('sessionResources.tableTruncated')}</Text>}
    <ScrollView horizontal>
      <FlatList data={table.rows} stickyHeaderIndices={[0]} keyExtractor={(_, index) => String(index)} renderItem={({ item, index }) =>
        <View style={[styles.sourceLine, { backgroundColor: index ? colors.background : colors.surfaceInset }]}>
          {Array.from({ length: columns }, (_, column) => <Text key={column} selectable style={[styles.cell, { color: colors.text, borderColor: colors.border, fontWeight: index ? '400' : '500' }]}>{item[column]}</Text>)}
        </View>} />
    </ScrollView>
  </View>;
}

export function RepositoryFilePreview({ colors, content, line, fileView, onOpenBuiltinBrowser, onOpenFile, path }: {
  colors: MobileThemeColors;
  content: string;
  line?: number;
  fileView: RepositoryFileView;
  onOpenBuiltinBrowser?(url: string): void | Promise<void>;
  onOpenFile(href: string, basePath: string): void | Promise<void>;
  path: string;
}) {
  const { t } = useI18n();
  const [width, setWidth] = useState(0);
  const kind = repositoryPreviewKind(path);
  const source = useMemo(() => kind === 'json' && fileView === 'preview' ? repositoryFormattedJson(path, content) : content, [content, fileView, kind, path]);

  if (source === undefined) return <Text style={[styles.empty, { color: colors.textMuted }]}>{t('sessionResources.previewFailed')}</Text>;
  if (kind === 'table' && fileView === 'preview') return <TablePreview colors={colors} content={content} path={path} />;
  if (kind === 'html' && fileView === 'preview') return <RepositoryWebView html={repositoryHtmlDocument(content)} />;
  if (kind === 'svg' && fileView === 'preview') return <RepositorySvgPreview content={content} path={path} />;
  if (kind === 'markdown' && fileView === 'preview') return <ScrollView
    contentContainerStyle={[styles.markdownContent, { paddingHorizontal: width > 0 && width < 480 ? 16 : 24 }]}
    keyboardShouldPersistTaps="handled"
    onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    style={[styles.markdownScroll, { backgroundColor: colors.background }]}
    testID="repository-markdown-preview"
  >
    <View style={styles.markdownDocument}>
      <MarkdownContent
        onOpenBuiltinBrowser={onOpenBuiltinBrowser}
        onOpenFile={(href) => onOpenFile(href, repositoryMarkdownBasePath(path))}
      >{content}</MarkdownContent>
    </View>
  </ScrollView>;

  return <SourcePreview key={fileView} content={source} language={kind === 'json' ? 'json' : sourceLanguageForPath(path)} line={fileView === 'source' ? line : undefined} />;
}

function SourcePreview({ content, line, language }: { content: string; line?: number; language?: string }) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const lines = useMemo(() => content.split(/\r?\n/), [content]);
  const list = useRef<FlatList<string>>(null);
  const [wrap, setWrap] = useState(false);
  const [input, setInput] = useState('');
  const [selected, setSelected] = useState(line);
  const destination = Number(input);
  const valid = /^\d+$/.test(input) && destination > 0 && destination <= lines.length;
  const jump = () => {
    if (!valid) return;
    Keyboard.dismiss();
    setSelected(destination);
    if (wrap) setWrap(false);
    else list.current?.scrollToIndex({ index: destination - 1, animated: false, viewPosition: 0.5 });
  };
  const rows = <FlatList ref={list} contentContainerStyle={styles.sourceVerticalContent} data={lines} keyExtractor={(_, index) => String(index)}
    initialScrollIndex={!wrap && selected && selected > 0 && selected <= lines.length ? selected - 1 : 0}
    getItemLayout={wrap ? undefined : (_, index) => ({ length: 20, offset: index * 20, index })}
    renderItem={({ item, index }) => <View style={[styles.sourceLine, selected === index + 1 && { backgroundColor: colors.primarySoft }]}>
      <Text style={[styles.lineNumber, { minWidth: Math.max(44, String(lines.length).length * 8 + 18), borderRightColor: colors.workbenchCardBorder, color: selected === index + 1 ? colors.primary : colors.textMuted }]}>{index + 1}</Text>
      <RepositoryCodeText colors={colors} content={item} language={language} style={[styles.sourceText, wrap && styles.wrap, { color: colors.text }]} />
    </View>} ListFooterComponent={!content ? <Text style={[styles.empty, { color: colors.textMuted }]}>{t('sessionResources.emptyFile')}</Text> : null} />;
  return <View style={[styles.sourceScroll, { backgroundColor: colors.background }]} testID="repository-source-preview">
    {wrap ? rows : <ScrollView horizontal style={styles.sourceScroll}>{rows}</ScrollView>}
    <View style={[styles.tools, { borderTopColor: colors.border }]}>
      <Text numberOfLines={1} style={{ flex: 1, color: colors.textMuted, fontSize: 12 }}>{language}</Text>
      <TextInput accessibilityLabel={t('fileManager.line')} placeholder="1" placeholderTextColor={colors.textMuted} keyboardType="number-pad" value={input} onChangeText={setInput} onSubmitEditing={jump} style={[styles.jump, { color: colors.text, backgroundColor: colors.surfaceInset }]} />
      <Text style={{ color: colors.textMuted, fontSize: 13 }}>/ {lines.length}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={t('fileManager.jump')} disabled={!valid} onPress={jump} style={styles.tool}><Icon name="return-down-forward-outline" color={valid ? colors.primary : colors.textMuted} /></Pressable>
      <Pressable accessibilityRole="switch" accessibilityLabel={t('fileManager.wrap')} accessibilityState={{ checked: wrap }} onPress={() => setWrap(!wrap)} style={styles.tool}><Icon name="reorder-four-outline" color={wrap ? colors.primary : colors.textMuted} /></Pressable>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  markdownScroll: { flex: 1 },
  markdownContent: { alignItems: 'center', paddingBottom: 24, paddingTop: 18 },
  markdownDocument: { maxWidth: 900, width: '100%' },
  sourceScroll: { flex: 1 },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, borderTopWidth: StyleSheet.hairlineWidth },
  tool: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  jump: { width: 62, height: 36, paddingHorizontal: 6, fontSize: 14, borderRadius: 6, textAlign: 'right' },
  wrap: { flex: 1, paddingRight: 10 },
  sourceVerticalContent: { minHeight: '100%', paddingBottom: 16, paddingTop: 10 },
  cell: { width: 160, fontSize: 13, lineHeight: 19, paddingHorizontal: 10, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderRightWidth: StyleSheet.hairlineWidth },
  sourceLine: { flexDirection: 'row', minHeight: 20 },
  lineNumber: { borderRightWidth: StyleSheet.hairlineWidth, flexShrink: 0, fontSize: 12, lineHeight: 20, paddingHorizontal: 8, textAlign: 'right', width: 44 },
  sourceText: { flexGrow: 0, flexShrink: 0, fontFamily: 'Menlo', fontSize: 12, lineHeight: 20, paddingLeft: 12 },
  empty: { fontSize: 13, lineHeight: 19, padding: 20, textAlign: 'center' },
});
