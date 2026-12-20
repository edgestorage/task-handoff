import type {
  AiSessionActionResult,
  AiSessionController,
  AiSessionDispatchGate,
} from "@task-handoff/ai-session-runtime";
import type {
  SessionTrigger,
  SessionTriggerRun,
  TriggerConfig,
  TriggerDeployment,
  TriggerRun,
} from "@task-handoff/protocol/triggers";
import {
  TRIGGER_SESSION_QUEUE_FORBIDDEN,
  TRIGGER_SESSION_RUN_BUSY,
  TRIGGER_SKIP_REASON_SESSION_BUSY,
} from "@task-handoff/protocol/triggers";
import { readAiSessionMessageTrigger } from "@task-handoff/protocol/ai-sessions";
import type { TriggerStore } from "./store.ts";
import type {
  DispatchPendingRunResult,
  SessionTriggerPendingEvent,
  SessionTriggerStore,
} from "./session-trigger-store.ts";
import {
  runScriptSource,
  scriptOutcomeDisposition,
  scriptOutcomeSummary,
  workspacePath,
} from "./script-runner.ts";
import { ScriptRuntimeTracker, type ScriptRuntimePublisher } from "./script-runtime.ts";

type ScriptResult = { summary?: string; failure?: string; skipped?: string };

type DispatchPayload = {
  eventType: SessionTriggerRun["eventType"];
  eventKey?: string;
  sourceEventId?: string;
  sourceCursor?: string;
  eventSummary?: string;
  promptOverride?: string;
  scriptFailure?: string;
  automatic: boolean;
};

function scriptCancelled() {
  return Object.assign(new Error("Script execution was cancelled."), { code: "TRIGGER_SCRIPT_CANCELLED", statusCode: 409 });
}

function sessionBusyError() {
  return Object.assign(new Error("The target AI session is busy. Retry or explicitly request deferWhileBusy."), {
    code: TRIGGER_SESSION_RUN_BUSY,
    statusCode: 409,
  });
}

function isCode(error: unknown, code: string) {
  return Boolean(error && typeof error === "object" && "code" in error && String(error.code) === code);
}

export type TriggerExecuteInput = {
  config: TriggerConfig;
  deployment: TriggerDeployment;
  eventType: TriggerRun["eventType"];
  eventSummary?: string;
  promptOverride?: string;
};

export class TriggerExecutor {
  private readonly store: TriggerStore;
  private readonly aiSessionController: AiSessionController;
  private draining = false;

  constructor(
    store: TriggerStore,
    aiSessionController: AiSessionController,
  ) {
    this.store = store;
    this.aiSessionController = aiSessionController;
  }

  beginDrain() {
    this.draining = true;
  }

  endDrain() {
    this.draining = false;
  }

  async execute(input: TriggerExecuteInput) {
    if (this.draining) {
      throw Object.assign(new Error("Triggers are unavailable while the controlled instance is draining for a runtime update."), {
        code: "TRIGGER_RUNTIME_DRAINING",
      });
    }
    const run = this.store.startRun(input.config, input.deployment, input.eventType, input.eventSummary);
    const text = input.promptOverride || renderPrompt(input.config.action.promptTemplate, {
      trigger: input.config,
      event: { type: input.eventType, summary: input.eventSummary || "" },
    });
    const trigger = readAiSessionMessageTrigger({
      name: input.config.name,
      triggerId: input.config.configHash,
      sourceType: input.eventType,
      eventSummary: input.eventSummary,
    });
    try {
      let result: unknown;
      try {
        result = await this.aiSessionController.sendMessage(input.deployment.target.aiSessionId, {
          message: text,
          ...(trigger ? { trigger } : {}),
          ...(input.config.policy.whenBusy === "steer" ? { steerWhenBusy: true } : {}),
        });
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && String(error.code) === "AI_SESSION_NOT_FOUND") {
          this.store.deleteDeployment(input.deployment.configHash, input.deployment.deploymentId || input.deployment.configHash);
        }
        throw error;
      }
      const completed = this.store.completeRun(run);
      return { run: completed, result };
    } catch (error) {
      const failed = this.store.completeRun(run, error);
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { run: failed });
    }
  }
}

