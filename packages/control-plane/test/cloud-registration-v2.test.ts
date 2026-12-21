import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CONTROL_PLANE_REGISTRATION_CHALLENGE_CAPABILITY,
  CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION,
  CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION_V2,
  outboundConnectionRegistrationV2SigningInput,
} from "@task-handoff/cloud-contracts";
import { CloudCoordinatorConnector } from "../src/control-plane/cloud-connectivity/coordinator-runtime.ts";
import { ControlPlaneIdentityService } from "../src/control-plane/identity/service.ts";

class FakeControlSocket extends EventEmitter {
  static readonly OPEN = 1;
  readyState = FakeControlSocket.OPEN;
  readonly sent: any[] = [];
  readonly onOpen?: () => void;
  readonly onRegister: (socket: FakeControlSocket, message: any) => void;

  constructor(onRegister: (socket: FakeControlSocket, message: any) => void, onOpen?: () => void) {
    super();
    this.onRegister = onRegister;
    this.onOpen = onOpen;
    queueMicrotask(() => this.emit("open"));
  }

  send(raw: string) {
    const message = JSON.parse(raw);
    this.sent.push(message);
    if (message.type === "register") this.onRegister(this, message);
  }

  receive(value: unknown) { queueMicrotask(() => this.emit("message", Buffer.from(JSON.stringify(value)))); }
  terminate() { this.finish(); }
  close(code = 1000, reason = "") { this.finish(code, reason); }

  private finish(code = 1000, reason = "") {
    if (this.readyState === 3) return;
    this.readyState = 3;
    queueMicrotask(() => this.emit("close", code, Buffer.from(reason)));
  }
}

function identity(signed: { legacy?: unknown[]; v2?: unknown[] } = {}) {
  return {
    publicIdentity: () => ({
      controlPlaneId: "control_plane_test",
      publicKey: "p".repeat(43),
      fingerprint: `sha256:${"f".repeat(43)}`,
    }),
    signCloudOutboundRegistration(payload: unknown) {
      signed.legacy?.push(payload);
      return "legacy-signature";
    },
    signCloudOutboundRegistrationV2(payload: unknown) {
      signed.v2?.push(payload);
      return "v2-signature";
    },
  } as any;
}

function connectInput() {
  return {
    serviceOrigin: "https://cloud.example.test",
    processInstanceId: "process_test",
    scopes: { deviceAccess: true, nodeRelay: true },
    epoch: 1,
    credential: "credential",
    onEvent: () => undefined,
  };
}

test("a superseded Coordinator socket cannot clear a replacement or dispatch late events", async () => {
  const sockets: FakeControlSocket[] = [];
  const events: unknown[] = [];
  let disconnects = 0;
  const connector = new CloudCoordinatorConnector({ identity: identity(), onDisconnected: () => { disconnects++; },
    onRegistered() {}, onRequest: async () => ({}), webSocket: class extends FakeControlSocket {
      constructor() {
        super(current => current.receive({ type: "registered", controlPlaneId: "cp_one", reportedControlPlaneId: "control_plane_test",
          leaseExpiresAt: new Date(Date.now() + 60_000).toISOString() }));
        sockets.push(this);
      }
    } as any });
  const input = { ...connectInput(), onEvent: (event: unknown) => events.push(event) };
  await connector.connect(input);
  const current = await connector.connect({ ...input, epoch: 2 });
  sockets[0].receive({ type: "event", event: "stale" });
  sockets[0].terminate();
  sockets[1].receive({ type: "event", event: "current" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(disconnects, 0);
  assert.deepEqual(events, ["current"]);
  await current.close();
});

test("Control Plane identity produces a verifiable v2 registration signature", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-registration-v2-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const service = new ControlPlaneIdentityService(path.join(directory, "identity.json"), () => "control_plane_test");
  service.init();
  const identity = service.publicIdentity();
  const payload = {
    protocolVersion: CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION_V2,
    audience: "task-handoff:coordinator-control",
    challengeId: "registration_challenge_test",
    nonce: "n".repeat(32),
    connectionId: "connection_test",
    processInstanceId: "process_test",
    reportedControlPlaneId: identity.controlPlaneId,
    publicKey: identity.publicKey,
    publicKeyFingerprint: identity.fingerprint,
    epoch: 1,
    capabilities: ["request"],
  };
  const signature = service.signCloudOutboundRegistrationV2(payload);
  const publicKey = crypto.createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: identity.publicKey }, format: "jwk" });
  assert.equal(crypto.verify(null, Buffer.from(outboundConnectionRegistrationV2SigningInput(payload)), publicKey, Buffer.from(signature, "base64url")), true);
});

