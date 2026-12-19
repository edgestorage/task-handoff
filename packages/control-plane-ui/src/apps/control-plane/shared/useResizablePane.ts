import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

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
  const paneEffectiveCollapsed = computed(() => paneCompact.value || paneCollapsed.value);
  const paneVisible = computed(() => (paneCompact.value ? paneOverlayOpen.value : !paneCollapsed.value));
  const paneLayoutWidth = computed(() => (paneEffectiveCollapsed.value ? collapsedWidth : `${paneWidth.value}px`));
  const paneResizing = ref(false);
  const paneOverlayOpen = ref(false);
  const paneLayoutAnimating = ref(false);

  let resizingPointerId: number | undefined;
  let resizeMoved = false;
  let overlayCloseTimer: number | undefined;
  let layoutAnimationTimer: number | undefined;
  let paneResizeObserver: ResizeObserver | undefined;

  function updateCompactState() {
    if (options.compactBreakpoint === undefined || !paneEl.value) {
      paneCompact.value = false;
      return;
    }
    const width = paneEl.value.getBoundingClientRect().width;
    const compact = width > 0 && width < options.compactBreakpoint;
    if (paneCompact.value === compact) return;
    paneCompact.value = compact;
    paneOverlayOpen.value = false;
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
      if (collapsed) closeOverlay();
      else openOverlay();
      return;
    }
    paneCollapsed.value = collapsed;
    try { window.localStorage?.setItem(collapseStorageKey, collapsed ? "collapsed" : "expanded"); } catch { /* Local storage is optional. */ }
    if (!collapsed) paneOverlayOpen.value = false;
  }
  function toggleVisibility() {
    if (paneCompact.value) {
      if (paneOverlayOpen.value) closeOverlay();
      else openOverlay();
      return;
    }
    setCollapsed(!paneCollapsed.value);
  }
  /** 折叠/展开列表栏；刚刚拖拽过时不切换，避免拖到底误触折叠。 */
  function toggleCollapsed() {
    if (resizeMoved) { resizeMoved = false; return; }
    toggleVisibility();
  }
  function clearOverlayCloseTimer() {
    if (overlayCloseTimer !== undefined) window.clearTimeout(overlayCloseTimer);
    overlayCloseTimer = undefined;
  }
  function openOverlay() {
    if (!paneEffectiveCollapsed.value) return;
    clearOverlayCloseTimer();
    paneOverlayOpen.value = true;
  }
  function closeOverlay() {
    clearOverlayCloseTimer();
    paneOverlayOpen.value = false;
  }
  function scheduleOverlayClose() {
    if (!paneEffectiveCollapsed.value) return;
    if (overlayCloseTimer !== undefined) window.clearTimeout(overlayCloseTimer);
    overlayCloseTimer = window.setTimeout(() => {
      paneOverlayOpen.value = false;
      overlayCloseTimer = undefined;
    }, overlayCloseDelayMs);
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
