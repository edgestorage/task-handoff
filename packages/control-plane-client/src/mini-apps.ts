import { z } from "zod";
import {
  MiniAppBridgeCancelInputSchema,
  MiniAppBridgeCancelResultSchema,
  MiniAppBridgeCatalogResultSchema,
  MiniAppBridgeCloseResultSchema,
  MiniAppBridgeInvokeInputSchema,
  MiniAppBridgeInvokeResultSchema,
  MiniAppBridgeSessionCreateInputSchema,
  MiniAppBridgeSessionSchema,
  MiniAppCreateInputSchema,
  MiniAppEntryDocumentInputSchema,
  MiniAppEntryDocumentResultSchema,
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
  type MiniAppBridgeCancelInput,
  type MiniAppBridgeInvokeInput,
  type MiniAppBridgeSessionCreateInput,
  type MiniAppCreateInput,
  type MiniAppEntryDocumentInput,
  type MiniAppFrontendFileExpectation,
  type MiniAppOpenInput,
  type MiniAppSettingsUpdateInput,
  type MiniAppUpdateInput,
} from "@task-handoff/protocol/mini-apps";
import type { ControlPlaneClientTransport } from "./transport.ts";
import { jsonRequest } from "./json-request.ts";
import { binaryUnsupported } from "./errors.ts";
import {
  MiniAppDebugClaimInputSchema,
  MiniAppDebugClaimResultSchema,
  MiniAppDebugDenyResultSchema,
  MiniAppDebugHostRequestInputSchema,
  MiniAppDebugRequestSnapshotSchema,
  MiniAppDebugRequestSchema,
  MiniAppDebugSessionActivateInputSchema,
  MiniAppDebugSessionReadySchema,
  type MiniAppDebugClaimInput,
  type MiniAppDebugHostRequestInput,
  type MiniAppDebugSessionActivateInput,
} from "@task-handoff/protocol/mini-app-debug";

const DataSchema = <T extends z.ZodType>(schema: T) => z.object({ data: schema }).strict();

function miniAppBase(instanceId: string) {
  return `/api/controlled-instances/${encodeURIComponent(instanceId)}/mini-apps`;
}

function bridgeBase(instanceId: string, appId: string, sessionId?: string) {
  const base = `${miniAppBase(instanceId)}/${encodeURIComponent(appId)}/bridge/sessions`;
  return sessionId ? `${base}/${encodeURIComponent(sessionId)}` : base;
}

function debugBase(instanceId: string, appId: string) {
  return `${miniAppBase(instanceId)}/${encodeURIComponent(appId)}/debug`;
}

function instanceDebugBase(instanceId: string) {
  return `${miniAppBase(instanceId)}/debug`;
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
    authorizeEntryDocument(instanceId: string, appId: string, leaseId: string, input: MiniAppEntryDocumentInput = {}) {
      return requestData(
        `${miniAppBase(instanceId)}/${encodeURIComponent(appId)}/openings/${encodeURIComponent(leaseId)}/entry-document`,
        MiniAppEntryDocumentResultSchema,
        jsonRequest("POST", MiniAppEntryDocumentInputSchema.parse(input)),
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
    invokeBridge(instanceId: string, appId: string, sessionId: string, input: MiniAppBridgeInvokeInput) {
      return requestData(
        `${bridgeBase(instanceId, appId, sessionId)}/backend/invoke`,
        MiniAppBridgeInvokeResultSchema,
        jsonRequest("POST", MiniAppBridgeInvokeInputSchema.parse(input)),
      );
    },
    cancelBridge(instanceId: string, appId: string, sessionId: string, input: MiniAppBridgeCancelInput) {
      return requestData(
        `${bridgeBase(instanceId, appId, sessionId)}/backend/cancel`,
        MiniAppBridgeCancelResultSchema,
        jsonRequest("POST", MiniAppBridgeCancelInputSchema.parse(input)),
      );
    },
    catalogBridge(instanceId: string, appId: string, sessionId: string) {
      return requestData(
        `${bridgeBase(instanceId, appId, sessionId)}/backend/catalog`,
        MiniAppBridgeCatalogResultSchema,
        jsonRequest("POST", {}),
      );
    },
    closeBridgeSession(instanceId: string, appId: string, sessionId: string) {
      return requestData(
        bridgeBase(instanceId, appId, sessionId),
        MiniAppBridgeCloseResultSchema,
        { method: "DELETE" },
      );
    },
    createDebugRequest(instanceId: string, appId: string, input: MiniAppDebugHostRequestInput) {
      const parsed = MiniAppDebugHostRequestInputSchema.parse(input);
      return requestData(
        `${debugBase(instanceId, appId)}/requests`,
        MiniAppDebugRequestSchema,
        jsonRequest("POST", parsed),
      );
    },
    debugRequests(instanceId: string, signal?: AbortSignal) {
      return requestData(
        `${instanceDebugBase(instanceId)}/requests`,
        MiniAppDebugRequestSnapshotSchema,
        { signal },
      );
    },
    claimDebugRequest(instanceId: string, appId: string, input: MiniAppDebugClaimInput) {
      const parsed = MiniAppDebugClaimInputSchema.parse(input);
      return requestData(
        `${debugBase(instanceId, appId)}/requests/${encodeURIComponent(parsed.requestRef)}/claim`,
        MiniAppDebugClaimResultSchema,
        jsonRequest("POST", { hostRef: parsed.hostRef }),
      );
    },
    denyDebugRequest(instanceId: string, appId: string, requestRef: string) {
      return requestData(
        `${debugBase(instanceId, appId)}/requests/${encodeURIComponent(requestRef)}/deny`,
        MiniAppDebugDenyResultSchema,
        jsonRequest("POST"),
      );
    },
    activateDebugSession(instanceId: string, appId: string, input: MiniAppDebugSessionActivateInput) {
      const parsed = MiniAppDebugSessionActivateInputSchema.parse(input);
      return requestData(
        `${debugBase(instanceId, appId)}/requests/${encodeURIComponent(parsed.requestRef)}/activate`,
        MiniAppDebugSessionReadySchema,
        jsonRequest("POST", {
          debugSessionRef: parsed.debugSessionRef,
          targetRef: parsed.targetRef,
          viewId: parsed.viewId,
          bridgeSessionId: parsed.bridgeSessionId,
          openingLeaseId: parsed.openingLeaseId,
        }),
      );
    },
    closeDebugSession(instanceId: string, appId: string, debugSessionRef: string) {
      return requestData(
        `${debugBase(instanceId, appId)}/sessions/${encodeURIComponent(debugSessionRef)}`,
        z.object({ closed: z.boolean() }).strict(),
        { method: "DELETE" },
      );
    },
  };
}

export type ControlPlaneMiniAppsApi = ReturnType<typeof createControlPlaneMiniAppsApi>;
