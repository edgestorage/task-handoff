import { fireEvent, render, waitFor } from '@testing-library/react-native';
import type { MiniAppRecord } from '@task-handoff/protocol/mini-apps';

import { MiniAppRenderer } from '../src/mini-apps/MiniAppRenderer';
import {
  createMiniAppHostDocument,
  materializeMiniAppFrontend,
  miniAppNavigationAllowed,
  readMiniAppEntry,
} from '../src/mini-apps/frontend-package';

const mockRuntime = jest.fn();
const mockTranslate = jest.fn((key: string) => key);

jest.mock('expo-crypto', () => ({ randomUUID: () => 'mock-uuid' }));
jest.mock('react-native-webview', () => ({ WebView: 'WebView' }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }));
jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => ({
  useMobileControlPlaneRuntime: () => mockRuntime(),
}));
jest.mock('../src/components/theme', () => ({
  useMobileTheme: () => ({ colors: { background: '#fff', border: '#ddd', error: '#f00', primary: '#0a0', text: '#111', textMuted: '#666' } }),
}));
jest.mock('../src/i18n', () => ({ useI18n: () => ({ t: mockTranslate }) }));
jest.mock('../src/mini-apps/frontend-package', () => ({
  createMiniAppHostDocument: jest.fn((html: string, script: string) => `host:${html}:${script}`),
  materializeMiniAppFrontend: jest.fn(),
  miniAppNavigationAllowed: jest.fn((url: string) => url.startsWith('file:///cache/task-handoff-mini-apps/')),
  readMiniAppEntry: jest.fn(),
}));

const app: MiniAppRecord = {
  id: 'mini_app_1',
  instanceId: 'ins_1',
  name: 'Counter',
  revision: 3,
  stateRevision: 4,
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
    acquireOpening: jest.fn().mockResolvedValue({ leaseId: 'lease-1' }),
    closeBridgeSession: jest.fn().mockResolvedValue({ closed: true }),
    createBridgeSession: jest.fn().mockRejectedValue(new Error('Bridge unavailable')),
    releaseOpening: jest.fn().mockResolvedValue({ released: true }),
    renewOpening: jest.fn().mockResolvedValue({ leaseId: 'lease-1' }),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(createMiniAppHostDocument).mockImplementation((html, script) => `host:${html}:${script}`);
  jest.mocked(materializeMiniAppFrontend).mockResolvedValue({
    baseUrl: 'file:///cache/task-handoff-mini-apps/package/',
    directory: { uri: 'file:///cache/task-handoff-mini-apps/package' } as never,
    entryPath: 'index.html',
  });
  jest.mocked(readMiniAppEntry).mockResolvedValue('<main>Counter</main>');
  jest.mocked(miniAppNavigationAllowed).mockImplementation((url) => url.startsWith('file:///cache/task-handoff-mini-apps/'));
});

test('renders the verified local frontend and releases the opening lease on close', async () => {
  const miniApps = api();
  mockRuntime.mockReturnValue({ api: { miniApps } });
  const screen = await render(<MiniAppRenderer app={app} instanceId="ins_1" />);

  await waitFor(() => expect(screen.getByTestId('mini-app-webview')).toBeTruthy());
  expect(miniApps.acquireOpening).toHaveBeenCalledWith('ins_1', 'mini_app_1', {
    clientRequestId: 'mini-app-open-mock-uuid',
    expectedRevision: 3,
    frontendDigest: app.frontend.digest,
  });
  expect(materializeMiniAppFrontend).toHaveBeenCalledWith(expect.objectContaining({
    appId: 'mini_app_1',
    expectedRef: app.frontend,
    instanceId: 'ins_1',
    revision: 3,
  }));
  expect(readMiniAppEntry).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('mini-app-webview').props.source).toEqual({
    html: expect.stringContaining('host:<main>Counter</main>'),
    baseUrl: 'file:///cache/task-handoff-mini-apps/package/',
  });
  expect(screen.getByTestId('mini-app-webview').props.allowFileAccess).toBe(true);
  expect(screen.getByTestId('mini-app-webview').props.allowFileAccessFromFileURLs).toBe(false);
  expect(screen.getByTestId('mini-app-webview').props.allowUniversalAccessFromFileURLs).toBe(false);
  expect(screen.getByTestId('mini-app-webview').props.onShouldStartLoadWithRequest({ url: 'https://example.com' })).toBe(false);

  expect(screen.queryByText('common.cancel')).toBeNull();
  await screen.unmount();
  await waitFor(() => expect(miniApps.releaseOpening).toHaveBeenCalledWith('ins_1', 'mini_app_1', 'lease-1'));
});

