import { z } from "zod";
import {
  RepositoryBranchesSchema,
  RepositoryDirectoryListingSchema,
  RepositoryFileContentSchema,
  RepositoryChangesSchema,
  RepositoryDiffSchema,
  type RepositoryChangeScope,
  RepositoryCreateWorktreeRequestSchema,
  RepositoryCreateWorktreeResultSchema,
  RepositoryMoveWorktreePreflightRequestSchema,
  RepositoryMoveWorktreePreflightSchema,
  RepositoryMoveWorktreeRequestSchema,
  RepositoryMoveWorktreeResultSchema,
  RepositoryContextSchema,
  RepositoryRemoveWorktreeRequestSchema,
  RepositoryRemoveWorktreeResultSchema,
  RepositoryWorktreesSchema,
  type RepositoryBranches,
  type RepositoryCreateWorktreeRequest,
  type RepositoryCreateWorktreeResult,
  type RepositoryMoveWorktreePreflight,
  type RepositoryMoveWorktreePreflightRequest,
  type RepositoryMoveWorktreeRequest,
  type RepositoryMoveWorktreeResult,
  type RepositoryRemoveWorktreeRequest,
  type RepositoryRemoveWorktreeResult,
  type RepositorySessionKind,
  type RepositoryWorktrees,
} from "@task-handoff/protocol/repository";
import {
  RuntimeFileContentSchema,
  RuntimeFileCreateRequestSchema,
  RuntimeFileDeleteRequestSchema,
  RuntimeFileDirectoryListingSchema,
  RuntimeFileDrivesSchema,
  RuntimeFileMutationResultSchema,
  RuntimeFileRenameRequestSchema,
  RuntimeFileSearchResultSchema,
  RuntimeFileWriteRequestSchema,
  type RuntimeFileCreateRequest,
  type RuntimeFileDeleteRequest,
  type RuntimeFileDrives,
  type RuntimeFileRenameRequest,
  type RuntimeFileWriteRequest,
} from "@task-handoff/protocol/runtime-files";
import type { ControlPlaneClientTransport } from "./transport.ts";
import { responseSchema } from "@task-handoff/protocol/response-validation";
import { jsonRequest } from "./json-request.ts";
import { binaryUnsupported } from "./errors.ts";
import {
  normalizeRuntimeFileContent,
  normalizeRuntimeFileDirectoryListing,
  normalizeRuntimeFileDrives,
  normalizeRuntimeFileMutationResult,
  normalizeRuntimeFileSearchResult,
} from "./repository-path.ts";

const DataSchema = <T extends z.ZodType>(schema: T) => z.object({ data: schema });

export type RepositorySessionTarget = {
  instanceId: string;
  sessionKind: RepositorySessionKind;
  sessionId: string;
};

/**
 * Workspace-scoped repository target. `legacySession` keeps compatibility for
 * v0.0.21: controlled instances older than the workspace routes can only serve
 * repository reads and mutations through a session-scoped route.
 */
export type RepositoryWorkspaceTarget = {
  instanceId: string;
  cwdFolderId?: string;
  legacySession?: RepositorySessionTarget;
};

export function isControlPlaneNotFoundError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { status?: unknown }).status === 404);
}

/** Runtime file reads reject directories and other non-regular targets with this code. */
export function isRuntimeFileUnsupportedError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && (error as { code?: unknown }).code === "RUNTIME_FILES_UNSUPPORTED");
}

export function repositorySessionBasePath(target: RepositorySessionTarget) {
  const sessionCollection = target.sessionKind === "ai-session" ? "ai-sessions" : "apps/sessions";
  return `/instances/${encodeURIComponent(target.instanceId)}/api/${sessionCollection}/${encodeURIComponent(target.sessionId)}/repository`;
}

export function runtimeFileSessionBasePath(target: RepositorySessionTarget) {
  const sessionCollection = target.sessionKind === "ai-session" ? "ai-sessions" : "apps/sessions";
  return `/instances/${encodeURIComponent(target.instanceId)}/api/${sessionCollection}/${encodeURIComponent(target.sessionId)}/runtime-files`;
}

export function repositoryWorkspaceResource(target: RepositoryWorkspaceTarget, resource: string) {
  const path = `/api/controlled-instances/${encodeURIComponent(target.instanceId)}/repository/${resource}`;
  return target.cwdFolderId ? `${path}?${new URLSearchParams({ cwdFolderId: target.cwdFolderId })}` : path;
}

