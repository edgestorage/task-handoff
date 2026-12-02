import type { AiSessionMentionCandidate } from '@task-handoff/protocol/ai-sessions';

export type AiSessionMentionToken = { start: number; end: number; query: string };

const kindOrder = { plugin: 0, skill: 1, file: 2, directory: 3, app: 4 };

export function mentionCandidateKey(candidate: AiSessionMentionCandidate) {
  return `${candidate.kind}\u0000${candidate.path}`;
}

export function mentionTokenAt(value: string, cursor: number, trigger: string): AiSessionMentionToken | undefined {
  if (!trigger || cursor < trigger.length || cursor > value.length) return undefined;
  const start = value.lastIndexOf(trigger, cursor - trigger.length);
  if (start < 0 || (start > 0 && !/\s/.test(value[start - 1] || ''))) return undefined;
  const query = value.slice(start + trigger.length, cursor);
  if (/\s/.test(query)) return undefined;
  let end = cursor;
  while (end < value.length && !/\s/.test(value[end] || '')) end += 1;
  return { start, end, query };
}

export function sortMentionCandidates(candidates: readonly AiSessionMentionCandidate[], query: string) {
  const normalized = query.trim().toLocaleLowerCase();
  return candidates
    .filter((candidate) => !normalized || `${candidate.name}\n${candidate.description || ''}\n${candidate.path}`.toLocaleLowerCase().includes(normalized))
    .sort((left, right) => kindOrder[left.kind] - kindOrder[right.kind] || left.name.localeCompare(right.name));
}
