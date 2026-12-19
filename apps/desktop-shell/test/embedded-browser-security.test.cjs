const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const main = fs.readFileSync(path.resolve(__dirname, "../src/main.cjs"), "utf8");
const preload = fs.readFileSync(path.resolve(__dirname, "../src/preload.cjs"), "utf8");
const popup = fs.readFileSync(path.resolve(__dirname, "../src/embedded-browser-popup.cjs"), "utf8");

test("trusted control plane windows enable webview tags with enforced guest isolation", () => {
  assert.match(main, /desktopWindowWebPreferences\(webviewTag = false\)/);
  assert.match(main, /will-attach-webview[\s\S]*?delete webPreferences\.preload[\s\S]*?sandbox = true[\s\S]*?nodeIntegration = false/);
  assert.match(main, /desktopBrowserContexts\?\.allows\(host\.id, partition\)/);
  assert.match(main, /isAllowedEmbeddedBrowserUrl\(params\.src\)/);
});

test("guest navigation is limited to HTTP(S) while browser credentials remain in main", () => {
  const policy = fs.readFileSync(path.resolve(__dirname, "../src/navigation-policy.cjs"), "utf8");
  assert.match(policy, /WEB_PROTOCOLS = new Set\(\["http:", "https:"\]\)/);
  assert.match(policy, /function isAllowedEmbeddedBrowserUrl/);
  assert.match(policy, /function isAllowedEmbeddedBrowserFrameUrl/);
  assert.match(main, /isMainFrame\s*\?\s*isAllowedEmbeddedBrowserUrl\(targetUrl\)\s*:\s*isAllowedEmbeddedBrowserFrameUrl\(targetUrl\)/);
  assert.match(main, /task-handoff:browser-context-prepare/);
  assert.match(main, /browserContextDiagnosticMessage\(code, error\)/);
  assert.match(main, /trustedControlPlaneSenderUrl\(event\.sender\)/);
  assert.match(main, /senderUrl\.origin !== controlPlaneUrl\.origin/);
  assert.doesNotMatch(preload, /browser.*token/i);
  assert.match(preload, /prepareBrowserContext/);
  assert.match(preload, /releaseBrowserContext/);
});

