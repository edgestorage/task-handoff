import type { SendNotificationResult } from "@task-handoff/protocol/notification-agent-tools";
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

  send(source: NotificationSource, input: unknown): SendNotificationResult {
    const { authorize, store, quota, published } = this.options;
    if (!authorize(source)) {
      throw Object.assign(new Error("This node does not allow notifications from this source."), {
        code: "NOTIFICATION_FORBIDDEN", statusCode: 403,
      });
    }
    const { notification, created } = store.accept(source, input, quota);
    if (created) {
      published({ instanceId: notification.instanceId, revision: notification.revision, notificationId: notification.id });
    }
    return { status: "accepted", notificationId: notification.id };
  }
}
