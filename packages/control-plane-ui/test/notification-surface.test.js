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
const { notificationSessionViewKey, useNotificationCenter, useNotificationSessionView } = await import("../src/apps/control-plane/notifications/useNotificationCenter.ts");
const { useNotificationPreference } = await import("../src/apps/control-plane/notifications/useNotificationPreference.ts");
const { useDesktopNotifications } = await import("../src/apps/control-plane/notifications/useDesktopNotifications.ts");
const modules = {
  vue, "reka-ui": reka, "@vueuse/core": await import("@vueuse/core"), "@lucide/vue": await import("@lucide/vue"),
  "vue-i18n": { useI18n: () => ({ t: (key) => key, locale: vue.ref("en-US") }) },
  "../../../components/ui/button": { Button: "button" },
  "../../../components/ui/dropdown-menu": {
    DropdownMenu: reka.DropdownMenuRoot, DropdownMenuTrigger: reka.DropdownMenuTrigger, DropdownMenuItem: reka.DropdownMenuItem,
    DropdownMenuContent: (props, { slots }) => vue.h(reka.DropdownMenuPortal, null, {
      default: () => vue.h(reka.DropdownMenuContent, props, slots),
    }),
  },
  "../../../components/ui/badge": { Badge: "span" },
  "../../../components/ui/tooltip": { Tooltip: reka.TooltipRoot, TooltipProvider: reka.TooltipProvider, TooltipTrigger: reka.TooltipTrigger, TooltipContent: reka.TooltipContent },
  "../../../components/ui/scroll-area": { ScrollArea: "div" },
  "../../../components/ui/popover": { Popover: reka.PopoverRoot, PopoverAnchor: reka.PopoverAnchor, PopoverTrigger: reka.PopoverTrigger, PopoverContent: reka.PopoverContent },
  "../../../components/ui/sonner/toastRegion": await import("../src/components/ui/sonner/toastRegion.ts"),
  "../../../components/ui/switch": { Switch: reka.SwitchRoot },
  "../../../components/ui/toggle-group": { ToggleGroup: reka.ToggleGroupRoot, ToggleGroupItem: reka.ToggleGroupItem },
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
modules["./NotificationSettings.vue"] = compile("NotificationSettings");
modules["./NotificationRow.vue"] = compile("NotificationRow");
const exports = compile("NotificationCenter");

test("only a focused visible session acknowledges completions and unmount stops acknowledgement", async (context) => {
  const scope = { nodeId: "node", instanceId: "inst" };
  const reads = [];
  const closed = [];
  const center = useNotificationCenter({
    notifications: async ({ after }) => {
      const revision = (after ?? 0) + 1;
      return { unavailable: [], shards: [{ ...scope, revision, readRevision: reads.length, hasMore: false,
        items: [{ id: `notice-${revision}`, sessionId: "session", revision, sessionCompletion: true, read: false }] }] };
    },
    readNotification: async ({ notificationId }) => ({ notificationId, readRevision: reads.push(notificationId) }),
  }, undefined, target => closed.push(target));
  await center.recover();
  context.mock.method(document, "hasFocus", () => false);
  const app = vue.createApp({ setup() {
    useNotificationSessionView(() => ({ ...scope, sessionId: "session" }));
    return () => null;
  } });
  app.provide(notificationSessionViewKey, center.viewSession);
  app.mount("#app");
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await flush();
  assert.deepEqual(reads, []);
  window.dispatchEvent(new Event("focus"));
  await flush();
  assert.deepEqual(reads, ["notice-1"]);
  assert.deepEqual(closed, [{ ...scope, id: "notice-1", revision: 1 }]);
  window.dispatchEvent(new Event("blur"));
  await flush();
  center.applyEvent({ type: "ai-session.notification.changed", scope, payload: { revision: 2, notificationId: "notice-2" } });
  await flush();
  assert.equal(center.unread.value, 1);
  assert.equal(center.banners.value.length, 0);
  window.dispatchEvent(new Event("focus"));
  await flush();
  assert.deepEqual(reads, ["notice-1", "notice-2"]);
  app.unmount();
  center.applyEvent({ type: "ai-session.notification.changed", scope, payload: { revision: 3, notificationId: "notice-3" } });
  await flush();
  assert.equal(center.unread.value, 1);
  assert.equal(center.banners.value.length, 1);
});

test("web-only users can toggle banners in either settings surface, with a default-on preference per user", async (context) => {
  const user = vue.ref("banner-first");
  const app = vue.createApp({ setup() {
    const bannersEnabled = useNotificationPreference(user, "banners", true);
    const preferences = { bannersEnabled, nodes: [], policyVersions: {} };
    const center = useNotificationCenter({}, undefined, undefined, bannersEnabled);
    return () => [vue.h(exports.default, { center, preferences, sources: [] }),
      vue.h(modules["./NotificationSettings.vue"].default, { ...preferences, page: true })];
  } });
  app.mount("#app");
  context.after(() => app.unmount());
  const flush = () => new Promise(resolve => setImmediate(resolve));
  document.querySelector(".notification-trigger").click();
  await flush();
  document.querySelector(".notification-panel header button[aria-label='navigation.notifications.settings']").click();
  await flush();
  const toggle = root => document.querySelector(`${root} [aria-label='navigation.notifications.banners']`);
  const panel = toggle(".notification-panel");
  const page = toggle(".basic-settings-page");
  assert.equal(page.getAttribute("aria-checked"), "true");
  page.click();
  await flush();
  assert.equal(panel.getAttribute("aria-checked"), "false");
  assert.equal(window.localStorage.getItem("task-handoff.notifications.banner-first.banners"), "false");
  user.value = "banner-second";
  await flush();
  assert.equal(page.getAttribute("aria-checked"), "true");
  user.value = "banner-first";
  await flush();
  assert.equal(page.getAttribute("aria-checked"), "false");
  panel.click();
  await flush();
  assert.equal(page.getAttribute("aria-checked"), "true");
});

test("desktop preferences are personal, hide previews by default and reject clicks from a previous account", async (context) => {
  const user = vue.ref("first");
  const access = vue.computed(() => `${user.value}:1`);
  const sent = [];
  const opened = [];
  let click;
  let desktop;
  const bridge = {
    setViewedSessions: context.mock.fn(),
    show: async (input) => { sent.push(input); return true; },
    clear: context.mock.fn(),
    onOpen(listener) { click = listener; return () => { click = undefined; }; },
  };
  const center = useNotificationCenter({});
  const app = vue.createApp({ setup() {
    desktop = useDesktopNotifications(bridge, access, user, () => "New notification", (target) => opened.push(target));
    const preferences = { bannersEnabled: vue.ref(true), desktop, nodes: [], policyVersions: center.policyVersions.value };
    return () => [
      vue.h(exports.default, { center, preferences, sources: [] }),
      vue.h(modules["./NotificationSettings.vue"].default, { ...preferences, page: true }),
    ];
  } });
  app.mount("#app");
  context.after(() => app.unmount());
  const item = { nodeId: "node", instanceId: "instance", id: "notification", revision: 2,
    title: "Private title", message: "Private body", sessionId: "private-session" };
  assert.equal(await desktop.present(item), true);
  assert.equal(sent[0].body, "New notification");
  assert.equal(sent[0].whenAway, undefined);
  assert.doesNotMatch(JSON.stringify(sent[0]), /private/i);
  click(sent[0].target);
  assert.equal(opened.length, 1);
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  document.querySelector(".notification-trigger").click();
  await flush();
  document.querySelector(".notification-panel header button[aria-label='navigation.notifications.settings']").click();
  await flush();
  const [, enabled, preview] = document.querySelectorAll('.notification-panel .preference [role="switch"]');
  const [, pageEnabled, pagePreview] = document.querySelectorAll('.basic-settings-page .preference [role="switch"]');
  const [background, away] = document.querySelectorAll(".notification-panel .system-mode button");
  const [pageBackground, pageAway] = document.querySelectorAll(".basic-settings-page .system-mode button");
  assert.equal(background.dataset.state, "on");
  pageAway.click();
  await flush();
  assert.equal(away.dataset.state, "on");
  assert.equal(window.localStorage.getItem("task-handoff.notifications.first.notifyWhenAway"), "true");
  away.click();
  await flush();
  assert.equal(pageAway.dataset.state, "on");
  assert.equal(enabled.getAttribute("aria-checked"), "true");
  assert.equal(preview.getAttribute("aria-checked"), "false");
  pageEnabled.click();
  await flush();
  assert.equal(enabled.getAttribute("aria-checked"), "false");
  assert.equal(pageBackground.disabled, true);
  assert.equal(preview.disabled, true);
  pageEnabled.click();
  await flush();
  preview.click();
  await flush();
  assert.equal(pagePreview.getAttribute("aria-checked"), "true");
  const presentation = { completionKey: "session-key", viewed: true };
  await desktop.present({ ...item, sessionCompletion: true }, presentation);
  assert.deepEqual(sent[1].whenAway, presentation);
  assert.equal(sent[1].title, item.title);
  assert.equal(sent[1].body, item.message);
  user.value = "second";
  click(sent[1].target);
  assert.equal(opened.length, 1);
  assert.equal(desktop.preview.value, false);
  assert.equal(desktop.notifyWhenAway.value, false);
  user.value = "first";
  assert.equal(desktop.preview.value, true);
  assert.equal(desktop.notifyWhenAway.value, true);
  background.click();
  await flush();
  assert.equal(pageBackground.dataset.state, "on");
  enabled.click();
  await flush();
  assert.equal(preview.disabled, true);
  assert.equal(await desktop.present(item), false);
  assert.equal(sent.length, 2);
  assert.ok(bridge.clear.mock.callCount() > 0);
});

test("a multiline notification opens from the preview without a separate expand button", async (context) => {
  const item = { title: "Update", level: "info", message: "First\nSecond\nThird", read: false, createdAt: new Date().toISOString() };
  const opened = context.mock.fn();
  const app = vue.createApp(modules["./NotificationRow.vue"].default, { item, source: "Demo", timestamp: "12:30", fullTime: "Today 12:30", onOpen: opened });
  app.mount("#app");
  context.after(() => app.unmount());
  await vue.nextTick();
  const message = document.querySelector(".message");
  assert.equal(document.querySelectorAll("#app button").length, 1);
  assert.equal(document.querySelector(".meta svg"), null);
  assert.equal(document.querySelector(".meta time").title, "Today 12:30");
  assert.equal(message.textContent, item.message);
  assert.ok(document.querySelector(".unread-label"));
  message.click();
  assert.equal(opened.mock.callCount(), 1);
});

test("one completion switch updates supported nodes without changing individual agent permissions", async (context) => {
  const api = modules["../../../api/sharedClient"].sharedControlPlaneClient.nodeAdmin;
  const updates = [];
  const policies = {
    one: { enabled: false, revision: 3, sessionCompletion: false },
    two: { enabled: true, revision: 7, sessionCompletion: false },
    old: { enabled: true, revision: 1 },
  };
  api.getNotificationPolicy = async (id) => policies[id];
  api.updateNotificationPolicy = async (id, input) => {
    updates.push([id, input]);
    if (input.expectedRevision !== policies[id].revision) throw new Error("conflict");
    return policies[id] = { ...policies[id], ...input, revision: input.expectedRevision + 1 };
  };
  const nodes = Object.keys(policies).map((id) => ({ id, name: id, supportsCompletion: id !== "old" }));
  const policyVersions = vue.reactive({});
  const app = vue.createApp(modules["./NotificationSettings.vue"].default, { page: true, bannersEnabled: vue.ref(true), nodes, policyVersions });
  app.mount("#app");
  context.after(() => app.unmount());
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  await flush();
  const switches = document.querySelectorAll('.policy [role="switch"]');
  assert.equal(switches.length, 3);
  assert.equal(document.querySelectorAll('.notification-settings h3').length, 1);
  const nodeLabels = document.querySelectorAll('.policy .name label');
  assert.deepEqual(Array.from(nodeLabels, label => label.textContent), ["one", "two", "old"]);
  assert.deepEqual(Array.from(nodeLabels, label => label.control), Array.from(switches));
  const master = document.querySelectorAll('[aria-label="navigation.notifications.completion"]');
  assert.equal(master.length, 1);
  master[0].click();
  await flush();
  assert.equal(master[0].getAttribute("aria-checked"), "true");
  assert.equal(switches[0].getAttribute("aria-checked"), "false");
  assert.equal(switches[1].getAttribute("aria-checked"), "true");
  nodeLabels[0].click();
  await flush();
  assert.deepEqual(updates, [["one", { enabled: false, sessionCompletion: true, expectedRevision: 3 }],
    ["two", { enabled: true, sessionCompletion: true, expectedRevision: 7 }],
    ["one", { enabled: true, expectedRevision: 4 }]]);
  assert.equal(master[0].getAttribute("aria-checked"), "true");
  policies.two = { enabled: true, sessionCompletion: false, revision: 9 };
  policyVersions.two = 9;
  await flush();
  assert.match(document.querySelector(".notification-settings").textContent, /completionPartial/);
  master[0].click();
  await flush();
  assert.deepEqual(updates.slice(3), [["two", { enabled: true, sessionCompletion: true, expectedRevision: 9 }]]);
  master[0].click();
  await flush();
  assert.equal(master[0].getAttribute("aria-checked"), "false");
  assert.equal(policies.one.sessionCompletion, false);
  assert.equal(policies.two.sessionCompletion, false);
  assert.equal(policies.old.sessionCompletion, undefined);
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
  const app = vue.createApp({ render: () => vue.h(exports.default, {
    center, sources: [], preferences: manage.value ? { bannersEnabled: vue.ref(true), nodes, policyVersions: center.policyVersions.value } : undefined,
  }) });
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
  assert.equal(document.querySelector('[aria-label="navigation.notifications.completion"]'), null);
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

test("the menu before dismiss turns off banners without opening or reading a notification", async (context) => {
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10000 });
  const scope = { nodeId: "node", instanceId: "inst" };
  const bannersEnabled = vue.ref(true);
  const center = useNotificationCenter({ notifications: async ({ after }) => {
    const revision = after === undefined ? 0 : after + 1;
    const items = revision ? [{ id: `ntf${revision}`, sessionId: "session", revision, read: false,
      title: "Build", message: "Done", level: "success", createdAt: new Date().toISOString() }] : [];
    return { unavailable: [], shards: [{ ...scope, revision, readRevision: 0, hasMore: false, items }] };
  } }, undefined, undefined, bannersEnabled);
  const opened = context.mock.fn();
  const preferences = { bannersEnabled, nodes: [], policyVersions: {} };
  const app = vue.createApp(exports.default, { center, preferences, sources: [], onOpen: opened });
  app.mount("#app");
  context.after(() => app.unmount());
  await center.recover();
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const send = async revision => {
    center.applyEvent({ type: "ai-session.notification.changed", scope, payload: { revision, notificationId: `ntf${revision}` } });
    await flush();
  };
  await send(1);
  document.querySelector(".notification-banner .dismiss").click();
  await flush();
  assert.equal(bannersEnabled.value, true);
  await send(2);
  const trigger = document.querySelector('.notification-banner [aria-haspopup="menu"]');
  assert.ok(trigger.nextElementSibling.matches(".dismiss"));
  trigger.click();
  await flush();
  context.mock.timers.tick(6000);
  await flush();
  const actions = document.querySelectorAll('[role="menuitem"]');
  assert.equal(actions.length, 1);
  assert.equal(actions[0].textContent, "navigation.notifications.disableBanners");
  actions[0].click();
  await flush();
  assert.equal(bannersEnabled.value, false);
  assert.equal(document.querySelector('[role="menu"]'), null);
  await send(3);
  assert.equal(document.querySelector(".notification-banner"), null);
  assert.equal(center.unread.value, 3);
  assert.equal(opened.mock.callCount(), 0);
  assert.equal(center.failed.value, false);
});

test("live banners expire and opening a notification closes the center even without navigation", async (context) => {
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
  const sources = [{ id: scope.instanceId, name: "Local2" }];
  const app = vue.createApp(exports.default, { center, sources, onOpen: (item) => opened.push(item.id) });
  app.mount("#app");
  context.after(() => app.unmount());
  await center.recover();
  const find = (selector) => document.querySelector(selector);
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const send = async () => {
    const revision = items.length + 1;
    const id = `notification-${revision}`;
    items.push({ id, revision, title: id, message: "Content", level: "info", createdAt: new Date().toISOString(), read: false,
      sessionId: "session", sessionCompletion: revision === 1 });
    center.applyEvent({ type: "ai-session.notification.changed", scope, payload: { revision, notificationId: id } });
    await flush();
  };
  await send();
  const checkHeading = (selector) => {
    const heading = find(`${selector} .meta`);
    assert.equal(heading.querySelector(".source").textContent, "Local2");
    assert.equal(heading.querySelector(".source").title, "Local2");
    assert.equal(heading.querySelector(".title").textContent, "notification-1");
    assert.equal(heading.querySelector(".title").title, "notification-1");
  };
  checkHeading(".notification-banner");
  assert.equal(find(".notification-banner time, .notification-banner .unread-label"), null);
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
  checkHeading(".notification-row:last-child");
  assert.equal(find(".notification-row:last-child .message").textContent, "Content");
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
  assert.equal(center.expanded.value, false);
  await flush();
  assert.deepEqual(opened, ["notification-3"]);
  assert.equal(center.unread.value, 2);
  assert.equal(find(".notification-panel"), null);
  find(".notification-trigger").click();
  await flush();
  assert.equal(document.querySelectorAll(".unread-label").length, 2);
  find(".notification-panel .entry").click();
  assert.equal(center.expanded.value, false);
  await flush();
  assert.deepEqual(opened, ["notification-3", "notification-3"]);
  assert.equal(center.unread.value, 2);
  find(".notification-trigger").click();
  await flush();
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
