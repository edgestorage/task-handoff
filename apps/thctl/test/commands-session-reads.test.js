import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { CliProfileStore } from "../src/config.ts";
import { runCli } from "../src/program.ts";
import { createFakeControlPlane } from "./helpers/fake-control-plane.js";

function capture() {
  const out = [];
  const err = [];
  return { streams: { stdout: (text) => out.push(text), stderr: (text) => err.push(text) }, stdout: () => out.join(""), stderr: () => err.join("") };
}

function tempStore() {
  return new CliProfileStore(fs.mkdtempSync(path.join(os.tmpdir(), "thctl-session-reads-")));
}

async function signedIn() {
  const store = tempStore();
  const fake = createFakeControlPlane({ origin: "http://cp.test" });
  const add = capture();
  assert.equal(await runCli(["node", "thctl", "profile", "add", "http://cp.test"], { store, streams: add.streams, fetchImpl: fake.fetchImpl, isTty: false }), 0, add.stderr());
  const login = capture();
  let polls = 0;
  assert.equal(await runCli(["node", "thctl", "login", "--device"], {
    store,
    streams: login.streams,
    fetchImpl: fake.fetchImpl,
    isTty: false,
    sleep: async () => {
      polls += 1;
      if (polls >= 2) fake.state.deviceApproved = true;
    },
  }), 0, login.stderr());
  return { store, fake };
}

function run(fake, store, argv, options = {}) {
  const output = capture();
  return runCli(["node", "thctl", ...argv], { store, streams: output.streams, fetchImpl: fake.fetchImpl, isTty: false, ...options })
    .then((code) => ({ code, ...output }));
}

test("app-session logs reads the instance log tail", async () => {
  const { store, fake } = await signedIn();
  const listed = await run(fake, store, ["app-session", "logs", "instance_fake001", "appsess_fakegui1", "--max-bytes", "2048", "--json"]);
  assert.equal(listed.code, 0, listed.stderr());
  const logs = JSON.parse(listed.stdout());
  assert.equal(logs.sessionId, "appsess_fakegui1");
  assert.equal(logs.maxBytes, 2048);
  assert.equal(logs.files[0].name, "session.log");
  const call = fake.state.calls.find((entry) => entry.path.endsWith("/logs"));
  assert.equal(call?.search, "?maxBytes=2048");

  const text = await run(fake, store, ["app-session", "logs", "instance_fake001", "appsess_fakegui1", "--table"]);
  assert.equal(text.code, 0, text.stderr());
  assert.match(text.stdout(), /==> session\.log <==/);
  assert.match(text.stdout(), /fake log line 2/);

  const invalid = await run(fake, store, ["app-session", "logs", "instance_fake001", "appsess_fakegui1", "--max-bytes", "0"]);
  assert.equal(invalid.code, 2);
  assert.match(invalid.stderr(), /CLI_INVALID_OPTION/);
});

