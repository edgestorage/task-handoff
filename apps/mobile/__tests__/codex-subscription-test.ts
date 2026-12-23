import { act, renderHook } from '@testing-library/react-native';
import { ControlPlaneInstanceDirectoryEntrySchema } from '@task-handoff/protocol/control-plane-directory';
import { mobileCodexSubscription } from '../src/ai-sessions/codex-subscription';
import { useSessionModelGroups } from '../src/ai-sessions/use-session-model-groups';
import type { MobileControlPlaneDomain } from '../src/control-plane/use-mobile-control-plane-runtime';
import type { AgentSubscriptionSnapshot } from '@task-handoff/protocol/agent-subscription';

const mockRuntime = jest.fn();
jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => ({ useMobileControlPlaneRuntime: () => mockRuntime() }));

const features = { usage: true, notifications: true };
const updatedAt = '2026-12-23T10:00:00.000Z';
const streamId = 'codex-instance-stream';
const scope = { instanceId: 'instance-a', agent: 'codex' };
const signedIn: AgentSubscriptionSnapshot = {
  streamId, revision: 2, state: 'authenticated', loginPending: false, reloadRequired: false,
  modelsRevision: 1, usageRevision: 1, updatedAt,
};
const frame = { topic: 'agent.subscriptions', type: 'agent-subscription.updated', scope, payload: signedIn };

function dependencies() {
  const release = jest.fn();
  const coordinator = { register: jest.fn((_domain: MobileControlPlaneDomain) => release) };
  const api = {
    snapshot: jest.fn(async (): Promise<AgentSubscriptionSnapshot> => ({ ...signedIn, account: { email: 'user@example.com' } })),
    models: jest.fn(async () => ({ streamId, modelsRevision: 1, updatedAt, models: [
      { modelName: 'Official', modelUpstreamName: 'official', visible: true, isDefault: true },
    ] })),
    usage: jest.fn(async () => ({ streamId, usageRevision: 1, updatedAt, windows: [{ id: 'codex:primary', usedPercent: 25, windowDurationMinutes: 300 }] })),
    modelsDiff: jest.fn(async () => ({ streamId, fromRevision: 1, modelsRevision: 2, updatedAt, upserted: [], removed: ['official'] })),
  };
  mockRuntime.mockReturnValue({ coordinator, api: { agentSubscriptions: api } });
  return { coordinator, api, release };
}

function fixture() {
  const { coordinator, api, release } = dependencies();
  const source = mobileCodexSubscription(coordinator, api, scope.instanceId, features);
  const unsubscribe = source.subscribe(jest.fn());
  const domain = coordinator.register.mock.calls[0][0];
  return { source, coordinator, domain, api, unsubscribe, release };
}

function flush() { return new Promise<void>((resolve) => setImmediate(resolve)); }

test('two screens share the login transition, catalog and quota and clear them on logout', async () => {
  const { source, coordinator, domain, api, unsubscribe, release } = fixture();
  const second = mobileCodexSubscription(coordinator, api, scope.instanceId, features);
  const close = second.subscribe(jest.fn());
  expect(coordinator.register).toHaveBeenCalledTimes(1);
  expect(domain.topics).toEqual(['agent.subscriptions']);
  api.snapshot.mockResolvedValueOnce({ ...signedIn, state: 'not-authenticated', revision: 1, loginPending: true });
  await domain.start(new AbortController().signal);
  domain.onEvent({ ...frame, scope: { ...scope, instanceId: 'instance-b' } });
  await flush();
  expect(api.snapshot).toHaveBeenCalledTimes(1);
  expect(api.models).not.toHaveBeenCalled();
  domain.onEvent(frame);
  domain.onEvent(frame);
  await flush();
  expect(api.models).toHaveBeenCalledTimes(1);
  expect(api.usage).toHaveBeenCalledTimes(1);
  expect(source.snapshot().account?.snapshot?.account?.email).toBe('user@example.com');
  expect(second.snapshot().account?.models?.[0].modelUpstreamName).toBe('official');
  expect(second.snapshot().account?.usage?.windows[0].usedPercent).toBe(25);
  domain.onEvent({ ...frame, payload: { ...signedIn, revision: 3, state: 'not-authenticated' } });
  await flush();
  expect(source.snapshot().account?.models).toBeUndefined();
  expect(source.snapshot().account?.usage).toBeUndefined();
  expect(source.snapshot().account?.snapshot?.account).toBeUndefined();
  unsubscribe();
  expect(release).not.toHaveBeenCalled();
  close();
  expect(release).toHaveBeenCalledTimes(1);
});

