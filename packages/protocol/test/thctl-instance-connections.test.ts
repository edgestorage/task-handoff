import assert from "node:assert/strict";
import test from "node:test";
import {
  THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
  THCTL_INSTANCE_CONNECTIONS_CONNECT_PATH,
  THCTL_INSTANCE_CONNECTIONS_DEFAULT_PATH,
  THCTL_INSTANCE_CONNECTIONS_WEBSOCKET_SUBPROTOCOL,
  ThctlInstanceConnectionDefaultResultSchema,
  ThctlInstanceConnectionDefaultSchema,
  ThctlInstanceConnectionConnectAuthorizeSchema,
  ThctlInstanceConnectionConnectResultSchema,
  ThctlInstanceConnectionDecisionResultSchema,
  ThctlInstanceConnectionDecisionSchema,
  ThctlInstanceConnectionRevokeResultSchema,
  ThctlInstanceConnectionRevokeSchema,
  ThctlInstanceConnectionSnapshotSchema,
  normalizeThctlInstanceConnectionSnapshot,
  normalizeThctlInstanceConnectionsCapabilities,
  thctlInstanceConnectionDecisionPath,
  thctlInstanceConnectionRevokePath,
  supportsThctlInstanceActiveConnect,
  supportsThctlInstanceDefaultSelection,
  supportsThctlInstanceConnections,
} from "../src/thctl-instance-connections.ts";
import {
  supportsThctlInstanceConnections as supportsInstanceThctlConnections,
} from "../src/control-plane.ts";
import {
  ControlPlaneInstanceDirectoryCapabilitiesSchema,
  supportsDirectoryThctlInstanceConnections,
} from "../src/control-plane-directory.ts";
import { eventTopic } from "../src/events.ts";
import {
  ThctlInstanceControlChangedSchema,
  ThctlInstanceControlHelloSchema,
  ThctlInstanceControlReadySchema,
  ThctlInstanceStreamControlFrameSchema,
  THCTL_INSTANCE_CLI_CONTROL_PLANE_ENV,
  THCTL_INSTANCE_CLI_CREDENTIAL_ENV,
  THCTL_INSTANCE_CLI_ENDPOINT_ENV,
  THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES,
  decodeThctlInstanceStreamDataFrame,
  encodeThctlInstanceStreamDataFrame,
  readThctlInstanceCliEnvironment,
  serializeThctlInstanceStreamTransportCapabilities,
} from "../src/internal/thctl-instance-cli.ts";

const streamTransport = {
  supported: true,
  protocolVersion: "2026-11-26",
  maxFrameBytes: 128 * 1024,
  maxStreams: 64,
};

const capability = {
  supported: true,
  protocolVersion: THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
  contractVersion: "2",
  providers: ["codex", "opencode"],
  authorizationScopes: ["instance"],
  defaultSelection: true,
  activeConnect: true,
  streamTransport,
};

test("capsule capability is additive and a missing, malformed, or future version closes only this domain", () => {
  assert.equal(normalizeThctlInstanceConnectionsCapabilities(capability).supported, true);
  assert.equal(supportsThctlInstanceConnections(capability), true);
  assert.equal(supportsThctlInstanceDefaultSelection(capability), true);
  assert.equal(supportsThctlInstanceDefaultSelection({ ...capability, defaultSelection: undefined }), false);
  assert.equal(supportsThctlInstanceActiveConnect(capability), true);
  assert.equal(supportsThctlInstanceActiveConnect({ ...capability, activeConnect: undefined }), false);
  assert.equal(supportsInstanceThctlConnections({ features: { thctlInstanceConnections: capability } }), true);
  assert.equal(supportsInstanceThctlConnections({ features: {} }), false);
  assert.deepEqual(normalizeThctlInstanceConnectionsCapabilities({
    ...capability,
    providers: ["future-provider", "codex"],
    authorizationScopes: ["instance", "future-scope"],
  }), { ...capability, providers: ["codex"] });
  for (const capabilities of [
    undefined,
    {},
    { supported: true },
    { supported: true, protocolVersion: "2026-11-25" },
    { supported: true, protocolVersion: THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION, providers: "codex" },
  ]) {
    assert.equal(normalizeThctlInstanceConnectionsCapabilities(capabilities).supported, false);
  }
  assert.equal(supportsThctlInstanceConnections(undefined), false);
  const withoutStreams = normalizeThctlInstanceConnectionsCapabilities({ ...capability, streamTransport: undefined });
  assert.equal(withoutStreams.supported, true);
  assert.equal(withoutStreams.streamTransport.supported, false);
});

