const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { DesktopBrowserContextManager } = require("../src/desktop-browser-contexts.cjs");

test("desktop browser contexts share one instance partition and release by reference", async () => {
  const requests = [];
  const sessions = [];
  const channels = [];
  const socksServers = [];
  const manager = new DesktopBrowserContextManager({
    reapIntervalMs: 0,
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36",
    fetch: async (url) => {
      requests.push(url);
      return response(url.endsWith("/api/control-plane/identity")
        ? { identity: { controlPlaneId: "cp_1" } }
        : { accessId: "access_1", token: "t".repeat(32), expiresAt: new Date(Date.now() + 1000).toISOString(), relayPath: "/browser-relay" });
    },
    WebSocket: class {},
    BrowserTunnelChannel: class extends FakeTunnelChannel {
      constructor(options) { super(); this.options = options; channels.push(this); }
    },
    BrowserSocksServer: class {
      constructor(channel) { this.channel = channel; this.closed = false; socksServers.push(this); }
      async start() { return { host: "127.0.0.1", port: 12345 }; }
      async close() { this.closed = true; }
    },
    session: {
      fromPartition(partition) {
        const item = {
          partition,
          proxy: undefined,
          closed: false,
          setUserAgent(userAgent) { this.userAgent = userAgent; },
          async setProxy(proxy) { this.proxy = proxy; },
          setPermissionCheckHandler(handler) { this.permissionCheckHandler = handler; },
          setPermissionRequestHandler(handler) { this.permissionRequestHandler = handler; },
          on(event, handler) { this.listener = { event, handler }; },
          removeListener(event, handler) { if (this.listener?.event === event && this.listener.handler === handler) this.listener = undefined; },
          async closeAllConnections() { this.closed = true; },
          async clearStorageData() { this.storageCleared = true; },
          async clearCache() { this.cacheCleared = true; },
        };
        sessions.push(item);
        return item;
      },
    },
  });
  const first = await manager.prepare({ controlPlaneUrl: "https://cp.example/instance-detail/instance_1", instanceId: "instance_1", senderId: 10 });
  const second = await manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  assert.equal(first.partition, second.partition);
  assert.notEqual(first.contextId, second.contextId);
  assert.equal(channels.length, 1);
  assert.equal(sessions[0].proxy.proxyRules, "socks5://127.0.0.1:12345");
  assert.equal(sessions[0].proxy.proxyBypassRules, "<-loopback>");
  assert.equal(sessions[0].userAgent, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36");
  assert.equal(manager.allows(10, first.partition), true);
  assert.equal(manager.instanceIdForSession(10, sessions[0]), "instance_1");
  assert.equal(manager.instanceIdForSession(11, sessions[0]), undefined);
  assert.equal(manager.instanceIdForSession(10, { partition: first.partition }), undefined);
  await manager.clearSiteData({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  assert.equal(sessions[0].storageCleared, true);
  assert.equal(sessions[0].cacheCleared, true);
  assert.equal(sessions[0].closed, false);
  assert.equal(await manager.release(first.contextId, 11), false);
  assert.equal(await manager.release(first.contextId, 10), true);
  assert.equal(channels[0].closed, false);
  assert.equal(await manager.release(second.contextId, 10), true);
  assert.equal(channels[0].closed, true);
  assert.equal(socksServers[0].closed, true);
  assert.equal(sessions[0].closed, true);
  assert.equal(sessions[0].listener, undefined);
  assert.equal(sessions[0].permissionCheckHandler, null);
  assert.equal(sessions[0].permissionRequestHandler, null);
  assert.equal(requests.filter((url) => url.endsWith("/browser-access")).length, 1);
});

test("desktop browser context configures webauthn account selection on its partition session", async () => {
  const configured = [];
  const cleanup = [];
  const partitionSession = {
    async setProxy() {},
    setPermissionRequestHandler() {},
    on() {},
    async closeAllConnections() {},
  };
  const manager = managerForFailureTests({
    configureWebAuthnSession(session) {
      configured.push(session);
      return () => cleanup.push(session);
    },
    session: {
      fromPartition() {
        return partitionSession;
      },
    },
  });
  const context = await manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  assert.deepEqual(configured, [partitionSession]);
  assert.deepEqual(cleanup, []);
  assert.equal(await manager.release(context.contextId, 10), true);
  assert.deepEqual(cleanup, [partitionSession]);
});

test("desktop browser contexts retire a closed relay before recreating the partition", async () => {
  const channels = [];
  const sessions = [];
  const socksServers = [];
  const manager = managerForFailureTests({
    BrowserTunnelChannel: class extends FakeTunnelChannel {
      constructor(options) { super(); this.options = options; channels.push(this); }
    },
    BrowserSocksServer: class {
      constructor(channel) { this.channel = channel; this.closed = false; socksServers.push(this); }
      async start() { return { host: "127.0.0.1", port: 12345 }; }
      async close() { this.closed = true; }
    },
    session: {
      fromPartition(partition) {
        const item = {
          partition,
          closed: false,
          async setProxy() {},
          setPermissionRequestHandler() {},
          on() {},
          removeListener() {},
          async closeAllConnections() { this.closed = true; },
        };
        sessions.push(item);
        return item;
      },
    },
  });

  const first = await manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  assert.equal(manager.touch(first.contextId, 10), true);
  assert.equal(channels.length, 1);

  channels[0].state = "closed";
  channels[0].closed = true;
  channels[0].emit("close", new Error("Browser relay closed."));

  assert.equal(manager.contexts.size, 0);
  assert.equal(manager.references.size, 0);
  assert.equal(manager.touch(first.contextId, 10), false);

  const second = await manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  assert.equal(channels.length, 2);
  assert.notEqual(second.contextId, first.contextId);
  assert.equal(second.partition, first.partition);
  assert.equal(socksServers[0].closed, true);
  assert.equal(sessions[0].closed, true);
  assert.equal(manager.touch(second.contextId, 10), true);

  await manager.release(second.contextId, 10);
  assert.equal(channels[1].closed, true);
  assert.equal(socksServers[1].closed, true);
  assert.equal(sessions[1].closed, true);
});

test("ordinary downloads stay in their live browser context without enabling CDP events", async (testContext) => {
  const changes = [];
  const cdp = [];
  const destination = path.join(os.tmpdir(), "report (1).csv");
  const manager = managerForFailureTests({
    chooseDownloadPath: () => destination,
    onDownloadEvent: event => cdp.push(event),
    onDownloadChange: (senderId, partition, change) => changes.push({ senderId, partition, ...change }),
  });
  testContext.after(() => manager.close());
  const input = { controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 };
  const first = await manager.prepare(input);
  const second = await manager.prepare(input);
  const other = await manager.prepare({ ...input, instanceId: "instance_2" });
  const downloads = manager.downloadsForReference(first.contextId, 10);
  assert.equal(downloads, manager.downloadsForReference(second.contextId, 10));
  assert.equal(manager.downloadsForReference(first.contextId, 11), undefined);
  let paused = false;
  const item = Object.assign(new EventEmitter(), {
    getFilename: () => "report.csv", setSavePath: value => assert.equal(value, destination),
    getTotalBytes: () => 100, getReceivedBytes: () => 20, getCurrentBytesPerSecond: () => 5,
    isPaused: () => paused, pause: () => { paused = true; }, resume: () => { paused = false; },
    cancel: () => item.emit("done", {}, "cancelled"),
  });
  const context = manager.references.get(first.contextId).context;
  context.downloadHandler({}, item, { id: 77 });
  assert.equal(changes.length, 1);
  const { guid } = changes[0].item;
  assert.deepEqual(changes[0], { senderId: 10, partition: first.partition, revision: 1, unreadRevision: 0, removedGuid: undefined,
    item: { guid, filename: "report (1).csv", state: "progressing", receivedBytes: 20, totalBytes: 100, bytesPerSecond: 5 } });
  assert.equal(await manager.downloadsForReference(other.contextId, 10).act("pause", guid), false);
  await downloads.act("pause", guid);
  assert.equal(changes.at(-1).item.state, "paused");
  await downloads.act("resume", guid);
  assert.equal(changes.at(-1).item.state, "progressing");
  item.emit("done", {}, "completed");
  assert.deepEqual(downloads.snapshot(), { revision: 4, unreadRevision: 4, items: [changes.at(-1).item] });
  assert.equal(changes.at(-1).item.state, "completed");
  const revealed = [];
  await downloads.act("reveal", guid, { showItemInFolder: file => revealed.push(file) });
  assert.deepEqual(revealed, [destination]);
  assert.equal(await downloads.act("pause", guid), false);
  assert.deepEqual(cdp, []);
  await manager.release(first.contextId, 10);
  assert.equal(manager.downloadsForReference(first.contextId, 10), undefined);
  manager.chooseDownloadPath = () => undefined;
  context.downloadHandler({}, item);
  assert.equal(downloads.snapshot().items.length, 1);
});

test("the download button shares one unread state and only acknowledges observed completions", async () => {
  const { DesktopBrowserDownloads } = require("../src/desktop-browser-downloads.cjs");
  const changes = [];
  const downloads = new DesktopBrowserDownloads(change => changes.push(change));
  function finish(guid, state) {
    const item = Object.assign(new EventEmitter(), { getTotalBytes: () => 1, getReceivedBytes: () => 1 });
    downloads.track(guid, item, "/tmp/report.csv", "report.csv", () => {});
    item.emit("done", {}, state);
    return changes.at(-1).unreadRevision;
  }
  assert.equal(finish("cancelled", "cancelled"), 0);
  assert.equal(finish("failed", "interrupted"), 0);
  const first = finish("first", "completed");
  const latest = finish("second", "completed");
  assert.ok(latest > first && first > 0);
  await downloads.act("markRead", first);
  assert.equal(downloads.snapshot().unreadRevision, latest);
  assert.equal(finish("another", "cancelled"), latest);
  const { revision, items } = downloads.snapshot();
  await downloads.act("markRead", latest);
  await downloads.act("markRead", latest);
  assert.deepEqual(changes.at(-1), { revision: revision + 1, unreadRevision: 0 });
  assert.deepEqual(downloads.snapshot(), { revision: revision + 1, unreadRevision: 0, items });
});

test("download history evicts the earliest finish even when the oldest download finishes last", async () => {
  const { DesktopBrowserDownloads } = require("../src/desktop-browser-downloads.cjs");
  const changes = [];
  const downloads = new DesktopBrowserDownloads(change => changes.push(change));
  function start(guid) {
    const item = Object.assign(new EventEmitter(), { getTotalBytes: () => 1, getReceivedBytes: () => 1 });
    downloads.track(guid, item, path.join(os.tmpdir(), guid), guid, () => {});
    return item;
  }
  const slow = start("slow");
  start("active");
  for (let index = 0; index < 30; index++) start(`fast-${index}`).emit("done", {}, "completed");
  assert.equal(downloads.snapshot().items.length, 32);

  slow.emit("done", {}, "completed");
  const change = changes.at(-1);
  assert.equal(change.item.guid, "slow");
  assert.equal(change.removedGuid, "fast-0");
  const { items } = downloads.snapshot();
  assert.equal(items.length, 31);
  assert.deepEqual(items.find(item => item.guid === "slow"), change.item);
  assert.equal(items.find(item => item.guid === "active").state, "progressing");
  assert.equal(items.some(item => item.guid === "fast-0"), false);
  const revealed = [];
  const shell = { showItemInFolder: file => revealed.push(file) };
  assert.equal(await downloads.act("reveal", "slow", shell), true);
  assert.equal(await downloads.act("reveal", "fast-0", shell), false);
  assert.deepEqual(revealed, [path.join(os.tmpdir(), "slow")]);
});

test("desktop browser downloads follow CDP behavior and emit Chrome progress events", async () => {
  const downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), "th-browser-downloads-"));
  const events = [];
  let session;
  const manager = new DesktopBrowserContextManager({
    reapIntervalMs: 0,
    fetch: async (url) => response(url.endsWith("/api/control-plane/identity")
      ? { identity: { controlPlaneId: "cp_1" } }
      : { accessId: "access_1", token: "t".repeat(32), expiresAt: new Date(Date.now() + 1000).toISOString(), relayPath: "/browser-relay" }),
    WebSocket: class {},
    BrowserTunnelChannel: FakeTunnelChannel,
    BrowserSocksServer: class {
      async start() { return { host: "127.0.0.1", port: 12345 }; }
      async close() {}
    },
    defaultDownloadPath: downloadDir,
    session: {
      fromPartition(partition) {
        session = {
          partition,
          async setProxy() {},
          setPermissionRequestHandler() {},
          on(event, handler) { if (event === "will-download") this.downloadHandler = handler; },
          removeListener() {},
          async closeAllConnections() {},
        };
        return session;
      },
    },
    onDownloadEvent: (event) => events.push(event),
  });
  const context = await manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  const browserContext = [...manager.contexts.values()][0];
  manager.configureDownloads({ senderId: 10, instanceId: "instance_1", behavior: "allow", eventsEnabled: false });
  assert.equal(browserContext.downloadConfig.downloadPath, downloadDir);
  manager.configureDownloads({
    senderId: 10,
    instanceId: "instance_1",
    behavior: "allowAndName",
    downloadPath: downloadDir,
    eventsEnabled: true,
  });
  let received = 12;
  let finished = false;
  const listeners = new Map();
  const item = {
    savePath: undefined,
    getFilename: () => "report.csv",
    getURL: () => "https://example.com/report.csv",
    getTotalBytes: () => 12,
    getReceivedBytes: () => received,
    setSavePath(value) { this.savePath = value; },
    cancel() { finished = true; },
    on(event, handler) { listeners.set(`on:${event}`, handler); },
    once(event, handler) { listeners.set(`once:${event}`, handler); },
  };
  session.downloadHandler({}, item, { id: 77 });
  assert.equal(path.dirname(item.savePath), downloadDir);
  assert.match(path.basename(item.savePath), /^[0-9a-f-]{36}$/);
  assert.equal(events[0].method, "Browser.downloadWillBegin");
  assert.equal(events[0].instanceId, "instance_1");
  assert.equal(events[0].webContentsId, 77);
  assert.equal(events[0].params.guid, path.basename(item.savePath));
  assert.equal(events[0].params.suggestedFilename, "report.csv");
  listeners.get("on:updated")({}, "progressing");
  assert.deepEqual(events.at(-1).params, {
    guid: path.basename(item.savePath),
    totalBytes: 12,
    receivedBytes: 12,
    state: "inProgress",
  });
  listeners.get("once:done")({}, "completed");
  assert.equal(events.at(-1).params.state, "completed");
  assert.equal(finished, false);

  manager.cancelDownload({ senderId: 10, instanceId: "instance_1", guid: "missing" });
  await manager.release(context.contextId, 10);
  fs.rmSync(downloadDir, { recursive: true, force: true });
});

