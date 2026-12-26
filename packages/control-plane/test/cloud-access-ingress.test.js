import assert from "node:assert/strict";
import test from "node:test";
import { cloudUserAccess } from "../src/control-plane/auth/cloud-user-access.ts";

const owner = { bindingId: "binding_a", accountId: "acct_one", ownerAccountId: "acct_one", accessMode: "owner", cloudAccessRoleId: "role_admin" };
const shared = { ...owner, accountId: "acct_two", accessMode: "shared", shareGrantId: "share_one", cloudAccessRoleId: "role_viewer" };

function fixture() {
  const binding = { bindingId: owner.bindingId, accountId: owner.accountId, bindingRevision: 4, status: "active", scopes: { deviceAccess: true }, userId: "user_one" };
  const grant = { roleIds: ["custom", "operator"], permissionIds: ["instances:interactive"], authorizationRevision: 3,
    nodeScope: { kind: "selected", nodeIds: ["node_one"] }, instanceScope: { kind: "selected", instanceIds: ["instance_one"] } };
  const database = { cloudDeviceTrust: { getPin: async id => ({ ...shared, id, status: id === "active" ? "active" : "revoked" }) } };
  const access = cloudUserAccess({ snapshot: () => binding, ownerUserId: () => binding.userId }, {
    async authorization(userId, repository) {
      assert.equal(repository, database);
      if (grant.disabled) throw Object.assign(new Error("disabled"), { code: "CONTROL_PLANE_USER_DISABLED" });
      return { userId, ...grant };
    },
  }, database);
  return { access, binding, grant };
}

test("owner and grantee use the same current binding user, never either ticket role", async () => {
  const { access, grant } = fixture();
  for (const context of [owner, shared]) assert.deepEqual(await access.resolve(context), { userId: "user_one", ...grant });
  Object.assign(grant, { permissionIds: ["instances:read"], roleIds: ["reader"], authorizationRevision: 4 });
  assert.deepEqual((await access.forDevice("active")).access, { userId: "user_one", ...grant });
  grant.disabled = true;
  for (const context of [owner, shared]) await assert.rejects(access.resolve(context), { code: "CONTROL_PLANE_USER_DISABLED" });
});

test("invalid device, binding, owner and share contexts cannot supply a user", async () => {
  const { access, binding } = fixture();
  const denied = { code: "CLOUD_USER_BINDING_INACTIVE" };
  await assert.rejects(access.forDevice("revoked"), denied);
  await assert.rejects(access.resolve(shared, undefined, 3), denied);
  for (const context of [{ ...shared, shareGrantId: undefined }, { ...shared, accountId: owner.accountId },
    { ...owner, accountId: shared.accountId }, { ...shared, bindingId: "other" }, { ...shared, ownerAccountId: "other" }]) {
    await assert.rejects(access.resolve(context), denied);
  }
  for (const overrides of [{ userId: undefined }, { status: "revoked" }, { originConflict: {} }, { scopes: { deviceAccess: false } }]) {
    const initial = { ...binding };
    Object.assign(binding, overrides);
    await assert.rejects(access.resolve(shared), denied);
    Object.assign(binding, initial, { originConflict: undefined });
  }
});
