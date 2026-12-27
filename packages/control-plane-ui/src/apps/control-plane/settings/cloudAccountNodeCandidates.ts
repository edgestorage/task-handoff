import { CLOUD_ACCOUNT_NODE_HANDLE_LABEL } from "@task-handoff/protocol/control-plane";
import type { CloudAccountNodes, Node } from "../../../api/types";
import { cloudNodeTrustForNode } from "./cloudNodeTrust.ts";

export function unconfirmedPublication(checking: boolean) {
  const label = checking ? "nodeChecking" : "nodeUnverified";
  return { label, actionable: false } as const;
}

export function cloudNodePublication(node: Node, account: CloudAccountNodes | undefined, binding?: {
  bound: boolean; nodeHandle?: string; rebindRequired: boolean; sameAccount: boolean; canReplace: boolean;
}) {
  if (!account?.signedIn) return unconfirmedPublication(false);
  const relay = node.connectionPath.kind === "cloud-relay" ? node.connectionPath : undefined;
  const channel = account.nodeRelay.channels.find((entry) => entry.nodeId === node.id && entry.connected);
  const handle = binding ? binding.nodeHandle : relay?.nodeHandle || channel?.nodeHandle || node.labels[CLOUD_ACCOUNT_NODE_HANDLE_LABEL];
  if (binding?.bound && !handle) return unconfirmedPublication(false);
  if (!handle) return { label: "nodeAdd", actionable: true } as const;
  const item = account.items.find((entry) => entry.nodeHandle === handle);
  if (binding?.bound && node.connectionPath.kind === "direct" && (!binding.sameAccount || binding.rebindRequired)) {
    if (binding.canReplace) return { label: "nodeForceBind", actionable: true } as const;
    if (!binding.sameAccount) return { label: "nodeUpgradeRequired", actionable: false } as const;
    return { label: "nodeRebind", actionable: true } as const;
  }
  if (item?.access?.kind === "shared") return { label: "nodeShared", actionable: false } as const;
  if (item?.status === "suspended") return { label: "nodeSuspended", actionable: false } as const;
  if (item?.status === "active") return { label: "nodeAdded", actionable: false, handle } as const;
  if (relay || channel) return { label: "nodeUnavailable", actionable: false } as const;
  return { label: "nodeRebind", actionable: true } as const;
}

/** Adding a node is distinct from choosing a transport for an existing node. */
export function cloudAccountNodeCandidates(account: CloudAccountNodes | undefined, nodes: readonly Node[]) {
  const managedHandles = new Set<string>();
  for (const node of nodes) {
    // A signed trust outcome is still an unfinished connection. Keep its row
    // available for review until the authoritative channel is connected.
    if (cloudNodeTrustForNode(node, account?.nodeRelay)) continue;
    const linkedHandle = node.labels[CLOUD_ACCOUNT_NODE_HANDLE_LABEL];
    if (linkedHandle) managedHandles.add(linkedHandle);
    if (node.connectionPath.kind === "cloud-relay") managedHandles.add(node.connectionPath.nodeHandle);
  }
  // A channel can arrive before the next nodes snapshot. It is already an
  // authoritative connection and must not become another add action meanwhile.
  for (const channel of account?.nodeRelay.channels ?? []) {
    if (channel.connected) managedHandles.add(channel.nodeHandle);
  }
  return (account?.items ?? []).filter((item) => item.status === "active" && !managedHandles.has(item.nodeHandle));
}
