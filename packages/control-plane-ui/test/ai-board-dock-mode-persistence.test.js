import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  FLOATING_DOCK_MINIMIZED_STORAGE_KEY,
  initialFloatingDockMode,
  initialFloatingDockOnlyMode,
  persistFloatingDockMinimized,
  readFloatingDockMinimized,
} from "../src/apps/control-plane/ai-board/floatingDockMode.ts";

const board = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionBoardView.vue", import.meta.url), "utf8");

function memoryStorage(initial = new Map()) {
  return {
    values: initial,
    getItem(key) {
      return initial.get(key) ?? null;
    },
    setItem(key, value) {
      initial.set(key, value);
    },
  };
}

test("floating dock minimized state persists as one localStorage boolean", () => {
  const storage = memoryStorage();
  assert.equal(initialFloatingDockMode(storage), "expanded");

  persistFloatingDockMinimized(true, storage);
  assert.equal(storage.values.get(FLOATING_DOCK_MINIMIZED_STORAGE_KEY), "true");
  assert.equal(readFloatingDockMinimized(storage), true);
  assert.equal(initialFloatingDockMode(storage), "minimized");

  persistFloatingDockMinimized(false, storage);
  assert.equal(storage.values.get(FLOATING_DOCK_MINIMIZED_STORAGE_KEY), "false");
  assert.equal(readFloatingDockMinimized(storage), false);
  assert.equal(initialFloatingDockMode(storage), "expanded");
});

test("floating dock mode persistence tolerates unavailable storage", () => {
  const throwingStorage = {
    getItem() {
      throw new Error("storage unavailable");
    },
    setItem() {
      throw new Error("storage unavailable");
    },
  };
  assert.equal(readFloatingDockMinimized(throwingStorage), false);
  assert.equal(initialFloatingDockMode(throwingStorage), "expanded");
  assert.doesNotThrow(() => persistFloatingDockMinimized(true, throwingStorage));
});

test("dock-only floating panels start collapsed while the full board keeps expanded details", () => {
  const storage = memoryStorage();
  assert.equal(initialFloatingDockMode(storage), "expanded");
  assert.equal(initialFloatingDockOnlyMode(storage), "composer");

  persistFloatingDockMinimized(true, storage);
  assert.equal(initialFloatingDockMode(storage), "minimized");
  assert.equal(initialFloatingDockOnlyMode(storage), "minimized");
});

test("AI board restores and saves the floating dock minimized state without resetting dock-only sessions", () => {
  assert.match(board, /const detailMode = ref<FloatingPanelMode>\(\s*props\.dockOnly \? initialFloatingDockOnlyMode\(\) : initialFloatingDockMode\(\),\s*\);/);
  assert.match(board, /watch\(detailMode, \(mode\) => persistFloatingDockMinimized\(mode === "minimized"\), \{ flush: "sync" \}\);/);
  assert.match(board, /watch\(\[\(\) => props\.dockOnly, dockSessionKey, allCards\], \(\[dockOnly, key\]\) => \{[\s\S]*?selectedCardKey\.value = key;[\s\S]*?if \(detailMode\.value !== "minimized"\) detailMode\.value = "composer";/);
});