test("directory projection carries the additive thctl capability without affecting other domains", () => {
  const parsed = ControlPlaneInstanceDirectoryCapabilitiesSchema.parse({
    thctlInstanceConnections: capability,
    browserTunnel: true,
  });
  assert.deepEqual(parsed.thctlInstanceConnections, capability);
  assert.equal(parsed.browserTunnel, true);
  assert.equal(supportsDirectoryThctlInstanceConnections(parsed), true);
  assert.equal(ControlPlaneInstanceDirectoryCapabilitiesSchema.parse({}).thctlInstanceConnections, undefined);
  assert.equal(supportsDirectoryThctlInstanceConnections({ thctlInstanceConnections: { supported: true } }), false);
});

test("instance connection changes use the instance event topic consumed by approval clients", () => {
  assert.equal(eventTopic("thctl.instance-connections.changed"), "instances");
});

test("snapshot is the authority and drops duplicate control-plane entries", () => {
  const snapshot = normalizeThctlInstanceConnectionSnapshot({
    protocolVersion: THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
    instanceId: "instance_one",
    generation: "generation_one",
    revision: 7,
    defaultControlPlaneId: "cp_b",
    defaultControlPlaneRevision: 4,
    pendingRequests: [{
      requestRef: "request_one",
      revision: 2,
      requesterSessionId: "session_one",
      scope: "instance",
      createdAt: "2026-11-26T01:00:00.000Z",
      expiresAt: "2026-11-26T01:05:00.000Z",
      futureField: "ignored",
    }],
    connections: [{
      controlPlaneId: "cp_b",
      displayName: "Bravo",
      scope: "instance",
      authorizationRevision: 2,
      grantedAt: "2026-11-26T00:00:00.000Z",
      connection: { state: "connected", generation: 1, connectedAt: "2026-11-26T00:00:01.000Z" },
    }, {
      controlPlaneId: "cp_a",
      displayName: "Alpha",
      scope: "instance",
      authorizationRevision: 1,
      grantedAt: "2026-11-26T00:00:00.000Z",
      connection: { state: "connecting", generation: 0 },
    }, {
      controlPlaneId: "cp_a",
      displayName: "Duplicate Alpha",
      scope: "instance",
      authorizationRevision: 3,
      grantedAt: "2026-11-26T00:00:00.000Z",
      connection: { state: "connected", generation: 1 },
    }],
    futureField: "ignored",
  });
  assert.ok(snapshot);
  assert.deepEqual(snapshot.connections.map((entry) => entry.controlPlaneId), ["cp_a", "cp_b"]);
  assert.equal(snapshot.defaultControlPlaneId, "cp_b");
  assert.equal(snapshot.defaultControlPlaneRevision, 4);
  assert.equal(snapshot.pendingRequests[0]?.requestRef, "request_one");
  assert.equal(ThctlInstanceConnectionSnapshotSchema.safeParse({ ...snapshot, revision: -1 }).success, false);
  const staleDefault = normalizeThctlInstanceConnectionSnapshot({
    ...snapshot,
    defaultControlPlaneId: "cp_missing",
  });
  assert.ok(staleDefault);
  assert.equal(staleDefault.defaultControlPlaneId, undefined);
});

