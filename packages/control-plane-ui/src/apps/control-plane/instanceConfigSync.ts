import { isManagedWorkspace } from "@task-handoff/protocol/control-plane";
import type { InstanceBoardItem } from "../../api/types";

export function canExportInstanceConfig(instance: Pick<InstanceBoardItem, "source" | "workspace">) {
  return !isManagedWorkspace(instance) && instance.source.type === "local-folder";
}
