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

function playbackClock(context) {
  const frames = new Map();
  let frameId = 0;
  let time = 0;
  context.mock.method(performance, "now", () => time);
  context.mock.method(globalThis, "requestAnimationFrame", (callback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  context.mock.method(globalThis, "cancelAnimationFrame", (id) => frames.delete(id));
  return () => {
    time += 40;
    for (const [id, callback] of [...frames]) {
      frames.delete(id);
      callback(time);
    }
  };
}

test("larger live backlogs advance faster without jumping to the end", async (context) => {
  const advance = playbackClock(context);
  const views = [20, 160, 2000, 60000].map((size) => {
    const view = start(context);
    view.content.value += "字".repeat(size);
    return view;
  });
  await nextTick();
  for (const view of views) {
    assert.equal(view.displayContent.value, "initial");
    assert.equal(view.revealEnabled.value, true);
  }
  advance();
  let previousCount = 0;
  for (const view of views) {
    const count = view.displayContent.value.length - "initial".length;
    assert.ok(count > previousCount);
    assert.notEqual(view.displayContent.value, view.content.value);
    previousCount = count;
  }
  for (let frame = 0; frame < 50; frame++) advance();
  for (const view of views) assert.equal(view.displayContent.value, view.content.value);
});

test("finishing a visible stream plays the remaining text progressively", async (context) => {
  const advance = playbackClock(context);
  const view = start(context);
  view.content.value += "c".repeat(75);
  await nextTick();
  view.streaming.value = false;
  await nextTick();
  assert.equal(view.displayContent.value, "initial");
  assert.equal(view.revealEnabled.value, true);
  assert.equal(view.pacingFinal.value, false);
  advance();
  assert.notEqual(view.displayContent.value, "initial");
  assert.notEqual(view.displayContent.value, view.content.value);
  for (let frame = 0; frame < 30; frame++) advance();
  assert.equal(view.pacingFinal.value, true);
  assert.equal(view.displayContent.value, view.content.value);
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
