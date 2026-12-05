import crypto from "node:crypto";
import type {
  AiSessionLineage,
  AiSessionSideChatCreateInput,
  AiSessionSideChatCreateResult,
  AiSessionSideChatDeleteResult,
  AiSessionSideChatList,
  AiSessionSideChatSummary,
  AiSessionStatus,
} from "@task-handoff/protocol/ai-sessions";
import {
  AiSessionSideChatCreateResultSchema,
  AiSessionSideChatDeleteResultSchema,
  AiSessionSideChatListSchema,
  AiSessionSideChatSummarySchema,
  aiSessionSideChatParentProviderSessionId,
  isAiSessionRootSession,
  isAiSessionSideChat,
} from "@task-handoff/protocol/ai-sessions";
import type { AiSessionAgentToolName } from "@task-handoff/protocol/ai-session-agent-tools";
import { aiSessionControlError, type AiSessionController } from "./ai-session-control";
import type { AiSessionRegistry } from "./ai-session-registry";

type SideChatOperation = {
  clientRequestId: string;
  parentSessionId: string;
  fingerprint: string;
  providerSessionId?: string;
  aiSessionId?: string;
  result?: AiSessionSideChatCreateResult;
};

export type AiSessionSideChatCoordinatorOptions = {
  registry: AiSessionRegistry;
  controller: AiSessionController;
  closeSideChat: (aiSessionId: string) => Promise<unknown>;
  ensureProvider?: (agent: string) => void | Promise<void>;
  resolveStoryAgentTools?: (source: AiSessionStatus) => Promise<AiSessionAgentToolName[]>;
  materializationTimeoutMs?: number;
  onDiagnostic?: (diagnostic: Record<string, unknown>) => void;
};

/**
 * Owns the process-local lifecycle of ephemeral Story side chats. Nothing in
 * this coordinator is durable: a restart intentionally drops both idempotency
 * fingerprints and the ability to recover a side-chat tab.
 */
export class AiSessionSideChatCoordinator {
  private readonly operations = new Map<string, SideChatOperation>();
  private readonly pending = new Map<string, Promise<AiSessionSideChatCreateResult>>();

  constructor(private readonly options: AiSessionSideChatCoordinatorOptions) {}

  create(parentSessionId: string, input: AiSessionSideChatCreateInput): Promise<AiSessionSideChatCreateResult> {
    const fingerprint = sideChatFingerprint(parentSessionId, input.clientRequestId);
    let restored = this.operations.get(input.clientRequestId);
    if (restored) {
      if (restored.fingerprint !== fingerprint) {
        throw aiSessionControlError(
          "AI_SESSION_SIDE_CHAT_IDEMPOTENCY_CONFLICT",
          "The client request ID was already used with a different side-chat parent.",
          409,
        );
      }
      if (restored.result) {
        const projected = this.options.registry.get(restored.result.aiSessionId);
        if (projected && isAiSessionSideChat(projected)) {
          return Promise.resolve({ ...restored.result, disposition: "already-created" });
        }
        // The provider generation may have restarted since the successful
        // request, which drops the ephemeral thread and its registry record.
        this.operations.delete(input.clientRequestId);
        restored = undefined;
      }
    }
    const active = this.pending.get(input.clientRequestId);
    if (active) return active;
    const operation = restored || {
      clientRequestId: input.clientRequestId,
      parentSessionId,
      fingerprint,
    };
    this.operations.set(input.clientRequestId, operation);
    const promise = this.perform(operation).finally(() => {
      if (this.pending.get(input.clientRequestId) === promise) this.pending.delete(input.clientRequestId);
    });
    this.pending.set(input.clientRequestId, promise);
    return promise;
  }

  active(parentSessionId: string): AiSessionSideChatList {
    const parent = this.requireParent(parentSessionId);
    const items = this.options.registry.sideChatsForParent(parent.id)
      .map((session) => sideChatSummary(session, parent.id))
      .filter((summary): summary is AiSessionSideChatSummary => Boolean(summary));
    return AiSessionSideChatListSchema.parse({ items });
  }

