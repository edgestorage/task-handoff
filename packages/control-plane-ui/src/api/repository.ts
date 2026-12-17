import type {
  RepositoryAiSessionLaunchResult,
  RepositoryBranches,
  RepositoryBranchMutationResult,
  RepositoryContext,
  RepositoryChanges,
  RepositoryChangeScope,
  RepositoryDiff,
  RepositoryDirectoryListing,
  RepositoryFileContent,
  RepositoryFileMutationResult,
  RepositoryMutationResult,
  RepositoryPathSearchResult,
  RepositoryCreateWorktreeRequest,
  RepositoryCreateWorktreeResult,
  RepositoryCreateWorktreeAiSessionRequest,
  RepositoryMoveWorktreePreflight,
  RepositoryMoveWorktreePreflightRequest,
  RepositoryMoveWorktreeRequest,
  RepositoryMoveWorktreeResult,
  RepositorySessionKind,
  RepositoryStartAiSessionRequest,
  RepositoryRemoveWorktreeResult,
  RepositoryWorktrees,
} from "@task-handoff/protocol/repository";
import { RepositoryPathSearchResultSchema, RepositoryWorktreesSchema } from "@task-handoff/protocol/repository";
import { safeParseResponse } from "@task-handoff/protocol/response-validation";
import { useQuery } from "@tanstack/vue-query";
import { computed, toValue, type MaybeRefOrGetter } from "vue";
import {
  createControlPlaneClient,
  normalizeRuntimeFileContent,
  normalizeRuntimeFileDirectoryListing,
  normalizeRuntimeFileDrives,
  normalizeRuntimeFileMutationResult,
  normalizeRuntimeFileSearchResult,
  type ControlPlaneClientTransport,
  type RepositoryWorkspaceTarget,
} from "@task-handoff/control-plane-client";
import { deleteUrlData, getUrlData, getUrlHeaders, postUrlData, putUrlData, requestUrlEnvelope } from "./client";
import type {
  RuntimeFileContent,
  RuntimeFileDirectoryListing,
  RuntimeFileDrives,
  RuntimeFileMutationResult,
  RuntimeFileSearchResult,
} from "@task-handoff/protocol/runtime-files";

export type RepositorySessionTarget = {
  instanceId: string;
  sessionKind: RepositorySessionKind;
  sessionId: string;
};

export type { RepositoryWorkspaceTarget };

