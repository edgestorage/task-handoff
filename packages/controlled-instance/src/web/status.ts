import type { RemoteDesktopCapabilities } from "@task-handoff/protocol/remote-desktop";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AppCatalogRepository, executablePath } from "@task-handoff/app-runtime/catalog";
import { AppRuntimeManager } from "@task-handoff/app-runtime/runtime";
import type { AppInstallEnvironmentManager } from "./app-install-environment";
import { createAiSessionRegistry } from "@task-handoff/ai-session-runtime";
import type { TaskHandoffStoragePaths } from "@task-handoff/core/storage/paths";
import { controlledInstancePackageVersionResolver } from "@task-handoff/core/core/package-version";
import {
  APP_INSTALL_ENVIRONMENT_PROTOCOL_VERSION,
  CONTROL_PLANE_PROTOCOL_VERSION,
  ControlledInstanceCapabilitiesSchema,
  type AiSessionTimelineCapabilities,
  type AiSessionProviderCapability,
  type ControlledInstanceCapabilities,
} from "@task-handoff/protocol/control-plane";
import type { EmbeddedBrowserChannelCapabilities } from "@task-handoff/protocol/embedded-browser-control";
import { thctlInstanceConnectionsCapability } from "./thctl-instance-connections.ts";
import { workspaceGitEnvironmentValue } from "@task-handoff/protocol/workspace-git";
import { INSTANCE_SHELL_PROTOCOL_VERSION } from "@task-handoff/protocol/instance-shell";
import { supportedThMiniAppCapabilities, unsupportedThMiniAppCapabilities } from "@task-handoff/protocol/th-mini-apps";
import {
  TH_MINI_APP_DEBUG_MCP_TOOL,
  TH_MINI_APP_DEBUG_PROFILE,
  TH_MINI_APP_DEBUG_PROTOCOL_VERSION,
} from "@task-handoff/protocol/th-mini-app-debug";
import type { ThMiniAppEngineCapability } from "@task-handoff/th-mini-app-protocol";
import { SessionTriggerStore } from "../triggers/session-trigger-store";
import { projectTriggerV1Index } from "../triggers/v1-projection";

// The controlled-instance artifact is hot-swapped inside an older base image.
// TASK_HANDOFF_VERSION describes that image and must not override the active
// artifact's own package manifest.
export const packageVersion = controlledInstancePackageVersionResolver();

function optionalEnv(name: string) {
  const value = process.env[name]?.trim();
  return value || undefined;
}

function buildInfo() {
  return {
    component: "controlled-instance",
    packageName: "@task-handoff/controlled-instance",
    packageVersion: packageVersion(),
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    buildId: optionalEnv("TASK_HANDOFF_BUILD_ID"),
    builtAt: optionalEnv("TASK_HANDOFF_BUILT_AT"),
    gitCommit: optionalEnv("TASK_HANDOFF_GIT_COMMIT"),
    imageRef: optionalEnv("TASK_HANDOFF_IMAGE_REF"),
    imageDigest: optionalEnv("TASK_HANDOFF_IMAGE_DIGEST"),
  };
}

export function controlledMode() {
  return process.env.TASK_HANDOFF_CONTROL_MODE === "controlled";
}

function storageDiagnostic(paths: TaskHandoffStoragePaths) {
  const nearestExistingDirectory = (inputPath: string) => {
    let current = inputPath;
    while (!fs.existsSync(current)) {
      const parent = path.dirname(current);
      if (parent === current) {
        return current;
      }
      current = parent;
    }
    const stat = fs.statSync(current);
    return stat.isDirectory() ? current : path.dirname(current);
  };
  return Object.entries(paths).map(([key, value]) => {
    const targetPath = path.resolve(value);
    const isFilePath = key.endsWith("Path");
    const directory = isFilePath ? path.dirname(targetPath) : targetPath;
    let exists = false;
    let writable = false;
    let type: "file" | "directory" | "missing" = "missing";
    try {
      const stat = fs.existsSync(targetPath) ? fs.statSync(targetPath) : undefined;
      exists = Boolean(stat);
      type = stat?.isFile() ? "file" : stat?.isDirectory() ? "directory" : "missing";
      const accessPath = exists ? (isFilePath ? targetPath : directory) : nearestExistingDirectory(directory);
      fs.accessSync(accessPath, fs.constants.W_OK);
      writable = true;
    } catch {
      writable = false;
    }
    return {
      key,
      path: targetPath,
      exists,
      type,
      writable,
    };
  });
}

