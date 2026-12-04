const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { registerWorkspaceRequire } = require("../../../test/workspace-require.js");

registerWorkspaceRequire();
require.extensions[".ts"] = (module, filename) => {
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    fileName: filename,
  });
  module._compile(output.outputText, filename);
};

const { ClaudeControlSockSessionBridge } = require("../src/claude-control-sock.ts");
const { OpenCodeSessionBridge } = require("../src/opencode.ts");

function workspace() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-provider-references-")));
  fs.mkdirSync(path.join(root, "src", "nested"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "main.ts"), "export {};\n");
  return root;
}

function session(agent, cwd, extra = {}) {
  return {
    id: `ais_${agent}_references`,
    agent,
    providerSessionId: `provider_${agent}_references`,
    cwd,
    status: "idle",
    phase: "unknown",
    ...extra,
  };
}

const references = [
  { kind: "file", name: "main.ts", path: "src/main.ts" },
  { kind: "directory", name: "nested", path: "src/nested" },
];

test("Claude projects workspace references into the daemon reply text", async () => {
  const root = workspace();
  const calls = [];
  const current = session("claude", root, {
    providerMeta: { short: "a1b2c3d4", controlSock: path.join(root, "control.sock") },
  });
  try {
    const bridge = new ClaudeControlSockSessionBridge(
      { applyRealtimeEvent: () => current },
      {
        list: async () => ({ ok: true, jobs: [] }),
        reply: async (short, text, options) => {
          calls.push({ short, text, options });
          return { ok: true };
        },
        kill: async () => ({ ok: true }),
        subscribe: () => () => {},
      },
    );

    await bridge.startMessage(current, {
      message: "Review these",
      providerMessage: "Review these\n\n[provider dispatch context]",
      references,
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].short, "a1b2c3d4");
    assert.equal(calls[0].text, "Review these\n\n[provider dispatch context]\n\n文件路径：src/main.ts\n目录路径：src/nested\n");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("OpenCode projects workspace references into the prompt text part", async () => {
  const root = workspace();
  const promptCalls = [];
  const current = session("opencode", root);
  try {
    const bridge = new OpenCodeSessionBridge({ applyRealtimeEvent: () => current }, {
      connection: async () => ({ endpoint: "http://127.0.0.1:1", headers: {} }),
      workspaceRoots: () => [root],
    });
    bridge.ensureReady = async () => undefined;
    bridge.scheduleReconcile = () => undefined;
    bridge.client = {
      promptAsync: async (...args) => promptCalls.push(args),
    };
    await bridge.startMessage(current, {
      message: "Review these",
      providerMessage: "Review these\n\n[provider dispatch context]",
      messageId: "msg_references",
      references,
    });

    assert.equal(promptCalls.length, 1);
    assert.deepEqual(promptCalls[0][3], [{
      type: "text",
      text: "Review these\n\n[provider dispatch context]\n\n文件路径：src/main.ts\n目录路径：src/nested",
    }]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
