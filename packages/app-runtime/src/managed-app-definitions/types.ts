import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { TaskHandoffStoragePaths } from "@task-handoff/core/storage/paths";
import type { AppCatalogItem, AppLaunchOptions, AppSession, ManagedAppDefinition } from "../types";

export type ManagedAppProviderContext = {
  env: NodeJS.ProcessEnv;
};

export type ManagedAppProviderCapabilities = {
  supportsCwdSelection?: boolean;
  supportsAiSessionResume?: boolean;
  supportsProfiles?: boolean;
};

export type ManagedAppRuntimeHost = {
  paths: TaskHandoffStoragePaths;
  allocatePort(kind: "vnc" | "websockify" | "web" | "cdp"): number;
  hasCommand(command: string, env?: NodeJS.ProcessEnv, cwd?: string): boolean;
  /**
   * `logHeader` labels a launch that must stay diagnosable from its log alone:
   * the invocation and lookup environment are written ahead of the child output.
   */
  spawnLogged(
    command: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    logDir: string,
    logName: string,
    cwd?: string,
    logHeader?: string,
    unsetEnvironment?: readonly string[],
  ): ChildProcessWithoutNullStreams;
  /** Resolves true once the owned process tree has exited, or false when it survived the kill deadline. */
  stopProcessTree(child: ChildProcessWithoutNullStreams, signal?: NodeJS.Signals): Promise<boolean>;
  waitForUnixSocket(socketPath: string, timeoutMs: number, getError?: () => Error | undefined): void;
  waitForHttp(url: string, headers: Record<string, string>, timeoutMs: number, getError?: () => Error | undefined): void;
  patchSession(sessionId: string, patch: { ai: AppSession["ai"] }): void;
  activeAppSessions(): AppSession[];
};

export type ManagedAppTtyLaunchInput = {
  app: AppCatalogItem;
  sessionId: string;
  sessionDir: string;
  logDir: string;
  command: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  args: string[];
  catalogArgs: string[];
  launchArgs: string[];
  resumeArgs: string[];
};

export type ManagedAppPreparedTtyLaunch = {
  args?: string[];
  env?: NodeJS.ProcessEnv;
  ttyMode?: NonNullable<AppSession["tty"]>["mode"];
  ai?: AppSession["ai"];
  lifecycle?: {
    processExited?(): void;
    spawnFailed?(): void;
    stop?(): void;
  };
};

export type ManagedAppGuiLaunchInput = {
  app: AppCatalogItem;
  sessionDir: string;
  automationPort: number;
  launch: AppLaunchOptions;
  launchArgs: string[];
  defaultArgs: string[];
};

export type ManagedAppProfileRecord = {
  id: string;
  name: string;
  directory: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ManagedAppProfilesRuntime = {
  list(): ManagedAppProfileRecord[];
  defaultProfileId(): string;
  create(name: string): ManagedAppProfileRecord;
  rename(profileId: string, name: string): ManagedAppProfileRecord;
  remove(profileId: string): void;
  setDefault(profileId: string): ManagedAppProfileRecord;
  usageBytes(profileId: string): Promise<number>;
  resolveLaunchProfile(profileId: string): ManagedAppProfileRecord;
};

export type ManagedAppWebLaunchInput = {
  app: AppCatalogItem;
  sessionDir: string;
  cwd: string;
  port: number;
  launch: AppLaunchOptions;
};

export type ManagedAppSharedResourceInfo = {
  kind: string;
  status: "running";
  details: Record<string, unknown>;
};

export type ManagedAppPrivateEnvironmentOptions = {
  preserveActive?: boolean;
};

export type ManagedAppSharedResource = {
  replacePrivateEnvironment?(env: NodeJS.ProcessEnv, options?: ManagedAppPrivateEnvironmentOptions): void;
  ensure(input: { app: AppCatalogItem; cwd: string; env: NodeJS.ProcessEnv }): ManagedAppSharedResourceInfo;
  acquire(command: string, cwd: string, env: NodeJS.ProcessEnv, consumerId: string): ManagedAppSharedResourceInfo;
  release(consumerId: string): void;
  info(): ManagedAppSharedResourceInfo | undefined;
  privateConnection?(): { endpoint: string; headers: Record<string, string> } | undefined;
  projectSessionAi?(): AppSession["ai"];
};

export type ManagedAppRuntimeExtension = {
  prepareTtyLaunch?(input: ManagedAppTtyLaunchInput): ManagedAppPreparedTtyLaunch;
  prepareGuiArgs?(input: ManagedAppGuiLaunchInput): string[];
  prepareWebSession?(input: ManagedAppWebLaunchInput): void;
  managedEnvironmentChanged?(): void;
  /** Stops the extension's shared backend and reports whether its process tree exited. */
  stopAll?(): void | Promise<boolean>;
  sharedResource?: ManagedAppSharedResource;
  profiles?: ManagedAppProfilesRuntime;
};

export interface ManagedAppProvider {
  readonly id: string;
  readonly optional?: boolean;
  readonly capabilities?: ManagedAppProviderCapabilities;
  aiSessionResumeArgs?(providerSessionId: string): string[];
  matchesRuntime?(app: AppCatalogItem): boolean;
  createRuntime?(host: ManagedAppRuntimeHost): ManagedAppRuntimeExtension;
  enabled?(context: ManagedAppProviderContext): boolean;
  definition(context: ManagedAppProviderContext): ManagedAppDefinition;
}

export type ManagedAppRegistryOptions = {
  includeOptional?: boolean;
  env?: NodeJS.ProcessEnv;
};
