import WebSocket from "ws";
import {
  AppManagementEventSchema,
  InstanceAppInventoryEventType,
  InstanceAppInventorySnapshotSchema,
  InstanceLifecycleEventType,
  InstanceLifecycleSnapshotSchema,
  ImagePullTerminalEventType,
  ImagePullTerminalFinishedSchema,
  ImagePullTerminalOutputSchema,
  GitProvisioningTerminalEventType,
  GitProvisioningTerminalFinishedSchema,
  GitProvisioningTerminalOutputSchema,
  InstanceResourceMetricsEventType,
  controlledInstanceAcceptsTraffic,
  instanceAppInventorySignalKey,
  instanceLifecycleHeartbeat,
  instanceLifecycleSignalKey,
  type AppManagementJob,
  type GitProvisioningTerminalFinished,
  type GitProvisioningTerminalOutput,
  type ImagePullTerminalFinished,
  type ImagePullTerminalOutput,
  type ControlledInstance,
  type ControlledInstanceHeartbeat,
} from "@task-handoff/protocol/control-plane";
import {
  AI_SESSION_BUILTIN_PROVIDERS,
  AiSessionEventTopic,
  AiSessionEventType,
  AiSessionPatchEventSchema,
  AiSessionRemovedEventSchema,
  AiSessionSnapshotEventSchema,
  AiSessionMessageDeltaEventSchema,
  AiSessionTimelineItemDeltaEventSchema,
  applyAiSessionStreamEvent,
  compactAiSessionMessageDeltaEvent,
  compactAiSessionTimelineItemDeltaEvent,
  normalizeAiSessionMessageDeltaEvent,
  normalizeAiSessionTimelineItemDeltaEvent,
  projectAiSessionStreamEventForConsumer,
  type AiSessionSummary,
  type AiSessionConsumerProjectionContext,
  type AiSessionStreamEvent,
  type AiSessionsSnapshot,
  type AiSessionsState,
} from "@task-handoff/protocol/ai-sessions";
import { AiSessionConsumerHierarchyCapabilitiesSchema, type AiSessionConsumerHierarchyCapabilities } from "@task-handoff/protocol/ai-session-provider-capabilities";
import { AgentSubscriptionEventTopic } from "@task-handoff/protocol/agent-subscription";
import {
  AppSessionEventTopic,
  AppSessionEventType,
  AppSessionPatchEventSchema,
  AppSessionRemovedEventSchema,
  AppSessionSnapshotEventSchema,
  applyAppSessionStreamEvent,
  type AppSessionStreamEvent,
  type AppSessionsState,
} from "@task-handoff/protocol/app-sessions";
import { COMPACT_EVENT_ENVELOPE_VERSION, AiSessionTransientSubscriptionSchema, SessionStreamsHelloEventType, SessionStreamsHelloSchema, aiSessionTransientSubscriptionAccepts, eventTopic, normalizeEventEnvelope, projectEventEnvelope, type AiSessionTransientSubscription, type EventEnvelope, type SessionStreamsHello } from "@task-handoff/protocol/events";
import { safeParseResponse } from "@task-handoff/protocol/response-validation";
import { EventConnectionRetryTimer, eventConnectionSafetyIntervalMs } from "@task-handoff/runtime-shared/events/connection-retry";

type NodeAgentInstanceEventState = {
  listInstances(): ControlledInstance[];
};

type AppManagementObserver = {
  accepts: (instance: ControlledInstance) => boolean;
  prepareThctl?: (instance: ControlledInstance) => void;
  changed: (instanceId: string, job?: AppManagementJob) => void;
};

type AiSessionChangeObserver = (instanceId: string, previous: AiSessionSummary, current: AiSessionSummary) => void;

type AiSessionRemovalObserver = {
  removed(instanceId: string, sessionIds: readonly string[]): void;
  snapshot?(instanceId: string, sessionIds: readonly string[]): void;
};

export type AiSessionProjectionReader = {
  aiSessionSnapshot(instanceId: string): AiSessionsSnapshot | undefined;
  aiSessionSummary(instanceId: string, sessionId: string): AiSessionSummary | undefined;
};

export function gateHeartbeatAiSessions(
  heartbeat: ControlledInstanceHeartbeat,
  projection: Pick<AiSessionsState, "streamId" | "revision"> | undefined,
) {
  const { aiSessionsStreamId, aiSessionsRevision, ...report } = heartbeat;
  if (!projection || aiSessionsStreamId === undefined || aiSessionsRevision === undefined) return report;
  if (projection.streamId !== aiSessionsStreamId || aiSessionsRevision >= projection.revision) return report;
  const { aiSessions: _staleAiSessions, ...current } = report;
  return current;
}

type InternalInstanceEventDemand = {
  wants(instance: ControlledInstance): boolean;
};

type ForwardedInstanceEvent = EventEnvelope & {
  replay?: boolean;
  scope?: {
    instanceId?: string;
    [key: string]: unknown;
  };
};

type Logger = {
  info?: (data: Record<string, unknown>, message?: string) => void;
  warn?: (data: Record<string, unknown>, message?: string) => void;
};

type EventOutputDiagnostic = {
  outputId: string;
  kind: "events-websocket" | "reverse-tunnel" | "legacy";
};

function splitTerminalReplay(data: string, maxLength = 60_000) {
  const chunks: string[] = [];
  for (let offset = 0; offset < data.length; offset += maxLength) chunks.push(data.slice(offset, offset + maxLength));
  return chunks;
}

function parseMetricInstanceScope(value: unknown): { success: true; data: Set<string> | undefined } | { success: false } {
  if (value === undefined) return { success: true, data: undefined };
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) return { success: false };
  return { success: true, data: new Set(value.map((entry) => entry.trim()).filter(Boolean)) };
}

function bufferedByteCount(value: unknown) {
  const bytes = Number(value);
  return Number.isFinite(bytes) ? Math.max(0, Math.floor(bytes)) : 0;
}

const MAX_EVENT_OUTPUT_BUFFERED_BYTES = 16 * 1024 * 1024;
const AI_SESSION_AUTHORITY_BACKPRESSURE_BYTES = 256 * 1024;
const AI_SESSION_AUTHORITY_MAX_EVENT_BYTES = 4 * 1024 * 1024;
const AI_SESSION_AUTHORITY_FLUSH_RETRY_MS = 25;
const EVENT_TRANSPORT_RECOVERY_NOTICE_MS = 5 * 60 * 1000;
/**
 * A controlled instance reports every 10 seconds, but the directory only needs a
 * fresh liveness clock well inside its 30-second offline threshold. Forwarding
 * every report to a remote Control Plane doubles an always-on stream for no
 * observable state change.
 */
const DEFAULT_LIFECYCLE_HEARTBEAT_INTERVAL_MS = 20_000;

type EventTransportCongestionIncident = {
  congestedSince: string;
  lastCongestedAt: string;
  recoveredAt?: string;
  peakBufferedBytes: number;
  coalescedEvents: number;
  oversizedEvents: number;
  peakEventBytes: number;
};

