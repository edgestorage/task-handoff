import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";
import { settings } from "../src/i18n/locales/zh-CN/settings.ts";

test("device login shows confirmation until Codex finishes and only offers reload if still required", async (context) => {
  const { window } = new JSDOM("<main></main>");
  for (const key of ["window", "document", "Element", "HTMLElement", "SVGElement"]) globalThis[key] = window[key];
  const vue = await import("vue");
  const copy = settings.codexSubscription;
  const snapshot = vue.ref({ state: "not-authenticated", loginPending: false, reloadRequired: false });
  const login = async () => {
    snapshot.value = { ...snapshot.value, loginPending: true };
    return { interaction: { kind: "device-code", userCode: "TEST-CODE", verificationUrl: "https://example.test" } };
  };
  const modules = {
    vue, "@lucide/vue": await import("@lucide/vue"),
    "vue-i18n": { useI18n: () => ({ t: (key) => copy[key.split(".").at(-1)] ?? key }) },
    "../../../api/sharedClient": { sharedControlPlaneClient: { agentSubscriptions: { login } } },
    "../../../lib/desktopBridge": { canUseDesktopBrowserContext: () => false },
    "../../../i18n/index": { useControlPlaneLocale: () => ({ locale: "zh-CN" }) },
    "../../../components/AiAgentIcon.vue": { __esModule: true, default: "i" },
    "../../../components/ui/badge": { Badge: "span" },
    "../../../components/ui/button": { Button: "button" },
    "../../../components/ui/dialog": {
      Dialog: { props: ["open"], setup: (props, { slots }) => () => props.open ? vue.h("aside", slots.default()) : null },
      DialogContent: "div", DialogHeader: "header", DialogTitle: "h2", DialogDescription: "p", DialogFooter: "footer", DialogClose: "div",
    },
    "../useCodexSubscription": { useCodexSubscription: () => ({
      capabilities: vue.ref({ status: true, loginInteractions: ["device-code"] }), snapshot,
      ready: vue.computed(() => snapshot.value.state === "authenticated" && !snapshot.value.loginPending && !snapshot.value.reloadRequired),
      error: vue.ref(), loading: vue.ref(false), usage: vue.ref(), refresh: async () => {},
    }) },
  };
  const filename = "CodexSubscriptionSettings.vue";
  const file = new URL(`../src/apps/control-plane/settings/${filename}`, import.meta.url);
  const script = compileScript(parse(readFileSync(file, "utf8"), { filename }).descriptor, { id: filename, inlineTemplate: true });
  const code = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function("require", "exports", code)((name) => modules[name] ?? {}, exports);
  const app = vue.createApp(exports.default, { instances: [{ id: "instance-a", name: "Test" }] });
  app.mount("main");
  context.after(() => { app.unmount(); window.close(); });
  const dialog = () => document.querySelector("aside");
  const update = async (change) => { snapshot.value = { ...snapshot.value, ...change }; await vue.nextTick(); };
  document.querySelector(".actions button").click();
  await flush();
  dialog().querySelector(".code-field button").click();
  await flush();
  assert.ok(dialog().textContent.includes(copy.copyFailed));
  await update({ state: "unverified", reloadRequired: true });
  assert.ok(dialog().querySelector('[role="status"] .animate-spin'));
  assert.equal(dialog().querySelector("code, a, [role=alert]"), null);
  assert.ok(!document.querySelector(".subscription").textContent.includes(copy.reloadRequired));
  await update({ state: "authenticated", reloadRequired: false });
  assert.ok(dialog().querySelector('[role="status"] .animate-spin'));
  await update({ loginPending: false });
  assert.equal(dialog(), null);
  assert.ok(document.querySelector(".subscription").textContent.includes(copy.stateAuthenticated));
  document.querySelector(".actions button").click();
  await flush();
  assert.ok(dialog().querySelector("code"));
  await update({ state: "unverified", reloadRequired: true });
  await update({ loginPending: false });
  assert.equal(dialog(), null);
  assert.ok(document.querySelector(".actions button").textContent.includes(copy.reload));
});