test("decision and revoke guards carry the current generation and per-object revision", () => {
  assert.equal(THCTL_INSTANCE_CONNECTIONS_WEBSOCKET_SUBPROTOCOL, "task-handoff.thctl-instance.2026-11-26");
  assert.equal(thctlInstanceConnectionDecisionPath("request/one"), "/api/thctl-instance-connections/requests/request%2Fone/decision");
  assert.equal(thctlInstanceConnectionRevokePath("cp one"), "/api/thctl-instance-connections/connections/cp%20one");
  assert.equal(THCTL_INSTANCE_CONNECTIONS_DEFAULT_PATH, "/api/thctl-instance-connections/default");
  assert.equal(THCTL_INSTANCE_CONNECTIONS_CONNECT_PATH, "/api/thctl-instance-connections/connect");
  assert.deepEqual(ThctlInstanceConnectionDecisionSchema.parse({
    decision: "approve",
    expectedGeneration: "generation_one",
    expectedRequestRevision: 4,
  }), {
    decision: "approve",
    expectedGeneration: "generation_one",
    expectedRequestRevision: 4,
  });
  assert.equal(ThctlInstanceConnectionDecisionSchema.safeParse({
    decision: "approve",
    expectedRequestRevision: 4,
  }).success, false);
  assert.equal(ThctlInstanceConnectionDecisionResultSchema.parse({
    generation: "generation_one",
    requestRef: "request_one",
    decision: "deny",
    requestRevision: 5,
    snapshotRevision: 6,
    decidedAt: "2026-11-26T01:00:00.000Z",
  }).snapshotRevision, 6);
  assert.equal(ThctlInstanceConnectionRevokeSchema.safeParse({
    expectedGeneration: "generation_one",
    expectedAuthorizationRevision: 2,
  }).success, true);
  assert.equal(ThctlInstanceConnectionRevokeResultSchema.safeParse({
    generation: "generation_one",
    controlPlaneId: "cp_a",
    snapshotRevision: 7,
    revokedAt: "2026-11-26T01:00:00.000Z",
  }).success, true);
  assert.deepEqual(ThctlInstanceConnectionDefaultSchema.parse({
    expectedGeneration: "generation_one",
    expectedDefaultRevision: 3,
  }), {
    expectedGeneration: "generation_one",
    expectedDefaultRevision: 3,
  });
  assert.deepEqual(ThctlInstanceConnectionDefaultSchema.parse({
    expectedGeneration: "generation_one",
    expectedDefaultRevision: 3,
    controlPlaneId: "must_not_be_client_selected",
  }), {
    expectedGeneration: "generation_one",
    expectedDefaultRevision: 3,
  });
  assert.equal(ThctlInstanceConnectionDefaultResultSchema.safeParse({
    generation: "generation_one",
    controlPlaneId: "cp_a",
    defaultRevision: 4,
    snapshotRevision: 8,
    setAt: "2026-11-26T01:00:00.000Z",
  }).success, true);
  assert.deepEqual(ThctlInstanceConnectionConnectAuthorizeSchema.parse({
    expectedGeneration: "generation_one",
    displayName: "Alpha",
  }), {
    expectedGeneration: "generation_one",
    displayName: "Alpha",
  });
  assert.equal(ThctlInstanceConnectionConnectAuthorizeSchema.safeParse({
    expectedGeneration: "generation_one",
  }).success, false);
  assert.equal(ThctlInstanceConnectionConnectResultSchema.safeParse({
    generation: "generation_one",
    controlPlaneId: "cp_a",
    authorizationRevision: 2,
    snapshotRevision: 8,
    authorizedAt: "2026-11-26T01:00:00.000Z",
  }).success, true);
});

test("stream control frames are private, typed, and ignore fields outside their boundary", () => {
  assert.deepEqual(ThctlInstanceStreamControlFrameSchema.parse({
    type: "stream-open",
    streamId: 1,
    kind: "http",
    method: "GET",
    path: "/api/controlled-instances",
    headers: { accept: "application/json" },
  }), {
    type: "stream-open",
    streamId: 1,
    kind: "http",
    method: "GET",
    path: "/api/controlled-instances",
    headers: { accept: "application/json" },
  });
  assert.equal("callId" in ThctlInstanceStreamControlFrameSchema.parse({
    type: "stream-open",
    streamId: 1,
    kind: "http",
    method: "GET",
    path: "/api/controlled-instances",
    headers: {},
    callId: "must-not-cross-the-boundary",
  }), false);
  assert.equal(ThctlInstanceStreamControlFrameSchema.safeParse({
    type: "stream-open",
    streamId: 1,
    kind: "http",
    method: "GET",
    path: "//attacker.example/api/events",
    headers: {},
  }).success, false);
  assert.equal(ThctlInstanceStreamControlFrameSchema.safeParse({
    type: "stream-open",
    streamId: 1,
    kind: "http",
    method: "GET",
    path: "/api\\..\\events",
    headers: {},
  }).success, false);
  assert.equal(ThctlInstanceStreamControlFrameSchema.safeParse({
    type: "stream-opened",
    streamId: 1,
    kind: "http",
    status: 200,
    headers: { "content-type": "application/json" },
  }).success, true);
  assert.equal(ThctlInstanceStreamControlFrameSchema.safeParse({
    type: "stream-error",
    streamId: 1,
    error: { code: "CLI_PERMISSION_DENIED", message: "Denied.", details: { statusCode: 403 } },
  }).success, true);
  assert.equal(ThctlInstanceStreamControlFrameSchema.safeParse({ type: "stream-end", streamId: 0 }).success, false);
});

