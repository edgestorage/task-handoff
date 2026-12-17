import path from "node:path";
import { watch, type FSWatcher } from "chokidar";
import picomatch from "picomatch";
import { SchedulerExecutionRuntime, nextSchedulerTime, type SchedulerPolicy, type SchedulerSkipReason } from "@task-handoff/core/core/scheduler-runtime";
import type { AiSessionsSnapshot, AiSessionSummary, AiSessionTimelineItem } from "@task-handoff/protocol/ai-sessions";
import type { SessionTrigger, SessionTriggerRun, TriggerConfig, TriggerDeployment, TriggerPolicy, TriggerRun, TriggerSourceEvent } from "@task-handoff/protocol/triggers";
import type { TaskHandoffStoragePaths } from "@task-handoff/core/storage/paths";
import type { SessionTriggerExecutor, TriggerExecutor } from "./executor.ts";
import type { TriggerStore } from "./store.ts";
import type { SessionTriggerStore } from "./session-trigger-store.ts";
import { runChangedEvent, sessionChangedEvent } from "./trigger-events.ts";
import {
  observesAiSessionMessage,
  observesAiSessionStatus,
  sessionCanReadSource,
} from "./source-authorization.ts";

type WatchState = {
  watcher: FSWatcher;
  debounce?: ReturnType<typeof setTimeout>;
  changed: Set<string>;
};

function triggerSchedulerPolicy(policy: TriggerPolicy): SchedulerPolicy {
  return { ...policy, whenBusy: policy.whenBusy === "queue" ? "queue" : "skip" };
}

export class TriggerManager {
  private readonly watches = new Map<string, WatchState>();
  private readonly scheduler: SchedulerExecutionRuntime<TriggerExecutionEvent>;
  private readonly store: TriggerStore;
  private readonly executor: TriggerExecutor;
  private readonly paths: TaskHandoffStoragePaths;
  private readonly publish?: (type: string, payload: unknown) => void;
  private previousAiSessions = new Map<string, AiSessionSummary>();

  constructor(
    store: TriggerStore,
    executor: TriggerExecutor,
    paths: TaskHandoffStoragePaths,
    publish?: (type: string, payload: unknown) => void,
  ) {
    this.store = store;
    this.executor = executor;
    this.paths = paths;
    this.publish = publish;
    this.scheduler = new SchedulerExecutionRuntime({
      execute: (event) => this.executeNow(event),
      skipped: (event, reason) => this.skip(event, reason),
    });
  }

  start() {
    this.stop();
    this.scheduler.start();
    const index = this.store.list();
    for (const deployment of index.deployments.filter((entry) => entry.enabled)) {
      const config = index.configs.find((entry) => entry.configHash === deployment.configHash);
      if (!config) {
        continue;
      }
      if (config.source.type === "schedule") {
        this.startSchedule(config, deployment);
      }
      if (config.source.type === "file-change") {
        this.startFileWatch(config, deployment);
      }
    }
  }

  restart() {
    this.start();
  }

  stop() {
    this.scheduler.stop();
    for (const state of this.watches.values()) {
      void state.watcher.close();
      if (state.debounce) {
        clearTimeout(state.debounce);
      }
    }
    this.watches.clear();
  }

  handleAiSessions(snapshot: AiSessionsSnapshot) {
    const next = new Map(snapshot.sessions.map((session) => [session.id, session]));
    const pruned = this.store.pruneMissingAiSessionDeployments(new Set(next.keys()));
    if (pruned.length) {
      this.restart();
      this.publish?.("trigger.deployment.pruned", { deployments: pruned });
      this.publish?.("trigger.updated", this.store.list());
    }
    const index = this.store.list();
    for (const deployment of index.deployments.filter((entry) => entry.enabled)) {
      const config = index.configs.find((entry) => entry.configHash === deployment.configHash);
      if (!config || config.source.type !== "ai-session") {
        continue;
      }
      for (const session of snapshot.sessions) {
        const previous = this.previousAiSessions.get(session.id);
        if (!previous || !this.aiSessionMatches(config, session)) {
          continue;
        }
        const statusChanged = previous.status !== session.status;
        const phaseChanged = previous.phase !== session.phase;
        if (!statusChanged && !phaseChanged) {
          continue;
        }
        const summary = `AI session ${session.id}: ${previous.status}/${previous.phase} -> ${session.status}/${session.phase}`;
        void this.execute(config, deployment, "ai-session", summary);
      }
    }
    this.previousAiSessions = next;
  }

