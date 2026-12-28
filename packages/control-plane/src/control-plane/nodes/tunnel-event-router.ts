import { AiSessionMessageSubscriptionReadyEventType, AiSessionMessageSubscriptionReadySchema, normalizeEventEnvelope } from "@task-handoff/protocol/events";
import { NotificationChangedEvent, NotificationChangedSchema, NotificationExpiredEvent, NotificationExpiredSchema,
  NotificationPolicyChangedEvent, NotificationPolicyChangedSchema } from "@task-handoff/protocol/node-notifications";
import { NotificationPreferencesChangedEvent, NotificationReadChangedEvent } from "@task-handoff/protocol/notification-center";
import {
  InstanceAppInventoryEventType,
  InstanceAppInventorySnapshotSchema,
  ImagePullTerminalEventType,
  ImagePullTerminalFinishedSchema,
  ImagePullTerminalOutputSchema,
  GitProvisioningTerminalEventType,
  GitProvisioningTerminalFinishedSchema,
  GitProvisioningTerminalOutputSchema,
  InstanceLifecycleEventType,
  InstanceLifecycleHeartbeatSchema,
  InstanceLifecycleSnapshotSchema,
  instanceLifecycleHeartbeat,
  instanceLifecycleSignalKey,
  InstanceResourceMetricsEventType,
  InstanceResourceMetricsSchema,
  type InstanceLifecycleSnapshot,
  type InstanceLifecycleHeartbeat,
  type InstanceAppInventorySnapshot,
} from "@task-handoff/protocol/control-plane";
import {
  AiSessionEventType,
  AiSessionMessageDeltaEventSchema,
  AiSessionTimelineItemDeltaEventSchema,
  AiSessionPatchEventSchema,
  AiSessionRemovedEventSchema,
  AiSessionSnapshotEventSchema,
  AiSessionTimelineItemEventSchema,
  normalizeAiSessionMessageDeltaEvent,
  normalizeAiSessionTimelineItemDeltaEvent,
  type AiSessionConsumerProjectionContext,
} from "@task-handoff/protocol/ai-sessions";
import {
  AppSessionEventType,
  AppSessionPatchEventSchema,
  AppSessionRemovedEventSchema,
  AppSessionSnapshotEventSchema,
} from "@task-handoff/protocol/app-sessions";
import { SessionStreamsHelloSchema, type EventEnvelope, type SessionStreamsHello } from "@task-handoff/protocol/events";
import { safeParseResponse } from "@task-handoff/protocol/response-validation";
import {
  NODE_AGENT_RELEASE_OBSERVED_EVENT,
  NODE_AGENT_UPDATE_COMMITTED_EVENT,
  NodeAgentReleaseObservedSchema,
  NodeAgentUpdateCommittedSchema,
} from "@task-handoff/protocol/node-agent-updates";
import {
  NODE_AGENT_CAPABILITIES_CHANGED_EVENT_TYPE,
  NodeAgentCapabilitiesChangedEventSchema,
} from "@task-handoff/protocol/node-agent-capabilities";
import {
  NODE_AGENT_CONTROL_PLANE_TRUST_CHANGED_EVENT_TYPE,
  NodeAgentControlPlaneTrustChangedEventSchema,
} from "@task-handoff/protocol/node-agent-control-plane-trust";
import { AGENT_DEFINITION_CHANGED_EVENT_TYPE } from "@task-handoff/protocol/agent-definitions";
import { AGENT_ORCHESTRATION_CHANGED_EVENT_TYPE } from "@task-handoff/protocol/agent-orchestrations";
import { AGENT_RUN_CHANGED_EVENT_TYPE, AGENT_RUN_MEMBER_CHANGED_EVENT_TYPE } from "@task-handoff/protocol/agent-runs";
import { StoryChangedEventSchema, StoryChangedEventType } from "@task-handoff/protocol/stories";
import {
  AssistantStoryChangedEventSchema,
  AssistantStoryChangedEventType,
} from "@task-handoff/protocol/assistant-stories";
import type { ControlPlaneEventBus } from "../events/bus.ts";

