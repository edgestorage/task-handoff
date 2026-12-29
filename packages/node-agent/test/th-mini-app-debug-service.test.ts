import assert from "node:assert/strict";
import test from "node:test";
import { ThMiniAppBridgeBindingSchema } from "@task-handoff/protocol/th-mini-app-internal";
import {
  TH_MINI_APP_DEBUG_REQUEST_TTL_MS,
  TH_MINI_APP_DEBUG_TRACE_METHOD,
} from "@task-handoff/protocol/th-mini-app-debug";
import { ThMiniAppDebugService, type ThMiniAppDebugSocket } from "../src/th-mini-apps/debug-service.ts";

const timestamp = "2026-11-29T00:00:00.000Z";
const instanceId = "instance_one";
const appId = "th_mini_app_one";
const sessionId = "session_one";
const hostActorRef = "actor_host_00000001";
const controlPlaneId = "control_plane_one";
const otherControlPlaneId = "control_plane_two";
const frontendDigest = `sha256:${"1".repeat(64)}`;
const backendDigest = `sha256:${"2".repeat(64)}`;
const manifestDigest = `sha256:${"3".repeat(64)}`;

const record = {
  id: appId,
  instanceId,
  name: "Debug panel",
  revision: 3,
  stateRevision: 7,
  retention: "temporary",
  status: "active",
  manifestDigest,
  frontend: { kind: "frontend", digest: frontendDigest, sizeBytes: 10, fileCount: 1 },
  backend: { kind: "backend", digest: backendDigest, sizeBytes: 10, fileCount: 1 },
  idleSinceAt: timestamp,
  createdAt: timestamp,
  updatedAt: timestamp,
};

const bridgeBinding = ThMiniAppBridgeBindingSchema.parse({
  sessionId: "bridge_one",
  actorRef: hostActorRef,
  appId,
  viewId: "view_one",
  revision: record.revision,
  manifestDigest,
  frontendDigest,
  backendDigest,
});

function createSocket() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const socket = {
    sent: [] as string[],
    closed: [] as Array<{ code?: number; reason?: string }>,
    send(data: string | Buffer) {
      socket.sent.push(String(data));
    },
    close(code?: number, reason?: string) {
      socket.closed.push({ code, reason });
      socket.emit("close");
    },
    on(event: string, listener: (...args: unknown[]) => void) {
      const entries = listeners.get(event) ?? [];
      entries.push(listener);
      listeners.set(event, entries);
    },
    emit(event: string, ...args: unknown[]) {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
  } satisfies ThMiniAppDebugSocket & { sent: string[]; closed: Array<{ code?: number; reason?: string }>; emit(event: string, ...args: unknown[]): void };
  return socket;
}

