import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { NodeAgentIdentityService } from "../src/identity/service.ts";
import { openNodeAgentDatabaseSync } from "../src/persistence/database.ts";
import { nodeAgentStorePaths } from "../src/persistence/paths.ts";
import { createNodeAgentRepository } from "../src/persistence/repository.ts";
import { verifyNodeInstallProof } from "@task-handoff/runtime-shared/security/node-install-claim";
import { cloudNodeInstallSigningInput } from "@task-handoff/cloud-contracts";

test("cloud installation stages only local material and atomically activates the proven relay identity", context => {
  const { identity, paths, repository } = fixture(context, "cloud_install");
  const target = { origin: "https://cloud.example.test", installId: "install_cloud" };
  const validate = (origin: string) => assert.equal(origin, target.origin);
  assert.throws(() => identity.prepareCloudInstallClaim({ ...target, origin: "https://other.test" }, validate));
  assert.equal(repository.access.listOperations().length, 0);
  const pending = identity.prepareCloudInstallClaim(target, validate)!;
  const digest = (input: Buffer | string) => `sha256:${crypto.createHash("sha256").update(input).digest("base64url")}`;
  assert.equal(pending.fingerprint, digest(Buffer.from(pending.hello.publicKey, "base64url")));
  const challenge = { sessionId: "req_cloud", nonce: crypto.randomBytes(32).toString("base64url"), context: digest("context"),
    expiresAt: new Date(Date.now() + 60_000).toISOString() };
  const proof = pending.prove(challenge);
  const key = crypto.createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: pending.hello.publicKey } });
  assert.ok(crypto.verify(null, Buffer.from(cloudNodeInstallSigningInput(target.origin, pending.hello, challenge)), key, Buffer.from(proof.signature, "base64url")));
  assert.equal(identity.cloudRelayBinding(), undefined);
  assert.throws(() => identity.prepareInstallClaim(target));
  assert.deepEqual(repository.access.listOperations(["prepared", "remote-accepted"]), []);
  for (const secret of [challenge.nonce, challenge.context, proof.signature]) assert.ok(!JSON.stringify(repository.access.listOperations()).includes(secret));
  const restarted = new NodeAgentIdentityService(paths, repository.access);
  const recovered = restarted.prepareCloudInstallClaim(target, validate)!;
  assert.deepEqual(recovered.hello, pending.hello);
  const next = restarted.prepareCloudInstallClaim({ ...target, installId: "install_next" }, validate)!;
  assert.equal(next.fingerprint, pending.fingerprint);
  assert.equal(next.hello.credentialHash, pending.hello.credentialHash);
  const approval = { status: "approved", serviceOrigin: target.origin, accountId: "acct_one", nodeHandle: "nrh_one_node",
    serviceSigningKey: { kid: "kid_one", publicKey: crypto.randomBytes(32).toString("base64url") }, credentialExpiresAt: "2099-01-01T00:00:00Z" };
  assert.equal(recovered.approve(approval), false);
  assert.equal(next.approve({ ...approval, serviceOrigin: "https://replacement.test" }), false);
  assert.equal(next.approve({ ...approval, credentialExpiresAt: new Date(0).toISOString() }), false);
  assert.equal(next.approve(approval), true);
  const binding = restarted.cloudRelayBinding()!;
  assert.equal(digest(binding.credential), pending.hello.credentialHash);
  assert.equal(binding.relayPublicKey, pending.hello.publicKey);
  assert.equal(binding.cloudOriginMode, "pinned");
  assert.deepEqual(binding.pairedControlPlaneIds, []);
  assert.deepEqual(restarted.listControlPlanePairings(), []);
  assert.deepEqual(repository.access.listOperations(), []);
  assert.equal(restarted.prepareCloudInstallClaim({ ...target, origin: "http://bad.test" }, validate), undefined);
});

