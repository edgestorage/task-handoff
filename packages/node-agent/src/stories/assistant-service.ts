import path from "node:path";
import {
  ASSISTANT_STORY_PROTOCOL_VERSION,
  ASSISTANT_STORY_TITLE,
  AssistantStoryChangedEventType,
  AssistantStorySchema,
  AssistantStorySnapshotSchema,
  AssistantStoryVisibilityInputSchema,
  AssistantStoryWorkspaceUpdateInputSchema,
  type AssistantStory,
  type AssistantStoryChangedEvent,
  type AssistantStorySnapshot,
  type AssistantStoryVisibilityInput,
  type AssistantStoryWorkspaceUpdateInput,
} from "@task-handoff/protocol/assistant-stories";
import { DEFAULT_STORY_AGENT_TOOL_POLICY } from "@task-handoff/protocol/story-agent-tools";
import { createId } from "@task-handoff/runtime-shared/persistence/store";
import { isAiSessionRootSession } from "@task-handoff/protocol/ai-sessions";
import type { NodeAgentState } from "../state.ts";
import { resolveInstanceFolder } from "../instances/instance-folder.ts";
import type { NodeAgentRepository } from "../persistence/repository.ts";
import type { Story } from "@task-handoff/protocol/stories";
import type { NodeStoryStore } from "./store.ts";
import { prepareAssistantWorkspace } from "../assistant-workspace.ts";

export type AssistantStoryInitializationResult =
  | { status: "already-initialized"; snapshot: AssistantStorySnapshot }
  | { status: "created"; snapshot: AssistantStorySnapshot }
  | { status: "recovered"; snapshot: AssistantStorySnapshot };

export type AssistantStoryExecutionPolicy = {
  storyId: string;
  nodeId: string;
  targetInstanceId: string;
  cwdFolderId: string;
  runtimeCwd: string;
  revision: number;
};

type AssistantStoryServiceOptions = {
  workspacePath: string;
  publish?: (event: AssistantStoryChangedEvent) => void;
};

/**
 * Owns the Node Agent-private default pointer and the assistant binding record.
 * Story content remains owned by NodeStoryStore; this service only mutates the
 * additive workspace/visibility record.
 */
export class AssistantStoryService {
  private readonly state: NodeAgentState;
  private readonly stories: NodeStoryStore;
  private readonly repository: NodeAgentRepository;
  private readonly workspacePath: string;
  private readonly publish?: (event: AssistantStoryChangedEvent) => void;
  private ready = false;
  private initializationError?: string;

  constructor(
    state: NodeAgentState,
    stories: NodeStoryStore,
    repository: NodeAgentRepository,
    options: AssistantStoryServiceOptions,
  ) {
    this.state = state;
    this.stories = stories;
    this.repository = repository;
    this.workspacePath = path.resolve(options.workspacePath);
    this.publish = options.publish;
  }

  status() {
    return { ready: this.ready, ...(this.initializationError ? { error: this.initializationError } : {}) };
  }