test("desktop browser downloads wait for the first browser context created by the sender", async () => {
  const downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), "th-browser-downloads-pending-"));
  const manager = new DesktopBrowserContextManager({
    reapIntervalMs: 0,
    fetch: async (url) => response(url.endsWith("/api/control-plane/identity")
      ? { identity: { controlPlaneId: "cp_1" } }
      : { accessId: "access_1", token: "t".repeat(32), expiresAt: new Date(Date.now() + 1000).toISOString(), relayPath: "/browser-relay" }),
    WebSocket: class {},
    BrowserTunnelChannel: FakeTunnelChannel,
    BrowserSocksServer: class {
      async start() { return { host: "127.0.0.1", port: 12345 }; }
      async close() {}
    },
    defaultDownloadPath: downloadDir,
    session: {
      fromPartition(partition) {
        return {
          partition,
          async setProxy() {},
          setPermissionRequestHandler() {},
          on() {},
          removeListener() {},
          async closeAllConnections() {},
        };
      },
    },
  });

  assert.deepEqual(manager.configureDownloads({
    senderId: 10,
    instanceId: "instance_1",
    behavior: "allowAndName",
    downloadPath: downloadDir,
    eventsEnabled: true,
  }), {});
  const context = await manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  const browserContext = manager.contextForSenderInstance(10, "instance_1");
  assert.equal(browserContext.downloadConfig.behavior, "allowAndName");
  assert.equal(browserContext.downloadConfig.downloadPath, downloadDir);
  assert.equal(browserContext.downloadConfig.eventsEnabled, true);
  assert.equal(manager.pendingDownloadConfigs.size, 0);

  await manager.release(context.contextId, 10);
  fs.rmSync(downloadDir, { recursive: true, force: true });
});

