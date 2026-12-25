import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

export const LIST_SIDEBAR_MIN_WIDTH = 240;

export type ResizablePaneOptions = {
  /** localStorage 键：记住用户拖出的列表栏宽度。 */
  widthStorageKey: string;
  /** localStorage 键：记住折叠状态。 */
  collapseStorageKey: string;
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
  /** 低于该断点时禁用拖拽，与窄屏下抽屉式列表保持一致。 */
  resizeDisabledQuery?: string;
  /** 工作区实际宽度低于该值时固定进入浮层模式；不传则保持原有按窗口断点行为。 */
  compactBreakpoint?: number;
  collapsedWidth?: string;
  animationMs?: number;
  overlayCloseDelayMs?: number;
};

/**
 * 「列表栏 + 内容区」两栏工作区的共用交互：拖拽改宽、点击折叠、折叠后悬停浮出。
 * 列表栏始终位于工作区左侧，宽度按指针相对工作区左边缘的位置计算。
 */
export function useResizablePane(options: ResizablePaneOptions) {
  const { widthStorageKey, collapseStorageKey, defaultWidth, minWidth, maxWidth } = options;
  const resizeDisabledQuery = options.resizeDisabledQuery ?? "(max-width: 800px)";
  const collapsedWidth = options.collapsedWidth ?? "11px";
  const animationMs = options.animationMs ?? 200;
  const overlayCloseDelayMs = options.overlayCloseDelayMs ?? 150;

  function storedWidth() {
    try {
      const value = Number(window.localStorage?.getItem(widthStorageKey) ?? defaultWidth);
      return Number.isFinite(value) ? Math.min(maxWidth, Math.max(minWidth, value)) : defaultWidth;
    } catch { return defaultWidth; }
  }
  function storedCollapsed() {
    try { return window.localStorage?.getItem(collapseStorageKey) === "collapsed"; } catch { return false; }
  }

  const paneEl = ref<HTMLElement>();
  const paneWidth = ref(storedWidth());
  const paneCollapsed = ref(storedCollapsed());
  const paneCompact = ref(false);
  const overlayMode = ref<"closed" | "hover" | "pinned">("closed");
  const paneOverlayOpen = computed(() => overlayMode.value !== "closed");
  const paneEffectiveCollapsed = computed(() => paneCompact.value || paneCollapsed.value);
  const paneVisible = computed(() => (paneCompact.value ? paneOverlayOpen.value : !paneCollapsed.value));
  const paneLayoutWidth = computed(() => (paneEffectiveCollapsed.value ? collapsedWidth : `${paneWidth.value}px`));
  const paneResizing = ref(false);
  const paneLayoutAnimating = ref(false);

  let resizingPointerId: number | undefined;
  let resizeMoved = false;
  let overlayCloseTimer: number | undefined;
  let layoutAnimationTimer: number | undefined;
  let paneResizeObserver: ResizeObserver | undefined;
  let hasMeasuredWidth = false;

  function updateCompactState() {
    if (options.compactBreakpoint === undefined || !paneEl.value) return;
    const width = paneEl.value.getBoundingClientRect().width;
    if (width <= 0) return;
    const compact = width < options.compactBreakpoint;
    const keepVisible = hasMeasuredWidth && compact && paneVisible.value;
    hasMeasuredWidth = true;
    if (paneCompact.value === compact) return;
    paneCompact.value = compact;
    setOverlayMode(keepVisible ? "pinned" : "closed");
    if (compact) stopResize();
  }

  function resizePane(event: PointerEvent) {
    if (!paneResizing.value || event.pointerId !== resizingPointerId || !paneEl.value) return;
    resizeMoved = true;
    paneWidth.value = Math.min(maxWidth, Math.max(minWidth, event.clientX - paneEl.value.getBoundingClientRect().left));
  }
  function stopResize(event?: PointerEvent) {
    if (event && resizingPointerId !== undefined && event.pointerId !== resizingPointerId) return;
    paneResizing.value = false;
    resizingPointerId = undefined;
    window.removeEventListener("pointermove", resizePane);
    window.removeEventListener("pointerup", stopResize);
    window.removeEventListener("pointercancel", stopResize);
  }
  function startResize(event: PointerEvent) {
    const resizeDisabled = options.compactBreakpoint === undefined
      ? window.matchMedia(resizeDisabledQuery).matches
      : paneCompact.value;
    if (resizeDisabled || !paneEl.value) return;
    paneResizing.value = true;
    resizeMoved = false;
    resizingPointerId = event.pointerId;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    window.addEventListener("pointermove", resizePane);
    window.addEventListener("pointerup", stopResize);
    window.addEventListener("pointercancel", stopResize);
  }
  function setCollapsed(collapsed: boolean) {
    if (paneCompact.value) {
      setOverlayMode(collapsed ? "closed" : "pinned");
      return;
    }
    paneCollapsed.value = collapsed;
    try { window.localStorage?.setItem(collapseStorageKey, collapsed ? "collapsed" : "expanded"); } catch { /* Local storage is optional. */ }
    if (!collapsed) closeOverlay();
  }
  function toggleVisibility() {
    setCollapsed(paneVisible.value);
  }
  /** 折叠/展开列表栏；刚刚拖拽过时不切换，避免拖到底误触折叠。 */
  function toggleCollapsed() {
    if (resizeMoved) { resizeMoved = false; return; }
    toggleVisibility();
  }
  function setOverlayMode(mode: typeof overlayMode.value) {
    if (overlayCloseTimer !== undefined) window.clearTimeout(overlayCloseTimer);
    overlayCloseTimer = undefined;
    overlayMode.value = mode;
  }
  function openOverlay() {
    if (!paneEffectiveCollapsed.value || overlayMode.value === "pinned") return;
    setOverlayMode("hover");
  }
  function closeOverlay() {
    setOverlayMode("closed");
  }
  function scheduleOverlayClose() {
    if (overlayMode.value !== "hover" || overlayCloseTimer !== undefined) return;
    overlayCloseTimer = window.setTimeout(closeOverlay, overlayCloseDelayMs);
  }
  function playLayoutAnimation() {
    if (layoutAnimationTimer !== undefined) window.clearTimeout(layoutAnimationTimer);
    paneLayoutAnimating.value = true;
    layoutAnimationTimer = window.setTimeout(() => {
      layoutAnimationTimer = undefined;
      paneLayoutAnimating.value = false;
    }, animationMs);
  }

  watch(paneWidth, (width) => { try { window.localStorage?.setItem(widthStorageKey, String(width)); } catch { /* Local storage may be unavailable in restricted browser contexts. */ } });
  watch(paneCollapsed, playLayoutAnimation, { flush: "sync" });
  watch(paneCompact, playLayoutAnimation, { flush: "sync" });

  onMounted(() => {
    if (options.compactBreakpoint === undefined) return;
    updateCompactState();
    if (typeof ResizeObserver !== "undefined" && paneEl.value) {
      paneResizeObserver = new ResizeObserver(updateCompactState);
      paneResizeObserver.observe(paneEl.value);
    } else {
      window.addEventListener("resize", updateCompactState);
    }
  });

  onBeforeUnmount(() => {
    stopResize();
    paneResizeObserver?.disconnect();
    window.removeEventListener("resize", updateCompactState);
    if (overlayCloseTimer !== undefined) window.clearTimeout(overlayCloseTimer);
    if (layoutAnimationTimer !== undefined) window.clearTimeout(layoutAnimationTimer);
  });

  return {
    paneEl,
    paneWidth,
    paneCollapsed,
    paneCompact,
    paneEffectiveCollapsed,
    paneVisible,
    paneLayoutWidth,
    paneResizing,
    paneOverlayOpen,
    paneLayoutAnimating,
    startResize,
    setCollapsed,
    toggleVisibility,
    toggleCollapsed,
    openOverlay,
    closeOverlay,
    scheduleOverlayClose,
  };
}
