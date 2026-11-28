import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import {
  THCTL_INSTANCE_CLI_CREDENTIAL_ENV,
  THCTL_INSTANCE_CLI_ENDPOINT_ENV,
  THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES,
  THCTL_INSTANCE_STREAM_MAX_STREAMS,
  ThctlInstanceStreamControlFrameSchema,
  decodeThctlInstanceStreamDataFrame,
  encodeThctlInstanceStreamDataFrame,
  type ThctlInstanceControlFrame,
} from "@task-handoff/protocol/internal/thctl-instance-cli";
import {
  ThctlInstanceHttpBroker,
  type ThctlHttpBrokerConnection,
  type ThctlLocalWebSocket,
} from "../src/web/thctl-instance-http-broker.ts";
import type { ThctlConnectionChannelSocket } from "../src/web/thctl-instance-connection-service.ts";

type StreamControl = ReturnType<typeof ThctlInstanceStreamControlFrameSchema.parse>;

class FakeChannel extends EventEmitter implements ThctlConnectionChannelSocket {
  readyState = 1;
  readonly sent: Array<ThctlInstanceControlFrame | Uint8Array> = [];

  send(data: string | Uint8Array) {
    this.sent.push(typeof data === "string" ? JSON.parse(data) as ThctlInstanceControlFrame : data);
  }

  close() {
    this.readyState = 3;
    this.emit("close");
  }

  controls(): StreamControl[] {
    return this.sent.filter((entry): entry is StreamControl => typeof entry === "object" && !(entry instanceof Uint8Array));
  }

  dataFrames() {
    return this.sent
      .filter((entry): entry is Uint8Array => entry instanceof Uint8Array)
      .map((entry) => decodeThctlInstanceStreamDataFrame(entry));
  }
}

class FakeLocalWebSocket extends EventEmitter implements ThctlLocalWebSocket {
  readyState = 1;
  bufferedAmount = 0;
  readonly sent: Array<{ data: string | Uint8Array; binary: boolean }> = [];
  closed?: { code: number; reason: string };
  pauses = 0;
  resumes = 0;

  send(data: string | Uint8Array, options?: { binary?: boolean }, callback?: () => void) {
    this.sent.push({ data, binary: options?.binary ?? typeof data !== "string" });
    callback?.();
  }

  close(code = 1000, reason = "") {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.closed = { code, reason };
    this.emit("close", code, reason);
  }

  pause() {
    this.pauses += 1;
  }

  resume() {
    this.resumes += 1;
  }

  message(data: string | Uint8Array, binary = false) {
    this.emit("message", data, binary);
  }
}

function connection(channel: FakeChannel, controlPlaneId = "cp_a"): ThctlHttpBrokerConnection {
  return {
    controlPlaneId,
    displayName: controlPlaneId,
    authorizationRevision: 1,
    state: channel.readyState === 1 ? "connected" : "disconnected",
    socket: channel,
  };
}

function fixture(connections: ThctlHttpBrokerConnection[] = []) {
  const channel = new FakeChannel();
  const available = connections.length ? connections : [connection(channel)];
  const broker = new ThctlInstanceHttpBroker({
    connections: () => available,
    credential: "instance-secret",
    httpTimeoutMs: 2_000,
  });
  return { broker, channel };
}

const request = {
  method: "GET",
  path: "/api/controlled-instances",
  headers: { accept: "application/json" },
};

function respondHttp(
  broker: ThctlInstanceHttpBroker,
  streamId: number,
  options: { controlPlaneId?: string; status?: number; headers?: Record<string, string>; body?: Uint8Array } = {},
) {
  const controlPlaneId = options.controlPlaneId ?? "cp_a";
  broker.receiveControlFrame(controlPlaneId, {
    type: "stream-opened",
    streamId,
    kind: "http",
    status: options.status ?? 200,
    headers: options.headers ?? {},
  });
  const body = options.body ?? new Uint8Array();
  for (let offset = 0; offset < body.byteLength; offset += THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES) {
    const more = offset + THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES < body.byteLength;
    broker.receiveDataFrame(controlPlaneId, encodeThctlInstanceStreamDataFrame({
      streamId,
      data: body.subarray(offset, Math.min(body.byteLength, offset + THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES)),
      binary: true,
      more,
    }));
  }
  broker.receiveControlFrame(controlPlaneId, { type: "stream-end", streamId });
}