const SESSION_EVENT_SCHEMAS = {
  [AiSessionEventType.Snapshot]: AiSessionSnapshotEventSchema,
  [AiSessionEventType.Patch]: AiSessionPatchEventSchema,
  [AiSessionEventType.Removed]: AiSessionRemovedEventSchema,
  [AiSessionEventType.MessageDelta]: AiSessionMessageDeltaEventSchema,
  [AiSessionEventType.TimelineItem]: AiSessionTimelineItemEventSchema,
  [AiSessionEventType.TimelineItemDelta]: AiSessionTimelineItemDeltaEventSchema,
  [AppSessionEventType.Snapshot]: AppSessionSnapshotEventSchema,
  [AppSessionEventType.Patch]: AppSessionPatchEventSchema,
  [AppSessionEventType.Removed]: AppSessionRemovedEventSchema,
} as const;

const SESSION_EVENT_TYPES = new Set<string>(Object.keys(SESSION_EVENT_SCHEMAS));

type Logger = {
  info?: (data: Record<string, unknown>, message?: string) => void;
  warn?: (data: Record<string, unknown>, message?: string) => void;
};

type TunnelEventRouterOptions = {
  events?: ControlPlaneEventBus;
  onStreamsHello?: (instanceId: string, hello: SessionStreamsHello) => void | Promise<void>;
  onSessionEvent?: (event: EventEnvelope) => boolean;
  onSessionEventProjection?: (event: EventEnvelope) => AiSessionConsumerProjectionContext | undefined;
  onInstanceAppInventory?: (nodeId: string, inventory: InstanceAppInventorySnapshot) => boolean | Promise<boolean>;
  onInstanceLifecycle?: (nodeId: string, lifecycle: InstanceLifecycleSnapshot) => boolean | Promise<boolean>;
  onInstanceHeartbeat?: (nodeId: string, heartbeat: InstanceLifecycleHeartbeat) => boolean | Promise<boolean>;
  validateInstanceScope?: (nodeId: string, instanceId: string) => boolean | Promise<boolean>;
  onAgentEvent?: (nodeId: string, type: string, payload: unknown) => unknown | undefined;
  onCapabilitiesChanged?: (nodeId: string) => void | Promise<void>;
  instanceHeartbeatForwardIntervalMs?: number;
  scopeTtlMs?: number;
  logger?: Logger;
};

const DEFAULT_INSTANCE_HEARTBEAT_FORWARD_INTERVAL_MS = 60_000;

type SessionEventDiagnostic = {
  nodeId: string;
  instanceId?: string;
  eventType: string;
  traceId?: string;
  streamId?: string;
  revision?: number;
};

export class NodeTunnelEventRouter {
  private readonly options: TunnelEventRouterOptions;
  private readonly validatedScopes = new Map<string, { nodeId: string; instanceId: string; expiresAt: number }>();
  private readonly validatingScopes = new Map<string, Promise<boolean>>();
  private readonly eventQueues = new Map<string, Promise<void>>();
  private readonly scopeEpochs = new Map<string, object>();
  /**
   * Fingerprint of the lifecycle payload a node agent last published per instance, plus
   * the last time its liveness frame was let through. A node agent republishes an
   * instance on every heartbeat observation; the fingerprint decides whether that frame
   * still carries anything a consumer acts on.
   */
  private readonly instanceLifecycleSignalKeys = new Map<string, string>();
  private readonly instanceHeartbeatForwardedAt = new Map<string, number>();
  private readonly instanceHeartbeatForwardIntervalMs: number;

