import { useMemo, useState } from 'react';
import { DrawerContentScrollView, type DrawerContentComponentProps } from 'expo-router/drawer';
import { router, usePathname } from 'expo-router';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { allNodesVisible, nodeIsSelected, selectOnlyNode, toggleNodeVisibility } from '@task-handoff/control-plane-client';
import { type ControlPlaneNodeDirectoryEntry } from '@task-handoff/protocol/control-plane-directory';

import { Icon, type IconName } from '../components/Icon';
import { EmptyState } from '../components/EmptyState';
import { useMobileTheme } from '../components/theme';
import { useActiveDirectories } from '../directories/use-directories';
import { instanceStateLabel, nodeDisplayName, nodeStateLabel } from '../directories/presentation';
import { useI18n } from '../i18n';
import { useInstanceScope } from './use-instance-scope';
import { useDismissInstanceDrawerOnAppBackground } from './use-instance-drawer-lifecycle';
import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { useCloudAccountState } from '../control-plane/use-cloud-account-state';
import { isMobileFeatureEnabled } from '../platform/build-variant';
import { useStoryNodeFilter } from '../stories/use-story-node-filter';
import { NotificationCenter } from '../notifications/NotificationCenter';

export function InstanceDrawerContent(props: DrawerContentComponentProps) {
  useDismissInstanceDrawerOnAppBackground(props.navigation);
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const { controlPlaneOrigin, state } = useActiveDirectories();
  const { scope, setScope } = useInstanceScope();
  const { filter: storyNodeFilter, setFilter: setStoryNodeFilter } = useStoryNodeFilter();
  const pathname = usePathname();
  const storyMode = pathname.startsWith('/stories');
  const { profile, triggerCapability } = useMobileControlPlaneRuntime();
  const cloudAccount = useCloudAccountState();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const instancesByNode = useMemo(() => new Map(state.nodes.map((node) => [node.id, state.instances.filter((instance) => instance.nodeId === node.id)])), [state.instances, state.nodes]);
  const controlPlaneLabel = profile?.access.kind === 'cloud-relay'
    ? profile.identity.displayName || t('profiles.defaultName')
    : controlPlaneOrigin || t('nav.controlPlane');
  const select = (instanceId?: string) => {
    setScope(instanceId ? { kind: 'instance', instanceId } : { kind: 'all' });
    props.navigation.closeDrawer();
  };
  const openSearch = () => {
    props.navigation.closeDrawer();
    router.navigate('/workbench-search');
  };
  return <View style={[styles.container, { backgroundColor: colors.surface }]}>
    <DrawerContentScrollView {...props} contentContainerStyle={styles.scrollContent}>
      <View style={styles.header}>
        <Image accessibilityIgnoresInvertColors source={require('../../assets/icon.png')} style={styles.brandIcon} />
        <View style={styles.brandCopy}>
          <Text style={[styles.product, { color: colors.text }]}>TaskHandoff</Text>
          <Text numberOfLines={1} style={[styles.controlPlane, { color: colors.textMuted }]}>{controlPlaneLabel}</Text>
        </View>
        <NotificationCenter closeDrawer={() => props.navigation.closeDrawer()} />
        <Pressable
          accessibilityLabel={t('workbenchSearch.title')}
          accessibilityRole="button"
          onPress={openSearch}
          style={({ pressed }) => [styles.searchButton, { backgroundColor: colors.workbenchSelectionBackground }, pressed && styles.pressed]}
          testID="drawer-search-button"
        >
          <Icon color={colors.text} name="search-outline" size={21} />
        </Pressable>
      </View>
      {storyMode ? <>
        <DrawerRow active={storyNodeFilter.kind === 'all'} count={state.nodes.length} icon="nodes" label={t('directories.allNodes')} onPress={() => setStoryNodeFilter(allNodesVisible())} testID="drawer-all-nodes" />
        <Text style={[styles.sectionLabel, { color: colors.textMuted }]}>
          {storyNodeFilter.kind === 'selected' && storyNodeFilter.nodeIds.length > 1
            ? t('scope.nodesSelected', { count: storyNodeFilter.nodeIds.length })
            : t('nav.node')}
        </Text>
        <View style={styles.storyNodeList}>
          {state.nodes.map((node) => {
            const selected = nodeIsSelected(storyNodeFilter, node.id);
            return <DrawerNodeRow
              key={node.id}
              node={node}
              selected={selected}
              onPress={() => {
                setStoryNodeFilter(selectOnlyNode(node.id));
                props.navigation.closeDrawer();
              }}
              onToggle={() => setStoryNodeFilter(toggleNodeVisibility(storyNodeFilter, node.id, !selected, state.nodes.map((candidate) => candidate.id)))}
            />;
          })}
        </View>
      </> : <>
        <DrawerRow active={scope.kind === 'all'} count={state.instances.length} icon="all" label={t('scope.allInstances')} onPress={() => select()} />
        <Text style={[styles.sectionLabel, { color: colors.textMuted }]}>{t('nav.instances')}</Text>
        <View style={styles.nodeGroups}>
          {state.nodes.map((node) => {
            const instances = instancesByNode.get(node.id) ?? [];
            const isCollapsed = collapsed[node.id] === true;
            return <View key={node.id}>
              <DrawerNodeRow node={node} expanded={!isCollapsed}
                onPress={() => setCollapsed((current) => ({ ...current, [node.id]: !isCollapsed }))}
              >
                <Text style={[styles.count, { color: colors.textMuted }]}>{instances.length}</Text>
                <Icon color={colors.textMuted} name={isCollapsed ? 'chevron-down' : 'chevron-up'} size={12} />
              </DrawerNodeRow>
              {!isCollapsed ? <View style={styles.instanceList}>{instances.map((instance) =>
                <DrawerRow
                  active={scope.kind === 'instance' && scope.instanceId === instance.id}
                  icon="instance"
                  key={instance.id}
                  label={instance.name}
                  nested
                  onPress={() => select(instance.id)}
                  subtitle={instanceStateLabel(instance, t, node.connectionEnabled)}
                />
              )}</View> : null}
            </View>;
          })}
        </View>
      </>}
      {triggerCapability ? <DrawerRow icon="triggers" label={t('triggers.title')} onPress={() => { props.navigation.closeDrawer(); router.push('/triggers' as never); }} /> : null}
      {!state.nodes.length && state.phase !== 'loading' ? <EmptyState icon="server-outline" iconSize={24} message={t('directories.noEntries')} style={styles.empty} /> : null}
    </DrawerContentScrollView>
    <View style={styles.footer}>
      {isMobileFeatureEnabled('officialAccount') ? <Pressable
        accessibilityLabel={cloudAccount.phase === 'signed-in' ? t('cloudAccount.settings') : t('cloudAccount.signIn')}
        accessibilityRole="button"
        accessibilityState={{ disabled: cloudAccount.phase === 'loading' }}
        disabled={cloudAccount.phase === 'loading'}
        onPress={() => {
          props.navigation.closeDrawer();
          router.push(cloudAccount.phase === 'signed-in' ? '/cloud-account-security' as never : '/cloud-account' as never);
        }}
        style={({ pressed }) => [styles.accountButton, pressed && styles.pressed]}
      >
        <View style={[styles.accountAvatar, { backgroundColor: colors.workbenchSelectionBackground }]} testID="drawer-account-avatar">
          {cloudAccount.phase === 'signed-in' && cloudAccount.profile?.email
            ? <Text style={[styles.accountInitial, { color: colors.text }]}>{cloudAccount.profile.email.slice(0, 1).toUpperCase()}</Text>
            : <Icon color={colors.textMuted} name="person-outline" size={20} />}
        </View>
        <View style={styles.accountCopy}>
          <Text numberOfLines={1} style={[styles.accountLabel, { color: colors.text }]}>
            {cloudAccount.phase === 'loading' ? t('common.loading') : cloudAccount.phase === 'signed-in' ? cloudAccount.profile?.email ?? t('cloudAccount.title') : t('cloudAccount.signIn')}
          </Text>
          <Text numberOfLines={1} style={[styles.accountDetail, { color: colors.textMuted }]}>
            {cloudAccount.phase === 'signed-in' ? t('cloudAccount.settings') : t('cloudAccount.optional')}
          </Text>
        </View>
        <Icon color={colors.textMuted} name="chevron-forward" size={13} />
      </Pressable> : null}
      <Pressable
        accessibilityLabel={t('nav.settings')}
        accessibilityRole="button"
        onPress={() => { props.navigation.closeDrawer(); router.push('/profiles'); }}
        style={({ pressed }) => [styles.settingsButton, { backgroundColor: colors.workbenchSelectionBackground }, pressed && styles.pressed]}
        testID="drawer-settings-button"
      >
        <Icon color={colors.text} name="settings-outline" size={23} />
      </Pressable>
    </View>
  </View>;
}

