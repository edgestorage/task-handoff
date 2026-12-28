import { COMPACT_EVENT_ENVELOPE_VERSION, AiSessionMessageSubscriptionReadyEventType, AiSessionTransientSubscriptionSchema, EventKeepalivePingSchema, aiSessionTransientSubscriptionAccepts, eventTopic, projectEventEnvelope, type AiSessionTransientSubscription, type EventEnvelope, type EventScope } from "@task-handoff/protocol/events";
import { AiSessionEventTopic, AiSessionEventType, AiSessionMessageDeltaEventSchema, AiSessionPatchEventSchema, AiSessionRemovedEventSchema, AiSessionSnapshotEventSchema, AiSessionTimelineItemDeltaEventSchema, compactAiSessionMessageDeltaEvent, compactAiSessionTimelineItemDeltaEvent, projectAiSessionStreamEventForConsumer, type AiSessionConsumerProjectionContext, type AiSessionStreamEvent } from "@task-handoff/protocol/ai-sessions";
import { AiSessionConsumerHierarchyCapabilitiesSchema, type AiSessionConsumerHierarchyCapabilities } from "@task-handoff/protocol/ai-session-provider-capabilities";
import type { ControlPlanePermissionId } from "@task-handoff/protocol/control-plane-access";
import type { AppManagementEvent, AppManagementDelta } from "@task-handoff/protocol/control-plane";
import { OPERATION_APPROVAL_PERMISSION } from "@task-handoff/protocol/operation-approvals";
import { NotificationChangedEvent, NotificationExpiredEvent, NotificationPolicyChangedEvent } from "@task-handoff/protocol/node-notifications";
import { NotificationPreferencesChangedEvent, NotificationReadChangedEvent } from "@task-handoff/protocol/notification-center";

export type ControlPlaneEvent<T = unknown> = {
  v: 1;
  id: string;
  seq: number;
  type: string;
  topic: string;
  createdAt: string;
  payload: T;
  replay?: true;
  scope?: EventScope;
};

type EventSocket = {
  readyState: number;
  OPEN: number;
  bufferedAmount?: number;
  send: (value: string) => void;
  ping?: () => void;
  close?: (code?: number, reason?: string) => void;
  on: (event: "close" | "message", listener: (value?: unknown) => void) => void;
  topics?: Set<string>;
  instanceIds?: Set<string>;
  metricInstanceIds?: Set<string>;
  appManagementDeltas?: boolean;
  aiSessionTransient?: AiSessionTransientSubscription;
  subscriptionReceived?: boolean;
  authorization?: EventAuthorizationBinding;
  eventEnvelopeVersion?: 1 | typeof COMPACT_EVENT_ENVELOPE_VERSION;
  aiSessionHierarchy?: AiSessionConsumerHierarchyCapabilities;
};

export type EventAuthorizationBinding = {
  userId: string;
  /** Local administrator who created the current Cloud binding. */
  ownerUserId?: string;
  ownerAuthorizationRevision?: number;
  webSession?: true;
  authorizationRevision: number;
  permissionIds: ControlPlanePermissionId[];
  allowedNodeIds?: Set<string>;
  allowedInstanceIds?: Set<string>;
};

const MAX_EVENT_CLIENT_BUFFERED_BYTES = 16 * 1024 * 1024;
const EVENT_TRANSPORT_KEEPALIVE_INTERVAL_MS = 20_000;

export type ControlPlaneAiSessionTransientDemand = AiSessionTransientSubscription & { legacyAll: boolean };

export type ControlPlaneResourceMetricDemand = {
  all: boolean;
  instanceIds: string[];
};

function eventId() {
  return `evt_${Date.now().toString(36)}_${Math.random().toString(16).slice(2)}`;
}

