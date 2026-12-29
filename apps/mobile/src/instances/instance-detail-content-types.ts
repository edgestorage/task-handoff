import type { ControlPlaneInstanceAction } from '@task-handoff/protocol/control-plane-directory';
import type { ThMiniAppRecord } from '@task-handoff/protocol/th-mini-apps';

export type InstanceDetailStatusTone = 'healthy' | 'error' | 'muted';

export type InstanceDetailContentProps = {
  actions: readonly ControlPlaneInstanceAction[];
  activeSessionCount: number;
  error?: { code: string; message: string };
  heartbeat: string;
  lifecycleAction?: ControlPlaneInstanceAction;
  thMiniApps: readonly ThMiniAppRecord[];
  thMiniAppsAvailable: boolean;
  thMiniAppsError?: string;
  thMiniAppsLoading: boolean;
  nodeName: string;
  onCreateSession(): void;
  onLifecycleAction(action: ControlPlaneInstanceAction): void;
  onOpenThMiniApp(app: ThMiniAppRecord): void;
  onOpenThMiniAppCatalog(): void;
  onRefreshThMiniApps(): void;
  onShowHistory(): void;
  onShowSessions(): void;
  onShowWorktrees(): void;
  onOpenRemoteDesktop(): void;
  problemSessionCount: number;
  protocol: string;
  protocolCompatible: boolean;
  protocolWarning?: string;
  runtime: string;
  remoteDesktopAvailable: boolean;
  status: string;
  statusTone: InstanceDetailStatusTone;
  workspace: string;
};
