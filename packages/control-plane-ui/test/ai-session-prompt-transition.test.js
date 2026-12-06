import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";

const source = fs.readFileSync(new URL("../src/components/ai-session/AiSessionPromptTransition.vue", import.meta.url), "utf8");
const descriptor = parse(source, { filename: "AiSessionPromptTransition.vue" }).descriptor;
const script = compileScript(descriptor, { id: "prompt-transition-test", inlineTemplate: true });
const compiled = ts.transpileModule(script.content, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

function rect(height) {
  return { height, width: 0, top: 0, left: 0, right: 0, bottom: height, x: 0, y: 0, toJSON() {} };
}

function installDom() {
  const { window } = new JSDOM('<div id="app"></div>', { pretendToBeVisual: true });
  for (const key of [
    "window", "document", "Document", "ShadowRoot", "Node", "NodeFilter", "Element", "HTMLElement", "SVGElement",
    "MutationObserver", "CustomEvent", "Event", "MouseEvent", "KeyboardEvent",
  ]) {
    globalThis[key] = window[key];
  }
  for (const key of ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) {
    globalThis[key] = window[key].bind(window);
  }
  let reducedMotion = false;
  window.matchMedia = () => ({ matches: reducedMotion, addEventListener() {}, removeEventListener() {} });

  const animations = [];
  window.Element.prototype.animate = function animate(keyframes, options) {
    let resolveFinished;
    const finished = new Promise((resolve) => { resolveFinished = resolve; });
    const animation = {
      cancelled: false,
      finished,
      keyframes,
      options,
      target: this,
      cancel() { animation.cancelled = true; },
      resolve: () => resolveFinished(),
    };
    animations.push(animation);
    return animation;
  };
  window.Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
    if (this.classList?.contains("ai-session-prompt-transition-content")) {
      const child = this.firstElementChild;
      return rect(Number(child?.getAttribute("data-test-height") || 0));
    }
    if (this.classList?.contains("ai-session-prompt-transition")) {
      const inlineHeight = Number.parseFloat(this.style.height);
      if (Number.isFinite(inlineHeight)) return rect(inlineHeight);
      const child = this.querySelector(".ai-session-prompt-transition-content > *");
      return rect(Number(child?.getAttribute("data-test-height") || 0));
    }
    return rect(Number(this.getAttribute?.("data-test-height") || 0));
  };
  return {
    animations,
    setReducedMotion(value) { reducedMotion = value; },
  };
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function finishAnimations(animations, vue) {
  for (const animation of animations) animation.resolve();
  await flush();
  await vue.nextTick();
}

function mountTransition(vue) {
  const exports = {};
  new Function("require", "exports", compiled)((name) => {
    assert.equal(name, "vue");
    return vue;
  }, exports);

  const promptKey = vue.ref("session-1\u0000turn-1");
  const height = vue.ref(120);
  const text = vue.ref("First prompt");
  const events = [];
  const root = window.document.createElement("div");
  window.document.body.appendChild(root);
  const app = vue.createApp({
    setup() {
      return () => vue.h(exports.default, {
        promptKey: promptKey.value,
        onTransitioningChange: (value) => events.push(value),
      }, {
        default: () => vue.h("div", { "data-test-height": String(height.value) }, text.value),
      });
    },
  });
  app.mount(root);
  return {
    events,
    height,
    promptKey,
    root,
    text,
    stop() {
      app.unmount();
      root.remove();
    },
  };
}

test("prompt switches animate height and opacity and redirect cleanly on rapid changes", async () => {
  const { animations, setReducedMotion } = installDom();
  const vue = await import("vue");

  const first = mountTransition(vue);
  first.promptKey.value = "session-1\u0000turn-2";
  first.height.value = 240;
  first.text.value = "Second prompt";
  await vue.nextTick();
  await flush();

  const stage = first.root.querySelector(".ai-session-prompt-transition");
  const content = first.root.querySelector(".ai-session-prompt-transition-content");
  const ghost = first.root.querySelector(".ai-session-prompt-transition-ghost");
  assert.equal(stage.style.height, "120px");
  assert.equal(stage.style.overflow, "hidden");
  assert.equal(content.style.opacity, "0");
  assert.ok(ghost);
  assert.match(ghost.textContent, /First prompt/);
  assert.match(content.textContent, /Second prompt/);
  assert.deepEqual(first.events, [true]);

  const heightAnimation = animations.find((animation) => animation.options?.duration === 200);
  const opacityAnimations = animations.filter((animation) => animation.options?.duration === 170);
  assert.ok(heightAnimation);
  assert.deepEqual(heightAnimation.keyframes, [{ height: "120px" }, { height: "240px" }]);
  assert.equal(opacityAnimations.length, 2);
  assert.deepEqual(opacityAnimations[0].keyframes, [{ opacity: 0 }, { opacity: 1 }]);
  await finishAnimations(animations, vue);
  assert.equal(stage.style.height, "");
  assert.equal(stage.style.overflow, "");
  assert.equal(content.style.opacity, "");
  assert.equal(first.root.querySelector(".ai-session-prompt-transition-ghost"), null);
  assert.deepEqual(first.events, [true, false]);
  first.stop();

  animations.length = 0;
  const rapid = mountTransition(vue);
  rapid.promptKey.value = "session-1\u0000turn-2";
  rapid.height.value = 200;
  rapid.text.value = "Second prompt";
  await vue.nextTick();
  await flush();
  const firstHeightAnimation = animations.find((animation) => animation.options?.duration === 200);
  const rapidStage = rapid.root.querySelector(".ai-session-prompt-transition");
  rapidStage.style.height = "150px";

  rapid.promptKey.value = "session-1\u0000turn-3";
  rapid.height.value = 350;
  rapid.text.value = "Third prompt";
  await vue.nextTick();
  await flush();

  const redirected = animations.filter((animation) => animation.options?.duration === 200).at(-1);
  assert.equal(firstHeightAnimation.cancelled, true);
  assert.ok(redirected);
  assert.deepEqual(redirected.keyframes, [{ height: "150px" }, { height: "350px" }]);
  assert.match(rapid.root.querySelector(".ai-session-prompt-transition-ghost").textContent, /Second prompt/);
  assert.deepEqual(rapid.events, [true]);
  await finishAnimations(animations, vue);
  assert.deepEqual(rapid.events, [true, false]);
  rapid.stop();

  animations.length = 0;
  setReducedMotion(true);
  const reduced = mountTransition(vue);
  reduced.promptKey.value = "session-1\u0000turn-2";
  reduced.height.value = 260;
  reduced.text.value = "Second prompt";
  await vue.nextTick();
  await flush();

  const reducedStage = reduced.root.querySelector(".ai-session-prompt-transition");
  assert.equal(reducedStage.style.height, "");
  assert.equal(reducedStage.style.overflow, "");
  assert.equal(reduced.root.querySelector(".ai-session-prompt-transition-ghost"), null);
  assert.deepEqual(reduced.events, []);
  assert.equal(animations.length, 0);
  reduced.stop();

  animations.length = 0;
  setReducedMotion(false);
  const equal = mountTransition(vue);
  equal.promptKey.value = "session-1\u0000turn-2";
  equal.height.value = 120;
  equal.text.value = "Same height prompt";
  await vue.nextTick();
  await flush();

  const equalStage = equal.root.querySelector(".ai-session-prompt-transition");
  assert.equal(equalStage.style.height, "120px");
  assert.equal(animations.filter((animation) => animation.options?.duration === 200).length, 0);
  assert.equal(animations.filter((animation) => animation.options?.duration === 170).length, 2);
  assert.ok(equal.root.querySelector(".ai-session-prompt-transition-ghost"));
  await finishAnimations(animations, vue);
  assert.equal(equalStage.style.height, "");
  assert.equal(equal.root.querySelector(".ai-session-prompt-transition-ghost"), null);
  assert.deepEqual(equal.events, [true, false]);

  animations.length = 0;
  equal.promptKey.value = "session-1\u0000turn-3";
  equal.height.value = 240.25;
  equal.text.value = "Fractional height prompt";
  await vue.nextTick();
  await flush();
  const fractionalAnimation = animations.find((animation) => animation.options?.duration === 200);
  assert.ok(fractionalAnimation);
  assert.deepEqual(fractionalAnimation.keyframes, [{ height: "120px" }, { height: "240.25px" }]);
  await finishAnimations(animations, vue);
  equal.stop();
});
