import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";

const dom = new JSDOM('<div id="app"></div><button id="outside">Outside</button>', { pretendToBeVisual: true, url: "https://desktop.example" });
const { window } = dom;
for (const key of ["window", "document", "Document", "DocumentFragment", "ShadowRoot", "Node", "NodeFilter", "Element", "Storage", "StorageEvent",
  "HTMLElement", "HTMLInputElement", "SVGElement", "MutationObserver", "CustomEvent", "Event", "FocusEvent", "MouseEvent", "KeyboardEvent"]) {
  globalThis[key] = window[key];
}
for (const key of ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[key] = window[key].bind(window);
window.ResizeObserver = globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
after(() => window.close());

const vue = await import("vue");
const reka = await import("reka-ui");
const { useNotificationCenter } = await import("../src/apps/control-plane/notifications/useNotificationCenter.ts");
const { useDesktopNotifications } = await import("../src/apps/control-plane/notifications/useDesktopNotifications.ts");
const modules = {
  vue, "reka-ui": reka, "@vueuse/core": await import("@vueuse/core"), "@lucide/vue": await import("@lucide/vue"),
  "vue-i18n": { useI18n: () => ({ t: (key) => key, locale: vue.ref("en-US") }) },
  "../../../components/ui/button": { Button: "button" },
  "../../../components/ui/badge": { Badge: "span" },
  "../../../components/ui/tooltip": { Tooltip: reka.TooltipRoot, TooltipProvider: reka.TooltipProvider, TooltipTrigger: reka.TooltipTrigger, TooltipContent: reka.TooltipContent },
  "../../../components/ui/scroll-area": { ScrollArea: "div" },
  "../../../components/ui/popover": { Popover: reka.PopoverRoot, PopoverAnchor: reka.PopoverAnchor, PopoverTrigger: reka.PopoverTrigger, PopoverContent: reka.PopoverContent },
  "../../../components/ui/sonner/toastRegion": await import("../src/components/ui/sonner/toastRegion.ts"),
  "../../../components/ui/switch": { Switch: reka.SwitchRoot },
  "../../../api/sharedClient": { sharedControlPlaneClient: { nodeAdmin: {} } },
};
function compile(name) {
  const source = readFileSync(new URL(`../src/apps/control-plane/notifications/${name}.vue`, import.meta.url), "utf8");
  const script = compileScript(parse(source).descriptor, { id: name, inlineTemplate: true });
  const exports = {};
  new Function("require", "exports", ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText)(
    (key) => modules[key], exports,
  );
  return exports;
}
modules["./NotificationPolicy.vue"] = compile("NotificationPolicy");
modules["./NotificationRow.vue"] = compile("NotificationRow");
const exports = compile("NotificationCenter");

test("desktop preferences are personal, hide previews by default and reject clicks from a previous account", async (context) => {
  const user = vue.ref("first");
  const access = vue.computed(() => `${user.value}:1`);
  const sent = [];
  const opened = [];
  let click;
  let desktop;
  const bridge = {
    show: async (input) => { sent.push(input); return true; },
    clear: context.mock.fn(),
    onOpen(listener) { click = listener; return () => { click = undefined; }; },
  };
  const center = useNotificationCenter({});
  const app = vue.createApp({ setup() {
    desktop = useDesktopNotifications(bridge, access, user, () => "New notification", (target) => opened.push(target));
    return () => vue.h(exports.default, { center, desktop, nodes: [], sources: [], manage: false });
  } });
  app.mount("#app");
  context.after(() => app.unmount());
  const item = { nodeId: "node", instanceId: "instance", id: "notification", revision: 2,
    title: "Private title", message: "Private body", sessionId: "private-session" };
  assert.equal(await desktop.present(item), true);
  assert.equal(sent[0].body, "New notification");
  assert.doesNotMatch(JSON.stringify(sent[0]), /private/i);
  click(sent[0].target);
  assert.equal(opened.length, 1);
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  document.querySelector(".notification-trigger").click();
  await flush();
  document.querySelector(".notification-panel header button[aria-label='navigation.notifications.settings']").click();
  await flush();
  const [enabled, preview] = document.querySelectorAll('.preference [role="switch"]');
  assert.equal(enabled.getAttribute("aria-checked"), "true");
  assert.equal(preview.getAttribute("aria-checked"), "false");
  preview.click();
  await flush();
  await desktop.present(item);
  assert.equal(sent[1].title, item.title);
  assert.equal(sent[1].body, item.message);
  user.value = "second";
  click(sent[1].target);
  assert.equal(opened.length, 1);
  assert.equal(desktop.preview.value, false);
  user.value = "first";
  assert.equal(desktop.preview.value, true);
  enabled.click();
  await flush();
  assert.equal(preview.disabled, true);
  assert.equal(await desktop.present(item), false);
  assert.equal(sent.length, 2);
  assert.ok(bridge.clear.mock.callCount() > 0);
});

test("only overflowing messages expand, without opening or reading the notification", async (context) => {
  const original = window.ResizeObserver;
  let resize;
  window.ResizeObserver = globalThis.ResizeObserver = class {
    constructor(callback) { resize = callback; }
    observe() {}
    disconnect() {}
  };
  context.after(() => { window.ResizeObserver = globalThis.ResizeObserver = original; });
  const item = { title: "Update", level: "info", message: "First\nSecond\nThird", read: false, createdAt: new Date().toISOString() };
  const opened = context.mock.fn();
  const app = vue.createApp(modules["./NotificationRow.vue"].default, { item, source: "Demo", timestamp: "12:30", fullTime: "Today 12:30", onOpen: opened });
  app.mount("#app");
  context.after(() => app.unmount());
  await vue.nextTick();
  const message = document.querySelector(".message");
  assert.equal(document.querySelector(".details-toggle"), null);
  assert.equal(document.querySelector(".meta svg"), null);
  Object.defineProperties(message, { clientHeight: { value: 36 }, scrollHeight: { value: 54 } });
  resize();
  await vue.nextTick();
  const toggle = document.querySelector(".details-toggle");
  assert.equal(toggle.getAttribute("aria-controls"), message.id);
  toggle.click();
  await vue.nextTick();
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(message.classList.contains("collapsed"), false);
  toggle.click();
  await vue.nextTick();
  assert.ok(message.classList.contains("collapsed"));
  assert.ok(document.querySelector(".unread-label"));
  assert.equal(opened.mock.callCount(), 0);
});

test("completion is independently switchable on upgraded nodes and absent on legacy nodes", async (context) => {
  const api = modules["../../../api/sharedClient"].sharedControlPlaneClient.nodeAdmin;
  const updates = [];
  api.getNotificationPolicy = async (id) => ({ enabled: false, revision: 3, ...(id === "new" ? { sessionCompletion: false } : {}) });
  api.updateNotificationPolicy = async (id, input) => {
    updates.push([id, input]);
    return { enabled: input.enabled, sessionCompletion: true, revision: input.expectedRevision + 1 };
  };
  const nodes = [{ id: "new", name: "Current", supportsCompletion: true }, { id: "old", name: "Old" }];
  const app = vue.createApp({ render: () => vue.h("ul", nodes.map((node) => vue.h(modules["./NotificationPolicy.vue"].default, { node }))) });
  app.mount("#app");
  context.after(() => app.unmount());
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  await flush();
  const switches = document.querySelectorAll('.policy [role="switch"]');
  assert.equal(switches.length, 3);
  switches[1].click();
  await flush();
  assert.equal(switches[0].getAttribute("aria-checked"), "false");
  assert.equal(switches[1].getAttribute("aria-checked"), "true");
  switches[0].click();
  await flush();
  assert.deepEqual(updates, [["new", { enabled: false, sessionCompletion: true, expectedRevision: 3 }],
    ["new", { enabled: true, expectedRevision: 4 }]]);
  assert.equal(switches[1].getAttribute("aria-checked"), "true");
});

test("node switches work independently, recover conflicts and disappear when management is revoked", async (context) => {
  const api = modules["../../../api/sharedClient"].sharedControlPlaneClient.nodeAdmin;
  const policies = { one: { enabled: false, revision: 1 }, two: { enabled: true, revision: 2 } };
  const updates = [];
  const reads = [];
  api.getNotificationPolicy = async (id) => {
    reads.push(id);
    if (id === "two" && reads.length === 2) throw new Error("offline");
    return policies[id];
  };
  api.updateNotificationPolicy = async (id, input) => {
    updates.push([id, input]);
    if (input.expectedRevision !== policies[id].revision) throw new Error("conflict");
    return policies[id] = { enabled: input.enabled, revision: policies[id].revision + 1 };
  };
  const center = useNotificationCenter({ notifications: async () => ({ shards: [], unavailable: [] }) });
  await center.recover();
  const manage = vue.ref(true);
  const nodes = Object.keys(policies).map((id) => ({ id, name: id }));
  const app = vue.createApp({ render: () => vue.h(exports.default, { center, nodes, sources: [], manage: manage.value }) });
  app.mount("#app");
  context.after(() => app.unmount());
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const switches = () => Array.from(document.querySelectorAll('.policy [role="switch"]'));
  const states = () => switches().map((element) => element.getAttribute("aria-checked"));
  document.querySelector(".notification-trigger").click();
  await flush();
  document.querySelector(".notification-panel header button[aria-label='navigation.notifications.settings']").click();
  await flush();
  assert.deepEqual(states(), ["false"]);
  document.querySelector('.policy button:not([role="switch"])').click();
  await flush();
  assert.deepEqual(states(), ["false", "true"]);
  switches()[0].click();
  await flush();
  assert.deepEqual(updates, [["one", { enabled: true, expectedRevision: 1 }]]);
  assert.deepEqual(states(), ["true", "true"]);
  policies.two = { enabled: true, revision: 4 };
  switches()[1].click();
  await flush();
  assert.ok(document.querySelector('.policy [role="alert"]'));
  assert.deepEqual(states(), ["true", "true"]);
  policies.one = { enabled: false, revision: 3 };
  center.applyEvent({ type: "node.notification-policy.changed", scope: { nodeId: "one" }, payload: { revision: 3 } });
  await flush();
  assert.deepEqual(reads, ["one", "two", "two", "two", "one"]);
  assert.deepEqual(states(), ["false", "true"]);
  manage.value = false;
  await flush();
  assert.deepEqual(states(), []);
  assert.equal(document.querySelector(".notification-panel header button[aria-label='navigation.notifications.settings']"), null);
  assert.equal(document.querySelector(".read-all").disabled, true);
});

test("live banners expire, but the center stays open until outside interaction, Escape or explicit close", async (context) => {
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10000 });
  const scope = { nodeId: "node", instanceId: "inst" };
  const items = [];
  const read = new Set();
  const opened = [];
  const center = useNotificationCenter({
    notifications: async ({ after = 0 }) => ({ unavailable: [], shards: [{ ...scope, revision: items.length, readRevision: read.size,
      hasMore: false, items: items.slice(after).map((item) => ({ ...item, read: read.has(item.id) })) }] }),
    readNotification: async ({ notificationId }) => {
      read.add(notificationId);
      return { notificationId, readRevision: read.size };
    },
    readAllNotifications: async ({ notificationId, revision }) => {
      for (const item of items.slice(0, revision)) read.add(item.id);
      return { notificationId, readRevision: read.size };
    },
  });
  const app = vue.createApp(exports.default, { center, nodes: [], sources: [], manage: false, onOpen: (item) => opened.push(item.id) });
  app.mount("#app");
  context.after(() => app.unmount());
  await center.recover();
  const find = (selector) => document.querySelector(selector);
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const send = async () => {
    const revision = items.length + 1;
    const id = `notification-${revision}`;
    items.push({ id, revision, title: id, message: "Content", level: "info", createdAt: new Date().toISOString(), read: false });
    center.applyEvent({ type: "ai-session.notification.changed", scope, payload: { revision, notificationId: id } });
    await flush();
  };
  await send();
  assert.equal(find(".notification-banner .title").textContent, "notification-1");
  context.mock.timers.tick(2000);
  find(".notification-viewport").dispatchEvent(new Event("pointermove"));
  context.mock.timers.tick(6000);
  await flush();
  assert.ok(find(".notification-banner"));
  find(".notification-viewport").dispatchEvent(new Event("pointerleave"));
  context.mock.timers.tick(2999);
  await flush();
  assert.ok(find(".notification-banner"));
  context.mock.timers.tick(1);
  await flush();
  assert.equal(find(".notification-banner"), null);
  assert.equal(center.unread.value, 1);
  await send();
  find(".notification-trigger").click();
  await flush();
  assert.equal(find(".notification-banner"), null);
  assert.ok(find(".notification-panel"));
  const wrapper = find(".notification-panel").closest("[data-reka-popper-content-wrapper]");
  assert.ok(wrapper.style.getPropertyValue("--reka-popper-anchor-width"));
  assert.ok(find(".notification-trigger").classList.contains("active"));
  context.mock.timers.tick(10000);
  await flush();
  assert.equal(center.expanded.value, true);
  find("#outside").dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  await flush();
  assert.equal(center.expanded.value, false);
  assert.equal(center.unread.value, 2);
  find(".notification-trigger").click();
  await flush();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await flush();
  assert.equal(center.expanded.value, false);
  assert.equal(center.unread.value, 2);
  find(".notification-trigger").click();
  await flush();
  await send();
  assert.equal(find(".notification-banner"), null);
  assert.equal(document.querySelectorAll(".notification-panel .entry").length, 3);
  assert.equal(document.querySelectorAll(".unread-label").length, 3);
  find(".notification-panel .entry").click();
  await flush();
  assert.deepEqual(opened, ["notification-3"]);
  assert.equal(center.unread.value, 2);
  assert.equal(document.querySelectorAll(".unread-label").length, 2);
  find(".notification-panel header button:last-child").click();
  await flush();
  assert.equal(center.expanded.value, false);
  assert.equal(find(".notification-trigger").classList.contains("active"), false);
  find(".notification-trigger").click();
  await flush();
  find(".notification-trigger").click();
  await flush();
  assert.equal(center.expanded.value, false);
  window.innerHeight = 250;
  window.dispatchEvent(new Event("resize"));
  await send();
  await send();
  assert.equal(document.querySelectorAll(".notification-banner").length, 1);
  assert.equal(find(".notification-banner .title").textContent, "notification-5");
  find(".notification-banner .dismiss").click();
  await flush();
  assert.equal(find(".notification-banner"), null);
  assert.equal(center.unread.value, 4);
  find(".notification-trigger").click();
  await flush();
  find(".read-all").click();
  await flush();
  assert.equal(find(".unread-label"), null);
  assert.equal(find(".notification-trigger .count"), null);
  assert.equal(find(".read-all").disabled, true);
  assert.equal(center.expanded.value, true);
  find(".notification-trigger").click();
  await flush();
  await send();
  center.reset();
  await flush();
  assert.equal(find(".notification-stack"), null);
});