export function runtimeDiagnostics(paths: TaskHandoffStoragePaths, noVncRoot: string | undefined, appRuntime?: AppRuntimeManager) {
  const catalog = new AppCatalogRepository(paths, undefined, { managedAppRoot: process.env.TASK_HANDOFF_MANAGED_APP_ROOT || path.join(paths.dataDir, "managed-apps") });
  const imageProfile = optionalEnv("TASK_HANDOFF_IMAGE_PROFILE");
  const declaredCapabilities = optionalEnv("TASK_HANDOFF_IMAGE_CAPABILITIES")
    ?.split(",")
    .map((capability) => capability.trim())
    .filter(Boolean);
  const requiredCapabilities = declaredCapabilities ? new Set(declaredCapabilities) : undefined;
  const commands = [
    { name: "Xvfb", requiredFor: ["browser", "gui-terminal", "vscode-web"] },
    { name: "openbox", requiredFor: ["browser", "gui-terminal", "vscode-web"] },
    { name: "picom", requiredFor: ["browser", "gui-terminal", "vscode-web"] },
    { name: "x11vnc", requiredFor: ["browser", "gui-terminal", "vscode-web"] },
    { name: "websockify", requiredFor: ["browser", "gui-terminal", "vscode-web"] },
    { name: "vncserver", requiredFor: ["browser", "gui-terminal", "vscode-web"] },
    { name: "vncpasswd", requiredFor: ["browser", "gui-terminal", "vscode-web"] },
    { name: "openssl", requiredFor: ["browser", "gui-terminal", "vscode-web"] },
    { name: "xrdb", requiredFor: ["browser", "gui-terminal", "vscode-web"] },
    { name: "xrandr", requiredFor: ["browser", "gui-terminal", "vscode-web"] },
    { name: process.env.TASK_HANDOFF_CHROMIUM_COMMAND || "chromium", label: "chromium", requiredFor: ["browser"] },
    { name: process.env.TASK_HANDOFF_VSCODE_WEB_COMMAND || "code-server", label: "code-server", requiredFor: ["vscode-web"] },
    { name: process.env.TASK_HANDOFF_XTERM_COMMAND || "xterm", label: "xterm", requiredFor: ["gui-terminal"] },
    { name: "import", requiredFor: ["browser", "gui-terminal", "vscode-web"] },
    { name: process.env.TASK_HANDOFF_CODEX_COMMAND || "codex", label: "codex", requiredFor: ["codex"] },
    { name: process.env.TASK_HANDOFF_CLAUDE_COMMAND || process.env.CLAUDE_CLI_PATH || "claude", label: "claude", requiredFor: ["claude"] },
    { name: process.env.TASK_HANDOFF_OPENCODE_COMMAND || "opencode", label: "opencode", requiredFor: ["opencode"] },
  ].map((command) => {
    const app = command.label ? appRuntime?.catalogEntry(command.label) || catalog.find(command.label) : undefined;
    const name = app?.command || command.name;
    const resolvedPath = executablePath(name);
    const required = requiredCapabilities
      ? command.requiredFor.some((capability) => requiredCapabilities.has(capability))
      : true;
    return {
      name: command.label || command.name,
      command: name,
      available: Boolean(resolvedPath),
      path: resolvedPath,
      requiredFor: command.requiredFor,
      required,
    };
  });
  const storage = storageDiagnostic(paths);
  const linuxRuntime = process.platform === "linux";
  const guiRequired = requiredCapabilities
    ? ["browser", "gui-terminal", "vscode-web"].some((capability) => requiredCapabilities.has(capability))
    : true;
  const requiredRuntimeReady = linuxRuntime
    && commands.every((command) => !command.required || command.available)
    && (!guiRequired || Boolean(noVncRoot))
    && storage.every((entry) => entry.writable);
  return {
    ok: requiredRuntimeReady,
    image: {
      profile: imageProfile,
      capabilities: declaredCapabilities || [],
    },
    runtime: {
      platform: process.platform,
      arch: process.arch,
      linuxRuntime,
      node: process.version,
      pid: process.pid,
      hostname: os.hostname(),
      uptimeSeconds: Math.round(process.uptime()),
    },
    noVnc: {
      available: Boolean(noVncRoot),
      root: noVncRoot,
    },
    commands,
    storage,
  };
}

function controlledInstanceTarget() {
  const web = process.env.TASK_HANDOFF_INSTANCE_WEB_URL || process.env.TASK_HANDOFF_PUBLIC_WEB_URL;
  const api = process.env.TASK_HANDOFF_INSTANCE_API_URL || (web ? `${web.replace(/\/$/, "")}/api` : undefined);
  return {
    strategy: process.env.TASK_HANDOFF_INSTANCE_ENDPOINT_STRATEGY || "direct-port",
    web,
    api,
    status: web || api ? "reachable" : "unknown",
  };
}

