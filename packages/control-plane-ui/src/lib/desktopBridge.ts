import {
  queryDesktopMiniAppDebugCapabilities,
  sanitizeDesktopMiniAppDebugCapabilities,
  type DesktopMiniAppDebugCapabilities,
  type MiniAppDebugInvocationTrace,
} from "@task-handoff/protocol/mini-app-debug";

type OpenLocalPathResult = {
  ok: boolean;
  code?: string;
  error?: string;
};

export type DesktopMiniAppFrontendCacheKey = {
  instanceId: string;
  appId: string;
  revision: number;
  digest: string;
};

export type DesktopMiniAppFrontendCacheBridge = {
  read: (key: DesktopMiniAppFrontendCacheKey) => Promise<unknown>;
  readFile: (key: DesktopMiniAppFrontendCacheKey, path: string) => Promise<Uint8Array | undefined>;
  beginWrite: (key: DesktopMiniAppFrontendCacheKey, delivery: unknown) => Promise<string>;
  writeFile: (token: string, path: string, bytes: Uint8Array) => Promise<void>;
  commitWrite: (token: string) => Promise<void>;
  abortWrite: (token: string) => Promise<void>;
  remove: (key: DesktopMiniAppFrontendCacheKey) => Promise<void>;
  clear: () => Promise<void>;
};

export type DesktopBrowserAgentControl = { ok: boolean; code?: string; sourceRef?: string; ready?: boolean };

export type DesktopBrowserContextResult = { ok: boolean; code?: string; message?: string; contextId?: string; partition?: string; agentControl?: DesktopBrowserAgentControl };

export type DesktopBrowserLoadFailure = { instanceId?: string; host?: string; port?: number; code?: string; message?: string };

type DesktopClipboardResult = { ok: boolean; code?: string; text?: string };

type DesktopClipboardBridge = {
  readText?: () => Promise<DesktopClipboardResult>;
  writeText?: (text: string) => Promise<DesktopClipboardResult>;
  onChanged?: (listener: (input: { text?: string }) => void) => () => void;
};

export type DesktopBrowserPageHost = "renderer-webview" | "main-page-pool";

export type DesktopBrowserPageHostCapabilities = {
  backgroundCreation: boolean;
  surviveHostWindowClose: boolean;
  crossWindowAdopt: boolean;
};

export type DesktopBrowserControlInfo = {
  ok: boolean;
  code?: string;
  pageHost?: DesktopBrowserPageHost;
  pageHostCapabilities?: DesktopBrowserPageHostCapabilities;
  requestedPageHost?: DesktopBrowserPageHost;
  degraded?: boolean;
  degradedReason?: string;
  sourceRef?: string;
  generation?: number;
  ready?: boolean;
};

export type DesktopBrowserTab = {
  tabRef: string;
  instanceId: string;
  sessionKey?: string;
  pageHost: DesktopBrowserPageHost;
  pageHostCapabilities: DesktopBrowserPageHostCapabilities;
  url: string;
  title: string;
  state: string;
};

export type DesktopBrowserDeviceMetrics = {
  tabRef: string;
  instanceId: string;
  source: "agent";
  active: boolean;
  width?: number;
  height?: number;
  deviceScaleFactor?: number;
  mobile?: boolean;
  screenOrientation?: { type?: string; angle?: number };
};

export type DesktopBrowserTabResult = { ok: boolean; code?: string; message?: string; tab?: DesktopBrowserTab };

export type DesktopBrowserCaptureSurface = {
  requestId: string;
  instanceId: string;
  pageKey: string;
  width: number;
  height: number;
};