  constructor(options: TunnelEventRouterOptions = {}) {
    this.options = options;
    this.instanceHeartbeatForwardIntervalMs = Number.isFinite(options.instanceHeartbeatForwardIntervalMs) && Number(options.instanceHeartbeatForwardIntervalMs) >= 0
      ? Number(options.instanceHeartbeatForwardIntervalMs)
      : DEFAULT_INSTANCE_HEARTBEAT_FORWARD_INTERVAL_MS;
  }

  setLogger(logger: Logger | undefined) {
    this.options.logger = logger;
  }

  handle(nodeId: string, message: Record<string, unknown>) {
    const type = typeof message.type === "string" ? message.type : "";
    if (type === "node-agent.streams.hello") {
      const instanceId = typeof message.instanceId === "string" ? message.instanceId : "";
      const hello = safeParseResponse(SessionStreamsHelloSchema, message.payload);
      if (instanceId && hello.success) {
        this.enqueue(nodeId, instanceId, () => this.options.onStreamsHello?.(instanceId, hello.data));
      }
      return true;
    }
    if (!type.startsWith("node-agent.event.")) return false;

    const event = recordValue(message.event);
    const eventType = typeof event?.type === "string" ? event.type : "";
    if (!eventType) return true;
    const payload = "payload" in event ? event.payload : {};
    const scope = recordValue(event.scope) || {};
    const forwardedInstanceId = typeof message.instanceId === "string" ? message.instanceId : undefined;
    const claimedInstanceId = firstString(scope.instanceId, event.instanceId, forwardedInstanceId);

    if (eventType === NotificationReadChangedEvent || eventType === NotificationPreferencesChangedEvent) return true;
    if (eventType === NotificationPolicyChangedEvent) {
      const parsed = NotificationPolicyChangedSchema.safeParse(payload);
      if (parsed.success) this.options.events?.publish(eventType, parsed.data, { topic: "nodes", scope: { nodeId } });
      return true;
    }
    if (eventType === NotificationChangedEvent || eventType === NotificationExpiredEvent) {
      const parsed = (eventType === NotificationExpiredEvent ? NotificationExpiredSchema : NotificationChangedSchema).safeParse(payload);
      if (!parsed.success || !claimedInstanceId || [event.instanceId, forwardedInstanceId]
        .some((value) => value !== undefined && value !== claimedInstanceId)) return true;
      this.enqueue(nodeId, claimedInstanceId, () => {
        this.options.events?.publish(eventType, parsed.data, { topic: "ai.sessions", scope: { nodeId, instanceId: claimedInstanceId } });
      });
      return true;
    }

    if (eventType === InstanceResourceMetricsEventType.Snapshot) {
      const parsed = safeParseResponse(InstanceResourceMetricsSchema, payload);
      if (!parsed.success || parsed.data.instanceId !== claimedInstanceId) return true;
      this.enqueue(nodeId, parsed.data.instanceId, () => {
        this.options.events?.publish(eventType, parsed.data, {
          topic: "instances",
          scope: { ...scope, nodeId, instanceId: parsed.data.instanceId },
        });
      });
      return true;
    }
    if (eventType === InstanceLifecycleEventType.Snapshot) {
      const parsed = safeParseResponse(InstanceLifecycleSnapshotSchema, payload);
      if (!parsed.success || parsed.data.instanceId !== claimedInstanceId) return true;
      this.enqueue(nodeId, parsed.data.instanceId, async () => {
        if (this.options.onInstanceLifecycle && !(await this.options.onInstanceLifecycle(nodeId, parsed.data))) return;
        this.publishInstanceLiveness(nodeId, scope, parsed.data);
      }, undefined, !this.options.onInstanceLifecycle);
      return true;
    }
    if (eventType === InstanceAppInventoryEventType.Snapshot) {
      const parsed = safeParseResponse(InstanceAppInventorySnapshotSchema, payload);
      if (!parsed.success || parsed.data.instanceId !== claimedInstanceId) return true;
      this.enqueue(nodeId, parsed.data.instanceId, async () => {
        if (this.options.onInstanceAppInventory && !(await this.options.onInstanceAppInventory(nodeId, parsed.data))) return;
        this.options.events?.publish(eventType, parsed.data, {
          topic: "instances",
          scope: { ...scope, nodeId, instanceId: parsed.data.instanceId },
        });
      }, undefined, !this.options.onInstanceAppInventory);
      return true;
    }
    if (eventType === InstanceLifecycleEventType.Heartbeat) {
      const parsed = safeParseResponse(InstanceLifecycleHeartbeatSchema, payload);
      if (!parsed.success || parsed.data.instanceId !== claimedInstanceId) return true;
      this.enqueue(nodeId, parsed.data.instanceId, async () => {
        if (this.options.onInstanceHeartbeat && !(await this.options.onInstanceHeartbeat(nodeId, parsed.data))) return;
        if (!this.instanceHeartbeatFanOutDue(nodeId, parsed.data)) return;
        this.options.events?.publish(eventType, parsed.data, {
          topic: "instances",
          scope: { ...scope, nodeId, instanceId: parsed.data.instanceId },
        });
      }, undefined, !this.options.onInstanceHeartbeat);
      return true;
    }
    if (eventType === ImagePullTerminalEventType.Output || eventType === ImagePullTerminalEventType.Finished) {
      const parsed = eventType === ImagePullTerminalEventType.Output
        ? safeParseResponse(ImagePullTerminalOutputSchema, payload)
        : safeParseResponse(ImagePullTerminalFinishedSchema, payload);
      if (!parsed.success || parsed.data.instanceId !== claimedInstanceId) return true;
      this.enqueue(nodeId, parsed.data.instanceId, () => {
        this.options.events?.publish(eventType, parsed.data, {
          topic: "instances",
          scope: { ...scope, nodeId, instanceId: parsed.data.instanceId },
        });
      });
      return true;
    }
    if (eventType === GitProvisioningTerminalEventType.Output || eventType === GitProvisioningTerminalEventType.Finished) {
      const parsed = eventType === GitProvisioningTerminalEventType.Output
        ? safeParseResponse(GitProvisioningTerminalOutputSchema, payload)
        : safeParseResponse(GitProvisioningTerminalFinishedSchema, payload);
      if (!parsed.success || parsed.data.instanceId !== claimedInstanceId) return true;
      this.enqueue(nodeId, parsed.data.instanceId, () => {
        this.options.events?.publish(eventType, parsed.data, {
          topic: "instances",
          scope: { ...scope, nodeId, instanceId: parsed.data.instanceId },
        });
      });
      return true;
    }

    if (eventType === AiSessionMessageSubscriptionReadyEventType) {
      const ready = AiSessionMessageSubscriptionReadySchema.safeParse(payload);
      if (!ready.success || ready.data.instanceId !== claimedInstanceId) return true;
      this.enqueue(nodeId, ready.data.instanceId, () => {
        this.options.events?.publish(eventType, ready.data, { scope: { nodeId, instanceId: ready.data.instanceId } });
      });
      return true;
    }

    if (SESSION_EVENT_TYPES.has(eventType)) {
      const sessionEvent = parseSessionEvent(eventType, payload, claimedInstanceId);
      if (!sessionEvent) {
        this.options.logger?.warn?.({ nodeId, eventType, reason: "invalid-payload" }, "session-event.transport.rejected");
        return true;
      }
      const diagnostic = sessionEventDiagnostic(nodeId, eventType, sessionEvent.instanceId, sessionEvent.payload);
      const claimedIds = [scope.instanceId, event.instanceId, forwardedInstanceId]
        .filter((value): value is string => typeof value === "string" && Boolean(value));
      if (claimedIds.some((instanceId) => instanceId !== sessionEvent.instanceId)) {
        this.options.logger?.warn?.({ ...diagnostic, claimedInstanceIds: claimedIds, reason: "instance-claim-mismatch" }, "session-event.transport.rejected");
        return true;
      }
      this.enqueue(nodeId, sessionEvent.instanceId, () => {
        const eventScope = { ...scope, nodeId, instanceId: sessionEvent.instanceId };
        const envelope: EventEnvelope = {
          v: 1,
          id: typeof event.id === "string" ? event.id : `forwarded_${Date.now().toString(36)}`,
          seq: typeof event.seq === "number" ? event.seq : 0,
          type: eventType,
          topic: typeof event.topic === "string"
            ? event.topic
            : eventType.startsWith("app-session.") ? "app.sessions" : "ai.sessions",
          createdAt: typeof event.createdAt === "string" ? event.createdAt : new Date().toISOString(),
          payload: sessionEvent.payload,
          ...(event.replay === true ? { replay: true } : {}),
          scope: eventScope,
        };
        if (this.options.onSessionEvent && !this.options.onSessionEvent(envelope)) {
          this.options.logger?.warn?.({ ...diagnostic, reason: "aggregator-rejected" }, "session-event.transport.rejected");
          return;
        }
        const sessionProjection = this.options.onSessionEventProjection?.(envelope);
        this.options.events?.publish(eventType, sessionEvent.payload, {
          topic: envelope.topic,
          scope: eventScope,
          sourceEvent: { id: envelope.id, createdAt: envelope.createdAt, replay: envelope.replay, messagePosition: eventType === AiSessionEventType.MessageDelta ? normalizeEventEnvelope(event)?.messagePosition : undefined },
          ...(sessionProjection ? { aiSessionProjection: sessionProjection } : {}),
        });
      }, diagnostic);
      return true;
    }

    if (eventType === AGENT_DEFINITION_CHANGED_EVENT_TYPE
      || eventType === AGENT_ORCHESTRATION_CHANGED_EVENT_TYPE
      || eventType === AGENT_RUN_CHANGED_EVENT_TYPE
      || eventType === AGENT_RUN_MEMBER_CHANGED_EVENT_TYPE) {
      const projected = this.options.onAgentEvent?.(nodeId, eventType, payload);
      if (!projected) {
        this.options.logger?.warn?.({ nodeId, eventType, reason: "invalid-payload" }, "agent-event.transport.rejected");
        return true;
      }
      const instanceIds = agentEventInstanceIds(eventType, projected);
      this.options.events?.publish(eventType, { nodeId, event: projected }, {
        topic: "agents",
        scope: {
          nodeId,
          ...(instanceIds.length ? { instanceId: instanceIds[0] } : {}),
          ...(instanceIds.length > 1 ? { instanceIds } : {}),
        },
        sourceEvent: {
          id: typeof event.id === "string" ? event.id : `forwarded_${Date.now().toString(36)}`,
          createdAt: typeof event.createdAt === "string" ? event.createdAt : new Date().toISOString(),
          ...(event.replay === true ? { replay: true as const } : {}),
        },
      });
      return true;
    }

    if (eventType === NODE_AGENT_UPDATE_COMMITTED_EVENT) {
      const parsed = safeParseResponse(NodeAgentUpdateCommittedSchema, payload);
      if (parsed.success) {
        this.options.events?.publish("node.update.committed", { nodeId, jobId: parsed.data.jobId }, {
          topic: "node.state",
          scope: { nodeId },
        });
      }
      return true;
    }

    if (eventType === NODE_AGENT_RELEASE_OBSERVED_EVENT) {
      const parsed = safeParseResponse(NodeAgentReleaseObservedSchema, payload);
      if (parsed.success) {
        this.options.events?.publish("node.update.observed", { nodeId, channel: parsed.data.channel }, {
          topic: "node.state",
          scope: { nodeId },
        });
      }
      return true;
    }

    if (eventType === NODE_AGENT_CAPABILITIES_CHANGED_EVENT_TYPE) {
      const parsed = safeParseResponse(NodeAgentCapabilitiesChangedEventSchema, payload);
      if (!parsed.success) {
        this.options.logger?.warn?.({ nodeId, eventType, reason: "invalid-payload" }, "node-capabilities-event.transport.rejected");
        return true;
      }
      void Promise.resolve(this.options.onCapabilitiesChanged?.(nodeId)).catch((error) => {
        this.options.logger?.warn?.({
          nodeId,
          eventType,
          error: error instanceof Error ? error.message : String(error),
        }, "node capability refresh failed");
      });
      return true;
    }

    if (eventType === StoryChangedEventType) {
      const parsed = safeParseResponse(StoryChangedEventSchema, payload);
      if (!parsed.success || parsed.data.nodeId !== nodeId) {
        this.options.logger?.warn?.({ nodeId, eventType, reason: "invalid-payload" }, "story-event.transport.rejected");
        return true;
      }
      this.options.events?.publish(eventType, parsed.data, {
        topic: "stories",
        scope: { nodeId },
        sourceEvent: {
          id: typeof event.id === "string" ? event.id : `forwarded_${Date.now().toString(36)}`,
          createdAt: typeof event.createdAt === "string" ? event.createdAt : new Date().toISOString(),
          ...(event.replay === true ? { replay: true as const } : {}),
        },
      });
      return true;
    }

    if (eventType === AssistantStoryChangedEventType) {
      const parsed = safeParseResponse(AssistantStoryChangedEventSchema, payload);
      if (!parsed.success || parsed.data.nodeId !== nodeId) {
        this.options.logger?.warn?.({ nodeId, eventType, reason: "invalid-payload" }, "assistant-story-event.transport.rejected");
        return true;
      }
      this.options.events?.publish(eventType, parsed.data, {
        topic: "stories",
        scope: { nodeId },
        sourceEvent: {
          id: typeof event.id === "string" ? event.id : `forwarded_${Date.now().toString(36)}`,
          createdAt: typeof event.createdAt === "string" ? event.createdAt : new Date().toISOString(),
          ...(event.replay === true ? { replay: true as const } : {}),
        },
      });
      return true;
    }

    if (eventType === NODE_AGENT_CONTROL_PLANE_TRUST_CHANGED_EVENT_TYPE) {
      const parsed = safeParseResponse(NodeAgentControlPlaneTrustChangedEventSchema, payload);
      if (!parsed.success) {
        this.options.logger?.warn?.({ nodeId, eventType, reason: "invalid-payload" }, "node-control-plane-trust-event.transport.rejected");
        return true;
      }
      this.options.events?.publish("node.control-plane-trust.changed", {
        nodeId,
        ...parsed.data,
      }, {
        topic: "nodes",
        scope: { ...scope, nodeId },
      });
      return true;
    }

    const publishUnknown = () => {
      this.options.events?.publish(eventType, payload, {
        topic: typeof event.topic === "string" ? event.topic : undefined,
        scope: { ...scope, nodeId, ...(claimedInstanceId ? { instanceId: claimedInstanceId } : {}) },
      });
    };
    if (claimedInstanceId) this.enqueue(nodeId, claimedInstanceId, publishUnknown);
    else publishUnknown();
    return true;
  }

