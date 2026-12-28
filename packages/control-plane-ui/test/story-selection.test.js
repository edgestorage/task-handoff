import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";
import { storySelectionKey } from "../src/apps/control-plane/story/storySelection.ts";
import { storySessionSelectionForAiSession } from "../src/apps/control-plane/story/storyResources.ts";

const storyView = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryView.vue", import.meta.url), "utf8");
const workbench = fs.readFileSync(new URL("../src/apps/control-plane/ControlPlaneWorkbench.vue", import.meta.url), "utf8");

function functionSource(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `missing ${signature}`);
  const bodyStart = source.indexOf("{", start);
  let depth = 0;
  for (let index = bodyStart; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(bodyStart, index + 1);
    }
  }
  assert.fail(`unterminated ${signature}`);
}

test("Story resource selections have stable identity keys", () => {
  assert.equal(storySelectionKey({ kind: "story", ownerNodeId: "node-1", storyId: "story-1" }), "story:node-1:story-1");
  assert.equal(storySelectionKey({ kind: "document", ownerNodeId: "node-1", storyId: "story-1", storyPath: "notes/today.md" }), "document:node-1:story-1:notes/today.md");
  assert.equal(storySelectionKey({ kind: "session", ownerNodeId: "node-1", storyId: "story-1", instanceId: "instance-1", sessionId: "session-1" }), "session:node-1:story-1:instance-1:session-1");
  assert.equal(storySelectionKey(undefined), "");
});

test("the workbench owns Story selection across StoryView remounts", () => {
  assert.match(workbench, /const storySelection = ref<StorySelection>\(\);/);
  assert.match(workbench, /<StoryView[\s\S]*?v-model:selection="storySelection"/);
  assert.match(storyView, /selection\?: StorySelection/);
  assert.match(storyView, /"update:selection": \[selection: StorySelection \| undefined\]/);
});

