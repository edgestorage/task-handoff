import type { ControlPlaneService } from "../application/service.ts";
import type { ControlPlaneEventBus } from "../events/bus.ts";

export function publishNodeChecked(events: ControlPlaneEventBus, nodeId: string) {
  events.publish("node.checked", { nodeId }, { topic: "node.state", scope: { nodeId } });
}

export async function checkNodeAndNotify(service: ControlPlaneService, events: ControlPlaneEventBus, nodeId: string) {
  const checked = await service.checkNode(nodeId);
  publishNodeChecked(events, checked.id);
  return checked;
}
