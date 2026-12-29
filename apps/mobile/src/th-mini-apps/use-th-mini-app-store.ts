import { useCallback, useEffect, useRef, useState } from 'react';
import {
  TH_MINI_APP_CATALOG_CHANGED_EVENT_TYPE,
  ThMiniAppCatalogChangedEventSchema,
  type ThMiniAppCatalogMutationResult,
  type ThMiniAppCatalogSnapshot,
  type ThMiniAppCatalogSourceCreateInput,
  type ThMiniAppCatalogSourceUpdateInput,
} from '@task-handoff/protocol/th-mini-app-catalog';

import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';

export function useThMiniAppStore(scope: string, enabled = true) {
  const { api, coordinator, controlPlaneId } = useMobileControlPlaneRuntime();
  const [snapshot, setSnapshot] = useState<ThMiniAppCatalogSnapshot>();
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<unknown>(undefined);
  const snapshotRef = useRef<ThMiniAppCatalogSnapshot | undefined>(undefined);
  const desiredRevision = useRef<number | undefined>(undefined);
  const hasSnapshot = useRef(false);
  const generation = useRef(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const inFlight = useRef<Promise<ThMiniAppCatalogSnapshot | undefined> | undefined>(undefined);
  const pendingFollowUp = useRef(false);
  const refreshRef = useRef<(() => Promise<ThMiniAppCatalogSnapshot | undefined>) | undefined>(undefined);

  const applySnapshot = useCallback((next: ThMiniAppCatalogSnapshot) => {
    const current = snapshotRef.current;
    if (current && next.catalogRevision < current.catalogRevision) return current;
    snapshotRef.current = next;
    hasSnapshot.current = true;
    setSnapshot(next);
    setError(undefined);
    return next;
  }, []);

  const load = useCallback(async (signal?: AbortSignal, force = false) => {
    if (!enabled || !api) return undefined;
    if (inFlight.current && !force) {
      pendingFollowUp.current = true;
      return inFlight.current;
    }
    const current = ++generation.current;
    controller.current?.abort();
    const nextController = new AbortController();
    controller.current = nextController;
    const abort = () => nextController.abort();
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    if (force || !hasSnapshot.current) setLoading(true);
    let request: Promise<ThMiniAppCatalogSnapshot | undefined>;
    request = (async () => {
      const first = await api.thMiniApps.storeCatalog(nextController.signal);
      if (current !== generation.current || nextController.signal.aborted) return undefined;
      let next = applySnapshot(first);
      for (let attempt = 1; attempt < 3
        && current === generation.current
        && !nextController.signal.aborted
        && desiredRevision.current !== undefined
        && desiredRevision.current > next.catalogRevision; attempt += 1) {
        const fetched = await api.thMiniApps.storeCatalog(nextController.signal);
        if (current !== generation.current || nextController.signal.aborted) return undefined;
        next = applySnapshot(fetched);
      }
      return current === generation.current && !nextController.signal.aborted ? next : undefined;
    })().catch((cause) => {
      if (current === generation.current && !nextController.signal.aborted) {
        setError(cause);
      }
      return undefined;
    }).finally(() => {
      signal?.removeEventListener('abort', abort);
      if (controller.current === nextController) controller.current = undefined;
      if (inFlight.current === request) inFlight.current = undefined;
      if (current === generation.current) setLoading(false);
      if (pendingFollowUp.current) {
        pendingFollowUp.current = false;
        if (current === generation.current
          && desiredRevision.current !== undefined
          && desiredRevision.current > (snapshotRef.current?.catalogRevision ?? -1)) {
          void refreshRef.current?.();
        }
      }
    });
    inFlight.current = request;
    return request;
  }, [api, applySnapshot, enabled]);

  useEffect(() => {
    refreshRef.current = () => load(undefined, false);
  }, [load]);

  const applyEvent = useCallback((payload: unknown) => {
    const parsed = ThMiniAppCatalogChangedEventSchema.safeParse(payload);
    if (!parsed.success || parsed.data.type !== TH_MINI_APP_CATALOG_CHANGED_EVENT_TYPE) {
      void load();
      return false;
    }
    desiredRevision.current = Math.max(desiredRevision.current ?? 0, parsed.data.catalogRevision);
    if (parsed.data.catalogRevision > (snapshotRef.current?.catalogRevision ?? -1)) void load();
    return true;
  }, [load]);

  const addSource = useCallback(async (input: ThMiniAppCatalogSourceCreateInput): Promise<ThMiniAppCatalogMutationResult> => {
    if (!api) throw new Error('No active Control Plane is available.');
    const result = await api.thMiniApps.addStoreCatalogSource(input);
    applySnapshot(result.snapshot);
    return result;
  }, [api, applySnapshot]);

  const updateSource = useCallback(async (sourceId: string, input: ThMiniAppCatalogSourceUpdateInput): Promise<ThMiniAppCatalogMutationResult> => {
    if (!api) throw new Error('No active Control Plane is available.');
    const result = await api.thMiniApps.updateStoreCatalogSource(sourceId, input);
    applySnapshot(result.snapshot);
    return result;
  }, [api, applySnapshot]);

  const refreshSource = useCallback(async (sourceId: string): Promise<ThMiniAppCatalogMutationResult> => {
    if (!api) throw new Error('No active Control Plane is available.');
    const result = await api.thMiniApps.refreshStoreCatalogSource(sourceId);
    applySnapshot(result.snapshot);
    return result;
  }, [api, applySnapshot]);

  const removeSource = useCallback(async (sourceId: string): Promise<ThMiniAppCatalogMutationResult> => {
    if (!api) throw new Error('No active Control Plane is available.');
    const result = await api.thMiniApps.removeStoreCatalogSource(sourceId);
    applySnapshot(result.snapshot);
    return result;
  }, [api, applySnapshot]);

  const refresh = useCallback(() => load(undefined, true), [load]);

  useEffect(() => {
    if (!enabled) {
      generation.current += 1;
      controller.current?.abort();
      controller.current = undefined;
      inFlight.current = undefined;
      pendingFollowUp.current = false;
      snapshotRef.current = undefined;
      desiredRevision.current = undefined;
      hasSnapshot.current = false;
      let cancelled = false;
      queueMicrotask(() => {
        if (cancelled) return;
        setSnapshot(undefined);
        setLoading(false);
        setError(undefined);
      });
      return () => { cancelled = true; };
    }
    const stop = () => {
      generation.current += 1;
      controller.current?.abort();
      controller.current = undefined;
      inFlight.current = undefined;
      pendingFollowUp.current = false;
    };
    if (!coordinator) {
      void load(undefined, true);
      return stop;
    }
    return coordinator.register({
      key: `th-mini-app-store:${controlPlaneId ?? 'none'}:${scope}`,
      topics: ['th-mini-app-catalog'],
      snapshotTopics: ['th-mini-app-catalog'],
      start: (signal) => load(signal, true),
      stop,
      offline: () => undefined,
      onEvent: (event) => {
        if (event.topic !== 'th-mini-app-catalog' && event.type !== TH_MINI_APP_CATALOG_CHANGED_EVENT_TYPE) return;
        applyEvent(event.payload);
      },
      onConnectionError: () => undefined,
    });
  }, [applyEvent, controlPlaneId, coordinator, enabled, load, scope]);

  return {
    addSource,
    error,
    loading,
    refresh,
    refreshSource,
    removeSource,
    snapshot,
    updateSource,
  };
}
