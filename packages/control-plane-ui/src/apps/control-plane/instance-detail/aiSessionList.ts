import { computed, ref, type InjectionKey } from "vue";

type ListLayout = "initial" | "inline" | "floating" | "hidden" | "drawer";
export type AiSessionListController = ReturnType<typeof createAiSessionListController>;

export const aiSessionListKey: InjectionKey<AiSessionListController> = Symbol("ai-session-list");

export function createAiSessionListController() {
  const collapsed = ref(false);
  const layout = ref<ListLayout>("initial");
  const compact = computed(() => layout.value !== "initial" && layout.value !== "inline");
  const floating = computed(() => layout.value === "floating");
  const drawerOpen = computed({
    get: () => layout.value === "drawer",
    set(open: boolean) {
      if (compact.value && !floating.value) layout.value = open ? "drawer" : "hidden";
    },
  });
  const visible = computed(() => compact.value ? floating.value || drawerOpen.value : !collapsed.value);

  function updateWidth(width: number) {
    if (width <= 0) return;
    if (width > 920) layout.value = "inline";
    else if (!compact.value) layout.value = layout.value === "inline" && !collapsed.value ? "floating" : "hidden";
  }

  function dismiss() {
    if (compact.value) layout.value = "hidden";
  }

  function resetLayout() {
    layout.value = "initial";
  }

  function toggle() {
    if (compact.value) layout.value = visible.value ? "hidden" : "drawer";
    else collapsed.value = !collapsed.value;
  }

  return { collapsed, compact, floating, drawerOpen, visible, updateWidth, dismiss, resetLayout, toggle };
}