type DesktopBridge = {
  miniAppFrameNavigationGuard?: boolean;
  miniAppDebug?: unknown;
  prepareMiniAppDebugSurface?: (input: { instanceId: string; appId: string; entryDocumentUrl: string }) => Promise<DesktopMiniAppDebugSurfaceResult>;
  registerMiniAppDebugTarget?: (input: DesktopMiniAppDebugTargetInput) => Promise<DesktopMiniAppDebugResult>;
  releaseMiniAppDebugSurface?: (surfaceRef: string) => Promise<DesktopMiniAppDebugResult>;
  openMiniAppDebugDevTools?: (surfaceRef: string) => Promise<DesktopMiniAppDebugResult>;
  onMiniAppDebugGuestAttached?: (listener: (input: { surfaceRef: string; instanceId?: string; appId?: string }) => void) => () => void;
  onMiniAppDebugReady?: (listener: (input: { surfaceRef: string; targetRef?: string; debugSessionRef?: string }) => void) => () => void;
  onMiniAppDebugTrace?: (listener: (input: { surfaceRef: string; targetRef?: string; debugSessionRef?: string; trace: MiniAppDebugInvocationTrace }) => void) => () => void;
  onMiniAppDebugRevoked?: (listener: (input: { surfaceRef: string; targetRef?: string; debugSessionRef?: string; code?: string; message?: string }) => void) => () => void;
  miniAppFrontendCache?: DesktopMiniAppFrontendCacheBridge;
  openLocalPath?: (path: string) => Promise<OpenLocalPathResult>;
  revealLocalPath?: (path: string) => Promise<OpenLocalPathResult>;
  openExternalUrl?: (url: string) => Promise<OpenLocalPathResult>;
  prepareBrowserContext?: (instanceId: string) => Promise<DesktopBrowserContextResult>;
  releaseBrowserContext?: (contextId: string) => Promise<{ ok: boolean }>;
  touchBrowserContext?: (contextId: string) => Promise<{ ok: boolean }>;
  getBrowserControlInfo?: (instanceId?: string) => Promise<DesktopBrowserControlInfo>;
  ensureBrowserAgentControl?: (instanceId: string) => Promise<DesktopBrowserAgentControl>;
  registerBrowserTab?: (input: { webContentsId: number; instanceId: string; sessionKey: string; creationRef?: string; title?: string; url?: string; state?: string }) => Promise<DesktopBrowserTabResult>;
  updateBrowserTab?: (input: { tabRef: string; title?: string; url?: string; state?: string }) => Promise<DesktopBrowserTabResult>;
  unregisterBrowserTab?: (webContentsId: number) => Promise<{ ok: boolean }>;
  listBrowserTabs?: (instanceId?: string) => Promise<{ ok: boolean; code?: string; tabs?: DesktopBrowserTab[] }>;
  closeBrowserTab?: (tabRef: string) => Promise<{ ok: boolean; code?: string }>;
  attachBrowserTarget?: (tabRef: string) => Promise<DesktopBrowserTabResult>;
  detachBrowserTarget?: (tabRef: string) => Promise<{ ok: boolean; code?: string }>;
  sendBrowserCdpCommand?: (input: { tabRef: string; method: string; params?: unknown }) => Promise<{ ok: boolean; code?: string; message?: string; result?: unknown }>;
  setBrowserTabThrottled?: (webContentsId: number, throttled: boolean) => Promise<{ ok: boolean }>;
  ackBrowserCaptureSurface?: (requestId: string) => void;
  onBrowserCaptureSurface?: (listener: (input: DesktopBrowserCaptureSurface) => void) => () => void;
  onBrowserCaptureSurfaceRelease?: (listener: (input: { requestId: string }) => void) => () => void;
  onBrowserNewTab?: (listener: (input: { instanceId?: string; url?: string; title?: string; creationRef?: string; requesterSessionRef?: string }) => void) => () => void;
  onBrowserFocusAddress?: (listener: (input: { webContentsId?: number }) => void) => () => void;
  onBrowserLoadFailure?: (listener: (input: DesktopBrowserLoadFailure) => void) => () => void;
  onBrowserTabClosed?: (listener: (input: { tabRef: string; instanceId?: string }) => void) => () => void;
  onBrowserTabsChanged?: (listener: (input: { instanceId: string }) => void) => () => void;
  onBrowserDeviceMetricsChanged?: (listener: (input: DesktopBrowserDeviceMetrics) => void) => () => void;
  logBrowserDiagnostic?: (input: { message: string; instanceId?: string }) => void;
  clipboard?: DesktopClipboardBridge;
};

