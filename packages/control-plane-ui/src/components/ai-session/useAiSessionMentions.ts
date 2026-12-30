import { useQueryClient } from "@tanstack/vue-query";
import { computed, inject, onBeforeUnmount, ref, toValue, watch, type InjectionKey, type MaybeRefOrGetter, type Ref } from "vue";
import { searchInstanceMentionCandidates, thMiniAppMentionCandidate } from "@task-handoff/control-plane-client";
import { thMiniAppCatalogKey } from "../../apps/control-plane/useThMiniAppCatalog";
import type { AiSessionMentionCandidate, AiSessionMentionCatalog, AiSessionMentionDiagnostic, InstanceBoardItem, InstanceWithAiSessions } from "../../api/types";
import {
  hasAiSessionMentions,
  supportsAiSessionComposerMentionKind,
  type AiSessionMentionCapabilities,
} from "@task-handoff/protocol/ai-session-provider-capabilities";
import { normalizeControlledInstanceCapabilities, supportsAiSessionCreationMentions, supportsControlledInstanceThMiniApps } from "@task-handoff/protocol/control-plane";
import { isFeatureEnabled } from "../../lib/featureFlags";
import { directoryAiSessionComposerMentionCapabilities } from "@task-handoff/protocol/control-plane-directory";
import type { AiSessionWorkspaceSelection } from "@task-handoff/protocol/repository";
import type { AiSessionBrowserTargetMentionCandidate, AiSessionResourceMentionCandidate } from "@task-handoff/protocol/ai-sessions";
import { getAiSessionBrowserTargetMentionCatalog, getAiSessionMentionCatalog, getAiSessionResourceMentionCatalog, searchAiSessionCreationMentionFiles, searchAiSessionMentionFiles } from "../../api/queries";
import { mergeMentionCandidates, type ComposerMentionCandidate } from "./mentions";
import { searchAiSessionMentionCandidates } from "./hoverMention";
import type { Translate } from "../../i18n/status.ts";
import { translateApiError } from "../../i18n/apiError.ts";

type AiSessionMentionContextBase = {
  instanceId: string;
  provider: string;
  cwd: string;
  mentions: AiSessionMentionCapabilities;
  miniApps?: boolean;
  runtimeType?: "docker" | "kubernetes" | "local" | "wsl";
  runtimePathAccess?: "desktop-local";
};

export type AiSessionSessionMentionContext = AiSessionMentionContextBase & {
  kind: "session";
  sessionId: string;
};

export type AiSessionCreationMentionContext = AiSessionMentionContextBase & {
  kind: "creation";
  instances: readonly InstanceWithAiSessions[];
  cwdFolderId?: string;
  workspaceSelection?: AiSessionWorkspaceSelection;
};

export type AiSessionMentionContext = AiSessionSessionMentionContext | AiSessionCreationMentionContext;

export const aiSessionMentionInstancesKey: InjectionKey<Readonly<Ref<readonly InstanceWithAiSessions[]>>> = Symbol("ai-session-mention-instances");

const CONTROL_PLANE_LOCAL_NODE_LABEL = "task-handoff.control-plane.local";
const MENTION_CATALOG_REUSE_MS = 30_000;

export function desktopRuntimePathAccess(instance: Pick<InstanceBoardItem, "node" | "runtime">) {
  return instance.runtime?.type === "local" && instance.node?.labels[CONTROL_PLANE_LOCAL_NODE_LABEL] === "true"
    ? "desktop-local" as const
    : undefined;
}

export function aiSessionSessionMentionContext(input: {
  instanceId: string;
  sessionId: string;
  provider: string;
  cwd: string;
  capabilities: unknown;
  runtimeType?: "docker" | "kubernetes" | "local" | "wsl";
  runtimePathAccess?: "desktop-local";
}): AiSessionSessionMentionContext | undefined {
  const features = normalizeControlledInstanceCapabilities(input.capabilities).features;
  const mentions = directoryAiSessionComposerMentionCapabilities(features, input.provider);
  const miniApps = isFeatureEnabled("thMiniApps") && supportsControlledInstanceThMiniApps(input.capabilities);
  if (!miniApps && !hasAiSessionMentions(mentions)) return undefined;
  return {
    kind: "session",
    miniApps,
    instanceId: input.instanceId,
    sessionId: input.sessionId,
    provider: input.provider,
    cwd: input.cwd,
    mentions,
    runtimeType: input.runtimeType,
    runtimePathAccess: input.runtimePathAccess,
  };
}