export class NodeAgentInstanceEventForwarder {
  private readonly sockets = new Map<string, WebSocket>();
  private readonly sentInstanceSubscriptions = new WeakMap<WebSocket, string>();
  private readonly socketUrls = new Map<string, string>();
  private readonly retries = new Map<string, { timer: EventConnectionRetryTimer; url?: string }>();
  private readonly outputs = new Set<WebSocket>();
  private readonly outputSubscriptions = new Map<WebSocket, AiSessionTransientSubscription | undefined>();
  private readonly outputMetricInstanceIds = new Map<WebSocket, Set<string> | undefined>();
  private readonly outputEnvelopeVersions = new Map<WebSocket, 1 | typeof COMPACT_EVENT_ENVELOPE_VERSION>();
  private readonly outputHierarchy = new Map<WebSocket, AiSessionConsumerHierarchyCapabilities>();
  private readonly outputDiagnostics = new Map<WebSocket, EventOutputDiagnostic>();
  private readonly aiSessionProjectionByInstance = new Map<string, AiSessionsState>();
  private readonly appSessionProjectionByInstance = new Map<string, AppSessionsState>();
  private readonly sessionStreamsHelloByInstance = new Map<string, SessionStreamsHello>();
  private readonly sessionAuthorityReplayedOutputs = new Set<WebSocket>();
  private readonly pendingAiSessionAuthorityByOutput = new Map<WebSocket, Map<string, ForwardedInstanceEvent>>();
  private readonly pendingAiSessionAuthorityFlush = new Map<WebSocket, ReturnType<typeof setTimeout>>();
  private eventTransportCongestion?: EventTransportCongestionIncident;
  private readonly imagePullTerminalByInstance = new Map<string, { output: ImagePullTerminalOutput; tail: string; finished?: ImagePullTerminalFinished }>();
  private readonly gitProvisioningTerminalByInstance = new Map<string, { output: GitProvisioningTerminalOutput; tail: string; finished?: GitProvisioningTerminalFinished }>();
  // Fingerprint of the last lifecycle payload published per instance. The node agent
  // republishes every observation, and an observation that only moves the timestamps
  // must not repeat the provisioning/workspace/runtime payload consumers already hold.
  private readonly lifecycleSignalKeyByInstance = new Map<string, string>();
  private readonly appInventorySignalKeyByInstance = new Map<string, string>();
  private readonly lifecycleHeartbeatPublishedAt = new Map<string, number>();
  private readonly state: NodeAgentInstanceEventState;
  private readonly token?: string;
  private readonly logger?: Logger;
  private readonly safetyIntervalMs: number;
  private readonly lifecycleHeartbeatIntervalMs: number;
  private readonly now: () => number;
  private readonly lastAiSessionEventByInstance = new Map<string, { streamId?: string; revision?: number }>();
  private readonly lastAppSessionEventByInstance = new Map<string, { streamId?: string; revision?: number }>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private stopped = false;
  private reconnectAttempts = 0;
  private safetyReconciliations = 0;
  private localSequence = 0;
  private outputSequence = 0;
  private readonly createSocket: (url: string, options: { headers?: { authorization: string } }) => WebSocket;
  private readonly setIntervalFn: typeof setInterval;
  private readonly clearIntervalFn: typeof clearInterval;
  private readonly setTimeoutFn: typeof setTimeout;
  private readonly clearTimeoutFn: typeof clearTimeout;
  private readonly appManagement?: AppManagementObserver;
  private readonly aiSessionRemoval?: AiSessionRemovalObserver;
  private readonly aiSessionChanged?: AiSessionChangeObserver;
  private readonly instanceEventDemand?: InternalInstanceEventDemand;

  constructor(state: NodeAgentInstanceEventState, token?: string, options: {
    logger?: Logger; safetyIntervalMs?: number; lifecycleHeartbeatIntervalMs?: number; now?: () => number;
    createSocket?: NodeAgentInstanceEventForwarder["createSocket"]; setIntervalFn?: typeof setInterval; clearIntervalFn?: typeof clearInterval;
    setTimeoutFn?: typeof setTimeout; clearTimeoutFn?: typeof clearTimeout; appManagement?: AppManagementObserver;
    aiSessionRemoval?: AiSessionRemovalObserver; aiSessionChanged?: AiSessionChangeObserver; instanceEventDemand?: InternalInstanceEventDemand;
  } = {}) {
    this.state = state;
    this.token = token;
    this.logger = options.logger;
    this.safetyIntervalMs = eventConnectionSafetyIntervalMs(options.safetyIntervalMs);
    this.lifecycleHeartbeatIntervalMs = options.lifecycleHeartbeatIntervalMs !== undefined && Number.isFinite(options.lifecycleHeartbeatIntervalMs) && options.lifecycleHeartbeatIntervalMs >= 0
      ? options.lifecycleHeartbeatIntervalMs
      : DEFAULT_LIFECYCLE_HEARTBEAT_INTERVAL_MS;
    this.now = options.now || Date.now;
    this.createSocket = options.createSocket || ((url, socketOptions) => new WebSocket(url, socketOptions));
    this.setIntervalFn = options.setIntervalFn || setInterval;
    this.clearIntervalFn = options.clearIntervalFn || clearInterval;
    this.setTimeoutFn = options.setTimeoutFn || setTimeout;
    this.clearTimeoutFn = options.clearTimeoutFn || clearTimeout;
    this.appManagement = options.appManagement;
    this.aiSessionRemoval = options.aiSessionRemoval;
    this.aiSessionChanged = options.aiSessionChanged;
    this.instanceEventDemand = options.instanceEventDemand;
  }

  start() {
    if (this.timer) return;
    this.stopped = false;
    this.sync();
    this.timer = this.setIntervalFn(() => {
      this.safetyReconciliations += 1;
      this.sync();
    }, this.safetyIntervalMs);
  }

  stop() {
    this.stopped = true;
    if (this.timer) {
      this.clearIntervalFn(this.timer);
      this.timer = undefined;
    }
    for (const socket of this.sockets.values()) {
      socket.close();
    }
    this.sockets.clear();
    this.socketUrls.clear();
    for (const retry of this.retries.values()) retry.timer.cancel();
    this.retries.clear();
    this.outputs.clear();
    this.outputSubscriptions.clear();
    this.outputMetricInstanceIds.clear();
    this.outputEnvelopeVersions.clear();
    this.outputHierarchy.clear();
    this.outputDiagnostics.clear();
    for (const timeout of this.pendingAiSessionAuthorityFlush.values()) this.clearTimeoutFn(timeout);
    this.pendingAiSessionAuthorityFlush.clear();
    this.pendingAiSessionAuthorityByOutput.clear();
    this.aiSessionProjectionByInstance.clear();
    this.appSessionProjectionByInstance.clear();
    this.sessionStreamsHelloByInstance.clear();
    this.sessionAuthorityReplayedOutputs.clear();
    this.lifecycleSignalKeyByInstance.clear();
    this.appInventorySignalKeyByInstance.clear();
    this.lifecycleHeartbeatPublishedAt.clear();
  }

