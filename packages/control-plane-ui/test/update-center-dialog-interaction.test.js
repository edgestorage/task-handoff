import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate as flush } from "node:timers/promises";
import test from "node:test";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";
import * as presentation from "../src/apps/control-plane/updates/updateCenterPresentation.ts";
import { settings } from "../src/i18n/locales/en-US/settings.ts";

function compileComponent(name, modules) {
  const source = readFileSync(new URL(`../src/apps/control-plane/updates/${name}.vue`, import.meta.url), "utf8");
  const script = compileScript(parse(source, { filename: name }).descriptor, { id: name, inlineTemplate: true });
  const code = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  new Function("require", "exports", code)((key) => {
    assert.ok(modules[key], `Unexpected import ${key}`);
    return modules[key];
  }, exports);
  return exports.default;
}

const appTarget = (instanceId, status = "available") => ({
  id: `app:${instanceId}:codex`, nodeId: "node-a", kind: "app", instanceId, appId: "codex", name: "Codex", owner: "Development",
  currentVersion: "1.0", availableVersion: status === "available" ? "2.0" : "1.0", status, canUpdate: true,
});
function translate(key, values) {
  const value = key.split('.').reduce((result, part) => result?.[part], { settings, common: { actions: { update: "Update", close: "Close", cancel: "Cancel" } } });
  return typeof value === "string" ? value.replace(/\{(\w+)\}/g, (_, name) => String(values?.[name] ?? `{${name}}`)) : key;
}

