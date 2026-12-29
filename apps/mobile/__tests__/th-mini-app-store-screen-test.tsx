import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { Alert } from 'react-native';
import type {
  ThMiniAppCatalogCandidate,
  ThMiniAppCatalogSnapshot,
  ThMiniAppCatalogSource,
} from '@task-handoff/protocol/th-mini-app-catalog';
import type { ThMiniAppRecord, ThMiniAppSnapshot } from '@task-handoff/protocol/th-mini-apps';
import { TH_MINI_APP_PROTOCOL_VERSION } from '@task-handoff/protocol/th-mini-apps';

import type { MobileControlPlaneDomain } from '../src/control-plane/use-mobile-control-plane-runtime';
import { ThMiniAppCatalogScreen } from '../src/th-mini-apps/ThMiniAppCatalogScreen';

const mockRuntime = jest.fn();
const mockDirectories = jest.fn();
const mockShowToast = jest.fn();

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ router: { push: (...args: unknown[]) => mockPush(...args) } }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'store-request-id' }));
jest.mock('../src/platform/build-variant', () => ({ isMobileFeatureEnabled: () => true }));
jest.mock('../src/components/MobileToast', () => ({ useMobileToast: () => ({ show: mockShowToast }) }));
jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => ({
  useMobileControlPlaneRuntime: () => mockRuntime(),
}));
jest.mock('../src/directories/use-directories', () => ({
  useActiveDirectories: () => mockDirectories(),
}));

const instance = {
  id: 'ins_1',
  nodeId: 'node_1',
  name: 'Workspace',
  capabilities: {
    thMiniApps: { protocolVersion: TH_MINI_APP_PROTOCOL_VERSION, renderers: ['web'] },
  },
};

const officialSource: ThMiniAppCatalogSource = {
  id: 'source_official',
  kind: 'official',
  url: 'https://official.example.test/catalog.json',
  enabled: true,
  status: 'ready',
};
const thirdPartySource: ThMiniAppCatalogSource = {
  id: 'source_third',
  kind: 'third-party',
  url: 'https://third.example.test/catalog.json',
  enabled: true,
  status: 'stale',
};

const notesCandidate: ThMiniAppCatalogCandidate = {
  miniAppId: 'th_mini_app_notes',
  versions: [{ version: '1.2.0', name: 'Notes', description: 'Take notes', sizeBytes: 2048, sourceIds: ['source_official'] }],
  selectedVersion: '1.2.0',
};
const freshCandidate: ThMiniAppCatalogCandidate = {
  miniAppId: 'th_mini_app_fresh',
  versions: [{ version: '1.0.5', name: 'Fresh', description: 'Fresh app', sizeBytes: 2048, sourceIds: ['source_official'] }],
  selectedVersion: '1.0.5',
};
const conflictCandidate: ThMiniAppCatalogCandidate = {
  miniAppId: 'th_mini_app_conflict',
  versions: [{ version: '1.0.0', name: 'Conflict', sizeBytes: 1024, sourceIds: ['source_official', 'source_third'] }],
  conflict: {
    code: 'same_version_mismatch',
    message: 'Entries disagree',
    version: '1.0.0',
    sourceIds: ['source_official', 'source_third'],
  },
};

function catalogSnapshot(
  candidates: ThMiniAppCatalogCandidate[] = [freshCandidate],
  sources: ThMiniAppCatalogSource[] = [officialSource, thirdPartySource],
): ThMiniAppCatalogSnapshot {
  return {
    catalogRevision: 5,
    generatedAt: '2026-12-19T00:00:00.000Z',
    defaultLanguage: 'en-US',
    sources,
    candidates,
  };
}

function installedApp(options: { locallyModified?: boolean; revision?: number; storeOrigin?: boolean; version?: string } = {}): ThMiniAppRecord {
  return {
    id: 'local_notes',
    instanceId: 'ins_1',
    name: 'Notes',
    revision: options.revision ?? 7,
    stateRevision: 1,
    retention: 'saved',
    status: 'active',
    frontend: {
      kind: 'frontend',
      digest: `sha256:${'a'.repeat(64)}`,
      sizeBytes: 10,
      fileCount: 1,
    },
    hasBackend: false,
    ...(options.storeOrigin === false ? {} : {
      storeOrigin: { miniAppId: 'th_mini_app_notes', version: options.version ?? '1.0.0', locallyModified: options.locallyModified ?? false },
    }),
    idleSinceAt: '2026-12-19T00:00:00.000Z',
    createdAt: '2026-12-19T00:00:00.000Z',
    updatedAt: '2026-12-19T00:00:00.000Z',
  };
}

