import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  MINI_APP_SCRIPT_DEFAULT_MAX_OUTPUT_BYTES,
  MINI_APP_SCRIPT_DEFAULT_TIMEOUT_MS,
  type MiniAppScriptRunErrorCode,
} from "@task-handoff/protocol/mini-app-internal";

const MACOS_SANDBOX_PROFILE = "(version 1) (allow default) (deny network*)";
const PROBE_TIMEOUT_MS = 5_000;

const PROBE_SCRIPT = String.raw`
import fs from "node:fs";
import net from "node:net";
import cp from "node:child_process";
import { Worker } from "node:worker_threads";

const result = {
  readDenied: false,
  writeDenied: false,
  childProcessDenied: false,
  workerDenied: false,
  addonDenied: false,
  networkDenied: false,
  networkError: undefined,
};
const denied = (operation) => {
  try {
    operation();
    return false;
  } catch (error) {
    return error?.code === "ERR_ACCESS_DENIED" || error?.code === "EACCES" || error?.code === "EPERM";
  }
};
result.readDenied = denied(() => fs.readFileSync(process.env.MINI_APP_PROBE_OUTSIDE, "utf8"));
result.writeDenied = denied(() => fs.writeFileSync(process.env.MINI_APP_PROBE_OUTSIDE, "changed"));
result.childProcessDenied = denied(() => cp.execFileSync(process.execPath, ["-e", "0"]));
result.workerDenied = denied(() => new Worker("0", { eval: true }));
result.addonDenied = process.permission.has("addons") === false;
let finished = false;
const finish = () => {
  if (finished) return;
  finished = true;
  result.ok = result.readDenied
    && result.writeDenied
    && result.childProcessDenied
    && result.workerDenied
    && result.addonDenied
    && result.networkDenied;
  fs.writeSync(3, JSON.stringify(result));
  process.exit(result.ok ? 0 : 1);
};
const socket = net.connect({ host: "127.0.0.1", port: Number(process.env.MINI_APP_PROBE_PORT) });
socket.on("connect", () => {
  result.networkDenied = false;
  socket.destroy();
  finish();
});
socket.on("error", (error) => {
  result.networkDenied = true;
  result.networkError = error?.code || error?.message;
  finish();
});
socket.setTimeout(1000, () => {
  result.networkDenied = true;
  result.networkError = "timeout";
  socket.destroy();
  finish();
});
`;

const SCRIPT_BOOTSTRAP = String.raw`
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const writeResult = (value) => {
  fs.writeSync(3, JSON.stringify(value));
};
try {
  const payload = JSON.parse(fs.readFileSync(0, "utf8"));
  const module = await import(pathToFileURL(process.argv[1]).href);
  if (typeof module.run !== "function") throw new Error("Instance script must export an async run(input) function.");
  const output = await module.run(payload.input);
  const serialized = JSON.stringify(output);
  if (serialized === undefined) throw new Error("Instance script output is not JSON serializable.");
  writeResult({ ok: true, output: JSON.parse(serialized) });
  process.exit(0);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  writeResult({ ok: false, error: { code: "script_failed", message: message.slice(0, 4000) } });
  process.exit(1);
}
`;

export type MiniAppScriptIsolation = {
  available: boolean;
  kind: "sandbox-exec" | "unshare" | "none";
  command?: string;
  args?: string[];
  reason?: string;
};

export type MiniAppScriptProcessRequest = {
  entryPath: string;
  packageRoot: string;
  input: unknown;
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
};

export type MiniAppScriptProcessResult = {
  status: "succeeded" | "failed" | "timed-out" | "cancelled" | "output-too-large";
  output?: unknown;
  error?: { code: MiniAppScriptRunErrorCode; message: string };
  stdout: string;
  stderr: string;
  outputBytes: number;
  outputTruncated: boolean;
};

export interface MiniAppScriptRunner {
  readonly available: boolean;
  run(request: MiniAppScriptProcessRequest): Promise<MiniAppScriptProcessResult>;
}

type SpawnOutcome = {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  result: string;
  totalBytes: number;
  truncated: boolean;
  timedOut: boolean;
  cancelled: boolean;
  spawnError?: string;
};

function pathExists(candidate: string) {
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isolatedCommandCandidates(): MiniAppScriptIsolation[] {
  if (process.platform === "darwin" && pathExists("/usr/bin/sandbox-exec")) {
    return [{ available: false, kind: "sandbox-exec", command: "/usr/bin/sandbox-exec", args: ["-p", MACOS_SANDBOX_PROFILE] }];
  }
  if (process.platform !== "linux") return [];
  const unshare = ["/usr/bin/unshare", "/bin/unshare"].find(pathExists);
  if (!unshare) return [];
  const candidates: MiniAppScriptIsolation[] = [
    { available: false, kind: "unshare", command: unshare, args: ["-Urn", "--"] },
    { available: false, kind: "unshare", command: unshare, args: ["-n", "--"] },
  ];
  const sudo = ["/usr/bin/sudo", "/bin/sudo"].find(pathExists);
  if (sudo) candidates.push({ available: false, kind: "unshare", command: sudo, args: ["-n", unshare, "-n", "--"] });
  return candidates;
}

function terminateProcess(child: ChildProcessWithoutNullStreams) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
    else child.kill("SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // Process already exited.
    }
  }
}

