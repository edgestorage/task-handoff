const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { createDoubleShiftGesture } = require("../../../shared/workbench-search-gesture.mjs");
const { setTimeout: delay } = require("node:timers/promises");
const { app, BrowserView, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, net: electronNet, Notification, session, shell, Tray, webContents } = require("electron");
const WebSocket = require("ws");
const { autoUpdater } = require("electron-updater");
const {
  buildControlPlaneArgs,
  buildDesktopChildProcessEnv,
  buildNodeAgentArgs,
  nodeAgentUrl,
  repoRoot,
  resolveControlPlaneHost,
  resolveControlPlanePort,
  resolveControlPlaneWindowUrl: validateControlPlaneWindowUrl,
  resolveAssistantWorkspaceDir,
  resolveDataDir,
  resolveDesktopProcessCwd,
  resolveDesktopServiceReadyTimeoutMs,
  resolveDesktopRuntimePaths,
  resolveMarketCatalogPublicKey,
  resolveNodeAgentControlEndpoint,
  resolveNodeAgentDataDir,
  resolveNodeAgentHost,
  resolveNodeAgentPort,
  resolveNodeCommand,
  validateDesktopInputs,
} = require("./config.cjs");
const { createDesktopUpdater } = require("./updater.cjs");
const { stopSupervisedDesktopChild, superviseDesktopChild } = require("./child-process.cjs");
const { createDesktopServiceLifecycle } = require("./desktop-service-lifecycle.cjs");
const { createDesktopServiceSupervisor } = require("./desktop-service-supervisor.cjs");
const { createDesktopWindowManager } = require("./desktop-window-manager.cjs");
const { installDesktopApplicationMenu, installDesktopEditContextMenu } = require("./desktop-application-menu.cjs");
const { changeDesktopZoom, getDesktopZoomState } = require("./desktop-zoom.cjs");
const { activateExistingDesktopWindow } = require("./desktop-window-activation.cjs");
const { createDesktopTray } = require("./desktop-tray.cjs");
const { createDesktopDockMenu } = require("./desktop-dock-menu.cjs");
const { configureEmbeddedBrowserUserAgent, embeddedBrowserCdpIdentity, embeddedBrowserChromeUserAgent } = require("./embedded-browser-runtime.cjs");
const { createDesktopWindowPreferences } = require("./desktop-window-preferences.cjs");
const { loadDesktopInstanceDirectory } = require("./desktop-instance-directory.cjs");
const { createDesktopQuitCoordinator } = require("./desktop-quit-coordinator.cjs");
const { claimBackgroundNotice } = require("./background-notice.cjs");
const { createDesktopNotifications, createNotificationPresentation } = require("./desktop-notifications.cjs");
const { createControlPlaneWindowRegistry } = require("./control-plane-window-registry.cjs");
const { identityKeyFromPathname, isValidSimpleWindowIdentityKey, metadataForKey, simpleWindowPathForKey } = require("./control-plane-window-routes.cjs");
const {
  DESKTOP_NODE_AGENT_FORCE_TIMEOUT_MS,
  DESKTOP_NODE_AGENT_GRACEFUL_TIMEOUT_MS,
  ensureDesktopControlPlaneAvailable,
  ensureDesktopNodeAgent,
  inspectStartedDesktopControlPlane,
  stopExistingDesktopNodeAgent,
} = require("./node-agent-handoff.cjs");
const { applyDesktopDockIcon, desktopIconPath: resolveDesktopIconPath, desktopTrayIconPath: resolveDesktopTrayIconPath } = require("./icon.cjs");
const { applyWindowChromeMetrics, childWindowChromeMetrics, desktopTitleBarOptions, desktopWindowBackgroundColor, desktopWindowChromeMode, keepMacOSWindowControlsAnchored, mainWindowChromeMetrics, resolveWindowChromeTheme } = require("./window-chrome.cjs");
const { appendRotatingLog } = require("./rotating-log.cjs");
const { markLogStreamUnavailable, writeLogLine } = require("./log-sink.cjs");
const { DesktopBrowserContextManager } = require("./desktop-browser-contexts.cjs");
const { DesktopBrowserGuestRegistry } = require("./desktop-browser-guest-registry.cjs");
const { DesktopThMiniAppDebugRegistry } = require("./desktop-th-mini-app-debug-registry.cjs");
const { attachWebAuthnAccountSelection, configureDesktopWebAuthn } = require("./desktop-webauthn.cjs");
const { DesktopEmbeddedBrowserChannelManager } = require("./desktop-embedded-browser-channel-manager.cjs");
const { resolveDesktopBrowserPublisherId } = require("./desktop-browser-publisher-id.cjs");
const { buildEmbeddedBrowserContextMenuTemplate } = require("./embedded-browser-context-menu.cjs");
const { detectEmbeddedBrowserPagePoolApi, resolveEmbeddedBrowserPageHost } = require("./embedded-browser-page-host.cjs");
const { DesktopEmbeddedBrowserPopupController } = require("./embedded-browser-popup.cjs");
const {
  externalNavigationUrl,
  isAllowedControlPlaneNavigation,
  isAllowedEmbeddedBrowserFrameUrl,
  isAllowedEmbeddedBrowserUrl,
  isAllowedThMiniAppFrameNavigation,
} = require("./navigation-policy.cjs");
const { createDesktopClipboardBridge } = require("./desktop-clipboard.cjs");
const { normalizeDesktopLocalPath } = require("./desktop-local-path.cjs");
const { createThMiniAppFrontendCache } = require("./th-mini-app-frontend-cache.cjs");

let mainWindow;
let controlPlaneProcess;
let nodeAgentProcess;
let ownsControlPlaneProcess = false;
let desktopFileLoggingOverride;
let desktopUpdater;
let desktopTray;
let desktopDockMenu;
let desktopWindowPreferences;
let desktopWindows;
let desktopQuitCoordinator;
let desktopBrowserContexts;
let desktopBrowserRegistry;
let desktopThMiniAppDebugRegistry;
let thMiniAppDebugPreloadPath;
let desktopBrowserChannelManager;
let desktopBrowserPageHostState;
let desktopBrowserPopups;
let desktopThMiniAppFrontendCache;
let lastActiveControlPlaneWindow;
const desktopServiceSupervisor = createDesktopServiceSupervisor();
const controlPlaneWindows = createControlPlaneWindowRegistry();
const desktopClipboard = createDesktopClipboardBridge({
  clipboard,
  broadcast: input => broadcastDesktopClipboardChange(input),
});
const windowChromeBaseMetrics = new WeakMap();
const childProcessSpawnErrors = new WeakMap();
const NODE_AGENT_IPC_ENDPOINT_PREFIX = "ipc://";

function embeddedBrowserUserAgent() {
  return embeddedBrowserChromeUserAgent({ userAgent: app.userAgentFallback, versions: process.versions });
}

function desktopIconPath() {
  return resolveDesktopIconPath({
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    root: repoRoot(),
  });
}

function desktopTrayIconPath() {
  return resolveDesktopTrayIconPath({
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    root: repoRoot(),
  });
}

function setDesktopDockIcon() {
  return applyDesktopDockIcon({
    platform: process.platform,
    packaged: app.isPackaged,
    dock: app.dock,
    nativeImage,
    iconPath: desktopIconPath(),
  });
}

function syncWindowChrome(targetWindow, theme = nativeTheme.shouldUseDarkColors ? "dark" : "light") {
  const metrics = windowChromeBaseMetrics.get(targetWindow);
  if (!metrics || targetWindow.isDestroyed() || targetWindow.webContents.isDestroyed()) return;
  applyWindowChromeMetrics(targetWindow, metrics, { theme });
}

function envFlag(value) {
  return ["1", "true", "yes", "on"].includes(String(value || "").trim().toLowerCase());
}

function desktopFileLoggingEnabled() {
  return desktopFileLoggingOverride ?? envFlag(process.env.TASK_HANDOFF_DIAGNOSTIC_LOGS);
}

function resolveDesktopLogFile() {
  return path.resolve(resolveDataDir(), "log", "desktop.log");
}

function writeDesktopFileLog(message) {
  if (!desktopFileLoggingEnabled()) return;
  try {
    appendRotatingLog(resolveDesktopLogFile(), `${message}\n`);
  } catch {
    // Logging is best-effort and must not affect the application lifecycle.
  }
}

// Startup diagnostics are the one class of message a user cannot reproduce with
// the UI toggle on, because the tray and the failure page never open the settings
// surface that flips it. Record them unconditionally so an install-time
// auto-launch failure is diagnosable from desktop.log alone.
function writeDesktopFileLogAlways(message) {
  try {
    appendRotatingLog(resolveDesktopLogFile(), `${message}\n`);
  } catch {
    // Diagnostics must never be the reason a startup failure becomes a crash.
  }
}

function closeDesktopFileLog() {
  // File writes are opened per append so disabling logging has no stream to close.
}

process.stdout?.on?.("error", () => markLogStreamUnavailable(process.stdout));
process.stderr?.on?.("error", () => markLogStreamUnavailable(process.stderr));

function logInfo(message) {
  writeLogLine(process.stdout, message);
  writeDesktopFileLog(message);
}

function logError(message) {
  writeLogLine(process.stderr, message);
  writeDesktopFileLog(message);
}

function configureDesktopWebAuthnSession(guestSession) {
  return attachWebAuthnAccountSelection(guestSession, {
    Menu,
    BrowserWindow,
    webContents,
    logInfo,
    logError,
  });
}

function logStartupDiagnostic(message) {
  writeLogLine(process.stderr, message);
  writeDesktopFileLogAlways(message);
}

function logStartupProgress(message) {
  writeLogLine(process.stdout, message);
  if (!desktopFileLoggingEnabled()) {
    writeDesktopFileLogAlways(message);
  }
}

function renderFailurePage(title, detail) {
  const escapedTitle = escapeHtml(title);
  const escapedDetail = escapeHtml(detail);
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${escapedTitle}</title>
    <style>
      body {
        margin: 0;
        background: #eef3f4;
        color: #17232a;
        font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      main {
        display: grid;
        min-height: 100vh;
        place-content: center;
        padding: 28px;
        text-align: center;
      }
      section {
        max-width: 680px;
        border: 1px solid #cbd6da;
        border-radius: 8px;
        background: #ffffff;
        padding: 22px;
        box-shadow: 0 16px 45px rgb(16 32 39 / 12%);
      }
      h1 {
        margin: 0 0 10px;
        font-size: 22px;
      }
      pre {
        overflow: auto;
        border-radius: 7px;
        background: #102027;
        color: #dce8eb;
        padding: 12px;
        text-align: left;
        white-space: pre-wrap;
      }
    </style>
  </head>
  <body>
    <main>
      <section>
        <h1>${escapedTitle}</h1>
        <pre>${escapedDetail}</pre>
      </section>
    </main>
  </body>
</html>`;
}

function renderAppWindowPage(targetUrl) {
  const escapedTitle = escapeHtml(new URL(targetUrl).hostname || "TaskHandoff App");
  const windowChromeMode = desktopWindowChromeMode();
  const hasHostTitleBar = windowChromeMode !== "macos-overlay";
  const hasCustomWindowControls = windowChromeMode === "custom";
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${escapedTitle}</title>
    <style>
      html,
      body {
        width: 100%;
        height: 100%;
        margin: 0;
        overflow: hidden;
        background: #071013;
        color: #e6f0f2;
        font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      body {
        display: grid;
        grid-template-rows: ${hasHostTitleBar ? "42px minmax(0, 1fr)" : "1fr"};
      }
      header {
        -webkit-app-region: drag;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        border-bottom: 1px solid #1d2d35;
        background: rgb(11 20 24 / 94%);
        padding: 0 12px;
      }
      .windows-native-window-control-space {
        --windows-native-window-control-width: max(
          0px,
          calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw))
        );
        width: var(--windows-native-window-control-width);
        flex: 0 0 var(--windows-native-window-control-width);
      }
      .window-controls {
        -webkit-app-region: no-drag;
        display: flex;
        align-items: center;
        gap: 7px;
      }
      .window-control {
        display: grid;
        width: 14px;
        height: 14px;
        place-items: center;
        border: 0;
        border-radius: 50%;
        color: transparent;
        cursor: pointer;
        padding: 0;
      }
      .window-controls:hover .window-control,
      .window-control:focus-visible {
        color: rgb(11 20 24 / 72%);
      }
      .window-control.close {
        background: #ff5f57;
      }
      .window-control.minimize {
        background: #ffbd2e;
      }
      .window-control.maximize {
        background: #28c840;
      }
      .title {
        min-width: 0;
        overflow: hidden;
        color: #f3fbfc;
        font-size: 13px;
        font-weight: 750;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .spacer {
        width: 48px;
      }
    </style>
  </head>
  <body>
    ${hasHostTitleBar ? `<header>
      ${hasCustomWindowControls ? `<div class="window-controls" aria-label="Window controls">
        <button type="button" class="window-control close" aria-label="Close" title="Close" data-action="close">×</button>
        <button type="button" class="window-control minimize" aria-label="Minimize" title="Minimize" data-action="minimize">−</button>
        <button type="button" class="window-control maximize" aria-label="Maximize" title="Maximize" data-action="toggle-maximize">+</button>
      </div>` : ""}
      <div class="title">${escapedTitle}</div>
      ${hasCustomWindowControls
        ? `<div class="spacer" aria-hidden="true"></div>`
        : windowChromeMode === "windows-overlay"
          ? `<div class="windows-native-window-control-space" aria-hidden="true"></div>`
          : ""}
    </header>` : ""}
    <script>
      document.querySelectorAll("[data-action]").forEach((button) => {
        button.addEventListener("click", () => {
          window.taskHandoffDesktop?.windowAction?.(button.dataset.action);
        });
      });
    </script>
  </body>
</html>`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function htmlDataUrl(html) {
  return `data:text/html;charset=utf-8;base64,${Buffer.from(html, "utf8").toString("base64")}`;
}

function isHtmlDataUrl(value) {
  return typeof value === "string" && value.startsWith("data:text/html");
}

function desktopWindowWebPreferences(webviewTag = false) {
  return {
    contextIsolation: true,
    nodeIntegration: false,
    preload: path.join(__dirname, "preload.cjs"),
    sandbox: true,
    webviewTag,
  };
}

function openExternalWindowsOnly(webContents) {
  webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    const externalUrl = externalNavigationUrl(targetUrl);
    if (externalUrl) void shell.openExternal(externalUrl);
    return { action: "deny" };
  });
}