export type SessionTriggerExecuteInput = {
  trigger: SessionTrigger;
  eventType: SessionTriggerRun["eventType"];
  eventKey?: string;
  eventSummary?: string;
  promptOverride?: string;
  sourceEventId?: string;
  sourceCursor?: string;
};

export type SessionTriggerAutomaticOutcome =
  | { kind: "run"; trigger: SessionTrigger; run: SessionTriggerRun; result: AiSessionActionResult }
  | { kind: "pending"; trigger: SessionTrigger; pending: SessionTriggerPendingEvent; merged: boolean }
  | { kind: "skipped"; trigger: SessionTrigger; run: SessionTriggerRun }
  | { kind: "duplicate"; trigger: SessionTrigger }
  | { kind: "ignored" };

export type SessionTriggerPendingOutcome =
  | { kind: "run"; trigger: SessionTrigger; run: SessionTriggerRun; result: AiSessionActionResult }
  | { kind: "pending"; trigger: SessionTrigger; pending: SessionTriggerPendingEvent }
  | { kind: "ignored" };

export type SessionTriggerManualOutcome =
  | { kind: "run"; trigger: SessionTrigger; run: SessionTriggerRun; result: AiSessionActionResult }
  | { kind: "skipped"; trigger: SessionTrigger; run: SessionTriggerRun }
  | { kind: "deferred"; trigger: SessionTrigger; deferred: { since: string; updatedAt: string } };

export type SessionTriggerManualOptions = {
  deferWhileBusy?: boolean;
  legacyV1?: boolean;
};

export class SessionTriggerExecutor {
  private readonly store: SessionTriggerStore;
  private readonly aiSessionController: AiSessionController;
  private draining = false;
  private readonly triggerLanes = new Map<string, Promise<void>>();
  private readonly scriptRuns = new Map<string, Set<AbortController>>();
  private readonly scriptCompletions = new Set<Promise<void>>();
  private readonly workspaceRoot: string;
  private readonly scriptRuntime: ScriptRuntimeTracker;

  constructor(
    store: SessionTriggerStore,
    aiSessionController: AiSessionController,
    options: { workspaceRoot?: string } = {},
  ) {
    this.store = store;
    this.aiSessionController = aiSessionController;
    this.workspaceRoot = options.workspaceRoot ?? workspacePath();
    this.scriptRuntime = new ScriptRuntimeTracker(store.instanceIdValue());
  }

  setScriptRuntimePublisher(publisher: ScriptRuntimePublisher | undefined) {
    this.scriptRuntime.setPublisher(publisher);
  }

  scriptRuntimeSnapshot(sessionTriggerId: string) {
    return this.scriptRuntime.snapshot(sessionTriggerId);
  }

  retainScriptRuntimes(sessionTriggerIds: ReadonlySet<string>) {
    this.scriptRuntime.retainOnly(sessionTriggerIds);
  }

  beginDrain() {
    this.draining = true;
    this.abortAllScripts();
  }

  endDrain() {
    this.draining = false;
  }

  async waitForScriptsToStop() {
    await Promise.all(this.scriptCompletions);
  }

  async execute(input: SessionTriggerExecuteInput) {
    return this.withTriggerLane(input.trigger.sessionTriggerId, async () => {
      const outcome = await this.executeAutomaticInLane(input, { allowPendingDispatch: true });
      if (outcome.kind === "run") return { trigger: outcome.trigger, run: outcome.run, result: outcome.result };
      if (outcome.kind === "skipped") return { trigger: outcome.trigger, run: outcome.run, result: undefined };
      if (outcome.kind === "duplicate") {
        throw Object.assign(new Error("This source event already produced a run for the SessionTrigger."), {
          code: "TRIGGER_SOURCE_EVENT_DUPLICATE",
          statusCode: 409,
        });
      }
      if (outcome.kind === "pending") throw sessionBusyError();
      throw Object.assign(new Error("Session trigger was not found."), { code: "TRIGGER_SESSION_TRIGGER_NOT_FOUND", statusCode: 404 });
    });
  }

