import { onBeforeUnmount, onMounted, toValue, watch, type MaybeRefOrGetter } from "vue";
import { useQueryClient } from "@tanstack/vue-query";
import { StandardReconnectBackoff } from "@task-handoff/core/core/reconnect";
import { UPDATE_CENTER_TOPIC } from "@task-handoff/protocol/update-center";
import { AiSessionMessageSubscriptionReadyEventType, AiSessionMessageSubscriptionReadySchema, COMPACT_EVENT_ENVELOPE_VERSION, EventKeepalivePongSchema, SessionStreamsHelloEventType, SessionStreamsHelloSchema, normalizeEventEnvelope } from "@task-handoff/protocol/events";
import {
  InstanceAppInventoryEventType,
  InstanceAppInventorySnapshotSchema,
  InstanceLifecycleEventType,
  InstanceLifecycleHeartbeatSchema,
  InstanceLifecycleSnapshotSchema,
  InstanceResourceMetricsEventType,
  InstanceResourceMetricsSchema,
  CloudNodeRelayChangedEventSchema,
  AppManagementDeltaSchema,
  type AppManagementDelta,
  NodeStateProjectionEventSchema,
  NodeJoinedEventSchema,
  type InstanceLifecycleSnapshot,
  type InstanceLifecycleHeartbeat,
  type NodeJoinedEvent,
} from "@task-handoff/protocol/control-plane";
import { AI_SESSION_BUILTIN_PROVIDERS, AiSessionEventType as ProtocolAiSessionEventType, AiSessionTimelineItemDeltaEventSchema, AiSessionTimelineItemEventSchema, normalizeAiSessionMessageDeltaEvent, normalizeAiSessionTimelineItemDeltaEvent, type AiSessionMessagePosition, type AiSessionTimelineItemDeltaEvent, type AiSessionTimelineItemEvent } from "@task-handoff/protocol/ai-sessions";
import { safeParseResponse } from "@task-handoff/protocol/response-validation";
import { ThctlInstanceConnectionsChangedEventSchema, type ThctlInstanceConnectionsChangedEvent } from "@task-handoff/protocol/thctl-instance-connections";
import { TH_MINI_APP_CATALOG_CHANGED_EVENT_TYPE } from "@task-handoff/protocol/th-mini-app-catalog";
import { ControlPlaneNodeFleetUpdatedEventSchema } from "@task-handoff/protocol/control-plane-directory";
import { ControlPlaneAiSessionTriggerBoundEventSchema, ControlPlaneAiSessionTriggerUnboundEventSchema, TriggerIndexSchema, TriggerTemplateChangedEventSchema } from "@task-handoff/protocol/triggers";
import { parseSessionTriggerRuntimeEvent } from "@task-handoff/control-plane-client";
import type { SessionStreamDescriptor } from "@task-handoff/protocol/events";
import type { AppManagementEvent } from "../../api/types";
import type { InstanceResourceMetrics } from "../../api/types";
import type { InstanceTriggerMutationResult } from "../../api/types";
import type { InstanceBoardPayload } from "../../api/types";
import type { TriggerConfig as UiTriggerConfig } from "../../api/types";
import { controlPlaneQueryKeys } from "../../api/queryKeys.ts";
import { getControlledInstanceTriggers } from "../../api/queries.ts";
import { controlPlaneDomainQueryKeys, type ControlPlaneQueryDomain } from "../../api/queryInvalidation.ts";
import { createAuthoritativeQueryRecovery } from "./authoritativeQueryRecovery.ts";
import {
  BROWSER_ACCESS_CHANGED_EVENT,
  BROWSER_ACCESS_REQUEST_CHANGED_EVENT,
  BROWSER_CDP_SOURCE_ENSURE_REQUESTED_EVENT,
  BROWSER_CREATION_CONTEXT_CHANGED_EVENT,
  dispatchBrowserCreationEvent,
} from "./instance-detail/browserCreationEvents.ts";
import { recordAiSessionRead } from "./aiSessionReadDiagnostics.ts";
import { applyInstanceAppInventory, applyInstanceLifecycle, applyInstanceLifecycleHeartbeat, applyNodeFleetState, applyNodeStateProjection } from "./instanceLifecycleCache.ts";
import { applyInstanceSessionTriggerChange, removeInstanceTriggerBinding, replaceInstanceTriggerSnapshot, upsertInstanceTriggerBinding } from "./instanceTriggerCache.ts";
import { TriggerRevisionTracker, triggerEventRevision } from "./triggerEventRecovery.ts";
import { sessionTriggerState } from "./sessionTriggerState.ts";
import { sharedControlPlaneClient } from "../../api/sharedClient.ts";
import { appManagementEventChangesInstanceInventory, controlPlaneEventDomains, relayChangeQueryKeys } from "./eventInvalidation.ts";
import { aiSessionMessageDeltaDemand, aiSessionTimelineDemand } from "./useAiSessionEventDemand.ts";
import { isInstanceAppReady } from "./useInstanceStatus.ts";
import {
  AiSessionEventType,
  AppSessionEventType,
  type AiSessionDeltaResponse,
  type AiSessionMessageDeltaEvent,
  type AppSessionDeltaResponse,
} from "../../api/types";

