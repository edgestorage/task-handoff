import type { AiSessionMessagePosition, AiSessionSummary, AiSessionTurn } from '@task-handoff/protocol/ai-sessions';
import { aiSessionMessageKey } from './ai-session-state.ts';

type MessageIdentity = Parameters<typeof aiSessionMessageKey>[0];

export class AiSessionPositionedMessage {
  readonly identity: MessageIdentity;
  readonly sequence: number;
  text = '';
  private readonly pending = new Map<number, string>();
  private settled = false;

  constructor(identity: MessageIdentity, sequence: number) {
    this.identity = identity;
    this.sequence = sequence;
  }

  static select(current: AiSessionPositionedMessage | undefined, identity: MessageIdentity, sequence: number) {
    if (!current || sequence > current.sequence) return new AiSessionPositionedMessage(identity, sequence);
    if (sequence === current.sequence && !current.settled && aiSessionMessageKey(current.identity) === aiSessionMessageKey(identity)) return current;
    return undefined;
  }

  append(offset: number, delta: string) {
    if (offset + delta.length > this.text.length) {
      this.pending.set(offset, delta);
      if (this.pending.size > 128) this.pending.delete(Math.min(...this.pending.keys()));
      this.drain();
    }
  }

  restore(text: string) {
    if (text.length > this.text.length) this.text = text;
    this.drain();
  }

  needsRecovery(deferred?: AiSessionMessagePosition) {
    if (!this.pending.size) return false;
    if (!deferred || this.sequence !== deferred.itemSequence) return true;
    let offset = Math.max(this.text.length, deferred.offset);
    for (const [start, delta] of this.orderedPending()) {
      if (start > offset) return true;
      offset = Math.max(offset, start + delta.length);
    }
    return false;
  }

  settle() {
    this.text = '';
    this.pending.clear();
    this.settled = true;
  }

  private orderedPending() {
    return [...this.pending].sort(([left], [right]) => left - right);
  }

  private drain() {
    for (const [offset, delta] of this.orderedPending()) {
      if (offset > this.text.length) break;
      this.pending.delete(offset);
      if (offset + delta.length > this.text.length) this.text += delta.slice(this.text.length - offset);
    }
  }
}

export function aiSessionActiveMessageDisposition(
  session: Pick<AiSessionSummary, 'status' | 'activeTurnId' | 'latestTurnRef' | 'lastMessageItemId' | 'turns'> | undefined,
  message: { turnId: string; itemId: string },
  startedWithTurn?: string,
): 'apply' | 'defer' | 'discard' {
  if (!session) return 'defer';
  const turn = session.turns?.find((candidate) => aiSessionMessageMatchesTurn(message, candidate));
  if (session.lastMessageItemId === message.itemId || turn?.status === 'completed' || turn?.status === 'failed') return 'discard';
  if (session.status !== 'running' && session.status !== 'waiting') {
    return session.latestTurnRef?.id === (turn?.id ?? message.turnId) || session.activeTurnId === message.turnId ? 'discard' : 'defer';
  }
  if (session.activeTurnId && ![message.turnId, turn?.id, turn?.providerTurnId].includes(session.activeTurnId)) {
    return startedWithTurn === message.turnId ? 'discard' : 'defer';
  }
  return 'apply';
}

export function aiSessionMessageMatchesTurn(message: { turnId: string }, turn: Pick<Partial<AiSessionTurn>, 'id' | 'providerTurnId'>) {
  return message.turnId === turn.id || message.turnId === turn.providerTurnId;
}
