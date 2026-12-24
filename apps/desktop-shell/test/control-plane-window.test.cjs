const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { resolveControlPlaneWindowUrl } = require("../src/config.cjs");
const {
  identityKeyFromPathname,
  isValidSimpleWindowIdentityKey,
  metadataForKey,
  simpleWindowPathForKey,
} = require("../src/control-plane-window-routes.cjs");

const preloadSource = fs.readFileSync(path.join(__dirname, "../src/preload.cjs"), "utf8");
const mainSource = fs.readFileSync(path.join(__dirname, "../src/main.cjs"), "utf8");

test("control plane child windows are restricted to approved same-origin routes", () => {
  const baseUrl = "http://127.0.0.1:18081/dashboard";
  assert.equal(
    resolveControlPlaneWindowUrl("/repository-workspace?project=one", { baseUrl }).toString(),
    "http://127.0.0.1:18081/repository-workspace?project=one",
  );
  assert.equal(
    resolveControlPlaneWindowUrl("/instance-detail/instance%20one", { baseUrl }).toString(),
    "http://127.0.0.1:18081/instance-detail/instance%20one",
  );
  for (const pathname of ["/home-window", "/story-window", "/board-window", "/ai-window", "/agent-window"]) {
    assert.equal(resolveControlPlaneWindowUrl(pathname, { baseUrl }).toString(), `${baseUrl.split("/dashboard")[0]}${pathname}`);
  }
  assert.throws(
    () => resolveControlPlaneWindowUrl("http://example.com/repository-workspace", { baseUrl }),
    /same-origin control plane/,
  );
  assert.throws(
    () => resolveControlPlaneWindowUrl("/settings", { baseUrl }),
    /approved control plane child window/,
  );
  assert.throws(() => resolveControlPlaneWindowUrl("/instance-detail/a/b", { baseUrl }), /approved control plane child window/);
  assert.throws(() => resolveControlPlaneWindowUrl("/instance-detail/a?other=b", { baseUrl }), /query parameters/);
  assert.throws(() => resolveControlPlaneWindowUrl("/instance-detail/a#other", { baseUrl }), /fragments/);
  assert.throws(() => resolveControlPlaneWindowUrl("/story-window/other", { baseUrl }), /approved control plane child window/);
  assert.throws(() => resolveControlPlaneWindowUrl("/story-window?other=b", { baseUrl }), /query parameters/);
  assert.throws(() => resolveControlPlaneWindowUrl("/story-window#other", { baseUrl }), /fragments/);
  assert.throws(() => resolveControlPlaneWindowUrl("/instance-detail/%20a%20", { baseUrl }), /Instance detail window id is invalid/);
  assert.throws(() => resolveControlPlaneWindowUrl("/instance-detail/%E0%A4%A", { baseUrl }), /Instance detail window id is invalid/);
});

test("simple window route helpers keep instance and static identities distinct", () => {
  assert.equal(identityKeyFromPathname("/story-window"), "story");
  assert.equal(identityKeyFromPathname("/instance-detail/instance%20one"), "instance:instance one");
  assert.equal(identityKeyFromPathname("/story-window/extra"), undefined);
  assert.equal(identityKeyFromPathname("/instance-detail/%20a%20"), undefined);
  assert.equal(identityKeyFromPathname("/instance-detail/%E0%A4%A"), undefined);
  assert.equal(isValidSimpleWindowIdentityKey("instance:instance one"), true);
  assert.equal(isValidSimpleWindowIdentityKey("instance: instance one"), false);
  assert.equal(isValidSimpleWindowIdentityKey("instance:bad/id"), false);
  assert.equal(isValidSimpleWindowIdentityKey("unknown"), false);
  assert.equal(simpleWindowPathForKey("board"), "/board-window");
  assert.equal(simpleWindowPathForKey("instance:instance one"), "/instance-detail/instance%20one");
  assert.deepEqual(metadataForKey("story"), { kind: "simple-window", key: "story" });
  assert.deepEqual(metadataForKey("instance:a"), { kind: "instance-detail", key: "instance:a", instanceId: "a" });
});

