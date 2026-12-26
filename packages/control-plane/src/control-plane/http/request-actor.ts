import type { FastifyRequest } from "fastify";
import { isInteractiveActor, type ControlPlaneActor } from "../auth/authorization.ts";

const actors = new WeakMap<FastifyRequest, ControlPlaneActor>();
const actorSources = new WeakMap<FastifyRequest, ControlPlaneRequestActorSource>();

export type ControlPlaneRequestActorSource = "managed-instance";

export function setControlPlaneRequestActor(
  request: FastifyRequest,
  actor: ControlPlaneActor,
  options: { source?: ControlPlaneRequestActorSource } = {},
) {
  actors.set(request, actor);
  if (options.source) actorSources.set(request, options.source);
  else actorSources.delete(request);
}

export function controlPlaneRequestActor(request: FastifyRequest) {
  return actors.get(request);
}

export function requireUserActor(request: FastifyRequest) {
  const actor = actors.get(request);
  if (isInteractiveActor(actor) && actor.userId) return actor;
  throw Object.assign(new Error("A signed-in Control Plane user is required."), { statusCode: 401, code: "CONTROL_PLANE_AUTH_REQUIRED" });
}

export function controlPlaneRequestActorSource(request: FastifyRequest) {
  return actorSources.get(request);
}
