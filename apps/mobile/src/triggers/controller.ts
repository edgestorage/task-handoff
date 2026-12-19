import type { ControlPlaneClient } from '@task-handoff/control-plane-client';
import {
  applyScriptTriggerRuntimeEvent,
  applySessionTriggerDelta,
  parseSessionTriggerRuntimeEvent,
  scriptTriggerRuntimeRevisionGap,
  sessionTriggerProjection,
} from '@task-handoff/control-plane-client';
import {
  type ControlPlaneTriggerTemplate,
  type ControlPlaneTriggerTemplateInput,
  type SessionTriggerApplyTemplateInput,
  type SessionTriggerCreateInput,
  type SessionTriggerPresence,
  type SessionTriggerRunRequest,
  type TriggerScriptRuntimeChangedEvent,
  type TriggerPresenceSnapshot,
  type SessionTriggerUpdateInput,
} from '@task-handoff/protocol/triggers';
import { ControlPlaneInstanceLifecycleDirectoryEventSchema } from '@task-handoff/protocol/control-plane-directory';
import { safeParseResponse } from '@task-handoff/protocol/response-validation';

import type { MobileControlPlaneEvent } from '../control-plane/transport';
import { MobileControlPlaneTransportError } from '../control-plane/transport';
import { MobileTriggerStore, reconcilePresenceSnapshot } from './store';

export class MobileTriggerController {
  private epoch = 0;
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private refreshInFlight?: Promise<void>;
  private refreshQueued = false;
  private signal?: AbortSignal;
  private readonly generation: number;
  private readonly sessions = new Map<string, SessionWatch>();
  private readonly instanceProcessIncarnations = new Map<string, string>();
  private presenceEventSequence = 0;
  private readonly presenceEvents: { sequence: number; presence: SessionTriggerPresence }[] = [];
  private readonly presenceSnapshots = new Set<number>();
  private nextPresenceSnapshotId = 0;

  constructor(private readonly controlPlaneId: string, private readonly client: ControlPlaneClient, private readonly store: MobileTriggerStore) {
    this.generation = store.generation(controlPlaneId);
  }

  async start(signal?: AbortSignal) {
    const epoch = ++this.epoch;
    this.signal = signal;
    const current = this.store.state(this.controlPlaneId);
    this.store.set(this.controlPlaneId, { phase: current.snapshot.triggers.length ? 'stale' : 'loading', error: undefined });
    const presenceRequest = this.beginPresenceSnapshot();
    try {
      const [snapshot, templates, session, presence] = await Promise.all([
        this.client.triggers.list(signal),
        this.loadTemplates(signal),
        this.client.auth.session(signal),
        this.loadPresence(signal),
      ]);
      const authorization = session.enabled ? await this.client.users.currentAuthorization(signal) : undefined;
      if (!this.live(epoch)) return false;
      const nextPresence = this.presenceSnapshot(presence, presenceRequest);
      this.store.set(this.controlPlaneId, {
        snapshot,
        ...(nextPresence ? { presence: nextPresence } : {}),
        ...(templates !== undefined ? { templates, templatesLoaded: true } : {}),
        canMutate: !session.enabled || authorization?.permissionIds.includes('triggers:manage') === true,
        phase: 'ready',
        error: undefined,
      });
      await Promise.all([...this.sessions.values()].map((session) => this.recoverSession(session, true).catch(() => undefined)));
      return true;
    } catch (cause) {
      if (!this.live(epoch)) return false;
      this.fail(cause);
      throw cause;
    } finally {
      this.endPresenceSnapshot(presenceRequest.id);
    }
  }

  stop() {
    this.epoch += 1;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
    this.refreshQueued = false;
    this.signal = undefined;
    for (const session of this.sessions.values()) session.sync = undefined;
  }

  offline() {
    this.stop();
    if (!this.store.isGeneration(this.controlPlaneId, this.generation)) return;
    this.store.set(this.controlPlaneId, { phase: 'offline', error: undefined });
    for (const session of this.sessions.values()) this.markSessionStale(session);
  }

