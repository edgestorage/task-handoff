import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";
import { instances } from "../src/i18n/locales/zh-CN/instances.ts";
import { navigation } from "../src/i18n/locales/zh-CN/navigation.ts";

const source = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

function component(filename, modules) {
  const script = compileScript(parse(source(filename), { filename }).descriptor, { id: filename, inlineTemplate: true });
  const code = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  new Function("require", "exports", code)((key) => {
    assert.ok(modules[key], `Unexpected import ${key}`);
    return modules[key];
  }, exports);
  return exports.default;
}

test("the topbar switcher separates row selection from mouse and keyboard instance actions", async (context) => {
  const { window } = new JSDOM('<main id="app"></main>', { pretendToBeVisual: true, url: "http://localhost" });
  window.DOMRect = class {
    constructor(left, top) {
      Object.assign(this, { left, top, right: left, bottom: top, x: left, y: top, width: 0, height: 0 });
    }
  };
  for (const key of ["window", "document", "Document", "ShadowRoot", "Node", "NodeFilter", "Element", "HTMLElement", "SVGElement", "MutationObserver", "CustomEvent", "Event", "MouseEvent", "KeyboardEvent", "HTMLInputElement", "DOMRect"]) globalThis[key] = window[key];
  for (const key of ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[key] = window[key].bind(window);
  window.ResizeObserver = globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  const vue = await import("vue");
  const reka = await import("reka-ui");
  const i18n = await import("vue-i18n");
  const vueUse = await import("@vueuse/core");
  const ScrollArea = { setup: (_, { slots }) => () => vue.h("div", slots.default?.()) };
  const modules = {
    vue, "vue-i18n": i18n, "reka-ui": reka, "@vueuse/core": vueUse,
    "@lucide/vue": await import("@lucide/vue"),
    "@/lib/utils": { cn: (await import("clsx")).clsx },
    "@/lib/browserGuestDismissal": await import("../src/lib/browserGuestDismissal.ts"),
    "../../../components/ui/scroll-area": { ScrollArea },
    "../../../components/ui/context-menu": reka,
    "../useInstanceStatus": await import("../src/apps/control-plane/useInstanceStatus.ts"),
    "../instanceConfigSync": await import("../src/apps/control-plane/instanceConfigSync.ts"),
  };
  const dropdown = Object.fromEntries(["", "Content", "Item", "Label", "Trigger", "Separator"].map((suffix) => {
    const name = `DropdownMenu${suffix}`;
    return [name, component(`components/ui/dropdown-menu/${name}.vue`, modules)];
  }));
  modules["../../../components/ui/dropdown-menu"] = dropdown;
  modules["./InstanceActionMenuItems.vue"] = component("apps/control-plane/instance-list/InstanceActionMenuItems.vue", modules);
  const InstanceSwitcherMenuContent = component("apps/control-plane/instance-list/InstanceSwitcherMenuContent.vue", modules);
  const workbench = source("apps/control-plane/ControlPlaneWorkbench.vue");
  assert.equal(workbench.match(/<InstanceSwitcherMenu \/>/g).length, 2);
  const definition = workbench.match(/<DefineInstanceSwitcherMenu>[\s\S]*?<\/DefineInstanceSwitcherMenu>/)[0];
  const [DefineInstanceSwitcherMenu, InstanceSwitcherMenu] = vueUse.createReusableTemplate();
  const active = { id: "active", name: "TestDocker", status: "running", runtime: { type: "docker" } };
  const other = { id: "other", name: "Other", status: "running", runtime: { type: "local" } };
  const entries = vue.ref([active, other]);
  const board = vue.ref([active, other]);
  const open = vue.ref(true);
  const calls = [];
  const app = vue.createApp({
    components: { ...dropdown, DefineInstanceSwitcherMenu, InstanceSwitcherMenu, InstanceSwitcherMenuContent, ScrollArea, Check: () => null, ConnectionStatusIcon: () => null },
    template: `${definition}<DropdownMenu v-model:open="instanceSwitcherOpen"><DropdownMenuTrigger>Switch</DropdownMenuTrigger><InstanceSwitcherMenu /></DropdownMenu>`,
    setup: () => ({
      t: i18n.useI18n().t, instanceSwitcherOpen: open, selectedInstanceId: active.id,
      switcherInstances: entries, sortedInstances: board, switcherGroupedByNode: true, switcherMenuGroupCount: 1,
      switcherInstanceGroups: vue.computed(() => [{ key: "node", label: "Local Node", instances: entries.value }]),
      switcherInstanceName: (entry) => entry.name,
      settingsInstanceActionMenu: { activeActionLabel: (_, __, idle) => idle, aiSessionCount: () => 0, isClosingAllSessions: () => false, isInstanceActionBusy: () => false, canExportConfig: () => true },
      handleInstanceContextMenuCommand: ({ command, instance }) => calls.push([command, instance.id, instance.name]),
      openInstanceWindow: (entry) => calls.push(["window", entry.id]),
      selectInstance: (id) => calls.push(["select", id]),
      updateInstanceSwitcherOpen: (value) => { open.value = value; },
    }),
  });
  app.use(i18n.createI18n({ legacy: false, locale: "zh-CN", messages: { "zh-CN": { instances, navigation } } }));
  app.mount("#app");
  context.after(() => { app.unmount(); window.close(); });
  const rows = () => [...document.querySelectorAll('[role="menuitem"]')];
  const reopen = async () => {
    open.value = true;
    await flush();
    assert.equal(rows()[0].getAttribute("aria-current"), "true");
  };
  const showActions = async (event = new MouseEvent("contextmenu", { button: 2, clientX: 120, clientY: 60, bubbles: true, cancelable: true })) => {
    await reopen();
    rows()[1].focus();
    rows()[1].dispatchEvent(event);
    await flush();
    assert.equal(event.defaultPrevented, true);
    assert.equal(document.querySelector(".switcher-action-title")?.textContent, other.name);
    assert.equal(document.activeElement, rows()[0]);
  };
  await showActions();
  rows()[0].dispatchEvent(new MouseEvent("pointerup", { button: 2, bubbles: true, cancelable: true }));
  await flush();
  assert.deepEqual(calls, []);
  assert.ok(rows().find((row) => row.textContent === instances.actions.closeAllSessions).hasAttribute("data-disabled"));
  board.value = [active, { ...other, name: "Updated" }];
  await flush();
  rows().find((row) => row.textContent === navigation.settings).click();
  await flush();
  assert.deepEqual(calls, [[{ type: "open-settings" }, other.id, "Updated"]]);
  assert.equal(open.value, false);
  await showActions(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }));
  document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await flush();
  assert.equal(open.value, false);
  assert.equal(calls.length, 1);
  await reopen();
  rows()[1].click();
  await flush();
  assert.deepEqual(calls.at(-1), ["select", other.id]);
  await reopen();
  rows()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await flush();
  assert.deepEqual(calls.at(-1), ["select", active.id]);
  board.value = [active];
  await showActions(new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true, cancelable: true }));
  assert.deepEqual(rows().map((row) => row.textContent), [instances.window.openInNewWindow]);
  rows()[0].click();
  await flush();
  assert.deepEqual(calls.at(-1), ["window", other.id]);
  await showActions();
  entries.value = [active];
  await flush();
  assert.equal(open.value, false);
  assert.equal(calls.length, 4);
});
