import { z } from "zod";
import {
  ThMiniAppBridgeCancelInputSchema,
  ThMiniAppBridgeCancelResultSchema,
  ThMiniAppBridgeCatalogResultSchema,
  ThMiniAppBridgeCloseResultSchema,
  ThMiniAppBridgeInvokeInputSchema,
  ThMiniAppBridgeInvokeResultSchema,
  ThMiniAppBridgeSessionCreateInputSchema,
  ThMiniAppBridgeSessionSchema,
  ThMiniAppCreateInputSchema,
  ThMiniAppLifecycleInputSchema,
  type ThMiniAppLifecycleInput,
  ThMiniAppEntryDocumentInputSchema,
  ThMiniAppEntryDocumentResultSchema,
  ThMiniAppEventsPageSchema,
  ThMiniAppFrontendFileExpectationSchema,
  ThMiniAppFrontendDeliverySchema,
  ThMiniAppOpenInputSchema,
  ThMiniAppOpeningLeaseSchema,
  ThMiniAppRecordSchema,
  ThMiniAppSettingsSchema,
  ThMiniAppSettingsUpdateInputSchema,
  ThMiniAppSnapshotSchema,
  ThMiniAppUpdateInputSchema,
  assertSafeThMiniAppRelativePath,
  type ThMiniAppBridgeCancelInput,
  type ThMiniAppBridgeInvokeInput,
  type ThMiniAppBridgeSessionCreateInput,
  type ThMiniAppCreateInput,
  type ThMiniAppEntryDocumentInput,
  type ThMiniAppFrontendFileExpectation,
  type ThMiniAppOpenInput,
  type ThMiniAppSettingsUpdateInput,
  type ThMiniAppUpdateInput,
} from "@task-handoff/protocol/th-mini-apps";
import type { ControlPlaneClientTransport } from "./transport.ts";
import { jsonRequest } from "./json-request.ts";
import { binaryUnsupported } from "./errors.ts";
import {
  ThMiniAppDebugClaimInputSchema,
  ThMiniAppDebugClaimResultSchema,
  ThMiniAppDebugDenyResultSchema,
  ThMiniAppDebugHostRequestInputSchema,
  ThMiniAppDebugRequestSnapshotSchema,
  ThMiniAppDebugRequestSchema,
  ThMiniAppDebugSessionActivateInputSchema,
  ThMiniAppDebugSessionReadySchema,
  type ThMiniAppDebugClaimInput,
  type ThMiniAppDebugHostRequestInput,
  type ThMiniAppDebugSessionActivateInput,
} from "@task-handoff/protocol/th-mini-app-debug";
import {
  ThMiniAppAgentInvocationClaimInputSchema,
  ThMiniAppAgentInvocationClaimSchema,
  ThMiniAppAgentInvocationListSchema,
  ThMiniAppAgentInvocationResultAcceptedSchema,
  ThMiniAppAgentInvocationResultInputSchema,
  ThMiniAppAgentToolCatalogSchema,
  ThMiniAppSessionWidgetChangeSchema,
  ThMiniAppSessionWidgetDismissInputSchema,
  ThMiniAppSessionWidgetSnapshotSchema,
  ThMiniAppWidgetEligibilitySchema,
  type ThMiniAppAgentInvocationClaimInput,
  type ThMiniAppAgentInvocationResultInput,
  type ThMiniAppSessionWidgetDismissInput,
} from "@task-handoff/protocol/th-mini-app-widget";
import {
  ThMiniAppCatalogMutationResultSchema,
  ThMiniAppCatalogSnapshotSchema,
  ThMiniAppCatalogSourceCreateInputSchema,
  ThMiniAppCatalogSourceUpdateInputSchema,
  ThMiniAppStoreInstallInputSchema,
  ThMiniAppStoreInstallResultSchema,
  type ThMiniAppCatalogSourceCreateInput,
  type ThMiniAppCatalogSourceUpdateInput,
  type ThMiniAppStoreInstallInput,
} from "@task-handoff/protocol/th-mini-app-catalog";

const DataSchema = <T extends z.ZodType>(schema: T) => z.object({ data: schema });

function thMiniAppBase(instanceId: string) {
  return `/api/controlled-instances/${encodeURIComponent(instanceId)}/th-mini-apps`;
}

function bridgeBase(instanceId: string, appId: string, sessionId?: string) {
  const base = `${thMiniAppBase(instanceId)}/${encodeURIComponent(appId)}/bridge/sessions`;
  return sessionId ? `${base}/${encodeURIComponent(sessionId)}` : base;
}

