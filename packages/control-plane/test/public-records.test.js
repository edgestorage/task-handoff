import assert from "node:assert/strict";
import test from "node:test";

import { publicInstanceWithAccess } from "../src/control-plane/public-records.ts";

test("v0.0.84 folder picker keeps all registered local projects and isolates managed Docker", () => {
  const projects = Array.from({ length: 16 }, (_, index) => ({ id: `folder_${index}`, path: `/projects/${index}` }));
  const workspace = { mode: "persistent-volume", status: "ready", path: "/data/workspaces/696e7374" };
  function picker(kind, source, capabilities = { localInstancePrimaryFolder: true }) {
    const node = { capabilities: { agent: { capabilities } } };
    const detail = publicInstanceWithAccess(instance({ runtime: { kind }, workspace, source }), node);
    const selection = detail.workspace.mode === "persistent-volume" ? { type: "managed" } : detail.source;
    return selection.type === "local-folder" ? projects : [{ path: detail.workspace.path }];
  }
  const placeholder = { type: "local-folder", path: workspace.path };
  assert.deepEqual(picker("local", placeholder, {}), [{ path: workspace.path }]);
  assert.equal(picker("local", placeholder).length, 16);
  assert.deepEqual(picker("local", { type: "local-folder", localFolderId: projects[4].id, path: projects[4].path }), projects);
  assert.deepEqual(picker("docker", placeholder), [{ path: workspace.path }]);
  assert.equal(workspace.mode, "persistent-volume");
});

function instance(overrides = {}) {
  return {
    id: "inst_access",
    connectionStatus: "online",
    agentStatus: "online",
    target: { strategy: "node-proxy", status: "unknown" },
    targetStatus: "unknown",
    ...overrides,
  };
}

test("public instance access requires both a live agent and a proxyable target", () => {
  assert.equal(publicInstanceWithAccess(instance()).access.status, "endpoint-unreachable");
  assert.equal(publicInstanceWithAccess(instance({ targetStatus: "reachable" })).access.status, "reachable");
  assert.equal(publicInstanceWithAccess(instance({
    targetStatus: "endpoint-unreachable",
    uiAccessStatus: "reachable",
  })).access.status, "reachable");
  assert.equal(publicInstanceWithAccess(instance({
    target: { strategy: "direct-port", web: "http://127.0.0.1:8080", status: "reachable" },
    targetStatus: "reachable",
  })).access.status, "reachable");
});
