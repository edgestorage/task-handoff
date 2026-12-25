import { randomUUID } from "node:crypto";
import type {
  AppManagementJob,
  AppManagementSnapshot,
  ControlledInstance,
  Node,
  UpdateChannel,
  UpdateJob,
} from "@task-handoff/protocol/control-plane";
import { AppManagementEventSchema } from "@task-handoff/protocol/control-plane";
import { safeParseResponse } from "@task-handoff/protocol/response-validation";
import type { EventEnvelope } from "@task-handoff/protocol/events";
import type { NodeAgentReleaseObservation } from "@task-handoff/protocol/node-agent-updates";
import {
  INSTANCE_UPDATE_CENTER_EVENT,
  NODE_UPDATE_CENTER_EVENT,
  UPDATE_CENTER_TOPIC,
  updateCenterAppKey as appKey,
  updateCenterNodeKey as nodeKey,
  type UpdateCenterCursor,
  type UpdateCenterDelta,
  type UpdateCenterPage,
  type UpdateCenterSummary,
  type UpdateCenterTarget,
} from "@task-handoff/protocol/update-center";
import type { ControlPlaneService } from "../application/service.ts";
import { can, scopeAllows, type ControlPlaneActor } from "../auth/authorization.ts";
import type { ControlPlaneEventBus } from "../events/bus.ts";

type Source = Pick<ControlPlaneService, "listNodes" | "getSettings" | "readNodeUpdateObservation" | "observeNodeUpdateRelease" |
  "listNodeUpdateJobs" | "nodeUpdateObservationSupported" | "instanceAppManagement" | "requestInstanceAppUpdateCheck" | "observedInstancesForUpdates">;
type AppOwner = Pick<ControlledInstance, "id" | "nodeId" | "name">;
type Change = { revision: number; row: UpdateCenterTarget };
type View = UpdateCenterCursor & {
  actor: ControlPlaneActor;
  changes: Change[];
  availabilityKeys: Set<string>;
  availabilityRevision: number;
};
const HISTORY_LIMIT = 2048;
const VIEW_LIMIT = 128;
const PAGE_SIZE = 50;

function resource(row: UpdateCenterTarget) {
  return row.instanceId ? { type: "instance" as const, instanceId: row.instanceId, nodeId: row.nodeId }
    : { type: "node" as const, id: row.nodeId, nodeId: row.nodeId };
}

function hasScope(actor: ControlPlaneActor, row: UpdateCenterTarget) {
  return actor.type === "system" || ((actor.type === "user" || actor.type === "cloud-account") && scopeAllows(actor, row.instanceId
    ? { kind: "instance-derived", nodeId: row.nodeId, instanceId: row.instanceId }
    : { kind: "node", nodeId: row.nodeId }));
}

function mayRead(actor: ControlPlaneActor, row: UpdateCenterTarget) {
  return hasScope(actor, row) && can(actor, "read", resource(row));
}

function mayUpdate(actor: ControlPlaneActor, row: UpdateCenterTarget) {
  return hasScope(actor, row) && can(actor, row.kind === "app" ? "update" : "manage-node-auth", resource(row));
}

function isAvailableUpdate(actor: ControlPlaneActor, row: UpdateCenterTarget) {
  return row.status === "available" && row.task?.state !== "active" && row.canUpdate && mayUpdate(actor, row);
}

function availabilityKey(row: UpdateCenterTarget) {
  return JSON.stringify([row.id, row.channel ?? "", row.availableVersion ?? ""]);
}

function viewKey(actor: ControlPlaneActor) {
  if (actor.type === "system" || actor.type === "chat-bridge") return actor.type;
  const nodeScope = actor.nodeScope.kind === "all" ? null : [...actor.nodeScope.nodeIds].sort();
  const instanceScope = actor.instanceScope?.kind === "selected" ? [...actor.instanceScope.instanceIds].sort() : null;
  const identity = actor.type === "user" ? actor.userId : [actor.accountId, actor.bindingId, actor.shareGrantId];
  return JSON.stringify([actor.type, identity, actor.authorizationRevision, [...actor.permissionIds].sort(), nodeScope, instanceScope]);
}