  private startSchedule(config: TriggerConfig, deployment: TriggerDeployment) {
    if (config.source.type !== "schedule") {
      return;
    }
    const source = config.source;
    const key = deploymentKey(deployment);
    if ("intervalMs" in source) {
      this.scheduler.setTimer(key, setInterval(() => {
        void this.execute(config, deployment, "schedule", `Interval ${source.intervalMs}ms`);
      }, source.intervalMs));
      return;
    }
    const scheduleNext = () => {
      const next = nextScheduleTime(source);
      const delay = Math.max(1_000, next.getTime() - Date.now());
      const timer = setTimeout(() => {
        void this.execute(config, deployment, "schedule", scheduleSummary(source));
        scheduleNext();
      }, delay);
      this.scheduler.setTimer(key, timer);
    };
    scheduleNext();
  }

  private startFileWatch(config: TriggerConfig, deployment: TriggerDeployment) {
    if (config.source.type !== "file-change") {
      return;
    }
    const source = config.source;
    const key = deploymentKey(deployment);
    const workspace = workspacePath();
    const roots = resolveWatchRoots(workspace, source.roots);
    if (!roots.length) return;
    const matches = fileTriggerMatcher(source.globs, source.ignore || []);
    const watcher = watch(roots, {
      atomic: true,
      awaitWriteFinish: { stabilityThreshold: Math.min(source.debounceMs, 500), pollInterval: 50 },
      followSymlinks: false,
      ignoreInitial: true,
      ignored: (file, stats) => {
        if (!pathWithin(workspace, path.resolve(file))) return true;
        const relative = relativeWorkspacePath(workspace, file);
        return Boolean(relative && defaultIgnored(stats?.isDirectory() ? `${relative}/` : relative));
      },
    });
    const state: WatchState = { watcher, changed: new Set() };
    watcher.on("all", (event, file) => {
      if (event !== "add" && event !== "change" && event !== "unlink") return;
      const relative = relativeWorkspacePath(workspace, file);
      if (!relative || !matches(relative)) return;
      state.changed.add(relative);
      if (state.debounce) clearTimeout(state.debounce);
      state.debounce = setTimeout(() => {
        const files = [...state.changed].sort();
        state.changed.clear();
        void this.execute(config, deployment, "file-change", `Changed files:\n${files.join("\n")}`);
      }, source.debounceMs);
    });
    watcher.on("error", (error) => {
      this.publish?.("trigger.watch.failed", { configHash: config.configHash, deploymentId: deployment.deploymentId, error: error instanceof Error ? error.message : String(error) });
    });
    this.watches.set(key, state);
  }

  private aiSessionMatches(config: TriggerConfig, session: AiSessionSummary) {
    if (config.source.type !== "ai-session") {
      return false;
    }
    if (config.source.agent && session.agent !== config.source.agent) {
      return false;
    }
    if (config.source.statuses?.length && !config.source.statuses.includes(session.status)) {
      return false;
    }
    if (config.source.phases?.length && !config.source.phases.includes(session.phase)) {
      return false;
    }
    return true;
  }

  private async execute(config: TriggerConfig, deployment: TriggerDeployment, eventType: TriggerRun["eventType"], eventSummary?: string) {
    this.scheduler.submit(deploymentKey(deployment), { config, deployment, eventType, eventSummary }, triggerSchedulerPolicy(config.policy));
  }

  private async executeNow({ config, deployment, eventType, eventSummary }: TriggerExecutionEvent) {
    this.publish?.("trigger.run.started", { configHash: config.configHash, deploymentId: deployment.deploymentId, eventType });
    try {
      const result = await this.executor.execute({ config, deployment, eventType, eventSummary });
      this.publish?.("trigger.run.completed", result);
      this.publish?.("trigger.updated", this.store.list());
    } catch (error) {
      this.publish?.("trigger.run.failed", { configHash: config.configHash, error: error instanceof Error ? error.message : String(error) });
      this.publish?.("trigger.updated", this.store.list());
    }
  }

