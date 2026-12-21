import {
  CloudNodeInstallChangedSchema, CloudNodeInstallRequestSchema, CloudNodeInstallSnapshotSchema,
  supportsCloudNodeInstall, type OutboundConnectionRegistrationResponseSchema,
} from "@task-handoff/cloud-contracts";
import { NodeInstallDecisionSchema, NodeInstallSnapshotSchema } from "@task-handoff/protocol/control-plane";
import { NodeInstallOriginSchema } from "@task-handoff/protocol/node-install-claim";
import type { ControlPlaneActor } from "../auth/authorization.ts";
import { nodeInstallManager } from "../nodes/install-claims.ts";
import type { CloudConnectivityService } from "./service.ts";

type Registration = ReturnType<typeof OutboundConnectionRegistrationResponseSchema.parse>;
type Options = {
  state: { snapshot(): Pick<ReturnType<CloudConnectivityService["snapshot"]>,
    "status" | "originConflict" | "bindingId" | "bindingRevision" | "cloudControlPlaneId" | "serviceOrigin"> };
  request(payload: unknown): Promise<unknown>;
  approved(nodeHandle: string): void;
};

function failure(statusCode: number, code: string) {
  return Object.assign(new Error("Cloud node installation is unavailable."), { statusCode, code });
}

export class CloudNodeInstallProxy {
  private registration?: Registration;
  private readonly subscriptions = new Map<string, Set<() => void>>();
  private readonly options: Options;
  constructor(options: Options) { this.options = options; }

  registered(registration?: Registration) {
    this.registration = registration;
    if (!registration) return;
    for (const listeners of this.subscriptions.values()) for (const notify of listeners) notify();
  }

  private binding() {
    const state = this.options.state.snapshot();
    const registered = this.registration;
    if (!registered || !supportsCloudNodeInstall(registered.capabilities) || state.status !== "active" || state.originConflict
      || !state.bindingId || !state.bindingRevision || state.bindingId !== registered.bindingId || state.bindingRevision !== registered.bindingRevision
      || state.cloudControlPlaneId !== registered.controlPlaneId || !NodeInstallOriginSchema.safeParse(state.serviceOrigin).success) return;
    return { bindingId: state.bindingId, bindingRevision: state.bindingRevision, origin: state.serviceOrigin };
  }

  supported() { return Boolean(this.binding()); }

  changed(raw: unknown) {
    if (!this.supported()) return;
    const { installId } = CloudNodeInstallChangedSchema.parse(raw);
    for (const notify of this.subscriptions.get(installId) ?? []) notify();
  }

  subscribe(installId: string, actor: ControlPlaneActor | undefined, notify: () => void) {
    this.authorize(actor);
    const listeners = this.subscriptions.get(installId) ?? new Set();
    if (listeners.size >= 16 || this.subscriptions.size >= 512) throw failure(429, "NODE_INSTALL_RATE_LIMIT");
    listeners.add(notify);
    this.subscriptions.set(installId, listeners);
    return () => {
      listeners.delete(notify);
      if (!listeners.size) this.subscriptions.delete(installId);
    };
  }

  create(actor: ControlPlaneActor | undefined, origin: string) {
    return this.invoke(actor, { action: "create", origin });
  }

  restore(installId: string, actor?: ControlPlaneActor) {
    return this.invoke(actor, { action: "read", installId });
  }

  decide(installId: string, body: unknown, actor?: ControlPlaneActor) {
    return this.invoke(actor, { installId, ...NodeInstallDecisionSchema.parse(body) });
  }

  private authorize(actor?: ControlPlaneActor) {
    const manager = nodeInstallManager(actor);
    const binding = this.binding();
    if (!binding) throw failure(503, "NODE_INSTALL_UNAVAILABLE");
    if (manager.type === "cloud-account" && (manager.bindingId !== binding.bindingId || manager.bindingRevision !== binding.bindingRevision)) {
      throw failure(403, "CONTROL_PLANE_FORBIDDEN");
    }
    return { ...binding, actorId: manager.type === "user" ? manager.userId : manager.accountId };
  }

  private async invoke(actor: ControlPlaneActor | undefined, input: Record<string, unknown>) {
    const { origin, ...authority } = this.authorize(actor);
    if (input.action === "create" && input.origin !== origin) throw failure(409, "NODE_INSTALL_ORIGIN_CHANGED");
    const registration = this.registration;
    const request = CloudNodeInstallRequestSchema.parse({ ...input, ...authority });
    const raw = await this.options.request(request).catch(error => {
      if (error?.code === "NODE_INSTALL_UNAVAILABLE") throw failure(404, "NODE_INSTALL_NOT_FOUND");
      if (error?.code === "NODE_INSTALL_CONFLICT") throw failure(409, error.code);
      throw error;
    });
    if (registration !== this.registration || this.binding()?.origin !== origin) throw failure(409, "NODE_INSTALL_BINDING_CHANGED");
    const snapshot = CloudNodeInstallSnapshotSchema.parse(raw);
    if (request.action !== "create" && request.installId !== snapshot.installId) throw failure(502, "NODE_INSTALL_RESPONSE_INVALID");
    if (request.action === "approve") {
      if (!snapshot.nodeHandle || snapshot.nodeId !== request.nodeId || snapshot.revision !== request.expectedRevision + 1) throw failure(502, "NODE_INSTALL_RESPONSE_INVALID");
      this.options.approved(snapshot.nodeHandle);
    }
    return NodeInstallSnapshotSchema.parse(snapshot);
  }
}