// The workspace-scoped repository routes and the v0.0.21 session fallback live in
// @task-handoff/control-plane-client so the Control Plane UI and mobile consume one
// contract. This transport connects the shared client to the UI's ky-based fetch.
const repositoryTransport: ControlPlaneClientTransport = {
  async request(path, schema, init) {
    const body = await requestUrlEnvelope(path, {
      method: init?.method,
      signal: init?.signal ?? undefined,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw parsed.error;
    return parsed.data;
  },
};
const controlPlaneRepository = createControlPlaneClient(repositoryTransport).repository;

export async function getRepositoryWorkspaceWorktrees(target: RepositoryWorkspaceTarget, options?: { signal?: AbortSignal }) {
  return controlPlaneRepository.worktrees(target, options) satisfies Promise<RepositoryWorktrees>;
}

export async function createRepositoryWorkspaceWorktree(target: RepositoryWorkspaceTarget, input: RepositoryCreateWorktreeRequest) {
  return controlPlaneRepository.createWorktree(target, input) satisfies Promise<RepositoryCreateWorktreeResult>;
}

export async function removeRepositoryWorkspaceWorktree(target: RepositoryWorkspaceTarget, input: { worktreeId: string; expectedSnapshotId: string; confirm: true }) {
  return controlPlaneRepository.removeWorktree(target, input) satisfies Promise<RepositoryRemoveWorktreeResult>;
}

export async function getRepositoryWorkspaceWorktreeMovePreflight(target: RepositoryWorkspaceTarget, input: RepositoryMoveWorktreePreflightRequest) {
  return controlPlaneRepository.moveWorktreeToMainPreflight(target, input) satisfies Promise<RepositoryMoveWorktreePreflight>;
}

export async function moveRepositoryWorkspaceWorktreeToMain(target: RepositoryWorkspaceTarget, input: RepositoryMoveWorktreeRequest) {
  return controlPlaneRepository.moveWorktreeToMain(target, input) satisfies Promise<RepositoryMoveWorktreeResult>;
}

export async function getRepositoryWorkspaceBranches(target: RepositoryWorkspaceTarget, options?: { signal?: AbortSignal }) {
  return controlPlaneRepository.branches(target, options) satisfies Promise<RepositoryBranches>;
}

export function repositoryTargetBasePath(target: RepositorySessionTarget) {
  const sessionCollection = target.sessionKind === "ai-session" ? "ai-sessions" : "apps/sessions";
  return `/instances/${encodeURIComponent(target.instanceId)}/api/${sessionCollection}/${encodeURIComponent(target.sessionId)}/repository`;
}

export function getRepositoryContext(target: RepositorySessionTarget, options?: { signal?: AbortSignal }) {
  return controlPlaneRepository.context(target, options);
}

export async function getRepositoryWorktrees(target: RepositorySessionTarget, options?: { signal?: AbortSignal }) {
  const data = await getUrlData<unknown>(`${repositoryTargetBasePath(target)}/worktrees`, options);
  const parsed = safeParseResponse(RepositoryWorktreesSchema, data);
  if (!parsed.success) {
    throw new Error("The controlled instance returned an incompatible worktree response. Restart the instance to load the current protocol.");
  }
  return parsed.data satisfies RepositoryWorktrees;
}

export function createRepositoryWorktree(
  target: RepositorySessionTarget,
  input: RepositoryCreateWorktreeRequest,
  options?: { signal?: AbortSignal },
) {
  return postUrlData<RepositoryCreateWorktreeResult>(`${repositoryTargetBasePath(target)}/worktrees`, input, options);
}

export function startRepositoryAiSession(
  target: RepositorySessionTarget,
  input: RepositoryStartAiSessionRequest,
  options?: { signal?: AbortSignal },
) {
  if (target.sessionKind !== "ai-session") {
    throw new Error("New AI sessions can only be started from an AI session repository context.");
  }
  return postUrlData<RepositoryAiSessionLaunchResult>(`${repositoryTargetBasePath(target)}/ai-sessions`, input, options);
}

export function createRepositoryWorktreeAiSession(
  target: RepositorySessionTarget,
  input: RepositoryCreateWorktreeAiSessionRequest,
  options?: { signal?: AbortSignal },
) {
  if (target.sessionKind !== "ai-session") {
    throw new Error("Managed worktrees can only start AI sessions from an AI session repository context.");
  }
  return postUrlData<RepositoryAiSessionLaunchResult>(`${repositoryTargetBasePath(target)}/worktrees/ai-sessions`, input, options);
}

export function removeRepositoryWorktree(
  target: RepositorySessionTarget,
  input: { worktreeId: string; expectedSnapshotId: string; confirm: true },
  options?: { signal?: AbortSignal },
) {
  if (target.sessionKind !== "ai-session") {
    throw new Error("Worktrees can only be removed from an AI session repository context.");
  }
  return postUrlData<RepositoryRemoveWorktreeResult>(`${repositoryTargetBasePath(target)}/worktrees/remove`, input, options);
}

export function getRepositoryBranches(target: RepositorySessionTarget, options?: { signal?: AbortSignal }) {
  return getUrlData<RepositoryBranches>(`${repositoryTargetBasePath(target)}/branches`, options);
}

function repositoryUrlWithQuery(target: RepositorySessionTarget, resource: string, query: Record<string, string | number>) {
  const params = new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]));
  return `${repositoryTargetBasePath(target)}/${resource}?${params.toString()}`;
}

export function getRepositoryDirectory(target: RepositorySessionTarget, path = "", options?: { signal?: AbortSignal }) {
  return controlPlaneRepository.directory(target, path, options);
}

export function getRepositoryFile(target: RepositorySessionTarget, path: string, options?: { signal?: AbortSignal }) {
  return controlPlaneRepository.file(target, path, options);
}