  private skip({ config, deployment, eventType }: TriggerExecutionEvent, reason: SchedulerSkipReason) {
    const messages: Record<SchedulerSkipReason, string> = {
      cooldown: "Skipped by cooldown policy.",
      busy: "Skipped because trigger reached its concurrency limit.",
      "queue-full": "Skipped because the trigger queue is full.",
      "scheduler-stopped": "Skipped because the trigger scheduler stopped.",
      "job-disabled": "Skipped because the trigger was disabled.",
    };
    this.store.skipRun(config, deployment, eventType, messages[reason]);
    this.publish?.("trigger.run.skipped", { configHash: config.configHash, deploymentId: deployment.deploymentId, reason });
  }
}

type SessionWatchState = {
  watcher: FSWatcher;
  debounce?: ReturnType<typeof setTimeout>;
  changed: Set<string>;
};

type SessionTriggerExecutionEvent = {
  trigger: SessionTrigger;
  eventType: SessionTriggerRun["eventType"];
  eventSummary?: string;
  sourceEventId?: string;
  sourceCursor?: string;
};

export class SessionTriggerManager {
  private readonly watches = new Map<string, SessionWatchState>();
  private readonly scheduler: SchedulerExecutionRuntime<SessionTriggerExecutionEvent>;
  private readonly store: SessionTriggerStore;
  private readonly executor: SessionTriggerExecutor;
  private readonly paths: TaskHandoffStoragePaths;
  private readonly publish?: (type: string, payload: unknown) => void;
  private readonly instanceId: string;
  private previousAiSessions = new Map<string, AiSessionSummary>();
  private recovered = false;
  private recoveringSchedule = new Set<string>();
  private readonly scriptStarts = new Set<string>();

  constructor(
    store: SessionTriggerStore,
    executor: SessionTriggerExecutor,
    paths: TaskHandoffStoragePaths,
    publish?: (type: string, payload: unknown) => void,
    instanceId = process.env.TASK_HANDOFF_INSTANCE_ID || "local",
  ) {
    this.store = store;
    this.executor = executor;
    this.paths = paths;
    this.publish = publish;
    this.instanceId = instanceId;
    this.scheduler = new SchedulerExecutionRuntime({
      execute: (event) => this.executeNow(event),
      skipped: (event, reason) => this.skip(event, reason),
    });
    this.executor.setScriptRuntimePublisher?.((event) => {
      this.publish?.("trigger.script-runtime.changed", event);
    });
  }

  start() {
    this.stop();
    this.scheduler.start();
    if (!this.recovered) {
      this.recovered = true;
      this.store.recoverInterruptedRuns();
      void this.reconcileUnknownDeliveries().catch(() => undefined);
    }
    this.reconcile();
    const allTriggers = this.store.list().sessionTriggers;
    this.syncScriptRuntimes(allTriggers);
    const runnable = allTriggers.filter(isRunnable);
    for (const trigger of runnable) {
      if (trigger.source.type === "schedule") this.startSchedule(trigger);
      if (trigger.source.type === "file-change") this.startFileWatch(trigger);
      if (trigger.source.type === "script") this.startScript(trigger);
    }
  }

  restart() {
    this.start();
  }

  async reconcileUnknownDeliveries() {
    const reconciled = await this.executor.reconcileUnknownDeliveries();
    for (const entry of reconciled) {
      this.publishRun(entry.trigger, entry.run);
    }
    return reconciled;
  }

  stop() {
    this.scheduler.stop();
    for (const state of this.watches.values()) {
      void state.watcher.close();
      if (state.debounce) clearTimeout(state.debounce);
    }
    this.watches.clear();
  }

