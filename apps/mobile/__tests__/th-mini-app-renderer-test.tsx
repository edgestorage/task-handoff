import { fireEvent, render, waitFor } from '@testing-library/react-native';
import type { ThMiniAppRecord } from '@task-handoff/protocol/th-mini-apps';

import { ThMiniAppRenderer } from '../src/th-mini-apps/ThMiniAppRenderer';
import {
  createThMiniAppHostDocument,
  materializeThMiniAppFrontend,
  thMiniAppNavigationAllowed,
  readThMiniAppEntry,
} from '../src/th-mini-apps/frontend-package';

const mockRuntime = jest.fn();
const mockTranslate = jest.fn((key: string) => key);

jest.mock('expo-crypto', () => ({ randomUUID: () => 'mock-uuid' }));
jest.mock('expo-router/react-navigation', () => ({ useIsFocused: () => true }));
jest.mock('react-native-webview', () => ({ WebView: 'WebView' }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }));
jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => ({
  useMobileControlPlaneRuntime: () => mockRuntime(),
}));
jest.mock('../src/components/theme', () => ({
  useMobileTheme: () => ({ colors: { background: '#fff', border: '#ddd', error: '#f00', primary: '#0a0', text: '#111', textMuted: '#666' } }),
}));
jest.mock('../src/i18n', () => ({ useI18n: () => ({ t: mockTranslate }) }));
jest.mock('../src/th-mini-apps/frontend-package', () => ({
  createThMiniAppHostDocument: jest.fn((html: string, script: string) => `host:${html}:${script}`),
  materializeThMiniAppFrontend: jest.fn(),
  thMiniAppNavigationAllowed: jest.fn((url: string) => url.startsWith('file:///cache/task-handoff-th-mini-apps/')),
  readThMiniAppEntry: jest.fn(),
}));

const app: ThMiniAppRecord = {
  id: 'th_mini_app_1',
  instanceId: 'ins_1',
  name: 'Counter',
  revision: 3,
  stateRevision: 4,
  retention: 'temporary',
  status: 'active',
  hasBackend: false,
  frontend: {
    kind: 'frontend',
    digest: `sha256:${'a'.repeat(64)}`,
    sizeBytes: 10,
    fileCount: 1,
  },
  idleSinceAt: '2026-11-26T00:00:00.000Z',
  createdAt: '2026-11-26T00:00:00.000Z',
  updatedAt: '2026-11-26T00:00:00.000Z',
};

function api() {
  return {
    acquireOpening: jest.fn().mockResolvedValue({ leaseId: 'lease-1', app }),
    closeBridgeSession: jest.fn().mockResolvedValue({ closed: true }),
    createBridgeSession: jest.fn().mockRejectedValue(new Error('Bridge unavailable')),
    releaseOpening: jest.fn().mockResolvedValue({ released: true }),
    renewOpening: jest.fn().mockResolvedValue({ leaseId: 'lease-1' }),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(createThMiniAppHostDocument).mockImplementation((html, script) => `host:${html}:${script}`);
  jest.mocked(materializeThMiniAppFrontend).mockResolvedValue({
    baseUrl: 'file:///cache/task-handoff-th-mini-apps/package/',
    directory: { uri: 'file:///cache/task-handoff-th-mini-apps/package' } as never,
    entryPath: 'index.html',
  });
  jest.mocked(readThMiniAppEntry).mockResolvedValue('<main>Counter</main>');
  jest.mocked(thMiniAppNavigationAllowed).mockImplementation((url) => url.startsWith('file:///cache/task-handoff-th-mini-apps/'));
});

