import {
  THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
  type ThctlInstanceConnectionProvider,
  type ThctlInstanceConnectionsCapabilities,
} from "@task-handoff/protocol/thctl-instance-connections";
import { serializeThctlInstanceStreamTransportCapabilities } from "@task-handoff/protocol/internal/thctl-instance-cli";

const SUPPORTED_PROVIDERS = new Set<ThctlInstanceConnectionProvider>(["codex", "opencode"]);

/**
 * This domain stays dark until the instance snapshot/decision/events routes,
 * the private control channel, the managed app convergence, and the
 * control-plane approval/execution path are all live. Reporting `supported`
 * earlier would make paired Control Planes route users to missing endpoints.
 */
export const THCTL_INSTANCE_CONNECTIONS_READY = true;

export function thctlInstanceConnectionsCapability(
  providerAgents: readonly string[],
  options: { enabled?: boolean; contractVersion?: string } = {},
): ThctlInstanceConnectionsCapabilities {
  if (!(options.enabled ?? THCTL_INSTANCE_CONNECTIONS_READY)) {
    return {
      supported: false,
      providers: [],
      authorizationScopes: [],
      defaultSelection: false,
      activeConnect: false,
      streamTransport: serializeThctlInstanceStreamTransportCapabilities(),
    };
  }
  const providers = [...new Set(providerAgents.filter(
    (agent): agent is ThctlInstanceConnectionProvider => SUPPORTED_PROVIDERS.has(agent as ThctlInstanceConnectionProvider),
  ))];
  return {
    supported: true,
    protocolVersion: THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
    ...(options.contractVersion ? { contractVersion: options.contractVersion } : {}),
    providers,
    authorizationScopes: ["instance"],
    defaultSelection: true,
    activeConnect: true,
    streamTransport: serializeThctlInstanceStreamTransportCapabilities(),
  };
}