export function repositoryFileContentUrl(target: RepositorySessionTarget, path: string) {
  return repositoryUrlWithQuery(target, "files/content", { path });
}

export function getRepositoryFileContentHeaders(target: RepositorySessionTarget, path: string, options?: { signal?: AbortSignal }) {
  return getUrlHeaders(repositoryFileContentUrl(target, path), options);
}

export async function searchRepositoryPaths(target: RepositorySessionTarget, query: string, limit = 100, options?: { signal?: AbortSignal }) {
  const data = await getUrlData<unknown>(repositoryUrlWithQuery(target, "files/search", { query, limit }), options);
  const parsed = safeParseResponse(RepositoryPathSearchResultSchema, data);
  if (!parsed.success) throw new Error("The controlled instance returned an incompatible repository path search response.");
  return parsed.data satisfies RepositoryPathSearchResult;
}

export function createRepositoryFile(
  target: RepositorySessionTarget,
  input: { path: string; content: string; expectedAbsent: true; expectedSnapshotId: string },
  options?: { signal?: AbortSignal },
) {
  return postUrlData<RepositoryFileMutationResult>(`${repositoryTargetBasePath(target)}/files`, input, options);
}

export function writeRepositoryFile(
  target: RepositorySessionTarget,
  input: { path: string; content: string; expectedVersion: string; expectedSnapshotId: string },
  options?: { signal?: AbortSignal },
) {
  return putUrlData<RepositoryFileMutationResult>(`${repositoryTargetBasePath(target)}/files`, input, options);
}

export function renameRepositoryFile(
  target: RepositorySessionTarget,
  input: { path: string; destination: string; expectedVersion: string; expectedDestinationAbsent: true; expectedSnapshotId: string },
  options?: { signal?: AbortSignal },
) {
  return postUrlData<RepositoryFileMutationResult>(`${repositoryTargetBasePath(target)}/files/rename`, input, options);
}

export function deleteRepositoryFile(
  target: RepositorySessionTarget,
  input: { path: string; expectedVersion: string; expectedSnapshotId: string; confirm: true },
  options?: { signal?: AbortSignal },
) {
  return deleteUrlData<RepositoryFileMutationResult>(`${repositoryTargetBasePath(target)}/files`, input, options);
}

export function getRepositoryChanges(target: RepositorySessionTarget, options?: { signal?: AbortSignal }) {
  return controlPlaneRepository.changes(target, options);
}

export type RepositoryVersionedPath = { path: string; expectedVersion: string };

export function stageRepositoryHunk(target: RepositorySessionTarget, input: { file: RepositoryVersionedPath; hunkId: string; expectedSnapshotId: string }) {
  return mutateRepositoryChanges(target, "index/stage-hunk", input);
}

function mutateRepositoryChanges(
  target: RepositorySessionTarget,
  resource: string,
  input: unknown,
  options?: { signal?: AbortSignal },
) {
  return postUrlData<RepositoryMutationResult>(`${repositoryTargetBasePath(target)}/${resource}`, input, options);
}

export function stageRepositoryPaths(target: RepositorySessionTarget, input: { paths: RepositoryVersionedPath[]; expectedSnapshotId: string }) {
  return mutateRepositoryChanges(target, "index/stage", input);
}

export function unstageRepositoryPaths(target: RepositorySessionTarget, input: { paths: RepositoryVersionedPath[]; expectedSnapshotId: string }) {
  return mutateRepositoryChanges(target, "index/unstage", input);
}

export function discardRepositoryWorktree(
  target: RepositorySessionTarget,
  input: { paths: RepositoryVersionedPath[]; expectedSnapshotId: string; confirm: true },
) {
  return mutateRepositoryChanges(target, "discard/worktree", input);
}

export function discardRepositoryAllTracked(
  target: RepositorySessionTarget,
  input: { paths: RepositoryVersionedPath[]; expectedSnapshotId: string; confirm: true },
) {
  return mutateRepositoryChanges(target, "discard/all-tracked", input);
}

export function commitRepositoryIndex(target: RepositorySessionTarget, input: { message: string; expectedSnapshotId: string }) {
  return mutateRepositoryChanges(target, "commits", input);
}

