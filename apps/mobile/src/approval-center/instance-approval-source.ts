import type { ApprovalCenterItem, ControlPlaneInstanceResourceEntry } from '@task-handoff/control-plane-client';
import type { ApprovalCenterSourceState } from './controller';

export function approvalSourceAvailable(source: ApprovalCenterSourceState | undefined, item: ApprovalCenterItem) {
  if (source?.readyInstanceIds) return 'instanceId' in item && source.readyInstanceIds.has(item.instanceId);
  return source?.health.phase === 'ready';
}

export class InstanceApprovalSource<Snapshot> {
  readonly snapshots = new Map<string, Snapshot>();
  private readonly reads = new Map<string, symbol>();
  private readonly failed = new Set<string>();
  private readonly ready = new Set<string>();
  private readonly pending = new Set<string>();
  private eligible = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly instances: () => readonly ControlPlaneInstanceResourceEntry[],
    private readonly read: (instanceId: string, signal?: AbortSignal) => Promise<Snapshot>,
    private readonly publish: (partial: boolean) => void,
    private readonly accept?: (current: Snapshot, next: Snapshot) => boolean,
  ) {}

  readyInstanceIds() {
    return new Set(this.ready);
  }

  private reconcile() {
    const next = new Set(this.instances().map((instance) => instance.id));
    for (const id of this.eligible) {
      if (next.has(id)) continue;
      this.snapshots.delete(id);
      this.reads.delete(id);
      this.failed.delete(id);
      this.ready.delete(id);
      this.pending.delete(id);
    }
    const added = [...next].filter((id) => !this.eligible.has(id));
    this.eligible = next;
    return added;
  }

  syncDirectory(signal?: AbortSignal) {
    const added = this.reconcile();
    this.publish(this.failed.size > 0);
    for (const id of added) this.schedule(signal, id);
  }

  schedule(signal?: AbortSignal, instanceId?: string) {
    if (signal?.aborted) return;
    if (instanceId) {
      if (!this.eligible.has(instanceId)) return;
      this.pending.add(instanceId);
    } else {
      for (const id of this.eligible) this.pending.add(id);
    }
    if (this.timer || !this.pending.size) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const targets = [...this.pending];
      this.pending.clear();
      void this.refresh(signal, targets);
    }, 100);
  }

  async refresh(signal?: AbortSignal, targets?: readonly string[]) {
    if (signal?.aborted) return;
    const added = this.reconcile();
    const ids = targets ? new Set([...targets, ...added]) : this.eligible;
    await Promise.all([...ids].map(async (id) => {
      if (!this.eligible.has(id)) return;
      this.pending.delete(id);
      const token = Symbol();
      this.reads.set(id, token);
      try {
        const snapshot = await this.read(id, signal);
        if (signal?.aborted || this.reads.get(id) !== token) return;
        const current = this.snapshots.get(id);
        if (!current || !this.accept || this.accept(current, snapshot)) this.snapshots.set(id, snapshot);
        this.ready.add(id);
        this.failed.delete(id);
      } catch {
        if (!signal?.aborted && this.reads.get(id) === token) {
          this.failed.add(id);
          this.ready.delete(id);
        }
      } finally {
        if (this.reads.get(id) === token) this.reads.delete(id);
      }
    }));
    if (!signal?.aborted) this.publish(this.failed.size > 0);
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.clear();
    this.reads.clear();
    this.ready.clear();
    this.failed.clear();
  }
}
