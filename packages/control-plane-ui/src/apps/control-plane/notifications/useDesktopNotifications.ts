import { onScopeDispose, watch, type Ref } from "vue";
import type { NotificationPresentationContext } from "@task-handoff/control-plane-client";
import { createBrowserUuid } from "../../../lib/random-id.ts";
import type { CenterItem, NotificationTarget } from "./useNotificationCenter.ts";
import { useNotificationPreference } from "./useNotificationPreference.ts";

type DesktopTarget = NotificationTarget & { scope: string };
export type DesktopNotificationBridge = {
  show: (input: { title: string; body: string; target: DesktopTarget; whenAway?: NotificationPresentationContext }) => Promise<boolean>;
  setViewedSessions?: (keys: string[]) => void;
  dismiss?: (target: DesktopTarget) => void;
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
  const enabled = useNotificationPreference(userId, "enabled", true);
  const preview = useNotificationPreference(userId, "preview", false);
  const notifyWhenAway = bridge.setViewedSessions && useNotificationPreference(userId, "notifyWhenAway", false);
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
  const present = async (item: CenterItem, context: NotificationPresentationContext) => {
    if (!enabled.value || !access.value) return false;
    const { nodeId, instanceId, id, revision, title, message, sessionCompletion } = item;
    return bridge.show({
      target: { nodeId, instanceId, id, revision, scope },
      whenAway: notifyWhenAway?.value ? context : undefined,
      title: preview.value ? title : "TaskHandoff",
      body: preview.value ? message : summary(Boolean(sessionCompletion)),
    });
  };
  function dismiss(target: NotificationTarget) {
    if (access.value) bridge?.dismiss?.({ ...target, scope });
  }
  return { enabled, preview, notifyWhenAway, present, dismiss, setViewedSessions: bridge.setViewedSessions };
}
