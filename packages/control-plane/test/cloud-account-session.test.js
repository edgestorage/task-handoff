import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { RELAY_SESSION_PROTOCOL_VERSION, RELAY_SESSION_RESUME_CAPABILITY, RelaySessionAudience } from "@task-handoff/cloud-contracts";
import { CloudAccountSessionService } from "../src/control-plane/cloud-connectivity/account-session.ts";
import { CloudConnectivityBackgroundRuntime } from "../src/control-plane/cloud-connectivity/coordinator-runtime.ts";
import { CloudEndpointResolver } from "../../../shared/cloud-discovery.cjs";

const ISO = (ms) => new Date(ms).toISOString();
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "cloud-account-"));

test("an account session belongs to one service origin and a mismatch discards it", () => {
  const dir = tempDir();
  const statePath = path.join(dir, "cloud-account-session.json");
  const now = Date.parse("2026-08-10T00:00:00Z");
  const staging = new CloudAccountSessionService({ statePath, serviceOrigin: "https://staging.cloud.example.test", clock: () => now });
  staging.init();
  assert.equal(staging.snapshot().signedIn, false);
  assert.equal(staging.snapshot().pendingRequest, undefined);

  const production = new CloudAccountSessionService({ statePath, serviceOrigin: "https://cloud.thandoff.com", clock: () => now });
  production.init();
  assert.equal(production.snapshot().signedIn, false);
  assert.equal(fs.statSync(statePath).mode & 0o777, 0o600);
});

test("a pending request expires and never leaks into a signed-in snapshot", () => {
  const dir = tempDir();
  let now = Date.parse("2026-08-10T00:00:00Z");
  const service = new CloudAccountSessionService({ statePath: path.join(dir, "session.json"), serviceOrigin: "https://cloud.example.test", clock: () => now });
  service.init();
  service.beginRequest({ requestId: "request_a", authorizationUrl: "https://cloud.example.test/authorize/control-plane?request=request_a", scope: "account:sign-in", expiresAt: ISO(now + 60_000) });
  assert.equal(service.hasPendingRequest(), true);
  assert.equal(service.pendingRequest().scope, "account:sign-in");

  now += 120_000;
  const reopened = new CloudAccountSessionService({ statePath: path.join(dir, "session.json"), serviceOrigin: "https://cloud.example.test", clock: () => now });
  reopened.init();
  assert.equal(reopened.hasPendingRequest(), false);
  assert.deepEqual(reopened.snapshot(), { signedIn: false, accountId: undefined, email: undefined, sessionExpiresAt: undefined, pendingRequest: undefined });
});

test("restart discards requests tied to a lost challenge but preserves account credentials and plain login", () => {
  const dir = tempDir();
  const serviceOrigin = "https://cloud.example.test";
  const open = () => {
    const session = new CloudAccountSessionService({ statePath: path.join(dir, "session.json"), serviceOrigin });
    session.init();
    return session;
  };
  const session = open();
  const request = { requestId: "request_a", authorizationUrl: `${serviceOrigin}/authorize`, expiresAt: ISO(Date.now() + 60_000) };
  session.beginRequest({ ...request, scope: "control-plane:sign-in-and-bind" });
  assert.equal(open().hasPendingRequest(), false);
  session.beginRequest({ ...request, scope: "account:sign-in" });
  assert.equal(open().pendingRequest().requestId, request.requestId);
  session.complete({ requestId: request.requestId, accountId: "account_a", deviceSessionId: "session_a", refreshCredential: "a".repeat(40) });
  session.beginRequest({ ...request, scope: "control-plane:bind" });
  const restored = open();
  assert.equal(restored.hasPendingRequest(), false);
  assert.equal(restored.snapshot().accountId, "account_a");
});

test("a binding request while signed in keeps the session and resolves back to signed-in", () => {
  const dir = tempDir();
  const now = Date.parse("2026-08-10T00:00:00Z");
  const service = new CloudAccountSessionService({ statePath: path.join(dir, "session.json"), serviceOrigin: "https://cloud.example.test", clock: () => now });
  service.init();
  service.complete({ accountId: "account_a", email: "owner@example.test", deviceSessionId: "session_a", refreshCredential: "a".repeat(40) });
  assert.equal(service.snapshot().signedIn, true);

  service.beginRequest({ requestId: "bind_a", authorizationUrl: "https://cloud.example.test/authorize/control-plane?request=bind_a", scope: "control-plane:bind", expiresAt: ISO(now + 60_000) });
  const pending = service.snapshot();
  assert.equal(pending.signedIn, true);
  assert.equal(pending.pendingRequest.scope, "control-plane:bind");
  assert.equal(service.refreshCredential(), "a".repeat(40));

  service.resolveRequest({ requestId: "bind_a", status: "delivered" });
  const resolved = service.snapshot();
  assert.equal(resolved.signedIn, true);
  assert.equal(resolved.accountId, "account_a");
  assert.equal(resolved.pendingRequest, undefined);
});

test("Cloud binding ownership follows the delivered account link", () => {
  const dir = tempDir();
  const statePath = path.join(dir, "session.json");
  const now = Date.parse("2026-08-10T00:00:00Z");
  const service = new CloudAccountSessionService({ statePath, serviceOrigin: "https://cloud.example.test", clock: () => now });
  service.init();
  service.beginRequest({
    requestId: "bind_owner",
    authorizationUrl: "https://cloud.example.test/authorize/control-plane?request=bind_owner",
    scope: "control-plane:bind",
    expiresAt: ISO(now + 60_000),
    ownerUserId: "user_owner",
  });
  service.complete({ requestId: "bind_owner", accountId: "account_a", email: "owner@example.test", deviceSessionId: "session_a", refreshCredential: "a".repeat(40) });

  assert.equal(service.boundOwnerUserId("account_a"), "user_owner");
  assert.equal(service.boundOwnerUserId("account_other"), undefined);

  const reopened = new CloudAccountSessionService({ statePath, serviceOrigin: "https://cloud.example.test", clock: () => now });
  reopened.init();
  assert.equal(reopened.boundOwnerUserId("account_a"), "user_owner");

  reopened.signOut();
  assert.equal(reopened.boundOwnerUserId("account_a"), undefined);
  assert.deepEqual(reopened.bindingOwner(), { accountId: "account_a", ownerUserId: "user_owner" });

  const afterSignOut = new CloudAccountSessionService({ statePath, serviceOrigin: "https://cloud.example.test", clock: () => now });
  afterSignOut.init();
  assert.deepEqual(afterSignOut.bindingOwner(), { accountId: "account_a", ownerUserId: "user_owner" });
});

