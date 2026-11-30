import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";

function compileComponent(path, modules) {
  const source = readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
  const script = compileScript(parse(source, { filename: path }).descriptor, { id: path, inlineTemplate: true });
  const code = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  new Function("require", "exports", code)(key => {
    assert.ok(modules[key], `Unexpected import ${key}`);
    return modules[key];
  }, exports);
  return exports.default;
}

test("resource plus separates opening the home from the delayed resource menu", async (context) => {
  const { window } = new JSDOM('<main id="app"></main><input id="outside">', { pretendToBeVisual: true });
  for (const key of ["window", "document", "Document", "ShadowRoot", "Node", "NodeFilter", "Element", "HTMLElement", "SVGElement", "MutationObserver", "CustomEvent", "Event", "MouseEvent", "KeyboardEvent"]) {
    globalThis[key] = window[key];
  }
  for (const key of ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[key] = window[key].bind(window);
  class LayoutObserver { observe() {} unobserve() {} disconnect() {} }
  window.ResizeObserver = globalThis.ResizeObserver = LayoutObserver;
  const vue = await import("vue");
  const reka = await import("reka-ui");
  const { clsx } = await import("clsx");
  const stub = tag => ({ setup: (_, { slots }) => () => vue.h(tag, slots.default?.()) });
  const modules = {
    vue, "reka-ui": reka,
    "@lucide/vue": await import("@lucide/vue"), "@vueuse/core": await import("@vueuse/core"), "@/lib/utils": { cn: clsx },
    "../../../components/ui/button": { Button: stub("button") },
    "../../../components/ui/scroll-area": { ScrollArea: stub("div") },
  };
  modules["../../../components/ui/tooltip"] = {
    Tooltip: compileComponent("components/ui/tooltip/Tooltip.vue", modules),
    TooltipContent: compileComponent("components/ui/tooltip/TooltipContent.vue", modules),
    TooltipProvider: compileComponent("components/ui/tooltip/TooltipProvider.vue", modules),
    TooltipTrigger: compileComponent("components/ui/tooltip/TooltipTrigger.vue", modules),
  };
  modules["../../../components/ui/dropdown-menu"] = {
    DropdownMenu: compileComponent("components/ui/dropdown-menu/DropdownMenu.vue", modules),
    DropdownMenuTrigger: compileComponent("components/ui/dropdown-menu/DropdownMenuTrigger.vue", modules),
    DropdownMenuContent: compileComponent("components/ui/dropdown-menu/DropdownMenuContent.vue", modules),
  };
  const AddMenu = compileComponent("apps/control-plane/story/StoryResourceAddMenu.vue", modules);
  const actions = [];
  const contextKey = vue.ref("session-one");
  const expanded = vue.ref(false);
  const errors = [];
  const app = vue.createApp({ setup: () => () => vue.h(AddMenu, {
    label: "New tab", closeLabel: "Close tab", disabled: false, contextKey: contextKey.value, expanded: expanded.value,
    onHome: () => actions.push("home"),
    onCloseHome: () => { actions.push("close-home"); expanded.value = false; },
  }, { default: () => vue.h(reka.DropdownMenuItem, { onSelect: () => actions.push("files") }, () => "Files") }) });
  app.config.errorHandler = error => errors.push(error);
  app.mount("#app");
  context.after(() => { app.unmount(); window.close(); });

  const trigger = document.querySelector("#app button");
  const outside = document.querySelector("#outside");
  const menu = () => document.querySelector('[role="menu"]');
  const keydown = key => trigger.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const pointer = (target, type, pointerType = "mouse") => target.dispatchEvent(Object.assign(new window.Event(type), { pointerType }));

  trigger.click();
  await vue.nextTick();
  assert.deepEqual(actions, ["home"]);
  assert.equal(menu(), null);

  outside.focus();
  pointer(trigger, "pointerenter");
  await wait(240);
  assert.equal(menu(), null);
  await wait(800);
  assert.ok(menu()?.closest("body > [data-reka-popper-content-wrapper]"), errors.join("\n"));

  pointer(trigger, "pointerleave");
  pointer(menu().querySelector(".app-launch-menu-scroll"), "pointerenter");
  await wait(250);
  assert.ok(menu());
  menu().querySelector('[role="menuitem"]').click();
  await wait(10);
  assert.deepEqual(actions, ["home", "files"]);
  assert.equal(menu(), null);
  assert.equal(document.activeElement, outside);

  trigger.focus();
  keydown("ArrowDown");
  await vue.nextTick();
  assert.ok(menu());
  trigger.click();
  await wait(10);
  assert.deepEqual(actions, ["home", "files", "home"]);
  assert.equal(menu(), null);

  assert.equal(keydown("Enter"), true);
  trigger.click();
  await vue.nextTick();
  assert.deepEqual(actions, ["home", "files", "home", "home"]);
  assert.equal(menu(), null);

  pointer(trigger, "pointerenter");
  contextKey.value = "session-two";
  await wait(1040);
  assert.equal(menu(), null);

  expanded.value = true;
  await vue.nextTick();
  const homeTab = document.querySelector('[role="tab"]');
  assert.ok(homeTab);
  assert.equal(homeTab.getAttribute("aria-selected"), "true");
  assert.match(homeTab.textContent, /New tab/);
  pointer(homeTab, "pointerenter");
  await wait(1040);
  assert.equal(menu(), null);
  const close = homeTab.querySelector(".session-tab-close");
  assert.ok(close);
  close.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
  await vue.nextTick();
  assert.deepEqual(actions, ["home", "files", "home", "home", "close-home"]);
  assert.equal(homeTab.getAttribute("aria-hidden"), "true");
  assert.equal(homeTab.getAttribute("aria-selected"), "false");
  assert.ok(document.querySelector(".story-resource-header-action"));
  assert.equal(menu(), null);
  assert.deepEqual(errors, []);
});
