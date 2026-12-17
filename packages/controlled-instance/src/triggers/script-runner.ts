import { spawn } from "node:child_process";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { ScriptTriggerSource } from "@task-handoff/protocol/triggers";
import { RuntimePathError, instanceWorkspaceRoot, pathWithin, realPathOrSelf, resolveRuntimePath } from "../web/runtime-path-policy.ts";

export const DEFAULT_SCRIPT_TIMEOUT_MS = 10 * 60_000;
export const DEFAULT_SCRIPT_MAX_OUTPUT_BYTES = 64 * 1024;
export const SCRIPT_SILENT_EXIT_CODE = 2;
const MAX_SUMMARY_CHARS = 1_000;
const MAX_STATUS_LINE_CHARS = 500;
const MAX_PENDING_LINE_CHARS = 4_096;

export type ScriptOutputStream = "stdout" | "stderr";

export type ScriptOutputLine = {
  stream: ScriptOutputStream;
  text: string;
};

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
    onSpawn?: () => void;
    onOutputLine?: (line: ScriptOutputLine) => void;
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
    const stdout = options.onOutputLine ? createLineEmitter("stdout", options.onOutputLine) : undefined;
    const stderr = options.onOutputLine ? createLineEmitter("stderr", options.onOutputLine) : undefined;

    const capture = (chunk: Buffer) => {
      if (captured >= maxOutputBytes) {
        truncated = true;
        return undefined;
      }
      const remaining = maxOutputBytes - captured;
      const kept = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
      chunks.push(kept);
      captured += kept.byteLength;
      if (kept.byteLength < chunk.byteLength) truncated = true;
      return kept;
    };
    const captureStdout = (chunk: Buffer) => {
      capture(chunk);
      stdout?.push(chunk);
    };
    const captureStderr = (chunk: Buffer) => {
      capture(chunk);
      stderr?.push(chunk);
    };
    child.stdout?.on("data", captureStdout);
    child.stderr?.on("data", captureStderr);
    child.on("spawn", () => options.onSpawn?.());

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
    const flushLines = () => {
      stdout?.flush();
      stderr?.flush();
    };
    const finish = (error?: ScriptRunError, outcome?: ScriptRunOutcome) => {
      if (finished) return;
      finished = true;
      cleanup();
      flushLines();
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

export function sanitizeScriptOutputLine(value: string) {
  const withoutAnsi = value
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b[@-_]/g, "");
  const cleaned = withoutAnsi
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return undefined;
  return truncateTailUtf16(cleaned, MAX_STATUS_LINE_CHARS);
}

function truncateTailUtf16(value: string, maxUnits: number) {
  if (value.length <= maxUnits) return value;
  let start = value.length - maxUnits;
  const first = value.charCodeAt(start);
  if (first >= 0xdc00 && first <= 0xdfff) start += 1;
  return value.slice(start);
}

function createLineEmitter(
  stream: ScriptOutputStream,
  onLine: (line: ScriptOutputLine) => void,
) {
  const decoder = new StringDecoder("utf8");
  let current = "";
  let skipLeadingLf = false;

  const append = (text: string) => {
    if (!text) return;
    current += text;
    if (current.length > MAX_PENDING_LINE_CHARS) {
      current = truncateTailUtf16(current, MAX_PENDING_LINE_CHARS);
    }
  };
  const emit = () => {
    const text = sanitizeScriptOutputLine(current);
    current = "";
    if (text) onLine({ stream, text });
  };
  const processText = (text: string) => {
    let index = 0;
    if (skipLeadingLf) {
      skipLeadingLf = false;
      if (text.startsWith("\n")) index = 1;
    }
    let segmentStart = index;
    for (; index < text.length; index += 1) {
      const char = text[index];
      if (char === "\n") {
        append(text.slice(segmentStart, index));
        emit();
        segmentStart = index + 1;
      } else if (char === "\r") {
        append(text.slice(segmentStart, index));
        emit();
        if (index + 1 < text.length) {
          if (text[index + 1] === "\n") index += 1;
        } else {
          skipLeadingLf = true;
        }
        segmentStart = index + 1;
      }
    }
    if (segmentStart < text.length) append(text.slice(segmentStart));
  };

  return {
    push(chunk: Buffer) {
      const text = decoder.write(chunk);
      if (text) processText(text);
    },
    flush() {
      const tail = decoder.end();
      if (tail) processText(tail);
      if (current) emit();
    },
  };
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
