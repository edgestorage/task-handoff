import type { FastifyInstance, FastifyRequest } from "fastify";
import { NotificationPolicyMutationSchema } from "@task-handoff/protocol/node-notifications";
import { assertCan, nodeScopeAllows } from "../auth/authorization.ts";
import { controlPlaneRequestActor } from "./request-actor.ts";
import {
  ApplyUpdateRequestSchema,
  CLOUD_ACCOUNT_NODE_HANDLE_LABEL,
  NodeJoinInviteStatusSchema,
  NodeFolderPageQuerySchema,
  UpdateCheckRequestSchema,
  UpdateNodeAgentExternalListenerSchema,
} from "@task-handoff/protocol/control-plane";
import { ControlPlaneEventBus } from "../events/bus.ts";
import type { OperationApprovals } from "../approvals/operation-approvals.ts";
import type { ControlPlaneAuth } from "../auth/service.ts";
import { executeApprovedOperation } from "./operation-approval-routes.ts";
import { ControlPlaneService } from "../application/service.ts";
import { checkNodeAndNotify } from "../nodes/check.ts";
import {
  ControlPlaneNodeAgentTunnelTransport,
  ControlPlaneNodeEventSubscriber,
  registerNodeAgentTunnelRoutes,
} from "../nodes/tunnel.ts";
import {
  IdParamsSchema,
  NodeControlPlaneConnectionParamsSchema,
  NodeFolderTreeQuerySchema,
  NodeLocalFolderParamsSchema,
  NodeRemoteKeyParamsSchema,
  NodeRuntimeParamsSchema,
} from "./route-params.ts";
import { withRequestSignal } from "./request-signal.ts";
import { z } from "zod";
import { PUBLIC_CONTROL_PLANE_ROUTE } from "./auth-boundary.ts";
import { publicNodeDirectory } from "../public-records.ts";
import { filterRequestNodes, requestCanAccessNode } from "./access-projection.ts";

const DeleteNodeQuerySchema = z.object({ force: z.enum(["true", "false"]).optional() });
const NodeListQuerySchema = z.object({ projection: z.literal("directory").optional() });
const FleetListQuerySchema = z.object({ progressive: z.enum(["true", "false"]).optional() });
const ControlPlaneTrustRequestParamsSchema = z.object({
  id: z.string().trim().min(1).max(160),
  requestId: z.string().trim().min(1).max(160),
});
const ControlPlaneTrustPinParamsSchema = z.object({
  id: z.string().trim().min(1).max(160),
  pinId: z.string().trim().min(1).max(160),
});

type ErrorPayload = (error: unknown) => {
  statusCode: number;
  code: string;
  message: string;
};

export type RegisterNodeRoutesOptions = {
  app: FastifyInstance;
  service: ControlPlaneService;
  events: ControlPlaneEventBus;
  operationApprovals: OperationApprovals;
  auth: ControlPlaneAuth;
  nodeAgentTunnel: ControlPlaneNodeAgentTunnelTransport;
  nodeEventSubscriber: ControlPlaneNodeEventSubscriber;
  errorPayload: ErrorPayload;
  releaseCloudRelayNode?: (nodeHandle: string) => Promise<void>;
};

