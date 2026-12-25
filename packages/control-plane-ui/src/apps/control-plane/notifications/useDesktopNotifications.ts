import { computed, onScopeDispose, watch, type Ref } from "vue";
import { useStorage } from "@vueuse/core";
import { createBrowserUuid } from "../../../lib/random-id.ts";
import type { CenterItem, NotificationTarget } from "./useNotificationCenter.ts";

type DesktopTarget = NotificationTarget & { scope: string };
export type DesktopNotificationBridge = {
  show: (input: { title: string; body: string; target: DesktopTarget }) => Promise<boolean>;
  clear: () => void;
  onOpen: (listener: (target: DesktopTarget) => void) => () => void;
};

export function useDesktopNotifications(
  bridge: DesktopNotificationBridge | undefined,
  access: Ref<string>,
  userId: Ref<string | undefined>,
  summary: (completion: boolean) => string,
  open: (target: NotificationTarget) => void,
) {
  if (!bridge) return;
  const prefix = computed(() => `task-handoff.notifications.${userId.value ?? ""}`);
  const enabled = useStorage(() => `${prefix.value}.enabled`, true, undefined, { writeDefaults: false, flush: "sync" });
  const preview = useStorage(() => `${prefix.value}.preview`, false, undefined, { writeDefaults: false, flush: "sync" });
  let scope = createBrowserUuid();
  watch([access, enabled, preview], () => {
    scope = createBrowserUuid();
    bridge.clear();
  }, { flush: "sync" });
  const stop = bridge.onOpen((target) => {
    if (access.value && scope === target.scope) open(target);
  });
  onScopeDispose(() => {
    stop();
    bridge.clear();
  });
  const present = async ({ nodeId, instanceId, id, revision, title, message, sessionCompletion }: CenterItem) => {
    if (!enabled.value || !access.value) return false;
    return bridge.show({
      target: { nodeId, instanceId, id, revision, scope },
      title: preview.value ? (sessionCompletion ? summary(true) : title) : "TaskHandoff",
      body: preview.value ? message : summary(Boolean(sessionCompletion)),
    });
  };
  return { enabled, preview, present };
}
