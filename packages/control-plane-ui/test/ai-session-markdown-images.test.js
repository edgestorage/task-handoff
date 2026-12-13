import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as links from "../src/components/ai-session/markdown-link-target.ts";
import * as runtimeFiles from "../src/apps/control-plane/instance-detail/runtimeFilePath.ts";

const source = fs.readFileSync(new URL("../src/components/ai-session/markdown-runtime-image.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const exports = {};
new Function("require", "exports", compiled)((key) => {
  if (key.includes("api/repository")) {
    return {
      runtimeFileContentUrl: (target, path) => `/instances/${encodeURIComponent(target.instanceId)}/api/ai-sessions/${encodeURIComponent(target.sessionId)}/runtime-files/content?${new URLSearchParams({ path })}`,
    };
  }
  if (key.includes("runtimeFilePath")) return runtimeFiles;
  if (key.includes("markdown-link-target")) return links;
  throw new Error(`Unexpected import: ${key}`);
}, exports);
const { createRuntimeMarkdownImageResolver } = exports;

const resolver = createRuntimeMarkdownImageResolver({
  instanceId: "instance one",
  runtimeCwd: "/Users/example/project",
  runtimeFilesSupported: true,
  sessionId: "session one",
});

test("local Markdown images resolve through the session runtime-files endpoint", () => {
  assert.equal(
    resolver("/tmp/last-user-image.png"),
    "/instances/instance%20one/api/ai-sessions/session%20one/runtime-files/content?path=%2Ftmp%2Flast-user-image.png",
  );
  assert.equal(
    resolver("./docs/diagram.png"),
    "/instances/instance%20one/api/ai-sessions/session%20one/runtime-files/content?path=.%2Fdocs%2Fdiagram.png",
  );
  assert.equal(
    resolver("/tmp/my%20image.png"),
    "/instances/instance%20one/api/ai-sessions/session%20one/runtime-files/content?path=%2Ftmp%2Fmy+image.png",
  );
  assert.equal(
    resolver("file:///tmp/last-user-image.png"),
    "/instances/instance%20one/api/ai-sessions/session%20one/runtime-files/content?path=%2Ftmp%2Flast-user-image.png",
  );
});

test("web images stay on their original URL and unsafe schemes are rejected", () => {
  assert.equal(resolver("https://example.com/image.png"), "https://example.com/image.png");
  assert.equal(resolver("http://example.com/image.png"), "http://example.com/image.png");
  assert.equal(resolver("javascript:alert(1)"), undefined);
  assert.equal(resolver("#diagram"), undefined);
  assert.equal(resolver(""), undefined);
});

test("runtime image resolution stays disabled without the instance capability or session", () => {
  assert.equal(createRuntimeMarkdownImageResolver({
    instanceId: "instance",
    runtimeFilesSupported: false,
    sessionId: "session",
  }), undefined);
  assert.equal(createRuntimeMarkdownImageResolver({
    instanceId: "instance",
    runtimeFilesSupported: true,
    sessionId: "",
  }), undefined);
});
