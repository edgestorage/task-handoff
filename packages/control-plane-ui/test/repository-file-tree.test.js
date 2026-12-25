import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import ts from "typescript";
import { compileScript, parse } from "vue/compiler-sfc";

test("click and context menu select rows independently of opening files or entering folders", async (context) => {
  const { window } = new JSDOM('<div id="app"></div>');
  for (const key of ["window", "document", "Node", "Element", "HTMLElement", "SVGElement"]) globalThis[key] = window[key];
  const vue = await import("vue");
  const url = new URL("../src/apps/control-plane/instance-detail/RepositoryFileTree.vue", import.meta.url);
  const script = compileScript(parse(readFileSync(url, "utf8")).descriptor, { id: "file-tree", inlineTemplate: true });
  const code = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const modules = {
    vue, "vue-i18n": { useI18n: () => ({ t: key => key }) }, "@lucide/vue": await import("@lucide/vue"),
    "./RepositoryEntryIcon.vue": () => vue.h("span", { class: "entry-icon" }),
    "../../../i18n/presentation": {},
  };
  const exports = {};
  new Function("require", "exports", code)(name => modules[name], exports);
  const nodes = vue.reactive([
    { id: "src", kind: "directory", expandable: true },
    { id: "docs", kind: "directory", selectable: true },
    { id: "index.ts", kind: "file", selectable: true },
  ].map(node => ({ ...node, name: node.id, path: node.id, depth: 0 })));
  const events = [];
  const app = vue.createApp(exports.default, {
    label: "Files", nodes, view: {},
    onHighlight: selected => nodes.forEach(node => { node.active = node.id === selected.id; }),
    onToggle: node => events.push(`toggle:${node.id}`), onSelect: node => events.push(`select:${node.id}`),
    onEnterDirectory: node => events.push(`enter:${node.id}`),
  });
  app.mount("#app");
  context.after(() => { app.unmount(); window.close(); });
  const [folder, result, file] = document.querySelectorAll('[role="treeitem"]');
  for (const row of [folder, result]) {
    const title = row.querySelector(".repository-file-tree-label span");
    title.click();
    row.querySelector(".entry-icon").click();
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
    for (const target of row.querySelectorAll(".repository-file-tree-label span, .entry-icon")) {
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
  assert.equal(container.querySelector('.repository-file-tree-disclosure'), null);
  tile.click();
  tile.dispatchEvent(new window.KeyboardEvent("keydown", { key: " ", bubbles: true }));
  tile.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  tile.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
  assert.deepEqual(pickerEvents, ["highlight:src", "highlight:src", "open:src", "enter:src"]);
});
