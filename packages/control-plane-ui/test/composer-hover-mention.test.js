import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  COMPOSER_HOVER_MENTION_HOLD_MS,
  aiSessionHoverMentionCandidate,
  browserTargetHoverMentionCandidate,
  composerHoverMentionSupported,
  createComposerHoverMentionController,
  hoverMentionListEntries,
  searchAiSessionMentionCandidates,
  terminalHoverMentionCandidate,
} from "../src/components/ai-session/hoverMention.ts";
import { mentionMessageForBindings, replaceMentionToken } from "../src/components/ai-session/mentions.ts";

const composer = fs.readFileSync(new URL("../src/components/ai-session/AiSessionComposer.vue", import.meta.url), "utf8");
const composerMention = fs.readFileSync(new URL("../src/components/ai-session/AiSessionComposerMention.vue", import.meta.url), "utf8");
const resourceNavigation = fs.readFileSync(new URL("../src/components/ai-session/resourceMentionNavigation.ts", import.meta.url), "utf8");
const workbench = fs.readFileSync(new URL("../src/apps/control-plane/ControlPlaneWorkbench.vue", import.meta.url), "utf8");
const storyView = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryView.vue", import.meta.url), "utf8");
const resourceSidebar = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryResourceSidebar.vue", import.meta.url), "utf8");
const resourceTabStrip = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryResourceTabStrip.vue", import.meta.url), "utf8");
const instancePanel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
const floatingDock = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionFloatingDock.vue", import.meta.url), "utf8");
const sessionPreview = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/SessionPreview.vue", import.meta.url), "utf8");
const sessionPaneContent = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/SessionPaneContent.vue", import.meta.url), "utf8");
const embeddedBrowser = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/EmbeddedBrowserTab.vue", import.meta.url), "utf8");

const terminalCandidate = {
  kind: "terminal",
  name: "Build shell",
  description: "terminal-tty",
  path: "terminal://inst_0000000000001/app_0000000000001",
  status: "running",
  cwd: "/workspace",
};
const aiSessionCandidate = {
  kind: "ai-session",
  name: "Discuss release",
  path: "session://inst_0000000000001/ais_0000000000001",
  status: "idle",
  cwd: "/workspace",
};
const browserTargetCandidate = {
  kind: "browser-tab",
  name: "API docs",
  description: "main-page-pool · https://example.com/docs",
  path: "browser-tab://inst_0000000000001/browser_tab_0000000000001",
  targetId: "browser_tab_0000000000001",
  url: "https://example.com/docs",
  status: "ready",
  pageHost: "main-page-pool",
};

test("hover mention candidates use canonical AI Session and Terminal paths", () => {
  assert.deepEqual(aiSessionHoverMentionCandidate({
    instanceId: "inst_0000000000001",
    instanceName: "Test node",
    session: {
      id: "ais_0000000000001",
      cwd: "/workspace",
      title: "Discuss release",
      userPrompt: "",
      summary: "Release notes",
      phase: "idle",
      agent: "codex",
      status: "idle",
    },
  }), {
    kind: "ai-session",
    name: "Discuss release",
    description: "Test node · codex · idle",
    path: "session://inst_0000000000001/ais_0000000000001",
    status: "idle",
    cwd: "/workspace",
    summary: "Release notes",
  });

  assert.deepEqual(terminalHoverMentionCandidate({
    instanceId: "inst_0000000000001",
    sessionId: "app_0000000000001",
    appId: "terminal-tty",
    title: "Build shell",
    status: "running",
    source: { workspace: { cwd: "/workspace" } },
  }), terminalCandidate);
  assert.equal(terminalHoverMentionCandidate({
    instanceId: "inst_0000000000001",
    sessionId: "app_0000000000001",
    appId: "terminal-tty",
    status: "stopped",
    source: { workspace: { cwd: "/workspace" } },
  }), undefined);
  assert.deepEqual(browserTargetHoverMentionCandidate({
    instanceId: "inst_0000000000001",
    targetId: "browser_tab_0000000000001",
    title: "API docs",
    url: "https://example.com/docs",
    pageHost: "main-page-pool",
  }), browserTargetCandidate);
});

