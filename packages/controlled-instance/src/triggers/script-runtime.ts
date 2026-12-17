import type {
  ScriptTriggerRuntime,
  ScriptTriggerRuntimeStatus,
  TriggerScriptRuntimeChangedEvent,
} from "@task-handoff/protocol/triggers";
import type { ScriptOutputStream } from "./script-runner.ts";

const DEFAULT_OUTPUT_PUBLISH_INTERVAL_MS = 200;

type ScriptRuntimeEntry = {
  sessionId: string;
  generation: number;
  revision: number;
  status: ScriptTriggerRuntimeStatus;
  lastStdoutLine?: string;
  lastStderrLine?: string;
};

export type ScriptRuntimePublisher = (event: TriggerScriptRuntimeChangedEvent) => void;

export class ScriptRuntimeTracker {
  private readonly entries = new Map<string, ScriptRuntimeEntry>();
  private readonly dirty = new Set<string>();
  private readonly instanceId: string;
  private readonly outputPublishIntervalMs: number;
  private publisher?: ScriptRuntimePublisher;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(instanceId: string, outputPublishIntervalMs = DEFAULT_OUTPUT_PUBLISH_INTERVAL_MS) {
    this.instanceId = instanceId;
    this.outputPublishIntervalMs = outputPublishIntervalMs;
  }

  setPublisher(publisher: ScriptRuntimePublisher | undefined) {
    this.publisher = publisher;
  }

  begin(sessionTriggerId: string, sessionId: string) {
    const previous = this.entries.get(sessionTriggerId);
    const entry: ScriptRuntimeEntry = {
      sessionId,
      generation: (previous?.generation ?? 0) + 1,
      revision: previous?.revision ?? 0,
      status: "starting",
    };
    this.entries.set(sessionTriggerId, entry);
    this.dirty.delete(sessionTriggerId);
    this.publishNow(sessionTriggerId, entry);
    return entry.generation;
  }

  markRunning(sessionTriggerId: string, generation: number) {
    const entry = this.matching(sessionTriggerId, generation);
    if (!entry || entry.status !== "starting") return;
    entry.status = "running";
    this.dirty.delete(sessionTriggerId);
    this.publishNow(sessionTriggerId, entry);
    this.clearTimerIfIdle();
  }

  recordLine(sessionTriggerId: string, generation: number, stream: ScriptOutputStream, text: string) {
    const entry = this.matching(sessionTriggerId, generation);
    if (!entry || !text || (entry.status !== "starting" && entry.status !== "running")) return;
    if (stream === "stdout") entry.lastStdoutLine = text;
    else entry.lastStderrLine = text;
    this.dirty.add(sessionTriggerId);
    this.scheduleFlush();
  }

  finish(sessionTriggerId: string, generation: number, status: "stopped" | "error") {
    const entry = this.matching(sessionTriggerId, generation);
    if (!entry) return;
    entry.status = status;
    this.dirty.delete(sessionTriggerId);
    this.publishNow(sessionTriggerId, entry);
    this.clearTimerIfIdle();
  }

  retainOnly(sessionTriggerIds: ReadonlySet<string>) {
    for (const id of [...this.entries.keys()]) {
      if (!sessionTriggerIds.has(id)) this.forget(id);
    }
  }

  forget(sessionTriggerId: string) {
    if (!this.entries.delete(sessionTriggerId)) return;
    this.dirty.delete(sessionTriggerId);
    this.clearTimerIfIdle();
  }

  snapshot(sessionTriggerId: string): ScriptTriggerRuntime | undefined {
    const entry = this.entries.get(sessionTriggerId);
    return entry ? publicRuntime(entry) : undefined;
  }

  private matching(sessionTriggerId: string, generation: number) {
    const entry = this.entries.get(sessionTriggerId);
    return entry?.generation === generation ? entry : undefined;
  }

  private scheduleFlush() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      for (const id of [...this.dirty]) {
        this.dirty.delete(id);
        const entry = this.entries.get(id);
        if (entry) this.publishNow(id, entry);
      }
    }, this.outputPublishIntervalMs);
    this.timer.unref?.();
  }

  private publishNow(sessionTriggerId: string, entry: ScriptRuntimeEntry) {
    entry.revision += 1;
    this.publisher?.({
      instanceId: this.instanceId,
      sessionId: entry.sessionId,
      sessionTriggerId,
      scriptRuntime: publicRuntime(entry),
    });
  }

  private clearTimerIfIdle() {
    if (this.dirty.size || !this.timer) return;
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}

function publicRuntime(entry: ScriptRuntimeEntry): ScriptTriggerRuntime {
  const lastOutputLine = entry.status === "error"
    ? entry.lastStderrLine ?? entry.lastStdoutLine
    : entry.lastStdoutLine ?? entry.lastStderrLine;
  return {
    revision: entry.revision,
    status: entry.status,
    ...(lastOutputLine ? { lastOutputLine } : {}),
  };
}
