import { router, type NativeStackHeaderItem } from 'expo-router';
import { useSyncExternalStore } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';

import { Icon } from '../components/Icon';
import { MenuView, type MenuAction } from '../components/MenuView';
import { useMobileTheme } from '../components/theme';
import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { useI18n } from '../i18n';
import { getStoryViewPreferences, subscribeStoryViewPreferences, updateStoryViewPreferences } from './story-view-preferences';
import { useActiveStories } from './use-active-stories';

export function useStoryInboxHeaderActions() {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const runtime = useMobileControlPlaneRuntime();
  const { controller, state } = useActiveStories();
  const preferences = useSyncExternalStore(subscribeStoryViewPreferences, getStoryViewPreferences, getStoryViewPreferences);
  const canCreate = Boolean(runtime.storyCapability);
  const hiddenAssistant = state.localAssistant?.status === 'available' && Boolean(state.localAssistant.snapshot.assistant.hiddenAt)
    ? state.localAssistant.snapshot
    : undefined;
  const openNewStory = () => router.push('/stories/new' as never);
  const selectPreference = (action: string) => {
    if (action === 'compact' || action === 'detailed') updateStoryViewPreferences({ viewMode: action });
    else if (action === 'sort-name') updateStoryViewPreferences({ sortMode: 'name' });
    else if (action === 'sort-last') updateStoryViewPreferences({ sortMode: 'last-user-message' });
    else if (action === 'sort-manual') updateStoryViewPreferences({ sortMode: 'manual' });
  };
  const preferenceActions = [
    { id: 'compact', title: t('stories.compactMode'), state: preferences.viewMode === 'compact' ? 'on' as const : 'off' as const },
    { id: 'detailed', title: t('stories.detailedMode'), state: preferences.viewMode === 'detailed' ? 'on' as const : 'off' as const },
    { id: 'sort-name', title: t('stories.sort.name'), state: preferences.sortMode === 'name' ? 'on' as const : 'off' as const },
    { id: 'sort-last', title: t('stories.sort.lastAiSession'), state: preferences.sortMode === 'last-user-message' ? 'on' as const : 'off' as const },
    { id: 'sort-manual', title: t('stories.sort.manual'), state: preferences.sortMode === 'manual' ? 'on' as const : 'off' as const },
  ];
  const showHiddenAssistant = async () => {
    if (!runtime.api || !hiddenAssistant) return;
    try {
      const snapshot = await runtime.api.stories.showLocalAssistant({ expectedRevision: hiddenAssistant.assistant.revision });
      controller?.replaceLocalAssistant(snapshot);
    } catch (cause) {
      Alert.alert(t('stories.saveError'), cause instanceof Error ? cause.message : String(cause));
    }
  };
  const assistantActions = hiddenAssistant ? [{ id: 'show-assistant', title: t('stories.assistant.showHidden'), state: 'off' as const }] : [];
  const headerRightItems = canCreate ? () => [
    {
      accessibilityLabel: t('stories.create'), icon: { name: 'plus' as const, type: 'sfSymbol' as const }, identifier: 'story-create', label: t('stories.create'), onPress: openNewStory, sharesBackground: false, tintColor: colors.primary, type: 'button' as const,
    },
    { type: 'spacing' as const, spacing: 8 },
    {
      accessibilityLabel: t('stories.listOptions'), icon: { name: 'ellipsis' as const, type: 'sfSymbol' as const }, identifier: 'story-list-options', label: t('stories.listOptions'), sharesBackground: false, tintColor: colors.primary, type: 'menu' as const,
      menu: { multiselectable: true, title: t('stories.listOptions'), items: [
        {
          type: 'submenu' as const,
          label: '',
          inline: true,
          items: preferenceActions.slice(0, 2).map((action) => ({ type: 'action' as const, label: action.title, onPress: () => selectPreference(action.id), state: action.state })),
        },
        ...(assistantActions.length ? [{
          type: 'submenu' as const,
          label: '',
          inline: true,
          items: preferenceActions.slice(2).map((action) => ({ type: 'action' as const, label: action.title, onPress: () => selectPreference(action.id), state: action.state })),
        }, {
          type: 'submenu' as const,
          label: '',
          inline: true,
          items: assistantActions.map((action) => ({ type: 'action' as const, label: action.title, onPress: () => { void showHiddenAssistant(); }, state: action.state })),
        }] : [{
          type: 'submenu' as const,
          label: '',
          inline: true,
          items: preferenceActions.slice(2).map((action) => ({ type: 'action' as const, label: action.title, onPress: () => selectPreference(action.id), state: action.state })),
        }]),
      ] },
    },
  ] satisfies NativeStackHeaderItem[] : undefined;
  const headerRight = canCreate ? () => <View style={styles.headerActions}>
    <Pressable accessibilityLabel={t('stories.create')} accessibilityRole="button" hitSlop={6} onPress={openNewStory} style={({ pressed }) => [styles.headerButton, pressed && styles.headerButtonPressed]}><Icon color={colors.primary} name="add" size={20} /></Pressable>
    <MenuView
      actions={[
        ...preferenceActions,
        ...assistantActions.map((action) => ({ id: action.id, image: 'eye', title: action.title })),
      ] as MenuAction[]}
      onPressAction={({ nativeEvent }) => nativeEvent.event === 'show-assistant' ? void showHiddenAssistant() : selectPreference(nativeEvent.event)}
      title={t('stories.listOptions')}
    >
      <Pressable accessibilityLabel={t('stories.listOptions')} accessibilityRole="button" hitSlop={6} style={({ pressed }) => [styles.headerButton, pressed && styles.headerButtonPressed]}><Icon color={colors.primary} name="ellipsis-horizontal" size={21} /></Pressable>
    </MenuView>
  </View> : undefined;
  return { canCreate, headerRight, headerRightItems, openNewStory };
}

const styles = StyleSheet.create({
  headerActions: { alignItems: 'center', flexDirection: 'row', gap: 12, marginRight: 2 },
  headerButton: {
    alignItems: 'center',
    height: 34,
    justifyContent: 'center',
    width: 32,
  },
  headerButtonPressed: { opacity: 0.68, transform: [{ scale: 0.96 }] },
});
