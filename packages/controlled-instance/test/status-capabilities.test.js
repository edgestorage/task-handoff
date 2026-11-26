import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  THCTL_INSTANCE_CONNECTIONS_READY,
  thctlInstanceConnectionsCapability,
} from "../src/web/thctl-instance-connections.ts";

function source(path) {
  return fs.readFileSync(new URL(`../src/web/${path}`, import.meta.url), "utf8");
}

test("instance capability reports come from the browser service capabilities", () => {
  const status = source("status.ts");
  const server = source("server.ts");

  assert.match(status, /embeddedBrowserChannel,/);
  assert.match(status, /embeddedBrowserChannel\?: EmbeddedBrowserChannelCapabilities/);
  assert.equal((server.match(/browserControl\.capabilities\(\)/g) || []).length, 3);
});

test("thctl capability is enabled only after the managed chain is available", () => {
  assert.equal(THCTL_INSTANCE_CONNECTIONS_READY, true);
  assert.deepEqual(thctlInstanceConnectionsCapability(["codex", "opencode", "claude", "codex"]), {
    supported: true,
    protocolVersion: "2026-11-26",
    providers: ["codex", "opencode"],
    authorizationScopes: ["instance"],
    streamTransport: {
      supported: true,
      protocolVersion: "2026-11-26",
      maxFrameBytes: 128 * 1024,
      maxStreams: 64,
    },
  });
});

test("thctl capability advertises only providers that are actually available when enabled", () => {
  assert.deepEqual(thctlInstanceConnectionsCapability(["codex", "opencode", "claude", "codex"], {
    enabled: true,
    contractVersion: "2",
  }), {
    supported: true,
    protocolVersion: "2026-11-26",
    contractVersion: "2",
    providers: ["codex", "opencode"],
    authorizationScopes: ["instance"],
    streamTransport: {
      supported: true,
      protocolVersion: "2026-11-26",
      maxFrameBytes: 128 * 1024,
      maxStreams: 64,
    },
  });
});