test("forwards HTTP as a logical stream with fragmented request and binary response bodies", async () => {
  const { broker, channel } = fixture();
  const requestBody = Buffer.concat([Buffer.from([0, 1, 2, 255]), Buffer.alloc(THCTL_INSTANCE_STREAM_MAX_FRAME_BYTES, 7)]);
  const pending = broker.forwardHttp("instance-secret", {
    ...request,
    method: "POST",
    headers: { accept: "application/json", authorization: "must-not-cross", "content-type": "application/octet-stream" },
    bodyBase64: requestBody.toString("base64"),
    writeConfirmed: true,
  });
  const open = channel.controls().find((frame) => frame.type === "stream-open");
  assert.deepEqual(open, {
    type: "stream-open",
    streamId: open?.streamId,
    kind: "http",
    method: "POST",
    path: "/api/controlled-instances",
    headers: { accept: "application/json", "content-type": "application/octet-stream" },
    writeConfirmed: true,
  });
  const fragments = channel.dataFrames();
  assert.equal(fragments.length, 2);
  assert.equal(fragments[0]?.more, true);
  assert.equal(fragments[1]?.more, false);
  assert.deepEqual(Buffer.concat(fragments.map((frame) => Buffer.from(frame.data))), requestBody);
  assert.equal(channel.controls().at(-1)?.type, "stream-end");

  const responseBody = Uint8Array.from([0, 255, 0x7b, 0xb2, 10]);
  respondHttp(broker, open!.streamId, {
    status: 202,
    headers: { "content-type": "application/octet-stream", "set-cookie": "private" },
    body: responseBody,
  });
  const response = await pending;
  assert.equal(response.status, 202);
  assert.deepEqual(response.headers, { "content-type": "application/octet-stream", "set-cookie": "private" });
  assert.deepEqual(Array.from(Buffer.from(response.bodyBase64, "base64")), Array.from(responseBody));
});

test("rejects an invalid instance credential without opening a stream", async () => {
  const { broker, channel } = fixture();
  await assert.rejects(broker.forwardHttp("wrong", request), (error: any) => {
    assert.equal(error.code, "THCTL_INSTANCE_CREDENTIAL_INVALID");
    assert.equal(error.statusCode, 403);
    return true;
  });
  assert.equal(channel.sent.length, 0);
});

test("requires explicit write confirmation for mutating HTTP and instance shell streams", async () => {
  const { broker, channel } = fixture();
  await assert.rejects(broker.forwardHttp("instance-secret", { ...request, method: "POST" }), (error: any) => {
    assert.equal(error.code, "THCTL_INSTANCE_WRITE_CONFIRMATION_REQUIRED");
    return true;
  });
  assert.throws(() => broker.openLocalWebSocket("instance-secret", new FakeLocalWebSocket(), {
    path: "/api/controlled-instances/instance_one/shell",
    protocols: ["task-handoff.instance-shell.2026-10-31"],
  }), /requires --yes/);
  assert.equal(channel.sent.length, 0);
});

test("selects the only connection and requires a target when several are connected", async () => {
  const single = fixture();
  const pending = single.broker.forwardHttp("instance-secret", request);
  const open = single.channel.controls().find((frame) => frame.type === "stream-open");
  respondHttp(single.broker, open!.streamId);
  assert.equal((await pending).status, 200);

  const two = fixture([connection(new FakeChannel(), "cp_a"), connection(new FakeChannel(), "cp_b")]);
  await assert.rejects(two.broker.forwardHttp("instance-secret", request), (error: any) => {
    assert.equal(error.code, "THCTL_CONNECTION_SELECTION_REQUIRED");
    assert.deepEqual(error.details.available.map((entry: any) => entry.controlPlaneId), ["cp_a", "cp_b"]);
    return true;
  });
});

test("uses an explicitly selected Control Plane and ignores responses from another one", async () => {
  const primary = new FakeChannel();
  const other = new FakeChannel();
  const broker = new ThctlInstanceHttpBroker({
    connections: () => [connection(primary, "cp_a"), connection(other, "cp_b")],
    credential: "instance-secret",
    httpTimeoutMs: 2_000,
  });
  const pending = broker.forwardHttp("instance-secret", { ...request, controlPlaneId: "cp_b" });
  const open = other.controls().find((frame) => frame.type === "stream-open");
  assert.ok(open);
  respondHttp(broker, open.streamId, { controlPlaneId: "cp_a", status: 500 });
  assert.equal(primary.sent.length, 0);
  assert.equal(other.controls().at(-1)?.type, "stream-end");
  respondHttp(broker, open.streamId, { controlPlaneId: "cp_b", status: 204 });
  assert.equal((await pending).status, 204);
});

test("uses the instance default Control Plane unless an explicit target overrides it", async () => {
  const primary = new FakeChannel();
  const secondary = new FakeChannel();
  const broker = new ThctlInstanceHttpBroker({
    connections: () => [connection(primary, "cp_a"), connection(secondary, "cp_b")],
    defaultControlPlaneId: () => "cp_b",
    credential: "instance-secret",
    httpTimeoutMs: 2_000,
  });

  const defaultPending = broker.forwardHttp("instance-secret", request);
  const defaultOpen = secondary.controls().find((frame) => frame.type === "stream-open");
  assert.ok(defaultOpen);
  assert.equal(primary.sent.length, 0, "the non-default Control Plane is not used");
  respondHttp(broker, defaultOpen.streamId, { controlPlaneId: "cp_b", status: 204 });
  assert.equal((await defaultPending).status, 204);

  const explicitPending = broker.forwardHttp("instance-secret", { ...request, controlPlaneId: "cp_a" });
  const explicitOpen = primary.controls().find((frame) => frame.type === "stream-open");
  assert.ok(explicitOpen);
  respondHttp(broker, explicitOpen.streamId, { controlPlaneId: "cp_a", status: 206 });
  assert.equal((await explicitPending).status, 206);
});

