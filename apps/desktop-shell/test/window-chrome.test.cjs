const assert = require("node:assert/strict");
const test = require("node:test");
const {
  applyWindowChromeMetrics,
  childWindowChromeMetrics,
  desktopTitleBarOptions,
  desktopWindowBackgroundColor,
  desktopWindowChromeMode,
  keepMacOSWindowControlsAnchored,
  mainWindowChromeMetrics,
  resolveWindowChromeTheme,
  windowsTitleBarOverlayOptions,
} = require("../src/window-chrome.cjs");

test("main window chrome metrics follow the renderer header density", () => {
  assert.equal(mainWindowChromeMetrics(undefined), undefined);
  assert.equal(mainWindowChromeMetrics("unknown"), undefined);
  assert.deepEqual(mainWindowChromeMetrics("compact-window"), {
    height: 42,
    trafficLightPosition: { x: 16, y: 14 },
  });
  assert.deepEqual(mainWindowChromeMetrics("compact"), {
    height: 44,
    trafficLightPosition: { x: 16, y: 15 },
  });
  assert.deepEqual(mainWindowChromeMetrics("normal"), {
    height: 56,
    trafficLightPosition: { x: 16, y: 21 },
  });
});

test("compact window uses 42px independently of the standard window header preference", () => {
  for (const density of ["compact", "normal"]) {
    const heights = [];
    const offsets = [];
    let zoom = 1;
    const targetWindow = {
      webContents: { getZoomFactor: () => zoom },
      setTitleBarOverlay: ({ height }) => heights.push(height),
      setWindowButtonPosition: (position) => offsets.push(position.y),
    };
    const apply = (mode) => {
      const metrics = mainWindowChromeMetrics(mode);
      applyWindowChromeMetrics(targetWindow, metrics, { platform: "win32" });
      applyWindowChromeMetrics(targetWindow, metrics, { platform: "darwin" });
    };
    apply(density);
    apply("compact-window");
    zoom = 1.05;
    apply("compact-window");
    zoom = 1;
    apply(density);
    const standardHeight = density === "compact" ? 44 : 56;
    const standardOffset = density === "compact" ? 15 : 21;
    assert.deepEqual(heights, [standardHeight, 42, 44, standardHeight]);
    assert.deepEqual(offsets, [standardOffset, 14, 15, standardOffset]);
  }
});

test("compact density repositions macOS traffic lights", () => {
  const positions = [];
  applyWindowChromeMetrics({
    webContents: { getZoomFactor: () => 1 },
    setWindowButtonPosition: (position) => positions.push(position),
  }, mainWindowChromeMetrics("compact"), { platform: "darwin" });
  assert.deepEqual(positions, [{ x: 16, y: 15 }]);
});

test("macOS re-applies the configured traffic light position after window resizes", () => {
  const listeners = new Map();
  const positions = [];
  const targetWindow = {
    on: (event, listener) => listeners.set(event, listener),
    isDestroyed: () => false,
    isFullScreen: () => false,
    getWindowButtonPosition: () => ({ x: 16, y: 15 }),
    setWindowButtonPosition: (position) => positions.push(position),
  };
  keepMacOSWindowControlsAnchored(targetWindow, "darwin");
  listeners.get("resize")();
  assert.deepEqual(positions, [{ x: 16, y: 15 }]);
});

test("macOS resize anchoring skips fullscreen windows and non-macOS platforms", () => {
  const listeners = new Map();
  const positions = [];
  const targetWindow = {
    on: (event, listener) => listeners.set(event, listener),
    isDestroyed: () => false,
    isFullScreen: () => true,
    getWindowButtonPosition: () => ({ x: 16, y: 15 }),
    setWindowButtonPosition: (position) => positions.push(position),
  };
  keepMacOSWindowControlsAnchored(targetWindow, "darwin");
  listeners.get("resize")();
  assert.deepEqual(positions, []);

  const windowsListeners = new Map();
  keepMacOSWindowControlsAnchored({
    on: (event, listener) => windowsListeners.set(event, listener),
  }, "win32");
  assert.equal(windowsListeners.size, 0);
});