export type DesktopMiniAppDebugSurfaceResult = {
  ok: boolean;
  code?: string;
  message?: string;
  surfaceRef?: string;
  partition?: string;
};

export type DesktopMiniAppDebugTargetInput = {
  surfaceRef: string;
  debugSessionRef: string;
  targetRef: string;
  hostRelayPath: string;
  handshakeNonce: string;
};

export type DesktopMiniAppDebugResult = { ok: boolean; code?: string; message?: string };

function desktopBridge() {
  if (typeof window === "undefined") return undefined;
  return (window as Window & { taskHandoffDesktop?: DesktopBridge }).taskHandoffDesktop;
}

export function desktopMiniAppFrontendCacheBridge() {
  return desktopBridge()?.miniAppFrontendCache;
}

export function desktopMiniAppDebugCapability(): DesktopMiniAppDebugCapabilities | undefined {
  return sanitizeDesktopMiniAppDebugCapabilities(desktopBridge()?.miniAppDebug);
}

export function canUseDesktopMiniAppDebug() {
  return queryDesktopMiniAppDebugCapabilities(desktopBridge()?.miniAppDebug).supported;
}

export async function prepareDesktopMiniAppDebugSurface(input: { instanceId: string; appId: string; entryDocumentUrl: string }) {
  const prepare = desktopBridge()?.prepareMiniAppDebugSurface;
  if (!prepare) return { ok: false, code: "desktop-bridge-unavailable" } satisfies DesktopMiniAppDebugSurfaceResult;
  return prepare(input);
}

export async function registerDesktopMiniAppDebugTarget(input: DesktopMiniAppDebugTargetInput) {
  const register = desktopBridge()?.registerMiniAppDebugTarget;
  if (!register) return { ok: false, code: "desktop-bridge-unavailable" } satisfies DesktopMiniAppDebugResult;
  return register(input);
}

export async function releaseDesktopMiniAppDebugSurface(surfaceRef: string) {
  const release = desktopBridge()?.releaseMiniAppDebugSurface;
  if (!release) return { ok: true } satisfies DesktopMiniAppDebugResult;
  return release(surfaceRef);
}

export async function openDesktopMiniAppDebugDevTools(surfaceRef: string) {
  const open = desktopBridge()?.openMiniAppDebugDevTools;
  if (!open) return { ok: false, code: "desktop-bridge-unavailable" } satisfies DesktopMiniAppDebugResult;
  return open(surfaceRef);
}

export function onDesktopMiniAppDebugGuestAttached(listener: (input: { surfaceRef: string; instanceId?: string; appId?: string }) => void) {
  return desktopBridge()?.onMiniAppDebugGuestAttached?.(listener);
}

export function onDesktopMiniAppDebugReady(listener: (input: { surfaceRef: string; targetRef?: string; debugSessionRef?: string }) => void) {
  return desktopBridge()?.onMiniAppDebugReady?.(listener);
}

export function onDesktopMiniAppDebugTrace(listener: (input: { surfaceRef: string; targetRef?: string; debugSessionRef?: string; trace: MiniAppDebugInvocationTrace }) => void) {
  return desktopBridge()?.onMiniAppDebugTrace?.(listener);
}

export function onDesktopMiniAppDebugRevoked(listener: (input: { surfaceRef: string; targetRef?: string; debugSessionRef?: string; code?: string; message?: string }) => void) {
  return desktopBridge()?.onMiniAppDebugRevoked?.(listener);
}

