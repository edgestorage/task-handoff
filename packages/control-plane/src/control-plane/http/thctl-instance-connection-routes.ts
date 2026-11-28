import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER,
  THCTL_INSTANCE_CONNECTIONS_CONNECT_PATH,
  THCTL_INSTANCE_CONNECTIONS_DEFAULT_PATH,
  THCTL_INSTANCE_CONNECTIONS_SNAPSHOT_PATH,
  THCTL_INSTANCE_CONNECTIONS_USER_HEADER,
  ThctlInstanceConnectionDecisionSchema,
  ThctlInstanceConnectionDecisionResultSchema,
  ThctlInstanceConnectionConnectResultSchema,
  ThctlInstanceConnectionConnectSchema,
  ThctlInstanceConnectionDefaultResultSchema,
  ThctlInstanceConnectionDefaultSchema,
  ThctlInstanceConnectionRevokeResultSchema,
  ThctlInstanceConnectionRevokeSchema,
  ThctlInstanceConnectionSnapshotSchema,
  ThctlInstanceConnectionsChangedEventSchema,
  thctlInstanceConnectionDecisionPath,
  thctlInstanceConnectionRevokePath,
} from "@task-handoff/protocol/thctl-instance-connections";
import {
  supportsThctlInstanceConnections,
  supportsThctlInstanceActiveConnect,
  supportsThctlInstanceDefaultSelection,
} from "@task-handoff/protocol/control-plane";
import { createId } from "@task-handoff/runtime-shared/persistence/store";
import type { ControlPlaneService } from "../application/service.ts";
import type { ControlPlaneAuth } from "../auth/service.ts";
import type { AuthorizationConnectionRegistry } from "../auth/authorization-connections.ts";
import { assertCan, instanceScopeAllows, type ControlPlaneUserAuthorizationContext } from "../auth/authorization.ts";
import type { ControlPlaneEventBus } from "../events/bus.ts";
import type { ThctlInstanceConnectionChannel } from "../instances/thctl-instance-connection-channel.ts";
import { controlPlaneRequestActor } from "./request-actor.ts";
import {
  IdParamsSchema,
  InstanceThctlConnectionRequestParamsSchema,
  InstanceThctlConnectionRevokeParamsSchema,
} from "./route-params.ts";

export type RegisterThctlInstanceConnectionRoutesOptions = {
  app: FastifyInstance;
  service: ControlPlaneService;
  auth: ControlPlaneAuth;
  authorizationConnections: AuthorizationConnectionRegistry;
  events: Pick<ControlPlaneEventBus, "on">;
  channel?: ThctlInstanceConnectionChannel;
};

type ProxySocket = {
  on: (event: string, listener: (...args: unknown[]) => void) => void;
  send: (value: string) => void;
  ping?: () => void;
  close: (code?: number, reason?: string) => void;
  readyState: number;
  OPEN: number;
};

const LEGACY_EVENTS_KEEPALIVE_MS = 20_000;

function requireUserActor(request: FastifyRequest): ControlPlaneUserAuthorizationContext {
  const actor = controlPlaneRequestActor(request);
  if (actor?.type === "user") return actor;
  throw Object.assign(new Error("A signed-in Control Plane user is required."), {
    statusCode: 403,
    code: "THCTL_CONNECTION_USER_REQUIRED",
  });
}

function instanceHeaders(service: ControlPlaneService, actor: ControlPlaneUserAuthorizationContext, hasBody: boolean) {
  return {
    ...(hasBody ? { "content-type": "application/json" } : {}),
    [THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER]: service.proxyPrivateStore.controlPlaneId(),
    [THCTL_INSTANCE_CONNECTIONS_USER_HEADER]: actor.userId,
  };
}