export function aiSessionCreationMentionContext(input: {
  instanceId: string;
  provider: string;
  cwd: string;
  capabilities: unknown;
  instances: readonly InstanceWithAiSessions[];
  includeAiSessions: boolean;
  includeAppResources?: boolean;
  cwdFolderId?: string;
  workspaceSelection?: AiSessionWorkspaceSelection;
  runtimeType?: "docker" | "kubernetes" | "local" | "wsl";
  runtimePathAccess?: "desktop-local";
}): AiSessionCreationMentionContext | undefined {
  const features = normalizeControlledInstanceCapabilities(input.capabilities).features;
  const providerMentions = directoryAiSessionComposerMentionCapabilities(features, input.provider);
  const workspaceFiles = Boolean(input.cwd) && supportsAiSessionCreationMentions(input.capabilities);
  const aiSessions = input.includeAiSessions && providerMentions.aiSessions;
  const terminal = Boolean(input.includeAppResources && providerMentions.terminal);
  const browserTabs = Boolean(input.includeAppResources && providerMentions.browserTabs);
  const mentions = {
    files: workspaceFiles && providerMentions.files,
    directories: workspaceFiles && providerMentions.directories,
    skills: false,
    plugins: false,
    apps: false,
    terminal,
    aiSessions,
    browserTabs,
    references: { ...providerMentions.references, terminal, aiSessions, browserTabs },
  };
  const miniApps = isFeatureEnabled("thMiniApps") && supportsControlledInstanceThMiniApps(input.capabilities);
  if (!miniApps && !hasAiSessionMentions(mentions)) return undefined;
  return {
    kind: "creation",
    miniApps,
    instanceId: input.instanceId,
    provider: input.provider,
    cwd: input.cwd,
    mentions,
    instances: input.instances,
    ...(input.cwdFolderId ? { cwdFolderId: input.cwdFolderId } : {}),
    ...(input.workspaceSelection ? { workspaceSelection: input.workspaceSelection } : {}),
    runtimeType: input.runtimeType,
    runtimePathAccess: input.runtimePathAccess,
  };
}