  async delete(parentSessionId: string, sideChatSessionId: string): Promise<AiSessionSideChatDeleteResult> {
    const parent = this.requireParent(parentSessionId);
    const session = this.options.registry.get(sideChatSessionId);
    if (!session) {
      return AiSessionSideChatDeleteResultSchema.parse({
        disposition: "already-deleted",
        aiSessionId: sideChatSessionId,
        parentAiSessionId: parent.id,
      });
    }
    if (!belongsToParent(session, parent)) {
      throw aiSessionControlError("AI_SESSION_SIDE_CHAT_NOT_FOUND", "Side chat was not found for this parent session.", 404);
    }
    try {
      await this.options.closeSideChat(session.id);
    } catch (error: unknown) {
      throw aiSessionControlError(
        "AI_SESSION_SIDE_CHAT_DELETE_FAILED",
        error instanceof Error ? error.message : "The side chat could not be deleted.",
        409,
      );
    }
    this.forgetDeletedSession(session.id);
    return AiSessionSideChatDeleteResultSchema.parse({
      disposition: "deleted",
      aiSessionId: session.id,
      parentAiSessionId: parent.id,
    });
  }

  private forgetDeletedSession(sideChatSessionId: string) {
    for (const [clientRequestId, operation] of this.operations) {
      if (operation.aiSessionId === sideChatSessionId) this.operations.delete(clientRequestId);
    }
  }

  private async perform(operation: SideChatOperation): Promise<AiSessionSideChatCreateResult> {
    const parent = this.requireParent(operation.parentSessionId);
    if (!parent.providerSessionId || parent.actions?.sideChat?.ephemeral !== true) {
      throw aiSessionControlError(
        "AI_SESSION_SIDE_CHAT_UNSUPPORTED",
        "AI session does not support an ephemeral side chat.",
        409,
      );
    }
    await this.options.ensureProvider?.(parent.agent);
    const storyAgentTools = this.options.resolveStoryAgentTools
      ? await this.options.resolveStoryAgentTools(parent)
      : undefined;

    let providerSessionId = operation.providerSessionId;
    try {
      const created = await this.options.controller.forkSideChat(parent.id, { storyAgentTools });
      providerSessionId = created.providerSessionId.trim();
      operation.providerSessionId = providerSessionId;
      if (!providerSessionId || providerSessionId === parent.providerSessionId || created.lineage.kind !== "side-chat") {
        throw aiSessionControlError(
          "AI_SESSION_SIDE_CHAT_PROVIDER_UNAVAILABLE",
          "The provider returned an invalid side-chat identity.",
          502,
        );
      }

      let session = await this.waitForProjectedSession(parent, providerSessionId);
      if (!session) {
        throw aiSessionControlError(
          "AI_SESSION_SIDE_CHAT_PROJECTION_FAILED",
          "The ephemeral side chat was not projected into AI Session authority.",
          502,
        );
      }
      const expectedLineage: AiSessionLineage = {
        kind: "side-chat",
        parentProviderSessionId: parent.providerSessionId,
      };
      if (
        session.id === parent.id
        || session.creationSource !== "ai-session"
        || session.appSessionId
        || session.providerSessionId !== providerSessionId
        || session.lineage?.kind !== expectedLineage.kind
        || aiSessionSideChatParentProviderSessionId(session) !== expectedLineage.parentProviderSessionId
      ) {
        throw aiSessionControlError(
          "AI_SESSION_SIDE_CHAT_PROJECTION_FAILED",
          "The ephemeral side chat did not materialize with the expected parent lineage.",
          502,
        );
      }
      const patch: Partial<AiSessionStatus> = {};
      if (parent.storyId && session.storyId !== parent.storyId) patch.storyId = parent.storyId;
      if (parent.cwdFolderId && session.cwdFolderId !== parent.cwdFolderId) patch.cwdFolderId = parent.cwdFolderId;
      if (Object.keys(patch).length) session = this.options.registry.patch(session.id, patch) || session;

      const result = AiSessionSideChatCreateResultSchema.parse({
        disposition: "created",
        aiSessionId: session.id,
        providerSessionId,
        parentAiSessionId: parent.id,
      });
      operation.aiSessionId = session.id;
      operation.result = result;
      return result;
    } catch (error: unknown) {
      await this.compensate(parent, operation, providerSessionId, error);
      throw error;
    }
  }

