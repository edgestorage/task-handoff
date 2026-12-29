import { act, render, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';
import type { ThMiniAppRecord, ThMiniAppSnapshot } from '@task-handoff/protocol/th-mini-apps';

import type { MobileControlPlaneEvent } from '../src/control-plane/transport';
import type { MobileControlPlaneDomain } from '../src/control-plane/use-mobile-control-plane-runtime';
import { useInstanceThMiniApps } from '../src/th-mini-apps/use-instance-th-mini-apps';

const mockRuntime = jest.fn();

jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => ({
  useMobileControlPlaneRuntime: () => mockRuntime(),
}));

function app(id: string, name: string): ThMiniAppRecord {
  return {
    id,
    instanceId: 'ins_1',
    name,
    revision: 1,
    stateRevision: 1,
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
}

function snapshot(revision: number, apps: ThMiniAppRecord[]): ThMiniAppSnapshot {
  return {
    instanceId: 'ins_1',
    revision,
    apps,
    settings: { maxTemporaryApps: 20, temporaryIdleAfterMs: 30 * 24 * 60 * 60 * 1_000 },
    temporaryAppCount: apps.filter((entry) => entry.retention === 'temporary').length,
  };
}

function Probe({ enabled = true }: { enabled?: boolean }) {
  const state = useInstanceThMiniApps('ins_1', 'detail', enabled);
  return <Text testID="apps">{state.activeApps.map((entry) => entry.name).join(',')}</Text>;
}

test('loads the HTTP snapshot and refreshes it for authoritative WebSocket changes', async () => {
  let domain: MobileControlPlaneDomain | undefined;
  const first = snapshot(1, [app('th_mini_app_1', 'First'), { ...app('widget', 'Widget Demo'), supportsTab: false, hasProject: false }]);
  const second = snapshot(2, [app('th_mini_app_1', 'First'), app('th_mini_app_2', 'Second')]);
  const recovered = snapshot(5, [app('th_mini_app_3', 'Third')]);
  const read = jest.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second).mockResolvedValueOnce(recovered);
  const register = jest.fn((next: MobileControlPlaneDomain) => {
    domain = next;
    void next.start(new AbortController().signal);
    return () => undefined;
  });
  mockRuntime.mockReturnValue({
    api: { thMiniApps: { snapshot: read } },
    coordinator: { register },
    controlPlaneId: 'cp_1',
  });

  const screen = await render(<Probe />);
  await waitFor(() => expect(screen.getByTestId('apps').props.children).toBe('First'));
  expect(register).toHaveBeenCalledTimes(1);
  expect(register.mock.calls[0]![0].key).toBe('th-mini-apps:cp_1:ins_1:detail');

  await act(async () => {
    domain?.onEvent({
      type: 'th-mini-app.snapshot-changed',
      topic: 'th-mini-apps',
      payload: { type: 'th-mini-app.snapshot-changed', instanceId: 'ins_1', revision: 2 },
    } as MobileControlPlaneEvent);
  });
  await waitFor(() => expect(screen.getByTestId('apps').props.children).toBe('First,Second'));
  expect(read).toHaveBeenCalledTimes(2);

  await act(async () => {
    domain?.onEvent({
      type: 'th-mini-app.changed',
      topic: 'th-mini-apps',
      payload: {
        type: 'created',
        instanceId: 'ins_1',
        appId: 'th_mini_app_3',
        revision: 3,
        stateRevision: 1,
        app: app('th_mini_app_3', 'Third'),
      },
    } as MobileControlPlaneEvent);
  });
  await waitFor(() => expect(screen.getByTestId('apps').props.children).toBe('First,Second,Third'));
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => {
    domain?.onEvent({
      type: 'th-mini-app.changed',
      topic: 'th-mini-apps',
      payload: { type: 'deleted', instanceId: 'ins_1', appId: 'th_mini_app_2', revision: 5, stateRevision: 2 },
    } as MobileControlPlaneEvent);
  });
  await waitFor(() => expect(screen.getByTestId('apps').props.children).toBe('Third'));
  expect(read).toHaveBeenCalledTimes(3);

  await act(async () => {
    domain?.onEvent({
      type: 'th-mini-app.snapshot-changed',
      topic: 'th-mini-apps',
      payload: { type: 'th-mini-app.snapshot-changed', instanceId: 'ins_2', revision: 3 },
    } as MobileControlPlaneEvent);
  });
  expect(read).toHaveBeenCalledTimes(3);
  await screen.unmount();
});

test('does not query Apps when the instance lacks the capability', async () => {
  const read = jest.fn();
  const register = jest.fn();
  mockRuntime.mockReturnValue({ api: { thMiniApps: { snapshot: read } }, coordinator: { register }, controlPlaneId: 'cp_1' });

  const screen = await render(<Probe enabled={false} />);
  expect(screen.getByTestId('apps').props.children).toBe('');
  expect(register).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});
