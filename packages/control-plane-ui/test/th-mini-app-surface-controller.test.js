import assert from "node:assert/strict";
import test from "node:test";
import { createThMiniAppSurfaceController } from "../src/apps/control-plane/instance-detail/thMiniAppSurfaceController.ts";

const digest = `sha256:${"a".repeat(64)}`;
const binding = {
  instanceId: "ins_1",
  appId: "th_mini_app_1",
  appRevision: 3,
  frontendDigest: digest,
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function lease(leaseId, hasBackend = false) {
  return {
    leaseId,
    instanceId: binding.instanceId,
    appId: binding.appId,
    revision: binding.appRevision,
    frontendDigest: binding.frontendDigest,
    expiresAt: "2026-11-29T12:10:00.000Z",
    app: { hasBackend },
  };
}

function bridgeSession(id) {
  return {
    id,
    instanceId: binding.instanceId,
    appId: binding.appId,
    viewId: "view_1",
    revision: binding.appRevision,
    frontendDigest: binding.frontendDigest,
    bridge: { invoke: true, cancel: true, catalog: true },
    backend: { available: true, methods: [], capabilities: [] },
    expiresAt: "2026-11-29T12:10:00.000Z",
  };
}

function createHarness(overrides = {}) {
  const calls = [];
  const bridgeHost = {
    accepted: [],
    closed: 0,
    acceptHandshake(data, port) {
      this.accepted.push({ data, port });
      return true;
    },
    close() {
      this.closed += 1;
    },
  };
  const debugHost = {
    prepared: [],
    registered: [],
    released: [],
    async prepareSurface(input) {
      this.prepared.push(input);
      return { ok: true, surfaceRef: "debug_surface_1", partition: "th-mini-app-debug:test" };
    },
    async registerTarget(input) {
      this.registered.push(input);
      return { ok: true };
    },
    async releaseSurface(surfaceRef) {
      this.released.push(surfaceRef);
      return { ok: true };
    },
    async openDevTools() {
      return { ok: true };
    },
  };
  let sequence = 0;
  const api = {
    async acquireOpening(instanceId, appId, input) {
      calls.push(["acquire", instanceId, appId, input]);
      return overrides.acquire?.(input) ?? lease(`lease_${++sequence}`, false);
    },
    async renewOpening(instanceId, appId, leaseId) {
      calls.push(["renew", instanceId, appId, leaseId]);
      return lease(leaseId, false);
    },
    async releaseOpening(instanceId, appId, leaseId) {
      calls.push(["release", instanceId, appId, leaseId]);
      return { released: true };
    },
    async createBridgeSession(instanceId, appId, input) {
      calls.push(["bridge-create", instanceId, appId, input]);
      return bridgeSession("bridge_1");
    },
    async closeBridgeSession(instanceId, appId, sessionId) {
      calls.push(["bridge-close", instanceId, appId, sessionId]);
      return { closed: true };
    },
    async authorizeEntryDocument(instanceId, appId, leaseId, input) {
      calls.push(["authorize", instanceId, appId, leaseId, input]);
      return { entryDocumentUrl: `/entry/${leaseId}` };
    },
    async activateDebugSession(instanceId, appId, input) {
      calls.push(["debug-activate", instanceId, appId, input]);
      return {
        debugSession: {
          debugSessionRef: input.debugSessionRef,
          targetRef: input.targetRef,
          status: "opening",
        },
        host: { hostToken: "host_token", hostRelayPath: `/host/${input.targetRef}`, expiresAt: "2026-11-29T12:10:00.000Z" },
        cdpWebSocketUrl: `wss://control-plane.test/cdp/${input.targetRef}`,
        cdpToken: "cdp_token",
      };
    },
    async closeDebugSession(instanceId, appId, debugSessionRef) {
      calls.push(["debug-close", instanceId, appId, debugSessionRef]);
      return { closed: true };
    },
  };
  const states = [];
  const controller = createThMiniAppSurfaceController({
    api,
    binding: () => binding,
    navigationBlockedMessage: "Navigation blocked.",
    createId: () => `id${++sequence}`,
    resolveEntryDocumentUrl: (url) => `https://control-plane.test${url}`,
    renderMode: () => overrides.renderMode ?? "iframe",
    debugRequest: () => overrides.debugRequest,
    debugHost: overrides.debugHost === false ? undefined : debugHost,
    createBridgeHost: () => bridgeHost,
    setInterval: () => 0,
    clearInterval: () => undefined,
    onChange: (state) => states.push(state),
  });
  return { api, bridgeHost, debugHost, calls, controller, states };
}

test("normal iframe opening reuses the original opening and Bridge lifecycle", async () => {
  const harness = createHarness({
    acquire: () => lease("lease_1", true),
  });
  await harness.controller.load();

  assert.equal(harness.controller.snapshot.entryDocumentUrl, "https://control-plane.test/entry/lease_1");
  assert.equal(harness.controller.snapshot.phase, "loading");
  assert.equal(harness.controller.snapshot.bridgeSessionId, "bridge_1");
  assert.deepEqual(harness.calls.slice(0, 3), [
    ["acquire", "ins_1", "th_mini_app_1", {
      clientRequestId: "th-mini-app-open-id2",
      expectedRevision: 3,
      frontendDigest: digest,
    }],
    ["bridge-create", "ins_1", "th_mini_app_1", {
      viewId: "th-mini-app-view-id1",
      expectedRevision: 3,
      frontendDigest: digest,
    }],
    ["authorize", "ins_1", "th_mini_app_1", "lease_1", {
      bridgeSessionId: "bridge_1",
      handshakeNonce: `id3id4`,
    }],
  ]);
  assert.equal(harness.controller.handleFrameLoad(), false);
  assert.equal(harness.controller.snapshot.phase, "ready");
  assert.equal(harness.controller.acceptBridgeHandshake({ nonce: "x" }, {}), true);
});

test("navigation departure closes the Bridge and releases the opening lease", async () => {
  const harness = createHarness({ acquire: () => lease("lease_1", true) });
  await harness.controller.load();
  harness.controller.handleFrameLoad();
  await harness.controller.handleNavigationDeparture();

  assert.equal(harness.controller.snapshot.entryDocumentUrl, "");
  assert.equal(harness.controller.snapshot.error, "Navigation blocked.");
  assert.equal(harness.bridgeHost.closed, 1);
  assert.ok(harness.calls.some((call) => call[0] === "bridge-close" && call[3] === "bridge_1"));
  assert.ok(harness.calls.some((call) => call[0] === "release" && call[3] === "lease_1"));
});

test("a superseded load never attaches a late lease and releases only its own opening", async () => {
  const first = deferred();
  const second = deferred();
  const firstAcquire = deferred();
  let count = 0;
  const harness = createHarness({
    acquire: () => {
      count += 1;
      if (count === 1) {
        firstAcquire.resolve();
        return first.promise;
      }
      return second.promise;
    },
  });
  const firstLoad = harness.controller.load();
  await firstAcquire.promise;
  const secondLoad = harness.controller.load();
  second.resolve(lease("lease_2", false));
  await secondLoad;
  first.resolve(lease("lease_1", false));
  await firstLoad;

  assert.equal(harness.controller.snapshot.entryDocumentUrl, "https://control-plane.test/entry/lease_2");
  assert.ok(harness.calls.some((call) => call[0] === "release" && call[3] === "lease_1"));
  assert.equal(harness.calls.some((call) => call[0] === "release" && call[3] === "lease_2"), false);
});

test("load failure reports an error and retry opens a fresh surface", async () => {
  let attempt = 0;
  const harness = createHarness({
    acquire: () => {
      attempt += 1;
      if (attempt === 1) throw new Error("opening failed");
      return lease("lease_retry", false);
    },
  });
  await harness.controller.load();
  assert.equal(harness.controller.snapshot.phase, "error");
  assert.equal(harness.controller.snapshot.error, "opening failed");

  await harness.controller.load();
  assert.equal(harness.controller.snapshot.phase, "loading");
  assert.equal(harness.controller.snapshot.error, "");
  assert.equal(harness.controller.snapshot.entryDocumentUrl, "https://control-plane.test/entry/lease_retry");
});

test("dispose closes the active Bridge and opening without a second release", async () => {
  const harness = createHarness({ acquire: () => lease("lease_1", true) });
  await harness.controller.load();
  await harness.controller.dispose();
  const releases = harness.calls.filter((call) => call[0] === "release");
  assert.deepEqual(releases, [["release", "ins_1", "th_mini_app_1", "lease_1"]]);
  assert.equal(harness.bridgeHost.closed, 1);
});

test("electron debug opening uses the debug transport even when the App has no backend", async () => {
  const harness = createHarness({
    renderMode: "electron-debug",
    debugRequest: { requestRef: "debug_request_1", debugSessionRef: "debug_session_1" },
  });
  await harness.controller.load();

  const authorization = harness.calls.find((call) => call[0] === "authorize");
  assert.equal(authorization?.[4].bridgeSessionId, "bridge_1");
  assert.equal(authorization?.[4].bridgeTransport, "electron-debug");
  assert.ok(authorization?.[4].handshakeNonce.length > 0);
  const activation = harness.calls.find((call) => call[0] === "debug-activate");
  assert.equal(activation?.[3].requestRef, "debug_request_1");
  assert.equal(activation?.[3].debugSessionRef, "debug_session_1");
  assert.equal(activation?.[3].bridgeSessionId, "bridge_1");
  assert.match(activation?.[3].openingLeaseId, /^lease_/);
  assert.equal(harness.debugHost.prepared.length, 1);
  assert.equal(harness.controller.snapshot.renderMode, "electron-debug");
  assert.equal(harness.controller.snapshot.debugSurface?.surfaceRef, "debug_surface_1");

  assert.equal(await harness.controller.handleDebugGuestAttached(), true);
  assert.deepEqual(harness.debugHost.registered[0], {
    surfaceRef: "debug_surface_1",
    debugSessionRef: "debug_session_1",
    targetRef: harness.controller.snapshot.debugSurface.targetRef,
    hostRelayPath: `/host/${harness.controller.snapshot.debugSurface.targetRef}`,
    handshakeNonce: authorization[4].handshakeNonce,
  });
  harness.controller.handleDebugReady();
  assert.equal(harness.controller.snapshot.debugSurface?.status, "ready");
});

test("disposing an electron debug surface revokes its target, session, Bridge, and lease", async () => {
  const harness = createHarness({
    renderMode: "electron-debug",
    debugRequest: { requestRef: "debug_request_1", debugSessionRef: "debug_session_1" },
  });
  await harness.controller.load();
  await harness.controller.dispose();

  assert.deepEqual(harness.debugHost.released, ["debug_surface_1"]);
  assert.ok(harness.calls.some((call) => call[0] === "debug-close" && call[3] === "debug_session_1"));
  assert.ok(harness.calls.some((call) => call[0] === "bridge-close" && call[3] === "bridge_1"));
  const leaseId = harness.calls.find((call) => call[0] === "debug-activate")?.[3].openingLeaseId;
  assert.ok(harness.calls.some((call) => call[0] === "release" && call[3] === leaseId));
});
