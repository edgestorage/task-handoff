import type { ControlledInstance } from "@task-handoff/protocol/control-plane";
import {
  AiSessionEventType,
  AiSessionPatchEventSchema,
  AiSessionRemovedEventSchema,
  AiSessionSnapshotEventSchema,
  AiSessionTimelineItemEventSchema,
  type AiSessionSummary,
} from "@task-handoff/protocol/ai-sessions";
import {
  TriggerSessionChangedEventSchema,
  TriggerSourceEventSchema,
  type SessionTriggerSourceBinding,
  type TriggerSessionChangedEvent,
  type TriggerSourceEvent,
  type TriggerSourceRef,
} from "@task-handoff/protocol/triggers";
import { safeParseResponse } from "@task-handoff/protocol/response-validation";
import type { ControlPlaneEventBus, ControlPlaneEvent } from "../events/bus.ts";
import type { ControlPlaneTriggerService } from "./service.ts";

type Logger = {
  info?: (data: Record<string, unknown>, message?: string) => void;
  warn?: (data: Record<string, unknown>, message?: string) => void;
};

type SessionTriggerSourceDirectory = Awaited<ReturnType<ControlPlaneTriggerService["listSessionTriggerSourceBindingDirectory"]>>;

type RouterOptions = {
  events: ControlPlaneEventBus;
  triggers: Pick<ControlPlaneTriggerService, "listSessionTriggerSourceBindingDirectory" | "forwardSessionTriggerSourceEvent">;
  initialDirectory?: () => Promise<SessionTriggerSourceDirectory>;
  listAiSessions: () => Promise<{
    instances: Array<{
      instanceId: string;
      aiSessions: { sessions: AiSessionSummary[] };
    }>;
  }>;
  logger?: Logger;
  now?: () => Date;
};

type BindingEntry = SessionTriggerSourceBinding & { destinationInstanceId: string };
type PendingGap = { destinationInstanceId: string; sourceRef: TriggerSourceRef };

const SOURCE_TRIGGER_EVENT_TYPES = new Set<string>([
  AiSessionEventType.Snapshot,
  AiSessionEventType.Patch,
  AiSessionEventType.Removed,
  AiSessionEventType.TimelineItem,
]);

/**
 * Rebuilds cross-instance trigger source demand from the destination
 * instances themselves. The Control Plane is the transport authority: it
 * forwards only source identifiers and lifecycle facts, never message text.
 */
export class ControlPlaneSessionTriggerSourceRouter {
  private readonly events: ControlPlaneEventBus;
  private readonly triggers: RouterOptions["triggers"];
  private readonly initialDirectory: NonNullable<RouterOptions["initialDirectory"]>;
  private readonly listAiSessions: RouterOptions["listAiSessions"];
  private readonly logger?: Logger;
  private readonly now: () => Date;
  private readonly sessionsByInstance = new Map<string, Map<string, AiSessionSummary>>();
  private readonly bindingsByDestination = new Map<string, Map<string, BindingEntry>>();
  private readonly bindingRevisions = new Map<string, number>();
  private readonly unavailableSources = new Set<string>();
  private readonly pendingGaps = new Map<string, PendingGap>();
  private queue: Promise<void> = Promise.resolve();
  private stopListener?: () => void;
  private stopDemand?: () => void;
  private reconcilePending = false;
  private running = false;
  private baselineLoaded = false;
  private baselineLoading?: Promise<void>;

