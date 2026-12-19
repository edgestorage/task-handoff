import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";

const dom = new JSDOM('<!doctype html><html><body><div id="app"></div><button id="outside">Outside</button></body></html>', {
  pretendToBeVisual: true,
  url: "https://panel.example/",
});
const { window } = dom;
for (const key of [
  "window", "document", "Document", "DocumentFragment", "ShadowRoot", "Node", "NodeFilter", "Element",
  "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "SVGElement", "MutationObserver", "CustomEvent",
  "Event", "MouseEvent", "KeyboardEvent", "Storage", "StorageEvent",
]) {
  if (window[key] !== undefined) globalThis[key] = window[key];
}
for (const key of ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) {
  globalThis[key] = window[key].bind(window);
}
class LayoutObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
window.ResizeObserver = globalThis.ResizeObserver = LayoutObserver;

const vue = await import("vue");
const reka = await import("reka-ui");
const utils = await import("../src/lib/utils.ts");
const browserGuestDismissal = await import("../src/lib/browserGuestDismissal.ts");
const vueuse = await import("@vueuse/core");

after(() => {
  dom.window.close();
});

const commonModules = {
  vue,
  "reka-ui": reka,
  "@vueuse/core": vueuse,
  "@/lib/utils": utils,
  "@/lib/browserGuestDismissal": browserGuestDismissal,
};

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

async function settle(ms = 25) {
  await vue.nextTick();
  await new Promise(resolve => setTimeout(resolve, ms));
  await vue.nextTick();
}

function resetDom() {
  document.body.innerHTML = '<div id="app"></div><button id="outside">Outside</button>';
}

test("browser guest outside pointerdown is marked and its Reka guard suppresses only guest close focus", () => {
  resetDom();
  const received = [];
  const capture = event => received.push(event);
  document.body.addEventListener("pointerdown", capture);
  try {
    assert.equal(browserGuestDismissal.dismissHostFloatingLayersForBrowserGuest(document), true);
  } finally {
    document.body.removeEventListener("pointerdown", capture);
  }
  assert.equal(received.length, 1);
  const [pointerEvent] = received;
  assert.equal(pointerEvent.type, "pointerdown");
  assert.equal(pointerEvent.bubbles, true);
  assert.equal(pointerEvent.cancelable, true);
  assert.equal(browserGuestDismissal.isBrowserGuestDismissalEvent(pointerEvent), true);
  assert.equal(
    browserGuestDismissal.isBrowserGuestDismissalEvent(new window.CustomEvent("interactOutside", { detail: { originalEvent: pointerEvent } })),
    true,
  );
  assert.equal(
    browserGuestDismissal.isBrowserGuestDismissalEvent(new window.MouseEvent("pointerdown", { bubbles: true, cancelable: true })),
    false,
  );

  const guard = browserGuestDismissal.createRekaBrowserGuestDismissalGuard();
  let forwardedInteract = 0;
  let forwardedClose = 0;
  const merged = browserGuestDismissal.withRekaBrowserGuestDismissal({
    onInteractOutside: () => { forwardedInteract += 1; },
    onCloseAutoFocus: () => { forwardedClose += 1; },
  }, guard, "onInteractOutside");
  merged.onInteractOutside(new window.CustomEvent("interactOutside", {
    cancelable: true,
    detail: { originalEvent: pointerEvent },
  }));
  assert.equal(forwardedInteract, 1);
  const guestCloseEvent = new window.CustomEvent("closeAutoFocus", { cancelable: true });
  merged.onCloseAutoFocus(guestCloseEvent);
  assert.equal(guestCloseEvent.defaultPrevented, true);
  assert.equal(forwardedClose, 0);

  const hostCloseEvent = new window.CustomEvent("closeAutoFocus", { cancelable: true });
  merged.onCloseAutoFocus(hostCloseEvent);
  assert.equal(hostCloseEvent.defaultPrevented, false);
  assert.equal(forwardedClose, 1);

  const preventedGuard = browserGuestDismissal.createRekaBrowserGuestDismissalGuard();
  const preventedEvent = new window.CustomEvent("interactOutside", {
    cancelable: true,
    detail: { originalEvent: pointerEvent },
  });
  preventedEvent.preventDefault();
  preventedGuard.handleOutsideInteraction(preventedEvent);
  assert.equal(preventedGuard.shouldSuppressCloseAutoFocus(), false);
});

