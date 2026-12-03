import { onBeforeUnmount, onMounted, ref, toValue, watch, type MaybeRefOrGetter } from "vue";

export type StickyGroupLayout = {
  key: string;
  top: number;
  bottom: number;
  headerHeight: number;
};

export type UseStickyGroupHeadersOptions = {
  root: MaybeRefOrGetter<HTMLElement | undefined>;
  viewportSelector: string;
  contentSelector: string;
  groupSelector: string;
  headerSelector: string;
  keyDataset: string;
};

const EDGE_EPSILON = 0.5;

export function stickyGroupKeyAt(groups: readonly StickyGroupLayout[], scrollTop: number) {
  if (scrollTop <= EDGE_EPSILON) return "";
  let low = 0;
  let high = groups.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (groups[middle].top < scrollTop - EDGE_EPSILON) low = middle + 1;
    else high = middle;
  }
  const group = groups[low - 1];
  if (!group || group.bottom <= scrollTop + EDGE_EPSILON) return "";
  if (group.bottom - group.top <= group.headerHeight + EDGE_EPSILON) return "";
  return group.key;
}

export function useStickyGroupHeaders(options: UseStickyGroupHeadersOptions) {
  const activeKey = ref("");
  let groups: StickyGroupLayout[] = [];
  let viewport: HTMLElement | undefined;
  let content: HTMLElement | undefined;
  let measureFrame = 0;
  let resizeObserver: ResizeObserver | undefined;
  let groupResizeObserver: ResizeObserver | undefined;
  let mutationObserver: MutationObserver | undefined;
  let observedLayoutElements = new Set<HTMLElement>();

  function updateActiveKey() {
    const nextKey = viewport ? stickyGroupKeyAt(groups, viewport.scrollTop) : "";
    if (activeKey.value !== nextKey) activeKey.value = nextKey;
  }

  function measure() {
    if (!viewport || !content) {
      groups = [];
      updateActiveKey();
      return;
    }
    const viewportTop = viewport.getBoundingClientRect().top;
    const scrollTop = viewport.scrollTop;
    const nextGroups: StickyGroupLayout[] = [];
    const layoutElements: HTMLElement[] = [];
    for (const group of content.querySelectorAll<HTMLElement>(options.groupSelector)) {
      const key = group.dataset[options.keyDataset];
      const header = group.querySelector<HTMLElement>(options.headerSelector);
      if (!key || !header) continue;
      const bounds = group.getBoundingClientRect();
      nextGroups.push({
        key,
        top: bounds.top - viewportTop + scrollTop,
        bottom: bounds.bottom - viewportTop + scrollTop,
        headerHeight: header.getBoundingClientRect().height,
      });
      layoutElements.push(group, header);
    }
    groups = nextGroups;
    syncLayoutResizeTargets(layoutElements);
    updateActiveKey();
  }

  function syncLayoutResizeTargets(elements: HTMLElement[]) {
    if (!groupResizeObserver) return;
    const nextElements = new Set(elements);
    for (const element of observedLayoutElements) {
      if (!nextElements.has(element)) groupResizeObserver.unobserve(element);
    }
    for (const element of nextElements) {
      if (!observedLayoutElements.has(element)) groupResizeObserver.observe(element);
    }
    observedLayoutElements = nextElements;
  }

  function scheduleMeasure() {
    if (measureFrame) return;
    measureFrame = requestAnimationFrame(() => {
      measureFrame = 0;
      measure();
    });
  }

  function detach() {
    viewport?.removeEventListener("scroll", updateActiveKey);
    viewport = undefined;
    content = undefined;
    groups = [];
    observedLayoutElements = new Set();
    resizeObserver?.disconnect();
    resizeObserver = undefined;
    groupResizeObserver?.disconnect();
    groupResizeObserver = undefined;
    mutationObserver?.disconnect();
    mutationObserver = undefined;
    activeKey.value = "";
  }

  function bind() {
    const root = toValue(options.root);
    const nextViewport = root?.querySelector<HTMLElement>(options.viewportSelector);
    const nextContent = nextViewport?.querySelector<HTMLElement>(options.contentSelector);
    if (nextViewport === viewport && nextContent === content) {
      if (nextViewport) scheduleMeasure();
      return;
    }
    detach();
    viewport = nextViewport;
    content = nextContent;
    if (!viewport || !content) return;
    viewport.addEventListener("scroll", updateActiveKey, { passive: true });
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(scheduleMeasure);
      resizeObserver.observe(viewport);
      resizeObserver.observe(content);
      groupResizeObserver = new ResizeObserver(scheduleMeasure);
    }
    if (typeof MutationObserver !== "undefined") {
      mutationObserver = new MutationObserver(scheduleMeasure);
      mutationObserver.observe(content, { childList: true });
    }
    measure();
  }

  onMounted(bind);
  watch(() => toValue(options.root), bind, { flush: "post" });
  onBeforeUnmount(() => {
    if (measureFrame) cancelAnimationFrame(measureFrame);
    measureFrame = 0;
    detach();
  });

  return { activeKey, measure: scheduleMeasure };
}