test("guest popups preserve popup semantics while plain tabs stay renderer-owned", () => {
  assert.match(main, /guest\.setWindowOpenHandler\(\(details\) => desktopBrowserPopups\?\.windowOpenResponse\(\{/);
  assert.match(main, /guest\.on\("did-create-window", \(popupWindow, details\) => \{[\s\S]*?desktopBrowserPopups\?\.handleCreatedWindow\(\{/);
  assert.match(popup, /function embeddedBrowserPopupKind\(details = \{\}\)/);
  assert.match(popup, /return "popup"[\s\S]*?return "tab"/);
  assert.match(popup, /show: false, skipTaskbar: true/);
  assert.match(popup, /show: true, autoHideMenuBar: true/);
  assert.match(preload, /onBrowserNewTab/);
});

test("desktop browser agent control registers before a browser surface mounts", () => {
  assert.match(main, /task-handoff:browser-agent-control-ensure[\s\S]*?trustedControlPlaneSenderUrl\(event\.sender\)[\s\S]*?ensureDesktopBrowserAgentControl/);
  assert.match(main, /async function ensureDesktopBrowserAgentControl[\s\S]*?desktopBrowserChannelManager\.ensureSource\(\{/);
  assert.match(preload, /ensureBrowserAgentControl[\s\S]*?task-handoff:browser-agent-control-ensure/);
});

test("guest address shortcuts are routed to the owning browser tab", () => {
  assert.match(main, /guest\.on\("before-input-event"[\s\S]*?input\.key\?\.toLowerCase\(\) !== "l"[\s\S]*?event\.preventDefault\(\)[\s\S]*?!host\.isDestroyed\(\)[\s\S]*?host\.send\("task-handoff:browser-focus-address", \{ webContentsId: guest\.id \}\)/);
  assert.match(preload, /onBrowserFocusAddress[\s\S]*?task-handoff:browser-focus-address/);
});

test("guest pointer down dismisses host floating layers and native browser context menus", () => {
  const bridge = fs.readFileSync(path.resolve(__dirname, "../../../packages/control-plane-ui/src/lib/desktopBridge.ts"), "utf8");
  const workbench = fs.readFileSync(path.resolve(__dirname, "../../../packages/control-plane-ui/src/apps/control-plane/ControlPlaneWorkbench.vue"), "utf8");
  assert.match(main, /guest\.on\("before-mouse-event"[\s\S]*?input\.type !== "mouseDown"[\s\S]*?closeActiveBrowserContextMenu\(\)[\s\S]*?!host\.isDestroyed\(\) && !guest\.isDestroyed\(\)[\s\S]*?host\.send\("task-handoff:browser-guest-pointer-down", \{ webContentsId: guest\.id \}\)/);
  assert.match(preload, /onBrowserGuestPointerDown[\s\S]*?task-handoff:browser-guest-pointer-down/);
  assert.match(bridge, /onBrowserGuestPointerDown\?:[\s\S]*?export function onDesktopBrowserGuestPointerDown\([\s\S]*?onBrowserGuestPointerDown/);
  assert.match(workbench, /onDesktopBrowserGuestPointerDown\(\(\) => \{[\s\S]*?dismissHostFloatingLayersForBrowserGuest\(\);[\s\S]*?closeFloatingLayers\(\);/);
  assert.match(workbench, /onBeforeUnmount\([\s\S]*?stopDesktopBrowserGuestPointerDown\?\.\(\)/);
});

test("embedded browser context menu targets the guest page developer tools", () => {
  assert.match(main, /guest\.on\("context-menu"[\s\S]*?buildEmbeddedBrowserContextMenuTemplate\(\{[\s\S]*?guest,[\s\S]*?locale: app\.getLocale\(\)/);
  assert.match(main, /menu\.popup\(\{[\s\S]*?window: ownerWindow/);
  assert.match(main, /menu\.popup\(\{[\s\S]*?window: ownerWindow[\s\S]*?callback:/);
  assert.match(main, /closeActiveBrowserContextMenu[\s\S]*?menu\.closePopup\(ownerWindow\)/);
});

test("application view menu targets the Control Plane renderer instead of the focused webview guest", () => {
  assert.match(main, /installDesktopApplicationMenu\(\{[\s\S]*?getWindow: activeControlPlaneWindow/);
  assert.match(main, /function isControlPlaneWindow\(window\)[\s\S]*?controlPlaneWindows\.metadata\(window\)/);
  assert.match(main, /function activeControlPlaneWindow\(\)[\s\S]*?BrowserWindow\.getFocusedWindow\(\)[\s\S]*?lastActiveControlPlaneWindow[\s\S]*?desktopWindows\?\.current\?\.\(\)/);
  assert.doesNotMatch(main, /role: "viewMenu"/);
});

test("browser tab control is scoped to a trusted renderer, partition, and opaque tabRef", () => {
  assert.match(main, /desktopBrowserRegistry\?\.addGuest\(\{ host, guest, partition, instanceId \}\)/);
  assert.match(main, /desktopBrowserRegistry\.getByGuestId\(webContentsId, event\.sender\.id\)/);
  assert.match(main, /entry\.instanceId \|\| desktopBrowserContexts\?\.instanceIdForPartition\(event\.sender\.id, entry\.partition\)/);
  assert.match(main, /task-handoff:browser-tab-register[\s\S]*?trustedControlPlaneSenderUrl\(event\.sender\)/);
  assert.match(main, /task-handoff:browser-tab-list[\s\S]*?listForRenderer\(\{ senderId: event\.sender\.id/);
  assert.match(main, /task-handoff:browser-tabs-changed/);
  assert.match(main, /task-handoff:browser-target-attach[\s\S]*?trustedControlPlaneSenderUrl\(event\.sender\)/);
  assert.match(main, /task-handoff:browser-cdp-send[\s\S]*?trustedControlPlaneSenderUrl\(event\.sender\)/);
  assert.match(preload, /registerBrowserTab[\s\S]*?task-handoff:browser-tab-register/);
  assert.match(preload, /onBrowserTabsChanged[\s\S]*?task-handoff:browser-tabs-changed/);
  assert.match(preload, /sendBrowserCdpCommand[\s\S]*?task-handoff:browser-cdp-send/);
  assert.doesNotMatch(preload, /partition.*ipcRenderer|ipcRenderer.*partition/);
});

test("same-document SPA navigation does not release renderer browser contexts", () => {
  assert.match(main, /host\.on\("did-start-navigation", \(_event, url, isInPlace, isMainFrame\) => \{[\s\S]*?if \(!isMainFrame \|\| isInPlace\) return;[\s\S]*?releaseSender\(host\.id\)/);
});

test("webview partition is captured from will-attach instead of relying on Session.getPartition", () => {
  const contexts = fs.readFileSync(path.resolve(__dirname, "../src/desktop-browser-contexts.cjs"), "utf8");
  assert.match(main, /queueBrowserWebviewAttachment\(host, \{ partition, instanceId \}\)/);
  assert.match(main, /instanceIdForSession\(host\.id, guest\.session\)/);
  assert.match(main, /takeBrowserWebviewAttachment\(host, sessionInstanceId\)/);
  assert.doesNotMatch(main, /guest\.session\?\.getPartition\?\.\(\)/);
  assert.match(contexts, /instanceIdForSession\(senderId, session\)/);
});
