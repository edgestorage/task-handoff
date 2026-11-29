import type { MiniAppCapability } from "@task-handoff/mini-app-protocol";
import type { MiniAppAuditEvent, MiniAppAuditSink } from "./audit.ts";

export const MINI_APP_DEBUG_MAX_HOST_CALLS = 100;
export const MINI_APP_DEBUG_MAX_STDERR_LINES = 80;
export const MINI_APP_DEBUG_MAX_STDERR_BYTES = 32 * 1024;
export const MINI_APP_DEBUG_MAX_STDERR_LINE_CHARS = 2_000;

export type MiniAppDebugHostCallTrace = {
  at: string;
  operation: string;
  capability: MiniAppCapability | "app";
  outcome: "allowed" | "denied" | "failed";
};

export type MiniAppDebugStderrTrace = {
  at: string;
  line: string;
};

export type MiniAppDebugBackendTrace = {
  hostCalls: MiniAppDebugHostCallTrace[];
  stderr: MiniAppDebugStderrTrace[];
  hostCallsTruncated: boolean;
  stderrTruncated: boolean;
};

export type MiniAppInvocationDiagnostics = {
  stderr?(line: string): void;
};

/** Per-invocation, memory-only diagnostics. No request or response bodies are retained. */
export class MiniAppDebugTraceCollector implements MiniAppAuditSink, MiniAppInvocationDiagnostics {
  private readonly hostCalls: MiniAppDebugHostCallTrace[] = [];
  private readonly stderrLines: MiniAppDebugStderrTrace[] = [];
  private hostCallsTruncated = false;
  private stderrTruncated = false;
  private stderrBytes = 0;

  record(event: MiniAppAuditEvent) {
    if (this.hostCalls.length >= MINI_APP_DEBUG_MAX_HOST_CALLS) {
      this.hostCallsTruncated = true;
      return;
    }
    this.hostCalls.push({
      at: event.at,
      operation: event.operation,
      capability: event.capability,
      outcome: event.outcome,
    });
  }

  stderr(line: string) {
    const normalized = line.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
    if (!normalized.trim()) return;
    const bounded = normalized.slice(0, MINI_APP_DEBUG_MAX_STDERR_LINE_CHARS);
    const bytes = Buffer.byteLength(bounded, "utf8");
    if (this.stderrLines.length >= MINI_APP_DEBUG_MAX_STDERR_LINES || this.stderrBytes + bytes > MINI_APP_DEBUG_MAX_STDERR_BYTES) {
      this.stderrTruncated = true;
      return;
    }
    const at = new Date().toISOString();
    this.stderrLines.push({ at, line: bounded });
    this.stderrBytes += bytes;
  }

  snapshot(): MiniAppDebugBackendTrace {
    return {
      hostCalls: [...this.hostCalls],
      stderr: [...this.stderrLines],
      hostCallsTruncated: this.hostCallsTruncated,
      stderrTruncated: this.stderrTruncated,
    };
  }
}
