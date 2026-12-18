import {
  aiSessionLastUserMessageAt,
  aiSessionStableSortKey,
  aiSessionStatusGroup,
  aiSessionTurnDisplayPrompt,
  compareAiSessionsByLastUserMessage,
  controlPlaneLocalFolderDisplayName,
  sortedAiSessionInboxEntries,
  type AiSessionInboxEntry,
  type ControlPlaneAiSessions,
  type ControlPlaneAiSessionSummary,
  type ControlPlaneNodeLocalFolder,
} from '@task-handoff/control-plane-client';

import type { MobileDirectoryProfileState } from '../directories/store';
import { activeMobileStreamingMessage, type AiSessionScope, type MobileAiSessionProfileState, type MobileStreamingMessage } from './store';
import { aiSessionDisplayTurns } from './SessionDetail';
import { translate, type Translate } from '../i18n';
import type { AiSessionInboxGroupBy } from './inbox-view-preferences';
import {
  deriveAiSessionForest,
  filterAiSessionForest,
  flattenAiSessionForest,
} from '@task-handoff/protocol/ai-session-hierarchy';

const english: Translate = (key, params) => translate('en-US', key, params);

export type SessionStatusFilter = 'all' | 'active' | 'waiting' | 'idle' | 'problem';
export type SessionScopeOption = { label: string; scope: AiSessionScope };
export type AiSessionInboxPresentationRow =
  | { type: 'group'; key: string; label: string; count: number; collapsed: boolean }
  | ({ type: 'session' } & AiSessionHierarchyInboxEntry);
export type AiSessionInboxGroupSection = {
  collapsed: boolean;
  count: number;
  entries: AiSessionHierarchyInboxEntry[];
  key: string;
  label: string;
  type: 'group';
};
export type AiSessionInboxSection = AiSessionInboxGroupSection | ({ type: 'session' } & AiSessionHierarchyInboxEntry);
export type AiSessionHierarchyInboxEntry = AiSessionInboxEntry<ControlPlaneAiSessionSummary> & {
  depth?: number;
  hasChildren?: boolean;
  rootSession?: ControlPlaneAiSessionSummary;
};
export type AiSessionInboxFolder = Pick<ControlPlaneNodeLocalFolder, 'id' | 'name' | 'nodeId' | 'path' | 'localizedNames'>;

export function inboxCardContent(session: ControlPlaneAiSessionSummary, messages: readonly MobileStreamingMessage[] = [], t: Translate = english) {
  const turns = aiSessionDisplayTurns(session);
  const lastUserMessageAt = aiSessionLastUserMessageAt(session);
  const matchingTurnIndex = lastUserMessageAt
    ? turns.findIndex((turn) => aiSessionTurnDisplayPrompt(turn) && turn.startedAt === lastUserMessageAt)
    : -1;
  const selectedTurnIndex = matchingTurnIndex >= 0 ? matchingTurnIndex : Math.max(0, turns.length - 1);
  const turn = turns[selectedTurnIndex];
  const streamed = turn ? activeMobileStreamingMessage(messages, turn.id)?.receivedText.trim() || '' : '';
  return {
    prompt: aiSessionTurnDisplayPrompt(turn) || session.userPrompt?.trim() || session.title?.trim() || t('sessions.untitled'),
    response: streamed || turn?.lastMessage?.trim() || turn?.summary?.trim() || session.lastMessage?.trim() || session.summary?.trim() || t('sessions.noResponse'),
    turnCount: session.turnCount ?? turns.length,
    turnIndex: Math.max(0, turns.length - 1),
  };
}

export function inboxEntries(snapshot: ControlPlaneAiSessions | undefined, scope: AiSessionScope = { kind: 'all' }, instanceNodeIds = new Map<string, string>()) {
  return sortedAiSessionInboxEntries((snapshot?.instances ?? [])
    .filter((entry) => scope.kind === 'all'
      || (scope.kind === 'instance' && entry.instanceId === scope.instanceId)
      || (scope.kind === 'node' && instanceNodeIds.get(entry.instanceId) === scope.nodeId))
    .flatMap((entry) => entry.aiSessions.sessions.map((session) => ({ instanceId: entry.instanceId, session }))));
}

