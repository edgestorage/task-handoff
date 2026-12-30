import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { Virtualizer } from "@tanstack/vue-virtual";
import { nextTick, ref, shallowRef, watch } from "vue";
import { FakeAnimationFrameScheduler } from "../../../test/support/streaming-test-tools.mjs";
import { createConversationSendMotion } from "../src/components/ai-session/conversationSendMotion.ts";
import { createStreamingScrollFollow, distanceFromBottom, STREAMING_SCROLL_FOLLOW_THRESHOLD } from "../src/lib/streaming-scroll-follow.ts";

const receipt = { sessionId: "current", action: "send", turnId: "new", messageId: "outgoing" };

function panelSend(viewport, scrollFollow, sendAiSessionMessage, { turn = { top: 150, bottom: 480 }, mode = "full", turns = [{ id: "old" }] } = {}) {
  const panel = readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
  const motion = panel.slice(panel.indexOf("const sendMotion ="), panel.indexOf(";", panel.indexOf("const sendMotion =")) + 1);
  const send = panel.slice(panel.indexOf("function latestConversationTurnVisible("), panel.indexOf("async function executeSelectedSessionCommand("));
  const content = turn && {
    dataset: { latestTurnSession: "current" },
    getBoundingClientRect: () => turn,
    firstElementChild: { getBoundingClientRect: () => turn },
  };
  viewport.getBoundingClientRect = () => ({ top: 50, bottom: 650 });
  viewport.querySelectorAll = () => content ? [content] : [];
  const scope = {
    createConversationSendMotion, scrollFollow, distanceFromBottom, STREAMING_SCROLL_FOLLOW_THRESHOLD,
    detailScrollViewport: viewport, effectiveTimelineViewMode: { value: mode },
    detailEl: { value: { querySelector: () => ({ getBoundingClientRect: () => ({ bottom: 100 }) }) } },
    composerStackEl: { value: { getBoundingClientRect: () => ({ top: 490 }) } },
    userDetailLayoutGuard: { cancel() {} },
    props: { instance: { id: "instance" } }, selectedSession: { value: { id: "current" } },
    selectedConversationSession: {}, aiSessionTurns: () => turns, aiSessionActionBusy: {},
    messageDraft: { value: "test" }, messageAttachments: { value: [] }, messageMentionBindings: {},
    sendingConversation: {}, composerEl: {}, mentionMessageForBindings: () => ({}),
    uploadMessageAttachments: async () => [], aiSessionMessageText: (text) => text,
    supportsAiSessionAttachmentOnlyMessages: () => true, supportsAiSessionMessageMentions: () => false,
    sendAiSessionMessage, clearAiSessionDraft() {}, nextTick: async () => {},
    translateApiError: (error) => { throw error; }, t: () => "", showControlPlaneToast() {},
  };
  return new Function(...Object.keys(scope), `${stripTypeScriptTypes(motion + send)}\nreturn { sendSelectedSessionMessage, sendMotion };`)(...Object.values(scope));
}

test("summary changes do not cancel a pending motion, but reconnection and selection changes do", async (context) => {
  const panel = readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
  const start = panel.indexOf("watch([", panel.indexOf("provide(conversationSendPromptKey"));
  const source = panel.slice(start, panel.indexOf("onBeforeUnmount(sendMotion.cancel)", start));
  const selectedSession = ref({ id: "current" });
  const recoveryRevision = shallowRef(0);
  const cancel = context.mock.fn();
  const scope = {
    watch, selectedSession, recoveryRevision, props: { instance: { id: "instance" } },
    effectiveTimelineViewMode: ref("full"), historyMode: ref(false), showNewSession: ref(false),
    sendMotion: { cancel }, sendingConversation: ref(true),
  };
  const stop = new Function(...Object.keys(scope), `return ${source}`)(...Object.values(scope));
  context.after(stop);
  selectedSession.value = { id: "current", status: "running" };
  await nextTick();
  assert.equal(cancel.mock.callCount(), 0);
  recoveryRevision.value += 1;
  await nextTick();
  assert.equal(cancel.mock.callCount(), 1);
  selectedSession.value = { id: "other" };
  await nextTick();
  assert.equal(cancel.mock.callCount(), 2);
});