test("compact density resizes Windows native caption controls", () => {
  const overlays = [];
  applyWindowChromeMetrics({
    webContents: { getZoomFactor: () => 1 },
    setTitleBarOverlay: (options) => overlays.push(options),
  }, mainWindowChromeMetrics("compact"), { platform: "win32", theme: "light" });
  assert.deepEqual(overlays, [{ color: "#00000000", symbolColor: "#17232a", height: 44 }]);
});

test("native controls follow density and page zoom without accumulating offsets", () => {
  let zoom = 1;
  const heights = [];
  const positions = [];
  const targetWindow = {
    webContents: { getZoomFactor: () => zoom },
    setTitleBarOverlay: ({ height }) => heights.push(height),
    setWindowButtonPosition: (position) => positions.push(position),
  };
  const normal = mainWindowChromeMetrics("normal");
  const compact = mainWindowChromeMetrics("compact");
  const child = childWindowChromeMetrics();
  const apply = (metrics) => {
    applyWindowChromeMetrics(targetWindow, metrics, { platform: "win32" });
    applyWindowChromeMetrics(targetWindow, metrics, { platform: "darwin" });
  };
  apply(normal);
  zoom = 1.05;
  apply(normal);
  apply(compact);
  apply(child);
  zoom = 0.75;
  apply(compact);
  zoom = 1.5;
  apply(compact);
  zoom = 1;
  apply(compact);
  apply(normal);
  apply(child);
  assert.deepEqual(heights, [56, 59, 46, 44, 33, 66, 44, 56, 42]);
  assert.deepEqual(positions, [21, 22, 16, 16, 10, 26, 15, 21, 15].map((top) => ({ x: 16, y: top })));
});

test("native window surfaces match the renderer theme while it catches up with resize", () => {
  assert.equal(desktopWindowBackgroundColor("dark"), "#071013");
  assert.equal(desktopWindowBackgroundColor("light"), "#eef3f4");
});

test("Windows uses native window controls overlay", () => {
  assert.equal(desktopWindowChromeMode("win32"), "windows-overlay");
  assert.deepEqual(desktopTitleBarOptions({ platform: "win32", height: 56 }), {
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#00000000",
      symbolColor: "#e6f0f2",
      height: 56,
    },
  });
});

test("Windows overlay stays transparent and follows the content theme", () => {
  assert.deepEqual(windowsTitleBarOverlayOptions({ height: 42, theme: "dark" }), {
    color: "#00000000",
    symbolColor: "#e6f0f2",
    height: 42,
  });
  assert.deepEqual(windowsTitleBarOverlayOptions({ height: 42, theme: "light" }), {
    color: "#00000000",
    symbolColor: "#17232a",
    height: 42,
  });
});

test("Windows theme changes preserve the current zoom and density", () => {
  const nativeTheme = { shouldUseDarkColors: true };
  const overlays = [];
  const targetWindow = {
    webContents: { getZoomFactor: () => 1.05 },
    setTitleBarOverlay: (value) => overlays.push(value),
  };
  for (const theme of ["light", "system"]) {
    applyWindowChromeMetrics(targetWindow, mainWindowChromeMetrics("compact"), {
      platform: "win32", theme: resolveWindowChromeTheme(nativeTheme, theme),
    });
  }
  assert.deepEqual(overlays, [
    { color: "#00000000", symbolColor: "#17232a", height: 46 },
    { color: "#00000000", symbolColor: "#e6f0f2", height: 46 },
  ]);
});

test("macOS keeps its native inset traffic lights", () => {
  assert.equal(desktopWindowChromeMode("darwin"), "macos-overlay");
  assert.deepEqual(desktopTitleBarOptions({
    platform: "darwin",
    height: 56,
    trafficLightPosition: { x: 16, y: 21 },
  }), {
    frame: true,
    titleBarStyle: "hiddenInset",
    titleBarOverlay: { height: 56 },
    trafficLightPosition: { x: 16, y: 21 },
  });
});

test("other platforms retain the custom frame", () => {
  assert.equal(desktopWindowChromeMode("linux"), "custom");
  assert.deepEqual(desktopTitleBarOptions({ platform: "linux" }), { frame: false });
});