  handleAiSessions(snapshot: AiSessionsSnapshot, removedSessionIds: readonly string[] = []) {
    const next = new Map(snapshot.sessions.map((session) => [session.id, session]));
    for (const sessionId of removedSessionIds) {
      const removedTriggers = this.store.listSessionTriggers(sessionId);
      for (const interrupted of this.store.interruptSessionRuns(sessionId)) {
        this.publishRun(interrupted.trigger, interrupted.run);
        this.publishSession(interrupted.trigger, "updated");
      }
      const removedIds = this.store.sessionRemoved(sessionId);
      for (const trigger of removedTriggers.filter((entry) => removedIds.includes(entry.sessionTriggerId))) {
        this.publishSession(trigger, "removed");
      }
    }
    this.reconcile();
    this.pauseUnauthorizedSources(next, new Set(removedSessionIds));
    this.syncScriptRuntimes(this.store.list().sessionTriggers);

    for (const trigger of this.store.list().sessionTriggers.filter((entry) => isRunnable(entry) && entry.source.type === "ai-session" && observesAiSessionStatus(entry.source))) {
      if (trigger.source.type !== "ai-session") continue;
      for (const sourceSession of this.sourceSessions(trigger, snapshot)) {
        const previous = this.previousAiSessions.get(sourceSession.id);
        if (!previous || !this.aiSessionMatches(trigger.source, sourceSession)) continue;
        const statusChanged = previous.status !== sourceSession.status;
        const phaseChanged = previous.phase !== sourceSession.phase;
        if (!statusChanged && !phaseChanged) continue;
        const summary = `AI session ${sourceSession.id}: ${previous.status}/${previous.phase} -> ${sourceSession.status}/${sourceSession.phase}`;
        this.execute(
          trigger,
          "ai-session",
          summary,
          `${sourceSession.id}:${sourceSession.status}:${sourceSession.phase}:${snapshot.updatedAt}`,
          snapshot.updatedAt,
        );
      }
    }
    this.previousAiSessions = next;
  }

  handleAiSessionTimelineItem(input: {
    sessionId: string;
    item: AiSessionTimelineItem;
    generatedAt: string;
  }) {
    if (input.item.type !== "ai-message") return;
    const source = this.previousAiSessions.get(input.sessionId);
    if (!source) return;
    const eventTime = Date.parse(input.generatedAt);
    if (!Number.isFinite(eventTime)) return;

    for (const trigger of this.store.list().sessionTriggers.filter(isRunnable)) {
      if (trigger.source.type !== "ai-session" || !observesAiSessionMessage(trigger.source)) continue;
      if (!trigger.sourceRef || trigger.sourceRef.instanceId !== this.instanceId || trigger.sourceRef.sessionId !== input.sessionId) continue;
      if (trigger.source.agent && trigger.source.agent !== source.agent) continue;
      const target = this.previousAiSessions.get(trigger.target.aiSessionId);
      if (!target) continue;
      if (!sessionCanReadSource(target, source)) {
        this.pauseSource(trigger, "TRIGGER_SOURCE_AUTHORIZATION_REVOKED");
        continue;
      }
      if (eventTime < Date.parse(trigger.createdAt)) continue;
      const summary = `AI session ${source.id} completed reply ${input.item.id} in turn ${input.item.turnId}`;
      this.execute(
        trigger,
        "ai-session",
        summary,
        `${source.id}:${input.item.turnId}:${input.item.id}`,
        `${input.item.turnId}:${input.item.id}`,
      );
    }
  }

  handleCrossInstanceSourceEvent(input: TriggerSourceEvent) {
    if (input.sourceRef.instanceId === this.instanceId) return;
    const matching = this.store.list().sessionTriggers.filter((trigger) => (
      isRunnable(trigger)
      && trigger.source.type === "ai-session"
      && trigger.sourceRef?.instanceId === input.sourceRef.instanceId
      && trigger.sourceRef.sessionId === input.sourceRef.sessionId
    ));
    if (!matching.length) return;

    if (input.eventKind === "unavailable") {
      for (const trigger of matching) this.pauseSource(trigger, input.reason || "TRIGGER_SOURCE_UNAVAILABLE");
      return;
    }

    const eventTime = Date.parse(input.generatedAt);
    if (!Number.isFinite(eventTime)) return;
    for (const trigger of matching) {
      if (trigger.source.type !== "ai-session") continue;
      const target = this.previousAiSessions.get(trigger.target.aiSessionId);
      if (!target) continue;
      if (!target.storyId || target.storyId !== input.sourceStoryId) {
        this.pauseSource(trigger, "TRIGGER_SOURCE_AUTHORIZATION_REVOKED");
        continue;
      }
      if (eventTime < Date.parse(trigger.createdAt)) continue;
      if (input.eventKind === "status") {
        if (!observesAiSessionStatus(trigger.source)) continue;
        if (!input.previousStatus || !input.previousPhase || !input.status || !input.phase) continue;
        if (input.previousStatus === input.status && input.previousPhase === input.phase) continue;
        if (trigger.source.agent && trigger.source.agent !== input.sourceAgent) continue;
        if (trigger.source.statuses?.length && !trigger.source.statuses.includes(input.status)) continue;
        if (trigger.source.phases?.length && !trigger.source.phases.includes(input.phase)) continue;
        const summary = `AI session ${input.sourceRef.instanceId}/${input.sourceRef.sessionId}: ${input.previousStatus}/${input.previousPhase} -> ${input.status}/${input.phase}`;
        this.execute(trigger, "ai-session", summary, input.eventId, input.cursor);
        continue;
      }
      if (!observesAiSessionMessage(trigger.source) || !input.turnId || !input.itemId) continue;
      if (trigger.source.agent && trigger.source.agent !== input.sourceAgent) continue;
      const summary = `AI session ${input.sourceRef.instanceId}/${input.sourceRef.sessionId} completed reply ${input.itemId} in turn ${input.turnId}`;
      this.execute(trigger, "ai-session", summary, input.eventId, input.cursor);
    }
  }

