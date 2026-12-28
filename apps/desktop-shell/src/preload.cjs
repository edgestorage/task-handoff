const { contextBridge, ipcRenderer, webUtils } = require("electron");

const windowChromeMode = process.platform === "darwin"
  ? "macos-overlay"
  : process.platform === "win32"
    ? "windows-overlay"
    : "custom";
const thMiniAppDebugEnabled = !["0", "false", "off", "no"].includes(
  String(process.env?.TASK_HANDOFF_TH_MINI_APP_DEBUG_ENABLED || "").trim().toLowerCase(),
);

contextBridge.exposeInMainWorld("taskHandoffDesktop", {
  showTerminalSelectionMenu: () => ipcRenderer.invoke("task-handoff:terminal-selection-menu", {
    canUndo: document.queryCommandEnabled("undo"),
    canRedo: document.queryCommandEnabled("redo"),
  }),
  notifications: {
    setViewedSessions: (keys) => ipcRenderer.send("task-handoff:notification-views", keys),
    show: (input) => ipcRenderer.invoke("task-handoff:notification-show", input),
    dismiss: (target) => ipcRenderer.send("task-handoff:notification-dismiss", target),
    clear: () => ipcRenderer.send("task-handoff:notification-clear"),
    onOpen: (listener) => {
      const handler = (_event, target) => listener(target);
      ipcRenderer.on("task-handoff:notification-open", handler);
      return () => ipcRenderer.removeListener("task-handoff:notification-open", handler);
    },
  },
  windowChrome: {
    mode: windowChromeMode,
    supportsDensity: true,
  },
  thMiniAppFrameNavigationGuard: true,
  thMiniAppDebug: {
    protocolVersion: "2026-11-29",
    supported: thMiniAppDebugEnabled,
    webview: thMiniAppDebugEnabled,
    devtools: thMiniAppDebugEnabled,
    cdpWebSocket: thMiniAppDebugEnabled,
    ...(thMiniAppDebugEnabled ? { mcpTool: "th_mini_app_debug_access", profile: "th-mini-app-cdp@1" } : {}),
  },
  prepareThMiniAppDebugSurface: (input) => ipcRenderer.invoke("task-handoff:th-mini-app-debug-prepare", input),
  registerThMiniAppDebugTarget: (input) => ipcRenderer.invoke("task-handoff:th-mini-app-debug-register", input),
  releaseThMiniAppDebugSurface: (surfaceRef) => ipcRenderer.invoke("task-handoff:th-mini-app-debug-release", surfaceRef),
  openThMiniAppDebugDevTools: (surfaceRef) => ipcRenderer.invoke("task-handoff:th-mini-app-debug-devtools", surfaceRef),
  onThMiniAppDebugGuestAttached: (listener) => {
    const handler = (_event, input) => listener(input);
    ipcRenderer.on("task-handoff:th-mini-app-debug-guest-attached", handler);
    return () => ipcRenderer.removeListener("task-handoff:th-mini-app-debug-guest-attached", handler);
  },
  onThMiniAppDebugReady: (listener) => {
    const handler = (_event, input) => listener(input);
    ipcRenderer.on("task-handoff:th-mini-app-debug-ready", handler);
    return () => ipcRenderer.removeListener("task-handoff:th-mini-app-debug-ready", handler);
  },
  onThMiniAppDebugTrace: (listener) => {
    const handler = (_event, input) => listener(input);
    ipcRenderer.on("task-handoff:th-mini-app-debug-trace", handler);
    return () => ipcRenderer.removeListener("task-handoff:th-mini-app-debug-trace", handler);
  },
  onThMiniAppDebugRevoked: (listener) => {
    const handler = (_event, input) => listener(input);
    ipcRenderer.on("task-handoff:th-mini-app-debug-revoked", handler);
    return () => ipcRenderer.removeListener("task-handoff:th-mini-app-debug-revoked", handler);
  },
  thMiniAppFrontendCache: {
    read: (key) => ipcRenderer.invoke("task-handoff:th-mini-app-frontend-cache-read", key),
    readFile: (key, filePath) => ipcRenderer.invoke("task-handoff:th-mini-app-frontend-cache-read-file", key, filePath),
    beginWrite: (key, delivery) => ipcRenderer.invoke("task-handoff:th-mini-app-frontend-cache-begin-write", key, delivery),
    writeFile: (token, filePath, bytes) => ipcRenderer.invoke("task-handoff:th-mini-app-frontend-cache-write-file", token, filePath, bytes),
    commitWrite: (token) => ipcRenderer.invoke("task-handoff:th-mini-app-frontend-cache-commit-write", token),
    abortWrite: (token) => ipcRenderer.invoke("task-handoff:th-mini-app-frontend-cache-abort-write", token),
    remove: (key) => ipcRenderer.invoke("task-handoff:th-mini-app-frontend-cache-remove", key),
    clear: () => ipcRenderer.invoke("task-handoff:th-mini-app-frontend-cache-clear"),
  },
  setWindowChromeTheme: (theme) => ipcRenderer.invoke("task-handoff:set-window-chrome-theme", theme),
  setWindowChromeDensity: (density) => ipcRenderer.invoke("task-handoff:set-window-chrome-density", density),
  zoom: {
    getState: () => ipcRenderer.invoke("task-handoff:get-window-zoom"),
    change: (action) => ipcRenderer.invoke("task-handoff:change-window-zoom", action),
    onChanged: (listener) => {
      const handler = (_event, state) => listener(state);
      ipcRenderer.on("task-handoff:window-zoom-changed", handler);
      return () => ipcRenderer.removeListener("task-handoff:window-zoom-changed", handler);
    },
  },
  chooseProjectFolder: () => ipcRenderer.invoke("task-handoff:choose-project-folder"),
  openLocalPath: (localPath) => ipcRenderer.invoke("task-handoff:open-local-path", localPath),
  revealLocalPath: (localPath) => ipcRenderer.invoke("task-handoff:reveal-local-path", localPath),
  openExternalUrl: (url) => ipcRenderer.invoke("task-handoff:open-external-url", url),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  clipboard: {
    readText: () => ipcRenderer.invoke("task-handoff:clipboard-read-text"),
    writeText: (text) => ipcRenderer.invoke("task-handoff:clipboard-write-text", text),
    onChanged: (listener) => {
      const handler = (_event, input) => listener(input);
      ipcRenderer.on("task-handoff:clipboard-changed", handler);
      return () => ipcRenderer.removeListener("task-handoff:clipboard-changed", handler);
    },
  },
  openAppWindow: (url) => ipcRenderer.invoke("task-handoff:open-app-window", url),
  prepareBrowserContext: (instanceId) => ipcRenderer.invoke("task-handoff:browser-context-prepare", instanceId),
  clearBrowserSiteData: (instanceId) => ipcRenderer.invoke("task-handoff:browser-clear-site-data", instanceId),
  releaseBrowserContext: (contextId) => ipcRenderer.invoke("task-handoff:browser-context-release", contextId),
  touchBrowserContext: (contextId) => ipcRenderer.invoke("task-handoff:browser-context-touch", contextId),
  listBrowserDownloads: (contextId) => ipcRenderer.invoke("task-handoff:browser-downloads", contextId),
  browserDownloadAction: (contextId, action, target) => ipcRenderer.invoke("task-handoff:browser-download-action", contextId, action, target),
  onBrowserDownloadChange: (partition, listener) => {
    const handler = (_event, source, change) => { if (source === partition) listener(change); };
    ipcRenderer.on("task-handoff:browser-download-change", handler);
    return () => ipcRenderer.removeListener("task-handoff:browser-download-change", handler);
  },
  getBrowserControlInfo: (instanceId) => ipcRenderer.invoke("task-handoff:browser-control-info", instanceId ? { instanceId } : {}),
  ensureBrowserAgentControl: (instanceId) => ipcRenderer.invoke("task-handoff:browser-agent-control-ensure", instanceId),
  registerBrowserTab: (input) => ipcRenderer.invoke("task-handoff:browser-tab-register", input),
  updateBrowserTab: (input) => ipcRenderer.invoke("task-handoff:browser-tab-update", input),
  unregisterBrowserTab: (webContentsId) => ipcRenderer.invoke("task-handoff:browser-tab-unregister", { webContentsId }),
  listBrowserTabs: (instanceId) => ipcRenderer.invoke("task-handoff:browser-tab-list", instanceId ? { instanceId } : {}),
  closeBrowserTab: (tabRef) => ipcRenderer.invoke("task-handoff:browser-tab-close", tabRef),
  attachBrowserTarget: (tabRef) => ipcRenderer.invoke("task-handoff:browser-target-attach", tabRef),
  detachBrowserTarget: (tabRef) => ipcRenderer.invoke("task-handoff:browser-target-detach", tabRef),
  sendBrowserCdpCommand: (input) => ipcRenderer.invoke("task-handoff:browser-cdp-send", input),
  readBrowserTabFavicon: (webContentsId, url) => ipcRenderer.invoke("task-handoff:browser-tab-favicon", webContentsId, url),
  setBrowserTabThrottled: (webContentsId, throttled) => ipcRenderer.invoke("task-handoff:browser-tab-throttled", webContentsId, throttled),
  ackBrowserCaptureSurface: (requestId) => ipcRenderer.send("task-handoff:browser-capture-surface-ready", requestId),
  onBrowserCaptureSurface: (listener) => {
    const handler = (_event, input) => listener(input);
    ipcRenderer.on("task-handoff:browser-capture-surface", handler);
    return () => ipcRenderer.removeListener("task-handoff:browser-capture-surface", handler);
  },
  onBrowserCaptureSurfaceRelease: (listener) => {
    const handler = (_event, input) => listener(input);
    ipcRenderer.on("task-handoff:browser-capture-surface-release", handler);
    return () => ipcRenderer.removeListener("task-handoff:browser-capture-surface-release", handler);
  },
  onBrowserNewTab: (listener) => {
    const handler = (_event, input) => listener(input);
    ipcRenderer.on("task-handoff:browser-new-tab", handler);
    return () => ipcRenderer.removeListener("task-handoff:browser-new-tab", handler);
  },
  onBrowserFocusAddress: (listener) => {
    const handler = (_event, input) => listener(input);
    ipcRenderer.on("task-handoff:browser-focus-address", handler);
    return () => ipcRenderer.removeListener("task-handoff:browser-focus-address", handler);
  },
  onBrowserGuestPointerDown: (listener) => {
    const handler = (_event, input) => listener(input);
    ipcRenderer.on("task-handoff:browser-guest-pointer-down", handler);
    return () => ipcRenderer.removeListener("task-handoff:browser-guest-pointer-down", handler);
  },
  onWorkbenchSearchOpen: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("task-handoff:workbench-search-open", handler);
    return () => ipcRenderer.removeListener("task-handoff:workbench-search-open", handler);
  },
  onBrowserLoadFailure: (listener) => {
    const handler = (_event, input) => listener(input);
    ipcRenderer.on("task-handoff:browser-load-failure", handler);
    return () => ipcRenderer.removeListener("task-handoff:browser-load-failure", handler);
  },
  onBrowserTabClosed: (listener) => {
    const handler = (_event, input) => listener(input);
    ipcRenderer.on("task-handoff:browser-tab-closed", handler);
    return () => ipcRenderer.removeListener("task-handoff:browser-tab-closed", handler);
  },
  onBrowserTabsChanged: (listener) => {
    const handler = (_event, input) => listener(input);
    ipcRenderer.on("task-handoff:browser-tabs-changed", handler);
    return () => ipcRenderer.removeListener("task-handoff:browser-tabs-changed", handler);
  },
  onBrowserDeviceMetricsChanged: (listener) => {
    const handler = (_event, input) => listener(input);
    ipcRenderer.on("task-handoff:browser-device-metrics-changed", handler);
    return () => ipcRenderer.removeListener("task-handoff:browser-device-metrics-changed", handler);
  },
  logBrowserDiagnostic: (input) => ipcRenderer.send("task-handoff:browser-diagnostic", input),
  openControlPlaneWindow: (url) => ipcRenderer.invoke("task-handoff:open-control-plane-window", url),
  openInstanceDetailWindow: (instanceId) => ipcRenderer.invoke("task-handoff:open-instance-detail-window", instanceId),
  switchInstanceDetailWindow: (instanceId) => ipcRenderer.invoke("task-handoff:switch-instance-detail-window", instanceId),
  openSimpleWindow: (identityKey) => ipcRenderer.invoke("task-handoff:open-simple-window", identityKey),
  switchSimpleWindow: (identityKey) => ipcRenderer.invoke("task-handoff:switch-simple-window", identityKey),
  getWindowAlwaysOnTop: () => ipcRenderer.invoke("task-handoff:get-window-always-on-top"),
  setWindowAlwaysOnTop: (enabled) => ipcRenderer.invoke("task-handoff:set-window-always-on-top", enabled),
  onOpenSettings: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("task-handoff:open-settings", handler);
    return () => ipcRenderer.removeListener("task-handoff:open-settings", handler);
  },
  setDiagnosticLogsEnabled: (enabled) => ipcRenderer.invoke("task-handoff:set-diagnostic-logs-enabled", enabled),
  desktopUpdates: {
    getState: () => ipcRenderer.invoke("task-handoff:desktop-update-get-state"),
    check: () => ipcRenderer.invoke("task-handoff:desktop-update-check"),
    download: () => ipcRenderer.invoke("task-handoff:desktop-update-download"),
    install: () => ipcRenderer.invoke("task-handoff:desktop-update-install"),
    setChannel: (channel) => ipcRenderer.invoke("task-handoff:desktop-update-set-channel", channel),
    setSilentDownload: (enabled) => ipcRenderer.invoke("task-handoff:desktop-update-set-silent-download", enabled),
    openReleasePage: () => ipcRenderer.invoke("task-handoff:desktop-update-open-release"),
    onStateChanged: (listener) => {
      const handler = (_event, state) => listener(state);
      ipcRenderer.on("task-handoff:desktop-update-state", handler);
      return () => ipcRenderer.removeListener("task-handoff:desktop-update-state", handler);
    },
  },
  windowAction: (action) => ipcRenderer.invoke("task-handoff:window-action", action),
});
