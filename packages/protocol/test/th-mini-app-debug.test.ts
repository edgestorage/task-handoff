import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  DesktopThMiniAppDebugCapabilitiesSchema,
  TH_MINI_APP_DEBUG_CONTROL_PLANE_HEADER,
  TH_MINI_APP_DEBUG_EXPECTED_CONTROL_PLANE_HEADER,
  TH_MINI_APP_DEBUG_MCP_TOOL,
  TH_MINI_APP_DEBUG_PROFILE,
  TH_MINI_APP_DEBUG_PROTOCOL_VERSION,
  TH_MINI_APP_DEBUG_REQUEST_TTL_MS,
  ThMiniAppDebugAccessInputSchema,
  ThMiniAppDebugAccessResultSchema,
  ThMiniAppDebugClaimInputSchema,
  ThMiniAppDebugClaimResultSchema,
  ThMiniAppDebugDenyResultSchema,
  ThMiniAppDebugCdpCommandSchema,
  ThMiniAppDebugCdpErrorSchema,
  ThMiniAppDebugCdpServerMessageSchema,
  ThMiniAppDebugHostClientMessageSchema,
  ThMiniAppDebugHostServerMessageSchema,
  ThMiniAppDebugInvocationTraceSchema,
  ThMiniAppDebugRequestBindingSchema,
  ThMiniAppDebugRequestBindingInputSchema,
  ThMiniAppDebugRequestSnapshotSchema,
  ThMiniAppDebugRequestSchema,
  ThMiniAppDebugSessionActivateInputSchema,
  ThMiniAppDebugSessionSchema,
  ThMiniAppDebugSessionBindingSchema,
  ThMiniAppDebugSessionBindingInputSchema,
  ThMiniAppDebugSessionReadySchema,
  ThMiniAppDebugHostRegistrationSchema,
  queryDesktopThMiniAppDebugCapabilities,
  queryThMiniAppDebugCapabilities,
} from "../src/th-mini-app-debug.ts";
import { ThMiniAppBridgeDebugInvokeResultSchema } from "../src/th-mini-app-internal.ts";

const digest = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

test("debug request approval window and Control Plane header are stable", () => {
  assert.equal(TH_MINI_APP_DEBUG_REQUEST_TTL_MS, 5 * 60_000);
  assert.equal(TH_MINI_APP_DEBUG_CONTROL_PLANE_HEADER, "x-task-handoff-control-plane-id");
  assert.equal(TH_MINI_APP_DEBUG_EXPECTED_CONTROL_PLANE_HEADER, "x-task-handoff-th-mini-app-debug-expected-control-plane-id");
  assert.deepEqual(ThMiniAppDebugDenyResultSchema.parse({
    requestRef: "debug_request_1",
    denied: true,
  }), {
    requestRef: "debug_request_1",
    denied: true,
  });
});

const binding = {
  instanceId: "instance_1",
  appId: "th_mini_app_1",
  revision: 3,
  frontendDigest: digest,
  backendDigest: digest,
  viewId: "th-mini-app-view-1",
  bridgeSessionId: "bridge_1",
  openingLeaseId: "lease_1",
  actorRef: "user_1",
};

test("TH Mini App debug session inputs ignore additions", () => {
  assert.equal(ThMiniAppDebugSessionBindingSchema.safeParse(binding).success, true);
  assert.equal(ThMiniAppDebugSessionBindingSchema.safeParse({ ...binding, revision: 0 }).success, false);
  assert.equal("webContentsId" in ThMiniAppDebugSessionBindingInputSchema.parse({ ...binding, webContentsId: 42 }), false);
  assert.deepEqual(ThMiniAppDebugSessionBindingSchema.parse({ ...binding, webContentsId: 42 }), binding);
  assert.equal("future" in ThMiniAppDebugRequestBindingInputSchema.parse({
    instanceId: binding.instanceId,
    appId: binding.appId,
    revision: binding.revision,
    frontendDigest: binding.frontendDigest,
    future: true,
  }), false);
});

