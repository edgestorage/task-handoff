import { router } from 'expo-router';
import { Search } from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Pressable, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useActiveAiSessions, useActiveAiSessionsRuntime } from '../src/ai-sessions/use-active-sessions';
import { useActiveAppSessions } from '../src/app-sessions/use-active-app-sessions';
import { EmptyState } from '../src/components/EmptyState';
import { isDeviceTrustPhase } from '../src/components/InitialSyncLoading';
import { useMobileTheme } from '../src/components/theme';
import { useMobileControlPlaneRuntime } from '../src/control-plane/use-mobile-control-plane-runtime';
import { nodeDisplayName } from '../src/directories/presentation';
import { useActiveDirectories } from '../src/directories/use-directories';
import { useI18n } from '../src/i18n';
import { excludeLocalAssistantStory } from '../src/stories/local-assistant-story';
import { useActiveStories } from '../src/stories/use-active-stories';
import { matchingWorkbenchSearchResults, workbenchSearchResults } from '../src/workbench-search/results';
import type { ControlPlaneAiSessionHistorySearchResult } from '@task-handoff/protocol/ai-sessions';
import { aiSessionHistorySearchIncomplete } from '@task-handoff/control-plane-client';

function closeSearch() {
  if (router.canGoBack()) router.back();
  else router.replace('/inbox');
}

export default function WorkbenchSearchRoute() {
  const insets = useSafeAreaInsets();
  const runtime = useMobileControlPlaneRuntime();
  const { colors } = useMobileTheme();
  const [origin] = useState(runtime.api);
  const valid = Boolean(origin && runtime.api === origin && !isDeviceTrustPhase(runtime.phase));
  useEffect(() => {
    if (!valid) closeSearch();
  }, [valid]);
  return <View
    style={[styles.screen, {
      backgroundColor: colors.background,
      paddingBottom: insets.bottom,
      paddingLeft: insets.left,
      paddingRight: insets.right,
      paddingTop: insets.top,
    }]}
    testID="workbench-search-safe-area"
  >
    {valid ? <WorkbenchSearch /> : null}
  </View>;
}

