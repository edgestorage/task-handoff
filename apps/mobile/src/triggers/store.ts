import type { ControlPlaneTriggerTemplate, ControlPlaneTriggers, SessionTriggerPresence, SessionTriggerView, TriggerPresenceSnapshot } from '@task-handoff/protocol/triggers';
import type { SessionTriggerProjection } from '@task-handoff/control-plane-client';

export type MobileTriggerState = {
  controlPlaneId: string;
  snapshot: ControlPlaneTriggers;
  presence: TriggerPresenceSnapshot;
  templates?: ControlPlaneTriggerTemplate[];
  templatesLoaded: boolean;
  phase: 'idle' | 'loading' | 'ready' | 'stale' | 'offline' | 'error';
  canMutate: boolean;
  error?: string;
};

export type MobileSessionTriggerState = {
  controlPlaneId: string;
  instanceId: string;
  sessionId: string;
  projection?: SessionTriggerProjection;
  phase: 'idle' | 'loading' | 'ready' | 'stale' | 'error';
  error?: string;
};

const emptySnapshot = (): ControlPlaneTriggers => ({ updatedAt: new Date(0).toISOString(), triggers: [] });
const emptyPresence = (): TriggerPresenceSnapshot => ({ revision: 0, presences: [] });
type Listener = () => void;

function sessionKey(controlPlaneId: string, instanceId: string, sessionId: string) {
  return JSON.stringify([controlPlaneId, instanceId, sessionId]);
}

function presenceKey(presence: Pick<SessionTriggerPresence, 'instanceId' | 'sessionId'>) {
  return JSON.stringify([presence.instanceId, presence.sessionId]);
}

export function reconcilePresenceSnapshot(
  snapshot: TriggerPresenceSnapshot,
  replay: readonly SessionTriggerPresence[] = [],
): TriggerPresenceSnapshot {
  const presences = new Map<string, SessionTriggerPresence>();
  for (const presence of snapshot.presences) presences.set(presenceKey(presence), presence);
  for (const presence of replay) {
    const key = presenceKey(presence);
    const existing = presences.get(key);
    if (existing && existing.revision > presence.revision) continue;
    presences.set(key, presence);
  }
  return {
    revision: snapshot.revision,
    presences: [...presences.values()].sort((left, right) => (
      left.instanceId.localeCompare(right.instanceId) || left.sessionId.localeCompare(right.sessionId)
    )),
  };
}

export class MobileTriggerStore {
  private readonly states = new Map<string, MobileTriggerState>();
  private readonly sessionStates = new Map<string, MobileSessionTriggerState>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly generations = new Map<string, number>();

  generation(controlPlaneId: string) { return this.generations.get(controlPlaneId) ?? 0; }
  isGeneration(controlPlaneId: string, generation: number) { return this.generation(controlPlaneId) === generation; }
  state(controlPlaneId: string) {
    const existing = this.states.get(controlPlaneId);
    if (existing) return existing;
    const initial: MobileTriggerState = { controlPlaneId, snapshot: emptySnapshot(), presence: emptyPresence(), templatesLoaded: false, phase: 'idle', canMutate: false };
    this.states.set(controlPlaneId, initial);
    return initial;
  }
  set(controlPlaneId: string, patch: Partial<Omit<MobileTriggerState, 'controlPlaneId'>>) {
    const next = { ...this.state(controlPlaneId), ...patch, controlPlaneId };
    this.states.set(controlPlaneId, next);
    for (const listener of this.listeners.get(controlPlaneId) ?? []) listener();
    return next;
  }
  subscribe(controlPlaneId: string, listener: Listener) {
    const listeners = this.listeners.get(controlPlaneId) ?? new Set<Listener>();
    listeners.add(listener);
    this.listeners.set(controlPlaneId, listeners);
    return () => { listeners.delete(listener); };
  }
  applyPresence(controlPlaneId: string, presence: SessionTriggerPresence) {
    const current = this.state(controlPlaneId).presence;
    const existing = current.presences.find((entry) => entry.instanceId === presence.instanceId && entry.sessionId === presence.sessionId);
    if (existing && existing.revision > presence.revision) return;
    const presences = current.presences
      .filter((entry) => entry.instanceId !== presence.instanceId || entry.sessionId !== presence.sessionId)
      .concat(presence)
      .sort((left, right) => left.instanceId.localeCompare(right.instanceId) || left.sessionId.localeCompare(right.sessionId));
    this.set(controlPlaneId, { presence: { ...current, presences } });
  }
  sessionState(controlPlaneId: string, instanceId: string, sessionId: string): MobileSessionTriggerState {
    const key = sessionKey(controlPlaneId, instanceId, sessionId);
    const existing = this.sessionStates.get(key);
    if (existing) return existing;
    const initial: MobileSessionTriggerState = { controlPlaneId, instanceId, sessionId, phase: 'idle' };
    this.sessionStates.set(key, initial);
    return initial;
  }
  setSession(controlPlaneId: string, instanceId: string, sessionId: string, patch: Partial<Omit<MobileSessionTriggerState, 'controlPlaneId' | 'instanceId' | 'sessionId'>>) {
    const key = sessionKey(controlPlaneId, instanceId, sessionId);
    const next = { ...this.sessionState(controlPlaneId, instanceId, sessionId), ...patch, controlPlaneId, instanceId, sessionId };
    this.sessionStates.set(key, next);
    for (const listener of this.listeners.get(controlPlaneId) ?? []) listener();
    return next;
  }
  sessionTriggers(controlPlaneId: string, instanceId: string, sessionId: string): SessionTriggerView[] {
    return this.sessionState(controlPlaneId, instanceId, sessionId).projection?.triggers ?? [];
  }
  clearSession(controlPlaneId: string, instanceId: string, sessionId: string) {
    const key = sessionKey(controlPlaneId, instanceId, sessionId);
    if (this.sessionStates.delete(key)) {
      for (const listener of this.listeners.get(controlPlaneId) ?? []) listener();
    }
  }
  clearProfile(controlPlaneId: string) {
    const deleted = this.states.delete(controlPlaneId);
    let deletedSessions = false;
    for (const key of this.sessionStates.keys()) {
      const [profileId] = JSON.parse(key) as [string, string, string];
      if (profileId === controlPlaneId) {
        this.sessionStates.delete(key);
        deletedSessions = true;
      }
    }
    this.generations.set(controlPlaneId, this.generation(controlPlaneId) + 1);
    if (deleted || deletedSessions) for (const listener of this.listeners.get(controlPlaneId) ?? []) listener();
  }
}

export const mobileTriggerStore = new MobileTriggerStore();