  onConnectionError(error?: MobileControlPlaneTransportError) {
    if (!this.store.isGeneration(this.controlPlaneId, this.generation)) return;
    this.store.set(this.controlPlaneId, { phase: 'stale', ...(error ? { error: error.message } : {}) });
    for (const session of this.sessions.values()) this.markSessionStale(session, error?.message);
  }

  applyEvent(event: MobileControlPlaneEvent) {
    if (event.topic === 'instances' && event.type === 'instance.lifecycle.snapshot') {
      const snapshot = safeParseResponse(ControlPlaneInstanceLifecycleDirectoryEventSchema, event.payload);
      if (!snapshot.success || event.scope?.instanceId !== snapshot.data.instanceId) return false;
      this.observeInstanceProcessIncarnation(snapshot.data.instanceId, snapshot.data.processIncarnationId);
      return true;
    }
    if (event.topic !== 'triggers') return false;
    const runtimeEvent = parseSessionTriggerRuntimeEvent(event.payload);
    if (runtimeEvent) {
      if (runtimeEvent.kind === 'session' && typeof runtimeEvent.payload.sessionActive === 'boolean') {
        const presence: SessionTriggerPresence = {
          instanceId: runtimeEvent.payload.instanceId,
          sessionId: runtimeEvent.payload.sessionId,
          active: runtimeEvent.payload.sessionActive,
          revision: runtimeEvent.payload.revision,
        };
        this.recordPresenceEvent(presence);
        this.store.applyPresence(this.controlPlaneId, presence);
      }
      if (runtimeEvent.kind === 'script-runtime') {
        const payload = runtimeEvent.payload;
        const session = this.sessions.get(sessionKey(payload.instanceId, payload.sessionId));
        if (session) this.applyScriptRuntimeEvent(session, payload);
        return true;
      }
      const payload = runtimeEvent.payload;
      const session = this.sessions.get(sessionKey(payload.instanceId, payload.sessionId));
      if (session) {
        const current = this.store.sessionState(this.controlPlaneId, payload.instanceId, payload.sessionId);
        if (current.projection && payload.revision <= current.projection.revision) return true;
        session.targetRevision = Math.max(session.targetRevision ?? 0, payload.revision);
        if (!session.sync) void this.recoverSession(session).catch(() => undefined);
      }
    } else {
      this.scheduleRefresh();
    }
    return true;
  }

  openSession(instanceId: string, sessionId: string) {
    const key = sessionKey(instanceId, sessionId);
    let session = this.sessions.get(key);
    if (!session) {
      session = { instanceId, sessionId };
      this.sessions.set(key, session);
    }
    this.store.sessionState(this.controlPlaneId, instanceId, sessionId);
    if (!this.signal?.aborted) void this.recoverSession(session).catch(() => undefined);
    return key;
  }

  closeSession(instanceId: string, sessionId: string) {
    this.sessions.delete(sessionKey(instanceId, sessionId));
    this.store.clearSession(this.controlPlaneId, instanceId, sessionId);
  }

  refreshSession(instanceId: string, sessionId: string, full = false) {
    const session = this.sessions.get(sessionKey(instanceId, sessionId)) ?? { instanceId, sessionId };
    this.sessions.set(sessionKey(instanceId, sessionId), session);
    return this.recoverSession(session, full);
  }

  async create(input: ControlPlaneTriggerTemplateInput) {
    this.requireMutation();
    const result = await this.client.triggers.createTemplate(input);
    await this.refresh();
    return result;
  }

  async update(reference: string, input: ControlPlaneTriggerTemplateInput) {
    this.requireMutation();
    const result = await this.client.triggers.updateTemplate(reference, input);
    await this.refresh();
    return { ...result, partialFailures: result.candidatePartialFailures };
  }

  async remove(reference: string) {
    this.requireMutation();
    const result = await this.client.triggers.removeTemplate(reference);
    await this.refresh();
    return result;
  }