export function workspaceStatus(paths: TaskHandoffStoragePaths) {
  const workspacePath = process.env.TASK_HANDOFF_WORKSPACE || process.env.WORKSPACE || "/workspace";
  const exists = fs.existsSync(workspacePath);
  const gitUrl = workspaceGitEnvironmentValue(process.env, "url");
  return {
    mode: process.env.TASK_HANDOFF_WORKSPACE_MODE || (gitUrl ? "git-clone" : "local-bind"),
    status: exists ? "ready" : "unknown",
    path: workspacePath,
    exists,
    git: {
      url: gitUrl,
      ref: workspaceGitEnvironmentValue(process.env, "ref"),
      resolvedCommit: workspaceGitEnvironmentValue(process.env, "commit"),
    },
    storage: {
      dataDir: paths.dataDir,
      logDir: paths.logDir,
    },
  };
}

export function controlledInstanceCapabilities(
  appRuntime: AppRuntimeManager,
  aiSessionTimeline: AiSessionTimelineCapabilities,
  aiSessionProviders: AiSessionProviderCapability[] = [],
  gitCredentialBrokerInstalled = false,
  installEnvironment?: AppInstallEnvironmentManager,
  remoteDesktop?: RemoteDesktopCapabilities,
  embeddedBrowserChannel?: EmbeddedBrowserChannelCapabilities,
  thMiniAppEngines?: readonly ThMiniAppEngineCapability[],
  thMiniAppDebugEnabled = true,
): ControlledInstanceCapabilities {
  const inventory = appRuntime.appInventory();
  const available = inventory.items.filter((item) => item.availability === "available");
  const availableAppIds = new Set(available.map((item) => item.id));
  const availableProviders = aiSessionProviders.filter((provider) => availableAppIds.has(provider.agent));
  const availableProviderAgents = new Set(availableProviders.map((provider) => provider.agent));
  const availableTimeline = {
    sessionReadAgents: aiSessionTimeline.sessionReadAgents.filter((agent) => availableProviderAgents.has(agent)),
    turnReadAgents: aiSessionTimeline.turnReadAgents.filter((agent) => availableProviderAgents.has(agent)),
    liveItemAgents: aiSessionTimeline.liveItemAgents.filter((agent) => availableProviderAgents.has(agent)),
    toolActivityAgents: aiSessionTimeline.toolActivityAgents.filter((agent) => availableProviderAgents.has(agent)),
  };
  return ControlledInstanceCapabilitiesSchema.parse({
    features: {
      remoteDesktop,
      appRuntime: true,
      tty: available.some((item) => item.kind === "tty"),
      gui: available.some((item) => item.kind === "gui"),
      browser: available.some((item) => item.id === "browser" || item.id === "chromium"),
      browserTunnel: true,
      embeddedBrowserChannel,
      screenshots: available.some((item) => item.kind === "gui") && Boolean(executablePath("import")),
      logs: true,
      aiSessionWorkspaceSelection: true,
      aiSessionCreationMentions: true,
      aiSessionWorkspaceCheckout: true,
      aiSessionHistorySearch: true,
      aiSessionPersistenceSettings: true,
      aiSessionNextInputSuggestion: true,
      aiSessionNextInputSuggestionReasoningEffort: true,
      aiSessionNextInputSuggestionModelSelection: true,
      privateModelCatalog: true,
      // The v2 relay private catalog and node-derived routes are consumed for
      // every supported wire protocol; the node agent owns upstream routing.
      modelRelay: {
        protocols: ["openai-responses", "openai-chat-completions", "anthropic-messages", "google-generative-ai"],
        streaming: true,
      },
      // The running instance accepts the structured OpenCode provider config on
      // the managed model environment route; see status.ts capability tests.
      managedModelEnvironment: { openCodeConfig: true },
      appVersionSelection: true,
      appInstallEnvironment: {
        protocolVersion: APP_INSTALL_ENVIRONMENT_PROTOCOL_VERSION,
        sourceProfiles: ["environment", "official", "china", "custom"],
        nodeToolchain: installEnvironment?.supportsNodeToolchain() === true,
        npmSources: true,
        aptSources: installEnvironment?.supportsAptSources() === true,
      },
      codexManagedSettings: true,
      nodeAgentConnectionUpdate: true,
      gitCliCredentialBroker: gitCredentialBrokerInstalled,
      gitCredentialProxy: gitCredentialBrokerInstalled,
      repositoryPathSearch: true,
      repositoryFileContent: true,
      runtimeFiles: true,
      runtimeFileDrives: true,
      repositoryWorktreeMoveToMain: true,
      repositoryStageHunk: true,
      aiSessionSendIdempotency: true,
      aiSessionMessageMentions: true,
      aiSessionResourceMentions: true,
      appSessionTerminalInput: true,
      aiSessionBrowserTargetMentions: true,
      aiSessionQueuePause: true,
      aiSessionAttachmentOnlyMessages: true,
      aiSessionTimeline: availableTimeline,
      aiSessionProviders: availableProviders,
      instanceShell: {
        protocolVersion: INSTANCE_SHELL_PROTOCOL_VERSION,
        interactive: true,
        exec: true,
        execTty: true,
      },
      thctlInstanceConnections: thctlInstanceConnectionsCapability(availableProviders.map((provider) => provider.agent)),
      thMiniApps: thMiniAppEngines === undefined
        ? unsupportedThMiniAppCapabilities()
        : supportedThMiniAppCapabilities({ engines: thMiniAppEngines }),
      triggers: {
        templates: true,
        sessionTriggers: true,
        sessionBusyPolicy: true,
        maxRuns: true,
        expiry: true,
        sourceSession: true,
        messageEvents: true,
        script: true,
        scriptRunWithInstance: true,
        scriptRuntime: true,
        templatePropagation: true,
        crossInstance: true,
        revisionedEvents: true,
        memberCatalog: false,
        sessionPresence: false,
      },
      ...(thMiniAppEngines === undefined ? {} : {
        thMiniAppDebug: {
          protocolVersion: TH_MINI_APP_DEBUG_PROTOCOL_VERSION,
          supported: thMiniAppDebugEnabled,
          transports: ["cdp-websocket", "mcp"],
          profiles: [TH_MINI_APP_DEBUG_PROFILE],
          mcpTool: TH_MINI_APP_DEBUG_MCP_TOOL,
        },
      }),
      aiSessionConversationAttachments: {
        metadataAgents: availableProviders.filter((provider) => provider.actions.send).map((provider) => provider.agent),
        contentAgents: availableProviders.filter((provider) => provider.actions.send).map((provider) => provider.agent),
        uploadAgents: availableProviders.filter((provider) => provider.actions.send).map((provider) => provider.agent),
        retentionSettings: true,
        fileSizeLimitSettings: true,
      },
    },
  });
}

