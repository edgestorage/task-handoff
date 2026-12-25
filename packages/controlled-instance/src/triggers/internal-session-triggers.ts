import type { AiSessionController } from "@task-handoff/ai-session-runtime";
import type { AiSessionStatus } from "@task-handoff/protocol/ai-sessions";

type Readiness = () => { ready: boolean; remainingMs: number } | undefined;
type Entry = {
  turnId: string;
  userMessageId?: string;
  check?: () => void;
  timer?: ReturnType<typeof setTimeout>;
};

function sameTurn(session: AiSessionStatus | undefined, entry: Entry) {
  const turn = session?.turns?.at(-1);
  return session && turn && session.status !== "failed" && turn.status !== "failed"
    && turn.id === entry.turnId && turn.userMessages?.at(-1)?.id === entry.userMessageId
    && (!session.activeTurnId || [turn.id, turn.providerTurnId].includes(session.activeTurnId));
}

export class InternalSessionTriggers {
  private readonly entries = new Map<string, Entry>();
  private readonly session: (id: string) => AiSessionStatus | undefined;
  private readonly controller: Pick<AiSessionController, "withDispatchGate">;
  private readonly onError: (error: unknown, sessionId: string) => void;

  constructor(
    session: (id: string) => AiSessionStatus | undefined,
    controller: Pick<AiSessionController, "withDispatchGate">,
    onError: (error: unknown, sessionId: string) => void,
  ) {
    this.session = session;
    this.controller = controller;
    this.onError = onError;
  }

  begin(sessionId: string) {
    this.cancel(sessionId);
    const session = this.session(sessionId);
    const turn = session?.turns?.at(-1);
    if (!turn || (session?.status !== "running" && session?.status !== "waiting")) return;
    const entry: Entry = { turnId: turn.id, userMessageId: turn.userMessages?.at(-1)?.id };
    if (!sameTurn(session, entry)) return;
    this.entries.set(sessionId, entry);
    const current = () => this.entries.get(sessionId) === entry;
    const cancel = () => { if (current()) this.cancel(sessionId); };
    return {
      cancel,
      arm: (read: Readiness, name: string, message: string) => {
        if (!current()) return false;
        let dispatching = false;
        entry.check = () => {
          if (!current() || dispatching) return;
          const state = read();
          const target = this.session(sessionId);
          if (!state || state.remainingMs <= 0 || !sameTurn(target, entry)) return cancel();
          clearTimeout(entry.timer);
          entry.timer = setTimeout(cancel, state.remainingMs);
          entry.timer.unref?.();
          if (!state.ready || target?.status !== "idle" || target.turns?.at(-1)?.status !== "completed") return;
          dispatching = true;
          void this.controller.withDispatchGate(sessionId, async (gate) => {
            const latest = read();
            if (!current() || !sameTurn(gate.session, entry) || !latest || latest.remainingMs <= 0) return cancel();
            if (gate.busy || gate.hasPendingUserQueue || gate.session.queue.paused || !latest.ready
              || gate.session.status !== "idle" || gate.session.turns?.at(-1)?.status !== "completed") {
              dispatching = false;
              return;
            }
            cancel();
            await gate.start({ message, trigger: { name, sourceType: "ai-session" } });
          }).catch((error) => {
            cancel();
            this.onError(error, sessionId);
          });
        };
        entry.check();
        return current();
      },
    };
  }

  changed() {
    for (const entry of this.entries.values()) entry.check?.();
  }

  cancel(sessionId: string) {
    clearTimeout(this.entries.get(sessionId)?.timer);
    this.entries.delete(sessionId);
  }

  clear() {
    for (const id of this.entries.keys()) this.cancel(id);
  }
}