  invalidate(input: { nodeId?: string; instanceId?: string } = {}) {
    const affected = new Set<string>();
    for (const [key, entry] of this.validatedScopes) {
      if (input.nodeId && entry.nodeId !== input.nodeId) continue;
      if (input.instanceId && entry.instanceId !== input.instanceId) continue;
      affected.add(key);
    }
    for (const key of new Set([...this.validatingScopes.keys(), ...this.eventQueues.keys()])) {
      const [nodeId, instanceId] = splitScopeKey(key);
      if (input.nodeId && nodeId !== input.nodeId) continue;
      if (input.instanceId && instanceId !== input.instanceId) continue;
      affected.add(key);
    }
    for (const key of affected) {
      this.scopeEpochs.delete(key);
      this.validatedScopes.delete(key);
      this.validatingScopes.delete(key);
      this.eventQueues.delete(key);
    }
  }

  diagnostics() {
    return {
      validatedScopes: this.validatedScopes.size,
      validatingScopes: this.validatingScopes.size,
      queuedScopes: this.eventQueues.size,
      scopeEpochs: this.scopeEpochs.size,
    };
  }

  /**
   * Republishes an instance observation without repeating a payload the consumers already
   * hold. Only `revision`/`updatedAt`/`lastHeartbeatAt` move on an ordinary heartbeat
   * observation, so an unchanged fingerprint is projected to the liveness-only frame —
   * and even that frame is coalesced, because the board reads the heartbeat clock as an
   * absolute timestamp and only needs it to stay fresh, not to be exact.
   */
  private publishInstanceLiveness(nodeId: string, scope: Record<string, unknown>, snapshot: InstanceLifecycleSnapshot) {
    const key = scopeKey(nodeId, snapshot.instanceId);
    const signalKey = instanceLifecycleSignalKey(snapshot);
    const changed = this.instanceLifecycleSignalKeys.get(key) !== signalKey;
    this.instanceLifecycleSignalKeys.set(key, signalKey);
    if (changed) {
      this.instanceHeartbeatForwardedAt.delete(key);
      this.options.events?.publish(InstanceLifecycleEventType.Snapshot, snapshot, {
        topic: "instances",
        scope: { ...scope, nodeId, instanceId: snapshot.instanceId },
      });
      return;
    }
    if (!this.instanceHeartbeatFanOutDue(nodeId, snapshot)) return;
    this.options.events?.publish(InstanceLifecycleEventType.Heartbeat, instanceLifecycleHeartbeat(snapshot), {
      topic: "instances",
      scope: { ...scope, nodeId, instanceId: snapshot.instanceId },
    });
  }