function createHarness(options: { accessWaitMs?: number } = {}) {
  let nowMs = Date.parse(timestamp);
  let refSequence = 0;
  const published: Array<Record<string, unknown>> = [];
  const bridgeChecks: Array<Record<string, unknown>> = [];
  const debugInvokes: Array<Record<string, unknown>> = [];
  const closeBridgeCalls: Array<Record<string, unknown>> = [];
  const eventDemandChanges: boolean[] = [];
  let currentRecord = record;
  const currentBridgeBinding = bridgeBinding;
  let service: ThMiniAppDebugService;
  service = new ThMiniAppDebugService({
    state: {
      requireInstance(id: string) {
        assert.equal(id, instanceId);
        return { id };
      },
    } as never,
    repository: {
      async get(id: string, currentAppId: string) {
        return currentRecord.instanceId === id && currentRecord.id === currentAppId ? currentRecord : undefined;
      },
      async opening(id: string, currentAppId: string, leaseId: string) {
        assert.equal(id, instanceId);
        assert.equal(currentAppId, appId);
        return {
          leaseId,
          instanceId: id,
          appId: currentAppId,
          revision: leaseId === "lease_one" ? currentRecord.revision : currentRecord.revision + 1,
          frontendDigest: currentRecord.frontend.digest,
          expiresAt: timestamp,
          app: currentRecord,
        };
      },
    } as never,
    bridgeSessions: {
      assertBridgeSessionBinding(input) {
        bridgeChecks.push(input);
        return { binding: currentBridgeBinding, capabilities: { invoke: true, cancel: true, catalog: true } };
      },
    },
    bridgeOperations: {
      async invoke() {
        throw new Error("debug invocation must use invokeDebug");
      },
      async invokeDebug(_instanceId, _appId, binding, input) {
        debugInvokes.push({ binding, input });
        return {
          outcome: {
            ok: true,
            requestId: (input as { requestId: string }).requestId,
            method: (input as { method: string }).method,
            result: { content: "hello" },
            replayed: false,
          },
          trace: {
            hostCalls: [{ at: timestamp, operation: "fs.readFile", capability: "workspace.read", outcome: "allowed" }],
            stderr: [{ at: timestamp, line: "backend diagnostic" }],
            hostCallsTruncated: false,
            stderrTruncated: false,
          },
        };
      },
      async cancel() {
        return { cancelled: true };
      },
      async catalog() {
        return { available: true, methods: [], capabilities: [] };
      },
    },
    publish(event) {
      published.push(event as Record<string, unknown>);
    },
    async closeBridge(input) {
      closeBridgeCalls.push(input as unknown as Record<string, unknown>);
    },
    now: () => nowMs,
    createToken: (() => {
      let token = 0;
      return () => `token_${++token}`;
    })(),
    createRef: (prefix) => `${prefix}_${++refSequence}`,
    accessWaitMs: options.accessWaitMs ?? 0,
    onInstanceEventDemandChanged() {
      eventDemandChanges.push(service.wantsInstanceEvents(instanceId));
    },
  });
  return {
    service,
    published,
    bridgeChecks,
    debugInvokes,
    closeBridgeCalls,
    eventDemandChanges,
    setRecord(next: typeof record) {
      currentRecord = next;
    },
    advance(ms: number) {
      nowMs += ms;
    },
  };
}

async function openReadyDebugSession(harness: ReturnType<typeof createHarness>) {
  const access = await harness.service.access(instanceId, sessionId, { appId, expectedRevision: record.revision });
  assert.equal(access.status, "pending");
  const requestRef = access.requestRef;
  const claim = harness.service.claim(instanceId, appId, { requestRef, hostRef: "desktop_host_one" }, hostActorRef, controlPlaneId);
  const activated = await harness.service.activate(
    instanceId,
    appId,
    {
      requestRef,
      debugSessionRef: claim.debugSessionRef,
      targetRef: "th_mini_app_debug_target_one",
      viewId: "view_one",
      bridgeSessionId: "bridge_one",
      openingLeaseId: "lease_one",
    },
    hostActorRef,
    "https://control-plane.test",
    controlPlaneId,
  );
  const host = createSocket();
  harness.service.attachHostSocket({
    instanceId,
    appId,
    targetRef: activated.debugSession.targetRef!,
    token: activated.host.hostToken,
    socket: host,
  });
  host.emit("message", JSON.stringify({
    type: "register",
    debugSessionRef: activated.debugSession.debugSessionRef,
    targetRef: activated.debugSession.targetRef,
  }));
  const agent = createSocket();
  harness.service.attachCdpSocket({
    instanceId,
    appId,
    targetRef: activated.debugSession.targetRef!,
    token: activated.cdpToken,
    socket: agent,
  });
  return { requestRef, claim, activated, host, agent };
}

test("debug access waits for a host without polling and exposes only an opaque request", async () => {
  const harness = createHarness({ accessWaitMs: 25 });
  const started = Date.now();
  const access = await harness.service.access(instanceId, sessionId, { appId, expectedRevision: record.revision });
  assert.ok(Date.now() - started >= 20);
  assert.equal(access.status, "pending");
  assert.equal(Date.parse(access.expiresAt!) - Date.parse(timestamp), TH_MINI_APP_DEBUG_REQUEST_TTL_MS);
  assert.equal(TH_MINI_APP_DEBUG_REQUEST_TTL_MS, 5 * 60_000);
  assert.equal("debugSessionRef" in access, false);
  assert.equal("targetRef" in access, false);
  assert.equal(harness.published.filter((event) => event.type === "th-mini-app.debug.request.changed").length, 1);
});