function WorkbenchSearch() {
  const runtime = useMobileControlPlaneRuntime();
  const { state: aiSessions } = useActiveAiSessions();
  const aiRuntime = useActiveAiSessionsRuntime();
  const { state: appSessions } = useActiveAppSessions();
  const { state: directory } = useActiveDirectories();
  const { state: stories } = useActiveStories();
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [historySearch, setHistorySearch] = useState<{
    busy: boolean;
    failed: boolean;
    key: string;
    result?: ControlPlaneAiSessionHistorySearchResult;
  }>();
  const historyRequest = useRef<AbortController | undefined>(undefined);
  const navigating = useRef(false);
  const historyKey = JSON.stringify([aiRuntime.controlPlaneId, query]);
  const currentHistorySearch = historySearch?.key === historyKey ? historySearch : undefined;
  const historyResult = currentHistorySearch?.result;
  const historyBusy = currentHistorySearch?.busy ?? false;
  const historyFailed = currentHistorySearch?.failed ?? false;
  const results = useMemo(() => workbenchSearchResults({
    aiSessions: runtime.aiSessionsCapability ? aiSessions.snapshot : undefined,
    appSessions: appSessions.snapshot,
    instances: directory.instances,
    nodeLabels: new Map(directory.nodes.map((node) => [node.id, nodeDisplayName(node, t)])),
    stories: runtime.storyCapability ? excludeLocalAssistantStory(stories.stories, stories.localAssistant) : [],
  }), [aiSessions.snapshot, appSessions.snapshot, directory.instances, directory.nodes, runtime.aiSessionsCapability, runtime.storyCapability, stories.localAssistant, stories.stories, t]);
  const sections = useMemo(() => matchingWorkbenchSearchResults(results, query), [query, results]);
  const loading = directory.phase === 'loading' || appSessions.sync.phase === 'loading'
    || (runtime.aiSessionsCapability && aiSessions.sync.phase === 'loading')
    || (runtime.storyCapability && stories.phase === 'loading');
  useEffect(() => {
    historyRequest.current?.abort();
    historyRequest.current = undefined;
  }, [historyKey]);
  useEffect(() => () => {
    historyRequest.current?.abort();
    historyRequest.current = undefined;
  }, []);

  async function searchHistory() {
    const client = aiRuntime.client;
    const input = query.trim();
    if (!client || !input || historyBusy) return;
    historyRequest.current?.abort();
    const request = new AbortController();
    historyRequest.current = request;
    const requestKey = historyKey;
    setHistorySearch({ key: requestKey, busy: true, failed: false });
    try {
      const result = await client.aiSessions.searchHistory(input, request.signal);
      if (historyRequest.current === request) {
        historyRequest.current = undefined;
        setHistorySearch({ key: requestKey, busy: false, failed: false, result });
      }
    } catch {
      if (historyRequest.current === request) {
        historyRequest.current = undefined;
        setHistorySearch({ key: requestKey, busy: false, failed: true });
      }
    }
  }

  function openHistoryHit(hit: ControlPlaneAiSessionHistorySearchResult['hits'][number]) {
    if (navigating.current) return;
    navigating.current = true;
    Keyboard.dismiss();
    router.replace(hit.archived
      ? { pathname: '/history/[instanceId]/[historyId]', params: { instanceId: hit.instanceId, historyId: hit.sessionId, turnId: hit.turnId } }
      : { pathname: '/sessions/[instanceId]/[sessionId]', params: { instanceId: hit.instanceId, sessionId: hit.sessionId, turnId: hit.turnId } });
  }

  const historyStatus = historyBusy ? t('workbenchSearch.searchingHistory')
    : historyFailed ? t('workbenchSearch.historyUnavailable')
    : historyResult && aiSessionHistorySearchIncomplete(historyResult) ? t('workbenchSearch.historyCoverage', {
      searched: historyResult.coverage.searched,
      offline: historyResult.coverage.offline,
      unsupported: historyResult.coverage.unsupported,
      timedOut: historyResult.coverage.timedOut,
      failed: historyResult.coverage.failed,
    })
    : historyResult?.hits.length === 0 ? t('workbenchSearch.noHistoryResults') : '';

  return <View style={styles.content}>
    <View style={styles.toolbar}>
      <View style={[styles.field, { backgroundColor: colors.workbenchSelectionBackground }]}>
        <Search color={colors.textMuted} size={18} />
        <TextInput
          accessibilityLabel={t('workbenchSearch.title')}
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          clearButtonMode="while-editing"
          onChangeText={setQuery}
          placeholder={t('workbenchSearch.title')}
          placeholderTextColor={colors.textMuted}
          returnKeyType="search"
          style={[styles.input, { color: colors.text }]}
          value={query}
        />
      </View>
      <Pressable accessibilityRole="button" onPress={closeSearch} style={styles.cancel}>
        <Text style={[styles.cancelText, { color: colors.primary }]}>{t('common.cancel')}</Text>
      </Pressable>
    </View>
    <SectionList
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={styles.list}
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      keyExtractor={(result) => result.key}
      ListEmptyComponent={<EmptyState icon="search-outline" message={t(loading ? 'common.loading' : 'workbenchSearch.noResults')} />}
      ListHeaderComponent={<>
        {!query.trim() && sections.length ? <Text style={[styles.recent, { color: colors.text }]}>{t('workbenchSearch.recent')}</Text> : null}
        {query.trim() ? <View style={styles.history}>
          <Pressable accessibilityRole="button" disabled={historyBusy || !aiRuntime.client} onPress={() => { void searchHistory(); }} style={styles.historyButton}>
            <Text style={[styles.historyButtonText, { color: colors.primary }]}>{t('workbenchSearch.searchHistory')}</Text>
          </Pressable>
          {historyStatus ? <Text accessibilityLiveRegion="polite" style={[styles.detail, { color: colors.textMuted }]}>{historyStatus}</Text> : null}
          {historyResult?.hits.map((hit) => <Pressable
            accessibilityRole="button"
            key={JSON.stringify([hit.instanceId, hit.sessionId, hit.turnId])}
            onPress={() => openHistoryHit(hit)}
            style={({ pressed }) => [styles.result, { borderBottomColor: colors.border }, pressed && { backgroundColor: colors.workbenchSelectionBackground }]}
          >
            <Text numberOfLines={2} style={[styles.resultTitle, { color: colors.text }]}>{hit.title || hit.sessionId}</Text>
            <Text numberOfLines={2} style={[styles.detail, { color: colors.textMuted }]}>{hit.snippet}</Text>
          </Pressable>)}
        </View> : null}
      </>}
      renderItem={({ item }) => <Pressable
        accessibilityRole="button"
        onPress={() => {
          if (navigating.current) return;
          navigating.current = true;
          Keyboard.dismiss();
          router.replace(item.destination);
        }}
        style={({ pressed }) => [styles.result, { borderBottomColor: colors.border }, pressed && { backgroundColor: colors.workbenchSelectionBackground }]}
      >
        <Text numberOfLines={2} style={[styles.resultTitle, { color: colors.text }]}>{item.title}</Text>
        {item.detail ? <Text numberOfLines={1} style={[styles.detail, { color: colors.textMuted }]}>{item.detail}</Text> : null}
        {item.previewMatch ? <Text numberOfLines={2} style={[styles.detail, { color: colors.textMuted }]}>{t('workbenchSearch.previewMatch', { snippet: item.previewMatch })}</Text> : null}
      </Pressable>}
      renderSectionHeader={({ section }) => <Text accessibilityRole="header" style={[styles.section, { color: colors.textMuted }]}>{t(`nav.${section.kind}`)}</Text>}
      sections={sections}
      stickySectionHeadersEnabled={false}
    />
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { alignSelf: 'center', flex: 1, maxWidth: 640, width: '100%' },
  toolbar: { alignItems: 'center', flexDirection: 'row', gap: 6, paddingHorizontal: 16, paddingVertical: 8 },
  field: { alignItems: 'center', borderRadius: 12, flex: 1, flexDirection: 'row', gap: 8, paddingHorizontal: 12 },
  input: { flex: 1, fontSize: 16, minHeight: 44, paddingVertical: 8 },
  cancel: { justifyContent: 'center', minHeight: 44, paddingHorizontal: 8 },
  cancelText: { fontSize: 15 },
  list: { paddingBottom: 20, paddingHorizontal: 16 },
  recent: { fontSize: 18, fontWeight: '600', paddingBottom: 2, paddingTop: 10 },
  history: { gap: 4, paddingTop: 10 },
  historyButton: { alignSelf: 'flex-start', justifyContent: 'center', minHeight: 40, paddingHorizontal: 2 },
  historyButtonText: { fontSize: 15, fontWeight: '500' },
  section: { fontSize: 13, paddingBottom: 4, paddingTop: 16 },
  result: { borderBottomWidth: StyleSheet.hairlineWidth, gap: 2, justifyContent: 'center', minHeight: 48, paddingVertical: 8 },
  resultTitle: { fontSize: 16, fontWeight: '500' },
  detail: { fontSize: 13 },
});
