import * as Crypto from 'expo-crypto';
import { Stack } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { supportsDirectoryThMiniApps } from '@task-handoff/protocol/control-plane-directory';
import type { ThMiniAppCatalogSource } from '@task-handoff/protocol/th-mini-app-catalog';

import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { useMobileToast } from '../components/MobileToast';
import { Screen } from '../components/Screen';
import { useAdaptiveContentLayout } from '../components/adaptive-layout';
import { useMobileTheme } from '../components/theme';
import { useActiveDirectories } from '../directories/use-directories';
import { useI18n } from '../i18n';
import { isMobileFeatureEnabled } from '../platform/build-variant';
import {
  filterThMiniAppStoreCandidateViews,
  formatThMiniAppStoreBytes,
  thMiniAppStoreCandidateCanAct,
  thMiniAppStoreCandidateStateKey,
  thMiniAppStoreCandidateViews,
  thMiniAppStoreInstallCanConfirm,
  thMiniAppStoreInstallPayload,
  thMiniAppStoreInstallRequiresOverwrite,
  thMiniAppStoreOrderedSources,
  thMiniAppStoreSourceStatusKey,
  thMiniAppStoreSourceSummary,
  thMiniAppStoreStaleSourceCount,
  type ThMiniAppStoreCandidateView,
} from './store-model';
import { thMiniAppStoreErrorCode, thMiniAppStoreErrorMessage } from './store-error';
import { useInstanceThMiniApps } from './use-instance-th-mini-apps';
import { useThMiniAppStore } from './use-th-mini-app-store';

