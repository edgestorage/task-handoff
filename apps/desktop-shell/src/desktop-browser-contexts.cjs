const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { BrowserTunnelChannel } = require("./browser-tunnel-channel.cjs");
const { BrowserSocksServer } = require("./browser-socks-server.cjs");

class DesktopBrowserContextManager {
  constructor(options) {
    this.fetch = options.fetch;
    this.WebSocket = options.WebSocket;
    this.session = options.session;
    this.chooseDownloadPath = options.chooseDownloadPath;
    this.defaultDownloadPath = options.defaultDownloadPath;
    this.BrowserTunnelChannel = options.BrowserTunnelChannel || BrowserTunnelChannel;
    this.BrowserSocksServer = options.BrowserSocksServer || BrowserSocksServer;
    this.logInfo = options.logInfo;
    this.logError = options.logError;
    this.userAgent = options.userAgent;
    this.configureWebAuthnSession = options.configureWebAuthnSession;
    this.onBrowserFailure = options.onBrowserFailure;
    this.onDownloadEvent = options.onDownloadEvent;
    this.now = options.now || Date.now;
    this.leaseTimeoutMs = options.leaseTimeoutMs ?? 60_000;
    this.contexts = new Map();
    this.contextCreations = new Map();
    this.contextDisposals = new Map();
    this.references = new Map();
    this.pendingPrepares = new Map();
    this.pendingDownloadConfigs = new Map();
    this.senderGenerations = new Map();
    this.closed = false;
    const reapIntervalMs = options.reapIntervalMs ?? 30_000;
    this.reapIntervalMs = reapIntervalMs;
    this.lastScheduledReapAt = this.now();
    this.reapTimer = reapIntervalMs > 0
      ? setInterval(() => { void this.runScheduledReap().catch((error) => this.logError?.(`[desktop-shell] browser context lease sweep failed error=${error instanceof Error ? error.message : String(error)}`)); }, reapIntervalMs)
      : undefined;
    this.reapTimer?.unref?.();
  }

  async prepare(input) {
    if (this.closed) throw browserContextCancelled();
    const senderGeneration = this.senderGenerations.get(input.senderId) ?? 0;
    this.senderGenerations.set(input.senderId, senderGeneration);
    const origin = canonicalOrigin(input.controlPlaneUrl);
    const identity = await responseData(await this.fetch(new URL("/api/control-plane/identity", origin).toString(), { method: "GET" }));
    // The public identity endpoint is a direct document; accept the historical
    // nested test/adapter shape while normalizing at this boundary.
    const controlPlaneId = String(
      identity?.controlPlaneId
      || identity?.payload?.controlPlaneId
      || identity?.identity?.controlPlaneId
      || identity?.identity?.payload?.controlPlaneId
      || "",
    );
    if (!controlPlaneId) throw new Error("Control Plane identity is unavailable.");
    if (this.closed || this.senderGenerations.get(input.senderId) !== senderGeneration) throw browserContextCancelled();
    const key = `${controlPlaneId}\0${input.instanceId}`;
    this.pendingPrepares.set(key, (this.pendingPrepares.get(key) ?? 0) + 1);
    try {
      await this.contextDisposals.get(key);
      if (this.closed || this.senderGenerations.get(input.senderId) !== senderGeneration) throw browserContextCancelled();
      const context = await this.acquireContext({ key, controlPlaneId, instanceId: input.instanceId, origin });
      context.senderIds.add(input.senderId);
      if (this.closed || this.senderGenerations.get(input.senderId) !== senderGeneration) throw browserContextCancelled();
      if (!this.isCurrentContext(context)) throw browserRelayUnavailable();
      const contextId = `browser_context_${crypto.randomUUID().replace(/-/g, "")}`;
      this.references.set(contextId, { key, context, senderId: input.senderId, lastSeenAt: this.now() });
      const downloadKey = this.downloadConfigKey(input.senderId, input.instanceId);
      const pendingDownloadConfig = this.pendingDownloadConfigs.get(downloadKey);
      if (pendingDownloadConfig) {
        context.downloadConfig = pendingDownloadConfig;
        this.pendingDownloadConfigs.delete(downloadKey);
      }
      return { contextId, partition: context.partition };
    } finally {
      const pending = (this.pendingPrepares.get(key) ?? 1) - 1;
      if (pending > 0) this.pendingPrepares.set(key, pending);
      else this.pendingPrepares.delete(key);
      await this.disposeIfUnused(key);
    }
  }

