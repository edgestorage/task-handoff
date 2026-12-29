import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import semver from "semver";
import {
  TH_MINI_APP_BACKEND_ABI_VERSION,
  TH_MINI_APP_EXECUTOR_MAX_FRAME_BYTES,
  ThMiniAppEngineCapabilitySchema,
  ThMiniAppExecutorFrameSchema,
  ThMiniAppHostResultFrameSchema,
  ThMiniAppHostCallFrameSchema,
  ThMiniAppExecutorResultFrameSchema,
  ThMiniAppProtocolError,
  toThMiniAppError,
  type ThMiniAppEngineCapability,
  type ThMiniAppExecutorFrame,
  type ThMiniAppHostCallFrame,
  type ThMiniAppHostResultFrame,
} from "@task-handoff/th-mini-app-protocol";
import type {
  ThMiniAppExecutorAdapter,
  ThMiniAppExecutorInvokeRequest,
  ThMiniAppExecutorInvokeResult,
} from "./executor.ts";
import { thMiniAppBackendEntryPath } from "./package.ts";

const MACOS_SANDBOX_PROFILE = "(version 1) (allow default) (deny network*)";
const PROBE_TIMEOUT_MS = 8_000;
const STREAM_LIMIT_BYTES = 64 * 1024;
const RESULT_GRACE_MS = 100;

const PROBE_SCRIPT = String.raw`
import fs from "node:fs";
import net from "node:net";
import cp from "node:child_process";
import { Worker } from "node:worker_threads";

const result = {
  allowedRead: false,
  readOutsideDenied: false,
  writeOutsideDenied: false,
  childProcessDenied: false,
  workerDenied: false,
  addonDenied: false,
  networkDenied: false,
};
try {
  fs.readFileSync(process.argv[1], "utf8");
  result.allowedRead = true;
} catch {}
const denied = (operation) => {
  try {
    operation();
    return false;
  } catch (error) {
    return error?.code === "ERR_ACCESS_DENIED" || error?.code === "EACCES" || error?.code === "EPERM";
  }
};
result.readOutsideDenied = denied(() => fs.readFileSync(process.env.TH_MINI_APP_PROBE_OUTSIDE, "utf8"));
result.writeOutsideDenied = denied(() => fs.writeFileSync(process.env.TH_MINI_APP_PROBE_OUTSIDE, "changed"));
result.childProcessDenied = denied(() => cp.execFileSync(process.execPath, ["-e", "0"]));
result.workerDenied = denied(() => new Worker("0", { eval: true }));
result.addonDenied = process.permission?.has("addons") === false;
let finished = false;
const finish = () => {
  if (finished) return;
  finished = true;
  result.ok = Object.entries(result).every(([key, value]) => key === "networkDenied" || value === true) && result.networkDenied;
  process.stdout.write("__TH_MINI_APP_PROBE__" + JSON.stringify(result));
  process.exit(result.ok ? 0 : 1);
};
const socket = net.connect({ host: "127.0.0.1", port: Number(process.env.TH_MINI_APP_PROBE_PORT) });
socket.on("connect", () => { result.networkDenied = false; socket.destroy(); finish(); });
socket.on("error", () => { result.networkDenied = true; finish(); });
socket.setTimeout(1000, () => { result.networkDenied = true; socket.destroy(); finish(); });
`;

