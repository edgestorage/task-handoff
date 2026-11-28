import { useQueryClient } from "@tanstack/vue-query";
import { computed, onBeforeUnmount, ref, toValue, watch, type MaybeRefOrGetter } from "vue";
import type { AiSessionMentionCandidate, AiSessionMentionCatalog, AiSessionMentionDiagnostic, InstanceBoardItem } from "../../api/types";
import {
  hasAiSessionMentions,
  normalizeAiSessionMentionCapabilities,
  supportsAiSessionMentionKind,
  type AiSessionMentionCapabilities,
} from "@task-handoff/protocol/ai-session-provider-capabilities";
import { supportsAiSessionCreationMentions } from "@task-handoff/protocol/control-plane";
import type { AiSessionWorkspaceSelection } from "@task-handoff/protocol/repository";
import { getAiSessionMentionCatalog, searchAiSessionCreationMentionFiles, searchAiSessionMentionFiles } from "../../api/queries";
import { sortMentionCandidates } from "./mentions";
import type { Translate } from "../../i18n/status.ts";
import { translateApiError } from "../../i18n/apiError.ts";

type AiSessionMentionContextBase = {
  instanceId: string;
  provider: string;
  cwd: string;
  mentions: AiSessionMentionCapabilities;
  runtimeType?: "docker" | "kubernetes" | "local" | "wsl";
  runtimePathAccess?: "desktop-local";
};

export type AiSessionSessionMentionContext = AiSessionMentionContextBase & {
  kind: "session";
  sessionId: string;
};

export type AiSessionCreationMentionContext = AiSessionMentionContextBase & {
  kind: "creation";
  cwdFolderId?: string;
  workspaceSelection?: AiSessionWorkspaceSelection;
};

export type AiSessionMentionContext = AiSessionSessionMentionContext | AiSessionCreationMentionContext;

const CONTROL_PLANE_LOCAL_NODE_LABEL = "task-handoff.control-plane.local";
const MENTION_CATALOG_REUSE_MS = 30_000;

export function desktopRuntimePathAccess(instance: Pick<InstanceBoardItem, "node" | "runtime">) {
  return instance.runtime?.type === "local" && instance.node?.labels[CONTROL_PLANE_LOCAL_NODE_LABEL] === "true"
    ? "desktop-local" as const
    : undefined;
}

export function aiSessionCreationMentionContext(input: {
  instanceId: string;
  provider: string;
  cwd: string;
  capabilities: unknown;
  providerCapability: unknown;
  cwdFolderId?: string;
  workspaceSelection?: AiSessionWorkspaceSelection;
  runtimeType?: "docker" | "kubernetes" | "local" | "wsl";
  runtimePathAccess?: "desktop-local";
}): AiSessionCreationMentionContext | undefined {
  if (!supportsAiSessionCreationMentions(input.capabilities)) return undefined;
  const providerMentions = normalizeAiSessionMentionCapabilities(input.providerCapability);
  // Creation has no provider session, so only the provider-independent
  // workspace files/directories domain is available.
  const mentions = {
    files: providerMentions.files,
    directories: providerMentions.directories,
    skills: false,
    plugins: false,
    apps: false,
    references: providerMentions.references,
  };
  if (!hasAiSessionMentions(mentions)) return undefined;
  return {
    kind: "creation",
    instanceId: input.instanceId,
    provider: input.provider,
    cwd: input.cwd,
    mentions,
    ...(input.cwdFolderId ? { cwdFolderId: input.cwdFolderId } : {}),
    ...(input.workspaceSelection ? { workspaceSelection: input.workspaceSelection } : {}),
    runtimeType: input.runtimeType,
    runtimePathAccess: input.runtimePathAccess,
  };
}

