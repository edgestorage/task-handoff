import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  commandTokenAt,
  matchingCommands,
  parseAiSessionCommand,
  replaceCommandToken,
} from "@task-handoff/control-plane-client";

const composer = fs.readFileSync(new URL("../src/components/ai-session/AiSessionComposer.vue", import.meta.url), "utf8");
const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
const board = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionBoardView.vue", import.meta.url), "utf8");
const settings = fs.readFileSync(new URL("../src/apps/control-plane/settings/SettingsModal.vue", import.meta.url), "utf8");
const appearance = fs.readFileSync(new URL("../src/apps/control-plane/settings/AppearanceSettingsSection.vue", import.meta.url), "utf8");
const mentionLoader = fs.readFileSync(new URL("../src/components/ai-session/useAiSessionMentions.ts", import.meta.url), "utf8");

test("command menu only opens at the beginning of the composer", () => {
  assert.deepEqual(commandTokenAt("/re", 3, "/"), { start: 0, end: 3, query: "re" });
  assert.equal(commandTokenAt("open /re", 8, "/"), undefined);
  assert.equal(commandTokenAt("/rename task", 12, "/"), undefined);
  assert.deepEqual(matchingCommands("re").map((item) => item.name), ["review", "rename"]);
});

test("command selection and parsing honor a custom trigger", () => {
  const command = matchingCommands("ren")[0];
  const replaced = replaceCommandToken("!ren", 4, "!", command);
  assert.deepEqual(replaced, { value: "!rename ", cursor: 8 });
  assert.deepEqual(parseAiSessionCommand("!rename New thread", "!", "codex"), { command: "rename", argument: "New thread" });
  assert.deepEqual(parseAiSessionCommand("!goal", "!", "codex"), { command: "goal" });
  assert.equal(parseAiSessionCommand("Use !goal here", "!", "codex"), undefined);
});

test("command parsing is disabled for non-Codex sessions", () => {
  assert.equal(parseAiSessionCommand("/review", "/", "claude"), undefined);
  assert.equal(parseAiSessionCommand("/goal keep this as a normal message", "/", undefined), undefined);
});

test("the composer plus button opens the same command menu as the command trigger", () => {
  assert.match(composer, /function openCommandMenu\(\)[\s\S]*replaceRange\(props\.modelValue\.length, props\.modelValue\.length, trigger\)[\s\S]*commandOpen\.value = true/);
  assert.match(composer, /parseAiSessionCommand\(userText\.value, commandTrigger\.value/);
  assert.match(composer, /:aria-label="t\('sessions\.composer\.openCommands'\)"[\s\S]*@click="openCommandMenu"/);
  assert.doesNotMatch(composer, /add-context/);
});

test("the shared composer menu keeps all corners rounded independently of the input shell", () => {
  assert.match(composer, /<PopoverContent\s+class="ai-session-mention-popover"\s+data-ai-session-composer-overlay\b/);
  assert.match(composer, /\.ai-session-mention-popover\[data-ai-session-composer-overlay\]\)\s*\{[^}]*border-radius: 20px;/);
  assert.doesNotMatch(composer, /getComputedStyle\(composerEl\.value\)\.borderRadius/);
});

test("command and mention candidates use the shared themed scroll area", () => {
  assert.match(composer, /<ScrollArea[\s\S]*?class="ai-session-mention-popover__list"[\s\S]*?:style="\{ '--ai-session-mention-list-height': `\$\{overlayListHeight\}px` \}"/);
  assert.match(composer, /const overlayListHeight = computed\([\s\S]*group\.candidates\.length \* 36/);
  assert.match(composer, /\.ai-session-mention-popover__list\) \{[^}]*height: min\(var\(--ai-session-mention-list-height\)[^}]*--reka-popover-content-available-height/s);
  assert.doesNotMatch(composer, /\.ai-session-mention-popover__list\) \{[^}]*overflow-y: auto/s);
});

