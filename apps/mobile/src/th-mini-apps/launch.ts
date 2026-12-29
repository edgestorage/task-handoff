import { router } from 'expo-router';
import * as Crypto from 'expo-crypto';
import { supportsDirectoryThMiniApps } from '@task-handoff/protocol/control-plane-directory';
import { isMobileFeatureEnabled } from '../platform/build-variant';

export function mobileThMiniAppsAvailable(capabilities: unknown) {
  return isMobileFeatureEnabled('thMiniApps') && supportsDirectoryThMiniApps(capabilities);
}

export function openThMiniAppCatalog(instanceId: string) {
  router.push({ pathname: '/instances/[instanceId]/th-mini-apps' as never, params: { instanceId } });
}

type SessionOrigin = { controlPlaneId: string; sessionId: string };
let pending: { instanceId: string; appId: string; token: string; origin: SessionOrigin; expires: number } | undefined;

export function takeMiniAppOrigin(instanceId: string, appId: string, token: string) {
  if (!pending || pending.token !== token || pending.instanceId !== instanceId || pending.appId !== appId) return;
  const launch = pending;
  pending = undefined;
  return launch.expires > Date.now() ? launch.origin : undefined;
}

export function openThMiniApp(instanceId: string, appId: string, origin?: SessionOrigin) {
  pending = origin ? { instanceId, appId, token: Crypto.randomUUID(), origin, expires: Date.now() + 30_000 } : undefined;
  router.push({ pathname: '/th-mini-apps/[instanceId]/[appId]' as never, params: { instanceId, appId, ...(pending ? { launch: pending.token } : {}) } });
}
