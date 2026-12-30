import type { AiSessionSummary, AiSessionTurn, AiSessionUserMessageDetail } from "@task-handoff/protocol/ai-sessions";

export type AiSessionUserMessageSegment = Pick<AiSessionUserMessageDetail, "id" | "text" | "attachments" | "mentions" | "trigger">;

export function turnGoalObjective(
  session: Pick<AiSessionSummary, "activeTurnId" | "goal"> | undefined,
  turn: Pick<AiSessionTurn, "id" | "providerTurnId" | "goalTriggerObjective"> | undefined,
) {
  if (!turn) return undefined;
  if (turn.goalTriggerObjective) return turn.goalTriggerObjective;
  const { activeTurnId, goal } = session || {};
  if (!activeTurnId || (goal?.status !== "active" && goal?.status !== "paused")) return undefined;
  return turn.id === activeTurnId || turn.providerTurnId === activeTurnId ? goal.objective : undefined;
}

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