test("Control Plane answers a registration challenge with a signed v2 payload", async () => {
  const signed: { legacy?: unknown[]; v2?: unknown[] } = { legacy: [], v2: [] };
  let socket: FakeControlSocket | undefined;
  const challenge = {
    type: "connect-challenge",
    protocolVersion: CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION_V2,
    challengeId: "registration_challenge_test",
    nonce: "n".repeat(32),
    serverTime: "2030-01-01T00:00:00.000Z",
    expiresAt: "2030-01-01T00:01:00.000Z",
  };
  const connector = new CloudCoordinatorConnector({
    identity: identity(signed),
    onDisconnected: () => undefined,
    onRegistered: () => undefined,
    onRequest: async () => ({}),
    webSocket: class extends FakeControlSocket {
      constructor() {
        super((current, message) => {
          if (message.registration.protocolVersion === CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION) {
            current.receive(challenge);
            return;
          }
          current.receive({
            type: "registered",
            controlPlaneId: "control_plane_cloud",
            reportedControlPlaneId: message.registration.reportedControlPlaneId,
            leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
          });
        });
        socket = this;
      }
    } as any,
    registrationTimeoutMs: 500,
  });

  const connection = await connector.connect(connectInput());
  assert.ok(socket);
  const initial = socket.sent[0];
  assert.equal(initial.registration.protocolVersion, CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION);
  assert.ok(initial.registration.capabilities.includes(CONTROL_PLANE_REGISTRATION_CHALLENGE_CAPABILITY));
  assert.ok(initial.registration.issuedAt);
  assert.ok(initial.registration.expiresAt);

  const response = socket.sent[1];
  assert.equal(response.registration.protocolVersion, CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION_V2);
  assert.equal(response.registration.challengeId, challenge.challengeId);
  assert.equal(response.registration.nonce, challenge.nonce);
  assert.equal(response.registration.issuedAt, undefined);
  assert.equal(response.registration.expiresAt, undefined);
  assert.equal(response.registration.signature, "v2-signature");
  assert.equal(signed.v2?.length, 1);
  assert.doesNotThrow(() => outboundConnectionRegistrationV2SigningInput(signed.v2?.[0]));
  await connection.close("test-complete");
});

for (const scenario of [
  {
    name: "clock skew",
    rejection: {
      code: "CONTROL_PLANE_REGISTRATION_CLOCK_SKEW",
      retryable: true,
      details: { serverTime: "2030-01-01T00:00:00.000Z", clientIssuedAt: "2030-01-01T01:00:00.000Z", clockSkewMs: 3_600_000 },
    },
    expected: { code: "CLOUD_CLOCK_SKEW", retryable: true },
  },
  {
    name: "remote binding",
    rejection: {
      code: "CLOUD_REMOTE_BINDING_EXISTS",
      retryable: false,
      details: { serverTime: "2030-01-01T00:00:00.000Z", bindingStatus: "active" },
    },
    expected: { code: "CLOUD_REMOTE_BINDING_EXISTS", retryable: false },
  },
  {
    name: "missing local credential",
    rejection: {
      code: "CONTROL_PLANE_BINDING_CREDENTIAL_REQUIRED",
      retryable: false,
      details: { serverTime: "2030-01-01T00:00:00.000Z" },
    },
    expected: { code: "CLOUD_BINDING_CREDENTIAL_REQUIRED", retryable: false },
  },
] as const) {
  test(`structured registration rejection maps ${scenario.name}`, async () => {
    const connector = new CloudCoordinatorConnector({
      identity: identity(),
      onDisconnected: () => undefined,
      onRegistered: () => undefined,
      onRequest: async () => ({}),
      webSocket: class extends FakeControlSocket {
        constructor() {
          super((current) => {
            current.receive({ type: "register-rejected", message: "Control Plane registration was rejected.", ...scenario.rejection });
            current.close(1008, scenario.rejection.code === "CLOUD_REMOTE_BINDING_EXISTS" ? "BACKGROUND_CREDENTIAL_REQUIRED" : scenario.rejection.code);
          });
        }
      } as any,
      registrationTimeoutMs: 500,
    });

    await assert.rejects(connector.connect(connectInput()), (error: any) => {
      assert.equal(error.code, scenario.expected.code);
      assert.equal(error.statusCode, 409);
      assert.equal(error.retryable, scenario.expected.retryable);
      assert.deepEqual(error.details, scenario.rejection.details);
      return true;
    });
  });
}
