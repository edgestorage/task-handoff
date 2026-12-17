import type { AiSessionUserMessageDetail } from "@task-handoff/protocol/ai-sessions";

export type AiSessionUserMessageSegment = Pick<AiSessionUserMessageDetail, "id" | "text" | "attachments" | "mentions" | "trigger">;

export function aiSessionUserMessageSegments(
  messages: readonly AiSessionUserMessageSegment[] | undefined,
  fallback?: { id?: string; text?: string },
): AiSessionUserMessageSegment[] {
  const segments = (messages || []).filter((message) => message.text.trim() || message.attachments.length || message.trigger);
  if (segments.length) return segments;
  const text = fallback?.text?.trim();
  if (!text) return [];
  return [{
    id: fallback?.id || "user-summary",
    text: fallback?.text || "",
    attachments: [],
  }];
}

export function joinAiSessionUserMessageText(messages: readonly { text: string }[]) {
  return messages
    .map((message) => message.text.trim())
    .filter(Boolean)
    .join("\n\n");
}