test("desktop browser context creation is shared while in flight", async () => {
  let connects = 0;
  let releaseConnect;
  const connectGate = new Promise((resolve) => { releaseConnect = resolve; });
  const manager = managerForFailureTests({
    BrowserTunnelChannel: class extends FakeTunnelChannel {
      async connect() { connects += 1; await connectGate; this.state = "ready"; }
    },
  });
  const first = manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  const second = manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(connects, 1);
  releaseConnect();
  const [firstContext, secondContext] = await Promise.all([first, second]);
  assert.equal(firstContext.partition, secondContext.partition);
  assert.equal(manager.contexts.size, 1);
});

test("desktop browser context waits for an old partition disposal before recreating it", async () => {
  let connects = 0;
  let releaseClose;
  const closeGate = new Promise((resolve) => { releaseClose = resolve; });
  const manager = managerForFailureTests({
    BrowserTunnelChannel: class extends FakeTunnelChannel { async connect() { connects += 1; this.state = "ready"; } },
    BrowserSocksServer: class {
      async start() { return { host: "127.0.0.1", port: 12345 }; }
      async close() { await closeGate; }
    },
  });
  const first = await manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  const releasing = manager.release(first.contextId, 10);
  await new Promise((resolve) => setImmediate(resolve));
  const preparing = manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(connects, 1);
  releaseClose();
  await releasing;
  const second = await preparing;
  assert.equal(connects, 2);
  await manager.release(second.contextId, 10);
});

