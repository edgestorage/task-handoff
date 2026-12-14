import { controlledInstanceEmbeddedBrowserChannelCapabilities } from "@task-handoff/protocol/control-plane";
import { directoryBrowserChannel } from "@task-handoff/protocol/control-plane-directory";

export type BrowserAccessRequestInstance = {
  id: string;
  name: string;
  capabilities?: unknown;
};

export function isBrowserAccessRequestEligible(instance: BrowserAccessRequestInstance) {
  const capabilities = directoryBrowserChannel(instance.capabilities) ?? controlledInstanceEmbeddedBrowserChannelCapabilities(instance.capabilities);
  return capabilities.supported && capabilities.targetCdp;
}

/** A stable identity for the instances whose access state must be recovered. */
export function browserAccessRecoveryKey(instances: readonly BrowserAccessRequestInstance[], enabled: boolean) {
  if (!enabled) return "disabled";
  return JSON.stringify(instances.filter(isBrowserAccessRequestEligible).map((instance) => instance.id).sort());
}