test("creation lists recent sessions across instances and searches beyond the recent list", () => {
  const localId = "inst_0000000000001";
  const remoteId = "inst_0000000000002";
  const sessions = Array.from({ length: 6 }, (_, index) => ({
    id: `ses_search_${index}`,
    cwd: "/workspace",
    title: `Release ${index}`,
    summary: index === 0 ? "Earlier planning" : "",
    agent: "codex",
    status: "idle",
    updatedAt: `2026-12-07T00:0${index}:00Z`,
  }));
  const instances = [
    { id: localId, name: "Local", aiSessions: { sessions: sessions.slice(1) } },
    { id: remoteId, name: "Remote", aiSessions: { sessions: [sessions[0], {
      ...sessions[5], id: "ses_side_chat", lineage: { kind: "side-chat" },
    }] } },
  ];
  assert.deepEqual(searchAiSessionMentionCandidates(instances, localId, "").map(({ name }) => name), [
    "Release 5", "Release 4", "Release 3", "Release 2", "Release 1",
  ]);
  const [candidate] = searchAiSessionMentionCandidates(instances, localId, "planning");
  assert.equal(candidate.path, `session://${remoteId}/ses_search_0`);
  const draft = replaceMentionToken({ value: "@planning", cursor: 9, trigger: "@", candidate, bindings: [] });
  assert.deepEqual(mentionMessageForBindings(draft.value, draft.bindings).references, [{
    kind: "ai-session", name: "Release 0", path: candidate.path,
  }]);
});

test("hover mention controller holds the previous candidate while switching and after leave", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = createComposerHoverMentionController();
  controller.schedule("session", aiSessionCandidate);
  assert.equal(controller.candidate.value, undefined);

  t.mock.timers.tick(COMPOSER_HOVER_MENTION_HOLD_MS - 1);
  assert.equal(controller.candidate.value, undefined);
  t.mock.timers.tick(1);
  assert.deepEqual(controller.candidate.value, aiSessionCandidate);
  assert.deepEqual(controller.recentCandidate.value, aiSessionCandidate);

  controller.schedule("terminal", terminalCandidate);
  assert.deepEqual(controller.candidate.value, aiSessionCandidate);
  t.mock.timers.tick(COMPOSER_HOVER_MENTION_HOLD_MS - 1);
  assert.deepEqual(controller.candidate.value, aiSessionCandidate);
  t.mock.timers.tick(1);
  assert.deepEqual(controller.candidate.value, terminalCandidate);
  assert.deepEqual(controller.recentCandidate.value, terminalCandidate);

  controller.cancel("session");
  assert.deepEqual(controller.candidate.value, terminalCandidate);
  const updatedTerminal = { ...terminalCandidate, name: "Updated shell" };
  controller.schedule("terminal", updatedTerminal);
  assert.deepEqual(controller.candidate.value, updatedTerminal);
  assert.deepEqual(controller.recentCandidate.value, updatedTerminal);

  controller.cancel("terminal");
  assert.deepEqual(controller.candidate.value, updatedTerminal);
  t.mock.timers.tick(COMPOSER_HOVER_MENTION_HOLD_MS - 1);
  assert.deepEqual(controller.candidate.value, updatedTerminal);
  t.mock.timers.tick(1);
  assert.equal(controller.candidate.value, undefined);
  assert.deepEqual(controller.recentCandidate.value, updatedTerminal);
  controller.clear();
  assert.equal(controller.recentCandidate.value, undefined);
  controller.dispose();
});

test("hover mention cancellation clears a pending reveal", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = createComposerHoverMentionController();
  controller.schedule("session", aiSessionCandidate);
  controller.cancel("session");
  t.mock.timers.tick(COMPOSER_HOVER_MENTION_HOLD_MS);
  assert.equal(controller.candidate.value, undefined);
  controller.dispose();
});

test("hover mention switching during the leave hold keeps the previous candidate until the new one settles", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = createComposerHoverMentionController();
  controller.schedule("session", aiSessionCandidate);
  t.mock.timers.tick(COMPOSER_HOVER_MENTION_HOLD_MS);
  assert.deepEqual(controller.candidate.value, aiSessionCandidate);

  controller.cancel("session");
  t.mock.timers.tick(100);
  assert.deepEqual(controller.candidate.value, aiSessionCandidate);

  controller.schedule("terminal", terminalCandidate);
  assert.deepEqual(controller.candidate.value, aiSessionCandidate);
  t.mock.timers.tick(COMPOSER_HOVER_MENTION_HOLD_MS - 1);
  assert.deepEqual(controller.candidate.value, aiSessionCandidate);
  t.mock.timers.tick(1);
  assert.deepEqual(controller.candidate.value, terminalCandidate);
  controller.dispose();
});

