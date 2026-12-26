import type { ControlPlaneCloudAccountActor } from "../auth/authorization.ts";

type TrustedSession = {
  actor?: ControlPlaneCloudAccountActor;
  close(reason: string): Promise<void> | void;
};

export type TrustedSessionClaim = Readonly<{ epoch: number }>;

/**
 * Tracks live Relay sessions. Trust in a device alone does not prove a live share.
 */
export class TrustedDeviceSessionRegistry {
  private readonly sessions = new Map<string, Set<TrustedSession>>();
  private readonly closedPinRevisions = new Map<string, number>();
  private epoch = 0;
  onShareChanged?: (pinId: string, active: boolean) => void;

  beginClaim(): TrustedSessionClaim {
    return Object.freeze({ epoch: this.epoch });
  }

  activeActor(pinId: string) {
    return this.sessions.get(pinId)?.values().next().value?.actor;
  }

  register(pinId: string, authorizationRevision: number, claim: TrustedSessionClaim, session: TrustedSession) {
    if (claim.epoch !== this.epoch || (this.closedPinRevisions.get(pinId) ?? 0) >= authorizationRevision) return undefined;
    const current = this.sessions.get(pinId) ?? new Set<TrustedSession>();
    current.add(session);
    this.sessions.set(pinId, current);
    if (current.size === 1 && session.actor?.accessMode === "shared") this.onShareChanged?.(pinId, true);
    return () => {
      const active = this.sessions.get(pinId);
      if (!active?.delete(session)) return;
      if (!active.size) {
        this.sessions.delete(pinId);
        if (session.actor?.accessMode === "shared") this.onShareChanged?.(pinId, false);
      }
    };
  }

  async closePin(pinId: string, authorizationRevision: number, reason: string) {
    this.closedPinRevisions.set(pinId, Math.max(this.closedPinRevisions.get(pinId) ?? 0, authorizationRevision));
    const active = [...(this.sessions.get(pinId) ?? [])];
    this.sessions.delete(pinId);
    if (active.some(session => session.actor?.accessMode === "shared")) this.onShareChanged?.(pinId, false);
    await Promise.allSettled(active.map((session) => session.close(reason)));
  }

  async closeAll(reason: string) {
    this.epoch += 1;
    const active = [...this.sessions.entries()];
    this.sessions.clear();
    for (const [pinId, sessions] of active) {
      if ([...sessions].some(session => session.actor?.accessMode === "shared")) this.onShareChanged?.(pinId, false);
    }
    await Promise.allSettled(active.flatMap(([, sessions]) => [...sessions].map((session) => session.close(reason))));
  }
}
