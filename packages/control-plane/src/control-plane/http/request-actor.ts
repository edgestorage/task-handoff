import type { FastifyRequest } from "fastify";
import type { ControlPlaneActor } from "../auth/authorization.ts";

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

export function controlPlaneRequestActorSource(request: FastifyRequest) {
  return actorSources.get(request);
}
