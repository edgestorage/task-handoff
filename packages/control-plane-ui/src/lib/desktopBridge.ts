import {
  queryDesktopThMiniAppDebugCapabilities,
  sanitizeDesktopThMiniAppDebugCapabilities,
  type DesktopThMiniAppDebugCapabilities,
  type ThMiniAppDebugInvocationTrace,
} from "@task-handoff/protocol/th-mini-app-debug";

type OpenLocalPathResult = {
  ok: boolean;
  code?: string;
  error?: string;
};

export type DesktopThMiniAppFrontendCacheKey = {
  instanceId: string;
  appId: string;
  revision: number;
  digest: string;
};

export type DesktopThMiniAppFrontendCacheBridge = {
  read: (key: DesktopThMiniAppFrontendCacheKey) => Promise<unknown>;
  readFile: (key: DesktopThMiniAppFrontendCacheKey, path: string) => Promise<Uint8Array | undefined>;
  beginWrite: (key: DesktopThMiniAppFrontendCacheKey, delivery: unknown) => Promise<string>;
  writeFile: (token: string, path: string, bytes: Uint8Array) => Promise<void>;
  commitWrite: (token: string) => Promise<void>;
  abortWrite: (token: string) => Promise<void>;
  remove: (key: DesktopThMiniAppFrontendCacheKey) => Promise<void>;
  clear: () => Promise<void>;
};

export type DesktopBrowserAgentControl = { ok: boolean; code?: string; sourceRef?: string; ready?: boolean };

export type DesktopBrowserContextResult = { ok: boolean; code?: string; message?: string; contextId?: string; partition?: string; agentControl?: DesktopBrowserAgentControl };
export type BrowserDownload = {
  guid: string;
  filename: string;
  state: "progressing" | "paused" | "completed" | "cancelled" | "interrupted";
  totalBytes: number;
  receivedBytes: number;
  bytesPerSecond: number;
};
export type BrowserDownloadAction = "pause" | "resume" | "cancel" | "folder" | "reveal";
type BrowserDownloadStatus = { revision: number; unreadRevision?: number };
export type BrowserDownloadChange = BrowserDownloadStatus & { item?: BrowserDownload; removedGuid?: string };

export type DesktopBrowserLoadFailure = { instanceId?: string; host?: string; port?: number; code?: string; message?: string };

type DesktopClipboardResult = { ok: boolean; code?: string; text?: string };

type DesktopClipboardBridge = {
  readText?: () => Promise<DesktopClipboardResult>;
  writeText?: (text: string) => Promise<DesktopClipboardResult>;
  onChanged?: (listener: (input: { text?: string }) => void) => () => void;
};

export type DesktopZoomAction = "in" | "out" | "reset" | { type: "set"; level: number };
export type DesktopZoomState = {
  factor: number;
  factorStep: number;
  level: number;
  minLevel: number;
  maxLevel: number;
  step: number;
  canZoomIn: boolean;
  canZoomOut: boolean;
};
export type DesktopZoomResult = (DesktopZoomState & { ok: true }) | { ok: false; code?: string };