  addOutput(socket: WebSocket, options: { expectsTransientSubscription?: boolean; legacyFallbackMs?: number } = {}) {
    this.outputs.add(socket);
    this.outputDiagnostics.set(socket, {
      outputId: `event_output_${++this.outputSequence}`,
      kind: options.expectsTransientSubscription
        ? "events-websocket"
        : options.legacyFallbackMs !== undefined
          ? "reverse-tunnel"
          : "legacy",
    });
    // Compatibility for v0.0.21: no subscription update means the older control-plane expects the full stream.
    this.outputSubscriptions.set(socket, options.expectsTransientSubscription ? AiSessionTransientSubscriptionSchema.parse({}) : undefined);
    this.outputMetricInstanceIds.set(socket, undefined);
    this.outputEnvelopeVersions.set(socket, 1);
    // Compatibility for v0.0.28: an unnegotiated control-plane consumes a flat Session stream.
    this.outputHierarchy.set(socket, AiSessionConsumerHierarchyCapabilitiesSchema.parse(undefined));
    let legacyFallback: ReturnType<typeof setTimeout> | undefined;
    if (!options.expectsTransientSubscription && options.legacyFallbackMs !== undefined) {
      legacyFallback = this.setTimeoutFn(() => {
        legacyFallback = undefined;
        if (this.outputs.has(socket) && this.outputSubscriptions.get(socket) === undefined) {
          this.replaySessionAuthority(socket);
          this.syncNow();
        }
      }, options.legacyFallbackMs);
    }
    let removed = false;
    const remove = () => {
      if (removed) return;
      removed = true;
      this.outputs.delete(socket);
      this.outputSubscriptions.delete(socket);
      this.outputMetricInstanceIds.delete(socket);
      this.outputEnvelopeVersions.delete(socket);
      this.outputHierarchy.delete(socket);
      this.outputDiagnostics.delete(socket);
      this.sessionAuthorityReplayedOutputs.delete(socket);
      const pendingFlush = this.pendingAiSessionAuthorityFlush.get(socket);
      if (pendingFlush) this.clearTimeoutFn(pendingFlush);
      this.pendingAiSessionAuthorityFlush.delete(socket);
      this.pendingAiSessionAuthorityByOutput.delete(socket);
      this.refreshEventTransportRecovery();
      if (legacyFallback) clearTimeout(legacyFallback);
      if (!this.stopped) this.syncNow();
    };
    socket.on("close", remove);
    socket.on("error", remove);
    for (const instance of this.state.listInstances()) {
      const snapshot = tryInstanceLifecycleSnapshot(instance);
      if (!snapshot) {
        this.logger?.warn?.({ instanceId: instance.id }, "instance.lifecycle.snapshot.invalid");
        continue;
      }
      this.sendForwarded(socket, this.createEvent(
        InstanceLifecycleEventType.Snapshot,
        snapshot,
        { instanceId: instance.id },
      ));
    }
    for (const [instanceId, terminal] of this.imagePullTerminalByInstance) {
      const chunks = splitTerminalReplay(terminal.tail);
      chunks.forEach((data, index) => this.sendForwarded(socket, this.createEvent(
        ImagePullTerminalEventType.Output,
        { ...terminal.output, sequence: terminal.output.sequence + index, data, ...(index === 0 ? { replay: true } : {}) },
        { instanceId },
      )));
      if (terminal.finished) {
        this.sendForwarded(socket, this.createEvent(ImagePullTerminalEventType.Finished, terminal.finished, { instanceId }));
      }
    }
    for (const [instanceId, terminal] of this.gitProvisioningTerminalByInstance) {
      const chunks = splitTerminalReplay(terminal.tail);
      chunks.forEach((data, index) => this.sendForwarded(socket, this.createEvent(
        GitProvisioningTerminalEventType.Output,
        { ...terminal.output, sequence: terminal.output.sequence + index, data, ...(index === 0 ? { replay: true } : {}) },
        { instanceId },
      )));
      if (terminal.finished) {
        this.sendForwarded(socket, this.createEvent(GitProvisioningTerminalEventType.Finished, terminal.finished, { instanceId }));
      }
    }
    if (options.expectsTransientSubscription || options.legacyFallbackMs === undefined) {
      this.replaySessionAuthority(socket);
      this.syncNow();
    }
    return remove;
  }

  setOutputSubscription(socket: WebSocket, input: unknown, eventEnvelopeVersion?: unknown, aiSessionHierarchy?: unknown, metricInstanceIds?: unknown) {
    if (!this.outputs.has(socket)) return false;
    const parsed = AiSessionTransientSubscriptionSchema.safeParse(input);
    const parsedHierarchy = AiSessionConsumerHierarchyCapabilitiesSchema.safeParse(aiSessionHierarchy);
    const parsedMetricInstanceIds = parseMetricInstanceScope(metricInstanceIds);
    if (!parsed.success || !parsedHierarchy.success || !parsedMetricInstanceIds.success) return false;
    this.outputSubscriptions.set(socket, parsed.data);
    this.outputEnvelopeVersions.set(socket, eventEnvelopeVersion === COMPACT_EVENT_ENVELOPE_VERSION ? COMPACT_EVENT_ENVELOPE_VERSION : 1);
    this.outputHierarchy.set(socket, parsedHierarchy.data);
    this.outputMetricInstanceIds.set(socket, parsedMetricInstanceIds.data);
    // Receiving the current subscription cancels the compatibility hold-open
    // and is the authority to establish controlled-instance inputs.
    this.replaySessionAuthority(socket);
    this.syncNow();
    for (const [instanceId, instanceSocket] of this.sockets) this.sendInstanceSubscription(instanceId, instanceSocket);
    return true;
  }

  publish(type: string, payload: unknown, scope: Record<string, unknown> = {}) {
    this.rememberImagePullTerminal(type, payload);
    this.rememberGitProvisioningTerminal(type, payload);
    const event = this.createEvent(type, payload, scope);
    for (const output of this.outputs) this.sendForwarded(output, event);
  }

  private rememberImagePullTerminal(type: string, payload: unknown) {
    if (type === ImagePullTerminalEventType.Output) {
      const parsed = safeParseResponse(ImagePullTerminalOutputSchema, payload);
      if (!parsed.success) return;
      const output = parsed.data;
      const current = this.imagePullTerminalByInstance.get(output.instanceId);
      if (current && output.generation < current.output.generation) return;
      const sameGeneration = current?.output.generation === output.generation;
      const tail = output.replay || !sameGeneration ? output.data : `${current.tail}${output.data}`.slice(-(256 * 1024));
      this.imagePullTerminalByInstance.set(output.instanceId, { output, tail });
      return;
    }
    if (type === ImagePullTerminalEventType.Finished) {
      const parsed = safeParseResponse(ImagePullTerminalFinishedSchema, payload);
      if (!parsed.success) return;
      const finished = parsed.data;
      const current = this.imagePullTerminalByInstance.get(finished.instanceId);
      if (current?.output.generation === finished.generation) current.finished = finished;
    }
  }

  private rememberGitProvisioningTerminal(type: string, payload: unknown) {
    if (type === GitProvisioningTerminalEventType.Output) {
      const parsed = safeParseResponse(GitProvisioningTerminalOutputSchema, payload);
      if (!parsed.success) return;
      const output = parsed.data;
      const current = this.gitProvisioningTerminalByInstance.get(output.instanceId);
      if (current && output.generation < current.output.generation) return;
      const sameGeneration = current?.output.generation === output.generation;
      const tail = output.replay || !sameGeneration ? output.data : `${current.tail}${output.data}`.slice(-(256 * 1024));
      this.gitProvisioningTerminalByInstance.set(output.instanceId, { output, tail });
      return;
    }
    if (type === GitProvisioningTerminalEventType.Finished) {
      const parsed = safeParseResponse(GitProvisioningTerminalFinishedSchema, payload);
      if (!parsed.success) return;
      const finished = parsed.data;
      const current = this.gitProvisioningTerminalByInstance.get(finished.instanceId);
      if (current?.output.generation === finished.generation) current.finished = finished;
    }
  }

  publishInstanceLifecycle(instance: ControlledInstance) {
    const inventorySignalKey = instanceAppInventorySignalKey(instance.appInventory, instance.capabilities);
    const previousInventorySignalKey = this.appInventorySignalKeyByInstance.get(instance.id);
    const inventoryChanged = previousInventorySignalKey !== inventorySignalKey;
    if (inventoryChanged) {
      this.appInventorySignalKeyByInstance.set(instance.id, inventorySignalKey);
    }
    const snapshot = instanceLifecycleSnapshot(instance);
    const signalKey = instanceLifecycleSignalKey(snapshot);
    const previousSignalKey = this.lifecycleSignalKeyByInstance.get(instance.id);
    const changed = previousSignalKey !== signalKey;
    const now = this.now();
    this.lifecycleSignalKeyByInstance.set(instance.id, signalKey);
    if (!changed) {
      const publishedAt = this.lifecycleHeartbeatPublishedAt.get(instance.id);
      if (publishedAt === undefined || now - publishedAt >= this.lifecycleHeartbeatIntervalMs) {
        this.publish(
          InstanceLifecycleEventType.Heartbeat,
          instanceLifecycleHeartbeat(snapshot),
          { instanceId: instance.id },
        );
        this.lifecycleHeartbeatPublishedAt.set(instance.id, now);
      }
    } else {
      this.publish(
        InstanceLifecycleEventType.Snapshot,
        snapshot,
        { instanceId: instance.id },
      );
      this.lifecycleHeartbeatPublishedAt.set(instance.id, now);
    }
    if (inventoryChanged && (instance.appInventory !== undefined || previousInventorySignalKey !== undefined)) {
      this.publish(
        InstanceAppInventoryEventType.Snapshot,
        InstanceAppInventorySnapshotSchema.parse({
          instanceId: instance.id,
          revision: instance.stateRevision,
          ...(instance.appInventory ? { appInventory: instance.appInventory } : {}),
          capabilities: instance.capabilities,
        }),
        { instanceId: instance.id },
      );
    }
    const terminal = this.imagePullTerminalByInstance.get(instance.id);
    if (instance.imageProvisioning?.phase === "ready" && terminal?.finished?.outcome === "succeeded") {
      this.imagePullTerminalByInstance.delete(instance.id);
    }
    const gitTerminal = this.gitProvisioningTerminalByInstance.get(instance.id);
    if (instance.workspace.gitProvisioning?.phase === "ready" && gitTerminal?.finished?.outcome === "succeeded") {
      this.gitProvisioningTerminalByInstance.delete(instance.id);
    }
  }

