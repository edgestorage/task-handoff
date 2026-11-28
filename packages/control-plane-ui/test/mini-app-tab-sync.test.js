import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { syncMiniAppTabSources } from "../src/apps/control-plane/instance-detail/miniAppTabs.ts";

const eventSource = fs.readFileSync(
  new URL("../src/apps/control-plane/useControlPlaneEvents.ts", import.meta.url),
  "utf8",
);

function app(revision, digest, name = "Workspace") {
  return {
    id: "mini_app_0000000000001",
    instanceId: "ins_1",
    name,
    revision,
    stateRevision: revision,
    status: "active",
    frontend: { kind: "frontend", digest, manifestDigest: `sha256:${"b".repeat(64)}`, sizeBytes: 10, fileCount: 1 },
    hasBackend: true,
    idleSinceAt: "2026-11-28T00:00:00.000Z",
    createdAt: "2026-11-28T00:00:00.000Z",
    updatedAt: "2026-11-28T00:00:00.000Z",
  };
}

test("open mini-app tabs follow the authoritative catalog revision and digest", () => {
  const tabs = {
    ins_1: [{
      key: "mini-app:ins_1:mini_app_0000000000001",
      kind: "mini-app",
      label: "Old name",
      title: "Old name",
      status: "open",
      source: {
        appId: "mini_app_0000000000001",
        appRevision: 1,
        frontendDigest: `sha256:${"a".repeat(64)}`,
      },
    }],
  };

  syncMiniAppTabSources(tabs, () => [app(2, `sha256:${"c".repeat(64)}`, "Updated name")]);

  assert.equal(tabs.ins_1[0].label, "Updated name");
  assert.equal(tabs.ins_1[0].title, "Updated name");
  assert.equal(tabs.ins_1[0].source.appRevision, 2);
  assert.equal(tabs.ins_1[0].source.frontendDigest, `sha256:${"c".repeat(64)}`);
});

test("mini-app tab reconciliation leaves unrelated tabs and missing apps untouched", () => {
  const terminal = {
    key: "terminal",
    kind: "terminal",
    label: "Terminal",
    title: "Terminal",
    status: "running",
    source: { appRevision: 1 },
  };
  const missing = {
    key: "mini-app:ins_1:mini_app_0000000000002",
    kind: "mini-app",
    label: "Existing",
    title: "Existing",
    status: "open",
    source: { appId: "mini_app_0000000000002", appRevision: 3, frontendDigest: `sha256:${"d".repeat(64)}` },
  };
  const tabs = { ins_1: [terminal, missing] };

  syncMiniAppTabSources(tabs, () => [app(2, `sha256:${"c".repeat(64)}`)]);

  assert.equal(tabs.ins_1[0], terminal);
  assert.equal(missing.source.appRevision, 3);
});

test("an unhandled mini-app event forces an authoritative catalog recovery", () => {
  assert.match(
    eventSource,
    /startsWith\("mini-app\."\)[\s\S]*?if \(!handled\) void input\.miniApps\?\.recoverOpen\(\)/,
  );
});
