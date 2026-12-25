import type { SendNotificationResult } from "@task-handoff/protocol/notification-agent-tools";
import { isAiSessionRootSession, type AiSessionSummary } from "@task-handoff/protocol/ai-sessions";
import type { NodeNotificationStore, NotificationQuota, NotificationSource } from "./store.ts";

type Scope = Pick<NotificationSource, "instanceId" | "sessionId">;
type Options = {
  store: NodeNotificationStore;
  authorize: (source: Scope) => boolean;
  quota: NotificationQuota;
  published: (event: { instanceId: string; revision: number; notificationId: string }) => void;
};

export class NodeNotificationService {
  private readonly options: Options;

  constructor(options: Options) {
    this.options = options;
  }

  sessionChanged(instanceId: string, previous: AiSessionSummary, current: AiSessionSummary) {
    if (current.status !== "idle" || current.activeTurnId || current.error || !isAiSessionRootSession(current)
      || (previous.status !== "running" && previous.status !== "waiting")) return;
    const turnId = current.latestTurnRef?.id ?? current.turns?.at(-1)?.id ?? previous.activeTurnId;
    if (!turnId || (previous.activeTurnId && previous.activeTurnId !== turnId)) return;
    const turn = current.turns?.find((item) => item.id === turnId);
    const message = turn?.lastMessage?.trim() || current.lastMessage?.trim() || current.summary?.trim();
    const result = this.options.store.acceptCompletion(instanceId, current.id, turnId, current.title?.trim() || current.agent, message);
    if (result) this.publish(result);
  }

  private publish({ notification, created }: ReturnType<NodeNotificationStore["accept"]>) {
    if (created) this.options.published({ instanceId: notification.instanceId, revision: notification.revision, notificationId: notification.id });
    return notification.id;
  }

  send(source: NotificationSource, input: unknown): SendNotificationResult {
    const { authorize, store, quota } = this.options;
    if (!authorize(source)) {
      throw Object.assign(new Error("This node does not allow notifications from this source."), {
        code: "NOTIFICATION_FORBIDDEN", statusCode: 403,
      });
    }
    return { status: "accepted", notificationId: this.publish(store.accept(source, input, quota)) };
  }
}
