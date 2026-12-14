type Bounds = Pick<DOMRect, "left" | "top" | "width" | "height">;

export type FloatingPanelMode = "expanded" | "composer" | "minimized";

export function floatingPanelFrames(panel: Bounds, target: Bounds, baseTransform = "none") {
  const horizontal = target.left + target.width / 2 - panel.left - panel.width / 2;
  const vertical = target.top + target.height / 2 - panel.top - panel.height / 2;
  const bend = Math.min(148, Math.abs(vertical) * 0.18, panel.width * 0.27, Math.abs(horizontal) / 4 + 48) * (horizontal < 0 ? 1 : -1);
  const tilt = Math.max(-10, Math.min(10, -horizontal / 36));
  const anchor = baseTransform === "none" ? "" : `${baseTransform} `;
  return Array.from({ length: 33 }, (_, index) => {
    const offset = index / 32;
    const travel = offset ** 2 * (1 + 2 * offset * (1 - offset));
    const arc = 4 * travel * (1 - travel);
    const shrink = (travel + 1 - (1 - offset ** 2) ** 3) / 2;
    const width = panel.width + (target.width - panel.width) * shrink;
    const height = panel.height + (target.height - panel.height) * travel;
    const deltaX = horizontal * travel + bend * arc;
    const deltaY = vertical * travel;
    const left = panel.left + (panel.width - width) / 2 + deltaX;
    const top = panel.top + (panel.height - height) / 2 + deltaY;
    const pull = arc ? ` perspective(480px) rotateX(${arc * 14}deg) skewX(${arc * tilt}deg)` : "";
    const blend = Math.max(0, Math.min(1, (offset - 0.25) / 0.4375));
    const shellOpacity = blend * blend * (3 - 2 * blend);
    return {
      shell: {
        offset, width: `${width}px`, height: `${height}px`, transform: `translate3d(${left}px, ${top}px, 0)${pull}`,
        borderRadius: `${20 - 14 * shrink}px`, opacity: shellOpacity * Math.min(1, (1 - travel) * 16),
      },
      panel: {
        offset, opacity: 1 - shellOpacity, visibility: "visible", pointerEvents: "none",
        transform: `${anchor}translate3d(${deltaX}px, ${deltaY}px, 0)${pull} scale(${width / panel.width}, ${height / panel.height})`,
      },
    };
  });
}