  private createEvent(type: string, payload: unknown, scope: Record<string, unknown>): EventEnvelope {
    const sequence = ++this.localSequence;
    return {
      v: 1,
      id: `node_evt_${Date.now().toString(36)}_${sequence.toString(36)}`,
      seq: sequence,
      type,
      topic: eventTopic(type),
      createdAt: new Date().toISOString(),
      payload,
      scope,
    };
  }

  private sendForwarded(
    output: WebSocket,
    event: EventEnvelope,
    aiSessionProjection?: AiSessionConsumerProjectionContext,
  ) {
    if (!this.outputAcceptsEvent(output, event)) return false;
    const authorityEvent = parseAiSessionAuthorityEvent(event);
    const projectedAuthorityEvent = authorityEvent
      ? projectAiSessionStreamEventForConsumer(authorityEvent, this.outputHierarchy.get(output), aiSessionProjection)
      : undefined;
    const outputEvent = projectedAuthorityEvent
      && (projectedAuthorityEvent.type !== event.type || projectedAuthorityEvent.payload !== event.payload)
      ? { ...event, type: projectedAuthorityEvent.type, payload: projectedAuthorityEvent.payload }
      : event;
    const delta = event.type === AiSessionEventType.MessageDelta
      ? AiSessionMessageDeltaEventSchema.safeParse(event.payload)
      : undefined;
    const timelineDelta = event.type === AiSessionEventType.TimelineItemDelta
      ? AiSessionTimelineItemDeltaEventSchema.safeParse(event.payload)
      : undefined;
    const wireEvent = this.outputEnvelopeVersions.get(output) === COMPACT_EVENT_ENVELOPE_VERSION
      ? projectEventEnvelope(outputEvent, COMPACT_EVENT_ENVELOPE_VERSION, {
          ...(delta?.success ? { payload: compactAiSessionMessageDeltaEvent(delta.data) } : {}),
          ...(timelineDelta?.success ? { payload: compactAiSessionTimelineItemDeltaEvent(timelineDelta.data) } : {}),
        })
      : outputEvent;
    const encoded = JSON.stringify({ type: "node-agent.event.forwarded", event: wireEvent });
    this.sendOutput(output, encoded, outputEvent);
  }

  private outputAcceptsEvent(output: WebSocket, event: EventEnvelope) {
    if (event.type !== InstanceResourceMetricsEventType.Snapshot) return true;
    const metricInstanceIds = this.outputMetricInstanceIds.get(output);
    if (metricInstanceIds === undefined) return true;
    const instanceId = event.scope?.instanceId;
    return typeof instanceId === "string" && metricInstanceIds.has(instanceId);
  }

  private sendOutput(output: WebSocket, encoded: string, event?: ForwardedInstanceEvent) {
    const encodedBytes = Buffer.byteLength(encoded, "utf8");
    const diagnosticTopic = event?.topic === AppSessionEventTopic
      ? "app-session"
      : event?.topic === AiSessionEventTopic
        ? "ai-session"
        : undefined;
    const eventDiagnostic = diagnosticTopic
      ? {
          ...this.outputDiagnostics.get(output),
          instanceId: event.scope?.instanceId,
          eventType: event.type,
          ...eventPayloadMeta(event.payload),
        }
      : undefined;
    if (output.readyState !== WebSocket.OPEN) {
      if (eventDiagnostic) this.logger?.warn?.({ ...eventDiagnostic, readyState: output.readyState, outcome: "not-open" }, `${diagnosticTopic}.event.output.rejected`);
      return false;
    }
    if (event && this.shouldCoalesceAiSessionAuthority(output, event) && this.deferAiSessionAuthority(output, event)) {
      return true;
    }
    if (event && isAiSessionAuthorityEvent(event) && encodedBytes > AI_SESSION_AUTHORITY_MAX_EVENT_BYTES) {
      if (event.type !== AiSessionEventType.Snapshot && this.deferAiSessionAuthority(output, event)) return true;
      this.observeEventTransportCongestion(output, false, encodedBytes);
      if (eventDiagnostic) this.logger?.warn?.({
        ...eventDiagnostic,
        bufferedAmount: output.bufferedAmount,
        bytes: encodedBytes,
        maxBytes: AI_SESSION_AUTHORITY_MAX_EVENT_BYTES,
        outcome: "payload-too-large",
      }, `${diagnosticTopic}.event.output.rejected`);
      try { output.close(1009, "AI Session authority event exceeds the transport limit."); } catch { /* Close is best-effort after rejecting the frame. */ }
      return false;
    }
    if (output.bufferedAmount + encodedBytes > MAX_EVENT_OUTPUT_BUFFERED_BYTES) {
      this.observeEventTransportCongestion(output, false);
      if (eventDiagnostic) this.logger?.warn?.({ ...eventDiagnostic, bufferedAmount: output.bufferedAmount, outcome: "backpressure" }, `${diagnosticTopic}.event.output.rejected`);
      try { output.close(1013, "Event consumer is too slow."); } catch { /* Close is best-effort after rejecting the frame. */ }
      return false;
    }
    try {
      output.send(encoded);
      if (eventDiagnostic) this.logger?.info?.({ ...eventDiagnostic, bufferedAmount: output.bufferedAmount, bytes: encodedBytes, outcome: "queued" }, `${diagnosticTopic}.event.output.queued`);
      return true;
    } catch (error) {
      if (eventDiagnostic) this.logger?.warn?.({ ...eventDiagnostic, error: error instanceof Error ? error.message : String(error), outcome: "send-failed" }, `${diagnosticTopic}.event.output.rejected`);
      try { output.close(1011, "Event delivery failed."); } catch { /* Close is best-effort after rejecting the frame. */ }
      return false;
    }
  }

  private shouldCoalesceAiSessionAuthority(output: WebSocket, event: ForwardedInstanceEvent) {
    if (!isAiSessionAuthorityEvent(event)) return false;
    const instanceId = event.scope?.instanceId;
    if (!instanceId) return false;
    if (this.pendingAiSessionAuthorityByOutput.get(output)?.has(instanceId)) return true;
    // The current stream is incremental, so every transition stays observable
    // while the output keeps up. A slow output cannot drain patch by patch
    // without unbounded growth, so once it is actually backpressured the
    // pending patches collapse into the latest recovery snapshot.
    return output.bufferedAmount >= AI_SESSION_AUTHORITY_BACKPRESSURE_BYTES;
  }

  private deferAiSessionAuthority(output: WebSocket, event: ForwardedInstanceEvent) {
    const instanceId = event.scope?.instanceId;
    const projection = instanceId ? this.aiSessionProjectionByInstance.get(instanceId) : undefined;
    if (!instanceId || !projection) return false;
    const payload = authoritySnapshotPayload(event, projection);
    if (!payload) return false;
    const pending = this.pendingAiSessionAuthorityByOutput.get(output) || new Map<string, ForwardedInstanceEvent>();
    pending.set(instanceId, {
      ...event,
      type: AiSessionEventType.Snapshot,
      topic: AiSessionEventTopic,
      payload,
    });
    this.pendingAiSessionAuthorityByOutput.set(output, pending);
    this.observeEventTransportCongestion(output, true);
    this.logger?.info?.({
      ...this.outputDiagnostics.get(output),
      instanceId,
      eventType: event.type,
      ...eventPayloadMeta(payload),
      bufferedAmount: output.bufferedAmount,
      outcome: "coalesced-latest",
    }, "ai-session.event.output.coalesced");
    this.scheduleAiSessionAuthorityFlush(output);
    return true;
  }