test("TH Mini App debug access accepts exactly one request mode and ignores identity overrides", () => {
  assert.equal(ThMiniAppDebugAccessInputSchema.safeParse({ appId: "th_mini_app_1", expectedRevision: 2 }).success, true);
  assert.equal(ThMiniAppDebugAccessInputSchema.safeParse({ requestRef: "request_1" }).success, true);
  assert.equal(ThMiniAppDebugAccessInputSchema.safeParse({ appId: "th_mini_app_1" }).success, false);
  assert.equal(ThMiniAppDebugAccessInputSchema.safeParse({ requestRef: "request_1", appId: "th_mini_app_1", expectedRevision: 2 }).success, false);
  assert.equal("instanceId" in ThMiniAppDebugAccessInputSchema.parse({
    appId: "th_mini_app_1",
    expectedRevision: 2,
    instanceId: "instance_2",
  }), false);
});

test("TH Mini App debug ready result exposes one target and no host identity", () => {
  const ready = {
    status: "ready",
    requestRef: "request_1",
    debugSessionRef: "debug_1",
    targetRef: "target_1",
    appId: "th_mini_app_1",
    revision: 3,
    cdpWebSocketUrl: "wss://control-plane.example.com/th-mini-app-debug/target_1",
    token: "token_1",
    expiresAt: "2026-11-29T12:10:00.000Z",
    protocolVersion: TH_MINI_APP_DEBUG_PROTOCOL_VERSION,
    profile: TH_MINI_APP_DEBUG_PROFILE,
  };
  assert.deepEqual(ThMiniAppDebugAccessResultSchema.parse(ready), ready);
  assert.deepEqual(ThMiniAppDebugAccessResultSchema.parse({ ...ready, webContentsId: 42 }), ready);
  assert.equal(ThMiniAppDebugAccessResultSchema.safeParse({
    status: "pending",
    requestRef: "request_1",
    expiresAt: "2026-11-29T12:05:00.000Z",
    message: "Waiting for an Electron host.",
  }).success, true);
  assert.equal(ThMiniAppDebugAccessResultSchema.safeParse({
    status: "unsupported",
    code: "TH_MINI_APP_DEBUG_CLIENT_UNAVAILABLE",
    message: "Electron is required.",
  }).success, true);
});

test("TH Mini App debug capability fails closed and tolerates unknown fields", () => {
  assert.equal(queryThMiniAppDebugCapabilities(undefined).reason, "missing");
  assert.equal(queryThMiniAppDebugCapabilities({ supported: true }).reason, "malformed");
  assert.equal(queryThMiniAppDebugCapabilities({
    protocolVersion: "2026-11-28",
    supported: true,
    transports: ["cdp-websocket", "mcp"],
    profiles: [TH_MINI_APP_DEBUG_PROFILE],
    mcpTool: TH_MINI_APP_DEBUG_MCP_TOOL,
  }).reason, "protocol-mismatch");
  assert.equal(queryThMiniAppDebugCapabilities({
    protocolVersion: TH_MINI_APP_DEBUG_PROTOCOL_VERSION,
    supported: true,
    transports: ["cdp-websocket"],
    profiles: [TH_MINI_APP_DEBUG_PROFILE],
    mcpTool: TH_MINI_APP_DEBUG_MCP_TOOL,
    future: true,
  }).supported, true);
  assert.equal(queryThMiniAppDebugCapabilities({
    protocolVersion: TH_MINI_APP_DEBUG_PROTOCOL_VERSION,
    supported: true,
    transports: ["mcp"],
    profiles: [TH_MINI_APP_DEBUG_PROFILE],
  }).reason, "transport-missing");
});

