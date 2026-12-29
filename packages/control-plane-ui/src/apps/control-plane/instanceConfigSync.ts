import { instanceFolderAccess, instanceProjectFolderSource } from "@task-handoff/protocol/control-plane";
import type { InstanceBoardItem } from "../../api/types";

type ConfigSyncInstance = Pick<InstanceBoardItem, "source" | "workspace" | "runtime">;

export function needsConfigSyncPrimaryFolder(instance: ConfigSyncInstance) {
  return instanceFolderAccess(instance) === "host" && !instanceProjectFolderSource(instance);
}

export function canExportInstanceConfig(instance: ConfigSyncInstance) {
  return Boolean(instanceProjectFolderSource(instance));
}
