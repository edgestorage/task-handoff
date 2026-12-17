import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import fastifyStatic from "@fastify/static";
import { z } from "zod";
import type { AppRuntimeManager } from "@task-handoff/app-runtime/runtime";
import {
  aiSessionCreateRequestFingerprint,
  assertAiSessionCreateRequestFingerprint,
  WorkspaceMentionSource,
  type AiSessionCreateCoordinator,
  type AiSessionRegistry,
} from "@task-handoff/ai-session-runtime";
import {
  RepositoryCommitRequestSchema,
  RepositoryCheckoutBranchRequestSchema,
  RepositoryCreateBranchRequestSchema,
  RepositoryCreateFileRequestSchema,
  RepositoryCreateTrackingBranchRequestSchema,
  RepositoryCreateWorktreeRequestSchema,
  RepositoryCreateWorktreeAiSessionRequestSchema,
  RepositoryDeleteFileRequestSchema,
  RepositoryDiscardAllTrackedRequestSchema,
  RepositoryDiscardWorktreeRequestSchema,
  RepositoryDeleteBranchRequestSchema,
  RepositoryFetchRequestSchema,
  RepositoryPullRequestSchema,
  RepositoryPublishRequestSchema,
  RepositoryPushRequestSchema,
  RepositoryMoveWorktreePreflightRequestSchema,
  RepositoryMoveWorktreeRequestSchema,
  RepositoryRemoveWorktreeRequestSchema,
  RepositoryRenameFileRequestSchema,
  RepositoryStageRequestSchema,
  RepositoryStageHunkRequestSchema,
  RepositoryStartAiSessionRequestSchema,
  RepositoryUnstageRequestSchema,
  RepositoryAiSessionWorkspaceInspectSchema,
  RepositoryAiSessionWorkspaceCheckoutSchema,
  RepositoryAiSessionWorkspaceSchema,
  AiSessionWorkspaceMentionFileSearchInputSchema,
  RepositoryWorkspaceAiSessionCreateSchema,
  RepositoryWorkspaceAiSessionCreateRefSchema,
  RepositoryWriteFileRequestSchema,
} from "@task-handoff/protocol/repository";
import {
  AiSessionMessageAttachmentSchema,
  type AiSessionCreateResult,
  type AiSessionMessageAttachment,
} from "@task-handoff/protocol/ai-sessions";
import { addLineStats, RepositoryChangesService, RepositoryOperationError } from "./changes";
import { RepositoryBranchService } from "./branches";
import { RepositoryFileError, RepositoryFileService } from "./files";
import { RuntimeFileError, RuntimeFileService } from "./runtime-files";
import {
  RuntimeFileCreateRequestSchema,
  RuntimeFileDeleteRequestSchema,
  RuntimeFileRenameRequestSchema,
  RuntimeFileWriteRequestSchema,
} from "@task-handoff/protocol/runtime-files";
import { RepositorySessionResolver, type ResolvedRepository } from "./context";
import { RepositoryMutationQueue } from "./mutation-queue";
import { ManagedWorktreeRegistry, RepositoryWorktreeService } from "./worktrees";
import { aiSessionSenderControlPlaneId } from "../ai-session-sender.ts";

type RegisterRepositoryRoutesOptions = {
  appRuntime: AppRuntimeManager;
  aiSessions: AiSessionRegistry;
  aiSessionCreate: AiSessionCreateCoordinator;
  resolveStoryCreateAppendedPrompt?: (storyId?: string) => Promise<string | undefined>;
  managedWorktreesRoot: string;
  workspaceRoots: string[];
  workspaceMentions?: WorkspaceMentionSource;
};

