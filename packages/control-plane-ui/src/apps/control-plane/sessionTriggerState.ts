import type { ControlPlaneClient } from "@task-handoff/control-plane-client";
import {
  applyScriptTriggerRuntimeEvent,
  applySessionTriggerDelta,
  parseSessionTriggerRuntimeEvent,
  scriptTriggerRuntimeRevisionGap,
  sessionTriggerProjection,
  type SessionTriggerRuntimeEvent,
  type SessionTriggerProjection,
} from "@task-handoff/control-plane-client";

export type SessionTriggerStatePhase = "idle" | "loading" | "ready" | "stale" | "error";

export type SessionTriggerState = {
  instanceId: string;
  sessionId: string;
  phase: SessionTriggerStatePhase;
  projection?: SessionTriggerProjection;
  error?: string;
};

type Entry = SessionTriggerState & {
  generation: number;
  refs: number;
  targetRevision?: number;
  sync?: Promise<void>;
  fullSyncRequested?: boolean;
};

type Listener = (key: string) => void;

function stateKey(instanceId: string, sessionId: string) {
  return JSON.stringify([instanceId, sessionId]);
}

function publicState(entry: Entry): SessionTriggerState {
  return {
    instanceId: entry.instanceId,
    sessionId: entry.sessionId,
    phase: entry.phase,
    ...(entry.projection ? { projection: entry.projection } : {}),
    ...(entry.error ? { error: entry.error } : {}),
  };
}

/**
 * Session trigger state is scoped to the receiving session. The global trigger
 * index is intentionally not used here: templates and temporary SessionTriggers
 * have different lifetimes and a template edit must not mutate applied triggers.
 */
export class SessionTriggerStateStore {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<Listener>();
  private generation = 0;