export function canOpenDesktopLocalPath() {
  return typeof desktopBridge()?.openLocalPath === "function";
}

export function canRevealDesktopLocalPath() {
  return typeof desktopBridge()?.revealLocalPath === "function";
}

export async function openDesktopLocalPath(path: string) {
  const openLocalPath = desktopBridge()?.openLocalPath;
  if (!openLocalPath) return { ok: false, code: "desktop-bridge-unavailable" } satisfies OpenLocalPathResult;
  return openLocalPath(path);
}

export async function revealDesktopLocalPath(path: string) {
  const reveal = desktopBridge()?.revealLocalPath;
  if (!reveal) return { ok: false, code: "desktop-bridge-unavailable" } satisfies OpenLocalPathResult;
  return reveal(path);
}

export async function openDesktopExternalUrl(url: string) {
  const openExternalUrl = desktopBridge()?.openExternalUrl;
  if (!openExternalUrl) return { ok: false, code: "desktop-bridge-unavailable" } satisfies OpenLocalPathResult;
  return openExternalUrl(url);
}

export function canUseDesktopBrowserContext() {
  const bridge = desktopBridge();
  return typeof bridge?.prepareBrowserContext === "function" && typeof bridge.releaseBrowserContext === "function";
}

export function prepareDesktopBrowserContext(instanceId: string): Promise<DesktopBrowserContextResult> {
  const prepare = desktopBridge()?.prepareBrowserContext;
  return prepare ? prepare(instanceId) : Promise.resolve({ ok: false, code: "desktop-bridge-unavailable" });
}

export function releaseDesktopBrowserContext(contextId: string) {
  return desktopBridge()?.releaseBrowserContext?.(contextId) ?? Promise.resolve({ ok: false });
}

export function touchDesktopBrowserContext(contextId: string) {
  return desktopBridge()?.touchBrowserContext?.(contextId) ?? Promise.resolve({ ok: false });
}

export function canUseDesktopBrowserControl() {
  const bridge = desktopBridge();
  return typeof bridge?.registerBrowserTab === "function"
    && typeof bridge.updateBrowserTab === "function"
    && typeof bridge.unregisterBrowserTab === "function";
}

export function getDesktopBrowserControlInfo(instanceId?: string): Promise<DesktopBrowserControlInfo> {
  return desktopBridge()?.getBrowserControlInfo?.(instanceId) ?? Promise.resolve({ ok: false, code: "desktop-bridge-unavailable" });
}

export function ensureDesktopBrowserAgentControl(instanceId: string): Promise<DesktopBrowserAgentControl> {
  return desktopBridge()?.ensureBrowserAgentControl?.(instanceId) ?? Promise.resolve({ ok: false, code: "desktop-bridge-unavailable" });
}

export function registerDesktopBrowserTab(input: { webContentsId: number; instanceId: string; sessionKey: string; creationRef?: string; title?: string; url?: string; state?: string }): Promise<DesktopBrowserTabResult> {
  return desktopBridge()?.registerBrowserTab?.(input) ?? Promise.resolve({ ok: false, code: "desktop-bridge-unavailable" });
}

export function updateDesktopBrowserTab(input: { tabRef: string; title?: string; url?: string; state?: string }): Promise<DesktopBrowserTabResult> {
  return desktopBridge()?.updateBrowserTab?.(input) ?? Promise.resolve({ ok: false, code: "desktop-bridge-unavailable" });
}

export function unregisterDesktopBrowserTab(webContentsId: number) {
  return desktopBridge()?.unregisterBrowserTab?.(webContentsId) ?? Promise.resolve({ ok: false });
}

export function listDesktopBrowserTabs(instanceId?: string) {
  return desktopBridge()?.listBrowserTabs?.(instanceId) ?? Promise.resolve({ ok: false, tabs: [] });
}

