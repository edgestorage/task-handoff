import { spawn } from "node:child_process";
import { decodeCommandOutput, isWindowsInterpreter } from "@task-handoff/core/core/command-output";

export type CommandResult = {
  stdout: string;
  stderr: string;
};

export type CommandRunOptions = {
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
};

export type CommandRunner = (command: string, args: string[], options?: CommandRunOptions) => Promise<CommandResult>;

export function defaultCommandRunner(command: string, args: string[], options: CommandRunOptions = {}): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(Object.assign(new Error(`${command} was aborted.`), { code: "RUNTIME_COMMAND_ABORTED" }));
      return;
    }
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      ...(options.env ? { env: options.env } : {}),
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let timedOut = false;
    const timer = options.timeoutMs ? setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs) : undefined;
    let aborted = false;
    const onAbort = () => {
      aborted = true;
      child.kill("SIGKILL");
    };
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    timer?.unref?.();
    child.stdout.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
    child.on("error", (error) => {
      cleanup();
      reject(error);
    });
    child.on("close", (code) => {
      cleanup();
      const windowsText = isWindowsInterpreter(command);
      const result = {
        stdout: decodeCommandOutput(Buffer.concat(stdout), windowsText).trim(),
        stderr: decodeCommandOutput(Buffer.concat(stderr), windowsText).trim(),
      };
      if (timedOut) {
        const error = new Error(`${command} timed out after ${options.timeoutMs}ms`);
        Object.assign(error, { statusCode: 504, code: "RUNTIME_COMMAND_TIMEOUT", details: result });
        reject(error);
        return;
      }
      if (aborted) {
        reject(Object.assign(new Error(`${command} was aborted.`), {
          code: "RUNTIME_COMMAND_ABORTED",
          details: result,
        }));
        return;
      }
      if (code === 0) {
        resolve(result);
        return;
      }
      const error = new Error(result.stderr || `${command} exited with code ${code}`);
      Object.assign(error, { statusCode: 502, code: "RUNTIME_EXECUTOR_FAILED", details: result });
      reject(error);
    });
  });
}