export function getRepositoryDiff(
  target: RepositorySessionTarget,
  input: { path: string; scope: RepositoryChangeScope; byteLimit?: number; includeContext?: boolean; contextLines?: number },
  options?: { signal?: AbortSignal },
) {
  return controlPlaneRepository.diff(target, input, options);
}

export function useRepositoryDiffQuery(
  target: MaybeRefOrGetter<RepositorySessionTarget>,
  input: MaybeRefOrGetter<{ path: string; scope: RepositoryChangeScope; snapshotId: string; version: string; contextLines?: number; base?: string; enabled?: boolean }>,
) {
  const resolvedTarget = computed(() => toValue(target));
  const resolvedInput = computed(() => toValue(input));
  const queryKey = computed(() => [
    "repository-diff",
    resolvedTarget.value.instanceId,
    resolvedTarget.value.sessionKind,
    resolvedTarget.value.sessionId,
    resolvedInput.value.base ?? resolvedInput.value.snapshotId,
    resolvedInput.value.scope,
    resolvedInput.value.path,
    resolvedInput.value.version,
    "with-context",
    resolvedInput.value.contextLines || 20,
  ] as const);
  return useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const input = resolvedInput.value;
      const diff = await getRepositoryDiff(resolvedTarget.value, {
        path: input.path,
        scope: input.scope,
        includeContext: true,
        contextLines: input.contextLines || 20,
      }, { signal });
      if (diff.version !== input.version || diff.snapshotId !== input.snapshotId || diff.scope !== input.scope || diff.path !== input.path) throw new Error("REPOSITORY_STATE_STALE");
      return diff;
    },
    enabled: computed(() => Boolean(
      resolvedTarget.value.instanceId
      && resolvedTarget.value.sessionId
      && resolvedInput.value.snapshotId
      && resolvedInput.value.path
      && resolvedInput.value.version
      && resolvedInput.value.enabled !== false
    )),
    placeholderData: (previousData, previousQuery) => sameDiffContext(previousQuery?.queryKey, queryKey.value) ? previousData : undefined,
    gcTime: 30 * 60 * 1000,
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
}

function sameDiffContext(previousKey: readonly unknown[] | undefined, currentKey: readonly unknown[]) {
  return Boolean(previousKey
    && previousKey.length === currentKey.length
    && previousKey.slice(0, -1).every((value, index) => value === currentKey[index]));
}

function mutateRepositoryBranches(
  target: RepositorySessionTarget,
  action: "create" | "checkout" | "tracking" | "delete",
  input: unknown,
  options?: { signal?: AbortSignal },
) {
  return postUrlData<RepositoryBranchMutationResult>(`${repositoryTargetBasePath(target)}/branches/${action}`, input, options);
}

export function createRepositoryBranch(target: RepositorySessionTarget, input: { name: string; expectedSnapshotId: string }) {
  return mutateRepositoryBranches(target, "create", input);
}

export function checkoutRepositoryBranch(target: RepositorySessionTarget, input: { branch: string; expectedSnapshotId: string }) {
  return mutateRepositoryBranches(target, "checkout", input);
}

export function createRepositoryTrackingBranch(
  target: RepositorySessionTarget,
  input: { name: string; remoteTrackingRef: string; expectedSnapshotId: string },
) {
  return mutateRepositoryBranches(target, "tracking", input);
}

export function deleteRepositoryBranch(target: RepositorySessionTarget, input: { name: string; expectedSnapshotId: string; confirm: true }) {
  return mutateRepositoryBranches(target, "delete", input);
}

function mutateRepositoryDelivery(
  target: RepositorySessionTarget,
  action: "fetch" | "pull" | "publish" | "push",
  input: unknown,
  options?: { signal?: AbortSignal },
) {
  return postUrlData<RepositoryBranchMutationResult>(`${repositoryTargetBasePath(target)}/delivery/${action}`, input, options);
}

export function fetchRepositoryRemote(target: RepositorySessionTarget, input: { remote: string; expectedSnapshotId: string }) {
  return mutateRepositoryDelivery(target, "fetch", input);
}