function debugBase(instanceId: string, appId: string) {
  return `${thMiniAppBase(instanceId)}/${encodeURIComponent(appId)}/debug`;
}

function instanceDebugBase(instanceId: string) {
  return `${thMiniAppBase(instanceId)}/debug`;
}

function sessionWidgetBase(instanceId: string, sessionId: string) {
  return `/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/th-mini-app-widget`;
}

function catalogSourceBase(sourceId: string) {
  return `/api/th-mini-app-catalog/sources/${encodeURIComponent(sourceId)}`;
}

export function createControlPlaneThMiniAppsApi(transport: ControlPlaneClientTransport) {
  const requestData = async <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) =>
    (await transport.request(path, DataSchema(schema), init)).data;
  return {
    storeCatalog(signal?: AbortSignal) {
      return requestData("/api/th-mini-app-catalog", ThMiniAppCatalogSnapshotSchema, { signal });
    },
    addStoreCatalogSource(input: ThMiniAppCatalogSourceCreateInput) {
      return requestData(
        "/api/th-mini-app-catalog/sources",
        ThMiniAppCatalogMutationResultSchema,
        jsonRequest("POST", ThMiniAppCatalogSourceCreateInputSchema.parse(input)),
      );
    },
    updateStoreCatalogSource(sourceId: string, input: ThMiniAppCatalogSourceUpdateInput) {
      return requestData(
        catalogSourceBase(sourceId),
        ThMiniAppCatalogMutationResultSchema,
        jsonRequest("PATCH", ThMiniAppCatalogSourceUpdateInputSchema.parse(input)),
      );
    },
    refreshStoreCatalogSource(sourceId: string) {
      return requestData(
        `${catalogSourceBase(sourceId)}/refresh`,
        ThMiniAppCatalogMutationResultSchema,
        jsonRequest("POST", {}),
      );
    },
    removeStoreCatalogSource(sourceId: string) {
      return requestData(
        catalogSourceBase(sourceId),
        ThMiniAppCatalogMutationResultSchema,
        { method: "DELETE" },
      );
    },
    installFromStore(instanceId: string, input: Omit<ThMiniAppStoreInstallInput, "instanceId">) {
      const parsed = ThMiniAppStoreInstallInputSchema.parse({ ...input, instanceId });
      return requestData(
        `${thMiniAppBase(instanceId)}/store/install`,
        ThMiniAppStoreInstallResultSchema,
        jsonRequest("POST", {
          miniAppId: parsed.miniAppId,
          clientRequestId: parsed.clientRequestId,
          ...(parsed.expectedRevision === undefined ? {} : { expectedRevision: parsed.expectedRevision }),
          overwriteLocalChanges: parsed.overwriteLocalChanges,
        }),
      );
    },
    snapshot(instanceId: string, signal?: AbortSignal) {
      return requestData(thMiniAppBase(instanceId), ThMiniAppSnapshotSchema, { signal });
    },
    events(instanceId: string, after = 0, limit?: number, signal?: AbortSignal) {
      const query = new URLSearchParams({ after: String(after) });
      if (limit !== undefined) query.set("limit", String(limit));
      return requestData(`${thMiniAppBase(instanceId)}/events?${query}`, ThMiniAppEventsPageSchema, { signal });
    },
    settings(instanceId: string, signal?: AbortSignal) {
      return requestData(`${thMiniAppBase(instanceId)}/settings`, ThMiniAppSettingsSchema, { signal });
    },
    widgetEligibility(instanceId: string, signal?: AbortSignal) {
      return requestData(`${thMiniAppBase(instanceId)}/widgets`, ThMiniAppWidgetEligibilitySchema, { signal });
    },
    agentToolCatalog(instanceId: string, appId: string, signal?: AbortSignal) {
      return requestData(`${thMiniAppBase(instanceId)}/${encodeURIComponent(appId)}/agent-tools`, ThMiniAppAgentToolCatalogSchema, { signal });
    },
    sessionWidget(instanceId: string, sessionId: string, signal?: AbortSignal) {
      return requestData(sessionWidgetBase(instanceId, sessionId), ThMiniAppSessionWidgetSnapshotSchema, { signal });
    },
    dismissSessionWidget(instanceId: string, sessionId: string, input: ThMiniAppSessionWidgetDismissInput = {}) {
      return requestData(
        sessionWidgetBase(instanceId, sessionId),
        ThMiniAppSessionWidgetChangeSchema,
        jsonRequest("DELETE", ThMiniAppSessionWidgetDismissInputSchema.parse(input)),
      );
    },
    agentInvocations(instanceId: string, sessionId: string, signal?: AbortSignal) {
      return requestData(`${sessionWidgetBase(instanceId, sessionId)}/invocations`, ThMiniAppAgentInvocationListSchema, { signal });
    },
    claimAgentInvocation(instanceId: string, sessionId: string, input: ThMiniAppAgentInvocationClaimInput) {
      return requestData(
        `${sessionWidgetBase(instanceId, sessionId)}/invocations/claim`,
        ThMiniAppAgentInvocationClaimSchema,
        jsonRequest("POST", ThMiniAppAgentInvocationClaimInputSchema.parse({ ...input, sessionId })),
      );
    },
    completeAgentInvocation(instanceId: string, sessionId: string, input: ThMiniAppAgentInvocationResultInput) {
      return requestData(
        `${sessionWidgetBase(instanceId, sessionId)}/invocations/result`,
        ThMiniAppAgentInvocationResultAcceptedSchema,
        jsonRequest("POST", ThMiniAppAgentInvocationResultInputSchema.parse(input)),
      );
    },
    updateSettings(instanceId: string, input: ThMiniAppSettingsUpdateInput) {
      return requestData(
        `${thMiniAppBase(instanceId)}/settings`,
        ThMiniAppSettingsSchema,
        jsonRequest("PATCH", ThMiniAppSettingsUpdateInputSchema.parse(input)),
      );
    },
    create(instanceId: string, input: ThMiniAppCreateInput) {
      return requestData(thMiniAppBase(instanceId), ThMiniAppRecordSchema, jsonRequest("POST", ThMiniAppCreateInputSchema.parse(input)));
    },
    update(instanceId: string, appId: string, input: ThMiniAppUpdateInput) {
      return requestData(
        `${thMiniAppBase(instanceId)}/${encodeURIComponent(appId)}`,
        ThMiniAppRecordSchema,
        jsonRequest("PATCH", ThMiniAppUpdateInputSchema.parse(input)),
      );
    },
    lifecycle(instanceId: string, appId: string, input: ThMiniAppLifecycleInput) {
      return requestData(`${thMiniAppBase(instanceId)}/${encodeURIComponent(appId)}/lifecycle`, ThMiniAppRecordSchema,
        jsonRequest("POST", ThMiniAppLifecycleInputSchema.parse(input)));
    },
    clearTemporary(instanceId: string) {
      return requestData(`${thMiniAppBase(instanceId)}/clear-temporary`, z.object({ removed: z.number().int().nonnegative() }), jsonRequest("POST"));
    },
    archive(instanceId: string, appId: string) {
      return requestData(`${thMiniAppBase(instanceId)}/${encodeURIComponent(appId)}/archive`, ThMiniAppRecordSchema, jsonRequest("POST"));
    },
    restore(instanceId: string, appId: string) {
      return requestData(`${thMiniAppBase(instanceId)}/${encodeURIComponent(appId)}/restore`, ThMiniAppRecordSchema, jsonRequest("POST"));
    },
    remove(instanceId: string, appId: string) {
      return requestData(
        `${thMiniAppBase(instanceId)}/${encodeURIComponent(appId)}`,
        z.object({ deleted: z.boolean() }),
        { method: "DELETE" },
      );
    },
    acquireOpening(instanceId: string, appId: string, input: ThMiniAppOpenInput) {
      return requestData(
        `${thMiniAppBase(instanceId)}/${encodeURIComponent(appId)}/openings`,
        ThMiniAppOpeningLeaseSchema,
        jsonRequest("POST", ThMiniAppOpenInputSchema.parse(input)),
      );
    },
    renewOpening(instanceId: string, appId: string, leaseId: string) {
      return requestData(
        `${thMiniAppBase(instanceId)}/${encodeURIComponent(appId)}/openings/${encodeURIComponent(leaseId)}/renew`,
        ThMiniAppOpeningLeaseSchema,
        { method: "POST" },
      );
    },
    releaseOpening(instanceId: string, appId: string, leaseId: string) {
      return requestData(
        `${thMiniAppBase(instanceId)}/${encodeURIComponent(appId)}/openings/${encodeURIComponent(leaseId)}`,
        z.object({ released: z.boolean() }),
        { method: "DELETE" },
      );
    },
    authorizeEntryDocument(instanceId: string, appId: string, leaseId: string, input: ThMiniAppEntryDocumentInput = {}) {
      return requestData(
        `${thMiniAppBase(instanceId)}/${encodeURIComponent(appId)}/openings/${encodeURIComponent(leaseId)}/entry-document`,
        ThMiniAppEntryDocumentResultSchema,
        jsonRequest("POST", ThMiniAppEntryDocumentInputSchema.parse(input)),
      );
    },
    frontend(instanceId: string, appId: string, signal?: AbortSignal) {
      return requestData(
        `${thMiniAppBase(instanceId)}/${encodeURIComponent(appId)}/frontend`,
        ThMiniAppFrontendDeliverySchema,
        { signal },
      );
    },
    frontendFile(instanceId: string, appId: string, filePath: string, expected: ThMiniAppFrontendFileExpectation, signal?: AbortSignal) {
      if (!transport.requestBinary) throw binaryUnsupported();
      const safePath = assertSafeThMiniAppRelativePath(filePath);
      const revision = ThMiniAppFrontendFileExpectationSchema.parse(expected);
      const query = new URLSearchParams({ revision: String(revision.revision), digest: revision.digest });
      return transport.requestBinary(
        `${thMiniAppBase(instanceId)}/${encodeURIComponent(appId)}/frontend/files/${safePath.split("/").map(encodeURIComponent).join("/")}?${query}`,
        { signal },
      );
    },
    createBridgeSession(instanceId: string, appId: string, input: ThMiniAppBridgeSessionCreateInput) {
      return requestData(
        bridgeBase(instanceId, appId),
        ThMiniAppBridgeSessionSchema,
        jsonRequest("POST", ThMiniAppBridgeSessionCreateInputSchema.parse(input)),
      );
    },
    invokeBridge(instanceId: string, appId: string, sessionId: string, input: ThMiniAppBridgeInvokeInput) {
      return requestData(
        `${bridgeBase(instanceId, appId, sessionId)}/backend/invoke`,
        ThMiniAppBridgeInvokeResultSchema,
        jsonRequest("POST", ThMiniAppBridgeInvokeInputSchema.parse(input)),
      );
    },
    cancelBridge(instanceId: string, appId: string, sessionId: string, input: ThMiniAppBridgeCancelInput) {
      return requestData(
        `${bridgeBase(instanceId, appId, sessionId)}/backend/cancel`,
        ThMiniAppBridgeCancelResultSchema,
        jsonRequest("POST", ThMiniAppBridgeCancelInputSchema.parse(input)),
      );
    },
    catalogBridge(instanceId: string, appId: string, sessionId: string) {
      return requestData(
        `${bridgeBase(instanceId, appId, sessionId)}/backend/catalog`,
        ThMiniAppBridgeCatalogResultSchema,
        jsonRequest("POST", {}),
      );
    },
    closeBridgeSession(instanceId: string, appId: string, sessionId: string) {
      return requestData(
        bridgeBase(instanceId, appId, sessionId),
        ThMiniAppBridgeCloseResultSchema,
        { method: "DELETE" },
      );
    },
    createDebugRequest(instanceId: string, appId: string, input: ThMiniAppDebugHostRequestInput) {
      const parsed = ThMiniAppDebugHostRequestInputSchema.parse(input);
      return requestData(
        `${debugBase(instanceId, appId)}/requests`,
        ThMiniAppDebugRequestSchema,
        jsonRequest("POST", parsed),
      );
    },
    debugRequests(instanceId: string, signal?: AbortSignal) {
      return requestData(
        `${instanceDebugBase(instanceId)}/requests`,
        ThMiniAppDebugRequestSnapshotSchema,
        { signal },
      );
    },
    claimDebugRequest(instanceId: string, appId: string, input: ThMiniAppDebugClaimInput) {
      const parsed = ThMiniAppDebugClaimInputSchema.parse(input);
      return requestData(
        `${debugBase(instanceId, appId)}/requests/${encodeURIComponent(parsed.requestRef)}/claim`,
        ThMiniAppDebugClaimResultSchema,
        jsonRequest("POST", { hostRef: parsed.hostRef }),
      );
    },
    denyDebugRequest(instanceId: string, appId: string, requestRef: string) {
      return requestData(
        `${debugBase(instanceId, appId)}/requests/${encodeURIComponent(requestRef)}/deny`,
        ThMiniAppDebugDenyResultSchema,
        jsonRequest("POST"),
      );
    },
    activateDebugSession(instanceId: string, appId: string, input: ThMiniAppDebugSessionActivateInput) {
      const parsed = ThMiniAppDebugSessionActivateInputSchema.parse(input);
      return requestData(
        `${debugBase(instanceId, appId)}/requests/${encodeURIComponent(parsed.requestRef)}/activate`,
        ThMiniAppDebugSessionReadySchema,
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
        z.object({ closed: z.boolean() }),
        { method: "DELETE" },
      );
    },
  };
}

export type ControlPlaneThMiniAppsApi = ReturnType<typeof createControlPlaneThMiniAppsApi>;