test('shows an app-level failure and retries with a fresh frontend preparation', async () => {
  const miniApps = api();
  miniApps.acquireOpening
    .mockResolvedValueOnce({ leaseId: 'lease-1' })
    .mockResolvedValueOnce({ leaseId: 'lease-2' });
  jest.mocked(materializeMiniAppFrontend)
    .mockRejectedValueOnce(new Error('download interrupted'))
    .mockResolvedValueOnce({
      baseUrl: 'file:///cache/task-handoff-mini-apps/package/',
      directory: { uri: 'file:///cache/task-handoff-mini-apps/package' } as never,
      entryPath: 'index.html',
    });
  mockRuntime.mockReturnValue({ api: { miniApps } });

  const screen = await render(<MiniAppRenderer app={app} instanceId="ins_1" />);
  await waitFor(() => expect(screen.getByText('miniApps.openFailed')).toBeTruthy());
  expect(screen.getByText('download interrupted')).toBeTruthy();
  expect(miniApps.releaseOpening).toHaveBeenCalledWith('ins_1', 'mini_app_1', 'lease-1');
  expect(screen.queryByTestId('mini-app-webview')).toBeNull();
  expect(screen.queryByText('common.cancel')).toBeNull();

  await fireEvent.press(screen.getByText('common.retry'));
  await waitFor(() => expect(screen.getByTestId('mini-app-webview')).toBeTruthy());
  expect(miniApps.acquireOpening).toHaveBeenCalledTimes(2);
  expect(materializeMiniAppFrontend).toHaveBeenCalledTimes(2);
  await screen.unmount();
});

test('does not reopen when a snapshot refresh replaces equivalent record objects', async () => {
  const miniApps = api();
  mockRuntime.mockReturnValue({ api: { miniApps } });

  const screen = await render(<MiniAppRenderer app={app} instanceId="ins_1" />);
  await waitFor(() => expect(screen.getByTestId('mini-app-webview')).toBeTruthy());

  await screen.rerender(<MiniAppRenderer
    app={{
      ...app,
      frontend: { ...app.frontend },
      idleSinceAt: '2026-11-26T00:00:01.000Z',
      updatedAt: '2026-11-26T00:00:01.000Z',
    }}
    instanceId="ins_1"
  />);
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(miniApps.acquireOpening).toHaveBeenCalledTimes(1);
  expect(miniApps.createBridgeSession).toHaveBeenCalledTimes(1);
  expect(materializeMiniAppFrontend).toHaveBeenCalledTimes(1);
  expect(readMiniAppEntry).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('mini-app-webview')).toBeTruthy();
  await screen.unmount();
});

test('unmounts during preparation without creating a partial App surface', async () => {
  const miniApps = api();
  miniApps.acquireOpening.mockImplementation(() => new Promise(() => undefined));
  mockRuntime.mockReturnValue({ api: { miniApps } });

  const screen = await render(<MiniAppRenderer app={app} instanceId="ins_1" />);
  expect(screen.queryByTestId('mini-app-webview')).toBeNull();
  expect(materializeMiniAppFrontend).not.toHaveBeenCalled();
  await screen.unmount();
});
