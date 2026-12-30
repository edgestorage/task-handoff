import assert from "node:assert/strict";
import test from "node:test";
import { createLatestTurnHeightBuffer, observeLatestTurnHeight } from "../src/lib/latest-turn-height.ts";

test("latest turn height retains shrinkage up to 100px", () => {
  const buffer = createLatestTurnHeightBuffer();
  assert.equal(buffer.update(230), 230);
  assert.equal(buffer.update(200), 230);
  assert.equal(buffer.update(130), 230);
});

test("latest turn height reclaims retained space after it exceeds 100px", () => {
  const buffer = createLatestTurnHeightBuffer();
  assert.equal(buffer.update(230), 230);
  assert.equal(buffer.update(129), 129);
  assert.equal(buffer.update(150), 150);
});

test("historical turns do not retain height", () => {
  const buffer = createLatestTurnHeightBuffer();
  assert.equal(buffer.update(230), 230);
  assert.equal(buffer.update(200, false), 0);
  assert.equal(buffer.update(20), 20);
});

function mountTurn(context, { entering = false, initialHeight, reduced = false, composer } = {}) {
  const bounds = { top: 0, width: 640, height: 82 };
  const animations = [];
  const locks = [];
  const classes = new Set();
  let notify;
  let following = true;
  let rendered = 0;
  const previous = { window: globalThis.window, ResizeObserver: globalThis.ResizeObserver };
  globalThis.window = { matchMedia: () => ({ matches: reduced }) };
  globalThis.ResizeObserver = class {
    constructor(callback) { notify = callback; }
    observe(element) { observed.add(element); }
    disconnect() { notify = undefined; }
  };
  context.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  });
  const observed = new Set();
  const viewport = Object.assign(new EventTarget(), {
    clientHeight: 600,
    getBoundingClientRect: () => ({ top: 50, bottom: 650 }),
    closest: () => ({ querySelector: () => composer }),
  });
  const content = { getBoundingClientRect: () => bounds, closest: () => composer ? viewport : null };
  const row = {
    style: { removeProperty(name) { delete this[name === "min-height" ? "minHeight" : name]; } },
    classList: { add: name => classes.add(name), remove: name => classes.delete(name) },
    getBoundingClientRect: () => ({ height: rendered }),
    animate(frames, options) {
      const animation = { frames, options, cancel: context.mock.fn() };
      animations.push(animation);
      return animation;
    },
  };
  const controller = observeLatestTurnHeight(row, content, {
    entering, initialHeight, canAnimateGrowth: () => following, onAnimating: active => locks.push(active),
  });
  return {
    controller, row, animations, locks, classes, observed, viewport,
    scrollToTop(top) {
      bounds.top = top;
      viewport.dispatchEvent(new Event("scroll"));
    },
    pause() { following = false; controller.settle(); },
    resize(height, displayed = height, width = bounds.width) {
      rendered = displayed;
      Object.assign(bounds, { height, width });
      notify?.();
    },
  };
}

test("latest turn retains 75% of the space above the composer with a 100px floor", (context) => {
  const composer = { offsetTop: 400 };
  const { row, observed, viewport, resize } = mountTurn(context, { composer, reduced: true });
  assert.ok(observed.has(viewport) && observed.has(composer));
  resize(500);
  resize(200);
  assert.equal(row.style.minHeight, "500px");
  resize(199);
  assert.equal(row.style.minHeight, "199px");
  resize(500);
  resize(200);
  composer.offsetTop = 120;
  resize(200);
  assert.equal(row.style.minHeight, "200px");
  resize(100);
  assert.equal(row.style.minHeight, "200px");
  resize(99);
  assert.equal(row.style.minHeight, "99px");
});

test("continuous scrolling reclaims hidden slack at most once per 80ms using the latest position", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const composer = { offsetTop: 400, getBoundingClientRect: () => ({ top: 450 }) };
  const { row, animations, pause, resize, scrollToTop } = mountTurn(context, { composer });
  pause();
  resize(500);
  resize(300);
  scrollToTop(0);
  context.mock.timers.tick(40);
  scrollToTop(30);
  context.mock.timers.tick(39);
  assert.equal(row.style.minHeight, "500px");
  context.mock.timers.tick(1);
  assert.equal(animations.length, 1);
  assert.deepEqual(animations[0].frames.map(frame => frame.height), ["500px", "420px"]);
  animations[0].onfinish();
  scrollToTop(90);
  context.mock.timers.tick(40);
  scrollToTop(-50);
  context.mock.timers.tick(40);
  assert.equal(row.style.minHeight, "420px");
  scrollToTop(180);
  context.mock.timers.tick(80);
  assert.equal(row.style.minHeight, "300px");
  assert.equal(animations.length, 2);
});

