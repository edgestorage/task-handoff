import { Fragment } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { Icon } from '../components/Icon';
import { Screen } from '../components/Screen';
import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';
import type { InstanceDetailContentProps } from './instance-detail-content-types';
import { instanceControlActions, instanceLifecycleActionLabel } from './instance-lifecycle';
import { InstanceOverview } from './InstanceNativeSections';

export function InstanceDetailContent(props: InstanceDetailContentProps) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const lifecycleActions = instanceControlActions(props.actions);
  const lifecycleColor = props.statusTone === 'healthy' ? '#34c759' : props.statusTone === 'error' ? colors.error : colors.textMuted;

  return <Screen>
    <View style={[styles.statusSummary, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      {props.lifecycleAction ? <ActivityIndicator color={colors.primary} size="small" /> : <View style={[styles.statusDot, { backgroundColor: lifecycleColor }]} />}
      <Text style={[styles.statusText, { color: colors.textMuted }]}>{props.status}</Text>
    </View>

    {lifecycleActions.length ? <View accessibilityRole="toolbar" style={[styles.lifecycleToolbar, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      {lifecycleActions.map((action, index) => {
        const enabled = !props.lifecycleAction && props.actions.includes(action);
        const destructive = action === 'stop';
        const color = enabled ? destructive ? colors.error : colors.primary : colors.textMuted;
        return <Fragment key={action}>
          {index ? <View style={[styles.lifecycleSeparator, { backgroundColor: colors.border }]} /> : null}
          <Pressable
            accessibilityLabel={instanceLifecycleActionLabel(action, t)}
            accessibilityRole="button"
            accessibilityState={{ disabled: !enabled, busy: props.lifecycleAction === action }}
            disabled={!enabled}
            onPress={() => props.onLifecycleAction(action)}
            style={({ pressed }) => [styles.lifecycleButton, !enabled && styles.lifecycleButtonDisabled, pressed && styles.pressed]}
          >
            {props.lifecycleAction === action
              ? <ActivityIndicator color={colors.primary} size="small" />
              : <Icon
                color={color}
                name={action === 'start' ? 'play-circle' : action === 'stop' ? 'stop-circle' : 'refresh'}
                size={18}
              />}
            <Text numberOfLines={1} style={[styles.lifecycleButtonText, { color }]}>{instanceLifecycleActionLabel(action, t)}</Text>
          </Pressable>
        </Fragment>;
      })}
    </View> : null}

    {props.remoteDesktopAvailable ? <Pressable accessibilityRole="button" onPress={props.onOpenRemoteDesktop} style={({ pressed }) => [styles.remoteDesktopLink, { backgroundColor: colors.surface, borderColor: colors.border }, pressed && styles.pressed]}>
      <View style={[styles.remoteDesktopIcon, { backgroundColor: colors.primarySoft }]}><Icon color={colors.primary} name="desktop-outline" size={21} /></View>
      <View style={styles.remoteDesktopCopy}>
        <Text style={[styles.remoteDesktopTitle, { color: colors.text }]}>{t('remoteDesktop.open')}</Text>
        <Text style={[styles.remoteDesktopDescription, { color: colors.textMuted }]}>{t('remoteDesktop.openDescription')}</Text>
      </View>
      <Icon color={colors.textMuted} name="chevron-forward" size={14} />
    </Pressable> : null}

    {props.miniAppsAvailable && (props.miniApps.length || props.miniAppsLoading || props.miniAppsError) ? <View style={styles.miniAppsSection}>
      <View style={styles.miniAppsHeader}>
        <Text style={[styles.miniAppsHeading, { color: colors.textMuted }]}>{t('miniApps.title')}</Text>
        {props.miniAppsError ? <Pressable accessibilityRole="button" onPress={props.onRefreshMiniApps} style={({ pressed }) => [styles.miniAppsRefresh, pressed && styles.pressed]}>
          <Text style={[styles.miniAppsRefreshText, { color: colors.primary }]}>{t('miniApps.refresh')}</Text>
        </Pressable> : null}
      </View>
      <View style={[styles.miniAppsGroup, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        {props.miniApps.map((app, index) => <Fragment key={app.id}>
          {index ? <View style={[styles.miniAppsSeparator, { backgroundColor: colors.border }]} /> : null}
          <Pressable
            accessibilityLabel={`${t('miniApps.open')}: ${app.name}`}
            accessibilityRole="button"
            onPress={() => props.onOpenMiniApp(app)}
            style={({ pressed }) => [styles.miniAppRow, pressed && styles.pressed]}
          >
            <View style={[styles.miniAppIcon, { backgroundColor: colors.primarySoft }]}><Icon color={colors.primary} name="apps-outline" size={20} /></View>
            <View style={styles.miniAppCopy}>
              <Text numberOfLines={1} style={[styles.miniAppTitle, { color: colors.text }]}>{app.name}</Text>
              <Text numberOfLines={1} style={[styles.miniAppMetadata, { color: colors.textMuted }]}>{app.description || t('miniApps.revision', { revision: app.revision })}</Text>
            </View>
            <Icon color={colors.textMuted} name="chevron-forward" size={14} />
          </Pressable>
        </Fragment>)}
        {!props.miniApps.length && props.miniAppsLoading ? <View accessibilityLiveRegion="polite" style={styles.miniAppsStateRow}>
          <ActivityIndicator color={colors.primary} size="small" />
          <Text style={[styles.miniAppMetadata, { color: colors.textMuted }]}>{t('miniApps.loading')}</Text>
        </View> : null}
        {!props.miniApps.length && !props.miniAppsLoading && props.miniAppsError ? <View style={styles.miniAppsStateRow}>
          <Icon color={colors.error} name="alert-circle-outline" size={18} />
          <Text style={[styles.miniAppMetadata, { color: colors.error }]}>{t('miniApps.loadFailed')}</Text>
        </View> : null}
      </View>
    </View> : null}

    <InstanceOverview
      activeSessionCount={props.activeSessionCount}
      heartbeat={props.heartbeat}
      nodeName={props.nodeName}
      onCreateSession={props.onCreateSession}
      onShowHistory={props.onShowHistory}
      onShowSessions={props.onShowSessions}
      onShowWorktrees={props.onShowWorktrees}
      problemSessionCount={props.problemSessionCount}
      protocol={props.protocol}
      protocolCompatible={props.protocolCompatible}
      runtime={props.runtime}
      workspace={props.workspace}
    />

    {props.protocolWarning ? <Notice text={props.protocolWarning} /> : null}
    {props.error ? <Notice error text={`${props.error.code}: ${props.error.message}`} /> : null}
  </Screen>;
}

function Notice({ error, text }: { error?: boolean; text: string }) {
  const { colors } = useMobileTheme();
  return <View style={[styles.notice, { backgroundColor: error ? colors.errorSoft : colors.notice }]}>
    <Icon color={error ? colors.error : colors.noticeText} name={error ? 'alert-circle' : 'warning'} size={17} />
    <Text style={[styles.noticeText, { color: error ? colors.error : colors.noticeText }]}>{text}</Text>
  </View>;
}

const styles = StyleSheet.create({
  statusSummary: { alignItems: 'center', borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 8, minHeight: 42, paddingHorizontal: 12 },
  statusDot: { borderRadius: 999, height: 8, width: 8 },
  statusText: { fontSize: 13, textTransform: 'capitalize' },
  lifecycleToolbar: { alignItems: 'stretch', borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', minHeight: 44, overflow: 'hidden' },
  lifecycleButton: { alignItems: 'center', flex: 1, flexDirection: 'row', gap: 6, justifyContent: 'center', minHeight: 44, minWidth: 0, paddingHorizontal: 8, paddingVertical: 6 },
  lifecycleSeparator: { alignSelf: 'center', height: 20, width: StyleSheet.hairlineWidth },
  lifecycleButtonDisabled: { opacity: 0.42 },
  lifecycleButtonText: { flexShrink: 1, fontSize: 13, fontWeight: '500', textAlign: 'center' },
  remoteDesktopLink: { alignItems: 'center', borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 11, minHeight: 58, paddingHorizontal: 12, paddingVertical: 9 },
  remoteDesktopIcon: { alignItems: 'center', borderRadius: 9, height: 36, justifyContent: 'center', width: 36 },
  remoteDesktopCopy: { flex: 1, gap: 1, minWidth: 0 },
  remoteDesktopTitle: { fontSize: 15, fontWeight: '500', lineHeight: 20 },
  remoteDesktopDescription: { fontSize: 12, lineHeight: 17 },
  miniAppsSection: { gap: 7 },
  miniAppsHeader: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', minHeight: 28, paddingHorizontal: 2 },
  miniAppsHeading: { fontSize: 13, fontWeight: '600', letterSpacing: 0.3 },
  miniAppsRefresh: { alignItems: 'center', justifyContent: 'center', minHeight: 32, paddingHorizontal: 6 },
  miniAppsRefreshText: { fontSize: 12, fontWeight: '500' },
  miniAppsGroup: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  miniAppRow: { alignItems: 'center', flexDirection: 'row', gap: 11, minHeight: 58, paddingHorizontal: 12, paddingVertical: 9 },
  miniAppIcon: { alignItems: 'center', borderRadius: 9, height: 36, justifyContent: 'center', width: 36 },
  miniAppCopy: { flex: 1, gap: 1, minWidth: 0 },
  miniAppTitle: { fontSize: 15, fontWeight: '500', lineHeight: 20 },
  miniAppMetadata: { flexShrink: 1, fontSize: 12, lineHeight: 17 },
  miniAppsSeparator: { height: StyleSheet.hairlineWidth, marginLeft: 59 },
  miniAppsStateRow: { alignItems: 'center', flexDirection: 'row', gap: 9, minHeight: 52, paddingHorizontal: 14 },
  notice: { alignItems: 'flex-start', borderRadius: 12, flexDirection: 'row', gap: 9, padding: 12 },
  noticeText: { flex: 1, fontSize: 13, lineHeight: 18 },
  pressed: { opacity: 0.65 },
});