  async executeAutomatic(
    input: SessionTriggerExecuteInput,
    options: { allowPendingDispatch?: boolean } = {},
  ): Promise<SessionTriggerAutomaticOutcome> {
    return this.withTriggerLane(
      input.trigger.sessionTriggerId,
      () => this.executeAutomaticInLane(input, options),
    );
  }

  private async executeAutomaticInLane(
    input: SessionTriggerExecuteInput,
    options: { allowPendingDispatch?: boolean } = {},
  ): Promise<SessionTriggerAutomaticOutcome> {
    this.assertNotDraining();
    let trigger = this.requireTrigger(input.trigger.sessionTriggerId);
    const script = input.eventType === "script" && trigger.source.type === "script" ? trigger.source : undefined;
    if (script && trigger.state !== "active") throw scriptCancelled();
    this.store.requireAdmissibleTrigger(trigger.sessionTriggerId);
    trigger = this.requireTrigger(trigger.sessionTriggerId);
    const cooldown = this.cooldownSkip(trigger, input);
    if (cooldown) return cooldown;

    let eventSummary = input.eventSummary;
    let scriptFailure: string | undefined;
    if (script) {
      const observed = await this.observeScript(trigger, script);
      if (observed.skipped !== undefined) return this.recordScriptOutcomeSkip(trigger, input, observed.skipped);
      eventSummary = observed.summary ?? eventSummary;
      scriptFailure = observed.failure;
      trigger = this.store.requireAdmissibleTrigger(trigger.sessionTriggerId);
    }
    const payload: DispatchPayload = {
      ...input,
      eventSummary,
      scriptFailure,
      automatic: true,
    };

    return this.withTriggerDispatchGate(trigger, async (gate) => {
      const current = this.store.requireAdmissibleTrigger(trigger.sessionTriggerId);
      if (current.policy.whenBusy === "queue") {
        const scheduled = this.store.schedulePending({
          sessionTriggerId: current.sessionTriggerId,
          eventType: payload.eventType,
          eventKey: payload.eventKey,
          sourceEventId: payload.sourceEventId,
          sourceCursor: payload.sourceCursor,
          eventSummary: payload.eventSummary,
          promptOverride: payload.promptOverride,
          scriptFailure: payload.scriptFailure,
          automatic: true,
        });
        if (scheduled.duplicate) return { kind: "duplicate", trigger: scheduled.trigger };
        if (options.allowPendingDispatch === false || gate.busy || gate.hasPendingUserQueue) {
          return { kind: "pending", trigger: scheduled.trigger, pending: scheduled.pending, merged: scheduled.merged };
        }
        const dispatched = await this.dispatchPendingInsideGate(current, gate);
        if (dispatched.kind === "pending") return { ...dispatched, merged: scheduled.merged };
        return dispatched;
      }
      if (current.policy.whenBusy === "skip") {
        if (gate.busy) return this.recordSkip(current, payload, TRIGGER_SKIP_REASON_SESSION_BUSY);
        return this.reserveAndDispatch(current, gate, payload, "start");
      }
      if (gate.busy) return this.reserveAndDispatch(current, gate, payload, "steer");
      return this.reserveAndDispatch(current, gate, payload, "start");
    });
  }

  async executeManual(
    input: SessionTriggerExecuteInput,
    options: SessionTriggerManualOptions = {},
  ): Promise<SessionTriggerManualOutcome> {
    return this.withTriggerLane(
      input.trigger.sessionTriggerId,
      () => this.executeManualInLane(input, options),
    );
  }

