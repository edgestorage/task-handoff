import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";

test("the archive trigger toggles only archived rows and disappears when the archive is empty", async (context) => {
  const { window } = new JSDOM('<main id="app"></main>', { pretendToBeVisual: true });
  for (const key of ["window", "document", "Document", "Node", "Element", "HTMLElement", "SVGElement", "MutationObserver", "CustomEvent", "Event"]) {
    globalThis[key] = window[key];
  }
  for (const key of ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[key] = window[key].bind(window);
  const vue = await import("vue");
  const modules = {
    vue,
    "reka-ui": await import("reka-ui"),
    "@lucide/vue": await import("@lucide/vue"),
    "vue-i18n": { useI18n: () => ({ t: key => key }) },
    "./storySort": await import("../src/apps/control-plane/story/storySort.ts"),
  };
  function compile(filename) {
    const source = readFileSync(new URL(`../src/${filename}`, import.meta.url), "utf8");
    const script = compileScript(parse(source, { filename }).descriptor, { id: filename, inlineTemplate: true });
    const code = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
    const exports = {};
    new Function("require", "exports", code)(key => modules[key], exports);
    return exports.default;
  }
  modules["../../../components/ui/collapsible"] = Object.fromEntries(
    ["Collapsible", "CollapsibleTrigger", "CollapsibleContent"].map(name => [name, compile(`components/ui/collapsible/${name}.vue`)]),
  );
  const Groups = compile("apps/control-plane/story/StoryTreeGroups.vue");
  const active = [{ id: "one", ownerNodeId: "node" }];
  const archived = vue.ref([{ id: "two", ownerNodeId: "node", archivedAt: "2026-01-01" }]);
  const open = vue.ref(false);
  const app = vue.createApp({ render: () => vue.h(Groups, {
    active, archived: archived.value, open: open.value, "onUpdate:open": value => { open.value = value; },
  }, { default: ({ story }) => vue.h("div", { id: story.id }, story.id) }) });
  app.mount("#app");
  context.after(() => { app.unmount(); window.close(); });

  const first = document.querySelector("#one");
  const trigger = document.querySelector("button");
  assert.ok(first);
  assert.equal(trigger.textContent.trim(), "stories.archived");
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(document.querySelector("#two"), null);
  trigger.click();
  await vue.nextTick();
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.ok(document.querySelector("#two"));
  trigger.click();
  await vue.nextTick();
  assert.equal(document.querySelector("#two"), null);
  assert.equal(document.querySelector("#one"), first);
  archived.value = [];
  await vue.nextTick();
  assert.equal(document.querySelector("button"), null);
});