  private scheduleAiSessionAuthorityFlush(output: WebSocket) {
    if (this.pendingAiSessionAuthorityFlush.has(output)) return;
    const timeout = this.setTimeoutFn(() => {
      this.pendingAiSessionAuthorityFlush.delete(output);
      this.flushAiSessionAuthority(output);
    }, AI_SESSION_AUTHORITY_FLUSH_RETRY_MS);
    timeout.unref?.();
    this.pendingAiSessionAuthorityFlush.set(output, timeout);
  }

  private flushAiSessionAuthority(output: WebSocket) {
    const pending = this.pendingAiSessionAuthorityByOutput.get(output);
    if (!pending?.size) {
      this.pendingAiSessionAuthorityByOutput.delete(output);
      return;
    }
    if (output.readyState !== WebSocket.OPEN) {
      this.pendingAiSessionAuthorityByOutput.delete(output);
      return;
    }
    const [instanceId, event] = pending.entries().next().value as [string, ForwardedInstanceEvent];
    if (output.bufferedAmount >= AI_SESSION_AUTHORITY_BACKPRESSURE_BYTES) {
      this.scheduleAiSessionAuthorityFlush(output);
      return;
    }
    pending.delete(instanceId);
    if (!pending.size) this.pendingAiSessionAuthorityByOutput.delete(output);
    this.sendForwarded(output, event);
    this.refreshEventTransportRecovery();
    if (pending.size) this.scheduleAiSessionAuthorityFlush(output);
  }

  private observeEventTransportCongestion(output: WebSocket, coalesced: boolean, payloadBytes = 0) {
    const observedAt = new Date().toISOString();
    const bufferedBytes = bufferedByteCount(output.bufferedAmount);
    const current = this.eventTransportCongestion;
    this.eventTransportCongestion = {
      congestedSince: current?.recoveredAt ? observedAt : current?.congestedSince || observedAt,
      lastCongestedAt: observedAt,
      peakBufferedBytes: Math.max(current?.recoveredAt ? 0 : current?.peakBufferedBytes || 0, bufferedBytes),
      coalescedEvents: (current?.recoveredAt ? 0 : current?.coalescedEvents || 0) + (coalesced ? 1 : 0),
      oversizedEvents: (current?.recoveredAt ? 0 : current?.oversizedEvents || 0) + (payloadBytes > 0 ? 1 : 0),
      peakEventBytes: Math.max(current?.recoveredAt ? 0 : current?.peakEventBytes || 0, payloadBytes),
    };
  }

  private eventTransportIsCongested() {
    if ([...this.pendingAiSessionAuthorityByOutput.values()].some((pending) => pending.size > 0)) return true;
    return [...this.outputs].some((output) => output.readyState === WebSocket.OPEN
      && bufferedByteCount(output.bufferedAmount) >= AI_SESSION_AUTHORITY_BACKPRESSURE_BYTES);
  }

  private refreshEventTransportRecovery() {
    const incident = this.eventTransportCongestion;
    if (!incident || incident.recoveredAt || this.eventTransportIsCongested()) return;
    incident.recoveredAt = new Date().toISOString();
  }

  eventTransportHealth() {
    this.refreshEventTransportRecovery();
    const activeOutputs = [...this.outputs].filter((output) => output.readyState === WebSocket.OPEN);
    const bufferedBytes = activeOutputs.reduce((maximum, output) => Math.max(maximum, bufferedByteCount(output.bufferedAmount)), 0);
    const congested = this.eventTransportIsCongested();
    let incident = this.eventTransportCongestion;
    if (incident?.recoveredAt && Date.now() - Date.parse(incident.recoveredAt) > EVENT_TRANSPORT_RECOVERY_NOTICE_MS) {
      this.eventTransportCongestion = undefined;
      incident = undefined;
    }
    return {
      status: congested ? "congested" as const : incident ? "recovering" as const : "healthy" as const,
      activeOutputs: activeOutputs.length,
      bufferedBytes,
      peakBufferedBytes: incident?.peakBufferedBytes || bufferedBytes,
      coalescedEvents: incident?.coalescedEvents || 0,
      oversizedEvents: incident?.oversizedEvents || 0,
      peakEventBytes: incident?.peakEventBytes || 0,
      ...(congested && incident ? { congestedSince: incident.congestedSince } : {}),
      ...(incident ? { lastCongestedAt: incident.lastCongestedAt } : {}),
    };
  }

  syncNow() {
    this.sync();
  }

  aiSessionSnapshot(instanceId: string) {
    return this.aiSessionProjectionByInstance.get(instanceId)?.snapshot;
  }

  aiSessionSummary(instanceId: string, sessionId: string) {
    return this.aiSessionSnapshot(instanceId)?.sessions.find((session) => session.id === sessionId);
  }

  gateHeartbeatAiSessions(instanceId: string, heartbeat: ControlledInstanceHeartbeat) {
    return gateHeartbeatAiSessions(heartbeat, this.aiSessionProjectionByInstance.get(instanceId));
  }

  diagnostics() {
    const subscriptions = [...this.outputSubscriptions.values()];
    return {
      reconnectAttempts: this.reconnectAttempts,
      safetyReconciliations: this.safetyReconciliations,
      activeConnections: this.sockets.size,
      pendingRetries: [...this.retries.values()].filter((entry) => entry.timer.pending).length,
      safetyIntervalMs: this.safetyIntervalMs,
      eventTransport: this.eventTransportHealth(),
      transientDemand: {
        legacyOutputs: subscriptions.filter((entry) => entry === undefined).length,
        scopedOutputs: subscriptions.filter((entry) => entry !== undefined).length,
        messageDeltaAllInstances: subscriptions.some((entry) => entry?.messageDeltas.allInstances),
        messageDeltaInstanceCount: new Set(subscriptions.flatMap((entry) => entry?.messageDeltas.instanceIds || [])).size,
        timelineAllSessions: subscriptions.some((entry) => entry?.timelineAllSessions),
        timelineSessionCount: new Set(subscriptions.flatMap((entry) => entry?.timelineSessions.map((session) => JSON.stringify([session.instanceId, session.sessionId])) || [])).size,
      },
    };
  }

  private sync() {
    const instances = this.state.listInstances();
    const instanceIds = new Set(instances.map((instance) => instance.id));
    for (const projectionInstanceId of this.aiSessionProjectionByInstance.keys()) {
      if (!instanceIds.has(projectionInstanceId)) this.aiSessionProjectionByInstance.delete(projectionInstanceId);
    }
    for (const projectionInstanceId of this.appSessionProjectionByInstance.keys()) {
      if (!instanceIds.has(projectionInstanceId)) this.appSessionProjectionByInstance.delete(projectionInstanceId);
    }
    for (const helloInstanceId of this.sessionStreamsHelloByInstance.keys()) {
      if (!instanceIds.has(helloInstanceId)) this.sessionStreamsHelloByInstance.delete(helloInstanceId);
    }
    for (const instanceId of this.imagePullTerminalByInstance.keys()) {
      if (!instanceIds.has(instanceId)) this.imagePullTerminalByInstance.delete(instanceId);
    }
    for (const instanceId of this.gitProvisioningTerminalByInstance.keys()) {
      if (!instanceIds.has(instanceId)) this.gitProvisioningTerminalByInstance.delete(instanceId);
    }
    const active = new Set<string>();
    for (const instance of instances) {
      if (!this.wantsInstanceEvents(instance)) continue;
      const url = instanceEventUrl(instance);
      if (!url) {
        continue;
      }
      active.add(instance.id);
      const scheduledRetry = this.retries.get(instance.id);
      if (scheduledRetry?.timer.pending && scheduledRetry.url !== url) {
        scheduledRetry.timer.cancel();
        this.retries.delete(instance.id);
      }
      if (this.socketUrls.get(instance.id) !== url && this.sockets.has(instance.id)) {
        this.sockets.get(instance.id)?.close();
        this.sockets.delete(instance.id);
      }
      const socket = this.sockets.get(instance.id);
      if (socket) {
        if (this.appManagement?.accepts(instance)) this.sendInstanceSubscription(instance.id, socket);
      } else if (!this.retries.get(instance.id)?.timer.pending) {
        this.connect(instance.id, url);
      }
    }
    for (const [instanceId, socket] of this.sockets) {
      if (!active.has(instanceId)) {
        socket.close();
        this.sockets.delete(instanceId);
        this.socketUrls.delete(instanceId);
        const retry = this.retries.get(instanceId);
        retry?.timer.cancel();
        this.retries.delete(instanceId);
      }
    }
    for (const [instanceId, retry] of this.retries) {
      if (!active.has(instanceId)) {
        retry.timer.cancel();
        this.retries.delete(instanceId);
        this.socketUrls.delete(instanceId);
      }
    }
  }

