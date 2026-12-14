export const dockPositions = ["left", "center", "right"] as const;
export type DockPosition = typeof dockPositions[number];

export function readDockPosition(value: unknown): DockPosition {
  return value === "left" || value === "right" ? value : "center";
}

export function nearestDockPosition(offset: number, travel: number): DockPosition {
  if (offset < travel / 4) return "left";
  if (offset > travel * 3 / 4) return "right";
  return "center";
}

export function dockWidthChange(position: DockPosition, edge: "left" | "right", distance: number) {
  if (position === edge) return 0;
  const change = edge === "left" ? -distance : distance;
  return position === "center" ? change * 2 : change;
}