test("desktop browser context does not create after its sender is released during disposal", async () => {
  let connects = 0;
  let releaseClose;
  const closeGate = new Promise((resolve) => { releaseClose = resolve; });
  const manager = managerForFailureTests({
    BrowserTunnelChannel: class extends FakeTunnelChannel { async connect() { connects += 1; this.state = "ready"; } },
    BrowserSocksServer: class {
      async start() { return { host: "127.0.0.1", port: 12345 }; }
      async close() { await closeGate; }
    },
  });
  const first = await manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  const releasing = manager.release(first.contextId, 10);
  await new Promise((resolve) => setImmediate(resolve));
  const preparing = manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  await new Promise((resolve) => setImmediate(resolve));
  await manager.releaseSender(10);
  releaseClose();
  await releasing;
  await assert.rejects(preparing, (error) => error?.code === "BROWSER_CONTEXT_CANCELLED");
  assert.equal(connects, 1);
  assert.equal(manager.contexts.size, 0);
});

test("desktop browser context cancels a prepare whose renderer was released in flight", async () => {
  let releaseConnect;
  let channelClosed = false;
  let socksClosed = false;
  const connectGate = new Promise((resolve) => { releaseConnect = resolve; });
  const manager = managerForFailureTests({
    BrowserTunnelChannel: class extends FakeTunnelChannel {
      async connect() { await connectGate; this.state = "ready"; }
      close() { channelClosed = true; return super.close(); }
    },
    BrowserSocksServer: class {
      async start() { return { host: "127.0.0.1", port: 12345 }; }
      async close() { socksClosed = true; }
    },
  });
  const preparing = manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  await new Promise((resolve) => setImmediate(resolve));
  await manager.releaseSender(10);
  releaseConnect();
  await assert.rejects(preparing, (error) => error?.code === "BROWSER_CONTEXT_CANCELLED");
  assert.equal(manager.references.size, 0);
  assert.equal(manager.contexts.size, 0);
  assert.equal(channelClosed, true);
  assert.equal(socksClosed, true);
});

