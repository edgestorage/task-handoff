import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  STORY_DEFAULT_MAX_FILE_BYTES,
  StoryContentGetInputSchema,
  StoryContentSetInputSchema,
  StoryPathSchema,
} from "@task-handoff/protocol/stories";
import type { AiSessionStatus } from "@task-handoff/protocol/ai-sessions";
import type { NodeAgentRegistrationClient } from "./node-agent-client.ts";
import { AgentInvocationToolInputSchema } from "@task-handoff/protocol/agent-invocation-tools";
import {
  StoryAgentContentGetResultSchema,
  StoryAgentContentListInputSchema,
  StoryAgentContentListResultSchema,
  StoryAgentContentSetResultSchema,
  StoryAgentMiniAppCreateInputSchema,
  StoryAgentMiniAppListInputSchema,
  StoryAgentMiniAppUpdateInputSchema,
  StoryAgentToolNameSchema,
  isStoryAgentMiniAppToolName,
  storyAgentPagination,
  storyAgentMiniAppUpdateHasSource,
} from "@task-handoff/protocol/story-agent-tools";

function storyToolError(code: string, message: string, statusCode = 400) {
  return Object.assign(new Error(message), { code, statusCode });
}

function workspaceRoot(session: AiSessionStatus) {
  if (!session.cwd) throw storyToolError("AI_SESSION_WORKSPACE_REQUIRED", "AI Session has no workspace.", 409);
  const root = fs.realpathSync(session.cwd);
  if (!fs.lstatSync(root).isDirectory()) throw storyToolError("AI_SESSION_WORKSPACE_INVALID", "AI Session workspace is not a directory.", 409);
  return root;
}

function requireWithinWorkspace(session: AiSessionStatus, candidate: string, mustExist = false) {
  const root = workspaceRoot(session);
  const lexicalTarget = path.resolve(candidate);
  let existing = lexicalTarget;
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  const canonicalBase = fs.realpathSync(existing);
  const target = mustExist ? fs.realpathSync(lexicalTarget) : path.resolve(canonicalBase, path.relative(existing, lexicalTarget));
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw storyToolError("STORY_RUNTIME_PATH_OUTSIDE_WORKSPACE", "Story runtime path is outside the AI Session workspace.", 403);
  }
  if (fs.existsSync(lexicalTarget) && fs.lstatSync(lexicalTarget).isSymbolicLink()) {
    throw storyToolError("STORY_RUNTIME_PATH_SYMLINK", "Story runtime path must not be a symbolic link.", 403);
  }
  return target;
}

function requireMiniAppWorkspacePath(session: AiSessionStatus, candidate: string) {
  const resolved = path.isAbsolute(candidate) ? candidate : path.resolve(workspaceRoot(session), candidate);
  return requireWithinWorkspace(session, resolved, true);
}

export class StoryAgentToolService {
  private readonly nodeAgent: NodeAgentRegistrationClient;
  private readonly memberForSession?: (sessionId: string) => { runId: string; memberId: string } | undefined;

  constructor(
    nodeAgent: NodeAgentRegistrationClient,
    memberForSession?: (sessionId: string) => { runId: string; memberId: string } | undefined,
  ) {
    this.nodeAgent = nodeAgent;
    this.memberForSession = memberForSession;
  }

  async list(session: AiSessionStatus, page = 1, pageSize = 20) {
    this.requireStory(session);
    const result = await this.nodeAgent.listStoryContent(session.id, page, pageSize);
    return StoryAgentContentListResultSchema.parse({
      documents: result.documents,
      pagination: storyAgentPagination(result.pagination.totalItems, page, pageSize),
    });
  }

