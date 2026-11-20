import { createHash } from "node:crypto";
import type { KubernetesObject } from "@kubernetes/client-node";

export const KUBERNETES_OWNER_LABEL = "taskhandoff.com/owner";
export const KUBERNETES_RESOURCE_ROLES = ["deployment", "service", "private-config", "storage"] as const;
export type KubernetesResourceRole = typeof KUBERNETES_RESOURCE_ROLES[number];
export type KubernetesInstanceOwner = { nodeId: string; runtimeId: string; instanceId: string };

// Wire IDs are opaque, including historical values which cannot be label values.
// Hash only this adapter's projection; never rewrite the authoritative business ID.
function labelId(value: string) {
  return `h${createHash("sha256").update(value).digest("base64url")}x`;
}

export function instanceSelector(owner: KubernetesInstanceOwner) {
  return {
    [KUBERNETES_OWNER_LABEL]: "node-agent",
    "taskhandoff.com/node-id": labelId(owner.nodeId),
    "taskhandoff.com/runtime-id": labelId(owner.runtimeId),
    "taskhandoff.com/instance-id": labelId(owner.instanceId),
  };
}

export function ownerSelector(nodeId: string, runtimeId: string) {
  return {
    [KUBERNETES_OWNER_LABEL]: "node-agent",
    "taskhandoff.com/node-id": labelId(nodeId),
    "taskhandoff.com/runtime-id": labelId(runtimeId),
  };
}

export function selectorString(labels: Record<string, string>) {
  return Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join(",");
}

export function instanceResourceName(owner: KubernetesInstanceOwner, role: KubernetesResourceRole) {
  const digest = createHash("sha256").update(JSON.stringify([owner.nodeId, owner.runtimeId, owner.instanceId])).digest("hex");
  return `th-${digest.slice(0, 40)}-${role}`;
}

export function resourceLabels(owner: KubernetesInstanceOwner, role: KubernetesResourceRole) {
  return { ...instanceSelector(owner), "taskhandoff.com/resource-role": role };
}

export function assertResourceOwned(resource: KubernetesObject, expected: KubernetesObject) {
  const labels = expected.metadata?.labels;
  if (!labels?.[KUBERNETES_OWNER_LABEL]
    || !resource.metadata?.uid || !resource.metadata.resourceVersion
    || resource.apiVersion !== expected.apiVersion || resource.kind !== expected.kind
    || resource.metadata.name !== expected.metadata?.name || resource.metadata.namespace !== expected.metadata?.namespace
    || Object.entries(labels).some(([key, value]) => resource.metadata?.labels?.[key] !== value)) {
    throw Object.assign(new Error("Kubernetes resource ownership could not be verified."), {
      code: "KUBERNETES_RESOURCE_OWNERSHIP_CONFLICT", statusCode: 409,
    });
  }
}
