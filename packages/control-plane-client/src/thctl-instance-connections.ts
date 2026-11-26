import { z } from "zod";
import {
  ThctlInstanceConnectionDecisionResultSchema,
  ThctlInstanceConnectionRevokeResultSchema,
  ThctlInstanceConnectionSnapshotSchema,
  thctlInstanceConnectionDecisionPath,
  thctlInstanceConnectionRevokePath,
  type ThctlInstanceConnectionDecision,
  type ThctlInstanceConnectionRevoke,
} from "@task-handoff/protocol/thctl-instance-connections";
import type { ControlPlaneClientTransport } from "./transport.ts";

const DataSchema = <T extends z.ZodType>(schema: T) => z.object({ data: schema }).strict();

function instanceRoute(instanceId: string) {
  return `/api/controlled-instances/${encodeURIComponent(instanceId)}/thctl-instance-connections`;
}

export function createControlPlaneThctlInstanceConnectionsApi(transport: ControlPlaneClientTransport) {
  const requestData = async <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => (
    (await transport.request(path, DataSchema(schema), init)).data
  );
  return {
    snapshot(instanceId: string, signal?: AbortSignal) {
      return requestData(instanceRoute(instanceId), ThctlInstanceConnectionSnapshotSchema, { signal });
    },
    decide(instanceId: string, requestRef: string, decision: ThctlInstanceConnectionDecision) {
      return requestData(
        `${instanceRoute(instanceId)}/requests/${encodeURIComponent(requestRef)}/decision`,
        ThctlInstanceConnectionDecisionResultSchema,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(decision),
        },
      );
    },
    revoke(instanceId: string, controlPlaneId: string, revocation: ThctlInstanceConnectionRevoke) {
      return requestData(
        `${instanceRoute(instanceId)}/connections/${encodeURIComponent(controlPlaneId)}`,
        ThctlInstanceConnectionRevokeResultSchema,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(revocation),
        },
      );
    },
  };
}