export function registerNodeRoutes({
  app,
  service,
  events,
  operationApprovals,
  auth,
  nodeAgentTunnel,
  nodeEventSubscriber,
  errorPayload,
  releaseCloudRelayNode,
}: RegisterNodeRoutesOptions) {
  const rejectRetiredInstanceUpdate = (body: unknown) => {
    if (!body || typeof body !== "object" || Array.isArray(body) || !("target" in body)) return;
    const target = (body as { target?: unknown }).target;
    if (!target || typeof target !== "object" || Array.isArray(target) || (target as { component?: unknown }).component !== "controlled-instance") return;
    const error = new Error("Independent controlled-instance updates were retired; update the Node rollout instead.");
    Object.assign(error, { statusCode: 404, code: "LEGACY_INSTANCE_UPDATE_RETIRED" });
    throw error;
  };
  app.get("/api/nodes", async (request) => {
    const query = NodeListQuerySchema.parse(request.query);
    const nodes = filterRequestNodes(request, service.listNodes(), (node) => node.id);
    return { data: query.projection === "directory" ? nodes.map((node) => publicNodeDirectory(service.projectNodeConnection(node))) : nodes.map((node) => service.requirePublicNode(node.id)) };
  });
  app.post("/api/nodes/local/sync", async () => {
    const node = await service.syncLocalNodeConnection();
    nodeEventSubscriber.syncNow();
    events.publish("node.local-synced", { nodeId: node.id });
    return { data: service.requirePublicNode(node.id) };
  });
  app.post("/api/nodes", async (request, reply) => {
    const node = await service.createNode(request.body);
    nodeEventSubscriber.syncNow();
    events.publish("node.created", { nodeId: node.id });
    return reply.code(201).send({ data: service.requirePublicNode(node.id) });
  });
  app.post("/api/nodes/:id/check", async (request) => {
    const node = await checkNodeAndNotify(service, events, IdParamsSchema.parse(request.params).id);
    return { data: node };
  });
  app.get("/api/nodes/:id/updates/jobs", async (request) => ({
    data: await service.listNodeUpdateJobs(IdParamsSchema.parse(request.params).id),
  }));
  app.get("/api/nodes/:id/settings/external-listener", async (request) => ({
    data: await service.getLocalNodeExternalListener(IdParamsSchema.parse(request.params).id),
  }));
  app.patch("/api/nodes/:id/settings/external-listener", async (request, reply) => {
    const id = IdParamsSchema.parse(request.params).id;
    const input = UpdateNodeAgentExternalListenerSchema.parse(request.body);
    return executeApprovedOperation(request, reply, auth, operationApprovals, "node.external-listener.set", id, input, [
      { field: "bindScope", value: input.bindScope }, { field: "port", value: String(input.port) },
    ], async () => {
      const listener = await service.updateLocalNodeExternalListener(id, input);
      events.publish("node.external-listener.updated", { nodeId: id, bindScope: listener.bindScope, port: listener.port });
      return listener;
    });
  });
  const authorizeNotifications = (request: FastifyRequest, nodeId: string) => {
    const actor = controlPlaneRequestActor(request);
    if (!actor) throw Object.assign(new Error("Authentication required."), { statusCode: 401, code: "UNAUTHORIZED" });
    assertCan(actor, "manage-node-auth", { type: "node", nodeId });
    const scoped = actor.type === "user" || actor.type === "cloud-account";
    if (scoped && !nodeScopeAllows(actor.nodeScope, nodeId)) throw notificationScopeError();
  };
  app.get("/api/nodes/:id/settings/notifications", async (request) => {
    const { id } = IdParamsSchema.parse(request.params);
    authorizeNotifications(request, id);
    return { data: await service.getNodeNotificationPolicy(id) };
  });
  app.patch("/api/nodes/:id/settings/notifications", async (request) => {
    const { id } = IdParamsSchema.parse(request.params);
    const mutation = NotificationPolicyMutationSchema.parse(request.body);
    authorizeNotifications(request, id);
    return { data: await service.updateNodeNotificationPolicy(id, mutation) };
  });
  app.get("/api/nodes/:id/settings/model-relay", async (request) => ({
    data: await service.getNodeModelRelay(IdParamsSchema.parse(request.params).id),
  }));
  app.patch("/api/nodes/:id/settings/model-relay", async (request) => {
    const id = IdParamsSchema.parse(request.params).id;
    const relay = await service.updateNodeModelRelay(id, request.body);
    events.publish("node.model-relay.updated", { nodeId: id, enabled: relay.enabled, source: relay.source });
    return { data: relay };
  });
  app.post("/api/nodes/:id/updates/check", async (request) => {
    rejectRetiredInstanceUpdate(request.body);
    const id = IdParamsSchema.parse(request.params).id;
    const result = await service.checkNodeUpdate(id, UpdateCheckRequestSchema.parse(request.body));
    events.publish("node.update.checked", { nodeId: id, availableVersion: result.availableVersion, impact: result.impact });
    return { data: result };
  });
  app.post("/api/nodes/:id/updates/apply", async (request, reply) => {
    rejectRetiredInstanceUpdate(request.body);
    const id = IdParamsSchema.parse(request.params).id;
    const input = ApplyUpdateRequestSchema.parse(request.body);
    return executeApprovedOperation(request, reply, auth, operationApprovals, "node.update.apply", id, input, [
      { field: "targetVersion", value: input.targetVersion }, { field: "channel", value: input.channel },
    ], async () => {
      const job = await service.applyNodeUpdate(id, input);
      events.publish("node.update.queued", { nodeId: id, updateJobId: job.id, desiredVersion: job.toVersion, impact: job.impact });
      return job;
    }, 202);
  });
  app.post("/api/nodes/:id/pairing/invites", async (request, reply) => {
    const params = IdParamsSchema.parse(request.params);
    const invite = await service.createNodePairingInvite(params.id, request.body);
    events.publish("node.pairing-invite.created", { nodeId: params.id });
    return reply.code(201).send({ data: invite });
  });
  app.post("/api/nodes/:id/control-plane-connections", async (request) => {
    const params = IdParamsSchema.parse(request.params);
    const result = await service.connectNodeToControlPlane(params.id, request.body);
    events.publish("node.remote-connect.requested", { nodeId: params.id });
    return { data: result };
  });
  app.get("/api/nodes/:id/control-plane-pairings", async (request) => {
    const params = IdParamsSchema.parse(request.params);
    return { data: await service.listNodeControlPlanePairings(params.id) };
  });
  app.get("/api/nodes/:id/control-plane-trust-requests", async (request) => {
    const params = IdParamsSchema.parse(request.params);
    requireVisibleNode(request, params.id);
    return { data: await service.listNodeControlPlaneTrust(params.id) };
  });
  app.post("/api/nodes/:id/control-plane-trust-requests/:requestId/decision", async (request) => {
    const params = ControlPlaneTrustRequestParamsSchema.parse(request.params);
    requireVisibleNode(request, params.id);
    const result = await service.decideNodeControlPlaneTrust(params.id, params.requestId, request.body);
    events.publish("node.control-plane-trust.changed", { nodeId: params.id, requestId: params.requestId });
    return { data: result };
  });
  app.post("/api/nodes/:id/control-plane-trust-requests/:requestId/retry", async (request) => {
    const params = ControlPlaneTrustRequestParamsSchema.parse(request.params);
    requireVisibleNode(request, params.id);
    const result = await service.retryNodeControlPlaneTrust(params.id, params.requestId, request.body ?? {});
    events.publish("node.control-plane-trust.changed", { nodeId: params.id, requestId: params.requestId });
    return { data: result };
  });
  app.post("/api/nodes/:id/control-plane-trust-pins/:pinId/revoke", async (request) => {
    const params = ControlPlaneTrustPinParamsSchema.parse(request.params);
    requireVisibleNode(request, params.id);
    const result = await service.revokeNodeControlPlaneTrust(params.id, params.pinId, request.body);
    events.publish("node.control-plane-trust.changed", { nodeId: params.id, pinId: params.pinId });
    return { data: result };
  });
  app.delete("/api/nodes/:id/control-plane-pairings/:keyId", async (request) => {
    const params = NodeRemoteKeyParamsSchema.parse(request.params);
    const result = await service.deleteNodeControlPlanePairing(params.id, params.keyId);
    events.publish("node.control-plane-pairing.deleted", { nodeId: params.id, keyId: params.keyId });
    return { data: result };
  });
  app.get("/api/nodes/:id/control-plane-connections", async (request) => {
    const params = IdParamsSchema.parse(request.params);
    return { data: await service.listNodeControlPlaneConnections(params.id) };
  });
  app.delete("/api/nodes/:id/control-plane-connections/:connectionId", async (request) => {
    const params = NodeControlPlaneConnectionParamsSchema.parse(request.params);
    const result = await service.deleteNodeControlPlaneConnection(params.id, params.connectionId);
    events.publish("node.control-plane-connection.deleted", { nodeId: params.id, connectionId: params.connectionId });
    return { data: result };
  });
  app.post("/api/node-join/invites", async (request, reply) => {
    const invite = service.createNodeJoinInvite(request.body);
    events.publish("node-join.invite.created", { inviteId: invite.id });
    return reply.code(201).send({ data: invite });
  });
  app.get("/api/node-join/invites/:id", async (request) => ({
    data: NodeJoinInviteStatusSchema.parse(service.getNodeJoinInviteStatus(IdParamsSchema.parse(request.params).id)),
  }));
  app.post("/api/node-join/complete", { config: PUBLIC_CONTROL_PLANE_ROUTE }, async (request, reply) => {
    const { node, inviteId } = await service.completeNodeJoin(request.body);
    nodeEventSubscriber.syncNow();
    events.publish("node.joined", { nodeId: node.id, inviteId });
    return reply.code(201).send({ data: service.requirePublicNode(node.id) });
  });
  app.get('/api/nodes/:id/retained-storage', async (request) => {
    const { id } = IdParamsSchema.parse(request.params);
    requireVisibleNode(request, id);
    return { data: await service.listRetainedStorage(id) };
  });
  for (const action of ['restore', 'cleanup'] as const) {
    app.post(`/api/nodes/:id/retained-storage/:storageId/${action}`, async (request) => {
      const { id, storageId } = IdParamsSchema.extend({ storageId: z.string().trim().min(1) }).parse(request.params);
      requireVisibleNode(request, id);
      z.object({ confirm: z.literal(true) }).parse(request.body);
      const result = await service.manageRetainedStorage(id, storageId, action);
      if ('instanceId' in result) events.publish('instance.created', { instanceId: result.instanceId });
      return { data: result };
    });
  }
  app.get("/api/nodes/:id/runtimes", async (request) => ({ data: await service.listNodeRuntimes(IdParamsSchema.parse(request.params).id) }));
  app.post("/api/nodes/:id/runtimes", async (request, reply) => {
    const params = IdParamsSchema.parse(request.params);
    const runtime = await service.createNodeRuntime(params.id, request.body);
    events.publish("node.runtime.created", { nodeId: params.id, runtimeId: runtime.id });
    return reply.code(201).send({ data: runtime });
  });
  app.patch("/api/nodes/:id/runtimes/:runtimeId", async (request) => {
    const params = NodeRuntimeParamsSchema.parse(request.params);
    const runtime = await service.updateNodeRuntime(params.id, params.runtimeId, request.body);
    events.publish("node.runtime.updated", { nodeId: params.id, runtimeId: runtime.id });
    return { data: runtime };
  });
  app.delete("/api/nodes/:id/runtimes/:runtimeId", async (request) => {
    const params = NodeRuntimeParamsSchema.parse(request.params);
    const result = await service.deleteNodeRuntime(params.id, params.runtimeId);
    events.publish("node.runtime.deleted", { nodeId: params.id, runtimeId: params.runtimeId });
    return { data: result };
  });
  app.post("/api/nodes/:id/runtimes/:runtimeId/check", async (request) => {
    const params = NodeRuntimeParamsSchema.parse(request.params);
    const runtime = await service.checkNodeRuntime(params.id, params.runtimeId);
    events.publish("node.runtime.checked", { nodeId: params.id, runtimeId: runtime.id });
    return { data: runtime };
  });
  app.get("/api/nodes/:id/docker/images", async (request) => ({ data: await service.listNodeDockerImages(IdParamsSchema.parse(request.params).id) }));
  app.get("/api/nodes/:id/image-options", async (request) => ({ data: await service.listNodeImageAvailability(IdParamsSchema.parse(request.params).id) }));
  app.get("/api/nodes/:id/local-folders", async (request, reply) => withRequestSignal(request, reply, async (signal) => ({
    data: await service.listNodeLocalFolders(IdParamsSchema.parse(request.params).id, signal),
  })));
  app.get("/api/nodes/:id/folders/places", async (request) => ({
    data: await service.listNodeFolderPlaces(IdParamsSchema.parse(request.params).id),
  }));
  app.get("/api/nodes/:id/folders/page", async (request) => ({
    data: await service.listNodeFolderPage(IdParamsSchema.parse(request.params).id, NodeFolderPageQuerySchema.parse(request.query)),
  }));
  app.get("/api/nodes/:id/folders/tree", async (request) => {
    const params = IdParamsSchema.parse(request.params);
    const query = NodeFolderTreeQuerySchema.parse(request.query);
    return {
      data: await service.listNodeFolderTree(params.id, {
        path: query.path,
        depth: query.depth,
      }),
    };
  });
  app.post("/api/nodes/:id/local-folders", async (request, reply) => {
    const params = IdParamsSchema.parse(request.params);
    const folder = await service.createNodeLocalFolder(params.id, request.body);
    events.publish("node.local-folder.created", { nodeId: params.id, folderId: folder.id });
    return reply.code(201).send({ data: folder });
  });
  app.patch("/api/nodes/:id/local-folders/:folderId", async (request) => {
    const params = NodeLocalFolderParamsSchema.parse(request.params);
    const folder = await service.updateNodeLocalFolder(params.id, params.folderId, request.body);
    events.publish("node.local-folder.updated", { nodeId: params.id, folderId: params.folderId });
    return { data: folder };
  });
  app.delete("/api/nodes/:id/local-folders/:folderId", async (request) => {
    const params = NodeLocalFolderParamsSchema.parse(request.params);
    const result = await service.deleteNodeLocalFolder(params.id, params.folderId);
    events.publish("node.local-folder.deleted", { nodeId: params.id, folderId: params.folderId });
    return { data: result };
  });
  app.get("/api/nodes/:id", async (request) => ({ data: service.requirePublicNode(IdParamsSchema.parse(request.params).id) }));
  app.patch("/api/nodes/:id", async (request) => {
    const node = await service.updateNode(IdParamsSchema.parse(request.params).id, request.body);
    if (!node.connectionEnabled) nodeAgentTunnel.disconnect(node.id);
    nodeEventSubscriber.syncNow();
    events.publish("node.updated", { nodeId: node.id });
    return { data: service.requirePublicNode(node.id) };
  });
  app.delete("/api/nodes/:id", async (request, reply) => {
    const id = IdParamsSchema.parse(request.params).id;
    const query = DeleteNodeQuerySchema.parse(request.query);
    return executeApprovedOperation(request, reply, auth, operationApprovals, "node.remove", id, { force: query.force === "true" }, undefined, async () => {
      const node = service.requireNode(id);
      const cloudNodeHandle = node.connectionPath.kind === "cloud-relay"
        ? node.connectionPath.nodeHandle
        : node.labels?.[CLOUD_ACCOUNT_NODE_HANDLE_LABEL];
      const result = await service.deleteNodeWithProxyLifecycle(
        id,
        query.force === "true",
        cloudNodeHandle && releaseCloudRelayNode ? async () => { await releaseCloudRelayNode(cloudNodeHandle); } : undefined,
      );
      nodeEventSubscriber.syncNow();
      events.publish("node.deleted", { nodeId: id, deleted: result.deleted, revoke: result.revoke });
      return result;
    });
  });

  app.get("/api/node-runtimes", async (request, reply) => withRequestSignal(request, reply, async (signal) => {
    const query = FleetListQuerySchema.parse(request.query);
    const result = await service.listNodeRuntimesWithDiagnostics(signal, query.progressive === "true");
    return {
      data: filterRequestNodes(request, result.items, (item) => item.nodeId),
      meta: {
        nodeErrors: filterRequestNodes(request, result.nodeErrors, (item) => item.nodeId),
        nodeStates: filterRequestNodes(request, result.nodeStates, (item) => item.nodeId),
      },
    };
  }));

  registerNodeAgentTunnelRoutes({ app, service, events, nodeAgentTunnel, errorPayload });
}

function notificationScopeError() {
  return Object.assign(new Error("The requested resource is not visible."), {
    statusCode: 404, code: "CONTROL_PLANE_RESOURCE_NOT_VISIBLE",
  });
}

function requireVisibleNode(request: Parameters<typeof requestCanAccessNode>[0], nodeId: string) {
  if (requestCanAccessNode(request, nodeId)) return;
  throw Object.assign(new Error("The requested resource is not visible."), {
    statusCode: 404,
    code: "CONTROL_PLANE_RESOURCE_NOT_VISIBLE",
  });
}
