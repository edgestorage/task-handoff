import * as Linking from 'expo-linking';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ActivityScope } from '@task-handoff/protocol/node-notifications';

import { useActiveAiSessions, useActiveAiSessionsRuntime } from '../ai-sessions/use-active-sessions';
import { useActiveDirectoryInstances } from '../directories/use-directories';
import { useI18n } from '../i18n';
import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { nativePush, syncActivitySubscription } from '../notifications/devices';
import { subscribeToAppLifecycle } from '../platform/lifecycle';
import { diagnosticLog, getDiagnosticLogsEnabled, subscribeDiagnosticLogs } from '../observability/diagnostic-logs';
import { projectSessionTaskStatus, projectTaskStatus } from './model';
import { syncTaskStatusSurfaces } from './runtime';
import { useTaskStatusSettings } from './settings';

function LocalActivityStream({ instanceId, sessionId }: { instanceId: string; sessionId: string }) {
  const { watchActiveMessage } = useActiveAiSessionsRuntime();
  useEffect(() => watchActiveMessage?.(instanceId, sessionId), [instanceId, sessionId, watchActiveMessage]);
  return null;
}

export function TaskStatusSurface() {
  const { controlPlaneId, state } = useActiveAiSessions();
  const snapshot = state.snapshot;
  const messages = useMemo(() => Object.values(state.messages), [state.messages]);
  const instances = useActiveDirectoryInstances();
  const { t, locale } = useI18n();
  const { profile, api, phase, liveActivityCapability } = useMobileControlPlaneRuntime();
  const { autoStart, available, loaded, stopTracking, trackedSession } = useTaskStatusSettings();
  const instanceNames = useMemo(
    () => new Map(instances.map((instance) => [instance.id, instance.name])),
    [instances],
  );
  const onlineInstances = useMemo(() => instances.length
    ? new Set(instances.filter((instance) => instance.connectionStatus === 'online').map((instance) => instance.id))
    : undefined, [instances]);
  const visibleSnapshot = useMemo(() => !snapshot || !onlineInstances ? snapshot : {
    ...snapshot,
    instances: snapshot.instances.filter((entry) => onlineInstances.has(entry.instanceId)),
  }, [onlineInstances, snapshot]);
  const projection = useMemo(
    () => projectTaskStatus(visibleSnapshot, instanceNames, t, messages),
    [instanceNames, messages, t, visibleSnapshot],
  );
  const liveActivityProjection = useMemo(() => {
    if (autoStart) return projection;
    if (!trackedSession || trackedSession.controlPlaneId !== controlPlaneId) return undefined;
    const session = visibleSnapshot?.instances
      .find((entry) => entry.instanceId === trackedSession.instanceId)
      ?.aiSessions.sessions.find((candidate) => candidate.id === trackedSession.sessionId);
    return session
      ? projectSessionTaskStatus(
        session,
        instanceNames.get(trackedSession.instanceId) || trackedSession.instanceId,
        t,
        messages,
        trackedSession.instanceId,
      )
      : undefined;
  }, [autoStart, controlPlaneId, instanceNames, messages, projection, t, trackedSession, visibleSnapshot]);
  const endLiveActivity = autoStart
    ? Boolean(visibleSnapshot && !liveActivityProjection?.shouldShowLiveActivity)
      : trackedSession
      ? Boolean(controlPlaneId && (trackedSession.controlPlaneId !== controlPlaneId || visibleSnapshot) && !liveActivityProjection?.shouldShowLiveActivity)
      : true;
  const activityUrl = !autoStart && trackedSession
    ? Linking.createURL(`/sessions/${encodeURIComponent(trackedSession.instanceId)}/${encodeURIComponent(trackedSession.sessionId)}`)
    : Linking.createURL('/');

  const target = useMemo<ActivityScope | undefined>(() => {
    if (autoStart) return { kind: 'summary' };
    if (trackedSession && trackedSession.controlPlaneId === profile?.identity.controlPlaneId) {
      return { kind: 'session', instanceId: trackedSession.instanceId, sessionId: trackedSession.sessionId };
    }
  }, [autoStart, profile, trackedSession]);
  const [local, setLocal] = useState<{ profile: typeof profile; target: typeof target }>();
  const [generation, refresh] = useState(0);
  const foreground = useRef<boolean | undefined>(undefined);
  const connected = phase === 'connected';
  const remoteAvailable = !!nativePush?.configured && !!nativePush.activityRegistration;
  const localOnly = !remoteAvailable || (local?.profile === profile && local?.target === target && !!local);

  useEffect(() => {
    if (!nativePush?.setActivityDiagnostics) return;
    const configure = () => nativePush?.setActivityDiagnostics?.(getDiagnosticLogsEnabled());
    configure();
    return subscribeDiagnosticLogs(configure);
  }, []);

  useEffect(() => {
    if (!available || !remoteAvailable) return;
    const unsubscribe = subscribeToAppLifecycle((phase) => {
      const resumed = foreground.current === false && phase === 'active';
      foreground.current = phase === 'active';
      if (resumed) refresh((value) => value + 1);
    });
    const subscription = nativePush?.addListener('activityChanged', () => refresh((value) => value + 1));
    return () => { unsubscribe(); subscription?.remove(); };
  }, [available, remoteAvailable]);

  useEffect(() => {
    if (!available || !loaded || !profile || !remoteAvailable || (target && !connected)) return;
    if (target && (!foreground.current || liveActivityCapability === undefined)) {
      diagnosticLog.info('activity.subscription.deferred', { reason: !foreground.current ? 'background' : 'unverified-identity' });
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const renew = (remaining: number) => {
      const delay = Math.min(remaining, 2_147_483_647);
      timer = setTimeout(() => {
        if (remaining > delay) renew(remaining - delay);
        else refresh((value) => value + 1);
      }, delay);
    };
    void syncActivitySubscription(api, profile, liveActivityCapability ? target : undefined,
      locale === 'zh-CN' ? 'zh' : 'en', () => live).then((expiresAt) => {
      if (!live) return;
      setLocal(expiresAt ? undefined : { profile, target });
      if (expiresAt) {
        const remaining = Date.parse(expiresAt) - Date.now();
        renew(Math.max(1000, remaining > 60_000 ? remaining - 59_000 : remaining));
      }
    }).catch(() => {
      if (!live) return;
      diagnosticLog.warn('activity.subscription.failed', { scope: target?.kind });
      setLocal({ profile, target });
    });
    return () => { live = false; clearTimeout(timer); };
  }, [api, available, connected, generation, liveActivityCapability, loaded, locale, profile, remoteAvailable, target]);

  useEffect(() => {
    if (!available || !loaded) return;
    let live = true;
    void syncTaskStatusSurfaces({
      controlPlaneId,
      widget: projection.props,
      ...(localOnly && liveActivityProjection?.shouldShowLiveActivity ? { liveActivity: liveActivityProjection.props } : {}),
      ...(localOnly && endLiveActivity ? { endLiveActivity: true } : {}),
      ...(!localOnly && { remote: true }),
    }, activityUrl).then(() => {
      if (live && trackedSession && !autoStart && endLiveActivity) {
        void stopTracking();
      }
      return undefined;
    }).catch((error) => {
      if (__DEV__) console.warn('Could not update task status widgets', error);
    });
    return () => { live = false; };
  }, [activityUrl, autoStart, available, controlPlaneId, endLiveActivity, liveActivityProjection, loaded, localOnly, projection.props, stopTracking, trackedSession]);

  if (!available || !loaded || !localOnly || !target || !visibleSnapshot || !connected) return null;
  return visibleSnapshot.instances.flatMap(({ instanceId, aiSessions }) => aiSessions.sessions
    .filter((session) => session.status === 'running' && (target.kind === 'summary'
      || (target.instanceId === instanceId && target.sessionId === session.id)))
    .map((session) => <LocalActivityStream key={JSON.stringify([controlPlaneId, instanceId, session.id])}
      instanceId={instanceId} sessionId={session.id} />));
}