test("Cloud binding ownership transfers only through a newly delivered binding request", () => {
  const dir = tempDir();
  const now = Date.parse("2026-08-10T00:00:00Z");
  const service = new CloudAccountSessionService({ statePath: path.join(dir, "session.json"), serviceOrigin: "https://cloud.example.test", clock: () => now });
  service.init();
  service.beginRequest({
    requestId: "bind_a",
    authorizationUrl: "https://cloud.example.test/authorize/control-plane?request=bind_a",
    scope: "control-plane:bind",
    expiresAt: ISO(now + 60_000),
    ownerUserId: "user_admin_a",
  });
  service.complete({ requestId: "bind_a", accountId: "account_a", deviceSessionId: "session_a", refreshCredential: "a".repeat(40) });

  service.complete({ accountId: "account_a", deviceSessionId: "session_a", refreshCredential: "b".repeat(40) });
  assert.deepEqual(service.bindingOwner(), { accountId: "account_a", ownerUserId: "user_admin_a" });

  // The explicit unbind is owned by the binding state machine. Once unbound,
  // administrator B's newly delivered request becomes the transfer point.
  service.signOut();
  service.beginRequest({
    requestId: "bind_b",
    authorizationUrl: "https://cloud.example.test/authorize/control-plane?request=bind_b",
    scope: "control-plane:bind",
    expiresAt: ISO(now + 60_000),
    ownerUserId: "user_admin_b",
  });
  assert.deepEqual(service.bindingOwner(), { accountId: "account_a", ownerUserId: "user_admin_a" });
  service.complete({ requestId: "bind_b", accountId: "account_a", deviceSessionId: "session_b", refreshCredential: "b".repeat(40) });
  assert.deepEqual(service.bindingOwner(), { accountId: "account_a", ownerUserId: "user_admin_b" });
});

test("Cloud binding ownership never transfers to a different Cloud account", () => {
  const dir = tempDir();
  const now = Date.parse("2026-08-10T00:00:00Z");
  const service = new CloudAccountSessionService({ statePath: path.join(dir, "session.json"), serviceOrigin: "https://cloud.example.test", clock: () => now });
  service.init();
  service.beginRequest({
    requestId: "bind_owner",
    authorizationUrl: "https://cloud.example.test/authorize/control-plane?request=bind_owner",
    scope: "control-plane:bind",
    expiresAt: ISO(now + 60_000),
    ownerUserId: "user_owner",
  });
  service.complete({ requestId: "bind_owner", accountId: "account_a", deviceSessionId: "session_a", refreshCredential: "a".repeat(40) });

  service.complete({ accountId: "account_b", deviceSessionId: "session_b", refreshCredential: "b".repeat(40) });
  assert.equal(service.boundOwnerUserId("account_a"), undefined);
  assert.equal(service.boundOwnerUserId("account_b"), undefined);
});

test("a delivery-failed request clears pending and exposes a retryable failure", () => {
  const dir = tempDir();
  const now = Date.parse("2026-08-10T00:00:00Z");
  const service = new CloudAccountSessionService({ statePath: path.join(dir, "session.json"), serviceOrigin: "https://cloud.example.test", clock: () => now });
  service.init();
  service.beginRequest({ requestId: "request_a", authorizationUrl: "https://cloud.example.test/authorize/control-plane?request=request_a", scope: "account:sign-in", expiresAt: ISO(now + 60_000) });

  const failed = service.resolveRequest({ requestId: "request_a", status: "delivery-failed", errorCode: "CONTROL_PLANE_DELIVERY_FAILED" });
  assert.equal(failed.pendingRequest, undefined);
  assert.deepEqual(failed.requestFailure, { requestId: "request_a", scope: "account:sign-in", code: "CONTROL_PLANE_DELIVERY_FAILED" });
  assert.equal(service.hasPendingRequest(), false);

  service.beginRequest({ requestId: "request_b", authorizationUrl: "https://cloud.example.test/authorize/control-plane?request=request_b", scope: "account:sign-in", expiresAt: ISO(now + 60_000) });
  assert.equal(service.snapshot().requestFailure, undefined);
});

function runtimeHarness({ fetchImpl, accountRenewalIntervalMs, bindingId, bindingStatus, pendingRequest, requestHandler, pendingRevocation = false, rejectCredentialRegistration = false, roleCatalog, catalogRevision = 1, runtimeOptions = {} } = {}) {
  const dir = tempDir();
  const accountSession = new CloudAccountSessionService({ statePath: path.join(dir, "session.json"), serviceOrigin: "https://cloud.example.test" });
  accountSession.init();
  if (pendingRequest) accountSession.beginRequest(pendingRequest);
  const sockets = [];
  const fetchCalls = [];
  class FakeSocket {
    static OPEN = 1;
    readyState = FakeSocket.OPEN;
    listeners = new Map();
    constructor(url) { this.url = url; sockets.push(this); queueMicrotask(() => this.emit("open")); }
    on(event, listener) { this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]); }
    send(data) {
      const message = JSON.parse(data);
      this.sent = [...(this.sent ?? []), message];
      if (message.type === "register" && rejectCredentialRegistration && message.backgroundCredential) queueMicrotask(() => this.close(1008, "BACKGROUND_CREDENTIAL_INVALID"));
      else if (message.type === "register") queueMicrotask(() => this.emit("message", { toString: () => JSON.stringify({ type: "registered", controlPlaneId: "control_plane_test", reportedControlPlaneId: "control_plane_test", leaseExpiresAt: new Date(Date.now() + 60_000).toISOString() }) }));
      else if (message.type === "request" && requestHandler) requestHandler(message, this);
    }
    close(code, reason) { this.readyState = 3; queueMicrotask(() => this.emit("close", code, reason)); }
    emit(event, ...args) { for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...args); }
    receive(value) { this.emit("message", { toString: () => JSON.stringify(value) }); }
    respond(requestId, data) { this.receive({ type: "response", requestId, data }); }
  }
  const identity = { publicIdentity: () => ({ controlPlaneId: "control_plane_test", publicKey: "key", fingerprint: "sha256:fingerprint" }), signCloudOutboundRegistration: () => "signature" };
  let status = bindingStatus ?? (pendingRevocation ? "pending-revocation" : bindingId ? "active" : "unbound");
  let currentBindingId = bindingId;
  let currentCatalogRevision = catalogRevision;
  let catalogPublication;
  const state = {
    snapshot: () => ({
      status,
      scopes: status === "pending-revocation" ? { deviceAccess: false, nodeRelay: false } : { deviceAccess: true, nodeRelay: Boolean(currentBindingId) },
      remoteAccessEnabled: status !== "pending-revocation",
      serviceOrigin: "https://cloud.example.test",
      identity: identity.publicIdentity(),
      ...(currentBindingId ? { accountId: "account_a", bindingId: currentBindingId, bindingRevision: 1 } : {}),
      catalogRevision: currentCatalogRevision,
      ...(catalogPublication ? { catalogPublication } : {}),
    }),
    backgroundCredential: () => status === "active" && currentBindingId ? "c".repeat(43) : undefined,
    revocationCredential: () => status === "pending-revocation" && currentBindingId ? "c".repeat(43) : undefined,
    confirmRevocation: () => { status = "unbound"; currentBindingId = undefined; return state.snapshot(); },
    nextConnectionEpoch: () => 1,
    activate: () => ({ status: "active" }), consumeChallenge: () => ({ challengeId: "challenge_a" }),
    cancelClaimRequest: () => { if (status === "pending-claim") status = "unbound"; },
    setCloudControlPlaneId: (cloudControlPlaneId) => { state.cloudControlPlaneId = cloudControlPlaneId; },
    catalogRevision: () => currentCatalogRevision,
    markCatalogChanged: () => {
      currentCatalogRevision += 1;
      catalogPublication = { status: "pending", revision: currentCatalogRevision };
      return currentCatalogRevision;
    },
    recordCatalogPublication: (input) => {
      catalogPublication = input.errorCode
        ? { status: "failed", revision: input.revision, errorCode: input.errorCode }
        : { status: "published", revision: input.revision, publishedAt: input.publishedAt };
      if (!input.errorCode) currentCatalogRevision = Math.max(currentCatalogRevision, input.revision);
    },
  };
  const runtime = new CloudConnectivityBackgroundRuntime({
    state, accountSession, identity, webSocket: FakeSocket, accountRenewalIntervalMs,
    roleCatalog,
    cloudRelaySessionsPath: path.join(dir, "cloud-relay-sessions.json"),
    relayConnector: { async connect() { throw new Error("unexpected relay connection"); }, async resume() { throw new Error("unexpected relay resume"); } },
    fetch: async (url, init) => { fetchCalls.push({ url, body: JSON.parse(init.body) }); return fetchImpl ? fetchImpl(url, init) : { ok: false, status: 500 }; },
    ...runtimeOptions,
  });
  runtime.start();
  return { runtime, accountSession, sockets, fetchCalls, state };
}

