import { spawn } from "node:child_process";
import path from "node:path";
import type { ScriptTriggerSource } from "@task-handoff/protocol/triggers";
import { RuntimePathError, instanceWorkspaceRoot, pathWithin, realPathOrSelf, resolveRuntimePath } from "../web/runtime-path-policy.ts";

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
  return instanceWorkspaceRoot();
}

export function normalizeScriptSource(
  source: ScriptTriggerSource,
  workspaceRoot = workspacePath(),
): ScriptTriggerSource {
  const resolved = resolveScriptPath(workspaceRoot, source.path, false);
  const realRoot = realPathOrSelf(path.resolve(workspaceRoot));
  if (!pathWithin(realRoot, resolved)) return { ...source, path: resolved };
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
  const timeoutMs = source.timeoutMs ?? options.timeoutMs ?? (source.runWithInstance ? undefined : DEFAULT_SCRIPT_TIMEOUT_MS);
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

    const clock = timeoutMs === undefined ? undefined : Date.now() + timeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armTimeout = () => {
      if (clock === undefined) return;
      const remaining = clock - Date.now();
      if (remaining > 0) {
        timer = setTimeout(armTimeout, Math.min(2_147_483_647, remaining));
      } else {
        timedOut = true;
        killProcessTree(child);
      }
    };
    armTimeout();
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
      if (cancelled) {
        finish(new ScriptRunError("TRIGGER_SCRIPT_CANCELLED", "Script execution was cancelled.", 409));
        return;
      }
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

function resolveScriptPath(workspaceRoot: string, rawPath: string, mustExist = true) {
  try {
    return resolveRuntimePath(rawPath, { base: path.resolve(workspaceRoot), mustExist });
  } catch (error) {
    if (error instanceof RuntimePathError && error.code === "RUNTIME_PATH_SCOPE_DENIED") {
      throw new ScriptRunError(
        "TRIGGER_SCRIPT_OUTSIDE_SCOPE",
        "Script path is outside the permitted instance file access scope.",
        403,
      );
    }
    if (error instanceof RuntimePathError && error.code === "RUNTIME_PATH_NOT_FOUND") {
      throw new ScriptRunError("TRIGGER_SCRIPT_NOT_FOUND", "Script path does not exist.", 404);
    }
    if (error instanceof RuntimePathError) {
      throw new ScriptRunError("TRIGGER_SCRIPT_PATH_INVALID", error.message, error.statusCode);
    }
    throw error;
  }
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
