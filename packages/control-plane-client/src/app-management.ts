import { z } from "zod";
import {
  AppManagementJobResponseSchema,
  AppManagementOperationRequestSchema,
  AppManagementSnapshotSchema,
  AppManagementUpdateCheckResponseSchema,
} from "@task-handoff/protocol/control-plane";
import { CustomAppCatalogSchema, CustomAppCatalogUpdateInputSchema, InstanceAppCatalogSchema, type CustomAppCatalogUpdateInput } from "@task-handoff/protocol/app-catalog";
import type { ControlPlaneClientTransport } from "./transport.ts";

const DataSchema = <T extends z.ZodType>(schema: T) => z.object({ data: schema });

export function createControlPlaneAppManagementApi(transport: ControlPlaneClientTransport) {
  const base = (instanceId: string) => `/api/controlled-instances/${encodeURIComponent(instanceId)}/apps`;
  const requestData = async <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => (
    (await transport.request(path, DataSchema(schema), init)).data
  );
  const requestOperation = (instanceId: string, appId: string, operation: "install" | "uninstall" | "update", requestId?: string, targetVersion?: string) => {
    const body = AppManagementOperationRequestSchema.parse({ requestId, targetVersion });
    return requestData(`${base(instanceId)}/${encodeURIComponent(appId)}/${operation}`, AppManagementJobResponseSchema, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  };
  return {
    management(instanceId: string, signal?: AbortSignal) {
      return requestData(`${base(instanceId)}/management`, AppManagementSnapshotSchema, { signal });
    },
    install(instanceId: string, appId: string, requestId?: string, targetVersion?: string) {
      return requestOperation(instanceId, appId, "install", requestId, targetVersion);
    },
    uninstall(instanceId: string, appId: string, requestId?: string) {
      return requestOperation(instanceId, appId, "uninstall", requestId);
    },
    update(instanceId: string, appId: string, requestId?: string, targetVersion?: string) {
      return requestOperation(instanceId, appId, "update", requestId, targetVersion);
    },
    updateCheck(instanceId: string, appId: string) {
      return requestData(`${base(instanceId)}/${encodeURIComponent(appId)}/update-check`, AppManagementUpdateCheckResponseSchema, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
    },
    job(instanceId: string, jobId: string, signal?: AbortSignal) {
      return requestData(`${base(instanceId)}/jobs/${encodeURIComponent(jobId)}`, AppManagementJobResponseSchema, { signal });
    },
    catalog(instanceId: string, signal?: AbortSignal) {
      return requestData(`${base(instanceId)}/catalog`, InstanceAppCatalogSchema, { signal });
    },
    customCatalog(instanceId: string, signal?: AbortSignal) {
      return requestData(`${base(instanceId)}/catalog/custom`, CustomAppCatalogSchema, { signal });
    },
    updateCustomCatalog(instanceId: string, input: CustomAppCatalogUpdateInput) {
      return requestData(`${base(instanceId)}/catalog/custom`, CustomAppCatalogSchema, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(CustomAppCatalogUpdateInputSchema.parse(input)),
      });
    },
  };
}