  private async executeManualInLane(
    input: SessionTriggerExecuteInput,
    options: SessionTriggerManualOptions = {},
  ): Promise<SessionTriggerManualOutcome> {
    this.assertNotDraining();
    let trigger = this.requireTrigger(input.trigger.sessionTriggerId);
    this.store.requireAdmissibleTrigger(trigger.sessionTriggerId);
    trigger = this.requireTrigger(trigger.sessionTriggerId);
    const payload: DispatchPayload = { ...input, automatic: false };
    return this.withTriggerDispatchGate(trigger, async (gate) => {
      const current = this.store.requireAdmissibleTrigger(trigger.sessionTriggerId);
      if (current.policy.whenBusy === "queue") {
        if (gate.busy || gate.hasPendingUserQueue) {
          if (options.deferWhileBusy && !options.legacyV1) {
            const scheduled = this.store.schedulePending({
              sessionTriggerId: current.sessionTriggerId,
              eventType: payload.eventType,
              eventKey: payload.eventKey,
              sourceEventId: payload.sourceEventId,
              sourceCursor: payload.sourceCursor,
              eventSummary: payload.eventSummary,
              promptOverride: payload.promptOverride,
              automatic: false,
            });
            return {
              kind: "deferred",
              trigger: scheduled.trigger,
              deferred: { since: scheduled.pending.since, updatedAt: scheduled.pending.updatedAt },
            };
          }
          throw sessionBusyError();
        }
        if (this.store.hasPending(current.sessionTriggerId)) {
          this.store.schedulePending({
            sessionTriggerId: current.sessionTriggerId,
            eventType: payload.eventType,
            eventKey: payload.eventKey,
            sourceEventId: payload.sourceEventId,
            sourceCursor: payload.sourceCursor,
            eventSummary: payload.eventSummary,
            promptOverride: payload.promptOverride,
            automatic: false,
          });
          const dispatched = await this.dispatchPendingInsideGate(current, gate);
          if (dispatched.kind === "run") return dispatched;
          throw sessionBusyError();
        }
        return this.reserveAndDispatch(current, gate, payload, "start");
      }
      if (current.policy.whenBusy === "skip") {
        if (gate.busy) return this.recordSkip(current, payload, TRIGGER_SKIP_REASON_SESSION_BUSY);
        return this.reserveAndDispatch(current, gate, payload, "start");
      }
      if (gate.busy) return this.reserveAndDispatch(current, gate, payload, "steer");
      return this.reserveAndDispatch(current, gate, payload, "start");
    });
  }

  async dispatchPending(sessionTriggerId: string): Promise<SessionTriggerPendingOutcome> {
    return this.withTriggerLane(sessionTriggerId, () => this.dispatchPendingInLane(sessionTriggerId));
  }

  private async dispatchPendingInLane(sessionTriggerId: string): Promise<SessionTriggerPendingOutcome> {
    this.assertNotDraining();
    let trigger = this.store.getSessionTrigger(sessionTriggerId);
    if (!trigger || trigger.state !== "active" || !this.store.hasPending(sessionTriggerId)) return { kind: "ignored" };
    return this.withTriggerDispatchGate(trigger, async (gate) => {
      const current = this.store.getSessionTrigger(sessionTriggerId);
      if (!current || current.state !== "active" || !this.store.hasPending(sessionTriggerId)) return { kind: "ignored" };
      if (gate.busy || gate.hasPendingUserQueue) {
        const pending = this.store.getPending(sessionTriggerId);
        return pending ? { kind: "pending", trigger: current, pending } : { kind: "ignored" };
      }
      return this.dispatchPendingInsideGate(current, gate);
    });
  }

