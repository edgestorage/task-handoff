import { z } from "zod";

export const NOTIFICATION_AGENT_TOOL_NAMES = ["send_notification"] as const;
export const NotificationAgentToolNameSchema = z.enum(NOTIFICATION_AGENT_TOOL_NAMES);
export type NotificationAgentToolName = z.infer<typeof NotificationAgentToolNameSchema>;

export const SendNotificationInputSchema = z.object({
  title: z.string().trim().min(1).max(100),
  message: z.string().trim().min(1).max(500),
  level: z.enum(["info", "success", "warning", "error"]).default("info"),
});
export type SendNotificationInput = z.output<typeof SendNotificationInputSchema>;

export const SendNotificationResultSchema = z.object({
  status: z.literal("accepted"),
  notificationId: z.string().trim().min(1),
});
export type SendNotificationResult = z.output<typeof SendNotificationResultSchema>;

export const NOTIFICATION_AGENT_TOOL_SCHEMAS = {
  send_notification: { input: SendNotificationInputSchema, output: SendNotificationResultSchema },
} as const;

export const NOTIFICATION_AGENT_TOOL_DESCRIPTIONS = {
  send_notification: "Post a notification from this session to the node's notification center and eligible subscribed devices. Use only when requested, for an important outcome, or when human attention is needed. Do not include secrets or routine progress. This does not end the turn. Accepted means saved on the node, not delivered or read.",
} satisfies Record<NotificationAgentToolName, string>;
