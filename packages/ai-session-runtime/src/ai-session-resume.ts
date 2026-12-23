import {
  AiSessionResumeResultSchema,
  isAiSessionModelSelectionAllowedForAgent,
  sameAiSessionModelSelection,
  type AiSessionHistoryItem,
  type AiSessionModelSelection,
  type AiSessionReasoningEffort,
  type AiSessionResumeResult,
  type AiSessionStatus,
} from "@task-handoff/protocol/ai-sessions";
import type { AiSessionAgentToolName } from "@task-handoff/protocol/ai-session-agent-tools";
import type { AiSessionRegistry } from "./ai-session-registry";
import type { AiSessionHistoryStore } from "./ai-session-history-store";
import { isAiSessionStorageFailure } from "./ai-session/file-store";

export type AiSessionResumeAppSession = {
  id: string;
  status?: string;
};

export type AiSessionResumeCoordinatorOptions = {
  history: AiSessionHistoryStore;
  registry: AiSessionRegistry;
  appSessions: () => readonly AiSessionResumeAppSession[];
  startApp: (item: AiSessionHistoryItem) => AiSessionResumeAppSession | Promise<AiSessionResumeAppSession>;
  resumeProvider?: (item: AiSessionHistoryItem, storyAgentTools?: AiSessionAgentToolName[]) => AiSessionModelSelection | void | Promise<AiSessionModelSelection | void>;
  resolveStoryAgentTools?: (item: AiSessionHistoryItem) => Promise<AiSessionAgentToolName[]>;
};

export class AiSessionResumeCoordinator {
  private readonly options: AiSessionResumeCoordinatorOptions;
  private readonly pending = new Map<string, Promise<AiSessionResumeResult>>();

  constructor(options: AiSessionResumeCoordinatorOptions) {
    this.options = options;
  }

  isTransitioning(session: AiSessionStatus) {
    return this.pending.has(`ai:${session.id}`)
      || this.pending.has(`provider:${session.agent}:${session.providerSessionId}`);
  }

  resume(aiSessionId: string, modelSelection?: AiSessionModelSelection, reasoningEffort?: AiSessionReasoningEffort) {
    const item = this.options.history.get(aiSessionId);
    if (!item) {
      throw resumeError("AI_SESSION_HISTORY_NOT_FOUND", "AI session history entry not found.", 404);
    }
    const keys = [`ai:${item.id}`, `provider:${item.agent}:${item.providerSessionId}`];
    const active = keys.map((key) => this.pending.get(key)).find(Boolean);
    if (active) return active;
    const promise = Promise.resolve().then(() => this.perform(item, modelSelection, reasoningEffort)).finally(() => {
      for (const key of keys) {
        if (this.pending.get(key) === promise) this.pending.delete(key);
      }
    });
    for (const key of keys) this.pending.set(key, promise);
    return promise;
  }

  private async perform(item: AiSessionHistoryItem, requestedModelSelection?: AiSessionModelSelection, requestedReasoningEffort?: AiSessionReasoningEffort): Promise<AiSessionResumeResult> {
    const effectiveSelection = requestedModelSelection ?? item.modelSelection;
    if (effectiveSelection && !isAiSessionModelSelectionAllowedForAgent(effectiveSelection, item.agent)) {
      throw resumeError("AI_SESSION_MODEL_SELECTION_UNSUPPORTED", `${item.agent} does not support the selected built-in model provider.`, 409);
    }
    const resumeItem = {
      ...item,
      ...(requestedModelSelection ? { modelSelection: requestedModelSelection } : {}),
      ...(requestedReasoningEffort ? { reasoningEffort: requestedReasoningEffort } : {}),
    };
    const runningAppIds = new Set(this.options.appSessions()
      .filter((session) => typeof session.status !== "string" || session.status === "running")
      .map((session) => session.id));
    const providerSession = this.options.registry.all().find((session) => (
      session.id === item.id
      || (session.agent === item.agent && session.providerSessionId === item.providerSessionId)
    ));
    if (providerSession?.appSessionId && runningAppIds.has(providerSession.appSessionId)) {
      return AiSessionResumeResultSchema.parse({
        disposition: "already-open",
        aiSessionId: providerSession.id,
        providerSessionId: item.providerSessionId,
        appSessionId: providerSession.appSessionId,
        creationSource: item.creationSource,
      });
    }

    const previous = this.options.registry.get(item.id);
    const previousProvider = providerSession?.id === item.id ? undefined : providerSession;
    if (providerSession && providerSession.id !== item.id) this.options.registry.discard(providerSession.id);
    this.options.registry.restoreHistory({
      ...resumeItem,
      colorTags: previousProvider ? previousProvider.colorTags ?? [] : resumeItem.colorTags,
      pinned: previousProvider
        ? previousProvider.storyId === resumeItem.storyId && previousProvider.pinned === true
        : resumeItem.pinned === true,
    });
    try {
      if (item.creationSource === "ai-session") {
        if (!this.options.resumeProvider) throw new Error("Provider does not support direct AI session resume.");
        const storyAgentTools = this.options.resolveStoryAgentTools
          ? await this.options.resolveStoryAgentTools(item)
          : undefined;
        const actualModelSelection = await this.options.resumeProvider(resumeItem, storyAgentTools);
        if (requestedModelSelection && (!actualModelSelection
          || !sameAiSessionModelSelection(actualModelSelection, requestedModelSelection))) {
          throw new Error("Provider resumed the session with a different model selection.");
        }
        // Never drop the only resumable record of a session that the provider
        // (or convergence) did not actually keep active.
        if (!this.options.registry.get(item.id)) {
          throw new Error("Provider resume did not keep the AI session active.");
        }
        this.options.history.activate(item.id);
        return AiSessionResumeResultSchema.parse({
          disposition: "resumed",
          aiSessionId: item.id,
          providerSessionId: item.providerSessionId,
          creationSource: item.creationSource,
        });
      }
      const appSession = await this.options.startApp(item);
      if (!appSession?.id || (typeof appSession.status === "string" && appSession.status !== "running")) {
        throw new Error("Provider resume did not create a running app session.");
      }
      return AiSessionResumeResultSchema.parse({
        disposition: "resumed",
        aiSessionId: item.id,
        providerSessionId: item.providerSessionId,
        appSessionId: appSession.id,
        creationSource: item.creationSource,
      });
    } catch (error: unknown) {
      const original = error;
      try {
        if (!previous) this.options.registry.discard(item.id);
        else this.options.registry.restoreAuthority(previous);
        if (previousProvider) this.options.registry.restoreAuthority(previousProvider);
      } catch {
        // Rollback is best-effort. The original failure remains authoritative.
      }
      if (isAiSessionStorageFailure(original)) throw original;
      throw resumeError(
        "AI_SESSION_RESUME_UNAVAILABLE",
        original instanceof Error ? original.message : "Provider session could not be resumed.",
        409,
        original,
      );
    }
  }
}

function resumeError(code: string, message: string, statusCode: number, cause?: unknown) {
  return Object.assign(new Error(message), { code, statusCode, ...(cause === undefined ? {} : { cause }) });
}
