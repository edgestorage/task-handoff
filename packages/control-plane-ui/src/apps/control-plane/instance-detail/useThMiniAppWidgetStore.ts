import { reactive } from "vue";
import type {
  ThMiniAppAgentInvocationCancelledEvent,
  ThMiniAppAgentInvocationRequestEvent,
  ThMiniAppAgentToolCatalog,
  ThMiniAppSessionWidgetSnapshot,
  ThMiniAppWidgetEligibilityApp,
} from "@task-handoff/protocol/th-mini-app-widget";
import {
  ThMiniAppAgentInvocationCancelledEventSchema,
  ThMiniAppAgentInvocationRequestEventSchema,
  ThMiniAppAgentInvokedEventSchema,
  ThMiniAppSessionWidgetChangedEventSchema,
} from "@task-handoff/protocol/th-mini-app-widget";
import type { ThMiniAppRecord } from "@task-handoff/protocol/th-mini-apps";
import { sharedControlPlaneClient } from "../../../api/sharedClient.ts";

type WidgetSurface = ThMiniAppWidgetEligibilityApp["surfaces"][number];
type WidgetPreferences = NonNullable<ThMiniAppWidgetEligibilityApp["widget"]>;

type SessionWidgetState = {
  loaded: boolean;
  loading: boolean;
  error: string;
  snapshot?: ThMiniAppSessionWidgetSnapshot;
  pending: ThMiniAppAgentInvocationRequestEvent[];
  pendingVersion: number;
};

type CatalogState = {
  loading: boolean;
  catalog?: ThMiniAppAgentToolCatalog;
  error: string;
};

type AgentInvokedEvent = {
  invocationId: string;
  tool: string;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
  isError: boolean;
};

function sessionKey(instanceId: string, sessionId: string) {
  return `${instanceId}\u0000${sessionId}`;
}

function catalogKey(instanceId: string, appId: string) {
  return `${instanceId}\u0000${appId}`;
}

