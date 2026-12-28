import assert from "node:assert/strict";
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { commandTokenAt, parseAiSessionCommand } from "@task-handoff/control-plane-client";
import {
  aiSessionComposerLocalActions,
  matchingComposerCommands,
  parseComposerLocalCommand,
  resolveComposerBrowserUrl,
} from "../src/components/ai-session/composerCommandActions.ts";

const composer = fs.readFileSync(new URL("../src/components/ai-session/AiSessionComposer.vue", import.meta.url), "utf8");
const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
const board = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionBoardView.vue", import.meta.url), "utf8");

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
  assert.ok(matchingComposerCommands("", "codex", ["side", "browser"]).every((command) => !("argumentHintKey" in command)));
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

function commandMenu(text, trigger = "/", prefix = "") {
  const props = { modelValue: prefix + text, mentionContext: { provider: "codex" } };
  const events = [];
  const scope = {
    props, commandTokenAt, parseAiSessionCommand, parseComposerLocalCommand,
    commandOpen: { value: true }, commandTrigger: { value: trigger }, activeCommandIndex: { value: 0 },
    commandQuery: { value: text.slice(trigger.length).split(" ")[0] },
    localActions: { value: ["files"] }, automaticMention: {}, mentions: { open: { value: false } },
    editing: { value: false }, hasDraft: { value: true }, canRun: { value: true },
    userText: { get value() { return props.modelValue.slice(prefix.length); } },
    inputEl: { value: { replaceRange(start, end, inserted) {
      props.modelValue = props.modelValue.slice(0, start) + inserted + props.modelValue.slice(end);
    } } },
    emit: (...args) => events.push(args), retainFocusAfterAction() {},
  };
  scope.commandCandidates = { value: matchingComposerCommands(scope.commandQuery.value, "codex", scope.localActions.value) };
  const handlers = stripTypeScriptTypes(
    composer.slice(composer.indexOf("function submit()"), composer.indexOf("function acceptNextInputSuggestion"))
    + composer.slice(composer.indexOf("function selectComposerCommand"), composer.indexOf("function commandIcon")),
  );
  const { handleInputKeydown, selectComposerCommand } = new Function(...Object.keys(scope),
    `${handlers}\nreturn { handleInputKeydown, selectComposerCommand };`)(...Object.values(scope));
  return { props, events, select(key) {
    const event = new Event(key === "click" ? "click" : "keydown", { cancelable: true });
    if (key === "click") selectComposerCommand(scope.commandCandidates.value[0], event);
    else handleInputKeydown(Object.assign(event, { key }));
    assert.equal(event.defaultPrevented, true);
  } };
}

test("goal selection completes the draft and only a subsequent Enter submits the objective", () => {
  assert.match(composer, /@click="selectComposerCommand\(command, \$event\)"/);
  for (const [text, key] of [["/go", "Enter"], ["/goal", "Enter"], ["/go", "Tab"], ["/go", "click"]]) {
    const menu = commandMenu(text);
    menu.select(key);
    assert.equal(menu.props.modelValue, "/goal ");
    assert.deepEqual(menu.events, []);
    menu.props.modelValue += "finish the migration";
    menu.select("Enter");
    assert.deepEqual(menu.events, [["command", { command: "goal", argument: "finish the migration" }]]);
  }
});

test("goal completion preserves the trigger, automatic mention and existing argument", () => {
  const menu = commandMenu("!go pause", "!", "@repo ");
  menu.select("Enter");
  assert.equal(menu.props.modelValue, "@repo !goal pause");
  assert.deepEqual(menu.events, []);
});

test("rename, idle actions and local commands still execute immediately", () => {
  for (const name of ["rename", "review", "compact", "files"]) {
    const menu = commandMenu(`/${name}`);
    menu.select("Enter");
    assert.equal(menu.props.modelValue, "");
    assert.deepEqual(menu.events, [name === "files" ? ["localCommand", { action: name }] : ["command", { command: name }]]);
  }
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
  assert.match(composer, /parseComposerLocalCommand\(userText\.value, commandTrigger\.value, localActions\.value\)/);
  assert.match(composer, /emit\("localCommand", localCommand\)/);
  assert.match(composer, /const commandLauncherDisabled = computed\([\s\S]*providerCommandsEnabled\.value \|\| localActions\.value\.length/);
  assert.match(panel, /:local-actions="selectedSessionLocalActions"/);
  assert.match(panel, /@local-command="executeSelectedSessionLocalCommand"/);
  const localHandler = panel.slice(panel.indexOf("async function executeSelectedSessionLocalCommand"), panel.indexOf("function executeSelectedGoalCommand"));
  assert.doesNotMatch(localHandler, /executeAiSessionCommand/);
  assert.match(panel, /if \(input\.command === "rename" && !input\.argument\)[\s\S]*renameSessionTarget\.value = session/);
  assert.match(board, /if \(input\.command === "rename" && !input\.argument\)[\s\S]*renameSessionTarget\.value = card/);
});