test("disposing the turn cancels throttled reclaim and removes the scroll listener", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const composer = { offsetTop: 400, getBoundingClientRect: context.mock.fn(() => ({ top: 450 })) };
  const { controller, resize, scrollToTop, row } = mountTurn(context, { composer, reduced: true });
  resize(500);
  resize(300);
  scrollToTop(100);
  controller.dispose();
  context.mock.timers.tick(200);
  scrollToTop(150);
  context.mock.timers.tick(200);
  assert.equal(composer.getBoundingClientRect.mock.callCount(), 0);
  assert.equal(row.style.minHeight, undefined);
});

test("collapsing while following is paused still animates the release of retained space", (context) => {
  const { row, animations, locks, pause, resize } = mountTurn(context, { composer: { offsetTop: 400 } });
  pause();
  resize(600);
  resize(300);
  assert.equal(row.style.minHeight, "600px");
  assert.equal(animations.length, 0);
  resize(240);
  assert.deepEqual(animations[0].frames.map(frame => frame.height), ["600px", "240px"]);
  assert.equal(animations[0].options.duration, 220);
  assert.deepEqual(locks, [true]);
  animations[0].onfinish();
  assert.deepEqual(locks, [true, false]);
  assert.equal(row.style.overflow, undefined);
  assert.equal(row.style.minHeight, "240px");
});

test("an entering turn consumes transferred slack before moving history upward", (context) => {
  const { row, animations, resize, classes } = mountTurn(context, {
    entering: true, initialHeight: 250, composer: { offsetTop: 400 },
  });
  assert.equal(row.style.minHeight, "250px");
  assert.ok(classes.has("is-turn-entering"));
  resize(185, 250);
  assert.equal(row.style.minHeight, "250px");
  resize(320, 250);
  assert.deepEqual(animations.at(-1).frames.map(frame => frame.height), ["250px", "320px"]);
  animations.at(-1).onfinish();
  assert.equal(row.style.minHeight, "320px");
  assert.equal(classes.size, 0);
});

test("an entering prompt larger than the available slack grows from the transferred height", (context) => {
  const { animations } = mountTurn(context, { entering: true, initialHeight: 30 });
  assert.deepEqual(animations[0].frames.map(frame => frame.height), ["30px", "82px"]);
});

test("status before prompt grows from zero and retargets from the painted height without unlocking", (context) => {
  const { row, animations, locks, classes, resize } = mountTurn(context, { entering: true });
  assert.ok(classes.has("is-turn-entering"));
  assert.deepEqual(animations[0].frames.map(frame => frame.height), ["0px", "82px"]);
  resize(185.4, 21);
  assert.deepEqual(animations[1].frames.map(frame => frame.height), ["21px", "186px"]);
  assert.equal(animations[0].cancel.mock.callCount(), 1);
  animations[0].onfinish();
  assert.deepEqual(locks, [true]);
  assert.equal(row.style.overflow, "clip");
  animations[1].onfinish();
  assert.deepEqual(locks, [true, false]);
  assert.equal(classes.size, 0);
  assert.equal(row.style.overflow, undefined);
  assert.equal(row.style.minHeight, "186px");
});

test("restored turn starts at natural height, buffers shrinkage and can grow during reclaim", (context) => {
  const { animations, locks, resize, row, controller } = mountTurn(context);
  assert.equal(animations.length, 0);
  resize(102);
  resize(102);
  assert.equal(animations.length, 1);
  assert.equal(animations[0].options.duration, 100);
  animations[0].onfinish();
  resize(240);
  animations[1].onfinish();
  resize(140);
  assert.equal(row.style.minHeight, "240px");
  resize(139);
  assert.deepEqual(animations[2].frames.map(frame => frame.height), ["240px", "139px"]);
  resize(270, 199);
  assert.deepEqual(animations[3].frames.map(frame => frame.height), ["199px", "270px"]);
  controller.dispose();
  resize(320);
  assert.equal(animations.length, 4);
  assert.equal(row.style.minHeight, undefined);
  assert.deepEqual(locks, [true, false, true, false, true, false]);
});

test("width changes, manual scrolling and reduced motion do not animate or leave a clip", (context) => {
  const { animations, row, resize, pause } = mountTurn(context, { entering: true });
  resize(70, 24, 720);
  assert.equal(row.style.minHeight, "70px");
  assert.equal(row.style.overflow, undefined);
  resize(102);
  pause();
  resize(140);
  assert.equal(animations.length, 2);
  assert.equal(row.style.overflow, undefined);
});

test("reduced motion measures the latest turn without animating entry or updates", (context) => {
  const { animations, row, resize, locks } = mountTurn(context, { entering: true, reduced: true });
  resize(190);
  assert.equal(row.style.minHeight, "190px");
  resize(60);
  assert.equal(row.style.minHeight, "60px");
  assert.deepEqual(animations, []);
  assert.deepEqual(locks, []);
});