  private instanceHeartbeatFanOutDue(nodeId: string, heartbeat: { instanceId: string }) {
    const key = scopeKey(nodeId, heartbeat.instanceId);
    const now = Date.now();
    const forwardedAt = this.instanceHeartbeatForwardedAt.get(key);
    if (forwardedAt !== undefined && forwardedAt > now - this.instanceHeartbeatForwardIntervalMs) return false;
    this.instanceHeartbeatForwardedAt.set(key, now);
    return true;
  }

  private enqueue(
    nodeId: string,
    instanceId: string,
    publish: () => void | Promise<void>,
    diagnostic?: SessionEventDiagnostic,
    validateScope = true,
  ) {
    const key = scopeKey(nodeId, instanceId);
    const epoch = this.scopeEpoch(key);
    const previous = this.eventQueues.get(key) || Promise.resolve();
    const queued = previous.catch(() => undefined).then(async () => {
      if (this.scopeEpochs.get(key) !== epoch) return;
      if ((!validateScope || await this.isScopeValid(nodeId, instanceId, epoch)) && this.scopeEpochs.get(key) === epoch) {
        await publish();
      } else if (diagnostic) {
        this.options.logger?.warn?.({ ...diagnostic, reason: "instance-scope-invalid" }, "session-event.transport.rejected");
      }
    });
    this.eventQueues.set(key, queued);
    const cleanup = () => {
      if (this.eventQueues.get(key) === queued) this.eventQueues.delete(key);
      if (this.scopeEpochs.get(key) === epoch && !this.eventQueues.has(key) && !this.validatingScopes.has(key)) {
        this.scopeEpochs.delete(key);
      }
    };
    void queued.then(cleanup, cleanup);
  }

