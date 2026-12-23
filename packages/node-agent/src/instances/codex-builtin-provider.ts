import fs from "node:fs";
import path from "node:path";
import type { ControlledInstance, NodeRuntime } from "@task-handoff/protocol/control-plane";
import type { NodeAgentStorePaths } from "../persistence/paths.ts";

export type CodexBuiltinProviderConfigView = Pick<
  ControlledInstance["config"],
  "codexConfigEnabled" | "codexHomeMode"
>;

export type LocalCodexHomeInspection = {
  homePath: string;
  pathSafe: boolean;
  unsafePathReason?: string;
  homeExists: boolean;
  authExists: boolean;
  authSafe: boolean;
  unsafeAuthReason?: string;
};

export const DOCKER_AGENT_HOME_PATH = "/home/agent";
export const DOCKER_CODEX_HOME_PATH = "/home/agent/.codex";

function isolationError(code: string, message: string) {
  return Object.assign(new Error(message), { code, statusCode: 409 });
}

function isMissingFileError(error: unknown) {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}

function isPrivateDirectory(stat: fs.Stats) {
  if (process.platform === "win32") return true;
  return (stat.mode & 0o077) === 0;
}

function isPrivateFile(stat: fs.Stats) {
  if (process.platform === "win32") return true;
  return (stat.mode & 0o077) === 0;
}

function hasCurrentOwner(stat: fs.Stats) {
  if (process.platform === "win32" || typeof process.getuid !== "function") return true;
  return stat.uid === process.getuid();
}

export function localInstanceCodexHomePath(paths: NodeAgentStorePaths, instanceId: string) {
  const instancesRoot = path.resolve(paths.dataDir, "local-instances");
  const instanceDir = path.resolve(instancesRoot, instanceId);
  const relative = path.relative(instancesRoot, instanceDir);
  if (!relative || relative === "." || relative.startsWith("..") || path.isAbsolute(relative) || relative.includes(path.sep)) {
    throw isolationError("CODEX_BUILTIN_PROVIDER_INSTANCE_ID_INVALID", "The instance id cannot be used for a local Codex home.");
  }
  return path.join(instanceDir, "configs", "codex");
}

function localPathComponents(paths: NodeAgentStorePaths, homePath: string) {
  const base = path.resolve(paths.dataDir);
  const target = path.resolve(homePath);
  const relative = path.relative(base, target);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw isolationError("CODEX_BUILTIN_PROVIDER_HOME_OUTSIDE_DATA_DIR", "The instance Codex home must remain inside the node-agent data directory.");
  }
  let current = base;
  return relative.split(path.sep).filter(Boolean).map((part) => {
    current = path.join(current, part);
    return current;
  });
}

export function inspectLocalCodexHome(paths: NodeAgentStorePaths, instanceId: string): LocalCodexHomeInspection {
  const homePath = localInstanceCodexHomePath(paths, instanceId);
  let pathSafe = true;
  let unsafePathReason: string | undefined;
  let homeExists = false;
  const components = localPathComponents(paths, homePath);
  for (const [index, component] of components.entries()) {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(component);
    } catch (error) {
      if (isMissingFileError(error)) break;
      pathSafe = false;
      unsafePathReason = "unreadable";
      break;
    }
    if (stat.isSymbolicLink()) {
      pathSafe = false;
      unsafePathReason = "link";
      break;
    }
    if (!stat.isDirectory()) {
      pathSafe = false;
      unsafePathReason = "not-directory";
      break;
    }
    if (!hasCurrentOwner(stat)) {
      pathSafe = false;
      unsafePathReason = "owner";
      break;
    }
    if (index === components.length - 1) homeExists = true;
  }

  let authExists = false;
  let authSafe = true;
  let unsafeAuthReason: string | undefined;
  const authPath = path.join(homePath, "auth.json");
  if (pathSafe) {
    try {
      const stat = fs.lstatSync(authPath);
      authExists = true;
      if (stat.isSymbolicLink()) {
        authSafe = false;
        unsafeAuthReason = "link";
      } else if (!stat.isFile()) {
        authSafe = false;
        unsafeAuthReason = "not-file";
      } else if (!hasCurrentOwner(stat)) {
        authSafe = false;
        unsafeAuthReason = "owner";
      } else if (!isPrivateFile(stat)) {
        authSafe = false;
        unsafeAuthReason = "permissions";
      }
    } catch (error) {
      if (!isMissingFileError(error)) {
        authSafe = false;
        unsafeAuthReason = "unreadable";
      }
    }
  }

  return {
    homePath,
    pathSafe,
    ...(unsafePathReason ? { unsafePathReason } : {}),
    homeExists,
    authExists,
    authSafe,
    ...(unsafeAuthReason ? { unsafeAuthReason } : {}),
  };
}

