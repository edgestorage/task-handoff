import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";
import * as boardTypes from "../src/apps/control-plane/ai-board/aiBoardTypes.ts";

test("AI board mounts the viewport range without shrinking the lane or losing keyboard focus", async (context) => {
  const { window } = new JSDOM('<main id="viewport"><div id="app"></div></main><button id="outside">Outside</button>', { pretendToBeVisual: true });
  for (const key of ["window", "document", "Node", "Element", "HTMLElement", "SVGElement"]) globalThis[key] = window[key];
  const vue = await import("vue");
  const virtual = await import("@tanstack/vue-virtual");
  const url = new URL("../src/apps/control-plane/ai-board/AiSessionBoardColumnCards.vue", import.meta.url);
  const script = compileScript(parse(readFileSync(url, "utf8"), { filename: url.pathname }).descriptor, { id: "virtual-column", inlineTemplate: true });
  const code = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const modules = { vue, "@tanstack/vue-virtual": virtual, "./aiBoardTypes": boardTypes };
  const exports = {};
  new Function("require", "exports", code)((name) => modules[name], exports);

  const viewport = document.querySelector("#viewport");
  Object.defineProperties(viewport, { offsetHeight: { value: 630 }, offsetWidth: { value: 360 } });
  viewport.scrollTo = () => assert.fail("A lane must not write to the shared scroll position");
  const scrollElement = vue.shallowRef(null);
  const cards = vue.shallowRef(Array.from({ length: 140 }, (_, index) => ({ key: `card-${index}` })));
  const scrollMargin = vue.ref(80);
  const selected = [];
  const app = vue.createApp({ setup: () => () => vue.h(exports.default, {
    cards: cards.value,
    scrollElement: scrollElement.value,
    scrollMargin: scrollMargin.value,
  }, { default: ({ card }) => vue.h("button", { id: card.key, onClick: () => selected.push(card.key) }, card.key) }) });
  app.mount("#app");
  context.after(() => { app.unmount(); window.close(); });

  const lane = document.querySelector(".ai-board-virtual-cards");
  const mounted = () => [...lane.querySelectorAll("button")].map((button) => button.id);
  const pitch = boardTypes.AI_BOARD_CARD_HEIGHT + 8;
  const scroll = async (offset) => {
    viewport.scrollTop = offset;
    viewport.dispatchEvent(new window.Event("scroll"));
    await vue.nextTick();
  };
  assert.equal(lane.style.height, `${140 * pitch - 8}px`);
  assert.deepEqual(mounted(), []);

  viewport.scrollTop = scrollMargin.value + 80 * pitch;
  scrollElement.value = viewport;
  await vue.nextTick();
  assert.deepEqual(mounted(), [78, 79, 80, 81, 82, 83, 84].map(index => `card-${index}`));
  const focused = document.getElementById("card-80");
  assert.equal(focused.parentElement.style.top, `${80 * pitch}px`);
  focused.focus();
  focused.click();
  await vue.nextTick();
  assert.deepEqual(selected, ["card-80"]);

  await scroll(0);
  assert.deepEqual(mounted(), ["card-0", "card-1", "card-2", "card-3", "card-4", "card-80"]);
  assert.equal(document.activeElement, focused);
  document.getElementById("outside").focus();
  await vue.nextTick();
  assert.equal(document.getElementById("card-80"), null);

  scrollMargin.value = 1000;
  await scroll(1000 + 139 * pitch);
  assert.deepEqual(mounted(), ["card-137", "card-138", "card-139"]);
  cards.value = cards.value.slice(0, 3).reverse();
  await scroll(1000);
  assert.deepEqual(mounted(), ["card-2", "card-1", "card-0"]);
  assert.equal(lane.style.height, `${3 * pitch - 8}px`);
});
