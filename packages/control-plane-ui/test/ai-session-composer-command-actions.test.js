import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  aiSessionComposerLocalActions,
  matchingComposerCommands,
  parseComposerLocalCommand,
  replaceComposerCommandToken,
  resolveComposerBrowserUrl,
} from "../src/components/ai-session/composerCommandActions.ts";

const composer = fs.readFileSync(new URL("../src/components/ai-session/AiSessionComposer.vue", import.meta.url), "utf8");
const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");

test("local composer actions merge with provider commands and keep the btw alias hidden", () => {
  assert.deepEqual(
    matchingComposerCommands("", undefined, ["side", "browser", "files"]).map((command) => command.name),
    ["side", "browser", "files"],
  );
  assert.deepEqual(
    matchingComposerCommands("", "codex", ["files"]).map((command) => command.name),
    ["files", "review", "rename", "goal", "compact"],
  );
  assert.deepEqual(matchingComposerCommands("btw", undefined, ["side"]), []);
  assert.deepEqual(parseComposerLocalCommand("/btw explain this", "/", ["side"]), { action: "side", argument: "explain this" });
  assert.deepEqual(parseComposerLocalCommand("/side", "/", ["side"]), { action: "side" });
});

test("local command parsing only accepts available actions and leaves unknown slashes to the provider", () => {
  assert.deepEqual(parseComposerLocalCommand("/browser https://example.com/docs", "/", ["browser"]), {
    action: "browser",
    argument: "https://example.com/docs",
  });
  assert.equal(parseComposerLocalCommand("/side", "/", []), undefined);
  assert.equal(parseComposerLocalCommand("/unknown", "/", ["side", "browser"]), undefined);
  assert.equal(parseComposerLocalCommand("open /diff", "/", ["diff"]), undefined);
});

test("composer command replacement supports local actions without changing provider behavior", () => {
  assert.deepEqual(replaceComposerCommandToken("/bro", 4, "/", { name: "browser", argumentHintKey: "url" }), {
    value: "/browser ",
    cursor: 9,
  });
  assert.deepEqual(replaceComposerCommandToken("/diff", 5, "/", { name: "diff" }), {
    value: "/diff",
    cursor: 5,
  });
});

test("browser command accepts only http and https URLs", () => {
  assert.deepEqual(resolveComposerBrowserUrl(undefined), { ok: true });
  assert.deepEqual(resolveComposerBrowserUrl("  "), { ok: true });
  assert.deepEqual(resolveComposerBrowserUrl("https://example.com/a"), { ok: true, url: "https://example.com/a" });
  assert.deepEqual(resolveComposerBrowserUrl("http://localhost:3000"), { ok: true, url: "http://localhost:3000/" });
  assert.deepEqual(resolveComposerBrowserUrl("file:///tmp/index.html"), { ok: false });
  assert.deepEqual(resolveComposerBrowserUrl("example.com"), { ok: false });
});

test("local action availability follows session capabilities and Story context", () => {
  const rootSession = {
    cwd: "/workspace",
    actions: { fork: true, sideChat: { ephemeral: true } },
  };
  assert.deepEqual(aiSessionComposerLocalActions({
    session: rootSession,
    sideChatContext: true,
    browserAvailable: true,
    terminalAvailable: true,
  }), ["side", "browser", "files", "diff", "resume", "terminal", "fork", "new"]);
  assert.deepEqual(aiSessionComposerLocalActions({
    session: { ...rootSession, lineage: { kind: "side-chat" } },
    sideChatContext: true,
    browserAvailable: true,
    terminalAvailable: true,
  }), ["browser", "files", "diff", "resume", "terminal", "fork", "new"]);
  assert.equal(aiSessionComposerLocalActions({
    session: { ...rootSession, actions: { sideChat: { ephemeral: false } } },
    sideChatContext: true,
  }).includes("side"), false);
  assert.equal(aiSessionComposerLocalActions({ session: rootSession }).includes("side"), false);
  assert.equal(aiSessionComposerLocalActions({ session: { ...rootSession, cwd: "" }, terminalAvailable: true }).includes("terminal"), false);
  assert.equal(aiSessionComposerLocalActions({ session: { ...rootSession, actions: {} }, browserAvailable: true }).includes("browser"), true);
  assert.equal(aiSessionComposerLocalActions({ session: { ...rootSession, actions: {} } }).includes("fork"), false);
});

test("the composer and session panel wire local actions separately from provider commands", () => {
  assert.match(composer, /parseComposerLocalCommand\(props\.modelValue, commandTrigger\.value, localActions\.value\)/);
  assert.match(composer, /emit\("localCommand", localCommand\)/);
  assert.match(composer, /const commandLauncherDisabled = computed\([\s\S]*providerCommandsEnabled\.value \|\| localActions\.value\.length/);
  assert.match(panel, /:local-actions="selectedSessionLocalActions"/);
  assert.match(panel, /@local-command="executeSelectedSessionLocalCommand"/);
  const localHandler = panel.slice(panel.indexOf("async function executeSelectedSessionLocalCommand"), panel.indexOf("function executeSelectedGoalCommand"));
  assert.doesNotMatch(localHandler, /executeAiSessionCommand/);
});