  private async withTriggerDispatchGate<T>(
    trigger: SessionTrigger,
    operation: (gate: AiSessionDispatchGate) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.aiSessionController.withDispatchGate(trigger.target.aiSessionId, operation);
    } catch (error) {
      if (isCode(error, "AI_SESSION_NOT_FOUND")) {
        const interruptedRuns = this.store.interruptSessionRuns(trigger.target.aiSessionId);
        const removedTriggers = this.store.listSessionTriggers(trigger.target.aiSessionId);
        this.store.sessionRemoved(trigger.target.aiSessionId);
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), { removedTriggers, interruptedRuns });
      }
      throw error;
    }
  }

  private async withTriggerLane<T>(sessionTriggerId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.triggerLanes.get(sessionTriggerId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => current);
    this.triggerLanes.set(sessionTriggerId, tail);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.triggerLanes.get(sessionTriggerId) === tail) {
        this.triggerLanes.delete(sessionTriggerId);
      }
    }
  }

  private cooldownSkip(trigger: SessionTrigger, input: SessionTriggerExecuteInput): SessionTriggerAutomaticOutcome | undefined {
    const cooldownMs = trigger.policy.cooldownMs ?? 0;
    if (cooldownMs <= 0) return undefined;
    const anchor = this.store.cooldownAnchor(trigger.sessionTriggerId);
    if (!anchor) return undefined;
    const elapsed = Date.now() - Date.parse(anchor);
    if (!Number.isFinite(elapsed) || elapsed >= cooldownMs) return undefined;
    return this.recordSkip(trigger, { ...input, automatic: true }, "cooldown");
  }

  private recordScriptOutcomeSkip(
    trigger: SessionTrigger,
    input: SessionTriggerExecuteInput,
    reason: string,
  ): SessionTriggerAutomaticOutcome {
    const reservation = this.store.reserveRun({
      sessionTriggerId: trigger.sessionTriggerId,
      eventType: input.eventType,
      eventKey: input.eventKey,
      sourceEventId: input.sourceEventId,
      sourceCursor: input.sourceCursor,
      eventSummary: input.eventSummary,
      automatic: true,
    });
    const started = this.store.startRun(reservation.run.runId);
    const settled = this.store.settleRun({
      runId: reservation.run.runId,
      status: "skipped",
      error: reason,
      delivery: deliveryWithoutMessage(started),
    });
    return { kind: "skipped", trigger: settled.trigger ?? reservation.trigger, run: settled.run };
  }

  private async dispatchPendingInsideGate(
    trigger: SessionTrigger,
    gate: AiSessionDispatchGate,
  ): Promise<SessionTriggerPendingOutcome> {
    const dispatched: DispatchPendingRunResult | undefined = this.store.dispatchPendingToRun(trigger.sessionTriggerId);
    if (!dispatched) return { kind: "ignored" };
    return this.dispatchReservedRun(dispatched.trigger, dispatched.run, gate, "start", {
      eventType: dispatched.pending.eventType,
      eventKey: dispatched.pending.eventKey,
      sourceEventId: dispatched.pending.sourceEventId,
      sourceCursor: dispatched.pending.sourceCursor,
      eventSummary: dispatched.pending.eventSummary,
      promptOverride: dispatched.pending.promptOverride,
      scriptFailure: dispatched.pending.scriptFailure,
      automatic: dispatched.pending.automatic,
    });
  }

  private async reserveAndDispatch(
    trigger: SessionTrigger,
    gate: AiSessionDispatchGate,
    payload: DispatchPayload,
    mode: "start" | "steer",
  ): Promise<{ kind: "run"; trigger: SessionTrigger; run: SessionTriggerRun; result: AiSessionActionResult }> {
    const reservation = this.store.reserveRun({
      sessionTriggerId: trigger.sessionTriggerId,
      eventType: payload.eventType,
      eventKey: payload.eventKey,
      sourceEventId: payload.sourceEventId,
      sourceCursor: payload.sourceCursor,
      eventSummary: payload.eventSummary,
      automatic: payload.automatic,
    });
    return this.dispatchReservedRun(reservation.trigger, reservation.run, gate, mode, payload);
  }

  private async dispatchReservedRun(
    trigger: SessionTrigger,
    run: SessionTriggerRun,
    gate: AiSessionDispatchGate,
    mode: "start" | "steer",
    payload: DispatchPayload,
  ): Promise<{ kind: "run"; trigger: SessionTrigger; run: SessionTriggerRun; result: AiSessionActionResult }> {
    const started = this.store.startRun(run.runId);
    const delivery = started.delivery || run.delivery!;
    const text = payload.promptOverride || renderSessionPrompt(trigger.action.promptTemplate, {
      trigger,
      event: { type: payload.eventType, summary: payload.eventSummary || "" },
    });
    const messageTrigger = readAiSessionMessageTrigger({
      name: trigger.name,
      triggerId: trigger.sessionTriggerId,
      sourceType: payload.eventType,
      eventSummary: payload.eventSummary,
    });
    let providerAttempted = false;
    try {
      providerAttempted = mode === "start" || gate.steerSupported;
      const result = await (mode === "steer" ? gate.steer : gate.start)({
        message: text,
        clientRequestId: delivery.requestId,
        messageId: delivery.messageId,
        ...(messageTrigger ? { trigger: messageTrigger } : {}),
      });
      const completed = this.store.settleRun({
        runId: started.runId,
        status: payload.scriptFailure ? "failed" : "completed",
        error: payload.scriptFailure,
        delivery: {
          requestId: delivery.requestId,
          messageId: resultMessageId(result) ?? delivery.messageId,
          state: "written",
        },
      });
      return { kind: "run", trigger: completed.trigger ?? trigger, run: completed.run, result };
    } catch (error) {
      const providerDelivered = providerAttempted && !isCode(error, TRIGGER_SESSION_QUEUE_FORBIDDEN);
      const failed = this.settleFailedRun(started, providerDelivered, error);
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { run: failed.run, trigger: failed.trigger });
    }
  }

  private settleFailedRun(
    started: SessionTriggerRun,
    providerAttempted: boolean,
    error: unknown,
  ) {
    const delivery = providerAttempted && started.delivery
      ? { ...started.delivery, state: "unknown" as const }
      : started.delivery;
    try {
      return this.store.settleRun({
        runId: started.runId,
        status: "failed",
        error: errorMessage(error),
        delivery,
      });
    } catch (settleError) {
      if (isCode(settleError, "TRIGGER_RUN_NOT_FOUND")) {
        throw Object.assign(new Error("Receiving AI session was deleted before the run settled."), {
          code: "TRIGGER_SESSION_TRIGGER_NOT_FOUND",
          statusCode: 404,
        });
      }
      throw settleError;
    }
  }

  private recordSkip(
    trigger: SessionTrigger,
    input: DispatchPayload,
    reason: string,
  ): { kind: "skipped"; trigger: SessionTrigger; run: SessionTriggerRun } {
    const skipped = this.store.skipRun({
      sessionTriggerId: trigger.sessionTriggerId,
      eventType: input.eventType,
      eventKey: input.eventKey,
      sourceEventId: input.sourceEventId,
      sourceCursor: input.sourceCursor,
      eventSummary: input.eventSummary,
      reason,
    });
    return { kind: "skipped", trigger: skipped.trigger, run: skipped.run };
  }

  private requireTrigger(sessionTriggerId: string) {
    const trigger = this.store.getSessionTrigger(sessionTriggerId);
    if (!trigger) {
      throw Object.assign(new Error("Session trigger not found."), { code: "TRIGGER_SESSION_TRIGGER_NOT_FOUND", statusCode: 404 });
    }
    return trigger;
  }

  private assertNotDraining() {
    if (this.draining) {
      throw Object.assign(new Error("Triggers are unavailable while the controlled instance is draining for a runtime update."), {
        code: "TRIGGER_RUNTIME_DRAINING",
      });
    }
  }

  private async observeScript(trigger: SessionTrigger, source: Extract<SessionTrigger["source"], { type: "script" }>): Promise<ScriptResult> {
    const controller = new AbortController();
    let complete!: () => void;
    const completion = new Promise<void>((resolve) => { complete = resolve; });
    this.scriptCompletions.add(completion);
    const runs = this.scriptRuns.get(trigger.sessionTriggerId) ?? new Set<AbortController>();
    runs.add(controller);
    this.scriptRuns.set(trigger.sessionTriggerId, runs);
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    const expiresAt = source.runWithInstance && trigger.expiresAt ? Date.parse(trigger.expiresAt) : undefined;
    const armExpiry = () => {
      if (expiresAt === undefined) return;
      const remaining = expiresAt - Date.now();
      if (remaining <= 0) controller.abort();
      else expiryTimer = setTimeout(armExpiry, Math.min(2_147_483_647, remaining));
    };
    if (this.draining || this.store.getSessionTrigger(trigger.sessionTriggerId)?.state !== "active") controller.abort();
    armExpiry();
    let generation: number | undefined;
    let finishedRuntime = false;
    const finishRuntime = (status: "stopped" | "error") => {
      if (finishedRuntime || generation === undefined) return;
      finishedRuntime = true;
      this.scriptRuntime.finish(trigger.sessionTriggerId, generation, status);
    };
    try {
      if (controller.signal.aborted) throw scriptCancelled();
      const currentGeneration = this.scriptRuntime.begin(trigger.sessionTriggerId, trigger.target.aiSessionId);
      generation = currentGeneration;
      const outcome = await runScriptSource(source, {
        signal: controller.signal,
        workspaceRoot: this.workspaceRoot,
        onSpawn: () => this.scriptRuntime.markRunning(trigger.sessionTriggerId, currentGeneration),
        onOutputLine: ({ stream, text }) => this.scriptRuntime.recordLine(trigger.sessionTriggerId, currentGeneration, stream, text),
      });
      if (controller.signal.aborted) {
        finishRuntime("stopped");
        throw scriptCancelled();
      }
      const disposition = scriptOutcomeDisposition(outcome);
      if (disposition === "skip") {
        finishRuntime("stopped");
        return { skipped: `Script exited with code ${outcome.exitCode}; notification skipped.` };
      }
      const summary = scriptOutcomeSummary(outcome);
      finishRuntime(disposition === "failure" ? "error" : "stopped");
      return { summary, failure: disposition === "failure" ? summary : undefined };
    } catch (error) {
      if (controller.signal.aborted) {
        finishRuntime("stopped");
        throw scriptCancelled();
      }
      finishRuntime("error");
      const failure = `Script failed before triggering:\n${errorMessage(error)}`;
      return { summary: failure, failure };
    } finally {
      clearTimeout(expiryTimer);
      runs.delete(controller);
      if (!runs.size) this.scriptRuns.delete(trigger.sessionTriggerId);
      this.scriptCompletions.delete(completion);
      complete();
    }
  }

  async reconcileUnknownDeliveries() {
    const candidates = this.store.uncertainDeliveries();
    if (!candidates.length) return [];
    const reconciled: Array<{ trigger: SessionTrigger; run: SessionTriggerRun }> = [];
    for (const run of candidates) {
      const messageId = run.delivery?.messageId;
      if (!messageId) continue;
      const state = await this.aiSessionController.messageDeliveryState(run.target.aiSessionId, messageId);
      if (!state) continue;
      const updated = this.store.reconcileDelivery(run.runId, state);
      if (updated?.trigger) reconciled.push({ trigger: updated.trigger, run: updated.run });
    }
    return reconciled;
  }

  cancelInactiveScripts(activeSessionTriggerIds: ReadonlySet<string>) {
    for (const [sessionTriggerId, controllers] of this.scriptRuns) {
      if (activeSessionTriggerIds.has(sessionTriggerId)) continue;
      for (const controller of controllers) controller.abort();
    }
  }

  private abortAllScripts() {
    for (const controllers of this.scriptRuns.values()) {
      for (const controller of controllers) controller.abort();
    }
  }
}

function renderPrompt(template: string, context: { trigger: TriggerConfig; event: { type: string; summary: string } }) {
  return template
    .replaceAll("{{trigger.configHash}}", context.trigger.configHash)
    .replaceAll("{{trigger.name}}", context.trigger.name)
    .replaceAll("{{event.type}}", context.event.type)
    .replaceAll("{{event.summary}}", context.event.summary);
}

function renderSessionPrompt(template: string, context: { trigger: SessionTrigger; event: { type: string; summary: string } }) {
  return template
    .replaceAll("{{trigger.configHash}}", context.trigger.definitionHash)
    .replaceAll("{{trigger.sessionTriggerId}}", context.trigger.sessionTriggerId)
    .replaceAll("{{trigger.name}}", context.trigger.name)
    .replaceAll("{{event.type}}", context.event.type)
    .replaceAll("{{event.summary}}", context.event.summary);
}

function resultMessageId(result: AiSessionActionResult) {
  return result.session.turns?.at(-1)?.userMessages?.at(-1)?.id;
}

function deliveryWithoutMessage(run: SessionTriggerRun): SessionTriggerRun["delivery"] {
  if (!run.delivery) return undefined;
  return { requestId: run.delivery.requestId, state: "none" };
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