type DesktopZoomBridge = {
  getState?: () => Promise<unknown>;
  change?: (action: DesktopZoomAction) => Promise<unknown>;
  onChanged?: (listener: (state: unknown) => void) => () => void;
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
  showTerminalSelectionMenu?: () => Promise<boolean>;
  thMiniAppFrameNavigationGuard?: boolean;
  thMiniAppDebug?: unknown;
  prepareThMiniAppDebugSurface?: (input: { instanceId: string; appId: string; entryDocumentUrl: string }) => Promise<DesktopThMiniAppDebugSurfaceResult>;
  registerThMiniAppDebugTarget?: (input: DesktopThMiniAppDebugTargetInput) => Promise<DesktopThMiniAppDebugResult>;
  releaseThMiniAppDebugSurface?: (surfaceRef: string) => Promise<DesktopThMiniAppDebugResult>;
  openThMiniAppDebugDevTools?: (surfaceRef: string) => Promise<DesktopThMiniAppDebugResult>;
  onThMiniAppDebugGuestAttached?: (listener: (input: { surfaceRef: string; instanceId?: string; appId?: string }) => void) => () => void;
  onThMiniAppDebugReady?: (listener: (input: { surfaceRef: string; targetRef?: string; debugSessionRef?: string }) => void) => () => void;
  onThMiniAppDebugTrace?: (listener: (input: { surfaceRef: string; targetRef?: string; debugSessionRef?: string; trace: ThMiniAppDebugInvocationTrace }) => void) => () => void;
  onThMiniAppDebugRevoked?: (listener: (input: { surfaceRef: string; targetRef?: string; debugSessionRef?: string; code?: string; message?: string }) => void) => () => void;
  thMiniAppFrontendCache?: DesktopThMiniAppFrontendCacheBridge;
  openLocalPath?: (path: string) => Promise<OpenLocalPathResult>;
  revealLocalPath?: (path: string) => Promise<OpenLocalPathResult>;
  openExternalUrl?: (url: string) => Promise<OpenLocalPathResult>;
  prepareBrowserContext?: (instanceId: string) => Promise<DesktopBrowserContextResult>;
  clearBrowserSiteData?: (instanceId: string) => Promise<{ ok: boolean }>;
  releaseBrowserContext?: (contextId: string) => Promise<{ ok: boolean }>;
  touchBrowserContext?: (contextId: string) => Promise<{ ok: boolean }>;
  listBrowserDownloads?: (contextId: string) => Promise<(BrowserDownloadStatus & { items: BrowserDownload[] }) | undefined>;
  browserDownloadAction?: (contextId: string, ...args: [action: BrowserDownloadAction, guid?: string] | [action: "markRead", revision: number]) => Promise<boolean>;
  onBrowserDownloadChange?: (partition: string, listener: (change: BrowserDownloadChange) => void) => () => void;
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
  readBrowserTabFavicon?: (webContentsId: number, url: string) => Promise<string | undefined>;
  setBrowserTabThrottled?: (webContentsId: number, throttled: boolean) => Promise<{ ok: boolean }>;
  ackBrowserCaptureSurface?: (requestId: string) => void;
  onBrowserCaptureSurface?: (listener: (input: DesktopBrowserCaptureSurface) => void) => () => void;
  onBrowserCaptureSurfaceRelease?: (listener: (input: { requestId: string }) => void) => () => void;
  onBrowserNewTab?: (listener: (input: { instanceId?: string; url?: string; title?: string; creationRef?: string; requesterSessionRef?: string }) => void) => () => void;
  onBrowserFocusAddress?: (listener: (input: { webContentsId?: number }) => void) => () => void;
  onBrowserGuestPointerDown?: (listener: (input: { webContentsId?: number }) => void) => () => void;
  onWorkbenchSearchOpen?: (listener: () => void) => () => void;
  onBrowserLoadFailure?: (listener: (input: DesktopBrowserLoadFailure) => void) => () => void;
  onBrowserTabClosed?: (listener: (input: { tabRef: string; instanceId?: string }) => void) => () => void;
  onBrowserTabsChanged?: (listener: (input: { instanceId: string }) => void) => () => void;
  onBrowserDeviceMetricsChanged?: (listener: (input: DesktopBrowserDeviceMetrics) => void) => () => void;
  logBrowserDiagnostic?: (input: { message: string; instanceId?: string }) => void;
  clipboard?: DesktopClipboardBridge;
  zoom?: DesktopZoomBridge;
};

export type DesktopThMiniAppDebugSurfaceResult = {
  ok: boolean;
  code?: string;
  message?: string;
  surfaceRef?: string;
  partition?: string;
};

export type DesktopThMiniAppDebugTargetInput = {
  surfaceRef: string;
  debugSessionRef: string;
  targetRef: string;
  hostRelayPath: string;
  handshakeNonce: string;
};

export type DesktopThMiniAppDebugResult = { ok: boolean; code?: string; message?: string };

function desktopBridge() {
  if (typeof window === "undefined") return undefined;
  return (window as Window & { taskHandoffDesktop?: DesktopBridge }).taskHandoffDesktop;
}

export function desktopThMiniAppFrontendCacheBridge() {
  return desktopBridge()?.thMiniAppFrontendCache;
}

export function desktopTerminalSelectionMenu() {
  return desktopBridge()?.showTerminalSelectionMenu;
}

export function desktopThMiniAppDebugCapability(): DesktopThMiniAppDebugCapabilities | undefined {
  return sanitizeDesktopThMiniAppDebugCapabilities(desktopBridge()?.thMiniAppDebug);
}

export function canUseDesktopThMiniAppDebug() {
  return queryDesktopThMiniAppDebugCapabilities(desktopBridge()?.thMiniAppDebug).supported;
}

export async function prepareDesktopThMiniAppDebugSurface(input: { instanceId: string; appId: string; entryDocumentUrl: string }) {
  const prepare = desktopBridge()?.prepareThMiniAppDebugSurface;
  if (!prepare) return { ok: false, code: "desktop-bridge-unavailable" } satisfies DesktopThMiniAppDebugSurfaceResult;
  return prepare(input);
}

export async function registerDesktopThMiniAppDebugTarget(input: DesktopThMiniAppDebugTargetInput) {
  const register = desktopBridge()?.registerThMiniAppDebugTarget;
  if (!register) return { ok: false, code: "desktop-bridge-unavailable" } satisfies DesktopThMiniAppDebugResult;
  return register(input);
}

export async function releaseDesktopThMiniAppDebugSurface(surfaceRef: string) {
  const release = desktopBridge()?.releaseThMiniAppDebugSurface;
  if (!release) return { ok: true } satisfies DesktopThMiniAppDebugResult;
  return release(surfaceRef);
}

export async function openDesktopThMiniAppDebugDevTools(surfaceRef: string) {
  const open = desktopBridge()?.openThMiniAppDebugDevTools;
  if (!open) return { ok: false, code: "desktop-bridge-unavailable" } satisfies DesktopThMiniAppDebugResult;
  return open(surfaceRef);
}

