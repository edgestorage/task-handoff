import type {
  ThMiniAppCatalogCandidate,
  ThMiniAppCatalogSnapshot,
  ThMiniAppCatalogSource,
} from '@task-handoff/protocol/th-mini-app-catalog';
import type { ThMiniAppRecord } from '@task-handoff/protocol/th-mini-apps';

import {
  filterThMiniAppStoreCandidateViews,
  formatThMiniAppStoreBytes,
  thMiniAppStoreCandidateStateKey,
  thMiniAppStoreCandidateViews,
  thMiniAppStoreInstallCanConfirm,
  thMiniAppStoreInstallPayload,
  thMiniAppStoreInstallRequiresOverwrite,
  thMiniAppStoreOrderedSources,
  thMiniAppStoreSourceSummary,
  thMiniAppStoreStaleSourceCount,
} from '../src/th-mini-apps/store-model';

const official: ThMiniAppCatalogSource = {
  id: 'source_official',
  kind: 'official',
  url: 'https://official.example.test/catalog.json',
  enabled: true,
  status: 'ready',
};
const thirdParty: ThMiniAppCatalogSource = {
  id: 'source_third',
  kind: 'third-party',
  url: 'https://third.example.test/catalog.json',
  enabled: true,
  status: 'stale',
};

function candidate(miniAppId: string, version: string, name = miniAppId): ThMiniAppCatalogCandidate {
  return {
    miniAppId,
    versions: [{ version, name, description: `${name} description`, sizeBytes: 2048, sourceIds: ['source_official'] }],
    selectedVersion: version,
  };
}

function snapshot(candidates: ThMiniAppCatalogCandidate[]): ThMiniAppCatalogSnapshot {
  return {
    catalogRevision: 4,
    generatedAt: '2026-12-19T00:00:00.000Z',
    defaultLanguage: 'en-US',
    sources: [thirdParty, official],
    candidates,
  };
}

function installed(miniAppId: string, version: string, options: { locallyModified?: boolean; revision?: number; status?: ThMiniAppRecord['status'] } = {}): ThMiniAppRecord {
  return {
    id: `local_${miniAppId}`,
    instanceId: 'ins_1',
    name: miniAppId,
    revision: options.revision ?? 2,
    stateRevision: 1,
    retention: 'saved',
    status: options.status ?? 'active',
    frontend: {
      kind: 'frontend',
      digest: `sha256:${'a'.repeat(64)}`,
      sizeBytes: 10,
      fileCount: 1,
    },
    hasBackend: false,
    storeOrigin: { miniAppId, version, locallyModified: options.locallyModified ?? false },
    idleSinceAt: '2026-12-19T00:00:00.000Z',
    createdAt: '2026-12-19T00:00:00.000Z',
    updatedAt: '2026-12-19T00:00:00.000Z',
  };
}

test('builds candidate views with install, update, local modification, downgrade, conflict, archived, and unavailable states', () => {
  const views = thMiniAppStoreCandidateViews(snapshot([
    candidate('th_mini_app_fresh', '1.0.0', 'Fresh'),
    candidate('th_mini_app_update', '1.2.0', 'Updatable'),
    candidate('th_mini_app_current', '1.0.0', 'Current'),
    candidate('th_mini_app_modified', '1.0.0', 'Modified'),
    candidate('th_mini_app_downgrade', '1.0.0', 'Downgrade'),
    candidate('th_mini_app_archived', '1.0.0', 'Archived'),
    { miniAppId: 'th_mini_app_conflict', versions: [{ version: '1.0.0', name: 'Conflict', sizeBytes: 10, sourceIds: ['source_official', 'source_third'] }], conflict: { code: 'same_version_mismatch', message: 'Entries disagree', version: '1.0.0', sourceIds: ['source_official', 'source_third'] } },
    { miniAppId: 'th_mini_app_unavailable', versions: [{ version: '1.0.0', name: 'Unavailable', sizeBytes: 10, sourceIds: ['source_official'] }] },
  ]), [
    installed('th_mini_app_update', '1.0.0'),
    installed('th_mini_app_current', '1.0.0'),
    installed('th_mini_app_modified', '1.0.0', { locallyModified: true }),
    installed('th_mini_app_downgrade', '2.0.0'),
    installed('th_mini_app_archived', '1.0.0', { status: 'archived' }),
  ], 'en-US');

  expect(Object.fromEntries(views.map((view) => [view.candidate.miniAppId, view.state]))).toEqual({
    th_mini_app_fresh: 'install',
    th_mini_app_update: 'update',
    th_mini_app_current: 'current',
    th_mini_app_modified: 'update',
    th_mini_app_downgrade: 'downgrade',
    th_mini_app_archived: 'archived',
    th_mini_app_conflict: 'conflict',
    th_mini_app_unavailable: 'unavailable',
  });
  expect(views.find((view) => view.candidate.miniAppId === 'th_mini_app_update')?.versionLabel).toBe('1.2.0');
  expect(views.find((view) => view.candidate.miniAppId === 'th_mini_app_conflict')?.hasStaleSource).toBe(true);
  expect(thMiniAppStoreCandidateStateKey('downgrade')).toBe('thMiniApps.store.state.downgrade');
});

