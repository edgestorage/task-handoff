import { useEffect, useState } from 'react';
import { mentionCandidateKey, sortMentionCandidates, type ControlPlaneClient } from '@task-handoff/control-plane-client';
import { supportsAiSessionMentionKind, type AiSessionMentionCapabilities } from '@task-handoff/protocol/ai-session-provider-capabilities';
import type { AiSessionMentionCandidate, AiSessionMentionDiagnostic } from '@task-handoff/protocol/ai-sessions';

type CreationSearchInput = Parameters<ControlPlaneClient['aiSessions']['creationMentionFiles']>[1];

type MentionContextBase = { client: ControlPlaneClient; instanceId: string; cwd: string; capabilities: AiSessionMentionCapabilities };
export type ComposerMentionContext = MentionContextBase & (
  { sessionId: string; creation?: never } | { sessionId?: never; creation: Omit<CreationSearchInput, 'query'> }
);

type Results = { candidates?: AiSessionMentionCandidate[]; diagnostics?: AiSessionMentionDiagnostic[]; failed?: boolean };
type Loaded = Results & { client: ControlPlaneClient; key: string };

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
  const scope = JSON.stringify([instanceId, sessionId, cwd, capabilities, creation]);
  const fileKey = JSON.stringify([scope, query]);
  const [catalog, setCatalog] = useState<Loaded>();
  const [files, setFiles] = useState<Loaded>();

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

  const activeCatalog = catalogEnabled && catalog?.key === scope && catalog.client === client ? catalog : undefined;
  const activeFiles = filesEnabled && files?.key === fileKey && files.client === client ? files : undefined;
  const candidates = new Map<string, AiSessionMentionCandidate>();
  if (capabilities) {
    for (const candidate of [...sortMentionCandidates(activeCatalog?.candidates ?? [], query ?? ''), ...activeFiles?.candidates ?? []]) {
      if (supportsAiSessionMentionKind(capabilities, candidate.kind)) candidates.set(mentionCandidateKey(candidate), candidate);
    }
  }
  return {
    candidates: [...candidates.values()],
    loading: catalogEnabled && !activeCatalog || filesEnabled && !activeFiles,
    catalogFailed: Boolean(activeCatalog?.failed),
    filesFailed: Boolean(activeFiles?.failed),
    diagnostics: [...activeCatalog?.diagnostics ?? [], ...activeFiles?.diagnostics ?? []],
  };
}