  async invoke(session: AiSessionStatus, tool: string, value: unknown, signal?: AbortSignal) {
    if (tool === "agent_run") {
      throw storyToolError("AGENT_INVOCATION_IDENTITY_REQUIRED", "Agent invocation requires a provider-owned call identity.", 400);
    }
    if (tool === "story_list_content") {
      const { page, pageSize } = StoryAgentContentListInputSchema.parse(value ?? {});
      return this.list(session, page, pageSize);
    }
    if (tool === "story_get_content") return this.get(session, value, signal);
    if (tool === "story_set_content") return this.set(session, value, signal);
    if (isStoryAgentMiniAppToolName(tool)) {
      this.requireNodeAgent();
      if (tool === "mini_app_list") {
        const input = StoryAgentMiniAppListInputSchema.parse(value ?? {});
        return this.nodeAgent.invokeStoryAgentTool(session.id, tool, input);
      }
      if (tool === "mini_app_create") {
        const input = StoryAgentMiniAppCreateInputSchema.parse(value ?? {});
        return this.nodeAgent.invokeStoryAgentTool(session.id, tool, {
          ...input,
          frontendPath: requireMiniAppWorkspacePath(session, input.frontendPath),
          ...(input.instancePath ? { instancePath: requireMiniAppWorkspacePath(session, input.instancePath) } : {}),
        });
      }
      const input = StoryAgentMiniAppUpdateInputSchema.parse(value ?? {});
      if (!storyAgentMiniAppUpdateHasSource(input)) {
        throw storyToolError("MINI_APP_UPDATE_EMPTY", "At least one package source must be provided.");
      }
      return this.nodeAgent.invokeStoryAgentTool(session.id, tool, {
        appId: input.appId,
        expectedRevision: input.expectedRevision,
        ...(input.frontendPath !== undefined ? { frontendPath: requireMiniAppWorkspacePath(session, input.frontendPath) } : {}),
        ...(input.instancePath !== undefined
          ? { instancePath: input.instancePath === null ? null : requireMiniAppWorkspacePath(session, input.instancePath) }
          : {}),
      });
    }
    const name = StoryAgentToolNameSchema.parse(tool);
    this.requireStory(session);
    return this.nodeAgent.invokeStoryAgentTool(session.id, name, value);
  }

  async invokeAgentRun(session: AiSessionStatus, value: unknown, clientRequestId: string) {
    const input = AgentInvocationToolInputSchema.parse(value);
    const member = this.memberForSession?.(session.id);
    if (member) return this.nodeAgent.invokeAgentRunForMember(member.runId, member.memberId, session.id, clientRequestId, input);
    this.requireStory(session);
    return this.nodeAgent.invokeAgentRun(session.id, clientRequestId, input);
  }

  async get(session: AiSessionStatus, value: unknown, signal?: AbortSignal) {
    this.requireStory(session);
    const input = StoryContentGetInputSchema.parse(value);
    const destination = requireWithinWorkspace(session, input.destinationPath);
    fs.mkdirSync(destination, { recursive: true });
    const items: Array<Record<string, unknown>> = [];
    for (const storyPath of input.storyPaths) {
      try {
        const target = requireWithinWorkspace(session, path.join(destination, ...StoryPathSchema.parse(storyPath).split("/")));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const temporary = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
        const downloaded = await this.nodeAgent.downloadStoryContent(session.id, storyPath, signal);
        try {
          await pipeline(Readable.fromWeb(downloaded.body as never), fs.createWriteStream(temporary, { mode: 0o600 }));
          fs.renameSync(temporary, target);
        } catch (error) {
          fs.rmSync(temporary, { force: true });
          throw error;
        }
        items.push({ storyPath, path: target, revision: downloaded.revision });
      } catch (error) {
        items.push({ storyPath, error: {
          code: typeof error === "object" && error && "code" in error ? String(error.code) : "STORY_CONTENT_GET_FAILED",
          message: error instanceof Error ? error.message : String(error),
        } });
      }
    }
    return StoryAgentContentGetResultSchema.parse({ items });
  }

  async set(session: AiSessionStatus, value: unknown, signal?: AbortSignal) {
    this.requireStory(session);
    const input = StoryContentSetInputSchema.parse(value);
    const sourcePath = requireWithinWorkspace(session, input.sourcePath, true);
    const stat = fs.lstatSync(sourcePath);
    if (stat.isSymbolicLink() || !stat.isFile()) throw storyToolError("STORY_SOURCE_NOT_FILE", "Story source must be a regular file.");
    if (stat.size > STORY_DEFAULT_MAX_FILE_BYTES) throw storyToolError("STORY_FILE_TOO_LARGE", "Story source exceeds the node limit.", 413);
    return StoryAgentContentSetResultSchema.parse(await this.nodeAgent.uploadStoryContent(session.id, {
      storyPath: input.storyPath,
      title: input.title,
      expectedRevision: input.expectedRevision,
      body: Readable.toWeb(fs.createReadStream(sourcePath)) as BodyInit,
      size: stat.size,
      signal,
    }));
  }

  private requireStory(session: AiSessionStatus) {
    if (!session.storyId) throw storyToolError("STORY_CONTEXT_REQUIRED", "AI Session is not assigned to a Story.", 409);
    this.requireNodeAgent();
  }

  private requireNodeAgent() {
    if (!this.nodeAgent.enabled()) throw storyToolError("STORY_NODE_AGENT_REQUIRED", "Story tools require a managed controlled instance.", 409);
  }
}