test("the most recently hovered candidate is an independent leading mention entry", () => {
  const plugin = { kind: "plugin", name: "Review", path: "plugin://review" };
  const firstTerminal = { ...terminalCandidate, name: "First shell", path: "terminal://inst_0000000000001/app_0000000000001" };
  const secondTerminal = { ...terminalCandidate, name: "Second shell", path: "terminal://inst_0000000000001/app_0000000000002" };
  const candidates = [plugin, firstTerminal, secondTerminal, browserTargetCandidate];

  const entries = hoverMentionListEntries(candidates, secondTerminal);
  assert.equal(entries.length, candidates.length + 1);
  assert.equal(entries[0].hovered, true);
  assert.equal(entries[0].candidate, secondTerminal);
  assert.deepEqual(entries.slice(1).map((entry) => entry.candidate), candidates);
  assert.equal(entries.filter((entry) => entry.candidate === secondTerminal).length, 2);

  const externalHover = { ...terminalCandidate, name: "External shell", path: "terminal://inst_0000000000001/app_external" };
  const externalEntries = hoverMentionListEntries([plugin, firstTerminal], externalHover);
  assert.equal(externalEntries[0].candidate, externalHover);
  assert.deepEqual(externalEntries.slice(1).map((entry) => entry.candidate), [plugin, firstTerminal]);

  assert.deepEqual(hoverMentionListEntries(candidates, undefined).map((entry) => entry.candidate), candidates);
});

