import type { AiSessionController } from "@task-handoff/ai-session-runtime";
import type {
  SessionTrigger,
  SessionTriggerRun,
  TriggerConfig,
  TriggerDeployment,
  TriggerRun,
} from "@task-handoff/protocol/triggers";
import type { TriggerStore } from "./store.ts";
import type { SessionTriggerStore } from "./session-trigger-store.ts";
import {
  runScriptSource,
  scriptOutcomeDisposition,
  scriptOutcomeSummary,
  workspacePath,
} from "./script-runner.ts";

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
    try {
      let result: unknown;
      try {
        result = await this.aiSessionController.sendMessage(input.deployment.target.aiSessionId, { message: text });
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
  eventSummary?: string;
  promptOverride?: string;
  sourceEventId?: string;
  sourceCursor?: string;
};

export class SessionTriggerExecutor {
  private readonly store: SessionTriggerStore;
  private readonly aiSessionController: AiSessionController;
  private draining = false;
  private readonly scriptRuns = new Map<string, Set<AbortController>>();
  private readonly workspaceRoot: string;

  constructor(
    store: SessionTriggerStore,
    aiSessionController: AiSessionController,
    options: { workspaceRoot?: string } = {},
  ) {
    this.store = store;
    this.aiSessionController = aiSessionController;
    this.workspaceRoot = options.workspaceRoot ?? workspacePath();
  }

  beginDrain() {
    this.draining = true;
    this.abortAllScripts();
  }

  endDrain() {
    this.draining = false;
  }

  async execute(input: SessionTriggerExecuteInput) {
    if (this.draining) {
      throw Object.assign(new Error("Triggers are unavailable while the controlled instance is draining for a runtime update."), {
        code: "TRIGGER_RUNTIME_DRAINING",
      });
    }
    const trigger = this.store.getSessionTrigger(input.trigger.sessionTriggerId);
    if (!trigger) {
      throw Object.assign(new Error("Session trigger not found."), { code: "TRIGGER_SESSION_TRIGGER_NOT_FOUND", statusCode: 404 });
    }
    const reservation = this.store.reserveRun({
      sessionTriggerId: trigger.sessionTriggerId,
      eventType: input.eventType,
      sourceEventId: input.sourceEventId,
      sourceCursor: input.sourceCursor,
      eventSummary: input.eventSummary,
    });
    const started = this.store.startRun(reservation.run.runId);
    let eventSummary = input.eventSummary || "";
    let scriptFailure: string | undefined;
    let messageAttempted = false;
    try {
      if (trigger.source.type === "script" && input.eventType === "script") {
        const latest = this.store.getSessionTrigger(trigger.sessionTriggerId);
        if (!latest || latest.state !== "active") {
          throw Object.assign(new Error(`Session trigger is ${latest?.state ?? "missing"}.`), {
            code: "TRIGGER_SESSION_TRIGGER_INACTIVE",
            statusCode: 409,
          });
        }
        const controller = new AbortController();
        const runs = this.scriptRuns.get(trigger.sessionTriggerId) ?? new Set<AbortController>();
        runs.add(controller);
        this.scriptRuns.set(trigger.sessionTriggerId, runs);
        const registered = this.store.getSessionTrigger(trigger.sessionTriggerId);
        if (!registered || registered.state !== "active") controller.abort();
        try {
          const outcome = await runScriptSource(trigger.source, {
            signal: controller.signal,
            workspaceRoot: this.workspaceRoot,
          });
          const disposition = scriptOutcomeDisposition(outcome);
          if (disposition === "skip") {
            const settled = this.store.settleRun({
              runId: reservation.run.runId,
              status: "skipped",
              error: `Script exited with code ${outcome.exitCode}; notification skipped.`,
              delivery: deliveryWithoutMessage(started),
            });
            return { ...settled, result: undefined };
          }
          eventSummary = scriptOutcomeSummary(outcome);
          if (disposition === "failure") scriptFailure = eventSummary;
        } catch (error) {
          if (error && typeof error === "object" && "code" in error && String(error.code) === "TRIGGER_SCRIPT_CANCELLED") {
            throw error;
          }
          scriptFailure = `Script failed before triggering:\n${errorMessage(error)}`;
          eventSummary = scriptFailure;
        } finally {
          runs.delete(controller);
          if (!runs.size) this.scriptRuns.delete(trigger.sessionTriggerId);
        }
      }
      const text = input.promptOverride || renderSessionPrompt(trigger.action.promptTemplate, {
        trigger,
        event: { type: input.eventType, summary: eventSummary },
      });
      let result: Awaited<ReturnType<AiSessionController["sendMessage"]>>;
      try {
        messageAttempted = true;
        result = await this.aiSessionController.sendMessage(trigger.target.aiSessionId, {
          message: text,
          clientRequestId: started.delivery?.requestId,
          messageId: started.delivery?.messageId,
        });
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && String(error.code) === "AI_SESSION_NOT_FOUND") {
          this.store.sessionRemoved(trigger.target.aiSessionId);
        }
        throw error;
      }
      const completed = this.store.settleRun({
        runId: reservation.run.runId,
        status: scriptFailure ? "failed" : "completed",
        error: scriptFailure,
        delivery: {
          requestId: started.delivery?.requestId || reservation.run.delivery!.requestId,
          messageId: resultMessageId(result),
          state: result.action === "queue" ? "queued" : "written",
        },
      });
      return { ...completed, result };
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && String(error.code) === "TRIGGER_RUN_NOT_FOUND") {
        throw Object.assign(new Error("Receiving AI session was deleted before the run settled."), {
          code: "TRIGGER_SESSION_TRIGGER_NOT_FOUND",
          statusCode: 404,
        });
      }
      const delivery = messageAttempted
        ? started.delivery ? { ...started.delivery, state: "unknown" as const } : undefined
        : reservation.run.delivery;
      let failed;
      try {
        failed = this.store.settleRun({
          runId: reservation.run.runId,
          status: "failed",
          error: error instanceof Error ? error.message : String(error),
          delivery,
        });
      } catch (settleError) {
        if (settleError && typeof settleError === "object" && "code" in settleError && String(settleError.code) === "TRIGGER_RUN_NOT_FOUND") {
          throw Object.assign(new Error("Receiving AI session was deleted before the run settled."), {
            code: "TRIGGER_SESSION_TRIGGER_NOT_FOUND",
            statusCode: 404,
          });
        }
        throw settleError;
      }
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { run: failed.run, trigger: failed.trigger });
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

function resultMessageId(result: Awaited<ReturnType<AiSessionController["sendMessage"]>>) {
  if (result.queueId) {
    return result.session.queue?.items.find((item) => item.id === result.queueId)?.messageId;
  }
  return result.session.turns?.at(-1)?.userMessages?.at(-1)?.id;
}

function deliveryWithoutMessage(run: SessionTriggerRun): SessionTriggerRun["delivery"] {
  if (!run.delivery) return undefined;
  return { requestId: run.delivery.requestId, state: "none" };
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