export function closeDesktopBrowserTab(tabRef: string) {
  return desktopBridge()?.closeBrowserTab?.(tabRef) ?? Promise.resolve({ ok: false, code: "desktop-bridge-unavailable" });
}

export function attachDesktopBrowserTarget(tabRef: string) {
  return desktopBridge()?.attachBrowserTarget?.(tabRef) ?? Promise.resolve({ ok: false, code: "desktop-bridge-unavailable" });
}

export function detachDesktopBrowserTarget(tabRef: string) {
  return desktopBridge()?.detachBrowserTarget?.(tabRef) ?? Promise.resolve({ ok: false, code: "desktop-bridge-unavailable" });
}

export function sendDesktopBrowserCdpCommand(input: { tabRef: string; method: string; params?: unknown }) {
  return desktopBridge()?.sendBrowserCdpCommand?.(input) ?? Promise.resolve({ ok: false, code: "desktop-bridge-unavailable" });
}

export function setDesktopBrowserTabThrottled(webContentsId: number, throttled: boolean) {
  return desktopBridge()?.setBrowserTabThrottled?.(webContentsId, throttled) ?? Promise.resolve({ ok: false });
}

export function ackDesktopBrowserCaptureSurface(requestId: string) {
  desktopBridge()?.ackBrowserCaptureSurface?.(requestId);
}

export function onDesktopBrowserCaptureSurface(listener: (input: DesktopBrowserCaptureSurface) => void) {
  return desktopBridge()?.onBrowserCaptureSurface?.(listener);
}

export function onDesktopBrowserCaptureSurfaceRelease(listener: (input: { requestId: string }) => void) {
  return desktopBridge()?.onBrowserCaptureSurfaceRelease?.(listener);
}

export function canRenewDesktopBrowserContext() {
  return typeof desktopBridge()?.touchBrowserContext === "function";
}

export function onDesktopBrowserFocusAddress(listener: (input: { webContentsId?: number }) => void) {
  return desktopBridge()?.onBrowserFocusAddress?.(listener);
}

export function onDesktopBrowserLoadFailure(listener: (input: DesktopBrowserLoadFailure) => void) {
  return desktopBridge()?.onBrowserLoadFailure?.(listener);
}

export function onDesktopBrowserTabClosed(listener: (input: { tabRef: string; instanceId?: string }) => void) {
  return desktopBridge()?.onBrowserTabClosed?.(listener);
}

export function onDesktopBrowserTabsChanged(listener: (input: { instanceId: string }) => void) {
  return desktopBridge()?.onBrowserTabsChanged?.(listener);
}

export function onDesktopBrowserDeviceMetricsChanged(listener: (input: DesktopBrowserDeviceMetrics) => void) {
  return desktopBridge()?.onBrowserDeviceMetricsChanged?.(listener);
}

export function logDesktopBrowserDiagnostic(message: string, instanceId?: string) {
  desktopBridge()?.logBrowserDiagnostic?.({ message, ...(instanceId ? { instanceId } : {}) });
}

export function canUseDesktopClipboard() {
  const bridge = desktopBridge()?.clipboard;
  return typeof bridge?.readText === "function"
    && typeof bridge.writeText === "function"
    && typeof bridge.onChanged === "function";
}

export async function readDesktopClipboardText() {
  const bridge = desktopBridge()?.clipboard;
  if (!bridge?.readText) return { ok: false, code: "desktop-bridge-unavailable" } satisfies DesktopClipboardResult;
  return bridge.readText();
}

export async function writeDesktopClipboardText(text: string) {
  const bridge = desktopBridge()?.clipboard;
  if (!bridge?.writeText) return { ok: false, code: "desktop-bridge-unavailable" } satisfies DesktopClipboardResult;
  return bridge.writeText(text);
}

export function onDesktopClipboardChanged(listener: (text: string) => void) {
  return desktopBridge()?.clipboard?.onChanged?.(input => {
    if (typeof input?.text === "string") listener(input.text);
  });
}