export function inboxHierarchyEntries(
  snapshot: ControlPlaneAiSessions | undefined,
  scope: AiSessionScope = { kind: 'all' },
  instanceNodeIds = new Map<string, string>(),
  options: { expandedSessionIds?: ReadonlySet<string>; statusFilter?: SessionStatusFilter } = {},
): AiSessionHierarchyInboxEntry[] {
  const records = (snapshot?.instances ?? [])
    .filter((entry) => scope.kind === 'all'
      || (scope.kind === 'instance' && entry.instanceId === scope.instanceId)
      || (scope.kind === 'node' && instanceNodeIds.get(entry.instanceId) === scope.nodeId))
    .flatMap((entry) => entry.aiSessions.sessions.map((session) => ({ ...session, instanceId: entry.instanceId })));
  const forest = deriveAiSessionForest(records, { orderBy: 'last-user-message' });
  const filter = options.statusFilter && options.statusFilter !== 'all'
    ? filterAiSessionForest(forest, (session) => matchesStatusFilter(session, options.statusFilter!))
    : undefined;
  return flattenAiSessionForest(forest, {
    expandedSessionIds: options.expandedSessionIds,
    forcedExpandedSessionIds: filter?.expandedSessionIds,
    visibleSessionIds: filter?.visibleSessionIds,
  }).map(({ node, depth }) => {
    let root = node;
    while (root.parentSessionId) {
      const parent = forest.nodesById.get(root.parentSessionId);
      if (!parent) break;
      root = parent;
    }
    return {
      instanceId: node.session.instanceId,
      session: node.session,
      rootSession: root.session,
      depth,
      hasChildren: node.children.length > 0,
    };
  });
}

export function aiSessionInboxRows(
  entries: readonly AiSessionHierarchyInboxEntry[],
  directory: Pick<MobileDirectoryProfileState, 'nodes' | 'instances'> | undefined,
  groupBy: AiSessionInboxGroupBy,
  sortByStatus: boolean,
  t: Translate = english,
  collapsedGroupKeys: ReadonlySet<string> = new Set(),
  folders: readonly AiSessionInboxFolder[] = [],
  locale?: string,
): AiSessionInboxPresentationRow[] {
  return aiSessionInboxSections(entries, directory, groupBy, sortByStatus, t, collapsedGroupKeys, folders, locale).flatMap((section) => section.type === 'session'
    ? [section]
    : [
      { type: 'group' as const, key: section.key, label: section.label, count: section.count, collapsed: section.collapsed },
      ...(section.collapsed ? [] : section.entries.map((entry) => ({ type: 'session' as const, ...entry }))),
    ]);
}

export function aiSessionInboxSections(
  entries: readonly AiSessionHierarchyInboxEntry[],
  directory: Pick<MobileDirectoryProfileState, 'nodes' | 'instances'> | undefined,
  groupBy: AiSessionInboxGroupBy,
  sortByStatus: boolean,
  t: Translate = english,
  collapsedGroupKeys: ReadonlySet<string> = new Set(),
  folders: readonly AiSessionInboxFolder[] = [],
  locale?: string,
): AiSessionInboxSection[] {
  const instances = new Map((directory?.instances ?? []).map((instance) => [instance.id, instance]));
  const nodes = new Map((directory?.nodes ?? []).map((node) => [node.id, node]));
  const foldersById = new Map(folders.map((folder) => [folder.id, folder]));
  const hierarchical = entries.some((entry) => entry.depth !== undefined);
  const sorted = hierarchical ? [...entries] : [...entries].sort((left, right) => (
    compareAiSessionsByLastUserMessage(left.session, right.session, sortByStatus)
      || compareNaturalText(instances.get(left.instanceId)?.name || left.instanceId, instances.get(right.instanceId)?.name || right.instanceId)
      || left.instanceId.localeCompare(right.instanceId)
      || aiSessionStableSortKey(left.session).localeCompare(aiSessionStableSortKey(right.session))
  ));
  if (groupBy === 'none') return sorted.map((entry) => ({ type: 'session', ...entry }));

  const groups = new Map<string, { label: string; entries: typeof sorted }>();
  for (const entry of sorted) {
    const instance = instances.get(entry.instanceId);
    const rootSession = entry.rootSession || entry.session;
    const folder = rootSession.cwdFolderId ? foldersById.get(rootSession.cwdFolderId) : undefined;
    const group = aiSessionInboxGroup(entry, groupBy, instance, instance ? nodes.get(instance.nodeId) : undefined, folder, t, locale);
    const current = groups.get(group.key) ?? { label: group.label, entries: [] };
    current.entries.push(entry);
    groups.set(group.key, current);
  }
  return [...groups].map(([key, group]) => {
    const groupKey = `group:${groupBy}:${key}`;
    return {
      type: 'group' as const,
      key: groupKey,
      label: group.label,
      count: group.entries.filter((entry) => !entry.depth).length,
      collapsed: collapsedGroupKeys.has(groupKey),
      entries: group.entries,
    };
  });
}

