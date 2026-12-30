import { modelSelectionForInstance, type ControlledInstance } from "@task-handoff/protocol/control-plane";
import { AI_SESSION_SENDER_CONTROL_PLANE_HEADER } from "@task-handoff/protocol/ai-sessions";
import { StoryAutomationInstanceCreateInputSchema, StoryAutomationInstanceCreateResultSchema } from "@task-handoff/protocol/story-automation-instance";
import type { z } from "zod";
import { StoryActionRunResultSchema } from "@task-handoff/protocol/stories";
import type { NodeAgentState } from "../state.ts";
import { resolveInstanceFolder } from "../instances/instance-folder.ts";
import type { StoryAutomationExecutionInput } from "./automation-store.ts";
import type { NodeStoryStore, StoryAutomationContext } from "./store.ts";
import type { AssistantStoryService } from "./assistant-service.ts";

export class StoryActionExecutionService {
  private readonly state: NodeAgentState;
  private readonly stories: NodeStoryStore;
  private readonly fetchImpl: typeof fetch;
  private readonly resolveInstanceWeb: (instance: ControlledInstance) => Promise<string>;
  private readonly assistantStories?: AssistantStoryService;

  constructor(
    state: NodeAgentState,
    stories: NodeStoryStore,
    fetchImpl: typeof fetch,
    resolveInstanceWeb: (instance: ControlledInstance) => Promise<string>,
    assistantStories?: AssistantStoryService,
  ) {
    this.state = state;
    this.stories = stories;
    this.fetchImpl = fetchImpl;
    this.resolveInstanceWeb = resolveInstanceWeb;
    this.assistantStories = assistantStories;
  }

  async resolve(storyId: string, actionId: string, storyOverride?: StoryAutomationContext): Promise<StoryAutomationExecutionInput> {
    const story = storyOverride?.id === storyId ? storyOverride : await this.stories.automationContext(storyId);
    if (!story) throw actionError("STORY_NOT_FOUND", "Story was not found.", 404);
    if (story.archivedAt) throw actionError("STORY_ARCHIVED", "Archived Story Action cannot run.", 409);
    const action = story.actions.find((candidate) => candidate.id === actionId);
    if (!action) throw actionError("STORY_ACTION_NOT_FOUND", "Story Action was not found.", 404);
    const assistant = await this.assistantStories?.assistantForStory(story.id);
    if (assistant) {
      if (action.targetInstanceId && action.targetInstanceId !== assistant.targetInstanceId) {
        throw actionError("ASSISTANT_STORY_ACTION_INSTANCE_CONFLICT", "Assistant Action target must match the assistant instance.", 409);
      }
      if (action.sessionPreset?.gitSelection || action.sessionPreset?.workspaceSelection) {
        throw actionError("ASSISTANT_STORY_WORKTREE_UNSUPPORTED", "Assistant Actions cannot select a worktree workspace.", 409);
      }
      if (action.sessionPreset?.cwdFolderId && action.sessionPreset.cwdFolderId !== assistant.cwdFolderId) {
        throw actionError("ASSISTANT_STORY_ACTION_FOLDER_CONFLICT", "Assistant Action working folder must match the assistant binding.", 409);
      }
      const policy = await this.assistantStories!.executionPolicy(story.id, assistant.targetInstanceId);
      if (!policy) throw actionError("ASSISTANT_STORY_NOT_FOUND", "Assistant workspace binding was not found.", 404);
      return {
        storyId: story.id,
        actionId: action.id,
        targetInstanceId: assistant.targetInstanceId,
        prompt: action.promptTemplate,
        sessionPreset: {
          ...action.sessionPreset,
          cwdFolderId: assistant.cwdFolderId,
          gitSelection: undefined,
          workspaceSelection: undefined,
        },
        cwd: policy.runtimeCwd,
      };
    }
    // Compatibility for v0.0.32: historical Actions remain readable but cannot
    // execute or back an Automation until the user saves an explicit target.
    if (!action.targetInstanceId) throw actionError("STORY_ACTION_TARGET_REQUIRED", "Story Action requires a target instance.", 409);
    const instance = this.state.requireInstance(action.targetInstanceId);
    if (instance.nodeId !== this.state.node.id) throw actionError("STORY_NODE_MISMATCH", "Story Action target belongs to another node.", 409);
    return {
      storyId: story.id,
      actionId: action.id,
      targetInstanceId: instance.id,
      prompt: action.promptTemplate,
      sessionPreset: action.sessionPreset,
      cwd: this.runtimeCwd(instance, action.sessionPreset?.cwdFolderId),
    };
  }

