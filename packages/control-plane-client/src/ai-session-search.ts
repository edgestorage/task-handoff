import type { ControlPlaneAiSessionSummary } from "./ai-sessions.ts";
import type { ControlPlaneAiSessionHistorySearchResult } from "@task-handoff/protocol/ai-sessions";

export function aiSessionHistorySearchIncomplete({ coverage }: ControlPlaneAiSessionHistorySearchResult) {
  return coverage.limited || coverage.offline + coverage.unsupported + coverage.timedOut + coverage.failed > 0;
}

export function matchAiSessionPreview(session: Pick<ControlPlaneAiSessionSummary, "lastMessage" | "summary">, input: string) {
  const query = input.trim();
  if (!query) return;
  const literal = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
  for (const text of [session.lastMessage, session.summary]) {
    const match = text?.match(literal);
    if (!text || !match || match.index === undefined) continue;
    const prefix = [...text.slice(0, match.index)].slice(-24).join("");
    const suffix = text.slice(match.index + match[0].length);
    const excerpt = [...(match[0] + suffix)].slice(0, 110).join("");
    return `${prefix.length < match.index ? "…" : ""}${(prefix + excerpt).replace(/\s+/g, " ").trim()}${excerpt.length < match[0].length + suffix.length ? "…" : ""}`;
  }
}
