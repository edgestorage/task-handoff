import { computed, shallowRef, watch } from "vue";
import { AgentSubscriptionSharedStore, consumeAgentSubscriptionEvent } from "@task-handoff/control-plane-client";
import { normalizeAiSessionSubscriptionCapabilities } from "@task-handoff/protocol/ai-session-provider-capabilities";
import { directoryAiSessionProviderCapability } from "@task-handoff/protocol/control-plane-directory";
import type { InstanceBoardItem } from "../../api/types";
import { sharedControlPlaneClient } from "../../api/sharedClient";

function createAccount(instanceId: string) {
  const scope = { instanceId, agent: "codex" };
  const store = new AgentSubscriptionSharedStore(sharedControlPlaneClient.agentSubscriptions, () => {
    state.value = store.state(scope);
  });
  const state = shallowRef(store.state(scope));
  const loading = shallowRef(false);
  const error = shallowRef<unknown>();
  let revision = 0;
  async function refresh() {
    const request = ++revision;
    loading.value = true;
    try {
      await store.restore(scope);
      if (request === revision) error.value = undefined;
    } catch (cause) {
      if (request === revision) error.value = cause;
    } finally {
      if (request === revision) loading.value = false;
    }
  }
  return { scope, store, state, loading, error, refresh, consumers: 0 };
}

const accounts = new Map<string, ReturnType<typeof createAccount>>();

export function restoreCodexSubscriptions() {
  for (const account of accounts.values()) void account.refresh();
}

export function applyCodexSubscriptionEvent(frame: unknown) {
  const event = consumeAgentSubscriptionEvent(frame);
  if (event?.agent !== "codex") return;
  const account = accounts.get(event.instanceId);
  if (!account) return;
  void account.store.applyEvent(account.scope, frame).catch(() => account.refresh());
}

export function useCodexSubscription(instance: () => InstanceBoardItem | undefined, detail: "models" | "usage") {
  const capabilities = computed(() => normalizeAiSessionSubscriptionCapabilities(
    directoryAiSessionProviderCapability(instance()?.capabilities?.features, "codex"),
  ));
  const current = shallowRef<ReturnType<typeof createAccount>>();
  watch(() => capabilities.value.status ? instance()?.id : undefined, (instanceId, _previous, cleanup) => {
    current.value = undefined;
    if (!instanceId) return;
    const account = accounts.get(instanceId) ?? createAccount(instanceId);
    accounts.set(instanceId, account);
    current.value = account;
    if (++account.consumers === 1) void account.refresh();
    cleanup(() => {
      if (--account.consumers === 0) accounts.delete(instanceId);
    });
  }, { immediate: true, flush: "sync" });
  const snapshot = computed(() => current.value?.state.value.snapshot);
  const ready = computed(() => snapshot.value?.state === "authenticated" && !snapshot.value.loginPending && !snapshot.value.reloadRequired);
  const detailError = shallowRef<unknown>();
  const modelsLoading = computed(() => {
    const account = current.value;
    if (!account || !capabilities.value.models || account.error.value || detailError.value) return false;
    return !snapshot.value || (ready.value && !account.state.value.models);
  });
  watch(() => snapshot.value?.loginPending, (pending, wasPending) => {
    const account = current.value;
    if (detail !== "usage" || !wasPending || pending || !account || !ready.value || !capabilities.value.models) return;
    void account.store.refreshModels(account.scope, { ifMissing: true }).catch(() => undefined);
  }, { flush: "sync" });
  watch(() => ready.value && capabilities.value[detail] && !current.value?.loading.value ? current.value : undefined, (account) => {
    detailError.value = undefined;
    if (!account || account.state.value[detail]) return;
    const request = detail === "models"
      ? account.store.refreshModels(account.scope, { ifMissing: true })
      : account.store.refreshUsage(account.scope, { ifMissing: true });
    void request.catch((cause) => { if (current.value === account) detailError.value = cause; });
  }, { immediate: true });
  if (detail === "models") {
    watch(() => {
      const account = current.value;
      return ready.value && capabilities.value.usage && account?.state.value.models?.length && !account.loading.value
        ? account : undefined;
    }, (account) => {
      if (!account || account.state.value.usage) return;
      void account.store.refreshUsage(account.scope, { ifMissing: true }).catch(() => undefined);
    }, { immediate: true });
  }
  return {
    capabilities, snapshot, ready, modelsLoading,
    refresh: () => current.value?.refresh(),
    loading: computed(() => current.value?.loading.value ?? false),
    error: computed(() => current.value?.error.value ?? detailError.value),
    models: computed(() => ready.value ? current.value?.state.value.models ?? [] : []),
    usage: computed(() => ready.value ? current.value?.state.value.usage : undefined),
  };
}
