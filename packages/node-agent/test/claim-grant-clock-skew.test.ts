import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { OfficialAudience, RELAY_FRAMING_PROTOCOL_VERSION, canonicalJson } from "@task-handoff/cloud-contracts";
import { verifyNodeRelayClaimGrant } from "../src/cloud-relay/claim-grant.ts";

function signedGrant(overrides: Record<string, unknown> = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const kid = "cloud_signing_key";
  const issuerId = "issuer_cloud";
  const protectedHeader = Buffer.from(JSON.stringify({ alg: "EdDSA", purpose: "node-relay-claim-grant", kid, issuer: issuerId })).toString("base64url");
  const payload = {
    protocolVersion: RELAY_FRAMING_PROTOCOL_VERSION,
    audience: OfficialAudience.RelayNodeClaimGrant,
    grantId: "grant_node_a",
    allocationId: "allocation_node_a",
    nodeHandle: "nrh_node_a",
    controlPlaneId: "control_plane_a",
    accountId: "account_a",
    ownerAccountId: "account_a",
    accessMode: "owner",
    bindingId: "binding_a",
    bindingRevision: 1,
    relayId: "relay_a",
    relayRegion: "eu-west",
    relayUrl: "wss://relay.example.test/connect",
    nonce: "n".repeat(32),
    issuedAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    expiresAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
    ...overrides,
  };
  const body = Buffer.from(canonicalJson(payload)).toString("base64url");
  const signature = crypto.sign(null, Buffer.from(`${protectedHeader}.${body}`), privateKey).toString("base64url");
  return {
    grant: { ...payload, signature: `${issuerId}.${protectedHeader}.${signature}` },
    trust: { kid, publicKey: String(publicKey.export({ format: "jwk" }).x) },
  };
}

test("claim grants leave freshness to the issuing cloud instead of the node wall clock", () => {
  const future = signedGrant();
  assert.equal(verifyNodeRelayClaimGrant(future).allocationId, "allocation_node_a");

  const past = signedGrant({
    issuedAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
    expiresAt: new Date(Date.now() - 60 * 60_000).toISOString(),
  });
  assert.equal(verifyNodeRelayClaimGrant(past).allocationId, "allocation_node_a");
});

test("claim grants still require the pinned key, header and signature", () => {
  const signed = signedGrant();
  const tampered = { ...signed.grant, nodeHandle: "nrh_other" };
  assert.throws(() => verifyNodeRelayClaimGrant({ grant: tampered, trust: signed.trust }), { code: "NODE_RELAY_CLAIM_GRANT_SIGNATURE_INVALID" });
  assert.throws(() => verifyNodeRelayClaimGrant({ grant: signed.grant, trust: { ...signed.trust, kid: "other_key" } }), { code: "NODE_RELAY_CLAIM_GRANT_UNTRUSTED" });
});
