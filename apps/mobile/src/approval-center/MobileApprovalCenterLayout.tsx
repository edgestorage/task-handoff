import { useSegments } from 'expo-router';
import type { ReactNode } from 'react';

import { isDeviceTrustPhase } from '../components/InitialSyncLoading';
import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { MobileApprovalCenterOverlay } from './MobileApprovalCenterOverlay';
import { MobileApprovalCenterProvider } from './use-mobile-approval-center';

const WORKSPACE_ROUTES = new Set([
  'nodes', 'instances', 'sessions', 'app-sessions', 'stories', 'history', 'triggers',
  'browser', 'remote-desktop', 'th-mini-apps',
]);

function useApprovalCenterHost() {
  const [root] = useSegments();
  const { deviceTrust, phase } = useMobileControlPlaneRuntime();
  if (deviceTrust && isDeviceTrustPhase(phase)) return;
  if (root === '(tabs)') return 'tabs';
  if (root && WORKSPACE_ROUTES.has(root)) return 'stack';
}

export function MobileApprovalCenterLayout({ children }: { children: ReactNode }) {
  const host = useApprovalCenterHost();
  return <MobileApprovalCenterProvider visible={Boolean(host)}>
    {children}
    {host === 'stack' ? <MobileApprovalCenterOverlay hasTabBar={false} /> : null}
  </MobileApprovalCenterProvider>;
}

export function TabApprovalCenterOverlay() {
  return useApprovalCenterHost() === 'tabs' ? <MobileApprovalCenterOverlay hasTabBar /> : null;
}
