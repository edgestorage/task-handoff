import assert from "node:assert/strict";
import test from "node:test";
import { nodePublicationAction } from "../src/control-plane/cloud-connectivity/node-publication.ts";

const bound = { bound: true, channels: [], accountId: "owner", nodeHandle: "old" };

test("only an explicit confirmation of this binding and destination permits replacement", () => {
  const replacement = { expectedNodeHandle: "old", targetAccountId: "other" };
  for (const rebindRequired of [true, false]) {
    assert.equal(nodePublicationAction({ ...bound, rebindRequired }, "other", replacement), "replace");
  }
  assert.throws(() => nodePublicationAction(bound, "new", replacement), { code: "CLOUD_NODE_BINDING_CHANGED" });
  assert.throws(() => nodePublicationAction({ ...bound, nodeHandle: "new" }, "other", replacement), { code: "CLOUD_NODE_BINDING_CHANGED" });
  assert.throws(() => nodePublicationAction({ ...bound, bound: false }, "other", replacement), { code: "CLOUD_NODE_BINDING_CHANGED" });
});

test("same-account publication only reuses a usable binding", () => {
  assert.equal(nodePublicationAction({ bound: false, channels: [] }, "owner"), "bind");
  assert.equal(nodePublicationAction(bound, "owner"), "reuse");
  const expired = { ...bound, credentialExpiresAt: "2020-01-01T00:00:00.000Z" };
  assert.throws(() => nodePublicationAction(expired, "owner"), { code: "CLOUD_NODE_BINDING_HANDLE_UNAVAILABLE" });
  assert.equal(nodePublicationAction({ ...expired, rebindRequired: true }, "owner"), "bind");
});

test("credential rejection never authorizes a transfer to another or unknown account", () => {
  for (const rebindRequired of [false, true]) {
    for (const accountId of ["other", undefined]) {
      assert.throws(() => nodePublicationAction({ ...bound, rebindRequired }, accountId), { code: "CLOUD_NODE_BOUND_TO_ANOTHER_ACCOUNT" });
    }
  }
});
