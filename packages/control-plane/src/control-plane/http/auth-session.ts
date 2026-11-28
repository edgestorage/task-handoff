import type { FastifyRequest } from "fastify";
import {
  ControlPlaneCurrentAuthorizationSchema,
  type ControlPlaneCurrentAuthorization,
} from "@task-handoff/protocol/control-plane-access";
import type { ControlPlaneAuth } from "../auth/service.ts";
import { cloudAccountAuthorization, type ControlPlaneUserAuthorizationContext } from "../auth/authorization.ts";
import type { ControlPlaneSessionClientType } from "../auth/user-authentication.ts";
import { controlPlaneRequestActor, controlPlaneRequestActorSource } from "./request-actor.ts";

type AuthSessionCredential = {
  token?: string;
  clientTypes?: readonly ControlPlaneSessionClientType[];
};

function managedInstanceAuthorization(actor: ControlPlaneUserAuthorizationContext): ControlPlaneCurrentAuthorization {
  return ControlPlaneCurrentAuthorizationSchema.parse({
    userId: actor.userId,
    identityId: actor.identityId,
    roleIds: actor.roleIds,
    permissionIds: actor.permissionIds,
    nodeScope: actor.nodeScope,
    instanceScope: actor.instanceScope,
    authorizationRevision: actor.authorizationRevision,
  });
}

/**
 * Project the effective request principal for session introspection. A managed
 * instance request is authorized by the Control Plane's durable instance
 * approval, not by a CLI bearer token, but `whoami` must still report the
 * approver whose permissions are actually being enforced.
 */
export async function controlPlaneAuthSession(
  request: FastifyRequest,
  auth: ControlPlaneAuth,
  credential: AuthSessionCredential,
  remoteAddress?: string,
) {
  const actor = controlPlaneRequestActor(request);
  if (actor?.type === "cloud-account") {
    return { ...await auth.state(), authenticated: true, authorization: cloudAccountAuthorization(actor) };
  }
  if (actor?.type === "user" && controlPlaneRequestActorSource(request) === "managed-instance") {
    return {
      ...await auth.state(),
      authenticated: true,
      user: await auth.users.summary(actor.userId),
      authorization: managedInstanceAuthorization(actor),
      requiresPasswordChange: actor.requiresPasswordChange,
    };
  }
  return auth.currentSession(credential.token, credential.clientTypes, { remoteAddress });
}