test("browser guest pointerdown closes Reka dropdown menus without restoring trigger focus", async () => {
  resetDom();
  const DropdownMenuContent = compileComponent("components/ui/dropdown-menu/DropdownMenuContent.vue", commonModules);
  const open = vue.ref(false);
  let parentCloseAutoFocusCalls = 0;
  const app = vue.createApp({
    setup: () => () => vue.h(reka.DropdownMenuRoot, {
      open: open.value,
      "onUpdate:open": value => { open.value = value; },
    }, {
      default: () => [
        vue.h(reka.DropdownMenuTrigger, null, { default: () => "Open" }),
        vue.h(reka.DropdownMenuPortal, null, {
          default: () => open.value
            ? vue.h(DropdownMenuContent, {
              onCloseAutoFocus: () => { parentCloseAutoFocusCalls += 1; },
            }, { default: () => vue.h(reka.DropdownMenuItem, null, { default: () => "Item" }) })
            : null,
        }),
      ],
    }),
  });
  app.mount("#app");
  try {
    const trigger = document.querySelector("#app button");
    let triggerFocusCalls = 0;
    trigger.addEventListener("focus", () => { triggerFocusCalls += 1; });
    trigger.focus();
    open.value = true;
    await settle();
    assert.equal(open.value, true);
    assert.ok(document.querySelector('[role="menu"]'));

    triggerFocusCalls = 0;
    browserGuestDismissal.dismissHostFloatingLayersForBrowserGuest(document);
    await settle();
    assert.equal(open.value, false);
    assert.equal(document.querySelector('[role="menu"]'), null);
    assert.equal(parentCloseAutoFocusCalls, 0);
    assert.equal(triggerFocusCalls, 0);

    open.value = true;
    await settle();
    assert.equal(open.value, true);
    document.body.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    await settle();
    assert.equal(open.value, false);
    assert.equal(parentCloseAutoFocusCalls, 1);
    assert.equal(triggerFocusCalls, 1);
  } finally {
    app.unmount();
  }
});

test("browser guest pointerdown closes Reka context menus without restoring trigger focus", async () => {
  resetDom();
  const ContextMenuContent = compileComponent("components/ui/context-menu/ContextMenuContent.vue", commonModules);
  let parentCloseAutoFocusCalls = 0;
  const app = vue.createApp({
    setup: () => () => vue.h(reka.ContextMenuRoot, null, {
      default: () => [
        vue.h(reka.ContextMenuTrigger, { as: "div", style: "width:120px;height:40px" }, { default: () => "Area" }),
        vue.h(reka.ContextMenuPortal, null, {
          default: () => vue.h(ContextMenuContent, {
            onCloseAutoFocus: () => { parentCloseAutoFocusCalls += 1; },
          }, { default: () => vue.h(reka.ContextMenuItem, null, { default: () => "Item" }) }),
        }),
      ],
    }),
  });
  app.mount("#app");
  try {
    const trigger = document.querySelector("#app > div");
    let triggerFocusCalls = 0;
    trigger.addEventListener("focus", () => { triggerFocusCalls += 1; });
    trigger.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
    await settle();
    assert.ok(document.querySelector('[role="menu"]'));

    triggerFocusCalls = 0;
    browserGuestDismissal.dismissHostFloatingLayersForBrowserGuest(document);
    await settle();
    assert.equal(document.querySelector('[role="menu"]'), null);
    assert.equal(parentCloseAutoFocusCalls, 0);
    assert.equal(triggerFocusCalls, 0);
  } finally {
    app.unmount();
  }
});

test("browser guest pointerdown closes Reka select menus without restoring trigger focus", async () => {
  resetDom();
  const stub = tag => ({ setup: (_, { slots }) => () => vue.h(tag, slots.default?.()) });
  const SelectContent = compileComponent("components/ui/select/SelectContent.vue", {
    ...commonModules,
    ".": { SelectScrollDownButton: stub("div"), SelectScrollUpButton: stub("div") },
  });
  const open = vue.ref(false);
  let parentCloseAutoFocusCalls = 0;
  const app = vue.createApp({
    setup: () => () => vue.h(reka.SelectRoot, {
      open: open.value,
      "onUpdate:open": value => { open.value = value; },
      modelValue: "",
    }, {
      default: () => [
        vue.h(reka.SelectTrigger, null, { default: () => "Choose" }),
        vue.h(reka.SelectPortal, null, {
          default: () => open.value
            ? vue.h(SelectContent, {
              onCloseAutoFocus: () => { parentCloseAutoFocusCalls += 1; },
            }, { default: () => vue.h(reka.SelectItem, { value: "a" }, { default: () => "A" }) })
            : null,
        }),
      ],
    }),
  });
  app.mount("#app");
  try {
    const trigger = document.querySelector("#app button");
    let triggerFocusCalls = 0;
    trigger.addEventListener("focus", () => { triggerFocusCalls += 1; });
    open.value = true;
    await settle();
    assert.ok(document.querySelector('[role="listbox"]'));

    triggerFocusCalls = 0;
    browserGuestDismissal.dismissHostFloatingLayersForBrowserGuest(document);
    await settle();
    assert.equal(open.value, false);
    assert.equal(document.querySelector('[role="listbox"]'), null);
    assert.equal(parentCloseAutoFocusCalls, 0);
    assert.equal(triggerFocusCalls, 0);
  } finally {
    app.unmount();
  }
});
