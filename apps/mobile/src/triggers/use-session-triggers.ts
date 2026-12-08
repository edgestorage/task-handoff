import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { mobileTriggerStore } from './store';
import { useActiveTriggers } from './use-active-triggers';

export function useSessionTriggers(instanceId: string, sessionId: string, enabled = true) {
  const runtime = useMobileControlPlaneRuntime();
  const triggers = useActiveTriggers();
  const triggersRef = useRef(triggers);
  useEffect(() => {
    triggersRef.current = triggers;
  }, [triggers]);
  const controlPlaneId = runtime.controlPlaneId || '__booting__';
  const state = useSyncExternalStore(
    (listener) => mobileTriggerStore.subscribe(controlPlaneId, listener),
    () => mobileTriggerStore.sessionState(controlPlaneId, instanceId, sessionId),
    () => mobileTriggerStore.sessionState(controlPlaneId, instanceId, sessionId),
  );
  useEffect(() => {
    if (!enabled || !triggers.available || !instanceId || !sessionId) return;
    triggersRef.current.openSession(instanceId, sessionId);
    return () => triggersRef.current.closeSession(instanceId, sessionId);
  }, [enabled, instanceId, sessionId, triggers.available, controlPlaneId]);
  const entries = state.projection?.triggers ?? [];
  return useMemo(() => ({
    state,
    triggers: entries,
    count: entries.length,
    revision: state.projection?.revision ?? 0,
    refresh: () => triggers.refreshSession(instanceId, sessionId, true),
    applyTemplate: (templateId: string, input: Parameters<typeof triggers.applySessionTemplate>[3]) => triggers.applySessionTemplate(instanceId, sessionId, templateId, input),
    create: (input: Parameters<typeof triggers.createSessionTrigger>[2]) => triggers.createSessionTrigger(instanceId, sessionId, input),
    update: (sessionTriggerId: string, input: Parameters<typeof triggers.updateSessionTrigger>[3]) => triggers.updateSessionTrigger(instanceId, sessionId, sessionTriggerId, input),
    remove: (sessionTriggerId: string) => triggers.removeSessionTrigger(instanceId, sessionId, sessionTriggerId),
    cancel: (sessionTriggerId: string) => triggers.cancelSessionTrigger(instanceId, sessionId, sessionTriggerId),
    run: (sessionTriggerId: string, input?: Parameters<typeof triggers.runSessionTrigger>[3]) => triggers.runSessionTrigger(instanceId, sessionId, sessionTriggerId, input),
  }), [entries, instanceId, sessionId, state, triggers]);
}
