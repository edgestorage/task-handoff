import type { ApprovalRequest } from "@task-handoff/protocol/operation-approvals";
import type { CloudDeviceTrustRequest, CloudDeviceTrustRoleOption, CloudDeviceTrustSnapshot } from "@task-handoff/protocol/device-trust";
import type { NodeAgentControlPlaneTrustRequest } from "@task-handoff/protocol/node-agent-control-plane-trust";
import { deviceTrustApprovalItems, operationApprovalItems } from "@task-handoff/control-plane-client";
import type { CloudNodeRelayTrust } from "../../../api/types";
import type { aiSessionApprovalItems } from "./aiSessionApprovals";
import type { storyDecisionInboxItems } from "./storyDecisionItems";
import type { BrowserAccessRequestItem } from "./useBrowserAccessRequests";
import type { ThctlInstanceConnectionRequestItem } from "./useThctlInstanceConnections";
import type { ThMiniAppDebugRequestItem } from "./thMiniAppDebugRequestProjection";

export type ActionInboxItem = ReturnType<typeof aiSessionApprovalItems>[number] | ReturnType<typeof storyDecisionInboxItems>[number] | BrowserAccessRequestItem | ThctlInstanceConnectionRequestItem | ThMiniAppDebugRequestItem | {
  type: "operation-approval";
  key: string;
  request: ApprovalRequest;
} | {
  type: "device-trust";
  key: string;
  request: CloudDeviceTrustRequest;
  boundUserId?: string;
  roles: CloudDeviceTrustRoleOption[];
} | {
  type: "node-control-plane-trust";
  key: string;
  nodeId: string;
  trust: CloudNodeRelayTrust;
};

function itemTimestamp(item: ActionInboxItem) {
  if (item.type === "operation-approval") return item.request.createdAt;
  if (item.type === "story-decision") return item.decision.createdAt;
  if (item.type === "device-trust") return item.request.requestedAt;
  if (item.type === "node-control-plane-trust") return item.trust.requestedAt;
  if (item.type === "browser-access-request") return item.request.createdAt;
  if (item.type === "thctl-instance-connection-request") return item.request.createdAt;
  if (item.type === "th-mini-app-debug-request") return item.request.createdAt;
  return item.session.updatedAt;
}

export function mergeActionInboxItems(
  aiItems: ReturnType<typeof aiSessionApprovalItems>,
  requests: ApprovalRequest[],
  storyItems: ReturnType<typeof storyDecisionInboxItems>,
  deviceTrust?: CloudDeviceTrustSnapshot,
  nodeControlPlaneTrust: CloudNodeRelayTrust[] = [],
  browserAccessRequests: BrowserAccessRequestItem[] = [],
  thctlConnectionRequests: ThctlInstanceConnectionRequestItem[] = [],
  thMiniAppDebugRequests: ThMiniAppDebugRequestItem[] = [],
): ActionInboxItem[] {
  return [
    ...aiItems,
    ...storyItems,
    ...browserAccessRequests,
    ...thctlConnectionRequests,
    ...thMiniAppDebugRequests,
    ...operationApprovalItems("", requests),
    ...deviceTrustInboxItems(deviceTrust),
    ...nodeControlPlaneTrustInboxItems(nodeControlPlaneTrust),
  ].sort((left, right) => itemTimestamp(right).localeCompare(itemTimestamp(left)) || left.key.localeCompare(right.key));
}

export function deviceTrustInboxItems(snapshot: CloudDeviceTrustSnapshot | undefined): Array<Extract<ActionInboxItem, { type: "device-trust" }>> {
  if (!snapshot) return [];
  return deviceTrustApprovalItems("", snapshot).map(({ controlPlaneId: _controlPlaneId, ...item }) => ({
    ...item,
    // Web keeps its existing local DOM key; the richer scoped key is for the
    // cross-domain mobile projection and does not alter the wire identity.
    key: `device-trust:${item.request.requestId}`,
    roles: snapshot.roles,
  }));
}

export function nodeControlPlaneTrustInboxItems(trust: readonly CloudNodeRelayTrust[]): Array<Extract<ActionInboxItem, { type: "node-control-plane-trust" }>> {
  return trust
    .filter((item) => item.state === "pending" && Boolean(item.requestId))
    .map((item) => ({
      type: "node-control-plane-trust" as const,
      key: `node-control-plane-trust:${item.nodeId}:${item.requestId || item.observedAt}`,
      nodeId: item.nodeId,
      trust: item,
    }));
}

export function nodeControlPlaneTrustProjection(
  node: { id: string; name: string },
  request: NodeAgentControlPlaneTrustRequest,
): CloudNodeRelayTrust {
  return {
    nodeHandle: request.nodeHandle,
    nodeId: node.id,
    displayName: node.name,
    state: request.status === "pending" ? "pending" : request.status === "expired" ? "expired" : "rejected",
    reason: request.reason,
    controlPlaneId: request.controlPlaneId,
    controlPlaneFingerprint: request.fingerprint,
    comparisonCode: request.comparisonCode,
    requestId: request.requestId,
    requestedAt: request.requestedAt,
    expiresAt: request.expiresAt,
    observedAt: request.lastSeenAt,
  };
}

export function visibleActionInboxCount(availableHeight: number) {
  return availableHeight < 440 ? 1 : 2;
}

export function visibleActionInboxItems<T>(items: readonly T[], offset: number, count: number): T[] {
  if (!items.length) return [];
  const first = offset % items.length;
  return [...items.slice(first), ...items.slice(0, first)].slice(0, count);
}