  private requireParent(parentSessionId: string) {
    const parent = this.options.registry.get(parentSessionId);
    if (!parent || !isAiSessionRootSession(parent)) {
      throw aiSessionControlError(
        "AI_SESSION_SIDE_CHAT_PARENT_INVALID",
        "Side-chat parent must be an active root AI Session.",
        409,
      );
    }
    return parent;
  }

  private async waitForProjectedSession(parent: AiSessionStatus, providerSessionId: string) {
    const deadline = Date.now() + (this.options.materializationTimeoutMs ?? 5_000);
    do {
      const session = this.options.registry.getByProviderSessionId(parent.agent, providerSessionId);
      if (session) return session;
      await new Promise((resolve) => setTimeout(resolve, 25));
    } while (Date.now() < deadline);
    return undefined;
  }

  private async compensate(
    parent: AiSessionStatus,
    operation: SideChatOperation,
    providerSessionId: string | undefined,
    error: unknown,
  ) {
    const failures: string[] = [];
    const projected = providerSessionId
      ? this.options.registry.getByProviderSessionId(parent.agent, providerSessionId)
      : undefined;
    const provider = this.options.controller.provider(parent.agent);
    if (providerSessionId) {
      try {
        await provider.deleteSession?.(providerSessionId);
      } catch (cleanupError: unknown) {
        failures.push(cleanupError instanceof Error ? cleanupError.message : String(cleanupError));
      }
    }
    if (projected) {
      try {
        this.options.registry.discard(projected.id);
      } catch (cleanupError: unknown) {
        failures.push(cleanupError instanceof Error ? cleanupError.message : String(cleanupError));
      }
    }
    if (providerSessionId) {
      try {
        await provider.unsubscribeSession?.(providerSessionId);
      } catch (cleanupError: unknown) {
        failures.push(cleanupError instanceof Error ? cleanupError.message : String(cleanupError));
      }
    }
    this.operations.delete(operation.clientRequestId);
    try {
      this.options.onDiagnostic?.({
        code: "AI_SESSION_SIDE_CHAT_COMPENSATED",
        parentAiSessionId: parent.id,
        providerSessionId,
        aiSessionId: operation.aiSessionId,
        error: error instanceof Error ? error.message : String(error),
        cleanupFailures: failures,
      });
    } catch {
      // Diagnostics must never mask the original side-chat failure.
    }
  }
}

function sideChatFingerprint(parentSessionId: string, clientRequestId: string) {
  return crypto.createHash("sha256").update(JSON.stringify({ parentSessionId, clientRequestId })).digest("hex");
}

function belongsToParent(session: AiSessionStatus, parent: AiSessionStatus) {
  return isAiSessionSideChat(session)
    && session.agent === parent.agent
    && aiSessionSideChatParentProviderSessionId(session) === parent.providerSessionId;
}

function sideChatSummary(session: AiSessionStatus, parentAiSessionId: string) {
  const parsed = AiSessionSideChatSummarySchema.safeParse({
    aiSessionId: session.id,
    providerSessionId: session.providerSessionId,
    parentAiSessionId,
    ...(session.title?.trim() ? { title: session.title.trim() } : {}),
    status: session.status,
    updatedAt: session.updatedAt,
  });
  return parsed.success ? parsed.data : undefined;
}