function nodeTask(job: UpdateJob): UpdateCenterTarget["task"] {
  const state = job.status === "succeeded" || job.status === "failed" ? job.status
    : job.status === "degraded" ? "partial" : "active";
  return { id: job.id, state, phase: job.status };
}

function appTask(job: AppManagementJob): UpdateCenterTarget["task"] {
  const state = job.state === "queued" || job.state === "running" ? "active"
    : job.state === "succeeded" ? "succeeded" : "failed";
  const progress = job.progress;
  return {
    id: job.id,
    state,
    phase: job.phase || job.state,
    ...(state === "active" && progress?.current !== undefined && progress.total
      ? { percent: Math.floor(100 * progress.current / progress.total) } : {}),
    message: job.error?.message,
  };
}

export class ControlPlaneUpdateCenter {
  private readonly source: Source;
  private readonly events: ControlPlaneEventBus;
  private readonly rows = new Map<string, UpdateCenterTarget>();
  private readonly nodeJobs = new Map<string, UpdateJob>();
  private readonly desktopOwnedNodes = new Set<string>();
  private readonly appOwners = new Map<string, AppOwner>();
  private readonly onlineInstances = new Map<string, object>();
  private readonly appCursors = new Map<string, { streamId: string; sequence: number }>();
  private readonly appRecovery = new Map<string, { epoch: object; pending: boolean }>();
  private readonly nodeRefresh = new Map<string, boolean>();
  private readonly activeNodes = new Set<string>();
  private readonly views = new Map<string, View>();
  private readonly targetRevisions = new Map<string, { streamId: string; revision: number }>();
  private closed = false;
  private readonly stopEvents: () => void;
  private readonly manualChecks = new Map<string, Promise<unknown>>();
  private readonly checkQueue: Array<() => Promise<void>> = [];
  private activeChecks = 0;
  private readonly desktopBundle: boolean;

  constructor(source: Source, events: ControlPlaneEventBus, options: { desktopBundle?: boolean } = {}) {
    this.source = source;
    this.events = events;
    this.desktopBundle = options.desktopBundle === true;
    this.stopEvents = events.on((event) => this.handle(event));
  }

  close() {
    this.closed = true;
    this.stopEvents();
    this.nodeRefresh.clear();
  }

  setChannel() {
    const channel = this.source.getSettings().updateChannel;
    for (const node of this.source.listNodes()) {
      const row = this.rows.get(nodeKey(node.id));
      if (row) this.put({ ...row, channel, status: node.status === "online" ? "unknown" : "offline",
        canUpdate: false, availableVersion: undefined, observedAt: undefined });
      if (node.status === "online") this.refreshNode(node.id, true);
    }
  }

  refreshNode(nodeId: string, discover = false) {
    if (this.closed) return;
    this.nodeRefresh.set(nodeId, discover || this.nodeRefresh.get(nodeId) === true);
    this.drainNodes();
  }

  private drainNodes() {
    if (this.closed) return;
    for (const [nodeId, discover] of this.nodeRefresh) {
      if (this.activeNodes.size >= 4) return;
      if (this.activeNodes.has(nodeId)) continue;
      this.nodeRefresh.delete(nodeId);
      this.activeNodes.add(nodeId);
      void this.loadNode(nodeId, discover).catch(() => undefined).finally(() => {
        this.activeNodes.delete(nodeId);
        this.drainNodes();
      });
    }
  }