function thMiniAppSnapshot(apps: ThMiniAppRecord[] = []): ThMiniAppSnapshot {
  return {
    instanceId: 'ins_1',
    revision: 1,
    apps,
    settings: { maxTemporaryApps: 20, temporaryIdleAfterMs: 30 * 24 * 60 * 60_000 },
    temporaryAppCount: apps.filter((app) => app.status === 'active').length,
  };
}

function mockVerifiedDomain(options: {
  apps?: ThMiniAppRecord[];
  snapshot?: ThMiniAppCatalogSnapshot;
  overrides?: Record<string, jest.Mock>;
} = {}) {
  const storeSnapshot = options.snapshot ?? catalogSnapshot();
  const storeCatalog = options.overrides?.storeCatalog ?? jest.fn().mockResolvedValue(storeSnapshot);
  const snapshot = options.overrides?.snapshot ?? jest.fn().mockResolvedValue(thMiniAppSnapshot(options.apps));
  const installFromStore = options.overrides?.installFromStore ?? jest.fn().mockResolvedValue({
    app: installedApp(),
    created: true,
    replayed: false,
  });
  const addStoreCatalogSource = options.overrides?.addStoreCatalogSource ?? jest.fn().mockResolvedValue({
    snapshot: catalogSnapshot(storeSnapshot.candidates, [...storeSnapshot.sources, {
      id: 'source_new',
      kind: 'third-party',
      url: 'https://new.example.test/catalog.json',
      enabled: true,
      status: 'ready',
    }]),
    changed: true,
  });
  const updateStoreCatalogSource = options.overrides?.updateStoreCatalogSource ?? jest.fn().mockResolvedValue({ snapshot: storeSnapshot, changed: true });
  const refreshStoreCatalogSource = options.overrides?.refreshStoreCatalogSource ?? jest.fn().mockResolvedValue({ snapshot: storeSnapshot, changed: true });
  const removeStoreCatalogSource = options.overrides?.removeStoreCatalogSource ?? jest.fn().mockResolvedValue({ snapshot: catalogSnapshot(storeSnapshot.candidates, [officialSource]), changed: true });
  const register = jest.fn((domain: MobileControlPlaneDomain) => {
    void domain.start(new AbortController().signal);
    return () => undefined;
  });
  mockRuntime.mockReturnValue({
    api: { thMiniApps: {
      frontendFile: options.overrides?.frontendFile,
      lifecycle: options.overrides?.lifecycle,
      addStoreCatalogSource,
      installFromStore,
      refreshStoreCatalogSource,
      removeStoreCatalogSource,
      snapshot,
      storeCatalog,
      updateStoreCatalogSource,
    } },
    coordinator: { register },
    controlPlaneId: 'cp_1',
  });
  mockDirectories.mockReturnValue({ controlPlaneId: 'cp_1', state: { instances: [instance], nodes: [] } });
  return {
    addStoreCatalogSource,
    installFromStore,
    refreshStoreCatalogSource,
    removeStoreCatalogSource,
    snapshot,
    storeCatalog,
    updateStoreCatalogSource,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function renderStore() {
  const screen = await render(<ThMiniAppCatalogScreen instanceId="ins_1" />);
  await fireEvent.press(screen.getByTestId('mini-store'));
  return screen;
}

test('the library loads only the declared frontend icon at the current revision', async () => {
  const app = { ...installedApp(), icon: 'frontend/assets/icon.png' };
  const frontendFile = jest.fn().mockResolvedValue({ contentType: 'image/png', body: new Uint8Array([2]) });
  mockVerifiedDomain({ apps: [app, { ...installedApp(), id: 'no-icon' }], overrides: { frontendFile } });
  const screen = await render(<ThMiniAppCatalogScreen instanceId="ins_1" />);
  const icon = await screen.findByTestId('mini-icon-local_notes');
  expect(frontendFile).toHaveBeenCalledTimes(1);
  expect(frontendFile).toHaveBeenCalledWith(app.instanceId, app.id, 'assets/icon.png', {
    revision: app.revision, digest: app.frontend.digest,
  }, expect.anything());
  expect(icon.props.source.uri).toBe('data:image/png;base64,Ag==');
  await fireEvent(icon, 'error');
  expect(screen.queryByTestId('mini-icon-local_notes')).toBeNull();
});

test('optional store media disappears independently on load errors', async () => {
  const iconUrl = 'https://images.example.test/icon.png';
  const imageUrl = 'https://images.example.test/preview.webp';
  const candidate = { ...freshCandidate, versions: [{ ...freshCandidate.versions[0], iconUrl, imageUrl }] };
  mockVerifiedDomain({ snapshot: catalogSnapshot([candidate, notesCandidate]) });
  const screen = await renderStore();
  const icon = await screen.findByTestId('store-icon-th_mini_app_fresh');
  expect(icon.props.source.uri).toBe(iconUrl);
  expect(screen.queryByTestId('store-preview-th_mini_app_notes')).toBeNull();
  expect(screen.queryByTestId('store-icon-th_mini_app_notes')).toBeNull();
  await fireEvent(icon, 'error');
  expect(screen.queryByTestId('store-icon-th_mini_app_fresh')).toBeNull();
  const preview = screen.getByTestId('store-preview-th_mini_app_fresh');
  expect(preview.props.source.uri).toBe(imageUrl);
  await fireEvent(preview, 'error');
  expect(screen.queryByTestId('store-preview-th_mini_app_fresh')).toBeNull();
});

test('the library searches both sections, opens a standalone app and moves a saved draft after refresh', async () => {
  const draft: ThMiniAppRecord = { ...installedApp({ storeOrigin: false }), id: 'draft', name: 'Draft', retention: 'temporary', hasProject: true };
  const apps = [installedApp(), { ...draft, id: 'archived', status: 'archived' as const }, { ...draft, id: 'widget', supportsTab: false }];
  const snapshot = jest.fn().mockResolvedValueOnce(thMiniAppSnapshot([...apps, draft]))
    .mockResolvedValue(thMiniAppSnapshot([...apps, { ...draft, retention: 'saved' }]));
  const lifecycle = jest.fn().mockResolvedValue({});
  const api = mockVerifiedDomain({ overrides: { snapshot, lifecycle } });
  const screen = await render(<ThMiniAppCatalogScreen instanceId="ins_1" />);
  expect(within(await screen.findByTestId('mini-section-saved')).getByText('Notes')).toBeTruthy();
  expect(within(screen.getByTestId('mini-section-temporary')).getByText('Draft')).toBeTruthy();
  expect(api.storeCatalog).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Notes'));
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/th-mini-apps/[instanceId]/[appId]', params: { instanceId: 'ins_1', appId: 'local_notes' } });
  const search = screen.getByLabelText('Search apps');
  await fireEvent.changeText(search, 'DRA');
  expect(screen.queryByTestId('mini-section-saved')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Save: Draft'));
  expect(lifecycle).toHaveBeenCalledWith('ins_1', 'draft', { action: 'save', expectedRevision: draft.revision });
  await waitFor(() => expect(screen.queryByTestId('mini-section-temporary')).toBeNull());
  expect(within(screen.getByTestId('mini-section-saved')).getByText('Draft')).toBeTruthy();
  expect(screen.queryByText('Notes')).toBeNull();
});

test('locks the official source while adding, toggling, refreshing, and removing third-party sources', async () => {
  const api = mockVerifiedDomain();
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const screen = await renderStore();
  expect(screen.queryByTestId('store-source-source_official')).toBeNull();
  await fireEvent.press(screen.getByText('Catalog sources'));
  await waitFor(() => expect(screen.getByTestId('store-source-source_official')).toBeTruthy());

  expect(screen.getByTestId('store-source-source_official-refresh')).toBeTruthy();
  expect(screen.queryByTestId('store-source-source_official-toggle')).toBeNull();
  expect(screen.queryByTestId('store-source-source_official-remove')).toBeNull();
  expect(screen.getByTestId('store-source-source_third-toggle')).toBeTruthy();
  expect(screen.getByTestId('store-source-source_third-remove')).toBeTruthy();
  expect(screen.getByText(/trust its publisher/i)).toBeTruthy();

  await fireEvent.changeText(screen.getByLabelText('Catalog URL'), 'https://new.example.test/catalog.json');
  await fireEvent.press(screen.getByLabelText('Add'));
  await waitFor(() => expect(api.addStoreCatalogSource).toHaveBeenCalledWith({ url: 'https://new.example.test/catalog.json' }));
  await waitFor(() => expect(screen.getByTestId('store-source-source_new')).toBeTruthy());

  await fireEvent.press(screen.getByTestId('store-source-source_third-toggle'));
  await waitFor(() => expect(api.updateStoreCatalogSource).toHaveBeenCalledWith('source_third', { enabled: false }));

  await fireEvent.press(screen.getByTestId('store-source-source_third-refresh'));
  await waitFor(() => expect(api.refreshStoreCatalogSource).toHaveBeenCalledWith('source_third'));

  await fireEvent.press(screen.getByTestId('store-source-source_third-remove'));
  expect(Alert.alert).toHaveBeenCalled();
  const buttons = jest.mocked(Alert.alert).mock.calls.at(-1)![2]!;
  const destructive = buttons.find((button) => button.style === 'destructive');
  expect(destructive).toBeTruthy();
  await act(async () => { destructive!.onPress?.(); });
  await waitFor(() => expect(api.removeStoreCatalogSource).toHaveBeenCalledWith('source_third'));
  await screen.unmount();
});

test('surfaces stale sources, blocks conflicts, and never offers a package URL input', async () => {
  mockVerifiedDomain({ snapshot: catalogSnapshot([freshCandidate, conflictCandidate]) });
  const screen = await renderStore();
  await waitFor(() => expect(screen.getByTestId('store-candidate-th_mini_app_conflict')).toBeTruthy());

  expect(screen.getByText(/catalog source needs attention/i)).toBeTruthy();
  expect(screen.getByText(/blocked by a catalog conflict/i)).toBeTruthy();
  expect(screen.getByText(/Entries disagree/)).toBeTruthy();
  expect(screen.queryByTestId('store-candidate-th_mini_app_conflict-action')).toBeNull();
  await fireEvent.press(screen.getByText('Catalog sources'));
  expect(screen.getByLabelText('Catalog URL')).toBeTruthy();
  expect(screen.queryByPlaceholderText(/package/i)).toBeNull();
  expect(screen.queryByLabelText(/package url/i)).toBeNull();
  await screen.unmount();
});

test('installs a new App with only the catalog identity and client request id', async () => {
  const api = mockVerifiedDomain({ snapshot: catalogSnapshot([freshCandidate]), apps: [] });
  const screen = await renderStore();
  await waitFor(() => expect(screen.getByTestId('store-candidate-th_mini_app_fresh-action')).toBeTruthy());

  await fireEvent.press(screen.getByTestId('store-candidate-th_mini_app_fresh-action'));
  const modal = within(screen.getByTestId('th-mini-app-store-install-modal'));
  expect(modal.getByText('Install Fresh')).toBeTruthy();
  expect(modal.getByText('Workspace')).toBeTruthy();
  expect(modal.getByText('1.0.5')).toBeTruthy();
  expect(modal.getByText('2 KiB')).toBeTruthy();
  expect(modal.getByText('Official catalog')).toBeTruthy();

  await fireEvent.press(screen.getByTestId('store-install-confirm'));
  await waitFor(() => expect(api.installFromStore).toHaveBeenCalledWith('ins_1', {
    miniAppId: 'th_mini_app_fresh',
    clientRequestId: 'store-request-id',
    overwriteLocalChanges: false,
  }));
  const payload = api.installFromStore.mock.calls[0]![1] as Record<string, unknown>;
  expect(Object.keys(payload).sort()).toEqual(['clientRequestId', 'miniAppId', 'overwriteLocalChanges']);
  expect(payload).not.toHaveProperty('packageUrl');
  await waitFor(() => expect(api.snapshot).toHaveBeenCalledTimes(2));
  expect(mockShowToast).toHaveBeenCalledWith({ title: 'Fresh installed', tone: 'success' });
  expect(screen.queryByTestId('th-mini-app-store-install-modal')).toBeNull();
  await screen.unmount();
});

test('updates an installed App with expectedRevision and requires explicit overwrite confirmation', async () => {
  const api = mockVerifiedDomain({
    apps: [installedApp({ locallyModified: true, revision: 7 })],
    snapshot: catalogSnapshot([notesCandidate]),
  });
  api.installFromStore.mockResolvedValue({ app: installedApp({ revision: 8 }), created: false, replayed: false });
  const screen = await renderStore();
  await waitFor(() => expect(screen.getByTestId('store-candidate-th_mini_app_notes-action')).toBeTruthy());

  await fireEvent.press(screen.getByTestId('store-candidate-th_mini_app_notes-action'));
  expect(screen.getByText('Update Notes')).toBeTruthy();
  expect(screen.getByTestId('store-overwrite-toggle')).toBeTruthy();
  const confirm = screen.getByTestId('store-install-confirm');
  expect(confirm.props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(confirm);
  expect(api.installFromStore).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByTestId('store-overwrite-toggle'));
  expect(screen.getByTestId('store-install-confirm').props.accessibilityState.disabled).toBe(false);
  await fireEvent.press(screen.getByTestId('store-install-confirm'));
  await waitFor(() => expect(api.installFromStore).toHaveBeenCalledWith('ins_1', {
    miniAppId: 'th_mini_app_notes',
    clientRequestId: 'store-request-id',
    expectedRevision: 7,
    overwriteLocalChanges: true,
  }));
  await waitFor(() => expect(mockShowToast).toHaveBeenCalledWith({ title: 'Notes updated', tone: 'success' }));
  await screen.unmount();
});

test('asks for overwrite confirmation after TH_MINI_APP_STORE_LOCAL_MODIFICATIONS', async () => {
  const api = mockVerifiedDomain({
    apps: [installedApp({ locallyModified: false, revision: 4 })],
    snapshot: catalogSnapshot([notesCandidate]),
  });
  api.installFromStore
    .mockRejectedValueOnce(Object.assign(new Error('Local modifications detected.'), { code: 'TH_MINI_APP_STORE_LOCAL_MODIFICATIONS' }))
    .mockResolvedValueOnce({ app: installedApp({ revision: 5 }), created: false, replayed: false });
  const screen = await renderStore();
  await waitFor(() => expect(screen.getByTestId('store-candidate-th_mini_app_notes-action')).toBeTruthy());

  await fireEvent.press(screen.getByTestId('store-candidate-th_mini_app_notes-action'));
  expect(screen.queryByTestId('store-overwrite-toggle')).toBeNull();
  await fireEvent.press(screen.getByTestId('store-install-confirm'));
  await waitFor(() => expect(screen.getByText(/has local modifications\. Confirm that you want to overwrite/i)).toBeTruthy());
  expect(screen.getByTestId('store-overwrite-toggle')).toBeTruthy();
  expect(screen.getByTestId('store-install-confirm').props.accessibilityState.disabled).toBe(true);

  await fireEvent.press(screen.getByTestId('store-overwrite-toggle'));
  await fireEvent.press(screen.getByTestId('store-install-confirm'));
  await waitFor(() => expect(api.installFromStore).toHaveBeenCalledTimes(2));
  expect(api.installFromStore.mock.calls[1]![1]).toEqual({
    miniAppId: 'th_mini_app_notes',
    clientRequestId: 'store-request-id',
    expectedRevision: 4,
    overwriteLocalChanges: true,
  });
  await screen.unmount();
});

test('offers a fresh install instead of adopting a local App without storeOrigin', async () => {
  const api = mockVerifiedDomain({
    apps: [installedApp({ storeOrigin: false })],
    snapshot: catalogSnapshot([notesCandidate]),
  });
  const screen = await renderStore();
  await waitFor(() => expect(screen.getByTestId('store-candidate-th_mini_app_notes-action')).toBeTruthy());
  expect(screen.getByLabelText('Install: Notes')).toBeTruthy();

  await fireEvent.press(screen.getByTestId('store-candidate-th_mini_app_notes-action'));
  await fireEvent.press(screen.getByTestId('store-install-confirm'));
  await waitFor(() => expect(api.installFromStore).toHaveBeenCalledWith('ins_1', {
    miniAppId: 'th_mini_app_notes',
    clientRequestId: 'store-request-id',
    overwriteLocalChanges: false,
  }));
  await screen.unmount();
});