  private async isScopeValid(nodeId: string, instanceId: string, epoch: object) {
    const key = scopeKey(nodeId, instanceId);
    if ((this.validatedScopes.get(key)?.expiresAt || 0) > Date.now()) return true;
    const existing = this.validatingScopes.get(key);
    if (existing) return existing;
    const validation = Promise.resolve(this.options.validateInstanceScope?.(nodeId, instanceId))
      .then(Boolean)
      .catch(() => false)
      .then((valid) => {
        if (valid && this.scopeEpochs.get(key) === epoch) {
          this.validatedScopes.set(key, {
            nodeId,
            instanceId,
            expiresAt: Date.now() + (this.options.scopeTtlMs ?? 30_000),
          });
        }
        return valid;
      });
    this.validatingScopes.set(key, validation);
    return validation.finally(() => {
      if (this.validatingScopes.get(key) === validation) this.validatingScopes.delete(key);
    });
  }

  private scopeEpoch(key: string) {
    const current = this.scopeEpochs.get(key);
    if (current) return current;
    const epoch = {};
    this.scopeEpochs.set(key, epoch);
    return epoch;
  }
}

function agentEventInstanceIds(eventType: string, event: unknown) {
  if (!event || typeof event !== "object") return [];
  if (eventType === AGENT_DEFINITION_CHANGED_EVENT_TYPE) {
    const definition = (event as { definition?: { targetInstanceId?: unknown } }).definition;
    return typeof definition?.targetInstanceId === "string" ? [definition.targetInstanceId] : [];
  }
  if (eventType === AGENT_RUN_MEMBER_CHANGED_EVENT_TYPE) {
    const instanceId = (event as { member?: { instanceId?: unknown } }).member?.instanceId;
    return typeof instanceId === "string" ? [instanceId] : [];
  }
  const run = (event as { run?: { provenance?: { initiatingInstanceId?: unknown }; members?: Array<{ instanceId?: unknown }> } }).run;
  return [...new Set([
    run?.provenance?.initiatingInstanceId,
    ...(run?.members ?? []).map((member) => member.instanceId),
  ].filter((value): value is string => typeof value === "string" && Boolean(value)))];
}

