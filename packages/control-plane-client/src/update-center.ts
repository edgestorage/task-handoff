import { z } from "zod";
import {
  UpdateCenterDeltaSchema,
  UpdateCenterPageSchema,
  UpdateCenterSummarySchema,
  type UpdateCenterCursor,
} from "@task-handoff/protocol/update-center";
import type { ControlPlaneClientTransport } from "./transport.ts";
import { jsonRequest } from "./json-request.ts";

const dataEnvelope = <T extends z.ZodType>(schema: T) => z.object({ data: schema }).strip();

export function createControlPlaneUpdateCenterApi(transport: ControlPlaneClientTransport) {
  const summary = dataEnvelope(UpdateCenterSummarySchema);
  const page = dataEnvelope(UpdateCenterPageSchema);
  const delta = dataEnvelope(UpdateCenterDeltaSchema);
  return {
    async summary(signal?: AbortSignal) {
      return (await transport.request("/api/update-center", summary, { signal })).data;
    },
    async page(after?: string, focus?: string, signal?: AbortSignal) {
      const query = new URLSearchParams();
      if (after) query.set("after", after);
      if (focus) query.set("focus", focus);
      return (await transport.request(`/api/update-center/targets?${query}`, page, { signal })).data;
    },
    async delta(cursor: UpdateCenterCursor, signal?: AbortSignal) {
      const query = new URLSearchParams({ streamId: cursor.streamId, revision: String(cursor.revision) });
      return (await transport.request(`/api/update-center/delta?${query}`, delta, { signal })).data;
    },
    async check() {
      return (await transport.request("/api/update-center/check", dataEnvelope(z.object({ checked: z.literal(true) }).strip()), jsonRequest("POST", {}))).data;
    },
  };
}
