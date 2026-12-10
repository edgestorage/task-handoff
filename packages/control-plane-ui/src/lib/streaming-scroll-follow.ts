export interface ScrollViewport {
  clientHeight: number;
  scrollHeight: number;
  scrollTop: number;
  scrollTo?: (options: ScrollToOptions) => void;
}

export interface StreamingScrollFollowOptions {
  cancelFrame?: (handle: number) => void;
  onAutoScrollingChange?: (autoScrolling: boolean) => void;
  onFollowingChange?: (following: boolean) => void;
  requestFrame?: (callback: FrameRequestCallback) => number;
  threshold?: number;
}

export const STREAMING_SCROLL_FOLLOW_THRESHOLD = 48;
const BOTTOM_RESTORE_EPSILON = 2;

export function distanceFromBottom(viewport: ScrollViewport) {
  return Math.max(0, viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop);
}

export function createStreamingScrollFollow(
  getViewport: () => ScrollViewport | undefined,
  options: StreamingScrollFollowOptions = {},
) {
  const threshold = options.threshold ?? STREAMING_SCROLL_FOLLOW_THRESHOLD;
  const requestFrame = options.requestFrame ?? requestAnimationFrame;
  const cancelFrame = options.cancelFrame ?? cancelAnimationFrame;
  let following = true;
  let autoScrolling = false;
  let frame: number | undefined;
  let manuallyPaused = false;
  let followsLayoutCorrections = false;
  let restoreOnBottom = false;
  let movedAwayAfterManualPause = false;
  let observedScrollHeight: number | undefined;
  let observedDistance: number | undefined;
  const smoothApproachDistance = 1600;

  function setFollowing(value: boolean) {
    if (following === value) return;
    following = value;
    options.onFollowingChange?.(value);
  }

  function setAutoScrolling(value: boolean) {
    if (autoScrolling === value) return;
    autoScrolling = value;
    options.onAutoScrollingChange?.(value);
  }

  function cancelAutomaticScroll() {
    if (frame !== undefined) cancelFrame(frame);
    frame = undefined;
    const viewport = getViewport();
    if (autoScrolling && viewport?.scrollTo) {
      viewport.scrollTo({ top: viewport.scrollTop, behavior: "auto" });
    }
    setAutoScrolling(false);
  }

  function handleScroll() {
    const viewport = getViewport();
    if (!viewport) return;
    const previousScrollHeight = observedScrollHeight;
    const previousDistance = observedDistance;
    const contentGrew = observedScrollHeight !== undefined
      && viewport.scrollHeight > observedScrollHeight + 0.25;
    observedScrollHeight = viewport.scrollHeight;
    const distance = distanceFromBottom(viewport);
    observedDistance = distance;
    if (manuallyPaused) {
      const distance = distanceFromBottom(viewport);
      if (distance > 0.5) movedAwayAfterManualPause = true;
      if (distance <= BOTTOM_RESTORE_EPSILON && (movedAwayAfterManualPause || restoreOnBottom && (observedDistance ?? distance) <= BOTTOM_RESTORE_EPSILON)) {
        manuallyPaused = false;
        restoreOnBottom = false;
        movedAwayAfterManualPause = false;
        setFollowing(true);
      } else {
        setFollowing(false);
      }
      return;
    }
    if (following && !autoScrolling && contentGrew) {
      const contentGrowth = Math.max(0, viewport.scrollHeight - (previousScrollHeight || viewport.scrollHeight));
      const expectedDistance = (previousDistance || 0) + contentGrowth;
      if (distance > expectedDistance + 1 && !followsLayoutCorrections) {
        setFollowing(false);
        return;
      }
      viewport.scrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      observedDistance = 0;
      return;
    }
    if (autoScrolling) {
      if (distanceFromBottom(viewport) <= threshold) setAutoScrolling(false);
      return;
    }
    if (distance > threshold) followsLayoutCorrections = false;
    setFollowing(distanceFromBottom(viewport) <= threshold);
  }

  function scheduleFollow() {
    if (!following || frame !== undefined) return;
    frame = requestFrame(() => {
      frame = undefined;
      const viewport = getViewport();
      if (!viewport || !following) return;
      observedScrollHeight = viewport.scrollHeight;
      if (viewport.scrollTo) {
        const maxScrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
        if (maxScrollTop - viewport.scrollTop > smoothApproachDistance) {
          viewport.scrollTop = Math.max(0, maxScrollTop - smoothApproachDistance);
        }
        viewport.scrollTo({ top: viewport.scrollHeight, behavior: "smooth" });
        if (distanceFromBottom(viewport) <= threshold) setAutoScrolling(false);
      } else {
        viewport.scrollTop = viewport.scrollHeight;
        setAutoScrolling(false);
      }
      observedDistance = distanceFromBottom(viewport);
    });
  }

  function maintainLatest() {
    if (!following) return;
    if (autoScrolling) {
      scheduleFollow();
      return;
    }
    const viewport = getViewport();
    if (!viewport) return;
    observedScrollHeight = viewport.scrollHeight;
    viewport.scrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    observedDistance = 0;
  }

  function followLatest() {
    manuallyPaused = false;
    followsLayoutCorrections = true;
    restoreOnBottom = false;
    movedAwayAfterManualPause = false;
    setFollowing(true);
    setAutoScrolling(true);
    scheduleFollow();
  }

  function jumpLatest() {
    cancelAutomaticScroll();
    manuallyPaused = false;
    followsLayoutCorrections = true;
    restoreOnBottom = false;
    movedAwayAfterManualPause = false;
    setFollowing(true);
    const viewport = getViewport();
    if (!viewport) return;
    observedScrollHeight = viewport.scrollHeight;
    viewport.scrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    observedDistance = 0;
  }

  function pauseFollowing(manual = false) {
    followsLayoutCorrections = false;
    cancelAutomaticScroll();
    const viewport = getViewport();
    if (viewport) {
      observedScrollHeight = viewport.scrollHeight;
      observedDistance = distanceFromBottom(viewport);
    }
    if (manual) {
      if (viewport && distanceFromBottom(viewport) <= BOTTOM_RESTORE_EPSILON) {
        manuallyPaused = false;
        restoreOnBottom = false;
        movedAwayAfterManualPause = false;
        setFollowing(true);
        return;
      }
      manuallyPaused = true;
      restoreOnBottom = true;
      movedAwayAfterManualPause = Boolean(viewport && distanceFromBottom(viewport) > 0.5);
      setFollowing(false);
      return;
    }
    setFollowing(Boolean(viewport && distanceFromBottom(viewport) <= threshold));
  }

  function stopFollowing() {
    cancelAutomaticScroll();
    manuallyPaused = true;
    followsLayoutCorrections = false;
    restoreOnBottom = false;
    movedAwayAfterManualPause = false;
    setFollowing(false);
  }

  function dispose() {
    cancelAutomaticScroll();
  }

  return {
    dispose,
    followLatest,
    handleScroll,
    isAutoScrolling: () => autoScrolling,
    isFollowing: () => following,
    jumpLatest,
    notifyContentResize: maintainLatest,
    pauseFollowing,
    stopFollowing,
  };
}