type EventMessage = {
  id?: string;
  replay?: boolean;
  messagePosition?: AiSessionMessagePosition;
  type?: string;
  topic?: string;
  payload?: unknown;
  event?: unknown;
  scope?: { instanceId?: string; nodeId?: string; [key: string]: unknown };
};

const LIFECYCLE_COMMAND_NOTIFICATIONS = new Set([
  "instance.started",
  "instance.stopped",
  "instance.restarted",
  "instance.image-provisioning-retried",
]);

export function useControlPlaneEvents(input: {
  instanceId?: MaybeRefOrGetter<string>;
  resourceMetricInstanceIds?: MaybeRefOrGetter<string[]>;
  enabled?: MaybeRefOrGetter<boolean>;
  updateCenter?: {
    applyEvent: (payload: unknown) => void;
    onNodeCommit: (nodeId: string) => void;
  };
  aiSessions: {
    applyEvent: (event: AiSessionDeltaResponse["events"][number]) => boolean;
    applyMessageDelta: (payload: AiSessionMessageDeltaEvent, options?: { replay?: boolean; position?: AiSessionMessagePosition }) => boolean;
    recoverActiveMessage: (instanceId: string, sessionId: string, signal: AbortSignal) => Promise<void>;
    activeMessageNeedsRecovery: (instanceId: string, sessionId: string) => boolean;
    applyTimelineItem: (payload: AiSessionTimelineItemEvent) => boolean;
    applyTimelineItemDelta: (payload: AiSessionTimelineItemDeltaEvent) => boolean;
    recoverTimelineItems: () => void;
    recoverDescriptor: (descriptor: SessionStreamDescriptor) => Promise<void>;
  };
  appSessions: {
    applyEvent: (event: AppSessionDeltaResponse["events"][number]) => boolean;
    recoverDescriptor: (descriptor: SessionStreamDescriptor) => Promise<void>;
  };
  appManagement?: {
    applyEvent: (instanceId: string, event: AppManagementEvent | AppManagementDelta) => boolean;
    recoverOpen: () => void | Promise<void>;
  };
  thctlConnections?: {
    applyEvent: (event: ThctlInstanceConnectionsChangedEvent) => void;
    recoverOpen: () => Promise<void>;
  };
  resourceMetrics?: {
    applyEvent: (metrics: InstanceResourceMetrics) => boolean;
    recoverOpen: () => void | Promise<void>;
  };
  imagePullProgress?: {
    applyEvent: (type: string, payload: unknown) => boolean;
    clear?: (instanceId: string) => void;
    reconcileLifecycle?: (lifecycle: InstanceLifecycleSnapshot) => void;
  };
  gitProvisioningProgress?: {
    applyEvent: (type: string, payload: unknown) => boolean;
    clear?: (instanceId: string) => void;
    reconcileLifecycle?: (lifecycle: InstanceLifecycleSnapshot) => void;
  };
  nodes?: {
    joined: (event: NodeJoinedEvent) => void;
  };
  operationApprovals?: {
    applyEvent: (payload: unknown) => void;
    recoverOpen: () => void | Promise<void>;
  };
  notifications?: { applyEvent: (event: EventMessage) => boolean };
  deviceTrust?: {
    applyEvent: (payload: unknown) => void;
    recoverOpen: () => void | Promise<void>;
  };
  thMiniApps?: {
    applyEvent: (payload: unknown) => boolean;
    recoverOpen: () => void | Promise<void>;
  };
  thMiniAppStore?: {
    applyEvent: (payload: unknown) => boolean;
    recoverOpen: () => void | Promise<void>;
  };
  thMiniAppDebug?: {
    applyEvent: (payload: unknown) => boolean;
    recoverOpen: () => void | Promise<void>;
  };
  thMiniAppWidgets?: {
    applyEvent: (payload: unknown) => boolean;
    recoverOpen: () => void | Promise<void>;
  };
  onAuthoritativeState?: (authoritative: boolean, authorizationLost?: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const pendingInvalidationKeys = new Map<string, readonly unknown[]>();
  let invalidationTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let keepaliveTimer: ReturnType<typeof setInterval> | undefined;
  let socket: WebSocket | undefined;
  let closing = false;
  let socketGeneration = 0;
  const reconnectBackoff = new StandardReconnectBackoff();
  const authoritativeRecoveries = ([
    ["desktopTurn", ["desktopTurn", "desktopConnectionOptions"]],
    ["nodes", ["nodeState", "nodeEnrollment"]],
    ["cloudNodeRelay", ["cloudNodeRelay"]],
    ["instances", ["instances"]],
    ["stories", ["stories"]],
    ["thMiniApps", ["thMiniApps"]],
  ] as const).map(([name, domains]) => createAuthoritativeQueryRecovery(
    () => recoverAuthoritativeDomains(domains),
    {
      onFailure: ({ attempt, delay, error }) => console.warn("CONTROL_PLANE_QUERY_RECOVERY_RETRY", {
        name,
        attempt,
        retryDelayMs: delay,
        error: error instanceof Error ? error.message : String(error),
      }),
    },
  ));
  let hasOpened = false;
  const seenTransientEventIds = new Set<string>();
  const triggerRevisions = new TriggerRevisionTracker();
  const instanceProcessIncarnations = new Map<string, string>();
  const messageSubscriptions = new Map<string, {
    requestId: string;
    confirmed: boolean;
    gapDuringRead: boolean;
    recovery?: { controller: AbortController; reading: boolean };
  }>();

  function clearMessageSubscriptions() {
    for (const subscription of messageSubscriptions.values()) subscription.recovery?.controller.abort();
    messageSubscriptions.clear();
  }

  function observeInstanceProcessIncarnation(instanceId: string, processIncarnationId: string | undefined) {
    if (!processIncarnationId) return false;
    const previous = instanceProcessIncarnations.get(instanceId);
    instanceProcessIncarnations.set(instanceId, processIncarnationId);
    return previous !== undefined && previous !== processIncarnationId;
  }

  function recoverActiveMessage(instanceId: string, sessionId: string, force = false) {
    const key = JSON.stringify([instanceId, sessionId]);
    const subscription = messageSubscriptions.get(key);
    if (!subscription?.confirmed || (!force && !input.aiSessions.activeMessageNeedsRecovery(instanceId, sessionId))) return;
    if (subscription.recovery?.reading && !force) {
      subscription.gapDuringRead = true;
      return;
    }
    subscription.recovery?.controller.abort();
    const recovery = { controller: new AbortController(), reading: true };
    subscription.recovery = recovery;
    subscription.gapDuringRead = false;
    void input.aiSessions.recoverActiveMessage(instanceId, sessionId, recovery.controller.signal).then(() => {
      if (subscription.recovery !== recovery || recovery.controller.signal.aborted) return;
      recovery.reading = false;
      if (subscription.gapDuringRead) recoverActiveMessage(instanceId, sessionId);
    }).catch(() => {
      if (subscription.recovery === recovery) subscription.recovery = undefined;
    });
  }

  function connect() {
    if (input.enabled !== undefined && !toValue(input.enabled)) return;
    if (socket && socket.readyState !== WebSocket.CLOSED) return;
    closing = false;
    const generation = ++socketGeneration;
    const current = new WebSocket(eventsUrl(toValue(input.instanceId || "")));
    socket = current;
    current.addEventListener("open", () => {
      if (socket !== current || generation !== socketGeneration) return;
      const recovering = hasOpened;
      hasOpened = true;
      const instanceId = toValue(input.instanceId || "");
      triggerRevisions.reset(instanceId || undefined);
      sendSubscription(current);
      startKeepalive(current);
      for (const recovery of authoritativeRecoveries) void recovery.start();
      queueDomainInvalidation("nodeTrust");
      void input.appManagement?.recoverOpen();
      void input.thMiniApps?.recoverOpen();
      void input.thMiniAppStore?.recoverOpen();
      void input.thMiniAppWidgets?.recoverOpen();
      void input.resourceMetrics?.recoverOpen();
      for (const triggerInstanceId of cachedInstanceIds(instanceId)) {
        void recoverInstanceTriggers(triggerInstanceId);
      }
      void sessionTriggerState.recoverOpen(sharedControlPlaneClient);
      if (recovering) input.aiSessions.recoverTimelineItems();
    });
    current.addEventListener("message", (event) => {
      if (socket === current && generation === socketGeneration) handleMessage(String(event.data));
    });
    current.addEventListener("close", (event) => {
      if (socket !== current || generation !== socketGeneration) return;
      clearMessageSubscriptions();
      input.onAuthoritativeState?.(false, event.code === 4001);
      stopKeepalive();
      stopAuthoritativeRecovery();
      sessionTriggerState.reset();
      socket = undefined;
      if (!closing && !reconnectTimer) {
        const { delay } = reconnectBackoff.next();
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined;
          connect();
        }, delay);
      }
    });
  }

  function disconnect() {
    closing = true;
    socketGeneration += 1;
    const current = socket;
    socket = undefined;
    clearMessageSubscriptions();
    input.onAuthoritativeState?.(false);
    stopAuthoritativeRecovery();
    stopKeepalive();
    sessionTriggerState.reset();
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
    current?.close();
  }

  function sendSubscription(target = socket) {
    if (!target || target.readyState !== WebSocket.OPEN) return;
    const instanceId = toValue(input.instanceId || "");
    const messageDeltaDemand = aiSessionMessageDeltaDemand.value;
    const scopedMessageDeltaDemanded = Boolean(instanceId) && (
      messageDeltaDemand.allInstances || messageDeltaDemand.instanceIds.includes(instanceId)
    );
    const selectedSessions = aiSessionTimelineDemand.value.filter((entry) => (
      (!instanceId || instanceId === entry.instanceId)
      && (messageDeltaDemand.allInstances || messageDeltaDemand.instanceIds.includes(entry.instanceId))
    ));
    const selectedKeys = new Set(selectedSessions.map((entry) => JSON.stringify([entry.instanceId, entry.sessionId])));
    for (const [key, subscription] of messageSubscriptions) {
      if (selectedKeys.has(key)) continue;
      subscription.recovery?.controller.abort();
      messageSubscriptions.delete(key);
    }
    const messageSubscriptionRequests = selectedSessions.map((entry) => {
      const key = JSON.stringify([entry.instanceId, entry.sessionId]);
      let subscription = messageSubscriptions.get(key);
      if (!subscription) {
        const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
        subscription = { requestId, confirmed: false, gapDuringRead: false };
        messageSubscriptions.set(key, subscription);
      }
      return { instanceId: entry.instanceId, sessionId: entry.sessionId, requestId: subscription.requestId };
    });
    target.send(JSON.stringify({
      v: 1,
      type: "subscribe",
      eventEnvelopeVersion: COMPACT_EVENT_ENVELOPE_VERSION,
      aiSessionHierarchy: { subagents: true, nextInputSuggestion: true, resourceMentions: true, browserTargetMentions: true, instanceMentions: true, sideChats: true, builtinProviders: [...AI_SESSION_BUILTIN_PROVIDERS] },
      topics: ["*"],
      appManagementDeltas: true,
      ...(instanceId ? { instanceIds: [instanceId] } : {}),
      ...(input.resourceMetrics ? { metricInstanceIds: toValue(input.resourceMetricInstanceIds || []) } : {}),
      aiSessionTransient: {
        messageDeltas: instanceId
          ? { allInstances: false, instanceIds: scopedMessageDeltaDemanded ? [instanceId] : [] }
          : messageDeltaDemand,
        timelineAllSessions: false,
        timelineSessions: aiSessionTimelineDemand.value.filter((entry) => !instanceId || entry.instanceId === instanceId),
        ...(messageSubscriptionRequests.length ? { messageSubscriptionRequests } : {}),
      },
    }));
  }

  function startKeepalive(target: WebSocket) {
    stopKeepalive();
    keepaliveTimer = setInterval(() => {
      if (socket !== target || target.readyState !== WebSocket.OPEN) return;
      target.send(JSON.stringify({ v: 1, type: "ping", sentAt: new Date().toISOString() }));
    }, 20_000);
  }

  function stopKeepalive() {
    if (keepaliveTimer) clearInterval(keepaliveTimer);
    keepaliveTimer = undefined;
  }

  function handleMessage(raw: string) {
    try {
      const message = JSON.parse(raw) as EventMessage;
      if (EventKeepalivePongSchema.safeParse(message).success) return;
      const instanceId = toValue(input.instanceId || "");
      if (message.type === SessionStreamsHelloEventType) {
        const parsed = safeParseResponse(SessionStreamsHelloSchema, message.payload);
        if (!parsed.success) {
          closing = true;
          console.error("SESSION_STREAM_PROTOCOL_INCOMPATIBLE", parsed.error.issues);
          socket?.close(1002, "Incompatible session stream protocol.");
          return;
        }
        const hello = parsed.data;
        // Transport open is not recovery: reset only after the authoritative
        // session-stream handshake succeeds.
        reconnectBackoff.reset();
        input.onAuthoritativeState?.(true);
        void input.operationApprovals?.recoverOpen();
        void input.deviceTrust?.recoverOpen();
        void input.thctlConnections?.recoverOpen();
        void input.thMiniAppDebug?.recoverOpen();
        void input.thMiniAppWidgets?.recoverOpen();
        restoreCodexSubscriptions();
        // Browser creation context is per instance and has no global store.
        // Every mounted browser surface refetches its authoritative snapshot.
        dispatchBrowserCreationEvent(BROWSER_CREATION_CONTEXT_CHANGED_EVENT, {});
        dispatchBrowserCreationEvent(BROWSER_ACCESS_REQUEST_CHANGED_EVENT, {});
        void queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.settings });
        for (const descriptor of hello.streams.filter((stream) => !instanceId || stream.instanceId === instanceId)) {
          if (descriptor.topic === "app.sessions") void input.appSessions.recoverDescriptor(descriptor);
          if (descriptor.topic === "ai.sessions") void input.aiSessions.recoverDescriptor(descriptor);
        }
        return;
      }
      // Browser access approvals are instance-owned but must reach the global
      // approval center even while another instance detail is open.
      const events = normalizedEvents(message).filter((event) =>
        event.type === "browser.access.request.changed"
        || event.type === "browser.access.changed"
        || event.type === "browser.cdp-access.source-ensure-requested"
        || !instanceId
        || !eventInstanceId(event)
        || eventInstanceId(event) === instanceId
      );
      const handled = events.map(applyToCache).some(Boolean);
      if (!handled) scheduleTargetedInvalidation(events);
    } catch (error) {
      console.warn("CONTROL_PLANE_EVENT_INVALID", error);
    }
  }

  function applyToCache(event: EventMessage) {
    if (input.notifications?.applyEvent(event)) return true;
    if (event.type === AgentSubscriptionEventType.Updated) {
      applyCodexSubscriptionEvent(event);
      return true;
    }
    if (event.topic === UPDATE_CENTER_TOPIC) {
      input.updateCenter?.applyEvent(event.payload);
      return true;
    }
    if (event.type === "node.update.committed" && event.scope?.nodeId) {
      input.updateCenter?.onNodeCommit(event.scope.nodeId);
      return true;
    }
    if (event.type === "thctl.instance-connections.changed") {
      const parsed = safeParseResponse(ThctlInstanceConnectionsChangedEventSchema, event.payload);
      if (parsed.success && parsed.data.instanceId === event.scope?.instanceId) {
        input.thctlConnections?.applyEvent(parsed.data);
      }
      return true;
    }
    if (event.type === "browser.creation-context.changed" || event.type === "browser.creation.changed") {
      dispatchBrowserCreationEvent(BROWSER_CREATION_CONTEXT_CHANGED_EVENT, {
        instanceId: eventInstanceId(event),
        payload: event.payload,
      });
      return true;
    }
    if (event.type === "browser.policy.changed") {
      void queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.settings });
      dispatchBrowserCreationEvent(BROWSER_ACCESS_REQUEST_CHANGED_EVENT, {});
      return true;
    }
    if (event.type === "browser.access.changed") {
      dispatchBrowserCreationEvent(BROWSER_ACCESS_CHANGED_EVENT, {
        instanceId: eventInstanceId(event),
        payload: event.payload,
      });
      return true;
    }
    if (event.type === "browser.access.request.changed") {
      dispatchBrowserCreationEvent(BROWSER_ACCESS_REQUEST_CHANGED_EVENT, {
        instanceId: eventInstanceId(event),
        payload: event.payload,
      });
      return true;
    }
    if (event.type === "browser.cdp-access.source-ensure-requested") {
      dispatchBrowserCreationEvent(BROWSER_CDP_SOURCE_ENSURE_REQUESTED_EVENT, {
        instanceId: eventInstanceId(event),
        payload: event.payload,
      });
      return true;
    }
    if (event.type === "operation-approval.changed") {
      input.operationApprovals?.applyEvent(event.payload);
      return true;
    }
    if (event.type === "device-trust.changed") {
      input.deviceTrust?.applyEvent(event.payload);
      return true;
    }
    if (event.type === "th-mini-app.debug.request.changed" || event.type === "th-mini-app.debug.session.changed") {
      return input.thMiniAppDebug?.applyEvent(event.payload) ?? false;
    }
    if (event.type === "th-mini-app.session-widget.changed" || event.type === "th-mini-app.agent-invocation.requested" || event.type === "th-mini-app.agent-invocation.cancelled" || event.type === "th-mini-app.agent-invoked") {
      return input.thMiniAppWidgets?.applyEvent(event.payload) ?? false;
    }
    if (event.type === TH_MINI_APP_CATALOG_CHANGED_EVENT_TYPE) {
      const handled = input.thMiniAppStore?.applyEvent(event.payload) ?? false;
      if (!handled) void input.thMiniAppStore?.recoverOpen();
      return true;
    }
    if (event.type?.startsWith("th-mini-app.")) {
      const handled = input.thMiniApps?.applyEvent(event.payload) ?? false;
      if (!handled) void input.thMiniApps?.recoverOpen();
      return handled;
    }
    if (event.type === "node.control-plane-trust.changed") {
      const nodeId = event.scope?.nodeId ?? (event.payload as { nodeId?: unknown } | undefined)?.nodeId;
      if (typeof nodeId !== "string" || !nodeId) return false;
      queueInvalidation(controlPlaneQueryKeys.nodeControlPlaneTrust(nodeId));
      return true;
    }
    if (event.type === "node.cloud-relay.bound") {
      queueDomainInvalidation("cloudNodeRelay");
      return true;
    }
    if (event.type === "cloud-node-relay.changed") {
      const change = safeParseResponse(CloudNodeRelayChangedEventSchema, event.payload);
      if (!change.success) return false;
      for (const key of relayChangeQueryKeys(change.data)) queueInvalidation(key);
      return true;
    }
    if (event.type && LIFECYCLE_COMMAND_NOTIFICATIONS.has(event.type)) {
      return true;
    }
    if (event.type?.startsWith("instance.ai-session.") || event.type?.startsWith("instance.app-session.")) {
      // These are operation receipts, not instance resource mutations. AI/App
      // Session stream events own the resulting state; treating the receipts as
      // `instances` invalidations refetches the board after every session action.
      return true;
    }
    if (event.type === "trigger.deployment.bound") {
      const bound = safeParseResponse(ControlPlaneAiSessionTriggerBoundEventSchema, event.payload);
      if (!bound.success) return false;
      if (bound.data.mutation) {
        upsertInstanceTriggerBinding(queryClient, bound.data.instanceId, bound.data.mutation as InstanceTriggerMutationResult);
      } else {
        // Compatibility for v0.0.23: recover the authoritative instance
        // trigger snapshot when the event predates embedded mutation results.
        void recoverInstanceTriggers(bound.data.instanceId);
      }
      queueInvalidation(["control-plane-triggers"]);
      return true;
    }
    if (event.type === "trigger.deployment.unbound") {
      const unbound = safeParseResponse(ControlPlaneAiSessionTriggerUnboundEventSchema, event.payload);
      if (!unbound.success) return false;
      removeInstanceTriggerBinding(queryClient, unbound.data.instanceId, unbound.data.sessionId, unbound.data.configHash);
      void recoverInstanceTriggers(unbound.data.instanceId);
      queueInvalidation(["control-plane-triggers"]);
      return true;
    }
    if (event.type === "trigger.template.changed") {
      if (!safeParseResponse(TriggerTemplateChangedEventSchema, event.payload).success) return false;
      queueInvalidation(["control-plane-trigger-templates"]);
      queueInvalidation(["control-plane-triggers"]);
      return true;
    }
    if (event.type === "trigger.created" || event.type === "trigger.deleted" || event.type === "trigger.applied"
      || (event.type === "trigger.updated" && !eventInstanceId(event))) {
      queueInvalidation(["control-plane-trigger-templates"]);
      queueInvalidation(["control-plane-triggers"]);
      return true;
    }
    if (event.type === "trigger.updated" && eventInstanceId(event)) {
      // Compatibility for v0.0.69: older instances publish the full v1 trigger
      // index here, and current instances retain it for legacy template/session
      // mutations that old clients still consume. Keep the typed full recovery
      // until that support window ends; current run/presence traffic uses the
      // revisioned trigger events below instead.
      const snapshot = safeParseResponse(TriggerIndexSchema, event.payload);
      if (snapshot.success) {
        replaceInstanceTriggerSnapshot(queryClient, eventInstanceId(event)!, {
          schemaVersion: 1,
          revision: snapshot.data.revision,
          activeSessionTriggerSessionIds: snapshot.data.activeSessionTriggerSessionIds,
          configs: snapshot.data.configs.flatMap((config): UiTriggerConfig[] => (
            config.source ? [{ ...config, source: config.source }] : []
          )),
          deployments: snapshot.data.deployments,
          runtime: snapshot.data.runtime,
          recentRuns: snapshot.data.recentRuns,
        });
      } else {
        void recoverInstanceTriggers(eventInstanceId(event)!);
      }
      queueInvalidation(["control-plane-triggers"]);
      return true;
    }
    if (event.type === "trigger.session.changed" || event.type === "trigger.run.changed" || event.type === "trigger.script-runtime.changed") {
      const runtimeEvent = parseSessionTriggerRuntimeEvent(event.payload);
      if (!runtimeEvent) return false;
      sessionTriggerState.applyRuntimeEvent(runtimeEvent, sharedControlPlaneClient);
      if (runtimeEvent.kind === "run") return true;
      if (runtimeEvent.kind === "script-runtime") return true;
      const sessionChange = runtimeEvent.payload;
      applyInstanceSessionTriggerChange(queryClient, {
        instanceId: sessionChange.instanceId,
        sessionId: sessionChange.sessionId,
        sessionTriggerId: sessionChange.sessionTriggerId,
        kind: sessionChange.change,
        state: sessionChange.state,
        sessionActive: sessionChange.sessionActive,
      });
      if (sessionChange.change === "created" || sessionChange.change === "removed") {
        queueInvalidation(["control-plane-triggers"]);
      }
      return true;
    }
    if (event.type?.startsWith("trigger.") && eventInstanceId(event)) {
      const instanceId = eventInstanceId(event)!;
      const revision = triggerEventRevision(event.payload);
      if (revision !== undefined) {
        const observation = triggerRevisions.observe(instanceId, revision);
        if (!observation.accepted) return true;
        if (observation.gap) {
          console.warn("CONTROL_PLANE_TRIGGER_REVISION_GAP", { instanceId, revision });
        }
      }
      void recoverInstanceTriggers(instanceId);
      queueInvalidation(["control-plane-triggers"]);
      return true;
    }
    if (event.type?.startsWith("image.pull.")) {
      return input.imagePullProgress?.applyEvent(event.type, event.payload) || false;
    }
    if (event.type?.startsWith("git.provisioning.")) {
      return input.gitProvisioningProgress?.applyEvent(event.type, event.payload) || false;
    }
    if (event.type === AiSessionMessageSubscriptionReadyEventType) {
      const ready = AiSessionMessageSubscriptionReadySchema.safeParse(event.payload);
      if (!ready.success) return false;
      for (const [key, subscription] of messageSubscriptions) {
        if (subscription.requestId !== ready.data.requestId) continue;
        const [instanceId, sessionId] = JSON.parse(key) as [string, string];
        if (instanceId !== ready.data.instanceId) continue;
        if (ready.data.sessionId !== undefined && sessionId !== ready.data.sessionId) continue;
        subscription.confirmed = true;
        if (ready.data.hasActiveMessage !== false) recoverActiveMessage(instanceId, sessionId, true);
        break;
      }
      return true;
    }
    if (event.type === AiSessionEventType.MessageDelta) {
      if (event.id && seenTransientEventIds.has(event.id)) return true;
      if (event.id) rememberTransientEventId(event.id);
      const payload = event.payload as AiSessionMessageDeltaEvent;
      const applied = input.aiSessions.applyMessageDelta(payload, { replay: event.replay, position: event.messagePosition });
      if (applied && event.messagePosition) recoverActiveMessage(payload.instanceId, payload.sessionId);
      return applied;
    }
    if (event.type === AiSessionEventType.TimelineItem) {
      if (event.id && seenTransientEventIds.has(event.id)) return true;
      if (event.id) rememberTransientEventId(event.id);
      const item = safeParseResponse(AiSessionTimelineItemEventSchema, event.payload);
      return item.success ? input.aiSessions.applyTimelineItem(item.data) : false;
    }
    if (event.type === AiSessionEventType.TimelineItemDelta) {
      if (event.id && seenTransientEventIds.has(event.id)) return true;
      if (event.id) rememberTransientEventId(event.id);
      const delta = safeParseResponse(AiSessionTimelineItemDeltaEventSchema, event.payload);
      return delta.success ? input.aiSessions.applyTimelineItemDelta(delta.data) : false;
    }
    if (event.type === AiSessionEventType.Snapshot || event.type === AiSessionEventType.Patch || event.type === AiSessionEventType.Removed) {
      const sessionEvent = { type: event.type, payload: event.payload } as AiSessionDeltaResponse["events"][number];
      const accepted = input.aiSessions.applyEvent(sessionEvent);
      const meta = sessionEvent.payload?.meta;
      recordAiSessionRead("authority.event", {
        eventId: event.id, eventType: event.type, instanceId: meta?.instanceId,
        streamId: meta?.streamId, revision: meta?.revision, previousRevision: meta?.previousRevision,
        traceId: meta?.traceId, accepted,
      });
      return accepted;
    }
    if (event.type === AppSessionEventType.Snapshot || event.type === AppSessionEventType.Patch || event.type === AppSessionEventType.Removed) {
      return input.appSessions.applyEvent({ type: event.type, payload: event.payload } as AppSessionDeltaResponse["events"][number]);
    }
    if (event.type === "app.management" && event.scope?.instanceId && event.payload && typeof event.payload === "object") {
      const appManagementEvent = "current" in event.payload
        ? AppManagementDeltaSchema.parse(event.payload)
        : event.payload as AppManagementEvent;
      const handled = input.appManagement?.applyEvent(event.scope.instanceId, appManagementEvent) || false;
      // Installing or removing an app changes the instance's launchable-app
      // inventory. That projection is part of the instance board snapshot, not
      // the app-management stream, so recover the board when the operation ends.
      if (appManagementEventChangesInstanceInventory(appManagementEvent)) {
        queueInvalidation(controlPlaneQueryKeys.instanceBoard);
      }
      return handled;
    }
    if (event.type === InstanceResourceMetricsEventType.Snapshot && event.payload && typeof event.payload === "object") {
      const metrics = safeParseResponse(InstanceResourceMetricsSchema, event.payload);
      if (!metrics.success || event.scope?.instanceId !== metrics.data.instanceId) return false;
      return input.resourceMetrics?.applyEvent(metrics.data) || false;
    }
    if (event.type === InstanceAppInventoryEventType.Snapshot) {
      const inventory = safeParseResponse(InstanceAppInventorySnapshotSchema, event.payload);
      if (!inventory.success || event.scope?.instanceId !== inventory.data.instanceId) return false;
      return applyInstanceAppInventory(queryClient, inventory.data);
    }
    if (event.type === InstanceLifecycleEventType.Snapshot) {
      const lifecycle = safeParseResponse(InstanceLifecycleSnapshotSchema, event.payload);
      if (!lifecycle.success || event.scope?.instanceId !== lifecycle.data.instanceId) return false;
      const incarnationChanged = observeInstanceProcessIncarnation(lifecycle.data.instanceId, lifecycle.data.processIncarnationId);
      input.imagePullProgress?.reconcileLifecycle?.(lifecycle.data);
      input.gitProvisioningProgress?.reconcileLifecycle?.(lifecycle.data);
      const applied = applyInstanceLifecycle(queryClient, lifecycle.data);
      if (incarnationChanged) {
        void sessionTriggerState.recoverInstance(lifecycle.data.instanceId, sharedControlPlaneClient);
      }
      return applied;
    }
    if (event.type === InstanceLifecycleEventType.Heartbeat) {
      const heartbeat = safeParseResponse(InstanceLifecycleHeartbeatSchema, event.payload);
      if (!heartbeat.success || event.scope?.instanceId !== heartbeat.data.instanceId) return false;
      return applyInstanceLifecycleHeartbeat(queryClient, heartbeat.data as InstanceLifecycleHeartbeat);
    }
    if (event.type === "node.connection.updated" || event.type === "node.proxy-state.updated") {
      const state = safeParseResponse(NodeStateProjectionEventSchema, event.payload);
      // Compatibility for v0.0.23: older producers send internal observation
      // payloads. Returning false preserves the authoritative query fallback.
      return state.success ? applyNodeStateProjection(queryClient, state.data) : false;
    }
    if (event.type === "node.fleet.updated") {
      const state = safeParseResponse(ControlPlaneNodeFleetUpdatedEventSchema, event.payload);
      if (!state.success) return false;
      // Diagnostic-only fleet changes can be applied in place. The gateway is
      // the only boundary that can compare the old and new resource projection;
      // when it reports a semantic content change, recover the authoritative
      // topic query instead of pretending this metadata-only event contains rows.
      applyNodeFleetState(queryClient, state.data);
      // Compatibility for v0.0.23: absence means the old producer could not
      // distinguish diagnostic churn from a resource change, so recover the
      // authoritative topic. Current producers explicitly send false.
      return state.data.contentChanged === false;
    }
    if (event.type === "node.joined") {
      const joined = safeParseResponse(NodeJoinedEventSchema, event.payload);
      if (!joined.success) return false;
      input.nodes?.joined(joined.data);
      return false;
    }
    return false;
  }

  async function recoverInstanceTriggers(instanceId: string) {
    const instance = cachedInstance(instanceId);
    // Older trigger events can arrive during reconnect replay. Do not proxy a
    // recovery request while the authoritative instance is stopped, restarting,
    // or otherwise unable to accept traffic; the board snapshot owns that state.
    if (instance && !isInstanceAppReady(instance)) return;
    const observedAt = new Date().toISOString();
    try {
      const snapshot = await getControlledInstanceTriggers(instanceId);
      triggerRevisions.baseline(instanceId, snapshot.revision);
      replaceInstanceTriggerSnapshot(queryClient, instanceId, snapshot, observedAt);
    } catch (error) {
      console.warn("CONTROL_PLANE_TRIGGER_RECOVERY_FAILED", { instanceId, error });
    }
  }

  async function recoverAuthoritativeDomains(domains: readonly ControlPlaneQueryDomain[]) {
    await Promise.all(controlPlaneDomainQueryKeys(domains).map((queryKey) => queryClient.invalidateQueries(
      { queryKey },
      { throwOnError: true },
    )));
  }

  function stopAuthoritativeRecovery() {
    for (const recovery of authoritativeRecoveries) recovery.stop();
  }

  function cachedInstanceIds(scopeInstanceId: string) {
    const ids = new Set<string>();
    for (const [, payload] of queryClient.getQueriesData<InstanceBoardPayload>({ queryKey: controlPlaneQueryKeys.instanceBoard })) {
      for (const instance of payload?.data || []) {
        if (!scopeInstanceId || instance.id === scopeInstanceId) ids.add(instance.id);
      }
    }
    return ids;
  }

  function cachedInstance(instanceId: string) {
    for (const [, payload] of queryClient.getQueriesData<InstanceBoardPayload>({ queryKey: controlPlaneQueryKeys.instanceBoard })) {
      const instance = payload?.data?.find((entry) => entry.id === instanceId);
      if (instance) return instance;
    }
    return undefined;
  }

  function rememberTransientEventId(id: string) {
    seenTransientEventIds.delete(id);
    seenTransientEventIds.add(id);
    while (seenTransientEventIds.size > 10_000) seenTransientEventIds.delete(seenTransientEventIds.values().next().value!);
  }

  function scheduleTargetedInvalidation(events: EventMessage[]) {
    const topics = new Set(events.map((event) => event.topic).filter(Boolean));
    if (topics.has("triggers")) queueInvalidation(["control-plane-triggers"]);
    for (const queryKey of controlPlaneDomainQueryKeys(controlPlaneEventDomains(events))) queueInvalidation(queryKey);
  }

  function queueInvalidation(queryKey: readonly unknown[]) {
    pendingInvalidationKeys.set(JSON.stringify(queryKey), queryKey);
    if (invalidationTimer) return;
    invalidationTimer = setTimeout(() => {
      invalidationTimer = undefined;
      const keys = [...pendingInvalidationKeys.values()];
      pendingInvalidationKeys.clear();
      for (const key of keys) void queryClient.invalidateQueries({ queryKey: key });
    }, 100);
  }

  function queueDomainInvalidation(domain: ControlPlaneQueryDomain) {
    for (const queryKey of controlPlaneDomainQueryKeys([domain])) queueInvalidation(queryKey);
  }

  onMounted(connect);
  watch(() => input.enabled === undefined || toValue(input.enabled), (enabled) => {
    if (enabled) connect();
    else disconnect();
  });
  watch(() => toValue(input.instanceId || ""), () => {
    disconnect();
    connect();
  });
  watch([aiSessionMessageDeltaDemand, aiSessionTimelineDemand], () => {
    sendSubscription(socket);
  }, { deep: false });
  watch(() => JSON.stringify(toValue(input.resourceMetricInstanceIds || [])), () => {
    // Metrics scope is independent from AI transient replay. Re-sending an old
    // replay cursor here would incorrectly retrigger the HTTP recovery barrier.
    sendSubscription(socket);
  });
  onBeforeUnmount(() => {
    disconnect();
    reconnectBackoff.reset();
    if (invalidationTimer) clearTimeout(invalidationTimer);
  });
}

