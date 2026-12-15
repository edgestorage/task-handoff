import type {
  ControlPlaneAiSessions,
  ControlPlaneAiSessionSummary,
  ControlPlaneInstanceResourceEntry,
} from '@task-handoff/control-plane-client';
import { normalizeManualStoryOrder, orderStorySessionRootsByPin, reorderStoryKeys } from '@task-handoff/control-plane-client';
import type { Story, StoryDocument } from '@task-handoff/protocol/stories';
import type { StorySortMode } from './story-view-preferences';
import { deriveAiSessionForest, flattenAiSessionForest } from '@task-handoff/protocol/ai-session-hierarchy';

export const STORY_TREE_DOCUMENT_LIMIT = 5;
export const STORY_TREE_ROW_GAP = 8;

export type StoryTreeSession = {
  depth: number;
  hasChildren: boolean;
  instanceId: string;
  instanceName: string;
  session: ControlPlaneAiSessionSummary;
};

export function storyTreeKey(story: Pick<Story, 'id' | 'ownerNodeId'>) {
  return `${story.ownerNodeId}:${story.id}`;
}

export function storyDragRowHeight(expanded: boolean, groupHeight: number | undefined, headerHeight: number | undefined, borderWidth: number) {
  if (expanded) return groupHeight;
  return headerHeight === undefined ? groupHeight : headerHeight + borderWidth * 2;
}

export function replaceVisibleStoryOrder(fullOrder: readonly string[], visibleOrder: readonly string[]) {
  const visible = new Set(visibleOrder);
  const reordered = visibleOrder.filter((key) => fullOrder.includes(key));
  let index = 0;
  return fullOrder.map((key) => visible.has(key) ? reordered[index++] ?? key : key);
}

export function storyDragPreview(
  keys: readonly string[],
  sourceKey: string,
  sourceCenter: number,
  targets: readonly { key: string; center: number; height: number }[],
  dy: number,
  rowGap: number,
) {
  const pointerCenter = sourceCenter + dy;
  const target = targets.reduce((closest, candidate) => (
    Math.abs(candidate.center - pointerCenter) < Math.abs(closest.center - pointerCenter) ? candidate : closest
  ));
  const reorderedKeys = reorderStoryKeys(keys, sourceKey, target.key, target.center > sourceCenter ? 'after' : 'before');
  const targetsByKey = new Map(targets.map((item) => [item.key, item]));
  let previewTop = 0;
  for (const key of reorderedKeys) {
    if (key === sourceKey) break;
    previewTop += (targetsByKey.get(key)?.height ?? 0) + rowGap;
  }
  const previewCenter = previewTop + (targetsByKey.get(sourceKey)?.height ?? 0) / 2;
  return {
    keys: reorderedKeys,
    offsetY: pointerCenter - previewCenter,
  };
}

export function storyDragShifts(
  sourceOrder: readonly string[],
  previewOrder: readonly string[],
  targets: readonly { key: string; height: number }[],
  rowGap: number,
) {
  const heights = new Map(targets.map((target) => [target.key, target.height]));
  const sourceTops = new Map<string, number>();
  const previewTops = new Map<string, number>();
  let sourceTop = 0;
  let previewTop = 0;
  for (const key of sourceOrder) {
    sourceTops.set(key, sourceTop);
    sourceTop += (heights.get(key) ?? 0) + rowGap;
  }
  for (const key of previewOrder) {
    previewTops.set(key, previewTop);
    previewTop += (heights.get(key) ?? 0) + rowGap;
  }
  return new Map(previewOrder.map((key) => [key, (previewTops.get(key) ?? 0) - (sourceTops.get(key) ?? 0)]));
}

