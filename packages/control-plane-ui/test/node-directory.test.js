import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { filterNodeDirectory } from "../src/apps/control-plane/settings/nodeDirectory.ts";

test("node search keeps ordering and distinguishes duplicate names by ID or displayed address", () => {
  const nodes = [
    { id: "node_local", name: "Build", endpoint: "ipc://%2Ftmp%2Fnode.sock" },
    { id: "node_cloud", name: "Build" },
    { id: "node_test", name: "测试", endpoint: "https://Test.example.org:8091/" },
  ];
  assert.equal(filterNodeDirectory(nodes, "  "), nodes);
  assert.deepEqual(filterNodeDirectory(nodes, "  BUILd "), nodes.slice(0, 2));
  assert.deepEqual(filterNodeDirectory(nodes, "NODE_CLOUD"), [nodes[1]]);
  assert.deepEqual(filterNodeDirectory(nodes, "/tmp/node"), [nodes[0]]);
  assert.deepEqual(filterNodeDirectory(nodes, "test.EXAMPLE"), [nodes[2]]);
  assert.deepEqual(filterNodeDirectory(nodes, "测试"), [nodes[2]]);
  assert.deepEqual(filterNodeDirectory(nodes, "unmatched"), []);
});

test("the node list only selects on click and keeps secondary information in the tooltip", () => {
  const modal = fs.readFileSync(new URL("../src/apps/control-plane/settings/SettingsModal.vue", import.meta.url), "utf8");
  const row = modal.match(/<button type="button" class="node-list-item"[\s\S]*?<\/button>/)?.[0] ?? "";
  assert.match(row, /:aria-current="!selectedPendingCloudNodeHandle && selectedNodeId === target\.id"/);
  assert.match(row, /@click="selectRegistryNode\(target\.id\)"/);
  assert.match(row, /target\.name/);
  assert.match(row, /nodeStatusLabel/);
  assert.doesNotMatch(row, /nodeEndpointDisplay|nodeRuntimeSummary|nodeInstanceSummary/);
  assert.match(modal, /<TooltipContent class="node-directory-tooltip"[\s\S]*?nodeEndpointDisplay[\s\S]*?nodeInstanceSummary/);
});
