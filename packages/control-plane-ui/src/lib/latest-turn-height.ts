export function createLatestTurnHeightBuffer(initialHeight = 0) {
  let reservedHeight = initialHeight;
  let actualHeight = 0;
  let maxRetainedSlack = Math.max(100, initialHeight);

  function observe(content: HTMLElement, measure: () => void) {
    const viewport = content.closest<HTMLElement>("[data-task-handoff-scroll-viewport]");
    const composer = viewport?.closest(".session-ai-detail")?.querySelector<HTMLElement>(":scope > .session-ai-compose-stack");
    let scrollTimer: ReturnType<typeof setTimeout> | undefined;

    function reclaimHiddenSlack() {
      scrollTimer = undefined;
      if (!viewport || reservedHeight <= actualHeight) return;
      const view = viewport.getBoundingClientRect();
      const bottom = Math.min(view.bottom, composer?.getBoundingClientRect().top ?? view.bottom);
      if (bottom <= view.top) return;
      const bounds = content.getBoundingClientRect();
      const height = Math.ceil(bounds.height);
      const start = Math.max(view.top, bounds.top + height);
      const end = Math.min(bottom, bounds.top + reservedHeight);
      const next = height + Math.ceil(Math.max(0, end - start));
      if (next >= reservedHeight) return;
      reservedHeight = next;
      measure();
    }

    function onScroll() {
      if (scrollTimer !== undefined || reservedHeight <= actualHeight) return;
      scrollTimer = setTimeout(reclaimHiddenSlack, 80);
    }

    const observer = new ResizeObserver(() => {
      const availableHeight = composer?.offsetTop ?? viewport?.clientHeight ?? 0;
      maxRetainedSlack = Math.max(100, availableHeight * 0.75);
      measure();
    });
    observer.observe(content);
    if (viewport) observer.observe(viewport);
    if (composer) observer.observe(composer);
    viewport?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      clearTimeout(scrollTimer);
      viewport?.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }

  function update(contentHeight: number, enabled = true) {
    actualHeight = Math.max(0, Math.ceil(contentHeight));
    if (!enabled) {
      reservedHeight = 0;
      return 0;
    }
    if (actualHeight >= reservedHeight || reservedHeight - actualHeight > maxRetainedSlack) {
      reservedHeight = actualHeight;
    }
    return reservedHeight;
  }

  function reset() {
    reservedHeight = 0;
  }

  return { reset, update, observe };
}

export function observeLatestTurnHeight(
  row: HTMLElement,
  content: HTMLElement,
  options: {
    entering: boolean;
    initialHeight?: number;
    canAnimateGrowth: () => boolean;
    onAnimating: (active: boolean) => void;
  },
) {
  const initialHeight = options.entering ? options.initialHeight ?? 0 : 0;
  const buffer = createLatestTurnHeightBuffer(initialHeight);
  let target: number | undefined;
  let width: number | undefined;
  let animation: Animation | undefined;
  let entering = options.entering;

  function settle() {
    entering = false;
    if (!animation) return;
    animation.cancel();
    animation = undefined;
    row.style.removeProperty("overflow");
    row.classList.remove("is-turn-entering");
    options.onAnimating(false);
  }

  function measure() {
    const bounds = content.getBoundingClientRect();
    const resized = width !== undefined && width !== bounds.width;
    width = bounds.width;
    const previous = target;
    if (resized) buffer.reset();
    const next = buffer.update(bounds.height);
    if (!resized && previous === next) return;
    const from = animation ? row.getBoundingClientRect().height : previous ?? initialHeight;
    target = next;
    row.style.minHeight = `${next}px`;
    const enteringIntoSlack = entering && previous === undefined && initialHeight > 0;
    if (resized || (previous === undefined && !entering) || (Math.abs(next - from) < 1 && !enteringIntoSlack)
      || !row.animate || (next > from && !options.canAnimateGrowth())
      || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      settle();
      return;
    }
    if (animation) animation.cancel();
    else {
      options.onAnimating(true);
      row.style.overflow = "clip";
      if (entering) row.classList.add("is-turn-entering");
    }
    const duration = entering ? 280 : next < from ? 220 : next - from <= 32 ? 100 : 180;
    const current = row.animate([
      { height: `${from}px`, minHeight: "0px" },
      { height: `${next}px`, minHeight: "0px" },
    ], { duration, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" });
    animation = current;
    current.onfinish = () => {
      if (animation === current) settle();
    };
  }

  measure();
  const stopObserving = buffer.observe(content, measure);
  return {
    row,
    measure,
    settle,
    dispose() {
      stopObserving();
      settle();
      row.style.removeProperty("min-height");
    },
  };
}