test("StoryView restores stable selections from current authoritative data", () => {
  assert.match(storyView, /function resolveSelection\(selection: StorySelection \| undefined\): Resource \| undefined/);
  assert.match(storyView, /const restored = resolveSelection\(props\.selection\);\s*if \(restored\) restoreStorySelection\(restored\);/);
  const restore = functionSource(storyView, "function restoreStorySelection(");
  assert.match(restore, /selectedResource\.value = resource;/);
  assert.match(restore, /if \(resource\.story\.archivedAt\) \{\s*archiveRevealed\.value = true;/);
  assert.doesNotMatch(restore, /archivePreference\.value =/);
  assert.match(storyView, /watch\(selectedResource, \(resource\) => \{[\s\S]*emit\("update:selection", selection\);/);
  assert.doesNotMatch(storyView, /emit\("update:selection", resource\)/);
});

test("node or instance outages keep the current selection instead of resetting it", () => {
  // 节点/实例离线只影响置灰与交互可用性，解析选择时不再因为它返回空资源。
  const resolve = functionSource(storyView, "function resolveSelection(");
  assert.doesNotMatch(resolve, /storyIsOnline|sessionIsOnline/);
  assert.match(resolve, /const story = selectableStories\.value\.find\(\(candidate\) => candidate\.id === selection\.storyId/);
  assert.match(resolve, /return entry \? \{ kind: "session", story, entry \} : \{ kind: "story", story \};/);
  const refresh = functionSource(storyView, "function refreshResource(");
  assert.doesNotMatch(refresh, /storyIsOnline/);
  assert.match(refresh, /if \(!story\) return undefined;/);
  // 解析不到目标时保留 workbench 里的选择，不回写空值。
  const publishSelection = functionSource(storyView, "watch(selectedResource, (resource) => {");
  assert.match(publishSelection, /if \(!selection\) return;/);
  assert.match(publishSelection, /emit\("update:selection", selection\);/);
  // 离线节点仍然置灰并阻止发起新选择。
  assert.match(storyView, /function selectStory\(story: Story\) \{ if \(storyIsOnline\(story\)\)/);
  assert.match(storyView, /function selectSession\(story: Story, entry: SessionEntry\) \{ if \(!sessionIsOnline\(story, entry\)\) return;/);
});

test("authoritative Story refreshes preserve an open new-session surface", () => {
  assert.match(storyView, /function refreshResource\(resource: Resource\): Resource \| undefined/);
  assert.match(storyView, /if \(resource\.kind === "new-session"\) return \{ kind: "new-session", story \};/);
  assert.match(storyView, /const refreshed = refreshResource\(resource\);/);
});

test("explicit Story session jumps center the active row while passive restores only ensure visibility", () => {
  const source = storyView.slice(storyView.indexOf("function restoreStorySelection("), storyView.indexOf("watch(() => storySelectionKey(props.selection)"));
  const script = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const blocks = [];
  const resource = { kind: "session", story: {} };
  const scope = {
    resolveSelection: () => resource, sessionIsOnline: () => true, setStoryExpanded() {}, selectedResource: {},
    nextTick: (callback) => callback(), resourceKey: (value) => value, storyScrollBehavior: () => "auto",
    storyScrollViewport: () => ({ querySelector(selector) {
      assert.equal(selector, ".story-session-tree-row.active");
      return { scrollIntoView: ({ block }) => blocks.push(block) };
    } }),
  };
  const { focusStorySession, restoreStorySelection } = new Function(...Object.keys(scope), `${script}\nreturn { focusStorySession, restoreStorySelection };`)(...Object.values(scope));
  restoreStorySelection(resource);
  focusStorySession({ kind: "session" });
  focusStorySession({ kind: "session" });
  assert.deepEqual(blocks, ["nearest", "center", "center"]);
});

test("notifications reveal the exact Story session, including repeat clicks, and fall back only for a valid source", async () => {
  const source = workbench.slice(workbench.indexOf("let sessionTargetRequest"), workbench.indexOf("function openMentionAppSession"));
  const script = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const sessions = [{ id: "linked", storyId: "current" }, { id: "plain" }];
  const selected = [];
  const instanceTargets = [];
  const errors = [];
  let available = true;
  let loading;
  const scope = {
    storySessionSelectionForAiSession, workbenchView: { value: "story" }, storyMode: { value: true },
    notificationAccess: { value: "user" }, settingsMode: { value: false }, board: { isLoading: { value: false } },
    controlPlaneAiSessions: { isLoading: { value: false } },
    boardInstancesWithAiSessions: { value: [{ id: "instance", nodeId: "node", aiSessions: { sessions } }] },
    storyCatalog: { nodeLoadState: () => loading ? "loading" : "ready", refetch: () => loading },
    nodeFilter: {}, nodeIsVisible: () => true, nextTick: async () => {}, storySelection: {},
    searchStoryView: { value: { focusStorySession(selection) { selected.push(selection); return available; } } },
    storyResourceSidebar: { showStory() {} }, closeStoryResourceOverlay() {}, closeFloatingLayers() {},
    openInstanceViewFor: async () => true, activeInstanceId: { value: "instance" }, selectSession() {},
    selectAiSession: (...args) => instanceTargets.push(args), showToast: (key) => errors.push(key), t: (key) => key, errorToast: {},
  };
  const navigate = new Function(...Object.keys(scope), `${script}\nreturn selectAiSessionTarget;`)(...Object.values(scope));
  const open = (sessionId, nodeId = "node") => navigate("instance", sessionId, nodeId);
  await open("linked");
  await open("linked");
  const target = { kind: "session", ownerNodeId: "node", storyId: "current", instanceId: "instance", sessionId: "linked" };
  assert.deepEqual(selected, [target, target]);
  assert.deepEqual(scope.storySelection.value, target);
  assert.deepEqual(instanceTargets, []);
  available = false;
  await open("linked");
  await open("plain");
  await open("linked", "other");
  await open("missing");
  assert.deepEqual(errors, Array(2).fill("sessions.composer.aiSessionUnavailable"));
  assert.deepEqual(instanceTargets, [["instance", "linked"], ["instance", "plain"]]);
  const pending = Promise.withResolvers();
  loading = pending.promise;
  const first = open("linked");
  await open("plain");
  pending.resolve();
  await first;
  assert.equal(selected.length, 3);
  assert.equal(instanceTargets.length, 3);
  assert.deepEqual(instanceTargets.at(-1), ["instance", "plain"]);
});
