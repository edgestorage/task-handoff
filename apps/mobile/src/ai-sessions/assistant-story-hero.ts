import type { LocalAssistantStoryEntry } from '@task-handoff/protocol/local-assistant-story';

export function newSessionUsesAssistantPortrait(
  requestedStoryId: string | string[] | undefined,
  localAssistant: LocalAssistantStoryEntry | undefined,
  enabled: boolean,
) {
  return enabled
    && typeof requestedStoryId === 'string'
    && localAssistant?.status === 'available'
    && requestedStoryId === localAssistant.snapshot.story.id;
}
