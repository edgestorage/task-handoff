import { z } from "zod";
import {
  AppSessionDeltaResponseSchema,
  AppSessionAccessLeaseSchema,
  AppSessionAccessRevocationSchema,
  AppSessionLogsSchema,
  AppSessionRecordSchema,
  AppSessionsSnapshotSchema,
  AppTerminalInputSchema,
  AppTerminalInputResultSchema,
  type AppTerminalInput,
} from "@task-handoff/protocol/app-sessions";
import { AiSessionTerminalSnapshotQuerySchema, AiSessionTerminalSnapshotSchema } from "@task-handoff/protocol/ai-sessions";
import type { ControlPlaneClientTransport } from "./transport.ts";
import { binaryUnsupported } from "./errors.ts";

const DataSchema = <T extends z.ZodType>(schema: T) => z.object({ data: schema });
const LaunchAppSessionInputSchema = z.object({
  appId: z.string().trim().min(1).max(120),
  cwdFolderId: z.string().trim().min(1).max(120).optional(),
  /** 目标实例内的绝对工作目录；与 cwdFolderId 二选一。 */
  cwd: z.string().trim().min(1).max(512).optional(),
});
const RenameAppSessionInputSchema = z.object({
  title: z.string().trim().min(1).max(120),
});

export const ControlPlaneAppSessionsSchema = z.object({
  updatedAt: z.string().datetime(),
  instances: z.array(z.object({
    instanceId: z.string().trim().min(1).max(160),
    streamId: z.string().trim().min(1).max(240),
    appSessions: AppSessionsSnapshotSchema,
    revision: z.number().int().nonnegative().optional(),
    lastEventAt: z.string().datetime().optional(),
  })),
});

export function createControlPlaneAppSessionsApi(transport: ControlPlaneClientTransport) {
  const requestData = async <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => (
    (await transport.request(path, DataSchema(schema), init)).data
  );
  return {
    list(signal?: AbortSignal, instanceId?: string) {
      const query = instanceId ? `?instanceId=${encodeURIComponent(instanceId)}` : "";
      return requestData(`/api/app-sessions${query}`, ControlPlaneAppSessionsSchema, { signal });
    },
    refresh(signal?: AbortSignal, instanceId?: string) {
      const query = new URLSearchParams({ refresh: "true" });
      if (instanceId) query.set("instanceId", instanceId);
      return requestData(`/api/app-sessions?${query}`, ControlPlaneAppSessionsSchema, { signal });
    },
    launch(instanceId: string, input: LaunchAppSessionInput) {
      const { cwd, ...launch } = LaunchAppSessionInputSchema.parse(input);
      const body = { ...launch, ...(cwd ? { options: { cwd } } : {}) };
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/apps/sessions`,
        AppSessionRecordSchema,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      );
    },
    stop(instanceId: string, sessionId: string) {
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/apps/sessions/${encodeURIComponent(sessionId)}/stop`,
        AppSessionRecordSchema,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) },
      );
    },
    restart(instanceId: string, sessionId: string) {
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/apps/sessions/${encodeURIComponent(sessionId)}/restart`,
        AppSessionRecordSchema,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) },
      );
    },
    rename(instanceId: string, sessionId: string, title: string) {
      const body = RenameAppSessionInputSchema.parse({ title });
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/apps/sessions/${encodeURIComponent(sessionId)}`,
        AppSessionRecordSchema,
        { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      );
    },
    access(instanceId: string, sessionId: string) {
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/apps/sessions/${encodeURIComponent(sessionId)}/access`,
        AppSessionAccessLeaseSchema,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) },
      );
    },
    revokeAccess(instanceId: string, sessionId: string, token: string) {
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/apps/sessions/${encodeURIComponent(sessionId)}/access`,
        AppSessionAccessRevocationSchema,
        { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) },
      );
    },
    logs(instanceId: string, sessionId: string, maxBytes?: number, signal?: AbortSignal) {
      const query = maxBytes === undefined ? "" : `?maxBytes=${encodeURIComponent(String(maxBytes))}`;
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/apps/sessions/${encodeURIComponent(sessionId)}/logs${query}`,
        AppSessionLogsSchema,
        { signal },
      );
    },
    terminalInput(instanceId: string, sessionId: string, input: AppTerminalInput, signal?: AbortSignal) {
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/apps/sessions/${encodeURIComponent(sessionId)}/terminal-input`,
        AppTerminalInputResultSchema,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(AppTerminalInputSchema.parse(input)), signal },
      );
    },
    terminalSnapshot(instanceId: string, sessionId: string, tail?: number, signal?: AbortSignal) {
      const query = tail === undefined ? "" : `?tail=${encodeURIComponent(String(AiSessionTerminalSnapshotQuerySchema.parse({ tail }).tail))}`;
      return requestData(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/apps/sessions/${encodeURIComponent(sessionId)}/terminal-snapshot${query}`,
        AiSessionTerminalSnapshotSchema,
        { signal },
      );
    },
    async screenshot(instanceId: string, sessionId: string, signal?: AbortSignal) {
      if (!transport.requestBinary) throw binaryUnsupported();
      return transport.requestBinary(
        `/api/controlled-instances/${encodeURIComponent(instanceId)}/apps/sessions/${encodeURIComponent(sessionId)}/screenshot`,
        { signal },
      );
    },
    delta(instanceId: string, streamId: string, sinceRevision: number, signal?: AbortSignal) {
      const query = new URLSearchParams({ instanceId, streamId, sinceRevision: String(sinceRevision) });
      return requestData(`/api/app-sessions?${query}`, AppSessionDeltaResponseSchema, { signal });
    },
  };
}

export type ControlPlaneAppSessions = z.infer<typeof ControlPlaneAppSessionsSchema>;
export type LaunchAppSessionInput = z.infer<typeof LaunchAppSessionInputSchema>;