function aiSessionInboxGroup(
  entry: AiSessionHierarchyInboxEntry,
  groupBy: Exclude<AiSessionInboxGroupBy, 'none'>,
  instance: MobileDirectoryProfileState['instances'][number] | undefined,
  node: MobileDirectoryProfileState['nodes'][number] | undefined,
  folder: AiSessionInboxFolder | undefined,
  t: Translate,
  locale?: string,
) {
  if (groupBy === 'instance') return { key: entry.instanceId, label: instance?.name || entry.instanceId };
  if (groupBy === 'node') return { key: instance?.nodeId || '__unknown_node__', label: node?.name || instance?.nodeId || t('sessions.inbox.unknownNode') };
  const groupingSession = entry.rootSession || entry.session;
  if (groupBy === 'agent') return { key: groupingSession.agent, label: appDisplayName(groupingSession.agent) };
  const path = groupingSession.cwd?.trim() || '';
  return {
    key: normalizeFolderPath(path) || '__unknown_path__',
    label: folder
      ? controlPlaneLocalFolderDisplayName(folder, locale)
      : pathDisplayName(path) || t('sessions.inbox.unknownPath'),
  };
}

function normalizeFolderPath(value: string) {
  if (/^[A-Za-z]:[\\/]/u.test(value)) return value.replace(/\\/gu, '/').replace(/\/+$/u, '').toLocaleLowerCase();
  return value.replace(/\/+$/u, '');
}

function pathDisplayName(path: string) {
  if (!path) return '';
  const normalized = path.replace(/[\\/]+$/u, '');
  const index = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  return index <= 0 ? normalized || path : normalized.slice(index + 1) || normalized;
}

function appDisplayName(id: string) {
  return id.replace(/[-_]+/g, ' ').replace(/\b\w/g, (character) => character.toLocaleUpperCase());
}

function compareNaturalText(left: string, right: string) {
  return left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' });
}

export function matchesStatusFilter(session: ControlPlaneAiSessionSummary, filter: SessionStatusFilter) {
  return filter === 'all' || aiSessionStatusGroup(session) === filter;
}

export function statusFilterLabel(filter: SessionStatusFilter, t: Translate = english) {
  return t(`sessions.filter${filter.charAt(0).toUpperCase()}${filter.slice(1)}` as 'sessions.filterAll');
}

export function inboxStatusMessage(sync: MobileAiSessionProfileState['sync'], t: Translate = english) {
  return sync.phase === 'offline'
    ? t('sessions.syncOffline')
    : sync.phase === 'stale'
      ? t('sessions.syncStale')
      : sync.error;
}

export function inboxIsAwaitingInitialSync(state: Pick<MobileAiSessionProfileState, 'snapshot' | 'sync'>) {
  return !state.snapshot && (state.sync.phase === 'idle' || state.sync.phase === 'loading');
}

export function sessionScopeOptions(directory?: Pick<MobileDirectoryProfileState, 'nodes' | 'instances'>, t: Translate = english): SessionScopeOption[] {
  const nodes = directory?.nodes ?? [];
  const nodeNames = new Map(nodes.map((node) => [node.id, node.name]));
  return [
    { label: t('sessions.scopeAll'), scope: { kind: 'all' } },
    ...nodes.map((node) => ({ label: t('sessions.scopeNode', { name: node.name }), scope: { kind: 'node' as const, nodeId: node.id } })),
    ...(directory?.instances ?? []).map((instance) => ({
      label: t('sessions.scopeInstance', { name: instance.name, node: nodeNames.get(instance.nodeId) || instance.nodeId }),
      scope: { kind: 'instance' as const, instanceId: instance.id },
    })),
  ];
}

export function sameScope(left: AiSessionScope, right: AiSessionScope) {
  return left.kind === right.kind
    && (left.kind === 'all' || (left.kind === 'node' && right.kind === 'node' && left.nodeId === right.nodeId) || (left.kind === 'instance' && right.kind === 'instance' && left.instanceId === right.instanceId));
}

export function workspaceLabel(cwd?: string, t: Translate = english) {
  return cwd?.trim() ? pathDisplayName(cwd.trim()) || cwd.trim() : t('sessions.unknownWorkspace');
}