test("desktop TH Mini App debug capability requires the complete Electron host contract", () => {
  const capability = {
    protocolVersion: TH_MINI_APP_DEBUG_PROTOCOL_VERSION,
    supported: true,
    webview: true,
    devtools: true,
    cdpWebSocket: true,
    mcpTool: TH_MINI_APP_DEBUG_MCP_TOOL,
    profile: TH_MINI_APP_DEBUG_PROFILE,
  };
  assert.equal(DesktopThMiniAppDebugCapabilitiesSchema.safeParse(capability).success, true);
  assert.equal(queryDesktopThMiniAppDebugCapabilities(capability).supported, true);
  assert.equal(queryDesktopThMiniAppDebugCapabilities({ ...capability, devtools: false }).reason, "transport-missing");
});

test("TH Mini App CDP envelopes bind commands and events to the same target", () => {
  assert.equal(ThMiniAppDebugCdpCommandSchema.safeParse({
    type: "command",
    id: 1,
    method: "Runtime.evaluate",
    params: { expression: "1 + 1" },
    debugSessionRef: "debug_1",
    targetRef: "target_1",
  }).success, true);
  assert.equal(ThMiniAppDebugCdpCommandSchema.safeParse({
    type: "command",
    id: 1,
    method: "Target.attachToTarget",
    debugSessionRef: "debug_1",
    targetRef: "target_2",
  }).success, true, "the CDP profile, not the generic envelope, enforces the method allowlist");
  assert.equal(ThMiniAppDebugCdpServerMessageSchema.safeParse({
    type: "event",
    sequence: 2,
    debugSessionRef: "debug_1",
    targetRef: "target_1",
    method: "Runtime.consoleAPICalled",
    params: { type: "log" },
  }).success, true);
});

test("TH Mini App debug claims are host-bound and return the same revision binding", () => {
  const requestBinding = {
    instanceId: "instance_1",
    appId: "th_mini_app_1",
    revision: 3,
    frontendDigest: digest,
    backendDigest: digest,
  };
  assert.equal(ThMiniAppDebugClaimInputSchema.safeParse({ requestRef: "request_1", hostRef: "host_1" }).success, true);
  assert.deepEqual(ThMiniAppDebugClaimInputSchema.parse({ requestRef: "request_1", hostRef: "host_1", actorRef: "other" }), { requestRef: "request_1", hostRef: "host_1" });
  assert.equal(ThMiniAppDebugClaimResultSchema.safeParse({
    requestRef: "request_1",
    debugSessionRef: "debug_1",
    binding: requestBinding,
    expiresAt: "2026-11-29T12:05:00.000Z",
  }).success, true);
  assert.deepEqual(ThMiniAppDebugClaimResultSchema.parse({
    requestRef: "request_1",
    debugSessionRef: "debug_1",
    binding: { ...requestBinding, openingLeaseId: "lease_1" },
    expiresAt: "2026-11-29T12:05:00.000Z",
  }).binding, requestBinding, "read models tolerate future fields while preserving the claimed revision binding");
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
  assert.deepEqual(ThMiniAppDebugSessionActivateInputSchema.parse(activate), activate);
  assert.deepEqual(ThMiniAppDebugSessionActivateInputSchema.parse({ ...activate, actorRef: "forged" }), activate);
});