export function createThMiniAppWidgetStore() {
  const sessions = reactive<Record<string, SessionWidgetState>>({});
  const catalogs = reactive<Record<string, CatalogState>>({});
  const apps = reactive<Record<string, ThMiniAppRecord>>({});
  const appWidgets = reactive<Record<string, WidgetPreferences | undefined>>({});
  const appSurfaces = reactive<Record<string, WidgetSurface[] | undefined>>({});
  const instanceLoads = new Map<string, Promise<void>>();
  const instanceIds = new Set<string>();
  const instanceLoadGenerations = new Map<string, number>();
  const catalogLoadGenerations = new Map<string, number>();
  const invocationListeners = new Map<string, Set<(request: ThMiniAppAgentInvocationRequestEvent) => void>>();
  const cancellationListeners = new Map<string, Set<(event: ThMiniAppAgentInvocationCancelledEvent) => void>>();
  const invokedListeners = new Map<string, Set<(event: AgentInvokedEvent) => void>>();

  function ensureSession(instanceId: string, sessionId: string) {
    const key = sessionKey(instanceId, sessionId);
    sessions[key] ??= { loaded: false, loading: false, error: "", pending: [], pendingVersion: 0 };
    return sessions[key];
  }

  function notifyInvocation(key: string, request: ThMiniAppAgentInvocationRequestEvent) {
    for (const listener of invocationListeners.get(key) ?? []) listener(request);
  }

  function notifyCancellation(key: string, event: ThMiniAppAgentInvocationCancelledEvent) {
    for (const listener of cancellationListeners.get(key) ?? []) listener(event);
  }

  async function loadCatalog(instanceId: string, appId: string, options: { force?: boolean } = {}) {
    const key = catalogKey(instanceId, appId);
    catalogs[key] ??= { loading: false, error: "" };
    const state = catalogs[key];
    if (!options.force && (state.catalog || state.loading)) return state.catalog;
    if (options.force) state.catalog = undefined;
    const generation = (catalogLoadGenerations.get(key) ?? 0) + 1;
    catalogLoadGenerations.set(key, generation);
    state.loading = true;
    state.error = "";
    try {
      const catalog = await sharedControlPlaneClient.thMiniApps.agentToolCatalog(instanceId, appId);
      if (catalogLoadGenerations.get(key) === generation) state.catalog = catalog;
      return catalog;
    } catch (error) {
      if (catalogLoadGenerations.get(key) === generation) {
        state.error = error instanceof Error ? error.message : String(error);
      }
      return undefined;
    } finally {
      if (catalogLoadGenerations.get(key) === generation) state.loading = false;
    }
  }

  async function loadInstance(instanceId: string, options: { force?: boolean } = {}) {
    instanceIds.add(instanceId);
    if (!options.force && instanceLoads.has(instanceId)) return instanceLoads.get(instanceId);
    const generation = (instanceLoadGenerations.get(instanceId) ?? 0) + 1;
    instanceLoadGenerations.set(instanceId, generation);
    const loadPromise = (async () => {
      try {
        const [snapshot, eligibility] = await Promise.all([
          sharedControlPlaneClient.thMiniApps.snapshot(instanceId),
          sharedControlPlaneClient.thMiniApps.widgetEligibility(instanceId).catch(() => undefined),
        ]);
        if (instanceLoadGenerations.get(instanceId) !== generation) return;
        const prefix = `${instanceId}\u0000`;
        for (const key of Object.keys(apps)) if (key.startsWith(prefix)) delete apps[key];
        for (const key of Object.keys(appWidgets)) if (key.startsWith(prefix)) delete appWidgets[key];
        for (const key of Object.keys(appSurfaces)) if (key.startsWith(prefix)) delete appSurfaces[key];
        for (const app of snapshot.apps) apps[`${instanceId}\u0000${app.id}`] = app;
        for (const app of eligibility?.apps ?? []) {
          const key = `${instanceId}\u0000${app.appId}`;
          appWidgets[key] = app.widget;
          appSurfaces[key] = app.surfaces;
        }
      } finally {
        if (instanceLoadGenerations.get(instanceId) === generation) instanceLoads.delete(instanceId);
      }
    })();
    instanceLoads.set(instanceId, loadPromise);
    return loadPromise;
  }

  async function load(instanceId: string, sessionId: string, options: { force?: boolean } = {}) {
    const key = sessionKey(instanceId, sessionId);
    const state = ensureSession(instanceId, sessionId);
    if (state.loading || (state.loaded && !options.force)) return state;
    state.loading = true;
    state.error = "";
    const pendingVersion = state.pendingVersion;
    try {
      const [snapshot, invocations] = await Promise.all([
        sharedControlPlaneClient.thMiniApps.sessionWidget(instanceId, sessionId),
        sharedControlPlaneClient.thMiniApps.agentInvocations(instanceId, sessionId).catch(() => undefined),
      ]);
      if (!state.snapshot || snapshot.revision >= state.snapshot.revision) state.snapshot = snapshot;
      if (invocations) {
        const authoritative = invocations.invocations.filter((request) => Date.parse(request.expiresAt) > Date.now());
        if (state.pendingVersion === pendingVersion) {
          state.pending = authoritative;
        } else {
          const ids = new Set(authoritative.map((request) => request.invocationId));
          const arrivedDuringLoad = state.pending.filter((request) =>
            Date.parse(request.expiresAt) > Date.now() && !ids.has(request.invocationId));
          state.pending = [...authoritative, ...arrivedDuringLoad];
        }
      }
      state.loaded = true;
      if (snapshot.widget) void loadCatalog(instanceId, snapshot.widget.appId);
      for (const request of state.pending) notifyInvocation(key, request);
    } catch (error) {
      state.error = error instanceof Error ? error.message : String(error);
    } finally {
      state.loading = false;
    }
    return state;
  }

  async function dismiss(instanceId: string, sessionId: string, expectedRevision?: number) {
    const key = sessionKey(instanceId, sessionId);
    const state = ensureSession(instanceId, sessionId);
    const change = await sharedControlPlaneClient.thMiniApps.dismissSessionWidget(instanceId, sessionId, {
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    });
    if (!state.snapshot || change.snapshot.revision >= state.snapshot.revision) state.snapshot = change.snapshot;
    state.pending = [];
    state.pendingVersion += 1;
    state.loaded = true;
    return change;
  }

  function applyEvent(payload: unknown) {
    const change = ThMiniAppSessionWidgetChangedEventSchema.safeParse(payload);
    if (change.success) {
      const event = change.data;
      const key = sessionKey(event.instanceId, event.sessionId);
      const state = ensureSession(event.instanceId, event.sessionId);
      if (state.snapshot && event.revision <= state.snapshot.revision) return true;
      state.snapshot = {
        instanceId: event.instanceId,
        sessionId: event.sessionId,
        revision: event.revision,
        widget: event.widget,
      };
      state.loaded = true;
      if (state.pending.length) state.pendingVersion += 1;
      state.pending = [];
      if (event.widget) {
        const key = catalogKey(event.instanceId, event.widget.appId);
        const catalogRevision = catalogs[key]?.catalog?.appRevision;
        if (event.reason === "revision-changed" || (catalogRevision !== undefined && catalogRevision !== event.widget.appRevision)) {
          void loadInstance(event.instanceId, { force: true });
          void loadCatalog(event.instanceId, event.widget.appId, { force: true });
        } else {
          void loadCatalog(event.instanceId, event.widget.appId);
        }
      }
      return true;
    }
    const requested = ThMiniAppAgentInvocationRequestEventSchema.safeParse(payload);
    if (requested.success) {
      const event = requested.data;
      const key = sessionKey(event.instanceId, event.sessionId);
      const state = ensureSession(event.instanceId, event.sessionId);
      if (!state.pending.some((candidate) => candidate.invocationId === event.invocationId)) {
        state.pending = [...state.pending, event];
        state.pendingVersion += 1;
      }
      notifyInvocation(key, event);
      return true;
    }
    const cancelled = ThMiniAppAgentInvocationCancelledEventSchema.safeParse(payload);
    if (cancelled.success) {
      const event = cancelled.data;
      const key = sessionKey(event.instanceId, event.sessionId);
      const state = ensureSession(event.instanceId, event.sessionId);
      if (state.pending.some((candidate) => candidate.invocationId === event.invocationId)) {
        state.pending = state.pending.filter((candidate) => candidate.invocationId !== event.invocationId);
        state.pendingVersion += 1;
      }
      notifyCancellation(key, event);
      return true;
    }
    const invoked = ThMiniAppAgentInvokedEventSchema.safeParse(payload);
    if (invoked.success) {
      const event = invoked.data;
      const key = sessionKey(event.instanceId, event.sessionId);
      for (const listener of invokedListeners.get(key) ?? []) {
        listener({ invocationId: event.invocationId, tool: event.tool, annotations: event.annotations, isError: event.isError });
      }
      return true;
    }
    return false;
  }

  function subscribeInvocation(instanceId: string, sessionId: string, listener: (request: ThMiniAppAgentInvocationRequestEvent) => void) {
    const key = sessionKey(instanceId, sessionId);
    const listeners = invocationListeners.get(key) ?? new Set();
    listeners.add(listener);
    invocationListeners.set(key, listeners);
    const state = ensureSession(instanceId, sessionId);
    for (const request of state.pending) listener(request);
    return () => { listeners.delete(listener); if (!listeners.size) invocationListeners.delete(key); };
  }

  function subscribeInvoked(instanceId: string, sessionId: string, listener: (event: AgentInvokedEvent) => void) {
    const key = sessionKey(instanceId, sessionId);
    const listeners = invokedListeners.get(key) ?? new Set();
    listeners.add(listener);
    invokedListeners.set(key, listeners);
    return () => { listeners.delete(listener); if (!listeners.size) invokedListeners.delete(key); };
  }

  function subscribeCancellation(instanceId: string, sessionId: string, listener: (event: ThMiniAppAgentInvocationCancelledEvent) => void) {
    const key = sessionKey(instanceId, sessionId);
    const listeners = cancellationListeners.get(key) ?? new Set();
    listeners.add(listener);
    cancellationListeners.set(key, listeners);
    return () => { listeners.delete(listener); if (!listeners.size) cancellationListeners.delete(key); };
  }

  function removePending(instanceId: string, sessionId: string, invocationId: string) {
    const state = ensureSession(instanceId, sessionId);
    if (!state.pending.some((candidate) => candidate.invocationId === invocationId)) return;
    state.pending = state.pending.filter((candidate) => candidate.invocationId !== invocationId);
    state.pendingVersion += 1;
  }

  async function recoverOpen() {
    for (const instanceId of instanceIds) await loadInstance(instanceId, { force: true });
    for (const [key, state] of Object.entries(sessions)) {
      if (!state.loaded) continue;
      const [instanceId, sessionId] = key.split("\u0000");
      if (instanceId && sessionId) await load(instanceId, sessionId, { force: true });
    }
    for (const [key, state] of Object.entries(catalogs)) {
      if (!state.catalog) continue;
      const [instanceId, appId] = key.split("\u0000");
      if (instanceId && appId) {
        await loadCatalog(instanceId, appId, { force: true });
      }
    }
  }

  return {
    sessions,
    catalogs,
    apps,
    appWidgets,
    appSurfaces,
    applyEvent,
    dismiss,
    load,
    loadCatalog,
    loadInstance,
    recoverOpen,
    removePending,
    subscribeCancellation,
    subscribeInvocation,
    subscribeInvoked,
  };
}

export type ThMiniAppWidgetStore = ReturnType<typeof createThMiniAppWidgetStore>;

let sharedStore: ThMiniAppWidgetStore | undefined;

export function useThMiniAppWidgetStore() {
  sharedStore ??= createThMiniAppWidgetStore();
  return sharedStore;
}

export type SessionThMiniAppWidgetView = {
  appId: string;
  appRevision: number;
  preferences?: WidgetPreferences;
};
