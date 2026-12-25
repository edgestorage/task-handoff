import { useEffect, useMemo, useState, type RefObject } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { relativeExplorerPath, visibleEntries, type ControlPlaneClient, type ExplorerView, type RepositorySessionTarget } from '@task-handoff/control-plane-client';
import type { RuntimeFileDirectoryListing, RuntimeFileDrives, RuntimeFileSearchResult } from '@task-handoff/protocol/runtime-files';
import { formatMobileAttachmentBytes } from '../ai-sessions/attachments';
import { Icon } from '../components/Icon';
import { MenuView, type MenuAction } from '../components/MenuView';
import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';

export function RepositoryDirectory({ active, client, target, listing, search, drives, view, onView, onOpen, scrollToRef, onScroll, onContentSizeChange }: {
  active: boolean; client: ControlPlaneClient; target: RepositorySessionTarget; listing: RuntimeFileDirectoryListing;
  search: boolean; drives: boolean; view: ExplorerView; onView(view: ExplorerView): void; onOpen(path: string, directory: boolean): void;
  scrollToRef: RefObject<((options: { offset: number; animated: boolean }) => void) | undefined>;
  onScroll(offset: number): void; onContentSizeChange(): void;
}) {
  const { colors } = useMobileTheme();
  const { t, locale } = useI18n();
  const [input, setInput] = useState('');
  const query = input.trim();
  const [found, setFound] = useState<{ query: string; result?: RuntimeFileSearchResult }>();
  const [volumes, setVolumes] = useState<RuntimeFileDrives>();
  const remote = search && Boolean(query);
  useEffect(() => {
    if (!active || !remote) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      void client.repository.searchRuntimeFiles(target, listing.path, query, 100, { signal: abort.signal }).then((result) => {
        if (!abort.signal.aborted) setFound({ query, result });
      }, () => { if (!abort.signal.aborted) setFound({ query }); });
    }, 200);
    return () => { clearTimeout(timer); abort.abort(); };
  }, [active, client, listing.path, query, remote, target]);
  useEffect(() => {
    if (!active || !drives) return;
    const abort = new AbortController();
    void client.repository.runtimeDrives(target, { signal: abort.signal }).then((result) => {
      if (!abort.signal.aborted) setVolumes(result);
    }, () => { if (!abort.signal.aborted) setVolumes(undefined); });
    return () => abort.abort();
  }, [active, client, drives, target]);
  const result = found?.query === query ? found.result : undefined;
  const entries = useMemo(() => {
    if (remote) return (result?.entries ?? []).filter((entry) => view.showHidden || !relativeExplorerPath(listing.path, entry.path)?.split('/').some((part) => part.startsWith('.')))
      .map((entry) => ({ ...entry, traversable: entry.kind === 'directory', editable: false, size: undefined }));
    const sorted = visibleEntries(listing.entries, view);
    return query ? sorted.filter((entry) => entry.name.toLowerCase().includes(query.toLowerCase())) : sorted;
  }, [listing, query, remote, result, view]);
  const options = ['foldersFirst', 'showHidden', 'showSize', 'compact'] as const;
  const sorts = ['name', 'type', 'size'] as const;
  const actions: MenuAction[] = [
    ...sorts.map((sort): MenuAction => ({ id: sort, title: t(`fileManager.${sort}`), state: view.sort === sort ? 'on' : 'off' })),
    ...options.map((option): MenuAction => ({ id: option, title: t(`fileManager.${option}`), state: view[option] ? 'on' : 'off' })),
    ...(drives ? volumes?.drives ?? [] : []).map((drive) => ({ id: `drive:${drive.path}`, title: drive.name })),
  ];
  const select = (id: string) => {
    for (const sort of sorts) if (id === sort) return onView({ ...view, sort });
    for (const option of options) if (id === option) return onView({ ...view, [option]: !view[option] });
    if (id.startsWith('drive:')) onOpen(id.slice(6), true);
  };
  const placeholder = t(search ? 'fileManager.search' : 'fileManager.filter');
  return <>
    <View style={[styles.tools, { borderBottomColor: colors.border }]}>
      <Icon color={colors.textMuted} name="search-outline" size={17} />
      <TextInput autoCorrect={false} autoCapitalize="none" clearButtonMode="while-editing" accessibilityLabel={placeholder} placeholder={placeholder} placeholderTextColor={colors.textMuted} style={[styles.input, { color: colors.text }]} value={input} onChangeText={(next) => { if (next.trim() !== query) setFound(undefined); setInput(next); }} />
      <MenuView actions={actions} onPressAction={({ nativeEvent }) => select(nativeEvent.event)} title={t('fileManager.view')} testID="directory-view-menu">
        <View accessible accessibilityRole="button" accessibilityLabel={t('fileManager.view')} style={styles.button}><Icon color={colors.primary} name="options-outline" /></View>
      </MenuView>
    </View>
    <FlatList data={entries} keyExtractor={(entry) => entry.path} keyboardShouldPersistTaps="handled"
      ref={(list) => { scrollToRef.current = list ? (options) => list.scrollToOffset(options) : undefined; }}
      onScroll={(event) => { if (!query) onScroll(event.nativeEvent.contentOffset.y); }} onContentSizeChange={query ? undefined : onContentSizeChange}
      ListEmptyComponent={remote && found?.query !== query ? <ActivityIndicator style={styles.note} /> : <Text style={[styles.note, { color: colors.textMuted }]}>{t(remote && !result ? 'fileManager.searchFailed' : query ? 'fileManager.noResults' : 'sessionResources.emptyDirectory')}</Text>}
      ListFooterComponent={result?.truncated ? <Text style={[styles.note, { color: colors.textMuted }]}>{t('fileManager.truncated')}</Text> : null}
      renderItem={({ item }) => <Pressable accessibilityRole="button" onPress={() => onOpen(item.path, item.traversable)} style={({ pressed }) => [styles.entry, { minHeight: view.compact ? 44 : 56, borderBottomColor: colors.border, opacity: pressed ? 0.6 : 1 }]}>
        <Icon name={item.traversable ? 'folder-outline' : 'document-text-outline'} color={item.traversable ? colors.primary : colors.textMuted} size={19} />
        <View style={styles.title}><Text numberOfLines={2} style={{ color: colors.text, fontSize: 15 }}>{item.name}</Text>
          {remote && <Text numberOfLines={1} ellipsizeMode="middle" style={{ color: colors.textMuted, fontSize: 12 }}>{relativeExplorerPath(listing.path, item.path) ?? item.path}</Text>}
        </View>
        {view.showSize && item.size !== undefined && !item.traversable && <Text style={{ color: colors.textMuted, fontSize: 12 }}>{formatMobileAttachmentBytes(item.size, locale)}</Text>}
        <Icon name="chevron-forward" color={colors.textMuted} size={15} />
      </Pressable>} />
  </>;
}

const styles = StyleSheet.create({
  tools: { flexDirection: 'row', alignItems: 'center', paddingLeft: 14, paddingRight: 4, gap: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, minHeight: 44, fontSize: 15 }, button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, gap: 3 }, entry: { flexDirection: 'row', gap: 10, alignItems: 'center', paddingVertical: 7, paddingHorizontal: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  note: { padding: 20, fontSize: 14, textAlign: 'center' },
});
