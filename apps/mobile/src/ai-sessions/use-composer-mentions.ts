import { useEffect, useState } from 'react';
import { thMiniAppMentionCandidate } from '@task-handoff/control-plane-client';
import type { ThMiniAppRecord } from '@task-handoff/protocol/th-mini-apps';
import { mergeMentionCandidates, searchAiSessionMentionCandidates, searchInstanceMentionCandidates, type ComposerMentionCandidate, type ControlPlaneAiSessions, type ControlPlaneClient, type InstanceMentionSource } from '@task-handoff/control-plane-client';
import { supportsAiSessionComposerMentionKind, type AiSessionMentionCapabilities } from '@task-handoff/protocol/ai-session-provider-capabilities';
import type { AiSessionMentionCandidate, AiSessionMentionDiagnostic, AiSessionResourceMentionCandidate } from '@task-handoff/protocol/ai-sessions';

type CreationSearchInput = Parameters<ControlPlaneClient['aiSessions']['creationMentionFiles']>[1];

type MentionContextBase = {
  miniApps?: readonly Pick<ThMiniAppRecord, 'name' | 'id' | 'status'>[];
  client: ControlPlaneClient;
  instanceId: string;
  cwd: string;
  capabilities: AiSessionMentionCapabilities;
  directory?: {
    nodes: readonly { id: string; name: string }[];
    instances: readonly InstanceMentionSource[];
  };
};

function instanceCandidates(context: ComposerMentionContext, query: string) {
  if (!context.directory || !supportsAiSessionComposerMentionKind(context.capabilities, 'instance')) return [];
  const nodes = new Map(context.directory.nodes.map((node) => [node.id, node]));
  const instances: InstanceMentionSource[] = context.directory.instances.map((instance) => ({ ...instance, node: nodes.get(instance.nodeId) }));
  return searchInstanceMentionCandidates(instances, context.instanceId, query);
}
export type ComposerMentionContext = MentionContextBase & (
  { sessionId: string; creation?: never } | { sessionId?: never; creation: Omit<CreationSearchInput, 'query'>; sessions?: ControlPlaneAiSessions }
);

function creationSessionCandidates(context: ComposerMentionContext, query: string) {
  if (!context.creation || !context.sessions || !context.directory || !supportsAiSessionComposerMentionKind(context.capabilities, 'ai-session')) return [];
  const names = new Map(context.directory.instances.map(({ id, name }) => [id, name]));
  const instances = context.sessions.instances.flatMap(({ instanceId, aiSessions }) => {
    const name = names.get(instanceId);
    return name === undefined ? [] : [{ id: instanceId, name, aiSessions }];
  });
  return searchAiSessionMentionCandidates(instances, context.instanceId, query);
}

type Results<T extends ComposerMentionCandidate> = { candidates?: T[]; diagnostics?: AiSessionMentionDiagnostic[]; failed?: boolean };
type Loaded<T extends ComposerMentionCandidate> = Results<T> & { client: ControlPlaneClient; key: string };