test("desktop browser context keeps a shared creation for a live prepare waiter", async () => {
  let releaseConnect;
  let channelClosed = false;
  const connectGate = new Promise((resolve) => { releaseConnect = resolve; });
  const manager = managerForFailureTests({
    BrowserTunnelChannel: class extends FakeTunnelChannel {
      async connect() { await connectGate; this.state = "ready"; }
      close() { channelClosed = true; return super.close(); }
    },
  });
  const stale = manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  const live = manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 11 });
  await new Promise((resolve) => setImmediate(resolve));
  await manager.releaseSender(10);
  releaseConnect();
  await assert.rejects(stale, (error) => error?.code === "BROWSER_CONTEXT_CANCELLED");
  const context = await live;
  assert.equal(manager.contexts.size, 1);
  assert.equal(channelClosed, false);
  await manager.release(context.contextId, 11);
  assert.equal(channelClosed, true);
});

test("desktop browser context leases reclaim stale references and retain touched references", async () => {
  let now = 1_000;
  let closed = 0;
  const manager = managerForFailureTests({
    now: () => now,
    leaseTimeoutMs: 60_000,
    BrowserTunnelChannel: class extends FakeTunnelChannel { close() { closed += 1; return super.close(); } },
  });
  const stale = await manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  const live = await manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  assert.equal(manager.touch(stale.contextId, 10), true);
  assert.equal(manager.touch(live.contextId, 10), true);
  now += 45_000;
  assert.equal(manager.touch(live.contextId, 10), true);
  assert.equal(manager.touch(live.contextId, 11), false);
  now += 20_000;
  assert.equal(await manager.reapStaleReferences(), 1);
  assert.equal(manager.references.has(stale.contextId), false);
  assert.equal(manager.references.has(live.contextId), true);
  assert.equal(closed, 0);
  now += 40_000;
  assert.equal(await manager.reapStaleReferences(), 1);
  assert.equal(manager.contexts.size, 0);
  assert.equal(closed, 1);
});