test("a pending debug request adopts a newer expected Control Plane", async () => {
  const harness = createHarness();
  const first = await harness.service.access(instanceId, sessionId, { appId, expectedRevision: record.revision }, controlPlaneId);
  assert.equal(first.status, "pending");

  harness.advance(1_000);
  const updated = await harness.service.access(instanceId, sessionId, { appId, expectedRevision: record.revision }, otherControlPlaneId);
  assert.equal(updated.status, "pending");
  assert.equal(updated.requestRef, first.requestRef);
  const request = harness.service.requestSnapshot(instanceId, controlPlaneId).requests[0];
  assert.equal(request?.requestRef, first.requestRef);
  assert.equal(request?.expectedControlPlaneId, otherControlPlaneId);
  assert.equal(request?.updatedAt, new Date(Date.parse(timestamp) + 1_000).toISOString());
  assert.deepEqual(
    harness.published
      .filter((event) => event.type === "th-mini-app.debug.request.changed")
      .map((event) => event.expectedControlPlaneId),
    [controlPlaneId, otherControlPlaneId],
  );

  harness.advance(1_000);
  const thirdControlPlaneId = "cpl_third";
  const polled = await harness.service.access(instanceId, sessionId, { requestRef: first.requestRef }, thirdControlPlaneId);
  assert.equal(polled.requestRef, first.requestRef);
  assert.equal(harness.service.request(first.requestRef!)?.expectedControlPlaneId, thirdControlPlaneId);
  assert.equal(
    harness.service.request(first.requestRef!)?.updatedAt,
    new Date(Date.parse(timestamp) + 2_000).toISOString(),
  );

  harness.advance(1_000);
  const withoutExpected = await harness.service.access(instanceId, sessionId, { appId, expectedRevision: record.revision });
  assert.equal(withoutExpected.requestRef, first.requestRef);
  assert.equal(harness.service.request(withoutExpected.requestRef!)?.expectedControlPlaneId, thirdControlPlaneId);
  assert.equal(
    harness.service.request(withoutExpected.requestRef!)?.updatedAt,
    new Date(Date.parse(timestamp) + 2_000).toISOString(),
  );
  assert.equal(
    harness.published.filter((event) => event.type === "th-mini-app.debug.request.changed").length,
    3,
  );
});

test("host request creation is idempotent and only one host can claim it", async () => {
  const harness = createHarness();
  const first = await harness.service.requestHost(instanceId, appId, { expectedRevision: record.revision }, hostActorRef);
  const second = await harness.service.requestHost(instanceId, appId, { expectedRevision: record.revision }, hostActorRef);
  assert.equal(first.requestRef, second.requestRef);
  assert.equal(first.debugSessionRef, second.debugSessionRef);
  assert.deepEqual(
    harness.service.requestSnapshot(instanceId, controlPlaneId).requests,
    [],
    "user-initiated host requests are transparently claimed and never enter the approval inbox",
  );

  const claim = harness.service.claim(instanceId, appId, { requestRef: first.requestRef, hostRef: "desktop_host_one" }, hostActorRef, controlPlaneId);
  assert.equal(claim.binding.revision, record.revision);
  assert.throws(
    () => harness.service.claim(instanceId, appId, { requestRef: first.requestRef, hostRef: "desktop_host_two" }, "actor_host_two", controlPlaneId),
    (error: unknown) => (error as { code?: string }).code === "TH_MINI_APP_DEBUG_REQUEST_ALREADY_CLAIMED",
  );
});

