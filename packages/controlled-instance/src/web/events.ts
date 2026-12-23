import { AiSessionEventType, AiSessionMessageDeltaEventSchema, AiSessionPatchEventSchema, AiSessionRemovedEventSchema, AiSessionSnapshotEventSchema, AiSessionTimelineItemDeltaEventSchema, compactAiSessionMessageDeltaEvent, compactAiSessionTimelineItemDeltaEvent, projectAiSessionStreamEventForConsumer, type AiSessionConsumerProjectionContext, type AiSessionStreamEvent } from "@task-handoff/protocol/ai-sessions";
import { COMPACT_EVENT_ENVELOPE_VERSION, AiSessionMessageSubscriptionReadyEventType, AiSessionTransientSubscriptionSchema, aiSessionTransientSubscriptionAccepts, eventTopic, projectEventEnvelope, type AiSessionTransientSubscription, type EventEnvelope, type EventScope } from "@task-handoff/protocol/events";
import { AiSessionConsumerHierarchyCapabilitiesSchema, type AiSessionConsumerHierarchyCapabilities } from "@task-handoff/protocol/ai-session-provider-capabilities";

export type WebEvent<T = unknown> = EventEnvelope<T>;

type WebEventClient = {
  readyState: number;
  OPEN: number;
  bufferedAmount?: number;
  send: (value: string) => void;
  close?: (code?: number, reason?: string) => void;
  on: (event: "close" | "message", listener: (value?: unknown) => void) => void;
  topics?: Set<string>;
  aiSessionTransient?: AiSessionTransientSubscription;
  eventEnvelopeVersion?: 1 | typeof COMPACT_EVENT_ENVELOPE_VERSION;
  aiSessionHierarchy?: AiSessionConsumerHierarchyCapabilities;
};

const MAX_EVENT_CLIENT_BUFFERED_BYTES = 16 * 1024 * 1024;
const MAX_TRANSIENT_REPLAY_BYTES = 32 * 1024 * 1024;
const MAX_TRANSIENT_REPLAY_EVENTS = 20_000;
// The transient cursor covers the subscribe window and short connection blips.
// Session history is re-readable over HTTP, so a cursor that is older than this
// window (a client that stayed connected while its request aged) must not drag
// the whole retained buffer over the Relay again.
const TRANSIENT_REPLAY_LOOKBACK_MS = 5 * 60_000;
const SETTLED_TIMELINE_ACTIVITY_STATUSES = new Set(["completed", "failed"]);

type RetainedTransientEvent = { event: WebEvent; encoded: string; bytes: number };

