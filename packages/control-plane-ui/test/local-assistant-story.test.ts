import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  assistantWorkspaceAvailability,
  excludeAssistantStories,
  localAssistantListState,
} from "../src/apps/control-plane/story/localAssistantStory.ts";

const timestamp = "2026-11-29T00:00:00.000Z";
const story = {
  id: "story_assistant",
  ownerNodeId: "node_local",
  title: "TH Assistant",
  documents: [],
  actions: [],
  createdAt: timestamp,
  updatedAt: timestamp,
};
const snapshot = {
  protocolVersion: "2026-11-29",
  nodeId: "node_local",
  story,
  assistant: {
    storyId: story.id,
    targetInstanceId: "instance_local",
    cwdFolderId: "folder_assistant",
    revision: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  },
};

test("local assistant presentation separates loading, hidden, unavailable, and unsupported states", () => {
  assert.equal(localAssistantListState(undefined, true), "loading");
  assert.equal(localAssistantListState(undefined, false), "unavailable");
  assert.equal(localAssistantListState({ status: "available", snapshot }), "visible");
  assert.equal(localAssistantListState({
    status: "available",
    snapshot: { ...snapshot, assistant: { ...snapshot.assistant, hiddenAt: timestamp } },
  }), "hidden");
  assert.equal(localAssistantListState({ status: "unavailable", reason: "local-node-offline", nodeId: "node_local" }), "unavailable");
  assert.equal(localAssistantListState({ status: "unavailable", reason: "unsupported", nodeId: "node_local" }), "unsupported");
});

test("assistant Stories never participate in ordinary catalogs and workspace availability is authoritative", () => {
  const ordinary = { ...story, id: "story_ordinary" };
  assert.deepEqual(excludeAssistantStories([ordinary, story], new Set([story.id])), [ordinary]);
  const instance = { id: "instance_local", node: { id: "node_local" } } as never;
  assert.equal(assistantWorkspaceAvailability(snapshot, [instance], { node_local: [{ id: "folder_assistant", path: "/tmp/assistant" } as never] }), "available");
  assert.equal(assistantWorkspaceAvailability(snapshot, [], { node_local: [] }), "instance-missing");
  assert.equal(assistantWorkspaceAvailability(snapshot, [instance], { node_local: [] }), "folder-missing");
});