type DrawerNodeRowProps = { node: ControlPlaneNodeDirectoryEntry; onPress(): void } & (
  | { selected: boolean; onToggle(): void; expanded?: never; children?: never }
  | { expanded: boolean; children: React.ReactNode; selected?: never; onToggle?: never }
);

function DrawerNodeRow({ node, selected, expanded, onPress, onToggle, children }: DrawerNodeRowProps) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const name = nodeDisplayName(node, t);
  const paused = node.connectionEnabled === false;
  const connecting = !paused && (node.connectionPhase === 'connecting' || node.connectionPhase === 'handshaking' || node.connectionPhase === 'reconnecting');
  const status = nodeStateLabel(node, t);
  return <View style={[styles.nodeActions, selected && { backgroundColor: colors.workbenchSelectionBackground }]} testID={`drawer-node-row-${node.id}`}>
    <Pressable accessibilityRole="button"
      accessibilityHint={onToggle ? t('scope.showOnlyNode') : undefined}
      accessibilityState={onToggle ? { selected } : { expanded }}
      onPress={onPress} testID={`drawer-node-${node.id}`}
      style={({ pressed }) => [styles.nodeRow, pressed && styles.pressed]}>
      <Icon color={colors.textMuted} name="server-outline" size={16} />
      <View style={styles.nodeCopy}>
        <Text numberOfLines={1} style={[styles.nodeLabel, { color: colors.text }]}>{name}</Text>
        {status ? <View style={styles.nodeStatusRow}>
          {connecting ? <ActivityIndicator color={colors.primary} size="small" /> : <View style={[styles.statusDot, { backgroundColor: paused ? colors.textMuted : node.health === 'ok' && node.status === 'online' ? colors.sessionActive : node.health === 'failed' ? colors.error : colors.textMuted }]} />}
          <Text style={[styles.nodeStatus, { color: connecting ? colors.primary : colors.textMuted }]}>{status}</Text>
        </View> : null}
      </View>
      {children}
    </Pressable>
    {onToggle ? <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={name}
      accessibilityState={{ checked: selected }}
      onPress={onToggle}
      style={({ pressed }) => [styles.nodeCheckbox, pressed && styles.pressed]}
    >
      <Icon color={selected ? colors.primary : colors.border} name={selected ? 'checkmark-circle' : 'ellipse-outline'} size={20} />
    </Pressable> : null}
  </View>;
}

