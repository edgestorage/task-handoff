import type { NodeAgentCloudRelayStatus } from "@task-handoff/protocol/control-plane";

export function nodePublicationAction(status: NodeAgentCloudRelayStatus, accountId: string | undefined,
  replacement?: { expectedNodeHandle: string; targetAccountId: string }) {
  if (replacement) {
    if (!status.bound || !accountId || replacement.targetAccountId !== accountId || replacement.expectedNodeHandle !== status.nodeHandle) {
      throw Object.assign(new Error("The node binding or destination account changed."), { statusCode: 409, code: "CLOUD_NODE_BINDING_CHANGED" });
    }
    return "replace";
  }
  if (!status.bound) return "bind";
  if (!accountId || !status.accountId || status.accountId !== accountId) {
    throw Object.assign(new Error("The node binding does not match the current cloud account."), { statusCode: 409, code: "CLOUD_NODE_BOUND_TO_ANOTHER_ACCOUNT" });
  }
  if (status.rebindRequired) return "bind";
  if (!status.nodeHandle || (status.credentialExpiresAt && Date.parse(status.credentialExpiresAt) <= Date.now())) {
    throw Object.assign(new Error("The node did not return a usable cloud binding."), { statusCode: 409, code: "CLOUD_NODE_BINDING_HANDLE_UNAVAILABLE" });
  }
  return "reuse";
}
