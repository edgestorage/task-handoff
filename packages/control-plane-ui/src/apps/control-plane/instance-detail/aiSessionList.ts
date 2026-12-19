import { computed, ref, type ComputedRef, type InjectionKey, type Ref } from "vue";

export type AiSessionListController = {
  collapsed: Ref<boolean>;
  compact: Ref<boolean>;
  overlayOpen: Ref<boolean>;
  visible: ComputedRef<boolean>;
  toggle: () => void;
};

export const aiSessionListKey: InjectionKey<AiSessionListController> = Symbol("ai-session-list");

export function createAiSessionListController(): AiSessionListController {
  const collapsed = ref(false);
  const compact = ref(false);
  const overlayOpen = ref(false);
  const visible = computed(() => compact.value ? overlayOpen.value : !collapsed.value);

  function toggle() {
    if (compact.value) overlayOpen.value = !overlayOpen.value;
    else collapsed.value = !collapsed.value;
  }

  return { collapsed, compact, overlayOpen, visible, toggle };
}