  private wantsInstanceEvents(instance: ControlledInstance) {
    return this.outputs.size > 0
      || this.appManagement?.accepts(instance) === true
      || this.instanceEventDemand?.wants(instance) === true;
  }

  private connect(instanceId: string, url: string) {
    const headers = this.token ? { authorization: `Bearer ${this.token}` } : undefined;
    const socket = this.createSocket(url, { headers });
    this.sockets.set(instanceId, socket);
    this.socketUrls.set(instanceId, url);
    let appManagementBootstrapped = false;
    socket.on("open", () => {
      const retry = this.retries.get(instanceId);
      this.retries.set(instanceId, { timer: retry?.timer || new EventConnectionRetryTimer(), url });
      if (socket.readyState === WebSocket.OPEN) {
        this.sendInstanceSubscription(instanceId, socket);
        this.logger?.info?.({ instanceId, url }, "ai-session.event.forward.connect");
        this.logger?.info?.({ instanceId, url }, "app-session.event.forward.connect");
      }
    });
    socket.on("message", (raw) => {
      if (this.sockets.get(instanceId) !== socket) return;
      const event = parseForwardedInstanceEvent(raw, instanceId);
      if (!event) {
        return;
      }
      if (event.type === "instance.thctl.prepare") {
        const instance = this.state.listInstances().find((candidate) => candidate.id === instanceId);
        if (instance && this.appManagement?.accepts(instance)) this.appManagement.prepareThctl?.(instance);
        return;
      }
      if (this.appManagement && event.type === "app.management") {
        const parsed = safeParseResponse(AppManagementEventSchema, event.payload);
        if (parsed.success) {
          const { job, snapshot } = parsed.data;
          if (!appManagementBootstrapped && snapshot) {
            appManagementBootstrapped = true;
            this.appManagement.changed(instanceId);
          } else if (job && job.state !== "queued" && job.state !== "running") {
            this.appManagement.changed(instanceId, job);
          }
        }
      }
      if (event.type === SessionStreamsHelloEventType) {
        const hello = safeParseResponse(SessionStreamsHelloSchema, event.payload);
        if (!hello.success) {
          this.logger?.warn?.({ instanceId, issues: hello.error.issues }, "session-stream.handshake.invalid");
          socket.close(1002, "Incompatible session stream handshake.");
          return;
        }
        // Transport open is not recovery: a peer can repeatedly accept the
        // socket and then reject or omit the authoritative stream handshake.
        // Reset only after the current protocol handshake has succeeded.
        this.retries.get(instanceId)?.timer.reset();
        this.sessionStreamsHelloByInstance.set(instanceId, hello.data);
        const encoded = JSON.stringify({ type: "node-agent.streams.hello", instanceId, payload: hello.data });
        for (const output of this.outputs) this.sendOutput(output, encoded);
        return;
      }
      const aiSessionProjection = this.recordAiSessionEvent(instanceId, event);
      this.recordAppSessionEvent(instanceId, event);
      for (const output of this.outputs) {
        if (this.outputAccepts(output, event)) {
          this.sendForwarded(output, event, aiSessionProjection);
        }
      }
    });
    socket.on("close", () => {
      if (this.sockets.get(instanceId) === socket) {
        this.sockets.delete(instanceId);
        this.socketUrls.delete(instanceId);
        this.scheduleReconnect(instanceId);
      }
    });
    socket.on("error", () => {
      this.logger?.warn?.({ instanceId, url }, "ai-session.event.forward.error");
      this.logger?.warn?.({ instanceId, url }, "app-session.event.forward.error");
      socket.close();
    });
  }

  private sendInstanceSubscription(instanceId: string, socket: WebSocket) {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (!this.outputs.size) {
      const instance = this.state.listInstances().find((candidate) => candidate.id === instanceId);
      const needsAiSessionAuthority = instance ? this.instanceEventDemand?.wants(instance) === true : false;
      this.sendInstanceSubscriptionFrame(socket, JSON.stringify({
        v: 1,
        type: "subscribe",
        eventEnvelopeVersion: COMPACT_EVENT_ENVELOPE_VERSION,
        topics: [
          ...(needsAiSessionAuthority ? [AiSessionEventTopic] : []),
          AgentSubscriptionEventTopic,
          "apps",
          "browser",
          "triggers",
          "thctl.instance-connections.changed",
          "instance.thctl.prepare",
        ],
      }));
      return;
    }
    const subscriptions = [...this.outputs].map((output) => this.outputSubscriptions.get(output));
    const legacyAll = subscriptions.some((entry) => entry === undefined);
    const messageSubscriptionRequests = subscriptions.flatMap((entry) => entry?.messageSubscriptionRequests ?? [])
      .filter((entry) => entry.instanceId === instanceId).slice(0, 1_000);
    if (legacyAll) {
      this.sendInstanceSubscriptionFrame(socket, JSON.stringify({ v: 1, type: "subscribe", eventEnvelopeVersion: COMPACT_EVENT_ENVELOPE_VERSION, aiSessionHierarchy: { subagents: true, nextInputSuggestion: true, resourceMentions: true, browserTargetMentions: true, instanceMentions: true, sideChats: true, builtinProviders: [...AI_SESSION_BUILTIN_PROVIDERS] }, topics: [AiSessionEventTopic, AgentSubscriptionEventTopic, "app.sessions", "apps", "instances", "browser", "triggers"],
        ...(messageSubscriptionRequests.length ? { aiSessionTransient: { messageDeltas: { allInstances: true }, timelineAllSessions: true, messageSubscriptionRequests } } : {}),
      }));
      return;
    }
    const messageDeltas = subscriptions.some((entry) => entry!.messageDeltas.allInstances || entry!.messageDeltas.instanceIds.includes(instanceId));
    const timelineAllSessions = subscriptions.some((entry) => entry!.timelineAllSessions);
    const timelineSessionIds = [...new Set(subscriptions.flatMap((entry) => entry!.timelineSessions
      .filter((session) => session.instanceId === instanceId)
      .map((session) => session.sessionId)))];
    const replaySince = earliestReplaySince(subscriptions.map((entry) => entry!.replaySince));
    this.sendInstanceSubscriptionFrame(socket, JSON.stringify({
      v: 1,
      type: "subscribe",
      eventEnvelopeVersion: COMPACT_EVENT_ENVELOPE_VERSION,
      aiSessionHierarchy: { subagents: true, nextInputSuggestion: true, resourceMentions: true, browserTargetMentions: true, instanceMentions: true, sideChats: true, builtinProviders: [...AI_SESSION_BUILTIN_PROVIDERS] },
      topics: [
        AiSessionEventType.Snapshot,
        AiSessionEventType.Patch,
        AiSessionEventType.Removed,
        ...(messageDeltas ? [AiSessionEventType.MessageDelta] : []),
        ...(timelineAllSessions || timelineSessionIds.length ? [AiSessionEventType.TimelineItem, AiSessionEventType.TimelineItemDelta] : []),
        AgentSubscriptionEventTopic,
        "app.sessions",
        "apps",
        "instances",
        "browser",
        "triggers",
      ],
      aiSessionTransient: {
        ...(replaySince ? { replaySince } : {}),
        ...(messageSubscriptionRequests.length ? { messageSubscriptionRequests } : {}),
        messageDeltas: { allInstances: messageDeltas, instanceIds: [] },
        timelineAllSessions,
        timelineSessions: timelineSessionIds.map((sessionId) => ({ instanceId, sessionId })),
      },
    }));
  }

