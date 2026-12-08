import { computed, onBeforeUnmount, ref, toValue, watch, type MaybeRefOrGetter } from "vue";
import type {
  SessionTriggerApplyTemplateInput,
  SessionTriggerCreateInput,
  SessionTriggerRunRequest,
  SessionTriggerUpdateInput,
} from "@task-handoff/protocol/triggers";
import { sharedControlPlaneClient } from "../../api/sharedClient.ts";
import { sessionTriggerState, type SessionTriggerState } from "./sessionTriggerState.ts";

type SessionTriggerTarget = {
  instanceId: string;
  sessionId: string;
};

export function useSessionTriggers(target: MaybeRefOrGetter<SessionTriggerTarget | undefined>) {
  const state = ref<SessionTriggerState | undefined>();
  let controller: AbortController | undefined;
  let current: SessionTriggerTarget | undefined;

  function readTarget() {
    const value = toValue(target);
    return value?.instanceId && value.sessionId ? value : undefined;
  }

  function updateState() {
    state.value = current ? sessionTriggerState.get(current.instanceId, current.sessionId) : undefined;
  }

  function closeCurrent() {
    controller?.abort();
    controller = undefined;
    if (current) sessionTriggerState.untrack(current.instanceId, current.sessionId);
    current = undefined;
    updateState();
  }

  function open(next: SessionTriggerTarget) {
    controller?.abort();
    if (current && (current.instanceId !== next.instanceId || current.sessionId !== next.sessionId)) {
      sessionTriggerState.untrack(current.instanceId, current.sessionId);
    }
    current = next;
    controller = new AbortController();
    state.value = sessionTriggerState.track(next.instanceId, next.sessionId);
    void sessionTriggerState.recover(next.instanceId, next.sessionId, sharedControlPlaneClient, {
      signal: controller.signal,
    }).catch(() => undefined);
  }

  const unsubscribe = sessionTriggerState.subscribe(() => updateState());
  const stopTarget = watch(readTarget, (next) => {
    if (!next) {
      closeCurrent();
      return;
    }
    if (!current || current.instanceId !== next.instanceId || current.sessionId !== next.sessionId) open(next);
  }, { immediate: true });

  onBeforeUnmount(() => {
    stopTarget();
    unsubscribe();
    closeCurrent();
  });

  const triggers = computed(() => state.value?.projection?.triggers ?? []);
  const revision = computed(() => state.value?.projection?.revision ?? 0);

  async function refresh() {
    const currentTarget = readTarget();
    if (!currentTarget) return;
    await sessionTriggerState.recover(currentTarget.instanceId, currentTarget.sessionId, sharedControlPlaneClient, { full: true });
  }

  async function mutate<T>(action: (target: SessionTriggerTarget) => Promise<T>) {
    const currentTarget = readTarget();
    if (!currentTarget) throw new Error("A session is required.");
    const result = await action(currentTarget);
    await refresh();
    return result;
  }

  return {
    state,
    triggers,
    revision,
    count: computed(() => triggers.value.length),
    refresh,
    create(input: SessionTriggerCreateInput) {
      return mutate((target) => sharedControlPlaneClient.triggers.createSessionTrigger(target.instanceId, target.sessionId, input));
    },
    applyTemplate(templateId: string, input: SessionTriggerApplyTemplateInput) {
      return mutate((target) => sharedControlPlaneClient.triggers.applySessionTriggerTemplate(target.instanceId, target.sessionId, { ...input, templateId }));
    },
    update(sessionTriggerId: string, input: SessionTriggerUpdateInput) {
      return mutate((target) => sharedControlPlaneClient.triggers.updateSessionTrigger(target.instanceId, target.sessionId, sessionTriggerId, input));
    },
    remove(sessionTriggerId: string) {
      return mutate((target) => sharedControlPlaneClient.triggers.removeSessionTrigger(target.instanceId, target.sessionId, sessionTriggerId));
    },
    cancel(sessionTriggerId: string) {
      return mutate((target) => sharedControlPlaneClient.triggers.cancelSessionTrigger(target.instanceId, target.sessionId, sessionTriggerId));
    },
    run(sessionTriggerId: string, input: SessionTriggerRunRequest = {}) {
      return mutate((target) => sharedControlPlaneClient.triggers.runSessionTrigger(target.instanceId, target.sessionId, sessionTriggerId, input));
    },
  };
}