async function waitFor(predicate, message, attempts = 200) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const value = predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(message);
}

function runtimeRelaySessionGrant(now) {
  const issuedAt = new Date(now).toISOString();
  const expiresAt = new Date(now + 15 * 60_000).toISOString();
  const identity = {
    allocationId: "allocation_rate_limited",
    sessionId: "session_rate_limited",
    relayId: "relay_rate_limited",
    relayUrl: "wss://relay.example.test/connect",
    accountId: "account_a",
    deviceSessionId: "device_a",
    controlPlaneId: "control_plane_test",
    bindingId: "binding_a",
    bindingRevision: 1,
    targetPublicKeyFingerprint: `sha256:${"a".repeat(43)}`,
  };
  const access = { ownerAccountId: identity.accountId, accessMode: "owner", accessRoleId: "role_admin" };
  return {
    protocolVersion: RELAY_SESSION_PROTOCOL_VERSION,
    audience: RelaySessionAudience.Grant,
    sessionId: identity.sessionId,
    grantId: "grant_rate_limited_1",
    generation: 1,
    accessTicketId: "access_ticket_rate_limited",
    ...identity,
    relayRegion: "cn-north-test-1",
    clientProofPublicKey: "b".repeat(43),
    controlPlaneProofPublicKey: "c".repeat(43),
    trafficClass: "interactive",
    ...access,
    sessionTranscriptTicket: {
      protocolVersion: RELAY_SESSION_PROTOCOL_VERSION,
      audience: RelaySessionAudience.Transcript,
      transcriptTicketId: "transcript_ticket_rate_limited",
      accountId: identity.accountId,
      deviceSessionId: identity.deviceSessionId,
      controlPlaneId: identity.controlPlaneId,
      bindingId: identity.bindingId,
      bindingRevision: identity.bindingRevision,
      targetPublicKeyFingerprint: identity.targetPublicKeyFingerprint,
      nonce: "transcript-nonce-rate-limited",
      issuedAt,
      expiresAt,
      ...access,
    },
    revocationEpoch: 0,
    issuedAt,
    expiresAt,
    signature: "s".repeat(64),
  };
}

test("Control Plane always advertises resumable Relay sessions", async () => {
  const names = ["TASK_HANDOFF_RELAY_SESSION_RESUME", "FEATURE_RELAY_SESSION_RESUME"];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) process.env[name] = "0";
  let runtime;
  try {
    const harness = runtimeHarness({ bindingId: "binding_a" });
    runtime = harness.runtime;
    const { sockets } = harness;
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    for (let attempt = 0; attempt < 100 && !sockets[0]?.sent?.some((message) => message.type === "register"); attempt += 1) await wait(5);
    const register = sockets[0].sent.find((message) => message.type === "register");
    assert.ok(register, "the bound Control Plane must register with the Coordinator");
    assert.ok(register.registration.capabilities.includes(RELAY_SESSION_RESUME_CAPABILITY));
  } finally {
    await runtime?.stop();
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
});

test("an active binding publishes its complete role catalog immediately after registration", async () => {
  const roles = [
    { roleId: "role_admin", name: "Admin", system: true, status: "active" },
    { roleId: "role_custom_reader", name: "Reader", description: "Read-only custom role", system: false, status: "active" },
    { roleId: "role_viewer", name: "Viewer", system: true, status: "archived" },
  ];
  const { runtime, sockets, state } = runtimeHarness({ bindingId: "binding_a", catalogRevision: 4, roleCatalog: async () => roles });
  try {
    const request = await waitFor(
      () => sockets[0]?.sent?.find((message) => message.type === "request" && message.operation === "publish-access-role-catalog"),
      "registration did not publish the role catalog",
    );
    assert.equal(request.payload.bindingId, "binding_a");
    assert.equal(request.payload.catalogRevision, 4);
    assert.deepEqual(request.payload.roles, roles);
    assert.equal(JSON.stringify(request.payload).includes("permissionIds"), false);
    sockets[0].respond(request.requestId, { applied: true, catalogRevision: 4 });
    await waitFor(() => state.snapshot().catalogPublication?.status === "published", "catalog publication was not recorded");
    assert.equal(state.snapshot().catalogPublication.revision, 4);
    assert.equal(state.cloudControlPlaneId, "control_plane_test");
  } finally {
    await runtime.stop();
  }
});