  private async loadNode(nodeId: string, discover: boolean) {
    const node = this.source.listNodes().find((item) => item.id === nodeId);
    if (!node) return;
    const channel = this.source.getSettings().updateChannel;
    if (node.status !== "online" && !discover) {
      this.projectNode(node, channel, undefined, undefined);
      return;
    }
    const check = await (discover ? this.source.observeNodeUpdateRelease(nodeId, channel)
      : this.source.readNodeUpdateObservation(nodeId, channel)).catch(() => undefined);
    const supported = this.source.nodeUpdateObservationSupported(nodeId);
    const jobs = supported ? await this.source.listNodeUpdateJobs(nodeId).catch(() => undefined) : undefined;
    const current = this.source.listNodes().find((item) => item.id === nodeId);
    if (this.closed || !current || this.source.getSettings().updateChannel !== channel) return;
    const latest = jobs?.find((job) => nodeTask(job)?.state === "active") ?? jobs?.[0];
    this.projectNode(current, channel, supported ? check ?? undefined : null, latest);
  }

  private projectNode(node: Node, channel: UpdateChannel, check: NodeAgentReleaseObservation | null | undefined, job: UpdateJob | undefined) {
    const id = nodeKey(node.id);
    const previous = this.rows.get(id);
    const builtin = node.labels["task-handoff.control-plane.builtin"] === "true";
    if (check) {
      if (check.installation === "desktop") this.desktopOwnedNodes.add(node.id);
      else this.desktopOwnedNodes.delete(node.id);
    }
    if (builtin && this.desktopBundle && this.desktopOwnedNodes.has(node.id)) {
      if (previous) this.remove(previous);
      return;
    }
    const offline = node.status !== "online";
    if (offline) this.markNodeInstancesOffline(node.id);
    if (job?.completedAt && check?.observedAt && check.observedAt <= job.completedAt) check = undefined;
    if (job) this.nodeJobs.set(node.id, job);
    const status = offline ? "offline" : check?.status ?? (check === null ? "unsupported" : "unknown");
    const kind = check?.packageName === "@task-handoff/server" && builtin
      ? "server" : (!check && previous?.kind === "server" ? "server" : "node");
    this.put({
      id,
      kind,
      nodeId: node.id,
      name: node.name,
      currentVersion: check?.currentVersion || previous?.currentVersion,
      availableVersion: check?.availableVersion,
      observedAt: check?.observedAt,
      channel,
      status,
      canUpdate: status === "available",
      task: this.nodeProgress(node.id) ?? previous?.task,
    });
  }

  private nodeProgress(nodeId: string) {
    const job = this.nodeJobs.get(nodeId);
    if (!job) return undefined;
    const task = nodeTask(job);
    if (job.status !== "succeeded" || !job.impact.runningInstanceIds.length) return task;
    const affected = new Set(job.impact.runningInstanceIds);
    const convergence = this.source.observedInstancesForUpdates(nodeId)
      .filter((instance) => affected.has(instance.id) && !job.impact.stoppedInstanceIds.includes(instance.id))
      .filter((instance) => !["created", "stopped", "deleting"].includes(instance.status))
      .map((instance) => instance.runtimeVersion)
      .filter((version) => version?.desiredVersion === job.toVersion);
    if (convergence.some((version) => version && version.phase !== "matched")) {
      return { id: job.id, state: "active" as const, phase: "converging-instances" };
    }
    return task;
  }

  private reconcileNodeProgress(nodeId: string) {
    const row = this.rows.get(nodeKey(nodeId));
    if (!row || row.status === "offline") return;
    const task = this.nodeProgress(nodeId);
    if (task) this.put({ ...row, task });
  }