type TransientEventIdentity = {
  sessionId: string;
  itemId?: string;
  turnId?: string;
  settledTimelineItem: boolean;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/**
 * Identity of one retained transient event. Timeline items and their streaming
 * deltas carry the same session/item/turn triple, which is what lets a settled
 * item release everything retained for it.
 */
function transientEventIdentity(event: WebEvent): TransientEventIdentity | undefined {
  if (event.type !== AiSessionEventType.MessageDelta && event.type !== AiSessionEventType.TimelineItem && event.type !== AiSessionEventType.TimelineItemDelta) return undefined;
  const payload = record(event.payload);
  if (typeof payload?.sessionId !== "string") return undefined;
  const item = record(payload.item);
  const status = typeof item?.status === "string" ? item.status : undefined;
  const timelineItem = event.type !== AiSessionEventType.MessageDelta;
  return {
    sessionId: payload.sessionId,
    itemId: typeof item?.id === "string" ? item.id : typeof payload.itemId === "string" ? payload.itemId : undefined,
    turnId: typeof item?.turnId === "string" ? item.turnId : typeof payload.turnId === "string" ? payload.turnId : undefined,
    settledTimelineItem: timelineItem && status !== undefined && SETTLED_TIMELINE_ACTIVITY_STATUSES.has(status),
  };
}

function transientItemKey(identity: TransientEventIdentity | undefined) {
  return identity?.itemId ? `${identity.sessionId}\0${identity.itemId}` : undefined;
}

function transientTurnKey(identity: TransientEventIdentity | undefined) {
  return identity?.turnId ? `${identity.sessionId}\0${identity.turnId}` : undefined;
}

function eventId() {
  return `evt_${Date.now().toString(36)}_${Math.random().toString(16).slice(2)}`;
}

export class WebEventBus {
  private readonly clients = new Set<WebEventClient>();
  private readonly transientReplay: RetainedTransientEvent[] = [];
  private readonly now: () => number;
  private transientReplayBytes = 0;
  private seq = 0;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  connect(socket: { readyState: number; OPEN: number; send: (value: string) => void; on: (event: "close" | "message", listener: (value?: unknown) => void) => void }, options: { instanceId?: string; expectsTransientSubscription?: boolean; aiSessionHierarchy?: unknown; hasActiveMessage?: (sessionId: string) => boolean } = {}) {
    const client = socket as WebEventClient;
    client.topics = new Set(["*"]);
    if (options.expectsTransientSubscription) client.aiSessionTransient = AiSessionTransientSubscriptionSchema.parse({});
    client.aiSessionHierarchy = AiSessionConsumerHierarchyCapabilitiesSchema.parse(options.aiSessionHierarchy);
    this.clients.add(socket);
    socket.on("close", () => {
      this.clients.delete(socket);
    });
    socket.on("message", (value) => {
      const message = parseClientMessage(value);
      if (message?.type === "subscribe") {
        const requestKey = (request: { instanceId: string; requestId: string; sessionId?: string }) => JSON.stringify([request.instanceId, request.requestId, request.sessionId ?? null]);
        const previousRequests = new Set(client.aiSessionTransient?.messageSubscriptionRequests?.map(requestKey));
        client.topics = new Set(message.topics === undefined ? ["*"] : message.topics);
        client.aiSessionTransient = message.aiSessionTransient;
        client.eventEnvelopeVersion = message.eventEnvelopeVersion ?? 1;
        client.aiSessionHierarchy = message.aiSessionHierarchy;
        if (message.aiSessionTransient?.replaySince) this.replayTransient(client, message.aiSessionTransient.replaySince);
        for (const request of message.aiSessionTransient?.messageSubscriptionRequests ?? []) {
          if (!previousRequests.has(requestKey(request)) && request.instanceId === options.instanceId && subscribed(client.topics, "ai.sessions", AiSessionEventType.MessageDelta)
            && aiSessionTransientSubscriptionAccepts(client.aiSessionTransient, { type: AiSessionEventType.MessageDelta, payload: request })) {
            const hasActiveMessage = request.sessionId === undefined || !options.hasActiveMessage
              ? undefined
              : options.hasActiveMessage(request.sessionId);
            const payload = hasActiveMessage === undefined ? request : { ...request, hasActiveMessage };
            const frame = encodedEvent(this.createEvent(AiSessionMessageSubscriptionReadyEventType, payload), client.eventEnvelopeVersion);
            if (!this.sendClient(client, frame.encoded, frame.bytes)) break;
          }
        }
      }
    });
  }

  publish<T>(
    type: string,
    payload: T,
    messagePosition?: EventEnvelope["messagePosition"],
    projection?: AiSessionConsumerProjectionContext,
    scope?: EventScope,
  ): WebEvent<T> {
    this.pruneSettledMessageReplay(type, payload);
    const event = this.createEvent(type, payload, scope);
    if (messagePosition) event.messagePosition = messagePosition;
    const topic = event.topic;
    const encoded = JSON.stringify(event);
    const encodedBytes = Buffer.byteLength(encoded, "utf8");
    this.retainTransient(event, encoded, encodedBytes);
    for (const client of this.clients) {
      if (client.readyState === client.OPEN && subscribed(client.topics, topic, type) && aiSessionTransientSubscriptionAccepts(client.aiSessionTransient, event)) {
        const projected = projectAuthorityEvent(event, client.aiSessionHierarchy, projection);
        const frame = projected === event
          ? client.eventEnvelopeVersion === COMPACT_EVENT_ENVELOPE_VERSION ? encodedCompactEvent(event) : { encoded, bytes: encodedBytes }
          : encodedEvent(projected, client.eventEnvelopeVersion);
        this.sendClient(client, frame.encoded, frame.bytes);
      }
    }
    return event;
  }

  private retainTransient(event: WebEvent, encoded: string, bytes: number) {
    if (event.type !== AiSessionEventType.MessageDelta && event.type !== AiSessionEventType.TimelineItem && event.type !== AiSessionEventType.TimelineItemDelta) return;
    // A settled activity is complete: its final body is in Timeline history and
    // its summary is in the authority snapshot, so retaining it only made every
    // reconnect re-send entire finished turns over the Relay.
    const identity = transientEventIdentity(event);
    const itemKey = transientItemKey(identity);
    if (identity?.settledTimelineItem) {
      this.dropRetainedTransientItem(itemKey);
      return;
    }
    this.transientReplay.push({ event, encoded, bytes });
    this.transientReplayBytes += bytes;
    if (itemKey && event.type === AiSessionEventType.TimelineItem) this.dropSupersededItemSnapshots(itemKey);
    while (this.transientReplay.length > MAX_TRANSIENT_REPLAY_EVENTS || this.transientReplayBytes > MAX_TRANSIENT_REPLAY_BYTES) {
      this.transientReplayBytes -= this.transientReplay.shift()!.bytes;
    }
  }

  /**
   * A Timeline item snapshot replaces the item it names, so the older snapshots of
   * that item are dead weight on the next reconnect. Providers re-publish the same
   * item on every discovery scan, status change, and tool-call counter tick - one
   * `user-message` item was retained ten times in a single reconnect - and a client
   * that reconnects only needs the newest copy.
   *
   * Snapshots that have a streamed delta after them stay: that delta arrives before
   * the item is known again and is applied on top of the snapshot the client already
   * holds, so dropping the snapshot under it would re-append the streamed text.
   */
  private dropSupersededItemSnapshots(key: string) {
    let lastSnapshotIndex = -1;
    let lastDeltaIndex = -1;
    for (let index = 0; index < this.transientReplay.length; index += 1) {
      const entry = this.transientReplay[index];
      if (transientItemKey(transientEventIdentity(entry.event)) !== key) continue;
      if (entry.event.type === AiSessionEventType.TimelineItem) lastSnapshotIndex = index;
      else lastDeltaIndex = index;
    }
    if (lastSnapshotIndex <= lastDeltaIndex) return;
    const retained = this.transientReplay.filter((entry, index) => {
      if (index <= lastDeltaIndex || index >= lastSnapshotIndex) return true;
      return entry.event.type !== AiSessionEventType.TimelineItem
        || transientItemKey(transientEventIdentity(entry.event)) !== key;
    });
    if (retained.length === this.transientReplay.length) return;
    this.replaceTransientReplay(retained);
  }

  private dropRetainedTransientItem(key: string | undefined) {
    if (!key) return;
    const retained = this.transientReplay.filter((entry) => transientItemKey(transientEventIdentity(entry.event)) !== key);
    if (retained.length === this.transientReplay.length) return;
    this.replaceTransientReplay(retained);
  }

  private replaceTransientReplay(retained: RetainedTransientEvent[]) {
    this.transientReplay.splice(0, this.transientReplay.length, ...retained);
    this.transientReplayBytes = retained.reduce((total, entry) => total + entry.bytes, 0);
  }

  private replayTransient(client: WebEventClient, replaySince: string) {
    const requestedAt = Date.parse(replaySince);
    const cutoff = new Date(Math.max(Number.isFinite(requestedAt) ? requestedAt : 0, this.now() - TRANSIENT_REPLAY_LOOKBACK_MS)).toISOString();
    for (const retained of this.transientReplay) {
      // A running message snapshot does not necessarily contain its streamed
      // prefix. Retain/replay the whole active item until a terminal authority
      // event settles it; Timeline history is recoverable over HTTP and uses
      // the connection-scoped cursor.
      if (retained.event.type !== "ai-session.message-delta" && retained.event.createdAt < cutoff) continue;
      if (!subscribed(client.topics, retained.event.topic, retained.event.type)) continue;
      if (!aiSessionTransientSubscriptionAccepts(client.aiSessionTransient, retained.event)) continue;
      const projected = client.eventEnvelopeVersion === COMPACT_EVENT_ENVELOPE_VERSION
        ? compactEvent(retained.event)
        : retained.event;
      const replay = JSON.stringify({ ...projected, replay: true });
      if (!this.sendClient(client, replay, Buffer.byteLength(replay, "utf8"))) break;
    }
  }

  private pruneSettledMessageReplay(type: string, payload: unknown) {
    if (type !== "ai-session.snapshot" && type !== "ai-session.patch" && type !== "ai-session.removed") return;
    const record = payload && typeof payload === "object" && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
    const removedSessionIds = new Set<string>(type === "ai-session.removed" && Array.isArray(record.sessionIds)
      ? record.sessionIds.map(String)
      : []);
    const snapshot = record.snapshot && typeof record.snapshot === "object" && !Array.isArray(record.snapshot)
      ? record.snapshot as Record<string, unknown>
      : undefined;
    const sessions = Array.isArray(snapshot?.sessions)
      ? snapshot.sessions
      : Array.isArray(record.upserted) ? record.upserted : [];
    const settledTurns = new Set<string>();
    const settledItems = new Set<string>();
    for (const value of sessions) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const session = value as Record<string, unknown>;
      const sessionId = String(session.id || "");
      if (sessionId && session.lastMessageItemId) {
        settledItems.add(`${sessionId}\0${String(session.lastMessageItemId)}`);
      }
      const turns = Array.isArray(session.turns) ? session.turns : [];
      for (const turnValue of turns) {
        if (!turnValue || typeof turnValue !== "object" || Array.isArray(turnValue)) continue;
        const turn = turnValue as Record<string, unknown>;
        if (turn.status === "completed" || turn.status === "failed") {
          settledTurns.add(`${sessionId}\0${String(turn.id || "")}`);
          if (turn.providerTurnId) settledTurns.add(`${sessionId}\0${String(turn.providerTurnId)}`);
        }
      }
      if (!turns.length && sessionId && session.status !== "running" && session.status !== "waiting") removedSessionIds.add(sessionId);
    }
    if (!removedSessionIds.size && !settledTurns.size && !settledItems.size) return;
    const retained = this.transientReplay.filter((entry) => {
      // An authority event settles the transient stream of the session, turn,
      // and item it describes: everything retained for them is already
      // reproducible from the snapshot and the Timeline history read.
      const identity = transientEventIdentity(entry.event);
      if (!identity) return true;
      if (identity.settledTimelineItem) return false;
      if (removedSessionIds.has(identity.sessionId)) return false;
      const turnKey = transientTurnKey(identity);
      if (turnKey && settledTurns.has(turnKey)) return false;
      const itemKey = transientItemKey(identity);
      return !(itemKey && settledItems.has(itemKey));
    });
    if (retained.length === this.transientReplay.length) return;
    this.replaceTransientReplay(retained);
  }

  private sendClient(client: WebEventClient, encoded: string, bytes: number) {
    if (client.readyState !== client.OPEN) return false;
    if ((client.bufferedAmount ?? 0) + bytes > MAX_EVENT_CLIENT_BUFFERED_BYTES) {
      this.clients.delete(client);
      try { client.close?.(1013, "Event consumer is too slow."); } catch { /* Consumer cleanup is already complete. */ }
      return false;
    }
    try {
      client.send(encoded);
      return true;
    } catch {
      this.clients.delete(client);
      try { client.close?.(1011, "Event delivery failed."); } catch { /* Consumer cleanup is already complete. */ }
      return false;
    }
  }

  send<T>(socket: { send: (value: string) => void }, type: string, payload: T) {
    const event = this.createEvent(type, payload);
    socket.send(JSON.stringify(event));
    return event;
  }

  private createEvent<T>(type: string, payload: T, scope?: EventScope): EventEnvelope<T> {
    return {
      v: 1,
      id: eventId(),
      seq: ++this.seq,
      type,
      topic: eventTopic(type),
      createdAt: new Date(this.now()).toISOString(),
      payload,
      ...(scope ? { scope } : {}),
    };
  }
}

