type ComposerInputLayoutElement = {
  clientHeight: number;
  scrollHeight: number;
  scrollTop: number;
  style: Pick<CSSStyleDeclaration, "height" | "overflowY">;
};

const BOTTOM_SCROLL_TOLERANCE_PX = 1;

export function composerInputOverflowsSingleRow(
  element: Pick<ComposerInputLayoutElement, "clientHeight" | "scrollHeight">,
  lineHeight: number,
) {
  if (element.clientHeight <= 0) return false;
  const tolerance = Number.isFinite(lineHeight) && lineHeight > 0
    ? Math.max(BOTTOM_SCROLL_TOLERANCE_PX, lineHeight / 2)
    : BOTTOM_SCROLL_TOLERANCE_PX;
  return element.scrollHeight > element.clientHeight + tolerance;
}

export function fitComposerInputHeight(element: ComposerInputLayoutElement, availableHeight: number) {
  const previousScrollTop = element.scrollTop;
  const previousMaxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
  const wasAtBottom = previousScrollTop >= previousMaxScrollTop - BOTTOM_SCROLL_TOLERANCE_PX;

  // Measuring auto height temporarily removes the scroll range. Preserve the
  // reader's position across that layout change instead of letting the browser
  // clamp scrollTop to zero.
  element.style.height = "auto";
  const nextHeight = Math.min(element.scrollHeight, availableHeight);
  element.style.height = `${nextHeight}px`;
  element.style.overflowY = element.scrollHeight > availableHeight ? "auto" : "hidden";

  const nextMaxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
  element.scrollTop = wasAtBottom
    ? nextMaxScrollTop
    : Math.min(previousScrollTop, nextMaxScrollTop);
}
