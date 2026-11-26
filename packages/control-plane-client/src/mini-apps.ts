import { z } from "zod";
import {
  MiniAppBridgeAiSessionCreateInputSchema,
  MiniAppBridgeAiSessionCreateResultSchema,
  MiniAppBridgeAiSessionListInputSchema,
  MiniAppBridgeAiSessionListResultSchema,
  MiniAppBridgeAiSessionReadInputSchema,
  MiniAppBridgeAiSessionReadResultSchema,
  MiniAppBridgeAiSessionTurnReadInputSchema,
  MiniAppBridgeAiSessionTurnReadResultSchema,
  MiniAppBridgeCloseResultSchema,
  MiniAppBridgeFileReadInputSchema,
  MiniAppBridgeFileReadResultSchema,
  MiniAppBridgeSessionCreateInputSchema,
  MiniAppBridgeSessionSchema,
  MiniAppBridgeScriptExecuteInputSchema,
  MiniAppBridgeScriptRunInputSchema,
  MiniAppScriptRunSchema,
  MiniAppCreateInputSchema,
  MiniAppEventsPageSchema,
  MiniAppFrontendFileExpectationSchema,
  MiniAppFrontendDeliverySchema,
  MiniAppOpenInputSchema,
  MiniAppOpeningLeaseSchema,
  MiniAppRecordSchema,
  MiniAppSettingsSchema,
  MiniAppSettingsUpdateInputSchema,
  MiniAppSnapshotSchema,
  MiniAppUpdateInputSchema,
  assertSafeMiniAppRelativePath,
  type MiniAppCreateInput,
  type MiniAppBridgeAiSessionCreateInput,
  type MiniAppBridgeAiSessionListInput,
  type MiniAppBridgeAiSessionReadInput,
  type MiniAppBridgeAiSessionTurnReadInput,
  type MiniAppBridgeFileReadInput,
  type MiniAppBridgeSessionCreateInput,
  type MiniAppBridgeScriptExecuteInput,
  type MiniAppBridgeScriptRunInput,
  type MiniAppFrontendFileExpectation,
  type MiniAppOpenInput,
  type MiniAppSettingsUpdateInput,
  type MiniAppUpdateInput,
} from "@task-handoff/protocol/mini-apps";
import type { ControlPlaneClientTransport } from "./transport.ts";
import { jsonRequest } from "./json-request.ts";
import { binaryUnsupported } from "./errors.ts";

const DataSchema = <T extends z.ZodType>(schema: T) => z.object({ data: schema }).strict();

function miniAppBase(instanceId: string) {
  return `/api/controlled-instances/${encodeURIComponent(instanceId)}/mini-apps`;
}

function bridgeBase(instanceId: string, appId: string, sessionId?: string) {
  const base = `${miniAppBase(instanceId)}/${encodeURIComponent(appId)}/bridge/sessions`;
  return sessionId ? `${base}/${encodeURIComponent(sessionId)}` : base;
}