  acceptAppSnapshot(owner: AppOwner, snapshot: AppManagementSnapshot) {
    if (this.closed || !this.onlineInstances.has(owner.id) || !this.acceptAppRevision(owner, snapshot)) return;
    const appIds = new Set<string>();
    const active = new Map(snapshot.activeJobs.map((job) => [job.appId, job]));
    const recent = new Map([...snapshot.recentJobs].reverse().filter((job) => job.operation === "update").map((job) => [job.appId, job]));
    for (const app of snapshot.apps) {
      if (app.targetVersion && app.targetVersion !== "latest") continue;
      const job = active.get(app.id) || recent.get(app.id);
      if (app.state === "not-installed" && !job) continue;
      if (app.managementSource !== "recipe" && !job) continue;
      const id = appKey(owner.id, app.id);
      appIds.add(id);
      const check = app.updateCheck;
      this.put({
        id,
        kind: "app",
        nodeId: owner.nodeId,
        instanceId: owner.id,
        appId: app.id,
        name: app.name,
        owner: owner.name,
        currentVersion: check?.installedVersion || app.version,
        availableVersion: check?.latestVersion,
        observedAt: check?.checkedAt,
        status: check?.status === "update-available" ? "available" : check?.status === "up-to-date" ? "current"
          : check?.status === "unsupported" || app.canUpdate === undefined ? "unsupported" : check?.reason ? "error" : "unknown",
        canUpdate: app.canUpdate === true,
        task: job?.operation === "update" ? appTask(job) : undefined,
      });
    }
    for (const row of this.rows.values()) {
      if (row.instanceId === owner.id && !appIds.has(row.id)) this.remove(row);
    }
  }

  private acceptAppRevision(owner: AppOwner, value: { streamId: string; sequence: number }) {
    const cursor = this.appCursors.get(owner.id);
    if (cursor?.streamId === value.streamId && cursor.sequence >= value.sequence) return false;
    this.appOwners.set(owner.id, owner);
    this.appCursors.set(owner.id, { streamId: value.streamId, sequence: value.sequence });
    return true;
  }

  registerInstance(owner: AppOwner) {
    this.appOwners.set(owner.id, owner);
  }

  observeInstance(instance: AppOwner, online: boolean) {
    this.registerInstance(instance);
    this.reconcileNodeProgress(instance.nodeId);
    if (online) {
      if (!this.onlineInstances.has(instance.id)) {
        this.onlineInstances.set(instance.id, {});
        this.recoverInstance(instance);
      }
    } else if (this.onlineInstances.delete(instance.id)) {
      this.appCursors.delete(instance.id);
      for (const row of this.rows.values()) {
        if (row.instanceId === instance.id) this.put({ ...row, status: "offline", canUpdate: false });
      }
    }
  }

  private markNodeInstancesOffline(nodeId: string) {
    for (const owner of this.appOwners.values()) {
      if (owner.nodeId === nodeId && this.onlineInstances.has(owner.id)) this.observeInstance(owner, false);
    }
  }

  private recoverInstance(owner: AppOwner) {
    const epoch = this.onlineInstances.get(owner.id);
    if (this.closed || !epoch) return;
    const running = this.appRecovery.get(owner.id);
    if (running?.epoch === epoch) {
      running.pending = true;
      return;
    }
    const recovery = { epoch, pending: false };
    this.appRecovery.set(owner.id, recovery);
    void this.source.instanceAppManagement(owner.id).then((snapshot) => {
      if (this.onlineInstances.get(owner.id) !== epoch) return;
      const latestOwner = this.appOwners.get(owner.id);
      if (latestOwner?.nodeId === owner.nodeId) this.acceptAppSnapshot(latestOwner, snapshot);
    }).catch(() => undefined).finally(() => {
      if (this.appRecovery.get(owner.id) !== recovery) return;
      this.appRecovery.delete(owner.id);
      if (recovery.pending) this.recoverInstance(owner);
    });
  }

