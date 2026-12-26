import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ControlPlaneAuth } from "../src/control-plane/auth/service.ts";
import { createControlPlaneUserRepository } from "../src/control-plane/auth/database/index.ts";
import type { ControlPlaneUserAuthorizationContext } from "../src/control-plane/auth/authorization.ts";
import { ThctlInstanceConnectionChannel } from "../src/control-plane/instances/thctl-instance-connection-channel.ts";
import { controlPlaneStorePaths } from "../src/control-plane/persistence/paths.ts";
import {
  decodeThctlInstanceStreamDataFrame,
  encodeThctlInstanceStreamDataFrame,
} from "@task-handoff/protocol/internal/thctl-instance-cli";

const timestamp = "2026-11-26T00:00:00.000Z";
const actor: ControlPlaneUserAuthorizationContext = {
  type: "user",
  userId: "user_one",
  identityId: "identity_one",
  roleIds: ["role_one"],
  permissionIds: ["instances:interactive"],
  nodeScope: { kind: "all" },
  instanceScope: { kind: "inherit-node-scope" },
  authorizationRevision: 1,
  requiresPasswordChange: false,
};

async function waitFor(predicate: () => boolean, message: string) {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "thctl-channel-"));
  const repository = await createControlPlaneUserRepository(controlPlaneStorePaths(root));
  await repository.users.put({
    id: actor.userId,
    displayName: "Approver",
    status: "active",
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await repository.identities.put({
    id: actor.identityId,
    userId: actor.userId,
    kind: "local-password",
    normalizedLoginName: "approver",
    passwordHash: "hash",
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  return {
    repository,
    async cleanup() {
      await repository.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function createChannel(
  repository: Awaited<ReturnType<typeof fixture>>["repository"],
  state: {
    authorizationMode: "valid" | "disabled";
    opens: any[];
    instanceMode?: "supported" | "unsupported" | "network-error";
    streamTransportMode?: "supported" | "missing";
    identityPresent?: boolean;
    resolveCloudApprover?: ConstructorParameters<typeof ThctlInstanceConnectionChannel>[0]["resolveCloudApprover"];
    permissions?: string[];
    audits?: unknown[];
    revokes?: string[];
    httpCalls?: Array<{ actor: ControlPlaneUserAuthorizationContext; request: { method: string; path: string } }>;
    asyncOpen?: boolean;
    messages?: Array<Record<string, unknown>>;
    executeWebSocket?: ConstructorParameters<typeof ThctlInstanceConnectionChannel>[0]["executeWebSocket"];
  },
) {
  const auth = {
    users: {
      async authorization() {
        if (state.authorizationMode === "disabled") {
          throw Object.assign(new Error("User is disabled."), {
            code: "CONTROL_PLANE_USER_DISABLED",
            statusCode: 403,
          });
        }
        return {
          userId: actor.userId,
          roleIds: actor.roleIds,
          permissionIds: state.permissions || actor.permissionIds,
          nodeScope: actor.nodeScope,
          instanceScope: actor.instanceScope,
          authorizationRevision: 1,
        };
      },
      store: {
        identities: state.identityPresent === false
          ? { async get() { return undefined; } }
          : repository.identities,
      },
    },
  } as unknown as ControlPlaneAuth;
  const service = {
    async requireControlledInstance(instanceId: string) {
      if (state.instanceMode === "network-error") {
        throw new Error("The node tunnel is temporarily unavailable.");
      }
      return {
        id: instanceId,
        nodeId: "node_one",
        capabilities: {
          features: {
            thctlInstanceConnections: {
              supported: state.instanceMode !== "unsupported",
              protocolVersion: "2026-11-26",
              providers: ["codex", "opencode"],
              authorizationScopes: ["instance"],
              ...(state.streamTransportMode === "missing" ? {} : {
                streamTransport: {
                  supported: true,
                  protocolVersion: "2026-11-26",
                  maxFrameBytes: 128 * 1024,
                  maxStreams: 64,
                },
              }),
            },
          },
        },
      };
    },
    proxyPrivateStore: { controlPlaneId: () => "control_plane_one" },
    getSettings: () => ({ publicBaseUrl: "https://control-plane.example.com" }),
    async thctlInstanceConnectionsWebSocket(_instanceId: string, socket: any) {
      if (state.asyncOpen) await Promise.resolve();
      state.opens.push(socket);
      socket.on("message", (raw: unknown) => state.messages?.push(JSON.parse(String(raw))));
    },
    async thctlInstanceConnectionsRequest(instanceId: string, path: string, init: { method?: string }) {
      if (init.method === "GET") {
        return {
          protocolVersion: "2026-11-26",
          instanceId,
          generation: "generation_one",
          revision: 1,
          pendingRequests: [],
          connections: [{
            controlPlaneId: "control_plane_one",
            displayName: "Control Plane",
            scope: "instance",
            authorizationRevision: 1,
            grantedAt: timestamp,
            connection: { state: "connected", generation: 1 },
          }],
        };
      }
      state.revokes?.push(path);
      return {
        generation: "generation_one",
        controlPlaneId: "control_plane_one",
        snapshotRevision: 2,
        revokedAt: timestamp,
      };
    },
  };
  const channel = new ThctlInstanceConnectionChannel({
    service: service as never,
    auth,
    approvalStore: repository.thctlInstanceApprovals,
    resolveCloudApprover: state.resolveCloudApprover,
    executeHttp: async (executingActor, request) => {
      state.httpCalls?.push({ actor: executingActor, request });
      return { status: 200, headers: {}, body: new Uint8Array() };
    },
    ...(state.executeWebSocket ? { executeWebSocket: state.executeWebSocket } : {}),
    audit: async (event) => state.audits?.push(event),
    connectTimeoutMs: 100,
  });
  return { channel, state };
}

function receive(socket: any, frame: Record<string, unknown>) {
  socket.onIncoming(JSON.stringify(frame));
}

function receiveBinary(socket: any, raw: Uint8Array) {
  socket.onIncoming(raw, true);
}

function openHttp(socket: any, streamId: number, input: { method?: string; path?: string; writeConfirmed?: boolean } = {}) {
  receive(socket, {
    type: "stream-open",
    streamId,
    kind: "http",
    method: input.method ?? "GET",
    path: input.path ?? "/api/controlled-instances",
    headers: {},
    ...(input.writeConfirmed === undefined ? {} : { writeConfirmed: input.writeConfirmed }),
  });
}

async function readySocket(channel: ThctlInstanceConnectionChannel, state: { opens: any[] }) {
  await waitFor(() => state.opens.length === 1, "approval did not open the private connection");
  const socket = state.opens[0];
  receive(socket, {
    type: "ready",
    protocolVersion: "2026-11-26",
    instanceId: "instance_one",
    generation: "generation_one",
    revision: 4,
  });
  return socket;
}

test("cloud thctl approvals persist the device source and cannot transfer to a different binding user", async (context) => {
  const current = await fixture();
  context.after(() => current.cleanup());
  const pin = await current.repository.cloudDeviceTrust.putPin({
    id: "pin_one", bindingId: "binding_one", accountId: "acct_two", ownerAccountId: "acct_one", accessMode: "shared",
    shareGrantId: "share_one", shareRevision: 1, cloudAccessRoleId: "role_viewer", devicePublicKey: "A".repeat(43),
    clientKind: "mobile", clientPlatform: "ios", reportedName: "Device", status: "active", approvedByActorType: "user",
    approvedByActorId: "user_admin", approvedAt: timestamp, lastSeenAt: timestamp, createdAt: timestamp, updatedAt: timestamp,
    revision: 1, authorizationRevision: 1,
  });
  const cloud = { ...actor, type: "cloud-account" as const, accountId: pin.accountId, ownerAccountId: pin.ownerAccountId,
    deviceTrustPinId: pin.id, deviceSessionId: "device_one", bindingId: pin.bindingId, bindingRevision: 1,
    accessMode: pin.accessMode, accessRoleId: pin.cloudAccessRoleId, shareGrantId: pin.shareGrantId, shareRevision: pin.shareRevision };
  const resolveCloudApprover = async (pinId: string, sessionId: string) => {
    assert.equal(pinId, pin.id);
    assert.equal(sessionId, cloud.deviceSessionId);
    return cloud;
  };
  const first = createChannel(current.repository, { authorizationMode: "valid", opens: [], resolveCloudApprover });
  await first.channel.activate("instance_one", cloud);
  await readySocket(first.channel, first.state);
  first.channel.close();
  const stored = await current.repository.thctlInstanceApprovals.get("instance_one");
  assert.equal(stored?.devicePinId, pin.id);
  assert.equal(stored?.identityId, undefined);
  const restored = createChannel(current.repository, { authorizationMode: "valid", opens: [], resolveCloudApprover, identityPresent: false });
  await restored.channel.init();
  await readySocket(restored.channel, restored.state);
  cloud.userId = "user_two";
  await restored.channel.revalidateUser(actor.userId);
  assert.equal(await current.repository.thctlInstanceApprovals.get("instance_one"), undefined);
  restored.channel.close();
});

test("managed thctl approvals survive restart and revocation remains durable", async () => {
  const current = await fixture();
  try {
    const firstState = { authorizationMode: "valid" as const, opens: [] as unknown[] };
    const { channel: first } = createChannel(current.repository, firstState);
    await first.activate("instance_one", actor);
    assert.deepEqual(await current.repository.thctlInstanceApprovals.get("instance_one"), {
      instanceId: "instance_one",
      userId: actor.userId,
      identityId: actor.identityId,
      approvedAt: (await current.repository.thctlInstanceApprovals.get("instance_one"))!.approvedAt,
      updatedAt: (await current.repository.thctlInstanceApprovals.get("instance_one"))!.updatedAt,
    });
    await waitFor(() => firstState.opens.length === 1, "approval did not open the private connection");
    first.close();

    const restoredState = { authorizationMode: "valid" as const, opens: [] as unknown[] };
    const { channel: restored } = createChannel(current.repository, restoredState);
    await restored.init();
    assert.equal(restored.approval("instance_one")?.identityId, actor.identityId);
    await waitFor(() => restoredState.opens.length === 1, "restored approval did not reconnect");

    await restored.revoke("instance_one");
    assert.equal(restored.approval("instance_one"), undefined);
    assert.equal(await current.repository.thctlInstanceApprovals.get("instance_one"), undefined);
    restored.close();

    const finalState = { authorizationMode: "valid" as const, opens: [] as unknown[] };
    const { channel: afterRestart } = createChannel(current.repository, finalState);
    await afterRestart.init();
    assert.equal(afterRestart.approval("instance_one"), undefined);
    assert.equal(finalState.opens.length, 0);
    afterRestart.close();
  } finally {
    await current.cleanup();
  }
});

test("managed thctl waits for the transport bridge before sending hello", async () => {
  const current = await fixture();
  try {
    const state = {
      authorizationMode: "valid" as const,
      opens: [] as unknown[],
      asyncOpen: true,
      messages: [] as Array<Record<string, unknown>>,
    };
    const { channel } = createChannel(current.repository, state);
    await channel.activate("instance_one", actor);
    await waitFor(() => state.messages.length > 0, "the channel did not send its hello frame");
    assert.equal(state.messages[0]?.type, "hello");
    assert.equal(state.messages[0]?.controlPlaneId, "control_plane_one");
    channel.close();
  } finally {
    await current.cleanup();
  }
});

test("managed thctl approval is removed when the approver loses authorization", async () => {
  const current = await fixture();
  try {
    await current.repository.thctlInstanceApprovals.put({
      instanceId: "instance_one",
      userId: actor.userId,
      identityId: actor.identityId,
      approvedAt: timestamp,
      updatedAt: timestamp,
    });
    const state = { authorizationMode: "valid" as "valid" | "disabled", opens: [] as unknown[] };
    const { channel } = createChannel(current.repository, state);
    await channel.init();
    await waitFor(() => state.opens.length === 1, "initial approval did not connect");

    state.authorizationMode = "disabled";
    await channel.revalidateUser(actor.userId);
    assert.equal(channel.approval("instance_one"), undefined);
    assert.equal(await current.repository.thctlInstanceApprovals.get("instance_one"), undefined);
    channel.close();
  } finally {
    await current.cleanup();
  }
});

test("temporary node failures retain approval and schedule recovery without revoking the instance authorization", async () => {
  const current = await fixture();
  try {
    await current.repository.thctlInstanceApprovals.put({
      instanceId: "instance_one",
      userId: actor.userId,
      identityId: actor.identityId,
      approvedAt: timestamp,
      updatedAt: timestamp,
    });
    const state = { authorizationMode: "valid" as const, opens: [] as any[], instanceMode: "network-error" as const, revokes: [] as string[] };
    const { channel } = createChannel(current.repository, state);
    await channel.init();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(channel.approval("instance_one")?.identityId, actor.identityId);
    assert.ok(await current.repository.thctlInstanceApprovals.get("instance_one"));
    assert.deepEqual(state.revokes, []);
    assert.equal(state.opens.length, 0);
    channel.close();
  } finally {
    await current.cleanup();
  }
});

test("activation failure does not persist a local approval when the instance cannot support the connection", async () => {
  const current = await fixture();
  try {
    const state = { authorizationMode: "valid" as const, opens: [] as any[], instanceMode: "unsupported" as const };
    const { channel } = createChannel(current.repository, state);
    await assert.rejects(
      channel.activate("instance_one", actor),
      (error: { code?: string }) => error.code === "THCTL_CONNECTION_UNSUPPORTED",
    );
    assert.equal(channel.approval("instance_one"), undefined);
    assert.equal(await current.repository.thctlInstanceApprovals.get("instance_one"), undefined);
    assert.equal(state.opens.length, 0);
    channel.close();
  } finally {
    await current.cleanup();
  }
});

test("activation rejects an instance that supports connections but not the stream transport", async () => {
  const current = await fixture();
  try {
    const state = {
      authorizationMode: "valid" as const,
      opens: [] as any[],
      streamTransportMode: "missing" as const,
    };
    const { channel } = createChannel(current.repository, state);
    await assert.rejects(
      channel.activate("instance_one", actor),
      (error: { code?: string }) => error.code === "THCTL_STREAM_UNSUPPORTED",
    );
    assert.equal(channel.approval("instance_one"), undefined);
    assert.equal(await current.repository.thctlInstanceApprovals.get("instance_one"), undefined);
    assert.equal(state.opens.length, 0);
    channel.close();
  } finally {
    await current.cleanup();
  }
});

test("a restored approval does not open a channel to an instance without stream transport", async () => {
  const current = await fixture();
  try {
    await current.repository.thctlInstanceApprovals.put({
      instanceId: "instance_one",
      userId: actor.userId,
      identityId: actor.identityId,
      approvedAt: timestamp,
      updatedAt: timestamp,
    });
    const state = {
      authorizationMode: "valid" as const,
      opens: [] as any[],
      streamTransportMode: "missing" as const,
    };
    const { channel } = createChannel(current.repository, state);
    await channel.init();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(state.opens.length, 0);
    assert.ok(channel.approval("instance_one"));
    channel.close();
  } finally {
    await current.cleanup();
  }
});

test("an inactive approving identity removes the approval and compensates the instance authorization", async () => {
  const current = await fixture();
  try {
    await current.repository.thctlInstanceApprovals.put({
      instanceId: "instance_one",
      userId: actor.userId,
      identityId: actor.identityId,
      approvedAt: timestamp,
      updatedAt: timestamp,
    });
    const state = { authorizationMode: "valid" as const, opens: [] as any[], identityPresent: false, revokes: [] as string[] };
    const { channel } = createChannel(current.repository, state);
    await channel.init();
    await waitFor(() => channel.approval("instance_one") === undefined, "inactive identity did not remove the approval");
    assert.equal(await current.repository.thctlInstanceApprovals.get("instance_one"), undefined);
    await waitFor(() => state.revokes.length === 1, "inactive identity did not revoke the instance authorization");
    assert.match(state.revokes[0]!, /\/connections\/control_plane_one$/);
    channel.close();
  } finally {
    await current.cleanup();
  }
});

test("an instance 1008 close removes local approval without revoking other authorization state", async () => {
  const current = await fixture();
  try {
    await current.repository.thctlInstanceApprovals.put({
      instanceId: "instance_one",
      userId: actor.userId,
      identityId: actor.identityId,
      approvedAt: timestamp,
      updatedAt: timestamp,
    });
    const state = { authorizationMode: "valid" as const, opens: [] as any[], revokes: [] as string[] };
    const { channel } = createChannel(current.repository, state);
    await channel.init();
    const socket = await readySocket(channel, state);
    socket.close(1008, "The instance no longer authorizes this Control Plane.");
    await waitFor(() => channel.approval("instance_one") === undefined, "authorization close did not remove the approval");
    assert.equal(await current.repository.thctlInstanceApprovals.get("instance_one"), undefined);
    assert.deepEqual(state.revokes, []);
    channel.close();
  } finally {
    await current.cleanup();
  }
});

test("managed thctl request audit records the approver, method, path and result", async () => {
  const current = await fixture();
  try {
    await current.repository.thctlInstanceApprovals.put({
      instanceId: "instance_one",
      userId: actor.userId,
      identityId: actor.identityId,
      approvedAt: timestamp,
      updatedAt: timestamp,
    });
    const state = { authorizationMode: "valid" as const, opens: [] as any[], audits: [] as any[] };
    const { channel } = createChannel(current.repository, state);
    await channel.init();
    const socket = await readySocket(channel, state);
    const sent: any[] = [];
    socket.on("message", (raw: string) => sent.push(JSON.parse(raw)));

    openHttp(socket, 11);
    receive(socket, { type: "stream-end", streamId: 11 });
    await waitFor(() => sent.some((frame) => frame.type === "stream-end" && frame.streamId === 11), "request was not forwarded");
    assert.deepEqual(state.audits[0], {
      instanceId: "instance_one",
      controlPlaneId: "control_plane_one",
      approverUserId: actor.userId,
      requestId: "11",
      streamId: 11,
      kind: "http",
      method: "GET",
      path: "/api/controlled-instances",
      ok: true,
      status: 200,
    });
    channel.close();
  } finally {
    await current.cleanup();
  }
});

test("managed thctl trigger proxy audit records the real user subject", async () => {
  const current = await fixture();
  try {
    await current.repository.thctlInstanceApprovals.put({
      instanceId: "instance_one",
      userId: actor.userId,
      identityId: actor.identityId,
      approvedAt: timestamp,
      updatedAt: timestamp,
    });
    const state = { authorizationMode: "valid" as const, opens: [] as any[], audits: [] as any[], httpCalls: [] as any[] };
    const { channel } = createChannel(current.repository, state);
    await channel.init();
    const socket = await readySocket(channel, state);
    const sent: any[] = [];
    socket.on("message", (raw: string) => sent.push(JSON.parse(raw)));

    openHttp(socket, 21, {
      method: "PATCH",
      path: "/api/controlled-instances/instance_one/ai-sessions/session_one/triggers/stg_one",
      writeConfirmed: true,
    });
    receive(socket, { type: "stream-end", streamId: 21 });
    await waitFor(() => sent.some((frame) => frame.type === "stream-end" && frame.streamId === 21), "trigger proxy request was not forwarded");

    assert.equal(state.httpCalls[0]?.actor.userId, actor.userId);
    assert.equal(state.httpCalls[0]?.request.path, "/api/controlled-instances/instance_one/ai-sessions/session_one/triggers/stg_one");
    assert.deepEqual(state.audits[0], {
      instanceId: "instance_one",
      controlPlaneId: "control_plane_one",
      approverUserId: actor.userId,
      requestId: "21",
      streamId: 21,
      kind: "http",
      method: "PATCH",
      path: "/api/controlled-instances/instance_one/ai-sessions/session_one/triggers/stg_one",
      ok: true,
      status: 200,
    });
    channel.close();
  } finally {
    await current.cleanup();
  }
});

test("each managed thctl HTTP hop rechecks write confirmation and current approver authorization", async () => {
  const current = await fixture();
  try {
    await current.repository.thctlInstanceApprovals.put({
      instanceId: "instance_one",
      userId: actor.userId,
      identityId: actor.identityId,
      approvedAt: timestamp,
      updatedAt: timestamp,
    });
    const state = {
      authorizationMode: "valid" as "valid" | "disabled",
      opens: [] as any[],
      httpCalls: [] as Array<{ actor: ControlPlaneUserAuthorizationContext; request: { method: string; path: string } }>,
    };
    const { channel } = createChannel(current.repository, state);
    await channel.init();
    const socket = await readySocket(channel, state);
    const sent: any[] = [];
    socket.on("message", (raw: string) => sent.push(JSON.parse(raw)));

    openHttp(socket, 12, { method: "POST" });
    await waitFor(() => sent.some((frame) => frame.type === "stream-error" && frame.streamId === 12), "unconfirmed write was not rejected");
    assert.equal(sent.find((frame) => frame.type === "stream-error" && frame.streamId === 12)?.error.code, "THCTL_INSTANCE_WRITE_CONFIRMATION_REQUIRED");
    assert.equal(state.httpCalls.length, 0);

    openHttp(socket, 13, { method: "POST", writeConfirmed: true });
    receive(socket, { type: "stream-end", streamId: 13 });
    await waitFor(() => sent.some((frame) => frame.type === "stream-end" && frame.streamId === 13), "authorized request was not forwarded");
    assert.equal(state.httpCalls.length, 1);
    assert.equal(state.httpCalls[0]?.actor.userId, actor.userId);

    state.authorizationMode = "disabled";
    openHttp(socket, 14);
    receive(socket, { type: "stream-end", streamId: 14 });
    await waitFor(() => sent.some((frame) => frame.type === "stream-error" && frame.streamId === 14), "disabled approver was not rejected");
    assert.equal(sent.find((frame) => frame.type === "stream-error" && frame.streamId === 14)?.error.code, "CONTROL_PLANE_USER_DISABLED");
    assert.equal(state.httpCalls.length, 1);
    channel.close();
  } finally {
    await current.cleanup();
  }
});

test("managed WebSockets carry complete messages on a separate proxy socket", async () => {
  const current = await fixture();
  const state = {
    authorizationMode: "valid" as const,
    opens: [] as any[],
    wsCall: undefined as { actor: ControlPlaneUserAuthorizationContext; path: string } | undefined,
    wsSocket: undefined as any,
    inbound: [] as unknown[],
    executeWebSocket: async (executingActor, request, socket) => {
      state.wsCall = { actor: executingActor, path: request.path };
      state.wsSocket = socket;
      await Promise.resolve();
      socket.on("message", (value) => state.inbound.push(value));
    },
  } satisfies {
    authorizationMode: "valid";
    opens: any[];
    wsCall: { actor: ControlPlaneUserAuthorizationContext; path: string } | undefined;
    wsSocket: any;
    inbound: unknown[];
    executeWebSocket: NonNullable<ConstructorParameters<typeof ThctlInstanceConnectionChannel>[0]["executeWebSocket"]>;
  };
  const { channel } = createChannel(current.repository, state);
  try {
    await current.repository.thctlInstanceApprovals.put({
      instanceId: "instance_one",
      userId: actor.userId,
      identityId: actor.identityId,
      approvedAt: timestamp,
      updatedAt: timestamp,
    });
    await channel.init();
    const control = await readySocket(channel, state);
    const controlData: unknown[] = [];
    control.on("message", (data: unknown, binary?: boolean) => { if (binary) controlData.push(data); });
    receive(control, { type: "stream-open", streamId: 21, kind: "websocket", attachmentId: "a".repeat(43), path: "/api/events", headers: {}, protocols: [] });
    await waitFor(() => state.opens.length === 2, "the proxy did not open an independent socket");
    assert.equal(state.wsCall, undefined);
    const peer = state.opens[1];
    const frames: unknown[] = [];
    peer.on("message", (data: unknown) => frames.push(data));
    peer.send("thctl-websocket-attached", { binary: false });
    peer.send(Buffer.from("subscribe"), { binary: false });
    await waitFor(() => state.inbound.length === 1, "early message was not delivered");
    assert.deepEqual(state.inbound, ["subscribe"]);
    assert.equal(state.wsCall?.actor.userId, actor.userId);
    assert.equal(state.wsCall?.path, "/api/events");
    const payload = Buffer.alloc(384 * 1024, 0xff);
    state.wsSocket.send(payload, { binary: true });
    assert.equal(frames.length, 1);
    assert.deepEqual(Buffer.from(frames[0] as Uint8Array), payload);
    assert.deepEqual(controlData, []);
    let closeCode: unknown;
    peer.on("close", (code: unknown) => { closeCode = code; });
    await channel.revoke("instance_one");
    assert.equal(peer.readyState, 3);
    assert.equal(closeCode, 1008);
  } finally {
    channel.close();
    await current.cleanup();
  }
});