test("sending stays pinned through virtual row measurement and composer collapse before paint", async () => {
  const frames = new FakeAnimationFrameScheduler();
  const viewport = { clientHeight: 600, scrollHeight: 1760, scrollTop: 1160, scrollTo() {} };
  const follow = createStreamingScrollFollow(() => viewport, { requestFrame: frames.requestAnimationFrame, cancelFrame: frames.cancelAnimationFrame });
  follow.jumpLatest();
  const options = {
    count: 3, estimateSize: () => 420, anchorTo: "end", gap: 24, scrollEndThreshold: 48,
    initialRect: { width: 720, height: viewport.clientHeight }, initialOffset: viewport.scrollTop,
    getScrollElement: () => viewport,
    scrollToFn: (offset, { adjustments }) => { viewport.scrollTop = offset + (adjustments ?? 0); },
  };
  const list = new Virtualizer(options);
  list.scrollElement = viewport;
  const { sendSelectedSessionMessage, sendMotion } = panelSend(viewport, follow, async () => receipt);
  await sendSelectedSessionMessage();
  list.setOptions({ ...options, count: 4 });
  list.getVirtualItems();
  list.resizeItem(3, 120);
  sendMotion.rendered({ ...receipt, row: { isConnected: true, querySelector: () => ({}) } });
  viewport.scrollHeight = list.getTotalSize() + 452;
  follow.notifyContentResize();
  frames.step();
  assert.equal(distanceFromBottom(viewport), 0);
  viewport.scrollHeight -= 84;
  follow.notifyContentResize();
  assert.equal(distanceFromBottom(viewport), 0);
  assert.equal(follow.isAutoScrolling(), false);
});

for (const [label, options, shouldFollow] of [
  ["last turn partially visible above the composer", { turn: { top: 480, bottom: 950 } }, true],
  ["long last turn spanning the viewport", { turn: { top: -200, bottom: 950 } }, true],
  ["last turn covered by the composer", { turn: { top: 490, bottom: 950 } }, false],
  ["only retained space below the sticky header", { turn: { top: -100, bottom: 100 } }, false],
  ["last turn outside the virtual window", { turn: null }, false],
  ["first message in an empty session", { turn: null, turns: [] }, true],
  ["compact mode away from the bottom", { mode: "compact" }, false],
]) {
  test(`send scroll policy: ${label}`, async (context) => {
    const frames = new FakeAnimationFrameScheduler();
    const viewport = { clientHeight: 600, scrollHeight: 1760, scrollTop: 800 };
    const follow = createStreamingScrollFollow(() => viewport, { requestFrame: frames.requestAnimationFrame, cancelFrame: frames.cancelAnimationFrame });
    follow.stopFollowing();
    const { sendSelectedSessionMessage, sendMotion } = panelSend(viewport, follow, async () => receipt, options);
    context.after(sendMotion.cancel);
    await sendSelectedSessionMessage();
    assert.equal(viewport.scrollTop, shouldFollow ? 1160 : 800);
    assert.equal(follow.isFollowing(), shouldFollow);
    viewport.scrollHeight += 120;
    follow.notifyContentResize();
    assert.equal(viewport.scrollTop, shouldFollow ? 1280 : 800);
  });
}

test("scrolling up during send keeps the reader's position after acknowledgement", async () => {
  const frames = new FakeAnimationFrameScheduler();
  const viewport = { clientHeight: 600, scrollHeight: 1760, scrollTop: 1160 };
  const follow = createStreamingScrollFollow(() => viewport, { requestFrame: frames.requestAnimationFrame, cancelFrame: frames.cancelAnimationFrame });
  const { sendSelectedSessionMessage, sendMotion } = panelSend(viewport, follow, async () => {
    sendMotion.cancel();
    follow.pauseFollowing(true);
    viewport.scrollTop -= 180;
    follow.handleScroll();
    return receipt;
  });
  await sendSelectedSessionMessage();
  viewport.scrollHeight += 144;
  follow.notifyContentResize();
  frames.step();
  assert.equal(viewport.scrollTop, 980);
  assert.equal(follow.isFollowing(), false);
});

