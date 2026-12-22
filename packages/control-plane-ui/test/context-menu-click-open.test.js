import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { openContextMenuOnClick } from "../src/components/ui/context-menu/openContextMenuOnClick.ts";

test("context menu click helper forwards the click point as a contextmenu event", () => {
  const { window } = new JSDOM('<button id="target">Target</button>');
  const previous = { HTMLElement: globalThis.HTMLElement, MouseEvent: globalThis.MouseEvent };
  globalThis.HTMLElement = window.HTMLElement;
  globalThis.MouseEvent = window.MouseEvent;
  try {
    const button = window.document.getElementById("target");
    button.getBoundingClientRect = () => ({ left: 10, top: 20, width: 80, height: 30, right: 90, bottom: 50, x: 10, y: 20, toJSON() {} });
    const events = [];
    button.addEventListener("contextmenu", (event) => events.push({ x: event.clientX, y: event.clientY, bubbles: event.bubbles, cancelable: event.cancelable }));
    button.addEventListener("click", openContextMenuOnClick);

    button.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1, clientX: 42, clientY: 64 }));
    button.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ctrlKey: true, clientX: 1, clientY: 2 }));
    button.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 0 }));

    assert.deepEqual(events, [
      { x: 42, y: 64, bubbles: true, cancelable: true },
      { x: 50, y: 50, bubbles: true, cancelable: true },
    ]);
  } finally {
    globalThis.HTMLElement = previous.HTMLElement;
    globalThis.MouseEvent = previous.MouseEvent;
  }
});

test("clicking a button inside a row opens the same menu as right clicking the row", async (context) => {
  const { window } = new JSDOM('<main id="app"></main>', { pretendToBeVisual: true, url: "https://panel.example/" });
  for (const key of ["window", "document", "Document", "ShadowRoot", "Node", "NodeFilter", "Element", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLButtonElement", "SVGElement", "MutationObserver", "CustomEvent", "Event", "MouseEvent", "KeyboardEvent", "Storage", "StorageEvent"]) {
    globalThis[key] = window[key];
  }
  for (const key of ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[key] = window[key].bind(window);
  class LayoutObserver { observe() {} unobserve() {} disconnect() {} }
  window.ResizeObserver = globalThis.ResizeObserver = LayoutObserver;

  const vue = await import("vue");
  const reka = await import("reka-ui");
  const selected = [];
  const app = vue.createApp({
    setup: () => () => vue.h(reka.ContextMenuRoot, null, {
      default: () => [
        vue.h(reka.ContextMenuTrigger, { asChild: true }, {
          default: () => vue.h("article", [vue.h("button", { type: "button", onClick: openContextMenuOnClick }, "Target")]),
        }),
        vue.h(reka.ContextMenuContent, null, {
          default: () => vue.h(reka.ContextMenuItem, { onSelect: () => selected.push("copy") }, { default: () => "Copy" }),
        }),
      ],
    }),
  });
  app.mount("#app");
  context.after(() => { app.unmount(); window.close(); });

  const settle = async () => { await vue.nextTick(); await new Promise(resolve => setTimeout(resolve, 0)); await vue.nextTick(); };
  const button = document.querySelector("button");
  button.getBoundingClientRect = () => ({ left: 10, top: 20, width: 80, height: 30, right: 90, bottom: 50, x: 10, y: 20, toJSON() {} });

  button.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1, clientX: 42, clientY: 64 }));
  await settle();
  let menu = document.querySelector('[role="menu"]');
  assert.ok(menu);
  assert.equal(menu.textContent?.trim(), "Copy");

  menu.querySelector('[role="menuitem"]').click();
  await settle();
  assert.deepEqual(selected, ["copy"]);
  assert.equal(document.querySelector('[role="menu"]'), null);

  document.querySelector("article").dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: 42, clientY: 64 }));
  await settle();
  menu = document.querySelector('[role="menu"]');
  assert.ok(menu);
  assert.equal(menu.textContent?.trim(), "Copy");

  menu.querySelector('[role="menuitem"]').click();
  await settle();
  button.focus();
  button.click();
  await settle();
  assert.equal(document.querySelector('[role="menu"]')?.textContent?.trim(), "Copy");
});
