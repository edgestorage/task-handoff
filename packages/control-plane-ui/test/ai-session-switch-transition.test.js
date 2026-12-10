import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";

const filename = "AiSessionConversationContent.vue";
const source = fs.readFileSync(new URL(`../src/components/ai-session/${filename}`, import.meta.url), "utf8");
const { descriptor } = parse(source, { filename });
const compiled = ts.transpileModule(compileScript(descriptor, { id: "session-switch-test", inlineTemplate: true }).content, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

test("session handoff uses incoming scroll geometry and preserves outgoing screen position", async (context) => {
  const { window } = new JSDOM('<div id="app" data-task-handoff-scroll-viewport></div>');
  for (const key of ["window", "document", "Element", "HTMLElement", "SVGElement"]) globalThis[key] = window[key];
  globalThis.getComputedStyle = window.getComputedStyle.bind(window);
  window.matchMedia = () => ({ matches: false });
  const frames = new Map();
  let frameId = 0;
  globalThis.requestAnimationFrame = (callback) => {
    frames.set(++frameId, callback);
    return frameId;
  };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  context.mock.timers.enable({ apis: ["setTimeout"] });

  const vue = await import("vue");
  const renderedTurn = {
    props: ["session"],
    setup: (props) => () => vue.h("p", { "data-height": props.session.height }, props.session.id),
  };
  const imports = {
    vue,
    "@lucide/vue": {},
    "vue-i18n": { useI18n: () => ({ t: (key) => key }) },
    "../../apps/control-plane/useInstanceSessions": { aiSessionTurns: () => [{}] },
    "./timelineActivities": {},
    "../../apps/control-plane/useAiSessionQueuePlacement": { useAiSessionQueuePlacement: () => ({}) },
    "./AiSessionTimelineView.vue": renderedTurn,
    "./AiSessionResult.vue": {},
    "./AiSessionTurnActions.vue": {},
    "../ui/button": {},
  };
  const exports = {};
  new Function("require", "exports", compiled)((name) => imports[name], exports);
  const viewport = document.querySelector("#app");
  Object.defineProperty(viewport, "clientHeight", { value: 600 });
  const layers = () => [...viewport.querySelectorAll(".ai-session-conversation-layer")];
  const layerHeight = (layer) => Number(layer.querySelector("[data-height]")?.dataset.height ?? 150);
  const overlay = (layer) => layer.classList.contains("is-outgoing-overlay");
  const scrollHeight = () => Math.max(viewport.clientHeight, ...layers().filter((layer) => !overlay(layer)).map(layerHeight));
  window.Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
    const top = this === viewport ? 10 : 10 + 6 - viewport.scrollTop + (parseFloat(this.style.top) || 0);
    const height = overlay(this) ? parseFloat(this.style.height) : layerHeight(this);
    return { top, height, bottom: top + height };
  };
  const animations = [];
  window.Element.prototype.animate = function animate(keyframes) {
    let resolve;
    const finished = new Promise((callback) => { resolve = callback; });
    animations.push({ element: this, keyframes, resolve, scrollTop: viewport.scrollTop });
    return { finished, cancel() {} };
  };

  const session = vue.ref({ id: "long", height: 1600 });
  const detailState = vue.ref("loading");
  const reveals = [];
  const app = vue.createApp({
    setup: () => () => vue.h(exports.default, {
      instanceId: "instance", mode: "full", promptCount: 1, promptIndex: 0,
      session: session.value, detailState: detailState.value,
      onContentWillReveal(state) {
        if (state === "ready") viewport.scrollTop = scrollHeight() - viewport.clientHeight;
        reveals.push([state, viewport.scrollTop]);
      },
    }),
  });
  app.mount(viewport);
  context.after(() => {
    app.unmount();
    window.close();
  });

  async function renderFrame() {
    await vue.nextTick();
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback();
    await vue.nextTick();
  }

  async function finishAnimations() {
    for (const animation of animations.splice(0)) animation.resolve();
    await Promise.resolve();
    await vue.nextTick();
  }

  await renderFrame();
  assert.deepEqual(reveals, []);
  const placeholder = layers()[0].querySelector(".ai-session-conversation-detail-skeleton");
  placeholder.firstElementChild.dispatchEvent(new window.Event("animationend", { bubbles: true }));
  assert.deepEqual(reveals, []);
  placeholder.dispatchEvent(new window.Event("animationend"));
  assert.deepEqual(reveals, [["loading", 0]]);
  detailState.value = "ready";
  await renderFrame();
  assert.deepEqual(reveals, [["loading", 0], ["ready", 1000]]);
  await finishAnimations();
  const [outgoing] = layers();
  const originalTop = outgoing.getBoundingClientRect().top;
  assert.equal(viewport.scrollTop, 1000);

  session.value = { id: "short", height: 300 };
  detailState.value = "loading";
  await renderFrame();
  assert.equal(viewport.scrollTop, 1000);
  assert.equal(overlay(outgoing), false);
  assert.equal(animations.length, 0);

  detailState.value = "ready";
  await renderFrame();
  const incoming = layers().find((layer) => layer !== outgoing);
  assert.equal(viewport.scrollTop, 0);
  assert.deepEqual(reveals, [["loading", 0], ["ready", 1000], ["ready", 0]]);
  assert.equal(outgoing.getBoundingClientRect().top, originalTop);
  assert.equal(outgoing.getBoundingClientRect().bottom, 610);
  assert.equal(outgoing.inert, true);
  assert.equal(incoming.querySelectorAll(".ai-session-message-fade-enter-from").length, 0);
  assert.deepEqual(animations.map(({ element, keyframes, scrollTop }) => [element, keyframes.at(-1).opacity, scrollTop]), [
    [incoming, 1, 0], [outgoing, 0, 0],
  ]);
  await finishAnimations();
  assert.deepEqual(layers(), [incoming]);

  session.value = { id: "slow", height: 450 };
  detailState.value = "loading";
  await renderFrame();
  context.mock.timers.tick(250);
  assert.equal(layers().find((layer) => layer !== incoming).classList.contains("is-loading-handoff"), true);
  assert.deepEqual(reveals.at(-1), ["loading", 0]);
  await finishAnimations();
  assert.equal(layers().length, 1);
  assert.ok(layers()[0].querySelector(".ai-session-conversation-detail-skeleton"));
});
