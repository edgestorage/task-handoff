import type { AiSessionStatus } from "@task-handoff/protocol/ai-sessions";
import {
  RemoveSessionTriggerInputSchema,
  SetSessionTriggerInputSchema,
  type SetSessionTriggerInput,
  type SessionTriggerAgentToolName,
  type SessionTriggerRemoveResult,
  type SessionTriggerSetResult,
} from "@task-handoff/protocol/session-trigger-agent-tools";
import type {
  SessionTrigger,
  SessionTriggerSnapshot,
} from "@task-handoff/protocol/triggers";
import type { SessionTriggerStore } from "../triggers/session-trigger-store.ts";
import { resolveSessionTriggerSourceRef } from "../triggers/source-authorization.ts";
import { normalizeScriptSource } from "../triggers/script-runner.ts";

type SessionTriggerAgentToolServiceOptions = {
  store: SessionTriggerStore;
  resolveSessionById(sessionId: string): AiSessionStatus | undefined;
  supportsLiveMessageEvents(agent: string | undefined): boolean;
  onChanged(trigger: SessionTrigger, change: "created" | "updated" | "removed"): void;
};

const TERMINAL_STATES = new Set(["exhausted", "expired", "cancelled", "error"]);
const MODEL_OWNED_INPUT_FIELDS = [
  "target",
  "providerSessionId",
  "sessionId",
  "instanceId",
  "clientRequestId",
] as const;
const PATCHABLE_FIELDS = [
  "name",
  "description",
  "source",
  "action",
  "policy",
  "sourceRef",
  "maxRuns",
  "expiresAt",
] as const;

export class SessionTriggerAgentToolService {
  private readonly options: SessionTriggerAgentToolServiceOptions;

  constructor(options: SessionTriggerAgentToolServiceOptions) {
    this.options = options;
  }

  list(session: AiSessionStatus): SessionTriggerSnapshot {
    return listableSnapshot(this.options.store, session.id);
  }

  set(session: AiSessionStatus, argumentsValue: unknown, clientRequestId: string): SessionTriggerSetResult {
    rejectModelOwnedInputFields(argumentsValue, "set_session_trigger");
    const input = SetSessionTriggerInputSchema.parse(argumentsValue ?? {});
    if (input.templateId && input.sessionTriggerId) {
      throw toolError(
        "TRIGGER_TOOL_INPUT_CONFLICT",
        "set_session_trigger accepts either templateId or sessionTriggerId, not both.",
        400,
      );
    }
    if (input.sessionTriggerId) {
      if (!PATCHABLE_FIELDS.some((field) => Object.prototype.hasOwnProperty.call(input, field))) {
        throw toolError(
          "TRIGGER_TOOL_PATCH_REQUIRED",
          "set_session_trigger requires at least one editable field when sessionTriggerId is provided.",
          400,
        );
      }
      return this.patch(session, input);
    }
    const inlineFieldsPresent = [input.name, input.description, input.source, input.action, input.policy]
      .some((value) => value !== undefined);
    if (input.templateId && inlineFieldsPresent) {
      throw toolError(
        "TRIGGER_TOOL_INPUT_CONFLICT",
        "set_session_trigger accepts either templateId or an inline trigger definition, not both.",
        400,
      );
    }
    if (!input.templateId && (!input.name || !input.source || !input.action)) {
      throw toolError(
        "TRIGGER_TOOL_DEFINITION_REQUIRED",
        "set_session_trigger requires templateId or name, source, and action.",
        400,
      );
    }

    const template = input.templateId ? this.options.store.getTemplate(input.templateId) : undefined;
    if (input.templateId && !template) {
      throw toolError("TRIGGER_TEMPLATE_NOT_FOUND", `Trigger template ${input.templateId} was not found.`, 404);
    }
    const source = template?.source ?? input.source!;
    const normalizedSource = source.type === "script"
      ? normalizeScriptSource(template ? source : { ...source, runWithInstance: source.runWithInstance ?? true })
      : source;
    if (input.sourceRef && source.type !== "ai-session") {
      throw toolError(
        "TRIGGER_SOURCE_UNSUPPORTED",
        "sourceRef is only supported for ai-session trigger sources.",
        400,
      );
    }
    const sourceRef = resolveSessionTriggerSourceRef({
      source: normalizedSource,
      sourceRef: input.sourceRef,
      target: session,
      instanceId: this.options.store.instanceIdValue(),
      resolveSessionById: this.options.resolveSessionById,
      sourceSessionSupportsLiveMessages: (source) => this.options.supportsLiveMessageEvents(source.agent),
    });

    try {
      const result = template
        ? this.options.store.applyTemplate({
          templateId: template.templateId,
          target: { type: "ai-session", aiSessionId: session.id },
          sourceRef,
          maxRuns: input.maxRuns,
          expiresAt: input.expiresAt,
          clientRequestId,
        })
        : this.options.store.createSessionTrigger({
          name: input.name!,
          description: input.description,
          source: normalizedSource,
          action: input.action!,
          policy: input.policy,
          target: { type: "ai-session", aiSessionId: session.id },
          sourceRef,
          maxRuns: input.maxRuns,
          expiresAt: input.expiresAt,
          lifecycle: "temporary",
          clientRequestId,
        });
      if (result.created) this.options.onChanged(result.trigger, "created");
      return {
        created: result.created,
        updated: false,
        settled: false,
        sessionTriggerId: result.trigger.sessionTriggerId,
        snapshot: listableSnapshot(this.options.store, session.id),
      };
    } catch (error) {
      if (errorCode(error) !== "TRIGGER_REQUEST_ALREADY_SETTLED") throw error;
      return {
        created: false,
        updated: false,
        settled: true,
        snapshot: listableSnapshot(this.options.store, session.id),
      };
    }
  }