export class ControlPlaneEventBus {
  private readonly clients = new Set<EventSocket>();
  private readonly listeners = new Map<(event: EventEnvelope, projection?: AiSessionConsumerProjectionContext) => void, { audienceUserId?: string; principalUserId?: string; authorizationRevision?: number }>();
  private readonly transientDemandListeners = new Set<(demand: ControlPlaneAiSessionTransientDemand) => void>();
  private readonly resourceMetricDemandListeners = new Set<(demand: ControlPlaneResourceMetricDemand) => void>();
  private readonly externalTransientDemands = new Map<symbol, AiSessionTransientSubscription | undefined>();
  private readonly externalResourceMetricDemands = new Map<symbol, string[] | undefined>();
  private seq = 0;
  private droppedUnscopedNodeEvents = 0;
  private lastUnscopedNodeEvent?: { type: string; topic: string; createdAt: string };

  connect(socket: EventSocket, options: { instanceIds?: string[]; expectsTransientSubscription?: boolean; expectsMetricSubscription?: boolean; authorization?: EventAuthorizationBinding } = {}) {
    socket.topics = new Set(["*"]);
    socket.instanceIds = options.instanceIds?.length ? new Set(options.instanceIds) : undefined;
    socket.metricInstanceIds = options.expectsMetricSubscription ? new Set() : undefined;
    socket.authorization = options.authorization;
    // Compatibility for v0.0.21: clients without the URL capability hint never
    // send a subscribe frame and therefore retain the prior full stream. A new
    // client declares that it will subscribe so opening its socket cannot cause
    // a temporary full-stream demand spike before the first frame arrives.
    // Restricted authorization scopes cannot produce a global legacy demand.
    // Their subscribe frame is converted to the authorized instance scope; an
    // unrestricted legacy connection keeps the prior full-stream semantics.
    socket.subscriptionReceived = options.expectsTransientSubscription !== true && !options.authorization?.allowedInstanceIds;
    this.clients.add(socket);
    this.publishDemand();
    const keepaliveTimer = socket.ping ? setInterval(() => {
      if (socket.readyState !== socket.OPEN) return;
      try {
        socket.ping?.();
      } catch {
        // The socket close/error path owns reconnect and client cleanup.
      }
    }, EVENT_TRANSPORT_KEEPALIVE_INTERVAL_MS) : undefined;
    keepaliveTimer?.unref?.();
    socket.on("close", () => {
      if (keepaliveTimer) clearInterval(keepaliveTimer);
      this.clients.delete(socket);
      this.publishDemand();
    });
    socket.on("message", (value) => {
      const message = parseClientMessage(value);
      if (message?.type === "ping") {
        socket.send(JSON.stringify({
          v: 1,
          type: "pong",
          sentAt: message.sentAt,
          receivedAt: new Date().toISOString(),
        }));
        return;
      }
      if (message?.type === "subscribe") {
        socket.topics = new Set(message.topics === undefined ? ["*"] : message.topics);
        socket.instanceIds = authorizedInstanceSubscription(socket, message.instanceIds);
        socket.metricInstanceIds = authorizedMetricInstanceSubscription(socket, message.metricInstanceIds);
        socket.aiSessionTransient = authorizedTransientSubscription(socket, message.aiSessionTransient);
        socket.eventEnvelopeVersion = message.eventEnvelopeVersion ?? 1;
        socket.aiSessionHierarchy = message.aiSessionHierarchy;
        socket.appManagementDeltas = message.appManagementDeltas;
        socket.subscriptionReceived = true;
        this.publishDemand();
      }
    });
  }

