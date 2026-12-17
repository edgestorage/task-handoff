import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { TaskHandoffStoragePaths } from "@task-handoff/core/storage/paths";
import type { TriggerScriptRuntimeChangedEvent } from "@task-handoff/protocol/triggers";
import { SessionTriggerExecutor } from "../src/triggers/executor.ts";
import { SessionTriggerManager } from "../src/triggers/manager.ts";
import { ScriptRuntimeTracker } from "../src/triggers/script-runtime.ts";
import { runScriptSource, sanitizeScriptOutputLine, type ScriptOutputLine } from "../src/triggers/script-runner.ts";
import { SessionTriggerStore } from "../src/triggers/session-trigger-store.ts";

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, message: string, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await delay(20);
  }
}

function storagePaths(root: string): TaskHandoffStoragePaths {
  return {
    configPath: path.join(root, "config.json"),
    dataDir: root,
    appCatalogDir: path.join(root, "app-catalog"),
    appSessionsDir: path.join(root, "app-sessions"),
    triggersDir: path.join(root, "triggers"),
    runtimeDir: path.join(root, "runtime"),
    eventsDir: path.join(root, "events"),
    artifactDir: path.join(root, "artifacts"),
    logDir: path.join(root, "logs"),
    webTokenPath: path.join(root, "web-token"),
  };
}