function subscribed(topics: Set<string> | undefined, topic: string, type: string) {
  return !topics || topics.has("*") || topics.has(topic) || topics.has(type);
}

function parseClientMessage(value: unknown): { type?: string; topics?: string[]; aiSessionTransient?: AiSessionTransientSubscription; aiSessionHierarchy: AiSessionConsumerHierarchyCapabilities; eventEnvelopeVersion?: 1 | typeof COMPACT_EVENT_ENVELOPE_VERSION } | undefined {
  try {
    const parsed = JSON.parse(String(value || "{}"));
    if (!parsed || typeof parsed !== "object") return undefined;
    const message = parsed as { type?: string; topics?: string[]; aiSessionTransient?: unknown; aiSessionHierarchy?: unknown; eventEnvelopeVersion?: unknown };
    const transient = message.aiSessionTransient === undefined ? undefined : AiSessionTransientSubscriptionSchema.safeParse(message.aiSessionTransient);
    if (transient && !transient.success) return undefined;
    return {
      type: message.type,
      topics: Array.isArray(message.topics) ? message.topics.map(String).filter(Boolean) : undefined,
      ...(transient?.success ? { aiSessionTransient: transient.data } : {}),
      aiSessionHierarchy: AiSessionConsumerHierarchyCapabilitiesSchema.parse(message.aiSessionHierarchy),
      ...(message.eventEnvelopeVersion === COMPACT_EVENT_ENVELOPE_VERSION ? { eventEnvelopeVersion: COMPACT_EVENT_ENVELOPE_VERSION } : {}),
    };
  } catch {
    return undefined;
  }
}

