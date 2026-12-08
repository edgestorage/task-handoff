import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { registerTriggerRoutes } from "../src/control-plane/http/trigger-routes.ts";
import { setControlPlaneRequestActor } from "../src/control-plane/http/request-actor.ts";
import { routeAuthorization } from "../src/control-plane/http/cloud-relay-authorization.ts";
import { permissionForControlPlaneOperation } from "../src/control-plane/auth/authorization.ts";

test("session trigger proxy mutations audit the real actor and route instance", async () => {
  const audit = [];
  const app = Fastify();
  const actor = {
    type: "cloud-account",
    accountId: "account-a",
    ownerAccountId: "account-owner",
    ownerUserId: "user-owner",
    deviceSessionId: "device-session",
    bindingId: "binding-a",
    bindingRevision: 1,
    accessMode: "shared",
    accessRoleId: "role-operator",
    roleIds: ["role_operator"],
    permissionIds: ["triggers:manage"],
    nodeScope: { kind: "all" },
    authorizationRevision: 1,
  };
  app.addHook("onRequest", async (request) => setControlPlaneRequestActor(request, actor));
  registerTriggerRoutes({
    app,
    events: { publish() {} },
    auth: { users: { store: { audit: { put: async (record) => audit.push(record) } } } },
    service: {
      async createSessionTrigger(instanceId, sessionId) {
        assert.equal(instanceId, "instance-a");
        assert.equal(sessionId, "session-a");
        return { trigger: { sessionTriggerId: "stg_one" }, created: true };
      },
      async updateSessionTrigger() {
        return { sessionTriggerId: "stg_one" };
      },
      async applySessionTriggerTemplate() {
        return { trigger: { sessionTriggerId: "stg_applied" }, created: true };
      },
      async removeSessionTrigger() {
        return { deleted: true };
      },
      async cancelSessionTrigger() {
        return { sessionTriggerId: "stg_one" };
      },
      async runSessionTrigger() {
        return { trigger: { sessionTriggerId: "stg_one" }, run: { runId: "run_one" } };
      },
    },
  });

  const created = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance-a/ai-sessions/session-a/triggers",
    payload: { name: "Watcher" },
  });
  assert.equal(created.statusCode, 200);
  const updated = await app.inject({
    method: "PATCH",
    url: "/api/controlled-instances/instance-a/ai-sessions/session-a/triggers/stg_one",
    payload: { name: "Watcher v2" },
  });
  assert.equal(updated.statusCode, 200);
  const applied = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance-a/ai-sessions/session-a/triggers/apply",
    payload: { templateId: "tpl_one", target: { type: "ai-session", aiSessionId: "session-a" } },
  });
  assert.equal(applied.statusCode, 200);
  const cancelled = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance-a/ai-sessions/session-a/triggers/stg_one/cancel",
  });
  assert.equal(cancelled.statusCode, 200);
  const run = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance-a/ai-sessions/session-a/triggers/stg_one/run",
    payload: {},
  });
  assert.equal(run.statusCode, 200);
  const removed = await app.inject({
    method: "DELETE",
    url: "/api/controlled-instances/instance-a/ai-sessions/session-a/session-triggers/stg_one",
  });
  assert.equal(removed.statusCode, 200);

  assert.deepEqual(audit.map((entry) => ({
    action: entry.action,
    actorUserId: entry.actorUserId,
    targetType: entry.targetType,
    targetId: entry.targetId,
    instanceId: entry.details.instanceId,
    sessionId: entry.details.sessionId,
    accountId: entry.details.accountId,
    accessMode: entry.details.accessMode,
  })), [
    {
      action: "session-trigger.create",
      actorUserId: "user-owner",
      targetType: "session-trigger",
      targetId: "stg_one",
      instanceId: "instance-a",
      sessionId: "session-a",
      accountId: "account-a",
      accessMode: "shared",
    },
    {
      action: "session-trigger.update",
      actorUserId: "user-owner",
      targetType: "session-trigger",
      targetId: "stg_one",
      instanceId: "instance-a",
      sessionId: "session-a",
      accountId: "account-a",
      accessMode: "shared",
    },
    {
      action: "session-trigger.apply-template",
      actorUserId: "user-owner",
      targetType: "session-trigger",
      targetId: "stg_applied",
      instanceId: "instance-a",
      sessionId: "session-a",
      accountId: "account-a",
      accessMode: "shared",
    },
    {
      action: "session-trigger.cancel",
      actorUserId: "user-owner",
      targetType: "session-trigger",
      targetId: "stg_one",
      instanceId: "instance-a",
      sessionId: "session-a",
      accountId: "account-a",
      accessMode: "shared",
    },
    {
      action: "session-trigger.run",
      actorUserId: "user-owner",
      targetType: "session-trigger",
      targetId: "stg_one",
      instanceId: "instance-a",
      sessionId: "session-a",
      accountId: "account-a",
      accessMode: "shared",
    },
    {
      action: "session-trigger.delete",
      actorUserId: "user-owner",
      targetType: "session-trigger",
      targetId: "stg_one",
      instanceId: "instance-a",
      sessionId: "session-a",
      accountId: "account-a",
      accessMode: "shared",
    },
  ]);
  await app.close();
});

test("trigger routes split session execution, template read, and template administration permissions", () => {
  const cases = [
    ["GET", "/api/controlled-instances/instance-a/ai-sessions/session-a/triggers", "triggers:read", "trigger-deployment"],
    ["POST", "/api/controlled-instances/instance-a/ai-sessions/session-a/triggers", "triggers:manage", "trigger-deployment"],
    ["GET", "/api/trigger-templates", "triggers:read", "trigger-template"],
    ["POST", "/api/trigger-templates", "settings:manage", "trigger-template"],
    ["POST", "/api/trigger-templates/tpl_one/propagate", "settings:manage", "trigger-template"],
    ["GET", "/api/triggers", "triggers:read", "trigger-template"],
  ];
  for (const [method, url, permission, resourceType] of cases) {
    const authorization = routeAuthorization(method, url);
    assert.equal(authorization.resource.type, resourceType, `${method} ${url}`);
    assert.equal(permissionForControlPlaneOperation(authorization.action, authorization.resource.type), permission, `${method} ${url}`);
  }
});
