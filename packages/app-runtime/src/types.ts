export type AppKind = "tty" | "gui" | "web";
export type AppSessionStatus = "created" | "running" | "stopping" | "stopped" | "exited" | "failed";
export type AppTerminalSnapshot = {
  title: string;
  status: AppSessionStatus;
  cwd?: string;
  content: string;
  lineCount: number;
  columnCount: number;
  truncated: boolean;
};
export type AppDisplayTarget = {
  mode: "isolated" | "shared";
  id?: string;
  autoCreate?: boolean;
};

export type AppCatalogItem = {
  id: string;
  name: string;
  kind: AppKind;
  description?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  display?: {
    width?: number;
    height?: number;
    depth?: number;
  };
  defaultDisplayTarget?: AppDisplayTarget;
  automation?: {
    type: "cdp";
    portArg?: string;
    endpointPath?: string;
  };
  web?: {
    portArg?: string;
    readyPath?: string;
  };
};

export type ManagedAppDetectionRule = {
  type: "launcher-executable" | "executable";
  command?: string;
  versionArgs?: string[];
};

export type ManagedAppRecipePlatform = "linux" | "darwin" | "win32" | "freebsd" | "openbsd" | "aix" | "sunos";
export type ManagedAppRecipeArch = "x64" | "arm64" | "arm" | "ia32" | "ppc64" | "s390x" | "riscv64";
export type ManagedAppRecipePrivilege = "user" | "passwordless-sudo" | "root";

type ManagedAppRecipeConstraint = {
  platforms: ManagedAppRecipePlatform[];
  arches?: ManagedAppRecipeArch[];
  privilege?: ManagedAppRecipePrivilege;
};

export type ManagedAppRecipeLibc = "gnu" | "musl";

export type ManagedAppRecipeTarget = {
  libc?: ManagedAppRecipeLibc;
};

export type BundledInstallRecipe = ManagedAppRecipeConstraint & {
  type: "bundled";
};

export type SystemPackageInstallRecipe = ManagedAppRecipeConstraint & {
  type: "system-package";
  installer: "apt" | "dnf" | "brew";
  packages: string[];
};

export type NodePackageInstallRecipe = ManagedAppRecipeConstraint & {
  type: "node-package";
  installer: "npm";
  packages: string[];
  binName?: string;
  /** Install into the instance managed app root instead of the system npm prefix. */
  managed?: boolean;
  /** Exact npm version used for install and update when managed. */
  version?: string;
};

/**
 * A platform-native executable distributed as a verified archive. Some apps
 * use npm as their artifact source: installation downloads and verifies the
 * tarball over HTTPS without invoking npm, Node, or package lifecycle scripts.
 */
export type NativePackageInstallRecipe = ManagedAppRecipeConstraint & {
  type: "native-package";
  libc?: ManagedAppRecipeLibc;
  package: string;
  packageVersion: string;
  /** Exact component version used by update checks. */
  version: string;
  integrity: string;
  launchPath: string;
  tarballUrl?: string;
};

/**
 * A platform-native npm package whose exact version and integrity are resolved
 * for an explicit install, update, or update check. npm is only the artifact
 * source; an executor must receive the concrete NativePackageInstallRecipe and
 * never invoke the npm executable or package lifecycle scripts.
 */
export type RegistryNativePackageInstallRecipe = ManagedAppRecipeConstraint & {
  type: "registry-native-package";
  libc?: ManagedAppRecipeLibc;
  /** Resolves to `<packagePrefix>-<platform>-<arch>` on npm. */
  packagePrefix: string;
  /** npm dist-tag used only to discover an exact version. */
  distTag?: string;
  launchPath: string;
};

export type ArchiveInstallRecipe = ManagedAppRecipeConstraint & {
  type: "archive";
  url: string;
  sha256: string;
  format: "tar.gz" | "tar.xz" | "zip";
  installRoot: string;
};