function directoryInstance(subscription?: Record<string, boolean>) {
  return ControlPlaneInstanceDirectoryEntrySchema.parse({
    id: scope.instanceId, name: 'Instance', nodeId: 'node-1', status: 'running', health: 'ok', connectionStatus: 'online', ready: true,
    config: {}, observedAt: updatedAt, runtime: { id: 'runtime-1', name: 'Docker', type: 'docker' }, workspace: { status: 'ready', path: '/workspace' },
    protocol: { version: '2026-08-01', compatible: true }, aiSessions: { runningCount: 0, waitingCount: 0, staleCount: 0, idleCount: 0, problemCount: 0, updatedAt },
    availableAgents: [{ id: 'codex', name: 'Codex', kind: 'tty', supportsCwdSelection: true }],
    capabilities: { aiSessionProviders: [{
      agent: 'codex', actions: {}, timeline: {}, subscription,
      modelSelection: { selectModelAtCreate: true, selectProviderAtCreate: true, switchModelWithinProvider: true,
        builtinProviders: subscription ? ['openai'] : undefined },
    }] },
  });
}

test('the menu follows directory capabilities, login, quota and removal without requesting subscriptions on v0.0.79', async () => {
  const { coordinator, api, release } = dependencies();
  const oldInstance = directoryInstance();
  const hook = await renderHook((instance: typeof oldInstance) => useSessionModelGroups(instance, 'codex', [], 'create'), { initialProps: oldInstance });
  expect(hook.result.current.modelGroups).toEqual([]);
  expect(coordinator.register).not.toHaveBeenCalled();
  expect(api.snapshot).not.toHaveBeenCalled();
  await hook.rerender(directoryInstance({ status: true, models: true, ...features }));
  expect(hook.result.current.builtinLoading).toBe(true);
  const domain = coordinator.register.mock.calls[0][0];
  api.snapshot.mockResolvedValueOnce({ ...signedIn, revision: 1, state: 'not-authenticated', loginPending: true });
  await act(async () => { await domain.start(new AbortController().signal); });
  expect(hook.result.current.modelGroups).toMatchObject([{ models: [], hint: 'Waiting for authorization' }]);
  await act(async () => { domain.onEvent(frame); await flush(); });
  expect(hook.result.current.modelGroups).toMatchObject([{
    builtinProvider: 'openai', providerName: 'Codex subscription · user@example.com', quota: 'Remaining: 5h 75%',
    models: [{ modelUpstreamName: 'official' }],
  }]);
  expect(coordinator.register).toHaveBeenCalledTimes(1);
  await hook.rerender(oldInstance);
  expect(hook.result.current.modelGroups).toEqual([]);
  expect(release).toHaveBeenCalledTimes(1);
});

test('a provider-locked session only loads its current subscription and honors missing optional capabilities', async () => {
  const { coordinator, api } = dependencies();
  const instance = directoryInstance({ status: true, models: true });
  const hook = await renderHook((builtin: boolean) => useSessionModelGroups(instance, 'codex', [], 'existing', builtin
    ? { builtinProvider: 'openai', modelName: 'Official', modelUpstreamName: 'official' }
    : { modelEntityId: 'entity', modelName: 'Custom' }), { initialProps: false });
  expect(coordinator.register).not.toHaveBeenCalled();
  await hook.rerender(true);
  const domain = coordinator.register.mock.calls[0][0];
  expect(domain.topics).toEqual([]);
  await act(async () => { await domain.start(new AbortController().signal); await flush(); });
  await act(async () => { domain.onEvent({ ...frame, payload: { ...signedIn, revision: 3, state: 'not-authenticated' } }); await flush(); });
  expect(api.usage).not.toHaveBeenCalled();
  expect(hook.result.current.modelGroups).toMatchObject([{ models: [{ modelUpstreamName: 'official' }] }]);
});

test('catalog revisions use diffs and reconnect obtains a fresh snapshot before exposing models', async () => {
  const { source, domain, api } = fixture();
  await domain.start(new AbortController().signal);
  await flush();
  domain.onEvent({ ...frame, payload: { ...signedIn, revision: 3, modelsRevision: 2 } });
  await flush();
  expect(api.modelsDiff).toHaveBeenCalledTimes(1);
  expect(source.snapshot().account?.models).toEqual([]);
  domain.stop();
  expect(source.snapshot().account).toBeUndefined();
  api.snapshot.mockResolvedValueOnce({ ...signedIn, state: 'not-authenticated', streamId: 'new-stream' });
  await domain.start(new AbortController().signal);
  expect(api.snapshot).toHaveBeenCalledTimes(2);
  expect(api.models).toHaveBeenCalledTimes(1);
  expect(source.snapshot().account?.models).toBeUndefined();
});
