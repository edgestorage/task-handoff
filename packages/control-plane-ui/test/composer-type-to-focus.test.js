import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  pretendToBeVisual: true,
  url: "https://panel.example/",
});
const { window } = dom;
for (const key of ["window", "document", "Element", "HTMLElement", "KeyboardEvent", "Event"]) {
  if (window[key] !== undefined) globalThis[key] = window[key];
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
window.Element.prototype.checkVisibility = function checkVisibility() {
  return !this.closest?.("[data-hidden]");
};

const { registerComposerTypeToFocus } = await import("../src/components/ai-session/composerTypeToFocus.ts");

after(() => {
  dom.window.close();
});

function makeTarget(element, overrides = {}) {
  const calls = { focus: 0, inserted: [] };
  const unregister = registerComposerTypeToFocus({
    element: () => element,
    canFocus: () => true,
    focus: () => { calls.focus += 1; },
    insertText: (text) => { calls.inserted.push(text); },
    ...overrides,
  });
  return { calls, unregister };
}

function press(key, init = {}) {
  const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  document.body.dispatchEvent(event);
  return event;
}

function composerElement() {
  const element = document.createElement("form");
  document.body.append(element);
  return element;
}

test("typing a printable character while nothing is focused inserts it into the composer", () => {
  const element = composerElement();
  const target = makeTarget(element);
  try {
    const event = press("a");
    assert.equal(event.defaultPrevented, true);
    assert.deepEqual(target.calls.inserted, ["a"]);
  } finally {
    target.unregister();
    element.remove();
  }
});

test("an IME composition start focuses the composer without inserting text", () => {
  const element = composerElement();
  const target = makeTarget(element);
  try {
    const event = press("Process");
    assert.equal(event.defaultPrevented, false);
    assert.equal(target.calls.focus, 1);
    assert.deepEqual(target.calls.inserted, []);
  } finally {
    target.unregister();
    element.remove();
  }
});

test("typing inside an existing text field or editor is not hijacked", () => {
  const element = composerElement();
  const target = makeTarget(element);
  const textarea = document.createElement("textarea");
  const editor = document.createElement("div");
  editor.setAttribute("contenteditable", "true");
  editor.setAttribute("tabindex", "0");
  document.body.append(textarea, editor);
  try {
    textarea.focus();
    assert.equal(press("a").defaultPrevented, false);
    editor.focus();
    assert.equal(press("b").defaultPrevented, false);
    assert.deepEqual(target.calls.inserted, []);
  } finally {
    target.unregister();
    textarea.remove();
    editor.remove();
    element.remove();
  }
});

test("focused keyboard surfaces such as remote desktop keep their own key input", () => {
  const element = composerElement();
  const target = makeTarget(element);
  const surface = document.createElement("div");
  surface.setAttribute("tabindex", "0");
  surface.setAttribute("data-composer-type-to-focus", "ignore");
  document.body.append(surface);
  try {
    surface.focus();
    assert.equal(press("a").defaultPrevented, false);
    assert.deepEqual(target.calls.inserted, []);
  } finally {
    target.unregister();
    surface.remove();
    element.remove();
  }
});

test("modified keys and non-text keys do not steal focus", () => {
  const element = composerElement();
  const target = makeTarget(element);
  try {
    for (const [key, init] of [["a", { ctrlKey: true }], ["a", { metaKey: true }], ["a", { altKey: true }], ["Enter", {}], ["Backspace", {}], ["ArrowLeft", {}], ["Tab", {}]]) {
      assert.equal(press(key, init).defaultPrevented, false, `${key} ${JSON.stringify(init)}`);
    }
    assert.deepEqual(target.calls.inserted, []);
  } finally {
    target.unregister();
    element.remove();
  }
});

test("hidden or busy composers are ignored", () => {
  const hidden = composerElement();
  hidden.setAttribute("data-hidden", "");
  const busy = composerElement();
  const hiddenTarget = makeTarget(hidden);
  const busyTarget = makeTarget(busy, { canFocus: () => false });
  try {
    assert.equal(press("a").defaultPrevented, false);
    assert.deepEqual(hiddenTarget.calls.inserted, []);
    assert.deepEqual(busyTarget.calls.inserted, []);
  } finally {
    hiddenTarget.unregister();
    busyTarget.unregister();
    hidden.remove();
    busy.remove();
  }
});

test("an open overlay outside the composer blocks type-to-focus", () => {
  const element = composerElement();
  const target = makeTarget(element);
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("data-state", "open");
  const button = document.createElement("button");
  dialog.append(button);
  document.body.append(dialog);
  try {
    button.focus();
    assert.equal(press("a").defaultPrevented, false);
    assert.deepEqual(target.calls.inserted, []);
  } finally {
    target.unregister();
    dialog.remove();
    element.remove();
  }
});

test("the most recently registered visible composer wins", () => {
  const first = composerElement();
  const second = composerElement();
  const firstTarget = makeTarget(first);
  const secondTarget = makeTarget(second);
  try {
    assert.equal(press("a").defaultPrevented, true);
    assert.deepEqual(firstTarget.calls.inserted, []);
    assert.deepEqual(secondTarget.calls.inserted, ["a"]);
  } finally {
    firstTarget.unregister();
    secondTarget.unregister();
    first.remove();
    second.remove();
  }
});

test("AiSessionComposer registers the global type-to-focus behavior", () => {
  const composer = readFileSync(new URL("../src/components/ai-session/AiSessionComposer.vue", import.meta.url), "utf8");
  assert.match(composer, /registerComposerTypeToFocus\(\{/);
  assert.match(composer, /element: \(\) => composerEl\.value/);
  assert.match(composer, /canFocus: \(\) => Boolean\(inputEl\.value\?\.read\(\)\) && !props\.busy/);
});
