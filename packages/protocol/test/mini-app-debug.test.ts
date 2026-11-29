import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  DesktopMiniAppDebugCapabilitiesSchema,
  MINI_APP_DEBUG_CONTROL_PLANE_HEADER,
  MINI_APP_DEBUG_MCP_TOOL,
  MINI_APP_DEBUG_PROFILE,
  MINI_APP_DEBUG_PROTOCOL_VERSION,
  MINI_APP_DEBUG_REQUEST_TTL_MS,
  MiniAppDebugAccessInputSchema,
  MiniAppDebugAccessResultSchema,
  MiniAppDebugClaimInputSchema,
  MiniAppDebugClaimResultSchema,
  MiniAppDebugDenyResultSchema,
  MiniAppDebugCdpCommandSchema,
  MiniAppDebugCdpErrorSchema,
  MiniAppDebugCdpServerMessageSchema,
  MiniAppDebugHostClientMessageSchema,
  MiniAppDebugHostServerMessageSchema,
  MiniAppDebugInvocationTraceSchema,
  MiniAppDebugRequestBindingSchema,
  MiniAppDebugRequestSnapshotSchema,
  MiniAppDebugRequestSchema,
  MiniAppDebugSessionActivateInputSchema,
  MiniAppDebugSessionSchema,
  MiniAppDebugSessionBindingSchema,
  MiniAppDebugSessionReadySchema,
  MiniAppDebugHostRegistrationSchema,
  queryDesktopMiniAppDebugCapabilities,
  queryMiniAppDebugCapabilities,
} from "../src/mini-app-debug.ts";
import { MiniAppBridgeDebugInvokeResultSchema } from "../src/mini-app-internal.ts";

const digest = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

test("debug request approval window and Control Plane header are stable", () => {
  assert.equal(MINI_APP_DEBUG_REQUEST_TTL_MS, 5 * 60_000);
  assert.equal(MINI_APP_DEBUG_CONTROL_PLANE_HEADER, "x-task-handoff-control-plane-id");
  assert.deepEqual(MiniAppDebugDenyResultSchema.parse({
    requestRef: "debug_request_1",
    denied: true,
  }), {
    requestRef: "debug_request_1",
    denied: true,
  });
});

const binding = {
  instanceId: "instance_1",
  appId: "mini_app_1",
  revision: 3,
  frontendDigest: digest,
  backendDigest: digest,
  viewId: "mini-app-view-1",
  bridgeSessionId: "bridge_1",
  openingLeaseId: "lease_1",
  actorRef: "user_1",
};

test("mini app debug session binding is strict and revision-scoped", () => {
  assert.equal(MiniAppDebugSessionBindingSchema.safeParse(binding).success, true);
  assert.equal(MiniAppDebugSessionBindingSchema.safeParse({ ...binding, revision: 0 }).success, false);
  assert.equal(MiniAppDebugSessionBindingSchema.safeParse({ ...binding, webContentsId: 42 }).success, false);
});

test("mini app debug access accepts exactly one request mode and rejects identity overrides", () => {
  assert.equal(MiniAppDebugAccessInputSchema.safeParse({ appId: "mini_app_1", expectedRevision: 2 }).success, true);
  assert.equal(MiniAppDebugAccessInputSchema.safeParse({ requestRef: "request_1" }).success, true);
  assert.equal(MiniAppDebugAccessInputSchema.safeParse({ appId: "mini_app_1" }).success, false);
  assert.equal(MiniAppDebugAccessInputSchema.safeParse({ requestRef: "request_1", appId: "mini_app_1", expectedRevision: 2 }).success, false);
  assert.equal(MiniAppDebugAccessInputSchema.safeParse({
    appId: "mini_app_1",
    expectedRevision: 2,
    instanceId: "instance_2",
  }).success, false);
});

test("mini app debug ready result exposes one target and no host identity", () => {
  const ready = {
    status: "ready",
    requestRef: "request_1",
    debugSessionRef: "debug_1",
    targetRef: "target_1",
    appId: "mini_app_1",
    revision: 3,
    cdpWebSocketUrl: "wss://control-plane.example.com/mini-app-debug/target_1",
    token: "token_1",
    expiresAt: "2026-11-29T12:10:00.000Z",
    protocolVersion: MINI_APP_DEBUG_PROTOCOL_VERSION,
    profile: MINI_APP_DEBUG_PROFILE,
  };
  assert.deepEqual(MiniAppDebugAccessResultSchema.parse(ready), ready);
  assert.equal(MiniAppDebugAccessResultSchema.safeParse({ ...ready, webContentsId: 42 }).success, false);
  assert.equal(MiniAppDebugAccessResultSchema.safeParse({
    status: "pending",
    requestRef: "request_1",
    expiresAt: "2026-11-29T12:05:00.000Z",
    message: "Waiting for an Electron host.",
  }).success, true);
  assert.equal(MiniAppDebugAccessResultSchema.safeParse({
    status: "unsupported",
    code: "MINI_APP_DEBUG_CLIENT_UNAVAILABLE",
    message: "Electron is required.",
  }).success, true);
});

