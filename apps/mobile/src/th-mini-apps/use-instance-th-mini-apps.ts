import { useCallback, useEffect, useRef, useState } from 'react';
import { applyThMiniAppChangeToSnapshot, compareThMiniAppsForLaunch } from '@task-handoff/control-plane-client';
import {
  ThMiniAppChangeEventSchema,
  canOpenThMiniAppTab,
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
  const currentSnapshot = useRef<ThMiniAppSnapshot | undefined>(undefined);

  const load = useCallback(async (signal?: AbortSignal) => {
    if (!enabled || !runtime.api) return undefined;
    const current = ++generation.current;
    controller.current?.abort();
    const nextController = new AbortController();
    controller.current = nextController;
    const abort = () => nextController.abort();
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    setLoading((value) => value || currentSnapshot.current?.instanceId !== instanceId);
    try {
      const next = await runtime.api.thMiniApps.snapshot(instanceId, nextController.signal);
      if (current !== generation.current || nextController.signal.aborted) return undefined;
      setSnapshot(next);
      currentSnapshot.current = next;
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
      currentSnapshot.current = undefined;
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
        if (snapshotChanged.success && snapshotChanged.data.instanceId === instanceId) {
          void load();
          return;
        }
        if (!appChanged.success || appChanged.data.instanceId !== instanceId) return;
        const current = currentSnapshot.current;
        const result = current && applyThMiniAppChangeToSnapshot(current, appChanged.data);
        if (!result || result.state === 'gap' || controller.current) {
          void load();
        } else if (result.state === 'applied') {
          currentSnapshot.current = result.snapshot;
          setSnapshot(result.snapshot);
        }
      },
      onConnectionError: () => undefined,
    });
  }, [enabled, instanceId, load, runtime.controlPlaneId, runtime.coordinator, scope]);

  const instanceSnapshot = enabled && snapshot?.instanceId === instanceId ? snapshot : undefined;
  return {
    activeApps: instanceSnapshot?.apps.filter((app) => app.status === 'active' && canOpenThMiniAppTab(app)).sort(compareThMiniAppsForLaunch) ?? [],
    error,
    loading,
    refresh,
    snapshot: instanceSnapshot,
  };
}