function assertLocalCodexHomePrivate(paths: NodeAgentStorePaths, instanceId: string, inspection: LocalCodexHomeInspection) {
  if (!inspection.pathSafe) {
    throw isolationError(
      "CODEX_BUILTIN_PROVIDER_HOME_UNSAFE",
      `The instance Codex home is not a private directory (${inspection.unsafePathReason || "unsafe"}). Remove the linked or shared path before enabling the official provider.`,
    );
  }
  if (inspection.homeExists) {
    try {
      const stat = fs.lstatSync(inspection.homePath);
      if (!stat.isDirectory() || stat.isSymbolicLink() || !hasCurrentOwner(stat) || !isPrivateDirectory(stat)) {
        throw new Error("unsafe directory metadata");
      }
    } catch {
      throw isolationError(
        "CODEX_BUILTIN_PROVIDER_HOME_UNSAFE",
        "The instance Codex home must be a private directory owned by the node-agent user.",
      );
    }
  }
  if (inspection.authExists && !inspection.authSafe) {
    throw isolationError(
      "CODEX_BUILTIN_PROVIDER_AUTH_STORE_UNSAFE",
      `The instance Codex credential file is not private and owned by the node-agent user (${inspection.unsafeAuthReason || "unsafe"}). Use the instance owner account to repair it before enabling the official provider.`,
    );
  }
}

export function usesInstanceCodexHome(runtimeType: NodeRuntime["type"], config?: CodexBuiltinProviderConfigView) {
  if (runtimeType === "docker" || runtimeType === "kubernetes") return true;
  return runtimeType === "local" && config?.codexConfigEnabled !== false && config?.codexHomeMode !== "default";
}

export function assertCodexBuiltinProviderTransition(input: {
  paths: NodeAgentStorePaths;
  runtimeType: NodeRuntime["type"];
  instanceId: string;
  current?: CodexBuiltinProviderConfigView;
  next: CodexBuiltinProviderConfigView;
}) {
  if (input.runtimeType !== "local") return;
  const inspection = inspectLocalCodexHome(input.paths, input.instanceId);
  if (usesInstanceCodexHome(input.runtimeType, input.next)) {
    assertLocalCodexHomePrivate(input.paths, input.instanceId, inspection);
    return;
  }
  if (!inspection.pathSafe) {
    throw isolationError(
      "CODEX_BUILTIN_PROVIDER_HOME_UNSAFE",
      `The instance Codex home cannot be verified (${inspection.unsafePathReason || "unsafe"}). Repair the instance Codex storage before changing its home.`,
    );
  }
  if (inspection.authExists) {
    throw isolationError(
      "CODEX_BUILTIN_PROVIDER_AUTH_MATERIAL_PRESENT",
      "The instance still has Codex authentication material in its private home. Sign out or delete the instance before switching away from the private Codex home.",
    );
  }
}