test("mini app debug capability fails closed and tolerates unknown fields", () => {
  assert.equal(queryMiniAppDebugCapabilities(undefined).reason, "missing");
  assert.equal(queryMiniAppDebugCapabilities({ supported: true }).reason, "malformed");
  assert.equal(queryMiniAppDebugCapabilities({
    protocolVersion: "2026-11-28",
    supported: true,
    transports: ["cdp-websocket", "mcp"],
    profiles: [MINI_APP_DEBUG_PROFILE],
    mcpTool: MINI_APP_DEBUG_MCP_TOOL,
  }).reason, "protocol-mismatch");
  assert.equal(queryMiniAppDebugCapabilities({
    protocolVersion: MINI_APP_DEBUG_PROTOCOL_VERSION,
    supported: true,
    transports: ["cdp-websocket"],
    profiles: [MINI_APP_DEBUG_PROFILE],
    mcpTool: MINI_APP_DEBUG_MCP_TOOL,
    future: true,
  }).supported, true);
  assert.equal(queryMiniAppDebugCapabilities({
    protocolVersion: MINI_APP_DEBUG_PROTOCOL_VERSION,
    supported: true,
    transports: ["mcp"],
    profiles: [MINI_APP_DEBUG_PROFILE],
  }).reason, "transport-missing");
});

test("desktop mini app debug capability requires the complete Electron host contract", () => {
  const capability = {
    protocolVersion: MINI_APP_DEBUG_PROTOCOL_VERSION,
    supported: true,
    webview: true,
    devtools: true,
    cdpWebSocket: true,
    mcpTool: MINI_APP_DEBUG_MCP_TOOL,
    profile: MINI_APP_DEBUG_PROFILE,
  };
  assert.equal(DesktopMiniAppDebugCapabilitiesSchema.safeParse(capability).success, true);
  assert.equal(queryDesktopMiniAppDebugCapabilities(capability).supported, true);
  assert.equal(queryDesktopMiniAppDebugCapabilities({ ...capability, devtools: false }).reason, "transport-missing");
});

test("mini app CDP envelopes bind commands and events to the same target", () => {
  assert.equal(MiniAppDebugCdpCommandSchema.safeParse({
    type: "command",
    id: 1,
    method: "Runtime.evaluate",
    params: { expression: "1 + 1" },
    debugSessionRef: "debug_1",
    targetRef: "target_1",
  }).success, true);
  assert.equal(MiniAppDebugCdpCommandSchema.safeParse({
    type: "command",
    id: 1,
    method: "Target.attachToTarget",
    debugSessionRef: "debug_1",
    targetRef: "target_2",
  }).success, true, "the CDP profile, not the generic envelope, enforces the method allowlist");
  assert.equal(MiniAppDebugCdpServerMessageSchema.safeParse({
    type: "event",
    sequence: 2,
    debugSessionRef: "debug_1",
    targetRef: "target_1",
    method: "Runtime.consoleAPICalled",
    params: { type: "log" },
  }).success, true);
});

test("mini app debug claims are host-bound and return the same revision binding", () => {
  const requestBinding = {
    instanceId: "instance_1",
    appId: "mini_app_1",
    revision: 3,
    frontendDigest: digest,
    backendDigest: digest,
  };
  assert.equal(MiniAppDebugClaimInputSchema.safeParse({ requestRef: "request_1", hostRef: "host_1" }).success, true);
  assert.equal(MiniAppDebugClaimInputSchema.safeParse({ requestRef: "request_1", hostRef: "host_1", actorRef: "other" }).success, false);
  assert.equal(MiniAppDebugClaimResultSchema.safeParse({
    requestRef: "request_1",
    debugSessionRef: "debug_1",
    binding: requestBinding,
    expiresAt: "2026-11-29T12:05:00.000Z",
  }).success, true);
  assert.equal(MiniAppDebugClaimResultSchema.safeParse({
    requestRef: "request_1",
    debugSessionRef: "debug_1",
    binding,
    expiresAt: "2026-11-29T12:05:00.000Z",
  }).success, false, "claim happens before the lease, Bridge, and view exist");
});

