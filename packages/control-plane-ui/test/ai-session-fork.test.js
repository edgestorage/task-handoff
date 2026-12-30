import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";

const { window } = new JSDOM('<main id="app"></main>', { pretendToBeVisual: true });
for (const key of ["window", "document", "Document", "ShadowRoot", "Node", "NodeFilter", "Element", "HTMLElement", "SVGElement", "MutationObserver", "CustomEvent", "Event", "HTMLInputElement"]) globalThis[key] = window[key];
for (const key of ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[key] = window[key].bind(window);
test.after(() => window.close());
const vue = await import("vue");

function compile(file) {
  const source = readFileSync(new URL(`../src/apps/control-plane/${file}`, import.meta.url), "utf8");
  return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
}

function load(compiled, modules) {
  const exports = {};
  new Function("require", "exports", "window", compiled)((name) => {
    assert.ok(name in modules, `Unexpected import: ${name}`);
    return modules[name];
  }, exports, { setTimeout, clearTimeout });
  return exports;
}

const compiledFork = compile("useAiSessionFork.ts");
const projection = load(compile("ai-session-projection.ts"), { vue });
const result = { aiSessionId: "forked-session", providerSessionId: "forked-provider" };
const source = { id: "source-session", actions: { fork: true }, status: "idle" };

function setup() {
  const requests = [];
  const errors = [];
  const selected = [];
  const projected = vue.ref();
  let failNext = false;
  let requestCount = 0;
  const { useAiSessionFork } = load(compiledFork, {
    vue,
    "vue-i18n": { useI18n: () => ({ t: (key) => key }) },
    "../../api/queries": { forkAiSession: async (...args) => {
      requests.push(args);
      if (failNext) {
        failNext = false;
        throw new Error("Request failed");
      }
      return result;
    } },
    "../../i18n/apiError": { translateApiError: (error) => error.message },
    "../../lib/random-id": { createBrowserUuid: () => `request-${++requestCount}` },
    "./ai-session-projection": projection,
    "./useControlPlaneToasts": {
      showControlPlaneToast: (message) => errors.push(message),
      showDelayedControlPlaneLoadingToast: () => ({ dismiss() {} }),
    },
  });
  const fork = useAiSessionFork();
  const request = (session, mode, throughTurnId) => fork.requestFork(
    "instance", session, mode,
    (response) => projected.value?.id === response.aiSessionId && projected.value.providerSessionId === response.providerSessionId ? projected.value : undefined,
    (session) => selected.push(session.id),
    throughTurnId,
  );
  return { ...fork, request, requests, errors, projected, selected, failNext: () => { failNext = true; } };
}

test("current-workspace fork waits for the matching authoritative session", async () => {
  const fork = setup();
  const pending = fork.request(source, "current");
  await Promise.resolve();
  assert.equal(fork.isForking("instance", source.id), true);
  assert.equal(fork.request(source, "current"), undefined);
  assert.deepEqual(fork.requests, [["instance", source.id, { clientRequestId: "request-1", workspace: { mode: "current" } }]]);
  fork.projected.value = { id: result.aiSessionId, providerSessionId: "wrong-provider" };
  await Promise.resolve();
  assert.deepEqual(fork.selected, []);
  fork.projected.value = { id: result.aiSessionId, providerSessionId: result.providerSessionId };
  await pending;
  assert.deepEqual(fork.selected, [result.aiSessionId]);
  assert.equal(fork.isForking("instance", source.id), false);
});

test("a busy fork is consumed by the confirm button, not by closing the dialog", async (context) => {
  const reka = await import("reka-ui");
  const filename = "AiSessionForkConfirmDialog.vue";
  const sourceText = readFileSync(new URL(`../src/components/ai-session/${filename}`, import.meta.url), "utf8");
  const script = compileScript(parse(sourceText, { filename }).descriptor, { id: filename, inlineTemplate: true });
  const compiled = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const Dialog = load(compiled.outputText, {
    vue,
    "vue-i18n": { useI18n: () => ({ t: (key) => key }) },
    "../ui/alert-dialog": { ...reka, AlertDialog: reka.AlertDialogRoot, AlertDialogHeader: "header", AlertDialogFooter: "footer" },
    "../ui/button": { Button: "button" },
  }).default;
  const fork = setup();
  fork.projected.value = { id: result.aiSessionId, providerSessionId: result.providerSessionId };
  let confirmation;
  const app = vue.createApp(() => vue.h(Dialog, {
    open: Boolean(fork.pendingBusyFork.value),
    "onUpdate:open": (open) => { if (!open) fork.pendingBusyFork.value = undefined; },
    onConfirm: () => { confirmation = fork.confirmBusyFork(); },
  }));
  app.mount("#app");
  context.after(() => app.unmount());
  for (const [status, mode] of [["running", "current"], ["waiting", "managed-worktree"]]) {
    const count = fork.requests.length;
    for (const action of ["common.actions.cancel", "sessions.actions.forkConfirm"]) {
      fork.request({ ...source, status }, mode);
      await vue.nextTick();
      assert.equal(fork.requests.length, count);
      const button = [...document.querySelectorAll('[role="alertdialog"] button')].find((item) => item.textContent === action);
      assert.ok(button, action);
      confirmation = undefined;
      button.click();
      await confirmation;
      await vue.nextTick();
      assert.equal(fork.pendingBusyFork.value, undefined);
      assert.equal(fork.requests.length, action === "common.actions.cancel" ? count : count + 1);
    }
    assert.deepEqual(fork.requests[count], ["instance", source.id, { clientRequestId: `request-${count + 1}`, workspace: { mode } }]);
    assert.equal(fork.selected[count], result.aiSessionId);
  }
});

test("unsupported forks are ignored and retrying a historical fork preserves its request ID", async () => {
  const fork = setup();
  await fork.request({ ...source, actions: { fork: false } }, "current");
  assert.deepEqual(fork.requests, []);
  const running = { ...source, status: "running" };
  fork.failNext();
  await fork.request(running, "current", "completed-turn");
  assert.equal(fork.pendingBusyFork.value, undefined);
  assert.deepEqual(fork.errors, ["Request failed"]);
  fork.projected.value = { id: result.aiSessionId, providerSessionId: result.providerSessionId };
  await fork.request(running, "current", "completed-turn");
  assert.equal(fork.requests.length, 2);
  assert.deepEqual(fork.requests[0], ["instance", source.id, { clientRequestId: "request-1", throughTurnId: "completed-turn", workspace: { mode: "current" } }]);
  assert.deepEqual(fork.requests[1], fork.requests[0]);
  assert.deepEqual(fork.selected, [result.aiSessionId]);
});
