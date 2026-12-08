import type { FastifyInstance } from "fastify";
import type { ControlPlaneService } from "../application/service.ts";
import type { ControlPlaneAuth } from "../auth/service.ts";
import type { ControlPlaneEventBus } from "../events/bus.ts";
import { ControlPlaneTriggerTemplateUpdateResultSchema } from "@task-handoff/protocol/triggers";
import { createId } from "@task-handoff/runtime-shared/persistence/store";
import { controlPlaneRequestActor } from "./request-actor.ts";
import {
  IdParamsSchema,
  InstanceSessionParamsSchema,
  InstanceSessionSessionTriggerParamsSchema,
  InstanceSessionTriggerParamsSchema,
  InstanceTriggerConfigParamsSchema,
  TriggerConfigParamsSchema,
  TriggerTemplateParamsSchema,
} from "./route-params.ts";

export type RegisterTriggerRoutesOptions = {
  app: FastifyInstance;
  service: ControlPlaneService;
  events: ControlPlaneEventBus;
  auth: ControlPlaneAuth;
};

export function registerTriggerRoutes({ app, service, events, auth }: RegisterTriggerRoutesOptions) {
  app.get("/api/triggers", async () => ({ data: await service.listTriggers() }));
  app.get("/api/trigger-template-catalog", async (request) => {
    return { data: await service.listTriggerTemplateCatalog(sinceRevisionQuery(request.query)) };
  });
  app.get("/api/session-trigger-presence", async (request) => {
    return { data: await service.listSessionTriggerPresence(sinceRevisionQuery(request.query)) };
  });
  app.get("/api/trigger-templates", async () => ({ data: await service.listTriggerTemplates() }));
  app.post("/api/trigger-templates", async (request, reply) => {
    const template = await service.createTriggerTemplate(request.body);
    events.publish("trigger.created", { templateId: template.templateId, configHash: template.definitionHash });
    return reply.code(201).send({ data: { template, created: true } });
  });
  app.put("/api/trigger-templates/:templateId", async (request) => {
    const params = TriggerTemplateParamsSchema.parse(request.params);
    const result = ControlPlaneTriggerTemplateUpdateResultSchema.parse(
      await service.updateTriggerWithCandidates(params.templateId, request.body),
    );
    events.publish("trigger.updated", { templateId: params.templateId, previousDefinitionHash: result.previousDefinitionHash, definitionHash: result.template.definitionHash });
    return { data: result };
  });
  app.delete("/api/trigger-templates/:templateId", async (request) => {
    const params = TriggerTemplateParamsSchema.parse(request.params);
    const result = await service.deleteTrigger(params.templateId);
    events.publish("trigger.deleted", { templateId: result.templateId, configHash: result.configHash });
    return { data: result };
  });
  app.get("/api/trigger-templates/:templateId/session-triggers", async (request) => {
    const params = TriggerTemplateParamsSchema.parse(request.params);
    return { data: await service.listTriggerTemplateCandidates(params.templateId) };
  });
  app.post("/api/trigger-templates/:templateId/propagate", async (request) => {
    const params = TriggerTemplateParamsSchema.parse(request.params);
    const result = await service.propagateTriggerTemplate(params.templateId, request.body || {});
    events.publish("trigger.updated", { templateId: params.templateId, definitionHash: result.definitionHash, propagated: result.results.length });
    return { data: result };
  });
  app.post("/api/triggers", async (request, reply) => {
    const trigger = await service.createTrigger(request.body);
    events.publish("trigger.created", { configHash: trigger.configHash });
    return reply.code(201).send({ data: trigger });
  });
  app.put("/api/triggers/:configHash", async (request) => {
    const params = TriggerConfigParamsSchema.parse(request.params);
    const result = await service.updateTrigger(params.configHash, request.body);
    events.publish("trigger.updated", { previousConfigHash: params.configHash, configHash: result.trigger.configHash });
    return { data: result };
  });
  app.delete("/api/triggers/:configHash", async (request) => {
    const params = TriggerConfigParamsSchema.parse(request.params);
    const result = await service.deleteTrigger(params.configHash);
    events.publish("trigger.deleted", { configHash: params.configHash });
    return { data: result };
  });
  app.post("/api/triggers/:configHash/apply", async (request) => {
    const params = TriggerConfigParamsSchema.parse(request.params);
    const result = await service.applyTrigger(params.configHash, request.body || {});
    events.publish("trigger.applied", { configHash: params.configHash });
    return { data: result };
  });
  app.get("/api/controlled-instances/:id/triggers", async (request) => {
    const params = IdParamsSchema.parse(request.params);
    return { data: await service.listInstanceTriggers(params.id) };
  });
  app.post("/api/controlled-instances/:id/trigger-catalog", async (request) => {
    const params = IdParamsSchema.parse(request.params);
    return { data: await service.syncInstanceTriggerCatalog(params.id, request.body || {}) };
  });
  app.get("/api/controlled-instances/:id/ai-sessions/:sessionId/triggers", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const query = request.query as { sinceRevision?: string };
    if (query.sinceRevision !== undefined) {
      const sinceRevision = Number(query.sinceRevision);
      if (!Number.isInteger(sinceRevision) || sinceRevision < 0) {
        throw Object.assign(new Error("sinceRevision must be a non-negative integer."), {
          statusCode: 400,
          code: "TRIGGER_SESSION_DELTA_INVALID",
        });
      }
      return { data: await service.syncSessionTriggers(params.id, params.sessionId, sinceRevision) };
    }
    return { data: await service.listSessionTriggers(params.id, params.sessionId) };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/triggers", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const body = request.body as { configHash?: unknown } | undefined;
    if (typeof body?.configHash !== "string") {
      const result = await service.createSessionTrigger(params.id, params.sessionId, request.body || {}, controlPlaneRequestActor(request));
      await auditSessionTrigger(auth, request, "create", params.id, params.sessionId, result.trigger.sessionTriggerId);
      return { data: result };
    }
    const result = await service.bindAiSessionTrigger(params.id, params.sessionId, request.body || {});
    await auditSessionTrigger(auth, request, "bind", params.id, params.sessionId, result.deployment?.deploymentId);
    events.publish("trigger.deployment.bound", { instanceId: params.id, sessionId: params.sessionId, mutation: result }, { topic: "triggers", scope: { instanceId: params.id } });
    return { data: result };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/triggers/apply", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    const result = await service.applySessionTriggerTemplate(params.id, params.sessionId, request.body || {}, controlPlaneRequestActor(request));
    await auditSessionTrigger(auth, request, "apply-template", params.id, params.sessionId, result.trigger.sessionTriggerId);
    return { data: result };
  });
  app.get("/api/controlled-instances/:id/ai-sessions/:sessionId/triggers/runs", async (request) => {
    const params = InstanceSessionParamsSchema.parse(request.params);
    return { data: await service.listSessionTriggerRuns(params.id, params.sessionId) };
  });
  app.patch("/api/controlled-instances/:id/ai-sessions/:sessionId/triggers/:triggerRef", async (request) => {
    const params = InstanceSessionTriggerParamsSchema.parse(request.params);
    const result = await service.updateSessionTrigger(params.id, params.sessionId, params.triggerRef, request.body || {}, controlPlaneRequestActor(request));
    await auditSessionTrigger(auth, request, "update", params.id, params.sessionId, result.sessionTriggerId);
    return { data: result };
  });
  app.delete("/api/controlled-instances/:id/ai-sessions/:sessionId/session-triggers/:sessionTriggerId", async (request) => {
    const params = InstanceSessionSessionTriggerParamsSchema.parse(request.params);
    const result = await service.removeSessionTrigger(params.id, params.sessionId, params.sessionTriggerId);
    await auditSessionTrigger(auth, request, "delete", params.id, params.sessionId, params.sessionTriggerId);
    return { data: result };
  });
  app.delete("/api/controlled-instances/:id/ai-sessions/:sessionId/triggers/:triggerRef", async (request) => {
    const params = InstanceSessionTriggerParamsSchema.parse(request.params);
    const result = await service.unbindAiSessionTrigger(params.id, params.sessionId, params.triggerRef);
    await auditSessionTrigger(auth, request, "unbind", params.id, params.sessionId, params.triggerRef);
    events.publish("trigger.deployment.unbound", { instanceId: params.id, sessionId: params.sessionId, configHash: params.triggerRef }, { topic: "triggers", scope: { instanceId: params.id } });
    return { data: result };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/triggers/:triggerRef/cancel", async (request) => {
    const params = InstanceSessionTriggerParamsSchema.parse(request.params);
    const result = await service.cancelSessionTrigger(params.id, params.sessionId, params.triggerRef);
    await auditSessionTrigger(auth, request, "cancel", params.id, params.sessionId, params.triggerRef);
    return { data: result };
  });
  app.post("/api/controlled-instances/:id/ai-sessions/:sessionId/triggers/:triggerRef/run", async (request) => {
    const params = InstanceSessionTriggerParamsSchema.parse(request.params);
    const result = await service.runSessionTrigger(params.id, params.sessionId, params.triggerRef, request.body || {});
    await auditSessionTrigger(auth, request, "run", params.id, params.sessionId, params.triggerRef);
    return { data: result };
  });
  app.post("/api/controlled-instances/:id/triggers/:configHash/run", async (request) => {
    const params = InstanceTriggerConfigParamsSchema.parse(request.params);
    const result = await service.runInstanceTrigger(params.id, params.configHash, request.body || {});
    events.publish("trigger.run.requested", { instanceId: params.id, configHash: params.configHash }, { topic: "triggers", scope: { instanceId: params.id } });
    return { data: result };
  });
}