async function revokeApprovedInstanceAuthorization(
  service: ControlPlaneService,
  app: FastifyInstance,
  instanceId: string,
  actor: ControlPlaneUserAuthorizationContext,
) {
  try {
    const headers = instanceHeaders(service, actor, false);
    const snapshot = ThctlInstanceConnectionSnapshotSchema.parse(
      await service.thctlInstanceConnectionsRequest(instanceId, THCTL_INSTANCE_CONNECTIONS_SNAPSHOT_PATH, {
        method: "GET",
        headers,
      }),
    );
    const controlPlaneId = service.proxyPrivateStore.controlPlaneId();
    const authorization = snapshot.connections.find((connection) => connection.controlPlaneId === controlPlaneId);
    if (!authorization) return;
    await service.thctlInstanceConnectionsRequest(instanceId, thctlInstanceConnectionRevokePath(controlPlaneId), {
      method: "DELETE",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        expectedGeneration: snapshot.generation,
        expectedAuthorizationRevision: authorization.authorizationRevision,
      }),
    });
  } catch (error) {
    app.log.warn(
      { error, instanceId },
      "managed thctl instance authorization could not be compensated after local activation failed",
    );
  }
}

async function auditConnection(
  auth: ControlPlaneAuth,
  app: FastifyInstance,
  input: {
    action: "approve" | "deny" | "revoke" | "default" | "connect";
    actorUserId: string;
    instanceId: string;
    targetId: string;
    details: Record<string, unknown>;
  },
) {
  try {
    await auth.users.store.audit.put({
      id: createId("uaudit"),
      action: `thctl-instance.${input.action}`,
      actorUserId: input.actorUserId,
      targetType: "thctl-instance-connection",
      targetId: input.targetId,
      details: { instanceId: input.instanceId, ...input.details },
      createdAt: new Date().toISOString(),
    });
  } catch (error) {
    app.log.warn({ error, instanceId: input.instanceId, action: input.action }, "managed thctl approval audit unavailable");
  }
}

