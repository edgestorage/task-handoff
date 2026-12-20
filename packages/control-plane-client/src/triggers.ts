import { z } from "zod";
import {
  ControlPlaneTriggerTemplateCandidatesSchema,
  ControlPlaneTriggerTemplateInputSchema,
  ControlPlaneTriggerTemplatePropagationResultSchema,
  ControlPlaneTriggerTemplatesSchema,
  ControlPlaneTriggerTemplateSchema,
  ControlPlaneTriggerTemplateUpdateResultSchema,
  ControlPlaneTriggerMutationFailureSchema,
  ControlPlaneTriggerRunResultSchema,
  ControlPlaneTriggersSchema,
  SessionTriggerDeltaSchema,
  SessionTriggerDeleteResultSchema,
  SessionTriggerMutationResultSchema,
  SessionTriggerRunAdmissionResultSchema,
  SessionTriggerRunSchema,
  SessionTriggerSchema,
  SessionTriggerSnapshotSchema,
  SessionTriggerUnbindResultSchema,
  TriggerConfigSchema,
  TriggerDeploymentSchema,
  TriggerPresenceDeltaSchema,
  TriggerPresenceSnapshotSchema,
  TriggerRuntimeStateSchema,
  TriggerTargetSchema,
  type ControlPlaneTriggerTemplateInput,
  type SessionTriggerApplyTemplateInput,
  type SessionTriggerCreateInput,
  type SessionTriggerRunRequest,
  type SessionTriggerUpdateInput,
} from "@task-handoff/protocol/triggers";
import type { ControlPlaneClientTransport } from "./transport.ts";
import { jsonRequest } from "./json-request.ts";

const DataSchema = <T extends z.ZodType>(schema: T) => z.object({ data: schema }).passthrough();
const TriggerTemplateSchema = TriggerConfigSchema.extend({ id: TriggerConfigSchema.shape.configHash }).strip();
const TriggerTemplateCreateResultSchema = z.object({
  template: ControlPlaneTriggerTemplateSchema,
  created: z.boolean().default(false),
}).passthrough();
const TriggerTemplateDeleteResultSchema = z.object({
  templateId: ControlPlaneTriggerTemplateSchema.shape.templateId,
  configHash: TriggerConfigSchema.shape.configHash.optional(),
  deletedTemplate: z.boolean().default(false),
  results: z.array(z.unknown()).default([]),
  partialFailures: z.array(ControlPlaneTriggerMutationFailureSchema).default([]),
}).passthrough();
const TriggerBindingSchema = z.object({
  config: TriggerConfigSchema,
  deployment: TriggerDeploymentSchema,
  runtime: TriggerRuntimeStateSchema.optional(),
}).strip();
const TriggerMutationResultSchema = z.object({
  previousConfigHash: TriggerConfigSchema.shape.configHash.optional(),
  trigger: TriggerTemplateSchema.optional(),
  configHash: TriggerConfigSchema.shape.configHash.optional(),
  deletedTemplate: z.boolean().optional(),
  results: z.array(z.unknown()).optional(),
  partialFailures: z.array(ControlPlaneTriggerMutationFailureSchema).default([]),
}).strip();
const TriggerApplyResultSchema = z.object({
  configHash: TriggerConfigSchema.shape.configHash,
  results: z.array(z.unknown()).default([]),
}).passthrough();

