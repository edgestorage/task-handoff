import type {
  ThMiniAppDebugHostCallTrace,
  ThMiniAppDebugInvocationTrace,
  ThMiniAppDebugStderrTrace,
} from "@task-handoff/protocol/th-mini-app-debug";

export const TH_MINI_APP_DEBUG_TRACE_LIMIT = 50;

export type ThMiniAppDebugBackendInvocation = {
  requestId: string;
  method: string;
  startedAt: string;
  status: "running" | "succeeded" | "failed";
  inputBytes: number;
  durationMs?: number;
  resultBytes?: number;
  errorCode?: string;
  errorStack?: string;
  hostCalls: ThMiniAppDebugHostCallTrace[];
  stderr: ThMiniAppDebugStderrTrace[];
  hostCallsTruncated: boolean;
  stderrTruncated: boolean;
};

/** Project the debug CDP start/end envelopes into the bounded backend trace list. */
export function applyThMiniAppDebugTrace(
  entries: readonly ThMiniAppDebugBackendInvocation[],
  trace: ThMiniAppDebugInvocationTrace,
  limit = TH_MINI_APP_DEBUG_TRACE_LIMIT,
) {
  const bounded = Math.max(1, limit);
  const index = entries.findIndex((entry) => entry.requestId === trace.requestId);
  if (trace.phase === "start") {
    const next: ThMiniAppDebugBackendInvocation = {
      requestId: trace.requestId,
      method: trace.method,
      startedAt: trace.at,
      status: "running",
      inputBytes: trace.inputBytes,
      hostCalls: [],
      stderr: [],
      hostCallsTruncated: false,
      stderrTruncated: false,
    };
    if (index < 0) return [next, ...entries].slice(0, bounded);
    return entries.map((entry, entryIndex) => entryIndex === index ? next : entry);
  }
  const next: ThMiniAppDebugBackendInvocation = {
    requestId: trace.requestId,
    method: trace.method,
    startedAt: index < 0 ? trace.at : entries[index]!.startedAt,
    status: trace.ok ? "succeeded" : "failed",
    inputBytes: trace.inputBytes,
    durationMs: trace.durationMs,
    resultBytes: trace.resultBytes,
    ...(trace.errorCode ? { errorCode: trace.errorCode } : {}),
    ...(trace.errorStack ? { errorStack: trace.errorStack } : {}),
    hostCalls: trace.hostCalls,
    stderr: trace.stderr,
    hostCallsTruncated: trace.hostCallsTruncated,
    stderrTruncated: trace.stderrTruncated,
  };
  if (index < 0) return [next, ...entries].slice(0, bounded);
  return entries.map((entry, entryIndex) => entryIndex === index ? next : entry);
}
