import { workspaceGitEnvironmentEntries, type WorkspaceGitSource } from "./workspace-git-environment.ts";
import fs from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { InstanceDeleteResultSchema, RuntimeArtifactIdentitySchema, type ControlledInstance, type InstanceDeleteInput, type InstanceDeleteResult, type InstanceImageSnapshot, type LocalDockerImage, type Node, type NodeRuntime, type Project, type RuntimeArtifactIdentity } from "@task-handoff/protocol/control-plane";
import { safeParseResponse } from "@task-handoff/protocol/response-validation";
import { javascriptRuntimeEnvironment } from "@task-handoff/core/core/javascript-runtime";
import { defaultCommandRunner, type CommandRunner } from "@task-handoff/runtime-shared/process/command-runner";
import { workspacePlan } from "./workspace-plan.ts";
import { terminalRunnerFromCommandRunner, type TerminalCommandRunner } from "@task-handoff/runtime-shared/process/terminal-command-runner";
import { DockerImageService, listDockerImages } from "../docker-images.ts";
import type { GitWorkspaceProvisioningInput } from "@task-handoff/protocol/managed-git-credentials";
import { LEGACY_WORKSPACE_GIT_ENV, WORKSPACE_GIT_ENV } from "@task-handoff/protocol/workspace-git";
import { packagedDockerBootstrapAssetsDir } from "./bootstrap-assets.ts";
import { INSTANCE_PRIVATE_CONFIG_FILE_NAME } from "../instances/private-config-store.ts";
import type { ExecutorContext, ExecutorStartResult, RuntimeLiveness } from "./contracts.ts";
import { fileAccessScopeRuntimeEnvironment, thMiniAppDebugRuntimeEnvironment, thMiniAppsRuntimeEnvironment } from "./runtime-feature-environment.ts";
import { assertDockerAgentHomeMounts, DOCKER_AGENT_HOME_PATH, DOCKER_CODEX_HOME_PATH } from "../instances/codex-builtin-provider.ts";

export { defaultCommandRunner, type CommandResult, type CommandRunner } from "@task-handoff/runtime-shared/process/command-runner";
// 共享契约定义在 ./contracts.ts；这里保留同名 re-export，调用点无需改动。
export type { ExecutorContext, ExecutorStartResult, RuntimeLiveness } from "./contracts.ts";

export type NodeRuntimeExecutor = {
  start(context: ExecutorContext): Promise<ExecutorStartResult>;
  stop(context: ExecutorContext): Promise<ExecutorStartResult>;
  restart(context: ExecutorContext): Promise<ExecutorStartResult>;
  delete(context: ExecutorContext, input: InstanceDeleteInput): Promise<InstanceDeleteResult>;
};

export type DockerExecutorOptions = {
  publishHost?: string;
  imageService?: DockerImageService;
  terminalCommandRunner?: TerminalCommandRunner;
  launcherAssetsDir?: string;
  nodeAgentContainerIpcPath?: string;
  portResolutionRetryDelaysMs?: readonly number[];
};

export type DockerStartOptions = {
  beforeContainerCreate?: (imageReference: string) => Promise<void>;
};

type DockerRunOptions = Pick<DockerExecutorOptions, "publishHost" | "launcherAssetsDir" | "nodeAgentContainerIpcPath"> & {
  imageReference?: string;
};

export type DockerRuntimeInstallRequest = {
  containerName: string;
  artifactPath: string;
  identity: RuntimeArtifactIdentity;
  expectedContainerId?: string;
};

export type DockerRuntimeInspection = Partial<RuntimeArtifactIdentity> & {
  containerId?: string;
};

export type DockerRuntimeTarget = {
  platform: string;
  arch: string;
  launcherAbi: number;
};

export type DockerEnvironmentTemplateImage = {
  imageId: string;
  platform: string;
  architecture: string;
  sizeBytes: number;
};

type DockerContainerMount = {
  type: string;
  destination: string;
  name?: string;
  source?: string;
};

const DOCKER_BOOTSTRAP_ABI = "1";
const DOCKER_LOG_MAX_SIZE = "20m";
const DOCKER_LOG_MAX_FILES = "5";
const DOCKER_BOOTSTRAP_CONTAINER_DIR = "/run/task-handoff/bootstrap";
const DOCKER_BOOTSTRAP_ENTRYPOINT = `${DOCKER_BOOTSTRAP_CONTAINER_DIR}/entrypoint.sh`;
const DOCKER_BOOTSTRAP_EXECUTABLE = "/bin/bash";

// The private config is mounted as a per-instance directory: replacing a
// bind-mounted single file (tmp + rename) invalidates the mount on virtualized
// Docker file shares, which used to leave containers unable to start (exit 78).
export const DOCKER_PRIVATE_CONFIG_CONTAINER_DIR = "/run/task-handoff/private";
export const DOCKER_PRIVATE_CONFIG_CONTAINER_PATH = `${DOCKER_PRIVATE_CONFIG_CONTAINER_DIR}/${INSTANCE_PRIVATE_CONFIG_FILE_NAME}`;
const DOCKER_RUNTIME_INSTALLER = `${DOCKER_BOOTSTRAP_CONTAINER_DIR}/runtime-installer.mjs`;
const DOCKER_JS_RUNTIME = `${DOCKER_BOOTSTRAP_CONTAINER_DIR}/js-runtime.sh`;
const DOCKER_RUNTIME_ROOT = "/opt/task-handoff/instance-runtime";
export const DOCKER_AGENT_RUN_ROOT = "/run/task-handoff/agent-runs";
export const DOCKER_AGENT_RUN_OVERLAY_ROOT = `${DOCKER_AGENT_RUN_ROOT}/overlay`;
export const DOCKER_AGENT_RUN_SHARED_ROOT = `${DOCKER_AGENT_RUN_ROOT}/shared`;

export type DockerAgentRunRuntimeVolume = {
  role: "agent-run";
  name: string;
  mountPath: string;
  labels: Record<string, string>;
};

