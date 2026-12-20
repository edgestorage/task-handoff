import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";

const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', {
  pretendToBeVisual: true,
  url: "https://panel.example/",
});
const { window } = dom;
for (const key of [
  "window", "document", "Document", "DocumentFragment", "ShadowRoot", "Node", "NodeFilter",
  "Element", "HTMLElement", "HTMLInputElement", "SVGElement", "MutationObserver", "CustomEvent",
  "Event", "FocusEvent", "MouseEvent", "KeyboardEvent", "Storage", "StorageEvent",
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
const vueuse = await import("@vueuse/core");
const dockPosition = await import("../src/apps/control-plane/ai-board/aiBoardDockPosition.ts");
const browserGuestDismissal = await import("../src/lib/browserGuestDismissal.ts");

after(() => {
  dom.window.close();
});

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

function stub(tag) {
  return { setup: (_, { slots }) => () => vue.h(tag, slots.default?.()) };
}

const FloatingDockFrame = compileComponent("apps/control-plane/ai-board/FloatingDockFrame.vue", {
  vue,
  "@vueuse/core": vueuse,
  "vue-i18n": { useI18n: () => ({ t: key => key }) },
  "@lucide/vue": { ChevronDown: stub("span"), ChevronUp: stub("span"), Minus: stub("span") },
  "../../../components/ui/tooltip": { TooltipProvider: stub("div") },
  "../FloatingPanelMinimizer.vue": { render: () => vue.h("div") },
  "./aiBoardDockPosition": dockPosition,
});

function mountDock() {
  document.body.innerHTML = [
    '<div id="app"></div>',
    '<button id="outside">Outside</button>',
    '<form data-floating-dock-dismiss-focus><input id="address-input" /></form>',
    '<div data-reka-popper-content-wrapper><button id="overlay-target">Overlay</button></div>',
    '<webview id="guest"></webview>',
  ].join("");
  const mode = vue.ref("expanded");
  const errors = [];
  const app = vue.createApp({
    setup: () => () => vue.h(FloatingDockFrame, {
      mode: mode.value,
      "onUpdate:mode": value => { mode.value = value; },
      label: "Dock",
      minimizedTitle: "Dock title",
      targetKey: "session-a",
    }, {
      default: () => vue.h("div", { id: "dock-content" }, [
        vue.h("button", { id: "dock-button" }, "Dock button"),
        vue.h("div", { id: "composer-input", class: "ai-session-composer__input", tabindex: "0" }, "Composer"),
      ]),
    }),
  });
  app.config.errorHandler = error => errors.push(error);
  app.mount("#app");
  return { app, mode, errors };
}

async function settle() {
  await vue.nextTick();
  await vue.nextTick();
}

function focusOut(target, relatedTarget) {
  target.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true, relatedTarget }));
}

test("programmatic webview focus and other non-address focus transfers keep an expanded dock open", async () => {
  const { app, mode, errors } = mountDock();
  try {
    await settle();
    assert.deepEqual(errors, []);
    const dock = document.querySelector(".ai-board-floating-dock");
    const dockButton = document.getElementById("dock-button");
    assert.equal(mode.value, "expanded");
    assert.equal(dock.getAttribute("data-mode"), "expanded");

    focusOut(dockButton, document.getElementById("guest"));
    focusOut(dockButton, null);
    focusOut(dockButton, document.getElementById("outside"));
    focusOut(dockButton, document.getElementById("overlay-target"));
    await settle();
    assert.equal(mode.value, "expanded");

    focusOut(dockButton, document.getElementById("address-input"));
    await settle();
    assert.equal(mode.value, "composer");
    assert.equal(dock.getAttribute("data-mode"), "composer");
  } finally {
    app.unmount();
  }
});

test("pointer dismissal handles outside clicks and Electron browser-guest clicks without collapsing internal interactions", async () => {
  const { app, mode, errors } = mountDock();
  try {
    await settle();
    assert.deepEqual(errors, []);
    const dockButton = document.getElementById("dock-button");

    dockButton.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    await settle();
    assert.equal(mode.value, "expanded");

    document.getElementById("outside").dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    await settle();
    assert.equal(mode.value, "composer");

    mode.value = "expanded";
    await settle();
    assert.equal(browserGuestDismissal.dismissHostFloatingLayersForBrowserGuest(document), true);
    await settle();
    assert.equal(mode.value, "composer");

    document.getElementById("composer-input").dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
    await settle();
    assert.equal(mode.value, "expanded");
  } finally {
    app.unmount();
  }
});
