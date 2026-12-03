import { aiSessionActiveMessageDisposition, type ControlPlaneAiSessions, type ControlPlaneClient } from '@task-handoff/control-plane-client';
import * as Crypto from 'expo-crypto';
import { AiSessionMessageSubscriptionReadyEventType, AiSessionMessageSubscriptionReadySchema, type AiSessionTransientSubscription } from '@task-handoff/protocol/events';
import {
  AiSessionEventType,
  AiSessionMessageDeltaEventSchema,
  normalizeAiSessionMessageDeltaEvent,
  AiSessionPatchEventSchema,
  AiSessionRemovedEventSchema,
  AiSessionSnapshotEventSchema,
  AiSessionTimelineItemDeltaEventSchema,
  AiSessionTimelineItemEventSchema,
  normalizeAiSessionTimelineItemDeltaEvent,
  type AiSessionMessagePosition,
  type AiSessionStreamEvent,
} from '@task-handoff/protocol/ai-sessions';
import { safeParseResponse } from '@task-handoff/protocol/response-validation';

import type {
  MobileControlPlaneEvent,
  MobileControlPlaneEventConnection,
  MobileControlPlaneTransport,
} from '../control-plane/transport';
import { MobileControlPlaneTransportError } from '../control-plane/transport';
import { MobileAiSessionStore } from './store';
import { mobileMetrics } from '../observability/mobile-metrics';
import { MobileReconnectBackoff } from '../platform/reconnect';
import { connectionSyncPhase } from '../control-plane/sync-state';

type ActiveMessageWatch = {
  instanceId: string;
  sessionId: string;
  registerDemand(demand: AiSessionTransientSubscription): () => void;
  subscription?: {
    requestId: string;
    dispose(): void;
    confirmed: boolean;
    read?: { abort: AbortController; pending: boolean; gapDuringRead: boolean; deferred?: AiSessionMessagePosition };
  };
};

let fallbackRequestSequence = 0;

