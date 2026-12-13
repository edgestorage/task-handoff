import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";
import * as protocol from "@task-handoff/protocol/stories";
import * as apiError from "../src/i18n/apiError.ts";

function compileComponent(path, modules) {
  const source = readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
  const script = compileScript(parse(source, { filename: path }).descriptor, { id: path, inlineTemplate: true });
  const code = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  new Function("require", "exports", code)((key) => {
    assert.ok(modules[key], `Unexpected import ${key}`);
    return modules[key];
  }, exports);
  return exports.default;
}

test("both Story document rename entry points open the in-app dialog", () => {
  const source = readFileSync(new URL("../src/apps/control-plane/story/StoryView.vue", import.meta.url), "utf8");
  assert.match(source, /@rename="openDocumentRename\(story, document\)"/);
  assert.match(source, /@click="openDocumentRename\(selectedResource\.story, selectedResource\.document\)"/);
  assert.match(source, /<StoryDocumentRenameDialog\s+:target="documentRenameTarget"\s+@close="documentRenameTarget = undefined"\s+@renamed="load"/);
  assert.doesNotMatch(source, /window\.prompt\s*\(/);
});

test("document rename validates the title, saves to the original path and can retry a failed save", async (context) => {
  const { window } = new JSDOM('<main id="app"></main>', { pretendToBeVisual: true });
  for (const key of ["window", "document", "Document", "ShadowRoot", "Node", "NodeFilter", "Element", "HTMLElement", "HTMLInputElement", "SVGElement", "MutationObserver", "CustomEvent", "Event"]) globalThis[key] = window[key];
  for (const key of ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[key] = window[key].bind(window);
  const vue = await import("vue");
  const reka = await import("reka-ui");
  const { clsx } = await import("clsx");
  const calls = [];
  const refreshes = [];
  let request = Promise.withResolvers();
  const uiModules = {
    vue,
    "reka-ui": reka,
    "@/lib/utils": { cn: clsx },
    "@vueuse/core": await import("@vueuse/core"),
  };
  const modules = {
    ...uiModules,
    "vue-i18n": { useI18n: () => ({ t: (key) => key }) },
    "@task-handoff/protocol/stories": protocol,
    "../../../i18n/apiError": apiError,
    "../../../api/sharedClient": { sharedControlPlaneClient: { stories: { updateDocument: (...args) => {
      calls.push(args);
      return request.promise;
    } } } },
    "../../../components/ui/button": { Button: { setup: (_, { slots }) => () => vue.h("button", slots.default?.()) } },
    "../../../components/ui/dialog": Object.fromEntries(
      ["Dialog", "DialogContent", "DialogDescription", "DialogFooter", "DialogHeader", "DialogTitle"]
        .map((component) => [component, compileComponent(`components/ui/dialog/${component}.vue`, uiModules)]),
    ),
  };
  modules["../../../components/ui/input"] = { Input: compileComponent("components/ui/input/Input.vue", modules) };
  const RenameDialog = compileComponent("apps/control-plane/story/StoryDocumentRenameDialog.vue", modules);
  const documentTarget = { storyId: "story-a", nodeId: "node-b", document: { storyPath: "boundsale/points.md", title: "Original", revision: "rev" } };
  const target = vue.shallowRef();
  const app = vue.createApp({ setup: () => () => vue.h(RenameDialog, {
    target: target.value,
    onClose: () => { target.value = undefined; },
    onRenamed: (nodeId) => refreshes.push(nodeId),
  }) });
  app.mount("#app");
  context.after(() => { app.unmount(); window.close(); });

  const tick = async () => { await flush(); await vue.nextTick(); };
  const dialog = () => document.querySelector('[role="dialog"]');
  const input = () => dialog()?.querySelector("input");
  const save = () => dialog()?.querySelector('button[type="submit"]');
  const cancel = () => dialog()?.querySelector('button[type="button"]');
  async function setTitle(value) {
    input().value = value;
    input().dispatchEvent(new window.Event("input", { bubbles: true }));
    await tick();
  }

  target.value = documentTarget;
  await tick();
  assert.equal(input().value, "Original");
  assert.equal(save().disabled, true);
  await setTitle("   ");
  assert.equal(save().disabled, true);
  cancel().click();
  await tick();
  assert.equal(dialog(), null);
  assert.deepEqual(calls, []);

  target.value = documentTarget;
  await tick();
  assert.equal(input().value, "Original");
  await setTitle("  New title  ");
  save().click();
  await tick();
  assert.equal(save().disabled, true);
  assert.equal(cancel().disabled, true);
  assert.deepEqual(calls, [["story-a", "node-b", "boundsale/points.md", { title: "New title" }]]);
  assert.deepEqual(refreshes, []);

  request.reject(new Error("Could not save"));
  await tick();
  assert.equal(dialog().querySelector('[role="alert"]').textContent, "Could not save");
  assert.equal(input().value, "  New title  ");
  assert.equal(save().disabled, false);

  request = Promise.withResolvers();
  save().click();
  request.resolve();
  await tick();
  assert.deepEqual(calls, [calls[0], calls[0]]);
  assert.deepEqual(refreshes, ["node-b"]);
  assert.equal(dialog(), null);
});