function projectAuthorityEvent(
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

function encodedEvent(event: EventEnvelope, version: 1 | typeof COMPACT_EVENT_ENVELOPE_VERSION | undefined) {
  const projected = version === COMPACT_EVENT_ENVELOPE_VERSION ? compactEvent(event) : event;
  const encoded = JSON.stringify(projected);
  return { encoded, bytes: Buffer.byteLength(encoded, "utf8") };
}

function compactEvent(event: EventEnvelope) {
  const delta = event.type === AiSessionEventType.MessageDelta
    ? AiSessionMessageDeltaEventSchema.safeParse(event.payload)
    : undefined;
  const timelineDelta = event.type === AiSessionEventType.TimelineItemDelta
    ? AiSessionTimelineItemDeltaEventSchema.safeParse(event.payload)
    : undefined;
  return projectEventEnvelope(event, COMPACT_EVENT_ENVELOPE_VERSION, {
    ...(delta?.success ? { payload: compactAiSessionMessageDeltaEvent(delta.data) } : {}),
    ...(timelineDelta?.success ? { payload: compactAiSessionTimelineItemDeltaEvent(timelineDelta.data) } : {}),
  });
}

function encodedCompactEvent(event: EventEnvelope) {
  const encoded = JSON.stringify(compactEvent(event));
  return { encoded, bytes: Buffer.byteLength(encoded, "utf8") };
}
