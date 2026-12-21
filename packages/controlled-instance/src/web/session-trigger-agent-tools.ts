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
  ScriptTriggerRuntime,
  SessionTrigger,
  SessionTriggerSnapshot,
  SessionTriggerView,
  TriggerSourceRef,
  TriggerSourceV2,
} from "@task-handoff/protocol/triggers";
import { SessionTriggerSourceChangedError, type SessionTriggerStore } from "../triggers/session-trigger-store.ts";
import { resolveSessionTriggerSourceRef } from "../triggers/source-authorization.ts";
import { normalizeScriptSource } from "../triggers/script-runner.ts";

type SessionTriggerAgentToolServiceOptions = {
  store: SessionTriggerStore;
  resolveSessionById(sessionId: string): AiSessionStatus | undefined;
  supportsLiveMessageEvents(agent: string | undefined): boolean;
  scriptRuntimeSnapshot?(sessionTriggerId: string): ScriptTriggerRuntime | undefined;
  authorizeCrossInstanceSource?(input: {
    sessionId: string;
    source: TriggerSourceV2;
    sourceRef: TriggerSourceRef;
  }): Promise<void> | void;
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
    return listableSnapshot(this.options.store, session.id, this.options.scriptRuntimeSnapshot);
  }

  async set(session: AiSessionStatus, argumentsValue: unknown, clientRequestId: string): Promise<SessionTriggerSetResult> {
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
      for (let retries = 2; ; retries--) {
        try {
          return await this.patch(session, input);
        } catch (error) {
          if (!(error instanceof SessionTriggerSourceChangedError) || retries === 0) throw error;
        }
      }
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
    const crossInstance = await this.authorizeCrossInstanceSourceIfNeeded(session, normalizedSource, input.sourceRef);
    const sourceRef = resolveSessionTriggerSourceRef({
      source: normalizedSource,
      sourceRef: input.sourceRef,
      target: session,
      instanceId: this.options.store.instanceIdValue(),
      allowCrossInstance: crossInstance,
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
        snapshot: listableSnapshot(this.options.store, session.id, this.options.scriptRuntimeSnapshot),
      };
    } catch (error) {
      if (errorCode(error) !== "TRIGGER_REQUEST_ALREADY_SETTLED") throw error;
      return {
        created: false,
        updated: false,
        settled: true,
        snapshot: listableSnapshot(this.options.store, session.id, this.options.scriptRuntimeSnapshot),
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
        snapshot: listableSnapshot(this.options.store, session.id, this.options.scriptRuntimeSnapshot),
      };
    }
    const removed = this.options.store.removeSessionTrigger(input.sessionTriggerId);
    if (removed) this.options.onChanged(current, "removed");
    return {
      removed,
      absent: !removed,
      sessionTriggerId: input.sessionTriggerId,
      snapshot: listableSnapshot(this.options.store, session.id, this.options.scriptRuntimeSnapshot),
    };
  }

  async invoke(session: AiSessionStatus, name: SessionTriggerAgentToolName, argumentsValue: unknown, clientRequestId: string) {
    if (name === "list_session_triggers") return this.list(session);
    if (name === "set_session_trigger") return this.set(session, argumentsValue, clientRequestId);
    return this.remove(session, argumentsValue);
  }

  private async patch(
    session: AiSessionStatus,
    input: SetSessionTriggerInput,
  ): Promise<SessionTriggerSetResult> {
    const current = this.options.store.getSessionTrigger(input.sessionTriggerId!);
    if (!current || current.target.aiSessionId !== session.id) {
      throw toolError("TRIGGER_SESSION_TRIGGER_NOT_FOUND", "Session trigger not found.", 404);
    }
    const effectiveSource = input.source ?? current.source;
    const normalizedSource = effectiveSource.type === "script" ? normalizeScriptSource(effectiveSource) : effectiveSource;
    const requestedSourceRef = input.sourceRef
      ?? (effectiveSource.type === "ai-session" ? current.sourceRef : undefined);
    const crossInstance = await this.authorizeCrossInstanceSourceIfNeeded(session, normalizedSource, requestedSourceRef);
    const sourceRef = resolveSessionTriggerSourceRef({
      source: normalizedSource,
      sourceRef: requestedSourceRef,
      target: session,
      instanceId: this.options.store.instanceIdValue(),
      allowCrossInstance: crossInstance,
      resolveSessionById: this.options.resolveSessionById,
      sourceSessionSupportsLiveMessages: (source) => this.options.supportsLiveMessageEvents(source.agent),
    });
    const result = this.options.store.patchSessionTriggerIfUnchanged(current, {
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
      snapshot: listableSnapshot(this.options.store, session.id, this.options.scriptRuntimeSnapshot),
    };
  }

  private async authorizeCrossInstanceSourceIfNeeded(
    session: AiSessionStatus,
    source: TriggerSourceV2,
    sourceRef: TriggerSourceRef | undefined,
  ) {
    if (source.type !== "ai-session"
      || !sourceRef
      || sourceRef.instanceId === this.options.store.instanceIdValue()) {
      return false;
    }
    if (!this.options.authorizeCrossInstanceSource) {
      throw toolError(
        "TRIGGER_SOURCE_SCOPE_UNSUPPORTED",
        "Cross-instance source sessions require an authorized Node Agent request.",
        409,
      );
    }
    await this.options.authorizeCrossInstanceSource({
      sessionId: session.id,
      source,
      sourceRef,
    });
    return true;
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

function listableSnapshot(
  store: SessionTriggerStore,
  sessionId: string,
  scriptRuntimeSnapshot?: (sessionTriggerId: string) => ScriptTriggerRuntime | undefined,
): SessionTriggerSnapshot {
  const snapshot = store.sessionSnapshot(sessionId);
  return {
    ...snapshot,
    triggers: snapshot.triggers
      .filter((trigger) => !TERMINAL_STATES.has(trigger.state))
      .map((trigger) => withScriptRuntime(trigger, scriptRuntimeSnapshot)),
  };
}

function withScriptRuntime(
  trigger: SessionTriggerView,
  snapshot: ((sessionTriggerId: string) => ScriptTriggerRuntime | undefined) | undefined,
): SessionTriggerView {
  if (trigger.source?.type !== "script" || trigger.scriptRuntime || !snapshot) return trigger;
  const scriptRuntime = snapshot(trigger.sessionTriggerId);
  return scriptRuntime ? { ...trigger, scriptRuntime } : trigger;
}

function errorCode(error: unknown) {
  return typeof error === "object" && error && "code" in error ? String(error.code) : undefined;
}

function toolError(code: string, message: string, statusCode: number) {
  return Object.assign(new Error(message), { code, statusCode });
}