export function onDesktopThMiniAppDebugGuestAttached(listener: (input: { surfaceRef: string; instanceId?: string; appId?: string }) => void) {
  return desktopBridge()?.onThMiniAppDebugGuestAttached?.(listener);
}

export function onDesktopThMiniAppDebugReady(listener: (input: { surfaceRef: string; targetRef?: string; debugSessionRef?: string }) => void) {
  return desktopBridge()?.onThMiniAppDebugReady?.(listener);
}

export function onDesktopThMiniAppDebugTrace(listener: (input: { surfaceRef: string; targetRef?: string; debugSessionRef?: string; trace: ThMiniAppDebugInvocationTrace }) => void) {
  return desktopBridge()?.onThMiniAppDebugTrace?.(listener);
}

export function onDesktopThMiniAppDebugRevoked(listener: (input: { surfaceRef: string; targetRef?: string; debugSessionRef?: string; code?: string; message?: string }) => void) {
  return desktopBridge()?.onThMiniAppDebugRevoked?.(listener);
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

export function canClearBrowserSiteData() {
  return typeof desktopBridge()?.clearBrowserSiteData === "function";
}

export function clearBrowserSiteData(instanceId: string) {
  return desktopBridge()?.clearBrowserSiteData?.(instanceId) ?? Promise.resolve({ ok: false });
}

export function desktopBrowserDownloads() {
  const bridge = desktopBridge();
  if (!bridge?.listBrowserDownloads || !bridge.onBrowserDownloadChange || !bridge.browserDownloadAction) return undefined;
  return { list: bridge.listBrowserDownloads, subscribe: bridge.onBrowserDownloadChange, act: bridge.browserDownloadAction };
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

export function readDesktopBrowserTabFavicon(webContentsId: number, url: string) {
  return desktopBridge()?.readBrowserTabFavicon?.(webContentsId, url);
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

export function onDesktopBrowserGuestPointerDown(listener: (input: { webContentsId?: number }) => void) {
  return desktopBridge()?.onBrowserGuestPointerDown?.(listener);
}

export function onDesktopWorkbenchSearchOpen(listener: () => void) {
  return desktopBridge()?.onWorkbenchSearchOpen?.(listener);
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

function sanitizeDesktopZoomState(input: unknown): DesktopZoomState | undefined {
  if (!input || typeof input !== "object") return undefined;
  const state = input as Partial<DesktopZoomState>;
  if (typeof state.factor !== "number" || !Number.isFinite(state.factor) || state.factor <= 0) return undefined;
  if (typeof state.factorStep !== "number" || !Number.isFinite(state.factorStep) || state.factorStep <= 0) return undefined;
  if (typeof state.level !== "number" || !Number.isFinite(state.level)) return undefined;
  if (typeof state.minLevel !== "number" || !Number.isFinite(state.minLevel)) return undefined;
  if (typeof state.maxLevel !== "number" || !Number.isFinite(state.maxLevel) || state.maxLevel < state.minLevel) return undefined;
  if (typeof state.step !== "number" || !Number.isFinite(state.step) || state.step <= 0) return undefined;
  if (typeof state.canZoomIn !== "boolean" || typeof state.canZoomOut !== "boolean") return undefined;
  return {
    factor: state.factor,
    factorStep: state.factorStep,
    level: state.level,
    minLevel: state.minLevel,
    maxLevel: state.maxLevel,
    step: state.step,
    canZoomIn: state.canZoomIn,
    canZoomOut: state.canZoomOut,
  };
}

function normalizeDesktopZoomResult(input: unknown): DesktopZoomResult {
  if (!input || typeof input !== "object") return { ok: false, code: "invalid-response" };
  const result = input as { ok?: unknown; code?: unknown };
  if (result.ok !== true) return { ok: false, ...(typeof result.code === "string" ? { code: result.code } : {}) };
  const state = sanitizeDesktopZoomState(input);
  return state ? { ok: true, ...state } : { ok: false, code: "invalid-response" };
}

export function canUseDesktopZoom() {
  const bridge = desktopBridge()?.zoom;
  return typeof bridge?.getState === "function"
    && typeof bridge.change === "function"
    && typeof bridge.onChanged === "function";
}

export async function getDesktopZoomState(): Promise<DesktopZoomResult> {
  const getState = desktopBridge()?.zoom?.getState;
  if (!getState) return { ok: false, code: "desktop-bridge-unavailable" };
  return normalizeDesktopZoomResult(await getState());
}

export async function changeDesktopZoom(action: DesktopZoomAction): Promise<DesktopZoomResult> {
  const change = desktopBridge()?.zoom?.change;
  if (!change) return { ok: false, code: "desktop-bridge-unavailable" };
  return normalizeDesktopZoomResult(await change(action));
}

export function onDesktopZoomChanged(listener: (state: DesktopZoomState) => void) {
  return desktopBridge()?.zoom?.onChanged?.((input) => {
    const state = sanitizeDesktopZoomState(input);
    if (state) listener(state);
  });
}
