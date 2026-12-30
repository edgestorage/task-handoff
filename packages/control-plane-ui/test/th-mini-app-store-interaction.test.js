import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";
import * as model from "../src/apps/control-plane/thMiniAppStoreModel.ts";
import { instances } from "../src/i18n/locales/zh-CN/instances.ts";
import { common } from "../src/i18n/locales/zh-CN/common.ts";
import { sessions } from "../src/i18n/locales/zh-CN/sessions.ts";

function compileComponent(filename, modules) {
  const source = readFileSync(new URL(`../src/${filename}`, import.meta.url), "utf8");
  const script = compileScript(parse(source, { filename }).descriptor, { id: filename, inlineTemplate: true });
  const code = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  new Function("require", "exports", code)((key) => {
    assert.ok(modules[key], `Unexpected import ${key}`);
    return modules[key];
  }, exports);
  return exports.default;
}

const dom = new JSDOM('<main id="app"></main>', { pretendToBeVisual: true, url: "http://localhost" });
after(() => dom.window.close());

async function setupComponents(context) {
  const { window } = dom;
  for (const key of ["window", "document", "Document", "ShadowRoot", "Node", "NodeFilter", "Element", "HTMLElement", "SVGElement", "MutationObserver", "CustomEvent", "Event", "MouseEvent", "KeyboardEvent", "HTMLInputElement"]) globalThis[key] = window[key];
  for (const key of ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[key] = window[key].bind(window);
  window.ResizeObserver = globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  const vue = await import("vue");
  const reka = await import("reka-ui");
  const i18n = await import("vue-i18n");
  const wrapper = (tag) => ({ setup: (_, { slots }) => () => vue.h(tag, slots.default?.()) });
  const modules = {
    vue,
    "@task-handoff/protocol/th-mini-apps": await import("@task-handoff/protocol/th-mini-apps"),
    "@lucide/vue": await import("@lucide/vue"),
    "vue-i18n": i18n,
    "../../../i18n/index": { useControlPlaneLocale: () => ({ locale: vue.ref("zh-CN") }) },
    "../../../i18n/presentation": { formatBytes: String, formatDateTime: String },
    "../../../i18n/apiError": { translateApiError: (error) => error.message },
    "../../../components/ui/button": { Button: wrapper("button") },
    "../../../components/ui/badge": { Badge: wrapper("span") },
    "../../../components/ui/checkbox": { Checkbox: reka.CheckboxRoot },
    "../../../components/ui/scroll-area": { ScrollArea: wrapper("div") },
    "../../../components/ui/dialog": { ...reka, Dialog: reka.DialogRoot, DialogHeader: wrapper("header"), DialogFooter: wrapper("footer") },
    "../../../components/ui/alert-dialog": { ...reka, AlertDialog: reka.AlertDialogRoot, AlertDialogHeader: wrapper("header"), AlertDialogFooter: wrapper("footer") },
    "../shared/ControlPlaneInput.vue": wrapper("input"),
    "../useControlPlaneToasts": {},
    "../thMiniAppStoreModel": model,
  };
  function mount(render) {
    const app = vue.createApp({ render });
    app.use(i18n.createI18n({ legacy: false, locale: "zh-CN", messages: { "zh-CN": { instances, common, sessions } } }));
    app.mount("#app");
    context.after(() => { app.unmount(); });
  }
  return { vue, reka, modules, mount };
}

async function compileCard(modules, reka) {
  modules["@task-handoff/control-plane-client"] = await import("@task-handoff/control-plane-client");
  modules["./ThMiniAppIcon.vue"] = modules["../shared/ThMiniAppIcon.vue"] = compileComponent("apps/control-plane/shared/ThMiniAppIcon.vue", modules);
  modules["reka-ui"] = reka;
  modules["@vueuse/core"] = await import("@vueuse/core");
  modules["@/lib/utils"] = { cn: (await import("clsx")).clsx };
  modules["@/lib/browserGuestDismissal"] = await import("../src/lib/browserGuestDismissal.ts");
  for (const [dir, prefix] of [["context-menu", "ContextMenu"], ["dropdown-menu", "DropdownMenu"]]) {
    modules[`../../../components/ui/${dir}`] = Object.fromEntries(["", "Trigger", "Content", "Item", "Separator"].map((suffix) => {
      const name = prefix + suffix;
      return [name, compileComponent(`components/ui/${dir}/${name}.vue`, modules)];
    }));
  }
  modules["../useControlPlaneToasts"] = { showControlPlaneToast: () => {} };
  modules["./useSaveMiniApp"] = { useSaveMiniApp: () => ({ pending: modules.vue.ref(false), saveMiniApp: (app) => modules["../../../api/sharedClient"].sharedControlPlaneClient.thMiniApps.save(app.id) }) };
  return compileComponent("apps/control-plane/shared/ThMiniAppCard.vue", modules);
}

test("Widget surface keeps its session host across tool updates and reloads on binding changes", async (context) => {
  const { vue, modules, mount } = await setupComponents(context);
  const hosts = [];
  const noop = () => {};
  Object.assign(modules, {
    "../../../api/sharedClient.ts": { sharedControlPlaneClient: { thMiniApps: {} } },
    "../../../components/ai-session/thMiniAppInput": {},
    "../../../lib/random-id": {},
    "../../../lib/desktopBridge": {
      canUseDesktopThMiniAppDebug: () => false,
      onDesktopThMiniAppDebugGuestAttached: noop, onDesktopThMiniAppDebugReady: noop,
      onDesktopThMiniAppDebugRevoked: noop, onDesktopThMiniAppDebugTrace: noop,
    },
    "./ThMiniAppIframeHost.vue": () => vue.h("iframe"),
    "./ThMiniAppWebviewHost.vue": {},
    "./thMiniAppDebugTrace": {},
    "./thMiniAppSurfaceController": {
      createThMiniAppSurfaceController: ({ sessionHost }) => ({ load: () => hosts.push(sessionHost()), dispose: noop }),
    },
  });
  const Surface = compileComponent("apps/control-plane/instance-detail/ThMiniAppSurface.vue", modules);
  const props = vue.reactive({
    instanceId: "node", appId: "widget", appRevision: 1, frontendDigest: "one", title: "Widget",
    aiSession: { id: "session", status: "running", phase: "tool" },
  });
  mount(() => vue.h(Surface, { ...props }));
  assert.equal(hosts.length, 1);
  for (const summary of ["tool started", "tool progress", "tool completed"]) {
    props.aiSession = { ...props.aiSession, summary };
    await vue.nextTick();
    assert.equal(hosts.length, 1);
    assert.equal(hosts[0].current().summary, summary);
  }
  props.aiSession = { ...props.aiSession, id: "other" };
  await vue.nextTick();
  assert.equal(hosts[0].current(), undefined);
  assert.equal(hosts[1].id, "other");
  props.appRevision++;
  await vue.nextTick();
  assert.equal(hosts.length, 3);
  assert.equal(hosts[1].current(), undefined);
});

test("Widget actions use tooltips and resizing follows the current content height limits", async (context) => {
  const { vue, reka, modules, mount } = await setupComponents(context);
  const protocol = await import("@task-handoff/protocol/th-mini-app-widget");
  const defaults = protocol.ThMiniAppWidgetPreferencesSchema.parse({});
  const first = "node\u0000first";
  const second = "node\u0000second";
  const empty = () => {};
  const store = vue.reactive({
    apps: { [first]: { id: "first", instanceId: "node", name: "First", revision: 1, status: "active", icon: "frontend/icon.png", frontend: { digest: "one" } }, [second]: { id: "second", name: "Second", frontend: { digest: "two" } } },
    appWidgets: { [first]: { minHeight: 180, defaultHeight: 420, maxHeight: 520 }, [second]: { minHeight: 340, defaultHeight: 810, maxHeight: 1250 } },
    appSurfaces: { [first]: ["tab", "widget"] }, catalogs: {}, sessions: {},
    load: empty, loadInstance: empty, loadCatalog: empty,
    subscribeInvocation: empty, subscribeCancellation: empty, subscribeInvoked: empty,
  });
  const catalogKey = Symbol();
  Object.assign(modules, {
    "@task-handoff/protocol/th-mini-app-widget": protocol,
    "../../../api/sharedClient.ts": {},
    "../../../api/sharedClient": { sharedControlPlaneClient: { thMiniApps: {
      frontendFile: async () => ({ contentType: "image/png", body: new Uint8Array([2]) }),
    } } },
    "@task-handoff/control-plane-client": await import("@task-handoff/control-plane-client"),
    "../useThMiniAppCatalog.ts": { thMiniAppCatalogKey: catalogKey },
    "./useThMiniAppWidgetStore.ts": { useThMiniAppWidgetStore: () => store },
    "./ThMiniAppSurface.vue": () => vue.h("iframe"),
    "../../../components/ui/tooltip": { Tooltip: reka.TooltipRoot, TooltipProvider: reka.TooltipProvider, TooltipTrigger: reka.TooltipTrigger, TooltipContent: reka.TooltipContent },
    "./useSaveMiniApp": { useSaveMiniApp: () => ({ pending: vue.ref(false), saveMiniApp: empty }) },
  });
  modules["../shared/ThMiniAppSaveButton.vue"] = compileComponent("apps/control-plane/shared/ThMiniAppSaveButton.vue", modules);
  modules["../shared/ThMiniAppIcon.vue"] = compileComponent("apps/control-plane/shared/ThMiniAppIcon.vue", modules);
  const Widget = compileComponent("apps/control-plane/instance-detail/SessionThMiniAppWidget.vue", modules);
  const props = vue.reactive({ instanceId: "node", sessionId: "session", appId: "first", appRevision: 1 });
  let changes = 0;
  const opened = [];
  mount(() => vue.h({ setup() {
    vue.provide(catalogKey, { ensure: empty, app: () => ({ hasProject: true, retention: "saved" }) });
    return () => vue.h(Widget, { ...props, onResize: () => changes++, onOpenTab: id => opened.push(id) });
  } }));
  const body = document.querySelector(".session-th-mini-app-widget-body");
  const handle = () => document.querySelector('[role="separator"]');
  const frame = body.querySelector("iframe");
  await flush();
  const heading = document.querySelector(".session-th-mini-app-widget-heading");
  assert.equal(heading.querySelector("img:first-child + strong").textContent, "First");
  assert.equal(heading.firstElementChild.src, "data:image/png;base64,Ag==");
  const buttons = [...document.querySelectorAll(".session-th-mini-app-widget-actions button")];
  assert.deepEqual(buttons.map(button => button.getAttribute("aria-label")), [
    instances.settings.miniSaved, sessions.widget.openTab, sessions.widget.retry, sessions.widget.dismiss,
  ]);
  assert.equal(buttons[0].disabled, true);
  for (const trigger of [...buttons, handle()]) {
    assert.equal(trigger.hasAttribute("title"), false);
    assert.equal(trigger.getAttribute("data-state"), "closed");
  }
  buttons[2].focus();
  await flush();
  assert.equal(document.querySelector('[role="tooltip"]')?.textContent, sessions.widget.retry);
  buttons[2].blur();
  await flush();
  assert.equal(document.querySelector('[role="tooltip"]'), null);
  buttons[1].click();
  assert.deepEqual(opened, ["first"]);
  assert.equal(body.parentElement.style.height, "");
  assert.equal(body.style.height, "420px");
  store.catalogs[first] = { error: "Extra host message" };
  await vue.nextTick();
  assert.equal(body.style.height, "420px");
  let captured;
  handle().setPointerCapture = (id) => { captured = id; };
  handle().hasPointerCapture = (id) => captured === id;
  handle().releasePointerCapture = () => { captured = undefined; };
  async function pointer(type, clientY, pointerId = 1) {
    handle().dispatchEvent(Object.assign(new MouseEvent(type, { clientY, bubbles: true, cancelable: true }), { pointerId }));
    await vue.nextTick();
  }
  await pointer("pointerdown", 300);
  await pointer("pointermove", 325, 2);
  assert.equal(body.style.height, "420px");
  await pointer("pointermove", 325);
  assert.equal(body.style.height, "445px");
  await pointer("pointermove", 900);
  assert.equal(body.style.height, "520px");
  await pointer("pointermove", 20);
  assert.equal(body.style.height, "180px");
  await pointer("pointercancel", 20);
  assert.equal(captured, undefined);
  await pointer("pointermove", 325);
  assert.equal(body.style.height, "180px");
  handle().dispatchEvent(new MouseEvent("dblclick"));
  await vue.nextTick();
  assert.equal(body.style.height, "420px");
  assert.equal(changes, 4);
  assert.equal(body.querySelector("iframe"), frame);
  async function keypress(key) {
    handle().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await vue.nextTick();
  }
  await keypress("ArrowDown");
  assert.equal(body.style.height, "430px");
  props.appId = "second";
  await vue.nextTick();
  assert.equal(heading.querySelector("svg:first-child + strong").textContent, "Second");
  assert.equal(document.querySelector(`.session-th-mini-app-widget-actions [aria-label="${sessions.widget.openTab}"]`), null);
  assert.equal(document.querySelector('[role="tooltip"]'), null);
  assert.equal(body.style.height, "810px");
  await keypress("End");
  assert.equal(body.style.height, "1250px");
  await keypress("Home");
  assert.equal(body.style.height, "340px");
  await keypress("Enter");
  assert.equal(body.style.height, "810px");
  await keypress("ArrowUp");
  store.appWidgets[second] = { minHeight: 390, defaultHeight: 500, maxHeight: 600 };
  props.appRevision++;
  await vue.nextTick();
  assert.equal(body.style.height, "500px");
  store.appWidgets[second] = { minHeight: 250, defaultHeight: 250, maxHeight: 250 };
  await vue.nextTick();
  assert.equal(body.style.height, "250px");
  assert.equal(handle(), null);
  delete store.appWidgets[second];
  await vue.nextTick();
  assert.equal(body.style.height, `${defaults.defaultHeight}px`);
});

test("package icons accept only the current revision and fall back after a decoding error", async (context) => {
  const { vue, modules, mount } = await setupComponents(context);
  const requests = [];
  modules["@task-handoff/control-plane-client"] = await import("@task-handoff/control-plane-client");
  modules["../../../api/sharedClient"] = { sharedControlPlaneClient: { thMiniApps: {
    frontendFile: (...args) => new Promise(resolve => requests.push({ args, resolve })),
  } } };
  const Icon = compileComponent("apps/control-plane/shared/ThMiniAppIcon.vue", modules);
  const app = vue.ref({ instanceId: "instance", id: "demo", revision: 1, status: "active", frontend: { digest: "one" } });
  mount(() => vue.h(Icon, { app: app.value, size: 36, fallbackSize: 19 }));
  assert.equal(requests.length, 0);
  assert.ok(document.querySelector("#app svg"));
  app.value.icon = "frontend/assets/icon.png";
  await vue.nextTick();
  assert.deepEqual(requests[0].args.slice(0, 4), ["instance", "demo", "assets/icon.png", { revision: 1, digest: "one" }]);
  app.value = { ...app.value, revision: 2, frontend: { digest: "two" } };
  await vue.nextTick();
  assert.equal(requests[0].args[4].aborted, true);
  requests[1].resolve({ contentType: "image/png", body: new Uint8Array([2]) });
  await flush();
  requests[0].resolve({ contentType: "image/png", body: new Uint8Array([1]) });
  await flush();
  const image = document.querySelector("#app img");
  assert.equal(image.src, "data:image/png;base64,Ag==");
  image.dispatchEvent(new Event("error"));
  await vue.nextTick();
  assert.ok(document.querySelector("#app svg"));
});

test("the catalog retains a runtime-only widget without opening a tab until a supported revision arrives", async (context) => {
  const { vue, reka, modules, mount } = await setupComponents(context);
  modules["../../../api/sharedClient"] = { sharedControlPlaneClient: { thMiniApps: {} } };
  modules["../../../components/ui/tabs"] = { ...reka, Tabs: reka.TabsRoot };
  modules["../../../i18n"] = modules["../../../i18n/index"];
  modules["../useThMiniAppCatalog"] = { thMiniAppCatalogKey: Symbol("catalog") };
  modules["../instance-settings/InstanceThMiniAppsStoreSection.vue"] = "aside";
  modules["./ThMiniAppCard.vue"] = await compileCard(modules, reka);
  modules["./ControlPlaneInput.vue"] = modules["../shared/ControlPlaneInput.vue"];
  modules["./thMiniAppLaunch"] = await import("../src/apps/control-plane/shared/thMiniAppLaunch.ts");
  const Catalog = compileComponent("apps/control-plane/shared/ThMiniAppsCatalog.vue", modules);
  const app = vue.ref({ id: "demo", instanceId: "instance", name: "Widget Demo", revision: 1, retention: "saved", hasProject: false, supportsTab: false });
  const opened = [];
  const draft = vue.ref({ ...app.value, id: 'draft', name: 'Draft', retention: 'temporary', supportsTab: true });
  mount(() => vue.h(Catalog, { apps: [app.value, draft.value], onOpen: (id) => opened.push(id) }));
  await flush();
  assert.deepEqual([...document.querySelectorAll('.catalog-section strong')].map(item => item.textContent), ['Widget Demo', 'Draft']);
  assert.equal(document.querySelectorAll('.catalog-section').length, 2);
  draft.value.retention = 'saved';
  await flush();
  assert.equal(document.querySelectorAll('.catalog-section').length, 1);
  assert.equal(document.querySelectorAll('.catalog-section strong').length, 2);
  const button = () => document.querySelector(".catalog-open");
  assert.match(button().textContent, /仅限会话内使用/);
  assert.match(button().textContent, /仅有运行包/);
  button().click();
  assert.deepEqual(opened, []);
  app.value = { ...app.value, revision: 2, supportsTab: true, hasProject: true };
  await flush();
  button().click();
  assert.deepEqual(opened, ["demo"]);
});

test("card context and keyboard menus share actions, enforce retention and confirm removal", async (context) => {
  const { vue, reka, modules, mount } = await setupComponents(context);
  const calls = [];
  modules["../../../api/sharedClient"] = { sharedControlPlaneClient: { thMiniApps: {
    save: (id) => calls.push(id),
    lifecycle: async (...args) => calls.push(args), remove: async (...args) => calls.push(args),
    archive: async (...args) => {
      calls.push(args);
      if (calls.length === 1) throw new Error("Archive failed");
    },
  } } };
  const Card = await compileCard(modules, reka);
  const app = vue.ref({ id: "demo", instanceId: "instance", name: "Demo", revision: 3, retention: "saved", hasProject: true, supportsTab: true });
  mount(() => vue.h(Card, { app: app.value, onOpen: () => calls.push("open") }, () => vue.h("button", "Demo")));
  const menu = () => [...document.querySelectorAll('[role="menuitem"]')];
  const rightClick = async () => {
    document.querySelector("article").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
    await flush();
  };
  const choose = async (label) => {
    const item = menu().find((entry) => entry.textContent.trim() === label);
    assert.ok(item, label);
    item.click();
    await flush();
  };
  const submit = async () => {
    document.querySelector('[role="alertdialog"] button:last-child').click();
    await flush();
  };
  await rightClick();
  const saved = menu().map((item) => item.textContent.trim());
  assert.deepEqual(saved, ["打开", "取消保存", "另存副本", "归档", "删除"]);
  await choose("取消保存");
  assert.match(document.querySelector('[role="alertdialog"]').textContent, /Demo/);
  assert.deepEqual(calls, []);
  document.querySelector('[role="alertdialog"] button').click();
  await flush();
  const more = document.querySelector('button[aria-label*="更多操作"]');
  more.focus();
  more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await flush();
  assert.deepEqual(menu().map((item) => item.textContent.trim()), saved);
  await choose("另存副本");
  assert.deepEqual(calls, [["instance", "demo", { action: "fork", expectedRevision: 3 }]]);
  app.value.retention = "temporary";
  await vue.nextTick();
  await rightClick();
  await choose("保存到我的应用");
  assert.equal(calls.at(-1), "demo");
  app.value = { ...app.value, retention: "saved", storeOrigin: { miniAppId: "store-demo" } };
  await vue.nextTick();
  await rightClick();
  assert.deepEqual(menu().map((item) => item.textContent.trim()), ["打开", "另存副本", "归档", "卸载"]);
  await choose("卸载");
  assert.equal(calls.length, 2);
  const dialog = document.querySelector('[role="alertdialog"]');
  assert.match(dialog.textContent, /卸载「Demo」/);
  assert.ok(dialog.contains(document.activeElement));
  await submit();
  assert.deepEqual(calls.at(-1), ["instance", "demo"]);
  calls.length = 0;
  app.value = { ...app.value, storeOrigin: undefined, hasProject: false, supportsTab: false };
  await vue.nextTick();
  await rightClick();
  assert.deepEqual(menu().map((item) => item.textContent.trim()), ["归档", "删除"]);
  await choose("删除");
  app.value.revision++;
  await flush();
  assert.equal(document.querySelector('[role="alertdialog"]'), null);
  assert.deepEqual(calls, []);
  await rightClick();
  await choose("归档");
  await submit();
  assert.equal(document.querySelector('[role="alert"]').textContent, "Archive failed");
  await submit();
  assert.equal(document.querySelector('[role="alertdialog"]'), null);
  assert.deepEqual(calls, [["instance", "demo"], ["instance", "demo"]]);
});

test("instance settings shares search across saved and temporary lists and keeps archive and policy separate", async (context) => {
  const { vue, reka, modules, mount } = await setupComponents(context);
  const calls = [];
  const api = { sharedControlPlaneClient: { thMiniApps: {
    restore: async (...args) => calls.push(["restore", ...args]),
    update: async (...args) => calls.push(["update", ...args]),
    clearTemporary: async () => { calls.push(["clear"]); return { removed: 1 }; },
  } } };
  modules["../../../api/sharedClient.ts"] = modules["../../../api/sharedClient"] = api;
  modules["../../../components/ui/tabs"] = { ...reka, Tabs: reka.TabsRoot };
  modules["../shared/ThMiniAppCard.vue"] = await compileCard(modules, reka);
  modules["../shared/thMiniAppLaunch"] = await import("../src/apps/control-plane/shared/thMiniAppLaunch.ts");
  modules["../shared/ControlPlaneInput.vue"] = compileComponent("apps/control-plane/shared/ControlPlaneInput.vue", modules);
  modules["../shared/ControlPlaneSelect.vue"] = "select";
  modules["../shared/ControlPlaneSelectItem.vue"] = "option";
  modules["./InstanceThMiniAppsStoreSection.vue"] = "aside";
  const Section = compileComponent("apps/control-plane/instance-settings/InstanceThMiniAppsSettingsSection.vue", modules);
  const record = { revision: 2, instanceId: "instance", status: "active", retention: "saved", frontend: { sizeBytes: 512, fileCount: 1 } };
  const snapshot = vue.ref({
    apps: [
      { ...record, name: "Demo", id: "saved" },
      { ...record, name: "Draft", id: "draft", retention: "temporary" },
      { ...record, name: "Past", id: "archived", status: "archived" },
    ],
    temporaryAppCount: 1,
    settings: { maxTemporaryApps: 20, temporaryIdleAfterMs: 2592000000 },
  });
  const props = { instance: { id: "instance" }, loading: false, error: "", storeLoading: false, storeError: "",
    updateSettings: async (...args) => calls.push(["policy", ...args]),
    onOpenApp: (id) => calls.push(["open", id]),
  };
  for (const key of ["refresh", "ensureStore", "refreshStore", "addStoreSource", "updateStoreSource", "refreshStoreSource", "removeStoreSource", "installFromStore"]) props[key] = () => assert.fail(key);
  mount(() => vue.h(Section, { ...props, snapshot: snapshot.value }));
  const button = (text) => [...document.querySelectorAll("button")].find(item => item.textContent.trim() === text);
  const tab = async (label) => {
    const item = [...document.querySelectorAll('[role="tab"]')].find(entry => entry.textContent.includes(label));
    item.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    await flush();
  };
  const input = async (type, value) => {
    const field = document.querySelector(type);
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
  };
  await flush();
  assert.equal(document.querySelector(".mini-name strong").textContent, "Demo");
  assert.deepEqual([...document.querySelectorAll('.mini-list .mini-name strong')].map(item => item.textContent), ['Demo', 'Draft']);
  assert.equal(document.querySelectorAll('.mini-list').length, 2);
  assert.equal(document.querySelector("form"), null);
  button("打开").click();
  await input('input[type="search"]', "other");
  assert.ok(button("清除搜索"));
  await input('input[type="search"]', 'draft');
  assert.equal(document.querySelector(".mini-name strong").textContent, "Draft");
  assert.equal(document.querySelectorAll('.mini-list').length, 1);
  await input('input[type="search"]', 'other');
  await tab("已归档");
  assert.equal(document.querySelector(".mini-name strong").textContent, "Past");
  assert.equal(button("打开"), undefined);
  button("恢复").click();
  await flush();
  assert.deepEqual(calls, [["open", "saved"], ["restore", "instance", "archived"]]);
  await tab("全部TH应用");
  button("清除搜索").click();
  await flush();
  button("清理策略").click();
  await flush();
  assert.ok(button("保存策略").disabled);
  await input('input[type="number"]', "0");
  assert.ok(button("保存策略").disabled);
  await input('input[type="number"]', "12");
  button("清空临时记录").click();
  await flush();
  assert.match(document.querySelector('[role="alertdialog"]').textContent, /已归档/);
  assert.equal(calls.length, 2);
  document.querySelector('[role="alertdialog"] button:last-child').click();
  await flush();
  assert.deepEqual(calls.at(-1), ["clear"]);
  button("保存策略").click();
  await flush();
  assert.deepEqual(calls.at(-1), ["policy", "instance", { maxTemporaryApps: 12, temporaryIdleAfterMs: 2592000000 }]);
  const editPackage = async () => {
    document.querySelector("article").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }));
    await flush();
    const update = [...document.querySelectorAll('[role="menuitem"]')].find(entry => entry.textContent.includes("更新包"));
    assert.ok(update);
    update.click();
    await flush();
    await input("form input", " /workspace/demo ");
  };
  await editPackage();
  snapshot.value = { ...snapshot.value, apps: snapshot.value.apps.map(app => app.id === "saved" ? { ...app, revision: 3 } : app) };
  await flush();
  assert.ok(document.querySelector('button[type="submit"]').disabled);
  assert.match(document.querySelector('form [role="alert"]').textContent, /重新选择/);
  button("取消").click();
  await flush();
  assert.equal(calls.length, 4);
  await editPackage();
  document.querySelector('button[type="submit"]').click();
  await flush();
  assert.deepEqual(calls.at(-1), ["update", "instance", "saved", { expectedRevision: 3, projectPath: "/workspace/demo" }]);
});