test("desktop browser context lease starts when the reference is prepared", async () => {
  let now = 1_000;
  const manager = managerForFailureTests({ now: () => now, leaseTimeoutMs: 60_000 });
  const context = await manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  now += 120_000;
  assert.equal(await manager.reapStaleReferences(), 1);
  assert.equal(manager.references.has(context.contextId), false);
});

test("desktop browser context renews leases once after a suspended timer", async () => {
  let now = 1_000;
  const manager = managerForFailureTests({ now: () => now, leaseTimeoutMs: 60_000, reapIntervalMs: 30_000 });
  const context = await manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  manager.touch(context.contextId, 10);
  now += 120_000;
  assert.equal(await manager.runScheduledReap(), 0);
  assert.equal(manager.references.has(context.contextId), true);
  now += 60_000;
  assert.equal(await manager.reapStaleReferences(), 1);
  await manager.close();
});

test("desktop browser context accepts the public identity document shape", async () => {
  const manager = managerForFailureTests({
    fetch: async (url) => response(url.endsWith("/api/control-plane/identity")
      ? { version: 1, kind: "control-plane", controlPlaneId: "cp_public" }
      : { accessId: "access_1", token: "t".repeat(32), expiresAt: new Date(Date.now() + 1000).toISOString(), relayPath: "/browser-relay" }),
  });
  const context = await manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  assert.match(context.partition, /^persist:task-handoff-browser-/);
});