function subscriptionRequestId() {
  // Request IDs only correlate one transient subscription with its confirmation.
  // Expo supplies a UUID in production; the fallback keeps the same wire shape in
  // runtimes where the module is unavailable, without turning a UI subscription
  // into a reconnect loop.
  const uuid = Crypto.randomUUID?.();
  if (uuid) return uuid.replaceAll('-', '').toLowerCase();
  const bytes = new Uint8Array(16);
  if (Crypto.getRandomValues) {
    Crypto.getRandomValues(bytes);
  } else {
    let state = (Date.now() ^ (++fallbackRequestSequence * 0x9e3779b9)) >>> 0;
    for (let index = 0; index < bytes.length; index += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      bytes[index] = state >>> 24;
    }
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export class MobileAiSessionController {
  private connection?: MobileControlPlaneEventConnection;
  private readonly recoveries = new Map<string, Promise<void>>();
  private readonly firstDeltas = new Set<string>();
  private readonly seenTransientEventIds = new Set<string>();
  private readonly activeMessageWatches = new Set<ActiveMessageWatch>();
  private subscriptionReady = false;
  private epoch = 0;
  private readonly storeGeneration: number;
  private readonly reconnectBackoff = new MobileReconnectBackoff();
  private reconnectTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly controlPlaneId: string,
    private readonly client: ControlPlaneClient,
    private readonly transport: MobileControlPlaneTransport,
    private readonly store: MobileAiSessionStore,
  ) {
    this.storeGeneration = store.generation(controlPlaneId);
  }

  async start(signal?: AbortSignal, options: { managed?: boolean } = {}) {
    if (!this.store.isGeneration(this.controlPlaneId, this.storeGeneration)) return;
    this.suspendActiveMessageWatches();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    const epoch = ++this.epoch;
    this.recoveries.clear();
    this.firstDeltas.clear();
    this.store.recoverTimelines(this.controlPlaneId);
    this.store.setSyncState(this.controlPlaneId, {
      phase: this.store.profile(this.controlPlaneId).snapshot ? 'stale' : 'loading',
      lastSyncedAt: this.store.profile(this.controlPlaneId).sync.lastSyncedAt,
    });
    try {
      if (!options.managed) await this.transport.revalidate?.();
      if (epoch !== this.epoch || !this.store.isGeneration(this.controlPlaneId, this.storeGeneration)) return;
      if (!options.managed) {
        const auth = await this.client.auth.session(signal);
        if (!auth.authenticated) throw new MobileControlPlaneTransportError('DIRECT_SESSION_EXPIRED', 'The mobile Control Plane session expired. Sign in again.', false, 401);
      }
      if (!(await this.refreshSnapshot(signal, epoch))) return;
      this.reconnectBackoff.reset();
      mobileMetrics.record('connection.result', { result: 'connected' });
    } catch (cause) {
      if (epoch === this.epoch && this.store.isGeneration(this.controlPlaneId, this.storeGeneration)) {
        const current = this.store.profile(this.controlPlaneId);
        const phase = connectionSyncPhase(Boolean(current.snapshot), cause);
        this.store.setSyncState(this.controlPlaneId, {
          phase,
          lastSyncedAt: current.sync.lastSyncedAt,
          ...(phase === 'loading' ? {} : { error: cause instanceof Error ? cause.message : 'Could not load AI Sessions.' }),
        });
      }
      mobileMetrics.record('connection.result', { result: 'failed' });
      if (!options.managed) this.scheduleReconnect(epoch);
      throw cause;
    }
    if (options.managed) {
      this.subscriptionReady = true;
      for (const watch of this.activeMessageWatches) this.subscribeActiveMessage(watch);
      return;
    }
    this.connection?.close();
    if (epoch !== this.epoch || !this.store.isGeneration(this.controlPlaneId, this.storeGeneration)) return;
    this.connection = this.transport.connectEvents({
      onOpen() {},
      onEvent: (event) => {
        if (epoch === this.epoch && this.store.isGeneration(this.controlPlaneId, this.storeGeneration)) this.applyEvent(event);
      },
      onError: (cause) => {
        if (epoch === this.epoch && this.store.isGeneration(this.controlPlaneId, this.storeGeneration)) {
          const current = this.store.profile(this.controlPlaneId);
          const phase = connectionSyncPhase(Boolean(current.snapshot), cause);
          this.store.setSyncState(this.controlPlaneId, {
            phase,
            lastSyncedAt: current.sync.lastSyncedAt,
            ...(phase === 'loading' ? {} : { error: cause.message }),
          });
        }
        this.scheduleReconnect(epoch);
      },
      onClose: () => {
        if (epoch === this.epoch && this.store.isGeneration(this.controlPlaneId, this.storeGeneration) && this.store.profile(this.controlPlaneId).snapshot) this.store.setSyncState(this.controlPlaneId, {
          phase: 'stale',
          lastSyncedAt: this.store.profile(this.controlPlaneId).sync.lastSyncedAt,
        });
        this.scheduleReconnect(epoch);
      },
    });
  }

  stop() {
    this.epoch += 1;
    this.suspendActiveMessageWatches();
    this.recoveries.clear();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.reconnectBackoff.reset();
    this.connection?.close();
    this.connection = undefined;
  }

  offline() {
    this.stop();
    if (!this.store.isGeneration(this.controlPlaneId, this.storeGeneration)) return;
    this.store.setSyncState(this.controlPlaneId, {
      phase: 'offline',
      lastSyncedAt: this.store.profile(this.controlPlaneId).sync.lastSyncedAt,
    });
  }

  onConnectionError(error?: MobileControlPlaneTransportError) {
    this.suspendActiveMessageWatches();
    if (!this.store.isGeneration(this.controlPlaneId, this.storeGeneration)) return;
    const current = this.store.profile(this.controlPlaneId);
    const phase = connectionSyncPhase(Boolean(current.snapshot), error);
    this.store.setSyncState(this.controlPlaneId, {
      phase,
      lastSyncedAt: current.sync.lastSyncedAt,
      ...(phase === 'loading' || !error ? {} : { error: error.message }),
    });
  }

  watchActiveMessage(instanceId: string, sessionId: string, registerDemand: ActiveMessageWatch['registerDemand']) {
    const watch = { instanceId, sessionId, registerDemand };
    this.activeMessageWatches.add(watch);
    if (this.subscriptionReady) this.subscribeActiveMessage(watch);
    return () => {
      this.activeMessageWatches.delete(watch);
      this.unsubscribeActiveMessage(watch);
    };
  }

  private subscribeActiveMessage(watch: ActiveMessageWatch) {
    const { instanceId, sessionId } = watch;
    const requestId = subscriptionRequestId();
    watch.subscription = {
      requestId,
      confirmed: false,
      dispose: watch.registerDemand({
        messageDeltas: { allInstances: false, instanceIds: [instanceId] },
        timelineAllSessions: false,
        timelineSessions: [{ instanceId, sessionId }],
        messageSubscriptionRequests: [{ instanceId, sessionId, requestId }],
      }),
    };
  }

  private unsubscribeActiveMessage(watch: ActiveMessageWatch) {
    const subscription = watch.subscription;
    watch.subscription = undefined;
    subscription?.read?.abort.abort();
    subscription?.dispose();
  }

  private suspendActiveMessageWatches() {
    this.subscriptionReady = false;
    for (const watch of this.activeMessageWatches) this.unsubscribeActiveMessage(watch);
  }

  private recoverActiveMessage(watch: ActiveMessageWatch, force = false) {
    const subscription = watch.subscription;
    if (!subscription?.confirmed) return;
    const { instanceId, sessionId } = watch;
    const needsRecovery = () => this.store.activeMessageNeedsRecovery(this.controlPlaneId, instanceId, sessionId, subscription.read?.deferred);
    if (!force && !needsRecovery()) return;
    if (subscription.read?.pending) {
      subscription.read.gapDuringRead = true;
      return;
    }
    subscription.read?.abort.abort();
    const read: NonNullable<typeof subscription.read> = { abort: new AbortController(), pending: true, gapDuringRead: false };
    subscription.read = read;
    const { signal } = read.abort;
    const startedWithStream = this.store.messageStreamId(this.controlPlaneId, instanceId);
    const startedWithTurn = this.store.sessionSummary(this.controlPlaneId, instanceId, sessionId)?.activeTurnId;
    void this.client.aiSessions.activeMessage(instanceId, sessionId, signal).then(({ message }) => {
      if (!message || signal.aborted || message.position.offset !== message.text.length
        || !this.store.isGeneration(this.controlPlaneId, this.storeGeneration)) return;
      const reconcile = () => {
        const streamId = this.store.messageStreamId(this.controlPlaneId, instanceId);
        if (streamId !== message.position.streamId) return Boolean(streamId && streamId !== startedWithStream);
        const session = this.store.session(this.controlPlaneId, instanceId, sessionId);
        const disposition = aiSessionActiveMessageDisposition(session, message, startedWithTurn);
        if (disposition === 'apply') this.store.restoreActiveMessage(this.controlPlaneId, instanceId, sessionId, message);
        return disposition !== 'defer';
      };
      if (reconcile()) return;
      read.deferred = message.position;
      const unsubscribe = this.store.subscribeSession(this.controlPlaneId, instanceId, sessionId, () => {
        if (!this.store.isGeneration(this.controlPlaneId, this.storeGeneration) || reconcile()) discard();
      });
      const discard = () => {
        unsubscribe();
        read.deferred = undefined;
        signal.removeEventListener('abort', discard);
      };
      signal.addEventListener('abort', discard, { once: true });
    }).then(() => {
      if (signal.aborted) return;
      read.pending = false;
      if (read.gapDuringRead) this.recoverActiveMessage(watch);
    }, () => {
      if (!signal.aborted) read.pending = false;
    });
  }

  private scheduleReconnect(epoch: number) {
    if (epoch !== this.epoch || this.reconnectTimer || !this.store.isGeneration(this.controlPlaneId, this.storeGeneration)) return;
    const { delay } = this.reconnectBackoff.next();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (epoch !== this.epoch || !this.store.isGeneration(this.controlPlaneId, this.storeGeneration)) return;
      void this.start().catch(() => undefined);
    }, delay);
  }

  async refreshSnapshot(signal?: AbortSignal, epoch = this.epoch) {
    const current = this.store.profile(this.controlPlaneId).snapshot;
    if (current?.instances.length) {
      const synced = await this.syncFromCheckpoint(current, signal, epoch);
      if (synced !== undefined) return synced;
    }
    return this.refreshSnapshotFromList(signal, epoch);
  }

  private async refreshSnapshotFromList(signal: AbortSignal | undefined, epoch: number) {
    const snapshot = await this.client.aiSessions.list(signal);
    if (!this.isCurrent(epoch)) return false;
    this.store.replaceSnapshot(this.controlPlaneId, snapshot);
    return true;
  }

  // A reconnect asks the Control Plane only for the instances that moved since the
  // stored checkpoint instead of re-downloading every instance snapshot. Returns
  // undefined when the Control Plane cannot serve the sync route — it predates the
  // route (404) or its relay policy forbids it (403) — so the caller falls back to
  // the authoritative full list instead of looping on a reconnect error.
  private async syncFromCheckpoint(current: ControlPlaneAiSessions, signal: AbortSignal | undefined, epoch: number): Promise<boolean | undefined> {
    let response;
    try {
      response = await this.client.aiSessions.sync(
        current.instances.map((entry) => ({ instanceId: entry.instanceId, streamId: entry.streamId, revision: entry.revision ?? 0 })),
        signal,
      );
    } catch (cause) {
      if (cause instanceof MobileControlPlaneTransportError && (cause.status === 404 || cause.status === 403)) return undefined;
      throw cause;
    }
    if (!this.isCurrent(epoch)) return false;
    this.store.replaceInstances(
      this.controlPlaneId,
      response.instances.filter((entry) => 'aiSessions' in entry),
      response.removedInstanceIds,
      response.updatedAt,
    );
    for (const entry of response.instances) {
      if (!('delta' in entry)) continue;
      let appliedRevision = entry.delta.sinceRevision;
      for (const event of entry.delta.events) {
        const result = this.store.applyStreamEvent(this.controlPlaneId, event);
        if (result.kind === 'gap' || result.kind === 'snapshot-required') return this.refreshSnapshotFromList(signal, epoch);
        appliedRevision = Math.max(appliedRevision, event.payload.meta.revision);
      }
      if (appliedRevision < entry.delta.latestRevision) return this.refreshSnapshotFromList(signal, epoch);
    }
    return true;
  }

  private isCurrent(epoch: number) {
    return epoch === this.epoch && this.store.isGeneration(this.controlPlaneId, this.storeGeneration);
  }

  async refresh() {
    const epoch = this.epoch;
    try {
      await this.refreshSnapshot(undefined, epoch);
    } catch (cause) {
      if (epoch === this.epoch && this.store.isGeneration(this.controlPlaneId, this.storeGeneration)) {
        const current = this.store.profile(this.controlPlaneId);
        const phase = connectionSyncPhase(Boolean(current.snapshot), cause);
        this.store.setSyncState(this.controlPlaneId, {
          phase,
          lastSyncedAt: current.sync.lastSyncedAt,
          ...(phase === 'loading' ? {} : { error: cause instanceof Error ? cause.message : 'Could not refresh AI Sessions.' }),
        });
      }
      throw cause;
    }
  }

  recoverInstance(instanceId: string) {
    const active = this.recoveries.get(instanceId);
    if (active) return active;
    const recovery = this.recoverInstanceNow(instanceId, this.epoch).finally(() => {
      if (this.recoveries.get(instanceId) === recovery) this.recoveries.delete(instanceId);
    });
    this.recoveries.set(instanceId, recovery);
    return recovery;
  }

  applyEvent(event: MobileControlPlaneEvent) {
    if (!this.store.isGeneration(this.controlPlaneId, this.storeGeneration)) return false;
    if (event.type === AiSessionMessageSubscriptionReadyEventType) {
      const ready = AiSessionMessageSubscriptionReadySchema.safeParse(event.payload);
      if (!ready.success || event.scope?.instanceId !== ready.data.instanceId) return false;
      for (const watch of this.activeMessageWatches) {
        if (watch.instanceId !== ready.data.instanceId || watch.subscription?.requestId !== ready.data.requestId) continue;
        if (ready.data.sessionId !== undefined && watch.sessionId !== ready.data.sessionId) continue;
        if (!watch.subscription.confirmed) {
          watch.subscription.confirmed = true;
          if (ready.data.hasActiveMessage !== false) this.recoverActiveMessage(watch, true);
        }
        return true;
      }
      return false;
    }
    if (event.type === AiSessionEventType.MessageDelta) {
      if (event.id && this.seenTransientEventIds.has(event.id)) return true;
      if (event.id) this.rememberTransientEventId(event.id);
      const instanceId = event.scope?.instanceId || '';
      let payload: unknown;
      try {
        payload = normalizeAiSessionMessageDeltaEvent(event.payload, instanceId);
      } catch {
        return false;
      }
      const parsed = safeParseResponse(AiSessionMessageDeltaEventSchema, payload);
      if (!parsed.success || event.scope?.instanceId !== parsed.data.instanceId) return false;
      this.store.appendMessageDelta(this.controlPlaneId, parsed.data, { replay: event.replay, position: event.messagePosition });
      if (event.messagePosition) {
        for (const watch of this.activeMessageWatches) {
          if (watch.instanceId === parsed.data.instanceId && watch.sessionId === parsed.data.sessionId) this.recoverActiveMessage(watch);
        }
      }
      const deltaKey = `${parsed.data.instanceId}\u0000${parsed.data.sessionId}\u0000${parsed.data.turnId}\u0000${parsed.data.itemId}`;
      if (!this.firstDeltas.has(deltaKey)) {
        this.firstDeltas.add(deltaKey);
        const transitDuration = Math.max(0, Math.min(Date.now() - Date.parse(parsed.data.generatedAt), 5 * 60 * 1000));
        mobileMetrics.record('message.first-delta', { result: 'received' }, transitDuration);
      }
      return true;
    }
    if (event.type === AiSessionEventType.TimelineItem) {
      if (event.id && this.seenTransientEventIds.has(event.id)) return true;
      if (event.id) this.rememberTransientEventId(event.id);
      const parsed = safeParseResponse(AiSessionTimelineItemEventSchema, event.payload);
      if (!parsed.success || event.scope?.instanceId !== parsed.data.instanceId) return false;
      this.store.applyTimelineItem(this.controlPlaneId, parsed.data);
      return true;
    }
    if (event.type === AiSessionEventType.TimelineItemDelta) {
      if (event.id && this.seenTransientEventIds.has(event.id)) return true;
      if (event.id) this.rememberTransientEventId(event.id);
      const instanceId = event.scope?.instanceId || '';
      let payload: unknown;
      try {
        payload = normalizeAiSessionTimelineItemDeltaEvent(event.payload, instanceId);
      } catch {
        return false;
      }
      const parsed = safeParseResponse(AiSessionTimelineItemDeltaEventSchema, payload);
      if (!parsed.success || event.scope?.instanceId !== parsed.data.instanceId) return false;
      return this.store.applyTimelineItemDelta(this.controlPlaneId, parsed.data);
    }
    const schemas = {
      [AiSessionEventType.Snapshot]: AiSessionSnapshotEventSchema,
      [AiSessionEventType.Patch]: AiSessionPatchEventSchema,
      [AiSessionEventType.Removed]: AiSessionRemovedEventSchema,
    } as const;
    const schema = schemas[event.type as keyof typeof schemas];
    if (!schema) return false;
    const parsed = safeParseResponse(schema, event.payload);
    if (!parsed.success || event.scope?.instanceId !== parsed.data.meta.instanceId) return false;
    const result = this.store.applyStreamEvent(this.controlPlaneId, {
      type: event.type,
      payload: parsed.data,
    } as AiSessionStreamEvent);
    if (result.kind === 'gap' || result.kind === 'snapshot-required') {
      mobileMetrics.record('stream.gap', { reason: result.kind });
      void this.recoverInstance(parsed.data.meta.instanceId);
      return false;
    }
    return true;
  }

  private rememberTransientEventId(id: string) {
    this.seenTransientEventIds.delete(id);
    this.seenTransientEventIds.add(id);
    while (this.seenTransientEventIds.size > 10_000) this.seenTransientEventIds.delete(this.seenTransientEventIds.values().next().value!);
  }

  private async recoverInstanceNow(instanceId: string, epoch: number) {
    mobileMetrics.record('snapshot.recovery', { reason: 'stream-recovery' });
    const entry = this.store.profile(this.controlPlaneId).snapshot?.instances
      .find((candidate) => candidate.instanceId === instanceId);
    if (!entry) {
      await this.refreshSnapshot(undefined, epoch);
      return;
    }
    const delta = await this.client.aiSessions.delta(instanceId, entry.streamId, entry.revision ?? 0);
    if (epoch !== this.epoch || !this.store.isGeneration(this.controlPlaneId, this.storeGeneration)) return;
    if (delta.syncRequired || delta.streamId !== entry.streamId) {
      await this.refreshSnapshot(undefined, epoch);
      return;
    }
    for (const event of delta.events) {
      const result = this.store.applyStreamEvent(this.controlPlaneId, event);
      if (result.kind === 'gap' || result.kind === 'snapshot-required') {
        await this.refreshSnapshot(undefined, epoch);
        return;
      }
    }
    const recovered = this.store.profile(this.controlPlaneId).snapshot?.instances
      .find((candidate) => candidate.instanceId === instanceId);
    if (!recovered || (recovered.revision ?? 0) < delta.latestRevision) await this.refreshSnapshot(undefined, epoch);
  }
}
