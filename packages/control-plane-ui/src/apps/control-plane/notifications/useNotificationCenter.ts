import { computed, inject, shallowRef, ref, watch, type InjectionKey } from "vue";
import { useDocumentVisibility, useWindowFocus } from "@vueuse/core";
import { createNotificationCenter, type CenterItem, type NotificationTarget, type SessionView } from "@task-handoff/control-plane-client";

export type { CenterItem, NotificationTarget };
export const notificationSessionViewKey: InjectionKey<(view: SessionView) => () => void> = Symbol("notificationSessionView");

export function useNotificationSessionView(current: () => SessionView | undefined) {
  const viewSession = inject(notificationSessionViewKey, undefined);
  if (!viewSession) return;
  const visibility = useDocumentVisibility();
  const focused = useWindowFocus();
  const view = computed(() => {
    const session = current();
    return session && { ...session, canRead: focused.value && visibility.value === "visible" && session.canRead !== false };
  });
  watch([() => view.value?.nodeId, () => view.value?.instanceId, () => view.value?.sessionId, () => view.value?.canRead],
    (_, _previous, onCleanup) => {
      if (view.value) onCleanup(viewSession(view.value));
    }, { immediate: true, flush: "post" });
}

export function useNotificationCenter(
  api: Parameters<typeof createNotificationCenter>[0],
  present?: Parameters<typeof createNotificationCenter>[1],
  dismissDesktop?: (target: NotificationTarget) => void,
  bannersEnabled = ref(true),
  viewedSessionsChanged?: (keys: string[]) => void,
) {
  const center = createNotificationCenter(api, present, dismissDesktop, () => bannersEnabled.value, viewedSessionsChanged);
  const state = shallowRef(center.snapshot());
  center.subscribe(() => { state.value = center.snapshot(); });
  watch(bannersEnabled, center.clearBanners, { flush: "sync" });
  return {
    ...center,
    items: computed(() => state.value.items),
    unread: computed(() => state.value.unread),
    hasMore: computed(() => state.value.hasMore),
    policyVersions: computed(() => state.value.policyVersions),
    loading: computed(() => state.value.loading),
    failed: computed(() => state.value.failed),
    partial: computed(() => state.value.partial),
    expanded: computed(() => state.value.expanded),
    banners: computed(() => state.value.banners),
    readAllFailed: computed(() => state.value.readAllFailed),
  };
}