function navigationOrigin(value) {
  try {
    const url = new URL(String(value || ""));
    return ["http:", "https:"].includes(url.protocol) ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

function guardControlPlaneNavigation(webContents, trustedOrigin) {
  const blockExternalNavigation = (event, targetUrl) => {
    if (isAllowedControlPlaneNavigation(targetUrl, trustedOrigin)) return;
    event.preventDefault();
    const externalUrl = externalNavigationUrl(targetUrl);
    logInfo(`[desktop-shell] blocked cross-origin navigation webContents=${webContents.id} url=${browserDiagnosticUrl(targetUrl)} trustedOrigin=${trustedOrigin || ""} external=${externalUrl ? "opened" : "ignored"}`);
    if (!externalUrl) return;
    void shell.openExternal(externalUrl).catch((error) => {
      logError(`[desktop-shell] external navigation open failed url=${browserDiagnosticUrl(externalUrl)} error=${error instanceof Error ? error.message : String(error)}`);
    });
  };
  webContents.on("will-navigate", blockExternalNavigation);
  webContents.on("will-redirect", blockExternalNavigation);
  webContents.on("will-frame-navigate", (details) => {
    const currentFrameUrl = details.frame?.url || details.initiator?.url || "";
    if (isAllowedThMiniAppFrameNavigation(details.url, currentFrameUrl, trustedOrigin) !== false) return;
    details.preventDefault();
    logInfo(`[desktop-shell] blocked th-mini-app frame navigation webContents=${webContents.id} from=${browserDiagnosticUrl(currentFrameUrl)} to=${browserDiagnosticUrl(details.url)}`);
  });
}

function createDesktopBrowserWindow(options, metrics, controlPlane = false) {
  const window = new BrowserWindow({ ...options, ...desktopTitleBarOptions(metrics), webPreferences: desktopWindowWebPreferences(controlPlane) });
  windowChromeBaseMetrics.set(window, metrics);
  window.webContents.on("did-finish-load", () => syncWindowChrome(window));
  keepMacOSWindowControlsAnchored(window);
  openExternalWindowsOnly(window.webContents);
  if (controlPlane) {
    installDesktopEditContextMenu({ window, Menu, locale: app.getLocale() });
    configureBrowserTabGuests(window.webContents);
  }
  return window;
}

function isControlPlaneWindow(window) {
  return Boolean(window && !window.isDestroyed?.() && (window === mainWindow || controlPlaneWindows.metadata(window)));
}

function activeControlPlaneWindow() {
  const focused = BrowserWindow.getFocusedWindow();
  if (isControlPlaneWindow(focused)) return focused;
  if (isControlPlaneWindow(lastActiveControlPlaneWindow)) return lastActiveControlPlaneWindow;
  const current = desktopWindows?.current?.();
  return isControlPlaneWindow(current) ? current : undefined;
}

const pendingBrowserWebviewAttachments = new WeakMap();

function queueBrowserWebviewAttachment(host, attachment) {
  const queue = pendingBrowserWebviewAttachments.get(host) || [];
  queue.push(attachment);
  pendingBrowserWebviewAttachments.set(host, queue);
}

function takeBrowserWebviewAttachment(host, instanceId) {
  const queue = pendingBrowserWebviewAttachments.get(host);
  if (!queue?.length) return undefined;
  const index = instanceId ? queue.findIndex((entry) => entry.instanceId === instanceId) : 0;
  if (index < 0) return undefined;
  const [attachment] = queue.splice(index, 1);
  if (!queue.length) pendingBrowserWebviewAttachments.delete(host);
  return attachment;
}

function configureBrowserTabGuests(host) {
  host.once("destroyed", () => {
    desktopBrowserRegistry?.removeHost(host);
    desktopThMiniAppDebugRegistry?.releaseHost(host.id);
    void desktopBrowserChannelManager?.releaseSender(host.id);
    void desktopBrowserContexts?.releaseSender(host.id);
  });
  host.on("did-start-navigation", (_event, url, isInPlace, isMainFrame) => {
    // Same-document navigation is a normal SPA route change. Only a full
    // renderer document swap invalidates its browser context leases.
    if (!isMainFrame || isInPlace) return;
    logInfo(`[desktop-shell] browser context sender navigation host=${host.id} url=${browserDiagnosticUrl(url)}; releasing renderer-owned contexts`);
    void desktopBrowserContexts?.releaseSender(host.id);
  });
  host.on("will-attach-webview", (event, webPreferences, params) => {
    const partition = String(params.partition || "");
    const debugSurface = desktopThMiniAppDebugRegistry?.surfaceForPartition(host, partition);
    if (debugSurface) {
      const allowed = isAllowedThMiniAppFrameNavigation(params.src, debugSurface.entryDocumentUrl, debugSurface.origin) === true;
      logInfo(`[desktop-shell] th-mini-app debug webview will-attach host=${host.id} surface=${debugSurface.surfaceRef} src=${browserDiagnosticUrl(params.src)} allowed=${allowed}`);
      if (!allowed) {
        event.preventDefault();
        return;
      }
      webPreferences.preload = thMiniAppDebugPreloadPath;
      webPreferences.sandbox = true;
      webPreferences.contextIsolation = true;
      webPreferences.nodeIntegration = false;
      webPreferences.nodeIntegrationInWorker = false;
      webPreferences.webSecurity = true;
      return;
    }
    const hasContext = Boolean(desktopBrowserContexts?.allows(host.id, partition));
    const allowed = hasContext && isAllowedEmbeddedBrowserUrl(params.src);
    const instanceId = hasContext ? desktopBrowserContexts?.instanceIdForPartition(host.id, partition) : undefined;
    logInfo(`[desktop-shell] browser webview will-attach host=${host.id} partition=${partition} instanceId=${instanceId || "unknown"} src=${browserDiagnosticUrl(params.src)} hasContext=${hasContext} allowed=${allowed}`);
    if (!allowed) {
      event.preventDefault();
      return;
    }
    queueBrowserWebviewAttachment(host, { partition, instanceId });
    delete webPreferences.preload;
    delete webPreferences.preloadURL;
    webPreferences.sandbox = true;
    webPreferences.contextIsolation = true;
    webPreferences.nodeIntegration = false;
  });
  host.on("did-attach-webview", (_event, guest) => {
    const debugSurface = desktopThMiniAppDebugRegistry?.surfaceForSession(guest.session);
    if (debugSurface && debugSurface.hostId === host.id) {
      const attached = desktopThMiniAppDebugRegistry.attachGuest(debugSurface, guest);
      logInfo(`[desktop-shell] th-mini-app debug webview did-attach host=${host.id} surface=${debugSurface.surfaceRef} attached=${attached} url=${browserDiagnosticUrl(guest.getURL())}`);
      return;
    }
    const sessionInstanceId = desktopBrowserContexts?.instanceIdForSession(host.id, guest.session);
    const attachment = takeBrowserWebviewAttachment(host, sessionInstanceId);
    const partition = attachment?.partition || "";
    const instanceId = attachment?.instanceId || sessionInstanceId;
    desktopBrowserRegistry?.addGuest({ host, guest, partition, instanceId });
    logInfo(`[desktop-shell] browser webview did-attach host=${host.id} guest=${guest.id} partition=${partition} instanceId=${instanceId || "unknown"} session=${Boolean(guest.session)} url=${browserDiagnosticUrl(guest.getURL())}`);
    const allowNavigation = (event, fallbackUrl, _isInPlace, fallbackIsMainFrame) => {
      const targetUrl = typeof event?.url === "string" ? event.url : fallbackUrl;
      const isMainFrame = typeof event?.isMainFrame === "boolean" ? event.isMainFrame : fallbackIsMainFrame !== false;
      const allowed = isMainFrame
        ? isAllowedEmbeddedBrowserUrl(targetUrl)
        : isAllowedEmbeddedBrowserFrameUrl(targetUrl);
      logInfo(`[desktop-shell] browser webview navigation guest=${guest.id} url=${browserDiagnosticUrl(targetUrl)} mainFrame=${isMainFrame} allowed=${allowed}`);
      if (allowed) return;
      event.preventDefault();
    };
    guest.on("did-start-navigation", (_event, url, _isInPlace, isMainFrame) => {
      logInfo(`[desktop-shell] browser webview did-start-navigation guest=${guest.id} url=${browserDiagnosticUrl(url)} mainFrame=${Boolean(isMainFrame)}`);
    });
    guest.on("did-finish-load", () => {
      logInfo(`[desktop-shell] browser webview did-finish-load guest=${guest.id} url=${browserDiagnosticUrl(guest.getURL())} title=${String(guest.getTitle() || "").slice(0, 160)}`);
    });
    guest.on("page-title-updated", (_event, title) => {
      logInfo(`[desktop-shell] browser webview page-title-updated guest=${guest.id} title=${String(title || "").slice(0, 160)} url=${browserDiagnosticUrl(guest.getURL())}`);
    });
    guest.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      logError(`[desktop-shell] browser webview did-fail-load guest=${guest.id}${instanceId ? ` instanceId=${instanceId}` : ""} code=${errorCode} description=${String(errorDescription || "").slice(0, 160)} url=${browserDiagnosticUrl(validatedURL)} mainFrame=${Boolean(isMainFrame)}`);
    });
    let activeBrowserContextMenu;
    const closeActiveBrowserContextMenu = () => {
      if (!activeBrowserContextMenu) return;
      const menu = activeBrowserContextMenu;
      activeBrowserContextMenu = undefined;
      const ownerWindow = BrowserWindow.fromWebContents(host);
      if (!ownerWindow || ownerWindow.isDestroyed()) return;
      try {
        menu.closePopup(ownerWindow);
      } catch (error) {
        logError(`[desktop-shell] browser context menu close failed guest=${guest.id} error=${error instanceof Error ? error.message : String(error)}`);
      }
    };
    guest.once("destroyed", closeActiveBrowserContextMenu);
    guest.on("context-menu", (_event, params) => {
      const ownerWindow = BrowserWindow.fromWebContents(host);
      if (!ownerWindow || ownerWindow.isDestroyed()) return;
      closeActiveBrowserContextMenu();
      try {
        const menu = Menu.buildFromTemplate(buildEmbeddedBrowserContextMenuTemplate({
          guest,
          locale: app.getLocale(),
          params,
        }));
        activeBrowserContextMenu = menu;
        menu.popup({
          window: ownerWindow,
          ...(params?.frame ? { frame: params.frame } : {}),
          ...(params?.menuSourceType ? { sourceType: params.menuSourceType } : {}),
          callback: () => {
            if (activeBrowserContextMenu === menu) activeBrowserContextMenu = undefined;
          },
        });
      } catch (error) {
        activeBrowserContextMenu = undefined;
        logError(`[desktop-shell] browser context menu failed guest=${guest.id} error=${error instanceof Error ? error.message : String(error)}`);
      }
    });
    const searchGesture = createDoubleShiftGesture();
    guest.on("blur", searchGesture.reset);
    guest.on("before-mouse-event", (_event, input) => {
      if (input.type !== "mouseDown") return;
      searchGesture.reset();
      closeActiveBrowserContextMenu();
      if (!host.isDestroyed() && !guest.isDestroyed()) {
        host.send("task-handoff:browser-guest-pointer-down", { webContentsId: guest.id });
      }
    });
    guest.on("before-input-event", (event, input) => {
      if (attachment && !host.isDestroyed() && !guest.isDestroyed()) {
        const owner = BrowserWindow.fromWebContents(host);
        if (owner === mainWindow && owner?.isFocused() && guest.isFocused()) {
          if (searchGesture.input({
            type: input.type === "keyDown" ? "down" : "up",
            key: input.key,
            code: input.code,
            now: performance.now(),
            repeat: input.isAutoRepeat,
            blocked: input.control || input.alt || input.meta || input.isComposing,
          })) host.send("task-handoff:workbench-search-open");
        } else searchGesture.reset();
      }
      if (input.type !== "keyDown" || input.key?.toLowerCase() !== "l" || (!input.meta && !input.control) || input.alt || input.shift) return;
      event.preventDefault();
      if (!host.isDestroyed()) host.send("task-handoff:browser-focus-address", { webContentsId: guest.id });
    });
    guest.on("will-navigate", allowNavigation);
    guest.on("will-frame-navigate", allowNavigation);
    guest.setWindowOpenHandler((details) => desktopBrowserPopups?.windowOpenResponse({
      guest,
      details,
      parentWindow: BrowserWindow.fromWebContents(host),
    }) || { action: "deny" });
    guest.on("did-create-window", (popupWindow, details) => {
      desktopBrowserPopups?.handleCreatedWindow({
        guest,
        window: popupWindow,
        details,
        host,
        instanceId,
      });
    });
  });
}