test("a failed catalog publication retries the same revision and a role mutation advances it", async () => {
  let roles = [{ roleId: "role_admin", name: "Admin", system: true, status: "active" }];
  const { runtime, sockets, state } = runtimeHarness({ bindingId: "binding_a", catalogRevision: 3, roleCatalog: async () => roles });
  try {
    const first = await waitFor(
      () => sockets[0]?.sent?.filter((message) => message.operation === "publish-access-role-catalog").at(-1),
      "registration did not start the first catalog publication",
    );
    sockets[0].receive({ type: "response", requestId: first.requestId, error: { code: "CATALOG_REJECTED", message: "catalog rejected" } });
    await waitFor(() => state.snapshot().catalogPublication?.status === "failed", "catalog failure was not recorded");
    assert.deepEqual(state.snapshot().catalogPublication, { status: "failed", revision: 3, errorCode: "CATALOG_REJECTED" });

    const retry = runtime.publishAccessRoleCatalog();
    const retried = await waitFor(
      () => sockets[0].sent.filter((message) => message.operation === "publish-access-role-catalog").at(-1)?.requestId !== first.requestId
        && sockets[0].sent.filter((message) => message.operation === "publish-access-role-catalog").at(-1),
      "catalog retry was not sent",
    );
    assert.equal(retried.payload.catalogRevision, 3);
    sockets[0].respond(retried.requestId, { applied: true, catalogRevision: 3 });
    await retry;
    await waitFor(() => state.snapshot().catalogPublication?.status === "published", "catalog retry was not recorded");

    roles = [...roles, { roleId: "role_custom_reader", name: "Reader", system: false, status: "active" }];
    const changed = runtime.notifyAccessRoleCatalogChanged();
    const next = await waitFor(
      () => sockets[0].sent.filter((message) => message.operation === "publish-access-role-catalog").at(-1)?.payload?.catalogRevision === 4
        && sockets[0].sent.filter((message) => message.operation === "publish-access-role-catalog").at(-1),
      "role mutation was not published",
    );
    assert.deepEqual(next.payload.roles, roles);
    sockets[0].respond(next.requestId, { applied: true, catalogRevision: 4 });
    await changed;
    assert.equal(state.snapshot().catalogRevision, 4);
    assert.equal(state.snapshot().catalogPublication.status, "published");
  } finally {
    await runtime.stop();
  }
});

test("a reconnect republishes the current catalog revision without minting a new one", async () => {
  const roles = [{ roleId: "role_admin", name: "Admin", system: true, status: "active" }];
  const { runtime, sockets } = runtimeHarness({ bindingId: "binding_a", catalogRevision: 7, roleCatalog: async () => roles });
  try {
    const initial = await waitFor(
      () => sockets[0]?.sent?.find((message) => message.operation === "publish-access-role-catalog"),
      "initial registration did not publish the catalog",
    );
    sockets[0].respond(initial.requestId, { applied: true, catalogRevision: 7 });

    sockets[0].close(1006, "network-lost");
    const republished = await waitFor(
      () => sockets[1]?.sent?.find((message) => message.operation === "publish-access-role-catalog"),
      "reconnect did not republish the catalog",
    );
    assert.equal(republished.payload.catalogRevision, 7);
    assert.deepEqual(republished.payload.roles, roles);
    sockets[1].respond(republished.requestId, { applied: true, catalogRevision: 7 });
  } finally {
    await runtime.stop();
  }
});

test("a transient Relay grant failure keeps the control socket connected for data-plane retry", async () => {
  const logs = [];
  let resumeCalls = 0;
  const { runtime, sockets } = runtimeHarness({
    bindingId: "binding_a",
    runtimeOptions: {
      logger: { warn: (entry) => logs.push(entry) },
      verifyRelaySessionGrant: async (input) => ({
        allocationId: input.grant.allocationId,
        relayUrl: input.grant.relayUrl,
        epoch: 1,
        channelKind: "access",
        grant: input.grant,
      }),
      relayConnector: {
        async connect() { throw new Error("unexpected relay connection"); },
        async resume() {
          resumeCalls += 1;
          throw Object.assign(new Error("Unexpected server response: 429"), { statusCode: 429 });
        },
      },
    },
  });
  try {
    await waitFor(() => sockets[0]?.sent?.some((message) => message.type === "register"), "control socket did not register");
    sockets[0].receive({
      type: "event",
      event: {
        type: "relay-session-grant",
        grant: runtimeRelaySessionGrant(Date.now()),
      },
    });
    await waitFor(() => resumeCalls > 0, "Relay grant was not attempted");
    await waitFor(
      () => logs.some((entry) => entry.code === "CLOUD_RELAY_SESSION_APPLY_FAILED" && entry.allocationId === "allocation_rate_limited"),
      "Relay grant failure was not logged",
    );
    assert.equal(sockets[0].readyState, 1);
    assert.equal(sockets.length, 1, "the Control Plane must not reconnect because of a data-plane failure");
  } finally {
    await runtime.stop();
  }
});

test("a pending revocation reconnects, revokes remotely and re-registers unbound for sign-in", async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const { runtime, sockets, state } = runtimeHarness({ bindingId: "binding_a", pendingRevocation: true });

  for (let attempt = 0; attempt < 100 && !sockets[0]?.sent?.some((message) => message.operation === "revoke-binding"); attempt += 1) await wait(5);
  const firstRegister = sockets[0].sent.find((message) => message.type === "register");
  assert.equal(firstRegister.registration.bindingId, "binding_a");
  assert.equal(firstRegister.backgroundCredential, "c".repeat(43));

  const revoke = sockets[0].sent.find((message) => message.operation === "revoke-binding");
  assert.ok(revoke, "pending revocation must use the retained credential to reconnect");
  sockets[0].respond(revoke.requestId, { status: "revoked" });
  for (let attempt = 0; attempt < 100 && state.snapshot().status !== "unbound"; attempt += 1) await wait(5);
  assert.equal(state.snapshot().status, "unbound");

  const created = runtime.beginAccountRequest({ scope: "account:sign-in" });
  for (let attempt = 0; attempt < 100 && sockets.length < 2; attempt += 1) await wait(5);
  assert.equal(sockets.length, 2, "the bound socket must be replaced by an unbound one");
  const secondRegister = sockets[1].sent.find((message) => message.type === "register");
  assert.equal(secondRegister.registration.bindingId, undefined);
  assert.equal(secondRegister.backgroundCredential, undefined);
  const create = sockets[1].sent.find((message) => message.operation === "create-control-plane-request");
  assert.ok(create, "sign-in must be possible after the pending revocation is completed");
  sockets[1].respond(create.requestId, { requestId: "request_a", scope: "account:sign-in", expiresAt: new Date(Date.now() + 900_000).toISOString(), authorizationUrl: "https://cloud.example.test/authorize/control-plane?request=request_a" });
  assert.equal((await created).requestId, "request_a");
  await runtime.stop();
});

test("a pending revocation confirms locally when the revoked credential is rejected", async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const { runtime, sockets, state } = runtimeHarness({ bindingId: "binding_a", pendingRevocation: true, rejectCredentialRegistration: true });

  for (let attempt = 0; attempt < 100 && state.snapshot().status !== "unbound"; attempt += 1) await wait(5);
  assert.equal(state.snapshot().status, "unbound");
  assert.equal(sockets.length, 2);
  const firstRegister = sockets[0].sent.find((message) => message.type === "register");
  const secondRegister = sockets[1].sent.find((message) => message.type === "register");
  assert.equal(firstRegister.backgroundCredential, "c".repeat(43));
  assert.equal(secondRegister.backgroundCredential, undefined);
  assert.equal(secondRegister.registration.bindingId, undefined);
  await runtime.stop();
});

