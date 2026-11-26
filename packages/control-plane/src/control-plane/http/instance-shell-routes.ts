import type { FastifyInstance, FastifyRequest } from "fastify";
import { INSTANCE_SHELL_WEBSOCKET_SUBPROTOCOL } from "@task-handoff/protocol/instance-shell";
import { supportsControlledInstanceShell } from "@task-handoff/protocol/control-plane";
import type { ControlPlaneService } from "../application/service.ts";
import { assertCan, instanceScopeAllows, type ControlPlaneActor } from "../auth/authorization.ts";
import type { AuthorizationConnectionRegistry } from "../auth/authorization-connections.ts";
import type { ControlPlaneEventBus } from "../events/bus.ts";
import { assertRequestInstanceVisible } from "./access-projection.ts";
import { IdParamsSchema } from "./route-params.ts";
import { controlPlaneRequestActor } from "./request-actor.ts";

export type RegisterInstanceShellRoutesOptions = {
  app: FastifyInstance;
  service: ControlPlaneService;
  authorizationConnections: AuthorizationConnectionRegistry;
  events: ControlPlaneEventBus;
  sessions?: InstanceShellSessionManager;
};

type ShellSocket = {
  readyState: number;
  OPEN: number;
  close: (code?: number, reason?: string) => void;
  on: (event: "close", listener: () => void) => void;
};

export const INSTANCE_SHELL_ROUTE_PATH = "/api/controlled-instances/:id/shell";

export class InstanceShellSessionManager {
  private readonly connections = new Map<ShellSocket, string>();
  private readonly service: ControlPlaneService;
  private readonly authorizationConnections: AuthorizationConnectionRegistry;

  constructor(service: ControlPlaneService, authorizationConnections: AuthorizationConnectionRegistry, events: ControlPlaneEventBus) {
    this.service = service;
    this.authorizationConnections = authorizationConnections;
    events.on((event) => {
      if (!["instance.stopped", "instance.deleted", "instance.restarted"].includes(event.type)) return;
      const payload = event.payload && typeof event.payload === "object" ? event.payload as Record<string, unknown> : {};
      if (typeof payload.instanceId === "string") this.closeInstance(payload.instanceId);
    });
  }

  async authorize(actor: ControlPlaneActor, instanceId: string) {
    const instance = await this.service.requireControlledInstance(instanceId, true);
    if ((actor.type === "user" || actor.type === "cloud-account")
      && !instanceScopeAllows(actor.nodeScope, actor.instanceScope, instanceId, instance.nodeId)) {
      throw Object.assign(new Error("The requested resource is not visible."), {
        statusCode: 404,
        code: "CONTROL_PLANE_RESOURCE_NOT_VISIBLE",
      });
    }
    assertCan(actor, "interactive-access", { type: "instance", id: instanceId, instanceId, nodeId: instance.nodeId });
    if (!supportsControlledInstanceShell(instance.capabilities)) {
      throw Object.assign(new Error("The controlled instance does not support Instance Shell."), {
        statusCode: 409,
        code: "INSTANCE_SHELL_UNSUPPORTED",
      });
    }
    return instance;
  }

  async proxy(actor: ControlPlaneActor, instanceId: string, socket: ShellSocket) {
    let releaseAuthorization: (() => void) | undefined;
    try {
      await this.authorize(actor, instanceId);
      if (actor.type === "user") {
        releaseAuthorization = this.authorizationConnections.track(
          { userId: actor.userId, authorizationRevision: actor.authorizationRevision },
          () => socket.close(4001, "Authorization changed."),
        );
      } else if (actor.type === "cloud-account" && actor.ownerUserId && actor.ownerAuthorizationRevision !== undefined) {
        releaseAuthorization = this.authorizationConnections.track(
          { userId: actor.ownerUserId, authorizationRevision: actor.ownerAuthorizationRevision },
          () => socket.close(4001, "Authorization changed."),
        );
      }
      this.connections.set(socket, instanceId);
      socket.on("close", () => {
        this.connections.delete(socket);
        releaseAuthorization?.();
      });
      await this.service.proxyInstanceWebSocket(instanceId, socket as never, "/api/internal/instance-shell", [INSTANCE_SHELL_WEBSOCKET_SUBPROTOCOL], {});
    } catch (error) {
      this.connections.delete(socket);
      releaseAuthorization?.();
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "INSTANCE_SHELL_UNAVAILABLE";
      socket.close(1008, code.slice(0, 123));
    }
  }

  private closeInstance(instanceId: string) {
    for (const [socket, currentInstanceId] of this.connections) {
      if (currentInstanceId === instanceId) socket.close(4001, "Instance lifecycle changed.");
    }
  }
}

export function registerInstanceShellRoutes({ app, service, authorizationConnections, events, sessions: providedSessions }: RegisterInstanceShellRoutesOptions) {
  const sessions = providedSessions ?? new InstanceShellSessionManager(service, authorizationConnections, events);
  const authorizedRequests = new WeakMap<FastifyRequest, { instanceId: string; actor: ControlPlaneActor }>();

  app.get(INSTANCE_SHELL_ROUTE_PATH, {
    websocket: true,
    preHandler: [
      async (request, reply) => {
        const protocols = (request.headers["sec-websocket-protocol"] || "")
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean);
        if (protocols.length !== 1 || protocols[0] !== INSTANCE_SHELL_WEBSOCKET_SUBPROTOCOL) {
          return reply.code(400).send({ error: { code: "INSTANCE_SHELL_PROTOCOL_ERROR", message: "Instance shell subprotocol is required." } });
        }
      },
      async (request) => {
        const { id } = IdParamsSchema.parse(request.params);
        const actor = controlPlaneRequestActor(request);
        if (!actor) throw Object.assign(new Error("Authentication is required."), { statusCode: 401, code: "CONTROL_PLANE_AUTH_REQUIRED" });
        await assertRequestInstanceVisible(service, request, id);
        await sessions.authorize(actor, id);
        authorizedRequests.set(request, { instanceId: id, actor });
      },
    ],
  }, async (socket, request) => {
    try {
      const authorization = authorizedRequests.get(request);
      if (!authorization) throw Object.assign(new Error("Instance Shell authorization was not completed."), { code: "INSTANCE_SHELL_UNAVAILABLE" });
      authorizedRequests.delete(request);
      const { instanceId: id, actor } = authorization;
      await sessions.proxy(actor, id, socket as unknown as ShellSocket);
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "INSTANCE_SHELL_UNAVAILABLE";
      socket.close(1008, code.slice(0, 123));
    }
  });
}
