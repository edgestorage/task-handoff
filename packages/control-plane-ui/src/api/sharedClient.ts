import { createControlPlaneClient, type ControlPlaneClientTransport } from "@task-handoff/control-plane-client";
import { api, withApiError } from "./client.ts";
import { requestJsonWithUploadProgress } from "./xhrUpload.ts";

function apiRoute(path: string) {
  return path.startsWith("/api/") ? path.slice("/api/".length) : path;
}

function contentDispositionFilename(value: string | null) {
  const raw = value ? /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(value)?.[1]?.trim() : undefined;
  if (!raw) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function createWebControlPlaneTransport(client: typeof api = api): ControlPlaneClientTransport {
  return {
    async request(path, schema, init, onUploadProgress) {
      const route = apiRoute(path);
      const payload = onUploadProgress
        ? await requestJsonWithUploadProgress(`/api/${route}`, init || {}, onUploadProgress)
        : await withApiError(client(route, init).json<unknown>());
      return schema.parse(payload);
    },

    async requestBinary(path, init = {}) {
      const headers = new Headers(init.headers);
      if (!headers.has("accept")) headers.set("accept", "application/octet-stream, */*");
      headers.set("accept-encoding", "identity");
      const response = await withApiError(client(apiRoute(path), { ...init, headers }));
      const filename = contentDispositionFilename(response.headers.get("content-disposition"));
      const contentType = response.headers.get("content-type") || undefined;
      const digest = response.headers.get("x-mini-app-file-digest") || undefined;
      return {
        body: new Uint8Array(await response.arrayBuffer()),
        ...(filename ? { filename } : {}),
        ...(contentType ? { contentType } : {}),
        ...(digest ? { digest } : {}),
      };
    },
  };
}

export const webControlPlaneTransport = createWebControlPlaneTransport();

export const sharedControlPlaneClient = createControlPlaneClient(webControlPlaneTransport);
export const sharedAiSessionsApi = sharedControlPlaneClient.aiSessions;
