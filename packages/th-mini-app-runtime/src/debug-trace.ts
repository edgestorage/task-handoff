import type { ThMiniAppCapability } from "@task-handoff/th-mini-app-protocol";
import type { ThMiniAppAuditEvent, ThMiniAppAuditSink } from "./audit.ts";

export const TH_MINI_APP_DEBUG_MAX_HOST_CALLS = 100;
export const TH_MINI_APP_DEBUG_MAX_STDERR_LINES = 80;
export const TH_MINI_APP_DEBUG_MAX_STDERR_BYTES = 32 * 1024;
export const TH_MINI_APP_DEBUG_MAX_STDERR_LINE_CHARS = 2_000;

export type ThMiniAppDebugHostCallTrace = {
  at: string;
  operation: string;
  capability: ThMiniAppCapability | "app";
  outcome: "allowed" | "denied" | "failed";
};

export type ThMiniAppDebugStderrTrace = {
  at: string;
  line: string;
};

export type ThMiniAppDebugBackendTrace = {
  hostCalls: ThMiniAppDebugHostCallTrace[];
  stderr: ThMiniAppDebugStderrTrace[];
  hostCallsTruncated: boolean;
  stderrTruncated: boolean;
};

export type ThMiniAppInvocationDiagnostics = {
  stderr?(line: string): void;
};

/** Per-invocation, memory-only diagnostics. No request or response bodies are retained. */
export class ThMiniAppDebugTraceCollector implements ThMiniAppAuditSink, ThMiniAppInvocationDiagnostics {
  private readonly hostCalls: ThMiniAppDebugHostCallTrace[] = [];
  private readonly stderrLines: ThMiniAppDebugStderrTrace[] = [];
  private hostCallsTruncated = false;
  private stderrTruncated = false;
  private stderrBytes = 0;

  record(event: ThMiniAppAuditEvent) {
    if (this.hostCalls.length >= TH_MINI_APP_DEBUG_MAX_HOST_CALLS) {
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
    const bounded = normalized.slice(0, TH_MINI_APP_DEBUG_MAX_STDERR_LINE_CHARS);
    const bytes = Buffer.byteLength(bounded, "utf8");
    if (this.stderrLines.length >= TH_MINI_APP_DEBUG_MAX_STDERR_LINES || this.stderrBytes + bytes > TH_MINI_APP_DEBUG_MAX_STDERR_BYTES) {
      this.stderrTruncated = true;
      return;
    }
    const at = new Date().toISOString();
    this.stderrLines.push({ at, line: bounded });
    this.stderrBytes += bytes;
  }

  snapshot(): ThMiniAppDebugBackendTrace {
    return {
      hostCalls: [...this.hostCalls],
      stderr: [...this.stderrLines],
      hostCallsTruncated: this.hostCallsTruncated,
      stderrTruncated: this.stderrTruncated,
    };
  }
}