test("node relay RPCs carry the active Control Plane binding", async () => {
  const { runtime, sockets } = runtimeHarness({ bindingId: "binding_a" });
  await new Promise((resolve) => setImmediate(resolve));
  const cases = [
    ["issue-node-relay-binding-token", () => runtime.issueNodeBindingToken({ displayName: "Test node" }), { tokenId: "token_a", expiresAt: new Date(Date.now() + 60_000).toISOString(), command: "cloud-bind" }],
    ["cancel-node-relay-binding-token", () => runtime.cancelNodeBindingToken("token_a"), { tokenId: "token_a", cancelled: true }],
    ["claim-node-relay-node", () => runtime.claimAccountNode("node_a"), { status: "pending" }],
    ["revoke-node-relay-claim", () => runtime.revokeAccountNodeClaim("node_a"), { revoked: true }],
  ];
  for (const [operation, call, response] of cases) {
    const pending = call();
    await new Promise((resolve) => setImmediate(resolve));
    const request = sockets[0].sent.filter((message) => message.type === "request" && message.operation === operation).at(-1);
    assert.ok(request, `missing ${operation} request`);
    assert.equal(request.payload.bindingId, "binding_a");
    sockets[0].respond(request.requestId, response);
    await pending;
  }
});

test("node claim revoke treats an already-revoked or absent claim as the desired state", async () => {
  const { runtime, sockets } = runtimeHarness({ bindingId: "binding_a" });
  await new Promise((resolve) => setImmediate(resolve));

  for (const code of ["NODE_RELAY_CLAIM_ALREADY_REVOKED", "NODE_RELAY_CLAIM_NOT_FOUND"]) {
    const pending = runtime.revokeAccountNodeClaim("node_a");
    await new Promise((resolve) => setImmediate(resolve));
    const request = sockets[0].sent.filter((message) => message.type === "request" && message.operation === "revoke-node-relay-claim").at(-1);
    assert.ok(request, "missing revoke-node-relay-claim request");
    sockets[0].receive({ type: "response", requestId: request.requestId, error: { code, message: code, statusCode: 409 } });
    assert.deepEqual(await pending, { nodeHandle: "node_a", status: "revoked" });
  }
  await runtime.stop();
});

