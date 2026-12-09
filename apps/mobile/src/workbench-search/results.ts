import { matchAiSessionPreview, type ControlPlaneAiSessionSummary, type ControlPlaneAiSessions, type ControlPlaneAppSessions, type ControlPlaneInstanceResourceEntry } from '@task-handoff/control-plane-client';
import { isAiSessionSideChat } from '@task-handoff/protocol/ai-sessions';
import type { Story } from '@task-handoff/protocol/stories';

export type WorkbenchSearchKind = 'aiSessions' | 'stories' | 'appSessions' | 'instances';
type SearchDestination =
  | { pathname: '/sessions/[instanceId]/[sessionId]' | '/app-sessions/[instanceId]/[sessionId]'; params: { instanceId: string; sessionId: string } }
  | { pathname: '/stories/[storyId]'; params: { storyId: string; nodeId: string } }
  | { pathname: '/instances/[instanceId]'; params: { instanceId: string } };

export type WorkbenchSearchResult = {
  key: string;
  title: string;
  detail?: string;
  preview?: Pick<ControlPlaneAiSessionSummary, 'lastMessage' | 'summary'>;
  previewMatch?: string;
  updatedAt?: string;
  destination: SearchDestination;
};

type SearchSources = {
  aiSessions?: ControlPlaneAiSessions;
  appSessions?: ControlPlaneAppSessions;
  instances: readonly Pick<ControlPlaneInstanceResourceEntry, 'id' | 'name' | 'nodeId'>[];
  stories: readonly Story[];
  nodeLabels: ReadonlyMap<string, string>;
};

export function workbenchSearchResults({ aiSessions, appSessions, instances, stories, nodeLabels }: SearchSources) {
  const instanceNames = new Map(instances.map((instance) => [instance.id, instance.name]));
  const results: Record<WorkbenchSearchKind, WorkbenchSearchResult[]> = {
    aiSessions: (aiSessions?.instances ?? []).flatMap(({ aiSessions: snapshot, instanceId }) => snapshot.sessions
      .filter((session) => !isAiSessionSideChat(session))
      .map((session) => ({
        key: JSON.stringify(['aiSession', instanceId, session.id]),
        title: session.title?.trim() || session.id,
        detail: instanceNames.get(instanceId) || instanceId,
        preview: { lastMessage: session.lastMessage, summary: session.summary },
        updatedAt: session.updatedAt,
        destination: { pathname: '/sessions/[instanceId]/[sessionId]', params: { instanceId, sessionId: session.id } },
      }))),
    stories: stories.filter((story) => !story.archivedAt).map((story) => ({
      key: JSON.stringify(['story', story.ownerNodeId, story.id]),
      title: story.title,
      detail: nodeLabels.get(story.ownerNodeId) || story.ownerNodeId,
      updatedAt: story.updatedAt,
      destination: { pathname: '/stories/[storyId]', params: { nodeId: story.ownerNodeId, storyId: story.id } },
    })),
    appSessions: (appSessions?.instances ?? []).flatMap(({ appSessions: snapshot, instanceId }) => snapshot.sessions.map((session) => ({
      key: JSON.stringify(['appSession', instanceId, session.id]),
      title: session.title?.trim() || session.appId || session.id,
      detail: instanceNames.get(instanceId) || instanceId,
      updatedAt: session.updatedAt || session.createdAt,
      destination: { pathname: '/app-sessions/[instanceId]/[sessionId]', params: { instanceId, sessionId: session.id } },
    }))),
    instances: instances.map((instance) => ({
      key: JSON.stringify(['instance', instance.id]),
      title: instance.name,
      detail: nodeLabels.get(instance.nodeId) || instance.nodeId,
      destination: { pathname: '/instances/[instanceId]', params: { instanceId: instance.id } },
    })),
  };
  for (const items of Object.values(results)) {
    items.sort((left, right) => (right.updatedAt || '').localeCompare(left.updatedAt || '')
      || left.title.localeCompare(right.title) || left.key.localeCompare(right.key));
  }
  return results;
}

export function matchingWorkbenchSearchResults(results: ReturnType<typeof workbenchSearchResults>, input: string) {
  const query = input.trim().toLocaleLowerCase();
  return (Object.keys(results) as WorkbenchSearchKind[]).flatMap((kind) => {
    const candidates = !query && kind === 'instances' ? [] : results[kind];
    const data = (query ? candidates.flatMap((result) => {
      const previewMatch = result.preview && matchAiSessionPreview(result.preview, input);
      if (!previewMatch && !result.title.toLocaleLowerCase().includes(query)) return [];
      return [previewMatch ? { ...result, previewMatch } : result];
    }) : candidates)
      .slice(0, query ? 60 : 5);
    return data.length ? [{ kind, key: kind, data }] : [];
  });
}