test("composer renders the hovered mention as a separate leading item without changing groups", () => {
  assert.match(composer, /const mentionListEntries = computed\(\(\) => hoverMentionListEntries\(/);
  assert.match(composer, /mentions\.candidates\.value,\s*recentHoverMentionCandidate\.value,/);
  assert.doesNotMatch(composer, /listedRecentHoverMentionCandidate/);
  assert.match(composer, /<button\s+v-if="hoverMentionEntry"[\s\S]*class="ai-session-mention-popover__item ai-session-mention-popover__item--hover"[\s\S]*@click="selectMention\(hoverMentionEntry\.candidate/);
  assert.match(composer, /candidates: mentions\.candidates\.value\.filter\(\(candidate\) => candidate\.kind === group\.kind\)/);
});

test("hover mention eligibility rejects unsupported and out-of-scope resources", () => {
  const context = {
    kind: "session",
    instanceId: "inst_0000000000001",
    sessionId: "ais_current",
    provider: "codex",
    cwd: "/workspace",
    mentions: {
      files: false,
      directories: false,
      skills: false,
      plugins: false,
      apps: false,
      terminal: true,
      aiSessions: true,
      browserTabs: true,
      references: { files: false, directories: false, terminal: true, aiSessions: true, browserTabs: true },
    },
  };
  assert.equal(composerHoverMentionSupported(aiSessionCandidate, context), true);
  assert.equal(composerHoverMentionSupported({
    ...aiSessionCandidate,
    path: "session://inst_0000000000001/ais_current",
  }, context), false);
  assert.equal(composerHoverMentionSupported(terminalCandidate, context), true);
  assert.equal(composerHoverMentionSupported({
    ...terminalCandidate,
    path: "terminal://inst_0000000000002/app_0000000000001",
  }, context), false);
  assert.equal(composerHoverMentionSupported(browserTargetCandidate, context), true);
  assert.equal(composerHoverMentionSupported({
    ...browserTargetCandidate,
    path: "browser-tab://inst_0000000000002/browser_tab_0000000000001",
  }, context), false);
  assert.equal(composerHoverMentionSupported(aiSessionCandidate, {
    ...context,
    mentions: { ...context.mentions, references: { ...context.mentions.references, aiSessions: false } },
  }), false);
});

test("composer exposes focused hover mentions with a Tab insertion shortcut", () => {
  assert.match(composer, /const inputFocused = ref\(false\);/);
  assert.match(composer, /const hoverMentionVisible = computed\(\(\) => Boolean\([\s\S]*inputFocused\.value[\s\S]*hoverMentionCandidate\.value[\s\S]*!props\.busy[\s\S]*composerHoverMentionSupported/);
  assert.match(composer, /&& hoverMentionVisible\.value[\s\S]*acceptHoverMention\(\);/);
  assert.match(composer, /function acceptHoverMention\(\)[\s\S]*insertMentionCandidate\([\s\S]*inputEl\.value\?\.replaceRange\(draft\.cursor, draft\.cursor, result\.inserted/);
  assert.match(composer, /class="ai-session-composer__suggestion-badge ai-session-composer__mention-hint"[\s\S]*hoverMentionCandidate!\.name[\s\S]*t\('sessions\.composer\.suggestionKey'\)/);
  assert.match(composer, /@focusin="inputFocused = true"[\s\S]*@focusout="inputFocused = false"/);
});

test("composer mention tooltips reuse authoritative tab navigation", () => {
  assert.match(resourceNavigation, /export const composerMentionNavigationKey: InjectionKey<ComputedRef<ComposerMentionNavigation \| undefined>>/);
  assert.match(composer, /mentionReferenceAction\?: \(reference: AiSessionReference\) => AiSessionMentionReferenceAction \| undefined;/);
  assert.match(composer, /provide\(composerMentionNavigationKey, mentionNavigation\);/);
  assert.match(composer, /openPath: props\.mentionOpenPath[\s\S]*path\.split\("\/"\)\.map\(encodeURIComponent\)\.join\("\/"\)/);
  assert.match(composerMention, /inject\(composerMentionNavigationKey, undefined\)/);
  assert.match(composerMention, /:open-path="openPath" :reference-action="referenceAction"/);
  assert.match(instancePanel, /:mention-reference-action="resourceMentionReferenceAction"/);
  assert.match(instancePanel, /:mention-open-path="\(path\) => openMarkdownFile\(selectedSession, path\)"/);
  assert.match(instancePanel, /:mention-open-path="\(path\) => openMarkdownFile\(historyDetail\.item, path\)"/);
  assert.match(floatingDock, /:mention-reference-action="resourceMentionReferenceAction"/);
  assert.match(floatingDock, /:mention-open-path="\(path\) => emit\('openFile', path\)"/);
});

test("new-session mention navigation opens the target instead of staying on the creation form", () => {
  const storyCreator = storyView.match(/<AiSessionPanel v-if="newSessionInstance"[^\n]*@session-created="finishStorySessionCreation">/)?.[0];
  assert.match(storyCreator, /@select-ai-session="\(instanceId, sessionId\) => emit\('select-ai-session', instanceId, sessionId\)"/);
  assert.match(instancePanel, /if \(!props\.creationOnly\) emit\("selectAiSession", props\.instance\.id, result\.aiSessionId\);/);
  assert.match(instancePanel, /open: \(\) => selectSession\(target\.sessionId, target\.instanceId\)/);
  assert.match(instancePanel, /function selectSession\(sessionId: string, instanceId = props\.instance\.id\) \{\s*newSessionOpen\.value = false;[\s\S]*?emit\("selectAiSession", instanceId, sessionId\);/);
  assert.match(workbench, /provide\(aiSessionMentionInstancesKey, boardInstancesWithAiSessions\);/);
  assert.match(workbench, /async function selectAiSessionTarget[\s\S]*?storySelection\.value = selection;[\s\S]*?await openInstanceViewFor\(instanceId\);[\s\S]*?selectSession\("ai-sessions"\);/);
});
test("the hover mention badge overlays the editor without reserving input space", () => {
  assert.match(composer, /\.ai-session-composer__input-anchor \{\s*position: relative;[\s\S]*?\}/);
  assert.match(composer, /const inputHintReservesInputSpace = computed\(\(\) => \(\s*inputHintBadgeMode\.value === "suggestion" \|\| inputHintBadgeMode\.value === "suggestion-error"\s*\)\);/);
  assert.match(composer, /const suggestionInputStyle = computed\(\(\) => inputHintBadgeActive\.value && inputHintReservesInputSpace\.value\s*\? \{ "--ai-composer-input-padding-right":/);
});

test("the hover hint badge keeps Tab fixed while only the mention name width animates", () => {
  assert.match(composer, /const inputHintBadgeLayoutKey = computed\(\(\) => \[[\s\S]*inputHintBadgeMode\.value[\s\S]*hoverMentionCandidate\.value\?\.name/);
  assert.match(composer, /watch\(inputHintBadgeLayoutKey, async \(\) => \{[\s\S]*hoverMentionNameEl\.value[\s\S]*await nextTick\(\)[\s\S]*animateHoverMentionNameWidth/);
  assert.match(composer, /const el = hoverMentionNameEl\.value;[\s\S]*el\.animate\(\s*\[\{ width: `\$\{from\}px` \}, \{ width: `\$\{to\}px` \}\],\s*\{ duration: INPUT_HINT_BADGE_WIDTH_ANIMATION_MS, easing: "ease" \}/);
  assert.match(composer, /<span ref="hoverMentionNameEl" class="ai-session-composer__mention-hint-name">/);
  assert.match(composer, /\.ai-session-composer__mention-hint-name \{\s*flex: 0 0 auto;[\s\S]*?overflow: hidden;[\s\S]*?white-space: nowrap;/);
});

test("resource surfaces publish hover mention intents through one workbench controller", () => {
  assert.match(workbench, /provideComposerHoverMentionController\(\)/);
  assert.match(storyView, /const composerHoverMentions = useComposerHoverMentionController\(\)/);
  assert.match(storyView, /@pointerenter="scheduleSessionHoverMention\(entry\)"[\s\S]*@pointerleave="cancelSessionHoverMention\(entry\)"/);
  assert.match(storyView, /aiSessionHoverMentionCandidate\([\s\S]*session: entry\.session/);
  assert.match(resourceSidebar, /terminalHoverMentionCandidate\([\s\S]*instanceId: resource\.instanceId/);
  assert.match(resourceSidebar, /\.\.\.\(mentionCandidate \? \{ mentionCandidate \} : \{\}\)/);
  assert.match(resourceTabStrip, /@mouseenter="enterTab\(\$event, item\)"[\s\S]*@mouseleave="leaveTab\(item\)"/);
  assert.match(resourceTabStrip, /hoverMentions\?\.schedule\(tabMentionKey\(item\), item\.mentionCandidate\)/);
  assert.match(resourceTabStrip, /hoverMentions\?\.cancel\(tabMentionKey\(item\)\)/);
  assert.match(instancePanel, /@pointerenter="scheduleSessionHoverMention\(session\)"[\s\S]*@pointerleave="cancelSessionHoverMention\(session\)"/);
  assert.match(sessionPreview, /@mouseenter="enterSessionTab\(\$event, session\)"[\s\S]*@mouseleave="leaveSessionTab\(session\)"/);
  assert.doesNotMatch(sessionPreview, /terminalHoverMentionCandidate/);
  assert.match(sessionPaneContent, /@mouseenter="enterTerminalMentionZone"[\s\S]*@mouseleave="leaveTerminalMentionZone"/);
  assert.match(sessionPaneContent, /terminalHoverMentionCandidate\(\{[\s\S]*instanceId: props\.instance\.id/);
  assert.match(sessionPaneContent, /hoverMentions\?\.schedule\(activeTerminalMentionKey, candidate\)/);
  assert.match(embeddedBrowser, /@mouseenter="enterBrowserMentionZone"[\s\S]*@mouseleave="leaveBrowserMentionZone"/);
  assert.match(embeddedBrowser, /browserTargetHoverMentionCandidate\(\{[\s\S]*instanceId: props\.instanceId,[\s\S]*targetId: currentBrowserTargetId\.value/);
  assert.match(embeddedBrowser, /const key = browserMentionKey\(\);[\s\S]*activeBrowserMentionKey = key;[\s\S]*hoverMentions\?\.schedule\(activeBrowserMentionKey, candidate\)/);
  assert.match(embeddedBrowser, /watch\(\s*\(\) => \[currentBrowserTargetId\.value, currentPageHost\.value, currentPageTitle\.value, address\.value\],\s*syncBrowserMention/);
  assert.match(embeddedBrowser, /browserRoot\.value\?\.matches\(":hover"\)/);
  assert.match(embeddedBrowser, /currentBrowserTargetId\.value = result\.tab\.tabRef/);
  assert.match(embeddedBrowser, /currentPageHost\.value = result\.tab\.pageHost/);
});
