import type { MobileControlPlaneProfile } from './profile';
import type { MobileControlPlaneRuntimePhase } from './use-mobile-control-plane-runtime';

function sessionRouteScope(pathname: string) {
  if (pathname === '/control-planes/add') return 'enrollment';
  if (pathname === '/cloud-account' || pathname === '/cloud-account-totp') return 'cloud-sign-in';
  if (pathname === '/cloud-control-planes' || pathname.startsWith('/cloud-account-')) return 'cloud-account';
  return 'control-plane';
}

export function mobileSessionRecoveryRoute(
  phase: MobileControlPlaneRuntimePhase,
  profile: MobileControlPlaneProfile | undefined,
  pathname: string,
) {
  if (phase !== 'session-expired' || profile?.access.kind !== 'direct' || sessionRouteScope(pathname) !== 'control-plane') return undefined;
  return {
    pathname: '/control-planes/add' as const,
    params: { reauthenticate: profile.identity.controlPlaneId },
  };
}

export function cloudAccountReauthenticationRoute(pathname: string) {
  if (sessionRouteScope(pathname) === 'cloud-sign-in') return undefined;
  return {
    pathname: '/cloud-account' as const,
    params: { reason: 'reauthentication' },
  };
}