test("the first approving Control Plane owns the debug request", async () => {
  const harness = createHarness({ accessWaitMs: 1 });
  const access = await harness.service.access(instanceId, sessionId, { appId, expectedRevision: record.revision });
  assert.equal(access.status, "pending");
  assert.deepEqual(
    harness.service.requestSnapshot(instanceId, controlPlaneId).requests.map((request) => request.requestRef),
    [access.requestRef],
  );
  assert.deepEqual(
    harness.service.requestSnapshot(instanceId, otherControlPlaneId).requests.map((request) => request.requestRef),
    [access.requestRef],
  );

  const claim = harness.service.claim(
    instanceId,
    appId,
    { requestRef: access.requestRef, hostRef: "desktop_host_one" },
    hostActorRef,
    controlPlaneId,
  );
  assert.equal(
    harness.service.requestSnapshot(instanceId, controlPlaneId).requests[0]?.controlPlaneId,
    controlPlaneId,
  );
  assert.deepEqual(harness.service.requestSnapshot(instanceId, otherControlPlaneId).requests, []);
  assert.equal(
    harness.service.claim(
      instanceId,
      appId,
      { requestRef: access.requestRef, hostRef: "desktop_host_one" },
      hostActorRef,
      controlPlaneId,
    ).debugSessionRef,
    claim.debugSessionRef,
  );
  assert.throws(
    () => harness.service.claim(
      instanceId,
      appId,
      { requestRef: access.requestRef, hostRef: "desktop_host_two" },
      "actor_host_two",
      otherControlPlaneId,
    ),
    (error: unknown) => (error as { code?: string }).code === "TH_MINI_APP_DEBUG_REQUEST_CLAIMED_BY_OTHER_CONTROL_PLANE",
  );
  await assert.rejects(
    harness.service.activate(
      instanceId,
      appId,
      {
        requestRef: access.requestRef,
        debugSessionRef: claim.debugSessionRef,
        targetRef: "th_mini_app_debug_target_two",
        viewId: "view_two",
        bridgeSessionId: "bridge_one",
        openingLeaseId: "lease_one",
      },
      "actor_host_two",
      "https://control-plane.test",
      otherControlPlaneId,
    ),
    (error: unknown) => (error as { code?: string }).code === "TH_MINI_APP_DEBUG_CLAIM_FORBIDDEN",
  );
});

test("denying only consumes the current Control Plane approval opportunity", async () => {
  const harness = createHarness({ accessWaitMs: 1 });
  const access = await harness.service.access(instanceId, sessionId, { appId, expectedRevision: record.revision });
  assert.equal(access.status, "pending");

  assert.deepEqual(
    harness.service.deny(instanceId, appId, access.requestRef!, controlPlaneId),
    { requestRef: access.requestRef, denied: true },
  );
  assert.deepEqual(harness.service.requestSnapshot(instanceId, controlPlaneId).requests, []);
  assert.deepEqual(
    harness.service.requestSnapshot(instanceId, otherControlPlaneId).requests.map((request) => [request.requestRef, request.state]),
    [[access.requestRef, "pending"]],
  );
  assert.throws(
    () => harness.service.claim(
      instanceId,
      appId,
      { requestRef: access.requestRef, hostRef: "desktop_host_one" },
      hostActorRef,
      controlPlaneId,
    ),
    (error: unknown) => (error as { code?: string }).code === "TH_MINI_APP_DEBUG_REQUEST_APPROVAL_DENIED",
  );

  const claim = harness.service.claim(
    instanceId,
    appId,
    { requestRef: access.requestRef, hostRef: "desktop_host_two" },
    "actor_host_two",
    otherControlPlaneId,
  );
  assert.equal(harness.service.request(access.requestRef!)?.debugSessionRef, claim.debugSessionRef);
  assert.equal(harness.service.requestSnapshot(instanceId, otherControlPlaneId).requests[0]?.controlPlaneId, otherControlPlaneId);
});

test("request recovery returns live requests and briefly retains terminal reasons", async () => {
  const harness = createHarness({ accessWaitMs: 0 });
  const access = await harness.service.access(instanceId, sessionId, { appId, expectedRevision: record.revision });
  assert.equal(access.status, "pending");
  const live = harness.service.requestSnapshot(instanceId, controlPlaneId);
  assert.deepEqual(live.requests.map((request) => [request.requestRef, request.state]), [[access.requestRef, "pending"]]);

  harness.service.revokeAiSessions(instanceId, [sessionId]);
  const revoked = harness.service.requestSnapshot(instanceId, controlPlaneId);
  assert.deepEqual(revoked.requests.map((request) => [request.requestRef, request.state]), [[access.requestRef, "revoked"]]);

  harness.advance(5 * 60_000 + 1_000);
  assert.deepEqual(harness.service.requestSnapshot(instanceId, controlPlaneId).requests, []);
});

