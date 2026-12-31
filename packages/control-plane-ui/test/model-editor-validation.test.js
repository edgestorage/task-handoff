import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";

function load(filename, modules) {
  const file = new URL(`../src/apps/control-plane/settings/${filename}`, import.meta.url);
  const source = readFileSync(file, "utf8");
  const script = filename.endsWith(".vue")
    ? compileScript(parse(source, { filename }).descriptor, { id: filename, inlineTemplate: true }).content
    : source;
  const code = ts.transpileModule(script, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function("require", "exports", code)((name) => modules[name] ?? {}, exports);
  return exports;
}

test("create guides the user to each missing field and submits only the completed draft", async (context) => {
  const { window } = new JSDOM("<main></main>", { pretendToBeVisual: true });
  for (const key of ["window", "document", "Document", "ShadowRoot", "Element", "HTMLElement", "SVGElement", "requestAnimationFrame"]) globalThis[key] = window[key];
  const vue = await import("vue");
  const calls = [];
  const scrolled = [];
  window.HTMLElement.prototype.scrollIntoView = function () { scrolled.push(this); };
  const hidden = () => null;
  const query = () => ({ data: vue.ref([]), isLoading: vue.ref(false), error: vue.ref() });
  const modules = {
    vue, "@lucide/vue": await import("@lucide/vue"),
    "vue-i18n": { useI18n: () => ({ t: (key) => key }) },
    "@tanstack/vue-query": { useQueryClient: () => ({}) },
    "@task-handoff/protocol/control-plane": { MODEL_REQUEST_MAPPING_PRESETS: [] },
    "../../../api/queries": {
      useModelsQuery: query, useNodesQuery: query, useModelRegistryQuery: () => ({ data: vue.ref() }),
      createModel: async (payload) => { calls.push(payload); return payload; },
    },
    "../../../api/queryInvalidation": { invalidateControlPlaneDomains: async () => {} },
    "../useControlPlaneToasts": { showControlPlaneToast: () => {} },
    "../../../components/ui/dialog": {
      Dialog: { props: ["open"], setup: (props, { slots }) => () => props.open ? vue.h("aside", slots.default()) : null },
      DialogContent: "div", DialogHeader: "header", DialogTitle: "h2", DialogDescription: "p", DialogFooter: "footer",
    },
    "../../../components/ui/alert-dialog": { AlertDialog: hidden },
    "../../../components/ui/button": { Button: "button" },
    "../../../components/ui/checkbox": { Checkbox: hidden },
    "../../../components/ui/scroll-area": { ScrollArea: "div" },
    "../../../components/ui/toggle-group": { ToggleGroup: hidden },
    "../../../components/ui/dropdown-menu": { DropdownMenu: hidden },
    "../../../components/ui/popover": { Popover: hidden },
    "../shared/ControlPlaneSelect.vue": { __esModule: true, default: hidden },
  };
  modules["../shared/ControlPlaneInput.vue"] = load("../shared/ControlPlaneInput.vue", modules);
  modules["./useModelSettings"] = load("useModelSettings.ts", modules);
  modules["./ModelEntryList.vue"] = load("ModelEntryList.vue", modules);
  const app = vue.createApp(load("ModelSettingsSection.vue", modules).default);
  app.mount("main");
  context.after(() => { app.unmount(); window.close(); });
  const open = document.querySelector(".model-page-head button");
  open.click();
  await vue.nextTick();
  const submit = document.querySelector("footer button[type=submit]");
  const [name, endpoint, key, displayName, upstream] = document.querySelectorAll("form input");
  const fill = (input, value) => {
    input.value = value;
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  };
  fill(name, "123213");
  await vue.nextTick();
  assert.equal(submit.disabled, false);
  assert.equal(document.querySelector('[aria-invalid="true"]'), null);
  assert.equal(upstream.required, false);
  for (const [field, value] of [[endpoint, "https://example.test/v1"], [key, "test-key"], [displayName, "example-model"]]) {
    submit.click();
    await flush();
    assert.equal(document.activeElement, field);
    assert.equal(scrolled.at(-1), field);
    assert.ok(document.getElementById(field.getAttribute("aria-describedby"))?.textContent);
    assert.equal(calls.length, 0);
    fill(field, value);
    await vue.nextTick();
    assert.equal(field.getAttribute("aria-invalid"), "false");
    assert.equal(field.hasAttribute("aria-describedby"), false);
  }
  submit.click();
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "123213");
  assert.equal(calls[0].model, "example-model");
  assert.equal(document.querySelector("form"), null);
  open.click();
  await vue.nextTick();
  assert.equal(document.querySelector('[aria-invalid="true"]'), null);
});