  private reconcile() {
    const changedBefore = new Set(this.store.list().sessionTriggers.map((trigger) => trigger.sessionTriggerId));
    const changedIds = this.store.reconcile();
    for (const id of changedIds) {
      const trigger = this.store.getSessionTrigger(id);
      if (trigger && changedBefore.has(id)) this.publishSession(trigger, "updated");
    }
    const terminalTemporary = this.store.list().sessionTriggers.filter((trigger) => trigger.lifecycle === "temporary"
      && ["exhausted", "expired", "cancelled", "error"].includes(trigger.state)
      && trigger.activeRunIds.length === 0);
    if (terminalTemporary.length) {
      const removed = this.store.cleanupTemporary();
      for (const trigger of terminalTemporary.filter((entry) => removed.includes(entry.sessionTriggerId))) {
        this.publishSession(trigger, "removed");
      }
    }
    this.syncScriptRuntimes(this.store.list().sessionTriggers);
  }

  private syncScriptRuntimes(triggers: readonly SessionTrigger[]) {
    this.executor.retainScriptRuntimes?.(new Set(triggers.map((trigger) => trigger.sessionTriggerId)));
    const activeScripts = new Set(triggers
      .filter((trigger) => isRunnable(trigger) && trigger.source.type === "script")
      .map((trigger) => trigger.sessionTriggerId));
    this.executor.cancelInactiveScripts?.(activeScripts);
    for (const id of this.scriptStarts) if (!activeScripts.has(id)) this.scriptStarts.delete(id);
  }

  private startSchedule(trigger: SessionTrigger) {
    if (trigger.source.type !== "schedule") return;
    const due = trigger.nextRunAt && Date.parse(trigger.nextRunAt) <= Date.now();
    if (due && !this.recoveringSchedule.has(trigger.sessionTriggerId)) {
      this.recoveringSchedule.add(trigger.sessionTriggerId);
      const decision = this.execute(trigger, "schedule", scheduleSummary(trigger.source), trigger.nextRunAt, trigger.nextRunAt);
      this.recoveringSchedule.delete(trigger.sessionTriggerId);
      if (decision === "skipped") this.retryOneShotSchedule(trigger.sessionTriggerId);
      if (!isOneShotSchedule(trigger.source) || decision === "skipped") this.scheduleNext(trigger.sessionTriggerId);
      return;
    }
    this.scheduleNext(trigger.sessionTriggerId);
  }

  private startScript(trigger: SessionTrigger) {
    if (trigger.source.type !== "script") return;
    if ((!trigger.source.runWithInstance && trigger.runsAccepted > 0) || trigger.activeRunIds.length) return;
    if (this.scriptStarts.has(trigger.sessionTriggerId)) return;
    this.scriptStarts.add(trigger.sessionTriggerId);
    const decision = this.execute(trigger, "script", `Script execution for ${trigger.name}`);
    if (decision === "skipped") this.scriptStarts.delete(trigger.sessionTriggerId);
  }

