import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

test("switching tabs retains each file manager until its own tab closes", async (context) => {
  const { window } = new JSDOM("<main></main>");
  for (const key of ["window", "document", "Element", "HTMLElement", "SVGElement"]) globalThis[key] = window[key];
  const { createApp, h, nextTick, onUnmounted, ref } = await import("vue");
  const { default: FileManagerTabCache } = await import("../src/apps/control-plane/instance-detail/FileManagerTabCache.ts");
  const workspaceKeys = ref(["files-a", "files-b"]);
  const activeKey = ref("files-a");
  const request = ref(1);
  const mounted = [];
  const disposed = [];
  const Pane = {
    props: ["tab", "request"],
    setup(props) {
      const tab = props.tab;
      mounted.push(tab);
      onUnmounted(() => disposed.push(tab));
      return () => h("input", { "data-request": props.request });
    },
  };
  const app = createApp({
    render: () => h(FileManagerTabCache, { workspaceKeys: workspaceKeys.value, activeKey: activeKey.value },
      () => activeKey.value ? h(Pane, { tab: activeKey.value, request: request.value }) : null),
  });
  app.mount("main");
  context.after(() => { app.unmount(); window.close(); });
  const select = async (key) => {
    activeKey.value = key;
    await nextTick();
    assert.equal(document.querySelectorAll("input").length, key ? 1 : 0);
    return document.querySelector("input");
  };
  assert.deepEqual(mounted, ["files-a"]);
  const first = document.querySelector("input");
  first.value = "src/main.ts";
  await select("chat");
  const second = await select("files-b");
  assert.deepEqual(disposed, ["chat"]);
  assert.equal(second.value, "");
  second.value = "docs/index.md";
  workspaceKeys.value.reverse();
  assert.equal(await select("files-a"), first);
  assert.equal(first.value, "src/main.ts");
  await select("");
  request.value++;
  assert.equal(await select("files-b"), second);
  assert.equal(second.value, "docs/index.md");
  assert.equal(second.dataset.request, "2");
  workspaceKeys.value = ["files-b"];
  await nextTick();
  assert.deepEqual(disposed, ["chat", "files-a"]);
  workspaceKeys.value.push("files-a");
  assert.equal((await select("files-a")).value, "");
  assert.deepEqual(mounted, ["files-a", "chat", "files-b", "files-a"]);
});