function setup(context, { reduced = false, height = 48, hasAttachments = false } = {}) {
  const previous = globalThis.window;
  globalThis.window = { matchMedia: () => ({ matches: reduced }) };
  const animations = [];
  const motion = createConversationSendMotion();
  context.after(() => {
    motion.cancel();
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  const row = {
    isConnected: true,
    querySelector(selector) {
      return {
        offsetHeight: height,
        animate(frames, options) {
          const animation = { selector, frames, options, cancel: context.mock.fn() };
          animations.push(animation);
          return animation;
        },
      };
    },
  };
  const prompt = { ...receipt, hasAttachments, row };
  return { motion, animations, prompt, acknowledge: motion.begin("current", "old") };
}

for (const first of ["receipt", "prompt"]) {
  test(`send motion plays once with ${first} first, including after virtual row updates`, (context) => {
    const { motion, animations, prompt, acknowledge } = setup(context);
    if (first === "receipt") acknowledge(receipt);
    else motion.rendered(prompt);
    assert.equal(animations.length, 0);
    if (first === "receipt") motion.rendered(prompt);
    else acknowledge(receipt);
    motion.rendered(prompt);
    motion.rendered({ ...prompt, row: { ...prompt.row } });
    assert.equal(animations.length, 1);
    assert.equal(animations[0].selector, ".ai-session-timeline-message");
    assert.equal(animations[0].frames[0].transform, "translateY(24px) scale(0.97)");
    assert.equal(motion.entering("current", "new"), false);
    motion.cancel();
    assert.ok(animations.every((motion) => motion.cancel.mock.callCount() === 1));
  });
}

test("turn layout may start before the bubble but never re-enters the previous turn", (context) => {
  const { motion, acknowledge } = setup(context);
  assert.equal(motion.sendingFrom("current", "old"), true);
  assert.equal(motion.sendingFrom("other", "old"), false);
  assert.equal(motion.entering("current", "old"), false);
  assert.equal(motion.entering("other", "new"), false);
  assert.equal(motion.entering("current", "new"), true);
  acknowledge(receipt);
  assert.equal(motion.entering("current", "unrelated"), false);
  assert.equal(motion.entering("current", "new"), true);
  motion.cancel();
  assert.equal(motion.entering("current", "new"), false);
  assert.equal(motion.sendingFrom("current", "old"), false);
});

for (const order of ["previous-first", "incoming-first", "delayed"]) {
  test(`send hands off painted slack and updates the historical virtual row: ${order}`, (context) => {
    const { motion, acknowledge } = setup(context);
    const timeline = readFileSync(new URL("../src/components/ai-session/AiSessionTimelineView.vue", import.meta.url), "utf8");
    const sync = timeline.slice(timeline.indexOf("function syncTurnHeight("), timeline.indexOf("watch(() => conversationMotion?.following()"));
    const latest = timeline.slice(timeline.indexOf("function isLatestTurn("), timeline.indexOf("function sessionTurn("));
    const turns = { value: [{ id: "old" }] };
    const previous = { dataset: { index: "0" }, getBoundingClientRect: () => ({ height: painted }) };
    let painted = 600.99;
    const incoming = { dataset: { index: "1" } };
    const resizeItem = context.mock.fn();
    const observeLatestTurnHeight = context.mock.fn((row) => ({ row, measure() {} }));
    const scope = {
      props: { session: { id: "current", activeTurnId: "new", turns: turns.value } }, turns,
      conversationMotion: { motion }, ResizeObserver: class {}, observeLatestTurnHeight,
      turnVirtualizer: { value: { resizeItem } }, latestHeight: { row: previous, dispose() { painted = 350.01; } },
    };
    const measure = new Function(...Object.keys(scope), `${stripTypeScriptTypes(sync + latest)}\nreturn syncTurnHeight;`)(...Object.values(scope));
    if (order === "delayed") measure(previous, 0);
    acknowledge(receipt);
    turns.value.push({ id: "new" });
    if (order === "previous-first") measure(previous, 0);
    assert.equal(painted, 600.99);
    measure(incoming, 1);
    measure(previous, 0);
    assert.equal(observeLatestTurnHeight.mock.calls[0].arguments[2].initialHeight, 251);
    assert.deepEqual(resizeItem.mock.calls.map(call => call.arguments), [[0, 351]]);
  });
}

test("send motion ignores unrelated sessions, turns, and message IDs", (context) => {
  const { motion, prompt, animations, acknowledge } = setup(context);
  acknowledge(receipt);
  motion.rendered({ ...prompt, sessionId: "other" });
  motion.rendered({ ...prompt, turnId: "old" });
  motion.rendered({ ...prompt, turnId: "other" });
  motion.rendered({ ...prompt, messageId: "other" });
  assert.equal(animations.length, 0);
  motion.rendered({ ...prompt, messageId: undefined });
  assert.equal(animations.length, 1);
});

test("a cancelled, queued, or superseded send never animates later history", (context) => {
  const { motion, prompt, animations, acknowledge } = setup(context);
  motion.cancel();
  acknowledge(receipt);
  motion.rendered(prompt);
  const stale = motion.begin("current", "old");
  const queued = motion.begin("current", "old");
  stale(receipt);
  motion.rendered(prompt);
  queued({ ...receipt, action: "queue" });
  motion.rendered(prompt);
  assert.equal(animations.length, 0);
});

test("late acknowledgements never fade an already visible message back out", (context) => {
  const { motion, prompt, acknowledge, animations } = setup(context);
  const now = context.mock.method(performance, "now", () => 0);
  motion.rendered(prompt);
  now.mock.mockImplementation(() => 300);
  motion.rendered(prompt);
  acknowledge(receipt);
  assert.equal(animations.length, 0);
});

for (const options of [{ height: 150 }, { hasAttachments: true }]) {
  test(`large prompts use short travel without scaling: ${JSON.stringify(options)}`, (context) => {
    const { motion, prompt, acknowledge, animations } = setup(context, options);
    acknowledge(receipt);
    motion.rendered(prompt);
    assert.equal(animations[0].frames[0].transform, "translateY(10px)");
  });
}

test("reduced motion skips the accepted message animation", (context) => {
  const { motion, prompt, acknowledge, animations } = setup(context, { reduced: true });
  acknowledge(receipt);
  motion.rendered(prompt);
  assert.equal(animations.length, 0);
});