  async bindSession(instanceId: string, sessionId: string, reference: string) {
    this.requireMutation();
    const template = this.store.state(this.controlPlaneId).templates?.find((entry) => (
      entry.templateId === reference || entry.definitionHash === reference
    ));
    const result = template
      ? await this.client.triggers.applySessionTriggerTemplate(instanceId, sessionId, {
        templateId: template.templateId,
        target: { type: 'ai-session', aiSessionId: sessionId },
      })
      : await this.client.triggers.bindSession(instanceId, sessionId, reference);
    await this.refresh();
    await this.refreshSessionIfWatched(instanceId, sessionId);
    return result;
  }

  async unbindSession(instanceId: string, sessionId: string, reference: string, deploymentId?: string) {
    this.requireMutation();
    const templateApiAvailable = this.store.state(this.controlPlaneId).templatesLoaded;
    const result = deploymentId && templateApiAvailable
      ? await this.client.triggers.removeSessionTrigger(instanceId, sessionId, deploymentId)
      : await this.client.triggers.unbindSession(instanceId, sessionId, reference);
    await this.refresh();
    await this.refreshSessionIfWatched(instanceId, sessionId);
    return result;
  }

  async run(instanceId: string, configHash: string, deploymentId?: string) {
    this.requireMutation();
    const result = await this.client.triggers.run(instanceId, configHash, deploymentId);
    await this.refresh();
    return result;
  }

  async createSessionTrigger(instanceId: string, sessionId: string, input: SessionTriggerCreateInput) {
    this.requireMutation();
    const result = await this.client.triggers.createSessionTrigger(instanceId, sessionId, input);
    await this.refreshSession(instanceId, sessionId, true);
    return result;
  }

  async applySessionTemplate(instanceId: string, sessionId: string, templateId: string, input: SessionTriggerApplyTemplateInput) {
    this.requireMutation();
    const result = await this.client.triggers.applySessionTriggerTemplate(instanceId, sessionId, { ...input, templateId });
    await this.refreshSession(instanceId, sessionId, true);
    return result;
  }