export function useAiSessionMentions(context: MaybeRefOrGetter<AiSessionMentionContext | undefined>, t: Translate) {
  const instances = inject(aiSessionMentionInstancesKey, undefined);
  const miniApps = inject(thMiniAppCatalogKey, undefined);
  const queryClient = useQueryClient();
  const open = ref(false);
  const query = ref("");
  const catalog = ref<AiSessionMentionCatalog>();
  const fileCandidates = ref<AiSessionMentionCandidate[]>([]);
  const resourceCandidates = ref<AiSessionResourceMentionCandidate[]>([]);
  const browserTargetCandidates = ref<AiSessionBrowserTargetMentionCandidate[]>([]);
  const diagnostics = ref<AiSessionMentionDiagnostic[]>([]);
  const loadingCatalog = ref(false);
  const loadingFiles = ref(false);
  const loadingResources = ref(false);
  const loadingBrowserTargets = ref(false);
  const error = ref("");
  const resourceError = ref("");
  const browserTargetError = ref("");
  let revision = 0;
  let catalogSignature = "";
  let catalogLoadedAt = 0;
  let fileSearchSignature = "";
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let fileController: AbortController | undefined;
  let resourceDebounceTimer: ReturnType<typeof setTimeout> | undefined;
  let resourceController: AbortController | undefined;
  let browserTargetDebounceTimer: ReturnType<typeof setTimeout> | undefined;
  let browserTargetController: AbortController | undefined;

  const candidates = computed(() => {
    const current = toValue(context);
    if (!current) return [];
    const sources: ComposerMentionCandidate[][] = [
      catalog.value?.candidates ?? [],
      fileCandidates.value,
      current.kind === "creation" && current.mentions.aiSessions && open.value
        ? searchAiSessionMentionCandidates(current.instances, current.instanceId, query.value)
        : resourceCandidates.value,
      browserTargetCandidates.value,
      open.value && supportsAiSessionComposerMentionKind(current.mentions, "instance")
        ? searchInstanceMentionCandidates(instances?.value ?? (current.kind === "creation" ? current.instances : []), current.instanceId, query.value)
        : [],
      open.value && current.miniApps ? miniApps?.apps(current.instanceId).map(thMiniAppMentionCandidate) ?? [] : [],
    ];
    return mergeMentionCandidates<ComposerMentionCandidate>(
      sources,
      query.value,
      (kind) => supportsAiSessionComposerMentionKind(current.mentions, kind),
      { serverFilteredSourceIndexes: [2, 3, 4] },
    );
  });

  async function show(nextQuery: string) {
    const current = toValue(context);
    if (current?.miniApps) void miniApps?.ensure([current.instanceId]);
    if (!current || (current.kind === "session" && !current.cwd) || (!current.miniApps && !hasAiSessionMentions(current.mentions))) {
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
    const resourcesEnabled = Boolean(sessionContext
      && (sessionContext.mentions.terminal || sessionContext.mentions.aiSessions));
    const browserTargetsEnabled = Boolean(sessionContext && sessionContext.mentions.browserTabs);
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
    if (resourcesEnabled) {
      scheduleResourceSearch(requestRevision, signature, nextQuery);
    } else {
      clearResourceSearch();
    }
    if (browserTargetsEnabled) {
      scheduleBrowserTargetSearch(requestRevision, signature, nextQuery);
    } else {
      clearBrowserTargetSearch();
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

  function scheduleResourceSearch(requestRevision: number, signature: string, nextQuery: string) {
    if (resourceDebounceTimer) clearTimeout(resourceDebounceTimer);
    resourceController?.abort();
    resourceCandidates.value = [];
    resourceError.value = "";
    loadingResources.value = true;
    resourceDebounceTimer = setTimeout(async () => {
      const current = toValue(context);
      if (!current || current.kind !== "session" || !isCurrent(requestRevision, signature)) return;
      const controller = new AbortController();
      resourceController = controller;
      try {
        const result = await getAiSessionResourceMentionCatalog(
          current.instanceId,
          current.sessionId,
          nextQuery,
          controller.signal,
        );
        if (isCurrent(requestRevision, signature) && result.query === nextQuery) {
          resourceCandidates.value = result.candidates;
          resourceError.value = "";
        }
      } catch (caught) {
        if (!controller.signal.aborted && isCurrent(requestRevision, signature)) {
          resourceError.value = translateApiError(caught, t, t("sessions.composer.resourceMentionUnavailable"));
        }
      } finally {
        if (isCurrent(requestRevision, signature)) loadingResources.value = false;
      }
    }, 180);
  }

  function clearResourceSearch() {
    if (resourceDebounceTimer) clearTimeout(resourceDebounceTimer);
    resourceDebounceTimer = undefined;
    resourceController?.abort();
    resourceController = undefined;
    resourceCandidates.value = [];
    resourceError.value = "";
    loadingResources.value = false;
  }

  function scheduleBrowserTargetSearch(requestRevision: number, signature: string, nextQuery: string) {
    if (browserTargetDebounceTimer) clearTimeout(browserTargetDebounceTimer);
    browserTargetController?.abort();
    browserTargetCandidates.value = [];
    browserTargetError.value = "";
    loadingBrowserTargets.value = true;
    browserTargetDebounceTimer = setTimeout(async () => {
      const current = toValue(context);
      if (!current || current.kind !== "session" || !isCurrent(requestRevision, signature)) return;
      const controller = new AbortController();
      browserTargetController = controller;
      try {
        const result = await getAiSessionBrowserTargetMentionCatalog(
          current.instanceId,
          current.sessionId,
          nextQuery,
          controller.signal,
        );
        if (isCurrent(requestRevision, signature) && result.query === nextQuery) {
          browserTargetCandidates.value = result.candidates;
          browserTargetError.value = "";
        }
      } catch (caught) {
        if (!controller.signal.aborted && isCurrent(requestRevision, signature)) {
          browserTargetError.value = translateApiError(caught, t, t("sessions.composer.browserTargetMentionUnavailable"));
        }
      } finally {
        if (isCurrent(requestRevision, signature)) loadingBrowserTargets.value = false;
      }
    }, 180);
  }

  function clearBrowserTargetSearch() {
    if (browserTargetDebounceTimer) clearTimeout(browserTargetDebounceTimer);
    browserTargetDebounceTimer = undefined;
    browserTargetController?.abort();
    browserTargetController = undefined;
    browserTargetCandidates.value = [];
    browserTargetError.value = "";
    loadingBrowserTargets.value = false;
  }

  function close() {
    open.value = false;
    revision += 1;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = undefined;
    fileController?.abort();
    fileController = undefined;
    clearResourceSearch();
    clearBrowserTargetSearch();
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
    resourceCandidates.value = [];
    resourceError.value = "";
    browserTargetCandidates.value = [];
    browserTargetError.value = "";
    loadingBrowserTargets.value = false;
    diagnostics.value = [];
  });
  onBeforeUnmount(close);

  return {
    candidates,
    close,
    diagnostics,
    error,
    loading: computed(() => loadingCatalog.value || loadingFiles.value || loadingResources.value || loadingBrowserTargets.value),
    open,
    query,
    resourceError,
    browserTargetError,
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