  async initialize(defaultInstanceId?: string): Promise<AssistantStoryInitializationResult> {
    try {
      const result = await this.ensureDefaultAssistant(defaultInstanceId);
      this.ready = true;
      this.initializationError = undefined;
      if (result.status !== "already-initialized") {
        const projected = await this.stories.get(result.snapshot.story.id);
        if (projected) this.stories.notifyCreated(projected);
        this.emit(result.snapshot.assistant, "created");
      }
      return result;
    } catch (error) {
      this.ready = false;
      this.initializationError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  async snapshot(): Promise<AssistantStorySnapshot> {
    this.assertReady();
    const pointer = await this.repository.assistantStories.getDefault();
    if (!pointer) throw assistantError("ASSISTANT_STORY_NOT_FOUND", "The default assistant is not available.", 404);
    const [story, assistant] = await Promise.all([
      this.stories.get(pointer.storyId),
      this.repository.assistantStories.get(pointer.storyId),
    ]);
    if (!story || !assistant) throw assistantError("ASSISTANT_STORY_NOT_FOUND", "The default assistant is not available.", 404);
    return AssistantStorySnapshotSchema.parse({
      protocolVersion: ASSISTANT_STORY_PROTOCOL_VERSION,
      nodeId: this.state.node.id,
      story,
      assistant: this.projectAssistant(assistant),
    });
  }

  async isAssistantStory(storyId: string) {
    return Boolean(await this.repository.assistantStories.get(storyId));
  }

  async assistantForStory(storyId: string) {
    const assistant = await this.repository.assistantStories.get(storyId);
    return assistant ? this.projectAssistant(assistant) : undefined;
  }

  async assistantStoryIds() {
    return new Set((await this.repository.assistantStories.list()).map((assistant) => assistant.storyId));
  }

  async updateWorkspace(input: AssistantStoryWorkspaceUpdateInput): Promise<AssistantStorySnapshot> {
    this.assertReady();
    const parsed = AssistantStoryWorkspaceUpdateInputSchema.parse(input);
    const result = await this.repository.transaction(async (repository) => {
      const pointer = await repository.assistantStories.getDefault();
      if (!pointer) throw assistantError("ASSISTANT_STORY_NOT_FOUND", "The default assistant is not available.", 404);
      const assistant = await repository.assistantStories.get(pointer.storyId);
      if (!assistant) throw assistantError("ASSISTANT_STORY_NOT_FOUND", "The default assistant is not available.", 404);
      assertRevision(assistant, parsed.expectedRevision);
      if (parsed.cwdFolderId !== assistant.cwdFolderId) {
        throw assistantError("ASSISTANT_STORY_FOLDER_IMMUTABLE", "The default assistant working folder cannot be changed.", 409);
      }
      if (parsed.targetInstanceId === assistant.targetInstanceId) return { assistant, changed: false };
      const instance = this.state.requireInstance(parsed.targetInstanceId);
      if (instance.nodeId !== this.state.node.id) {
        throw assistantError("ASSISTANT_STORY_NODE_MISMATCH", "Assistant workspace must use an instance owned by this Node Agent.", 409);
      }
      const resolution = resolveInstanceFolder(this.state, instance, parsed.cwdFolderId);
      if (resolution.status !== "resolved") throw folderResolutionError(resolution.status);
      return {
        assistant: await repository.assistantStories.update(pointer.storyId, {
          targetInstanceId: instance.id,
          cwdFolderId: resolution.folderId,
          revision: assistant.revision + 1,
          updatedAt: new Date().toISOString(),
        }),
        changed: true,
      };
    });
    if (!result.assistant) throw assistantError("ASSISTANT_STORY_NOT_FOUND", "The default assistant is not available.", 404);
    if (result.changed) this.emit(result.assistant, "workspace-updated");
    return await this.snapshot();
  }

  async hide(input: AssistantStoryVisibilityInput): Promise<AssistantStorySnapshot> {
    return this.setHidden(true, input);
  }

  async show(input: AssistantStoryVisibilityInput): Promise<AssistantStorySnapshot> {
    return this.setHidden(false, input);
  }

  async executionPolicy(storyId: string, instanceId: string): Promise<AssistantStoryExecutionPolicy | undefined> {
    const assistant = await this.repository.assistantStories.get(storyId);
    if (!assistant) return undefined;
    if (assistant.targetInstanceId !== instanceId) {
      throw assistantError("ASSISTANT_STORY_INSTANCE_CONFLICT", "Assistant content is bound to a different instance.", 409);
    }
    const instance = this.state.requireInstance(instanceId);
    const resolution = resolveInstanceFolder(this.state, instance, assistant.cwdFolderId);
    if (resolution.status !== "resolved") throw folderResolutionError(resolution.status);
    return {
      storyId,
      nodeId: this.state.node.id,
      targetInstanceId: assistant.targetInstanceId,
      cwdFolderId: assistant.cwdFolderId,
      runtimeCwd: resolution.runtimePath,
      revision: assistant.revision,
    };
  }

  async assertSessionAssociation(input: { storyId: string; instanceId: string; sessionId: string }) {
    const policy = await this.executionPolicy(input.storyId, input.instanceId);
    if (!policy) return;
    const instance = this.state.requireInstance(input.instanceId);
    const session = instance.aiSessions.sessions.find((candidate) => candidate.id === input.sessionId && isAiSessionRootSession(candidate));
    if (!session) throw assistantError("ASSISTANT_STORY_SESSION_NOT_FOUND", "AI Session was not found in the authoritative instance snapshot.", 404);
    if (session.cwdFolderId !== policy.cwdFolderId || (session.cwd !== undefined && path.resolve(session.cwd) !== path.resolve(policy.runtimeCwd))) {
      throw assistantError("ASSISTANT_STORY_SESSION_CONFLICT", "AI Session workspace does not match the assistant binding.", 409);
    }
  }

  assertActionCompatible(storyId: string, action: { targetInstanceId?: string; sessionPreset?: { cwdFolderId?: string; gitSelection?: unknown; workspaceSelection?: unknown } }, assistant?: AssistantStory) {
    if (!assistant) return;
    if (action.targetInstanceId && action.targetInstanceId !== assistant.targetInstanceId) {
      throw assistantError("ASSISTANT_STORY_ACTION_INSTANCE_CONFLICT", "Assistant Action target must match the assistant instance.", 409);
    }
    if (action.sessionPreset?.workspaceSelection || action.sessionPreset?.gitSelection) {
      throw assistantError("ASSISTANT_STORY_WORKTREE_UNSUPPORTED", "Assistant Actions cannot select a worktree workspace.", 409);
    }
    if (action.sessionPreset?.cwdFolderId && action.sessionPreset.cwdFolderId !== assistant.cwdFolderId) {
      throw assistantError("ASSISTANT_STORY_ACTION_FOLDER_CONFLICT", "Assistant Action working folder must match the assistant binding.", 409);
    }
  }

  private async ensureDefaultAssistant(defaultInstanceId?: string): Promise<AssistantStoryInitializationResult> {
    const pointer = await this.repository.assistantStories.getDefault();
    const currentStory = pointer ? await this.repository.stories.get(pointer.storyId) : undefined;
    const currentAssistant = pointer && currentStory ? await this.repository.assistantStories.get(pointer.storyId) : undefined;
    if (pointer && currentStory && currentAssistant) {
      if (currentStory.title !== ASSISTANT_STORY_TITLE) {
        await this.repository.stories.update(currentStory.id, { title: ASSISTANT_STORY_TITLE, updatedAt: new Date().toISOString() });
      }
      return {
        status: "already-initialized",
        snapshot: AssistantStorySnapshotSchema.parse({
          protocolVersion: ASSISTANT_STORY_PROTOCOL_VERSION,
          nodeId: this.state.node.id,
          story: (await this.stories.get(currentStory.id))!,
          assistant: this.projectAssistant(currentAssistant),
        }),
      };
    }

    const instance = this.resolveDefaultInstance(defaultInstanceId);
    const folder = await this.ensureAssistantFolder();
    const timestamp = new Date().toISOString();
    const recovered = Boolean(pointer);
    const result = await this.repository.transaction(async (repository) => {
      const storyId = currentStory?.id || createId("story");
      const storyRecord = currentStory || await repository.stories.insert({
        id: storyId,
        title: ASSISTANT_STORY_TITLE,
        description: "Your Node-local assistant.",
        createdAt: timestamp,
        updatedAt: timestamp,
        maxIdleAiSessions: 5,
        nextDocumentSequence: 1,
        agentToolsContent: DEFAULT_STORY_AGENT_TOOL_POLICY.content,
        agentToolsActions: DEFAULT_STORY_AGENT_TOOL_POLICY.actions,
        agentToolsAutomations: DEFAULT_STORY_AGENT_TOOL_POLICY.automations,
        agentToolsAiSessions: DEFAULT_STORY_AGENT_TOOL_POLICY.aiSessions,
        agentToolsDecisions: DEFAULT_STORY_AGENT_TOOL_POLICY.decisions,
      });
      if (storyRecord.title !== ASSISTANT_STORY_TITLE) {
        await repository.stories.update(storyRecord.id, { title: ASSISTANT_STORY_TITLE, updatedAt: timestamp });
      }
      const assistant = currentAssistant || await repository.assistantStories.insert({
        storyId: storyRecord.id,
        targetInstanceId: instance.id,
        cwdFolderId: folder.id,
        revision: 1,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      await repository.assistantStories.putDefault({
        singletonKey: 1,
        storyId: storyRecord.id,
        createdAt: pointer?.createdAt || timestamp,
        updatedAt: timestamp,
      });
      return { storyRecord, assistant };
    });
    const story = await this.stories.get(result.storyRecord.id);
    if (!story) throw assistantError("ASSISTANT_STORY_NOT_FOUND", "The default assistant Story could not be read after creation.", 500);
    return {
      status: recovered ? "recovered" : "created",
      snapshot: AssistantStorySnapshotSchema.parse({
        protocolVersion: ASSISTANT_STORY_PROTOCOL_VERSION,
        nodeId: this.state.node.id,
        story,
        assistant: this.projectAssistant(result.assistant),
      }),
    };
  }

  private resolveDefaultInstance(defaultInstanceId?: string) {
    if (defaultInstanceId) {
      const instance = this.state.requireInstance(defaultInstanceId);
      if (instance.nodeId !== this.state.node.id) throw assistantError("ASSISTANT_STORY_NODE_MISMATCH", "Default assistant instance belongs to another Node Agent.", 409);
      return instance;
    }
    const localInstance = this.state.listInstances().find((instance) => this.state.requireRuntime(instance.runtimeId).type === "local");
    if (!localInstance) throw assistantError("ASSISTANT_STORY_DEFAULT_INSTANCE_UNAVAILABLE", "The default Local Runtime instance is unavailable.", 503);
    return localInstance;
  }

  private async ensureAssistantFolder() {
    const folderPath = prepareAssistantWorkspace(this.workspacePath);
    const existing = this.state.listLocalFolders().find((folder) => path.resolve(folder.path) === folderPath);
    if (existing) return existing;
    try {
      return this.state.createLocalFolder({ name: ASSISTANT_STORY_TITLE, path: folderPath, labels: {} });
    } catch (error) {
      const folderId = (error as { details?: { folderId?: unknown } })?.details?.folderId;
      const raced = typeof folderId === "string" ? this.state.resolveLocalFolder(folderId) : undefined;
      if (raced) return raced;
      throw error;
    }
  }

  private async setHidden(hidden: boolean, input: AssistantStoryVisibilityInput): Promise<AssistantStorySnapshot> {
    this.assertReady();
    const parsed = AssistantStoryVisibilityInputSchema.parse(input);
    const result = await this.repository.transaction(async (repository) => {
      const pointer = await repository.assistantStories.getDefault();
      if (!pointer) throw assistantError("ASSISTANT_STORY_NOT_FOUND", "The default assistant is not available.", 404);
      const current = await repository.assistantStories.get(pointer.storyId);
      if (!current) throw assistantError("ASSISTANT_STORY_NOT_FOUND", "The default assistant is not available.", 404);
      assertRevision(current, parsed.expectedRevision);
      if (Boolean(current.hiddenAt) === hidden) return { assistant: current, changed: false };
      const timestamp = new Date().toISOString();
      return {
        assistant: await repository.assistantStories.update(pointer.storyId, {
          hiddenAt: hidden ? timestamp : null,
          revision: current.revision + 1,
          updatedAt: timestamp,
        }),
        changed: true,
      };
    });
    if (!result.assistant) throw assistantError("ASSISTANT_STORY_NOT_FOUND", "The default assistant is not available.", 404);
    if (result.changed) this.emit(result.assistant, hidden ? "hidden" : "shown");
    return await this.snapshot();
  }

  private emit(assistant: Pick<AssistantStory, "storyId" | "revision">, change: AssistantStoryChangedEvent["change"] | undefined) {
    if (!change) return;
    this.publish?.({ storyId: assistant.storyId, nodeId: this.state.node.id, change, revision: assistant.revision });
  }

  private projectAssistant(assistant: {
    storyId: string;
    targetInstanceId: string;
    cwdFolderId: string;
    hiddenAt: string | null;
    revision: number;
    createdAt: string;
    updatedAt: string;
  }) {
    return AssistantStorySchema.parse({
      storyId: assistant.storyId,
      targetInstanceId: assistant.targetInstanceId,
      cwdFolderId: assistant.cwdFolderId,
      ...(assistant.hiddenAt ? { hiddenAt: assistant.hiddenAt } : {}),
      revision: assistant.revision,
      createdAt: assistant.createdAt,
      updatedAt: assistant.updatedAt,
    });
  }

  private assertReady() {
    if (this.ready) return;
    throw assistantError(
      "ASSISTANT_STORY_UNAVAILABLE",
      this.initializationError ? `The default assistant is unavailable: ${this.initializationError}` : "The default assistant is not initialized.",
      503,
    );
  }
}

function assertRevision(assistant: { revision: number }, expectedRevision: number) {
  if (assistant.revision === expectedRevision) return;
  throw assistantError("ASSISTANT_STORY_REVISION_CONFLICT", "The assistant changed since it was read.", 409, {
    currentRevision: assistant.revision,
  });
}

function folderResolutionError(status: "unknown-folder" | "unsupported-source" | "outside-workspace") {
  if (status === "unknown-folder") return assistantError("NODE_LOCAL_FOLDER_NOT_FOUND", "Assistant working folder was not found.", 404);
  if (status === "unsupported-source") return assistantError("ASSISTANT_STORY_CWD_UNAVAILABLE", "Assistant working folder is unavailable for this instance source.", 409);
  return assistantError("ASSISTANT_STORY_CWD_OUTSIDE_WORKSPACE", "Assistant working folder is outside the instance workspace.", 409);
}

function assistantError(code: string, message: string, statusCode: number, details?: unknown) {
  return Object.assign(new Error(message), { code, statusCode, ...(details === undefined ? {} : { details }) });
}