  publish<T>(type: string, payload: T, options: { scope?: EventScope; topic?: string; sourceEvent?: Pick<EventEnvelope, "id" | "createdAt" | "replay" | "messagePosition">; audienceUserId?: string; principalUserId?: string; aiSessionProjection?: AiSessionConsumerProjectionContext } = {}): ControlPlaneEvent<T> {
    if ((type === NotificationReadChangedEvent || type === NotificationPreferencesChangedEvent) && !options.principalUserId) throw new Error("Personal notification event requires a principal.");
    const event = this.createEvent(type, payload, options);
    if (type !== NotificationPreferencesChangedEvent && NODE_DERIVED_EVENT_TOPICS.has(event.topic) && !event.scope?.nodeId && !event.scope?.instanceId) {
      this.droppedUnscopedNodeEvents += 1;
      this.lastUnscopedNodeEvent = { type: event.type, topic: event.topic, createdAt: event.createdAt };
    }
    const topic = event.topic;
    let legacyFrame: { encoded: string; bytes: number } | undefined;
    let managementDelta: EventEnvelope | undefined;
    let compactFrame: { encoded: string; bytes: number } | undefined;
    for (const [listener, audience] of this.listeners) {
      if (options.audienceUserId && audience.audienceUserId !== options.audienceUserId) continue;
      if (options.principalUserId && audience.principalUserId !== options.principalUserId) continue;
      try {
        listener(event, options.aiSessionProjection);
      } catch {
        this.listeners.delete(listener);
      }
    }
    for (const client of this.clients) {
      if (options.principalUserId && client.authorization?.userId !== options.principalUserId) continue;
      const audienceMatches = !options.audienceUserId
        || client.authorization?.userId === options.audienceUserId
        || client.authorization?.ownerUserId === options.audienceUserId;
      if (client.readyState === client.OPEN && audienceMatches && authorizedEvent(client.authorization, event) && subscribed(client.topics, topic, type) && subscribedInstance(client.instanceIds, event.scope) && subscribedResourceMetrics(client, event) && subscribedAiSessionTransient(client, event)) {
        const projected = client.appManagementDeltas && event.type === "app.management"
          ? managementDelta ??= projectAppManagementEvent(event)
          : projectAuthorityEvent(event, client.aiSessionHierarchy, options.aiSessionProjection);
        const frame = projected === event
          ? client.eventEnvelopeVersion === COMPACT_EVENT_ENVELOPE_VERSION ? compactFrame ??= encodedCompactPublicEvent(event) : legacyFrame ??= encodedPublicEvent(event, 1)
          : encodedPublicEvent(projected, client.eventEnvelopeVersion);
        if ((client.bufferedAmount ?? 0) + frame.bytes > MAX_EVENT_CLIENT_BUFFERED_BYTES) {
          this.clients.delete(client);
          try { client.close?.(1013, "Event consumer is too slow."); } catch { /* Consumer cleanup is already complete. */ }
          this.publishDemand();
          continue;
        }
        try {
          client.send(frame.encoded);
        } catch {
          this.clients.delete(client);
          this.publishDemand();
        }
      }
    }
    return event;
  }

  authorizationDiagnostics() {
    return {
      droppedUnscopedNodeEvents: this.droppedUnscopedNodeEvents,
      ...(this.lastUnscopedNodeEvent ? { lastUnscopedNodeEvent: this.lastUnscopedNodeEvent } : {}),
    };
  }

  invalidateUserAuthorization(userId: string, authorizationRevision: number) {
    for (const client of this.clients) {
      const binding = client.authorization;
      if (!binding) continue;
      const isPrimaryUser = binding.userId === userId;
      if (!isPrimaryUser && binding.ownerUserId !== userId) continue;
      const boundRevision = isPrimaryUser ? binding.authorizationRevision : binding.ownerAuthorizationRevision;
      if (boundRevision === authorizationRevision) continue;
      this.clients.delete(client);
      try { client.close?.(4001, "Authorization changed. Reconnect for a current snapshot."); } catch { /* Connection is already invalidated. */ }
    }
    for (const [listener, audience] of this.listeners) {
      if (audience.audienceUserId === userId && audience.authorizationRevision !== authorizationRevision) this.listeners.delete(listener);
    }
    this.publishDemand();
  }

