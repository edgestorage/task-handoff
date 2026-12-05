import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import {
  canUseDesktopZoom,
  changeDesktopZoom,
  getDesktopZoomState,
  onDesktopZoomChanged,
  type DesktopZoomAction,
  type DesktopZoomState,
} from "../../../lib/desktopBridge";

export function useControlPlaneZoom() {
  const available = canUseDesktopZoom();
  const state = ref<DesktopZoomState>();
  const draftLevel = ref(0);
  const ready = ref(false);
  const busy = ref(false);
  let unsubscribe: (() => void) | undefined;

  function applyState(next: DesktopZoomState) {
    state.value = next;
    draftLevel.value = next.level;
    ready.value = true;
  }

  onMounted(async () => {
    if (!available) return;
    unsubscribe = onDesktopZoomChanged(applyState);
    try {
      const result = await getDesktopZoomState();
      if (result.ok) applyState(result);
    } catch {
      return;
    }
  });

  onBeforeUnmount(() => unsubscribe?.());

  const previewFactor = computed(() => {
    const current = state.value;
    if (!current) return 1;
    return current.factor * current.factorStep ** ((draftLevel.value - current.level) / current.step);
  });

  function previewZoom(level: number) {
    const current = state.value;
    if (!current || busy.value || !Number.isFinite(level)) return;
    draftLevel.value = Math.min(current.maxLevel, Math.max(current.minLevel, level));
  }

  async function change(action: DesktopZoomAction) {
    if (!available || busy.value) return;
    busy.value = true;
    try {
      const result = await changeDesktopZoom(action);
      if (result.ok) applyState(result);
    } catch {
      return;
    } finally {
      busy.value = false;
    }
  }

  async function commitZoom(level: number) {
    previewZoom(level);
    if (!ready.value || !state.value) return;
    await change({ type: "set", level: draftLevel.value });
  }

  return {
    available,
    busy,
    ready,
    percent: computed(() => Math.round(previewFactor.value * 100)),
    level: computed(() => draftLevel.value),
    minLevel: computed(() => state.value?.minLevel ?? 0),
    maxLevel: computed(() => state.value?.maxLevel ?? 0),
    step: computed(() => state.value?.step ?? 1),
    previewZoom,
    commitZoom,
    resetZoom: () => change("reset"),
  };
}