test("app-session terminal prints a bounded plain-text snapshot and keeps the wire model", async () => {
  const { store, fake } = await signedIn();
  const wire = await run(fake, store, ["app-session", "terminal", "instance_fake001", "appsess_fake001", "--tail", "2", "--json"]);
  assert.equal(wire.code, 0, wire.stderr());
  const snapshot = JSON.parse(wire.stdout());
  assert.equal(snapshot.instanceId, "instance_fake001");
  assert.equal(snapshot.appSessionId, "appsess_fake001");
  assert.equal(snapshot.requestedLines, 2);
  assert.equal(snapshot.lineCount, 5);
  assert.equal(snapshot.columnCount, 80);
  assert.equal(snapshot.byteCount, Buffer.byteLength(snapshot.content));
  assert.equal(snapshot.truncated, true);
  assert.doesNotMatch(snapshot.content, /\u001b\[/);
  const call = fake.state.calls.filter((entry) => entry.path.endsWith("/terminal-snapshot")).at(-1);
  assert.equal(call?.method, "GET");
  assert.equal(call?.search, "?tail=2");

  const text = await run(fake, store, ["app-session", "terminal", "instance_fake001", "appsess_fake001", "--tail", "2", "--table"]);
  assert.equal(text.code, 0, text.stderr());
  assert.match(text.stdout(), /fake terminal line 2/);
  assert.match(text.stdout(), /5 line\(s\), 80 column\(s\).*truncated/);
  assert.doesNotMatch(text.stdout(), /\u001b\[/);

  const missing = await run(fake, store, ["app-session", "terminal", "instance_fake001", "appsess_missing1"]);
  assert.equal(missing.code, 7);
  assert.match(missing.stderr(), /APP_SESSION_NOT_FOUND/);

  const stopped = await run(fake, store, ["app-session", "terminal", "instance_fake001", "appsess_stopped1"]);
  assert.equal(stopped.code, 8);
  assert.match(stopped.stderr(), /APP_TERMINAL_SNAPSHOT_UNAVAILABLE/);

  const invalidZero = await run(fake, store, ["app-session", "terminal", "instance_fake001", "appsess_fake001", "--tail", "0"]);
  assert.equal(invalidZero.code, 2);
  assert.match(invalidZero.stderr(), /CLI_INVALID_OPTION/);

  const invalidLarge = await run(fake, store, ["app-session", "terminal", "instance_fake001", "appsess_fake001", "--tail", "2001"]);
  assert.equal(invalidLarge.code, 2);
  assert.match(invalidLarge.stderr(), /1 and 2000/);
});

test("terminal-input preserves text, UTF-8 stdin and ordered keys in one confirmed write", async () => {
  const { store, fake } = await signedIn();
  const args = ["app-session", "terminal-input", "instance_fake001", "appsess_fake001"];
  const writes = [];
  const fetchImpl = async (input, init) => {
    if (!new URL(String(input)).pathname.endsWith("/terminal-input")) return fake.fetchImpl(input, init);
    assert.equal(new URL(String(input)).pathname, "/api/controlled-instances/instance_fake001/apps/sessions/appsess_fake001/terminal-input");
    assert.equal(init.method, "POST");
    writes.push(JSON.parse(init.body));
    return Response.json({ data: { accepted: true, future: true } });
  };
  const send = (flags, options = {}) => run(fake, store, [...args, ...flags], { fetchImpl, ...options });
  assert.equal((await send(["--text", "secret"], { isTty: true, confirm: () => assert.fail("must require --yes") })).code, 4);
  const preview = await send(["--text", "secret", "--dry-run"]);
  assert.equal(preview.code, 0);
  assert.deepEqual(JSON.parse(preview.stdout()).body, { data: "***" });
  for (const flags of [[], ["--key", "unexpected"], ["--text", "a", "--stdin"], ["--key", "up", "--text", "a"], ["--text", "界".repeat(5500)]]) {
    assert.equal((await send([...flags, "--yes"])).code, 2);
  }
  assert.equal(writes.length, 0);
  const text = await send(["--text", "  echo test  ", "--enter", "--yes"]);
  assert.equal(text.code, 0, text.stderr());
  assert.deepEqual(JSON.parse(text.stdout()), { accepted: true });
  assert.equal((await send(["--key", "down", "--key", "enter", "--key", "ctrl-c", "--yes"])).code, 0);
  const bytes = Buffer.from("文本\n");
  const terminal = { stdin: Readable.from([bytes.subarray(0, 1), bytes.subarray(1)]), stdout: process.stdout };
  assert.equal((await send(["--stdin", "--yes"], { terminal })).code, 0);
  assert.deepEqual(writes, [{ data: "  echo test  \r" }, { data: "\x1b[B\r\x03" }, { data: "文本\n" }]);
});

test("terminal-input never replays an ambiguous failure and handles unsupported instances", async () => {
  const { store, fake } = await signedIn();
  const args = ["app-session", "terminal-input", "instance_fake001", "appsess_fake001", "--text", "private-input", "--yes"];
  let attempts = 0;
  const fetchImpl = async (input, init) => {
    if (!new URL(String(input)).pathname.endsWith("/terminal-input")) return fake.fetchImpl(input, init);
    attempts++;
    if (attempts === 1) throw new Error("connection lost: private-input");
    return Response.json({ error: { code: "APP_TERMINAL_INPUT_UNSUPPORTED", message: "unavailable" } }, { status: 409 });
  };
  const failed = await run(fake, store, args, { fetchImpl });
  assert.equal(attempts, 1);
  assert.equal(failed.code, 10);
  assert.doesNotMatch(failed.stderr(), /private-input/);
  assert.equal((await run(fake, store, args, { fetchImpl })).code, 14);
  assert.equal(attempts, 2);
});

test("app-session terminal normalizes a missing route to a capability error", async () => {
  const { store, fake } = await signedIn();
  const fetchImpl = async (input, init) => {
    if (new URL(String(input)).pathname.endsWith("/terminal-snapshot")) return new Response("", { status: 404 });
    return fake.fetchImpl(input, init);
  };
  const output = await run(fake, store, ["app-session", "terminal", "instance_fake001", "appsess_fake001"], { fetchImpl });
  assert.equal(output.code, 14);
  assert.match(output.stderr(), /CLI_CAPABILITY_MISSING/);
  assert.match(output.stderr(), /app-session terminal/);
});

test("app-session screenshot saves the PNG and surfaces unavailable GUI sessions", async () => {
  const { store, fake } = await signedIn();
  const target = path.join(store.directory, "shot.png");
  const saved = await run(fake, store, ["app-session", "screenshot", "instance_fake001", "appsess_fakegui1", "--out", target, "--json"]);
  assert.equal(saved.code, 0, saved.stderr());
  const result = JSON.parse(saved.stdout());
  assert.equal(result.path, target);
  assert.equal(result.contentType, "image/png");
  assert.equal(result.size, 16);
  assert.equal(fs.readFileSync(target).subarray(0, 8).toString("hex"), "89504e470d0a1a0a");

  const unavailable = await run(fake, store, ["app-session", "screenshot", "instance_fake001", "appsess_fake001", "--out", target]);
  assert.equal(unavailable.code, 8);
  assert.match(unavailable.stderr(), /APP_SCREENSHOT_UNAVAILABLE/);
});

test("ai-session transcript prints the tail and keeps the wire model with --json", async () => {
  const { store, fake } = await signedIn();
  const text = await run(fake, store, ["ai-session", "transcript", "instance_fake001", "ais_fake0000001", "--table"]);
  assert.equal(text.code, 0, text.stderr());
  assert.match(text.stdout(), /fake transcript line 2/);
  assert.match(text.stdout(), /42 line\(s\)/);

  const full = await run(fake, store, ["ai-session", "transcript", "instance_fake001", "ais_fake0000001", "--tail", "5", "--json"]);
  assert.equal(full.code, 0, full.stderr());
  assert.equal(JSON.parse(full.stdout()).lineCount, 42);
  const call = fake.state.calls.filter((entry) => entry.path.endsWith("/transcript")).at(-1);
  assert.equal(call?.search, "?tail=5");
});

test("ai-session story-content lists documents and reads one document", async () => {
  const { store, fake } = await signedIn();
  const listed = await run(fake, store, ["ai-session", "story-content", "instance_fake001", "ais_fake0000001", "--json"]);
  assert.equal(listed.code, 0, listed.stderr());
  const content = JSON.parse(listed.stdout());
  assert.equal(content.storyId, "story_fake000001");
  assert.equal(content.documents[0].storyPath, "intro.md");

  const read = await run(fake, store, ["ai-session", "story-content", "read", "instance_fake001", "ais_fake0000001", "--path", "intro.md", "--json"]);
  assert.equal(read.code, 0, read.stderr());
  const preview = JSON.parse(read.stdout());
  assert.equal(preview.storyPath, "intro.md");
  assert.match(preview.content, /Fake story/);

  const text = await run(fake, store, ["ai-session", "story-content", "read", "instance_fake001", "ais_fake0000001", "--path", "intro.md"]);
  assert.equal(text.code, 0, text.stderr());
  assert.match(text.stdout(), /Body text\./);

  const missing = await run(fake, store, ["ai-session", "story-content", "read", "instance_fake001", "ais_fake0000001"]);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr(), /CLI_OPTION_MISSING/);
});

test("instance app catalog reads the catalog and replaces the custom catalog", async () => {
  const { store, fake } = await signedIn();
  const catalog = await run(fake, store, ["instance", "app", "catalog", "instance_fake001", "--json"]);
  assert.equal(catalog.code, 0, catalog.stderr());
  assert.deepEqual(JSON.parse(catalog.stdout()).items.map((item) => item.id), ["codex", "chromium"]);

  const custom = await run(fake, store, ["instance", "app", "catalog", "custom", "instance_fake001", "--json"]);
  assert.equal(custom.code, 0, custom.stderr());
  assert.equal(JSON.parse(custom.stdout()).items[0].id, "notepad");

  const configPath = path.join(store.directory, "custom-apps.json");
  fs.writeFileSync(configPath, JSON.stringify({ items: [{ id: "calc", name: "Calculator", kind: "gui", command: "calc" }] }));
  const dryRun = await run(fake, store, ["instance", "app", "catalog", "custom", "update", "instance_fake001", "--config", configPath, "--dry-run"]);
  assert.equal(dryRun.code, 0, dryRun.stderr());
  assert.equal(fake.state.calls.some((call) => call.method === "PATCH" && call.path.endsWith("/catalog/custom")), false);

  const updated = await run(fake, store, ["instance", "app", "catalog", "custom", "update", "instance_fake001", "--config", configPath, "--yes", "--json"]);
  assert.equal(updated.code, 0, updated.stderr());
  assert.equal(JSON.parse(updated.stdout()).items[0].id, "calc");
  const patch = fake.state.calls.filter((call) => call.method === "PATCH" && call.path.endsWith("/catalog/custom")).at(-1);
  assert.deepEqual(patch?.body, { items: [{ id: "calc", name: "Calculator", kind: "gui", command: "calc" }] });
});

test("instance app job --logs appends the job log tail", async () => {
  const { store, fake } = await signedIn();
  const installed = await run(fake, store, ["instance", "app", "install", "instance_fake001", "codex", "--yes", "--json"]);
  assert.equal(installed.code, 0, installed.stderr());
  const jobId = JSON.parse(installed.stdout()).id;

  const waited = await run(fake, store, ["instance", "app", "job", "instance_fake001", jobId, "--wait", "--logs"], { sleep: async () => {} });
  assert.equal(waited.code, 0, waited.stderr());
  assert.match(waited.stdout(), /install finished/);
});