function initializeDesktopBrowserControl() {
  const customPagePoolAvailable = detectEmbeddedBrowserPagePoolApi(webContents);
  desktopBrowserPageHostState = resolveEmbeddedBrowserPageHost(process.env, customPagePoolAvailable);
  desktopBrowserPopups = new DesktopEmbeddedBrowserPopupController({
    isAllowedUrl: isAllowedEmbeddedBrowserUrl,
    sendNewTab: ({ host, instanceId, url }) => {
      if (!host || host.isDestroyed?.()) return false;
      host.send("task-handoff:browser-new-tab", { url, ...(instanceId ? { instanceId } : {}) });
      return true;
    },
    logInfo,
    logError,
  });
  desktopBrowserRegistry = new DesktopBrowserGuestRegistry({
    pageHost: desktopBrowserPageHostState.pageHost,
    pageHostCapabilities: desktopBrowserPageHostState.capabilities,
    captureSurface: {
      prepare: ({ entry, width, height }) => requestBrowserCaptureSurface(entry, { width, height }),
      release: ({ entry, token }) => releaseBrowserCaptureSurface(entry, token),
    },
    logInfo,
    onChanged: (change) => {
      desktopBrowserChannelManager?.handleRegistryChange(change);
      notifyBrowserTabsChanged(change);
    },
    onCdpEvent: (event) => desktopBrowserChannelManager?.handleCdpEvent(event),
    onDebuggerDetached: (event) => desktopBrowserChannelManager?.handleTargetDetached(event),
  });
  desktopBrowserChannelManager = new DesktopEmbeddedBrowserChannelManager({
    fetch: (url, init) => fetchControlPlaneWithSessionCookies(url, init),
    WebSocket,
    registry: desktopBrowserRegistry,
    publisherId: resolveDesktopBrowserPublisherId({
      userDataDir: app.getPath("userData"),
      logInfo,
    }),
    logInfo,
    logError,
  });
  logInfo(`[desktop-shell] embedded browser pageHost requested=${desktopBrowserPageHostState.requestedPageHost} actual=${desktopBrowserPageHostState.pageHost} customApi=${customPagePoolAvailable} degraded=${desktopBrowserPageHostState.degraded}${desktopBrowserPageHostState.degradedReason ? ` reason=${desktopBrowserPageHostState.degradedReason}` : ""}`);
}

const pendingBrowserCaptureSurfaces = new Map();

// A background <webview> is laid out at 0x0 and never produces a frame, so
// Electron's capturePage either times out or reports an empty image. Ask the
// renderer to expose the page on an invisible surface with a real size for the
// duration of the screenshot. The token is always returned so the renderer can
// undo the surface even when its acknowledgement arrives late.
function requestBrowserCaptureSurface(entry, size) {
  const host = entry?.host;
  const requestId = crypto.randomUUID();
  const token = { requestId };
  if (!host || host.isDestroyed?.() || !entry.instanceId || !entry.sessionKey) return Promise.resolve(token);
  return new Promise((resolve) => {
    const settle = () => {
      const pending = pendingBrowserCaptureSurfaces.get(requestId);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingBrowserCaptureSurfaces.delete(requestId);
      resolve(token);
    };
    const timer = setTimeout(settle, 1_500);
    timer.unref?.();
    pendingBrowserCaptureSurfaces.set(requestId, { settle, timer });
    try {
      host.send("task-handoff:browser-capture-surface", {
        requestId,
        instanceId: entry.instanceId,
        pageKey: entry.sessionKey,
        width: size.width,
        height: size.height,
      });
    } catch {
      settle();
    }
  });
}

function releaseBrowserCaptureSurface(entry, token) {
  const requestId = token?.requestId;
  if (!requestId) return;
  const pending = pendingBrowserCaptureSurfaces.get(requestId);
  if (pending) {
    pending.settle();
  }
  const host = entry?.host;
  if (!host || host.isDestroyed?.()) return;
  try {
    host.send("task-handoff:browser-capture-surface-release", { requestId });
  } catch { /* the renderer is already gone */ }
}

function notifyBrowserTabsChanged(change) {
  const instanceId = String(change?.entry?.instanceId || "").trim();
  const senderId = Number(change?.senderId);
  if (!instanceId || !Number.isInteger(senderId)) return;
  const sender = webContents.fromId(senderId);
  if (!sender || sender.isDestroyed()) return;
  try {
    sender.send("task-handoff:browser-tabs-changed", { instanceId });
  } catch (error) {
    logInfo(`[desktop-shell] browser tab list notification failed sender=${senderId} error=${error instanceof Error ? error.message : String(error)}`);
  }
}

// The renderer only sees Chromium's coarse SOCKS error (-120). Forward the
// tunnel's own failure so the embedded browser can name the real cause.
function broadcastBrowserLoadFailure(failure) {
  for (const browserWindow of BrowserWindow.getAllWindows()) {
    if (browserWindow.isDestroyed()) continue;
    try { browserWindow.webContents.send("task-handoff:browser-load-failure", failure); } catch { /* window is going away */ }
  }
}

function broadcastDesktopClipboardChange(input) {
  const targets = new Set([mainWindow, ...controlPlaneWindows.windows()]);
  for (const target of targets) {
    if (!target || target.isDestroyed()) continue;
    try { target.webContents.send("task-handoff:clipboard-changed", input); } catch { /* window is going away */ }
  }
}

function sendControlPlaneZoomChange(contents, state) {
  if (!contents || contents.isDestroyed()) return;
  for (const target of [mainWindow, ...controlPlaneWindows.windows()]) syncWindowChrome(target);
  try { contents.send("task-handoff:window-zoom-changed", state); } catch { /* window is going away */ }
}

function browserDiagnosticUrl(value) {
  try {
    const url = new URL(String(value));
    return `${url.protocol}//${url.host}${url.pathname}`.slice(0, 240);
  } catch {
    return String(value || "").slice(0, 240);
  }
}

function trustedControlPlaneSenderUrl(sender) {
  const senderWindow = BrowserWindow.fromWebContents(sender);
  const registeredWindow = senderWindow === mainWindow || Boolean(senderWindow && controlPlaneWindows.metadata(senderWindow));
  if (!registeredWindow) throw new Error("Browser context requests require a trusted Control Plane window.");
  const senderUrl = new URL(sender.getURL());
  const controlPlaneUrl = new URL(currentControlPlaneBaseUrl());
  if (!["http:", "https:"].includes(senderUrl.protocol) || senderUrl.origin !== controlPlaneUrl.origin) {
    throw new Error("Browser context requests require the active Control Plane origin.");
  }
  return senderUrl.toString();
}

function thMiniAppFrontendCache() {
  desktopThMiniAppFrontendCache ||= createThMiniAppFrontendCache({
    root: path.join(app.getPath("userData"), "th-mini-app-frontend-cache"),
  });
  return desktopThMiniAppFrontendCache;
}

function browserControlError(code, message = code) {
  return Object.assign(new Error(message), { code });
}

function browserControlFailure(error) {
  const code = typeof error?.code === "string" && /^BROWSER_[A-Z0-9_]+$/.test(error.code)
    ? error.code
    : "BROWSER_CONTROL_FAILED";
  const message = error instanceof Error ? error.message.trim().slice(0, 240) : String(error || "").slice(0, 240);
  return { ok: false, code, ...(message && message !== code ? { message } : {}) };
}

