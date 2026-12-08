import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ScriptTriggerSource } from "@task-handoff/protocol/triggers";

export const DEFAULT_SCRIPT_TIMEOUT_MS = 10 * 60_000;
export const DEFAULT_SCRIPT_MAX_OUTPUT_BYTES = 64 * 1024;
export const SCRIPT_SILENT_EXIT_CODE = 2;
const MAX_SUMMARY_CHARS = 1_000;

export type ScriptRunOutcome = {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  output: string;
  truncated: boolean;
};

export type ScriptOutcomeDisposition = "trigger" | "skip" | "failure";

export function scriptOutcomeDisposition(outcome: ScriptRunOutcome): ScriptOutcomeDisposition {
  if (outcome.exitCode === 0) return "trigger";
  if (outcome.exitCode === SCRIPT_SILENT_EXIT_CODE) return "skip";
  return "failure";
}

export class ScriptRunError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function workspacePath() {
  return path.resolve(process.env.TASK_HANDOFF_WORKSPACE || process.env.WORKSPACE || "/workspace");
}

export function normalizeScriptSource(
  source: ScriptTriggerSource,
  workspaceRoot = workspacePath(),
): ScriptTriggerSource {
  const resolved = resolveScriptPath(workspaceRoot, source.path);
  const realRoot = realPathOrSelf(path.resolve(workspaceRoot));
  const relative = path.relative(realRoot, resolved);
  return { ...source, path: relative.split(path.sep).join("/") || "." };
}

export async function runScriptSource(
  source: ScriptTriggerSource,
  options: {
    workspaceRoot?: string;
    signal?: AbortSignal;
    timeoutMs?: number;
    maxOutputBytes?: number;
  } = {},
): Promise<ScriptRunOutcome> {
  const workspace = path.resolve(options.workspaceRoot ?? workspacePath());
  const executable = resolveScriptPath(workspace, source.path);
  const timeoutMs = source.timeoutMs ?? options.timeoutMs ?? DEFAULT_SCRIPT_TIMEOUT_MS;
  const maxOutputBytes = source.maxOutputBytes ?? options.maxOutputBytes ?? DEFAULT_SCRIPT_MAX_OUTPUT_BYTES;
  if (options.signal?.aborted) {
    throw new ScriptRunError("TRIGGER_SCRIPT_CANCELLED", "Script execution was cancelled.", 409);
  }

  return new Promise<ScriptRunOutcome>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let captured = 0;
    let truncated = false;
    let timedOut = false;
    let cancelled = false;
    let finished = false;

    const child = spawn(executable, source.args, {
      cwd: workspace,
      env: process.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });

    const capture = (chunk: Buffer) => {
      if (captured >= maxOutputBytes) {
        truncated = true;
        return;
      }
      const remaining = maxOutputBytes - captured;
      const kept = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
      chunks.push(kept);
      captured += kept.byteLength;
      if (kept.byteLength < chunk.byteLength) truncated = true;
    };
    child.stdout?.on("data", capture);
    child.stderr?.on("data", capture);

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, timeoutMs);
    const onAbort = () => {
      cancelled = true;
      killProcessTree(child);
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    };
    const finish = (error?: ScriptRunError, outcome?: ScriptRunOutcome) => {
      if (finished) return;
      finished = true;
      cleanup();
      if (error) reject(error);
      else resolve(outcome!);
    };

    child.on("error", (error) => {
      finish(
        new ScriptRunError(
          "TRIGGER_SCRIPT_START_FAILED",
          `Script could not be started: ${error.message}`,
          500,
        ),
      );
    });
    child.on("close", (code, signal) => {
      if (timedOut) {
        finish(
          new ScriptRunError(
            "TRIGGER_SCRIPT_TIMEOUT",
            `Script timed out after ${timeoutMs}ms and was terminated.`,
            504,
          ),
        );
        return;
      }
      if (cancelled) {
        finish(new ScriptRunError("TRIGGER_SCRIPT_CANCELLED", "Script execution was cancelled.", 409));
        return;
      }
      finish(undefined, {
        exitCode: code,
        signal,
        output: Buffer.concat(chunks).toString("utf8"),
        truncated,
      });
    });
  });
}

export function scriptOutcomeSummary(outcome: ScriptRunOutcome) {
  const status = outcome.exitCode === null
    ? `Script terminated by signal ${outcome.signal ?? "unknown"}`
    : `Script exited with code ${outcome.exitCode}`;
  const output = outcome.output.trim();
  const outputChars = Array.from(output);
  const tail = outputChars.length > 900 ? outputChars.slice(-900).join("") : output;
  const summary = [status, tail, outcome.truncated ? "[output truncated]" : ""]
    .filter(Boolean)
    .join("\n");
  const summaryChars = Array.from(summary);
  return summaryChars.length > MAX_SUMMARY_CHARS ? summaryChars.slice(-MAX_SUMMARY_CHARS).join("") : summary;
}

function resolveScriptPath(workspaceRoot: string, rawPath: string) {
  const root = path.resolve(workspaceRoot);
  const realRoot = realPathOrSelf(root);
  const candidate = path.resolve(root, rawPath);
  if (!pathWithin(root, candidate)) {
    throw new ScriptRunError(
      "TRIGGER_SCRIPT_OUTSIDE_WORKSPACE",
      "Script path must stay inside the instance workspace.",
      403,
    );
  }
  const realCandidate = realPathOrSelf(candidate);
  if (!pathWithin(realRoot, realCandidate)) {
    throw new ScriptRunError(
      "TRIGGER_SCRIPT_OUTSIDE_WORKSPACE",
      "Script path must stay inside the instance workspace.",
      403,
    );
  }
  return realCandidate;
}

function realPathOrSelf(candidate: string) {
  try {
    return fs.realpathSync(candidate);
  } catch {
    return candidate;
  }
}

function pathWithin(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function killProcessTree(child: ReturnType<typeof spawn>) {
  if (!child.pid) return;
  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", shell: false });
    killer.unref();
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}
