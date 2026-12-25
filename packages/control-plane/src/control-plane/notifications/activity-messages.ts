import { AiSessionEventType, AiSessionMessageDeltaEventSchema } from "@task-handoff/protocol/ai-sessions";
import { activityCandidate, activityExcerpt, compareActivityCandidates, type ActivitySession } from "@task-handoff/protocol/node-notifications";
import type { EventEnvelope } from "@task-handoff/protocol/events";
import type { ControlPlaneService } from "../application/service.ts";
import type { ControlPlaneEventBus } from "../events/bus.ts";

export type ActivitySource = { instanceId: string; sessions: readonly ActivitySession[] };
type Head = { turnId: string; itemId: string; updatedAt: string; text?: string; pending?: boolean };
export const activitySessionKey = (instanceId: string, sessionId: string) => JSON.stringify([instanceId, sessionId]);

export class ActivityMessages {
  private readonly heads = new Map<string, Head>();
  private release?: () => void;
  private demand = new Set<string>();
  private sessions = new Set<string>();

  subscribe(events: ControlPlaneEventBus | undefined, instances: Set<string>, sessions: Set<string>) {
    this.sessions = sessions;
    for (const key of this.heads.keys()) if (!sessions.has(key)) this.heads.delete(key);
    if (instances.size === this.demand.size && [...instances].every((id) => this.demand.has(id))) return;
    this.demand = instances;
    this.release?.();
    this.release = instances.size ? events?.registerAiSessionTransientDemand({
      messageDeltas: { allInstances: false, instanceIds: [...instances] }, timelineAllSessions: false, timelineSessions: [],
    }) : undefined;
  }

  changed(event: EventEnvelope) {
    if (!this.demand.size || event.replay || event.type !== AiSessionEventType.MessageDelta) return false;
    const parsed = AiSessionMessageDeltaEventSchema.safeParse(event.payload);
    if (!parsed.success) return false;
    const { instanceId, sessionId, turnId, itemId, generatedAt } = parsed.data;
    const key = activitySessionKey(instanceId, sessionId);
    if (!this.sessions.has(key) || (event.scope?.instanceId && event.scope.instanceId !== instanceId)) return false;
    const previous = this.heads.get(key);
    if (previous && Date.parse(previous.updatedAt) > Date.parse(generatedAt)) return false;
    this.heads.set(key, { turnId, itemId, updatedAt: generatedAt, pending: true });
    return !previous?.pending;
  }

  async preview(sources: ActivitySource[], inbox: Partial<Pick<ControlPlaneService, "getAiSessionActiveMessage">>) {
    const candidates = sources.flatMap(({ instanceId, sessions }) => sessions.map((session) => {
      const head = this.heads.get(activitySessionKey(instanceId, session.id));
      const active = session.status === "running" && head && (!session.activeTurnId || head.turnId === session.activeTurnId) ? head : undefined;
      const candidate = activityCandidate(instanceId, session);
      if (active) {
        active.pending = false;
        candidate.priority = -1;
        candidate.changed = Date.parse(active.updatedAt);
        if (session.lastMessageItemId === active.itemId && candidate.message) active.text = activityExcerpt(candidate.message, true);
      }
      return { ...candidate, head: active };
    }));
    candidates.sort(compareActivityCandidates);
    const latest = candidates.find(({ session }) => session.status === "running") ?? candidates[0];
    if (!latest) return "";
    const { head, instanceId, session } = latest;
    if (session.status === "running" && inbox.getAiSessionActiveMessage && head?.text === undefined) {
      const read = await inbox.getAiSessionActiveMessage(instanceId, session.id).catch(() => undefined);
      const message = read?.message;
      if (message && (!session.activeTurnId || message.turnId === session.activeTurnId)
        && (!head || (message.itemId === head.itemId && message.turnId === head.turnId))) {
        latest.message = message.text || latest.message;
      }
      if (head) head.text = activityExcerpt(latest.message, true);
    } else if (head?.text) latest.message = head.text;
    const selected = latest.message ? latest : candidates[0];
    const title = Array.from(selected.session.title?.trim() ?? "").slice(0, 48).join("");
    const message = activityExcerpt(selected.message, selected.session.status === "running");
    return title || message ? JSON.stringify({ title, message }) : "";
  }
}
