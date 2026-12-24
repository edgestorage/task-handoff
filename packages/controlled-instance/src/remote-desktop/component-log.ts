import { DESKTOP_LOG_DIRECTORY, RotatingLogWriter } from "@task-handoff/app-runtime/log-retention";
import path from "node:path";
import type { Readable } from "node:stream";
import { finished } from "node:stream/promises";

export class DesktopComponentLog {
  private writer?: RotatingLogWriter;
  private pid?: number;
  private stderr?: Readable;

  constructor(root: string | undefined) {
    if (!root) return;
    try {
      this.writer = new RotatingLogWriter(path.join(root, DESKTOP_LOG_DIRECTORY, "remote-desktop.log"));
      this.writer.on("error", () => { this.writer = undefined; });
    } catch {
      this.writer = undefined;
    }
  }

  get enabled() { return !!this.writer; }

  record(event: string, data: Record<string, unknown> = {}) {
    if (!this.writer || this.writer.destroyed) return;
    this.writer.write(`${JSON.stringify({ time: Date.now(), hostPid: process.pid, pid: this.pid, event, data })}\n`);
  }

  attach(pid: number | undefined, stderr: Readable) {
    this.pid = pid;
    if (pid !== undefined) this.record("spawn");
    if (!this.writer) { stderr.resume(); return; }
    this.stderr = stderr;
    let tail = "";
    const emit = (message: string) => {
      if (this.writer && this.writer.writableLength < 1024 * 1024) this.record("stderr", { message: message.trimEnd() });
    };
    stderr.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (tail + chunk).split("\n");
      tail = lines.pop()!;
      for (const line of lines) emit(line);
      while (tail.length >= 16384) {
        emit(tail.slice(0, 16384));
        tail = tail.slice(16384);
      }
    });
    stderr.once("end", () => { if (tail) emit(tail); });
    stderr.on("error", () => this.record("stderr_failed"));
  }

  async finish() {
    if (this.stderr && !this.stderr.destroyed) {
      const stderr = this.stderr;
      const timer = setTimeout(() => stderr.destroy(), 500);
      await finished(stderr, { cleanup: true }).catch(() => {});
      clearTimeout(timer);
    }
    const writer = this.writer;
    if (!writer) return;
    this.writer = undefined;
    writer.end();
    await finished(writer).catch(() => {});
  }
}
