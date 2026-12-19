import { createBrowserUuid } from "../../../lib/random-id.ts";

export type WindowClaimResult = { action: "claimed" } | { action: "focused"; focused: boolean };

type WindowMessage = {
  type: "owner" | "claim" | "release" | "focus";
  identityKey: string;
  windowId: string;
};

export function createWebInstanceWindowCoordinator(options: {
  channel?: BroadcastChannel;
  focus?: () => void;
  locks?: Pick<LockManager, "request"> | null;
  windowId?: string;
  onOwnershipLost?: (identityKey: string) => void;
} = {}) {
  const channel = options.channel || new BroadcastChannel("task-handoff.instance-detail-windows");
  const windowId = options.windowId || createBrowserUuid();
  const focus = options.focus || (() => window.focus());
  const locks = options.locks === undefined ? globalThis.navigator?.locks : options.locks || undefined;
  let currentIdentityKey = "";
  let releaseCurrentLock: (() => Promise<void>) | undefined;
  const owners = new Map<string, { windowId: string; seenAt: number }>();
  const heartbeat = setInterval(() => {
    if (currentIdentityKey) send({ type: "owner", identityKey: currentIdentityKey, windowId });
  }, 1_000);

  function send(message: WindowMessage) {
    channel.postMessage(message);
  }

  function handleMessage(event: MessageEvent<WindowMessage>) {
    const message = event.data;
    if (!message?.identityKey || message.windowId === windowId) return;
    if (message.type === "release") {
      if (owners.get(message.identityKey)?.windowId === message.windowId) owners.delete(message.identityKey);
      return;
    }
    if (message.type === "owner") {
      if (currentIdentityKey === message.identityKey && message.windowId < windowId && !locks) {
        const lostIdentityKey = currentIdentityKey;
        currentIdentityKey = "";
        owners.set(message.identityKey, { windowId: message.windowId, seenAt: Date.now() });
        options.onOwnershipLost?.(lostIdentityKey);
        return;
      }
      owners.set(message.identityKey, { windowId: message.windowId, seenAt: Date.now() });
      if (currentIdentityKey === message.identityKey && message.windowId > windowId && !locks) {
        send({ type: "owner", identityKey: message.identityKey, windowId });
      }
      return;
    }
    if (message.type === "claim" && currentIdentityKey === message.identityKey) {
      owners.set(message.identityKey, { windowId, seenAt: Date.now() });
      send({ type: "owner", identityKey: message.identityKey, windowId });
      return;
    }
    if (message.type === "focus" && currentIdentityKey === message.identityKey) {
      focus();
      send({ type: "owner", identityKey: message.identityKey, windowId });
    }
  }

  channel.addEventListener("message", handleMessage as EventListener);

  async function discover(identityKey: string) {
    const known = owners.get(identityKey);
    if (known && Date.now() - known.seenAt > 3_000) owners.delete(identityKey);
    send({ type: "claim", identityKey, windowId });
    await new Promise((resolve) => setTimeout(resolve, 50));
    return owners.get(identityKey)?.windowId;
  }

  async function claim(identityKey: string): Promise<WindowClaimResult> {
    if (identityKey === currentIdentityKey) return { action: "claimed" };
    let releaseTargetHold: (() => void) | undefined;
    let targetLockRequest: Promise<unknown> | undefined;
    let lockAcquired = false;
    if (locks) {
      let settleAcquired: (acquired: boolean) => void = () => undefined;
      const acquired = new Promise<boolean>((resolve) => { settleAcquired = resolve; });
      const held = new Promise<void>((resolve) => { releaseTargetHold = resolve; });
      targetLockRequest = locks.request(`task-handoff.instance-detail:${identityKey}`, { ifAvailable: true }, async (lock) => {
        lockAcquired = Boolean(lock);
        settleAcquired(lockAcquired);
        if (lock) await held;
      });
      await acquired;
    }
    const owner = lockAcquired ? undefined : await discover(identityKey);
    if ((!lockAcquired && locks) || (owner && owner !== windowId)) {
      send({ type: "focus", identityKey, windowId });
      return { action: "focused", focused: true };
    }
    if (releaseCurrentLock) await releaseCurrentLock();
    releaseCurrentLock = releaseTargetHold && targetLockRequest
      ? async () => {
          releaseTargetHold?.();
          await targetLockRequest;
        }
      : undefined;
    if (currentIdentityKey) send({ type: "release", identityKey: currentIdentityKey, windowId });
    currentIdentityKey = identityKey;
    owners.set(identityKey, { windowId, seenAt: Date.now() });
    send({ type: "owner", identityKey, windowId });
    if (!locks) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (currentIdentityKey !== identityKey) {
        send({ type: "focus", identityKey, windowId });
        return { action: "focused", focused: true };
      }
    }
    return { action: "claimed" };
  }

  function dispose() {
    clearInterval(heartbeat);
    void releaseCurrentLock?.();
    releaseCurrentLock = undefined;
    if (currentIdentityKey) send({ type: "release", identityKey: currentIdentityKey, windowId });
    channel.removeEventListener("message", handleMessage as EventListener);
    channel.close();
  }

  return {
    claim,
    dispose,
    currentIdentityKey: () => currentIdentityKey,
    currentInstanceId: () => currentIdentityKey,
  };
}