export function createControlPlaneMiniAppsApi(transport: ControlPlaneClientTransport) {
  const requestData = async <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) =>
    (await transport.request(path, DataSchema(schema), init)).data;
  return {
    snapshot(instanceId: string, signal?: AbortSignal) {
      return requestData(miniAppBase(instanceId), MiniAppSnapshotSchema, { signal });
    },
    events(instanceId: string, after = 0, limit?: number, signal?: AbortSignal) {
      const query = new URLSearchParams({ after: String(after) });
      if (limit !== undefined) query.set("limit", String(limit));
      return requestData(`${miniAppBase(instanceId)}/events?${query}`, MiniAppEventsPageSchema, { signal });
    },
    settings(instanceId: string, signal?: AbortSignal) {
      return requestData(`${miniAppBase(instanceId)}/settings`, MiniAppSettingsSchema, { signal });
    },
    updateSettings(instanceId: string, input: MiniAppSettingsUpdateInput) {
      return requestData(
        `${miniAppBase(instanceId)}/settings`,
        MiniAppSettingsSchema,
        jsonRequest("PATCH", MiniAppSettingsUpdateInputSchema.parse(input)),
      );
    },
    create(instanceId: string, input: MiniAppCreateInput) {
      return requestData(miniAppBase(instanceId), MiniAppRecordSchema, jsonRequest("POST", MiniAppCreateInputSchema.parse(input)));
    },
    update(instanceId: string, appId: string, input: MiniAppUpdateInput) {
      return requestData(
        `${miniAppBase(instanceId)}/${encodeURIComponent(appId)}`,
        MiniAppRecordSchema,
        jsonRequest("PATCH", MiniAppUpdateInputSchema.parse(input)),
      );
    },
    archive(instanceId: string, appId: string) {
      return requestData(`${miniAppBase(instanceId)}/${encodeURIComponent(appId)}/archive`, MiniAppRecordSchema, jsonRequest("POST"));
    },
    restore(instanceId: string, appId: string) {
      return requestData(`${miniAppBase(instanceId)}/${encodeURIComponent(appId)}/restore`, MiniAppRecordSchema, jsonRequest("POST"));
    },
    remove(instanceId: string, appId: string) {
      return requestData(
        `${miniAppBase(instanceId)}/${encodeURIComponent(appId)}`,
        z.object({ deleted: z.boolean() }).strict(),
        { method: "DELETE" },
      );
    },
    acquireOpening(instanceId: string, appId: string, input: MiniAppOpenInput) {
      return requestData(
        `${miniAppBase(instanceId)}/${encodeURIComponent(appId)}/openings`,
        MiniAppOpeningLeaseSchema,
        jsonRequest("POST", MiniAppOpenInputSchema.parse(input)),
      );
    },
    renewOpening(instanceId: string, appId: string, leaseId: string) {
      return requestData(
        `${miniAppBase(instanceId)}/${encodeURIComponent(appId)}/openings/${encodeURIComponent(leaseId)}/renew`,
        MiniAppOpeningLeaseSchema,
        { method: "POST" },
      );
    },
    releaseOpening(instanceId: string, appId: string, leaseId: string) {
      return requestData(
        `${miniAppBase(instanceId)}/${encodeURIComponent(appId)}/openings/${encodeURIComponent(leaseId)}`,
        z.object({ released: z.boolean() }).strict(),
        { method: "DELETE" },
      );
    },
    frontend(instanceId: string, appId: string, signal?: AbortSignal) {
      return requestData(
        `${miniAppBase(instanceId)}/${encodeURIComponent(appId)}/frontend`,
        MiniAppFrontendDeliverySchema,
        { signal },
      );
    },
    frontendFile(instanceId: string, appId: string, filePath: string, expected: MiniAppFrontendFileExpectation, signal?: AbortSignal) {
      if (!transport.requestBinary) throw binaryUnsupported();
      const safePath = assertSafeMiniAppRelativePath(filePath);
      const revision = MiniAppFrontendFileExpectationSchema.parse(expected);
      const query = new URLSearchParams({ revision: String(revision.revision), digest: revision.digest });
      return transport.requestBinary(
        `${miniAppBase(instanceId)}/${encodeURIComponent(appId)}/frontend/files/${safePath.split("/").map(encodeURIComponent).join("/")}?${query}`,
        { signal },
      );
    },
    createBridgeSession(instanceId: string, appId: string, input: MiniAppBridgeSessionCreateInput) {
      return requestData(
        bridgeBase(instanceId, appId),
        MiniAppBridgeSessionSchema,
        jsonRequest("POST", MiniAppBridgeSessionCreateInputSchema.parse(input)),
      );
    },
    readBridgeFile(instanceId: string, appId: string, sessionId: string, input: MiniAppBridgeFileReadInput) {
      return requestData(
        `${bridgeBase(instanceId, appId, sessionId)}/files/read`,
        MiniAppBridgeFileReadResultSchema,
        jsonRequest("POST", MiniAppBridgeFileReadInputSchema.parse(input)),
      );
    },
    listBridgeAiSessions(instanceId: string, appId: string, sessionId: string, input: MiniAppBridgeAiSessionListInput = { page: 1, pageSize: 20 }) {
      return requestData(
        `${bridgeBase(instanceId, appId, sessionId)}/ai-sessions/list`,
        MiniAppBridgeAiSessionListResultSchema,
        jsonRequest("POST", MiniAppBridgeAiSessionListInputSchema.parse(input)),
      );
    },
    readBridgeAiSession(instanceId: string, appId: string, sessionId: string, input: MiniAppBridgeAiSessionReadInput) {
      return requestData(
        `${bridgeBase(instanceId, appId, sessionId)}/ai-sessions/read`,
        MiniAppBridgeAiSessionReadResultSchema,
        jsonRequest("POST", MiniAppBridgeAiSessionReadInputSchema.parse(input)),
      );
    },
    readBridgeAiSessionTurn(instanceId: string, appId: string, sessionId: string, input: MiniAppBridgeAiSessionTurnReadInput) {
      return requestData(
        `${bridgeBase(instanceId, appId, sessionId)}/ai-sessions/turns/read`,
        MiniAppBridgeAiSessionTurnReadResultSchema,
        jsonRequest("POST", MiniAppBridgeAiSessionTurnReadInputSchema.parse(input)),
      );
    },
    createBridgeAiSession(instanceId: string, appId: string, sessionId: string, input: MiniAppBridgeAiSessionCreateInput) {
      return requestData(
        `${bridgeBase(instanceId, appId, sessionId)}/ai-sessions/create`,
        MiniAppBridgeAiSessionCreateResultSchema,
        jsonRequest("POST", MiniAppBridgeAiSessionCreateInputSchema.parse(input)),
      );
    },
    executeBridgeScript(instanceId: string, appId: string, sessionId: string, input: MiniAppBridgeScriptExecuteInput) {
      return requestData(
        `${bridgeBase(instanceId, appId, sessionId)}/scripts/execute`,
        MiniAppScriptRunSchema,
        jsonRequest("POST", MiniAppBridgeScriptExecuteInputSchema.parse(input)),
      );
    },
    readBridgeScriptRun(instanceId: string, appId: string, sessionId: string, input: MiniAppBridgeScriptRunInput) {
      return requestData(
        `${bridgeBase(instanceId, appId, sessionId)}/scripts/runs/read`,
        MiniAppScriptRunSchema,
        jsonRequest("POST", MiniAppBridgeScriptRunInputSchema.parse(input)),
      );
    },
    cancelBridgeScriptRun(instanceId: string, appId: string, sessionId: string, input: MiniAppBridgeScriptRunInput) {
      return requestData(
        `${bridgeBase(instanceId, appId, sessionId)}/scripts/runs/cancel`,
        MiniAppScriptRunSchema,
        jsonRequest("POST", MiniAppBridgeScriptRunInputSchema.parse(input)),
      );
    },
    closeBridgeSession(instanceId: string, appId: string, sessionId: string) {
      return requestData(
        bridgeBase(instanceId, appId, sessionId),
        MiniAppBridgeCloseResultSchema,
        { method: "DELETE" },
      );
    },
  };
}

export type ControlPlaneMiniAppsApi = ReturnType<typeof createControlPlaneMiniAppsApi>;
