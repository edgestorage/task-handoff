export const DEFAULT_WORKSPACE_INSTANCE_INITIALIZATION_KEY = "default-workspace-instance-v1";
export const DEFAULT_WORKSPACE_HOSTNAME_MAX_LENGTH = 64;

const WORKSPACE_NAME_SUFFIX = " Workspace";

/** Keep instance names recognizable in lists while accepting long machine hostnames. */
export function defaultWorkspaceInstanceName(hostname: string | undefined) {
  const normalizedHostname = hostname?.trim().replace(/\s+/gu, " ") || "";
  const boundedHostname = Array.from(normalizedHostname).slice(0, DEFAULT_WORKSPACE_HOSTNAME_MAX_LENGTH).join("");
  return boundedHostname ? `${boundedHostname}${WORKSPACE_NAME_SUFFIX}` : "Workspace";
}