test("composer arrow keys are only consumed by a menu with selectable items", () => {
  assert.doesNotMatch(composer, /@keydown\.(?:up|down)(?:\.[^=\s]+)*=/);
  assert.match(composer, /if \(event\.key === "ArrowDown" \|\| event\.key === "ArrowUp"\) \{[\s\S]*const moved = moveActiveMention[\s\S]*if \(moved\) \{[\s\S]*event\.preventDefault\(\);[\s\S]*event\.stopPropagation\(\);/);
  assert.match(composer, /if \(commandOpen\.value\) \{[\s\S]*const length = commandCandidates\.value\.length;[\s\S]*if \(!length\) return false;/);
  assert.match(composer, /if \(!mentions\.open\.value\) return false;[\s\S]*const entries = mentionListEntries\.value;[\s\S]*const length = entries\.length;[\s\S]*if \(!length\) return false;/);
});

test("idle-only commands are visibly disabled while the session is busy", () => {
  assert.match(composer, /:disabled="sessionBusy && command\.kind === 'provider' && command\.requiresIdle"/);
  assert.match(composer, /:global\(\.ai-session-mention-popover__item:disabled\) \{[\s\S]*?cursor: not-allowed;[\s\S]*?opacity: 0\.45;/);
});

test("typing preserves the active mention and reloads candidate data silently", () => {
  assert.match(composer, /const activeMentionKey = ref\(""\);/);
  assert.match(composer, /const mentionListEntries = computed\(\(\) => hoverMentionListEntries\(/);
  assert.match(composer, /const activeMentionIndex = computed\(\(\) => \{[\s\S]*mentionListEntries\.value\.findIndex\(\(entry\) => entry\.key === activeMentionKey\.value\)/);
  assert.match(composer, /if \(!mentions\.open\.value\) activeMentionKey\.value = "";/);
  assert.match(mentionLoader, /if \(!current \|\| \(current\.kind === "session" && !current\.cwd\) \|\| \(!current\.miniApps && !hasAiSessionMentions\(current\.mentions\)\)\) \{/);
  assert.doesNotMatch(mentionLoader, /current\.provider !== "codex"/);
  const scheduleStart = mentionLoader.indexOf("function scheduleFileSearch");
  const scheduleEnd = mentionLoader.indexOf("function close", scheduleStart);
  assert.ok(scheduleStart >= 0 && scheduleEnd > scheduleStart);
  assert.doesNotMatch(mentionLoader.slice(scheduleStart, scheduleEnd), /fileCandidates\.value = \[\]/);
  assert.match(mentionLoader, /const reusingCatalog = catalogSignature === signature && Boolean\(catalog\.value\);/);
  assert.match(mentionLoader, /if \(filesEnabled\) \{\s*scheduleFileSearch\(requestRevision, signature, nextQuery\);/);
});

test("mentions are enabled only by the provider capability document", () => {
  assert.match(mentionLoader, /supportsAiSessionComposerMentionKind\(current\.mentions, kind\)/);
  assert.match(mentionLoader, /const catalogEnabled = Boolean\(sessionContext[\s\S]*sessionContext\.mentions\.skills \|\| sessionContext\.mentions\.plugins \|\| sessionContext\.mentions\.apps\)\);/);
  assert.match(mentionLoader, /const filesEnabled = current\.mentions\.files \|\| current\.mentions\.directories;/);
  assert.match(panel, /return aiSessionSessionMentionContext\(\{[\s\S]*capabilities: props\.instance\.capabilities/);
  assert.match(board, /return aiSessionSessionMentionContext\(\{[\s\S]*capabilities: card\.instance\.capabilities/);
  assert.match(mentionLoader, /const workspaceFiles = Boolean\(input\.cwd\) && supportsAiSessionCreationMentions\(input\.capabilities\);/);
  assert.match(mentionLoader, /searchAiSessionCreationMentionFiles\(current\.instanceId/);
  assert.match(panel, /const newSessionMentionContext = computed\(\(\) => \{[\s\S]*aiSessionCreationMentionContext\(\{[\s\S]*capabilities: props\.instance\.capabilities/);
  assert.match(panel, /:mention-context="newSessionMentionContext"/);
  assert.match(panel, /if \(newSessionCreateNewWorktree\.value \|\| newSessionManagedWorktreeBranch\.value\) return undefined;/);
  assert.doesNotMatch(mentionLoader, /provider\s*===?\s*["']codex["']/);
  assert.doesNotMatch(mentionLoader, /provider\s*!==?\s*["']codex["']/);
});

test("structured mention groups are capability-driven and creation uses the session projection", () => {
  assert.match(composer, /\{ kind: "terminal", labelKey: "sessions\.composer\.terminal" \}/);
  assert.match(composer, /\{ kind: "ai-session", labelKey: "sessions\.composer\.aiSessions" \}/);
  assert.match(composer, /candidates: mentions\.candidates\.value\.filter\(\(candidate\) => candidate\.kind === group\.kind\)/);
  assert.match(mentionLoader, /mergeMentionCandidates<ComposerMentionCandidate>\([\s\S]*supportsAiSessionComposerMentionKind/);
  assert.match(mentionLoader, /serverFilteredSourceIndexes: \[2, 3, 4\]/);
  assert.match(mentionLoader, /skills: false,[\s\S]*plugins: false,[\s\S]*apps: false,/);
  assert.match(mentionLoader, /searchAiSessionMentionCandidates\(current\.instances, current\.instanceId, query\.value\)/);
  assert.doesNotMatch(mentionLoader, /current\.provider\s*[!=]==?\s*["']codex["']/);
});

test("resource mention candidates stay isolated, cancellable, and capability-gated", () => {
  assert.match(mentionLoader, /getAiSessionResourceMentionCatalog\(/);
  assert.match(mentionLoader, /const resourcesEnabled = Boolean\(sessionContext[\s\S]*sessionContext\.mentions\.terminal \|\| sessionContext\.mentions\.aiSessions/);
  assert.match(mentionLoader, /resourceController\?\.abort\(\)/);
  assert.match(mentionLoader, /result\.query === nextQuery/);
  assert.match(mentionLoader, /isCurrent\(requestRevision, signature\) && result\.query === nextQuery/);
  assert.match(mentionLoader, /resourceError\.value = translateApiError/);
  assert.match(mentionLoader, /resourceError\.value = "";/);
  assert.match(composer, /mentionGroups = \[[\s\S]*"terminal"[\s\S]*"ai-session"/);
  assert.match(composer, /if \(candidate\.kind === "terminal"\) return SquareTerminal;/);
  assert.match(composer, /if \(candidate\.kind === "ai-session"\) return MessagesSquare;/);
  assert.match(composer, /\[candidate\.status, candidate\.cwd\]\.filter\(Boolean\)\.join\(" · "\)/);
  assert.match(composer, /mentions\.resourceError\.value/);
});

test("the composer offers steer while the session is running and no action request is in flight", () => {
  assert.match(composer, /const canSteer = computed\(\(\) => !editing\.value && props\.sessionBusy && hasDraft\.value\);/);
  assert.doesNotMatch(composer, /const canSteer = computed\(\(\) =>[^;]*props\.busy[^;]*\);/);
  assert.match(composer, /v-if="canSteer"[\s\S]*:disabled="busy"[\s\S]*@click="emit\('steer'\)"/);
});

test("Ctrl+Enter steers a running turn without changing normal Enter submission", () => {
  assert.match(composer, /event\.key === "Enter"[\s\S]*event\.ctrlKey[\s\S]*!event\.metaKey[\s\S]*!event\.altKey[\s\S]*!event\.shiftKey[\s\S]*canSteer\.value[\s\S]*event\.preventDefault\(\);[\s\S]*event\.stopPropagation\(\);[\s\S]*emit\("steer"\);/);
  assert.match(composer, /if \(event\.key !== "Enter" \|\| event\.shiftKey \|\| event\.isComposing\) \{[\s\S]*submit\(\);/);
  assert.match(composer, /:title="t\('sessions\.composer\.steerTurnShortcut'\)"[\s\S]*:aria-label="t\('sessions\.composer\.steerTurnShortcut'\)"/);
});

test("the composer restores focus after submitting through a temporary busy state", () => {
  const submit = composer.slice(composer.indexOf("function submit()"), composer.indexOf("function handleInputKeydown"));
  assert.match(submit, /emit\("run"[\s\S]*retainFocusAfterAction\(\);/);
  assert.match(composer, /watch\(\(\) => props\.busy, \(busy\) => \{[\s\S]*else if \(restoreFocusAfterAction\)[\s\S]*focus\(\);/);
  assert.match(panel, /async function sendSelectedSessionMessage[\s\S]*finally \{\s*sendingConversation\.value = false;\s*aiSessionActionBusy\.value = false;\s*if \(props\.instance\.id === instanceId && selectedSession\.value\?\.id === session\.id\) composerEl\.value\?\.focus\(\);/);
  assert.match(board, /async function sendSelectedSessionMessage[\s\S]*finally \{\s*aiSessionActionBusy\.value = false;\s*floatingDockEl\.value\?\.focusComposer\(\);/);
});

test("the composer exposes and submits only provider-advertised permission modes", () => {
  assert.match(composer, /class="ai-session-composer__leading">[\s\S]*<Plus :size="18" \/>[\s\S]*<DropdownMenu v-if="permissionOptions\.length">/);
  assert.match(composer, /value: "ask", label: t\("sessions\.permission\.ask"\)/);
  assert.match(composer, /value: "auto-review", label: t\("sessions\.permission\.autoReview"\)/);
  assert.match(composer, /value: "full-access", label: t\("sessions\.permission\.fullAccess"\)/);
  assert.doesNotMatch(composer, /config\.toml|permissionOptions\.value\.push/);
  assert.match(composer, /options\.filter\(\(option\) => \(props\.permissionModes \|\| \[\]\)\.includes\(option\.value\)\)/);
  assert.match(composer, /emit\("run", selectedPermission\.value\?\.value\)/);
  assert.match(composer, /useAiSessionPermissionMode/);
  assert.match(composer, /props\.permissionMode !== undefined[\s\S]*emit\("update:permissionMode", value\)/);
  assert.doesNotMatch(composer, /permissionMode\.value = "ask"/);
  assert.match(composer, /\.ai-session-composer__permission-trigger\s*\{[^}]*background: transparent;/s);
  assert.match(composer, /\.ai-session-composer__tool:not\(:disabled\):is\(:hover, :focus-visible\),\s*\.ai-session-composer__permission-trigger:not\(:disabled\):is\(:hover, :focus-visible\)\s*\{[^}]*background: color-mix/s);
  assert.match(composer, /\.ai-session-permission-menu__item\[data-danger="true"\]:is\(:hover, :focus, \[data-highlighted\]\)\)\s*\{[^}]*color: var\(--status-danger\) !important;/s);
});

test("command and mention triggers share one settings save", () => {
  assert.match(appearance, /t\("settings\.composer\.title"\)/);
  assert.match(appearance, /@click="emit\('saveTriggers'\)"/);
  assert.match(settings, /updateControlPlaneSettings\(\{[\s\S]*commandTrigger: commandTrigger\.value,[\s\S]*mentionTrigger: mentionTrigger\.value/);
  assert.doesNotMatch(settings, /saveMentionTrigger|saveCommandTrigger/);
});