test("control plane child windows use the compact content-backed titlebar", () => {
  const createWindowSource = mainSource.match(/function createControlPlaneWindow\(url\) \{[\s\S]*?\n\}/)?.[0] || "";
  assert.match(createWindowSource, /createDesktopBrowserWindow\(\{[\s\S]*?\}, childWindowChromeMetrics\(\), true\)/);
  assert.match(mainSource, /\.\.\.desktopTitleBarOptions\(metrics\)[\s\S]*?windowChromeBaseMetrics\.set\(window, metrics\);[\s\S]*?window\.webContents\.on\("did-finish-load", \(\) => syncWindowChrome\(window\)\)/);
  assert.match(mainSource, /function createDesktopBrowserWindow\([\s\S]*?webPreferences: desktopWindowWebPreferences\(controlPlane\)[\s\S]*?openExternalWindowsOnly\(window\.webContents\)/);
  assert.match(mainSource, /function createDesktopBrowserWindow\([\s\S]*?keepMacOSWindowControlsAnchored\(window\);[\s\S]*?openExternalWindowsOnly\(window\.webContents\)/);
  assert.match(createWindowSource, /minWidth: identityKey \? 400 : 760/);
  assert.match(createWindowSource, /minHeight: 520/);
  assert.doesNotMatch(createWindowSource, /minimizable:\s*false|maximizable:\s*false/);
  assert.match(createWindowSource, /const initialSize = instanceId[\s\S]*?desktopWindowPreferences\?\.instanceDetailSize\(\)/);
  assert.match(createWindowSource, /controlPlaneWindow\.on\("resize"[\s\S]*?setTimeout\(persistSize, 180\)/);
  assert.match(createWindowSource, /rememberInstanceDetailSize\(controlPlaneWindow\.getBounds\(\)\)/);
});

test("standalone identity windows support native minimize and maximize actions", () => {
  const handler = mainSource.match(/ipcMain\.handle\("task-handoff:window-action"[\s\S]*?\n\}\);/)?.[0] || "";
  assert.doesNotMatch(handler, /window-action-unsupported/);
  assert.match(handler, /if \(action === "minimize"\) \{\s*targetWindow\.minimize\(\);/);
  assert.match(handler, /else if \(action === "toggle-maximize"\) \{[\s\S]*?targetWindow\.maximize\(\);/);
  assert.match(mainSource, /ipcMain\.handle\("task-handoff:open-simple-window"[\s\S]*?isValidSimpleWindowIdentityKey\(key\)[\s\S]*?createControlPlaneWindow\(simpleWindowPathForKey\(key\)\)/);
  assert.match(mainSource, /ipcMain\.handle\("task-handoff:switch-simple-window"[\s\S]*?controlPlaneWindows\.switchIdentity\(targetWindow, key\)/);
  assert.match(mainSource, /function applySimpleWindowMinimumSize\(window\) \{\s*window\.setMinimumSize\(400, 520\);[\s\S]*?if \(bounds\.width < 400\) window\.setSize\(400, bounds\.height\);/);
  assert.match(mainSource, /if \(result\.action === "switched"\) applySimpleWindowMinimumSize\(targetWindow\);/);
});

test("the main window and live theme changes keep the native surface aligned with the renderer", () => {
  const createWindowSource = mainSource.match(/function createWindow\(url\) \{[\s\S]*?\n\}/)?.[0] || "";
  assert.match(createWindowSource, /backgroundColor: desktopWindowBackgroundColor\("dark"\)/);
  assert.doesNotMatch(createWindowSource, /backgroundColor: "#eef3f4"/);
  assert.match(mainSource, /ipcMain\.handle\("task-handoff:set-window-chrome-theme"[\s\S]*?!\["system", "light", "dark"\]\.includes\(theme\)/);
  assert.match(mainSource, /ipcMain\.handle\("task-handoff:set-window-chrome-theme"[\s\S]*?targetWindow\.setBackgroundColor\(desktopWindowBackgroundColor\(resolvedTheme\)\)/);
  assert.match(mainSource, /nativeTheme\.themeSource = theme;[\s\S]*?syncWindowChrome\(targetWindow, resolvedTheme\)/);
});

test("only the main window can synchronize native chrome density", () => {
  const handler = mainSource.match(/ipcMain\.handle\("task-handoff:set-window-chrome-density"[\s\S]*?\n\}\);/)?.[0] || "";
  assert.match(handler, /targetWindow !== mainWindow/);
  assert.match(handler, /const metrics = mainWindowChromeMetrics\(density\);[\s\S]*?!metrics\)/);
  assert.match(handler, /windowChromeBaseMetrics\.set\(targetWindow, metrics\);\s*syncWindowChrome\(targetWindow\)/);
});

test("desktop delegates titlebar dragging to the native window region", () => {
  assert.doesNotMatch(mainSource, /task-handoff:window-drag|windowDragStates|\.setPosition\(/);
  assert.doesNotMatch(preloadSource, /task-handoff:window-drag|windowDrag/);
});

test("preload API delegates privileged desktop operations through IPC", async () => {
  const invocations = [];
  const sends = [];
  const listeners = new Map();
  let exposedApi;
  const ipcRenderer = {
    invoke: async (...args) => {
      invocations.push(args);
      return args;
    },
    send: (...args) => sends.push(args),
    on: (channel, listener) => listeners.set(channel, listener),
    removeListener: (channel, listener) => {
      if (listeners.get(channel) === listener) listeners.delete(channel);
    },
  };
  const electron = {
    contextBridge: {
      exposeInMainWorld: (name, value) => {
        assert.equal(name, "taskHandoffDesktop");
        exposedApi = value;
      },
    },
    ipcRenderer,
    webUtils: { getPathForFile: (file) => `/files/${file.name}` },
  };
  vm.runInNewContext(preloadSource, {
    process: { platform: "darwin" },
    require: (specifier) => {
      assert.equal(specifier, "electron", "sandbox preload must only load Electron's supported module");
      return electron;
    },
  });
  const api = exposedApi;

  assert.equal(api.windowChrome.mode, "macos-overlay");
  assert.equal(api.windowChrome.supportsDensity, true);
  assert.equal(api.getPathForFile({ name: "project" }), "/files/project");
  await api.openLocalPath("/projects/task-handoff");
  await api.openControlPlaneWindow("/repository-workspace");
  await api.openInstanceDetailWindow("instance-a");
  await api.switchInstanceDetailWindow("instance-b");
  await api.openSimpleWindow("story");
  await api.switchSimpleWindow("board");
  await api.getWindowAlwaysOnTop();
  await api.setWindowAlwaysOnTop(true);
  await api.setWindowChromeDensity("compact");
  await api.setWindowChromeDensity("compact-window");
  await api.zoom.getState();
  await api.zoom.change("in");
  let zoomState;
  const stopZoomChanged = api.zoom.onChanged((next) => { zoomState = next; });
  listeners.get("task-handoff:window-zoom-changed")({}, { factor: 1.05, canZoomIn: true, canZoomOut: true });
  assert.deepEqual(zoomState, { factor: 1.05, canZoomIn: true, canZoomOut: true });
  stopZoomChanged();
  assert.equal(listeners.has("task-handoff:window-zoom-changed"), false);
  let settingsOpened = 0;
  const stopOpenSettings = api.onOpenSettings(() => { settingsOpened += 1; });
  listeners.get("task-handoff:open-settings")();
  assert.equal(settingsOpened, 1);
  stopOpenSettings();
  assert.equal(listeners.has("task-handoff:open-settings"), false);
  await api.setDiagnosticLogsEnabled(true);
  await api.desktopUpdates.check();
  await api.desktopUpdates.setSilentDownload(false);
  await api.desktopUpdates.install();
  assert.deepEqual(invocations, [
    ["task-handoff:open-local-path", "/projects/task-handoff"],
    ["task-handoff:open-control-plane-window", "/repository-workspace"],
    ["task-handoff:open-instance-detail-window", "instance-a"],
    ["task-handoff:switch-instance-detail-window", "instance-b"],
    ["task-handoff:open-simple-window", "story"],
    ["task-handoff:switch-simple-window", "board"],
    ["task-handoff:get-window-always-on-top"],
    ["task-handoff:set-window-always-on-top", true],
    ["task-handoff:set-window-chrome-density", "compact"],
    ["task-handoff:set-window-chrome-density", "compact-window"],
    ["task-handoff:get-window-zoom"],
    ["task-handoff:change-window-zoom", "in"],
    ["task-handoff:set-diagnostic-logs-enabled", true],
    ["task-handoff:desktop-update-check"],
    ["task-handoff:desktop-update-set-silent-download", false],
    ["task-handoff:desktop-update-install"],
  ]);
  assert.equal(sends.length, 0);

  let state;
  const unsubscribe = api.desktopUpdates.onStateChanged((next) => { state = next; });
  const channel = "task-handoff:desktop-update-state";
  listeners.get(channel)({}, { status: "ready" });
  assert.deepEqual(state, { status: "ready" });
  unsubscribe();
  assert.equal(listeners.has(channel), false);
});

test("desktop local-path opening is restricted to an existing absolute directory", () => {
  const handler = mainSource.match(/ipcMain\.handle\("task-handoff:open-local-path"[\s\S]*?\n\}\);/)?.[0] || "";
  assert.match(handler, /normalizeDesktopLocalPath\(localPath\)/);
  assert.match(handler, /path\.isAbsolute\(normalized\)/);
  assert.match(handler, /fs\.statSync\(normalized\)\.isDirectory\(\)/);
  assert.match(handler, /shell\.openPath\(normalized\)/);
});

test("desktop local-path reveal normalizes Windows paths before opening the file manager", () => {
  const handler = mainSource.match(/ipcMain\.handle\("task-handoff:reveal-local-path"[\s\S]*?\n\}\);/)?.[0] || "";
  assert.match(handler, /normalizeDesktopLocalPath\(localPath\)/);
  assert.match(handler, /path\.isAbsolute\(normalized\)/);
  assert.match(handler, /fs\.statSync\(normalized\)/);
  assert.match(handler, /shell\.showItemInFolder\(normalized\)/);
});

test("only registered instance detail windows can control their own always-on-top state", () => {
  assert.match(mainSource, /function senderInstanceDetailWindow\(event\)[\s\S]*?BrowserWindow\.fromWebContents\(event\.sender\)[\s\S]*?controlPlaneWindows\.metadata\(targetWindow\)\?\.kind === "instance-detail"/);
  assert.match(mainSource, /ipcMain\.handle\("task-handoff:get-window-always-on-top"[\s\S]*?targetWindow\.isAlwaysOnTop\(\)/);
  assert.match(mainSource, /ipcMain\.handle\("task-handoff:set-window-always-on-top"[\s\S]*?typeof enabled !== "boolean"[\s\S]*?targetWindow\.setAlwaysOnTop\(enabled\)[\s\S]*?targetWindow\.isAlwaysOnTop\(\)/);
});

test("desktop zoom control is limited to control plane windows and notifies only the changed window", () => {
  assert.match(mainSource, /function senderControlPlaneWindow\(event\)[\s\S]*?targetWindow === mainWindow \|\| controlPlaneWindows\.metadata\(targetWindow\)/);
  assert.match(mainSource, /ipcMain\.handle\("task-handoff:get-window-zoom"[\s\S]*?getDesktopZoomState\(targetWindow\.webContents, sendControlPlaneZoomChange\)/);
  assert.match(mainSource, /ipcMain\.handle\("task-handoff:change-window-zoom"[\s\S]*?changeDesktopZoom\(targetWindow\.webContents, action\)[\s\S]*?sendControlPlaneZoomChange\(targetWindow\.webContents, state\)/);
  assert.match(mainSource, /onZoomChanged: \(state, contents\) => sendControlPlaneZoomChange\(contents, state\)/);
  assert.match(mainSource, /function sendControlPlaneZoomChange\(contents, state\)[\s\S]*?for \(const target of \[mainWindow, \.\.\.controlPlaneWindows\.windows\(\)\]\) syncWindowChrome\(target\)/);
});
