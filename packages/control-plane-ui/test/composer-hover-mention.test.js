import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  aiSessionHoverMentionCandidate,
  browserTargetHoverMentionCandidate,
  composerHoverMentionSupported,
  createComposerHoverMentionController,
  terminalHoverMentionCandidate,
} from "../src/components/ai-session/hoverMention.ts";

const composer = fs.readFileSync(new URL("../src/components/ai-session/AiSessionComposer.vue", import.meta.url), "utf8");
const workbench = fs.readFileSync(new URL("../src/apps/control-plane/ControlPlaneWorkbench.vue", import.meta.url), "utf8");
const storyView = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryView.vue", import.meta.url), "utf8");
const resourceSidebar = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryResourceSidebar.vue", import.meta.url), "utf8");
const resourceTabStrip = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryResourceTabStrip.vue", import.meta.url), "utf8");
const instancePanel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
const sessionPreview = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/SessionPreview.vue", import.meta.url), "utf8");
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

test("hover mention controller waits, replaces active intent, and ignores unrelated cancels", async () => {
  const controller = createComposerHoverMentionController(20);
  controller.schedule("session", aiSessionCandidate);
  await delay(8);
  assert.equal(controller.candidate.value, undefined);
  await delay(20);
  assert.deepEqual(controller.candidate.value, aiSessionCandidate);

  controller.schedule("terminal", terminalCandidate);
  assert.equal(controller.candidate.value, undefined);
  controller.cancel("session");
  await delay(24);
  assert.deepEqual(controller.candidate.value, terminalCandidate);
  controller.cancel("terminal");
  assert.equal(controller.candidate.value, undefined);
  controller.dispose();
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
  assert.match(sessionPreview, /terminalHoverMentionCandidate\([\s\S]*instanceId: props\.instance\.id/);
  assert.match(embeddedBrowser, /@mouseenter="enterBrowserMentionZone"[\s\S]*@mouseleave="leaveBrowserMentionZone"/);
  assert.match(embeddedBrowser, /browserTargetHoverMentionCandidate\(\{[\s\S]*instanceId: props\.instanceId,[\s\S]*targetId: currentBrowserTargetId\.value/);
  assert.match(embeddedBrowser, /hoverMentions\?\.schedule\(browserMentionKey\(\), candidate\)/);
  assert.match(embeddedBrowser, /currentBrowserTargetId\.value = result\.tab\.tabRef/);
  assert.match(embeddedBrowser, /currentPageHost\.value = result\.tab\.pageHost/);
});

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