export function createControlPlaneRepositoryApi(transport: ControlPlaneClientTransport) {
  const requestContent = async (url: string, options?: { signal?: AbortSignal; previewBytes?: number }) => {
    if (!transport.requestBinary) throw binaryUnsupported();
    const limit = options?.previewBytes;
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new RangeError('Invalid preview byte budget');
    // The inclusive range asks for one sentinel byte so a truncated preview is never treated as a complete file.
    const response = await transport.requestBinary(url, { signal: options?.signal, ...(limit ? { headers: { Range: `bytes=0-${limit}` } } : {}) });
    if (limit && response.body.byteLength > limit) throw Object.assign(new Error('Preview exceeds memory budget'), { code: 'FILE_PREVIEW_TOO_LARGE' });
    return response;
  };
  const requestData = async <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => (
    (await transport.request(path, responseSchema(DataSchema(schema)), init)).data
  );
  const workspaceFallback = <T>(target: RepositoryWorkspaceTarget, run: (session: RepositorySessionTarget) => Promise<T>) => (
    async (error: unknown) => {
      if (!isControlPlaneNotFoundError(error) || !target.legacySession) throw error;
      return run(target.legacySession);
    }
  );

  return {
    /**
     * Repository context of a concrete session. The controlled instance resolves the
     * session's own working directory, so this is the authority for which worktree a
     * session runs in; clients must not infer that from worktree occupancy projections.
     */
    async context(target: RepositorySessionTarget, options?: { signal?: AbortSignal }) {
      return await requestData(`${repositorySessionBasePath(target)}/context`, RepositoryContextSchema, { signal: options?.signal });
    },
    async directory(target: RepositorySessionTarget, path = "", options?: { signal?: AbortSignal }) {
      return requestData(repositoryReadUrl(target, "directories", { path }), RepositoryDirectoryListingSchema, { signal: options?.signal });
    },
    async file(target: RepositorySessionTarget, path: string, options?: { signal?: AbortSignal }) {
      return requestData(repositoryReadUrl(target, "files", { path }), RepositoryFileContentSchema, { signal: options?.signal });
    },
    async fileContent(target: RepositorySessionTarget, path: string, options?: { signal?: AbortSignal; previewBytes?: number }) {
      return requestContent(repositoryReadUrl(target, "files/content", { path }), options);
    },
    async runtimeDirectory(target: RepositorySessionTarget, path = "", options?: { signal?: AbortSignal }) {
      return normalizeRuntimeFileDirectoryListing(await requestData(`${runtimeFileSessionBasePath(target)}/directories?${new URLSearchParams({ path })}`, RuntimeFileDirectoryListingSchema, { signal: options?.signal }));
    },
    async searchRuntimeFiles(target: RepositorySessionTarget, path: string, query: string, limit = 100, options?: { signal?: AbortSignal }) {
      const params = new URLSearchParams({ path, query, limit: String(limit) });
      return normalizeRuntimeFileSearchResult(await requestData(`${runtimeFileSessionBasePath(target)}/files/search?${params}`, RuntimeFileSearchResultSchema, { signal: options?.signal }));
    },
    async runtimeDrives(target: RepositorySessionTarget, options?: { signal?: AbortSignal }): Promise<RuntimeFileDrives> {
      return normalizeRuntimeFileDrives(await requestData(`${runtimeFileSessionBasePath(target)}/drives`, RuntimeFileDrivesSchema, { signal: options?.signal }));
    },
    async runtimeFile(target: RepositorySessionTarget, path: string, options?: { signal?: AbortSignal }) {
      return normalizeRuntimeFileContent(await requestData(`${runtimeFileSessionBasePath(target)}/files?${new URLSearchParams({ path })}`, RuntimeFileContentSchema, { signal: options?.signal }));
    },
    async runtimeFileContent(target: RepositorySessionTarget, path: string, options?: { signal?: AbortSignal; previewBytes?: number }) {
      return requestContent(`${runtimeFileSessionBasePath(target)}/content?${new URLSearchParams({ path })}`, options);
    },
    async createRuntimeFile(target: RepositorySessionTarget, input: RuntimeFileCreateRequest, options?: { signal?: AbortSignal }) {
      const body = RuntimeFileCreateRequestSchema.parse(input);
      return normalizeRuntimeFileMutationResult(await requestData(`${runtimeFileSessionBasePath(target)}/files`, RuntimeFileMutationResultSchema, jsonRequest("POST", body, options?.signal)));
    },
    async writeRuntimeFile(target: RepositorySessionTarget, input: RuntimeFileWriteRequest, options?: { signal?: AbortSignal }) {
      const body = RuntimeFileWriteRequestSchema.parse(input);
      return normalizeRuntimeFileMutationResult(await requestData(`${runtimeFileSessionBasePath(target)}/files`, RuntimeFileMutationResultSchema, jsonRequest("PUT", body, options?.signal)));
    },
    async renameRuntimeFile(target: RepositorySessionTarget, input: RuntimeFileRenameRequest, options?: { signal?: AbortSignal }) {
      const body = RuntimeFileRenameRequestSchema.parse(input);
      return normalizeRuntimeFileMutationResult(await requestData(`${runtimeFileSessionBasePath(target)}/files/rename`, RuntimeFileMutationResultSchema, jsonRequest("POST", body, options?.signal)));
    },
    async deleteRuntimeFile(target: RepositorySessionTarget, input: RuntimeFileDeleteRequest, options?: { signal?: AbortSignal }) {
      const body = RuntimeFileDeleteRequestSchema.parse(input);
      return normalizeRuntimeFileMutationResult(await requestData(`${runtimeFileSessionBasePath(target)}/files`, RuntimeFileMutationResultSchema, {
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
        method: "DELETE",
        signal: options?.signal,
      }));
    },
    async changes(target: RepositorySessionTarget, options?: { signal?: AbortSignal }) {
      return requestData(`${repositorySessionBasePath(target)}/changes`, RepositoryChangesSchema, { signal: options?.signal });
    },
    async diff(target: RepositorySessionTarget, input: RepositoryDiffInput, options?: { signal?: AbortSignal }) {
      return requestData(repositoryReadUrl(target, "diff", {
        path: input.path,
        scope: input.scope,
        byteLimit: input.byteLimit ?? 512 * 1024,
        ...(input.includeContext ? { includeContext: "true" } : {}),
        ...(input.contextLines !== undefined ? { contextLines: input.contextLines } : {}),
      }), RepositoryDiffSchema, { signal: options?.signal });
    },
    async worktrees(target: RepositoryWorkspaceTarget, options?: { signal?: AbortSignal }) {
      try {
        return await requestData(repositoryWorkspaceResource(target, "worktrees"), RepositoryWorktreesSchema, { signal: options?.signal });
      } catch (error) {
        return workspaceFallback(target, (session) => (
          requestData(`${repositorySessionBasePath(session)}/worktrees`, RepositoryWorktreesSchema, { signal: options?.signal })
        ))(error);
      }
    },
    async createWorktree(target: RepositoryWorkspaceTarget, input: RepositoryCreateWorktreeRequest, options?: { signal?: AbortSignal }) {
      const body = RepositoryCreateWorktreeRequestSchema.parse(input);
      try {
        return await requestData(repositoryWorkspaceResource(target, "worktrees"), RepositoryCreateWorktreeResultSchema, jsonRequest("POST", body, options?.signal));
      } catch (error) {
        return workspaceFallback(target, (session) => (
          requestData(`${repositorySessionBasePath(session)}/worktrees`, RepositoryCreateWorktreeResultSchema, jsonRequest("POST", body, options?.signal))
        ))(error);
      }
    },
    async removeWorktree(target: RepositoryWorkspaceTarget, input: RepositoryRemoveWorktreeRequest, options?: { signal?: AbortSignal }) {
      const body = RepositoryRemoveWorktreeRequestSchema.parse(input);
      try {
        return await requestData(repositoryWorkspaceResource(target, "worktrees/remove"), RepositoryRemoveWorktreeResultSchema, jsonRequest("POST", body, options?.signal));
      } catch (error) {
        return workspaceFallback(target, (session) => {
          if (session.sessionKind !== "ai-session") {
            throw new Error("Worktrees can only be removed from an AI session repository context.");
          }
          return requestData(`${repositorySessionBasePath(session)}/worktrees/remove`, RepositoryRemoveWorktreeResultSchema, jsonRequest("POST", body, options?.signal));
        })(error);
      }
    },
    async moveWorktreeToMainPreflight(target: RepositoryWorkspaceTarget, input: RepositoryMoveWorktreePreflightRequest, options?: { signal?: AbortSignal }) {
      const body = RepositoryMoveWorktreePreflightRequestSchema.parse(input);
      const data = await requestData(repositoryWorkspaceResource(target, "worktrees/move-to-main/preflight"), RepositoryMoveWorktreePreflightSchema, jsonRequest("POST", body, options?.signal));
      return data satisfies RepositoryMoveWorktreePreflight;
    },
    async moveWorktreeToMain(target: RepositoryWorkspaceTarget, input: RepositoryMoveWorktreeRequest, options?: { signal?: AbortSignal }) {
      const body = RepositoryMoveWorktreeRequestSchema.parse(input);
      return requestData(repositoryWorkspaceResource(target, "worktrees/move-to-main"), RepositoryMoveWorktreeResultSchema, jsonRequest("POST", body, options?.signal));
    },
    async branches(target: RepositoryWorkspaceTarget, options?: { signal?: AbortSignal }) {
      try {
        return await requestData(repositoryWorkspaceResource(target, "branches"), RepositoryBranchesSchema, { signal: options?.signal });
      } catch (error) {
        return workspaceFallback(target, (session) => (
          requestData(`${repositorySessionBasePath(session)}/branches`, RepositoryBranchesSchema, { signal: options?.signal })
        ))(error);
      }
    },
  };
}

export type ControlPlaneRepositoryApi = ReturnType<typeof createControlPlaneRepositoryApi>;
export type ControlPlaneRepositoryWorktrees = RepositoryWorktrees;
export type ControlPlaneRepositoryBranches = RepositoryBranches;
export type ControlPlaneRepositoryCreateWorktreeResult = RepositoryCreateWorktreeResult;
export type ControlPlaneRepositoryRemoveWorktreeResult = RepositoryRemoveWorktreeResult;
export type ControlPlaneRepositoryMoveWorktreeResult = RepositoryMoveWorktreeResult;

export type RepositoryDiffInput = {
  path: string;
  scope: RepositoryChangeScope;
  byteLimit?: number;
  includeContext?: boolean;
  contextLines?: number;
};

function repositoryReadUrl(target: RepositorySessionTarget, resource: string, query: Record<string, string | number>) {
  return `${repositorySessionBasePath(target)}/${resource}?${new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]))}`;
}
