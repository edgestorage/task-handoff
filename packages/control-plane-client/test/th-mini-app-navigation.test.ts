import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import {
  TH_MINI_APP_NAVIGATION_CHANNEL,
  TH_MINI_APP_NAVIGATION_GUARD_VERSION,
  createThMiniAppNavigationGuardScript,
} from "../src/th-mini-app-navigation.ts";

function runGuard() {
  const messages: Array<Record<string, unknown>> = [];
  const listeners = new Map<string, Array<(event: any) => void>>();
  const parent = { postMessage: (value: Record<string, unknown>) => messages.push(value) };
  const windowObject: Record<string, any> = {
    parent,
    addEventListener: (type: string, listener: (event: any) => void) => {
      const current = listeners.get(type) || [];
      current.push(listener);
      listeners.set(type, current);
    },
    open: () => ({ opened: true }),
  };
  const document = {
    addEventListener: (type: string, listener: (event: any) => void) => {
      const current = listeners.get(`document:${type}`) || [];
      current.push(listener);
      listeners.set(`document:${type}`, current);
    },
  };
  class HTMLFormElement {
    action = "https://example.test/submit";
    submit() {}
  }
  const location = { href: "http://127.0.0.1:8080/api/th-mini-app-runtime/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/pages/index.html" };
  vm.runInNewContext(createThMiniAppNavigationGuardScript(), {
    window: windowObject,
    parent,
    document,
    location,
    URL,
    HTMLFormElement,
  });
  return { messages, listeners, windowObject, HTMLFormElement, location };
}

test("th-mini-app navigation guard blocks external anchors, forms and popups", () => {
  const guard = runGuard();
  let prevented = false;
  const anchor = { href: "https://example.test/leak?secret=1", closest: () => anchor };
  guard.listeners.get("document:click")?.[0]?.({ target: anchor, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);

  let submitPrevented = false;
  const form = new guard.HTMLFormElement();
  guard.listeners.get("document:submit")?.[0]?.({ target: form, preventDefault: () => { submitPrevented = true; } });
  assert.equal(submitPrevented, true);

  const formSubmitPrevented = guard.HTMLFormElement.prototype.submit;
  assert.equal(typeof formSubmitPrevented, "function");
  form.submit();
  assert.equal(guard.windowObject.open("https://example.test/popup"), null);

  assert.deepEqual(guard.messages.map((message) => message.type), ["blocked", "blocked", "blocked", "blocked"]);
  assert.equal(guard.windowObject.__taskHandoffThMiniAppNavigationGuard.channel, TH_MINI_APP_NAVIGATION_CHANNEL);
  assert.equal(guard.windowObject.__taskHandoffThMiniAppNavigationGuard.version, TH_MINI_APP_NAVIGATION_GUARD_VERSION);
});

test("th-mini-app navigation guard allows only the current entry document and reports departure", () => {
  const guard = runGuard();
  let sameDocumentPrevented = false;
  const sameDocument = { href: `${guard.location.href}#details`, closest: () => sameDocument };
  guard.listeners.get("document:click")?.[0]?.({ target: sameDocument, preventDefault: () => { sameDocumentPrevented = true; } });
  assert.equal(sameDocumentPrevented, false);

  let siblingPrevented = false;
  const sibling = { href: "http://127.0.0.1:8080/api/th-mini-app-runtime/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/pages/other.html", closest: () => sibling };
  guard.listeners.get("document:click")?.[0]?.({ target: sibling, preventDefault: () => { siblingPrevented = true; } });
  assert.equal(siblingPrevented, true);

  let dataPrevented = false;
  const data = { href: "data:text/html,package-page#details", closest: () => data };
  guard.listeners.get("document:click")?.[0]?.({ target: data, preventDefault: () => { dataPrevented = true; } });
  assert.equal(dataPrevented, true);

  guard.listeners.get("pagehide")?.[0]?.({});
  assert.deepEqual(guard.messages.map((message) => message.type), ["blocked", "blocked", "departed"]);
  assert.equal(JSON.stringify(guard.messages[2]), JSON.stringify({
    channel: TH_MINI_APP_NAVIGATION_CHANNEL,
    version: TH_MINI_APP_NAVIGATION_GUARD_VERSION,
    type: "departed",
    url: guard.location.href,
  }));
});