test('never adopts a local App without storeOrigin', () => {
  const localOnly: ThMiniAppRecord = { ...installed('other_app', '1.0.0'), id: 'local_app', storeOrigin: undefined };
  const views = thMiniAppStoreCandidateViews(snapshot([candidate('th_mini_app_fresh', '1.0.0')]), [localOnly], 'en-US');
  expect(views[0]?.state).toBe('install');
});

test('filters candidates by localized label, id, version, and source URL', () => {
  const views = thMiniAppStoreCandidateViews(snapshot([
    candidate('th_mini_app_notes', '1.2.0', 'Notes'),
    { miniAppId: 'th_mini_app_timer', versions: [{ version: '2.0.0', name: 'Timer', description: 'Timer description', sizeBytes: 2048, sourceIds: ['source_third'] }], selectedVersion: '2.0.0' },
  ]), [installed('th_mini_app_notes', '1.0.0')], 'en-US');
  expect(filterThMiniAppStoreCandidateViews(views, ' timer ', 'en-US').map((view) => view.candidate.miniAppId)).toEqual(['th_mini_app_timer']);
  expect(filterThMiniAppStoreCandidateViews(views, 'th_mini_app_notes', 'en-US')).toHaveLength(1);
  expect(filterThMiniAppStoreCandidateViews(views, '2.0.0', 'en-US').map((view) => view.candidate.miniAppId)).toEqual(['th_mini_app_timer']);
  expect(filterThMiniAppStoreCandidateViews(views, 'third.example', 'en-US').map((view) => view.candidate.miniAppId)).toEqual(['th_mini_app_timer']);
  expect(filterThMiniAppStoreCandidateViews(views, 'missing', 'en-US')).toHaveLength(0);
});

test('orders official sources first and summarizes source provenance', () => {
  const ordered = thMiniAppStoreOrderedSources(snapshot([]));
  expect(ordered.map((source) => source.id)).toEqual(['source_official', 'source_third']);
  expect(thMiniAppStoreStaleSourceCount(snapshot([]))).toBe(1);
  expect(thMiniAppStoreSourceSummary([official, thirdParty], (key) => key)).toBe('thMiniApps.store.sourceOfficial · https://third.example.test/catalog.json');
});

test('builds an install payload from catalog identity only and never accepts package URLs', () => {
  const views = thMiniAppStoreCandidateViews(snapshot([candidate('th_mini_app_notes', '1.2.0')]), [installed('th_mini_app_notes', '1.0.0', { revision: 7 })], 'en-US');
  const payload = thMiniAppStoreInstallPayload(views[0]!, 'request-1', false);
  expect(payload).toEqual({
    miniAppId: 'th_mini_app_notes',
    clientRequestId: 'request-1',
    overwriteLocalChanges: false,
    expectedRevision: 7,
  });
  expect(Object.keys(payload).sort()).toEqual(['clientRequestId', 'expectedRevision', 'miniAppId', 'overwriteLocalChanges']);
  expect(payload).not.toHaveProperty('packageUrl');
  expect(payload).not.toHaveProperty('url');

  const fresh = thMiniAppStoreCandidateViews(snapshot([candidate('th_mini_app_notes', '1.2.0')]), [], 'en-US');
  expect(thMiniAppStoreInstallPayload(fresh[0]!, 'request-2', false)).toEqual({
    miniAppId: 'th_mini_app_notes',
    clientRequestId: 'request-2',
    overwriteLocalChanges: false,
  });
});

test('requires explicit overwrite confirmation before a local-modification update can be confirmed', () => {
  const views = thMiniAppStoreCandidateViews(snapshot([candidate('th_mini_app_notes', '1.2.0')]), [installed('th_mini_app_notes', '1.0.0', { locallyModified: true })], 'en-US');
  const view = views[0]!;
  expect(thMiniAppStoreInstallRequiresOverwrite(view, false)).toBe(true);
  expect(thMiniAppStoreInstallRequiresOverwrite(view, true)).toBe(true);
  expect(thMiniAppStoreInstallCanConfirm({ view, pending: false, requiresOverwrite: true, overwriteConfirmed: false })).toBe(false);
  expect(thMiniAppStoreInstallCanConfirm({ view, pending: false, requiresOverwrite: true, overwriteConfirmed: true })).toBe(true);
  expect(thMiniAppStoreInstallCanConfirm({ view, pending: true, requiresOverwrite: true, overwriteConfirmed: true })).toBe(false);
});

test('formats package sizes using the selected locale', () => {
  expect(formatThMiniAppStoreBytes(2048, 'en-US')).toBe('2 KiB');
  expect(formatThMiniAppStoreBytes(512, 'en-US')).toBe('512 B');
});
