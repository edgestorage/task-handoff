import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";
import { ControlPlaneTriggerTemplateInputSchema } from "@task-handoff/protocol/triggers";

test("AI session editor rejects an explicitly empty selection without submitting and preserves valid events", async (context) => {
  const { window } = new JSDOM("<main></main>", { pretendToBeVisual: true });
  for (const key of ["window", "document", "Document", "ShadowRoot", "Node", "NodeFilter", "Element", "HTMLElement", "HTMLInputElement", "SVGElement", "MutationObserver", "CustomEvent", "Event", "MouseEvent", "KeyboardEvent"]) globalThis[key] = window[key];
  for (const key of ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[key] = window[key].bind(window);
  const vue = await import("vue");
  const { CheckboxRoot } = await import("reka-ui");
  const calls = [];
  const legacy = { templateId: "legacy", definitionHash: "legacy", name: "Legacy", source: { type: "ai-session" }, action: { promptTemplate: "Review" }, policy: { cooldownMs: 0, whenBusy: "skip" } };
  const query = (data) => ({ data: vue.ref(data), isLoading: vue.ref(false), error: vue.ref() });
  const wrapper = (tag) => ({ setup: (_, { slots }) => () => vue.h(tag, slots.default?.()) });
  // Real Reka checkbox interactions and compiled Vue template/payload logic.
  // Layout wrappers use native DOM; API mutations are intercepted and schema-validated.
  const Select = { props: ["modelValue"], emits: ["update:modelValue"], setup: (props, { emit, slots }) => () => vue.h("select", { value: props.modelValue, onChange: (event) => emit("update:modelValue", event.target.value) }, slots.default?.()) };
  const SelectItem = { props: ["value"], setup: (props, { slots }) => () => vue.h("option", { value: props.value }, slots.default?.()) };
  const Dialog = { props: ["open"], emits: ["update:open"], setup: (props, { slots, emit }) => {
    vue.provide("dialog-open", vue.computed(() => props.open));
    vue.provide("open-dialog", () => emit("update:open", true));
    return () => vue.h("div", slots.default?.());
  } };
  const DialogContent = { setup: (_, { slots }) => {
    const open = vue.inject("dialog-open");
    return () => open?.value ? vue.h("div", slots.default?.()) : null;
  } };
  const DialogTrigger = { setup: (_, { slots }) => {
    const open = vue.inject("open-dialog");
    return () => vue.h("div", { onClick: open }, slots.default?.());
  } };
  const dialog = { Dialog, DialogContent, DialogTrigger, DialogClose: wrapper("div"), DialogDescription: "p", DialogFooter: "footer", DialogHeader: "header", DialogTitle: "h2" };
  const hidden = () => null;
  const modules = {
    vue,
    "@lucide/vue": await import("@lucide/vue"),
    "@task-handoff/protocol/ai-sessions": { isAiSessionSideChat: () => false },
    "@task-handoff/protocol/control-plane": { controlledInstanceTriggerCapabilities: () => ({ sessionBusyPolicy: true }) },
    "@tanstack/vue-query": { useQueryClient: () => ({ invalidateQueries: async () => {} }) },
    "vue-i18n": { useI18n: () => ({ locale: vue.ref("en-US"), t: (key) => key }) },
    "../../../api/queries": {
      useControlPlaneTriggersQuery: () => query({ triggers: [] }),
      useControlPlaneTriggerTemplatesQuery: () => query({ templates: [legacy] }),
      useControlPlaneAiSessionsQuery: () => query({ instances: [] }),
      createControlPlaneTriggerTemplate: async (input) => { calls.push(["create", ControlPlaneTriggerTemplateInputSchema.parse(input)]); },
      updateControlPlaneTriggerTemplate: async (id, input) => { calls.push(["update", id, ControlPlaneTriggerTemplateInputSchema.parse(input)]); return { candidatePartialFailures: [], candidates: [] }; },
    },
    "../../../api/queryKeys.ts": { controlPlaneQueryKeys: { instanceBoard: ["instances"] } },
    "../../../components/ui/alert-dialog": { AlertDialog: hidden },
    "../../../components/ui/badge": { Badge: wrapper("span") },
    "../../../components/ui/button": { Button: "button" },
    "../../../components/ui/checkbox": { Checkbox: CheckboxRoot },
    "../../../components/ui/dialog": dialog,
    "../../../components/ui/dropdown-menu": { DropdownMenu: wrapper("div"), DropdownMenuTrigger: wrapper("div"), DropdownMenuContent: hidden },
    "../../../components/ui/input": { Input: "input" },
    "../../../components/ui/popover": { Popover: wrapper("div"), PopoverTrigger: wrapper("div"), PopoverContent: hidden },
    "../../../components/ui/scroll-area": { ScrollArea: wrapper("div") },
    "../../../components/ui/textarea": { Textarea: "textarea" },
    "../shared/ControlPlaneInput.vue": { __esModule: true, default: "input" },
    "../shared/ControlPlaneSelect.vue": { __esModule: true, default: Select },
    "../shared/ControlPlaneSelectItem.vue": { __esModule: true, default: SelectItem },
    "../shared/ControlPlaneTimePicker.vue": { __esModule: true, default: hidden },
    "../../../lib/timezones": { currentTimezone: () => "UTC", timezoneOptions: () => ["UTC"] },
    "../useControlPlaneToasts": { showControlPlaneToast: () => {} },
    "../../../api/sharedClient.ts": { sharedControlPlaneClient: {} },
    "../sessionTriggerState.ts": {},
    "../triggerDisplay": { shortTriggerHash: (value) => value },
    "../../../i18n/presentation": {},
    "../../../i18n/apiError": { translateApiError: (error) => { throw error; } },
    "../triggerTemplatePropagation": { defaultTriggerTemplatePropagationSelection: () => [] },
  };
  const filename = "ControlPlaneTriggersView.vue";
  const source = readFileSync(new URL("../src/apps/control-plane/triggers/" + filename, import.meta.url), "utf8");
  const script = compileScript(parse(source, { filename }).descriptor, { id: filename, inlineTemplate: true }).content;
  const code = ts.transpileModule(script, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function("require", "exports", code)((name) => {
    assert.ok(modules[name], "Unexpected import " + name);
    return modules[name];
  }, exports);
  const app = vue.createApp(exports.default, { instances: [] });
  app.mount("main");
  context.after(() => { app.unmount(); window.close(); });
  const tick = async () => { await vue.nextTick(); await flush(); };
  const click = async (text) => {
    const button = [...document.querySelectorAll("button")].find((item) => item.textContent.trim() === text);
    assert.ok(button, text); button.click(); await tick();
  };
  const selectType = async (value) => {
    const select = document.querySelector(".trigger-create-dialog select"); assert.ok(select, "Trigger type selector must be visible");
    select.value = value; select.dispatchEvent(new window.Event("change", { bubbles: true })); await tick();
  };
  const boxes = () => [...document.querySelectorAll(".trigger-board-source-grid [role=checkbox]")];
  const submit = () => [...document.querySelectorAll(".trigger-create-footer button")].find(b => /triggers\.(create|edit)\.submit/.test(b.textContent));
  const alert = () => document.querySelector(".trigger-create-dialog [role=alert]");
  const toggle = async (index) => { boxes()[index].click(); await tick(); };
  const rejectEmpty = async () => {
    assert.deepEqual(boxes().map(box => box.getAttribute("aria-checked") === "true"), [false, false]);
    assert.equal(submit().disabled, true);
    assert.equal(alert().textContent.trim(), "triggers.create.eventsRequired");
    const count = calls.length;
    submit().click(); await tick(); assert.equal(calls.length, count);
    submit().dispatchEvent(new window.Event("click", { bubbles: true })); await tick();
    assert.equal(calls.length, count, "save handler must independently reject an empty selection");
  };
  assert.equal(ControlPlaneTriggerTemplateInputSchema.safeParse({ name: "Bad", source: { type: "ai-session", events: [] }, action: { promptTemplate: "Review" }, policy: { cooldownMs: 0, whenBusy: "skip" } }).success, false);
  await click("triggers.create.action");
  await selectType("ai-session");
  assert.deepEqual(boxes().map(box => box.getAttribute("aria-checked") === "true"), [true, false]);
  assert.equal(submit().disabled, false);
  await toggle(0);
  await rejectEmpty();
  await toggle(1);
  assert.equal(alert(), null);
  assert.equal(submit().disabled, false);
  submit().click(); await tick();
  assert.deepEqual(calls[0][1].source.events, ["message"]);
  await click("triggers.actions.configure");
  assert.deepEqual(boxes().map(box => box.getAttribute("aria-checked") === "true"), [true, false], "omitted legacy events still default to status");
  await toggle(0);
  await rejectEmpty();
  await toggle(0); await toggle(1);
  submit().click(); await tick();
  assert.equal(calls[1][0], "update");
  assert.equal(calls[1][1], "legacy");
  assert.deepEqual(calls[1][2].source.events, ["status", "message"]);
  await click("triggers.create.action");
  await selectType("ai-session"); await toggle(0);
  await selectType("schedule");
  assert.equal(alert(), null);
  assert.equal(submit().disabled, false);
  submit().click(); await tick();
  assert.equal(calls[2][1].source.type, "schedule");
});