test("store keeps source diagnostics in the dialog, retries only enabled sources and opens the installed app", async (context) => {
  const { vue, modules, mount } = await setupComponents(context);
  const Store = compileComponent("apps/control-plane/instance-settings/InstanceThMiniAppsStoreSection.vue", modules);
  const calls = [];
  const official = { id: "official", kind: "official", enabled: true, status: "error", url: "https://example.com/catalog.json", lastError: "HTTP 404" };
  const snapshot = vue.ref({ sources: [official, { ...official, id: "disabled", kind: "third-party", enabled: false }], candidates: [] });
  const search = vue.ref("missing");
  const version = { version: "1.0.0", name: "Demo", sourceIds: [official.id], sizeBytes: 1024,
    iconUrl: "https://example.com/icon.png", imageUrl: "https://example.com/preview.png" };
  const props = {
    embedded: true, instance: { id: "instance" }, storeLoading: false, storeError: "",
    installedApps: [{ id: "local-id", storeOrigin: { miniAppId: "demo", version: version.version } }],
    ensureStore: async () => calls.push("load"),
    refreshSource: async (id) => {
      calls.push(id);
      snapshot.value = {
        sources: [{ ...official, status: "ready", lastError: undefined }],
        candidates: [{ miniAppId: "demo", versions: [version], selectedVersion: version.version }],
      };
    },
    onOpen: (id) => calls.push(id),
    "onUpdate:search": (value) => { search.value = value; },
  };
  for (const key of ["refreshStore", "addSource", "updateSource", "removeSource", "install"]) props[key] = () => assert.fail(key);
  mount(() => vue.h(Store, { ...props, storeSnapshot: snapshot.value, search: search.value }));
  const click = async (label) => {
    const button = [...document.querySelectorAll("button")].find((item) => item.textContent.trim() === label || item.getAttribute("aria-label") === label);
    assert.ok(button, label);
    button.click();
    await flush();
    await vue.nextTick();
  };
  assert.deepEqual(calls, ["load"]);
  assert.match(document.body.textContent, /暂时无法加载商店/);
  assert.doesNotMatch(document.body.textContent, /404|没有匹配/);
  await click("管理来源");
  assert.match(document.querySelector('[role="dialog"]').textContent, /HTTP 404/);
  await click("关闭");
  await click("重试");
  assert.deepEqual(calls, ["load", "official"]);
  assert.match(document.body.textContent, /没有匹配的应用/);
  await click("清除搜索");
  assert.equal(search.value, "");
  const icon = document.querySelector(".th-mini-app-store-icon img");
  const preview = document.querySelector(".th-mini-app-store-preview");
  assert.equal(icon.src, version.iconUrl);
  assert.equal(preview.src, version.imageUrl);
  icon.dispatchEvent(new Event("error"));
  preview.dispatchEvent(new Event("error"));
  await vue.nextTick();
  assert.ok(document.querySelector(".th-mini-app-store-candidate-main .th-mini-app-store-icon svg"));
  assert.equal(document.querySelector(".th-mini-app-store-preview"), null);
  await click("打开");
  assert.deepEqual(calls, ["load", "official", "local-id"]);
});