  constructor(options: RouterOptions) {
    this.events = options.events;
    this.triggers = options.triggers;
    this.initialDirectory = options.initialDirectory ?? (() => this.triggers.listSessionTriggerSourceBindingDirectory());
    this.listAiSessions = options.listAiSessions;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date());
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.stopListener = this.events.on((event) => this.handleEvent(event));
    void this.enqueue(async () => {
      await this.reconcile({ initial: true });
    });
  }

  stop() {
    this.running = false;
    this.stopListener?.();
    this.stopListener = undefined;
    this.stopDemand?.();
    this.stopDemand = undefined;
  }

  whenIdle() {
    return this.queue;
  }

  private handleEvent(event: ControlPlaneEvent) {
    if (event.type === "trigger.session.changed") {
      const parsed = safeParseResponse(TriggerSessionChangedEventSchema, event.payload);
      if (!parsed.success) return;
      this.enqueue(async () => {
        await this.applyTriggerChange(parsed.data);
        this.updateDemand();
      });
      return;
    }
    if (SOURCE_TRIGGER_EVENT_TYPES.has(event.type)) {
      this.enqueue(async () => this.handleAiSessionEvent(event));
      return;
    }
    if (event.type === "instance.deleted") {
      const instanceId = eventInstanceId(event);
      if (!instanceId) return;
      this.enqueue(async () => this.removeInstance(instanceId));
      return;
    }
    if (event.type === "instance.created"
      || event.type === "instance.updated"
      || event.type === "node.connection.updated"
      || event.type === "node.deleted") {
      this.scheduleReconcile();
    }
  }

  private async handleAiSessionEvent(event: ControlPlaneEvent) {
    if (event.type === AiSessionEventType.TimelineItem) {
      await this.handleTimelineItem(event);
      return;
    }
    if (event.type === AiSessionEventType.Snapshot) {
      const parsed = safeParseResponse(AiSessionSnapshotEventSchema, event.payload);
      if (!parsed.success) return;
      const instanceId = parsed.data.meta.instanceId;
      const previous = this.sessionsByInstance.get(instanceId) ?? new Map<string, AiSessionSummary>();
      const next = new Map(parsed.data.snapshot.sessions.map((session) => [session.id, session]));
      this.sessionsByInstance.set(instanceId, next);
      await this.emitStatusTransitions(instanceId, previous, next.values(), event.createdAt);
      return;
    }
    if (event.type === AiSessionEventType.Patch) {
      const parsed = safeParseResponse(AiSessionPatchEventSchema, event.payload);
      if (!parsed.success) return;
      const instanceId = parsed.data.meta.instanceId;
      const current = this.sessionsByInstance.get(instanceId) ?? new Map<string, AiSessionSummary>();
      const previous = new Map(current);
      const next = new Map(current);
      for (const session of parsed.data.upserted) next.set(session.id, session);
      for (const sessionId of parsed.data.removed) next.delete(sessionId);
      this.sessionsByInstance.set(instanceId, next);
      await this.emitStatusTransitions(instanceId, previous, parsed.data.upserted, event.createdAt);
      for (const sessionId of parsed.data.removed) {
        await this.emitUnavailable(
          { instanceId, sessionId },
          "TRIGGER_SOURCE_SESSION_REMOVED",
          event.createdAt,
        );
      }
      return;
    }
    if (event.type === AiSessionEventType.Removed) {
      const parsed = safeParseResponse(AiSessionRemovedEventSchema, event.payload);
      if (!parsed.success) return;
      const instanceId = parsed.data.meta.instanceId;
      const current = this.sessionsByInstance.get(instanceId);
      if (current) {
        for (const sessionId of parsed.data.sessionIds) current.delete(sessionId);
      }
      for (const sessionId of parsed.data.sessionIds) {
        await this.emitUnavailable(
          { instanceId, sessionId },
          "TRIGGER_SOURCE_SESSION_REMOVED",
          event.createdAt,
        );
      }
    }
  }

  private async handleTimelineItem(event: ControlPlaneEvent) {
    if (event.replay === true) return;
    const parsed = safeParseResponse(AiSessionTimelineItemEventSchema, event.payload);
    if (!parsed.success || parsed.data.item.type !== "ai-message") return;
    const sourceRef = { instanceId: parsed.data.instanceId, sessionId: parsed.data.sessionId };
    const matching = this.bindingsForSource(sourceRef);
    if (!matching.length) return;
    const source = this.sessionsByInstance.get(sourceRef.instanceId)?.get(sourceRef.sessionId);
    await this.deliver(matching, {
      sourceRef,
      eventKind: "message",
      eventId: event.id,
      generatedAt: parsed.data.generatedAt,
      ...(source?.storyId ? { sourceStoryId: source.storyId } : {}),
      ...(source?.agent ? { sourceAgent: source.agent } : {}),
      cursor: event.id,
      turnId: parsed.data.item.turnId,
      itemId: parsed.data.item.id,
    });
  }

  private async emitStatusTransitions(
    instanceId: string,
    previous: Map<string, AiSessionSummary>,
    sessions: Iterable<AiSessionSummary>,
    fallbackGeneratedAt: string,
  ) {
    for (const session of sessions) {
      const before = previous.get(session.id);
      if (!before) continue;
      if (before.storyId !== session.storyId) {
        await this.emitUnavailable(
          { instanceId, sessionId: session.id },
          "TRIGGER_SOURCE_AUTHORIZATION_REVOKED",
          session.updatedAt ?? fallbackGeneratedAt,
        );
        continue;
      }
      if (before.status === session.status && before.phase === session.phase) continue;
      const matching = this.bindingsForSource({ instanceId, sessionId: session.id });
      if (!matching.length) continue;
      const generatedAt = session.updatedAt ?? fallbackGeneratedAt;
      await this.deliver(matching, {
        sourceRef: { instanceId, sessionId: session.id },
        eventKind: "status",
        eventId: `status:${instanceId}:${session.id}:${generatedAt}:${session.status}:${session.phase}`,
        generatedAt,
        ...(session.storyId ? { sourceStoryId: session.storyId } : {}),
        sourceAgent: session.agent,
        cursor: `${instanceId}:${session.id}:${generatedAt}:${session.status}:${session.phase}`,
        previousStatus: before.status,
        previousPhase: before.phase,
        status: session.status,
        phase: session.phase,
      });
    }
  }

  private async emitUnavailable(sourceRef: TriggerSourceRef, reason: string, generatedAt: string) {
    const matching = this.bindingsForSource(sourceRef);
    if (!matching.length) return false;
    return this.deliver(matching, {
      sourceRef,
      eventKind: "unavailable",
      eventId: `unavailable:${sourceRef.instanceId}:${sourceRef.sessionId}:${reason}:${generatedAt}`,
      generatedAt,
      reason,
      cursor: `unavailable:${reason}:${generatedAt}`,
    });
  }

  private async deliver(bindings: BindingEntry[], rawEvent: TriggerSourceEvent) {
    // Cross-instance forwarding is best-effort at-most-once. A failed transient
    // event is not replayed (the queue contains lifecycle facts, not durable
    // source data); the next successful delivery first emits an explicit
    // TRIGGER_SOURCE_EVENT_GAP unavailable event so receivers can pause the
    // source instead of acting on an incomplete timeline.
    const event = TriggerSourceEventSchema.parse(rawEvent);
    const byDestination = new Map<string, BindingEntry[]>();
    for (const binding of bindings) {
      const current = byDestination.get(binding.destinationInstanceId) ?? [];
      current.push(binding);
      byDestination.set(binding.destinationInstanceId, current);
    }
    const results = await Promise.all([...byDestination.keys()].map(async (destinationInstanceId) => {
      const gapKey = pendingGapKey(destinationInstanceId, event.sourceRef);
      if (this.pendingGaps.has(gapKey) && !(await this.deliverGap(destinationInstanceId, event.sourceRef))) {
        return false;
      }
      try {
        await this.triggers.forwardSessionTriggerSourceEvent(destinationInstanceId, event);
        this.pendingGaps.delete(gapKey);
        return true;
      } catch (error) {
        this.pendingGaps.set(gapKey, { destinationInstanceId, sourceRef: event.sourceRef });
        this.logger?.warn?.({
          destinationInstanceId,
          sourceInstanceId: event.sourceRef.instanceId,
          sourceSessionId: event.sourceRef.sessionId,
          eventKind: event.eventKind,
          error: error instanceof Error ? error.message : String(error),
        }, "trigger.source.forward.failed");
        return false;
      }
    }));
    return results.every(Boolean);
  }

  private async applyTriggerChange(event: TriggerSessionChangedEvent) {
    const key = bindingKey(event.instanceId, event.sessionTriggerId);
    const currentRevision = this.bindingRevisions.get(key);
    if (currentRevision !== undefined && event.revision < currentRevision) return;
    const activeCrossInstance = event.change !== "removed"
      && event.state === "active"
      && event.sourceRef?.instanceId
      && event.sourceRef.instanceId !== event.instanceId;
    if (!activeCrossInstance) {
      this.removeBinding(event.instanceId, event.sessionTriggerId);
      this.bindingRevisions.set(key, event.revision);
      return;
    }
    const destination = this.bindingsByDestination.get(event.instanceId) ?? new Map<string, BindingEntry>();
    destination.set(event.sessionTriggerId, {
      instanceId: event.instanceId,
      sessionTriggerId: event.sessionTriggerId,
      targetSessionId: event.sessionId,
      sourceRef: event.sourceRef!,
      state: "active",
      revision: event.revision,
      destinationInstanceId: event.instanceId,
    });
    this.bindingsByDestination.set(event.instanceId, destination);
    this.bindingRevisions.set(key, event.revision);
    await this.ensureSessionBaseline();
  }

  private scheduleReconcile() {
    if (this.reconcilePending) return;
    this.reconcilePending = true;
    this.enqueue(async () => {
      this.reconcilePending = false;
      await this.reconcile({ initial: true });
    });
  }

  private async reconcile(options: { initial?: boolean } = {}) {
    let directory: SessionTriggerSourceDirectory;
    try {
      directory = options.initial
        ? await this.initialDirectory()
        : await this.triggers.listSessionTriggerSourceBindingDirectory();
    } catch (error) {
      this.logger?.warn?.({ error: error instanceof Error ? error.message : String(error) }, "trigger.source.bindings.reconcile.failed");
      return;
    }
    const failedDestinations = new Set(directory.partialFailures.flatMap((failure) => failure.instanceId ? [failure.instanceId] : []));
    const successfulDestinations = new Set(directory.instances
      .map((instance) => instance.id)
      .filter((instanceId) => !failedDestinations.has(instanceId)));
    const byDestination = new Map<string, Map<string, BindingEntry>>();
    for (const binding of directory.bindings) {
      if (binding.state !== "active" || binding.sourceRef.instanceId === binding.instanceId) continue;
      const current = byDestination.get(binding.instanceId) ?? new Map<string, BindingEntry>();
      current.set(binding.sessionTriggerId, { ...binding, destinationInstanceId: binding.instanceId });
      byDestination.set(binding.instanceId, current);
    }
    if ([...byDestination.values()].some((bindings) => bindings.size > 0)) {
      await this.ensureSessionBaseline();
    }
    for (const destinationInstanceId of successfulDestinations) {
      for (const key of [...this.bindingRevisions.keys()]) {
        if (key.startsWith(`${destinationInstanceId}\u0000`)) this.bindingRevisions.delete(key);
      }
      const bindings = byDestination.get(destinationInstanceId);
      if (bindings?.size) {
        this.bindingsByDestination.set(destinationInstanceId, bindings);
        for (const [sessionTriggerId, binding] of bindings) {
          this.bindingRevisions.set(bindingKey(destinationInstanceId, sessionTriggerId), binding.revision);
        }
      } else {
        this.bindingsByDestination.delete(destinationInstanceId);
      }
    }
    this.updateDemand();
    await this.reconcileSourceAvailability(directory.instances);
    await this.deliverPendingGaps();
  }

  private async reconcileSourceAvailability(instances: ControlledInstance[]) {
    const byId = new Map(instances.map((instance) => [instance.id, instance]));
    const sourceRefs = new Map<string, TriggerSourceRef>();
    for (const binding of this.allBindings()) sourceRefs.set(sourceKey(binding.sourceRef), binding.sourceRef);
    for (const [key, sourceRef] of sourceRefs) {
      const instance = byId.get(sourceRef.instanceId);
      const available = Boolean(instance && (instance.connectionStatus === "online" || instance.agentStatus === "online"));
      if (available) {
        this.unavailableSources.delete(key);
        continue;
      }
      if (this.unavailableSources.has(key)) continue;
      if (await this.emitUnavailable(sourceRef, "TRIGGER_SOURCE_INSTANCE_UNAVAILABLE", this.now().toISOString())) {
        this.unavailableSources.add(key);
      }
    }
  }

  private async deliverPendingGaps() {
    for (const { destinationInstanceId, sourceRef } of [...this.pendingGaps.values()]) {
      await this.deliverGap(destinationInstanceId, sourceRef);
    }
  }

  private async deliverGap(destinationInstanceId: string, sourceRef: TriggerSourceRef) {
    const key = pendingGapKey(destinationInstanceId, sourceRef);
    const destinationBindings = [...(this.bindingsByDestination.get(destinationInstanceId)?.values() ?? [])]
      .filter((binding) => sameSource(binding.sourceRef, sourceRef));
    if (!destinationBindings.length) {
      this.pendingGaps.delete(key);
      return true;
    }
    const generatedAt = this.now().toISOString();
    const event = TriggerSourceEventSchema.parse({
      sourceRef,
      eventKind: "unavailable",
      eventId: `unavailable:${sourceRef.instanceId}:${sourceRef.sessionId}:TRIGGER_SOURCE_EVENT_GAP:${generatedAt}`,
      generatedAt,
      reason: "TRIGGER_SOURCE_EVENT_GAP",
      cursor: "unavailable:TRIGGER_SOURCE_EVENT_GAP",
    });
    try {
      await this.triggers.forwardSessionTriggerSourceEvent(destinationInstanceId, event);
      this.pendingGaps.delete(key);
      return true;
    } catch (error) {
      this.pendingGaps.set(key, { destinationInstanceId, sourceRef });
      this.logger?.warn?.({
        destinationInstanceId,
        sourceInstanceId: sourceRef.instanceId,
        sourceSessionId: sourceRef.sessionId,
        eventKind: event.eventKind,
        recovery: true,
        error: error instanceof Error ? error.message : String(error),
      }, "trigger.source.forward.failed");
      return false;
    }
  }

  private async loadSessionBaseline() {
    try {
      const state = await this.listAiSessions();
      this.sessionsByInstance.clear();
      for (const entry of state.instances) {
        this.sessionsByInstance.set(entry.instanceId, new Map(entry.aiSessions.sessions.map((session) => [session.id, session])));
      }
      this.baselineLoaded = true;
    } catch (error) {
      this.logger?.warn?.({ error: error instanceof Error ? error.message : String(error) }, "trigger.source.sessions.baseline.failed");
    }
  }

  private async ensureSessionBaseline() {
    if (this.baselineLoaded) return;
    this.baselineLoading ??= this.loadSessionBaseline().finally(() => {
      this.baselineLoading = undefined;
    });
    await this.baselineLoading;
  }

  private async removeInstance(instanceId: string) {
    this.sessionsByInstance.delete(instanceId);
    this.bindingsByDestination.delete(instanceId);
    for (const [key, gap] of [...this.pendingGaps]) {
      if (gap.destinationInstanceId === instanceId || gap.sourceRef.instanceId === instanceId) this.pendingGaps.delete(key);
    }
    for (const key of [...this.bindingRevisions.keys()]) {
      if (key.startsWith(`${instanceId}\u0000`)) this.bindingRevisions.delete(key);
    }
    const affected = [...new Map(this.allBindings()
      .filter((binding) => binding.sourceRef.instanceId === instanceId)
      .map((binding) => [sourceKey(binding.sourceRef), binding.sourceRef])).values()];
    for (const sourceRef of affected) {
      await this.emitUnavailable(sourceRef, "TRIGGER_SOURCE_INSTANCE_UNAVAILABLE", this.now().toISOString());
    }
    this.updateDemand();
  }

  private updateDemand() {
    this.stopDemand?.();
    this.stopDemand = undefined;
    const sources = new Map<string, TriggerSourceRef>();
    for (const binding of this.allBindings()) sources.set(sourceKey(binding.sourceRef), binding.sourceRef);
    if (!sources.size) return;
    this.stopDemand = this.events.registerAiSessionTransientDemand({
      messageDeltas: { allInstances: false, instanceIds: [] },
      timelineAllSessions: false,
      timelineSessions: [...sources.values()].map((sourceRef) => ({ ...sourceRef })),
    });
  }

  private allBindings() {
    return [...this.bindingsByDestination.values()].flatMap((bindings) => [...bindings.values()]);
  }

  private bindingsForSource(sourceRef: TriggerSourceRef) {
    return this.allBindings().filter((binding) => sameSource(binding.sourceRef, sourceRef));
  }

  private removeBinding(destinationInstanceId: string, sessionTriggerId: string) {
    const destination = this.bindingsByDestination.get(destinationInstanceId);
    if (!destination) return;
    destination.delete(sessionTriggerId);
    if (!destination.size) this.bindingsByDestination.delete(destinationInstanceId);
    this.prunePendingGaps();
  }

  private prunePendingGaps() {
    for (const [key, gap] of [...this.pendingGaps]) {
      const stillBound = [...(this.bindingsByDestination.get(gap.destinationInstanceId)?.values() ?? [])]
        .some((binding) => sameSource(binding.sourceRef, gap.sourceRef));
      if (!stillBound) this.pendingGaps.delete(key);
    }
  }

  private enqueue(operation: () => Promise<void>) {
    this.queue = this.queue
      .then(async () => {
        if (!this.running) return;
        await operation();
      })
      .catch((error) => {
        this.logger?.warn?.({ error: error instanceof Error ? error.message : String(error) }, "trigger.source.router.failed");
      });
    return this.queue;
  }
}

function eventInstanceId(event: ControlPlaneEvent) {
  if (event.scope?.instanceId) return event.scope.instanceId;
  const payload = event.payload && typeof event.payload === "object" ? event.payload as Record<string, unknown> : undefined;
  return typeof payload?.instanceId === "string" && payload.instanceId ? payload.instanceId : undefined;
}

function sameSource(left: TriggerSourceRef, right: TriggerSourceRef) {
  return left.instanceId === right.instanceId && left.sessionId === right.sessionId;
}

function sourceKey(sourceRef: TriggerSourceRef) {
  return `${sourceRef.instanceId}\u0000${sourceRef.sessionId}`;
}

function bindingKey(instanceId: string, sessionTriggerId: string) {
  return `${instanceId}\u0000${sessionTriggerId}`;
}

function pendingGapKey(destinationInstanceId: string, sourceRef: TriggerSourceRef) {
  return `${destinationInstanceId}\u0000${sourceKey(sourceRef)}`;
}
