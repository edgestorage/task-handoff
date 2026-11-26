import type { ControlPlaneInstanceAction } from '@task-handoff/protocol/control-plane-directory';
import type { MiniAppRecord } from '@task-handoff/protocol/mini-apps';

export type InstanceDetailStatusTone = 'healthy' | 'error' | 'muted';

export type InstanceDetailContentProps = {
  actions: readonly ControlPlaneInstanceAction[];
  activeSessionCount: number;
  error?: { code: string; message: string };
  heartbeat: string;
  lifecycleAction?: ControlPlaneInstanceAction;
  miniApps: readonly MiniAppRecord[];
  miniAppsAvailable: boolean;
  miniAppsError?: string;
  miniAppsLoading: boolean;
  nodeName: string;
  onCreateSession(): void;
  onLifecycleAction(action: ControlPlaneInstanceAction): void;
  onOpenMiniApp(app: MiniAppRecord): void;
  onRefreshMiniApps(): void;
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
