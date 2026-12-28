import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";

function compileComponent(path, modules) {
  const source = readFileSync(new URL(`../src/apps/control-plane/story/${path}`, import.meta.url), "utf8");
  const script = compileScript(parse(source, { filename: path }).descriptor, { id: path, inlineTemplate: true });
  const code = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  new Function("require", "exports", code)(key => {
    assert.ok(modules[key], `Unexpected import ${key}`);
    return modules[key];
  }, exports);
  return exports.default;
}

test("history expands the same grid and the inset star does not open its resource", async (context) => {
  const { window } = new JSDOM('<main id="app"></main>');
  for (const key of ["window", "document", "Element", "HTMLElement", "SVGElement"]) globalThis[key] = window[key];
  const vue = await import("vue");
  let columns = 3;
  let resize;
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    const rowHeight = 34;
    const rowStep = 38;
    if (this.tagName === "UL") {
      return { top: 0, height: (Math.ceil(this.children.length / columns) - 1) * rowStep + rowHeight };
    }
    const index = Array.from(this.parentElement.children).indexOf(this);
    return { bottom: Math.floor(index / columns) * rowStep + rowHeight };
  };

  const recent = vue.ref(Array.from({ length: 5 }, (_, index) => ({ title: `Page ${index}`, url: `https://example.com/${index}` })));
  recent.value[0].faviconDataUrl = "data:image/png;base64,AAAA";
  const modules = {
    vue,
    "./browserFavicon.ts": await import("../src/apps/control-plane/shared/browserFavicon.ts"),
    "@vueuse/core": { useResizeObserver: (_target, callback) => { resize = callback; } },
    "@lucide/vue": await import("@lucide/vue"),
    "vue-i18n": { useI18n: () => ({ t: (key, values) => values?.label ? `${key} ${values.label}` : key }) },
    "../../../components/ui/button": { Button: { setup: (_, { slots }) => () => vue.h("button", slots.default?.()) } },
    "../instance-detail/BrowserAddressBar.vue": { render: () => vue.h("input") },
    "../instance-detail/browserAddressSuggestions": { normalizeDesktopBrowserUrl: value => value },
    "../instance-detail/browserPreferences": { useBrowserPreferences: () => vue.ref({ recent: true }) },
    "../instance-detail/useBrowserStartPageData": { useBrowserStartPageData: () => ({ pinned: vue.ref([]), recent }) },
  };
  modules["../shared/BrowserTabIcon.vue"] = compileComponent("../shared/BrowserTabIcon.vue", modules);
  modules["./StoryResourceHomeRow.vue"] = compileComponent("StoryResourceHomeRow.vue", modules);
  const QuickOpen = compileComponent("StoryBrowserQuickOpen.vue", modules);
  const opened = [];
  const toggled = [];
  const app = vue.createApp(QuickOpen, {
    instanceId: "instance-a", favoriteUrls: new Set(), websiteFavoritesFull: false,
    onOpen: url => opened.push(url),
    onToggleFavorite: (url, label) => toggled.push([url, label]),
  });
  app.mount("#app");
  context.after(() => { app.unmount(); window.close(); });
  await vue.nextTick();

  const toggle = document.querySelector(".browser-quick-open-history-toggle");
  const clip = document.getElementById(toggle.getAttribute("aria-controls"));
  const pages = clip.querySelectorAll("li");
  assert.equal(clip.style.maxBlockSize, "34px");
  assert.equal(clip.querySelectorAll("li[inert]").length, 2);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");

  const [open, favorite] = pages[0].querySelectorAll("button");
  const image = open.querySelector("img");
  assert.equal(image.src, recent.value[0].faviconDataUrl);
  assert.equal(clip.querySelectorAll("img").length, 1);
  image.dispatchEvent(new window.Event("error"));
  await vue.nextTick();
  assert.ok(open.querySelector(".browser-tab-icon svg"));
  assert.equal(favorite.getAttribute("aria-label"), "stories.resources.addFavorite Page 0");
  assert.ok(favorite.querySelector("svg"));
  favorite.click();
  assert.deepEqual(toggled, [[recent.value[0].url, "Page 0"]]);
  assert.deepEqual(opened, []);
  open.click();
  assert.deepEqual(opened, [recent.value[0].url]);

  toggle.click();
  await vue.nextTick();
  assert.equal(clip.style.maxBlockSize, "72px");
  assert.equal(clip.querySelectorAll("li[inert]").length, 0);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  columns = 2;
  resize();
  await vue.nextTick();
  assert.equal(clip.style.maxBlockSize, "110px");

  toggle.click();
  await vue.nextTick();
  assert.equal(clip.style.maxBlockSize, "72px");
  assert.equal(clip.querySelectorAll("li[inert]").length, 2);
  assert.equal(pages[0], clip.querySelector("li"));
});