function createWindow(url) {
  let failurePageShown = isHtmlDataUrl(url);
  mainWindow = createDesktopBrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: "TaskHandoff Control Plane",
    icon: desktopIconPath(),
    backgroundColor: desktopWindowBackgroundColor("dark"),
  }, mainWindowChromeMetrics("normal"), true);
  guardControlPlaneNavigation(mainWindow.webContents, navigationOrigin(url));
  mainWindow.webContents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) desktopNotifications.clear();
  });
  mainWindow.webContents.on("destroyed", desktopNotifications.clear);

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
  });

  mainWindow.on("close", (event) => {
    if (desktopQuitCoordinator?.phase() === "stopping" || ["stopping", "stopped"].includes(desktopServiceSupervisor.snapshot().phase)) return;
    event.preventDefault();
    desktopWindows?.background();
    if (process.platform !== "darwin" && Notification.isSupported()) {
      try {
        if (claimBackgroundNotice(resolveDataDir())) {
          new Notification({
            title: "TaskHandoff",
            body: app.getLocale().toLowerCase().startsWith("zh")
              ? "TaskHandoff 仍在后台运行，可从系统托盘重新打开或退出。"
              : "TaskHandoff is still running. Use the system tray to reopen or quit.",
          }).show();
        }
      } catch (error) {
        logError(`[desktop-shell] failed to persist background notice ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  });

  mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
    const detail = `${validatedUrl || url}\n${errorCode}: ${errorDescription}`;
    logError(`[desktop-shell] failed to load ${detail}`);
    if (isMainFrame === false) {
      return;
    }
    showMainFailurePage("TaskHandoff failed to load", detail);
  });

  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    const detail = JSON.stringify(details, null, 2);
    logError(`[desktop-shell] render process gone ${detail}`);
    showMainFailurePage("TaskHandoff renderer stopped", detail);
  });

  void mainWindow.loadURL(url).catch((error) => {
    const detail = error instanceof Error ? error.stack || error.message : String(error);
    logError(`[desktop-shell] loadURL failed ${detail}`);
    showMainFailurePage("TaskHandoff failed to load", detail);
  });
  mainWindow.on("closed", () => {
    mainWindow = undefined;
  });

  function showMainFailurePage(title, detail) {
    if (failurePageShown) {
      logError(`[desktop-shell] suppressing recursive failure page ${title}: ${detail}`);
      return;
    }
    failurePageShown = true;
    void mainWindow?.loadURL(htmlDataUrl(renderFailurePage(title, detail))).catch((error) => {
      const loadError = error instanceof Error ? error.stack || error.message : String(error);
      logError(`[desktop-shell] failure page load failed ${loadError}`);
    });
  }
  return mainWindow;
}

function resolveControlPlaneWindowUrl(url) {
  const baseUrl = currentControlPlaneBaseUrl();
  return validateControlPlaneWindowUrl(url, { baseUrl });
}

function currentControlPlaneBaseUrl() {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.getURL().startsWith("http")) {
    return mainWindow.webContents.getURL();
  }
  const endpoint = desktopServiceSupervisor.endpoint();
  if (!endpoint) throw new Error("The Desktop Control Plane endpoint is not available.");
  return endpoint;
}

function createControlPlaneWindow(url) {
  const parsedUrl = resolveControlPlaneWindowUrl(url);
  const identityKey = identityKeyFromPathname(parsedUrl.pathname);
  const instanceId = identityKey?.startsWith("instance:") ? identityKey.slice("instance:".length) : undefined;
  if (identityKey) {
    const existing = controlPlaneWindows.focusIdentity(identityKey);
    if (existing) {
      logInfo(`[desktop-shell] focused existing control plane window identity=${identityKey}`);
      return existing;
    }
  }
  logInfo(`[desktop-shell] creating control plane child window url=${parsedUrl.toString()} identity=${identityKey || ""}`);
  const initialSize = instanceId
    ? desktopWindowPreferences?.instanceDetailSize() || { width: 1280, height: 820 }
    : { width: 1280, height: 820 };
  const controlPlaneWindow = createDesktopBrowserWindow({
    ...initialSize,
    minWidth: identityKey ? 400 : 760,
    minHeight: 520,
    show: false,
    title: "TaskHandoff",
    icon: desktopIconPath(),
    backgroundColor: "#071013",
  }, childWindowChromeMetrics(), true);
  guardControlPlaneNavigation(controlPlaneWindow.webContents, parsedUrl.origin);
  controlPlaneWindow.webContents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) notificationPresentation.setViewedSessions(controlPlaneWindow.webContents, []);
  });
  if (identityKey) {
    let persistSizeTimer;
    const persistSize = () => {
      if (controlPlaneWindow.isDestroyed() || controlPlaneWindow.isMaximized() || controlPlaneWindow.isFullScreen()) return;
      if (controlPlaneWindows.metadata(controlPlaneWindow)?.kind === "instance-detail") {
        desktopWindowPreferences?.rememberInstanceDetailSize(controlPlaneWindow.getBounds());
      }
    };
    controlPlaneWindow.on("resize", () => {
      if (persistSizeTimer) clearTimeout(persistSizeTimer);
      persistSizeTimer = setTimeout(persistSize, 180);
    });
    controlPlaneWindow.on("close", persistSize);
    controlPlaneWindow.once("closed", () => {
      if (persistSizeTimer) clearTimeout(persistSizeTimer);
    });
  }
  const registered = controlPlaneWindows.register(controlPlaneWindow, identityKey
    ? metadataForKey(identityKey)
    : { kind: "repository" });
  if (registered.action !== "registered") {
    controlPlaneWindow.destroy();
    return registered;
  }
  controlPlaneWindow.once("ready-to-show", () => {
    logInfo(`[desktop-shell] control plane child window ready identity=${identityKey || ""}`);
    controlPlaneWindow.show();
  });
  controlPlaneWindow.webContents.on("did-fail-load", (_event, code, description, validatedUrl) => {
    logError(`[desktop-shell] control plane child window did-fail-load code=${code} description=${description} url=${validatedUrl}`);
  });
  controlPlaneWindow.webContents.on("render-process-gone", (_event, details) => {
    logError(`[desktop-shell] control plane child renderer gone reason=${details.reason} exitCode=${details.exitCode}`);
  });
  void controlPlaneWindow.loadURL(parsedUrl.toString()).catch((error) => {
    const detail = error instanceof Error ? error.stack || error.message : String(error);
    logError(`[desktop-shell] control plane window loadURL failed ${detail}`);
    if (!controlPlaneWindow.isDestroyed()) controlPlaneWindow.close();
  });
  return { action: "opened", instanceId, key: identityKey, window: controlPlaneWindow };
}

function createAppWindow(url) {
  const parsedUrl = resolveAppWindowUrl(url);
  if (!["http:", "https:"].includes(parsedUrl.protocol)) {
    throw new Error("Only HTTP(S) app windows are supported.");
  }
  const appWindow = createDesktopBrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 760,
    minHeight: 520,
    parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
    show: false,
    title: "TaskHandoff App",
    icon: desktopIconPath(),
    backgroundColor: "#071013",
  }, childWindowChromeMetrics());
  const appView = new BrowserView({
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const resizeAppView = () => {
    if (appWindow.isDestroyed()) {
      return;
    }
    const [width, height] = appWindow.getContentSize();
    const headerHeight = desktopWindowChromeMode() === "macos-overlay" ? 0 : 42;
    appView.setBounds({ x: 0, y: headerHeight, width, height: Math.max(0, height - headerHeight) });
  };
  appWindow.setBrowserView(appView);
  resizeAppView();
  appWindow.on("resize", resizeAppView);
  appWindow.on("closed", () => {
    appWindow.removeListener("resize", resizeAppView);
  });
  openExternalWindowsOnly(appView.webContents);
  appWindow.once("ready-to-show", () => {
    appWindow.show();
  });
  void appView.webContents.loadURL(parsedUrl.toString()).catch((error) => {
    const detail = error instanceof Error ? error.stack || error.message : String(error);
    logError(`[desktop-shell] app view loadURL failed ${detail}`);
  });
  void appWindow.loadURL(htmlDataUrl(renderAppWindowPage(parsedUrl.toString()))).catch((error) => {
    const detail = error instanceof Error ? error.stack || error.message : String(error);
    logError(`[desktop-shell] app window loadURL failed ${detail}`);
    void appWindow.loadURL(htmlDataUrl(renderFailurePage("TaskHandoff app failed to load", detail))).catch((failureError) => {
      const failureDetail = failureError instanceof Error ? failureError.stack || failureError.message : String(failureError);
      logError(`[desktop-shell] app failure page load failed ${failureDetail}`);
    });
  });
  return appWindow;
}

function resolveAppWindowUrl(url) {
  const value = String(url || "");
  if (/^[a-z][a-z\d+\-.]*:/i.test(value)) {
    return new URL(value);
  }
  const base = currentControlPlaneBaseUrl();
  return new URL(value, base);
}

function localHttpUrl(host, port) {
  return `http://${host}:${port}`;
}

function parseNodeAgentIpcEndpoint(endpoint) {
  return endpoint.startsWith(NODE_AGENT_IPC_ENDPOINT_PREFIX)
    ? decodeURIComponent(endpoint.slice(NODE_AGENT_IPC_ENDPOINT_PREFIX.length))
    : undefined;
}

// Readiness probes must never outlive a poll interval: a pipe that accepts the
// connection but never answers would otherwise stall the whole wait loop.
const DESKTOP_READINESS_PROBE_TIMEOUT_MS = 2_000;
const DESKTOP_READINESS_POLL_MS = 250;
const DESKTOP_READINESS_PROGRESS_INTERVAL_MS = 5_000;

function readinessProbeSignal() {
  return AbortSignal.timeout(DESKTOP_READINESS_PROBE_TIMEOUT_MS);
}

function reportReadinessProgress(label, startedAt, nextProgressAt, details) {
  const elapsedMs = Date.now() - startedAt;
  if (elapsedMs < nextProgressAt) return nextProgressAt;
  logStartupProgress(`[desktop-shell] still waiting for ${label} elapsedMs=${elapsedMs} ${details}`);
  return elapsedMs + DESKTOP_READINESS_PROGRESS_INTERVAL_MS;
}

function fetchNodeAgentIpcHealth(socketPath) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      socketPath,
      method: "GET",
      path: "/api/node-agent/health",
      headers: {
        host: "task-handoff-node-agent.local",
      },
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let payload = {};
        try {
          payload = text ? JSON.parse(text) : {};
        } catch {
          payload = {};
        }
        resolve({
          ok: response.statusCode >= 200 && response.statusCode < 300,
          status: response.statusCode || 500,
          payload,
        });
      });
    });
    request.setTimeout(DESKTOP_READINESS_PROBE_TIMEOUT_MS, () => {
      request.destroy(new Error(`Node agent IPC health probe timed out after ${DESKTOP_READINESS_PROBE_TIMEOUT_MS}ms.`));
    });
    request.on("error", reject);
    request.end();
  });
}

async function fetchNodeAgentHealth(endpoint) {
  const ipcPath = parseNodeAgentIpcEndpoint(endpoint);
  if (ipcPath) {
    return fetchNodeAgentIpcHealth(ipcPath);
  }
  const response = await fetch(`${endpoint.replace(/\/$/, "")}/api/node-agent/health`, { signal: readinessProbeSignal() });
  return {
    ok: response.ok,
    status: response.status,
    payload: await response.json().catch(() => ({})),
  };
}

async function canBindPort(host, port) {
  const occupied = await new Promise((resolve) => {
    const socket = net.createConnection({ host: host === "0.0.0.0" ? "127.0.0.1" : host, port });
    const finish = (connected) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(connected);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.setTimeout(250, () => finish(false));
  });
  if (occupied) return false;
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, host);
  });
}

async function findAvailablePort(host, preferredPort, attempts = 20, label = "Desktop service") {
  for (let offset = 0; offset < attempts; offset += 1) {
    const port = preferredPort + offset;
    if (await canBindPort(host, port)) {
      return port;
    }
  }
  throw new Error(`No available ${label} port found starting at ${preferredPort}.`);
}