  private scheduleNext(sessionTriggerId: string) {
    const trigger = this.store.getSessionTrigger(sessionTriggerId);
    if (!trigger || !isRunnable(trigger) || trigger.source.type !== "schedule") return;
    if (isOneShotSchedule(trigger.source) && trigger.runsAccepted > 0) return;
    const next = nextSessionScheduleTime(trigger.source, new Date(), trigger.scheduleAnchorAt ? new Date(trigger.scheduleAnchorAt) : new Date(trigger.createdAt));
    const nextIso = next.toISOString();
    if (trigger.nextRunAt !== nextIso) {
      const updated = this.store.updateSessionTrigger(sessionTriggerId, { nextRunAt: nextIso });
      if (updated) this.publishSession(updated, "updated");
    }
    const oneShot = isOneShotSchedule(trigger.source);
    const wait = next.getTime() - Date.now();
    const delay = oneShot && wait <= 0 ? 5_000 : Math.max(1_000, wait);
    const timer = setTimeout(() => {
      const current = this.store.getSessionTrigger(sessionTriggerId);
      if (!current || !isRunnable(current) || current.source.type !== "schedule") return;
      const decision = this.execute(current, "schedule", scheduleSummary(current.source), nextIso, nextIso);
      if (oneShot) {
        if (decision === "skipped") this.scheduleNext(sessionTriggerId);
      } else {
        this.scheduleNext(sessionTriggerId);
      }
    }, delay);
    this.scheduler.setTimer(sessionTriggerId, timer);
  }

  private retryOneShotSchedule(sessionTriggerId: string) {
    const trigger = this.store.getSessionTrigger(sessionTriggerId);
    if (!trigger || !isRunnable(trigger) || !isOneShotSchedule(trigger.source)) return;
    const timer = setTimeout(() => this.scheduleNext(sessionTriggerId), 5_000);
    this.scheduler.setTimer(sessionTriggerId, timer);
  }