test("stream data frames preserve text, binary, fragmentation and empty payloads", () => {
  const binary = Uint8Array.from([0, 1, 2, 0x7b, 0xb2, 255]);
  const binaryFrame = encodeThctlInstanceStreamDataFrame({ streamId: 7, data: binary, binary: true });
  assert.deepEqual(Array.from(decodeThctlInstanceStreamDataFrame(binaryFrame).data), Array.from(binary));
  assert.equal(decodeThctlInstanceStreamDataFrame(binaryFrame).binary, true);

  const textFrame = encodeThctlInstanceStreamDataFrame({ streamId: 8, data: Buffer.from("hello"), binary: false, more: true });
  const text = decodeThctlInstanceStreamDataFrame(textFrame);
  assert.equal(Buffer.from(text.data).toString("utf8"), "hello");
  assert.equal(text.binary, false);
  assert.equal(text.more, true);

  assert.equal(decodeThctlInstanceStreamDataFrame(encodeThctlInstanceStreamDataFrame({ streamId: 9, data: new Uint8Array(), binary: false })).data.byteLength, 0);
  assert.throws(() => encodeThctlInstanceStreamDataFrame({ streamId: 0, data: new Uint8Array(), binary: false }), /invalid/);
  assert.throws(() => encodeThctlInstanceStreamDataFrame({ streamId: 1, data: new Uint8Array(THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES + 1), binary: false }), /invalid|large/i);
  const malformed = Uint8Array.from(binaryFrame);
  malformed[2] = 0x80;
  assert.throws(() => decodeThctlInstanceStreamDataFrame(malformed), /invalid/);
});

test("connection handshakes carry an additive stream transport capability", () => {
  const streamCapability = serializeThctlInstanceStreamTransportCapabilities();
  assert.deepEqual(streamCapability, streamTransport);
  assert.equal(ThctlInstanceControlHelloSchema.parse({
    type: "hello",
    protocolVersion: THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
    controlPlaneId: "cp_one",
    displayName: "Control Plane",
    streamTransport: streamCapability,
  }).streamTransport?.supported, true);
  assert.equal(ThctlInstanceControlReadySchema.parse({
    type: "ready",
    protocolVersion: THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
    instanceId: "instance_one",
    generation: "generation_one",
    revision: 1,
    streamTransport: streamCapability,
  }).streamTransport?.maxFrameBytes, 128 * 1024);
  assert.equal(ThctlInstanceControlHelloSchema.safeParse({
    type: "hello",
    protocolVersion: THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
    controlPlaneId: "cp_one",
    displayName: "Control Plane",
  }).success, true);
});

test("managed thctl environment selects one instance broker and optional control plane", () => {
  const credential = "c".repeat(43);
  assert.deepEqual(readThctlInstanceCliEnvironment({
    [THCTL_INSTANCE_CLI_ENDPOINT_ENV]: "http://127.0.0.1:43821",
    [THCTL_INSTANCE_CLI_CREDENTIAL_ENV]: credential,
    [THCTL_INSTANCE_CLI_CONTROL_PLANE_ENV]: "cp_one",
  }), {
    endpoint: "http://127.0.0.1:43821",
    credential,
    controlPlaneId: "cp_one",
  });
  assert.deepEqual(readThctlInstanceCliEnvironment({
    [THCTL_INSTANCE_CLI_ENDPOINT_ENV]: "http://localhost:43821/",
    [THCTL_INSTANCE_CLI_CREDENTIAL_ENV]: credential,
  }), {
    endpoint: "http://localhost:43821/",
    credential,
  });
  assert.equal(readThctlInstanceCliEnvironment({
    [THCTL_INSTANCE_CLI_ENDPOINT_ENV]: "http://127.0.0.1:43821",
  }), undefined);
  assert.equal(readThctlInstanceCliEnvironment({
    [THCTL_INSTANCE_CLI_ENDPOINT_ENV]: "http://control-plane.example.com",
    [THCTL_INSTANCE_CLI_CREDENTIAL_ENV]: credential,
  }), undefined);
});