test("activation binds the lease, Bridge session, view, actor, and revision", async () => {
  const harness = createHarness();
  const access = await harness.service.access(instanceId, sessionId, { appId, expectedRevision: record.revision });
  assert.equal(access.status, "pending");
  const claim = harness.service.claim(instanceId, appId, { requestRef: access.requestRef, hostRef: "desktop_host_one" }, hostActorRef, controlPlaneId);
  await assert.rejects(
    harness.service.activate(
      instanceId,
      appId,
      {
        requestRef: access.requestRef,
        debugSessionRef: claim.debugSessionRef,
        targetRef: "th_mini_app_debug_target_one",
        viewId: "view_one",
        bridgeSessionId: "bridge_one",
        openingLeaseId: "lease_wrong",
      },
      hostActorRef,
      "https://control-plane.test",
      controlPlaneId,
    ),
    (error: unknown) => (error as { code?: string }).code === "TH_MINI_APP_DEBUG_LEASE_INVALID",
  );

  const activated = await harness.service.activate(
    instanceId,
    appId,
    {
      requestRef: access.requestRef,
      debugSessionRef: claim.debugSessionRef,
      targetRef: "th_mini_app_debug_target_one",
      viewId: "view_one",
      bridgeSessionId: "bridge_one",
      openingLeaseId: "lease_one",
    },
    hostActorRef,
    "https://control-plane.test",
    controlPlaneId,
  );
  assert.equal(activated.debugSession.binding.actorRef, hostActorRef);
  assert.equal(activated.debugSession.controlPlaneId, controlPlaneId);
  assert.equal(activated.debugSession.binding.openingLeaseId, "lease_one");
  assert.equal(activated.debugSession.binding.bridgeSessionId, "bridge_one");
  assert.match(activated.cdpWebSocketUrl, /^wss:\/\/control-plane\.test\//);
  assert.equal(harness.bridgeChecks[0]?.actorRef, hostActorRef);
});

test("host/agent relay preserves envelopes and emits bounded backend traces", async () => {
  const harness = createHarness();
  const { requestRef, host, agent } = await openReadyDebugSession(harness);

  assert.equal(JSON.parse(host.sent[0]!).type, "ready");
  assert.equal(JSON.parse(agent.sent[0]!).type, "hello");
  const ready = await harness.service.access(instanceId, sessionId, { requestRef });
  assert.equal(ready.status, "ready");
  assert.equal(ready.targetRef, "th_mini_app_debug_target_one");

  host.emit("message", JSON.stringify({ type: "event", method: "Runtime.consoleAPICalled", params: { type: "log" } }));
  assert.equal(JSON.parse(agent.sent[1]!).method, "Runtime.consoleAPICalled");
  assert.equal(JSON.parse(agent.sent[1]!).sequence, 0);

  host.emit("message", JSON.stringify({ type: "response", id: 12, result: { value: 1 } }));
  assert.deepEqual(JSON.parse(agent.sent[2]!), {
    type: "response",
    id: 12,
    result: { value: 1 },
  });

  agent.emit("message", JSON.stringify({ id: 5, method: "Page.navigate", params: { url: "https://example.com" } }));
  assert.equal(JSON.parse(agent.sent[3]!).error.data, "TH_MINI_APP_DEBUG_CDP_METHOD_DENIED");
  assert.equal(host.sent.some((message) => JSON.parse(message).type === "command"), false);

  host.emit("message", JSON.stringify({
    type: "bridge-request",
    requestId: "request_one",
    request: {
      channel: "task-handoff.th-mini-app-sdk",
      version: 1,
      type: "request",
      requestId: "request_one",
      operation: "backend.invoke",
      payload: { method: "workspace.read", input: { path: "README.md" } },
    },
  }));
  await new Promise((resolve) => setImmediate(resolve));

  const bridgeResponse = host.sent.map((message) => JSON.parse(message)).find((message) => message.type === "bridge-response");
  assert.equal(bridgeResponse.response.ok, true);
  const traces = agent.sent.map((message) => JSON.parse(message))
    .filter((message) => message.method === TH_MINI_APP_DEBUG_TRACE_METHOD)
    .map((message) => message.params);
  assert.deepEqual(traces.map((trace) => trace.phase), ["start", "end"]);
  assert.equal(traces[1].ok, true);
  assert.deepEqual(traces[1].hostCalls, [{
    at: timestamp,
    operation: "fs.readFile",
    capability: "workspace.read",
    outcome: "allowed",
  }]);
  assert.deepEqual(traces[1].stderr, [{ at: timestamp, line: "backend diagnostic" }]);
  const hostTraces = host.sent.map((message) => JSON.parse(message))
    .filter((message) => message.type === "trace")
    .map((message) => message.trace);
  assert.deepEqual(hostTraces, traces);
  assert.equal(harness.debugInvokes.length, 1);
});

test("closing, expiring, or changing an App revokes the session and invalidates access", async () => {
  const harness = createHarness();
  const { requestRef, activated, host } = await openReadyDebugSession(harness);
  assert.throws(
    () => harness.service.closeSession(activated.debugSession.debugSessionRef, "closed", hostActorRef, otherControlPlaneId),
    (error: unknown) => (error as { code?: string }).code === "TH_MINI_APP_DEBUG_SESSION_FORBIDDEN",
  );
  assert.equal(harness.service.closeSession(activated.debugSession.debugSessionRef, "closed", hostActorRef, controlPlaneId), true);
  assert.equal(JSON.parse(host.sent.at(-1)!).type, "revoked");
  const closed = await harness.service.access(instanceId, sessionId, { requestRef });
  assert.equal(closed.status, "failed");
  assert.equal(harness.closeBridgeCalls.length, 1);

  const second = createHarness();
  const secondSession = await openReadyDebugSession(second);
  second.advance(11 * 60_000);
  const expired = await second.service.access(instanceId, sessionId, { requestRef: secondSession.requestRef });
  assert.equal(expired.status, "expired");
  assert.equal(JSON.parse(secondSession.agent.sent.at(-1)!).type, "revoked");

  const third = createHarness();
  const thirdSession = await openReadyDebugSession(third);
  third.setRecord({ ...record, revision: 4 });
  third.service.revokeApp(instanceId, appId);
  const revoked = await third.service.access(instanceId, sessionId, { requestRef: thirdSession.requestRef });
  assert.equal(revoked.status, "failed");
});

test("closing the requesting AI Session revokes pending requests and active targets", async () => {
  const pending = createHarness({ accessWaitMs: 1 });
  const access = await pending.service.access(instanceId, sessionId, { appId, expectedRevision: record.revision });
  assert.equal(access.status, "pending");
  pending.service.revokeAiSessions(instanceId, [sessionId]);
  const failed = await pending.service.access(instanceId, sessionId, { requestRef: access.requestRef });
  assert.equal(failed.status, "failed");

  const active = createHarness();
  const session = await openReadyDebugSession(active);
  active.service.revokeAiSessions(instanceId, [sessionId]);
  assert.equal(JSON.parse(session.agent.sent.at(-1)!).type, "revoked");
  const revoked = await active.service.access(instanceId, sessionId, { requestRef: session.requestRef });
  assert.equal(revoked.status, "failed");
  assert.equal(active.closeBridgeCalls.length, 1);
});

test("AI debug requests keep the instance event stream demanded until an authoritative snapshot closes them", async () => {
  const harness = createHarness({ accessWaitMs: 1 });
  const access = await harness.service.access(instanceId, sessionId, { appId, expectedRevision: record.revision });
  assert.equal(access.status, "pending");
  assert.equal(harness.service.wantsInstanceEvents(instanceId), true);
  assert.equal(harness.eventDemandChanges.at(-1), true);

  harness.service.reconcileAiSessions(instanceId, []);
  const closed = await harness.service.access(instanceId, sessionId, { requestRef: access.requestRef });
  assert.equal(closed.status, "failed");
  assert.equal(harness.service.wantsInstanceEvents(instanceId), false);
  assert.equal(harness.eventDemandChanges.at(-1), false);
});

test("an instance lifecycle stop revokes every debug target and request immediately", async () => {
  const harness = createHarness();
  const session = await openReadyDebugSession(harness);
  assert.equal(harness.service.wantsInstanceEvents(instanceId), true);

  harness.service.revokeInstance(instanceId);

  assert.equal(JSON.parse(session.agent.sent.at(-1)!).type, "revoked");
  assert.equal(JSON.parse(session.host.sent.at(-1)!).type, "revoked");
  const revoked = await harness.service.access(instanceId, sessionId, { requestRef: session.requestRef });
  assert.equal(revoked.status, "failed");
  assert.equal(harness.service.wantsInstanceEvents(instanceId), false);
  assert.equal(harness.closeBridgeCalls.length, 1);
});