function eventsUrl(instanceId = "") {
  const url = new URL("/api/events", window.location.origin);
  url.searchParams.set("aiSessionTransient", "1");
  url.searchParams.set("resourceMetricsScope", "1");
  if (instanceId) url.searchParams.set("instanceId", instanceId);
  url.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

function normalizedEvents(message: EventMessage): EventMessage[] {
  const candidate = message.type === "node-agent.event.forwarded" ? message.event : message;
  const normalized = normalizeEventEnvelope(candidate, message.scope);
  if (!normalized) return [];
  const instanceId = normalized.scope?.instanceId;
  if (normalized.type === ProtocolAiSessionEventType.MessageDelta && instanceId) {
    try {
      normalized.payload = normalizeAiSessionMessageDeltaEvent(normalized.payload, instanceId);
    } catch {
      return [];
    }
  }
  if (normalized.type === ProtocolAiSessionEventType.TimelineItemDelta && instanceId) {
    try {
      normalized.payload = normalizeAiSessionTimelineItemDeltaEvent(normalized.payload, instanceId);
    } catch {
      return [];
    }
  }
  return [normalized];
}

function eventInstanceId(event: EventMessage) {
  if (event.scope?.instanceId) return event.scope.instanceId;
  if (event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)) {
    const instanceId = (event.payload as { instanceId?: unknown }).instanceId;
    return typeof instanceId === "string" ? instanceId : undefined;
  }
  return undefined;
}
import { AgentSubscriptionEventType } from "@task-handoff/protocol/agent-subscription";
import { applyCodexSubscriptionEvent, restoreCodexSubscriptions } from "./useCodexSubscription";