test("Story UI pins the local assistant with its icon and excludes it from ordinary Story controls", () => {
  const view = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryView.vue", import.meta.url), "utf8");
  const appStyles = fs.readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  assert.match(view, /const visibleLocalAssistantStory = computed\(\(\) => \([\s\S]*nodeIsVisible\(props\.nodeFilter, localAssistantStory\.value\.ownerNodeId\)/);
  assert.match(view, /const selectableStories = computed\(\(\) => visibleLocalAssistantStory\.value \? \[visibleLocalAssistantStory\.value, \.\.\.filteredStories\.value\] : filteredStories\.value\)/);
  assert.match(view, /const stories = computed\(\(\) => visibleLocalAssistantStory\.value \? \[visibleLocalAssistantStory\.value, \.\.\.ordinaryStories\.value\]/);
  assert.match(view, /v-if="isAssistantStory\(story\)" class="story-assistant-glyph"/);
  assert.match(view, /\.story-tree-assistant \.story-assistant-glyph \{ color:var\(--th-assistant-accent\); \}/);
  assert.doesNotMatch(view, /\.story-tree-assistant \.story-assistant-glyph \{ color:var\(--brand-accent\); \}/);
  assert.equal(appStyles.match(/--th-assistant-accent:/g)?.length, 1);
  assert.match(appStyles, /:root \{\n  --control-plane-titlebar-height: 56px;\n  --th-assistant-accent: #849bcf;/);
  assert.match(view, /<BookOpen v-else/);
  assert.match(view, /v-if="isAssistantStory\(selectedResource\.story\)" #new-session-portrait><ThAssistantPortrait/);
  assert.match(view, /:hide-new-session-title="isAssistantStory\(selectedResource\.story\)"/);
  assert.match(view, /<strong>\{\{ storyDisplayTitle\(story\) \}\}<\/strong>/);
  assert.match(view, /v-if="isAssistantStory\(selectedResource\.story\)"[\s\S]*?storyDisplayTitle\(selectedResource\.story\)/);
  assert.match(view, /localAssistantHidden[\s\S]*?showAssistant/);
  assert.match(view, /stories\.assistant\.showHidden/);
  assert.match(view, /isAssistantStory\(story\)[\s\S]*?sessionInstancesForStory\(story\)\.length > 0/);
  assert.doesNotMatch(view, /stories\.editor\.assistant(?:Workspace|TargetInstance|WorkingFolder)/);
  assert.doesNotMatch(view, /story-assistant-workspace-settings/);
  assert.doesNotMatch(view, /updateLocalAssistantWorkspace/);
  assert.doesNotMatch(view, /new assistant/i);
});

test("assistant display name is localized while its persisted Story title stays fixed", () => {
  const view = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryView.vue", import.meta.url), "utf8");
  assert.match(view, /import \{ ASSISTANT_STORY_TITLE, type AssistantStorySnapshot \}/);
  assert.match(view, /const storyDisplayTitle = \(story: Story\) => isAssistantStory\(story\) \? t\("stories\.assistant\.title"\) : story\.title/);
  assert.match(view, /:disabled="editing && isAssistantStory\(selectedResource\.story\)"/);
  assert.match(view, /title: isAssistantStory\(existing\) \? ASSISTANT_STORY_TITLE : draftTitle\.value\.trim\(\)/);
  assert.match(view, /if \(savingStoryTitle\.value \|\| isAssistantStory\(story\)\) return;/);
  assert.match(view, /if \(!story \|\| isAssistantStory\(story\) \|\| !editingStoryTitle\.value \|\| savingStoryTitle\.value\) return;/);
});

test("assistant list entry is gated by the TH Assistant UI feature flag", () => {
  const view = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryView.vue", import.meta.url), "utf8");
  assert.match(view, /const thAssistantEnabled = isFeatureEnabled\("thAssistant"\);/);
  assert.match(view, /const localAssistantStory = computed\(\(\) => thAssistantEnabled && localAssistantState\.value === "visible"/);
  assert.match(view, /const localAssistantHidden = computed\(\(\) => thAssistantEnabled && localAssistantState\.value === "hidden"\)/);
  assert.match(view, /const localAssistantPlaceholderVisible = computed\(\(\) => thAssistantEnabled &&/);
  assert.match(view, /thAssistantEnabled && localAssistantStory\.value && nodeIsVisible/);
});

test("assistant Story menu replaces archive and delete with hide", () => {
  const menu = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryTreeContextMenu.vue", import.meta.url), "utf8");
  assert.match(menu, /<ContextMenuItem v-if="assistant"[\s\S]*?\$emit\('hide'\)/);
  assert.match(menu, /<template v-else>[\s\S]*?toggle-archive[\s\S]*?\$emit\('delete'\)/);
});

test("assistant Actions, Automations, and existing Sessions stay inside the bound workspace", () => {
  const view = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryView.vue", import.meta.url), "utf8");
  assert.match(view, /const assistantBinding = computed\([\s\S]*?localAssistantSnapshot\.value\?\.assistant/);
  assert.match(view, /return isAssistantStory\(story\) \? \(assistantTargetInstance\.value \? \[assistantTargetInstance\.value\] : \[\]\)/);
  assert.match(view, /entries\.filter\(\(entry\) => entry\.instance\.id === binding\.targetInstanceId && entry\.session\.cwdFolderId === binding\.cwdFolderId\)/);
  assert.match(view, /actionDraftInitialPreset\.value = assistant \? \{ cwdFolderId: assistant\.cwdFolderId \}/);
  assert.match(view, /targetInstanceId: assistant\?\.targetInstanceId \|\| payload\.action\.targetInstanceId/);
  assert.match(view, /:workspace-locked="Boolean\(assistantBinding\)"/);

  const editor = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryActionEditorContent.vue", import.meta.url), "utf8");
  assert.match(editor, /:creation-workspace-locked="workspaceLocked"/);

  const sessionPanel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
  assert.match(sessionPanel, /newSessionWorkspace\.branches\.length && !creationWorkspaceLocked/);
  assert.match(sessionPanel, /showNewSessionWorkspaceTarget && !creationWorkspaceLocked/);
});