  request(input: StoryAutomationExecutionInput, clientRequestId: string, reuseSessionId?: string) {
    const preset = input.sessionPreset;
    return StoryAutomationInstanceCreateInputSchema.parse({
      agent: preset?.agent || "codex",
      cwd: { type: "runtime-path", path: input.cwd },
      cwdFolderId: preset?.cwdFolderId,
      gitSelection: preset?.gitSelection,
      workspaceSelection: preset?.workspaceSelection,
      message: input.prompt,
      permissionMode: preset?.permissionMode || "ask",
      clientRequestId,
      modelSelection: preset?.modelSelection,
      reasoningEffort: preset?.reasoningEffort,
      storyId: input.storyId,
      ...(reuseSessionId && input.reuseWhenBusy ? { reuseSession: { id: reuseSessionId, whenBusy: input.reuseWhenBusy } } : {}),
    });
  }

  async dispatch(input: StoryAutomationExecutionInput, clientRequestId: string, senderControlPlaneId?: string, reuseSessionId?: string) {
    const instance = this.state.requireInstance(input.targetInstanceId);
    if (!instance.registrationToken) throw actionError("STORY_ACTION_INSTANCE_CREDENTIAL_MISSING", "Target instance has no registration credential.", 503);
    const request = this.request(input, clientRequestId, reuseSessionId);
    // An instance that predates the stable-identity split rejects the additive
    // field; drop it and let that instance resolve from its own catalog.
    const body = request.modelSelection
      ? { ...request, modelSelection: modelSelectionForInstance(instance.capabilities, request.agent, request.modelSelection) }
      : request;
    let response: Response;
    try {
      response = await this.fetchImpl(`${await this.resolveInstanceWeb(instance)}/api/internal/node-agent/story-automation/ai-sessions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${instance.registrationToken}`,
          ...(senderControlPlaneId ? { [AI_SESSION_SENDER_CONTROL_PLANE_HEADER]: senderControlPlaneId } : {}),
        },
        body: JSON.stringify(body),
      });
    } catch (cause) {
      throw actionError("STORY_ACTION_DISPATCH_UNAVAILABLE", "Target instance is temporarily unavailable.", 503, cause, true);
    }
    const payload = await response.json().catch(() => ({})) as { data?: unknown; error?: { code?: string; message?: string } };
    if (!response.ok) throw actionError(payload.error?.code || "STORY_ACTION_DISPATCH_FAILED", payload.error?.message || `Target instance returned HTTP ${response.status}.`, response.status);
    return StoryAutomationInstanceCreateResultSchema.parse(payload.data);
  }

  async run(storyId: string, actionId: string, clientRequestId: string, senderControlPlaneId?: string): Promise<z.infer<typeof StoryActionRunResultSchema>> {
    const input = await this.resolve(storyId, actionId);
    const result = await this.dispatch(input, clientRequestId, senderControlPlaneId);
    return { targetInstanceId: input.targetInstanceId, aiSessionId: result.aiSessionId };
  }

  private runtimeCwd(instance: ControlledInstance, cwdFolderId?: string) {
    if (!cwdFolderId) return instance.runtime.workspacePath || instance.workspace.path || "/workspace";
    const resolution = resolveInstanceFolder(this.state, instance, cwdFolderId);
    if (resolution.status === "unknown-folder") throw actionError("NODE_LOCAL_FOLDER_NOT_FOUND", "Story Action working folder was not found.", 404);
    if (resolution.status === "unsupported-source") throw actionError("AI_SESSION_CWD_UNAVAILABLE", "Working folder is unavailable for this instance source.", 409);
    if (resolution.status === "outside-workspace") throw actionError("AI_SESSION_CWD_OUTSIDE_WORKSPACE", "Working folder is outside the instance workspace.", 409);
    return resolution.runtimePath;
  }
}

function actionError(code: string, message: string, statusCode: number, cause?: unknown, retryable = false) {
  return Object.assign(new Error(message), { code, statusCode, retryable, ...(cause === undefined ? {} : { cause }) });
}