test("desktop browser context accepts the signed identity document payload", async () => {
  const manager = managerForFailureTests({
    fetch: async (url) => response(url.endsWith("/api/control-plane/identity")
      ? { payload: { version: 1, kind: "control-plane", controlPlaneId: "cp_signed" }, signature: "sig" }
      : { accessId: "access_1", token: "t".repeat(32), expiresAt: new Date(Date.now() + 1000).toISOString(), relayPath: "/browser-relay" }),
  });
  const context = await manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 });
  assert.match(context.partition, /^persist:task-handoff-browser-/);
});

test("desktop browser context closes the relay when SOCKS startup fails", async () => {
  let channelClosed = false;
  const manager = managerForFailureTests({
    BrowserTunnelChannel: class extends FakeTunnelChannel {
      close() { channelClosed = true; return super.close(); }
    },
    BrowserSocksServer: class {
      async start() { throw new Error("listen failed"); }
      async close() {}
    },
  });
  await assert.rejects(
    manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 }),
    /listen failed/,
  );
  assert.equal(channelClosed, true);
  assert.equal(manager.contexts.size, 0);
  assert.equal(manager.contextCreations.size, 0);
});

test("desktop browser context closes SOCKS and session when proxy setup fails", async () => {
  let channelClosed = false;
  let socksClosed = false;
  let connectionsClosed = false;
  const manager = managerForFailureTests({
    BrowserTunnelChannel: class extends FakeTunnelChannel {
      close() { channelClosed = true; return super.close(); }
    },
    BrowserSocksServer: class {
      async start() { return { host: "127.0.0.1", port: 12345 }; }
      async close() { socksClosed = true; }
    },
    session: {
      fromPartition() {
        return {
          async setProxy() { throw new Error("proxy failed"); },
          async closeAllConnections() { connectionsClosed = true; },
        };
      },
    },
  });
  await assert.rejects(
    manager.prepare({ controlPlaneUrl: "https://cp.example/", instanceId: "instance_1", senderId: 10 }),
    /proxy failed/,
  );
  assert.equal(channelClosed, true);
  assert.equal(socksClosed, true);
  assert.equal(connectionsClosed, true);
});

function managerForFailureTests(overrides = {}) {
  return new DesktopBrowserContextManager({
    reapIntervalMs: 0,
    fetch: async (url) => response(url.endsWith("/api/control-plane/identity")
      ? { identity: { controlPlaneId: "cp_1" } }
      : { accessId: "access_1", token: "t".repeat(32), expiresAt: new Date(Date.now() + 1000).toISOString(), relayPath: "/browser-relay" }),
    WebSocket: class {},
    BrowserTunnelChannel: FakeTunnelChannel,
    BrowserSocksServer: class { async start() { return { host: "127.0.0.1", port: 12345 }; } async close() {} },
    session: {
      fromPartition() {
        return {
          async setProxy() {}, setPermissionRequestHandler() {}, on() {}, async closeAllConnections() {},
        };
      },
    },
    ...overrides,
  });
}

class FakeTunnelChannel extends EventEmitter {
  constructor() {
    super();
    this.state = "connecting";
    this.closed = false;
  }

  async connect() {
    this.state = "ready";
  }

  close(cause = new Error("Browser relay closed.")) {
    if (this.state === "closed") return;
    this.state = "closed";
    this.closed = true;
    this.emit("close", cause);
  }
}

function response(data) {
  return { ok: true, status: 200, async json() { return { data }; } };
}