export function registerThctlInstanceConnectionRoutes(options: RegisterThctlInstanceConnectionRoutesOptions) {
  const { app, service, auth, authorizationConnections, events, channel } = options;

  const authorizeInstance = async (actor: ControlPlaneUserAuthorizationContext, instanceId: string) => {
    const instance = await service.requireControlledInstance(instanceId, true);
    if (!instanceScopeAllows(actor.nodeScope, actor.instanceScope, instanceId, instance.nodeId)) {
      throw Object.assign(new Error("Controlled instance is not visible to this actor."), {
        statusCode: 404,
        code: "CONTROL_PLANE_RESOURCE_NOT_VISIBLE",
      });
    }
    assertCan(actor, "interactive-access", { type: "instance", id: instanceId, instanceId, nodeId: instance.nodeId });
    if (!supportsThctlInstanceConnections(instance.capabilities)) {
      throw Object.assign(new Error("Managed thctl connections are not supported by this instance."), {
        statusCode: 409,
        code: "THCTL_CONNECTION_UNSUPPORTED",
      });
    }
    return instance;
  };

  app.get("/api/controlled-instances/:id/thctl-instance-connections", async (request) => {
    const { id } = IdParamsSchema.parse(request.params);
    const actor = requireUserActor(request);
    await authorizeInstance(actor, id);
    const snapshot = await service.thctlInstanceConnectionsRequest(id, THCTL_INSTANCE_CONNECTIONS_SNAPSHOT_PATH, {
      method: "GET",
      headers: instanceHeaders(service, actor, false),
    });
    return { data: ThctlInstanceConnectionSnapshotSchema.parse(snapshot) };
  });

  app.post<{ Params: { id: string; requestRef: string } }>(
    "/api/controlled-instances/:id/thctl-instance-connections/requests/:requestRef/decision",
    { bodyLimit: 16 * 1024 },
    async (request) => {
      const { id, requestRef } = InstanceThctlConnectionRequestParamsSchema.parse(request.params);
      const actor = requireUserActor(request);
      await authorizeInstance(actor, id);
      const decision = ThctlInstanceConnectionDecisionSchema.parse(request.body ?? {});
      const result = await service.thctlInstanceConnectionsRequest(
        id,
        thctlInstanceConnectionDecisionPath(requestRef),
        {
          method: "POST",
          headers: instanceHeaders(service, actor, true),
          body: JSON.stringify(decision),
        },
      );
      if (decision.decision === "approve") {
        try {
          await channel?.activate(id, actor);
        } catch (error) {
          await channel?.revoke(id).catch(() => undefined);
          await revokeApprovedInstanceAuthorization(service, app, id, actor);
          throw error;
        }
      }
      const parsedResult = ThctlInstanceConnectionDecisionResultSchema.parse(result);
      await auditConnection(auth, app, {
        action: decision.decision,
        actorUserId: actor.userId,
        instanceId: id,
        targetId: requestRef,
        details: { controlPlaneId: service.proxyPrivateStore.controlPlaneId(), requestRevision: parsedResult.requestRevision },
      });
      return { data: parsedResult };
    },
  );

  app.delete<{ Params: { id: string; controlPlaneId: string }; Querystring: Record<string, string | undefined> }>(
    "/api/controlled-instances/:id/thctl-instance-connections/connections/:controlPlaneId",
    { bodyLimit: 16 * 1024 },
    async (request) => {
      const { id, controlPlaneId: requestedControlPlaneId } = InstanceThctlConnectionRevokeParamsSchema.parse(request.params);
      const actor = requireUserActor(request);
      await authorizeInstance(actor, id);
      const controlPlaneId = service.proxyPrivateStore.controlPlaneId();
      if (requestedControlPlaneId !== controlPlaneId) {
        throw Object.assign(new Error("A Control Plane can only revoke its own instance connection authorization."), {
          statusCode: 403,
          code: "THCTL_CONNECTION_AUTHORIZATION_REQUIRED",
        });
      }
      const body = request.body && typeof request.body === "object" && !Array.isArray(request.body)
        ? request.body as Record<string, unknown>
        : {};
      const expectedRevisionValue = body.expectedAuthorizationRevision ?? request.query.expectedAuthorizationRevision;
      const revocation = ThctlInstanceConnectionRevokeSchema.parse({
        expectedGeneration: body.expectedGeneration ?? request.query.expectedGeneration,
        expectedAuthorizationRevision: typeof expectedRevisionValue === "string" ? Number(expectedRevisionValue) : expectedRevisionValue,
      });
      const result = await service.thctlInstanceConnectionsRequest(
        id,
        thctlInstanceConnectionRevokePath(controlPlaneId),
        {
          method: "DELETE",
          headers: instanceHeaders(service, actor, true),
          body: JSON.stringify(revocation),
        },
      );
      await channel?.revoke(id);
      await auditConnection(auth, app, {
        action: "revoke",
        actorUserId: actor.userId,
        instanceId: id,
        targetId: controlPlaneId,
        details: { controlPlaneId },
      });
      return { data: ThctlInstanceConnectionRevokeResultSchema.parse(result) };
    },
  );

  app.put<{ Params: { id: string } }>(
    "/api/controlled-instances/:id/thctl-instance-connections/default",
    { bodyLimit: 16 * 1024 },
    async (request) => {
      const { id } = IdParamsSchema.parse(request.params);
      const actor = requireUserActor(request);
      const instance = await authorizeInstance(actor, id);
      if (!supportsThctlInstanceDefaultSelection(instance.capabilities)) {
        throw Object.assign(new Error("This instance does not support default Control Plane selection."), {
          statusCode: 409,
          code: "THCTL_CONNECTION_DEFAULT_UNSUPPORTED",
        });
      }
      const selection = ThctlInstanceConnectionDefaultSchema.parse(request.body ?? {});
      const result = await service.thctlInstanceConnectionsRequest(id, THCTL_INSTANCE_CONNECTIONS_DEFAULT_PATH, {
        method: "PUT",
        headers: instanceHeaders(service, actor, true),
        body: JSON.stringify(selection),
      });
      const parsedResult = ThctlInstanceConnectionDefaultResultSchema.parse(result);
      await auditConnection(auth, app, {
        action: "default",
        actorUserId: actor.userId,
        instanceId: id,
        targetId: parsedResult.controlPlaneId,
        details: {
          controlPlaneId: parsedResult.controlPlaneId,
          defaultRevision: parsedResult.defaultRevision,
        },
      });
      return { data: parsedResult };
    },
  );

  app.put<{ Params: { id: string } }>(
    "/api/controlled-instances/:id/thctl-instance-connections/connect",
    { bodyLimit: 16 * 1024 },
    async (request) => {
      const { id } = IdParamsSchema.parse(request.params);
      const actor = requireUserActor(request);
      const instance = await authorizeInstance(actor, id);
      if (!supportsThctlInstanceActiveConnect(instance.capabilities)) {
        throw Object.assign(new Error("This instance does not support Control Plane initiated connections."), {
          statusCode: 409,
          code: "THCTL_CONNECTION_ACTIVE_CONNECT_UNSUPPORTED",
        });
      }
      if (!channel) {
        throw Object.assign(new Error("The managed instance connection channel is unavailable."), {
          statusCode: 503,
          code: "THCTL_CONNECTION_UNAVAILABLE",
        });
      }
      const connect = ThctlInstanceConnectionConnectSchema.parse(request.body ?? {});
      const result = await service.thctlInstanceConnectionsRequest(id, THCTL_INSTANCE_CONNECTIONS_CONNECT_PATH, {
        method: "PUT",
        headers: instanceHeaders(service, actor, true),
        body: JSON.stringify({
          expectedGeneration: connect.expectedGeneration,
          displayName: channel.displayName(),
          ...(channel.address() ? { address: channel.address() } : {}),
        }),
      });
      const parsedResult = ThctlInstanceConnectionConnectResultSchema.parse(result);
      if (parsedResult.controlPlaneId !== service.proxyPrivateStore.controlPlaneId()) {
        throw Object.assign(new Error("The instance authorized a different Control Plane."), {
          statusCode: 502,
          code: "THCTL_CONNECTION_IDENTITY_MISMATCH",
        });
      }
      await channel.activate(id, actor);
      await auditConnection(auth, app, {
        action: "connect",
        actorUserId: actor.userId,
        instanceId: id,
        targetId: parsedResult.controlPlaneId,
        details: {
          controlPlaneId: parsedResult.controlPlaneId,
          authorizationRevision: parsedResult.authorizationRevision,
        },
      });
      return { data: parsedResult };
    },
  );

  // Compatibility for v0.0.25-local.20261128.1 UI tabs loaded before the event
  // stream moved to /api/events. Accepting and then closing this socket made
  // those tabs reset their reconnect backoff on every successful upgrade.
  app.get("/api/controlled-instances/:id/thctl-instance-connections/events", { websocket: true }, async (socket, request) => {
    const proxySocket = socket as unknown as ProxySocket;
    try {
      const { id } = IdParamsSchema.parse(request.params);
      const actor = requireUserActor(request);
      await authorizeInstance(actor, id);
      const release = authorizationConnections.track(actor, () => proxySocket.close(4001, "Authorization changed."));
      const stopEvents = events.on((event) => {
        if (event.type !== "thctl.instance-connections.changed" || event.scope?.instanceId !== id) return;
        const parsed = ThctlInstanceConnectionsChangedEventSchema.safeParse(event.payload);
        if (!parsed.success || parsed.data.instanceId !== id || proxySocket.readyState !== proxySocket.OPEN) return;
        proxySocket.send(JSON.stringify(parsed.data));
      });
      const keepalive = setInterval(() => {
        if (proxySocket.readyState === proxySocket.OPEN) proxySocket.ping?.();
      }, LEGACY_EVENTS_KEEPALIVE_MS);
      keepalive.unref?.();
      proxySocket.on("close", () => {
        clearInterval(keepalive);
        stopEvents();
        release();
      });
    } catch (error) {
      proxySocket.close(
        typeof error === "object" && error && "statusCode" in error && Number(error.statusCode) >= 500 ? 1011 : 1008,
        "Managed thctl connection events are unavailable.",
      );
    }
  });
}