export function createControlPlaneTriggersApi(transport: ControlPlaneClientTransport) {
  const requestData = async <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => (
    (await transport.request(path, DataSchema(schema), init)).data
  );
  return {
    list(signal?: AbortSignal) {
      return requestData("/api/triggers", ControlPlaneTriggersSchema, { signal });
    },
    listTemplates(signal?: AbortSignal) {
      return requestData("/api/trigger-templates", ControlPlaneTriggerTemplatesSchema, { signal });
    },
    listSessionTriggerPresence(sinceRevision?: number, signal?: AbortSignal) {
      if (sinceRevision === undefined) {
        return requestData("/api/session-trigger-presence", TriggerPresenceSnapshotSchema, { signal });
      }
      return requestData(
        `/api/session-trigger-presence?sinceRevision=${encodeURIComponent(String(sinceRevision))}`,
        TriggerPresenceDeltaSchema,
        { signal },
      );
    },
    createTemplate(input: ControlPlaneTriggerTemplateInput) {
      return requestData("/api/trigger-templates", TriggerTemplateCreateResultSchema, jsonRequest("POST", ControlPlaneTriggerTemplateInputSchema.parse(input)));
    },
    updateTemplate(templateId: string, input: ControlPlaneTriggerTemplateInput) {
      return requestData(`/api/trigger-templates/${encodeURIComponent(templateId)}`, ControlPlaneTriggerTemplateUpdateResultSchema, jsonRequest("PUT", ControlPlaneTriggerTemplateInputSchema.parse(input)));
    },
    removeTemplate(templateId: string) {
      return requestData(`/api/trigger-templates/${encodeURIComponent(templateId)}`, TriggerTemplateDeleteResultSchema, jsonRequest("DELETE"));
    },
    listTemplateCandidates(templateId: string) {
      return requestData(
        `/api/trigger-templates/${encodeURIComponent(templateId)}/session-triggers`,
        ControlPlaneTriggerTemplateCandidatesSchema,
        jsonRequest("GET"),
      );
    },
    propagateTemplate(templateId: string, input: {
      definitionHash: string;
      items: Array<{ instanceId: string; sessionId: string; sessionTriggerId: string }>;
      includeForked?: boolean;
    }) {
      return requestData(
        `/api/trigger-templates/${encodeURIComponent(templateId)}/propagate`,
        ControlPlaneTriggerTemplatePropagationResultSchema,
        jsonRequest("POST", input),
      );
    },
    create(input: ControlPlaneTriggerTemplateInput) {
      return requestData("/api/triggers", TriggerTemplateSchema, jsonRequest("POST", ControlPlaneTriggerTemplateInputSchema.parse(input)));
    },
    update(configHash: string, input: ControlPlaneTriggerTemplateInput) {
      return requestData(`/api/triggers/${encodeURIComponent(configHash)}`, TriggerMutationResultSchema, jsonRequest("PUT", ControlPlaneTriggerTemplateInputSchema.parse(input)));
    },
    remove(configHash: string) {
      return requestData(`/api/triggers/${encodeURIComponent(configHash)}`, TriggerMutationResultSchema, jsonRequest("DELETE"));
    },
    apply(configHash: string, input: { instanceIds: readonly string[]; target: z.infer<typeof TriggerTargetSchema>; enabled?: boolean }) {
      return requestData(`/api/triggers/${encodeURIComponent(configHash)}/apply`, TriggerApplyResultSchema, jsonRequest("POST", input));
    },
    bindSession(instanceId: string, sessionId: string, configHash: string) {
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/triggers`,
        TriggerBindingSchema,
        jsonRequest("POST", { configHash }),
      );
    },
    unbindSession(instanceId: string, sessionId: string, configHash: string) {
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/triggers/${encodeURIComponent(configHash)}`,
        SessionTriggerUnbindResultSchema,
        jsonRequest("DELETE"),
      );
    },
    run(instanceId: string, configHash: string, deploymentId?: string) {
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/triggers/${encodeURIComponent(configHash)}/run`,
        ControlPlaneTriggerRunResultSchema,
        jsonRequest("POST", deploymentId ? { deploymentId } : {}),
      );
    },
    listSessionTriggers(instanceId: string, sessionId: string, signal?: AbortSignal) {
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/triggers`,
        SessionTriggerSnapshotSchema,
        jsonRequest("GET", undefined, signal),
      );
    },
    syncSessionTriggers(instanceId: string, sessionId: string, sinceRevision: number, signal?: AbortSignal) {
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/triggers?sinceRevision=${encodeURIComponent(String(sinceRevision))}`,
        SessionTriggerDeltaSchema,
        jsonRequest("GET", undefined, signal),
      );
    },
    createSessionTrigger(instanceId: string, sessionId: string, input: SessionTriggerCreateInput) {
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/triggers`,
        SessionTriggerMutationResultSchema,
        jsonRequest("POST", input),
      );
    },
    applySessionTriggerTemplate(instanceId: string, sessionId: string, input: SessionTriggerApplyTemplateInput & { templateId: string }) {
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/triggers/apply`,
        SessionTriggerMutationResultSchema,
        jsonRequest("POST", input),
      );
    },
    listSessionTriggerRuns(instanceId: string, sessionId: string) {
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/triggers/runs`,
        z.array(SessionTriggerRunSchema),
        jsonRequest("GET"),
      );
    },
    updateSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string, input: SessionTriggerUpdateInput) {
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/triggers/${encodeURIComponent(sessionTriggerId)}`,
        SessionTriggerSchema,
        jsonRequest("PATCH", input),
      );
    },
    removeSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string) {
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/session-triggers/${encodeURIComponent(sessionTriggerId)}`,
        SessionTriggerDeleteResultSchema,
        jsonRequest("DELETE"),
      );
    },
    cancelSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string) {
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/triggers/${encodeURIComponent(sessionTriggerId)}/cancel`,
        SessionTriggerSchema,
        jsonRequest("POST"),
      );
    },
    runSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string, input: SessionTriggerRunRequest = {}) {
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/triggers/${encodeURIComponent(sessionTriggerId)}/run`,
        SessionTriggerRunAdmissionResultSchema,
        jsonRequest("POST", input),
      );
    },
  };
}

export type ControlPlaneTriggersApi = ReturnType<typeof createControlPlaneTriggersApi>;
