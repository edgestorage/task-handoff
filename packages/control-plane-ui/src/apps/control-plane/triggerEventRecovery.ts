export type TriggerRevisionObservation = {
  accepted: boolean;
  gap: boolean;
  revision: number;
};

/**
 * Tracks the trigger revision observed on the event stream. A snapshot may be
 * applied only when it is not older than the event that caused the recovery.
 */
export class TriggerRevisionTracker {
  private readonly revisions = new Map<string, number>();

  observe(instanceId: string, revision: number): TriggerRevisionObservation {
    const previous = this.revisions.get(instanceId);
    if (previous !== undefined && revision <= previous) {
      return { accepted: false, gap: false, revision };
    }
    this.revisions.set(instanceId, revision);
    return {
      accepted: true,
      gap: previous !== undefined && revision > previous + 1,
      revision,
    };
  }

  baseline(instanceId: string, revision: number | undefined) {
    if (revision === undefined) return;
    const previous = this.revisions.get(instanceId);
    if (previous === undefined || revision > previous) this.revisions.set(instanceId, revision);
  }

  current(instanceId: string) {
    return this.revisions.get(instanceId);
  }

  reset(instanceId?: string) {
    if (instanceId === undefined) this.revisions.clear();
    else this.revisions.delete(instanceId);
  }
}

export function triggerEventRevision(payload: unknown): number | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const revision = (payload as Record<string, unknown>).revision;
  return typeof revision === "number" && Number.isInteger(revision) && revision >= 0 ? revision : undefined;
}
