import type { SessionTriggerPresence } from '@task-handoff/protocol/triggers';

export function sessionTriggerPresenceKey(instanceId: string, sessionId: string) {
  return JSON.stringify([instanceId, sessionId]);
}

export function activeSessionTriggerKeys(presences: readonly SessionTriggerPresence[]): ReadonlySet<string> {
  return new Set(presences
    .filter((presence) => presence.active)
    .map((presence) => sessionTriggerPresenceKey(presence.instanceId, presence.sessionId)));
}
