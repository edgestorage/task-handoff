import assert from "node:assert/strict";
import test from "node:test";
import type { FastifyRequest } from "fastify";
import type { ControlPlaneUserAuthorizationContext } from "../src/control-plane/auth/authorization.ts";
import { controlPlaneAuthSession } from "../src/control-plane/http/auth-session.ts";
import { setControlPlaneRequestActor } from "../src/control-plane/http/request-actor.ts";

const actor: ControlPlaneUserAuthorizationContext = {
  type: "user",
  userId: "user_one",
  identityId: "identity_one",
  roleIds: ["role_admin"],
  permissionIds: ["instances:read", "instances:interactive"],
  nodeScope: { kind: "all" },
  instanceScope: { kind: "inherit-node-scope" },
  authorizationRevision: 7,
  requiresPasswordChange: false,
};

function fakeAuth() {
  let currentSessionCalls = 0;
  return {
    auth: {
      state: async () => ({ mode: "password", enabled: true, requiresBootstrap: false }),
      users: {
        summary: async (userId: string) => ({
          id: userId,
          displayName: "Approved User",
          primaryUsername: "approved",
          status: "active",
          createdAt: "2026-11-27T00:00:00.000Z",
          updatedAt: "2026-11-27T00:00:00.000Z",
        }),
      },
      currentSession: async () => {
        currentSessionCalls += 1;
        return { mode: "password", enabled: true, requiresBootstrap: false, authenticated: false };
      },
    },
    currentSessionCalls: () => currentSessionCalls,
  };
}

test("managed instance requests project the approved user into session introspection", async () => {
  const request = {} as FastifyRequest;
  const fake = fakeAuth();
  setControlPlaneRequestActor(request, actor, { source: "managed-instance" });

  const session = await controlPlaneAuthSession(request, fake.auth as never, {}, "127.0.0.1");

  assert.equal(fake.currentSessionCalls(), 0);
  assert.deepEqual(session, {
    mode: "password",
    enabled: true,
    requiresBootstrap: false,
    authenticated: true,
    user: {
      id: "user_one",
      displayName: "Approved User",
      primaryUsername: "approved",
      status: "active",
      createdAt: "2026-11-27T00:00:00.000Z",
      updatedAt: "2026-11-27T00:00:00.000Z",
    },
    authorization: {
      userId: "user_one",
      identityId: "identity_one",
      roleIds: ["role_admin"],
      permissionIds: ["instances:read", "instances:interactive"],
      nodeScope: { kind: "all" },
      instanceScope: { kind: "inherit-node-scope" },
      authorizationRevision: 7,
    },
    requiresPasswordChange: false,
  });
});

test("direct user requests still use the authoritative CLI or Web session", async () => {
  const request = {} as FastifyRequest;
  const fake = fakeAuth();
  setControlPlaneRequestActor(request, actor);

  const session = await controlPlaneAuthSession(request, fake.auth as never, {}, "127.0.0.1");

  assert.equal(fake.currentSessionCalls(), 1);
  assert.equal(session.authenticated, false);
});
