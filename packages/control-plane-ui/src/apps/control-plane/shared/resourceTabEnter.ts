const TAB_ENTER_WIDTH_MS = 180;
const TAB_ENTER_OPACITY_MS = 120;
const TAB_ENTER_EASING = "cubic-bezier(.2,.8,.2,1)";
const TAB_ENTER_GAP_PX = 2;
const TAB_ENTER_ANIMATION_IDS = new Set(["resource-tab-enter-width", "resource-tab-enter-opacity", "resource-tab-enter-margin"]);

export function cancelResourceTabEnter(element: Element) {
  if (!(element instanceof HTMLElement)) return;
  const targets = new Set<HTMLElement>([element]);
  const tab = element.querySelector<HTMLElement>(".session-tab-item");
  if (tab) targets.add(tab);
  for (const target of targets) {
    for (const animation of target.getAnimations()) {
      if (TAB_ENTER_ANIMATION_IDS.has(animation.id)) animation.cancel();
    }
  }
}

/**
 * Grow a newly opened tab by animating the tab item itself. Animating the
 * parent shell's max-width shears the full-size tab at a hard edge, while the
 * "+" new-tab surface grows as a complete rounded tab. Measuring the intrinsic
 * width and animating the item keeps both entrances on the same visual model.
 */
export function animateResourceTabEnter(element: Element) {
  if (!(element instanceof HTMLElement) || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const tab = element.querySelector<HTMLElement>(".session-tab-item");
  if (!tab) return;
  cancelResourceTabEnter(element);
  const width = tab.offsetWidth;
  if (width <= 0) return;
  const style = getComputedStyle(tab);
  tab.animate(
    [
      {
        width: "0px",
        minWidth: "0px",
        paddingInlineStart: "0px",
        paddingInlineEnd: "0px",
        transform: "translateX(-4px) scaleX(.94)",
      },
      {
        width: `${width}px`,
        minWidth: "0px",
        paddingInlineStart: style.paddingInlineStart,
        paddingInlineEnd: style.paddingInlineEnd,
        transform: "none",
      },
    ],
    { duration: TAB_ENTER_WIDTH_MS, easing: TAB_ENTER_EASING },
  ).id = "resource-tab-enter-width";
  tab.animate(
    [{ opacity: 0 }, { opacity: 1 }],
    { duration: TAB_ENTER_OPACITY_MS, easing: "ease" },
  ).id = "resource-tab-enter-opacity";
  element.animate(
    [
      { marginInlineStart: `-${TAB_ENTER_GAP_PX}px` },
      { marginInlineStart: "0px" },
    ],
    { duration: TAB_ENTER_WIDTH_MS, easing: TAB_ENTER_EASING },
  ).id = "resource-tab-enter-margin";
}