function shellQuote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function writeNodeScript(root: string, body: string) {
  const driver = path.join(root, "driver.mjs");
  const wrapper = path.join(root, "run.sh");
  fs.writeFileSync(driver, body);
  fs.writeFileSync(wrapper, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(driver)}\n`);
  fs.chmodSync(wrapper, 0o755);
}

test("script runtime tracker publishes transitions, coalesces output, and ignores stale generations", async () => {
  const tracker = new ScriptRuntimeTracker("inst_1", 10);
  const events: TriggerScriptRuntimeChangedEvent[] = [];
  tracker.setPublisher((event) => events.push(event));

  const generation = tracker.begin("stg_1", "ses_1");
  tracker.markRunning("stg_1", generation);
  tracker.recordLine("stg_1", generation, "stdout", "first");
  tracker.recordLine("stg_1", generation, "stdout", "second");
  await delay(30);

  assert.deepEqual(events.map((event) => [event.scriptRuntime.revision, event.scriptRuntime.status]), [
    [1, "starting"],
    [2, "running"],
    [3, "running"],
  ]);
  assert.equal(events.at(-1)?.scriptRuntime.lastOutputLine, "second");

  tracker.recordLine("stg_1", generation, "stderr", "permission denied");
  tracker.finish("stg_1", generation, "error");
  assert.equal(events.at(-1)?.scriptRuntime.revision, 4);
  assert.equal(events.at(-1)?.scriptRuntime.status, "error");
  assert.equal(events.at(-1)?.scriptRuntime.lastOutputLine, "permission denied");

  const nextGeneration = tracker.begin("stg_1", "ses_1");
  const published = events.length;
  tracker.markRunning("stg_1", generation);
  tracker.recordLine("stg_1", generation, "stdout", "stale");
  tracker.finish("stg_1", generation, "stopped");
  assert.equal(events.length, published);
  assert.equal(events.at(-1)?.scriptRuntime.revision, 5);
  assert.equal(events.at(-1)?.scriptRuntime.status, "starting");
  assert.equal(events.at(-1)?.scriptRuntime.lastOutputLine, undefined);

  tracker.markRunning("stg_1", nextGeneration);
  tracker.retainOnly(new Set());
  assert.equal(tracker.snapshot("stg_1"), undefined);
});

test("script runner incrementally parses split UTF-8, line endings, escapes, and output beyond the capture cap", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-script-parser-"));
  try {
    writeNodeScript(root, `
      import fs from "node:fs";
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      fs.writeSync(1, Buffer.from([0xc3]));
      await sleep(30);
      fs.writeSync(1, Buffer.from([0xa9, 0x0a]));
      fs.writeSync(1, "\\u001b[31mred\\u001b[0m\\u0007\\r\\n");
      fs.writeSync(1, "second\\r");
      await sleep(30);
      fs.writeSync(1, "\\n");
      fs.writeSync(1, "\\u001b]0;title\\u0007done\\u0008 \\n");
      fs.writeSync(1, "after-cap\\n");
    `);
    const lines: ScriptOutputLine[] = [];
    const outcome = await runScriptSource({
      type: "script",
      path: "run.sh",
      args: [],
    }, {
      workspaceRoot: root,
      maxOutputBytes: 12,
      onOutputLine: (line) => lines.push(line),
    });

    assert.equal(outcome.truncated, true);
    assert.ok(Buffer.byteLength(outcome.output, "utf8") <= 12);
    assert.deepEqual(lines.map((line) => line.text), ["é", "red", "second", "done", "after-cap"]);
    assert.ok(lines.every((line) => line.stream === "stdout"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("status output strips terminal escapes and truncates by UTF-16 units without splitting surrogate pairs", () => {
  assert.equal(sanitizeScriptOutputLine("  \u001b[31mred\u001b[0m\u0007  "), "red");
  const truncated = sanitizeScriptOutputLine(`x${"😀".repeat(300)}z`);
  assert.ok(truncated);
  assert.ok(truncated.length <= 500);
  assert.ok(truncated.endsWith("z"));
  assert.ok(truncated.startsWith("😀"));
  for (let index = 0; index < truncated.length; index += 1) {
    const unit = truncated.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = truncated.charCodeAt(index + 1);
      assert.ok(next >= 0xdc00 && next <= 0xdfff, "high surrogate must be followed by a low surrogate");
      index += 1;
    } else {
      assert.ok(unit < 0xdc00 || unit > 0xdfff, "low surrogate must be preceded by a high surrogate");
    }
  }
});

test("instance-lifetime script runtime publishes starting, running, output, and stopped states", async (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-script-runtime-manager-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "triggers"), { recursive: true });
  const scriptPath = path.join(root, "run.sh");
  fs.writeFileSync(scriptPath, "#!/bin/sh\nprintf 'boot line\\n'\nwhile [ ! -f finish ]; do sleep 0.02; done\nprintf 'final line\\n'\nexit 2\n");
  fs.chmodSync(scriptPath, 0o755);
  const paths = storagePaths(root);
  const store = new SessionTriggerStore(paths, { instanceId: "inst_runtime", workspaceRoot: root });
  const sent: string[] = [];
  const executor = new SessionTriggerExecutor(store, {
    async sendMessage(_sessionId: string, input: { message: string }) {
      sent.push(input.message);
      return { provider: "test", action: "send", session: { turns: [] } };
    },
  } as never, { workspaceRoot: root });
  const events: TriggerScriptRuntimeChangedEvent[] = [];
  const manager = new SessionTriggerManager(store, executor, paths, (type, payload) => {
    if (type === "trigger.script-runtime.changed") events.push(payload as TriggerScriptRuntimeChangedEvent);
  }, "inst_runtime");
  context.after(async () => {
    executor.beginDrain();
    manager.stop();
    await executor.waitForScriptsToStop();
  });

  const { trigger } = store.createSessionTrigger({
    name: "Follow instance",
    source: { type: "script", path: "run.sh", args: [], runWithInstance: true },
    action: { promptTemplate: "Result: {{event.summary}}" },
    target: { type: "ai-session", aiSessionId: "session-a" },
    lifecycle: "temporary",
  });
  manager.start();

  await waitFor(
    () => {
      const runtime = executor.scriptRuntimeSnapshot(trigger.sessionTriggerId);
      return runtime?.status === "running" && runtime.lastOutputLine === "boot line";
    },
    "script runtime did not expose running status and boot output",
  );
  await waitFor(
    () => events.some((event) => event.scriptRuntime.status === "running" && event.scriptRuntime.lastOutputLine === "boot line"),
    "script runtime did not publish coalesced running output",
  );

  fs.writeFileSync(path.join(root, "finish"), "");
  await waitFor(
    () => {
      const runtime = executor.scriptRuntimeSnapshot(trigger.sessionTriggerId);
      return runtime?.status === "stopped" && runtime.lastOutputLine === "final line";
    },
    "script runtime did not settle as stopped with final output",
  );

  assert.deepEqual(sent, []);
  assert.ok(events.some((event) => event.scriptRuntime.status === "starting"));
  assert.ok(events.some((event) => event.scriptRuntime.status === "running" && event.scriptRuntime.lastOutputLine === "boot line"));
  assert.ok(events.some((event) => event.scriptRuntime.status === "stopped" && event.scriptRuntime.lastOutputLine === "final line"));
  assert.ok(events.every((event) => event.instanceId === "inst_runtime" && event.sessionId === "session-a"));
  for (let index = 1; index < events.length; index += 1) {
    assert.ok(events[index].scriptRuntime.revision > events[index - 1].scriptRuntime.revision);
  }
});

test("pre-aborted script execution releases its completion without publishing runtime state", async (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-script-runtime-abort-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "triggers"), { recursive: true });
  const scriptPath = path.join(root, "run.sh");
  fs.writeFileSync(scriptPath, "#!/bin/sh\nexit 0\n");
  fs.chmodSync(scriptPath, 0o755);
  const paths = storagePaths(root);
  const store = new SessionTriggerStore(paths, { instanceId: "inst_abort", workspaceRoot: root });
  const executor = new SessionTriggerExecutor(store, {
    async sendMessage() {
      throw new Error("A cancelled script must not send a message.");
    },
  } as never, { workspaceRoot: root });
  const { trigger } = store.createSessionTrigger({
    name: "Paused script",
    source: { type: "script", path: "run.sh", args: [], runWithInstance: true },
    action: { promptTemplate: "Result: {{event.summary}}" },
    target: { type: "ai-session", aiSessionId: "session-a" },
    lifecycle: "temporary",
  });
  store.updateSessionTrigger(trigger.sessionTriggerId, { state: "paused" });

  await assert.rejects(executor.execute({ trigger, eventType: "script" }), (error: any) => {
    assert.equal(error.code, "TRIGGER_SCRIPT_CANCELLED");
    return true;
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Script completion was not released.")), 250);
    executor.waitForScriptsToStop().then(() => {
      clearTimeout(timer);
      resolve();
    }, (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  assert.equal(executor.scriptRuntimeSnapshot(trigger.sessionTriggerId), undefined);
});