  private handle(event: EventEnvelope) {
    const { nodeId, instanceId } = event.scope || {};
    if (["node.created", "node.local-synced", "node.checked", "node.connection.updated"].includes(event.type)) {
      const id = nodeId || (event.payload as { nodeId?: string } | undefined)?.nodeId;
      if (id && !this.rows.has(nodeKey(id)) && !this.activeNodes.has(id)) this.refreshNode(id, true);
      return;
    }
    if (event.type === "node.update.committed" || event.type === "node.update.observed") {
      if (nodeId) this.refreshNode(nodeId);
      return;
    }
    if (event.type === "app.management" && instanceId && nodeId) {
      const owner = this.appOwners.get(instanceId);
      if (!owner || owner.nodeId !== nodeId || !this.onlineInstances.has(instanceId)) return;
      const result = safeParseResponse(AppManagementEventSchema, event.payload);
      if (!result.success) return;
      const cursor = this.appCursors.get(instanceId);
      if (cursor?.streamId !== result.data.streamId) {
        this.recoverInstance(owner);
        return;
      }
      if (result.data.snapshot) {
        this.acceptAppSnapshot(owner, result.data.snapshot);
      } else if (result.data.job?.operation === "update" && result.data.sequence > cursor.sequence) {
        const row = this.rows.get(appKey(instanceId, result.data.job.appId));
        if (!row || result.data.sequence !== cursor.sequence + 1 || appTask(result.data.job)?.state !== "active") this.recoverInstance(owner);
        else if (this.acceptAppRevision(owner, result.data)) this.put({ ...row, task: appTask(result.data.job) });
      }
    }
    if (event.type === "node.deleted" || event.type === "instance.deleted") {
      const payload = event.payload as { nodeId?: string; instanceId?: string } | undefined;
      if (event.type === "node.deleted" && payload?.nodeId) {
        this.nodeJobs.delete(payload.nodeId);
        this.desktopOwnedNodes.delete(payload.nodeId);
      }
      for (const row of this.rows.values()) {
        if ((event.type === "node.deleted" && row.nodeId === payload?.nodeId)
          || (event.type === "instance.deleted" && row.instanceId && row.instanceId === payload?.instanceId)) this.remove(row);
      }
      for (const [id, owner] of this.appOwners) {
        if (id !== payload?.instanceId && owner.nodeId !== payload?.nodeId) continue;
        this.appOwners.delete(id);
        this.appCursors.delete(id);
        this.onlineInstances.delete(id);
      }
    }
  }

  private put(row: UpdateCenterTarget) {
    if (this.closed || JSON.stringify(this.rows.get(row.id)) === JSON.stringify(row)) return;
    this.rows.set(row.id, row);
    this.publish(row);
  }

  private remove(row: UpdateCenterTarget) {
    this.rows.delete(row.id);
    this.publish(row);
    this.targetRevisions.delete(row.id);
  }

  private publish(row: UpdateCenterTarget) {
    for (const view of this.views.values()) {
      if (!mayRead(view.actor, row)) continue;
      view.changes.push({ revision: ++view.revision, row });
      if (view.changes.length > HISTORY_LIMIT) view.changes.shift();
    }
    const cursor = this.targetRevisions.get(row.id) ?? { streamId: randomUUID(), revision: 0 };
    cursor.revision++;
    this.targetRevisions.set(row.id, cursor);
    this.events.publish(row.instanceId ? INSTANCE_UPDATE_CENTER_EVENT : NODE_UPDATE_CENTER_EVENT, {
      ...cursor, targetId: row.id,
    }, { topic: UPDATE_CENTER_TOPIC, scope: { nodeId: row.nodeId, ...(row.instanceId ? { instanceId: row.instanceId } : {}) } });
  }

  private view(actor: ControlPlaneActor): View {
    const key = viewKey(actor);
    const previous = this.views.get(key);
    if (previous) this.views.delete(key);
    const view = previous ?? {
      actor, streamId: randomUUID(), revision: 0, changes: [], availabilityKeys: new Set<string>(), availabilityRevision: 0,
    };
    this.views.set(key, view);
    if (this.views.size > VIEW_LIMIT) this.views.delete(this.views.keys().next().value!);
    return view;
  }

  private project(actor: ControlPlaneActor, row: UpdateCenterTarget) {
    return { ...row, canUpdate: row.canUpdate && mayUpdate(actor, row) };
  }