test('renders the verified local frontend and releases the opening lease on close', async () => {
  const thMiniApps = api();
  mockRuntime.mockReturnValue({ api: { thMiniApps } });
  const screen = await render(<ThMiniAppRenderer app={app} instanceId="ins_1" />);

  await waitFor(() => expect(screen.getByTestId('th-mini-app-webview')).toBeTruthy());
  expect(thMiniApps.acquireOpening).toHaveBeenCalledWith('ins_1', 'th_mini_app_1', {
    clientRequestId: 'th-mini-app-open-mock-uuid',
    expectedRevision: 3,
    frontendDigest: app.frontend.digest,
  });
  expect(materializeThMiniAppFrontend).toHaveBeenCalledWith(expect.objectContaining({
    appId: 'th_mini_app_1',
    expectedRef: app.frontend,
    instanceId: 'ins_1',
    revision: 3,
  }));
  expect(readThMiniAppEntry).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('th-mini-app-webview').props.source).toEqual({
    html: expect.stringContaining('host:<main>Counter</main>'),
    baseUrl: 'file:///cache/task-handoff-th-mini-apps/package/',
  });
  expect(screen.getByTestId('th-mini-app-webview').props.allowFileAccess).toBe(true);
  expect(screen.getByTestId('th-mini-app-webview').props.allowFileAccessFromFileURLs).toBe(false);
  expect(screen.getByTestId('th-mini-app-webview').props.allowUniversalAccessFromFileURLs).toBe(false);
  expect(screen.getByTestId('th-mini-app-webview').props.onShouldStartLoadWithRequest({ url: 'https://example.com' })).toBe(false);

  expect(screen.queryByText('common.cancel')).toBeNull();
  await screen.unmount();
  await waitFor(() => expect(thMiniApps.releaseOpening).toHaveBeenCalledWith('ins_1', 'th_mini_app_1', 'lease-1'));
});

test('shows an app-level failure and retries with a fresh frontend preparation', async () => {
  const thMiniApps = api();
  thMiniApps.acquireOpening
    .mockResolvedValueOnce({ leaseId: 'lease-1', app })
    .mockResolvedValueOnce({ leaseId: 'lease-2', app });
  jest.mocked(materializeThMiniAppFrontend)
    .mockRejectedValueOnce(new Error('download interrupted'))
    .mockResolvedValueOnce({
      baseUrl: 'file:///cache/task-handoff-th-mini-apps/package/',
      directory: { uri: 'file:///cache/task-handoff-th-mini-apps/package' } as never,
      entryPath: 'index.html',
    });
  mockRuntime.mockReturnValue({ api: { thMiniApps } });

  const screen = await render(<ThMiniAppRenderer app={app} instanceId="ins_1" />);
  await waitFor(() => expect(screen.getByText('thMiniApps.openFailed')).toBeTruthy());
  expect(screen.getByText('download interrupted')).toBeTruthy();
  expect(thMiniApps.releaseOpening).toHaveBeenCalledWith('ins_1', 'th_mini_app_1', 'lease-1');
  expect(screen.queryByTestId('th-mini-app-webview')).toBeNull();
  expect(screen.queryByText('common.cancel')).toBeNull();

  await fireEvent.press(screen.getByText('common.retry'));
  await waitFor(() => expect(screen.getByTestId('th-mini-app-webview')).toBeTruthy());
  expect(thMiniApps.acquireOpening).toHaveBeenCalledTimes(2);
  expect(materializeThMiniAppFrontend).toHaveBeenCalledTimes(2);
  await screen.unmount();
});

test('does not reopen when a snapshot refresh replaces equivalent record objects', async () => {
  const thMiniApps = api();
  mockRuntime.mockReturnValue({ api: { thMiniApps } });

  const screen = await render(<ThMiniAppRenderer app={app} instanceId="ins_1" />);
  await waitFor(() => expect(screen.getByTestId('th-mini-app-webview')).toBeTruthy());

  await screen.rerender(<ThMiniAppRenderer
    app={{
      ...app,
      frontend: { ...app.frontend },
      idleSinceAt: '2026-11-26T00:00:01.000Z',
      updatedAt: '2026-11-26T00:00:01.000Z',
    }}
    instanceId="ins_1"
  />);
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(thMiniApps.acquireOpening).toHaveBeenCalledTimes(1);
  expect(thMiniApps.createBridgeSession).toHaveBeenCalledTimes(1);
  expect(materializeThMiniAppFrontend).toHaveBeenCalledTimes(1);
  expect(readThMiniAppEntry).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('th-mini-app-webview')).toBeTruthy();
  await screen.unmount();
});

test('unmounts during preparation without creating a partial App surface', async () => {
  const thMiniApps = api();
  thMiniApps.acquireOpening.mockImplementation(() => new Promise(() => undefined));
  mockRuntime.mockReturnValue({ api: { thMiniApps } });

  const screen = await render(<ThMiniAppRenderer app={app} instanceId="ins_1" />);
  expect(screen.queryByTestId('th-mini-app-webview')).toBeNull();
  expect(materializeThMiniAppFrontend).not.toHaveBeenCalled();
  await screen.unmount();
});
