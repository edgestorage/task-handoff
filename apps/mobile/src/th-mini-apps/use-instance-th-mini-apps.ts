import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ThMiniAppChangeEventSchema,
  ThMiniAppSnapshotChangedEventSchema,
  type ThMiniAppSnapshot,
} from '@task-handoff/protocol/th-mini-apps';

import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';

export function useInstanceThMiniApps(instanceId: string, scope: string, enabled = true) {
  const runtime = useMobileControlPlaneRuntime();
  const [snapshot, setSnapshot] = useState<ThMiniAppSnapshot>();
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState('');
  const controller = useRef<AbortController | undefined>(undefined);
  const generation = useRef(0);
  const hasSnapshot = useRef(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    if (!enabled || !runtime.api) return undefined;
    const current = ++generation.current;
    controller.current?.abort();
    const nextController = new AbortController();
    controller.current = nextController;
    const abort = () => nextController.abort();
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    setLoading((value) => value || !hasSnapshot.current);
    try {
      const next = await runtime.api.thMiniApps.snapshot(instanceId, nextController.signal);
      if (current !== generation.current || nextController.signal.aborted) return undefined;
      setSnapshot(next);
      hasSnapshot.current = true;
      setError('');
      return next;
    } catch (cause) {
      if (current !== generation.current || nextController.signal.aborted) return undefined;
      setError(cause instanceof Error ? cause.message : String(cause));
      return undefined;
    } finally {
      signal?.removeEventListener('abort', abort);
      if (controller.current === nextController) controller.current = undefined;
      if (current === generation.current) setLoading(false);
    }
  }, [enabled, instanceId, runtime.api]);

  const refresh = useCallback(async () => { await load(); }, [load]);

  useEffect(() => {
    if (!enabled) {
      hasSnapshot.current = false;
      let cancelled = false;
      queueMicrotask(() => {
        if (cancelled) return;
        setSnapshot(undefined);
        setLoading(false);
        setError('');
      });
      return () => { cancelled = true; };
    }
    if (!runtime.coordinator) {
      void load();
      return () => { controller.current?.abort(); };
    }
    return runtime.coordinator.register({
      key: `th-mini-apps:${runtime.controlPlaneId ?? 'none'}:${instanceId}:${scope}`,
      scope: 'page',
      topics: ['th-mini-apps'],
      snapshotTopics: ['th-mini-apps'],
      start: (signal) => load(signal),
      stop: () => { controller.current?.abort(); },
      offline: () => undefined,
      onEvent: (event) => {
        if (event.topic !== 'th-mini-apps') return;
        const snapshotChanged = ThMiniAppSnapshotChangedEventSchema.safeParse(event.payload);
        const appChanged = ThMiniAppChangeEventSchema.safeParse(event.payload);
        const changedInstance = snapshotChanged.success
          ? snapshotChanged.data.instanceId
          : appChanged.success ? appChanged.data.instanceId : undefined;
        if (changedInstance === instanceId) void load();
      },
      onConnectionError: () => undefined,
    });
  }, [enabled, instanceId, load, runtime.controlPlaneId, runtime.coordinator, scope]);

  return {
    activeApps: snapshot?.apps.filter((app) => app.status === 'active') ?? [],
    error,
    loading,
    refresh,
    snapshot,
  };
}
