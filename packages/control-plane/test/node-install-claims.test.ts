import assert from "node:assert/strict";
import { createPrivateKey, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { Pool } from "pg";
import { NodeInstallSnapshotSchema } from "@task-handoff/protocol/control-plane";
import { supportsNodeInstallClaims } from "@task-handoff/protocol/control-plane-access";
import { NodeInstallOriginSchema, NodeInstallChallengeSchema } from "@task-handoff/protocol/node-install-claim";
import { newNodeInstallIdentity, nodeInstallFingerprint, signNodeInstallProof } from "@task-handoff/runtime-shared/security/node-install-claim";
import { createSecret } from "@task-handoff/runtime-shared/persistence/store";
import type { ControlPlaneUserAuthorizationContext } from "../src/control-plane/auth/authorization.ts";
import { NodeInstallClaims } from "../src/control-plane/nodes/install-claims.ts";
import { ControlPlaneNodeRepository, ControlPlaneNodeStore } from "../src/control-plane/nodes/repository.ts";
import { createControlPlaneDatabase } from "../src/control-plane/persistence/database/index.ts";
import { controlPlaneStorePaths } from "../src/control-plane/persistence/paths.ts";
import { SecretEnvelopeService } from "../src/control-plane/persistence/secret-envelope.ts";

const origin = "https://install.example.test";
const postgresqlUrl = process.env.TASK_HANDOFF_TEST_POSTGRES_URL;
const actor: ControlPlaneUserAuthorizationContext = {
  type: "user", userId: "user_operator", identityId: "identity_one", permissionIds: ["secrets:manage"],
  nodeScope: { kind: "all" }, roleIds: [], authorizationRevision: 1, requiresPasswordChange: false,
};

async function fixture(context: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "install-claims-"));
  const paths = controlPlaneStorePaths(root);
  const schema = `claim_${path.basename(root).split("-").at(-1)!.toLowerCase()}`;
  const database = await createControlPlaneDatabase(paths, postgresqlUrl
    ? { dialect: "postgresql", connectionString: postgresqlUrl, schema } : undefined);
  const secrets = new SecretEnvelopeService(paths.databaseEncryptionKeyPath);
  secrets.init();
  const nodes = new ControlPlaneNodeStore(new ControlPlaneNodeRepository(database, secrets));
  let time = Date.now();
  const changes: unknown[] = [];
  const start = () => new NodeInstallClaims({ database, nodes, origin: () => origin, now: () => time, changed: (change) => changes.push(change) });
  let claims = start();
  context.after(async () => {
    claims.close();
    await database.close();
    if (postgresqlUrl) {
      const pool = new Pool({ connectionString: postgresqlUrl });
      try { await pool.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await pool.end(); }
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const connect = (installId: string, keys = newNodeInstallIdentity(), secret = createSecret(), pairedAt = new Date(time).toISOString()) => {
    const hello = { installId, nodeId: "node_same", publicKey: keys.publicKey };
    const pairing = { keyId: "key_one", secret, pairedAt };
    const peer = { active: true, approvals: 0, online: () => peer.active, approved: () => { peer.approvals++; } };
    const session = claims.challenge("local", hello, peer)!;
    const transcript = { origin, hello, challenge: session.challenge };
    const proof = signNodeInstallProof(transcript, pairing, keys.privateKey);
    return { ...session, peer, transcript, proof, keys, selected: { nodeId: hello.nodeId, fingerprint: nodeInstallFingerprint(keys.publicKey) } };
  };
  return {
    get claims() { return claims; }, database, nodes, changes, connect,
    advance(milliseconds: number) { time += milliseconds; },
    async restart() { claims.close(); await nodes.init(); claims = start(); },
  };
}

test("v0.0.77 missing claims capability stays off; wire extensions and future deadlines are accepted", () => {
  const base = { authentication: "required", aiSessions: true, nodes: true, instanceBoard: true };
  assert.equal(supportsNodeInstallClaims(base, "direct"), false);
  const next = { ...base, nodeInstallClaims: { direct: true, future: true } };
  assert.equal(supportsNodeInstallClaims(next, "direct"), true);
  assert.equal(supportsNodeInstallClaims(next, "cloud"), false);
  assert.equal(supportsNodeInstallClaims({ ...base, nodeInstallClaims: { direct: "yes" } }, "direct"), false);
  for (const input of ["http://cp.test", "https://user@cp.test", `${origin}/other`, `${origin}#`, `${origin}?token=foo`, "wss://cp.test"]) {
    assert.equal(NodeInstallOriginSchema.safeParse(input).success, false);
  }
  assert.equal(NodeInstallOriginSchema.parse(`${origin}/`), origin);
  const value = { expiresAt: "2126-12-21T00:00:00.000Z", sessionId: "session_one", nonce: "A".repeat(43) };
  assert.deepEqual(NodeInstallChallengeSchema.parse({ ...value, future: true }), value);
  assert.equal(NodeInstallChallengeSchema.safeParse({ ...value, nonce: 42 }).success, false);
});

test("intent access, limits, expiration, actual principal and opaque anonymous challenges", async (context) => {
  const state = await fixture(context);
  const { claims, connect } = state;
  await assert.rejects(claims.create(), { statusCode: 401 });
  const { installId } = await claims.create(actor);
  assert.throws(() => claims.read(installId, { ...actor, userId: "other" }), { statusCode: 404 });
  assert.throws(() => claims.read(installId, { ...actor, permissionIds: [] }), { statusCode: 403 });
  const anonymous = connect("install_unknown");
  const real = connect(installId);
  assert.deepEqual(Object.keys(anonymous.challenge), Object.keys(real.challenge));
  assert.equal(await anonymous.prove(anonymous.proof), undefined);
  assert.equal(await real.prove(real.proof), undefined);
  assert.equal(anonymous.peer.approvals, 0);
  for (let index = 1; index < 8; index++) await claims.create(actor);
  await assert.rejects(claims.create(actor), { statusCode: 429 });
  assert.equal((await state.database.audit.list()).every((event) => event.actorUserId === actor.userId), true);
  state.advance(600_001);
  assert.equal(claims.read(installId, actor).status, "expired");
  await assert.rejects(claims.decide(installId, { action: "approve", expectedRevision: 2, ...real.selected }, actor), { statusCode: 409 });
  assert.equal(state.nodes.list().length, 0);
});

test("proof binds a single session, origin, installation, key and pairing; restart invalidates challenges", async (context) => {
  const state = await fixture(context);
  const { installId } = await state.claims.create(actor);
  const first = state.connect(installId);
  const second = state.connect(installId, first.keys);
  await first.prove(second.proof);
  await first.prove(first.proof);
  await second.prove({ ...second.proof, secret: createSecret() });
  const other = state.connect(installId);
  await other.prove(signNodeInstallProof({ ...other.transcript, origin: "https://other.test" }, other.proof, other.keys.privateKey));
  const wrongPurpose = state.connect(installId);
  const key = createPrivateKey({ format: "der", type: "pkcs8", key: Buffer.from(wrongPurpose.keys.privateKey, "base64url") });
  const { hello, challenge } = wrongPurpose.transcript;
  const { keyId, secret, pairedAt } = wrongPurpose.proof;
  const message = JSON.stringify(["task-handoff:cloud-node-install", origin, installId, hello.nodeId, hello.publicKey,
    challenge.sessionId, challenge.nonce, challenge.expiresAt, keyId, secret, pairedAt]);
  await wrongPurpose.prove({ ...wrongPurpose.proof, signature: sign(null, Buffer.from(message), key).toString("base64url") });
  const wrongIntent = state.connect(installId);
  await wrongIntent.prove(signNodeInstallProof({ ...wrongIntent.transcript, hello: { ...wrongIntent.transcript.hello, installId: "other" } }, wrongIntent.proof, wrongIntent.keys.privateKey));
  const expired = state.connect(installId);
  state.advance(30_001);
  await expired.prove(expired.proof);
  assert.equal(state.claims.read(installId, actor).revision, 1);
  const pending = state.connect(installId);
  await state.restart();
  await pending.prove(pending.proof);
  assert.throws(() => state.claims.read(installId, actor), { statusCode: 404 });
  assert.equal(state.nodes.list().length, 0);
});

test("anonymous candidate capacity and source limit are bounded independently of intent existence", async (context) => {
  const { claims, connect } = await fixture(context);
  const { installId } = await claims.create(actor);
  for (let index = 0; index < 32; index++) {
    const session = connect(installId);
    await session.prove(session.proof);
  }
  const snapshot = claims.read(installId, actor);
  assert.equal(snapshot.candidates.length, 8);
  const hello = { installId, nodeId: "node_same", publicKey: newNodeInstallIdentity().publicKey };
  const peer = { online: () => true, approved: assert.fail };
  assert.equal(claims.challenge("local", hello, peer), undefined);
  assert.equal(claims.challenge("local", { ...hello, installId: "unknown" }, peer), undefined);
  assert.ok(claims.challenge("another", hello, peer));
});

test("lost approval response is recovered once per proof without reissuing; deletion disables recovery", async (context) => {
  const state = await fixture(context);
  const { installId } = await state.claims.create(actor);
  const original = state.connect(installId);
  await original.prove(original.proof);
  original.peer.approved = () => { original.peer.active = false; };
  await state.claims.decide(installId, { action: "approve", expectedRevision: 2, ...original.selected }, actor);
  assert.equal(original.peer.approvals, 0);
  await state.restart();
  const recover = async () => {
    const next = state.connect(installId, original.keys, original.proof.secret, original.proof.pairedAt);
    await next.prove(next.proof);
    await next.prove(next.proof);
    return next.peer.approvals;
  };
  assert.equal(await recover(), 1);
  assert.equal((await state.database.audit.list()).filter((entry) => entry.action === "node-install.approved").length, 1);
  await state.nodes.delete(original.selected.nodeId);
  assert.equal(await recover(), 0);
  assert.equal((await state.database.nodes.list()).length, 0);
});

test("distinct keys compete, reconnect supersedes only its own session, rejection is final", async (context) => {
  const { claims, connect, changes } = await fixture(context);
  const { installId, expiresAt } = await claims.create(actor);
  const first = connect(installId);
  const real = connect(installId);
  await first.prove(first.proof);
  await real.prove(real.proof);
  const newer = connect(installId, real.keys);
  await newer.prove(newer.proof);
  real.disconnect();
  const view = claims.read(installId, actor);
  assert.equal(view.expiresAt, expiresAt);
  assert.deepEqual(view.candidates, [{ ...first.selected, online: true }, { ...real.selected, online: true }]);
  assert.deepEqual(changes.at(-1), { installId, revision: view.revision });
  const rejected = await claims.decide(installId, { action: "reject", ...first.selected, expectedRevision: view.revision }, actor);
  const blocked = connect(installId, first.keys);
  await blocked.prove(blocked.proof);
  assert.deepEqual(claims.read(installId, actor), rejected);
  newer.disconnect();
  const offline = claims.read(installId, actor);
  assert.equal(offline.candidates[0].online, false);
  await assert.rejects(claims.decide(installId, { action: "approve", ...real.selected, expectedRevision: offline.revision }, actor), { statusCode: 409 });
  assert.equal((await claims.decide(installId, { action: "cancel", expectedRevision: offline.revision }, actor)).status, "cancelled");
});

test(`${postgresqlUrl ? "PostgreSQL" : "SQLite"} serializes approval, rejects other intents and recovers only the original active pairing`, async (context) => {
  const state = await fixture(context);
  const { claims, connect, nodes, database } = state;
  const { installId } = await claims.create(actor);
  const winner = connect(installId);
  await winner.prove(winner.proof);
  const approval = { action: "approve", ...winner.selected, expectedRevision: 2 };
  await assert.rejects(claims.decide(installId, approval, { ...actor, permissionIds: [] }), { statusCode: 403 });
  await assert.rejects(claims.decide(installId, { ...approval, expectedRevision: 1 }, actor), { statusCode: 409 });
  const results = await Promise.allSettled([claims.decide(installId, approval, actor), claims.decide(installId, { action: "cancel", expectedRevision: 2 }, actor)]);
  assert.deepEqual(results.map((result) => result.status), ["fulfilled", "rejected"]);
  assert.equal((await claims.decide(installId, approval, actor)).status, "approved");
  assert.equal(winner.peer.approvals, 1);
  const another = await claims.create(actor);
  const rival = connect(another.installId);
  await rival.prove(rival.proof);
  await assert.rejects(claims.decide(another.installId, { ...approval, ...rival.selected }, actor), { statusCode: 409 });
  assert.equal(await database.audit.get(another.installId), undefined);
  const node = nodes.get(winner.selected.nodeId)!;
  assert.equal(node.status, "unknown");
  assert.equal(node.auth.secret, winner.proof.secret);
  const published = JSON.stringify([await database.audit.list(), await database.nodes.list(), claims.read(installId, actor), state.changes]);
  for (const value of [winner.keys.privateKey, winner.keys.publicKey, winner.proof.secret, winner.proof.signature, winner.challenge.nonce]) assert.equal(published.includes(value), false);
  await state.restart();
  await assert.rejects(state.claims.restore(installId, { ...actor, userId: "another_user" }), { statusCode: 404 });
  const restored = await state.claims.restore(installId, actor);
  assert.equal(restored.status, "approved");
  assert.equal(restored.revision, 3);
  assert.deepEqual(await state.claims.decide(installId, approval, actor), restored);
  const reconnect = async (keys = winner.keys, secret = winner.proof.secret) => {
    const session = connect(installId, keys, secret, winner.proof.pairedAt);
    await session.prove(session.proof);
    return session.peer.approvals;
  };
  assert.equal(await reconnect(), 1);
  assert.equal(await reconnect(rival.keys), 0);
  assert.equal(await reconnect(winner.keys, createSecret()), 0);
  await nodes.put({ ...node, connectionEnabled: false });
  assert.equal(await reconnect(), 0);
  await nodes.put(node);
  state.advance(600_001);
  assert.equal(await reconnect(), 0);
  assert.equal((await database.nodes.list()).length, 1);
});

test("disconnect at commit rolls back both writes and preserves an actionable snapshot", async (context) => {
  const { claims, connect, database } = await fixture(context);
  const { installId } = await claims.create(actor);
  const client = connect(installId);
  await client.prove(client.proof);
  const pending = claims.decide(installId, { action: "approve", expectedRevision: 2, ...client.selected }, actor);
  client.disconnect();
  await assert.rejects(pending, { statusCode: 409 });
  assert.equal(await database.audit.get(installId), undefined);
  assert.equal((await database.nodes.list()).length, 0);
  const view = NodeInstallSnapshotSchema.parse(claims.read(installId, actor));
  assert.equal(view.candidates[0].online, false);
  assert.ok(view.revision > 2);
});
