import { useMemo, useState } from 'react';
import { partitionInstanceCwdFolders, type ControlPlaneClient } from '@task-handoff/control-plane-client';
import { nodeAgentCapabilitiesFromPublicNode, supportsNodeStoryContextProjects } from '@task-handoff/protocol/node-agent-capabilities';
import { StoryChangedEventType, type Story } from '@task-handoff/protocol/stories';
import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { useStoryEvents } from '../stories/use-story-events';
import type { AiSessionFolderOption } from './new-session-types';

export function useStorySessionFolders(folders: AiSessionFolderOption[], story?: Pick<Story, 'id' | 'ownerNodeId'>) {
  const { api, storyCapability } = useMobileControlPlaneRuntime();
  const storyId = story?.id;
  const nodeId = story?.ownerNodeId;
  const enabled = Boolean(api && storyCapability && storyId && nodeId && folders.some((folder) => folder.cwdFolderId));
  const [settings, setSettings] = useState<{ api: ControlPlaneClient; storyId: string; nodeId: string; ids: string[] }>();

  useStoryEvents(async (signal) => {
    if (!api || !storyId || !nodeId) return;
    try {
      const node = await api.resources.node(nodeId, signal);
      if (signal.aborted) return;
      if (!supportsNodeStoryContextProjects(nodeAgentCapabilitiesFromPublicNode(node.capabilities))) {
        setSettings(undefined);
        return;
      }
      const context = await api.stories.contextSettings(storyId, nodeId, signal);
      if (!signal.aborted) setSettings({ api, storyId: context.storyId, nodeId, ids: context.projectFolderIds });
    } catch {
      if (!signal.aborted) setSettings(undefined);
    }
  }, { enabled, storyId, nodeId, acceptsEvent: (event) => event.type === StoryChangedEventType });

  const ids = enabled && settings && settings.api === api && settings.storyId === storyId && settings.nodeId === nodeId
    ? settings.ids : undefined;
  return useMemo(() => {
    if (!ids) return folders;
    const { pinned, builtin, user } = partitionInstanceCwdFolders(folders, ids);
    return [...pinned, ...builtin, ...user];
  }, [folders, ids]);
}
