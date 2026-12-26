import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";

test("click and context menu select rows independently of opening files or entering folders", async (context) => {
  const { window } = new JSDOM('<div id="app"></div>', { pretendToBeVisual: true });
  for (const key of ["window", "document", "Node", "Element", "HTMLElement", "SVGElement", "CustomEvent", "MutationObserver", "ShadowRoot", "DocumentFragment"]) globalThis[key] = window[key];
  for (const key of ["getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[key] = window[key].bind(window);
  window.ResizeObserver = globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  const vue = await import("vue");
  const reka = await import("reka-ui");
  const modules = {
    vue, "vue-i18n": { useI18n: () => ({ t: key => key, locale: vue.ref("en-US") }) }, "@lucide/vue": await import("@lucide/vue"),
    "@vueuse/core": await import("@vueuse/core"),
    "../../../components/ui/tooltip": { Tooltip: reka.TooltipRoot, TooltipProvider: reka.TooltipProvider, TooltipTrigger: reka.TooltipTrigger, TooltipContent: reka.TooltipContent },
    "../../../i18n/presentation": { formatBytes: size => `${size} B` },
  };
  function compile(name) {
    const url = new URL(`../src/apps/control-plane/instance-detail/${name}.vue`, import.meta.url);
    const script = compileScript(parse(readFileSync(url, "utf8")).descriptor, { id: name, inlineTemplate: true });
    const code = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
    const exports = {};
    new Function("require", "exports", code)(key => modules[key], exports);
    return exports;
  }
  modules["./RepositoryEntryIcon.vue"] = compile("RepositoryEntryIcon");
  const exports = compile("RepositoryFileTree");
  const nodes = vue.reactive([
    { id: "src", kind: "directory", expandable: true },
    { id: "docs", kind: "directory", selectable: true },
    { id: "index.ts", kind: "file", selectable: true, size: 0 },
  ].map(node => ({ ...node, name: node.id, path: node.id, depth: 0 })));
  const events = [];
  const app = vue.createApp(exports.default, {
    label: "Files", nodes, view: { showSize: true },
    onHighlight: selected => nodes.forEach(node => { node.active = node.id === selected.id; }),
    onToggle: node => events.push(`toggle:${node.id}`), onSelect: node => events.push(`select:${node.id}`),
    onEnterDirectory: node => events.push(`enter:${node.id}`),
  });
  app.mount("#app");
  context.after(() => { app.unmount(); window.close(); });
  const [folder, result, file] = document.querySelectorAll('[role="treeitem"]');
  assert.equal(folder.querySelector(":scope > svg").getAttribute("width"), "16");
  assert.equal(file.querySelector(".repository-file-tree-size").textContent, "0 B");
  for (const row of [folder, result]) {
    const title = row.querySelector(".repository-file-tree-label span");
    title.click();
    row.querySelector(":scope > svg").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    row.click();
    await vue.nextTick();
    assert.equal(row.getAttribute("aria-selected"), "true");
    assert.equal(document.querySelector('[data-active="true"]'), row);
  }
  for (const row of [file, folder]) {
    row.querySelector(".repository-file-tree-label span").dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, button: 2 }));
    await vue.nextTick();
    assert.deepEqual([...document.querySelectorAll('[aria-selected="true"]')], [row]);
    assert.equal(row.dataset.active, "true");
  }
  assert.deepEqual(events, []);
  for (const row of [folder, result]) {
    for (const target of row.querySelectorAll(".repository-file-tree-label span, :scope > svg")) {
      target.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 1 }));
      target.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 2 }));
      target.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true, detail: 2 }));
    }
  }
  folder.querySelector(".repository-file-tree-chevron").dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
  assert.deepEqual(events.splice(0), ["enter:src", "enter:src", "enter:docs", "enter:docs"]);
  folder.querySelector(".repository-file-tree-chevron").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  result.querySelector(".repository-file-tree-disclosure").click();
  file.querySelector(".repository-file-tree-label span").click();
  await vue.nextTick();
  assert.equal(file.dataset.active, "true");
  assert.deepEqual(events, ["toggle:src", "select:docs", "select:index.ts"]);
  for (const key of ["ArrowRight", " ", "Enter"]) folder.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }));
  assert.deepEqual(events.slice(3), ["toggle:src", "toggle:src", "select:src"]);

  nodes.push({ id: "slow", name: "slow", path: "slow", kind: "directory", depth: 0, expandable: true, loading: true });
  await vue.nextTick();
  const loadingRow = document.querySelectorAll('[role="treeitem"]')[3];
  assert.equal(loadingRow.dataset.loading, "true");
  assert.equal(loadingRow.getAttribute("aria-busy"), "true");
  assert.ok(loadingRow.querySelector(".repository-file-tree-spin"));
  assert.equal(loadingRow.querySelector(".repository-file-tree-chevron"), null);
  const eventCount = events.length;
  loadingRow.querySelector(".repository-file-tree-disclosure").click();
  loadingRow.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  loadingRow.dispatchEvent(new window.KeyboardEvent("keydown", { key: " ", bubbles: true }));
  await vue.nextTick();
  assert.equal(events.length, eventCount);

  const pickerEvents = [];
  const picker = vue.createApp(exports.default, {
    label: "Folders", nodes: nodes.slice(0, 2), view: {}, grid: true, selectDirectory: true,
    onHighlight: node => pickerEvents.push(`highlight:${node.id}`),
    onSelect: node => pickerEvents.push(`open:${node.id}`),
    onEnterDirectory: node => pickerEvents.push(`enter:${node.id}`),
  });
  const container = document.createElement("div");
  document.body.append(container);
  picker.mount(container);
  context.after(() => picker.unmount());
  const tile = container.querySelector('[role="option"]');
  const icon = tile.querySelector("svg");
  assert.equal(icon.getAttribute("width"), "36");
  assert.equal(Number(icon.getAttribute("stroke-width")) * 36 / 24, 1.5);
  assert.equal(container.querySelector('.repository-file-tree-disclosure'), null);
  tile.click();
  tile.dispatchEvent(new window.KeyboardEvent("keydown", { key: " ", bubbles: true }));
  tile.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  tile.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
  assert.deepEqual(pickerEvents, ["highlight:src", "highlight:src", "open:src", "enter:src"]);

  const grid = vue.createApp(exports.default, {
    label: "Files", nodes: [{ ...nodes[2], path: "/src/index.ts", description: "/src" }], view: { showSize: true }, grid: true,
  });
  const browser = document.body.appendChild(document.createElement("div"));
  grid.mount(browser);
  context.after(() => grid.unmount());
  const entry = browser.querySelector('[role="option"]');
  assert.equal(entry.textContent, "index.ts");
  assert.equal(entry.hasAttribute("title"), false);
  entry.focus();
  await vue.nextTick();
  assert.match(browser.querySelector('[role="tooltip"]').textContent, /\/src\/index\.ts.*0 B/);
});