  private sendInstanceSubscriptionFrame(socket: WebSocket, encoded: string) {
    if (this.sentInstanceSubscriptions.get(socket) === encoded) return;
    this.sentInstanceSubscriptions.set(socket, encoded);
    socket.send(encoded);
  }

  private outputAccepts(output: WebSocket, event: ForwardedInstanceEvent) {
    const subscription = this.outputSubscriptions.get(output);
    return aiSessionTransientSubscriptionAccepts(subscription, event);
  }

  private scheduleReconnect(instanceId: string) {
    const instance = this.state.listInstances().find((candidate) => candidate.id === instanceId);
    const url = instance && instanceEventUrl(instance);
    if (!instance || !url || !this.wantsInstanceEvents(instance)) return;
    const current = this.retries.get(instanceId) ?? { timer: new EventConnectionRetryTimer() };
    if (current.timer.pending) return;
    current.url = url;
    const scheduled = current.timer.schedule(() => {
      if (!this.sockets.has(instanceId)) this.connect(instanceId, url);
    }, { setTimeoutFn: this.setTimeoutFn });
    if (scheduled) {
      this.reconnectAttempts += 1;
      this.logger?.info?.({ instanceId, url, attempt: scheduled.attempt, delay: scheduled.delay, reconnectAttempts: this.reconnectAttempts }, "session-stream.connection.reconnect-scheduled");
    }
    this.retries.set(instanceId, current);
  }

  private recordAiSessionEvent(
    instanceId: string,
    event: ForwardedInstanceEvent,
  ): AiSessionConsumerProjectionContext | undefined {
    if (event.topic !== AiSessionEventTopic) {
      return undefined;
    }
    if (event.type === AiSessionEventType.MessageDelta || event.type === AiSessionEventType.TimelineItem || event.type === AiSessionEventType.TimelineItemDelta) {
      return undefined;
    }
    let authoritySnapshot: AiSessionsSnapshot | undefined;
    const authorityEvent = parseAiSessionAuthorityEvent(event);
    if (authorityEvent) {
      const prior = this.aiSessionProjectionByInstance.get(instanceId);
      const applied = applyAiSessionStreamEvent(prior, authorityEvent);
      if (applied.kind === "applied" || applied.kind === "duplicate" || applied.kind === "stale") {
        this.aiSessionProjectionByInstance.set(instanceId, applied.projection);
      }
      if (this.aiSessionChanged && prior && applied.kind === "applied" && authorityEvent.type === AiSessionEventType.Patch
        && !event.replay && authorityEvent.payload.meta.instanceId === instanceId) {
        const previous = new Map(prior.snapshot.sessions.map((session) => [session.id, session]));
        for (const current of authorityEvent.payload.upserted) {
          const before = previous.get(current.id);
          if (!before || before.status === current.status || authorityEvent.payload.removed.includes(current.id)) continue;
          try {
            this.aiSessionChanged(instanceId, before, current);
          } catch (error) {
            this.logger?.warn?.({ instanceId, sessionId: current.id, error: error instanceof Error ? error.message : String(error) }, "ai-session change observer failed");
          }
        }
      }
      if ((applied.kind === "applied" || applied.kind === "duplicate")
        && applied.projection.streamId === authorityEvent.payload.meta.streamId
        && applied.projection.revision === authorityEvent.payload.meta.revision) {
        authoritySnapshot = applied.projection.snapshot;
      }
      const removed = authorityEvent.type === AiSessionEventType.Patch
        ? authorityEvent.payload.removed
        : authorityEvent.type === AiSessionEventType.Removed
          ? authorityEvent.payload.sessionIds
          : applied.kind === "applied" && authorityEvent.type === AiSessionEventType.Snapshot
            ? (prior?.snapshot.sessions ?? []).map((session) => session.id).filter((sessionId) => !authorityEvent.payload.snapshot.sessions.some((session) => session.id === sessionId))
            : [];
      if (removed.length) {
        try {
          this.aiSessionRemoval?.removed(instanceId, removed);
        } catch (error) {
          this.logger?.warn?.({ instanceId, error: error instanceof Error ? error.message : String(error) }, "ai-session removal observer failed");
        }
      }
      if (authorityEvent.type === AiSessionEventType.Snapshot && applied.kind === "applied") {
        try {
          this.aiSessionRemoval?.snapshot?.(
            instanceId,
            authorityEvent.payload.snapshot.sessions.map((session) => session.id),
          );
        } catch (error) {
          this.logger?.warn?.({ instanceId, error: error instanceof Error ? error.message : String(error) }, "ai-session snapshot observer failed");
        }
      }
    }
    const meta = eventPayloadMeta(event.payload);
    const previous = this.lastAiSessionEventByInstance.get(instanceId);
    if (previous?.streamId === meta.streamId && previous.revision !== undefined && meta.revision !== undefined && meta.revision > previous.revision + 1) {
      this.logger?.warn?.({
        instanceId,
        traceId: meta.traceId,
        streamId: meta.streamId,
        previousRevision: previous.revision,
        revision: meta.revision,
      }, "ai-session.event.forward.gap");
    }
    this.lastAiSessionEventByInstance.set(instanceId, {
      streamId: meta.streamId ?? previous?.streamId,
      revision: meta.revision ?? previous?.revision,
    });
    this.logger?.info?.({
      instanceId,
      traceId: meta.traceId,
      eventType: event.type,
      streamId: meta.streamId,
      revision: meta.revision,
    }, "ai-session.event.forward.message");
    return authoritySnapshot ? { authoritySnapshot } : undefined;
  }

  private recordAppSessionEvent(instanceId: string, event: ForwardedInstanceEvent) {
    if (event.topic !== AppSessionEventTopic) {
      return;
    }
    const authorityEvent = parseAppSessionAuthorityEvent(event);
    if (authorityEvent) {
      const applied = applyAppSessionStreamEvent(this.appSessionProjectionByInstance.get(instanceId), authorityEvent);
      if (applied.kind === "applied" || applied.kind === "duplicate" || applied.kind === "stale") {
        this.appSessionProjectionByInstance.set(instanceId, applied.projection);
      }
    }
    const meta = eventPayloadMeta(event.payload);
    const previous = this.lastAppSessionEventByInstance.get(instanceId);
    if (previous?.streamId === meta.streamId && previous.revision !== undefined && meta.revision !== undefined && meta.revision > previous.revision + 1) {
      this.logger?.warn?.({
        instanceId,
        traceId: meta.traceId,
        streamId: meta.streamId,
        previousRevision: previous.revision,
        revision: meta.revision,
      }, "app-session.event.forward.gap");
    }
    this.lastAppSessionEventByInstance.set(instanceId, {
      streamId: meta.streamId ?? previous?.streamId,
      revision: meta.revision ?? previous?.revision,
    });
    this.logger?.info?.({
      instanceId,
      traceId: meta.traceId,
      eventType: event.type,
      streamId: meta.streamId,
      revision: meta.revision,
    }, "app-session.event.forward.message");
  }

