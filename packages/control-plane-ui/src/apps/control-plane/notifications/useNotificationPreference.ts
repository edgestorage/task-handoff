import { useStorage } from "@vueuse/core";
import type { Ref } from "vue";

export function useNotificationPreference(userId: Ref<string | undefined>, key: "enabled" | "preview" | "banners" | "notifyWhenAway", initial: boolean) {
  return useStorage(() => `task-handoff.notifications.${userId.value ?? ""}.${key}`, initial, undefined,
    { writeDefaults: false, flush: "sync" });
}
