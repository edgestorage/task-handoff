import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";
import { AiSessionCurrentSubAgentsSchema } from "@task-handoff/protocol/ai-sessions";

const component = fs.readFileSync(new URL("../src/components/ai-session/AiSessionSubAgents.vue", import.meta.url), "utf8");
const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
const result = fs.readFileSync(new URL("../src/components/ai-session/AiSessionResult.vue", import.meta.url), "utf8");
const conversation = fs.readFileSync(new URL("../src/components/ai-session/AiSessionConversationContent.vue", import.meta.url), "utf8");
const apiTypes = fs.readFileSync(new URL("../src/api/types.ts", import.meta.url), "utf8");

test("control-plane UI derives the sub-agent type from the protocol", () => {
  assert.match(apiTypes, /import type \{ AiSessionSubAgent as ProtocolAiSessionSubAgent \} from "@task-handoff\/protocol\/ai-sessions"/);
  assert.match(apiTypes, /export type AiSessionSubAgent = ProtocolAiSessionSubAgent/);
  assert.doesNotMatch(apiTypes, /status: "pending-init" \| "running"/);
});

test("AI session detail renders sub-agents after the main tool activity", () => {
  assert.match(panel, /<AiSessionConversationContent/);
  assert.match(conversation, /<AiSessionResult/);
  assert.match(result, /<AiSessionToolActivity[\s\S]*?\/>\s*<AiSessionSubAgents/);
  assert.match(result, /v-if="isLatest && session\.subAgents\?\.length"/);
  assert.match(result, /<AiSessionSubAgents[\s\S]*?:instance-id="instanceId"\s+:session-id="session\.id"/);
  assert.match(result, /:sub-agents="session\.subAgents"/);
});

test("sub-agent activity is independent from tool activity", () => {
  assert.match(component, /import type \{ AiSessionSubAgent \}/);
  assert.match(component, /:summary="summary"/);
  assert.match(component, /:key="agent\.threadId"/);
  assert.match(component, /aiSessionSubAgentLabel\(agent\)/);
  assert.doesNotMatch(component, /Thinking/);
  assert.doesNotMatch(component, /toolCallsSinceLastMessage|currentTool/);
});

function compileComponent(path, modules) {
  const source = fs.readFileSync(new URL(`../src/components/${path}`, import.meta.url), "utf8");
  const script = compileScript(parse(source, { filename: path }).descriptor, { id: path, inlineTemplate: true });
  const code = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  new Function("require", "exports", code)((name) => {
    assert.ok(name in modules, `Unexpected import: ${name}`);
    return modules[name];
  }, exports);
  return exports.default;
}

test("only live agents render, with disclosure persisted per session", async (context) => {
  const { window } = new JSDOM('<main id="app"></main>', { url: "http://localhost", pretendToBeVisual: true });
  for (const key of ["window", "document", "Element", "HTMLElement", "SVGElement", "Storage", "StorageEvent", "CustomEvent", "Event", "Node", "MutationObserver"]) {
    globalThis[key] = window[key];
  }
  for (const key of ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) {
    globalThis[key] = window[key].bind(window);
  }
  let app;
  context.after(() => { app?.unmount(); window.close(); });

  const vue = await import("vue");
  const modules = {
    vue,
    "@task-handoff/control-plane-client": await import("@task-handoff/control-plane-client"),
    "@lucide/vue": await import("@lucide/vue"),
    "@vueuse/core": await import("@vueuse/core"),
    "reka-ui": await import("reka-ui"),
    "vue-i18n": { useI18n: () => ({ t: (key) => key }) },
    "../../i18n/index.ts": { useControlPlaneLocale: () => ({ locale: vue.ref("en-US") }) },
    "../../i18n/presentation.ts": { formatTime: (date) => date.toISOString() },
  };
  modules["../ui/collapsible"] = Object.fromEntries(["Collapsible", "CollapsibleContent", "CollapsibleTrigger"].map(
    (name) => [name, compileComponent(`ui/collapsible/${name}.vue`, modules)],
  ));
  modules["./AiSessionInlineList.vue"] = compileComponent("ai-session/AiSessionInlineList.vue", modules);
  const SubAgents = compileComponent("ai-session/AiSessionSubAgents.vue", modules);
  modules["../../i18n/presentation"] = { formatDateTime: (value) => value };
  const TriggerList = compileComponent("ai-session/AiSessionTriggerList.vue", modules);
  const updatedAt = "2026-12-26T00:00:00.000Z";
  const threadId = "01a2b139-baa2-7df1-a440-b75f3c92ac9f";
  const closed = AiSessionCurrentSubAgentsSchema.parse([{ threadId, status: "shutdown", updatedAt }]);
  const props = vue.reactive({ instanceId: "instance-a", sessionId: "session-a", subAgents: closed });
  const mount = () => {
    const app = vue.createApp({ render: () => [
      vue.h(SubAgents, { ...props }),
      vue.h(TriggerList, { triggers: [{ sessionTriggerId: "trigger-a", name: "Daily check", state: "active" }] }),
    ] });
    app.mount("#app");
    return app;
  };
  app = mount();
  const trigger = () => document.querySelector("#app button");
  const isExpanded = () => trigger().getAttribute("aria-expanded") === "true";

  assert.equal(trigger(), null);
  assert.equal(window.localStorage.length, 0);
  const triggerList = document.querySelector('section[aria-label="triggers.session.listTitle"]');
  assert.ok(triggerList.querySelector("header"));
  assert.equal(triggerList.querySelector("button"), null);
  assert.match(triggerList.querySelector("li").textContent, /Daily check/);
  props.subAgents = AiSessionCurrentSubAgentsSchema.parse([
    { threadId, status: "running", updatedAt },
    { threadId: "old", status: "shutdown", updatedAt },
    { threadId: "new", path: "/root/reviewer", status: "pending-init", updatedAt },
  ]);
  await vue.nextTick();
  assert.equal(isExpanded(), true);
  await setImmediate();
  const content = document.querySelector('section[aria-label="sessions.subAgents.label"] ul');
  assert.ok(content, trigger().closest("section").outerHTML);
  assert.equal(content.querySelectorAll("li").length, 2);
  assert.match(content.textContent, /01a2b1…92ac9f/);
  assert.match(content.textContent, /\/root\/reviewer/);
  assert.ok(!content.textContent.includes(threadId));
  assert.match(trigger().textContent, /1 sessions.subagents.running · 1 sessions.subagents.pending/);

  trigger().click();
  props.subAgents = props.subAgents.slice(0, 1);
  await vue.nextTick();
  assert.equal(isExpanded(), false);
  app.unmount();
  app = mount();
  assert.equal(isExpanded(), false);

  props.sessionId = "session-b";
  await vue.nextTick();
  assert.equal(isExpanded(), true);
  props.sessionId = "session-a";
  await vue.nextTick();
  assert.equal(isExpanded(), false);

  props.instanceId = "instance-b";
  await vue.nextTick();
  assert.equal(isExpanded(), true);
  props.subAgents = closed;
  await vue.nextTick();
  assert.equal(trigger(), null);
});

test("sub-agent rows expose lifecycle, latest activity, message, and update time", () => {
  assert.match(component, /:data-state="agent\.status"/);
  assert.match(component, /v-if="agent\.message"/);
  assert.match(component, /agent\.activity/);
  assert.match(component, /:datetime="agent\.updatedAt"/);
  assert.match(component, /data-state="running"/);
  assert.doesNotMatch(component, /data-state="(completed|interrupted|errored|shutdown)"/);
});