  async clearSiteData(input) {
    const { contextId } = await this.prepare(input);
    try {
      const reference = this.references.get(contextId);
      if (!reference || reference.senderId !== input.senderId) throw browserContextCancelled();
      const { browserSession } = reference.context;
      await Promise.all([browserSession.clearStorageData(), browserSession.clearCache()]);
    } finally {
      await this.release(contextId, input.senderId);
    }
  }

  async acquireContext(input) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await this.contextDisposals.get(input.key);
      if (this.closed) throw browserContextCancelled();
      let context = this.contexts.get(input.key);
      if (context && !this.isContextReady(context)) {
        this.logInfo?.(`[desktop-shell] retiring unusable browser context instanceId=${input.instanceId}`);
        await this.retireContext(context);
        context = undefined;
      }
      if (!context) {
        // A terminal relay event may have retired the previous context after
        // the first disposal read. Never create the next partition owner
        // before that cleanup has completed.
        await this.contextDisposals.get(input.key);
        if (this.closed) throw browserContextCancelled();
        context = this.contexts.get(input.key);
        if (context && !this.isContextReady(context)) {
          await this.retireContext(context);
          context = undefined;
        }
      }
      if (!context) {
        try {
          context = await this.createSharedContext(input);
        } catch (error) {
          if (error?.code === "BROWSER_RELAY_UNAVAILABLE" && attempt === 0) continue;
          throw error;
        }
      }
      if (this.isCurrentContext(context)) return context;
      await this.retireContext(context);
    }
    throw browserRelayUnavailable();
  }

  async createSharedContext(input) {
    let creation = this.contextCreations.get(input.key);
    if (!creation) {
      const pending = this.createContext(input).then(async (created) => {
        if (!this.isContextReady(created)) {
          await this.retireContext(created);
          throw browserRelayUnavailable();
        }
        if (this.closed) {
          await this.retireContext(created);
          throw browserContextCancelled();
        }
        this.contexts.set(input.key, created);
        return created;
      });
      creation = pending.finally(() => {
        if (this.contextCreations.get(input.key) === creation) this.contextCreations.delete(input.key);
      });
      this.contextCreations.set(input.key, creation);
    }
    return creation;
  }

  async createContext(input) {
    const handshake = await responseData(await this.fetch(new URL(`/api/controlled-instances/${encodeURIComponent(input.instanceId)}/browser-access`, input.origin).toString(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }));
    const relayUrl = new URL(handshake.relayPath, input.origin);
    relayUrl.protocol = relayUrl.protocol === "https:" ? "wss:" : "ws:";
    const channel = new this.BrowserTunnelChannel({
      url: relayUrl.toString(),
      token: handshake.token,
      WebSocket: this.WebSocket,
      logInfo: this.logInfo,
      logError: this.logError,
    });
    let socks;
    let browserSession;
    let removeWebAuthnAccountSelection;
    try {
      await channel.connect();
      socks = new this.BrowserSocksServer(channel, {
        logError: this.logError,
        onFailure: (failure) => {
          try { this.onBrowserFailure?.({ instanceId: input.instanceId, ...failure }); } catch { /* the host listener must never break the tunnel */ }
        },
      });
      const address = await socks.start();
      const partition = partitionName(input.controlPlaneId, input.instanceId);
      browserSession = this.session.fromPartition(partition, { cache: true });
      removeWebAuthnAccountSelection = this.configureWebAuthnSession?.(browserSession);
      if (this.userAgent) browserSession.setUserAgent?.(this.userAgent);
      await browserSession.setProxy({
        mode: "fixed_servers",
        proxyRules: `socks5://${address.host}:${address.port}`,
        proxyBypassRules: "<-loopback>",
      });
      browserSession.setPermissionCheckHandler?.(() => false);
      browserSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
      const context = {
        ...input,
        controlPlaneUrl: input.origin,
        partition,
        browserSession,
        removeWebAuthnAccountSelection,
        channel,
        socks,
        senderIds: new Set(),
        downloadConfig: { behavior: "default", eventsEnabled: false },
        activeDownloads: new Map(),
        downloadHandler: undefined,
        invalidated: false,
        disposed: false,
        disposalPromise: undefined,
      };
      const handleChannelClose = (cause) => {
        if (context.disposed || context.invalidated) return;
        const reason = cause instanceof Error ? cause.message : String(cause || "Browser relay closed.");
        this.logError?.(`[desktop-shell] browser tunnel closed; invalidating context instanceId=${input.instanceId} reason=${reason}`);
        void this.retireContext(context).catch((error) => {
          this.logError?.(`[desktop-shell] browser context invalidation failed instanceId=${input.instanceId} error=${error instanceof Error ? error.message : String(error)}`);
        });
      };
      context.removeChannelCloseListener = () => channel.removeListener?.("close", handleChannelClose);
      channel.once?.("close", handleChannelClose);
      context.downloadHandler = (event, item, webContents) => {
        this.handleDownload(context, event, item, webContents);
      };
      browserSession.on("will-download", context.downloadHandler);
      return context;
    } catch (error) {
      removeWebAuthnAccountSelection?.();
      channel.close();
      await socks?.close().catch(() => undefined);
      await browserSession?.closeAllConnections().catch(() => undefined);
      throw error;
    }
  }

  allows(senderId, partition) {
    for (const reference of this.references.values()) {
      if (reference.senderId !== senderId) continue;
      if (this.contextForReference(reference)?.partition === partition) return true;
    }
    return false;
  }

  instanceIdForPartition(senderId, partition) {
    for (const reference of this.references.values()) {
      if (reference.senderId !== senderId) continue;
      const context = this.contextForReference(reference);
      if (context?.partition === partition) return context.instanceId;
    }
    return undefined;
  }

  instanceIdForSession(senderId, session) {
    if (!session) return undefined;
    for (const reference of this.references.values()) {
      if (reference.senderId !== senderId) continue;
      const context = this.contextForReference(reference);
      if (context?.browserSession === session) return context.instanceId;
    }
    return undefined;
  }

  configureDownloads({ senderId, instanceId, behavior, downloadPath, eventsEnabled }) {
    if (!["default", "deny", "allow", "allowAndName"].includes(behavior)) {
      throw browserContextError("BROWSER_OPERATION_UNSUPPORTED", "The download behavior is not supported.");
    }
    let resolvedDownloadPath;
    if (behavior === "allow" || behavior === "allowAndName") {
      resolvedDownloadPath = downloadPath || this.defaultDownloadPath;
      if (!resolvedDownloadPath || !path.isAbsolute(resolvedDownloadPath) || resolvedDownloadPath.includes("\0")) {
        throw browserContextError("BROWSER_OPERATION_UNSUPPORTED", "CDP downloads require an absolute downloadPath.");
      }
    }
    const downloadConfig = {
      behavior,
      eventsEnabled: eventsEnabled === true,
      ...(resolvedDownloadPath ? { downloadPath: resolvedDownloadPath } : {}),
    };
    const context = this.contextForSenderInstance(senderId, instanceId);
    if (!context) {
      // Playwright configures downloads immediately after connecting to CDP,
      // before any page (and therefore browser context) may exist. Keep the
      // configuration for the next context created by this sender.
      this.pendingDownloadConfigs.set(this.downloadConfigKey(senderId, instanceId), downloadConfig);
      return {};
    }
    context.downloadConfig = downloadConfig;
    return {};
  }

  cancelDownload({ senderId, instanceId, guid }) {
    const context = this.contextForSenderInstance(senderId, instanceId);
    if (!context) throw browserContextError("BROWSER_SOURCE_NOT_FOUND", "The browser context for downloads is unavailable.");
    const download = context.activeDownloads.get(guid);
    if (!download) return {};
    try { download.item.cancel(); } catch { /* The download may have already finished. */ }
    context.activeDownloads.delete(guid);
    return {};
  }

  handleDownload(context, _event, item, webContents) {
    const config = context.downloadConfig ?? { behavior: "default", eventsEnabled: false };
    if (config.behavior === "deny") {
      item.cancel();
      return;
    }
    const guid = crypto.randomUUID();
    const suggestedFilename = item.getFilename();
    if (config.behavior === "allowAndName") {
      fs.mkdirSync(config.downloadPath, { recursive: true });
      item.setSavePath(path.join(config.downloadPath, guid));
    } else if (config.behavior === "allow") {
      fs.mkdirSync(config.downloadPath, { recursive: true });
      item.setSavePath(path.join(config.downloadPath, safeDownloadFilename(suggestedFilename)));
    } else {
      const savePath = this.chooseDownloadPath?.(suggestedFilename);
      if (savePath) item.setSavePath(savePath);
      else item.cancel();
    }
    context.activeDownloads.set(guid, { item, webContentsId: webContents?.id, guid });
    const send = (method, params) => {
      try {
        this.onDownloadEvent?.({
          controlPlaneUrl: context.controlPlaneUrl,
          instanceId: context.instanceId,
          senderIds: [...context.senderIds],
          webContentsId: webContents?.id,
          method,
          params: { guid, ...params },
        });
      } catch { /* Download observers must not affect the download itself. */ }
    };
    if (config.eventsEnabled) {
      send("Browser.downloadWillBegin", {
        url: item.getURL(),
        suggestedFilename,
      });
    }
    item.on?.("updated", (_downloadEvent, state) => {
      if (!config.eventsEnabled || state !== "progressing") return;
      send("Browser.downloadProgress", {
        totalBytes: Math.max(0, Number(item.getTotalBytes()) || 0),
        receivedBytes: Math.max(0, Number(item.getReceivedBytes()) || 0),
        state: "inProgress",
      });
    });
    item.once?.("done", (_downloadEvent, state) => {
      if (config.eventsEnabled) {
        send("Browser.downloadProgress", {
          totalBytes: Math.max(0, Number(item.getTotalBytes()) || 0),
          receivedBytes: Math.max(0, Number(item.getReceivedBytes()) || 0),
          state: state === "completed" ? "completed" : "canceled",
        });
      }
      context.activeDownloads.delete(guid);
    });
  }

  contextForSenderInstance(senderId, instanceId) {
    for (const reference of this.references.values()) {
      if (reference.senderId !== senderId) continue;
      const context = this.contextForReference(reference);
      if (context?.instanceId === instanceId) return context;
    }
    return undefined;
  }

  downloadConfigKey(senderId, instanceId) {
    return `${senderId}\0${instanceId}`;
  }

  async release(contextId, senderId) {
    const reference = this.references.get(contextId);
    if (!reference || reference.senderId !== senderId) return false;
    this.references.delete(contextId);
    await this.disposeIfUnused(reference.key);
    return true;
  }

  touch(contextId, senderId) {
    const reference = this.references.get(contextId);
    if (!reference || reference.senderId !== senderId) return false;
    if (!this.contextForReference(reference)) return false;
    reference.lastSeenAt = this.now();
    return true;
  }

  async reapStaleReferences(now = this.now()) {
    const stale = [...this.references]
      .filter(([, reference]) => now - reference.lastSeenAt >= this.leaseTimeoutMs)
      .map(([contextId, reference]) => ({ contextId, senderId: reference.senderId }));
    if (stale.length) this.logInfo?.(`[desktop-shell] reclaiming ${stale.length} stale browser context lease(s)`);
    await Promise.all(stale.map(({ contextId, senderId }) => this.release(contextId, senderId)));
    return stale.length;
  }

  async runScheduledReap() {
    const now = this.now();
    const delayedBy = now - this.lastScheduledReapAt - this.reapIntervalMs;
    this.lastScheduledReapAt = now;
    if (delayedBy >= this.leaseTimeoutMs) {
      for (const reference of this.references.values()) reference.lastSeenAt = now;
      this.logInfo?.("[desktop-shell] browser context lease sweep resumed after timer suspension; leases renewed once");
      return 0;
    }
    return this.reapStaleReferences(now);
  }

  async releaseSender(senderId) {
    this.senderGenerations.set(senderId, (this.senderGenerations.get(senderId) ?? 0) + 1);
    for (const key of this.pendingDownloadConfigs.keys()) {
      if (key.startsWith(`${senderId}\0`)) this.pendingDownloadConfigs.delete(key);
    }
    const ids = [...this.references].filter(([, reference]) => reference.senderId === senderId).map(([id]) => id);
    await Promise.all(ids.map((id) => this.release(id, senderId)));
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    if (this.reapTimer) clearInterval(this.reapTimer);
    for (const senderId of this.senderGenerations.keys()) {
      this.senderGenerations.set(senderId, (this.senderGenerations.get(senderId) ?? 0) + 1);
    }
    await Promise.allSettled([...this.contextCreations.values()]);
    await Promise.all([...new Set([...this.references.values()].map((reference) => reference.senderId))].map((senderId) => this.releaseSender(senderId)));
    await Promise.all([...this.contexts.keys()].map((key) => this.disposeIfUnused(key)));
    await Promise.allSettled([...this.contextDisposals.values()]);
  }

  async disposeIfUnused(key) {
    if (this.pendingPrepares.get(key)) return false;
    const context = this.contexts.get(key);
    if (!context) return false;
    if (this.hasReferencesFor(context)) return false;
    const disposal = this.retireContext(context);
    await disposal;
    return true;
  }

  isContextReady(context) {
    return Boolean(context)
      && !context.invalidated
      && !context.disposed
      && context.channel?.state === "ready";
  }

  isCurrentContext(context) {
    return this.isContextReady(context) && this.contexts.get(context.key) === context;
  }

  contextForReference(reference) {
    const context = reference.context ?? this.contexts.get(reference.key);
    return this.isCurrentContext(context) ? context : undefined;
  }

  hasReferencesFor(context) {
    for (const reference of this.references.values()) {
      if ((reference.context ?? this.contexts.get(reference.key)) === context) return true;
    }
    return false;
  }

  retireContext(context) {
    if (!context) return Promise.resolve();
    if (!context.invalidated) {
      context.invalidated = true;
      for (const [contextId, reference] of this.references) {
        if (reference.context === context) this.references.delete(contextId);
      }
      context.senderIds?.clear?.();
    }
    if (this.contexts.get(context.key) === context) this.contexts.delete(context.key);
    const disposal = this.disposeContext(context);
    this.contextDisposals.set(context.key, disposal);
    const cleanup = () => {
      if (this.contextDisposals.get(context.key) === disposal) this.contextDisposals.delete(context.key);
    };
    void disposal.then(cleanup, cleanup);
    return disposal;
  }

  disposeContext(context) {
    if (context.disposalPromise) return context.disposalPromise;
    context.disposed = true;
    context.removeChannelCloseListener?.();
    context.removeChannelCloseListener = undefined;
    context.disposalPromise = (async () => {
      for (const download of context.activeDownloads?.values?.() ?? []) {
        try { download.item.cancel(); } catch { /* The download may have already finished. */ }
      }
      context.activeDownloads?.clear?.();
      context.channel.close();
      context.removeWebAuthnAccountSelection?.();
      context.removeWebAuthnAccountSelection = undefined;
      await context.socks.close();
      context.browserSession.removeListener?.("will-download", context.downloadHandler);
      context.browserSession.setPermissionCheckHandler?.(null);
      context.browserSession.setPermissionRequestHandler(null);
      await context.browserSession.closeAllConnections();
    })();
    return context.disposalPromise;
  }
}

function browserContextCancelled() {
  return Object.assign(new Error("Browser context preparation was cancelled because its renderer is no longer active."), { code: "BROWSER_CONTEXT_CANCELLED" });
}

function browserContextError(code, message) {
  return Object.assign(new Error(message || code), { code });
}

function browserRelayUnavailable(message = "The browser relay closed before the browser context became ready.") {
  return browserContextError("BROWSER_RELAY_UNAVAILABLE", message);
}

function safeDownloadFilename(value) {
  const name = path.basename(String(value || "").replace(/\0/g, "")).trim();
  return name && name !== "." && name !== ".." ? name.slice(0, 255) : "download";
}

function canonicalOrigin(value) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Control Plane URL must use HTTP(S).");
  return url.origin;
}

function partitionName(controlPlaneId, instanceId) {
  const digest = crypto.createHash("sha256").update(`${controlPlaneId}\0${instanceId}`).digest("hex").slice(0, 32);
  return `persist:task-handoff-browser-${digest}`;
}

async function responseData(response) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(body?.error?.message || `Browser access failed with HTTP ${response.status}.`), { code: body?.error?.code });
  return body.data ?? body;
}

module.exports = { DesktopBrowserContextManager, partitionName };