export function sortStoryTree(stories: readonly Story[], locale: string, mode: StorySortMode = 'name', sessionsByStory?: ReadonlyMap<string, StoryTreeSession[]>, manualKeys: readonly string[] = []) {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  const byArchiveState = (left: Story, right: Story) => Number(Boolean(left.archivedAt)) - Number(Boolean(right.archivedAt));
  const byName = (left: Story, right: Story) => (
    collator.compare(left.title, right.title) || storyTreeKey(left).localeCompare(storyTreeKey(right))
  );
  if (mode === 'last-user-message') return [...stories].sort((left, right) => {
    const leftTime = Math.max(...(sessionsByStory?.get(storyTreeKey(left)) ?? []).map((entry) => !entry.depth ? Date.parse(entry.session.lastUserMessageAt || '') : 0), 0);
    const rightTime = Math.max(...(sessionsByStory?.get(storyTreeKey(right)) ?? []).map((entry) => !entry.depth ? Date.parse(entry.session.lastUserMessageAt || '') : 0), 0);
    return byArchiveState(left, right) || rightTime - leftTime || byName(left, right);
  });
  if (mode === 'manual') {
    const order = new Map(normalizeManualStoryOrder(stories, manualKeys).map((key, index) => [key, index]));
    return [...stories].sort((left, right) => byArchiveState(left, right) || (order.get(storyTreeKey(left)) ?? Number.MAX_SAFE_INTEGER) - (order.get(storyTreeKey(right)) ?? Number.MAX_SAFE_INTEGER) || byName(left, right));
  }
  return [...stories].sort((left, right) => byArchiveState(left, right) || byName(left, right));
}

export function groupStoryTreeSessions(
  stories: readonly Story[],
  instances: readonly ControlPlaneInstanceResourceEntry[],
  forest: ReturnType<typeof storyTreeSessionForest>,
  expandedSessionIds: ReadonlySet<string> = new Set(),
) {
  const availableStoryKeys = new Set(stories.map(storyTreeKey));
  const instanceDirectory = new Map(instances.map((instance) => [instance.id, instance]));
  const grouped = new Map<string, StoryTreeSession[]>();

  for (const root of orderStorySessionRootsByPin(forest.roots)) {
    const instance = instanceDirectory.get(root.session.instanceId);
    if (!instance || !root.session.storyId) continue;
    const key = `${instance.nodeId}:${root.session.storyId}`;
    if (!availableStoryKeys.has(key)) continue;
    const entries = grouped.get(key) ?? [];
    const treeEntries = flattenAiSessionForest({ ...forest, roots: [root] }, { expandedSessionIds });
    entries.push(...treeEntries.map(({ node, depth }) => ({
      depth,
      hasChildren: node.children.length > 0,
      instanceId: instance.id,
      instanceName: instance.name,
      session: node.session,
    })));
    grouped.set(key, entries);
  }
  return grouped;
}

export function storyTreeSessionForest(snapshot: ControlPlaneAiSessions | undefined) {
  return deriveAiSessionForest((snapshot?.instances ?? []).flatMap((instanceSnapshot) => (
    instanceSnapshot.aiSessions.sessions.map((session) => ({ ...session, instanceId: instanceSnapshot.instanceId }))
  )), { orderBy: 'last-user-message' });
}

export function unassignedStoryRootInstanceIds(snapshot: ControlPlaneAiSessions | undefined) {
  return new Set(storyTreeSessionForest(snapshot).roots
    .filter((root) => !root.session.storyId)
    .map((root) => root.session.instanceId));
}

export function visibleStoryTreeDocuments(documents: readonly StoryDocument[], expanded: boolean) {
  return expanded || documents.length <= STORY_TREE_DOCUMENT_LIMIT
    ? documents
    : documents.slice(-STORY_TREE_DOCUMENT_LIMIT);
}

export function mergeStoryTreeSnapshot(current: readonly Story[], incoming: readonly Story[], unavailableNodeIds: readonly string[]) {
  if (!unavailableNodeIds.length) return [...incoming];
  const unavailable = new Set(unavailableNodeIds);
  const incomingKeys = new Set(incoming.map(storyTreeKey));
  return [
    ...incoming,
    ...current.filter((story) => unavailable.has(story.ownerNodeId) && !incomingKeys.has(storyTreeKey(story))),
  ];
}
