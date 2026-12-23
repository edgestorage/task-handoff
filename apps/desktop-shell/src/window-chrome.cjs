function desktopWindowChromeMode(platform = process.platform) {
  if (platform === "darwin") {
    return "macos-overlay";
  }
  if (platform === "win32") {
    return "windows-overlay";
  }
  return "custom";
}

function windowsTitleBarOverlayOptions({ height, theme = "dark" } = {}) {
  return {
    color: "#00000000",
    symbolColor: theme === "light" ? "#17232a" : "#e6f0f2",
    ...(height ? { height } : {}),
  };
}

function desktopWindowBackgroundColor(theme = "dark") {
  return theme === "light" ? "#eef3f4" : "#071013";
}

const mainWindowHeaderHeights = new Map([["compact-window", 42], ["compact", 44], ["normal", 56]]);

function mainWindowChromeMetrics(density) {
  const height = mainWindowHeaderHeights.get(density);
  if (height === undefined) return undefined;
  return { height, trafficLightPosition: { x: 16, y: (height - 14) / 2 } };
}

function childWindowChromeMetrics() {
  return { height: 42, trafficLightPosition: { x: 16, y: 15 } };
}

function desktopTitleBarOptions({
  platform = process.platform,
  height,
  trafficLightPosition,
} = {}) {
  const mode = desktopWindowChromeMode(platform);
  if (mode === "macos-overlay") {
    return {
      frame: true,
      titleBarStyle: "hiddenInset",
      titleBarOverlay: height ? { height } : true,
      ...(trafficLightPosition ? { trafficLightPosition } : {}),
    };
  }
  if (mode === "windows-overlay") {
    return {
      titleBarStyle: "hidden",
      titleBarOverlay: windowsTitleBarOverlayOptions({ height }),
    };
  }
  return { frame: false };
}

function resolveWindowChromeTheme(nativeTheme, theme) {
  return theme === "system"
    ? nativeTheme.shouldUseDarkColors ? "dark" : "light"
    : theme;
}

function applyWindowChromeMetrics(targetWindow, metrics, {
  platform = process.platform,
  theme = "dark",
} = {}) {
  if (platform !== "darwin" && platform !== "win32") return;
  const height = metrics.height * targetWindow.webContents.getZoomFactor();
  if (platform === "darwin") {
    const position = metrics.trafficLightPosition;
    targetWindow.setWindowButtonPosition({
      x: position.x,
      y: position.y + Math.round((height - metrics.height) / 2),
    });
  } else {
    targetWindow.setTitleBarOverlay(windowsTitleBarOverlayOptions({ height: Math.round(height), theme }));
  }
}

function keepMacOSWindowControlsAnchored(targetWindow, platform = process.platform) {
  if (platform !== "darwin") return;
  targetWindow.on("resize", () => {
    if (targetWindow.isDestroyed?.() || targetWindow.isFullScreen?.()) return;
    const position = targetWindow.getWindowButtonPosition?.();
    if (!position) return;
    targetWindow.setWindowButtonPosition?.(position);
  });
}

module.exports = {
  applyWindowChromeMetrics,
  childWindowChromeMetrics,
  desktopTitleBarOptions,
  desktopWindowBackgroundColor,
  desktopWindowChromeMode,
  keepMacOSWindowControlsAnchored,
  mainWindowChromeMetrics,
  resolveWindowChromeTheme,
  windowsTitleBarOverlayOptions,
};
