import type { AssistantStorySnapshot } from "@task-handoff/protocol/assistant-stories";
import type { LocalAssistantStoryEntry } from "@task-handoff/protocol/local-assistant-story";
import type { Story } from "@task-handoff/protocol/stories";
import type { InstanceWithAiSessions, NodeLocalFolder } from "../../../api/types";

export type LocalAssistantListState =
  | "loading"
  | "visible"
  | "hidden"
  | "unavailable"
  | "unsupported";

export function localAssistantListState(
  entry: LocalAssistantStoryEntry | undefined,
  pending: boolean,
): LocalAssistantListState {
  if (pending && !entry) return "loading";
  if (!entry) return "unavailable";
  if (entry.status === "available") return entry.snapshot.assistant.hiddenAt ? "hidden" : "visible";
  if (entry.reason === "unsupported" || entry.reason === "local-node-missing") return "unsupported";
  return "unavailable";
}

export function assistantWorkspaceAvailability(
  snapshot: AssistantStorySnapshot | undefined,
  instances: readonly InstanceWithAiSessions[],
  foldersByNodeId: Readonly<Record<string, readonly NodeLocalFolder[]>>,
): "available" | "instance-missing" | "folder-missing" | "unknown" {
  if (!snapshot) return "unknown";
  const assistant = snapshot.assistant;
  const instance = instances.find((candidate) => candidate.id === assistant.targetInstanceId);
  if (!instance) return "instance-missing";
  const folder = (foldersByNodeId[snapshot.story.ownerNodeId] || []).find((candidate) => candidate.id === assistant.cwdFolderId);
  return folder ? "available" : "folder-missing";
}

/** Keep assistant Stories out of every ordinary catalog projection, including future additional assistants. */
export function excludeAssistantStories(stories: readonly Story[], assistantStoryIds: ReadonlySet<string>) {
  if (!assistantStoryIds.size) return [...stories];
  return stories.filter((story) => !assistantStoryIds.has(story.id));
}