async function spawnIsolatedNode(input: {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  stdin: string;
  timeoutMs: number;
  maxOutputBytes: number;
  signal?: AbortSignal;
  nodeArgs: string[];
}): Promise<SpawnOutcome> {
  return new Promise((resolve) => {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(input.command, [...input.args, process.execPath, ...input.nodeArgs], {
        cwd: input.cwd,
        env: input.env,
        stdio: ["pipe", "pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
        shell: false,
      });
    } catch (error) {
      resolve({
        code: null,
        signal: null,
        stdout: "",
        stderr: "",
        result: "",
        totalBytes: 0,
        truncated: false,
        timedOut: false,
        cancelled: false,
        spawnError: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    let stdout = "";
    let stderr = "";
    let result = "";
    let totalBytes = 0;
    let truncated = false;
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    const append = (current: string, value: Buffer) => {
      const remaining = Math.max(0, input.maxOutputBytes - totalBytes);
      const accepted = value.subarray(0, remaining);
      totalBytes += value.length;
      if (value.length > remaining) truncated = true;
      return current + accepted.toString("utf8");
    };
    const finish = (code: number | null, signal: NodeJS.Signals | null, spawnError?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      input.signal?.removeEventListener("abort", abort);
      resolve({ code, signal, stdout, stderr, result, totalBytes, truncated, timedOut, cancelled, ...(spawnError ? { spawnError } : {}) });
    };
    const abort = () => {
      cancelled = true;
      terminateProcess(child);
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      terminateProcess(child);
    }, Math.max(1, input.timeoutMs));
    // A candidate isolator can exit before consuming stdin. That closes the
    // pipe asynchronously; the child's exit status is the authoritative probe
    // result, so the write failure must not become an uncaught exception.
    child.stdin.on("error", () => undefined);
    child.on("error", (error) => finish(null, null, error.message));
    child.stdout.on("data", (value: Buffer) => {
      stdout = append(stdout, value);
      if (totalBytes > input.maxOutputBytes) {
        truncated = true;
        terminateProcess(child);
      }
    });
    child.stderr.on("data", (value: Buffer) => {
      stderr = append(stderr, value);
      if (totalBytes > input.maxOutputBytes) {
        truncated = true;
        terminateProcess(child);
      }
    });
    child.stdio[3]?.on("data", (value: Buffer) => {
      result = append(result, value);
      if (totalBytes > input.maxOutputBytes) {
        truncated = true;
        terminateProcess(child);
      }
    });
    child.on("close", (code, signal) => finish(code, signal));
    if (input.signal?.aborted) abort();
    else input.signal?.addEventListener("abort", abort, { once: true });
    try {
      child.stdin.end(input.stdin);
    } catch {
      terminateProcess(child);
    }
  });
}

function parseProbe(result: string): { ok: boolean; reason?: string } {
  try {
    const parsed = JSON.parse(result) as Record<string, unknown>;
    if (parsed.ok === true) return { ok: true };
    const denied = ["readDenied", "writeDenied", "childProcessDenied", "workerDenied", "addonDenied", "networkDenied"]
      .filter((key) => parsed[key] !== true);
    return { ok: false, reason: `The script isolation probe did not deny ${denied.join(", ") || "the probe operation"}.` };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export async function probeMiniAppScriptIsolation(): Promise<MiniAppScriptIsolation> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "task-handoff-mini-app-isolation-")));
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
  const candidates = isolatedCommandCandidates();
  const failures: string[] = [];
  try {
    for (const candidate of candidates) {
      const outcome = await spawnIsolatedNode({
        command: candidate.command!,
        args: candidate.args!,
        cwd: allowed,
        env: {
          TZ: "UTC",
          LANG: "C.UTF-8",
          LC_ALL: "C.UTF-8",
          NODE_NO_WARNINGS: "1",
          MINI_APP_PROBE_OUTSIDE: outside,
          MINI_APP_PROBE_PORT: String(port),
        },
        stdin: "",
        timeoutMs: PROBE_TIMEOUT_MS,
        maxOutputBytes: 64 * 1024,
        nodeArgs: [
          "--permission",
          "--no-warnings",
          `--allow-fs-read=${allowed}`,
          path.join(allowed, "probe.mjs"),
        ],
      });
      const parsed = parseProbe(outcome.result);
      if (!outcome.spawnError && !outcome.timedOut && !outcome.cancelled && outcome.code === 0 && parsed.ok) {
        return { available: true, kind: candidate.kind, command: candidate.command, args: candidate.args };
      }
      failures.push(parsed.reason || outcome.spawnError || outcome.stderr.trim() || `isolation command exited with ${outcome.code ?? outcome.signal}`);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
  }
  return {
    available: false,
    kind: "none",
    reason: candidates.length
      ? failures.join("; ")
      : "No supported local process/network isolation primitive is available.",
  };
}

export class MiniAppScriptExecutor {
  readonly isolation: MiniAppScriptIsolation;

  constructor(isolation: MiniAppScriptIsolation) {
    this.isolation = isolation;
  }

  static async create(): Promise<MiniAppScriptExecutor> {
    return new MiniAppScriptExecutor(await probeMiniAppScriptIsolation());
  }

  get available() {
    return this.isolation.available;
  }

  async run(request: MiniAppScriptProcessRequest): Promise<MiniAppScriptProcessResult> {
    if (!this.available) {
      return {
        status: "failed",
        error: { code: "script_isolation_unavailable", message: this.isolation.reason || "Script execution isolation is unavailable." },
        stdout: "",
        stderr: "",
        outputBytes: 0,
        outputTruncated: false,
      };
    }
    const timeoutMs = request.timeoutMs ?? MINI_APP_SCRIPT_DEFAULT_TIMEOUT_MS;
    const maxOutputBytes = request.maxOutputBytes ?? MINI_APP_SCRIPT_DEFAULT_MAX_OUTPUT_BYTES;
    let packageRoot: string;
    let entryPath: string;
    try {
      packageRoot = fs.realpathSync(request.packageRoot);
      entryPath = fs.realpathSync(request.entryPath);
    } catch (error) {
      return {
        status: "failed",
        error: { code: "script_failed", message: error instanceof Error ? error.message : String(error) },
        stdout: "",
        stderr: "",
        outputBytes: 0,
        outputTruncated: false,
      };
    }
    const relativeEntry = path.relative(packageRoot, entryPath);
    if (relativeEntry.startsWith("..") || path.isAbsolute(relativeEntry)) {
      return {
        status: "failed",
        error: { code: "script_failed", message: "Instance script entry escapes its package root." },
        stdout: "",
        stderr: "",
        outputBytes: 0,
        outputTruncated: false,
      };
    }
    const outcome = await spawnIsolatedNode({
      command: this.isolation.command!,
      args: this.isolation.args!,
      cwd: packageRoot,
      env: {
        TZ: "UTC",
        LANG: "C.UTF-8",
        LC_ALL: "C.UTF-8",
        NODE_NO_WARNINGS: "1",
      },
      stdin: JSON.stringify({ input: request.input }),
      timeoutMs,
      maxOutputBytes,
      ...(request.signal ? { signal: request.signal } : {}),
      nodeArgs: [
        "--permission",
        "--no-warnings",
        `--allow-fs-read=${packageRoot}`,
        "--input-type=module",
        "--eval",
        SCRIPT_BOOTSTRAP,
        entryPath,
      ],
    });
    const base = {
      stdout: outcome.stdout,
      stderr: outcome.stderr,
      outputBytes: outcome.totalBytes,
      outputTruncated: outcome.truncated,
    };
    if (outcome.cancelled) {
      return { ...base, status: "cancelled", error: { code: "script_cancelled", message: "The script run was cancelled." } };
    }
    if (outcome.timedOut) {
      return { ...base, status: "timed-out", error: { code: "script_timeout", message: `The script exceeded ${timeoutMs} ms.` } };
    }
    if (outcome.truncated && outcome.totalBytes > maxOutputBytes) {
      return { ...base, status: "output-too-large", error: { code: "script_output_too_large", message: `The script exceeded ${maxOutputBytes} output bytes.` } };
    }
    if (outcome.spawnError) {
      return { ...base, status: "failed", error: { code: "script_failed", message: outcome.spawnError } };
    }
    let parsed: { ok?: unknown; output?: unknown; error?: { code?: unknown; message?: unknown } };
    try {
      parsed = JSON.parse(outcome.result) as typeof parsed;
    } catch {
      return { ...base, status: "failed", error: { code: "script_failed", message: "The script runner did not return a structured result." } };
    }
    if (parsed.ok === true) return { ...base, status: "succeeded", output: parsed.output };
    const code = parsed.error?.code === "script_failed" ? "script_failed" : "script_failed";
    return {
      ...base,
      status: "failed",
      error: {
        code,
        message: typeof parsed.error?.message === "string" ? parsed.error.message : "The script failed.",
      },
    };
  }
}