export function pullRepositoryBranch(target: RepositorySessionTarget, input: { expectedSnapshotId: string }) {
  return mutateRepositoryDelivery(target, "pull", input);
}

export function publishRepositoryBranch(
  target: RepositorySessionTarget,
  input: { remote: string; sourceBranch: string; targetBranch: string; setUpstream: boolean; confirmSetUpstream?: true; expectedSnapshotId: string },
) {
  return mutateRepositoryDelivery(target, "publish", input);
}

export function pushRepositoryBranch(
  target: RepositorySessionTarget,
  input: { remote: string; sourceBranch: string; targetBranch: string; expectedSnapshotId: string },
) {
  return mutateRepositoryDelivery(target, "push", input);
}

export function useRepositoryContextQuery(
  target: MaybeRefOrGetter<RepositorySessionTarget>,
  enabled: MaybeRefOrGetter<boolean>,
) {
  const resolvedTarget = computed(() => toValue(target));
  return useQuery({
    queryKey: computed(() => [
      "repository-context",
      resolvedTarget.value.instanceId,
      resolvedTarget.value.sessionKind,
      resolvedTarget.value.sessionId,
    ]),
    queryFn: ({ signal }) => getRepositoryContext(resolvedTarget.value, { signal }),
    enabled: computed(() => Boolean(
      toValue(enabled)
      && resolvedTarget.value.instanceId
      && resolvedTarget.value.sessionId
    )),
    staleTime: 10_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

export function useRepositoryWorktreesQuery(
  target: MaybeRefOrGetter<RepositorySessionTarget>,
  enabled: MaybeRefOrGetter<boolean>,
) {
  const resolvedTarget = computed(() => toValue(target));
  return useQuery({
    queryKey: computed(() => [
      "repository-worktrees",
      resolvedTarget.value.instanceId,
      resolvedTarget.value.sessionKind,
      resolvedTarget.value.sessionId,
    ]),
    queryFn: ({ signal }) => getRepositoryWorktrees(resolvedTarget.value, { signal }),
    enabled: computed(() => Boolean(
      toValue(enabled)
      && resolvedTarget.value.instanceId
      && resolvedTarget.value.sessionId
    )),
    retry: false,
    refetchOnWindowFocus: true,
  });
}

export function useRepositoryBranchesQuery(
  target: MaybeRefOrGetter<RepositorySessionTarget>,
  enabled: MaybeRefOrGetter<boolean>,
) {
  const resolvedTarget = computed(() => toValue(target));
  return useQuery({
    queryKey: computed(() => [
      "repository-branches",
      resolvedTarget.value.instanceId,
      resolvedTarget.value.sessionKind,
      resolvedTarget.value.sessionId,
    ]),
    queryFn: ({ signal }) => getRepositoryBranches(resolvedTarget.value, { signal }),
    enabled: computed(() => Boolean(
      toValue(enabled)
      && resolvedTarget.value.instanceId
      && resolvedTarget.value.sessionId
    )),
    retry: false,
    refetchOnWindowFocus: true,
  });
}

export function useRepositoryWorkspaceWorktreesQuery(
  target: MaybeRefOrGetter<RepositoryWorkspaceTarget>,
  enabled: MaybeRefOrGetter<boolean>,
) {
  const resolvedTarget = computed(() => toValue(target));
  return useQuery({
    queryKey: computed(() => ["repository-workspace-worktrees", resolvedTarget.value.instanceId, resolvedTarget.value.cwdFolderId || null]),
    queryFn: ({ signal }) => getRepositoryWorkspaceWorktrees(resolvedTarget.value, { signal }),
    enabled: computed(() => Boolean(toValue(enabled) && resolvedTarget.value.instanceId)),
    retry: false,
    refetchOnWindowFocus: true,
  });
}

export function useRepositoryWorkspaceBranchesQuery(
  target: MaybeRefOrGetter<RepositoryWorkspaceTarget>,
  enabled: MaybeRefOrGetter<boolean>,
) {
  const resolvedTarget = computed(() => toValue(target));
  return useQuery({
    queryKey: computed(() => ["repository-workspace-branches", resolvedTarget.value.instanceId, resolvedTarget.value.cwdFolderId || null]),
    queryFn: ({ signal }) => getRepositoryWorkspaceBranches(resolvedTarget.value, { signal }),
    enabled: computed(() => Boolean(toValue(enabled) && resolvedTarget.value.instanceId)),
    retry: false,
    refetchOnWindowFocus: true,
  });
}

// Runtime file browsing is independent from the Git repository-relative model.
// Paths are absolute or resolved by the controlled instance against the session cwd.

function runtimeFileBasePath(target: RepositorySessionTarget) {
  const sessionCollection = target.sessionKind === "ai-session" ? "ai-sessions" : "apps/sessions";
  return `/instances/${encodeURIComponent(target.instanceId)}/api/${sessionCollection}/${encodeURIComponent(target.sessionId)}/runtime-files`;
}

export function getRuntimeFileDirectory(target: RepositorySessionTarget, path: string, options?: { signal?: AbortSignal }) {
  return getUrlData<RuntimeFileDirectoryListing>(`${runtimeFileBasePath(target)}/directories?${new URLSearchParams({ path })}`, options).then(normalizeRuntimeFileDirectoryListing);
}

export function getRuntimeFileDrives(target: RepositorySessionTarget, options?: { signal?: AbortSignal }) {
  return getUrlData<RuntimeFileDrives>(`${runtimeFileBasePath(target)}/drives`, options).then(normalizeRuntimeFileDrives);
}

export function getRuntimeFile(target: RepositorySessionTarget, path: string, options?: { signal?: AbortSignal }) {
  return getUrlData<RuntimeFileContent>(`${runtimeFileBasePath(target)}/files?${new URLSearchParams({ path })}`, options).then(normalizeRuntimeFileContent);
}

export function runtimeFileContentUrl(target: RepositorySessionTarget, path: string) {
  return `${runtimeFileBasePath(target)}/content?${new URLSearchParams({ path })}`;
}

export function getRuntimeFileContentHeaders(target: RepositorySessionTarget, path: string, options?: { signal?: AbortSignal }) {
  return getUrlHeaders(runtimeFileContentUrl(target, path), options);
}

export function searchRuntimeFiles(target: RepositorySessionTarget, path: string, query: string, limit = 100, options?: { signal?: AbortSignal }) {
  return getUrlData<RuntimeFileSearchResult>(`${runtimeFileBasePath(target)}/files/search?${new URLSearchParams({ path, query, limit: String(limit) })}`, options).then(normalizeRuntimeFileSearchResult);
}

export function createRuntimeFile(
  target: RepositorySessionTarget,
  input: { path: string; content: string; expectedSnapshotId: string },
  options?: { signal?: AbortSignal },
) {
  return postUrlData<RuntimeFileMutationResult>(`${runtimeFileBasePath(target)}/files`, input, options).then(normalizeRuntimeFileMutationResult);
}

export function writeRuntimeFile(
  target: RepositorySessionTarget,
  input: { path: string; content: string; expectedVersion: string; expectedSnapshotId: string },
  options?: { signal?: AbortSignal },
) {
  return putUrlData<RuntimeFileMutationResult>(`${runtimeFileBasePath(target)}/files`, input, options).then(normalizeRuntimeFileMutationResult);
}

export function renameRuntimeFile(
  target: RepositorySessionTarget,
  input: { path: string; destination: string; expectedVersion: string; expectedSnapshotId: string },
  options?: { signal?: AbortSignal },
) {
  return postUrlData<RuntimeFileMutationResult>(`${runtimeFileBasePath(target)}/files/rename`, input, options).then(normalizeRuntimeFileMutationResult);
}

export function deleteRuntimeFile(
  target: RepositorySessionTarget,
  input: { path: string; expectedVersion: string; expectedSnapshotId: string; confirm: true },
  options?: { signal?: AbortSignal },
) {
  return deleteUrlData<RuntimeFileMutationResult>(`${runtimeFileBasePath(target)}/files`, input, options).then(normalizeRuntimeFileMutationResult);
}