  async updateSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string, input: SessionTriggerUpdateInput) {
    this.requireMutation();
    const result = await this.client.triggers.updateSessionTrigger(instanceId, sessionId, sessionTriggerId, input);
    await this.refreshSession(instanceId, sessionId, true);
    return result;
  }

  async removeSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string) {
    this.requireMutation();
    const result = await this.client.triggers.removeSessionTrigger(instanceId, sessionId, sessionTriggerId);
    await this.refreshSession(instanceId, sessionId, true);
    return result;
  }

  async cancelSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string) {
    this.requireMutation();
    const result = await this.client.triggers.cancelSessionTrigger(instanceId, sessionId, sessionTriggerId);
    await this.refreshSession(instanceId, sessionId, true);
    return result;
  }

  async runSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string, input: SessionTriggerRunRequest = {}) {
    this.requireMutation();
    const result = await this.client.triggers.runSessionTrigger(instanceId, sessionId, sessionTriggerId, input);
    await this.refreshSession(instanceId, sessionId, true);
    return result;
  }

  refresh() {
    if (this.refreshInFlight) {
      this.refreshQueued = true;
      return this.refreshInFlight;
    }
    const epoch = this.epoch;
    const presenceRequest = this.beginPresenceSnapshot();
    const request = Promise.all([
      this.client.triggers.list(this.signal),
      this.loadTemplates(this.signal),
      this.loadPresence(this.signal),
    ]).then(([snapshot, templates, presence]) => {
      if (!this.live(epoch)) return;
      const nextPresence = this.presenceSnapshot(presence, presenceRequest);
      this.store.set(this.controlPlaneId, {
        snapshot,
        ...(nextPresence ? { presence: nextPresence } : {}),
        ...(templates !== undefined ? { templates, templatesLoaded: true } : {}),
        phase: 'ready',
        error: undefined,
      });
    }).catch((cause) => {
      if (this.live(epoch)) this.fail(cause);
      throw cause;
    }).finally(() => {
      this.endPresenceSnapshot(presenceRequest.id);
      if (this.refreshInFlight !== request) return;
      this.refreshInFlight = undefined;
      if (!this.refreshQueued || !this.live(epoch)) return;
      this.refreshQueued = false;
      void this.refresh().catch(() => undefined);
    });
    this.refreshInFlight = request;
    return request;
  }

  private async loadTemplates(signal?: AbortSignal): Promise<ControlPlaneTriggerTemplate[] | undefined> {
    try {
      return (await this.client.triggers.listTemplates(signal)).templates;
    } catch (cause) {
      // Compatibility for v0.0.68: the template endpoint is absent on older
      // Control Planes, so retain the v1 projection as a read-only fallback.
      if (cause instanceof MobileControlPlaneTransportError && cause.status === 404) return undefined;
      throw cause;
    }
  }

  private async loadPresence(signal?: AbortSignal): Promise<TriggerPresenceSnapshot | undefined> {
    if (!this.client.triggers.listSessionTriggerPresence) return undefined;
    try {
      return await this.client.triggers.listSessionTriggerPresence(undefined, signal) as TriggerPresenceSnapshot;
    } catch (cause) {
      // Compatibility for v0.0.69: older Control Planes expose triggers but not
      // the presence-only projection. List markers stay hidden without disabling
      // the rest of the trigger feature.
      if (cause instanceof MobileControlPlaneTransportError && cause.status === 404) return undefined;
      throw cause;
    }
  }

  private async refreshSessionIfWatched(instanceId: string, sessionId: string) {
    const session = this.sessions.get(sessionKey(instanceId, sessionId));
    if (session) await this.recoverSession(session, true);
  }

  private beginPresenceSnapshot() {
    const id = this.nextPresenceSnapshotId++;
    this.presenceSnapshots.add(id);
    return { id, eventSequence: this.presenceEventSequence };
  }

  private endPresenceSnapshot(id: number) {
    this.presenceSnapshots.delete(id);
    if (this.presenceSnapshots.size === 0) this.presenceEvents.length = 0;
  }

  private recordPresenceEvent(presence: SessionTriggerPresence) {
    this.presenceEventSequence += 1;
    if (this.presenceSnapshots.size > 0) this.presenceEvents.push({ sequence: this.presenceEventSequence, presence });
  }

  private presenceSnapshot(snapshot: TriggerPresenceSnapshot | undefined, request: { eventSequence: number }) {
    if (!snapshot) return undefined;
    const replay = this.presenceEvents
      .filter((event) => event.sequence > request.eventSequence)
      .map((event) => event.presence);
    return reconcilePresenceSnapshot(snapshot, replay);
  }

  private applyScriptRuntimeEvent(session: SessionWatch, payload: TriggerScriptRuntimeChangedEvent) {
    const current = this.store.sessionState(this.controlPlaneId, session.instanceId, session.sessionId);
    if (!current.projection) {
      void this.recoverSession(session, true).catch(() => undefined);
      return;
    }
    const trigger = current.projection.triggers.find((entry) => entry.sessionTriggerId === payload.sessionTriggerId);
    if (!trigger || scriptTriggerRuntimeRevisionGap(trigger, payload.scriptRuntime.revision)) {
      void this.recoverSession(session, true).catch(() => undefined);
      return;
    }
    const currentRevision = trigger.scriptRuntime?.revision ?? 0;
    if (payload.scriptRuntime.revision <= currentRevision) return;
    if (session.sync) {
      session.fullSyncRequested = true;
      return;
    }
    this.store.setSession(this.controlPlaneId, session.instanceId, session.sessionId, {
      projection: applyScriptTriggerRuntimeEvent(current.projection, payload),
      phase: 'ready',
      error: undefined,
    });
  }

  private observeInstanceProcessIncarnation(instanceId: string, processIncarnationId: string | undefined) {
    if (!processIncarnationId) return;
    const previous = this.instanceProcessIncarnations.get(instanceId);
    this.instanceProcessIncarnations.set(instanceId, processIncarnationId);
    if (!previous || previous === processIncarnationId) return;
    for (const session of this.sessions.values()) {
      if (session.instanceId !== instanceId) continue;
      void this.recoverSession(session, true).catch(() => undefined);
    }
  }

  private scheduleRefresh() {
    if (this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      void this.refresh().catch(() => undefined);
    }, 100);
  }

  private async recoverSession(session: SessionWatch, full = false) {
    if (full) session.fullSyncRequested = true;
    if (session.sync) return session.sync;
    const epoch = this.epoch;
    const request = this.syncSession(session, epoch).finally(() => {
      if (session.sync !== request) return;
      session.sync = undefined;
      if (session.fullSyncRequested && this.live(epoch)) {
        session.fullSyncRequested = false;
        void this.recoverSession(session, true).catch(() => undefined);
      }
    });
    session.sync = request;
    return request;
  }

  private async syncSession(session: SessionWatch, epoch: number) {
    const current = this.store.sessionState(this.controlPlaneId, session.instanceId, session.sessionId);
    if (!current.projection) this.store.setSession(this.controlPlaneId, session.instanceId, session.sessionId, { phase: 'loading' });
    try {
      const full = session.fullSyncRequested || !current.projection;
      if (full) session.fullSyncRequested = false;
      const next = full
        ? sessionTriggerProjection(await this.client.triggers.listSessionTriggers(session.instanceId, session.sessionId, this.signal))
        : applySessionTriggerDelta(
            current.projection!,
            await this.client.triggers.syncSessionTriggers(session.instanceId, session.sessionId, current.projection!.revision, this.signal),
          );
      if (!this.live(epoch) || !this.sessions.has(sessionKey(session.instanceId, session.sessionId))) return;
      if (current.projection && next.revision < current.projection.revision) return;
      this.store.setSession(this.controlPlaneId, session.instanceId, session.sessionId, {
        projection: next,
        phase: 'ready',
        error: undefined,
      });
      if (session.targetRevision !== undefined && next.revision < session.targetRevision) session.fullSyncRequested = true;
    } catch (cause) {
      if (!this.live(epoch)) return;
      this.store.setSession(this.controlPlaneId, session.instanceId, session.sessionId, {
        phase: current.projection ? 'stale' : 'error',
        error: cause instanceof Error ? cause.message : String(cause),
      });
      throw cause;
    } finally {
      if (session.targetRevision !== undefined && this.store.sessionState(this.controlPlaneId, session.instanceId, session.sessionId).projection?.revision !== undefined
        && this.store.sessionState(this.controlPlaneId, session.instanceId, session.sessionId).projection!.revision >= session.targetRevision) {
        session.targetRevision = undefined;
      }
    }
  }

  private markSessionStale(session: SessionWatch, error?: string) {
    const current = this.store.sessionState(this.controlPlaneId, session.instanceId, session.sessionId);
    this.store.setSession(this.controlPlaneId, session.instanceId, session.sessionId, {
      phase: current.projection ? 'stale' : 'idle',
      ...(error ? { error } : {}),
    });
  }

  private live(epoch: number) {
    return epoch === this.epoch && !this.signal?.aborted && this.store.isGeneration(this.controlPlaneId, this.generation);
  }

  private requireMutation() {
    if (!this.store.state(this.controlPlaneId).canMutate) throw new Error('This account cannot change triggers.');
  }

  private fail(cause: unknown) {
    const current = this.store.state(this.controlPlaneId);
    this.store.set(this.controlPlaneId, {
      phase: current.snapshot.triggers.length ? 'stale' : 'error',
      error: cause instanceof Error ? cause.message : 'Triggers unavailable.',
    });
  }
}

type SessionWatch = {
  instanceId: string;
  sessionId: string;
  targetRevision?: number;
  fullSyncRequested?: boolean;
  sync?: Promise<void>;
};

function sessionKey(instanceId: string, sessionId: string) {
  return JSON.stringify([instanceId, sessionId]);
}
