export type CloudConnectionStatus = "unbound" | "pending-claim" | "active" | "pending-revocation" | "clone-conflict";

export type CloudConnectionStage =
  | "signed-out"
  | "awaiting-connect"
  | "awaiting-sign-in"
  | "signed-in-unbound"
  | "awaiting-binding"
  | "active"
  | "revoking"
  | "conflict"
  | "origin-conflict";

export type CloudLoginIntent = "sign-in" | "bind";
export type CloudRequestFailureAction = "sign-in" | "bind" | "sign-in-and-bind";
export const CLOUD_SIGN_IN_AND_BIND_SCOPE = "control-plane:sign-in-and-bind";

export function resolveCloudRequestFailureAction(scope?: string): CloudRequestFailureAction | undefined {
  if (scope === "account:sign-in") return "sign-in";
  if (scope === "control-plane:bind") return "bind";
  if (scope === CLOUD_SIGN_IN_AND_BIND_SCOPE) return "sign-in-and-bind";
  return undefined;
}

export function resolveCloudConnectionStage(input: {
  status?: CloudConnectionStatus;
  originConflict?: { configuredServiceOrigin: string };
  signedIn: boolean;
  pendingScope?: string;
}): CloudConnectionStage {
  if (input.originConflict) return "origin-conflict";
  if (input.status === "clone-conflict") return "conflict";
  if (input.status === "pending-revocation") return "revoking";
  if (input.status === "active") return "active";
  if (input.pendingScope === CLOUD_SIGN_IN_AND_BIND_SCOPE) return "awaiting-connect";
  if (input.pendingScope === "account:sign-in") return "awaiting-sign-in";
  if (input.pendingScope === "control-plane:bind") return "awaiting-binding";
  if (input.signedIn) return "signed-in-unbound";
  return "signed-out";
}