export function ThMiniAppStoreScreen({ instanceId }: { instanceId: string }) {
  const { colors } = useMobileTheme();
  const { locale, t } = useI18n();
  const toast = useMobileToast();
  const adaptive = useAdaptiveContentLayout(560);
  const { api } = useMobileControlPlaneRuntime();
  const { state } = useActiveDirectories();
  const instance = state.instances.find((candidate) => candidate.id === instanceId);
  const supported = Boolean(isMobileFeatureEnabled('thMiniApps') && instance && supportsDirectoryThMiniApps(instance.capabilities));
  const scope = `store:${instanceId}`;
  const store = useThMiniAppStore(scope, supported);
  const thMiniApps = useInstanceThMiniApps(instanceId, scope, supported);

  const [sourceUrlDraft, setSourceUrlDraft] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [operation, setOperation] = useState('');
  const [operationError, setOperationError] = useState('');
  const [installTargetId, setInstallTargetId] = useState('');
  const [installPending, setInstallPending] = useState(false);
  const [overwriteConfirmed, setOverwriteConfirmed] = useState(false);
  const [forceOverwriteRequired, setForceOverwriteRequired] = useState(false);
  const [installError, setInstallError] = useState('');

  useEffect(() => {
    if (!installTargetId || installPending) return;
    if (store.snapshot?.candidates.some((candidate) => candidate.miniAppId === installTargetId)) return;
    setInstallTargetId('');
    setOverwriteConfirmed(false);
    setForceOverwriteRequired(false);
    setInstallError('');
  }, [installPending, installTargetId, store.snapshot]);

  if (!instance) {
    return <><Stack.Screen options={{ title: t('thMiniApps.store.title') }} /><Screen contentContainerStyle={styles.emptyScreen}><EmptyState icon="layers-outline" message={t('instance.notFound')} /></Screen></>;
  }
  if (!supported) {
    return <><Stack.Screen options={{ title: t('thMiniApps.store.title') }} /><Screen contentContainerStyle={styles.emptyScreen}><EmptyState icon="apps-outline" message={t('thMiniApps.unavailable')} /></Screen></>;
  }

  const installedApps = thMiniApps.snapshot?.apps ?? [];
  const views = thMiniAppStoreCandidateViews(store.snapshot, installedApps, locale);
  const filteredViews = filterThMiniAppStoreCandidateViews(views, searchQuery, locale);
  const orderedSources = thMiniAppStoreOrderedSources(store.snapshot);
  const staleSourceCount = thMiniAppStoreStaleSourceCount(store.snapshot);
  const installView = views.find((view) => view.candidate.miniAppId === installTargetId);
  const installRequiresOverwrite = thMiniAppStoreInstallRequiresOverwrite(installView, forceOverwriteRequired);
  const installCanConfirm = thMiniAppStoreInstallCanConfirm({
    view: installView,
    pending: installPending,
    requiresOverwrite: installRequiresOverwrite,
    overwriteConfirmed,
  });
  const controlsDisabled = store.loading || Boolean(operation) || installPending;
  const storeErrorMessage = store.error !== undefined ? thMiniAppStoreErrorMessage(store.error, t) : '';
  const displayedError = operationError || storeErrorMessage;

  const resetInstall = () => {
    setInstallTargetId('');
    setOverwriteConfirmed(false);
    setForceOverwriteRequired(false);
    setInstallError('');
  };
  const closeInstall = () => {
    if (installPending) return;
    resetInstall();
  };
  const openInstall = (view: ThMiniAppStoreCandidateView) => {
    if (!thMiniAppStoreCandidateCanAct(view) || controlsDisabled) return;
    resetInstall();
    setInstallTargetId(view.candidate.miniAppId);
  };
  const confirmInstall = async () => {
    if (!installView?.selected || !installCanConfirm || !api) return;
    setInstallPending(true);
    setInstallError('');
    try {
      const result = await api.thMiniApps.installFromStore(
        instanceId,
        thMiniAppStoreInstallPayload(installView, Crypto.randomUUID(), installRequiresOverwrite && overwriteConfirmed),
      );
      const name = installView.name;
      resetInstall();
      toast.show({
        title: t(result.created ? 'thMiniApps.store.installSucceeded' : 'thMiniApps.store.updateSucceeded', { name }),
        tone: 'success',
      });
      void thMiniApps.refresh();
    } catch (cause) {
      if (thMiniAppStoreErrorCode(cause) === 'TH_MINI_APP_STORE_LOCAL_MODIFICATIONS') setForceOverwriteRequired(true);
      setInstallError(thMiniAppStoreErrorMessage(cause, t));
    } finally {
      setInstallPending(false);
    }
  };

  const refreshCatalog = () => {
    if (controlsDisabled) return;
    setOperationError('');
    void store.refresh();
  };
  const addSource = async () => {
    const url = sourceUrlDraft.trim();
    if (!url || controlsDisabled) return;
    const knownSourceIds = new Set((store.snapshot?.sources || []).map((source) => source.id));
    setOperation('add');
    setOperationError('');
    try {
      const result = await store.addSource({ url });
      setSourceUrlDraft('');
      const added = result.snapshot.sources.find((source) => !knownSourceIds.has(source.id));
      if (added?.status === 'error') {
        setOperationError(added.lastError || t('thMiniApps.store.sourceRefreshFailed'));
        toast.show({ title: t('thMiniApps.store.sourceAddedRefreshFailed'), tone: 'error' });
      } else {
        toast.show({ title: t('thMiniApps.store.sourceAdded'), tone: 'success' });
      }
    } catch (cause) {
      setOperationError(thMiniAppStoreErrorMessage(cause, t));
    } finally {
      setOperation('');
    }
  };
  const toggleSource = async (source: ThMiniAppCatalogSource) => {
    if (controlsDisabled) return;
    setOperation(`source:${source.id}:toggle`);
    setOperationError('');
    try {
      await store.updateSource(source.id, { enabled: !source.enabled });
      toast.show({ title: t('thMiniApps.store.sourceUpdated'), tone: 'success' });
    } catch (cause) {
      setOperationError(thMiniAppStoreErrorMessage(cause, t));
    } finally {
      setOperation('');
    }
  };
  const refreshSource = async (source: ThMiniAppCatalogSource) => {
    if (controlsDisabled) return;
    setOperation(`source:${source.id}:refresh`);
    setOperationError('');
    try {
      const result = await store.refreshSource(source.id);
      const refreshed = result.snapshot.sources.find((entry) => entry.id === source.id);
      if (refreshed && (refreshed.status === 'error' || refreshed.status === 'stale')) {
        setOperationError(refreshed.lastError || t('thMiniApps.store.sourceRefreshFailed'));
        toast.show({ title: t('thMiniApps.store.sourceRefreshFailed'), tone: 'error' });
      } else {
        toast.show({ title: t('thMiniApps.store.sourceRefreshed'), tone: 'success' });
      }
    } catch (cause) {
      setOperationError(thMiniAppStoreErrorMessage(cause, t));
    } finally {
      setOperation('');
    }
  };
  const removeSource = (source: ThMiniAppCatalogSource) => {
    Alert.alert(
      t('thMiniApps.store.sourceRemoveTitle', { url: source.url }),
      t('thMiniApps.store.sourceRemoveDescription'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('thMiniApps.store.sourceRemove'),
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setOperation(`source:${source.id}:remove`);
              setOperationError('');
              try {
                await store.removeSource(source.id);
                toast.show({ title: t('thMiniApps.store.sourceRemoved'), tone: 'success' });
              } catch (cause) {
                setOperationError(thMiniAppStoreErrorMessage(cause, t));
              } finally {
                setOperation('');
              }
            })();
          },
        },
      ],
    );
  };

  return <>
    <Stack.Screen options={{ title: t('thMiniApps.store.title') }} />
    <Screen testID="th-mini-app-store-screen">
      <View style={styles.heading}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>{t('thMiniApps.store.title')}</Text>
        <Text style={[styles.description, { color: colors.textMuted }]}>{t('thMiniApps.store.description')}</Text>
      </View>

      <Notice text={t('thMiniApps.store.trustNotice')} />

      <View style={styles.toolbar}>
        <Text numberOfLines={1} style={[styles.toolbarInstance, { color: colors.textMuted }]}>{instance.name}</Text>
        <Pressable
          accessibilityLabel={t('thMiniApps.store.refresh')}
          accessibilityRole="button"
          accessibilityState={{ disabled: controlsDisabled }}
          disabled={controlsDisabled}
          onPress={refreshCatalog}
          style={({ pressed }) => [styles.toolbarButton, { borderColor: colors.border }, pressed && !controlsDisabled && styles.pressed, controlsDisabled && styles.disabled]}
        >
          {store.loading ? <ActivityIndicator color={colors.primary} size="small" /> : <Icon color={colors.primary} name="refresh-outline" size={16} />}
          <Text style={[styles.toolbarButtonText, { color: colors.primary }]}>{t('thMiniApps.store.refresh')}</Text>
        </Pressable>
      </View>

      {store.snapshot ? <>
        {displayedError ? <Notice error text={displayedError} /> : null}
        {staleSourceCount ? <Notice text={t('thMiniApps.store.staleNotice', { count: staleSourceCount })} /> : null}

        <View style={styles.section}>
          <Text accessibilityRole="header" style={[styles.sectionTitle, { color: colors.text }]}>{t('thMiniApps.store.sourcesTitle')}</Text>
          <Text style={[styles.sectionDescription, { color: colors.textMuted }]}>{t('thMiniApps.store.sourcesDescription')}</Text>
          <View style={styles.addRow}>
            <TextInput
              accessibilityLabel={t('thMiniApps.store.sourceAddLabel')}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!controlsDisabled}
              maxLength={4096}
              onChangeText={setSourceUrlDraft}
              onSubmitEditing={() => { void addSource(); }}
              placeholder={t('thMiniApps.store.sourceAddPlaceholder')}
              placeholderTextColor={colors.textMuted}
              returnKeyType="done"
              style={[styles.input, { backgroundColor: colors.surface, borderColor: colors.border, color: colors.text }]}
              value={sourceUrlDraft}
            />
            <Pressable
              accessibilityLabel={t('thMiniApps.store.sourceAdd')}
              accessibilityRole="button"
              accessibilityState={{ disabled: controlsDisabled || !sourceUrlDraft.trim(), busy: operation === 'add' }}
              disabled={controlsDisabled || !sourceUrlDraft.trim()}
              onPress={() => { void addSource(); }}
              style={({ pressed }) => [styles.addButton, { backgroundColor: colors.primarySoft, borderColor: colors.border }, pressed && !controlsDisabled && styles.pressed, (controlsDisabled || !sourceUrlDraft.trim()) && styles.disabled]}
            >
              {operation === 'add' ? <ActivityIndicator color={colors.primary} size="small" /> : <Icon color={colors.primary} name="add-outline" size={17} />}
              <Text numberOfLines={1} style={[styles.addButtonText, { color: colors.primary }]}>{t(operation === 'add' ? 'thMiniApps.store.sourceAdding' : 'thMiniApps.store.sourceAdd')}</Text>
            </Pressable>
          </View>

          {orderedSources.map((source) => {
            const toggleBusy = operation === `source:${source.id}:toggle`;
            const refreshBusy = operation === `source:${source.id}:refresh`;
            const statusTone = source.status === 'error' ? 'error' as const : source.status === 'ready' ? 'success' as const : source.status === 'stale' ? 'warning' as const : 'muted' as const;
            return <View key={source.id} style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]} testID={`store-source-${source.id}`}>
              <View style={styles.cardHeader}>
                <View style={styles.cardTitleRow}>
                  <Icon color={colors.textMuted} name="storefront-outline" size={18} />
                  <Text numberOfLines={1} style={[styles.cardTitle, { color: colors.text }]}>{t(source.kind === 'official' ? 'thMiniApps.store.sourceOfficial' : 'thMiniApps.store.sourceThirdParty')}</Text>
                </View>
                <Badge label={t(thMiniAppStoreSourceStatusKey(source.status))} tone={statusTone} />
              </View>
              <Text selectable style={[styles.monoText, { color: colors.textMuted }]}>{source.url}</Text>
              {source.lastError ? <Text style={[styles.errorText, { color: colors.error }]}>{source.lastError}</Text> : null}
              <View style={styles.sourceActions}>
                {source.kind !== 'official' ? <Pressable
                  accessibilityLabel={t(source.enabled ? 'thMiniApps.store.sourceDisable' : 'thMiniApps.store.sourceEnable')}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: controlsDisabled, busy: toggleBusy }}
                  disabled={controlsDisabled}
                  onPress={() => { void toggleSource(source); }}
                  style={({ pressed }) => [styles.textAction, pressed && !controlsDisabled && styles.pressed, controlsDisabled && styles.disabled]}
                  testID={`store-source-${source.id}-toggle`}
                >
                  {toggleBusy ? <ActivityIndicator color={colors.primary} size="small" /> : <Icon color={colors.primary} name={source.enabled ? 'pause-outline' : 'play-outline'} size={14} />}
                  <Text style={[styles.textActionLabel, { color: colors.primary }]}>{t(source.enabled ? 'thMiniApps.store.sourceDisable' : 'thMiniApps.store.sourceEnable')}</Text>
                </Pressable> : null}
                <Pressable
                  accessibilityLabel={t('thMiniApps.store.sourceRefresh')}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: controlsDisabled, busy: refreshBusy }}
                  disabled={controlsDisabled}
                  onPress={() => { void refreshSource(source); }}
                  style={({ pressed }) => [styles.textAction, pressed && !controlsDisabled && styles.pressed, controlsDisabled && styles.disabled]}
                  testID={`store-source-${source.id}-refresh`}
                >
                  {refreshBusy ? <ActivityIndicator color={colors.primary} size="small" /> : <Icon color={colors.primary} name="refresh-outline" size={14} />}
                  <Text style={[styles.textActionLabel, { color: colors.primary }]}>{t(refreshBusy ? 'thMiniApps.store.sourceRefreshing' : 'thMiniApps.store.sourceRefresh')}</Text>
                </Pressable>
                {source.kind !== 'official' ? <Pressable
                  accessibilityLabel={t('thMiniApps.store.sourceRemove')}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: controlsDisabled, busy: operation === `source:${source.id}:remove` }}
                  disabled={controlsDisabled}
                  onPress={() => removeSource(source)}
                  style={({ pressed }) => [styles.textAction, pressed && !controlsDisabled && styles.pressed, controlsDisabled && styles.disabled]}
                  testID={`store-source-${source.id}-remove`}
                >
                  <Icon color={colors.error} name="trash-outline" size={14} />
                  <Text style={[styles.textActionLabel, { color: colors.error }]}>{t('thMiniApps.store.sourceRemove')}</Text>
                </Pressable> : null}
              </View>
            </View>;
          })}
        </View>

        <View style={styles.section}>
          <View style={styles.sectionHeadingRow}>
            <Text accessibilityRole="header" style={[styles.sectionTitle, { color: colors.text }]}>{t('thMiniApps.store.candidatesTitle')}</Text>
            <Text style={[styles.countText, { color: colors.textMuted }]}>{t('thMiniApps.store.candidateCount', { count: filteredViews.length })}</Text>
          </View>
          <Text style={[styles.sectionDescription, { color: colors.textMuted }]}>{t('thMiniApps.store.candidatesDescription')}</Text>
          <View style={[styles.searchRow, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Icon color={colors.textMuted} name="search-outline" size={16} />
            <TextInput
              accessibilityLabel={t('thMiniApps.store.searchLabel')}
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={setSearchQuery}
              placeholder={t('thMiniApps.store.searchPlaceholder')}
              placeholderTextColor={colors.textMuted}
              style={[styles.searchInput, { color: colors.text }]}
              value={searchQuery}
            />
          </View>

          {filteredViews.length ? filteredViews.map((view) => <CandidateCard
            controlsDisabled={controlsDisabled}
            key={view.candidate.miniAppId}
            locale={locale}
            onInstall={() => openInstall(view)}
            t={t}
            view={view}
          />) : <View style={styles.emptyCandidates}>
            <Icon color={colors.textMuted} name="apps-outline" size={22} />
            <Text style={[styles.sectionDescription, { color: colors.textMuted }]}>{t(searchQuery.trim() ? 'thMiniApps.store.noMatches' : 'thMiniApps.store.noCandidates')}</Text>
          </View>}
        </View>
      </> : store.loading ? <View style={styles.state}>
        <ActivityIndicator color={colors.primary} />
        <Text style={[styles.stateText, { color: colors.textMuted }]}>{t('thMiniApps.store.loading')}</Text>
      </View> : <View style={[styles.state, styles.stateCard, { backgroundColor: colors.errorSoft }]}>
        <Icon color={colors.error} name="alert-circle-outline" size={20} />
        <Text accessibilityRole="alert" style={[styles.stateText, { color: colors.error }]}>{storeErrorMessage || t('thMiniApps.store.loadFailed')}</Text>
        <Pressable accessibilityRole="button" disabled={store.loading} onPress={refreshCatalog} style={({ pressed }) => [styles.toolbarButton, { borderColor: colors.border, backgroundColor: colors.surface }, pressed && styles.pressed]}>
          <Icon color={colors.primary} name="refresh-outline" size={16} />
          <Text style={[styles.toolbarButtonText, { color: colors.primary }]}>{t('common.retry')}</Text>
        </Pressable>
      </View>}
    </Screen>

    {installView?.selected ? <Modal animationType="fade" onRequestClose={closeInstall} transparent visible>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.modalOverlay}>
        <Pressable accessibilityLabel={t('common.cancel')} disabled={installPending} onPress={closeInstall} style={styles.modalBackdrop} />
        <View style={[styles.modalColumn, adaptive.contentStyle]}>
          <View accessibilityViewIsModal style={[styles.modalDialog, { backgroundColor: colors.surface }]} testID="th-mini-app-store-install-modal">
            <Text accessibilityRole="header" style={[styles.modalTitle, { color: colors.text }]}>{t(installView.state === 'update' ? 'thMiniApps.store.updateTitle' : 'thMiniApps.store.installTitle', { name: installView.name })}</Text>
            <Text style={[styles.modalDescription, { color: colors.textMuted }]}>{t(installView.state === 'update' ? 'thMiniApps.store.updateDescription' : 'thMiniApps.store.installDescription')}</Text>
            <View style={[styles.summary, { backgroundColor: colors.background, borderColor: colors.border }]}>
              <SummaryRow label={t('thMiniApps.store.targetInstance')} value={instance.name} />
              <SummaryRow label={t('thMiniApps.store.miniAppId')} mono value={installView.candidate.miniAppId} />
              <SummaryRow label={t('thMiniApps.store.versionLabel')} value={installView.selected.version} />
              <SummaryRow label={t('thMiniApps.store.packageSize')} value={formatThMiniAppStoreBytes(installView.selected.sizeBytes, locale)} />
              <SummaryRow label={t('thMiniApps.store.provenance')} value={thMiniAppStoreSourceSummary(installView.sources, t) || t('thMiniApps.store.sourceOfficial')} />
            </View>
            {installView.candidate.conflict ? <Text accessibilityRole="alert" style={[styles.errorText, { color: colors.error }]}>{t('thMiniApps.store.conflictBlocked')} · {installView.candidate.conflict.message}</Text> : null}
            {installRequiresOverwrite ? <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: overwriteConfirmed, disabled: installPending }}
              disabled={installPending}
              onPress={() => setOverwriteConfirmed((value) => !value)}
              style={[styles.overwriteRow, { backgroundColor: colors.notice, borderColor: colors.border }]}
              testID="store-overwrite-toggle"
            >
              <Icon color={colors.noticeText} name={overwriteConfirmed ? 'checkbox' : 'square-outline'} size={21} />
              <View style={styles.overwriteCopy}>
                <Text style={[styles.overwriteTitle, { color: colors.noticeText }]}>{t('thMiniApps.store.overwriteLocalChanges')}</Text>
                <Text style={[styles.overwriteDescription, { color: colors.noticeText }]}>{t('thMiniApps.store.localModificationWarning')}</Text>
              </View>
            </Pressable> : null}
            {installError ? <Text accessibilityLiveRegion="polite" style={[styles.errorText, { color: colors.error }]}>{installError}</Text> : null}
            <View style={styles.modalActions}>
              <Pressable accessibilityRole="button" disabled={installPending} onPress={closeInstall} style={({ pressed }) => [styles.modalAction, pressed && !installPending && styles.pressed]}>
                <Text style={[styles.modalActionText, { color: colors.textMuted }]}>{t('common.cancel')}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: !installCanConfirm, busy: installPending }}
                disabled={!installCanConfirm}
                onPress={() => { void confirmInstall(); }}
                style={({ pressed }) => [styles.modalAction, pressed && installCanConfirm && styles.pressed, !installCanConfirm && styles.disabled]}
                testID="store-install-confirm"
              >
                {installPending ? <ActivityIndicator color={colors.primary} size="small" /> : null}
                <Text style={[styles.modalActionText, { color: colors.primary }]}>{t(installPending
                  ? installView.state === 'update' ? 'thMiniApps.store.confirmingUpdate' : 'thMiniApps.store.confirmingInstall'
                  : installView.state === 'update' ? 'thMiniApps.store.confirmUpdate' : 'thMiniApps.store.confirmInstall')}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal> : null}
  </>;
}

