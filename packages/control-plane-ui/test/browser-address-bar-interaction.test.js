import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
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

test("the address bar portals local suggestions and keeps focus for keyboard selection", async (context) => {
  const { window } = new JSDOM('<main id="app"></main><button id="outside">Outside</button>', { pretendToBeVisual: true, url: "https://panel.example/" });
  for (const key of ["window", "document", "Document", "ShadowRoot", "Node", "NodeFilter", "Element", "HTMLElement", "HTMLInputElement", "SVGElement", "MutationObserver", "CustomEvent", "Event", "MouseEvent", "KeyboardEvent", "Storage", "StorageEvent"]) {
    globalThis[key] = window[key];
  }
  for (const key of ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[key] = window[key].bind(window);
  class LayoutObserver { observe() {} unobserve() {} disconnect() {} }
  window.ResizeObserver = globalThis.ResizeObserver = LayoutObserver;

  const vue = await import("vue");
  const reka = await import("reka-ui");
  const i18n = await import("vue-i18n");
  const utils = await import("../src/lib/utils.ts");
  const browserGuestDismissal = await import("../src/lib/browserGuestDismissal.ts");
  const stub = tag => ({ setup: (_, { slots }) => () => vue.h(tag, slots.default?.()) });
  const modules = {
    vue, "reka-ui": reka, "vue-i18n": i18n, "@/lib/utils": utils, "@/lib/browserGuestDismissal": browserGuestDismissal,
    "@vueuse/core": await import("@vueuse/core"), "@lucide/vue": await import("@lucide/vue"),
    "../../../components/ui/button": { Button: stub("button") },
    "../../../components/ui/scroll-area": { ScrollArea: stub("div") },
    "./browserAddressSuggestions": await import("../src/apps/control-plane/instance-detail/browserAddressSuggestions.ts"),
    "./browserPreferences": await import("../src/apps/control-plane/instance-detail/browserPreferences.ts"),
    "./browserFavicon.ts": await import("../src/apps/control-plane/shared/browserFavicon.ts"),
  };
  modules["../shared/BrowserTabIcon.vue"] = compileComponent("apps/control-plane/shared/BrowserTabIcon.vue", modules);
  modules["../../../components/ui/input"] = { Input: compileComponent("components/ui/input/Input.vue", modules) };
  modules["../../../components/ui/popover"] = {
    Popover: reka.PopoverRoot, PopoverAnchor: reka.PopoverAnchor,
    PopoverContent: compileComponent("components/ui/popover/PopoverContent.vue", modules),
  };
  const AddressBar = compileComponent("apps/control-plane/instance-detail/BrowserAddressBar.vue", modules);
  const address = vue.ref("");
  const inactive = vue.ref(false);
  const opened = [];
  const pinned = [{ id: "docs", name: "Project docs", url: "https://docs.example.com/" }];
  const recent = [{ title: "Build dashboard", url: "https://builds.example.com/", visitedAt: 1, faviconDataUrl: "data:image/png;base64,AAAA" }];
  const errors = [];
  const app = vue.createApp({ setup: () => () => vue.h(AddressBar, {
    home: true, pinned, recent, inactive: inactive.value, modelValue: address.value,
    "onUpdate:modelValue": value => { address.value = value; },
    onSubmit: url => { opened.push(url); },
  }, { trailing: () => vue.h("button", { type: "button", id: "bookmark" }) }) });
  app.config.errorHandler = error => errors.push(error);
  app.use(i18n.createI18n({ legacy: false, locale: "en", messages: { en: {
    sessions: { browser: { address: "Address" } }, stories: { resources: { addressPlaceholder: "Enter address" } }, common: { actions: { open: "Open" } },
  } } }));
  app.mount("#app");
  context.after(() => { app.unmount(); window.close(); });
  assert.deepEqual(errors, []);

  const settle = async () => { await vue.nextTick(); await new Promise(resolve => setTimeout(resolve, 0)); await vue.nextTick(); };
  const input = document.querySelector('input[role="combobox"]');
  assert.equal(input.form.hasAttribute("data-floating-dock-dismiss-focus"), true);
  const options = () => [...document.querySelectorAll('[role="option"]')];
  const keydown = key => input.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const submit = () => input.form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  const type = value => {
    input.value = value;
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  };

  input.focus();
  await settle();
  assert.equal(input.getAttribute("aria-expanded"), "true");
  const list = document.getElementById(input.getAttribute("aria-controls"));
  assert.ok(list.closest("body > [data-reka-popper-content-wrapper]"));
  const popover = list.closest('[role="dialog"]');
  assert.ok(popover);
  assert.ok(popover.classList.contains("w-[var(--reka-popover-trigger-width)]"));
  assert.ok(popover.classList.contains("max-w-[var(--reka-popover-content-available-width)]"));
  assert.ok(popover.classList.contains("p-1"));
  assert.equal(popover.classList.contains("w-72"), false);
  assert.equal(popover.classList.contains("p-4"), false);
  assert.deepEqual(options().map(option => option.querySelector("small").textContent), [pinned[0].url, recent[0].url]);
  assert.equal(options()[1].querySelector("img").src, recent[0].faviconDataUrl);
  assert.equal(document.activeElement, input);

  type("dashboard");
  await settle();
  assert.deepEqual(options().map(option => option.querySelector("small").textContent), ["https://www.google.com/search?q=dashboard", recent[0].url]);
  keydown("ArrowDown");
  await settle();
  assert.equal(input.getAttribute("aria-activedescendant"), options()[1].id);
  assert.equal(options()[1].getAttribute("aria-selected"), "true");
  submit();
  await settle();
  assert.deepEqual(opened, [recent[0].url]);
  assert.equal(input.getAttribute("aria-expanded"), "false");

  type("docs");
  await settle();
  keydown("Escape");
  await settle();
  assert.equal(input.getAttribute("aria-expanded"), "false");
  assert.equal(input.value, "docs");
  assert.equal(document.activeElement, input);

  keydown("ArrowUp");
  await settle();
  options().at(-1).click();
  await settle();
  assert.deepEqual(opened, [recent[0].url, pinned[0].url]);

  type("new.example.com");
  await settle();
  assert.equal(address.value, "new.example.com");
  assert.equal(keydown("Tab"), false);
  await settle();
  assert.equal(address.value, "https://new.example.com/");
  assert.equal(input.value, "https://new.example.com/");
  assert.equal(input.getAttribute("aria-expanded"), "false");
  assert.equal(keydown("Tab"), true);
  submit();
  await settle();
  assert.deepEqual(opened, [recent[0].url, pinned[0].url, "https://new.example.com/"]);

  type("docs");
  await settle();
  assert.equal(input.getAttribute("aria-expanded"), "true");
  browserGuestDismissal.dismissHostFloatingLayersForBrowserGuest(document);
  await settle();
  assert.equal(input.getAttribute("aria-expanded"), "false");
  assert.equal(input.value, "docs");

  input.blur();
  await settle();
  input.focus();
  await settle();
  assert.equal(input.getAttribute("aria-expanded"), "true");
  document.querySelector("#outside").focus();
  await settle();
  assert.equal(input.getAttribute("aria-expanded"), "false");

  input.focus();
  await settle();
  assert.equal(input.getAttribute("aria-expanded"), "true");
  inactive.value = true;
  await settle();
  assert.equal(input.getAttribute("aria-expanded"), "false");
  inactive.value = false;
  await settle();
  assert.equal(input.getAttribute("aria-expanded"), "false");
  assert.deepEqual(errors, []);

  type("not-submitted");
  await settle();
  assert.equal(input.getAttribute("aria-expanded"), "true");
  document.querySelector("#bookmark").focus();
  document.querySelector("#bookmark").click();
  await settle();
  assert.equal(input.getAttribute("aria-expanded"), "false");
  assert.equal(opened.length, 3);

  await context.test("downloads follow the current partition and stay accessible from More", async () => {
    const actions = [];
    let listener;
    let resolveList;
    const downloads = {
      list: () => new Promise(resolve => { resolveList = resolve; }),
      act: async (...args) => { actions.push(args); return true; },
      subscribe: (partition, callback) => {
        assert.equal(partition, "partition-one");
        listener = callback;
        return () => { listener = undefined; };
      },
    };
    const Tools = compileComponent("apps/control-plane/instance-detail/BrowserTools.vue", {
      ...modules,
      "../../../components/ui/popover": { ...modules["../../../components/ui/popover"], PopoverTrigger: reka.PopoverTrigger },
      "../../../components/ui/dropdown-menu": {
        DropdownMenu: reka.DropdownMenuRoot, DropdownMenuTrigger: reka.DropdownMenuTrigger, DropdownMenuItem: reka.DropdownMenuItem,
        DropdownMenuContent: compileComponent("components/ui/dropdown-menu/DropdownMenuContent.vue", modules),
      },
      "../../../components/ui/progress": { Progress: reka.ProgressRoot },
      "../../../lib/desktopBridge": { desktopBrowserDownloads: () => downloads },
      "../../../i18n/index.ts": { useControlPlaneLocale: () => ({ locale: vue.ref("en-US") }) },
      "../../../i18n/presentation.ts": await import("../src/i18n/presentation.ts"),
      "../useControlPlaneToasts": { showControlPlaneToast: assert.fail },
    });
    const { sessions } = await import("../src/i18n/locales/en-US/sessions.ts");
    const host = document.body.appendChild(document.createElement("div"));
    const tools = vue.createApp(Tools, { context: { contextId: "one", partition: "partition-one" }, deviceMode: false, deviceDisabled: false });
    tools.use(i18n.createI18n({ legacy: false, locale: "en", messages: { en: { sessions } } }));
    tools.config.errorHandler = error => errors.push(error);
    tools.mount(host);
    const trigger = () => host.querySelector(".download-trigger");
    assert.equal(trigger(), null);
    const item = { guid: "id", state: "progressing", filename: "report.csv", receivedBytes: 20, totalBytes: 100, bytesPerSecond: 10 };
    listener({ revision: 1, item });
    resolveList({ revision: 0, items: [] });
    await settle();
    assert.deepEqual(errors, []);
    trigger().click();
    await settle();
    assert.equal(document.querySelector('[role="progressbar"]').getAttribute("aria-valuenow"), "20");
    document.querySelector('[title="Pause download"]').click();
    assert.deepEqual(actions, [["one", "pause", "id"]]);
    listener({ revision: 2, item: { ...item, state: "paused" } });
    await settle();
    assert.ok(trigger());
    assert.ok(document.querySelector('[title="Resume download"]'));
    const completed = { ...item, state: "completed", receivedBytes: 100, bytesPerSecond: 0 };
    listener({ revision: 3, unreadRevision: 3, item: completed });
    await settle();
    assert.deepEqual(actions.at(-1), ["one", "markRead", 3]);
    listener({ revision: 4, unreadRevision: 0 });
    await settle();
    assert.equal(trigger(), null);
    assert.match(document.querySelector(".browser-downloads").textContent, /Completed/);
    browserGuestDismissal.dismissHostFloatingLayersForBrowserGuest(document);
    await settle();
    assert.equal(document.querySelector(".browser-downloads"), null);
    listener({ revision: 5, unreadRevision: 5, item: { ...completed, guid: "next" } });
    await settle();
    assert.ok(trigger());
    assert.equal(trigger().querySelector(".download-ring"), null);
    assert.equal(actions.length, 2);
    host.querySelector('[title="More"]').dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle();
    assert.equal(actions.length, 2);
    const options = [...document.querySelectorAll('[role="menuitem"]')];
    assert.deepEqual(options.map(option => option.textContent.trim()), ["Downloads", sessions.browser.deviceMode]);
    options[0].click();
    await settle();
    assert.deepEqual(actions.at(-1), ["one", "markRead", 5]);
    listener({ revision: 6, unreadRevision: 0 });
    await settle();
    assert.equal(trigger(), null);
    assert.match(document.querySelector(".browser-downloads").textContent, /report\.csv/);
    browserGuestDismissal.dismissHostFloatingLayersForBrowserGuest(document);
    await settle();
    listener({ revision: 7, unreadRevision: 7, item: { ...completed, guid: "third" } });
    await settle();
    trigger().click();
    await settle();
    assert.deepEqual(actions.at(-1), ["one", "markRead", 7]);
    listener({ revision: 8, unreadRevision: 0 });
    await settle();
    assert.equal(trigger(), null);
    assert.ok(document.querySelector(".browser-downloads"));
    tools.unmount();
    assert.equal(listener, undefined);
    assert.deepEqual(errors, []);
  });
});