  private replaySessionAuthority(output: WebSocket) {
    if (this.sessionAuthorityReplayedOutputs.has(output) || output.readyState !== WebSocket.OPEN) return;
    this.sessionAuthorityReplayedOutputs.add(output);
    for (const [instanceId, hello] of this.sessionStreamsHelloByInstance) {
      const streams = hello.streams.map((descriptor) => {
        const projection = descriptor.topic === AiSessionEventTopic
          ? this.aiSessionProjectionByInstance.get(instanceId)
          : this.appSessionProjectionByInstance.get(instanceId);
        if (!projection) return descriptor;
        if (projection.streamId !== descriptor.streamId) {
          return {
            ...descriptor,
            streamId: projection.streamId,
            latestRevision: projection.revision,
            earliestRetainedRevision: projection.revision,
          };
        }
        return {
          ...descriptor,
          latestRevision: Math.max(descriptor.latestRevision, projection.revision),
        };
      });
      this.sendOutput(output, JSON.stringify({ type: "node-agent.streams.hello", instanceId, payload: { ...hello, streams } }));
    }
    for (const [instanceId, projection] of this.aiSessionProjectionByInstance) {
      this.sendForwarded(output, this.createEvent(AiSessionEventType.Snapshot, {
        meta: {
          streamId: projection.streamId,
          instanceId,
          revision: projection.revision,
          traceId: `ais_replay_${Date.now().toString(36)}`,
          generatedAt: projection.lastEventAt,
          reason: "startup",
        },
        snapshot: projection.snapshot,
      }, { instanceId }));
    }
    for (const [instanceId, projection] of this.appSessionProjectionByInstance) {
      this.sendForwarded(output, this.createEvent(AppSessionEventType.Snapshot, {
        meta: {
          streamId: projection.streamId,
          instanceId,
          revision: projection.revision,
          traceId: `aps_replay_${Date.now().toString(36)}`,
          generatedAt: projection.lastEventAt,
          reason: "startup",
        },
        snapshot: projection.snapshot,
      }, { instanceId }));
    }
  }
}

function instanceLifecycleSnapshot(instance: ControlledInstance) {
  return InstanceLifecycleSnapshotSchema.parse(instanceLifecycleSnapshotInput(instance));
}

function tryInstanceLifecycleSnapshot(instance: ControlledInstance) {
  const snapshot = InstanceLifecycleSnapshotSchema.safeParse(instanceLifecycleSnapshotInput(instance));
  return snapshot.success ? snapshot.data : undefined;
}

function instanceLifecycleSnapshotInput(instance: ControlledInstance) {
  return {
    instanceId: instance.id,
    processIncarnationId: instance.processIncarnationId,
    revision: instance.stateRevision,
    updatedAt: instance.updatedAt,
    status: instance.status,
    health: instance.health,
    connectionStatus: instance.connectionStatus,
    accessStatus: instanceLifecycleAccessStatus(instance),
    imageProvisioning: instance.imageProvisioning,
    workspace: instance.workspace,
    runtime: instance.runtime,
    runtimeVersion: instance.runtimeVersion,
    ready: instance.ready,
    lastHeartbeatAt: instance.lastHeartbeatAt,
  };
}

/**
 * The control connection is necessary but not sufficient for proxy access.
 * Kubernetes agents can register before their Service endpoint becomes
 * reachable, so lifecycle consumers must see the same traffic gate used by
 * the Control Plane proxy instead of treating registration as ready.
 */
export function instanceLifecycleAccessStatus(
  instance: Pick<ControlledInstance, "connectionStatus" | "agentStatus" | "targetStatus">,
) {
  const controlConnected = instance.connectionStatus === "online" || instance.agentStatus === "online";
  return controlConnected && instance.targetStatus === "reachable"
    ? "reachable" as const
    : "endpoint-unreachable" as const;
}

function eventPayloadMeta(payload: unknown) {
  const record = payload && typeof payload === "object" && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
  const meta = record.meta && typeof record.meta === "object" && !Array.isArray(record.meta) ? record.meta as Record<string, unknown> : {};
  return {
    streamId: typeof meta.streamId === "string" ? meta.streamId : undefined,
    revision: typeof meta.revision === "number" ? meta.revision : undefined,
    traceId: typeof meta.traceId === "string" ? meta.traceId : undefined,
  };
}

function parseAiSessionAuthorityEvent(event: ForwardedInstanceEvent): AiSessionStreamEvent | undefined {
  const schema = event.type === AiSessionEventType.Snapshot
    ? AiSessionSnapshotEventSchema
    : event.type === AiSessionEventType.Patch
      ? AiSessionPatchEventSchema
      : event.type === AiSessionEventType.Removed
        ? AiSessionRemovedEventSchema
        : undefined;
  if (!schema) return undefined;
  const parsed = safeParseResponse(schema, event.payload);
  if (!parsed.success) return undefined;
  return { type: event.type, payload: parsed.data } as AiSessionStreamEvent;
}

function parseAppSessionAuthorityEvent(event: ForwardedInstanceEvent): AppSessionStreamEvent | undefined {
  const schema = event.type === AppSessionEventType.Snapshot
    ? AppSessionSnapshotEventSchema
    : event.type === AppSessionEventType.Patch
      ? AppSessionPatchEventSchema
      : event.type === AppSessionEventType.Removed
        ? AppSessionRemovedEventSchema
        : undefined;
  if (!schema) return undefined;
  const parsed = safeParseResponse(schema, event.payload);
  if (!parsed.success) return undefined;
  return { type: event.type, payload: parsed.data } as AppSessionStreamEvent;
}

function isAiSessionAuthorityEvent(event: ForwardedInstanceEvent) {
  return event.topic === AiSessionEventTopic && (
    event.type === AiSessionEventType.Snapshot
    || event.type === AiSessionEventType.Patch
    || event.type === AiSessionEventType.Removed
  );
}

function authoritySnapshotPayload(event: ForwardedInstanceEvent, projection: AiSessionsState) {
  const authorityEvent = parseAiSessionAuthorityEvent(event);
  if (!authorityEvent) return undefined;
  if (
    authorityEvent.payload.meta.streamId !== projection.streamId
    || authorityEvent.payload.meta.revision !== projection.revision
  ) return undefined;
  return AiSessionSnapshotEventSchema.parse({
    meta: authorityEvent.payload.meta,
    snapshot: projection.snapshot,
  });
}

function instanceEventUrl(instance: ControlledInstance) {
  if (!controlledInstanceAcceptsTraffic(instance)) return undefined;
  const base = instance.target?.api || instance.target?.web;
  if (!base) {
    return undefined;
  }
  try {
    const url = new URL("/api/events", base);
    url.searchParams.set("aiSessionTransient", "1");
    // A stateful relay owns no projection when it reconnects, so it asks the
    // current producer for a bootstrap snapshot before it consumes patches.
    url.searchParams.set("aiSessionAuthoritySnapshot", "1");
    // Compatibility for v0.0.28: absence asks a current producer for flat sessions.
    url.searchParams.set("aiSessionHierarchy", "subagents");
    url.searchParams.set("nextInputSuggestion", "1");
    url.searchParams.set("resourceMentions", "1");
    url.searchParams.set("browserTargetMentions", "1");
    url.searchParams.set("instanceMentions", "1");
    url.searchParams.set("sideChats", "1");
    url.searchParams.set("builtinProviders", AI_SESSION_BUILTIN_PROVIDERS.join(","));
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return url.toString();
  } catch {
    return undefined;
  }
}

function earliestReplaySince(values: Array<string | undefined>) {
  return values.filter((value): value is string => Boolean(value)).sort()[0];
}

function parseForwardedInstanceEvent(raw: unknown, instanceId: string): ForwardedInstanceEvent | undefined {
  try {
    const parsed = JSON.parse(String(raw));
    const event = normalizeEventEnvelope(parsed, { instanceId });
    if (!event || event.type === "events.connected") return undefined;
    if (event.type === AiSessionEventType.MessageDelta) {
      const payload = normalizeAiSessionMessageDeltaEvent(event.payload, instanceId);
      return { ...event, payload, scope: { ...event.scope, instanceId } };
    }
    if (event.type === AiSessionEventType.TimelineItemDelta) {
      const payload = normalizeAiSessionTimelineItemDeltaEvent(event.payload, instanceId);
      return { ...event, payload, scope: { ...event.scope, instanceId } };
    }
    return { ...event, scope: { ...event.scope, instanceId } };
  } catch {
    return undefined;
  }
}