test("the existing account-node directory advertises sharing before claiming through the unchanged RPC", () => {
  const source = fs.readFileSync(new URL("../src/control-plane/cloud-connectivity/coordinator-runtime.ts", import.meta.url), "utf8");
  assert.match(source, /accountRequest\("\/api\/v1\/nodes"/);
  assert.match(source, /\[RESOURCE_SHARING_CAPABILITY_HEADER\]: RESOURCE_SHARING_CLIENT_CAPABILITY/);
  assert.match(source, /claim-node-relay-node/);
  assert.match(source, /nodeRelayBindingPayload\(\{ nodeHandle \}\)/);
});

test("publishing an already-managed node omits the onboarding auto-claim hint", async () => {
  const { runtime, sockets } = runtimeHarness({ bindingId: "binding_a" });
  await new Promise((resolve) => setImmediate(resolve));
  const response = { tokenId: "token_a", expiresAt: new Date(Date.now() + 60_000).toISOString(), command: "cloud-bind" };

  const published = runtime.issueNodeBindingToken({ displayName: "Local Node", onboarding: false });
  await new Promise((resolve) => setImmediate(resolve));
  const publishRequest = sockets[0].sent.filter((message) => message.type === "request" && message.operation === "issue-node-relay-binding-token").at(-1);
  assert.equal(publishRequest.payload.onboarding, false);
  sockets[0].respond(publishRequest.requestId, response);
  await published;

  const installed = runtime.issueNodeBindingToken({ displayName: "New Node" });
  await new Promise((resolve) => setImmediate(resolve));
  const installRequest = sockets[0].sent.filter((message) => message.type === "request" && message.operation === "issue-node-relay-binding-token").at(-1);
  assert.equal(installRequest.payload.onboarding, true);
  sockets[0].respond(installRequest.requestId, response);
  await installed;
  await runtime.stop();
});

test("the runtime records a created request and completes the local session from the delivered credential", async () => {
  const { runtime, accountSession, sockets } = runtimeHarness();
  const created = runtime.beginAccountRequest({ scope: "account:sign-in" });
  await new Promise((resolve) => setImmediate(resolve));
  const request = sockets[0].sent.find((message) => message.type === "request" && message.operation === "create-control-plane-request");
  assert.equal(request.payload.scope, "account:sign-in");
  sockets[0].respond(request.requestId, { requestId: "request_a", scope: "account:sign-in", expiresAt: new Date(Date.now() + 900_000).toISOString(), authorizationUrl: "https://cloud.example.test/authorize/control-plane?request=request_a" });
  assert.equal((await created).requestId, "request_a");
  assert.equal(accountSession.pendingRequest().requestId, "request_a");

  const response = await new Promise((resolve) => {
    const seen = sockets[0].sent.filter((message) => message.type === "response").length;
    const timer = setInterval(() => { const replies = sockets[0].sent.filter((message) => message.type === "response"); if (replies.length > seen) { clearInterval(timer); resolve(replies.at(-1)); } }, 5);
    // Inbound push from the Coordinator.
    sockets[0].receive({ type: "request", requestId: "push_1", operation: "deliver-account-credential", payload: { requestId: "request_a", accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"a".repeat(40)}`, expiresAt: "2026-09-09T00:00:00.000Z", email: "owner@example.test", accessToken: "access_token_value", accessExpiresIn: 300 } });
  });
  assert.equal(response.requestId, "push_1");
  assert.deepEqual(accountSession.snapshot(), { signedIn: true, accountId: "account_a", email: "owner@example.test", sessionExpiresAt: "2026-09-09T00:00:00.000Z", pendingRequest: undefined });
  assert.equal(accountSession.pendingRequest(), undefined);
});

test("a combined account credential keeps the request pending until the binding credential arrives", async () => {
  const { runtime, accountSession, sockets } = runtimeHarness();
  const created = runtime.beginSignInAndBindRequest({ challengeCode: "challenge_a.secret", ownerUserId: "user_owner" });
  await new Promise((resolve) => setImmediate(resolve));
  const create = sockets[0].sent.find((message) => message.type === "request" && message.operation === "create-control-plane-request");
  assert.equal(create.payload.scope, "control-plane:sign-in-and-bind");
  assert.equal(create.payload.challengeCode, "challenge_a.secret");
  sockets[0].respond(create.requestId, { requestId: "request_connect", scope: "control-plane:sign-in-and-bind", expiresAt: new Date(Date.now() + 900_000).toISOString(), authorizationUrl: "https://cloud.example.test/authorize/control-plane?request=request_connect" });
  await created;

  sockets[0].receive({ type: "request", requestId: "push_account", operation: "deliver-account-credential", payload: { requestId: "request_connect", accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"a".repeat(40)}`, expiresAt: "2026-09-09T00:00:00.000Z", email: "owner@example.test", preservePendingRequest: true } });
  await waitFor(() => accountSession.snapshot().signedIn === true, "the combined account credential was not accepted");
  assert.equal(accountSession.pendingRequest()?.requestId, "request_connect");
  assert.deepEqual(accountSession.bindingOwner(), { accountId: "account_a", ownerUserId: "user_owner" });

  sockets[0].receive({ type: "request", requestId: "push_binding", operation: "deliver-binding-credential", payload: { accountId: "account_a", bindingId: "binding_a", bindingRevision: 1, backgroundCredential: `${"b".repeat(43)}` } });
  await waitFor(() => accountSession.pendingRequest() === undefined, "the binding credential did not resolve the combined request");
  assert.equal(accountSession.snapshot().signedIn, true);
  assert.deepEqual(accountSession.bindingOwner(), { accountId: "account_a", ownerUserId: "user_owner" });
});

test("the combined request falls back to legacy sign-in when the Coordinator rejects its scope", async () => {
  const { runtime, sockets } = runtimeHarness();
  const created = runtime.beginSignInAndBindRequest({ challengeCode: "challenge_a.secret" });
  await new Promise((resolve) => setImmediate(resolve));
  const combined = sockets[0].sent.find((message) => message.type === "request" && message.operation === "create-control-plane-request");
  assert.equal(combined.payload.scope, "control-plane:sign-in-and-bind");
  sockets[0].receive({ type: "response", requestId: combined.requestId, error: { code: "AUTHORIZATION_SCOPE_INVALID", message: "scope unsupported" } });
  const legacy = await waitFor(
    () => sockets[0].sent.filter((message) => message.type === "request" && message.operation === "create-control-plane-request").at(-1)?.requestId !== combined.requestId
      && sockets[0].sent.filter((message) => message.type === "request" && message.operation === "create-control-plane-request").at(-1),
    "the runtime did not retry with the legacy sign-in scope",
  );
  assert.equal(legacy.payload.scope, "account:sign-in");
  sockets[0].respond(legacy.requestId, { requestId: "request_legacy", scope: "account:sign-in", expiresAt: new Date(Date.now() + 900_000).toISOString(), authorizationUrl: "https://cloud.example.test/authorize/control-plane?request=request_legacy" });
  assert.equal((await created).scope, "account:sign-in");
});

test("a combined binding failure keeps the delivered sign-in and binding ownership retryable", async () => {
  const { runtime, accountSession, sockets } = runtimeHarness();
  const created = runtime.beginSignInAndBindRequest({ challengeCode: "challenge_a.secret", ownerUserId: "user_owner" });
  await new Promise((resolve) => setImmediate(resolve));
  const create = sockets[0].sent.find((message) => message.type === "request" && message.operation === "create-control-plane-request");
  sockets[0].respond(create.requestId, { requestId: "request_connect", scope: "control-plane:sign-in-and-bind", expiresAt: new Date(Date.now() + 900_000).toISOString(), authorizationUrl: "https://cloud.example.test/authorize/control-plane?request=request_connect" });
  await created;

  sockets[0].receive({ type: "request", requestId: "push_account", operation: "deliver-account-credential", payload: { requestId: "request_connect", accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"a".repeat(40)}`, expiresAt: "2026-09-09T00:00:00.000Z", preservePendingRequest: true } });
  await waitFor(() => accountSession.snapshot().signedIn === true, "the combined account credential was not accepted");
  sockets[0].receive({ type: "request", requestId: "resolved_binding_failed", operation: "control-plane-request-resolved", payload: { requestId: "request_connect", scope: "control-plane:sign-in-and-bind", status: "delivery-failed", errorCode: "BINDING_STEP_UP_REQUIRED" } });
  await waitFor(() => accountSession.pendingRequest() === undefined, "the failed binding did not settle the request");

  assert.equal(accountSession.snapshot().signedIn, true);
  assert.deepEqual(accountSession.bindingOwner(), { accountId: "account_a", ownerUserId: "user_owner" });
  assert.deepEqual(accountSession.snapshot().requestFailure, { requestId: "request_connect", scope: "control-plane:sign-in-and-bind", code: "BINDING_STEP_UP_REQUIRED" });
});

test("the runtime makes a delivery-failed authorization retryable", async () => {
  const { runtime, accountSession, sockets } = runtimeHarness();
  const created = runtime.beginAccountRequest({ scope: "account:sign-in" });
  await new Promise((resolve) => setImmediate(resolve));
  const create = sockets[0].sent.find((message) => message.type === "request" && message.operation === "create-control-plane-request");
  sockets[0].respond(create.requestId, { requestId: "request_a", scope: "account:sign-in", expiresAt: new Date(Date.now() + 900_000).toISOString(), authorizationUrl: "https://cloud.example.test/authorize/control-plane?request=request_a" });
  await created;

  sockets[0].receive({ type: "request", requestId: "resolved_1", operation: "control-plane-request-resolved", payload: { requestId: "request_a", scope: "account:sign-in", status: "delivery-failed", errorCode: "CONTROL_PLANE_DELIVERY_FAILED" } });
  for (let attempt = 0; attempt < 100 && !accountSession.snapshot().requestFailure; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5));

  assert.equal(accountSession.pendingRequest(), undefined);
  assert.deepEqual(accountSession.snapshot().requestFailure, { requestId: "request_a", scope: "account:sign-in", code: "CONTROL_PLANE_DELIVERY_FAILED" });
  assert.equal(sockets[0].sent.some((message) => message.operation === "poll-control-plane-request"), false, "a live connection must consume the pushed resolution without polling");
});

test("a pending authorization request reconnects after transport loss and polls its denied resolution", async () => {
  const requestId = "request_restart_denied";
  let polls = 0;
  const { runtime, accountSession, sockets } = runtimeHarness({
    bindingStatus: "pending-claim",
    pendingRequest: {
      requestId,
      authorizationUrl: `https://cloud.example.test/authorize/control-plane?request=${requestId}`,
      scope: "control-plane:sign-in-and-bind",
      expiresAt: ISO(Date.now() + 60_000),
    },
    requestHandler: (message, socket) => {
      if (message.operation !== "poll-control-plane-request") return;
      polls += 1;
      assert.deepEqual(message.payload, { requestId });
      socket.respond(message.requestId, { requestId, scope: "control-plane:sign-in-and-bind", status: "denied" });
    },
  });

  try {
    await waitFor(() => polls === 1, "a pending request did not reconnect and poll after runtime start");
    await waitFor(() => accountSession.pendingRequest() === undefined, "the denied request remained pending");
    assert.equal(accountSession.snapshot().signedIn, false);
    assert.equal(sockets.length, 1);
  } finally {
    await runtime.stop();
  }
});

test("concurrent credential refreshes share one rotation and read the official response envelope", async () => {
  const { runtime, accountSession, fetchCalls } = runtimeHarness({
    fetchImpl: async () => { await new Promise((resolve) => setTimeout(resolve, 5)); return { ok: true, status: 200, json: async () => ({ data: { accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"b".repeat(40)}`, accessToken: "access_token_value", accessExpiresIn: 300, sessionExpiresAt: "2026-09-09T00:00:00.000Z" } }) }; },
  });
  accountSession.complete({ accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"a".repeat(40)}`, email: "owner@example.test" });
  await Promise.all([runtime.refreshAccountCredential(), runtime.refreshAccountCredential(), runtime.refreshAccountCredential()]);
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, "https://cloud.example.test/api/v1/auth/refresh");
  assert.equal(fetchCalls[0].body.deviceSessionId, "control_plane_session_a");
  assert.equal(accountSession.refreshCredential(), `${"b".repeat(40)}`);
  assert.equal(accountSession.snapshot().signedIn, true);
  assert.equal(accountSession.snapshot().email, "owner@example.test");
  assert.equal(accountSession.snapshot().sessionExpiresAt, "2026-09-09T00:00:00.000Z");
});

test("a rotation response without a session expiry keeps the stored one", async () => {
  const { runtime, accountSession } = runtimeHarness({
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: { accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"b".repeat(40)}`, accessExpiresIn: 300 } }) }),
  });
  accountSession.complete({ accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"a".repeat(40)}`, sessionExpiresAt: "2026-09-01T00:00:00.000Z" });
  await runtime.refreshAccountCredential();
  assert.equal(accountSession.refreshCredential(), `${"b".repeat(40)}`);
  assert.equal(accountSession.snapshot().sessionExpiresAt, "2026-09-01T00:00:00.000Z");
});

test("a malformed account response fails a safe request over to the next cloud origin", async () => {
  const primary = "https://primary.cloud.example.test";
  const backup = "https://backup.cloud.example.test";
  let active = primary;
  const failures = [];
  const calls = [];
  const cloudDiscovery = {
    get activeOrigin() { return active; },
    get endpoints() { return [primary, backup]; },
    markSuccess: (origin) => { active = origin; },
    markFailure: (origin) => { failures.push(origin); if (active === origin) active = backup; },
    requestWithOrigin: async (path) => {
      calls.push(`${active}${path}`);
      if (path === "/api/v1/auth/refresh") return {
        origin: active,
        response: Response.json({ data: { accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"b".repeat(40)}`, accessToken: "access_token_value", accessExpiresIn: 300 } }),
      };
      return {
        origin: active,
        response: active === primary ? new Response("not-json") : Response.json({ data: { items: [{ nodeHandle: "nrh_node_a" }] } }),
      };
    },
  };
  const { runtime, accountSession } = runtimeHarness({ runtimeOptions: { cloudDiscovery } });
  try {
    accountSession.complete({ accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"a".repeat(40)}` });
    const items = await runtime.listAccountNodes();
    assert.deepEqual(items, [{ nodeHandle: "nrh_node_a" }]);
    assert.deepEqual(failures, [primary]);
    assert.equal(active, backup);
    assert.ok(calls.includes(`${primary}/api/v1/nodes`));
    assert.ok(calls.includes(`${backup}/api/v1/nodes`));
  } finally {
    await runtime.stop();
  }
});

test("response validation attributes failures to the request origin across concurrent origin changes", async (t) => {
  for (const scenario of ["invalid-json", "invalid-directory", "invalid-refresh"]) {
    await t.test(scenario, async (t) => {
      const primary = "https://primary.cloud.example.test";
      const backup = "https://backup.cloud.example.test";
      const bodyStarted = Promise.withResolvers();
      const releaseBody = Promise.withResolvers();
      const failures = [];
      const failovers = [];
      const directoryCalls = [];
      const cloudDiscovery = new CloudEndpointResolver({
        config: { record: "_cloud.example.test", fallbackOrigin: primary, allowedHostSuffixes: ["example.test"] },
        fallbackOrigin: primary,
        fetchImpl: async (input) => {
          const url = new URL(String(input));
          if (url.hostname === "dns.alidns.com") return Response.json({ Answer: [{ type: 16, data: "v1 primary.cloud.example.test backup.cloud.example.test" }] });
          if (url.pathname === "/api/v1/auth/providers") return Response.json({});
          if (url.pathname === "/api/v1/nodes") directoryCalls.push(url.origin);
          if (url.pathname === "/api/v1/auth/refresh" && scenario !== "invalid-refresh") return Response.json({ data: {
            accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: "b".repeat(40), accessToken: "access_token", accessExpiresIn: 300,
          } });
          if (url.origin === backup) return Response.json({ data: { items: [{ nodeHandle: "nrh_node_a" }] } });
          const response = new Response(scenario === "invalid-json" ? "not-json" : JSON.stringify({ data: {} }));
          const readJson = response.json.bind(response);
          response.json = async () => {
            bodyStarted.resolve();
            await releaseBody.promise;
            return readJson();
          };
          return response;
        },
      });
      await cloudDiscovery.initialize();
      const markFailure = cloudDiscovery.markFailure.bind(cloudDiscovery);
      t.mock.method(cloudDiscovery, "markFailure", (origin) => { failures.push(origin); markFailure(origin); });
      const { runtime, accountSession, sockets } = runtimeHarness({ bindingId: "binding_a", runtimeOptions: { cloudDiscovery, onOriginFailover: (entry) => failovers.push(entry) } });
      t.after(async () => { releaseBody.resolve(); await runtime.stop(); });
      await waitFor(() => sockets[0]?.sent?.some((message) => message.type === "register"), "the runtime did not register");
      accountSession.complete({ accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: "a".repeat(40) });
      const pending = scenario === "invalid-refresh" ? runtime.refreshAccountCredential() : runtime.listAccountNodes();
      await bodyStarted.promise;
      // A different successful transport selects the backup while primary's body is still arriving.
      cloudDiscovery.markSuccess(backup);
      releaseBody.resolve();
      const result = await pending;
      assert.deepEqual(failures, [primary]);
      assert.equal(cloudDiscovery.activeOrigin, backup);
      assert.deepEqual(failovers, [], "validation must not report a failover when the backup was already active");
      assert.equal(accountSession.snapshot().signedIn, true);
      if (scenario === "invalid-refresh") {
        assert.equal(accountSession.refreshCredential(), "a".repeat(40));
      } else {
        assert.deepEqual(directoryCalls, [primary, backup]);
        assert.deepEqual(result, [{ nodeHandle: "nrh_node_a" }]);
      }
    });
  }
});

test("runtime disconnect handling preserves business rejection and transport failure details", async (t) => {
  for (const reason of ["BACKGROUND_CREDENTIAL_REQUIRED", "BACKGROUND_CREDENTIAL_INVALID", "ECONNRESET"]) {
    await t.test(reason, async (t) => {
      const primary = "https://primary.cloud.example.test";
      const backup = "https://backup.cloud.example.test";
      const transportFailure = reason === "ECONNRESET";
      let active = primary;
      const failures = [];
      const failovers = [];
      const logs = [];
      const cloudDiscovery = {
        get activeOrigin() { return active; },
        get endpoints() { return [primary, backup]; },
        markSuccess: (origin) => { active = origin; },
        markFailure: (origin) => { failures.push(origin); if (active === origin) active = backup; },
      };
      const { runtime, sockets } = runtimeHarness({ bindingId: "binding_a", runtimeOptions: {
        cloudDiscovery,
        onOriginFailover: (entry) => failovers.push(entry),
        logger: { warn: (details) => logs.push(details) },
      } });
      t.after(() => runtime.stop());
      await waitFor(() => sockets[0]?.sent?.some((message) => message.type === "register"), "the runtime did not register");
      if (transportFailure) sockets[0].emit("error", Object.assign(new Error("connection reset"), { code: reason }));
      sockets[0].close(transportFailure ? 1006 : 1008, transportFailure ? "" : reason);
      await waitFor(() => logs.some((entry) => entry.code === "CLOUD_CONTROL_CONNECTION_CLOSED"), "the disconnect did not reach the runtime");
      assert.deepEqual(failures, transportFailure ? [primary] : []);
      assert.equal(active, transportFailure ? backup : primary);
      assert.deepEqual(failovers, transportFailure ? [{ fromOrigin: primary, toOrigin: backup, reason }] : []);

      const created = runtime.beginAccountRequest({ scope: "account:sign-in" });
      const request = await waitFor(() => sockets[1]?.sent?.find((message) => message.operation === "create-control-plane-request"), "the runtime did not reconnect");
      const url = new URL(sockets[1].url);
      url.protocol = "https:";
      assert.equal(url.origin, transportFailure ? backup : primary);
      sockets[1].respond(request.requestId, { requestId: "request_reconnected", scope: "account:sign-in", expiresAt: new Date(Date.now() + 60_000).toISOString(), authorizationUrl: `${primary}/authorize` });
      await created;
    });
  }
});

test("a malformed account refresh marks the origin failed without discarding the session", async () => {
  const primary = "https://primary.cloud.example.test";
  const backup = "https://backup.cloud.example.test";
  let active = primary;
  const failures = [];
  const failovers = [];
  const cloudDiscovery = {
    get activeOrigin() { return active; },
    get endpoints() { return [primary, backup]; },
    markSuccess: (origin) => { active = origin; },
    markFailure: (origin) => { failures.push(origin); if (active === origin) active = backup; },
    requestWithOrigin: async () => ({ origin: active, response: Response.json({ data: { accountId: "account_a" } }) }),
  };
  const { runtime, accountSession } = runtimeHarness({ runtimeOptions: { cloudDiscovery, onOriginFailover: (entry) => failovers.push(entry) } });
  try {
    accountSession.complete({ accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"a".repeat(40)}` });
    await runtime.refreshAccountCredential();
    assert.equal(accountSession.snapshot().signedIn, true);
    assert.equal(accountSession.refreshCredential(), `${"a".repeat(40)}`);
    assert.deepEqual(failures, [primary]);
    assert.deepEqual(failovers, [{ fromOrigin: primary, toOrigin: backup, reason: "CLOUD_ACCOUNT_REFRESH_RESPONSE_INVALID" }]);
  } finally {
    await runtime.stop();
  }
});

test("the runtime renews the account credential on its timer and adopts the new expiry", async () => {
  const { accountSession, fetchCalls } = runtimeHarness({
    accountRenewalIntervalMs: 5,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: { accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"b".repeat(40)}`, accessToken: "access_token_value", accessExpiresIn: 300, sessionExpiresAt: "2026-10-01T00:00:00.000Z" } }) }),
  });
  accountSession.complete({ accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"a".repeat(40)}`, sessionExpiresAt: "2026-09-01T00:00:00.000Z" });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  for (let attempt = 0; attempt < 100 && accountSession.snapshot().sessionExpiresAt !== "2026-10-01T00:00:00.000Z"; attempt += 1) await wait(10);
  assert.equal(fetchCalls.length > 0, true);
  assert.equal(accountSession.snapshot().sessionExpiresAt, "2026-10-01T00:00:00.000Z");
});

test("a delivered credential suppresses the reconnect rotation", async () => {
  const { runtime, accountSession, sockets, fetchCalls } = runtimeHarness();
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  void runtime.beginAccountRequest({ scope: "account:sign-in" }).catch(() => undefined);
  await wait(20);
  // The credential the Coordinator just pushed carries a usable access token.
  sockets[0].receive({ type: "request", requestId: "push_1", operation: "deliver-account-credential", payload: { accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"a".repeat(40)}`, accessToken: "access_token_value", accessExpiresIn: 300 } });
  await wait(10);
  assert.equal(accountSession.snapshot().signedIn, true);
  sockets[0].close(1000, "test-restart");
  await wait(10);
  void runtime.beginAccountRequest({ scope: "account:sign-in" }).catch(() => undefined);
  await wait(30);
  assert.equal(fetchCalls.length, 0, "a usable delivered access token must not trigger an immediate rotation");
  assert.equal(accountSession.refreshCredential(), `${"a".repeat(40)}`);
});