/** Private ownership layout; never eligible for download/install/update. */
export type ArchiveOwnershipRecipe = ManagedAppRecipeConstraint & { type: "archive-ownership"; installRoot: string };

export type InstallRecipe = ArchiveOwnershipRecipe | BundledInstallRecipe | SystemPackageInstallRecipe | NodePackageInstallRecipe | NativePackageInstallRecipe | RegistryNativePackageInstallRecipe | ArchiveInstallRecipe;

export type ManagedAppDefinition = {
  launcher: AppCatalogItem;
  /** Kept addressable by app id but omitted from app management listings. */
  hiddenFromAppManagement?: boolean;
  /**
   * Whether the app can be started as an app session. Management-only apps set
   * this to `false`: they can be installed and uninstalled through App
   * management, but never enter the launch catalog or accept launch requests.
   */
  launchable?: boolean;
  detection: ManagedAppDetectionRule[];
  distribution: {
    recipes: InstallRecipe[];
  };
};

export type ManagedAppDetectionResult = {
  state: "installed" | "not-installed" | "broken";
  executablePaths: string[];
  version?: string;
};

export type AppLaunchOptions = {
  title?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  /**
   * App-provider-defined launch profile selection. Only providers that
   * declare `supportsProfiles` may interpret it; the chromium provider maps
   * it to a persistent browser profile directory.
   */
  profileId?: string;
  display?: {
    width?: number;
    height?: number;
    depth?: number;
  };
  displayTarget?: AppDisplayTarget;
  aiSessionResume?: {
    aiSessionId: string;
    providerSessionId: string;
  };
};

export type AppSession = {
  id: string;
  appId: string;
  title: string;
  kind: AppKind;
  status: AppSessionStatus;
  createdAt: string;
  updatedAt: string;
  workspace: {
    cwd: string;
  };
  launch?: AppLaunchOptions;
  tty?: {
    webPath: string;
    shell: string;
    cwd: string;
    mode?: "pty" | "claude-attach";
  };
  display?: {
    display: string;
    mode?: "isolated" | "shared";
    displaySessionId?: string;
    width: number;
    height: number;
    depth: number;
    xPid?: number;
    wmPid?: number;
    compositorPid?: number;
    xauthority?: string;
  };
  vnc?: {
    backend?: "novnc" | "kasmvnc";
    host: string;
    port: number;
    websockifyPort?: number;
    webPath: string;
    noVncPath: string;
  };
  web?: {
    host: string;
    port: number;
    webPath: string;
    readyPath?: string;
  };
  automation?: {
    type: "cdp";
    endpoint: string;
    port: number;
  };
  process?: {
    pid?: number;
    command: string;
    exitCode?: number | null;
    signal?: string | null;
  };
  ai?: {
    agent?: "codex" | "claude" | string;
    activeThreadId?: string;
    threadIds?: string[];
    appServer?: {
      transport: "unix" | "ws";
      endpoint: string;
      /** AF_UNIX endpoints only; the websocket transport has no filesystem entity. */
      socketPath?: string;
      /** Capability token file the websocket transport authenticates with. */
      tokenFile?: string;
      proxyEndpoint?: string;
      proxyPort?: number;
      pid?: number;
      command: string;
      args: string[];
      logPath?: string;
      status: "starting" | "running" | "exited" | "failed";
      exitCode?: number | null;
      signal?: string | null;
    };
    claude?: {
      short: string;
      controlSock: string;
      providerSessionId?: string;
      pid?: number;
      cwd?: string;
      state?: string;
      tempo?: string;
      cliVersion?: string;
      source?: string;
    };
  };
  paths: {
    sessionDir: string;
    logDir: string;
  };
  error?: {
    code: string;
    message: string;
  };
};

export type AppAutomationStatus = {
  sessionId: string;
  type: "cdp";
  endpoint: string;
  port: number;
  ready: boolean;
  browser?: string;
  protocolVersion?: string;
  webSocketDebuggerUrl?: string;
  error?: {
    code: string;
    message: string;
  };
};