// Real Reka dialogs and filters exercise focus and interaction; layout-only wrappers use native elements.
test("grouped updates preserve identity, confirmations revalidate, and events own the visible result", async (context) => {
  const { window } = new JSDOM('<button id="entry">Update center entry</button><main id="app"></main>', { pretendToBeVisual: true, url: "http://localhost" });
  for (const key of ["window", "document", "Document", "ShadowRoot", "Node", "NodeFilter", "Element", "HTMLElement", "SVGElement", "MutationObserver", "CustomEvent", "Event", "MouseEvent", "KeyboardEvent", "HTMLInputElement"]) globalThis[key] = window[key];
  for (const key of ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[key] = window[key].bind(window);
  const vue = await import("vue");
  const reka = await import("reka-ui");
  const calls = [];
  let updateRequest;
  let checkRequest;
  const wrapper = (tag) => ({ setup: (_, { slots }) => () => vue.h(tag, slots.default?.()) });
  const modules = {
    vue,
    "@lucide/vue": await import("@lucide/vue"),
    "vue-i18n": { useI18n: () => ({ t: translate }) },
    "../../../api/queries": {
      checkNodeUpdate: (...args) => { calls.push(["check", ...args]); return checkRequest; },
      applyNodeUpdate: (...args) => { calls.push(["node", ...args]); return updateRequest; },
      updateInstanceApp: (...args) => { calls.push(["app", ...args]); return updateRequest; },
    },
    "../../../i18n/apiError": { translateApiError: (error) => error.message },
    "../../../lib/random-id": { createBrowserUuid: () => "request-id" },
    "../../../components/nodeIcon": await import("../src/components/nodeIcon.ts"),
    "../../../components/ui/button": { Button: wrapper("button") },
    "../../../components/ui/dialog": { Dialog: reka.DialogRoot, DialogContent: reka.DialogContent, DialogTitle: reka.DialogTitle, DialogDescription: reka.DialogDescription, DialogClose: reka.DialogClose },
    "../../../components/ui/alert-dialog": {
      AlertDialog: reka.AlertDialogRoot, AlertDialogContent: reka.AlertDialogContent, AlertDialogTitle: reka.AlertDialogTitle,
      AlertDialogDescription: reka.AlertDialogDescription, AlertDialogCancel: reka.AlertDialogCancel, AlertDialogAction: reka.AlertDialogAction,
      AlertDialogHeader: wrapper("header"), AlertDialogFooter: wrapper("footer"),
    },
    "../../../components/ui/scroll-area": { ScrollArea: wrapper("div") },
    "../../../components/ui/toggle-group": { ToggleGroup: reka.ToggleGroupRoot, ToggleGroupItem: reka.ToggleGroupItem },
    "./updateCenterPresentation": presentation,
  };
  modules["./UpdateCenterRow.vue"] = compileComponent("UpdateCenterRow", modules);
  const Dialog = compileComponent("UpdateCenterDialog", modules);
  const props = vue.shallowReactive({
    open: true, supported: true, targets: [appTarget("instance-a", "current"), appTarget("instance-b")],
    desktop: { state: vue.shallowRef() }, syncing: false, checking: false, canCheck: true, loading: false, hasMore: true,
    summary: { available: 8, active: 0 }, returnFocus: () => document.getElementById("entry").focus(),
  });
  let more = 0;
  const app = vue.createApp({ setup: () => () => vue.h(Dialog, { ...props, onMore: () => more++, "onUpdate:open": (value) => { props.open = value; } }) });
  app.mount("#app");
  context.after(() => { app.unmount(); window.close(); });
  const tick = async () => { await flush(); await vue.nextTick(); };
  const clickText = async (label) => {
    const button = [...document.querySelectorAll("button")].find((item) => item.textContent.trim() === label || item.getAttribute('aria-label') === label);
    assert.ok(button, label); button.click(); await tick();
  };
  const applyButton = () => document.querySelector('.row-action button');
  await tick();

  // Duplicate instance names stay separate; equal versions have no arrow.
  assert.equal(document.querySelectorAll('.update-row').length, 1);
  assert.equal(document.querySelector('.center-filter[data-state="on"]').textContent, 'Updates');
  await clickText("All");
  assert.equal(document.querySelectorAll('.bucket-title').length, 2);
  assert.equal(document.querySelectorAll('.row-version svg').length, 1);
  assert.match(document.querySelector('.center-description').textContent, /8 available/);
  await clickText("Updates");
  assert.equal(document.querySelectorAll('.update-row').length, 1);
  await clickText("Load more");
  assert.equal(more, 1);
  await clickText("Needs attention");
  assert.match(document.querySelector('.center-empty').textContent, /loaded items/);
  await clickText("All");

  // Cancel has no side effect and restores focus to the same update action.
  applyButton().focus(); applyButton().click(); await tick();
  assert.match(document.querySelector('[role="alertdialog"]').textContent, /Development/);
  assert.equal(calls.length, 0);
  await clickText("Cancel");
  assert.equal(calls.length, 0);
  assert.equal(document.activeElement, applyButton());

  // An authoritative change while confirming invalidates the selected update.
  applyButton().click(); await tick();
  props.targets = [props.targets[0], { ...props.targets[1], availableVersion: "3.0" }];
  await tick(); await clickText("Confirm update");
  assert.equal(calls.length, 0);
  assert.match(document.querySelector('.row-message').textContent, /no longer the version/);

  // Submission is single-flight and does not invent success before an event.
  const request = Promise.withResolvers(); updateRequest = request.promise;
  applyButton().click(); await tick(); await clickText("Confirm update");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ["app", "instance-b", "codex", "request-id"]);
  assert.equal(applyButton().disabled, true);
  assert.match(document.querySelectorAll('.row-status')[1].textContent, /Update available/);
  request.resolve(); await tick();
  props.targets = [props.targets[0], { ...props.targets[1], currentVersion: "3.0", status: "current", task: { id: "job", state: "succeeded", phase: "verify" } }];
  await tick();
  assert.equal(applyButton(), null);
  assert.match(document.querySelectorAll('.row-status')[1].textContent, /Updated/);
  assert.equal(document.querySelectorAll('.row-version svg').length, 0);

  // Fresh node preflight is required; a new active task invalidates confirmation.
  const node = { id: "node", nodeId: "node-a", kind: "node", name: "Node A", channel: "stable", currentVersion: "1.0", availableVersion: "2.0", status: "available", canUpdate: true };
  props.targets = [node];
  checkRequest = Promise.resolve({ supported: true, updateAvailable: true, channel: "stable", currentVersion: "1.0", availableVersion: "2.0", preflightToken: "token", impact: { restartInstanceCount: 2, activeInstanceCount: 1, stoppedInstanceCount: 0 } });
  await tick(); applyButton().click(); await tick();
  assert.equal(calls[1][0], "check");
  assert.match(document.querySelector('[role="alertdialog"]').textContent, /2 running/);
  props.targets = [{ ...node, task: { id: "node-job", state: "active", phase: "installing", percent: 42 } }];
  await tick(); await clickText("Confirm update");
  assert.equal(calls.some(([kind]) => kind === "node"), false);
  assert.equal(document.querySelector('[role="progressbar"]').getAttribute('aria-valuenow'), '42');

  // The latest successful preflight token is submitted only after explicit confirmation.
  props.targets = [node];
  await tick(); applyButton().click(); await tick(); await clickText("Confirm update");
  assert.deepEqual(calls.at(-1), ["node", "node-a", { channel: "stable", targetVersion: "2.0", preflightToken: "token" }]);

  // Failures stay beside the affected target and do not overwrite its authoritative status.
  props.targets = [appTarget("instance-c")];
  updateRequest = Promise.resolve().then(() => { throw new Error("Update request failed"); });
  // Start the rejection only once the request is consumed.
  updateRequest.catch(() => {});
  await tick(); applyButton().click(); await tick(); await clickText("Confirm update");
  assert.match(document.querySelector('.update-row [role="alert"]').textContent, /Update request failed/);
  assert.match(document.querySelector('.row-status').textContent, /Update available/);

  // Desktop progress and ready-to-restart states use the same filters and keep active tasks first.
  props.targets = [{ ...node, task: { id: "node-job", state: "active", phase: "installing", percent: 42 } }];
  props.desktop.state.value = { phase: "downloaded", currentVersion: "1.0", availableVersion: "2.0", capabilities: { install: true, download: true } };
  await tick();
  assert.equal(document.querySelector('.group-title').textContent, "In progress");
  assert.match(document.querySelectorAll('.group-title')[1].textContent, /Desktop/);
  await clickText("Updates");
  assert.equal(document.querySelectorAll('.update-row').length, 2);
  props.desktop.state.value = { ...props.desktop.state.value, phase: "downloading", progress: { percent: 73 } };
  await tick();
  assert.equal(document.querySelectorAll('.center-group').length, 1);
  assert.equal(document.querySelector('[role="progressbar"]').getAttribute('aria-valuenow'), '73');
  await clickText("Close");
  assert.equal(document.activeElement.id, "entry");
  assert.equal(props.targets[0].task.state, "active");

  // A preflight from an earlier opening must not show a surprise confirmation after reopening.
  props.targets = [node];
  props.desktop.state.value = undefined;
  props.open = true;
  const delayedCheck = Promise.withResolvers();
  checkRequest = delayedCheck.promise;
  await tick(); applyButton().click(); await tick();
  await clickText("Close");
  props.open = true;
  await tick();
  delayedCheck.resolve({ supported: true, updateAvailable: true, channel: "stable", currentVersion: "1.0", availableVersion: "2.0", preflightToken: "late-token", impact: { restartInstanceCount: 0, activeInstanceCount: 0, stoppedInstanceCount: 0 } });
  await tick();
  assert.equal(document.querySelector('[role="alertdialog"]'), null);
  await clickText("Close");
});
