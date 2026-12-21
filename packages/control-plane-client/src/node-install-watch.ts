import { NODE_INSTALL_INTENT_PATHS, NodeInstallChangedSchema, type NodeInstallSnapshot, type NodeInstallTarget } from "@task-handoff/protocol/control-plane";
import type { ControlPlaneNodeAdminApi } from "./node-admin.ts";

type WatchOptions = {
  installId: string;
  target?: NodeInstallTarget;
  api: Pick<ControlPlaneNodeAdminApi, "installSnapshot">;
  snapshot(value: NodeInstallSnapshot): void;
  failed(error: unknown): void;
};

export function createNodeInstallWatch(options: WatchOptions) {
  const { installId, target = "direct" } = options;
  let revision = 0;
  let requested = 0;
  let current: AbortController | undefined;
  let listening = false;

  const accept = (snapshot: NodeInstallSnapshot) => {
    if (snapshot.installId !== installId) throw new Error("Installation snapshot does not match the request.");
    if (snapshot.revision <= revision) return;
    revision = snapshot.revision;
    options.snapshot(snapshot);
  };
  const refresh = async () => {
    const controller = new AbortController();
    current = controller;
    try {
      do {
        const minimum = requested;
        const snapshot = await options.api.installSnapshot(installId, controller.signal, target);
        if (controller.signal.aborted) return;
        if (snapshot.revision < minimum) throw new Error("Installation snapshot is behind the notified revision.");
        accept(snapshot);
      } while (requested > revision && !controller.signal.aborted);
    } catch (error) {
      if (!controller.signal.aborted) options.failed(error);
    } finally {
      if (current === controller) current = undefined;
    }
  };
  const disconnect = () => {
    listening = false;
    current?.abort();
    current = undefined;
  };
  return {
    path: `${NODE_INSTALL_INTENT_PATHS[target]}/${encodeURIComponent(installId)}/events`,
    reconnect() {
      disconnect();
      listening = true;
      return refresh();
    },
    changed(input: unknown) {
      if (!listening) return;
      const change = NodeInstallChangedSchema.safeParse(input);
      if (!change.success || change.data.installId !== installId || change.data.revision <= revision) return;
      requested = Math.max(requested, change.data.revision);
      if (!current) return refresh();
    },
    accept,
    disconnect,
  };
}