function sinceRevisionQuery(query: unknown) {
  const value = query && typeof query === "object" ? (query as { sinceRevision?: unknown }).sinceRevision : undefined;
  if (value === undefined) return undefined;
  const sinceRevision = Number(value);
  if (!Number.isInteger(sinceRevision) || sinceRevision < 0) {
    throw Object.assign(new Error("sinceRevision must be a non-negative integer."), { statusCode: 400 });
  }
  return sinceRevision;
}

async function auditSessionTrigger(
  auth: ControlPlaneAuth,
  request: Parameters<typeof controlPlaneRequestActor>[0],
  action: string,
  instanceId: string,
  sessionId: string,
  sessionTriggerId?: string,
) {
  const actor = controlPlaneRequestActor(request);
  if (!actor) return;
  const actorUserId = actor.type === "user"
    ? actor.userId
    : actor.type === "cloud-account"
      ? actor.ownerUserId ?? actor.accountId
      : actor.type === "chat-bridge"
        ? actor.userId
        : undefined;
  await auth.users.store.audit.put({
    id: createId("uaudit"),
    action: `session-trigger.${action}`,
    ...(actorUserId ? { actorUserId } : {}),
    targetType: "session-trigger",
    ...(sessionTriggerId ? { targetId: sessionTriggerId } : {}),
    details: {
      instanceId,
      sessionId,
      actorType: actor.type,
      ...(actor.type === "cloud-account" ? { accountId: actor.accountId, accessMode: actor.accessMode } : {}),
    },
    createdAt: new Date().toISOString(),
  });
}
