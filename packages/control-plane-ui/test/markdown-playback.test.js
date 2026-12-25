import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<main></main>", { pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
test.after(() => window.close());

const { effectScope, nextTick, ref } = await import("vue");
const { useMarkdownPlayback } = await import("../src/components/ai-session/useMarkdownPlayback.ts");

function start(context) {
  const scope = effectScope();
  context.after(() => scope.stop());
  const key = ref("message");
  const content = ref("initial");
  const streaming = ref(true);
  const playback = scope.run(() => useMarkdownPlayback(key, content, streaming));
  return { key, content, streaming, ...playback };
}

async function visibility(state) {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
  document.dispatchEvent(new window.Event("visibilitychange"));
  await nextTick();
}

test("a burst or accumulated backlog skips the queue, then small live additions animate", async (context) => {
  const view = start(context);
  assert.equal(view.displayContent.value, "initial");
  assert.equal(view.revealEnabled.value, false);
  view.content.value += "x".repeat(2000);
  await nextTick();
  assert.equal(view.displayContent.value, view.content.value);
  assert.equal(view.revealEnabled.value, false);
  view.content.value += "a".repeat(80);
  await nextTick();
  assert.equal(view.revealEnabled.value, true);
  assert.notEqual(view.displayContent.value, view.content.value);
  view.content.value += "b".repeat(80);
  await nextTick();
  assert.equal(view.displayContent.value, view.content.value);
  view.content.value += "c".repeat(75);
  await nextTick();
  view.streaming.value = false;
  await nextTick();
  assert.equal(view.displayContent.value, view.content.value);
  assert.equal(view.pacingFinal.value, true);
  assert.equal(view.revealEnabled.value, false);
});

test("hidden completion restores the final snapshot without replay on return", async (context) => {
  const view = start(context);
  await nextTick();
  view.content.value += " queued";
  await nextTick();
  assert.equal(view.revealEnabled.value, true);
  await visibility("hidden");
  assert.equal(view.revealEnabled.value, false);
  assert.equal(view.displayContent.value, view.content.value);
  view.content.value += " completed";
  view.streaming.value = false;
  await nextTick();
  await visibility("visible");
  assert.equal(view.displayContent.value, view.content.value);
  assert.equal(view.pacingFinal.value, true);
  assert.equal(view.revealEnabled.value, false);
});

test("a live stream resumes from the latest text and only paces new deltas", async (context) => {
  const view = start(context);
  await nextTick();
  await visibility("hidden");
  view.content.value += " while away";
  await nextTick();
  await visibility("visible");
  assert.equal(view.displayContent.value, view.content.value);
  assert.equal(view.revealEnabled.value, false);
  view.content.value += " live";
  await nextTick();
  assert.equal(view.revealEnabled.value, true);
  assert.equal(view.displayContent.value, "initial while away");
  view.key.value = "other";
  view.content.value = "restored";
  await nextTick();
  assert.equal(view.displayContent.value, "restored");
  assert.equal(view.revealEnabled.value, false);
});