export function useComposerMentions(context: ComposerMentionContext | undefined, query: string | undefined) {
  const { client, instanceId, sessionId, cwd, capabilities, creation } = context ?? {};
  const folderId = creation?.cwdFolderId;
  const selectionType = creation?.workspaceSelection?.type;
  const worktree = creation?.workspaceSelection?.type === 'worktree' ? creation.workspaceSelection : undefined;
  const repositoryContextId = worktree?.repositoryContextId;
  const worktreeId = worktree?.worktreeId;
  const enabled = query !== undefined && Boolean(client && instanceId && cwd);
  const catalogEnabled = enabled && Boolean(sessionId && (capabilities?.skills || capabilities?.plugins || capabilities?.apps));
  const filesEnabled = enabled && Boolean(capabilities?.files || capabilities?.directories);
  const resourcesEnabled = enabled && Boolean(sessionId && (capabilities?.terminal || capabilities?.aiSessions));
  const scope = JSON.stringify([instanceId, sessionId, cwd, capabilities, creation]);
  const fileKey = JSON.stringify([scope, query]);
  const resourceKey = JSON.stringify([scope, query]);
  const [catalog, setCatalog] = useState<Loaded<AiSessionMentionCandidate>>();
  const [files, setFiles] = useState<Loaded<AiSessionMentionCandidate>>();
  const [resources, setResources] = useState<Loaded<AiSessionResourceMentionCandidate>>();

  useEffect(() => {
    if (!catalogEnabled || !client || !instanceId || !sessionId) return;
    const abort = new AbortController();
    void client.aiSessions.mentionCatalog(instanceId, sessionId, abort.signal).then((result) => {
      if (!abort.signal.aborted) setCatalog({ ...result, key: scope, client });
    }).catch(() => { if (!abort.signal.aborted) setCatalog({ failed: true, key: scope, client }); });
    return () => abort.abort();
  }, [catalogEnabled, client, instanceId, scope, sessionId]);

  useEffect(() => {
    if (!filesEnabled || !client || !instanceId || query === undefined) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      const request = sessionId
        ? client.aiSessions.searchMentionFiles(instanceId, sessionId, query, abort.signal)
        : client.aiSessions.creationMentionFiles(instanceId, {
            ...(folderId ? { cwdFolderId: folderId } : {}),
            ...(selectionType === 'worktree' && repositoryContextId && worktreeId ? { workspaceSelection: { type: 'worktree', repositoryContextId, worktreeId } } : {}),
            ...(selectionType === 'current' ? { workspaceSelection: { type: 'current' } } : {}),
            query,
          }, abort.signal);
      void request.then((result) => {
        if (!abort.signal.aborted && result.query === query) setFiles({ ...result, key: fileKey, client });
      }).catch(() => { if (!abort.signal.aborted) setFiles({ failed: true, key: fileKey, client }); });
    }, 180);
    return () => { abort.abort(); clearTimeout(timer); };
  }, [client, fileKey, filesEnabled, folderId, instanceId, query, repositoryContextId, selectionType, sessionId, worktreeId]);

  useEffect(() => {
    if (!resourcesEnabled || !client || !instanceId || !sessionId || query === undefined) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      void client.aiSessions.resourceMentionCatalog(instanceId, sessionId, query, abort.signal).then((result) => {
        if (!abort.signal.aborted && result.query === query) setResources({ ...result, key: resourceKey, client });
      }).catch(() => { if (!abort.signal.aborted) setResources({ failed: true, key: resourceKey, client }); });
    }, 180);
    return () => { abort.abort(); clearTimeout(timer); };
  }, [client, instanceId, query, resourceKey, resourcesEnabled, sessionId]);

  const activeCatalog = catalogEnabled && catalog?.key === scope && catalog.client === client ? catalog : undefined;
  const activeFiles = filesEnabled && files?.key === fileKey && files.client === client ? files : undefined;
  const activeResources = resourcesEnabled && resources?.key === resourceKey && resources.client === client ? resources : undefined;
  const candidates = capabilities
    ? mergeMentionCandidates<ComposerMentionCandidate>(
        [activeCatalog?.candidates ?? [], activeFiles?.candidates ?? [],
          context?.creation && query !== undefined ? creationSessionCandidates(context, query) : activeResources?.candidates ?? [],
          context && query !== undefined ? instanceCandidates(context, query) : [],
          query !== undefined ? context?.miniApps?.filter(app => app.status === 'active').map(thMiniAppMentionCandidate) ?? [] : []],
        query ?? '',
        (kind) => supportsAiSessionComposerMentionKind(capabilities, kind),
        { serverFilteredSourceIndexes: [2, 3] },
      )
    : [];
  if (creation && query === '') {
    const isResource = (item: ComposerMentionCandidate) => item.kind === 'ai-session' || item.kind === 'instance';
    candidates.sort((left, right) => Number(isResource(right)) - Number(isResource(left)));
  }
  return {
    candidates,
    loading: catalogEnabled && !activeCatalog || filesEnabled && !activeFiles || resourcesEnabled && !activeResources,
    catalogFailed: Boolean(activeCatalog?.failed),
    filesFailed: Boolean(activeFiles?.failed),
    resourcesFailed: Boolean(activeResources?.failed),
    diagnostics: [...activeCatalog?.diagnostics ?? [], ...activeFiles?.diagnostics ?? []],
  };
}
