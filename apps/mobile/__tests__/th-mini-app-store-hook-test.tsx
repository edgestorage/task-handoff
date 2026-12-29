import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Pressable, Text } from 'react-native';
import type { ThMiniAppCatalogSnapshot, ThMiniAppCatalogSource } from '@task-handoff/protocol/th-mini-app-catalog';

import type { MobileControlPlaneEvent } from '../src/control-plane/transport';
import type { MobileControlPlaneDomain } from '../src/control-plane/use-mobile-control-plane-runtime';
import { useThMiniAppStore } from '../src/th-mini-apps/use-th-mini-app-store';

const mockRuntime = jest.fn();

jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => ({
  useMobileControlPlaneRuntime: () => mockRuntime(),
}));

const official: ThMiniAppCatalogSource = {
  id: 'source_official',
  kind: 'official',
  url: 'https://official.example.test/catalog.json',
  enabled: true,
  status: 'ready',
};

function snapshot(revision: number, sources: ThMiniAppCatalogSource[] = [official]): ThMiniAppCatalogSnapshot {
  return {
    catalogRevision: revision,
    generatedAt: '2026-12-19T00:00:00.000Z',
    defaultLanguage: 'en-US',
    sources,
    candidates: [],
  };
}

function Probe({ enabled = true }: { enabled?: boolean }) {
  const store = useThMiniAppStore('store:ins_1', enabled);
  return <>
    <Text testID="snapshot">{`${store.snapshot?.catalogRevision ?? 'none'}:${store.error ? 'error' : 'ok'}`}</Text>
    <Pressable onPress={() => { void store.addSource({ url: 'https://new.example.test/catalog.json' }); }} testID="add-source" />
  </>;
}

test('registers the catalog topic, loads once, and refreshes only for higher revisions', async () => {
  let domain: MobileControlPlaneDomain | undefined;
  const storeCatalog = jest.fn().mockResolvedValueOnce(snapshot(1)).mockResolvedValueOnce(snapshot(2));
  const register = jest.fn((next: MobileControlPlaneDomain) => {
    domain = next;
    void next.start(new AbortController().signal);
    return () => undefined;
  });
  mockRuntime.mockReturnValue({
    api: { thMiniApps: { storeCatalog } },
    coordinator: { register },
    controlPlaneId: 'cp_1',
  });

  const screen = await render(<Probe />);
  await waitFor(() => expect(screen.getByTestId('snapshot').props.children).toBe('1:ok'));
  expect(register).toHaveBeenCalledTimes(1);
  expect(register.mock.calls[0]![0].key).toBe('th-mini-app-store:cp_1:store:ins_1');
  expect(register.mock.calls[0]![0].topics).toEqual(['th-mini-app-catalog']);
  expect(register.mock.calls[0]![0].snapshotTopics).toEqual(['th-mini-app-catalog']);

  await act(async () => {
    domain?.onEvent({
      type: 'th-mini-app-catalog.changed',
      topic: 'th-mini-app-catalog',
      payload: { type: 'th-mini-app-catalog.changed', catalogRevision: 2 },
    } as MobileControlPlaneEvent);
  });
  await waitFor(() => expect(screen.getByTestId('snapshot').props.children).toBe('2:ok'));
  expect(storeCatalog).toHaveBeenCalledTimes(2);

  await act(async () => {
    domain?.onEvent({
      type: 'th-mini-app-catalog.changed',
      topic: 'th-mini-app-catalog',
      payload: { type: 'th-mini-app-catalog.changed', catalogRevision: 1 },
    } as MobileControlPlaneEvent);
  });
  await act(async () => { await Promise.resolve(); });
  expect(storeCatalog).toHaveBeenCalledTimes(2);
  await screen.unmount();
});

test('catches up to a desired event revision that arrived while the snapshot was in flight', async () => {
  let domain: MobileControlPlaneDomain | undefined;
  let finishFirst!: (value: ThMiniAppCatalogSnapshot) => void;
  const storeCatalog = jest.fn()
    .mockImplementationOnce(() => new Promise<ThMiniAppCatalogSnapshot>((resolve) => { finishFirst = resolve; }))
    .mockResolvedValueOnce(snapshot(2));
  const register = jest.fn((next: MobileControlPlaneDomain) => {
    domain = next;
    void next.start(new AbortController().signal);
    return () => undefined;
  });
  mockRuntime.mockReturnValue({
    api: { thMiniApps: { storeCatalog } },
    coordinator: { register },
    controlPlaneId: 'cp_1',
  });

  const screen = await render(<Probe />);
  await waitFor(() => expect(storeCatalog).toHaveBeenCalledTimes(1));
  await act(async () => {
    domain?.onEvent({
      type: 'th-mini-app-catalog.changed',
      topic: 'th-mini-app-catalog',
      payload: { type: 'th-mini-app-catalog.changed', catalogRevision: 2 },
    } as MobileControlPlaneEvent);
  });
  await act(async () => { finishFirst(snapshot(1)); });
  await waitFor(() => expect(screen.getByTestId('snapshot').props.children).toBe('2:ok'));
  expect(storeCatalog).toHaveBeenCalledTimes(2);
  await screen.unmount();
});

test('applies authoritative source mutations and ignores an older snapshot revision', async () => {
  const added: ThMiniAppCatalogSource = {
    id: 'source_new',
    kind: 'third-party',
    url: 'https://new.example.test/catalog.json',
    enabled: true,
    status: 'ready',
  };
  const storeCatalog = jest.fn().mockResolvedValue(snapshot(3));
  const addStoreCatalogSource = jest.fn()
    .mockResolvedValueOnce({ snapshot: snapshot(4, [official, added]), changed: true })
    .mockResolvedValueOnce({ snapshot: snapshot(1, [official, added]), changed: false });
  const register = jest.fn((next: MobileControlPlaneDomain) => {
    void next.start(new AbortController().signal);
    return () => undefined;
  });
  mockRuntime.mockReturnValue({
    api: { thMiniApps: { storeCatalog, addStoreCatalogSource } },
    coordinator: { register },
    controlPlaneId: 'cp_1',
  });

  const screen = await render(<Probe />);
  await waitFor(() => expect(screen.getByTestId('snapshot').props.children).toBe('3:ok'));
  await fireEvent.press(screen.getByTestId('add-source'));
  await waitFor(() => expect(screen.getByTestId('snapshot').props.children).toBe('4:ok'));
  expect(addStoreCatalogSource).toHaveBeenCalledWith({ url: 'https://new.example.test/catalog.json' });

  await fireEvent.press(screen.getByTestId('add-source'));
  await waitFor(() => expect(addStoreCatalogSource).toHaveBeenCalledTimes(2));
  expect(screen.getByTestId('snapshot').props.children).toBe('4:ok');
  await screen.unmount();
});

test('does not register or query catalogs when disabled', async () => {
  const storeCatalog = jest.fn();
  const register = jest.fn();
  mockRuntime.mockReturnValue({ api: { thMiniApps: { storeCatalog } }, coordinator: { register }, controlPlaneId: 'cp_1' });

  const screen = await render(<Probe enabled={false} />);
  expect(screen.getByTestId('snapshot').props.children).toBe('none:ok');
  expect(register).not.toHaveBeenCalled();
  expect(storeCatalog).not.toHaveBeenCalled();
  await screen.unmount();
});