  /**
   * `audienceUserId` additionally receives events targeted to that local user,
   * while still receiving normal broadcast events. Without it a listener sees
   * the same public stream as before and never receives personal approvals.
   */
  on(listener: (event: EventEnvelope, projection?: AiSessionConsumerProjectionContext) => void, options: { audienceUserId?: string; principalUserId?: string; authorizationRevision?: number } = {}) {
    this.listeners.set(listener, options);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onAiSessionTransientDemand(listener: (demand: ControlPlaneAiSessionTransientDemand) => void) {
    this.transientDemandListeners.add(listener);
    listener(this.aiSessionTransientDemand());
    return () => this.transientDemandListeners.delete(listener);
  }

  onResourceMetricDemand(listener: (demand: ControlPlaneResourceMetricDemand) => void) {
    this.resourceMetricDemandListeners.add(listener);
    listener(this.resourceMetricDemand());
    return () => this.resourceMetricDemandListeners.delete(listener);
  }

  registerAiSessionTransientDemand(subscription?: AiSessionTransientSubscription) {
    const token = Symbol("ai-session-transient-demand");
    this.externalTransientDemands.set(token, subscription);
    this.publishTransientDemand();
    return () => {
      this.externalTransientDemands.delete(token);
      this.publishTransientDemand();
    };
  }

  /**
   * Registers demand from a consumer that receives events through a broker
   * rather than a directly connected browser socket. `undefined` retains the
   * legacy full stream; an explicit empty array means no resource metrics.
   */
  registerResourceMetricDemand(instanceIds?: string[]) {
    const token = Symbol("resource-metric-demand");
    this.externalResourceMetricDemands.set(token, instanceIds === undefined ? undefined : normalizedInstanceIds(instanceIds));
    this.publishResourceMetricDemand();
    return () => {
      this.externalResourceMetricDemands.delete(token);
      this.publishResourceMetricDemand();
    };
  }

  registerLegacyAiSessionTransientDemand(topics: Iterable<string>) {
    const selected = new Set(topics);
    const subscribesAllAiEvents = selected.has("*") || selected.has(AiSessionEventTopic);
    if (subscribesAllAiEvents) return this.registerAiSessionTransientDemand();
    const subscribesMessageDeltas = selected.has(AiSessionEventType.MessageDelta);
    const subscribesTimelineItems = selected.has(AiSessionEventType.TimelineItem) || selected.has(AiSessionEventType.TimelineItemDelta);
    if (!subscribesMessageDeltas && !subscribesTimelineItems) return () => undefined;
    return this.registerAiSessionTransientDemand({
      messageDeltas: { allInstances: subscribesMessageDeltas, instanceIds: [] },
      timelineAllSessions: subscribesTimelineItems,
      timelineSessions: [],
    });
  }

  aiSessionTransientDemand(): ControlPlaneAiSessionTransientDemand {
    let legacyAll = false;
    let allInstances = false;
    let timelineAllSessions = false;
    const instanceIds = new Set<string>();
    const timelineSessions = new Map<string, { instanceId: string; sessionId: string }>();
    const messageSubscriptionRequests = new Map<string, NonNullable<AiSessionTransientSubscription["messageSubscriptionRequests"]>[number]>();
    let replaySince: string | undefined;
    for (const client of this.clients) {
      if (!client.subscriptionReceived) continue;
      if (!subscribedToAiSessionTransient(client.topics)) continue;
      if (!client.aiSessionTransient) {
        legacyAll = true;
        continue;
      }
      allInstances ||= client.aiSessionTransient.messageDeltas.allInstances;
      timelineAllSessions ||= client.aiSessionTransient.timelineAllSessions;
      replaySince = earlierReplaySince(replaySince, client.aiSessionTransient.replaySince);
      for (const instanceId of client.aiSessionTransient.messageDeltas.instanceIds) instanceIds.add(instanceId);
      for (const entry of client.aiSessionTransient.timelineSessions) timelineSessions.set(JSON.stringify([entry.instanceId, entry.sessionId]), entry);
      for (const entry of client.aiSessionTransient.messageSubscriptionRequests ?? []) {
        if (!client.instanceIds || client.instanceIds.has(entry.instanceId)) messageSubscriptionRequests.set(JSON.stringify([entry.instanceId, entry.requestId]), entry);
      }
    }
    for (const subscription of this.externalTransientDemands.values()) {
      if (!subscription) {
        legacyAll = true;
        continue;
      }
      allInstances ||= subscription.messageDeltas.allInstances;
      timelineAllSessions ||= subscription.timelineAllSessions;
      replaySince = earlierReplaySince(replaySince, subscription.replaySince);
      for (const instanceId of subscription.messageDeltas.instanceIds) instanceIds.add(instanceId);
      for (const entry of subscription.timelineSessions) timelineSessions.set(JSON.stringify([entry.instanceId, entry.sessionId]), entry);
      for (const entry of subscription.messageSubscriptionRequests ?? []) messageSubscriptionRequests.set(JSON.stringify([entry.instanceId, entry.requestId]), entry);
    }
    return {
      legacyAll,
      ...(replaySince ? { replaySince } : {}),
      ...(messageSubscriptionRequests.size ? { messageSubscriptionRequests: [...messageSubscriptionRequests.values()].slice(0, 1_000) } : {}),
      messageDeltas: { allInstances: legacyAll || allInstances, instanceIds: [...instanceIds] },
      timelineAllSessions: legacyAll || timelineAllSessions,
      timelineSessions: [...timelineSessions.values()],
    };
  }

  resourceMetricDemand(): ControlPlaneResourceMetricDemand {
    let all = false;
    const instanceIds = new Set<string>();
    for (const client of this.clients) {
      if (!subscribed(client.topics, "instances", "instance.metrics.snapshot")) continue;
      if (client.metricInstanceIds === undefined) {
        all = true;
        continue;
      }
      for (const instanceId of client.metricInstanceIds) instanceIds.add(instanceId);
    }
    for (const demand of this.externalResourceMetricDemands.values()) {
      if (demand === undefined) {
        all = true;
        continue;
      }
      for (const instanceId of demand) instanceIds.add(instanceId);
    }
    return { all, instanceIds: [...instanceIds] };
  }

  send<T>(socket: { send: (value: string) => void }, type: string, payload: T, options: { scope?: EventScope; topic?: string } = {}) {
    const event = this.createEvent(type, payload, options);
    socket.send(JSON.stringify(event));
    return event;
  }

  private createEvent<T>(type: string, payload: T, options: { scope?: EventScope; topic?: string; sourceEvent?: Pick<EventEnvelope, "id" | "createdAt" | "replay" | "messagePosition"> } = {}): EventEnvelope<T> {
    return {
      v: 1,
      id: options.sourceEvent?.id || eventId(),
      seq: ++this.seq,
      type,
      topic: options.topic || eventTopic(type),
      createdAt: options.sourceEvent?.createdAt || new Date().toISOString(),
      payload,
      ...(options.sourceEvent?.replay ? { replay: true } : {}),
      ...(options.sourceEvent?.messagePosition ? { messagePosition: options.sourceEvent.messagePosition } : {}),
      scope: normalizedEventScope(options.scope, payload),
    };
  }

  private publishTransientDemand() {
    const demand = this.aiSessionTransientDemand();
    for (const listener of this.transientDemandListeners) {
      try {
        listener(demand);
      } catch {
        // One transport failure must not prevent other nodes from receiving the aggregate demand.
      }
    }
  }

  private publishResourceMetricDemand() {
    const demand = this.resourceMetricDemand();
    for (const listener of this.resourceMetricDemandListeners) {
      try {
        listener(demand);
      } catch {
        // One transport failure must not prevent other nodes from receiving the aggregate demand.
      }
    }
  }

  private publishDemand() {
    this.publishTransientDemand();
    this.publishResourceMetricDemand();
  }
}

function normalizedInstanceIds(values: string[]) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function earlierReplaySince(current: string | undefined, candidate: string | undefined) {
  if (!candidate) return current;
  return !current || candidate < current ? candidate : current;
}

function subscribed(topics: Set<string> | undefined, topic: string, type: string) {
  return !topics || topics.has("*") || topics.has(topic) || topics.has(type);
}

function subscribedToAiSessionTransient(topics: Set<string> | undefined) {
  return subscribed(topics, AiSessionEventTopic, AiSessionEventType.MessageDelta)
    || subscribed(topics, AiSessionEventTopic, AiSessionEventType.TimelineItem)
    || subscribed(topics, AiSessionEventTopic, AiSessionEventType.TimelineItemDelta);
}

function subscribedInstance(instanceIds: Set<string> | undefined, scope: EventScope | undefined) {
  return !instanceIds || !scope?.instanceId || instanceIds.has(scope.instanceId);
}

function subscribedResourceMetrics(client: EventSocket, event: EventEnvelope) {
  // Compatibility for v0.0.23: legacy subscribers did not send this field and
  // continue to receive the full metrics stream.
  return acceptsResourceMetricInstance(client.metricInstanceIds, event);
}

/**
 * Resource metrics ride the `instances` topic even though they are telemetry,
 * so a subscriber that wants them scoped cannot filter by topic. Absence of a
 * scope keeps the legacy full stream; an explicit scope — including an empty
 * one — narrows it to the listed instances. Every other event is unaffected.
 */
export function acceptsResourceMetricInstance(metricInstanceIds: ReadonlySet<string> | undefined, event: EventEnvelope) {
  if (event.type !== "instance.metrics.snapshot") return true;
  if (!metricInstanceIds) return true;
  return Boolean(event.scope?.instanceId && metricInstanceIds.has(event.scope.instanceId));
}

function subscribedAiSessionTransient(client: EventSocket, event: EventEnvelope) {
  if (event.type !== AiSessionEventType.MessageDelta && event.type !== AiSessionEventType.TimelineItem && event.type !== AiSessionEventType.TimelineItemDelta && event.type !== AiSessionMessageSubscriptionReadyEventType) return true;
  if (!client.subscriptionReceived) return false;
  return aiSessionTransientSubscriptionAccepts(client.aiSessionTransient, event);
}

const NODE_DERIVED_EVENT_TOPICS = new Set([
  "nodes",
  "node.state",
  "node.runtime",
  "instances",
  "app.sessions",
  "ai.sessions",
  "agent.subscriptions",
  "apps",
  "agents",
  "browser",
]);

export function authorizedEvent(authorization: (Pick<EventAuthorizationBinding, "permissionIds" | "allowedNodeIds"> & {
  allowedInstanceIds?: Pick<ReadonlySet<string>, "has">;
}) | undefined, event: EventEnvelope) {
  if (event.type === NotificationPreferencesChangedEvent) return authorization?.permissionIds.includes("ai-sessions:read") === true;
  if ((event.type === NotificationChangedEvent || event.type === NotificationExpiredEvent || event.type === NotificationReadChangedEvent)
    && (!event.scope?.instanceId || !authorization?.permissionIds.includes("ai-sessions:read"))) return false;
  if (event.type === NotificationPolicyChangedEvent && (!event.scope?.nodeId || !authorization?.permissionIds.includes("secrets:manage"))) return false;
  if (event.type === "thctl.instance-connections.changed"
    && (!event.scope?.instanceId || !authorization?.permissionIds.includes("instances:interactive"))) return false;
  if (event.type === "operation-approval.changed") {
    return authorization?.permissionIds.includes(OPERATION_APPROVAL_PERMISSION) === true;
  }
  if (event.type === "cloud-node-relay.changed") {
    return authorization?.permissionIds.includes("settings:manage") === true;
  }
  if (event.type === "device-trust.changed" || event.type === "node.control-plane-trust.changed" || event.type === "node.cloud-relay.bound") {
    return authorization?.permissionIds.includes("settings:manage") === true;
  }
  if (event.type === "desktop-turn.updated") return authorization?.permissionIds.includes("settings:manage") === true;
  if (event.type === "desktop-connection-options.changed" && authorization) return authorization.permissionIds.includes("instances:interactive");
  if (event.type.startsWith("agent-subscription.") && authorization) {
    return authorization.permissionIds.includes("instances:read") || authorization.permissionIds.includes("ai-sessions:read");
  }
  if (!authorization) return true;
  if (event.topic === "update-center") {
    const instanceId = event.scope?.instanceId;
    if (!authorization.permissionIds.includes(instanceId ? "instances:read" : "nodes:read")) return false;
    if (instanceId && authorization.allowedInstanceIds) return authorization.allowedInstanceIds.has(instanceId);
  }
  if (event.type.startsWith("node.update.") && !authorization.permissionIds.includes("nodes:read")) return false;
  if (event.topic === "triggers" && !event.scope?.nodeId && !event.scope?.instanceId) {
    return authorization.permissionIds.includes("triggers:manage");
  }
  if (event.scope?.nodeId && authorization.allowedNodeIds && !authorization.allowedNodeIds.has(event.scope.nodeId)) return false;
  const scopedInstanceIds = [
    event.scope?.instanceId,
    ...(Array.isArray(event.scope?.instanceIds) ? event.scope.instanceIds : []),
  ].filter((value): value is string => typeof value === "string" && Boolean(value));
  if (scopedInstanceIds.length && authorization.allowedInstanceIds
    && scopedInstanceIds.some((instanceId) => !authorization.allowedInstanceIds!.has(instanceId))) return false;
  if (event.scope?.nodeId || scopedInstanceIds.length) return true;
  if (!authorization.allowedNodeIds && !authorization.allowedInstanceIds) return true;
  return !NODE_DERIVED_EVENT_TOPICS.has(event.topic);
}

function authorizedInstanceSubscription(client: EventSocket, requested: string[] | undefined) {
  const allowed = client.authorization?.allowedInstanceIds;
  if (!allowed) return requested?.length ? new Set(requested) : undefined;
  const selected = requested?.length ? requested.filter((id) => allowed.has(id)) : [...allowed];
  return new Set(selected);
}

function authorizedMetricInstanceSubscription(client: EventSocket, requested: string[] | undefined) {
  if (requested === undefined) return undefined;
  const allowed = client.authorization?.allowedInstanceIds;
  return new Set(allowed ? requested.filter((id) => allowed.has(id)) : requested);
}

function authorizedTransientSubscription(client: EventSocket, subscription: AiSessionTransientSubscription | undefined) {
  const allowed = client.authorization?.allowedInstanceIds;
  if (!allowed) return subscription;
  if (!subscription) {
    return {
      messageDeltas: { allInstances: false, instanceIds: [...allowed] },
      timelineAllSessions: false,
      timelineSessions: [],
    };
  }
  return {
    ...subscription,
    messageDeltas: {
      allInstances: false,
      instanceIds: subscription.messageDeltas.allInstances
        ? [...allowed]
        : subscription.messageDeltas.instanceIds.filter((id) => allowed.has(id)),
    },
    timelineAllSessions: false,
    timelineSessions: subscription.timelineSessions.filter((entry) => allowed.has(entry.instanceId)),
    ...(subscription.messageSubscriptionRequests ? { messageSubscriptionRequests: subscription.messageSubscriptionRequests.filter((entry) => allowed.has(entry.instanceId)) } : {}),
  };
}

function normalizedEventScope<T>(scope: EventScope | undefined, payload: T): EventScope | undefined {
  if (scope?.nodeId || scope?.instanceId) return scope;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return scope;
  const record = payload as Record<string, unknown>;
  const meta = record.meta && typeof record.meta === "object" && !Array.isArray(record.meta)
    ? record.meta as Record<string, unknown>
    : {};
  const nodeValue = record.nodeId ?? meta.nodeId;
  const instanceValue = record.instanceId ?? meta.instanceId;
  const nodeId = typeof nodeValue === "string" && nodeValue.trim() ? nodeValue.trim() : undefined;
  const instanceId = typeof instanceValue === "string" && instanceValue.trim() ? instanceValue.trim() : undefined;
  return nodeId || instanceId ? { ...(nodeId ? { nodeId } : {}), ...(instanceId ? { instanceId } : {}) } : scope;
}

export function projectAppManagementEvent(event: EventEnvelope): EventEnvelope {
  if (event.type !== "app.management") return event;
  const payload = event.payload as AppManagementEvent;
  if (!Array.isArray(payload?.snapshot?.recentJobs)) return event;
  const { snapshot, ...notice } = payload;
  const { recentJobs, ...current } = snapshot;
  if (recentJobs.some((job) => typeof job?.id !== "string")) return event;
  const delta: AppManagementDelta = { ...notice, current: { ...current, recentJobIds: recentJobs.map((job) => job.id) } };
  return { ...event, payload: delta };
}

function parseClientMessage(value: unknown): { type?: string; sentAt?: string; topics?: string[]; instanceIds?: string[]; metricInstanceIds?: string[]; appManagementDeltas?: boolean; aiSessionTransient?: AiSessionTransientSubscription; aiSessionHierarchy?: AiSessionConsumerHierarchyCapabilities; eventEnvelopeVersion?: 1 | typeof COMPACT_EVENT_ENVELOPE_VERSION } | undefined {
  try {
    const parsed = JSON.parse(String(value || "{}"));
    if (!parsed || typeof parsed !== "object") return undefined;
    const keepalive = EventKeepalivePingSchema.safeParse(parsed);
    if (keepalive.success) return keepalive.data;
    const message = parsed as { type?: string; topics?: unknown; instanceIds?: unknown; metricInstanceIds?: unknown; appManagementDeltas?: unknown; aiSessionTransient?: unknown; aiSessionHierarchy?: unknown; eventEnvelopeVersion?: unknown };
    if (message.metricInstanceIds !== undefined && !Array.isArray(message.metricInstanceIds)) return undefined;
    const transient = message.aiSessionTransient === undefined ? undefined : AiSessionTransientSubscriptionSchema.safeParse(message.aiSessionTransient);
    if (transient && !transient.success) return undefined;
    return {
      type: message.type,
      appManagementDeltas: message.appManagementDeltas === true,
      topics: Array.isArray(message.topics) ? message.topics.map(String).filter(Boolean) : undefined,
      instanceIds: Array.isArray(message.instanceIds) ? message.instanceIds.map(String).map((id) => id.trim()).filter(Boolean) : undefined,
      metricInstanceIds: Array.isArray(message.metricInstanceIds) ? message.metricInstanceIds.map(String).map((id) => id.trim()).filter(Boolean) : undefined,
      ...(transient?.success ? { aiSessionTransient: transient.data } : {}),
      aiSessionHierarchy: AiSessionConsumerHierarchyCapabilitiesSchema.parse(message.aiSessionHierarchy),
      ...(message.eventEnvelopeVersion === COMPACT_EVENT_ENVELOPE_VERSION ? { eventEnvelopeVersion: COMPACT_EVENT_ENVELOPE_VERSION } : {}),
    };
  } catch {
    return undefined;
  }
}

export function projectAuthorityEvent(
  event: EventEnvelope,
  hierarchy: AiSessionConsumerHierarchyCapabilities | undefined,
  projection?: AiSessionConsumerProjectionContext,
): EventEnvelope {
  if (event.type !== AiSessionEventType.Snapshot && event.type !== AiSessionEventType.Patch && event.type !== AiSessionEventType.Removed) return event;
  const schema = event.type === AiSessionEventType.Snapshot ? AiSessionSnapshotEventSchema
    : event.type === AiSessionEventType.Patch ? AiSessionPatchEventSchema
      : AiSessionRemovedEventSchema;
  const payload = schema.safeParse(event.payload);
  if (!payload.success) return event;
  const projected = projectAiSessionStreamEventForConsumer(
    { type: event.type, payload: payload.data } as AiSessionStreamEvent,
    hierarchy,
    projection,
  );
  return projected.type === event.type && projected.payload === event.payload
    ? event
    : { ...event, type: projected.type, payload: projected.payload };
}

function encodedPublicEvent(event: EventEnvelope, version: 1 | typeof COMPACT_EVENT_ENVELOPE_VERSION | undefined) {
  const projected = version === COMPACT_EVENT_ENVELOPE_VERSION ? projectCompactPublicEvent(event) : event;
  const encoded = JSON.stringify(projected);
  return { encoded, bytes: Buffer.byteLength(encoded, "utf8") };
}

export function projectCompactPublicEvent(event: EventEnvelope) {
  const delta = event.type === AiSessionEventType.MessageDelta
    ? AiSessionMessageDeltaEventSchema.safeParse(event.payload)
    : undefined;
  const timelineDelta = event.type === AiSessionEventType.TimelineItemDelta
    ? AiSessionTimelineItemDeltaEventSchema.safeParse(event.payload)
    : undefined;
  return projectEventEnvelope(event, COMPACT_EVENT_ENVELOPE_VERSION, {
    publicScope: true,
    ...(delta?.success ? { payload: compactAiSessionMessageDeltaEvent(delta.data) } : {}),
    ...(timelineDelta?.success ? { payload: compactAiSessionTimelineItemDeltaEvent(timelineDelta.data) } : {}),
  });
}

function encodedCompactPublicEvent(event: EventEnvelope) {
  const projected = projectCompactPublicEvent(event);
  const encoded = JSON.stringify(projected);
  return { encoded, bytes: Buffer.byteLength(encoded, "utf8") };
}