test("a replayed refresh credential signs the local session out", async () => {
  const { runtime, accountSession } = runtimeHarness({ fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: { code: "REFRESH_REPLAYED" } }) }) });
  accountSession.complete({ accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"a".repeat(40)}` });
  await runtime.refreshAccountCredential();
  assert.equal(accountSession.snapshot().signedIn, false);
  assert.equal(accountSession.snapshot().reauthRequired, true);
  assert.equal(accountSession.refreshCredential(), undefined);

  accountSession.complete({ accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"c".repeat(40)}` });
  assert.equal(accountSession.snapshot().reauthRequired, undefined);
});

test("a lapsed stored session is signed out by the next renewal attempt", async () => {
  const { runtime, accountSession, fetchCalls } = runtimeHarness({ fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ error: { code: "REFRESH_INVALID" } }) }) });
  accountSession.complete({ accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"a".repeat(40)}`, sessionExpiresAt: "2026-08-01T00:00:00.000Z" });
  // Renewal cannot revive a window that already lapsed: the cloud refuses it and the client signs out.
  runtime.start();
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  for (let attempt = 0; attempt < 100 && accountSession.snapshot().signedIn; attempt += 1) await wait(10);
  assert.equal(fetchCalls.length > 0, true);
  assert.equal(accountSession.snapshot().signedIn, false);
});

test("a transient refresh failure keeps the local session", async () => {
  const { runtime, accountSession } = runtimeHarness({ fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({ error: { code: "OFFICIAL_DATABASE_UNAVAILABLE" } }) }) });
  accountSession.complete({ accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"a".repeat(40)}` });
  await runtime.refreshAccountCredential();
  assert.equal(accountSession.snapshot().signedIn, true);
  assert.equal(accountSession.snapshot().reauthRequired, undefined);
  assert.equal(accountSession.refreshCredential(), `${"a".repeat(40)}`);
});

test("an unreachable cloud keeps the local session", async () => {
  const { runtime, accountSession } = runtimeHarness({ fetchImpl: async () => { throw new Error("network down"); } });
  accountSession.complete({ accountId: "account_a", deviceSessionId: "control_plane_session_a", refreshCredential: `${"a".repeat(40)}` });
  await runtime.refreshAccountCredential();
  assert.equal(accountSession.snapshot().signedIn, true);
});
