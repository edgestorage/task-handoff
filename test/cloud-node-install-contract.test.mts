import assert from "node:assert/strict";
import { generateKeyPairSync, sign, verify } from "node:crypto";
import test from "node:test";
import {
  CLOUD_NODE_INSTALL_CAPABILITY, CloudNodeInstallChangedSchema, CloudNodeInstallRequestSchema,
  CloudNodeInstallResultSchema, CloudNodeInstallSnapshotSchema, cloudNodeInstallSigningInput,
  OutboundConnectionRegistrationResponseSchema, supportsCloudNodeInstall,
} from "../packages/cloud-contracts/src/index.ts";

const origin = "https://cloud.example.test";
const expiresAt = "2099-01-01T00:00:00.000Z";
const fingerprint = `sha256:${"A".repeat(43)}`;
const hello = { installId: "install_test", nodeId: "node_sample", publicKey: "A".repeat(43), credentialHash: fingerprint };
const challenge = { sessionId: "req_one", nonce: "B".repeat(43), context: fingerprint, expiresAt };

test("cloud installation is opt-in on the existing outbound registration", () => {
  const registered = { type: "registered", controlPlaneId: "cp_cloud", reportedControlPlaneId: "cp_local", leaseExpiresAt: expiresAt };
  const parse = (extra: object) => OutboundConnectionRegistrationResponseSchema.parse({ ...registered, ...extra });
  assert.equal(supportsCloudNodeInstall(parse({}).capabilities), false);
  assert.equal(supportsCloudNodeInstall(parse({ capabilities: ["future"] }).capabilities), false);
  assert.equal(supportsCloudNodeInstall(parse({ capabilities: ["future", CLOUD_NODE_INSTALL_CAPABILITY], future: 1 }).capabilities), true);
  assert.throws(() => parse({ capabilities: [false] }));
});

test("cloud management never accepts tenant authority or projects private identity", () => {
  const scope = { actorId: "user_actual", bindingId: "bnd_bound", bindingRevision: 3 };
  const request = { ...scope, action: "approve", installId: hello.installId, nodeId: hello.nodeId, fingerprint, expectedRevision: 2 };
  assert.deepEqual(CloudNodeInstallRequestSchema.parse({ ...request, accountId: "other", controlPlaneId: "cp_other" }), request);
  for (const extra of [{ bindingRevision: 0 }, { expectedRevision: 2.5 }, { actorId: "" }, { fingerprint: "short" }]) {
    assert.equal(CloudNodeInstallRequestSchema.safeParse({ ...request, ...extra }).success, false);
  }
  for (const unsafe of ["http://cloud.test", `${origin}/path`, "https://user@cloud.test", `${origin}?redirect=other`]) {
    assert.equal(CloudNodeInstallRequestSchema.safeParse({ ...scope, action: "create", origin: unsafe }).success, false);
  }
  const changed = { installId: hello.installId, revision: 2 };
  const candidate = { nodeId: hello.nodeId, fingerprint, online: true };
  const snapshot = { ...changed, status: "pending", expiresAt, candidates: [candidate] };
  assert.deepEqual(CloudNodeInstallSnapshotSchema.parse({ ...snapshot, candidates: [{ ...hello, ...candidate }], credential: "secret" }), snapshot);
  assert.deepEqual(CloudNodeInstallChangedSchema.parse(snapshot), changed);
  assert.throws(() => CloudNodeInstallSnapshotSchema.parse({ ...snapshot, status: "approved" }));
  const result = { status: "approved", accountId: "acct_one", nodeHandle: "nrh_example", serviceOrigin: origin,
    credentialExpiresAt: expiresAt, serviceSigningKey: { kid: "key_one", publicKey: hello.publicKey } };
  assert.deepEqual(CloudNodeInstallResultSchema.parse({ ...result, credential: "secret" }), result);
  assert.throws(() => CloudNodeInstallResultSchema.parse({ ...result, serviceSigningKey: undefined }));
});

test("cloud installation proof binds the service, intent, relay identity, credential and owner context", () => {
  const keys = generateKeyPairSync("ed25519");
  const input = (target = origin, identity = hello, session = challenge) => Buffer.from(cloudNodeInstallSigningInput(target, identity, session));
  const signature = sign(null, input(), keys.privateKey);
  assert.ok(verify(null, input(origin, Object.assign({ future: 1 }, hello)), keys.publicKey, signature));
  for (const changed of [input("https://other.test"), input(origin, { ...hello, installId: "install_other" }),
    input(origin, { ...hello, publicKey: challenge.nonce }), input(origin, { ...hello, nodeId: "node_another" }),
    input(origin, { ...hello, credentialHash: `sha256:${challenge.nonce}` }),
    input(origin, hello, { ...challenge, sessionId: "req_next" }), input(origin, hello, { ...challenge, context: `sha256:${challenge.nonce}` }),
    input(origin, hello, { ...challenge, expiresAt: "2098-12-31T00:00:00Z" })]) {
    assert.equal(verify(null, changed, keys.publicKey, signature), false);
  }
});
