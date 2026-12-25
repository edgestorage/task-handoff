import {
  AgentSubscriptionSharedStore,
  type AgentSubscriptionClientState,
  type ControlPlaneClient,
} from '@task-handoff/control-plane-client';
import { AgentSubscriptionEventTopic } from '@task-handoff/protocol/agent-subscription';
import type { AiSessionSubscriptionCapabilities } from '@task-handoff/protocol/ai-session-provider-capabilities';
import type { MobileControlPlaneDomain } from '../control-plane/use-mobile-control-plane-runtime';

type Coordinator = { register(domain: MobileControlPlaneDomain): () => void };
type SubscriptionApi = Pick<ControlPlaneClient['agentSubscriptions'], 'snapshot' | 'models' | 'modelsDiff' | 'usage'>;
type SubscriptionFeatures = Pick<AiSessionSubscriptionCapabilities, 'usage' | 'notifications'>;
type View = { account?: AgentSubscriptionClientState; loading: boolean };
const domains = new WeakMap<Coordinator, Map<string, ReturnType<typeof createSubscription>>>();

export function mobileCodexSubscription(coordinator: Coordinator, api: SubscriptionApi, instanceId: string, features: SubscriptionFeatures) {
  const key = `codex-subscription:${instanceId}:${features.usage}:${features.notifications}`;
  let subscriptions = domains.get(coordinator);
  if (!subscriptions) {
    subscriptions = new Map();
    domains.set(coordinator, subscriptions);
  }
  let subscription = subscriptions.get(key);
  if (!subscription) {
    subscription = createSubscription(coordinator, api, key, instanceId, features);
    subscriptions.set(key, subscription);
  }
  return subscription;
}

function createSubscription(coordinator: Coordinator, api: SubscriptionApi, key: string, instanceId: string, { usage, notifications }: SubscriptionFeatures) {
  const scope = { instanceId, agent: 'codex' };
  const listeners = new Set<() => void>();
  let unregister: (() => void) | undefined;
  let store: AgentSubscriptionSharedStore | undefined;
  let view: View = { loading: true };
  function publish(next: View) {
    view = next;
    for (const listener of listeners) listener();
  }
  function update(source: AgentSubscriptionSharedStore) {
    if (store !== source) return;
    const account = source.state(scope);
    const snapshot = account.snapshot;
    const ready = snapshot?.state === 'authenticated' && !snapshot.loginPending && !snapshot.reloadRequired;
    publish({ account, loading: ready && !account.models });
    if (!ready) return;
    if (!account.models) {
      void source.refreshModels(scope, { ifMissing: true }).catch(() => {
        if (store === source && !source.state(scope).models) publish({ loading: false });
      });
    } else if (usage && account.models.length && !account.usage) {
      void source.refreshUsage(scope, { ifMissing: true }).catch(() => undefined);
    }
  }
  function stop() {
    store = undefined;
    publish({ loading: true });
  }
  const domain: MobileControlPlaneDomain = {
    scope: 'page',
    key, topics: notifications ? [AgentSubscriptionEventTopic] : [],
    async start(signal) {
      const source = new AgentSubscriptionSharedStore(api, () => {
        if (!signal.aborted) update(source);
      });
      store = source;
      try {
        await source.restore(scope);
      } catch {
        if (store === source && !signal.aborted) publish({ loading: false });
      }
    },
    stop,
    onEvent(frame) {
      if (!notifications || !store || frame.topic !== AgentSubscriptionEventTopic) return;
      const source = store;
      void source.applyEvent(scope, frame).catch(async () => {
        if (store !== source) return;
        await source.restore(scope).catch(() => {
          if (store === source) publish({ loading: false });
        });
      });
    },
  };
  return {
    snapshot: () => view,
    subscribe(listener: () => void) {
      listeners.add(listener);
      unregister ??= coordinator.register(domain);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          unregister?.();
          unregister = undefined;
        }
      };
    },
  };
}