type Translate = ReturnType<typeof useI18n>['t'];

function CandidateCard({ controlsDisabled, locale, onInstall, t, view }: {
  controlsDisabled: boolean;
  locale: string;
  onInstall(): void;
  t: Translate;
  view: ThMiniAppStoreCandidateView;
}) {
  const { colors } = useMobileTheme();
  const stateLabel = t(thMiniAppStoreCandidateStateKey(view.state));
  const stateTone = view.state === 'current'
    ? colors.sessionActive
    : view.state === 'conflict' || view.state === 'downgrade'
      ? colors.error
      : view.state === 'install' || view.state === 'update'
        ? colors.primary
        : colors.textMuted;
  return <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]} testID={`store-candidate-${view.candidate.miniAppId}`}>
    <View style={styles.cardHeader}>
      <View style={styles.candidateCopy}>
        <View style={styles.badgeRow}>
          <Text numberOfLines={1} style={[styles.cardTitle, styles.candidateName, { color: colors.text }]}>{view.name}</Text>
          <Badge label={t('thMiniApps.store.version', { version: view.versionLabel })} />
          {view.installed ? <Badge label={t('thMiniApps.store.installed')} /> : null}
          {view.installed?.storeOrigin?.locallyModified ? <Badge label={t('thMiniApps.store.localModified')} tone="warning" /> : null}
          {view.hasStaleSource ? <Badge label={t('thMiniApps.store.staleSource')} tone="warning" /> : null}
        </View>
        <Text style={[styles.cardDescription, { color: colors.textMuted }]}>{view.description || t('thMiniApps.store.noDescription')}</Text>
      </View>
      {thMiniAppStoreCandidateCanAct(view) ? <Pressable
        accessibilityLabel={`${stateLabel}: ${view.name}`}
        accessibilityRole="button"
        accessibilityState={{ disabled: controlsDisabled }}
        disabled={controlsDisabled}
        onPress={onInstall}
        style={({ pressed }) => [styles.primaryButton, { backgroundColor: colors.primarySoft }, pressed && !controlsDisabled && styles.pressed, controlsDisabled && styles.disabled]}
        testID={`store-candidate-${view.candidate.miniAppId}-action`}
      >
        <Icon color={colors.primary} name={view.state === 'update' ? 'refresh-outline' : 'download-outline'} size={15} />
        <Text style={[styles.primaryButtonText, { color: colors.primary }]}>{stateLabel}</Text>
      </Pressable> : <Text style={[styles.stateLabel, { color: stateTone }]}>{stateLabel}</Text>}
    </View>
    <View style={styles.metaWrap}>
      <Text selectable style={[styles.monoText, { color: colors.textMuted }]}>{view.candidate.miniAppId}</Text>
      {view.selected ? <Text style={[styles.metaText, { color: colors.textMuted }]}>{formatThMiniAppStoreBytes(view.selected.sizeBytes, locale)}</Text> : null}
      {view.installed?.storeOrigin ? <Text style={[styles.metaText, { color: colors.textMuted }]}>{t('thMiniApps.store.installedVersion', { version: view.installed.storeOrigin.version })}</Text> : null}
      {view.sources.length ? <Text style={[styles.metaText, { color: colors.textMuted }]}>{t('thMiniApps.store.sources', { sources: thMiniAppStoreSourceSummary(view.sources, t) })}</Text> : null}
    </View>
    {view.candidate.conflict ? <Text accessibilityRole="alert" style={[styles.errorText, { color: colors.error }]}>{t('thMiniApps.store.conflictBlocked')} · {view.candidate.conflict.message}</Text> : null}
  </View>;
}