export function useAiSessionMentions(context: MaybeRefOrGetter<AiSessionMentionContext | undefined>, t: Translate) {
  const queryClient = useQueryClient();
  const open = ref(false);
  const query = ref("");
  const catalog = ref<AiSessionMentionCatalog>();
  const fileCandidates = ref<AiSessionMentionCandidate[]>([]);
  const diagnostics = ref<AiSessionMentionDiagnostic[]>([]);
  const loadingCatalog = ref(false);
  const loadingFiles = ref(false);
  const error = ref("");
  let revision = 0;
  let catalogSignature = "";
  let catalogLoadedAt = 0;
  let fileSearchSignature = "";
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let fileController: AbortController | undefined;

  const candidates = computed(() => {
    const current = toValue(context);
    if (!current) return [];
    return sortMentionCandidates([
      ...(catalog.value?.candidates || []),
      ...fileCandidates.value,
    ], query.value).filter((candidate) => supportsAiSessionMentionKind(current.mentions, candidate.kind));
  });

  async function show(nextQuery: string) {
    const current = toValue(context);
    if (!current || (current.kind === "session" && !current.cwd) || !hasAiSessionMentions(current.mentions)) {
      close();
      return;
    }
    open.value = true;
    query.value = nextQuery;
    error.value = "";
    const requestRevision = ++revision;
    const signature = contextSignature(current);
    const sessionContext = current.kind === "session" ? current : undefined;
    const catalogEnabled = Boolean(sessionContext
      && (sessionContext.mentions.skills || sessionContext.mentions.plugins || sessionContext.mentions.apps));
    const filesEnabled = current.mentions.files || current.mentions.directories;
    const reusingCatalog = catalogSignature === signature && Boolean(catalog.value);
    if (!catalogEnabled) {
      catalog.value = undefined;
      diagnostics.value = [];
      loadingCatalog.value = false;
    } else if (!reusingCatalog) {
      catalog.value = undefined;
      diagnostics.value = [];
      loadingCatalog.value = true;
    }
    if (fileSearchSignature !== signature) {
      fileCandidates.value = [];
      fileSearchSignature = signature;
    }
    const catalogRequest = !catalogEnabled
      ? undefined
      : reusingCatalog
      ? Date.now() - catalogLoadedAt >= MENTION_CATALOG_REUSE_MS
        ? loadCatalog(sessionContext!, requestRevision, signature, true)
        : undefined
      : loadCatalog(sessionContext!, requestRevision, signature, false);
    if (filesEnabled) {
      scheduleFileSearch(requestRevision, signature, nextQuery);
    } else {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = undefined;
      fileController?.abort();
      fileController = undefined;
      fileCandidates.value = [];
      fileSearchSignature = signature;
      loadingFiles.value = false;
    }
    await catalogRequest;
  }

  async function loadCatalog(current: AiSessionSessionMentionContext, requestRevision: number, signature: string, silent: boolean) {
    if (!silent) loadingCatalog.value = true;
    try {
      const nextCatalog = await queryClient.fetchQuery({
        queryKey: ["ai-session-mentions", current.instanceId, current.sessionId, current.provider, current.cwd],
        queryFn: ({ signal }) => getAiSessionMentionCatalog(current.instanceId, current.sessionId, signal),
        staleTime: MENTION_CATALOG_REUSE_MS,
      });
      if (!isCurrent(requestRevision, signature)) return;
      catalog.value = nextCatalog;
      diagnostics.value = nextCatalog.diagnostics;
      catalogSignature = signature;
      catalogLoadedAt = Date.now();
      error.value = "";
    } catch (caught) {
      if (!isCurrent(requestRevision, signature)) return;
      if (!catalog.value) diagnostics.value = [];
      if (!silent || !catalog.value) error.value = translateApiError(caught, t, t("sessions.composer.mentionUnavailable"));
    } finally {
      if (!silent && isCurrent(requestRevision, signature)) loadingCatalog.value = false;
    }
  }

  function scheduleFileSearch(requestRevision: number, signature: string, nextQuery: string) {
    if (debounceTimer) clearTimeout(debounceTimer);
    fileController?.abort();
    loadingFiles.value = true;
    debounceTimer = setTimeout(async () => {
      const current = toValue(context);
      if (!current || !isCurrent(requestRevision, signature)) return;
      const controller = new AbortController();
      fileController = controller;
      try {
        const result = current.kind === "creation"
          ? await searchAiSessionCreationMentionFiles(current.instanceId, {
              ...(current.cwdFolderId ? { cwdFolderId: current.cwdFolderId } : {}),
              ...(current.workspaceSelection ? { workspaceSelection: current.workspaceSelection } : {}),
              query: nextQuery,
            }, controller.signal)
          : await searchAiSessionMentionFiles(current.instanceId, current.sessionId, nextQuery, controller.signal);
        if (isCurrent(requestRevision, signature) && result.query === nextQuery) {
          fileCandidates.value = result.candidates;
          diagnostics.value = diagnostics.value.filter((item) => item.category !== "files");
        }
      } catch (caught) {
        if (!controller.signal.aborted && isCurrent(requestRevision, signature)) {
          diagnostics.value = [...diagnostics.value.filter((item) => item.category !== "files"), {
            category: "files",
            code: "FILE_SEARCH_FAILED",
            message: translateApiError(caught, t, t("sessions.composer.fileSearchUnavailable")),
          }];
        }
      } finally {
        if (isCurrent(requestRevision, signature)) loadingFiles.value = false;
      }
    }, 180);
  }

  function close() {
    open.value = false;
    revision += 1;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = undefined;
    fileController?.abort();
    fileController = undefined;
    loadingCatalog.value = false;
    loadingFiles.value = false;
  }

  function isCurrent(requestRevision: number, signature: string) {
    const current = toValue(context);
    return open.value && revision === requestRevision && Boolean(current) && contextSignature(current) === signature;
  }

  watch(() => contextSignature(toValue(context)), () => {
    close();
    catalogSignature = "";
    catalogLoadedAt = 0;
    fileSearchSignature = "";
    catalog.value = undefined;
    fileCandidates.value = [];
    diagnostics.value = [];
  });
  onBeforeUnmount(close);

  return {
    candidates,
    close,
    diagnostics,
    error,
    loading: computed(() => loadingCatalog.value || loadingFiles.value),
    open,
    query,
    show,
  };
}

function contextSignature(context: AiSessionMentionContext | undefined) {
  if (!context) return "";
  const identity = context.kind === "session"
    ? context.sessionId
    : JSON.stringify({
        cwdFolderId: context.cwdFolderId || "",
        workspaceSelection: context.workspaceSelection || null,
      });
  return `${context.kind}\u0000${context.instanceId}\u0000${identity}\u0000${context.provider}\u0000${context.cwd}\u0000${JSON.stringify(context.mentions)}`;
}
