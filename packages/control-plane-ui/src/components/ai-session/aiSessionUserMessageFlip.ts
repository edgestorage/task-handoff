const BLOCK_SELECTOR = ".ai-session-user-message-block";
const animations = new WeakMap<HTMLElement, Animation>();

export function captureAiSessionUserMessagePositions(root: HTMLElement | undefined) {
  const positions = new Map<string, number>();
  if (!root) return positions;
  for (const block of root.querySelectorAll<HTMLElement>(BLOCK_SELECTOR)) {
    animations.get(block)?.cancel();
    animations.delete(block);
    const id = block.dataset.userMessageId;
    if (id) positions.set(id, block.getBoundingClientRect().top);
  }
  return positions;
}

export function animateAiSessionUserMessagePositions(
  root: HTMLElement | undefined,
  previous: ReadonlyMap<string, number>,
) {
  if (!root || !previous.size || typeof Element === "undefined") return;
  for (const block of root.querySelectorAll<HTMLElement>(BLOCK_SELECTOR)) {
    const id = block.dataset.userMessageId;
    const previousTop = id ? previous.get(id) : undefined;
    if (previousTop === undefined) continue;
    const offset = previousTop - block.getBoundingClientRect().top;
    if (Math.abs(offset) < 0.5) continue;
    animations.get(block)?.cancel();
    const animation = block.animate(
      [
        { transform: `translateY(${offset}px)` },
        { transform: "translateY(0)" },
      ],
      { duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "both" },
    );
    animations.set(block, animation);
    void animation.finished.then(() => {
      if (animations.get(block) !== animation) return;
      animations.delete(block);
      animation.cancel();
    }).catch(() => undefined);
  }
}