const NODE_GUEST_BOOTSTRAP = String.raw`
import readline from "node:readline";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ABI = 1;
const MAX_MESSAGE = 17 * 1024 * 1024;
const writeFrame = (frame, callback) => process.stdout.write(JSON.stringify(frame) + "\n", callback);
console.log = console.error;
console.info = console.error;
console.debug = console.error;
console.warn = console.error;

let invocation;
let controller = new AbortController();
let completed = false;
let callSequence = 0;
const pending = new Map();

function hostCall(capability, operation, input) {
  if (completed) return Promise.reject(Object.assign(new Error("The th-mini-app invocation is complete."), { code: "capability_denied" }));
  return new Promise((resolve, reject) => {
    callSequence += 1;
    const callId = String(callSequence);
    pending.set(callId, { resolve, reject });
    writeFrame({
      type: "host-call",
      abiVersion: ABI,
      requestId: invocation.requestId,
      callId,
      capability,
      operation,
      input,
    });
  });
}

function assertVirtualPath(value, write) {
  if (typeof value !== "string" || value.includes("\\") || value.includes("\0")) {
    throw Object.assign(new Error("Invalid virtual path."), { code: "capability_denied" });
  }
  const normalized = path.posix.normalize(value);
  if (normalized !== value) throw Object.assign(new Error("Virtual paths must be normalized."), { code: "capability_denied" });
  if (value === "/app" || value.startsWith("/app/")) {
    if (write) throw Object.assign(new Error("The /app view is read-only."), { code: "capability_denied" });
    return "app";
  }
  if (value === "/workspace" || value.startsWith("/workspace/")) return write ? "workspace.write" : "workspace.read";
  if (value === "/instance" || value.startsWith("/instance/")) return write ? "workspace.write" : "workspace.read";
  if (value === "/data" || value.startsWith("/data/")) return "storage";
  throw Object.assign(new Error("The path is outside /app, /workspace, /instance, or /data."), { code: "capability_denied" });
}

function fileCall(operation, pathValue, input, write) {
  return hostCall(assertVirtualPath(pathValue, write), operation, input);
}

const virtualFs = Object.freeze({
  async readFile(pathValue, encoding = "utf8") {
    const result = await fileCall("fs.readFile", pathValue, { path: pathValue, encoding }, false);
    return result.content;
  },
  writeFile(pathValue, content, encoding = "utf8") {
    return fileCall("fs.writeFile", pathValue, { path: pathValue, content, encoding }, true);
  },
  readdir(pathValue) {
    return fileCall("fs.readdir", pathValue, { path: pathValue }, false);
  },
  stat(pathValue) {
    return fileCall("fs.stat", pathValue, { path: pathValue }, false);
  },
  remove(pathValue) {
    return fileCall("fs.remove", pathValue, { path: pathValue }, true);
  },
  mkdir(pathValue, recursive = false) {
    return fileCall("fs.mkdir", pathValue, { path: pathValue, recursive }, true);
  },
  rename(from, to) {
    const capability = assertVirtualPath(from, true);
    if (assertVirtualPath(to, true) !== capability) throw Object.assign(new Error("A rename cannot cross capability roots."), { code: "capability_denied" });
    return hostCall(capability, "fs.rename", { from, to });
  },
});

const storage = Object.freeze({
  get: (key) => hostCall("storage", "storage.get", { key }),
  set: (key, value) => hostCall("storage", "storage.set", { key, value }),
  delete: (key) => hostCall("storage", "storage.delete", { key }),
  keys: () => hostCall("storage", "storage.keys", {}),
});

const http = Object.freeze({
  fetch: (input) => hostCall("http.fetch", "http.fetch", input),
});

const ai = Object.freeze({
  listSessions: (input = {}) => hostCall("ai", "ai.sessions.list", input),
  readSession: (input) => hostCall("ai", "ai.sessions.read", input),
  readTurn: (input) => hostCall("ai", "ai.sessions.turns.read", input),
  createSession: (input) => hostCall("ai", "ai.sessions.create", input),
});

function contextFor(frame) {
  return Object.freeze({
    app: Object.freeze({ id: frame.appId, revision: frame.revision }),
    method: frame.method,
    capabilities: Object.freeze([...frame.capabilities]),
    fs: virtualFs,
    storage,
    http,
    ai,
    signal: controller.signal,
    log: (...args) => console.error(...args),
  });
}

function serializeError(error) {
  const allowed = new Set(["capability_denied", "capability_unavailable", "backend_failed"]);
  const code = allowed.has(error && error.code) ? error.code : "backend_failed";
  const message = error instanceof Error ? error.message : String(error);
  return { code, message: String(message || "The th-mini-app backend failed.").slice(0, 4000) };
}

function finish(frame) {
  if (completed) return;
  completed = true;
  writeFrame(frame, () => process.exit(frame.ok ? 0 : 1));
}

async function runInvoke(frame) {
  invocation = frame;
  const module = await import(pathToFileURL(process.argv[1]).href);
  const methods = module.methods && typeof module.methods === "object" ? module.methods : undefined;
  const handlers = new Map(Object.entries(methods || {}));
  if (typeof module.registerTools === "function") {
    const names = Object.freeze(frame.toolNames.slice());
    await module.registerTools(Object.freeze({
      names,
      register(name, handler) {
        if (!names.includes(name)) throw new Error("Undeclared backend tool: " + name);
        if (typeof handler !== "function") throw new Error("Invalid backend tool handler: " + name);
        if (handlers.has(name)) throw new Error("Duplicate backend handler: " + name);
        handlers.set(name, handler);
        return () => handlers.get(name) === handler && handlers.delete(name);
      },
    }));
  }
  const handler = handlers.get(frame.method);
  if (typeof handler !== "function") {
    finish({ type: "result", abiVersion: ABI, requestId: frame.requestId, ok: false, error: { code: "backend_failed", message: "The backend does not export the declared method.", retryable: false } });
    return;
  }
  try {
    const output = await handler(frame.input, contextFor(frame));
    const serialized = JSON.stringify(output);
    if (serialized === undefined) throw new Error("The backend method returned a non-JSON result.");
    finish({ type: "result", abiVersion: ABI, requestId: frame.requestId, ok: true, result: JSON.parse(serialized) });
  } catch (error) {
    finish({ type: "result", abiVersion: ABI, requestId: frame.requestId, ok: false, error: serializeError(error) });
  }
}

function handleHostResult(frame) {
  const entry = pending.get(frame.callId);
  if (!entry) throw new Error("The host returned an unknown call ID.");
  pending.delete(frame.callId);
  if (frame.ok) entry.resolve(frame.result);
  else entry.reject(Object.assign(new Error(frame.error && frame.error.message || "The host capability call failed."), { code: frame.error && frame.error.code || "capability_denied" }));
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  try {
    if (Buffer.byteLength(line, "utf8") > MAX_MESSAGE) throw new Error("Executor frame exceeded the limit.");
    const frame = JSON.parse(line);
    if (frame.type === "invoke" && !invocation) {
      void runInvoke(frame).catch((error) => finish({ type: "result", abiVersion: ABI, requestId: frame.requestId, ok: false, error: serializeError(error) }));
      return;
    }
    if (frame.type === "host-result" && invocation && frame.requestId === invocation.requestId) {
      handleHostResult(frame);
      return;
    }
    if (frame.type === "cancel" && invocation && frame.requestId === invocation.requestId) {
      controller.abort(new Error("The th-mini-app invocation was cancelled."));
      return;
    }
    throw new Error("Unexpected executor frame.");
  } catch (error) {
    if (invocation) finish({ type: "result", abiVersion: ABI, requestId: invocation.requestId, ok: false, error: serializeError(error) });
    else process.exit(1);
  }
});
`;