  private startFileWatch(trigger: SessionTrigger) {
    if (trigger.source.type !== "file-change") return;
    const source = trigger.source;
    const workspace = workspacePath();
    const roots = resolveWatchRoots(workspace, source.roots);
    if (!roots.length) return;
    const matches = fileTriggerMatcher(source.globs, source.ignore || []);
    const watcher = watch(roots, {
      atomic: true,
      awaitWriteFinish: { stabilityThreshold: Math.min(source.debounceMs, 500), pollInterval: 50 },
      followSymlinks: false,
      ignoreInitial: true,
      ignored: (file, stats) => {
        if (!pathWithin(workspace, path.resolve(file))) return true;
        const relative = relativeWorkspacePath(workspace, file);
        return Boolean(relative && defaultIgnored(stats?.isDirectory() ? `${relative}/` : relative));
      },
    });
    const state: SessionWatchState = { watcher, changed: new Set() };
    watcher.on("all", (event, file) => {
      if (event !== "add" && event !== "change" && event !== "unlink") return;
      const relative = relativeWorkspacePath(workspace, file);
      if (!relative || !matches(relative)) return;
      state.changed.add(relative);
      if (state.debounce) clearTimeout(state.debounce);
      state.debounce = setTimeout(() => {
        const files = [...state.changed].sort();
        state.changed.clear();
        const current = this.store.getSessionTrigger(trigger.sessionTriggerId);
        if (!current || !isRunnable(current)) return;
        this.execute(current, "file-change", `Changed files:\n${files.join("\n")}`);
      }, source.debounceMs);
    });
    watcher.on("error", (error) => {
      this.publish?.("trigger.watch.failed", {
        instanceId: this.instanceId,
        sessionTriggerId: trigger.sessionTriggerId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
    this.watches.set(trigger.sessionTriggerId, state);
  }

  private sourceSessions(trigger: SessionTrigger, snapshot: AiSessionsSnapshot) {
    if (trigger.source.type !== "ai-session" || !trigger.sourceRef) return snapshot.sessions;
    if (trigger.sourceRef.instanceId !== this.instanceId) return [];
    const source = snapshot.sessions.find((session) => session.id === trigger.sourceRef!.sessionId);
    return source ? [source] : [];
  }

  private pauseUnauthorizedSources(sessions: Map<string, AiSessionSummary>, removedSessionIds: Set<string>) {
    for (const trigger of this.store.list().sessionTriggers.filter((entry) => isRunnable(entry) && entry.source.type === "ai-session" && entry.sourceRef)) {
      const sourceRef = trigger.sourceRef!;
      if (sourceRef.instanceId !== this.instanceId) continue;
      if (removedSessionIds.has(sourceRef.sessionId)) {
        this.pauseSource(trigger, "TRIGGER_SOURCE_SESSION_REMOVED");
        continue;
      }
      const target = sessions.get(trigger.target.aiSessionId);
      const source = sessions.get(sourceRef.sessionId);
      if (target && source && !sessionCanReadSource(target, source)) {
        this.pauseSource(trigger, "TRIGGER_SOURCE_AUTHORIZATION_REVOKED");
      }
    }
  }

  private pauseSource(trigger: SessionTrigger, reason: string) {
    const updated = this.store.updateSessionTrigger(trigger.sessionTriggerId, { state: "paused" });
    if (!updated) return;
    this.syncScriptRuntimes(this.store.list().sessionTriggers);
    this.publishSession(updated, "updated");
    this.publish?.( "trigger.source.unavailable", {
      instanceId: this.instanceId,
      sessionId: updated.target.aiSessionId,
      sessionTriggerId: updated.sessionTriggerId,
      reason,
    });
  }

  private aiSessionMatches(source: Extract<SessionTrigger["source"], { type: "ai-session" }>, session: AiSessionSummary) {
    if (source.agent && session.agent !== source.agent) return false;
    if (source.statuses?.length && !source.statuses.includes(session.status)) return false;
    if (source.phases?.length && !source.phases.includes(session.phase)) return false;
    return true;
  }

  private execute(
    trigger: SessionTrigger,
    eventType: SessionTriggerRun["eventType"],
    eventSummary?: string,
    sourceEventId?: string,
    sourceCursor?: string,
  ) {
    return this.scheduler.submit(trigger.sessionTriggerId, { trigger, eventType, eventSummary, sourceEventId, sourceCursor }, triggerSchedulerPolicy(trigger.policy));
  }

  private async executeNow(input: SessionTriggerExecutionEvent) {
    const trigger = this.store.getSessionTrigger(input.trigger.sessionTriggerId);
    if (!trigger || !isRunnable(trigger)) return;
    try {
      const result = await this.executor.execute({ ...input, trigger });
      this.publishRun(trigger, result.run);
      if (result.trigger) this.publishSession(result.trigger, "updated");
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
      if (code === "TRIGGER_SOURCE_EVENT_DUPLICATE") return;
      if (code === "TRIGGER_SCRIPT_CANCELLED" && input.trigger.source.type === "script" && input.trigger.source.runWithInstance) {
        this.scriptStarts.delete(input.trigger.sessionTriggerId);
        return;
      }
      if (["TRIGGER_SESSION_TRIGGER_EXHAUSTED", "TRIGGER_SESSION_TRIGGER_EXPIRED", "TRIGGER_SESSION_TRIGGER_INACTIVE"].includes(code)) {
        this.recordSkip(trigger, input.eventType, reasonForStoreError(code), input);
        return;
      }
      const run = error && typeof error === "object" && "run" in error ? error.run as SessionTriggerRun : undefined;
      if (run) this.publishRun(trigger, run);
      const current = this.store.getSessionTrigger(trigger.sessionTriggerId);
      if (current) this.publishSession(current, "updated");
      this.publish?.("trigger.run.failed", {
        instanceId: this.instanceId,
        sessionId: trigger.target.aiSessionId,
        sessionTriggerId: trigger.sessionTriggerId,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (input.trigger.source.type === "script" && !input.trigger.source.runWithInstance) this.scriptStarts.delete(input.trigger.sessionTriggerId);
      this.reconcile();
    }
  }

  private skip(event: SessionTriggerExecutionEvent, reason: SchedulerSkipReason) {
    this.recordSkip(event.trigger, event.eventType, reason, event);
  }

  private recordSkip(trigger: SessionTrigger, eventType: SessionTriggerRun["eventType"], reason: string, event: Partial<SessionTriggerExecutionEvent>) {
    try {
      const result = this.store.skipRun({
        sessionTriggerId: trigger.sessionTriggerId,
        eventType,
        eventSummary: event.eventSummary,
        sourceEventId: event.sourceEventId,
        sourceCursor: event.sourceCursor,
        reason,
      });
      this.publishRun(result.trigger, result.run);
      this.publishSession(result.trigger, "updated");
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
      if (code !== "TRIGGER_SESSION_TRIGGER_NOT_FOUND" && code !== "TRIGGER_SOURCE_EVENT_DUPLICATE") throw error;
    }
  }

  private publishSession(trigger: SessionTrigger, change: "created" | "updated" | "removed") {
    this.publish?.("trigger.session.changed", sessionChangedEvent(
      trigger,
      this.store.revision(),
      change,
      this.instanceId,
      this.store.hasActiveSessionTriggers(trigger.target.aiSessionId),
    ));
  }

  private publishRun(trigger: SessionTrigger, run: SessionTriggerRun) {
    this.publish?.("trigger.run.changed", runChangedEvent(trigger, run, this.store.revision()));
  }

}

type TriggerExecutionEvent = {
  config: TriggerConfig;
  deployment: TriggerDeployment;
  eventType: TriggerRun["eventType"];
  eventSummary?: string;
};

function deploymentKey(deployment: Pick<TriggerDeployment, "configHash" | "deploymentId">) {
  return deployment.deploymentId || deployment.configHash;
}

export function nextScheduleTime(source: Extract<TriggerConfig["source"], { type: "schedule" }>, now = new Date()) {
  if ("intervalMs" in source) return nextSchedulerTime({ type: "interval", intervalMs: source.intervalMs }, now, now);
  if (source.scheduleKind === "daily") return nextSchedulerTime({ type: "daily", timeOfDay: source.timeOfDay, timezone: source.timezone }, now);
  return nextSchedulerTime({ type: "weekly", weekdays: source.weekdays, timeOfDay: source.timeOfDay, timezone: source.timezone }, now);
}

function scheduleSummary(source: Extract<SessionTrigger["source"], { type: "schedule" }>) {
  if (source.scheduleKind === "once") {
    return `Once at ${source.at}`;
  }
  if ("intervalMs" in source) {
    return `Interval ${source.intervalMs}ms`;
  }
  if (source.scheduleKind === "daily") {
    return `Daily at ${source.timeOfDay} ${source.timezone}`;
  }
  return `Weekly on ${source.weekdays.join(",")} at ${source.timeOfDay} ${source.timezone}`;
}

function workspacePath() {
  return path.resolve(process.env.TASK_HANDOFF_WORKSPACE || process.env.WORKSPACE || "/workspace");
}

function defaultIgnored(relative: string) {
  return /(^|\/)(\.git|node_modules|dist|build)\//.test(relative) || /\.(log|tmp|swp)$/.test(relative);
}

export function fileTriggerMatcher(globs: string[], ignored: string[] = []) {
  const included = picomatch(globs, { dot: true });
  const excluded = ignored.length ? picomatch(ignored, { dot: true }) : () => false;
  return (relative: string) => !defaultIgnored(relative) && !excluded(relative) && included(relative);
}

function pathWithin(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function resolveWatchRoots(workspace: string, roots: string[]) {
  return roots.map((root) => path.resolve(workspace, root)).filter((root) => pathWithin(workspace, root));
}

function relativeWorkspacePath(workspace: string, file: string) {
  const resolved = path.resolve(file);
  if (!pathWithin(workspace, resolved)) return "";
  return path.relative(workspace, resolved).split(path.sep).join("/");
}

function isRunnable(trigger: SessionTrigger) {
  return trigger.state === "active";
}

function isOneShotSchedule(source: SessionTrigger["source"]): source is Extract<SessionTrigger["source"], { type: "schedule"; scheduleKind: "once" }> {
  return source.type === "schedule" && source.scheduleKind === "once";
}

function nextSessionScheduleTime(
  source: Extract<SessionTrigger["source"], { type: "schedule" }>,
  now = new Date(),
  anchor = now,
) {
  if (source.scheduleKind === "once") return new Date(source.at);
  if ("intervalMs" in source) return nextSchedulerTime({ type: "interval", intervalMs: source.intervalMs }, now, anchor);
  if (source.scheduleKind === "daily") return nextSchedulerTime({ type: "daily", timeOfDay: source.timeOfDay, timezone: source.timezone }, now);
  return nextSchedulerTime({ type: "weekly", weekdays: source.weekdays, timeOfDay: source.timeOfDay, timezone: source.timezone }, now);
}

function reasonForStoreError(code: string) {
  if (code === "TRIGGER_SESSION_TRIGGER_EXHAUSTED") return "Session trigger has no remaining runs.";
  if (code === "TRIGGER_SESSION_TRIGGER_EXPIRED") return "Session trigger expired.";
  return "Session trigger is not active.";
}