function dockerResourceSegment(value: string) {
  const normalized = value.replace(/[^a-zA-Z0-9_.-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 36) || "unknown";
  const digest = crypto.createHash("sha256").update(value).digest("hex").slice(0, 10);
  return `${normalized}-${digest}`;
}

export function agentRunRuntimeVolume(nodeId: string, runtimeId: string): DockerAgentRunRuntimeVolume {
  const prefix = `task-handoff-agent-${dockerResourceSegment(nodeId)}-${dockerResourceSegment(runtimeId)}`;
  return {
    role: "agent-run",
    name: `${prefix}-runs`,
    mountPath: DOCKER_AGENT_RUN_ROOT,
    labels: {
      "task-handoff.owner": "task-handoff",
      "task-handoff.node-id": nodeId,
      "task-handoff.runtime-id": runtimeId,
      "task-handoff.volume-role": "agent-run",
    },
  };
}

function agentRunRuntimeVolumeForContext(context: ExecutorContext) {
  return agentRunRuntimeVolume(context.node?.id || "node_unset", context.runtime?.id || "runtime_local_docker");
}

function runtimeVolumeForInstance(instanceId: string, nodeId: string) {
  const containerName = containerNameForInstance(instanceId);
  return {
    role: "runtime",
    name: `${containerName}-runtime`,
    mountPath: DOCKER_RUNTIME_ROOT,
    labels: {
      "task-handoff.owner": "task-handoff",
      "task-handoff.instance-id": instanceId,
      "task-handoff.node-id": nodeId,
      "task-handoff.volume-role": "runtime",
    },
  };
}

function persistentVolumesForInstance(instanceId: string, nodeId: string, bindWorkspace: boolean) {
  const containerName = containerNameForInstance(instanceId);
  const roles = [
    { role: "data" as const, suffix: "data", mountPath: "/data" },
    { role: "agent-home" as const, suffix: "agent-home", mountPath: "/home/agent" },
    ...(bindWorkspace ? [] : [{ role: "workspace" as const, suffix: "workspace", mountPath: "/workspace" }]),
  ];
  return roles.map(({ role, suffix, mountPath }) => ({
    role,
    name: `${containerName}-${suffix}`,
    mountPath,
    labels: {
      "task-handoff.owner": "task-handoff",
      "task-handoff.instance-id": instanceId,
      "task-handoff.node-id": nodeId,
      "task-handoff.volume-role": role,
    },
  }));
}

function persistentVolumesForContext(context: ExecutorContext) {
  return persistentVolumesForInstance(context.instance.id, context.node?.id || "node_unset", workspacePlan(context.project).storage === "external-directory");
}

const SENSITIVE_DOCKER_CONFIG_KEYS = new Set([
  "TASK_HANDOFF_REGISTRATION_TOKEN",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "CODEX_MODEL",
  "TASK_HANDOFF_CODEX_BASE_URL",
  "TASK_HANDOFF_CODEX_MODEL",
  "TASK_HANDOFF_CODEX_MODEL_ID",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_MODEL",
  "TASK_HANDOFF_CLAUDE_MODEL",
  "TASK_HANDOFF_CLAUDE_MODEL_ID",
]);

export function assertDockerConfigHasNoSecrets(
  input: unknown,
  secretValues: readonly string[] = [],
) {
  const root = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const config = root.Config && typeof root.Config === "object" && !Array.isArray(root.Config)
    ? root.Config as Record<string, unknown>
    : root;
  const findings = new Set<string>();
  for (const item of Array.isArray(config.Env) ? config.Env : []) {
    if (typeof item !== "string") continue;
    const separator = item.indexOf("=");
    const key = separator === -1 ? item : item.slice(0, separator);
    const value = separator === -1 ? "" : item.slice(separator + 1);
    if (SENSITIVE_DOCKER_CONFIG_KEYS.has(key)) findings.add(`Config.Env.${key}`);
    if (secretValues.some((secret) => secret && value.includes(secret))) findings.add(`Config.Env.${key || "unknown"}`);
  }
  if (config.Labels && typeof config.Labels === "object" && !Array.isArray(config.Labels)) {
    for (const [key, value] of Object.entries(config.Labels)) {
      if (SENSITIVE_DOCKER_CONFIG_KEYS.has(key) || (typeof value === "string" && secretValues.some((secret) => secret && value.includes(secret)))) {
        findings.add(`Config.Labels.${key}`);
      }
    }
  }
  if (findings.size) {
    throw Object.assign(new Error(`Docker configuration contains instance-private values in ${[...findings].sort().join(", ")}.`), {
      statusCode: 409,
      code: "ENVIRONMENT_TEMPLATE_SECRET_IN_DOCKER_CONFIG",
      findings: [...findings].sort(),
    });
  }
}

function dockerInspectMounts(input: unknown) {
  const root = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const mounts = Array.isArray(root.Mounts) ? root.Mounts : [];
  return mounts.flatMap((mount) => {
    if (!mount || typeof mount !== "object" || Array.isArray(mount)) return [];
    const record = mount as Record<string, unknown>;
    const type = typeof record.Type === "string"
      ? record.Type.toLowerCase()
      : typeof record.type === "string" ? record.type.toLowerCase() : "";
    const destination = typeof record.Destination === "string"
      ? record.Destination
      : typeof record.destination === "string" ? record.destination : "";
    if (!destination) return [];
    const name = typeof record.Name === "string" ? record.Name : typeof record.name === "string" ? record.name : undefined;
    const source = typeof record.Source === "string" ? record.Source : typeof record.source === "string" ? record.source : undefined;
    return [{ type, destination, ...(name ? { name } : {}), ...(source ? { source } : {}) }];
  });
}

function assertTemplateContainerCodexHomeIsolation(input: unknown) {
  const root = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const config = root.Config && typeof root.Config === "object" && !Array.isArray(root.Config)
    ? root.Config as Record<string, unknown>
    : {};
  const env = new Map<string, string>();
  for (const item of Array.isArray(config.Env) ? config.Env : []) {
    if (typeof item !== "string") continue;
    const separator = item.indexOf("=");
    if (separator === -1) env.set(item, "");
    else env.set(item.slice(0, separator), item.slice(separator + 1));
  }
  if (env.get("HOME") !== DOCKER_AGENT_HOME_PATH || env.get("CODEX_HOME") !== DOCKER_CODEX_HOME_PATH) {
    throw Object.assign(new Error("Environment templates require the fixed private HOME and CODEX_HOME paths so authentication material cannot enter the image layer."), {
      statusCode: 409,
      code: "ENVIRONMENT_TEMPLATE_CODEX_HOME_MOUNT_UNSAFE",
    });
  }
  try {
    assertDockerAgentHomeMounts(dockerInspectMounts(root));
  } catch (error) {
    throw Object.assign(new Error(error instanceof Error ? error.message : "Environment template source does not isolate the Codex home volume."), {
      statusCode: 409,
      code: "ENVIRONMENT_TEMPLATE_CODEX_HOME_MOUNT_UNSAFE",
    });
  }
}

export class LocalDockerExecutor implements NodeRuntimeExecutor {
  private readonly runCommand: CommandRunner;
  private readonly runTerminalCommand: TerminalCommandRunner;
  private readonly publishHost: string;
  private readonly images: DockerImageService;
  private readonly launcherAssetsDir: string;
  private readonly nodeAgentContainerIpcPath?: string;
  private readonly portResolutionRetryDelaysMs: readonly number[];

  constructor(runCommand: CommandRunner = defaultCommandRunner, options: DockerExecutorOptions = {}) {
    this.runCommand = runCommand;
    this.runTerminalCommand = options.terminalCommandRunner || terminalRunnerFromCommandRunner(runCommand);
    this.images = options.imageService || new DockerImageService(runCommand);
    this.publishHost = options.publishHost || "127.0.0.1";
    this.launcherAssetsDir = options.launcherAssetsDir || packagedDockerBootstrapAssetsDir();
    this.nodeAgentContainerIpcPath = options.nodeAgentContainerIpcPath;
    this.portResolutionRetryDelaysMs = options.portResolutionRetryDelaysMs?.length
      ? options.portResolutionRetryDelaysMs
      : [0, 100, 250, 500, 1_000];
  }

  async start(context: ExecutorContext, options: DockerStartOptions = {}): Promise<ExecutorStartResult> {
    validateStartContext(context);
    const containerName = context.instance.runtime.containerName || containerNameForInstance(context.instance.id);
    const existing = await this.inspectContainerForStart(containerName);
    if (existing) {
      assertExpectedContainerId(containerName, existing.id, context.instance.runtime.containerId, "before start", "RUNTIME_EXECUTOR_FAILED");
      const owner = existing.labels["task-handoff.instance-id"];
      if (owner !== context.instance.id) {
        throw runtimeExecutorError(
          "RUNTIME_EXECUTOR_FAILED",
          `Docker container ${containerName} belongs to ${owner || "an unknown instance"}, not ${context.instance.id}.`,
        );
      }
      // Docker mounts are immutable. Existing containers keep the transport and
      // bootstrap they were created with so upgrades never discard their writable layer.
      await this.createRuntimeVolume(context);
      await this.validatePersistentVolumes(context, existing.mounts);
      try {
        await this.runCommand("docker", ["start", containerName]);
      } catch (cause) {
        throw runtimeExecutorError("RUNTIME_EXECUTOR_FAILED", `Could not start Docker container ${containerName}.`, cause);
      }
      return this.resumedContainerResult(context, containerName, existing.id, existing.labels);
    }
    let imageReference: string;
    if (context.instance.environmentTemplateOrigin) {
      const inspected = await this.inspectEnvironmentTemplateImage(context.instance.environmentTemplateOrigin.imageId);
      if (inspected.imageId !== context.instance.environmentTemplateOrigin.imageId
        || inspected.platform !== context.instance.environmentTemplateOrigin.platform
        || inspected.architecture !== context.instance.environmentTemplateOrigin.architecture) {
        throw Object.assign(new Error(`Environment template image identity or platform changed for instance ${context.instance.id}.`), {
          statusCode: 409,
          code: "ENVIRONMENT_TEMPLATE_IMAGE_IDENTITY_MISMATCH",
        });
      }
      imageReference = context.instance.environmentTemplateOrigin.imageId;
    } else {
      const resolved = await this.images.ensure(context.image.resolvedReference || context.image.requestedReference!);
      imageReference = resolved.resolvedReference;
    }
    await options.beforeContainerCreate?.(imageReference);
    await this.createPersistentVolumes(context);
    if (workspacePlan(context.project).initialization === "git") {
      const gitPhase = context.instance.workspace.gitProvisioning?.phase;
      if (gitPhase === "ready") {
        // The asynchronous Git provisioning controller already materialized the
        // workspace and consumed its grant; completing again is idempotent and
        // covers older grants applied to an already-materialized workspace.
        context.completeGitWorkspaceProvisioning?.();
      } else {
        throw runtimeExecutorError(
          GIT_WORKSPACE_PROVISIONING_PENDING_CODE,
          `Git workspace provisioning is ${gitPhase ?? "not scheduled"} for ${context.instance.id}.`,
        );
      }
    }
    let runResult;
    try {
      runResult = await this.runCommand("docker", dockerRunArgs(context, containerName, {
        publishHost: this.publishHost,
        launcherAssetsDir: this.launcherAssetsDir,
        nodeAgentContainerIpcPath: this.nodeAgentContainerIpcPath,
      }));
    } catch (cause) {
      throw runtimeExecutorError("RUNTIME_EXECUTOR_FAILED", `Could not create Docker container ${containerName}.`, cause);
    }
    return this.bootstrapResult(context, containerName, runResult.stdout || undefined);
  }

  /**
   * Materializes the Git workspace and streams the provisioning terminal output
   * to the caller so progress can be published while the clone is running.
   * `onOutput` receives raw chunks (stdout and stderr merged by the PTY).
   */
  async provisionGitWorkspaceStreaming(
    context: ExecutorContext,
    options: { onOutput?: (data: string) => void; signal?: AbortSignal; timeoutMs?: number } = {},
  ) {
    const input = context.gitWorkspaceProvisioning;
    if (!input) throw runtimeExecutorError("GIT_WORKSPACE_PROVISIONING_MISSING", `Git workspace provisioning input is missing for ${context.instance.id}.`);
    const containerName = `${containerNameForInstance(context.instance.id)}-git-provision`;
    // The provisioning container mounts the managed workspace volume, and Docker
    // silently auto-creates an unlabeled volume for any missing mount source.
    // Volume labels are immutable after creation, so materializing the labeled
    // volumes first is what keeps the workspace owned by this instance instead
    // of failing volume validation on the next start.
    await this.createPersistentVolumes(context);
    const authDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-git-auth-"));
    fs.chmodSync(authDirectory, 0o700);
    try {
      await this.runCommand("docker", ["rm", "-f", containerName], { timeoutMs: 30_000 }).catch(() => ({ stdout: "", stderr: "" }));
      this.materializeGitProvisioningAuth(authDirectory, input);
      const args = dockerGitProvisionArgs(context, containerName, authDirectory, {
        launcherAssetsDir: this.launcherAssetsDir,
      });
      const result = await this.runTerminalCommand("docker", args, {
        cols: 120,
        rows: 40,
        timeoutMs: options.timeoutMs ?? 15 * 60_000,
        signal: options.signal ?? context.signal,
        onData: options.onOutput,
      });
      context.completeGitWorkspaceProvisioning?.();
      return result;
    } catch (cause) {
      throw gitWorkspaceProvisioningError(context.instance.id, cause);
    } finally {
      await this.runCommand("docker", ["rm", "-f", containerName], { timeoutMs: 30_000 }).catch(() => ({ stdout: "", stderr: "" }));
      fs.rmSync(authDirectory, { recursive: true, force: true });
    }
  }

  private materializeGitProvisioningAuth(directory: string, input: NonNullable<ExecutorContext["gitWorkspaceProvisioning"]>) {
    const write = (targetDirectory: string, name: string, value: string) => {
      const filePath = path.join(targetDirectory, name);
      fs.writeFileSync(filePath, value, { encoding: "utf8", mode: 0o600 });
      fs.chmodSync(filePath, 0o600);
    };
    input.credentials.forEach((credential, index) => {
      const credentialDirectory = path.join(directory, `credential-${index}`);
      fs.mkdirSync(credentialDirectory, { recursive: true, mode: 0o700 });
      fs.chmodSync(credentialDirectory, 0o700);
      write(credentialDirectory, "scope.json", JSON.stringify(credential.payload.credential.scope));
      if (credential.payload.secret.kind === "https-token") {
        write(credentialDirectory, "username", credential.payload.secret.username);
        write(credentialDirectory, "token", credential.payload.secret.token);
        return;
      }
      write(credentialDirectory, "private-key", credential.payload.secret.privateKey);
      write(credentialDirectory, "known_hosts", credential.payload.secret.pinnedKnownHosts);
      if (credential.payload.secret.passphrase) write(credentialDirectory, "passphrase", credential.payload.secret.passphrase);
      write(credentialDirectory, "ssh-askpass.sh", `#!/usr/bin/env bash\ncat /run/task-handoff/git-runtime/credential-${index}/passphrase 2>/dev/null || true\n`);
    });
  }

  async inspectContainerConfigSecurity(containerName: string, secretValues: readonly string[]) {
    const inspected = await this.runCommand("docker", ["inspect", "--format", "{{json .}}", containerName])
      .then((result) => JSON.parse(result.stdout || "{}"))
      .catch((cause) => {
        throw runtimeExecutorError("ENVIRONMENT_TEMPLATE_CONTAINER_INSPECT_FAILED", `Could not inspect Docker container ${containerName}.`, cause);
      });
    assertTemplateContainerCodexHomeIsolation(inspected);
    assertDockerConfigHasNoSecrets(inspected, secretValues);
  }

  async inspectImageConfigSecurity(imageReference: string, secretValues: readonly string[]) {
    const inspected = await this.runCommand("docker", ["image", "inspect", "--format", "{{json .}}", imageReference])
      .then((result) => JSON.parse(result.stdout || "{}"))
      .catch((cause) => {
        throw runtimeExecutorError("ENVIRONMENT_TEMPLATE_IMAGE_INSPECT_FAILED", `Could not inspect Docker image configuration.`, cause);
      });
    assertDockerConfigHasNoSecrets(inspected, secretValues);
  }

  async commitEnvironmentTemplate(containerName: string, expectedContainerId: string | undefined, internalTag: string) {
    const currentId = await this.inspectContainerId(containerName);
    if (!currentId) throw runtimeExecutorError("ENVIRONMENT_TEMPLATE_CONTAINER_NOT_FOUND", `Docker container ${containerName} does not exist.`);
    assertExpectedContainerId(containerName, currentId, expectedContainerId, "before environment template commit", "ENVIRONMENT_TEMPLATE_CONTAINER_IDENTITY_MISMATCH");
    try {
      const result = await this.runCommand("docker", ["commit", containerName, internalTag]);
      const imageId = result.stdout.trim();
      if (!imageId) throw new Error("Docker commit did not return an image id.");
      return imageId;
    } catch (cause) {
      throw runtimeExecutorError("ENVIRONMENT_TEMPLATE_COMMIT_FAILED", `Could not save Docker container ${containerName} as an environment template.`, cause);
    }
  }

  async inspectEnvironmentTemplateImage(imageReference: string): Promise<DockerEnvironmentTemplateImage> {
    try {
      const result = await this.runCommand("docker", ["image", "inspect", "--format", "{{json .}}", imageReference]);
      const parsed = JSON.parse(result.stdout || "{}") as Record<string, unknown>;
      const imageId = typeof parsed.Id === "string" ? parsed.Id : "";
      const platform = normalizeDockerPlatform(parsed.Os);
      const architecture = normalizeDockerArchitecture(parsed.Architecture);
      const sizeBytes = typeof parsed.Size === "number" ? parsed.Size : Number.NaN;
      if (!/^sha256:[a-f0-9]{64}$/.test(imageId) || !platform || !architecture || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
        throw new Error("Docker image inspection did not return a valid immutable identity.");
      }
      return { imageId, platform, architecture, sizeBytes };
    } catch (cause) {
      throw runtimeExecutorError("ENVIRONMENT_TEMPLATE_IMAGE_INSPECT_FAILED", "Could not inspect the committed environment template image.", cause);
    }
  }

  async untagEnvironmentTemplate(internalTag: string, knownImageId?: string) {
    try {
      const imageId = knownImageId || (await this.inspectEnvironmentTemplateImage(internalTag)).imageId;
      await this.runCommand("docker", ["tag", imageId, environmentTemplateRetentionTag(imageId)]);
      await this.runCommand("docker", ["image", "rm", internalTag]);
      return imageId;
    } catch (cause) {
      const detail = commandFailureDetail(cause)?.toLowerCase() || "";
      if (detail.includes("no such image") || detail.includes("no such object")) return undefined;
      throw runtimeExecutorError("ENVIRONMENT_TEMPLATE_UNTAG_FAILED", "Could not remove the environment template tag.", cause);
    }
  }

  async garbageCollectEnvironmentTemplateImage(imageId: string) {
    try {
      try {
        await this.runCommand("docker", ["image", "rm", environmentTemplateRetentionTag(imageId)]);
      } catch (cause) {
        const detail = commandFailureDetail(cause)?.toLowerCase() || "";
        if (detail.includes("being used by") || detail.includes("is referenced") || detail.includes("conflict")) return false;
        if (!detail.includes("no such image") && !detail.includes("no such object")) throw cause;
      }
      await this.runCommand("docker", ["image", "rm", imageId]);
      return true;
    } catch (cause) {
      const detail = commandFailureDetail(cause)?.toLowerCase() || "";
      if (detail.includes("being used by") || detail.includes("is referenced") || detail.includes("conflict")) return false;
      if (detail.includes("no such image") || detail.includes("no such object")) return true;
      throw runtimeExecutorError("ENVIRONMENT_TEMPLATE_GC_FAILED", "Could not garbage collect the environment template image.", cause);
    }
  }

  private async createPersistentVolumes(context: ExecutorContext, legacyMountedVolumeNames: ReadonlySet<string> = new Set()) {
    const runtimeVolume = runtimeVolumeForInstance(context.instance.id, context.node?.id || "node_unset");
    for (const volume of [...persistentVolumesForContext(context), runtimeVolume]) {
      await this.createVolume(volume);
      await this.validateOwnedVolume(context.instance.id, volume, legacyMountedVolumeNames.has(volume.name));
    }
    const agentRunVolume = agentRunRuntimeVolumeForContext(context);
    await this.createVolume(agentRunVolume);
    await this.validateAgentRunRuntimeVolume(context, agentRunVolume);
  }

  private async createRuntimeVolume(context: ExecutorContext) {
    await this.createVolume(runtimeVolumeForInstance(context.instance.id, context.node?.id || "node_unset"));
    const agentRunVolume = agentRunRuntimeVolumeForContext(context);
    await this.createVolume(agentRunVolume);
    await this.validateAgentRunRuntimeVolume(context, agentRunVolume);
  }

  private async createVolume(volume: { name: string; labels: Record<string, string> }) {
    const args = ["volume", "create"];
    for (const [key, value] of Object.entries(volume.labels).sort(([left], [right]) => left.localeCompare(right))) {
      args.push("--label", `${key}=${value}`);
    }
    args.push(volume.name);
    try {
      await this.runCommand("docker", args);
    } catch (cause) {
      throw runtimeExecutorError("INSTANCE_VOLUME_CREATE_FAILED", `Could not create managed volume ${volume.name}.`, cause);
    }
  }

  private async validatePersistentVolumes(context: ExecutorContext, mounts: DockerContainerMount[]) {
    for (const volume of persistentVolumesForContext(context)) {
      await this.validateOwnedVolume(context.instance.id, volume);
      const mount = mounts.find((item) => item.type === "volume" && item.destination === volume.mountPath);
      if (!mount || mount.name !== volume.name) {
        throw Object.assign(new Error(`Docker container mount for ${volume.role} does not match managed volume ${volume.name}.`), {
          statusCode: 409,
          code: "INSTANCE_VOLUME_MOUNT_IDENTITY_MISMATCH",
        });
      }
    }
    const runtimeVolume = runtimeVolumeForInstance(context.instance.id, context.node?.id || "node_unset");
    await this.validateOwnedVolume(context.instance.id, runtimeVolume);
    const runtimeMount = mounts.find((item) => item.type === "volume" && item.destination === runtimeVolume.mountPath);
    if (!runtimeMount || runtimeMount.name !== runtimeVolume.name) {
      throw Object.assign(new Error(`Docker container runtime mount does not match ${runtimeVolume.name}.`), {
        statusCode: 409,
        code: "INSTANCE_VOLUME_MOUNT_IDENTITY_MISMATCH",
      });
    }
    const agentRunVolume = agentRunRuntimeVolumeForContext(context);
    await this.validateAgentRunRuntimeVolume(context, agentRunVolume);
    const agentHomeVolume = persistentVolumesForContext(context).find((volume) => volume.role === "agent-home");
    if (agentHomeVolume) assertDockerAgentHomeMounts(mounts, agentHomeVolume.name);
    // Compatibility for v0.0.32: existing containers cannot acquire a new mount.
    // Keep startup and upgrade recovery available, but reject any foreign mount at this path.
    const agentRunMount = mounts.find((item) => item.destination === agentRunVolume.mountPath);
    if (agentRunMount && (agentRunMount.type !== "volume" || agentRunMount.name !== agentRunVolume.name)) {
      throw Object.assign(new Error(`Docker Agent Run mount does not match managed volume ${agentRunVolume.name}.`), {
        statusCode: 409,
        code: "AGENT_RUN_VOLUME_MOUNT_IDENTITY_MISMATCH",
      });
    }
    if (context.project.workspacePolicy.mode === "local-bind" && context.project.source.type === "local-folder") {
      const workspace = mounts.find((item) => item.destination === (context.project.workspacePolicy.path || "/workspace"));
      if (!workspace || workspace.type !== "bind" || path.resolve(workspace.source || "") !== path.resolve(context.project.source.path)) {
        throw Object.assign(new Error(`Docker container workspace bind does not match local folder ${context.project.source.path}.`), {
          statusCode: 409,
          code: "INSTANCE_WORKSPACE_MOUNT_IDENTITY_MISMATCH",
        });
      }
    }
  }

  private async validateAgentRunRuntimeVolume(context: ExecutorContext, expected: DockerAgentRunRuntimeVolume) {
    let result;
    try {
      result = await this.runCommand("docker", ["volume", "inspect", "--format", "{{json .}}", expected.name]);
    } catch (cause) {
      throw runtimeExecutorError("AGENT_RUN_VOLUME_INSPECT_FAILED", `Could not inspect Agent Run volume ${expected.name}.`, cause);
    }
    try {
      const inspected = JSON.parse(result.stdout || "{}") as { Name?: unknown; Labels?: unknown; Driver?: unknown; Options?: unknown };
      const labels = inspected.Labels && typeof inspected.Labels === "object" && !Array.isArray(inspected.Labels)
        ? inspected.Labels as Record<string, unknown>
        : {};
      const options = inspected.Options && typeof inspected.Options === "object" && !Array.isArray(inspected.Options)
        ? inspected.Options as Record<string, unknown>
        : {};
      if (inspected.Name !== expected.name
        || labels["task-handoff.owner"] !== "task-handoff"
        || labels["task-handoff.node-id"] !== (context.node?.id || "node_unset")
        || labels["task-handoff.runtime-id"] !== (context.runtime?.id || "runtime_local_docker")
        || labels["task-handoff.volume-role"] !== expected.role
        || (typeof inspected.Driver === "string" && inspected.Driver !== "local")
        || Object.keys(options).length > 0) {
        throw new Error("volume identity, ownership or local driver does not match");
      }
    } catch (cause) {
      throw Object.assign(new Error(`Agent Run volume ${expected.name} identity does not match runtime ${context.runtime?.id}.`, { cause }), {
        statusCode: 409,
        code: "AGENT_RUN_VOLUME_IDENTITY_MISMATCH",
      });
    }
  }

  private async validateOwnedVolume(
    instanceId: string,
    expected: { role: string; name: string; mountPath: string; labels: Record<string, string> },
    allowLegacyUnlabeled = false,
  ) {
    let result;
    try {
      result = await this.runCommand("docker", ["volume", "inspect", "--format", "{{json .}}", expected.name]);
    } catch (cause) {
      throw runtimeExecutorError("INSTANCE_VOLUME_INSPECT_FAILED", `Could not inspect managed volume ${expected.name}.`, cause);
    }
    try {
      const inspected = JSON.parse(result.stdout || "{}") as { Name?: unknown; Labels?: unknown };
      const labels = inspected.Labels && typeof inspected.Labels === "object" && !Array.isArray(inspected.Labels)
        ? inspected.Labels as Record<string, unknown>
        : {};
      const owned = inspected.Name === expected.name
        && labels["task-handoff.owner"] === "task-handoff"
        && labels["task-handoff.instance-id"] === instanceId
        && labels["task-handoff.volume-role"] === expected.role;
      // Compatibility for v0.0.16: Docker -v created named volumes without labels. Only an exact
      // canonical volume already mounted by this instance's owned container may survive migration.
      const legacyUnlabeled = allowLegacyUnlabeled
        && inspected.Name === expected.name
        && Object.keys(labels).length === 0;
      if (!owned && !legacyUnlabeled) {
        throw new Error("volume name or ownership labels do not match");
      }
    } catch (cause) {
      throw Object.assign(new Error(`Managed volume ${expected.name} identity does not match instance ${instanceId}.`, { cause }), {
        statusCode: 409,
        code: "INSTANCE_VOLUME_IDENTITY_MISMATCH",
      });
    }
  }

  private async runningResult(context: ExecutorContext, containerName: string, containerId?: string): Promise<ExecutorStartResult> {
    const endpoint = await this.publishedEndpoint(containerName);
    const nodeId = context.node?.id || "node_unset";
    const runtimeId = context.runtime?.id || "runtime_local_docker";
    return {
      status: "registering",
      health: "unknown",
      connectionStatus: "online",
      agentStatus: "unknown",
      targetStatus: "unknown",
      uiAccessStatus: "unknown",
      target: {
        strategy: "direct-port",
        status: "reachable",
        ...endpoint,
      },
      workspace: {
        mode: context.project.workspacePolicy.mode,
        status: "pending",
        path: context.project.workspacePolicy.path,
      },
      runtime: {
        ...context.instance.runtime,
        kind: "docker",
        containerName,
        ...(containerId ? { containerId } : {}),
        labels: {
          ...context.instance.runtime.labels,
          "task-handoff.instance-id": context.instance.id,
          "task-handoff.project-id": context.project.id,
          "task-handoff.node-id": nodeId,
          "task-handoff.runtime-id": runtimeId,
          "task-handoff.image-id": context.image.id,
        },
      },
    };
  }

  private async resumedContainerResult(
    context: ExecutorContext,
    containerName: string,
    containerId: string,
    containerLabels: Record<string, string>,
  ): Promise<ExecutorStartResult> {
    const result = this.bootstrapResult(context, containerName, containerId);
    return {
      ...result,
      target: {
        ...result.target,
        ...await this.publishedEndpoint(containerName),
      },
      runtime: {
        ...result.runtime,
        labels: { ...context.instance.runtime.labels, ...containerLabels },
      },
    };
  }

  private async publishedEndpoint(containerName: string) {
    const web = `http://127.0.0.1:${await this.containerPort(containerName, "8080/tcp")}`;
    return { web, api: `${web}/api` };
  }

  async resolveInstanceWeb(context: ExecutorContext) {
    const containerName = context.instance.runtime.containerName || containerNameForInstance(context.instance.id);
    const actualContainerId = await this.inspectContainerId(containerName);
    if (!actualContainerId) {
      throw runtimeExecutorError("INSTANCE_RUNTIME_ENDPOINT_UNAVAILABLE", `Docker container ${containerName} does not exist.`);
    }
    assertExpectedContainerId(
      containerName,
      actualContainerId,
      context.instance.runtime.containerId,
      "while resolving its web endpoint",
      "INSTANCE_RUNTIME_ENDPOINT_UNAVAILABLE",
    );
    return (await this.publishedEndpoint(containerName)).web;
  }

  async resolveNodeAgentUrl(context: ExecutorContext) {
    const fallback = context.nodeAgentUrl || context.node?.endpoint || "";
    if (!this.nodeAgentContainerIpcPath) return fallback;
    const containerName = context.instance.runtime.containerName || containerNameForInstance(context.instance.id);
    const existing = await this.inspectContainerForStart(containerName);
    if (!existing) return fallback;
    assertExpectedContainerId(containerName, existing.id, context.instance.runtime.containerId, "while resolving its node-agent transport", "RUNTIME_EXECUTOR_FAILED");
    if (existing.labels["task-handoff.instance-id"] !== context.instance.id) {
      throw runtimeExecutorError("RUNTIME_EXECUTOR_FAILED", `Docker container ${containerName} does not belong to ${context.instance.id}.`);
    }
    const expectedSource = path.dirname(path.resolve(this.nodeAgentContainerIpcPath));
    const hasContainerIpc = existing.mounts.some((mount) => mount.type === "bind"
      && mount.destination === "/run/task-handoff/node-agent-transport"
      && path.resolve(mount.source || "") === expectedSource);
    return hasContainerIpc ? "http://127.0.0.1:19001" : fallback;
  }

  private bootstrapResult(context: ExecutorContext, containerName: string, containerId?: string): ExecutorStartResult {
    return {
      status: "starting",
      health: "unknown",
      connectionStatus: "unknown",
      agentStatus: "unknown",
      targetStatus: "unknown",
      uiAccessStatus: "unknown",
      target: { strategy: "direct-port", status: "unknown" },
      workspace: {
        mode: context.project.workspacePolicy.mode,
        status: "pending",
        path: context.project.workspacePolicy.path,
      },
      runtime: {
        ...context.instance.runtime,
        kind: "docker",
        containerName,
        ...(containerId ? { containerId } : {}),
        labels: {
          ...context.instance.runtime.labels,
          "task-handoff.bootstrap-abi": DOCKER_BOOTSTRAP_ABI,
        },
      },
    };
  }

  async stop(context: ExecutorContext): Promise<ExecutorStartResult> {
    const containerName = context.instance.runtime.containerName || containerNameForInstance(context.instance.id);
    try {
      await this.runCommand("docker", ["stop", containerName]);
    } catch (cause) {
      if (!isDockerContainerNotFound(cause)) {
        throw runtimeExecutorError("RUNTIME_EXECUTOR_FAILED", `Could not stop Docker container ${containerName}.`, cause);
      }
    }
    return {
      status: "stopped",
      health: "unknown",
      connectionStatus: "offline",
      target: {
        ...context.instance.target,
        status: "unknown",
      },
      runtime: context.instance.runtime,
    };
  }

  async restart(context: ExecutorContext, expectedContainerId?: string): Promise<ExecutorStartResult> {
    validateStartContext(context);
    const containerName = context.instance.runtime.containerName || containerNameForInstance(context.instance.id);
    const before = await this.inspectContainerId(containerName);
    if (!before) throw runtimeExecutorError("INSTANCE_RUNTIME_RESTART_FAILED", `Docker container ${containerName} does not exist.`);
    assertExpectedContainerId(containerName, before, expectedContainerId, "before restart", "INSTANCE_RUNTIME_RESTART_FAILED");
    await this.runCommand("docker", ["restart", containerName]);
    const after = await this.inspectContainerId(containerName);
    if (!after || after !== before) throw runtimeExecutorError("INSTANCE_RUNTIME_RESTART_FAILED", `Docker container identity changed while restarting ${containerName}.`);
    assertExpectedContainerId(containerName, after, expectedContainerId, "after restart", "INSTANCE_RUNTIME_RESTART_FAILED");
    return this.runningResult(context, containerName, after);
  }

  async delete(context: ExecutorContext, input: InstanceDeleteInput): Promise<InstanceDeleteResult> {
    const containerName = context.instance.runtime.containerName || containerNameForInstance(context.instance.id);
    const existing = await this.inspectContainerForStart(containerName);
    const legacyMountedVolumeNames = new Set<string>();
    if (existing) {
      assertExpectedContainerId(containerName, existing.id, context.instance.runtime.containerId, "before delete", "RUNTIME_EXECUTOR_FAILED");
      const owner = existing.labels["task-handoff.instance-id"];
      if (owner !== context.instance.id) {
        throw runtimeExecutorError(
          "RUNTIME_EXECUTOR_FAILED",
          `Docker container ${containerName} belongs to ${owner || "an unknown instance"}, not ${context.instance.id}.`,
        );
      }
      // Compatibility for v0.0.16: persistent volumes created through Docker -v had no labels.
      // Capture their exact name and destination from the owned container before removing it;
      // an idempotent retry without the container must not infer ownership from the name alone.
      for (const volume of persistentVolumesForContext(context)) {
        if (existing.mounts.some((mount) => mount.type === "volume" && mount.name === volume.name && mount.destination === volume.mountPath)) {
          legacyMountedVolumeNames.add(volume.name);
        }
      }
      try {
        await this.runCommand("docker", ["rm", "-f", existing.id]);
      } catch (cause) {
        if (!isDockerContainerNotFound(cause)) {
          throw runtimeExecutorError("RUNTIME_EXECUTOR_FAILED", `Could not delete Docker container ${containerName}.`, cause);
        }
      }
    }
    const volumeResults = [];
    for (const volume of persistentVolumesForContext(context)) {
      if (!input.deleteVolumes) {
        try {
          if (volume.role === "agent-home") {
            const inspected = await this.inspectVolumeForDelete(volume.name);
            if (inspected) {
              const owned = inspected.name === volume.name
                && inspected.labels["task-handoff.owner"] === "task-handoff"
                && inspected.labels["task-handoff.instance-id"] === context.instance.id
                && inspected.labels["task-handoff.volume-role"] === volume.role;
              const legacyUnlabeled = legacyMountedVolumeNames.has(volume.name)
                && inspected.name === volume.name
                && Object.keys(inspected.labels).length === 0;
              if (!owned && !legacyUnlabeled) {
                throw Object.assign(new Error(`Managed volume ${volume.name} ownership does not match instance ${context.instance.id}.`), {
                  code: "INSTANCE_VOLUME_IDENTITY_MISMATCH",
                });
              }
              await this.clearRetainedAgentHomeCodexAuth(context, volume.name);
            }
          }
          volumeResults.push({ role: volume.role, name: volume.name, mountPath: volume.mountPath, status: "retained" as const });
        } catch (error) {
          volumeResults.push({
            role: volume.role,
            name: volume.name,
            mountPath: volume.mountPath,
            status: "failed" as const,
            error: {
              code: typeof error === "object" && error && "code" in error && typeof error.code === "string" ? error.code : "INSTANCE_VOLUME_DELETE_FAILED",
              message: error instanceof Error ? error.message : String(error),
            },
          });
        }
        continue;
      }
      try {
        const inspected = await this.inspectVolumeForDelete(volume.name);
        if (!inspected) {
          volumeResults.push({ role: volume.role, name: volume.name, mountPath: volume.mountPath, status: "missing" as const });
          continue;
        }
        const owned = inspected.name === volume.name
          && inspected.labels["task-handoff.owner"] === "task-handoff"
          && inspected.labels["task-handoff.instance-id"] === context.instance.id
          && inspected.labels["task-handoff.volume-role"] === volume.role;
        // Compatibility for v0.0.16: only accept an unlabeled canonical volume when this delete
        // observed it mounted at the expected destination on the owned container before removal.
        const legacyUnlabeled = legacyMountedVolumeNames.has(volume.name)
          && inspected.name === volume.name
          && Object.keys(inspected.labels).length === 0;
        if (!owned && !legacyUnlabeled) {
          throw Object.assign(new Error(`Managed volume ${volume.name} ownership does not match instance ${context.instance.id}.`), {
            code: "INSTANCE_VOLUME_IDENTITY_MISMATCH",
          });
        }
        await this.runCommand("docker", ["volume", "rm", volume.name]);
        volumeResults.push({ role: volume.role, name: volume.name, mountPath: volume.mountPath, status: "deleted" as const });
      } catch (error) {
        volumeResults.push({
          role: volume.role,
          name: volume.name,
          mountPath: volume.mountPath,
          status: "failed" as const,
          error: {
            code: typeof error === "object" && error && "code" in error && typeof error.code === "string" ? error.code : "INSTANCE_VOLUME_DELETE_FAILED",
            message: error instanceof Error ? error.message : String(error),
          },
        });
      }
    }
    await this.deleteRuntimeVolume(context);
    return InstanceDeleteResultSchema.parse({
      instanceId: context.instance.id,
      containerDeleted: true,
      completed: volumeResults.every((result) => result.status !== "failed"),
      deletedVolumes: volumeResults.filter((result) => result.status === "deleted" || result.status === "missing"),
      retainedVolumes: volumeResults.filter((result) => result.status === "retained"),
      volumeResults,
    });
  }

  private async deleteRuntimeVolume(context: ExecutorContext) {
    const volume = runtimeVolumeForInstance(context.instance.id, context.node?.id || "node_unset");
    const inspected = await this.inspectVolumeForDelete(volume.name);
    if (!inspected) return;
    if (inspected.name !== volume.name
      || inspected.labels["task-handoff.owner"] !== "task-handoff"
      || inspected.labels["task-handoff.instance-id"] !== context.instance.id
      || inspected.labels["task-handoff.volume-role"] !== "runtime") {
      throw runtimeExecutorError("INSTANCE_VOLUME_IDENTITY_MISMATCH", `Runtime volume ${volume.name} ownership does not match instance ${context.instance.id}.`);
    }
    try {
      await this.runCommand("docker", ["volume", "rm", volume.name]);
    } catch (cause) {
      throw runtimeExecutorError("INSTANCE_VOLUME_DELETE_FAILED", `Could not delete runtime volume ${volume.name}.`, cause);
    }
  }

  private async clearRetainedAgentHomeCodexAuth(context: ExecutorContext, volumeName: string) {
    const imageReference = context.instance.environmentTemplateOrigin?.imageId
      || context.image.resolvedReference
      || context.image.requestedReference;
    if (!imageReference) {
      throw runtimeExecutorError("INSTANCE_CODEX_AUTH_CLEANUP_UNAVAILABLE", `Cannot clear retained Codex credentials without an instance image for volume ${volumeName}.`);
    }
    try {
      await this.runCommand("docker", [
        "run", "--rm",
        "--user", "0:0",
        "--network", "none",
        "--security-opt", "no-new-privileges",
        "--cap-drop", "ALL",
        "--cap-add", "DAC_OVERRIDE",
        "--mount", `type=volume,src=${volumeName},dst=${DOCKER_AGENT_HOME_PATH}`,
        "--entrypoint", "/bin/sh",
        imageReference,
        "-c",
        "if [ -L /home/agent/.codex ]; then rm -f /home/agent/.codex; elif [ -L /home/agent/.codex/auth.json ] || [ -e /home/agent/.codex/auth.json ]; then rm -f /home/agent/.codex/auth.json; fi; if [ -L /home/agent/.codex ] || [ -L /home/agent/.codex/auth.json ] || [ -e /home/agent/.codex/auth.json ]; then exit 1; fi",
      ]);
    } catch (cause) {
      throw runtimeExecutorError("INSTANCE_CODEX_AUTH_CLEANUP_FAILED", `Could not clear retained Codex credentials from volume ${volumeName}.`, cause);
    }
  }

  private async inspectVolumeForDelete(name: string) {
    try {
      const result = await this.runCommand("docker", ["volume", "inspect", "--format", "{{json .}}", name]);
      const parsed = JSON.parse(result.stdout || "{}") as { Name?: unknown; Labels?: unknown };
      return {
        name: typeof parsed.Name === "string" ? parsed.Name : "",
        labels: parsed.Labels && typeof parsed.Labels === "object" && !Array.isArray(parsed.Labels)
          ? Object.fromEntries(Object.entries(parsed.Labels).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
          : {},
      };
    } catch (cause) {
      if (isDockerVolumeNotFound(cause)) return undefined;
      throw runtimeExecutorError("INSTANCE_VOLUME_INSPECT_FAILED", `Could not inspect managed volume ${name}.`, cause);
    }
  }

  /**
   * Installs an application release into an already-running container and
   * restarts that same container. This path intentionally contains no image
   * pull, container remove, or container create operation.
   */
  async installRuntime(request: DockerRuntimeInstallRequest): Promise<DockerRuntimeInspection> {
    const before = await this.installRuntimeRelease(request);
    assertExpectedContainerId(request.containerName, before, request.expectedContainerId, "before runtime restart", "INSTANCE_RUNTIME_RESTART_FAILED");
    try {
      await this.runCommand("docker", ["restart", before]);
    } catch (cause) {
      throw runtimeExecutorError("INSTANCE_RUNTIME_RESTART_FAILED", `Could not restart Docker container ${request.containerName}.`, cause);
    }
    const after = await this.inspectContainerId(request.containerName);
    if (!after || after !== before) {
      throw runtimeExecutorError("INSTANCE_RUNTIME_RESTART_FAILED", `Docker container identity changed while updating ${request.containerName}.`);
    }
    assertExpectedContainerId(request.containerName, after, request.expectedContainerId, "after runtime restart", "INSTANCE_RUNTIME_RESTART_FAILED");
    return this.inspectRuntimeVersion(request.containerName);
  }

  /** Installs and activates a release without changing container lifecycle. */
  async installRuntimeRelease(request: DockerRuntimeInstallRequest): Promise<string> {
    const before = await this.inspectContainerId(request.containerName);
    if (!before) throw runtimeExecutorError("INSTANCE_RUNTIME_INSTALL_FAILED", `Docker container ${request.containerName} does not exist.`);
    assertExpectedContainerId(request.containerName, before, request.expectedContainerId, "before runtime install", "INSTANCE_RUNTIME_INSTALL_FAILED");
    const remoteArtifact = `/opt/task-handoff/instance-runtime/incoming/task-handoff-runtime-${safePathSegment(request.identity.version)}-${request.identity.sha256.slice(0, 12)}.tar.gz`;
    await this.runCommand("docker", ["exec", "--user", "0", before, "install", "-d", "-o", "root", "-g", "root", "-m", "0755", "/opt/task-handoff/instance-runtime/incoming"]);
    await this.runCommand("docker", ["cp", request.artifactPath, `${before}:${remoteArtifact}`]);
    try {
      await this.runCommand("docker", [
        "exec",
        "--user",
        "0",
        before,
        DOCKER_JS_RUNTIME,
        DOCKER_RUNTIME_INSTALLER,
        "install",
        "--artifact",
        remoteArtifact,
        "--version",
        request.identity.version,
        "--sha256",
        request.identity.sha256,
        "--platform",
        request.identity.platform,
        "--arch",
        request.identity.arch,
        "--launcher-abi",
        String(request.identity.launcherAbi),
      ]);
    } catch (cause) {
      throw runtimeExecutorError("INSTANCE_RUNTIME_INSTALL_FAILED", `Could not install controlled-instance ${request.identity.version} in ${request.containerName}.`, cause);
    } finally {
      await this.runCommand("docker", ["exec", "--user", "0", before, "rm", "-f", remoteArtifact]).catch(() => ({ stdout: "", stderr: "" }));
    }

    const after = await this.inspectContainerId(request.containerName);
    if (!after || after !== before) throw runtimeExecutorError("INSTANCE_RUNTIME_INSTALL_FAILED", `Docker container identity changed while installing ${request.containerName}.`);
    assertExpectedContainerId(request.containerName, after, request.expectedContainerId, "after runtime install", "INSTANCE_RUNTIME_INSTALL_FAILED");
    return before;
  }

  async inspectRuntimeVersion(containerName: string): Promise<DockerRuntimeInspection> {
    const containerId = await this.inspectContainerId(containerName);
    if (!containerId) return {};
    const result = await this.runCommand("docker", [
      "exec",
      "--user",
      "agent",
      containerName,
      DOCKER_JS_RUNTIME,
      DOCKER_RUNTIME_INSTALLER,
      "verify-active",
    ]).catch(() => undefined);
    if (!result?.stdout) return { containerId };
    try {
      const parsed = safeParseResponse(RuntimeArtifactIdentitySchema, JSON.parse(result.stdout));
      return parsed.success ? { containerId, ...parsed.data } : { containerId };
    } catch {
      return { containerId };
    }
  }

  /**
   * Lifecycle probe used by runtime convergence: a stopped or absent container
   * has no app sessions to drain, so convergence must not wait for the drain
   * deadline before restarting it.
   */
  async runtimeState(containerName: string): Promise<RuntimeLiveness> {
    try {
      const result = await this.runCommand("docker", ["inspect", "--format", "{{.State.Running}}", containerName], { timeoutMs: 5_000 });
      return result.stdout.trim() === "true" ? "running" : "stopped";
    } catch (cause) {
      if (isDockerContainerNotFound(cause)) return "absent";
      return "unknown";
    }
  }

  async inspectRuntimeTarget(containerName?: string): Promise<DockerRuntimeTarget> {
    let platform: unknown;
    let arch: unknown;
    if (containerName) {
      const container = await this.runCommand("docker", ["inspect", "--format", "{{json .}}", containerName]).then((result) => JSON.parse(result.stdout.trim() || "{}") as Record<string, unknown>).catch(() => undefined);
      platform = container?.Platform;
      if (typeof container?.Image === "string" && container.Image) {
        const image = await this.runCommand("docker", ["image", "inspect", "--format", "{{json .}}", container.Image]).then((result) => JSON.parse(result.stdout.trim() || "{}") as Record<string, unknown>).catch(() => undefined);
        platform = image?.Os || platform;
        arch = image?.Architecture;
      }
    }
    if (!platform || !arch) {
      const info = await this.runCommand("docker", ["info", "--format", "{{json .}}"])
        .then((result) => JSON.parse(result.stdout.trim() || "{}") as Record<string, unknown>)
        .catch((cause) => {
          throw runtimeExecutorError("INSTANCE_BASE_RUNTIME_INCOMPATIBLE", "Could not inspect the Docker runtime target.", cause);
        });
      platform ||= info.OSType;
      arch ||= info.Architecture;
    }
    const normalizedPlatform = normalizeDockerPlatform(platform);
    const normalizedArch = normalizeDockerArchitecture(arch);
    if (!normalizedPlatform || !normalizedArch) {
      throw runtimeExecutorError("INSTANCE_BASE_RUNTIME_INCOMPATIBLE", `Docker reported an unsupported runtime target ${String(platform || "unknown")}/${String(arch || "unknown")}.`);
    }
    return { platform: normalizedPlatform, arch: normalizedArch, launcherAbi: 1 };
  }

  /**
   * Installs through the managed container when it is healthy enough for
   * docker exec, or through a disposable helper sharing the same mounts when
   * the active application release is too broken to keep the container alive.
   */
  async installRuntimeReleaseWithRecovery(request: DockerRuntimeInstallRequest): Promise<void> {
    const containerName = request.containerName;
    const before = await this.inspectContainerForStart(containerName);
    if (!before) {
      throw runtimeExecutorError("INSTANCE_RUNTIME_INSTALL_FAILED", `Docker container ${containerName} does not exist.`);
    }
    assertExpectedContainerId(containerName, before.id, request.expectedContainerId, "before runtime install recovery", "INSTANCE_RUNTIME_INSTALL_FAILED");
    if (before.running) {
      await this.installRuntimeLauncher(containerName, before.id);
      await this.installRuntimeRelease({ ...request, expectedContainerId: before.id });
      return;
    }
    if (!before.image) {
      throw runtimeExecutorError("INSTANCE_RUNTIME_INSTALL_FAILED", `Docker container ${containerName} does not expose its immutable image identity.`);
    }

    const mountedArtifact = "/run/task-handoff/runtime-rescue-artifact.tar.gz";
    const installScript = [
      `test -r ${DOCKER_BOOTSTRAP_ENTRYPOINT}`,
      `test -r ${DOCKER_BOOTSTRAP_CONTAINER_DIR}/instance-launcher.sh`,
      `test -x ${DOCKER_JS_RUNTIME}`,
      `test -r ${DOCKER_BOOTSTRAP_CONTAINER_DIR}/instance-launcher.mjs`,
      `test -r ${DOCKER_BOOTSTRAP_CONTAINER_DIR}/private-config.mjs`,
      `test -r ${DOCKER_RUNTIME_INSTALLER}`,
      `install -d -o root -g root -m 0755 ${DOCKER_RUNTIME_ROOT} ${DOCKER_RUNTIME_ROOT}/releases ${DOCKER_RUNTIME_ROOT}/staging ${DOCKER_RUNTIME_ROOT}/incoming`,
      `chown -R root:root ${DOCKER_RUNTIME_ROOT}`,
      `chmod -R go-w ${DOCKER_RUNTIME_ROOT}`,
      `${DOCKER_JS_RUNTIME} ${DOCKER_RUNTIME_INSTALLER} install --artifact "$1" --version "$2" --sha256 "$3" --platform "$4" --arch "$5" --launcher-abi "$6"`,
    ].join("; ");
    try {
      await this.runCommand("docker", [
        "run",
        "--rm",
        "--user",
        "0:0",
        ...Object.entries(javascriptRuntimeEnvironment()).flatMap(([key, value]) => ["-e", `${key}=${value}`]),
        "--volumes-from",
        before.id,
        "--mount",
        `type=bind,source=${path.resolve(request.artifactPath)},target=${mountedArtifact},readonly`,
        "--entrypoint",
        DOCKER_BOOTSTRAP_EXECUTABLE,
        before.image,
        "-ceu",
        installScript,
        "task-handoff-runtime-rescue",
        mountedArtifact,
        request.identity.version,
        request.identity.sha256,
        request.identity.platform,
        request.identity.arch,
        String(request.identity.launcherAbi),
      ]);
    } catch (cause) {
      throw runtimeExecutorError("INSTANCE_RUNTIME_INSTALL_FAILED", `Could not rescue controlled-instance ${request.identity.version} in stopped container ${containerName}.`, cause);
    }

    const after = await this.inspectContainerForStart(containerName);
    if (!after) {
      throw runtimeExecutorError("INSTANCE_RUNTIME_INSTALL_FAILED", `Docker container ${containerName} disappeared during runtime install recovery.`);
    }
    assertExpectedContainerId(containerName, after.id, before.id, "after runtime install recovery", "INSTANCE_RUNTIME_INSTALL_FAILED");
    if (after.running) {
      throw runtimeExecutorError("INSTANCE_RUNTIME_INSTALL_FAILED", `Stopped Docker container ${containerName} changed lifecycle state during runtime install recovery.`);
    }
  }

  /** Verifies the launcher bundle mounted from this node-agent and prepares its persistent runtime root. */
  async installRuntimeLauncher(containerName: string, expectedContainerId?: string): Promise<void> {
    const containerId = await this.inspectContainerId(containerName);
    if (!containerId) throw runtimeExecutorError("INSTANCE_BASE_RUNTIME_INCOMPATIBLE", `Docker container ${containerName} does not exist.`);
    assertExpectedContainerId(containerName, containerId, expectedContainerId, "before runtime launcher install", "INSTANCE_BASE_RUNTIME_INCOMPATIBLE");
    try {
      await this.runCommand("docker", [
        "exec",
        "--user",
        "0",
        containerId,
        "bash",
        "-ceu",
        `test -r ${DOCKER_BOOTSTRAP_ENTRYPOINT}; test -r ${DOCKER_BOOTSTRAP_CONTAINER_DIR}/instance-launcher.sh; test -x ${DOCKER_JS_RUNTIME}; test -r ${DOCKER_BOOTSTRAP_CONTAINER_DIR}/instance-launcher.mjs; test -r ${DOCKER_BOOTSTRAP_CONTAINER_DIR}/private-config.mjs; test -r ${DOCKER_RUNTIME_INSTALLER}; install -d -o root -g root -m 0755 /opt/task-handoff/instance-runtime /opt/task-handoff/instance-runtime/releases /opt/task-handoff/instance-runtime/staging /opt/task-handoff/instance-runtime/incoming; chown -R root:root /opt/task-handoff/instance-runtime; chmod -R go-w /opt/task-handoff/instance-runtime`,
      ]);
    } catch (cause) {
      throw runtimeExecutorError("INSTANCE_BASE_RUNTIME_INCOMPATIBLE", `Could not install the runtime launcher in ${containerName}.`, cause);
    }
    const after = await this.inspectContainerId(containerName);
    if (after !== containerId) throw runtimeExecutorError("INSTANCE_BASE_RUNTIME_INCOMPATIBLE", `Docker container identity changed while installing the runtime launcher in ${containerName}.`);
    assertExpectedContainerId(containerName, after, expectedContainerId, "after runtime launcher install", "INSTANCE_BASE_RUNTIME_INCOMPATIBLE");
  }

  private async inspectContainerId(containerName: string) {
    try {
      const result = await this.runCommand("docker", ["inspect", "--format", "{{.Id}}", containerName]);
      return result.stdout.trim() || undefined;
    } catch (cause) {
      if (isDockerContainerNotFound(cause)) return undefined;
      throw runtimeExecutorError("RUNTIME_EXECUTOR_FAILED", `Could not inspect Docker container ${containerName}.`, cause);
    }
  }

  private async inspectContainerForStart(containerName: string): Promise<{ id: string; image?: string; running: boolean; entrypoint: string[]; command: string[]; labels: Record<string, string>; mounts: DockerContainerMount[] } | undefined> {
    let result;
    try {
      result = await this.runCommand("docker", ["inspect", "--format", "{{json .}}", containerName]);
    } catch (cause) {
      if (isDockerContainerNotFound(cause)) return undefined;
      throw runtimeExecutorError("RUNTIME_EXECUTOR_FAILED", `Could not inspect Docker container ${containerName}.`, cause);
    }
    try {
      const parsed = JSON.parse(result.stdout || "{}") as { Id?: unknown; Image?: unknown; State?: { Running?: unknown }; Config?: { Entrypoint?: unknown; Cmd?: unknown; Labels?: unknown }; Mounts?: unknown };
      if (typeof parsed.Id !== "string" || !parsed.Id) throw new Error("Docker inspect did not return a container id.");
      const labels = parsed.Config?.Labels && typeof parsed.Config.Labels === "object" && !Array.isArray(parsed.Config.Labels)
        ? Object.fromEntries(Object.entries(parsed.Config.Labels).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
        : {};
      const mounts: DockerContainerMount[] = Array.isArray(parsed.Mounts) ? parsed.Mounts.flatMap((mount): DockerContainerMount[] => {
        if (!mount || typeof mount !== "object" || Array.isArray(mount)) return [];
        const value = mount as Record<string, unknown>;
        const type = typeof value.Type === "string" && value.Type ? value.Type : undefined;
        const destination = typeof value.Destination === "string" ? value.Destination : undefined;
        if (!type || !destination) return [];
        return [{
          type,
          destination,
          name: typeof value.Name === "string" ? value.Name : undefined,
          source: typeof value.Source === "string" ? value.Source : undefined,
        }];
      }) : [];
      const entrypoint = Array.isArray(parsed.Config?.Entrypoint)
        ? parsed.Config.Entrypoint.filter((item): item is string => typeof item === "string")
        : typeof parsed.Config?.Entrypoint === "string" ? [parsed.Config.Entrypoint] : [];
      const command = Array.isArray(parsed.Config?.Cmd)
        ? parsed.Config.Cmd.filter((item): item is string => typeof item === "string")
        : typeof parsed.Config?.Cmd === "string" ? [parsed.Config.Cmd] : [];
      return { id: parsed.Id, image: typeof parsed.Image === "string" ? parsed.Image : undefined, running: parsed.State?.Running === true, entrypoint, command, labels, mounts };
    } catch (cause) {
      throw runtimeExecutorError("RUNTIME_EXECUTOR_FAILED", `Docker returned invalid inspection data for ${containerName}.`, cause);
    }
  }

  private async containerPort(containerName: string, containerPort: string) {
    let lastCause: unknown;
    let inspectedNetworkState = false;
    for (const delayMs of this.portResolutionRetryDelaysMs) {
      if (delayMs > 0) await delay(delayMs);
      try {
        const result = await this.runCommand("docker", ["port", containerName, containerPort]);
        const published = publishedPortFromDockerPortOutput(result.stdout);
        if (published) return published;
      } catch (cause) {
        lastCause = cause;
      }
      try {
        const result = await this.runCommand("docker", ["inspect", "--format", "{{json .NetworkSettings.Ports}}", containerName]);
        const published = publishedPortFromNetworkSettings(result.stdout, containerPort);
        inspectedNetworkState = true;
        if (published) return published;
      } catch (cause) {
        lastCause = cause;
      }
    }
    if (inspectedNetworkState) {
      throw runtimeExecutorError("RUNTIME_EXECUTOR_FAILED", `Docker container ${containerName} does not publish ${containerPort}.`);
    }
    throw runtimeExecutorError("RUNTIME_EXECUTOR_FAILED", `Could not resolve the published port for Docker container ${containerName}.`, lastCause);
  }

}

function publishedPortFromDockerPortOutput(stdout: string) {
  const line = stdout.split(/\r?\n/).find(Boolean);
  return line?.match(/:(\d+)$/)?.[1];
}

function publishedPortFromNetworkSettings(stdout: string, containerPort: string) {
  const parsed = JSON.parse(stdout || "null") as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const bindings = (parsed as Record<string, unknown>)[containerPort];
  if (!Array.isArray(bindings)) return undefined;
  for (const binding of bindings) {
    if (!binding || typeof binding !== "object" || Array.isArray(binding)) continue;
    const hostPort = (binding as Record<string, unknown>).HostPort;
    if (typeof hostPort === "string" && /^\d+$/.test(hostPort)) return hostPort;
  }
  return undefined;
}

function delay(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

function safePathSegment(value: string) {
  return value.replace(/[^0-9A-Za-z.+_-]/g, "-");
}

function normalizeDockerPlatform(value: unknown) {
  if (value === "linux" || value === "darwin") return value;
  if (value === "windows" || value === "win32") return "win32";
  return undefined;
}

function normalizeDockerArchitecture(value: unknown) {
  if (value === "amd64" || value === "x86_64" || value === "x64") return "x64";
  if (value === "arm64" || value === "aarch64") return "arm64";
  return undefined;
}

function environmentTemplateRetentionTag(imageId: string) {
  return `task-handoff/environment-image:${imageId.replace(/^sha256:/, "")}`;
}

function runtimeExecutorError(code: string, message: string, cause?: unknown) {
  const detail = commandFailureDetail(cause);
  const error = new Error(detail ? `${message} Cause: ${detail}` : message, cause === undefined ? undefined : { cause });
  Object.assign(error, { statusCode: 502, code });
  return error;
}

const GIT_PROVISIONING_ERROR_CODES = new Set([
  "AUTHENTICATION_REJECTED",
  "CLONE_FAILED",
  "CREDENTIAL_AMBIGUOUS",
  "CREDENTIAL_MISSING",
  "HOST_KEY_REQUIRED",
  "LFS_FAILED",
  "REF_NOT_FOUND",
  "REMOTE_UNSUPPORTED",
  "SSH_AGENT_UNAVAILABLE",
  "SUBDIRECTORY_NOT_FOUND",
  "WORKSPACE_NOT_EMPTY",
  "WORKSPACE_OWNERSHIP_MISMATCH",
]);

/** Raised by the Docker executor when a start arrives before the asynchronous
 * Git workspace provisioning controller has materialized the workspace. */
export const GIT_WORKSPACE_PROVISIONING_PENDING_CODE = "GIT_WORKSPACE_PROVISIONING_PENDING";

export function gitWorkspaceProvisioningErrorCode(cause: unknown) {
  const candidate = cause && typeof cause === "object" ? cause as { code?: unknown } : undefined;
  const causeCode = typeof candidate?.code === "string" ? candidate.code : "";
  if (causeCode === "RUNTIME_COMMAND_TIMEOUT") return "GIT_WORKSPACE_PROVISIONING_TIMEOUT";
  if (causeCode === "RUNTIME_COMMAND_ABORTED") return "GIT_WORKSPACE_PROVISIONING_CANCELLED";
  const detail = commandFailureDetail(cause) || "";
  const marker = detail.match(/TASK_HANDOFF_GIT_PROVISIONING_ERROR=([A-Z_]+)/)?.[1];
  const reason = marker && GIT_PROVISIONING_ERROR_CODES.has(marker) ? marker : "FAILED";
  return `GIT_WORKSPACE_PROVISIONING_${reason}`;
}

function gitWorkspaceProvisioningError(instanceId: string, cause: unknown) {
  const code = gitWorkspaceProvisioningErrorCode(cause);
  if (code === "GIT_WORKSPACE_PROVISIONING_TIMEOUT") {
    return runtimeExecutorError(code, `Git workspace provisioning timed out for ${instanceId}.`);
  }
  if (code === "GIT_WORKSPACE_PROVISIONING_CANCELLED") {
    return runtimeExecutorError(code, `Git workspace provisioning was cancelled for ${instanceId}.`);
  }
  return runtimeExecutorError(code, `Could not provision Git workspace for ${instanceId}.`);
}

function commandFailureDetail(cause: unknown) {
  if (!cause || typeof cause !== "object") return cause === undefined ? undefined : String(cause);
  const candidate = cause as { message?: unknown; details?: { stderr?: unknown; stdout?: unknown } };
  const output = candidate.details?.stderr || candidate.details?.stdout;
  if (typeof output === "string" && output.trim()) return output.trim();
  return typeof candidate.message === "string" && candidate.message.trim() ? candidate.message.trim() : undefined;
}

function isDockerContainerNotFound(cause: unknown) {
  const detail = commandFailureDetail(cause)?.toLowerCase() || "";
  return detail.includes("no such container") || detail.includes("no such object");
}

function isDockerVolumeNotFound(cause: unknown) {
  const detail = commandFailureDetail(cause)?.toLowerCase() || "";
  return detail.includes("no such volume") || detail.includes("no such object");
}

function assertExpectedContainerId(containerName: string, actual: string, expected: string | undefined, phase: string, code: string) {
  if (expected && actual !== expected) {
    throw runtimeExecutorError(code, `Docker container ${containerName} identity mismatch ${phase}: expected ${expected}, got ${actual}.`);
  }
}

export async function listLocalDockerImages(runCommand: CommandRunner = defaultCommandRunner): Promise<LocalDockerImage[]> {
  return listDockerImages(runCommand);
}

export function containerNameForInstance(instanceId: string) {
  return `task-handoff-${instanceId.replace(/[^a-zA-Z0-9_.-]/g, "-")}`;
}

function appendDockerEnv(args: string[], key: string, value: string) {
  args.push("-e", `${key}=${value}`);
}

export { workspaceGitEnvironmentEntries } from "./workspace-git-environment.ts";

export function dockerRunArgs(context: ExecutorContext, containerName: string, options: DockerRunOptions = {}) {
  const publishHost = options.publishHost || "127.0.0.1";
  const launcherAssetsDir = path.resolve(options.launcherAssetsDir || packagedDockerBootstrapAssetsDir());
  const nodeId = context.node?.id || "node_unset";
  const runtimeId = context.runtime?.id || "runtime_local_docker";
  const args = [
    "run",
    "-d",
    "--log-driver",
    "json-file",
    "--log-opt",
    `max-size=${DOCKER_LOG_MAX_SIZE}`,
    "--log-opt",
    `max-file=${DOCKER_LOG_MAX_FILES}`,
    "--name",
    containerName,
    "--user",
    "0:0",
    "--label",
    `task-handoff.instance-id=${context.instance.id}`,
    "--label",
    `task-handoff.project-id=${context.project.id}`,
    "--label",
    `task-handoff.node-id=${nodeId}`,
    "--label",
    `task-handoff.runtime-id=${runtimeId}`,
    "--label",
    `task-handoff.image-id=${context.image.id}`,
    "--label",
    `task-handoff.bootstrap-abi=${DOCKER_BOOTSTRAP_ABI}`,
    "--shm-size",
    "1gb",
    "--security-opt",
    "seccomp=unconfined",
    "--network",
    "bridge",
    "--no-healthcheck",
    "--add-host",
    "host.docker.internal:host-gateway",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,exec,mode=1777",
    "-p",
    `${publishHost}::8080`,
  ];

  if (!context.privateConfigPath) {
    throw Object.assign(new Error(`Instance ${context.instance.id} private config was not materialized.`), {
      statusCode: 409,
      code: "INSTANCE_PRIVATE_CONFIG_MISSING",
    });
  }
  if (path.basename(context.privateConfigPath) !== INSTANCE_PRIVATE_CONFIG_FILE_NAME) {
    throw Object.assign(new Error(`Instance ${context.instance.id} private config path ${context.privateConfigPath} does not use the per-instance directory layout.`), {
      statusCode: 409,
      code: "INSTANCE_PRIVATE_CONFIG_LAYOUT_INVALID",
    });
  }
  args.push(
    "--mount",
    `type=bind,src=${path.dirname(context.privateConfigPath)},dst=${DOCKER_PRIVATE_CONFIG_CONTAINER_DIR},readonly`,
    "--mount",
    `type=bind,src=${launcherAssetsDir},dst=${DOCKER_BOOTSTRAP_CONTAINER_DIR},readonly`,
    "--entrypoint",
    DOCKER_BOOTSTRAP_EXECUTABLE,
  );

  const containerIpcPath = options.nodeAgentContainerIpcPath
    ? `/run/task-handoff/node-agent-transport/${path.basename(options.nodeAgentContainerIpcPath)}`
    : undefined;
  if (options.nodeAgentContainerIpcPath && containerIpcPath) {
    args.push(
      "--mount",
      `type=bind,src=${path.dirname(options.nodeAgentContainerIpcPath)},dst=/run/task-handoff/node-agent-transport,readonly`,
    );
  }

  for (const volume of persistentVolumesForContext(context)) {
    args.push("--mount", `type=volume,src=${volume.name},dst=${volume.mountPath}`);
  }
  const runtimeVolume = runtimeVolumeForInstance(context.instance.id, context.node?.id || "node_unset");
  args.push("--mount", `type=volume,src=${runtimeVolume.name},dst=${runtimeVolume.mountPath}`);
  const agentRunVolume = agentRunRuntimeVolumeForContext(context);
  args.push("--mount", `type=volume,src=${agentRunVolume.name},dst=${agentRunVolume.mountPath}`);

  const runtimeEnv = {
    ...fileAccessScopeRuntimeEnvironment(),
    ...thMiniAppsRuntimeEnvironment(),
    ...thMiniAppDebugRuntimeEnvironment(),
    TASK_HANDOFF_CONTROL_MODE: "controlled",
    TASK_HANDOFF_NODE_AGENT_URL: containerIpcPath ? "http://127.0.0.1:19001" : context.nodeAgentUrl || context.node?.endpoint || "",
    ...(containerIpcPath ? { TASK_HANDOFF_NODE_AGENT_SOCKET_PATH: containerIpcPath } : {}),
    TASK_HANDOFF_INSTANCE_ID: context.instance.id,
    TASK_HANDOFF_INSTANCE_NAME: context.instance.name,
    TASK_HANDOFF_PROJECT_ID: context.project.id,
    TASK_HANDOFF_NODE_ID: nodeId,
    TASK_HANDOFF_RUNTIME_ID: runtimeId,
    TASK_HANDOFF_IMAGE_ID: context.image.id,
    TASK_HANDOFF_INSTANCE_LAUNCHER: `${DOCKER_BOOTSTRAP_CONTAINER_DIR}/instance-launcher.sh`,
    ...javascriptRuntimeEnvironment(),
    ...(context.image.tag ? { TASK_HANDOFF_IMAGE_TAG: context.image.tag } : {}),
    TASK_HANDOFF_CHAT_BRIDGES: "none",
    TASK_HANDOFF_WORKSPACE: context.project.workspacePolicy.path || "/workspace",
    TASK_HANDOFF_WORKSPACE_MODE: context.project.workspacePolicy.mode,
    TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH: DOCKER_PRIVATE_CONFIG_CONTAINER_PATH,
    HOME: DOCKER_AGENT_HOME_PATH,
    CODEX_HOME: DOCKER_CODEX_HOME_PATH,
    ...(context.project.workspacePolicy.mode === "local-bind" ? {} : { TASK_HANDOFF_SKIP_WORKSPACE_BOOTSTRAP: "true" }),
  };
  for (const [key, value] of Object.entries(runtimeEnv)) appendDockerEnv(args, key, value);

  const plan = workspacePlan(context.project);
  if (plan.storage === "external-directory") {
    args.push("-v", `${plan.directory.path}:${context.project.workspacePolicy.path || "/workspace"}:${context.project.workspacePolicy.readOnly ? "ro" : "rw"}`);
  } else if (plan.initialization === "git") {
    appendDockerEnv(args, "TASK_HANDOFF_PROJECT_SOURCE", JSON.stringify(plan.git));
    appendDockerEnv(args, "TASK_HANDOFF_WORKSPACE_POLICY", JSON.stringify(context.project.workspacePolicy));
    // Workspace Git keys are the authoritative checkout input. Legacy keys stay
    // for the N-1 controlled-instance artifact that reports workspace status;
    // TASK_HANDOFF_GIT_COMMIT is never written because images bake it as their
    // own build commit.
    for (const [key, value] of workspaceGitEnvironmentEntries({
      url: plan.git.url,
      ref: plan.git.ref,
      clone: plan.git.clone,
    }, { legacy: true })) {
      appendDockerEnv(args, key, value);
    }
    if (plan.git.clone?.subdirectory) {
      appendDockerEnv(args, "TASK_HANDOFF_WORKSPACE_SUBDIRECTORY", plan.git.clone.subdirectory);
    }
  }

  const imageRuntimeMetadata = {
    ...(context.image.labels["task-handoff.image.profile"]
      ? { TASK_HANDOFF_IMAGE_PROFILE: context.image.labels["task-handoff.image.profile"] }
      : {}),
    TASK_HANDOFF_IMAGE_CAPABILITIES: context.image.capabilities.join(","),
  };
  for (const [key, value] of Object.entries(context.image.defaultEnv)) {
    if (key in imageRuntimeMetadata || key === "HOME" || key === "CODEX_HOME") continue;
    appendDockerEnv(args, key, value);
  }
  for (const [key, value] of Object.entries(imageRuntimeMetadata)) appendDockerEnv(args, key, value);

  args.push(
    options.imageReference || context.instance.environmentTemplateOrigin?.imageId || context.image.resolvedReference || context.image.requestedReference!,
    DOCKER_BOOTSTRAP_ENTRYPOINT,
    "task-handoff",
    "web",
  );
  return args;
}

export function dockerGitProvisionArgs(
  context: ExecutorContext,
  containerName: string,
  authDirectory: string,
  options: Pick<DockerExecutorOptions, "launcherAssetsDir"> = {},
) {
  const input = context.gitWorkspaceProvisioning;
  if (!input || context.project.source.type === "local-folder") {
    throw Object.assign(new Error("Git provisioning requires a Git source and operation input."), { code: "GIT_WORKSPACE_PROVISIONING_INVALID", statusCode: 400 });
  }
  const launcherAssetsDir = path.resolve(options.launcherAssetsDir || packagedDockerBootstrapAssetsDir());
  const workspace = persistentVolumesForContext(context).find((volume) => volume.role === "workspace");
  if (!workspace) throw Object.assign(new Error("Git workspace volume was not found."), { code: "GIT_WORKSPACE_VOLUME_MISSING", statusCode: 409 });
  const args = [
    "run", "--rm", "--name", containerName,
    "--label", "task-handoff.role=git-provisioning",
    "--label", `task-handoff.instance-id=${context.instance.id}`,
    "--user", "0:0",
    "--network", "bridge",
    "--security-opt", "no-new-privileges",
    "--cap-drop", "ALL",
    "--cap-add", "CHOWN",
    "--cap-add", "SETUID",
    "--cap-add", "SETGID",
    "--cap-add", "DAC_OVERRIDE",
    "--mount", `type=volume,src=${workspace.name},dst=/workspace`,
    "--mount", `type=bind,src=${launcherAssetsDir},dst=${DOCKER_BOOTSTRAP_CONTAINER_DIR},readonly`,
    "--tmpfs", "/run/task-handoff/git-runtime:rw,nosuid,nodev,exec,mode=0700",
  ];
  if (input.credentials.length) args.push("--mount", `type=bind,src=${path.resolve(authDirectory)},dst=/run/task-handoff/git-auth,readonly`);
  const append = (key: string, value: string) => args.push("-e", `${key}=${value}`);
  append("TASK_HANDOFF_INSTANCE_ID", context.instance.id);
  for (const [key, value] of Object.entries(javascriptRuntimeEnvironment())) append(key, value);
  // The provisioning helper ships with this node agent and reads the workspace
  // Git keys only, so image build metadata can never impersonate a requested ref.
  for (const [key, value] of workspaceGitEnvironmentEntries({
    url: input.remoteUrl,
    ref: input.ref,
    clone: input.clone,
  }, { legacy: false })) {
    append(key, value);
  }
  if (input.clone.subdirectory) append("TASK_HANDOFF_WORKSPACE_SUBDIRECTORY", input.clone.subdirectory);
  args.push(
    "--entrypoint", "/bin/bash",
    context.instance.environmentTemplateOrigin?.imageId || context.image.resolvedReference || context.image.requestedReference!,
    `${DOCKER_BOOTSTRAP_CONTAINER_DIR}/git-provision.sh`,
  );
  return args;
}

export function validateStartContext(context: ExecutorContext) {
  if (context.project.source.type === "local-folder" && context.project.source.ownerNodeId && context.project.source.ownerNodeId !== context.node.id) {
    const error = new Error("Local folder projects can only start on the node that owns the folder.");
    Object.assign(error, { statusCode: 400, code: "LOCAL_FOLDER_REQUIRES_OWNER_NODE" });
    throw error;
  }
  if (!context.image.requestedReference?.trim()) {
    const error = new Error("Image profile must reference a registered image.");
    Object.assign(error, { statusCode: 400, code: "IMAGE_PROFILE_INVALID" });
    throw error;
  }
}