const EmptyQuerySchema = z.object({});
const DirectoryQuerySchema = z.object({ path: z.string().max(4096).default("") });
const FileQuerySchema = z.object({ path: z.string().min(1).max(4096) });
const PathSearchQuerySchema = z.object({
  query: z.string().trim().min(1).max(256),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
const RuntimeDirectoryQuerySchema = z.object({ path: z.string().min(1).max(4096) });
const RuntimeSearchQuerySchema = z.object({
  path: z.string().min(1).max(4096),
  query: z.string().trim().min(1).max(256),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
const DiffQuerySchema = z.object({
  path: z.string().min(1).max(4096),
  scope: z.enum(["conflict", "staged", "unstaged", "untracked"]),
  byteLimit: z.coerce.number().int().min(1).max(2 * 1024 * 1024).default(512 * 1024),
  includeContext: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  contextLines: z.coerce.number().int().min(1).max(3_000).default(20),
});

export function registerRepositoryRoutes(app: FastifyInstance, options: RegisterRepositoryRoutesOptions) {
  const resolver = new RepositorySessionResolver({
    aiSession: (id) => options.aiSessions.get(id),
    appSession: (id) => options.appRuntime.getSession(id),
  });
  const registry = new ManagedWorktreeRegistry(options.managedWorktreesRoot);
  const queue = new RepositoryMutationQueue();
  const sessionInventory = {
    // Repository occupancy must consume the same bound session model published
    // by the instance API. Raw discovery history can outlive its closed app session.
    aiSessions: () => options.aiSessions.boundSnapshot(options.appRuntime.listSessions(), 10_000).sessions,
    appSessions: () => options.appRuntime.listSessions(),
  };
  const resolveFor = (kind: "ai-session" | "app-session", id: string) => () => kind === "ai-session" ? resolver.resolveAiSession(id) : resolver.resolveAppSession(id);
  const servicesFor = (kind: "ai-session" | "app-session", id: string) => {
    const resolve = resolveFor(kind, id);
    const worktrees = new RepositoryWorktreeService(resolve, registry, sessionInventory, options.workspaceRoots, queue);
    return {
      resolve,
      changes: new RepositoryChangesService(resolve, queue),
      worktrees,
      branches: new RepositoryBranchService(resolve, worktrees, queue),
    };
  };
  const servicesForWorkspace = (cwd: string) => {
    const resolve = () => resolver.resolveWorkspace(cwd);
    const worktrees = new RepositoryWorktreeService(resolve, registry, sessionInventory, options.workspaceRoots, queue);
    return {
      resolve,
      worktrees,
      branches: new RepositoryBranchService(resolve, worktrees, queue),
    };
  };
  const workspaceLaunches = new Map<string, { fingerprint: string; promise: Promise<AiSessionCreateResult> }>();
  const workspaceMentions = options.workspaceMentions || new WorkspaceMentionSource();

  const createAiSessionWorkspace = async (input: unknown, senderControlPlaneId?: string): Promise<AiSessionCreateResult> => {
    const referenced = RepositoryWorkspaceAiSessionCreateRefSchema.safeParse(input || {});
    const body = referenced.success ? referenced.data : RepositoryWorkspaceAiSessionCreateSchema.parse(input || {});
    const fingerprint = aiSessionCreateRequestFingerprint(body);
    const completed = options.aiSessionCreate.completedResult(body.clientRequestId, fingerprint);
    if (completed) return completed;
    const active = workspaceLaunches.get(body.clientRequestId);
    if (active) {
      assertAiSessionCreateRequestFingerprint(active.fingerprint, fingerprint);
      return await active.promise;
    }
    const cwd = authorizedWorkspaceCwd(body.cwd.path, options.workspaceRoots);
    const launch = createWorkspaceAiSession(servicesForWorkspace(cwd), options.aiSessionCreate, body, fingerprint, senderControlPlaneId, options.resolveStoryCreateAppendedPrompt, (durationMs) => {
      app.log.info({ traceId: body.clientRequestId, clientRequestId: body.clientRequestId, stage: "workspace-prepare", durationMs }, "ai-session.create.workspace");
    })
      .finally(() => workspaceLaunches.delete(body.clientRequestId));
    workspaceLaunches.set(body.clientRequestId, { fingerprint, promise: launch });
    return await launch;
  };

  app.post<{ Body: unknown }>("/api/repository/ai-session-workspace/inspect", async (request, reply) => {
    try {
      const body = RepositoryAiSessionWorkspaceInspectSchema.parse(request.body || {});
      const cwd = authorizedWorkspaceCwd(body.cwd.path, options.workspaceRoots);
      return { data: await inspectAiSessionWorkspace(servicesForWorkspace(cwd)) };
    } catch (error) { return sendRepositoryError(reply, error); }
  });

  app.post<{ Body: unknown }>("/api/repository/ai-session-workspace/checkout", async (request, reply) => {
    try {
      const body = RepositoryAiSessionWorkspaceCheckoutSchema.parse(request.body || {});
      const cwd = authorizedWorkspaceCwd(body.cwd.path, options.workspaceRoots);
      const services = servicesForWorkspace(cwd);
      const inspected = await inspectAiSessionWorkspace(services);
      const selected = inspected.branches.find((branch) => branch.name === body.branch);
      if (!selected || selected.kind !== "branch" || !selected.currentFolderSelectable) {
        throw new RepositoryOperationError("REPOSITORY_BRANCH_INVALID", "Selected local branch cannot be checked out in the current folder.", await services.resolve());
      }
      if (!selected.current) await services.branches.checkoutForAiSession(selected.name);
      return { data: await inspectAiSessionWorkspace(services) };
    } catch (error) { return sendRepositoryError(reply, error); }
  });

  app.post<{ Body: unknown }>("/api/repository/ai-session-workspace/mentions/files", async (request, reply) => {
    try {
      const body = AiSessionWorkspaceMentionFileSearchInputSchema.parse(request.body || {});
      const cwd = authorizedWorkspaceCwd(body.cwd.path, options.workspaceRoots);
      const services = servicesForWorkspace(cwd);
      const mentionCwd = await creationMentionWorkspaceCwd(services, cwd, body.workspaceSelection);
      return { data: await workspaceMentions.searchWorkspaceFiles(mentionCwd, body.query) };
    } catch (error) { return sendRepositoryError(reply, error); }
  });

  const WorkspaceRequestSchema = z.object({ cwd: RepositoryAiSessionWorkspaceInspectSchema.shape.cwd });
  const WorkspaceCreateWorktreeSchema = z.object({
    cwd: RepositoryAiSessionWorkspaceInspectSchema.shape.cwd,
    worktree: RepositoryCreateWorktreeRequestSchema,
  });
  const WorkspaceRemoveWorktreeSchema = z.object({
    cwd: RepositoryAiSessionWorkspaceInspectSchema.shape.cwd,
    removal: RepositoryRemoveWorktreeRequestSchema,
  });
  const WorkspaceMoveWorktreePreflightSchema = z.object({
    cwd: RepositoryAiSessionWorkspaceInspectSchema.shape.cwd,
    preflight: RepositoryMoveWorktreePreflightRequestSchema,
  });
  const WorkspaceMoveWorktreeSchema = z.object({
    cwd: RepositoryAiSessionWorkspaceInspectSchema.shape.cwd,
    move: RepositoryMoveWorktreeRequestSchema,
  });

  app.post<{ Body: unknown }>("/api/repository/workspace/worktrees/list", async (request, reply) => {
    try {
      const body = WorkspaceRequestSchema.parse(request.body || {});
      const cwd = authorizedWorkspaceCwd(body.cwd.path, options.workspaceRoots);
      return { data: await servicesForWorkspace(cwd).worktrees.list() };
    } catch (error) { return sendRepositoryError(reply, error); }
  });

  app.post<{ Body: unknown }>("/api/repository/workspace/worktrees", async (request, reply) => {
    try {
      const body = WorkspaceCreateWorktreeSchema.parse(request.body || {});
      const cwd = authorizedWorkspaceCwd(body.cwd.path, options.workspaceRoots);
      return { data: await servicesForWorkspace(cwd).worktrees.create(body.worktree) };
    } catch (error) { return sendRepositoryError(reply, error); }
  });

  app.post<{ Body: unknown }>("/api/repository/workspace/worktrees/remove", async (request, reply) => {
    try {
      const body = WorkspaceRemoveWorktreeSchema.parse(request.body || {});
      const cwd = authorizedWorkspaceCwd(body.cwd.path, options.workspaceRoots);
      return { data: await servicesForWorkspace(cwd).worktrees.remove(body.removal) };
    } catch (error) { return sendRepositoryError(reply, error); }
  });

  app.post<{ Body: unknown }>("/api/repository/workspace/worktrees/move-to-main/preflight", async (request, reply) => {
    try {
      const body = WorkspaceMoveWorktreePreflightSchema.parse(request.body || {});
      const cwd = authorizedWorkspaceCwd(body.cwd.path, options.workspaceRoots);
      return { data: await servicesForWorkspace(cwd).worktrees.moveToMainPreflight(body.preflight) };
    } catch (error) { return sendRepositoryError(reply, error); }
  });

  app.post<{ Body: unknown }>("/api/repository/workspace/worktrees/move-to-main", async (request, reply) => {
    try {
      const body = WorkspaceMoveWorktreeSchema.parse(request.body || {});
      const cwd = authorizedWorkspaceCwd(body.cwd.path, options.workspaceRoots);
      return { data: await servicesForWorkspace(cwd).worktrees.moveToMain(body.move) };
    } catch (error) { return sendRepositoryError(reply, error); }
  });

  app.post<{ Body: unknown }>("/api/repository/workspace/branches/list", async (request, reply) => {
    try {
      const body = WorkspaceRequestSchema.parse(request.body || {});
      const cwd = authorizedWorkspaceCwd(body.cwd.path, options.workspaceRoots);
      return { data: await servicesForWorkspace(cwd).branches.list() };
    } catch (error) { return sendRepositoryError(reply, error); }
  });

  app.post<{ Body: unknown }>("/api/repository/ai-session-workspace/create", async (request, reply) => {
    try {
      return { data: await createAiSessionWorkspace(request.body, aiSessionSenderControlPlaneId(request.headers)) };
    } catch (error) { return sendRepositoryError(reply, sanitizeAiSessionLaunchError(error)); }
  });

  // Reuse the static-file sender for streaming, HEAD and RFC byte ranges. The
  // repository service remains the authority for regular-file/path boundaries.
  app.register(async (contentRoutes) => {
    if (!contentRoutes.hasReplyDecorator("sendFile")) {
      await contentRoutes.register(fastifyStatic, { serve: false });
    }
    contentRoutes.addHook("onSend", async (_request, reply, payload) => {
      // Native PDF viewers are browser plugins and cannot run under CSP sandbox.
      // Other raw documents, including SVG/HTML, must not execute at our origin.
      if (String(reply.getHeader("content-type")).split(";", 1)[0] !== "application/pdf") {
        reply.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      }
      return payload;
    });
    for (const kind of ["ai-session", "app-session"] as const) {
      const segment = kind === "ai-session" ? "ai-sessions" : "apps/sessions";
      contentRoutes.get<{ Params: { id: string }; Querystring: unknown }>(`/api/${segment}/:id/repository/files/content`, async (request, reply) => {
        try {
          const query = FileQuerySchema.parse(request.query || {});
          const state = await requireWorkspace(servicesFor(kind, request.params.id).resolve);
          const absolutePath = repositoryFiles(state, options.workspaceRoots).contentPath(query.path);
          reply.header("Cache-Control", "private, no-store");
          reply.header("X-Content-Type-Options", "nosniff");
          return reply.sendFile(path.basename(absolutePath), path.dirname(absolutePath), { cacheControl: false, dotfiles: "allow" });
        } catch (error) { return sendRepositoryError(reply, error); }
      });
      contentRoutes.get<{ Params: { id: string }; Querystring: unknown }>(`/api/${segment}/:id/runtime-files/content`, async (request, reply) => {
        try {
          const query = RuntimeDirectoryQuerySchema.parse(request.query || {});
          const state = await requireWorkspace(servicesFor(kind, request.params.id).resolve);
          const absolutePath = runtimeFiles(state).contentPath(query.path);
          reply.header("Cache-Control", "private, no-store");
          reply.header("X-Content-Type-Options", "nosniff");
          return reply.sendFile(path.basename(absolutePath), path.dirname(absolutePath), { cacheControl: false, dotfiles: "allow" });
        } catch (error) { return sendRuntimeFileError(reply, error); }
      });
    }
  });

  for (const kind of ["ai-session", "app-session"] as const) {
    const segment = kind === "ai-session" ? "ai-sessions" : "apps/sessions";
    const base = `/api/${segment}/:id/repository`;

    app.get<{ Params: { id: string }; Querystring: unknown }>(`${base}/context`, async (request, reply) => {
      try {
        EmptyQuerySchema.parse(request.query || {});
        return { data: (await servicesFor(kind, request.params.id).resolve()).context };
      } catch (error) { return sendRepositoryError(reply, error); }
    });

    app.get<{ Params: { id: string }; Querystring: unknown }>(`${base}/worktrees`, async (request, reply) => {
      try {
        EmptyQuerySchema.parse(request.query || {});
        return { data: await servicesFor(kind, request.params.id).worktrees.list() };
      } catch (error) { return sendRepositoryError(reply, error); }
    });

    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/worktrees`, async (request, reply) => {
      try {
        const body = RepositoryCreateWorktreeRequestSchema.parse(request.body || {});
        return { data: await servicesFor(kind, request.params.id).worktrees.create(body) };
      } catch (error) { return sendRepositoryError(reply, error); }
    });

    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/worktrees/remove`, async (request, reply) => {
      try {
        const body = RepositoryRemoveWorktreeRequestSchema.parse(request.body || {});
        return { data: await servicesFor(kind, request.params.id).worktrees.remove(body) };
      } catch (error) { return sendRepositoryError(reply, error); }
    });

    app.get<{ Params: { id: string }; Querystring: unknown }>(`${base}/directories`, async (request, reply) => {
      try {
        const query = DirectoryQuerySchema.parse(request.query || {});
        const state = await requireWorkspace(servicesFor(kind, request.params.id).resolve);
        return { data: repositoryFiles(state, options.workspaceRoots).list(query.path) };
      } catch (error) { return sendRepositoryError(reply, error); }
    });

    app.get<{ Params: { id: string }; Querystring: unknown }>(`${base}/files`, async (request, reply) => {
      try {
        const query = FileQuerySchema.parse(request.query || {});
        const state = await requireWorkspace(servicesFor(kind, request.params.id).resolve);
        return { data: repositoryFiles(state, options.workspaceRoots).read(query.path) };
      } catch (error) { return sendRepositoryError(reply, error); }
    });

    app.get<{ Params: { id: string }; Querystring: unknown }>(`${base}/files/search`, async (request, reply) => {
      try {
        const query = PathSearchQuerySchema.parse(request.query || {});
        const state = await requireWorkspace(servicesFor(kind, request.params.id).resolve);
        return { data: repositoryFiles(state, options.workspaceRoots).search(query.query, query.limit) };
      } catch (error) { return sendRepositoryError(reply, error); }
    });

    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/files`, { bodyLimit: 5 * 1024 * 1024 }, async (request, reply) => {
      try {
        const body = RepositoryCreateFileRequestSchema.parse(request.body || {});
        return { data: await fileMutation(servicesFor(kind, request.params.id).resolve, queue, options.workspaceRoots, body.expectedSnapshotId, (files) => files.create(body.path, body.content)) };
      } catch (error) { return sendRepositoryError(reply, error); }
    });

    app.put<{ Params: { id: string }; Body: unknown }>(`${base}/files`, { bodyLimit: 5 * 1024 * 1024 }, async (request, reply) => {
      try {
        const body = RepositoryWriteFileRequestSchema.parse(request.body || {});
        return { data: await fileMutation(servicesFor(kind, request.params.id).resolve, queue, options.workspaceRoots, body.expectedSnapshotId, (files) => files.write(body.path, body.content, body.expectedVersion)) };
      } catch (error) { return sendRepositoryError(reply, error); }
    });

    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/files/rename`, async (request, reply) => {
      try {
        const body = RepositoryRenameFileRequestSchema.parse(request.body || {});
        return { data: await fileMutation(servicesFor(kind, request.params.id).resolve, queue, options.workspaceRoots, body.expectedSnapshotId, (files) => files.rename(body.path, body.destination, body.expectedVersion)) };
      } catch (error) { return sendRepositoryError(reply, error); }
    });

    app.delete<{ Params: { id: string }; Body: unknown }>(`${base}/files`, async (request, reply) => {
      try {
        const body = RepositoryDeleteFileRequestSchema.parse(request.body || {});
        return { data: await fileMutation(servicesFor(kind, request.params.id).resolve, queue, options.workspaceRoots, body.expectedSnapshotId, (files) => files.delete(body.path, body.expectedVersion)) };
      } catch (error) { return sendRepositoryError(reply, error); }
    });

    app.get<{ Params: { id: string }; Querystring: unknown }>(`/api/${segment}/:id/runtime-files/directories`, async (request, reply) => {
      try {
        const query = RuntimeDirectoryQuerySchema.parse(request.query || {});
        const state = await requireWorkspace(servicesFor(kind, request.params.id).resolve);
        return { data: runtimeFiles(state).list(query.path) };
      } catch (error) { return sendRuntimeFileError(reply, error); }
    });

    app.get<{ Params: { id: string } }>(`/api/${segment}/:id/runtime-files/drives`, async (request, reply) => {
      try {
        const state = await requireWorkspace(servicesFor(kind, request.params.id).resolve);
        return { data: runtimeFiles(state).drives() };
      } catch (error) { return sendRuntimeFileError(reply, error); }
    });

    app.get<{ Params: { id: string }; Querystring: unknown }>(`/api/${segment}/:id/runtime-files/files`, async (request, reply) => {
      try {
        const query = RuntimeDirectoryQuerySchema.parse(request.query || {});
        const state = await requireWorkspace(servicesFor(kind, request.params.id).resolve);
        return { data: runtimeFiles(state).read(query.path) };
      } catch (error) { return sendRuntimeFileError(reply, error); }
    });

    app.get<{ Params: { id: string }; Querystring: unknown }>(`/api/${segment}/:id/runtime-files/files/search`, async (request, reply) => {
      try {
        const query = RuntimeSearchQuerySchema.parse(request.query || {});
        const state = await requireWorkspace(servicesFor(kind, request.params.id).resolve);
        return { data: runtimeFiles(state).search(query.path, query.query, query.limit) };
      } catch (error) { return sendRuntimeFileError(reply, error); }
    });

    app.post<{ Params: { id: string }; Body: unknown }>(`/api/${segment}/:id/runtime-files/files`, { bodyLimit: 5 * 1024 * 1024 }, async (request, reply) => {
      try {
        const body = RuntimeFileCreateRequestSchema.parse(request.body || {});
        const state = await requireWorkspace(servicesFor(kind, request.params.id).resolve);
        return { data: runtimeFiles(state).create(body) };
      } catch (error) { return sendRuntimeFileError(reply, error); }
    });

    app.put<{ Params: { id: string }; Body: unknown }>(`/api/${segment}/:id/runtime-files/files`, { bodyLimit: 5 * 1024 * 1024 }, async (request, reply) => {
      try {
        const body = RuntimeFileWriteRequestSchema.parse(request.body || {});
        const state = await requireWorkspace(servicesFor(kind, request.params.id).resolve);
        return { data: runtimeFiles(state).write(body) };
      } catch (error) { return sendRuntimeFileError(reply, error); }
    });

    app.post<{ Params: { id: string }; Body: unknown }>(`/api/${segment}/:id/runtime-files/files/rename`, async (request, reply) => {
      try {
        const body = RuntimeFileRenameRequestSchema.parse(request.body || {});
        const state = await requireWorkspace(servicesFor(kind, request.params.id).resolve);
        return { data: runtimeFiles(state).rename(body) };
      } catch (error) { return sendRuntimeFileError(reply, error); }
    });

    app.delete<{ Params: { id: string }; Body: unknown }>(`/api/${segment}/:id/runtime-files/files`, { bodyLimit: 1024 * 1024 }, async (request, reply) => {
      try {
        const body = RuntimeFileDeleteRequestSchema.parse(request.body || {});
        const state = await requireWorkspace(servicesFor(kind, request.params.id).resolve);
        return { data: runtimeFiles(state).delete(body) };
      } catch (error) { return sendRuntimeFileError(reply, error); }
    });

    app.get<{ Params: { id: string }; Querystring: unknown }>(`${base}/changes`, async (request, reply) => {
      try {
        EmptyQuerySchema.parse(request.query || {});
        const state = await requireWorkspace(servicesFor(kind, request.params.id).resolve);
        await addLineStats(state);
        return { data: state.changes };
      } catch (error) { return sendRepositoryError(reply, error); }
    });

    app.get<{ Params: { id: string }; Querystring: unknown }>(`${base}/diff`, async (request, reply) => {
      try {
        const query = DiffQuerySchema.parse(request.query || {});
        return { data: await servicesFor(kind, request.params.id).changes.diff(query.scope, query.path, query.byteLimit, query.includeContext, query.contextLines) };
      } catch (error) { return sendRepositoryError(reply, error); }
    });

    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/index/stage-hunk`, async (request, reply) => {
      try { return { data: await servicesFor(kind, request.params.id).changes.stageHunk(RepositoryStageHunkRequestSchema.parse(request.body || {})) }; }
      catch (error) { return sendRepositoryError(reply, error); }
    });
    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/index/stage`, async (request, reply) => {
      try { return { data: await servicesFor(kind, request.params.id).changes.stage(RepositoryStageRequestSchema.parse(request.body || {})) }; }
      catch (error) { return sendRepositoryError(reply, error); }
    });
    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/index/unstage`, async (request, reply) => {
      try { return { data: await servicesFor(kind, request.params.id).changes.unstage(RepositoryUnstageRequestSchema.parse(request.body || {})) }; }
      catch (error) { return sendRepositoryError(reply, error); }
    });
    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/discard/worktree`, async (request, reply) => {
      try { return { data: await servicesFor(kind, request.params.id).changes.discardWorktree(RepositoryDiscardWorktreeRequestSchema.parse(request.body || {})) }; }
      catch (error) { return sendRepositoryError(reply, error); }
    });
    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/discard/all-tracked`, async (request, reply) => {
      try { return { data: await servicesFor(kind, request.params.id).changes.discardAllTracked(RepositoryDiscardAllTrackedRequestSchema.parse(request.body || {})) }; }
      catch (error) { return sendRepositoryError(reply, error); }
    });
    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/commits`, async (request, reply) => {
      try { return { data: await servicesFor(kind, request.params.id).changes.commit(RepositoryCommitRequestSchema.parse(request.body || {})) }; }
      catch (error) { return sendRepositoryError(reply, error); }
    });

    app.get<{ Params: { id: string }; Querystring: unknown }>(`${base}/branches`, async (request, reply) => {
      try { EmptyQuerySchema.parse(request.query || {}); return { data: await servicesFor(kind, request.params.id).branches.list() }; }
      catch (error) { return sendRepositoryError(reply, error); }
    });
    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/branches/create`, async (request, reply) => {
      try { return { data: await servicesFor(kind, request.params.id).branches.create(RepositoryCreateBranchRequestSchema.parse(request.body || {})) }; }
      catch (error) { return sendRepositoryError(reply, error); }
    });
    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/branches/checkout`, async (request, reply) => {
      try { return { data: await servicesFor(kind, request.params.id).branches.checkout(RepositoryCheckoutBranchRequestSchema.parse(request.body || {})) }; }
      catch (error) { return sendRepositoryError(reply, error); }
    });
    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/branches/tracking`, async (request, reply) => {
      try { return { data: await servicesFor(kind, request.params.id).branches.createTracking(RepositoryCreateTrackingBranchRequestSchema.parse(request.body || {})) }; }
      catch (error) { return sendRepositoryError(reply, error); }
    });
    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/branches/delete`, async (request, reply) => {
      try { return { data: await servicesFor(kind, request.params.id).branches.delete(RepositoryDeleteBranchRequestSchema.parse(request.body || {})) }; }
      catch (error) { return sendRepositoryError(reply, error); }
    });
    app.get<{ Params: { id: string }; Querystring: unknown }>(`${base}/remotes`, async (request, reply) => {
      try {
        EmptyQuerySchema.parse(request.query || {});
        const state = await requireRepository(servicesFor(kind, request.params.id).resolve);
        return { data: { snapshotId: state.context.snapshotId, remotes: state.context.remotes || [] } };
      } catch (error) { return sendRepositoryError(reply, error); }
    });
    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/delivery/fetch`, async (request, reply) => {
      try { return { data: await servicesFor(kind, request.params.id).branches.fetch(RepositoryFetchRequestSchema.parse(request.body || {})) }; }
      catch (error) { return sendRepositoryError(reply, error); }
    });
    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/delivery/pull`, async (request, reply) => {
      try { return { data: await servicesFor(kind, request.params.id).branches.pull(RepositoryPullRequestSchema.parse(request.body || {})) }; }
      catch (error) { return sendRepositoryError(reply, error); }
    });
    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/delivery/publish`, async (request, reply) => {
      try { return { data: await servicesFor(kind, request.params.id).branches.publish(RepositoryPublishRequestSchema.parse(request.body || {})) }; }
      catch (error) { return sendRepositoryError(reply, error); }
    });
    app.post<{ Params: { id: string }; Body: unknown }>(`${base}/delivery/push`, async (request, reply) => {
      try { return { data: await servicesFor(kind, request.params.id).branches.push(RepositoryPushRequestSchema.parse(request.body || {})) }; }
      catch (error) { return sendRepositoryError(reply, error); }
    });
  }

  app.post<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/repository/ai-sessions", async (request, reply) => {
    try {
      const body = RepositoryStartAiSessionRequestSchema.parse(request.body || {});
      const services = servicesFor("ai-session", request.params.id);
      const source = await requireRepository(services.resolve);
      const workspaceRoot = body.workspaceSelection.type === "current"
        ? source.worktreeRoot!
        : await services.worktrees.resolveWorkspace(body.workspaceSelection.repositoryContextId, body.workspaceSelection.worktreeId);
      const workspace = workspaceCwd(workspaceRoot, source);
      const worktrees = await services.worktrees.list();
      const worktreeId = body.workspaceSelection.type === "current"
        ? worktrees.items.find((item) => item.isCurrent)?.id
        : body.workspaceSelection.worktreeId;
      if (!worktreeId) throw new RepositoryOperationError("REPOSITORY_WORKTREE_NOT_FOUND", "Current worktree no longer exists.", source);
      const created = await options.aiSessionCreate.create({
        agent: body.agent,
        cwd: workspace,
        cwdFolderId: options.aiSessions.get(request.params.id)?.cwdFolderId,
        message: body.message,
        permissionMode: body.permissionMode,
        clientRequestId: body.clientRequestId,
        senderControlPlaneId: aiSessionSenderControlPlaneId(request.headers),
      });
      return { data: { aiSessionId: created.aiSessionId, providerSessionId: created.providerSessionId, worktreeId, disposition: "started" as const } };
    } catch (error) { return sendRepositoryError(reply, sanitizeAiSessionLaunchError(error)); }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/ai-sessions/:id/repository/worktrees/ai-sessions", async (request, reply) => {
    try {
      const body = RepositoryCreateWorktreeAiSessionRequestSchema.parse(request.body || {});
      const services = servicesFor("ai-session", request.params.id);
      const source = await requireRepository(services.resolve);
      const created = await services.worktrees.create(body.worktree);
      try {
        const workspace = workspaceCwd(
          await services.worktrees.resolveWorkspace(created.worktrees.repositoryContextId, created.worktreeId),
          source,
        );
        const session = await options.aiSessionCreate.create({
          agent: body.agent,
          cwd: workspace,
          cwdFolderId: options.aiSessions.get(request.params.id)?.cwdFolderId,
          message: body.message,
          permissionMode: body.permissionMode,
          clientRequestId: body.clientRequestId,
          senderControlPlaneId: aiSessionSenderControlPlaneId(request.headers),
        });
        return { data: { aiSessionId: session.aiSessionId, providerSessionId: session.providerSessionId, worktreeId: created.worktreeId, disposition: "started" as const } };
      } catch (launchError) {
        const cleanup = await compensateFailedWorktreeLaunch(services.worktrees, created.worktreeId);
        throw new RepositoryOperationError(
          "REPOSITORY_OPERATION_FAILED",
          cleanup.removed
            ? "AI session launch failed; the newly created worktree was removed and its branch was retained."
            : "AI session launch failed; the newly created worktree was retained for recovery.",
          await services.resolve(),
          { worktreeId: created.worktreeId, worktreeRemoved: cleanup.removed, branchRetained: true, recoverable: !cleanup.removed },
        );
      }
    } catch (error) { return sendRepositoryError(reply, sanitizeAiSessionLaunchError(error)); }
  });

  return {
    createAiSessionWorkspace,
    prepareForkWorktree: async (aiSessionId: string, clientRequestId: string) => {
      const services = servicesFor("ai-session", aiSessionId);
      const source = await services.resolve();
      if (source.context.availability !== "available" || !source.worktreeRoot || !source.changes) {
        throw new RepositoryOperationError("AI_SESSION_FORK_WORKTREE_UNAVAILABLE", "Fork source is not an available Git worktree.", source);
      }
      const dirty = source.changes.summary.staged + source.changes.summary.unstaged + source.changes.summary.untracked + source.changes.summary.conflicts;
      if (dirty > 0) {
        throw new RepositoryOperationError("AI_SESSION_FORK_WORKTREE_UNAVAILABLE", "Managed-worktree Fork requires a clean source worktree.", source);
      }
      const created = await services.worktrees.createForAiSession({ ref: { type: "head" }, clientRequestId });
      const target = created.worktrees.items.find((item) => item.id === created.worktreeId);
      if (!target) {
        await compensateFailedWorktreeLaunch(services.worktrees, created.worktreeId);
        throw new RepositoryOperationError("AI_SESSION_FORK_WORKTREE_UNAVAILABLE", "Managed Fork worktree is unavailable.", source);
      }
      const root = await services.worktrees.resolveWorkspace(created.worktrees.repositoryContextId, target.id);
      const cwd = workspaceCwd(root, source);
      try {
        if (!fs.statSync(cwd).isDirectory()) throw new Error("not a directory");
      } catch {
        await compensateFailedWorktreeLaunch(services.worktrees, created.worktreeId);
        throw new RepositoryOperationError("AI_SESSION_FORK_WORKTREE_UNAVAILABLE", "Fork source folder does not exist in the managed worktree.", source);
      }
      return { cwd, worktreeId: created.worktreeId };
    },
    validateForkWorktree: async (aiSessionId: string, worktreeId: string, expectedCwd: string) => {
      try {
        const services = servicesFor("ai-session", aiSessionId);
        const source = await requireRepository(services.resolve);
        const worktrees = await services.worktrees.listForState(source);
        const target = worktrees.items.find((item) => item.id === worktreeId);
        if (!target?.managed || !target.canCreateAiSession) return false;
        const root = await services.worktrees.resolveWorkspace(worktrees.repositoryContextId, worktreeId);
        const cwd = workspaceCwd(root, source);
        return fs.realpathSync(cwd) === fs.realpathSync(expectedCwd) && fs.statSync(cwd).isDirectory();
      } catch {
        return false;
      }
    },
    removeForkWorktree: async (aiSessionId: string, worktreeId: string) => {
      const services = servicesFor("ai-session", aiSessionId);
      return (await compensateFailedWorktreeLaunch(services.worktrees, worktreeId)).removed;
    },
  };
}

type WorkspaceServices = {
  resolve: () => Promise<ResolvedRepository>;
  worktrees: RepositoryWorktreeService;
  branches: RepositoryBranchService;
};

function workspaceCwd(worktreeRoot: string, source: ResolvedRepository) {
  return source.context.cwdRelativePath
    ? path.join(worktreeRoot, ...source.context.cwdRelativePath.split("/"))
    : worktreeRoot;
}

async function inspectAiSessionWorkspace(services: WorkspaceServices) {
  const state = await services.resolve();
  return inspectAiSessionWorkspaceFromState(services, state);
}

async function creationMentionWorkspaceCwd(
  services: WorkspaceServices,
  cwd: string,
  selection: z.infer<typeof AiSessionWorkspaceMentionFileSearchInputSchema>["workspaceSelection"],
) {
  if (!selection || selection.type === "current") return cwd;
  const source = await requireRepository(services.resolve);
  const inspected = await inspectAiSessionWorkspaceFromState(services, source);
  if (inspected.repositoryContextId !== selection.repositoryContextId) {
    throw new RepositoryOperationError("REPOSITORY_STATE_STALE", "The selected worktree list is stale.", source);
  }
  const target = inspected.worktrees.find((worktree) => worktree.id === selection.worktreeId);
  if (!target) {
    throw new RepositoryOperationError("REPOSITORY_WORKTREE_NOT_FOUND", "The selected worktree is unavailable.", source);
  }
  if (!target.canCreateAiSession) {
    throw new RepositoryOperationError("REPOSITORY_WORKTREE_UNSAFE", "The selected worktree cannot host a new AI session.", source);
  }
  const root = await services.worktrees.resolveWorkspace(selection.repositoryContextId, selection.worktreeId);
  return workspaceCwd(root, source);
}

async function inspectAiSessionWorkspaceFromState(services: WorkspaceServices, state: ResolvedRepository) {
  if (state.context.availability !== "available") {
    return RepositoryAiSessionWorkspaceSchema.parse({ availability: state.context.availability });
  }
  const worktreesPromise = services.worktrees.listForState(state);
  const [branches, worktrees] = await Promise.all([
    services.branches.listForState(state, worktreesPromise),
    worktreesPromise,
  ]);
  const currentWorktree = worktrees.items.find((item) => item.isCurrent);
  const dirty = Boolean(currentWorktree?.dirty);
  const headChoice = state.context.head?.oid ? [{
    name: "HEAD",
    kind: "head" as const,
    current: false,
    currentFolderSelectable: false,
    worktreeSelectable: true,
    worktreeCheckout: "detached" as const,
  }] : [];
  return RepositoryAiSessionWorkspaceSchema.parse({
    availability: "available",
    currentBranch: state.context.head?.state === "branch" ? state.context.head.branch : undefined,
    dirty,
    repositoryContextId: worktrees.repositoryContextId,
    snapshotId: state.context.snapshotId,
    worktrees: worktrees.items,
    branches: [...headChoice, ...branches.branches.filter((branch) => branch.kind === "local").map((branch) => {
      const checkedOutElsewhere = !branch.current && branch.checkedOutWorktreeIds.length > 0;
      const currentFolderReason = branch.current
        ? undefined
        : checkedOutElsewhere
          ? "branch-occupied" as const
          : undefined;
      return {
        name: branch.name,
        kind: "branch" as const,
        current: branch.current,
        currentFolderSelectable: branch.current || !currentFolderReason,
        worktreeSelectable: true,
        worktreeCheckout: branch.checkedOutWorktreeIds.length ? "detached" as const : "attached" as const,
        currentFolderReason,
      };
    })],
  });
}

async function createWorkspaceAiSession(
  services: WorkspaceServices,
  coordinator: AiSessionCreateCoordinator,
  body: z.infer<typeof RepositoryWorkspaceAiSessionCreateSchema> | z.infer<typeof RepositoryWorkspaceAiSessionCreateRefSchema>,
  idempotencyFingerprint: string,
  senderControlPlaneId?: string,
  resolveStoryCreateAppendedPrompt?: (storyId?: string) => Promise<string | undefined>,
  onPrepared?: (durationMs: number) => void,
) {
  const startedAt = performance.now();
  const source = await requireRepository(services.resolve);
  // AI-session workspace selection is a ref intent, not an edit against a loaded
  // repository snapshot. The mutation services revalidate the selected ref and
  // worktree occupancy under their repository lock, so unrelated file changes
  // must not invalidate a prompt that took time to compose.
  const inspected = await inspectAiSessionWorkspaceFromState(services, source);
  const selection = body.workspaceSelection || (body.gitSelection
    ? body.gitSelection.mode === "current-folder"
      ? { type: "current-folder" as const, branch: body.gitSelection.branch }
      : { type: "legacy-worktree" as const, branch: body.gitSelection.branch }
    : undefined);
  if (!selection) throw new RepositoryOperationError("REPOSITORY_OPERATION_FAILED", "A workspace selection is required.", source);

  let workspace = body.cwd.path;
  let createdWorktreeId: string | undefined;
  if (selection.type === "current-folder") {
    const selected = inspected.branches.find((branch) => branch.name === selection.branch);
    if (!selected || selected.kind === "head") {
      throw new RepositoryOperationError("REPOSITORY_BRANCH_INVALID", "Selected local branch does not exist.", source);
    }
    if (!selected.current) {
      if (!selected.currentFolderSelectable) {
        const code = selected.currentFolderReason === "branch-occupied" ? "REPOSITORY_BRANCH_OCCUPIED" : "REPOSITORY_WORKTREE_OCCUPIED";
        throw new RepositoryOperationError(code, `The selected branch cannot be checked out in the current folder: ${selected.currentFolderReason}.`, source);
      }
      await services.branches.checkoutForAiSession(selected.name);
    }
  } else if (selection.type === "existing-worktree") {
    if (selection.repositoryContextId !== inspected.repositoryContextId) {
      throw new RepositoryOperationError("REPOSITORY_STATE_STALE", "The selected worktree list is stale.", source);
    }
    const target = inspected.worktrees.find((item) => item.id === selection.worktreeId);
    if (!target) throw new RepositoryOperationError("REPOSITORY_WORKTREE_NOT_FOUND", "The selected worktree is unavailable.", source);
    if (!target.canCreateAiSession) {
      throw new RepositoryOperationError("REPOSITORY_WORKTREE_UNSAFE", "The selected worktree cannot host a new AI session.", source);
    }
    const root = await services.worktrees.resolveWorkspace(selection.repositoryContextId, selection.worktreeId);
    workspace = workspaceCwd(root, source);
  } else if (selection.type === "new-worktree") {
    const created = await services.worktrees.create(RepositoryCreateWorktreeRequestSchema.parse({
      mode: "new-branch",
      branchName: selection.branchName,
      startRef: selection.startRef,
      expectedSnapshotId: selection.expectedSnapshotId,
    }));
    createdWorktreeId = created.worktreeId;
    const target = created.worktrees.items.find((item) => item.id === created.worktreeId);
    if (!target) throw new RepositoryOperationError("REPOSITORY_WORKTREE_NOT_FOUND", "The new worktree is unavailable.", await services.resolve());
    const root = await services.worktrees.resolveWorkspace(created.worktrees.repositoryContextId, target.id);
    workspace = workspaceCwd(root, source);
  } else {
    const selected = inspected.branches.find((branch) => branch.name === selection.branch);
    if (!selected) throw new RepositoryOperationError("REPOSITORY_BRANCH_INVALID", "Selected local branch does not exist.", source);
    const created = await services.worktrees.createForAiSession({
      ref: selected.kind === "head" ? { type: "head" } : { type: "branch", name: selected.name },
      clientRequestId: body.clientRequestId,
    });
    createdWorktreeId = created.worktreeId;
    const worktrees = created.worktrees;
    const target = worktrees.items.find((item) => item.id === created.worktreeId);
    if (!target) throw new RepositoryOperationError("REPOSITORY_WORKTREE_NOT_FOUND", "The selected branch worktree is unavailable.", await services.resolve());
    const root = await services.worktrees.resolveWorkspace(worktrees.repositoryContextId, target.id);
    workspace = workspaceCwd(root, source);
  }
  try {
    if (!fs.statSync(workspace).isDirectory()) throw new Error("not a directory");
  } catch {
    if (createdWorktreeId) await compensateFailedWorktreeLaunch(services.worktrees, createdWorktreeId);
    throw new RepositoryOperationError("REPOSITORY_CWD_INACCESSIBLE", "The selected folder does not exist in the worktree.", await services.resolve());
  }

  try {
    const { gitSelection: _gitSelection, workspaceSelection: _workspaceSelection, cwd: _cwd, ...input } = body;
    const attachments: AiSessionMessageAttachment[] = [];
    const draftAttachmentIds: string[] = [];
    for (const attachment of body.attachments) {
      if (attachment.source.type === "upload-ref") draftAttachmentIds.push(attachment.id);
      else attachments.push(AiSessionMessageAttachmentSchema.parse(attachment));
    }
    const appendedPrompt = await resolveStoryCreateAppendedPrompt?.(body.storyId);
    onPrepared?.(performance.now() - startedAt);
    return await coordinator.create({
      ...input,
      ...(appendedPrompt ? { appendedPrompt } : {}),
      cwd: workspace,
      ...(senderControlPlaneId ? { senderControlPlaneId } : {}),
      attachments,
      ...(draftAttachmentIds.length ? {
        draftAttachmentIds,
        draftScopeType: "create-request",
        draftScopeId: body.clientRequestId,
      } : {}),
      idempotencyFingerprint,
    });
  } catch (error) {
    if (createdWorktreeId) await compensateFailedWorktreeLaunch(services.worktrees, createdWorktreeId);
    throw error;
  }
}

async function compensateFailedWorktreeLaunch(worktrees: RepositoryWorktreeService, worktreeId: string) {
  try {
    const current = await worktrees.list();
    const target = current.items.find((item) => item.id === worktreeId);
    if (!target?.canRemove) return { removed: false };
    await worktrees.remove({ worktreeId, expectedSnapshotId: current.snapshotId, confirm: true });
    return { removed: true };
  } catch {
    return { removed: false };
  }
}

function sanitizeAiSessionLaunchError(error: unknown) {
  if (error instanceof z.ZodError || error instanceof RepositoryOperationError || error instanceof RepositoryFileError) return error;
  const record = error && typeof error === "object" ? error as Record<string, unknown> : {};
  const code = typeof record.code === "string" ? record.code : "";
  const message = error instanceof Error && error.message ? error.message : undefined;
  // AI session control owns its error taxonomy. Accept the whole family instead
  // of enumerating codes here: the control plane forwards the code opaquely and
  // the UI falls back to a generic message for codes it cannot translate yet.
  if (code.startsWith("AI_SESSION_")) {
    return new AiSessionLaunchError(code, message || "AI session could not be started.", aiSessionLaunchStatusCode(record.statusCode), AI_SESSION_RETRYABLE_CODES.has(code));
  }
  // Uncoded provider failures are launch failures, not repository failures.
  return new AiSessionLaunchError("AI_SESSION_CONTROL_FAILED", "AI session could not be started.", 400, false);
}

const AI_SESSION_RETRYABLE_CODES = new Set([
  "AI_SESSION_CONTROL_NOT_CONNECTED",
  "AI_SESSION_MATERIALIZATION_FAILED",
]);

function aiSessionLaunchStatusCode(statusCode: unknown) {
  return typeof statusCode === "number" && statusCode >= 400 && statusCode < 600 ? statusCode : 400;
}

/**
 * An AI session launch failed inside the instance session runtime. This route
 * lives under the repository workspace boundary, but the failure belongs to AI
 * session control, so its own code travels to the caller unchanged instead of
 * being flattened into a repository failure the caller cannot act on.
 */
class AiSessionLaunchError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode: number,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "AiSessionLaunchError";
  }
}

function runtimeFiles(state: ResolvedRepository) {
  if (!state.worktreeRoot) throw new RuntimeFileError("RUNTIME_FILES_BASE_INACCESSIBLE", "The session directory is unavailable.");
  const base = state.context.cwdRelativePath
    ? path.join(state.worktreeRoot, ...state.context.cwdRelativePath.split("/"))
    : state.worktreeRoot;
  return new RuntimeFileService(base);
}

function sendRuntimeFileError(reply: FastifyReply, error: unknown) {
  if (error instanceof z.ZodError) {
    return reply.code(400).send({ error: { code: "RUNTIME_FILES_REQUEST_INVALID", message: error.issues.map((issue) => `${issue.path.join(".") || "request"}: ${issue.message}`).join("; ") } });
  }
  if (error instanceof RuntimeFileError) {
    const status = error.code === "RUNTIME_FILES_FILE_NOT_FOUND" || error.code.includes("NOT_FOUND")
      ? 404
      : error.code.includes("TOO_LARGE")
        ? 413
        : error.code.includes("FILE_EXISTS") || error.code.includes("STALE") || error.code.includes("BINARY")
          ? 409
          : error.code.includes("OPERATION_FAILED")
            ? 500
            : error.code.includes("SCOPE") || error.code.includes("FORBIDDEN") || error.code.includes("INACCESSIBLE")
              ? 403
              : 400;
    return reply.code(status).send({ error: { code: error.code, message: error.message } });
  }
  if (error instanceof RepositoryOperationError || error instanceof RepositoryFileError || error instanceof AiSessionLaunchError || aiSessionControlFailure(error)) {
    return sendRepositoryError(reply, error);
  }
  return reply.code(500).send({ error: { code: "RUNTIME_FILES_OPERATION_FAILED", message: "Runtime file operation failed." } });
}

async function fileMutation<T>(resolve: () => Promise<ResolvedRepository>, queue: RepositoryMutationQueue, workspaceRoots: string[], expectedSnapshotId: string, operation: (files: RepositoryFileService) => T) {
  const initial = await requireWorkspace(resolve);
  return queue.withWorktree(initial.worktreeRoot!, async () => {
    const state = await requireWorkspace(resolve);
    if (state.context.snapshotId !== expectedSnapshotId) throw new RepositoryOperationError("REPOSITORY_STATE_STALE", "Repository state changed after the file was loaded.", state);
    const file = operation(repositoryFiles(state, workspaceRoots));
    const current = await requireWorkspace(resolve);
    return { file, snapshotId: current.context.snapshotId, context: current.context, changes: current.changes };
  });
}

function repositoryFiles(state: ResolvedRepository, workspaceRoots: string[]) {
  const worktreeRoot = state.worktreeRoot!;
  const boundaryRoot = workspaceRoots
    .flatMap((root) => {
      try { return [fs.realpathSync(root)]; } catch { return []; }
    })
    .find((root) => withinRoot(worktreeRoot, root)) || worktreeRoot;
  return new RepositoryFileService(worktreeRoot, undefined, boundaryRoot);
}

function withinRoot(candidate: string, root: string) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function authorizedWorkspaceCwd(cwd: string, workspaceRoots: string[]) {
  let canonicalCwd: string;
  try {
    canonicalCwd = fs.realpathSync(cwd);
    if (!fs.statSync(canonicalCwd).isDirectory()) throw new Error("Workspace cwd is not a directory.");
  } catch {
    throw new RepositoryOperationError("REPOSITORY_CWD_INACCESSIBLE", "The selected workspace folder is inaccessible.");
  }
  // In controlled mode the Control Plane resolves an authoritative node-local
  // folder ID into this runtime path. Standalone callers have no such trusted
  // identity boundary, so their paths must remain inside configured roots.
  if (process.env.TASK_HANDOFF_CONTROL_MODE === "controlled") return canonicalCwd;
  const authorized = workspaceRoots.some((root) => {
    try { return withinRoot(canonicalCwd, fs.realpathSync(root)); } catch { return false; }
  });
  if (!authorized) {
    throw new RepositoryOperationError("REPOSITORY_PATH_FORBIDDEN", "The selected workspace folder is outside the instance workspace boundary.");
  }
  return canonicalCwd;
}

async function requireRepository(resolve: () => Promise<ResolvedRepository>) {
  const state = await resolve();
  if (state.context.availability !== "available" || !state.worktreeRoot || !state.changes) {
    throw new RepositoryOperationError(repositoryAvailabilityCode(state.context.availability), "Repository is unavailable for this session.", state);
  }
  return state;
}

// File browsing and file mutations only need a resolved workspace root. Git
// operations keep requiring an available repository.
async function requireWorkspace(resolve: () => Promise<ResolvedRepository>) {
  const state = await resolve();
  if (!state.worktreeRoot || !state.changes) {
    throw new RepositoryOperationError(repositoryAvailabilityCode(state.context.availability), "Workspace is unavailable for this session.", state);
  }
  return state;
}

function repositoryAvailabilityCode(availability: string) {
  return ({
    "session-not-found": "REPOSITORY_SESSION_NOT_FOUND",
    "session-inactive": "REPOSITORY_SESSION_INACTIVE",
    "cwd-missing": "REPOSITORY_CWD_MISSING",
    "cwd-inaccessible": "REPOSITORY_CWD_INACCESSIBLE",
    "git-unavailable": "REPOSITORY_GIT_UNAVAILABLE",
    "not-worktree": "REPOSITORY_NOT_WORKTREE",
  } as Record<string, string>)[availability] || "REPOSITORY_NOT_WORKTREE";
}

function sendRepositoryError(reply: FastifyReply, error: unknown) {
  if (error instanceof z.ZodError) {
    return reply.code(400).send({ error: { code: "REPOSITORY_REQUEST_INVALID", message: error.issues.map((issue) => issue.message).join("; "), retryable: false } });
  }
  if (error instanceof AiSessionLaunchError) {
    return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message, retryable: error.retryable } });
  }
  const aiSessionError = aiSessionControlFailure(error);
  if (aiSessionError) return reply.code(aiSessionError.statusCode).send({ error: aiSessionError.error });
  const code = error instanceof RepositoryOperationError || error instanceof RepositoryFileError ? error.code : "REPOSITORY_OPERATION_FAILED";
  const message = error instanceof RepositoryOperationError || error instanceof RepositoryFileError ? error.message : "Repository operation failed.";
  const current = error instanceof RepositoryOperationError ? error.current : undefined;
  const details = error instanceof RepositoryOperationError ? error.details : undefined;
  const status = repositoryHttpStatus(code);
  return reply.code(status).send({
    error: { code, message, retryable: code === "REPOSITORY_STATE_STALE" || code === "REPOSITORY_COMMAND_TIMEOUT", ...(details ? { details } : {}) },
    ...(current ? { current: { context: current.context, changes: current.changes } } : {}),
  });
}

function aiSessionControlFailure(error: unknown) {
  const record = error && typeof error === "object" ? error as Record<string, unknown> : {};
  const code = typeof record.code === "string" ? record.code : "";
  if (!code.startsWith("AI_SESSION_")) return undefined;
  return {
    statusCode: aiSessionLaunchStatusCode(record.statusCode),
    error: {
      code,
      message: error instanceof Error && error.message ? error.message : "AI session operation failed.",
    },
  };
}

function repositoryHttpStatus(code: string) {
  if (code === "REPOSITORY_SESSION_NOT_FOUND" || code === "REPOSITORY_FILE_NOT_FOUND" || code === "REPOSITORY_WORKTREE_NOT_FOUND") return 404;
  if (code === "REPOSITORY_GIT_UNAVAILABLE") return 503;
  if (code === "REPOSITORY_FILE_TOO_LARGE" || code === "REPOSITORY_OUTPUT_LIMIT") return 413;
  if (code.includes("STALE") || code.includes("CONFLICT") || code.includes("DIRTY") || code.includes("OCCUPIED") || code.includes("UNSAFE")) return 409;
  return 400;
}

export function repositoryWorkspaceRootsFromEnv() {
  return [
    ...(process.env.TASK_HANDOFF_WORKSPACE_ROOTS || "").split(path.delimiter),
    process.env.TASK_HANDOFF_WORKSPACE || "",
  ].map((entry) => entry.trim()).filter(Boolean);
}