function Badge({ label, tone = 'muted' }: { label: string; tone?: 'error' | 'muted' | 'success' | 'warning' }) {
  const { colors } = useMobileTheme();
  const foreground = tone === 'error'
    ? colors.error
    : tone === 'success'
      ? colors.sessionActive
      : tone === 'warning'
        ? colors.noticeText
        : colors.textMuted;
  const background = tone === 'error'
    ? colors.errorSoft
    : tone === 'success'
      ? colors.sessionActiveSoft
      : tone === 'warning'
        ? colors.notice
        : colors.surfaceInset;
  return <View style={[styles.badge, { backgroundColor: background }]}><Text style={[styles.badgeText, { color: foreground }]}>{label}</Text></View>;
}

function Notice({ error = false, text }: { error?: boolean; text: string }) {
  const { colors } = useMobileTheme();
  return <View style={[styles.notice, { backgroundColor: error ? colors.errorSoft : colors.notice }]}>
    <Icon color={error ? colors.error : colors.noticeText} name={error ? 'alert-circle-outline' : 'warning-outline'} size={18} />
    <Text style={[styles.noticeText, { color: error ? colors.error : colors.noticeText }]}>{text}</Text>
  </View>;
}

function SummaryRow({ label, mono = false, value }: { label: string; mono?: boolean; value: string }) {
  const { colors } = useMobileTheme();
  return <View style={styles.summaryRow}>
    <Text style={[styles.summaryLabel, { color: colors.textMuted }]}>{label}</Text>
    <Text numberOfLines={2} selectable style={[styles.summaryValue, mono && styles.monoText, { color: colors.text }]}>{value}</Text>
  </View>;
}