export function triggerSnapshot(triggers: SessionTriggerStore) {
  const stored = triggers.list();
  const index = projectTriggerV1Index(stored, process.env.TASK_HANDOFF_INSTANCE_ID || "local");
  return {
    revision: index.revision,
    enabledCount: index.deployments.filter((entry) => entry.enabled).length,
    runningCount: index.runtime.filter((entry) => entry.status === "running").length,
    errorCount: index.runtime.filter((entry) => entry.status === "error").length,
    configs: index.configs.map((config) => ({
      configHash: config.configHash,
      config,
      deployments: index.deployments.filter((entry) => entry.configHash === config.configHash),
      runtime: index.runtime.filter((entry) => entry.configHash === config.configHash),
    })),
    recentRuns: index.recentRuns.slice(0, 20),
    activeSessionTriggerSessionIds: index.activeSessionTriggerSessionIds,
  };
}

export async function controlledInstanceSnapshot(
  appRuntime: AppRuntimeManager,
  paths: TaskHandoffStoragePaths,
  aiSessions: ReturnType<typeof createAiSessionRegistry>,
  triggers: SessionTriggerStore | undefined,
  aiSessionTimeline: AiSessionTimelineCapabilities,
  aiSessionProviders: AiSessionProviderCapability[] = [],
  gitCredentialBrokerInstalled = false,
  installEnvironment?: AppInstallEnvironmentManager,
  remoteDesktop?: RemoteDesktopCapabilities,
  embeddedBrowserChannel?: EmbeddedBrowserChannelCapabilities,
  thMiniAppEngines?: readonly ThMiniAppEngineCapability[],
  thMiniAppDebugEnabled = true,
) {
  const appSessions = appRuntime.listSessions();
  return {
    status: "running" as const,
    health: "ok" as const,
    instanceVersion: packageVersion(),
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    build: buildInfo(),
    controlMode: (controlledMode() ? "controlled" : "standalone") as "standalone" | "controlled",
    capabilities: controlledInstanceCapabilities(appRuntime, aiSessionTimeline, aiSessionProviders, gitCredentialBrokerInstalled, installEnvironment, remoteDesktop, embeddedBrowserChannel, thMiniAppEngines, thMiniAppDebugEnabled),
    appInventory: appRuntime.appInventory(),
    apps: {
      runningCount: appRuntime.runningSessionCount(),
      problemCount: appRuntime.problemSessionCount(),
    },
    aiSessions: aiSessions.boundSnapshot(appSessions),
    triggers: triggers ? triggerSnapshot(triggers) : undefined,
    workspace: workspaceStatus(paths),
    target: controlledInstanceTarget(),
  };
}