test("pending direct install survives restart without exposing any usable pairing or transient challenge", (context) => {
  const { paths, repository, identity } = fixture(context, "claim_restart");
  const target = { origin: "https://control.example.test", installId: "install_one" };
  assert.equal(identity.prepareInstallClaim({ origin: target.origin }), undefined);
  assert.equal(repository.access.listOperations().length, 0);
  assert.throws(() => identity.prepareInstallClaim({ ...target, origin: "http://control.example.test" }));
  const prepared = identity.prepareInstallClaim(target)!;
  const challenge = { nonce: crypto.randomBytes(32).toString("base64url"), sessionId: "session_once", expiresAt: new Date(Date.now() + 60_000).toISOString() };
  const original = prepared.prove(challenge);
  assert.equal(verifyNodeInstallProof({ origin: target.origin, hello: prepared.hello, challenge }, original), true);
  const record = JSON.stringify(repository.access.listOperations());
  for (const material of [challenge.nonce, challenge.sessionId, original.signature]) assert.equal(record.includes(material), false);
  assert.deepEqual(identity.listControlPlanePairings(), []);
  assert.equal(identity.resolvedControlPlaneAccess().hasPersistedAccess, false);
  const restarted = new NodeAgentIdentityService(paths, repository.access);
  assert.throws(() => restarted.prepareInstallClaim({ ...target, origin: "https://replacement.example.test" }));
  const recovered = restarted.prepareInstallClaim(target)!;
  assert.equal(recovered.fingerprint, prepared.fingerprint);
  assert.equal(recovered.prove(challenge).keyId, original.keyId);
  assert.equal(recovered.prove(challenge).secret, original.secret);
  assert.equal(recovered.approve(), true);
  assert.equal(prepared.approve(), false);
  assert.equal(restarted.prepareInstallClaim({ origin: "http://untrusted", installId: "replacement" }), undefined);
  assert.equal(restarted.resolvedControlPlaneAccess().connections[0].pairing?.keyId, original.keyId);
  assert.equal(repository.access.listOperations().length, 0);
});

test("reissuing an install ID fences the old attempt without rotating an unacknowledged pairing", (context) => {
  const { identity, repository, paths } = fixture(context, "claim_reissue");
  const target = { origin: "https://control.example.test", installId: "install_first" };
  const first = identity.prepareInstallClaim(target)!;
  const challenge = { nonce: crypto.randomBytes(32).toString("base64url"), sessionId: "session_one", expiresAt: new Date(Date.now() + 60_000).toISOString() };
  const original = first.prove(challenge);
  const restarted = new NodeAgentIdentityService(paths, repository.access);
  const replacement = restarted.prepareInstallClaim({ ...target, installId: "install_second" })!;
  assert.equal(first.approve(), false);
  first.discard();
  assert.equal(replacement.active(), true);
  assert.equal(replacement.fingerprint, first.fingerprint);
  assert.equal(replacement.hello.nodeId, first.hello.nodeId);
  const proof = replacement.prove(challenge);
  assert.equal(proof.keyId, original.keyId);
  assert.equal(proof.secret, original.secret);
  assert.equal(proof.pairedAt, original.pairedAt);
  assert.equal(verifyNodeInstallProof({ origin: target.origin, hello: first.hello, challenge }, proof), false);
  const recovered = restarted.prepareInstallClaim(target)!;
  assert.equal(replacement.approve(), false);
  assert.deepEqual(recovered.prove(challenge), original);
  assert.equal(repository.access.listOperations().length, 1);
});

test("v0.0.77 recovery cannot see pending install material as a staged connection", (context) => {
  const { identity, repository, paths } = fixture(context, "claim_downgrade");
  const target = { origin: "https://control.example.test", installId: "install_pending" };
  const claim = identity.prepareInstallClaim(target)!;
  const [operation] = repository.access.listOperations();
  assert.deepEqual(repository.access.listOperations(["prepared", "remote-accepted"]), []);
  repository.access.putOperation({ ...operation, phase: "prepared" });
  const resumed = new NodeAgentIdentityService(paths, repository.access);
  assert.deepEqual(repository.access.listOperations(["prepared", "remote-accepted"]), []);
  assert.equal(resumed.prepareInstallClaim(target)?.fingerprint, claim.fingerprint);
  assert.deepEqual(resumed.listControlPlaneConnections(), []);
  assert.deepEqual(resumed.listControlPlanePairings(), []);
});