const styles = StyleSheet.create({
  emptyScreen: { flexGrow: 1, justifyContent: 'center' },
  heading: { gap: 3, paddingTop: 2 },
  title: { fontSize: 26, fontWeight: '600', letterSpacing: -0.3, lineHeight: 32 },
  description: { fontSize: 13, lineHeight: 19 },
  notice: { alignItems: 'flex-start', borderRadius: 12, flexDirection: 'row', gap: 9, padding: 12 },
  noticeText: { flex: 1, fontSize: 13, lineHeight: 18 },
  toolbar: { alignItems: 'center', flexDirection: 'row', gap: 10, justifyContent: 'space-between' },
  toolbarInstance: { flex: 1, fontSize: 13 },
  toolbarButton: { alignItems: 'center', borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 6, minHeight: 38, paddingHorizontal: 12 },
  toolbarButtonText: { fontSize: 13, fontWeight: '500' },
  section: { gap: 9 },
  sectionHeadingRow: { alignItems: 'center', flexDirection: 'row', gap: 8, justifyContent: 'space-between' },
  sectionTitle: { fontSize: 16, fontWeight: '600', lineHeight: 21 },
  sectionDescription: { fontSize: 12, lineHeight: 17 },
  countText: { fontSize: 12 },
  addRow: { alignItems: 'center', flexDirection: 'row', gap: 8 },
  input: { borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, flex: 1, fontSize: 14, minHeight: 42, paddingHorizontal: 11, paddingVertical: 8 },
  addButton: { alignItems: 'center', borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 5, minHeight: 42, paddingHorizontal: 12 },
  addButtonText: { fontSize: 14, fontWeight: '500' },
  card: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, gap: 9, padding: 12 },
  cardHeader: { alignItems: 'flex-start', flexDirection: 'row', gap: 10, justifyContent: 'space-between' },
  cardTitleRow: { alignItems: 'center', flexDirection: 'row', flexShrink: 1, gap: 7, minWidth: 0 },
  cardTitle: { fontSize: 15, fontWeight: '500', lineHeight: 20 },
  cardDescription: { fontSize: 12, lineHeight: 17 },
  candidateCopy: { flex: 1, gap: 4, minWidth: 0 },
  candidateName: { flexShrink: 1 },
  badgeRow: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  badge: { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
  badgeText: { fontSize: 12, fontWeight: '500', lineHeight: 16 },
  monoText: { fontFamily: 'monospace', fontSize: 12, lineHeight: 17 },
  metaWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  metaText: { fontSize: 12, lineHeight: 17 },
  errorText: { fontSize: 12, lineHeight: 17 },
  sourceActions: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginHorizontal: -6 },
  textAction: { alignItems: 'center', flexDirection: 'row', gap: 4, minHeight: 34, paddingHorizontal: 6 },
  textActionLabel: { fontSize: 12, fontWeight: '500' },
  searchRow: { alignItems: 'center', borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 8, minHeight: 42, paddingHorizontal: 11 },
  searchInput: { flex: 1, fontSize: 14, paddingVertical: 8 },
  emptyCandidates: { alignItems: 'center', gap: 8, justifyContent: 'center', minHeight: 96, paddingHorizontal: 16 },
  primaryButton: { alignItems: 'center', borderRadius: 9, flexDirection: 'row', gap: 5, minHeight: 34, paddingHorizontal: 10 },
  primaryButtonText: { fontSize: 13, fontWeight: '500' },
  stateLabel: { fontSize: 12, fontWeight: '500', paddingVertical: 6 },
  state: { alignItems: 'center', flexGrow: 1, gap: 10, justifyContent: 'center', padding: 20 },
  stateCard: { borderRadius: 12, flexGrow: 0, padding: 16 },
  stateText: { flexShrink: 1, fontSize: 13, lineHeight: 18, textAlign: 'center' },
  modalOverlay: { flex: 1 },
  modalBackdrop: { backgroundColor: 'rgba(0,0,0,0.35)', bottom: 0, left: 0, position: 'absolute', right: 0, top: 0 },
  modalColumn: { alignItems: 'center', flex: 1, justifyContent: 'center', padding: 20 },
  modalDialog: { borderRadius: 16, gap: 12, maxWidth: 460, padding: 18, width: '100%' },
  modalTitle: { fontSize: 18, fontWeight: '600', lineHeight: 24 },
  modalDescription: { fontSize: 13, lineHeight: 18 },
  summary: { borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, gap: 7, padding: 12 },
  summaryRow: { alignItems: 'flex-start', flexDirection: 'row', gap: 10, justifyContent: 'space-between' },
  summaryLabel: { fontSize: 12, lineHeight: 17 },
  summaryValue: { flexShrink: 1, fontSize: 13, lineHeight: 18, textAlign: 'right' },
  overwriteRow: { alignItems: 'flex-start', borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 9, padding: 11 },
  overwriteCopy: { flex: 1, gap: 2 },
  overwriteTitle: { fontSize: 14, fontWeight: '500', lineHeight: 19 },
  overwriteDescription: { fontSize: 12, lineHeight: 17 },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 4 },
  modalAction: { alignItems: 'center', flexDirection: 'row', gap: 5, justifyContent: 'center', minHeight: 40, paddingHorizontal: 12 },
  modalActionText: { fontSize: 15, fontWeight: '500' },
  disabled: { opacity: 0.45 },
  pressed: { opacity: 0.65 },
});