  summary(actor: ControlPlaneActor): UpdateCenterSummary {
    const view = this.view(actor);
    const { streamId, revision } = view;
    const visible = [...this.rows.values()].filter((row) => mayRead(actor, row));
    const active = visible.filter((row) => row.task?.state === "active");
    const available = visible.filter((row) => isAvailableUpdate(actor, row));
    const availabilityKeys = new Set(available.map(availabilityKey));
    // Removals (for example after applying an update) must not make the
    // remaining, already-read updates unread again.
    for (const key of availabilityKeys) {
      if (view.availabilityKeys.has(key)) continue;
      view.availabilityRevision++;
      break;
    }
    view.availabilityKeys = availabilityKeys;
    return {
      streamId, revision,
      channel: this.source.getSettings().updateChannel,
      available: available.length,
      availabilityRevision: view.availabilityRevision,
      active: active.length,
      ...(active.length ? { firstActive: this.project(actor, active[0]) } : {}),
      canCheck: visible.some((row) => row.status !== "offline" && row.status !== "unsupported" && mayUpdate(actor, row)),
    };
  }

  page(actor: ControlPlaneActor, after?: string, focus?: string): UpdateCenterPage {
    const { streamId, revision } = this.view(actor);
    const items = [...this.rows.values()].filter((row) => mayRead(actor, row) && (after === undefined || row.id > after))
      .sort((left, right) => left.id < right.id ? -1 : 1).slice(0, PAGE_SIZE + 1);
    const more = items.length > PAGE_SIZE;
    if (more) items.pop();
    const focused = focus ? this.rows.get(focus) : undefined;
    return { streamId, revision, items: items.map((row) => this.project(actor, row)),
      ...(more ? { next: items.at(-1)?.id } : {}),
      ...(focused && mayRead(actor, focused) ? { focused: this.project(actor, focused) } : {}),
    };
  }

  delta(actor: ControlPlaneActor, cursor: UpdateCenterCursor): UpdateCenterDelta {
    const { streamId, revision, changes } = this.view(actor);
    if (cursor.streamId !== streamId || cursor.revision > revision || cursor.revision < (changes[0]?.revision ?? 1) - 1) {
      return { streamId, revision, kind: "reset" };
    }
    const changed = new Map(changes.filter((entry) => entry.revision > cursor.revision)
      .map(({ row }) => [row.id, row]));
    const items: UpdateCenterTarget[] = [];
    const removed: string[] = [];
    for (const id of changed.keys()) {
      const row = this.rows.get(id);
      if (row && mayRead(actor, row)) items.push(this.project(actor, row));
      else removed.push(id);
    }
    return { streamId, revision, kind: "changes", summary: this.summary(actor), items, removed };
  }

  async checkAll(actor: ControlPlaneActor) {
    const channel = this.source.getSettings().updateChannel;
    const rows = [...this.rows.values()].filter((row) => mayRead(actor, row) && mayUpdate(actor, row)
      && row.status !== "unsupported" && row.status !== "offline" && row.task?.state !== "active");
    await Promise.all(rows.map((row) => {
      const key = JSON.stringify([row.id, row.kind === "app" ? null : channel]);
      const existing = this.manualChecks.get(key);
      if (existing) return existing;
      const check = new Promise<void>((resolve) => {
        this.checkQueue.push(async () => {
          try {
            const current = this.rows.get(row.id);
            if (this.closed || !current || current.nodeId !== row.nodeId || current.status === "offline"
              || current.status === "unsupported" || current.task?.state === "active") return;
            if (row.instanceId && row.appId) await this.source.requestInstanceAppUpdateCheck(row.instanceId, row.appId);
            else if (this.source.getSettings().updateChannel === channel) await this.source.observeNodeUpdateRelease(row.nodeId, channel);
          } catch {
            return;
          } finally {
            this.manualChecks.delete(key);
            resolve();
          }
        });
      });
      this.manualChecks.set(key, check);
      this.drainChecks();
      return check;
    }));
  }

  private drainChecks() {
    while (this.activeChecks < 4 && this.checkQueue.length) {
      const check = this.checkQueue.shift()!;
      this.activeChecks++;
      void check().finally(() => {
        this.activeChecks--;
        this.drainChecks();
      });
    }
  }
}
