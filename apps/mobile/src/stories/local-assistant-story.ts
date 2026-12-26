import { latestStorySessionForCreation, type ControlPlaneAiSessions } from '@task-handoff/control-plane-client';
import type { AssistantStorySnapshot } from '@task-handoff/protocol/assistant-stories';
import type { LocalAssistantStoryEntry } from '@task-handoff/protocol/local-assistant-story';
import type { Story } from '@task-handoff/protocol/stories';
import { storyTreeSessionForest } from './story-tree-model';

export type MobileLocalAssistantPresentation =
  | { kind: 'none' }
  | { kind: 'hidden'; snapshot: AssistantStorySnapshot }
  | { kind: 'visible'; snapshot: AssistantStorySnapshot; story: Story }
  | { kind: 'unavailable'; nodeId?: string; reason: string };

export function mobileLocalAssistantPresentation(entry: LocalAssistantStoryEntry | undefined): MobileLocalAssistantPresentation {
  if (!entry) return { kind: 'none' };
  if (entry.status === 'available') {
    return entry.snapshot.assistant.hiddenAt
      ? { kind: 'hidden', snapshot: entry.snapshot }
      : { kind: 'visible', snapshot: entry.snapshot, story: entry.snapshot.story };
  }
  if (entry.reason === 'unsupported' || entry.reason === 'local-node-missing') return { kind: 'none' };
  return { kind: 'unavailable', reason: entry.reason, ...(entry.nodeId ? { nodeId: entry.nodeId } : {}) };
}

/** Assistant Stories never participate in ordinary mobile lists, including while hidden. */
export function excludeLocalAssistantStory(stories: readonly Story[], entry: LocalAssistantStoryEntry | undefined) {
  if (entry?.status !== 'available') return [...stories];
  const { id, ownerNodeId } = entry.snapshot.story;
  return stories.filter((story) => story.id !== id || story.ownerNodeId !== ownerNodeId);
}

export function isLocalAssistantStory(story: Pick<Story, 'id' | 'ownerNodeId'>, snapshot: AssistantStorySnapshot | undefined) {
  return Boolean(snapshot && story.id === snapshot.story.id && story.ownerNodeId === snapshot.story.ownerNodeId);
}

export function localAssistantSnapshotForStory(
  entry: LocalAssistantStoryEntry | undefined,
  story: Pick<Story, 'id' | 'ownerNodeId'> | undefined,
) {
  if (!story || entry?.status !== 'available' || !isLocalAssistantStory(story, entry.snapshot)) return undefined;
  return entry.snapshot;
}

export function localAssistantSessionDefaults(
  snapshot: AssistantStorySnapshot | undefined,
  instances: readonly Pick<{ id: string; nodeId: string }, 'id' | 'nodeId'>[],
  ownerNodeId: string,
  sessions?: ControlPlaneAiSessions,
) {
  if (!snapshot) return undefined;
  const target = instances.find((instance) => instance.id === snapshot.assistant.targetInstanceId && instance.nodeId === ownerNodeId);
  if (!target) return undefined;
  const latest = latestStorySessionForCreation(
    storyTreeSessionForest(sessions),
    snapshot.story.id,
    instances.filter((instance) => instance.nodeId === ownerNodeId).map((instance) => instance.id),
  );
  const matchesBinding = latest?.instanceId === target.id && latest.cwdFolderId === snapshot.assistant.cwdFolderId;
  return {
    instanceId: target.id,
    cwdFolderId: snapshot.assistant.cwdFolderId,
    ...(matchesBinding ? { agent: latest.agent, cwd: latest.cwd } : {}),
  };
}

export function localAssistantSessionMatchesBinding(
  snapshot: AssistantStorySnapshot | undefined,
  instanceId: string,
  session: { cwdFolderId?: string },
) {
  return Boolean(snapshot
    && instanceId === snapshot.assistant.targetInstanceId
    && session.cwdFolderId === snapshot.assistant.cwdFolderId);
}