test("a disconnected default Control Plane fails instead of falling back to another connection", async () => {
  const secondary = new FakeChannel();
  const tertiary = new FakeChannel();
  const broker = new ThctlInstanceHttpBroker({
    connections: () => [connection(secondary, "cp_b"), connection(tertiary, "cp_c")],
    defaultControlPlaneId: () => "cp_a",
    credential: "instance-secret",
    httpTimeoutMs: 2_000,
  });

  await assert.rejects(broker.forwardHttp("instance-secret", request), (error: any) => {
    assert.equal(error.code, "THCTL_CONNECTION_DEFAULT_UNAVAILABLE");
    assert.equal(error.details.controlPlaneId, "cp_a");
    assert.deepEqual(error.details.available.map((entry: any) => entry.controlPlaneId), ["cp_b", "cp_c"]);
    return true;
  });
  assert.equal(secondary.sent.length, 0);
  assert.equal(tertiary.sent.length, 0);
});

test("concurrent streams are independent and cancellations close only their own stream", async () => {
  const { broker, channel } = fixture();
  const first = broker.forwardHttp("instance-secret", request);
  const second = broker.forwardHttp("instance-secret", request);
  const opens = channel.controls().filter((frame) => frame.type === "stream-open");
  assert.equal(opens.length, 2);
  assert.notEqual(opens[0]?.streamId, opens[1]?.streamId);
  broker.receiveControlFrame("cp_a", { type: "stream-cancel", streamId: opens[0]!.streamId, reason: "Cancelled one request." });
  await assert.rejects(first, (error: any) => {
    assert.equal(error.code, "THCTL_INSTANCE_STREAM_CANCELLED");
    return true;
  });
  respondHttp(broker, opens[1]!.streamId, { status: 200 });
  assert.equal((await second).status, 200);
});

test("a disconnect rejects pending work once and never replays it", async () => {
  const channel = new FakeChannel();
  const broker = new ThctlInstanceHttpBroker({
    connections: () => [connection(channel)],
    credential: "instance-secret",
    httpTimeoutMs: 2_000,
  });
  const pending = broker.forwardHttp("instance-secret", request);
  assert.equal(channel.controls()[0]?.type, "stream-open");
  broker.channelClosed("cp_a");
  await assert.rejects(pending, (error: any) => {
    assert.equal(error.code, "THCTL_CONNECTION_DISCONNECTED");
    return true;
  });
  assert.equal(channel.controls().length, 2);
});

test("attaches WebSocket data once, on the selected Control Plane channel only", async () => {
  const { broker, channel } = fixture();
  const socket = new FakeLocalWebSocket();
  const peer = new FakeLocalWebSocket();
  broker.openLocalWebSocket("instance-secret", socket, { path: "/api/events", protocols: [] });
  const open = channel.controls().find((frame) => frame.type === "stream-open" && frame.kind === "websocket");
  assert.ok(open?.kind === "websocket");
  socket.message("subscribe");
  assert.equal(channel.dataFrames().length, 0);
  assert.equal(broker.attachWebSocket("cp_other", open.attachmentId, peer), false);
  assert.equal(broker.attachWebSocket("cp_a", open.attachmentId, peer), true);
  assert.equal(broker.attachWebSocket("cp_a", open.attachmentId, new FakeLocalWebSocket()), false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(peer.sent.map((frame) => frame.data), ["thctl-websocket-attached", "subscribe"]);
  const data = Buffer.alloc(192 * 1024, 0xff);
  peer.message(data, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(socket.sent, [{ data, binary: true }]);
  assert.equal(channel.dataFrames().length, 0);
  broker.channelClosed("cp_a");
  assert.equal(socket.closed?.code, 1011);
  assert.equal(peer.closed?.code, 1011);
});

test("enforces the maximum number of concurrent logical streams", () => {
  const { broker } = fixture();
  for (let index = 0; index < THCTL_INSTANCE_STREAM_MAX_STREAMS; index += 1) {
    broker.openLocalWebSocket("instance-secret", new FakeLocalWebSocket(), { path: "/api/events", protocols: [] });
  }
  assert.throws(
    () => broker.openLocalWebSocket("instance-secret", new FakeLocalWebSocket(), { path: "/api/events", protocols: [] }),
    /Too many managed thctl streams/,
  );
});

test("environment exposes the instance broker endpoint and credential", () => {
  const { broker } = fixture();
  assert.deepEqual(broker.environment("http://127.0.0.1:4321"), {
    [THCTL_INSTANCE_CLI_ENDPOINT_ENV]: "http://127.0.0.1:4321",
    [THCTL_INSTANCE_CLI_CREDENTIAL_ENV]: "instance-secret",
  });
});