function parseSessionEvent(eventType: string, payload: unknown, claimedInstanceId?: string) {
  const schema = SESSION_EVENT_SCHEMAS[eventType as keyof typeof SESSION_EVENT_SCHEMAS];
  if (!schema) return undefined;
  let normalizedPayload = payload;
  if (eventType === AiSessionEventType.MessageDelta && claimedInstanceId) {
    try {
      normalizedPayload = normalizeAiSessionMessageDeltaEvent(payload, claimedInstanceId);
    } catch {
      return undefined;
    }
  }
  if (eventType === AiSessionEventType.TimelineItemDelta && claimedInstanceId) {
    try {
      normalizedPayload = normalizeAiSessionTimelineItemDeltaEvent(payload, claimedInstanceId);
    } catch {
      return undefined;
    }
  }
  const parsed = safeParseResponse(schema, normalizedPayload);
  if (!parsed.success) return undefined;
  const data = parsed.data;
  return { instanceId: "meta" in data ? data.meta.instanceId : data.instanceId, payload: data };
}

function sessionEventDiagnostic(nodeId: string, eventType: string, instanceId: string, payload: unknown): SessionEventDiagnostic {
  const record = recordValue(payload) || {};
  const meta = recordValue(record.meta) || {};
  return {
    nodeId,
    instanceId,
    eventType,
    traceId: typeof meta.traceId === "string" ? meta.traceId : undefined,
    streamId: typeof meta.streamId === "string" ? meta.streamId : undefined,
    revision: typeof meta.revision === "number" ? meta.revision : undefined,
  };
}

function recordValue(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function firstString(...values: unknown[]) {
  return values.find((value): value is string => typeof value === "string");
}

function scopeKey(nodeId: string, instanceId: string) {
  return JSON.stringify([nodeId, instanceId]);
}

function splitScopeKey(key: string) {
  const parsed = JSON.parse(key) as unknown;
  return Array.isArray(parsed) && parsed.length === 2
    ? [String(parsed[0]), String(parsed[1])]
    : ["", ""];
}
