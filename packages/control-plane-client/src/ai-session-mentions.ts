import type {
  AiSessionMentionCandidate,
  AiSessionReference,
  AiSessionReferenceKind,
  AiSessionBrowserTargetMentionCandidate,
  AiSessionResourceMentionCandidate,
} from '@task-handoff/protocol/ai-sessions';
import { parseAiSessionResourceMentionPath } from '@task-handoff/protocol/ai-sessions';
import { normalizeAppSessionStatus } from '@task-handoff/protocol/app-sessions';

export type AiSessionMentionToken = { start: number; end: number; query: string };
export type ComposerMentionCandidate = AiSessionMentionCandidate | AiSessionResourceMentionCandidate | AiSessionBrowserTargetMentionCandidate;

const kindOrder: Record<AiSessionReferenceKind, number> = {
  plugin: 0,
  skill: 1,
  file: 2,
  directory: 3,
  app: 4,
  terminal: 5,
  'ai-session': 6,
  'browser-tab': 7,
};

export function mentionCandidateKey(candidate: Pick<ComposerMentionCandidate, 'kind' | 'path'>) {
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

export function sortMentionCandidates<T extends Pick<ComposerMentionCandidate, 'kind' | 'name' | 'description' | 'path'>>(
  candidates: readonly T[],
  query: string,
  trustedKeys?: ReadonlySet<string>,
) {
  const normalized = query.trim().toLocaleLowerCase();
  return candidates
    .filter((candidate) => trustedKeys?.has(mentionCandidateKey(candidate))
      || !normalized
      || `${candidate.name}\n${candidate.description || ''}\n${candidate.path}`.toLocaleLowerCase().includes(normalized))
    .sort((left, right) => (
      kindOrder[left.kind] - kindOrder[right.kind]
      // AI Sessions arrive ordered by recency; preserve that order instead of
      // re-sorting the recent window alphabetically.
      || (left.kind === 'ai-session' ? 0 : left.name.localeCompare(right.name))
    ));
}

/** Merge provider catalog, file search, and resource discovery behind one capability filter. */
export function mergeMentionCandidates<T extends Pick<ComposerMentionCandidate, 'kind' | 'name' | 'description' | 'path'>>(
  sources: readonly (readonly T[])[],
  query: string,
  supports: (kind: AiSessionReferenceKind) => boolean,
  options: { serverFilteredSourceIndexes?: readonly number[] } = {},
) {
  const merged = new Map<string, T>();
  const trustedKeys = new Set<string>();
  const serverFilteredSourceIndexes = new Set(options.serverFilteredSourceIndexes ?? []);
  for (const [sourceIndex, source] of sources.entries()) {
    for (const candidate of source) {
      if (!supports(candidate.kind)) continue;
      const key = mentionCandidateKey(candidate);
      merged.set(key, candidate);
      // When the server already applied a richer query (for example AI Session
      // summary/status/cwd), the client must not re-filter it by display text.
      if (serverFilteredSourceIndexes.has(sourceIndex)) trustedKeys.add(key);
      else trustedKeys.delete(key);
    }
  }
  return sortMentionCandidates([...merged.values()], query, trustedKeys);
}

/** Resolve a sent Terminal label only against the authoritative App Session projection. */
export function terminalMentionTargetId(
  instanceId: string,
  appSessions: readonly Record<string, unknown>[],
  reference: Pick<AiSessionReference, 'kind' | 'path'>,
) {
  if (reference.kind !== 'terminal') return undefined;
  const parsed = parseAiSessionResourceMentionPath('terminal', reference.path);
  if (!parsed || parsed.instanceId !== instanceId) return undefined;
  const session = appSessions.find((candidate) => candidate.id === parsed.resourceId);
  if (!session || session.kind !== 'tty') return undefined;
  if (normalizeAppSessionStatus(typeof session.status === 'string' ? session.status : undefined) !== 'running') {
    return undefined;
  }
  return parsed.resourceId;
}

/** Resolve a sent AI Session label only against the current instance's authoritative session projection. */
export function aiSessionMentionTargetSessionId(
  instanceId: string,
  aiSessions: readonly Record<string, unknown>[],
  reference: Pick<AiSessionReference, 'kind' | 'path'>,
) {
  if (reference.kind !== 'ai-session') return undefined;
  const parsed = parseAiSessionResourceMentionPath('ai-session', reference.path);
  if (!parsed || parsed.instanceId !== instanceId) return undefined;
  if (!aiSessions.some((candidate) => candidate.id === parsed.resourceId)) return undefined;
  return parsed.resourceId;
}