type IsolationCommand = { kind: string; command: string; args: string[] };

export type NodeExecutorAdapterOptions = {
  /** Explicit fixed Node executable. The host PATH is never consulted for execution. */
  nodeExecutable?: string;
  probeTimeoutMs?: number;
};

function executableExists(value: string) {
  try {
    fs.accessSync(value, fs.constants.X_OK);
    return fs.statSync(value).isFile();
  } catch {
    return false;
  }
}

function isolationCandidates(): IsolationCommand[] {
  if (process.platform === "darwin" && executableExists("/usr/bin/sandbox-exec")) {
    return [{ kind: "sandbox-exec", command: "/usr/bin/sandbox-exec", args: ["-p", MACOS_SANDBOX_PROFILE] }];
  }
  if (process.platform === "linux") {
    const unshare = ["/usr/bin/unshare", "/bin/unshare"].find(executableExists);
    if (unshare) return [{ kind: "unshare", command: unshare, args: ["-Urn", "--"] }];
  }
  return [];
}

function terminate(child: ChildProcessWithoutNullStreams) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
    else child.kill("SIGKILL");
  } catch {
    try { child.kill("SIGKILL"); } catch { /* already exited */ }
  }
}

function spawnNode(input: {
  executable: string;
  isolation: IsolationCommand;
  nodeArgs: string[];
  cwd: string;
  env: Record<string, string>;
}) {
  return spawn(input.isolation.command, [...input.isolation.args, input.executable, ...input.nodeArgs], {
    cwd: input.cwd,
    env: input.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
    shell: false,
  });
}

