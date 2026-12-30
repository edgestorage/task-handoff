import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { createServer } from "vite";
import { createSSRApp, h, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { composerInputReplacement, createSessionInputTargets, thMiniAppMentionCandidate } from "@task-handoff/control-plane-client";
import {
  mentionCandidateIndex,
  mentionCandidateKey,
  mentionMessageForBindings,
  mentionTokenAt,
  reconcileMentionBindings,
  referencesForBindings,
  insertMentionCandidate,
  replaceMentionToken,
  sortMentionCandidates,
} from "../src/components/ai-session/mentions.ts";
import { aiSessionMentionNavigationTarget, aiSessionMentionSessionId, browserTabMentionNavigationTarget, terminalMentionAppSessionId } from "../src/components/ai-session/resourceMentionNavigation.ts";

const docs = { kind: "skill", name: "Docs", path: "/workspace/docs/SKILL.md" };

test("typed TH mentions and mentionSelf use identical identities without impersonating provider apps", () => {
  const app = { id: "app-1", name: "通讯录" };
  const manual = replaceMentionToken({ value: "@通", cursor: 2, trigger: "@", candidate: thMiniAppMentionCandidate(app), bindings: [] });
  const edit = { text: "张三 ", mode: "insert", app, focus: true };
  const inserted = composerInputReplacement(edit, "给 旧名字 发消息", { start: 2, end: 5 });
  assert.equal(inserted.text, manual.value + "张三 ");
  assert.deepEqual(inserted.mentions[0].reference, manual.bindings[0].reference);
  const sent = mentionMessageForBindings(manual.value, manual.bindings);
  assert.equal(sent.message, "@通讯录 (TH App appId=app-1)");
  assert.deepEqual(sent.references, []);
  assert.deepEqual(sent.mentions, []);
  assert.equal(composerInputReplacement({ ...edit, mode: "append" }, "😀", { start: 0, end: 0 }).start, 2);
  assert.deepEqual(composerInputReplacement({ ...edit, mode: "replace", app: undefined }, "hello", { start: 1, end: 2 }),
    { start: 0, end: 5, text: "张三 ", mentions: [] });
});

test("composer writers are scoped, reject ambiguous targets and unregister on disposal", () => {
  const targets = createSessionInputTargets();
  const scope = ["plane", "instance", "session"];
  const unregister = targets.register(scope, () => true);
  assert.equal(targets.write(["other", "instance", "session"], {}), undefined);
  assert.equal(targets.write(scope, {}), true);
  const removeDuplicate = targets.register(scope, () => true);
  assert.equal(targets.write(scope, {}), false);
  removeDuplicate();
  unregister();
  assert.equal(targets.write(scope, {}), undefined);
});
const plugin = { kind: "plugin", name: "Docs", path: "plugin://docs" };
const mentionLoader = fs.readFileSync(new URL("../src/components/ai-session/useAiSessionMentions.ts", import.meta.url), "utf8");
const queries = fs.readFileSync(new URL("../src/api/queries.ts", import.meta.url), "utf8");
const events = fs.readFileSync(new URL("../src/apps/control-plane/useControlPlaneEvents.ts", import.meta.url), "utf8");

test("session mention context unwraps the instance capability document before provider queries", () => {
  assert.match(mentionLoader, /normalizeControlledInstanceCapabilities\(input\.capabilities\)\.features/);
  assert.match(mentionLoader, /directoryAiSessionComposerMentionCapabilities\(features, input\.provider\)/);
});

test("creation composer opens session mentions without a materialized workspace or session ID", async (context) => {
  const server = await createServer({ appType: "custom", logLevel: "silent", server: { middlewareMode: true } });
  context.after(() => server.close());
  const { aiSessionCreationMentionContext, useAiSessionMentions } = await server.ssrLoadModule("/src/components/ai-session/useAiSessionMentions.ts");
  const provider = {
    agent: "codex", actions: {}, timeline: {},
    mentions: { files: true, aiSessions: true, references: { aiSessions: true } },
  };
  const input = {
    instanceId: "inst_source", provider: "codex", cwd: "", includeAiSessions: true,
    capabilities: { features: { aiSessionResourceMentions: true, aiSessionCreationMentions: true, aiSessionProviders: [provider] } },
    instances: [{ id: "inst_target", name: "Target", aiSessions: { sessions: [{
      id: "ses_target", title: "Target session", cwd: "/workspace", agent: "codex", status: "idle", updatedAt: "2026-12-07T00:00:00Z",
    }] } }],
  };
  const creation = aiSessionCreationMentionContext(input);
  const dockInput = {
    ...input,
    capabilities: { features: {
      ...input.capabilities.features, aiSessionBrowserTargetMentions: true,
      aiSessionProviders: [{ ...provider, mentions: {
        terminal: true, browserTabs: true, references: { terminal: true, browserTabs: true },
      } }],
    } },
  };
  assert.equal(aiSessionCreationMentionContext(dockInput), undefined);
  const dock = aiSessionCreationMentionContext({ ...dockInput, includeAppResources: true });
  assert.equal(dock.mentions.references.terminal, true);
  assert.equal(dock.mentions.references.browserTabs, true);
  assert.equal(aiSessionCreationMentionContext({ ...input, includeAppResources: true }).mentions.references.terminal, false);
  assert.equal(creation?.mentions.aiSessions, true);
  assert.equal(creation.mentions.files, false);
  assert.equal(aiSessionCreationMentionContext({ ...input, includeAiSessions: false }), undefined);
  assert.equal(aiSessionCreationMentionContext({ ...input, capabilities: { features: { aiSessionProviders: [provider] } } }), undefined);
  const withoutStructuredReferences = { ...provider, mentions: { ...provider.mentions, references: {} } };
  assert.equal(aiSessionCreationMentionContext({ ...input, capabilities: {
    features: { ...input.capabilities.features, aiSessionProviders: [withoutStructuredReferences] },
  } }), undefined);

  const app = createSSRApp({
    async setup() {
      const current = ref(creation);
      const mentions = useAiSessionMentions(current, (key) => key);
      await mentions.show("");
      assert.equal(mentions.open.value, true);
      assert.deepEqual(mentions.candidates.value.map(({ path }) => path), ["session://inst_target/ses_target"]);
      current.value = { ...creation, instances: [] };
      assert.deepEqual(mentions.candidates.value, []);
      assert.equal(mentions.open.value, true);
      return () => h("div");
    },
  });
  app.use(VueQueryPlugin);
  await renderToString(app);
});

test("AI Session reads and live events opt in to resource mention spans", () => {
  assert.match(queries, /historyDetail\(instanceId, aiSessionId, undefined, true, true, true, undefined, true\)/);
  assert.match(queries, /detail\(instanceId, aiSessionId, revision, signal, true, true, true\)/);
  assert.match(queries, /turnBody\(instanceId, aiSessionId, turnId, revision, signal, true, true, true, true\)/);
  assert.match(events, /aiSessionHierarchy: \{ subagents: true, nextInputSuggestion: true, resourceMentions: true, browserTargetMentions: true, instanceMentions: true, sideChats: true, builtinProviders: \[\.\.\.AI_SESSION_BUILTIN_PROVIDERS\] \}/);
});

test("mentionTokenAt recognizes a token at the cursor and rejects embedded triggers", () => {
  assert.deepEqual(mentionTokenAt("ask @doc later", 8, "@"), { start: 4, end: 8, query: "doc" });
  assert.deepEqual(mentionTokenAt("ask @docs", 7, "@"), { start: 4, end: 9, query: "do" });
  assert.equal(mentionTokenAt("mail@example.com", 8, "@"), undefined);
  assert.equal(mentionTokenAt("@docs", 0, "@"), undefined);
});

test("candidate replacement binds supported references and falls back to plain paths", () => {
  const structured = replaceMentionToken({ value: "ask @do", cursor: 7, trigger: "@", candidate: docs, bindings: [] });
  assert.equal(structured.value, "ask @Docs ");
  assert.equal(structured.bindings.length, 1);
  assert.deepEqual(referencesForBindings(structured.value, structured.bindings), [docs]);

  const file = replaceMentionToken({
    value: "ask @Docs open @sr now",
    cursor: 18,
    trigger: "@",
    candidate: { kind: "file", name: "server.ts", path: "src/server.ts" },
    bindings: structured.bindings,
    bindReference: true,
  });
  assert.equal(file.value, "ask @Docs open @server.ts now");
  assert.deepEqual(referencesForBindings(file.value, file.bindings), [
    docs,
    { kind: "file", name: "server.ts", path: "src/server.ts" },
  ]);

  const legacyFile = replaceMentionToken({
    value: "open @sr now",
    cursor: 8,
    trigger: "@",
    candidate: { kind: "file", name: "server.ts", path: "src/server.ts" },
    bindings: [],
    bindReference: false,
  });
  assert.equal(legacyFile.value, "open src/server.ts now");
  assert.deepEqual(legacyFile.bindings, []);
});

test("stale offsets are discarded without rebinding an identical plain-text token", () => {
  const binding = { id: "one", token: "@Docs", start: 4, end: 9, reference: docs };
  assert.deepEqual(reconcileMentionBindings("prefix ask @Docs", [binding]), []);
  assert.deepEqual(reconcileMentionBindings("ask @Docs", [binding]), [binding]);
  assert.deepEqual(reconcileMentionBindings("ask Docs", [binding]), []);
});

test("same display names retain distinct canonical references", () => {
  const bindings = [
    { id: "one", token: "@Docs", start: 0, end: 5, reference: docs },
    { id: "two", token: "@Docs", start: 6, end: 11, reference: plugin },
  ];
  assert.deepEqual(referencesForBindings("@Docs @Docs", bindings), [docs, plugin]);
});

test("resource selection stores local status and cwd preview without polluting the reference", () => {
  const terminal = {
    kind: "terminal",
    name: "Build shell",
    path: "terminal://ins_0000000000001/app_0000000000001",
    status: "running",
    cwd: "/workspace",
  };
  const result = replaceMentionToken({ value: "run @bu", cursor: 7, trigger: "@", candidate: terminal, bindings: [], bindReference: true });
  const [selected] = result.bindings;
  assert.deepEqual(result.bindings, [{
    id: selected.id,
    token: "@Build-shell",
    start: 4,
    end: 16,
    reference: { kind: "terminal", name: "Build shell", path: terminal.path },
    preview: { status: "running", cwd: "/workspace" },
  }]);
  assert.deepEqual(referencesForBindings(result.value, result.bindings), [{
    kind: "terminal",
    name: "Build shell",
    path: terminal.path,
  }]);
});

test("hover mention insertion adds a bound resource mention at the cursor", () => {
  const terminal = {
    kind: "terminal",
    name: "Build shell",
    path: "terminal://ins_0000000000001/app_0000000000001",
    status: "running",
    cwd: "/workspace",
  };
  const result = insertMentionCandidate({ value: "run now", cursor: 3, trigger: "@", candidate: terminal, bindReference: true });
  assert.equal(result.value, "run @Build-shell now");
  assert.equal(result.cursor, 16);
  assert.deepEqual(referencesForBindings(result.value, result.binding ? [result.binding] : []), [terminalReference(terminal)]);

  const atEnd = insertMentionCandidate({ value: "run", cursor: 3, trigger: "@", candidate: terminal, bindReference: true });
  assert.equal(atEnd.value, "run @Build-shell ");
  assert.equal(atEnd.cursor, 17);
});

test("Terminal selection preserves surrounding text, shifts later bindings, and deduplicates canonical references", () => {
  const terminal = {
    kind: "terminal",
    name: "Build shell",
    path: "terminal://ins_0000000000001/app_0000000000001",
    status: "running",
    cwd: "/workspace",
  };
  const first = replaceMentionToken({ value: "@Docs run @bu then", cursor: 13, trigger: "@", candidate: terminal, bindings: [] });
  assert.equal(first.value, "@Docs run @Build-shell then");
  assert.deepEqual(referencesForBindings(first.value, first.bindings), [terminalReference(terminal)]);

  const second = replaceMentionToken({
    value: `${first.value} @Build-shell`,
    cursor: first.value.length + 13,
    trigger: "@",
    candidate: terminal,
    bindings: first.bindings,
  });
  assert.equal(second.value, "@Docs run @Build-shell then @Build-shell ");
  assert.deepEqual(second.bindings.map(({ token, start, end }) => ({ token, start, end })), [
    { token: "@Build-shell", start: 10, end: 22 },
    { token: "@Build-shell", start: 28, end: 40 },
  ]);
  const message = mentionMessageForBindings(second.value, second.bindings);
  assert.equal(message.message, "@Docs run @Build-shell then @Build-shell");
  assert.deepEqual(message.references, [terminalReference(terminal)]);
  assert.deepEqual(message.mentions.map(({ start, end }) => ({ start, end })), [
    { start: 10, end: 22 },
    { start: 28, end: 40 },
  ]);
});

test("editing around a Terminal label cannot retain a stale offset as a different target", () => {
  const terminal = {
    kind: "terminal",
    name: "Build shell",
    path: "terminal://ins_0000000000001/app_0000000000001",
  };
  const binding = { id: "terminal", token: "@Build-shell", start: 4, end: 16, reference: terminal };
  assert.deepEqual(reconcileMentionBindings("Run @Build-shell now", [binding]), [binding]);
  assert.deepEqual(reconcileMentionBindings("Do not run @Build-shell now", [binding]), []);
  assert.deepEqual(referencesForBindings("Do not run @Build-shell now", [binding]), []);
});

function terminalReference(candidate) {
  return { kind: candidate.kind, name: candidate.name, path: candidate.path };
}

test("sending accounts for trimmed text and preserves only selected occurrences", () => {
  const result = mentionMessageForBindings("\n \u{1F600} @Docs @Docs @Docs  ", [
    { id: "one", token: "@Docs", start: 5, end: 10, reference: docs },
    { id: "two", token: "@Docs", start: 17, end: 22, reference: docs },
  ]);
  assert.deepEqual(result, {
    message: "\u{1F600} @Docs @Docs @Docs",
    mentions: [{ start: 3, end: 8, reference: docs }, { start: 15, end: 20, reference: docs }],
    references: [docs],
  });
});

test("candidate ordering follows the popup category order", () => {
  const candidates = [
    { kind: "app", name: "App", path: "app://app" },
    { kind: "file", name: "index.ts", path: "src/index.ts" },
    { kind: "skill", name: "Skill", path: "/workspace/skill/SKILL.md" },
    { kind: "plugin", name: "Plugin", path: "plugin://plugin" },
  ];
  assert.deepEqual(sortMentionCandidates(candidates, "").map((item) => item.kind), ["plugin", "skill", "file", "app"]);
});

test("active mention selection follows candidate identity when filtering reorders the list", () => {
  const candidates = sortMentionCandidates([
    { kind: "app", name: "App", path: "app://app" },
    { kind: "file", name: "index.ts", path: "src/index.ts" },
    { kind: "skill", name: "Docs", path: "/workspace/docs/SKILL.md" },
    { kind: "plugin", name: "Docs", path: "plugin://docs" },
  ], "");
  const selected = candidates[1];
  const activeKey = mentionCandidateKey(selected);
  assert.equal(mentionCandidateIndex(candidates, activeKey), 1);

  const filtered = sortMentionCandidates(candidates, "docs");
  assert.equal(filtered[mentionCandidateIndex(filtered, activeKey)], selected);
  assert.equal(mentionCandidateIndex(filtered, "missing\u0000candidate"), 0);
});

test("sent Terminal mentions navigate only to a running TTY in the same instance", () => {
  const reference = {
    kind: "terminal",
    name: "Build shell",
    path: "terminal://ins_0000000000001/app_0000000000001",
  };
  const instance = {
    id: "ins_0000000000001",
    apps: { sessions: [{
      id: "app_0000000000001",
      kind: "tty",
      status: "running",
    }] },
  };
  assert.equal(terminalMentionAppSessionId(instance, reference), "app_0000000000001");
  assert.equal(terminalMentionAppSessionId({ ...instance, id: "ins_0000000000002" }, reference), undefined);
  assert.equal(terminalMentionAppSessionId({
    ...instance,
    apps: { sessions: [{ ...instance.apps.sessions[0], status: "stopped" }] },
  }, reference), undefined);
  assert.equal(terminalMentionAppSessionId({
    ...instance,
    apps: { sessions: [{ ...instance.apps.sessions[0], kind: "gui" }] },
  }, reference), undefined);
  assert.equal(terminalMentionAppSessionId({ ...instance, apps: { sessions: [] } }, reference), undefined);
});

test("AI Session selection keeps its canonical target and cross-session metadata preview", () => {
  const candidate = {
    kind: "ai-session",
    name: "Planner",
    path: "session://ins_0000000000001/ses_0000000000001",
    status: "waiting",
    cwd: "/workspace/plan",
  };
  const result = replaceMentionToken({ value: "compare @pl", cursor: 11, trigger: "@", candidate, bindings: [] });
  const [selected] = result.bindings;
  assert.deepEqual(result.bindings, [{
    id: selected.id,
    token: "@Planner",
    start: 8,
    end: 16,
    reference: { kind: "ai-session", name: "Planner", path: candidate.path },
    preview: { status: "waiting", cwd: "/workspace/plan" },
  }]);
  assert.deepEqual(referencesForBindings(result.value, result.bindings), [{
    kind: "ai-session",
    name: "Planner",
    path: candidate.path,
  }]);
});

test("sent AI Session mentions navigate only to an existing session in the same instance", () => {
  const reference = {
    kind: "ai-session",
    name: "Planner",
    path: "session://ins_0000000000001/ses_0000000000001",
  };
  const instance = {
    id: "ins_0000000000001",
    aiSessions: { sessions: [{ id: "ses_0000000000001", title: "Planner" }] },
  };
  assert.equal(aiSessionMentionSessionId(instance, reference), "ses_0000000000001");
  assert.equal(aiSessionMentionSessionId({ ...instance, id: "ins_0000000000002" }, reference), undefined);
  assert.equal(aiSessionMentionSessionId({ ...instance, aiSessions: { sessions: [] } }, reference), undefined);
  assert.equal(aiSessionMentionSessionId({
    ...instance,
    aiSessions: { sessions: [{ id: "ses_0000000000002", title: "Planner" }] },
  }, reference), undefined);
});

test("cross-instance AI Session mentions navigate by canonical URI", () => {
  const reference = {
    kind: "ai-session",
    name: "Remote planner",
    path: "session://ins_0000000000002/ses_0000000000002",
  };
  assert.deepEqual(aiSessionMentionNavigationTarget(reference), {
    instanceId: "ins_0000000000002",
    sessionId: "ses_0000000000002",
  });
  assert.equal(aiSessionMentionNavigationTarget({ ...reference, path: "session://missing" }), undefined);
  assert.equal(aiSessionMentionNavigationTarget({ ...reference, kind: "terminal" }), undefined);
});

test("browser tab mentions resolve their desktop target through the canonical URI", () => {
  const reference = {
    kind: "browser-tab",
    name: "Browser",
    path: "browser-tab://ins_0000000000002/browser_tab_0000000000002",
  };
  assert.deepEqual(browserTabMentionNavigationTarget(reference), {
    instanceId: "ins_0000000000002",
    targetId: "browser_tab_0000000000002",
  });
  assert.equal(browserTabMentionNavigationTarget({ ...reference, path: "browser-tab://missing" }), undefined);
  assert.equal(browserTabMentionNavigationTarget({ ...reference, kind: "terminal" }), undefined);
});