test("a claimed request is activated into one complete session binding", () => {
  const activate = {
    requestRef: "request_1",
    debugSessionRef: "debug_1",
    targetRef: "target_1",
    viewId: binding.viewId,
    bridgeSessionId: binding.bridgeSessionId,
    openingLeaseId: binding.openingLeaseId,
  };
  assert.deepEqual(MiniAppDebugSessionActivateInputSchema.parse(activate), activate);
  assert.equal(MiniAppDebugSessionActivateInputSchema.safeParse({ ...activate, actorRef: "forged" }).success, false);
});

test("shared mini app debug fixtures cover both language boundaries", () => {
  const fixture = JSON.parse(readFileSync(
    new URL("../../../test/fixtures/mini-app-debug.json", import.meta.url),
    "utf8",
  ));
  assert.deepEqual(fixture.protocol, {
    version: MINI_APP_DEBUG_PROTOCOL_VERSION,
    profile: MINI_APP_DEBUG_PROFILE,
    mcpTool: MINI_APP_DEBUG_MCP_TOOL,
  });
  const valid = fixture.valid;
  assert.deepEqual(MiniAppDebugRequestBindingSchema.parse(valid.requestBinding), valid.requestBinding);
  assert.deepEqual(MiniAppDebugSessionBindingSchema.parse(valid.binding), valid.binding);
  assert.deepEqual(MiniAppDebugSessionSchema.parse(valid.session), valid.session);
  assert.deepEqual(MiniAppDebugRequestSchema.parse(valid.request), valid.request);
  assert.deepEqual(MiniAppDebugRequestSnapshotSchema.parse({
    instanceId: valid.request.binding.instanceId,
    requests: [valid.request],
  }), {
    instanceId: valid.request.binding.instanceId,
    requests: [valid.request],
  });
  assert.deepEqual(MiniAppDebugSessionActivateInputSchema.parse(valid.activateInput), valid.activateInput);
  assert.deepEqual(MiniAppDebugHostRegistrationSchema.parse(valid.hostRegistration), valid.hostRegistration);
  assert.deepEqual(MiniAppDebugSessionReadySchema.parse(valid.sessionReady), valid.sessionReady);
  for (const message of valid.hostClientMessages) {
    assert.deepEqual(MiniAppDebugHostClientMessageSchema.parse(message), message);
  }
  for (const message of valid.hostServerMessages) {
    assert.deepEqual(MiniAppDebugHostServerMessageSchema.parse(message), message);
  }
  assert.deepEqual(MiniAppDebugAccessResultSchema.parse(valid.ready), valid.ready);
  assert.deepEqual(MiniAppDebugAccessResultSchema.parse(valid.pending), valid.pending);
  assert.deepEqual(MiniAppDebugClaimInputSchema.parse(valid.claimInput), valid.claimInput);
  assert.deepEqual(MiniAppDebugClaimResultSchema.parse(valid.claimResult), valid.claimResult);
  assert.deepEqual(MiniAppDebugCdpCommandSchema.parse(valid.cdpCommand), valid.cdpCommand);
  assert.deepEqual(MiniAppDebugCdpServerMessageSchema.parse(valid.cdpEvent), valid.cdpEvent);
  assert.deepEqual(MiniAppDebugCdpErrorSchema.parse(valid.cdpError), valid.cdpError);
  assert.deepEqual(MiniAppDebugInvocationTraceSchema.parse(valid.traceStart), valid.traceStart);
  assert.deepEqual(MiniAppDebugInvocationTraceSchema.parse(valid.traceEnd), valid.traceEnd);
  assert.deepEqual(
    MiniAppBridgeDebugInvokeResultSchema.parse(valid.bridgeDebugInvokeResult),
    valid.bridgeDebugInvokeResult,
  );
  assert.equal(queryMiniAppDebugCapabilities(valid.capabilities).supported, true);
  assert.equal(queryDesktopMiniAppDebugCapabilities(valid.desktopCapabilities).supported, true);

  for (const mismatch of fixture.bindingMismatches) {
    const parsed = MiniAppDebugSessionBindingSchema.parse(mismatch.binding);
    assert.notEqual(parsed[mismatch.field as keyof typeof parsed], valid.binding[mismatch.field as keyof typeof valid.binding]);
  }

  for (const capabilityCase of fixture.capabilityCases) {
    const result = queryMiniAppDebugCapabilities(capabilityCase.value);
    assert.equal(result.supported, capabilityCase.supported, capabilityCase.name);
    if (capabilityCase.reason) assert.equal(result.reason, capabilityCase.reason, capabilityCase.name);
  }

  const expired = fixture.expiredToken;
  assert.deepEqual(MiniAppDebugAccessResultSchema.parse(expired.ready), expired.ready);
  assert.ok(Date.parse(expired.ready.expiresAt) <= Date.parse(expired.now));
});
