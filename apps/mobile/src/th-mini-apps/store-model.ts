import type {
  ThMiniAppCatalogCandidate,
  ThMiniAppCatalogSource,
  ThMiniAppCatalogSourceStatus,
  ThMiniAppCatalogSnapshot,
  ThMiniAppStoreInstallInput,
} from '@task-handoff/protocol/th-mini-app-catalog';
import {
  canActOnThMiniAppStoreCandidate,
  findInstalledStoreApp,
  selectedThMiniAppStoreVersion,
  thMiniAppStoreCandidateLabel,
  thMiniAppStoreCandidateSources,
  thMiniAppStoreCandidateState,
  type ThMiniAppStoreCandidateState,
} from '@task-handoff/protocol/th-mini-app-catalog';
import type { ThMiniAppRecord } from '@task-handoff/protocol/th-mini-apps';

import type { MessageKey } from '../i18n/messages';

export type ThMiniAppStoreCandidateView = {
  candidate: ThMiniAppCatalogCandidate;
  description?: string;
  hasStaleSource: boolean;
  installed?: ThMiniAppRecord;
  name: string;
  selected?: ReturnType<typeof selectedThMiniAppStoreVersion>;
  sources: ThMiniAppCatalogSource[];
  state: ThMiniAppStoreCandidateState;
  versionLabel: string;
};

export function thMiniAppStoreCandidateViews(
  snapshot: ThMiniAppCatalogSnapshot | undefined,
  installedApps: readonly ThMiniAppRecord[],
  locale: string | undefined,
): ThMiniAppStoreCandidateView[] {
  if (!snapshot) return [];
  return snapshot.candidates.map((candidate) => {
    const selected = selectedThMiniAppStoreVersion(candidate);
    const installed = findInstalledStoreApp(installedApps, candidate.miniAppId);
    const label = thMiniAppStoreCandidateLabel(candidate, locale);
    const sources = thMiniAppStoreCandidateSources(candidate, snapshot.sources);
    return {
      candidate,
      description: label.description,
      hasStaleSource: sources.some((source) => source.status === 'stale' || source.status === 'error'),
      installed,
      name: label.name,
      selected,
      sources,
      state: thMiniAppStoreCandidateState(candidate, installed),
      versionLabel: selected?.version || candidate.conflict?.version || candidate.versions[0]?.version || '',
    };
  });
}

export function filterThMiniAppStoreCandidateViews(
  views: readonly ThMiniAppStoreCandidateView[],
  query: string,
  locale: string | undefined,
) {
  const normalized = query.trim();
  if (!normalized) return [...views];
  return views.filter((view) => [
    view.name,
    view.description,
    view.candidate.miniAppId,
    view.selected?.version || '',
    view.installed?.storeOrigin?.version || '',
    ...view.sources.map((source) => source.url),
  ].some((value) => value && value.toLocaleLowerCase(locale).includes(normalized.toLocaleLowerCase(locale))));
}

export function thMiniAppStoreOrderedSources(snapshot: ThMiniAppCatalogSnapshot | undefined) {
  return [...(snapshot?.sources || [])].sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === 'official' ? -1 : 1;
    return left.url.localeCompare(right.url);
  });
}

export function thMiniAppStoreStaleSourceCount(snapshot: ThMiniAppCatalogSnapshot | undefined) {
  return (snapshot?.sources || []).filter((source) => source.status === 'stale').length;
}

export function thMiniAppStoreSourceSummary(
  sources: readonly ThMiniAppCatalogSource[],
  t: (key: MessageKey, params?: Readonly<Record<string, string | number>>) => string,
) {
  return sources
    .map((source) => source.kind === 'official' ? t('thMiniApps.store.sourceOfficial') : source.url)
    .join(' · ');
}

export function thMiniAppStoreCandidateStateKey(state: ThMiniAppStoreCandidateState): MessageKey {
  switch (state) {
    case 'install': return 'thMiniApps.store.state.install';
    case 'update': return 'thMiniApps.store.state.update';
    case 'current': return 'thMiniApps.store.state.current';
    case 'conflict': return 'thMiniApps.store.state.conflict';
    case 'downgrade': return 'thMiniApps.store.state.downgrade';
    case 'archived': return 'thMiniApps.store.state.archived';
    case 'unavailable': return 'thMiniApps.store.state.unavailable';
  }
}

export function thMiniAppStoreSourceStatusKey(status: ThMiniAppCatalogSourceStatus): MessageKey {
  switch (status) {
    case 'ready': return 'thMiniApps.store.sourceStatus.ready';
    case 'stale': return 'thMiniApps.store.sourceStatus.stale';
    case 'error': return 'thMiniApps.store.sourceStatus.error';
    case 'pending': return 'thMiniApps.store.sourceStatus.pending';
  }
}

export function formatThMiniAppStoreBytes(value: number, locale: string) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let amount = Math.max(0, value);
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit += 1;
  }
  const formatted = new Intl.NumberFormat(locale, {
    maximumFractionDigits: amount >= 10 || unit === 0 ? 0 : 1,
  }).format(amount);
  return `${formatted} ${units[unit]}`;
}

export function thMiniAppStoreCandidateCanAct(view: Pick<ThMiniAppStoreCandidateView, 'state'>) {
  return canActOnThMiniAppStoreCandidate(view.state);
}

export function thMiniAppStoreInstallRequiresOverwrite(
  view: Pick<ThMiniAppStoreCandidateView, 'installed'> | undefined,
  forceOverwriteRequired: boolean,
) {
  return forceOverwriteRequired || Boolean(view?.installed?.storeOrigin?.locallyModified);
}

export function thMiniAppStoreInstallCanConfirm(input: {
  view: Pick<ThMiniAppStoreCandidateView, 'state'> | undefined;
  pending: boolean;
  requiresOverwrite: boolean;
  overwriteConfirmed: boolean;
}) {
  return Boolean(
    input.view
    && canActOnThMiniAppStoreCandidate(input.view.state)
    && !input.pending
    && (!input.requiresOverwrite || input.overwriteConfirmed),
  );
}

/** Only the resolved catalog entry identity is sent; clients never supply package URLs. */
export function thMiniAppStoreInstallPayload(
  view: Pick<ThMiniAppStoreCandidateView, 'candidate' | 'installed'>,
  clientRequestId: string,
  overwriteLocalChanges: boolean,
): Omit<ThMiniAppStoreInstallInput, 'instanceId'> {
  return {
    miniAppId: view.candidate.miniAppId,
    clientRequestId,
    overwriteLocalChanges,
    ...(view.installed?.storeOrigin ? { expectedRevision: view.installed.revision } : {}),
  };
}
