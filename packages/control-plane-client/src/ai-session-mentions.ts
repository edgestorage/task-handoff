import type {
  AiSessionSummary,
  AiSessionMentionCandidate,
  AiSessionReference,
  AiSessionReferenceKind,
  AiSessionBrowserTargetMentionCandidate,
  AiSessionResourceMentionCandidate,
} from '@task-handoff/protocol/ai-sessions';
import {
  AI_SESSION_RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH,
  AI_SESSION_RESOURCE_MENTION_MAX_CANDIDATES,
  AI_SESSION_RESOURCE_MENTION_SUMMARY_MAX_LENGTH,
  AiSessionResourceMentionStatusSchema,
  createAiSessionInstanceMentionPath,
  createAiSessionResourceMentionPath,
  isAiSessionSideChat,
  parseAiSessionResourceMentionPath,
} from '@task-handoff/protocol/ai-sessions';
import { normalizeAppSessionStatus } from '@task-handoff/protocol/app-sessions';
import type { ThMiniAppMentionCandidate } from './th-mini-app-input.ts';

export type AiSessionMentionToken = { start: number; end: number; query: string };
export type InstanceMentionSource = {
  id: string;
  name: string;
  nodeId: string;
  node?: { name: string };
  runtime?: { type?: string };
  status: string;
  connectionStatus: string;
};
export type InstanceMentionCandidate = {
  kind: 'instance';
  name: string;
  path: string;
  description: string;
  status: string;
  connectionStatus: string;
};
export type ComposerMentionCandidate = AiSessionMentionCandidate | AiSessionResourceMentionCandidate | AiSessionBrowserTargetMentionCandidate | InstanceMentionCandidate | ThMiniAppMentionCandidate;

export function instanceMentionCandidate(instance: InstanceMentionSource, disambiguate = false): InstanceMentionCandidate {
  return {
    kind: 'instance',
    name: instance.name,
    path: createAiSessionInstanceMentionPath(instance.id),
    description: [disambiguate && instance.id, instance.node?.name || instance.nodeId, instance.runtime?.type].filter(Boolean).join(' · '),
    status: instance.status,
    connectionStatus: instance.connectionStatus,
  };
}

export function searchInstanceMentionCandidates(instances: readonly InstanceMentionSource[], currentId: string, query: string) {
  const search = query.trim().toLocaleLowerCase();
  const counts = new Map<string, number>();
  for (const { name } of instances) counts.set(name, (counts.get(name) ?? 0) + 1);
  const rank = (instance: InstanceMentionSource) => {
    const exact = search && [instance.name, instance.id].some((value) => value.toLocaleLowerCase() === search);
    return (exact ? 4 : 0) + (instance.id === currentId ? 2 : 0) + Number(instance.connectionStatus === 'online');
  };
  return instances.filter((instance) => !search || [instance.id, instance.name, instance.node?.name, instance.nodeId]
    .some((value) => value?.toLocaleLowerCase().includes(search)))
    .sort((left, right) => rank(right) - rank(left) || left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
    .slice(0, search ? AI_SESSION_RESOURCE_MENTION_MAX_CANDIDATES : 5)
    .map((instance) => instanceMentionCandidate(instance, (counts.get(instance.name) ?? 0) > 1));
}

function truncate(value: string, maxLength: number) {
  const characters = Array.from(value);
  return characters.length <= maxLength ? value : characters.slice(0, maxLength).join('');
}

export function aiSessionMentionCandidate(input: {
  instanceId: string;
  instanceName?: string;
  session: AiSessionSummary;
}): AiSessionResourceMentionCandidate | undefined {
  const id = input.session.id.trim();
  const cwd = input.session.cwd?.trim();
  if (!id || !cwd) return undefined;
  let path: string;
  try {
    path = createAiSessionResourceMentionPath('ai-session', input.instanceId, id);
  } catch {
    return undefined;
  }
  const name = truncate(input.session.title?.trim() || input.session.userPrompt?.trim() || input.session.summary?.trim() || id, 240);
  const description = truncate([
    input.instanceName?.trim() || input.instanceId,
    input.session.agent,
  ].filter(Boolean).join(' · '), AI_SESSION_RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH);
  const parsedStatus = AiSessionResourceMentionStatusSchema.safeParse(input.session.status);
  return {
    kind: 'ai-session',
    name,
    ...(description ? { description } : {}),
    path,
    status: parsedStatus.success ? parsedStatus.data : 'unknown',
    cwd,
    ...(input.session.summary?.trim() ? { summary: truncate(input.session.summary.trim(), AI_SESSION_RESOURCE_MENTION_SUMMARY_MAX_LENGTH) } : {}),
  };
}

export function searchAiSessionMentionCandidates(
  instances: readonly { id: string; name: string; aiSessions: { sessions: readonly AiSessionSummary[] } }[],
  currentInstanceId: string,
  query: string,
) {
  const search = query.trim().toLowerCase();
  return instances.flatMap((instance) => instance.aiSessions.sessions.flatMap((session) => {
    if (isAiSessionSideChat(session)) return [];
    const candidate = aiSessionMentionCandidate({ instanceId: instance.id, instanceName: instance.name, session });
    if (!candidate || (search && ![candidate.name, candidate.description, instance.id, session.cwd, session.status, session.phase, session.summary]
      .some((value) => value?.toLowerCase().includes(search)))) return [];
    return [{ candidate, currentInstance: instance.id === currentInstanceId, updatedAt: session.updatedAt }];
  })).sort((left, right) => (
    Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
    || Number(right.currentInstance) - Number(left.currentInstance)
    || left.candidate.path.localeCompare(right.candidate.path)
  )).slice(0, search ? AI_SESSION_RESOURCE_MENTION_MAX_CANDIDATES : 5).map(({ candidate }) => candidate);
}

export function aiSessionMentionDescription(candidate: AiSessionResourceMentionCandidate, status: string = candidate.status) {
  return [candidate.description, status, candidate.cwd].filter(Boolean).join(' · ');
}

const kindOrder: Record<ComposerMentionCandidate['kind'], number> = {
  plugin: 0,
  skill: 1,
  file: 2,
  directory: 3,
  app: 4,
  'th-mini-app': 4.5,
  terminal: 5,
  instance: 6,
  'ai-session': 7,
  'browser-tab': 8,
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
      || (left.kind === 'ai-session' || left.kind === 'instance' ? 0 : left.name.localeCompare(right.name))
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
      if (candidate.kind !== 'th-mini-app' && !supports(candidate.kind)) continue;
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