function DrawerRow({ active = false, count, icon, label, nested = false, onPress, subtitle, testID }: { active?: boolean; count?: number; icon: 'all' | 'instance' | 'nodes' | 'settings' | 'triggers'; label: string; nested?: boolean; onPress(): void; subtitle?: string; testID?: string }) {
  const { colors } = useMobileTheme();
  const iconName: IconName = icon === 'all' ? 'grid-outline' : icon === 'nodes' ? 'server-outline' : icon === 'settings' ? 'settings-outline' : icon === 'triggers' ? 'flash' : 'layers-outline';
  return <Pressable accessibilityRole="button" accessibilityState={{ selected: active }} onPress={onPress} style={({ pressed }) => [styles.row, active && { backgroundColor: colors.workbenchSelectionBackground }, pressed && !active && styles.pressed]} testID={testID}>
    <View style={[styles.rowContent, nested && styles.nestedRowContent]}>
      <Icon color={active ? colors.text : colors.textMuted} name={iconName} size={18} />
      <View style={styles.rowCopy}>
        <Text numberOfLines={1} style={[styles.rowLabel, { color: colors.text }, active && styles.activeLabel]}>{label}</Text>
        {subtitle ? <Text numberOfLines={1} style={[styles.rowSubtitle, { color: colors.textMuted }]}>{subtitle}</Text> : null}
      </View>
      {count !== undefined ? <Text style={[styles.count, { color: colors.textMuted }]}>{count}</Text> : null}
    </View>
  </Pressable>;
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scrollContent: { paddingBottom: 24, paddingHorizontal: 20 },
  header: { alignItems: 'center', flexDirection: 'row', gap: 12, paddingBottom: 28, paddingHorizontal: 4, paddingTop: 16 },
  brandIcon: { borderRadius: 10, height: 42, width: 42 },
  brandCopy: { flex: 1, gap: 3, minWidth: 0 },
  product: { fontSize: 22, fontWeight: '700' },
  controlPlane: { fontSize: 12 },
  searchButton: { alignItems: 'center', borderRadius: 22, height: 44, justifyContent: 'center', width: 44 },
  sectionLabel: { fontSize: 14, fontWeight: '600', paddingBottom: 12, paddingHorizontal: 8, paddingTop: 34 },
  storyNodeList: { gap: 2 },
  nodeGroups: { gap: 20 },
  row: { borderRadius: 12, minHeight: 54, paddingHorizontal: 12, paddingVertical: 7 },
  rowContent: { alignItems: 'center', flex: 1, flexDirection: 'row', gap: 13, minWidth: 0 },
  nestedRowContent: { paddingLeft: 20 },
  rowCopy: { flex: 1, gap: 2, minWidth: 0 },
  rowLabel: { fontSize: 16 },
  rowSubtitle: { fontSize: 12 },
  activeLabel: { fontWeight: '600' },
  nodeActions: { borderRadius: 10, flexDirection: 'row' },
  nodeRow: { flex: 1, minWidth: 0, alignItems: 'center', flexDirection: 'row', gap: 10, minHeight: 48, paddingHorizontal: 9, paddingVertical: 4 },
  nodeCheckbox: { alignItems: 'center', justifyContent: 'center', minHeight: 48, width: 48 },
  nodeCopy: { flex: 1, gap: 2, minWidth: 0 },
  nodeLabel: { fontSize: 15, fontWeight: '600' },
  nodeStatusRow: { alignItems: 'center', flexDirection: 'row', gap: 5, minHeight: 16 },
  nodeStatus: { fontSize: 12 },
  statusDot: { borderRadius: 999, height: 6, width: 6 },
  count: { fontSize: 12, fontVariant: ['tabular-nums'], fontWeight: '500' },
  instanceList: { gap: 2, paddingTop: 4 },
  empty: { paddingHorizontal: 4, paddingVertical: 20 },
  pressed: { opacity: 0.58 },
  footer: { alignItems: 'center', flexDirection: 'row', gap: 10, paddingBottom: 22, paddingHorizontal: 20, paddingTop: 10 },
  accountButton: { alignItems: 'center', flex: 1, flexDirection: 'row', gap: 10, minHeight: 54, minWidth: 0 },
  accountAvatar: { alignItems: 'center', borderRadius: 20, height: 40, justifyContent: 'center', width: 40 },
  accountInitial: { fontSize: 16, fontWeight: '700' },
  accountCopy: { flex: 1, gap: 2, minWidth: 0 },
  accountLabel: { fontSize: 14, fontWeight: '600' },
  accountDetail: { fontSize: 12 },
  settingsButton: { alignItems: 'center', borderRadius: 27, height: 54, justifyContent: 'center', width: 54 },
});