  track(instanceId: string, sessionId: string): SessionTriggerState {
    const key = stateKey(instanceId, sessionId);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        instanceId,
        sessionId,
        phase: "idle",
        generation: this.generation,
        refs: 1,
      };
      this.entries.set(key, entry);
      this.notify(key);
    } else {
      entry.refs += 1;
    }
    return publicState(entry);
  }

  untrack(instanceId: string, sessionId: string) {
    const key = stateKey(instanceId, sessionId);
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.refs = Math.max(0, entry.refs - 1);
    if (entry.refs === 0 && this.entries.delete(key)) this.notify(key);
  }

  get(instanceId: string, sessionId: string): SessionTriggerState | undefined {
    const entry = this.entries.get(stateKey(instanceId, sessionId));
    return entry ? publicState(entry) : undefined;
  }

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async recover(instanceId: string, sessionId: string, client: ControlPlaneClient, options: { full?: boolean; signal?: AbortSignal } = {}) {
    const entry = this.ensure(instanceId, sessionId);
    if (options.full) entry.fullSyncRequested = true;
    if (entry.sync) return entry.sync;
    const sync = this.sync(entry, client, options.signal);
    entry.sync = sync;
    try {
      await sync;
    } finally {
      if (entry.sync === sync) entry.sync = undefined;
      if (entry.fullSyncRequested && entry.generation === this.generation) {
        entry.fullSyncRequested = false;
        void this.recover(instanceId, sessionId, client, { full: true });
      }
    }
  }

  async recoverOpen(client: ControlPlaneClient) {
    await Promise.all([...this.entries.values()].map((entry) => (
      this.recover(entry.instanceId, entry.sessionId, client, { full: true }).catch(() => undefined)
    )));
  }

  async recoverTracked(instanceId: string, sessionId: string, client: ControlPlaneClient) {
    if (!this.entries.has(stateKey(instanceId, sessionId))) return false;
    await this.recover(instanceId, sessionId, client, { full: true });
    return true;
  }

  async recoverInstance(instanceId: string, client: ControlPlaneClient) {
    const targets = [...this.entries.values()].filter((entry) => entry.instanceId === instanceId);
    if (!targets.length) return false;
    await Promise.all(targets.map((entry) => (
      this.recover(entry.instanceId, entry.sessionId, client, { full: true }).catch(() => undefined)
    )));
    return true;
  }

  /** Applies a trigger event to any tracked session and returns whether it was a trigger event. */
  applyEvent(event: unknown, client: ControlPlaneClient) {
    const parsed = parseSessionTriggerRuntimeEvent(event);
    if (!parsed) return false;
    return this.applyRuntimeEvent(parsed, client);
  }

  applyRuntimeEvent(event: SessionTriggerRuntimeEvent, client: ControlPlaneClient) {
    const entry = this.entries.get(stateKey(event.payload.instanceId, event.payload.sessionId));
    if (!entry) return true;
    if (event.kind === "script-runtime") {
      const parsed = event.payload;
      if (!entry.projection) {
        void this.recover(parsed.instanceId, parsed.sessionId, client, { full: true }).catch(() => undefined);
        return true;
      }
      const trigger = entry.projection.triggers.find((item) => item.sessionTriggerId === parsed.sessionTriggerId);
      if (!trigger || scriptTriggerRuntimeRevisionGap(trigger, parsed.scriptRuntime.revision)) {
        void this.recover(parsed.instanceId, parsed.sessionId, client, { full: true }).catch(() => undefined);
        return true;
      }
      const currentRevision = trigger.scriptRuntime?.revision ?? 0;
      if (parsed.scriptRuntime.revision <= currentRevision) return true;
      if (entry.sync) {
        entry.fullSyncRequested = true;
        return true;
      }
      entry.projection = applyScriptTriggerRuntimeEvent(entry.projection, parsed);
      entry.phase = "ready";
      entry.error = undefined;
      this.notify(stateKey(parsed.instanceId, parsed.sessionId));
      return true;
    }
    const parsed = event.payload;
    if (entry.projection && parsed.revision <= entry.projection.revision) return true;
    entry.targetRevision = Math.max(entry.targetRevision ?? 0, parsed.revision);
    if (entry.sync) return true;
    void this.recover(parsed.instanceId, parsed.sessionId, client).catch(() => undefined);
    return true;
  }

  reset() {
    this.generation += 1;
    for (const [key, entry] of this.entries) {
      entry.generation = this.generation;
      entry.phase = entry.projection ? "stale" : "idle";
      entry.error = undefined;
      entry.targetRevision = undefined;
      entry.sync = undefined;
      entry.fullSyncRequested = false;
      this.notify(key);
    }
  }

  private ensure(instanceId: string, sessionId: string) {
    const key = stateKey(instanceId, sessionId);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { instanceId, sessionId, phase: "idle", generation: this.generation, refs: 0 };
      this.entries.set(key, entry);
    }
    return entry;
  }

  private async sync(entry: Entry, client: ControlPlaneClient, signal?: AbortSignal) {
    const key = stateKey(entry.instanceId, entry.sessionId);
    const generation = entry.generation;
    if (!entry.projection) {
      entry.phase = "loading";
      this.notify(key);
    }
    try {
      const full = entry.fullSyncRequested || !entry.projection;
      if (full) entry.fullSyncRequested = false;
      const next = full
        ? sessionTriggerProjection(await client.triggers.listSessionTriggers(entry.instanceId, entry.sessionId, signal))
        : applySessionTriggerDelta(
            entry.projection!,
            await client.triggers.syncSessionTriggers(entry.instanceId, entry.sessionId, entry.projection!.revision, signal),
          );
      if (entry.generation !== generation || this.generation !== generation) return;
      if (entry.projection && next.revision < entry.projection.revision) return;
      entry.projection = next;
      entry.phase = "ready";
      entry.error = undefined;
      this.notify(key);
      if (entry.targetRevision !== undefined && next.revision < entry.targetRevision) {
        entry.fullSyncRequested = true;
      }
    } catch (cause) {
      if (entry.generation !== generation || this.generation !== generation) return;
      entry.phase = entry.projection ? "stale" : "error";
      entry.error = cause instanceof Error ? cause.message : String(cause);
      this.notify(key);
      throw cause;
    } finally {
      if (entry.targetRevision !== undefined && entry.projection && entry.projection.revision >= entry.targetRevision) {
        entry.targetRevision = undefined;
      }
    }
  }

  private notify(key: string) {
    for (const listener of this.listeners) listener(key);
  }
}

export const sessionTriggerState = new SessionTriggerStateStore();