function startControlPlane(options = {}) {
  const { root } = resolveDesktopRuntimePaths({ packaged: app.isPackaged, resourcesPath: process.resourcesPath });
  const validation = validateDesktopInputs({ root });
  if (!validation.cliReady) {
    throw new Error(`TaskHandoff CLI entry was not found at ${validation.cliEntry}. Run the repository build first.`);
  }
  if (!validation.staticReady) {
    throw new Error(`Control Plane UI was not found at ${validation.staticDir}. Run pnpm run control-plane-ui:build first.`);
  }

  const nodeCommand = resolveNodeCommand(process.env, { packaged: app.isPackaged, servesUi: true });
  const host = options.host || resolveControlPlaneHost();
  const port = options.port || resolveControlPlanePort();
  const args = buildControlPlaneArgs({ root, host, port });
  const processCwd = resolveDesktopProcessCwd(process.env, { packaged: app.isPackaged, root });
  fs.mkdirSync(processCwd, { recursive: true });
  controlPlaneProcess = spawn(nodeCommand, args, {
    cwd: processCwd,
    env: {
      ...buildDesktopChildProcessEnv(process.env, {
        packaged: app.isPackaged,
        version: app.getVersion(),
        overrides: {
          TASK_HANDOFF_CONTROL_PLANE_HOST: host,
          TASK_HANDOFF_CONTROL_PLANE_PORT: String(port),
          TASK_HANDOFF_NODE_AGENT_CONTROL_ENDPOINT: options.nodeAgentControlEndpoint || resolveNodeAgentControlEndpoint(),
          TASK_HANDOFF_NODE_AGENT_ENDPOINT: options.nodeAgentEndpoint || nodeAgentUrl(),
          TASK_HANDOFF_MARKET_CATALOG_PUBLIC_KEY: resolveMarketCatalogPublicKey(process.env, {
            packaged: app.isPackaged,
            resourcesPath: process.resourcesPath,
          }),
        },
      }),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  ownsControlPlaneProcess = true;
  const child = controlPlaneProcess;

  superviseDesktopChild(child, {
    label: "control-plane",
    command: nodeCommand,
    cwd: processCwd,
    logInfo,
    logError,
    onError: (error) => childProcessSpawnErrors.set(child, error),
    onExit: () => {
      controlPlaneProcess = undefined;
      ownsControlPlaneProcess = false;
      desktopServiceSupervisor.markComponentStopped("control-plane");
    },
  });

  return child;
}

function startNodeAgent(options = {}) {
  const { root, assetsRoot } = resolveDesktopRuntimePaths({ packaged: app.isPackaged, resourcesPath: process.resourcesPath });
  const validation = validateDesktopInputs({ root });
  if (!validation.cliReady) {
    throw new Error(`TaskHandoff CLI entry was not found at ${validation.cliEntry}. Run the repository build first.`);
  }

  const nodeCommand = resolveNodeCommand(process.env, { packaged: app.isPackaged, execPath: process.execPath });
  const host = options.host || resolveNodeAgentHost();
  const port = options.port || resolveNodeAgentPort();
  const args = buildNodeAgentArgs({ root, host, port });
  const processCwd = resolveDesktopProcessCwd(process.env, { packaged: app.isPackaged, root });
  fs.mkdirSync(processCwd, { recursive: true });
  const logDir = path.join(resolveNodeAgentDataDir(), "logs");
  fs.mkdirSync(logDir, { recursive: true });
  const stdout = fs.openSync(path.join(logDir, "node-agent.out.log"), "a", 0o600);
  const stderr = fs.openSync(path.join(logDir, "node-agent.err.log"), "a", 0o600);
  try {
    nodeAgentProcess = spawn(nodeCommand, args, {
      cwd: processCwd,
      detached: true,
      env: {
        ...buildDesktopChildProcessEnv(process.env, {
          packaged: app.isPackaged,
          version: app.getVersion(),
          overrides: {
            TASK_HANDOFF_NODE_AGENT_HOST: host,
            TASK_HANDOFF_NODE_AGENT_PORT: String(port),
            TASK_HANDOFF_BUNDLED_RUNTIME_DIR: process.env.TASK_HANDOFF_BUNDLED_RUNTIME_DIR || path.join(assetsRoot, "release", "runtime-artifacts"),
            TASK_HANDOFF_ASSISTANT_PROFILE_DIR: process.env.TASK_HANDOFF_ASSISTANT_PROFILE_DIR || path.join(assetsRoot, "packages", "node-agent", "assistant-profile"),
            TASK_HANDOFF_ASSISTANT_WORKSPACE_DIR: resolveAssistantWorkspaceDir(process.env),
            TASK_HANDOFF_LOCAL_CONTROLLED_COMMAND_ARGV: JSON.stringify([nodeCommand, validation.cliEntry, "web"]),
            TASK_HANDOFF_LOCAL_INSTANCE_PORT_CONFLICT: "allocate",
            TASK_HANDOFF_NODE_AGENT_PORT_CONFLICT: "allocate",
          },
        }),
      },
      stdio: ["ignore", stdout, stderr],
      windowsHide: true,
    });
  } finally {
    fs.closeSync(stdout);
    fs.closeSync(stderr);
  }
  const child = nodeAgentProcess;

  superviseDesktopChild(child, {
    label: "node-agent",
    command: nodeCommand,
    cwd: processCwd,
    logInfo,
    logError,
    onError: (error) => childProcessSpawnErrors.set(child, error),
    onExit: () => {
      nodeAgentProcess = undefined;
      desktopServiceSupervisor.markComponentStopped("node-agent");
    },
  });

  return child;
}

async function waitForControlPlane(url, child, options = {}) {
  const timeoutMs = options.timeoutMs ?? resolveDesktopServiceReadyTimeoutMs();
  const expectedDataDir = options.dataDir || resolveDataDir();
  const expectedHost = options.host || resolveControlPlaneHost();
  const expectedPort = options.port || resolveControlPlanePort();
  const startedAt = Date.now();
  let nextProgressAt = startedAt + DESKTOP_READINESS_PROGRESS_INTERVAL_MS;
  while (Date.now() - startedAt < timeoutMs) {
    const spawnError = childProcessSpawnErrors.get(child);
    if (spawnError) {
      throw new Error(`Control Plane failed to spawn: ${spawnError.message}`);
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Control Plane exited before becoming ready code=${child.exitCode ?? ""} signal=${child.signalCode ?? ""}.`);
    }
    try {
      const response = await fetch(`${url}/api/health`, { signal: readinessProbeSignal() });
      if (response.ok) {
        const payload = await response.json();
        const health = payload?.data;
        const owner = inspectStartedDesktopControlPlane({
          pid: child.pid,
          dataDir: expectedDataDir,
          host: expectedHost,
          port: expectedPort,
        });
        if (
          health?.ok === true
          && health?.role === "control-plane"
          && health?.build?.component === "control-plane"
          && owner.status === "running"
        ) {
          return;
        }
      }
    } catch {
      // The server is still starting.
    }
    nextProgressAt = reportReadinessProgress("Control Plane", startedAt, nextProgressAt, `pid=${child.pid} url=${url}`);
    await delay(DESKTOP_READINESS_POLL_MS);
  }
  throw new Error(`Control Plane did not become ready at ${url} within ${timeoutMs}ms (pid=${child.pid}).`);
}

async function waitForNodeAgent(endpoint, child, options = {}) {
  const timeoutMs = options.timeoutMs ?? resolveDesktopServiceReadyTimeoutMs();
  const startedAt = Date.now();
  let nextProgressAt = startedAt + DESKTOP_READINESS_PROGRESS_INTERVAL_MS;
  while (Date.now() - startedAt < timeoutMs) {
    const spawnError = childProcessSpawnErrors.get(child);
    if (spawnError) {
      throw new Error(`Node agent failed to spawn: ${spawnError.message}`);
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Node agent exited before becoming ready code=${child.exitCode ?? ""} signal=${child.signalCode ?? ""}.`);
    }
    try {
      const response = await fetchNodeAgentHealth(endpoint);
      if (response.ok && response.payload?.data?.role === "node-agent") {
        return response.payload.data;
      }
    } catch {
      // The agent is still starting.
    }
    nextProgressAt = reportReadinessProgress("node agent", startedAt, nextProgressAt, `pid=${child.pid} endpoint=${endpoint}`);
    await delay(DESKTOP_READINESS_POLL_MS);
  }
  throw new Error(`Node agent did not become ready at ${endpoint} within ${timeoutMs}ms (pid=${child.pid}).`);
}

function stopControlPlane() {
  if (!controlPlaneProcess || !ownsControlPlaneProcess) {
    return Promise.resolve();
  }
  const child = controlPlaneProcess;
  controlPlaneProcess = undefined;
  ownsControlPlaneProcess = false;
  return stopSupervisedDesktopChild(child, {
    label: "Control Plane",
    onForce: () => logError("[desktop-shell] forcing control plane to stop"),
  });
}

async function stopNodeAgent() {
  const child = nodeAgentProcess;
  nodeAgentProcess = undefined;
  const result = await stopExistingDesktopNodeAgent({
    dataDir: resolveNodeAgentDataDir(),
    logInfo,
    logError,
  });
  if (["absent", "stale"].includes(result.status) && child) {
    await stopSupervisedDesktopChild(child, {
      label: "Node agent",
      gracefulTimeoutMs: DESKTOP_NODE_AGENT_GRACEFUL_TIMEOUT_MS,
      forceTimeoutMs: DESKTOP_NODE_AGENT_FORCE_TIMEOUT_MS,
      onForce: () => logError("[desktop-shell] forcing node agent to stop after graceful shutdown timeout"),
    });
  }
  if (result.status === "foreign") {
    throw new Error(`Refusing to stop node agent pid=${result.owner.pid} owned by dataDir=${result.owner.dataDir}.`);
  }
  if (result.status === "unverified") {
    throw new Error(`Refusing to stop node agent pid=${result.owner.pid} because its process identity could not be verified.`);
  }
}

const desktopServiceLifecycle = createDesktopServiceLifecycle({ stopControlPlane, stopNodeAgent });
desktopQuitCoordinator = createDesktopQuitCoordinator({
  stop: (reason) => desktopServiceLifecycle.stop(reason),
  onStopping: () => {
    desktopServiceSupervisor.markStopping();
    controlPlaneWindows.closeAll();
  },
  onError: (error, reason) => logError(`[desktop-shell] failed to stop desktop services during ${reason} ${error instanceof Error ? error.stack || error.message : String(error)}`),
  onStopped: () => desktopServiceSupervisor.markStopped(),
});

async function confirmStopExistingControlPlane(owner) {
  const dataDirDetail = owner.dataDir ? `\n\nData directory: ${owner.dataDir}` : "";
  const result = await dialog.showMessageBox({
    type: "warning",
    title: "Control Plane already running",
    message: `A Control Plane is already running (pid=${owner.pid}). Quit it and continue starting TaskHandoff?`,
    detail: `The existing process must exit before Desktop can start. Active sessions in the existing Control Plane will be interrupted. If it does not exit gracefully, TaskHandoff will force it to stop.${dataDirDetail}`,
    buttons: ["Cancel", "Quit and Continue"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return result.response === 1;
}

async function boot() {
  desktopServiceSupervisor.markStarting();
  if (desktopFileLoggingEnabled()) {
    logInfo(`[desktop-shell] writing desktop logs to ${resolveDesktopLogFile()}`);
  }
  const controlPlaneAvailability = await ensureDesktopControlPlaneAvailable({
    confirmStop: (owner) => confirmStopExistingControlPlane(owner),
    logInfo,
    logError,
  });
  if (controlPlaneAvailability.action === "cancelled") {
    logInfo("[desktop-shell] startup cancelled because the existing Control Plane was left running");
    app.quit();
    return;
  }
  const nodeAgentDataDir = resolveNodeAgentDataDir();
  const nodeAgentControlEndpoint = resolveNodeAgentControlEndpoint();
  let bootNodeAgent;
  let nodeAgentReady = false;
  try {
    const controlPlaneHost = resolveControlPlaneHost();
    const controlPlanePort = await findAvailablePort(controlPlaneHost, resolveControlPlanePort(), 20, "control-plane");
    const url = localHttpUrl(controlPlaneHost, controlPlanePort);
    const nodeAgentHost = resolveNodeAgentHost();
    const nodeAgentPort = resolveNodeAgentPort();
    const ensuredNodeAgent = await ensureDesktopNodeAgent({
      dataDir: nodeAgentDataDir,
      start: () => startNodeAgent({ host: nodeAgentHost, port: nodeAgentPort }),
      waitUntilReady: (child) => waitForNodeAgent(nodeAgentControlEndpoint, child),
      logInfo,
      logError,
    });
    bootNodeAgent = ensuredNodeAgent.child;
    nodeAgentReady = true;
    desktopServiceSupervisor.markNodeAgentRunning();
    const nodeAgentHealth = ensuredNodeAgent.health;
    const actualNodeAgentPort = Number(nodeAgentHealth?.listener?.port) || nodeAgentPort;
    const nodeAgentEndpoint = localHttpUrl(nodeAgentHost, actualNodeAgentPort);
    const child = startControlPlane({ host: controlPlaneHost, port: controlPlanePort, nodeAgentEndpoint, nodeAgentControlEndpoint });
    await waitForControlPlane(url, child, { host: controlPlaneHost, port: controlPlanePort });
    desktopServiceLifecycle.markRunning();
    desktopServiceSupervisor.markRunning(url);
    desktopWindows.open();
    bootNodeAgent?.unref?.();
  } catch (error) {
    const detail = error instanceof Error ? error.stack || error.message : String(error);
    desktopServiceSupervisor.markDegraded(error);
    logStartupDiagnostic(`[desktop-shell] desktop services failed to start ${detail}`);
    await desktopServiceLifecycle.stop("boot-failure", { nodeAgentReady }).catch((cleanupError) => {
      logStartupDiagnostic(`[desktop-shell] failed to roll back desktop services ${cleanupError instanceof Error ? cleanupError.stack || cleanupError.message : String(cleanupError)}`);
    });
    if (nodeAgentReady) {
      bootNodeAgent?.unref?.();
    }
    desktopWindows.attach(createWindow(htmlDataUrl(renderFailurePage("TaskHandoff desktop services failed", detail))));
  }
}

async function prepareDesktopUpdateInstall() {
  await desktopQuitCoordinator.request("update");
}

const notificationPresentation = createNotificationPresentation({
  focusedWindow: () => BrowserWindow.getFocusedWindow(),
  mainWindow: () => mainWindow,
});

const desktopNotifications = createDesktopNotifications({
  Notification,
  canPresent: notificationPresentation.canPresent,
  open(target) {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      trustedControlPlaneSenderUrl(mainWindow.webContents);
      desktopWindows.open().webContents.send("task-handoff:notification-open", target);
    } catch {
      logError("[desktop-shell] notification target is no longer available");
    }
  },
  reportFailure: () => logError("[desktop-shell] system notification failed"),
});

function isNotificationWindow(event) {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return false;
  try {
    trustedControlPlaneSenderUrl(event.sender);
    return true;
  } catch {
    return false;
  }
}

function isNotificationOwner(event) {
  return event.sender === mainWindow?.webContents && isNotificationWindow(event);
}

ipcMain.on("task-handoff:notification-views", (event, keys) => {
  if (event.sender !== mainWindow?.webContents && isNotificationWindow(event)) notificationPresentation.setViewedSessions(event.sender, keys);
});
ipcMain.handle("task-handoff:notification-show", (event, input) => isNotificationOwner(event) && desktopNotifications.show(input));
ipcMain.on("task-handoff:notification-dismiss", (event, target) => {
  if (isNotificationOwner(event)) desktopNotifications.dismiss(target);
});
ipcMain.on("task-handoff:notification-clear", (event) => {
  if (isNotificationOwner(event)) desktopNotifications.clear();
});

ipcMain.handle("task-handoff:choose-project-folder", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Choose project folder",
    properties: ["openDirectory", "createDirectory"],
  });
  return result.canceled ? undefined : { path: result.filePaths[0] };
});

ipcMain.handle("task-handoff:open-local-path", async (_event, localPath) => {
  const normalized = normalizeDesktopLocalPath(localPath);
  if (!normalized || !path.isAbsolute(normalized)) return { ok: false, code: "invalid-local-path" };
  try {
    if (!fs.statSync(normalized).isDirectory()) return { ok: false, code: "local-path-not-directory" };
  } catch {
    return { ok: false, code: "local-path-unavailable" };
  }
  const error = await shell.openPath(normalized);
  return error ? { ok: false, code: "open-local-path-failed", error } : { ok: true };
});

ipcMain.handle("task-handoff:reveal-local-path", async (_event, localPath) => {
  const normalized = normalizeDesktopLocalPath(localPath);
  if (!normalized || !path.isAbsolute(normalized)) return { ok: false, code: "invalid-local-path" };
  try { if (!fs.statSync(normalized).isFile() && !fs.statSync(normalized).isDirectory()) return { ok: false, code: "local-path-unavailable" }; }
  catch { return { ok: false, code: "local-path-unavailable" }; }
  shell.showItemInFolder(normalized);
  return { ok: true };
});

ipcMain.handle("task-handoff:open-external-url", async (_event, value) => {
  let url;
  try {
    url = new URL(String(value || ""));
  } catch {
    return { ok: false, code: "invalid-url" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, code: "unsupported-url" };
  const error = await shell.openExternal(url.toString()).then(() => undefined).catch((cause) => cause instanceof Error ? cause.message : String(cause));
  return error ? { ok: false, code: "open-external-url-failed", error } : { ok: true };
});

function trustedDesktopClipboardSender(event) {
  try {
    trustedControlPlaneSenderUrl(event.sender);
    return true;
  } catch {
    return false;
  }
}

ipcMain.handle("task-handoff:clipboard-read-text", (event) => {
  if (!trustedDesktopClipboardSender(event)) return { ok: false, code: "desktop-clipboard-untrusted" };
  return { ok: true, text: desktopClipboard.readText() };
});

ipcMain.handle("task-handoff:clipboard-write-text", (event, value) => {
  if (!trustedDesktopClipboardSender(event)) return { ok: false, code: "desktop-clipboard-untrusted" };
  return desktopClipboard.writeText(value);
});

ipcMain.handle("task-handoff:open-app-window", (_event, url) => {
  createAppWindow(url);
  return { ok: true };
});

ipcMain.handle("task-handoff:th-mini-app-frontend-cache-read", (event, key) => {
  trustedControlPlaneSenderUrl(event.sender);
  return thMiniAppFrontendCache().read(key);
});
ipcMain.handle("task-handoff:th-mini-app-frontend-cache-read-file", (event, key, filePath) => {
  trustedControlPlaneSenderUrl(event.sender);
  return thMiniAppFrontendCache().readFile(key, filePath);
});
ipcMain.handle("task-handoff:th-mini-app-frontend-cache-begin-write", (event, key, delivery) => {
  trustedControlPlaneSenderUrl(event.sender);
  return thMiniAppFrontendCache().beginWrite(key, delivery);
});
ipcMain.handle("task-handoff:th-mini-app-frontend-cache-write-file", (event, token, filePath, bytes) => {
  trustedControlPlaneSenderUrl(event.sender);
  return thMiniAppFrontendCache().writeFile(token, filePath, bytes);
});
ipcMain.handle("task-handoff:th-mini-app-frontend-cache-commit-write", (event, token) => {
  trustedControlPlaneSenderUrl(event.sender);
  return thMiniAppFrontendCache().commitWrite(token);
});
ipcMain.handle("task-handoff:th-mini-app-frontend-cache-abort-write", (event, token) => {
  trustedControlPlaneSenderUrl(event.sender);
  return thMiniAppFrontendCache().abortWrite(token);
});
ipcMain.handle("task-handoff:th-mini-app-frontend-cache-remove", (event, key) => {
  trustedControlPlaneSenderUrl(event.sender);
  return thMiniAppFrontendCache().remove(key);
});
ipcMain.handle("task-handoff:th-mini-app-frontend-cache-clear", (event) => {
  trustedControlPlaneSenderUrl(event.sender);
  return thMiniAppFrontendCache().clear();
});

ipcMain.handle("task-handoff:th-mini-app-debug-prepare", (event, input) => {
  trustedControlPlaneSenderUrl(event.sender);
  if (!desktopThMiniAppDebugRegistry) return { ok: false, code: "TH_MINI_APP_DEBUG_UNAVAILABLE" };
  const record = input && typeof input === "object" ? input : {};
  return desktopThMiniAppDebugRegistry.prepareSurface({
    host: event.sender,
    instanceId: String(record.instanceId || ""),
    appId: String(record.appId || ""),
    entryDocumentUrl: String(record.entryDocumentUrl || ""),
  });
});

ipcMain.handle("task-handoff:th-mini-app-debug-register", async (event, input) => {
  trustedControlPlaneSenderUrl(event.sender);
  if (!desktopThMiniAppDebugRegistry) return { ok: false, code: "TH_MINI_APP_DEBUG_UNAVAILABLE" };
  const record = input && typeof input === "object" ? input : {};
  return desktopThMiniAppDebugRegistry.registerTarget({
    host: event.sender,
    surfaceRef: String(record.surfaceRef || ""),
    debugSessionRef: String(record.debugSessionRef || ""),
    targetRef: String(record.targetRef || ""),
    hostRelayPath: String(record.hostRelayPath || ""),
    handshakeNonce: String(record.handshakeNonce || ""),
  });
});

ipcMain.handle("task-handoff:th-mini-app-debug-release", (event, surfaceRef) => {
  trustedControlPlaneSenderUrl(event.sender);
  return desktopThMiniAppDebugRegistry?.releaseSurface(String(surfaceRef || "")) ?? { ok: true };
});

ipcMain.handle("task-handoff:th-mini-app-debug-devtools", (event, surfaceRef) => {
  trustedControlPlaneSenderUrl(event.sender);
  if (!desktopThMiniAppDebugRegistry) return { ok: false, code: "TH_MINI_APP_DEBUG_UNAVAILABLE" };
  return desktopThMiniAppDebugRegistry.openDevTools(String(surfaceRef || ""));
});

ipcMain.on("task-handoff:th-mini-app-debug-bridge-send", (event, envelope) => {
  desktopThMiniAppDebugRegistry?.handleBridgeSend({ sender: event.sender, envelope });
});

ipcMain.on("task-handoff:th-mini-app-debug-bridge-close", () => {
  // The Bridge session lifecycle is owned by the debug surface and opening lease.
});

async function ensureDesktopBrowserAgentControl(event, instanceId, senderUrl) {
  if (desktopBrowserPageHostState?.pageHost === "main-page-pool") {
    return { ok: false, code: "BROWSER_PAGE_HOST_UNAVAILABLE" };
  }
  try {
    logInfo(`[desktop-shell] embedded browser agent control ensure start instanceId=${instanceId} sender=${event.sender.id}`);
    await desktopBrowserChannelManager.ensureSource({
      controlPlaneUrl: senderUrl,
      instanceId,
      senderId: event.sender.id,
      host: event.sender,
      hostLabel: BrowserWindow.fromWebContents(event.sender)?.getTitle?.() || `Desktop window ${event.sender.id}`,
      pageHost: desktopBrowserPageHostState.pageHost,
      pageHostCapabilities: desktopBrowserPageHostState.capabilities,
      cdpIdentity: embeddedBrowserCdpIdentity({ userAgent: embeddedBrowserUserAgent() }),
    });
    const source = desktopBrowserChannelManager.infoFor(event.sender.id, instanceId);
    logInfo(`[desktop-shell] embedded browser agent control ensure ready instanceId=${instanceId} source=${source?.sourceRef || ""} ready=${source?.ready === undefined ? "" : source.ready}`);
    return {
      ok: true,
      ...(source?.sourceRef ? { sourceRef: source.sourceRef } : {}),
      ...(source?.ready !== undefined ? { ready: source.ready } : {}),
    };
  } catch (error) {
    logError(`[desktop-shell] embedded browser agent control unavailable instanceId=${instanceId} error=${error instanceof Error ? error.message : String(error)}`);
    return browserControlFailure(error);
  }
}

ipcMain.handle("task-handoff:browser-agent-control-ensure", async (event, instanceId) => {
  try {
    const senderUrl = trustedControlPlaneSenderUrl(event.sender);
    const normalized = String(instanceId || "").trim();
    if (!normalized || normalized.length > 160) return { ok: false, code: "BROWSER_INSTANCE_ID_INVALID" };
    return await ensureDesktopBrowserAgentControl(event, normalized, senderUrl);
  } catch (error) {
    logError(`[desktop-shell] browser agent control ensure rejected sender=${event.sender.id} error=${error instanceof Error ? error.message : String(error)}`);
    return browserControlFailure(error);
  }
});

ipcMain.handle("task-handoff:browser-context-prepare", async (event, instanceId) => {
  const normalized = String(instanceId || "").trim();
  if (!normalized || normalized.length > 160 || !desktopBrowserContexts) {
    return { ok: false, code: "browser-context-invalid" };
  }
  try {
    const senderUrl = trustedControlPlaneSenderUrl(event.sender);
    const context = await desktopBrowserContexts.prepare({
      controlPlaneUrl: senderUrl,
      instanceId: normalized,
      senderId: event.sender.id,
    });
    const agentControl = await ensureDesktopBrowserAgentControl(event, normalized, senderUrl);
    return { ok: true, ...context, agentControl };
  } catch (error) {
    logError(`[desktop-shell] browser context prepare failed instanceId=${normalized} error=${error instanceof Error ? error.message : String(error)}`);
    const code = error?.code || "browser-context-unavailable";
    return { ok: false, code, message: browserContextDiagnosticMessage(code, error) };
  }
});

ipcMain.handle("task-handoff:browser-clear-site-data", async (event, instanceId) => {
  try {
    const controlPlaneUrl = trustedControlPlaneSenderUrl(event.sender);
    if (!desktopBrowserContexts || typeof instanceId !== "string" || !instanceId.trim() || instanceId.length > 160) return { ok: false };
    await desktopBrowserContexts.clearSiteData({ controlPlaneUrl, instanceId: instanceId.trim(), senderId: event.sender.id });
    return { ok: true };
  } catch (error) {
    return browserControlFailure(error);
  }
});

function browserDownloadsForSender(event, contextId) {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return undefined;
  trustedControlPlaneSenderUrl(event.sender);
  return desktopBrowserContexts?.downloadsForReference(contextId, event.sender.id);
}

ipcMain.handle("task-handoff:browser-downloads", (event, contextId) => browserDownloadsForSender(event, contextId)?.snapshot());
ipcMain.handle("task-handoff:browser-download-action", async (event, contextId, action, target) => {
  const downloads = browserDownloadsForSender(event, contextId);
  return Boolean(downloads && await downloads.act(action, target, shell, app.getPath("downloads")));
});

ipcMain.handle("task-handoff:browser-context-release", async (event, contextId) => ({
  ok: Boolean(desktopBrowserContexts && await desktopBrowserContexts.release(String(contextId || ""), event.sender.id)),
}));

ipcMain.handle("task-handoff:browser-context-touch", (event, contextId) => ({
  ok: Boolean(desktopBrowserContexts?.touch(String(contextId || ""), event.sender.id)),
}));

ipcMain.handle("task-handoff:browser-control-info", (event, input) => {
  try {
    trustedControlPlaneSenderUrl(event.sender);
  } catch {
    return { ok: false, code: "BROWSER_CONTROL_UNAUTHORIZED" };
  }
  const instanceId = typeof input?.instanceId === "string" ? input.instanceId.trim() : "";
  const source = instanceId ? desktopBrowserChannelManager?.infoFor(event.sender.id, instanceId) : undefined;
  const state = desktopBrowserPageHostState;
  return {
    ok: true,
    pageHost: state?.pageHost || "renderer-webview",
    pageHostCapabilities: state?.capabilities || { backgroundCreation: false, surviveHostWindowClose: false, crossWindowAdopt: false },
    requestedPageHost: state?.requestedPageHost || "renderer-webview",
    degraded: Boolean(state?.degraded),
    ...(state?.degradedReason ? { degradedReason: state.degradedReason } : {}),
    ...(source?.sourceRef ? { sourceRef: source.sourceRef, generation: source.generation, ready: source.ready } : {}),
  };
});

ipcMain.handle("task-handoff:browser-tab-register", (event, input) => {
  try {
    trustedControlPlaneSenderUrl(event.sender);
    if (!desktopBrowserRegistry || !input || typeof input !== "object") throw browserControlError("BROWSER_GUEST_INVALID");
    const webContentsId = Number(input.webContentsId);
    logInfo(`[desktop-shell] browser tab register request sender=${event.sender.id} guest=${webContentsId} instanceId=${String(input.instanceId || "")} sessionKey=${String(input.sessionKey || "").slice(0, 160)}`);
    const entry = desktopBrowserRegistry.getByGuestId(webContentsId, event.sender.id);
    if (!entry) throw browserControlError("BROWSER_GUEST_NOT_FOUND");
    const instanceId = String(input.instanceId || "").trim();
    if (!instanceId || instanceId.length > 160) throw browserControlError("BROWSER_INSTANCE_ID_INVALID");
    const partitionInstanceId = entry.instanceId || desktopBrowserContexts?.instanceIdForPartition(event.sender.id, entry.partition);
    logInfo(`[desktop-shell] browser tab register guest=${webContentsId} partition=${entry.partition} guestInstanceId=${entry.instanceId || ""} resolvedInstanceId=${partitionInstanceId || ""}`);
    if (partitionInstanceId !== instanceId) throw browserControlError("BROWSER_GUEST_PARTITION_MISMATCH");
    const tab = desktopBrowserRegistry.register({
      senderId: event.sender.id,
      webContentsId,
      instanceId,
      sessionKey: input.sessionKey,
      partition: entry.partition,
      title: input.title,
      url: input.url,
      state: input.state,
      creationRef: input.creationRef,
    });
    logInfo(`[desktop-shell] browser tab register accepted sender=${event.sender.id} guest=${webContentsId} tabRef=${tab.tabRef}`);
    return { ok: true, tab };
  } catch (error) {
    logInfo(`[desktop-shell] browser tab register rejected sender=${event.sender.id} guest=${input?.webContentsId} code=${error?.code || ""} error=${error instanceof Error ? error.message : String(error)}`);
    return browserControlFailure(error);
  }
});

ipcMain.handle("task-handoff:browser-tab-update", (event, input) => {
  try {
    trustedControlPlaneSenderUrl(event.sender);
    if (!desktopBrowserRegistry || !input || typeof input !== "object") throw browserControlError("BROWSER_TAB_NOT_FOUND");
    const tab = desktopBrowserRegistry.update({ senderId: event.sender.id, ...input });
    return { ok: true, tab };
  } catch (error) {
    return browserControlFailure(error);
  }
});

ipcMain.handle("task-handoff:browser-tab-unregister", (event, input) => {
  try {
    trustedControlPlaneSenderUrl(event.sender);
    const webContentsId = Number(input?.webContentsId);
    return { ok: Boolean(desktopBrowserRegistry?.unregister({ senderId: event.sender.id, webContentsId })) };
  } catch (error) {
    return browserControlFailure(error);
  }
});

ipcMain.handle("task-handoff:browser-tab-list", (event, input) => {
  try {
    trustedControlPlaneSenderUrl(event.sender);
    return { ok: true, tabs: desktopBrowserRegistry?.listForRenderer({ senderId: event.sender.id, instanceId: input?.instanceId }) || [] };
  } catch (error) {
    return browserControlFailure(error);
  }
});

ipcMain.handle("task-handoff:browser-tab-close", async (event, tabRef) => {
  try {
    trustedControlPlaneSenderUrl(event.sender);
    if (!desktopBrowserRegistry) throw browserControlError("BROWSER_TAB_NOT_FOUND");
    const entry = desktopBrowserRegistry.getInternal(tabRef, event.sender.id);
    if (!entry) throw browserControlError("BROWSER_TAB_NOT_FOUND");
    if (!entry.host.isDestroyed?.()) entry.host.send("task-handoff:browser-tab-closed", { tabRef: entry.tabRef, instanceId: entry.instanceId });
    await desktopBrowserRegistry.close({ tabRef, senderId: event.sender.id });
    return { ok: true };
  } catch (error) {
    return browserControlFailure(error);
  }
});

ipcMain.handle("task-handoff:browser-target-attach", (event, tabRef) => {
  try {
    trustedControlPlaneSenderUrl(event.sender);
    if (!desktopBrowserRegistry) throw browserControlError("BROWSER_CONTROL_UNSUPPORTED");
    const tab = desktopBrowserRegistry.attachDebugger({ tabRef, senderId: event.sender.id });
    return { ok: true, tab };
  } catch (error) {
    return browserControlFailure(error);
  }
});

ipcMain.handle("task-handoff:browser-target-detach", (event, tabRef) => {
  try {
    trustedControlPlaneSenderUrl(event.sender);
    if (!desktopBrowserRegistry) throw browserControlError("BROWSER_CONTROL_UNSUPPORTED");
    return { ok: Boolean(desktopBrowserRegistry.detachDebugger({ tabRef, senderId: event.sender.id })) };
  } catch (error) {
    return browserControlFailure(error);
  }
});

ipcMain.handle("task-handoff:browser-cdp-send", async (event, input) => {
  try {
    trustedControlPlaneSenderUrl(event.sender);
    if (!desktopBrowserRegistry || !input || typeof input !== "object") throw browserControlError("BROWSER_CONTROL_UNSUPPORTED");
    const result = await desktopBrowserRegistry.sendCommand({ senderId: event.sender.id, ...input });
    return { ok: true, result };
  } catch (error) {
    return browserControlFailure(error);
  }
});

ipcMain.handle("task-handoff:browser-tab-favicon", async (event, webContentsId, url) => {
  trustedControlPlaneSenderUrl(event.sender);
  return desktopBrowserRegistry?.readFavicon({ senderId: event.sender.id, webContentsId, url });
});

ipcMain.handle("task-handoff:browser-tab-throttled", (event, webContentsId, throttled) => {
  const id = Number(webContentsId);
  const entry = desktopBrowserRegistry?.getByGuestId(id, event.sender.id);
  if (!entry || typeof entry.guest.setBackgroundThrottling !== "function") return { ok: false };
  desktopBrowserRegistry.setBackgroundThrottled({ webContentsId: id, senderId: event.sender.id, throttled });
  return { ok: true };
});

ipcMain.on("task-handoff:browser-capture-surface-ready", (_event, requestId) => {
  const pending = pendingBrowserCaptureSurfaces.get(String(requestId || ""));
  pending?.settle();
});

ipcMain.on("task-handoff:browser-diagnostic", (event, input) => {
  const message = input && typeof input === "object" && typeof input.message === "string"
    ? input.message.trim().slice(0, 240)
    : "";
  if (!message) return;
  const instanceId = input && typeof input === "object" && typeof input.instanceId === "string"
    ? input.instanceId.trim().slice(0, 160)
    : "";
  logInfo(`[desktop-shell] browser renderer diagnostic sender=${event.sender.id}${instanceId ? ` instanceId=${instanceId}` : ""} message=${message}`);
});

ipcMain.handle("task-handoff:open-control-plane-window", (_event, url) => {
  const result = createControlPlaneWindow(url);
  return { ok: true, action: result.action };
});

ipcMain.handle("task-handoff:open-instance-detail-window", (_event, instanceId) => {
  const normalized = String(instanceId || "").trim();
  if (!normalized) return { ok: false, code: "invalid-instance-id" };
  try {
    logInfo(`[desktop-shell] open instance detail window requested instanceId=${normalized}`);
    const result = createControlPlaneWindow(`/instance-detail/${encodeURIComponent(normalized)}`);
    return { ok: true, action: result.action, instanceId: normalized };
  } catch (error) {
    const detail = error instanceof Error ? error.stack || error.message : String(error);
    logError(`[desktop-shell] open instance detail window failed instanceId=${normalized} error=${detail}`);
    return { ok: false, action: "error", code: "window-open-failed", instanceId: normalized };
  }
});

ipcMain.handle("task-handoff:switch-instance-detail-window", (event, instanceId) => {
  const normalized = String(instanceId || "").trim();
  if (!normalized) return { ok: false, action: "error", code: "invalid-instance-id" };
  const targetWindow = BrowserWindow.fromWebContents(event.sender);
  if (!targetWindow || targetWindow.isDestroyed()) return { ok: false, action: "error", code: "invalid-window" };
  const result = controlPlaneWindows.switchInstance(targetWindow, normalized);
  return { ok: result.action !== "error", ...result };
});

function applySimpleWindowMinimumSize(window) {
  window.setMinimumSize(400, 520);
  if (window.isMaximized?.() || window.isFullScreen?.()) return;
  const bounds = window.getBounds();
  if (bounds.width < 400) window.setSize(400, bounds.height);
}

ipcMain.handle("task-handoff:open-simple-window", (_event, identityKey) => {
  const key = String(identityKey || "").trim();
  if (!isValidSimpleWindowIdentityKey(key)) return { ok: false, action: "error", code: "invalid-window-key", key };
  try {
    logInfo(`[desktop-shell] open simple window requested identity=${key}`);
    const result = createControlPlaneWindow(simpleWindowPathForKey(key));
    return { ok: true, action: result.action, key };
  } catch (error) {
    const detail = error instanceof Error ? error.stack || error.message : String(error);
    logError(`[desktop-shell] open simple window failed identity=${key} error=${detail}`);
    return { ok: false, action: "error", code: "window-open-failed", key };
  }
});

ipcMain.handle("task-handoff:switch-simple-window", (event, identityKey) => {
  const key = String(identityKey || "").trim();
  if (!isValidSimpleWindowIdentityKey(key)) return { ok: false, action: "error", code: "invalid-window-key", key };
  const targetWindow = BrowserWindow.fromWebContents(event.sender);
  if (!targetWindow || targetWindow.isDestroyed()) return { ok: false, action: "error", code: "invalid-window", key };
  const result = controlPlaneWindows.switchIdentity(targetWindow, key);
  if (result.action === "switched") applySimpleWindowMinimumSize(targetWindow);
  return { ok: result.action !== "error", ...result, key };
});

function senderInstanceDetailWindow(event) {
  const targetWindow = BrowserWindow.fromWebContents(event.sender);
  return targetWindow
    && !targetWindow.isDestroyed()
    && controlPlaneWindows.metadata(targetWindow)?.kind === "instance-detail"
    ? targetWindow
    : undefined;
}

ipcMain.handle("task-handoff:get-window-always-on-top", (event) => {
  const targetWindow = senderInstanceDetailWindow(event);
  return targetWindow
    ? { ok: true, alwaysOnTop: targetWindow.isAlwaysOnTop() }
    : { ok: false, code: "not-instance-window", alwaysOnTop: false };
});

ipcMain.handle("task-handoff:set-window-always-on-top", (event, enabled) => {
  const targetWindow = senderInstanceDetailWindow(event);
  if (!targetWindow || typeof enabled !== "boolean") {
    return { ok: false, code: targetWindow ? "invalid-enabled" : "not-instance-window", alwaysOnTop: false };
  }
  targetWindow.setAlwaysOnTop(enabled);
  return { ok: true, alwaysOnTop: targetWindow.isAlwaysOnTop() };
});

ipcMain.handle("task-handoff:window-action", (_event, action) => {
  const targetWindow = BrowserWindow.fromWebContents(_event.sender) || mainWindow;
  if (!targetWindow || targetWindow.isDestroyed()) {
    return { ok: false };
  }
  if (action === "minimize") {
    targetWindow.minimize();
  } else if (action === "toggle-maximize") {
    if (targetWindow.isMaximized()) {
      targetWindow.unmaximize();
    } else {
      targetWindow.maximize();
    }
  } else if (action === "close") {
    targetWindow.close();
  }
  return { ok: true, maximized: !targetWindow.isDestroyed() ? targetWindow.isMaximized() : false };
});

ipcMain.handle("task-handoff:set-window-chrome-theme", (_event, theme) => {
  const targetWindow = BrowserWindow.fromWebContents(_event.sender);
  if (!targetWindow || targetWindow.isDestroyed() || !["system", "light", "dark"].includes(theme)) {
    return { ok: false };
  }
  const resolvedTheme = resolveWindowChromeTheme(nativeTheme, theme);
  nativeTheme.themeSource = theme;
  targetWindow.setBackgroundColor(desktopWindowBackgroundColor(resolvedTheme));
  syncWindowChrome(targetWindow, resolvedTheme);
  return { ok: true };
});

ipcMain.handle("task-handoff:set-window-chrome-density", (event, density) => {
  const targetWindow = BrowserWindow.fromWebContents(event.sender);
  const metrics = mainWindowChromeMetrics(density);
  if (!targetWindow || targetWindow !== mainWindow || targetWindow.isDestroyed() || !metrics) {
    return { ok: false };
  }
  windowChromeBaseMetrics.set(targetWindow, metrics);
  syncWindowChrome(targetWindow);
  return { ok: true };
});

function senderControlPlaneWindow(event) {
  const targetWindow = BrowserWindow.fromWebContents(event.sender);
  if (!targetWindow || targetWindow.isDestroyed()) return undefined;
  if (targetWindow === mainWindow || controlPlaneWindows.metadata(targetWindow)) return targetWindow;
  return undefined;
}

ipcMain.handle("task-handoff:get-window-zoom", (event) => {
  const targetWindow = senderControlPlaneWindow(event);
  const state = targetWindow ? getDesktopZoomState(targetWindow.webContents, sendControlPlaneZoomChange) : undefined;
  return state ? { ok: true, ...state } : { ok: false, code: "not-control-plane-window" };
});

ipcMain.handle("task-handoff:change-window-zoom", (event, action) => {
  const targetWindow = senderControlPlaneWindow(event);
  const state = targetWindow ? changeDesktopZoom(targetWindow.webContents, action) : undefined;
  if (!state) return { ok: false, code: targetWindow ? "invalid-zoom-action" : "not-control-plane-window" };
  sendControlPlaneZoomChange(targetWindow.webContents, state);
  return { ok: true, ...state };
});

ipcMain.handle("task-handoff:desktop-update-get-state", () => desktopUpdater?.getState());
ipcMain.handle("task-handoff:desktop-update-check", () => desktopUpdater?.check());
ipcMain.handle("task-handoff:desktop-update-download", () => desktopUpdater?.download());
ipcMain.handle("task-handoff:desktop-update-install", () => desktopUpdater?.install());
ipcMain.handle("task-handoff:desktop-update-set-channel", (_event, channel) => desktopUpdater?.setChannel(channel));
ipcMain.handle("task-handoff:desktop-update-set-silent-download", (_event, enabled) => desktopUpdater?.setSilentDownload(enabled));
ipcMain.handle("task-handoff:desktop-update-open-release", () => {
  const url = desktopUpdater?.getState().releaseUrl || "https://github.com/edgestorage/task-handoff/releases";
  return shell.openExternal(url);
});

ipcMain.handle("task-handoff:set-diagnostic-logs-enabled", (_event, enabled) => {
  desktopFileLoggingOverride = enabled === true;
  if (desktopFileLoggingOverride) {
    logInfo(`[desktop-shell] diagnostic file logging enabled; writing to ${resolveDesktopLogFile()}`);
  } else {
    closeDesktopFileLog();
  }
  return { enabled: desktopFileLoggingOverride };
});

desktopWindows = createDesktopWindowManager({
  endpoint: () => desktopServiceSupervisor.endpoint(),
  create: (url) => createWindow(url),
});

function openDesktopSettings() {
  const window = desktopWindows.open();
  if (!window || window.isDestroyed()) return;
  const send = () => {
    if (!window.isDestroyed()) window.webContents.send("task-handoff:open-settings");
  };
  if (window.webContents.isLoadingMainFrame()) window.webContents.once("did-finish-load", send);
  else send();
}

function openDesktopInstance(instanceId, source) {
  try {
    createControlPlaneWindow(`/instance-detail/${encodeURIComponent(instanceId)}`);
  } catch (error) {
    logError(`[desktop-shell] ${source} failed to open instance window instanceId=${instanceId} error=${error instanceof Error ? error.stack || error.message : String(error)}`);
  }
}

function openDesktopSimpleWindow(identityKey, source) {
  try {
    createControlPlaneWindow(simpleWindowPathForKey(identityKey));
  } catch (error) {
    logError(`[desktop-shell] ${source} failed to open simple window identity=${identityKey} error=${error instanceof Error ? error.stack || error.message : String(error)}`);
  }
}

function activateExistingDesktopWindows() {
  return activateExistingDesktopWindow({
    windows: BrowserWindow.getAllWindows(),
    focusedWindow: BrowserWindow.getFocusedWindow(),
    onEmpty: () => desktopWindows.open(),
  });
}

const ownsDesktopInstanceLock = app.requestSingleInstanceLock();

if (!ownsDesktopInstanceLock) {
  logInfo("[desktop-shell] another Desktop process already owns the application lock; exiting");
  app.quit();
} else {
  app.on("second-instance", () => {
    desktopWindows.open();
  });
  app.on("browser-window-focus", (_event, window) => {
    if (isControlPlaneWindow(window)) lastActiveControlPlaneWindow = window;
  });

  app.whenReady().then(() => {
    if (process.platform === "win32") app.setAppUserModelId("com.taskhandoff.desktop");
    desktopClipboard.start();
    configureEmbeddedBrowserUserAgent({ app, defaultSession: session.defaultSession });
    configureDesktopWebAuthn({ app, platform: process.platform, logInfo, logError });
    configureDesktopWebAuthnSession(session.defaultSession);
    installDesktopApplicationMenu({
      Menu,
      platform: process.platform,
      locale: app.getLocale(),
      getWindow: activeControlPlaneWindow,
      onZoomChanged: (state, contents) => sendControlPlaneZoomChange(contents, state),
    });
    initializeDesktopBrowserControl();
    thMiniAppDebugPreloadPath = path.join(__dirname, "th-mini-app-debug-preload.cjs");
    desktopThMiniAppDebugRegistry = new DesktopThMiniAppDebugRegistry({
      preloadPath: thMiniAppDebugPreloadPath,
      configureWebAuthnSession: configureDesktopWebAuthnSession,
      logInfo,
      logError,
    });
    desktopBrowserContexts = new DesktopBrowserContextManager({
      fetch: (url, init) => fetchControlPlaneWithSessionCookies(url, init),
      WebSocket,
      session,
      userAgent: embeddedBrowserUserAgent(),
      logInfo,
      logError,
      configureWebAuthnSession: configureDesktopWebAuthnSession,
      onBrowserFailure: (failure) => broadcastBrowserLoadFailure(failure),
      onDownloadEvent: (event) => desktopBrowserChannelManager?.handleDownloadEvent(event),
      onDownloadChange: (senderId, partition, change) => {
        const sender = webContents.fromId(senderId);
        if (!sender || sender.isDestroyed()) return;
        try {
          trustedControlPlaneSenderUrl(sender);
          sender.send("task-handoff:browser-download-change", partition, change);
        } catch { /* The window may have navigated or closed. */ }
      },
      defaultDownloadPath: app.getPath("downloads"),
      chooseDownloadPath: (filename) => dialog.showSaveDialogSync({ defaultPath: path.join(app.getPath("downloads"), filename) }),
    });
    desktopBrowserChannelManager.setDownloadController({
      configure: (params) => desktopBrowserContexts.configureDownloads(params),
      cancel: (params) => desktopBrowserContexts.cancelDownload(params),
    });
    setDesktopDockIcon();
    desktopWindowPreferences = createDesktopWindowPreferences({
      file: path.join(app.getPath("userData"), "desktop-window-preferences.json"),
    });
    desktopDockMenu = createDesktopDockMenu({
      dock: process.platform === "darwin" ? app.dock : undefined,
      Menu,
      locale: app.getLocale(),
      onOpen: () => desktopWindows.open(),
      onOpenInstance: (instanceId) => openDesktopInstance(instanceId, "dock menu"),
    });
    desktopTray = createDesktopTray({
      Tray,
      Menu,
      nativeImage,
      iconPath: desktopTrayIconPath(),
      platform: process.platform,
      locale: app.getLocale(),
      supervisor: desktopServiceSupervisor,
      onOpen: () => desktopWindows.open(),
      onActivateExisting: activateExistingDesktopWindows,
      onSettings: openDesktopSettings,
      loadInstances: () => loadDesktopInstanceDirectory({
        endpoint: desktopServiceSupervisor.endpoint(),
        fetch: (url, init) => electronNet.fetch(url, { ...init, useSessionCookies: true }),
      }),
      onOpenInstance: (instanceId) => openDesktopInstance(instanceId, "tray"),
      onOpenStory: () => openDesktopSimpleWindow("story", "tray"),
      onInstanceDirectoryChange: (snapshot) => desktopDockMenu?.update(snapshot),
      onDirectoryError: (error) => logError(`[desktop-shell] tray failed to refresh instance directory ${error instanceof Error ? error.stack || error.message : String(error)}`),
      onQuit: () => app.quit(),
    });
    desktopUpdater = createDesktopUpdater({
      app,
      autoUpdater,
      BrowserWindow,
      logInfo,
      logError,
      install: prepareDesktopUpdateInstall,
    });
    desktopUpdater.start();
    void boot().catch((error) => {
      const detail = error instanceof Error ? error.stack || error.message : String(error);
      logStartupDiagnostic(`[desktop-shell] desktop boot rejected ${detail}`);
      dialog.showErrorBox("TaskHandoff failed to start", error instanceof Error ? error.message : String(error));
      app.quit();
    });
  });

  app.on("activate", () => {
    activateExistingDesktopWindows();
  });

  app.on("before-quit", (event) => {
    desktopUpdater?.stop();
    if (desktopQuitCoordinator.isReadyToExit()) {
      void desktopBrowserChannelManager?.close();
      void desktopBrowserContexts?.close();
      desktopServiceSupervisor.markStopped();
      desktopTray?.destroy();
      desktopDockMenu?.destroy();
      desktopTray = undefined;
      closeDesktopFileLog();
      return;
    }
    event.preventDefault();
    void desktopQuitCoordinator.request("quit").finally(() => {
      desktopTray?.destroy();
      desktopDockMenu?.destroy();
      desktopTray = undefined;
      desktopDockMenu = undefined;
      closeDesktopFileLog();
      app.quit();
    });
  });

  app.on("window-all-closed", () => {
    // Closing UI windows enters background service mode. Only an explicit quit stops services.
  });
}

async function fetchControlPlaneWithSessionCookies(url, init = {}) {
  const target = new URL(String(url));
  const cookieOrigins = [target.origin];
  if (target.hostname === "localhost") cookieOrigins.push(`${target.protocol}//127.0.0.1${target.port ? `:${target.port}` : ""}`);
  if (target.hostname === "127.0.0.1") cookieOrigins.push(`${target.protocol}//localhost${target.port ? `:${target.port}` : ""}`);
  const cookies = (await Promise.all(cookieOrigins.map((origin) => session.defaultSession.cookies.get({ url: origin }))) )
    .flat()
    .filter((cookie, index, all) => all.findIndex((candidate) => candidate.name === cookie.name && candidate.value === cookie.value) === index);
  logInfo(`[desktop-shell] browser auth cookie lookup host=${target.hostname} candidates=${cookieOrigins.length} found=${cookies.length}`);
  const cookieHeader = cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
  const headers = new Headers(init.headers || {});
  if (cookieHeader && !headers.has("cookie")) headers.set("cookie", cookieHeader);
  return electronNet.fetch(target.toString(), {
    ...init,
    headers,
    credentials: "include",
    useSessionCookies: true,
  });
}

function browserContextDiagnosticMessage(code, error) {
  const messages = {
    BROWSER_ACCESS_USER_REQUIRED: "Control Plane did not receive a signed-in user session. Restart the desktop app after signing in again.",
    BROWSER_TUNNEL_UNSUPPORTED: "This controlled instance does not support Browser Tunnel.",
    BROWSER_TUNNEL_HANDSHAKE_TIMEOUT: "Browser tunnel handshake timed out. Check that the node agent and controlled instance are running.",
    BROWSER_ACCESS_TOKEN_INVALID: "The browser access authorization expired. Close this tab and open a new one.",
    "browser-context-invalid": "This browser context request is not trusted.",
    "browser-context-unavailable": "Browser tunnel could not be established.",
  };
  if (messages[code]) return messages[code];
  if (error instanceof Error && error.message && !(/[\\n\\r]/.test(error.message))) return error.message.slice(0, 240);
  return code ? `Browser access failed (${code}).` : "Browser access could not be prepared.";
}