test("a replaced identity or a legacy pairing prevents a pending install from activating", (context) => {
  const { identity, database } = fixture(context, "claim_replace");
  const target = { origin: "https://control.example.test", installId: "install_old" };
  const claim = identity.prepareInstallClaim(target)!;
  assert.throws(() => identity.resolveNodeId("node_replaced"), { code: "NODE_AGENT_IDENTITY_MISMATCH" });
  database.client.exec("DELETE FROM na_node_identity");
  assert.throws(() => identity.prepareInstallClaim(target));
  assert.equal(claim.approve(), false);
  claim.discard();
  const next = identity.prepareInstallClaim({ ...target, installId: "install_new" })!;
  const legacy = identity.commitControlPlaneConnection(identity.stageControlPlaneConnection({ url: "https://other.example.test" }));
  assert.equal(next.approve(), false);
  assert.equal(identity.prepareInstallClaim(target), undefined);
  assert.deepEqual(identity.listControlPlaneConnections().map((entry) => entry.id), [legacy.connection.id]);
});

function fixture(t: test.TestContext, name: string) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `task-handoff-access-${name}-`));
  const paths = nodeAgentStorePaths(dataDir);
  const database = openNodeAgentDatabaseSync(paths);
  const repository = createNodeAgentRepository(database);
  t.after(async () => {
    await repository.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const identity = new NodeAgentIdentityService(paths, repository.access);
  identity.resolveNodeId(`node_${name}`);
  return { paths, repository, identity, database };
}

test("prepared Control Plane connection operation rolls back on restart", (t) => {
  const { paths, repository, identity } = fixture(t, "prepared_recovery");
  const existing = identity.commitControlPlaneConnection(identity.stageControlPlaneConnection({
    url: "https://control.example.test/",
    name: "Existing",
  }));
  const staged = identity.stageControlPlaneConnection({
    url: "https://control.example.test",
    name: "Replacement",
  });
  assert.equal(repository.access.listOperations()[0].phase, "prepared");
  assert.equal(identity.listControlPlaneConnections()[0].id, staged.connection.id);

  const restarted = new NodeAgentIdentityService(paths, repository.access);
  assert.deepEqual(restarted.listControlPlaneConnections().map((record) => record.id), [existing.connection.id]);
  assert.deepEqual(restarted.listControlPlanePairings().map((record) => record.keyId), [existing.pairing.keyId]);
  assert.deepEqual(repository.access.listOperations(), []);
});

test("remote-accepted Control Plane connection operation completes on restart", (t) => {
  const { paths, repository, identity } = fixture(t, "accepted_recovery");
  const staged = identity.stageControlPlaneConnection({
    url: "https://control.example.test/",
    name: "Accepted",
  });
  identity.markControlPlaneConnectionRemoteAccepted(staged);
  assert.equal(repository.access.listOperations()[0].phase, "remote-accepted");

  const restarted = new NodeAgentIdentityService(paths, repository.access);
  assert.deepEqual(restarted.listControlPlaneConnections().map((record) => record.id), [staged.connection.id]);
  assert.deepEqual(restarted.listControlPlanePairings().map((record) => record.keyId), [staged.pairing.keyId]);
  assert.deepEqual(repository.access.listOperations(), []);
});

test("pairing invites are process-memory-only and never enter SQLite", (t) => {
  const { paths, repository, identity } = fixture(t, "invite_memory");
  const invite = identity.createPairingInvite({ expiresInMs: 60_000 });
  const tokenHash = crypto.createHash("sha256").update(invite.token).digest("hex");
  const persistedText = [
    ...repository.access.listOperations().map((record) => JSON.stringify(record)),
    JSON.stringify(repository.access.readIdentity()),
  ].join("\n");
  assert.equal(persistedText.includes(invite.token), false);
  assert.equal(persistedText.includes(tokenHash), false);

  const restarted = new NodeAgentIdentityService(paths, repository.access);
  assert.throws(
    () => restarted.completePairingInvite({ joinToken: invite.token }),
    (error: any) => error.code === "NODE_AGENT_PAIRING_INVITE_INVALID",
  );
});

test("cloud relay pairing keeps its transport id while binding the local identity", (t) => {
  const { paths, repository, identity } = fixture(t, "canonical_identity");
  const cloudInvite = identity.createPairingInvite({ expiresInMs: 60_000 });
  const cloud = identity.completePairingInvite({ joinToken: cloudInvite.token, controlPlaneId: "cp_cloud" });
  const directInvite = identity.createPairingInvite({ expiresInMs: 60_000 });
  const direct = identity.completePairingInvite({ joinToken: directInvite.token, controlPlaneId: "control_plane_local" });

  const bound = identity.bindCurrentControlPlanePairingIdentity(cloud.keyId, "control_plane_local");

  assert.equal(bound.id, "cp_cloud");
  assert.equal("canonicalControlPlaneId" in bound, false);
  assert.equal(
    repository.access.readIdentity()?.controlPlanePairings?.find((record) => record.keyId === cloud.keyId)?.canonicalControlPlaneId,
    "control_plane_local",
  );
  assert.equal(identity.listControlPlanePairings().some((record) => "canonicalControlPlaneId" in record), false);
  assert.equal(identity.canonicalControlPlaneIdForKey(cloud.keyId), "control_plane_local");
  assert.equal(identity.canonicalControlPlaneIdForKey(direct.keyId), "control_plane_local");
  // Cloud trust still uses the Coordinator-issued transport identity.
  assert.equal(identity.resolveControlPlaneAuthority(cloud.keyId)?.controlPlaneId, "cp_cloud");
  assert.deepEqual(
    identity.listControlPlanePairings().map((record) => record.keyId).sort(),
    [cloud.keyId, direct.keyId].sort(),
  );

  const replaced = identity.saveCloudRelayPairing({
    controlPlaneId: "cp_cloud",
    keyId: "key_relay_reconnected",
    secret: crypto.randomBytes(32).toString("base64url"),
  });
  assert.equal(replaced.id, "cp_cloud");
  assert.equal(replaced.canonicalControlPlaneId, "control_plane_local");

  const restarted = new NodeAgentIdentityService(paths, repository.access);
  assert.equal(restarted.canonicalControlPlaneIdForKey("key_relay_reconnected"), "control_plane_local");
  assert.equal(restarted.resolveControlPlaneAuthority("key_relay_reconnected")?.controlPlaneId, "cp_cloud");
  assert.ok(restarted.listControlPlanePairings().some((record) => record.keyId === direct.keyId));
});

test("normalized URL replacement is unique and protects its pairing", (t) => {
  const { identity } = fixture(t, "url_unique");
  const first = identity.commitControlPlaneConnection(identity.stageControlPlaneConnection({ url: "https://control.example.test/" }));
  const replacement = identity.commitControlPlaneConnection(identity.stageControlPlaneConnection({ url: "https://control.example.test" }));
  assert.deepEqual(identity.listControlPlaneConnections().map((record) => record.id), [replacement.connection.id]);
  assert.equal(identity.listControlPlanePairings().some((record) => record.keyId === first.pairing.keyId), false);
  assert.throws(
    () => identity.deleteControlPlanePairing(replacement.pairing.keyId),
    (error: any) => error.code === "NODE_AGENT_PAIRING_IN_USE",
  );
});