export function assertLocalCodexHomeForLaunch(
  paths: NodeAgentStorePaths,
  instanceId: string,
  config?: CodexBuiltinProviderConfigView,
) {
  const usesPrivateHome = usesInstanceCodexHome("local", config);
  const inspection = inspectLocalCodexHome(paths, instanceId);
  if (!inspection.pathSafe) {
    throw isolationError(
      "CODEX_BUILTIN_PROVIDER_HOME_UNSAFE",
      `The instance Codex home is not a private directory (${inspection.unsafePathReason || "unsafe"}).`,
    );
  }
  if (!usesPrivateHome && inspection.authExists) {
    throw isolationError(
      "CODEX_BUILTIN_PROVIDER_AUTH_MATERIAL_PRESENT",
      "The instance private Codex home still contains authentication material. Sign out or delete the instance before switching to the host Codex home.",
    );
  }
  if (usesPrivateHome) assertLocalCodexHomePrivate(paths, instanceId, inspection);
}

export function assertLocalCodexHomeAfterLaunch(
  paths: NodeAgentStorePaths,
  instanceId: string,
  config?: CodexBuiltinProviderConfigView,
) {
  if (!usesInstanceCodexHome("local", config)) return;
  const inspection = inspectLocalCodexHome(paths, instanceId);
  assertLocalCodexHomePrivate(paths, instanceId, inspection);
}

export function removeLocalCodexHome(paths: NodeAgentStorePaths, instanceId: string) {
  const homePath = localInstanceCodexHomePath(paths, instanceId);
  const components = localPathComponents(paths, homePath);
  for (const [index, component] of components.entries()) {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(component);
    } catch (error) {
      if (isMissingFileError(error)) return;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      fs.rmSync(component, { force: true });
      return;
    }
    if (!stat.isDirectory()) return;
    if (index === components.length - 1) {
      fs.rmSync(component, { recursive: true, force: true });
      return;
    }
  }
}

export function assertDockerAgentHomeMounts(
  mounts: ReadonlyArray<{ type: string; destination: string; name?: string; source?: string }>,
  expectedVolumeName?: string,
) {
  const normalize = (value: string) => {
    const normalized = path.posix.normalize(value);
    return normalized.length > 1 && normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
  };
  const covers = (destination: string, root: string) => destination === root || destination.startsWith(`${root}/`);
  const normalized = mounts.map((mount) => ({ ...mount, destination: normalize(mount.destination) }));
  const agentHomeMounts = normalized.filter((mount) => covers(mount.destination, DOCKER_AGENT_HOME_PATH));
  const coversAgentHome = (destination: string) => destination === "/" || covers(DOCKER_AGENT_HOME_PATH, destination);
  if (normalized.some((mount) => coversAgentHome(mount.destination) && mount.destination !== DOCKER_AGENT_HOME_PATH)) {
    throw isolationError(
      "INSTANCE_CODEX_HOME_MOUNT_UNSAFE",
      "Docker exposes an overlapping mount on the instance Codex home path.",
    );
  }
  if (agentHomeMounts.length !== 1
    || agentHomeMounts[0].destination !== DOCKER_AGENT_HOME_PATH
    || agentHomeMounts[0].type !== "volume"
    || (expectedVolumeName !== undefined && agentHomeMounts[0].name !== expectedVolumeName)) {
    throw isolationError(
      "INSTANCE_CODEX_HOME_MOUNT_UNSAFE",
      expectedVolumeName
        ? `Docker must mount only the managed agent-home volume at ${DOCKER_AGENT_HOME_PATH}.`
        : `Docker must mount only a volume at ${DOCKER_AGENT_HOME_PATH}.`,
    );
  }
  if (expectedVolumeName && normalized.some((mount) => mount.type === "volume" && mount.name === expectedVolumeName && mount.destination !== DOCKER_AGENT_HOME_PATH)) {
    throw isolationError(
      "INSTANCE_CODEX_HOME_MOUNT_UNSAFE",
      `Managed volume ${expectedVolumeName} must not be aliased at another container path.`,
    );
  }
}
