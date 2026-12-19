import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import type {
  ControlPlaneTriggerMutationFailure,
  ControlPlaneTriggerTemplateInput,
  SessionTriggerApplyTemplateInput,
  SessionTriggerCreateInput,
  SessionTriggerRunRequest,
  SessionTriggerUpdateInput,
} from '@task-handoff/protocol/triggers';

import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { MobileTriggerController } from './controller';
import { activeSessionTriggerKeys } from './presence';
import { mobileTriggerStore } from './store';

type TriggerMutationResult = {
  partialFailures: ControlPlaneTriggerMutationFailure[];
};

type ActiveTriggers = {
  available: boolean;
  activeSessionTriggerKeys: ReadonlySet<string>;
  state: ReturnType<typeof mobileTriggerStore.state>;
  create(input: ControlPlaneTriggerTemplateInput): Promise<unknown>;
  update(configHash: string, input: ControlPlaneTriggerTemplateInput): Promise<TriggerMutationResult>;
  remove(configHash: string): Promise<TriggerMutationResult>;
  bindSession(instanceId: string, sessionId: string, configHash: string): Promise<unknown>;
  unbindSession(instanceId: string, sessionId: string, reference: string, deploymentId?: string): Promise<unknown>;
  run(instanceId: string, configHash: string, deploymentId?: string): Promise<unknown>;
  openSession(instanceId: string, sessionId: string): void;
  closeSession(instanceId: string, sessionId: string): void;
  refreshSession(instanceId: string, sessionId: string, full?: boolean): Promise<void>;
  createSessionTrigger(instanceId: string, sessionId: string, input: SessionTriggerCreateInput): Promise<unknown>;
  applySessionTemplate(instanceId: string, sessionId: string, templateId: string, input: SessionTriggerApplyTemplateInput): Promise<unknown>;
  updateSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string, input: SessionTriggerUpdateInput): Promise<unknown>;
  removeSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string): Promise<unknown>;
  cancelSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string): Promise<unknown>;
  runSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string, input?: SessionTriggerRunRequest): Promise<unknown>;
  refresh(): Promise<void>;
};

const Context = createContext<ActiveTriggers | undefined>(undefined);

export function ActiveTriggersProvider({ children }: { children: ReactNode }) {
  const runtime = useMobileControlPlaneRuntime();
  const available = runtime.triggerCapability;
  const controller = useMemo(() => available && runtime.api && runtime.controlPlaneId
    ? new MobileTriggerController(runtime.controlPlaneId, runtime.api, mobileTriggerStore)
    : undefined, [available, runtime.api, runtime.controlPlaneId]);
  useEffect(() => {
    if (!controller || !runtime.coordinator) return;
    return runtime.coordinator.register({
      key: 'triggers',
      topics: ['triggers', 'instances'],
      start: (signal) => controller.start(signal),
      stop: () => controller.stop(),
      offline: () => controller.offline(),
      onEvent: (event) => { controller.applyEvent(event); },
      onConnectionError: (error) => controller.onConnectionError(error),
    });
  }, [controller, runtime.coordinator]);
  const fallbackId = runtime.controlPlaneId || '__booting__';
  const state = useSyncExternalStore(
    (listener) => mobileTriggerStore.subscribe(fallbackId, listener),
    () => mobileTriggerStore.state(fallbackId),
    () => mobileTriggerStore.state(fallbackId),
  );
  const invoke = useCallback(<T,>(action: (target: MobileTriggerController) => Promise<T>) => {
    if (!controller) return Promise.reject(new Error('Triggers are unavailable on this Control Plane.'));
    return action(controller);
  }, [controller]);
  const value = useMemo<ActiveTriggers>(() => ({
    available,
    activeSessionTriggerKeys: activeSessionTriggerKeys(state.presence.presences),
    state,
    create: (input) => invoke((target) => target.create(input)),
    update: (hash, input) => invoke((target) => target.update(hash, input)),
    remove: (hash) => invoke((target) => target.remove(hash)),
    bindSession: (instanceId, sessionId, hash) => invoke((target) => target.bindSession(instanceId, sessionId, hash)),
    unbindSession: (instanceId, sessionId, reference, deploymentId) => invoke((target) => target.unbindSession(instanceId, sessionId, reference, deploymentId)),
    run: (instanceId, hash, deploymentId) => invoke((target) => target.run(instanceId, hash, deploymentId)),
    openSession: (instanceId, sessionId) => { controller?.openSession(instanceId, sessionId); },
    closeSession: (instanceId, sessionId) => { controller?.closeSession(instanceId, sessionId); },
    refreshSession: (instanceId, sessionId, full) => invoke((target) => target.refreshSession(instanceId, sessionId, full)),
    createSessionTrigger: (instanceId, sessionId, input) => invoke((target) => target.createSessionTrigger(instanceId, sessionId, input)),
    applySessionTemplate: (instanceId, sessionId, templateId, input) => invoke((target) => target.applySessionTemplate(instanceId, sessionId, templateId, input)),
    updateSessionTrigger: (instanceId, sessionId, sessionTriggerId, input) => invoke((target) => target.updateSessionTrigger(instanceId, sessionId, sessionTriggerId, input)),
    removeSessionTrigger: (instanceId, sessionId, sessionTriggerId) => invoke((target) => target.removeSessionTrigger(instanceId, sessionId, sessionTriggerId)),
    cancelSessionTrigger: (instanceId, sessionId, sessionTriggerId) => invoke((target) => target.cancelSessionTrigger(instanceId, sessionId, sessionTriggerId)),
    runSessionTrigger: (instanceId, sessionId, sessionTriggerId, input) => invoke((target) => target.runSessionTrigger(instanceId, sessionId, sessionTriggerId, input)),
    refresh: () => invoke((target) => target.refresh()),
  }), [available, invoke, state]);
  return createElement(Context.Provider, { value }, children);
}

export function useActiveTriggers() {
  const value = useOptionalActiveTriggers();
  if (!value) throw new Error('useActiveTriggers must be used inside ActiveTriggersProvider.');
  return value;
}

export function useOptionalActiveTriggers() {
  return useContext(Context);
}