test("shared TH Mini App debug fixtures cover both language boundaries", () => {
  const fixture = JSON.parse(readFileSync(
    new URL("../../../test/fixtures/th-mini-app-debug.json", import.meta.url),
    "utf8",
  ));
  assert.deepEqual(fixture.protocol, {
    version: TH_MINI_APP_DEBUG_PROTOCOL_VERSION,
    profile: TH_MINI_APP_DEBUG_PROFILE,
    mcpTool: TH_MINI_APP_DEBUG_MCP_TOOL,
  });
  const valid = fixture.valid;
  assert.deepEqual(ThMiniAppDebugRequestBindingSchema.parse(valid.requestBinding), valid.requestBinding);
  assert.deepEqual(ThMiniAppDebugSessionBindingSchema.parse(valid.binding), valid.binding);
  assert.deepEqual(ThMiniAppDebugSessionSchema.parse(valid.session), valid.session);
  assert.deepEqual(ThMiniAppDebugRequestSchema.parse(valid.request), valid.request);
  assert.deepEqual(ThMiniAppDebugRequestSchema.parse({
    ...valid.request,
    expectedControlPlaneId: "cpl_expected",
    futureField: true,
  }), { ...valid.request, expectedControlPlaneId: "cpl_expected" });
  assert.deepEqual(ThMiniAppDebugRequestSnapshotSchema.parse({
    instanceId: valid.request.binding.instanceId,
    requests: [valid.request],
  }), {
    instanceId: valid.request.binding.instanceId,
    requests: [valid.request],
  });
  assert.deepEqual(ThMiniAppDebugSessionActivateInputSchema.parse(valid.activateInput), valid.activateInput);
  assert.deepEqual(ThMiniAppDebugHostRegistrationSchema.parse(valid.hostRegistration), valid.hostRegistration);
  assert.deepEqual(ThMiniAppDebugSessionReadySchema.parse(valid.sessionReady), valid.sessionReady);
  for (const message of valid.hostClientMessages) {
    assert.deepEqual(ThMiniAppDebugHostClientMessageSchema.parse(message), message);
  }
  for (const message of valid.hostServerMessages) {
    assert.deepEqual(ThMiniAppDebugHostServerMessageSchema.parse(message), message);
  }
  assert.deepEqual(ThMiniAppDebugAccessResultSchema.parse(valid.ready), valid.ready);
  assert.deepEqual(ThMiniAppDebugAccessResultSchema.parse(valid.pending), valid.pending);
  assert.deepEqual(ThMiniAppDebugClaimInputSchema.parse(valid.claimInput), valid.claimInput);
  assert.deepEqual(ThMiniAppDebugClaimResultSchema.parse(valid.claimResult), valid.claimResult);
  assert.deepEqual(ThMiniAppDebugCdpCommandSchema.parse(valid.cdpCommand), valid.cdpCommand);
  assert.deepEqual(ThMiniAppDebugCdpServerMessageSchema.parse(valid.cdpEvent), valid.cdpEvent);
  assert.deepEqual(ThMiniAppDebugCdpErrorSchema.parse(valid.cdpError), valid.cdpError);
  assert.deepEqual(ThMiniAppDebugInvocationTraceSchema.parse(valid.traceStart), valid.traceStart);
  assert.deepEqual(ThMiniAppDebugInvocationTraceSchema.parse(valid.traceEnd), valid.traceEnd);
  assert.deepEqual(
    ThMiniAppBridgeDebugInvokeResultSchema.parse(valid.bridgeDebugInvokeResult),
    valid.bridgeDebugInvokeResult,
  );
  assert.equal(queryThMiniAppDebugCapabilities(valid.capabilities).supported, true);
  assert.equal(queryDesktopThMiniAppDebugCapabilities(valid.desktopCapabilities).supported, true);

  for (const mismatch of fixture.bindingMismatches) {
    const parsed = ThMiniAppDebugSessionBindingSchema.parse(mismatch.binding);
    assert.notEqual(parsed[mismatch.field as keyof typeof parsed], valid.binding[mismatch.field as keyof typeof valid.binding]);
  }

  for (const capabilityCase of fixture.capabilityCases) {
    const result = queryThMiniAppDebugCapabilities(capabilityCase.value);
    assert.equal(result.supported, capabilityCase.supported, capabilityCase.name);
    if (capabilityCase.reason) assert.equal(result.reason, capabilityCase.reason, capabilityCase.name);
  }

  const expired = fixture.expiredToken;
  assert.deepEqual(ThMiniAppDebugAccessResultSchema.parse(expired.ready), expired.ready);
  assert.ok(Date.parse(expired.ready.expiresAt) <= Date.parse(expired.now));
});