async function nodeVersion(executable: string) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(executable, ["--version"], { env: {}, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { output += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("close", (code) => {
      const match = output.trim().match(/^v?(\d+\.\d+\.\d+)/);
      if (code === 0 && match) resolve(match[1]!);
      else reject(new Error(stderr.trim() || `Node version probe exited with ${code}.`));
    });
  });
}

async function probeIsolation(
  executable: string,
  candidate: IsolationCommand,
  timeoutMs: number,
): Promise<{ ok: boolean; reason?: string }> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "th-mini-app-node-probe-")));
  const allowed = path.join(root, "allowed");
  const outside = path.join(root, "outside.txt");
  fs.mkdirSync(allowed, { recursive: true, mode: 0o700 });
  fs.writeFileSync(outside, "outside", { mode: 0o600 });
  fs.writeFileSync(path.join(allowed, "probe.mjs"), PROBE_SCRIPT, { mode: 0o600 });
  const server = net.createServer((socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    return await new Promise((resolve) => {
      let stdout = "";
      let stderr = "";
      let settled = false;
      const finish = (value: { ok: boolean; reason?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const child = spawnNode({
        executable,
        isolation: candidate,
        cwd: allowed,
        env: { TZ: "UTC", LANG: "C.UTF-8", LC_ALL: "C.UTF-8", NODE_NO_WARNINGS: "1", TH_MINI_APP_PROBE_OUTSIDE: outside, TH_MINI_APP_PROBE_PORT: String(port) },
        nodeArgs: ["--permission", "--no-warnings", `--allow-fs-read=${allowed}`, path.join(allowed, "probe.mjs")],
      });
      const timer = setTimeout(() => {
        terminate(child);
        finish({ ok: false, reason: "The Node isolation probe timed out." });
      }, timeoutMs);
      child.stdout.on("data", (chunk) => { stdout = (stdout + String(chunk)).slice(-STREAM_LIMIT_BYTES); });
      child.stderr.on("data", (chunk) => { stderr = (stderr + String(chunk)).slice(-STREAM_LIMIT_BYTES); });
      child.on("error", (error) => finish({ ok: false, reason: error.message }));
      child.on("close", (code) => {
        const marker = stdout.lastIndexOf("__TH_MINI_APP_PROBE__");
        if (code === 0 && marker >= 0) {
          try {
            const result = JSON.parse(stdout.slice(marker + "__TH_MINI_APP_PROBE__".length));
            if (result.ok === true) finish({ ok: true });
            else {
              const failed = ["allowedRead", "readOutsideDenied", "writeOutsideDenied", "childProcessDenied", "workerDenied", "addonDenied", "networkDenied"]
                .filter((key) => result[key] !== true);
              finish({ ok: false, reason: `The isolation probe did not deny ${failed.join(", ") || "an unknown capability"}.` });
            }
          } catch {
            finish({ ok: false, reason: "The isolation probe returned malformed output." });
          }
        } else {
          finish({ ok: false, reason: stderr.trim() || `The isolation probe exited with ${code}.` });
        }
      });
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function frameErrorToResult(error: unknown): ThMiniAppExecutorInvokeResult {
  const normalized = toThMiniAppError(error, "executor_crashed");
  return {
    ok: false,
    error: {
      code: normalized.code,
      message: normalized.message,
      ...(normalized.path === undefined ? {} : { path: normalized.path }),
      retryable: normalized.retryable,
    },
  };
}

export class NodeExecutorAdapter implements ThMiniAppExecutorAdapter {
  readonly engine = "node";
  readonly abiVersion = TH_MINI_APP_BACKEND_ABI_VERSION;
  private readonly executable: string;
  private readonly probeTimeoutMs: number;
  private isolation?: IsolationCommand;
  private probeResult?: ThMiniAppEngineCapability;
  private version?: string;

  private constructor(options: NodeExecutorAdapterOptions) {
    this.executable = path.resolve(options.nodeExecutable || process.execPath);
    this.probeTimeoutMs = options.probeTimeoutMs ?? PROBE_TIMEOUT_MS;
  }

  static async create(options: NodeExecutorAdapterOptions = {}) {
    const adapter = new NodeExecutorAdapter(options);
    await adapter.probe();
    return adapter;
  }

  async probe(): Promise<ThMiniAppEngineCapability> {
    if (this.probeResult) return this.probeResult;
    if (!executableExists(this.executable)) {
      return this.finishProbe(false, "none", "The configured fixed Node executable is unavailable.", []);
    }
    try {
      this.version = await nodeVersion(this.executable);
    } catch (error) {
      return this.finishProbe(false, "none", error instanceof Error ? error.message : String(error), []);
    }
    const candidates = isolationCandidates();
    if (!candidates.length) {
      return this.finishProbe(false, "none", "No supported local network and process isolation primitive is available.", []);
    }
    const failures: string[] = [];
    for (const candidate of candidates) {
      const result = await probeIsolation(this.executable, candidate, this.probeTimeoutMs);
      if (result.ok) {
        this.isolation = candidate;
        this.probeResult = ThMiniAppEngineCapabilitySchema.parse({
          engine: this.engine,
          available: true,
          abiVersions: [this.abiVersion],
          isolation: { available: true, kind: candidate.kind },
        });
        return this.probeResult;
      }
      failures.push(result.reason || `${candidate.kind} probe failed.`);
    }
    return this.finishProbe(false, candidates[0]?.kind || "none", failures.join("; "), [this.abiVersion]);
  }

  private finishProbe(available: boolean, kind: string, reason: string, abiVersions: number[]) {
    this.probeResult = ThMiniAppEngineCapabilitySchema.parse({
      engine: this.engine,
      available,
      abiVersions,
      isolation: { available, kind, reason },
    });
    return this.probeResult;
  }

  async invoke(request: ThMiniAppExecutorInvokeRequest): Promise<ThMiniAppExecutorInvokeResult> {
    const engine = await this.probe();
    if (!engine.available || !this.isolation) {
      return { ok: false, error: { code: "engine_unavailable", message: engine.isolation.reason || "Node execution isolation is unavailable.", retryable: false } };
    }
    const runtime = request.backend.manifest.runtime;
    if (runtime.engine !== "node" || !runtime.node) {
      return { ok: false, error: { code: "engine_unavailable", message: "The backend does not declare the Node engine.", retryable: false } };
    }
    if (runtime.abiVersion !== this.abiVersion) {
      return { ok: false, error: { code: "version_mismatch", message: "The backend ABI is not supported by this executor.", retryable: false } };
    }
    if (!this.version || !semver.satisfies(this.version, runtime.node.versionRange, { includePrerelease: true })) {
      return { ok: false, error: { code: "version_mismatch", message: `The fixed Node ${this.version || "runtime"} does not satisfy ${runtime.node.versionRange}.`, retryable: false } };
    }
    let entry: string;
    try {
      entry = fs.realpathSync(thMiniAppBackendEntryPath(request.backend));
      const relative = path.relative(request.backend.root, entry);
      if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Backend entry escapes its package.");
    } catch (error) {
      return { ok: false, error: { code: "backend_invalid", message: error instanceof Error ? error.message : String(error), retryable: false } };
    }

    return await new Promise((resolve) => {
      let settled = false;
      let resultSeen = false;
      let stdoutBuffer = "";
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let stderrLineBuffer = "";
      let timedOut = false;
      let cancelled = false;
      let limitExceeded = false;
      const seenCalls = new Set<string>();
      let child: ChildProcessWithoutNullStreams;
      const emitStderrLines = (chunk: string, flushPartial = false) => {
        if (!request.stderr) return;
        stderrLineBuffer += chunk;
        const lines = stderrLineBuffer.split(/\r?\n/);
        stderrLineBuffer = lines.pop() || "";
        for (const line of lines) request.stderr(line);
        if (flushPartial && stderrLineBuffer) {
          request.stderr(stderrLineBuffer);
          stderrLineBuffer = "";
        }
        if (stderrLineBuffer.length > 4_096) stderrLineBuffer = stderrLineBuffer.slice(-4_096);
      };
      const settle = (value: ThMiniAppExecutorInvokeResult) => {
        if (settled) return;
        settled = true;
        emitStderrLines("", true);
        clearTimeout(timer);
        request.signal?.removeEventListener("abort", abort);
        if (child.exitCode === null && child.signalCode === null) terminate(child);
        resolve(value);
      };
      const abort = () => {
        cancelled = true;
        try { child.stdin.write(JSON.stringify({ type: "cancel", abiVersion: this.abiVersion, requestId: request.requestId }) + "\n"); } catch { /* child may already be gone */ }
        setTimeout(() => {
          terminate(child);
          settle({ ok: false, error: { code: "cancelled", message: "The th-mini-app invocation was cancelled.", retryable: false } });
        }, RESULT_GRACE_MS);
      };
      const timer = setTimeout(() => {
        timedOut = true;
        terminate(child);
        settle({ ok: false, error: { code: "timeout", message: `The th-mini-app method exceeded ${request.limits.timeoutMs} ms.`, retryable: false } });
      }, request.limits.timeoutMs);
      try {
        child = spawnNode({
          executable: this.executable,
          isolation: this.isolation!,
          cwd: request.backend.root,
          env: { TZ: "UTC", LANG: "C.UTF-8", LC_ALL: "C.UTF-8", NODE_NO_WARNINGS: "1" },
          nodeArgs: [
            "--permission",
            "--no-warnings",
            `--allow-fs-read=${request.backend.root}`,
            "--input-type=module",
            "--eval",
            NODE_GUEST_BOOTSTRAP,
            entry,
          ],
        });
      } catch (error) {
        clearTimeout(timer);
        resolve({ ok: false, error: { code: "executor_crashed", message: error instanceof Error ? error.message : String(error), retryable: false } });
        return;
      }
      child.on("error", (error) => settle({ ok: false, error: { code: "executor_crashed", message: error.message, retryable: false } }));
      child.on("close", (code, signal) => {
        if (settled || resultSeen) return;
        if (timedOut || cancelled || limitExceeded) return;
        settle({
          ok: false,
          error: {
            code: "executor_crashed",
            message: `The th-mini-app worker exited before returning a result (${code ?? signal ?? "unknown"}).`,
            retryable: false,
          },
        });
      });
      child.stdin.on("error", () => undefined);
      child.stderr.on("data", (chunk: Buffer) => {
        stderrBytes += chunk.length;
        emitStderrLines(chunk.toString("utf8"));
        if (stderrBytes > STREAM_LIMIT_BYTES) {
          limitExceeded = true;
          terminate(child);
          settle({ ok: false, error: { code: "limit_exceeded", message: "The th-mini-app worker exceeded its diagnostic output limit.", retryable: false } });
        }
      });

      const writeHostResult = (frame: ThMiniAppHostResultFrame) => {
        const serialized = `${JSON.stringify(frame)}\n`;
        if (Buffer.byteLength(serialized, "utf8") > request.limits.maxOutputBytes + STREAM_LIMIT_BYTES) {
          limitExceeded = true;
          terminate(child);
          settle({ ok: false, error: { code: "limit_exceeded", message: "A host capability result exceeded the output limit.", retryable: false } });
          return;
        }
        try { child.stdin.write(serialized); } catch { terminate(child); }
      };

      const handleFrame = async (frame: ThMiniAppExecutorFrame) => {
        if (frame.requestId !== request.requestId) {
          terminate(child);
          settle({ ok: false, error: { code: "executor_crashed", message: "The th-mini-app worker returned a frame for another request.", retryable: false } });
          return;
        }
        if (frame.type === "host-call") {
          if (seenCalls.has(frame.callId)) {
            terminate(child);
            settle({ ok: false, error: { code: "executor_crashed", message: "The th-mini-app worker reused a host-call ID.", retryable: false } });
            return;
          }
          seenCalls.add(frame.callId);
          const parsed = ThMiniAppHostCallFrameSchema.parse(frame);
          try {
            const result = await request.hostCall(parsed, request.signal);
            writeHostResult(ThMiniAppHostResultFrameSchema.parse({
              type: "host-result",
              abiVersion: this.abiVersion,
              requestId: request.requestId,
              callId: frame.callId,
              ok: true,
              result,
            }));
          } catch (error) {
            const normalized = toThMiniAppError(error, "capability_denied");
            writeHostResult({
              type: "host-result",
              abiVersion: this.abiVersion,
              requestId: request.requestId,
              callId: frame.callId,
              ok: false,
              error: normalized,
            });
          }
          return;
        }
        if (frame.type === "result") {
          if (resultSeen) {
            terminate(child);
            settle({ ok: false, error: { code: "executor_crashed", message: "The th-mini-app worker returned duplicate results.", retryable: false } });
            return;
          }
          resultSeen = true;
          const parsed = ThMiniAppExecutorResultFrameSchema.parse(frame);
          if (parsed.ok) settle({ ok: true, result: parsed.result });
          else settle({ ok: false, error: parsed.error! });
          return;
        }
        terminate(child);
        settle({ ok: false, error: { code: "executor_crashed", message: "The th-mini-app worker sent an unexpected frame.", retryable: false } });
      };

      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > request.limits.maxOutputBytes + STREAM_LIMIT_BYTES || chunk.length > TH_MINI_APP_EXECUTOR_MAX_FRAME_BYTES) {
          limitExceeded = true;
          terminate(child);
          settle({ ok: false, error: { code: "limit_exceeded", message: "The th-mini-app worker exceeded its output limit.", retryable: false } });
          return;
        }
        stdoutBuffer += chunk.toString("utf8");
        if (Buffer.byteLength(stdoutBuffer, "utf8") > request.limits.maxOutputBytes + STREAM_LIMIT_BYTES) {
          limitExceeded = true;
          terminate(child);
          settle({ ok: false, error: { code: "limit_exceeded", message: "The th-mini-app worker exceeded its output limit.", retryable: false } });
          return;
        }
        let newline = stdoutBuffer.indexOf("\n");
        while (newline >= 0) {
          const line = stdoutBuffer.slice(0, newline);
          stdoutBuffer = stdoutBuffer.slice(newline + 1);
          if (!line.trim()) continue;
          if (Buffer.byteLength(line, "utf8") > TH_MINI_APP_EXECUTOR_MAX_FRAME_BYTES) {
            limitExceeded = true;
            terminate(child);
            settle({ ok: false, error: { code: "limit_exceeded", message: "The th-mini-app worker emitted an oversized frame.", retryable: false } });
            return;
          }
          let frame: ThMiniAppExecutorFrame;
          try {
            frame = ThMiniAppExecutorFrameSchema.parse(JSON.parse(line));
          } catch {
            terminate(child);
            settle({ ok: false, error: { code: "executor_crashed", message: "The th-mini-app worker emitted malformed JSON.", retryable: false } });
            return;
          }
          void handleFrame(frame).catch((error) => {
            terminate(child);
            settle(frameErrorToResult(error));
          });
          newline = stdoutBuffer.indexOf("\n");
        }
      });
      if (request.signal?.aborted) abort();
      else request.signal?.addEventListener("abort", abort, { once: true });
      try {
        child.stdin.write(JSON.stringify({
          type: "invoke",
          abiVersion: this.abiVersion,
          requestId: request.requestId,
          appId: request.appId,
          revision: request.revision,
          method: request.method.id,
          toolNames: request.backend.toolNames ?? [],
          input: request.input,
          capabilities: [...request.capabilities],
          limits: request.limits,
        }) + "\n");
      } catch (error) {
        settle({ ok: false, error: { code: "executor_crashed", message: error instanceof Error ? error.message : String(error), retryable: false } });
      }
    });
  }

  async dispose() {}
}