  remove(session: AiSessionStatus, argumentsValue: unknown): SessionTriggerRemoveResult {
    rejectModelOwnedInputFields(argumentsValue, "remove_session_trigger");
    const input = RemoveSessionTriggerInputSchema.parse(argumentsValue ?? {});
    const current = this.options.store.getSessionTrigger(input.sessionTriggerId);
    if (!current || current.target.aiSessionId !== session.id) {
      return {
        removed: false,
        absent: true,
        sessionTriggerId: input.sessionTriggerId,
        snapshot: listableSnapshot(this.options.store, session.id),
      };
    }
    const removed = this.options.store.removeSessionTrigger(input.sessionTriggerId);
    if (removed) this.options.onChanged(current, "removed");
    return {
      removed,
      absent: !removed,
      sessionTriggerId: input.sessionTriggerId,
      snapshot: listableSnapshot(this.options.store, session.id),
    };
  }

  invoke(session: AiSessionStatus, name: SessionTriggerAgentToolName, argumentsValue: unknown, clientRequestId: string) {
    if (name === "list_session_triggers") return this.list(session);
    if (name === "set_session_trigger") return this.set(session, argumentsValue, clientRequestId);
    return this.remove(session, argumentsValue);
  }

  private patch(
    session: AiSessionStatus,
    input: SetSessionTriggerInput,
  ): SessionTriggerSetResult {
    const current = this.options.store.getSessionTrigger(input.sessionTriggerId!);
    if (!current || current.target.aiSessionId !== session.id) {
      throw toolError("TRIGGER_SESSION_TRIGGER_NOT_FOUND", "Session trigger not found.", 404);
    }
    const effectiveSource = input.source ?? current.source;
    const normalizedSource = effectiveSource.type === "script" ? normalizeScriptSource(effectiveSource) : effectiveSource;
    const requestedSourceRef = input.sourceRef
      ?? (effectiveSource.type === "ai-session" ? current.sourceRef : undefined);
    const sourceRef = resolveSessionTriggerSourceRef({
      source: normalizedSource,
      sourceRef: requestedSourceRef,
      target: session,
      instanceId: this.options.store.instanceIdValue(),
      resolveSessionById: this.options.resolveSessionById,
      sourceSessionSupportsLiveMessages: (source) => this.options.supportsLiveMessageEvents(source.agent),
    });
    const result = this.options.store.patchSessionTrigger(current.sessionTriggerId, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.source !== undefined ? { source: normalizedSource } : {}),
      ...(input.action !== undefined ? { action: input.action } : {}),
      ...(input.policy !== undefined ? { policy: input.policy } : {}),
      ...(input.maxRuns !== undefined ? { maxRuns: input.maxRuns } : {}),
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
      sourceRef,
    });
    if (!result) {
      throw toolError("TRIGGER_SESSION_TRIGGER_NOT_FOUND", "Session trigger not found.", 404);
    }
    if (result.updated) this.options.onChanged(result.trigger, "updated");
    return {
      created: false,
      updated: result.updated,
      settled: false,
      sessionTriggerId: result.trigger.sessionTriggerId,
      snapshot: listableSnapshot(this.options.store, session.id),
    };
  }
}

function rejectModelOwnedInputFields(argumentsValue: unknown, toolName: string) {
  if (!argumentsValue || typeof argumentsValue !== "object" || Array.isArray(argumentsValue)) return;
  const forgedField = MODEL_OWNED_INPUT_FIELDS.find((field) =>
    Object.prototype.hasOwnProperty.call(argumentsValue, field)
  );
  if (forgedField) {
    throw toolError(
      "TRIGGER_TOOL_IDENTITY_FORBIDDEN",
      `${forgedField} is resolved from trusted runtime context and cannot be provided to ${toolName}.`,
      400,
    );
  }
}

function listableSnapshot(store: SessionTriggerStore, sessionId: string): SessionTriggerSnapshot {
  const snapshot = store.sessionSnapshot(sessionId);
  return { ...snapshot, triggers: snapshot.triggers.filter((trigger) => !TERMINAL_STATES.has(trigger.state)) };
}

function errorCode(error: unknown) {
  return typeof error === "object" && error && "code" in error ? String(error.code) : undefined;
}

function toolError(code: string, message: string, statusCode: number) {
  return Object.assign(new Error(message), { code, statusCode });
}
