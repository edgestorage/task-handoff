import { setImmediate } from "node:timers/promises";
import type { AiSessionHistoryStore } from "@task-handoff/ai-session-runtime";
import { AI_SESSION_HISTORY_SEARCH_INSTANCE_LIMIT, type AiSessionHistoryItem, type AiSessionHistoryTurn, type AiSessionStatus, type InstanceAiSessionHistorySearchResult } from "@task-handoff/protocol/ai-sessions";

const SCAN_TIME_MS = 750;
const SESSION_LIMIT = 80;
const FILE_LIMIT = 2 * 1024 * 1024;
const MESSAGE_LIMIT = 64 * 1024;

type Candidate = {
  id: string;
  updatedAt: string;
  title?: string;
  archived: boolean;
  turns: () => Promise<readonly AiSessionHistoryTurn[]>;
};

export async function searchInstanceAiSessionHistory(
  query: string,
  active: readonly AiSessionStatus[],
  history: AiSessionHistoryStore,
  visibleActive: ReadonlySet<string>,
  visibleArchive: (item: AiSessionHistoryItem) => boolean,
): Promise<InstanceAiSessionHistorySearchResult> {
  const deadline = performance.now() + SCAN_TIME_MS;
  const literal = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
  const result: InstanceAiSessionHistorySearchResult = { hits: [], limited: false };
  const archive = await history.searchIndex(FILE_LIMIT).catch(() => { result.limited = true; return []; });
  const activeIds = new Set(active.map((session) => session.id));
  const activeIdentities = new Set(active.flatMap((session) => session.providerSessionId ? [`${session.agent}:${session.providerSessionId}`] : []));
  const candidates: Candidate[] = [
    ...active.filter((session) => visibleActive.has(session.id)).map((session) => ({
      id: session.id, title: session.title, updatedAt: session.updatedAt, archived: false,
      turns: async () => session.turns ?? [],
    })),
    ...archive.filter((item) => !activeIds.has(item.id) && !activeIdentities.has(`${item.agent}:${item.providerSessionId}`)
      && visibleArchive(item)).map((item) => ({
      id: item.id, title: item.title, updatedAt: item.lastActiveAt, archived: true,
      turns: () => history.searchTurns(item, FILE_LIMIT),
    })),
  ];
  candidates.sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt) || (left.id < right.id ? -1 : 1));
  if (candidates.length > SESSION_LIMIT) result.limited = true;
  for (const candidate of candidates.slice(0, SESSION_LIMIT)) {
    if (performance.now() >= deadline) { result.limited = true; break; }
    const turns = await candidate.turns().catch(() => { result.limited = true; return []; });
    for (let index = turns.length - 1; index >= Math.max(0, turns.length - 50); index -= 1) {
      if (performance.now() >= deadline) { result.limited = true; return result; }
      const turn = turns[index]!;
      const messages = turn.userMessages?.length ? turn.userMessages.map((message) => message.text) : [turn.userPrompt];
      for (const text of [turn.lastMessage, ...messages]) {
        if (performance.now() >= deadline) { result.limited = true; return result; }
        if (!text) continue;
        if (text.length > MESSAGE_LIMIT) result.limited = true;
        const source = utf16Prefix(text, MESSAGE_LIMIT);
        const match = literal.exec(source);
        if (!match) continue;
        if (result.hits.length === AI_SESSION_HISTORY_SEARCH_INSTANCE_LIMIT) { result.limited = true; return result; }
        const before = [...source.slice(Math.max(0, match.index - 36), match.index)].slice(-18).join("");
        const matchedEnd = match.index + match[0].length;
        const after = [...source.slice(matchedEnd, matchedEnd + 36)].slice(0, 18).join("");
        const snippet = `${before.length < match.index ? "…" : ""}${(before + match[0] + after).replace(/\s+/g, " ")}${matchedEnd + after.length < text.length ? "…" : ""}`;
        const updatedAt = turn.updatedAt || turn.startedAt || candidate.updatedAt;
        if (!updatedAt) continue;
        result.hits.push({ sessionId: candidate.id, turnId: turn.id, archived: candidate.archived,
          updatedAt, ...(candidate.title ? { title: utf16Prefix(candidate.title, 240) } : {}), snippet });
        break;
      }
    }
    if (turns.length > 50) result.limited = true;
    await setImmediate();
  }
  return result;
}

function utf16Prefix(text: string, limit: number) {
  if (text.length <= limit) return text;
  const last = text.charCodeAt(limit - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit);
}
