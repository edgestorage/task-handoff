import type { FloatingPanelMode } from "../floatingPanelMotion";

export const FLOATING_DOCK_MINIMIZED_STORAGE_KEY = "task-handoff.control-plane.ai-board.floating-dock-minimized";

type FloatingDockStorage = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): FloatingDockStorage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

export function readFloatingDockMinimized(storage = browserStorage()): boolean {
  try {
    return storage?.getItem(FLOATING_DOCK_MINIMIZED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function persistFloatingDockMinimized(minimized: boolean, storage = browserStorage()): void {
  try {
    storage?.setItem(FLOATING_DOCK_MINIMIZED_STORAGE_KEY, String(minimized));
  } catch {
    // Storage can be unavailable in restricted browser contexts; the current state still applies.
  }
}

export function initialFloatingDockMode(storage = browserStorage()): FloatingPanelMode {
  return readFloatingDockMinimized(storage) ? "minimized" : "expanded";
}

export function initialFloatingDockOnlyMode(storage = browserStorage()): FloatingPanelMode {
  return readFloatingDockMinimized(storage) ? "minimized" : "composer";
}
