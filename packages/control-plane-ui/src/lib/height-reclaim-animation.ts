export const HEIGHT_RECLAIM_DURATION_MS = 220;
export const HEIGHT_RECLAIM_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

export function animateHeightReclaim(
  element: HTMLElement | undefined,
  fromHeight: number,
  toHeight: number,
  options: { reducedMotion?: boolean } = {},
): Animation | undefined {
  if (!element || options.reducedMotion || toHeight >= fromHeight || typeof element.animate !== "function") {
    return undefined;
  }
  const clamp = (value: number) => Math.max(0, value);
  return element.animate(
    [{ minHeight: `${clamp(fromHeight)}px` }, { minHeight: `${clamp(toHeight)}px` }],
    { duration: HEIGHT_RECLAIM_DURATION_MS, easing: HEIGHT_RECLAIM_EASING, fill: "both" },
  );
}
